// Case 10: the handler is chosen at run time from custom metadata, so a static scan cannot see it.
trigger ScanCase10Dispatcher on ScanCase10__c (before insert) {
    for (ScanCase10Route__mdt route : ScanCase10Route__mdt.getAll().values()) {
        ScanCase10Step step = (ScanCase10Step) Type.forName(route.Handler_Class__c).newInstance();
        step.run(Trigger.new);
    }
}
