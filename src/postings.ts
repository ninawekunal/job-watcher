/**
 * Review guide
 * Read first: toSavedPosting, savePostings, parsePay, groupOf.
 * Decisions:
 * - state/postings.json keeps every scored posting for 180 days (longer than the
 *   backlog sweep's 150-day look-back, or old roles are scored again), so the pipeline page can filter
 *   by location, pay, score and lane. Descriptions are not stored, to keep the file small.
 * - No source returns pay as a field, so pay is read from the description text: the first "$X - $Y" range. Many
 *   postings state none, and those keep `pay` unset rather than a guess.
 * - Group uses the same four groups as state/pipeline.json: an aggregator copy is "aggregator" even for a big company.
 * - toSavedPosting is shared with the per-run result file (src/runs.ts), so the board gets the same posting shape from both.
 * Proven by: not tested; checked by running parsePay and savePostings on real scored postings.
 */
import { readFile, writeFile } from "node:fs/promises";
import type { PipelineGroup } from "./pipeline.js";
import type { ScoredJob } from "./types.js";

const POSTINGS_PATH = new URL("../state/postings.json", import.meta.url);
const RETENTION_DAYS = 180;

export interface Pay {
  min: number;
  max: number;
  period: "year" | "hour";
  /** The matched text, as the posting wrote it. */
  text: string;
}

export interface SavedPosting {
  /** `${source}:${id}`, the same key seen.json uses. */
  key: string;
  company: string;
  source: string;
  group: PipelineGroup;
  title: string;
  locations: string[];
  url: string;
  postedAt?: string;
  scoredAt: string;
  /** 0-10. */
  score: number;
  verdict: ScoredJob["verdict"];
  lanes: { key: string; score: number }[];
  pay?: Pay;
}

// "$154,445 - $185,334", "$170K – $210K", "$70 to $100", "USD 120,000 - 170,000"
const PAY_RANGE =
  /(?:\$|USD\s?)\s?(\d[\d,]*(?:\.\d+)?)\s?([kK])?\s*(?:-|–|—|to)\s*(?:\$|USD\s?)?\s?(\d[\d,]*(?:\.\d+)?)\s?([kK])?/;

function amount(digits: string, thousands: string | undefined): number {
  const value = Number(digits.replace(/,/g, ""));
  if (thousands) return value * 1000;
  return value;
}

export function parsePay(description: string | undefined): Pay | undefined {
  if (!description) return undefined;
  const match = description.match(PAY_RANGE);
  if (!match || !match[1] || !match[3]) return undefined;
  // "$170 - $210K": a "K" on the upper bound only applies to both.
  const min = amount(match[1], match[2] ?? match[4]);
  const max = amount(match[3], match[4]);
  // Ranges under $15 are not pay (version numbers, counts); under $1,000 they are hourly rates.
  if (min < 15 || max < min) return undefined;
  let period: Pay["period"] = "year";
  if (max < 1000) period = "hour";
  return { min, max, period, text: match[0].trim() };
}

function groupOf(job: ScoredJob, discoveredNames: Set<string>): PipelineGroup {
  const source = job.source ?? job.company;
  // A job whose company differs from its source came from an aggregator (Himalayas, YC, HN).
  if (job.company !== source) return "aggregator";
  if (discoveredNames.has(source)) return "discovered";
  if (job.category === "startup") return "startup";
  return "bigtech";
}

/** The stored form of one scored posting: no description, pay read from its text. */
export function toSavedPosting(job: ScoredJob, discoveredNames: Set<string>, now: string): SavedPosting {
  const source = job.source ?? job.company;
  const pay = parsePay(job.description);
  return {
    key: `${source}:${job.id}`,
    company: job.company,
    source,
    group: groupOf(job, discoveredNames),
    title: job.title,
    locations: job.locations,
    url: job.url,
    ...(job.postedAt ? { postedAt: job.postedAt } : {}),
    scoredAt: now,
    score: job.score,
    verdict: job.verdict,
    lanes: job.lanes.map((l) => ({ key: l.key, score: l.score })),
    ...(pay ? { pay } : {}),
  };
}

export async function savePostings(scored: ScoredJob[], discoveredNames: Set<string>, now: string): Promise<void> {
  let saved: SavedPosting[] = [];
  try {
    saved = JSON.parse(await readFile(POSTINGS_PATH, "utf8")) as SavedPosting[];
  } catch {
    saved = [];
  }
  const byKey = new Map(saved.map((p) => [p.key, p]));

  for (const job of scored) {
    const posting = toSavedPosting(job, discoveredNames, now);
    byKey.set(posting.key, posting);
  }

  const cutoff = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const kept = [...byKey.values()]
    .filter((p) => Date.parse(p.scoredAt) >= cutoff)
    .sort((a, b) => b.scoredAt.localeCompare(a.scoredAt) || b.score - a.score);
  await writeFile(POSTINGS_PATH, JSON.stringify(kept, null, 2) + "\n");
}
