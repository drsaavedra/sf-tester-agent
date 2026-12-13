public with sharing class ScanCase05Handler {
    public static void beforeInsert(List<ScanCase05__c> records) {
        for (ScanCase05__c r : records) {
            r.Status__c = 'trigger';
        }
    }
}
