/**
 * Review guide
 * Read first: collect, postingKey, main.
 * Decisions:
 * - A company can carry its own higher match bar (company_rules.min_score in the private scoring/preferences.json). Postings
 *   below it are still scored but never reach the digest or the matches list.
 * - The run log and the Actions step summary hold counts only (2026-12-21): this repo is public, so scores, match reasons, resume
 *   advice and skipped-role details go to the email digest and the private state files, never to the log.
 *   There is no per-company table either, because the company names are the private watchlist. STATUS.md in the bucket has them.
 * - Only postings from the last MAX_AGE_DAYS are scored, and at most MAX_SCORED_PER_RUN per run, to keep LLM spend bounded.
 * - A company is bootstrapping from its first run until BOOTSTRAP_WINDOW_DAYS later. Then postings up to BOOTSTRAP_MAX_AGE_DAYS old
 *   are scored, so roles already listed when it was added are not lost. The window (not just "no entries") lets backlog
 *   that did not fit under MAX_SCORED_PER_RUN, or whose scoring failed, be picked up by the next runs instead of marked old.
 * - A source that is back after more than a day without a good scan scores roles posted since that last good scan, up to
 *   BOOTSTRAP_MAX_AGE_DAYS back (catchUpStart in src/state.ts). Without this, roles posted during an outage waited for the weekly sweep.
 * - An aggregator copy (Himalayas, YC, HN) of a posting that the company's own board also lists is dropped and marked seen,
 *   so a role is scored once and links straight to the application. Matching is exact on company and title, because prefix
 *   matching paired different roles such as "Senior Software Engineer I" and "... II".
 * - Boards found by src/discover.ts never raise failure warnings or enter state/health.json; an empty startup board is normal.
 * - The browser-driven sources (daily: true) run on the first scan that starts 20+ hours after their last run, not in a fixed
 *   00:17 UTC slot (2026-12-25): GitHub skipped that slot for 8 days and those sources were never scanned. The workflow
 *   makes the choice from state/daily.json and passes BROWSER_RUN=1, because it must also install the browser first.
 * - RUN_KIND treats a manual run started with as_schedule like the cron, because GitHub starts the cron ~every 9h, not 3h.
 * - The weekly steps run on the first scheduled scan of each week, chosen by the workflow from state/daily.json (WEEKLY_RUN=1),
 *   for the same reason as the browser sources: GitHub can skip any fixed slot.
 * - BACKLOG=1 (the weekly run, or the workflow's `backlog` input) also scores up to BACKLOG_MAX_SCORED still-open roles
 *   that are older than MAX_AGE_DAYS and were never scored (src/backlog.ts). Their digest subject starts with "Backlog sweep:".
 * - A startup posting that repeats a title and location scored in the last 30 days is dropped as a duplicate (src/repost.ts): Clera
 *   reposted the same openings every 5-7 days and got emailed twice.
 * - Each scan mails its matches as soon as it finishes (src/email-plan.ts, 2026-12-26). The daily summary rides inside a digest
 *   when there is one.
 * - A company with `morning_email` in the private preferences is mailed once a day on its own (isMorningEmailDue), and is left out
 *   of the digest and of the daily summary's near-misses. Its matches still reach the board after every scan.
 * - Those companies are also scanned in a second pass, after every other company, and scored last (2026-12-26). Under the
 *   MAX_SCORED_PER_RUN cap their many roles can then never push another company's role to a later run.
 * - CLEAR_PENDING=1 (the workflow's `clear_pending` input) drops the matches already waiting for a digest, so matches that
 *   were emailed by hand are not mailed again. It runs inside a scan, so the scan's lock keeps two writers off the state.
 * - Every saved run also writes runs/<time>.json (src/runs.ts), which the workflow uploads for the board to read. The board
 *   builds its To Apply rows from that file, so the scanner holds no database key and writes to no database.
 * - Every saved run rewrites state/pipeline.json (companies, groups, health, Jev usage) and adds its scored postings
 *   to state/postings.json, the two files the pipeline page reads. It also adds a record of every new role it saw, with
 *   what happened to it, to state/runs.json for the page's Run history tab (see src/runs.ts).
 * - A role the board records as applied, rejected, skipped or closed is dropped before scoring, new or backlog
 *   (src/applied.ts). Run history shows it as "duplicate" with a note, the outcomes the board knows.
 * - A role whose description could not be fetched (its source has a describe step) is not scored from the title and not
 *   marked seen, so the next run retries it (F1). After MAX_FETCH_TRIES runs it is marked seen and logged as an error with a
 *   "fetch-failed" note. These roles are left out of the "every scoring call failed" alarm, since no scoring call was made.
 * - The same alarm ignores restricted roles for the same reason (see src/scoring-alarm.ts).
 * Proven by: not tested; checked with `npm run list`, `npm run dry-run`, and a stub describe that always throws (see the PR body).
 *   The per-company min_score bar is not tested either.
 */
