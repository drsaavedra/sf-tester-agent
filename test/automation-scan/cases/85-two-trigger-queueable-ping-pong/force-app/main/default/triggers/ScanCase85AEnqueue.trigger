trigger ScanCase85AEnqueue on ScanCase85__c (after update) {
    System.enqueueJob(new ScanCase85AJob(Trigger.newMap.keySet()));
}
