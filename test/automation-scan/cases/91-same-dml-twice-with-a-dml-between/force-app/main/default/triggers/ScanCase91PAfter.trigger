trigger ScanCase91PAfter on ScanCase91P__c (after update) {
    List<ScanCase91__c> rows = [SELECT Id, Trace__c FROM ScanCase91__c WHERE Parent__c IN :Trigger.newMap.keySet()];
    for (ScanCase91__c r : rows) {
        r.Last__c = 'ScanCase91PAfter';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase91PAfter';
    }
    update rows;
}
