'use strict';

// form.editRecord, setFields and save on a real Account. The blocked save (required name cleared) is the
// control that proves save can come out red; the good save flips Rating so the value must actually change.

const test = require('node:test');
const assert = require('node:assert/strict');
const { session, discover, form, api, nav, act, modal } = require('..');
const { auth, env, skip, account, probe, stamp, startSession } = require('./helpers');
const { SfUiError } = require('../src/errors');
const { AURA_REMOVE, auraLookup, auraRow } = require('./form-pages');

test('form', { skip, timeout: 300_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const record = await account(s, t);
  const rating = async () => (await api.call(s, `/ui-api/records/${record}?fields=Account.Rating`)).fields.Rating.value;

  await t.test('editRecord opens the form with every editable model field present', async () => {
    const f = await form.editRecord(s, record);
    assert.deepEqual(f.missing, []);
    assert.ok(f.model.fields.filter((x) => x.editable).length > 10);
    await form.cancel(f);
  });

  await t.test('setFields refuses a field that is not on the form', async () => {
    const f = await form.editRecord(s, record);
    await assert.rejects(form.setFields(f, { NoSuchField__c: 'x' }), { code: 'FIELD_NOT_ON_FORM' });
    await form.cancel(f);
  });

  // The standard form sets maxlength (Account Number, 40), so a longer value lands cut, and the read-back says so.
  await t.test('setFields refuses a value the form cut to its maxlength', async () => {
    const f = await form.editRecord(s, record);
    await assert.rejects(form.setFields(f, { AccountNumber: 'A'.repeat(50) }), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.got === 'A'.repeat(40));
    await form.cancel(f);
  });

  // An address is one layout item: its pencil is "Edit Billing Address", not the part's label.
  await t.test('editInline reaches a part of a compound field through the item\'s pencil', async () => {
    const f = await form.editInline(s, record, 'BillingCity');
    const city = `Lyon ${Date.now() % 1000}`;
    await form.setFields(f, { BillingCity: city });
    assert.equal((await form.save(f)).outcome, 'saved');
    assert.equal((await api.call(s, `/ui-api/records/${record}?fields=Account.BillingCity`)).fields.BillingCity.value, city);
  });

  // Any navigation closes the dialog; the form object must say so instead of filling nothing for 30 s.
  await t.test('setFields and save on a form that navigation closed throw FORM_CLOSED at once', async () => {
    const f = await form.editRecord(s, record);
    await nav.openRecord(s, record);
    const started = Date.now();
    await assert.rejects(form.setFields(f, { Phone: '1' }), { code: 'FORM_CLOSED' });
    await assert.rejects(form.save(f), { code: 'FORM_CLOSED' });
    await form.cancel(f); // nothing left to cancel: returns at once
    assert.ok(Date.now() - started < 10_000, `took ${Date.now() - started} ms`);
  });

  await t.test('save reports a blocked save with the field and its message', async () => {
    const f = await form.editRecord(s, record);
    await form.setFields(f, { Name: '' });
    const r = await form.save(f);
    assert.equal(r.outcome, 'blocked');
    const nameError = r.fieldErrors.find((e) => e.apiName === 'Name');
    assert.ok(nameError, JSON.stringify(r.fieldErrors));
    assert.match(nameError.message, /Complete this field/);
    await form.cancel(f);
  });

  await t.test('save stores a picklist and a text value and reports the success toast', async () => {
    const next = (await rating()) === 'Hot' ? 'Warm' : 'Hot';
    const phone = `+1 555 ${String(Date.now()).slice(-7)}`;
    const f = await form.editRecord(s, record);
    await form.setFields(f, { Rating: next, Phone: phone });
    const r = await form.save(f);
    assert.equal(r.outcome, 'saved', JSON.stringify(r));
    assert.equal(r.toasts.at(-1).type, 'success');
    assert.equal(await rating(), next);
    assert.equal((await api.call(s, `/ui-api/records/${record}?fields=Account.Phone`)).fields.Phone.value, phone);
  });

  // Two tabs of one user: the stale save opens Salesforce's own conflict dialog, which also has a Save button.
  await t.test('a save that another save overtook reports conflict instead of throwing', async () => {
    const id = await probe(s, t, { Count__c: 1 });
    const other = await startSession(t, auth(env.org));
    const [mine, theirs] = [await form.editRecord(s, id), await form.editRecord(other, id)];
    await form.setFields(theirs, { Count__c: 8 });
    assert.equal((await form.save(theirs)).outcome, 'saved');
    await form.setFields(mine, { Count__c: 9 });
    const r = await form.save(mine);
    assert.equal(r.outcome, 'conflict', JSON.stringify(r).slice(0, 500));
    assert.match(r.snapshot, /values to keep/i);
    const count = async () => (await api.call(s, `/ui-api/records/${id}?fields=SfUiProbe__c.Count__c`)).fields.Count__c.value;
    assert.equal(await count(), 8, 'the stale save wrote nothing');
    // The way sf_save's description gives: Save in that dialog keeps Your Value. The edit dialog is no dialog while it
    // shows (measured on sfui-s4-map), so the wait is on the conflict dialog.
    await act.click(await modal.find(s), { name: 'Save' });
    await s.page.getByRole('dialog', { name: 'Choose values to keep' }).waitFor({ state: 'hidden', timeout: 15_000 });
    assert.equal(await count(), 9);
  });

  // A create's success toast can fire while its new record page loads, after the dialog has closed.
  await t.test('save after createRecord reports the create\'s success toast', async () => {
    const f = await form.createRecord(s, 'SfUiProbe__c');
    await form.setFields(f, { Name: `sfui toast ${stamp()}`, Tags__c: 'Beta' });
    const r = await form.save(f);
    assert.equal(r.outcome, 'saved', JSON.stringify(r));
    t.after(() => api.call(s, `/sobjects/SfUiProbe__c/${r.recordId}`, { method: 'DELETE', as: 'admin' }));
    assert.equal(r.toasts.at(-1)?.type, 'success', JSON.stringify(r.toasts));
  });

  // F-cascade-19: Save & New swaps a fresh New dialog in for the form, so cancel must not answer ok with it still up.
  await t.test('cancel after Save & New is FORM_CLOSED naming the New dialog still open', async () => {
    const f = await form.createRecord(s, 'SfUiProbe__c');
    const name = `BREAK fix sn ${stamp()}`;
    await form.setFields(f, { Name: name, Tags__c: 'Delta' });
    await f.scope.getByRole('button', { name: 'Save & New', exact: true }).click();
    await s.page.getByText(/was created/).first().waitFor({ timeout: 30_000 });
    t.after(async () => {
      const q = `SELECT Id FROM SfUiProbe__c WHERE Name = '${name}'`;
      for (const r of (await api.call(s, `/query?q=${encodeURIComponent(q)}`, { as: 'admin' })).records) await api.call(s, `/sobjects/SfUiProbe__c/${r.Id}`, { method: 'DELETE', as: 'admin' });
    });
    const next = s.page.getByRole('dialog').filter({ has: s.page.getByRole('button', { name: 'Save', exact: true }) });
    await next.first().waitFor({ timeout: 10_000 });
    await f.marked.first().waitFor({ state: 'detached', timeout: 15_000 }); // the old form lingers a moment: FORM_COVERED then
    await assert.rejects(form.cancel(f), (e) => e.code === 'FORM_CLOSED' && e.evidence.dialogs.some((d) => /^New /.test(d)));
    await next.first().getByRole('button', { name: 'Cancel', exact: true }).click();
    await next.first().waitFor({ state: 'hidden', timeout: 10_000 });
  });

  // The persona must hold the read-only probe permission set and not the full one, whatever the org had before.
  const persona = async (userId) => {
    const q = async (x) => (await api.call(s, `/query?q=${encodeURIComponent(x)}`, { as: 'admin' })).records;
    for (const a of await q(`SELECT Id FROM PermissionSetAssignment WHERE AssigneeId = '${userId}' AND PermissionSet.Name = 'SfUi_Probe'`)) {
      await api.call(s, `/sobjects/PermissionSetAssignment/${a.Id}`, { method: 'DELETE', as: 'admin' });
    }
    if (!(await q(`SELECT Id FROM PermissionSetAssignment WHERE AssigneeId = '${userId}' AND PermissionSet.Name = 'SfUi_Probe_Read'`)).length) {
      const [ps] = await q("SELECT Id FROM PermissionSet WHERE Name = 'SfUi_Probe_Read'");
      if (!ps) throw new Error('SfUi_Probe_Read is not deployed; deploy test/fixture first');
      await api.call(s, '/sobjects/PermissionSetAssignment', { method: 'POST', as: 'admin', body: { AssigneeId: userId, PermissionSetId: ps.Id } });
    }
  };

  // Last, because Login As switches the session: the persona holds SfUi_Probe_Read, so the page offers no Edit.
  await t.test('editRecord throws ACTION_NOT_AVAILABLE for a record the user can read but not edit', async () => {
    const readOnly = await probe(s, t);
    const target = await auth(env.user);
    const targetId = (await (await fetch(`${target.instanceUrl}/services/oauth2/userinfo`, { headers: { Authorization: `Bearer ${target.accessToken}` } })).json()).user_id;
    await persona(targetId);
    await session.loginAs(s, targetId);
    await nav.openRecord(s, readOnly); // the persona's first page load is not what the bound measures
    const started = Date.now();
    await assert.rejects(form.editRecord(s, readOnly), (e) => e.code === 'ACTION_NOT_AVAILABLE' && Array.isArray(e.evidence.seen));
    assert.ok(Date.now() - started < 20_000, `took ${Date.now() - started} ms`);
    // The same persona cannot create probes either: refused from object-info before any page is opened.
    const before = Date.now();
    await assert.rejects(form.createRecord(s, 'SfUiProbe__c'), (e) => e.code === 'ACTION_NOT_AVAILABLE');
    assert.ok(Date.now() - before < 10_000, `took ${Date.now() - before} ms`);
  });

  // As the persona: in German, Lightning's own controls carry German names, which sf-ui cannot find.
  await t.test('editRecord throws UNSUPPORTED_LANGUAGE for a user whose language is not English', async () => {
    const target = await auth(env.user);
    const targetId = (await (await fetch(`${target.instanceUrl}/services/oauth2/userinfo`, { headers: { Authorization: `Bearer ${target.accessToken}` } })).json()).user_id;
    const language = (LanguageLocaleKey) => api.call(s, `/sobjects/User/${targetId}`, { method: 'PATCH', as: 'admin', body: { LanguageLocaleKey } });
    await language('de');
    t.after(() => language('en_US'));
    // Its own Login As unless already that user (a Login As session cannot start another), so it stands alone.
    if ((await session.whoAmI(s)).slice(0, 15) !== targetId.slice(0, 15)) await session.loginAs(s, targetId);
    await assert.rejects(form.editRecord(s, record), (e) => e.code === 'UNSUPPORTED_LANGUAGE' && e.evidence.lang === 'de');
    await assert.rejects(require('..').assert.fieldValue(s, record, 'Rating', 'Warm', { via: 'ui' }), (e) => e.code === 'UNSUPPORTED_LANGUAGE');
    // A refused open leaves the page on the record, so lwc.scope's reuse of the open page must refuse too.
    assert.match(s.page.url(), new RegExp(record.slice(0, 15)));
    await assert.rejects(require('..').lwc.scope(s, record, 'sfUiProbe'), (e) => e.code === 'UNSUPPORTED_LANGUAGE');
  });
});

