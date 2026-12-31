# Known limits

This page lists the cases in which a verdict of sf-tester can be wrong in this preview. It also lists the work that the tools cannot do, and the defects that this preview corrects.

## Where the list comes from

In the break run of 2026-11-14, test agents used the tools on three test orgs and tried to get wrong answers. A second set of agents did each finding again, and all 93 findings occurred again.

The 93 findings have these classes: 13 false pass, 39 false failure, 19 unclear error, 13 component with no tool, and 9 crash or hang.

- 55 findings are in 42 fix-list entries. They are the false passes, the false failures and one crash or hang defect of `sf_list`.
- 38 findings are in 29 limits.
- 13 fix-list entries came after the break run: 4 from a time zone test, 1 about `sf_api` queries and 8 from the access checks.

The fix list thus has 55 entries. This preview corrects 52 entries. It corrects 3 entries in part: F37, F38 and F39. The entries from F56 came later, and these numbers do not include them. This preview does not correct F57.

How to read the classes and the ids:

- False pass: the tool reports no failure, but the page or the org shows a different result. A PASS can be wrong.
- False failure: the tool reports a failure, but the page or the org is correct. A FAIL can be wrong.
- `F<n>` is the number of a fix-list entry. `L<n>` is the number of a limit.

## Open: a verdict can be wrong

Each row is the open case of a fix-list entry that this preview corrects in part, or F57, which it does not correct. The section "Fixed in this preview" gives the cases that are corrected.

### False pass (1 entry)

| Id | Tool | Case | Effect |
|---|---|---|---|
| F37 | `sf_on_top`, `sf_launch_action` | A `LightningAlert` or a `LightningConfirm` covers the page. | `sf_on_top` answers `modalOpen: false`, thus a check that expects no dialog gives a PASS. `sf_launch_action` does not return a dialog of this type. Both effects come from the code: no test did them. |

### False failure (3 entries)

| Id | Tool | Case | Effect |
|---|---|---|---|
| F38 | `sf_edit_record`, `sf_create_record` | The standard New or Edit dialog opens on a record page that has a custom Aura template (`lightning:recordHomeTemplate`). | The two tools do not find the dialog. This effect comes from the code review: no test did it. `sf_modal`, and `sf_click` and `sf_fill` with `inModal`, find the dialog. |
| F39 | `sf_assert_field` | You assert a Rich Text Area with its plain text, with `via: "api"` or `via: "both"`. | `FIELD_VALUE_MISMATCH`. The API value is the stored markup, for example `<p>`. |
| F57 | `sf_on_top`, `sf_wait` | You use `frame` for an iframe from a different domain, for example a Visualforce page, and the tool scrolls to its target. | The page around the iframe stays scrolled, because the tools put back only the scroll position in the iframe. Thus a later check can fail: in a test on a local page, `visible` of a button at the top of the page went from 1 to 0. No test did this on a Visualforce page. To put the page back, open it again. |

### Unclear error, crash or hang, component with no tool

No open fix-list entry has one of these three classes. The findings of these classes are in the section "Limits".

## Limits

A limit does not give a wrong PASS or a wrong FAIL about the page, with these exceptions. L28, L41, L43, L44, L57, L58, L61 and L64 to L66 can give a wrong PASS. L60 and L66 can give a wrong FAIL. For the other limits, the tool cannot do the work, or its error is not clear. There is no L13: that entry is F42, which this preview corrects. There is no L59: a later change corrected it. L31 to L35 did not come from the break run: they came from the corrections. L37 came from the `grants` check kind, L38 from the `recordAccess` check kind, L39 from the admin alias check, and L40 from the `drawnOpacity` reading. L41 to L43 came from the corrections to saved routes and to the list search, L44 from the check of long lists, L45 from the console apps, L46 from the browser prompts, L47 and L48 from `sf_go` and the keys of the browser, L49 and L50 from the pages that a click opens, L51 from the masked passwords, and L52 and L53 from the gaps that testers recorded. L57 to L61 and L64 to L66 came from the corrections to waits, field reads and verdicts.

### Forms and fields

