public with sharing class ScanCase44Job implements Queueable {
    private final Set<Id> ids;
    public ScanCase44Job(Set<Id> ids) {
        this.ids = ids;
    }
    public void execute(QueueableContext ctx) {
        List<ScanCase44__c> rows = [SELECT Id FROM ScanCase44__c WHERE Id IN :ids];
        for (ScanCase44__c r : rows) {
            r.Last__c = 'ScanCase44Job';
        }
        update rows;
    }
}
