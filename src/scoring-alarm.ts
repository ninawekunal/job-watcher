/**
 * Review guide
 * Read first: isScoringBroken.
 * Decisions:
 * - Only roles that actually reached the scorer count. Roles skipped as restricted (clearance, citizenship, no sponsorship) or
 *   whose description could not be fetched never made a scoring call, so they must not look like a scoring outage.
 *   Counting them failed 5 of 100 Actions runs and sent a false alert email (Dec 7-14, 2026).
 * Proven by: src/tests/scoring-alarm.test.ts.
 */

/** True when scoring calls were made and every one of them failed. */
export function isScoringBroken(scoringCallsMade: number, scoredCount: number): boolean {
  return scoringCallsMade > 0 && scoredCount === 0;
}
