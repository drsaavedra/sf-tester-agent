'use strict';

// An edit-save that leaves the record, checked against the stored record, no org.
// Split from form.test.js so no CI shard waits on one long file.

const test = require('node:test');
const assert = require('node:assert/strict');
const { form, api } = require('..');
const { stamp } = require('./helpers');
const { SfUiError } = require('../src/errors');

// No org: a Task create stays on the Task home and its toast holds no id, so the new id is the one Task with the typed
// Subject that this user holds after the Save and did not before; none or two stay CREATE_UNCONFIRMED with the count.
test('a Task create is confirmed by the one new Task with its Subject, no org', { timeout: 90_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [ME, OLD, NEW, NEW2] = ['005000000000001AAA', '00T000000000001AAA', '00T000000000002AAA', '00T000000000003AAA'];
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<div role="dialog"><button onclick="this.parentNode.remove()">Save</button></div>' }));
  let reads = [];
  const paths = [];
  // The new Task itself is read too, to compare what the form set (a create is checked as an edit is).
  t.mock.method(api, 'call', async (s, path) => { paths.push(path); if (path.startsWith('/ui-api/records/')) return { fields: { Subject: { value: "L11 o'k" } } }; const r = reads.shift(); if (r instanceof Error) throw r; return { records: r.map((Id) => ({ Id })) }; });
  const f = () => ({ scope: page.getByRole('dialog'), s: { page, tokenUserId: ME }, model: { fields: [], objectApiName: 'Task' }, set: { Subject: { value: "L11 o'k ", kind: 'ComboBox' } } });
  const home = () => page.goto('https://x.lightning.force.com/lightning/o/Task/home');
  await home();
  reads = [[OLD], [NEW, OLD]];
  const t0 = Date.now();
  const r = await form.save(f());
  assert.ok(Date.now() - t0 < 8_000, `took ${Date.now() - t0} ms: it waited for a record page`);
  assert.equal(r.recordId, NEW);
  assert.match(r.recordIdFrom, /created with this Subject/);
  assert.match(decodeURIComponent(paths[0]), new RegExp(`CreatedById = '${ME}' AND Subject = 'L11 o\\\\'k'`));
  await home();
  reads = [[OLD], [NEW2, NEW, OLD]];
  await assert.rejects(form.save(f()), (e) => e.code === 'CREATE_UNCONFIRMED' && e.evidence.tasksMade === 2 && /holds 2 new Tasks with this Subject/.test(e.message));
  await home();
  reads = [[OLD], [OLD]];
  await assert.rejects(form.save(f()), (e) => e.code === 'CREATE_UNCONFIRMED' && e.evidence.tasksMade === 0 && /holds no new Task with this Subject/.test(e.message));
  // The read after the Save failed: no count, only why (the gate's L-C).
  await home();
  reads = [[OLD], new SfUiError('API_ERROR', 'answered 503', { status: 503 })];
  await assert.rejects(form.save(f()), (e) => e.code === 'CREATE_UNCONFIRMED' && !('tasksMade' in e.evidence) && /could not be read/.test(e.message) && /answered 503/.test(e.evidence.unread.join()));
  // The delta's row 7: the read before the Save failed, so the message says so, not only that no record page opened.
  await home();
  reads = [new SfUiError('API_ERROR', 'answered 503', { status: 503 })];
  await assert.rejects(form.save(f()), (e) => e.code === 'CREATE_UNCONFIRMED' && /could not be read before the Save/.test(e.message) && /answered 503/.test(e.evidence.unread.join()));
});

// No org: an edit whose form hides as the page leaves the record (a login page), with no record read (no instanceUrl), is unconfirmed.
test('an edit-save whose page leaves the record is SAVE_UNCONFIRMED, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '001000000000001AAA';
  const view = `https://x.lightning.force.com/lightning/r/Account/${id}/view`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<div role="dialog"><button>Save</button></div>' }));
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [] }, recordId: id };
  await page.goto(view);
  await page.evaluate(() => document.querySelector('button').addEventListener('click', () => { history.pushState({}, '', '/secur/login.jsp'); document.querySelector('[role=dialog]').remove(); }));
  await assert.rejects(form.save(f), (e) => e.code === 'SAVE_UNCONFIRMED' && /login\.jsp/.test(e.evidence.url) && e.evidence.recordId === id);
  await page.goto(view);
  await page.evaluate(() => document.querySelector('button').addEventListener('click', () => document.querySelector('[role=dialog]').remove()));
  assert.equal((await form.save(f)).outcome, 'saved'); // control: the form closed on its own record's page
});

