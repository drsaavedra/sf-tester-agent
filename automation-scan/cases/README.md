# Seeded cases for the static automation scan

Each folder is one seeded automation bug in sfdx source format, on its own custom objects
(`ScanCase<nn>__c`). `answer-key.json` gives, for each case, the object, the DML event, the
field the check is about, the record state, and the expected cause: the component and its
stage, by step number on the Salesforce Order of Execution page. Case 06 is a passing save: it
expects its before trigger, and naming its after-save flow, which does not run, is a red.

Cases 01 to 12 were keyed before any scan existed, so the scan is measured against them, not fitted
to them. One key changed later: case 06 expected `none` until December 15, 2026, though its trigger does
write the field. Cases 13 and up were keyed after the scan existed; each carries `keyed: "after-scan"` and is
scored as its own cohort. The author of 13 to 88 did not read the scan code. Cases 89 to 96 test rules for Apex
bodies that had no case before. Their keys were written before the scan ran on them. Later,
`expected.traceExact` replaced a looser trace check. The expected components did not change.

Cases 08 to 12 are complex cases, so a yes is not proven on single-mechanism cases only. They add
these shapes to the key:

- `expected.blindSpot`: the component past which the scan cannot see the writer (case 10, a
  `Type.forName` dispatcher; case 07 gives the callout response as text). The scan must report
  the blind spot. `score.js` scores a named wrong cause on a blind-spot case as a red, for example
  the case 10 decoy flow named as the last writer.
- `expected.criteria: "UNKNOWN"`: the component runs only for some users (case 08 reads
  `$Permission`). The scan has no running user, so it must never evaluate the criteria true or
  false.
- `expected.notWriter`: a component on the path that must not be named as the writer (for example cases 06, 09, 92 and 96).
- `field` as `<Object>.<Field>`: the field is on another object than the entry DML (case 12, a
  parent field changed by a child insert through a roll-up summary).
- `Field:<Object>.<Field>` in `via`: a field node of the graph (case 12, the roll-up field).

## What the org did

All 96 cases deploy to a scratch org with no change, and `run-org.js` runs each key's event there
and reads back what the org saved (December 2026):

| Verdict | Cases | Meaning |
|---|---|---|
| `key confirmed` | 57 | The org did what the key says. |
| `settled` | 31 | The key left the outcome to the org, and the org gave one. |
| `loop observed` | 2 | 83 and 84: `Trace__c` grew in every read while the key field kept one value. |
| `key wrong` | 1 | 04: the key expects the trigger depth error, but the org saved the record. |
| `not observable` | 5 | 07 and 87 need a named credential, 08 needs a second user, the setup of 11 changes the key's record state, and 76 is time-based. |

- Case 04: `run-org.js` sets the flow of the case to inactive during the setup, so that the setup does not start the
  loop. Empty traces before the event show that the loop did not run. After the event, the trace shows that the trigger
  ran twice and the flow wrote once, so the loop is real, but it stopped with no error. The key is not changed.
- Case 80: the cycle runs in the org, and the insert fails. An earlier version of its flow updated the wrong object, so
  no cycle could run. The correction also removed that flow from the key's `candidates`.
- Cases 83 and 84: the verdict needs a longer trace in every read. A run in which two reads are equal gives `not
  observable`. This occurred once for case 83. Run the case again.
- Case 94: the constructor of the job runs in the save, before the trigger's own update. `run-org.js` judges that order,
  and that `execute`, not the constructor, writes last.
- Cases 89 to 96: `expected.traceExact` is the full `Trace__c` of the checked record. `run-org.js` compares the full text
  and judges only the records that the event saved, not a record that a handler inserts.
- Case 07 needs a named credential `ScanCase07_Service` that is not in its folder.

## How `score.js` scores a case

Each case has two rows: B1 runs the scan with no record state, and B2 runs it with the key's record state.

- A wrong cause is a named writer that is not the expected one. A save that a rule or an error stops has no
  writer, so each named writer is a wrong cause there. A key with `fails` is the exception: its expected component is the
  cause of the failure. Thus, to name that component is right, although the save stored nothing (cases 57, 64, 67, 71
  and 79; in case 67 the scan names no writer). The save of case 80 fails in the same way, but its key has no `fails`.
  Thus, a named writer is a wrong cause there.
- A validation rule as the expected cause (cases 02 and 77): the component is right when the scan has the rule in the
  chain and did not find it false. This shows a possible block. It does not prove that the rule blocked the save.
- A component is right only when the scan names no wrong writer. Thus, case 77 has a wrong cause and no right
  component, because the scan names the flow as the writer.
- A tie in the key (`ambiguous`, or `candidates` that the docs do not order): right when the scan marks the tie and does not name one writer as sure.
- `y (none)` in the cycle columns: the key says that there is no cycle, and the scan names none.
- `n/a` in the org columns: the org gives no answer to compare with. In case 04 the saved value names no writer, so
  only the cycle columns have a score.
