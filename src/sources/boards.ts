/**
 * Review guide
 * Read first: greenhouse, ashby, lever.
 * Decisions:
 * - One fetcher per job-board vendor; a watchlist entry only names the vendor and the board.
 * - Greenhouse `program` (2026-12-21): some boards hold several businesses, told apart by the board's own "Program" field.
 *   With `program` set, only roles carrying that value are kept, so one watchlist entry stays one business.
 * Proven by: not tested by a test file; checked with `npm run list` on a board with and without `program`.
 */
import { fetchJson, htmlToText } from "../http.js";
import { SEARCH_TERMS, type Job, type Source } from "../types.js";

interface GreenhouseJob {
  id: number;
  title: string;
  absolute_url: string;
  location: { name: string };
  offices?: { name: string }[];
  first_published?: string;
  content?: string;
  /** Custom fields the company added to its board, for example { name: "Program", value: ["Starlink"] }. */
  metadata?: { name: string; value: string | string[] | null }[] | null;
}

/** True when the job's "Program" field on the board holds `program`. */
function isInProgram(job: GreenhouseJob, program: string): boolean {
  for (const field of job.metadata ?? []) {
    if (field.name !== "Program" || field.value === null) continue;
    if (Array.isArray(field.value)) {
      if (field.value.includes(program)) return true;
    } else if (field.value === program) {
      return true;
    }
  }
  return false;
}

/** Greenhouse returns the whole board in one call; filtering happens downstream. `program` keeps one business of a shared board. */
export function greenhouse(company: string, token: string, program?: string): Source {
  const api = `https://boards-api.greenhouse.io/v1/boards/${token}/jobs`;
  return {
    company,
    async list() {
      const { jobs: allJobs } = await fetchJson<{ jobs: GreenhouseJob[] }>(api);
      let jobs = allJobs;
      if (program) jobs = allJobs.filter((job) => isInProgram(job, program));
      return jobs.map((j) => ({
        id: String(j.id),
        company,
        title: j.title,
        locations: [j.location.name, ...(j.offices ?? []).map((o) => o.name)],
        url: j.absolute_url,
        ...(j.first_published ? { postedAt: j.first_published } : {}),
      }));
    },
    async describe(job) {
      const j = await fetchJson<GreenhouseJob>(`${api}/${job.id}`);
      // Greenhouse double-encodes HTML entities in `content`.
      return htmlToText(htmlToText(j.content ?? ""));
    },
  };
}

interface AshbyJob {
  id: string;
  title: string;
  location: string;
  secondaryLocations?: { location: string }[];
  address?: { postalAddress?: { addressLocality?: string; addressRegion?: string } };
  jobUrl: string;
  publishedAt?: string;
  descriptionPlain?: string;
  isListed?: boolean;
}

const ASHBY_GRAPHQL = "https://jobs.ashbyhq.com/api/non-user-graphql";

async function ashbyGraphql<T>(operationName: string, variables: Record<string, string>, query: string): Promise<T> {
  const res = await fetchJson<{ data: T }>(`${ASHBY_GRAPHQL}?op=${operationName}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operationName, variables, query }),
  });
  return res.data;
}

/**
 * Boards that turned the public posting API off (Whatnot) still serve their jobs page, which reads the same
 * GraphQL endpoint used here. The list has no dates, so these postings count as fresh once the company is bootstrapped.
 */
async function ashbyFromJobsPage(company: string, board: string): Promise<Job[]> {
  const { jobBoard } = await ashbyGraphql<{
    jobBoard: { jobPostings: { id: string; title: string; locationName: string; secondaryLocations?: { locationName: string }[] }[] };
  }>(
    "ApiJobBoardWithTeams",
    { organizationHostedJobsPageName: board },
    "query ApiJobBoardWithTeams($organizationHostedJobsPageName: String!) { jobBoard: jobBoardWithTeams(organizationHostedJobsPageName: $organizationHostedJobsPageName) { jobPostings { id title locationName secondaryLocations { locationName } } } }",
  );
  return jobBoard.jobPostings.map((p) => ({
    id: p.id,
    company,
    title: p.title,
    locations: [p.locationName, ...(p.secondaryLocations ?? []).map((l) => l.locationName)].filter(Boolean),
    url: `https://jobs.ashbyhq.com/${board}/${p.id}`,
  }));
}

