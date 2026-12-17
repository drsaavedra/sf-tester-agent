trigger ScanCase87AfterUpdate on ScanCase87__c (after insert, after update) {
    if (!System.isFuture()) {
        ScanCase87Sync.push(Trigger.newMap.keySet());
    }
}
