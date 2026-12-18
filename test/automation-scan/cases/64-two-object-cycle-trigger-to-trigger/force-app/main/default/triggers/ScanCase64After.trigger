trigger ScanCase64After on ScanCase64__c (after update) {
    List<ScanCase64B__c> rows = [SELECT Id, Trace__c FROM ScanCase64B__c WHERE Parent__c IN :Trigger.newMap.keySet()];
    for (ScanCase64B__c r : rows) {
        r.Last__c = 'ScanCase64After';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase64After';
    }
    update rows;
}
