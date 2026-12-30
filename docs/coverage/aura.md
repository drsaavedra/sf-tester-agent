# Aura: what sf-tester can test

- Break run sha: 87463b99d83930d28df8dfecc4809be3e3a27c6e; the rows left open after it: 0344da3 and the commits before it on the same branch
- Break run date: 2026-11-14; the rows left open after it: 2026-12-30
- Break run users: admin (all rows); Probe Breaker (115 of the 506 deployed rows); Probe Platform (50 of the 200 in fixture rows); on 2026-12-30 the admin, and Probe Breaker for a few rows

155 driven, 11 seen, of 273 components.

Generated from `test/fixture-components/manifest.md`. A box is ticked only when a break run has driven the component with sf-tester's tools; `seen` means it was only seen on the page. `Tool` names the tools that worked or read the component, not those that only opened its page.

## aura: lightning components

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning:accordionSection](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-accordion-section) | [x] | sf_click | deployed |  |
| [lightning:accordion](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-accordion) | [x] | sf_wait | deployed |  |
| [lightning:alert](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-alert) | [x] | sf_click, sf_modal | deployed |  |
| [lightning:avatar](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-avatar) | [x] | sf_measure | deployed |  |
| [lightning:badge](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-badge) | [x] | sf_on_top | deployed |  |
| [lightning:breadcrumb](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-breadcrumb) | [x] | sf_click | deployed |  |
| [lightning:breadcrumbs](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-breadcrumbs) | [x] | sf_click | deployed |  |
| [lightning:buttonGroup](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-button-group) | [x] | sf_click, sf_wait | deployed |  |
| [lightning:buttonIconStateful](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-button-icon-stateful) | [x] | sf_click | deployed |  |
| [lightning:buttonIcon](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-button-icon) | [x] | sf_click, sf_wait | deployed |  |
| [lightning:buttonMenu](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-button-menu) | [x] | sf_click, sf_wait, sf_measure, sf_press, sf_on_top | deployed |  |
| [lightning:buttonStateful](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-button-stateful) | [x] | sf_click | deployed |  |
| [lightning:button](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-button) | [x] | sf_hover | deployed |  |
| [lightning:card](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-card) | [ ] | none | deployed | lightning:card is a box with a title and a footer; the button in its actions slot is lightning:button |
| [lightning:carouselImage](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-carousel-image) | [x] | sf_click | deployed |  |
| [lightning:carousel](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-carousel) | [x] | sf_click, sf_on_top | deployed |  |
| [lightning:checkboxGroup](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-checkbox-group) | [x] | sf_click | deployed |  |
| [lightning:clickToDial](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-click-to-dial) | [ ] | none | deployed | 2026-12-30, Limitation: lightning:clickToDial draws the number with a 'Click to dial disabled' icon and takes no press, because the org has no softphone (0 call centers) that enables click-to-dial; the enabled state cannot be made on this scratch org. |
| [lightning:combobox](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-combobox) | [x] | sf_click, sf_wait | deployed |  |
| [lightning:confirm](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-confirm) | [x] | sf_click, sf_modal | deployed |  |
| [lightning:container](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-container) | [x] | sf_click | deployed |  |
| [lightning:conversationToolkitAPI](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-conversation-toolkit-api) | [ ] | none | not UI | conversation API component, renders nothing |
| [lightning:datatable](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-datatable) | [x] | sf_click, sf_wait | deployed |  |
| [lightning:dualListbox](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-dual-listbox) | [x] | sf_click | deployed |  |
| [lightning:dynamicIcon](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-dynamic-icon) | [x] | sf_measure | deployed |  |
| [lightning:empApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-emp-api) | [ ] | none | not UI | data-only component (streaming API), renders nothing |
| [lightning:fileCard](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-file-card) | [x] | sf_click, sf_modal | deployed |  |
| [lightning:fileUpload](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-file-upload) | [x] | sf_upload_file, sf_wait | deployed |  |
| [lightning:flexipageRegionInfo](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-flexipage-region-info) | [ ] | none | not UI | gives the region width to its parent, renders nothing |
| [lightning:flow](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-flow) | [x] | sf_click, sf_wait | deployed |  |
| [lightning:formattedAddress](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-formatted-address) | [x] | sf_hover | deployed |  |
| [lightning:formattedDateTime](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-formatted-date-time) | [x] | sf_wait | deployed |  |
| [lightning:formattedEmail](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-formatted-email) | [x] | sf_hover | deployed |  |
| [lightning:formattedLocation](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-formatted-location) | [x] | sf_measure | deployed |  |
| [lightning:formattedName](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-formatted-name) | [x] | sf_wait | deployed |  |
| [lightning:formattedNumber](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-formatted-number) | [x] | sf_measure | deployed |  |
| [lightning:formattedPhone](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-formatted-phone) | [x] | sf_on_top | deployed |  |
| [lightning:formattedRichText](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-formatted-rich-text) | [x] | sf_wait, sf_hover | deployed |  |
| [lightning:formattedText](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-formatted-text) | [x] | sf_wait | deployed |  |
| [lightning:formattedTime](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-formatted-time) | [x] | sf_wait | deployed |  |
| [lightning:formattedUrl](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-formatted-url) | [x] | sf_click, sf_go | deployed |  |
| [lightning:helptext](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-helptext) | [x] | sf_hover, sf_wait | deployed |  |
| [lightning:icon](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-icon) | [x] | sf_wait | deployed |  |
| [lightning:inputAddress](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-input-address) | [x] | sf_fill | deployed |  |
| [lightning:inputField](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-input-field) | [x] | sf_fill, sf_click, sf_assert_field | deployed |  |
| [lightning:inputLocation](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-input-location) | [x] | sf_fill, sf_press | deployed |  |
| [lightning:inputName](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-input-name) | [x] | sf_fill | deployed |  |
| [lightning:inputRichText](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-input-rich-text) | [x] | sf_fill, sf_press, sf_click, sf_measure | deployed |  |
| [lightning:input](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-input) | [x] | sf_fill, sf_press, sf_click | deployed |  |
| [lightning:insertImageButton](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-insert-image-button) | [x] | sf_upload_file, sf_measure | deployed |  |
| [lightning:layoutItem](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-layout-item) | [ ] | none | deployed | The Aura layout and its items only place boxes side by side |
| [lightning:layout](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-layout) | [ ] | none | deployed | The Aura layout and its items only place boxes side by side |
| [lightning:listView](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-list-view) | [x] | sf_hover, sf_click, sf_fill, sf_press, sf_measure | deployed |  |
| [lightning:map](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-map) | [x] | sf_click | deployed |  |
| [lightning:menuDivider](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-menu-divider) | [ ] | none | deployed | The divider is a line between two menu items |
| [lightning:menuItem](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-menu-item) | [x] | sf_click, sf_wait | deployed |  |
| [lightning:menuSubheader](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-menu-subheader) | [ ] | none | deployed | The subheader is a fixed heading in the menu that no click can choose |
| [lightning:messageChannel](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-message-channel) | [ ] | none | not UI | data-only component (Lightning Message Service), renders nothing |
| [lightning:navigationItemAPI](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-navigation-item-api) | [ ] | none | not UI | API component, renders nothing |
| [lightning:navigation](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-navigation) | [x] | sf_click | deployed |  |
| [lightning:notificationsLibrary](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-notifications-library) | [x] | sf_click, sf_toasts, sf_modal | deployed |  |
| [lightning:omniToolkitAPI](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-omni-toolkit-api) | [ ] | none | not UI | Omni-Channel API component, renders nothing |
| [lightning:outputField](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-output-field) | [x] | sf_fill, sf_click | deployed |  |
| [lightning:overlayLibrary](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-overlay-library) | [x] | sf_click, sf_modal | deployed |  |
| [lightning:pageReferenceUtils](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-page-reference-utils) | [ ] | none | not UI | utility component, renders nothing |
| [lightning:path](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-path) | [x] | sf_click, sf_assert_field, sf_toasts | deployed |  |
| [lightning:picklistPath](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-picklist-path) | [x] | sf_click, sf_wait | deployed |  |
| [lightning:pillContainer](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-pill-container) | [x] | sf_click, sf_wait | deployed |  |
| [lightning:pill](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-pill) | [x] | sf_click, sf_wait | deployed |  |
| [lightning:progressBar](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-progress-bar) | [x] | sf_click | deployed |  |
| [lightning:progressIndicator](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-progress-indicator) | [x] | sf_click | deployed |  |
| [lightning:progressRing](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-progress-ring) | [x] | sf_watch, sf_click, sf_wait | deployed |  |
| [lightning:progressStep](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-progress-step) | [x] | sf_click, sf_wait | deployed |  |
| [lightning:prompt](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-prompt) | [x] | sf_click, sf_modal, sf_fill | deployed |  |
| [lightning:quickActionAPI](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-quick-action-api) | [ ] | none | not UI | API component, renders nothing |
| [lightning:quipCard](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-quip-card) | [x] | sf_wait | deployed |  |
| [lightning:radioGroup](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-radio-group) | [x] | sf_click, sf_wait | deployed |  |
| [lightning:recordEditForm](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-record-edit-form) | [x] | sf_fill, sf_click, sf_assert_field | deployed |  |
| [lightning:recordForm](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-record-form) | [x] | sf_click, sf_fill | deployed |  |
| [lightning:recordViewForm](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-record-view-form) | [x] | sf_fill, sf_click, sf_wait | deployed |  |
| [lightning:relativeDateTime](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-relative-date-time) | [x] | sf_wait, sf_on_top | deployed |  |
| [lightning:select](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-select) | [x] | sf_click, sf_wait, sf_fill | deployed |  |
| [lightning:slider](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-slider) | [x] | sf_fill, sf_wait | deployed |  |
| [lightning:spinner](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-spinner) | [x] | sf_wait | deployed |  |
| [lightning:tab](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-tab) | [x] | sf_click | deployed |  |
| [lightning:tabset](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-tabset) | [x] | sf_click | deployed |  |
| [lightning:textarea](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-textarea) | [x] | sf_fill | deployed |  |
| [lightning:tile](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-tile) | [x] | sf_click, sf_wait, sf_measure | deployed |  |
| [lightning:treeGrid](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-tree-grid) | [x] | sf_click | deployed |  |
| [lightning:tree](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-tree) | [x] | sf_click | deployed |  |
| [lightning:unsavedChanges](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-unsaved-changes) | [x] | sf_click, sf_modal | deployed |  |
| [lightning:utilityBarAPI](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-utility-bar-api) | [ ] | none | not UI | API component, renders nothing; the utility bar is rows A2-027 to A2-044 |
| [lightning:verticalNavigationItemBadge](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-vertical-navigation-item-badge) | [x] | sf_click | deployed |  |
| [lightning:verticalNavigationItemIcon](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-vertical-navigation-item-icon) | [x] | sf_click, sf_wait | deployed |  |
| [lightning:verticalNavigationItem](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-vertical-navigation-item) | [x] | sf_click, sf_wait | deployed |  |
| [lightning:verticalNavigationOverflow](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-vertical-navigation-overflow) | [x] | sf_click | deployed |  |
| [lightning:verticalNavigationSection](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-vertical-navigation-section) | [ ] | none | deployed | The section is a fixed heading over the navigation items; it does not fold |
| [lightning:verticalNavigation](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-vertical-navigation) | [x] | sf_click, sf_press, sf_wait, sf_measure | deployed |  |
| [lightning:workspaceAPI](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-workspace-api) | [ ] | none | not UI | API component, renders nothing; the console tabs it drives are rows A2-017 to A2-025 |

