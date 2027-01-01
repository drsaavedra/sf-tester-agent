'use strict';

// setFields read-backs, editInline, lookup search lag, and covered or closed forms, no org.
// Split from form.test.js so no CI shard waits on one long file.

const test = require('node:test');
const assert = require('node:assert/strict');
const { act, form, api, nav } = require('..');
const { SfUiError } = require('../src/errors');
const { auraLookup, auraRow, switcherLookup } = require('./form-pages');

// No org: the org's own rewrite of an accepted value is the same value (measured on sfui-s4-flow): a number's grouping
// comma dropped, text trimmed at both ends, an email lowercased. Another value still differs.
test('stored compares a value in the form the org stores it, no org', () => {
  const ok = (kind, typed, value) => form.stored(kind, typed, { value });
  assert.equal(ok('Int', '1,000', 1000), true);
  assert.equal(ok('Currency', '1,500', 1500), true);
  assert.equal(ok('String', 'L10G acct2 ', 'L10G acct2'), true);
  assert.equal(ok('TextArea', '  lead and trail  ', 'lead and trail'), true);
  assert.equal(ok('Email', 'L10G.Mixed@Example.COM', 'l10g.mixed@example.com'), true);
  assert.equal(ok('Int', '1,001', 1000), false);
  assert.equal(ok('String', 'L10G acct2', 'L10G acct3'), false);
  assert.equal(ok('Email', 'a@example.com', 'b@example.com'), false);
});

// No org: a number typed past its field's scale is stored rounded (Probability 35.5 as 36) or truncated
// (NumberOfEmployees 2000.5 as 2000) on sfui-s4-flow, so either neighbour at that scale matches; nothing further away.
test('stored compares a number typed past its scale at that scale, no org', () => {
  const ok = (kind, typed, value, scale) => form.stored(kind, typed, { value }, undefined, scale);
  assert.equal(ok('Percent', '35.5', 36, 0), true);
  assert.equal(ok('Int', '2000.5', 2000, 0), true);
  assert.equal(ok('Percent', '35.5', 37, 0), false);
  assert.equal(ok('Int', '2000.5', 1999, 0), false);
  assert.equal(ok('Currency', '10.005', 10.005, 3), true);
  assert.equal(ok('Currency', '10.005', 10.01, 3), false);
  assert.equal(ok('Currency', '10.005', 10.01, 2), true);
  assert.equal(ok('Percent', '35', 36, 0), false);
});

// No org: the UI API names a combobox field's type ComboBox (Task.Subject on sfui-s4-flow); it compares as text.
test('stored compares a ComboBox field as text, no org', () => {
  assert.equal(form.stored('ComboBox', 'Call', { value: 'Call' }), true);
  assert.equal(form.stored('ComboBox', 'Call', { value: 'Email' }), false);
});

// No org: setMulti picks a multi-select's labels, so labels that differ from the API values compare by the display
// value, as a picklist does (no such field on sfui-s4-flow, so a stub).
test('stored compares a multi-select by its labels, no org', () => {
  assert.equal(form.stored('MultiPicklist', 'Gold Tier;Silver Tier', { value: 'Gold;Silver', displayValue: 'Gold Tier;Silver Tier' }), true);
  assert.equal(form.stored('MultiPicklist', 'Gold;Silver', { value: 'Gold;Silver', displayValue: 'Gold Tier;Silver Tier' }), true);
  assert.equal(form.stored('MultiPicklist', 'Gold Tier', { value: 'Gold;Silver', displayValue: 'Gold Tier;Silver Tier' }), false);
});

// No org: the value check's edges. A cleared field holds nothing (not 0, not a time), a CRLF text equals its LF form,
// and a field the read missed or a kind not compared is named in notChecked, never mismatched or passed.
test('the value check names what it cannot compare and compares a clear and a CRLF text, no org', () => {
  assert.equal(form.stored('Double', '', { value: null }), true);
  assert.equal(form.stored('Double', '', { value: 0 }), false);
  assert.deepEqual(['0,500', '500', '12.5%', '1k'].map((v) => form.stored('Double', v, { value: v === '12.5%' ? 12.5 : 500 })), [false, true, true, false]);
  assert.equal(form.stored('DateTime', '', { value: null }), true);
  assert.equal(form.stored('TextArea', 'a\r\nb', { value: 'a\nb' }), true);
  const held = { Phone: { value: '555', kind: 'Phone' }, Secret__c: { value: 'x', kind: 'EncryptedString' } };
  const out = form.valueCheck(held, { fields: {} }, { fields: { Secret__c: { value: 'x' } } });
  assert.deepEqual(out, { checked: [], mismatched: [], notChecked: [
    { apiName: 'Phone', why: 'the field was not read back' }, { apiName: 'Secret__c', why: 'a EncryptedString field is not compared' }] });
});

// No org: with no user id known for the form and none on the record, nothing names the writer: unconfirmed.
test('a left edit with no known user and no writer on the record is unconfirmed, no org', { timeout: 120_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const api = require('../src/api');
  const real = api.call;
  t.after(() => { api.call = real; });
  const stamps = ['2026-11-12T06:04:37.000+0000', '2026-11-12T06:04:54.000+0000'];
  api.call = async () => ({ fields: { SystemModstamp: { value: stamps.shift() }, LastModifiedById: { value: null } } });
  const page = await localPage(t);
  const id = '001000000000001AAA';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<div role="dialog"><button>Save</button></div>' }));
  await page.goto(`https://x.lightning.force.com/lightning/r/Account/${id}/view`);
  await page.evaluate(() => document.querySelector('button').addEventListener('click', () => { history.pushState({}, '', '/lightning/o/Account/home'); document.querySelector('[role=dialog]').remove(); }));
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [], objectApiName: 'Account' }, recordId: id };
  await assert.rejects(form.save(f), (e) => e.code === 'SAVE_UNCONFIRMED' && e.evidence.modstamp.runsAs === '');
});

