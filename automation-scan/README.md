# Static automation scan

This folder is the engine of the sf-tester explain layer for automation. The scan answers one question: which
automation caused a field value? It reads only the metadata. It does not use a debug log.

You give the scan one object, one DML event and one field. The scan reads the metadata folder and puts the
automation of that save in the Salesforce order of execution. Then it names the last component that writes the field.

Explain uses the scan: after a FAIL, its field writer family names the last writer that the scan is sure of. See
[Explain a FAIL](../docs/reference.md#explain-a-fail). No `verify` command uses the scan.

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
| `blindSpots` | The components past which the scan cannot see, for example a callout, `Type.forName`, a Process Builder process, an Apex write that the scan cannot read or a class outside the project. |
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

### What the seeded cases show

The org agrees with the answer key on cases 06 and 77.

- **No `--record`.** The scan reads all criteria as possibly true. Thus, it can name a flow that does not
  run (case 06).
- **Process Builder.**
  - The scan knows that an active process runs. It does not read what the process does.
  - The process is a blind spot with the limit `process: not read`.
  - The scan does not name a writer that runs before the process (cases 16, 23, 28 and 33). It names a writer that
    runs after the process.
  - The scan never names a process as the writer.
  - Two processes on one object and event are `ambiguous`.
- **A save that fails.**
  - The scan can name a writer in a save that fails.
  - The scan does not know if a validation rule in a cascaded save is true. The rule is in `chain` as a possible
    block, not in `blockedBy` (case 77).
  - The scan does not use the trigger depth limit of 16. In case 80 it finds the cycle and also names a writer, but
    the org saves nothing.
- **Async work and platform events.**
  - The scan does not follow the saves of async work. It does not read platform events.
  - Thus, it does not name a loop through a Queueable job (case 83) or through a platform event (case 84).
  - Both loops continue in the org, and the output shows no blind spot for them.
  - In case 84 the scan also names no writer.
- **Cycles.** The scan names a cycle only when the same DML or roll-up starts again in the saves that it started. It
  does not name these as a cycle:
  - a trigger rerun after a workflow field update
  - a retry after a partial success
  - an after-save flow that updates records of its own object.

### What the scan cannot see

These limits come from how the scan reads the metadata.

- **Apex calls.** The scan reads one level of Apex calls. It does not read a class that a called class calls.
- **Classes outside the project.** A call to a class that is not in the project, or a handler that extends one, is a
  blind spot. The scan knows the classes of Apex itself from a list in `read.js`. A name that is not in the list reads
  as a class outside the project, so the scan then names fewer writers.
- **Base classes in the project.** The scan reads the writes and the DML of a class in the project that a handler
  extends, on all levels. It gives them to the handler.
  - It reads a base method only when the trigger, the handler or a base method calls it, or when the trigger gives the
    handler to a dispatcher.
  - A trigger can give a handler to a dispatcher as an object (`Disp.run(new H())`), as a variable, in a list, or as a
    type (`Disp.run(H.class)`, or `Disp.run(Outer.Inner.class)` for an inner class). The scan then reads each public
    method of the base classes that the handler does not override.
  - The scan does not know which methods the dispatcher calls. Thus, a write that only the dispatcher can start is a
    possible writer (`ambiguous`, with the component in `hiddenBy`), never the sure last writer. This applies also to a
    method of the handler itself, and to the saves that its DML starts.
  - The scan can still name such a handler as sure for a write in a method that the trigger itself calls. When the
    trigger makes the object (`new H()`), this applies also to the constructor.
  - When the handler overrides a base method, the scan reads the base method only if `super` calls it.
  - The scan does not read a class that a base class calls, and does not read the base class of an inner class. These
    limits give no blind spot, so the scan can name an earlier writer as sure.
- **XML comments.** The scan ignores a part of a metadata file that is in an XML comment.
- **Record Ids.** A flow entry condition or a validation rule can compare the 15 character form and the 18 character
  form of one record Id. The Salesforce documentation does not say if they are equal, so the result is `UNKNOWN`. Two
  values of 15 characters that differ only in case can be two records or one text code, so they are `UNKNOWN` too. Other
  Ids of different records are not equal.
- **Dispatchers.** A dispatcher that selects its handler at run time, for example with `Type.forName`, is a blind
  spot.
- **The running user.** The scan does not know the running user. Criteria that read a global value such as
  `$Permission` or `$User` are `UNKNOWN`.
- **Record state (`--record`).**
  - The scan does not use the state after a Process Builder process. Later criteria in that save are `UNKNOWN`.
  - After an Apex write that the scan cannot read, later criteria on the field that it can change are `UNKNOWN`. When the
    name of the field is not known, this applies to all fields. It also applies to all fields after a subflow, an action
    or an update of a record variable in a flow. An action that only sends a message is an exception.
  - A flow whose criteria are false in the given state can thus stay in the chain. The scan does not name such a flow as
    sure, because it does not know if the flow runs.
  - A nested save that starts before the root record is saved does not change the before-save criteria of the root
    record.
  - When a trigger itself inserts a new record of the same object, a rule that reads the same field is `UNKNOWN`, not
    a sure block.
  - After Apex that selects its handler at run time, or that calls a class that the scan does not read, the scan still
    uses the state. Thus, it can drop a later flow that does run. Then it can name an earlier writer as sure.

### Callouts

The scan cannot see a callout response. Thus, it does not name a writer that makes a callout on the path to its
write. The callout is on the path when it is in one of these positions:

- before the write, or before the DML in the same method that saves the write
- in a method of the same class that this method calls first
- before a call to this method.

The scan also does not name these writes:

- a write in an `@future(callout=true)` method
- a write in the `execute`, `start` or `finish` method of a class that implements `Database.AllowsCallouts`, or in a
  method that they call.

The scan names a write in a sync method of that class.

These callouts do not hide a write:

- a callout in another `@future` method
- a callout in a method that the writer does not call before its write.

Other rules of the callout check:

- The scan reads the methods of one class only. It reads the methods of an inner class as methods of the outer class.
- A helper that both a hidden method and a sync method call is hidden for both.
- The check looks for the DML that saves a write only in the method of that write.

The next sections tell how the scan reads Apex. Read them when the scan output does not agree with the org.

### Static guards

A static guard is a static Boolean or number field that a trigger or a handler reads in an `if` (or an early
`return`) and also sets.

- The guarded code runs in the first trigger run of the transaction. The documentation does not say which records the
  first run holds.
- Thus, when the guard runs in the root save, the scan does not name its write. It puts a blind spot on the guard
  class.
- The scan names the write only when `count` is 1 or `rows` has one entry.
- The scan names a queued writer. It also names a writer under another flag of the guard class.
- The scan reads a guard that first runs in a cascaded save as one run.

These are not static guards:

- A guard keyed by the record, for example `Set<Id>.contains(r.Id)`.
- A re-entry guard. It sets the flag back before its block (or, after an early return, its method) ends, for example
  `running = false;` or `depth--`. Thus, each trigger run writes.
- A return inside braces (`if (done) { return; }`). The scan does not read it as a guard.

The scan reads a flag that any part of the same code sets as a guard. An example is a bypass flag that another
method sets.

### Once guards

A static flag guard is a once guard only when the code sets the flag to the value that closes the guard:

- `true` for `if (!F)` and `if (F) return`
- `false` for `if (F)`.

The scan reads `!(F)`, `false == F` and `true != F` as `!F`.

When the code compares the flag with a value that is not a literal, the scan does not read which value closes the
guard. Then a flag that the code always sets to one value is a once guard.

The scan does not read a flag as a once guard, and names its write, in these conditions:

- The code sets the flag to its open value before the `if` of the block, in the same block as the `if`. The code does
  not set the flag again before that `if`.
  - This is true also when the block, or the code after the block, sets the flag to its closed value.
  - Only a set in the same block as the `if` counts. A set in a block inside that block (for example in another `if`
    before this `if`) is not this reset.
- The block sets the flag only to its open value.
- A `return` in the block, or between the block and a set after the block, lets a run skip the set.

How a once guard changes the chain:

- A static Boolean flag guard stays set for the transaction (`stages.json` rule `static-once-per-transaction`).
- After the guarded block of a component runs once, later runs of that component in the chain write nothing and
  start no save.
- But the scan still reports a DML back into a save that is still running as a cycle.
- The flag is set at the position where the block sets it. A DML before that position cascades while the flag is not
  set, so a nested run of the component writes again.
- The scan does not model a counter guard this way: each run writes.
- The scan keys the guard by component, class and flag (`once`: `ApexClass:<C>.<flag>`). Thus, the guard does not
  stop another component, or a block under another flag.
- A call to a handler method sets only the flags of that method and the methods of its class that it calls.
- Queued work runs in its own transaction, so the guard does not stop it.

### Apex field writes

The scan reads a field write in these forms:

- `r.Field__c = x`, and the same write with an operator such as `+=` or `++`
- a write on an element of a list or a map, for example `Trigger.new[0].Field__c = x` or `m.get(id).Field__c = x`
- a write on a cast, for example `((Obj__c) s).Field__c = x`
- `r.put('Field__c', x)` and `r.put(Obj__c.Field__c, x)`.

The scan cannot read these writes:

- a `put` whose field name is not in the text, for example `r.put(name, x)`
- a write on a record whose type the scan cannot find
- the DML of a variable whose type the scan cannot find, also in a base class.

A write that the scan cannot read can be a write of the field in the question. Thus, it is a blind spot, and the scan
names no earlier writer as the sure last writer. When the text gives the object or the field of the write, and it is
not the one in the question, the write hides nothing.

### DML order

- The DML statements of one trigger or handler cascade in the order of the body.
- Each statement cascades, except a statement that repeats the statement before it (same object and operation) with
  no write that lands at it. That save adds nothing.
- A field write lands at the first DML at or after it on the object of the field, because that DML saves it.

### Rows of the triggering save (`triggerRows`)

- A before trigger (or its handler) that sets a field of its own object sets a `Trigger.new` record. The triggering
  save saves that record, so the write stays at the trigger.
- The scan cannot tell a `Trigger.new` row from a queried row of the same object. Thus, a queried row set in a before
  trigger also stays at the trigger.
- A row that the code builds with the Id of a `Trigger.new` row is that row (`triggerRows`). There are two forms:
  - `new Obj__c(Id = Trigger.new[i].Id, Field__c = x)`
  - `u = new Obj__c(Id = r.Id)`, and then `u.Field__c = x`.
- Thus, an update of these rows in a cascaded insert of the checked object writes the new rows, not the checked
  record.
- Only the `Id` field of the row counts. A lookup from the row, for example `r.Parent__c`, names another record.
- A loop variable `r` over `Trigger.new` (or `Trigger.newMap.values()`) is a row only in the body of its loop.
- In the two-step form, `u` is that row until one of these occurs:
  - The code sets `u` again, for example to a query result.
  - A later for-each loop declares `u` again (`for (Obj__c u : rows)`).
- The rebind check ignores the case of the name, thus `U = ...` also sets `u` again.
- A new row (`new Obj__c(Field__c = x)`, or `u = new Obj__c(...)` and then `u.Field__c = x`) still lands at its DML.
- The scan does not read these as a new row: a row that a constructor builds into a field (`acc = new Obj__c();`), or
  a field set below the method that writes it. In a before trigger, their write stays at the trigger.

### Calls to other classes

- A call to a class runs only the writes and DML of the called method and the methods of its class that it calls.
- A queued job runs `execute` (`start` and `finish` too) after commit. Its constructor runs in the stage of the
  caller. The org confirmed this order in case 94.
- An `@future` method that a sync method calls runs after commit. Its callout is not on the path of the sync method.
- The scan reads the methods that one call reaches as one text. Thus, a write in one of them after a DML in another
  lands after that DML.

An object of a class runs the methods that the code calls on it, on the events of those calls:

- `new H()` runs the constructor and the initial values of the fields.
- The scan follows the object through a variable, a second variable, a cast, a method that returns the object or a new
  one (`new H().init().run()`), a factory (`H.getInstance().run()`) and a static field (`H.instance.run()`). It does
  this in the trigger and in the class itself.
- A call on a variable with the type `H` is a call on an object of `H`.

When the scan cannot tell which methods run, each write that can run is a possible writer (`ambiguous`, with the
component in `hiddenBy`), never the sure last writer. This applies to:

- an object that the code gives to other code, for example a dispatcher, a list or a conditional expression
- a method that the scan cannot find
- a call on a variable that can also hold a different value
- a call on a variable whose type is a virtual or abstract class, when the scan does not see which object it holds
- a method that only a property or an inner class calls
- a write in an inner class or in a property, when the code that runs does not reach it.

The code reaches an inner class when it makes an object of the class or calls a method on one. It reaches a property
when it reads the property. A static property that the trigger names (`H.ready`) is an exception: each write in it is a
possible writer, never the sure one, since the scan does not tell a read from a set, a type or a variable with the name
of the class. When the code sets a property of an object, each write in the property is also a possible writer. A
property is no call when it writes nothing, queues no job and calls no other class of the project. Thus, when it calls
a class that is not in the project, the scan gives no blind spot, and it can name an earlier writer as sure. The scan
reads an inner class as one block. Thus, when the code uses one method of an inner class, the scan can name the class
as sure for a write in a different method of it.

### Scheduled paths of a flow

- The scan follows the connectors of a flow. It finds which elements are on a scheduled path and which run in the save.
- A write on a scheduled path occurs after the commit. The scan shows it as a possible writer (`ambiguous`), never as
  the sure last writer.
- Such a write also hides the sure writer of a different component. A flow that also writes the field in the save keeps
  its name.
- The scan does not follow the saves that a scheduled path starts.
- An action, a subflow or an update of a record variable on a scheduled path also hides the sure writer of a different
  component, before the flow or after it. The scan does not know what it writes. An action that only sends an email, a
  notification or a Chatter post writes no field, so on a scheduled path it does not hide a later flow.
- With `--record`, the entry of the scheduled path has the `criteria` of its flow.

### Assignments to `$Record`

- In a before-save flow, an assignment to a field of `$Record` is a write.
- In an after-save flow, it is a write only when a later element on its path updates `$Record`. With no such element,
  the scan reads no write.
- When each such update sets field values of its own, the documentation does not say if it also saves the assigned
  value. The write is then possible (`ambiguous`), never sure.

### Flows in a cascaded insert

- A flow in a cascaded insert of the checked object writes at the DML of its own element.
- A flow that updates `$Record` writes the new rows, so the scan drops it.
- A flow that updates records by filters can update the checked record, but the scan does not read the filters.
  Thus, the scan shows that flow as a possible writer (`ambiguous`, with the flow in `hiddenBy`). It does not name the
  last writer as sure.