## aura: lightning events

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning:conversationAgentSend](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-conversation-agent-send) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:conversationChatEnded](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-conversation-chat-ended) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:conversationCustomEvent](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-conversation-custom-event) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:conversationNewMessage](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-conversation-new-message) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:omniChannelConnectionError](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-omni-channel-connection-error) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:omniChannelLoginSuccess](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-omni-channel-login-success) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:omniChannelLogout](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-omni-channel-logout) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:omniChannelStatusChanged](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-omni-channel-status-changed) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:omniChannelWorkAccepted](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-omni-channel-work-accepted) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:omniChannelWorkAssigned](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-omni-channel-work-assigned) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:omniChannelWorkClosed](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-omni-channel-work-closed) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:omniChannelWorkDeclined](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-omni-channel-work-declined) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:omniChannelWorkFlagUpdated](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-omni-channel-work-flag-updated) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:omniChannelWorkloadChanged](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-omni-channel-workload-changed) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:openFiles](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-open-files) | [x] | sf_click, sf_modal | deployed |  |
| [lightning:sendChatterExtensionPayload](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-send-chatter-extension-payload) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [lightning:tabClosed](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-tab-closed) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:tabCreated](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-tab-created) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:tabFocused](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-tab-focused) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:tabRefreshed](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-tab-refreshed) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:tabReplaced](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-tab-replaced) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |
| [lightning:tabUpdated](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-tab-updated) | [ ] | none | not UI | event: Omni-Channel, conversation or workspace tab notice, renders nothing |