- **L1** `sf_set_fields`: a dependent picklist while its controlling field is empty. The call waits 30 s and gives a raw `LOCATOR_TIMEOUT`. The answer does not say which fields were set. Set the controlling field first. Status: this preview corrects the 30 s raw wait. The tool answers `FIELD_NOT_EDITABLE` and names the controlling field, in about 0.5 s on a test org. The answer still does not say which fields were set.
- **L2** This preview corrects L2: `sf_save` when a duplicate rule alert opens after you press Save. If the rule lets the user save, the answer is `outcome: "duplicate"`. `pageErrors` gives the text of the alert. The tool closes the alert, and no record is stored. Call `sf_save` again to store the record. If the rule stops the save, the answer is `outcome: "blocked"` with the text of the alert. The answer has `errorDialogLeft` when an alert stays open. Close that alert with `sf_modal` and `action: "close"` before you save again.
- **L3** `sf_set_fields`: a dialog opens over the form during one call. The call waits 30 s and gives a raw `LOCATOR_TIMEOUT`, and a field can stay partly set. Close the dialog and do the call again.
- **L4** `sf_save`: there is no argument for Save & New. After a click on that button, `sf_set_fields` and `sf_save` answer `FORM_CLOSED` while the second New form shows. `sf_fill` and `sf_click` with `inModal` get to the second form, but they do not read the saved record back. In a console app the second form is a tab and not a dialog, thus do not use `inModal`.
- **L5** `sf_create_record`: the user cannot see the object. The tool gives a raw `API_ERROR` with `403 INSUFFICIENT_ACCESS`. Read it as "this user cannot see the object".
- **L6** This preview corrects L6: `sf_create_record` when an Aura component overrides the New action (`lightning:actionOverride`). The tool returns `customForm: true` with a snapshot of the component, in about 5 s on a test org. Use `sf_fill` and `sf_click` on that component, then read the record with `sf_api`. An override of Edit gives the same result. We tested that only on a local page.
- **L7** This preview corrects L7: `sf_fill` with role `combobox` on a picklist. The tool gave `UNEXPECTED: locator.fill: Error: Element is not an <input>, <textarea> or [contenteditable] element`. Now the tool opens a combobox that takes no text (a button, a link or a read-only box) and picks the option whose label is the value. An Aura picklist is a link, and its name holds its value: use the full name, for example "Kind Todo". A value that is not an option gives `VALUE_NOT_FOUND` with the options. A record picker that holds a choice gives `SELECTION_HELD` with the name of its clear button. A disabled or read-only box gives `FIELD_NOT_EDITABLE` when it stays disabled or read-only for 0.5 s. The checks are tests that use no org.
- **L8** This preview corrects L8: `sf_fill` on a slider and a value that is not in its range or not on a step. The tool answered `UNEXPECTED: locator.fill: Error: Malformed value`, and the slider moved to the nearest value that it can hold. Now the tool answers `VALUE_NOT_SET` with the range, or with the nearest values that the slider takes, and it does not move the slider. It gives the same answer for a slider that shows no number. A slider that takes no typed value moves with its arrow keys, for example a column divider. After each `VALUE_NOT_SET`, the tool tries for a maximum of 3 s to put the first value back, and the message gives the value that the slider then holds. That can be a different value, for example when the first value is not on a step of the arrow keys. If a value needs more than 1,000 arrow keys, use `sf_drag`. The checks are tests that use no org.
- **L9** `sf_fill`: `ui:inputRichText`. Its editor is in an iframe, and the tool answers `NOT_FOUND`. No other tool can put text into it.
- **L10** This preview corrects L10: `sf_upload_file` when the scope holds two file inputs. Give `name` (the label or the accessible name of the input) or `nth` (its position in page order). Without them, the tool answers `NO_SINGLE_FILE_INPUT` with the name of each input. An input with no label has the name "Choose File". If the label of an input stays hidden for 10 s, the tool does not use that input, and the message gives its name. If no dialog and no request of the Lightning uploader follow, the result has `unconfirmed`: read on the page whether it took the file. The tool does not hear a file that a component sends in a different way, for example with Apex. Without `name` and `nth`, the tool takes the only input that the page has at that moment. If the page adds a second input later, the file can go to the incorrect one.
- **L11** This preview corrects L11: `sf_upload_file` on the Notes & Attachments related list, on the record page and on the View All page. The tool uses the Upload Files button of the list. A Files list that holds a file has only the Add Files button, and the tool answers `NO_SINGLE_FILE_INPUT` with the two calls to do: `sf_click` "Add Files", then `sf_upload_file` with `inModal`.
- **L12** This preview corrects L12 together with F19: `sf_set_fields` sets a Geolocation field in inline edit on a page that has a second pair of Latitude and Longitude boxes. The check is a test that uses no org.
- **L33** `sf_assert_field` with `via: "ui"` or `via: "both"`: a Number or a Percent for a user whose locale uses a comma as the decimal mark. The tool reads only the English separators, and the answer is `FIELD_VALUE_MISMATCH`. This limit comes from the code: no test did it. Use `via: "api"`.
- **L34** `sf_set_fields`: a lookup by record id on an Aura lookup field. The dropdown shows the record, but the tool cannot read the id of that option, and it can read the ids of the other options. The tool searches again for 60 s and answers `NOT_SEARCHABLE_YET`. That message says that the dropdown listed only other records, which is not correct. This limit comes from the code: no test did it. If no other record has the same name, give the name of the record, not its id.

### Components

- **L61** A tool that you scope with `lwcApiName`, without `lwcNth`: a second copy of the component that shows after the tool counted the copies. The tool uses the first copy, and does not answer `AMBIGUOUS`. A test on a local page showed this with a copy that was 400 ms late. A wait for a second copy makes each call slower. If you know that the page shows more than one copy, give `lwcNth`. When the page has the component in more than one place, the number is the place, thus a late copy does not change it. But a copy that a different component draws beside these places has no number, thus you cannot aim at it with `lwcNth`. If the page has the component in one place or in none, the tool waits for a second copy, and uses the number when the count stays the same for 1 s.

### Lists

