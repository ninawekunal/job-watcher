# job-watcher

Scans big-tech and startup career sites every 3 hours, scores each new role against a private candidate profile, and emails the ones that fit.

The code is public. The candidate profile, scoring rubric, watchlist and run state are private and live in an S3 bucket.

A manual run with `as_schedule=true` (`gh workflow run watch.yml -f as_schedule=true`) behaves like a scheduled run.
GitHub can start the cron late, so this is the way to run a scan on time by hand.

## Architecture

### High-level design

![High-level design: a GitHub schedule starts a workflow job, which logs in to AWS with OIDC, pulls private files from an S3 bucket, runs the scanner against career sites, the scoring model and email, uploads state and a run file back to S3, and tells a dashboard](docs/diagrams/architecture.svg)

The repo holds code only.
Everything private (the candidate profile, the watchlist, the scoring rules and the run state) lives in one private S3 bucket.

| Part | What it does | Where |
|---|---|---|
| GitHub schedule | Starts a run every 3 hours at minute 17 (UTC). A manual run starts the same job. | `.github/workflows/watch.yml` |
| Workflow job | Runs the steps in order. Only one run at a time, so two runs never write state at once. | `.github/workflows/watch.yml` |
| AWS role (OIDC) | The job swaps a short-lived GitHub token for a short-lived AWS session. No AWS key is stored in GitHub. | `permissions: id-token: write` |
| `s3-state.sh` | `pull` downloads the private files and state before the scan. `push` uploads state and run files after it. | `scripts/s3-state.sh` |
| Scanner | Lists postings, filters them, scores the new ones, saves state and queues the email. | `src/main.ts` |
| Private S3 bucket | `config/` holds the profile, watchlist and scoring files. `state/` holds what was seen and each source's health. `runs/` holds one result file per run. | set by `STATE_BUCKET` |
| Dashboard | A separate app. It reads the run files that are newer than its saved cursor. | outside this repo |

Solid green arrows are the main write path.
Dashed arrows are the optional dashboard hand-off and the AWS login.

### One scan run, step by step

![One scan run: trigger, log in to AWS, pull from S3, scan career sites, upload to S3, tell the dashboard, keep the schedule alive, with two failure paths](docs/diagrams/scan-run.svg)

1. **Trigger.** The cron fires every 3 hours, or someone starts a run by hand.
2. **Log in to AWS.** The job takes on a role through OIDC.
3. **Pull from S3.** The private files and the state are downloaded.
   If a required file is missing or empty, the run stops here: no scan and no upload.
   Missing state would look like a first run and re-score every open role, so stopping is the safe choice.
4. **Scan.** `npm start` lists, filters, scores and emails.
5. **Upload to S3.** State and `runs/<time>.json` are uploaded.
   This step runs even when the scan failed, because the scanner saves state before it throws.
   It is skipped on a dry run.
6. **Tell the dashboard.** One `POST` says a new run file is ready.
   It only runs when every earlier step passed, it is skipped when its two secrets are unset, and a failed call never fails the run.
7. **Keep the schedule alive.** The workflow re-enables itself, because GitHub turns off schedules in public repos after 60 days without activity.

The first scheduled run of each week (weeks start Monday 00:00 UTC) does two extra things: it looks for new company boards, and it scores older open roles that were never scored.

Each run file is named by the run's start time, so the names sort by time.
That lets a reader ask S3 for "everything after my cursor" and ingest each run exactly once.

