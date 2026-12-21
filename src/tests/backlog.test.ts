/**
 * Review guide
 * Read first: "backlogCandidates".
 * Decisions:
 * - Uses node:test through tsx, like the other tests.
 * Proven by: this file.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { backlogCandidates } from "../backlog.js";
import type { Job } from "../types.js";

const NOW = Date.parse("2026-12-16T12:00:00Z");

function job(id: string, postedAt: string | undefined, company = "Yoodli"): Job {
  return { id, company, title: "Senior Software Engineer", locations: ["Seattle, WA"], url: "", ...(postedAt ? { postedAt } : {}) };
}

describe("backlogCandidates", () => {
  it("keeps an old open role that was never scored (the Yoodli case)", () => {
    const result = backlogCandidates([job("1", "2026-08-13T00:00:00Z")], "Yoodli", new Set(), NOW, 150);
    assert.deepEqual(result.map((j) => j.id), ["1"]);
  });

  it("drops a role that was already scored or skipped as restricted", () => {
    const result = backlogCandidates([job("1", "2026-12-01T00:00:00Z")], "Yoodli", new Set(["Yoodli:1"]), NOW, 90);
    assert.equal(result.length, 0);
  });

  it("drops a role older than the age limit", () => {
    const result = backlogCandidates([job("1", "2026-08-13T00:00:00Z")], "Yoodli", new Set(), NOW, 90);
    assert.equal(result.length, 0);
  });

  it("drops a role with no posting date", () => {
    const result = backlogCandidates([job("1", undefined)], "Yoodli", new Set(), NOW, 90);
    assert.equal(result.length, 0);
  });

  it("drops an aggregator copy of another company's role", () => {
    const result = backlogCandidates([job("1", "2026-12-01T00:00:00Z", "Acme")], "Himalayas", new Set(), NOW, 90);
    assert.equal(result.length, 0);
  });

  it("orders newest first", () => {
    const result = backlogCandidates(
      [job("old", "2026-11-01T00:00:00Z"), job("new", "2026-12-10T00:00:00Z")],
      "Yoodli",
      new Set(),
      NOW,
      90,
    );
    assert.deepEqual(result.map((j) => j.id), ["new", "old"]);
  });
});
