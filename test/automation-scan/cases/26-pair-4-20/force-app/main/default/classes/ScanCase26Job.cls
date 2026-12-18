public with sharing class ScanCase26Job implements Queueable {
    private final Set<Id> ids;
    public ScanCase26Job(Set<Id> ids) {
        this.ids = ids;
    }
    public void execute(QueueableContext ctx) {
        List<ScanCase26__c> rows = [SELECT Id FROM ScanCase26__c WHERE Id IN :ids];
        for (ScanCase26__c r : rows) {
            r.Last__c = 'ScanCase26Job';
        }
        update rows;
    }
}
