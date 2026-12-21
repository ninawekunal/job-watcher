import { fetchJson, fetchText, htmlToText } from "../http.js";
import { SEARCH_TERMS, type Job, type Source } from "../types.js";

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

const BROWSER_NAV_HEADERS = {
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
  "sec-fetch-mode": "navigate",
  "sec-fetch-dest": "document",
  "sec-fetch-site": "none",
};

// ---------------------------------------------------------------- Apple

interface AppleResult {
  id: string;
  positionId: string;
  postingTitle: string;
  transformedPostingTitle: string;
  postDateInGMT?: string;
  jobSummary?: string;
  locations: { name: string }[];
}

/** Apple: search API. The `format` object is mandatory or the API silently returns nothing. */
export function apple(): Source {
  const company = "Apple";
  const LOCATIONS = ["postLocation-SEA", "postLocation-SCV", "postLocation-SFMETRO"];
  const MAX_PAGES = 15;

  return {
    company,
    async list() {
      const byPosition = new Map<string, Job>();
      for (const term of SEARCH_TERMS) {
        for (let page = 1; page <= MAX_PAGES; page++) {
          const res = await fetchJson<{ res: { totalRecords: number; searchResults: AppleResult[] } }>(
            "https://jobs.apple.com/api/v1/search",
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                query: term,
                filters: { locations: LOCATIONS },
                page,
                locale: "en-us",
                sort: "newest",
                format: { longDate: "MMMM D, YYYY", mediumDate: "MMM D, YYYY" },
              }),
            },
          );
          const results = res.res.searchResults;
          for (const r of results) {
            // Multi-location roles appear once per location; merge them by positionId.
            const existing = byPosition.get(r.positionId);
            const locations = r.locations.map((l) => l.name);
            if (existing) {
              existing.locations = [...new Set([...existing.locations, ...locations])];
              continue;
            }
            byPosition.set(r.positionId, {
              id: r.positionId,
              company,
              title: r.postingTitle,
              locations,
              url: `https://jobs.apple.com/en-us/details/${r.id}/${r.transformedPostingTitle}`,
              ...(r.postDateInGMT ? { postedAt: r.postDateInGMT } : {}),
            });
          }
          if (results.length === 0 || page * 20 >= res.res.totalRecords) break;
        }
      }
      return [...byPosition.values()];
    },
    async describe(job) {
      // Details are keyed by the location-specific job number in the URL, not the positionId.
      const jobNumber = new URL(job.url).pathname.split("/")[3];
      const res = await fetchJson<{
        res: { jobSummary?: string; description?: string; minimumQualifications?: string; preferredQualifications?: string };
      }>(`https://jobs.apple.com/api/v1/jobDetails/${jobNumber}`);
      const d = res.res;
      return htmlToText(
        [d.jobSummary, d.description, d.minimumQualifications, d.preferredQualifications].filter(Boolean).join("\n\n"),
      );
    },
  };
}

// ---------------------------------------------------------------- Walmart

interface WalmartJob {
  text?: string;
  metadata: {
    jobId: string;
    title: string;
    primaryLocationCity?: string;
    primaryLocationState?: string;
    jobPostingStartDate?: number;
    reqType?: string;
  };
}

/** Walmart: semantic search. Pagination is broken, so each term is one large request. */
export function walmart(): Source {
  const company = "Walmart";
  return {
    company,
    async list() {
      const jobs: Job[] = [];
      for (const term of SEARCH_TERMS) {
        const res = await fetchJson<{ jobs: WalmartJob[] }>(
          "https://careers.walmart.com/api/ai/search-ai/api/v1/combined/hybrid-search?page=0&size=1000&locale=en_US",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              query: `${term} primaryLocationState IN [CA,WA]`,
              basicSearch: false,
              filter: "",
              locale: "en_US",
            }),
          },
        );
        for (const { metadata: m, text } of res.jobs) {
          if (m.reqType && m.reqType !== "External") continue;
          jobs.push({
            id: m.jobId,
            company,
            title: m.title,
            locations: [`${titleCase(m.primaryLocationCity ?? "")}, ${m.primaryLocationState ?? ""}`],
            url: `https://careers.walmart.com/us/en/jobs/${m.jobId}`,
            ...(m.jobPostingStartDate ? { postedAt: new Date(m.jobPostingStartDate).toISOString() } : {}),
            ...(text ? { description: text } : {}),
          });
        }
      }
      return jobs;
    },
  };
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

// ---------------------------------------------------------------- Oracle Recruiting Cloud (Dell, JPMorgan Chase)

interface OracleRequisition {
  Id: string;
  Title: string;
  PostedDate?: string;
  PrimaryLocation?: string;
  secondaryLocations?: { Name: string }[];
}

interface OracleConfig {
  company: string;
  /** REST host, e.g. "jpmc.fa.oraclecloud.com". */
  host: string;
  siteNumber: string;
  /** Location facet id for the United States, when the site needs one to keep results small. */
  usFacet?: string;
  /** Public job page prefix; the requisition id is appended. */
  jobUrlBase: string;
}

