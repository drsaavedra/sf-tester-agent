trigger ScanCase61BeforeUpdate on ScanCase61__c (before update) {
    for (ScanCase61__c r : Trigger.new) {
        r.Last__c = 'ScanCase61BeforeUpdate';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase61BeforeUpdate';
    }
}