// No org: createRecord on an object with no record types presses New on the object home, and fails when the home has none.
// A Task page is Aura: its header counts the overflow (Edit sits behind "Show 22 more actions") and its inline edit
// and Subject (a ComboBox) differ from an Account's.
test('form on a Task', { skip, timeout: 600_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const { record: own } = require('./helpers');
  const task = await own(s, t, 'Task', { Subject: `L11 form task ${stamp()}` });
  const subject = async () => (await api.call(s, `/sobjects/Task/${task}`, { as: 'admin' })).Subject;

  await t.test('editRecord opens a Task\'s Edit from its overflow and saves its Subject', async () => {
    const f = await form.editRecord(s, task);
    const value = `L11 edited ${stamp()}`;
    await form.setFields(f, { Subject: value });
    assert.equal((await form.save(f)).outcome, 'saved');
    assert.equal(await subject(), value);
  });

  // Name and Related To are Aura lookups: an id is picked by the id its option's component holds, before setFields returns.
  await t.test('setFields sets a Task\'s Name and Related To by name, then Name by id', async () => {
    const st = stamp();
    const acct = await own(s, t, 'Account', { Name: `L11 acct ${st}` });
    const [c1, c2] = [await own(s, t, 'Contact', { LastName: `L11 contact ${st}`, AccountId: acct }), await own(s, t, 'Contact', { LastName: `L11 contact b ${st}`, AccountId: acct })];
    const stored = async () => { const r = await api.call(s, `/sobjects/Task/${task}`, { as: 'admin' }); return [r.WhoId, r.WhatId]; };
    let f = await form.editRecord(s, task);
    await form.setFields(f, { WhoId: `L11 contact ${st}`, WhatId: `L11 acct ${st}` });
    assert.equal((await form.save(f)).outcome, 'saved');
    assert.deepEqual(await stored(), [c1, acct]);
    f = await form.editRecord(s, task);
    await form.setFields(f, { WhoId: c2 });
    assert.equal(f.set.WhoId.confirm, true, 'an Aura pick by id: the save reads the stored id back');
    assert.equal((await form.save(f)).outcome, 'saved');
    assert.deepEqual(await stored(), [c2, acct]);
  });

  // The switcher: Name to a Lead (by id, then by name with objects), Related To to an Opportunity, on tasks of their own
  // (Salesforce refuses Related To on a task whose Name is a Lead).
  await t.test('setFields switches Name to Lead and Related To to Opportunity', async () => {
    const st = stamp();
    const acct = await own(s, t, 'Account', { Name: `L11 acct ${st}` });
    const [lead1, lead2] = [await own(s, t, 'Lead', { LastName: `L11 lead ${st}`, Company: 'L11 co' }), await own(s, t, 'Lead', { LastName: `L11 lead b ${st}`, Company: 'L11 co' })];
    const opp = await own(s, t, 'Opportunity', { Name: `L11 opp ${st}`, StageName: 'Prospecting', CloseDate: '2026-12-31', AccountId: acct });
    const [leadTask, oppTask] = [await own(s, t, 'Task', { Subject: `L11 lead task ${st}` }), await own(s, t, 'Task', { Subject: `L11 opp task ${st}` })];
    const read = async (id) => { const r = await api.call(s, `/sobjects/Task/${id}`, { as: 'admin' }); return [r.WhoId, r.WhatId]; };
    let f = await form.editRecord(s, leadTask);
    await form.setFields(f, { WhoId: lead1 });
    assert.equal((await form.save(f)).outcome, 'saved');
    assert.deepEqual(await read(leadTask), [lead1, null]);
    f = await form.editRecord(s, leadTask);
    await form.setFields(f, { WhoId: `L11 lead b ${st}` }, { objects: { WhoId: 'Lead' } });
    assert.equal((await form.save(f)).outcome, 'saved');
    assert.deepEqual(await read(leadTask), [lead2, null]);
    f = await form.editRecord(s, oppTask);
    await form.setFields(f, { WhatId: `L11 opp ${st}` }, { objects: { WhatId: 'Opportunity' } });
    assert.equal((await form.save(f)).outcome, 'saved');
    assert.deepEqual(await read(oppTask), [null, opp]);
  });

  await t.test('editInline edits a Task\'s Subject in its Aura detail panel', async () => {
    const f = await form.editInline(s, task, 'Subject');
    const value = `L11 inline ${stamp()}`;
    await form.setFields(f, { Subject: value });
    assert.equal((await form.save(f)).outcome, 'saved');
    assert.equal(await subject(), value);
  });

  // The delta-B's row 11: a Save click returns once it lands (38-43 ms with the save request held 7 s, sfui-s4-map),
  // so the 5 s click cap is never spent after it; a click that waited for the save would end TIMEOUT here.
  await t.test('a Save whose save request is held 7 s is saved, not TIMEOUT', async () => {
    const f = await form.editRecord(s, task);
    const value = `L11 held ${stamp()}`;
    await form.setFields(f, { Subject: value });
    let held = 0;
    const hold = async (route) => {
      if (!held && /saveRecord|RecordUi|updateRecord|save/i.test(decodeURIComponent(route.request().postData() || ''))) { held += 1; await new Promise((r) => { setTimeout(r, 7_000); }); }
      await route.continue().catch(() => {});
    };
    await s.page.route('**/aura?**', hold);
    try { assert.equal((await form.save(f)).outcome, 'saved'); } finally { await s.page.unroute('**/aura?**', hold); }
    assert.equal(held, 1, 'control: the save request was held');
    assert.equal(await subject(), value);
  });

  // Last, as it logs in as the platform user. Its rows are the admin's <a role=option>, but a record made seconds ago
  // is not searchable for it yet (none at 5 s, found at 42 s on sfui-s4-map), so the pick is retried until it shows.
  await t.test('setFields picks a Task\'s Name by name as the platform user', async () => {
    const st = stamp();
    const target = await auth(env.user);
    const userId = (await (await fetch(`${target.instanceUrl}/services/oauth2/userinfo`, { headers: { Authorization: `Bearer ${target.accessToken}` } })).json()).user_id;
    const acct = await own(s, t, 'Account', { Name: `L11 acct ${st}` });
    const con = await own(s, t, 'Contact', { LastName: `L11 user con ${st}`, AccountId: acct });
    const mine = await own(s, t, 'Task', { Subject: `L11 user task ${st}`, OwnerId: userId });
    await session.loginAs(s, userId);
    for (const end = Date.now() + 120_000; ;) {
      const f = await form.editRecord(s, mine);
      const e = await form.setFields(f, { WhoId: `L11 user con ${st}` }).then(() => null, (x) => x);
      if (!e) { assert.equal((await form.save(f)).outcome, 'saved'); break; }
      await form.cancel(f);
      if (e.code !== 'VALUE_NOT_FOUND' || Date.now() > end) throw e;
      await s.page.waitForTimeout(10_000);
    }
    assert.equal((await api.call(s, `/sobjects/Task/${mine}`, { as: 'admin' })).WhoId, con);
  });
});

test('createRecord presses New on the object home, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const s = { page, origin: 'http://127.0.0.1:1' }; // a goto to origin would fail: the form must come from the button
  t.mock.method(api, 'call', async () => ({ createable: true, recordTypeInfos: { master: { master: true, available: true, name: 'Master' } } }));
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ fields: [] }));
  await page.setContent(`<main><button id="n" onclick="document.body.insertAdjacentHTML('beforeend', '<div role=dialog><button>Save</button></div>')">New</button></main>`);
  const f = await form.createRecord(s, 'Plain__c');
  assert.equal(await page.getByRole('dialog').count(), 1, 'the dialog came from the New button');
  assert.deepEqual(f.missing, []);
});

// No org: a lookup that renders 300 ms after Save is waited for, not listed missing; a field that never renders is.
test('an inline edit of a compound field names its parts, no org', { timeout: 30_000 }, async (t) => {
  const part = (apiName, itemLabel) => ({ apiName, itemLabel, label: apiName });
  t.mock.method(nav, 'openRecord', async () => {});
  t.mock.method(discover, 'renderedPage', async () => null);
  t.mock.method(discover, 'formModel', async () => ({ source: 'pageLayout', fields: [part('BillingStreet', 'Billing Address'), part('BillingCity', 'Billing Address'), part('Phone', 'Phone')] }));
  await assert.rejects(form.editInline({}, '001000000000001AAA', 'BillingAddress'), (e) => e.code === 'FIELD_NOT_ON_FORM' && /name its parts, BillingStreet, BillingCity$/.test(e.message));
  await assert.rejects(form.editInline({}, '001000000000001AAA', 'Fax'), { code: 'FIELD_NOT_ON_FORM', message: "FIELD_NOT_ON_FORM: Fax is not on this user's form" }); // control
});

test('the form model waits briefly for a field that renders after Save, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  t.mock.method(api, 'call', async () => ({ createable: true, recordTypeInfos: {} }));
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ fields: [
    { apiName: 'Probe__c', label: 'Probe', dataType: 'Reference', editable: true },
    { apiName: 'Gone__c', label: 'Gone', dataType: 'String', editable: true }] }));
  const late = `setTimeout(() => document.querySelector('[role=dialog]').insertAdjacentHTML('afterbegin', '<input role=combobox aria-label=Probe>'), 300)`;
  await page.setContent(`<main><button onclick="document.body.insertAdjacentHTML('beforeend', '<div role=dialog><button>Save</button></div>'); ${late}">New</button></main>`);
  const f = await form.createRecord({ page }, 'Plain__c');
  assert.deepEqual(f.missing, ['Gone__c'], 'control: the field that never renders is still missing');
});

// No org: a home whose button is "New Task" presses it (no URL navigation); a home with no New button is ACTION_NOT_AVAILABLE.
test('createRecord presses New or New <label>, never opens by URL, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const s = { page, origin: 'http://127.0.0.1:1' }; // a goto to origin would fail: the form must come from the button
  const dialog = `onclick="document.body.insertAdjacentHTML('beforeend', '<div role=dialog><button>Save</button></div>')"`;
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ fields: [] }));
  t.mock.method(api, 'call', async () => ({ createable: true, label: 'Task', recordTypeInfos: { master: { master: true, available: true, name: 'Master' } } }));
  await page.setContent(`<main><button ${dialog}>New Task</button></main>`);
  await form.createRecord(s, 'Task', { timeout: 3_000 });
  assert.equal(await page.getByRole('dialog').count(), 1, 'the dialog came from the New Task button');
  await page.setContent(`<main><button ${dialog}>New Event</button></main>`);
  await assert.rejects(form.createRecord(s, 'Task', { timeout: 1_000 }), { code: 'ACTION_NOT_AVAILABLE' }); // another object's New is not this one's
  await page.setContent('<main><p>no button</p></main>');
  await assert.rejects(form.createRecord(s, 'Task', { timeout: 1_000 }), { code: 'ACTION_NOT_AVAILABLE' });
  assert.equal(page.url(), 'about:blank', 'the form was not opened by URL');
});

// No org: a home that shows both New and New <label> presses the exact New, with no strict-mode clash; a padded label still matches.
test('createRecord presses the exact New when New <label> shows too, and trims the label, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const s = { page, origin: 'http://127.0.0.1:1' };
  const by = (who) => `onclick="document.body.insertAdjacentHTML('beforeend', '<div role=dialog data-by=${who}><button>Save</button></div>')"`;
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ fields: [] }));
  const info = (label) => async () => ({ createable: true, label, recordTypeInfos: { master: { master: true, available: true, name: 'Master' } } });
  t.mock.method(api, 'call', info('Task'));
  await page.setContent(`<main><button ${by('label')}>New Task</button><button ${by('exact')}>New</button></main>`);
  await form.createRecord(s, 'Task', { timeout: 3_000 });
  assert.equal(await page.locator('[data-by=exact]').count(), 1, 'the exact New was pressed');
  assert.equal(await page.locator('[data-by=label]').count(), 0, 'not New Task');
  t.mock.method(api, 'call', info('Task '));
  await page.setContent(`<main><button ${by('label')}>New Task</button></main>`);
  await form.createRecord(s, 'Task', { timeout: 3_000 });
  assert.equal(await page.locator('[data-by=label]').count(), 1, 'a label with a trailing space still matches New Task');
});

// No org: several record types and none named is RECORD_TYPE_REQUIRED before any page opens; one or none presses New.
test('createRecord asks for a record type when the object has several, no org', { timeout: 30_000 }, async (t) => {
  const info = (...names) => ({ createable: true, recordTypeInfos: Object.fromEntries(names.map((n) => [n, { name: n, available: true, master: n === 'Master', recordTypeId: `012${n}` }])) });
  const opened = t.mock.method(nav, 'openList', async () => { throw new Error('opened the home'); });
  t.mock.method(api, 'call', async () => info('Master', 'Alpha', 'Beta'));
  await assert.rejects(form.createRecord({}, 'Typed__c'), (e) => e.code === 'RECORD_TYPE_REQUIRED' && e.evidence.recordTypes.join() === 'Alpha,Beta');
  assert.equal(opened.mock.callCount(), 0, 'refused before the home');
  t.mock.method(api, 'call', async () => info('Master', 'Alpha'));
  await assert.rejects(form.createRecord({}, 'Typed__c'), /opened the home/); // control: one type goes on to the home
});

// No org: a home that openList reports as a custom page is CUSTOM_HOME with its snapshot, and its own New is never pressed.
test('createRecord refuses a custom object home with its snapshot and presses nothing, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const s = { page, origin: 'http://127.0.0.1:1' };
  await page.setContent(`<main><h1>Thing Home</h1><button onclick="document.body.dataset.pressed = 1">New Thing</button></main>`);
  t.mock.method(nav, 'openList', async () => Object.assign(page.getByRole('main'), { customHome: true, warning: 'custom' }));
  t.mock.method(api, 'call', async () => ({ createable: true, label: 'Thing', recordTypeInfos: {} }));
  await assert.rejects(form.createRecord(s, 'ns__Thing__c', { timeout: 3_000 }), (e) => e.code === 'CUSTOM_HOME' && e.evidence.objectApiName === 'ns__Thing__c'
    && /Thing Home/.test(e.evidence.snapshot) && /sf_open_list, then use sf_click and sf_fill/.test(e.message) && 'url' in e.evidence);
  assert.equal(await page.evaluate(() => document.body.dataset.pressed), undefined, 'New Thing not pressed');
});