export function ashby(company: string, board: string): Source {
  let fromJobsPage = false;
  return {
    company,
    async describe(job) {
      if (!fromJobsPage) return "";
      const { jobPosting } = await ashbyGraphql<{ jobPosting: { descriptionHtml?: string } }>(
        "ApiJobPosting",
        { organizationHostedJobsPageName: board, jobPostingId: job.id },
        "query ApiJobPosting($organizationHostedJobsPageName: String!, $jobPostingId: String!) { jobPosting(organizationHostedJobsPageName: $organizationHostedJobsPageName, jobPostingId: $jobPostingId) { descriptionHtml } }",
      );
      return htmlToText(jobPosting.descriptionHtml ?? "");
    },
    async list() {
      let jobs: AshbyJob[];
      try {
        ({ jobs } = await fetchJson<{ jobs: AshbyJob[] }>(`https://api.ashbyhq.com/posting-api/job-board/${board}`));
      } catch (err) {
        if (!String(err).includes("-> 404")) throw err;
        fromJobsPage = true;
        return ashbyFromJobsPage(company, board);
      }
      return jobs
        .filter((j) => j.isListed !== false)
        .map((j) => {
          const postal = j.address?.postalAddress;
          return {
            id: j.id,
            company,
            title: j.title,
            locations: [
              postal?.addressLocality ? `${postal.addressLocality}, ${postal.addressRegion ?? ""}` : "",
              j.location,
              ...(j.secondaryLocations ?? []).map((l) => l.location),
            ].filter(Boolean),
            url: j.jobUrl,
            ...(j.publishedAt ? { postedAt: j.publishedAt } : {}),
            ...(j.descriptionPlain ? { description: j.descriptionPlain } : {}),
          };
        });
    },
  };
}

interface JibeJob {
  data: {
    slug: string;
    title: string;
    city?: string;
    state?: string;
    full_location?: string;
    posted_date?: string;
    description?: string;
  };
}

/** Jibe (iCIMS) career sites expose a paged search API at /api/jobs. */
export function jibe(company: string, origin: string, sitePath: string): Source {
  const PAGE_SIZE = 100;
  return {
    company,
    async list() {
      const jobs: Job[] = [];
      for (const term of SEARCH_TERMS) {
        for (let page = 1; page <= 10; page++) {
          const res = await fetchJson<{ totalCount: number; jobs: JibeJob[] }>(
            `${origin}/api/jobs?keywords=${encodeURIComponent(term)}&page=${page}&limit=${PAGE_SIZE}`,
          );
          for (const { data: j } of res.jobs) {
            jobs.push({
              id: j.slug,
              company,
              title: j.title,
              locations: [j.full_location ?? `${j.city ?? ""}, ${j.state ?? ""}`],
              url: `${origin}/${sitePath}/jobs/${j.slug}`,
              ...(j.posted_date ? { postedAt: j.posted_date } : {}),
              ...(j.description ? { description: htmlToText(j.description) } : {}),
            });
          }
          if (page * PAGE_SIZE >= res.totalCount || res.jobs.length === 0) break;
        }
      }
      return jobs;
    },
  };
}

interface LeverJob {
  id: string;
  text: string;
  categories: { location?: string; allLocations?: string[] };
  workplaceType?: string;
  hostedUrl: string;
  createdAt?: number;
  descriptionPlain?: string;
  additionalPlain?: string;
}

