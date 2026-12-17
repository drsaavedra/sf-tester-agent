trigger ScanCase30After on ScanCase30__c (after insert) {
    List<ScanCase30__c> rows = new List<ScanCase30__c>();
    for (ScanCase30__c r : Trigger.new) {
        rows.add(new ScanCase30__c(Id = r.Id, Last__c = 'ScanCase30After'));
    }
    update rows;
}
