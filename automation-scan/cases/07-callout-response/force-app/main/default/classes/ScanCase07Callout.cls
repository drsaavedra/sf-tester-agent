public with sharing class ScanCase07Callout {
    @future(callout=true)
    public static void fetchScores(Set<Id> ids) {
        HttpRequest req = new HttpRequest();
        req.setEndpoint('callout:ScanCase07_Service/score');
        req.setMethod('GET');
        HttpResponse res = new Http().send(req);
        Decimal score = Decimal.valueOf(res.getBody());
        List<ScanCase07__c> rows = new List<ScanCase07__c>();
        for (Id i : ids) {
            rows.add(new ScanCase07__c(Id = i, Score__c = score));
        }
        update rows;
    }
}
