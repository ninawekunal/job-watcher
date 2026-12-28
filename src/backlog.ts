/**
 * Review guide
 * Read first: backlogCandidates, wasFreshWhenSeen.
 * Decisions:
 * - Why this exists: a company's first run (and any outage) marked every role older than MAX_AGE_DAYS as seen without scoring,
 *   so still-open roles were never shown. Yoodli's two Senior Backend roles (posted Aug 13 and Sep 8) were lost this way.
 *   About 630 such matches were open on watchlist boards on 2026-12-16.
 * - A role is backlog if it matches the filters, was never scored or skipped as restricted, and was posted within `maxAgeDays`.
 *   Undated roles (Meta, Whatnot) are left to the normal flow, since their age is unknown and Meta alone lists 1,000.
 * - Own-board roles only: aggregator copies (Himalayas, YC, HN) of a role are already deduplicated against the company board.
 * - Newest first, so the cap keeps the roles that are most likely still open.
 * - Records rebuilt from git history have the outcome "unknown": the role was scored, or skipped as too old, and the record does
 *   not say which. It counts as handled only when the role was still fresh on the day it was first seen, so it must have been
 *   scored and emailed then. Without this the sweep emailed such roles a second time (2026-12-27). The rest stay in the sweep.
 * Proven by: src/tests/backlog.test.ts.
 */
import { readFile } from "node:fs/promises";
import type { Job } from "./types.js";

const POSTINGS_PATH = new URL("../state/postings.json", import.meta.url);
const RUNS_PATH = new URL("../state/runs.json", import.meta.url);
const DAY_MS = 24 * 60 * 60 * 1000;
/** Until this day a scan scored postings up to 5 days old; from then on, 2 days. */
const TWO_DAY_WINDOW_FROM = Date.parse("2026-10-28T00:00:00Z");

export interface History {
  /** Keys (`source:id`) of roles that were scored, or skipped as restricted: neither needs another look. */
  handled: Set<string>;
  /** Key -> first time the role was processed, for "unknown" records only. */
  unknownSeen: Map<string, number>;
}

export async function loadHistory(): Promise<History> {
  const handled = new Set<string>();
  const unknownSeen = new Map<string, number>();
  try {
    const postings = JSON.parse(await readFile(POSTINGS_PATH, "utf8")) as { key: string }[];
    for (const p of postings) handled.add(p.key);
  } catch {
    // No postings file yet: nothing was scored.
  }
  try {
    const runs = JSON.parse(await readFile(RUNS_PATH, "utf8")) as { at: string; roles: { key: string; outcome: string }[] }[];
    for (const run of runs) {
      const runMs = Date.parse(run.at);
      for (const role of run.roles) {
        if (role.outcome === "scored" || role.outcome === "restricted") handled.add(role.key);
        if (role.outcome === "unknown") {
          const earlier = unknownSeen.get(role.key) ?? runMs;
          unknownSeen.set(role.key, Math.min(earlier, runMs));
        }
      }
    }
  } catch {
    // No runs file yet.
  }
  return { handled, unknownSeen };
}

/** True when the role was new enough to be scored on the day it was first processed. */
function wasFreshWhenSeen(postedMs: number, seenMs: number): boolean {
  let windowDays = 2;
  if (seenMs < TWO_DAY_WINDOW_FROM) windowDays = 5;
  const ageDays = (seenMs - postedMs) / DAY_MS;
  // -1 allows for a date-only posting date in another time zone. A date far after the record was bumped later, so it is unknown.
  return ageDays >= -1 && ageDays <= windowDays;
}

/** Still-open, filter-matching, dated roles from the company's own board that were never scored. Newest first. */
export function backlogCandidates(
  candidates: Job[],
  sourceName: string,
  handledKeys: Set<string>,
  nowMs: number,
  maxAgeDays: number,
  unknownSeen: Map<string, number> = new Map(),
): Job[] {
  const result: { job: Job; postedMs: number }[] = [];
  for (const job of candidates) {
    if (job.company !== sourceName) continue;
    if (handledKeys.has(`${sourceName}:${job.id}`)) continue;
    const postedMs = job.postedAt ? Date.parse(job.postedAt) : NaN;
    if (Number.isNaN(postedMs)) continue;
    if (nowMs - postedMs > maxAgeDays * DAY_MS) continue;
    const seenMs = unknownSeen.get(`${sourceName}:${job.id}`);
    if (seenMs !== undefined && wasFreshWhenSeen(postedMs, seenMs)) continue;
    result.push({ job, postedMs });
  }
  result.sort((a, b) => b.postedMs - a.postedMs);
  return result.map((r) => r.job);
}
