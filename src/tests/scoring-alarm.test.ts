/**
 * Review guide
 * Read first: "restricted roles only", "every call failed".
 * Decisions:
 * - Uses node:test through tsx, like the other tests.
 * Proven by: this file.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isScoringBroken } from "../scoring-alarm.js";

describe("restricted roles only", () => {
  it("is not broken when no scoring call was made", () => {
    assert.equal(isScoringBroken(0, 0), false);
  });
});

describe("every call failed", () => {
  it("is broken when calls were made and none produced a score", () => {
    assert.equal(isScoringBroken(3, 0), true);
  });

  it("is not broken when at least one call produced a score", () => {
    assert.equal(isScoringBroken(3, 1), false);
  });
});
