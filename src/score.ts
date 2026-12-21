/**
 * Review guide
 * Read first: scoreJob, jevRunUsage, isLaborCertificationAd.
 * Decisions:
 * - isLaborCertificationAd matches "years of experience" and "years of work experience in the job offered" (Meta's 2026-12 wording).
 * - One Jev systemOne call per posting answers every rubric dimension and lane at once, to keep spend to one call.
 * - jevRunUsage sums each call's input tokens for state/pipeline.json; TypeSafe bills input tokens only.
 * - A posting scored with no description logs a warning naming it (F1), so the roles hitting the title-only cap are visible.
 * - The rubric, the resume-emphasis choices and the hard-requirement question all come from scoring/rubric.json, a private file
 *   that is not in this repo, so no candidate facts sit in this code. It is read on first use, so tests need no private file.
 * Proven by: src/tests/score.test.ts (labor certification ads); the rest is not tested, `npx tsx scripts/rescore.ts` rescores known good and bad postings.
 */
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { choice, noul, score, TypeSafeClient, type ScoreCriteria } from "@typesafe-ai/sdk";
import type { Job, LaneFit, ScoredJob, Verdict } from "./types.js";

/**
 * Fit scoring with TypeSafe's Jev model, on the shared rubric in scoring/rubric.json. The job-apply skill's
 * jev_score.py reads the same file, so a posting gets the same score in the digest and in /job-apply.
 * Jev rates each weighted dimension (stack, domain, seniority, location, comp, stage); code turns those into a
 * 0-100 total, applies hard caps (missing hard requirement, too many required years, labor-certification ads,
 * no description), and reports it on the digest's 0-10 scale.
 */

interface Dimension {
  weight: number;
  instructions: string;
  criteria: string[];
}

interface Lane {
  label: string;
  /** The base resume to start from when this lane fits best. */
  resume: string;
  instructions: string;
  criteria: string[];
}

interface Rubric {
  profile: string;
  dimensions: Record<string, Dimension>;
  /** Fit per base-resume lane. Shown in the digest; does not change the main score. `_comment` is not a lane. */
  lanes: Record<string, Lane | string>;
  thresholds: { yes: number; maybe: number };
  candidate_years: number;
  /** Yes/no question for Jev: does the listing state a hard requirement the candidate cannot meet? */
  blocker_question: string;
  /** Question for Jev: which experience should lead the resume? */
  emphasis_question: string;
  /** The experiences Jev picks between. `option` goes to Jev, `lead` is the advice shown in the digest. `_comment` is not a choice. */
  emphasis: Record<string, { option: string; lead: string } | string>;
  caps: {
    hard_requirement_missing: number;
    required_years_over: { min_years: number; cap: number };
    labor_certification_ad: number;
    no_description: number;
  };
}

let rubric: Rubric | undefined;

/** Reads scoring/rubric.json once. Throws when the file is missing, so a scan never scores on a guessed rubric. */
export function getRubric(): Rubric {
  rubric ??= JSON.parse(readFileSync(new URL("../scoring/rubric.json", import.meta.url), "utf8")) as Rubric;
  return rubric;
}

// Created on first use so `npm run list` works without an API key.
let client: TypeSafeClient | undefined;

/** Short labels for the digest's reason line: the first words of each criterion ("Solid overlap", "Stretch"). */
function levelLabel(dim: Dimension, value: number): string {
  const text = dim.criteria[Math.max(0, Math.min(dim.criteria.length - 1, Math.round(value)))] ?? "";
  return text.split(":")[0]!.toLowerCase();
}

let detail: string | undefined;
async function getDetail(): Promise<string> {
  detail ??= await readFile(new URL("../profile.md", import.meta.url), "utf8");
  return detail;
}

// Bucketed career evidence, generated outside this repo (see README).
let evidence: string | undefined;
async function getEvidence(): Promise<string> {
  evidence ??= await readFile(new URL("../scoring/evidence.md", import.meta.url), "utf8");
  return evidence;
}

const WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
// A range ("3 to 8 years", "3-8 years") asks for its lower bound, so the second number is matched and ignored.
const YEARS_RE =
  /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s*\+?\s*(?:(?:-|\u2013|\u2014|to)\s*\d{1,2}\s*\+?\s*)?(?:or more\s+)?(?:years?|yrs?)\b/gi;