// No org: an edit that saves and then leaves the record is saved when its SystemModstamp moved by the form's user only.
test('an edit-save that leaves the record is saved only when its SystemModstamp moved, no org', { timeout: 100_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const api = require('../src/api');
  const real = api.call;
  t.after(() => { api.call = real; });
  const reads = [];
  let stamps = [];
  const me = '005000000000001AAA';
  let by = me;
  api.call = async (s, path, o) => { reads.push([path, o.as]); return { fields: { SystemModstamp: { value: stamps.shift() }, LastModifiedById: { value: by } } }; };
  const page = await localPage(t);
  const id = '001000000000001AAA';
  const view = `https://x.lightning.force.com/lightning/r/Account/${id}/view`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<div role="dialog"><button>Save</button></div>' }));
  const f = { scope: page.getByRole('dialog'), s: { page, tokenUserId: me }, model: { fields: [], objectApiName: 'Account' }, recordId: id };
  const leave = () => page.evaluate(() => document.querySelector('button').addEventListener('click', () => { history.pushState({}, '', '/lightning/o/Account/home'); document.querySelector('[role=dialog]').remove(); }));
  await page.goto(view);
  await leave();
  stamps = ['2026-11-12T06:04:37.000+0000', '2026-11-12T06:04:54.000+0000'];
  assert.equal((await form.save(f)).outcome, 'saved');
  assert.deepEqual(reads[0], [`/ui-api/records/${id}?fields=Account.SystemModstamp,Account.LastModifiedById`, 'admin']);
  await page.goto(view);
  await leave();
  stamps = ['2026-11-12T06:04:54.000+0000', '2026-11-12T06:04:54.000+0000'];
  await assert.rejects(form.save(f), (e) => e.code === 'SAVE_UNCONFIRMED' && e.evidence.modstamp.after.at === e.evidence.modstamp.before.at && /did not move$/.test(e.message));
  // Arm W: the Save never reached the server, and another user's write in the window moved the stamp.
  await page.goto(view);
  await leave();
  stamps = ['2026-11-12T06:04:54.000+0000', '2026-11-12T06:04:58.000+0000'];
  by = '005000000000002AAA';
  await assert.rejects(form.save(f), (e) => e.code === 'SAVE_UNCONFIRMED' && e.evidence.modstamp.runsAs === me);
});

