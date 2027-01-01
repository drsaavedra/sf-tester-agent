'use strict';

// form saves and creates on local pages, no org: blocked saves, error dialogs and covered create forms.
// Split from form.test.js so no CI shard waits on one long file.

const test = require('node:test');
const assert = require('node:assert/strict');
const { form, api, nav } = require('..');
const { SfUiError } = require('../src/errors');
const { auraLookup, auraRow, switcherLookup, ALERT_ID, underAlert } = require('./form-pages');

// No org, the review's N3 and N8: a save that left the record proves a confirm field (an id picked by name, a ""
// clear) as a save that stays does: compared, or held before; one not compared is SAVE_UNCONFIRMED.
test('a save that left the record proves a confirm field as one that stays does, no org', { timeout: 120_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [id, me, ANN] = ['00T000000000001AAA', '005000000000001AAA', '003C100000XZ8PWIA1'];
  const view = `https://x.lightning.force.com/lightning/r/Task/${id}/view`;
  const pill = '<ul role="list" aria-label="Name - Current Selection: Ann Lee (Contact)"><li><div>Ann Lee</div></li></ul>';
  let body = '';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  let rows = [];
  t.mock.method(api, 'call', async (s, path) => (path.includes('object-info') ? { fields: { WhoId: { relationshipName: 'Who' } } } : rows.shift()));
  const rec = (at, who) => ({ fields: { SystemModstamp: { value: at }, LastModifiedById: { value: me }, WhoId: { value: who }, Who: { displayValue: null } } });
  const fields = [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }];
  const save = async (shown, value, before, after) => {
    body = `<div role="dialog">${shown}<button onclick="history.pushState({}, '', '/lightning/o/Task/home'); this.parentNode.remove()">Save</button></div>`;
    await page.goto(view);
    rows = [rec('1', before), rec('2', after)];
    return form.save({ scope: page.getByRole('dialog'), s: { page, tokenUserId: me }, model: { fields, objectApiName: 'Task' }, recordId: id, set: { WhoId: { value, kind: 'Reference', confirm: true, shown: value && 'Ann Lee' } } });
  };
  // The pill gone at Save: the id was not compared, so nothing proves it.
  await assert.rejects(save('', ANN, null, ANN), (e) => e.code === 'SAVE_UNCONFIRMED' && /record id given for WhoId was not compared/.test(e.message));
  assert.deepEqual((await save(pill, ANN, null, ANN)).values.checked, ['WhoId'], 'control: compared');
  // A clear of a lookup the record held empty before proves nothing new, but nothing is left unproved either.
  assert.equal((await save('<input role="combobox" aria-label="Name">', '', null, null)).outcome, 'saved', 'held before');
});

test('an Aura lookup switches to the object of the id or of objects, by its plural label, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const LEAD = '00QC100000XZ8PWIA1';
  t.mock.method(api, 'call', async (s, path) => {
    if (path === '/ui-api/object-info/Task') return { fields: { WhoId: { referenceToInfos: [{ apiName: 'Contact', nameFields: ['Name'] }, { apiName: 'Lead', nameFields: ['Name'] }] } } };
    if (path === '/ui-api/object-info/Lead') return { labelPlural: 'Leads' };
    if (path === '/ui-api/object-info/Contact') return { labelPlural: 'Contacts' };
    return { apiName: 'Lead', fields: { Name: { value: 'Lee Ray' } } };
  });
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }, { apiName: 'Subject', label: 'Subject', dataType: 'ComboBox', editable: true }] } };
  const rows = { Contacts: auraRow('Lee Ray', 'Acme', 'contact'), Leads: auraRow('Lee Ray', 'Globex', 'lead') };
  const state = () => page.evaluate(() => [document.body.dataset.switched, document.body.dataset.picked]);
  await page.setContent(switcherLookup(rows));
  await form.setFields(f, { WhoId: LEAD });
  assert.deepEqual(await state(), ['Leads', 'lead'], 'by id: the record\'s object');
  await page.setContent(switcherLookup(rows));
  await form.setFields(f, { WhoId: 'Lee Ray' }, { objects: { WhoId: 'Lead' } });
  assert.deepEqual(await state(), ['Leads', 'lead'], 'by name: the object objects names');
  await page.setContent(switcherLookup(rows));
  await form.setFields(f, { WhoId: 'Lee Ray' }, { objects: { WhoId: 'Contact' } });
  assert.deepEqual(await state(), [undefined, 'contact'], 'the object shown already: no switch');
  await page.setContent(switcherLookup(rows));
  await form.setFields(f, { WhoId: 'Lee Ray' });
  assert.deepEqual(await state(), [undefined, 'contact'], 'no entry: the object shown');
  await page.setContent(switcherLookup(rows));
  await assert.rejects(form.setFields(f, { WhoId: 'Lee Ray' }, { objects: { WhoId: 'Account' } }), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.objects.join() === 'Contact,Lead');
  await assert.rejects(form.setFields(f, { Subject: 'x' }, { objects: { WhoId: 'Lead' } }), (e) => e.code === 'BAD_ARGS');
  await assert.rejects(form.setFields(f, { Subject: 'x' }, { objects: { Subject: 'Lead' } }), (e) => e.code === 'BAD_ARGS');
  await page.evaluate(() => document.querySelectorAll('[role=menuitem]')[1].remove()); // the menu offers Contacts only
  await assert.rejects(form.setFields(f, { WhoId: 'Lee Ray' }, { objects: { WhoId: 'Lead' } }), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.objects.join() === 'Contacts');
  assert.equal((await state())[1], undefined, 'nothing was picked');
});

test('a lookup option that is listed but takes no click says so, not that none is listed, no org', { timeout: 80_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const PARIS = '001C100000XVXrEIAX';
  await page.setContent(`<div role="dialog"><input role="combobox" aria-label="Parent Account">
    <div role="listbox" aria-label="Parent Account" style="position:relative"><div role="group" aria-label="Search Results">
    <div role="option" data-value="${PARIS}" onclick="document.body.dataset.picked='Paris'"><div>Acme</div><div>Account | Paris</div></div></div>
    <div style="position:absolute;inset:0"></div></div><button>Save</button></div>`);
  t.mock.method(api, 'call', async (s, path) => (path.startsWith('/ui-api/object-info/') ? { fields: { ParentId: { referenceToInfos: [{ apiName: 'Account', nameFields: ['Name'] }] } } } : { apiName: 'Account', fields: { Name: { value: 'Acme' } } }));
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Account', fields: [{ apiName: 'ParentId', label: 'Parent Account', dataType: 'Reference', editable: true }] } };
  const failed = (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.clickFailed === true && /listed, but every click on it failed/.test(e.message) && e.evidence.options.length === 1;
  await assert.rejects(form.setFields(f, { ParentId: PARIS }), failed);
  await assert.rejects(form.setFields(f, { ParentId: 'Acme' }), failed);
  assert.equal(await page.evaluate(() => document.body.dataset.picked), undefined, 'nothing was picked');
});

// No org: a create whose dialog closes but whose page never reaches a record is CREATE_UNCONFIRMED, never saved with no id.
test('a create-save that lands on no record page is CREATE_UNCONFIRMED, no org', { timeout: 40_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent('<div role="dialog"><button onclick="this.parentNode.remove()">Save</button></div>');
  const f = { scope: page.getByRole('dialog'), s: { page }, model: { fields: [] } };
  await assert.rejects(form.save(f), (e) => e.code === 'CREATE_UNCONFIRMED' && e.evidence.url === 'about:blank');
});

// No org, known-limit L2 (sfui-pool-1): a dialog over the New modal aria-hides it, so its role scope reads hidden while it
// still shows under that dialog, here one with a duplicate alert's name and no button to close it: FORM_COVERED in seconds, not CREATE_UNCONFIRMED at 15 s. Control: a modal that closes.
test('a dialog over the New modal that no button closes is FORM_COVERED, no org', { timeout: 90_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<main><button>New</button></main>' }));
  t.mock.method(api, 'call', async () => ({ createable: true, label: 'Account', recordTypeInfos: {} }));
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ objectApiName: 'Account', fields: [] }));
  const open = async (onSave) => {
    await page.goto('https://x.lightning.force.com/lightning/o/Account/home');
    await page.evaluate((js) => document.querySelector('button').addEventListener('click', () => {
      document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true" id="edit" aria-label="New Account"><button id="save">Save</button></div>');
      document.getElementById('save').addEventListener('click', new Function(js));
    }), onSave);
    return form.createRecord({ page }, 'Account', { timeout: 3_000 });
  };
  const alert = "document.getElementById('edit').setAttribute('aria-hidden', 'true'); document.body.insertAdjacentHTML('beforeend', '<div role=\"dialog\" aria-modal=\"true\" aria-label=\"Similar Records Exist\" style=\"position:fixed;inset:0;background:#fff\">View Duplicates</div>')";
  const covers = (e) => e.code === 'FORM_COVERED' && e.evidence.dialogs.join('|') === 'Similar Records Exist';
  let t0 = Date.now();
  await assert.rejects(form.save(await open(alert), { timeout: 4_000 }), covers);
  assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
  // The alert drawn 50 ms after the aria-hidden (Lightning's order is not measured): still FORM_COVERED.
  const [hide, draw] = alert.split('; ');
  t0 = Date.now();
  await assert.rejects(form.save(await open(`${hide}; setTimeout(() => { ${draw}; }, 50)`), { timeout: 4_000 }), covers);
  assert.ok(Date.now() - t0 < 10_000, `delayed took ${Date.now() - t0} ms`);
  t0 = Date.now();
  await assert.rejects(form.save(await open("document.getElementById('edit').remove()"), { timeout: 4_000 }), { code: 'CREATE_UNCONFIRMED' }); // control
  // The 15 s URL wait plus setup is about 15.1 s; the 2 s dialog wait on a removed modal makes it about 17.1 s.
  assert.ok(Date.now() - t0 < 16_200, `control took ${Date.now() - t0} ms`);
  // An unsized dialog left on the page while the modal reads hidden covers nothing: not FORM_COVERED with no dialog named.
  const bare = "document.getElementById('edit').setAttribute('aria-hidden', 'true'); document.body.insertAdjacentHTML('beforeend', '<div role=\"dialog\" style=\"width:0;height:0;overflow:hidden\"></div>')";
  await assert.rejects(form.save(await open(bare), { timeout: 4_000 }), { code: 'CREATE_UNCONFIRMED' });
});

