#!/usr/bin/env bash
# Review guide
# Read first: the "pull" and "push" branches of the case statement.
# Decisions:
# - The private files (profile, rubric, evidence, preferences, watchlist) and the run state live in a private S3 bucket,
#   not in git, because this repo is public. The scanner still reads and writes plain local files; this script copies them
#   in before a scan and copies the state back out after it.
# - "pull" fails if any required file is missing or empty. Most state loaders treat a missing file as a first run, which would
#   rescore every role and re-send digests, so a broken download must stop the run.
# - "push" refuses to run unless a pull succeeded in this checkout (the .s3-pulled marker). Without that guard a failed
#   download followed by an upload would overwrite good state with empty state. The bucket also keeps old versions for 30 days.
# - "push" also uploads runs/*.json, one result file per run, which the board reads from the bucket.
# - "push" uploads state and run results only. The config files are edited by hand and uploaded by hand (see README).
# Proven by: not tested by a test file; checked by a pull into an empty folder and a push round trip (see the PR body).
#
# Usage: STATE_BUCKET=<bucket> [AWS_REGION=us-east-2] scripts/s3-state.sh pull|push
set -euo pipefail

BUCKET="${STATE_BUCKET:?Set STATE_BUCKET to the private bucket name}"
REGION="${AWS_REGION:-us-east-2}"
MARKER=".s3-pulled"
cd "$(dirname "$0")/.."

REQUIRED_FILES=(
  profile.md
  watchlist.yaml
  scoring/rubric.json
  scoring/evidence.md
  scoring/preferences.json
  state/seen.json
  state/fetch-failures.json
  state/pending.json
  state/daily.json
  state/health.json
  state/discovered.json
  state/pipeline.json
  state/postings.json
  state/runs.json
)

case "${1:-}" in
  pull)
    rm -f "$MARKER"
    aws s3 cp "s3://$BUCKET/config/profile.md" profile.md --region "$REGION" --only-show-errors
    aws s3 cp "s3://$BUCKET/config/watchlist.yaml" watchlist.yaml --region "$REGION" --only-show-errors
    # --exact-timestamps: without it, sync skips a file that changed but kept its size.
    aws s3 sync "s3://$BUCKET/config/scoring" scoring --region "$REGION" --only-show-errors --exact-timestamps
    aws s3 sync "s3://$BUCKET/state" state --region "$REGION" --only-show-errors --exact-timestamps --exclude "STATUS.md"
    for file in "${REQUIRED_FILES[@]}"; do
      if [ ! -s "$file" ]; then
        echo "Missing or empty after download: $file" >&2
        exit 1
      fi
    done
    touch "$MARKER"
    echo "Pulled ${#REQUIRED_FILES[@]} required files from the state bucket."
    ;;
  push)
    if [ ! -f "$MARKER" ]; then
      echo "Refusing to push: no successful pull in this checkout, so local state may be empty." >&2
      exit 1
    fi
    aws s3 sync state "s3://$BUCKET/state" --region "$REGION" --only-show-errors
    if [ -f STATUS.md ]; then
      aws s3 cp STATUS.md "s3://$BUCKET/state/STATUS.md" --region "$REGION" --only-show-errors
    fi
    # One result file per run, written by src/runs.ts. They are only ever added, never downloaded back.
    if [ -d runs ]; then
      aws s3 sync runs "s3://$BUCKET/runs" --region "$REGION" --only-show-errors
    fi
    echo "Pushed state to the state bucket."
    ;;
  *)
    echo "Usage: STATE_BUCKET=<bucket> scripts/s3-state.sh pull|push" >&2
    exit 2
    ;;
esac