// No org: a left edit is saved only when the record holds each value the form set, compared by kind; a kind not
// compared, and a value the record held before, are named in values.notChecked, never passed in silence.
test('an edit-save that leaves the record checks each stored value against the one typed, no org', { timeout: 70_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const api = require('../src/api');
  const real = api.call;
  t.after(() => { api.call = real; });
  const me = '005000000000001AAA';
  const acct = '001000000000009AAA';
  const old = { Phone: '555-0100', Kind__c: 'Fruit', Account__c: null, At__c: null, Start__c: null, Count__c: 5, Tags__c: 'Alpha', Body__c: '<p>a</p>', Done__c: false };
  const typed = { Phone: '555-0108', Kind__c: 'Tool', Account__c: 'Acme', At__c: '2026-12-31T17:30:00Z', Start__c: '14:30', Count__c: '7.50', Tags__c: 'Beta;Alpha', Body__c: 'b', Done__c: false };
  const saved = { Phone: '555-0108', Kind__c: 'TOOL', Account__c: acct, At__c: '2026-12-31T17:30:00.000Z', Start__c: '14:30:00.000Z', Count__c: 7.5, Tags__c: 'Alpha;Beta', Body__c: '<p>b</p>', Done__c: false };
  const kinds = { Phone: 'Phone', Kind__c: 'Picklist', Account__c: 'Reference', At__c: 'DateTime', Start__c: 'Time', Count__c: 'Double', Tags__c: 'MultiPicklist', Body__c: 'TextArea', Done__c: 'Boolean' };
  let rows = [];
  const rec = (at, values) => ({ fields: { SystemModstamp: { value: at }, LastModifiedById: { value: me }, Account__r: { displayValue: values.Account__c ? 'Acme' : null },
    ...Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { value: v, displayValue: k === 'Kind__c' ? 'Tool' : null }])) } });
  api.call = async (s, path) => (path.includes('object-info') ? { fields: { Account__c: { relationshipName: 'Account__r' } } } : rows.shift());
  const page = await localPage(t);
  const id = '001000000000001AAA';
  const view = `https://x.lightning.force.com/lightning/r/Account/${id}/view`;
  // The form's boxes as they show the typed values, each label its field's name less __c.
  const boxes = `<input aria-label="Phone" value="555-0108"><div role="combobox" aria-label="Kind">Tool</div><input role="combobox" aria-label="Account" value="Acme">
    <div role="group" aria-label="At"><input aria-label="Date" value="12/31/2026"><input role="combobox" aria-label="Time" value="5:30 PM"></div><input role="combobox" aria-label="Start" value="2:30 PM">
    <lightning-input><input role="spinbutton" aria-label="Count" value="7.50"></lightning-input><script>document.querySelector('lightning-input').value = '7.50'</script><div role="group" aria-label="Tags"><div role="listbox" aria-label="Chosen"><div role="option">Beta</div><div role="option">Alpha</div></div></div>
    <div role="textbox" contenteditable aria-label="Body">b</div><input type="checkbox" aria-label="Done">`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<div role="dialog">${boxes}<button>Save</button></div>` }));
  const shown = { Phone: '555-0108', Kind__c: 'Tool', Account__c: 'Acme', At__c: '12/31/2026 5:30 PM', Start__c: '2:30 PM', Count__c: '7.50', Tags__c: 'Alpha;Beta', Body__c: 'b', Done__c: 'false' };
  const set = Object.fromEntries(Object.entries(typed).map(([k, value]) => [k, { value, kind: kinds[k], rich: k === 'Body__c', shown: shown[k] }]));
  const fields = Object.keys(typed).map((apiName) => ({ apiName, label: apiName.replace(/__c$/, ''), dataType: kinds[apiName], editable: true }));
  const f = { scope: page.getByRole('dialog'), s: { page, tokenUserId: me }, model: { fields, objectApiName: 'Account' }, recordId: id, set };
  const leave = async () => { await page.goto(view); await page.evaluate(() => document.querySelector('button').addEventListener('click', () => { history.pushState({}, '', '/lightning/o/Account/home'); document.querySelector('[role=dialog]').remove(); })); };
  await leave();
  rows = [rec('2026-11-12T06:04:37.000+0000', old), rec('2026-11-12T06:04:54.000+0000', saved)];
  const ok = await form.save(f);
  assert.equal(ok.outcome, 'saved');
  assert.deepEqual(ok.values.checked.sort(), ['Account__c', 'At__c', 'Count__c', 'Kind__c', 'Phone', 'Start__c', 'Tags__c']);
  assert.deepEqual(ok.values.notChecked, [{ apiName: 'Body__c', why: 'rich text is stored as HTML' }, { apiName: 'Done__c', why: 'the record held this value before the save, so it proves nothing' }]);
  // Arm W: the stamp moved by the form's user (its other session or a flow), but the record never took the typed Phone.
  await leave();
  rows = [rec('2026-11-12T06:04:54.000+0000', old), rec('2026-11-12T06:04:58.000+0000', { ...saved, Phone: '555-0100' })];
  await assert.rejects(form.save(f), (e) => e.code === 'SAVE_UNCONFIRMED' && JSON.stringify(e.evidence.values.mismatched) === '[{"apiName":"Phone","typed":"555-0108","stored":"555-0100"}]' && e.evidence.object === 'Account');
});

// No org: the value checked is the one the form holds at Save, not the one typed earlier: a box typed again, a dependent
// picklist its controller reset. A box the form no longer shows is named, and a record that holds the old value still fails.
test('a left edit is checked against what the form holds at Save, no org', { timeout: 120_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const api = require('../src/api');
  const real = api.call;
  t.after(() => { api.call = real; });
  const me = '005000000000001AAA';
  let rows = [];
  const rec = (at, values) => ({ fields: { SystemModstamp: { value: at }, LastModifiedById: { value: me }, ...Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { value: v, displayValue: null }])) } });
  api.call = async () => rows.shift();
  const page = await localPage(t);
  const id = '001000000000001AAA';
  const view = `https://x.lightning.force.com/lightning/r/Account/${id}/view`;
  let body = '';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<div role="dialog">${body}<button>Save</button></div>` }));
  const fields = [['Phone', 'Phone', 'Phone'], ['Detail__c', 'Detail', 'Picklist'], ['Due__c', 'Due', 'Date']].map(([apiName, label, dataType]) => ({ apiName, label, dataType, editable: true }));
  const set = { Phone: { value: '555-0301', kind: 'Phone', rich: false, shown: '555-0301' }, Detail__c: { value: 'Pear', kind: 'Picklist', rich: false, shown: 'Pear' }, Due__c: { value: '2026-12-31', kind: 'Date', rich: false, shown: '12/31/2026' } };
  const f = { scope: page.getByRole('dialog'), s: { page, tokenUserId: me }, model: { fields, objectApiName: 'Account' }, recordId: id, set };
  const leave = async () => { await page.goto(view); await page.evaluate(() => document.querySelector('button:last-child').addEventListener('click', () => { history.pushState({}, '', '/lightning/o/Account/home'); document.querySelector('[role=dialog]').remove(); })); };
  const old = { Phone: '555-0000', Detail__c: 'Apple', Due__c: null };
  // Phone typed again (sf_fill), Detail reset by its controller, Due's box shows another date: the record holds the form's.
  body = '<input aria-label="Phone" value="555-0302"><button role="combobox" aria-label="Detail">--None--</button><input aria-label="Due" value="1/2/2027">';
  await leave();
  rows = [rec('2026-11-12T06:04:37.000+0000', old), rec('2026-11-12T06:04:54.000+0000', { Phone: '555-0302', Detail__c: null, Due__c: '2027-01-02' })];
  const ok = await form.save(f);
  assert.deepEqual(ok.values.checked, ['Phone', 'Detail__c']);
  assert.deepEqual(ok.values.notChecked, [{ apiName: 'Due__c', why: 'the form showed "1/2/2027" at Save, not the value set' }]);
  // The record kept the earlier typed Phone, not the one the form held: a mismatch. A box gone from the form is named.
  body = '<input aria-label="Phone" value="555-0302"><button role="combobox" aria-label="Detail">Pear</button>';
  await leave();
  rows = [rec('2026-11-12T06:04:54.000+0000', old), rec('2026-11-12T06:04:58.000+0000', { Phone: '555-0301', Detail__c: 'Pear', Due__c: null })];
  await assert.rejects(form.save(f), (e) => e.code === 'SAVE_UNCONFIRMED' && JSON.stringify(e.evidence.values.mismatched) === '[{"apiName":"Phone","typed":"555-0302","stored":"555-0301"}]'
    && e.evidence.values.notChecked.some((n) => n.apiName === 'Due__c' && /no longer showed it/.test(n.why)));
  // An emptied Date box holds nothing; a rich box typed with sf_fill is rich; a box whose read throws at Save is named.
  body = `<input aria-label="Due" value=""><div role="textbox" contenteditable aria-label="Body">b</div><lightning-input><input role="spinbutton" aria-label="Count" value="7"></lightning-input>
    <script>Object.defineProperty(document.querySelector('lightning-input'), 'value', { get() { throw new Error('detached'); } });</script>`;
  fields.push({ apiName: 'Body__c', label: 'Body', dataType: 'TextArea', editable: true }, { apiName: 'Count__c', label: 'Count', dataType: 'Double', editable: true });
  f.set = { Due__c: set.Due__c, Count__c: { value: '7', kind: 'Double', rich: false, shown: '7' } };
  form.filled(f, 'Body', 'b');
  await leave();
  rows = [rec('2026-11-12T06:04:58.000+0000', { Due__c: '2026-12-31', Body__c: '<p>a</p>', Count__c: 5 }), rec('2026-11-12T06:05:09.000+0000', { Due__c: null, Body__c: '<p>b</p>', Count__c: 7 })];
  const more = await form.save(f);
  assert.deepEqual(more.values.checked, ['Due__c']);
  assert.deepEqual(more.values.notChecked, [{ apiName: 'Count__c', why: 'the form no longer showed it at Save, so what it saved is not known' }, { apiName: 'Body__c', why: 'rich text is stored as HTML' }]);
});

// No org: a number box that blurs shows display text ($1,500.50, 35%, 1,235) and its lightning-input host the number,
// as on sfui-s4-flow; the host's number is the one checked. A number box with no host is named, never compared as text.
test('a left edit checks a blurred number box by its number, not its display text, no org', { timeout: 240_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const api = require('../src/api');
  const real = api.call;
  t.after(() => { api.call = real; });
  const me = '005000000000001AAA';
  let rows = [];
  const rec = (at, values) => ({ fields: { SystemModstamp: { value: at }, LastModifiedById: { value: me }, ...Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { value: v, displayValue: null }])) } });
  api.call = async () => rows.shift();
  const page = await localPage(t);
  const id = '006000000000001AAA';
  const view = `https://x.lightning.force.com/lightning/r/Opportunity/${id}/view`;
  const num = (label, fmt, v) => `<lightning-input data-fmt="${fmt}"><input role="spinbutton" aria-label="${label}" data-v="${v}"></lightning-input>`;
  const script = `<script>const F = { cur: { style: 'currency', currency: 'USD' }, dec: { maximumFractionDigits: 0 } };
    const show = (h) => (h.dataset.fmt === 'pct' ? h.value + '%' : new Intl.NumberFormat('en-US', F[h.dataset.fmt]).format(+h.value));
    for (const h of document.querySelectorAll('lightning-input')) { const i = h.querySelector('input'); h.value = i.dataset.v; i.value = show(h);
      i.onfocus = () => { i.value = h.value; }; i.oninput = () => { h.value = i.value; }; i.onblur = () => { i.value = show(h); }; }</script>`;
  const body = `${num('Amount', 'cur', '500')}${num('Probability', 'pct', '10')}${num('Count', 'dec', '5')}<input aria-label="Name" value="old"><input role="spinbutton" aria-label="Bare" value="1">`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<div role="dialog">${body}<button>Save</button></div>${script}` }));
  const fields = [['Amount', 'Currency'], ['Probability', 'Percent'], ['Count__c', 'Double'], ['Name', 'String'], ['Bare__c', 'Double']].map(([apiName, dataType]) => ({ apiName, label: apiName.replace(/__c$/, ''), dataType, editable: true }));
  const f = { scope: page.getByRole('dialog'), s: { page, tokenUserId: me }, model: { fields, objectApiName: 'Opportunity' }, recordId: id };
  const old = { Amount: 500, Probability: 10, Count__c: 5, Name: 'old', Bare__c: 1 };
  let at = 0;
  let shown; // the number boxes' text at Save
  const stamp = () => `2026-11-13T06:00:${String(at++).padStart(2, '0')}.000+0000`;
  const run = async (values, after, stored, was = old) => {
    f.set = {};
    await page.goto(view);
    await page.evaluate(() => document.querySelector('button').addEventListener('click', () => { history.pushState({}, '', '/lightning/o/Opportunity/home'); document.querySelector('[role=dialog]').remove(); }));
    await form.setFields(f, values); // the last field set blurs the number boxes before it
    if (after) await page.evaluate(after);
    shown = await page.locator('lightning-input input').evaluateAll((els) => els.map((e) => e.value));
    rows = [rec(stamp(), was), rec(stamp(), { ...was, ...stored })];
    return form.save(f);
  };
  // The gate's m-opp, m-probe, m-neg: each save wrote, each box shows display text at Save.
  assert.deepEqual((await run({ Probability: '35', Amount: '1500.5', Name: 'm' }, null, { Probability: 35, Amount: 1500.5, Name: 'm' })).values.checked.sort(), ['Amount', 'Name', 'Probability']);
  assert.deepEqual(shown, ['$1,500.50', '35%', '5']);
  assert.deepEqual((await run({ Count__c: '1234.5', Name: 'p' }, null, { Count__c: 1234.5, Name: 'p' })).values.checked.sort(), ['Count__c', 'Name']);
  assert.equal(shown[2], '1,235');
  assert.deepEqual((await run({ Amount: '-250', Name: 'n' }, null, { Amount: -250, Name: 'n' })).values.checked.sort(), ['Amount', 'Name']);
  assert.equal(shown[0], '-$250.00');
  // stage-pct: the form resets Probability itself after it was set (a Stage change), so the record holds the form's 10.
  const reset = () => { const h = document.querySelectorAll('lightning-input')[1]; h.value = '10'; h.querySelector('input').value = '10%'; };
  assert.deepEqual((await run({ Probability: '45', Name: 's' }, reset, { Probability: 10, Name: 's' }, { ...old, Probability: 35 })).values.checked.sort(), ['Name', 'Probability']);
  assert.equal(shown[1], '10%');
  // Controls: a record that holds another number is mismatched with the form's number; a box with no host is named.
  await assert.rejects(run({ Amount: '1500.5', Name: 'c' }, null, { Amount: 1500, Name: 'c' }), (e) => e.code === 'SAVE_UNCONFIRMED' && JSON.stringify(e.evidence.values.mismatched) === '[{"apiName":"Amount","typed":"1500.5","stored":1500}]');
  assert.deepEqual((await run({ Bare__c: '2', Name: 'b' }, null, { Bare__c: 2, Name: 'b' })).values.notChecked, [{ apiName: 'Bare__c', why: 'its box gave no number at Save, only display text' }]);
});

// No org: a box typed with sf_fill is checked like one sf_set_fields set (arm W: the Save never wrote, the same user's
// write moved the stamp); a left save with no field set is saved on the stamp but says so, never an empty values.
test('a left edit checks a field typed with sf_fill, and names a save with nothing to compare, no org', { timeout: 240_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const api = require('../src/api');
  const real = api.call;
  t.after(() => { api.call = real; });
  const me = '005000000000001AAA';
  let rows = [];
  const rec = (at, Phone) => ({ fields: { SystemModstamp: { value: at }, LastModifiedById: { value: me }, Phone: { value: Phone, displayValue: null } } });
  api.call = async () => rows.shift();
  const page = await localPage(t);
  const id = '001000000000001AAA';
  const view = `https://x.lightning.force.com/lightning/r/Account/${id}/view`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<div role="dialog"><input aria-label="Phone" value="555-0302"><button>Save</button></div>' }));
  const fields = [{ apiName: 'Phone', label: 'Phone', dataType: 'Phone', editable: true }, { apiName: 'Fax', label: 'Fax', dataType: 'Phone', editable: true }, { apiName: 'Other__c', label: 'Fax', dataType: 'Phone', editable: true }];
  const f = { scope: page.getByRole('dialog'), s: { page, tokenUserId: me }, model: { fields, objectApiName: 'Account' }, recordId: id };
  const leave = async () => { await page.goto(view); await page.evaluate(() => document.querySelector('button').addEventListener('click', () => { history.pushState({}, '', '/lightning/o/Account/home'); document.querySelector('[role=dialog]').remove(); })); };
  await leave();
  rows = [rec('2026-11-12T06:04:37.000+0000', '555-0000'), rec('2026-11-12T06:04:54.000+0000', '555-0000')];
  const bare = await form.save(f);
  assert.equal(bare.outcome, 'saved');
  assert.deepEqual(bare.values, { checked: [], mismatched: [], notChecked: [{ why: 'no field was set through sf_set_fields or sf_fill, so only the stamp and its writer confirm it' }] });
  form.filled(f, 'Fax', '555-0900'); // two fields share the label: neither is guessed
  form.filled(f, 'Phone', '555-0302');
  await leave();
  rows = [rec('2026-11-12T06:04:54.000+0000', '555-0000'), rec('2026-11-12T06:04:58.000+0000', '555-0000')];
  await assert.rejects(form.save(f), (e) => e.code === 'SAVE_UNCONFIRMED' && JSON.stringify(e.evidence.values.mismatched) === '[{"apiName":"Phone","typed":"555-0302","stored":"555-0000"}]'
    && JSON.stringify(e.evidence.values.notChecked) === JSON.stringify([{ label: 'Fax', why: 'sf_fill typed into "Fax", which names more than one editable field of the form' }]));
  assert.deepEqual(Object.keys(f.set), ['Phone']);
  await leave();
  rows = [rec('2026-11-12T06:04:58.000+0000', '555-0000'), rec('2026-11-12T06:05:09.000+0000', '555-0302')];
  assert.deepEqual((await form.save(f)).values.checked, ['Phone']); // control: the record took it
  // Another user wrote last and the record holds the form's Phone: unconfirmed, saying so, with by and values.
  delete f.unmatched; // the Fax note would leave a field unchecked, which is the other message
  const other = '005000000000002AAA';
  await leave();
  rows = [rec('2026-11-12T06:05:09.000+0000', '555-0000'), { fields: { ...rec('2026-11-12T06:05:20.000+0000', '555-0302').fields, LastModifiedById: { value: other } } }];
  await assert.rejects(form.save(f), (e) => e.code === 'SAVE_UNCONFIRMED' && e.evidence.by === other && JSON.stringify(e.evidence.values.checked) === '["Phone"]'
    && e.message.endsWith(`the record holds the values the form set, but ${other} wrote it last, so this save cannot be told from theirs`));
});

