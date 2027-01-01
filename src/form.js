'use strict';

// The record edit form (the Edit dialog or inline edit), driven from discover.formModel: fields by role + accessible name, never XPath.
const { SfUiError } = require('./errors');
const nav = require('./nav');
const discover = require('./discover');
const api = require('./api');
const { armToasts, raised, boxValue, readBack, replaceText, NUMBER, hostNumber, plainNumber, typeNumber, openRich, richGroup, lost, snapshot, ariaOf, cut, DIALOG_MAX, marked, within } = require('./act');
const lwc = require('./lwc');
const action = require('./action');
const { requireEnglish, controlsOf, lastClickOf, settledCount } = require('./session');
const { NO_NAME, CLOSE_ERROR } = require('./modal');
const { composed } = require('./composed');
const { sameValue, multiSet } = require('./assert');
const { dateOk, instantOf } = require('./iso');
const A = require('./anchors');

// Role the edit form gives each UI API data type; anything not listed renders as a textbox. A ComboBox (a Task's
// Subject) is typed into like text.
const ROLE = { Picklist: 'combobox', ComboBox: 'combobox', Reference: 'combobox', Time: 'combobox', Int: 'spinbutton', Double: 'spinbutton', Currency: 'spinbutton', Percent: 'spinbutton', Boolean: 'checkbox' };

// A datetime is a group of a Date textbox and a Time combobox, a multi-select a group of Available and Chosen
// listboxes; a required group's name is prefixed "required".
const GROUP = ['DateTime', 'MultiPicklist'];
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// An Aura picklist (a Task's Status) is an <a role=combobox> named by its label and its value: "Priority Normal". One
// whose longer label starts the same ("Priority Reason None") is another picklist.
const auraName = (f, { label }) => {
  const longer = (f.model?.fields || []).filter((x) => x.dataType === 'Picklist' && x.label.startsWith(`${label} `));
  return new RegExp(`^${esc(label)} ${longer.map((x) => `(?!${esc(x.label.slice(label.length + 1))}( |$))`).join('')}`);
};
const groupOf = (f, label) => f.scope.getByRole('group', { name: new RegExp(`^(required)?${esc(label)}$`) });
const COORDINATE = /__(Latitude|Longitude)__s$/; // its box is a text one, which parses no number
const locate = (f, field) => {
  // A Geolocation draws group "Spot" with textboxes "Latitude" and "Longitude", whatever the model labels a part.
  const part = COORDINATE.exec(field.apiName);
  if (part && field.itemLabel) return groupOf(f, field.itemLabel).getByRole('textbox', { name: part[1], exact: true });
  if (GROUP.includes(field.dataType)) return groupOf(f, field.label);
  const exact = f.scope.getByRole(field.role || ROLE[field.dataType] || 'textbox', { name: field.label, exact: true });
  return field.dataType === 'Picklist' ? exact.or(f.scope.getByRole('combobox', { name: auraName(f, field) }).and(f.scope.locator('a'))) : exact;
};

// A caller that names the form model it expects (pageLayout, dynamicForms) is refused another one, so a route
// checked on a page layout goes red once the page moves to Dynamic Forms instead of passing on the new form.
function expectSource(model, source) {
  if (source && model.source !== source) throw new SfUiError('SOURCE_MISMATCH', `the form comes from ${model.source}, not ${source}`, { source: model.source, expected: source });
  return model;
}

// A console can bring back a form or an override left in a tab: one there before the press is not what it opens.
const OLD = 'data-sf-tester-before';
const markOld = (s) => s.page.locator(`${A.formTab}, ${A.overrideForm}`).evaluateAll((els, m) => els.forEach((el) => el.setAttribute(m, '')), OLD);
// Where a form with that footer button opens: a dialog, or for a New in a console app a tab of its own (measured). A dialog
// inside an override, or around one, is the component's own.
const hostOf = (s, name) => {
  const has = s.page.getByRole('button', { name, exact: true });
  const standard = s.page.getByRole('dialog').and(s.page.locator(`:not(${A.overrideForm} *)`)).filter({ hasNot: s.page.locator(A.overrideForm) });
  return standard.filter({ has }).or(s.page.locator(`${A.formTab}:not([${OLD}])`).filter({ has }));
};
// Waits for it and returns { host }, or { custom } for a component that overrides the action, with its snapshot: that opens
// as a page, no standard form. One that opens the standard dialog itself shows under it, so the dialog wins.
async function opened(s, button, timeout) {
  const host = hostOf(s, button);
  const custom = s.page.locator(`${A.overrideForm}:not([${OLD}])`).filter({ visible: true }).first();
  await host.or(custom).first().waitFor({ timeout });
  if (await host.count()) return { host };
  await host.or(custom.getByRole('textbox')).or(custom.getByRole('combobox')).first().waitFor({ timeout: 5_000 }).catch((e) => { if (e.name !== 'TimeoutError') throw e; }); // it draws late
  if (await host.count()) return { host };
  return { custom: { customForm: true, url: s.page.url(), next: 'a custom component overrides this action and is open now, no standard form: go on with sf_fill and sf_click, then read the record with sf_api', snapshot: await snapshot(custom) } };
}

async function editRecord(s, recordId, { timeout = 30_000, actionTimeout = 10_000, source } = {}) {
  await nav.openRecord(s, recordId);
  const model = expectSource(await discover.formModel(s, recordId, { mode: 'Edit', flexiPageApiName: await discover.renderedPage(s) }), source);
  await markOld(s);
  await action.press(s, 'Edit', { actionTimeout, recordId });
  const { host, custom } = await opened(s, 'Save', timeout);
  return custom || formOf(s, recordId, model, host);
}

// The New form for an object, from the Create layout of the record type chosen, or from the record page the dialog
// follows when that page is Dynamic Forms (measured: it shows the page's fields).
const createRecord = (s, ...args) => nav.tellReload(s, () => openNew(s, ...args));
async function openNew(s, objectApiName, { recordType, timeout = 30_000 } = {}) {
  nav.segment(objectApiName);
  // Refused from object-info before any page: no create access, or a record type to choose that the caller did not name.
  const info = await api.call(s, `/ui-api/object-info/${objectApiName}`);
  if (!info.createable) throw new SfUiError('ACTION_NOT_AVAILABLE', `this user cannot create ${objectApiName}`, { objectApiName });
  const types = discover.recordTypesOf(info);
  const names = types.map((r) => r.name);
  if (recordType != null && !names.includes(recordType)) throw new SfUiError('VALUE_NOT_FOUND', `${objectApiName} offers this user no record type "${recordType}"`, { objectApiName, recordType, recordTypes: names });
  // The picker of several types asks first; the caller names one, since New alone would stop at the picker.
  if (types.length > 1 && recordType == null) throw new SfUiError('RECORD_TYPE_REQUIRED', `${objectApiName} asks for a record type first; pass recordType`, { objectApiName, recordTypes: names });
  // New is pressed on the object home as a user does: a button named New or New <object label>, or that item in the
  // home's overflow menu (the Task split view). A home with none is the answer, never a reason to open the form by URL.
  const home = await nav.openList(s, objectApiName, undefined, { timeout });
  // A custom page in place of the home has its own New, whose dialog is no standard form: never pressed.
  if (home?.customHome) throw new SfUiError('CUSTOM_HOME', `the ${objectApiName} home is a custom page with no standard New form: open it with sf_open_list, then use sf_click and sf_fill`, { objectApiName, url: s.page.url(), snapshot: await snapshot(home) });
  const label = esc(String(info.label || '').trim());
  await markOld(s);
  const main = home?.consolePanel ? home : s.page.getByRole('main'); // the side panel has a New of its own, beside another tab
  // New or New <label>, as a button or a menu item; both showing, the exact New, so neither clashes; two of the one
  // pressed are AMBIGUOUS naming each (F23): pressing the first would be a guess.
  const news = (at, role) => ({ exact: at.getByRole(role, { name: 'New', exact: true }), named: at.getByRole(role, { name: new RegExp(`^New${label ? ` ${label}` : ''}$`) }) });
  const pressNew = async ({ exact, named }) => {
    const pickOf = async () => ((await exact.count()) ? exact : named);
    let pick = await pickOf();
    let n = await pick.count();
    // Two can be a redraw: look again a second later, picking again, since the exact New wins when both show.
    if (n > 1) { await s.page.waitForTimeout(1_000); pick = await pickOf(); n = await pick.count(); }
    if (!n) { // none can be mid-redraw too: wait for a New, then give what came back the same second look
      await exact.or(named).first().waitFor({ timeout: Math.min(timeout, 10_000) }).catch((e) => { if (e.name !== 'TimeoutError') throw e; throw none(); });
      pick = await pickOf();
      n = await settledCount(s.page, pick);
      if (!n) throw none();
    }
    if (n > 1) throw new SfUiError('AMBIGUOUS', `the ${objectApiName} home shows ${n} New controls, so the press would be a guess. No tool opens this form from one of them (a New pressed with sf_click leaves no form for sf_set_fields or sf_save), so end BLOCKED and name both controls`, { objectApiName, controls: await controlsOf(pick) });
    return pick.first().click({ timeout });
  };
  const button = news(main, 'button');
  const more = main.getByRole('button', { name: action.MORE });
  const none = () => new SfUiError('ACTION_NOT_AVAILABLE', `the ${objectApiName} home shows no New button`, { objectApiName });
  await button.exact.or(button.named).or(more).first().waitFor({ timeout: Math.min(timeout, 10_000) }).catch((e) => {
    if (e.name !== 'TimeoutError') throw e; // a closed page is not a missing button
    throw none();
  });
  if (await button.exact.or(button.named).count()) await pressNew(button);
  else {
    await more.first().click({ timeout });
    const item = news(s.page, 'menuitem');
    await item.exact.or(item.named).first().waitFor({ timeout: 5_000 }).catch((e) => { if (e.name !== 'TimeoutError') throw e; throw none(); });
    await pressNew(item);
  }
  if (recordType != null) {
    const { host: picker, custom } = await opened(s, 'Next', timeout);
    if (custom) return custom;
    // The radio is a hidden Aura input; its label text takes the click, as a user's would. The radio read is that
    // label's own, never one found by name, since a type's description joins its name; gone or unchecked, in time.
    const text = picker.getByText(recordType, { exact: true });
    await text.click({ timeout });
    const checked = await text.evaluate((el) => el.closest('label')?.control?.checked === true, null, { timeout: Math.min(timeout, 1_000) }).catch((e) => { if (e.name !== 'TimeoutError') throw e; return false; });
    if (!checked) throw new SfUiError('VALUE_NOT_SET', `the record type picker did not take "${recordType}"`, { objectApiName, recordType });
    await picker.getByRole('button', { name: 'Next', exact: true }).click({ timeout });
  }
  const { host, custom } = await opened(s, 'Save', timeout);
  if (custom) return custom;
  await requireEnglish(s);
  const recordTypeId = recordType != null ? types.find((r) => r.name === recordType).recordTypeId : undefined;
  const flexiPageApiName = await discover.renderedPage(s, { create: objectApiName });
  const model = await discover.formModel(s, null, { mode: 'Create', objectApiName, recordTypeId, flexiPageApiName });
  return formOf(s, null, model, host);
}

