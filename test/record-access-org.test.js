'use strict';

// recordAccess live: UserRecordAccess for the persona's real user. Every fixture object but SfUiPrivate__c is public
// ReadWrite, so Account and Opportunity answer from object permissions, and SfUiPrivate__c from its sharing rule.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cli = require('../src/cli');
const { sharingDiffers, loadProject, defaultConnect } = require('../src/verify');
const { session, api } = require('..');
const { env, skip } = require('./helpers');

const persona = (sets) => ({ profile: 'Standard Platform User', permissionSets: sets });
const check = (id, object, Id, sets, expect, extra = {}) => ({ id, kind: 'recordAccess', requirement: `req ${id}`, covers: [`sharingRules/${object}`], persona: persona(sets), object, match: { Id }, expect, ...extra });

async function verify(t, checks) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'record-access-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
  const file = path.join(dir, 'checks.json');
  fs.writeFileSync(file, JSON.stringify({ checks }));
  const out = [];
  const code = await cli.main(['verify', '--org', env.org, '--checks', file], { log: (l) => out.push(l), warn: (l) => out.push(l) });
  return { code, out };
}

test('recordAccess reads object permissions and sharing for the persona\'s real user, live', { skip, timeout: 300_000 }, async (t) => {
  const s = { ...(await session.fromAlias(env.org)), apiVersion: api.PINNED_VERSION };
  const rest = async (soql) => (await api.call(s, `/query?q=${encodeURIComponent(soql)}`, { as: 'admin' })).records;
  const [acc] = await rest('SELECT Id FROM Account LIMIT 1');
  const [opp] = await rest('SELECT Id FROM Opportunity LIMIT 1');
  const [shared] = await rest('SELECT Id FROM SfUiPrivate__c WHERE Shared__c = true ORDER BY CreatedDate LIMIT 1');
  const [hidden] = await rest('SELECT Id FROM SfUiPrivate__c WHERE Shared__c = false ORDER BY CreatedDate LIMIT 1');
  const [priv] = await rest("SELECT Username FROM User WHERE Name = 'Probe Private' AND IsActive = true");
  if (!acc || !opp || !shared || !hidden || !priv) return t.skip('needs an Account, an Opportunity, both SfUiPrivate__c records and the Probe Private user (sfui-pool-1)');
  const r = await verify(t, [
    check('acc', 'Account', acc.Id, ['SfUi_Probe_Read'], { read: true, edit: true, delete: false }),
    check('opp', 'Opportunity', opp.Id, ['SfUi_Probe_Read'], { read: false }),
    check('shared', 'SfUiPrivate__c', shared.Id, ['SfUi_Probe_Private_Read'], { read: true, edit: false }, { timeoutMs: 30_000 }),
    check('hidden', 'SfUiPrivate__c', hidden.Id, ['SfUi_Probe_Private_Read'], { read: false }, { timeoutMs: 30_000 }),
  ]);
  const said = r.out.join('\n');
  // A yes reads the object's restriction rules (none on the fixture); a no has none to read.
  const line = (id, rec, user, note = `no active restriction or scoping rule on ${rec.split(' ')[0]}`) => `PASS ${id} ${rec} (read from UserRecordAccess for ${user}; ${note}) [verified]`;
  const none = 'restriction rules not read, as no access asked is true';
  // The username proves the persona resolved to that user, not a look-alike.
  assert.ok(r.out.includes(line('acc', `Account ${acc.Id}`, env.user)), said);
  assert.ok(r.out.includes(line('opp', `Opportunity ${opp.Id}`, env.user, none)), said);
  assert.ok(r.out.includes(line('shared', `SfUiPrivate__c ${shared.Id}`, priv.Username)), said);
  assert.ok(r.out.includes(line('hidden', `SfUiPrivate__c ${hidden.Id}`, priv.Username, none)), said);
  assert.equal(r.code, 0, said);
  // Control: the same hidden record asked as readable fails, so the PASS above could have come out red.
  const red = await verify(t, [check('hidden', 'SfUiPrivate__c', hidden.Id, ['SfUi_Probe_Private_Read'], { read: true })]);
  assert.equal(red.code, 1, red.out.join('\n'));
  assert.match(red.out[0], /^FAIL hidden SfUiPrivate__c \w+ read is false, the requirement says true/);
});

test('the org holds SfUiPrivate__c\'s sharing rule and sharing models as the fixture branch files do, live', { skip, timeout: 120_000 }, async (t) => {
  // As a run reads: SOAP at the org's latest API version, which defaultConnect sets.
  const s = await defaultConnect(env.org, api);
  const keys = ['sharingRules/SfUiPrivate__c', 'objects/SfUiPrivate__c/SfUiPrivate__c'];
  const differs = async (proj) => Promise.all(keys.map((k) => sharingDiffers(k, { s, api, proj })));
  assert.deepEqual(await differs(loadProject(path.join(__dirname, 'fixture', 'checks.json'))), [null, null]);
  // Control: a copy that shares Edit and is Read by default differs on both keys, so the match above could have come out red.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'record-access-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app' }] }));
  const D = 'force-app/main/default';
  for (const [rel, from, to] of [['sharingRules/SfUiPrivate__c.sharingRules-meta.xml', '<accessLevel>Read<', '<accessLevel>Edit<'], ['objects/SfUiPrivate__c/SfUiPrivate__c.object-meta.xml', '<sharingModel>Private<', '<sharingModel>Read<']]) {
    const text = fs.readFileSync(path.join(__dirname, 'fixture', D, rel), 'utf8');
    assert.ok(text.includes(from), rel);
    fs.mkdirSync(path.dirname(path.join(dir, D, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, D, rel), text.replace(from, to));
  }
  assert.deepEqual((await differs(loadProject(path.join(dir, 'checks.json')))).map((why) => why?.endsWith('differs from the org: deploy the sharing change, then run again')), [true, true]);
});
