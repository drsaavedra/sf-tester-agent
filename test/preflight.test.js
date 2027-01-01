'use strict';

// sf_preflight: Login As and the app for each named user, from stubbed reads. No org.
const test = require('node:test');
const assert = require('node:assert/strict');
const { z } = require('zod');
const { preflight, runnerOf, ARGS } = require('../src/preflight');
const verify = require('../src/verify');

const APP18 = '02u000000000001AAA';
const OTHER = '02u000000000009AAA';
const USERS = [
  { Id: '005000000000001AAA', Username: 'ok@x.org', IsActive: true, ProfileId: '00e000000000001AAA', Profile: { Name: 'Standard Platform User' } },
  { Id: '005000000000002AAA', Username: 'frozen@x.org', IsActive: true, ProfileId: '00e000000000001AAA', Profile: { Name: 'Standard Platform User' } },
  { Id: '005000000000003AAA', Username: 'noapp@x.org', IsActive: true, ProfileId: '00e000000000001AAA', Profile: { Name: 'Standard Platform User' } },
  { Id: '005000000000004AAA', Username: 'gone@x.org', IsActive: false, ProfileId: '00e000000000001AAA', Profile: { Name: 'Standard Platform User' } },
  { Id: '005000000000005AAA', Username: "o'neil@x.org", IsActive: true, ProfileId: '00e000000000001AAA', Profile: { Name: 'Standard Platform User' } },
];
const set = (Id, Name) => ({ PermissionSetId: Id, PermissionSet: { Name, NamespacePrefix: null }, PermissionSetGroup: null });

// The org's answers by the query's object; app: what AppDefinition and AppMenuItem hold for the app asked.
function org({ app = { UiType: 'Lightning', NavType: 'Standard' }, consoleSets = [], grants = ['0PS000000000001'], others = [], results = {} } = {}) {
  const asked = [];
  const query = async (q) => {
    asked.push(q);
    // SOQL compares a string in any case.
    if (/FROM User WHERE/.test(q)) return USERS.filter((u) => q.toLowerCase().includes(`'${u.Username.replace(/'/g, "\\'")}'`));
    if (/FROM UserLogin/.test(q)) return USERS.map((u) => ({ UserId: u.Id, IsFrozen: u.Username === 'frozen@x.org' }));
    if (/FROM PermissionSetAssignment/.test(q)) {
      return [{ AssigneeId: USERS[0].Id, ...set('0PS000000000001AAA', 'App_Set') }, { AssigneeId: USERS[1].Id, ...set('0PS000000000001AAA', 'App_Set') },
        { AssigneeId: USERS[2].Id, ...set('0PS000000000002AAA', 'Other_Set') }, { AssigneeId: USERS[4].Id, ...set('0PS000000000001AAA', 'App_Set') }];
    }
    if (/IsOwnedByProfile = true/.test(q)) return [{ Id: '0PS00000000000PAAA', ProfileId: '00e000000000001AAA' }];
    if (/PermissionsLightningConsoleAllowedForUser/.test(q)) return consoleSets.filter((id) => q.includes(id)).map((Id) => ({ Id }));
    if (/FROM AppDefinition/.test(q)) return app ? [{ DeveloperName: 'My_App', NamespacePrefix: null, ...app }] : [];
    // As the org: AppMenuItem answers by ApplicationId only (a Name filter finds no standard app). OTHER is another app.
    if (/FROM AppMenuItem WHERE ApplicationId IN/.test(q)) return [{ ApplicationId: APP18, Name: 'My_App', NamespacePrefix: app?.NamespacePrefix ?? null }, { ApplicationId: OTHER, Name: 'Other_App', NamespacePrefix: null }].filter((m) => q.includes(m.ApplicationId));
    if (/FROM AppMenuItem/.test(q)) return [];
    // SetupEntityAccess gives 18-character ids; the set ids it is asked for come from the reads above.
    if (/FROM EntityDefinition WHERE KeyPrefix IN/.test(q)) return [{ KeyPrefix: 'a04', QualifiedApiName: 'Probe__c' }].filter((e) => q.includes(`'${e.KeyPrefix}'`));
    if (/FROM SetupEntityAccess/.test(q)) return [...grants.filter((p) => q.includes(p)).map((p) => ({ ParentId: `${p}AAA`, SetupEntityId: APP18 })), ...others.filter((p) => q.includes(p)).map((p) => ({ ParentId: `${p}AAA`, SetupEntityId: OTHER }))];
    throw new Error(`unexpected query ${q}`);
  };
  // check: verify's runner, stubbed by kind; results maps a check's requirement to its result, else a pass.
  const ran = [];
  const check = async (kind, checks, self) => { ran.push({ kind, checks, self }); return checks.map((c) => ({ check: c.id, name: c.id, status: 'pass', evidence: 'verified', ...results[c.requirement] })); };
  return { query, asked, ran, check, policy: async () => ({ loginAs: true }) };
}
const items = (out, user) => Object.fromEntries(out.users.find((u) => u.user === user).items.map((i) => [i.item, i]));

