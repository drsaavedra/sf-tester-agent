public with sharing class ScanCase47Job implements Queueable {
    private final Set<Id> ids;
    public ScanCase47Job(Set<Id> ids) {
        this.ids = ids;
    }
    public void execute(QueueableContext ctx) {
        List<ScanCase47__c> rows = [SELECT Id FROM ScanCase47__c WHERE Id IN :ids];
        for (ScanCase47__c r : rows) {
            r.Last__c = 'ScanCase47Job';
        }
        update rows;
    }
}
