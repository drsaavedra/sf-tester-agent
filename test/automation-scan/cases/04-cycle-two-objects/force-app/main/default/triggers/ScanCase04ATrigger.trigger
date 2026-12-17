// Case 04: A's update writes B; B's after-save flow writes A back, so the save never ends.
// Each pass appends its name to Trace__c, which B carries back to A in the same two updates.
trigger ScanCase04ATrigger on ScanCase04A__c (after update) {
    List<ScanCase04B__c> bs = new List<ScanCase04B__c>();
    for (ScanCase04A__c a : Trigger.new) {
        if (a.B__c != null) {
            bs.add(new ScanCase04B__c(Id = a.B__c, Counter__c = a.Counter__c,
                Trace__c = (a.Trace__c == null ? '' : a.Trace__c) + '|ScanCase04ATrigger'));
        }
    }
    update bs;
}
