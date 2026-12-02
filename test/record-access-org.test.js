'use strict';

// recordAccess live: UserRecordAccess for the persona's real user. Every fixture object but SfUiPrivate__c is public
// ReadWrite, so Account and Opportunity answer from object permissions, and SfUiPrivate__c from its sharing rule.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cli = require('../src/cli');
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
  const line = (id, rec, user) => `PASS ${id} ${rec} (read from UserRecordAccess for ${user}; restriction rules not included) [verified]`;
  // The username proves the persona resolved to that user, not a look-alike.
  assert.ok(r.out.includes(line('acc', `Account ${acc.Id}`, env.user)), said);
  assert.ok(r.out.includes(line('opp', `Opportunity ${opp.Id}`, env.user)), said);
  assert.ok(r.out.includes(line('shared', `SfUiPrivate__c ${shared.Id}`, priv.Username)), said);
  assert.ok(r.out.includes(line('hidden', `SfUiPrivate__c ${hidden.Id}`, priv.Username)), said);
  assert.equal(r.code, 0, said);
  // Control: the same hidden record asked as readable fails, so the PASS above could have come out red.
  const red = await verify(t, [check('hidden', 'SfUiPrivate__c', hidden.Id, ['SfUi_Probe_Private_Read'], { read: true })]);
  assert.equal(red.code, 1, red.out.join('\n'));
  assert.match(red.out[0], /^FAIL hidden SfUiPrivate__c \w+ read is false, the requirement says true/);
});
