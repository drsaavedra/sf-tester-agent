// Case 01: the before trigger sets Status__c; the after-save flow then overwrites it.
trigger ScanCase01Trigger on ScanCase01__c (before insert) {
    for (ScanCase01__c r : Trigger.new) {
        r.Status__c = 'trigger';
    }
}