// No org, the order measured on an org: a duplicate rule's popover aria-hides the form while it shows. After a good create
// it draws over the fading form, on the new record's page; on a duplicate the form stays, and a second Save goes through.
test('a create under a duplicate rule says saved, duplicate or blocked as it was, no org', { timeout: 90_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const ID = ALERT_ID;
  const open = await underAlert(t, page);
  const alone = async () => assert.equal(await page.getByRole('dialog').count(), 0, 'no alert is left for the next step');
  for (const name of ['Similar Records Exist', 'We hit a snag.']) {
    const f = await open(`land(); pop('${name}', 'Alike.'); setTimeout(() => edit.remove(), 400);`);
    const r = await form.save(f, { timeout: 4_000 });
    assert.deepEqual([r.outcome, r.recordId, r.pageErrors], ['saved', ID, ['Alike.']], `the record was made, under "${name}"`);
    await alone();
  }
  // The page can move on while the form fades: the id is the one it landed on.
  const moved = await form.save(await open("land(); pop('Similar Records Exist', 'Alike.'); setTimeout(() => history.pushState({}, '', '/lightning/page/home'), 200); setTimeout(() => edit.remove(), 400);"), { timeout: 4_000 });
  assert.deepEqual([moved.outcome, moved.recordId], ['saved', ID]);
  // An alert that shows a moment after the form went, or after a page that comes later still; and each of two alerts.
  const both = "pop('Similar Records Exist', 'Alike.'); pop('We hit a snag.', 'Wait.');";
  for (const [how, js, said] of [['late', "land(); edit.remove(); setTimeout(() => pop('Similar Records Exist', 'Alike.'), 250);", ['Alike.']], ['a late page', "edit.remove(); setTimeout(land, 300); setTimeout(() => pop('Similar Records Exist', 'Alike.'), 500);", ['Alike.']], ['two', `land(); ${both} setTimeout(() => edit.remove(), 400);`, ['Alike.', 'Wait.']]]) {
    const r = await form.save(await open(js), { timeout: 4_000 });
    assert.deepEqual([r.outcome, [...r.pageErrors].sort()], ['saved', said], how);
    await alone();
  }
  // It is in the evidence of a create whose value differs too, since it is closed by then.
  const named = { model: { objectApiName: 'Account', fields: [{ apiName: 'Name', label: 'Name', dataType: 'String', editable: true }] }, set: { Name: { value: 'Typed', kind: 'String', shown: 'Typed' } } };
  await assert.rejects(form.save({ ...(await open("land(); edit.remove(); pop('Similar Records Exist', 'Alike.');")), ...named }, { timeout: 4_000 }), (e) => e.code === 'CREATE_UNCONFIRMED' && assert.deepEqual([e.evidence.values.mismatched.length, e.evidence.pageErrors], [1, ['Alike.']]) === undefined);
  // As after a block, a page that drops a Save pressed within 1 s of the alert's close is not met by one.
  const f = await open("if (Date.now() - window.shutAt < 950) return; if (window.warned) { land(); edit.remove(); } else { window.warned = true; pop('Similar Records Exist', 'Alike.'); }");
  const first = await form.save(f, { timeout: 4_000 });
  assert.deepEqual(first, { outcome: 'duplicate', toasts: [], fieldErrors: [], pageErrors: ['Alike.'] });
  assert.equal((await form.save(f, { timeout: 4_000 })).recordId, ID, 'the second save goes through');
  // A second Save that the page drops is never saved.
  const dropped = { ...(await open("if (!window.warned) { window.warned = true; pop('Similar Records Exist', 'Alike.'); }")), recordId: ID };
  assert.equal((await form.save(dropped, { timeout: 2_000 })).outcome, 'duplicate');
  await assert.rejects(form.save(dropped, { timeout: 2_000 }), { code: 'SAVE_UNCONFIRMED' });
  // Drawn again by its first Close, and beside a panel that is not modal, before or after the panel shows.
  const pop = "pop('Similar Records Exist', 'Alike.');";
  const panel = `document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-label="Notes" style="position:fixed;right:0;bottom:0">Note</div>');`;
  for (const [how, js, open_] of [['again', `window.again = 1; ${pop}`, 0], ['panel', panel + pop, 1], ['a late alert beside a panel', `${panel} edit.setAttribute('aria-hidden', 'true'); setTimeout(() => { ${pop} }, 400);`, 1]]) {
    const r = await form.save(await open(js), { timeout: 4_000 });
    assert.deepEqual([r.outcome, r.pageErrors, r.errorDialogLeft], ['duplicate', ['Alike.'], undefined], how);
    assert.equal(await page.getByRole('dialog').count(), 1 + open_, `${how}: the alert is closed`);
  }
  const edit = await form.save({ ...(await open(pop)), recordId: ID }, { timeout: 4_000 });
  assert.deepEqual([edit.outcome, edit.pageErrors], ['duplicate', ['Alike.']], 'an edit');
  const stays = await form.save(await open(`window.again = 99; ${pop.replace('Alike.', '')}`), { timeout: 4_000 });
  assert.deepEqual([stays.outcome, stays.pageErrors, stays.errorDialogLeft], ['duplicate', [], true], 'an alert with no text that no Close takes away');
  // A dialog that goes right after its place was read is still the one named.
  const two = `edit.setAttribute('aria-hidden', 'true'); for (const n of ['One', 'Two']) { const d = document.createElement('div'); d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-label', n); d.style.cssText = 'position:fixed;inset:0';
    if (n === 'One') { const real = d.getBoundingClientRect.bind(d); d.getBoundingClientRect = () => { queueMicrotask(() => d.remove()); return real(); }; } document.body.append(d); }`;
  await assert.rejects(form.save(await open(two), { timeout: 4_000 }), (e) => e.code === 'FORM_COVERED' && e.evidence.dialogs.join() === 'One,Two');
  const blocked = await form.save(await open("pop('We hit a snag.', 'You cannot save this record.');"), { timeout: 4_000 });
  assert.deepEqual(blocked, { outcome: 'blocked', toasts: [], fieldErrors: [], pageErrors: ['You cannot save this record.'] });
});

