trigger ScanCase86BAfterInsert on ScanCase86B__c (after insert) {
    List<ScanCase86__c> rows = new List<ScanCase86__c>();
    for (ScanCase86B__c r : Trigger.new) {
        rows.add(new ScanCase86__c(Id = r.Parent__c, Last__c = 'ScanCase86BAfterInsert'));
    }
    update rows;
}
