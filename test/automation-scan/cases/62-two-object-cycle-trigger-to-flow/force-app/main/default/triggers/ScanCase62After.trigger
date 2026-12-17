trigger ScanCase62After on ScanCase62__c (after update) {
    List<ScanCase62B__c> rows = [SELECT Id, Trace__c FROM ScanCase62B__c WHERE Parent__c IN :Trigger.newMap.keySet()];
    for (ScanCase62B__c r : rows) {
        r.Last__c = 'ScanCase62After';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase62After';
    }
    update rows;
}
