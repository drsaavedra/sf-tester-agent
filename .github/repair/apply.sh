#!/usr/bin/env bash
# apply.sh <patch> <dir>: the patch as one commit over HEAD, in a new worktree at dir; prints the commit.
# The commit takes HEAD's date, so each job that applies one patch makes the same commit, and the jobs can compare it.
set -euo pipefail
patch=$1; dir=$2
base=$(git rev-parse HEAD)
git worktree add --quiet --detach "$dir" "$base"
git -C "$dir" apply --index --binary "$patch"
date=$(git show -s --format=%cI "$base")
export GIT_AUTHOR_NAME='github-actions[bot]' GIT_AUTHOR_EMAIL='41898282+github-actions[bot]@users.noreply.github.com' GIT_AUTHOR_DATE=$date
export GIT_COMMITTER_NAME=$GIT_AUTHOR_NAME GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL GIT_COMMITTER_DATE=$date
git -C "$dir" -c core.hooksPath=/dev/null -c commit.gpgsign=false commit --quiet -m 'Repair a failed route replay'
git -C "$dir" rev-parse HEAD
