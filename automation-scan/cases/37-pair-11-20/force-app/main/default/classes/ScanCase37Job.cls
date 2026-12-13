public with sharing class ScanCase37Job implements Queueable {
    private final Set<Id> ids;
    public ScanCase37Job(Set<Id> ids) {
        this.ids = ids;
    }
    public void execute(QueueableContext ctx) {
        List<ScanCase37__c> rows = [SELECT Id FROM ScanCase37__c WHERE Id IN :ids];
        for (ScanCase37__c r : rows) {
            r.Last__c = 'ScanCase37Job';
        }
        update rows;
    }
}
