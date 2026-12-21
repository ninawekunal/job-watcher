/**
 * Review guide
 * Read first: repostKey, isRepost.
 * Decisions:
 * - Startups repost the same opening under a new id (Clera did it every 5-7 days, so 11 matches were emailed twice). A startup posting
 *   whose company, title and locations match one scored in the last 30 days is dropped as a duplicate before scoring.
 * - Startups only. Big tech lists many different teams under one title (Meta "Software Engineer" had 12 scored copies), so a
 *   title match there is not a repost.
 * Proven by: src/tests/repost.test.ts.
 */
import { readFile } from "node:fs/promises";
import type { Job } from "./types.js";

const POSTINGS_PATH = new URL("../state/postings.json", import.meta.url);
const DAY_MS = 24 * 60 * 60 * 1000;

/** Same company, title and set of locations, ignoring case, punctuation and order. */
export function repostKey(company: string, title: string, locations: string[]): string {
  const clean = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  const places = locations.map(clean).sort().join(",");
  return `${clean(company)}|${clean(title)}|${places}`;
}

/** Repost keys of startup and discovered-board postings scored within the last `days` days. */
export async function loadRecentStartupKeys(nowMs: number, days: number): Promise<Set<string>> {
  const keys = new Set<string>();
  try {
    const postings = JSON.parse(await readFile(POSTINGS_PATH, "utf8")) as {
      company: string;
      title: string;
      locations: string[];
      group: string;
      scoredAt: string;
    }[];
    for (const p of postings) {
      const isStartup = p.group === "startup" || p.group === "discovered";
      if (isStartup && nowMs - Date.parse(p.scoredAt) <= days * DAY_MS) {
        keys.add(repostKey(p.company, p.title, p.locations));
      }
    }
  } catch {
    // No postings file yet.
  }
  return keys;
}

export function isRepost(job: Job, recentStartupKeys: Set<string>): boolean {
  if (job.category !== "startup") return false;
  return recentStartupKeys.has(repostKey(job.company, job.title, job.locations));
}