## aura: lightning interfaces

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning:actionOverride](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-action-override) | [x] | sf_click, sf_fill | deployed |  |
| [lightning:appHomeTemplate](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-app-home-template) | [x] | sf_open_tab, sf_wait, sf_page_errors | deployed |  |
| [lightning:availableForChatterExtensionComposer](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-available-for-chatter-extension-composer) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture: Rich Publisher Apps show only in Experience Builder site feeds ("This interface is available in Experience Builder sites"); a probe composer, renderer and ChatterExtension (with a ContentAsset icon) passed validate 0AfQL00000tyFHR0A2 |
| [lightning:availableForChatterExtensionRenderer](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-available-for-chatter-extension-renderer) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture: Rich Publisher Apps show only in Experience Builder site feeds ("This interface is available in Experience Builder sites"); a probe composer, renderer and ChatterExtension (with a ContentAsset icon) passed validate 0AfQL00000tyFHR0A2 |
| [lightning:availableForFlowActions](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-available-for-flow-actions) | [x] | sf_launch_action, sf_click, sf_wait, sf_modal | deployed |  |
| [lightning:availableForFlowScreens](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-available-for-flow-screens) | [x] | sf_launch_action, sf_fill | deployed |  |
| [lightning:availableForForecastingPage](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-available-for-forecasting-page) | [ ] | none | limitation | needs Salesforce Forecasting, see A1-062 |
| [lightning:backgroundUtilityItem](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-background-utility-item) | [ ] | none | deployed | A background utility item renders nothing: no button, no panel, no text (sfUiCBackground.cmp is empty) |
| [lightning:forecastingTemplate](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-forecasting-template) | [ ] | none | limitation | needs Salesforce Forecasting, see A1-062 |
| [lightning:hasPageReference](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-has-page-reference) | [ ] | none | not UI | interface: gives the component data, changes nothing a user sees |
| [lightning:homeTemplate](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-home-template) | [x] | sf_page_snapshot | deployed |  |
| [lightning:isUrlAddressable](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-is-url-addressable) | [x] | sf_click | deployed |  |
| [lightning:recordHomeTemplate](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-record-home-template) | [x] | sf_open_record, sf_wait | deployed |  |
| [lightning:utilityItem](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-utility-item) | [x] | sf_click, sf_modal, sf_wait | deployed |  |

