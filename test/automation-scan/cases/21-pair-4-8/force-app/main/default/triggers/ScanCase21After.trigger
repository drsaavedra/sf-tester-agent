trigger ScanCase21After on ScanCase21__c (after insert) {
    List<ScanCase21__c> rows = new List<ScanCase21__c>();
    for (ScanCase21__c r : Trigger.new) {
        rows.add(new ScanCase21__c(Id = r.Id, Last__c = 'ScanCase21After'));
    }
    update rows;
}
