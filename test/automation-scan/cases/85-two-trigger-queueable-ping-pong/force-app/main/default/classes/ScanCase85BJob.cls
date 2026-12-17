public with sharing class ScanCase85BJob implements Queueable {
    private final Set<Id> ids;
    public ScanCase85BJob(Set<Id> ids) {
        this.ids = ids;
    }
    public void execute(QueueableContext ctx) {
        List<ScanCase85__c> rows = [SELECT Id, Trace__c FROM ScanCase85__c WHERE Id IN :ids];
        for (ScanCase85__c r : rows) {
            r.Last__c = 'ScanCase85BJob';
            r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase85BJob';
        }
        update rows;
    }
}