The diagrams are generated with [Archify](https://github.com/tt-a1i/archify) and checked against the source at the commit they were drawn from.

## How it works

1. **Fetch.** Each source in `src/sources/` calls the JSON API behind a company's careers site with a few search terms (`SEARCH_TERMS` in `src/types.ts`).
   Uber sits behind Cloudflare, so it runs through headless Playwright once a day, on the first scan that starts 20 or more hours after its last browser scan, or on any manual run, instead of every run.
2. **Filter.** `src/filter.ts` keeps software, frontend, full-stack and product engineering titles at mid and senior level, located in the SF Bay Area, the Seattle area, or remote in the US.
3. **Freshness.** Only postings from the last `MAX_AGE_DAYS` (default 2) are scored, because applying within a day or two of posting is what gets a human to read the application.
   Older unseen postings are marked seen without scoring.
   The exception is a company's first run: for `BOOTSTRAP_WINDOW_DAYS` (2) after it, postings up to `BOOTSTRAP_MAX_AGE_DAYS` (default 60) old are scored, so roles already listed when you add a company are not lost.
   Still capped at `MAX_SCORED_PER_RUN` per run; leftovers are scored on the next runs inside the window.
4. **Restricted roles (optional).** When `skip_restricted_status` is on in `scoring/preferences.json`, postings whose title or description asks for a security clearance, US citizenship (including Microsoft's citizenship verification and Public Trust screenings), a green card or "US person" status (ITAR), or that say they will not sponsor a visa, are skipped before scoring and counted in the run summary. Microsoft's standard Cloud Background Check is not a clearance and passes.
5. **Score.** `src/score.ts` scores each posting on the rubric in `scoring/rubric.json`.
   Jev rates six weighted dimensions (stack 35, domain 20, seniority 15, location 15, comp 10, stage 5) against the candidate profile, `profile.md` and `scoring/evidence.md`; code adds them up to 0-100.
   Hard caps then apply in code: a likely unmet hard requirement (the rubric's `blocker_question`) caps it at 40, a required-qualifications section asking for 6+ years caps it at 50 (preferred years do not count), a green-card labor certification ad at 30, and a posting with no description at 60.
   The digest shows the total on a 0-10 scale, so `MIN_SCORE` 7 is the rubric's "Yes" (70).
   `npx tsx scripts/rescore.ts` rescores a fixed set of known good and bad postings, to check any scoring change.
6. **Notify.** Postings scoring at least `MIN_SCORE` (default 7) go out in a Gmail digest as soon as the scan finishes (see `src/email-plan.ts`), with the daily summary inside one of them. A scan with no matches sends nothing, unless the daily summary is due or scoring is down. A digest holds the 10 best, grouped by company, each with its posting age, a 0-10 fit per base-resume lane (Frontend / Full Stack, Backend Infra + API, Product Eng / FDE, AI Agents; defined under `lanes` in `scoring/rubric.json`), and the v3 base resume to start from. Lane fit is shown only; the main score still decides what gets emailed.
   The Actions run summary holds counts only, because the repo is public: scores, reasons and resume advice go to the email digest.
   If a source was down for more than a day, its next good scan also scores the roles posted since its last good one.
   If a source fails or lists zero jobs, the digest includes a warning, and there is a standalone warning email at most once a day.
   If every scoring call fails (for example, the TypeSafe key is missing or out of quota), the run emails an alert and fails.
   Once a day (the first scheduled run 20+ hours after the last one) a short summary email goes out with runs, postings scored, matches and the top 3 near-misses, so quiet days are visible.
7. **Remember.** `state/seen.json` records processed postings, `state/daily.json` carries the day's totals, and `state/health.json` tracks each source's failures.
   None of this is in git: `scripts/s3-state.sh pull` downloads the private files and the state from a private S3 bucket before a scan, and `push` uploads the state after it.

## Watch list

`watchlist.yaml` lists every company and how to fetch it: Greenhouse, Ashby, Lever or Phenom boards, Workday, Oracle Recruiting Cloud, Jibe (iCIMS), custom code (`builtin`), or `manual` for companies with no usable API.
The comments at the top of the file show the fields and how to find a board slug.
Set `enabled: false` to pause an entry.
Set `may_be_empty: true` for a company whose board can really have no jobs; any other company listing zero jobs counts as a failed scan.
Set `referral: "<note>"` for a company where someone refers you: its matches (score 5 and up, `REFERRAL_MIN_SCORE`) go to a separate Referral section of the digest with that note, and do not count toward the 5-match cap.
Meta and Uber load through a headless browser on the daily run.
Ashby boards with the public posting API turned off (Whatnot) are read through the jobs page's GraphQL endpoint instead; those postings carry no date. Qualcomm uses the same rate-limited Eightfold PCSX API as Microsoft.

`STATUS.md` is rewritten after every scheduled run from `state/health.json`: each company's status (ok, failing, paused, manual), jobs listed, last success and last error.
Manual, paused and failing companies are listed with careers links under "Check by hand" in the daily summary email.

## Discovered boards

Greenhouse, Ashby and Lever have no search across companies, so `npm run discover` (`src/discover.ts`) finds new company boards on its own.
It takes the company slugs from the Himalayas search, which already drops agencies and roles closed to the US.
It tries each slug, as-is and without dashes, on Greenhouse, then Ashby, then Lever, and keeps the first board that lists at least one job.
A Greenhouse board must also carry the same company name, which rejects slug collisions.
New boards go to `state/discovered.json`, never to `watchlist.yaml`, and names or boards already in either file are skipped.
The workflow runs discovery on the first scheduled run of each week, and the file is uploaded with the rest of the state.
Every run then fetches all enabled discovered boards with the same board code, as startups, after the watch list, so they share the `MAX_SCORED_PER_RUN` cap and the curated companies are scored first.
Every discovered company also posts on Himalayas, so the runner drops an aggregator copy (Himalayas, Y Combinator, HN) of any posting the company's own board lists with the same title, ignoring case and punctuation, and marks it seen. The role is scored once, from the board, which links straight to the application.
A discovered board that fails or lists zero jobs raises no warning and is not tracked in `STATUS.md`.
To drop a wrong or unwanted board, set `"enabled": false` on it in `state/discovered.json`; later discovery runs leave it alone.
To promote one, add it to `watchlist.yaml` under the same name; the watch list entry then wins.

## Setup

The candidate profile, rubric, watchlist and run state are private and live in an S3 bucket, laid out as `config/profile.md`, `config/watchlist.yaml`, `config/scoring/*` and `state/*.json`.
The repo ships example files that show each private file's shape: `profile.example.md`, `watchlist.example.yaml`, `scoring/rubric.example.json` and `scoring/preferences.example.json`.
To work locally, run `STATE_BUCKET=<bucket> scripts/s3-state.sh pull`. After editing a config file, upload it by hand with `aws s3 cp`.
Local tools only pull. Never run `push` from a laptop: an old local copy would overwrite the newer state the scheduled scans wrote.

Add these under Settings → Secrets and variables → Actions:

- Variable `STATE_BUCKET`: the private bucket's name.
- Variable `AWS_REGION`: the bucket's region.
- Secret `AWS_ROLE_ARN`: an IAM role that trusts GitHub's OIDC provider for this repo's default branch and may list, read and write the bucket.
- Secrets `BOARD_INGEST_URL` and `BOARD_INGEST_SECRET` (optional): an endpoint to call after each upload, and the bearer secret it expects. Used to tell a dashboard that a new run file is ready.

- `TYPESAFE_API_KEY`: from the TypeSafe dashboard.
- `GMAIL_USER`: your Gmail address, for example `you@gmail.com`. The digest is sent from it.
- `GMAIL_APP_PASSWORD`: a 16-character app password from https://myaccount.google.com/apppasswords. It requires 2-Step Verification to be on. Paste it without spaces.
- `NOTIFY_TO` (optional): where to send the digest. Defaults to `GMAIL_USER`.

## Commands

```bash
npm run list        # fetch + filter only, prints candidates (no API key needed)
npm run discover    # find new Greenhouse, Ashby and Lever boards into state/discovered.json
npm run dry-run     # also scores, but sends no email and writes no state
npm start           # full run
ONLY=stripe,xai npm run list   # limit to some sources
```

In GitHub Actions, "Run workflow" accepts the same `only` and `dry_run` options, plus `max_age_days` to backfill older postings of a company that was already running.

## Tuning

- Edit `watchlist.yaml` to add, pause or remove companies.
- Edit `profile.md` to change what counts as a good fit.
- `scoring/evidence.md` is generated outside this repo from career story docs.
- Edit `scoring/preferences.json` (shape in `scoring/preferences.example.json`) for candidate-specific rules: companies to drop, per-company title rules and match bars, `morning_email: true` for a company whose matches should come in one email of their own each morning, and whether to skip restricted-status roles.
- Edit the regexes in `src/filter.ts` to change titles, levels or locations.
- Set the `MIN_SCORE`, `MAX_AGE_DAYS` and `MAX_SCORED_PER_RUN` environment variables in the workflow.
