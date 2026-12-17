trigger ScanCase85BEnqueue on ScanCase85__c (after update) {
    System.enqueueJob(new ScanCase85BJob(Trigger.newMap.keySet()));
}