// No org: only a wait that ran out is "no New button"; two of them is a strict-mode clash the caller must see as it is.
// No org: the Task home (a split view) has no New button; New Task sits in its "Show 2 more actions" menu (measured on
// sfui-s4-flow, 2026-11-12). A menu without New is still ACTION_NOT_AVAILABLE.
test('createRecord takes New <label> from the home\'s overflow menu, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const s = { page, origin: 'http://127.0.0.1:1' };
  const dialog = `onclick="document.body.insertAdjacentHTML('beforeend', '<div role=dialog><button>Save</button></div>')"`;
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ fields: [] }));
  t.mock.method(api, 'call', async () => ({ createable: true, label: 'Task', recordTypeInfos: {} }));
  const home = (items) => `<main><button aria-haspopup="true" onclick="document.getElementById('m').hidden=false">Show 2 more actions</button></main><div id="m" role="menu" hidden>${items}</div>`;
  await page.setContent(home(`<div role="menuitem" ${dialog}>New Task</div><div role="menuitem">Assign Label</div>`));
  await form.createRecord(s, 'Task', { timeout: 3_000 });
  assert.equal(await page.getByRole('dialog').count(), 1, 'the dialog came from the menu item');
  await page.setContent(home('<div role="menuitem">Assign Label</div>'));
  await assert.rejects(form.createRecord(s, 'Task', { timeout: 3_000 }), { code: 'ACTION_NOT_AVAILABLE' });
});
// No org: the overflow menu prefers the exact New over New <label>, as the button branch does.
test('createRecord takes the exact New from the overflow menu when New <label> shows too, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const by = (who) => `data-by="${who}" onclick="this.dataset.pressed=1; document.body.insertAdjacentHTML('beforeend', '<div role=dialog><button>Save</button></div>')"`;
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ fields: [] }));
  t.mock.method(api, 'call', async () => ({ createable: true, label: 'Task', recordTypeInfos: {} }));
  await page.setContent(`<main><button aria-haspopup="true" onclick="document.getElementById('m').hidden=false">Show 2 more actions</button></main><div id="m" role="menu" hidden><div role="menuitem" ${by('label')}>New Task</div><div role="menuitem" ${by('exact')}>New</div></div>`);
  await form.createRecord({ page, origin: 'http://127.0.0.1:1' }, 'Task', { timeout: 3_000 });
  assert.equal(await page.locator('[data-by=exact][data-pressed]').count(), 1, 'the exact New was pressed');
  assert.equal(await page.locator('[data-by=label][data-pressed]').count(), 0, 'not New Task');
});
// No org, F23 (Dave 2026-11-24): two visible "New" items (two menus open) or two New buttons on the home end AMBIGUOUS
// naming each control, and nothing is pressed; one New presses (the tests above are the control).
test('createRecord ends AMBIGUOUS on two New controls and presses neither, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const by = (who) => `data-by="${who}" onclick="this.dataset.pressed=1; document.body.insertAdjacentHTML('beforeend', '<div role=dialog><button>Save</button></div>')"`;
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ fields: [] }));
  t.mock.method(api, 'call', async () => ({ createable: true, label: 'Task', recordTypeInfos: {} }));
  // The message sends the tester to BLOCKED, not to sf_click: a New pressed that way leaves no form to set or save.
  const ambiguous = (e) => e.code === 'AMBIGUOUS' && e.evidence.controls.length === 2 && e.evidence.controls.every((c) => /^New/.test(c.label)) && /end BLOCKED and name both controls/.test(e.message) && !/press the one meant/.test(e.message);
  const pressed = () => page.locator('[data-pressed]').count();
  await page.setContent(`<main><button aria-haspopup="true" onclick="document.querySelectorAll('[role=menu]').forEach((m) => { m.hidden = false; })">Show 2 more actions</button></main>
    <div role="menu" hidden><div role="menuitem" ${by('one')}>New</div></div><div role="menu" hidden><div role="menuitem" ${by('two')}>New</div></div>`);
  await assert.rejects(form.createRecord({ page, origin: 'http://127.0.0.1:1' }, 'Task', { timeout: 3_000 }), ambiguous);
  assert.equal(await pressed(), 0, 'no menu item was pressed');
  await page.setContent(`<main><button ${by('one')}>New</button><button ${by('two')}>New</button></main>`);
  await assert.rejects(form.createRecord({ page, origin: 'http://127.0.0.1:1' }, 'Task', { timeout: 3_000 }), ambiguous);
  assert.equal(await pressed(), 0, 'no button was pressed');
  await page.setContent(`<main><button ${by('one')}>New Task</button><button ${by('two')}>New Task</button></main>`);
  await assert.rejects(form.createRecord({ page, origin: 'http://127.0.0.1:1' }, 'Task', { timeout: 3_000 }), ambiguous);
  assert.equal(await pressed(), 0, 'no New Task was pressed');
});
// No org, X7: a home redraw that shows two New buttons for a moment is counted again a second later, finds one, and
// presses it. The redraw ends in createRecord's own wait, not on a page timer.
test('createRecord looks again when a redraw shows two New buttons for a moment, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ fields: [] }));
  t.mock.method(api, 'call', async () => ({ createable: true, label: 'Task', recordTypeInfos: {} }));
  const by = (who) => `data-by="${who}" onclick="this.dataset.pressed=1; document.body.insertAdjacentHTML('beforeend', '<div role=dialog><button>Save</button></div>')"`;
  await page.setContent(`<main><button ${by('one')}>New</button><button ${by('two')}>New</button></main>`);
  const wait = async (ms) => { await page.evaluate(() => document.querySelector('[data-by=two]')?.remove()); return page.waitForTimeout(ms); };
  const redraw = new Proxy(page, { get: (o, k) => (k === 'waitForTimeout' ? wait : (typeof o[k] === 'function' ? o[k].bind(o) : o[k])) });
  await form.createRecord({ page: redraw, origin: 'http://127.0.0.1:1' }, 'Task', { timeout: 3_000 });
  assert.equal(await page.locator('[data-by=one][data-pressed]').count(), 1, 'the one New left was pressed');
});

// No org: each redraw below runs in createRecord's own waits; the New it leaves is pressed, and a home left with
// none is ACTION_NOT_AVAILABLE after the 10 s wait, not the whole timeout.
test('createRecord picks again when its second look finds the other New or none, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ fields: [] }));
  t.mock.method(api, 'call', async () => ({ createable: true, label: 'Task', recordTypeInfos: {} }));
  const by = (who) => `data-by="${who}" onclick="this.dataset.pressed=1; document.body.insertAdjacentHTML('beforeend', '<div role=dialog><button>Save</button></div>')"`;
  let redraw;
  const wait = async (ms) => { await page.evaluate(redraw, by('task')); return page.waitForTimeout(ms); };
  const s = { page: new Proxy(page, { get: (o, k) => (k === 'waitForTimeout' ? wait : (typeof o[k] === 'function' ? o[k].bind(o) : o[k])) }), origin: 'http://127.0.0.1:1' };
  await page.setContent(`<main><button ${by('one')}>New</button><button ${by('two')}>New</button></main>`);
  redraw = (task) => { document.querySelector('main').innerHTML = `<button ${task}>New Task</button>`; };
  await form.createRecord(s, 'Task', { timeout: 3_000 });
  assert.equal(await page.locator('[data-pressed]').innerText(), 'New Task', 'the New Task the redraw left was pressed');
  await page.setContent(`<main><button ${by('one')}>New Task</button><button ${by('two')}>New Task</button></main>`);
  redraw = (task) => { document.querySelector('main').innerHTML = `<button ${task}>New Task</button><button ${task}>New</button>`; };
  await form.createRecord(s, 'Task', { timeout: 3_000 });
  assert.equal(await page.locator('[data-pressed]').innerText(), 'New', 'the exact New wins after the redraw');
  await page.setContent(`<main><button ${by('one')}>New</button><button ${by('two')}>New</button></main>`);
  redraw = (task) => { const m = document.querySelector('main'); m.innerHTML = ''; setTimeout(() => { m.innerHTML = `<button ${task}>New</button>`; }, 1_500); }; // after the second count
  await form.createRecord(s, 'Task', { timeout: 3_000 });
  assert.equal(await page.locator('[data-pressed]').innerText(), 'New', 'the New drawn after the second look was pressed');
  await page.setContent(`<main><button ${by('one')}>New</button><button ${by('two')}>New</button></main>`);
  redraw = (task) => { // gone, then two drawn back for a moment, then one: the two get a second look too
    const m = document.querySelector('main');
    if (m.dataset.drawn) m.querySelector('button').remove();
    else { m.dataset.drawn = 1; m.innerHTML = ''; setTimeout(() => { m.innerHTML = `<button ${task}>New</button><button ${task}>New</button>`; }, 1_500); }
  };
  await form.createRecord(s, 'Task', { timeout: 3_000 });
  assert.equal(await page.locator('[data-pressed]').count(), 1, 'the one New left after the second look was pressed');
  await page.setContent(`<main><button ${by('one')}>New</button><button ${by('two')}>New</button></main>`);
  redraw = () => document.querySelectorAll('main button').forEach((b) => b.remove());
  const start = Date.now();
  await assert.rejects(form.createRecord(s, 'Task', { timeout: 15_000 }), (e) => e.code === 'ACTION_NOT_AVAILABLE');
  assert.ok(Date.now() - start < 12_500, `the wait is 10 s, not the 15 s timeout: took ${Date.now() - start} ms`);
});

// No org, F23: two footer buttons of one name end AMBIGUOUS naming each, not Playwright's raw strict-mode error; one presses.
test('a footer press with two matches ends AMBIGUOUS naming the buttons, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const f = { scope: page.locator('#panel'), footer: page.locator('#footer'), s: { page }, recordId: '001000000000001AAA' };
  await page.setContent(`<article id="panel"><div id="footer"><button onclick="this.dataset.pressed=1">Cancel</button><button title="Cancel edit" onclick="this.dataset.pressed=1">Cancel</button></div></article>`);
  await assert.rejects(form.cancel(f), (e) => e.code === 'AMBIGUOUS' && e.evidence.button === 'Cancel' && e.evidence.controls.map((c) => c.label).join('|') === 'Cancel|Cancel edit');
  assert.equal(await page.locator('[data-pressed]').count(), 0, 'neither was pressed');
  await page.setContent(`<article id="panel"><div id="footer"><button onclick="document.getElementById('panel').hidden=true">Cancel</button></div></article>`);
  await form.cancel(f); // control: one Cancel presses and the form closes
});
// The footer of `page` with its Cancel button's methods replaced: `over` maps a method name to a function given the
// real method, to hold the footer at one moment or to count presses.
const heldFooter = (page, over) => {
  const bind = (o, k) => (typeof o[k] === 'function' ? o[k].bind(o) : o[k]);
  const button = (l) => new Proxy(l, { get: (o, k) => (k in over ? over[k](bind(o, k)) : bind(o, k)) });
  const footer = new Proxy(page.locator('#footer'), { get: (o, k) => (k === 'getByRole' ? (...a) => button(o.getByRole(...a)) : bind(o, k)) });
  return { scope: page.locator('#panel'), footer, s: { page }, recordId: '001000000000001AAA' };
};
const TWO_CANCELS = `<article id="panel"><div id="footer"><button onclick="document.getElementById('panel').hidden=true">Cancel</button><button title="Cancel edit">Cancel</button></div></article>`;
const pressCounter = () => { const c = { n: 0 }; c.click = (click) => (...a) => { c.n += 1; return click(...a); }; return c; };
// The held footer `f` with its page's waitForTimeout running `redraw` once a press has happened: the redraw ends in
// the press's own wait, not on a page timer a loaded runner can outrun, so a retry without the wait meets two again.
const redrawInWait = (f, presses, redraw) => {
  const { page } = f.s;
  f.s = { page: new Proxy(page, { get: (o, k) => (k === 'waitForTimeout'
    ? async (ms) => { if (presses.n) await page.evaluate(redraw); return o.waitForTimeout(ms); }
    : (typeof o[k] === 'function' ? o[k].bind(o) : o[k])) }) };
  return f;
};

// No org: a redraw that shows two Cancel buttons for a moment (the Fable review measured 400 ms ending AMBIGUOUS in
// 25 ms) is pressed again a second later, finds one, and presses it: two presses.
test('a footer press looks again when a redraw shows two for a moment, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent(TWO_CANCELS);
  const presses = pressCounter();
  await form.cancel(redrawInWait(heldFooter(page, { click: presses.click }), presses, () => document.querySelector('[title="Cancel edit"]').remove()));
  assert.equal(await page.locator('#panel').isHidden(), true, 'the one Cancel left was pressed');
  assert.equal(presses.n, 2);
});

// No org: two Cancel buttons at both presses that count one end AMBIGUOUS with the click's lastClick naming each,
// since controls would name the one left; no third press. The count is held where the footer settles.
test('a footer that shows two buttons at both presses ends AMBIGUOUS, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent(TWO_CANCELS);
  const presses = pressCounter();
  await assert.rejects(form.cancel(heldFooter(page, { click: presses.click, count: () => async () => 1 })),
    (e) => e.code === 'AMBIGUOUS' && e.evidence.button === 'Cancel' && !e.evidence.controls && /Cancel edit/.test(e.evidence.lastClick));
  assert.equal(presses.n, 2, 'one press, one look again');
  assert.equal(await page.locator('#panel').isHidden(), false, 'neither was pressed');
});

// No org: a footer that loses both Cancel buttons during the second look finds none at the second press:
// ACTION_NOT_AVAILABLE, the same as a footer with no Cancel, after two presses, not a raw error or a third press.
test('a footer press whose second look finds no button is ACTION_NOT_AVAILABLE, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent(TWO_CANCELS);
  const presses = pressCounter();
  const f = redrawInWait(heldFooter(page, { click: presses.click }), presses, () => document.querySelectorAll('#footer button').forEach((b) => b.remove()));
  await assert.rejects(form.cancel(f), (e) => e.code === 'ACTION_NOT_AVAILABLE' && e.evidence.button === 'Cancel');
  assert.equal(presses.n, 2);
});

