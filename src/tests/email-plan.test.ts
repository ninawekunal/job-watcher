/**
 * Review guide
 * Read first: "planEmail".
 * Proven by: this file.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mergePending, type PendingMatch } from "../pending.js";
import { planEmail } from "../email-plan.js";

describe("planEmail", () => {
  const base = { pendingCount: 2, scoringBroken: false, summaryDue: false };

  it("sends the digest as soon as there are matches", () => {
    assert.equal(planEmail(base).digest, true);
  });

  it("sends nothing when there are no matches", () => {
    const plan = planEmail({ ...base, pendingCount: 0 });
    assert.equal(plan.digest, false);
    assert.equal(plan.summaryAlone, false);
  });

  it("folds the daily summary into the digest", () => {
    const plan = planEmail({ ...base, summaryDue: true });
    assert.equal(plan.foldSummary, true);
    assert.equal(plan.summaryAlone, false);
  });

  it("sends the summary alone when it is due and there are no matches", () => {
    assert.equal(planEmail({ ...base, pendingCount: 0, summaryDue: true }).summaryAlone, true);
  });

  it("alerts at once when scoring is down and nothing else is going out", () => {
    assert.equal(planEmail({ ...base, pendingCount: 0, scoringBroken: true }).alertNow, true);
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
