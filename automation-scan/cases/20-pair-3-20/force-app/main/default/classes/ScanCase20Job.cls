public with sharing class ScanCase20Job implements Queueable {
    private final Set<Id> ids;
    public ScanCase20Job(Set<Id> ids) {
        this.ids = ids;
    }
    public void execute(QueueableContext ctx) {
        List<ScanCase20__c> rows = [SELECT Id FROM ScanCase20__c WHERE Id IN :ids];
        for (ScanCase20__c r : rows) {
            r.Last__c = 'ScanCase20Job';
        }
        update rows;
    }
}
