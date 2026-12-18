public with sharing class ScanCase09Job implements Queueable {
    private final Set<Id> ids;
    public ScanCase09Job(Set<Id> ids) {
        this.ids = ids;
    }
    public void execute(QueueableContext ctx) {
        List<ScanCase09__c> rows = [SELECT Id FROM ScanCase09__c WHERE Id IN :ids];
        for (ScanCase09__c r : rows) {
            r.Status__c = 'job';
        }
        update rows;
    }
}
