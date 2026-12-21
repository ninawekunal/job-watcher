/**
 * Review guide
 * Read first: the loop at the bottom.
 * Decisions:
 * - The cases live in the private scoring/rescore-cases.json, because their notes are opinions of real postings.
 * Proven by: not tested; it is itself a manual check.
 *
 * Rescore a fixed set of postings with the current scorer, to check scoring changes against real cases.
 * Usage: npx tsx scripts/rescore.ts            (TYPESAFE_API_KEY must be set; cases come from the private scoring/rescore-cases.json)
 */
import { readFileSync } from "node:fs";
import { SOURCES } from "../src/sources/index.js";
import { scoreJob } from "../src/score.js";

// [source, id or URL fragment, the expected verdict]. Kept in a private file, since the notes are personal opinions of real postings.
const CASES = JSON.parse(readFileSync(new URL("../scoring/rescore-cases.json", import.meta.url), "utf8")) as [string, string, string][];

const lists = new Map<string, Awaited<ReturnType<(typeof SOURCES)[number]["list"]>>>();
for (const [company, id, note] of CASES) {
  const source = SOURCES.find((s) => s.company === company);
  if (!source) { console.log(`skip ${company}: not in watchlist`); continue; }
  if (!lists.has(company)) lists.set(company, await source.list());
  const job = lists.get(company)!.find((j) => j.id === id || j.url.includes(id));
  if (!job) { console.log(`skip ${company} ${id}: no longer listed`); continue; }
  if (!job.description && source.describe) job.description = await source.describe(job).catch(() => undefined);
  const s = await scoreJob(job);
  console.log(`${String(s.score).padStart(2)}/10  ${company}: ${job.title.slice(0, 60)}  [${note}]\n        ${s.reason}`);
}
