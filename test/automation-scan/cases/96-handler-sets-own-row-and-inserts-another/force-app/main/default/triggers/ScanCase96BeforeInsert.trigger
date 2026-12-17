trigger ScanCase96BeforeInsert on ScanCase96__c (before insert) {
    for (ScanCase96__c r : Trigger.new) {
        r.Last__c = 'ScanCase96BeforeInsert';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase96BeforeInsert';
    }
}