- **L14** This preview corrects L14: `sf_click` on the row checkbox of an Aura list or grid, for example the Recycle Bin list and the Add Products picker. The tool presses the box that the page shows beside the small checkbox.
- **L43** `sf_list` with `action: "search"` and `noRow: true`: a record that a user made a short time before. The search index of Salesforce can be late, and then the list shows no row for a record that the user can see. The page and the server agree, thus the check passes. Use `noRow` for a record that a search found before, for example as a different user.
- **L44** `sf_list`: two records of the list have the same name, and the page drew only one of them. The tool compares a name with the drawn rows only, thus the action uses the drawn record and gives no `AMBIGUOUS_ROW`. Give the record Id. `move` and `open` do not take an Id: make sure that the text is unique in the list.
- **L45** `sf_list open` in a console app does not work on a list that has a tab of its own. Such a list has no Split View display. The tool answers `AMBIGUOUS` while the side panel shows, and `NOT_FOUND` when the panel is hidden. Press the link of the record with `sf_click`. `sf_list sort` works on such a list. If you open the list of an object that is not in the navigation bar, and you give no list view, `sf_list` can answer `NOT_ON_LIST`. Give the list view.

### Flows

- **L15** `sf_click`: an option of a closed native select on a flow screen. The call gives a raw `LOCATOR_TIMEOUT` after 20 s. The tool for a select is `sf_fill`.
- **L16** `sf_page_snapshot`, `sf_measure`: an image that did not load. The snapshot lists the `img`, and `sf_measure` gives `visible: 1` for the box of its alternative text. No tool says that the picture is missing, thus a check "the image shows" passes.
- **L17** `sf_click`: a button below a spinner that stays. The call gives a raw `LOCATOR_TIMEOUT` after 10 s. `sf_page_snapshot` shows the cause: it marks the lines below the spinner as `covered`.

### Modals

- **L18** This preview corrects L18: `sf_modal` with `action: "close"` on a dialog that has no Close, Cancel or "Cancel and close" button. The tool waited 30 s and gave a raw `LOCATOR_TIMEOUT`. Now the tool presses OK when OK is the only button. For a different dialog, it gives `ACTION_NOT_AVAILABLE` after 5 s, with the names of the buttons in `buttons`. Press one of them with `sf_click` and `inModal: true`. When one more dialog then takes the input of the user, the answer gives its name in `behind`. The tests use no org. A notice and a set of file previews were also closed on a test org.
- **L19** `sf_modal` with `action: "snapshot"`: a list view dialog that shows its frame first, for example Change Owner. The answer holds only the heading and the footer buttons, and nothing says that the dialog is not complete. Use `sf_wait` with `inModal` for a field of the dialog first.
- **L20** This preview corrects L20: `sf_wait` with `inModal` while no dialog is open. The call obeys `timeoutMs` and answers `NO_DIALOG`. This limit stays: the other tools with `inModal` wait up to 30 s for a dialog before they answer `NO_DIALOG`, because a dialog can open late.

### Navigation and search

