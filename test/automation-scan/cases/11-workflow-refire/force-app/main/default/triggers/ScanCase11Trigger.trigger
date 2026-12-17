// Case 11: counts each update; the workflow field update reruns this trigger, so one update counts twice.
trigger ScanCase11Trigger on ScanCase11__c (before update) {
    for (ScanCase11__c r : Trigger.new) {
        r.Count__c = (r.Count__c == null ? 0 : r.Count__c) + 1;
    }
}
