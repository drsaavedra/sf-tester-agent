trigger ScanCase47Enqueue on ScanCase47__c (after insert) {
    System.enqueueJob(new ScanCase47Job(Trigger.newMap.keySet()));
}
