/**
 * Review guide
 * Read first: isDecided, then loadDecidedRoles.
 * Decisions (Kunal, 2026-12-27):
 * - The board is where applied, rejected and skipped roles are recorded, so the scanner asks it which roles are already
 *   decided and drops them before scoring. It reuses the secret and URL of the "new run uploaded" poke, so no new secret.
 * - Same posting id (or same link) at the same company or site is the same role, whatever its title says.
 * - A saved link with a different posting id is a different opening, even with one title and on another site: companies post
 *   one title once per location.
 * - A saved link with no id (LinkedIn and the like) also counts by company and title, but only for a posting that already existed
 *   on the day of the decision. A later posting with the same title is a new opening.
 * - If the board cannot be read, nothing is dropped: a repeat in the email is better than a missed role.
 * Proven by: not tested by a test file; checked against the real board data (see the PR body).
 */
import type { Job } from "./types.js";

export interface DecidedRole {
  company: string;
  role: string;
  url: string | null;
  /** YYYY-MM-DD of the application or the status change, when known. */
  decidedOn: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

// The same patterns as the board's lib/postings.ts: Greenhouse, numbered job paths, Ashby and Lever ids, Workday requisitions.
const ID_PATTERNS = [
  /gh_jid=(\d+)/,
  /\/jobs?\/(\d{5,})/,
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i,
  /\/(?:job_)?details\/(\d{5,})/,
  /\/jobs\/(R-\d{5,})/,
  /_([A-Z]{0,8}[-_]?\d{4,})(?:-\d+)?(?:[/?#]|$)/,
];

function postingId(url: string): string | undefined {
  for (const pattern of ID_PATTERNS) {
    const found = url.match(pattern);
    if (found) return found[1]!.toLowerCase();
  }
  return undefined;
}

function hostOf(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  return new URL(url).host;
}

/** Lower case with only letters and digits, so punctuation differences do not matter. */
function plain(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isSameRole(job: Job, decided: DecidedRole): boolean {
  const sameCompany = plain(job.company) === plain(decided.company);
  const jobId = postingId(job.url);
  let savedId: string | undefined;
  let sameHost = false;
  if (decided.url) {
    if (decided.url === job.url) return true;
    savedId = postingId(decided.url);
    sameHost = hostOf(decided.url) !== undefined && hostOf(decided.url) === hostOf(job.url);
  }
  if (jobId && savedId === jobId) return sameCompany || sameHost;
  // The saved link names another posting, so this one was not decided.
  if (savedId) return false;

  if (!sameCompany || plain(job.title) !== plain(decided.role)) return false;
  if (!job.postedAt || !decided.decidedOn) return false;
  // One day of slack, because the decision date is a Pacific day and the posting time is UTC.
  return Date.parse(job.postedAt) <= Date.parse(decided.decidedOn) + 2 * DAY_MS;
}

export function isDecided(job: Job, decidedRoles: DecidedRole[]): boolean {
  return decidedRoles.some((decided) => isSameRole(job, decided));
}

/** Every role the board records as applied, rejected, skipped or closed. Empty when the board is not set up or cannot be read. */
export async function loadDecidedRoles(): Promise<DecidedRole[]> {
  const ingestUrl = process.env.BOARD_INGEST_URL;
  const secret = process.env.BOARD_INGEST_SECRET;
  if (!ingestUrl || !secret) return [];
  try {
    const url = new URL("/api/cron/decided-roles", ingestUrl);
    const response = await fetch(url, { headers: { authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const body = (await response.json()) as { roles: DecidedRole[] };
    return body.roles;
  } catch (err) {
    // The log is public: the error only, never role names.
    // The message is "status 401" or a network error, which is safe to show.
    let reason = "unknown error";
    if (err instanceof Error) reason = err.message;
    console.warn(`Could not read decided roles from the board, so none are dropped: ${reason}`);
    return [];
  }
}
