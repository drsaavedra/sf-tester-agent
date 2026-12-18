trigger ScanCase44Enqueue on ScanCase44__c (after insert) {
    System.enqueueJob(new ScanCase44Job(Trigger.newMap.keySet()));
}
