trigger ScanCase51BeforeB on ScanCase51__c (before insert) {
    for (ScanCase51__c r : Trigger.new) {
        r.Last__c = 'ScanCase51BeforeB';
    }
}