// No org, measured on an org: over an inline edit and a console's New the alert leaves the form in the page's roles.
test('a duplicate alert that leaves the form in the page\'s roles is duplicate, no org', { timeout: 90_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const open = await underAlert(t, page);
  const once = "window.bare = true; if (window.warned) { land(); edit.remove(); } else { window.warned = true; pop('Similar Records Exist', 'Alike.'); }";
  for (const recordId of [undefined, ALERT_ID]) { // a console's New, an inline edit
    const f = { ...(await open(once)), recordId };
    const r = await form.save(f, { timeout: 8_000 });
    assert.deepEqual(r, { outcome: 'duplicate', toasts: [], fieldErrors: [], pageErrors: ['Alike.'] });
    assert.equal(await page.getByRole('dialog', { name: 'Similar Records Exist' }).count(), 0, 'the alert is closed');
    const again = await form.save(f, { timeout: 8_000 });
    assert.deepEqual([again.outcome, again.recordId], ['saved', ALERT_ID], 'the second save goes through');
  }
  // One that goes by itself leaves the form open with nothing written: never saved. Its size is read once it shows.
  const goes = "window.bare = true; const d = pop('Similar Records Exist', 'Alike.'); d.getBoundingClientRect = () => { d.remove(); return new DOMRect(); };";
  const gone = await form.save({ ...(await open(`land(); ${goes}`)), recordId: ALERT_ID }, { timeout: 8_000 });
  assert.deepEqual([gone.outcome, gone.pageErrors], ['duplicate', []]);
  // One that goes with the form is a save that went through.
  const both = await form.save(await open(goes.replace('d.remove();', 'd.remove(); edit.remove(); land();')), { timeout: 8_000 });
  assert.deepEqual([both.outcome, both.recordId], ['saved', ALERT_ID]);
});

// No org: Save pressed with sf_click drew the dialog, and sf_save then saves past it. stuck: no Close takes it away.
test('an error dialog that showed before this Save does not end its wait, no org', { timeout: 120_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const open = await underAlert(t, page);
  const goes = 'land(); edit.remove();';
  for (const [name, ends] of [['Similar Records Exist', 'duplicate'], ['We hit a snag.', 'blocked'], ['Record Form Error Dialog', 'blocked']]) {
    const old = `[aria-label="${name}"]`;
    // As measured, a Save within 1 s of a block is dropped.
    const slow = (then, stuck) => `window.bare = true; if (Date.now() - window.shutAt < 950) return; if (window.warned) { setTimeout(() => { ${then} }, 700); } else { window.warned = true; const d = pop('${name}', 'Alike.'); ${stuck ? "d.querySelector('button').onclick = null;" : ''} }`;
    for (const [how, recordId, then, stuck, outcome] of [
      ['a console New', undefined, goes, false, 'saved'], ['an inline edit', ALERT_ID, goes, false, 'saved'], ['a dialog that stays', ALERT_ID, goes, true, 'saved'],
      ['control: this Save raises its own', ALERT_ID, `pop('${name}', 'Alike too.');`, false, ends], ['control: a console New raises its own', undefined, `pop('${name}', 'Alike too.');`, false, ends],
      ['control: its own beside one that stays', ALERT_ID, `pop('${name}', 'Alike too.')`, true, ends], ['its own in the one that stays', ALERT_ID, `document.querySelector('${old} p').textContent = 'Alike too.'`, true, ends]].filter(([how]) => name !== 'Record Form Error Dialog' || /inline|own$/.test(how))) {
      const f = { ...(await open(slow(then, stuck))), recordId };
      await page.getByRole('button', { name: 'Save' }).click();
      assert.equal(await page.locator(old).count(), 1, 'the dialog shows before the save');
      const r = await form.save(f, { timeout: 8_000 });
      assert.deepEqual([r.outcome, r.pageErrors.map((x) => x.replace(`${name} `, ''))], [outcome, outcome === 'saved' ? [] : ['Alike too.']], `${name}: ${how}`);
    }
  }
  // One that stays with not a word changed is no sign of this Save, and its error says so.
  const f = { ...(await open("if (!document.querySelector('[aria-label^=We]')) pop('We hit a snag.', 'Alike.').querySelector('button').onclick = null; edit.removeAttribute('aria-hidden');")), recordId: ALERT_ID };
  await page.getByRole('button', { name: 'Save' }).click();
  const t0 = Date.now();
  await assert.rejects(form.save(f, { timeout: 2_000 }), (e) => e.code === 'SAVE_UNCONFIRMED' && /an error dialog from before it still shows/.test(e.message) && e.evidence.errorDialogLeft);
  assert.ok(Date.now() - t0 < 5_000, `took ${Date.now() - t0} ms`);
});

// No org: Lightning draws the alert twice, the second in place of the first (measured), and a look between the two finds
// no dialog over a form still aria-hidden. going: the first draw goes as its size is read, unsized or as the one named.
test('a look between the two draws of a duplicate alert is no closed form, no org', { timeout: 90_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const open = await underAlert(t, page);
  const twice = (going) => `const d = pop('Similar Records Exist', 'Alike.'); const real = d.getBoundingClientRect.bind(d);
    d.getBoundingClientRect = () => { setTimeout(() => pop('Similar Records Exist', 'Alike.'), 400); ${going} };`;
  for (const [how, going] of [['before it is named', 'd.remove(); return new DOMRect();'], ['after it is named', 'queueMicrotask(() => d.remove()); return real();']]) {
    const r = await form.save(await open(twice(going)), { timeout: 8_000 });
    assert.deepEqual([r.outcome, r.pageErrors, r.errorDialogLeft], ['duplicate', ['Alike.'], undefined], how);
  }
});

// No org, the gate's H1: a create left open by CREATE_UNCONFIRMED never drives a later dialog with a Save (the activity
// composer on an Account), and a create never names the page's own record as the one it made.
test('a create form belongs to its dialog and never returns the shown record, no org', { timeout: 90_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [ACCT, TASK] = ['001000000000009AAA', '00T000000000009AAA'];
  const dialog = (go) => `<div role="dialog"><input role="combobox" aria-label="Subject"><button onclick="${go}this.closest('[role=dialog]').remove()">Save</button></div>`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<main><button>New</button></main>' }));
  t.mock.method(api, 'call', async () => ({ createable: true, label: 'Task', recordTypeInfos: {} }));
  t.mock.method(nav, 'openList', async () => {});
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ objectApiName: 'Task', fields: [{ apiName: 'Subject', label: 'Subject', dataType: 'ComboBox', editable: true }] }));
  const open = async (url, go) => {
    await page.goto(url);
    await page.evaluate((html) => document.querySelector('button').addEventListener('click', () => document.body.insertAdjacentHTML('beforeend', html)), dialog(go));
    return form.createRecord({ page }, 'Task', { timeout: 3_000 });
  };
  const f = await open('https://x.lightning.force.com/lightning/o/Task/home', '');
  await form.setFields(f, { Subject: 'L11 one' });
  await assert.rejects(form.save(f), { code: 'CREATE_UNCONFIRMED' }); // E3: a split-view create opens no record page
  await page.goto(`https://x.lightning.force.com/lightning/r/Account/${ACCT}/view`); // E6: the Account's composer
  await page.evaluate((html) => document.body.insertAdjacentHTML('beforeend', html), dialog(''));
  await assert.rejects(form.setFields(f, { Subject: 'L11 two' }), { code: 'FORM_CLOSED' });
  await assert.rejects(form.save(f), { code: 'FORM_CLOSED' });
  assert.equal(await page.getByRole('combobox').inputValue(), '', 'nothing typed into the composer');
  // (b) A create opened over a record page whose Save stays on that page is unconfirmed, not that record.
  const g = await open(`https://x.lightning.force.com/lightning/r/Account/${ACCT}/view`, '');
  await assert.rejects(form.save(g), (e) => e.code === 'CREATE_UNCONFIRMED');
  // Control: a create that lands on its new record's page returns that id.
  const h = await open(`https://x.lightning.force.com/lightning/r/Account/${ACCT}/view`, `history.pushState({}, '', '/lightning/r/Task/${TASK}/view');`);
  assert.equal((await form.save(h)).recordId, TASK);
});