test('an active user who holds the app is ok on Login As and on the app, and the app answer is predicted', { timeout: 30_000 }, async () => {
  const out = await preflight(org(), { users: ['ok@x.org'], app: 'My_App' });
  const it = items(out, 'ok@x.org');
  assert.equal(it.loginAs.status, 'ok');
  assert.equal(it.app.status, 'ok');
  assert.equal(it.app.predicted, true);
  assert.deepEqual(out.users[0].persona, { profile: 'Standard Platform User', permissionSets: ['App_Set'] });
  assert.deepEqual(out.setup, []);
});

test('a frozen user and a user with no app row each give a missing setup line', { timeout: 30_000 }, async () => {
  const out = await preflight(org(), { users: ['frozen@x.org', 'noapp@x.org'], app: 'My_App' });
  assert.equal(items(out, 'frozen@x.org').loginAs.status, 'missing');
  assert.equal(items(out, 'frozen@x.org').app.status, 'ok');
  assert.equal(items(out, 'noapp@x.org').app.status, 'missing');
  assert.equal(items(out, 'noapp@x.org').loginAs.status, 'ok');
  assert.equal(out.setup.length, 2);
  assert.match(out.setup.find((l) => l.startsWith('frozen@x.org')), /unfreeze/);
  assert.match(out.setup.find((l) => l.startsWith('noapp@x.org')), /My_App/);
});

test('the org setting off is a missing setup line, and the user\'s own grant is unknown', { timeout: 30_000 }, async () => {
  const o = org();
  o.policy = async () => ({ loginAs: false });
  const out = await preflight(o, { users: ['ok@x.org'], app: 'My_App' });
  const { loginAs } = items(out, 'ok@x.org');
  assert.equal(loginAs.status, 'missing');
  assert.equal(loginAs.grant, 'unknown');
  assert.match(out.setup[0], /Administrators Can Log in as Any User/);
  const on = items(await preflight(org(), { users: ['ok@x.org'], app: 'My_App' }), 'ok@x.org').loginAs;
  assert.equal(on.grant, undefined, 'control: the setting on reads no grant');
});

test('the alias\'s own user needs no Login As, whatever the setting', { timeout: 30_000 }, async () => {
  const o = org();
  o.policy = async () => ({ loginAs: false });
  o.owner = 'OK@x.org';
  assert.equal(items(await preflight(o, { users: ['ok@x.org'], app: 'My_App' }), 'ok@x.org').loginAs.status, 'ok');
});

test('an inactive user is found and is missing, not an unknown username', { timeout: 30_000 }, async () => {
  const out = await preflight(org(), { users: ['gone@x.org'], app: 'My_App' });
  assert.equal(items(out, 'gone@x.org').loginAs.status, 'missing');
  assert.match(out.setup[0], /^gone@x\.org: activate the user/);
});

test('a username with no user is a missing line, so a typo never reads as ready', { timeout: 30_000 }, async () => {
  const out = await preflight(org(), { users: ['typo@x.org', 'ok@x.org'], app: 'My_App' });
  assert.equal(items(out, 'typo@x.org').user.status, 'missing');
  assert.equal(out.users[0].persona, null);
  assert.deepEqual(out.setup.map((l) => l.split(':')[0]), ['typo@x.org']);
});

test('a username with a quote is escaped in the query, and its user is found', { timeout: 30_000 }, async () => {
  const o = org();
  const out = await preflight(o, { users: ["o'neil@x.org"], app: 'My_App' });
  assert.equal(items(out, "o'neil@x.org").app.status, 'ok');
  const q = o.asked.find((x) => /FROM User WHERE/.test(x));
  assert.ok(q.includes("'o\\'neil@x.org'"), q);
});

test('an app that is not a Lightning app, or not in the org, is missing for every user', { timeout: 30_000 }, async () => {
  for (const [app, why] of [[{ UiType: 'Aloha', NavType: 'Standard' }, /Aloha app/], [null, /no app My_App in the org/]]) {
    const out = await preflight(org({ app }), { users: ['ok@x.org'], app: 'My_App' });
    assert.equal(items(out, 'ok@x.org').app.status, 'missing', JSON.stringify(app));
    assert.match(out.setup.join('\n'), why);
  }
});

test('a console app also needs the Lightning Console User permission on one of the user\'s sets', { timeout: 30_000 }, async () => {
  const consoleApp = { UiType: 'Lightning', NavType: 'Console' };
  const without = await preflight(org({ app: consoleApp }), { users: ['ok@x.org'], app: 'My_App' });
  assert.equal(items(without, 'ok@x.org').app.status, 'missing');
  assert.match(without.setup[0], /Lightning Console User/);
  const withIt = await preflight(org({ app: consoleApp, consoleSets: ['0PS00000000000PAAA'] }), { users: ['ok@x.org'], app: 'My_App' });
  assert.equal(items(withIt, 'ok@x.org').app.status, 'ok', 'control: the profile\'s own set grants it');
});

