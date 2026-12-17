public with sharing class ScanCase92Handler {
    public static void run(List<ScanCase92__c> records) {
        for (ScanCase92__c r : records) {
            r.Last__c = 'ScanCase92Handler';
            r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase92Handler';
        }
        Set<Id> parentIds = new Set<Id>();
        for (ScanCase92__c r : records) {
            parentIds.add(r.Parent__c);
        }
        List<ScanCase92P__c> parents = [SELECT Id FROM ScanCase92P__c WHERE Id IN :parentIds];
        update parents;
    }
}
