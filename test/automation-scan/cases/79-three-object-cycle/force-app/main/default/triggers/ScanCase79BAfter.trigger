trigger ScanCase79BAfter on ScanCase79B__c (after update) {
    List<ScanCase79C__c> rows = [SELECT Id, Trace__c FROM ScanCase79C__c WHERE Parent__c IN :Trigger.newMap.keySet()];
    for (ScanCase79C__c r : rows) {
        r.Last__c = 'ScanCase79BAfter';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase79BAfter';
    }
    update rows;
}
