trigger ScanCase27After on ScanCase27__c (after insert) {
    List<ScanCase27__c> rows = new List<ScanCase27__c>();
    for (ScanCase27__c r : Trigger.new) {
        rows.add(new ScanCase27__c(Id = r.Id, Last__c = 'ScanCase27After'));
    }
    update rows;
}
