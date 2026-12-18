trigger ScanCase86AfterInsert on ScanCase86__c (after insert) {
    List<ScanCase86B__c> kids = new List<ScanCase86B__c>();
    for (ScanCase86__c r : Trigger.new) {
        kids.add(new ScanCase86B__c(Parent__c = r.Id));
    }
    insert kids;
    List<ScanCase86__c> rows = [SELECT Id, Trace__c FROM ScanCase86__c WHERE Id IN :Trigger.newMap.keySet()];
    for (ScanCase86__c r : rows) {
        r.Last__c = 'ScanCase86AfterInsert';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase86AfterInsert';
    }
    update rows;
}