// No org: setFields reads each box back after typing, so a value the form cut or rewrote is VALUE_NOT_SET.
test('setFields reads a typed value back and refuses one the form cut or rewrote, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent(`<main><label>Account Number<input maxlength="3"></label><label>Close Date<input oninput="this.value=this.value.replace('2026','2027')"></label>
    <label>Probability (%)<input role="spinbutton" value="10" oninput="if(this.value==='35')this.value='1035'"></label>
    <label>Discount (%)<input role="spinbutton" value="10%" onfocus="this.value=this.value.replace('%','')"></label>
    <label>Score<input role="spinbutton" value="1" oninput="(window.seen ||= []).push(this.value)"></label></main>`);
  const fields = [['AccountNumber', 'Account Number', 'String'], ['CloseDate', 'Close Date', 'Date'], ['Probability', 'Probability (%)', 'Percent'], ['Discount', 'Discount (%)', 'Percent'], ['Score', 'Score', 'Double']]
    .map(([apiName, label, dataType]) => ({ apiName, label, dataType, editable: true }));
  const f = { s: { page }, scope: page.locator('main'), model: { fields }, locale: { date: 'M/d/yyyy', time: 'h:mm a', timezone: 'UTC' } };
  await assert.rejects(form.setFields(f, { AccountNumber: 'ABCDEF' }), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.got === 'ABC' && e.evidence.apiName === 'AccountNumber');
  await assert.rejects(form.setFields(f, { CloseDate: '2026-01-05' }), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.want === '1/5/2026' && e.evidence.got === '1/5/2027');
  await assert.rejects(form.setFields(f, { Probability: '35' }), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.got === '1035');
  await form.setFields(f, { AccountNumber: 'ABC', Probability: 40 }); // control: values the boxes keep
  await form.setFields(f, { Discount: '35' }); // a box that drops its % on focus (as the org's do) gets 35, not 1035
  await form.setFields(f, { Score: '2' });
  assert.deepEqual(await page.evaluate(() => window.seen), ['2'], 'one input event, no empty one first');
  assert.deepEqual(f.set, { AccountNumber: { value: 'ABC', kind: 'String', rich: false, shown: 'ABC' }, Probability: { value: 40, kind: 'Percent', rich: false, shown: null }, Discount: { value: '35', kind: 'Percent', rich: false, shown: null }, Score: { value: '2', kind: 'Double', rich: false, shown: null } }); // no lightning-input host, no number
});

// No org: a locale whose date and time boxes rewrite on blur: each part is read back before its Tab, as typed.
test('setFields reads a datetime and a time back before the blur that formats them, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const blur = "onblur=\"this.value='formatted '+this.value\"";
  await page.setContent(`<main><div role="group" aria-label="Start"><label>Date<input ${blur}></label><label>Time<input role="combobox" ${blur}></label></div>
    <label>Alarm<input role="combobox" ${blur}></label></main>`);
  const fields = [['Start__c', 'Start', 'DateTime'], ['Alarm__c', 'Alarm', 'Time']].map(([apiName, label, dataType]) => ({ apiName, label, dataType, editable: true }));
  const f = { s: { page }, scope: page.locator('main'), model: { fields }, locale: { date: 'M/d/yyyy', time: 'h:mm a', timezone: 'UTC' } };
  await form.setFields(f, { Start__c: '2026-01-05T14:30:00Z', Alarm__c: '09:15' });
  assert.deepEqual(await page.locator('input').evaluateAll((es) => es.map((e) => e.value)), ['formatted 1/5/2026', 'formatted 2:30 PM', 'formatted 9:15 AM']); // control: the blurs ran
});

// No org: each typed branch's read-back goes red when the box ends on another value than the one asked for.
test('setFields refuses a picklist, lookup, multi-select, datetime or time the box did not keep, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const shift = "oninput=\"this.value=this.value.replace('2026','2027').replace('9:15','9:16')\"";
  await page.setContent(`<main>
    <button role="combobox" aria-label="Rating" onclick="document.getElementById('rl').hidden=false">Hot</button>
    <div id="rl" role="listbox" aria-label="Rating" hidden><div role="option" onclick="document.querySelector('[aria-label=Rating]').textContent='Cold'">Warm</div></div>
    <input role="combobox" aria-label="Parent" onclick="document.getElementById('pl').hidden=false">
    <div id="pl" role="listbox" aria-label="Parent" hidden><div role="group" aria-label="Search Results">
      <div role="option" onclick="document.querySelector('[aria-label=Parent]').value='Acme Corp'">Acme</div></div></div>
    <div role="group" aria-label="Tags"><div role="listbox" aria-label="Available"><div role="option">Beta</div></div>
      <div role="listbox" aria-label="Chosen"></div><button>Move selection to Chosen</button><button>Move selection to Available</button></div>
    <div role="group" aria-label="Start"><label>Date<input ${shift}></label><label>Time<input role="combobox" ${shift}></label></div>
    <label>Alarm<input role="combobox" ${shift}></label></main>`);
  const fields = [['Rating', 'Rating', 'Picklist'], ['Parent__c', 'Parent', 'Reference'], ['Tags__c', 'Tags', 'MultiPicklist'], ['Start__c', 'Start', 'DateTime'], ['Alarm__c', 'Alarm', 'Time']]
    .map(([apiName, label, dataType]) => ({ apiName, label, dataType, editable: true }));
  const f = { s: { page }, scope: page.locator('main'), model: { fields }, locale: { date: 'M/d/yyyy', time: 'h:mm a', timezone: 'UTC' } };
  const refused = (values, got) => assert.rejects(form.setFields(f, values), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.got === got && e.evidence.apiName === Object.keys(values)[0]);
  await refused({ Rating: 'Warm' }, 'Cold');
  await refused({ Parent__c: 'Acme' }, 'Acme Corp');
  await refused({ Tags__c: 'Beta' }, ''); // the move button did nothing
  await refused({ Start__c: '2026-01-05T14:30:00Z' }, '1/5/2027');
  await refused({ Start__c: '2025-01-05T09:15:00Z' }, '9:16 AM'); // the date part holds; the time part does not
  await refused({ Alarm__c: '09:15' }, '9:16 AM');
});

// No org: "Beta;Beta" moves Beta once; a second move would wait on an option that has left Available.
test('setFields on a multi-select given a value twice sets it once, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  page.setDefaultTimeout(2_000);
  await page.setContent(`<main><div role="group" aria-label="Tags">
    <div role="listbox" aria-label="Available"><div role="option" onclick="window.sel=this">Beta</div><div role="option" onclick="window.sel=this">Gamma</div></div>
    <div role="listbox" aria-label="Chosen"></div>
    <button onclick="document.querySelector('[aria-label=Chosen]').append(window.sel);document.body.dataset.moves=(+document.body.dataset.moves||0)+1">Move selection to Chosen</button>
    <button>Move selection to Available</button></div></main>`);
  const fields = [{ apiName: 'Tags__c', label: 'Tags', dataType: 'MultiPicklist', editable: true }];
  const f = { s: { page }, scope: page.locator('main'), model: { fields } };
  await form.setFields(f, { Tags__c: 'Beta;Beta' });
  assert.deepEqual(await page.getByRole('listbox', { name: 'Chosen' }).getByRole('option').allInnerTexts(), ['Beta']);
  assert.equal(await page.evaluate(() => document.body.dataset.moves), '1');
});

// No org: a Rich Text Area is a contenteditable textbox, so setFields reads it back as sf_fill does, not as an input.
test('setFields reads a rich text area back as its text, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent(`<main><div role="textbox" aria-label="Story" contenteditable="true"
    oninput="this.innerHTML=this.innerText.split('\\n').filter(Boolean).map((l)=>'<p>'+l+'</p>').join('')"></div>
    <div role="textbox" aria-label="Quiet" contenteditable="true" oninput="this.textContent=''"></div></main>`);
  const fields = [['Story__c', 'Story'], ['Quiet__c', 'Quiet']].map(([apiName, label]) => ({ apiName, label, dataType: 'TextArea', editable: true }));
  const f = { s: { page }, scope: page.locator('main'), model: { fields } };
  await form.setFields(f, { Story__c: 'two\nlines' });
  await assert.rejects(form.setFields(f, { Quiet__c: 'x' }), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.got === '' && e.evidence.apiName === 'Quiet__c');
});

// No org, a Dynamic Forms page (no detail panel): a component on the record page with a Save of its own does not clash with the inline edit's Save, which sits
// in records-form-footer (measured on sfui-s4-flow, layout and Dynamic Forms pages); save and cancel press the footer's.
test('editInline takes the form footer\'s Save when the page shows another Save, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '001000000000001AAA';
  const footer = "<records-form-footer><button onclick=\"document.body.dataset.pressed='footer save';this.parentNode.remove()\">Save</button><button onclick=\"document.body.dataset.pressed='footer cancel';this.parentNode.remove()\">Cancel</button></records-form-footer>";
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<one-record-home-flexipage2>
    <c-widget><button onclick="document.body.dataset.pressed='widget save'">Save</button><button>Cancel</button></c-widget>
    <div><span>Phone</span><button onclick="edit(this)">Edit Phone</button></div>
    </one-record-home-flexipage2><script>window.edit = (b) => b.parentNode.insertAdjacentHTML('beforeend', ${JSON.stringify(footer)})</script>` }));
  t.mock.method(nav, 'openRecord', async () => page.goto(`https://x.lightning.force.com/lightning/r/Account/${id}/view`));
  const discover = require('../src/discover');
  t.mock.method(discover, 'renderedPage', async () => null);
  t.mock.method(discover, 'formModel', async () => ({ objectApiName: 'Account', source: 'pageLayout', fields: [{ apiName: 'Phone', label: 'Phone', itemLabel: 'Phone', dataType: 'Phone', editable: false }] }));
  t.mock.method(api, 'call', async () => ({ SystemModstamp: null }));
  const f = await form.editInline({ page }, id, 'Phone', { timeout: 5_000 });
  assert.equal((await form.save(f)).outcome, 'saved');
  assert.equal(await page.evaluate(() => document.body.dataset.pressed), 'footer save', 'the footer\'s Save, not the widget\'s');
  const g = await form.editInline({ page }, id, 'Phone', { timeout: 5_000 });
  await form.cancel(g);
  assert.equal(await page.evaluate(() => document.body.dataset.pressed), 'footer cancel');
});

// No org: sf_edit_inline has no lwcNth, so its error must not advise it.
test('editInline with two detail panels on the page does not advise lwcNth, no org', { timeout: 60_000 }, async (t) => {
  const page = await require('./helpers').localPage(t);
  const discover = require('../src/discover');
  await page.setContent('<div data-component-id="d1">one</div><div data-component-id="d2">two</div>');
  t.mock.method(nav, 'openRecord', async () => {});
  t.mock.method(discover, 'renderedPage', async () => 'Two_Panels');
  t.mock.method(discover, 'formModel', async () => ({ objectApiName: 'Account', source: 'pageLayout', fields: [{ apiName: 'Phone', label: 'Phone', itemLabel: 'Phone', dataType: 'Phone', editable: true }] }));
  const itemInstances = ['d1', 'd2'].map((identifier) => ({ componentInstance: { componentName: 'force:detailPanel', identifier } }));
  t.mock.method(api, 'call', async () => ({ records: [{ Metadata: { flexiPageRegions: [{ name: 'main', itemInstances }] } }] }));
  await assert.rejects(form.editInline({ page }, '001000000000001AAA', 'Phone', { timeout: 5_000 }), (e) => e.code === 'AMBIGUOUS' && /detailPanel is placed 2 times/.test(e.message) && !/lwcNth/.test(e.message));
});

