trigger ScanCase26Enqueue on ScanCase26__c (after insert) {
    System.enqueueJob(new ScanCase26Job(Trigger.newMap.keySet()));
}
