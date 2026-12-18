trigger ScanCase72BeforeInsert on ScanCase72__c (before insert) {
    ScanCase72Counter.runs++;
    if (ScanCase72Counter.runs <= 5) {
        for (ScanCase72__c r : Trigger.new) {
            r.Last__c = 'ScanCase72BeforeInsert';
            r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase72BeforeInsert';
        }
    }
}
