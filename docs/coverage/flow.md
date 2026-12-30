# Flow: what sf-tester can test

- Break run sha: 87463b99d83930d28df8dfecc4809be3e3a27c6e; the rows left open after it: 0344da3 and the commits before it on the same branch
- Break run date: 2026-11-14; the rows left open after it: 2026-12-30
- Break run users: admin (all rows); Probe Breaker (115 of the 506 deployed rows); Probe Platform (50 of the 200 in fixture rows); on 2026-12-30 the admin, and Probe Breaker for a few rows

46 driven, 3 seen, of 94 components.

Generated from `test/fixture-components/manifest.md`. A box is ticked only when a break run has driven the component with sf-tester's tools; `seen` means it was only seen on the page. `Tool` names the tools that worked or read the component, not those that only opened its page.

## flow screen components

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [Flow: Action Button](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_action_button.htm&type=5) | [x] | sf_click | deployed |  |
| [Flow: Address](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_address.htm&type=5) | [x] | sf_click, sf_fill | deployed |  |
| [Flow: Checkbox](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_checkbox.htm&type=5) | [x] | sf_click | deployed |  |
| [Flow: Checkbox Group](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_checkboxgroup.htm&type=5) | [x] | sf_click | deployed |  |
| [Flow: Choice Lookup](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_choice_lookup.htm&type=5) | [x] | sf_fill, sf_click | deployed |  |
| [Flow: Currency](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_currency.htm&type=5) | [x] | sf_fill, sf_press, sf_click | deployed |  |
| [Flow: Data Table](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_data_table.htm&type=5) | [x] | sf_click | deployed |  |
| [Flow: Date](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_date.htm&type=5) | [x] | sf_click, sf_fill | deployed |  |
| [Flow: Date/Time](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_datetime.htm&type=5) | [x] | sf_click, sf_fill | deployed |  |
| [Flow: Dependent Picklists](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_dependentpicklists.htm&type=5) | [x] | sf_fill | deployed |  |
| [Flow: Display Image](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_display_image.htm&type=5) | [ ] | none | deployed | Display Image is a static picture with no link |
| [Flow: Display Text](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_display_text.htm&type=5) | [x] | sf_wait | in fixture |  |
| [Flow: Email](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_email.htm&type=5) | [x] | sf_fill, sf_press, sf_click | deployed |  |
| [Flow: Enhanced Message](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_enhancedmessage.htm&type=5) | [ ] | none | limitation | needs a Messaging session and a messaging component, which the orgs do not have |
| [Flow: File Preview](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_file_preview.htm&type=5) | [ ] | none | deployed | Limitation: Chrome's own PDF viewer draws the file inside an embed, which no page tool can read or press; sf_screenshot is the only way to check that the file shows, and the flow screen around it (label, Finish) works with the tools |
| [Flow: File Upload](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_fileupload.htm&type=5) | [x] | sf_upload_file, sf_modal | deployed |  |
| [Flow: File Upload (enhanced)](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_fileuploadenhanced.htm&type=5) | [x] | sf_upload_file | deployed |  |
| [Flow: Lookup](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_lookup.htm&type=5) | [x] | sf_click, sf_fill | deployed |  |
| [Flow: Message](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_message.htm&type=5) | [x] | sf_wait | deployed |  |
| [Flow: Multi-Select Picklist](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_msp.htm&type=5) | [x] | sf_click, sf_wait, sf_fill | deployed |  |
| [Flow: Name](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_name.htm&type=5) | [x] | sf_fill | deployed |  |
| [Flow: Number](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_number.htm&type=5) | [x] | sf_click, sf_fill, sf_assert_field | in fixture |  |
| [Flow: Order Management Product Selector](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_ordermanagementproductselector.htm&type=5) | [ ] | none | limitation | unsure: Order Management product selector likely needs Salesforce Order Management; We can't find an extension called "flowruntime:orderManagementProductSelector" (Order Management is not in the org) |
| [Flow: Password](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_password.htm&type=5) | [x] | sf_fill, sf_measure | deployed |  |
| [Flow: Phone](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_phone.htm&type=5) | [x] | sf_fill | deployed |  |
| [Flow: Picklist](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_picklist.htm&type=5) | [x] | sf_click, sf_wait, sf_fill | deployed |  |
| [Flow: Radio Buttons](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_radio.htm&type=5) | [x] | sf_click | in fixture |  |
| [Flow: Radio Button Group](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_radio_button_group.htm&type=5) | [x] | sf_click | deployed |  |
| [Flow: Repeater](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_repeater.htm&type=5) | [x] | sf_click, sf_fill | deployed |  |
| [Flow: Section](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_section.htm&type=5) | [x] | sf_click, sf_fill | deployed |  |
| [Flow: Slack Channel Selector](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_slackchannelselector.htm&type=5) | [ ] | none | limitation | unsure: Slack components likely need Slack integration; We can't find an extension called "slack:channelSelector" (no Slack components in the org) |
| [Flow: Slack Workspace Selector](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_slackworkspaceselector.htm&type=5) | [ ] | none | limitation | unsure: Slack components likely need Slack integration; We can't find an extension called "slack:workspaceSelector" (no Slack components in the org) |
| [Flow: Slider](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_slider.htm&type=5) | [x] | sf_fill | deployed |  |
| [Flow: Text](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_text.htm&type=5) | [x] | sf_click, sf_fill, sf_modal | in fixture |  |
| [Flow: Long Text Area](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_textarea.htm&type=5) | [x] | sf_fill | deployed |  |
| [Flow: Time](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_time.htm&type=5) | [x] | sf_fill | deployed |  |
| [Flow: Toggle](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_toggle.htm&type=5) | [x] | sf_click | deployed |  |
| [Flow: URL](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_url.htm&type=5) | [x] | sf_fill | deployed |  |
| [Flow: Visual Picker](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp_visual_picker.htm&type=5) | [x] | sf_click | deployed |  |
| [Flow: Kanban Board (Beta)](https://help.salesforce.com/s/articleView?id=platform.automate_flow_ref_elements_screencmp_kanban_board.htm&type=5) | [ ] | none | deployed | it gets its records (kanbanSourceCollection) and only spins: it waits for columnSourceField, a FieldReference the Metadata API refuses, so its columns must be picked by hand in Flow Builder; read-only at run time (Help) |

## flow navigation

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [Flow footer: Next, Previous, Finish](https://help.salesforce.com/s/articleView?id=platform.automate_flow_build_screen_flows_configuring_screens.htm&type=5) | [x] | sf_click, sf_lwc_read | in fixture |  |
| [Screen flow in a quick action modal](https://help.salesforce.com/s/articleView?id=platform.flow_distribute_internal_action.htm&type=5) | [x] | sf_launch_action, sf_click, sf_modal | in fixture |  |
| [Screen flow on a Lightning page (Flow component)](https://help.salesforce.com/s/articleView?id=platform.flow_distribute_screen_flow_options.htm&type=5) | [x] | sf_fill, sf_click, sf_wait, sf_assert_field | in fixture |  |
| [Screen flow in the utility bar](https://help.salesforce.com/s/articleView?id=platform.flow_distribute_internal_utilitybar.htm&type=5) | [x] | sf_click, sf_modal, sf_wait | deployed |  |
| [Screen flow finish behavior (restart or retURL)](https://help.salesforce.com/s/articleView?id=platform.flow_concepts_finish.htm&type=5) | [x] | sf_click, sf_wait | in fixture |  |

## from the audit

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [Flow footer: Pause (needs the org setting "Let users pause flows")](https://help.salesforce.com/s/articleView?id=platform.automate_flow_build_screen_flows_configuring_screens.htm&type=5) | [x] | sf_click, sf_fill | deployed |  |

## flow: record-triggered flow error

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [Custom Error from a record-triggered flow: error in a window on the record page](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_custom_error.htm&type=5) | [x] | sf_edit_record, sf_set_fields, sf_save, sf_edit_inline | deployed |  |
| [Custom Error from a record-triggered flow: inline error on a field](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_custom_error.htm&type=5) | [x] | sf_set_fields, sf_save, sf_edit_inline | deployed |  |

## flow: launch point

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [Screen flow from a custom button, custom link or direct URL (the /flow/ runtime page)](https://help.salesforce.com/s/articleView?id=platform.flow_distribute_screen_flow_options.htm&type=5) | [x] | sf_actions, sf_launch_action, sf_fill, sf_click, sf_wait | deployed |  |
| [Screen flow from a custom list button (runs on the selected list rows)](https://help.salesforce.com/s/articleView?id=platform.flow_distribute_screen_flow_options.htm&type=5) | [x] | sf_click, sf_wait | deployed |  |
| [Screen flow in a web tab](https://help.salesforce.com/s/articleView?id=platform.flow_distribute_screen_flow_options.htm&type=5) | [x] | sf_wait, sf_fill, sf_click | deployed |  |
| [Screen flow in a Visualforce page (Classic runtime)](https://help.salesforce.com/s/articleView?id=platform.flow_distribute_screen_flow_options.htm&type=5) | [x] | sf_fill, sf_click | deployed |  |

## flow: screen component

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| Call Script | [x] | sf_wait, sf_click | deployed |  |
| Advanced CSV Import | [ ] | none | limitation | needs an industries data import product; unverified: read from the name |
| Appointment Scheduling | [ ] | none | limitation | needs Salesforce Scheduler; unverified: read from the name |
| Healthcare Census Members Mgmt Wrapper | [ ] | none | limitation | needs Health Cloud; unverified: read from the name |
| LWC Service Resource Availability | [ ] | none | limitation | needs Salesforce Scheduler; unverified: read from the name |
| Ramp Schedule Trial Configuration | [ ] | none | limitation | needs Revenue Cloud; unverified: read from the name |
| runtime_industries_csv_dataimport:impBeg | [ ] | none | limitation | needs an industries data import product; unverified: read from the name |
| Select Service Appointment Type | [ ] | none | limitation | needs Salesforce Scheduler; unverified: read from the name |
| Slack Channel Selector (Deprecated) | [ ] | none | limitation | needs Slack; deprecated; unverified: read from the name |
| [Review Extracted Data](https://help.salesforce.com/s/articleView?id=platform.automate_flow_ref_screencmp_review_extracted_data.htm&type=5) | [ ] | none | limitation | needs the MuleSoft for Flow: IDP add-on (Salesforce Help) |
| [Add Service Appointment Attendees](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_add_service_appointment_attendees.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Appointment Booking Invitation Details](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_appt_booking_invitation_details.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Configure Rates](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_configure_rates.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Filter Service Appointment Reassignments](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_filter_service_appt_invitee_reassignments.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Modify or Cancel Service Appointment](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_modify_or_cancel_service_appointment.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Multi-Select Waitlist](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_multi_select_waitlist.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Payment Link](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_payment_link.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Payments Page](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_payments_page.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Preview Payment Configuration](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_preview_payment_configuration.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Reassign Service Appointments](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_rasgn_service_appts.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Review Inbound or Outbound Service Appointment](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_review_in_out_srvc_appt.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Review Service Appointment](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_review_srvc_appt.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Review URL for Appointment Booking](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_review_url_for_appt_booking.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Select Actionable List Member Status](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_select_actionable_list_mbr_status.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Select Appointment Invitee](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_select_appt_invitee.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Select Appointment Type](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_select_appt_type.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Select Payment Parameters](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_select_payment_parameters.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Select Service Appointment Time](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_select_srvc_appt_time.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Select Service Resource](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_select_srvc_resource.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Select Service Resource and Service Appointment Time](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_select_srvc_resource_and_time.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Select Service Resources](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_select_srvc_resources.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Select Service Territory](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_select_srvc_territory.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Select Work Type Groups](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_select_worktype_groups.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Send Appointment Invitation URL Email](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_send_appointment_invt_url_email.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Service Appointment Summary](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_service_appointment_summary.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Service Appointment Confirmation](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_srvc_appointment_confirmation.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |
| [Service Resource Availability](https://help.salesforce.com/s/articleView?id=platform.ls_flowscreencmp_srvc_resource_availability.htm&type=5) | [ ] | none | limitation | in Enterprise and Unlimited Editions only (Salesforce Help); the fixture org is a Developer edition |

## flow: outside Lightning Experience

| Component | Can be tested | Tool | In the fixture | Note |
|---|---|---|---|---|
| [Screen flow on an Experience Builder site (authenticated)](https://help.salesforce.com/s/articleView?id=platform.flow_distribute_screen_flow_options.htm&type=5) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [Screen flow on an Experience Builder site (unauthenticated)](https://help.salesforce.com/s/articleView?id=platform.flow_distribute_screen_flow_options.htm&type=5) | [ ] | none | limitation | Experience Cloud, out of scope for this fixture |
| [Screen flow in an external Aura component or Visualforce page (Lightning Out)](https://help.salesforce.com/s/articleView?id=platform.flow_distribute_screen_flow_options.htm&type=5) | [ ] | none | limitation | outside Lightning Experience |
| [Screen flow run from Slack](https://help.salesforce.com/s/articleView?id=platform.flow_build_run_screen_flow_from_slack.htm&type=5) | [ ] | none | limitation | outside Lightning Experience, needs Slack; page title read from the Help table of contents, body not read |
| Screen flow in the Salesforce mobile app or Field Service mobile | [ ] | none | limitation | desktop scope; unverified: the distribution page does not name mobile |
