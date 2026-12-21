import { pageIsStale } from "../filter.js";
import { fetchJson, htmlToText } from "../http.js";
import { SEARCH_TERMS, type Job, type Source } from "../types.js";

/**
 * Review guide
 * Read first: pacedJson, netflix, eightfoldPcsx.
 * Decisions:
 * - Eightfold rate-limits by request rate, so every call waits first and a failed call waits 20s, 40s, 60s before retrying;
 *   fetchJson's own 1-4s retries are too short to outlast a 429 window.
 * - Netflix, Microsoft and Qualcomm stop paging at the first page of only old roles (see pageIsStale) (newest-first lists); a backlog sweep pages everything.
 * Proven by: not tested; checked by listing Netflix live several times in a row.
 */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** GET with a fixed pause before each call and long back-off retries, for Eightfold APIs that answer 429 to bursts. */
async function pacedJson<T>(url: string, delayMs: number): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    await sleep(delayMs);
    try {
      return await fetchJson<T>(url);
    } catch (err) {
      if (attempt >= 3) throw err;
      await sleep(20_000 * (attempt + 1));
    }
  }
}

interface NetflixPosition {
  id: number;
  name: string;
  locations: string[];
  t_create?: number;
  canonicalPositionUrl: string;
}

/**
 * Netflix: Eightfold v2 API, 10 results per page (a larger num is ignored). It answers 429 to quick runs of pages
 * (seen from GitHub Actions and from a Mac, Nov 2026), so pages are paced and a 429 waits it out instead of failing.
 */
const NETFLIX_DELAY_MS = 1500;

export function netflix(): Source {
  const company = "Netflix";
  const api = "https://explore.jobs.netflix.net/api/apply/v2/jobs";
  return {
    company,
    async list() {
      const jobs: Job[] = [];
      for (const term of SEARCH_TERMS) {
        let count = Infinity;
        for (let start = 0; start < Math.min(count, 500); start += 10) {
          const page = await pacedJson<{ count: number; positions: NetflixPosition[] }>(
            `${api}?domain=netflix.com&query=${encodeURIComponent(term)}&start=${start}&num=10&sort_by=new`,
            NETFLIX_DELAY_MS,
          );
          count = page.count;
          if (page.positions.length === 0) break;
          const pageJobs: Job[] = [];
          for (const p of page.positions) {
            pageJobs.push({
              id: String(p.id),
              company,
              title: p.name,
              locations: p.locations,
              url: p.canonicalPositionUrl,
              ...(p.t_create ? { postedAt: new Date(p.t_create * 1000).toISOString() } : {}),
            });
          }
          jobs.push(...pageJobs);
          if (pageIsStale(pageJobs)) break;
        }
      }
      return jobs;
    },
    async describe(job) {
      const p = await pacedJson<{ job_description?: string }>(`${api}/${job.id}?domain=netflix.com`, NETFLIX_DELAY_MS);
      return htmlToText(p.job_description ?? "");
    },
  };
}

interface MicrosoftPosition {
  id: number;
  name: string;
  locations: string[];
  standardizedLocations?: string[];
  postedTs?: number;
  positionUrl: string;
}

/**
 * Microsoft: Eightfold PCSX API. It rate-limits hard (429 after ~10 quick calls), so requests are
 * spaced out and only the newest pages are read. Runs every 6 hours, so new roles are always near the top.
 */
export function microsoft(): Source {
  return eightfoldPcsx("Microsoft", "https://apply.careers.microsoft.com", "microsoft.com");
}

/** Qualcomm runs the same Eightfold PCSX API as Microsoft, with the same rate limiting. */
export function qualcomm(): Source {
  return eightfoldPcsx("Qualcomm", "https://careers.qualcomm.com", "qualcomm.com");
}

function eightfoldPcsx(company: string, base: string, domain: string): Source {
  const MAX_PAGES = 8;
  const DELAY_MS = 6000;

  const get = <T>(url: string): Promise<T> => pacedJson<T>(url, DELAY_MS);

  return {
    company,
    async list() {
      const jobs: Job[] = [];
      for (const term of SEARCH_TERMS) {
        for (let page = 0; page < MAX_PAGES; page++) {
          const res = await get<{ data: { count: number; positions: MicrosoftPosition[] } }>(
            `${base}/api/pcsx/search?domain=${domain}&query=${encodeURIComponent(term)}&location=United%20States&start=${page * 10}&sort_by=timestamp`,
          );
          const pageJobs: Job[] = [];
          for (const p of res.data.positions) {
            pageJobs.push({
              id: String(p.id),
              company,
              title: p.name,
              locations: [...(p.standardizedLocations ?? []), ...p.locations],
              url: base + p.positionUrl,
              ...(p.postedTs ? { postedAt: new Date(p.postedTs * 1000).toISOString() } : {}),
            });
          }
          jobs.push(...pageJobs);
          // Sorted newest first, so a page of only old roles means the rest are older still.
          if (pageIsStale(pageJobs)) break;
          if ((page + 1) * 10 >= res.data.count) break;
        }
      }
      return jobs;
    },
    async describe(job) {
      const res = await get<{ data: { jobDescription?: string } }>(
        `${base}/api/pcsx/position_details?position_id=${job.id}&domain=${domain}&hl=en`,
      );
      return htmlToText(res.data.jobDescription ?? "");
    },
  };
}