import { appendFile } from "node:fs/promises";
import pLimit from "p-limit";
import { isDecided, loadDecidedRoles } from "./applied.js";
import { backlogCandidates, loadHistory, type History } from "./backlog.js";
import { companyRule, isCandidate, requiresRestrictedStatus } from "./filter.js";
import { renderDailySummary, sendDailySummary, sendDigest, sendMorningEmail } from "./notify.js";
import { loadPending, mergePending, savePending, withoutDescription } from "./pending.js";
import { writePipeline } from "./pipeline.js";
import { savePostings, toSavedPosting } from "./postings.js";
import { isRepost, loadRecentStartupKeys } from "./repost.js";
import { runRole, saveRun, saveRunResult, scoredRole, type RunRecord } from "./runs.js";
import { isScoringBroken } from "./scoring-alarm.js";
import { jevRunUsage, scoreJob } from "./score.js";
import { isMorningEmailDue, planEmail } from "./email-plan.js";
import { SOURCES, WATCHLIST } from "./sources/index.js";
import { catchUpStart, isFailedReport, loadDaily, loadFetchFailures, loadHealth, loadSeen, recordFetchFailure, recordRun, saveDaily, saveFetchFailures, saveHealth, saveSeen, seenKey } from "./state.js";
import { manualChecks, writeStatus } from "./status.js";
import type { Job, ScoredJob, Source } from "./types.js";

