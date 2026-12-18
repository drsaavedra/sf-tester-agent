trigger ScanCase29After on ScanCase29__c (after insert) {
    List<ScanCase29__c> rows = new List<ScanCase29__c>();
    for (ScanCase29__c r : Trigger.new) {
        rows.add(new ScanCase29__c(Id = r.Id, Last__c = 'ScanCase29After'));
    }
    update rows;
}