const REQUIRED_HEADING =
  /^((basic|minimum|required)(\s*\/\s*minimum)?\s+qualifications|requirements|what you.?ll need|what we.?re looking for|you have|you bring|who you are|you.?re our person if|about you|must haves?|qualifications?)\b/i;
const PREFERRED_HEADING = /^(preferred|nice to haves?|bonus points|pluses|it.?s a plus|desired|additional qualifications)\b/i;
// Other section headings end a preferred block, so a required list after them ("Impact & Scope", then "Qualification") counts.
const OTHER_HEADING =
  /^(about (the|this) (role|team|job)|the role|impact|what you.?ll do|responsibilities|key job responsibilities|a day in the life|additional details|benefits|compensation|pay|perks)\b/i;
// An inline preference inside a required list ("Ideally 8+ years ...", "8+ years is a plus").
const INLINE_PREFERENCE = /^(preferred|ideally|bonus|nice to have)\b|\b(is|are) (a )?(plus|preferred|nice to have)\b/i;

function yearsIn(text: string): number[] {
  return [...text.matchAll(YEARS_RE)]
    // "every two years thereafter" (a re-check cadence) is not an experience ask.
    .filter((m) => !/\bevery\s*$/i.test(text.slice(0, m.index)))
    .map((m) => Number(m[1]) || WORD_NUMBERS[(m[1] ?? "").toLowerCase()] || 0)
    .filter((n) => n >= 1 && n <= 15);
}

/**
 * The minimum years a posting asks for, read from its required qualifications (not "preferred").
 * Walks the description line by line: a short heading line switches between required and preferred blocks.
 * Outside a required block, only lines that mention experience count, so "founded 10 years ago" is ignored.
 * Returns undefined when the posting names no number.
 */
export function requiredYears(description: string | undefined): number | undefined {
  if (!description) return undefined;
  const lines = description.split(/\n+/).map((l) => l.trim().replace(/^[-*\u2022]\s*/, "")).filter(Boolean);
  let years: number[];
  if (lines.length < 4) {
    // Flattened text with no line breaks: take everything after the first required heading, up to "preferred".
    const start = description.search(new RegExp(REQUIRED_HEADING.source.replace(/^\^/, ""), "i"));
    let section = start >= 0 ? description.slice(start) : description;
    const stop = section.search(/preferred|nice to have|bonus points|it.?s a plus/i);
    if (stop > 0) section = section.slice(0, stop);
    years = yearsIn(section);
  } else {
    let block: "none" | "required" | "preferred" = "none";
    years = [];
    for (const line of lines) {
      const heading = line.length <= 60;
      if (heading && PREFERRED_HEADING.test(line)) { block = "preferred"; continue; }
      if (heading && REQUIRED_HEADING.test(line)) { block = "required"; continue; }
      if (heading && OTHER_HEADING.test(line)) { block = "none"; continue; }
      if (block === "preferred" || INLINE_PREFERENCE.test(line)) continue;
      if (block === "none" && !/experience|professional|industry/i.test(line)) continue;
      years.push(...yearsIn(line));
    }
  }
  return years.length ? Math.max(...years) : undefined;
}

/** Green-card labor certification ads (often Walmart): "Position: ... Job Location: <street address> ... Duties:". */
export function isLaborCertificationAd(description: string | undefined): boolean {
  if (!description) return false;
  return (
    /Position:\s.{3,120}Job Location:\s.{3,160}Duties:/s.test(description.slice(0, 800)) ||
    // SoFi-style PERM ads: "Special Skill Requirements: (1) ... Any suitable combination of education, training and/or experience is acceptable."
    /any suitable combination of education,? training,? (and\/or|or|and) experience is acceptable/i.test(description) ||
    // Meta-style PERM ads: "is accepting resumes for multiple ... positions in Bellevue, WA" and
    // "2 years of experience in the job offered or in a computer-related occupation".
    /accepting resumes for multiple .{3,120}? positions/is.test(description) ||
    /\byears? of (work )?experience in the job offered\b/i.test(description)
  );
}

function verdictFor(score10: number): Verdict {
  if (score10 >= 9) return "strong";
  if (score10 >= 7) return "good";
  if (score10 >= 5) return "stretch";
  return "skip";
}