- **L49** `sf_click` on the home page of an object. Lightning changes the address of that page to the address of its list after 0.4 to 1.4 s, and drops a page that a click opened immediately before. Thus the tool waits for the change, for a maximum of 3 s. A home page that is a custom page has no such change. The first click on it costs those 3 s, unless `sf_open_list` opened that home page before in the session, because then the tool knows that it is a custom page. `sf_press` with Enter on a link does not wait.
- **L50** A PDF that an `embed` or an `object` element shows. The browser draws it, and no tool reads it or clicks in it. Use `sf_screenshot`. `frame` on such an element gives `BAD_ARGS`.
- **L21** `sf_open_tab`: a standard tab in the overflow menu of the navigation bar, for example Home. The tool answers `TAB_UNAVAILABLE` and the browser stays below a dialog "Page doesn't exist". For Home and Chatter, use `sf_go`. For a different tab, use `sf_click` on "Show more navigation items", then on the menu item.
- **L22** `sf_open_tab` goes to the URL of the tab. A page that set `lightning:unsavedChanges` does not show its dialog, and the unsaved state goes away with no message. Go away from the page with a click on a link or a button of the app. A page that uses the prompt of the browser gets the answer Leave, and the result shows it in `prompts`.
- **L23** This preview corrects L23: `sf_click` and `sf_launch_action` on a link, a button or an action that opens a new browser tab or window. The window becomes the page that each tool reads, and the result names it in `window`. When it closes, the page below it comes back, and the result says so in `windowClosed` and `front`. A tab that only downloads a file does not become the page. Its file is in `downloaded`. A window that shows nothing after 5 s (2 s for an empty one) does not become the page. The result says `windowPending: true` one time, and the next result that finds its page gives `window`. The checks use a local test page and the fixture page SF UI Windows on a test org. Some pages open the window 1 s to 4 s after the click, for example Printable View on a list. Then the result of the click names no window. Use `sf_wait` with a text of the window before you use a different tool. If you call `sf_start` in an open session, the windows that no result named yet are lost.
- **L46** Only `sf_click` can answer a prompt of the browser (`confirm`, `prompt`, or the prompt before a page closes), with `answer`. A prompt that a different tool causes gets Cancel, or Leave when the page goes away. The result shows this in `prompts`. Use `sf_click` for a button that asks a question.
- **L47** `sf_go` with `to: "back"`: a page inside Lightning gives no signal that the new page is there. The tool puts a mark on the content that shows, and waits until most of the content that shows has no mark. If the content with the mark stays for 8 s, the tool answers with a `warning`, because the page can be the one that it left. This also occurs between two list views of one object, because Lightning keeps the page and changes only its rows, and in a console app when the list opens beside a record. Read the page with `sf_wait` before you make a check.
- **L48** `sf_press` with a back or a reload key: Playwright sends the key to the page, but the browser does not go back or load the page again. The tool answers with a `warning` when it cannot read that the page used the key: no handler stopped the key, and the focus and the address did not change. A handler that only changes the content also gets this `warning`. Use `sf_go` to go back or to load the page again.
- **L24** `sf_open_record`: a record of an object that the user cannot read. The tool waits 60 s and answers `NO_HIGHLIGHTS`, not `RECORD_UNAVAILABLE`. `sf_page_snapshot` after the error shows the text of the page.
- **L31** This preview corrects L31: `sf_search` returns the results page of a search that Salesforce reads as a question and that finds no row, for example "accounts created today". That page shows only the heading "No matching records". One test uses no org, and one test uses an org.
- **L35** `sf_search`: a term that has more than 100 characters. The search box of the header keeps only the first 100 characters. Thus Salesforce searches for those 100 characters, and the tool gives the results for them.
- **L36** `sf_search` finds the Search button only in the header element `#oneHeader`, and the search box only in the search dialog `.forceSearchAssistantDialog`. Thus a button or a box of the page with the same name does not get the click or the text. These two names are measured in the standard app and in 2 console apps. If Salesforce draws the header or the dialog with a different name, the tool answers `ACTION_NOT_AVAILABLE` after about 20 s. If the header is not found, `evidence.header` is 0. If a click meets two Search buttons, the tool clicks again a second later, since a redraw can show two for a moment. If that click meets two as well, the tool stops with `AMBIGUOUS`: `evidence.controls` names each button when two are still there, and otherwise `evidence.lastClick` holds the click error with each button it matched, up to 10. `sf_save` and `sf_cancel` look again the same way, and so does the action button of `sf_launch_action` and `sf_edit_record`. `sf_create_record` counts its New controls again a second later, and two at both counts stop it with `AMBIGUOUS` and `evidence.controls` only. If the second count finds no New, it waits up to 10 s for one and counts what comes back the same way, and then stops with `ACTION_NOT_AVAILABLE` if none shows.

### Aura and base components

- **L25** This preview corrects L25: `sf_click` on a control that opens a popup. The answer had no `opened` key when the control did not give the id of its popup. Now `opened` gives the snapshot of a new menu, or of a new list that is a layer over the page. A list that the click draws as page content is not in `opened`: read it with `sf_page_snapshot`. A list that is in two or more boxes, and of which only an outer box is a layer, can also be missing from `opened`. A control that says it opens a popup and opens none costs 2 s more for each click.
- **L26** This preview corrects L26: `sf_click` on a control that is not enabled. The tool waits up to 10 s for the page to enable it, then answers `CONTROL_DISABLED`.
- **L27** A button in the page has the name of a button in the global header, for example the "Help" button of `lightning:helptext`. The answer is `AMBIGUOUS: 2 buttons named "Help"`, and its snapshot holds only one of them. Use `nth`.
- **L28** This preview corrects L28: drag and drop. `sf_drag` drags an element to a different element, or by an offset in px, for example to change the width of a column. These limits stay:
  - It cannot drag from one frame to a different frame.
  - An offset must end in the viewport.
  - It cannot find a drop area that has no role, no name and no text. Aim at an element in that area.
  - The tool measures `moved` from the target. If a message opens between the source and the target, the result can show `moved` beside the text in `elsewhere`, but the drag did not move the source. Read the two together. The same occurs when the page scrolls after the first reading and only one of the two is in a sticky bar.
  - A text that the page shows late for a different reason can be in `elsewhere`. If the result has only that text, the page possibly ignored the drop.
  - When a drag in a long list is refused, the message of the refusal can be missing from the result.
  - The result does not include a change that is only a colour, a shape or a drawing on a canvas. If nothing else changed, the answer is `DRAG_NO_EFFECT`.
  - It reads the page, not the server. Thus read a saved value with `sf_assert_field`.
- **L32** `sf_lwc_read`, and each tool that you scope with `recordId` and `lwcApiName`: a custom Aura component. An Aura component has no host element to scope by its name. The tool answers `BAD_ARGS` with the reason `auraComponent` in a maximum of 2 s. Aim at the control with its role and its name on the page.
- **L52** `sf_lwc_read`: a component that a different component draws, when that parent is on a closed tab of the page. The tool searches only the parents that show. It answers `NOT_ON_PAGE`, and the message tells you to open the parent first. Read the parent with `sf_lwc_read`, which opens its tab, then read the component.
- **L53** The value of a hidden `lightning-input-field`. A component can set it with JavaScript, and it is not in the page text or in an attribute. `sf_lwc_read` leaves the field out, and `sf_watch` shows only its empty `value` attribute. Save the record, then read the field with `sf_assert_field` or `sf_api`.

