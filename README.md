# sf-tester-agent

**Test a Salesforce change as each real user, from their access down to the pixel.**

*A Claude Code agent. It checks access first with no browser, reads colour, size and position from the page's CSS instead of a screenshot, and names the likely cause of a FAIL.*

It started with one question: can an AI agent learn to navigate the Salesforce UI without computer vision? The browser has already worked out each element's SLDS classes, colour, size and position, so the agent reads that instead of guessing from pixels. Its own MCP tools drive the page through Playwright and find their way from the org's metadata. The FlexiPage says where a component is, and the layout says which fields are required. A passing run saves its route, and CI replays it with no model.

I use it the same way on every feature. I settle the design in a prototype, build it, then sf-tester checks the built page against the prototype as each user who opens it. When something doesn't show, it checks access to say why.

Apex and Jest tests while I build. Test Driven Verification after.

## What it checks

- **[What each user sees.](#the-page-as-that-user)** 53 MCP tools, one per thing a user does, driven by Playwright in your installed Chrome, as the real user through Login As. It checks what a page, a modal or a hover panel shows that user. It finds its way from the org's metadata and the accessibility tree, never from screenshots. Lookups, Dynamic Forms, list views, vanishing toasts and covered text are handled once, in code.
- **[How it looks, from the CSS.](#look-and-layout-from-the-css)** It reads each element's computed style: an SLDS class, an exact colour, a corner radius, a size in px. The expected value comes from the design system or the prototype, never from the screen.
- **[Keyboard, focus, name and contrast.](#look-and-layout-from-the-css)** When the brief asks for accessibility, it checks that Tab reaches a control and its focus shows, that a screen reader gets its name and state, and that its text meets WCAG AA contrast.
- **[Each user's access, layer by layer.](#access-layer-by-layer)** The reason a thing doesn't show. Before any page opens, it reads whether each user is set up. Then it checks permissions, field security, sharing, Apex class access and screen flows, for the persona's profile and permission sets. A failed check names its layer, and a missing permission names the permission sets that give it. When a page test fails, explain names the likely cause.
- **[Regression replay with no model.](#replay-with-no-model)** A passing scenario saves its tool calls as a route, and CI replays it with no model and no tokens. Each route is checked against the org first, and a stale one is refused by name. `--since` replays only what a diff can reach.
- **[Verdicts you can check.](#evidence-you-can-check)** Code decides PASS or FAIL from checks it can read back, such as a saved value or a shown text, and on a positive scenario it can overrule the agent. Every pass needs a control: a check that could have failed. The tester can't deploy or edit code. Where it loses, and where a verdict can still be wrong, are listed below.

[Why](#why-test-as-the-real-user) · [How it works](#how-it-works) · [Why its own tools](#why-its-own-tools-not-a-skill-and-playwright) · [The page](#the-page-as-that-user) · [Look and layout](#look-and-layout-from-the-css) · [Access](#access-layer-by-layer) · [What runAs can't see](#what-runas-cant-see) · [Replay](#replay-with-no-model) · [Evidence](#evidence-you-can-check) · [Where it loses](#where-it-loses) · [Known limits](#known-limits) · [Install](#install) · [Use](#use) · [Roadmap](#roadmap) · [Reference](docs/reference.md)

---

## Why test as the real user

Every user sees a different Salesforce. Most agentic testing patterns assume one UI. For a web page or a mobile app, you map the screens once, then rerun the scenarios to catch bugs and verify the work. On Salesforce, the UI depends on who is looking. A salesperson and their manager open the same record and can get a completely different UI: a different page, different fields and buttons, and different records, because profiles, permission sets, page assignments and sharing decide what each user sees. A UI map is true only for the user who made it, so a Salesforce test has to say who it runs as.

My coding agent's Apex has tests, and they cover the back end. An Apex test can check access, too. Salesforce's docs say that under `System.runAs`, "that user's sharing rules and object-level and field-level permissions are enforced" ([Apex docs on `runAs`](https://developer.salesforce.com/docs/platform/apex-dev/references/apex-dev/apex-testing-tools-runas.html)). For plain DML and SOQL I measured the last two. They hold from API 67.0, and they didn't at 66.0.

But a test proves the access it sets up. The real user has their own profile, permission sets, sharing and restriction rules. `runAs` ignores Apex class access. A field a layout makes required is enforced only by the UI. Page assignment, component visibility, and app and tab access live in the UI, where no Apex test looks.

That access layer is the platform's. I don't own it, so I test around it: as the real user, in the UI. sf-tester doesn't replace QA.

When something fails, it looks for the cause: a missing permission, a component that isn't on the page, an error the component threw.

The same requirement on the same scratch org, as the same user, with the same model (Claude Sonnet 5.5), one run each: "The Standard User can open the Case but cannot delete it."

| | A generic agent (Playwright MCP + read-only sf CLI) | sf-tester |
|---|---|---|
| **Order** | Opened the browser first. Read the profile's permissions last, with the CLI | Checked access first: Apex under `runAs` in a check-only deploy, 4 of 4 passed, before any page |
| **Finding the way** | Explored the UI: 21 model turns, 25 tool calls | Took a saved route from its catalogue, the JSON file that holds them: 10 model turns, 16 tool calls |
| **Proof** | No Delete in the page's menus, and the profile's permission | `deletable: false` from the UI API as that user, and the Subject on the page and in the saved record |
| **The next run** | Wrote a 66-line Playwright script when the brief asked for one. It needed one fix, then replays with no model: PASS in 46 s | The saved route replays with no model: PASS in 36 s |
| **Time** | 78 s | 106 s |
| **Verdict** | PASS, correct | PASS, correct |

Both got it right, and the generic agent was faster. For one check, use it. It ran with my [bench prompt](bench/pw-tester-cli.md), and plain Claude Code with the same tools got it right too. sf-tester's 10 turns cover a two-requirement brief and its access check.

What sf-tester adds is a developer's order, and what stays after the run.

## How it works

```mermaid
flowchart LR
  A["Access, no browser<br/>runAs in a check-only validate,<br/>and reads of the org"] -- PASS --> P["The page, as each user:<br/>what shows and how it looks,<br/>read from the page and its CSS"]
  A -- FAIL --> F["The failed layer, named"]
  P -- PASS --> R["A saved route,<br/>replayed in CI with no model"]
  P -- FAIL --> X["Explain: the likely cause,<br/>from metadata"]
  R -- FAIL --> X
```

1. **Preflight.** With no browser, `sf_preflight` reads each named user's Login As, app, named objects and records, and a changed component's placement. A gap ends the run with one `SETUP NEEDED:` list, unless no requirement covers that user.
2. **Access.** It runs your check file, or writes `grants` and `recordAccess` checks that you can keep.
3. **The page.** It logs in as each user and opens the page the way they would, finding it from the org's metadata. For each requirement it checks what that user sees: a field's value, a modal's contents, a hover panel, a button that should or shouldn't be there, and how it looks from the CSS. Then it tries to break the change. When a requirement lets only some of your users see or do something on a page, it also runs as the one with the least access among the rest, never as an admin. The report says what blocks that user, or that nothing does, and missing access there isn't a FAIL. Each extra run is one more scenario, often with one more login. Code decides each check from what it reads back, never from a screenshot.
4. **The report.** What to fix comes first, then the records it made, then each scenario's evidence and control. A missing permission or placement is a FAIL with its cause, except missing access in an extra run. It never fixes the org to make a test pass.
5. **Explain, on a FAIL.** It reads metadata for the likely cause: the automation that last writes a field that didn't hold, the validation rule or required field that blocked a save, or the Apex call that failed. It also reloads a page that showed another value than the record, to see whether it was stale. A cause is marked predicted, and it never changes the verdict ([Explain a FAIL](docs/reference.md#explain-a-fail)).
6. **The route.** It's saved with its persona, for CI.

From a checkout of this repo:

```
node path/to/sf-tester/src/cli.js verify --org my-scratch --checks verify-checks.json --since origin/main
node path/to/sf-tester/src/cli.js replay --org my-scratch --catalogue my-routes.json --junit replay.xml
```

Both run with no model and exit 0 on a pass, 1 on a failure, 2 on bad usage. `verify` needs no browser. `--help` prints the usage. Every flag: [docs/reference.md](docs/reference.md).

## Why its own tools, not a skill and Playwright

I could have written a skill and given my agent the Playwright MCP server. For one check that works: in my runs a generic agent was as accurate and faster. I built tools so the agent doesn't work out the same Salesforce behaviour on every run, and so what it proves stays true after the run.

- **Lightning is handled once, in code.** Lookups, Aura and LWC comboboxes, toasts a reload would drop, and covered text, through shadow roots. A skill would teach the model each of these on every run, and it can miss one on any run: on a covered status text, the generic Playwright agent caught 0 of 3, and sf-tester 6 of 6 once covered text failed with `TEXT_COVERED` ([bench](bench/README.md#other-measurements-the-readme-quotes)).
- **It finds its way from metadata.** The FlexiPage, the layout and the permission sets say where a component is and who can use it, so the agent doesn't explore the screen.
- **A failure has a name.** A tool fails with a code a developer can act on, such as `FIELD_NOT_ON_FORM`. Not every catch gets one yet: in my defect runs, some came back as raw timeouts. The generic agent kept no check records, so its catches were only in the prose of its reports.
- **A route is a list of tool calls, so it replays with no model.** A passing run saves its calls. CI replays them, and refuses the route with a named cause when the org changed. With nothing saved to compare, it runs and says the check was unknown. A generic agent can save its run too, if its instructions tell it to write the steps down as a Playwright script; I haven't measured that setup. What I measured is a route against a generic agent that drove the page again with the route as its guide: 4 model turns against 11, and 169k cache-read tokens against 440k ([bench](bench/README.md#results-of-the-run-on-2026-10-20), 18 runs per arm, where an arm is one agent setup).
- **The tester changes the org only the way its user can.** Each of the 53 tools has a safety class, writes data only through the UI as the session's user, and takes no free URL or request body. No tool writes metadata, except a list view filter the same test removes. The generic Playwright server can open local files, so my bench wrapped it in a guard hook that refuses any page that isn't `http` or `https`.

The cost is real. In the same bench, the tool schemas added about 10k tokens of starting context over the generic agent ([measured](bench/README.md#other-measurements-the-readme-quotes)). They load on demand now, but the agent still carries each schema it loads. And a run where I tried to break the tools found 93 problems ([docs/known-limits.md](docs/known-limits.md)).

## The page, as that user

The page tells you what a user gets. There's one MCP tool per user action, 53 in all, and a run's calls become its route.

| What a user does | Tools |
|---|---|
| Reach a page | `sf_open_record`, `sf_open_tab`, `sf_open_list`, `sf_open_related_list`, `sf_search`, `sf_go`, `sf_map_feature` |
| Fill and save a form | `sf_create_record`, `sf_edit_record`, `sf_edit_inline`, `sf_set_fields`, `sf_fill`, `sf_save` |
| Act on a page | `sf_actions`, `sf_launch_action`, `sf_list`, `sf_click`, `sf_drag`, `sf_press`, `sf_hover`, `sf_upload_file` |
| Check what it sees | `sf_assert_field`, `sf_wait`, `sf_toasts`, `sf_modal`, `sf_measure`, `sf_on_top`, `sf_page_errors` |
| Be someone else | `sf_login_as`, `sf_whoami`, `sf_api` with `as=user` |

- **It logs in as the real user.** `sf_login_as` switches the whole browser, then proves the page runs as that user (`WRONG_USER` otherwise). On a test org, 27 user changes each landed right, in under 4 s.
- **No vision.** It reads the accessibility tree, and never navigates by screenshot or by guessing a URL. Each session runs in a named app, opened by URL, so the user's last-used app stays as it was.
- **A save is confirmed.** `sf_save` returns saved, blocked or conflict. Every typed value is read back, so a box that cut it fails `VALUE_NOT_SET`.
- **Shown means a user can see it.** Covered text fails `TEXT_COVERED`. On a seeded overlay defect, that took sf-tester from 0 of 6 catches to 6 of 6. The generic Playwright arm caught 0 of 3 ([measured](bench/README.md#other-measurements-the-readme-quotes)).
- **Coverage is published.** 308 of 510 App Builder components driven, 112 of 176 LWC base, 155 of 273 Aura, 46 of 94 flow screen ([docs/coverage](docs/coverage/)). Most of the unticked ones need a licence, an edition or a setting that the test org doesn't have, or show nothing a user can work.

Every tool: [All tools](docs/reference.md#all-tools). Every error code: [Error codes](docs/reference.md#error-codes). What a tool can't do yet: [Limits](docs/known-limits.md#limits).

<details>
<summary>What the page tools handle, beyond the reference</summary>

- **Forms.** `sf_set_fields` sets text, number, picklist, checkbox, lookup, date, datetime, multi-select and time fields in one call, dependent picklists in any order. A lookup goes by record name or a 15- or 18-character Id. Same-name records give `AMBIGUOUS` with their Ids, and polymorphic lookups switch object. A datetime is typed as wall time in the user's time zone. Seconds, impossible dates and the repeated hour when daylight saving ends are refused with a code. A date, time or number box is blurred so it parses, and a value it didn't keep is reported. `sf_form_model` reads a Dynamic Forms page, or the Create layout for New. A route records which model it ran on, and a later run on the other fails `SOURCE_MISMATCH`. `sf_assert_field` reads dates as ISO, address parts inside the shown address, and numbers bare or as shown. When two fields on the page have the same label, it reads the one the page names as that field, or answers `AMBIGUOUS`.
- **New records.** `sf_create_record` presses New as a user does, picks the record type in the picker, and never opens the form by URL. `CREATE_UNCONFIRMED` says the record exists, so it isn't created twice.
- **Saves.** A save that leaves the record page is confirmed from `SystemModstamp`, `LastModifiedById` and each value the form held. A save conflict returns Salesforce's "Choose values to keep" dialog, and nothing is written until the tester picks. A duplicate rule's alert is its own outcome, `duplicate`, with the alert's text, and a second save goes through.
- **Lists.** `sf_list` sorts, searches, selects, edits, mass edits, changes owner, deletes, filters, and switches Table, Kanban and Split View. Changes other users would see are undone in the same test. `sf_actions` applies Dynamic Actions rules.
- **What shows.** Each page gets a `force:showToast` listener before Aura loads, and an LWC toast is read off the page for up to 5 s. Each action starts a new toast window, so an old toast never passes a later step. `sf_modal` answers `open: false` instead of throwing, and still finds a dialog hidden from assistive tech. `sf_wait` matches whole words, so a wait for "Active" doesn't pass on "Inactive", and it returns the text it found. "Not Approved" still holds "Approved", so `exact` asks for an element's whole text. Text cut off by a collapsed box or an off-stage carousel slide isn't shown, and nor is text at font size 0 or off the page. Text under a fixed bar is scrolled into view, read, and the scroll put back. A redraw's second copy of a control is counted again before `AMBIGUOUS`.
- **Finding the way.** `sf_map_feature` maps where each component sits, the tab path to it, and the dialogs its buttons open. Asked for the way to one of them, it returns the steps and marks each hop as known from metadata or from code. `sf_lwc_read` says how it found a component, and one shown more than once is `AMBIGUOUS`, listing each copy. `lwcNth` picks one. Clicks can be narrowed to a row, a column or an nth match, and a click that opens a menu returns the popup. A click that misses returns what the words did match, and the component each sits in. A cut snapshot says it's cut. A wrong field or object name returns the real name with its namespace prefix, or the 10 nearest. With no users named, it opens nothing and asks, and won't test as the admin.
- **Behaviour.** The stacking, measuring and watching tools cross shadow roots and name the host. `sf_watch` reports the longest gap between samples, so a throttled page shows. `sf_on_top` works even under an open modal. A `sf_measure` selector sweep returns its count. `sf_apex` records the page's Apex calls with their return values. `sf_click` with `download` saves a download and returns its size. `sf_object_context` gives each user's access, and the validation rules, triggers and record-triggered flows that run on save.
- **Running.** `sf_api` with `expect` asks again every 500 ms, up to 120 s, for a value an async save writes. Results carry timestamps, `sf_start` returns the org's clock offset, and no result carries an access token. `sf_screenshot` with no path writes no file, and never replaces one. A gap a tool can't handle goes to `sf_record_improvement`, and a repeat counts up. Maintainers read the log with `sf_improvements`. The log lives outside the repo, since entries can name client components.

</details>

## Look and layout, from the CSS

The browser has already turned the SLDS classes and styling hooks into a computed style for each element. `sf_measure` reads it, so a check holds the exact value: `rgb(6, 106, 254)`, not "blue".

| The design says | sf-tester reads |
|---|---|
| A colour, a font, a corner radius, a shadow | `sf_measure` with `styles`: the computed value, such as `background-color` or `border-radius` |
| An SLDS class or styling hook | `sf_measure` with a `selector`, such as `button.slds-button_brand`, or a hook such as `--slds-g-color-accent-container-1` in `styles` |
| A size or a position | `sf_measure`'s box, in CSS px, with a tolerance |
| One element against another: left of, in one row, aligned, centred | `sf_measure` with `relations` |
| A whole screen, drawn as a prototype | `sf_prototype`: each element's label, state and place, and the colours and sizes the prototype's own CSS sets |
| Shown, not covered or cut off | `sf_on_top`, and `visible` in `sf_measure` |
| Not faded, by its own CSS or a parent's | `drawnOpacity` in `sf_measure`: 1 is not faded |
| A hover or focus style | `sf_hover`, then `sf_measure` |
| A narrower window | `sf_viewport`, then `sf_measure` |
| Text that wraps or is cut off | `sf_measure` with `textBox` |
| Text contrast, WCAG AA | `sf_measure` with `contrast` |
| What a screen reader gets: role, name, state | `sf_measure` with `control` |
| Tab reaches it, and its focus shows | `sf_press` with `to` and `focusShows` |

- **The expected value comes from the spec,** the design system or the prototype, never from the first run's screen.
- **A prototype is checked element by element.** Add a `Prototype: /path/to/screen.html` line to the brief. `sf_prototype` draws the file and compares each control, heading and text with the built page. The run ends with the elements that got no check. It doesn't compare alignment, distances or pictures, or see that something covers an element ([L73](docs/known-limits.md#prototypes)). It's new, and I've tested it on one screen ([how it works](docs/reference.md#check-a-page-against-a-prototype)).
- **Each state the design draws gets its own scenario,** such as empty, loading, error or the view of a user with less access. The tester adds no scenario for a state that the requirement, the brief or the prototype doesn't draw or name. Except on a production org, it still runs its own checks that try to break the change. If the page doesn't reach a drawn state when it should, that's a FAIL. A state the tester can't cause, such as a server error, or one too short to see, such as a spinner on a load under 1 second, is reported as not tested ([how it works](docs/reference.md#check-each-state-of-a-design)).
- **A value is compared exactly as the browser writes it,** letter case included. A computed colour reads as `rgb(6, 106, 254)`. A styling hook reads with any `var()` resolved and in the letter case the org declares, so the SLDS docs' `#066AFE` is `#066afe` in the org.
- **Only a box size, a position or a relation takes a px tolerance,** and of the relations "in one row" takes none. A style such as `border-radius: 240px` must match exactly.
- **A relation between two elements is one check,** such as "left of the Add button" or "in one row". It reads both boxes together, and a miss returns both. It compares where they sit, not whether a user sees them ([L67](docs/known-limits.md#layout-readings)).
- **CSS says what was set, not that a user sees it.** `sf_on_top` checks that nothing covers the element.
- **Accessibility checks aren't a WCAG audit.** Each one answers one question about one control or text. Contrast over a gradient or an image comes back as not measured, never as a pass. One saved route runs them on a fixture page, and it fails with a pale text and with a button out of the Tab order ([L69 to L72](docs/known-limits.md#layout-readings)).
- **Style checks are new.** One tested route checks a style: a brand button's SLDS class, styling hook, colours, radius and height against the SLDS 2 styling hooks, and each check fails when its expected value changes ([measured](bench/README.md#other-measurements-the-readme-quotes)). Most of my runs check what shows.

## Access, layer by layer

**Your Apex tests pass. Your users still hit a missing permission.** I kept hitting the same bug. The trigger works in my org, QA opens it as their persona, and it fails, most of the time on access. So the agent checks access first, layer by layer, for a real user with no browser, and a failure names the layer that failed.

Salesforce decides access in layers. sf-tester checks each one on its own, with no browser where the org can answer: object and field access as a test user under `runAs`, and a record as an active user with the persona's profile and exactly its permission sets. So a failure names the layer. On one org and one user, the lower layers named the right layer for 5 of 6 known pitfalls. The sixth, a restriction rule, took a rule read plus a read as the user. Two assertions took 0.68 s and 0.64 s, and both matched the browser ([measured](bench/README.md#other-measurements-the-readme-quotes)).

| Layer | Check | A failure names |
|---|---|---|
| The user, Login As and the app | `sf_preflight` | what the user can't reach, with the setup step |
| Object permissions | `grants`, under `runAs` | the missing verb |
| Field-level security | `grants` with a field, under `runAs` | the field verb, and a missing object verb |
| Custom and user permissions | `grants` with a permission | the permission and the sets that give it |
| Apex class access | `classAccess` | the class the user can't call |
| Sharing on one record | `recordAccess` | the verb on that record, and a sharing rule the branch changed |
| Screen flows | `flowAccess` | who can run it, its run context, and the grants its elements need |
| The page | `pageRequired`, `componentVisible`, then the browser | the layout, the component visibility, or what the page did |

- **A hand-off is cheap.** When a lower layer can't give a final answer (NEEDS BROWSER), a UI API read as the user answers what it can, and the page the rest. A hand-off never counts as a pass.
- **Every PASS still goes to the browser,** because access isn't the page. The one exception is a requirement about the user's own API call that names no page. It ends at a `[verified]` PASS (for a save, from a `record` check), or at a predicted one when the call can't be made.
- **The checks run in CI** with no model. The Apex ones use a check-only validate, so no data or metadata stays in the org. A changed rule, field, record type, layout, FlexiPage, profile, permission set or group, muting set, restriction rule, class, LWC bundle or flow that no check covers is `UNCOVERED`, which fails the run. A check that covers a changed profile, restriction rule or, for `grants`, muting set answers from the org's copy, so it is an ERROR until the org holds the change: deploy, then run it again.

Check kinds, restriction rules, muting, `--cascade` and `--matrix`: [Verify a metadata change](docs/reference.md#verify-a-metadata-change-with-no-browser). Measured releases: [Tested versions](docs/reference.md#tested-versions).

<details>
<summary>What preflight reads, beyond the reference</summary>

- Login As readiness reads the org setting, and that the user is active and not frozen. The alias's own user needs no Login As.
- A component in an app the user can't open is missing, whatever the component check says. A component check once passed for a user with zero apps, so the two are joined.
- An app goes by developer name or label, in any case. A label two Lightning apps share is `AMBIGUOUS`, naming both. The app item is marked predicted, because a user's own app list can differ for a standard app.

</details>

## What runAs can't see

`runAs` is the platform's own answer for object and field access, so a `grants` check on an object or field now runs as Apex under `runAs`, in a check-only validate. The branch files of the permission sets that the persona names go in too (with `--since`, only the changed ones). Muting and View All Fields come from Salesforce, not from my reads of permission rows.

But a test proves the access it sets up. I measured where that stops on a 14-item permission bench: one scratch org, one profile, a key I wrote. A plain `runAs` test class got 12 of 14 right. The two it missed:

- **Apex class access.** `runAs` ignores it, so the test passed for a user the page blocks. `classAccess` reads it.
- **A field only a layout makes required.** The API doesn't enforce it, so the test saw no required field. `pageRequired` reads the layout, and its answer is marked predicted.

And two it can't see by design:

- **Real records and real users.** A test sees no org data, so its persona has no shares. Rebuilt as a test user, a record shared by hand read as no access where the real user had it. `recordAccess` reads `UserRecordAccess` for a real user.
- **A session-based permission set.** A test has no session, so it can't activate one (I tried one route). For a persona that names one, a `grants` no and every `record`, `apex` or `flow` answer go to the browser.

On the same bench, `grants` under `runAs` got 9 of 9 of its items right. My permission-row reads had 1 wrong and 2 errors on those 9. Every `runAs` PASS now ends with what it didn't check, such as Apex class access and the page layer.

## Replay, with no model

A passing run's tool calls are saved as a route. `cli.js replay` runs them with no model and no tokens, and each step fails on a wrong result. So every push can get a UI regression check. What each line means, and how CI counts it: [Verdicts](docs/testing-fundamentals.md#verdicts).

- **Routes save themselves,** with their persona. Record Ids, and Names of records the run made, become `{{name}}` placeholders, so a route travels to another org.
- **Each route checks the org first.** With no browser, it hashes the app, the end page and each persona's grants. If any changed, no step runs, `STALE_ROUTE` names the change, and the route fails in CI.
- **A route starts with its access check.** Flip that check and the route fails at step 0.
- **Expected values come from the requirement,** never from the first run's screen, so a renamed tab fails the replay.
- **The agent is held to a known route.** When a positive scenario has a tested route, saved under its title or else for its requirement, the page tools are refused with `ROUTE_FIRST` until the agent replays it ([which route](docs/reference.md#first-run-then-every-push)).
- **A PR replays what it can reach.** `--since <ref>` picks routes by component, catalogue change, prototype file, tool file and renamed label, plus a smoke slice of about 36. It errs toward more routes, never fewer.
- **Flakes are counted.** A failed route runs once more on fresh records. A pass there counts as `passed on rerun`, and a route that fails twice stays failed.
- **A person approves three kinds of route before CI runs them:** a route saved as a logged-in persona, a remap (the route the agent saves to replace a stale one), and a doubtful route. That's one that edits a record it didn't make, met an error toast, waited for any of several results and got something other than a success toast, had a blocked save put right along the way, or holds a save that a replay would refuse. A replay counts the routes still waiting.
- **Measured.** 356 routes on a scratch org: 353 passed, 0 failed, 3 skipped (routes marked `sideEffects`, which replay runs only when asked), 56 min ([measured](bench/README.md#other-measurements-the-readme-quotes)).

Placeholders and remaps: [First run, then every push](docs/reference.md#first-run-then-every-push). Cleanup, exit codes and a GitHub Actions job, not run yet: [Replay in CI](docs/reference.md#replay-in-ci). This repo's routes: [validation org](docs/reference.md#this-repos-validation-org).

<details>
<summary>Replay details, beyond the reference</summary>

- A route with a layout check also gets an `sf_viewport` step at the size the check ran at.
- Hashes are content, never Ids or dates, and permission set grants are hashed by name.
- The guard reads the steps inside `sf_run_route` and `sf_save_route`, because a saved route runs later with no hook of its own.
- `sf_run_route` checks every step's arguments before any step runs. Under a budget, a route counts as one call.
- On the bench, every arm caught a renamed tab.
- `node test/run.js` runs only the test files that a diff reaches. CI runs the unit suite in 6 shards. It picks by file name alone, so a change to most files of `src/` runs them all there. A full replay of the routes took 28 to 40 min over 20 nightlies.
- The catalogue is also the benchmark: each new route adds a bench target. My own rule for this repo is a full replay at the end of each round of pull requests.

</details>

## Evidence you can check

I trust an agent's test only when it shows its work, so code holds the agent to evidence. Each verdict maps to a status from named ISTQB syllabi: [Verdicts](docs/testing-fundamentals.md#verdicts).

- **Code decides the verdict.** On a positive scenario, one failed typed check makes it FAIL whatever the agent said, with `overruled: true`. A retry clears it only as the same user, at the same page size and display density, and never with a check marked weak. An access check the org itself failed does the same to a scenario of its requirement, run as that user.
- **A PASS needs a check that could fail:** a saved value read back, a shown text, a record field, or a measured size. A screenshot, a toast or a component read is evidence, never a check. A copied value is flagged in one case: `sf_measure` or `sf_on_top` expects a px number or a style value that the same tool already read off the same element in that scenario. That check is marked weak, and a PASS with only weak checks says `weak: true`. A value copied from an `sf_api` read, or from an earlier scenario, isn't caught.
- **It doesn't work around a block.** In one run, all 3 exploring testers changed a record until a hidden tab showed, and reported PASS. With a rule that a coded error is the finding, the next day all 3 named the visibility rule and reported FAIL ([measured](bench/README.md#other-measurements-the-readme-quotes)).
- **It can't fix what it tests.** It has no shell and no edit tools, so it can't deploy or change code. A tester that can fix the build can also hide what's wrong with it.
- **It tests independently.** The brief carries the requirements word for word, never the author's tests or notes. It finds its negatives in the org.
- **The benchmark has controls.** Six arms, one a generic agent given the same org reads. A no-defect control expects PASS. A [held-out app](bench/README.md#held-out-corpus) has defects nobody on this repo seeded, and its full run has no results yet.

How it breaks a change and cleans up: [How to work](agents/sf-tester.md#how-to-work). On production: [On a production org](agents/sf-tester.md#on-a-production-org). How it sorts tool errors: [Report](agents/sf-tester.md#report). Safety classes: [docs/tool-guidelines.md](docs/tool-guidelines.md#rules). What it can reach: [SECURITY.md](SECURITY.md). Bench guards and method: [Before you start](bench/README.md#before-you-start) and [What the numbers mean](bench/README.md#what-the-numbers-mean). Keeping up with releases: [Maintenance](docs/testing-fundamentals.md#maintenance-across-salesforce-releases).

<details>
<summary>Evidence details, beyond the docs</summary>

- A guard inside each bench tester refuses any read that reaches the answer key, and a guard crash is a deny.
- [Known limits](docs/known-limits.md) says, for each case, whether its evidence was measured or read from code.

</details>

## Where it loses

The same 6 routes, 3 runs each, 18 runs per arm, before tool schemas loaded on demand ([bench](bench/README.md#results-of-the-run-on-2026-10-20)):

| Arm | Model turns | Cache-read tokens |
|---|---|---|
| A generic Playwright MCP agent, exploring | 12 | 460k |
| sf-tester, exploring | 10 | 455k |
| sf-tester, replaying the saved route | 4 | 169k |

All three passed 18 of 18. The Lightning tools alone barely beat the generic agent: 17% fewer turns, 1% fewer tokens. The saved route is the win. A generic agent given the same route as a guide still took 11 turns and 440k, so the win comes from a route the server runs, not from knowing the path. If you test a page once and never again, a generic browser agent is fine.

## Known limits

- **Break runs.** I tried to break it on three test orgs: 93 findings, each reproduced by a second agent. By class: 13 false passes, 39 false failures, 19 unclear errors, 13 components with no tool, 9 crashes or hangs. The fix list has 55 entries, 42 from that run and 13 since. 52 are fixed, and 3 in part. Until those 3 are fixed, a PASS or FAIL in [their open cases](docs/known-limits.md#open-a-verdict-can-be-wrong) can be wrong.
- **Lightning Experience only.** No Experience Cloud sites yet, and no Setup pages, because it never changes org settings. For Setup automation, see [sfdx-browserforce-plugin](https://github.com/amtrack/sfdx-browserforce-plugin).
- **English Lightning UI only.** Another language stops at once with `UNSUPPORTED_LANGUAGE`.
- **Screen flows are read, not run, in the access check.** Salesforce refuses to start one from Apex, so the browser runs the screens.
- **Access first isn't enforced yet.** It skips the access check on production, when the brief says to, or when you answer `no repo: skip the access check`. Its report says so.
- **Login As has edges.** It runs no login flow. It can disturb other sessions from the same alias on their next call.
- **The admin-alias gate is interim.** A custom admin profile without View All Data is refused even when it could read the org ([access checks](docs/known-limits.md#access-checks)).

## Install

Needs Node 24+, Google Chrome, Claude Code, and the Salesforce CLI logged in as an admin with View All Data. To test as a second user, turn on "Administrators Can Log in as Any User".

```
git clone https://github.com/drsaavedra/sf-tester-agent && cd sf-tester-agent && npm ci
claude mcp add sf-tester -s user -- node "$PWD/src/server.js"
mkdir -p ~/.claude/agents && ln -s "$PWD/agents/sf-tester.md" ~/.claude/agents/sf-tester.md
```

Link the agent, don't copy it: its hook finds `agents/guard.js` through the link. To save routes, give the brief a `Catalogue: <absolute path>` line. Everything else: [Setup](docs/reference.md#setup).

## Use

Open Claude Code in your Salesforce project and type the brief as your message, starting with "Use sf-tester to test this". From any other folder, give the repo path in the brief. Name the org, the Lightning app, the users by username, and the requirements. The users matter most: an admin never hits a missing permission. The tester doesn't read your `CLAUDE.md` files, rules or saved memory, so put any limit on testing in the brief too.

```
Org alias: my-scratch. App: Sales. Repo path: /path/to/my-project.
Personas: the alias owner and standard.user@my-scratch.example.
Catalogue: /path/to/ticket/routes.json
Requirement 1: The alias owner creates a Case from the New button with a Subject, and the record page shows it.
Requirement 2: standard.user@my-scratch.example can open the Case but cannot delete it.
```

Both requirements passed on a scratch org. The route saved for requirement 2 failed on both of its controls: a flipped check, and a run as the admin.

The route for requirement 2, from a brief that named the Standard User by profile, replayed as the Standard User:

```
step 0  sf_verify_checks  Standard User: Case read true, create true, delete false     PASS, no browser
step 1  sf_open_record    the Case, as the Standard User
step 2  sf_actions        the actions the page offers this user
step 3  sf_api            /ui-api/object-info/Case as the user: deletable false
step 4  sf_assert_field   Subject, on the page and in the saved record                 PASS
```

```
same route, check flipped to delete true    FAIL at step 0  VERIFY_NOT_GREEN
same route, run as the admin                FAIL at step 3  VALUE_MISMATCH: deletable is true, not false
```

That step 0 ran Apex under `runAs` in a check-only validate. A `grants` check does the same today, so nothing stays in the org.

A tool-call cap ends open scenarios as not tested, never PASS. Headed runs, testing a `git diff`, up to 4 testers at once and the `BLOCKED:` line: [Running a test](docs/reference.md#running-a-test).

## Roadmap

- **One-command install** as a Claude Code plugin.
- **The component glossary, checked each release.** The coverage tables and the release replay workflow exist. Its first run is the Spring '27 preview.
- **Access first, enforced.** The agent checks access before any page today. Next, the server refuses a page tool until that check ran.
- **Experience Cloud sites.**
- **Parallel replay.** Replay runs one route at a time today.
- **Bulk testing**, a different job from testing as one user in the UI, as a possible extension.

## Licence

Apache-2.0. Third-party code and credits: [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES). Security reports: [SECURITY.md](SECURITY.md).