// A compound field (BillingAddress, a Contact's Name) is on the form as its parts, which all carry its label.
// ponytail: matched by that label, so a relabelled one is only "not on this user's form".
function notOnForm(model, apiName) {
  const plain = (v) => `${v ?? ''}`.replace(/__c$/, '').replace(/[\W_]/g, '');
  const parts = model.fields.filter((x) => plain(x.itemLabel) === plain(apiName)).map((x) => x.apiName);
  return new SfUiError('FIELD_NOT_ON_FORM', parts.length > 1 ? `${apiName} is a compound field: name its parts, ${parts.join(', ')}` : `${apiName} is not on this user's form`, { apiName, ...(parts.length > 1 && { parts }) });
}

// Inline edit: a view field's pencil ("Edit <label>") turns the detail panel into a form with a footer Save.
// ponytail: the detail panel must be on screen (its tab open); a field only in another panel is not reached.
async function editInline(s, recordId, apiName, { timeout = 30_000, actionTimeout = 10_000, source } = {}) {
  await nav.openRecord(s, recordId);
  const model = expectSource(await discover.formModel(s, recordId, { mode: 'Edit', flexiPageApiName: await discover.renderedPage(s) }), source);
  const field = model.fields.find((x) => x.apiName === apiName);
  if (!field) throw notOnForm(model, apiName);
  // The detail panel's pencil first: a header action can share its name (a Task's "Edit Comments"). When the panel
  // has none (Dynamic Forms), the page's.
  const named = { name: `Edit ${field.itemLabel || field.label}`, exact: true };
  const inPanel = s.page.locator(A.detailPanel).getByRole('button', named);
  const pencilOf = async () => ((await inPanel.count()) ? inPanel : s.page.getByRole('button', named));
  let pencil = await pencilOf();
  // The detail panel may sit in a tab that is not open: the FlexiPage says which; a standard page names it Details.
  if (!(await pencil.isVisible())) {
    const page = await discover.renderedPage(s);
    const place = page && (await discover.lwcOnPage(s, page, 'detailPanel', { numbered: false }));
    const details = s.page.getByRole('tab', { name: 'Details', exact: true });
    if (place) await lwc.openTabs(s, place);
    else if ((await details.count()) === 1) await details.click();
    pencil = await pencilOf();
  }
  await pencil.waitFor({ timeout: actionTimeout }).catch(() => {
    throw new SfUiError('ACTION_NOT_AVAILABLE', `no "Edit ${field.itemLabel || field.label}" pencil on screen for ${recordId}: no edit access, or the detail panel is not open`, { recordId, apiName });
  });
  await pencil.click();
  // The edit's Save is its form footer's, so a component on the page with a Save of its own does not clash with it.
  const footer = s.page.locator(A.formFooter).filter({ has: s.page.getByRole('button', { name: 'Save', exact: true }) });
  const save = footer.getByRole('button', { name: 'Save', exact: true });
  await save.waitFor({ timeout });
  // Scoped to the panel (or, on a Dynamic Forms page, the record page) while it has a Save, so the scope
  // disappears, as a dialog does, once edit mode ends.
  const panel = s.page.locator(A.detailPanel).filter({ has: save });
  const f = await formOf(s, recordId, model, (await panel.count()) ? panel : s.page.locator(A.recordHome).filter({ has: save }));
  // The panel and its footer stay after edit mode ends (measured), so the form under a dialog is its Save, marked.
  await save.evaluate((el, m) => el.setAttribute('data-sf-tester-save', m), f.mark);
  return Object.assign(f, { footer, marked: s.page.locator(`[data-sf-tester-save="${f.mark}"]`) });
}

// The form object setFields and save work on, with the editable fields the form failed to show.
async function formOf(s, recordId, model, open) {
  // The form is the element it opened in, marked: once that closes, another dialog with a Save is never this form.
  const mark = `f${Date.now()}${Math.random().toString(36).slice(2)}`;
  await open.evaluateAll((els, m) => els.forEach((el) => el.setAttribute('data-sf-tester-form', m)), mark);
  const marked = s.page.locator(`[data-sf-tester-form="${mark}"]`);
  const f = { s, page: s.page, recordId, model, mark, marked, scope: open.and(marked) };
  // A field can render after Save (a lookup on a cold page), so each gets 2 s, in parallel, before it counts as missing.
  const want = model.fields.filter((x) => x.editable && !x.conditional); // a rule may hide a conditional one
  const late = await Promise.all(want.map((field) => shownOf(f, field).first().waitFor({ state: 'attached', timeout: 2_000 })
    .then(() => null, (e) => { if (e.name !== 'TimeoutError') throw e; return field.apiName; })));
  f.missing = late.filter(Boolean);
  return f;
}

// Navigation closes the edit dialog, so a form object can outlive it; say so instead of waiting on nothing.
const gone = (f) => new SfUiError('FORM_CLOSED', `the edit form for ${f.recordId || 'the new record'} is no longer open`, { recordId: f.recordId });
// The form's own tab in a console, when another one is selected: the form is there, and its tab brings it back.
async function behind(f) {
  // A tab with unsaved changes is named with its marker first: "* New Account".
  const tab = f.marked && (await f.marked.and(f.s.page.locator(`:not(${A.endedEdit} *)`)).evaluateAll((els) => [...document.querySelectorAll('[role=tab][aria-selected="false"]')]
    .filter((t) => els.some((el) => document.getElementById(t.getAttribute('aria-controls'))?.contains(el)))
    .map((t) => (t.querySelector('.dirtyMarker') ? `* ${t.title}` : t.title))[0]));
  return tab && new SfUiError('FORM_BEHIND', `the form for ${f.recordId || 'the new record'} is in the tab "${tab}", behind the one that shows: press it with sf_click role tab, then go on`, { recordId: f.recordId, tab });
}
async function stillOpen(f) {
  if (!(await isOpen(f))) throw (await behind(f)) || gone(f);
  await uncovered(f);
}

// A dialog over the form takes every action until it closes: one gone within 5 s (a nested New just saved) is waited
// out, else the form names it, so nothing waits 30 s on it or reaches it.
async function uncovered(f) {
  for (const end = Date.now() + 5_000; !(await free(f)); await f.s.page.waitForTimeout(250)) if (Date.now() > end) return covered(f);
}

// A modal not yet aria-hidden over the form covers it too: the first second of a lookup's New Contact (measured).
const free = async (f) => (await f.scope.count()) > 0 && !(await f.s.page.evaluate((m) => [...document.querySelectorAll('[role=dialog][aria-modal="true"]')].some((d) => {
  const r = d.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && !d.closest('[aria-hidden="true"]') && !d.closest(`[data-sf-tester-form="${m}"]`) && !d.querySelector(`[data-sf-tester-form="${m}"]`);
}), f.mark).catch(async (e) => { throw (await isOpen(f)) ? e : gone(f); })); // a navigation destroys the context

// The names of the sized dialogs shown that are not the form's own; with has, every one holding it (cancel's forms),
// else the modal ones if any (free's cover).
const others = async (f, has) => {
  const all = has ? f.s.page.getByRole('dialog').filter({ has }) : f.s.page.getByRole('dialog');
  // Named in the one read: a dialog can go, or be drawn anew, before a second one.
  const names = await all.evaluateAll(composed((els, [m, every]) => {
    const shown = els.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.closest(m) && !e.querySelector(m); });
    const modal = shown.filter((e) => e.getAttribute('aria-modal') === 'true');
    return (every || !modal.length ? shown : modal).map(labelOf);
  }), [`[data-sf-tester-form="${f.mark}"]`, !!has]);
  return names.map((n) => n || NO_NAME);
};

async function covered(f, read) { // read: the dialogs a caller just read with the form open, so it is not read again
  if (!read && !(await isOpen(f))) throw gone(f); // the form closed during the wait: no dialog is over it
  const dialogs = read ?? await others(f).catch(async (e) => { throw (await isOpen(f)) ? e : gone(f); }); // as free: a navigation
  throw new SfUiError('FORM_COVERED', `the form for ${f.recordId || 'the new record'} is under the dialog ${dialogs.map((d) => `"${d}"`).join(', ')}: finish or close that dialog first`, { recordId: f.recordId, dialogs });
}

// A dialog over the form (a lookup's New Account, Choose values to keep) hides it from the page's roles for a while: its
// marked element still showing under a dialog is the form still open.
const isOpen = async (f) => (await f.scope.count()) > 0 || (!!f.marked && (await f.marked.first().isVisible()) && (await f.s.page.getByRole('dialog').count()) > 0);

function fieldOf(f, apiName) {
  const field = f.model.fields.find((x) => x.apiName === apiName);
  if (!field) throw notOnForm(f.model, apiName);
  if (!field.editable) throw new SfUiError('FIELD_NOT_EDITABLE', `${apiName} is read-only for this user`, { apiName });
  return field;
}

// A lookup's search name for a record id, read as the user with every target's name fields (the API skips the rest).
// 400 or 404, which an id-shaped name gets too, is a miss; 403 (a record this user cannot read) is VALUE_NOT_FOUND.
async function lookupName(f, field, id) {
  const targets = (await api.call(f.s, `/ui-api/object-info/${f.model.objectApiName}`)).fields[field.apiName].referenceToInfos;
  const wanted = targets.flatMap((t) => t.nameFields.map((n) => `${t.apiName}.${n}`)).join(',');
  const rec = await api.call(f.s, `/ui-api/records/${id}?optionalFields=${wanted}`).catch((e) => {
    if (e.code !== 'API_ERROR' || ![400, 403, 404].includes(e.evidence.status)) throw e;
    if (e.evidence.status === 403) throw new SfUiError('VALUE_NOT_FOUND', `${field.label}: this user cannot read record ${id} (403 ${e.evidence.errorCode || ''})`.trim(), { apiName: field.apiName, value: id, status: 403, errorCode: e.evidence.errorCode });
    return { miss: { status: e.evidence.status, errorCode: e.evidence.errorCode } };
  });
  if (rec.miss) return rec;
  const name = (rec.fields.Name || Object.values(rec.fields).find((v) => v.value) || {}).value;
  if (!name) throw new SfUiError('VALUE_NOT_FOUND', `record ${id} has no name for the ${field.label} search`, { apiName: field.apiName, value: id });
  return { name, apiName: rec.apiName };
}

// A lookup to several objects searches the one its switcher shows ("Name—Current Selection: Contacts, Pick an object");
// another is chosen from the switcher's menu by its plural label, as a user does. No switcher: nothing to choose.
const switcherOf = (f, field, objects) => f.scope.getByRole('button', objects ? { name: `${field.label}—Current Selection: ${objects}, Pick an object`, exact: true }
  : { name: new RegExp(`^${esc(field.label)}—Current Selection: .*, Pick an object$`) }); // objects: the one shown, else any