test('createRecord reports a missing New button, not another failure, as ACTION_NOT_AVAILABLE, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  t.mock.method(api, 'call', async () => ({ createable: true, recordTypeInfos: {} }));
  t.mock.method(nav, 'openList', async () => {});
  await page.setContent('<main><p>no button</p></main>');
  const closing = form.createRecord({ page }, 'Plain__c', { timeout: 5_000 });
  setTimeout(() => page.close(), 300); // the page closes while the wait for New runs
  await assert.rejects(closing, (e) => e.code !== 'ACTION_NOT_AVAILABLE' && /closed/.test(e.message));
});
// No org: a record type with a description names its radio "<Type> <description>" (measured on a client org, a 30 s
// isChecked wait on the exact name); the radio is found by its type, and a longer type that starts with it is not taken.
test('createRecord picks the named record type when the radios carry descriptions, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const s = { page, origin: 'http://127.0.0.1:1' };
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ fields: [] }));
  t.mock.method(require('../src/discover'), 'renderedPage', async () => null);
  const typed = (types) => t.mock.method(api, 'call', async () => ({ createable: true, label: 'Typed', recordTypeInfos: Object.fromEntries(types.map(([n]) => [n, { name: n, available: true, recordTypeId: `012${n}` }])) }));
  // Next notes the checked radio and swaps the picker for the form; a radio outside its label is one a click cannot check.
  const next = `onclick="document.body.dataset.picked = document.querySelector('input:checked')?.value || ''; this.closest('[role=dialog]').remove(); document.body.insertAdjacentHTML('beforeend', '<div role=dialog><button>Save</button></div>')"`;
  // inLabel 'gone': the label leaves the page on its click, as a picker redraw would, so no radio is left to read.
  const gone = `onclick="this.remove()"`;
  const radio = (n, d, inLabel = true) => (inLabel ? `<label ${inLabel === 'gone' ? gone : ''}><input type="radio" name="rt" value="${n}"> <span>${n}</span> ${d ? `<span>${d}</span>` : ''}</label>` : `<input type="radio" name="rt" value="${n}" aria-label="${n}"> <span>${n}</span>`);
  const picker = (types) => `<div role="dialog">${types.map(([n, d, inLabel]) => radio(n, d, inLabel)).join('')}<button ${next}>Next</button></div>`;
  const run = async (types, recordType) => {
    typed(types);
    await page.setContent(`<main><button onclick="document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(picker(types)).replace(/"/g, '&quot;')})">New</button></main>`);
    await page.evaluate(() => { delete document.body.dataset.picked; });
    await form.createRecord(s, 'Typed__c', { recordType, timeout: 3_000 });
    return page.evaluate(() => document.body.dataset.picked);
  };
  assert.equal(await run([['Alpha', 'The first type'], ['Beta', 'The second type']], 'Beta'), 'Beta', 'a described radio is found by its type');
  const prefixed = [['Alpha', 'The short one'], ['Alpha Two', 'The long one']];
  assert.equal(await run(prefixed, 'Alpha'), 'Alpha', 'Alpha Two also starts with Alpha, and is not taken');
  assert.equal(await run(prefixed, 'Alpha Two'), 'Alpha Two');
  assert.equal(await run([['Alpha'], ['Alpha Two']], 'Alpha'), 'Alpha', 'no description: the exact name');
  // A description that starts with a longer type's extra word (Two) must not hide the radio (a 30 s wait, measured).
  assert.equal(await run([['Alpha', 'Two phases of work'], ['Alpha Two', 'The long one']], 'Alpha'), 'Alpha', 'the description is not read as a type');
  await assert.rejects(run([['Alpha', 'The first type', false], ['Beta']], 'Alpha'), { code: 'VALUE_NOT_SET' }); // control: a click that checks nothing
  const began = Date.now();
  await assert.rejects(run([['Alpha', 'The first type', 'gone'], ['Beta']], 'Alpha'), { code: 'VALUE_NOT_SET' });
  assert.ok(Date.now() - began < 3_000, `no radio left answers inside the 3 s given, took ${Date.now() - began} ms`);
});
// A console app's tabs, as measured: New replaces the open tab's page with the picker, then the form, neither a dialog.
const consoleTab = (inner) => `<div class="oneConsoleTabset"><div role="main"><section class="oneConsoleTab">${inner}</section></div></div>`;
const formTab = (kind, inner) => `<div class="${kind} inlinePanel oneRecordActionWrapper">${inner}</div>`;
const swap = (html) => `onclick="document.querySelector('section').innerHTML = ${JSON.stringify(html).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`;
const consoleStubs = (t, types) => {
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(require('../src/discover'), 'renderedPage', async () => null);
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ objectApiName: 'Thing__c', fields: [{ apiName: 'Name', label: 'Thing Name', dataType: 'String', editable: true }] }));
  t.mock.method(api, 'call', async () => ({ createable: true, label: 'Thing', recordTypeInfos: Object.fromEntries(types.map((n) => [n, { name: n, available: true, recordTypeId: `012${n}` }])) }));
};

test('createRecord in a console app takes the form and the record type picker from their tab, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const s = { page, origin: 'http://127.0.0.1:1' };
  const fields = formTab('', '<input aria-label="Thing Name"><button onclick="this.closest(\'.inlinePanel\').remove()">Cancel</button><button>Save</button>');
  const picker = formTab('', `<label><input type="radio" name="rt" onclick="document.title = 'Beta'"> <span>Beta</span></label><button ${swap(fields)}>Next</button>`);
  // A hidden tab keeps a form of its own, and an open utility panel is a dialog: neither is this form.
  const beside = `<section class="oneConsoleTab" style="display:none">${fields}</section><div role="dialog" aria-label="Notes"><button>Done</button></div>`;
  for (const [types, recordType, first] of [[['Master'], undefined, fields], [['Alpha', 'Beta'], 'Beta', picker]]) {
    consoleStubs(t, types);
    await page.setContent(consoleTab(`<button ${swap(first)}>New</button>`) + beside);
    const f = await form.createRecord(s, 'Thing__c', { recordType, timeout: 3_000 });
    assert.deepEqual(f.missing, []);
    await form.setFields(f, { Name: 'SMOKE TEST A' });
    assert.equal(await page.locator('section').first().getByRole('textbox').inputValue(), 'SMOKE TEST A');
    await form.cancel(f);
    assert.equal(await page.getByRole('button', { name: 'Save' }).count(), 0, 'the tab\'s form is cancelled');
    t.mock.restoreAll();
  }
  assert.equal(await page.title(), 'Beta');
});

test('createRecord presses New in the overflow menu of a console\'s side panel, not the open tab\'s, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  consoleStubs(t, ['Master']);
  t.mock.method(nav, 'openList', async () => Object.assign(page.locator('.panel'), { consolePanel: true }));
  await page.setContent(`<div class="panel"><button onclick="document.getElementById('m').hidden = false">Show more actions</button></div>
    ${consoleTab('<button onclick="document.title = \'wrong New\'">New</button>')}
    <div role="menu" id="m" hidden><div role="menuitem" ${swap(formTab('', '<input aria-label="Thing Name"><button>Save</button>'))}>New</div></div>`);
  await form.createRecord({ page, origin: 'http://127.0.0.1:1' }, 'Thing__c', { timeout: 3_000 });
  assert.equal(await page.title(), '');
});

test('createRecord returns a component that overrides New at once, with its snapshot, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const box = '<input aria-label="Thing Name"><button>Save</button>';
  const custom = formTab('overridePresent', `<h2>My New</h2>${box}`);
  // Its fields can draw late, and one that opens the standard dialog itself shows under it.
  const after = (html, at) => `<img src="x" onerror="setTimeout(() => { ${at}.insertAdjacentHTML('beforeend', '${html}') }, 500)">`;
  const late = formTab('overridePresent', `<h2>My New</h2>${after(box.replace(/"/g, ''.padEnd(0)).replace('Thing Name', 'Late'), "document.querySelector('.overridePresent')")}`);
  const picker = formTab('', `<label><input type="radio" name="rt"> <span>Beta</span></label><button ${swap(custom)}>Next</button>`);
  const standard = (x) => `<main><section>${x}</section></main>`;
  const run = async (types, recordType, first, wrap, beside = '') => {
    consoleStubs(t, types);
    await page.setContent(wrap(`<button ${swap(first)}>New</button>`) + beside);
    const began = Date.now();
    const got = await form.createRecord({ page, origin: 'http://127.0.0.1:1' }, 'Thing__c', { recordType, timeout: 8_000 });
    assert.ok(Date.now() - began < 7_000, `answered in ${Date.now() - began} ms`);
    t.mock.restoreAll();
    return got;
  };
  for (const got of [await run(['Master'], undefined, custom, consoleTab), await run(['Master'], undefined, custom, standard), await run(['Alpha', 'Beta'], 'Beta', picker, consoleTab), await run(['Alpha', 'Beta'], 'Beta', custom, consoleTab)]) { // the last: no picker first
    assert.equal(got.customForm, true);
    assert.match(got.snapshot, /My New[\s\S]*Thing Name/);
    assert.match(got.next, /sf_fill/);
  }
  assert.match((await run(['Master'], undefined, late, standard)).snapshot, /textbox/);
  // A dialog that the component draws, or that holds it, is the component's own.
  const modal = `<section role="dialog" class="slds-modal"><h2>My Modal</h2>${box}</section>`;
  for (const own of [formTab('overridePresent', modal), `<div role="dialog">${custom}</div>`]) assert.equal((await run(['Master'], undefined, own, standard)).customForm, true, own);
  const dialog = formTab('overridePresent', `<p>Opening</p>${after('<div role=dialog><input aria-label=Thing><button>Save</button></div>', 'document.body')}`);
  const f = await run(['Master'], undefined, dialog, standard);
  assert.equal(f.customForm, undefined, 'the standard dialog over the override is the form');
  assert.equal(await f.scope.getByRole('button', { name: 'Save' }).count(), 1);
});

test('createRecord takes the form its press opened, never a form or an override left in the open tab, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const fresh = formTab('', '<input aria-label="Thing Name" id="fresh"><button>Save</button>');
  for (const kind of ['', 'overridePresent']) {
    consoleStubs(t, ['Master']);
    t.mock.method(nav, 'openList', async (s) => { s.reloaded = true; });
    const open = `onclick="setTimeout(() => { document.querySelector('.old').hidden = true; document.querySelector('.new').innerHTML = ${JSON.stringify(fresh).replace(/"/g, '&quot;')}; }, 700)"`;
    await page.setContent(`<div class="oneConsoleTabset"><div role="main"><button ${open}>New</button><section class="oneConsoleTab old">${formTab(kind, '<input aria-label="Thing Name"><button>Save</button>')}</section><section class="oneConsoleTab new"></section></div></div>`);
    const f = await form.createRecord({ page, origin: 'http://127.0.0.1:1' }, 'Thing__c', { timeout: 5_000 });
    assert.equal(await f.scope.locator('#fresh').count(), 1, kind || 'form');
    assert.equal(f.reloaded, true);
    // A blank page loaded twice is told with an override, and with an error, too.
    await page.setContent(consoleTab(`<button ${swap(formTab('overridePresent', '<input aria-label="Own">'))}>New</button>`));
    assert.deepEqual((({ customForm, reloaded }) => [customForm, reloaded])(await form.createRecord({ page, origin: 'http://127.0.0.1:1' }, 'Thing__c', { timeout: 5_000 })), [true, true]);
    await page.setContent(consoleTab('no New'));
    await assert.rejects(form.createRecord({ page, origin: 'http://127.0.0.1:1' }, 'Thing__c', { timeout: 1_000 }), (e) => e.code === 'ACTION_NOT_AVAILABLE' && e.evidence.reloaded === true);
    t.mock.restoreAll();
  }
});

test('a form behind another console tab says which tab to press, and cancel sees a form left in a tab, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  consoleStubs(t, ['Master']);
  const fields = formTab('', '<input aria-label="Thing Name"><button>Save</button>');
  await page.setContent(`<div role="tab" title="New Thing" aria-selected="true" aria-controls="t1">New Thing</div>${consoleTab(`<button ${swap(fields)}>New</button>`).replace('<section', '<section id="t1"')}`);
  const f = await form.createRecord({ page, origin: 'http://127.0.0.1:1' }, 'Thing__c', { timeout: 3_000 });
  const show = (on) => page.evaluate((v) => { document.getElementById('t1').hidden = !v; document.querySelector('[role=tab]').setAttribute('aria-selected', v); }, on);
  await show(false);
  const behind = (e) => e.code === 'FORM_BEHIND' && e.evidence.tab === 'New Thing';
  await assert.rejects(form.setFields(f, { Name: 'x' }), behind);
  await assert.rejects(form.cancel(f), behind);
  // With unsaved changes the marker is part of the tab's name, so of what sf_click takes (measured).
  await page.locator('[role=tab]').evaluate((e) => { e.innerHTML = '<abbr class="dirtyMarker" title="Unsaved Changes">*</abbr> New Thing'; });
  await assert.rejects(form.cancel(f), (e) => e.code === 'FORM_BEHIND' && e.evidence.tab === '* New Thing' && /"\* New Thing"/.test(e.message));
  // An inline edit that ended on an Aura page leaves its Save there, in a hidden panel (measured): it is over, not behind.
  const end = (on) => page.locator('#t1').evaluate((e, v) => { e.firstElementChild.classList.toggle('hideEl', v); }, on);
  await page.locator('#t1').evaluate((e) => { const box = document.createElement('div'); box.append(...e.childNodes); e.append(box); });
  await end(true);
  await form.cancel(f);
  await assert.rejects(form.setFields(f, { Name: 'x' }), { code: 'FORM_CLOSED' });
  await end(false);
  await show(true);
  await form.setFields(f, { Name: 'x' });
  await page.locator('#t1').evaluate((e, html) => { e.innerHTML = html; }, formTab('', '<button>Next</button>')); // Save & New: the next New starts at its picker
  await assert.rejects(form.cancel(f), (e) => e.code === 'FORM_CLOSED' && /console tab/.test(e.message));
  await page.locator('#t1').evaluate((e) => { e.innerHTML = ''; });
  await form.cancel(f); // control: nothing left
});

