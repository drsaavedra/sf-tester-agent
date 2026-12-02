'use strict';

// The sharing fixture: SfUiPrivate__c is Private inside and out, and one criteria rule shares a record with
// Shared__c = true, Read, to all internal users. Every other fixture object is public, so this is the only record sharing hides.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { session, api } = require('..');
const { env, skip, record, stamp } = require('./helpers');

const SRC = path.join(__dirname, 'fixture', 'force-app', 'main', 'default');
const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');

test('the fixture source holds a Private object and its criteria sharing rule', () => {
  const object = read('objects/SfUiPrivate__c/SfUiPrivate__c.object-meta.xml');
  assert.match(object, /<sharingModel>Private<\/sharingModel>/);
  assert.match(object, /<externalSharingModel>Private<\/externalSharingModel>/);
  const rule = read('sharingRules/SfUiPrivate__c.sharingRules-meta.xml');
  assert.match(rule, /<accessLevel>Read<\/accessLevel>[\s\S]*<allInternalUsers>[\s\S]*<field>Shared__c<\/field>[\s\S]*<value>True<\/value>/);
  const set = read('permissionsets/SfUi_Probe_Private_Read.permissionset-meta.xml');
  assert.match(set, /<allowRead>true<\/allowRead>[\s\S]*<object>SfUiPrivate__c<\/object>/);
});

// The screen-flow access fixture: a restricted user-context flow that reads Kind__c and writes Count__c, and the one set that enables it.
test('the fixture source holds a restricted screen flow and the set that enables it', () => {
  const flow = read('flows/SfUi_Access_Flow.flow-meta.xml');
  assert.match(flow, /<isAdditionalPermissionRequiredToRun>true<\/isAdditionalPermissionRequiredToRun>/);
  assert.match(flow, /<runInMode>DefaultMode<\/runInMode>/);
  assert.match(flow, /<processType>Flow<\/processType>/);
  assert.match(flow, /<recordLookups>[\s\S]*<object>SfUiProbe__c<\/object>[\s\S]*<field>Kind__c<\/field>[\s\S]*<\/recordLookups>/);
  assert.match(flow, /<recordUpdates>[\s\S]*<field>Count__c<\/field>[\s\S]*<object>SfUiProbe__c<\/object>[\s\S]*<\/recordUpdates>/);
  const set = read('permissionsets/SfUi_Probe_Flow_Access.permissionset-meta.xml');
  assert.match(set, /<flowAccesses>\s*<enabled>true<\/enabled>\s*<flow>SfUi_Access_Flow<\/flow>\s*<\/flowAccesses>/);
});

test('the org shares only the record the rule names', { skip, timeout: 120_000 }, async (t) => {
  const s = { ...(await session.fromAlias(env.org)), apiVersion: api.PINNED_VERSION };
  const rest = async (soql) => (await api.call(s, `/query?q=${encodeURIComponent(soql)}`, { as: 'admin' })).records;
  const [def] = await rest(`SELECT InternalSharingModel, ExternalSharingModel FROM EntityDefinition WHERE QualifiedApiName = 'SfUiPrivate__c'`);
  if (!def) return t.skip('SfUiPrivate__c is not on this org: deploy test/fixture');
  assert.deepEqual([def.InternalSharingModel, def.ExternalSharingModel], ['Private', 'Private']);
  const shared = await record(s, t, 'SfUiPrivate__c', { Name: `SMOKE TEST shared ${stamp()}`, Shared__c: true });
  const hidden = await record(s, t, 'SfUiPrivate__c', { Name: `SMOKE TEST hidden ${stamp()}`, Shared__c: false });
  const rows = await rest(`SELECT ParentId FROM SfUiPrivate__Share WHERE RowCause = 'Rule' AND ParentId IN ('${shared}', '${hidden}')`);
  assert.deepEqual(rows.map((r) => r.ParentId), [shared]);
});
