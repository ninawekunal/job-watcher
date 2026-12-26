/**
 * Review guide
 * Read first: titleMatches, isCandidate.
 * Decisions:
 * - EXTRA_ROLE adds five engineer lanes ROLE missed (F16): forward deployed, backend, AI, founding, and "Engineer, Frontend". It is a
 *   second keep pattern, so every old and new title still passes through OFF_DOMAIN, WRONG_LEVEL and the contract checks.
 *   NON_ENGINEERING (sales, solutions, support) is checked only on EXTRA_ROLE titles, so existing matches are unchanged.
 * - Candidate-specific rules live in scoring/preferences.json, a private file that is not in this repo: companies to drop whole,
 *   per-company title patterns to drop, and whether to skip restricted-status roles. scoring/preferences.example.json shows the shape.
 * - Preferences are loaded on first use, not at import, so tests pass their own and need no private file.
 * - Contract and temporary titles are dropped for every company (2026-12-04): the watcher is for full-time roles only.
 * - Hourly-pay titles ("$130/hr") are dropped too (2026-12-05): gig listings often carry no "contract" word in the title.
 * - Real misses found in 1,786 rejected engineer titles (2026-12-16): "Senior Software Engineer I" (the old `engineer i` rule dropped Senior), a
 *   product named Manager, ML in a backend or platform title, and "Infrastructure Engineer". Staff titles stay dropped.
 * - When preferences turn on skip_restricted_status, a JD that says it will not sponsor (NO_SPONSORSHIP) is skipped like a
 *   clearance requirement (2026-12-07).
 *   "Will not pursue visa sponsorship" counts too (2026-12-22): a posting worded that way was scored and emailed.
 * - pageIsStale lets newest-first sources stop paging once a whole page is older than the scoring window plus 2 days (2026-12-17): Actions minutes ran out
 *   because Capital One, Microsoft and Qualcomm paged hundreds of old roles. A backlog sweep (BACKLOG=1) still pages everything.
 * Proven by: src/tests/filter.test.ts (run with `npx tsx --test src/tests/filter.test.ts`). companyRule and drop_titles are not tested;
 *   they were checked by hand against the old hardcoded Amazon rule.
 */
import { readFileSync } from "node:fs";
import type { Job } from "./types.js";

/** One company's own rules, keyed in preferences by the company's lower-case name. */
export interface CompanyRule {
  /** Matches (score out of 10) below this never reach the digest. Used by main.ts. */
  min_score?: number;
  /** A regex source, tested without case against the title. A match drops the posting. */
  drop_titles?: string;
  /** True sends this company's matches in one email of its own each morning, and keeps it out of every other email. Used by main.ts. */
  morning_email?: boolean;
}

/** The candidate's own filter choices, from the private scoring/preferences.json. */
export interface Preferences {
  /** True skips postings that need a clearance, citizenship, permanent residence, or that will not sponsor a visa. */
  skip_restricted_status: boolean;
  /** Lower-case company names whose listings are dropped whole. */
  blocked_companies: string[];
  company_rules: Record<string, CompanyRule>;
}

let preferences: Preferences | undefined;

/** Reads scoring/preferences.json once. Throws when the file is missing, so a scan never runs on guessed rules. */
export function loadPreferences(): Preferences {
  preferences ??= JSON.parse(readFileSync(new URL("../scoring/preferences.json", import.meta.url), "utf8")) as Preferences;
  return preferences;
}

/** The rule for a company: its exact lower-case name, or that name as the first word ("amazon" also covers "Amazon Web Services"). */
export function companyRule(company: string, prefs: Preferences = loadPreferences()): CompanyRule | undefined {
  const name = company.trim().toLowerCase();
  for (const [ruleName, rule] of Object.entries(prefs.company_rules)) {
    if (name === ruleName || name.startsWith(`${ruleName} `)) return rule;
  }
  return undefined;
}


/** True when every posting on a newest-first page is 2 days older than the scoring window (MAX_AGE_DAYS), so later pages hold nothing worth scoring. */
export function pageIsStale(page: Pick<Job, "postedAt">[]): boolean {
  // The weekly backlog sweep wants old open roles, so it never stops early.
  if (process.env.BACKLOG === "1") return false;
  if (page.length === 0) return false;
  // Two spare days, so a run that starts late or a raised max_age_days input does not lose roles.
  const staleDays = Number(process.env.MAX_AGE_DAYS || 2) + 2;
  const cutoff = Date.now() - staleDays * 24 * 60 * 60 * 1000;
  // A posting with no date could be new, so one undated posting keeps paging going.
  return page.every((job) => job.postedAt !== undefined && Date.parse(job.postedAt) < cutoff);
}

/** Role must look like software / frontend / full-stack / product engineering. */
const ROLE =
  /\b(software|front[\s-]?end|full[\s-]?stack|product|web|ui|ux|application|platform)\b.*\b(engineer|developer|engineering)\b|\bSWE\b|\bSDE\b/i;

