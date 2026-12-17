trigger ScanCase95Enqueue on ScanCase95__c (after insert) {
    System.enqueueJob(new ScanCase95Job(Trigger.newMap.keySet()));
}
