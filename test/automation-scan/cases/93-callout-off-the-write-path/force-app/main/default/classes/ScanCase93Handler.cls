public with sharing class ScanCase93Handler {
    public static Integer ping() {
        HttpRequest req = new HttpRequest();
        req.setEndpoint('callout:ScanCase93_Service/ping');
        req.setMethod('GET');
        return new Http().send(req).getStatusCode();
    }
    public static void stamp(Set<Id> ids) {
        List<ScanCase93__c> rows = [SELECT Id, Trace__c FROM ScanCase93__c WHERE Id IN :ids];
        for (ScanCase93__c r : rows) {
            r.Last__c = 'ScanCase93Handler';
            r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase93Handler';
        }
        update rows;
    }
}