test('editRecord returns a component that overrides Edit at once, and takes a standard dialog, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  consoleStubs(t, ['Master']);
  t.mock.method(nav, 'openRecord', async () => {});
  let opens;
  t.mock.method(require('../src/action'), 'press', async () => page.locator('section').evaluate((e, html) => { e.innerHTML = html; }, opens));
  const edit = async (html) => { opens = html; await page.setContent(consoleTab(formTab('overridePresent', '<p>an old one</p>'))); return form.editRecord({ page }, '001000000000001AAA', { timeout: 5_000 }); };
  const got = await edit(formTab('overridePresent', '<h2>My Edit</h2><input aria-label="Thing Name"><button>Save</button>'));
  assert.equal(got.customForm, true);
  assert.match(got.snapshot, /My Edit/);
  assert.deepEqual((await edit(`<div role="dialog">${formTab('isModal', '<input aria-label="Thing Name"><button>Save</button>')}</div>`)).missing, []);
});

test('createRecord reports a home with no New button as ACTION_NOT_AVAILABLE, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(api, 'call', async () => ({ createable: true, recordTypeInfos: { a: { available: true, name: 'Alpha' }, b: { available: true, name: 'Beta' } } }));
  await page.setContent('<main><p>no button</p></main>');
  await assert.rejects(form.createRecord({ page }, 'Plain__c', { recordType: 'Alpha', timeout: 1_000 }), { code: 'ACTION_NOT_AVAILABLE' }); // control: a timeout is the missing button
});

// No org: a picklist dropdown that closes before the click (once on an Account's Rating, sfui-s4-map, a raw 30 s
// click timeout) is opened once more, then it is TIMEOUT; only an open list without the value is VALUE_NOT_FOUND.
test('a picklist whose dropdown closes before the click is opened once more, no org', { timeout: 120_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [{ apiName: 'Rating', label: 'Rating', dataType: 'Picklist', editable: true }] } };
  // The option slides for `slide` ms (or with no end), so the click waits for it; the first `skip` presses open nothing, the first `closes` opens close after 150 ms (`dead`: and disable the box; `drop`: and lose the option).
  // Until such a close the option is aria-disabled, so the click waits: a slide alone let it land first on a Mac.
  const html = ({ closes = 0, skip = 0, slide = 400, forever = false, dead = false, drop = false } = {}) => `<style>@keyframes slide { from { margin-left: 0 } to { margin-left: 40px } } [role=option] { animation: slide ${slide}ms linear ${forever ? 'infinite' : ''} }</style>
    <div role="dialog"><button role="combobox" aria-label="Rating">--None--</button>
    <div role="listbox" aria-label="Rating" hidden><div role="option" onclick="document.querySelector('[role=combobox]').textContent = 'Hot'; this.parentNode.hidden = true">Hot</div><div role="option">Warm</div></div><button>Save</button></div>
    <script>{ let left = ${closes}; let skip = ${skip}; const list = document.querySelector('[role=listbox]'); const box = document.querySelector('[role=combobox]');
      box.onclick = () => { document.body.dataset.pressed = +(document.body.dataset.pressed || 0) + 1; if (skip-- > 0) return; list.hidden = !list.hidden; if (list.hidden) return; document.body.dataset.opened = +(document.body.dataset.opened || 0) + 1; const closing = left-- > 0; list.firstElementChild.setAttribute('aria-disabled', closing); if (closing) setTimeout(() => { list.hidden = true; box.disabled = ${dead}; if (${drop}) list.firstElementChild.remove(); }, 150); }; }</script>`;
  const opened = () => page.evaluate(() => document.body.dataset.opened);
  const pressed = () => page.evaluate(() => document.body.dataset.pressed);
  const fast = { picklist: { timeout: 1_000 } }; // the tools wait 5 s
  const stuck = (why, visible) => (e) => e.code === 'TIMEOUT' && why.test(e.message) && e.evidence.apiName === 'Rating' && e.evidence.value === 'Hot' && e.evidence.visible === visible;
  await page.setContent(html({ closes: 1 }));
  await form.setFields(f, { Rating: 'Hot' }, fast);
  assert.equal(await opened(), '2', 'control: the dropdown closed once and was opened again');
  await page.setContent(html({ skip: 1 })); // the first press showed no list: not "offers no Hot"
  await form.setFields(f, { Rating: 'Hot' }, fast);
  assert.equal(await opened(), '1', 'control: the second press opened it');
  await page.setContent(html({ closes: 9 }));
  await assert.rejects(form.setFields(f, { Rating: 'Hot' }, fast), stuck(/closed or did not show it, twice/, false));
  await page.setContent(html({ closes: 1, drop: true })); // shown once, then an open list without it: not "offers no Hot"
  await assert.rejects(form.setFields(f, { Rating: 'Hot' }, fast), stuck(/closed or did not show it, twice/, false));
  await page.setContent(html({ closes: 1, dead: true })); // the box takes no press to open it again: coded, in the same cap
  await assert.rejects(form.setFields(f, { Rating: 'Hot' }, fast), stuck(/took no press/, false));
  await page.setContent(html({ slide: 1_500 })); // still shown after one cap: clicked again, and a press would close it
  await form.setFields(f, { Rating: 'Hot' }, fast);
  assert.equal(await pressed(), '1', 'control: the box was not pressed again');
  await page.setContent(html({ forever: true })); // shown but never still: two clicks, then TIMEOUT
  await assert.rejects(form.setFields(f, { Rating: 'Hot' }, fast), stuck(/stayed shown/, true));
  assert.equal(await pressed(), '1', 'control: the box was not pressed again');
  await page.setContent(html());
  await assert.rejects(form.setFields(f, { Rating: 'Cold' }, fast), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.options.join() === 'Hot,Warm'); // an open list without the value
  await page.setContent(html());
  await form.setFields(f, { Rating: 'Hot' }, fast); // control: a dropdown that stays open is opened once
  assert.equal(await opened(), '1');
});

// No org: an address draws its country as an input with a list, not as a button, so its value is not its text.
test('a picklist drawn as an input is read back by its value, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [{ apiName: 'BillingCountryCode', label: 'Billing Country', dataType: 'Picklist', editable: true }] } };
  const html = (takes) => `<div role="dialog"><input role="combobox" aria-label="Billing Country" readonly onclick="document.querySelector('[role=listbox]').hidden = false">
    <div role="listbox" aria-label="Billing Country" hidden><div role="option" onclick="document.querySelector('input').value = '${takes}'; this.parentNode.hidden = true">Canada</div></div></div>`;
  await page.setContent(html('Canada'));
  await form.setFields(f, { BillingCountryCode: 'Canada' });
  await page.setContent(html('')); // control: a pick that the box did not keep
  await assert.rejects(form.setFields(f, { BillingCountryCode: 'Canada' }), { code: 'VALUE_NOT_SET' });
});

// No org: a combobox whose aria-controls names the unnamed listbox itself, outside the dialog, not a popup holding it.
test('a picklist whose aria-controls is the listbox itself reads VALUE_NOT_FOUND, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [{ apiName: 'Rating', label: 'Rating', dataType: 'Picklist', editable: true }] } };
  const html = `<div role="dialog"><button role="combobox" aria-label="Rating" aria-controls="lb" onclick="document.getElementById('lb').hidden = false">--None--</button><button>Save</button></div>
    <div id="lb" role="listbox" hidden><div role="option" onclick="document.querySelector('[role=combobox]').textContent = 'Hot'; this.parentNode.hidden = true">Hot</div><div role="option">Warm</div></div>`;
  const fast = { picklist: { timeout: 1_000 } };
  await page.setContent(html);
  await assert.rejects(form.setFields(f, { Rating: 'Cold' }, fast), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.options.join() === 'Hot,Warm');
  await page.setContent(html);
  await form.setFields(f, { Rating: 'Hot' }, fast); // control: the same listbox sets a value it offers
  assert.equal(await page.getByRole('combobox').innerText(), 'Hot');
});

// No org: a dependent picklist whose controller allows nothing opens a listbox with no option, so it has no size.
test('an open picklist with no option reads VALUE_NOT_FOUND, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [{ apiName: 'Sub__c', label: 'Sub', dataType: 'Picklist', editable: true }] } };
  const html = (shown) => `<div role="dialog"><button role="combobox" aria-label="Sub" aria-controls="lb" aria-expanded="false" onclick="${shown ? "document.getElementById('lb').hidden = false; this.setAttribute('aria-expanded', 'true')" : ''}">--None--</button><button>Save</button></div>
    <div id="lb" role="listbox" hidden></div>`;
  const fast = { picklist: { timeout: 1_000 } };
  await page.setContent(html(true));
  await assert.rejects(form.setFields(f, { Sub__c: 'Hot' }, fast), (e) => e.code === 'VALUE_NOT_FOUND' && Array.isArray(e.evidence.options) && e.evidence.options.length === 0);
  await page.setContent(html(false)); // control: a press that opens nothing is still TIMEOUT
  await assert.rejects(form.setFields(f, { Sub__c: 'Hot' }, fast), (e) => e.code === 'TIMEOUT');
  // A read that fails for another reason than the 1 s bound is thrown, not read as a closed list (TIMEOUT).
  await page.setContent(`${html(false)}<script>Element.prototype.checkVisibility = () => { throw new Error('boom'); };</script>`);
  await assert.rejects(form.setFields(f, { Sub__c: 'Hot' }, fast), (e) => /boom/.test(e.message) && e.code !== 'TIMEOUT');
});

// No org: the listbox is removed between its count and its read, so the 1 s read times out on nothing.
test('a picklist listbox gone between its count and its read is TIMEOUT, not a raw TimeoutError, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [{ apiName: 'Sub__c', label: 'Sub', dataType: 'Picklist', editable: true }] } };
  await page.setContent('<div role="dialog"><button role="combobox" aria-label="Sub" aria-controls="lb" aria-expanded="false">--None--</button><button>Save</button></div><div id="lb" role="listbox" hidden></div>');
  const proto = Object.getPrototypeOf(page.locator('body'));
  const real = proto.count;
  let removed = 0;
  t.mock.method(proto, 'count', async function gone(...a) {
    const n = await real.apply(this, a);
    if (n > 0 && /listbox/.test(this._selector)) { removed += 1; await page.evaluate(() => document.getElementById('lb')?.remove()); }
    return n;
  });
  await assert.rejects(form.setFields(f, { Sub__c: 'Hot' }, { picklist: { timeout: 1_000 } }), (e) => e.code === 'TIMEOUT');
  assert.equal(removed, 1, 'control: the listbox was counted, then removed before its read');
});

// No org, known limit L1: a dependent picklist whose controller is empty is disabled, so the press waited 30 s and threw raw.
test('a disabled dependent picklist is FIELD_NOT_EDITABLE in 0.5 s, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [{ apiName: 'Sub__c', label: 'Sub', dataType: 'Picklist', editable: true, controllerName: 'Main__c' }] } };
  const html = (off) => `<div role="dialog"><button role="combobox" aria-label="Sub" aria-controls="lb" ${off}
    onclick="document.getElementById('lb').hidden = false">--None--</button><button>Save</button></div>
    <div id="lb" role="listbox" hidden><div role="option" onclick="document.querySelector('[role=combobox]').textContent = 'Hot'; this.parentNode.hidden = true">Hot</div></div>`;
  for (const off of ['disabled', 'aria-disabled="true"']) { // LWC's button, Aura's <a>
    await page.setContent(html(off));
    const t0 = Date.now();
    await assert.rejects(form.setFields(f, { Sub__c: 'Hot' }), (e) => e.code === 'FIELD_NOT_EDITABLE' && e.evidence.disabled === true && e.evidence.apiName === 'Sub__c', off);
    assert.ok(Date.now() - t0 < 2_000, `${off}: answered in ${Date.now() - t0} ms`);
  }
  // An enabled box under a cover takes no press: the first press is bounded by the option wait too, not 30 s.
  await page.setContent(`${html('')}<div style="position:fixed;inset:0;z-index:9"></div>`);
  const t1 = Date.now();
  await assert.rejects(form.setFields(f, { Sub__c: 'Hot' }, { picklist: { timeout: 1_000 } }), (e) => e.code === 'TIMEOUT' && /box took no click/.test(e.message) && !('visible' in e.evidence));
  assert.ok(Date.now() - t1 < 5_000, `covered: answered in ${Date.now() - t1} ms`);
  await page.setContent(html('')); // control: an enabled one still sets
  await form.setFields(f, { Sub__c: 'Hot' });
  assert.equal(await page.getByRole('combobox').innerText(), 'Hot');
  // Its controller set just before in the same call: the box enables 200 ms later, so it is set, not FIELD_NOT_EDITABLE.
  await page.setContent(`${html('disabled')}<script>setTimeout(() => document.querySelector('[role=combobox]').disabled = false, 200)</script>`);
  await form.setFields(f, { Sub__c: 'Hot' });
  assert.equal(await page.getByRole('combobox').innerText(), 'Hot');
  // Enabled in time but still under a cover (the controller's dropdown closing): the first click's TIMEOUT, not disabled.
  await page.setContent(`${html('disabled')}<div style="position:fixed;inset:0;z-index:9"></div><script>setTimeout(() => document.querySelector('[role=combobox]').disabled = false, 200)</script>`);
  await assert.rejects(form.setFields(f, { Sub__c: 'Hot' }, { picklist: { timeout: 1_000 } }), (e) => e.code === 'TIMEOUT' && /box took no click/.test(e.message));
});

