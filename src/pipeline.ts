/**
 * Review guide
 * Read first: writePipeline, groupFor, statusFor.
 * Decisions:
 * - state/pipeline.json is the one file the pipeline page reads: every watched company with its group and health, plus
 *   cumulative Jev usage. It is rebuilt from watchlist.yaml, discovered.json and health.json on every saved run.
 * - Jev usage keeps a fixed `baseline` (an estimate for runs before usage was logged) apart from `measured` (summed
 *   from real `usage.input_tokens`), so the page can label the estimate. TypeSafe bills input tokens only.
 * - Usage covers job-watcher only: /job-apply and jev-browser share the key but do not write here.
 * Proven by: not tested; checked by running writePipeline against the current state files.
 */
import { readFile, writeFile } from "node:fs/promises";
import { careersUrl, DISCOVERED, type WatchEntry } from "./sources/index.js";
import type { HealthState } from "./state.js";

const PIPELINE_PATH = new URL("../state/pipeline.json", import.meta.url);

/** TypeSafe price for Jev input tokens (docs.typesafe.ai/models, 2026-11-27): $42 per billion. Output tokens are free. */
const USD_PER_MILLION_INPUT_TOKENS = 0.042;

/** Built-in sources that list many companies' roles rather than one company's own board. */
const AGGREGATOR_KEYS = new Set(["ycombinator", "himalayas", "hn"]);

export type PipelineGroup = "bigtech" | "startup" | "aggregator" | "discovered";
export type PipelineStatus = "ok" | "failing" | "paused" | "manual" | "not run yet";

export interface PipelineCompany {
  name: string;
  group: PipelineGroup;
  /** Feed type: greenhouse, ashby, lever, workday, oracle, phenom, jibe, builtin or manual. */
  type: string;
  status: PipelineStatus;
  /** Postings the feed listed on its last successful run. */
  listed?: number;
  lastOkAt?: string;
  careers?: string;
  note?: string;
}

export interface JevUsage {
  usdPerMillionInputTokens: number;
  /** Estimated from daily.json history (1,219 postings, Oct 1 to Nov 27) and one measured call of 8,971 tokens. */
  baseline: { requests: number; inputTokens: number; through: string; estimated: true };
  /** Real totals from each scoring call's `usage.input_tokens` since logging began. */
  measured: { requests: number; inputTokens: number; since: string };
}

export interface PipelineState {
  updatedAt: string;
  companies: PipelineCompany[];
  jevUsage: JevUsage;
}

/** Listed counts for this run, keyed by company, for discovered boards (which never enter health.json). */
export type ListedThisRun = Map<string, number>;

function groupFor(entry: WatchEntry): PipelineGroup {
  if (entry.type === "builtin" && entry.key && AGGREGATOR_KEYS.has(entry.key)) return "aggregator";
  if (entry.category === "startup") return "startup";
  return "bigtech";
}

function statusFor(entry: WatchEntry, health: HealthState): PipelineStatus {
  if (entry.type === "manual") return "manual";
  if (entry.enabled === false) return "paused";
  const h = health[entry.name];
  if (!h) return "not run yet";
  if (h.failStreak > 0) return "failing";
  return "ok";
}

async function loadUsage(now: string): Promise<JevUsage> {
  try {
    const previous = JSON.parse(await readFile(PIPELINE_PATH, "utf8")) as PipelineState;
    return previous.jevUsage;
  } catch {
    // First write: start the measured counter now, on top of the estimate for everything scored before it.
    return {
      usdPerMillionInputTokens: USD_PER_MILLION_INPUT_TOKENS,
      baseline: { requests: 1_219, inputTokens: 12_800_000, through: now, estimated: true },
      measured: { requests: 0, inputTokens: 0, since: now },
    };
  }
}

export async function writePipeline(
  watchlist: WatchEntry[],
  health: HealthState,
  listedThisRun: ListedThisRun,
  runUsage: { requests: number; inputTokens: number },
  now: string,
): Promise<PipelineCompany[]> {
  const fromWatchlist: PipelineCompany[] = watchlist.map((entry) => {
    const h = health[entry.name];
    const url = careersUrl(entry);
    return {
      name: entry.name,
      group: groupFor(entry),
      type: entry.type,
      status: statusFor(entry, health),
      ...(h ? { listed: h.listed, lastOkAt: h.lastOkAt } : {}),
      ...(url ? { careers: url } : {}),
      ...(entry.note ? { note: entry.note } : {}),
    };
  });

  const watchlistNames = new Set(watchlist.map((e) => e.name));
  // A board promoted into watchlist.yaml is listed once, under the watchlist.
  const fromDiscovery: PipelineCompany[] = DISCOVERED.filter((b) => !watchlistNames.has(b.name)).map((b) => {
    const listed = listedThisRun.get(b.name);
    let status: PipelineStatus = "ok";
    if (listed === undefined) status = "not run yet";
    if (!b.enabled) status = "paused";
    return {
      name: b.name,
      group: "discovered",
      type: b.type,
      status,
      ...(listed !== undefined ? { listed } : {}),
    };
  });

  const jevUsage = await loadUsage(now);
  jevUsage.measured.requests += runUsage.requests;
  jevUsage.measured.inputTokens += runUsage.inputTokens;

  const state: PipelineState = { updatedAt: now, companies: [...fromWatchlist, ...fromDiscovery], jevUsage };
  await writeFile(PIPELINE_PATH, JSON.stringify(state, null, 2) + "\n");
  return state.companies;
}