### App Builder pages

- **L29** `sf_page_snapshot`: a page whose content is in an iframe, for example a Visualforce tab or a web tab. `sf_page_snapshot` takes no `frame`. `sf_wait`, `sf_click`, `sf_fill` and `sf_measure` take `frame`.

### Waits for text

- **L57** `sf_wait` without `exact`: a longer text that holds the full words. "Approved" is found in "Not Approved", "Active" is found in "Non-Active", and 承認 is found in 未承認. Read `found`, the text of the element that matched. It is the first copy that shows, thus it can be "Not Approved" when the page also shows "Approved". For a status, use `exact`.
- **L58** `sf_wait`: a text of full size that `clip-path: inset(100%)` cuts away. The tool counts it as shown, but a user does not see it. A test on a local page showed this. Use `sf_screenshot` if a component uses `clip-path`.
- **L64** `sf_wait` with `gone` or `stays`: a change that comes after the tool stops its look. With `gone` for a text that was not there, the look ends 3 s after the wait starts. With `stays`, it ends 3 s after the text shows. If a card shows later, or a text leaves later, the check gives a PASS. A `gone` for a text that was there and left passes at once. Thus the tool does not see a text that comes back after that, for example after a reload or after a delete that the server refuses. First wait for a sign that the page completed its work, for example a toast or a new status. Then do the check. `sf_modal` has the same limit after 5 s: it answers `open: false`, and a dialog can open later.
- **L65** `sf_wait` with `gone`: a text with a spelling error. That text is never on the page, thus the check passes. The result and the check have `neverSeen: true`, but the verdict stays PASS. Compare the text with the source of the component. If the text must show before the action, wait for it first.
- **L66** `sf_wait`: a text that only a box (an input or a textarea) holds. The tool does not read a box that holds what the session typed while a user can edit it. Thus, if a form stays open after a correct save, a wait for the typed value gives `TIMEOUT`. For the same reason, a `gone` can pass while that box shows the value. If the page puts a value in a box and also sends an `input` event, the tool takes the value as typed. The tool reads all other boxes, and the result has `inBox: true`. If the session typed in that box, or if a user can edit it, the value is possibly not saved. Then the result also has `maybeUnsaved: true`, and the check is weak. A box that the page filled and locked is a full check, but a form can also lock such a box while a save runs. Read the saved value with `sf_api` or `sf_assert_field`.

### Layout readings

- **L40** `sf_measure`: `drawnOpacity` counts `opacity` and `filter: opacity()` on the element and on what is above it. It does not count a transparent text colour, a mask, a blend mode or an SVG filter. It also does not count a fade on something inside the element: a component whose text is in a faded inner element gives 1. Thus a check for 1 can pass on a text that is not easy to read. Aim at the text itself, and read its colour with `styles`.

### Sessions and users

- **L30** This preview corrects L30: `sf_login_as` from one Login As user to a second user, or back to the admin. The tool first removes the cookies of the session's browser and logs in again as the admin, as `sf_start` does. Then it becomes the user. The tool does the same after a `sf_login_as` that failed. One test uses no org. On a test org, 27 changes of user gave the correct user, each in less than 4 s. `sf_whoami` can take 16 s after a Lightning page closes in the page, because Lightning no longer names the app. The tool waits 15 s for the name before it reads the navigation bar.

- **L60** `sf_scenario`: a check that failed because it ran as the incorrect user or at the incorrect page size. A pass as the correct user is a different check, thus it does not remove the FAIL. End the scenario, then start it again and do all its steps as the correct user.

### Saved routes

- **L51** `sf_save_route`: a password that you write in the steps yourself, before the session ran the route. The tool refuses a password (`BAD_ARGS`) only for a box that `sf_fill` filled as a password box in the same session, by the same `name`. If there was no such fill, the tool stores the value as you wrote it. Use a `{{name}}` placeholder. A box that a component replaces with a new text box when it shows the password is also not known as a password box. A box that a page uses again for a different field after a password, and a box that has the name of a password box of the same session, stay password boxes to the tool, thus it keeps no value for them and asks for a placeholder. A route that `sf_scenario` end saves holds `{{password_<label>}}` and not the value.
- **L41** `replay` and `sf_run_route`: a route whose button or action changes a record. If the record already holds the result of an earlier run, the last check of the route passes, although the button did nothing. Only `sf_save` (`SAVE_UNCHANGED`) and the `edit`, `massEdit` and `changeOwner` actions of `sf_list` refuse a change that the record already holds. Give the route a new record for each run: use a placeholder with `create` and `perRoute`. As an alternative, add a check of the start value before the click.
- **L42** `sf_scenario` end: a record that a button, a quick action or a flow of the route made. The tool knows only the records that `sf_create_record` made. Thus a route that edits such a record stays a candidate, and `note` says that no `sf_create_record` of the route made it. If the route makes a new record on each run, read the route, then promote it with `sf_promote_route`.

### Access checks

