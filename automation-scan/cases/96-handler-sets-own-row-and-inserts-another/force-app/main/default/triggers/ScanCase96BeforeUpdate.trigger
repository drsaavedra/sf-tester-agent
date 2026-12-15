trigger ScanCase96BeforeUpdate on ScanCase96__c (before update) {
    ScanCase96Handler.run(Trigger.new);
}
