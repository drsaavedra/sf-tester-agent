// Case 04: A's update writes B; B's after-save flow writes A back, so the save never ends.
trigger ScanCase04ATrigger on ScanCase04A__c (after update) {
    List<ScanCase04B__c> bs = new List<ScanCase04B__c>();
    for (ScanCase04A__c a : Trigger.new) {
        if (a.B__c != null) {
            bs.add(new ScanCase04B__c(Id = a.B__c, Counter__c = a.Counter__c));
        }
    }
    update bs;
}
