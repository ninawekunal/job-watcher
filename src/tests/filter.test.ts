/**
 * Review guide
 * Read first: "hourly pay", "blocked companies".
 * Decisions:
 * - Uses node:test through tsx, so the repo gets no new dependency.
 * Proven by: this file.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isCandidate, requiresRestrictedStatus, titleMatches, type Preferences } from "../filter.js";

// Passed to every call, so these tests never read the private scoring/preferences.json.
const PREFS: Preferences = { skip_restricted_status: true, blocked_companies: ["mercor"], company_rules: {} };

const remoteUs = ["Remote, US"];

function job(company: string, title: string) {
  return { id: "1", company, title, locations: remoteUs, url: "" };
}

describe("hourly pay", () => {
  it("drops a title that quotes dollars per hour with a slash", () => {
    assert.equal(titleMatches("Full Stack Engineer - Fully Remote | Upto $130/hr"), false);
  });

  it("drops a title that says per hour in words", () => {
    assert.equal(titleMatches("Full Stack Engineer ($90 per hour)"), false);
  });

  it("keeps a title with a yearly salary range", () => {
    assert.equal(titleMatches("Full Stack Engineer - $180k-$220k"), true);
  });
});

describe("blocked companies", () => {
  it("drops every Mercor listing, whatever the case", () => {
    assert.equal(isCandidate(job("Mercor", "Software Engineer"), PREFS), false);
    assert.equal(isCandidate(job("mercor", "Software Engineer"), PREFS), false);
  });

  it("keeps the same title at another company", () => {
    assert.equal(isCandidate(job("Acme", "Software Engineer"), PREFS), true);
  });
});

describe("existing rules", () => {
  it("still drops a contract title", () => {
    assert.equal(titleMatches("Software Engineer (Contract)"), false);
  });
});

describe("no sponsorship", () => {
  function skipped(description: string): boolean {
    return requiresRestrictedStatus({ title: "Full Stack Engineer", description }, PREFS) !== undefined;
  }

  it("skips Capital One's will-not-sponsor paragraph", () => {
    assert.equal(skipped("At this time, Capital One will not sponsor a new applicant for employment authorization, or offer any immigration related support for this position (e.g. H1B, F-1 OPT)."), true);
  });

  it("skips unable to sponsor", () => {
    assert.equal(skipped("We are unable to sponsor visas for this role."), true);
  });

  it("skips does not provide visa sponsorship", () => {
    assert.equal(skipped("The company does not provide visa sponsorship."), true);
  });

  it("skips must be authorized to work without sponsorship", () => {
    assert.equal(skipped("Applicants must be legally authorized to work in the US without sponsorship now or in the future."), true);
  });

  it("keeps a posting that offers sponsorship", () => {
    assert.equal(skipped("We will sponsor work visas for the right candidate."), false);
    assert.equal(skipped("Visa sponsorship is available for this role."), false);
  });

  it("keeps a posting that does not mention sponsorship", () => {
    assert.equal(skipped("Build React interfaces and TypeScript services."), false);
  });
});

describe("title misses fixed 2026-12-16", () => {
  it("keeps Senior Software Engineer I", () => {
    assert.equal(titleMatches("Senior Software Engineer I - Front End"), true);
  });

  it("keeps Sr. Software Engineer I", () => {
    assert.equal(titleMatches("Sr. Software Engineer I, Agent Engineering"), true);
  });

  it("still drops a plain Software Engineer I", () => {
    assert.equal(titleMatches("Software Engineer I"), false);
  });

  it("keeps an engineer on a product named Manager", () => {
    assert.equal(titleMatches("Frontend Engineer, Ads Campaign Manager"), true);
  });

  it("still drops an Engineering Manager", () => {
    assert.equal(titleMatches("Engineering Manager, Platform"), false);
  });

  it("keeps a backend role that serves ML", () => {
    assert.equal(titleMatches("Senior Software Engineer, Backend (ML Feature Platform)"), true);
  });

  it("still drops a pure ML engineer", () => {
    assert.equal(titleMatches("Machine Learning Engineer"), false);
  });

  it("keeps Senior Infrastructure Engineer", () => {
    assert.equal(titleMatches("Senior Infrastructure Engineer"), true);
  });

  it("still drops Staff Software Engineer", () => {
    assert.equal(titleMatches("Staff Software Engineer"), false);
  });
});
