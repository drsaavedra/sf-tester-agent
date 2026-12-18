trigger ScanCase91AfterInsert on ScanCase91__c (after insert) {
    Set<Id> parentIds = new Set<Id>();
    for (ScanCase91__c r : Trigger.new) {
        parentIds.add(r.Parent__c);
    }
    List<ScanCase91P__c> parents = [SELECT Id FROM ScanCase91P__c WHERE Id IN :parentIds];
    update parents;
    List<ScanCase91__c> rows = [SELECT Id, Trace__c FROM ScanCase91__c WHERE Id IN :Trigger.newMap.keySet()];
    for (ScanCase91__c r : rows) {
        r.Last__c = 'ScanCase91AfterInsert';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase91AfterInsert';
    }
    update rows;
    update parents;
}
