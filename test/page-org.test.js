'use strict';

// The resolver scored against the page the browser renders, for every assignment case of the fixture.
// It logs in as the platform user and gives it the SfUi_Probe set (it opens the app), so run it alone.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { session, api } = require('..');
const { calibrate, overrides, profileName, resolvePage } = require('../src/page');
const verify = require('../src/verify');
const { auth, env, skip, record } = require('./helpers');
const CASES = require('./page-cases');

const DEF = path.join(__dirname, 'fixture', 'force-app', 'main', 'default');
const read = (rel) => fs.readFileSync(path.join(DEF, rel), 'utf8');

test('page resolver against the rendered page', { skip, timeout: 600_000 }, async (t) => {
  const s = await session.start(await auth(env.org));
  t.after(() => session.end(s));
  const rest = async (soql) => (await api.call(s, `/query?q=${encodeURIComponent(soql)}`, { as: 'admin' })).records;
  const userId = (await rest(`SELECT Id FROM User WHERE Username = '${env.user}'`))[0].Id;
  const set = (await rest("SELECT Id FROM PermissionSet WHERE Name = 'SfUi_Probe'"))[0].Id;
  if (!(await rest(`SELECT Id FROM PermissionSetAssignment WHERE AssigneeId = '${userId}' AND PermissionSetId = '${set}'`)).length) {
    await api.call(s, '/sobjects/PermissionSetAssignment', { method: 'POST', as: 'admin', body: { AssigneeId: userId, PermissionSetId: set } });
  }
  const ids = new Map();
  for (const c of CASES) {
    const key = `${c.object}/${c.recordType}`;
    if (ids.has(key)) continue;
    const rt = c.recordType && (await rest(`SELECT Id FROM RecordType WHERE SobjectType = '${c.object}' AND DeveloperName = '${c.recordType}'`))[0].Id;
    ids.set(key, await record(s, t, c.object, { Name: `calibrate ${key}`, ...(rt && { RecordTypeId: rt }) }));
  }
  const cases = CASES.map((c) => ({ ...c, recordId: ids.get(`${c.object}/${c.recordType}`), as: c.profile === 'System Administrator' ? 'admin' : userId }));
  const resolve = (c) => {
    const xml = read(`applications/${c.app}.app-meta.xml`);
    const app = { actionOverrides: overrides(xml, 'actionOverrides'), profileActionOverrides: overrides(xml, 'profileActionOverrides') };
    const objectOverrides = overrides(read(`objects/${c.object}/${c.object}.object-meta.xml`), 'actionOverrides');
    return resolvePage({ app, objectOverrides }, { object: c.object, profile: profileName(c.profile), recordType: c.recordType }).page;
  };
  const r = await calibrate(s, session, cases, resolve);
  console.log(`checked ${r.checked}, matched ${r.matched}`);
  assert.deepEqual(r.rows.filter((x) => !x.ok).map((x) => [x.app, x.object, x.profile, x.recordType, x.resolved, x.rendered]), []);
  assert.equal(r.checked, CASES.length);
});

// Read-only, as the admin: an empty project, so the app, the page and the profile come from the org, as a branch without them reads.
test('pageRequired confirms the persona gets the named page in the app, on the org', { skip, timeout: 120_000 }, async (t) => {
  const s = { ...(await session.fromAlias(env.org)), apiVersion: api.PINNED_VERSION };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'page-org-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const proj = { root, dirs: ['force-app'], namespace: null };
  // page-cases.js: a Standard Platform User gets SfUi_Typed_AppRtProfile_Page for Beta_Type in SfUi_App. Name is on no FLS.
  // The profile opens only standard__Platform (measured 2026-12-03), so SfUi_Probe gives the app, as in the calibration above.
  const check = (flexiPage) => ({ id: 'p', kind: 'pageRequired', persona: { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe'] }, object: 'SfUiTyped__c', recordType: 'Beta_Type', app: 'SfUi_App', flexiPage, field: 'Name', expect: { required: true } });
  const [gets, other] = await verify.RUNNERS.pageRequired([check('SfUi_Typed_AppRtProfile_Page'), check('SfUi_Typed_App_Page')], { s, api, proj });
  console.log(JSON.stringify({ gets, other }));
  assert.notEqual(gets.status, 'error', gets.error);
  assert.match(gets.detail, /the persona gets it from appProfile/);
  assert.equal(other.status, 'error');
  assert.match(other.error, /gets SfUi_Typed_AppRtProfile_Page \(appProfile\) for SfUiTyped__c Beta_Type in SfUi_App, not SfUi_Typed_App_Page$/);
});
