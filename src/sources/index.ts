/**
 * Review guide
 * Read first: build, load, SOURCES.
 * Decisions:
 * - A Greenhouse entry may set `program` to keep one business of a shared board (see src/sources/boards.ts).
 * - watchlist.yaml is the hand-curated list; state/discovered.json holds boards src/discover.ts found, kept apart so the bot never edits the yaml.
 * - Discovered boards come after the watchlist in SOURCES, because the scoring queue is cut at MAX_SCORED_PER_RUN in source order.
 * Proven by: not tested; checked with `npm run list`.
 */
import { existsSync, readFileSync } from "node:fs";
import { parse } from "yaml";
import type { Category, DiscoveredBoard, Source } from "../types.js";
import { amazon, apple, atlassian, oracleRecruiting, walmart } from "./bigtech.js";
import { ashby, greenhouse, jibe, lever, phenom, pinpoint } from "./boards.js";
import { microsoft, netflix, qualcomm } from "./eightfold.js";
import { himalayas } from "./himalayas.js";
import { hnWhoIsHiring } from "./hn.js";
import { meta } from "./meta.js";
import { uber } from "./uber.js";
import { workday } from "./workday.js";
import { ycombinator } from "./yc.js";

/** Sources with custom code, referenced from watchlist.yaml as `type: builtin` + `key`. */
const BUILTINS: Record<string, () => Source> = {
  amazon,
  apple,
  atlassian,
  himalayas,
  hn: hnWhoIsHiring,
  meta,
  microsoft,
  netflix,
  qualcomm,
  uber,
  walmart,
  ycombinator,
};

/** One entry of watchlist.yaml. Board-specific fields are checked when the source is built. */
export interface WatchEntry {
  name: string;
  /** Postings from this company skip outreach: the digest lists them under "Referral" with this note instead. */
  referral?: string;
  type: "greenhouse" | "ashby" | "lever" | "phenom" | "pinpoint" | "workday" | "oracle" | "jibe" | "builtin" | "manual";
  careers?: string;
  category?: Category;
  enabled?: boolean;
  /** This company's board can really be empty, so zero jobs is not a failure. */
  may_be_empty?: boolean;
  note?: string;
  board?: string;
  /** Greenhouse only: keep just the roles whose "Program" field on the board holds this value. */
  program?: string;
  key?: string;
  tenant?: string;
  wd?: number;
  site?: string;
  usFacet?: Record<string, string[]> | string;
  host?: string;
  siteNumber?: string;
  jobUrlBase?: string;
  origin?: string;
  sitePath?: string;
}

function need<K extends keyof WatchEntry>(e: WatchEntry, key: K): NonNullable<WatchEntry[K]> {
  const value = e[key];
  if (value === undefined || value === null || value === "") {
    throw new Error(`watchlist.yaml: "${e.name}" (type ${e.type}) is missing \`${String(key)}\``);
  }
  return value as NonNullable<WatchEntry[K]>;
}

/** The careers link shown in the "check by hand" list: explicit, else derived from the board. */
export function careersUrl(e: WatchEntry): string | undefined {
  if (e.careers) return e.careers;
  switch (e.type) {
    case "greenhouse":
      return `https://job-boards.greenhouse.io/${e.board}`;
    case "ashby":
      return `https://jobs.ashbyhq.com/${e.board}`;
    case "lever":
      return `https://jobs.lever.co/${e.board}`;
    case "phenom":
      return `https://${e.host}/${e.sitePath ?? "us/en"}`;
    case "pinpoint":
      return `https://${e.host}`;
    case "workday":
      return `https://${e.tenant}.wd${e.wd}.myworkdayjobs.com/${e.site}`;
    case "jibe":
      return `${e.origin}/${e.sitePath}/jobs`;
    default:
      return undefined;
  }
}

function build(e: WatchEntry): Source {
  const source = ((): Source => {
    switch (e.type) {
      case "greenhouse":
        return greenhouse(e.name, need(e, "board"), e.program);
      case "ashby":
        return ashby(e.name, need(e, "board"));
      case "lever":
        return lever(e.name, need(e, "board"));
      case "phenom":
        return phenom(e.name, need(e, "host"), e.sitePath ?? "us/en");
      case "pinpoint":
        return pinpoint(e.name, need(e, "host"));
      case "workday":
        return workday({
          company: e.name,
          tenant: need(e, "tenant"),
          wd: need(e, "wd"),
          site: need(e, "site"),
          usFacet: typeof e.usFacet === "object" ? e.usFacet : {},
        });
      case "oracle":
        return oracleRecruiting({
          company: e.name,
          host: need(e, "host"),
          siteNumber: need(e, "siteNumber"),
          jobUrlBase: need(e, "jobUrlBase"),
          ...(typeof e.usFacet === "string" ? { usFacet: e.usFacet } : {}),
        });
      case "jibe":
        return jibe(e.name, need(e, "origin"), need(e, "sitePath"));
      case "builtin": {
        const factory = BUILTINS[need(e, "key")];
        if (!factory) throw new Error(`watchlist.yaml: "${e.name}" has unknown builtin key "${e.key}"`);
        // Builtins carry their own company name (e.g. "Y Combinator"); the watchlist name wins.
        return { ...factory(), company: e.name };
      }
      default:
        throw new Error(`watchlist.yaml: "${e.name}" has unsupported type "${e.type}"`);
    }
  })();
  return {
    ...source,
    ...(e.category ? { category: e.category } : {}),
    ...(e.referral ? { referral: e.referral } : {}),
    ...(e.may_be_empty ? { mayBeEmpty: true } : {}),
  };
}

function load(): WatchEntry[] {
  const doc = parse(readFileSync(new URL("../../watchlist.yaml", import.meta.url), "utf8")) as { companies?: WatchEntry[] };
  const entries = doc.companies ?? [];
  const names = new Set<string>();
  for (const e of entries) {
    if (!e.name || !e.type) throw new Error(`watchlist.yaml: every entry needs \`name\` and \`type\` (${JSON.stringify(e)})`);
    if (names.has(e.name)) throw new Error(`watchlist.yaml: duplicate name "${e.name}"`);
    names.add(e.name);
  }
  return entries;
}

export const WATCHLIST: WatchEntry[] = load();

export const DISCOVERED_PATH = new URL("../../state/discovered.json", import.meta.url);

function loadDiscovered(): DiscoveredBoard[] {
  if (!existsSync(DISCOVERED_PATH)) return [];
  return JSON.parse(readFileSync(DISCOVERED_PATH, "utf8")) as DiscoveredBoard[];
}

/** Boards found by src/discover.ts (npm run discover), including ones turned off by hand. */
export const DISCOVERED: DiscoveredBoard[] = loadDiscovered();

const watchlistSources = WATCHLIST.filter((e) => e.type !== "manual" && e.enabled !== false).map(build);
const watchlistNames = new Set(WATCHLIST.map((e) => e.name));
// A board promoted to watchlist.yaml but left in discovered.json would otherwise run twice under one name.
const discoveredSources = DISCOVERED.filter((b) => b.enabled && !watchlistNames.has(b.name)).map((b) => {
  const source = build({ name: b.name, type: b.type, board: b.board, category: "startup" });
  return { ...source, discovered: true };
});

/** Entries the watcher scans: enabled watchlist entries that are not manual, then enabled discovered boards. */
export const SOURCES: Source[] = [...watchlistSources, ...discoveredSources];
