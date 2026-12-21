/**
 * Review guide
 * Read first: "slotPassed", "planEmail".
 * Decisions:
 * - Times are written in UTC with the Pacific time in a comment: December is UTC-8, July is UTC-7.
 * Proven by: this file.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mergePending, type PendingMatch } from "../pending.js";
import { planEmail, slotPassed } from "../slots.js";

function ms(iso: string): number {
  return Date.parse(iso);
}

describe("slotPassed", () => {
  it("is false before the 8am slot", () => {
    // 01:17 PT to 04:17 PT
    assert.equal(slotPassed(ms("2026-12-16T09:17:00Z"), ms("2026-12-16T12:17:00Z")), false);
  });

  it("is true once the 8am slot has passed", () => {
    // 04:17 PT to 10:17 PT
    assert.equal(slotPassed(ms("2026-12-16T12:17:00Z"), ms("2026-12-16T18:17:00Z")), true);
  });

  it("is true once the noon slot has passed", () => {
    // 10:17 PT to 13:17 PT
    assert.equal(slotPassed(ms("2026-12-16T18:17:00Z"), ms("2026-12-16T21:17:00Z")), true);
  });

  it("is false between noon and 5pm", () => {
    // 13:17 PT to 16:17 PT
    assert.equal(slotPassed(ms("2026-12-16T21:17:00Z"), ms("2026-12-17T00:17:00Z")), false);
  });

  it("is true once the 5pm slot has passed", () => {
    // 16:17 PT to 19:17 PT
    assert.equal(slotPassed(ms("2026-12-17T00:17:00Z"), ms("2026-12-17T03:17:00Z")), true);
  });

  it("does not count a slot at the exact moment of the last digest", () => {
    // last digest exactly at 8:00 PT, now 10:17 PT
    assert.equal(slotPassed(ms("2026-12-16T16:00:00Z"), ms("2026-12-16T18:17:00Z")), false);
  });

  it("follows daylight saving time in summer", () => {
    // 07:17 PDT to 09:17 PDT, and 8:00 PDT is 15:00 UTC
    assert.equal(slotPassed(ms("2026-07-01T14:17:00Z"), ms("2026-07-01T16:17:00Z")), true);
  });
});

describe("planEmail", () => {
  const base = { slotPassed: true, pendingCount: 2, scoringBroken: false, summaryDue: false };

  it("sends the digest when a slot passed and matches are waiting", () => {
    assert.equal(planEmail(base).digest, true);
  });

  it("holds matches when no slot passed", () => {
    assert.equal(planEmail({ ...base, slotPassed: false }).digest, false);
  });

  it("sends nothing when a slot passed but nothing is waiting", () => {
    const plan = planEmail({ ...base, pendingCount: 0 });
    assert.equal(plan.digest, false);
    assert.equal(plan.summaryAlone, false);
  });

  it("folds the daily summary into the digest", () => {
    const plan = planEmail({ ...base, summaryDue: true });
    assert.equal(plan.foldSummary, true);
    assert.equal(plan.summaryAlone, false);
  });

  it("sends the summary alone when it is due and nothing is waiting", () => {
    assert.equal(planEmail({ ...base, pendingCount: 0, summaryDue: true }).summaryAlone, true);
  });

  it("waits for a slot to send the summary", () => {
    const plan = planEmail({ ...base, slotPassed: false, pendingCount: 0, summaryDue: true });
    assert.equal(plan.summaryAlone, false);
  });

  it("alerts at once when scoring is down and nothing else is going out", () => {
    assert.equal(planEmail({ ...base, slotPassed: false, scoringBroken: true }).alertNow, true);
  });

  it("does not send a second alert when a digest already carries it", () => {
    assert.equal(planEmail({ ...base, scoringBroken: true }).alertNow, false);
  });
});

describe("mergePending", () => {
  function match(id: string): PendingMatch {
    return { id, company: "Acme", title: "Engineer", locations: [], url: "", score: 8, verdict: "good", reason: "", emphasis: "", lanes: [] };
  }

  it("adds new matches after the waiting ones", () => {
    const merged = mergePending([match("1")], [match("2")]);
    assert.deepEqual(merged.map((m) => m.id), ["1", "2"]);
  });

  it("does not add a role that is already waiting", () => {
    const merged = mergePending([match("1")], [match("1")]);
    assert.equal(merged.length, 1);
  });
});
