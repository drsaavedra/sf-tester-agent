trigger ScanCase51BeforeA on ScanCase51__c (before insert) {
    for (ScanCase51__c r : Trigger.new) {
        r.Last__c = 'ScanCase51BeforeA';
    }
}