async function switchTo(f, field, object) {
  const switcher = switcherOf(f, field);
  if (!(await switcher.count())) return;
  const { labelPlural } = await api.call(f.s, `/ui-api/object-info/${object}`);
  const showing = switcherOf(f, field, labelPlural);
  if (await showing.count()) return;
  await switcher.click();
  const item = f.s.page.getByRole('menuitem', { name: labelPlural, exact: true });
  if (!(await item.first().waitFor({ timeout: 5_000 }).then(() => true, () => false))) {
    const objects = (await f.s.page.getByRole('menuitem').allInnerTexts()).map((t) => t.trim());
    await f.s.page.keyboard.press('Escape');
    throw new SfUiError('VALUE_NOT_FOUND', `${field.label} offers no ${labelPlural} in its object menu`, { apiName: field.apiName, object, objects });
  }
  await item.first().click();
  await showing.waitFor({ timeout: 5_000 }).catch((e) => {
    if (e.name !== 'TimeoutError') throw e; // a closed page is not a switch that did not take
    throw new SfUiError('VALUE_NOT_SET', `${field.label} did not switch to ${labelPlural}`, { apiName: field.apiName, object });
  });
}

// An Aura lookup (a Task's Name and Related To) shows its choice as a pill in a list "<label> - Current Selection: …".
const pillOf = (f, field) => f.scope.getByRole('list', { name: new RegExp(`^${esc(field.label)} - Current Selection`) });
// A Rich Text Area shows a group with a toolbar and no textbox until a click mounts its editor (F-cascade-3).
const richOf = (f, field) => richGroup(f.scope, field.label);
const shownOf = (f, field) => (field.dataType === 'Reference' ? locate(f, field).or(pillOf(f, field))
  : field.dataType === 'TextArea' ? locate(f, field).or(richOf(f, field)) : locate(f, field));

// Types the record name (clearing the old choice once any id is read) and picks the first-line match once two reads
// agree; two such options are AMBIGUOUS. A record id types its name and picks the option with that id, or when no
// option carries one, the one with its name (save then checks the stored id).
async function setLookup(f, field, input, value, { timeout = 10_000, object: named } = {}) {
  const v = value == null ? '' : String(value);
  const read = nav.isId(v) ? await lookupName(f, field, v) : null; // before the clear, so a failed read keeps the choice
  // The object to search: an id's own, else the one the caller names, which the field must look up.
  const object = read && !read.miss ? read.apiName : named;
  if (named && object !== named) throw new SfUiError('BAD_ARGS', `${field.label}: record ${v} is a ${object}, not the ${named} objects names`, { apiName: field.apiName, value, object, named });
  if (named && object === named) {
    const offered = (await api.call(f.s, `/ui-api/object-info/${f.model.objectApiName}`)).fields[field.apiName].referenceToInfos.map((t) => t.apiName);
    if (!offered.includes(named)) throw new SfUiError('VALUE_NOT_FOUND', `${field.label} looks up ${offered.join(', ')}, not ${named}`, { apiName: field.apiName, object: named, objects: offered });
  }
  const clear = f.scope.getByRole('button', { name: `Clear ${field.label} Selection`, exact: true })
    .or(pillOf(f, field).getByRole('button', { name: 'To remove the selected record, press Backspace or Del.', exact: true }));
  let cleared = (await clear.count()) > 0; // a failure after this says so: a save would write a blank
  // An edit's Aura pill renders a moment after the form: a clear waits for it while the record holds a choice.
  if (!cleared && v === '' && f.recordId && (await holdsChoice(f, field))) {
    cleared = await clear.first().waitFor({ timeout }).then(() => true, () => false);
    if (!cleared) throw new SfUiError('VALUE_NOT_SET', `${field.label}: record ${f.recordId} holds a ${field.label}, but the form showed none to clear in ${timeout} ms`, { apiName: field.apiName, value, cleared: false });
  }
  // A create has no record to say a lookup opened prefilled, so its clear gives a late pill 3 s to show.
  if (!cleared && v === '' && !f.recordId) cleared = await clear.first().waitFor({ timeout: 3_000 }).then(() => true, () => false);
  const pilled = cleared && (await pillOf(f, field).count()) > 0;
  // From the Clear on, any failure is coded, a raw one too (its whole text, and for a timeout the page), and says
  // whether the old choice is gone.
  const coded = (done) => (e) => {
    if (e instanceof SfUiError) throw Object.assign(e, { evidence: { ...e.evidence, cleared: done } });
    throw Object.assign(new SfUiError(e.name === 'TimeoutError' ? 'LOCATOR_TIMEOUT' : 'UNEXPECTED', `${field.label}: ${e.message}`, { apiName: field.apiName, value, cleared: done, ...(e.name === 'TimeoutError' && { url: f.s.page.url() }) }), { cause: e });
  };
  if (cleared) await clear.click({ timeout }).catch(coded(false));
  // An Aura pill's removal opens its recent-records dropdown over the next field, a moment later; a click on the
  // dialog's heading, or an inline panel's corner, closes it (a blur does not, Tab picks a row, Escape closes the form).
  if (v === '') {
    if (pilled) await closeDropdown(f, field).catch(coded(true));
    return emptied(f, field, value).catch(coded(cleared)); // read back, as a set value is
  }
  // The read-back is inside the coded error too, so its VALUE_NOT_SET says the old choice is gone.
  // A record this user reads that its search does not list yet (another user's, made a moment ago): search again, 60 s in all.
  const end = Date.now() + 60_000;
  const attempt = (ms) => pick(f, field, input, value, v, read, ms, object) // a search again: 3 s, as the full-search row shows at once
    .catch((e) => (e.code === 'NOT_SEARCHABLE_YET' && Date.now() + 3_000 <= end ? input.fill('').then(() => attempt(3_000)) : Promise.reject(e)));
  const set = attempt(timeout).then((picked) => picked && pickedBack(f, field, input, value, picked));
  return cleared ? set.catch(coded(true)) : set;
}

// An Aura pick turns into a pill, whose first line is the name, after a moment in which its box still shows; any other
// lookup's box holds the name.
async function pickedBack(f, field, input, value, picked) {
  const pill = pillOf(f, field).getByRole('listitem').first();
  const got = picked.aura ? await pill.waitFor({ timeout: 5_000 }).then(async () => (await pill.innerText()).split('\n')[0], () => '') : await input.inputValue();
  landed(field, value, picked.name, got.trim());
  return picked;
}

// A clear is read back as empty: no pill and an empty box, within 3 s of the Clear (an Aura pill leaves a moment later).
async function emptied(f, field, value) {
  let got;
  for (const end = Date.now() + 3_000; Date.now() < end; await f.s.page.waitForTimeout(250)) if ((got = ((await shownIn(f, field)) || [])[0]) === '') return;
  // An emptied required lookup's box is renamed ("Assigned To Assigned To", measured): with no pill it is empty.
  if (got === undefined && field.required && !(await pillOf(f, field).count())) return;
  landed(field, value, '', got ?? 'no one box');
}

// Whether the edit's record holds a value for the lookup, read as the user (the record the form edits).
async function holdsChoice(f, field) {
  const o = f.model.objectApiName;
  const r = await api.call(f.s, `/ui-api/records/${f.recordId}?optionalFields=${o}.${field.apiName}`);
  return !!(r.fields[field.apiName] && r.fields[field.apiName].value);
}

async function closeDropdown(f, field) {
  const dropdown = f.scope.getByRole('listitem').filter({ has: f.s.page.getByRole('combobox', { name: field.label, exact: true }) }).getByRole('listbox').first();
  if (!(await dropdown.waitFor({ timeout: 3_000 }).then(() => true, () => false))) return;
  // An inline edit's panel shows no heading (its h2 is 1 px, measured): a click in its corner closes the dropdown.
  await (f.footer ? f.scope.first().click({ position: { x: 5, y: 5 }, timeout: 5_000 }) : f.scope.getByRole('heading').first().click({ timeout: 5_000 }));
  await dropdown.waitFor({ state: 'hidden', timeout: 5_000 });
}

