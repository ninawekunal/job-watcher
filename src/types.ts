/**
 * Review guide
 * Read first: Job, Source, DiscoveredBoard.
 * Decisions:
 * - Source.discovered marks boards found by src/discover.ts, so the runner can keep them out of failure warnings.
 * - DiscoveredBoard mirrors the board fields of a watchlist.yaml entry, so the same fetchers build both.
 * Proven by: not tested; types only, checked by `npm run typecheck`.
 */
export interface Job {
  /** Stable id within the source, used for de-duplication across runs. */
  id: string;
  company: string;
  title: string;
  locations: string[];
  url: string;
  postedAt?: string;
  /** Plain-text description, when the listing API returns it inline. */
  description?: string;
  /** Set by the runner: the Source that listed this job (differs from `company` for multi-company boards like YC). */
  source?: string;
  category?: Category;
  /** Set by the runner from watchlist.yaml: postings to pass to a referrer instead of applying cold. */
  referral?: string;
}

/** The digest shows big tech and startups as separate sections, each capped. */
export type Category = "bigtech" | "startup";

export interface Source {
  company: string;
  /** Defaults to "bigtech". */
  /** From watchlist.yaml `referral`: matches go to the digest's Referral section with this note. */
  referral?: string;
  category?: Category;
  /** Browser-driven sources are slower and more fragile, so they run once a day instead of every 3 hours. */
  daily?: boolean;
  /** Found by src/discover.ts rather than listed in watchlist.yaml. Its failures do not raise warnings. */
  discovered?: boolean;
  /** From watchlist.yaml `may_be_empty`: listing zero jobs is believed, not reported as a failure. */
  mayBeEmpty?: boolean;
  /** Fetch listings relevant to our search terms. Location filtering happens later. */
  list(): Promise<Job[]>;
  /** Optional detail fetch for sources whose listing API omits the description. */
  describe?(job: Job): Promise<string>;
}

/** The job boards src/discover.ts searches for new companies. */
export type BoardType = "greenhouse" | "ashby" | "lever";

/** One entry of state/discovered.json. Set `enabled: false` by hand to drop a wrong or unwanted board. */
export interface DiscoveredBoard {
  name: string;
  type: BoardType;
  board: string;
  foundAt: string;
  enabled: boolean;
}

export type Verdict = "strong" | "good" | "stretch" | "skip";

export interface ScoredJob extends Job {
  score: number;
  verdict: Verdict;
  reason: string;
  /** What to lead with on the resume for this role. */
  emphasis: string;
  /** Fit per base-resume lane (scoring/rubric.json `lanes`), best first in the digest. */
  lanes: LaneFit[];
  /** Found by the weekly backlog sweep (older than the usual 2-day window); the digest tags it. */
  fromBacklog?: boolean;
}

export interface LaneFit {
  key: string;
  label: string;
  /** The v3 base resume to start from for this lane. */
  resume: string;
  /** 0-10. */
  score: number;
}

/** Search terms each source is queried with. Results are merged and de-duplicated. */
export const SEARCH_TERMS = [
  "software engineer",
  "frontend engineer",
  "full stack engineer",
  "product engineer",
] as const;
