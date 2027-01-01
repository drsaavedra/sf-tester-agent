# LWC: what sf-tester can test

- Break run sha: 87463b99d83930d28df8dfecc4809be3e3a27c6e; the rows left open after it: 0344da3 and the commits before it on the same branch
- Break run date: 2026-11-14; the rows left open after it: 2026-12-30
- Break run users: admin (all rows); Probe Breaker (115 of the 506 deployed rows); Probe Platform (50 of the 200 in fixture rows); on 2026-12-30 the admin, and Probe Breaker for a few rows

112 driven, 4 seen, of 176 components.

Generated from `test/fixture-components/manifest.md`. A box is ticked only when a break run has driven the component with sf-tester's tools; `seen` means it was only seen on the page. `Tool` names the tools that worked or read the component, not those that only opened its page.

## base: actions and menus

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning-button](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-button) | [x] | sf_click, sf_wait, sf_toasts, sf_measure, sf_press | in fixture |  |
| [lightning-button-group](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-button-group) | [x] | sf_click, sf_wait | deployed |  |
| [lightning-button-icon](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-button-icon) | [x] | sf_click | in fixture |  |
| [lightning-button-icon-stateful](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-button-icon-stateful) | [x] | sf_click, sf_measure | in fixture |  |
| [lightning-button-menu](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-button-menu) | [x] | sf_click, sf_measure | in fixture |  |
| [lightning-button-stateful](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-button-stateful) | [x] | sf_click, sf_measure | in fixture |  |
| [lightning-click-to-dial](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-click-to-dial) | [x] | sf_on_top | deployed |  |
| [lightning-flow](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-flow) | [x] | sf_wait, sf_click | in fixture |  |

## base: containers

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning-accordion](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-accordion) | [x] | sf_click, sf_measure | in fixture |  |
| [lightning-card](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-card) | [ ] | none | in fixture | lightning-card is a box with a title: it takes no action, and the buttons in it are other rows |
| [lightning-carousel](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-carousel) | [x] | sf_click, sf_measure | deployed |  |
| [lightning-quick-action-panel](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-quick-action-panel) | [x] | sf_launch_action, sf_wait, sf_click, sf_modal | in fixture |  |
| [lightning-layout](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-layout) | [ ] | none | deployed | lightning-layout only places its items side by side; a user can do nothing to it |
| [lightning-tabset](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-tabset) | [x] | sf_click, sf_measure | in fixture |  |
| [lightning-tile](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-tile) | [x] | sf_click, sf_wait | deployed |  |

## base: visuals

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning-avatar](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-avatar) | [x] | sf_measure | deployed |  |
| [lightning-badge](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-badge) | [x] | sf_measure | deployed |  |
| [lightning-dynamic-icon](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-dynamic-icon) | [x] | sf_measure | deployed |  |
| [lightning-helptext](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-helptext) | [x] | sf_hover, sf_wait | in fixture |  |
| [lightning-icon](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-icon) | [ ] | none | in fixture | lightning-icon is a static picture with an alternative text |
| [lightning-map](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-map) | [x] | sf_click, sf_wait | deployed |  |
| [lightning-pill](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-pill) | [x] | sf_click, sf_wait | deployed |  |
| [lightning-pill-container](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-pill-container) | [x] | sf_click, sf_measure | in fixture |  |

