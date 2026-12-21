/**
 * Review guide
 * Read first: himalayas (the list function), refusesSponsorship.
 * Decisions:
 * - The no-sponsorship drop only runs when the private scoring/preferences.json turns on skip_restricted_status, so this
 *   public code does not say whether the candidate needs sponsorship.
 * Proven by: not tested; checked with `ONLY=himalayas npm run list`.
 */
import { loadPreferences } from "../filter.js";
import { fetchJson, htmlToText } from "../http.js";
import type { Job, Source } from "../types.js";

const API = "https://himalayas.app/jobs/api/search";

/** Himalayas search is keyword-based, so it gets its own query list rather than the shared SEARCH_TERMS. */
const QUERIES = ["full stack engineer", "backend engineer", "software engineer", "senior software engineer", "AI engineer"];

/** Search returns 20 jobs per page with page-number pagination and no cursor. */
const MAX_PAGES = 4;

/** Staffing agencies and offshore hiring marketplaces that post generic roles. Matched on name or slug. */
const AGENCIES = /lemon[.-]?io|ginas tech jobs|ryz labs|elitebrain|creative chaos|morgan pinnacle group|pavago/i;

/**
 * Postings that say outright they will not sponsor or transfer a work visa. Dropped before scoring, but only when the
 * private preferences turn on skip_restricted_status.
 */
const NO_SPONSORSHIP =
  /\b(not (be )?(eligible|able|available) (for|to) (provide )?(work )?visa sponsorship|not (be )?able to (sponsor|transfer)( or (sponsor|transfer))? (work )?visas?|(does|do|will|can|is) not (provide|offer|support|sponsor)( (work )?visa)? sponsorship|(does|do|will|can|is) not (sponsor|transfer) (work |employment )?visas?|(unable|cannot|can't|can ?not) (to )?(provide |offer )?(work )?visa sponsorship|(unable|cannot|can't|can ?not) (to )?(sponsor|transfer) (work |employment )?visas?|no (work )?visa sponsorship|(?<!or )without (the need for )?(current or future )?(visa )?sponsorship|sponsorship (is )?not available)\b/i;

interface HimalayasJob {
  title: string;
  companyName: string;
  companySlug: string;
  description: string;
  /** Epoch seconds. */
  pubDate: number | string;
  /** Country names the role is open to; empty means worldwide. */
  locationRestrictions: string[];
  /** Stable job URL. */
  guid: string;
}

interface SearchResponse {
  jobs?: HimalayasJob[];
}

export function refusesSponsorship(description: string): string | undefined {
  return description.match(NO_SPONSORSHIP)?.[0];
}

/** Himalayas, a remote-only job board. Only roles open to US-based candidates are kept. */
export function himalayas(): Source {
  return {
    company: "Himalayas",
    category: "startup",
    async list() {
      const skipNoSponsorship = loadPreferences().skip_restricted_status;
      const byGuid = new Map<string, Job>();
      for (const q of QUERIES) {
        for (let page = 1; page <= MAX_PAGES; page++) {
          const url = `${API}?q=${encodeURIComponent(q)}&country=US&page=${page}`;
          const { jobs = [] } = await fetchJson<SearchResponse>(url);
          for (const j of jobs) {
            if (byGuid.has(j.guid)) continue;
            const countries = j.locationRestrictions ?? [];
            if (countries.length > 0 && !countries.includes("United States")) continue;
            if (AGENCIES.test(j.companyName) || AGENCIES.test(j.companySlug)) continue;
            const description = htmlToText(j.description ?? "");
            if (skipNoSponsorship && refusesSponsorship(description)) continue;
            const posted = Number(j.pubDate) * 1000;
            byGuid.set(j.guid, {
              id: j.guid,
              company: j.companyName,
              title: j.title,
              locations: ["Remote, US"],
              url: j.guid,
              description,
              ...(Number.isFinite(posted) && posted > 0 ? { postedAt: new Date(posted).toISOString() } : {}),
            });
          }
          if (jobs.length < 20) break;
        }
      }
      return [...byGuid.values()];
    },
  };
}
