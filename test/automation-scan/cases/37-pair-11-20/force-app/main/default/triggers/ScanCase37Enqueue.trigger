trigger ScanCase37Enqueue on ScanCase37__c (after insert) {
    System.enqueueJob(new ScanCase37Job(Trigger.newMap.keySet()));
}