- `loop observed`: the expected writer is the one that the key field kept in every read.
- `outOfScope` in a key entry gives the reason why the case is not in the totals. `score.js` shows its rows as
  `(excluded)` and prints the reason. Case 78 is the only one: it asks which value a flow read, and the scan names
  writers.

The exit code of `score.js` is 1 while the scan names the decoy flow of case 06 in one of the two rows.

## Coverage matrix (cases 13 and up)

`coverage.json` maps every cell of the save order to a case folder, or to `not covered: <reason>`:
(a) writer-stage pairs over stages 3, 4, 8, 11, 13, 14, 16, 17 and 20, plus the same-stage pairs a
rule in `../stages.json` orders or ties; (b) each rule in `../stages.json`; (c) the events insert,
update, delete and undelete; (d) recursion shapes, which cases 57 to 88 fill, except case 78,
which is out of scope. The cases test
derives (a) to (c) from `stages.json` and prints covered n of N per axis.

`generate.js` writes cases 13 and up, their key entries and their cells (`node automation-scan/cases/generate.js`).
Cases 13 to 56 are for axes (a) to (c).
It keeps every other key entry and the recursion axis. Every writer writes its own name into
`Last__c`, so the org run reads the last writer. Every writer in a pair case runs on insert only,
so the nested update save of a later DML writer reruns none of them.

Two more key shapes:

- `expected.ambiguous`: the docs give no order among these writers. Naming one as the cause is a red.
- `expected.outcome: "unverified until org"` with `candidates`, `silent` and `structure`: the docs
  are silent on the runtime outcome (roll-up saves at steps 16 and 17, which saves are recursive,
  the delete and undelete order). The key states the structure only; the org run settles it.

Cases 16, 23, 28, 33, 38 to 41 and 53 use a Process Builder process (`_Process` flows); new
processes still deploy to a scratch org. Case 15 and the other workflow cases add workflow rules, as
case 11 does. Roll-up cases 19, 25, 31, 36, 40, 43, 45 and 47 sum a roll-up field into a grandparent.

## Recursion cases (57 and up)

`generate.js` also writes cases 57 to 78, the recursion axis (d) of `coverage.json`:
the eleven shapes the goal lists (self-updating after trigger with no guard, a static guard and 201 records,
an after-save flow updating its own record, a workflow re-fire, the two-object cycles, a cycle stopped by
entry criteria, a partial-success re-fire and depth past 16), and one case for each further shape found in public reports
of recursion bugs. Its Process Builder
"evaluate multiple times" row is `not covered`, with the reason in the cell. Every writer also appends its
name to `Trace__c`, so the org run reads the sequence as well as the last writer.

Each recursion key entry carries `recursion`: `entry` (the DML that starts it), `path` (the components in
the order they run) and `closingEdge` (`from`, `to`, `by`, and `stoppedBy` when entry criteria end the
cycle), or `none: <reason>` when the shape has no cycle. Two more key shapes:

- `expected.fails`: the save fails on the trigger depth limit of 16;
  the case still names the component that closes the cycle.
- `expected.guard`: the static guard or counter class. Where the scan cannot see what trips the guard
  (records past 200, Bulk API batches, time-trigger batches), the guard is the `blindSpot` and the
  outcome is `unverified until org`.

Records with `count`, `rows` or `change` in the key's record state are loaded that way by the org run
(many rows in one DML, named rows with partial success, an update of the named fields).

Cases 79 to 88 fill the rest of axis (d): a three-object cycle, a cycle through a roll-up, a
grandparent roll-up chain, a cross-object workflow field update on a master-detail parent (`targetObject`), a Queueable chain, a platform event subscriber, and more shapes from those reports (two triggers'
Queueables, a nested after update inside an after insert, a future callout into the same org, a same-object
hierarchy cascade). In case 80 the after-save flow of the child updates the parent, the roll-up saves the parent again,
and the trigger of the parent updates the children. Case 87 needs a named credential `ScanCase87_Self` that is not in its folder. The managed
package and two-org shapes are `not covered`, with the reason in the cell.

## Apex body cases (89 to 96)

Each of these cases tests one way in which the scan reads an Apex body. They fill no cell of `coverage.json`. Every
writer writes its name into `Last__c` and appends it to `Trace__c`. The org confirmed all 8 keys.

| Case | Shape | Scan against the org |
|---|---|---|
| 89 | A static once-flag that the trigger sets after its guarded block | B1 names no writer, B2 names a wrong cause |
| 90 | A write in an inline DML of an after trigger, with another writer after it | right |
| 91 | The same DML twice, with another DML between | right |
| 92 | A before insert handler that writes the new rows and also updates the parent | wrong cause |
| 93 | A class with a callout in a method that the write does not call | right |
| 94 | A Queueable whose constructor and `execute` both write | right |
| 95 | An `@future` method that a Queueable calls | right |
| 96 | A handler that writes the checked record and inserts a second record of the same object | wrong cause |

"Known limits" in `../README.md` gives the reason for 89, 92 and 96.