## base: input

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning-checkbox-group](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-checkbox-group) | [x] | sf_click, sf_measure | in fixture |  |
| [lightning-combobox](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-combobox) | [x] | sf_click, sf_measure, sf_press | in fixture |  |
| [lightning-dual-listbox](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-dual-listbox) | [x] | sf_click, sf_measure | in fixture |  |
| [lightning-file-upload](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-file-upload) | [x] | sf_upload_file | in fixture |  |
| [lightning-input type=text](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input) | [x] | sf_fill, sf_click | in fixture |  |
| [lightning-input type=checkbox](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input) | [x] | sf_click, sf_measure, sf_press | in fixture |  |
| [lightning-input type=checkbox-button](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input) | [x] | sf_click, sf_measure | in fixture |  |
| [lightning-input type=toggle](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input) | [x] | sf_click, sf_measure, sf_press | in fixture |  |
| [lightning-input type=date](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input) | [x] | sf_fill, sf_press, sf_measure | in fixture |  |
| [lightning-input type=datetime](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input) | [x] | sf_fill, sf_measure | in fixture |  |
| [lightning-input type=time](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input) | [x] | sf_fill, sf_press, sf_wait | in fixture |  |
| [lightning-input type=email](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input) | [x] | sf_fill, sf_measure | in fixture |  |
| [lightning-input type=file](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input) | [x] | sf_upload_file | deployed |  |
| [lightning-input type=password](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input) | [x] | sf_fill, sf_measure | in fixture |  |
| [lightning-input type=search](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input) | [x] | sf_fill, sf_press, sf_measure | in fixture |  |
| [lightning-input type=tel](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input) | [x] | sf_fill, sf_measure | in fixture |  |
| [lightning-input type=url](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input) | [x] | sf_fill, sf_press, sf_measure | in fixture |  |
| [lightning-input type=number](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input) | [x] | sf_fill, sf_measure | in fixture |  |
| [lightning-input-address](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input-address) | [x] | sf_fill, sf_press, sf_measure | in fixture |  |
| [lightning-input-location](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input-location) | [x] | sf_fill, sf_press, sf_measure | in fixture |  |
| [lightning-input-name](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input-name) | [x] | sf_fill, sf_press, sf_measure | in fixture |  |
| [lightning-input-rich-text](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-input-rich-text) | [x] | sf_fill, sf_measure | in fixture |  |
| [lightning-radio-group](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-radio-group) | [x] | sf_click, sf_measure | in fixture |  |
| [lightning-record-picker](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-record-picker) | [x] | sf_click, sf_fill, sf_wait | in fixture |  |
| [lightning-select](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-select) | [x] | sf_fill, sf_wait | deployed |  |
| [lightning-slider](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-slider) | [x] | sf_fill, sf_measure | in fixture |  |
| [lightning-textarea](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-textarea) | [x] | sf_fill, sf_measure | in fixture |  |

## base: forms

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning-record-edit-form with lightning-input-field](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-record-edit-form) | [x] | sf_fill, sf_click, sf_wait, sf_assert_field | in fixture |  |
| [lightning-record-view-form with lightning-output-field](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-record-view-form) | [x] | sf_measure | deployed |  |
| [lightning-record-form](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-record-form) | [x] | sf_click, sf_fill, sf_measure | deployed |  |

## base: navigation

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning-breadcrumbs](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-breadcrumbs) | [x] | sf_click, sf_measure | in fixture |  |
| [lightning-vertical-navigation](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-vertical-navigation) | [x] | sf_click, sf_measure | in fixture |  |

## base: output

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning-formatted-address](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-formatted-address) | [x] | sf_hover | deployed |  |
| [lightning-formatted-date-time](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-formatted-date-time) | [x] | sf_wait | deployed |  |
| [lightning-formatted-email](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-formatted-email) | [x] | sf_on_top | deployed |  |
| [lightning-formatted-location](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-formatted-location) | [x] | sf_wait | deployed |  |
| [lightning-formatted-name](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-formatted-name) | [x] | sf_wait | deployed |  |
| [lightning-formatted-number](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-formatted-number) | [x] | sf_measure | deployed |  |
| [lightning-formatted-phone](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-formatted-phone) | [x] | sf_hover | deployed |  |
| [lightning-formatted-rich-text](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-formatted-rich-text) | [x] | sf_wait | deployed |  |
| [lightning-formatted-text](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-formatted-text) | [x] | sf_wait | deployed |  |
| [lightning-formatted-time](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-formatted-time) | [x] | sf_wait | deployed |  |
| [lightning-formatted-url](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-formatted-url) | [x] | sf_on_top | deployed |  |
| [lightning-relative-date-time](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-relative-date-time) | [x] | sf_wait | deployed |  |

## base: progress

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning-progress-bar](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-progress-bar) | [x] | sf_click, sf_wait | deployed |  |
| [lightning-progress-indicator](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-progress-indicator) | [x] | sf_wait | deployed |  |
| [lightning-progress-ring](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-progress-ring) | [x] | sf_measure | deployed |  |
| [lightning-spinner](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-spinner) | [x] | sf_click, sf_wait | in fixture |  |