- **L37** `sf_verify_checks` and `verify` with a `grants` check. A PASS proves that the persona holds the grant. It does not prove that a save succeeds: a validation rule, a trigger or a flow can stop the save. A flow that runs in system context does not obey the grant, thus a persona without the grant can change data through that flow. For what a save does, use a `record`, `apex` or `flow` check.
- **L38** `sf_verify_checks` and `verify` with a `recordAccess` check. The check reads `UserRecordAccess`, which does not read restriction rules. Thus a true answer on an object with an active restriction rule is NEEDS BROWSER, unless View All or Modify All bypasses the rule. The check does not evaluate the user criteria of a rule, thus a rule that does not apply to the user also gives NEEDS BROWSER. A scoping rule does not remove access: the detail names it and the answer stays. The check also reads the sharing of the org, not of the branch. With `--since`, a covered sharing rule or object file that changed gives an ERROR while the org is different from the branch: deploy the change, then run again. A rule that the branch removed stays in the org after a deploy: the ERROR names it, and a destructive deploy removes it. Without `--since`, the check does not compare, thus a PASS can be about sharing that the branch changes.
- **L39** `verify`, `sf_verify_checks` and `sf_preflight` need an alias whose user has View All Data, else they stop with `NOT_ADMIN_ALIAS`. This check is an interim one. A custom admin profile with View Setup and Modify Metadata, but without View All Data, can read the org, but the check stops it. A user with View All Data who cannot read Tooling passes the check, and a Tooling read can then fail with an unclear cause.

## Fixed in this preview

The entries are in the sequence of their numbers. Where a correction adds a wait, a new error or a limit, its entry says so.

