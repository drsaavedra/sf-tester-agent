trigger ScanCase90AfterInline on ScanCase90__c (after insert) {
    for (ScanCase90__c r : Trigger.new) {
        update new ScanCase90__c(Id = r.Id, Last__c = 'ScanCase90AfterInline', Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase90AfterInline');
        update new ScanCase90__c(Id = r.Id, Status__c = 'Done');
    }
}
