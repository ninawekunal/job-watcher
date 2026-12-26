/**
 * Review guide
 * Read first: planEmail, isMorningEmailDue.
 * Decisions:
 * - A scan mails its matches as soon as it finishes (Kunal, 2026-12-26). The three fixed times a day it replaced held matches
 *   for hours, because a scan that ran just before a fixed time left the mail to the next scan.
 * - A company with `morning_email` in the private preferences is the exception (2026-12-26): one agency posts so many roles that
 *   it crowded out the others, so its matches wait for one email a day, sent by the first scan that ends after 6 AM Pacific.
 *   6 AM, not 8, because the Mac starts a scan at 7:17 and the next sure one is at 13:17.
 * - A scan with no matches sends nothing, except the daily summary when that is due.
 * - The daily summary rides inside a digest when there is one, so it is not a second email.
 * - Failing sources never trigger mail on their own; they ride along with a digest and sit in the summary's "Check by hand".
 * Proven by: src/tests/email-plan.test.ts.
 */

export interface EmailPlanInput {
  pendingCount: number;
  scoringBroken: boolean;
  summaryDue: boolean;
}

export interface EmailPlan {
  /** Send this scan's matches, plus any left over from a scan whose mail failed. */
  digest: boolean;
  /** Put the daily summary inside that digest. */
  foldSummary: boolean;
  /** No matches, but the daily summary is due: send it alone. */
  summaryAlone: boolean;
  /** Scoring is down and nothing else is going out: send the alert. */
  alertNow: boolean;
}

/** The hour, Pacific time, from which the morning email may go out. */
const MORNING_HOUR = 6;

/** Pacific date ("2026-12-26") and hour (0-23) of a moment, so daylight saving time is handled. */
function pacificTime(ms: number): { date: string; hour: number } {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(ms);
  const hour = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format(ms);
  return { date, hour: Number(hour) };
}

/** True once a day, from 6 AM Pacific, until that day's morning email has been handled. */
export function isMorningEmailDue(lastSentAt: string | undefined, nowMs: number): boolean {
  const now = pacificTime(nowMs);
  if (now.hour < MORNING_HOUR) return false;
  if (!lastSentAt) return true;
  return pacificTime(Date.parse(lastSentAt)).date !== now.date;
}

export function planEmail(input: EmailPlanInput): EmailPlan {
  const digest = input.pendingCount > 0;
  const foldSummary = digest && input.summaryDue;
  const summaryAlone = input.summaryDue && !digest;
  const alertNow = input.scoringBroken && !digest && !summaryAlone;
  return { digest, foldSummary, summaryAlone, alertNow };
}