## aura: ui components (deprecated)

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [ui:actionMenuItem](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-action-menu-item) | [x] | sf_click, sf_wait | deployed |  |
| [ui:button](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-button) | [x] | sf_click, sf_wait | deployed |  |
| [ui:checkboxMenuItem](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-checkbox-menu-item) | [x] | sf_click, sf_measure | deployed |  |
| [ui:inputCheckbox](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-checkbox) | [x] | sf_click | deployed |  |
| [ui:inputCurrency](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-currency) | [x] | sf_fill | deployed |  |
| [ui:inputDateTime](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-date-time) | [x] | sf_fill, sf_press | deployed |  |
| [ui:inputDate](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-date) | [x] | sf_fill | deployed |  |
| [ui:inputDefaultError](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-default-error) | [x] | sf_wait | deployed |  |
| [ui:inputEmail](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-email) | [x] | sf_fill | deployed |  |
| [ui:inputNumber](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-number) | [x] | sf_fill | deployed |  |
| [ui:inputPhone](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-phone) | [x] | sf_fill | deployed |  |
| [ui:inputRadio](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-radio) | [x] | sf_click | deployed |  |
| [ui:inputRichText](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-rich-text) | [ ] | none | deployed | no user can type in this editor. Its body stays read-only, each toolbar button is disabled, and a key press changes nothing |
| [ui:inputSecret](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-secret) | [x] | sf_fill | deployed |  |
| [ui:inputSelectOption](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-select-option) | [x] | sf_fill, sf_measure | deployed |  |
| [ui:inputSelect](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-select) | [x] | sf_fill, sf_measure | deployed |  |
| [ui:inputTextArea](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-text-area) | [x] | sf_fill | deployed |  |
| [ui:inputText](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-text) | [x] | sf_fill | deployed |  |
| [ui:inputURL](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-input-url) | [x] | sf_fill | deployed |  |
| [ui:menuItemSeparator](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-menu-item-separator) | [x] | sf_click, sf_measure | deployed |  |
| [ui:menuItem](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-menu-item) | [x] | sf_click, sf_wait, sf_measure | deployed |  |
| [ui:menuList](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-menu-list) | [x] | sf_click, sf_measure | deployed |  |
| [ui:menuTriggerLink](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-menu-trigger-link) | [x] | sf_click, sf_measure | deployed |  |
| [ui:menuTrigger](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-menu-trigger) | [x] | sf_click | deployed |  |
| [ui:menu](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-menu) | [x] | sf_click, sf_wait | deployed |  |
| [ui:message](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-message) | [x] | sf_measure, sf_click | deployed |  |
| [ui:outputCheckbox](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-output-checkbox) | [x] | sf_on_top | deployed |  |
| [ui:outputCurrency](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-output-currency) | [x] | sf_wait | deployed |  |
| [ui:outputDateTime](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-output-date-time) | [x] | sf_wait | deployed |  |
| [ui:outputDate](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-output-date) | [x] | sf_measure | deployed |  |
| [ui:outputEmail](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-output-email) | [x] | sf_hover | deployed |  |
| [ui:outputNumber](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-output-number) | [x] | sf_measure | deployed |  |
| [ui:outputPhone](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-output-phone) | [x] | sf_wait | deployed |  |
| [ui:outputRichText](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-output-rich-text) | [x] | sf_wait | deployed |  |
| [ui:outputTextArea](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-output-text-area) | [x] | sf_wait | deployed |  |
| [ui:outputText](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-output-text) | [x] | sf_wait | deployed |  |
| [ui:outputURL](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-output-url) | [x] | sf_hover | deployed |  |
| [ui:radioMenuItem](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-radio-menu-item) | [x] | sf_click, sf_measure | deployed |  |
| [ui:scrollerWrapper](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-scroller-wrapper) | [x] | sf_measure, sf_on_top | deployed |  |
| [ui:spinner](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-spinner) | [x] | sf_measure | deployed |  |

