trigger ScanCase55AfterDelete on ScanCase55__c (after delete) {
    List<ScanCase55P__c> rows = new List<ScanCase55P__c>();
    for (ScanCase55__c r : Trigger.old) {
        rows.add(new ScanCase55P__c(Id = r.Parent__c, Last__c = 'ScanCase55AfterDelete'));
    }
    update rows;
}
