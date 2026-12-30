#!/usr/bin/env bash
# tests.sh <dir> <base>: the unit tests over a repair in dir. Its own new tests must pass with it and fail without it.
# Then the base's copy of the tests runs over the repair, so nothing the repair wrote in a test file has a say.
set -euo pipefail
cd "$1"; base=$2; head=$(git rev-parse HEAD)
run() { env -u NODE_TEST_CONTEXT node --test --test-concurrency=1 --test-force-exit "$@"; }
own=(); while IFS= read -r f; do own+=("$f"); done < <(git diff --name-only --no-renames --diff-filter=AM "$base" "$head" -- 'test/*.test.js')
if [ ${#own[@]} -gt 0 ]; then
  echo "New tests, with the repair: ${own[*]}"
  run "${own[@]}" || { echo "REFUSED the repair's own tests fail"; exit 1; }
  git checkout --quiet "$base" -- src
  echo "New tests, without the repair: they must fail"
  if run "${own[@]}" > without.log 2>&1; then rm without.log; echo "REFUSED the new tests pass without the repair, so they do not show what it fixes"; exit 1; fi
  rm without.log; git checkout --quiet "$head" -- src
else
  echo "::warning::The repair has no new test"
fi
git checkout --quiet "$base" -- test
selected=$(git diff --no-renames --name-only "$base" "$head" | node test/select-tests.js)
if [ "$selected" = ALL ]; then files=(test/*.test.js); else files=($selected); fi
if [ ${#files[@]} -eq 0 ]; then echo "No test of the base reads what the repair changed"; exit 0; fi
echo "The base's copy of ${#files[@]} test files, over the repair"
run "${files[@]}"
