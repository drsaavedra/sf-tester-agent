Run the full route replay once per goal, not once per pull request: before you close a goal whose pull requests changed `src/`, run `node src/cli.js replay --org <org> --catalogue src/combinations.json` (about 60 min) at the goal's final commit, and rerun each red route alone with `--only` to trace it. A pull request does not wait for it, since CI replays the routes its diff reaches (`docs/reference.md`, "This repo's validation org"). While you build, check the changed behaviour on an org directly; `--since main` is optional.

Before you open a pull request that adds an `sf_*` tool or changes what a tool can do, read `docs/tool-guidelines.md` and follow it.

Before you decide a design question about verdicts, users, test data, regression or oracles, read `docs/testing-fundamentals.md`. If it answers the question, use that answer.

When work needs Salesforce metadata in this repo, put it under `test/`, in a folder of its own beside `test/fixture/` (as `test/automation-scan/cases/` does), never in `src/`, `agents/` or a new top-level folder. `test/fixture/` is the fixture org's source: add to it only when the work changes that org.
