trigger ScanCase20Enqueue on ScanCase20__c (after insert) {
    System.enqueueJob(new ScanCase20Job(Trigger.newMap.keySet()));
}
