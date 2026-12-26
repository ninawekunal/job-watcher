/**
 * Review guide
 * Read first: recordFetchFailure.
 * Decisions:
 * - Failed description fetches are counted in state/fetch-failures.json, not in seen.json: every value in seen.json must be
 *   a date, because main.ts and saveSeen run Date.parse on them.
 * Proven by: not tested; checked with a stub describe that always throws (see the PR body).
 */
import { readFile, writeFile } from "node:fs/promises";

const STATE_PATH = new URL("../state/seen.json", import.meta.url);
const RETENTION_DAYS = 90;

/** Key: `${company}:${jobId}`. Value: ISO date the job was first processed. */
export type SeenState = Record<string, string>;

export function seenKey(company: string, id: string): string {
  return `${company}:${id}`;
}

export async function loadSeen(): Promise<SeenState> {
  try {
    return JSON.parse(await readFile(STATE_PATH, "utf8")) as SeenState;
  } catch {
    return {};
  }
}

export async function saveSeen(state: SeenState): Promise<void> {
  const cutoff = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const pruned = Object.fromEntries(
    Object.entries(state)
      .filter(([, date]) => Date.parse(date) >= cutoff)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  await writeFile(STATE_PATH, JSON.stringify(pruned, null, 2) + "\n");
}

const DAILY_PATH = new URL("../state/daily.json", import.meta.url);

/** Near-misses kept for the daily summary. */
export interface NearMiss {
  company: string;
  title: string;
  url: string;
  score: number;
  reason: string;
}

/** Totals since the last daily summary email, carried across the 6-hourly runs. */
export interface DailyState {
  since: string;
  lastSummaryAt: string;
  /** When the browser-driven sources last ran in a full scan. Missing until the first such run. */
  lastBrowserRunAt?: string;
  /** When the weekly steps (board discovery, backlog sweep) last ran. Missing until the first such run. */
  lastWeeklyRunAt?: string;
  runs: number;
  scored: number;
  matches: number;
  nearMisses: NearMiss[];
}

export async function loadDaily(): Promise<DailyState> {
  try {
    return JSON.parse(await readFile(DAILY_PATH, "utf8")) as DailyState;
  } catch {
    const now = new Date().toISOString();
    return { since: now, lastSummaryAt: now, runs: 0, scored: 0, matches: 0, nearMisses: [] };
  }
}

export async function saveDaily(state: DailyState): Promise<void> {
  await writeFile(DAILY_PATH, JSON.stringify(state, null, 2) + "\n");
}

const HEALTH_PATH = new URL("../state/health.json", import.meta.url);

/** Per-source fetch history, keyed by watchlist name. Feeds STATUS.md and the "check by hand" list. */
export interface SourceHealth {
  lastRunAt: string;
  lastOkAt?: string;
  lastError?: string;
  lastErrorAt?: string;
  /** Consecutive runs that errored or listed zero jobs. 0 when the last run was fine. */
  failStreak: number;
  listed: number;
}

export type HealthState = Record<string, SourceHealth>;

export async function loadHealth(): Promise<HealthState> {
  try {
    return JSON.parse(await readFile(HEALTH_PATH, "utf8")) as HealthState;
  } catch {
    return {};
  }
}

export async function saveHealth(state: HealthState): Promise<void> {
  const sorted = Object.fromEntries(Object.entries(state).sort(([a], [b]) => a.localeCompare(b)));
  await writeFile(HEALTH_PATH, JSON.stringify(sorted, null, 2) + "\n");
}

/** Records one run's outcome per source. A source listing zero jobs counts as failing, like the digest warning. */
export function recordRun(
  state: HealthState,
  reports: { company: string; listed: number; error?: string }[],
  now: string,
): void {
  for (const r of reports) {
    const prev = state[r.company];
    const failed = !!r.error || r.listed === 0;
    const lastOkAt = failed ? prev?.lastOkAt : now;
    const lastError = failed ? (r.error ?? "listed 0 jobs").slice(0, 200) : prev?.lastError;
    const lastErrorAt = failed ? now : prev?.lastErrorAt;
    state[r.company] = {
      lastRunAt: now,
      listed: r.listed,
      failStreak: failed ? (prev?.failStreak ?? 0) + 1 : 0,
      ...(lastOkAt ? { lastOkAt } : {}),
      ...(lastError ? { lastError } : {}),
      ...(lastErrorAt ? { lastErrorAt } : {}),
    };
  }
}

const FETCH_FAILURES_PATH = new URL("../state/fetch-failures.json", import.meta.url);

/** Key: seenKey. Value: how many runs in a row could not fetch this role's description. */
export type FetchFailures = Record<string, number>;

export async function loadFetchFailures(): Promise<FetchFailures> {
  try {
    return JSON.parse(await readFile(FETCH_FAILURES_PATH, "utf8")) as FetchFailures;
  } catch {
    return {};
  }
}

export async function saveFetchFailures(failures: FetchFailures): Promise<void> {
  await writeFile(FETCH_FAILURES_PATH, JSON.stringify(failures, null, 2) + "\n");
}

/**
 * A role whose description could not be fetched is not scored and not marked seen, so the next run tries again.
 * After maxTries failed runs it is marked seen so a permanently dead link cannot loop forever.
 * Returns "retry" (left unseen) or "gave-up" (now in `seen`).
 */
export function recordFetchFailure(
  failures: FetchFailures,
  seen: SeenState,
  key: string,
  now: string,
  maxTries: number,
): "retry" | "gave-up" {
  const tries = (failures[key] ?? 0) + 1;
  if (tries >= maxTries) {
    seen[key] = now;
    delete failures[key];
    return "gave-up";
  }
  failures[key] = tries;
  return "retry";
}
