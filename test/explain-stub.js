'use strict';

// Preloaded after stub-server.js: a create that saves without the typed value, and an assert that reads another one.
const lib = require('..');
const { SfUiError } = lib;

// Apex__c: opening its form makes an Apex call that comes back in an ERROR state, as the page's network would show it.
const apexCall = (page) => page.emit('requestfinished', {
  url: () => 'https://x/aura?r=1&aura.ApexAction.execute=1', timing: () => ({ responseEnd: 5 }),
  postData: () => new URLSearchParams({ message: JSON.stringify({ actions: [{ id: '1', params: { classname: 'OrderCtl', method: 'save' } }] }) }).toString(),
  response: async () => ({ text: async () => `while(1);\n${JSON.stringify({ actions: [{ id: '1', state: 'ERROR', error: [{ exceptionType: 'System.DmlException', message: 'Insert failed: REQUIRED_FIELD_MISSING\nline two' }] }] })}` }),
});
lib.form.createRecord = async (s, objectApiName) => {
  if (objectApiName === 'Apex__c') { apexCall(s.context); await new Promise((r) => { setTimeout(r, 20); }); }
  // ReqPage__c: a Dynamic Forms page that has a field its layout does not.
  return { page: s.page, missing: [], model: { objectApiName, fields: objectApiName === 'ReqPage__c' ? [{ apiName: 'Hidden__c', label: 'Hidden Field', dataType: 'String', editable: true }] : [] } };
};
// Blocked__c's save shows its rule's message on a field and the page; Unread__c's rules cannot be read.
lib.form.save = async (f) => {
  // Req__c: Amount__c is on the form and empty; Hidden Field is required and only the page names it.
  if (['Req__c', 'ReqPage__c'].includes(f.model.objectApiName)) return { outcome: 'blocked', toasts: [], fieldErrors: [{ apiName: 'Amount__c', label: 'Amount', message: 'Complete this field.' }], pageErrors: ['These required fields must be completed: Hidden Field'] };
  // Covered__c: a dialog lies over the form, so the save stops before it presses anything.
  if (f.model.objectApiName === 'Covered__c') throw Object.assign(new SfUiError('FORM_COVERED', 'stub: under a dialog'), { unpressed: true });
  // Conflict__c: another save changed the record while the form was open.
  if (f.model.objectApiName === 'Conflict__c') return { outcome: 'conflict', snapshot: 'Choose values to keep', toasts: [], fieldErrors: [], pageErrors: [] };
  // Same__c: the record already held the value set, as far as the form knows: a click may have changed another box.
  if (f.model.objectApiName === 'Same__c') return { outcome: 'saved', recordId: 'a0SAME', toasts: [], fieldErrors: [], pageErrors: [], ...(!f.touched && { unchanged: ['Amount__c'] }) };
  // Retry__c: blocked by its rule once, then saved on the same form.
  if (f.model.objectApiName === 'Retry__c' && (f.tries = (f.tries || 0) + 1) > 1) return { outcome: 'saved', recordId: 'a0RETRYSAVED', toasts: [] };
  if (['Blocked__c', 'Unread__c', 'Hang__c', 'Retry__c'].includes(f.model.objectApiName)) return { outcome: 'blocked', toasts: [], fieldErrors: [{ apiName: 'Amount__c', label: 'Amount', message: 'Amount must be positive' }], pageErrors: ['Amount must be positive'] };
  throw new SfUiError('CREATE_UNCONFIRMED', 'stub: it does not hold Status__c', { recordId: 'a01x', object: 'ScanCase01__c', values: { checked: [], mismatched: [{ apiName: 'Status__c', typed: 'New', stored: 'Done' }], notChecked: [] } });
};
lib.form.cancel = async () => {};
// a0STALE and a0WRONG: the page shows Open while the record holds Won; a reload shows Won on a0STALE only.
const shown = new Map();
lib.assert.fieldValue = async (s, recordId, apiName, expected) => {
  if (/^a0(STALE|WRONG)/.test(recordId)) {
    s.page.url = () => `https://x/lightning/r/Split__c/${recordId}/view`;
    const ui = recordId.startsWith('a0STALE') && shown.has(recordId) ? 'Won' : 'Open';
    // explain's reload of a0STALE makes a failed Apex call after the verdict, which is no cause of it.
    if (ui === 'Won') { apexCall(s.context); await new Promise((r) => { setTimeout(r, 20); }); }
    shown.set(recordId, true);
    if (ui === expected) return { api: 'Won', apiDisplay: 'Won', ui };
    throw new SfUiError('FIELD_VALUE_MISMATCH', `${apiName} expected ${JSON.stringify(expected)}`, { expected, api: 'Won', apiDisplay: 'Won', ui, object: 'Split__c' });
  }
  // a0RETRY: async automation not done yet on the first read; the retry passes.
  if (recordId === 'a0RETRY' && shown.has(recordId)) return { api: expected, apiDisplay: expected, ui: expected };
  shown.set(recordId, true);
  throw new SfUiError('FIELD_VALUE_MISMATCH', `${apiName} expected ${JSON.stringify(expected)}`, { expected, api: 'Done', ui: 'Done', object: 'ScanCase01__c' });
};
lib.discover.objectContext = async (s, objectApiName) => {
  if (objectApiName === 'Unread__c') throw new SfUiError('API_ERROR', 'stub: tooling refused');
  if (objectApiName === 'Hang__c') return new Promise(() => {}); // an org read that never answers
  return { objectApiName, onSave: { validationRules: [{ name: 'Amount_Positive', field: 'Amount__c', message: 'Amount must be positive' }, { name: 'Close_Date', field: null, message: 'Close date is past' }] } };
};
const call = lib.api.call;
lib.api.call = async (s, p, o) => (/^\/ui-api\/object-info\/Req(Page)?__c$/.test(p)
  ? { fields: { Amount__c: { apiName: 'Amount__c', label: 'Amount' }, Hidden__c: { apiName: 'Hidden__c', label: 'Hidden Field' } } } : call(s, p, o));
lib.modal.open = async () => null; // no dialog over the page
lib.validity.personaOf = async () => ({ profile: 'Standard User', permissionSets: ['Sales'] });
// A pageRequired check as verify prints it: Amount__c required on Req__c's layout, every other field not on its layout.
const access = require('../src/access');
const run = access.run;
access.run = async (args, o) => {
  if (!args.checks?.[0]?.kind) return run(args, o);
  const as = (c) => `as ${c.persona.profile} [${c.persona.permissionSets}] in ${require('node:path').basename(args.project)}`;
  return { verdict: 'red', exit: 1, lines: args.checks.map((c) => (c.object === 'Req__c' && c.field === 'Amount__c'
    ? `PASS ${c.id} ${c.field} (layout Req Layout from org: required; ${as(c)} (org)) [predicted]`
    : `FAIL ${c.id} ${c.field} not on layout Req Layout (layout Req Layout from org; ${as(c)}) [predicted]`)) };
};
