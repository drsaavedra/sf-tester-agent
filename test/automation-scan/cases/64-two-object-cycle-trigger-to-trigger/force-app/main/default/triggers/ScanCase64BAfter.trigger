trigger ScanCase64BAfter on ScanCase64B__c (after update) {
    List<ScanCase64__c> rows = new List<ScanCase64__c>();
    for (ScanCase64B__c r : Trigger.new) {
        rows.add(new ScanCase64__c(Id = r.Parent__c, Last__c = 'ScanCase64BAfter', Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase64BAfter'));
    }
    update rows;
}
