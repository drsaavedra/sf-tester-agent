trigger ScanCase76BeforeUpdate on ScanCase76__c (before update) {
    if (!ScanCase76Guard.ran) {
        ScanCase76Guard.ran = true;
        for (ScanCase76__c r : Trigger.new) {
            r.Last__c = 'ScanCase76BeforeUpdate';
            r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase76BeforeUpdate';
        }
    }
}