## aura: ui events (deprecated namespace)

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [ui:clearErrors](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-clear-errors) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [ui:collapse](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-collapse) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [ui:expand](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-expand) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [ui:menuFocusChange](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-menu-focus-change) | [ ] | none | not UI | event: framework or app event, renders nothing; deprecated |
| [ui:menuSelect](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-menu-select) | [ ] | none | not UI | event: framework or app event, renders nothing; deprecated |
| [ui:menuTriggerPress](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-menu-trigger-press) | [ ] | none | not UI | event: framework or app event, renders nothing; deprecated |
| [ui:validationError](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ui-validation-error) | [ ] | none | not UI | event: framework or app event, renders nothing; deprecated |

## aura: force components

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [force:canvasApp](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-canvas-app) | [ ] | none | limitation | needs a Canvas app (a connected app with Canvas), see A4-010 |
| [force:inputField](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-input-field) | [x] | sf_wait, sf_fill, sf_press | deployed |  |
| [force:outputField](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-output-field) | [x] | sf_wait, sf_fill, sf_press | deployed |  |
| [force:recordData](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-record-data) | [ ] | none | not UI | data-only component, renders nothing |
| [force:recordEdit](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-record-edit) | [x] | sf_wait, sf_fill, sf_click | deployed |  |
| [force:recordView](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-record-view) | [x] | sf_wait, sf_measure | deployed |  |

