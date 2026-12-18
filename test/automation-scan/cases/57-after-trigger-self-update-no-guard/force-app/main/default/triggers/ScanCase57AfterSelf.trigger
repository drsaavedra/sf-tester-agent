trigger ScanCase57AfterSelf on ScanCase57__c (after insert, after update) {
    List<ScanCase57__c> rows = new List<ScanCase57__c>();
    for (ScanCase57__c r : Trigger.new) {
        rows.add(new ScanCase57__c(Id = r.Id, Last__c = 'ScanCase57AfterSelf', Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase57AfterSelf'));
    }
    update rows;
}
