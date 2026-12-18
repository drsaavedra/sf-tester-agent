trigger ScanCase95BeforeInsert on ScanCase95__c (before insert) {
    for (ScanCase95__c r : Trigger.new) {
        r.Last__c = 'ScanCase95BeforeInsert';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase95BeforeInsert';
    }
}
