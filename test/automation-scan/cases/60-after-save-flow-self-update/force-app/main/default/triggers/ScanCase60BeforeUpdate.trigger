trigger ScanCase60BeforeUpdate on ScanCase60__c (before update) {
    for (ScanCase60__c r : Trigger.new) {
        r.Last__c = 'ScanCase60BeforeUpdate';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase60BeforeUpdate';
    }
}
