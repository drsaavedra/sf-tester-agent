# Static automation scan

This folder is an experiment. It tests one question: can a scan of the metadata, without a debug log, name the
automation that caused a field value?

You give the scan one object, one DML event and one field. The scan reads the metadata folder and puts the
automation of that save in the Salesforce order of execution. Then it names the last component that writes the field.

The scan is not part of sf-tester. No `sf_*` tool and no `verify` command uses it.

## Run the scan

```
node automation-scan/scan.js <metadata dir> --object <Obj> --event <insert|update|delete> --field <Field> [--record <state.json>] --out <file.json>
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
| `blindSpots` | The components past which the scan cannot see, for example a callout or `Type.forName`. |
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
| `score.js` | Runs the scan on each seeded case and gives the score against the answer key. |
| `cases/` | 88 seeded cases, the answer key and the coverage matrix. Read `cases/README.md`. |

## Measure the scan

To score the scan against the answer key, with no org:

```
node automation-scan/score.js
```

To find what an org really saves for each case, deploy the cases to a scratch org and run the org oracle. Then score
the scan against the result:

```
node automation-scan/cases/run-org.js --org <scratch org alias> --out <raw.json>
node automation-scan/score.js --observed <raw.json>
```

`run-org.js` writes records and runs anonymous Apex. Use it on a scratch org only.

## Known limits

- The scan reads one level of Apex calls. It does not read a class that a called class calls.
- A dispatcher that selects its handler at run time, for example with `Type.forName`, is a blind spot.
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
  before trigger also stays at the trigger. A new row (`new Obj__c(Field__c = x)`, or `u = new Obj__c(...)` and then `u.Field__c = x`) still lands at its DML. A call to a
  class runs only the writes and DML of the called method and the methods of its class that it calls; a queued job
  runs `execute` (`start` and `finish` too) after commit, and its constructor in the caller's stage. An `@future`
  method that a sync method calls runs after commit, and its callout is not on the sync method's path. A call to a
  method the scan cannot find, a chained call (`H.getInstance().run()`, `new H().run()`), a method that calls its
  own class through an instance (`h.run()` on a variable typed `H`, `getInstance().run()`), or a write outside every
  method (an inner class), runs with the whole class. The methods one call reaches are read as one text, so a write
  in one of them after a DML in another lands after that DML. A call chained on the value that a static method
  returns (`H.getIds(x).isEmpty()`) is also read as a chained call, so it runs with the whole class.
- A row that a constructor builds into a field (`acc = new Obj__c();`), or a field set below the method that writes it,
  is not read as a new row: in a before trigger its write stays at the trigger.