// No org: an sf_fill label that names no editable field of the form, or several, is named at the save, and the
// save is not called one with nothing set.
test('an sf_fill label that names no one form field is named in notChecked, no org', () => {
  const fields = [['Fax', 'Fax', true], ['Other__c', 'Fax', true], ['Phone', 'Phone', false]].map(([apiName, label, editable]) => ({ apiName, label, dataType: 'Phone', editable }));
  const f = { model: { fields } };
  form.filled(f, 'Fax', '555-0900');
  form.filled(f, 'Phone', '555-0901');
  assert.equal(f.set, undefined);
  assert.deepEqual(form.valueCheck({}, { fields: {} }, { fields: {} }, f.unmatched).notChecked, [
    { label: 'Fax', why: 'sf_fill typed into "Fax", which names more than one editable field of the form' },
    { label: 'Phone', why: 'sf_fill typed into "Phone", which names no editable field of the form' }]);
});

// No org: a record read that never answers is cut at 5 s, so the Save is still clicked; a left edit is then
// SAVE_UNCONFIRMED, and modstamp.unread says why each read came back null.
test('a record read that hangs or fails leaves a left edit unconfirmed, with why, no org', { timeout: 110_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const { SfUiError } = require('../src/errors');
  const api = require('../src/api');
  const real = api.call;
  t.after(() => { api.call = real; });
  const page = await localPage(t);
  const id = '001000000000001AAA';
  const view = `https://x.lightning.force.com/lightning/r/Account/${id}/view`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<div role="dialog"><button>Save</button></div>' }));
  const f = { scope: page.getByRole('dialog'), s: { page, tokenUserId: '005000000000001AAA' }, model: { fields: [], objectApiName: 'Account' }, recordId: id };
  const leave = async () => { await page.goto(view); await page.evaluate(() => document.querySelector('button').addEventListener('click', () => { window.clicked = true; history.pushState({}, '', '/lightning/o/Account/home'); document.querySelector('[role=dialog]').remove(); })); };
  let aborted = 0; // answers late, unless the bound aborts it, so a missing bound fails here, not at the test timeout
  api.call = (s, p, o) => new Promise((ok) => { const late = setTimeout(ok, 30_000, {}); o.signal?.addEventListener('abort', () => { aborted++; clearTimeout(late); ok({}); }); });
  await leave();
  const t0 = Date.now();
  await assert.rejects(form.save(f), (e) => e.code === 'SAVE_UNCONFIRMED' && /^TIMEOUT: no answer in 5000 ms$/.test(e.evidence.modstamp.unread[0]) && /could not be read before the Save/.test(e.message));
  assert.ok(Date.now() - t0 < 25_000, `took ${Date.now() - t0} ms`);
  assert.equal(aborted, 1, 'the timed-out request is cancelled, not left open');
  api.call = async () => { throw new SfUiError('API_ERROR', 'GET as admin answered 401 INVALID_SESSION_ID'); };
  await leave();
  await assert.rejects(form.save(f), (e) => e.code === 'SAVE_UNCONFIRMED' && e.evidence.modstamp.unread[0] === 'API_ERROR: GET as admin answered 401 INVALID_SESSION_ID');
  let n = 0; // the read before the click answers, the one after it fails
  api.call = async () => { if (n++) throw new SfUiError('API_ERROR', 'GET as admin answered 503'); return { fields: { SystemModstamp: { value: '2026-11-12T06:04:37.000+0000' }, LastModifiedById: { value: '005000000000001AAA' } } }; };
  await leave();
  await assert.rejects(form.save(f), (e) => e.code === 'SAVE_UNCONFIRMED' && e.evidence.modstamp.after === null && e.evidence.modstamp.before.at === '2026-11-12T06:04:37.000+0000'
    && /could not be read after the Save/.test(e.message) && !/did not move/.test(e.message));
});