// No org: a field on the form that this user cannot edit is FIELD_NOT_EDITABLE before anything is typed.
test('setFields refuses a read-only field as FIELD_NOT_EDITABLE, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent('<main><label>Owner<input oninput="document.body.dataset.typed=1"></label><label>Phone<input></label></main>');
  const fields = [{ apiName: 'OwnerId', label: 'Owner', dataType: 'String', editable: false }, { apiName: 'Phone', label: 'Phone', dataType: 'Phone', editable: true }];
  const f = { s: { page }, scope: page.locator('main'), model: { fields } };
  await assert.rejects(form.setFields(f, { OwnerId: 'x' }), (e) => e.code === 'FIELD_NOT_EDITABLE' && e.evidence.apiName === 'OwnerId');
  assert.equal(await page.evaluate(() => document.body.dataset.typed), undefined, 'nothing typed');
  await form.setFields(f, { Phone: '555' }); // control: an editable field is set
});

// No org: a ComboBox field (a Task's Subject, measured on sfui-s4-flow) is a combobox the user types into.
test('setFields types into a ComboBox field, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent('<main><input role="combobox" aria-label="Subject"></main>');
  const f = { s: { page }, scope: page.locator('main'), model: { fields: [{ apiName: 'Subject', label: 'Subject', dataType: 'ComboBox', editable: true }] } };
  await form.setFields(f, { Subject: 'L11 call' });
  assert.equal(await page.getByRole('combobox').inputValue(), 'L11 call');
});

// No org: a Task page's inline edit is Aura's, a footer in forceRecordEditActions inside forceDetailPanelDesktop
// (measured on sfui-s4-flow, 2026-11-12); editInline finds its Save and scopes the form to that panel.
test('editInline finds the Aura inline edit of a Task page, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  const footer = '<div data-aura-class="forceRecordEditActions"><button>Cancel</button><button>Save</button></div>';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<div data-aura-class="forceDetailPanelDesktop">
    <div><span>Subject</span><button onclick="edit(this)">Edit Subject</button></div></div>
    <script>window.edit = (b) => b.parentNode.insertAdjacentHTML('beforeend', '<input role="combobox" aria-label="Subject">' + ${JSON.stringify(footer)})</script>` }));
  t.mock.method(nav, 'openRecord', async () => page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`));
  const discover = require('../src/discover');
  t.mock.method(discover, 'renderedPage', async () => null);
  t.mock.method(discover, 'formModel', async () => ({ objectApiName: 'Task', source: 'pageLayout', fields: [{ apiName: 'Subject', label: 'Subject', itemLabel: 'Subject', dataType: 'ComboBox', editable: true }] }));
  const f = await form.editInline({ page }, id, 'Subject', { timeout: 5_000 });
  assert.equal(await f.scope.count(), 1, 'the form is scoped to the Aura detail panel');
  assert.deepEqual(f.missing, []);
  assert.equal(await f.footer.getByRole('button', { name: 'Save', exact: true }).count(), 1);
});

// No org: a Task page's header has a quick action "Edit Comments", the same name as the Comments pencil in the detail
// panel (measured on sfui-s4-map); editInline presses the panel's.
test('editInline presses the detail panel\'s pencil when a header action shares its name, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  const footer = '<div data-aura-class="forceRecordEditActions"><button>Cancel</button><button>Save</button></div>';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<div data-aura-class="forceHighlightsPanel">
    <button onclick="document.body.dataset.pressed='header'">Edit Comments</button></div><div data-aura-class="forceDetailPanelDesktop">
    <div><span>Comments</span><button onclick="edit(this)">Edit Comments</button></div></div>
    <script>window.edit = (b) => { document.body.dataset.pressed = 'panel'; b.parentNode.insertAdjacentHTML('beforeend', '<textarea aria-label="Comments"></textarea>' + ${JSON.stringify(footer)}); }</script>` }));
  t.mock.method(nav, 'openRecord', async () => page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`));
  const discover = require('../src/discover');
  t.mock.method(discover, 'renderedPage', async () => null);
  t.mock.method(discover, 'formModel', async () => ({ objectApiName: 'Task', source: 'pageLayout', fields: [{ apiName: 'Description', label: 'Comments', itemLabel: 'Comments', dataType: 'TextArea', editable: true }] }));
  await form.editInline({ page }, id, 'Description', { timeout: 5_000 });
  assert.equal(await page.evaluate(() => document.body.dataset.pressed), 'panel');
});

// No org, the review's N9: a detail panel in a Details tab not yet open is drawn by the tab's click, so the pencil is
// looked up again then: the panel's, not the header action of the same name the page showed before.
test('editInline looks up the pencil again once the Details tab opens, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  const footer = '<div data-aura-class="forceRecordEditActions"><button>Cancel</button><button>Save</button></div>';
  const panel = `<div data-aura-class="forceDetailPanelDesktop"><div><span>Comments</span><button onclick="edit(this)">Edit Comments</button></div></div>`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<div data-aura-class="forceHighlightsPanel">
    <button style="width:0;height:0;padding:0;border:0;overflow:hidden">Edit Comments</button></div>
    <div role="tablist"><div role="tab" onclick="document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(panel).replace(/"/g, '&quot;')})">Details</div></div>
    <script>window.edit = (b) => { document.body.dataset.pressed = 'panel'; b.parentNode.insertAdjacentHTML('beforeend', '<textarea aria-label="Comments"></textarea>' + ${JSON.stringify(footer)}); }</script>` }));
  t.mock.method(nav, 'openRecord', async () => page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`));
  const discover = require('../src/discover');
  t.mock.method(discover, 'renderedPage', async () => null);
  t.mock.method(discover, 'formModel', async () => ({ objectApiName: 'Task', source: 'pageLayout', fields: [{ apiName: 'Description', label: 'Comments', itemLabel: 'Comments', dataType: 'TextArea', editable: true }] }));
  await form.editInline({ page }, id, 'Description', { timeout: 5_000, actionTimeout: 2_000 });
  assert.equal(await page.evaluate(() => document.body.dataset.pressed), 'panel');
});

// No org, the gate's L3: an id whose object is not the one objects names is BAD_ARGS before the old choice is cleared.
test('an id of another object than objects names is BAD_ARGS before any clear, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  t.mock.method(api, 'call', async (s, path) => (path === '/ui-api/object-info/Task'
    ? { fields: { WhoId: { referenceToInfos: [{ apiName: 'Contact', nameFields: ['Name'] }, { apiName: 'Lead', nameFields: ['Name'] }] } } }
    : { apiName: 'Contact', fields: { Name: { value: 'Ann Lee' } } }));
  await page.setContent(auraLookup(auraRow('Ann Lee', 'Acme', 'ann')));
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }] } };
  await assert.rejects(form.setFields(f, { WhoId: '003C100000XZ8PWIA1' }, { objects: { WhoId: 'Lead' } }), (e) => e.code === 'BAD_ARGS' && e.evidence.object === 'Contact');
  assert.equal(await pillOfName(page), 1, 'the old choice is kept');
  await form.setFields(f, { WhoId: '003C100000XZ8PWIA1' }, { objects: { WhoId: 'Contact' } }); // control: objects agrees
  assert.equal(await page.evaluate(() => document.body.dataset.picked), 'ann');
});
const pillOfName = (page) => page.getByRole('list', { name: /^Name - Current Selection/ }).count();

// No org, the gate's L5 and L6: VALUE_NOT_FOUND names the object searched (the one the switcher shows), and says when
// the dropdown listed no record but its full-search row (a record made a minute ago, measured on sfui-s4-map).
test('a lookup miss names the object searched and a dropdown with only its search row, no org', { timeout: 90_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent(switcherLookup({ Contacts: auraRow('Lee Ray', 'Acme', 'contact'), Leads: '' }));
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }] } };
  await assert.rejects(form.setFields(f, { WhoId: 'Nobody' }), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.searched === 'Contacts' && / in Contacts$/.test(e.message));
  await page.setContent(auraLookup('').replace('Search Contacts in Contacts', 'Search Contacts &quot;New Guy&quot; in Contacts'));
  await assert.rejects(form.setFields(f, { WhoId: 'New Guy' }), (e) => e.code === 'VALUE_NOT_FOUND' && /only its full search \(Search Contacts "New Guy" in Contacts\): not searchable yet for this user .*, or not visible to this user$/.test(e.message));
});

