/**
 * Review guide
 * Read first: "toApplyRow", "pushToApply".
 * Decisions:
 * - fetch is passed in as a fake, so no test touches the network.
 * Proven by: this file (npx tsx --test src/tests/board.test.ts).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pushToApply, toApplyRow } from "../board.js";
import type { ScoredJob } from "../types.js";

function job(company: string, title: string, score: number): ScoredJob {
  return { id: "1", company, title, locations: ["Seattle, WA", "Remote"], url: `https://x.test/${title}`, postedAt: "2026-12-05T10:00:00Z", score, verdict: "good", reason: "", emphasis: "", lanes: [] };
}

const env = { SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "key" };

describe("toApplyRow", () => {
  it("builds the board key, status, score and posted date", () => {
    const row = toApplyRow(job("Acme", "Software Engineer", 7));
    assert.equal(row.tracker_key, "acme | software engineer");
    assert.equal(row.status, "To Apply");
    assert.equal(row.watcher_score, 7);
    assert.equal(row.posted_at, "2026-12-05T10:00:00Z");
    assert.equal(row.location, "Seattle, WA; Remote");
  });
});

describe("pushToApply", () => {
  it("does nothing when the Supabase settings are missing", async () => {
    let called = false;
    const result = await pushToApply([job("Acme", "SWE", 7)], {}, (async () => { called = true; return new Response("[]"); }) as typeof fetch);
    assert.equal(result, undefined);
    assert.equal(called, false);
  });

  it("ignores duplicates on tracker_key so existing rows are never reset", async () => {
    const calls: { url: string; prefer: string }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, prefer: (init.headers as Record<string, string>).prefer ?? "" });
      return new Response("[]");
    }) as unknown as typeof fetch;
    await pushToApply([job("Acme", "SWE", 7)], env, fake);
    const first = calls[0];
    assert.ok(first);
    assert.match(first.url, /on_conflict=tracker_key/);
    assert.match(first.prefer, /ignore-duplicates/);
  });

  it("sets the watcher source only for rows that were really inserted", async () => {
    const bodies: string[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      if (url.includes("role_sources")) {
        bodies.push(String(init.body));
        return new Response("");
      }
      return new Response(JSON.stringify([{ tracker_key: "acme | swe" }]));
    }) as unknown as typeof fetch;
    const added = await pushToApply([job("Acme", "SWE", 7), job("Globex", "Other", 6)], env, fake);
    assert.equal(added, 1);
    assert.deepEqual(JSON.parse(bodies[0] ?? "null"), [{ role_key: "acme | swe", channel: "watcher", detail: null }]);
  });

  it("returns undefined instead of throwing when the board answers with an error", async () => {
    const fake = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    const originalError = console.error;
    console.error = () => {};
    const result = await pushToApply([job("Acme", "SWE", 7)], env, fake);
    console.error = originalError;
    assert.equal(result, undefined);
  });
});