// No org: a save that stays on its record names the fields it set when the record held each value before and after it, so
// the save proves nothing. A value the org rounds, a second box clicked, or a record that moved is a change or not known.
test('an edit-save that changes no value says so, and one that changes a value does not, no org', { timeout: 120_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const api = require('../src/api');
  const real = api.call;
  t.after(() => { api.call = real; });
  const me = '005000000000001AAA';
  let rows = [];
  let asked = 0;
  const rec = (values) => ({ fields: { SystemModstamp: { value: `2026-12-28T06:04:${10 + asked}.000+0000` }, LastModifiedById: { value: me }, ...Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { value: v, displayValue: null }])) } });
  api.call = async (s, path) => { if (path.includes('object-info')) return { fields: {} }; asked += 1; const row = rows.shift(); if (!row) throw new Error('read failed'); return rec(row); };
  const page = await localPage(t);
  const id = '001000000000001AAA';
  const body = '<input aria-label="Phone" value="555-0301"><lightning-input><input role="spinbutton" aria-label="Count" value="7.505"></lightning-input><input role="combobox" aria-label="Owner"><script>document.querySelector("lightning-input").value = "7.505"</script>';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<div role="dialog">${body}<button>Save</button></div>` }));
  const fields = [{ apiName: 'Phone', label: 'Phone', dataType: 'Phone', editable: true }, { apiName: 'Count__c', label: 'Count', dataType: 'Double', scale: 2, editable: true }, { apiName: 'Owner__c', label: 'Owner', dataType: 'Reference', editable: true }];
  const phone = { Phone: { value: '555-0301', kind: 'Phone', rich: false, shown: '555-0301' } };
  const count = { Count__c: { value: '7.505', kind: 'Double', rich: false, shown: '7.505' } };
  const waitForURL = page.waitForURL.bind(page);
  const save = async (set, before, after, { leave = false, ...more } = {}) => {
    // A page that left never comes back, so the 15 s wait for its URL can only run out: here it does so in 0.5 s.
    page.waitForURL = (url, o) => waitForURL(url, leave ? { ...o, timeout: 500 } : o);
    await page.goto(`https://x.lightning.force.com/lightning/r/Account/${id}/view`);
    await page.evaluate((to) => document.querySelector('button').addEventListener('click', () => { if (to) history.pushState({}, '', '/lightning/o/Account/home'); document.querySelector('[role=dialog]').remove(); }), leave);
    [rows, asked] = [[before, after], 0];
    const r = await form.save({ scope: page.getByRole('dialog'), s: { page, tokenUserId: me }, model: { fields, objectApiName: 'Account' }, recordId: id, set, ...more });
    return [r.outcome, r.unchanged, asked];
  };
  const [held, old] = [{ Phone: '555-0301', Count__c: 7.5 }, { Phone: '555-0100', Count__c: 5 }];
  assert.deepEqual(await save(phone, held, held), ['saved', ['Phone'], 2]);
  assert.deepEqual(await save(phone, old, held), ['saved', undefined, 1], 'control: a value that changed, which costs no second read');
  assert.deepEqual(await save({ ...phone, ...count }, { ...held, Count__c: 5 }, { ...held, Count__c: 7.51 }), ['saved', undefined, 1], 'one field of two changed');
  assert.deepEqual(await save(count, held, { ...held, Count__c: 7.51 }), ['saved', undefined, 2], 'the org rounded the typed 7.505 to a value it did not hold');
  assert.deepEqual(await save(phone, held, held, { touched: true }), ['saved', undefined, 1], 'a click can have changed a box this form does not track');
  assert.deepEqual(await save(phone, held, held, { unmatched: [{ label: 'Fax', why: 'x' }] }), ['saved', undefined, 1], 'an sf_fill that matched no one field can have changed it');
  assert.deepEqual(await save({}, held, held), ['saved', undefined, 1], 'a save with no field set is not known to change nothing');
  assert.deepEqual(await save(phone, null, held), ['saved', undefined, 1], 'the read before the save failed');
  assert.deepEqual(await save(phone, held, null), ['saved', undefined, 2], 'the read after the save failed');
  // The two other ways an edit ends saved read the record back already: a page that left it, and a cleared lookup.
  assert.deepEqual((await save(phone, held, held, { leave: true })).slice(0, 2), ['saved', ['Phone']]);
  assert.deepEqual((await save({ ...phone, ...count }, { ...held, Count__c: 5 }, { ...held, Count__c: 7.51 }, { leave: true })).slice(0, 2), ['saved', undefined], 'control: one field of two changed');
  const clear = { Owner__c: { value: '', kind: 'Reference', rich: false, shown: '', confirm: true } };
  assert.deepEqual((await save(clear, { Owner__c: null }, { Owner__c: null })).slice(0, 2), ['saved', ['Owner__c']]);
  assert.deepEqual((await save(clear, { Owner__c: me }, { Owner__c: null })).slice(0, 2), ['saved', undefined], 'control: the lookup held a record');
});
