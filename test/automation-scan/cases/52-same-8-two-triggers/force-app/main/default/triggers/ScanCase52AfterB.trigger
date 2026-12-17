trigger ScanCase52AfterB on ScanCase52__c (after insert) {
    List<ScanCase52__c> rows = new List<ScanCase52__c>();
    for (ScanCase52__c r : Trigger.new) {
        rows.add(new ScanCase52__c(Id = r.Id, Last__c = 'ScanCase52AfterB'));
    }
    update rows;
}
