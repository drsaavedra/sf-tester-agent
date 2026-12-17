trigger ScanCase89BeforeOnce on ScanCase89__c (before insert, before update) {
    if (!ScanCase89Guard.done) {
        for (ScanCase89__c r : Trigger.new) {
            r.Last__c = 'ScanCase89BeforeOnce';
            r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase89BeforeOnce';
        }
    }
    ScanCase89Guard.done = true;
}
