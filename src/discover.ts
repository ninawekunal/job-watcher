/**
 * Review guide
 * Read first: countJobs, findBoard, main.
 * Decisions:
 * - Company slugs come from the Himalayas search, which is already US-only and agency-free, so no new API or key is needed.
 * - Each slug is tried as-is and without dashes on Greenhouse, then Ashby, then Lever. The first board with at least one job wins, so a company gets one board.
 * - A Greenhouse board must carry a name that matches the Himalayas company name. This rejects slug collisions such as "str".
 * - Boards and names already in watchlist.yaml or state/discovered.json are never re-added, so `enabled: false` set by hand sticks.
 * Proven by: not tested; checked by running `npm run discover` and then `npm run list`.
 */
import { writeFile } from "node:fs/promises";
import pLimit from "p-limit";
import { fetchJson } from "./http.js";
import { himalayas } from "./sources/himalayas.js";
import { DISCOVERED, DISCOVERED_PATH, WATCHLIST } from "./sources/index.js";
import type { BoardType, DiscoveredBoard } from "./types.js";

/** Public job list per board type. Greenhouse and Ashby wrap the list in `jobs`; Lever returns a bare array. */
const LIST_URLS: Record<BoardType, (board: string) => string> = {
  greenhouse: (board) => `https://boards-api.greenhouse.io/v1/boards/${board}/jobs`,
  ashby: (board) => `https://api.ashbyhq.com/posting-api/job-board/${board}`,
  lever: (board) => `https://api.lever.co/v0/postings/${board}?mode=json`,
};
const BOARD_ORDER: BoardType[] = ["greenhouse", "ashby", "lever"];

/** "Customer.io" and "customerio" compare equal. */
function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

async function greenhouseNameMatches(company: string, board: string): Promise<boolean> {
  const { name } = await fetchJson<{ name?: string }>(`https://boards-api.greenhouse.io/v1/boards/${board}`);
  const boardName = normalizeName(name ?? "");
  const companyName = normalizeName(company);
  // An empty name would "match" everything, since every string includes "".
  if (boardName === "" || companyName === "") return false;
  return boardName.includes(companyName) || companyName.includes(boardName);
}

/**
 * One plain request, no retries: most guesses are 404s, and the shared fetchJson retries those for about 7 seconds each.
 * A missing board, an error or an empty board all count as 0.
 */
async function countJobs(type: BoardType, board: string): Promise<number> {
  try {
    const res = await fetch(LIST_URLS[type](board), { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return 0;
    const body = (await res.json()) as { jobs?: unknown[] } | unknown[];
    if (Array.isArray(body)) return body.length;
    return body.jobs?.length ?? 0;
  } catch {
    return 0;
  }
}

/** The first Greenhouse, Ashby or Lever board for this company that lists at least one job. */
async function findBoard(company: string, slug: string): Promise<DiscoveredBoard | undefined> {
  const tokens = [...new Set([slug, slug.replace(/-/g, "")])];
  for (const type of BOARD_ORDER) {
    for (const board of tokens) {
      const jobCount = await countJobs(type, board);
      if (jobCount === 0) continue;
      if (type === "greenhouse") {
        const sameCompany = await greenhouseNameMatches(company, board).catch(() => false);
        if (!sameCompany) continue;
      }
      return { name: company, type, board, foundAt: new Date().toISOString(), enabled: true };
    }
  }
  return undefined;
}

async function main(): Promise<void> {
  const known = [...WATCHLIST, ...DISCOVERED];
  const knownNames = new Set(known.map((e) => normalizeName(e.name)));
  const knownBoards = new Set(known.map((e) => `${e.type}:${e.board}`));

  const companies = new Map<string, string>();
  for (const job of await himalayas().list()) {
    // Himalayas job URLs look like https://himalayas.app/companies/<slug>/jobs/<job>.
    const slug = job.url.split("/companies/")[1]?.split("/")[0];
    if (slug && !knownNames.has(normalizeName(job.company))) companies.set(slug, job.company);
  }

  const limit = pLimit(8);
  const found = await Promise.all([...companies].map(([slug, name]) => limit(() => findBoard(name, slug))));
  const added: DiscoveredBoard[] = [];
  for (const board of found) {
    if (!board) continue;
    const key = `${board.type}:${board.board}`;
    const name = normalizeName(board.name);
    // Two Himalayas slugs can resolve to the same board or share a company name; keep the first, since names key seen state.
    if (knownBoards.has(key) || knownNames.has(name)) continue;
    knownBoards.add(key);
    knownNames.add(name);
    added.push(board);
  }

  await writeFile(DISCOVERED_PATH, JSON.stringify([...DISCOVERED, ...added], null, 2) + "\n");
  console.log(`Checked ${companies.size} new companies, added ${added.length} boards:`);
  for (const b of added) console.log(`  ${b.name} | ${b.type} | ${b.board}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