// The typing and the pick of setLookup, after any Clear.
async function pick(f, field, input, value, v, read, timeout, object) {
  const miss = read && read.miss; // typed as a name, as before ids were taken
  const id = read && !miss ? v.slice(0, 15) : null;
  const name = id ? read.name : v;
  const hasId = (d) => d.slice(0, 15) === id;
  if (object) await input.waitFor().then(() => switchTo(f, field, object)); // the switcher draws with the box
  await input.click();
  await input.fill(name);
  // An Aura lookup's listbox has no name and its record rows are <a role=option>, in the field's own row.
  const aura = f.scope.getByRole('listitem').filter({ has: f.s.page.getByRole('combobox', { name: field.label, exact: true }) });
  const named = f.scope.getByRole('listbox', { name: field.label, exact: true });
  const listbox = named.or(aura.getByRole('listbox')).first();
  const options = named.getByRole('group', { name: 'Search Results' }).getByRole('option').or(aura.locator('a[role="option"]'));
  let names = [];
  let ids = [];
  let texts = [];
  const row = (j) => `${texts[j].split('\n').map((l) => l.trim()).filter(Boolean).join(' | ')}${ids[j] ? ` (${ids[j]})` : ''}`;
  let last;
  let unsettled = false; // the last read differed from the one before it, so nothing was tried on it
  let clickFailed = false; // the option was listed and settled, and a click on it failed
  for (const end = Date.now() + timeout; Date.now() < end; await f.s.page.waitForTimeout(250)) {
    // The dropdown sometimes closes over the typed text, before or during the pick; a click reopens it.
    if (!(await listbox.isVisible())) await input.click();
    // An Aura row's id is in its component's value only (ui:autocompleteOption v.value.id, measured as admin and user):
    // Aura's private runtime, so if it changes the id reads '' and the pick falls back to the by-name path (fails closed).
    const rows = await options.evaluateAll((els) => els.map((el) => [el.innerText, el.getAttribute('data-value') || (() => { try { return $A.getComponent(el.getAttribute('data-aura-rendered-by')).getComponentValueProvider().get('v.value').id || ''; } catch { return ''; } })()]));
    texts = rows.map(([t]) => t);
    names = texts.map((t) => t.split('\n')[0].trim());
    ids = rows.map(([, d]) => d);
    const seen = JSON.stringify(rows);
    unsettled = seen !== last;
    if (unsettled) { last = seen; continue; }
    const byName = id && names.length && !ids.some(Boolean); // no option carries an id: by its name, checked at save
    const isAura = !(await named.count()); // before the click, which closes an LWC lookup's named listbox
    if (id && !byName) {
      const k = ids.findIndex(hasId);
      if (k >= 0) { if (await options.nth(k).click({ timeout: 2_000 }).then(() => true, () => false)) return { name, aura: isAura, id: ids[k], byId: true }; clickFailed = true; }
      continue;
    }
    const twins = names.flatMap((n, j) => (n === name ? [row(j)] : []));
    if (twins.length > 1) throw new SfUiError('AMBIGUOUS', byName ? `${twins.length} ${field.label} options are named "${name}" and none carries an id, so record ${value} cannot be told apart` : `${twins.length} ${field.label} records are named "${value}"; pass the record id`, { apiName: field.apiName, value, options: twins });
    const i = names.indexOf(name);
    if (i >= 0) { if (await options.nth(i).click({ timeout: 2_000 }).then(() => true, () => false)) return { name, byName, aura: isAura, id: ids[i], ...(!id && { typed: true }) }; clickFailed = true; }
  }
  const listed = id ? ids.some(hasId) || (!ids.some(Boolean) && names.includes(name)) : names.includes(name);
  const changing = unsettled && listed;
  const failed = !changing && listed && clickFailed;
  const what = id ? `record ${value}` : `"${value}"`;
  const asId = miss ? `; the API answered ${[miss.status, miss.errorCode].filter(Boolean).join(' ')} for it as a record id${miss.status === 404 ? ', so this user cannot read a record with that id' : ''}` : '';
  // The object searched (asked, else the switcher's); an Aura dropdown with only its full-search row ("… in Products"):
  // the search lags for an id this user read (3-56 s, another user's record), and by name may be a record it cannot see.
  const showing = /—Current Selection: (.*), Pick an object"/.exec(await switcherOf(f, field).first().ariaSnapshot({ timeout: 1_000 }).catch(() => ''));
  const searched = object || (showing && showing[1]);
  const only = names.length ? [] : (await aura.getByRole('option').allInnerTexts().catch(() => [])).filter((t) => /" in \S/.test(t));
  const full = only.length ? only[0].replace(/\s+/g, ' ').trim() : '';
  if (id && full) throw new SfUiError('NOT_SEARCHABLE_YET', `${field.label}: this user reads record ${value} ("${name}"), but its search, made again for up to 60 s, listed no record, only its full search (${full}); a record another user made can take about a minute to be searchable`, { apiName: field.apiName, value, ...(searched && { searched }) });
  // A same-name twin is listed with an id and the target is not: the target's search may lag, so search again (Dave, 2026-11-24).
  // Without a twin the target is just not offered (a lookup filter, another name): VALUE_NOT_FOUND below, at once.
  if (id && names.includes(name) && !listed) throw new SfUiError('NOT_SEARCHABLE_YET', `${field.label}: this user reads record ${value} ("${name}"), but its search, made again for up to 60 s, listed no option with that id, only other records; a record another user made can take about a minute to be searchable`, { apiName: field.apiName, value, options: names.map((_, j) => row(j)), ...(searched && { searched }) });
  const where = `${searched ? ` in ${searched}` : ''}${full ? `; the dropdown listed no record, only its full search (${full}): not searchable yet for this user (a record another user made in the last minute), or not visible to this user` : ''}`;
  const none = id ? `no ${field.label} option for record ${value} ("${name}")${where}` : `no ${field.label} record named "${value}"${where}${asId}`;
  const why = changing ? `the ${field.label} results kept changing, so ${what} was not picked` : failed ? `the ${field.label} option for ${what} is listed, but every click on it failed` : none;
  throw new SfUiError('VALUE_NOT_FOUND', why,
    { apiName: field.apiName, value, options: names.map((_, j) => row(j)), ...(searched && { searched }), ...(changing && { unsettled: true }), ...(failed && { clickFailed }), ...miss });
}

// A dependent picklist offers only what its controller allows, so a missing option is reported, not waited on.
// A dropdown can close before the click (once, an Account's Rating): it is opened once more, then it is TIMEOUT.
async function setPicklist(f, field, input, value, { timeout = 5_000 } = {}) {
  // A disabled box (a dependent picklist with its controller empty) takes no value: coded within 0.5 s, not a 30 s raw
  // wait. The 0.5 s is for a controller set just before in this call, whose dependent enables a moment later.
  const enables = () => within(f.s.page, 500, async (left) => !(await input.isDisabled({ timeout: Math.max(100, Math.min(timeout, left)) })));
  if ((await input.isDisabled({ timeout })) && !(await enables())) throw new SfUiError('FIELD_NOT_EDITABLE', `${field.apiName} is disabled on the form${field.controllerName ? `: set its controller ${field.controllerName} first` : ''}`, { apiName: field.apiName, value, disabled: true, ...(field.controllerName && { controllerName: field.controllerName }) });
  await input.click({ timeout }).catch((e) => { // coded as the reopen click's is, not a raw LOCATOR_TIMEOUT
    throw e.name === 'TimeoutError' ? new SfUiError('TIMEOUT', `the ${field.label} box took no click within ${timeout} ms: something over it, or still drawing`, { apiName: field.apiName, value }) : e;
  });
  // An Aura picklist's listbox has no name or id and sits outside the form, in the popup its combobox controls,
  // or is itself the element the combobox controls.
  const controls = await input.getAttribute('aria-controls');
  const includeHidden = Boolean(f.scope.hiddenBy); // a dialog an Aura template page hides from assistive tech (modal.find)
  const listbox = f.scope.getByRole('listbox', { name: field.label, exact: true, includeHidden }).or(f.s.page.locator(`[id="${controls}"]`).getByRole('listbox', { includeHidden }))
    .or(f.s.page.locator(`[id="${controls}"][role=listbox]`));
  const option = listbox.getByRole('option', { name: String(value), exact: true, includeHidden });
  const stuck = (why, visible) => new SfUiError('TIMEOUT', `the ${field.label} option "${value}" took no click: ${why}`, { apiName: field.apiName, value, visible });
  let seen = false; // shown once: a later list without it is no proof that the value is missing
  // A shown listbox with no option (a dependent picklist its controller empties) has no size, so isVisible is false.
  // A listbox gone between the count and the read is no open list (the default timeout would wait 30 s on it); any
  // other error (a page gone, a script error) is thrown.
  const quick = (p) => p.catch((e) => { if (e.name === 'TimeoutError') return false; throw e; });
  const empty = async () => (await listbox.count()) > 0 && quick(listbox.first().evaluate((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }), null, { timeout: 1_000 }));
  // Options still loading (a slow controller fetch) are no proof of an empty list. Lightning's marker is unverified, so
  // a busy listbox or combobox and a shown spinner in the listbox all count (PR gate #9); a hidden spinner does not.
  const loading = async () => (await quick(input.getAttribute('aria-busy', { timeout: 1_000 }))) === 'true'
    || quick(listbox.first().evaluate((el) => el.getAttribute('aria-busy') === 'true'
      || [...el.querySelectorAll('lightning-spinner, .slds-spinner')].some((s) => s.checkVisibility({ visibilityProperty: true, opacityProperty: true })), null, { timeout: 1_000 }));
  for (const last of [false, true]) {
    let shown = false; // still shown after a click that did not land: clicked again, since a press would close it
    let busy = false; // open and loading: waited on again, not pressed, since a press would close it
    let drawn = false; // listed just after the wait ran out: clicked on the next pass, not pressed
    if (await option.waitFor({ timeout }).then(() => true, () => false)) {
      seen = true;
      const failed = await option.click({ timeout }).then(() => null, (e) => e);
      if (!failed) return;
      if (failed.name !== 'TimeoutError') throw failed;
      shown = await option.isVisible();
    } else if (!seen && ((await listbox.first().isVisible()) || (await empty())) && !(busy = await loading())) { // only an open list proves that the value is missing
      const options = (await listbox.getByRole('option', { includeHidden }).allInnerTexts()).map((t) => t.trim());
      seen = drawn = options.includes(String(value));
      if (!drawn) {
        // Closed by Escape before the throw, so the next set does not wait on it (on sfui-pool-1 Escape closed only the list,
        // LWC and Aura); one that stays open is said. aria-expanded says open, as an empty list has no size (gate C7).
        const open = async () => { const v = await quick(input.getAttribute('aria-expanded', { timeout: 1_000 })); return v === 'true' || (v !== 'false' && ((await listbox.first().isVisible()) || !!(await empty()))); };
        const shut = async () => { for (const end = Date.now() + 1_000; await open(); await f.s.page.waitForTimeout(100)) if (Date.now() > end) return false; return true; };
        const closed = !(await open()) || (await input.press('Escape', { timeout: 1_000 }).then(shut, () => false));
        throw new SfUiError('VALUE_NOT_FOUND', `${field.label} offers no "${value}" here`, { apiName: field.apiName, value, options, ...(!closed && { dropdownOpen: true }) });
      }
    }
    if (last) throw stuck(busy ? 'its options were still loading after two waits' : shown ? 'it stayed shown, and two clicks did not land' : drawn ? 'it was listed only after each wait ran out' : 'the dropdown closed or did not show it, twice', shown);
    if (!shown && !busy && !drawn) await input.click({ timeout }).catch((e) => { throw e.name === 'TimeoutError' ? stuck('the dropdown closed, and its box took no press to open it again', false) : e; });
  }
}

// Moves options between the two listboxes until Chosen holds exactly the given "A;B", checking every value first.
async function setMulti(f, field, group, value) {
  const want = [...new Set(String(value ?? '').split(';').map((v) => v.trim()).filter(Boolean))]; // "a;a" moves a once
  const list = (name) => group.getByRole('listbox', { name, exact: true });
  const names = async (name) => (await list(name).getByRole('option').allInnerTexts()).map((t) => t.trim());
  const move = async (from, to, name) => {
    await list(from).getByRole('option', { name, exact: true }).click();
    await group.getByRole('button', { name: `Move selection to ${to}`, exact: true }).click();
  };
  const [chosen, available] = [await names('Chosen'), await names('Available')];
  const unknown = want.filter((v) => !chosen.includes(v) && !available.includes(v));
  if (unknown.length) throw new SfUiError('VALUE_NOT_FOUND', `${field.label} offers no ${unknown.join(', ')}`, { apiName: field.apiName, value, options: [...chosen, ...available] });
  for (const name of want.filter((v) => !chosen.includes(v))) await move('Available', 'Chosen', name);
  for (const name of chosen.filter((v) => !want.includes(v))) await move('Chosen', 'Available', name);
  landed(field, value, [...want].sort().join(';'), (await names('Chosen')).sort().join(';'));
}

// What a picklist's box shows: a button's text, or the value of an input, as an address draws its country and state.
const pickedText = async (input, t) => (await input.evaluate((el) => (el.localName === 'input' ? el.value : el.innerText), null, t)).trim();

// The box's own read right after typing, with fill's rules (act.readBack): VALUE_NOT_SET when it holds another value.
const landed = (field, value, want, got, rich) => readBack(want, got, { rich, label: field.apiName, apiName: field.apiName, value });

// The running user's own formats (Login As can change them); the form accepts only what they read as.
const localeOf = async (f) => f.locale || (f.locale = await f.s.page.evaluate(() => {
  const L = $A.get('$Locale');
  return { date: L.shortDateFormat, time: L.shortTimeFormat, timezone: L.timezone };
}));

// ponytail: numeric short patterns only (M/d/yyyy, dd.MM.yyyy, h:mm a); a MMM pattern would need month names.
const pad = (n) => String(n).padStart(2, '0');
const formatAs = (pattern, p) => pattern.replace(/yyyy|yy|MM|M|dd|d|HH|H|hh|h|mm|a/g, (t) => ({
  yyyy: p.y, yy: String(p.y).slice(2), MM: pad(p.m), M: p.m, dd: pad(p.d), d: p.d,
  HH: pad(p.H), H: p.H, hh: pad(p.H % 12 || 12), h: p.H % 12 || 12, mm: pad(p.min), a: p.H < 12 ? 'AM' : 'PM',
})[t]);

