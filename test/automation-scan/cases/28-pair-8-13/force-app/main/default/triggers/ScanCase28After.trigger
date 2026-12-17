trigger ScanCase28After on ScanCase28__c (after insert) {
    List<ScanCase28__c> rows = new List<ScanCase28__c>();
    for (ScanCase28__c r : Trigger.new) {
        rows.add(new ScanCase28__c(Id = r.Id, Last__c = 'ScanCase28After'));
    }
    update rows;
}