// No org, PR gate #9: a dependent picklist whose options load slower than the option wait is loading, not empty.
// Which marker Lightning shows is unverified, so a busy listbox or combobox and a spinner in the listbox all count.
test('a dependent picklist still loading its options is not VALUE_NOT_FOUND, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [{ apiName: 'Sub__c', label: 'Sub', dataType: 'Picklist', editable: true }] } };
  // The box toggles the list, so a second press would close it; `after` ms later the options load and the markers go.
  const html = ({ list = '', box = '', inner = '', after = 0 } = {}) => `<div role="dialog"><button role="combobox" aria-label="Sub" aria-controls="lb" ${box}
    onclick="document.body.dataset.pressed = +(document.body.dataset.pressed || 0) + 1; const l = document.getElementById('lb'); l.hidden = !l.hidden">--None--</button><button>Save</button></div>
    <div id="lb" role="listbox" ${list} hidden>${inner}</div>
    <script>if (${after}) setTimeout(() => { const l = document.getElementById('lb'); l.removeAttribute('aria-busy'); document.querySelector('[role=combobox]').removeAttribute('aria-busy');
      l.innerHTML = '<div role="option" onclick="document.querySelector(\\'[role=combobox]\\').textContent = \\'Hot\\'; this.parentNode.hidden = true">Hot</div>'; }, ${after});</script>`;
  const fast = { picklist: { timeout: 1_000 } };
  const loading = (e) => e.code === 'TIMEOUT' && /still loading/.test(e.message);
  for (const shape of [{ list: 'aria-busy="true"' }, { box: 'aria-busy="true"' }, { inner: '<div class="slds-spinner" role="status">Loading</div>' }, { inner: '<lightning-spinner>Loading</lightning-spinner>' }]) {
    await page.setContent(html(shape));
    await assert.rejects(form.setFields(f, { Sub__c: 'Hot' }, fast), loading, JSON.stringify(shape));
  }
  await page.setContent(html({ list: 'aria-busy="true"', after: 1_500 })); // loads after the first wait: set, the box not pressed again
  await form.setFields(f, { Sub__c: 'Hot' }, fast);
  assert.equal(await page.getByRole('combobox').innerText(), 'Hot');
  assert.equal(await page.evaluate(() => document.body.dataset.pressed), '1');
  await page.setContent(html()); // control: an empty list with no marker is still VALUE_NOT_FOUND
  await assert.rejects(form.setFields(f, { Sub__c: 'Hot' }, fast), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.options.length === 0);
  // control: a hidden spinner beside an option shown is no load, so Hot is still VALUE_NOT_FOUND listing Cold
  await page.setContent(html({ inner: '<lightning-spinner style="display:none">Loading</lightning-spinner><div role="option">Cold</div>' }));
  await assert.rejects(form.setFields(f, { Sub__c: 'Hot' }, fast), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.options.join() === 'Cold');
});

// No org, org check (d): VALUE_NOT_FOUND threw with the dropdown open, so the next set waited 5 s on it.
test('VALUE_NOT_FOUND leaves the dropdown closed, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [{ apiName: 'Rating', label: 'Rating', dataType: 'Picklist', editable: true }] } };
  // The box says open by aria-expanded, as Lightning's do (LWC and Aura, sfui-pool-1).
  const html = (esc, options = '<div role="option">Hot</div><div role="option">Warm</div>') => `<div role="dialog"><button role="combobox" aria-label="Rating" aria-controls="lb" aria-expanded="false"
    onclick="document.getElementById('lb').hidden = false; this.setAttribute('aria-expanded', 'true')"
    onkeydown="if (${esc} && event.key === 'Escape') { document.getElementById('lb').hidden = true; this.setAttribute('aria-expanded', 'false') }">--None--</button><button>Save</button></div>
    <div id="lb" role="listbox" hidden>${options}</div>`;
  const fast = { picklist: { timeout: 1_000 } };
  await page.setContent(html(true));
  await assert.rejects(form.setFields(f, { Rating: 'Cold' }, fast), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.options.join() === 'Hot,Warm' && !e.evidence.dropdownOpen);
  assert.equal(await page.locator('#lb').isHidden(), true, 'the dropdown was closed before the throw');
  await page.setContent(html(false)); // control: a list Escape does not close is said, within the 1 s caps
  const t0 = Date.now();
  await assert.rejects(form.setFields(f, { Rating: 'Cold' }, fast), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.dropdownOpen === true);
  assert.ok(Date.now() - t0 < 5_000, `answered in ${Date.now() - t0} ms`);
  // An empty list (a dependent its controller empties) has no size, so a hidden wait passed at once: still said open (gate C7).
  await page.setContent(html(false, ''));
  await assert.rejects(form.setFields(f, { Rating: 'Cold' }, fast), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.options.length === 0 && e.evidence.dropdownOpen === true);
});

// No org, org check (e): the option drew after the wait ran out, so VALUE_NOT_FOUND listed the asked value.
test('an option that draws after the wait is clicked, not VALUE_NOT_FOUND, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [{ apiName: 'Sub__c', label: 'Sub', dataType: 'Picklist', editable: true }] } };
  // The box toggles the list, so a second press would close it; `late`: Hot draws at the open-list read after the wait.
  const html = (late) => `<div role="dialog"><button role="combobox" aria-label="Sub" aria-controls="lb"
    onclick="document.body.dataset.pressed = +(document.body.dataset.pressed || 0) + 1; const l = document.getElementById('lb'); l.hidden = !l.hidden">--None--</button><button>Save</button></div>
    <div id="lb" role="listbox" hidden></div>
    <script>if (${late}) { const l = document.getElementById('lb'); const real = l.checkVisibility.bind(l); l.checkVisibility = (o) => { if (!l.children.length)
      l.innerHTML = '<div role="option" onclick="document.querySelector(\\'[role=combobox]\\').textContent = \\'Hot\\'; this.parentNode.hidden = true">Hot</div>'; return real(o); }; }</script>`;
  const fast = { picklist: { timeout: 1_000 } };
  await page.setContent(html(true));
  await form.setFields(f, { Sub__c: 'Hot' }, fast);
  assert.equal(await page.getByRole('combobox').innerText(), 'Hot');
  assert.equal(await page.evaluate(() => document.body.dataset.pressed), '1', 'the box was not pressed again, which would close it');
  await page.setContent(html(false)); // control: a list that never draws Hot is still VALUE_NOT_FOUND
  await assert.rejects(form.setFields(f, { Sub__c: 'Hot' }, fast), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.options.length === 0);
});

// No org: two Search Results options with the asked name are AMBIGUOUS with both options' lines and ids; one name picks it.
test('a lookup with two records of the asked name is AMBIGUOUS, not the first, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const opt = (name, where) => `<div role="option" data-value="001C100000${where}AAA" onclick="document.body.dataset.picked='${where}'"><div>${name}</div><div>Account | ${where}</div></div>`;
  const form_ = (...opts) => `<div role="dialog"><input role="combobox" aria-label="Parent Account">
    <div role="listbox" aria-label="Parent Account"><div role="group" aria-label="Search Results">${opts.join('')}</div></div><button>Save</button></div>`;
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [{ apiName: 'ParentId', label: 'Parent Account', dataType: 'Reference', editable: true }] } };
  await page.setContent(form_(opt('Acme', 'Lyon'), opt('Acme', 'Paris'), opt('Acme Two', 'Nice')));
  await assert.rejects(form.setFields(f, { ParentId: 'Acme' }), (e) => e.code === 'AMBIGUOUS' && e.evidence.options.join() === 'Acme | Account | Lyon (001C100000LyonAAA),Acme | Account | Paris (001C100000ParisAAA)' && !e.evidence.cleared);
  assert.equal(await page.evaluate(() => document.body.dataset.picked), undefined, 'nothing was picked');
  await page.setContent(form_(opt('Acme', 'Lyon'), opt('Acme Two', 'Nice')));
  await form.setFields(f, { ParentId: 'Acme' }); // control: one record of the name is picked
  assert.equal(await page.evaluate(() => document.body.dataset.picked), 'Lyon');
  // A name no option has lists the options as AMBIGUOUS does: each line and its id.
  await assert.rejects(form.setFields(f, { ParentId: 'Nobody' }), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.options.join() === 'Acme | Account | Lyon (001C100000LyonAAA),Acme Two | Account | Nice (001C100000NiceAAA)');
  // Results in stages: one Acme first, a second 150 ms after the typing, between the first two reads.
  await page.setContent(form_(opt('Acme', 'Lyon')));
  await page.evaluate((html) => document.querySelector('[role=combobox]').addEventListener('input', () => setTimeout(() => document.querySelector('[role=group]').insertAdjacentHTML('beforeend', html), 150), { once: true }), opt('Acme', 'Paris'));
  await assert.rejects(form.setFields(f, { ParentId: 'Acme' }), (e) => e.code === 'AMBIGUOUS');
  assert.equal(await page.evaluate(() => document.body.dataset.picked), undefined, 'the first stage was not picked');
  // A list that changes on every read never settles: the error says so, not that no record has the name.
  await page.setContent(form_(opt('Acme', 'Lyon')));
  await page.evaluate(() => setInterval(() => { document.querySelector('[role=option] div:last-child').textContent += '.'; }, 50));
  await assert.rejects(form.setFields(f, { ParentId: 'Acme' }), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.unsettled === true && /kept changing/.test(e.message));
});