// No org, the gate's H-1 on a create: once the new record's id is known, each field the form set is compared with it,
// a lookup by id and a "" clear too; a blocked create reads nothing.
test('a create checks the new record against the fields the form set, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [NEW, ANN, OTHER] = ['00T000000000002AAA', '003C100000XZ8PWIA1', '003C100000XZ8PXIA1'];
  let body = '';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  let rec = null;
  const paths = [];
  t.mock.method(api, 'call', async (s, path) => { paths.push(path); return path.includes('object-info') ? { fields: { WhoId: { relationshipName: 'Who' } } } : rec; });
  const row = (who) => ({ fields: { SystemModstamp: { value: 'x' }, LastModifiedById: { value: '005' }, WhoId: { value: who }, Who: { displayValue: who && 'Ann Lee' } } });
  const fields = [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }];
  const pill = '<ul role="list" aria-label="Name - Current Selection: Ann Lee (Contact)"><li><div>Ann Lee</div></li></ul>';
  const save = async (shown, value, click, confirm) => {
    body = `<div role="dialog"><div id="banner"></div>${shown}<button onclick="${click || `history.pushState({}, '', '/lightning/r/Task/${NEW}/view'); this.parentNode.remove()`}">Save</button></div>`;
    await page.goto('https://x.lightning.force.com/lightning/o/Task/home');
    return form.save({ scope: page.getByRole('dialog'), s: { page }, model: { fields, objectApiName: 'Task' }, recordId: null, set: { WhoId: { value, kind: 'Reference', shown: value ? 'Ann Lee' : '', ...(confirm && { confirm }) } } });
  };
  // The review's N7: a confirm field the form no longer showed at Save was not compared, so the create is unproved.
  rec = row(ANN);
  await assert.rejects(save('', ANN, undefined, true), (e) => e.code === 'CREATE_UNCONFIRMED' && e.evidence.recordId === NEW && e.evidence.values.notChecked[0].apiName === 'WhoId'
    && /created, but the record id given for WhoId was not compared$/.test(e.message)); // worded as an edit's (the delta's row 9)
  assert.equal((await save('', ANN)).outcome, 'saved', 'control: a field not to confirm, not compared, is in notChecked only');
  rec = row(OTHER);
  await assert.rejects(save(pill, ANN), (e) => e.code === 'CREATE_UNCONFIRMED' && e.evidence.recordId === NEW && e.evidence.values.mismatched[0].stored === OTHER && e.evidence.object === 'Task');
  rec = row(ANN);
  await assert.rejects(save('<input role="combobox" aria-label="Name">', ''), (e) => e.code === 'CREATE_UNCONFIRMED' && e.evidence.values.mismatched[0].apiName === 'WhoId');
  const r = await save(pill, ANN);
  assert.deepEqual([r.outcome, r.recordId, r.values.checked], ['saved', NEW, ['WhoId']], 'control: the record holds the id set');
  // A blocked create stays blocked, with nothing read.
  paths.length = 0;
  const blocked = await save(pill, ANN, "banner.innerHTML='<span>Review the errors on this page.</span><ul><li><span class=errorsListLink>These required fields must be completed: Subject</span></li></ul>'");
  assert.deepEqual([blocked.outcome, paths], ['blocked', []]);
});

// No org: a create that set no field still names each sf_fill label that matched no field, with nothing read back.
test('a create lists the fill labels that matched no field, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const NEW = '00T000000000003AAA';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<div role="dialog"><button onclick="history.pushState({}, '', '/lightning/r/Task/${NEW}/view'); this.parentNode.remove()">Save</button></div>` }));
  const paths = [];
  t.mock.method(api, 'call', async (s, path) => { paths.push(path); return null; });
  const save = async (unmatched) => {
    await page.goto('https://x.lightning.force.com/lightning/o/Task/home');
    return form.save({ scope: page.getByRole('dialog'), s: { page }, model: { fields: [], objectApiName: 'Task' }, recordId: null, ...(unmatched && { unmatched }) });
  };
  const unmatched = [{ label: 'Notes', why: 'sf_fill typed into "Notes", which names no editable field of the form' }];
  const r = await save(unmatched);
  assert.deepEqual([r.outcome, r.recordId, r.values && r.values.notChecked, paths], ['saved', NEW, unmatched, []]);
  assert.equal((await save()).values, undefined, 'control: nothing set and nothing filled is not compared');
});

// No org, the org's M1: /ui-api/records gives Task.Who's displayValue as null (measured on sfui-s4-map), so a lookup
// picked by name is checked by the id its option carried; another record stored is still CREATE_UNCONFIRMED.
test('a create checks a lookup picked by name by the id of the option picked, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [NEW, ANN, OTHER] = ['00T000000000002AAA', '003C100000XZ8PWIA1', '003C100000XZ8PXIA1'];
  const aura = '<script>window.$A = { getComponent: (g) => ({ getComponentValueProvider: () => ({ get: (k) => (k === \'v.value\' ? { id: g } : null) }) }) };</script>';
  const body = auraLookup(auraRow('Ann Lee', 'Acme', 'ann').replace('<a ', `<a data-aura-rendered-by="${ANN}" `)) + aura;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  let rec;
  t.mock.method(api, 'call', async (s, path) => (path.includes('object-info') ? { fields: { WhoId: { relationshipName: 'Who' } } } : rec));
  const row = (who) => ({ fields: { SystemModstamp: { value: 'x' }, LastModifiedById: { value: '005' }, WhoId: { value: who }, Who: { displayValue: null } } });
  const create = async () => {
    await page.goto('https://x.lightning.force.com/lightning/o/Task/home');
    await page.evaluate((id) => document.querySelector('[role=dialog] > button').addEventListener('click', (e) => { history.pushState({}, '', `/lightning/r/Task/${id}/view`); e.target.parentNode.remove(); }), NEW);
    const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Task', fields: [{ apiName: 'WhoId', label: 'Name', dataType: 'Reference', editable: true }] } };
    await form.setFields(f, { WhoId: 'Ann Lee' });
    return form.save(f);
  };
  rec = row(ANN);
  const r = await create();
  assert.deepEqual([r.outcome, r.recordId, r.values.checked], ['saved', NEW, ['WhoId']]);
  rec = row(OTHER);
  // The delta's row 8: the evidence keeps the name typed beside the option id compared.
  await assert.rejects(create(), (e) => e.code === 'CREATE_UNCONFIRMED' && assert.deepEqual(e.evidence.values.mismatched, [{ apiName: 'WhoId', typed: ANN, stored: OTHER, name: 'Ann Lee' }]) === undefined
    && /does not hold the record picked by name for WhoId$/.test(e.message)); // row 12: no record id was given
});

// No org, the delta's row 14: an LWC lookup picked by name is checked by its option's data-value id, so a twin of the
// name stored instead is CREATE_UNCONFIRMED, though its name matches.
test('a create checks an LWC lookup picked by name by its option\'s data-value id, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [NEW, PARIS, LYON] = ['001000000000002AAA', '001C100000XVXrEIAX', '001C100000XZ8PWIA1'];
  const body = `<div role="dialog"><input role="combobox" aria-label="Parent Account"><div role="listbox" aria-label="Parent Account"><div role="group" aria-label="Search Results">
    <div role="option" data-value="${PARIS}"><div>Acme</div><div>Account | Paris</div></div></div></div>
    <button onclick="history.pushState({}, '', '/lightning/r/Account/${NEW}/view'); this.parentNode.remove()">Save</button></div>`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  let rec;
  t.mock.method(api, 'call', async (s, path) => (path.includes('object-info') ? { fields: { ParentId: { relationshipName: 'Parent' } } } : rec));
  const row = (id) => ({ fields: { SystemModstamp: { value: 'x' }, LastModifiedById: { value: '005' }, ParentId: { value: id }, Parent: { displayValue: 'Acme' } } });
  const create = async () => {
    await page.goto('https://x.lightning.force.com/lightning/o/Account/home');
    const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Account', fields: [{ apiName: 'ParentId', label: 'Parent Account', dataType: 'Reference', editable: true }] } };
    await form.setFields(f, { ParentId: 'Acme' });
    return form.save(f);
  };
  rec = row(LYON);
  await assert.rejects(create(), (e) => e.code === 'CREATE_UNCONFIRMED' && e.evidence.values.mismatched[0].stored === LYON);
  rec = row(PARIS);
  const r = await create();
  assert.deepEqual([r.outcome, r.recordId, r.values.checked], ['saved', NEW, ['ParentId']], 'control: the record holds the option\'s id');
});

