trigger ScanCase58AfterSelf on ScanCase58__c (after insert, after update) {
    if (!ScanCase58Guard.ran) {
        ScanCase58Guard.ran = true;
        List<ScanCase58__c> rows = new List<ScanCase58__c>();
        for (ScanCase58__c r : Trigger.new) {
            rows.add(new ScanCase58__c(Id = r.Id, Last__c = 'ScanCase58AfterSelf', Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase58AfterSelf'));
        }
        update rows;
    }
}