/** Oracle Recruiting Cloud REST API. `expand=requisitionList` is required or only the count comes back. */
export function oracleRecruiting(cfg: OracleConfig): Source {
  const api = `https://${cfg.host}/hcmRestApi/resources/latest`;
  return {
    company: cfg.company,
    async list() {
      const jobs: Job[] = [];
      for (const term of SEARCH_TERMS) {
        const facet = cfg.usFacet ? `,selectedLocationsFacet=${cfg.usFacet}` : "";
        const finder = `findReqs;siteNumber=${cfg.siteNumber},limit=200,offset=0,keyword="${term}"${facet},sortBy=POSTING_DATES_DESC`;
        const res = await fetchJson<{ items: { requisitionList?: OracleRequisition[] }[] }>(
          `${api}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=${encodeURIComponent(finder)}`,
        );
        for (const r of res.items[0]?.requisitionList ?? []) {
          jobs.push({
            id: r.Id,
            company: cfg.company,
            title: r.Title,
            locations: [r.PrimaryLocation ?? "", ...(r.secondaryLocations ?? []).map((l) => l.Name)].filter(Boolean),
            url: cfg.jobUrlBase + r.Id,
            ...(r.PostedDate ? { postedAt: r.PostedDate } : {}),
          });
        }
      }
      return jobs;
    },
    async describe(job) {
      const finder = `ById;Id="${job.id}",siteNumber=${cfg.siteNumber}`;
      const res = await fetchJson<{
        items: { ExternalDescriptionStr?: string; ExternalResponsibilitiesStr?: string; ExternalQualificationsStr?: string }[];
      }>(`${api}/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=${encodeURIComponent(finder)}`);
      const d = res.items[0];
      return htmlToText(
        [d?.ExternalDescriptionStr, d?.ExternalResponsibilitiesStr, d?.ExternalQualificationsStr].filter(Boolean).join("\n\n"),
      );
    },
  };
}

// ---------------------------------------------------------------- Atlassian

interface AtlassianListing {
  id: string | number;
  title: string;
  locations?: string[];
  overview?: string;
  responsibilities?: string;
  qualifications?: string;
  applyUrl: string;
  portalJobPost?: { updatedDate?: string };
}

/** Atlassian publishes every open role as one JSON list; `updatedDate` is the closest thing to a posted date. */
export function atlassian(): Source {
  const company = "Atlassian";
  return {
    company,
    async list() {
      const listings = await fetchJson<AtlassianListing[]>("https://www.atlassian.com/endpoint/careers/listings");
      return listings.map((l) => {
        const updated = l.portalJobPost?.updatedDate ? Date.parse(l.portalJobPost.updatedDate) : NaN;
        return {
          id: String(l.id),
          company,
          title: l.title,
          locations: l.locations ?? [],
          url: `https://www.atlassian.com/company/careers/details/${l.id}`,
          ...(Number.isNaN(updated) ? {} : { postedAt: new Date(updated).toISOString() }),
          description: htmlToText([l.overview, l.responsibilities, l.qualifications].filter(Boolean).join("\n\n")),
        };
      });
    },
  };
}

// ---------------------------------------------------------------- Amazon

interface AmazonJob {
  id_icims: string;
  title: string;
  normalized_location?: string;
  /** Each entry is a JSON-encoded object, not a plain string. */
  locations?: string[];
  job_path: string;
  posted_date?: string;
  description?: string;
  basic_qualifications?: string;
  preferred_qualifications?: string;
}

function amazonLocation(raw: string): string {
  try {
    return (JSON.parse(raw) as { normalizedLocation?: string }).normalizedLocation ?? "";
  } catch {
    return raw;
  }
}

/** Amazon: amazon.jobs search JSON, newest first. Only the first pages matter because older postings are skipped anyway. */
export function amazon(): Source {
  const company = "Amazon";
  const PAGE_SIZE = 100;
  const MAX_PAGES = 3;

  return {
    company,
    async list() {
      const byId = new Map<string, Job>();
      for (const term of SEARCH_TERMS) {
        for (let page = 0; page < MAX_PAGES; page++) {
          const params = new URLSearchParams({
            base_query: term,
            country: "USA",
            sort: "recent",
            result_limit: String(PAGE_SIZE),
            offset: String(page * PAGE_SIZE),
          });
          const res = await fetchJson<{ hits: number; jobs: AmazonJob[] }>(
            `https://www.amazon.jobs/en/search.json?${params}`,
          );
          for (const j of res.jobs) {
            if (byId.has(j.id_icims)) continue;
            const posted = j.posted_date ? new Date(j.posted_date) : undefined;
            byId.set(j.id_icims, {
              id: j.id_icims,
              company,
              title: j.title,
              locations: [...new Set([j.normalized_location ?? "", ...(j.locations ?? []).map(amazonLocation)])].filter(Boolean),
              url: `https://www.amazon.jobs${j.job_path}`,
              ...(posted && !Number.isNaN(posted.getTime()) ? { postedAt: posted.toISOString() } : {}),
              // Headings let requiredYears() tell the basic qualifications from the preferred ones.
              description: htmlToText(
                [
                  j.description,
                  j.basic_qualifications && `Basic qualifications\n${j.basic_qualifications}`,
                  j.preferred_qualifications && `Preferred qualifications\n${j.preferred_qualifications}`,
                ].filter(Boolean).join("\n\n"),
              ),
            });
          }
          if (res.jobs.length < PAGE_SIZE || (page + 1) * PAGE_SIZE >= res.hits) break;
        }
      }
      return [...byId.values()];
    },
  };
}
