trigger ScanCase67AfterSelf on ScanCase67__c (after insert, after update) {
    ScanCase67Counter.level++;
    if (ScanCase67Counter.level <= 20) {
        List<ScanCase67__c> rows = new List<ScanCase67__c>();
        for (ScanCase67__c r : Trigger.new) {
            rows.add(new ScanCase67__c(Id = r.Id, Last__c = 'ScanCase67AfterSelf', Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase67AfterSelf'));
        }
        update rows;
    }
}
