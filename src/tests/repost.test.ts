/**
 * Review guide
 * Read first: "isRepost".
 * Decisions:
 * - Uses node:test through tsx, like the other tests.
 * Proven by: this file.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isRepost, repostKey } from "../repost.js";
import type { Category, Job } from "../types.js";

function job(category: Category, title = "Member of Technical Staff", locations = ["San Francisco, CA"]): Job {
  return { id: "new-id", company: "Clera", title, locations, url: "", category };
}

const recent = new Set([repostKey("Clera", "Member of Technical Staff", ["San Francisco, CA"])]);

describe("isRepost", () => {
  it("flags a startup posting with the same company, title and location under a new id", () => {
    assert.equal(isRepost(job("startup"), recent), true);
  });

  it("ignores case and punctuation in the title", () => {
    assert.equal(isRepost(job("startup", "member of technical staff!"), recent), true);
  });

  it("does not flag a different location", () => {
    assert.equal(isRepost(job("startup", undefined, ["Seattle, WA"]), recent), false);
  });

  it("does not flag a different title", () => {
    assert.equal(isRepost(job("startup", "Founding Engineer"), recent), false);
  });

  it("never flags big tech, where one title covers many teams", () => {
    assert.equal(isRepost(job("bigtech"), recent), false);
  });
});
