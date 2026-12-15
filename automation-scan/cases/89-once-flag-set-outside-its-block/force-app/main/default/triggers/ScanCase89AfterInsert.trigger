trigger ScanCase89AfterInsert on ScanCase89__c (after insert) {
    List<ScanCase89__c> rows = new List<ScanCase89__c>();
    for (ScanCase89__c r : Trigger.new) {
        rows.add(new ScanCase89__c(Id = r.Id, Last__c = 'ScanCase89AfterInsert', Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase89AfterInsert'));
    }
    update rows;
}