test('the profile\'s own set grants an app too', { timeout: 30_000 }, async () => {
  const out = await preflight(org({ grants: ['0PS00000000000P'] }), { users: ['noapp@x.org'], app: 'My_App' });
  assert.equal(items(out, 'noapp@x.org').app.status, 'ok');
});

test('a standard app is found through its grants, as the org names it by ApplicationId only', { timeout: 30_000 }, async () => {
  const out = await preflight(org({ app: { UiType: 'Lightning', NavType: 'Standard', NamespacePrefix: 'standard' } }), { users: ['ok@x.org'], app: 'My_App' });
  assert.equal(items(out, 'ok@x.org').app.status, 'ok');
});

test('a set that grants another app does not grant this one', { timeout: 30_000 }, async () => {
  const out = await preflight(org({ grants: [], others: ['0PS000000000002'] }), { users: ['noapp@x.org'], app: 'My_App' });
  assert.equal(items(out, 'noapp@x.org').app.status, 'missing');
  const control = await preflight(org({ grants: ['0PS000000000002'] }), { users: ['noapp@x.org'], app: 'My_App' });
  assert.equal(items(control, 'noapp@x.org').app.status, 'ok', 'control: the same set granting this app');
});

test('a policy the alias cannot read makes Login As unknown, and a bug in the read still throws', { timeout: 30_000 }, async () => {
  const { SfUiError } = require('../src/errors');
  const o = org();
  o.policy = async () => { throw new SfUiError('API_ERROR', 'readMetadata SecuritySettings answered 500'); };
  const { loginAs } = items(await preflight(o, { users: ['ok@x.org'], app: 'My_App' }), 'ok@x.org');
  assert.equal(loginAs.status, 'unknown');
  assert.match(loginAs.detail, /answered 500/);
  o.policy = async () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); };
  assert.equal(items(await preflight(o, { users: ['ok@x.org'], app: 'My_App' }), 'ok@x.org').loginAs.status, 'unknown', 'a policy read past its deadline');
  o.policy = async () => { throw new TypeError('x is not a function'); };
  await assert.rejects(preflight(o, { users: ['ok@x.org'], app: 'My_App' }), TypeError);
});

test('in a namespaced org an unprefixed app name finds the org\'s own app', { timeout: 30_000 }, async () => {
  const o = org({ app: { UiType: 'Lightning', NavType: 'Standard', NamespacePrefix: 'sfui' } });
  const base = o.query;
  // As the org: the app's row carries the org's namespace, so only a filter naming it finds the row.
  o.query = async (q) => (/FROM AppDefinition/.test(q) && !q.includes("NamespacePrefix = 'sfui'") ? [] : base(q));
  o.namespace = 'sfui';
  assert.equal(items(await preflight(o, { users: ['ok@x.org'], app: 'My_App' }), 'ok@x.org').app.status, 'ok');
  o.namespace = null;
  assert.equal(items(await preflight(o, { users: ['ok@x.org'], app: 'My_App' }), 'ok@x.org').app.status, 'missing', 'control: no namespace, no row');
});

test('the org\'s own app wins over a standard app of the same name, whatever the namespace sorts as', { timeout: 30_000 }, async () => {
  const o = org({ app: { UiType: 'Lightning', NavType: 'Standard', NamespacePrefix: 'zz' } }); // AppMenuItem names the zz app
  const base = o.query;
  // As ORDER BY NamespacePrefix would give them: 'standard' sorts before 'zz'.
  const rows = [{ DeveloperName: 'My_App', NamespacePrefix: 'standard', UiType: 'Aloha', NavType: 'Standard' }, { DeveloperName: 'My_App', NamespacePrefix: 'zz', UiType: 'Lightning', NavType: 'Standard' }];
  o.query = async (q) => (/FROM AppDefinition/.test(q) ? rows : base(q));
  o.namespace = 'zz';
  assert.equal(items(await preflight(o, { users: ['ok@x.org'], app: 'My_App' }), 'ok@x.org').app.status, 'ok');
  rows.reverse();
  assert.equal(items(await preflight(o, { users: ['ok@x.org'], app: 'My_App' }), 'ok@x.org').app.status, 'ok', 'control: the other order');
  // A local app beats the org's namespace too: the zz row is Classic now, the local one Lightning.
  rows.splice(0, 2, { DeveloperName: 'My_App', NamespacePrefix: 'zz', UiType: 'Aloha', NavType: 'Standard' }, { DeveloperName: 'My_App', NamespacePrefix: null, UiType: 'Lightning', NavType: 'Standard' });
  const local = await preflight(o, { users: ['ok@x.org'], app: 'My_App' });
  assert.doesNotMatch(local.setup.join('\n'), /Aloha/, 'the local Lightning app, not the zz Classic one');
});

