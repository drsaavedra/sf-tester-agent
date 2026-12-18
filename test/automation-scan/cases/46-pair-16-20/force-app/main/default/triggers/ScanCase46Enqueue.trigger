trigger ScanCase46Enqueue on ScanCase46__c (after insert) {
    System.enqueueJob(new ScanCase46Job(Trigger.newMap.keySet()));
}
