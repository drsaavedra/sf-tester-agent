trigger ScanCase93AfterInsert on ScanCase93__c (after insert) {
    ScanCase93Handler.stamp(Trigger.newMap.keySet());
}