// As sfui-pool-3 holds them (2026-12-03): developer name Sales is the Classic app, LightningSales is labelled Sales.
const SALES = [{ DeveloperName: 'Sales', NamespacePrefix: 'standard', Label: 'Sales', UiType: 'Aloha', NavType: 'Standard' },
  { DeveloperName: 'LightningSales', NamespacePrefix: 'standard', Label: 'Sales', UiType: 'Lightning', NavType: 'Standard' },
  { DeveloperName: 'SalesforceCMS', NamespacePrefix: 'standard', Label: 'Digital Experiences', UiType: 'Lightning', NavType: 'Standard' }];
// other: the app the users' sets also grant (SetupEntityAccess to OTHER), as AppMenuItem names it.
function salesOrg(rows = SALES, other, others = ['0PS000000000001']) {
  const o = org(other ? { others } : {});
  const base = o.query;
  o.query = async (q) => {
    if (/FROM AppDefinition WHERE DeveloperName/.test(q)) return rows.filter((r) => q.includes(`DeveloperName = '${r.DeveloperName}'`));
    if (/FROM AppDefinition/.test(q)) return rows;
    if (/FROM AppMenuItem WHERE ApplicationId IN/.test(q)) return [{ ApplicationId: APP18, Name: 'LightningSales', NamespacePrefix: 'standard' }, ...(other ? [{ ApplicationId: OTHER, ...other }] : [])].filter((m) => q.includes(m.ApplicationId));
    return base(q);
  };
  return o;
}
const PLACED = [{ object: 'Probe__c', flexiPage: 'Probe_Page', component: 'c:probe' }];

test('an app named by its label opens the Lightning app with that label, not a Classic app of that developer name', { timeout: 30_000 }, async () => {
  for (const app of ['Sales', 'sales']) {
    const o = salesOrg();
    const out = await preflight(o, { users: ['ok@x.org'], app, components: PLACED });
    const it = items(out, 'ok@x.org');
    assert.equal(it.app.status, 'ok', `${app}: ${out.setup}`);
    assert.equal(it.app.app, 'LightningSales');
    assert.equal(o.ran[0].checks[0].app, 'LightningSales', 'componentVisible reads the page of the app picked');
  }
});

test('a Lightning app by developer name wins over another app\'s label', { timeout: 30_000 }, async () => {
  const rows = [...SALES, { DeveloperName: 'Service', NamespacePrefix: 'standard', Label: 'LightningSales', UiType: 'Lightning', NavType: 'Console' }];
  const it = items(await preflight(salesOrg(rows), { users: ['ok@x.org'], app: 'LightningSales' }), 'ok@x.org');
  assert.equal(it.app.status, 'ok');
  assert.equal(it.app.app, 'LightningSales');
});

test('a label only a Classic app carries is that app\'s Classic reason, not a missing app', { timeout: 30_000 }, async () => {
  const rows = [...SALES, { DeveloperName: 'Field_Ops', NamespacePrefix: null, Label: 'Field Ops', UiType: 'Aloha', NavType: 'Standard' }];
  const it = items(await preflight(salesOrg(rows), { users: ['ok@x.org'], app: 'field ops' }), 'ok@x.org');
  assert.equal(it.app.status, 'missing');
  assert.deepEqual(it.app.setup, ['field ops is a Aloha app: sf-tester opens Lightning apps only']);
});

test('a label two Lightning apps the users are given share is refused, naming both', { timeout: 30_000 }, async () => {
  const rows = [...SALES, { DeveloperName: 'Sales_Ops', NamespacePrefix: 'acme', Label: 'Sales', UiType: 'Lightning', NavType: 'Standard' }];
  await assert.rejects(preflight(salesOrg(rows, { Name: 'Sales_Ops', NamespacePrefix: 'acme' }), { users: ['ok@x.org'], app: 'Sales' }), (e) => e.code === 'AMBIGUOUS' && /LightningSales or acme__Sales_Ops/.test(e.message));
  // No user is given either: which one to grant is the developer's to name.
  await assert.rejects(preflight(salesOrg(rows), { users: ['noapp@x.org'], app: 'Sales' }), (e) => e.code === 'AMBIGUOUS' && /LightningSales or acme__Sales_Ops/.test(e.message));
});

test('a clone that shares the label and that no named user is given does not make the label ambiguous', { timeout: 30_000 }, async () => {
  const rows = [...SALES, { DeveloperName: 'Sales_Clone', NamespacePrefix: null, Label: 'Sales', UiType: 'Lightning', NavType: 'Standard' }];
  const it = items(await preflight(salesOrg(rows), { users: ['ok@x.org'], app: 'Sales' }), 'ok@x.org');
  assert.equal(it.app.status, 'ok');
  assert.equal(it.app.app, 'LightningSales', 'the app the user is given, as sf_start opens it');
});

