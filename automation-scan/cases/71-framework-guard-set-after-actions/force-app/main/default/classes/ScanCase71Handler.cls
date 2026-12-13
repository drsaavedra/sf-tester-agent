public with sharing class ScanCase71Handler {
    public static Set<Id> processed = new Set<Id>();
    public static void run(List<ScanCase71__c> records) {
        List<ScanCase71__c> rows = new List<ScanCase71__c>();
        for (ScanCase71__c r : records) {
            if (!processed.contains(r.Id)) {
                rows.add(new ScanCase71__c(Id = r.Id, Last__c = 'ScanCase71Handler', Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase71Handler'));
            }
        }
        update rows;
        for (ScanCase71__c r : records) {
            processed.add(r.Id);
        }
    }
}
