trigger ScanCase66BeforeInsert on ScanCase66__c (before insert) {
    if (!ScanCase66Guard.ran) {
        ScanCase66Guard.ran = true;
        for (ScanCase66__c r : Trigger.new) {
            r.Last__c = 'ScanCase66BeforeInsert';
            r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase66BeforeInsert';
        }
    }
}