function isoDate(field, value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m || !dateOk(value)) throw new SfUiError('INVALID_VALUE', `${field.apiName} takes an ISO date on the calendar (2026-12-31), got "${value}"`, { apiName: field.apiName, value });
  return { y: +m[1], m: +m[2], d: +m[3] };
}

// An instant (2026-11-02T06:37:00Z) as the wall time the user's timezone shows; minutes are the form's precision.
function wallTime(field, value, timeZone) {
  const ms = instantOf(value);
  const { apiName } = field;
  if (Number.isNaN(ms)) throw new SfUiError('INVALID_VALUE', `${apiName} takes an ISO instant with a zone, on the calendar (2026-12-31T17:30:00Z), got "${value}"`, { apiName, value });
  if (ms % 60_000) throw new SfUiError('INVALID_VALUE', `${apiName} takes whole minutes, as the form does, got "${value}"`, { apiName, value });
  const wall = (t) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    .formatToParts(t).map((x) => [x.type, +x.value]));
  const p = wall(ms);
  const offset = (t) => { const w = wall(t); return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - t; };
  // The first pass of an hour the zone repeats has a later twin with the same wall time, and the form saves the twin.
  const twin = ms + offset(ms) - offset(ms + 3 * 3_600_000);
  if (twin > ms && offset(twin) + twin === offset(ms) + ms) {
    throw new SfUiError('VALUE_NOT_SET', `${apiName}: ${value} is a wall time ${timeZone} repeats when daylight saving ends, and the form saves it as ${new Date(twin).toISOString()}, so this instant cannot be typed`, { apiName, value, timeZone, saves: new Date(twin).toISOString() });
  }
  return { y: p.year, m: p.month, d: p.day, H: p.hour, min: p.minute };
}

async function setFields(f, values, { objects = {}, picklist } = {}) {
  // F-tz-5: an all-day Event's date is typed as the user's wall date, so an instant saves a day early west of UTC.
  const allDay = ['StartDateTime', 'EndDateTime'].filter((k) => k in values);
  if ([true, 'true'].includes(values.IsAllDayEvent) && allDay.length) {
    throw new SfUiError('INVALID_VALUE', `${allDay.join(' and ')} cannot be set as an instant on an all-day Event: the form takes a date only. Tick All-Day Event, then sf_fill the date text ("Jun 1, 2027")`, { apiName: allDay[0], value: values[allDay[0]] });
  }
  await stillOpen(f);
  for (const k of Object.keys(objects)) {
    if (!(k in values) || fieldOf(f, k).dataType !== 'Reference') throw new SfUiError('BAD_ARGS', `objects names ${k}, which is not a lookup in values`, { apiName: k });
  }
  // A controller set after its dependent resets it, so controllers go first whatever order the caller gave.
  const pending = Object.keys(values);
  const order = [];
  while (pending.length) {
    const i = pending.findIndex((k) => !pending.includes(fieldOf(f, k).controllerName));
    order.push(...pending.splice(Math.max(i, 0), 1));
  }
  for (const apiName of order) {
    const value = values[apiName];
    const field = fieldOf(f, apiName);
    let rich = false;
    let confirm = false; // a lookup picked by name for an id, or by id on Aura, or cleared: save checks the stored id
    let picked; // a lookup's option picked, with the record id it carried ('' when none)
    const input = locate(f, field);
    // A modelled field the form does not show (a visibility rule, a page that drifted) is said so, not waited on.
    const shown = shownOf(f, field); // an Aura lookup with a choice is a pill
    if (!(await shown.first().waitFor({ timeout: 3_000 }).then(() => true, () => false))) {
      throw new SfUiError('FIELD_NOT_SHOWN', `${apiName} is on this user's form model but the form does not show it`, { apiName, conditional: !!field.conditional });
    }
    if (field.dataType === 'Reference') {
      picked = await setLookup(f, field, input, value, { object: objects[apiName] });
      // An Aura pick by id trusts the id from Aura's private runtime (a twin, a list that changed): the save reads it back.
      confirm = !!(picked && (picked.byName || (picked.aura && picked.byId))) || value == null || value === '';
    } else if (field.dataType === 'Picklist') {
      await setPicklist(f, field, input, value, picklist);
      landed(field, value, String(value), await pickedText(input));
    } else if (field.dataType === 'Boolean') {
      if (![true, false, 'true', 'false'].includes(value)) throw new SfUiError('INVALID_VALUE', `${apiName} takes true or false, got "${value}"`, { apiName, value });
      // Space from the keyboard: a mouse click on a box low in a long modal lands on the sticky footer instead.
      const want = value === true || value === 'true';
      if ((await input.isChecked()) !== want) {
        await input.focus();
        await input.press('Space');
        if ((await input.isChecked()) !== want) throw new SfUiError('VALUE_NOT_SET', `${apiName} did not change to ${want}`, { apiName, value });
      }
    } else if (field.dataType === 'Date') {
      const typed = value ? formatAs((await localeOf(f)).date, isoDate(field, value)) : '';
      await input.fill(typed);
      landed(field, value, typed, await input.inputValue());
    } else if (field.dataType === 'DateTime') {
      const L = await localeOf(f);
      const p = value ? wallTime(field, value, L.timezone) : null;
      // Leaving the date fills a default 12:00 PM, which collides with a time typed before it lands. Each part is
      // read back before the Tab that blurs it, as a blur may format it.
      const date = input.getByRole('textbox', { name: 'Date', exact: true });
      const time = input.getByRole('combobox', { name: 'Time', exact: true });
      const [day, hour] = p ? [formatAs(L.date, p), formatAs(L.time, p)] : ['', ''];
      await date.fill(day);
      landed(field, value, day, await date.inputValue());
      await date.press('Tab');
      await time.fill(hour);
      landed(field, value, hour, await time.inputValue());
      await time.press('Tab');
    } else if (field.dataType === 'MultiPicklist') {
      await setMulti(f, field, input, value);
    } else if (field.dataType === 'Time') {
      // Wall-clock time with no zone: typed as the user reads it, stored as given.
      const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value || '');
      if (value && !m) throw new SfUiError('INVALID_VALUE', `${apiName} takes a time as HH:mm (14:30), got "${value}"`, { apiName, value });
      const typed = m ? formatAs((await localeOf(f)).time, { H: +m[1], min: +m[2] }) : '';
      await input.fill(typed);
      landed(field, value, typed, await input.inputValue()); // before the blur formats it
      await input.press('Tab');
    } else if (NUMBER.includes(field.dataType) && !COORDINATE.test(apiName)) {
      await typeNumber(input, value, { label: apiName, apiName });
    } else {
      if (field.dataType === 'TextArea' && !(await input.count()) && (await openRich(f.scope, field.label))) await input.waitFor({ timeout: 5_000 });
      await replaceText(input, String(value));
      const [got, isRich] = await boxValue(input); // a Rich Text Area is a contenteditable, not an input
      landed(field, value, String(value), got, (rich = isRich));
    }
    // What save checks the stored value against, while the form still shows what it shows now. typed: the value was
    // typed as a name, an id-shaped one the API has no record for too, so save never calls it a record id given.
    (f.set ||= {})[apiName] = { value, kind: field.dataType, rich, shown: ((await shownIn(f, field)) || [])[0], ...(confirm && { confirm }), ...(picked && picked.id && { id: picked.id }), ...(picked && picked.typed && { typed: true }) };
  }
}

// The field's box as the form shows it now, as [text, rich]: a picklist its label, a lookup its record name, a checkbox
// "true" or "false"; undefined when the form shows no one such box.
async function shownIn(f, field) {
  const pill = pillOf(f, field).getByRole('listitem').first(); // an Aura lookup's choice: its first line is the name
  if (field.dataType === 'Reference' && (await pill.count())) return [(await pill.innerText({ timeout: 2_000 })).split('\n')[0].trim(), false];
  const input = locate(f, field);
  if ((await input.count()) !== 1) return undefined;
  const t = { timeout: 2_000 };
  const text = (x) => [x, false];
  if (field.dataType === 'Picklist') return text((await pickedText(input, t)).replace(/^--None--$/, ''));
  if (field.dataType === 'Reference') return text((await input.inputValue(t)).trim());
  if (field.dataType === 'Boolean') return text(String(await input.isChecked(t)));
  if (field.dataType === 'Date' || field.dataType === 'Time') return text(await input.inputValue(t));
  if (field.dataType === 'DateTime') return text(`${await input.getByRole('textbox', { name: 'Date', exact: true }).inputValue(t)} ${await input.getByRole('combobox', { name: 'Time', exact: true }).inputValue(t)}`);
  if (field.dataType === 'MultiPicklist') return text((await input.getByRole('listbox', { name: 'Chosen', exact: true }).getByRole('option').allInnerTexts()).map((x) => x.trim()).sort().join(';'));
  // A blurred number box shows display text ($1,500.50, 35%, 1,235); its lightning-input host holds the number. null: none.
  if (NUMBER.includes(field.dataType)) return text(await hostNumber(input, t));
  return boxValue(input);
}

// sf_fill on a box of the open form: the one editable field its label names joins the set, so a left save checks it.
// tag: the box's element, as act.fill gives it.
function filled(f, label, value, tag) {
  const editable = f.model.fields.filter((x) => x.editable);
  const named = editable.filter((x) => x.label === label);
  const hits = named.length || tag !== 'a' ? named : editable.filter((x) => x.dataType === 'Picklist' && auraName(f, x).test(label));
  if (hits.length === 1) (f.set ||= {})[hits[0].apiName] = { value, kind: hits[0].dataType, rich: false };
  else (f.unmatched ||= []).push({ label, why: `sf_fill typed into "${label}", which names ${hits.length ? 'more than one editable field' : 'no editable field'} of the form` });
}

// Kinds whose box text is a value the stored one compares with (a number from its host, a label, a record name).
const AS_SHOWN = ['String', 'TextArea', 'Phone', 'Email', 'Url', 'ComboBox', 'Picklist', 'Reference', 'MultiPicklist', 'Boolean', 'Double', 'Int', 'Long', 'Currency', 'Percent'];

// Each set field's value as the form holds it at the Save press: as set while the box shows what it showed then, else
// its text now (empty, or a kind in AS_SHOWN); else why it cannot be compared.
async function formHolds(f) {
  const out = {};
  for (const [apiName, x] of Object.entries(f.set || {})) {
    const field = f.model.fields.find((m) => m.apiName === apiName);
    const [now, rich] = (field && (await shownIn(f, field).catch(() => undefined))) || [];
    out[apiName] = { kind: x.kind, scale: field && field.scale, rich: x.rich || !!rich,
      ...(x.kind === 'Reference' && (x.value == null || x.value === '') ? { value: '' } // a clear: the record must hold none
        : now === undefined ? { why: 'the form no longer showed it at Save, so what it saved is not known' }
        : now === null ? { why: 'its box gave no number at Save, only display text' }
          : now === x.shown ? { value: x.id || x.value, ...(x.id && String(x.value).slice(0, 15) !== x.id.slice(0, 15) && { name: x.value }) } // the option's id: Task.Who has no displayValue
            : now === '' || AS_SHOWN.includes(x.kind) ? { value: now }
              : { why: `the form showed "${now}" at Save, not the value set` }) };
  }
  return out;
}

