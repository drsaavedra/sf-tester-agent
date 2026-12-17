public with sharing class ScanCase95Job implements Queueable {
    private final Set<Id> ids;
    public ScanCase95Job(Set<Id> ids) {
        this.ids = ids;
    }
    public void execute(QueueableContext ctx) {
        stampLater(ids);
    }
    @future
    public static void stampLater(Set<Id> ids) {
        List<ScanCase95__c> rows = [SELECT Id, Trace__c FROM ScanCase95__c WHERE Id IN :ids];
        for (ScanCase95__c r : rows) {
            r.Last__c = 'ScanCase95Job';
            r.Trace__c = (r.Trace__c == null ? '' : r.Trace__c) + '|ScanCase95Job';
        }
        update rows;
    }
}
