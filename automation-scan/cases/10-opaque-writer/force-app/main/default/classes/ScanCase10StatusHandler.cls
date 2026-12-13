public with sharing class ScanCase10StatusHandler implements ScanCase10Step {
    public void run(List<SObject> rows) {
        for (SObject r : rows) {
            r.put('Status__c', 'handler');
        }
    }
}
