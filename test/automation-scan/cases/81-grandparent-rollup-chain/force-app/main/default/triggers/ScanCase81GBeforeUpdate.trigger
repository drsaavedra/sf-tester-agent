trigger ScanCase81GBeforeUpdate on ScanCase81G__c (before update) {
    for (ScanCase81G__c r : Trigger.new) {
        if (r.Total__c != Trigger.oldMap.get(r.Id).Total__c) {
            r.Last__c = 'ScanCase81GBeforeUpdate';
            r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase81GBeforeUpdate';
        }
    }
}