/** Jev calls and input tokens spent by this process; main.ts adds them to state/pipeline.json. */
export const jevRunUsage = { requests: 0, inputTokens: 0 };

export async function scoreJob(job: Job): Promise<ScoredJob> {
  client ??= new TypeSafeClient();
  const listing = [
    `Company: ${job.company}`,
    `Title: ${job.title}`,
    `Locations: ${job.locations.join("; ") || "not stated"}`,
    "",
    job.description ?? "(no description available; judge from the title only)",
  ].join("\n");

  const RUBRIC = getRubric();
  const dims = Object.entries(RUBRIC.dimensions);
  // `_comment` entries are plain strings, so keeping only objects leaves the real lanes and emphasis choices.
  const LANES = Object.entries(RUBRIC.lanes).filter((e): e is [string, Lane] => typeof e[1] === "object");
  const emphasisChoices = Object.entries(RUBRIC.emphasis).filter((e): e is [string, { option: string; lead: string }] => typeof e[1] === "object");
  const emphasisOptions: Record<string, string> = {};
  const emphasisLeads: Record<string, string> = {};
  for (const [key, choiceText] of emphasisChoices) {
    emphasisOptions[key] = choiceText.option;
    emphasisLeads[key] = choiceText.lead;
  }
  const { answers, usage } = await client.systemOne({
    state: { kunal_profile: RUBRIC.profile, kunal_details: await getDetail(), kunal_evidence: await getEvidence(), job_listing: listing },
    questions: {
      ...Object.fromEntries(dims.map(([key, d]) => [key, score(d.instructions, d.criteria as unknown as ScoreCriteria)])),
      ...Object.fromEntries(LANES.map(([key, l]) => [`lane_${key}`, score(l.instructions, l.criteria as unknown as ScoreCriteria)])),
      blocker: noul(RUBRIC.blocker_question),
      emphasis: choice(RUBRIC.emphasis_question, emphasisOptions),
    },
  });

  // Summed per run and written to state/pipeline.json, so the pipeline page can show real Jev spend.
  jevRunUsage.requests += 1;
  jevRunUsage.inputTokens += usage.input_tokens;

  // Same math as jev_score.py: each dimension's level, normalized, times its weight.
  let total = 0;
  const parts: string[] = [];
  for (const [key, d] of dims) {
    const value = (answers as unknown as Record<string, { score: number }>)[key]!.score;
    total += (value / (d.criteria.length - 1)) * d.weight;
    if (["stack", "domain", "seniority", "location"].includes(key)) parts.push(`${key[0]!.toUpperCase()}${key.slice(1)}: ${levelLabel(d, value)}`);
  }

  // Hard caps, applied in code so a high stack or domain rating cannot carry a posting that is not worth applying to.
  const caps = RUBRIC.caps;
  const notes: string[] = [];
  const years = requiredYears(job.description);
  if (answers.blocker.noul >= 0.6) {
    total = Math.min(total, caps.hard_requirement_missing);
    notes.push("likely hard requirement you do not meet");
  }
  if (years !== undefined && years >= caps.required_years_over.min_years) {
    total = Math.min(total, caps.required_years_over.cap);
    notes.push(`asks for ${years}+ years`);
  }
  if (isLaborCertificationAd(job.description)) {
    total = Math.min(total, caps.labor_certification_ad);
    notes.push("green-card labor certification ad");
  }
  if (!job.description) {
    total = Math.min(total, caps.no_description);
    notes.push("no description, judged from the title");
    // main() no longer sends such roles here; this line shows which callers (catchup, rescore, LinkedIn) still do.
    console.warn(`No description, score capped at ${caps.no_description}: ${job.company} | ${job.title}`);
  }

  // Lane fit on the same 0-10 scale. Pure skills fit: the hard caps above only apply to the main score.
  const lanes: LaneFit[] = LANES.map(([key, l]) => ({
    key,
    label: l.label,
    resume: l.resume,
    score: Math.round(((answers as unknown as Record<string, { score: number }>)[`lane_${key}`]!.score / (l.criteria.length - 1)) * 10),
  }));

  const score10 = Math.round(total / 10);
  return {
    ...job,
    score: score10,
    verdict: verdictFor(score10),
    reason: [parts.join(" · "), ...notes].join(" · "),
    emphasis: emphasisLeads[answers.emphasis.choice] ?? "",
    lanes,
  };
}