// No org: a record id types the name the API reads for it and picks the option whose data-value is that id, so a
// twin of the name cannot make it AMBIGUOUS; an id no option carries is searched again, then NOT_SEARCHABLE_YET,
// only while a same-name twin is listed; with other names only it is VALUE_NOT_FOUND at once.
test('a lookup given a record id picks the option with that id, no org', { timeout: 220_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [LYON, PARIS] = ['001C100000XZ8PWIA1', '001C100000XVXrEIAX'];
  const opt = (id, where) => `<div role="option" data-value="${id}" onclick="document.body.dataset.picked='${where}'"><div>Acme</div><div>Account | ${where}</div></div>`;
  await page.setContent(`<div role="dialog"><input role="combobox" aria-label="Parent Account" oninput="document.body.dataset.typed=this.value">
    <button onclick="document.body.dataset.cleared='yes'">Clear Parent Account Selection</button>
    <div role="listbox" aria-label="Parent Account"><div role="group" aria-label="Search Results">${opt(LYON, 'Lyon')}${opt(PARIS, 'Paris')}</div></div><button>Save</button></div>`);
  const calls = [];
  t.mock.method(api, 'call', async (s, path) => {
    calls.push(path);
    if (path === '/ui-api/object-info/Account') return { fields: { ParentId: { referenceToInfos: [{ apiName: 'Account', nameFields: ['Name'] }] } } };
    if (path.startsWith(`/ui-api/records/${PARIS.slice(0, 15)}`)) return { apiName: 'Account', fields: { Name: { value: 'Acme' } } };
    if (path.startsWith('/ui-api/records/001C100000XZETA')) return { apiName: 'Account', fields: { Name: { value: 'Zeta' } } };
    if (path.startsWith('/ui-api/records/001C100000XBOOM')) throw new SfUiError('API_ERROR', 'answered 500', { status: 500 });
    if (path.startsWith('/ui-api/records/001C100000XNONE')) return { apiName: 'Account', fields: { Name: { value: null } } };
    if (path.startsWith('/ui-api/records/001C100000XWRNG')) throw new SfUiError('API_ERROR', 'answered 400', { status: 400, errorCode: 'INVALID_INPUT_COMBINATION' });
    if (path.startsWith('/ui-api/records/001C100000XHIDE')) throw new SfUiError('API_ERROR', 'answered 403', { status: 403, errorCode: 'INSUFFICIENT_ACCESS' });
    throw new SfUiError('API_ERROR', 'answered 404 NOT_FOUND', { status: 404, errorCode: 'NOT_FOUND' });
  });
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Account', fields: [{ apiName: 'ParentId', label: 'Parent Account', dataType: 'Reference', editable: true }] } };
  await form.setFields(f, { ParentId: PARIS.slice(0, 15) });
  assert.equal(await page.evaluate(() => document.body.dataset.picked), 'Paris', 'the option whose data-value is the id, not the first Acme');
  assert.equal(f.set.ParentId.confirm, undefined, 'control: an LWC pick by id reads its id from the DOM, no stored-id check');
  assert.equal(await page.evaluate(() => document.body.dataset.typed), 'Acme', 'the name the API read was typed');
  assert.equal(await page.evaluate(() => document.body.dataset.cleared), 'yes', 'control: a good id clears the old choice');
  assert.ok(calls.some((p) => p.includes('optionalFields=Account.Name')), calls.join());
  // A readable record the dropdown does not offer, with no same-name twin listed (a lookup filter): not a search lag,
  // so VALUE_NOT_FOUND without the 60 s of searching again.
  const started = Date.now();
  await assert.rejects(form.setFields(f, { ParentId: '001C100000XZETA' }), (e) => e.code === 'VALUE_NOT_FOUND');
  assert.ok(Date.now() - started < 40_000, `no search again without a twin: took ${Date.now() - started} ms`);
  await page.evaluate(() => delete document.body.dataset.picked);
  // A failure after the Clear says the chosen record is gone, so a caller knows a save would write a blank.
  await assert.rejects(form.setFields(f, { ParentId: 'Acme' }), (e) => e.code === 'AMBIGUOUS' && e.evidence.cleared === true);
  // A raw failure after the Clear (a list that cannot be read) is coded and says the choice is gone too.
  await page.evaluate(() => Object.defineProperty(document.querySelector('[role=option]'), 'innerText', { get() { throw new Error('unreadable'); }, configurable: true }));
  await assert.rejects(form.setFields(f, { ParentId: 'Acme' }), (e) => e.code === 'UNEXPECTED' && e.evidence.cleared === true && /unreadable/.test(e.message));
  // A raw error keeps its whole text (a call log past the first line), and a raw timeout the page's url, as the server gives them.
  await page.evaluate(() => Object.defineProperty(document.querySelector('[role=option]'), 'innerText', { get() { throw new Error('first line\nCall log:\n  - waiting for option'); }, configurable: true }));
  await assert.rejects(form.setFields(f, { ParentId: 'Acme' }), (e) => e.code === 'UNEXPECTED' && e.evidence.cleared === true && /Call log:\n {2}- waiting for option/.test(e.message));
  await page.evaluate(() => delete document.querySelector('[role=option]').innerText);
  await page.evaluate(() => document.querySelector('button').addEventListener('click', () => { document.querySelector('[role=combobox]').disabled = true; }, { once: true }));
  page.setDefaultTimeout(1_000); // the Clear disables the box, so the click to type waits it out
  await assert.rejects(form.setFields(f, { ParentId: 'Acme' }), (e) => e.code === 'LOCATOR_TIMEOUT' && e.evidence.cleared === true && /Call log/.test(e.message) && e.evidence.url === page.url());
  page.setDefaultTimeout(30_000);
  await page.evaluate(() => { document.querySelector('[role=combobox]').disabled = false; });
  // Any other API failure is the API's, not a missing record; a record with no name has nothing to type.
  await assert.rejects(form.setFields(f, { ParentId: '001C100000XBOOM' }), (e) => e.code === 'API_ERROR' && e.evidence.status === 500);
  await assert.rejects(form.setFields(f, { ParentId: '001C100000XNONE' }), (e) => e.code === 'VALUE_NOT_FOUND' && /has no name/.test(e.message));
  // A record this user cannot read is VALUE_NOT_FOUND at once, not typed as a name.
  await page.evaluate(() => delete document.body.dataset.cleared);
  await assert.rejects(form.setFields(f, { ParentId: '001C100000XHIDE' }), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.status === 403 && /cannot read/.test(e.message) && !e.evidence.cleared);
  assert.equal(await page.evaluate(() => document.body.dataset.cleared), undefined, 'a failed id read keeps the chosen record');
  assert.equal(await page.evaluate(() => document.body.dataset.typed), 'Acme', 'nothing typed for the 403');
  // A read-back after the Clear that finds another value in the box says the old choice is gone too.
  await page.evaluate(() => document.querySelector('[role=group]').insertAdjacentHTML('beforeend', '<div role="option" data-value="001C100000XSOLO" onclick="document.querySelector(\'[role=combobox]\').value=\'Other Co\'"><div>Solo</div><div>Account | Rome</div></div>'));
  await assert.rejects(form.setFields(f, { ParentId: 'Solo' }), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.cleared === true && e.evidence.got === 'Other Co');
  await page.evaluate(() => document.querySelector('[data-value="001C100000XSOLO"]').remove());
  // An id no record has is typed as a name, so a name shaped like an id (the API answers it 404 too) still picks.
  await assert.rejects(form.setFields(f, { ParentId: '001C100000XQ2b6IAD' }), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.value === '001C100000XQ2b6IAD' && e.evidence.status === 404 && /answered 404 NOT_FOUND/.test(e.message) && e.evidence.cleared === true);
  // A 400 comes for records that exist (another object's id, a lowercased id), so the message names the answer only.
  await assert.rejects(form.setFields(f, { ParentId: '001C100000XWRNG' }), (e) => e.code === 'VALUE_NOT_FOUND' && !/no record has that id/.test(e.message) && /400 INVALID_INPUT_COMBINATION/.test(e.message));
  await page.evaluate((html) => document.querySelector('[role=group]').insertAdjacentHTML('beforeend', html), opt('001C100000XQ2b7', 'Nice').replace(/Acme/, 'AcmeCorporation'));
  await form.setFields(f, { ParentId: 'AcmeCorporation' });
  assert.equal(await page.evaluate(() => document.body.dataset.picked), 'Nice', 'a 15-letter name the API does not know is picked by name');
  await page.evaluate(() => { delete document.body.dataset.picked; document.querySelectorAll('[role=option]')[2].remove(); });
  // The name reads but no option carries the id: searched again for 60 s (F10), then NOT_SEARCHABLE_YET naming the id and the options seen, nothing picked.
  await page.evaluate(() => document.querySelectorAll('[role=option]')[1].remove());
  await page.evaluate(() => document.querySelector('[role=group]').insertAdjacentHTML('beforeend', '<div role="option"><div>Acme</div><div>Account | Nice</div></div>'));
  await assert.rejects(form.setFields(f, { ParentId: PARIS }), (e) => e.code === 'NOT_SEARCHABLE_YET' && e.message.includes(PARIS) && e.evidence.options.join() === `Acme | Account | Lyon (${LYON}),Acme | Account | Nice`);
  await page.evaluate(() => document.querySelectorAll('[role=option]')[1].remove());
  assert.equal(await page.evaluate(() => document.body.dataset.picked), undefined, 'the other Acme was not picked');
  // The option with the id is there but the list changes on every read: the error says so, not that no option has it.
  await page.evaluate((html) => { document.querySelector('[role=group]').insertAdjacentHTML('beforeend', html); setInterval(() => { document.querySelector('[role=option] div:last-child').textContent += '.'; }, 50); }, opt(PARIS, 'Paris'));
  await assert.rejects(form.setFields(f, { ParentId: PARIS }), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.unsettled === true && /kept changing/.test(e.message));
});

// No org: an option that is listed and settled but takes no click (a layer over it) is said so, on both paths.

// No org, the gate's R1: clearing Name opens its recent-records dropdown over Related To (measured on
// sfui-s4-map); it is closed before the next field, and a clear that still cannot be clicked is coded, not raw.
test('an Aura lookup cleared with "" closes the dropdown its removal opened, no org', { timeout: 90_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const row = (label, id) => `<li><span>${label}</span><div id="${id}"><ul role="list" aria-label="${label} - Current Selection: Old (Contact)"><li><div>Old</div>
    <button onclick="cleared('${id}', '${label}')">${AURA_REMOVE}</button></li></ul></div></li>`;
  const html = `<div role="dialog"><h2>Edit Task</h2><ul>${row('Name', 'who')}${row('Related To', 'what')}</ul><button>Save</button></div>
    <script>
      window.cleared = (id, label) => { document.getElementById(id).innerHTML = '<input role="combobox" aria-label="' + label + '">';
        if (id === 'who') document.getElementById('who').insertAdjacentHTML('beforeend', '<div role="listbox" id="drop" style="position:fixed;top:60px;left:0;right:0;bottom:0;background:#fff"><a role="option" href="#">Recent</a></div>');
        document.body.dataset.cleared = (document.body.dataset.cleared || '') + id; };
      document.querySelector('h2').addEventListener('click', () => document.getElementById('drop')?.remove());
    </script>`;
  await page.setContent(html);
  const fields = [['WhoId', 'Name'], ['WhatId', 'Related To']].map(([apiName, label]) => ({ apiName, label, dataType: 'Reference', editable: true }));
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields } };
  await form.setFields(f, { WhoId: '', WhatId: '' });
  assert.equal(await page.evaluate(() => document.body.dataset.cleared), 'whowhat', 'both cleared');
  assert.equal(await page.getByRole('dialog').count(), 1, 'the dialog stayed open');
  // A dropdown nothing closes: the next clear is coded, with cleared false, since Related To kept its pill.
  await page.setContent(html);
  await page.evaluate(() => { cleared('who', 'Name'); document.querySelector('h2').replaceWith(document.querySelector('h2').cloneNode(true)); });
  await page.waitForSelector('#drop');
  await assert.rejects(form.setFields(f, { WhatId: '' }), (e) => e.code === 'LOCATOR_TIMEOUT' && e.evidence.cleared === false && e.evidence.apiName === 'WhatId');
});

// No org, the org's M5: an inline panel's only heading is 1 px, so a "" clear closes the dropdown with a click at its
// (5,5), which on Task and Event pages is the panel itself (measured on sfui-s4-map), never a section's toggle.
test('an inline Aura lookup cleared with "" closes its dropdown with no heading on screen, no org', { timeout: 90_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent(`<article id="panel" style="padding:20px"><h2 style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">Details</h2><button id="sect" aria-expanded="true" onclick="this.setAttribute('aria-expanded', 'false')">Information</button>
    <ul><li><span>Name</span><div id="who"><ul role="list" aria-label="Name - Current Selection: Old (Contact)"><li><div>Old</div><button onclick="cleared()">${AURA_REMOVE}</button></li></ul></div></li></ul>
    <div id="footer"><button>Save</button></div></article>
    <script>window.cleared = () => { who.innerHTML = '<input role="combobox" aria-label="Name"><div role="listbox"><a role="option" href="#">Recent</a></div>';
      setTimeout(() => document.addEventListener('mousedown', (e) => { if (!who.contains(e.target)) who.querySelector('[role=listbox]')?.remove(); }), 0); };</script>`);
  const f = { scope: page.locator('#panel'), footer: page.locator('#footer'), s: { page }, model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }] } };
  const t0 = Date.now();
  await form.setFields(f, { WhoId: '' });
  assert.ok(Date.now() - t0 < 15_000, `took ${Date.now() - t0} ms`);
  assert.equal(await page.getByRole('listbox').count(), 0, 'the dropdown closed');
  assert.equal(await page.locator('#sect').getAttribute('aria-expanded'), 'true', 'the section stayed open');
});

// No org, the gate's H-A: an edit's Aura pill renders about 1.5 s after the form (measured on sfui-s4-map), so a clear
// waits for it while the record holds a choice, and says so past the bound instead of clearing nothing.
test('an Aura lookup clear waits for a pill the record holds, no org', { timeout: 90_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  let who = '003C100000XZ8PWIA1';
  const paths = [];
  t.mock.method(api, 'call', async (s, path) => { paths.push(path); return { fields: { WhoId: { value: who } } }; });
  const late = (ms) => page.setContent(`${auraLookup('')}<script>box.innerHTML = '<input role="combobox" aria-label="Name">'; document.querySelector('[role=dialog]').insertAdjacentHTML('afterbegin', '<h2 onclick="box.querySelector(\\'[role=listbox]\\')?.remove()">Edit Task</h2>'); ${ms ? `setTimeout(() => pill('Old Contact'), ${ms})` : ''}</script>`);
  const f = { scope: page.getByRole('dialog'), s: { page }, recordId: '00T000000000001AAA', model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }] } };
  await late(1_500);
  await form.setFields(f, { WhoId: '' });
  await page.waitForTimeout(2_000); // past the pill's render, so a clear that did nothing shows it
  assert.equal(await page.getByRole('list', { name: /^Name - Current Selection/ }).count(), 0, 'the late pill was removed');
  assert.ok(paths.some((p) => p.includes('/ui-api/records/00T000000000001AAA') && p.includes('Task.WhoId')), paths.join());
  // A pill that never comes, while the record holds a choice: coded, nothing cleared.
  await late(0);
  await assert.rejects(form.setFields(f, { WhoId: '' }), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.cleared === false && /holds a Name/.test(e.message));
  // A Clear that does not take (the pill stays) is read back and refused, not left for the save.
  who = '003C100000XZ8PWIA1';
  await late(1);
  await page.waitForSelector('[aria-label^="Name - Current Selection"] button');
  await page.evaluate(() => { document.querySelector('[aria-label^="Name - Current Selection"] button').onclick = null; });
  await assert.rejects(form.setFields(f, { WhoId: '' }), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.cleared === true && e.evidence.got === 'Old Contact');
  // Control: a record with no choice has nothing to wait for.
  who = null;
  await late(0);
  const t0 = Date.now();
  await form.setFields(f, { WhoId: '' });
  assert.ok(Date.now() - t0 < 3_000, `took ${Date.now() - t0} ms`);
});

// No org, the gate's M-1 (G13D): a create has no record to say a lookup opened prefilled, so a "" clear with nothing
// to clear yet waits for a pill that renders 1.5 s late, and removes it.
test('an Aura lookup clear on a create waits for a prefilled pill that renders late, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const paths = [];
  t.mock.method(api, 'call', async (s, path) => { paths.push(path); return { fields: {} }; });
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }] } };
  await page.setContent(`${auraLookup('')}<script>box.innerHTML = '<input role="combobox" aria-label="Name">'; document.querySelector('[role=dialog]').insertAdjacentHTML('afterbegin', '<h2 onclick="box.querySelector(\\'[role=listbox]\\')?.remove()">New Task</h2>'); setTimeout(() => pill('Old Contact'), 1500);</script>`);
  await form.setFields(f, { WhoId: '' });
  await page.waitForTimeout(2_000); // past the pill's render, so a clear that did nothing shows it
  assert.equal(await page.getByRole('list', { name: /^Name - Current Selection/ }).count(), 0, 'the late prefilled pill was removed');
  assert.deepEqual([f.set.WhoId.confirm, f.set.WhoId.shown, paths], [true, '', []], 'marked for the create check, with no record read');
});

