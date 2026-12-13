public with sharing class ScanCase05AfterHandler {
    public static void afterInsert(Set<Id> ids) {
        List<ScanCase05__c> rows = [SELECT Id FROM ScanCase05__c WHERE Id IN :ids];
        for (ScanCase05__c r : rows) {
            r.Status__c = 'handler';
        }
        update rows;
    }
}
