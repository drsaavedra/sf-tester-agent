trigger ScanCase13Before on ScanCase13__c (before insert) {
    for (ScanCase13__c r : Trigger.new) {
        r.Last__c = 'ScanCase13Before';
    }
}