// No org, the gate's search lag: for the platform user a record another user made lists only the full-search row for
// 3 to 56 s (measured). Picked by an id the user read, it is searched again until it lists, 60 s in all; by name or by an
// id the user cannot read, once, with both causes named.
test('a lookup by an id the user reads searches again while its search lags, no org', { timeout: 150_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const GUY = '003C100000XZ8PWIA1';
  t.mock.method(api, 'call', async (s, path) => {
    if (path === '/ui-api/object-info/Task') return { fields: { WhoId: { referenceToInfos: [{ apiName: 'Contact', nameFields: ['Name'] }] } } };
    if (path.startsWith(`/ui-api/records/${GUY}`)) return { apiName: 'Contact', fields: { Name: { value: 'New Guy' } } };
    throw new SfUiError('API_ERROR', 'answered 404 NOT_FOUND', { status: 404, errorCode: 'NOT_FOUND' });
  });
  const lagging = (after) => page.setContent(`<div role="dialog"><ul><li><span>Name</span><div id="box"><input role="combobox" aria-label="Name" oninput="find(this.value)"><div role="listbox" id="lb"></div></div></li></ul><button>Save</button></div>
    <script>window.n = 0; window.pill = (name) => { box.innerHTML = '<ul role="list" aria-label="Name - Current Selection: ' + name + ' (Contact)"><li><div>' + name + '</div></li></ul>'; };
      window.find = (v) => { if (!v) return; n++; lb.innerHTML = '<div role="option">Search Contacts &quot;' + v + '&quot; in Contacts</div>' + (n >= ${after} ? ${JSON.stringify(auraRow('New Guy', 'Acme', 'guy'))} : ''); };</script>`);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }] } };
  await lagging(3);
  await form.setFields(f, { WhoId: GUY });
  assert.deepEqual(await page.evaluate(() => [document.body.dataset.picked, window.n]), ['guy', 3], 'picked on the third search');
  // By name: one search, and both causes named.
  await lagging(99);
  await assert.rejects(form.setFields(f, { WhoId: 'New Guy' }), (e) => e.code === 'VALUE_NOT_FOUND' && /not searchable yet for this user .*, or not visible to this user$/.test(e.message));
  assert.equal(await page.evaluate(() => window.n), 1, 'no search again by name');
  // An id the user cannot read (404): typed as a name, one search, and the message says the user cannot read it.
  await lagging(99);
  await assert.rejects(form.setFields(f, { WhoId: '003C100000XHIDDEN1' }), (e) => e.code === 'VALUE_NOT_FOUND' && /404 NOT_FOUND for it as a record id, so this user cannot read a record with that id$/.test(e.message));
  assert.equal(await page.evaluate(() => window.n), 1, 'no search again for a 404');
});

// No org, F10 (Dave 2026-11-24): a pick by id whose dropdown lists a same-name twin but not the target searches again
// for up to 60 s, as when it lists no record, so a lagging target is picked; a true miss is NOT_SEARCHABLE_YET, twin never picked.
test('a lookup by id with only a same-name twin listed searches again, then NOT_SEARCHABLE_YET, no org', { timeout: 160_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [GUY, TWIN] = ['003C100000XZ8PWIA1', '003C100000XZ8PXIA1'];
  t.mock.method(api, 'call', async (s, path) => {
    if (path === '/ui-api/object-info/Task') return { fields: { WhoId: { referenceToInfos: [{ apiName: 'Contact', nameFields: ['Name'] }] } } };
    return { apiName: 'Contact', fields: { Name: { value: 'New Guy' } } };
  });
  const row = (id, where) => auraRow('New Guy', where, where).replace('<a ', `<a data-aura-rendered-by="${id}" `);
  const lagging = (after) => page.setContent(`<div role="dialog"><ul><li><span>Name</span><div id="box"><input role="combobox" aria-label="Name" oninput="find(this.value)"><div role="listbox" id="lb"></div></div></li></ul><button>Save</button></div>
    <script>window.$A = { getComponent: (g) => ({ getComponentValueProvider: () => ({ get: (k) => (k === 'v.value' ? { id: g } : null) }) }) };
      window.n = 0; window.pill = (name) => { box.innerHTML = '<ul role="list" aria-label="Name - Current Selection: ' + name + ' (Contact)"><li><div>' + name + '</div></li></ul>'; };
      window.find = (v) => { if (!v) return; n++; lb.innerHTML = ${JSON.stringify(row(TWIN, 'twin'))} + (n >= ${after} ? ${JSON.stringify(row(GUY, 'guy'))} : ''); };</script>`);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }] } };
  await lagging(3);
  await form.setFields(f, { WhoId: GUY });
  assert.deepEqual(await page.evaluate(() => [document.body.dataset.picked, window.n]), ['guy', 3], 'picked on the third search, past the twin');
  await lagging(999);
  await assert.rejects(form.setFields(f, { WhoId: GUY }), (e) => e.code === 'NOT_SEARCHABLE_YET' && e.evidence.options.join() === `New Guy | twin (${TWIN})` && /no option with that id/.test(e.message));
  assert.equal(await page.evaluate(() => document.body.dataset.picked), undefined, 'the twin was never picked');
  assert.ok(await page.evaluate(() => window.n) > 1, 'searched again');
});

// No org, the gate's unverified read-back: after an Aura pick the box can stay a moment before the pill replaces it,
// so the read-back waits for the pill; a pill naming another record than the one picked is VALUE_NOT_SET.
test('an Aura pick reads its pill back, not the box it replaces, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const late = (name, shows) => `<a role="option" href="#" onclick="document.body.dataset.picked='${name}';setTimeout(() => pill('${shows}'), 300);return false"><div>${name}</div><div>Acme</div></a>`;
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }] } };
  await page.setContent(auraLookup(late('Ann Lee', 'Ann Leeds')));
  await assert.rejects(form.setFields(f, { WhoId: 'Ann Lee' }), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.got === 'Ann Leeds');
  await page.setContent(auraLookup(late('Ann Lee', 'Ann Lee')));
  await form.setFields(f, { WhoId: 'Ann Lee' }); // control: the late pill names the record picked
});

// No org, the gate's four guards with no red test (M19, M26, M27, M28), one assertion each.
test('a confirm save whose read-back fails is refused, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [id, ANN] = ['00T000000000001AAA', '003C100000XZ8PWIA1'];
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<div role="dialog"><button onclick="this.parentNode.remove()">Save</button></div>' }));
  let n = 0;
  t.mock.method(api, 'call', async (s, path) => {
    if (path.includes('object-info')) return { fields: { WhoId: { relationshipName: 'Who' } } };
    if (n++) throw new SfUiError('API_ERROR', 'GET as admin answered 503'); // the read before the Save answers, the one after fails
    return { fields: { SystemModstamp: { value: 'x' }, LastModifiedById: { value: '005' }, WhoId: { value: null } } };
  });
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  await assert.rejects(form.save({ scope: page.getByRole('dialog'), s: { page }, model: { fields: [], objectApiName: 'Task' }, recordId: id, set: { WhoId: { value: ANN, kind: 'Reference', confirm: true } } }),
    (e) => e.code === 'SAVE_UNCONFIRMED' && /its values could not be read back/.test(e.message) && /503/.test(e.evidence.unread[0]));
});

test('a switcher whose menu item does not take, or offers no such object, says so and closes its menu, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  t.mock.method(api, 'call', async (s, path) => (path === '/ui-api/object-info/Task'
    ? { fields: { WhoId: { referenceToInfos: [{ apiName: 'Contact', nameFields: ['Name'] }, { apiName: 'Lead', nameFields: ['Name'] }] } } }
    : { labelPlural: 'Leads' }));
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }] } };
  await page.setContent(switcherLookup({ Contacts: '', Leads: auraRow('Lee Ray', 'Globex', 'lead') }));
  await page.evaluate(() => { window.pickObject = () => { document.getElementById('menu').hidden = true; }; }); // the label never changes
  await assert.rejects(form.setFields(f, { WhoId: 'Lee Ray' }, { objects: { WhoId: 'Lead' } }), (e) => e.code === 'VALUE_NOT_SET' && /did not switch to Leads/.test(e.message));
  await page.setContent(switcherLookup({ Contacts: '', Leads: '' }));
  await page.evaluate(() => { document.querySelectorAll('[role=menuitem]')[1].remove(); document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.getElementById('menu').hidden = true; }); });
  await assert.rejects(form.setFields(f, { WhoId: 'Lee Ray' }, { objects: { WhoId: 'Lead' } }), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.objects.join() === 'Contacts');
  assert.equal(await page.locator('#menu').isHidden(), true, 'the refused menu was closed');
});