## base: tables and trees

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning-datatable: row selection, sort, row action menu, button column, inline edit (five interactions in five fixture tables)](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-datatable) | [x] | sf_click, sf_measure | in fixture |  |
| [lightning-tree](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-tree) | [x] | sf_click, sf_measure | in fixture |  |
| [lightning-tree-grid](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-tree-grid) | [x] | sf_click, sf_wait | in fixture |  |

## modules

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning/modal LightningModal](https://developer.salesforce.com/docs/platform/lwc/guide/use-dialog-modal.md) | [x] | sf_click, sf_wait, sf_modal | in fixture |  |
| [lightning/alert](https://developer.salesforce.com/docs/platform/lwc/guide/use-dialog-alert.md) | [x] | sf_click, sf_modal | deployed |  |
| [lightning/confirm](https://developer.salesforce.com/docs/platform/lwc/guide/use-dialog-confirm.md) | [x] | sf_click | deployed |  |
| [lightning/prompt](https://developer.salesforce.com/docs/platform/lwc/guide/use-dialog-prompt.md) | [x] | sf_click, sf_fill, sf_wait | deployed |  |
| [lightning/platformShowToastEvent](https://developer.salesforce.com/docs/platform/lwc/guide/use-toast.md) | [x] | sf_click, sf_toasts, sf_wait | in fixture |  |
| [lightning/toast with lightning/toastContainer](https://developer.salesforce.com/docs/platform/lwc/guide/use-toast.md) | [x] | sf_toasts, sf_click, sf_wait | deployed |  |
| [lightning/navigation (targets that open standard UI)](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-navigation) | [x] | sf_click, sf_wait, sf_modal | deployed |  |
| [lightning/flowSupport (custom flow screen component navigation)](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-flow-support) | [x] | sf_click, sf_wait | deployed |  |

## lwc: API or data module

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning/accApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-acc-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/analyticsWaveApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-analytics-wave-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/cmsDeliveryApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-cms-delivery-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/commerceCartApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-commerce-cart-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/commerceRegisterGuestBuyerApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-commerce-register-guest-buyer-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/commerceRepricingApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-commerce-repricing-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/conversationToolkitApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-conversation-toolkit-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/empApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-emp-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning-events](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-events) | [ ] | none | not UI | events page, no component |
| [lightning/industriesEducationPublicApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-industries-education-public-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning-interfaces](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-interfaces) | [ ] | none | not UI | interfaces page, no component |
| [lightning/logger](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-logger) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/mediaUtils](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-media-utils) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/messageService](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-message-service) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/omnistudioPubsub](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-omnistudio-pubsub) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/pageReferenceUtils](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-page-reference-utils) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/platformNavigationItemApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-platform-navigation-item-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/platformResourceLoader](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-platform-resource-loader) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/platformUtilityBarApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-platform-utility-bar-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/platformWorkspaceApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-platform-workspace-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning-service-cloud-voice-toolkit-api](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-service-cloud-voice-toolkit-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/serviceKnowledgeApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-service-knowledge-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/uiAppsApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-ui-apps-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/uiLayoutApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-ui-layout-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/uiLearningPlatformApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-ui-learning-platform-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/uiListApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-ui-list-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/uiListsApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-ui-lists-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/uiObjectInfoApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-ui-object-info-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/uiRecordApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-ui-record-api) | [ ] | none | not UI | API or data module, renders nothing |
| [lightning/uiRelatedListApi](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-ui-related-list-api) | [ ] | none | not UI | API or data module, renders nothing |

## lwc: child component

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning-accordion-section](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-accordion-section) | [x] | sf_click, sf_wait, sf_measure | in fixture |  |
| [lightning-breadcrumb](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-breadcrumb) | [x] | sf_click, sf_wait, sf_measure | in fixture |  |
| [lightning-carousel-image](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-carousel-image) | [x] | sf_click, sf_measure | deployed |  |
| [lightning-layout-item](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-layout-item) | [x] | sf_wait | deployed |  |
| [lightning-menu-item](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-menu-item) | [x] | sf_click, sf_wait, sf_measure | in fixture |  |
| [lightning-modal-body](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-modal-body) | [x] | sf_click, sf_wait, sf_modal | in fixture |  |
| [lightning-modal-footer](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-modal-footer) | [x] | sf_click, sf_modal | in fixture |  |
| [lightning-modal-header](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-modal-header) | [ ] | none | in fixture | lightning-modal-header shows a fixed title; the Close button belongs to the modal |
| [lightning-progress-step](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-progress-step) | [x] | sf_measure | deployed |  |
| [lightning-tab](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-tab) | [x] | sf_click, sf_wait, sf_measure | in fixture |  |
| [lightning-vertical-navigation-item](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-vertical-navigation-item) | [x] | sf_click, sf_wait, sf_measure | in fixture |  |

