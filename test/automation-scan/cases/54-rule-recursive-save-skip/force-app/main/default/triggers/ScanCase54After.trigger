trigger ScanCase54After on ScanCase54__c (after insert) {
    List<ScanCase54__c> rows = new List<ScanCase54__c>();
    for (ScanCase54__c r : Trigger.new) {
        rows.add(new ScanCase54__c(Id = r.Id, Last__c = 'ScanCase54After'));
    }
    update rows;
}
