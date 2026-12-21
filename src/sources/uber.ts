import { chromium } from "playwright";
import { htmlToText } from "../http.js";
import { SEARCH_TERMS, type Job, type Source } from "../types.js";

interface UberJob {
  Id: string;
  Title: string;
  DisplayDate?: string;
  Locations: { City?: string; Region?: string; Address?: string }[];
  Urls: { Url: string; IsDefault?: boolean }[];
  Description?: string;
}

/**
 * Uber: jobs.uber.com sits behind a Cloudflare challenge, so a real browser clears it and then
 * calls the site's own search API from inside the page. Best-effort on datacenter IPs.
 */
export function uber(): Source {
  const company = "Uber";
  const origin = "https://jobs.uber.com";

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
        await page.goto(`${origin}/en/jobs/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await page.waitForFunction(() => !document.title.includes("Just a moment"), undefined, { timeout: 45_000 });

        const jobs: Job[] = [];
        for (const term of SEARCH_TERMS) {
          const res = await page.evaluate(async (search: string) => {
            const r = await fetch(`/api/jobs/search/?search=${encodeURIComponent(search)}&page=1&pagesize=500`);
            if (!r.ok) throw new Error(`Uber search ${r.status}`);
            return (await r.json()) as { jobs: UberJob[] };
          }, term);
          for (const j of res.jobs) {
            const path = (j.Urls.find((u) => u.IsDefault) ?? j.Urls[0])?.Url ?? `/en/jobs/${j.Id}/`;
            jobs.push({
              id: j.Id,
              company,
              title: j.Title,
              locations: j.Locations.map((l) => l.Address ?? `${l.City ?? ""}, ${l.Region ?? ""}`),
              url: origin + path,
              ...(j.DisplayDate ? { postedAt: j.DisplayDate } : {}),
              ...(j.Description ? { description: htmlToText(j.Description) } : {}),
            });
          }
        }
        return jobs;
      } finally {
        await browser.close();
      }
    },
  };
}
