trigger ScanCase23Before on ScanCase23__c (before insert) {
    for (ScanCase23__c r : Trigger.new) {
        r.Last__c = 'ScanCase23Before';
    }
}
