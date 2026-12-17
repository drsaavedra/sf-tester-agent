trigger ScanCase71After on ScanCase71__c (after insert, after update) {
    ScanCase71Handler.run(Trigger.new);
}