/** Customer-facing titles the new EXTRA_ROLE patterns must not let in ("AI Sales Engineer", "Founding Solutions Engineer"). */
const NON_ENGINEERING = /\b(sales|solutions?|support|customer success|pre-?sales|account|marketing|recruit\w*)\b/i;

/**
 * Engineer lanes that ROLE misses (F16): forward deployed, backend, AI and founding engineers, and the
 * reversed "Engineer, Frontend" form. Each pattern still needs the word engineer, and OFF_DOMAIN and WRONG_LEVEL still apply.
 */
const EXTRA_ROLE =
  /\b(forward[\s-]deployed|back[\s-]?end|ai|founding|infrastructure)\b.*\bengineer\b|\bengineer,?\s+(front[\s-]?end|back[\s-]?end|full[\s-]?stack)\b/i;

/** Clearly off-profile domains. The LLM scorer handles the subtler calls. */
const OFF_DOMAIN =
  /\b(firmware|embedded|asic|fpga|silicon|hardware|analog|rf|verification|validation|kernel|driver|compiler|gpu|cuda|robotics|mechanical|electrical|network engineer|site reliability|sre|security engineer|data engineer|recsys|networking|research (scientist|engineer)|test engineer|sdet|qa|ios|android|mobile|salesforce developer|sap)\b/i;

/**
 * ML in the title is off-domain, unless the title is also a backend, full-stack or platform role ("Backend (ML Feature Platform)",
 * "Machine Learning Platform"). Those are software roles that serve ML; the scorer judges the stack fit.
 */
const ML = /\b(machine learning|ml)\b/i;
const SOFTWARE_SIDE_OF_ML = /\b(back[\s-]?end|full[\s-]?stack|platform)\b/i;

/** Mid and senior only: drop intern, new grad, staff+, and management. */
const WRONG_LEVEL =
  /\b(intern|internship|new grad|university|graduate|early career|entry[\s-]level|apprentice|junior|staff|principal|distinguished|fellow|architect|director|head of|vp|vice president|lead manager|technical leadership|leadership)\b|\bl3\b|\bsde\s*i\b|\bic[1-2]\b|\bic[6-9]\b/i;

/** "Engineering Manager" is management. "Frontend Engineer, Ads Campaign Manager" is an engineer on a product named Manager. */
const MANAGER = /\bmanager\b/i;
const ENGINEER_BEFORE_MANAGER = /\b(engineer|developer)\b.*\bmanager\b/i;

/** "Engineer I" is entry level, but "Senior Software Engineer I" and "Sr. Software Engineer I" are senior titles at some companies. */
const ENTRY_ENGINEER_I = /\b(engineer|developer)\s+i\b/i;
const SENIOR_WORD = /\b(senior|sr\.?)(?=\W|$)/i;

/** Contract, contractor, temporary: full-time roles only. Checked against the title only. */
const CONTRACT = /\b(contract|contractor|contract[\s-]to[\s-]hire|temporary|temp)\b/i;

/** Pay quoted by the hour in the title, e.g. "Upto $130/hr" or "$90 per hour": gig work, not a salaried role. */
const HOURLY_PAY = /\$\s?\d[\d,.]*\s*(\/|per\s+|an\s+)\s*(hr|hour)\b|\bhourly\b/i;

const BAY_AREA =
  /\b(san francisco|sf|bay area|mountain view|sunnyvale|san jose|santa clara|palo alto|menlo park|cupertino|redwood city|san mateo|foster city|burlingame|south san francisco|oakland|emeryville|berkeley|fremont|milpitas|los gatos|campbell|san bruno|brisbane|newark, ca|pleasanton|los altos)\b/i;

const SEATTLE_AREA = /\b(seattle|bellevue|redmond|kirkland|bothell|issaquah|renton|tacoma|everett)\b/i;

/** Remote roles open to US-based candidates. Remote roles tied to another country are excluded. */
const US_REMOTE = /\bremote\b/i;
const NON_US = /\b(netherlands|amsterdam|uk|united kingdom|london|germany|berlin|india|canada|mexico|brazil|ireland|spain|france|poland|singapore|japan|australia|emea|apac|latam|europe)\b/i;

/** A bare country, with no city, is how Airbnb and others label US-wide remote roles. */
const BARE_US = /^\s*(united states( of america)?|usa|us)\s*$/i;

function isUsRemote(loc: string): boolean {
  return BARE_US.test(loc) || (US_REMOTE.test(loc) && !NON_US.test(loc));
}

/** AI labs (Anthropic, OpenAI, xAI, Perplexity) title most IC roles "Member of Technical Staff"; "staff" here is not a level. */
const MTS = /\bmember of (the )?technical staff\b/gi;