## aura: force events

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [force:closeQuickAction](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-close-quick-action) | [x] | sf_launch_action, sf_click, sf_wait, sf_modal | deployed |  |
| [force:createRecord](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-create-record) | [x] | sf_wait, sf_click, sf_modal, sf_fill | deployed |  |
| [force:editRecord](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-edit-record) | [x] | sf_wait, sf_click, sf_modal, sf_fill | deployed |  |
| [force:navigateHome](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-navigate-home) | [x] | sf_click, sf_wait | deployed |  |
| [force:navigateToComponent](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-navigate-to-component) | [x] | sf_click, sf_wait | deployed |  |
| [force:navigateToList](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-navigate-to-list) | [x] | sf_click, sf_wait, sf_measure | deployed |  |
| [force:navigateToObjectHome](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-navigate-to-object-home) | [x] | sf_click, sf_wait, sf_measure | deployed |  |
| [force:navigateToRelatedList](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-navigate-to-related-list) | [x] | sf_click, sf_measure | deployed |  |
| [force:navigateToSObject](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-navigate-to-sobject) | [x] | sf_click, sf_wait | deployed |  |
| [force:navigateToURL](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-navigate-to-url) | [x] | sf_click, sf_wait | deployed |  |
| [force:recordSaveSuccess](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-record-save-success) | [ ] | none | not UI | event: a notice after a save, changes nothing a user sees |
| [force:recordSave](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-record-save) | [x] | sf_wait, sf_fill, sf_click | deployed |  |
| [force:refreshView](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-refresh-view) | [x] | sf_wait, sf_click | deployed |  |
| [force:showToast](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-show-toast) | [x] | sf_wait, sf_click, sf_toasts | deployed |  |

## aura: force interfaces

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [force:appHostable](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-app-hostable) | [x] | sf_open_tab | deployed |  |
| [force:hasRecordId](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-has-record-id) | [ ] | none | not UI | interface: gives the component data, changes nothing a user sees |
| [force:hasSObjectName](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-has-sobject-name) | [ ] | none | not UI | interface: gives the component data, changes nothing a user sees |
| [force:lightningQuickActionWithoutHeader](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-lightning-quick-action-without-header) | [x] | sf_launch_action | deployed |  |
| [force:lightningQuickAction](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/force-lightning-quick-action) | [x] | sf_launch_action, sf_click, sf_wait | deployed |  |

## aura: forceChatter components

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [forceChatter:feed](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceChatter-feed) | [x] | sf_wait, sf_fill | deployed |  |
| [forceChatter:fullFeed](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceChatter-full-feed) | [x] | sf_wait, sf_click, sf_press | deployed |  |
| [forceChatter:publisher](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceChatter-publisher) | [x] | sf_click, sf_fill | deployed |  |

## aura: forceChatter events

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [forceChatter:customOpenFile](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceChatter-custom-open-file) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [forceChatter:postCreated](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceChatter-post-created) | [ ] | none | not UI | event: framework or app event, renders nothing |

## aura: wave components

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [wave:sdk](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/wave-sdk) | [ ] | none | not UI | CRM Analytics API component, renders nothing |
| [wave:waveDashboard](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/wave-wave-dashboard) | [ ] | none | limitation | needs CRM Analytics: the org has none, GET /wave/dashboards answers FUNCTIONALITY_NOT_ENABLED "This feature is not currently enabled for this user type or org: [Wave]", so there is no dashboard to show; validate 0AfQL00000tyFHR0A2 accepted the markup in a probe |

## aura: wave events

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [wave:assetLoaded](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/wave-asset-loaded) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [wave:discoverResponse](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/wave-discover-response) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [wave:discover](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/wave-discover) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [wave:pageChange](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/wave-page-change) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [wave:selectionChanged](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/wave-selection-changed) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [wave:update](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/wave-update) | [ ] | none | not UI | event: framework or app event, renders nothing |

## aura: ltng components

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [ltng:require](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ltng-require) | [ ] | none | not UI | loads scripts and styles, renders nothing |

## aura: ltng events

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [ltng:afterScriptsLoaded](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ltng-after-scripts-loaded) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [ltng:beforeLoadingResources](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ltng-before-loading-resources) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [ltng:selectSObject](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ltng-select-sobject) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [ltng:sendMessage](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ltng-send-message) | [ ] | none | not UI | event: framework or app event, renders nothing |

## aura: ltng interfaces

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [ltng:allowGuestAccess](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/ltng-allow-guest-access) | [ ] | none | not UI | interface: gives the component data, changes nothing a user sees |

## aura: flexipage interfaces

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [flexipage:availableForAllPageTypes](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/flexipage-available-for-all-page-types) | [ ] | none | deployed | This is an interface that lets App Builder place the component on a page; it renders nothing of its own |
| [flexipage:availableForRecordHome](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/flexipage-available-for-record-home) | [ ] | none | deployed | This is an interface that lets App Builder place the component on a page; it renders nothing of its own |

