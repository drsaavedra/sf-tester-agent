trigger ScanCase41Enqueue on ScanCase41__c (after insert) {
    System.enqueueJob(new ScanCase41Job(Trigger.newMap.keySet()));
}