// No org: an id-shaped value the API has no record for is typed and picked as a name, so a create that stores another
// record names it as picked by name, not as a record id given.
test('an id-shaped name picked by name is not described as an id, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const [NEW, NAME, PARIS, LYON] = ['001000000000002AAA', 'AcmeCorporation', '001C100000XVXrEIAX', '001C100000XZ8PWIA1'];
  const body = `<div role="dialog"><input role="combobox" aria-label="Parent Account"><div role="listbox" aria-label="Parent Account"><div role="group" aria-label="Search Results">
    <div role="option" data-value="${PARIS}"><div>${NAME}</div><div>Account | Paris</div></div></div></div>
    <button onclick="history.pushState({}, '', '/lightning/r/Account/${NEW}/view'); this.parentNode.remove()">Save</button></div>`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  let rec;
  t.mock.method(api, 'call', async (s, path) => {
    if (path.includes('object-info')) return { fields: { ParentId: { relationshipName: 'Parent', referenceToInfos: [{ apiName: 'Account', nameFields: ['Name'] }] } } };
    if (path.startsWith(`/ui-api/records/${NAME}`)) throw new SfUiError('API_ERROR', 'answered 404', { status: 404, errorCode: 'NOT_FOUND' });
    return rec;
  });
  const row = (id) => ({ fields: { SystemModstamp: { value: 'x' }, LastModifiedById: { value: '005' }, ParentId: { value: id }, Parent: { displayValue: NAME } } });
  const create = async () => {
    await page.goto('https://x.lightning.force.com/lightning/o/Account/home');
    const f = { scope: page.getByRole('dialog'), s: { page }, model: { objectApiName: 'Account', fields: [{ apiName: 'ParentId', label: 'Parent Account', dataType: 'Reference', editable: true }] } };
    await form.setFields(f, { ParentId: NAME });
    return form.save(f);
  };
  rec = row(LYON);
  await assert.rejects(create(), (e) => e.code === 'CREATE_UNCONFIRMED' && e.evidence.values.mismatched[0].stored === LYON
    && /does not hold the record picked by name for ParentId$/.test(e.message));
  rec = row(PARIS);
  assert.equal((await create()).outcome, 'saved', 'control: the record holds the option\'s id');
});

// No org: a Task dialog's picklist is an Aura <a role=combobox> named "Priority Normal" (label plus value, measured on
// sfui-s4-map) whose unnamed listbox sits in a popup outside the dialog; Assigned To shows a pill. None of them is missing.
test('an Aura picklist is found, set and read back, and a lookup pill is not missing, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const pick = (label, value, options) => `<li><span id="${label}-l">${label}</span><a role="combobox" href="#" aria-labelledby="${label}-l ${label}-v" aria-controls="${label}-lb"
    onclick="document.getElementById('${label}-lb').hidden=false;return false"><span id="${label}-v">${value}</span></a></li>`;
  const list = (label, options) => `<div id="${label}-lb" hidden><div role="listbox">${options.map((o) => `<a role="option" href="#" title="${o}" onclick="document.getElementById('${label}-v').textContent='${o}';this.closest('[hidden]') || (document.getElementById('${label}-lb').hidden=true);return false">${o}</a>`).join('')}</div></div>`;
  const dialog = `<div role=dialog><ul>${pick('Status', 'Not Started')}${pick('Priority', 'Normal')}
    <li><span>Assigned To</span><ul role="list" aria-label="Assigned To - Current Selection: Ann (User)"><li>Ann</li></ul></li></ul><button>Save</button></div>${list('Status', ['Not Started', 'Completed'])}${list('Priority', ['High', 'Normal', 'Low'])}`;
  t.mock.method(api, 'call', async () => ({ createable: true, label: 'Task', recordTypeInfos: {} }));
  t.mock.method(nav, 'openList', async () => {});
  const fields = [['Status', 'Status', 'Picklist'], ['Priority', 'Priority', 'Picklist'], ['OwnerId', 'Assigned To', 'Reference'], ['Gone__c', 'Gone', 'Picklist']]
    .map(([apiName, label, dataType]) => ({ apiName, label, dataType, editable: true }));
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ objectApiName: 'Task', fields }));
  await page.setContent(`<main><button onclick="document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(dialog).replace(/"/g, '&quot;')})">New</button></main>`);
  const f = await form.createRecord({ page }, 'Task', { timeout: 3_000 });
  assert.deepEqual(f.missing, ['Gone__c'], 'control: a picklist the dialog does not show is missing');
  await form.setFields(f, { Priority: 'High', Status: 'Completed' });
  assert.deepEqual(await page.locator('[id$="-v"]').allInnerTexts(), ['Completed', 'High']);
  await assert.rejects(form.setFields(f, { Priority: 'Urgent' }), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.options.join() === 'High,Normal,Low');
});

// No org: an Aura dialog blocks a save in place (measured on sfui-s4-map): "Review the errors on this page.", a list
// under the failing field's row, the banner's own list for the page. Its banner stays up through the next Save.
test('a save an Aura dialog blocks is outcome blocked with its field errors, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  const body = `<div role="dialog"><div id="banner"></div>
    <div role="listitem" class="forcePageBlockItem"><span>Related To</span><div id="what"></div></div>
    <div role="listitem" class="forcePageBlockItem"><span>Status</span><a role="combobox" href="#">Not Started</a></div>
    <button onclick="save()">Save</button></div>
    <script>window.save = () => setTimeout(() => (window.next || (() => {}))(), 200);
    window.block = () => { banner.innerHTML = '<span>Review the errors on this page.</span><ul><li><span class="errorsListLink">These required fields must be completed: Status</span></li></ul>';
      what.innerHTML = '<ul class="has-error" role="alert"><li class="form-element__help">You cannot relate an account to this task.</li></ul>'; };</script>`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  t.mock.method(api, 'call', async () => ({ fields: {} }));
  const f = { scope: page.getByRole('dialog'), s: { page }, recordId: id, model: { objectApiName: 'Task', fields: [{ apiName: 'WhatId', label: 'Related To' }, { apiName: 'Status', label: 'Status' }] } };
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  await page.evaluate(() => { window.next = window.block; });
  const t0 = Date.now();
  const r = await form.save(f);
  assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
  assert.deepEqual([r.outcome, r.fieldErrors, r.pageErrors], ['blocked', [{ apiName: 'WhatId', label: 'Related To', message: 'You cannot relate an account to this task.' }], ['These required fields must be completed: Status']]);
  await page.evaluate(() => { window.next = window.block; }); // blocked again: the banner never went away
  assert.equal((await form.save(f)).outcome, 'blocked');
  await page.evaluate(() => { window.next = () => document.querySelector('[role=dialog]').remove(); });
  assert.equal((await form.save(f)).outcome, 'saved', 'the stale banner is not a block once the dialog closes');
});

// No org, lane-11 C6: one Save can show the "We hit a snag." dialog and the inline "Record Form Error Dialog" together;
// the save is blocked with both dialogs' errors and closes each, not a strict-mode error on the two matches.
test('a save with both error dialogs shown is blocked, not a strict-mode error, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  const close = (label) => `<button title="${label}" onclick="this.parentNode.remove()">${label}</button>`;
  const snagged = `<div role="dialog" aria-label="We hit a snag.">${close('Close error dialog')}<ul><li><a href="#">Status</a></li><li>Something went wrong.</li></ul></div>`;
  const pop = `<div role="dialog" aria-label="Record Form Error Dialog">${close('Close')}<ul><li><a href="#">Subject</a></li></ul></div>`;
  const body = `<div id="form"><button onclick="setTimeout(() => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(snagged + pop).replace(/"/g, '&quot;')}), 200)">Save</button></div>`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  t.mock.method(api, 'call', async () => ({ fields: {} }));
  const f = { scope: page.locator('#form'), s: { page }, recordId: id, model: { objectApiName: 'Task', fields: [] } };
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  const t0 = Date.now();
  const r = await form.save(f, { timeout: 10_000 });
  assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
  assert.deepEqual([r.outcome, r.fieldErrors.map((e) => e.label), r.pageErrors], ['blocked', ['Status', 'Subject'], ['Something went wrong.']]);
  assert.equal(await page.getByRole('dialog').count(), 0, 'both error dialogs are closed');
});

