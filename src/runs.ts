/**
 * Review guide
 * Read first: RunRecord, saveRun, RunResult, saveRunResult.
 * Decisions:
 * - state/runs.json keeps one record per saved run, newest first, so the pipeline page's Run history tab can list
 *   every scan and open the roles each one found.
 * - "New roles" are the title-and-location matches the run saw for the first time: scored, restricted (clearance or
 *   citizenship), stale (posted more than MAX_AGE_DAYS ago), duplicate (an aggregator copy of a company-board posting)
 *   or error (scoring failed). Overflow past MAX_SCORED_PER_RUN is left out: it is not marked seen and comes back next run.
 * - Kept 180 days, like postings.json. It must outlast the backlog sweep's 150-day look-back, or old roles are scored again.
 *   Descriptions are not stored, to keep the file small.
 * - Each run also writes one result file, runs/<time>.json, holding its RunRecord and the postings it scored. The workflow
 *   uploads it to the private bucket, and the board reads the files newer than its cursor. A RunRole alone lacks
 *   locations, posted date, pay and lanes, which the board's To Apply and postings tables need, so the postings ride along.
 * - It also carries `companies`, the scan's health snapshot, so the board's Companies page follows every scan. An ONLY run
 *   leaves it out: it reads a few sources, and the rest would show as "not run yet".
 * - The file name is the run's `at` time with ":" swapped for "-". It is fixed-width UTC, so names sort by time, which is
 *   what lets the board ask S3 for "everything after my cursor".
 * Proven by: not tested; checked with a dry run of the runner and one real local run (file shape and name).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { PipelineCompany } from "./pipeline.js";
import type { SavedPosting } from "./postings.js";
import type { SourceHealth } from "./state.js";
import type { Job, ScoredJob } from "./types.js";

const RUNS_PATH = new URL("../state/runs.json", import.meta.url);
const RUN_RESULTS_DIR = new URL("../runs/", import.meta.url);
const RETENTION_DAYS = 180;

/** "unknown" only appears on records rebuilt from git history, which kept no reason or title for skipped roles. */
export type RoleOutcome = "scored" | "restricted" | "stale" | "duplicate" | "error" | "unknown";

export interface RunRole {
  /** `${source}:${id}`, the same key seen.json uses. */
  key: string;
  company: string;
  title: string;
  url: string;
  outcome: RoleOutcome;
  /** Only for scored roles. */
  score?: number;
  verdict?: string;
  /** Why a restricted role was skipped: the phrase that matched. */
  note?: string;
}

export interface RunRecord {
  /** ISO time the run saved its state; also the record's id. */
  at: string;
  /** "schedule", "workflow_dispatch" or "backfill" for records rebuilt from git history. */
  kind: string;
  /** Link to the GitHub Actions run, when the runner knows it. */
  runUrl?: string;
  sources: number;
  failing: number;
  listed: number;
  roles: RunRole[];
}

export function runRole(job: Job, outcome: RoleOutcome, extra: Partial<RunRole> = {}): RunRole {
  return {
    key: `${job.source ?? job.company}:${job.id}`,
    company: job.company,
    title: job.title,
    url: job.url,
    outcome,
    ...extra,
  };
}

export function scoredRole(job: ScoredJob): RunRole {
  return runRole(job, "scored", { score: job.score, verdict: job.verdict });
}

export async function saveRun(record: RunRecord): Promise<void> {
  let runs: RunRecord[] = [];
  try {
    runs = JSON.parse(await readFile(RUNS_PATH, "utf8")) as RunRecord[];
  } catch {
    runs = [];
  }
  const cutoff = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  // A re-run of the same save replaces its record instead of adding a second one.
  const kept = runs.filter((r) => r.at !== record.at && Date.parse(r.at) >= cutoff);
  const next = [record, ...kept].sort((a, b) => b.at.localeCompare(a.at));
  await writeFile(RUNS_PATH, JSON.stringify(next) + "\n");
}

/** One run's result file: everything the board needs from that run, in one object. */
export interface RunResult {
  /** Raised when the shape changes, so the board can refuse a file it does not understand. */
  version: 1;
  run: RunRecord;
  /** The postings this run scored, in the same shape as state/postings.json. */
  postings: SavedPosting[];
  companies?: (PipelineCompany & Partial<SourceHealth>)[] | undefined;
}

/** "2026-12-21T18:17:05.123Z" becomes "2026-12-21T18-17-05.123Z.json": safe as a file name, and still sorts by time. */
export function runResultName(at: string): string {
  return `${at.replaceAll(":", "-")}.json`;
}

export async function saveRunResult(run: RunRecord, postings: SavedPosting[], companies?: RunResult["companies"]): Promise<void> {
  const result: RunResult = { version: 1, run, postings, companies };
  await mkdir(RUN_RESULTS_DIR, { recursive: true });
  await writeFile(new URL(runResultName(run.at), RUN_RESULTS_DIR), JSON.stringify(result) + "\n");
}
