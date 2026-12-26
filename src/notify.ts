import nodemailer from "nodemailer";
import type { DailyState } from "./state.js";
import type { ManualCheck } from "./status.js";
import type { ScoredJob } from "./types.js";
import type { PendingMatch } from "./pending.js";

/** Keeps one company from flooding the digest. The Actions run summary still lists every match. */
const TOP_PER_COMPANY = 3;
/** At most this many roles in one email, across both sections. */
const TOP_IN_EMAIL = 10;

export interface FailingSource {
  company: string;
  error?: string;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env var ${name}`);
  return value;
}

/** "Posted 5h ago" with a green "New" tag inside the first day, since early applications are the ones a human reads. */
function postedLabel(job: PendingMatch): string {
  const posted = job.postedAt ? Date.parse(job.postedAt) : NaN;
  if (Number.isNaN(posted)) return "";
  const hours = Math.max(0, Math.round((Date.now() - posted) / 3_600_000));
  const age = hours < 24 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
  const tag = hours < 24 ? `<span style="background:#0a7d4f;color:#fff;border-radius:3px;padding:1px 5px;font-size:11px;font-weight:700;margin-right:6px">NEW</span>` : "";
  return `<div style="color:#666;margin-top:2px;font-size:12px">${tag}Posted ${age}</div>`;
}

/** Fit per base-resume lane, best first, with the base resume to start from for the best lane. */
function laneLine(job: PendingMatch): string {
  if (!job.lanes?.length) return "";
  const lanes = [...job.lanes].sort((a, b) => b.score - a.score);
  const best = lanes[0]!;
  const chip = (l: (typeof lanes)[number]) =>
    `<span style="white-space:nowrap;margin-right:10px;color:${l.score >= 8 ? "#0a7d4f" : l.score >= 6 ? "#8a6d00" : "#888"}">${escapeHtml(l.label)} <b>${l.score}</b></span>`;
  return `<div style="margin-top:4px;font-size:13px"><span style="font-weight:600;color:#444">Lane fit:</span> ${lanes.map(chip).join("")}</div>
          <div style="color:#444;margin-top:2px;font-size:13px"><span style="font-weight:600">Base resume:</span> ${escapeHtml(best.resume)}</div>`;
}

