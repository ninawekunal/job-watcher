/**
 * Review guide
 * Read first: manualChecks, writeStatus.
 * Decisions:
 * - A working source that lists nothing shows "no open jobs". Only a `may_be_empty` source can get there; others count as failing.
 * Proven by: not tested; checked by writing STATUS.md from the real state.
 */
import { writeFile } from "node:fs/promises";
import { careersUrl, type WatchEntry } from "./sources/index.js";
import type { HealthState } from "./state.js";

/** A company to check on its careers site by hand, and why. */
export interface ManualCheck {
  name: string;
  reason: string;
  url?: string;
}

/** Manual entries, paused entries, and sources whose last run failed. */
export function manualChecks(watchlist: WatchEntry[], health: HealthState): ManualCheck[] {
  const checks: ManualCheck[] = [];
  for (const e of watchlist) {
    const h = health[e.name];
    const url = careersUrl(e);
    const reason =
      e.type === "manual"
        ? (e.note ?? "Not scanned")
        : e.enabled === false
          ? `Paused${e.note ? `: ${e.note}` : ""}`
          : h && h.failStreak > 0
            ? `Failing ${h.failStreak} run${h.failStreak === 1 ? "" : "s"} in a row: ${h.lastError ?? "unknown error"}`
            : undefined;
    if (reason) checks.push({ name: e.name, reason, ...(url ? { url } : {}) });
  }
  return checks;
}

function day(iso: string | undefined): string {
  return iso ? iso.slice(0, 16).replace("T", " ") + " UTC" : "never";
}

/** STATUS.md: one row per watchlist entry, regenerated after every run that saves state. */
export async function writeStatus(watchlist: WatchEntry[], health: HealthState, now: string): Promise<void> {
  const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const rows = watchlist.map((e) => {
    const h = health[e.name];
    const status =
      e.type === "manual"
        ? "manual"
        : e.enabled === false
          ? "paused"
          : !h
            ? "not run yet"
            : h.failStreak > 0
              ? `failing (${h.failStreak})`
              : h.listed === 0
                ? "ok, no open jobs"
                : "ok";
    const url = careersUrl(e);
    return `| ${url ? `[${cell(e.name)}](${url})` : cell(e.name)} | ${e.type}${e.key ? `:${e.key}` : ""} | ${status} | ${h?.listed ?? ""} | ${day(h?.lastOkAt)} | ${cell(h?.failStreak ? (h.lastError ?? "") : "")} | ${cell(e.note ?? "")} |`;
  });
  const counts = (s: string) => rows.filter((r) => r.includes(`| ${s}`)).length;
  const md = [
    "# Watch list status",
    "",
    `Generated ${day(now)} from \`watchlist.yaml\` and \`state/health.json\`. Edit \`watchlist.yaml\` to change the list.`,
    "",
    `${watchlist.length} entries: ${counts("ok")} ok, ${rows.filter((r) => r.includes("| failing")).length} failing, ${counts("paused")} paused, ${counts("manual")} manual.`,
    "",
    "| Company | Type | Status | Listed | Last success | Last error | Note |",
    "|---|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
  await writeFile(new URL("../STATUS.md", import.meta.url), md);
}
