trigger ScanCase83Enqueue on ScanCase83__c (after insert, after update) {
    System.enqueueJob(new ScanCase83Job(Trigger.newMap.keySet()));
}