test('the app is read beside the users, not after them', { timeout: 30_000 }, async () => {
  const o = org();
  const base = o.query;
  let seen;
  const appRead = new Promise((r) => { seen = r; });
  o.query = async (q) => {
    if (/FROM AppDefinition/.test(q)) seen();
    if (/FROM User WHERE/.test(q)) await Promise.race([appRead, new Promise((_, no) => setTimeout(() => no(new Error('the app was read only after the users')), 1000).unref())]);
    return base(q);
  };
  assert.equal(items(await preflight(o, { users: ['ok@x.org'], app: 'My_App' }), 'ok@x.org').app.status, 'ok');
});

test('a developer name that is also the label of another app the users are given warns, as sf_start does', { timeout: 30_000 }, async () => {
  const service = { DeveloperName: 'Service', NamespacePrefix: 'standard', Label: 'LightningSales', UiType: 'Lightning', NavType: 'Console' };
  const it = items(await preflight(salesOrg([...SALES, service], { Name: 'Service', NamespacePrefix: 'standard' }), { users: ['ok@x.org'], app: 'LightningSales' }), 'ok@x.org');
  assert.equal(it.app.app, 'LightningSales');
  assert.match(it.app.warning, /LightningSales is also the label of app Service; .* Pass Service to open that one/);
  const none = items(await preflight(salesOrg([...SALES, service]), { users: ['ok@x.org'], app: 'LightningSales' }), 'ok@x.org');
  assert.equal(none.app.warning, undefined, 'control: an app no user is given is not in sf_start\'s list either');
});

test('of two named users, only the one whose own sets grant the other app gets the name-wins warning', { timeout: 30_000 }, async () => {
  const service = { DeveloperName: 'Service', NamespacePrefix: 'standard', Label: 'LightningSales', UiType: 'Lightning', NavType: 'Console' };
  // ok@x.org holds App_Set (LightningSales), noapp@x.org Other_Set, which grants Service only.
  const out = await preflight(salesOrg([...SALES, service], { Name: 'Service', NamespacePrefix: 'standard' }, ['0PS000000000002']), { users: ['ok@x.org', 'noapp@x.org'], app: 'LightningSales' });
  assert.equal(items(out, 'ok@x.org').app.warning, undefined, 'sf_start as ok@x.org finds no Service in its list');
  assert.match(items(out, 'noapp@x.org').app.warning, /LightningSales is also the label of app Service; .* Pass Service to open that one/);
});

test('an unread policy still reports an inactive or frozen user as missing', { timeout: 30_000 }, async () => {
  const { SfUiError } = require('../src/errors');
  const o = org();
  o.policy = async () => { throw new SfUiError('API_ERROR', 'readMetadata SecuritySettings answered 500'); };
  const out = await preflight(o, { users: ['gone@x.org', 'frozen@x.org'], app: 'My_App' });
  assert.equal(items(out, 'gone@x.org').loginAs.status, 'missing');
  assert.equal(items(out, 'frozen@x.org').loginAs.status, 'missing');
  assert.deepEqual(items(out, 'gone@x.org').loginAs.setup, ['activate the user']);
  assert.deepEqual(items(out, 'frozen@x.org').loginAs.setup, ['unfreeze the user (Setup > Users)']);
});

test('a username matches its user in any case', { timeout: 30_000 }, async () => {
  const out = await preflight(org(), { users: ['OK@X.org'], app: 'My_App' });
  assert.equal(items(out, 'OK@X.org').app.status, 'ok');
});

const REC = 'a04000000000001AAA';
const COMP = { object: 'Probe__c', flexiPage: 'Probe_Page', component: 'c:card' };
const fail = (error) => ({ status: 'fail', error, detail: 'from the org' });

test('an object the persona reads is ok, one it cannot is missing with the check\'s own error as the fix', { timeout: 30_000 }, async () => {
  const o = org({ results: { 'read Typed__c': fail('the persona cannot read Typed__c; granted by: Typed_One (org)') } });
  const out = await preflight(o, { users: ['ok@x.org'], app: 'My_App', objects: ['Probe__c', 'Typed__c'] });
  const objs = out.users[0].items.filter((i) => i.item === 'object');
  assert.deepEqual(objs.map((i) => [i.object, i.status]), [['Probe__c', 'ok'], ['Typed__c', 'missing']]);
  assert.deepEqual(out.setup, ['ok@x.org: read Typed__c: the persona cannot read Typed__c; granted by: Typed_One (org)']);
  const [run] = o.ran;
  assert.equal(run.kind, 'grants');
  assert.deepEqual(run.checks[0].persona, { profile: 'Standard Platform User', permissionSets: ['App_Set'] });
  assert.deepEqual(run.checks[0].expect, { read: true });
});

