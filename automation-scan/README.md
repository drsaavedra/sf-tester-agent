# Static automation scan

This folder is the engine of the sf-tester explain layer for automation. The scan answers one question: which
automation caused a field value? It reads only the metadata. It does not use a debug log.

You give the scan one object, one DML event and one field. The scan reads the metadata folder and puts the
automation of that save in the Salesforce order of execution. Then it names the last component that writes the field.

No `sf_*` tool and no `verify` command uses the scan yet.

## Run the scan

```
node automation-scan/scan.js <metadata dir> --object <Obj> --event <insert|update|delete|undelete> --field <Field> [--record <state.json>] --out <file.json>
```

- `<metadata dir>` is a folder in source format: a repo or a retrieve. The scan does not connect to an org.
- `--record` is optional. It gives the state of the root record as `{ "<Object>": { "<Field>": value } }`. With it,
  the scan removes a flow or a validation rule whose criteria are false. Two optional keys under the root object give
  the number of records in the DML: `count` (a number) or `rows` (a list with one entry for each record). The scan
  uses them only for a static guard (see "Known limits").

The scan uses only the Node standard library. It has no runtime dependency.

## Output

The output file has these fields:

| Field | Contents |
|---|---|
| `chain` | Each component that runs in the save, in order: its stage, the fields it writes, and the saves it cascades into. |
| `lastWriter` | The last component that writes the field, or `null` when the scan cannot name one. |
| `ambiguous` | The components whose order the Salesforce documentation does not give. |
| `cycles` | The recursion that the scan finds, with its entry point. |
| `blindSpots` | The components past which the scan cannot see, for example a callout, `Type.forName` or a Process Builder process. |
| `dropped`, `blockedBy`, `ignoredState` | Only with `--record`. See below. |

With `--record`:

- `dropped` lists the components whose criteria are false.
- `blockedBy` names a validation rule that is true in the root save. That rule fails the whole DML, so `lastWriter`
  is `null`.
- `ignoredState` lists the objects in the state file that are not the root object. The scan uses the state of the root
  record only. A cascaded save reads its criteria as `UNKNOWN`.

Each node has an ID in the form `Flow:<ApiName>`, `ApexTrigger:<Name>`, `ApexClass:<Name>` or
`ValidationRule:<Object>.<Name>`. Each edge has a confidence:

- `extracted`: the scan read the fact from the metadata. Flows, validation rules, workflow rules and trigger stages
  are `extracted`.
- `inferred`: the scan found the fact with a regular expression. Apex field writes are `inferred`.
- `ambiguous`: the documentation does not give the order. Two triggers on one object and one event are an example.

## Files

| File | Contents |
|---|---|
| `stages.json` | The 20 steps of the order of execution and 9 rules for components in one step (the order, a rerun, a skip or a run once per transaction), each with a quote from the Salesforce documentation. |
| `read.js` | Reads a metadata folder into graph nodes and edges. |
| `criteria.js` | Evaluates flow entry conditions and validation formulas against a record state: true, false or `UNKNOWN`. |
| `chain.js` | Orders the save, follows the cascades and names the last writer. |
| `scan.js` | The command. |

## Measure the scan

The tests of the scan are in `test/automation-scan/`: `score.js`, which runs the scan on each seeded case and gives the
score against the answer key and, with `--observed`, against the org, and `cases/`, the 96 seeded cases, the answer key
and the coverage matrix. Read `test/automation-scan/cases/README.md`.

[`docs/methodology.md`](../docs/methodology.md) tells a reviewer how a case is keyed, how the org run observes it,
how a row is scored, and how to make the result table again.

To score the scan against the answer key, with no org:

```
node test/automation-scan/score.js
```

To find what an org really saves for each case, deploy the cases to a scratch org and run the org oracle. Then score
the scan against the result:

```
node test/automation-scan/cases/run-org.js --org <scratch org alias> --out <raw.json>
node test/automation-scan/score.js --observed <raw.json>
```

`run-org.js` writes records and runs anonymous Apex. For case 04 it also sets one flow to inactive during the setup
and then to active again. Use it on a scratch org only.

## Results

This is the score against what a scratch org saved (December 2026). `test/automation-scan/cases/README.md` tells you how
to read it.

| Cases | Record state | Right component | Right stage | Wrong cause named |
|---|---|---|---|---|
| 01 to 12 | no | 7 of 8 | 6 of 7 | 1 |
| 01 to 12 | yes | 8 of 8 | 7 of 7 | 0 |
| 13 to 96 | no | 70 of 80 | 40 of 44 | 2 |
| 13 to 96 | yes | 71 of 80 | 40 of 44 | 2 |

