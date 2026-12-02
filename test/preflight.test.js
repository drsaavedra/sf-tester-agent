'use strict';

// sf_preflight: Login As and the app for each named user, from stubbed reads. No org.
const test = require('node:test');
const assert = require('node:assert/strict');
const { preflight } = require('../src/preflight');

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
function org({ app = { UiType: 'Lightning', NavType: 'Standard' }, consoleSets = [], grants = ['0PS000000000001'], others = [] } = {}) {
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
    if (/FROM SetupEntityAccess/.test(q)) return [...grants.filter((p) => q.includes(p)).map((p) => ({ ParentId: `${p}AAA`, SetupEntityId: APP18 })), ...others.filter((p) => q.includes(p)).map((p) => ({ ParentId: `${p}AAA`, SetupEntityId: OTHER }))];
    throw new Error(`unexpected query ${q}`);
  };
  return { query, asked, policy: async () => ({ loginAs: true }) };
}
const items = (out, user) => Object.fromEntries(out.users.find((u) => u.user === user).items.map((i) => [i.item, i]));

test('an active user who holds the app is ok on Login As and on the app, and the app answer is predicted', async () => {
  const out = await preflight(org(), { users: ['ok@x.org'], app: 'My_App' });
  const it = items(out, 'ok@x.org');
  assert.equal(it.loginAs.status, 'ok');
  assert.equal(it.app.status, 'ok');
  assert.equal(it.app.predicted, true);
  assert.deepEqual(out.users[0].persona, { profile: 'Standard Platform User', permissionSets: ['App_Set'] });
  assert.deepEqual(out.setup, []);
});

test('a frozen user and a user with no app row each give a missing setup line', async () => {
  const out = await preflight(org(), { users: ['frozen@x.org', 'noapp@x.org'], app: 'My_App' });
  assert.equal(items(out, 'frozen@x.org').loginAs.status, 'missing');
  assert.equal(items(out, 'frozen@x.org').app.status, 'ok');
  assert.equal(items(out, 'noapp@x.org').app.status, 'missing');
  assert.equal(items(out, 'noapp@x.org').loginAs.status, 'ok');
  assert.equal(out.setup.length, 2);
  assert.match(out.setup.find((l) => l.startsWith('frozen@x.org')), /unfreeze/);
  assert.match(out.setup.find((l) => l.startsWith('noapp@x.org')), /My_App/);
});

test('the org setting off is a missing setup line, and the user\'s own grant is unknown', async () => {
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

test('the alias\'s own user needs no Login As, whatever the setting', async () => {
  const o = org();
  o.policy = async () => ({ loginAs: false });
  o.owner = 'OK@x.org';
  assert.equal(items(await preflight(o, { users: ['ok@x.org'], app: 'My_App' }), 'ok@x.org').loginAs.status, 'ok');
});

test('an inactive user is found and is missing, not an unknown username', async () => {
  const out = await preflight(org(), { users: ['gone@x.org'], app: 'My_App' });
  assert.equal(items(out, 'gone@x.org').loginAs.status, 'missing');
  assert.match(out.setup[0], /^gone@x\.org: activate the user/);
});

test('a username with no user is a missing line, so a typo never reads as ready', async () => {
  const out = await preflight(org(), { users: ['typo@x.org', 'ok@x.org'], app: 'My_App' });
  assert.equal(items(out, 'typo@x.org').user.status, 'missing');
  assert.equal(out.users[0].persona, null);
  assert.deepEqual(out.setup.map((l) => l.split(':')[0]), ['typo@x.org']);
});

test('a username with a quote is escaped in the query, and its user is found', async () => {
  const o = org();
  const out = await preflight(o, { users: ["o'neil@x.org"], app: 'My_App' });
  assert.equal(items(out, "o'neil@x.org").app.status, 'ok');
  const q = o.asked.find((x) => /FROM User WHERE/.test(x));
  assert.ok(q.includes("'o\\'neil@x.org'"), q);
});

test('an app that is not a Lightning app, or not in the org, is missing for every user', async () => {
  for (const [app, why] of [[{ UiType: 'Aloha', NavType: 'Standard' }, /Aloha app/], [null, /no app My_App in the org/]]) {
    const out = await preflight(org({ app }), { users: ['ok@x.org'], app: 'My_App' });
    assert.equal(items(out, 'ok@x.org').app.status, 'missing', JSON.stringify(app));
    assert.match(out.setup.join('\n'), why);
  }
});

test('a console app also needs the Lightning Console User permission on one of the user\'s sets', async () => {
  const consoleApp = { UiType: 'Lightning', NavType: 'Console' };
  const without = await preflight(org({ app: consoleApp }), { users: ['ok@x.org'], app: 'My_App' });
  assert.equal(items(without, 'ok@x.org').app.status, 'missing');
  assert.match(without.setup[0], /Lightning Console User/);
  const withIt = await preflight(org({ app: consoleApp, consoleSets: ['0PS00000000000PAAA'] }), { users: ['ok@x.org'], app: 'My_App' });
  assert.equal(items(withIt, 'ok@x.org').app.status, 'ok', 'control: the profile\'s own set grants it');
});

test('the profile\'s own set grants an app too', async () => {
  const out = await preflight(org({ grants: ['0PS00000000000P'] }), { users: ['noapp@x.org'], app: 'My_App' });
  assert.equal(items(out, 'noapp@x.org').app.status, 'ok');
});

test('a standard app is found through its grants, as the org names it by ApplicationId only', async () => {
  const out = await preflight(org({ app: { UiType: 'Lightning', NavType: 'Standard', NamespacePrefix: 'standard' } }), { users: ['ok@x.org'], app: 'My_App' });
  assert.equal(items(out, 'ok@x.org').app.status, 'ok');
});

test('a set that grants another app does not grant this one', async () => {
  const out = await preflight(org({ grants: [], others: ['0PS000000000002'] }), { users: ['noapp@x.org'], app: 'My_App' });
  assert.equal(items(out, 'noapp@x.org').app.status, 'missing');
  const control = await preflight(org({ grants: ['0PS000000000002'] }), { users: ['noapp@x.org'], app: 'My_App' });
  assert.equal(items(control, 'noapp@x.org').app.status, 'ok', 'control: the same set granting this app');
});

test('a policy the alias cannot read makes Login As unknown, and a bug in the read still throws', async () => {
  const { SfUiError } = require('../src/errors');
  const o = org();
  o.policy = async () => { throw new SfUiError('API_ERROR', 'readMetadata SecuritySettings answered 500'); };
  const { loginAs } = items(await preflight(o, { users: ['ok@x.org'], app: 'My_App' }), 'ok@x.org');
  assert.equal(loginAs.status, 'unknown');
  assert.match(loginAs.detail, /answered 500/);
  o.policy = async () => { throw new TypeError('x is not a function'); };
  await assert.rejects(preflight(o, { users: ['ok@x.org'], app: 'My_App' }), TypeError);
});

test('a username matches its user in any case', async () => {
  const out = await preflight(org(), { users: ['OK@X.org'], app: 'My_App' });
  assert.equal(items(out, 'OK@X.org').app.status, 'ok');
});
