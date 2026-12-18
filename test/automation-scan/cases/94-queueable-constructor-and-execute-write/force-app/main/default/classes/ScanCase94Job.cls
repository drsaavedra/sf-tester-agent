public with sharing class ScanCase94Job implements Queueable {
    private final Set<Id> ids;
    public ScanCase94Job(Set<Id> ids) {
        this.ids = ids;
        List<ScanCase94__c> rows = [SELECT Id, Trace__c FROM ScanCase94__c WHERE Id IN :ids];
        for (ScanCase94__c r : rows) {
            r.Last__c = 'ScanCase94Job:constructor';
            r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase94Job:constructor';
        }
        update rows;
    }
    public void execute(QueueableContext ctx) {
        List<ScanCase94__c> rows = [SELECT Id, Trace__c FROM ScanCase94__c WHERE Id IN :ids];
        for (ScanCase94__c r : rows) {
            r.Last__c = 'ScanCase94Job:execute';
            r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase94Job:execute';
        }
        update rows;
    }
}
