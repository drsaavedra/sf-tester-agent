trigger ScanCase68BeforeUpdate on ScanCase68__c (before update) {
    for (ScanCase68__c r : Trigger.new) {
        if (r.Status__c != Trigger.oldMap.get(r.Id).Status__c) {
            r.Count__c = (r.Count__c == null ? 0 : r.Count__c) + 1;
            r.Last__c = 'ScanCase68BeforeUpdate';
            r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase68BeforeUpdate';
        }
    }
}
