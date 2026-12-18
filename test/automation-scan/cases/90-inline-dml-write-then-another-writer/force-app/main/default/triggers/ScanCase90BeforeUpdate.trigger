trigger ScanCase90BeforeUpdate on ScanCase90__c (before update) {
    if (!ScanCase90Guard.ran) {
        ScanCase90Guard.ran = true;
        for (ScanCase90__c r : Trigger.new) {
            r.Last__c = 'ScanCase90BeforeUpdate';
            r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase90BeforeUpdate';
        }
    }
}
