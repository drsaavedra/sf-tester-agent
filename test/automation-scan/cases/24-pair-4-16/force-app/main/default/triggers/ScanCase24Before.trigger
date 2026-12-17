trigger ScanCase24Before on ScanCase24__c (before insert) {
    for (ScanCase24__c r : Trigger.new) {
        r.Last__c = 'ScanCase24Before';
    }
}
