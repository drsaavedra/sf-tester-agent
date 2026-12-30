#!/usr/bin/env bash
# tests.sh <dir> <base>: the unit tests over a repair in dir. The base's tests run first, before any test file of the repair
# has run. Then the repair's own new tests run in a worktree beside dir: they must pass with the repair and fail without it.
# Its src runs in both, so src code that looks for a test run can still fool this. Only a reviewer finds that.
set -euo pipefail
cd "$1"; base=$2; head=$(git rev-parse HEAD); new=$PWD-new
run() { env -u NODE_TEST_CONTEXT node --test --test-concurrency=1 --test-force-exit "$@"; }
own=(); while IFS= read -r f; do own+=("$f"); done < <(git diff --name-only --no-renames --diff-filter=A "$base" "$head" -- 'test/*.test.js')
if [ ${#own[@]} -eq 0 ]; then echo "REFUSED the repair has no new test, so nothing shows what it fixes"; exit 1; fi

git rm -rqf test; git checkout --quiet "$base" -- test
selected=$(git diff --no-renames --name-only "$base" "$head" -- src docs | node test/select-tests.js)
if [ "$selected" = ALL ]; then files=(test/*.test.js); else files=($selected); fi
echo "The base's copy of ${#files[@]} test files, over the repair"
if [ ${#files[@]} -gt 0 ]; then run "${files[@]}"; fi

git worktree add --quiet --detach "$new" "$head"
if [ -d node_modules ]; then ln -s "$PWD/node_modules" "$new/node_modules"; fi
cd "$new"
echo "New tests, with the repair: ${own[*]}"
run "${own[@]}" || { echo "REFUSED the repair's own tests fail"; exit 1; }
rm -rf src; git checkout --quiet "$base" -- src
echo "New tests, without the repair: they must fail"
if run "${own[@]}" > without.log 2>&1; then echo "REFUSED the new tests pass without the repair, so they do not show what it fixes"; exit 1; fi
