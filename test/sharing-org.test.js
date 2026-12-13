'use strict';

// The sharing fixture: SfUiPrivate__c is Private inside and out, and one criteria rule shares a record with
// Shared__c = true, Read, to all internal users. Every other fixture object is public, so this is the only record sharing hides.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { session, api } = require('..');
const cli = require('../src/cli');
const { env, skip, record, stamp } = require('./helpers');

const SRC = path.join(__dirname, 'fixture', 'force-app', 'main', 'default');
const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');

test('the fixture source holds a Private object and its criteria sharing rule', { timeout: 30_000 }, () => {
  const object = read('objects/SfUiPrivate__c/SfUiPrivate__c.object-meta.xml');
  assert.match(object, /<sharingModel>Private<\/sharingModel>/);
  assert.match(object, /<externalSharingModel>Private<\/externalSharingModel>/);
  const rule = read('sharingRules/SfUiPrivate__c.sharingRules-meta.xml');
  assert.match(rule, /<accessLevel>Read<\/accessLevel>[\s\S]*<allInternalUsers>[\s\S]*<field>Shared__c<\/field>[\s\S]*<value>True<\/value>/);
  const set = read('permissionsets/SfUi_Probe_Private_Read.permissionset-meta.xml');
  assert.match(set, /<allowRead>true<\/allowRead>[\s\S]*<object>SfUiPrivate__c<\/object>/);
});

// The screen-flow access fixture: a restricted user-context flow that reads Kind__c and writes Count__c, and the one set that enables it.
test('the fixture source holds a restricted screen flow and the set that enables it', { timeout: 30_000 }, () => {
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

test('flowAccess reads a restricted flow\'s access from the org\'s SetupEntityAccess, live', { skip, timeout: 180_000 }, async (t) => {
  const s = { ...(await session.fromAlias(env.org)), apiVersion: api.PINNED_VERSION };
  const [set] = (await api.call(s, `/query?q=${encodeURIComponent("SELECT Id FROM PermissionSet WHERE Name = 'SfUi_Probe_Flow_Access'")}`, { as: 'admin' })).records;
  if (!set) return t.skip('SfUi_Probe_Flow_Access is not on this org: deploy test/fixture');
  // The project holds the flow file and no set file, so the org's grants decide.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-access-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
  fs.mkdirSync(path.join(dir, 'force-app/main/default/flows'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'force-app/main/default/flows/SfUi_Access_Flow.flow-meta.xml'), read('flows/SfUi_Access_Flow.flow-meta.xml'));
  const check = (id, sets, run) => ({ id, kind: 'flowAccess', requirement: `req ${id}`, covers: ['flows/SfUi_Access_Flow'], persona: { profile: 'Standard Platform User', permissionSets: sets }, flow: 'SfUi_Access_Flow', expect: { run } });
  // Each arm in its own run, so each exit code is its own.
  const verifyOne = async (c) => {
    const file = path.join(dir, `${c.id}.json`);
    fs.writeFileSync(file, JSON.stringify({ checks: [c] }));
    const out = [];
    const code = await cli.main(['verify', '--org', env.org, '--checks', file], { log: (l) => out.push(l), warn: (l) => out.push(l) });
    return { out, code, said: out.join('\n') };
  };
  const on = await verifyOne(check('on', ['SfUi_Probe_NoKind', 'SfUi_Probe_Flow_Access'], true));
  assert.ok(on.out.some((l) => /^PASS on SfUi_Access_Flow run \(org; runs in user context .*; the org's active version matches the branch flow; .*\) \[verified\]$/.test(l)), on.said);
  // NoKind cannot read Kind__c, which the flow's Get Records reads: M3 measured that run ending in an error.
  assert.ok(on.out.some((l) => l.startsWith('FAIL on SfUi_Access_Flow Get_Kind SfUiProbe__c.Kind__c cannot read SfUiProbe__c.Kind__c; the flow ends with an error (measured) [predicted]')), on.said);
  assert.equal(on.code, 1, on.said);
  // A persona that cannot run the flow never reaches the Get Records, so no data line fails the run.
  const off = await verifyOne(check('off', ['SfUi_Probe_NoKind'], false));
  assert.ok(off.out.some((l) => /^PASS off SfUi_Access_Flow run \(org; .*; data not read: the persona cannot run the flow; .*\) \[verified\]$/.test(l)), off.said);
  assert.ok(!off.out.some((l) => l.includes('Get_Kind')), off.said);
  assert.equal(off.code, 0, off.said);
  // Unrestricted on the branch: System Administrator lacks Run Flows on this org and runs it by Manage Flow; the org's version is restricted.
  const flowFile = path.join(dir, 'force-app/main/default/flows/SfUi_Access_Flow.flow-meta.xml');
  fs.writeFileSync(flowFile, fs.readFileSync(flowFile, 'utf8').replace(/<isAdditionalPermissionRequiredToRun>true<\/isAdditionalPermissionRequiredToRun>/, ''));
  const admin = await verifyOne({ ...check('admin', [], true), persona: { profile: 'System Administrator', permissionSets: [] } });
  assert.ok(admin.out.some((l) => /^PASS admin SfUi_Access_Flow run \(org, Manage Flow; .*; the org's active version differs: restricted true vs false; .*\) \[predicted\]$/.test(l)), admin.said);
});