// No org, D3: the Record Form Error Dialog drawn before the snag in the DOM: the snag is still read first, both listed.
test('a save showing both error dialogs reads the snag first and lists both, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  const close = (label) => `<button title="${label}" onclick="this.parentNode.remove()">${label}</button>`;
  const pop = `<div role="dialog" aria-label="Record Form Error Dialog">${close('Close')}<ul><li><a href="#">Subject</a></li><li>Another error.</li></ul></div>`;
  const snagged = `<div role="dialog" aria-label="We hit a snag.">${close('Close error dialog')}<ul><li><a href="#">Status</a></li><li>Something went wrong.</li></ul></div>`;
  const body = `<div id="form"><button onclick="setTimeout(() => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(pop + snagged).replace(/"/g, '&quot;')}), 200)">Save</button></div>`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  t.mock.method(api, 'call', async () => ({ fields: {} }));
  const f = { scope: page.locator('#form'), s: { page }, recordId: id, model: { objectApiName: 'Task', fields: [] } };
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  const r = await form.save(f, { timeout: 10_000 });
  assert.deepEqual([r.outcome, r.fieldErrors.map((e) => e.label), r.pageErrors], ['blocked', ['Status', 'Subject'], ['Something went wrong.', 'Another error.']]);
  assert.equal(await page.getByRole('dialog').count(), 0, 'both error dialogs are closed');
});

// No org: both error dialogs name one field and one message, and a dialog drawn again on Close: each is read once.
test('a save reads each error once and stops on a dialog drawn again, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  const items = '<ul><li><a href="#">Status</a></li><li>Something went wrong.</li></ul>';
  const close = (label, again) => `<button title="${label}" onclick="${again ? 'this.parentNode.replaceWith(this.parentNode.cloneNode(true))' : 'this.parentNode.remove()'}">${label}</button>`;
  const twice = `<div role="dialog" aria-label="We hit a snag.">${close('Close error dialog')}${items}</div><div role="dialog" aria-label="Record Form Error Dialog">${close('Close')}${items}</div>`;
  const again = `<div role="dialog" aria-label="We hit a snag.">${close('Close error dialog', true)}${items}</div>`;
  const body = (html) => `<div id="form"><button onclick="setTimeout(() => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(html).replace(/"/g, '&quot;')}), 200)">Save</button></div>`;
  t.mock.method(api, 'call', async () => ({ fields: {} }));
  const f = { scope: page.locator('#form'), s: { page }, recordId: id, model: { objectApiName: 'Task', fields: [] } };
  const pop = '<div role="dialog" aria-label="Record Form Error Dialog"><button title="Close" onclick="this.parentNode.remove()">Close</button><ul><li><a href="#">Subject</a></li></ul></div>';
  // The snag dialog shows only once the Record Form Error Dialog closes: it is still read.
  const late = `<div role="dialog" aria-label="Record Form Error Dialog"><button title="Close" onclick="this.parentNode.remove(); document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(`<div role="dialog" aria-label="We hit a snag.">${close('Close error dialog')}${items}</div>`).replace(/"/g, "'")})">Close</button><ul><li><a href="#">Subject</a></li></ul></div>`;
  for (const [html, open, fields] of [[twice, 0, ['Status']], [again, 1, ['Status']], [again + pop, 1, ['Status', 'Subject']], [late, 0, ['Subject', 'Status']]]) {
    await page.unrouteAll();
    await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: body(html) }));
    await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
    const t0 = Date.now();
    const r = await form.save(f, { timeout: 10_000 });
    assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
    assert.deepEqual([r.outcome, r.fieldErrors.map((e) => e.label), r.pageErrors, !!r.errorDialogLeft], ['blocked', fields, ['Something went wrong.'], !!open]);
    assert.equal(await page.getByRole('dialog').count(), open, 'a dialog drawn again on each Close stays, the other is read and closed');
  }
});

// No org: two "We hit a snag." dialogs shown at once, each with its own errors: both are read and closed.
test('a save reads every copy of one error dialog kind shown at once, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  const snag = (field, msg) => `<div role="dialog" aria-label="We hit a snag."><button title="Close error dialog" onclick="this.parentNode.remove()">Close error dialog</button><ul><li><a href="#">${field}</a></li><li>${msg}</li></ul></div>`;
  const body = `<div id="form"><button onclick="setTimeout(() => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(snag('Status', 'Something went wrong.') + snag('Subject', 'Another error.')).replace(/"/g, '&quot;')}), 200)">Save</button></div>`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  t.mock.method(api, 'call', async () => ({ fields: {} }));
  const f = { scope: page.locator('#form'), s: { page }, recordId: id, model: { objectApiName: 'Task', fields: [] } };
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  const r = await form.save(f, { timeout: 10_000 });
  assert.deepEqual([r.outcome, r.fieldErrors.map((e) => e.label), r.pageErrors, !!r.errorDialogLeft], ['blocked', ['Status', 'Subject'], ['Something went wrong.', 'Another error.'], false]);
  assert.equal(await page.getByRole('dialog').count(), 0, 'both copies are closed');
  // One Close that takes both copies: the second pass finds none and the save is handed back, not a 30 s wait.
  await page.unrouteAll();
  const both = body.replace(/this\.parentNode\.remove\(\)/g, "document.querySelectorAll('[role=dialog]').forEach((d) => d.remove())");
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: both }));
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  const t0 = Date.now();
  const r2 = await form.save(f, { timeout: 10_000 });
  assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
  assert.deepEqual([r2.outcome, r2.fieldErrors.map((e) => e.label), !!r2.errorDialogLeft], ['blocked', ['Status', 'Subject'], false]);
  // A copy whose Close does not hide it: the bounded pass ends, and it is handed back as left, not a 30 s raw TimeoutError.
  await page.unrouteAll();
  const stays = body.replace('this.parentNode.remove()', 'void 0');
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: stays }));
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  const proto = Object.getPrototypeOf(await page.locator('body').elementHandle());
  const real = proto.dispose;
  let disposed = 0;
  t.mock.method(proto, 'dispose', function counted(...a) { disposed += 1; return real.apply(this, a); });
  const t1 = Date.now();
  const r3 = await form.save(f, { timeout: 10_000 });
  assert.ok(Date.now() - t1 < 15_000, `took ${Date.now() - t1} ms`);
  assert.deepEqual([r3.outcome, r3.fieldErrors.map((e) => e.label), !!r3.errorDialogLeft], ['blocked', ['Status', 'Subject'], true]);
  assert.equal(disposed, 1, 'the pinned handle of the copy that stayed is disposed on the timeout path');
  // The close pass keeps to the save's timeout: a 2 s save does not wait the 5 s step bound on a Close that does not hide.
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  const t3 = Date.now();
  const r4 = await form.save(f, { timeout: 2_000 });
  assert.ok(Date.now() - t3 < 4_000, `took ${Date.now() - t3} ms`);
  assert.deepEqual([r4.outcome, !!r4.errorDialogLeft], ['blocked', true]);
  // A copy with no Close button to press is a fault, thrown with its locator within the 5 s bound, not a dialog left.
  await page.unrouteAll();
  const noClose = body.replace('>Close error dialog</button>', ' hidden>Close error dialog</button>');
  assert.notEqual(noClose, body, 'control: the first Close button was hidden');
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: noClose }));
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  const t2 = Date.now();
  await assert.rejects(form.save(f, { timeout: 10_000 }), (e) => e.name === 'TimeoutError' && /Close error dialog/.test(e.message));
  assert.ok(Date.now() - t2 < 15_000, `took ${Date.now() - t2} ms`);
  // A copy gone between the visibility check and its read: the bounded read ends the loop, not a 30 s raw TimeoutError.
  t.mock.restoreAll();
  t.mock.method(api, 'call', async () => ({ fields: {} }));
  const lp = Object.getPrototypeOf(page.locator('body'));
  const realHandle = lp.elementHandle;
  let vanished = 0;
  t.mock.method(lp, 'elementHandle', function gone(...a) {
    if (/We hit a snag/.test(this._selector)) { vanished += 1; return Promise.reject(Object.assign(new Error('read timed out'), { name: 'TimeoutError' })); }
    return realHandle.apply(this, a);
  });
  await page.unrouteAll();
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  const r5 = await form.save(f, { timeout: 10_000 });
  assert.deepEqual([r5.outcome, r5.fieldErrors.map((e) => e.label), vanished], ['blocked', ['Status', 'Subject'], 1]);
});

