public with sharing class ScanCase41Job implements Queueable {
    private final Set<Id> ids;
    public ScanCase41Job(Set<Id> ids) {
        this.ids = ids;
    }
    public void execute(QueueableContext ctx) {
        List<ScanCase41__c> rows = [SELECT Id FROM ScanCase41__c WHERE Id IN :ids];
        for (ScanCase41__c r : rows) {
            r.Last__c = 'ScanCase41Job';
        }
        update rows;
    }
}