// The stored value against the one typed, by kind; undefined for a kind not compared (rich text, a compound field).
const STRING = ['String', 'TextArea', 'Phone', 'Email', 'Url', 'Date', 'Boolean', 'ComboBox'];
function stored(kind, typed, { value, displayValue }, name, scale) {
  const want = typed == null ? '' : String(typed);
  if (want === '') return value == null || value === '';
  if (NUMBER.includes(kind)) {
    const plain = plainNumber(want), n = plain === null ? NaN : Number(plain), p = 10 ** scale; // the org drops 1,000's comma
    if (value == null) return false;
    // Past its scale the org rounds or truncates by field type, so either neighbour at that scale matches.
    const past = Number.isInteger(scale) && (plain?.split('.')[1] || '').length > scale;
    return n === Number(value) || (past && [Math.floor(n * p), Math.ceil(n * p)].some((k) => k / p === Number(value)));
  }
  if (kind === 'DateTime') return value != null && instantOf(want) === instantOf(value); // the whole instant
  if (kind === 'Time') return String(value ?? '').slice(0, 5) === want;
  if (kind === 'MultiPicklist') return multiSet(want) === multiSet(value) || (displayValue != null && multiSet(want) === multiSet(displayValue)); // labels, as setMulti picks
  if (kind === 'Reference') return sameValue(want, value, name, { id: true, name: true });
  if (kind === 'Picklist') return sameValue(want, value, displayValue, { name: true }); // a label, or the API value
  // The org trims text at both ends and lowercases an email, so each compares in that form.
  const text = (v) => String(v ?? '').replace(/\r\n/g, '\n').trim();
  if (kind === 'Email') return text(want).toLowerCase() === text(value).toLowerCase();
  if (STRING.includes(kind)) return sameValue(text(want), text(value));
  return undefined;
}

// The edit's record as admin (the save may take the user's access): its stamp, last writer and each field the form set,
// with each set lookup's record name when names is given (its relationship names, from object-info).
async function readBackRecord(f, names, signal) {
  const o = f.model.objectApiName;
  const set = Object.keys(f.set || {});
  const rels = Object.values(names || {}).map((r) => `${o}.${r}.Id`);
  const optional = [...set.map((k) => `${o}.${k}`), ...rels].join(',');
  const r = await api.call(f.s, `/ui-api/records/${f.recordId}?fields=${o}.SystemModstamp,${o}.LastModifiedById${optional ? `&optionalFields=${optional}` : ''}`, { as: 'admin', signal });
  const v = (k) => (r.fields[k] ? r.fields[k].value : undefined);
  return { at: v('SystemModstamp'), by: v('LastModifiedById'), fields: r.fields, names };
}

// A duplicate rule's alert, its link, and the button that closes any of a form's error popovers.
const [DUPLICATES, VIEW_DUPLICATES] = ['Similar Records Exist', 'View Duplicates'];
// What an error popover says: its text without its title, its link and its close button.
const saidIn = async (dialog) => (await dialog.innerText({ timeout: 2_000 }).catch((e) => { if (e.name !== 'TimeoutError') throw e; return ''; })).split('\n').map((t) => t.trim()).filter((t) => t && ![DUPLICATES, 'We hit a snag.', VIEW_DUPLICATES, CLOSE_ERROR].includes(t)).join(' ');

// A Save within about 1 s of a block is dropped (measured on an inline edit and an Aura dialog; one after a duplicate alert
// was taken at once, 14 of 14), so a form that takes another Save is handed back after 1 s.
const handBack = (f) => f.s.page.waitForTimeout(1_000);

