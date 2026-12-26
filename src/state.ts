/**
 * Review guide
 * Read first: catchUpStart, recordRun, recordFetchFailure.
 * Decisions:
 * - After more than a day without a good scan, a source looks back to its last good scan (catchUpStart), because the roles
 *   posted in between are already too old for the normal 2-day window. The look-back stays open for 2 days after the source
 *   returns, so roles that did not fit in the first run, or failed to score, are picked up by the next ones.
 * - An empty board counts as failing, because it usually means the feed changed. Only a source marked `may_be_empty` in
 *   watchlist.yaml is trusted when it lists nothing (Spotify, whose own site also lists 0 jobs, 2026-12-26).
 * - Failed description fetches are counted in state/fetch-failures.json, not in seen.json: every value in seen.json must be
 *   a date, because main.ts and saveSeen run Date.parse on them.
 * Proven by: not tested; the catch-up was checked with a simulated outage, the fetch retry with a stub describe that always throws (see the PR body).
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

/** Totals since the last daily summary email, carried across the 3-hourly runs. */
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
  /** Set when the source comes back after a gap: score roles posted since `catchUpFrom`, until `catchUpUntil`. */
  catchUpFrom?: string;
  catchUpUntil?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** A shorter gap needs no catch-up: roles posted during it still fit in the normal 2-day window. */
const CATCH_UP_AFTER_DAYS = 1;
/** How long the look-back stays open once the source is back. */
const CATCH_UP_WINDOW_DAYS = 2;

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

function isCatchUpOpen(health: SourceHealth, nowMs: number): boolean {
  return health.catchUpUntil !== undefined && Date.parse(health.catchUpUntil) > nowMs;
}

/** The time to look back to, in ms, when a source missed scans for a while. Undefined when it did not. */
export function catchUpStart(health: SourceHealth | undefined, nowMs: number): number | undefined {
  if (!health) return undefined;
  const starts: number[] = [];
  if (health.lastOkAt) {
    const lastOkMs = Date.parse(health.lastOkAt);
    if (nowMs - lastOkMs > CATCH_UP_AFTER_DAYS * DAY_MS) starts.push(lastOkMs);
  }
  if (health.catchUpFrom && isCatchUpOpen(health, nowMs)) starts.push(Date.parse(health.catchUpFrom));
  if (starts.length === 0) return undefined;
  return Math.min(...starts);
}

/** The catch-up fields to save after a run. */
function nextCatchUp(prev: SourceHealth | undefined, failed: boolean, now: string): Pick<SourceHealth, "catchUpFrom" | "catchUpUntil"> {
  if (!prev) return {};
  const nowMs = Date.parse(now);
  const isOpen = isCatchUpOpen(prev, nowMs);
  if (failed) {
    // Still down: keep an open look-back as it is.
    if (isOpen && prev.catchUpFrom && prev.catchUpUntil) {
      return { catchUpFrom: prev.catchUpFrom, catchUpUntil: prev.catchUpUntil };
    }
    return {};
  }
  const startMs = catchUpStart(prev, nowMs);
  if (startMs === undefined) return {};
  // An open look-back keeps its end date, so a source that fails often cannot extend it forever.
  let catchUpUntil = new Date(nowMs + CATCH_UP_WINDOW_DAYS * DAY_MS).toISOString();
  if (isOpen && prev.catchUpUntil) catchUpUntil = prev.catchUpUntil;
  return { catchUpFrom: new Date(startMs).toISOString(), catchUpUntil };
}

/** True when the scan of a source did not work: it errored, or it listed nothing and is not known to be empty at times. */
export function isFailedReport(report: { listed: number; error?: string; mayBeEmpty?: boolean }): boolean {
  if (report.error) return true;
  return report.listed === 0 && !report.mayBeEmpty;
}

/** Records one run's outcome per source. */
export function recordRun(
  state: HealthState,
  reports: { company: string; listed: number; error?: string; mayBeEmpty?: boolean }[],
  now: string,
): void {
  for (const r of reports) {
    const prev = state[r.company];
    const failed = isFailedReport(r);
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
      ...nextCatchUp(prev, failed, now),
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
