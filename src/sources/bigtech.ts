/**
 * Review guide
 * Read first: walmart, atlassian, pageMainText.
 * Decisions:
 * - Each company here has its own careers API, so each gets its own small fetcher.
 * - Walmart (2026-12-21): the old search address was removed. The careers site now sends the same search through its
 *   GraphQL endpoint with a fixed query id. The list carries no description and no date. Both are on the job's own page.
 * - Walmart posted date: the runner checks a role's age right after `list`, so the date has to be set there. Reading 1,300 job
 *   pages per scan is too many, so `list` reads the page only for roles that pass the title and location filter (about 25).
 *   The same page gives the description, so those roles need no second fetch. A page that fails leaves the role undated,
 *   and `describe` tries again later.
 *   If Walmart ships a new query id the list fails loudly with an HTTP error, the same way the old address did.
 * - Atlassian (2026-12-21): the JSON list endpoint now answers with an empty list. The careers page itself embeds every
 *   open role as JSON, so the list is read from the page and `describe` reads the role's own page.
 * - Atlassian postings carry no posted date. The seen list still stops a role from being scored twice.
 * Proven by: not tested by a test file; checked with `ONLY=walmart,atlassian npm run list`, one `describe` call each, and by
 *   printing the posted date of every Walmart candidate.
 */
import { isCandidate } from "../filter.js";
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
  metadata: {
    jobId: string;
    jobPostingTitle: string;
    primaryLocationCity?: string | null;
    primaryLocationState?: string | null;
  };
}

/** The id the careers site sends for its job search. It names a query stored on Walmart's server. */
const WALMART_SEARCH_QUERY_ID = "b09f52ab-9c7f-421f-8a2a-d990b6f288a8";

async function fetchPage(url: string): Promise<string> {
  return fetchText(url, { headers: { "user-agent": BROWSER_USER_AGENT, ...BROWSER_NAV_HEADERS } });
}

/** The readable text inside a page's <main> element, or of the whole page when there is none. */
function mainText(html: string): string {
  const main = html.match(/<main[\s\S]*<\/main>/i);
  if (main) return htmlToText(main[0]);
  return htmlToText(html);
}

async function pageMainText(url: string): Promise<string> {
  return mainText(await fetchPage(url));
}

/** Walmart's job page carries the date the posting opened inside its page data, as "jobPostingStartDate":"2026-12-16T00:00:00.000+00:00". */
function walmartPostedAt(html: string): string | undefined {
  const match = html.match(/"jobPostingStartDate":"([^"]+)"/);
  if (!match) return undefined;
  const time = Date.parse(match[1]!);
  if (Number.isNaN(time)) return undefined;
  return new Date(time).toISOString();
}

/** Walmart: semantic search through the careers site's GraphQL endpoint. Each term is one large request. */
export function walmart(): Source {
  const company = "Walmart";
  return {
    company,
    async list() {
      const jobs: Job[] = [];
      for (const term of SEARCH_TERMS) {
        const res = await fetchJson<{ data: { hybridCombinedSearchV2: { jobs: WalmartJob[] } } }>("https://careers.walmart.com/api/graphql", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            queryId: WALMART_SEARCH_QUERY_ID,
            variables: {
              // The state list inside the query text is how the site's own search narrows by location.
              request: { query: `${term} primaryLocationState IN [CA,WA]`, isBasicSearch: false, filter: "" },
              locale: "en_US",
              page: 0,
              size: 1000,
            },
          }),
        });
        for (const { metadata: m } of res.data.hybridCombinedSearchV2.jobs) {
          jobs.push({
            id: m.jobId,
            company,
            title: m.jobPostingTitle,
            locations: [`${titleCase(m.primaryLocationCity ?? "")}, ${m.primaryLocationState ?? ""}`],
            url: `https://careers.walmart.com/us/en/jobs/${m.jobId}`,
          });
        }
      }
      // Each search term returns overlapping roles, so a role is read once. Only roles the runner would keep get a page read.
      const pagesRead = new Set<string>();
      for (const job of jobs) {
        if (pagesRead.has(job.id) || !isCandidate(job)) continue;
        pagesRead.add(job.id);
        const html = await fetchPage(job.url).catch(() => undefined);
        if (!html) continue;
        const postedAt = walmartPostedAt(html);
        // Every copy of this role in the list gets the same date and text, because the runner may keep any of them.
        for (const sameRole of jobs) {
          if (sameRole.id !== job.id) continue;
          if (postedAt) sameRole.postedAt = postedAt;
          sameRole.description = mainText(html);
        }
      }
      return jobs;
    },
    // The search result has no description, so it is read from the job's own page when the job is about to be scored.
    async describe(job) {
      return pageMainText(job.url);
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
  fields: { id: string | number; title: string; locations?: string[] };
}

/** The text that comes right before the embedded list of roles in the careers page. */
const ATLASSIAN_LIST_MARKER = '"type":"careersGallery","parameters":{"data":{"type":"json","value":';

/**
 * The JSON array that starts at `start` in `text`, found by counting brackets.
 * Brackets inside quoted strings are skipped, so a "[" in a job title cannot end the array early.
 */
function jsonArrayAt(text: string, start: number): string {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (char === "\\") i++;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === "[") {
      depth++;
    } else if (char === "]") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  throw new Error("Atlassian: the embedded job list never closes");
}

/** Atlassian embeds every open role as JSON inside its careers page. There is no posted date. */
export function atlassian(): Source {
  const company = "Atlassian";
  return {
    company,
    async list() {
      const page = await fetchText("https://www.atlassian.com/company/careers/all-jobs", {
        headers: { "user-agent": BROWSER_USER_AGENT, ...BROWSER_NAV_HEADERS },
      });
      const markerAt = page.indexOf(ATLASSIAN_LIST_MARKER);
      if (markerAt === -1) throw new Error("Atlassian: the careers page no longer embeds the job list");
      const listStart = markerAt + ATLASSIAN_LIST_MARKER.length;
      const listings = JSON.parse(jsonArrayAt(page, listStart)) as AtlassianListing[];
      return listings.map((listing) => ({
        id: String(listing.fields.id),
        company,
        title: listing.fields.title,
        locations: listing.fields.locations ?? [],
        url: `https://www.atlassian.com/company/careers/details/${listing.fields.id}`,
      }));
    },
    // The embedded list has no description, so it is read from the role's own page when the role is about to be scored.
    async describe(job) {
      return pageMainText(job.url);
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
