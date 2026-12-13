# Seeded cases for the static automation scan

Each folder is one seeded automation bug in sfdx source format, on its own custom objects
(`ScanCase<nn>__c`). `answer-key.json` gives, for each case, the object, the DML event, the
field the check is about, the record state, and the expected cause: the component and its
stage, by step number on the Salesforce Order of Execution page. Case 06 expects `none`.

Cases 01 to 12 were keyed before any scan existed, so the scan is measured against them, not fitted
to them. Cases 13 and up were keyed after the scan existed, by an author who did not read the scan
code; each carries `keyed: "after-scan"` and is scored as its own cohort.

Cases 08 to 12 are complex cases, so a yes is not proven on single-mechanism cases only. They add
these shapes to the key:

- `expected.blindSpot`: the component past which the scan cannot see the writer (case 10, a
  `Type.forName` dispatcher; case 07 gives the callout response as text). The scan must report
  the blind spot. Step 6 scores a named wrong cause on a blind-spot case as a red, for example
  the case 10 decoy flow named as the last writer.
- `expected.criteria: "UNKNOWN"`: the component runs only for some users (case 08 reads
  `$Permission`). The scan has no running user, so it must never evaluate the criteria true or
  false.
- `expected.notWriter`: a component on the path that must not be named as the writer (case 09).
- `field` as `<Object>.<Field>`: the field is on another object than the entry DML (case 12, a
  parent field changed by a child insert through a roll-up summary).
- `Field:<Object>.<Field>` in `via`: a field node of the graph (case 12, the roll-up field).

Not validated on an org. These files have not been deployed or run. Case 07 needs a named
credential `ScanCase07_Service` that is not in its folder. Case 11 deploys a new workflow rule,
which the org may refuse (unverified). Deploy each case on a scratch org
before you trust its `check` line.

## Coverage matrix (cases 13 and up)

`coverage.json` maps every cell of the save order to a case folder, or to `not covered: <reason>`:
(a) writer-stage pairs over stages 3, 4, 8, 11, 13, 14, 16, 17 and 20, plus the same-stage pairs a
rule in `../stages.json` orders or ties; (b) each rule in `../stages.json`; (c) the events insert,
update, delete and undelete; (d) recursion shapes, which goal steps 2d and 2e fill. The cases test
derives (a) to (c) from `stages.json` and prints covered n of N per axis.

`generate.js` writes cases 13 to 56, their key entries and their cells (`node automation-scan/cases/generate.js`).
It keeps every other key entry and the recursion axis. Every writer writes its own name into
`Last__c`, so the org run reads the last writer. Every writer in a pair case runs on insert only,
so the nested update save of a later DML writer reruns none of them.

Two more key shapes:

- `expected.ambiguous`: the docs give no order among these writers. Naming one as the cause is a red.
- `expected.outcome: "unverified until org"` with `candidates`, `silent` and `structure`: the docs
  are silent on the runtime outcome (roll-up saves at steps 16 and 17, which saves are recursive,
  the delete and undelete order). The key states the structure only; the org run settles it.

Cases 16, 23, 28, 33, 38 to 41 and 53 use a Process Builder process (`_Process` flows); new
processes may not deploy on a current org (unverified). Case 15 and the other workflow cases add
workflow rules, as case 11 does. Roll-up cases 19, 25, 31, 36, 40, 43, 45 and 47 sum a roll-up field
into a grandparent; that may not deploy (unverified).

## Recursion cases (57 and up)

`generate.js` also writes cases 57 to 78, the recursion axis (d) of `coverage.json` that goal step 2d owns:
the eleven shapes the goal lists (self-updating after trigger with no guard, a static guard and 201 records,
an after-save flow updating its own record, a workflow re-fire, the two-object cycles, a cycle stopped by
entry criteria, a partial-success re-fire and depth past 16), and one case for each shape the web finding
(`finding-2026-12-13-recursion-web-shapes.md`) marks NEW and gives to step 2d. Its Process Builder
"evaluate multiple times" row is `not covered`, with the reason in the cell. Every writer also appends its
name to `Trace__c`, so the org run reads the sequence as well as the last writer.

Each recursion key entry carries `recursion`: `entry` (the DML that starts it), `path` (the components in
the order they run) and `closingEdge` (`from`, `to`, `by`, and `stoppedBy` when entry criteria end the
cycle), or `none: <reason>` when the shape has no cycle. Two more key shapes:

- `expected.fails`: the save fails on the trigger depth limit of 16 ([2:28] of the recursion docs finding);
  the case still names the component that closes the cycle.
- `expected.guard`: the static guard or counter class. Where the scan cannot see what trips the guard
  (records past 200, Bulk API batches, time-trigger batches), the guard is the `blindSpot` and the
  outcome is `unverified until org`.

Records with `count`, `rows` or `change` in the key's record state are loaded that way by the org run
(many rows in one DML, named rows with partial success, an update of the named fields).

Cases 79 to 88 fill the rest of axis (d), goal step 2e: a three-object cycle, a cycle through a roll-up, a
grandparent roll-up chain, a cross-object workflow field update on a master-detail parent (`targetObject`,
shape unverified), a Queueable chain, a platform event subscriber, and web rows 6, 11 and 12 (two triggers'
Queueables, a nested after update inside an after insert, a future callout into the same org, a same-object
hierarchy cascade). Case 87 needs a named credential `ScanCase87_Self` that is not in its folder. The managed
package and two-org shapes are `not covered`, with the reason in the cell.
