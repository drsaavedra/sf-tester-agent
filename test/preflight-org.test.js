'use strict';

// sf_preflight live, read-only: the probe users of the fixture, found by name, against SfUi_App (sfui-pool-3 holds them all).
const test = require('node:test');
const assert = require('node:assert/strict');
const { session, api } = require('..');
const preflight = require('../src/preflight');
const { env, skip } = require('./helpers');

const NAMES = ['Probe NoKind', 'Probe Platform', 'Probe Breaker', 'Probe Standard'];

test('sf_preflight reads each probe user\'s app, object, record and component, live', { skip, timeout: 300_000 }, async (t) => {
  const s = { ...(await session.fromAlias(env.org)), apiVersion: api.PINNED_VERSION };
  const q = async (soql) => (await api.call(s, `/query?q=${encodeURIComponent(soql)}`, { as: 'admin' })).records;
  const users = await q(`SELECT Name, Username FROM User WHERE IsActive = true AND Name IN (${NAMES.map((n) => `'${n}'`).join(', ')})`);
  if (users.length !== NAMES.length) return t.skip(`needs active users ${NAMES.join(', ')}: found ${users.map((u) => u.Name).join(', ') || 'none'}`);
  const [rec] = await q("SELECT Id FROM SfUiProbe__c WHERE Name = 'Flow Access M3 control'");
  if (!rec) return t.skip('needs the SfUiProbe__c record "Flow Access M3 control"');
  const by = Object.fromEntries(users.map((u) => [u.Name, u.Username]));
  const got = await preflight.run({
    org: env.org, users: NAMES.map((n) => by[n]), app: 'SfUi_App', objects: ['SfUiProbe__c', 'SfUiTyped__c'], records: [rec.Id],
    components: [{ object: 'SfUiDyn__c', flexiPage: 'SfUi_Dyn_Gated_Page', component: 'force:highlightsPanel' }],
  });
  const said = JSON.stringify(got, null, 1);
  // Each user's items as "item what status", in the order the tool gives them.
  const rows = (name) => got.users.find((u) => u.user === by[name]).items.map((i) => `${i.item} ${i.app ?? i.object ?? i.component ?? ''} ${i.status}`.replace('  ', ' '));
  const objRec = (probe, typed, record) => [`object SfUiProbe__c ${probe}`, `object SfUiTyped__c ${typed}`, `record SfUiProbe__c ${record}`];
  // Finding 2026-12-02 preflight reads: /ui-api/apps as each user, and the grants, recordAccess and componentVisible arms.
  assert.deepEqual(rows('Probe NoKind'), ['loginAs ok', 'app SfUi_App ok', ...objRec('ok', 'missing', 'ok'), 'component force:highlightsPanel missing'], said);
  assert.deepEqual(rows('Probe Platform'), ['loginAs ok', 'app SfUi_App missing', ...objRec('ok', 'missing', 'ok'), 'component force:highlightsPanel missing'], said);
  assert.deepEqual(rows('Probe Breaker'), ['loginAs ok', 'app SfUi_App missing', ...objRec('ok', 'ok', 'ok'), 'component force:highlightsPanel missing'], said);
  // Probe Standard's component is missing because it cannot open SfUi_App, whatever its page check answers (the readMetadata read is the next test's).
  assert.deepEqual(rows('Probe Standard'), ['loginAs ok', 'app SfUi_App missing', ...objRec('missing', 'missing', 'missing'), 'component force:highlightsPanel missing'], said);
  // The join: Platform's page shows the component, and the app it is in is one Platform cannot open.
  assert.ok(got.setup.includes(`${by['Probe Platform']}: force:highlightsPanel on SfUi_Dyn_Gated_Page: it is in app SfUi_App, which the user cannot open`), said);
  assert.ok(got.setup.includes(`${by['Probe NoKind']}: force:highlightsPanel on SfUi_Dyn_Gated_Page: force:highlightsPanel is hidden, the requirement says shown`), said);
});

test('sf_preflight reads a component on the object\'s org default page, live', { skip, timeout: 180_000 }, async () => {
  const s = await session.fromAlias(env.org);
  // The admin's profile has no SfUi_App row for SfUiDyn__c, so the object's own default, SfUi_Dyn_Record_Page, read by readMetadata, decides.
  const at = (component) => ({ object: 'SfUiDyn__c', flexiPage: 'SfUi_Dyn_Record_Page', component });
  const got = await preflight.run({ org: env.org, users: [s.username], app: 'SfUi_App', components: [at('force:highlightsPanel'), at('flexipage:tabset')] });
  const said = JSON.stringify(got, null, 1);
  assert.deepEqual(got.users[0].items.filter((i) => i.item === 'component').map((i) => `${i.component} ${i.status}`), ['force:highlightsPanel ok', 'flexipage:tabset missing'], said);
});