The wrong causes are cases 06 (only with no record state), 77 and 80. A component is right only when the scan names no
wrong writer, so case 77 has no right component. "Known limits" gives the reason for each wrong cause.

The scan names the right writer on cases 89, 92 and 96. It reads a flag that the code sets right after its guarded
block as a once-flag (case 89). A save that starts before an insert saves its new record cannot write that record
(case 92). But work that this save queues runs after the commit, when the new record exists. Thus, the scan names a
queued job of that save as a writer, but not a sync call in it. A write in a cascaded insert of the checked object goes
to the new rows, not to the checked record (case 96).
A flow in that insert that updates records by filters can update the checked record. The scan shows that flow as a
possible writer (`ambiguous`), never as the sure last writer.

The cycle counts are against the answer key, not against the org. The key has a cycle in 25 of the counted cases. The
scan names the closing edge of 12 of them. It names no cycle in the 7 cases whose key says that there is none.

## Known limits

The seeded cases show these limits. The org agrees with the answer key on 06 and 77.

- With no `--record`, the scan reads all criteria as possibly true. Thus, it can name a flow that does not run
  (case 06).
- The scan knows that an active Process Builder process runs, but it does not read what the process does. The process
  is a blind spot with the limit `process: not read`. The scan does not name a writer that runs before the process
  (cases 16, 23, 28 and 33). It names a writer that runs after the process. It never names a process as the writer. Two
  processes on one object and event are `ambiguous`.
- The scan can name a writer in a save that fails. It does not know if a validation rule in a cascaded save is true:
  the rule is in `chain` as a possible block, not in `blockedBy` (case 77). It does not use the trigger depth limit of
  16: in case 80 it finds the cycle and also names a writer, but the org saves nothing.
- The scan does not follow the saves of async work, and it does not read platform events. Thus, it does not name a loop
  through a Queueable job (case 83) or through a platform event (case 84). Both loops continue in the org, and the
  output shows no blind spot for them. In case 84 the scan also names no writer.
- The scan names a cycle only when the same DML or roll-up starts again in the saves that it started. It does not name
  as a cycle a trigger rerun after a workflow field update, a retry after a partial success, or an after-save flow that
  updates records of its own object.

These limits come from how the scan reads the metadata:

- The scan reads one level of Apex calls. It does not read a class that a called class calls.
- A dispatcher that selects its handler at run time, for example with `Type.forName`, is a blind spot.
- With `--record`, the scan does not use the state after a Process Builder process. Later criteria in that save are
  `UNKNOWN`. Thus, the scan can name a later flow that does not run. A nested save that starts before the root record is
  saved does not change the before-save criteria of the root record. But when a trigger
  itself inserts a new record of the same object, a rule that reads the same field is `UNKNOWN`, not a sure block. After a flow with a subflow or an action, or Apex
  that selects its handler at run time, the scan still uses the state. Thus, it can drop a later flow that does run, and
  then it can name an earlier writer as sure.
- The scan cannot see a callout response. Thus, it does not name a writer that makes a callout on the path to its
  write: before the write or before the DML in the same method that saves it, in a method of the same class that this
  method calls first, or before a call to this method. A write in an `@future(callout=true)` method, or in the
  `execute`, `start` or `finish` of a class that implements `Database.AllowsCallouts` (or a method they call), is also
  not named; a sync method of that class is. A callout in another `@future` method, or in a method that the writer
  does not call before its write, does not hide the write. The scan reads the methods of one class only,
  and reads the methods of an inner class as methods of the outer class. A helper that both a hidden method and a sync
  method call is hidden for both. The check looks for the DML that saves a write in the write's own method only.
- The scan does not know the running user, so criteria that read a global value such as `$Permission` or `$User` are `UNKNOWN`.
- A static guard is a static Boolean or number field that a trigger or a handler reads in an `if` (or an early
  `return`) and also sets. The guarded code runs in the first trigger run of the transaction. The documentation does
  not say which records the first run holds. Thus, when the guard runs in the root save, the scan does not name its
  write and puts a blind spot on the guard class. The write is named only when `count` is 1 or `rows` has one entry. A queued writer, and a writer under another flag
  of the guard class, is named.
  The scan reads a guard that first runs in a cascaded save as one run. A guard keyed by the record (for example
  `Set<Id>.contains(r.Id)`) is not a static guard. A re-entry guard is not a static guard either: it sets the flag
  back before its block (or, after an early return, its method) ends, for example `running = false;` or `depth--`,
  so each trigger run writes. The scan does not read a return inside braces
  (`if (done) { return; }`) as a guard, and reads a flag set anywhere in the same code (for example a bypass flag that
  another method sets) as a guard.
