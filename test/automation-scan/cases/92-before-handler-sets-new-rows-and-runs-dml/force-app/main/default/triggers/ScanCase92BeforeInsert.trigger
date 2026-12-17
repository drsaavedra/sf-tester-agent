trigger ScanCase92BeforeInsert on ScanCase92__c (before insert) {
    ScanCase92Handler.run(Trigger.new);
}
