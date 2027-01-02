# Testing fundamentals

This file gives the testing fundamentals that sf-tester follows. The source is the ISTQB syllabi. Read this file
first when you have a design question about verdicts, users, test data, regression or oracles.

## How to use this file

1. Find the section that agrees with your question.
2. If the section answers the question, use that answer and continue the work.
3. If the section does not answer the question, look in the Salesforce sources in
   [Where ISTQB stops](#where-istqb-stops).
4. If an answer here and a decision of the maintainer do not agree, use the decision of the maintainer. Tell the
   maintainer about the difference.

## The source

sf-tester is a test automation solution (TAS). It does not replace a QA team. Thus the primary source is the ISTQB
syllabus for test automation engineers, and not a syllabus for a test process or a test team.

| Document | Version | What sf-tester uses from it |
|---|---|---|
| ISTQB Certified Tester Advanced Level Test Automation Engineering (CTAL-TAE) | 2.0, 2024-05-03 | Verdicts, the page model, waits, test data setup |
| ISTQB Certified Tester Foundation Level (CTFL) | 4.0.1, 2024 | Independence, regression testing, impact analysis, entry criteria |
| ISTQB Certified Tester Advanced Level Technical Test Analyst (CTAL-TTA) | 4.0, 2021-06-30 | User rights in security testing (4.3) |
| ISTQB Glossary | current | The names of the terms below |

This file gives the ideas of the syllabi in new words. It does not copy their text. Get the syllabi at no cost from
<https://www.istqb.org>.

## Terms

Use these terms in code comments, issues and pull requests. One term has one meaning.

| ISTQB term | Meaning in sf-tester |
|---|---|
| System under test (SUT) | The Salesforce change that the developer makes: metadata, Apex, LWC, flows and the org configuration that ships with them |
| Test automation solution (TAS) | sf-tester: the MCP tools, the tester agent, the route catalogue and the `replay` and `verify` commands |
| Test oracle | The source of the expected result. In sf-tester, code decides the verdict from the page and from the org data |
| Entry criteria | The conditions that must be true before a test starts: the app, the users, Login As and the records |
| Regression testing | A replay of saved routes after a change |
| Impact analysis | The selection of the routes that a change can affect, with `--since` |
| Independence of testing | The tester gets the requirements, not the work of the author |

## Verdicts

CTAL-TAE 6.1.1 gives three statuses for a test: passed, failed and TAS failure. A TAS failure is a failure where the
defect is not in the SUT. The table gives the results of the tester agent and of `replay`.

| Result | Given by | When | ISTQB status | Fails the run |
|---|---|---|---|---|
| `PASS` | Both | The requirement holds as the user. The extra run in [Which user](#which-user) is a PASS when missing access blocks the user, and also when nothing does. | Passed | No |
| `FAIL` | Both | The requirement does not hold. A missing permission, field or component placement is a FAIL, because the repo must ship it. The one exception is missing access in the extra run. That run is a FAIL on a wrong value or an error with a different cause. It is also a FAIL when nothing blocks the user and the requirement says that only its users may do the action. | Failed | Yes |
| `BLOCKED` | Tester agent | The brief does not give an entry criterion, for example the app or the users. The tester asks a question and does not start. | Entry criteria not met (CTFL 5.1.3) | Not a run |
| `SETUP NEEDED` | Tester agent | `sf_preflight` finds that a user of a requirement is not ready, for example a missing permission. There is no question: the developer does the setup and runs the tester again. | Entry criteria not met (CTFL 5.1.3) | Not a run |
| Not tested | Tester agent | The tester can log in as no user for the extra run. The report gives the setup line. | Not run | No |
| `STALE` | Both | A saved route fails on a page that changed since it was saved. | Failed | Yes |
| `ERROR` | `replay` | The test setup fails before the route starts, for example no user has the persona (`NO_PERSONA_USER`) or the check of sf-tester throws. | TAS failure | Yes |
| `SKIP` | `replay` | The route is not for this org, for example a persona route on production. | Not run | No |
| `SKIP` with `stale (...): remap it with the tester` | `replay` | The check before the run finds the page changed, so the route does not start. | Failed | Yes |

A `STALE` result stays a failure, not a TAS failure. A changed page can also be a real defect, for example a field that a
change removed from a layout.

A route is `ERROR` when no user has the persona, the user query fails, `sf_login_as` or a session restart fails, or
the validity check throws. Two failures before a route starts stay `FAIL`, because the change under test can cause
them: a placeholder record that the org refuses, and a restart or `sf_login_as` that cannot open the app of the route
(`APP_UNAVAILABLE`). A failed route whose rerun stops before the route keeps its first failure. `replay` also prints `ERROR`
for a fault of the run, for example a server that does not stop. It prints `CLEANUP FAIL` for a record that cleanup
cannot delete, and for a route whose cleanup steps fail after the route fails. JUnit writes an `ERROR` route, a fault of the run and a `CLEANUP FAIL` as `<error>`.

A stale route that does not start has three counts by design. The console counts it as skipped and as stale to remap.
JUnit counts it as a failure. The exit code is 1.

`verify` has its own results, for example `ERROR` and `NEEDS BROWSER`. Read them in `docs/reference.md`, "Verify a
metadata change with no browser".

## Rules

### Independence

CTFL 1.5.3 says that a tester finds more defects when the tester and the author do not share the same bias. Give the
tester agent the requirements word for word. Do not give it the tests, design notes or summary of the author.

### Which user

A test runs as each user that the change is for. sf-tester reads the access of each user before a page opens. CTAL-TTA
4.3 puts the rights and the access of users in security testing. sf-tester applies it to every test, because on
Salesforce the same page is different for each profile and permission set.

Some requirements are checked in the browser and let only some of the users in the brief see or do something. The
tester also runs such a requirement as one of the other users. It selects the user with the least access to the
objects, fields and app of the requirement, but never the alias owner or an admin. Equal access does not stop this run,
because the run can then show that a change gives access to too many users. The report tells what blocks that user, or
that nothing does.

Missing access is not a FAIL here, because the requirement does not promise access to that user. One of these must show
the block:

- The app is not open to the user.
- The error text or the access of the user shows that the access is missing.
- The page does not show a control, tab or component that it showed to a user of the requirement in the same run.

When nothing blocks the user, the run is a PASS. It is a FAIL if the requirement says that only its users may do the
action. A wrong value, or an error with a different cause, stays a FAIL.

Each extra run is one more scenario, frequently with one more login. On a production org, the tester does not do this
extra run.

### Test data

CTAL-TAE 8.1.4 lets a setup script make the test data and the users for a new test environment. When a requirement
states a record that the brief does not name, the tester makes that record in the UI. The name of the record starts
with the prefix of the run, `SMOKE TEST` by default. On a production org, the tester runs only what the brief states.

### Regression testing

CTFL 2.2.3 says: do an impact analysis first, to find the extent of the regression testing. Use `--since` to select
the routes that a diff can affect. Replay the full catalogue once at the end of a round of pull requests.

### Maintenance across Salesforce releases

CTFL 2.3 says that an upgrade of the operational environment is a cause for maintenance testing. Salesforce upgrades
every org 3 times each year. Replay the catalogue on a preview org before each release, with the `release-preview`
workflow.

### The page model

CTAL-TAE 3.1.5 says: keep each locator in one place, so that a change to the page needs one update. In sf-tester,
`src/anchors.js` holds the Lightning tags. Where a UTAM page object from Salesforce names a tag, the comment cites it.
When a release changes a tag, look at the page object in the next `salesforce-pageobjects` version.

### Waits

CTAL-TAE 8.1.2 says that a fixed wait is a frequent cause of defects in test automation. Wait for a condition, and
poll until it is true. `src/wait.js` uses readiness signals, not fixed sleeps.

### Oracles

CTAL-TAE 1.1.1 says that test automation can only check results that an automated test oracle can verify. Thus a
tool reads the result: the page, the UI API as the user, or a record. The tester agent can state an expected result
from a rule of the org. If the result does not agree with that statement, the run fails.

## Where ISTQB stops

The syllabi do not include these Salesforce subjects. Use the Salesforce sources.

| Subject | Source |
|---|---|
| Declarative configuration and code together: flows, validation rules, layouts | Salesforce Well-Architected, DevOps Patterns |
| Governor limits and asynchronous Apex | Apex Developer Guide |
| A test as a different user in Apex | Apex Developer Guide, `System.runAs` |
| A UI that is different for each app, profile or record type | sf-tester reads the org metadata for each user |
| A DOM that can change in each release | The LWC guide says that the DOM is not a stable API. Use UTAM page objects as the reference |