- A static flag guard is a once guard only when the code sets the flag to the value that closes the guard: `true` for
  `if (!F)` and `if (F) return`, `false` for `if (F)`. The scan reads `!(F)`, `false == F` and `true != F` as `!F`.
  When the code compares the flag with a value that is not a literal, the scan does not read which value closes the
  guard, and a flag that the code always sets to one value is a once guard. The scan does not read a flag as a once
  guard, and names its write, in these conditions:
  - The code sets the flag to its open value before the `if` of the block, in the same block as the `if`, and does
    not set the flag again before that `if`. This is true also when the block, or the code after the block, sets the
    flag to its closed value. Only a set in the same block as the `if` counts: a set in a block inside that block (for
    example in another `if` before this `if`) is not this reset.
  - The block sets the flag only to its open value.
  - A `return` in the block, or between the block and a set after the block, lets a run skip the set.
- A static Boolean flag guard stays set for the transaction (`stages.json` rule `static-once-per-transaction`). After
  the guarded block of a component runs once, later runs of that component in the chain write nothing and start no
  save, but a DML back into a save that is still running is still reported as a cycle. The flag is set at the
  position where the block sets it: a DML before that position cascades while the flag is not set, so a nested run of
  the component writes again. A counter guard is not
  modelled this way: each run writes. The scan keys the guard by component, class and flag (`once`:
  `ApexClass:<C>.<flag>`), so another component, or a block under another flag, is not stopped. A call to a handler
  method sets only the flags of that method and the methods of its class that it calls. Queued work runs in its own
  transaction, so the guard does not stop it.
- The DML statements of one trigger or handler cascade in the order of the body. Each statement cascades, except one
  that repeats the statement before it (same object and operation) with no write that lands at it: that save adds nothing. A field write lands at the first
  DML at or after it on the object of the field, because that DML saves it. A before trigger (or its handler) that sets a
  field of its own object sets a `Trigger.new` record, which the triggering save saves: the write stays at the
  trigger. The scan cannot tell a `Trigger.new` row from a queried row of the same object, so a queried row set in a
  before trigger also stays at the trigger. A row that the code builds with the Id of a `Trigger.new` row is that
  row (`triggerRows`): `new Obj__c(Id = Trigger.new[i].Id, Field__c = x)`, or `u = new Obj__c(Id = r.Id)` and then
  `u.Field__c = x`. Thus, an update of these rows in a cascaded insert of the checked object writes the new rows, not
  the checked record. Only the `Id` field of the row counts: a lookup from the row, for example `r.Parent__c`, names
  another record. A loop variable `r` over `Trigger.new` (or `Trigger.newMap.values()`) is a row only in the body of
  its loop. In the two-step form, `u` is that row until the code sets `u` again, for example to a query result, or
  until a later for-each loop declares `u` again (`for (Obj__c u : rows)`). The rebind check ignores the case of the
  name, thus `U = ...` also sets `u` again. A new
  row (`new Obj__c(Field__c = x)`, or `u = new Obj__c(...)` and then `u.Field__c = x`) still lands at its DML. A call to a
  class runs only the writes and DML of the called method and the methods of its class that it calls; a queued job
  runs `execute` (`start` and `finish` too) after commit, and its constructor in the caller's stage (the org
  confirmed this order in case 94). An `@future`
  method that a sync method calls runs after commit, and its callout is not on the sync method's path. A call to a
  method the scan cannot find, a chained call (`H.getInstance().run()`, `new H().run()`), a method that calls its
  own class through an instance (`h.run()` on a variable typed `H`, `getInstance().run()`), or a write outside every
  method (an inner class), runs with the whole class. The methods one call reaches are read as one text, so a write
  in one of them after a DML in another lands after that DML. A call chained on the value that a static method
  returns (`H.getIds(x).isEmpty()`) is also read as a chained call, so it runs with the whole class.
- A row that a constructor builds into a field (`acc = new Obj__c();`), or a field set below the method that writes it,
  is not read as a new row: in a before trigger its write stays at the trigger.
- A flow in a cascaded insert of the checked object writes at the DML of its own element. A flow that updates
  `$Record` writes the new rows, so the scan drops it. A flow that updates records by filters can update the checked
  record, but the scan does not read the filters. Thus, the scan shows that flow as a possible writer (`ambiguous`,
  with the flow in `hiddenBy`), and it does not name the last writer as sure.
