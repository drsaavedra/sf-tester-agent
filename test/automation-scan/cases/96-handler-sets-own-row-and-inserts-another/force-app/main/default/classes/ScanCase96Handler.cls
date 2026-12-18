public with sharing class ScanCase96Handler {
    public static void run(List<ScanCase96__c> records) {
        List<ScanCase96__c> copies = new List<ScanCase96__c>();
        for (ScanCase96__c r : records) {
            r.Last__c = 'ScanCase96Handler';
            r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase96Handler';
            ScanCase96__c copy = new ScanCase96__c();
            copy.Last__c = 'ScanCase96Handler';
            copy.Trace__c = '|ScanCase96Handler';
            copies.add(copy);
        }
        insert copies;
    }
}
