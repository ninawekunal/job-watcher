/**
 * Review guide
 * Read first: planEmail.
 * Decisions:
 * - A scan mails its matches as soon as it finishes (Kunal, 2026-12-26). The three fixed times a day it replaced held matches
 *   for hours, because a scan that ran just before a fixed time left the mail to the next scan.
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

export function planEmail(input: EmailPlanInput): EmailPlan {
  const digest = input.pendingCount > 0;
  const foldSummary = digest && input.summaryDue;
  const summaryAlone = input.summaryDue && !digest;
  const alertNow = input.scoringBroken && !digest && !summaryAlone;
  return { digest, foldSummary, summaryAlone, alertNow };
}
