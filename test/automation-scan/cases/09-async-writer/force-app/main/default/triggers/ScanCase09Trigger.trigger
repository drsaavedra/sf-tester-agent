// Case 09: the trigger writes nothing; the Queueable it enqueues sets Status__c after commit.
trigger ScanCase09Trigger on ScanCase09__c (after insert) {
    System.enqueueJob(new ScanCase09Job(Trigger.newMap.keySet()));
}