// Saved = the form closes and what it set is proved (a read-back, or a left edit's stamp). Blocked = an error this Save
// drew: the "We hit a snag." dialog, an inline popover or an Aura error (one an earlier block left is not).
async function save(f, { timeout = 30_000 } = {}) {
  await stillOpen(f).catch((e) => { throw Object.assign(e, { unpressed: true }); }); // it wrote nothing: explain asks
  const { page } = f.s;
  await armToasts(page);
  // An inline edit blocks in a popover by its footer, outside the panel, whose links name the fields (measured).
  // Both can show for one Save, so each wait takes the first copy; the block reads every copy of a kind and closes each.
  const blocks = [page.getByRole('dialog', { name: 'We hit a snag.' }), page.getByRole('dialog', { name: 'Record Form Error Dialog', exact: true })];
  const own = page.locator(':not([data-sf-tester-old])'); // none that an earlier press left
  const copies = blocks.map((d) => d.and(own));
  const kinds = copies.map((d) => d.first());
  const snag = kinds[0].or(kinds[1]).first();
  // A duplicate rule's popover, beside the footer; late, any that can show over the new record as the form goes.
  const popover = (name) => page.getByRole('dialog', { name }).filter({ has: page.getByRole('button', { name: CLOSE_ERROR }) });
  const anyAlert = popover(DUPLICATES);
  const alert = anyAlert.and(own);
  const late = alert.or(popover('We hit a snag.').and(own));
  const miss = (e) => { if (e.name !== 'TimeoutError') throw e; return null; };
  // Closes one error popover, each step within ms(): null when it had gone, or its Close does not hide it. A Close button
  // that cannot be found is thrown, naming its locator.
  const shut = async (popped, ms) => {
    const el = await popped.elementHandle({ timeout: ms() }).catch(miss); // pinned: a dialog drawn again is a new element
    if (!el) return null;
    try {
      await popped.getByRole('button', { name: CLOSE_ERROR }).or(popped.getByRole('button', { name: 'Close', exact: true })).click({ timeout: ms() });
      return await el.waitForElementState('hidden', { timeout: ms() }).then(() => true, miss);
    } finally { await el.dispose(); }
  };
  // The text of each alert, and all closed: Lightning draws one twice, the second in place of the first (measured), so
  // they are closed until none shows.
  const alerted = async (shown) => {
    const said = new Set();
    for (const end = Date.now() + 5_000; Date.now() < end && (await shown.count()); await page.waitForTimeout(500)) {
      said.add(await saidIn(shown.last()));
      await shut(shown.last(), () => 1_000).catch(miss);
    }
    return { pageErrors: [...said].filter(Boolean), ...((await shown.count()) && { errorDialogLeft: true }) };
  };
  // A save another tab or user overtook: Salesforce asks which values to keep, in a dialog with a Save of its own.
  const conflict = page.getByRole('dialog', { name: 'Choose values to keep' });
  // An Aura dialog (a Task's) blocks in place: this banner, and an alert under each failing field.
  const review = f.scope.getByText('Review the errors on this page.', { exact: true });
  // Every save moves the stamp, a no-change one too, to the second. An unread record is null, and the evidence shows it.
  const unread = []; // why a read came back null, for the evidence
  const read = (run) => inTime(run).catch((e) => { unread.push(String(e.code ? e.message : `${e.name}: ${e.message}`).split('\n')[0]); return null; });
  const before = f.recordId ? await read((signal) => readBackRecord(f, undefined, signal)) : null;
  const held = await formHolds(f); // the values a left save, a confirmed save or a create is checked against
  const shown = nav.recordIdOf(page.url()); // a create's page before the Save: never its new record
  const stale = await review.isVisible(); // an earlier block's banner stays until the dialog closes
  const tasks = !f.recordId && f.model.objectApiName === 'Task' ? await read((signal) => tasksNamed(f, signal)) : null;
  // A lookup picked by name for an id, picked by id on Aura, or cleared is proved by the stored id: compared, or held
  // before, on a save that stays on the record or leaves it.
  const confirms = Object.keys(f.set || {}).filter((k) => f.set[k].confirm);
  const unprovedOf = (values) => confirms.filter((k) => !values.checked.includes(k) && !values.notChecked.some((x) => x.apiName === k && x.why === HELD));
  const blank = (k) => f.set[k].value == null || f.set[k].value === '';
  const what = (k) => (f.set[k].kind !== 'Reference' ? `the value the form held for ${k}` : blank(k) ? `an empty ${k}` : !f.set[k].typed && nav.isId(String(f.set[k].value)) ? `the record id given for ${k}` : `the record picked by name for ${k}`);
  // One rule for a create and a save that stays: a field it does not hold, else a confirm field not compared; null: proved.
  const failing = (values) => {
    const [wrong, unproved] = [values.mismatched.map((m) => m.apiName), unprovedOf(values)];
    return wrong.length ? `it does not hold ${wrong.map(what).join(', ')}` : unproved.length ? `${unproved.map(what).join(', ')} was not compared` : null;
  };
  // A create is checked as an edit is, once its id is known: each field set, a lookup by id and a "" clear too.
  // An alert over the new record can draw a moment after the form went, so one is waited for while the values are read.
  const createdAs = async (recordId, from) => {
    const [showed, after] = await Promise.all([late.first().waitFor({ timeout: 500 }).then(() => true, miss), Object.keys(held).length ? read((signal) => valuesAfter({ ...f, recordId }, signal)) : undefined]);
    const alerts = showed && (await alerted(late));
    // With no field held there is nothing to read, but an sf_fill label that matched no field is still named.
    const values = after || (after === undefined && f.unmatched && f.unmatched.length) ? valueCheck(held, { fields: {} }, after || { fields: {} }, f.unmatched) : undefined;
    const why = after === null ? 'its values could not be read back' : values && failing(values);
    if (why) throw new SfUiError('CREATE_UNCONFIRMED', `record ${recordId} was created, but ${why}`, { recordId, object: f.model.objectApiName, values, unread, toasts: raised(page), ...alerts });
    return { outcome: 'saved', recordId, toasts: raised(page), fieldErrors: [], pageErrors: [], ...from, ...alerts, ...(values && { values }) };
  };
  // What an edit that ends saved adds when it changed no value it set.
  const same = (values) => { const unchanged = values && unchangedBy(f, values); return unchanged ? { unchanged } : {}; };
  // An earlier block's errors keep their nodes through a corrected save (measured on sfui-s4-map): marked, never read.
  await f.scope.locator(AURA_ERRORS.join(', ')).evaluateAll((els) => els.forEach((e) => e.setAttribute('data-sf-tester-old', '')));
  // Each error dialog an earlier press left is closed, then the time in which a Save is dropped waited out. One that stays
  // is marked, so it ends no wait of this Save, until the page writes in it: this Save's own error can take its place.
  const old = anyAlert.or(blocks[0]).or(blocks[1]);
  for (const end = Date.now() + 5_000; Date.now() < end && (await old.count()) && (await shut(old.last(), () => 1_000).catch(miss));) await handBack(f);
  await old.evaluateAll((els) => els.forEach((e) => {
    e.setAttribute('data-sf-tester-old', '');
    new MutationObserver((seen, o) => { if (seen.some((m) => m.type === 'characterData' || m.addedNodes.length)) { o.disconnect(); e.removeAttribute('data-sf-tester-old'); } })
      .observe(e, { childList: true, characterData: true, subtree: true });
  }));
  // A saved create lands on its new record's page, which is where its id comes from; its toast can fire on the way.
  const created = (u) => { const id = nav.recordIdOf(u); return id && id !== shown ? id : undefined; };
  await press(f, 'Save');
  const clicked = Date.now();
  // None of the five by the bound (the page left onto another dialog): closed, covered, or open and unconfirmed.
  // warned: a duplicate alert came first, which on an inline edit leaves the form in the page's roles (measured).
  const warned = await Promise.race([f.scope.first().waitFor({ state: 'hidden', timeout }), snag.waitFor({ timeout }), conflict.waitFor({ timeout }), review.waitFor({ timeout }), alert.first().waitFor({ timeout }).then(() => true)]).catch(async (e) => {
    if (e.name !== 'TimeoutError') throw e;
    await stillOpen(f);
    const left = await old.count(); // an error in the same words changes nothing in it, so it cannot be told
    throw new SfUiError(f.recordId ? 'SAVE_UNCONFIRMED' : 'CREATE_UNCONFIRMED', `the form neither closed nor showed a block or a conflict within ${timeout} ms of the Save${left ? '; an error dialog from before it still shows, and this Save may have failed with the same error' : ''}`, { recordId: f.recordId, url: page.url(), toasts: raised(page), ...(left && { errorDialogLeft: true }) });
  });
  // The form fades out over the new record's page, and a duplicate rule then alerts on the record just made (measured):
  // a create that landed there and closed is saved, whatever that alert says.
  const landed = !f.recordId && created(page.url()); // read once: the page can move on while the form fades
  if (landed && (await (f.marked || f.scope).first().waitFor({ state: 'hidden', timeout: 5_000 }).then(() => true, () => false))) return createdAs(landed);
  if (await conflict.isVisible()) {
    // A read that fails is an error here: an empty snapshot would tell the tester nothing of what to choose.
    // Its message claims no more than was seen: by then the dialog may be gone, or hidden, and the page may not answer.
    const dialog = await ariaOf(conflict, { timeout: 10_000 }).catch((e) => { throw e.name === 'TimeoutError' ? new SfUiError('TIMEOUT', 'another save changed the record and the dialog Choose values to keep showed, but it could not be read in 10 s. Look with sf_modal before you choose or save again', { recordId: f.recordId, url: page.url(), toasts: raised(page) }) : e; });
    return { outcome: 'conflict', snapshot: await marked(conflict, cut(dialog, DIALOG_MAX)), toasts: raised(page), fieldErrors: [], pageErrors: [] };
  }
  // A duplicate alert aria-hides the New modal (measured, L2): its scope reads hidden while it shows under the alert,
  // which may draw a moment later, so a form still shown gives a dialog 2 s to cover it. A panel open beside it is none.
  if ((warned || !(await f.scope.count())) && !(await snag.isVisible()) && f.marked && (await f.marked.first().isVisible())) {
    const shown = page.getByRole('dialog');
    // Lightning draws the alert twice, the second in place of the first: a look between the two finds no dialog.
    let over = [];
    for (const end = Date.now() + 2_000; !over.length && Date.now() < end; await page.waitForTimeout(100)) {
      await alert.or(shown.and(page.locator('[aria-modal="true"]'))).first().waitFor({ timeout: 2_000 }).catch(miss);
      // Only a sized dialog not the form's own covers it: an unsized one left on the page is no alert (gate C3).
      over = await others(f).catch(async (e) => { if (await isOpen(f)) throw e; return []; });
    }
    // An allow rule's alert is a popover beside the footer: a user reads it and saves again. Closed here, the form takes that save.
    // One that went by itself wrote nothing either, so a form it leaves open is never read as saved.
    if (over.length ? over.includes(DUPLICATES) && (await alert.first().waitFor({ timeout: 1_000 }).then(() => true, miss)) : warned && (await isOpen(f))) {
      const alerts = await alerted(alert);
      await handBack(f);
      return { outcome: 'duplicate', toasts: raised(page), fieldErrors: [], ...alerts };
    }
    if (over.length && (await isOpen(f))) await covered(f, over);
  }
  // The banner stays up after an earlier block, so blocked needs an error to show; with none the dialog gets the save's
  // own bound to close, as a slow save's does.
  const closed = (ms) => f.scope.first().waitFor({ state: 'hidden', timeout: ms }).then(() => true, () => false);
  if ((await review.isVisible()) && !(stale && (await closed(5_000)))) {
    const errors = await auraErrors(f);
    if (errors.fieldErrors.length || errors.pageErrors.length) return { outcome: 'blocked', toasts: raised(page), ...errors };
    if (!(await closed(Math.max(timeout - (Date.now() - clicked), 1)))) { // never 0: Playwright reads it as no limit
      const late = await auraErrors(f, false); // an error that rendered after the first read
      if (late.fieldErrors.length || late.pageErrors.length) return { outcome: 'blocked', toasts: raised(page), ...late };
      throw new SfUiError(f.recordId ? 'SAVE_UNCONFIRMED' : 'CREATE_UNCONFIRMED', `the dialog still shows "Review the errors on this page." with no error listed, and did not close within ${timeout} ms of the Save`, { recordId: f.recordId, url: page.url(), toasts: raised(page) });
    }
  }
  // A saved edit stays on its record's page; one that left it (a login page, a redirect) is saved only if its stamp moved
  // and its writer and its values confirm it.
  // A Task create (its read worked) opens no record page, so the read runs once the dialog closed, with no URL wait.
  if (!tasks && !(await snag.isVisible())) await page.waitForURL((u) => (f.recordId ? nav.showsRecord(u.href, f.recordId) : !!created(u.href)), { timeout: 15_000 }).catch(() => {});
  const opened = created(page.url()); // the new record page the save left the form on
  if (!(await snag.isVisible())) {
    if (!f.recordId && !opened) {
      // A Task create stays on its home: the one Task with the typed Subject this user holds now and did not before.
      const now = tasks && (await read((signal) => tasksNamed(f, signal)));
      const made = now ? now.filter((id) => !tasks.includes(id)) : []; // no count from a read that failed: unread says why
      if (made.length === 1) return createdAs(made[0], { recordIdFrom: 'the one Task this user created with this Subject during the save' });
      const why = !tasks ? `the New form closed but no new record page opened${f.model.objectApiName === 'Task' ? ', and the Tasks with this Subject could not be read before the Save (unread says why)' : ''}` : !now ? 'the New form closed on the Task home, and the Tasks with this Subject could not be read after the Save (unread says why)'
        : `the New form closed on the Task home, and this user holds ${made.length ? `${made.length} new Tasks` : 'no new Task'} with this Subject since the Save, not one`;
      throw new SfUiError('CREATE_UNCONFIRMED', why, { url: page.url(), toasts: raised(page), ...(now && { tasksMade: made.length }), ...(unread.length && { unread }) });
    }
    if (f.recordId && !nav.showsRecord(page.url(), f.recordId)) {
      // The window runs from the read before the click to the read after the 15 s URL wait, so the stamp must move and
      // name the user the form runs as. ponytail: a flow or another session running as that user passes too.
      const after = before && (await read((signal) => valuesAfter(f, signal)));
      const runsAs = userOf(f.s);
      const moved = !!after && !!before && after.at !== before.at;
      const byUs = !!runsAs && String(after?.by || '').slice(0, 15) === runsAs.slice(0, 15);
      const modstamp = { before: before && { at: before.at, by: before.by }, after: after && { at: after.at, by: after.by }, runsAs, ...(unread.length && { unread }) };
      const why = !after ? `the record could not be read ${before ? 'after' : 'before'} the Save (modstamp.unread says why)` : !moved ? 'its SystemModstamp did not move'
        : `its SystemModstamp moved by ${after.by}, not ${runsAs || 'the running user'}`;
      const values = moved ? valueCheck(held, before, after, f.unmatched) : undefined;
      // Every set field holds and only the writer differs: say so, since another user's same write looks identical.
      if (moved && !byUs && !values.mismatched.length && !values.notChecked.length) {
        throw new SfUiError('SAVE_UNCONFIRMED', `the page left record ${f.recordId}; the record holds the values the form set, but ${after.by} wrote it last, so this save cannot be told from theirs`, { recordId: f.recordId, url: page.url(), modstamp, by: after.by, values, toasts: raised(page) });
      }
      if (!moved || !byUs) throw new SfUiError('SAVE_UNCONFIRMED', `the edit form closed but the page left record ${f.recordId}, and ${why}`, { recordId: f.recordId, url: page.url(), modstamp, toasts: raised(page) });
      if (values.mismatched.length) throw new SfUiError('SAVE_UNCONFIRMED', `the page left record ${f.recordId} and it does not hold the value the form held for ${values.mismatched.map((m) => m.apiName).join(', ')}`, { recordId: f.recordId, object: f.model.objectApiName, url: page.url(), modstamp, values, toasts: raised(page) });
      const unproved = unprovedOf(values);
      if (unproved.length) throw new SfUiError('SAVE_UNCONFIRMED', `the page left record ${f.recordId} and ${unproved.map(what).join(', ')} was not compared`, { recordId: f.recordId, object: f.model.objectApiName, url: page.url(), modstamp, values, toasts: raised(page) });
      return { outcome: 'saved', recordId: f.recordId, ...same(values), toasts: raised(page), fieldErrors: [], pageErrors: [], values };
    }
    // A save that stays reads the record back for a confirm field; the call's other fields are compared as a left save's are.
    if (f.recordId && confirms.length) {
      const after = before && (await read((signal) => valuesAfter(f, signal)));
      const values = after ? valueCheck(held, before, after, f.unmatched) : null;
      const why = !values ? 'its values could not be read back' : failing(values);
      if (why) throw new SfUiError('SAVE_UNCONFIRMED', `record ${f.recordId} saved, but ${why}`, { recordId: f.recordId, object: f.model.objectApiName, values, unread, toasts: raised(page) });
      return { outcome: 'saved', recordId: f.recordId, ...same(values), toasts: raised(page), fieldErrors: [], pageErrors: [], values };
    }
    if (!f.recordId) return createdAs(opened);
    // Read back only when the record held each value before: a number the org rounds, or automation, can still change one.
    // ponytail: a lookup picked with no id in its option is not known to be held, as before is read with no record names.
    const after = before && unchangedBy(f, valueCheck(held, before, before, f.unmatched)) && (await read((signal) => readBackRecord(f, undefined, signal)));
    return { outcome: 'saved', recordId: f.recordId, ...same(after && valueCheck(held, before, after)), toasts: raised(page), fieldErrors: [], pageErrors: [] };
  }

  const [labels, pageErrors] = [[], []];
  // Each dialog kind is read and closed once, every copy shown at that moment, whichever kind shows next (one can show
  // only once the other closes); one drawn again on Close, or not hidden 5 s after it, stays, and errorDialogLeft says so.
  const done = new Set();
  // Ends at timeout from the click, so the save stays near its bound; a late block still gets one close step after it.
  const until = Math.max(Date.now() + Math.min(5_000, timeout), clicked + timeout);
  const next = async () => { for (const [i, k] of kinds.entries()) if (!done.has(i) && (await k.isVisible())) return i; return null; };
  for (let i; (i = await next()) !== null;) {
    done.add(i);
    const [all, kind] = [copies[i], kinds[i]];
    const named = (await all.getByRole('link').allInnerTexts()).filter((t) => t.trim() !== VIEW_DUPLICATES);
    const listed = (await all.getByRole('listitem').filter({ hasNot: page.getByRole('link') }).allInnerTexts()).map((t) => t.trim());
    labels.push(...named);
    pageErrors.push(...listed);
    // A block that names no field and lists nothing (a duplicate rule's) says why in its text.
    if (!named.length && !listed.length) pageErrors.push(await saidIn(kind));
    for (let n = await all.count(); n > 0 && (await kind.isVisible()); n -= 1) { // the count caps it: one Close can take two
      // A copy gone mid-pass, or one its Close does not hide, ends the loop (errorDialogLeft says what stayed). Each step
      // gets at most 5 s of the timeout counted from the Save click; a late block gets one.
      if (!(await shut(kind, () => Math.max(1, Math.min(5_000, until - Date.now()))))) break;
    }
  }
  const left = await snag.isVisible();
  const fieldErrors = [];
  for (const label of new Set(labels.map((l) => l.trim()))) { // both dialogs can name one field
    const field = f.model.fields.find((x) => x.label === label);
    // Hidden assistive text (a copy of the label, key help) is not the message; a dual listbox's error has no describedby.
    const message = field ? await locate(f, field).evaluate((el) => {
      const root = el.getRootNode();
      const text = (d) => { const c = d.cloneNode(true); c.querySelectorAll('.slds-assistive-text').forEach((a) => a.remove()); return c.textContent.trim(); };
      const read = (ds) => ds.filter((d) => d && !d.classList.contains('slds-assistive-text')).map(text).filter(Boolean).join(' ');
      // An inline box's help sits in an outer shadow root (measured), so each root up from the box is searched.
      const byId = (id) => { for (let r = root; r; r = r.host && r.host.getRootNode()) { const d = r.querySelector(`[id="${id}"]`); if (d) return d; } return null; };
      return read((el.getAttribute('aria-describedby') || '').split(' ').map(byId))
        || read([...root.querySelectorAll('.slds-form-element__help')]);
    }) : '';
    fieldErrors.push({ apiName: field ? field.apiName : undefined, label, message });
  }
  if (f.footer) await handBack(f);
  return { outcome: 'blocked', toasts: raised(page), fieldErrors, pageErrors: [...new Set(pageErrors)].filter(Boolean), ...(left && { errorDialogLeft: true }) };
}

