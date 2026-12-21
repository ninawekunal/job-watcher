/**
 * Review guide
 * Read first: "opening line".
 * Decisions:
 * - Uses node:test through tsx, like filter.test.ts.
 * Proven by: this file.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { postingText } from "../sources/meta.js";
import { isLaborCertificationAd } from "../score.js";

const page = [
  "Jobs\nTeams\nCareer Programs\nSoftware Engineer\nRedmond, WA",
  "Meta Platforms, Inc. is accepting resumes for multiple Software Engineer positions in Redmond, WA.",
  "Software Engineer Responsibilities\nHelp build the next generation of systems.",
  "Minimum Qualifications\nRequires 2 years of experience involving the following:",
].join("\n");

describe("opening line", () => {
  it("keeps the accepting resumes line that the page has before Responsibilities", () => {
    assert.match(postingText(page), /accepting resumes for multiple Software Engineer positions/);
  });

  it("drops the menu text before it", () => {
    assert.doesNotMatch(postingText(page), /Career Programs/);
  });

  it("lets the labor certification check flag the trimmed Meta page", () => {
    assert.equal(isLaborCertificationAd(postingText(page)), true);
  });
});
