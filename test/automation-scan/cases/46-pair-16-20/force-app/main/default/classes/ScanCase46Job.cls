public with sharing class ScanCase46Job implements Queueable {
    private final Set<Id> ids;
    public ScanCase46Job(Set<Id> ids) {
        this.ids = ids;
    }
    public void execute(QueueableContext ctx) {
        List<ScanCase46__c> rows = [SELECT Id FROM ScanCase46__c WHERE Id IN :ids];
        for (ScanCase46__c r : rows) {
            r.Last__c = 'ScanCase46Job';
        }
        update rows;
    }
}
