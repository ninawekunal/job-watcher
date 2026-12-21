/**
 * Review guide
 * Read first: toApplyRow, pushToApply.
 * Decisions (2026-12-05):
 * - Every scored listing goes into the board's To Apply table, not only high scores, so nothing the watcher found is lost.
 * - Rows are inserted straight into Supabase over its REST API with the service key (no new dependency). A row that already
 *   exists, whatever its status, is left alone: "ignore-duplicates" on tracker_key, so Applied or Rejected rows are never reset.
 * - The watcher's own 0-10 score goes in watcher_score, never in the board's Jev column (a different scale).
 * - The source is set to "watcher" only on rows this run really inserted, so a source set by hand survives.
 * - A failure here is logged and never fails the run: the board is a convenience, the email and state files are the record.
 * Proven by: src/tests/board.test.ts.
 */
import type { ScoredJob } from "./types.js";

export interface ToApplyRow {
  tracker_key: string;
  company: string;
  role: string;
  status: "To Apply";
  url: string;
  location: string | null;
  watcher_score: number;
  posted_at: string | null;
}

/** "company | role" in lower case, the key the board's tracker rows use. */
export function toApplyRow(job: ScoredJob): ToApplyRow {
  return {
    tracker_key: `${job.company} | ${job.title}`.toLowerCase(),
    company: job.company,
    role: job.title,
    status: "To Apply",
    url: job.url,
    location: job.locations.slice(0, 2).join("; ") || null,
    watcher_score: job.score,
    posted_at: job.postedAt ?? null,
  };
}

interface Env {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

/** Inserts the scored listings as To Apply rows. Returns how many were new, or undefined when it is not set up or failed. */
export async function pushToApply(scored: ScoredJob[], env: Env = process.env, fetchFn: typeof fetch = fetch): Promise<number | undefined> {
  const baseUrl = env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!baseUrl || !key) {
    console.log("Board feed skipped: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not set.");
    return undefined;
  }
  if (scored.length === 0) return 0;
  const headers = { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" };
  try {
    // The same company and title can come from two sources in one run; one row is enough.
    const byKey = new Map(scored.map(toApplyRow).map((row) => [row.tracker_key, row]));
    const inserted = await fetchFn(`${baseUrl}/rest/v1/applications?on_conflict=tracker_key`, {
      method: "POST",
      headers: { ...headers, prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify([...byKey.values()]),
    });
    // Status only: the response body can repeat row data, and this log is public.
    if (!inserted.ok) throw new Error(`applications ${inserted.status}`);
    const newRows = (await inserted.json()) as { tracker_key: string }[];
    if (newRows.length > 0) {
      const sources = await fetchFn(`${baseUrl}/rest/v1/role_sources?on_conflict=role_key`, {
        method: "POST",
        headers: { ...headers, prefer: "resolution=ignore-duplicates" },
        body: JSON.stringify(newRows.map((row) => ({ role_key: row.tracker_key, channel: "watcher", detail: null }))),
      });
      if (!sources.ok) throw new Error(`role_sources ${sources.status}`);
    }
    console.log(`Board feed: ${newRows.length} new To Apply rows of ${byKey.size} scored.`);
    return newRows.length;
  } catch (err) {
    console.error(`Board feed failed (the run continues): ${String(err)}`);
    return undefined;
  }
}