// No org, the gate's L-2: a required Aura lookup emptied (Task Assigned To) shows a box named "Assigned To Assigned To"
// (measured on sfui-s4-map), so the read-back finds no one box; with no pill left it is empty, and the save's block says the rest.
test('an emptied required Aura lookup reads back as empty, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const html = `<div role="dialog"><h2>Edit Task</h2><ul><li><span>Assigned To</span><div id="box"><ul role="list" aria-label="Assigned To - Current Selection: Ann (User)"><li><div>Ann</div>
    <button onclick="box.innerHTML='<input role=combobox aria-label=\\'Assigned To Assigned To\\'>'">${AURA_REMOVE}</button></li></ul></div></li></ul><button>Save</button></div>`;
  const field = (required) => ({ apiName: 'OwnerId', label: 'Assigned To', dataType: 'Reference', editable: true, required });
  await page.setContent(html);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [field(true)] } };
  await form.setFields(f, { OwnerId: '' });
  assert.equal(await page.getByRole('list', { name: /^Assigned To - Current Selection/ }).count(), 0);
  // Control: a lookup not required with no one box is still refused.
  await page.setContent(html);
  const g = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [field(false)] } };
  await assert.rejects(form.setFields(g, { OwnerId: '' }), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.got === 'no one box');
});

test('an Aura lookup removes its pill, picks a record row by name, and reads the new pill back, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent(auraLookup(auraRow('Ann Lee', 'Acme', 'ann') + auraRow('Bob Ray', 'Acme', 'bob')));
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }] } };
  await form.setFields(f, { WhoId: 'Bob Ray' });
  assert.equal(await page.evaluate(() => document.body.dataset.picked), 'bob');
  assert.equal(f.set.WhoId.confirm, undefined, 'a name pick needs no stored-id check');
  await assert.rejects(form.setFields(f, { WhoId: 'Cy Doe' }), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.options.join() === 'Ann Lee | Acme,Bob Ray | Acme' && e.evidence.cleared === true);
});

test('an Aura lookup given a record id picks the one row with its name, and refuses two as AMBIGUOUS, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const ANN = '003C100000XZ8PWIA1';
  t.mock.method(api, 'call', async (s, path) => {
    if (path === '/ui-api/object-info/Task') return { fields: { WhoId: { referenceToInfos: [{ apiName: 'Contact', nameFields: ['Name'] }, { apiName: 'Lead', nameFields: ['Name'] }] } } };
    return { apiName: 'Contact', fields: { Name: { value: 'Ann Lee' } } };
  });
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }] } };
  await page.setContent(auraLookup(auraRow('Ann Lee', 'Acme', 'ann') + auraRow('Ann Leeds', 'Acme', 'leeds')));
  await form.setFields(f, { WhoId: ANN });
  assert.equal(await page.evaluate(() => document.body.dataset.typed), 'Ann Lee', 'the id\'s record name was typed');
  assert.equal(await page.evaluate(() => document.body.dataset.picked), 'ann');
  assert.equal(f.set.WhoId.confirm, true, 'save checks the stored id');
  await page.setContent(auraLookup(auraRow('Ann Lee', 'Acme', 'ann') + auraRow('Ann Lee', 'Globex', 'other')));
  await assert.rejects(form.setFields(f, { WhoId: ANN }), (e) => e.code === 'AMBIGUOUS' && e.evidence.options.join() === 'Ann Lee | Acme,Ann Lee | Globex');
  assert.equal(await page.evaluate(() => document.body.dataset.picked), undefined, 'nothing was picked');
});

// No org, the gate's H-1 (TW): an Aura option carries its record id in its component's v.value (measured on sfui-s4-map,
// as admin and as the user), so a same-name twin listed alone or first is never picked for the id.
test('an Aura lookup given a record id picks the option whose component holds that id, never a twin, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [ANN, TWIN] = ['003C100000XZ8PWIA1', '003C100000XZ8PXIA1'];
  t.mock.method(api, 'call', async (s, path) => {
    if (path === '/ui-api/object-info/Task') return { fields: { WhoId: { referenceToInfos: [{ apiName: 'Contact', nameFields: ['Name'] }] } } };
    return { apiName: 'Contact', fields: { Name: { value: 'Ann Lee' } } };
  });
  const aura = '<script>window.$A = { getComponent: (g) => ({ getComponentValueProvider: () => ({ get: (k) => (k === \'v.value\' ? { id: g } : null) }) }) };</script>';
  const row = (id, second, where) => auraRow('Ann Lee', second, where).replace('<a ', `<a data-aura-rendered-by="${id}" `);
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }] } };
  // A twin listed alone is searched again, then NOT_SEARCHABLE_YET: the next test.
  await page.setContent(auraLookup(row(TWIN, 'Acme', 'twin') + row(ANN, 'Globex', 'ann')) + aura);
  await form.setFields(f, { WhoId: ANN });
  assert.equal(await page.evaluate(() => document.body.dataset.picked), 'ann', 'the option with the id, not the first');
  assert.equal(f.set.WhoId.shown, 'Ann Lee', 'the pill was read back');
  // F11: the id came from Aura's private runtime, so the save reads the stored id back (the next test).
  assert.deepEqual([f.set.WhoId.confirm, f.set.WhoId.id], [true, ANN], 'an Aura pick by id is checked at save');
});

// No org: a save that stays on the record still reads it back when an Aura lookup was set by id, and refuses another id.
test('a save checks the stored id of an Aura lookup set by id, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [id, ANN, OTHER] = ['00T000000000001AAA', '003C100000XZ8PWIA1', '003C100000XZ8PXIA1'];
  const view = `https://x.lightning.force.com/lightning/r/Task/${id}/view`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<div role="dialog"><ul role="list" aria-label="Name - Current Selection: Ann Lee (Contact)"><li><div>Ann Lee</div></li></ul><button onclick="this.parentNode.remove()">Save</button></div>' }));
  let rows = [];
  const rec = (who) => ({ fields: { SystemModstamp: { value: 'x' }, LastModifiedById: { value: '005' }, WhoId: { value: who }, Who: { displayValue: 'Ann Lee' } } });
  t.mock.method(api, 'call', async (s, path) => (path.includes('object-info') ? { fields: { WhoId: { relationshipName: 'Who' } } } : rows.shift()));
  const f = (confirm) => ({ scope: page.getByRole('dialog'), s: { page }, model: { fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }], objectApiName: 'Task' }, recordId: id, set: { WhoId: { value: ANN, kind: 'Reference', confirm, shown: 'Ann Lee' } } });
  await page.goto(view);
  rows = [rec(null), rec(ANN)];
  assert.deepEqual((await form.save(f(true))).values, { checked: ['WhoId'], mismatched: [], notChecked: [] });
  await page.goto(view);
  rows = [rec(null), rec(OTHER)];
  await assert.rejects(form.save(f(true)), (e) => e.code === 'SAVE_UNCONFIRMED' && e.evidence.values.mismatched[0].stored === OTHER);
  await page.goto(view);
  rows = [rec(null), rec(OTHER)];
  assert.equal((await form.save(f(false))).outcome, 'saved', 'control: no read-back without an id picked by name');
});

// No org, the gate's H-A (c): a lookup cleared with "" is checked against the record on a save that stays on it, on an
// Aura and on an LWC lookup, so a pill that came back after the clear can never read saved.
test('a save checks that a lookup cleared with "" is empty in the record, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [id, OLD] = ['00T000000000001AAA', '003C100000XZ8PWIA1'];
  const view = `https://x.lightning.force.com/lightning/r/Task/${id}/view`;
  let body = '';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  let rows = [];
  const rec = (who) => ({ fields: { SystemModstamp: { value: 'x' }, LastModifiedById: { value: '005' }, WhoId: { value: who }, Who: { displayValue: who && 'Old Contact' } } });
  t.mock.method(api, 'call', async (s, path) => (path.includes('object-info') ? { fields: { WhoId: { relationshipName: 'Who' } } } : rows.shift()));
  const fields = [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }];
  const save = async (shown, after) => {
    body = `<div role="dialog">${shown}<button onclick="this.parentNode.remove()">Save</button></div>`;
    await page.goto(view);
    rows = [rec(OLD), after];
    return form.save({ scope: page.getByRole('dialog'), s: { page }, model: { fields, objectApiName: 'Task' }, recordId: id, set: { WhoId: { value: '', kind: 'Reference', confirm: true, shown: '' } } });
  };
  const pill = '<ul role="list" aria-label="Name - Current Selection: Old Contact (Contact)"><li><div>Old Contact</div></li></ul>';
  await assert.rejects(save(pill, rec(OLD)), (e) => e.code === 'SAVE_UNCONFIRMED' && /does not hold an empty WhoId$/.test(e.message));
  await assert.rejects(save('<input role="combobox" aria-label="Name">', rec(OLD)), (e) => e.code === 'SAVE_UNCONFIRMED' && /an empty WhoId/.test(e.message));
  assert.deepEqual((await save('<input role="combobox" aria-label="Name">', rec(null))).values.checked, ['WhoId'], 'control: cleared in the record');
  // An LWC lookup's clear is checked the same way: setFields marks it for the save.
  await page.setContent(`<div role="dialog"><input role="combobox" aria-label="Name" value="Old Contact">
    <button onclick="document.querySelector('input').value=''">Clear Name Selection</button><button>Save</button></div>`);
  const g = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Account', fields } };
  await form.setFields(g, { WhoId: '' });
  assert.equal(g.set.WhoId.confirm, true);
});

// No org, the gate's M2 and L4: a save that stays on the record after an id picked by name compares the call's other
// fields as a left save does (the org trims text, drops 1,000's comma, lowercases an email), and names a field it does
// not hold as a record id only for a lookup; an id it could not compare is not proved.
test('a save that stays on the record compares every field as a left save does, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [id, ANN, OTHER] = ['00T000000000001AAA', '003C100000XZ8PWIA1', '003C100000XZ8PXIA1'];
  const view = `https://x.lightning.force.com/lightning/r/Task/${id}/view`;
  const pill = '<ul role="list" aria-label="Name - Current Selection: Ann Lee (Contact)"><li><div>Ann Lee</div></li></ul>';
  let body = '';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  let rows = [];
  t.mock.method(api, 'call', async (s, path) => (path.includes('object-info') ? { fields: { WhoId: { relationshipName: 'Who' } } } : rows.shift()));
  const kinds = { Description: ['Comments', 'TextArea'], Amount__c: ['Amount', 'Double'], Email__c: ['Email', 'Email'] };
  const typed = { Description: '  note  ', Amount__c: '1,000', Email__c: 'A@Example.com' };
  const fields = [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true },
    ...Object.entries(kinds).map(([apiName, [label, dataType]]) => ({ apiName, label, dataType, editable: true, ...(dataType === 'Double' && { role: 'textbox' }) }))];
  const set = { WhoId: { value: ANN, kind: 'Reference', confirm: true, shown: 'Ann Lee' }, ...Object.fromEntries(Object.entries(typed).map(([k, v]) => [k, { value: v, kind: kinds[k][1], rich: false, shown: v }])) };
  const rec = (who, more) => ({ fields: { SystemModstamp: { value: 'x' }, LastModifiedById: { value: '005' }, WhoId: { value: who }, Who: { displayValue: 'Ann Lee' }, ...more } });
  const org = { Description: { value: 'note' }, Amount__c: { value: 1000 }, Email__c: { value: 'a@example.com' } };
  const save = async (shown, after) => {
    // A number box's host holds its number (lane 10's blurred-box read), so Amount sits in a lightning-input.
    const box = (k, label) => `<label>${label}<input value="${typed[k]}"></label>`;
    body = `<div role="dialog">${shown}${Object.entries(kinds).map(([k, [label, kind]]) => (kind === 'Double' ? `<lightning-input>${box(k, label)}</lightning-input><script>document.querySelector('lightning-input').value = '${typed[k]}'</script>` : box(k, label))).join('')}<button onclick="this.parentNode.remove()">Save</button></div>`;
    await page.goto(view);
    rows = [rec(null, {}), after];
    return form.save({ scope: page.getByRole('dialog'), s: { page }, model: { fields, objectApiName: 'Task' }, recordId: id, set: structuredClone(set) });
  };
  assert.deepEqual((await save(pill, rec(ANN, org))).values.checked.sort(), ['Amount__c', 'Description', 'Email__c', 'WhoId']);
  await assert.rejects(save(pill, rec(ANN, { ...org, Description: { value: 'other' } })), (e) => e.code === 'SAVE_UNCONFIRMED' && /does not hold the value the form held for Description$/.test(e.message));
  await assert.rejects(save(pill, rec(OTHER, org)), (e) => e.code === 'SAVE_UNCONFIRMED' && /does not hold the record id given for WhoId$/.test(e.message));
  // The pill gone at Save: the id was not compared, so nothing proves it.
  await assert.rejects(save('', rec(OTHER, org)), (e) => e.code === 'SAVE_UNCONFIRMED' && /record id given for WhoId was not compared/.test(e.message));
});