test('a record the user reads is ok, one it cannot is missing, and its object comes from the id prefix', { timeout: 30_000 }, async () => {
  const OTHER_REC = 'a04000000000002AAA';
  const o = org({ results: { [`read ${OTHER_REC}`]: fail('read is false, the requirement says true') } });
  const out = await preflight(o, { users: ['ok@x.org'], app: 'My_App', records: [REC, OTHER_REC] });
  const recs = out.users[0].items.filter((i) => i.item === 'record');
  assert.deepEqual(recs.map((i) => [i.record, i.object, i.status]), [[REC, 'Probe__c', 'ok'], [OTHER_REC, 'Probe__c', 'missing']]);
  assert.match(out.setup[0], /read record a04000000000002AAA: read is false/);
  assert.deepEqual(o.ran[0].checks[0].match, { Id: REC });
  assert.equal(o.ran[0].self, USERS[0].Id, 'read for the named user');
});

test('a record id whose prefix no object has is missing, and nothing is asked of verify for it', { timeout: 30_000 }, async () => {
  const o = org();
  const out = await preflight(o, { users: ['ok@x.org'], app: 'My_App', records: ['zzz000000000001'] });
  const [rec] = out.users[0].items.filter((i) => i.item === 'record');
  assert.equal(rec.status, 'missing');
  assert.match(out.setup[0], /id prefix zzz/);
  assert.equal(o.ran.length, 0);
});

test('an inactive user\'s records are unknown and not read, as another user of the persona would answer', { timeout: 30_000 }, async () => {
  const o = org();
  const out = await preflight(o, { users: ['gone@x.org'], app: 'My_App', records: [REC] });
  const [rec] = out.users[0].items.filter((i) => i.item === 'record');
  assert.equal(rec.status, 'unknown');
  assert.match(rec.detail, /inactive/);
  assert.equal(o.ran.length, 0);
  const active = org();
  await preflight(active, { users: ['ok@x.org'], app: 'My_App', records: [REC] });
  assert.equal(active.ran.length, 1, 'control: an active user\'s record is read');
});

test('a component shown is ok, hidden is missing, not placed is missing, and another ERROR or a hand-off is unknown', { timeout: 30_000 }, async () => {
  const cases = [
    [{}, 'ok'],
    [fail('c:card is hidden, the requirement says shown'), 'missing'],
    [{ status: 'error', error: `c:card ${verify.NOT_PLACED} Probe_Page` }, 'missing'],
    [{ status: 'error', error: 'name a recordType: Probe__c has record types' }, 'unknown'],
    [{ status: 'handoff', error: 'UNKNOWN: the rule reads an input the case does not give' }, 'unknown'],
  ];
  for (const [r, want] of cases) {
    const o = org({ results: { 'c:card shown': r } });
    const out = await preflight(o, { users: ['ok@x.org'], app: 'My_App', components: [{ ...COMP, record: { Level__c: 'High' } }] });
    const [it] = out.users[0].items.filter((i) => i.item === 'component');
    assert.equal(it.status, want, JSON.stringify(r));
    assert.equal(out.setup.length, want === 'missing' ? 1 : 0, JSON.stringify(r));
  }
  const o = org();
  await preflight(o, { users: ['ok@x.org'], app: 'My_App', components: [{ ...COMP, record: { Level__c: 'High' } }] });
  const [c] = o.ran[0].checks;
  assert.deepEqual([c.kind, c.app, c.flexiPage, c.component], ['componentVisible', 'My_App', 'Probe_Page', 'c:card']);
  assert.deepEqual(c.cases, [{ name: 'shown', record: { Level__c: 'High' }, expect: { visible: true } }]);
});

test('a component the check shows is missing when the user cannot open the app', { timeout: 30_000 }, async () => {
  const out = await preflight(org(), { users: ['noapp@x.org'], app: 'My_App', components: [COMP] });
  const [it] = out.users[0].items.filter((i) => i.item === 'component');
  assert.equal(it.status, 'missing');
  assert.ok(out.setup.includes('noapp@x.org: c:card on Probe_Page: it is in app My_App, which the user cannot open'), out.setup.join('\n'));
  const control = await preflight(org(), { users: ['ok@x.org'], app: 'My_App', components: [COMP] });
  assert.equal(control.users[0].items.find((i) => i.item === 'component').status, 'ok', 'control: the same pass with the app');
});

test('an app not in the org, or Classic, gives its own setup line, no join line, and no ok component', { timeout: 30_000 }, async () => {
  for (const [o, why] of [[org({ app: null }), 'there is no app My_App in the org: deploy it'], [org({ app: { UiType: 'Aloha', NavType: 'Standard' } }), 'My_App is a Aloha app: sf-tester opens Lightning apps only']]) {
    const out = await preflight(o, { users: ['ok@x.org'], app: 'My_App', components: [COMP] });
    assert.deepEqual(out.setup, [`ok@x.org: ${why}`]);
    const { status, detail, evidence } = items(out, 'ok@x.org').component;
    assert.deepEqual([status, detail, evidence], ['unknown', why, undefined], 'the check passed, the app cannot be opened');
  }
  const failed = await preflight(org({ app: null, results: { 'c:card shown': { status: 'error', error: 'no app My_App on the branch or in the org' } } }), { users: ['ok@x.org'], app: 'My_App', components: [COMP] });
  assert.equal(items(failed, 'ok@x.org').component.detail, 'there is no app My_App in the org: deploy it (no app My_App on the branch or in the org)', 'the check\'s own reason stays');
});

