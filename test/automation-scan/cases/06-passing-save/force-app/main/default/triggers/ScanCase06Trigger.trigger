// Case 06: the save passes; the after-save flow's entry criteria keep it off this record.
trigger ScanCase06Trigger on ScanCase06__c (before insert) {
    for (ScanCase06__c r : Trigger.new) {
        r.Status__c = 'trigger';
    }
}
