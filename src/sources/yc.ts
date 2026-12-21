import { fetchText, htmlToText } from "../http.js";
import type { Job, Source } from "../types.js";

const ORIGIN = "https://www.ycombinator.com";

/** YC's public jobs pages, one per location, each server-rendering ~40-50 of the newest postings. */
const LIST_PAGES = [
  "/jobs/role/software-engineer/san-francisco",
  "/jobs/role/software-engineer/seattle",
  "/jobs/role/software-engineer/remote",
];

interface YcJob {
  id: number;
  title: string;
  url: string;
  location: string;
  companyName: string;
  companyBatchName?: string;
  /** Relative age, e.g. "about 8 hours", "7 days", "1 month". */
  createdAt?: string;
  description?: string;
}

/** Pages embed their data as JSON in a `data-page` attribute (Inertia.js). */
function pageProps<T>(html: string): T {
  const raw = html.match(/data-page="([^"]+)"/)?.[1];
  if (!raw) throw new Error("YC page data not found; layout changed");
  const json = raw
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
  return (JSON.parse(json) as { props: T }).props;
}

function postedAt(relative: string | undefined): { postedAt?: string } {
  const m = relative?.match(/(\d+|an?|about an?)\s*(minute|hour|day|month|year)/i);
  if (!m) return {};
  const n = /^\d+$/.test(m[1] ?? "") ? Number(m[1]) : 1;
  const unitMs = { minute: 6e4, hour: 3.6e6, day: 8.64e7, month: 2.592e9, year: 3.1536e10 }[
    (m[2] ?? "day").toLowerCase() as "minute" | "hour" | "day" | "month" | "year"
  ];
  return { postedAt: new Date(Date.now() - n * unitMs).toISOString() };
}

export function ycombinator(): Source {
  return {
    company: "Y Combinator",
    category: "startup",
    async list() {
      const byId = new Map<number, Job>();
      for (const path of LIST_PAGES) {
        const { jobPostings } = pageProps<{ jobPostings: YcJob[] }>(await fetchText(ORIGIN + path));
        for (const j of jobPostings) {
          byId.set(j.id, {
            id: String(j.id),
            company: j.companyBatchName ? `${j.companyName} (YC ${j.companyBatchName})` : j.companyName,
            title: j.title,
            locations: j.location.split(" / "),
            url: ORIGIN + j.url,
            ...postedAt(j.createdAt),
          });
        }
      }
      return [...byId.values()];
    },
    async describe(job) {
      const { job: detail } = pageProps<{ job: YcJob }>(await fetchText(job.url));
      return htmlToText(detail.description ?? "");
    },
  };
}
