trigger ScanCase82PBeforeUpdate on ScanCase82P__c (before update) {
    for (ScanCase82P__c r : Trigger.new) {
        r.Last__c = 'ScanCase82PBeforeUpdate';
        r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase82PBeforeUpdate';
    }
}
