trigger ScanCase21Before on ScanCase21__c (before insert) {
    for (ScanCase21__c r : Trigger.new) {
        r.Last__c = 'ScanCase21Before';
    }
}
