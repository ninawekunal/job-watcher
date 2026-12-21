/**
 * Morning catch-up for sources that failed in the scheduled GitHub Actions runs.
 * Lists those sources from this laptop, keeps title and location matches posted since the source's last good run,
 * skips anything already in state/seen.json or already sent by an earlier catch-up, scores the rest, and writes
 * a digest (HTML) plus a JSON summary. It never writes repo state and never sends email: the caller sends it.
 *
 * Usage:
 *   npx tsx scripts/catchup.ts --sources "Stripe,Nvidia" [--out DIR]   list, score, write DIR/catchup.{html,json}
 *   npx tsx scripts/catchup.ts --mark DIR/catchup.json                   record the sent jobs in the ledger
 *
 * Ledger: ~/.job-watcher/catchup-seen.json (local only, so the Actions state files stay conflict-free).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import pLimit from "p-limit";
import { isCandidate, requiresRestrictedStatus } from "../src/filter.js";
import { renderDigest, type FailingSource } from "../src/notify.js";
import { scoreJob } from "../src/score.js";
import { careersUrl, SOURCES, WATCHLIST } from "../src/sources/index.js";
import { seenKey } from "../src/state.js";
import type { Job, ScoredJob } from "../src/types.js";

const MIN_SCORE = Number(process.env.MIN_SCORE ?? 7);
const DAY = 24 * 60 * 60 * 1000;
/** Look back to the source's last good run, but never less than 2 days or more than 14. */
const MIN_LOOKBACK_DAYS = 2;
const MAX_LOOKBACK_DAYS = 14;
const LEDGER = join(homedir(), ".job-watcher", "catchup-seen.json");
const ROOT = new URL("../", import.meta.url);

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function readJson<T>(path: string | URL, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

interface Summary {
  generatedAt: string;
  subject: string;
  matches: { key: string; company: string; title: string; url: string; score: number; postedAt?: string }[];
  belowThreshold: number;
  sources: { company: string; listed: number; considered: number; error?: string; careers?: string }[];
}

async function mark(file: string): Promise<void> {
  const summary = await readJson<Summary>(file, { matches: [] } as unknown as Summary);
  const ledger = await readJson<Record<string, string>>(LEDGER, {});
  const now = new Date().toISOString();
  for (const m of summary.matches) ledger[m.key] = now;
  await mkdir(join(homedir(), ".job-watcher"), { recursive: true });
  await writeFile(LEDGER, JSON.stringify(ledger, null, 2) + "\n");
  console.log(`Marked ${summary.matches.length} jobs as sent in ${LEDGER}`);
}

async function main(): Promise<void> {
  const markFile = arg("mark");
  if (markFile) return mark(markFile);

  const wanted = (arg("sources") ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!wanted.length) throw new Error('Pass --sources "Company A,Company B"');
  const out = arg("out") ?? join(homedir(), ".job-watcher", "catchup");
  await mkdir(out, { recursive: true });

  const seen = await readJson<Record<string, string>>(new URL("state/seen.json", ROOT), {});
  const health = await readJson<Record<string, { lastOkAt?: string }>>(new URL("state/health.json", ROOT), {});
  const ledger = await readJson<Record<string, string>>(LEDGER, {});

  const sources = SOURCES.filter((s) => wanted.includes(s.company.toLowerCase()));
  const unknown = wanted.filter((w) => !sources.some((s) => s.company.toLowerCase() === w));
  if (unknown.length) console.log(`Not in watchlist (skipped): ${unknown.join(", ")}`);

  const report: Summary["sources"] = [];
  const queue: Job[] = [];
  for (const source of sources) {
    const entry = WATCHLIST.find((e) => e.name === source.company);
    const careers = entry ? careersUrl(entry) : undefined;
    const lastOk = Date.parse(health[source.company]?.lastOkAt ?? "") || Date.now() - MIN_LOOKBACK_DAYS * DAY;
    const since = Math.min(Date.now() - MIN_LOOKBACK_DAYS * DAY, Math.max(Date.now() - MAX_LOOKBACK_DAYS * DAY, lastOk - DAY));
    try {
      const jobs = (await source.list()).filter((j) => typeof j.title === "string" && j.title.length > 0);
      const unique = [...new Map(jobs.map((j) => [j.id, j])).values()];
      const fresh = unique
        .filter((j) => isCandidate(j))
        .filter((j) => !seen[seenKey(source.company, j.id)] && !ledger[seenKey(source.company, j.id)])
        // Postings without a date (a few boards) are kept: the ledger stops them from repeating.
        .filter((j) => !j.postedAt || Date.parse(j.postedAt) >= since)
        .map((j) => ({ ...j, source: source.company, category: source.category ?? "bigtech", ...(source.referral ? { referral: source.referral } : {}) }));
      queue.push(...fresh);
      report.push({ company: source.company, listed: unique.length, considered: fresh.length, ...(careers ? { careers } : {}) });
    } catch (err) {
      report.push({ company: source.company, listed: 0, considered: 0, error: String(err), ...(careers ? { careers } : {}) });
    }
  }

  const limit = pLimit(4);
  const scored: ScoredJob[] = [];
  await Promise.all(
    queue.map((job) =>
      limit(async () => {
        const source = sources.find((s) => s.company === job.source);
        if (!job.description && source?.describe) job.description = await source.describe(job).catch(() => undefined);
        if (requiresRestrictedStatus(job)) return;
        try {
          scored.push(await scoreJob(job));
        } catch (err) {
          console.log(`Scoring failed for ${job.company}: ${job.title}: ${String(err)}`);
        }
      }),
    ),
  );

  const matches = scored.filter((j) => j.score >= (j.referral ? 5 : MIN_SCORE));
  const failing: FailingSource[] = report.filter((r) => r.error).map((r) => ({ company: r.company, error: r.error }));
  const { subject, html } = renderDigest(matches, scored.length - matches.length, failing, Infinity);
  const summary: Summary = {
    generatedAt: new Date().toISOString(),
    subject: matches.length ? `Catch-up: ${subject}` : `Catch-up: no missed matches from ${sources.length} failing sources`,
    matches: matches.map((j) => ({ key: seenKey(j.source ?? j.company, j.id), company: j.company, title: j.title, url: j.url, score: j.score, ...(j.postedAt ? { postedAt: j.postedAt } : {}) })),
    belowThreshold: scored.length - matches.length,
    sources: report,
  };
  await writeFile(join(out, "catchup.html"), html);
  await writeFile(join(out, "catchup.json"), JSON.stringify(summary, null, 2) + "\n");
  console.table(report.map(({ company, listed, considered, error }) => ({ company, listed, considered, error: error?.slice(0, 80) ?? "" })));
  console.log(`${matches.length} matches at ${MIN_SCORE}+ from ${scored.length} scored. Wrote ${join(out, "catchup.html")} and catchup.json`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
