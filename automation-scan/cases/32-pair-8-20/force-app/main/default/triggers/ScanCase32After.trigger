trigger ScanCase32After on ScanCase32__c (after insert) {
    List<ScanCase32__c> rows = new List<ScanCase32__c>();
    for (ScanCase32__c r : Trigger.new) {
        rows.add(new ScanCase32__c(Id = r.Id, Last__c = 'ScanCase32After'));
    }
    update rows;
}
