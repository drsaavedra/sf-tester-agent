trigger ScanCase22Before on ScanCase22__c (before insert) {
    for (ScanCase22__c r : Trigger.new) {
        r.Last__c = 'ScanCase22Before';
    }
}
