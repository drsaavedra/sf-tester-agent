trigger ScanCase31After on ScanCase31__c (after insert) {
    List<ScanCase31__c> rows = new List<ScanCase31__c>();
    for (ScanCase31__c r : Trigger.new) {
        rows.add(new ScanCase31__c(Id = r.Id, Last__c = 'ScanCase31After'));
    }
    update rows;
}
