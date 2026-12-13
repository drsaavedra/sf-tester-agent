trigger ScanCase56AfterUndelete on ScanCase56__c (after undelete) {
    List<ScanCase56__c> rows = new List<ScanCase56__c>();
    for (ScanCase56__c r : Trigger.new) {
        rows.add(new ScanCase56__c(Id = r.Id, Last__c = 'ScanCase56AfterUndelete'));
    }
    update rows;
}
