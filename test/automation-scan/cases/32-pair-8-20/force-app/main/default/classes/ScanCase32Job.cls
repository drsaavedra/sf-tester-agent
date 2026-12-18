public with sharing class ScanCase32Job implements Queueable {
    private final Set<Id> ids;
    public ScanCase32Job(Set<Id> ids) {
        this.ids = ids;
    }
    public void execute(QueueableContext ctx) {
        List<ScanCase32__c> rows = [SELECT Id FROM ScanCase32__c WHERE Id IN :ids];
        for (ScanCase32__c r : rows) {
            r.Last__c = 'ScanCase32Job';
        }
        update rows;
    }
}
