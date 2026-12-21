/**
 * Review guide
 * Read first: "Meta wording".
 * Decisions:
 * - Uses node:test through tsx, like filter.test.ts.
 * Proven by: this file.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isLaborCertificationAd } from "../score.js";

describe("Meta wording", () => {
  it("flags years of work experience in the job offered", () => {
    const text = "Requires a Master's degree and 2 years of work experience in the job offered or in a related occupation";
    assert.equal(isLaborCertificationAd(text), true);
  });

  it("still flags years of experience in the job offered", () => {
    const text = "2 years of experience in the job offered or in a computer-related occupation";
    assert.equal(isLaborCertificationAd(text), true);
  });

  it("does not flag an ordinary posting", () => {
    const text = "Build backend services. 3 years of experience with Java required.";
    assert.equal(isLaborCertificationAd(text), false);
  });
});
