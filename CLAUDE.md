Run only the tests that a change reaches: `node test/run.js --since main` names them, runs them, and prints the command for the routes that the change reaches. To run one test, use `node test/run.js --name "<test name>" <test file>`, never `node --test --test-name-pattern`, which passes when no test has that name. Run `npm test`, the whole suite, once at the end of a round of pull requests, over all of them together.

Before you close a goal whose pull requests changed `src/`, run `node src/cli.js replay --org <org> --catalogue src/combinations.json --since <commit the goal started from>`, and rerun each red route alone with `--only` to trace it. Run the full replay (the same command with no `--since`, about 60 min) once at the end of a round, or by hand for a change that `--since` cannot follow: a new Salesforce release, a new Chrome, or a change to the org itself.

Before you open a pull request that adds an `sf_*` tool or changes what a tool can do, read `docs/tool-guidelines.md` and follow it.

Before you decide a design question about verdicts, users, test data, regression or oracles, read `docs/testing-fundamentals.md`. If it answers the question, use that answer.

When work needs Salesforce metadata in this repo, put it under `test/`, in a folder of its own beside `test/fixture/` (as `test/automation-scan/cases/` does), never in `src/`, `agents/` or a new top-level folder. `test/fixture/` is the fixture org's source: add to it only when the work changes that org.
