/**
 * Review guide
 * Read first: list.
 * Decisions:
 * - Paging stops at the first page of only old roles (see pageIsStale) (newest-first list); a backlog sweep pages everything.
 * - Requests keep the normal 429 retries: sources run in parallel, so a blocked tenant's 7 seconds adds nothing to the scan, and Capital One needs the retries.
 * Proven by: not tested in a unit test (needs the live Workday API).
 */
import { fetchJson, htmlToText } from "../http.js";
import { pageIsStale, titleMatches } from "../filter.js";
import { SEARCH_TERMS, type Job, type Source } from "../types.js";

interface WorkdayConfig {
  company: string;
  tenant: string;
  wd: number;
  site: string;
  /** Facet that restricts results to the US. Facet ids differ per tenant. */
  usFacet: Record<string, string[]>;
}

interface ListResponse {
  total: number;
  jobPostings: { title: string; externalPath: string; locationsText?: string; postedOn?: string }[];
}

interface DetailResponse {
  jobPostingInfo: {
    location?: string;
    additionalLocations?: string[];
    startDate?: string;
    jobDescription?: string;
  };
}

const PAGE_SIZE = 20; // Workday rejects anything larger.
const MAX_PER_TERM = 1000;

/** Workday lists only relative dates: "Posted Today", "Posted Yesterday", "Posted 3 Days Ago", "Posted 30+ Days Ago". */
function postedAt(postedOn: string | undefined): { postedAt?: string } {
  if (!postedOn) return {};
  const daysAgo = /today/i.test(postedOn) ? 0 : /yesterday/i.test(postedOn) ? 1 : Number(postedOn.match(/(\d+)/)?.[1]);
  if (!Number.isFinite(daysAgo)) return {};
  return { postedAt: new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString() };
}

export function workday(cfg: WorkdayConfig): Source {
  const base = `https://${cfg.tenant}.wd${cfg.wd}.myworkdayjobs.com`;
  const api = `${base}/wday/cxs/${cfg.tenant}/${cfg.site}`;

  async function detail(externalPath: string): Promise<DetailResponse["jobPostingInfo"]> {
    return (await fetchJson<DetailResponse>(`${api}${externalPath}`, {}, { transport: "curl" })).jobPostingInfo;
  }

  return {
    company: cfg.company,
    async list() {
      const jobs: Job[] = [];
      for (const term of SEARCH_TERMS) {
        let total = Infinity;
        for (let offset = 0; offset < Math.min(total, MAX_PER_TERM); offset += PAGE_SIZE) {
          const page = await fetchJson<ListResponse>(`${api}/jobs`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ appliedFacets: cfg.usFacet, limit: PAGE_SIZE, offset, searchText: term }),
          }, { transport: "curl" });
          // `total` is only populated on the first page.
          if (offset === 0) total = page.total;
          if (page.jobPostings.length === 0) break;
          const pageJobs: Job[] = [];
          for (const p of page.jobPostings) {
            pageJobs.push({
              id: p.externalPath,
              company: cfg.company,
              title: p.title,
              locations: p.locationsText ? [p.locationsText] : [],
              url: `${base}/${cfg.site}${p.externalPath}`,
              ...postedAt(p.postedOn),
            });
          }
          jobs.push(...pageJobs);
          // Workday lists newest first, so a page of only old roles means the rest are older still.
          if (pageIsStale(pageJobs)) break;
        }
      }

      // Multi-location postings only say "3 Locations" in the list; resolve them via the detail call.
      for (const job of jobs) {
        if (!/^\d+ Locations$/i.test(job.locations[0] ?? "") || !titleMatches(job.title)) continue;
        const info = await detail(new URL(job.url).pathname.replace(`/${cfg.site}`, ""));
        job.locations = [info.location ?? "", ...(info.additionalLocations ?? [])].filter(Boolean);
        if (info.jobDescription) job.description = htmlToText(info.jobDescription);
        if (info.startDate) job.postedAt = info.startDate;
      }
      return jobs;
    },
    async describe(job) {
      const info = await detail(new URL(job.url).pathname.replace(`/${cfg.site}`, ""));
      return htmlToText(info.jobDescription ?? "");
    },
  };
}
