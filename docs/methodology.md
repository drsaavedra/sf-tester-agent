# Methodology

This document is for a reviewer. It tells you how the measurements in this repo are made, and how to make them again
on your own org. Each section is one measurement.

## The static automation scan

### The question

The scan in `automation-scan/` is an experiment. It tests one question: can a scan of the metadata, without a debug
log, name the automation that caused a field value? The scan is not part of sf-tester. `automation-scan/README.md`
tells you how to run the scan and how to read its output.

### What a case is

A case is one seeded automation bug. Each case is a folder in `test/automation-scan/cases/`, in sfdx source format,
on its own custom objects (`ScanCase<nn>__c`). The folder holds only the flows, triggers, classes and rules of that
bug.

`test/automation-scan/cases/answer-key.json` has one entry for each case. The entry gives the object, the DML event,
the field that the check is about, the record state and the expected cause. The expected cause is a component and its
stage. The stage is a step number on the Salesforce Order of Execution page. `automation-scan/stages.json` holds these
steps, each with a quote from that page.

### Two cohorts

The keys of cases 01 to 12 were written before the scan existed. Thus, the scan is measured against these keys, and
the keys were not fitted to the scan. One key changed later: case 06 expected no writer until December 15, 2026,
but its trigger does write the field.

The keys of cases 13 to 96 were written after the scan existed. Each of these entries has `keyed: "after-scan"`, and
`score.js` scores them as a separate cohort. A key that is written after the scan can follow the design of the scan.
Thus, this cohort is weaker evidence than cases 01 to 12. Two controls make it stronger. The author of cases 13 to 88
did not read the scan code. The keys of cases 89 to 96 were written before the scan ran on them.

`test/automation-scan/cases/README.md` gives each key shape (a tie, a blind spot, a failed save, a cycle) and the
coverage matrix of cases 13 to 96.

### The org run

A key is a prediction. The org run finds what a real org saves. `test/automation-scan/cases/run-org.js` runs the DML
event of each key on a scratch org with anonymous Apex. Then it reads back the saved records.

Each writer in a case writes its name into the field `Last__c`. Thus, the saved value names the last writer. In the
recursion cases (57 to 88) and in cases 89 to 96, each writer also adds its name to `Trace__c`. Thus, the run also
reads the order in which the writers ran.

The run gives each case one verdict: `key confirmed`, `settled`, `loop observed`, `key wrong` or `not observable`.
`test/automation-scan/cases/README.md`, section "What the org did", gives the count of each verdict and the reason for
each case that the org cannot show.

### How a row is scored

`test/automation-scan/score.js` scores each case two times:

- Row B1 runs the scan with no record state.
- Row B2 runs the scan with the record state of the key (`--record`).

Each row has three scores:

| Score | The row is right when |
|---|---|
| Right component | The scan names the expected component as the last writer, and it names no wrong writer. For a tie in the key, the scan marks the tie and names no writer as sure. For a validation rule, the rule is in the chain and the scan did not find it false. |
| Right stage | The scan puts the component at the expected step of the order of execution. Only a key that gives a stage is counted. |
| Wrong cause named | This column counts errors. The scan names a writer that is not the expected one. A save that a rule or an error stops has no writer, so each named writer is a wrong cause, unless the key has `fails`. |

The wrong cause is the most important score. A wrong cause sends a developer to the wrong component. A missing cause
only gives no help. The scorer gives no partial credit: a writer named on a save that another component decided is a
wrong cause.

Without `--observed`, `score.js` compares the scan with the key. With `--observed`, it also compares the scan with what
the org saved, in the columns that start with `org:`. A case that the org cannot show has `n/a` in those columns. A key
with `outOfScope` is not in the totals, and `score.js` prints the reason. For a key with a cycle, two more columns
score the entry point and the closing edge of the cycle.

`test/automation-scan/cases/README.md`, section "How `score.js` scores a case", gives each rule in full.

### The result

This table is a copy of the table in `automation-scan/README.md`, section "Results". It is the score against what a
scratch org saved (December 2026). If the two tables are different, the README is correct.

| Cases | Record state | Right component | Right stage | Wrong cause named |
|---|---|---|---|---|
| 01 to 12 | no | 7 of 8 | 6 of 7 | 1 |
| 01 to 12 | yes | 8 of 8 | 7 of 7 | 0 |
| 13 to 96 | no | 70 of 80 | 40 of 44 | 2 |
| 13 to 96 | yes | 71 of 80 | 40 of 44 | 2 |

The README section "Known limits" gives the reason for each wrong cause.

### Make the table again

You need Node 24 or later, the Salesforce CLI, a Dev Hub and a new scratch org that you own. The commands start in the
root folder of this repo.

1. Write the cases again:

   ```
   node test/automation-scan/cases/generate.js
   ```

   The command writes cases 13 to 96, their key entries and their coverage cells. It keeps all other key entries. On a
   clean checkout, `git status` shows no change after this command. A change shows that the cases in the repo are not
   the cases that the generator makes.

2. Make an empty sfdx project outside this repo. This repo has no `sfdx-project.json`.

3. For each case folder, copy its `force-app` folder into the empty project. Then deploy it to your scratch org:

   ```
   sf project deploy start --source-dir force-app --target-org <your scratch org>
   ```

   Deploy each case alone. Remove the `force-app` folder of the last case before you copy the next case.

4. Write the permission set that lets the run read and write the fields of all the cases:

   ```
   node test/automation-scan/cases/run-org.js --permset <empty project>/force-app/main/default
   ```

   Deploy the permission set `ScanCaseObserver`, and assign it to your user.

   CAUTION: `run-org.js` writes records and runs anonymous Apex. For case 04, it sets one flow to inactive and then to
   active again. Do not use it on a sandbox or on a production org.

5. Run each key on your scratch org:

   ```
   node test/automation-scan/cases/run-org.js --org <your scratch org> --out <raw.json>
   ```

   To run some cases only, add `--only 01-flow-overwrites-trigger,02-rule-blocks-cascade` or `--from 13 --to 56`. The
   command adds each result to `<raw.json>`, so you can run the cases in parts.

6. Score the scan against the key and against what your org saved:

   ```
   node test/automation-scan/score.js --observed <raw.json>
   ```

   The last tables of the output give the totals for each row type (B1 and B2) and each cohort. Compare them with
   the table in "The result".

`score.js` without `--observed` needs no org. It scores the scan against the key only. Its exit code is 1 while the
scan names the decoy flow of case 06 in one of the two rows. In December 2026, row B1 of case 06 names that flow, so
the exit code 1 is the expected result.
