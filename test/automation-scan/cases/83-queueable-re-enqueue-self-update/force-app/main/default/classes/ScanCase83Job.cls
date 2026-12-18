public with sharing class ScanCase83Job implements Queueable {
    private final Set<Id> ids;
    public ScanCase83Job(Set<Id> ids) {
        this.ids = ids;
    }
    public void execute(QueueableContext ctx) {
        List<ScanCase83__c> rows = [SELECT Id, Trace__c FROM ScanCase83__c WHERE Id IN :ids];
        for (ScanCase83__c r : rows) {
            r.Last__c = 'ScanCase83Job';
            r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase83Job';
        }
        update rows;
    }
}
