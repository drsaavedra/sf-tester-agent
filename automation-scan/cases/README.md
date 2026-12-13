# Seeded cases for the static automation scan

Each folder is one seeded automation bug in sfdx source format, on its own custom objects
(`ScanCase<nn>__c`). `answer-key.json` gives, for each case, the object, the DML event, the
field the check is about, the record state, and the expected cause: the component and its
stage, by step number on the Salesforce Order of Execution page. Case 06 expects `none`.

The key was written before any scan existed, so the scan is measured against it, not fitted to it.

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
