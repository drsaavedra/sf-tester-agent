trigger ScanCase26Before on ScanCase26__c (before insert) {
    for (ScanCase26__c r : Trigger.new) {
        r.Last__c = 'ScanCase26Before';
    }
}
