trigger ScanCase32Enqueue on ScanCase32__c (after insert) {
    System.enqueueJob(new ScanCase32Job(Trigger.newMap.keySet()));
}
