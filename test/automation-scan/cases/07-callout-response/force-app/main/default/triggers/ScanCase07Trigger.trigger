// Case 07: Score__c is set after commit from an HTTP response the scan cannot see.
trigger ScanCase07Trigger on ScanCase07__c (after insert) {
    ScanCase07Callout.fetchScores(Trigger.newMap.keySet());
}
