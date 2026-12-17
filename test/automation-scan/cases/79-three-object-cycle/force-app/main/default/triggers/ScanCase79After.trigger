trigger ScanCase79After on ScanCase79__c (after update) {
    List<ScanCase79B__c> rows = [SELECT Id, Trace__c FROM ScanCase79B__c WHERE Parent__c IN :Trigger.newMap.keySet()];
    for (ScanCase79B__c r : rows) {
        r.Last__c = 'ScanCase79After';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase79After';
    }
    update rows;
}
