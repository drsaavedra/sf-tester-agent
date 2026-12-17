trigger ScanCase14After on ScanCase14__c (after insert) {
    List<ScanCase14__c> rows = new List<ScanCase14__c>();
    for (ScanCase14__c r : Trigger.new) {
        rows.add(new ScanCase14__c(Id = r.Id, Last__c = 'ScanCase14After'));
    }
    update rows;
}
