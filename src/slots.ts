/**
 * Review guide
 * Read first: slotPassed, planEmail.
 * Decisions:
 * - Three batched digest slots a day (8:00, 12:00 and 17:00 Pacific, 2026-12-16) instead of one email per run,
 *   which was about 5 digests a day. A run mails only if a slot time has passed since the last digest.
 *   Runs are 6 hours apart (changed from 3 on 2026-12-17 to stay inside the free Actions minutes), so a digest lands within about 6 hours after its slot.
 * - The daily summary rides inside the digest of that run, so it never makes a fourth email. A scoring outage is the one
 *   immediate email, because waiting for a slot would hide it.
 * - Failing sources never trigger mail on their own; they ride along with a digest and sit in the summary's "Check by hand".
 * Proven by: src/tests/slots.test.ts.
 */

export const DIGEST_HOURS_PACIFIC = [8, 12, 17];
const HOUR_MS = 60 * 60 * 1000;
const LOOKBACK_HOURS = 72;

const pacificHour = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" });

/** True if a digest slot time (on the hour, Pacific) falls after `lastSentMs` and at or before `nowMs`. */
export function slotPassed(lastSentMs: number, nowMs: number, slotHours: number[] = DIGEST_HOURS_PACIFIC): boolean {
  // Walk back from now over whole-hour instants; Pacific is a whole-hour offset from UTC, so every slot is one of them.
  let instant = Math.floor(nowMs / HOUR_MS) * HOUR_MS;
  for (let step = 0; step < LOOKBACK_HOURS && instant > lastSentMs; step++) {
    const hour = Number(pacificHour.format(new Date(instant)));
    if (slotHours.includes(hour)) return true;
    instant -= HOUR_MS;
  }
  return false;
}

export interface EmailPlanInput {
  slotPassed: boolean;
  pendingCount: number;
  scoringBroken: boolean;
  summaryDue: boolean;
}

export interface EmailPlan {
  /** Send the batched digest of pending matches (and the failing-source note). */
  digest: boolean;
  /** Put the daily summary inside that digest. */
  foldSummary: boolean;
  /** No matches to batch, but the daily summary is due: send it alone. */
  summaryAlone: boolean;
  /** Scoring is down and no digest is going out: send the alert now. */
  alertNow: boolean;
}

export function planEmail(input: EmailPlanInput): EmailPlan {
  const digest = input.slotPassed && input.pendingCount > 0;
  const foldSummary = digest && input.summaryDue;
  const summaryAlone = input.slotPassed && input.summaryDue && !digest;
  const alertNow = input.scoringBroken && !digest && !summaryAlone;
  return { digest, foldSummary, summaryAlone, alertNow };
}