export function titleMatches(title: string): boolean {
  const normalized = title.replace(MTS, "software engineer");
  const notContract = !CONTRACT.test(normalized) && !HOURLY_PAY.test(normalized);
  const managerRole = MANAGER.test(normalized) && !ENGINEER_BEFORE_MANAGER.test(normalized);
  const entryLevel = ENTRY_ENGINEER_I.test(normalized) && !SENIOR_WORD.test(normalized);
  const offDomainMl = ML.test(normalized) && !SOFTWARE_SIDE_OF_ML.test(normalized);
  if (managerRole || entryLevel || offDomainMl) return false;
  return (ROLE.test(normalized) || (EXTRA_ROLE.test(normalized) && !NON_ENGINEERING.test(normalized))) && !OFF_DOMAIN.test(normalized) && !WRONG_LEVEL.test(normalized) && notContract;
}

export function locationMatches(locations: string[]): boolean {
  // A bare "Remote" next to foreign offices (e.g. Atlassian's "Sydney; Remote - Remote") is remote in that country.
  const foreignOnly = locations.some((loc) => NON_US.test(loc)) && !locations.some((loc) => /united states|\busa?\b/i.test(loc));
  return locations.some(
    (loc) => BAY_AREA.test(loc) || SEATTLE_AREA.test(loc) || (!foreignOnly && isUsRemote(loc)),
  );
}

export function isCandidate(job: Job, prefs: Preferences = loadPreferences()): boolean {
  if (prefs.blocked_companies.includes(job.company.trim().toLowerCase())) return false;
  // A company's own title rule, for example a company whose "Senior" is a higher level than elsewhere.
  const dropTitles = companyRule(job.company, prefs)?.drop_titles;
  if (dropTitles && new RegExp(dropTitles, "i").test(job.title)) return false;
  return titleMatches(job.title) && locationMatches(job.locations);
}

/**
 * Restricted-status roles: security clearances, US citizenship, green card or "US person" (ITAR/EAR) requirements.
 * Only skipped when preferences turn on skip_restricted_status. Checked against the title and the description, so it runs again once a description has been fetched.
 * Microsoft's standard "Microsoft Cloud Background Check" is a background check, not a clearance, so it passes; its
 * Public Trust, citizenship-verification and government-clearance screenings do not.
 */
const RESTRICTED =
  /\b(security clearance|clearance (is )?required|active (secret|top secret|ts)\b|top secret|ts\/sci|sci eligib|polygraph|dod clearance|public trust (clearance|background check|investigation)|cleared (engineer|position|role)|citizenship verification|verification of (u\.?s\.?|united states) citizenship|citizenship.based legal requirements|(u\.?s\.?|united states) government security clearance|microsoft federal|(must|to) (be|hold) (a )?(u\.?s\.?|united states) citizen|be (a )?(u\.?s\.?|united states) citizens?\b|(u\.?s\.?|united states) citizenship (is )?required|requires? (u\.?s\.?|united states) citizenship|only (u\.?s\.?|united states) citizens|(u\.?s\.?|united states) citizens? only|green card holders?|lawful permanent residents? only|must be a (u\.?s\.?|united states) person|(u\.?s\.?|united states) persons? (as defined|under)|itar|export control(led)? (regulations|laws) .{0,80}(u\.?s\.?|united states) persons?)\b/i;

/**
 * "We will not sponsor" statements (2026-12-07): one posting said it will not sponsor and was still scored and emailed.
 * Each phrase says the employer will not sponsor, or wants someone who needs no sponsorship.
 * "Will sponsor", "sponsorship available" and "visa sponsorship is offered" do not match.
 */
const NO_SPONSORSHIP =
  /\b(will not|won'?t|cannot|can'?t|unable to|not able to|not willing to|does not|do not|doesn'?t|is not able to) (be able to |currently |at this time )?(sponsor|offer (visa )?sponsorship|provide (visa )?sponsorship|pursue (visa |work visa |employment visa |immigration )?sponsorship|offer any immigration|provide (any )?immigration)|\bno (visa |work visa |employment visa |immigration )?sponsorship (is |will be )?(available|offered|provided)|\bnot (offer|provide) (visa |immigration |employment visa )?(sponsorship|support)|\bwithout (the need for |requiring )?(current or future |now or in the future )?(visa |employer |immigration )?sponsorship|\b(not|never) require (current or future |now or in the future )?(visa |employer |immigration )?sponsorship/i;

export function requiresRestrictedStatus(job: Pick<Job, "title" | "description">, prefs: Preferences = loadPreferences()): string | undefined {
  if (!prefs.skip_restricted_status) return undefined;
  const text = `${job.title}\n${job.description ?? ""}`;
  return text.match(RESTRICTED)?.[0] ?? text.match(NO_SPONSORSHIP)?.[0];
}
