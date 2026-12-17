trigger ScanCase80PAfter on ScanCase80P__c (after update) {
    List<ScanCase80__c> rows = [SELECT Id, Amount__c, Trace__c FROM ScanCase80__c WHERE Parent__c IN :Trigger.newMap.keySet()];
    for (ScanCase80__c r : rows) {
        r.Amount__c = (r.Amount__c == null ? 0 : r.Amount__c) + 1;
        r.Last__c = 'ScanCase80PAfter';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase80PAfter';
    }
    update rows;
}
