# Seeded cases for the static automation scan

Each folder is one seeded automation bug in sfdx source format, on its own custom objects
(`ScanCase<nn>__c`). `answer-key.json` gives, for each case, the object, the DML event, the
field the check is about, the record state, and the expected cause: the component and its
stage, by step number on the Salesforce Order of Execution page. Case 06 expects `none`.

The key was written before any scan existed, so the scan is measured against it, not fitted to it.

Not validated on an org. These files have not been deployed or run. Case 07 needs a named
credential `ScanCase07_Service` that is not in its folder. Deploy each case on a scratch org
before you trust its `check` line.