// No org: a snag that shows late in the save's bound, after slow reads before the Save, still gets its Close pressed.
test('a save closes an error dialog that shows late in its bound, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  const snag = '<div role="dialog" aria-label="We hit a snag."><button title="Close error dialog" onclick="this.parentNode.remove()">Close error dialog</button><ul><li><a href="#">Status</a></li></ul></div>';
  const body = `<div id="form"><button onclick="setTimeout(() => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(snag).replace(/"/g, '&quot;')}), 1000)">Save</button></div>`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  t.mock.method(api, 'call', async () => { await new Promise((r) => setTimeout(r, 1_500)); return { fields: {} }; }); // the read before the Save
  const f = { scope: page.locator('#form'), s: { page }, recordId: id, model: { objectApiName: 'Task', fields: [] } };
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  const r = await form.save(f, { timeout: 2_000 });
  assert.deepEqual([r.outcome, r.fieldErrors.map((e) => e.label), !!r.errorDialogLeft], ['blocked', ['Status'], false]);
  assert.equal(await page.getByRole('dialog').count(), 0, 'the late dialog is closed');
});

// No org: a block near the end of the save's timeout gets one close step, not a second whole timeout of slow closes.
test('a late block\'s close pass ends near the save timeout, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  const copy = '<div role="dialog" aria-label="We hit a snag."><button title="Close error dialog" onclick="const d = this.parentNode; setTimeout(() => d.remove(), 4000)">Close error dialog</button><ul><li><a href="#">Status</a></li></ul></div>';
  const body = `<div id="form"><button onclick="setTimeout(() => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(copy.repeat(4)).replace(/"/g, '&quot;')}), 9500)">Save</button></div>`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  t.mock.method(api, 'call', async () => ({ fields: {} }));
  const f = { scope: page.locator('#form'), s: { page }, recordId: id, model: { objectApiName: 'Task', fields: [] } };
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  const t0 = Date.now();
  const r = await form.save(f, { timeout: 10_000 });
  assert.ok(Date.now() - t0 < 17_000, `took ${Date.now() - t0} ms, past timeout + one 5 s close step + 2 s`);
  assert.deepEqual([r.outcome, r.fieldErrors.map((e) => e.label), !!r.errorDialogLeft], ['blocked', ['Status'], true]);
});

// No org, the gate's M-A: after a block, a corrected save the server answers after 7 s clears the errors at once and
// closes the dialog late; it is saved, not blocked. A Save clicked within 1 s of a block is dropped (measured), so a
// block is handed back after that settle and an at-once corrected save still lands.
test('a slow save after a block is saved, and a block is handed back after the drop window, no org', { timeout: 90_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  const body = `<div role="dialog"><div id="banner"></div>
    <div role="listitem" class="forcePageBlockItem"><span>Related To</span><div id="what"></div></div>
    <button onclick="save()">Save</button></div>
    <script>window.save = () => { if (Date.now() - (window.blockedAt || 0) < 1000) return; window.next(); };
    window.block = () => setTimeout(() => { window.blockedAt = Date.now(); banner.innerHTML = '<span>Review the errors on this page.</span>';
      what.innerHTML = '<ul class="has-error" role="alert"><li class="form-element__help">You cannot relate an account to this task.</li></ul>'; }, 200);
    window.slow = () => { what.innerHTML = ''; setTimeout(() => document.querySelector('[role=dialog]').remove(), 7000); };
    window.fast = () => setTimeout(() => document.querySelector('[role=dialog]').remove(), 200);</script>`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  t.mock.method(api, 'call', async () => ({ fields: {} }));
  const f = { scope: page.getByRole('dialog'), s: { page }, recordId: id, model: { objectApiName: 'Task', fields: [{ apiName: 'WhatId', label: 'Related To' }] } };
  const open = () => page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  await open();
  await page.evaluate(() => { window.next = window.block; });
  assert.equal((await form.save(f)).outcome, 'blocked', 'control: a real block, with its error');
  await page.waitForTimeout(1_000); // past the drop window, so this half does not lean on the settle
  await page.evaluate(() => { window.next = window.slow; });
  assert.equal((await form.save(f)).outcome, 'saved', 'a slow corrected save is not blocked');
  // The settle: a save at once after a block is not dropped.
  await open();
  await page.evaluate(() => { window.next = window.block; });
  assert.equal((await form.save(f)).outcome, 'blocked');
  await page.evaluate(() => { window.next = window.fast; });
  assert.equal((await form.save(f)).outcome, 'saved', 'the corrected save after the block landed');
});

// A Task edit dialog whose banner lists a page error (list) and that closes ms after the Save (close).
async function pageListPage(t) {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<div role="dialog"><div id="banner"></div>
    <button onclick="window.next()">Save</button></div>
    <script>window.list = (text) => { banner.innerHTML = '<span>Review the errors on this page.</span><ul><li><span class="errorsListLink">' + text + '</span></li></ul>'; };
    window.close = (ms) => setTimeout(() => document.querySelector('[role=dialog]').remove(), ms);</script>` }));
  t.mock.method(api, 'call', async () => ({ fields: {} }));
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  return { page, f: { scope: page.getByRole('dialog'), s: { page }, recordId: id, model: { objectApiName: 'Task', fields: [{ apiName: 'Subject', label: 'Subject' }] } } };
}
const REQUIRED = 'These required fields must be completed: Subject';

// No org, the org's M2 (N2): an earlier block's page list keeps its nodes through a corrected save the server answers
// late, and a new block draws new ones (measured on sfui-s4-map), so only a new error blocks this save.
test('a corrected save is not blocked by the page list an earlier block left, no org', { timeout: 90_000 }, async (t) => {
  const { page, f } = await pageListPage(t);
  await page.evaluate((m) => { window.next = () => window.list(m); }, REQUIRED);
  assert.deepEqual((await form.save(f)).pageErrors, [REQUIRED], 'control: the first block');
  await page.waitForTimeout(1_000);
  const again = await form.save(f);
  assert.deepEqual([again.outcome, again.pageErrors], ['blocked', [REQUIRED]], 'a second real block, same text, new nodes');
  await page.waitForTimeout(1_000);
  await page.evaluate(() => { window.next = () => window.close(7_000); });
  assert.equal((await form.save(f)).outcome, 'saved', 'the corrected save the server answered after 7 s');
});

// No org, N6: under a stale banner a save gets 5 s to close before its errors are read, so a server's block that lands
// seconds after the Save (the org's N1 conflict, at 6.4 s) is blocked then, not at the save's bound.
test('a block that lands seconds after a save under a stale banner is read then, no org', { timeout: 90_000 }, async (t) => {
  const { page, f } = await pageListPage(t);
  await page.evaluate((m) => { window.next = () => window.list(m); }, REQUIRED);
  await form.save(f);
  await page.waitForTimeout(1_000);
  const MODIFIED = 'This record was modified by User User during your edit session.';
  await page.evaluate((m) => { window.next = () => setTimeout(() => window.list(m), 4_500); }, MODIFIED);
  const t0 = Date.now();
  const r = await form.save(f, { timeout: 20_000 });
  assert.deepEqual([r.outcome, r.pageErrors], ['blocked', [MODIFIED]]);
  assert.ok(Date.now() - t0 < 12_000, `took ${Date.now() - t0} ms`);
});

// A Task edit dialog that blocks in place as an Aura dialog does: banner1 shows its banner, err the field error.
async function blockedPage(t) {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '00T000000000001AAA';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<div role="dialog"><div id="banner"></div>
    <div role="listitem" class="forcePageBlockItem"><span>Related To</span><div id="what"></div></div>
    <button onclick="window.next()">Save</button></div>
    <script>window.banner1 = () => { banner.innerHTML = '<span>Review the errors on this page.</span>'; };
    window.err = () => { what.innerHTML = '<ul class="has-error" role="alert"><li class="form-element__help">You cannot relate an account to this task.</li></ul>'; };</script>` }));
  t.mock.method(api, 'call', async () => ({ fields: {} }));
  await page.goto(`https://x.lightning.force.com/lightning/r/Task/${id}/view`);
  return { page, f: { scope: page.getByRole('dialog'), s: { page }, recordId: id, model: { objectApiName: 'Task', fields: [{ apiName: 'WhatId', label: 'Related To' }] } } };
}