/** Best score first; among equal scores, the newest posting first. */
function byScoreThenNewest(a: PendingMatch, b: PendingMatch): number {
  return b.score - a.score || (Date.parse(b.postedAt ?? "") || 0) - (Date.parse(a.postedAt ?? "") || 0);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function renderDigest(
  matches: PendingMatch[],
  belowThreshold: number,
  failing: FailingSource[],
  /** The catch-up script lists every match, since it has no Actions run summary to point to. */
  cap: number = TOP_IN_EMAIL,
  /** "Backlog sweep: " when every match came from the weekly backlog sweep. */
  subjectPrefix = "",
  /** The daily summary, when it rides inside this digest. */
  extraHtml = "",
  /** At most this many roles per company. */
  perCompanyCap: number = TOP_PER_COMPANY,
): { subject: string; html: string } {
  const sorted = [...matches].sort(byScoreThenNewest);
  const top = sorted[0];
  const subject = top
    ? `${subjectPrefix}${sorted.length} new job match${sorted.length === 1 ? "" : "es"} - ${top.company}: ${top.title}`
    : `Job watcher: ${failing.length} source${failing.length === 1 ? "" : "s"} failing`;

  const row = (j: PendingMatch) => `
      <tr>
        <td style="padding:10px 12px;border-bottom:1px solid #eee;vertical-align:top;font-weight:600;color:${j.score >= 8 ? "#0a7d4f" : "#8a6d00"}">${j.score}/10</td>
        <td style="padding:10px 12px;border-bottom:1px solid #eee;vertical-align:top">
          <a href="${escapeHtml(j.url)}" style="font-weight:600;color:#1a56db;text-decoration:none">${escapeHtml(j.title)}</a>
          <div style="color:#333;margin-top:2px">${escapeHtml(j.locations.slice(0, 3).join("; "))}</div>
          ${postedLabel(j)}
          ${j.fromBacklog ? `<div style="color:#8a6d00;margin-top:2px;font-size:12px;font-weight:600">Backlog: older than 2 days, still open</div>` : ""}
          <div style="color:#666;margin-top:4px;font-size:13px">${escapeHtml(j.reason)}</div>
          ${laneLine(j)}
          <div style="color:#444;margin-top:2px;font-size:13px"><span style="font-weight:600">Resume focus:</span> ${escapeHtml(j.emphasis)}</div>
          ${
            j.referral
              ? `<div style="margin-top:6px;padding:8px 10px;background:#eef6f1;border-radius:4px;color:#333;font-size:13px;line-height:1.4"><span style="font-weight:600;color:#0a7d4f">Referral:</span> ${escapeHtml(j.referral)}</div>`
              : ""
          }
        </td>
      </tr>`;

  // One section per category (big tech, startups) over the TOP_IN_EMAIL best roles. Inside a section, one block per
  // company, ordered by its best match, at most TOP_PER_COMPANY roles each.
  // Referral postings sit in their own section and do not count toward the TOP_IN_EMAIL cap.
  const referrals = sorted.filter((j) => j.referral);
  const cold = sorted.filter((j) => !j.referral);
  const shown = cold.slice(0, cap);
  const section = (label: string, jobs: PendingMatch[]): string => {
    if (!jobs.length) return "";
    const byCompany = new Map<string, PendingMatch[]>();
    for (const j of jobs) byCompany.set(j.company, [...(byCompany.get(j.company) ?? []), j]);
    const blocks = [...byCompany.entries()]
      .map(([company, list]) => {
        const hidden = list.length - perCompanyCap;
        return `
      <tr><td colspan="2" style="padding:14px 12px 6px;font-size:15px;font-weight:700;color:#111;border-bottom:1px solid #111">${escapeHtml(company)}</td></tr>
      ${list.slice(0, perCompanyCap).map(row).join("")}
      ${hidden > 0 ? `<tr><td></td><td style="padding:6px 12px;color:#888;font-size:12px">+${hidden} more ${escapeHtml(company)} match${hidden === 1 ? "" : "es"}</td></tr>` : ""}`;
      })
      .join("");
    return `
      <tr><td colspan="2" style="padding:22px 12px 4px;font-size:18px;font-weight:800;color:#111">${label}</td></tr>
      ${blocks}`;
  };
  const overflow = cold.length - shown.length;
  const rows =
    section("Big tech", shown.filter((j) => j.category !== "startup")) +
    section("Startups", shown.filter((j) => j.category === "startup")) +
    section("Referral", referrals) +
    (overflow > 0
      ? `<tr><td></td><td style="padding:10px 12px;color:#888;font-size:12px">+${overflow} more match${overflow === 1 ? "" : "es"} on the To Apply board</td></tr>`
      : "");

  const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;max-width:720px">
    <table style="border-collapse:collapse;width:100%">${rows}</table>
    ${
      failing.length
        ? `<p style="color:#b42318;font-size:12px;margin-top:16px">Sources failing this run: ${failing
            .map((f) => `${escapeHtml(f.company)}${f.error ? ` (${escapeHtml(f.error.slice(0, 120))})` : " (0 listings)"}`)
            .join(", ")}</p>`
        : ""
    }
    ${extraHtml}
    ${belowThreshold > 0 ? `<p style="color:#888;font-size:12px;margin-top:16px">${belowThreshold} other new posting${belowThreshold === 1 ? "" : "s"} scored below the threshold and were skipped.</p>` : ""}
  </div>`;
  return { subject, html };
}

async function sendMail(subject: string, html: string): Promise<void> {
  const user = requireEnv("GMAIL_USER");
  const transport = nodemailer.createTransport({
    service: "gmail",
    auth: { user, pass: requireEnv("GMAIL_APP_PASSWORD") },
  });
  await transport.sendMail({ from: `Job Watcher <${user}>`, to: process.env.NOTIFY_TO ?? user, subject, html });
}

export async function sendDigest(
  matches: PendingMatch[],
  belowThreshold: number,
  failing: FailingSource[],
  subjectPrefix = "",
  extraHtml = "",
): Promise<void> {
  const { subject, html } = renderDigest(matches, belowThreshold, failing, TOP_IN_EMAIL, subjectPrefix, extraHtml);
  await sendMail(subject, html);
}

/** The once-a-day email for companies with `morning_email`. It lists every match, since these roles appear in no other email. */
export async function sendMorningEmail(matches: PendingMatch[]): Promise<void> {
  const { subject, html } = renderDigest(matches, 0, [], Infinity, "Morning list: ", "", Infinity);
  await sendMail(subject, html);
}

/** Companies the watcher cannot scan right now, with links, so they still get a look once a day. */
function manualSection(checks: ManualCheck[]): string {
  if (!checks.length) return "";
  const items = checks
    .map(
      (c) => `<li style="margin-bottom:6px">${
        c.url
          ? `<a href="${escapeHtml(c.url)}" style="color:#1a56db;text-decoration:none;font-weight:600">${escapeHtml(c.name)}</a>`
          : `<span style="font-weight:600">${escapeHtml(c.name)}</span>`
      } <span style="color:#666;font-size:13px">${escapeHtml(c.reason.slice(0, 140))}</span></li>`,
    )
    .join("");
  return `<p style="font-weight:600;margin:16px 0 4px">Check by hand</p><ul style="padding-left:18px;margin-top:0">${items}</ul>`;
}

export function renderDailySummary(daily: DailyState, checks: ManualCheck[] = []): { subject: string; html: string } {
  const top = [...daily.nearMisses].sort((a, b) => b.score - a.score).slice(0, 3);
  const subject =
    daily.matches > 0
      ? `Job watcher daily: ${daily.matches} match${daily.matches === 1 ? "" : "es"} from ${daily.scored} new postings`
      : `Job watcher daily: no matches from ${daily.scored} new postings`;
  const items = top
    .map(
      (j) => `<li style="margin-bottom:8px"><span style="font-weight:600;color:#8a6d00">${j.score}/10</span>
        <a href="${escapeHtml(j.url)}" style="color:#1a56db;text-decoration:none;font-weight:600">${escapeHtml(j.company)}: ${escapeHtml(j.title)}</a>
        <div style="color:#666;font-size:13px">${escapeHtml(j.reason)}</div></li>`,
    )
    .join("");
  const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;max-width:720px">
    <p>${daily.runs} run${daily.runs === 1 ? "" : "s"} since ${escapeHtml(new Date(daily.since).toUTCString())}: ${daily.scored} new postings scored, ${daily.matches} at 7 or higher.</p>
    ${top.length ? `<p style="font-weight:600;margin-bottom:4px">Closest near-misses</p><ul style="padding-left:18px;margin-top:0">${items}</ul>` : "<p>No postings scored below the threshold either.</p>"}
    ${manualSection(checks)}
  </div>`;
  return { subject, html };
}

export async function sendDailySummary(daily: DailyState, checks: ManualCheck[]): Promise<void> {
  const { subject, html } = renderDailySummary(daily, checks);
  await sendMail(subject, html);
}
