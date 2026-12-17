trigger ScanCase86AfterUpdate on ScanCase86__c (after update) {
    if (!ScanCase86Guard.ran) {
        ScanCase86Guard.ran = true;
        List<ScanCase86__c> rows = new List<ScanCase86__c>();
        for (ScanCase86__c r : Trigger.new) {
            rows.add(new ScanCase86__c(Id = r.Id, Last__c = 'ScanCase86AfterUpdate', Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase86AfterUpdate'));
        }
        update rows;
    }
}