/** Lever returns the whole board in one call, descriptions included. */
export function lever(company: string, board: string): Source {
  return {
    company,
    async list() {
      const jobs = await fetchJson<LeverJob[]>(`https://api.lever.co/v0/postings/${board}?mode=json`);
      return jobs.map((j) => ({
        id: j.id,
        company,
        title: j.text,
        locations: [
          ...(j.categories.allLocations ?? [j.categories.location ?? ""]),
          ...(j.workplaceType === "remote" ? ["Remote"] : []),
        ].filter(Boolean),
        url: j.hostedUrl,
        ...(j.createdAt ? { postedAt: new Date(j.createdAt).toISOString() } : {}),
        description: [j.descriptionPlain, j.additionalPlain].filter(Boolean).join("\n\n"),
      }));
    },
  };
}

interface PhenomJob {
  jobId: string;
  title: string;
  location?: string;
  multi_location?: string[];
  postedDate?: string;
  descriptionTeaser?: string;
}

/**
 * Phenom career sites answer a POST to /widgets with the same search the page runs. `sitePath` is the region and language in
 * the site's own links ("us/en" for most). With the wrong one, a job link opens the site's home page instead of the job.
 */
export function phenom(company: string, host: string, sitePath: string): Source {
  const PAGE_SIZE = 100;
  return {
    company,
    async list() {
      const byId = new Map<string, Job>();
      for (const term of SEARCH_TERMS) {
        for (let from = 0; from < 300; from += PAGE_SIZE) {
          const res = await fetchJson<{ refineSearch?: { totalHits?: number; data?: { jobs?: PhenomJob[] } } }>(
            `https://${host}/widgets`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                lang: "en_us", deviceType: "desktop", country: "us", pageName: "search-results", ddoKey: "refineSearch",
                sortBy: "Most recent", subsearch: "", from, jobs: true, counts: false, all_fields: [], size: PAGE_SIZE,
                clearAll: false, jdsource: "facets", isSliderEnable: false, siteType: "external", keywords: term,
                global: true, selected_fields: {}, locationData: {},
              }),
            },
          );
          const jobs = res.refineSearch?.data?.jobs ?? [];
          for (const j of jobs) {
            if (byId.has(j.jobId)) continue;
            byId.set(j.jobId, {
              id: j.jobId,
              company,
              title: j.title,
              locations: [...new Set([j.location ?? "", ...(j.multi_location ?? [])])].filter(Boolean),
              url: `https://${host}/${sitePath}/job/${j.jobId}`,
              ...(j.postedDate ? { postedAt: j.postedDate.replace("+0000", "Z") } : {}),
              ...(j.descriptionTeaser ? { description: j.descriptionTeaser } : {}),
            });
          }
          if (jobs.length < PAGE_SIZE || from + PAGE_SIZE >= (res.refineSearch?.totalHits ?? 0)) break;
        }
      }
      return [...byId.values()];
    },
  };
}

interface PinpointJob {
  id: string;
  title: string;
  url: string;
  description?: string;
  key_responsibilities?: string;
  skills_knowledge_expertise?: string;
  workplace_type_text?: string;
  location?: { name?: string; city?: string; province?: string | null };
}

/**
 * Pinpoint career sites (Align Technology) serve every open posting, with its full description, at /postings.json.
 * The feed has no posted date, so these postings count as fresh once the company is bootstrapped.
 */
export function pinpoint(company: string, host: string): Source {
  return {
    company,
    async list() {
      const { data } = await fetchJson<{ data: PinpointJob[] }>(`https://${host}/postings.json`);
      return data.map((j) => {
        // Pinpoint splits the description into three HTML sections; join them so scoring sees the whole JD.
        const descriptionHtml = [j.description, j.key_responsibilities, j.skills_knowledge_expertise].filter(Boolean).join("\n");
        return {
          id: j.id,
          company,
          title: j.title,
          locations: [j.location?.name ?? "", j.workplace_type_text ?? ""].filter(Boolean),
          url: j.url,
          description: htmlToText(descriptionHtml),
        };
      });
    },
    async describe() {
      return "";
    },
  };
}