// The user the form runs as: the Login As target, else the token's.
const userOf = (s) => String(s.loggedInAs || s.tokenUserId || '');

// The Tasks the form's user created with the Subject it typed, newest first, read as admin: the user's page cookie
// answers /query 401 INVALID_SESSION_ID (measured), so this is a read the user cannot do through the session.
async function tasksNamed(f, signal) {
  const by = userOf(f.s);
  const subject = f.set && f.set.Subject ? String(f.set.Subject.value).trim() : '';
  if (!nav.isId(by) || !subject) throw new SfUiError('UNREAD', 'no user id or no Subject to find the new Task by');
  const q = `SELECT Id FROM Task WHERE CreatedById = '${by}' AND Subject = '${subject.replace(/[\\']/g, '\\$&')}' ORDER BY CreatedDate DESC LIMIT 200`;
  return (await api.call(f.s, `/query?q=${encodeURIComponent(q)}`, { as: 'admin', signal })).records.map((r) => r.Id);
}

const AURA_ERRORS = ['.has-error .form-element__help', '.errorsListLink'];
// A blocked Aura dialog's errors: each field's list under its row (whose text starts with the label), and the banner's
// list for the page; a server's error can land just after the banner.
async function auraErrors(f, wait = true) {
  if (wait) await handBack(f);
  const errors = f.scope.locator(AURA_ERRORS.map((x) => `${x}:not([data-sf-tester-old])`).join(', '));
  if (wait) await errors.first().waitFor({ timeout: 2_000 }).catch(() => {});
  const found = await errors.evaluateAll((els) => els.map((e) => [e.innerText.trim(), e.classList.contains('errorsListLink') ? null : ((e.parentElement.closest('[role=listitem], li') || {}).innerText || '')]));
  const byLength = [...f.model.fields].sort((x, y) => y.label.length - x.label.length);
  const fieldErrors = [];
  const pageErrors = [];
  for (const [message, row] of found.filter(([m]) => m)) {
    const field = row != null && byLength.find((x) => row.trim().startsWith(x.label));
    if (field) fieldErrors.push({ apiName: field.apiName, label: field.label, message });
    else pageErrors.push(message);
  }
  return { fieldErrors, pageErrors };
}

// A read bounded at 5 s, since one that never answers would hold the Save click; on expiry it fails closed (null) and
// its request is aborted.
function inTime(run, ms = 5_000) {
  const ac = new AbortController();
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => { ac.abort(); no(new SfUiError('TIMEOUT', `no answer in ${ms} ms`)); }, ms); });
  return Promise.race([run(ac.signal), late]).finally(() => clearTimeout(timer));
}

// The record after a save that left it, with each set lookup's record name.
async function valuesAfter(f, signal) {
  const refs = Object.entries(f.set || {}).filter(([, x]) => x.kind === 'Reference').map(([k]) => k);
  const info = refs.length ? (await api.call(f.s, `/ui-api/object-info/${f.model.objectApiName}`, { as: 'admin', signal })).fields : {};
  return readBackRecord(f, Object.fromEntries(refs.filter((k) => info[k] && info[k].relationshipName).map((k) => [k, info[k].relationshipName])), signal);
}

const HELD = 'the record held this value before the save, so it proves nothing';

// Each set field: checked (the record holds the value the form held), mismatched, or notChecked with why, so a fall
// back to the stamp alone is named. A value that equals the old one proves nothing, and says so.
function valueCheck(held, before, after, unmatched = []) {
  const out = { checked: [], mismatched: [], notChecked: [] };
  for (const [apiName, { value, kind, scale, rich, why: unheld, name }] of Object.entries(held)) {
    const [a, b] = [after.fields[apiName], before.fields[apiName]];
    const rel = after.names && after.names[apiName];
    const ok = unheld || !a ? undefined : stored(kind, value, a, rel && after.fields[rel] ? after.fields[rel].displayValue : undefined, scale);
    const why = unheld || (rich ? 'rich text is stored as HTML' : !a ? 'the field was not read back' : ok === undefined ? `a ${kind} field is not compared`
      : ok && b && JSON.stringify(a.value) === JSON.stringify(b.value) ? HELD : null);
    if (why) out.notChecked.push({ apiName, why });
    else if (ok) out.checked.push(apiName);
    else out.mismatched.push({ apiName, typed: value, stored: a.value, ...(name && { name }) }); // name: a lookup picked by name
  }
  out.notChecked.push(...unmatched); // sf_fill labels that name no one field
  if (!Object.keys(held).length && !unmatched.length) out.notChecked.push({ why: 'no field was set through sf_set_fields or sf_fill, so only the stamp and its writer confirm it' });
  return out;
}

// The fields set, when the record held each value before the save and after it; null when one changed or is not known. A
// click or a key on the open form (touched) can change a box the form does not track.
function unchangedBy(f, { checked, mismatched, notChecked }) {
  const known = !f.touched && !checked.length && !mismatched.length && notChecked.every((x) => x.why === HELD);
  return known ? notChecked.map((x) => x.apiName) : null;
}

// A form can close between the check and the click (the conflict dialog's Save closes it a moment later), so a click
// that finds no button within 5 s asks again whether the form is open; an open form's button that took no click is TIMEOUT.
// The box typed in last is left first: its blur can draw a field error that moves the footer between mousedown and
// mouseup, and the click is lost (measured, an inline Task Subject "").
const press = async (f, name, again = true) => {
  const button = (f.footer || f.scope).getByRole('button', { name, exact: true });
  await f.s.page.evaluate(() => { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; if (a && a.blur) a.blur(); }).catch((e) => { if (!lost(e)) throw e; }); // only a page gone (act.js lost) is left to the click below
  return button.click({ timeout: 5_000 }).catch(async (e) => {
    await stillOpen(f);
    // Two matches is Playwright's strict-mode error. A redraw can show two for a moment, so the press looks again a
    // second later, once, as sf_search does; two at both presses end AMBIGUOUS naming each (F23).
    const two = /strict mode violation/.test(e.message);
    if (two && again) { await f.s.page.waitForTimeout(1_000); return press(f, name, false); }
    const n = await button.count();
    if (n > 1) throw new SfUiError('AMBIGUOUS', `the form shows ${n} ${name} buttons, so the press would be a guess`, { recordId: f.recordId, button: name, controls: await controlsOf(button) });
    // Two at both presses that count fewer: controls would name the one left, so lastClick names the two the click met.
    if (two) throw new SfUiError('AMBIGUOUS', `the form showed more than one ${name} button at each press, so the press would be a guess`, { recordId: f.recordId, button: name, lastClick: lastClickOf(e) });
    if (e.name !== 'TimeoutError') throw e;
    if (!n) throw new SfUiError('ACTION_NOT_AVAILABLE', `the form shows no ${name} button`, { recordId: f.recordId, button: name });
    const disabled = await button.first().isDisabled({ timeout: 1_000 }).catch(() => null);
    throw new SfUiError('TIMEOUT', `${name} took no click in 5 s${disabled ? ': it stayed disabled' : ''}`, { recordId: f.recordId, button: name, disabled });
  });
};

async function cancel(f) {
  if (!(await isOpen(f))) { // navigation closed it; a form left in its place (Save & New's next New) is not cancelled
    const dialogs = await others(f, f.s.page.getByRole('button', { name: 'Save', exact: true }));
    if (dialogs.length) throw new SfUiError('FORM_CLOSED', `the edit form for ${f.recordId || 'the new record'} is no longer open; the form on screen is the dialog ${dialogs.map((d) => `"${d}"`).join(', ')}, which this tool did not open`, { recordId: f.recordId, dialogs });
    const back = await behind(f);
    if (back) throw back;
    if (await f.s.page.locator(A.formTab).filter({ visible: true }).count()) throw new SfUiError('FORM_CLOSED', `the edit form for ${f.recordId || 'the new record'} is no longer open; the console tab on screen holds a form this tool did not open`, { recordId: f.recordId });
    return;
  }
  await uncovered(f);
  await press(f, 'Cancel');
  await f.scope.waitFor({ state: 'hidden' });
}

module.exports = { editRecord, editInline, createRecord, setFields, filled, save, cancel, stored, valueCheck, wallTime, isoDate, setPicklist };