// No org, the gate's M-2 (G13C): a stale banner, no error and a dialog that never closes, reached past the save's own
// bound, ends coded at once; the wait is never given 0 ms, which Playwright reads as no limit.
test('a block wait reached past the bound ends coded, not a hang, no org', { timeout: 60_000 }, async (t) => {
  const { page, f } = await blockedPage(t);
  await page.evaluate(() => { window.next = () => setTimeout(window.banner1, 200); });
  await assert.rejects(form.save(f, { timeout: 10_000 }), { code: 'SAVE_UNCONFIRMED' });
  await page.waitForTimeout(1_000);
  await page.evaluate(() => { window.next = () => {}; });
  let timer;
  const hung = new Promise((res) => { timer = setTimeout(() => res('HUNG past 25 s'), 25_000); });
  const r = await Promise.race([form.save(f, { timeout: 3_000 }).then((x) => x.outcome, (e) => e.code), hung]);
  clearTimeout(timer);
  assert.notEqual(r, 'HUNG past 25 s');
});
// No org, the gate's L-3: a banner with no error and a dialog that never closes ends at the bound in the coded result.
test('a banner with no error and a dialog that never closes is unconfirmed at the bound, no org', { timeout: 60_000 }, async (t) => {
  const { page, f } = await blockedPage(t);
  await page.evaluate(() => { window.next = () => setTimeout(window.banner1, 200); });
  const t0 = Date.now();
  await assert.rejects(form.save(f, { timeout: 6_000 }), (e) => e.code === 'SAVE_UNCONFIRMED' && /did not close within 6000 ms/.test(e.message));
  assert.ok(Date.now() - t0 < 12_000, `took ${Date.now() - t0} ms`);
});
// No org, G4-3: a Save that sends the page elsewhere, onto a dialog that neither closes nor blocks, ends coded at the
// bound, not in the race's raw TimeoutError.
test('a save whose page leaves without a sign is coded, not a raw timeout, no org', { timeout: 60_000 }, async (t) => {
  const { page, f } = await blockedPage(t);
  await page.evaluate(() => { window.next = () => { location.href = '/lightning/o/Task/home'; }; });
  await assert.rejects(form.save(f, { timeout: 4_000 }), (e) => e.code === 'SAVE_UNCONFIRMED' && /within 4000 ms/.test(e.message) && /Task\/home/.test(e.evidence.url));
});
// No org, G4-3: the same bound reached under a modal the Save opened names that modal, not an unconfirmed save.
test('a save that opens a covering dialog without a sign is FORM_COVERED, no org', { timeout: 60_000 }, async (t) => {
  const { page, f } = await blockedPage(t);
  await page.evaluate(() => { window.next = () => document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true" aria-label="Pick a thing">x</div>'); });
  await assert.rejects(form.save(f, { timeout: 4_000 }), (e) => e.code === 'FORM_COVERED' && e.evidence.dialogs.includes('Pick a thing') && !e.unpressed);
  // The dialog is there before the next save, so that one presses nothing and says so.
  await assert.rejects(form.save(f, { timeout: 4_000 }), (e) => e.code === 'FORM_COVERED' && e.unpressed === true);
});
// No org, the gate's L-1 (G13A): a field error that renders after the 3 s read is read once more at the bound, so the
// save is blocked with it, not unconfirmed.
test('a block whose field error renders late is blocked at the bound, no org', { timeout: 60_000 }, async (t) => {
  const { page, f } = await blockedPage(t);
  await page.evaluate(() => { window.next = () => setTimeout(() => { window.banner1(); setTimeout(window.err, 4_000); }, 200); });
  const r = await form.save(f, { timeout: 8_000 });
  assert.deepEqual([r.outcome, r.fieldErrors], ['blocked', [{ apiName: 'WhatId', label: 'Related To', message: 'You cannot relate an account to this task.' }]]);
});

// No org, the delta's row 1: Aura re-draws a field error on every block (measured on sfui-s4-map, Assigned To empty),
// so one drawn before the first Save and a second block both name the field, in seconds.
test('a field error re-drawn by each block names its field, no org', { timeout: 90_000 }, async (t) => {
  const { page, f } = await blockedPage(t);
  const field = [{ apiName: 'WhatId', label: 'Related To', message: 'You cannot relate an account to this task.' }];
  await page.evaluate(() => { window.banner1(); window.err(); window.next = () => setTimeout(() => { window.banner1(); window.err(); }, 200); });
  for (const which of ['drawn before the first Save', 'a second block']) {
    const t0 = Date.now();
    const r = await form.save(f, { timeout: 20_000 });
    assert.deepEqual([r.outcome, r.fieldErrors], ['blocked', field], which);
    assert.ok(Date.now() - t0 < 10_000, `${which} took ${Date.now() - t0} ms`);
    await page.waitForTimeout(1_000);
  }
});

test('a save that another save overtook gives the conflict dialog, says where it was cut, and fails when it cannot be read, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const id = '001000000000001AAA';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto(`https://x.lightning.force.com/lightning/r/Account/${id}/view`);
  t.mock.method(api, 'call', async () => ({ fields: { SystemModstamp: { value: '1' }, LastModifiedById: { value: '005' } } }));
  const save = async (values, over = '') => {
    const text = Array.from({ length: values }, (_, i) => `<p>Your value ${i} beside the value of the other user</p>`).join('');
    await page.setContent(`<div role="dialog" id="edit"><button onclick="document.getElementById('keep').hidden = false">Save</button></div>
      <div role="dialog" id="keep" aria-label="Choose values to keep" hidden><div style="position:relative">${text}${over}</div></div>`);
    return form.save({ scope: page.locator('#edit'), s: { page, tokenUserId: '005' }, model: { fields: [], objectApiName: 'Account' }, recordId: id, set: {} });
  };
  const small = await save(2);
  assert.equal(small.outcome, 'conflict');
  assert.match(small.snapshot, /Your value 1 beside the value of the other user$/);
  assert.match((await save(2, '<div style="position:absolute;inset:0;background:#fff"></div>')).snapshot, /\n- covered: "Your value 0 beside/);
  assert.match((await save(200)).snapshot, /Your value 199 beside the value of the other user$/); // about 12,000 characters
  assert.match((await save(600)).snapshot, /\n\[cut at 20000 of \d+ characters\]/);
  const { ariaSnapshot } = Object.getPrototypeOf(page.locator('main'));
  t.after(() => { Object.getPrototypeOf(page.locator('main')).ariaSnapshot = ariaSnapshot; });
  Object.getPrototypeOf(page.locator('main')).ariaSnapshot = async () => { throw new Error('the dialog could not be read'); };
  await assert.rejects(save(2), /the dialog could not be read/);
  let bound;
  Object.getPrototypeOf(page.locator('main')).ariaSnapshot = async (opts) => { bound = opts?.timeout; throw Object.assign(new Error('ran out'), { name: 'TimeoutError' }); };
  await assert.rejects(save(2), (e) => e.code === 'TIMEOUT' && /showed, but it could not be read in 10 s\. Look with sf_modal/.test(e.message) && e.evidence.recordId === id);
  assert.equal(bound, 10_000, 'the read ends well inside a client limit of 60 s');
});