- **F1** `sf_fill` gives `VALUE_NOT_SET` when a date, time or number component does not keep the typed value.
- **F2** `sf_fill` selects an option of a native select in a Lightning component: a Picklist or a Multi-Select Picklist on a flow screen, and an Aura `lightning:select`. `VALUE_NOT_FOUND` lists the options.
- **F3** `sf_toasts` and the `toast` condition of `sf_wait` record the toast of a `ShowToastEvent` that has `messageData`.
- **F4** `sf_toasts` and the `toast` condition of `sf_wait` record a toast that a component shows with the `lightning/toast` module (`Toast.show`).
- **F5** A toast message does not end in "undefined" when one entry of its data has no label. If that entry is in the middle of the message, the message has two spaces there.
- **F6** `sf_hover`, `sf_click`, `sf_on_top` and `sf_measure` find by `text` a label that holds a hidden child element, thus `sf_hover` can open a hover card that uses only CSS. For such a label, the call first waits until the aim timeout ends.
- **F7** A `row` text that goes across two or more full cells of one table row finds the row, for example "Todo 60". `AMBIGUOUS_ROW` can now occur for a text that two rows hold in this way. `sf_list` does not aim with such a text, because its `row` and `rows` are the full name or the Id of a record. Only its `open` action finds a row by a part of its text.
- **F8** `sf_on_top` and `sf_measure` find a column header of an Aura `lightning:datatable`, and a `lightning-input` or a `lightning-textarea` that has `required`, by the name that the page shows. `AMBIGUOUS` can now occur when a shown name and a hidden name are the same.
- **F9** With `row`, the tools look for `column` in the table of that row, thus two tables can have the same column label. Without `row`, the answer continues to be `AMBIGUOUS`.
- **F10** The tools find a table cell by its role (`cell`, `gridcell` or `rowheader`) with `row` and `column`.
- **F11** `sf_wait` finds a text of two or more words that is in two block elements, also with `gone: true` and with `any`.
- **F12** On a page with Dynamic Actions, `sf_actions` lists the actions of the page, as its ribbon shows them. An action whose visibility rule uses a field that the user cannot read comes back as `shown: 'unknown'`.
- **F13** On a Dynamic Forms page that shows the user no field, `sf_form_model` and `sf_edit_record` give an empty field list with the source `dynamicForms`.
- **F14** On a Dynamic Forms record page, the model gives a standard lookup the label of the form ("Account Name"), thus `sf_set_fields` finds it.
- **F15** On a Dynamic Forms record page, the model gives each part of a custom Address the label of the form ("<field> (City)"). `sf_set_fields` sets the parts and `sf_assert_field` reads them.
- **F16** `sf_cancel` gives `FORM_CLOSED` and names the New dialog that Save & New left open. In a console app, it says that the tab on screen holds the form.
- **F17** `sf_set_fields` refuses a Date/Time in the first pass of the hour that the time zone of the user repeats (`VALUE_NOT_SET`). It refuses a Date/Time with seconds (`INVALID_VALUE`).
- **F18** `sf_set_fields` opens the editor of a Rich Text Area with a click and then types, on the New form and on the Edit form.
- **F19** `sf_set_fields` sets the Latitude and the Longitude of a Geolocation field, and `sf_assert_field` reads each of them on the record page.
- **F20** On a Dynamic Forms record page of a Contact, `sf_edit_inline` opens the compound Name from First Name. `sf_assert_field` passes on Name and on First Name with `via: "ui"`.
- **F21** `sf_create_record` makes the model of the New dialog from the Dynamic Forms page, thus the model has the fields that the dialog shows.
- **F22** `sf_assert_field` with `via: "ui"` gives `FIELD_NOT_SHOWN` on the first load after the user collapses the section. Each assert with `via: "ui"` or `via: "both"` now waits 1 s more.
- **F23** `sf_assert_field` passes on a Text Area that holds more than one line, with LF or CRLF line ends. The page comparison reads a sequence of spaces or tabs as one space.
- **F24** `sf_assert_field` passes on a Number of 1,000 or more and on a Percent with `via: "ui"` or `via: "both"`. You can give the value as `12345` or as the page shows it. L33 gives the limit.
- **F25** `sf_assert_field` does not read the text of the help icon as a part of the value.
- **F26** `sf_assert_field` passes on Owner and on Created By with `via: "ui"` or `via: "both"`, by the name of the user or by the id. Created Date and Last Modified Date give the date.
- **F27** `sf_assert_field` finds a part of a compound Address, for example Billing City, in the address that the page shows. With `via: "ui"` it also reads the stored part, and the two must agree. Thus a value that is only the text of a different part gives `FIELD_VALUE_MISMATCH`.
- **F28** `sf_assert_field` passes on a checkbox when the expected value is the text that the page shows, "True" or "False".
- **F29** `sf_assert_field` and the read-back of `sf_save` compare a multi-select picklist as a set of values. The sequence of the values is not important.
- **F30** `sf_search` returns the results page after it becomes stable, with the result row or with the no-results page.
- **F31** A second `sf_search` from the search results page returns the new results.
- **F32** `sf_open_record` opens a record page that has no Highlights Panel and answers `highlights: false`. Each time it opens such a page, it waits 5 s for the panel.
- **F33** `sf_wait` does not count a text on an off-stage carousel slide as shown, and `sf_on_top` answers `onTop: false` for a button on one.
- **F34** `sf_on_top` and `sf_measure` give the correct `visible` value for a `position: fixed` dropdown in a modal that scrolls.
- **F35** `sf_launch_action` returns the Change Owner dialog and the Change Record Type dialog with their forms.
- **F36** A `recordId` with no `lwcApiName` opens that record before the tool acts. A value that is not a record id gives `BAD_ARGS`. A `recordId` with `inModal` continues to act in the modal.
- **F37** `sf_modal`, and the tools that take `inModal`, read a `LightningAlert` or a `LightningConfirm`, and a click in it closes it. The section "Open" gives the case that is not corrected.
- **F38** `sf_modal`, and `sf_click` and `sf_fill` with `inModal`, find the standard New or Edit dialog on a record page that has a custom Aura template. When the page hides a dialog from assistive technology, `sf_modal` answers `hiddenBy` and the text of the dialog. `sf_launch_action` and the `mass` action of `sf_list` do the same. The section "Open" gives the case that is not corrected.
- **F39** `sf_save` confirms a create, and `sf_assert_field` passes with `via: "api"` or `via: "both"`, for a text value that holds `&`, `<`, `>`, `'` or `"`. The section "Open" gives the case that is not corrected.
- **F40** For a custom Aura component, `sf_lwc_read` and the tools that you scope with `recordId` and `lwcApiName` answer `BAD_ARGS`, not `NOT_ON_PAGE` after 31 s. L32 gives the limit.
- **F41** After a Visualforce page, `sf_whoami` reads the app from the navigation bar, and `appReason` says so.
- **F42** `sf_list` runs in a session that `sf_start` made with `session: "new"`.
- **F43** `sf_set_fields` refuses `StartDateTime` or `EndDateTime` together with `IsAllDayEvent: true` (`INVALID_VALUE`). Thus `sf_set_fields` cannot set the date of an all-day Event: use `sf_fill` with the date text.
- **F44** `sf_assert_field` with `via: "both"` passes on the Start or the End of an all-day Event that holds the expected value.
- **F45** `sf_set_fields`, `sf_save` and `sf_assert_field` refuse a date or an instant that is not on the calendar, for example 30 February or `T24:00:00` (`INVALID_VALUE`).
- **F46** `sf_assert_field` with `via: "ui"` passes on a Date, a Date/Time or a Time when the expected value is the ISO value.
- **F47** `sf_api` encodes a SOQL or SOSL query, thus `%`, `+` and `&` in a literal work. A `+` in a query is now a literal plus: `SELECT+Id+FROM` gives `MALFORMED_QUERY`.
- **F48** Before the page opens, `sf_scenario` end keeps two `sf_verify_checks` calls once when their arguments differ only in key order, at any level, or in the order of `only` or of a persona's `permissionSets`.
- **F49** The tester now checks access for a persona that holds a permission set group: verify reads the group, its muting included.
- **F50** Retired by the `runAs` change. This entry was for the reads of permission rows that a `grants` check did before. A `grants` check on an object or a field now runs as Apex under `runAs`, and the describe of the persona gives the answer. The describe gives edit on a field that is not permissionable, for example `CreatedDate`, only when the persona can update it.
- **F51** Retired by the `runAs` change. A `grants` check on an object or a field now runs as Apex under `runAs`, and the describe of the persona gives the answer. Thus a check on Task or Event gives a verdict. An object that the org does not have gives an ERROR (`SETUP: object not found`).
- **F52** Retired by the `runAs` change. A `grants` check on an object or a field now runs as Apex under `runAs`, and the describe of the persona gives the answer. A field verb also needs the same verb on the object. When the object does not give it, the FAIL names the object verb that is missing.
- **F53** Retired by the `runAs` change. A `grants` check on an object or a field now runs as Apex under `runAs`, and the describe of the persona gives the answer. A field that only the branch holds is in the validate when `--since` finds it changed. Else the check gives an ERROR (`SETUP: field not found`). Without `--since`, the validate carries the branch file of each set and group that a `grants` persona names, and the member sets of each group. If one of these files refers to a field, a tab, a class or an object that the org does not have, the validate fails. Then verify runs the validate one more time without these files. The `record`, `apex` and `flow` checks keep the results of the second validate. Each `grants` object or field row of that persona gives an ERROR that names the set and the deploy error. A persona whose own sets did not fail keeps its result, from the org's copy of its sets, and the row says so.
- **F54** `pageRequired`, `componentVisible` and `flowAccess` checks read a field row of a branch muting set as a mute of Read only when the row mutes `readable` and `editable`. A row that mutes only `readable` takes nothing away in the org. Before, the checks said that the persona cannot read the field. A `grants` check on a field now runs under `runAs`, so the org applies the muting.
- **F55** `pageRequired`, `componentVisible` and `flowAccess` checks read a part of a compound field, for example `BillingCity`, through the row of its compound field. Before, the checks said that no persona can read the part, because the org holds no row for it. A `grants` check on a part now runs under `runAs`, so the describe gives the answer.
- **F56** Each route that `sf_scenario` end saves starts with the last passing `sf_verify_checks` call of the session that has no `since`. Thus a replay checks the access of the persona first. Before, the tester did the access check before its plan, and no saved route held it. The kept call is a call on the org of the session (an alias and its username are the same org), made outside a scenario and with no `only`. `sf_login_as` keeps it, because each check runs as its own persona. The close of the session removes it. `sf_start` removes it too, unless it restarts the live session on the same org. A route that already runs the same call does not get it two times. Each saved route runs the full check file again when it replays: when the file holds a `record`, `apex` or `flow` check, this is a check-only validate, and `sf_run_route` counts the step as one more call.
- **F57** With State and Country picklists on, `sf_set_fields` sets `BillingCountryCode` and `BillingStateCode` by the name that the list shows ("Canada"). `sf_assert_field` takes the stored code ("CA") and finds the name in the address that the page shows. Before, `sf_set_fields` gave `FIELD_NOT_SHOWN` for a box that showed.
- **F58** `sf_fill` with no `role` types into a number box or a search box when no textbox has the name. Before, a number box of a custom component gave `NOT_FOUND` after 10 s.
- **F59** Each tool refuses an argument that it does not have, and names it. Before, a direct call dropped the argument, and thus `sf_wait` with a `role` passed on any text.
- **F70** `sf_wait` matches whole words, also with `gone`, and gives the text of the matched element in `found`. Before, "Active" passed on "Inactive", and the check recorded only the text that you asked for.
- **F71** `sf_wait` has `exact`, for a text that is the whole text of one element. A check and a saved route keep it. L57 gives the limit without it.
- **F72** `sf_wait` and `sf_assert_field` do not count a text with nothing drawn as shown, for example at font size 0 or off the page. Before, such a text gave a PASS. L58 gives the case that is not corrected.
- **F73** A tool that you scope with `lwcApiName` answers `AMBIGUOUS` when the component shows more than once, and `lwcNth` picks the copy. Before, the tool could use the first copy without a message. If the page shows two copies for a moment, the tool counts them again after 1 s.
- **F74** `sf_measure` and `sf_on_top` give `visible: 0` for an element that CSS hides with `visibility` or `content-visibility`. Before, they counted the box of the element, which stays.
- **F75** `sf_assert_field` answers `AMBIGUOUS` when more than one field on the page has the label. It reads the one that the page names as the field, if there is one. When the page shows only a field that has the label and a different name, the tool answers `FIELD_NOT_SHOWN`. Before, the tool read the first one, thus the panel of a different record could give the answer. No test did this on an org.
- **F76** `sf_scenario` refuses a plan that changes the kind of the open scenario. Before, a scenario with a failed check could become negative and end as a PASS.
- **F77** A pass as a different user, or at a different page size, does not remove a failed check of `sf_scenario`. Before, it did, and the scenario ended as a PASS. L60 gives the limit.
- **F78** The checks of `sf_scenario` keep the `neverSeen` and the `coverUnchecked` of an `sf_wait`. Before, only the result of the wait showed them.
- **F83** `sf_wait` with `gone` looks for 3 s when the text was not there. Before, it passed immediately, and a card that showed later gave a wrong PASS. L64 gives the limit.
- **F84** `sf_wait` has `stays`, for a text that must continue to show after an action. Before, the wait passed immediately, although a slow page then removed the text. L64 gives the limit.
- **F85** `sf_wait` finds a text that only an input or a textarea holds, for example a disabled lookup after a save. Before, it gave `TIMEOUT` for a text that the user could read. L66 gives the limit.
- **F86** A weak pass does not remove a failed check of `sf_scenario`. Before, it did, and the scenario ended as a PASS.
