/**
 * Review guide
 * Read first: postingText, describe.
 * Decisions:
 * - postingText starts at "accepting resumes" when the page has it, so the labor certification check sees Meta's opening line.
 * Proven by: src/tests/meta.test.ts ("opening line").
 */
import { chromium } from "playwright";
import { SEARCH_TERMS, type Job, type Source } from "../types.js";

interface MetaJob {
  id: string;
  title: string;
  locations?: string[];
  teams?: string[];
}

/**
 * Cuts the page's menu text off the front. The search starts at Meta's opening line ("is accepting resumes for multiple ...
 * positions"), which the labor certification check needs; before 2026-12-17 it started at "Responsibilities" and lost it.
 */
export function postingText(text: string): string {
  const start = text.search(/accepting resumes for multiple|Responsibilities|Minimum Qualifications|About the role/i);
  return (start >= 0 ? text.slice(start) : text).slice(0, 8000);
}

/**
 * Meta: metacareers.com rejects plain HTTP clients (400), and its GraphQL calls need page tokens. A real browser loads
 * the search page and the job list is read from the page's own GraphQL response (`job_search_with_featured_jobs_v2`).
 * The list has no posting dates, so new Meta postings count as fresh on every run after the first.
 * `describe` reads each fresh posting's page, since the list has no description either.
 */
export function meta(): Source {
  const company = "Meta";
  const origin = "https://www.metacareers.com";

  return {
    company,
    daily: true,
    async list() {
      const browser = await chromium.launch({ headless: true });
      try {
        const page = await browser.newPage({
          userAgent:
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
        });
        const byId = new Map<string, Job>();
        for (const term of SEARCH_TERMS) {
          const response = page.waitForResponse(
            async (r) => r.url().includes("/graphql") && (await r.text().catch(() => "")).includes('"all_jobs"'),
            { timeout: 60_000 },
          );
          await page.goto(`${origin}/jobs?q=${encodeURIComponent(term)}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
          const body = JSON.parse(await (await response).text()) as {
            data?: { job_search_with_featured_jobs_v2?: { all_jobs?: MetaJob[] } };
          };
          for (const j of body.data?.job_search_with_featured_jobs_v2?.all_jobs ?? []) {
            if (byId.has(j.id)) continue;
            byId.set(j.id, {
              id: j.id,
              company,
              title: j.title,
              locations: j.locations ?? [],
              url: `${origin}/profile/job_details/${j.id}`,
            });
          }
        }
        return [...byId.values()];
      } finally {
        await browser.close();
      }
    },
    // The list carries no description, so the job page is read in a browser before scoring (fresh postings only).
    async describe(job) {
      const browser = await chromium.launch({ headless: true });
      try {
        const page = await browser.newPage();
        await page.goto(job.url, { waitUntil: "networkidle", timeout: 60_000 });
        const text = await page.evaluate(() => document.body.innerText);
        return postingText(text);
      } finally {
        await browser.close();
      }
    },
  };
}