const DRY_RUN = process.env.DRY_RUN === "1";
/** "schedule" for the cron and for manual runs started with as_schedule (the Mac trigger); else GitHub's event name. */
const RUN_KIND = process.env.RUN_KIND || process.env.GITHUB_EVENT_NAME;
// Set by the workflow when the browser-driven sources are due (see "Choose browser scan" in watch.yml).
const BROWSER_RUN = process.env.BROWSER_RUN === "1";
// Set by the workflow on the first scheduled scan of the week (see "Choose weekly steps" in watch.yml).
const WEEKLY_RUN = process.env.WEEKLY_RUN === "1";
// Set by the workflow's `clear_pending` input.
const CLEAR_PENDING = process.env.CLEAR_PENDING === "1";
/** Fetch and filter only: no scoring, email, or state writes. For checking sources locally. */
const LIST_ONLY = process.env.LIST_ONLY === "1";
const MIN_SCORE = Number(process.env.MIN_SCORE ?? 7);
/** Referral postings (a colleague passes the resume on) are worth a look at a lower bar. */
const REFERRAL_MIN_SCORE = Number(process.env.REFERRAL_MIN_SCORE ?? 5);
/** Caps LLM spend per run. Overflow stays unseen and is picked up next run. */
const MAX_SCORED_PER_RUN = Number(process.env.MAX_SCORED_PER_RUN ?? 150);
/** Runs that may fail to fetch a role's description before it is marked seen anyway, so a dead link cannot loop forever. */
const MAX_FETCH_TRIES = Number(process.env.MAX_FETCH_TRIES || 3);
/** Only postings this recent are scored; older ones are marked seen without spending on them. */
const MAX_AGE_DAYS = Number(process.env.MAX_AGE_DAYS || 2);
/** Backlog sweep (BACKLOG=1, weekly): also scores still-open roles that were never scored because they were older than MAX_AGE_DAYS. */
const BACKLOG = process.env.BACKLOG === "1";
const BACKLOG_MAX_AGE_DAYS = Number(process.env.BACKLOG_MAX_AGE_DAYS || 150);
/** Backlog roles scored per sweep, newest first, so a sweep stays well inside the 30-minute job limit. The rest wait for the next sweep. */
const BACKLOG_MAX_SCORED = Number(process.env.BACKLOG_MAX_SCORED || 200);
/** A company's first run scores its backlog this far back, since nothing it lists was ever shown to us. */
const BOOTSTRAP_MAX_AGE_DAYS = Number(process.env.BOOTSTRAP_MAX_AGE_DAYS || 60);
/** A company counts as bootstrapping this long after its first run, so backlog left over from that run is still scored. */
const BOOTSTRAP_WINDOW_DAYS = 2;
// Actions passes an empty string when the `only` input is blank, which must mean "all sources".
const ONLY_LIST = (process.env.ONLY ?? "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
const ONLY = ONLY_LIST.length > 0 ? ONLY_LIST : undefined;

/**
 * Postings with a date are fresh if posted within MAX_AGE_DAYS, or within BOOTSTRAP_MAX_AGE_DAYS while the company is bootstrapping.
 * After an outage they are also fresh if posted since the last good scan (`catchUpFromMs`), with MAX_AGE_DAYS to spare.
 * Postings without a date (Meta) are fresh unless this is the company's very first run, when we cannot tell how old they are.
 */
function isRecent(job: Job, companyBootstrapping: boolean, companyFirstRun: boolean, catchUpFromMs: number | undefined): boolean {
  const posted = job.postedAt ? Date.parse(job.postedAt) : NaN;
  if (Number.isNaN(posted)) return !companyFirstRun;
  let maxAgeDays = MAX_AGE_DAYS;
  if (companyBootstrapping) {
    maxAgeDays = Math.max(MAX_AGE_DAYS, BOOTSTRAP_MAX_AGE_DAYS);
  } else if (catchUpFromMs !== undefined) {
    const daysSinceLastGoodScan = (Date.now() - catchUpFromMs) / (24 * 60 * 60 * 1000);
    maxAgeDays = Math.min(daysSinceLastGoodScan + MAX_AGE_DAYS, BOOTSTRAP_MAX_AGE_DAYS);
  }
  return Date.now() - posted <= maxAgeDays * 24 * 60 * 60 * 1000;
}

/** "Grafana Labs" + "Senior Full-Stack Engineer" and "grafana labs" + "Senior FullStack Engineer" give the same key. */
function postingKey(job: Job): string {
  const company = job.company.toLowerCase().replace(/[^a-z0-9]/g, "");
  const title = job.title.toLowerCase().replace(/[^a-z0-9]/g, "");
  return `${company}|${title}`;
}

/** True for a company whose matches are mailed once each morning instead of after every scan. */
function goesInMorningEmail(job: { company: string }): boolean {
  return companyRule(job.company)?.morning_email === true;
}

interface SourceReport {
  company: string;
  listed: number;
  candidates: number;
  fresh: number;
  stale: number;
  error?: string;
  /** The source is trusted when it lists nothing (watchlist.yaml `may_be_empty`). */
  mayBeEmpty?: boolean;
}

async function collect(
  source: Source,
  seen: Record<string, string>,
  history: History,
  catchUpFromMs: number | undefined,
): Promise<{ report: SourceReport; candidates: Job[]; fresh: Job[]; stale: Job[]; backlog: Job[] }> {
  try {
    // A few listing APIs occasionally return a posting with no title; skip it rather than fail the whole source.
    const jobs = (await source.list())
      .filter((j) => typeof j.title === "string" && j.title.length > 0)
      .map((j) => ({ ...j, source: source.company, category: source.category ?? "bigtech", ...(source.referral ? { referral: source.referral } : {}) }));
    const unique = [...new Map(jobs.map((j) => [j.id, j])).values()];
    const candidates = unique.filter((j) => isCandidate(j));
    // Keyed by source, not company, so multi-company boards (YC) stay separate from a company's own board.
    const unseen = candidates.filter((j) => !seen[seenKey(source.company, j.id)]);
    const firstSeenTimes = Object.entries(seen)
      .filter(([k]) => k.startsWith(`${source.company}:`))
      .map(([, date]) => Date.parse(date));
    const firstRun = firstSeenTimes.length === 0;
    // The earliest seen date is when the company's first run happened.
    const bootstrapping = firstRun || Date.now() - Math.min(...firstSeenTimes) < BOOTSTRAP_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    const fresh = unseen.filter((j) => isRecent(j, bootstrapping, firstRun, catchUpFromMs));
    let stale = unseen.filter((j) => !isRecent(j, bootstrapping, firstRun, catchUpFromMs));
    // Backlog sweep: old roles that are still open and were never scored. They are scored below instead of being called stale.
    let backlog: Job[] = [];
    if (BACKLOG) {
      const freshIds = new Set(fresh.map((j) => j.id));
      backlog = backlogCandidates(candidates, source.company, history.handled, Date.now(), BACKLOG_MAX_AGE_DAYS, history.unknownSeen).filter((j) => !freshIds.has(j.id));
      const backlogIds = new Set(backlog.map((j) => j.id));
      stale = stale.filter((j) => !backlogIds.has(j.id));
    }
    return {
      report: {
        company: source.company,
        listed: unique.length,
        candidates: candidates.length,
        fresh: fresh.length,
        stale: stale.length,
        ...(source.mayBeEmpty ? { mayBeEmpty: true } : {}),
      },
      candidates,
      fresh,
      stale,
      backlog,
    };
  } catch (err) {
    return {
      report: { company: source.company, listed: 0, candidates: 0, fresh: 0, stale: 0, error: String(err) },
      candidates: [],
      fresh: [],
      stale: [],
      backlog: [],
    };
  }
}

async function main(): Promise<void> {
  const seen = await loadSeen();
  const fetchFailures = await loadFetchFailures();
  // The browser-driven sources run when the workflow says they are due, and on any manual or ONLY run.
  const dailyRun = BROWSER_RUN || RUN_KIND === "workflow_dispatch" || !!ONLY;
  const sources = SOURCES.filter(
    (s) => (ONLY ? ONLY.includes(s.company.toLowerCase()) : true) && (dailyRun || !s.daily),
  );
  if (sources.length === 0) throw new Error(`No sources selected (ONLY=${process.env.ONLY ?? ""})`);
  const bySource = new Map(sources.map((s) => [s.company, s]));

  let history: History = { handled: new Set(), unknownSeen: new Map() };
  if (BACKLOG) history = await loadHistory();
  const health = await loadHealth();
  const collectAll = (batch: Source[]) =>
    Promise.all(batch.map((s) => collect(s, seen, history, catchUpStart(health[s.company], Date.now()))));
  // Two passes: every other company first, then the ones with a morning email.
  const firstPass = await collectAll(sources.filter((s) => !goesInMorningEmail(s)));
  const secondPass = await collectAll(sources.filter(goesInMorningEmail));
  const collected = [...firstPass, ...secondPass];
  const reports = collected.map((c) => c.report);
  const now = new Date().toISOString();

  // Every posting the companies' own boards list right now, seen or not, so a later aggregator copy is still caught.
  // A job whose company differs from its source came from an aggregator (Himalayas, YC, HN).
  const boardKeys = new Set(
    collected
      .flatMap((c) => c.candidates)
      .filter((j) => j.company === j.source)
      .map(postingKey),
  );
  const duplicates: Job[] = [];
  // Startups repost the same opening under a new id; one scored in the last 30 days is not scored or emailed again.
  const recentStartupKeys = await loadRecentStartupKeys(Date.now(), 30);
  for (const c of collected) {
    const kept: Job[] = [];
    for (const job of c.fresh) {
      const fromAggregator = job.company !== job.source;
      if ((fromAggregator && boardKeys.has(postingKey(job))) || isRepost(job, recentStartupKeys)) {
        duplicates.push(job);
      } else {
        kept.push(job);
      }
    }
    c.fresh = kept;
    c.report.fresh = kept.length;
  }
  // Roles already applied to, rejected or skipped on the board are not scored or emailed again.
  const decidedRoles = await loadDecidedRoles();
  const alreadyDecided: Job[] = [];
  const dropDecided = (jobs: Job[]): Job[] => {
    const kept: Job[] = [];
    for (const job of jobs) {
      if (isDecided(job, decidedRoles)) {
        alreadyDecided.push(job);
      } else {
        kept.push(job);
      }
    }
    return kept;
  };
  for (const c of collected) {
    c.fresh = dropDecided(c.fresh);
    c.backlog = dropDecided(c.backlog);
    c.report.fresh = c.fresh.length;
  }
  // Marked seen like stale postings, so the aggregator copy is not reconsidered on later runs.
  for (const job of [...collected.flatMap((c) => c.stale), ...duplicates, ...alreadyDecided]) seen[seenKey(job.source ?? job.company, job.id)] = now;
  // New roles first, then the backlog newest first across all companies, so the cap never starves a new role.
  const backlogQueue = collected
    .flatMap((c) => c.backlog)
    .sort((a, b) => (Date.parse(b.postedAt ?? "") || 0) - (Date.parse(a.postedAt ?? "") || 0))
    .slice(0, BACKLOG_MAX_SCORED);
  const freshFirstPass = firstPass.flatMap((c) => c.fresh);
  const freshSecondPass = secondPass.flatMap((c) => c.fresh);
  // The backlog gets its own allowance on top of MAX_SCORED_PER_RUN, otherwise the 150 cap would silently shrink a 200 sweep.
  const queue = [...freshFirstPass, ...backlogQueue, ...freshSecondPass].slice(0, MAX_SCORED_PER_RUN + backlogQueue.length);

  if (LIST_ONLY) {
    console.table(reports);
    console.log(`Dropped ${duplicates.length} aggregator copies of postings also on the company's own board.`);
    console.log(`Dropped ${alreadyDecided.length} roles already applied to, rejected or skipped.`);
    for (const job of collected.flatMap((c) => c.fresh)) {
      console.log(`${job.company} | ${job.title} | ${job.locations.slice(0, 2).join("; ")} | ${job.url}`);
    }
    for (const job of backlogQueue) {
      console.log(`BACKLOG ${job.company} | ${job.title} | posted ${job.postedAt?.slice(0, 10)} | ${job.url}`);
    }
    return;
  }

  const limit = pLimit(4);
  const scored: ScoredJob[] = [];
  /** Roles that reached the scorer. Restricted and fetch-failed roles never do, so they cannot signal a scoring outage. */
  let scoringCallsMade = 0;
  const scoreErrors: string[] = [];
  /** Jobs whose scoring threw; listed in the run record so a failed role is still visible. */
  const erroredJobs: Job[] = [];
  /** Skipped before scoring because of a restricted-status requirement (see requiresRestrictedStatus). */
  const restricted: { job: Job; match: string }[] = [];
  /** Description fetch failed. Left unseen to retry next run, or marked seen after MAX_FETCH_TRIES. */
  const fetchFailed: { job: Job; note: string }[] = [];
  await Promise.all(
    queue.map((job) =>
      limit(async () => {
        try {
          const source = bySource.get(job.source ?? job.company);
          if (!job.description && source?.describe) {
            const description = await source.describe(job).catch(() => undefined);
            if (description) job.description = description;
          }
          const match = requiresRestrictedStatus(job);
          const key = seenKey(job.source ?? job.company, job.id);
          // The source can fetch descriptions but none arrived: do not score from the title alone (that caps the score at 6).
          const descriptionMissing = !job.description && source?.describe !== undefined;
          if (match) {
            restricted.push({ job, match });
          } else if (descriptionMissing) {
            const outcome = recordFetchFailure(fetchFailures, seen, key, new Date().toISOString(), MAX_FETCH_TRIES);
            const tries = fetchFailures[key] ?? MAX_FETCH_TRIES;
            fetchFailed.push({ job, note: `fetch-failed ${tries}/${MAX_FETCH_TRIES}, ${outcome === "retry" ? "will retry next run" : "marked seen"}` });
            return;
          } else {
            scoringCallsMade += 1;
            scored.push(await scoreJob(job));
          }
          delete fetchFailures[key];
          seen[key] = new Date().toISOString();
        } catch (err) {
          scoreErrors.push(String(err));
          erroredJobs.push(job);
        }
      }),
    ),
  );

  const matches = scored.filter((j) => {
    // A company with its own bar in the private preferences skips the normal one.
    const companyMinScore = companyRule(j.company)?.min_score;
    if (companyMinScore !== undefined) return j.score >= companyMinScore;
    if (j.referral) return j.score >= REFERRAL_MIN_SCORE;
    return j.score >= MIN_SCORE;
  });
  const discoveredNames = new Set(sources.filter((s) => s.discovered).map((s) => s.company));
  // Discovered boards are best effort: a small company emptying its board should not raise a warning.
  const watchlistReports = reports.filter((r) => !discoveredNames.has(r.company));
  // A source listing zero jobs almost always means its API changed, so it counts as broken unless it may be empty.
  const failing = watchlistReports.filter(isFailedReport);
  // If every scoring call failed (e.g. out of API credits), nothing can ever match. Alert instead of passing silently.
  // Restricted and fetch-failed roles never reached the scorer, so only real scoring calls can mean an outage.
  const scoringBroken = isScoringBroken(scoringCallsMade, scored.length);
  if (scoringBroken) failing.push({ company: "TypeSafe scoring", listed: 0, candidates: 0, fresh: 0, stale: 0, error: scoreErrors[0] ?? "unknown" });

  // Totals only: this log is public, and one row per company would publish the private watchlist.
  const sourceErrors = reports.filter((r) => r.error).length;
  const summary = [
    `## Job watcher run`,
    `Scanned ${reports.length} sources, ${sourceErrors} with errors. Scored ${scored.length} new postings, ${matches.length} matched.`,
    `Dropped ${alreadyDecided.length} roles already decided on the board.`,
    `Skipped ${restricted.length} restricted-status roles and ${duplicates.length} aggregator copies of postings also on the company's own board. ${scoreErrors.length} scoring errors.`,
  ].join("\n");
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary + "\n");

  if (DRY_RUN) return;
  // Matches are saved in state/pending.json before any mail goes out and cleared only after the digest was sent, so a mail
  // failure loses nothing: the next scan sends them.
  const pending = await loadPending();
  // A manual run can drop the matches that are already waiting, for when they were sent by hand. This run's own matches stay.
  if (CLEAR_PENDING) {
    console.log(`Dropped ${pending.matches.length} waiting matches from the digest queue.`);
    pending.matches = [];
    pending.belowThreshold = 0;
  }
  const backlogKeys = new Set(backlogQueue.map((j) => `${j.source ?? j.company}:${j.id}`));
  const newMatches = matches.map((job) => {
    const waiting = withoutDescription(job);
    if (backlogKeys.has(`${job.source ?? job.company}:${job.id}`)) return { ...waiting, fromBacklog: true };
    return waiting;
  });
  pending.matches = mergePending(pending.matches, newMatches);
  pending.belowThreshold += scored.length - matches.length;
  await savePending(pending);
  await saveSeen(seen);
  // Roles that went stale or were marked seen elsewhere no longer need a retry count.
  for (const key of Object.keys(fetchFailures)) {
    if (seen[key]) delete fetchFailures[key];
  }
  await saveFetchFailures(fetchFailures);

  recordRun(health, watchlistReports, now);
  await saveHealth(health);
  await writeStatus(WATCHLIST, health, now);
  // Discovered boards never enter health.json, so their listed counts come from this run's reports.
  const listedThisRun = new Map(reports.map((r) => [r.company, r.listed]));
  const pipelineCompanies = await writePipeline(WATCHLIST, health, listedThisRun, jevRunUsage, now);
  await savePostings(scored, discoveredNames, now);
  const runUrl = process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : undefined;
  const runRecord: RunRecord = {
    at: now,
    kind: RUN_KIND ?? "local",
    ...(runUrl ? { runUrl } : {}),
    sources: reports.length,
    failing: failing.length,
    listed: reports.reduce((sum, r) => sum + r.listed, 0),
    roles: [
      ...scored.map(scoredRole),
      ...restricted.map(({ job, match }) => runRole(job, "restricted", { note: match })),
      ...erroredJobs.map((job) => runRole(job, "error")),
      // Reuses the "error" outcome because the board's Run history only knows the existing outcomes.
      ...fetchFailed.map(({ job, note }) => runRole(job, "error", { note })),
      ...collected.flatMap((c) => c.stale).map((job) => runRole(job, "stale")),
      ...duplicates.map((job) => runRole(job, "duplicate")),
      ...alreadyDecided.map((job) => runRole(job, "duplicate", { note: "already decided on the board" })),
    ],
  };
  await saveRun(runRecord);
  // The same record plus this run's scored postings, as one file for the board to pick up from S3.
  const runPostings = scored.map((job) => toSavedPosting(job, discoveredNames, now));
  let companies;
  if (!ONLY) companies = pipelineCompanies.map((company) => ({ ...company, ...health[company.name] }));
  await saveRunResult(runRecord, runPostings, companies);

  // Daily summary: roll this run into the day's totals, and email them once ~a day. Checked on every scheduled run
  // rather than one fixed slot, because GitHub sometimes skips scheduled runs.
  const daily = await loadDaily();
  daily.runs += 1;
  daily.scored += scored.length;
  daily.matches += matches.length;
  daily.nearMisses = [
    ...daily.nearMisses,
    ...scored.filter((j) => j.score < MIN_SCORE).map(({ company, title, url, score, reason }) => ({ company, title, url, score, reason })),
  ]
    .filter((j) => !goesInMorningEmail(j))
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);
  const hoursSinceSummary = (Date.now() - Date.parse(daily.lastSummaryAt)) / 3_600_000;
  const summaryDue = RUN_KIND === "schedule" && hoursSinceSummary >= 20;
  const morningMatches = pending.matches.filter(goesInMorningEmail);
  const digestMatches = pending.matches.filter((m) => !goesInMorningEmail(m));
  if (isMorningEmailDue(pending.morningSentAt, Date.now())) {
    // With nothing waiting, the day still counts as done, so a match found later today waits for tomorrow morning.
    if (morningMatches.length > 0) await sendMorningEmail(morningMatches);
    // Saved at once, so a failure in the digest below cannot send this email twice.
    pending.matches = digestMatches;
    pending.morningSentAt = new Date().toISOString();
    await savePending(pending);
  }
  const plan = planEmail({ pendingCount: digestMatches.length, scoringBroken, summaryDue });
  const checks = manualChecks(WATCHLIST, health);
  if (plan.digest) {
    const allFromBacklog = digestMatches.every((m) => m.fromBacklog);
    const summaryHtml = plan.foldSummary ? renderDailySummary(daily, checks).html : "";
    await sendDigest(digestMatches, pending.belowThreshold, failing, allFromBacklog ? "Backlog sweep: " : "", summaryHtml);
    // Morning-email matches that are not due yet stay in the queue.
    pending.matches = pending.matches.filter(goesInMorningEmail);
    pending.belowThreshold = 0;
  } else if (plan.summaryAlone) {
    await sendDailySummary(daily, checks);
  } else if (plan.alertNow) {
    await sendDigest([], 0, failing);
  }
  if (plan.foldSummary || plan.summaryAlone) {
    const summarySentAt = new Date().toISOString();
    Object.assign(daily, { since: summarySentAt, lastSummaryAt: summarySentAt, runs: 0, scored: 0, matches: 0, nearMisses: [] });
  }
  await savePending(pending);
  // An ONLY run scans a few companies, so it does not count as the day's browser scan.
  if (dailyRun && !ONLY) daily.lastBrowserRunAt = new Date().toISOString();
  if (WEEKLY_RUN) daily.lastWeeklyRunAt = new Date().toISOString();
  await saveDaily(daily);

  if (watchlistReports.length > 0 && failing.length === watchlistReports.length) throw new Error("Every source failed");
  // Fail the Actions run too, so GitHub's own failure email fires even if Gmail is the thing that broke.
  // The error text itself is in the alert email; the public log only says that it happened.
  if (scoringBroken) throw new Error("Every scoring call failed (details are in the alert email)");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