## aura: clients interfaces

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [clients:availableForMailAppAppPage](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/clients-available-for-mail-app-app-page) | [ ] | none | limitation | needs the Outlook or Gmail integration, see A1-065 |
| [clients:hasEventContext](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/clients-has-event-context) | [ ] | none | not UI | interface: gives the component data, changes nothing a user sees |
| [clients:hasItemContext](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/clients-has-item-context) | [ ] | none | not UI | interface: gives the component data, changes nothing a user sees |

## aura: aura framework markup

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [aura:component](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-component) | [ ] | none | not UI | framework markup: renders its children or plain text, no component of its own |
| [aura:expression](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-expression) | [ ] | none | not UI | framework markup: renders its children or plain text, no component of its own |
| [aura:html](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-html) | [ ] | none | not UI | framework markup: renders its children or plain text, no component of its own |
| [aura:if](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-if) | [ ] | none | not UI | framework markup: renders its children or plain text, no component of its own |
| [aura:iteration](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-iteration) | [ ] | none | not UI | framework markup: renders its children or plain text, no component of its own |
| [aura:renderIf](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-render-if) | [ ] | none | not UI | framework markup: renders its children or plain text, no component of its own; deprecated |
| [aura:template](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-template) | [ ] | none | not UI | framework markup: renders its children or plain text, no component of its own |
| [aura:text](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-text) | [ ] | none | not UI | framework markup: renders its children or plain text, no component of its own |
| [aura:unescapedHtml](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-unescaped-html) | [ ] | none | not UI | framework markup: renders its children or plain text, no component of its own |

## aura: aura framework events

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [aura:applicationEvent](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-application-event) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [aura:componentEvent](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-component-event) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [aura:doneRendering](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-done-rendering) | [ ] | none | not UI | event: framework or app event, renders nothing; deprecated |
| [aura:doneWaiting](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-done-waiting) | [ ] | none | not UI | event: framework or app event, renders nothing; deprecated |
| [aura:locationChange](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-location-change) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [aura:methodCall](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-method-call) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [aura:noAccess](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-no-access) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [aura:systemError](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-system-error) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [aura:valueChange](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-value-change) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [aura:valueDestroy](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-value-destroy) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [aura:valueEvent](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-value-event) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [aura:valueInit](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-value-init) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [aura:valueRender](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-value-render) | [ ] | none | not UI | event: framework or app event, renders nothing |
| [aura:waiting](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/aura-waiting) | [ ] | none | not UI | event: framework or app event, renders nothing; deprecated |

## aura: forceCommunity (Experience Cloud)

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [forceCommunity:analyticsInteractionGtag](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceCommunity-analytics-interaction-gtag) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [forceCommunity:analyticsInteraction](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceCommunity-analytics-interaction) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [forceCommunity:appLauncher](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceCommunity-app-launcher) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture; beta |
| [forceCommunity:availableForAllPageTypes](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceCommunity-available-for-all-page-types) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [forceCommunity:layout](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceCommunity-layout) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [forceCommunity:navigationMenuBase](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceCommunity-navigation-menu-base) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [forceCommunity:notifications](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceCommunity-notifications) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture; beta |
| [forceCommunity:profileMenuInterface](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceCommunity-profile-menu-interface) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [forceCommunity:routeChange](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceCommunity-route-change) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [forceCommunity:routeLink](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceCommunity-route-link) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [forceCommunity:searchInterface](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceCommunity-search-interface) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [forceCommunity:themeLayout](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceCommunity-theme-layout) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [forceCommunity:waveDashboard](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/forceCommunity-wave-dashboard) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |

## aura: lightningcommunity (Experience Cloud)

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightningcommunity:allowInRelaxedCsp](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightningcommunity-allow-in-relaxed-csp) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [lightningcommunity:backButton](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightningcommunity-back-button) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture; beta |
| [lightningcommunity:deflectionSignal](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightningcommunity-deflection-signal) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |

## aura: hosted outside one.app

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| An Aura component in a Visualforce page with Lightning Out ($Lightning.use) | [x] | sf_wait, sf_click, sf_measure | deployed |  |
| A standalone Aura app (.app) opened by its URL | [x] | sf_click, sf_wait, sf_go | deployed |  |

## aura: lightningsnapin (Embedded Service)

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| lightningsnapin: namespace (embedded chat pre-chat and minimized components) | [ ] | none | limitation | Embedded Service, not Lightning Experience; unverified: no doc page found (2026-11-14), not in the reference index |