test('an Aura row listed for an id but taking no click says the click failed, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  t.mock.method(api, 'call', async (s, path) => (path === '/ui-api/object-info/Task'
    ? { fields: { WhoId: { referenceToInfos: [{ apiName: 'Contact', nameFields: ['Name'] }] } } }
    : { apiName: 'Contact', fields: { Name: { value: 'Ann Lee' } } }));
  await page.setContent(auraLookup(auraRow('Ann Lee', 'Acme', 'ann')));
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }] } };
  await page.evaluate(() => { search(); const box = document.querySelector('[role=listbox]'); box.style.position = 'relative'; box.insertAdjacentHTML('beforeend', '<div style="position:absolute;inset:0"></div>'); }); // rows under a layer
  await assert.rejects(form.setFields(f, { WhoId: '003C100000XZ8PWIA1' }), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.clickFailed === true);
});

// No org: an LWC lookup's named listbox closes as its option is clicked (the replay's lookup@edit-dialog on
// sfui-s4-map), so the pick is not taken for an Aura one and its box is read back, not a pill.
test('an LWC lookup whose listbox closes on the click reads its box back, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent(`<div role="dialog"><input role="combobox" aria-label="Account">
    <div role="listbox" aria-label="Account"><div role="group" aria-label="Search Results">
    <div role="option" onclick="document.querySelector('[role=combobox]').value='Acme';this.closest('[role=listbox]').remove()"><div>Acme</div><div>Account</div></div></div></div><button>Save</button></div>`);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [{ apiName: 'Account__c', label: 'Account', dataType: 'Reference', editable: true }] } };
  const t0 = Date.now();
  await form.setFields(f, { Account__c: 'Acme' });
  assert.ok(Date.now() - t0 < 4_000, `took ${Date.now() - t0} ms: it waited for a pill`);
});

// No org: a dialog opened over the form (a lookup's New Account, measured on sfui-s4-map) hides the form from the
// page's roles until it closes; the form is still open then, and a form whose dialog is gone is not.
test('a form under a dialog over it is still open, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<main><button>New</button></main>' }));
  t.mock.method(api, 'call', async () => ({ createable: true, label: 'Task', recordTypeInfos: {} }));
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ objectApiName: 'Task', fields: [{ apiName: 'Subject', label: 'Subject', dataType: 'ComboBox', editable: true }] }));
  await page.goto('https://x.lightning.force.com/lightning/o/Task/home');
  await page.evaluate(() => document.querySelector('button').addEventListener('click', () => document.body.insertAdjacentHTML('beforeend', '<div role="dialog" id="edit"><input role="combobox" aria-label="Subject"><button>Save</button></div>')));
  const f = await form.createRecord({ page }, 'Task', { timeout: 3_000 });
  await page.evaluate(() => { document.getElementById('edit').setAttribute('aria-hidden', 'true'); document.body.insertAdjacentHTML('beforeend', '<div role="dialog" id="nested">New Account<button>Save</button></div>'); });
  setTimeout(() => page.evaluate(() => { document.getElementById('nested').remove(); document.getElementById('edit').removeAttribute('aria-hidden'); }).catch(() => {}), 1_000);
  await form.setFields(f, { Subject: 'L11 under' }); // waits out the nested dialog, not FORM_CLOSED
  // The gate's M-B: a dialog that stays over the form (Choose values to keep) is named at once by every action, and
  // nothing reaches it.
  await page.evaluate(() => { document.getElementById('edit').setAttribute('aria-hidden', 'true'); document.body.insertAdjacentHTML('beforeend', '<div role="dialog" id="keep" aria-labelledby="kh"><h2 id="kh">Choose values to keep</h2><input role="combobox" aria-label="Subject"><button onclick="document.body.dataset.pressed=1">Save</button><button onclick="document.body.dataset.pressed=1">Cancel</button></div>'); });
  const covered = (e) => e.code === 'FORM_COVERED' && e.evidence.dialogs.join() === 'Choose values to keep';
  const t0 = Date.now();
  await assert.rejects(form.setFields(f, { Subject: 'L11 over' }), covered);
  await assert.rejects(form.save(f), covered);
  await assert.rejects(form.cancel(f), covered);
  assert.ok(Date.now() - t0 < 25_000, `took ${Date.now() - t0} ms`);
  assert.deepEqual(await page.evaluate(() => [document.body.dataset.pressed, document.querySelector('#keep input').value]), [undefined, ''], 'nothing reached the dialog on top');
  await page.evaluate(() => { document.getElementById('keep').remove(); document.getElementById('edit').removeAttribute('aria-hidden'); });
  // A form that closes between the check and the Save click (K7 on the org): FORM_CLOSED, not a 30 s wait on its Save.
  await page.evaluate(() => { document.querySelector('#edit button').disabled = true; setTimeout(() => document.getElementById('edit').remove(), 1_000); });
  const t1 = Date.now();
  await assert.rejects(form.save(f), { code: 'FORM_CLOSED' });
  assert.ok(Date.now() - t1 < 15_000, `took ${Date.now() - t1} ms`);
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div role="dialog" id="edit"><input role="combobox" aria-label="Subject"><button>Save</button></div>'));
  await page.evaluate(() => document.getElementById('edit').remove());
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div role="dialog"><button>Save</button></div>'));
  await assert.rejects(form.save(f), { code: 'FORM_CLOSED' }); // control: its dialog is gone
});

// No org, lane-11 C10: a create form has no record id yet, so a closed one is named as the new record.
test('FORM_CLOSED on a create names the new record, not undefined, no org', { timeout: 30_000 }, async () => {
  const closed = (recordId) => ({ scope: { count: async () => 0 }, marked: null, s: { page: {} }, recordId });
  await assert.rejects(form.setFields(closed(undefined), {}), (e) => e.code === 'FORM_CLOSED' && /the edit form for the new record is/.test(e.message));
  await assert.rejects(form.setFields(closed('001000000000001AAA'), {}), (e) => /the edit form for 001000000000001AAA is/.test(e.message)); // control: an edit keeps its id
});

// No org: a navigation while the cover list is read destroys the context; the form is gone, not a raw evaluate error.
test('a navigation under the cover list is FORM_CLOSED, no org', { timeout: 30_000 }, async (t) => {
  let now = 0;
  t.mock.method(Date, 'now', () => (now += 1_000)); // the 5 s cover wait ends at once
  const fake = (open) => {
    const destroyed = new Error('locator.evaluateAll: Execution context was destroyed, most likely because of a navigation');
    const page = {
      evaluate: async () => true, // a modal covers the form
      waitForTimeout: async () => {},
      getByRole: () => ({ evaluateAll: async () => { open.now = open.after; throw destroyed; }, count: async () => 0 }),
    };
    return { f: { scope: { count: async () => (open.now ? 1 : 0) }, s: { page }, recordId: '001000000000001AAA', mark: 'm' }, destroyed };
  };
  const gone = fake({ now: true, after: false });
  await assert.rejects(form.setFields(gone.f, {}), { code: 'FORM_CLOSED' });
  const open = fake({ now: true, after: true }); // control: the form still open keeps the real error
  await assert.rejects(form.setFields(open.f, {}), (e) => e === open.destroyed);
});

// No org, lane-11 C14: the blur before a footer press leaves only a page gone to the click; any other error is thrown.
test('a blur that fails for another reason than a page gone is not swallowed, no org', { timeout: 30_000 }, async () => {
  const fake = (err) => {
    const out = { clicked: false };
    const page = { evaluate: async (fn) => { if (String(fn).includes('blur')) throw err; return false; }, waitForTimeout: async () => {} };
    out.f = { scope: { count: async () => 1, getByRole: () => ({ click: async () => { out.clicked = true; } }), waitFor: async () => {} }, s: { page }, recordId: '001000000000001AAA', mark: 'm' };
    return out;
  };
  const boom = new Error('page.evaluate: TypeError: a.blur is not a function');
  const other = fake(boom);
  await assert.rejects(form.cancel(other.f), (e) => e === boom);
  assert.equal(other.clicked, false, 'no click after a blur that failed');
  for (const m of ['page.evaluate: Execution context was destroyed, most likely because of a navigation', 'page.evaluate: Target page, context or browser has been closed', 'page.evaluate: Frame was detached']) {
    const gone = fake(new Error(m)); // control: a page gone is left to the click
    await form.cancel(gone.f);
    assert.equal(gone.clicked, true, m);
  }
});

// No org, the org's M4: a visible modal that is not the form covers it before the form is aria-hidden (measured on
// sfui-s4-map); a hidden modal does not, nor the closed one pages keep at 0 x 0 (Account, Contact, Event, Task).
test('a form under a modal dialog not yet aria-hidden is covered, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<main><button>New</button></main><div role="dialog" aria-modal="true" style="display:none">old</div>' }));
  t.mock.method(api, 'call', async () => ({ createable: true, label: 'Task', recordTypeInfos: {} }));
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ objectApiName: 'Task', fields: [{ apiName: 'Subject', label: 'Subject', dataType: 'ComboBox', editable: true }] }));
  await page.goto('https://x.lightning.force.com/lightning/o/Task/home');
  await page.evaluate(() => document.querySelector('button').addEventListener('click', () => document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true" id="edit" aria-label="New Task"><input role="combobox" aria-label="Subject"><button>Save</button></div>')));
  const f = await form.createRecord({ page }, 'Task', { timeout: 3_000 });
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true" id="kept" style="display:flex;width:0;height:0;overflow:hidden">closed</div>'));
  await form.setFields(f, { Subject: 'L11 one' }); // control: hidden and closed modals and the form's own are no cover
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true" aria-label="New Contact" style="position:fixed;inset:0;background:#fff"><input aria-label="Last Name"></div>'));
  const t0 = Date.now();
  await assert.rejects(form.setFields(f, { Subject: 'L11 two' }), (e) => e.code === 'FORM_COVERED' && e.evidence.dialogs.includes('New Contact') && !e.evidence.dialogs.includes('New Task'));
  assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
});

// No org, the delta's row 15: a modal under aria-hidden (behind the one on top) and a modal that holds the form are no
// cover, so a set goes on; a modal beside the form, at the same size, is.
test('a modal under aria-hidden or holding the form is no cover, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const modal = (inner, z = 1) => `<div role="dialog" aria-modal="true" style="position:fixed;inset:0;background:#fff;z-index:${z}">${inner}</div>`;
  const box = '<div data-sf-tester-form="m1"><input role="combobox" aria-label="Subject"></div>';
  const f = { scope: page.locator('[data-sf-tester-form="m1"]'), s: { page }, recordId: '00T000000000001AAA', mark: 'm1', model: { fields: [{ apiName: 'Subject', label: 'Subject', dataType: 'ComboBox', editable: true }] } };
  await page.setContent(`${box}<div aria-hidden="true">${modal('behind', -1)}</div>`);
  await form.setFields(f, { Subject: 'L11 hidden' });
  await page.setContent(modal(box));
  await form.setFields(f, { Subject: 'L11 inside' });
  await page.setContent(`${box}${modal('New Contact')}`);
  await assert.rejects(form.setFields(f, { Subject: 'L11 beside' }), { code: 'FORM_COVERED' }); // control
});

// No org, lane-11 C11: the evidence names the modal that covers the form, not a closed 0 x 0 modal nor a docked
// dialog beside it; a form hidden under a dialog that is no modal names that dialog (the 'Choose values to keep' test).
test('FORM_COVERED names the dialog that covers the form and no other, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const box = '<div data-sf-tester-form="m1"><input role="combobox" aria-label="Subject"></div>';
  const f = { scope: page.locator('[data-sf-tester-form="m1"]'), s: { page }, recordId: '00T000000000001AAA', mark: 'm1', model: { fields: [{ apiName: 'Subject', label: 'Subject', dataType: 'ComboBox', editable: true }] } };
  await page.setContent(`${box}<div role="dialog" aria-modal="true" aria-label="Kept" style="display:flex;width:0;height:0;overflow:hidden">closed</div>
    <div role="dialog" aria-label="Docked" style="position:fixed;right:0;bottom:0;width:200px;height:100px">utility</div>
    <div role="dialog" aria-modal="true" aria-label="New Contact" style="position:fixed;inset:0;background:#fff"><input aria-label="Last Name"></div>`);
  await assert.rejects(form.setFields(f, { Subject: 'C11' }), (e) => e.code === 'FORM_COVERED' && e.evidence.dialogs.join('|') === 'New Contact');
});

// No org, the delta's row 5: a navigation between the open check and the cover check destroys the page's context;
// the form is gone then, so the action is FORM_CLOSED, not a raw "Execution context was destroyed".
test('a navigation under the cover check is FORM_CLOSED, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent('<div role="dialog" aria-label="Edit"><input aria-label="Subject"><button>Cancel</button></div>');
  const f = { scope: page.getByRole('dialog'), s: { page }, recordId: '00T000000000001AAA', mark: 'm1', model: { fields: [] } };
  t.mock.method(page, 'evaluate', async () => { await page.setContent('<main>Task home</main>'); throw new Error('page.evaluate: Execution context was destroyed, most likely because of a navigation'); });
  await assert.rejects(form.cancel(f), { code: 'FORM_CLOSED' });
  await page.setContent('<div role="dialog" aria-label="Edit"><button>Cancel</button></div>');
  page.evaluate.mock.mockImplementation(async () => { throw new Error('boom'); });
  await assert.rejects(form.cancel(f), /boom/, 'control: a form still open keeps the error');
});

// No org, the review's N15: an inline edit's detail panel stays on the page after edit mode ends, and its footer stays
// with no Save (measured on sfui-s4-map), so a later dialog never makes it read open: FORM_CLOSED, and cancel clears it.
test('an inline edit ended is closed under a later dialog, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  const footer = '<div data-aura-class="forceRecordEditActions"><button>Cancel</button><button id="save">Save</button></div>';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<div data-aura-class="forceDetailPanelDesktop">
    <div><span>Subject</span><button onclick="edit(this)">Edit Subject</button></div></div>
    <script>window.edit = (b) => b.parentNode.insertAdjacentHTML('beforeend', '<input role="combobox" aria-label="Subject">' + ${JSON.stringify(footer)})</script>` }));
  t.mock.method(nav, 'openRecord', async () => page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`));
  const discover = require('../src/discover');
  t.mock.method(discover, 'renderedPage', async () => null);
  t.mock.method(discover, 'formModel', async () => ({ objectApiName: 'Task', source: 'pageLayout', fields: [{ apiName: 'Subject', label: 'Subject', itemLabel: 'Subject', dataType: 'ComboBox', editable: true }] }));
  const f = await form.editInline({ page }, id, 'Subject', { timeout: 5_000 });
  await page.evaluate(() => { document.querySelector('input').remove(); document.getElementById('save').remove(); document.body.insertAdjacentHTML('beforeend', '<div role="dialog">Edit Task<button>Save</button></div>'); });
  const t0 = Date.now();
  await assert.rejects(form.setFields(f, { Subject: 'L11 late' }), { code: 'FORM_CLOSED' });
  assert.ok(Date.now() - t0 < 3_000, `took ${Date.now() - t0} ms`);
  // F-cascade-19: it closed with edit mode, and the dialog with a Save on screen is a form cancel did not close.
  await assert.rejects(form.cancel(f), (e) => e.code === 'FORM_CLOSED' && e.evidence.dialogs.length === 1);
  // A modal Save dialog beside it does not hide it: cancel names every form on screen, not only the modal one.
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true">Log a Call<button>Save</button></div>'));
  await assert.rejects(form.cancel(f), (e) => e.code === 'FORM_CLOSED' && e.evidence.dialogs.length === 2);
  await page.evaluate(() => document.querySelectorAll('[role=dialog]').forEach((d) => d.remove()));
  await form.cancel(f); // control: nothing on screen, nothing to clear
});

// No org, the delta's row 4: under a lookup's New Contact an inline footer keeps its marked Save (measured on
// sfui-s4-map, before and after a blocked save), so a set and a cancel are FORM_COVERED, never a quiet return.
test('an inline edit under a lookup\'s New Contact is covered, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  const footer = '<div data-aura-class="forceRecordEditActions"><button onclick="document.body.dataset.pressed=1">Cancel</button><button id="save">Save</button></div>';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<div data-aura-class="forceDetailPanelDesktop" id="panel">
    <div><span>Subject</span><button onclick="edit(this)">Edit Subject</button></div></div>
    <script>window.edit = (b) => b.parentNode.insertAdjacentHTML('beforeend', '<input role="combobox" aria-label="Subject">' + ${JSON.stringify(footer)})</script>` }));
  t.mock.method(nav, 'openRecord', async () => page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`));
  const discover = require('../src/discover');
  t.mock.method(discover, 'renderedPage', async () => null);
  t.mock.method(discover, 'formModel', async () => ({ objectApiName: 'Task', source: 'pageLayout', fields: [{ apiName: 'Subject', label: 'Subject', itemLabel: 'Subject', dataType: 'ComboBox', editable: true }] }));
  const f = await form.editInline({ page }, id, 'Subject', { timeout: 5_000 });
  await page.evaluate(() => { panel.setAttribute('aria-hidden', 'true'); document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true" aria-label="New Contact" style="position:fixed;inset:0;background:#fff"><input aria-label="Last Name"></div>'); });
  const covered = (e) => e.code === 'FORM_COVERED' && e.evidence.dialogs.includes('New Contact');
  await assert.rejects(form.setFields(f, { Subject: 'L11 under' }), covered);
  await assert.rejects(form.cancel(f), covered);
  assert.equal(await page.evaluate(() => document.body.dataset.pressed), undefined, 'the Cancel under the dialog took no click');
});

// No org: an inline edit blocks in a popover by its footer, "Record Form Error Dialog", outside the panel, its links
// naming the fields (measured on sfui-s4-map, a Task's Subject ""), so a block is blocked in seconds, not a raw 30 s.
test('a blocked inline save is blocked with its field errors, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  const pop = '<div role="dialog" aria-label="Record Form Error Dialog"><button title="Close" aria-label="" onclick="this.parentNode.remove()"><span>Close</span></button><span>Review the following fields</span><ul class="errorsList"><li><a class="errorsListLink" data-field-name="Subject" href="javascript:void(0);">Subject</a></li></ul></div>';
  const footer = `<div data-aura-class="forceRecordEditActions"><button>Cancel</button><button id="sv" onclick="save()">Save</button></div>`;
  // The box sits in a shadow root and its describedby help outside it; its blur draws the help, which moves the footer
  // (measured), so a Save pressed from the box loses its click unless the box is left first.
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<div data-aura-class="forceDetailPanelDesktop" id="panel">
    <div><span>Subject</span><button onclick="edit(this)">Edit Subject</button></div></div>
    <script>window.edit = (b) => { b.parentNode.insertAdjacentHTML('beforeend', '<div class="slds-form-element" id="row"><span id="box"></span><div id="help-message-1" class="slds-form-element__help"></div></div>' + ${JSON.stringify(footer)});
      box.attachShadow({ mode: 'open' }).innerHTML = '<input role="combobox" aria-label="Subject" aria-describedby="help-message-1">';
      box.shadowRoot.querySelector('input').addEventListener('blur', () => { document.getElementById('help-message-1').textContent = 'Complete this field.'; }); };
    window.save = () => { if (Date.now() - (window.blockedAt || 0) < 1000) return; (window.next || window.block)(); };
    window.block = () => setTimeout(() => { window.blockedAt = Date.now(); document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(pop)}); }, 200);
    window.done = () => setTimeout(() => { sv.remove(); row.remove(); }, 200);</script>` }));
  t.mock.method(nav, 'openRecord', async () => page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`));
  const discover = require('../src/discover');
  t.mock.method(discover, 'renderedPage', async () => null);
  t.mock.method(discover, 'formModel', async () => ({ objectApiName: 'Task', source: 'pageLayout', fields: [{ apiName: 'Subject', label: 'Subject', itemLabel: 'Subject', dataType: 'ComboBox', editable: true }] }));
  t.mock.method(api, 'call', async () => ({ fields: {} }));
  const f = await form.editInline({ page }, id, 'Subject', { timeout: 5_000 });
  const field = [{ apiName: 'Subject', label: 'Subject', message: 'Complete this field.' }];
  await page.getByRole('combobox', { name: 'Subject' }).focus(); // as sf_set_fields leaves it
  for (const which of ['the first block', 'a second block']) {
    const t0 = Date.now();
    const r = await form.save(f, { timeout: 15_000 });
    assert.deepEqual([r.outcome, r.fieldErrors, r.pageErrors], ['blocked', field, []], which);
    assert.ok(Date.now() - t0 < 10_000, `${which} took ${Date.now() - t0} ms`);
  }
  // A Save within about 1 s of a block is dropped (measured), so the block is handed back after it and this one lands.
  await page.evaluate(() => { window.next = window.done; });
  assert.equal((await form.save(f, { timeout: 15_000 })).outcome, 'saved', 'the corrected save at once after the block');
});

// No org, the review's N12: a save that stays on the record names an sf_fill label that matched no one field in
// notChecked, as a left save and a create do.
test('a save that stays on the record names an unmatched sf_fill label, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [id, ANN] = ['00T000000000001AAA', '003C100000XZ8PWIA1'];
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<div role="dialog"><ul role="list" aria-label="Name - Current Selection: Ann Lee (Contact)"><li><div>Ann Lee</div></li></ul><button onclick="this.parentNode.remove()">Save</button></div>' }));
  const rec = (who) => ({ fields: { SystemModstamp: { value: 'x' }, LastModifiedById: { value: '005' }, WhoId: { value: who }, Who: { displayValue: null } } });
  const rows = [rec(null), rec(ANN)];
  t.mock.method(api, 'call', async (s, path) => (path.includes('object-info') ? { fields: { WhoId: { relationshipName: 'Who' } } } : rows.shift()));
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  const unmatched = [{ label: 'Notes', why: 'sf_fill typed into "Notes", which names no editable field of the form' }];
  const r = await form.save({ scope: page.getByRole('dialog'), s: { page }, model: { fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }], objectApiName: 'Task' }, recordId: id, unmatched,
    set: { WhoId: { value: ANN, kind: 'Reference', confirm: true, shown: 'Ann Lee' } } });
  assert.deepEqual([r.outcome, r.values.checked, r.values.notChecked], ['saved', ['WhoId'], unmatched]);
});

// An Aura picklist is a link whose name holds its value, so sf_fill names it "Priority Normal": the save checks it still.
test('a save checks an Aura picklist that sf_fill set by its full name, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<div role="dialog"><span id="l">Priority</span><a href="#" role="combobox" id="b" aria-labelledby="l b" aria-controls="pop">High</a><span id="r">Priority Reason</span><a href="#" role="combobox" id="c" aria-labelledby="r c">None</a><input aria-label="Priority Notes"><div id="pop" role="listbox"><div role="option">High</div></div><button onclick="history.pushState({}, \'\', \'/lightning/o/Task/home\'); this.parentNode.remove()">Save</button></div>' }));
  const rec = (at, Priority) => ({ fields: { SystemModstamp: { value: at }, LastModifiedById: { value: '005000000000001AAA' }, Priority: { value: Priority } } });
  const rows = [rec('2026-11-12T06:04:54.000+0000', 'Normal'), rec('2026-11-12T06:04:58.000+0000', 'Normal')];
  t.mock.method(api, 'call', async (s, path) => (path.includes('object-info') ? { fields: {} } : rows.shift()));
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  const field = (apiName, label, dataType) => ({ apiName, label, dataType, editable: true });
  const f = { scope: page.getByRole('dialog'), s: { page, tokenUserId: '005000000000001AAA' }, recordId: id, model: { fields: [field('Priority', 'Priority', 'Picklist'), field('Reason__c', 'Priority Reason', 'Picklist'), field('Subject', 'Subject', 'String')], objectApiName: 'Task' } };
  // Only a link's name holds its value: a text box "Priority Notes" is not Priority.
  form.filled(f, 'Priority Notes', 'x', await act.fill(page, { name: 'Priority Notes', value: 'x' }));
  assert.deepEqual([f.set, f.unmatched.length], [undefined, 1]);
  delete f.unmatched;
  // "Priority Reason None" is Priority Reason's, though Priority starts it too, and Priority is still found beside it.
  form.filled(f, 'Priority Reason None', 'Late', 'a');
  assert.deepEqual([f.set, f.unmatched], [{ Reason__c: { value: 'Late', kind: 'Picklist', rich: false } }, undefined]);
  delete f.set;
  form.filled(f, 'Priority High', 'High', await act.fill(page.getByRole('dialog'), { role: 'combobox', name: 'Priority High', value: 'High' }));
  await assert.rejects(form.save(f), (e) => e.code === 'SAVE_UNCONFIRMED' && assert.deepEqual(e.evidence.values.mismatched, [{ apiName: 'Priority', typed: 'High', stored: 'Normal' }]) === undefined);
});

// No org: a save that stays whose record does not hold the value names its object, so explain can scan the field's writers.
test('a save that stays on the record and does not hold the value names its object, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [id, ANN] = ['00T000000000001AAA', '003C100000XZ8PWIA1'];
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<div role="dialog"><ul role="list" aria-label="Name - Current Selection: Ann Lee (Contact)"><li><div>Ann Lee</div></li></ul><button onclick="this.parentNode.remove()">Save</button></div>' }));
  const rec = (who) => ({ fields: { SystemModstamp: { value: 'x' }, LastModifiedById: { value: '005' }, WhoId: { value: who }, Who: { displayValue: null } } });
  const rows = [rec(null), rec(null)]; // a before-save automation put the value back
  t.mock.method(api, 'call', async (s, path) => (path.includes('object-info') ? { fields: { WhoId: { relationshipName: 'Who' } } } : rows.shift()));
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  await assert.rejects(form.save({ scope: page.getByRole('dialog'), s: { page }, model: { fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }], objectApiName: 'Task' }, recordId: id,
    set: { WhoId: { value: ANN, kind: 'Reference', confirm: true, shown: 'Ann Lee' } } }),
  (e) => e.code === 'SAVE_UNCONFIRMED' && e.evidence.values.mismatched[0]?.apiName === 'WhoId' && e.evidence.object === 'Task');
});

// No org: a Save or Cancel that stays disabled past the 5 s click cap ends coded, not as a raw TimeoutError.
test('a footer button that stays disabled ends TIMEOUT naming it, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent('<div role="dialog" aria-label="Edit"><input aria-label="Subject"><button disabled>Cancel</button></div>');
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [] } };
  await assert.rejects(form.cancel(f), (e) => e.code === 'TIMEOUT' && e.evidence.button === 'Cancel' && e.evidence.disabled === true);
});

// No org, the delta's row 10: a footer with no such button says it is missing, not TIMEOUT with disabled null.
test('a footer with no such button says it is missing, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [] } };
  await page.setContent('<div role="dialog" aria-label="Edit"><input aria-label="Subject"><button>Save</button></div>');
  await assert.rejects(form.cancel(f), (e) => e.code === 'ACTION_NOT_AVAILABLE' && e.evidence.button === 'Cancel');
});

// No org, the delta's row 12: an enabled button that takes no click (a cover over it) is TIMEOUT with disabled false;
// two Cancels end AMBIGUOUS naming both (F23), not Playwright's raw strict-mode error.
test('a covered and a doubled footer button each keep what happened, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [] } };
  await page.setContent('<div role="dialog" aria-label="Edit"><input aria-label="Subject"><button>Cancel</button></div><div style="position:fixed;inset:0;z-index:9"></div>');
  await assert.rejects(form.cancel(f), (e) => e.code === 'TIMEOUT' && e.evidence.disabled === false);
  await page.setContent('<div role="dialog" aria-label="Edit"><input aria-label="Subject"><button>Cancel</button><button>Cancel</button></div>');
  await assert.rejects(form.cancel(f), (e) => e.code === 'AMBIGUOUS' && e.evidence.controls.length === 2 && e.evidence.controls.every((c) => c.label === 'Cancel'));
});

// No org: switchTo's wait for the switched object reads only a timeout as "did not switch"; a page that closed under it
// keeps its own error. Control: a menu item that switches nothing is still VALUE_NOT_SET.
test('an Aura lookup switch that never shows is VALUE_NOT_SET, and a closed page is not, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  t.mock.method(api, 'call', async (s, path) => {
    if (path === '/ui-api/object-info/Task') return { fields: { WhoId: { referenceToInfos: [{ apiName: 'Contact', nameFields: ['Name'] }, { apiName: 'Lead', nameFields: ['Name'] }] } } };
    return { labelPlural: path.endsWith('/Lead') ? 'Leads' : 'Contacts' };
  });
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }] } };
  const stuck = (rows) => switcherLookup(rows).replace("window.pickObject = (o) => {", "window.pickObject = (o) => { document.body.dataset.clicked = o; return;");
  await page.setContent(stuck({ Contacts: '', Leads: '' }));
  await assert.rejects(form.setFields(f, { WhoId: 'Lee Ray' }, { objects: { WhoId: 'Lead' } }), (e) => e.code === 'VALUE_NOT_SET' && /did not switch/.test(e.message));
  await page.setContent(stuck({ Contacts: '', Leads: '' }));
  const set = form.setFields(f, { WhoId: 'Lee Ray' }, { objects: { WhoId: 'Lead' } });
  await page.waitForFunction(() => document.body.dataset.clicked === 'Leads');
  await page.close();
  await assert.rejects(set, (e) => e.code !== 'VALUE_NOT_SET' && /closed/.test(e.message));
});

// No org: a modal over the form, and the form closes during the 5 s cover wait: FORM_CLOSED, not FORM_COVERED with no form.
test('a form that closes while a dialog covers it is FORM_CLOSED, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const html = (closes) => `<div id="form"><button>Cancel</button></div><div role="dialog" aria-modal="true" aria-label="New Account" style="width:200px;height:100px">x</div>
    ${closes ? "<script>setTimeout(() => document.getElementById('form').remove(), 500)</script>" : ''}`;
  const f = { scope: page.locator('#form'), s: { page }, recordId: '001000000000001AAA', mark: 'm' };
  await page.setContent(html(true));
  await assert.rejects(form.cancel(f), (e) => e.code === 'FORM_CLOSED');
  await page.setContent(html(false)); // control: the form stays under the dialog
  await assert.rejects(form.cancel(f), (e) => e.code === 'FORM_COVERED' && e.evidence.dialogs.includes('New Account'));
});

// No org: a number box that parses as Lightning's published numberUtils does: the user's grouping mark is dropped, their
// decimal mark is the point. A de_DE user's "1500.5" is 15005 there.
const numberForm = async (t, d, g) => {
  const page = await require('./helpers').localPage(t);
  await page.setContent(`<main><lightning-input><input role="spinbutton" aria-label="Amount"></lightning-input>
    <lightning-input><input role="spinbutton" aria-label="Capped" data-max="100"></lightning-input><input role="spinbutton" aria-label="Bare">
    <div role="group" aria-label="Spot"><input aria-label="Latitude"></div><input aria-label="Code">
    <script>window.$A = { get: (k) => ({ '$Locale.decimal': '${d}', '$Locale.grouping': '${g}' })[k] };
    for (const h of document.querySelectorAll('lightning-input')) h.firstChild.oninput = (e) => {
      const n = Number(e.target.value.split('${g}').join('').replace('${d}', '.')); h.value = Number.isNaN(n) || e.target.value === '' ? '' : String(Math.min(n, e.target.dataset.max || Infinity)); };</script></main>`);
  const fields = [['Amount', 'Amount', 'Currency'], ['Capped__c', 'Capped', 'Double'], ['Bare__c', 'Bare', 'Double'], ['Spot__Latitude__s', 'Latitude', 'Double', 'Spot'], ['Code__c', 'Code', 'String']]
    .map(([apiName, label, dataType, itemLabel]) => ({ apiName, label, dataType, itemLabel, editable: true }));
  const f = { s: { page }, scope: page.locator('main'), model: { fields } };
  const amount = () => page.locator('lightning-input').first().evaluate((h) => [h.firstChild.value, h.value]);
  return { f, amount, box: (name) => page.getByLabel(name).inputValue() };
};

test('setFields types a number in the user\'s own format, no org', { timeout: 30_000 }, async (t) => {
  const de = await numberForm(t, ',', '.');
  await form.setFields(de.f, { Amount: 1500.5 });
  assert.deepEqual(await de.amount(), ['1500,5', '1500.5']);
  await form.setFields(de.f, { Amount: '-1,500.25' }); // a grouped number is the number it reads as, as the save check has it
  assert.deepEqual(await de.amount(), ['-1500,25', '-1500.25']);
  await form.setFields(de.f, { Amount: '' });
  assert.deepEqual(await de.amount(), ['', '']);
  await form.setFields(de.f, { Amount: 'abc' });
  assert.deepEqual(await de.amount(), ['abc', ''], 'a text that is no number is typed as given, for the form to refuse');
  await form.setFields(de.f, { Bare__c: 0.5, Spot__Latitude__s: 37.5, Code__c: '1500.5' });
  assert.deepEqual([await de.box('Bare'), await de.box('Latitude'), await de.box('Code')], ['0,5', '37.5', '1500.5'], 'a coordinate and a text are typed as given');
  const en = await numberForm(t, '.', ',');
  await form.setFields(en.f, { Amount: 1500.5 });
  assert.deepEqual(await en.amount(), ['1500.5', '1500.5']);
});

test('setFields refuses a number box that parsed another number than the one asked for, no org', { timeout: 30_000 }, async (t) => {
  const { f } = await numberForm(t, ',', '.');
  await assert.rejects(form.setFields(f, { Capped__c: 1500.5 }), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.apiName === 'Capped__c' && e.evidence.want === '1500.5' && e.evidence.got === '100');
  await form.setFields(f, { Capped__c: 99.5 }); // control: a number the box keeps
  // A decimal comma is 15005 in an en_US box and 1500.5 in a de_DE one, so neither user's box is given it.
  for (const marks of [[',', '.'], ['.', ',']]) {
    const { f: g, amount } = await numberForm(t, ...marks);
    for (const text of ['1500,5', '1.500,5', '-0,25', '1,50', '0,500', '-0,125', '1 500,5', '12,5%', '€ 1500,5', '1,5e3', '1500,5 kr', 'EUR 1500,5', '1.5k']) await assert.rejects(form.setFields(g, { Amount: text }), (e) => e.code === 'VALUE_NOT_SET' && /decimal point/.test(e.message) && e.evidence.value === text, text);
    assert.equal((await amount())[0], '', 'nothing is typed');
    for (const [text, number] of [['1,500', '1500'], ['$1,500.5', '1500.5'], ['1 500.5', '1500.5'], ['12.5%', '12.5']]) { // control: one number each, in this user's own format
      await form.setFields(g, { Amount: text });
      assert.equal((await amount())[1], number, `${text} for ${marks}`);
    }
  }
});
