# sf-tester reference

This page holds the detail that the [README](../README.md) leaves out. Start with the README to install sf-tester and run a first test.

## Contents

- [How it works](#how-it-works): the loop, and what one tool call does
- [First run, then every push](#first-run-then-every-push): saved routes, promotion, and the check before a replay
- [What it refuses, and why](#what-it-refuses-and-why)
- [Console apps](#console-apps): forms in tabs, and lists in the side panel
- [Experience Cloud sites](#experience-cloud-sites): why a site cannot be tested yet
- [What is in the repo](#what-is-in-the-repo)
- [Setup](#setup): what the install commands rely on
- [Running a test](#running-a-test): the brief, headed runs, production orgs, prototypes and the states of a design
- [Explain a FAIL](#explain-a-fail): the likely cause of a FAIL, its five families and its line format
- [Verify a metadata change with no browser](#verify-a-metadata-change-with-no-browser): the nine check kinds, `--matrix`, `--cascade` and the cascade map
  - [Tested versions](#tested-versions)
- [Replay in CI](#replay-in-ci): the replay flags, `--since`, `validity`, personas, `--baseline` and placeholders
  - [This repo's validation org](#this-repos-validation-org)
- [All tools](#all-tools): the 53 tools with their safety class, and the `sf_start` parameters
- [Error codes](#error-codes)
- [Environment variables](#environment-variables)
- [Tests](#tests)

## How it works

![The loop: the developer gives the requirements, the agent calls the server, the server acts on the org as the user, and the result comes back](loop.excalidraw.svg)

You give the agent an org and the requirements. It turns each requirement into positive and negative
scenarios, runs them through the sf-tester server as the users they are about, and hands back what passed, what
failed and the step that broke.

![One tool call: where from the metadata, do with Playwright, prove with the API](call.excalidraw.svg)

Salesforce is metadata driven, so the paths come from metadata. The FlexiPage says which tab a component sits on,
the layout says which fields are required, and the object says what each user can do. Each Lightning action (open a
record, create one, set fields, save, click a button in a component) is one MCP tool, so a test is built from small
known pieces. Playwright does the clicks in a real Chrome, and the proof comes from the saved data, not from what
the page seemed to show.

Each check is recorded with the oracle that proved it, and `sf_scenario` `end` returns the checks it made.

## First run, then every push

![First run: read, map, find the way, run, save the route. Every push after: find the route, fill in record ids, one sf_run_route call, pass or the step that broke](runs.excalidraw.svg)

The first run on a feature is the expensive one. A scenario that passes saves its route to your catalogue, with the
persona it ran as, when the run sent its plan and the scenario opened its own page and checked something on it. The
saved route keeps the run as it happened, dead ends included. Each record literal in it becomes a `{{name}}` placeholder:
every record Id, and the Name or an autonumber of a record the run created. The name is the object's API name in lower
camel case without its namespace or `__c`, then `Id`, `Name` or the field (`squawkId`, `squawkName`, `squawkSquawkID`). A
second record of the same object gets `2` (`squawk2Id`), an Id whose object cannot be read gets `record1Id`, and a name
that the catalogue already holds with another value gets `_` and the 6-character hash of the route id. A password that a step
typed is not kept: its placeholder is `password_` and the label of the box, with that hash for a second password, or for a name
that the catalogue already holds, and its entry has no value. The route's
`needs` lists them, the catalogue's `placeholders` gets an entry for each, with an `about` and the saved `value`, so a
replay on the same org uses the same records, and `end` returns them as `placeholders`. On another org, give each its value with
`--values`, or change its entry to one that makes a record. The route starts with the last passing `sf_verify_checks` call of the session that has no
`since`, thus a replay checks the access of the persona before it opens the page,
unless the route already runs the same call. When an `sf_wait` ran out and the same wait then passed with no action between,
the saved wait holds the time that the page had in total, which can be more than any one call had, to a maximum of 120 s (a call
that asked for more keeps its own time). A wait with `any` keeps only the condition that matched, with its `exact` or the type of its toast. Thus a
wait for "success or error" that met the success does not pass on the error in a replay.

`SF_TESTER_PROMOTE` sets who promotes. It defaults to `auto`: `sf_scenario` `end` saves a route with no literal left and no doubt (see below) as
`tested`, and the tester promotes a route it judges sound when it saves the route with `sf_save_route` and `promote`.
`end`'s result says `promoted`. `manual` leaves every route to a person: it is saved as a `candidate`, which replays and
CI skip until the person promotes it with `sf_promote_route`. An unknown value reads as `manual`, and the result carries a
warning. A persona route and a remap are always held as a candidate for a person. A route that holds a record Id, or the
Name of a record the run created, is never promoted. When `end` cannot read a record's Name (an org error or no answer
in 10 s), it keeps the route a candidate and says `unread`, as a created Name may be left in a step. `sf_save_route` and `sf_promote_route` do not swap literals: they
refuse such a route with `BAD_ARGS`, which names each literal with its step, its argument and the `{{name}}` placeholder
or `{{stepN.<path>}}` to use. `sf_save_route` also refuses a password that a step types in a box that `sf_fill` found to be a password box in the same session. A literal that `end` cannot swap, a Name held only URL-encoded (`SMOKE+TEST+42`), stays in
the route: `end` saves it as a candidate that lists its `literals`. A Name is the field that object-info marks as the object's name (a Case's CaseNumber), found plain
or URL-encoded in a step's arguments. A name field that is a picklist, such as a Task's Subject, names nothing, so a
free-text Subject is not caught. A Name is caught only when a step of the route holds the Id of that record: a record the run created
whose Id no step held is not caught by its Name. Cutting dead ends and one passing replay with no model are not built
yet.

`end` leaves out a blocked `sf_save` when a later save of the same form is correct. An `sf_set_fields` or an `sf_fill` must come
between the two saves, and no other step than these and a read. `end` keeps a route a candidate when a replay of it can fail or
can prove nothing. There are six reasons:

- The route saves an edit to a record that no `sf_create_record` step of the route made. The edits are an `sf_save`, and
  the `edit`, `massEdit`, `changeOwner` and `move` actions of `sf_list`. On a replay, the record can
  already hold the new value. Then the save fails (`SAVE_UNCHANGED`, `VALUE_ALREADY_SET` or `OWNER_ALREADY_SET`) or proves nothing.
- The route switches the display density (an `sf_click` on `Comfy`, on `Compact` or on a label with a `{{placeholder}}`, then one on `Refresh Now`). The org saves the density on the
  user. Thus a replay that stops before the route puts it back leaves the user at the other density. The next replay then clicks a disabled option.
  `sf_save_route` with `promote` also keeps such a route a candidate.
- An error toast met a condition of an `sf_wait`, or the `sf_wait` had two or more conditions in `any` and no success toast met
  one of them. The run does not show which result is correct. A success toast is not a reason: the saved step keeps the type
  of the toast, so a replay that shows an error toast in its place fails.
- An `sf_wait` with `stays` passed only after its text left on an earlier try (`TEXT_LEFT`), with no action between the two. The route holds only the
  wait that passed. A replay can come to it at the moment when the text is not there, and then it fails.
- An `sf_save` was blocked, was in conflict or changed no value, and `end` did not leave it out. A replay fails on such a save.
- `end` left out a blocked save. If the requirement is that the org blocks that save, the route does not test it.

`note` in the result names each such step and its reason. Read the route and correct it before you promote it with
`sf_promote_route`. For an edited record that the route does not make, change its placeholder to one with `create` and `perRoute`. Then each run has a new record.

After promotion, a rerun is one `sf_run_route` call with the record ids filled in. The server holds the tester to it: when
`sf_scenario` `start` names a planned positive scenario whose requirement is the requirement of a tested route (case, spaces, quotes and a full stop at the end do not count) in
the catalogue (in the session's app, or a route that names no app), `start` returns `routeFirst` (each route's id, its `task`, its
`placeholders`, the `values` they were saved with, and its `sf_run_route` call), and each tool that opens,
reads through or acts on the page is refused `ROUTE_FIRST` until `sf_run_route` replays one of those routes in the
scenario: its id with its saved steps, where a `{{name}}` placeholder is a wildcard and a `{{stepN.path}}`
reference must be sent as saved. A `{{name}}` sent unfilled is refused `BAD_ARGS` before any step runs, naming its step,
its argument and the placeholder, and the refusal stays. The same id with other steps is another route, as is an `sf_run_route` with another id
or none: each is refused before any of its steps runs when one of its steps is such a tool, and for the same id the
message names the first step that differs. A replay that passes, fails or ends `STALE_ROUTE` lifts the refusal, and so does the
end of the scenario or a start on another org. A negative scenario never gets one. A
retried `start` does not bring back a refusal that a replay lifted. It keeps the routes that are still due, but not those that belong to a different scenario of the run.
It sets a refusal when its plan brings the requirement. Looks, logins and the records of the run stay allowed. In the benchmark run of 2026-10-20 (6 routes, 3 runs each, 18 runs per arm), a generic Playwright MCP agent took 12 model turns and 460k tokens,
sf-tester exploring took 10 and 455k, and sf-tester replaying the saved route took 4 and 169k. The benchmark is in [bench](../bench/README.md).

Scenarios can share a requirement, such as the states of a screen. Thus the title of a scenario tells which routes are for it. A route belongs to the title
that is its `task` (case, spaces, quotes and a full stop at the end do not count). `start` uses the first of these rules that applies:

1. If tested routes of the requirement belong to the title of the scenario, `start` returns only those routes.
2. If not, `start` returns the tested routes of the requirement that do not belong to a different positive scenario of the run. The scenarios of the run are
   those of the last `plan`, and those that started. Thus a route saved by hand with other words, or with an old title, is still used. A new state
   does not wait for the route of a different state.

A replay, or an `end` that saves its route promoted, lifts the refusal for the title of the scenario and for its requirement, for the rest of the run. After that, a
scenario of that requirement gets a `routeFirst` only for routes that belong to its own title. `sf_end`, an `end` with `close: true` that closes the
session, or a start on another org starts a new run. Keep the title of a scenario the same from run to run. If you save its route by hand, use the title as the `task`.

Before a saved route runs, `sf_run_route` checks it against the org with no browser: the hash of its app, of the
FlexiPage it ends on, and of what each persona permission set grants (object, field, tab, Apex class, Visualforce
page, custom permission, flow, app and system permissions, by name, so a catalogue still checks on another org). The
profile's own set is hashed too, but a standard profile's grants depend on the org's edition and features, so its hash
can differ between orgs (Standard User did, between a scratch org and a Developer Edition org). The fixture's persona
routes keep no profile hash, so their check is `unknown`, and each route's own steps check the persona's access. The
check decides what happens next:

| Check | What happens |
|---|---|
| valid | It replays, with no model. |
| stale | No step runs. `sf_run_route` refuses with `STALE_ROUTE` and names what changed; the CLI replay skips the route with that reason. The agent remaps it: it finds the route again, and the passing scenario saves a new draft whose `replaces` names the stale route (a negative scenario saves no draft, so the agent remaps in a positive scenario of its own). The stale route stays as it is until a person promotes a draft with `sf_promote_route`, which retires it to `replaced` in the catalogue. The promoted route keeps the retired route's `cleanup` and `sideEffects`, unless the draft names its own. A different remap of the same route waits beside the first as a draft of its own; once one is promoted, `sf_promote_route` refuses the other with `ALREADY_REPLACED`, and the tester runs that remap again. |
| unknown | The check compared nothing: no validity was saved, or it holds only a page with no FlexiPage, or only a persona saved before permission sets were hashed, or a persona with no permission sets and no app or page (`nothing saved has a hash to compare`). Or the check could not run: the org answered with an error or not within 20 s, or the saved validity is a shape this version cannot read. It replays, and the result says `unknown` and lists why. A route with an app or a FlexiPage to compare is `valid` for that, and lists a persona set saved with no hash as unchecked. |
| none | No saved route: the agent finds one, and the passing scenario saves it as a draft. |

The form is not in the check before the run: its fields come from the UI API as the persona sees them, which needs the
persona's page. It is still compared where the route ends. `replay --baseline` runs a stale route anyway, to read a
new baseline once a person accepts the change.

A route that fails is the result you want: the step that broke is the first place to look in the build. Gaps the
agent hits in its own tools go to an improvements log, which maintainers read with `sf_improvements`.

The diagrams are Excalidraw files: open one in Excalidraw to edit it.

## What it refuses, and why

- **Changing what it tests.** The tester agent never deploys, never edits metadata and never edits code. A tester
  that can fix the build can also hide what is wrong with it. `verify` runs a check-only validate, which saves
  nothing in the org.
- **Finding its way by screenshot.** Screenshots are for pixel questions only. Metadata says where a component is;
  a screenshot only shows where it seemed to be on one run.
- **Working around an error.** A coded error such as `FIELD_NOT_EDITABLE` or `RECORD_UNAVAILABLE` is reported as
  the finding. Going around it would test something other than what a user gets.
- **A user whose Lightning language is not English.** `UNSUPPORTED_LANGUAGE`: sf-tester finds Lightning's own
  controls by their English names (Edit, Save, Close).

## Console apps

A console app opens records, lists and New forms in tabs. sf-tester works in it as follows:

- **New forms.** `sf_create_record` finds the form and the record type picker in their tab. `sf_set_fields`, `sf_save`
  and `sf_cancel` do the same checks there as on a dialog. If another tab shows, they answer `FORM_BEHIND` and name the
  tab of the form. Press that tab with `sf_click`, then continue. Edit opens a dialog, as in a standard app.
- **The side panel.** A console app can show the list of an object from its navigation bar in a panel beside the open
  tab. `sf_open_list` then returns the panel with a `warning`, and `url` is that of the open tab. In the panel,
  `sf_list` takes only `open`. All other actions answer `LIST_IN_PANEL`, because the open tab can show the list of
  another object. To use them, hide the panel with `sf_click` "Split view mode" and open the list again.
- **The list opened last.** `sf_list` acts only on the list that `sf_open_list` opened last. An open that fails before it
  leaves the page changes nothing. A search and a reload also keep that list. If no panel shows the list and the open tab
  shows a different list, `sf_list` answers `NOT_ON_LIST` and names the two lists. The next page ends this. After
  `sf_list open` on a list in the main area, the list moves to the panel, and `sf_list` uses it there.
- **No open tab.** When all tabs are closed, the list shows in the panel and `url` ends in `/lightning`. `sf_open_list`
  then waits 5 s, because a console can restore its tabs late.
- **A blank page.** A console sometimes stays blank after its page loads. After 8 s with no tab and no list,
  `sf_open_list` and `sf_create_record` load the page one more time. Their result, or the evidence of their error, then has
  `reloaded: true`. A user must also load such a page again, so put it in the report.

## Experience Cloud sites

The roadmap is in the [README](../README.md#roadmap). This section says why sf-tester cannot test a site today.

- **Experience Cloud (digital experience) sites.** Not tested yet, and sf-tester cannot drive one today: every tool
  opens a `/lightning/` path on the internal domain, and a site runs on its own domain. Testing as an external user
  needs "Log in to Experience as User" from the contact record, which takes permissions not every developer has. And
  `ExperienceBundle` and `DigitalExperienceBundle` metadata is a different shape from the FlexiPages the metadata map
  reads from the org, so the map does not cover a site's pages.

## What is in the repo

- `src/server.js` and the modules beside it: the MCP server (`sf_open_record`, `sf_set_fields`, `sf_save`, `sf_click`, `sf_measure`, `sf_run_route` and the rest).
- `agents/sf-tester.md`: the tester agent for Claude Code.
- `src/combinations.json`: UI combinations with a checked route, so an agent does not explore them again.
  `src/cli.js replay` runs them with no model, for CI.
- `src/verify.js`: `src/cli.js verify`, checks of a metadata change with no browser and no model.
- `bench/`: the benchmark that compares a known route, free exploration and a generic Playwright driver.
- `docs/`: this reference, the diagrams above, and [the methodology](methodology.md): how the measurements are made,
  and how a reviewer makes them again.
- `test/`: the tests, and `test/fixture`, the scratch org metadata they run against.

## Setup

The install commands are in the [README](../README.md#install). This section holds the detail behind them.

You need Node 24 or later, the Salesforce CLI logged in to your org, and Google Chrome.

The agent file lists `ToolSearch`, so the tester does not load the schema of every tool at the start. Its first call
loads the tools that most runs use and those that a check of access or a proof needs. It loads any other tool when a step
needs it. Before the agent file named the first tools, this gave about 17k fewer tokens of starting context, and 17% to
37% fewer cache-read tokens per run on the bench. This relies on Claude Code's tool search, measured with CLI 2.1.319 and
its default settings; a setting that turns tool search off loads every schema at the start again.

The agent file gives the first call as one full query to copy, not as a list of short names. With a list of 18 short
names, the tester loaded all of them in 3 of 6 test starts, and left names out in the 3 with a short brief that ruled a
tool out. It also loaded a tool that runs a route in 3 of 6. With the query of 15 full names, it loaded all of them in 12 of
12 starts, and no tool that runs or saves a route. These starts stopped at the first call (CLI 2.1.358, Sonnet 5.6,
December 2026), so they show what is loaded, not what a full run costs.

The agent file sets `omitClaudeMd: true`, which needs Claude Code 2.1.271 or later. The tester then starts without the
`CLAUDE.md` files, the rules and the saved memory of the user and the project. Managed policy files still load. Thus the
brief must hold all the data that a test needs, and each limit on the test.
On one machine in December 2026, the context of the first turn went from 33.3k to 25.9k tokens. Longer files save more.
A rule with a `paths:` list still loads when the tester reads a file that matches it.

Link the agent rather than copy it: it finds `agents/guard.js`, which keeps a tester off the benchmark's answer key,
through that link.

No Chrome? Set `SF_TESTER_BROWSER=chromium` and run `npx playwright-core install chromium`.

## Running a test

Ask Claude Code to spawn an sf-tester with the org alias, the Lightning app, the users to test as, and the
requirements. Name the app because record pages, layouts and which components show can differ by app, and name the users
because an admin never hits a missing permission; without either the tester stops and asks for it, listing for a
missing app the ones each user a requirement covers can open. It asks nothing else: a missing permission, a wrong named credential or a component not on the page comes
back as a FAIL with its cause, for you to fix and run it again (the one exception is the extra scenario below). Past the stated requirements it tries to break the change
with checks it picks from the org's own rules.

Which users a requirement runs as:

- A requirement that names no user runs as every user the brief names, and a requirement that names users runs as those. A
  user who is blocked is a FAIL, unless the brief says to expect the block.
- A requirement checked in the browser that lets the users it names see or do something gets one extra scenario when the
  brief also names another user. It runs as the one of those others with the least access to the objects, fields and app
  it touches, also when that is as much as the named users have, but never as the alias owner or an admin. Its title
  starts with `Extra:`.
- The result of an extra scenario is one of these:
  - PASS when something blocks that user, and the report says what. The app is not open to the user, an error or the
    user's access shows that access is missing, or the page does not show a control, tab or component that it showed to
    a user of the requirement in the same run.
  - PASS when nothing blocks that user, on a line of its own in the report. It is a FAIL when the requirement says that
    only its users may do it.
  - FAIL on a wrong value, or on an error or a page that fails for another cause.
  - Not tested, with the setup line, when the tester can log in as none of those other users.
- Nothing about a user no requirement covers ends the run. The report lists what that user lacks, with the setup line,
  also when no extra scenario runs as that user. When the brief names no app, the tester looks for the one app that all
  the other users can open.
- A requirement about the user's own API call has no page and gets no extra scenario. Its row gives the access of each
  user it leaves out.
- Each extra scenario costs one more scenario, often with one more login. The extra scenarios run last, so a spent
  `budget` cuts them first. A step that writes uses a record that the run made, and the row names its owner when sharing
  is the block. When the brief says not to create records, such a scenario is left out, and the report says so. A user
  the brief does not name is never added, and a production run has no extra scenario.

The report is what you read. Every step the tester took, each tool call with its input and its result, stays in the
tester's Claude Code transcript (`<session>/subagents/agent-*.jsonl` under the project's folder in `~/.claude/projects/`,
or in `$CLAUDE_CONFIG_DIR/projects/` when that is set), for you or an agent to retrace a run when a result needs
explaining.

```
Org alias: my-scratch. App: Service Console. Personas: the alias owner and qa-user.
Requirement 1: The alias owner creates a Case from the New button with a Subject, and the new record page shows it.
Requirement 2: qa-user can open a Case but cannot delete it.
```

Runs are headless. To watch one, ask in plain words ("do a headed test with sf-tester", "use sf-tester to test in
headed mode"): the agent description asks the calling session to pass it on as `Headed: yes`, the line a script writing
the brief can add too. The tester then opens a visible browser window (the one `SF_TESTER_BROWSER` names) for its
session, with no restart of the MCP server. The ask covers that run: "rerun the same test" is headless again unless it
asks to watch too, or you said to keep it headed. (Called directly, `sf_start` keeps a session id's last choice across its
restarts.)

On a production org, for example a smoke test after a package push, the run needs no opt-in: you chose the org. `sf_start`
returns `production: true`, and the report's first line says so. The tester then runs only what the brief states, starts
the first text of each new record with the brief's prefix (`SMOKE TEST` by default), edits or deletes only test records
and the ones the brief names, and saves no route unless the brief asks. It leaves what it made in the org unless the
brief says to delete it. Its tools still write through the UI, so saves fire real flows, triggers and emails. Use test
accounts that can edit only test records.

### Check a page against a prototype

When the screen has a prototype, add the line `Prototype: <absolute path>` to the brief. The path is that of an `.html` file on your disk. If the
prototype is an artifact, save it to a file first. Save it as one file: the tool gives it no network, thus a script or a style from the web does not load.
The tool reads the file in the charset that a `<meta>` in its head, or in its first 1,024 bytes, gives. Without one, it reads the file as UTF-8. In a file
with no `<head>` tag, the head ends at the first tag that cannot be in a head.

The tester uses `sf_prototype`, which has two actions:

- `read` draws the file in a separate browser, at the size of the tested page. It lists each control, each heading, and each text that no control
  holds. An element has an `id`, its label and its state. It also has the nearest element on its left (`rightOf`) and above it (`below`). `style` has
  only the colours and the sizes that a CSS rule of the file sets on that element. An inherited value or a rule for `*` does not count. A rule that needs `:hover`, `:focus` or `:active` does not count
  either, also when a different rule holds it. One with that state in `:not()` counts.
  The tool reads the file with each animation at its end, thus an element that fades in later is in the list. An animation that did not start stays
  so, unless its end shows an element that is hidden now: a message that fades out later is in the list too, also when a script or a `press` shows it first.
- `compare` holds each element to the component, the modal or the page. It compares the label, the state, the position and the
  `style`. Sizes and positions have a tolerance of 1 px, and a font size has 0.1 px. It uses no page coordinates, thus the screen can be at a different
  position on the page.
  When the mouse is on the part that the tool compares, the tool moves it off the page and reads each `style` again. That second read counts, thus a
  style that only the mouse gives does not pass and does not fail. An element that shows only under the mouse keeps its first read. Then the tool moves the
  mouse back to the middle of the element that it was on. A panel that closes when the mouse leaves it can be closed after a `compare`.

The tool draws a file one time in a run for each `root`, state and page size, and again only after the file changes or for a new `selector` of `ignore`.
Thus a date or a random value that a script of the file draws stays the same in the run.

These parameters tell the tool what to compare:

- `root`: a CSS selector of the one part of the file that is the screen, when the file also holds notes. When a `<dialog>` is open, the tool reads only the
  dialog on top, which is the one that opened last. A `compare` takes the same one on the page, also with `inModal`. For a dialog that the file draws with a different element, give its selector as `root`.
- `press`: the names of the buttons to click in the prototype first, for a state behind a click. `text`: a text to wait for after that.
- `ignore`: the elements that are not the design, such as sample data, by `ids` or by a `selector` of the prototype. Each one must have a `reason`.
- `only`: the `ids` to compare now, when the page shows the other elements in a different state.

The answer of a `compare` has these parts:

- `PROTOTYPE_MISMATCH` fails the check. `failed` gives each element that is different, with the expected value and the value of the page. When no
  element has the label, `failed` names the element in its place: one of the same role with the same neighbours. If there is none, it is `not shown`.
- `told` is a difference that is not a failure: a different role, more elements with the same label, or a label on a different side of its control.
- `unread` gives each part that the tool could not compare, with the reason. A style that is different on an element that has the focus, or on a text or
  a box in a control that has it, is also in `unread`, because the focus can change a style. The cause can be the last click of the tester. Press `Tab`
  with `sf_press` to move the focus, then compare again. The tool does not move the focus.
- `notCompared` is the number of elements that the focus or a hidden dialog kept from the check. They are not in `passed` and stay in
  `noCheck`. The check record is then weak: it does not prove a PASS and does not remove an earlier FAIL. Do the step in `unread`, then compare again. A replay
  does not stop on such a check. When all the elements are in this number, the answer is `CANNOT_TELL`, and a replay stops there and fails.
  An element that also has a different part is in `failed` and not in this number. When the page hides the dialog or the component from assistive technology, or an element that holds
  it (`aria-hidden`), the tool cannot read its controls. The same occurs when the component has the open dialog in its own template and the page hides that dialog: each one is in `unread`, is not in `passed`, and stays in `noCheck`. When no other element is left to compare, the answer is `NOT_FOUND`.
  `unread` has the first 10 elements, and `moreUnread` is the number of the others, also in that `NOT_FOUND`.
- `pictures` counts the images, the icons outside a control, the canvases and the iframes: the tool does not compare them. `blocked` of a `read` gives the
  addresses that the file asked for. `the file itself, again` is a form or a link that loads the file again: the tool does not let it, thus the state
  that a `press` brought stays. It has the first 10 addresses, and `moreBlocked` is the number of the others. Report these and `unread` as not checked.

A `compare` is a check of its scenario and a step of its saved route. The route has no `read` step, because a `compare` draws the file when the run did not draw it. The
catalogue keeps the path of the file relative to its own folder, thus keep the two together. A replay compares the page with the file as it is at that time.

`sf_end` returns `prototypes`, and `sf_scenario` `end` with `close: true` returns it in `closed`. It has one entry for each file, `root`, state and page size. An
entry gives the number of `elements`, and how many of them a check `compared` or an `ignore` named (`ignored`). `noCheck` gives the `ids` with neither.
An element that two states draw the same needs one check. In one state the tool tells an element by its place in the file, thus an element that you
compared with one `root` is not in the `noCheck` of a read with a different `root` or with none. When the file changes, the entries of the older file
go. An element that one user compared is not in `noCheck`, also when a different user did not compare it. The `user` of each check record shows who did.
When the elements and the `rows` of a `read` are together too long for one answer, it gives `ids` in place of the elements, and `cut` says so.
For a list of more than 8 rows, `rows` gives the number of rows, and only the first row has its `ids` in the answer. When the `ids` and the `rows` of all the
entries are too long for one answer, each entry gives its first ones, and `more` and `moreRows` are the numbers of the others.

What a `compare` does not see is in [known limits](known-limits.md#prototypes).

### Check each state of a design

A screen can have more states than the normal one: empty, loading, error, long text, many rows, or what a user with less access sees. The tester
plans one scenario for each state that the requirement, the brief or the prototype draws or names, and for each user that the state is for. It does
not add a state scenario if none of them draws or names the state. Thus, to get a check of a state, draw it in the prototype or name it in the brief.
This limit is only for state scenarios. On an org that is not production, the tester also does checks from the rules of the org that try to break the
change. Such a check can show an error that the prototype does not draw.

For the view of a user with less access, name that user in the brief. Write what the user cannot open or see, in the brief or in a note of the prototype. If you do not, the access check
before the run can find the access missing, and the run stops with `SETUP NEEDED`.

If the brief names no record for a state and the org has none in that state, the tester makes the record. The name starts with the prefix of the brief
(`SMOKE TEST` by default). The tester makes none if the brief tells it not to. On a production org, it makes only the records that the brief asks for.
For a state with many rows, give the number of rows in the brief or the prototype. Without a number, the tester uses a list that is there already. If there
is no such list, the state is not tested.

The states of a screen share a requirement, thus the title of a scenario tells which saved route is for which state. The tester makes each title from the
requirement, the state and the role of the user. It does not use the username, because that is different on each org. Thus give each user a role in the brief.

The report shows what occurred with each drawn state:

- The page comes to the state: the scenario gives the result of its checks.
- The tester does what leads to the state, and the page does not come to it: the scenario is a FAIL, and the report gives the cause. For
  a short state, see the list below.
- The tester has no means to cause the state, such as an error of the server: the report shows the state as not tested, with the reason. If the
  scenario started before the tester found this, its result is a FAIL with a reason that starts with `not tested:`. The report does not put it in the
  list of what to fix.
- The tester did not run the state for a different reason: the report names the state and gives the reason.

With a prototype, the tester uses `press` for a state behind a click, and `root` for a state that the file draws beside other states. These cases
have a limit or a different check:

- A control that the normal state draws and this state does not: `compare` does not tell you that the page shows it (L73 in
  [known limits](known-limits.md#prototypes)). Thus the tester uses `sf_wait` with `gone: true` and `exact` to make sure that the page does not show it.
  For a control with no drawn text, such as an icon, the tester uses `sf_measure` with a selector such as `role=button[name="Delete"]`. The expected
  value of `rendered` is 0. In the normal state, the same selector must find the control. If no selector finds it there, the report shows the control as
  not checked. The tester does this check only for a control in the area that the drawings of the two states show. The report shows the others as not checked.
- A state that can be too short for a `compare`, such as loading: the tester tries `compare` first. If the state is gone before the read, the tester opens
  the page again and uses `sf_watch` with a sample each 50 ms. The samples give the result, and the report shows only this second run. If no sample shows the state and the load was
  longer than 1 second, the result is a FAIL. If the load was shorter, the state is not tested. The report shows the other elements of that state as not checked.
  A replay of the saved route does not check that the state shows, and the report of each run tells you this.
- A state that shows only while the page opens: the state is not tested, because a page load stops `sf_watch`.
- A state that shows only after a user types: see L76 in [known limits](known-limits.md#prototypes).

## Explain a FAIL

A FAIL tells you that a requirement is not met. Explain tells you the likely cause. It runs after the verdict, and it
never changes the verdict. It runs at two points:

- `sf_scenario` `end` with the result FAIL, except when failed access checks alone made the FAIL. The lines are in the `explain` field of the result.
- A failed route in `replay`. The lines are on the route's CLI line (`(explain: ...)`) and in the JUnit `<system-out>`.

Explain does not run on a PASS or on another result. A cause family that stops with an error gives a `NOT SEARCHED`
line, and the FAIL stays as it is.

### The project

The field writer and the failed Apex call families read the Salesforce project. Explain uses the project of the
session's own `sf_verify_checks` call: its `project`, or the folder of its `checksFile`. In `replay`, it uses the
route's own `sf_verify_checks` step. When no such call ran, these families print `NOT SEARCHED: ... no project`.

### The five families

| Family | When it runs | What it names | Source |
|---|---|---|---|
| Field writer | A field did not hold its value: a failed `sf_assert_field` whose record has a different value, or a save that did not hold (`SAVE_UNCONFIRMED`, `CREATE_UNCONFIRMED`) | The automation that writes the field last on that save, from the static automation scan of the project | branch file |
| Validation rule | A save was blocked, and the form showed a message | The active org validation rule whose message is the same as the shown message | org |
| Required field | A save was blocked for a required field (`Complete this field.` on a field, or `These required fields must be completed: ...` on the page) | Where the form of the persona makes the field required, or that the form does not show the field | a `pageRequired` check as the persona |
| api/ui split | A failed `sf_assert_field` whose record has the expected value, but the page showed another | What the page shows after a reload: `STALE` or `NOT STALE` | the page |
| Failed Apex call | An Apex action on the page came back in an `ERROR` state during the scenario | `Class.method`, the first line of its error, its class file, and the LWC bundles that import the class | branch file |

Some rules for each family:

- **Field writer.** The save is an insert after `sf_create_record`, and an update after `sf_edit_record` or
  `sf_edit_inline`. Explain uses the last of these steps that can have saved. A form that
  `sf_cancel` closed saved nothing, and a save that was blocked, or that met a conflict or a duplicate alert, wrote
  nothing. But when a save that stopped with an error, a click or a key press came between the step and its
  `sf_cancel`, the form may have saved. Then the line is `NOT SEARCHED`, and no earlier step gives a cause. These cannot
  save: a save of a form that a dialog covers, a click with `role: "tab"`, and the Tab and Escape keys. The save must
  be on the record that the failed check read. Else the line is `NOT SEARCHED: field writer: the save was on Contact, not Account`, or
  `the save was not on Account <id>`. When the steps have no create or edit, the family prints `NOT SEARCHED` too. For a
  save that did not hold, explain uses the object and the event of that save. Only a sure last
  writer is a cause. A tie, a hidden writer or no writer gives no cause. A write on a scheduled path of a flow is never
  sure. An Apex write that the scan cannot read hides each writer before it
  ([what the scan reads](../automation-scan/README.md#apex-field-writes)). When the record has the expected value,
  this family does not run, because a writer did not cause the difference.
- **Validation rule.** Explain reads the active rules of the object as `sf_object_context` reads them. The match is
  exact, with spaces removed at the two ends. When no rule matches, or two rules match, there is no cause. Thus a
  rule in the repo that has a different message from the org rule does not match. The org rule decides.
- **Required field.** A page message gives field labels. Explain finds each field from its label in
  `/ui-api/object-info/<object>`. Two fields with the same label give no field. Then explain runs a `pageRequired`
  check of the field, with the profile and sets of the session's user, through the same runner as
  `sf_verify_checks`. That check names no page, so it reads the layout only. The form of the blocked save shows if the
  user got the layout or a Dynamic Forms page. On the layout, the answer of the check is the cause. On a Dynamic Forms
  page, only a field that is required on its own definition gives a cause, also when only the org holds the page. When
  the check says that the field is not on the layout, but the form had the field, the layout is not the cause. The line
  is then `NOT SEARCHED` and ends with the line of the check. A NEEDS BROWSER answer of the check is `NOT SEARCHED` too.
- **api/ui split.** Explain loads the record page again and reads the field as `sf_assert_field` reads it. It does
  this only when the page still shows that record, and no form or dialog is open. Else it prints `NOT SEARCHED` with
  the reason. `STALE` and `NOT STALE` lines are observations, not causes, so they are `[verified]`.
- **Failed Apex call.** `sf_start` records each Apex action that comes back in an `ERROR` state. `sf_scenario`
  `start` clears the list, and each scenario keeps its newest 20. A namespaced class is not matched to the LWC
  bundles that import it.

The validation rule, required field, api/ui split and failed Apex call families need the live session. Thus in
`replay`, explain has only the step that failed, and only the field writer family can give a cause. On a route it
reads a save that did not hold and a failed `sf_assert_field` step.

### The lines

Each line starts with a status word, as a `verify` line does:

| Line | Meaning |
|---|---|
| `CAUSE <cause> (<source>); observed: <what the run saw> [predicted]` | A likely cause. Explain reads metadata, so each cause is `[predicted]` |
| `NO CAUSE: searched N` | No family found a cause. `N` is the number of candidates that the families read. It comes first, before any other line |
| `NOT SEARCHED: <family>: <why>` | A family could not read its source |
| `STALE: <Obj>.<Field> showed "<ui>" until a reload, then "<api>" as the record holds [verified]` | The page was out of date. A reload corrected it |
| `NOT STALE: <Obj>.<Field> still shows "<shown>" after a reload while the record holds "<api>" [verified]` | The page and the record still do not agree after a reload |

The same line from two checks prints one time.

### Turn it off

`sf_start` `explain: false` turns explain off for the session. Each FAIL of `sf_scenario` `end` then has no `explain`
field. Explain is on by default. A restart of the session on the same org that does not give `explain` keeps the last
value. Use the switch to compare the same failures with explain and without it. `replay` has no switch.

### What it does not do

- It does not change a verdict, and it does not make a FAIL into a PASS.
- It does not fix the org or the code, and it does not deploy.
- It does not prove a cause. A `CAUSE` line is a prediction from metadata.
- It gives no validation rule cause for a message that no active rule holds word for word, for example a message from
  a trigger `addError` or a message that Apex computes at run time.

### Measured

12 seeded cases on a new scratch org, keyed before any run. 6 cases have a direct cause: 3 field writers (two
flows and a trigger), 1 validation rule and 2 required fields. 3 cases have a validation rule that is harder to match,
for example a repo copy of the rule with a message that is different from the org. 3 cases have no correct cause: two
rules with one message, a trigger `addError` beside a decoy rule, and a message that Apex computes. Explain was right
on 12 of 12, with 0 wrong causes and 0 misses. Each case ran one time with explain and one time without it, and the
12 verdicts were the same. Limits: one run for each case with explain and one without, one scenario in each run, and
cases written for the test, not taken from real orgs.

## Verify a metadata change with no browser

`verify` checks a validation rule, a field required on a form, or an Apex call, as a persona, with no browser and no model. A
check file kept in your project says what each requirement expects. `verify` reads the diff, runs the checks that
cover what changed, and exits 0 on a pass, 1 on a failure, 2 on bad usage or an org it could not read.
Give `--org` an admin's alias: `verify` and `sf_preflight` read the org as an admin, because the user's own access
hides objects and apps. When the alias's user does not have View All Data, `verify` exits 2 with `NOT_ADMIN_ALIAS`
and `sf_preflight` stops with the same code.

```
node path/to/sf-tester/src/cli.js verify --org my-scratch --checks verify-checks.json --since origin/main
```

The line before the last line shows where the time of the run went, in milliseconds:

```
time: connect 812 ms, diff 40 ms, generate 6 ms, validate 11920 ms (queue 1000 ms, deploy 6000 ms, tests 4000 ms), report 1 ms, total 12790 ms
```

`diff` shows only with `--since`. `generate` and `validate` show only when a `record`, `apex` or `flow` check deploys a
validate. A `flow` check that verify hands off to the browser deploys none. The
three times in brackets are from the deploy result of the org: the wait before the deploy started, the deploy, and the
test run. The dates of the org are to the second, so the wait and the deploy are correct to about one second, and a deploy shorter
than that can show `0 ms`. They do not show when the deploy result has no dates. `report`
includes the write of the `--junit` file. `total` is the full run, and it also includes the time that no stage names,
for example the load of the check file and the reads of a `pageRequired` check.

`covers` says which changed item, or which item of a page map, a check answers for. A check file always needs it. A check
written in the `checks` of `sf_verify_checks`, in a call with no `since` and no `items`, needs it only when the run
reads it: a `record` check, an `apex` check, and a `classAccess` check with no `class`. On the other kinds, such a call
ignores `covers`, but a `flow` or `flowAccess` check that gives it must name its own flow there. Add `covers` before you
keep such a check in a check file.

- **`record` checks** (validation rules, fields required at field level) become one generated Apex test, run by a
  check-only `sf project deploy validate --test-level RunSpecifiedTests`. The test makes the persona user from
  `{ profile, permissionSets }`, saves each case as that user and asserts saved or rejected, and the error text.
  Nothing stays in the org. With `--since`, the changed validation rules and fields go into the same validate, and so do the changed autolaunched flows and the changed record-triggered flows that fire on create, whether or not a `flow` check runs them (a screen, scheduled or update-only flow stays out), so the check
  tests the branch before anything deploys; without it, the checks test the org as it is. Each check needs a case that saves and a case that does not, with its error text.
  Three limits. The test only inserts, so a rule whose formula reads `ISNEW`, `ISCHANGED` or `PRIORVALUE` is tried on one
  branch only, and the result notes `insert only`. A changed class goes into the validate with the branch's tests that
  name it, and a failing one of those tests is an ERROR row of its own (`carried test failed:`), which fails the verify
  run. A permission set file goes into the validate only when the persona of a selected `grants` object or field
  check names that set. A group that the persona names goes in with its own file and its member sets, and the test
  recalculates the group (`Test.calculatePermissionSetGroup`). The test assigns a session-based group as a group too,
  not as the group's own set. Other changed sets stay out, because a set can refer to
  a tab, an app or an object that the validate does not carry. If a carried set or group fails the validate, verify
  runs the validate one more time without the carried files. The other checks keep the second result, and each
  `grants` row of that persona is an ERROR that names the set and the deploy error. A persona whose own sets did not
  fail keeps its result, from the org's copy of its sets, and the row says so. A set that the branch deletes stays out. If a changed class, rule, field or flow is
  deleted after the run reads the diff, each of these checks is an ERROR that names it, because the org's old copy could answer for it. A rule, field or flow that moves gives the same ERROR. A `record` persona has the grants of the org, except
  for a set that a `grants` check also names. A PASS ends with `not checked:` and what `runAs` cannot see: Apex class access, the page layer, real records and
  their sharing, and the role and groups of a real user. An `apex` PASS adds that `runAs` ignores class access, so
  pair it with a `classAccess` check. A `flow` PASS adds flow access.
  A save error in a FAIL line starts with its status code and ends with its fields, when it has fields, for example
  `INSUFFICIENT_ACCESS_OR_READONLY: <message> [Field__c]`. An expected error still matches on the message only.
- **`pageRequired` checks** read which layout the persona gets for the record type (`ProfileLayout`), then the
  layout, or a FlexiPage the check names, from the branch's file, else from the org. They save nothing: a field
  required only on a layout is enforced only by the UI. An object with active record types needs one named, and a
  record type the object lacks is an ERROR, an inactive one is an ERROR, and `Master` is always valid.
  A check with no `flexiPage` reads the layout only, and a Dynamic Forms page can differ from the layout. A field that
  is required on its own definition is required on each form, thus the check answers from the definition when the layout
  holds the field. If that check names an `app` that the persona cannot open, it is an ERROR. In all other cases:
  - With no `app`, the line says `not checked: the Lightning page, only the layout was read`. When the project holds a
    record page of the object that places fields, the line names the page. A PASS of the layout is then NEEDS BROWSER:
    give `app`, or `flexiPage` and `app`. A FAIL of the layout stays a FAIL.
  - With `app`, the check finds the page that the persona gets in that app before it gives a PASS or a FAIL of the
    layout. A page that places fields is NEEDS BROWSER, and the line gives its name. A page that places no fields, or the
    standard page, gives the PASS or the FAIL of the layout, and the line names the page in place of `not checked:`. An
    app that does not exist, or that the persona cannot open, is an ERROR. With no `recordType` on an object with active
    record types, the check finds the page for each record type.

  The check finds a layout file on
  the branch by its name in any case, also when the file name has escaped characters (`%28` for a bracket).
  On a `flexiPage`, the check reads each copy of the field, with its visibility rule and the rules of its containers.
  The line is NEEDS BROWSER when a required copy has such a rule, or when only some of the copies are required. A field
  that is required at field level is required on each copy, so the check answers from the field.
  A layout or a page holds a compound field (`Name`, `MailingAddress`), not its parts. Thus the check reads a part that
  is not on the form through its compound field, and the detail says so. Required on `Name` applies to `LastName` only.
  For a part of a different compound field that is required, the line is NEEDS BROWSER, because the form does not say
  which part is required. A name part on Account is NEEDS BROWSER too, because only a person account has it.
  A check that names a `flexiPage` must also name the `app`, or it is `BAD_CHECK`, because the app decides which page the persona
  gets. The check finds the persona's page in that app as a `componentVisible` check does. When that page is not the
  named `flexiPage`, the check is an ERROR that names the two pages. When the persona cannot open the app, the check is
  an ERROR that names the persona and the app, read as for a `componentVisible` check. An app that is not on the branch or in the org is
  an ERROR. When the app gives no page for the persona, the default page of the object decides. The org gives that
  default only for a custom object, so for a standard object its file must be on the branch, else the check is an ERROR.
  A PASS is NEEDS BROWSER, and the line names the set or group, when only a session-based set or group gives the
  persona the read of the object, the read of the field or the access to the app. A FAIL stays a FAIL. The check reads the
  access to the object only for a persona with a set or group, and not for a FAIL. When that read fails, a PASS is an
  ERROR that says why, and a NEEDS BROWSER line adds the error. A persona that cannot read the object gets no different answer: use a `grants` check for that.
- **`classAccess` checks** say whether the persona can call an Apex class, which a `record` check cannot see because
  `System.runAs` ignores class access. A permission set file on the branch decides for itself (its `<classAccesses>`
  block), else the org's `SetupEntityAccess` for the profile, the named sets and a group's component sets, less what the
  group's muting set mutes, one permission at a time. A group whose file and sets are not on the branch is read
  through the group's own set, which holds the grants less the muting. The `Type` of that set is `Group`, or `Session`
  for a session-based group. Name the `class`, or leave it out and the classes are the ones the covered LWC bundles import
  with `@salesforce/apex` or `@salesforce/apexContinuation`, in `.js` and `.ts` files; an LWC checks only its entry
  class. The result names the class's API version, as from 67.0 Apex runs in user mode by default. Author Apex on the
  profile or a set reaches every class, as Salesforce Help says; Modify All Data and View All Data are not modelled, as
  no page checked says what they do to class access.
  An expected yes that only a session-based set or group gives is NEEDS BROWSER, and the line names the set or group. An
  unexpected yes from such a source stays a FAIL.
- **`grants` checks** say whether the persona holds a grant. Give an `object` and `expect` with one or more of `read`,
  `create`, `edit` and `delete`; or an `object`, a `field` and `expect` with `read`, `edit` or both; or a `permission`
  (a custom permission or a user permission, with no object) and `expect.held`. Each verb gives one result.
  An object or field check runs in the check-only validate of the `record` checks, so the `time:` line shows a
  `validate`. Each verb is one generated test method. The method makes the persona user, as a `record` check does,
  and reads the object describe and the field describe as that user under `runAs`. Thus the platform gives the
  answer for muting, View All Fields, Modify All Data and View All Data. The branch file of each permission set
  that the persona names is in the same validate, so the answer is for the grants of the branch. With `--since`, only a
  changed set file goes in. A field verb also needs the same verb on
  the object. When the object does not give it, the FAIL names the object verb that is missing.
  A permission check does not deploy. A permission set file on the branch decides for itself, else the org's
  `SetupEntityAccess` or user permission columns for the profile, the named sets and the groups decide, as for
  `classAccess`. When the persona does not hold the permission, the FAIL names the sets that give it: first the sets
  on the branch (`granted by: SfUi_Probe (branch)`), else a maximum of five org sets, custom sets first, with no profile
  and no group (`granted by: ... (org)`). If no set gives it, the FAIL says `no set in the branch or the org grants it`.
  A permission name that is neither a custom permission nor a user permission is an ERROR.
  An object or a field that the org and the validate do not have is an ERROR (`SETUP: object not found`, `SETUP:
  field not found`). A profile or a set that the test cannot find is an ERROR too.
  Each PASS says that it proves the grant, not that a save succeeds: a save that a validation rule, a trigger or a
  flow stops still has the grant. An object or field PASS ends with `not checked:` and the items that `runAs` cannot
  see: a save, Apex class access, the page layer, record sharing, and the role and groups of a real user. To check what
  a save does, write a `record`, `apex` or `flow` check. A FAIL has no such list.
  A test has no session, so `runAs` cannot activate a session-based set or group. When the persona names one that gives
  the grant, and `runAs` says "no" to an expected yes, the line is NEEDS BROWSER and names it. An expected no stays as it is.
  A permission check gives NEEDS BROWSER for an expected yes that only a session-based set or group gives. In the two
  cases, the grant holds only in a session that activates the set or group. `sf_login_as` runs no login flow, so its
  session can be without it: a "no" there is not a FAIL. An unexpected yes from such a source stays a FAIL.
  A `grants`, `classAccess`, `flowAccess` or `pageRequired` line names only the session-based sets and groups that give an
  access that the check reads. In these lines, `or` between two names means that one of them is sufficient. `and` means
  that the session needs the two. A `componentVisible` line gives a list with commas, which does not say which of them are
  sufficient. A `record`, `apex` or `flow` line names each session-based set
  and group of the persona. A `recordAccess` line does not know which one gives the access. It names each one that the
  user holds, or, for a "no", each of these that the persona names.
  Each PASS and FAIL of a `record`, `apex` or `flow` case is NEEDS BROWSER when the persona names a session-based set or
  group. The test runs without the set or group, so its answer is not the answer of the persona. The line starts with
  what the test got. The same check without the session-based name in the persona gives the PASS or FAIL. The run counts
  the line as "needs browser" and exits 0.
  For each check that runs under `runAs`, a set or group is session-based as its file says only when the validate
  carries that file, else as the org says. When the org has no such set or group, the line is an ERROR.
  A field name or value that a `record` or `flow` case cannot set, and a returned value that JSON cannot serialize, is
  an ERROR (`SETUP:`) for each persona.
  The `controls` key is a `BAD_CHECK` (`controls is no longer read: runAs answers field access`).
  A `grants` check covers `fields`, `customPermissions` and the items that the persona holds: `permissionsets`,
  `permissionsetgroups`, `mutingpermissionsets` and `profiles`. A `fields` key must name the
  check's object and field, and a `customPermissions` key must name the check's `permission`. A `fields` key thus
  never selects an object check. An object check of a persona with no permission sets covers `profiles/<name>`, by the
  file name of the profile. With no key it is a `BAD_CHECK` (`no covers`) with `since` and in a check file, and one
  `BAD_CHECK` stops the whole run.
  With `--since`, a changed profile selects only the checks that cover it. Thus run the other checks of that persona
  again without `--since`. A failure there is part of the change. While the org does not hold a changed profile
  yet, the check is an ERROR (see "What the org answers for" below). A field change
  reads as covered by the grant read alone, but the grant read proves only field-level security. A change to a formula,
  a picklist value or a required setting on that field needs a `record` check.

  ```json
  { "id": "standard-user-case-access", "kind": "grants",
    "requirement": "A Standard User with SfUi_Probe_Read can read and create a Case but cannot delete it",
    "covers": ["permissionsets/SfUi_Probe_Read"],
    "persona": { "profile": "Standard User", "permissionSets": ["SfUi_Probe_Read"] },
    "object": "Case", "expect": { "read": true, "create": true, "delete": false } }
  ```
- **`recordAccess` checks** say whether the persona can read, edit, delete, transfer or share one record, with no
  deploy. Give the `object`, a `match` of one or more fields and values, and `expect` with one or more of `read`,
  `edit`, `delete`, `transfer` and `share` (`share` is full access). The admin query of `match` must find exactly one
  record, else the check is an ERROR that gives the count. The check reads `UserRecordAccess` for an active user with
  the persona's profile and exactly its permission sets: the user `sf_preflight` names, an ERROR when that user does not
  match, or with no named user the persona's `userId` if the check gives one and it matches, else the first match by
  username. When no user matches, the
  check is an ERROR that says so (`NO_PERSONA_USER`): sf-tester does not make the user.
  A session-based permission set or group counts in this match only when the persona names it. If the persona names it,
  the user must hold it. If the user holds one that the persona does not name, the user still matches, because it gives
  no access until a session activates it. An assignment that expired does not count. The answer includes object
  permissions: a persona with no read on the object cannot read the record, whatever the sharing model. The answer
  does not include restriction rules, because
  `UserRecordAccess` does not read them. The detail of each result says so.
  The check then reads the active restriction rules and scoping rules of the org with Tooling, one time for each run.
  When a restriction rule is on the object, a true answer is NEEDS BROWSER: the rule can remove the access. View All
  (for read) or Modify All (for the other verbs), from the user's profile or sets, bypasses the rule, and the answer
  stays. A scoping rule only sets the default records of a list view and does not remove access: the detail names it
  and the answer stays. When the user cannot read the rules (Tooling 400 `INVALID_TYPE`), the detail says
  `restriction rules not read: can apply`, and a true answer is NEEDS BROWSER. A restriction rule does not change a
  false answer.
  For a NEEDS BROWSER line about `read`, or when a restriction rule can remove `read` for this user, first read
  `/ui-api/records/<id>?layoutTypes=Full&modes=View` with `sf_api` `as=user`. A 403 is no access, for each verb. When
  the line names a session-based set or group, a 403 is not final: it is no access in that session only. A record in
  the response answers `read` only. For the other verbs, open the record page as the user and look for its own
  action: Edit, Delete, Change Owner (`transfer`) or Sharing (`share`). A page layout can leave out an action that the
  user has, thus a missing action alone is not an answer.
  An expected true answer is also NEEDS BROWSER when the user holds a session-based permission set or group: it gives
  access only in a session that activates it. `sf_login_as` runs no login flow, so its session can be without the set
  or group: a "no" there is not a FAIL.
  When `UserRecordAccess` says "no" to an expected yes, the line is NEEDS BROWSER if the persona names a session-based
  set or group that the user holds. The check does not read what the set or group grants. If the user also holds a
  regular set or group with that name, the name is the regular one. If the persona names no session-based one, the line
  is a FAIL. An expected no stays as it is. `sf_preflight` asks about the user, thus each session-based set or group
  that the user holds counts.
  Sharing that an async job writes, for example a sharing rule recalculation, can be late. With `timeoutMs` (a maximum of
  120000), the check reads the answer again each 500 ms. When `expect` has only true values, the check stops at the first
  answer that agrees. When `expect` has a false value, the check reads until the time ends and the last answer decides,
  because a late share can still arrive. Thus the example below always takes 30 s, unless the read fails. The checks
  with `timeoutMs` wait at the same time, thus a run waits for the longest one, not for the sum. Without
  `timeoutMs`, the check reads one time. The check reads the org's sharing, not the branch's. With `--since`, when a covered sharing
  rule or object file changed, the check compares the branch file with the org. It also
  compares each covered sharing rule or object file that is an item given in `items`, when the project has the file. For
  a sharing rule file, it compares the names of the rules, read with `readMetadata`, and each value that a rule in the branch file sets. It does not
  compare a label or a description, or a value that only the org sets. For an object file, it compares only
  `sharingModel` and `externalSharingModel` with `InternalSharingModel` and `ExternalSharingModel` of
  `EntityDefinition`. While they are different, the check is an ERROR that names the item, for example
  `sharingRules/<Object>`: deploy the sharing change, then run the check again. A deploy does not remove a sharing
  rule, thus when the org has a rule that the branch file does not have, the ERROR names that rule: a destructive
  deploy removes it. An item given in `items` is no change, thus its ERROR says only that the project and the org
  differ: retrieve or deploy, then run the check again. Without `--since` and `--items`, the check does not compare. A `recordAccess`
  check covers `sharingRules/<Object>`, the object's own file, `objects/<Object>/<Object>`, and
  `restrictionRules/<Rule>`, for its own object only.
  A changed sharing rule or object file is an item only where a `recordAccess` check reads it.

  ```json
  { "id": "private-shared-read", "kind": "recordAccess",
    "requirement": "A Probe Private user can read a shared SF UI Private record and cannot edit it",
    "covers": ["sharingRules/SfUiPrivate__c"],
    "persona": { "profile": "Standard Platform User", "permissionSets": ["SfUi_Probe_Private_Read"] },
    "object": "SfUiPrivate__c", "match": { "Name": "Q4 forecast" },
    "expect": { "read": true, "edit": false }, "timeoutMs": 30000 }
  ```
- **`flowAccess` checks** say whether the persona can run a screen flow, and what the flow can do with the persona's
  data, with no deploy. Give the `flow` (the API name without a namespace) and `expect.run` (true or false). `covers`,
  where it is needed, must hold `flows/<flow>`. The check reads the flow from its file on the branch. When the branch has no file, or the
  `processType` is not `Flow`, the check is an ERROR. The check gives these lines, in this sequence:
  - **The run line** (`<flow> run`). For a restricted flow (`isAdditionalPermissionRequiredToRun` true), the persona
    can run it when a set or the profile enables the flow. A permission set file on the branch decides for itself, with a
    `<flowAccesses>` row that has `<enabled>true`. Else the org's `SetupEntityAccess` rows for the flow decide, as for
    `classAccess`. The persona does not need Run Flows for a restricted flow. For an unrestricted
    flow, the persona needs the Run Flows or the Manage Flow user permission (Help: "Run Flow or Manage Flow"). When
    the persona cannot run the flow and `expect.run` is true, the FAIL names the sets that give access, as for `grants`.
    When only a session-based set or group lets the persona run the flow, an expected yes is NEEDS BROWSER, and the line
    names the set or group. An unexpected yes stays a FAIL. If Run Flows comes only from such a source, the check
    also reads Manage Flow. When a different source gives Manage Flow, the line is a PASS.
    For a restricted flow that only the branch holds, the FAIL names the branch sets that enable it. The check sends
    no query for it. When no branch set enables it, the FAIL says that no branch set grants it and that the org does
    not hold the flow.
    A flow file with no `<status>` is a `Draft` flow, as the Metadata API deploys it. When the `<status>` is not
    `Active`, the check reads the flow's active version in the org. When the org has no active version, no one can run
    the flow, and the check reads no grant. Help (`flow_distribute_internal_action`) says: "The flow must be active. If
    you later deactivate the flow, the action doesn't appear at runtime." The run line is then a FAIL when `expect.run`
    is true and a PASS when it is false, and the detail quotes Help. When the org has an active version, that version
    continues to run after the deploy (measured: a `Draft` or `Obsolete` deploy adds an inactive version and leaves
    the active version as it is), so the branch file does not tell what the persona runs. The check is then an
    ERROR: update the check, or remove it. A branch flow that is `Active` and has no active version in the org is read
    as usual, and the line is `[predicted]`.
  - **The context**, in the detail of the run line, from the flow's `runInMode` (no value is `DefaultMode`):
    - `DefaultMode`: the flow runs in user context when the UI starts it. Object, field and sharing limits apply, and
      restriction rules apply too. A caller in system context runs it in system context.
    - `UserMode`: the flow runs in user context and enforces user permissions, also under a caller in system context.
    - `SystemModeWithSharing`: the flow runs in system context with sharing. The object and field limits of the persona
      do not apply. Sharing applies.
    - `SystemModeWithoutSharing`: the flow runs in system context without sharing. The object, field and sharing limits
      of the persona do not apply.
    - A different value: the detail says that the mode is not known, and the check reads no limits.
  - **The data lines**, for `DefaultMode` and `UserMode` only, and only when the persona can run the flow and
    `expect.run` is true. When the persona cannot run it, the run line says `data not read: the persona cannot run the
    flow`. When `expect.run` is false, the run line is the finding, and the check gives no data line. There is one line
    for each finding in a Get Records, Create Records, Update Records or Delete Records element. A finding about the
    element is named `<flow> <Element>`. A finding about a field is named `<flow> <Element> <object>.<field>`, and a
    filter or sort finding adds `filter`. The store-all finding is named `<flow> <Element> all fields`. An element
    with the name `run` or `screens` adds `element` after its name, for example `<flow> run element`. An element with
    the name `data` keeps its name, because the `<flow> data` line comes only when no element gives a line. Thus each
    line has its own result id:
    - Get Records needs read of its object, and read of each field in its `outputAssignments` and `queriedFields`. A
      missing read is a FAIL: the flow stops with an error. `Id` is always granted for read. On an object that only the
      branch holds, each standard field (not `__c` or `__s`) is granted for read. A Get Records that stores all fields
      and names no `queriedFields` is NEEDS BROWSER.
    - Create Records, Update Records and Delete Records need create, edit or delete of the object. A missing object
      permission is a FAIL: the flow stops with an error (Help: `flow_distribute_context`).
    - A field in the `inputAssignments` of a Create Records or Update Records element that the persona cannot edit is
      NEEDS BROWSER. Help says that "Fields the running user can't edit are inaccessible to the flow", but what the
      flow then does is not measured. A field that is not permissionable needs no field permission, but an Update
      Records element needs the describe to say `updateable`, and a Create Records element needs `createable`. If the
      describe does not, the line is NEEDS BROWSER and names the missing flag. On an object that only the branch
      holds, a standard field (not `__c` or `__s`) in the `inputAssignments` is NEEDS BROWSER: the org does not have
      the object, so the check cannot read the describe flags.
    - A compound field part ends in `__s`, for example `Geo__Latitude__s`. On an object that only the branch holds,
      such a part is NEEDS BROWSER for read, for edit, and as a filter or sort field. The check does not read it.
    - A filter or sort field that the persona cannot read is NEEDS BROWSER, once for each field. This is not measured.
    - An element whose object comes from a variable is NEEDS BROWSER. An object that is not in the org or on the
      branch is an ERROR that names it. A field that the org does not have, with no branch set row for it, is an ERROR.
    - When only a session-based set or group gives the persona access that an element needs, the element is NEEDS
      BROWSER. The line names the object, the fields, and the set or group. When a different source gives the same
      access, there is no such line. A FAIL stays a FAIL.
    - When no element gives a line, one PASS line (`<flow> data`) says that each object and field is granted. It also
      says that a Get Records leaves out the records that the persona cannot see, restriction rules included. When the
      flow has no data element, the PASS line says that the check read no grant, and that subflows and actions are not
      read.
  - **The screens line** (`<flow> screens`) is NEEDS BROWSER: a browser test must check what the screens show and
    save. The check gives it only when the persona can run the flow and `expect.run` is true.

  The field reads use the permission rows of the persona's profile, sets and groups: a field that is not
  permissionable is granted, and View All Fields gives read. A `flowAccess` check covers `flows`, `permissionsets` and `fields` keys. A `flows` key must name its
  own flow, and a `permissionsets` key must be one of the persona's sets. A `fields` key counts only when a data
  element on that object in a user-context flow names the field, and the flow file has the `Active` status. On a
  check with `expect.run` false, it never counts.

  ```json
  { "id": "nokind-runs-access-flow", "kind": "flowAccess",
    "requirement": "A Probe NoKind user can run the Access Flow",
    "covers": ["flows/SfUi_Access_Flow", "permissionsets/SfUi_Probe_Flow_Access"],
    "persona": { "profile": "Standard Platform User", "permissionSets": ["SfUi_Probe_NoKind", "SfUi_Probe_Flow_Access"] },
    "flow": "SfUi_Access_Flow", "expect": { "run": true } }
  ```

  Measured on a scratch org on 2026-12-02, with one persona (n=1) and a `DefaultMode` flow that a quick action
  started:
  - A persona with flow access ran a restricted flow without Run Flows. A persona without Run Flows did not see the
    unrestricted flow actions.
  - A Get Records of a field that the persona cannot read stopped the flow with an error (`No such column`), in two runs. The flow
    did not continue with an empty value. The same Get Records of a readable field ran without an error.
  - A restriction rule removed a record from a Get Records. The flow continued with an empty value and showed no error.

  Limits of a `flowAccess` check:
  - The only launch surface that was measured is a quick action. A direct link, a flow component on a Lightning page,
    `UserMode` and the system modes are not measured. The context sentences for those come from Salesforce Help.
  - An Update Records or Create Records field that the persona cannot edit is not measured, so the check sends it to
    the browser. A filter or sort field that the persona cannot read is not measured either.
  - A profile file on the branch is not read. The org's profile decides, as for `grants` and `classAccess`.
  - A muting permission set's `SetupEntityAccess` row for a flow is read as muting the flow. This is not verified on an
    org.
  - The check does not start the flow, and it does not read screens, subflows, Apex actions or decisions.

  Note: no sf-tester tool opens a `/flow/<name>` URL. A browser test of a screen flow starts the flow from a quick
  action or from a component on a page.
- **`apex` checks** call Apex as the persona. You write only `act`, a snippet of Apex that ends in `return` and reads
  the case's `input` map; code generates the call under `System.runAs`, records the return or the exception, and writes
  the asserts from each case's `expect`: `returns` (any JSON value, compared after a JSON round trip) or `throws` (text the
  message contains). An `AuraHandledException` built with a message returns "Script-thrown exception" from `getMessage()` unless the code also calls `setMessage`, so match what `getMessage()` returns. An `act` with `System.assert`, `Assert.` or `Test.` is BAD_CHECK, and the cases need one that returns and one
  that throws. The cases run in the same generated class and validate as `record` checks; with `--since` the changed
  classes the check covers go into it, so the branch's code runs. Each covered class that the `act` names and that has an `@AuraEnabled` method also gets a
  generated `classAccess` check for the persona, unless a `classAccess` check that runs already expects access true for that class and persona; a slash in a check id or a case name is BAD_CHECK, as result ids use it. `input` takes plain values and dates, no lists or objects, and a number in
  `expect.returns` equals the returned number whatever its type or scale (`2` equals `2.0`). The generated class deploys at the org's latest API version, read when `verify` connects. From 67.0 Apex runs in user context by default, so plain DML and SOQL in an `act` enforce the persona's object permissions and FLS under `System.runAs`; at 66.0 they did not (measured on a scratch org: a persona without create inserted a record, and one without FLS read the field). Code the `act` calls runs at its own class's API version, as it does for the real user. The whole `act` runs as the persona, and sf-tester does not set data up for it: write any setup the persona must not be checked on in system mode yourself (`insert as system rec;`, `update as system rec;`, `[SELECT ... WITH SYSTEM_MODE]`), or a refused setup step reads as a failed requirement. Screen flows are not covered.
- **`flow` checks** run a flow as a persona with no browser. Name the `flow` (an API name, and `covers`, where it is needed, must hold `flows/<name>`, also for a flow in a subfolder of `flows/`; add
  `classes/<Invocable>` for an invocable it calls) and give cases: `input` and `expect` of `returns` or `throws`, as for `apex`.
  `verify` reads the flow's kind from its file on the branch and generates the Apex, so you write no `act`. An **autolaunched**
  flow is started with `Flow.Interview.createInterview(name, input).start()` (`createInterview(namespace, name, input)` when the project has a namespace), and `expect.returns` is an object of output
  variable names to values. A flow that works on a record gives the case `record` (field values; the check names the `object`):
  `verify` makes it in system mode, passes its id as the input `recordId`, and `expect.record` names the fields to read back. A **record-triggered** flow on create (before or after save, `Create` or `CreateAndUpdate`) is fired by
  saving a record built from `input` (field names to values) as the persona, and `expect.returns` names the fields read back
  after the save; a Custom Error or a flow fault is a `throws`. Anything else hands off with its reason, as for a UNKNOWN
  visibility rule: a **screen flow** (Salesforce refuses `start()`: "Start can't be called on a flow with the process type Screen Flow."),
  a flow that fires on update or delete only, a scheduled, platform-event or orchestration flow, and any flow with an asynchronous or scheduled path or a Wait element, whose work runs after the transaction the case ends in. A hand-off prints `NEEDS BROWSER`,
  exits 0, is skipped in JUnit and is counted as `needs browser N`, never as passed. A check on a flow that `verify` hands off, such as a
  screen flow, needs no cases: leave `cases` out or give `[]`; cases it does give are checked as below, so one case alone is a bad check. Any other flow check needs two or more cases whose `expect`
  differ (key order is not a difference), and one of them must expect a `throws` or a value that is not null, so the cases are not all null. That does not prove the flow fired: a value the save produces anyway, such as an echoed input or a field default, passes whether the flow ran or not, as does a case that expects null. The cases run in the `apex` validate, so they need API 67.0 too, and a
  changed flow goes in that validate's payload, which makes it test the branch's flow: its `status` must be `Active` on the branch,
  or the check is an ERROR, because a validate tests only an Active flow for a persona and the org's old version would answer.
  Measured on a scratch org at API 68.0: Apex runs a flow
  with system access, so the persona's object, field and flow access do not limit the flow, only the DML that fires a
  record-triggered one; an autolaunched result says so in its detail, and a "persona is denied" case cannot be written for
  one. A validate runs no flow tests (`sf flow run test` and `sf logic run test --test-category Flow` run them against the
  deployed version only, as the admin, and return no failure message), so `verify` does not use them.

  ```json
  { "id": "stamp-flow", "kind": "flow", "requirement": "The flow stamps the text it is given onto the item",
    "covers": ["flows/S4Fix_Auto_Flow", "classes/S4Fix_Stamp"], "object": "S4Fix_Item__c",
    "persona": { "profile": "Standard Platform User", "permissionSets": ["S4Fix_Access"] },
    "flow": "S4Fix_Auto_Flow",
    "cases": [
      { "name": "stamps", "input": { "text": "a" }, "record": { "Name": "i" }, "expect": { "record": { "Result__c": "stamped:a" } } },
      { "name": "blank is refused", "input": { "text": "" }, "record": { "Name": "i" }, "expect": { "throws": "Text is required" } } ] }
  ```
- **`componentVisible` checks** say whether a component, a dynamic action or a field placed on a FlexiPage shows for the
  persona in a record state. The check names the `object`, the `app`, the `flexiPage`, and the target: a `component` (its componentName
  or identifier), that component plus an `action` (one of a highlights panel's dynamic actions), or a `field` (a field placed
  on the page; it takes no component or action). Cases give a `record` (and optionally `user`, `formFactor`, or a
  `customPermissions` or `standardPermissions` what-if, matched to the rule's name in any case) and `expect.visible`. It
  evaluates the target's visibility rule and its containers' rules (a tab, a section) over `{!Record.x}`, `{!$User.x}`,
  `{!$Permission.CustomPermission.x}`, `{!$Permission.StandardPermission.x}` and `{!$Client.FormFactor}`; the persona's
  permissions are read as for `classAccess`.
  The persona's access decides first, read from the org's object, field and permission set grants as for a `pageRequired`
  check: a persona with no read on the object sees nothing, a field target the persona cannot read is hidden, and a
  `{!Record.x}` the persona cannot read counts as null in a rule. Measured on a scratch org against the rendered page, for
  an action's rule, a field's rule, a component's rule and the rule of a tab with a component in it (a tab's rule counts as calibrated whatever the tab holds): a rule on such a field is
  hidden when it needs the value (`EQUAL High`) and shown when it holds for null (`NE zzz`, `EQUAL` empty). Salesforce Help
  says the criteria of a component visibility filter on a field the user cannot access evaluate to false; the org did not
  do that. `test/visible-org.test.js` scores the evaluator against the rendered gate page for five personas, seven record
  states and nine targets, and prints `checked 270, matched 270, unknown 0`; it fails if any cell is UNKNOWN. So an administrator with no FLS on the field loses the action. A rule of any other kind (a tab or section holding
  a field or an action) that reads such a field gives `UNKNOWN`, as it was not measured. A field that is in no describe and
  not in the org's custom field list, a `{!Record.a.b}` path across objects, or an object that no permission set holds a row
  for (Task, Event, User) is not decided and gives `UNKNOWN`. Modify All Data or View All Data, from the profile, a set or a
  group, gives the read of each object, as for a `pageRequired` check, also when no row gives it.
  The `app` is required (a check without it is `BAD_CHECK`). The
  persona's record page in that app is resolved from the persona's Profile as the org names it, for the `recordType` the
  check names; an object with active record types needs one named, and a record type the object lacks is an ERROR, an inactive one is an ERROR, and `Master` is always valid. When the page is not the named `flexiPage`, the check is an
  ERROR naming both pages.
  The persona must also open the `app`. When its profile and permission sets give no visibility of the app, each case is
  an ERROR that names the persona and the app, not a PASS or a FAIL. The visibility comes from a branch set's
  `applicationVisibilities`, else from the org's `TabSet` setup entity access rows (the profile's own set included), named
  through `AppMenuItem`. A console app also needs the Lightning Console User permission
  (`PermissionsLightningConsoleAllowedForUser`), from a branch set's `userPermissions`, else the org's sets; without it
  each case is an ERROR that names the console app. Whether the app is a console app comes from the branch app file's
  `navType` (`Console`; a custom app file with no `navType` is standard, a `standard__` file with none asks the org), else
  from the org's `AppDefinition` `NavType`. The `TabSet`
  rows over-predict standard apps: on a scratch org they gave Standard User 4 standard Lightning apps that the user cannot
  open (measured 2026-12-02), so a check on a standard app can pass for a persona that cannot open it. Not read: a profile
  file on the branch, so a profile change to app visibility counts only after it is deployed.
  A session-based set or group can give the object read, a field read, a permission that a rule names, the access to the
  app or Lightning Console User. The check then evaluates each case for each combination of these sets and groups. A PASS
  is NEEDS BROWSER when one of these answers is different. This applies to a component that shows and to a component that
  does not show. The line names the sets and groups that can change the answer. It does not say which of them are
  sufficient. With more than 10 of these sets and groups, the check does not try the combinations: each PASS is NEEDS
  BROWSER, and the line names them all. A FAIL stays a FAIL. An `UNKNOWN` line names them too, and says what a session
  without them can show.
  Two record Ids are equal when they name one record, in the form of 15 or 18 characters. Two values of 15 characters that
  differ only in case are `UNKNOWN`, because they can be two records or one text code. A value is read as an Id when it has 15 or 18 letters and digits, with 4 digits
  or more. This is not measured against the rendered page.
  `UNKNOWN` comes from a value the case does not give, an operator other than EQUAL, NE, GT, GE, LT, LE and CONTAINS, a
  comparison that differs only in case, two different texts that read as one number (`'01234'` and `1234`), text a field holds
  compared with `GT`, `GE`, `LT` or `LE`, `AND` mixed with
  `OR` with no parentheses, or a malformed token. It is a hand-off, not a failure: it prints `NEEDS BROWSER` (with the
  optional `handoff` text, on the check or on a case, naming the route or Jest test that owns it), exits 0, is skipped in
  JUnit and is counted as `needs browser N`, never as passed. A missing component, action or field, or a bad check file, is
  still an ERROR. `AND` and `OR` still decide when one side settles them. Each check needs a case that shows. It needs
  a case that hides too when the target has a rule on each placement (its own, its action's or a container's); without
  one, the check is an ERROR that names the rule. A target with no rule hides only when the persona cannot read it, so
  its check can run on one case that shows.
  Not measured against the rendered page: operators other than those the fixture rules use, a persona that holds the
  permission only through a muting set, and a record type's field visibility.
  A component placed on the branch with `--since` is selected by a change to its LWC bundle, or to a custom permission that
  bundle imports with `@salesforce/customPermission`; the check's detail lists the bundle's gates. The gates hide blocks
  inside the component, not the component, so the verdict is still the page's rules. Only `c:` and the project's own
  namespace name a local bundle. The change selects the check and covers the bundle unless the bundle imports Apex, which
  stays `UNCOVERED` until a `classAccess` check covers it.
- **`verify --matrix`** prints who sees each component the `componentVisible` checks name, grouped by app, record type, page
  and target: every persona of a group's checks against every record state (a second state with a taken name is numbered, `high (2)`), as shown, hidden or UNKNOWN, whatever each check expects. When a session-based set or group can change a shown or hidden answer, the cell adds `(the answer can depend on whether the session activates <set>)`, or `which of <set>, <set> the session activates` for more than one. A persona the org cannot read, or one that cannot open
  the app, is an ERROR line, and the matrix goes on but fails. When the component is an LWC on the branch and is named by its componentName, its
  `@salesforce/customPermission` gates are added per persona if a getter or field is exactly the import (or its negation) read by
  `lwc:if` or `if:true`; blocks that read the permission both ways get a line each. A getter that mixes other values, a method or
  getter that reads the import, or an import no plain directive reads, is `NOT_STATIC` and is left to Jest or a browser; a
  component named by identifier prints that the scan was skipped. `--junit` writes a case per cell (UNKNOWN skipped), a stop signal ends it
  as a failure, `--plan` with `--matrix` is exit 2, and `apex` checks in the file are left out with a note when the org is below API 67.0. Use it to pick which cases are worth a browser.
- **Which record page a persona gets** (`src/page.js`): `resolvePage` reads `profileActionOverrides` and `actionOverrides` of the app and
  the object's, and picks, most specific first: the app's row for the profile and the record's record type (a row with no
  record type matches only a record with none), the app default, the object default. Measured on a scratch org at API 66.0, View, large
  form factor; `test/page-org.test.js` scores it against the rendered page and prints `checked N, matched M`. A profile name that no row
  spells falls through silently, so use the metadata name (`StandardAul` for Standard Platform User). Not measured: other form factors,
  other actions, perm-set-based page assignment.
- **`verify --cascade`** shows what ran, from a real debug log. It deploys nothing: it converts the same payload as
  a plain `verify` (the generated test class and the branch's changed rules, fields and classes, and each changed flow it runs or that fires on create) to metadata format
  and sends it as one check-only validate over SOAP, with a `DebuggingHeader` on the deploy call only (the status polls
  carry none), so the answer brings back the tests' debug log, at most 1 MiB. It then prints a `RAN` line under each `record` and `apex` result: the flows,
  triggers, validation rules (with PASS or FAIL) and classes that ran in that case, or that none did. Its own test class is not in
  that list. When the project has no `namespace`, `verify` reads the org's `NamespacePrefix` to find that class in the log
  (`<prefix>.SfTesterVerifyTest`); when that read fails, it uses no prefix. It runs on any org `verify` runs on, a
  sandbox too, and exits 2 with `--plan` or `--matrix`. It sets no trace flag and no debug level, and writes nothing to the
  org, so it has nothing to clean up: the log comes from the header, and it follows the persona's `runAs` inside the test.
  The tester offers this command as the last step of its report, above any `SETUP NEEDED:` or `BLOCKED:` line, only when it cannot name a FAIL's cause or the run repeats, and never runs a trace itself.
  A run whose tests ran but whose answer holds no log of them gets an ERROR row of its own. A case whose log the platform cut, or whose log never reached its end, is
  marked `PARTIAL`, never complete; a case with no log says `NO LOG`. `replay` refuses the flag. With `--since`, it ends with a `cascade diff:` line against the static map above: what the map named that never ran in any case, and what ran that the map never named (a flow compares by the label the map reads from its file, since the log carries no API name). When two or more flows have one label, the log cannot show which of them ran. The line then names that group in a third part: `ran, the log cannot say which (one label)`. The group can also hold an active flow that the map did not name, if a save can start it: an autolaunched flow or a subflow, but not a screen flow or a scheduled flow. Without `--since` it says the diff needs the map, and with no case that has a log it says the diff did not run. The reader is `src/cascade-log.js`. Setup the test does for the persona (creating the user) runs
  in the same log. The reader takes a log as cut when it holds `MAXIMUM DEBUG LOG SIZE REACHED` or a `*** Skipped N bytes of detailed log` line. Only the second was measured, on 2026-11-11.
- Each kind covers only what it can test: `record` covers `fields` and `validationRules`; `pageRequired` covers
  `layouts`, `flexipages`, `fields` and `recordTypes`; `classAccess` covers `classes` and `lwc`; `apex` covers `classes`; `flow` covers `flows` and `classes`; `grants` covers `fields` and `customPermissions`; `recordAccess` covers `sharingRules`, `objects` and `restrictionRules`; `flowAccess` covers `flows` and `fields`; `componentVisible` covers `flexipages` and `recordTypes`. `pageRequired`, `classAccess`, `grants`, `flowAccess` and `componentVisible` also cover what the persona holds: `permissionsets`, `permissionsetgroups`, `mutingpermissionsets` and `profiles`. For `componentVisible`, a change to its LWC bundle or to a custom permission the bundle imports selects it, and covers them; when the bundle imports Apex, its `lwc` key stays `UNCOVERED`, but a custom permission it imports is still covered by this check.
  Any other cover key is `BAD_CHECK`, and so is a key with an empty part or a key that stops at its type folder (`permissionsets`, `objects/X/fields`). For the keys that follow, the item must also be one that the check reads, or it stays `UNCOVERED`:
  - A `sharingRules` or `objects` key on a `recordAccess` check names the check's `object`.
  - A `fields` key on a `pageRequired` or `grants` check names that check's object and field.
  - A `fields` key on a `flowAccess` check names a field that a data element of its flow names, on that element's
    object. It does not count when `expect.run` is false, or when the flow file's `<status>` is not `Active` (no
    status is `Draft`). It also does not count when the flow's `runInMode` is not `DefaultMode` or `UserMode`. No
    value is `DefaultMode`.
  - A `flows` key on a `flowAccess` check names its `flow`.
  - A `customPermissions` key on a `grants` check names its `permission`.
  - A `permissionsets` key is one of the persona's permission sets, or a set in a group that the persona names.
  - A `permissionsetgroups` key is a group that the persona names. A `mutingpermissionsets` key is a muting set of such
    a group.
  - A `profiles` key is the persona's profile, by its file name. The file name of a standard profile is not its label
    (`Admin` for System Administrator), so the run asks the org for it.
  - A `recordTypes` key (`objects/<Object>/recordTypes/<Name>`) names the check's object and `recordType`. The check
    does not read the picklist values of the record type, and with `--since`, when the record type changed, each line of
    the check says so: `not checked: the picklist values of <item>`.
  - A `restrictionRules` key names a rule on the check's `object`.
  - A `flexipages` key names the check's `flexiPage`. A check with no `flexiPage` reads no `flexipages` key.
  - A `layouts` key on a `pageRequired` check counts only when the check has no `flexiPage`.
  - A `classAccess` check that sets `class` covers that class, and a bundle whose Apex imports are all that class, not
    another class or a bundle with no Apex. A `classAccess` check with no `class` covers the classes that its covered
    bundles import.
  match with the project namespace stripped. Other keys, such as a `record` check's fields, are checked by type only: a key
  may still name an item the check does not read, and it still covers that item. A key of the types above that the
  check does not read covers nothing: `--plan` prints a line `NOTE <check id>: covers <key>, which it does not read, so
  it covers nothing`. `--plan` reads no org. Thus it can print this line for a set in a group or for a
  standard profile, and the line says why. With `--since`, a changed item of that key is `UNCOVERED` (unless another check covers it). A
  `sharingRules`, `objects` or `customPermissions` item, a class with no `@AuraEnabled` method and a bundle that imports
  no Apex are items only where a check reads or selects them, so such an item goes to the `not checkable yet:` line instead.
- In a project whose `sfdx-project.json` sets a `namespace`, a custom object name with no prefix that the org does
  not find is read again with the project's prefix (`Obj__c` as `<ns>__Obj__c`). The kinds that read the object's
  describe do this. A `recordAccess` match field is its own name, else the project's prefixed name, never the name of
  another package. A `record` check, and the `object` of a `flow` check, use the object name as written.
- A permission set or group name without a prefix matches a set with no prefix, or one in the project's namespace.
  When none exists, the error lists the managed sets and groups of that name, muting sets left out (`did you mean
  pkg__Foo?`); name one to use it. A group that exists but holds no grant-giving set grants nothing. A muting set
  named directly is not found, and the error says it is a muting set. A group whose file and sets are not on the branch gives
  an answer only when its `Status` is `Updated`. With a different status, the group's own set is not recalculated, so
  the check is an ERROR that names the status, for each kind that reads the group. The same rule applies to a
  session-based group.
  Measured on a scratch org on 2026-12-01: in the group's own set, a muted object or field permission has no row, a
  muted user permission is a `false` column, and a permission that the muting set does not name stays. A muting set
  cannot take Read alone. An object row that mutes only Read does not deploy ("To mute Read, first mute Create, Edit,
  Delete, View All Records, and Modify All Records."). A field row that mutes only `readable` deploys, but the org
  stores no row for it, and the group keeps Read and Edit of the field. Thus a field row in a branch muting set takes
  Read away only when it mutes `readable` and `editable`. A row that mutes only `editable` takes Edit only: this is
  not measured.
- `--since <ref>` counts these files as changed: the commits from the merge base of `<ref>` and `HEAD`, the edits that
  are not committed, and the new files that git does not track or ignore. A renamed file counts under its two names.
  `replay --since` uses the same list. A ref that starts with `-` is bad usage, and the run exits 2.
- `verify` ignores a part of a metadata file that is in an XML comment, so a grant or a rule in a comment does not count.
  A deploy payload keeps the file as it is.
- With `--since`, a changed file maps to an item by its path in a package directory of `sfdx-project.json`: under
  `main/default/`, under `<folder>/main/default/`, or straight under the package directory. The item key is that path
  less `main/default/` (or `<folder>/main/default/`) and its `.cls`, `.trigger` or `.<type>-meta.xml` suffix, so
  `force-app/sales/main/default/classes/Foo.cls` is `classes/Foo` and `.../fields/Bar__c.field-meta.xml` is `.../fields/Bar__c`. The package directory is found in any case on every platform; `main/default` in lower case only. A file
  under a deeper folder, or under `Main/Default/`, keeps that folder in its key, which is no supported type, so the
  `not checkable yet:` line lists it with the other changed items `verify` does not check. A file outside every
  package directory is not an item, and that line does not list it. A package directory of `.` (or `./`) holds every
  file of the project, so that line also lists a changed file that is not metadata (`README.md`, `package.json`); where
  a file is under more than one package directory, the longest one names its item.
- **What the org answers for.** No check answers from the branch file of a profile or of a restriction rule, and no
  run deploys one. The answer is from the org's copy. A muting set is the same for an object or field `grants` check.
  With `--since`, when such an item changed, the run reads the org's copy one time with `readMetadata`, and compares it
  with the branch file. While they are different, each check that covers the item is an ERROR, and the run exits 1:
  `<item> on the branch differs from the org: deploy the change, then run again`. The run does the same for an item given
  in `items`, when the project has its file. That ERROR is `<item>: the project and the org differ: retrieve or deploy,
  then run again`. When they agree, the check gives its
  usual answer. The order of the entries, white space, the case of a name and the project's own namespace prefix are no
  difference.
  - A profile: only the entries that the branch file lists are compared, because a profile file can be partial. An entry
    that you remove from the file is thus no difference, and the check answers with the entry that the org holds. To take
    a grant away, set it to `false`. An entry that is off, and that the org does not list, is no difference.
  - A muting set: an entry that only the org has is also a difference, because the file is the whole set. A mute of
    `readable` alone is not compared, because the org keeps no row for it.
  - A restriction rule: the label, the description and the version are not compared.
- A changed validation rule, field, record type, layout, FlexiPage, permission set, permission set group, muting set, profile, restriction rule, class, LWC bundle or flow that no check covers is `UNCOVERED`, which fails the run, so a gap
  no check claims is never silent. A class is checkable when it has an `@AuraEnabled` method, a bundle when it imports Apex, or when a check
  covers it; a deleted class or bundle no check covers is not checkable. A class in a subfolder is keyed with it
  (`classes/services/Foo`). A flow or a trigger in a subfolder of `flows/` or `triggers/` is keyed by its name only (`flows/Foo`, `triggers/Foo`), because its API name is unique. A trigger's source and its meta file are one item. The cascade map also finds triggers and record-triggered flows in subfolders. It reads a link to a file, and it does not follow a link to a folder. The class and flow lookups of `verify` do the same, and they skip a dead link. `--plan` lists each changed item with the checks that cover it and runs nothing.
- With `--since`, each changed LWC bundle or class also prints its cascade, one `cascade a > b > c` line per link: the Apex
  the bundle imports, the objects that Apex inserts, updates, upserts, deletes or merges, and each of those objects' active
  validation rules, triggers and record-triggered flows. The map reads branch source only, so `--plan` needs no org. An item
  no check covers ends `GAP`. The count line, `cascade: N reachable, M gaps`, comes after the links, and any `NOTE cascade` lines
  come after it. A gap is a note and never changes the exit
  code, nor does anything else the map prints. A changed `@IsTest` class, or a class the branch deletes, starts no map.
- What the map reads: a regex reader, not a parser. It reads the whole imported class, not only the method the bundle calls,
  so a write in a method the bundle never reaches still counts. It also reads the classes that class calls, one level deep,
  for their own writes. A variable name keeps every type it has anywhere in the class, so a name reused in two methods can
  report a write that one of them does not make. Reads (`SELECT`) start nothing and are not listed, and a closing `UPDATE TRACKING` or `UPDATE VIEWSTAT` clause of a query is not a DML.
- Limits that print `NOTE cascade limit`: dynamic Apex (`Database.query`, `newSObject`, `Schema.getGlobalDescribe`); DML on a
  generic `SObject` or `Object`, or on a variable the reader cannot type; an imported class that is not in the project
  (managed or missing); a written object from a managed package, whose automation is not in this source; and a helper that
  calls a third project class, which is not followed (`classes/Helper calls classes/Deep, not followed`). Limits only
  documented, with no note: workflow rules, duplicate rules and roll-ups are not mapped, and neither are flows that are not
  record-triggered.
- With `--org`, the run also reads `MetadataComponentDependency` (Tooling API, Beta, at most 2,000 rows) and compares it
  with the links, printing `NOTE cascade MetadataComponentDependency` lines: how many links agree, each link the table lacks,
  and each row from a mapped class or bundle to a class or object the map did not draw. The table refuses a `WHERE` on a component name, so the run first looks
  up the Ids of the components in the map (a few small queries) and asks the table for those Ids only. A validation rule is
  tied to a field and not to its object, so a rule agrees through any `CustomField` row. A flow is named by its label. A write to a standard
  object is a `StandardEntity` link, and to `User` a `User` link. Only `Contact` is measured, in a scratch org; the other
  standard objects are inferred from it. When the table returns 2,000 rows it may be cut, so the count line says so and the
  run prints no "has no" line for a link. A failed read is one note. The cross-check never changes the map or the exit code.
- The last line counts: `changed N, covered M, uncovered K, ran A, passed B, failed C`.
- Each PASS or FAIL line ends with an evidence tag. `[verified]` shows that the org answered the question: a `record`,
  `apex` or `flow` check under `runAs`, a `grants` object or field check under `runAs`, a `grants` permission or
  `classAccess` answer read from the org, and each `recordAccess` line. `[predicted]` shows that a file or metadata
  gave the answer, and the org did not answer yet: a `grants` permission or `classAccess` answer that a branch file gave, each `pageRequired` and `componentVisible` line, and an item that the
  branch deletes. A `componentVisible` line also says that its evaluator matched the rendered page at the tested
  release (checked 270, matched 270). Report a `[predicted]` PASS as predicted, not as verified. ERROR, UNCOVERED and
  NEEDS BROWSER lines have no tag. A `grants` line that is `[verified]` proves the grant, not what the persona can do.
  A `flowAccess` run line is `[verified]` only when two conditions are true. No branch set decides, and the org's active
  version of the flow agrees with the branch file on the restrict flag and on `runInMode`. The detail then says that the org's active version
  matches the branch flow. When the org has no active version, or the two differ, the line is `[predicted]`, and the
  detail names each difference. The `flowAccess` data lines are always `[predicted]`.
- Scratch orgs and sandboxes only: `verify` refuses a production org. It also exits 2 when an `apex` check would run on
  an org below API 67.0, where `System.runAs` enforces neither object permissions nor FLS.
- `verify` and its cascade map read each project file at its real path. When that path is in the benchmark's answer key
  (the key list in `bench/paths.js`, which `agents/guard.js` also uses), `verify` exits 2 and names the file. The check
  occurs at each read, so `verify` also refuses a link that changes after the guard ran. It reads the check file and
  `sfdx-project.json` directly.
- Limits: the layout assignment is read from the org, so a branch that changes a profile's layout assignments is
  checked against the old one. A page check reads the persona's profile, permission sets and permission set groups for
  field read access, a group's muting included, but not record type visibility.

`test/fixture/verify-checks.json` is a worked check file.

### Tested versions

Measured 2026-11-09. A Salesforce release can change what a check proves, so recheck these on each release.

| What | Version | Why it matters |
|---|---|---|
| Org API (scratch org) | 68.0 | The org the probes and the replay ran on |
| Generated `verify` class | the org's latest, 68.0 here | From 67.0 Apex runs in user context, so `runAs` enforces CRUD and FLS |
| REST, Tooling and Metadata reads | pinned 60.0 | A route's hash must not move with each release |
| Salesforce CLI | 2.154.4 | Runs the check-only validate |
| Node | 24.21.0 locally, 24.x in CI | |
| Claude Code CLI | 2.1.319 | Tool search, see Setup |

On a new release, read these pages before you trust a pass:

1. Apex Developer Guide, "Enforce Object and Field Permissions", section "Versioned Behavior Changes": did the user
   context default move?
2. "Using the runAs Method": does `runAs` now check Apex class access or user permissions? Today it does not, so
   `classAccess` reads `SetupEntityAccess`.
3. `AccessLevel.withPermissionSetId`: a developer preview in scratch orgs with `ApexUserModeWithPermset`. If it is
   generally available, a check could test a permission set without making a user.
4. Tooling `UserEntityAccess`: at 68.0 it returned `IsCreatable`, `IsDeletable` and `IsUpdatable` false for a System
   Administrator on Account. Thus `sf_preflight` reads `UserEntityAccess` through the data API, not Tooling, and asks
   only `IsReadable`. Does the Tooling row still disagree?
5. `UserRecordAccess`: does it still ignore restriction rules?
6. "Using Frontdoor.jsp to Bridge an Existing Session Into Salesforce" in Salesforce Help: does `secur/frontdoor.jsp` still take a session id? `sf_start` opens the browser with it. On 2026-12-30 the page gave no end date.
7. "Log In as Another User" in Salesforce Help: can an administrator still log in as any user? `sf_login_as` uses `servlet/servlet.su`. We found that address on no page of the Salesforce documentation, thus it can change with no notice.
8. The release notes of the Salesforce CLI: does the CLI still give an access token that `secur/frontdoor.jsp` takes as a session id? On 2026-12-30 we found no page that says which scopes that token has.

Then run `npm test` with `SF_TESTER_ORG` and `SF_TESTER_USER` (see "Tests") on a scratch org of the new release and
update the table.

Once per Salesforce release, in the preview window, run `.github/workflows/release-preview.yml` by hand. It makes a
new scratch org of the next release (`--release preview`), sets up the fixture, replays every route except
`card-move@kanban`, which needs the one-time Kanban Settings that a new org lacks, and the routes marked `sideEffects`,
which it does not pass `--side-effects` for, and then runs the fixture's Apex tests.

After the replay, the workflow compares the release with the component list in `test/fixture-components/manifest.md`:

- `list-components.js` reads the component reference, the Salesforce Help sitemap, and the page types and quick action
  types of the org. It fails, and names each component that has no row. It also fails when a source gives no component,
  fewer than a whole answer holds, or a line of a shape that it does not know.
  No API lists the components of the App Builder and Flow Builder palettes. The script prints these surfaces as
  `NOT CHECKED`: compare them by hand. The documentation can be behind the release of the org.
- `replayed-rows.js` prints the rows whose route passed, failed or did not run. It also prints the number of driven rows
  that have no saved route. The run says nothing about those rows.

## Replay in CI

A saved route ends in steps that fail on a wrong result, so replaying it is a regression test that needs no model
and spends no tokens. Run it from a checkout of this repo. The package is not published, so `npx sf-tester`
outside this repo would fetch some other package.

```
node path/to/sf-tester/src/cli.js replay --org my-scratch --catalogue my-routes.json --junit replay.xml
```

It replays every `tested` route in the catalogue that `--catalogue` or `SF_TESTER_COMBINATIONS` names. It never
falls back to the fixture routes; to replay those on a fixture scratch org, pass `--catalogue src/combinations.json`.
It prints the catalogue it uses, one line per route, and a count:

```
catalogue /home/me/sf-tester/src/combinations.json
PASS combobox@record-tab 3601ms
FAIL record-picker@sidebar 13459ms step 2 sf_click: NOT_FOUND: 0 options named "sf-ui combo account 4680346"
checked 2, passed 1, failed 1, skipped 0
```

A replay does not run a candidate. When the catalogue holds candidates, a line before the first route, also with
`--plan`, counts them and names the first five. The last line of a run gives the count again. `--only` limits this count, and `--since` does not.
The count does not change the exit code. When no route runs because each one is a candidate, the message says so:

```
2 routes wait for a person to promote (sf_promote_route), not replayed: combobox@modal, checkbox@edit-dialog
checked 2, passed 1, failed 1, skipped 0, 2 routes wait for a person
```

A step that saves a form must change the record. An `sf_save` that is blocked, is in conflict or changes no value fails the
route (`SAVE_BLOCKED`, `SAVE_CONFLICT` or `SAVE_UNCHANGED`). A duplicate alert does not fail the route when the next step is
an `sf_save`. If it is a different step, or there is none, the route fails with `SAVE_BLOCKED`. If no alert shows on a replay,
the first `sf_save` stores the record. Then the second one does not run, and its entry in `steps` says so in `skipped`. See
[Error codes](#error-codes).

A route that cannot run because the test setup is not ready prints `ERROR` and counts as `errored N`: no user with
the persona (`NO_PERSONA_USER`) or a failed user query, an `sf_login_as` or session restart that fails, or a
validity check that threw. `--junit` writes it as an `<error>`, not a `<failure>`, because the defect is not in the
product. It still fails the run. These stay `FAIL`, because the change under test can cause them: a placeholder record the
org refuses, and a restart or `sf_login_as` that cannot open the route's app (`APP_UNAVAILABLE`). A failed route whose
rerun stops before the route keeps its first failure, and its line says `rerun could not start`.

`sf-tester --help` or `-h` prints the usage of `replay` and `verify`, and exits 0.
`replay --help` and `verify --help` print the usage of that command. An unknown command exits 2, and the message names
it. Options with no command, and a call with no arguments, print the usage and exit 2. Thus a CI job whose command is an
empty variable fails.

It exits 0 when every route passes, and 1 when a route fails or errors, any route is stale to remap (also when every route is), a
record could not be deleted, a route cleanup failed or the run stopped on an error. It exits 2 on bad usage: no catalogue, an org alias with no
auth here, an org that cannot be read at connect (its auth or its API, as `verify`), or no route run at all for a
reason other than a stale route (an `--only` that matches nothing). A failed route runs once more, on fresh per-route
records and a fresh session: `N passed on rerun` in the count is a flake that passed, and a route that fails twice stays failed. The
line of such a route leads with the failure of the first try, and gives the failure of the rerun after it when the two differ. A
failed `sf_wait` for a toast also names the toasts that showed. A
`sideEffects` route, a refusal before the route (a login, an app, a placeholder record), a route stale to remap, a
route whose validity check threw, a `STALE` failure on a changed page and a run that was stopped get no rerun.
A catalogue entry can have a `cleanup` list of steps. Use it for a change that the route saves through the UI and
removes at its end, for example a list view filter. After each failed try that reached the route, `replay` runs the
cleanup steps in the same session, with the values of that try. This occurs before the rerun and after a failed rerun.
A last cleanup step that finds nothing to undo is not a failure: no filter to remove (`FILTER_NOT_FOUND`), or a field or an owner that already has its initial value (`SAVE_UNCHANGED`, `VALUE_ALREADY_SET` or `OWNER_ALREADY_SET`). But if the try stopped at a save that the
tool could not confirm (`NOT_SAVED`, `OWNER_NOT_CHANGED` or `SAVE_UNCONFIRMED`), these three codes are a failure: that save can still complete. The same result on an earlier
step stops the steps after it, so it is a failure: give a cleanup only one step that can find nothing, as its last
step. A cleanup that fails prints `CLEANUP FAIL route <id> <error>`, and the run exits 1. After a failed cleanup, the
route gets no rerun, and its line says `no rerun: its cleanup failed`. When a rerun stops on one of these three codes and the
first try did not, the first failure stays, and the line says `the rerun proved nothing`: the record already held the values that the first try saved. If the `sf_run_route` call of a try does not
answer, the route can still run, so `replay` does not run the cleanup. It prints `CLEANUP FAIL` for that try.
`replay --since` selects a route by its cleanup steps as well as by its route steps.
`--only <regex>` replays the ids that match. `--app <app>` replays in that Lightning app rather than the alias owner's
last-used one, and a catalogue entry with its own `app` restarts the session in it. After a route fails in its steps, the
next route restarts the browser session in its app or the run's, so a route that failed between two app switches, or
as another user, does not leave the next one there. With no app given, the restart opens the user's last-used app,
which a failed App Launcher switch may have changed: pass `--app` to rule that out. A route marked `sideEffects` is skipped unless you pass
`--side-effects` or set `SF_TESTER_REPLAY_SIDE_EFFECTS=1`. `--values <file>` takes a JSON object of fixed values, for
records you already have; a placeholder given there is not created. Give a record and its name together. A cancelled
job (SIGTERM) finishes the route in hand, deletes what the run made, and exits 143. It creates and deletes records as the
alias owner, through the API. On a production org it prints `production org: <alias>` before it creates any; use a catalogue whose placeholders
name them as test records.

`--since <git-ref>` replays only the routes a change can reach. It reads the commits from the merge base, so a pull
request is measured from where it branched. In a local checkout, it also reads the edits that are not committed and the
new files that git does not ignore. A renamed file counts under both names. It reads every `sfdx-project.json`
in the repo, tracked or new, a project in a subfolder too, and takes each one's package directories under its folder.

- A new or changed catalogue entry selects itself. A changed placeholder selects every route whose `needs` reach it. A changed file that a step names
  (the prototype of `sf_prototype`, the `checksFile` of `sf_verify_checks`) selects the routes with that step. `catalogue` prints its path.
  The path of that file starts at the folder of the catalogue that you gave, as in a replay. Each link on the way to the file counts as the file too: a link that now leads to a different file
  selects the route, and so does a file that is gone and that a link still leads to.
- A changed file under the fixture's `force-app/main/default/`, or under a package directory's `main/default/` (or
  `<folder>/main/default/`), selects the routes that name its component as a whole word: an LWC folder, a flow, a quick
  action, a list view, else its object. A field, validation rule or record type also adds the smoke slice, because
  a new required field can break a route that never names it. A tab or app selects every route that opens or names it
  by its API name or by its label at the merge base, at HEAD or on disk, in any case, so a rename replays the routes it
  breaks. A package file that a route names also adds the smoke slice, since its name is often a generic word
  (Account, All); a fixture file does not.
- Any other file under a package directory, and a changed `sfdx-project.json` or `.forceignore` anywhere, select the
  smoke slice, as `(metadata)` and `(project)` (the fixture's own project files under `test/fixture/` print with no
  tag). Paths match in any case, and a package directory of `.` holds every
  file under its project's folder, which for the top `sfdx-project.json` is the whole repo.
- The smoke slice is the first route of each container without `sideEffects`, about 36. Changes to most files of `src/`, the
  code of `automation-scan/` (`src/` uses it), `package.json`, `.github/workflows`, a permission set or profile, an app
  (every route runs in one), the fixture project outside `force-app`, or a fixture or package file no route names
  select it.
- A tool's own file under `src/` (`list.js`, `form.js`, `nav.js`; the `TOOLS` map in `src/select.js`) also selects the
  routes with a step that file is for, under `tools`: a step of its tool, or any step aimed at a component
  (`lwcApiName`, for `lwc.js`), a modal (`inModal`, for `modal.js`) or an iframe (`frame`, for `layer.js`).
  A change to `drag.js` also selects each layout check that has `expect.to`, because `drag.js` checks the keys of `to`.
  A change to `verify.js` also selects each `sf_open_list` that has no `listView`, because that step asks it
  for the describe of the object.
  A change to `semantics.js` selects each `sf_measure` and each `sf_press` that has `to`. A route that reaches
  the file another way is not selected, and the full replay finds that: through a file that requires it, or by a
  call every step makes (`layer.js` reads the page under each click).
  A file under every route (`act.js`, `session.js`, `server.js`) selects the smoke slice alone.
- A tool's file that no other tool calls (the `ALONE` list in `src/select.js`, for example `drag.js`, `go.js` and
  `verify.js`) selects the routes of its tools without the smoke slice. When no route uses its tool, as for
  `preflight.js`, it selects nothing. A change under `src/explain/` or in `src/select.js` also selects nothing. A route that
  passes does not run that code: `replay` explains a failure only, and `select.js` only chooses the routes.
- Docs and tests outside every package directory select nothing. With a package directory of `.`, a doc or a test
  under that project's folder takes the smoke slice as `(metadata)`, except a file under `test/fixture/` or `src/`,
  which takes it by the rules above and prints with no tag.

A malformed `sfdx-project.json` at the repo top is bad usage: bad JSON, JSON that is not an object, or a
`packageDirectories` that is not a list of entries each with a string `path`. The run exits 2. A file with no
`packageDirectories`, or with `null` there, is not malformed: it has no package directories. One below the top prints a warning with its file and the fault, and every file in its folder takes the smoke
slice.

The fixture rules read this repo's `test/fixture` paths, and the same name rules read each package directory's
`main/default/`. In your own repo, a change under `src/` or to `package.json` still selects the smoke slice, and a
file of yours with a mapped name (`src/api.js`, `src/form.js`) also selects your routes with those steps: more routes
than it needs, never fewer. The `fixture` line counts the routes selected by a component name, from the fixture or a
package's `main/default/`, and lists those names. It prints why before it replays:

```
since origin/main (merge base 5656259), 4 files changed
  catalogue 0
  fixture 0
  smoke 36: src/select.js
  tools 0
total 35 (1 sideEffects skipped)
```

When nothing is selected it prints `no route affected by <ref>`, writes an empty `--junit` report and exits 0. When
everything selected has `sideEffects`, it says there is no route to run and exits 0. It combines with `--only` and
`--app`. `--plan` prints the same lines, gives the same exit code, and stops before the org, so it needs no `--org`.

A saved route also keeps `validity`: content hashes of the app that the session opened, and of the FlexiPage and the
form that the route ended on. A session with no app given (`--app`, or the entry's `app`) keeps no app hash.
`sf_run_route` returns this value and `sf_save_route` keeps it. A replay compares it with the page that the route
ends on, so a failure tells you when the page changed:

```
STALE checkbox-number@edit-dialog 5646ms step 1 sf_set_fields: FIELD_NOT_ON_FORM: Count__c is not on this user's form (changed since saved: form of SfUiProbe__c)
PASS combobox@record-tab 9460ms (changed since saved: form of SfUiProbe__c)
```

Before that, the replay checks the app, the FlexiPage and the persona permission sets against the org (see "First run,
then every push"). A route that check finds stale runs no step: it is a skip with its reason, the summary counts it,
and the run exits 1 whether some routes are stale and others pass, or every route is stale:

```
SKIP combobox@sidebar 596ms stale (FlexiPage SfUi_Dyn_Record_Page): remap it with the tester
checked 2, passed 1, failed 0, skipped 1, 1 stale to remap
```

`--junit` writes that route as a `<failure>` whose message is its stale reason, and counts it in `failures=`, not
`skipped=`, so a page change cannot merge as a pass. The console and the report differ on purpose. A rerun does not help,
because the route stays stale until you remap it with the tester (the `stale` row in "First run, then every push").

So a `STALE` line comes from what only the end of the route can read, the form, or a page other than the saved one.
`STALE` is a failure. The exit code and the `--junit` failure count stay the same, because the page change can be the
defect. It tells you to look at the page first. A passing route on a changed page stays a pass and shows the note. A
route with no `validity` gives a plain `FAIL`. So does a failure on another page, unless the app changed. The form hash is
the view of the session's user, and a route compares only the page that it ended on.

A route saved after `sf_login_as` also keeps its persona: the profile and the permission sets of that user, with a hash of
what each set grants, and the user's Id, in
`validity.persona` and at the end of the id (`combobox@record-tab~standard-platform-user~sfui-probe-read`). So you can
save one route once for each persona. The replay logs in as an active user with that profile and exactly those
permission sets: the saved user while that user still matches, as two users of one persona can see different records,
else the alias's user, else the first match by username. The saved persona does not include a session-based permission
set or group, and a user who holds one still matches. A user who holds a saved name only as a session-based set or
group does not match. An assignment that expired does not count. So Login As must be on, unless the alias's user matches and is the one picked; with Login As off, the replay skips the saved user. A route run as another user than the saved one
says so (`ran as <user>, not the saved user <id>`) on its console line and in the `--junit` output. `replay --baseline`
keeps the saved user. If no user matches, the route is an `ERROR` with `NO_PERSONA_USER`: the org has no test user for
it, so the product did not run. When the alias's user cannot open the app saved with the route (`APP_UNAVAILABLE`), the replay starts
with no app and opens the app in `sf_login_as`, as the tester does; a route with no persona, or a persona that the
alias's user holds, fails on that app. An `--app` that the alias's user cannot open stops the whole replay. On a production org, the replay skips the route and logs in as no one. A page is compared only between
reads of the same persona. A persona's route that runs as another persona gives `persona: saved as ...` in `stale`.

A baseline belongs to the kind of org that you read it on. A standard app and the form of a standard object can differ
between a scratch org and a Developer Edition org, so take the baseline on the org that you replay on. The fixture
routes keep only the pages that the fixture deploys, because they replay on both.

When you accept a page change, replay with `--baseline`. This runs a route that the check finds stale, and writes the new
`validity` of each passing route to the catalogue. To accept one route, add `--only '^<id>$'`: `--only` is a regular expression, so an id with no anchors also
matches a longer id. Give the same `--app` as your normal replay. A part that the replay read replaces the saved part.
A part that it did not read keeps the saved value. A persona's set hashes merge per set: a set the read could not hash keeps its saved hash, and the `--baseline` log line counts those routes and names the first five. A
failed route keeps its old value, and `--since` does not select a route for a new `validity`.

Each placeholder in the catalogue says how to make its value:

```json
"accountName": { "about": "that Account's Name", "value": "replay account {{stamp}}", "with": ["accountId"] },
"accountId": { "about": "an Account Id", "create": { "sobject": "Account", "fields": { "Name": "{{accountName}}" } } },
"probeId": { "about": "a probe Id", "perRoute": true, "create": { "sobject": "SfUiProbe__c", "fields": { "Name": "probe {{stamp}}n{{routeIndex}}" } } },
"uploadFile": { "about": "a file path", "tempFile": { "name": "upload-{{stamp}}.txt", "content": "replay" } }
```

`value` is a template. `create` makes the record as the alias owner, and the value is its Id. `tempFile` writes a
file and the value is its path. `with` makes another placeholder too, so a name always has its record. `{{stamp}}`
is one per run and `{{routeIndex}}` one per route, so names stay unique. `{{routeIndex}}` is the route's zero-padded
place in the catalogue's `tested` routes (at least 3 digits), and a rerun's is `r` plus that number. A placeholder is made once per run, and
only when a route needs it, unless it says `perRoute` or uses one that is made per route. Each record is deleted
after its route, or after the run. A plain string is a description only: if a route needs it and `--values` does
not give it, the replay stops before it creates anything. Agents still see only the `about` text.

A GitHub Actions job in the repo that holds your catalogue, not run yet. It checks out sf-tester beside your code.
The `SFDX_AUTH_URL` secret holds the org's auth URL from `sf org auth show-sfdx-auth-url` (since 2026-05,
`sf org display --verbose` redacts it), and
`SF_TESTER_TOKEN` can read the sf-tester repo. Chrome is already on GitHub's Ubuntu runners; anywhere else, set
`SF_TESTER_BROWSER=chromium` and run `npx playwright-core install chromium` in the sf-tester checkout first.

```yaml
name: replay
on: push
jobs:
  replay:
    runs-on: ubuntu-latest
    env:
      SF_TESTER_COMBINATIONS: tests/combinations.json
    steps:
      - uses: actions/checkout@v4
      - uses: actions/checkout@v4
        with:
          repository: <owner>/sf-tester
          token: ${{ secrets.SF_TESTER_TOKEN }}
          path: sf-tester
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci --prefix sf-tester
      - run: npm install -g @salesforce/cli
      - run: echo "${{ secrets.SFDX_AUTH_URL }}" > auth.txt
      # The login prints the org's username and Id. A failed route can still show its address in the log and in
      # replay.xml. For a public repo, copy the login, scrub and upload steps of this repo's replay-routes job instead.
      - run: sf org login sfdx-url --sfdx-url-file auth.txt --alias ci > /dev/null
      - run: rm auth.txt
      - run: node sf-tester/src/cli.js replay --org ci --junit replay.xml
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: replay
          path: replay.xml
```

### This repo's validation org

The `replay-routes` job in `.github/workflows/validation.yml` replays the fixture routes on a Developer Edition
org. The workflow runs by hand at the end of each development phase, and each week on Sunday at 16:00 UTC; `pull_request:` and `push:` come
back under `on:` to restore per-PR runs. With them on, a pull request replays only the routes it affects, with `--since`
its base branch. A separate plan job works
that out first, so a pull request that affects none never waits for the org. On that org a replay of all the routes took
28 to 40 minutes, so it runs by hand or in the weekly run, on `main`. The weekly run replays the routes only. It does not
run the `npm test` shards. Without the secret of step 3, the weekly run fails and names the secret. The replay step passes `--app`
with the Sales app, so each run starts there whatever app the last run left the org's user in. It runs one at a time. Each deploy sends all
of `force-app` and adds a version to every flow, and Salesforce stops at 50 per flow, so a run deploys only when the
fixture changed: a pull request when its diff touches `force-app` or `sfdx-project.json`, and a run on
`main` when `main` gained such a commit in the last 8 days by its commit date. At 50 the deploy fails until you delete the flow's Obsolete versions through the
Tooling API. Between deploys the org can differ from `main`, for example after an abandoned or reverted fixture change
or while a fixture pull request is open; to reset it, run step 1 below from `main`. The deploy adds and updates the fixture but never deletes, so metadata removed from
`test/fixture` stays in the org until someone removes it by hand. A scratch org is deleted after 30 days at most; a Developer Edition org is not, which is
why it holds the routes between pushes. One-time setup, for whoever owns the org:

1. Deploy the fixture: `sf project deploy start -o <alias> --source-dir force-app --test-level RunSpecifiedTests
   --tests SfUiProbeControllerTest --tests S4Fix_StampTest`, from `test/fixture`.
2. Give the org's admin the probe fields and the SF UI Windows tab: `sf org assign permset --name SfUi_Probe
   --name SfUi_Windows -o <alias>`. Do this again on an org from before that tab. `test/window-org.test.js` opens it.
3. Store its auth URL as the `SF_TESTER_VALIDATION_AUTH_URL` secret of this repo.
4. Open the SF UI Probes "Kanban Probes" list view as Kanban once and set Group By to Kind. Salesforce asks for
   it the first time a user shows that list as Kanban, and keeps it per user, so no deploy carries it.
5. Create the fixture's platform user ("Probe Platform", Standard Platform User profile, `SfUi_Probe_Read`), then
   open its user record once as the admin. The owner picker in `mass-action@list-view` suggests only users the admin
   viewed recently.
6. Create the persona route's user ("Probe Standard", Standard User profile, no permission sets). The replay logs in as
   it for `case-persona-access@record-page~standard-user`.
7. Create the S4Fix user: `sf org create user -o <alias> --definition-file config/s4fix-user-def.json` ("Probe S4Fix",
   Standard Platform User profile, `S4Fix_Access` and `S4Fix_Ui`). The bench logs in as it to create an S4Fix Item in the
   browser and to check that a non-admin cannot edit its Status. It has the Platform profile because a scratch org has
   two Salesforce licences, and the admin and "Probe Standard" use both.
8. Create the sharing user: `sf org create user -o <alias> --definition-file config/private-user-def.json` ("Probe
   Private", Standard Platform User profile, `SfUi_Probe_Private_Read` only). Then create two `SfUiPrivate__c` records
   as the admin, one with `Shared__c` true and one with `Shared__c` false. The object is Private, and its rule
   `SfUi_Private_Shared` shares only the first record. The `recordAccess` live test reads the two records for this user.

## All tools

The server has 53 tools. This table comes from `src/server.js` and `src/tool-limits.js`. The text is the start of each tool's own description, and `...` marks a cut. The full description is what the agent reads, in `src/server.js`.

The safety class says what a tool can do to the org and the disk. The classes are defined in [tool-guidelines.md](tool-guidelines.md):

| Class | What the tool can do |
|---|---|
| `read` | It reads, or it changes only the browser session or an unsaved form. |
| `readSideEffect` | It reads, and it can open a record page or a list, so the org can change the recent items or the last list view of the user. |
| `login` | It logs in. The org keeps a login record. |
| `uiWrite` | It can save data through the UI, as a user can. |
| `apiRead` | It reads through the API, on the listed paths only. A SOQL `FOR VIEW` query can change the recent items too. |
| `runsTools` | It runs other tools. |
| `localFile` | It writes a local file, not the org. |

| Tool | Class | What it does |
|---|---|---|
| `sf_improvements` | `read` | For maintainers: known gaps and workarounds in the sf-tester tools, most seen first, from earlier testing; optionally one area. |
| `sf_combinations` | `read` | Checked routes for UI combinations (a base component in a container: record page tab, sidebar, LightningModal, screen flow...), from the catalogue your session's sf_start names, else SF_TESTER_COMBINATIONS, else the sf-tester fixture org's. |
| `sf_verify_checks` | `apiRead` | Check a persona's access before the UI, with no browser: what it can read, edit, save, run or see. |
| `sf_preflight` | `apiRead` | Before sf_start, whether each user the brief names is ready, with no browser. |
| `sf_fix_improvement` | `localFile` | Mark a recorded improvement fixed by a commit, so testing stops working around it. |
| `sf_record_improvement` | `localFile` | Record something the sf-tester tools could not do, or did only by a workaround, so the tools improve. |
| `sf_scenario` | `localFile` | Plan, start and end the scenarios that test the requirements: each gets a verdict by code, and a passing one is saved as a route. |
| `sf_start` | `login` | Start a browser session logged into Lightning as the owner of an sf CLI alias; one open on the same id ends first. |
| `sf_login_as` | `login` | Become another user for this whole session, until sf_start returns it to the alias owner. |
| `sf_whoami` | `read` | The user Id the page runs as, app (the Lightning app the page is in) and apps (the Lightning apps this user can open: label, developerName, console); app null and appReason when they cannot be read ... |
| `sf_open_record` | `readSideEffect` | Open a record page, a report (00O) or a dashboard (01Z) and wait until it has loaded. |
| `sf_open_tab` | `readSideEffect` | Open a custom tab by its API name, its label, or its API name without a managed package's ns__ prefix (a Visualforce, Lightning component or web tab), as the App Launcher would. |
| `sf_open_list` | `readSideEffect` | Open an object's list view by its API name (DeveloperName), its label or its API name without the ns__ prefix, or the object home when listView is left out ... |
| `sf_open_related_list` | `readSideEffect` | Open a record's related list by relationship name (Contacts, Things__r). |
| `sf_list` | `uiWrite` | Act on the list view sf_open_list opened, as a user does; each action is confirmed apart from its click, from the server where it can. |
| `sf_search` | `readSideEffect` | Global search from the header box, as a user types it. |
| `sf_go` | `uiWrite` | Go where no other tool goes ... |
| `sf_actions` | `readSideEffect` | Open the record page and list the actions it offers this user (Edit, Delete, quick actions): apiName, label, type. |
| `sf_launch_action` | `uiWrite` | Open a record action by API name (from sf_actions), from its button or the "Show more actions" menu ("Show N more actions" on a Task) ... |
| `sf_form_model` | `readSideEffect` | The form this user gets for a record (it opens the record page, closing any open form): fields with label, type, editable, required, section; from the page on a Dynamic Forms page. |
| `sf_object_context` | `read` | The Salesforce facts a tester cannot see on the page, for one object ... |
| `sf_edit_record` | `readSideEffect` | Open the standard Edit dialog for a record as this user. |
| `sf_create_record` | `readSideEffect` | Open the New form for an object as this user ... |
| `sf_edit_inline` | `readSideEffect` | Open inline edit from the pencil on one view field of a record page (the detail panel becomes a form with a footer Save). |
| `sf_set_fields` | `read` | Set fields on the open edit form by API name; sf_save then stores them. |
| `sf_save` | `uiWrite` | Save the open form. |
| `sf_cancel` | `read` | Cancel the open edit form ... |
| `sf_lwc_read` | `readSideEffect` | Find a custom component on a record page from FlexiPage metadata (opening its tabs), or rendered inside another component there, and return its accessibility snapshot and foundBy. |
| `sf_upload_file` | `uiWrite` | Give files to the one file input in a component (recordId + lwcApiName), the newest modal (inModal), or the page, as the file picker would ... |
| `sf_click` | `uiWrite` | Click an element in a component (recordId + lwcApiName, opens the record), the newest modal (inModal) or the current page: by role and accessible name (name "" for an unnamed icon button), or by exact text when it has no role. |
| `sf_drag` | `uiWrite` | Drag an element, aimed as sf_click aims, with the mouse: to another element (to), or by an offset in px (by: a column divider, aimed as the slider "<column> column width"). |
| `sf_fill` | `uiWrite` | Type into a textbox by accessible name in a component, the newest modal (inModal) or the page, replacing its text; a native select, or a combobox that takes no text, takes value as an option label; a slider takes a number, by its arrow keys when it listens for nothing else (a column divider). |
| `sf_press` | `uiWrite` | Press a key on whatever has focus ... |
| `sf_on_top` | `readSideEffect` | Stacking and clipping check on a target ... |
| `sf_hover` | `readSideEffect` | Put the mouse over an element aimed as sf_click aims (role and name, or exact text, narrowed by row and column, in a component, the newest modal or the page) or by selector, so a tooltip opens or a hover style applies ... |
| `sf_viewport` | `read` | Resize the page viewport in CSS px so the layout reflows (a breakpoint, a narrower window), and return viewport as the page reads it. |
| `sf_measure` | `readSideEffect` | Layout readings in CSS px of the viewport ... |
| `sf_prototype` | `readSideEffect` | Hold the built page to its prototype, an .html file, element by element. |
| `sf_toasts` | `read` | The toasts raised since the last action ... |
| `sf_wait` | `readSideEffect` | Wait until text shows (or, with gone, leaves) in a component, the newest modal or the page: a result, a status line, a spinner. |
| `sf_modal` | `read` | Read the newest open modal (snapshot) or close it. |
| `sf_apex` | `read` | Record the Apex calls the page makes: start, read what was logged so far, or stop. |
| `sf_watch` | `readSideEffect` | Watch the page over time, for a progress bar, a spinner or a result event. |
| `sf_assert_field` | `readSideEffect` | Check a field value through the UI API, the record page, or both. |
| `sf_api` | `apiRead` | Read through REST or UI API: /query, /queryAll, /tooling/query, /tooling/queryAll, /sobjects, /tooling/sobjects, /recent, /limits, /search, /ui-api only. |
| `sf_page_errors` | `read` | Uncaught errors and console errors the page produced since the last call (a component can crash without showing anything); reading clears them. |
| `sf_page_snapshot` | `read` | Accessibility snapshot of the current page main area: what a screen reader sees. |
| `sf_screenshot` | `localFile` | A screenshot for a pixel question the CSS cannot answer, never for navigation; a layout or style check reads the CSS with sf_measure. |
| `sf_map_feature` | `read` | Map a feature from this org's own metadata (Tooling API, read-only), kept for this session until it closes or an sf_start that restarts it (map again after one) ... |
| `sf_run_route` | `runsTools` | Run a known route in one call: steps, each another sf-tester tool and its arguments, in order, on one session (session goes on the route, not on a step). |
| `sf_save_route` | `localFile` | Save a route by hand to your own route catalogue: one that sf_scenario end did not save (its reason says why), or a failed route you recovered. |
| `sf_promote_route` | `localFile` | Promote a candidate route in your own catalogue to tested, so replays and CI run it ... |
| `sf_end` | `read` | Close the browser session: the default one, or the one session names. |

Every tool also takes `session`: the id sf_start returned; leave out for the default session, only while no other is open.

A call with no `session` could change the page of another tester. Thus the server refuses these calls with `BAD_ARGS`:

- A call to a tool that uses the page, to `sf_run_route` or to `sf_end`, while a named session is open. The message lists the open
  sessions. Give your `session`, or `"default"` for the default session.
- An `sf_start` while the default session is open, or starts, for a different user or org. Give `session: "new"` for a browser of
  your own, or `"default"` to replace the open one.

### Timings

`sf_start`, `sf_login_as` and `sf_run_route` return `timings`: the milliseconds of each stage of the call, measured in
the server. When `sf_start` or `sf_login_as` fails with a coded error, `timings` is in the evidence of the error. It has the
stages that the call completed, and `failed` is the time of the stage that failed. An `sf_start` that is refused before
it holds a session (`NO_SESSION`, `TOO_MANY_SESSIONS`) has no `timings`. When a route fails after its checks, its
evidence has `timings` with no `failed`: the last time in `stepMs` is the step that failed, and `end` is the read of
what changed on the page. A route that is refused before its first step (`STALE_ROUTE`, or arguments that the first
check refuses) has no `timings`.

| Tool | Stages |
|---|---|
| `sf_start` | `close` (the end of the last session of this id, and of idle sessions), `auth` (the read of the alias), `browser` (the launch, the org reads and the first Lightning page), `app`, `policy` (the Login As setting) |
| `sf_login_as` | `user` (the user id), `login`, `whoami` (the read of the user that the page runs as), `app` |
| `sf_run_route` | `check` (the check of a saved validity), `steps`, `end` (the read of the app and page where the route ended), and `stepMs`, one time for each step in step order |

### Large results

Some tools can read more than a tester can use. Their results have a limit of about 8,000 characters. The limit applies
only to the text that the agent sees. A check with `expect`, a saved route and a `{{stepN.path}}` value use the full
answer. A session token is removed before a result is cut.

| Tool | What the result shows when the answer is larger than the limit |
|---|---|
| `sf_api` | `cut` is the first key. `cut.parts` gives, for each part, its path (`at`) and how much of it the result shows (`shown`, `of`, `unit`). A list ends where the limit is. `leftOut` gives the names of the fields and keys that are not shown, and `notNamed` is the number of the other ones. The evidence of a `VALUE_MISMATCH` has the same limit. |
| `sf_apex` | The result lists each call in its order, thus its size increases with the number of calls. The calls divide the limit between them. A failed call gets its part first, and its error message comes before its other values. In a list, a `returnValue` stops at 300 characters, or before that when the calls are many. `cut` on a call names its parts that are not complete. To read one call with the full limit, use `call`: its place in the list, from 0. This is also possible after `stop`, until the next `start`. A `read` of the full list after `stop` gives `NOT_RECORDING`. A saved route cannot contain `call`: a scenario does not save that step, and `sf_save_route` refuses it. |
| `sf_combinations` | The routes that agree with the filter have no `route`, but the entry whose id you give is complete. If the entries are too large without their routes, the result is the index, with only the containers of each component if the index is also too large. `placeholders` has only those that the routes use when all of them do not fit. `cut.next` tells you to give an id. With no filter, the result is the full index, and it has no limit. |
| `sf_scenario`, `sf_end` | A check that compared a value of more than 1,000 characters shows a part of it, and `cut` is on that check. |

When `sf_run_route` ends on one of these tools, `last` has the same limit.

A row that `sf_api` gets from a query does not show `attributes` if the row has an `Id` or is an aggregate result. This is
also true for the child rows of a subquery. A row with no `Id` shows it, because the URL in it is then the only id of the record.

### `sf_start` parameters

- `org` (string, required): sf CLI alias or username
- `session` (string, optional): "new" opens a browser of your own beside the others; an id sf_start returned restarts it; leave out for the default session, or give "default" to replace one of another user or org
- `app` (string, optional): the Lightning app to test in, by developer name or label (any case), which a later sf_login_as re-opens; pages and components can differ by app. Without it, the user's last-used app
- `appLabel` (string, optional): with app as a developer name, the app label the brief quotes: a saved route names it, so its replay fails on a rename
- `headed` (boolean, optional): true opens a visible browser window, for a person who wants to watch; headless by default
- `budget` (number, optional): tool calls this session may make before BUDGET_SPENT; no limit by default, or with 0. sf_verify_checks is counted, and a route is one call, plus one for each sf_verify_checks step
- `saveRoutes` (boolean, optional): whether sf_scenario end saves a passing scenario's route; by default off on a production org, on elsewhere
- `catalogue` (string, optional): absolute path of your own route catalogue (`.json`, made at the first save), e.g. `<ticket task folder>/assets/routes.json`: the route tools and sf_scenario end given this session use it instead of SF_TESTER_COMBINATIONS. A relative path, a path that does not end in `.json`, a folder that does not exist, a path that is not a file, an existing file that is not a route catalogue (a JSON object with only the keys `about`, `placeholders`, `combinations`, `candidates` and `replaced`, its lists lists; one that cannot be read is refused too) or the bundled `src/combinations.json` is refused with `BAD_ARGS` before the browser opens. It is kept for the session, so parallel testers on different tickets each use their own: a restart on the same org that leaves it out keeps the session's, and a new session, another org or a start after `sf_end` has none until it names one, never another session's. Called with no `catalogue`, `sf_combinations`, `sf_save_route` and `sf_promote_route` refuse with `BAD_ARGS` when no session is given while an open named session keeps one (the error names the open sessions; `"default"` names the default session), and with `NO_SESSION` for a session they cannot find. All three also take `catalogue` themselves, checked the same way and used before the session's, so a ticket's candidate can be promoted after `sf_end`. A route whose validity holds a persona needs no logged-in session, so `sf_save_route` saves it then too, given the `catalogue`. Any other route takes its persona from the session that logged in, so `sf_save_route` refuses it with `BAD_ARGS` for no session while a named session is open, and with `NO_SESSION` for a session it names that has no open browser, whatever `catalogue` says. The tester agent passes a brief's `Catalogue: <path>` line here.
- `explain` (boolean, optional): false: sf_scenario end does not explain a FAIL, for a comparison without it

A restart of the session on the same org keeps the `headed`, `budget`, `saveRoutes`, `explain` and `catalogue` that it
leaves out, but not `app`. A restart on another org keeps only `headed` and `budget`. Only a restart of a live browser
on the same org keeps the access check that leads saved routes, so run `sf_verify_checks` again after any other start. A start on the
same org keeps the failed access checks, but the default session drops them when its browser was gone, and lists them in `accessDropped`.
It then also drops what `sf_prototype` compared, because that can be the work of another tester, and lists the files in `prototypesDropped`.

## Error codes

A tool error carries a `code`, and its message starts with that code. This table lists every code thrown under `src/`, with a message it is thrown with. `{name}` stands for a value filled in at run time, and `{...}` for a longer one. A code thrown in more than one place shows one of its messages, and Places counts them.

| Code | Places | Thrown in | Message |
|---|---|---|---|
| `ACTION_NOT_AVAILABLE` | 8 | `action.js`, `form.js`, `modal.js`, `nav.js` | no {label} action on this record as this user |
| `ACTION_NOT_OPENED` | 1 | `list.js` | {button} opened no dialog and no page |
| `ALREADY_REPLACED` | 1 | `combinations.js` | {...} was retired by {by.id}: run the remap again against that route, or leave this draft |
| `AMBIGUOUS` | 19 | `act.js`, `action.js`, `assert.js`, `discover.js`, `files.js`, `form.js`, `layer.js`, `lwc.js`, `nav.js`, `preflight.js`, `prototype.js`, `session.js` | {n} {label} buttons on this record |
| `AMBIGUOUS_ROW` | 3 | `act.js`, `list.js` | {count} of {of} rows contain "{row}" |
| `API_ERROR` | 11 | `api.js`, `errors.js`, `list.js`, `replay.js`, `session.js`, `verify.js` | {path} answered {res.status} |
| `APP_NOT_OPENED` | 2 | `session.js` | {name} did not open in {...} s: the page shows app {...} at {...} |
| `APP_UNAVAILABLE` | 1 | `session.js` | {name} is not a Lightning app this user can open |
| `AUTH_UNREADABLE` | 1 | `session.js` | {alias} has auth, but it could not be read (keychain or file access); try sf org display -o {alias} |
| `BAD_ARGS` | 94 | `access.js`, `act.js`, `checks.js`, `combinations.js`, `drag.js`, `form.js`, `go.js`, `improvements.js`, `layer.js`, `list.js`, `lwc.js`, `nav.js`, `navmap.js`, `prototype.js`, `replay.js`, `server.js`, `watch.js` | give a name ("" for an unnamed icon button), a text, or a row for a role alone |
| `BUDGET_SPENT` | 1 | `server.js` | this session used its budget of {led.budget} tool calls: end an open scenario with a reason that starts "not tested:", then call sf_end |
| `CANCELLED` | 2 | `server.js` | the caller cancelled sf_start, so {id} was closed |
| `CANNOT_TELL` | 3 | `checks.js`, `prototype.js` | {path} cannot be told for "{text}": {unknown}. This is no pass and no fail: report it as not measured |
| `CLICK_MISSED` | 2 | `act.js` | "{...}" took the press, but the release did not reach it, so no click did: {why} |
| `COLUMN_NOT_FOUND` | 1 | `list.js` | the list has no column {label} |
| `CONTROL_DISABLED` | 1 | `act.js` | "{...}" is disabled, and stayed so for {...} s, so it was not pressed: a user cannot press it either until the page enables it |
| `CREATE_UNCONFIRMED` | 4 | `form.js` | record {recordId} was created, but {why} |
| `CUSTOM_HOME` | 1 | `form.js` | the {objectApiName} home is a custom page with no standard New form: open it with sf_open_list, then use sf_click and sf_fill |
| `DISPLAY_NOT_SHOWN` | 1 | `list.js` | the list did not show as {to} |
| `DRAG_BLOCKED` | 2 | `drag.js` | the {end} "{name}" takes no drag: {why}. Nothing was dragged |
| `DRAG_NO_EFFECT` | 1 | `drag.js` | "{name}" was dragged and nothing came of it: {why} |
| `DRAG_STOPPED` | 1 | `drag.js` | "{name}" was pressed, then the drag stopped: {why}. {...} released at {x}, {y}{...} |
| `DUPLICATE_ID` | 2 | `combinations.js` | {id} is already in {file} |
| `EDITOR_UNSUPPORTED` | 1 | `list.js` | the {column} cell editor has no one text, number or picklist box |
| `FIELD_NOT_EDITABLE` | 3 | `act.js`, `form.js` | {apiName} is read-only for this user |
| `FIELD_NOT_ON_FORM` | 3 | `assert.js`, `form.js` | {apiName} is not a field of {model.objectApiName} this user can see |
| `FIELD_NOT_SHOWN` | 4 | `assert.js`, `form.js` | {apiName} is on this user's form model but the form does not show it |
| `FIELD_VALUE_MISMATCH` | 1 | `assert.js` | {apiName} expected {...} |
| `FILTER_NOT_FOUND` | 1 | `list.js` | the list view holds no filter "{field} {operator} {value}" |
| `FILTER_NOT_SAVED` | 1 | `list.js` | the list view holds {...} filters "{field} {operator} {value}", not {n} |
| `FOCUS_NOT_SHOWN` | 1 | `checks.js` | Tab reached {which}, but {...} |
| `FORM_BEHIND` | 1 | `form.js` | the form for {...} is in the tab "{tab}", behind the one that shows: press it with sf_click role tab, then go on |
| `FORM_CLOSED` | 3 | `form.js` | the edit form for {f.recordId, else "the new record"} is no longer open |
| `FORM_COVERED` | 1 | `form.js` | the form for {...} is under the dialog {...}: finish or close that dialog first |
| `INVALID_VALUE` | 7 | `api.js`, `form.js` | q holds a lone surrogate, which no URL can carry |
| `KANBAN_NOT_SET` | 1 | `list.js` | this list has no Kanban grouping for this user: set a Group By in the list's Kanban Settings (Salesforce asks for it the first time a user shows the list as Kanban, and keeps it per user) |
| `LIST_EMPTY` | 1 | `list.js` | the list {c.info.label} has no rows |
| `LIST_IN_PANEL` | 1 | `list.js` | {at.title} shows in the console's side panel: {nav.PANEL_WAY} |
| `LIST_LOCKED` | 1 | `list.js` | no cell of this list can be edited in place; the list says: {says} |
| `LIST_MISMATCH` | 2 | `list.js` | {what} does not show what the server lists ({x.grid.length} rows on the page, {x.server.length} from the server; {differs(x)}) |
| `LIST_UNAVAILABLE` | 8 | `nav.js` | {what} did not load |
| `LOCATOR_TIMEOUT` | 1 | `form.js` | {field.label}: {e.message} |
| `LOGIN_AS_DISABLED` | 1 | `session.js` | tick "Administrators Can Log in as Any User" in Setup > Login Access Policies |
| `MEASURE_MISMATCH` | 2 | `checks.js` | {path} is {...}, not {...}{...} |
| `NOTHING_BACK` | 1 | `go.js` | this page is the first the session opened, so there is no page to go back to |
| `NOTIFY_NOT_SET` | 1 | `list.js` | "Send notification email" stayed {...}; nothing was submitted |
| `NOT_ADMIN_ALIAS` | 1 | `preflight.js` | {org} connects as {user}, who lacks View All Data: these reads need an admin, as a user's own access hides objects and apps from them; give an admin's alias |
| `NOT_DELETED` | 1 | `list.js` | {recordId} still answers {st} |
| `NOT_FOCUSABLE` | 1 | `act.js` | the element took no focus (focus is on {landed}); aim at the button or link that holds it |
| `NOT_FOUND` | 23 | `act.js`, `combinations.js`, `discover.js`, `files.js`, `improvements.js`, `layer.js`, `list.js`, `lwc.js`, `navmap.js`, `prototype.js`, `semantics.js` | no candidate {id} in {file} |
| `NOT_MOVED` | 1 | `list.js` | no picklist of {recordId} took the value {to} |
| `NOT_ON_LIST` | 2 | `list.js` | no list view is open: open one with sf_open_list first |
| `NOT_ON_PAGE` | 5 | `lwc.js` | {lwcApiName} is not placed on {page} and no component showing now renders it; a parent on a closed tab is not searched, so open the parent first (sf_lwc_read it) |
| `NOT_REACHED` | 1 | `act.js` | {key} did not reach {...} in {presses} presses: {...} |
| `NOT_RECORDING` | 1 | `server.js` | call sf_apex start first; or the recording ended at sf_apex stop |
| `NOT_SAVED` | 3 | `list.js` | "{all}" did not tick |
| `NOT_SEARCHABLE_YET` | 2 | `form.js` | {field.label}: this user reads record {value} ("{name}"), but its search, made again for up to 60 s, listed no record, only its full search ({full}); a record another user made can take about a minute to be searchable |
| `NOT_TABLE` | 1 | `list.js` | the list shows as {display}, not as a Table: show it with sf_list display Table first |
| `NOT_WATCHING` | 1 | `watch.js` | no watch on this page: sf_watch start first, or the page loaded since it started (a load ends a watch) |
| `NO_AUTH` | 1 | `session.js` | no sf CLI alias or username {alias} has auth here; check sf alias list |
| `NO_CATALOGUE` | 2 | `combinations.js` | pass catalogue to sf_start (or set SF_TESTER_COMBINATIONS) naming your own catalogue file to save routes; the bundled one holds only fixture routes; or the file named is not a route catalogue, or not valid JSON |
| `NO_DIALOG` | 1 | `modal.js` | no dialog is open{...}: open it first{...} |
| `NO_DISPLAY` | 1 | `session.js` | headed: true needs a display, and this host has none; start without headed, or run where a window can open |
| `NO_DOWNLOAD` | 1 | `act.js` | "{...}" started no download |
| `NO_FILE_PICKER` | 1 | `files.js` | the press on the uploader opened no file picker within {...} s, so it took no file |
| `NO_FORM` | 2 | `server.js` | call sf_edit_record, sf_edit_inline or sf_create_record first; a custom component that opened in place of a form (customForm) takes sf_fill and sf_click |
| `NO_HIGHLIGHTS` | 1 | `nav.js` | {recordId}'s page drew no record page and no error card within {timeout} ms: a slow page, or an object the user cannot read |
| `NO_MAP` | 1 | `server.js` | this session has no map: name flexiPages or lwcs beside to |
| `NO_PERSONA_USER` | 1 | `validity.js` | no active user with profile {profile} has exactly these perm sets: {...} |
| `NO_PROMPT` | 1 | `server.js` | the click ran, but no browser prompt showed within 10 s to answer; a dialog drawn in the page is read with sf_modal |
| `NO_SESSION` | 3 | `server.js` | call sf_start first |
| `NO_SF_CLI` | 1 | `session.js` | no sf CLI found on PATH: install it (npm install -g @salesforce/cli) and log in to the org, or npm install @salesforce/core beside sf-tester |
| `NO_SINGLE_FILE_INPUT` | 1 | `files.js` | expected one file input in the scope, found {count} |
| `OTHER_ROWS_SELECTED` | 1 | `list.js` | {already} rows are selected that are not all named ({...}): clear them before {what} |
| `OWNER_ALREADY_SET` | 1 | `list.js` | every row is already owned by {owner}, so no change could be confirmed; nothing was submitted |
| `OWNER_NOT_CHANGED` | 1 | `list.js` | {id} is owned by {x.name}, not {owner} |
| `PAGE_NOT_OPENED` | 1 | `window.js` | the browser dropped this page load three times: another page load was on its way, or the address gives no page, as a download does. See what the page shows with sf_page_snapshot, then open it again |
| `PATH_REFUSED` | 1 | `api.js` | a read reaches only {...}, not {path} |
| `PLACE_UNAVAILABLE` | 3 | `go.js` | {what} did not open: {...} |
| `PROTOTYPE_MISMATCH` | 1 | `prototype.js` | {n} of {asked} elements differ from the prototype: {id} ({what} {...}, not {...}) |
| `QUERY_TOO_LARGE` | 1 | `validity.js` | more rows than one page: {...} |
| `RECORD_NOT_SHOWN` | 3 | `list.js` | the list searched for "{text}" shows no row (noRow: true is for a search that must find none) |
| `RECORD_TYPE_REQUIRED` | 1 | `form.js` | {objectApiName} asks for a record type first; pass recordType |
| `RECORD_UNAVAILABLE` | 5 | `go.js`, `nav.js` | {recordId} did not load |
| `ROUTE_FIRST` | 1 | `server.js` | scenario "{...}" matches the tested route {ids}: replay it with sf_run_route (its id, its steps with each {{placeholder}} filled, its validity) before {acts}; a green, a red or a STALE_ROUTE replay lifts this, and so does ending the scenario or a start on another org{differs} |
| `ROUTE_STEP_FAILED` | 1 | `server.js` | step {i} {name}: {...} |
| `ROW_NOT_FOUND` | 3 | `act.js`, `list.js` | {count} of {of} rows contain "{row}" |
| `ROW_STILL_SHOWN` | 2 | `list.js` | {recordId} is deleted but its row is still in the list |
| `SAVE_BLOCKED` | 1 | `server.js` | nothing was saved: {said} |
| `SAVE_CONFLICT` | 1 | `server.js` | another save changed the record since the form opened, so nothing was saved |
| `SAVE_UNCHANGED` | 1 | `server.js` | the record already held every value set ({...}), so this save proves nothing |
| `SAVE_UNCONFIRMED` | 7 | `form.js` | the dialog still shows "Review the errors on this page." with no error listed, and did not close within {timeout} ms of the Save |
| `SEARCH_FAILED` | 5 | `nav.js` | searching for "{text}" did not open the results page |
| `SEARCH_NOT_APPLIED` | 1 | `list.js` | the search box holds "{box}", not "{text}" |
| `SELECTION_HELD` | 1 | `act.js` | {name} holds "{holds}"; clear it first with its "{clear}" button, then fill |
| `SELECTION_MISMATCH` | 2 | `list.js` | the status line counts {x.selected} selected, not {n} |
| `SESSION_REPLACED` | 1 | `server.js` | another sf_start or sf_end on {id} ran while this one started, so this browser was closed |
| `SF_CORE_LOAD_FAILED` | 1 | `session.js` | the sf CLI's @salesforce/core did not load on Node v{node}: {e.message}. {next} |
| `SORT_NOT_APPLIED` | 2 | `list.js` | the {column} header shows {sorted}, not {direction} |
| `SOURCE_MISMATCH` | 1 | `form.js` | the form comes from {model.source}, not {source} |
| `STALE_ROUTE` | 1 | `server.js` | changed since this route was saved: {...}. Remap it: find the route again (sf_map_feature with to) and run that; {next} |
| `START_FAILED` | 1 | `replay.js` | sf_start {org}: {started.text} |
| `START_TIMEOUT` | 2 | `server.js`, `session.js` | the start deadline left under {...} s to open {app} |
| `TAB_UNAVAILABLE` | 3 | `nav.js` | {name} is not a tab this user can open |
| `TARGET_COVERED` | 1 | `act.js` | {...} is covered by {over}, so the mouse does not reach it: close or wait out what covers it, or, for a `selector`, none of the points tried on it shows, so what covers it takes the mouse of a user too |
| `TARGET_MOVED` | 2 | `act.js`, `layer.js` | "{...}" moved during the click ({...} px {...}), so the release missed it and no click reached it: a layout shift, such as a validation line opening or closing when the click took focus from a field |
| `TEXT_COVERED` | 1 | `act.js` | "{c.text}" is on the page but covered by {...} |
| `TEXT_LEFT` | 1 | `act.js` | "{text}" showed, but left after {ms} ms: with stays it must still show there after {STAYS_MS} ms |
| `TIMEOUT` | 11 | `act.js`, `action.js`, `form.js`, `prototype.js` | "{text}" did not {...} within {timeout} ms |
| `TOO_MANY_SESSIONS` | 1 | `server.js` | {MAX_SESSIONS} sessions are open ({...}); sf_end one, or raise SF_TESTER_MAX_SESSIONS |
| `UNEXPECTED` | 1 | `form.js` | {field.label}: {e.message} |
| `UNREAD` | 1 | `form.js` | no user id or no Subject to find the new Task by |
| `UNSUPPORTED_LANGUAGE` | 1 | `session.js` | the user's language is {lang}; sf-tester finds Lightning's own controls by their English names |
| `UPLOAD_COVERED` | 1 | `files.js` | the uploader is covered by {over}, so it took no file: close or wait out what covers it, then upload again |
| `UPLOAD_FAILED` | 2 | `files.js` | the Upload Files dialog says {...}{...} |
| `USER_NOT_FOUND` | 1 | `discover.js` | no user {user}; give a User Id (005...), a username or an sf alias |
| `VALUE_ALREADY_SET` | 1 | `list.js` | {...} already {...} {...} in {field}: there is no change to save |
| `VALUE_MISMATCH` | 1 | `server.js` | {expect.path} is {...}, not {...} |
| `VALUE_NOT_FOUND` | 9 | `act.js`, `form.js` | {name} offers no "{value}" |
| `VALUE_NOT_SET` | 12 | `act.js`, `form.js` | {label} holds "{got}", not "{want}" |
| `VERIFY_NOT_GREEN` | 1 | `server.js` | verdict {out.verdict}: {...} |
| `VERIFY_NOT_RUN` | 1 | `server.js` | verdict {out.verdict}: {...} |
| `VIEWER_UNKNOWN` | 2 | `validity.js` | a login failed, so nobody can say who this page runs as: sf_start again |
| `WINDOW_CLOSED` | 1 | `server.js` | the window closed before {name} was done in it: do it again if it must be done (or, after a tool that can have changed something, look at what it did before you do it again) |
| `WRONG_USER` | 1 | `session.js` | page runs as {actual}, expected {userId} |

An error a tool did not code itself comes back as `LOCATOR_TIMEOUT`, for a raw Playwright timeout, or as `UNEXPECTED`.

Some codes have cases that their message in the table does not show:

- `LIST_LOCKED` from `sf_list` `edit` and `massEdit`: the list permits no inline edit, for example because its records have more than one record type. The message gives the words of the list.
- `NO_DIALOG` from each tool with `inModal`: no dialog is open, and none opened during the wait.
- `NO_FILE_PICKER` from `sf_upload_file`: the button of the uploader opened no file picker, so the page has no file.
- `PAGE_NOT_OPENED` from each tool that opens a page: the browser dropped the page load three times, because of a different page load or because the address gives no page.
- `TARGET_COVERED` from `sf_hover` and `UPLOAD_COVERED` from `sf_upload_file` name the dialog or the element that is above the target.
- `SAVE_BLOCKED`, `SAVE_CONFLICT` and `SAVE_UNCHANGED` occur only for an `sf_save` step of `sf_run_route`, thus in a replay too. A direct
  `sf_save` does not fail in these cases: it returns `outcome` `blocked`, `conflict` or `duplicate`, or `saved` with `unchanged`, which lists the
  fields. The tool gives `unchanged` only when it is sure. If an `sf_click`, an `sf_drag`, or an `sf_press` of a key other than Tab, occurred while the form was open, it does not.
- `RECORD_NOT_SHOWN` from `sf_list` `search`: no row shows. `ROW_STILL_SHOWN` from `sf_list` `search` with `noRow: true`: a row shows.
  The search index can be late, thus the tool first waits for the server to give the expected answer. If the server gives it, the tool searches one more time.
  The other case of `RECORD_NOT_SHOWN` is `open`, when the record does not open beside the split view list. The other case of
  `ROW_STILL_SHOWN` is `delete`, when the row stays.
- `ROW_NOT_FOUND` and `AMBIGUOUS_ROW` from `sf_list`: a `row` is the full name of the record or its Id. A part of a name finds no row. `move` takes only the full name of the card.
  `candidates` in the evidence gives the Id and the name of each row that has the name or holds the text, to a maximum of 10. `open` also takes a part of the text.
  If the message says that the page drew only some of the rows, or that it gives no count of them, the record can be in the list. Search for the row, or use `sf_hover` on
  the last row to draw more. For `move`, the tool itself scrolls each column until it draws the card.
  A second record of the same name that the page did not draw gives no `AMBIGUOUS_ROW` (L44 in `docs/known-limits.md`). Give the record Id, but not to `move` or `open`: they take only a text.
- `rows` in an `sf_list` result is the number of drawn rows, to a maximum of 50. Lightning draws the next rows when the user scrolls.
  `sort`, `search`, `filter` and `removeFilter` do a check of these rows only. They add `serverRows`, the number of rows in the first page
  of the server (maximum 50), when it is more than `rows`. `countHidden` shows that ticked rows hid the number of rows in the list, thus that number had no check.
- `ROW_NOT_FOUND` from `sf_click`, `sf_drag`, `sf_fill`, `sf_hover`, `sf_on_top` and `sf_measure`: `row` is the full text of a cell, or of cells side by
  side. Thus "BK-1" does not find BK-10. `rows` in the evidence lists the rows that hold the text only as a part of a cell, with the text as the page shows it.
- `sf_drag` gives facts, not a verdict. `moved` is the distance in px of the source from its first place. For a drag to a target, the tool
  measures it from the target, thus a scroll or a layout change that moves the two is not a move. `resized` is the change of its size.
  `order` gives the texts in their new sequence, from the first to the last that changed, when the source stands at a different position. A fact with no change is not in the result.
  A page can take a drop and refuse it with a message: read `source`, `target` and `elsewhere`. Each list has a maximum of 400 characters.
- `DRAG_NO_EFFECT`: the message tells how far the drag got, and `saw` in the evidence gives the text that changed. After a `drop` event,
  each fact is a result. If the browser started an HTML5 drag but no `drop` event came, only a new `order` is a result, with
  `dropped: false`. If the page follows the mouse itself, a text in `elsewhere` alone is not a result.
- `DRAG_STOPPED`: the tool pressed the mouse, then the target left the page, a second one appeared, or a different page opened (`url`).
  The tool cancels an HTML5 drag with Escape. For other drags it moves the mouse back to the start before the release, thus the source
  can get a click. The page can have changed: read `saw` and the page before you drag again. `DRAG_BLOCKED` always occurs before the press.
- `VALUE_NOT_SET` for a number, from `sf_set_fields` and from the `edit` and `massEdit` actions of `sf_list`: give the number with a point, for
  example `1500.5`. The tool types it with the decimal mark of the user, then reads the number that the box holds. If the number is
  different, the call fails before the save. The tool drops a currency sign, a percent sign and the marks between thousands (`$1,500.5` is `1500.5`). A number with a decimal comma (`1500,5` or `0,500`) or with other text (`1.5k`) is refused before the tool types it, for each user. `sf_fill` types the text as you give it, so give a number in the format of the user.
- `sf_fill` in a text box presses Shift after it puts the text in, because some forms read a box only when a key comes. An example is a Chatter poll.
  Shift types nothing. The tool then stays in the box, but it leaves a Lightning date, time or number box. Some forms read a box only when the user leaves it.
  An example is the Filter Logic box of a list view, which shows no Save before that. Use `sf_press` with `Tab` there.
- `BAD_ARGS` from `sf_wait`: a `text` or a `toast` that is empty, a `type` with no `toast`, an `exact` with a `toast`, or a `stays` with `gone` or `any`. With `any`, put `gone` and
  `exact` in each condition. A route is refused before its first step.
- `TIMEOUT` from `sf_wait`: no text on the page agrees with `text`. The rules of the match are these:
  - The text matches whole words, in any letter case. "Active" is not found in "Inactive" or "Not_Active". The same rule applies with `gone`.
  - A number is one word with its minus and its separators. "5" is not found in "2.5" or "-5", and "1" is not found in "1,000". But "100" is found in
    "100.00", which is the same amount. A date with points, a version and a list are not one number: "2026" is found in "31.12.2026", and "2" is found
    in "1,2,3". Two numbers with only a comma between them are read as a number with a decimal comma, so "10" is not found in "10,20".
  - Two texts that the page draws with no gap between them are one word. "active" is not found in `In<b>active</b>`. A margin of 1 px or
    more parts two words, and so does a line break, a button or an icon. A text that the page moves up or down out of its line is a word of its own, but a
    superscript is not. The padding of a tag in the line, for example of a search highlight, parts
    them only when it is more than a fifth of the font size. A word that goes on in the next line because the box is narrow is still one word.
  - Japanese, Chinese, Thai, Lao, Khmer and Burmese put no space between words. In these scripts, a text is also found in a longer word.
    A Korean text must start at the start of a word, but a particle can follow it.
  - With `exact`, the text is the whole text of one element, in the letter case that the page shows: a CSS `text-transform` counts. A component that draws more text round its own text does not match.
  - The text of a toast also matches in a longer word.
- `found` in an `sf_wait` result is the text of the element that matched, cut to about 200 characters. It is the first copy that shows, and the text of a box only when no other text shows it. The check in `sf_scenario` keeps it.
- `TEXT_LEFT` from `sf_wait` with `stays`: the text showed, but in the next 3 s it left, something covered it, or the page moved to a different page.
  `afterMs` tells how long it showed, `coveredBy` names the cover, and `movedTo` is the address of the other page. A text that also shows on the other page
  is not "still there". A reload, a dialog of the page that closes, and the home and the list of one object are no other page. A different list view and a related list are. The check in `sf_scenario` keeps all three. The 3 s are not a part of `timeoutMs`. If the page does not answer
  during the 3 s, the code is `TIMEOUT`.
- `TIMEOUT` from `sf_wait` says when only a box that this session typed in holds the text. Such a box proves no save: read the value with `sf_api` or `sf_assert_field`.
- A `gone` for a text that was not there takes 3 s, also in a replay. With `any`, a different condition can win before that.
- `neverSeen`, `neverSeenSince`, `coverUnchecked` and `inBox` of an `sf_wait` are in the result, and in its check in `sf_scenario`. They do not
  change the verdict, so read them before you trust a PASS.
- `maybeUnsaved` comes with `inBox` when the session typed in the box that met the `sf_wait`, or when a user can still edit that box. The value is
  possibly not saved, so the check is weak. Such a wait takes 3 s, or less with a shorter `timeoutMs`, because the page can show the text in a better place. Read the saved value with `sf_api` or `sf_assert_field`.
- `neverSeen` knows only the page text just before each action, each page open and each `sf_login_as`, the text that a wait saw, and the toasts.
  Thus it can also show for a text that you saw only in `sf_page_snapshot`, `sf_lwc_read` or `sf_screenshot`. With `exact`, it can also show for
  a text that the session read only as a part of its line. The session keeps 2,000,000 characters. After it drops older text, `neverSeenSince`
  replaces `neverSeen`.
- Text with nothing drawn is not shown: a font size of 0, a place off the page that no scroll gets to, `content-visibility: hidden`, or a closed
  `<details>`, which shows only its first summary.
  `sf_wait` takes it as gone, also when only a part of the text is not drawn. `sf_assert_field` answers `FIELD_NOT_SHOWN` with `hidden: true`, also
  for a part of the value, but it reads a value that is cut off at the end of its box. An opacity of 0 and `slds-assistive-text` still count as shown.
- `FIELD_NOT_SHOWN` from `sf_assert_field` with `shows`: the one field on the page with the label is a different field, for example `Contact.Rating` in a panel of
  a related record. `shows` gives its object and its name, also in the check in `sf_scenario`. Open the tab that holds the correct field first. A field without a name on the page is read.
- `visible` of `sf_measure` and `sf_on_top` is 0 for an element that CSS hides with `visibility` or `content-visibility`. `inView` of `sf_measure` does not count it.
- `density` in the result of `sf_measure` and `sf_on_top` is the display density of the page: `Comfy` or `Compact`. Each user has a display density, thus two
  users can see two layouts of the same page. `MEASURE_MISMATCH` gives it in the evidence. `sf_whoami` gives it for the first page of the session.
  - `density` is `null` when the page does not tell it: a page that is not Lightning, a page that did not load fully, or a page that closed.
    It is also `null` when Salesforce gives a density that the tool does not know, or when the page loads again at a different density during the reading.
    `null` does not mean `Comfy`.
  - No tool sets the density. A user changes it in the user menu (`View profile`), and `Refresh Now` saves it and loads the page again. Immediately after
    that click, `density` can be the old value. Do an `sf_wait` for `Refresh Now` with `gone: true` first.
  - To make a saved route check its density, do an `sf_measure` with `expect: { "path": "density", "value": "Compact" }` on an element of the page. A replay at a
    different density then fails, and `null` also fails. Do the layout check also: the density alone does not show the layout.
- `sf_measure` with a `selector` takes no `name`, `role`, `text`, `row` or `column`: the answer is `BAD_ARGS`. It reads each match, thus it also refuses `nth` without `relations`. Match 2 is `elements.1` in `expect.path`.
  A saved route with such a step also stops with `BAD_ARGS`, before its first step. Earlier versions ignored these keys, thus remove them from the step.
  An empty `selector`, or a call that names no element, component, modal or iframe, is also `BAD_ARGS`, before the first step of a route.
- `expect` of `sf_measure` has two forms: `path` with `value`, or `relations` with `to`. The second form compares the box of the element with the box of
  one other element, for example `{ "relations": ["leftOf", "sameRow"], "to": { "name": "Add" } }`. All the relations must be true.
  - `leftOf`, `rightOf`, `above` and `below` compare the two edges that are nearest. They set no maximum distance. `leftOf` does not tell that the
    two elements are in one row, thus add `sameRow`.
  - `sameRow` is true when the two boxes share a minimum of half the height of the shorter box.
  - `alignedLeft`, `alignedRight`, `alignedTop` and `alignedBottom` compare one edge. `centredX` and `centredY` compare the centres. To check that an
    element is in the centre of a box, give the box as `to`.
  - `tolerance` is 1 px when you do not give it, because a browser rounds. It does not apply to `sameRow`.
  - `to` takes the keys that aim the element, and `selector`. Without a place of its own, the tool looks for it where the element is. No key names the
    page around an iframe, a component or a modal. To compare with an element there, swap the two aims and use the opposite relation: aim the
    call at the element on the page, and `to` at the one inside. A `selector` cannot then compare each match, because `to` is one element.
    Keep the `recordId` in the call when `to` gives an `lwcApiName`: `to` has no such key, and the tool looks for the component on that record. A component
    that you opened with no record cannot be `to` by its `lwcApiName`.
  - A `to` with a `frame` and no element in it is `BAD_ARGS`, because the box would be that of the page inside. To compare with the iframe itself, give
    its selector: `"to": { "selector": "iframe[title='Report Viewer']" }`.
  - When more than one element matches `to`, the answer is `AMBIGUOUS`: give `nth`. When `to` is the element itself, or names no element and no
    place, the answer is `BAD_ARGS`.
  - With a `selector`, each match must have all the relations. No match gives `MEASURE_MISMATCH`. When more than 50 match and the first 50 pass, the
    answer is `BAD_ARGS`, because the tool did not read the others. When one of the first 50 fails, the message also tells how many it did not read.
  - `MEASURE_MISMATCH` gives the two boxes in `actual`, and the relations that are not true in `failed`. An element that has no box, or that CSS hides, has no relation.
- `control` in the result of `sf_measure` is what a screen reader gets for the element. Chrome's accessibility tree gives it. It is there with `control: true`, or
  when `expect.path` is in it, for example `elements.0.control.name`.
  - `role` is the word that Chrome uses, and it can be different from the ARIA word. An `<img>` is `image`, a date box is `Date`, and a `lightning-input` toggle is `switch`.
  - `named` is `false` when `name` has nothing that a person can read, for example only spaces or characters of an icon font.
  - The states are `disabled`, `checked`, `expanded`, `selected`, `pressed`, `required` and `readonly`. `disabled` is always there. A different state that is not
    there is not known: it is not `false` (L71 in [Known limits](known-limits.md#layout-readings)).
  - An element that Chrome keeps out of the tree has the role `none`, and `ignored` gives the reason.
  - For a label, `control` is that of the control that the label is for. SLDS hides a checkbox or a toggle and draws its label. `rect`, `styles` and
    `contrast` stay those of the label.
  - For a `text`, `control` is that of the control that holds the text: the nearest element above it that is a label, or has the tag or the role of a control. A text that no control
    holds gives its own reading. An element that only takes the focus (`tabindex`), for example a dialog, a card or a region that scrolls, is not such a control.
- `contrast` in the result of `sf_measure` is the contrast of the text in the element, as WCAG 2 AA (1.4.3) measures it. It is there with `contrast: true`, or when `expect.path`
  is in it. To check it, use `expect: { "path": "elements.0.contrast.ok", "value": true }`. With a `selector`, this path checks only the first match.
  - `needs` is 4.5, or 3 for large text (24 px, or 18.66 px and bold). `ratio` is the measured value, and `ok` tells if it is sufficient. When the element has more
    than one text, the answer is for the `text` with the lowest margin.
  - For a password, and for a text that CSS draws as dots, `text` is `password`. In the results of `sf_measure` and `sf_on_top`, `label` also has `password` in its place. The `- covered:` lines of a page snapshot also have `password`, but the other lines and the other tools can show a text that CSS draws as dots.
    `control.name` is the name that Chrome gives. Chrome gives dots (`••••`) for such a text, but it gives the `value` of an `<input type="button">` and a `placeholder` as they are.
  - A disabled control and its label have no minimum: `ok` is `true`, with `exempt: "disabled"`.
  - `unknown` gives the reason when the tool cannot calculate the contrast. Examples are a gradient, an image, a filter, a text shadow, a layer over the text, and colours that continue to change.
    There is then no `ok`. If a different text in the element is too low, the answer is that text, with `ok: false`.
  - When a text is not in view, or is below a fixed bar, the tool scrolls the page to read it, and then scrolls the page back. Thus the scroll handlers of the page run:
    a menu that closes on scroll can close, and a list can load more rows.
- `sf_press` with `to` is a check that Tab reaches a control. `key` is `Tab` or `Shift+Tab`. The tool starts where the focus is, and presses the key one time or more until the control
  has the focus. A control that has the focus at the start counts only when Tab moves the focus away and then back to it. A dialog can keep the focus on its one control with no move.
  The tool cannot tell that from a key that does nothing: it gives `NOT_REACHED`, and the message says that the control had the focus already. The answer has `presses` and `control`. Then press `Enter` or `Space` without `to`, and check what that did.
  - `to` has no component key (`lwcApiName`, `lwcNth`, `flexiPageApiName`) and no `recordId`, because the tool opens a page to find a component, and that moves the focus. Open the page first.
    If the name is there more than one time, give `nth`, `row` or a `selector`.
  - A `text` in `to` is for the control that holds it, as in `sf_measure` with `control`. An element above it that only takes the focus from Tab (`tabindex="0"`), for example a card, is such a control here. That control must have the focus, not a different control in it.
  - With `focusShows: true` in the call, the tool also checks that the focus shows, and the answer has `focusShows: true`. The tool compares pictures of the control, and of 8 px around it,
    with the focus and without it. A focus that does not show gives `FOCUS_NOT_SHOWN`.
    When the control with the focus is off the page, for example a skip link that stays above the top, or hides itself when it gets the focus, the evidence has `offPage: true`. A control with no box of its own, for example an `<area>` of an image map, gives `CANNOT_TELL`.
  - A text box can show its focus only by its text cursor, and WCAG 2.4.7 accepts that. `focusShows` is then `true`, with `shownBy: "text cursor"`.
  - To make the pictures, the tool takes the focus away from the control and gives it back, by script. Thus the blur and focus handlers of the page run, and an inline edit can save or close.
    An error that shows after the call can come from the tool. Without `focusShows: true`, the tool makes no pictures and the focus stays on the control.
- `NOT_REACHED` from `sf_press`: the focus did not get to the control in 200 presses. The tool stops before that when the focus comes back to an earlier control, or stays in one place for 10 presses.
  `stops` gives the last controls that had the focus. In a tab set or a radio group, Tab reaches only one item, and the arrow keys reach the others. Thus give the selected tab as `to`, and then press the arrow keys.
- `CANNOT_TELL` from `sf_measure` or `sf_press`: the tool could not measure the contrast, or could not tell if the focus shows, for example because the page continues to change, a picture failed, or the control left the window. It is not a pass and not a fail: report it as not measured. Its check record has
  `pass: null` and `weak: true`. It does not remove an earlier FAIL. A saved route that gets it stops there and fails.
  After a `CANNOT_TELL` from `sf_press`, the focus is usually on the control. Thus the saved route of a PASS keeps that press, without `focusShows`, and the next key goes to the same control.
  When the control does not have the focus at the end, for example because the page moved it, the evidence has `focusLost: true`, and the next key goes to a different place. The saved route does not keep such a press, as for an action that failed.
- `CANNOT_TELL` from `sf_prototype`: the tool compared no element, because of the focus or a hidden dialog. Do the step in `unread`, then compare again. The check record and a saved
  route are as for the other `CANNOT_TELL`.
- `TARGET_MOVED` from `sf_measure` with `relations`: one of the two elements continued to move for 5 s, thus the tool did not read the two boxes together.
  Wait until it stops, then measure again.
- `BAD_ARGS` from `sf_prototype`: the path is not the absolute path of an `.html` file that exists, `root` or a `selector` is not a CSS selector, or an `ignore` has no `reason`. It is also the answer
  when `ids` or `only` name an element that the file does not have, or when `only` names an ignored element. No element left to compare gives it too.
- `NOT_FOUND` from `sf_prototype`: `root`, a name in `press` or the `selector` of an `ignore` matches nothing, or the file draws no element. If the file needs the web to draw, the
  message tells you to save it as one file. It is also the answer when an open dialog is above `root`, or above the part of the page to compare: use `inModal` for the dialog, or close it.
  A component that has the open dialog in its own template is compared whole. When that dialog is a `<dialog>` that is open as a modal, the tool reads only the dialog.
- `AMBIGUOUS` from `sf_prototype`: more than one element of the file matches `root`. `TIMEOUT`: the file did not load in 30 s, or a `press` or a `text` took more than 5 s.
  The start of the separate browser is in the 30 s, also when it must start again. A browser that gave no page, that quit, or that did not close the page of the file in 2 s, is closed, and the next call starts another one.
  `TIMEOUT` is also the answer when the page does not give its elements in 30 s. Then nothing was compared, and the call is not a check.
- `NOT_FOUND` with `detached: true` from a `compare`: the page drew an element again during each read. The tool reads the page again for 30 s before it gives this
  answer. With `inModal`, it then reads the dialog that is open at that time. When the component or the dialog does not come back in 1 s, the answer comes at once. Nothing was compared: wait until the page is still, then compare again.
- `AMBIGUOUS` for a component (`lwcApiName`): more than one copy shows. `copies` gives the text of each copy and the components that it is in. When the page
  has the component in more than one place, `places` gives them. Give `lwcNth`, a number from 1. `nth` counts the elements in the component, not
  the components. An `lwcNth` with no `lwcApiName` is `BAD_ARGS`.
  - When the page has the component in more than one place, `lwcNth` is the number of the place, in the order of `places`. This is the order of the page's metadata,
    and the order on the screen can be different. The same number is always the same place, and the tool opens its tab. A number larger than the number of places is
    `NOT_FOUND`. When the page has no element for the place after its tab is open, the answer is `NOT_ON_PAGE`: a visibility rule can hide it. A copy that a
    different component draws is not a place, thus it has no number.
  - When the page has it in one place or in none, `lwcNth` is the number of the copy in page order. A number larger than the number of copies that show is `NOT_FOUND`.
    The tool waits a maximum of 5 s for that copy and for a second one, and then until the count of the copies stays the same for 1 s.
- `AMBIGUOUS` from `sf_assert_field`: more than one field on the page has the label, for example in the panel of a related record. The tool reads the one that
  the page names as this field. When more than one field has that name and they show the same value, it reads that value. If no field has that name, or
  the values are different, the tool gives this error, with `count` and `copies`, and records no check.
  Read the stored value with `via: "api"`, and check what the page shows with `sf_wait`.
- `START_TIMEOUT` from `sf_start` also occurs when the start deadline stops `sf_start` before it opens `app`: while it
  reads the app list, loads the page or waits for the app. This occurs when 60 s or less of the deadline was left
  when `sf_start` started to open the app. `APP_NOT_OPENED` is for an app that did not open in its own 60 s, and for
  `sf_login_as`.
- `sf_save` after a block: the close of the error dialogs stops at the save timeout, counted from the Save click. A
  block that shows late gets one more close step of 5 s, or of the timeout when it is shorter. Thus a blocked save ends
  at about the timeout plus 5 s, not at two times the timeout.
- `FORM_COVERED` from `sf_save`: a dialog that the tool does not close opened over the form. Lightning sets `aria-hidden` on
  the form when a dialog opens over it. When the tool finds the form hidden but it still shows, `sf_save` waits up to 2 s
  for that dialog. On a create, a dialog that opens later than that gives `CREATE_UNCONFIRMED`.
- `outcome: "duplicate"` from `sf_save` is not an error. A duplicate rule that lets the user save showed its alert, and the
  tool closed it. A panel that is open beside the alert, for example a utility panel, does not change this answer. A create
  that stored its record while an alert opened is `saved`, with the text of the alert in `pageErrors`.
- `FIELD_NOT_EDITABLE` from `sf_set_fields`: a picklist box that is disabled (`disabled` or `aria-disabled`), for
  example a dependent picklist whose controlling field is empty. The tool gives the error after about 0.5 s, with `disabled: true` in
  its evidence, and `controllerName` when the field has a controlling field. The tool waits up to 0.5 s for the box to
  become enabled, because a dependent picklist becomes enabled a short time after its controlling field is set in the same call.
- `VALUE_NOT_FOUND` from `sf_list` `filter`: the field is a picklist and its list does not offer the `value`. `options` gives the values that it offers.
  The tool closes the panel and saves nothing. The tool picks one value for each filter.
- `VALUE_NOT_FOUND` from `sf_set_fields` on a picklist: before the error, if the box shows the list as open
  (`aria-expanded="true"`, or, on a box with no `aria-expanded`, a list that shows), the tool presses Escape and waits up to 1 s for the dropdown to close. `dropdownOpen: true` in the evidence means that the dropdown stayed open. A value that the
  list shows only after the wait is clicked on the next pass, so it does not give `VALUE_NOT_FOUND`.
- `TIMEOUT` from `sf_set_fields` on a picklist: when an open list has not loaded its options, the tool waits for it
  again. Then it gives `TIMEOUT` ("its options were still loading after two waits"), not `VALUE_NOT_FOUND`. The tool
  takes `aria-busy="true"` on the list or its box, or a spinner that shows in the list, as a list that loads its
  options. UNVERIFIED: no org measurement shows which of these markers Lightning uses.
- `TIMEOUT` from `sf_set_fields` on a picklist: the box takes no click in the call's timeout, because an item covers it
  or it is not fully drawn. The message says "box took no click".
- `TIMEOUT` from `sf_save` with "Choose values to keep" in the message: another save changed the record, and the tool
  could not read that dialog in 10 s. Look at the page with `sf_modal` before you choose a value or save again. With
  "took no click" in the message, the Save button did not accept the click, and there is no conflict.

`sf_scenario` `end` does not throw when it cannot save a route. It returns `saved: false` with a `reason`:

- `SAVE_ROUTES_OFF`: `sf_start`'s `saveRoutes` is off, which is the default on a production org.
- `NO_STEPS`: the scenario holds no step.
- `NEGATIVE`: a negative scenario saves no route, because its step that fails on purpose is never captured.
- `NO_CHECK`: no check ran in the scenario, none ran after its page opened, or each one is weak. A check is weak when its `expect` copies
  a reading of the same run. The `name` that an `sf_press` with `to` gave is such a reading too, unless it was the `name` or the `text` in `to`. An `sf_wait` with `any` is weak when only an error toast met it and the condition names no `type`. The
  types are `success`, `error`, `warning` and `info`. An `sf_wait` with `gone` is weak when it has `cutShort: true`: `timeoutMs` ended before the 3 s.
  An `sf_wait` with `maybeUnsaved: true` is weak too, and a check that gave `CANNOT_TELL`, and an `sf_prototype` `compare` with `notCompared`. A check of only `density` does not count: it can fail a scenario, but it does not prove the layout. An `sf_wait` with `gone: true` on `Refresh Now`
  does not count either: it only shows that the density was saved.
- `NO_ENTRY`: the route does not open its own page, so it cannot replay alone. With a `message`, `sf_go` with `to: "back"` went to a page, or closed a window, that no step of the scenario opened.
- Any code from the table, when saving threw it, such as `NO_CATALOGUE` or `DUPLICATE_ID`.

`sf_scenario` `end` with `close: true` also closes the session, for the last scenario of a run. `closed` then has what
`sf_end` returns: `{}` when there is nothing to give back. The session stays open, with `closed: false`, when a failed check, on the page or of access, overruled the
result, when no check proves the PASS, when the route was not saved but can be saved by hand, when the call was cancelled, or when the
session was started again during the call. It is also `false` when the browser closed, or `sf_end` ran, during the call. `stillOpen` gives the reason and what to do. When closing the browser fails, `closed` is also `false`. That session has
no browser then, and `sf_end` only gives back what it recorded. The verdict is in the result in each case.

On a positive scenario, `sf_scenario` `end` reads the last record of each check. A retry that passes removes a FAIL only when it is the same check.
A weak pass does not remove a FAIL. To remove it, do the check again in a way that is not weak.
Two records are the same check when all of these are the same:

- The tool, the expected value and the target. The target of an `sf_measure` or an `sf_on_top` is the element, `lwcNth` included. With `relations`, it
  also holds `to` and the tolerance, and the sequence of the relations is not important. The target of an
  `sf_wait` is its `lwcNth`, when you give it: waits on two copies of a component are two checks. Without `lwcNth`, a wait has no target, and a wait for the
  same condition in a different component is the same check. A wait that passes with `lwcNth` also removes an earlier FAIL of the same condition without
  `lwcNth`. A pass without `lwcNth` does not remove a FAIL with one, because it does not tell which copy passed.
  The target of an `sf_press` with `to` is the `key` and `to`. A call with `focusShows: true` and a call without it are two checks.
  The target of an `sf_prototype` `compare` is the file, `root`, `press`, `text`, `only` and the place on the page. `ignore` is not in it.
- The user, in `user`. An `sf_api` read with `as: "admin"` has the owner of the org alias as its user.
- The page size, in `viewport`, when the check reads the page. An `sf_wait` in a popup has the size of the first page. After `sf_viewport` resizes a popup
  that opened with its own size, a wait in it has the size of the popup and `popup: true`, thus it is a different check. An `sf_api` check and an `sf_assert_field` with `via: "api"` have no `viewport`.
- The display density, in `density`, when the check reads the page and the checks of that user in the scenario name two densities. Thus a pass at `Compact` does not
  remove a FAIL at `Comfy`, and the scenario gives a FAIL. When the page does not tell its density, or loads again at a different one during the check, an `sf_measure` or
  an `sf_on_top` check has `density: null`, and other checks have no `density`. Such a check has the density that the checks before and after it name, if both name the same one.
  If they do not, or if an `sf_wait` for `Refresh Now` is between them, the check removes no FAIL. Its own FAIL goes away only
  when the same check passes at both densities after it. The tool reads the density for a maximum of 1 second.
  A check of only `density`, and an `sf_wait` with only `Refresh Now` and `gone: true`, do not use the density: a retry of them is the same check.

Use one scenario for each density, so that the report gives a verdict for each.

The `kind` of a scenario does not change while the scenario is open. A `plan` that changes it gives `BAD_ARGS`, and the tool applies nothing of that call.
An open scenario that no plan named is positive. End the scenario, plan it with the other `kind`, then start it again.

`sf_scenario` `end` also reads the last answer of each access check that `sf_verify_checks` ran on the session, for the org of the
session. It finds the checks by the `requirement`: the text in the plan and the text in the check must be the same, but case, spaces,
quotes and a full stop at the end do not count.

- A `[verified]` FAIL line for a persona that a step of the scenario ran as changes a PASS to a FAIL, for a positive and for a negative
  scenario. `end` returns the line in `access`, with `overruled: true`. When the org does not tell the persona, the line counts too,
  and `personaUnread` in the result says why. A permission set that needs a session activation is not compared.
- A FAIL line that is `[predicted]`, or that is for another persona, does not change the verdict. `end` returns it in `accessWarning`.
- A `[verified]` PASS for the same line of the same check removes the FAIL. The same check has the same `id`, `kind`, `requirement`,
  `persona` and `expect`. If the check then asks about another object or field, or that line gives NEEDS BROWSER, the old FAIL becomes a
  warning.
- `sf_end` returns in `access` each FAIL line that no ended scenario of its requirement and persona had.
- A call of `sf_verify_checks` counts for no scenario before `sf_start`, with an org alias of another user, or with no session while a
  named session is open. Its answer says so in `note`.

A route that `end` saves does not contain an `as: "admin"` read of `/queryAll` that has no `expect`: the agent reads the records of its run with it.

The words that `verify` prints for a check (`BAD_CHECK`, `UNCOVERED`, `ERROR`, `UNKNOWN`, `NOT_STATIC`, `NEEDS BROWSER`) are results, not error codes. They are in [Verify a metadata change with no browser](#verify-a-metadata-change-with-no-browser). The CLI exit codes are there and in [Replay in CI](#replay-in-ci).

## Environment variables

These are the `SF_TESTER_*` variables that the code under `src/` reads.

| Variable | Default | What it does |
|---|---|---|
| `SF_TESTER_BROWSER` | `chrome` | The browser Playwright drives; `chromium` for Playwright's own. Any other value goes to Playwright as the browser channel. |
| `SF_TESTER_MAX_SESSIONS` | 4 | Browser sessions open at once, one per running tester. At the cap, `sf_start` refuses with `TOO_MANY_SESSIONS`. |
| `SF_TESTER_IDLE_MS` | 30 minutes | When an idle session closes, in milliseconds |
| `SF_TESTER_CAP_IDLE_MS` | 2 minutes | At the session cap, the session idle longest past this time (a tester that ended without `sf_end`) gives way to the new one. In milliseconds. |
| `SF_TESTER_COMBINATIONS` | the bundled `combinations.json`, for reading | Your own combinations catalogue, used when the session's `sf_start` was given no `catalogue`: the order is that `catalogue`, then this variable, then the bundled file for reading. Routes are saved to the first of the two that is set; with neither, a save is refused with `NO_CATALOGUE`, and `replay` needs `--catalogue`. |
| `SF_TESTER_PROMOTE` | `auto` | Who promotes a saved route. `auto` lets `sf_scenario` `end` save a route with no literal left as tested, and the tester promote a route when it saves with `promote`. `manual` leaves every route to a person. An unknown value reads as `manual`, with a warning. |
| `SF_TESTER_IMPROVEMENTS` | `~/.sf-tester/improvements.jsonl` | Where testers record the gaps they hit |
| `SF_TESTER_CHECKS` | none | The check file for `verify` when `--checks` is not given. With neither, `verify` stops as bad usage. |
| `SF_TESTER_REPLAY_SIDE_EFFECTS` | unset | `1` makes `replay` run the routes marked `sideEffects`, as `--side-effects` does. |

The tests read `SF_TESTER_ORG`, `SF_TESTER_USER` and `SF_TESTER_REPLAY_ONLY`: see [Tests](#tests).

## Tests

Run only the tests that your change reaches:

```sh
node test/run.js --since main          # the test files that the diff from main reaches
node test/run.js --since main --list   # print them, and do not run them
```

- The command compares each changed file with the merge base of the ref and `HEAD`. It also reads the edits that are
  not committed and the new files. It finds the declarations (functions, constants, tools) that changed.
- `test/reach.json` records which declarations each test file ran. A changed function selects the test files that ran
  it. A changed constant, or a function that runs in the page, selects the test files of the code that names it.
- A changed test file selects itself. A test file that names a changed file by its path is always selected.
- A source file that is newer than the record selects the test files of the code that names it. A test file that is newer
  than the record is selected by each file that it loads.
- A change to what `npm` installs (`package-lock.json`, or `package.json` but not only its scripts) selects every test file.
- Before the tests run, the command prints the routes that the change reaches, and the `replay` command for them.
- It also names the test files that need an org and that use a changed file or one of its tools, and it counts those that
  only load one. The record does not know what these tests run, because they skip without an org: run them by hand.

`node test/run.js --record` runs the whole suite and writes `test/reach.json` again. Do this at the end of a round of
pull requests. The record can be older than the code: a test that started to call a function after the record was made is
not selected by a change to that function. The whole suite at the end of the round finds a failure of that type.

To run one test, give its name and its file:

```sh
node test/run.js --name "names reads the component a fixture file defines from its path" test/select.test.js
```

Give a subtest by its own name. Give it as `"parent > subtest"` when the code makes its name, or when two tests have a
subtest of that name: the command then runs nothing and prints the names. The command exits 1 when no test of that name
ran, or when that test was skipped. Do not use `node --test --test-name-pattern` for this: it prints `pass 1` when no
test has the name.

`npm test` runs everything. Run it once at the end of a round of pull requests, over all of them together. The org tests skip unless `SF_TESTER_ORG` (an org alias) and `SF_TESTER_USER` point at
a scratch org with `test/fixture` deployed. `SF_TESTER_USER` is the username of the fixture's platform user (from
`test/fixture/config/platform-user-def.json`), not the org's admin: the tests log in as it and expect its limits.

Before you close a goal whose pull requests changed `src/`, replay the routes that the goal reaches on that scratch
org, with `replay --since <commit the goal started from>`. Replay every tested route once at the end of a round of pull
requests. That replay finds a route that a change breaks in a way that `--since` does not follow. Also replay every
route by hand for a new Salesforce release, a new Chrome or a change to the org itself.

To replay every route:

1. Once for the org: do steps 1, 2, 4 and 6 of "This repo's validation org", then open the `SF_TESTER_USER` record
   once as the admin (the second half of step 5; the user already exists).
2. Run the replay. The two empty variables stop values left in your shell from changing the run:

   ```sh
   SF_TESTER_REPLAY_ONLY= SF_TESTER_REPLAY_SIDE_EFFECTS= SF_TESTER_ORG=<alias> SF_TESTER_USER=<platform user> \
     node --test test/combinations.test.js
   ```

   It skips only the routes marked `sideEffects`. It takes as long as a full `replay`: 60 to 85 minutes on a scratch org.
3. If a route fails, run it again alone with `SF_TESTER_REPLAY_ONLY='^(<id>|<id>)$'`. Close the round only when
   every route passes.
