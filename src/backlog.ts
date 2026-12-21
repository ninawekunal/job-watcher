/**
 * Review guide
 * Read first: backlogCandidates.
 * Decisions:
 * - Why this exists: a company's first run (and any outage) marked every role older than MAX_AGE_DAYS as seen without scoring,
 *   so still-open roles were never shown. Yoodli's two Senior Backend roles (posted Aug 13 and Sep 8) were lost this way.
 *   About 630 such matches were open on watchlist boards on 2026-12-16.
 * - A role is backlog if it matches the filters, was never scored or skipped as restricted, and was posted within `maxAgeDays`.
 *   Undated roles (Meta, Whatnot) are left to the normal flow, since their age is unknown and Meta alone lists 1,000.
 * - Own-board roles only: aggregator copies (Himalayas, YC, HN) of a role are already deduplicated against the company board.
 * - Newest first, so the cap keeps the roles that are most likely still open.
 * Proven by: src/tests/backlog.test.ts.
 */
import { readFile } from "node:fs/promises";
import type { Job } from "./types.js";

const POSTINGS_PATH = new URL("../state/postings.json", import.meta.url);
const RUNS_PATH = new URL("../state/runs.json", import.meta.url);
const DAY_MS = 24 * 60 * 60 * 1000;

/** Keys (`source:id`) of roles that were scored, or skipped as restricted: neither needs another look. */
export async function loadHandledKeys(): Promise<Set<string>> {
  const handled = new Set<string>();
  try {
    const postings = JSON.parse(await readFile(POSTINGS_PATH, "utf8")) as { key: string }[];
    for (const p of postings) handled.add(p.key);
  } catch {
    // No postings file yet: nothing was scored.
  }
  try {
    const runs = JSON.parse(await readFile(RUNS_PATH, "utf8")) as { roles: { key: string; outcome: string }[] }[];
    for (const run of runs) {
      for (const role of run.roles) {
        if (role.outcome === "scored" || role.outcome === "restricted") handled.add(role.key);
      }
    }
  } catch {
    // No runs file yet.
  }
  return handled;
}

/** Still-open, filter-matching, dated roles from the company's own board that were never scored. Newest first. */
export function backlogCandidates(
  candidates: Job[],
  sourceName: string,
  handledKeys: Set<string>,
  nowMs: number,
  maxAgeDays: number,
): Job[] {
  const result: { job: Job; postedMs: number }[] = [];
  for (const job of candidates) {
    if (job.company !== sourceName) continue;
    if (handledKeys.has(`${sourceName}:${job.id}`)) continue;
    const postedMs = job.postedAt ? Date.parse(job.postedAt) : NaN;
    if (Number.isNaN(postedMs)) continue;
    if (nowMs - postedMs > maxAgeDays * DAY_MS) continue;
    result.push({ job, postedMs });
  }
  result.sort((a, b) => b.postedMs - a.postedMs);
  return result.map((r) => r.job);
}
