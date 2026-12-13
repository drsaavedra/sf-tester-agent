trigger ScanCase79CAfter on ScanCase79C__c (after update) {
    List<ScanCase79__c> rows = new List<ScanCase79__c>();
    for (ScanCase79C__c r : Trigger.new) {
        rows.add(new ScanCase79__c(Id = r.Root__c, Last__c = 'ScanCase79CAfter', Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase79CAfter'));
    }
    update rows;
}
