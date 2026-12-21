/**
 * Review guide
 * Read first: mergePending, loadPending.
 * Decisions:
 * - Matches wait in state/pending.json until a digest slot (see src/slots.ts). The file is saved before any mail is sent, so a
 *   mail failure cannot lose matches, and it is cleared only after the mail went out.
 * - Descriptions are not stored, to keep the file small; the digest does not use them.
 * Proven by: src/tests/slots.test.ts (mergePending).
 */
import { readFile, writeFile } from "node:fs/promises";
import type { ScoredJob } from "./types.js";

const PENDING_PATH = new URL("../state/pending.json", import.meta.url);

export type PendingMatch = Omit<ScoredJob, "description">;

export interface PendingState {
  /** ISO time of the last digest. Slots are counted from here. */
  lastSentAt: string;
  /** New postings scored below the match bar since the last digest, for the "N other postings" line. */
  belowThreshold: number;
  matches: PendingMatch[];
}

function matchKey(job: PendingMatch): string {
  return `${job.source ?? job.company}:${job.id}`;
}

/** Adds new matches after the waiting ones, once per role. */
export function mergePending(existing: PendingMatch[], added: PendingMatch[]): PendingMatch[] {
  const byKey = new Map(existing.map((m) => [matchKey(m), m]));
  for (const job of added) {
    if (!byKey.has(matchKey(job))) byKey.set(matchKey(job), job);
  }
  return [...byKey.values()];
}

export function withoutDescription(job: ScoredJob): PendingMatch {
  const { description: _description, ...rest } = job;
  return rest;
}

export async function loadPending(): Promise<PendingState> {
  try {
    return JSON.parse(await readFile(PENDING_PATH, "utf8")) as PendingState;
  } catch {
    // First run with batching: pretend the last digest was a day ago so the next slot sends whatever is found.
    return { lastSentAt: new Date(Date.now() - 24 * 3_600_000).toISOString(), belowThreshold: 0, matches: [] };
  }
}

export async function savePending(state: PendingState): Promise<void> {
  await writeFile(PENDING_PATH, JSON.stringify(state, null, 2) + "\n");
}
