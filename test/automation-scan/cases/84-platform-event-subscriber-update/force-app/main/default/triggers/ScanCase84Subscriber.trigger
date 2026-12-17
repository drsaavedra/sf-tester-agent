trigger ScanCase84Subscriber on ScanCase84E__e (after insert) {
    Set<Id> ids = new Set<Id>();
    for (ScanCase84E__e ev : Trigger.new) {
        ids.add((Id) ev.Record_Id__c);
    }
    List<ScanCase84__c> rows = [SELECT Id, Trace__c FROM ScanCase84__c WHERE Id IN :ids];
    for (ScanCase84__c r : rows) {
        r.Last__c = 'ScanCase84Subscriber';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase84Subscriber';
    }
    update rows;
}
