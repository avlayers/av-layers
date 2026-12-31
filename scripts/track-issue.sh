#!/usr/bin/env bash
set -euo pipefail
# track-issue.sh <title> <fault> <cleared> <closed_body> [open_note]
# One open issue per fault: opens on first fault, comments while it lasts, closes when cleared=true.
title=$1
fault=$2
cleared=$3
closed_body=$4
open_note=${5:-Closes on the next green run.}

issues=${OPEN_ISSUES:-$(gh api "repos/$GITHUB_REPOSITORY/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100" || echo '[]')}
open=$(TITLE="$title" jq -r '[.[] | select(.title == env.TITLE and .pull_request == null)][0].number // empty' <<<"$issues" || true)
if [ -n "$fault" ]; then
  if [ -n "$open" ]; then
    gh api "repos/$GITHUB_REPOSITORY/issues/$open/comments" -f body="$fault" --silent
  else
    number=$(gh api "repos/$GITHUB_REPOSITORY/issues" -f title="$title" -f body="$fault. $open_note" --jq .number)
    if [ -n "${ACTOR:-}" ]; then
      gh api "repos/$GITHUB_REPOSITORY/issues/$number/assignees" -f "assignees[]=$ACTOR" --silent || true
    fi
  fi
elif [ "$cleared" = true ] && [ -n "$open" ]; then
  gh api "repos/$GITHUB_REPOSITORY/issues/$open/comments" -f body="$closed_body" --silent
  gh api -X PATCH "repos/$GITHUB_REPOSITORY/issues/$open" -f state=closed -f state_reason=completed --silent
fi
