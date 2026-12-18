trigger ScanCase74BeforeInsert on ScanCase74__c (before insert) {
    for (ScanCase74__c r : Trigger.new) {
        r.Code__c = 'ScanCase74BeforeInsert';
        r.Last__c = 'ScanCase74BeforeInsert';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase74BeforeInsert';
    }
}