test('the runner asks verify for a component without a hidden case', { timeout: 30_000 }, async () => {
  const seen = [];
  const keep = verify.RUNNERS.componentVisible;
  verify.RUNNERS.componentVisible = async (checks, ctx) => { seen.push(ctx.arms); return []; };
  try { await runnerOf({ orgNamespace: null }, undefined, { call: async () => ({ records: [] }) })('componentVisible', [], '005A'); } finally { verify.RUNNERS.componentVisible = keep; }
  assert.deepEqual(seen, [false]);
});

test('recordAccess through verify\'s runner reads the named user, not the first user of the persona', { timeout: 30_000 }, async () => {
  const PEERS = [USERS[4], USERS[0]]; // ORDER BY Username: o'neil, then ok
  const asked = [];
  let asleep = []; // the user's session-based sets
  let reads = true;
  const api = { call: async (s, url) => {
    const q = decodeURIComponent(url.replace(/^\/query\?q=/, ''));
    asked.push(q);
    // recordAccess reads the object's describe first, for its namespaced names.
    if (q === '/sobjects/Probe__c/describe') return { name: 'Probe__c', fields: [{ name: 'Id' }] };
    if (/^SELECT Id FROM Probe__c WHERE Id = /.test(q)) return { records: [{ Id: REC }] };
    if (/FROM User WHERE IsActive = true AND Profile\.Name/.test(q)) return { records: PEERS.map(({ Id }) => ({ Id })) };
    if (/FROM PermissionSetAssignment/.test(q)) return { records: [...PEERS.map((u) => ({ AssigneeId: u.Id, ...set('0PS000000000001AAA', 'App_Set') })), ...asleep] };
    if (/SELECT Username FROM User WHERE Id/.test(q)) return { records: [{ Username: PEERS.find((u) => q.includes(u.Id)).Username }] };
    if (/FROM UserRecordAccess/.test(q)) return { records: [{ RecordId: REC, HasReadAccess: reads }] };
    // A read yes reads the active restriction rules (Tooling): none here.
    if (/FROM RestrictionRule/.test(q)) return { records: [] };
    throw new Error(`unexpected ${q}`);
  } };
  const o = org();
  o.check = runnerOf({ orgNamespace: null }, undefined, api);
  const out = await preflight(o, { users: ['ok@x.org'], app: 'My_App', records: [REC] });
  assert.equal(out.users[0].items.find((i) => i.item === 'record').status, 'ok', JSON.stringify(out));
  assert.ok(asked.find((q) => /FROM UserRecordAccess/.test(q)).includes(`UserId = '${USERS[0].Id}'`), asked.join('\n'));
  // A no is missing access, and unknown when a session-based set the user holds could open the record, though no persona names it.
  const record = async () => (await preflight(o, { users: ['ok@x.org'], app: 'My_App', records: [REC] })).users[0].items.find((i) => i.item === 'record');
  reads = false;
  assert.equal((await record()).status, 'missing', 'control: no session-based set');
  const night = set('0PS000000000002AAA', 'Night_Set');
  asleep = [{ AssigneeId: USERS[0].Id, ...night, PermissionSet: { ...night.PermissionSet, Type: 'Session', HasActivationRequired: true } }];
  const open = await record();
  assert.equal(open.status, 'unknown', JSON.stringify(open));
  assert.match(open.detail, /does not count the session-based Night_Set/);
  [reads, asleep] = [true, []];
  // The named user past the page userFor reads: unknown, never another user's answer.
  PEERS.pop();
  const past = await preflight(o, { users: ['ok@x.org'], app: 'My_App', records: [REC] });
  const rec = past.users[0].items.find((i) => i.item === 'record');
  assert.equal(rec.status, 'unknown', JSON.stringify(past));
  assert.match(rec.detail, /another user's access would answer/);
});

test('the arguments refuse an object or a record id that is not a plain name or an id', () => {
  const args = z.object(ARGS).strict();
  const ok = { org: 'o', users: ['u'], app: 'A', objects: ['ns__Obj__c'], records: [REC, 'a04000000000001'], components: [COMP, { object: 'Probe__c', flexiPage: 'P', field: 'Name' }] };
  assert.equal(args.safeParse(ok).success, true, 'control');
  for (const bad of [{ objects: ['Account/describe'] }, { objects: ["X' OR Id != null"] }, { records: ['a04/x'] }, { records: ['a0400000000001'] },
    { components: [{ ...COMP, object: 'X/y' }] }, { components: [{ ...COMP, field: 'Name' }] }, { components: [{ object: 'O', flexiPage: 'P' }] }, { components: [{ object: 'O', flexiPage: 'P', field: 'F', action: 'a' }] }]) {
    assert.equal(args.safeParse({ ...ok, ...bad }).success, false, JSON.stringify(bad));
  }
});

test('the tool\'s SOQL reads every page and passes the call\'s signal', { timeout: 30_000 }, async (t) => {
  const { queryOf } = require('../src/preflight');
  const api = require('../src/api');
  const seen = [];
  t.mock.method(api, 'call', async (s, url, opts) => {
    seen.push({ url, signal: opts.signal });
    return url.startsWith('/query?') ? { records: [{ Id: 1 }], done: false, nextRecordsUrl: '/services/data/v60.0/query/01g-2000' } : { records: [{ Id: 2 }], done: true };
  });
  const signal = new AbortController().signal;
  assert.deepEqual(await queryOf({}, signal)('SELECT Id FROM SetupEntityAccess'), [{ Id: 1 }, { Id: 2 }], 'the second page too');
  assert.deepEqual(seen.map((x) => [x.url, x.signal === signal]), [['/query?q=SELECT%20Id%20FROM%20SetupEntityAccess', true], ['/query/01g-2000', true]]);
});

test('a stop during the retry wait ends the read without trying again', { timeout: 30_000 }, async (t) => {
  const { queryOf } = require('../src/preflight');
  const api = require('../src/api');
  const { SfUiError } = require('../src/errors');
  const stop = new AbortController();
  let calls = 0;
  t.mock.method(api, 'call', async () => {
    calls += 1;
    if (calls > 1) return { records: [{ Id: 1 }], done: true };
    setTimeout(() => stop.abort(), 50);
    throw new SfUiError('API_ERROR', 'answered 503', { status: 503 });
  });
  const began = Date.now();
  await assert.rejects(queryOf({}, stop.signal)('SELECT Id FROM User'), { name: 'AbortError' });
  assert.deepEqual([calls, Date.now() - began < 900], [1, true], 'one call, and no full retry wait');
});

// 11b W4: a persona alias reads AppMenuItem filtered by its own app access, so "deploy it" was a wrong setup step.
test('the tool given an alias whose user lacks View All Data fails NOT_ADMIN_ALIAS naming the user, not a missing app', { timeout: 30_000 }, async (t) => {
  const { run } = require('../src/preflight');
  const api = require('../src/api');
  const session = require('../src/session');
  t.mock.method(session, 'fromAlias', async () => ({ instanceUrl: 'https://x', accessToken: 't', username: 'p@o' }));
  t.mock.method(session, 'latestVersion', async () => '68.0');
  t.mock.method(session, 'loginAsEnabled', async () => ({ loginAs: true }));
  let viewAllData;
  // As the persona sees the org: its own user, and no app in AppDefinition or AppMenuItem.
  t.mock.method(api, 'call', async (s, url) => {
    const q = decodeURIComponent(url);
    if (q.includes('FROM UserPermissionAccess')) return { records: [{ PermissionsViewAllData: viewAllData }], done: true };
    if (q.includes('FROM Organization')) return { records: [{ IsSandbox: true, NamespacePrefix: null }], done: true };
    if (q.includes('FROM User WHERE')) return { records: [{ ...USERS[0], Username: 'p@o' }], done: true };
    return { records: [], done: true };
  });
  const args = { org: 'persona', users: ['p@o'], app: 'standard__LightningSales' };
  viewAllData = false;
  await assert.rejects(run(args), (e) => e.code === 'NOT_ADMIN_ALIAS' && /persona connects as p@o, who lacks View All Data/.test(e.message) && e.evidence.user === 'p@o');
  // Control: an admin's alias given the same answers runs the preflight.
  viewAllData = true;
  const out = await run(args);
  assert.match(out.setup.join('\n'), /standard__LightningSales/);
});

test('an object item reads the real user\'s UserEntityAccess row, not the persona\'s grants', { timeout: 30_000 }, async () => {
  const asked = [];
  const fake = { call: async (s, p) => {
    const q = decodeURIComponent(p.split('q=')[1] || '');
    asked.push(q || p);
    if (p.startsWith('/sobjects/')) return { name: 'Typed__c', queryable: true };
    if (/FROM EntityDefinition/.test(q)) return { records: [{ DurableId: '01I0' }] };
    if (/FROM UserEntityAccess/.test(q)) return { records: [{ IsReadable: true }] };
    return { records: [] };
  } };
  const check = require('../src/preflight').runnerOf({ orgNamespace: null }, undefined, fake);
  const [r] = await check('grants', [{ id: 'o0', kind: 'grants', persona: { profile: 'P', permissionSets: [] }, object: 'Typed__c', expect: { read: true } }], '005U');
  assert.equal(r.status, 'pass');
  assert.ok(asked.some((q) => /FROM UserEntityAccess WHERE UserId = '005U'/.test(q)), asked.join('\n'));
  assert.ok(!asked.some((q) => /FROM ObjectPermissions|FROM PermissionSet WHERE Profile/.test(q)), 'no merge of the persona\'s grants');
});
