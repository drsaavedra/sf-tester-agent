public with sharing class ScanCase87Sync {
    @future(callout=true)
    public static void push(Set<Id> ids) {
        for (Id i : ids) {
            HttpRequest req = new HttpRequest();
            req.setMethod('PATCH');
            req.setEndpoint('callout:ScanCase87_Self/services/data/v66.0/sobjects/ScanCase87__c/' + i);
            req.setHeader('Content-Type', 'application/json');
            req.setBody('{"Last__c":"ScanCase87Sync"}');
            new Http().send(req);
        }
    }
}
