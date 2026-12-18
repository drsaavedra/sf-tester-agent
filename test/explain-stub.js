'use strict';

// Preloaded after stub-server.js: a create that saves without the typed value, and an assert that reads another one.
const lib = require('..');
const { SfUiError } = lib;

lib.form.createRecord = async (s, objectApiName) => ({ missing: [], model: { objectApiName, fields: [] } });
// Blocked__c's save shows its rule's message on a field and the page; Unread__c's rules cannot be read.
lib.form.save = async (f) => {
  if (['Blocked__c', 'Unread__c'].includes(f.model.objectApiName)) return { outcome: 'blocked', toasts: [], fieldErrors: [{ apiName: 'Amount__c', label: 'Amount', message: 'Amount must be positive' }], pageErrors: ['Amount must be positive'] };
  throw new SfUiError('CREATE_UNCONFIRMED', 'stub: it does not hold Status__c', { recordId: 'a01x', object: 'ScanCase01__c', values: { checked: [], mismatched: [{ apiName: 'Status__c', typed: 'New', stored: 'Done' }], notChecked: [] } });
};
lib.assert.fieldValue = async (s, recordId, apiName, expected) => {
  throw new SfUiError('FIELD_VALUE_MISMATCH', `${apiName} expected ${JSON.stringify(expected)}`, { expected, api: 'Done', ui: 'Done', object: 'ScanCase01__c' });
};
lib.discover.objectContext = async (s, objectApiName) => {
  if (objectApiName === 'Unread__c') throw new SfUiError('API_ERROR', 'stub: tooling refused');
  return { objectApiName, onSave: { validationRules: [{ name: 'Amount_Positive', field: 'Amount__c', message: 'Amount must be positive' }, { name: 'Close_Date', field: null, message: 'Close date is past' }] } };
};