## lwc: base component

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning-barcode-scanner](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-barcode-scanner) | [ ] | none | limitation | reference page: Salesforce Mobile App only; the fixture is Lightning Experience desktop |
| [lightning-dynamic-list-container](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-dynamic-list-container) | [ ] | none | limitation | needs the Dynamic List setup (Developer Preview); on the page (render check on sfui-s4-fixtures, 2026-11-13 (SFUIC Gated, both users)): it renders empty; earlier: Developer Preview; validates on the org; the org has none of its setup, so expect an empty or error render |
| [lightning-dynamic-list-item](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-dynamic-list-item) | [ ] | none | limitation | needs the Dynamic List setup (Developer Preview); on the page (render check on sfui-s4-fixtures, 2026-11-13 (SFUIC Gated, both users)): it renders empty; earlier: Developer Preview; validates on the org; the org has none of its setup, so expect an empty or error render |
| [lightning-empty-state](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-empty-state) | [x] | sf_wait | deployed |  |
| [lightning-illustration](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-illustration) | [x] | sf_measure | deployed |  |
| [lightning-menu-divider](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-menu-divider) | [x] | sf_click, sf_measure | deployed |  |
| [lightning-menu-subheader](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-menu-subheader) | [x] | sf_click, sf_measure, sf_wait | deployed |  |
| [lightning-omnistudio-flexcard](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-omnistudio-flexcard) | [ ] | none | limitation | needs an OmniStudio licence and a FlexCard; on the page (render check on sfui-s4-fixtures, 2026-11-13 (SFUIC Gated, both users)): an inline NoAccessException text; earlier: Omnistudio licence; no Flexcard SfUiCCard exists; validates on the org; the org has none of its setup, so expect an empty or error render |
| [lightning-omnistudio-omniscript](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-omnistudio-omniscript) | [ ] | none | limitation | needs an OmniStudio licence and an OmniScript; on the page (render check on sfui-s4-fixtures, 2026-11-13 (SFUIC Gated, both users)): it renders empty; earlier: Omnistudio licence; no Omniscript exists; validates on the org; the org has none of its setup, so expect an empty or error render |
| [lightning-rich-text-toolbar-button-group](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-rich-text-toolbar-button-group) | [x] | sf_click, sf_wait | deployed |  |
| [lightning-rich-text-toolbar-button](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-rich-text-toolbar-button) | [x] | sf_fill, sf_click, sf_wait | deployed |  |
| [lightning-ui-embedding](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-ui-embedding) | [ ] | none | limitation | needs a UI embedding setup; on the page (render check on sfui-s4-fixtures, 2026-11-13 (SFUIC Gated, both users)): it renders empty; earlier: the reference page names no attributes; validates on the org; the org has none of its setup, so expect an empty or error render |
| [lightning-vertical-navigation-item-badge](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-vertical-navigation-item-badge) | [x] | sf_hover | deployed |  |
| [lightning-vertical-navigation-item-icon](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-vertical-navigation-item-icon) | [x] | sf_click, sf_wait | deployed |  |

## lwc: lightning-input type page

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning-input type=color](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-color) | [x] | sf_fill, sf_press, sf_wait | deployed |  |
| [lightning-input type=range](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-range) | [x] | sf_fill, sf_wait | deployed |  |

