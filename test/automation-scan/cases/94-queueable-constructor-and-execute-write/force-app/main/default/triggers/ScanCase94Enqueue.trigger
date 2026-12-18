trigger ScanCase94Enqueue on ScanCase94__c (after insert) {
    System.enqueueJob(new ScanCase94Job(Trigger.newMap.keySet()));
    List<ScanCase94__c> rows = [SELECT Id, Trace__c FROM ScanCase94__c WHERE Id IN :Trigger.newMap.keySet()];
    for (ScanCase94__c r : rows) {
        r.Last__c = 'ScanCase94Enqueue';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase94Enqueue';
    }
    update rows;
}
