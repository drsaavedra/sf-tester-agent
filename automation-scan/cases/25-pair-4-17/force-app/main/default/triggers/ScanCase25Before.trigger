trigger ScanCase25Before on ScanCase25__c (before insert) {
    for (ScanCase25__c r : Trigger.new) {
        r.Last__c = 'ScanCase25Before';
    }
}
