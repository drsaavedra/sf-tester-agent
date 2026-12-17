trigger ScanCase59AfterSelf on ScanCase59__c (after insert, after update) {
    if (!ScanCase59Guard.ran) {
        ScanCase59Guard.ran = true;
        List<ScanCase59__c> rows = new List<ScanCase59__c>();
        for (ScanCase59__c r : Trigger.new) {
            rows.add(new ScanCase59__c(Id = r.Id, Last__c = 'ScanCase59AfterSelf', Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase59AfterSelf'));
        }
        update rows;
    }
}