## lwc: module that opens UI

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning/distributedMarketing](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-distributed-marketing) | [ ] | none | limitation | needs Distributed Marketing setup; on the page (render check on sfui-s4-fixtures, 2026-11-13 (SFUIC Gated, both users)): an error text after the button click; earlier: button SFUIC Open Distributed Marketing; validates on the org; the org has none of its setup, so expect an empty or error render, shown in the result line |
| [lightning/fileDownload](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-file-download) | [ ] | none | limitation | reference page: for Experience Builder sites (LWR) only; Experience Cloud, out of scope for this fixture |
| [lightning/refresh](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-refresh) | [x] | sf_click, sf_wait | deployed |  |
| [lightning/userConsentCookie](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-user-consent-cookie) | [ ] | none | limitation | reference page: for Experience Builder sites only, and needs cookie consent on in Security and Privacy settings; Experience Cloud, out of scope for this fixture |
| lightning/actions: CloseActionScreenEvent (closes a quick action panel) | [x] | sf_launch_action, sf_click, sf_wait, sf_modal | deployed |  |

## lwc: target

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning__UrlAddressable: an LWC opened by its own URL](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [x] | sf_click, sf_wait | deployed |  |
| [Target lightningCommunity__Page](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [Target lightningCommunity__Default](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [Target lightningCommunity__Page_Layout](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [Target lightningCommunity__Theme_Layout](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [Target lightningSnapin__ChatHeader](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | Embedded Service chat and messaging, not Lightning Experience |
| [Target lightningSnapin__ChatMessage](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | Embedded Service chat and messaging, not Lightning Experience |
| [Target lightningSnapin__MessagingPreChat](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | Embedded Service chat and messaging, not Lightning Experience |
| [Target lightningSnapin__MessagingHeader](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | Embedded Service chat and messaging, not Lightning Experience |
| [Target lightningSnapin__Minimized](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | Embedded Service chat and messaging, not Lightning Experience |
| [Target lightningSnapin__PreChat](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | Embedded Service chat and messaging, not Lightning Experience |
| [Target lightning__AgentforceInput](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | needs Agentforce agent actions; "agent actions for accepting user input" |
| [Target lightning__AgentforceOutput](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | needs Agentforce agent actions; "for displaying output data" |
| [Target lightning__Inbox](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | Outlook and Gmail integration, outside Lightning Experience |
| [Target analytics__Dashboard](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | needs CRM Analytics |
| [Target lightning__ECSFSApp](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | needs Field Service |
| [Target lightning__ServiceDocument](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | needs Field Service |
| [Target lightning_VoiceExtension](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | needs Service Cloud Voice; spelled with one underscore on the page |
| [Target lightning__EnablementProgram](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | needs Enablement |
| [Target lightningStatic__Email](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | a builder, not a runtime page: Email Content Builder |
| [Target lightning__PropertyEditor](https://developer.salesforce.com/docs/platform/lwc/guide/reference-configuration-tags.html) | [ ] | none | limitation | a builder, not a runtime page: a custom property editor inside a builder |

## lwc: custom component rendering

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| Light DOM component (lwc:render-mode="light") | [x] | sf_wait | deployed |  |
| Slotted content from a parent component | [x] | sf_measure | deployed |  |
| Dynamic component (lwc:component lwc:is) | [x] | sf_click, sf_wait | deployed |  |
| Third-party library output: a canvas or SVG chart loaded with platformResourceLoader | [x] | sf_measure | deployed |  |
| Native HTML controls no base component wraps: dialog, details, contenteditable, HTML5 drag and drop, an iframe to a static resource | [x] | sf_click, sf_modal, sf_wait, sf_press | deployed |  |

## lwc: lightning-datatable interaction

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [lightning-datatable: infinite loading](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-datatable) | [x] | sf_hover, sf_wait | deployed |  |
| [lightning-datatable: header actions and wrap text](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-datatable) | [x] | sf_click, sf_measure, sf_wait | deployed |  |
| [lightning-datatable: column resize](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-datatable) | [x] | sf_drag | deployed |  |
| [lightning-datatable: single-row selection with a radio button (max-row-selection 1)](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-datatable) | [x] | sf_click, sf_wait, sf_measure | deployed |  |
| [lightning-datatable: a custom data type](https://developer.salesforce.com/docs/platform/lightning-component-reference/guide/lightning-datatable) | [x] | sf_measure | deployed |  |

## lwc: hosted outside Lightning Experience

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [Lightning Out 2.0: an LWC hosted in an external app](https://help.salesforce.com/s/articleView?id=platform.lightning_out_intro.htm&type=5) | [ ] | none | limitation | outside Lightning Experience; page title read from the Help table of contents, body not read |
