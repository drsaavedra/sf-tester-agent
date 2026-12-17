trigger ScanCase92PAfter on ScanCase92P__c (after update) {
    List<ScanCase92__c> rows = [SELECT Id, Trace__c FROM ScanCase92__c WHERE Parent__c IN :Trigger.newMap.keySet()];
    for (ScanCase92__c r : rows) {
        r.Last__c = 'ScanCase92PAfter';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase92PAfter';
    }
    update rows;
}
