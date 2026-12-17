trigger ScanCase84Publish on ScanCase84__c (after insert, after update) {
    List<ScanCase84E__e> events = new List<ScanCase84E__e>();
    for (ScanCase84__c r : Trigger.new) {
        events.add(new ScanCase84E__e(Record_Id__c = r.Id));
    }
    EventBus.publish(events);
}
