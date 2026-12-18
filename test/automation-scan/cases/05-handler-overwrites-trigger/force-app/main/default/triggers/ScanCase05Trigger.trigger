// Case 05: case 01's bug with no flow; the after handler overwrites the before handler's value.
trigger ScanCase05Trigger on ScanCase05__c (before insert, after insert) {
    if (Trigger.isBefore) {
        ScanCase05Handler.beforeInsert(Trigger.new);
    } else {
        ScanCase05AfterHandler.afterInsert(Trigger.newMap.keySet());
    }
}
