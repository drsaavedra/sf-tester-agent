'use strict';

// Preloaded after stub-server.js: a create that saves without the typed value, and an assert that reads another one.
const lib = require('..');
const { SfUiError } = lib;

lib.form.createRecord = async (s, objectApiName) => ({ missing: [], model: { objectApiName, fields: [] } });
lib.form.save = async () => {
  throw new SfUiError('CREATE_UNCONFIRMED', 'stub: it does not hold Status__c', { recordId: 'a01x', object: 'ScanCase01__c', values: { checked: [], mismatched: [{ apiName: 'Status__c', typed: 'New', stored: 'Done' }], notChecked: [] } });
};
lib.assert.fieldValue = async (s, recordId, apiName, expected) => {
  throw new SfUiError('FIELD_VALUE_MISMATCH', `${apiName} expected ${JSON.stringify(expected)}`, { expected, api: 'Done', ui: 'Done', object: 'ScanCase01__c' });
};
