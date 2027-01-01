'use strict';

// objectContext: the Salesforce facts a QA new to the platform cannot see on the page. No org: canned API answers
// prove how access merges across a user's profile and permission sets; on the fixture org, a read-only persona
// against the admin, and the fixture's own validation rule.

const test = require('node:test');
const assert = require('node:assert/strict');
const { api, discover, session } = require('..');
const { auth, env, skip, startSession } = require('./helpers');

test('objectContext merges access across permission sets, lets a required field follow the object, and lists what runs on save', { timeout: 30_000 }, async (t) => {
  const [real, realAlias] = [api.call, session.aliasUsername];
  t.after(() => { api.call = real; session.aliasUsername = realAlias; });
  session.aliasUsername = async (a) => a; // no sf CLI here: a username is its own alias
  const answers = [
    [/FROM User WHERE Username = 'qa@x'/, { records: [{ Id: '005QA' }] }],
    [/FROM User WHERE Username = 'nobody@x'/, { records: [] }],
    [/FROM FieldPermissions .*AssigneeId = '005QA'/, { records: [
      { Field: 'SfUiProbe__c.Count__c', PermissionsRead: true, PermissionsEdit: false },
      { Field: 'SfUiProbe__c.Count__c', PermissionsRead: true, PermissionsEdit: true },
    ] }],
    [/FROM ObjectPermissions .*AssigneeId = '005QA'/, { records: [
      { PermissionsCreate: false, PermissionsRead: true, PermissionsEdit: false, PermissionsDelete: false },
      { PermissionsCreate: false, PermissionsRead: true, PermissionsEdit: true, PermissionsDelete: false },
    ] }],
    [/FROM PermissionSet WHERE .*AssigneeId = '005QA'/, { records: [] }],
    [/FROM FieldPermissions .*GROUP BY Field$/, { records: [{ Field: 'SfUiProbe__c.Kind__c' }] }],
    [/FROM EntityParticle .*IsPermissionable = true/, { records: [{ QualifiedApiName: 'Count__c' }, { QualifiedApiName: 'Kind__c' }] }],
    [/^\/ui-api\/object-info\/SfUiProbe__c$/, { label: 'SF UI Probe', fields: { Count__c: { label: 'Count', required: false }, Tags__c: { label: 'Tags', required: true }, Kind__c: { label: 'Kind', required: false } } }],
    [/FROM ValidationRule/, { records: [{ ValidationName: 'SfUi_Count_Not_Negative', ErrorDisplayField: 'Count__c', ErrorMessage: 'Count cannot be negative' }] }],
    [/FROM ApexTrigger WHERE TableEnumOrId = 'SfUiProbe__c'$/, { records: [{ Name: 'ProbeTrigger', Status: 'Active' }] }],
    [/FROM FlowDefinitionView WHERE IsActive = true AND TriggerObjectOrEvent.QualifiedApiName = 'SfUiProbe__c'$/, { records: [{ ApiName: 'Probe_Before', Label: 'Probe Before', TriggerType: 'RecordBeforeSave', RecordTriggerType: 'CreateAndUpdate' }] }],
  ];
  api.call = async (s, p) => {
    const path = decodeURIComponent(p).replace(/\+/g, ' ');
    const hit = answers.find(([re]) => re.test(path));
    if (!hit) throw new Error(`unexpected call ${path}`);
    return hit[1];
  };

  const ctx = await discover.objectContext({}, 'SfUiProbe__c', { users: ['qa@x'], fields: ['Count__c', 'Tags__c', 'Kind__c'] });
  assert.equal(ctx.label, 'SF UI Probe');
  assert.deepEqual(ctx.access['qa@x'].object, { create: false, read: true, edit: true, delete: false }, 'any grant wins');
  assert.deepEqual(ctx.access['qa@x'].fields, {
    Count__c: { read: true, edit: true },
    Tags__c: { read: true, edit: true, required: true },
    Kind__c: { read: false, edit: false },
  });
  assert.deepEqual(ctx.onSave, {
    validationRules: [{ name: 'SfUi_Count_Not_Negative', field: 'Count__c', message: 'Count cannot be negative' }],
    triggers: [{ name: 'ProbeTrigger', status: 'Active' }],
    flows: [{ name: 'Probe_Before', label: 'Probe Before', when: 'RecordBeforeSave', on: 'CreateAndUpdate' }],
  });
  await assert.rejects(discover.objectContext({}, 'SfUiProbe__c', { users: ['nobody@x'] }), { code: 'USER_NOT_FOUND' });
  // A field the object does not have is refused by name, not given the object's access.
  await assert.rejects(discover.objectContext({}, 'SfUiProbe__c', { users: ['qa@x'], fields: ['Count__c', 'Typo_Not_A_Field__c'] }),
    (e) => e.code === 'NOT_FOUND' && e.evidence.fields.join() === 'Typo_Not_A_Field__c' && /Typo_Not_A_Field__c/.test(e.message));
});

// No org: a grant on the second page of rows counts, as the org pages field permissions at 2,000 rows.
test('objectContext reads every page of a query', { timeout: 30_000 }, async (t) => {
  const real = api.call;
  t.after(() => { api.call = real; });
  const paths = [];
  api.call = async (s, p) => {
    const path = decodeURIComponent(p);
    paths.push(path);
    if (path === '/query/01gNEXT-2000') return { done: true, records: [{ Field: 'Account.Phone', PermissionsRead: true, PermissionsEdit: true }] };
    if (/FROM FieldPermissions/.test(path)) return { done: false, nextRecordsUrl: '/services/data/v62.0/query/01gNEXT-2000', records: [{ Field: 'Account.Fax', PermissionsRead: true, PermissionsEdit: false }] };
    if (/FROM EntityParticle/.test(path)) return { records: [{ QualifiedApiName: 'Phone' }, { QualifiedApiName: 'Fax' }] };
    if (path.startsWith('/ui-api/object-info/')) return { label: 'Account', fields: { Phone: {}, Fax: {} } };
    return { records: [] };
  };
  const ctx = await discover.objectContext({}, 'Account', { users: ['005000000000001AAA'], fields: ['Phone', 'Fax'] });
  assert.deepEqual(ctx.access['005000000000001AAA'].fields, { Phone: { read: true, edit: true }, Fax: { read: true, edit: false } });
  assert.ok(paths.includes('/query/01gNEXT-2000'), 'the next page is read under the API root');
});

// No org: a field the admin has no permission on is missing from its object-info and from the data API's EntityParticle
// (measured, sfui-pool-2 SfUiTierB__c); Tooling lists it, so a persona's field list and a named field still reach it.
test('objectContext lists a field the admin cannot read, from Tooling', { timeout: 30_000 }, async (t) => {
  const real = api.call;
  t.after(() => { api.call = real; });
  api.call = async (s, p) => {
    const path = decodeURIComponent(p);
    if (/FROM EntityParticle/.test(path)) return { records: path.startsWith('/tooling/') ? [{ QualifiedApiName: 'Ctl__c' }, { QualifiedApiName: 'Seen__c' }] : [{ QualifiedApiName: 'Seen__c' }] };
    if (/FROM FieldPermissions/.test(path)) return { records: [{ Field: 'T__c.Ctl__c', PermissionsRead: true, PermissionsEdit: true }] };
    if (/FROM ObjectPermissions/.test(path)) return { records: [{ PermissionsCreate: true, PermissionsRead: true, PermissionsEdit: true, PermissionsDelete: false }] };
    if (path.startsWith('/ui-api/object-info/')) return { label: 'T', fields: { Name: {}, Seen__c: {} } };
    return { records: [] };
  };
  const ctx = await discover.objectContext({}, 'T__c', { users: ['005000000000001AAA'] });
  assert.deepEqual(ctx.access['005000000000001AAA'].fields, {
    Name: { read: true, edit: true },
    Seen__c: { read: false, edit: false }, // permissionable: its own grants, none, not the object's
    Ctl__c: { read: true, edit: true },
  });
  const named = await discover.objectContext({}, 'T__c', { users: ['005000000000001AAA'], fields: ['Ctl__c'] });
  assert.deepEqual(named.access['005000000000001AAA'].fields, { Ctl__c: { read: true, edit: true } });
  await discover.objectContext({}, 'T__c', { fields: ['Ctl__c'] }); // no user named: still no NOT_FOUND
});

// No org: a persona alias's token may be refused Tooling EntityParticle (400 INVALID_TYPE, as 11b W2 measured for
// ValidationRule): the field list is "not read" and falls back to the data API's set, so grants still classify.
test('objectContext from a persona alias reports a Tooling field list it cannot read, and keeps the data API set', { timeout: 30_000 }, async (t) => {
  const { SfUiError } = require('../src/errors');
  const real = api.call;
  t.after(() => { api.call = real; });
  api.call = async (s, p) => {
    const path = decodeURIComponent(p);
    if (path.startsWith('/tooling/')) throw new SfUiError('API_ERROR', "400 INVALID_TYPE sObject type 'EntityParticle' is not supported", { status: 400, errorCode: 'INVALID_TYPE' });
    if (/FROM EntityParticle/.test(path)) return { records: [{ QualifiedApiName: 'Industry' }] };
    if (/FROM ObjectPermissions/.test(path)) return { records: [{ PermissionsCreate: true, PermissionsRead: true, PermissionsEdit: true, PermissionsDelete: false }] };
    if (path.startsWith('/ui-api/object-info/')) return { label: 'Account', fields: { Name: { updateable: true }, Industry: { updateable: true } } };
    return { records: [] };
  };
  const persona = { viewAllData: false, username: 'p@x' };
  const ctx = await discover.objectContext(persona, 'Account', { fields: ['Name', 'Industry'] });
  assert.match(ctx.readAs, /^p@x's own access/);
  assert.match(ctx.fieldList, /^not read: .*400 INVALID_TYPE.*object-info's/);
  const named = await discover.objectContext(persona, 'Account', { users: ['005000000000001AAA'] });
  assert.deepEqual(named.access['005000000000001AAA'].fields, { Name: { read: true, edit: true }, Industry: { read: false, edit: false } }, 'Industry keeps its own grants, none');
  await assert.rejects(discover.objectContext(persona, 'Account', { fields: ['Ctl__c'] }), (e) => e.code === 'NOT_FOUND' && /all fields not read/.test(e.message));
  // Control: an admin's session still fails on the read.
  await assert.rejects(discover.objectContext({ viewAllData: true }, 'Account', { fields: ['Name'] }), { code: 'API_ERROR' });
});

// A stub org for one object: its fields, its permissionable fields, the user's rows, and whether any set in the org has an object row.
function stubAccess(t, { fields, own = [], fieldRows = [], objectRows = [], anyRow = true, systemRows = [], orgFields = own }) {
  const real = api.call;
  t.after(() => { api.call = real; });
  const asked = [];
  api.call = async (s, p) => {
    const path = decodeURIComponent(p);
    asked.push(path);
    if (path.startsWith('/ui-api/object-info/')) return { label: 'L', fields };
    if (/FROM EntityParticle/.test(path)) return { records: own.map((n) => ({ QualifiedApiName: n })) };
    // orgFields: the fields some set of the org has a row for; a GROUP BY names them under another object, as the org does (measured).
    if (/FROM FieldPermissions .*GROUP BY Field$/.test(path)) return { records: orgFields.map((n) => ({ Field: `Other.${n}` })) };
    if (/FROM FieldPermissions/.test(path)) return { records: fieldRows };
    if (/FROM PermissionSet WHERE .*AssigneeId/.test(path)) return { records: systemRows };
    if (/FROM ObjectPermissions .*AssigneeId/.test(path)) return { records: objectRows };
    if (/FROM ObjectPermissions WHERE SobjectType = '\w+' LIMIT 1$/.test(path)) return { records: anyRow ? [{ Id: '110x' }] : [] };
    return { records: [] };
  };
  return asked;
}
const U = '005000000000001AAA';
const ALL = { PermissionsCreate: true, PermissionsRead: true, PermissionsEdit: true, PermissionsDelete: true };

// No org: no permission set can hold an object row for Task or Event, so a user with none is not a user with no access.
test('objectContext does not decide the access to an object that no permission set has a row for', { timeout: 30_000 }, async (t) => {
  const opts = { fields: { Subject: { updateable: true }, CreatedDate: { updateable: false }, Mine__c: { updateable: true } }, own: ['Mine__c'],
    fieldRows: [{ Field: 'Task.Mine__c', PermissionsRead: true, PermissionsEdit: false }] };
  const asked = stubAccess(t, { ...opts, anyRow: false });
  const { object, fields } = (await discover.objectContext({}, 'Task', { users: [U, '005000000000002AAA'] })).access[U];
  assert.equal(asked.filter((p) => p.endsWith('LIMIT 1')).length, 1, 'one query for all users');
  assert.equal(object, 'not decided: no permission set in the org has a row for Task');
  assert.deepEqual(fields.Subject, { read: 'not decided', edit: 'not decided' }, 'it follows the object');
  assert.deepEqual(fields.CreatedDate, { read: 'not decided', edit: false }, 'nobody edits a field that is not updateable');
  assert.deepEqual(fields.Mine__c, { read: true, edit: false }, 'its own row decides');
  // Control: another user's set has a row for the object, so this user's missing row is no access.
  stubAccess(t, { ...opts, anyRow: true });
  const no = (await discover.objectContext({}, 'Task', { users: [U] })).access[U];
  assert.deepEqual(no.object, { create: false, read: false, edit: false, delete: false });
  assert.deepEqual(no.fields.Subject, { read: false, edit: false });
});

// No org: a user whose sets or profile hold View All Data or Modify All Data needs no object row.
test('objectContext counts View All Data as read, and Modify All Data as create, edit and delete too', { timeout: 30_000 }, async (t) => {
  const set = (view, modify, more = {}) => ({ Name: 'S', NamespacePrefix: null, PermissionSetGroup: null, HasActivationRequired: false, PermissionsViewAllData: view, PermissionsModifyAllData: modify, ...more });
  const read = async (systemRows, more = {}) => {
    stubAccess(t, { fields: { Name: { updateable: true }, Mine__c: { updateable: true } }, own: ['Mine__c'], systemRows, ...more });
    return (await discover.objectContext({}, 'Account', { users: [U] })).access[U];
  };
  const NONE = { create: false, read: false, edit: false, delete: false };
  assert.deepEqual((await read([])).object, NONE, 'control: neither');
  const view = await read([set(true, false)]);
  assert.deepEqual(view.object, { ...NONE, read: true });
  assert.deepEqual(view.fields, { Name: { read: true, edit: false }, Mine__c: { read: false, edit: false } }, 'a field permission still takes its own row');
  assert.deepEqual((await read([set(true, true)])).object, { create: true, read: true, edit: true, delete: true });
  const asleep = await read([set(true, true, { HasActivationRequired: true })]);
  assert.deepEqual([asleep.object, asleep.notCounted.split(':')[0]], [NONE, 'S'], 'a set a session must activate is named, not counted');
  // An object no set has a row for (Task): the permission decides what it gives, and the rest stays open.
  assert.deepEqual((await read([set(true, false)], { anyRow: false })).object, { create: 'not decided', read: true, edit: 'not decided', delete: 'not decided' });
});

// No org: users read Event.Location though no set has a row for it, so its false alone is no answer.
test('objectContext names the fields that no permission set in the org has a row for', { timeout: 30_000 }, async (t) => {
  const fields = { Subject: { updateable: true }, Location: { updateable: true }, Rated__c: { updateable: true }, City: { updateable: true, compoundFieldName: 'Address' }, Town: { updateable: true, compoundFieldName: 'Place' }, Mine__c: { updateable: true } };
  const own = ['Location', 'Rated__c', 'City', 'Town', 'Mine__c'];
  const opts = { fields, own, objectRows: [ALL], fieldRows: [{ Field: 'Event.Mine__c', PermissionsRead: true }], orgFields: ['Mine__c', 'Rated__c', 'Address'] };
  const asked = stubAccess(t, opts);
  const got = await discover.objectContext({}, 'Event', { users: [U, '005000000000002AAA'] });
  assert.equal(got.noFieldRow, 'Location, Town: no permission set in the org has a row for these fields, so read and edit are not decided here: the page or a grants check decides');
  assert.deepEqual([got.access[U].fields.Location, got.access[U].fields.Rated__c], [{ read: false, edit: false }, { read: false, edit: false }], 'the values stay');
  const orgWide = () => asked.filter((p) => p.endsWith('GROUP BY Field')).length;
  assert.equal(orgWide(), 1, 'one query for all users and fields');
  // Every asked field has a row, or takes none: nothing is asked and nothing is said.
  const none = await discover.objectContext({}, 'Event', { users: [U], fields: ['Mine__c', 'Subject'] });
  assert.deepEqual([orgWide(), 'noFieldRow' in none], [1, false]);
  assert.equal('noFieldRow' in await discover.objectContext({}, 'Event', { users: [U], fields: ['Rated__c'] }), false, 'a field other sets grant');
});

// No org: an address part is permissionable but holds no row in any set; the row is on the compound (measured 2026-12-01).
test('objectContext reads a part of a compound field by the row of the compound field', { timeout: 30_000 }, async (t) => {
  const part = (compoundFieldName) => ({ updateable: true, compoundFieldName });
  const org = (own, Field) => stubAccess(t, { own, objectRows: [ALL], fieldRows: [{ Field, PermissionsRead: true, PermissionsEdit: false }],
    fields: { BillingCity: part('BillingAddress'), BillingAddress: { updateable: false }, ShippingCity: part('ShippingAddress'), LastName: part('Name'), Name: part('Name') } });
  const read = async () => (await discover.objectContext({}, 'Account', { users: [U], fields: ['BillingCity', 'ShippingCity', 'LastName', 'Name'] })).access[U].fields;
  const want = {
    BillingCity: { read: true, edit: false },
    ShippingCity: { read: false, edit: false }, // its compound is permissionable and has no row
    LastName: { read: true, edit: true }, // neither it nor Name takes a field permission: the object's access
    Name: { read: true, edit: true },
  };
  org(['BillingCity', 'BillingAddress', 'ShippingCity', 'ShippingAddress'], 'Account.BillingAddress');
  assert.deepEqual(await read(), want, 'the org lists the parts and the compounds');
  org(['BillingAddress', 'ShippingAddress'], 'Account.BillingAddress');
  assert.deepEqual(await read(), want, 'the org lists the compounds only');
  org(['BillingCity', 'ShippingCity'], 'Account.BillingAddress');
  assert.deepEqual(await read(), want, 'the org lists the parts only');
});

// No org: a session-based set's assignment is active before any session activates it; either column of the set tells.
test('objectContext does not count a session-based permission set, and names it', { timeout: 30_000 }, async (t) => {
  const plain = { HasActivationRequired: false, Name: 'Plain', NamespacePrefix: null, PermissionSetGroup: null };
  const sess = { HasActivationRequired: true, Name: 'Sess', NamespacePrefix: 'ns', PermissionSetGroup: null };
  const group = { Type: 'Session', HasActivationRequired: false, Name: '0PG1', NamespacePrefix: null, PermissionSetGroup: { DeveloperName: 'Night_Shift', NamespacePrefix: null } };
  const fields = { Name: { updateable: true }, X__c: { updateable: true } };
  const readOnly = { ...ALL, PermissionsCreate: false, PermissionsEdit: false, PermissionsDelete: false, Parent: plain };
  const X = { Field: 'A__c.X__c', PermissionsRead: true };
  const asked = stubAccess(t, { fields, own: ['X__c'], objectRows: [readOnly, { ...ALL, Parent: sess }],
    fieldRows: [{ ...X, PermissionsEdit: false, Parent: plain }, { ...X, PermissionsEdit: true, Parent: sess }, { ...X, PermissionsEdit: true, Parent: group }] });
  const got = (await discover.objectContext({}, 'A__c', { users: [U] })).access[U];
  assert.deepEqual(got.object, { create: false, read: true, edit: false, delete: false });
  assert.deepEqual(got.fields, { Name: { read: true, edit: false }, X__c: { read: true, edit: false } });
  assert.equal(got.notCounted, 'ns__Sess, Night_Shift: session-based, so each grants only in a session that activates it');
  for (const from of ['FieldPermissions', 'ObjectPermissions']) assert.ok(asked.some((p) => new RegExp(`Parent\\.Type, Parent\\.HasActivationRequired.* FROM ${from}`).test(p)), from);
  // An assignment that expired gives nothing: each query of what the user holds leaves it out.
  const held = asked.filter((p) => p.includes('FROM PermissionSetAssignment'));
  assert.deepEqual(held.map((p) => /AND IsActive = true\)/.test(p)), [true, true, true], held.join('\n'));
  // Control: with plain sets only, all counts and nothing is named.
  stubAccess(t, { fields, own: ['X__c'], objectRows: [readOnly, { ...ALL, Parent: plain }], fieldRows: [{ ...X, PermissionsEdit: true, Parent: plain }] });
  const all = (await discover.objectContext({}, 'A__c', { users: [U] })).access[U];
  assert.deepEqual(all, { object: { create: true, read: true, edit: true, delete: true }, fields: { Name: { read: true, edit: true }, X__c: { read: true, edit: true } } });
});

// No org: the paging is validity's, so a blip on a query (a 503 on the Tooling trigger read) is tried once more.
test('objectContext retries a query that failed with a 5xx once', { timeout: 30_000 }, async (t) => {
  const { SfUiError } = require('../src/errors');
  const real = api.call;
  t.after(() => { api.call = real; });
  let fails = 1;
  api.call = async (s, p) => {
    const path = decodeURIComponent(p);
    if (/FROM ApexTrigger/.test(path)) {
      if (fails-- > 0) throw new SfUiError('API_ERROR', 'answered 503', { status: 503 });
      assert.match(path, /^\/tooling\/query/, 'the Tooling read stays on the Tooling API');
      return { records: [{ Name: 'T', Status: 'Active' }] };
    }
    if (path.startsWith('/ui-api/object-info/')) return { label: 'Account', fields: { Phone: {} } };
    return { records: [] };
  };
  const ctx = await discover.objectContext({}, 'Account', { fields: ['Phone'] });
  assert.deepEqual(ctx.onSave.triggers, [{ name: 'T', status: 'Active' }]);
});

// No org: a persona alias's token (no View All Data) may not read Tooling ValidationRule or ApexTrigger (11b W2): each is
// "not read" and the access and flows still answer; an admin's session, or one whose flag is unread, still throws.
test('objectContext from a persona alias reports the parts its token cannot read as not read, and answers the rest', { timeout: 30_000 }, async (t) => {
  const { SfUiError } = require('../src/errors');
  const real = api.call;
  t.after(() => { api.call = real; });
  let broken = false;
  api.call = async (s, p) => {
    const path = decodeURIComponent(p);
    if (/FROM (ApexTrigger|ValidationRule)/.test(path)) throw new SfUiError('API_ERROR', `GET ${path} as admin answered 400 INVALID_TYPE`, { status: 400, errorCode: 'INVALID_TYPE' });
    if (/FROM FlowDefinitionView/.test(path)) { if (broken) throw new TypeError('stub bug'); return { records: [{ ApiName: 'F', Label: 'F', TriggerType: 'RecordAfterSave', RecordTriggerType: 'Create' }] }; }
    if (/FROM ObjectPermissions/.test(path)) return { records: [{ PermissionsCreate: false, PermissionsRead: true, PermissionsEdit: false, PermissionsDelete: false }] };
    if (path.startsWith('/ui-api/object-info/')) return { label: 'Account', fields: { Phone: {} } };
    return { records: [] };
  };
  const persona = { viewAllData: false, username: 'persona@x' };
  const ctx = await discover.objectContext(persona, 'Account', { users: ['005000000000001AAA'], fields: ['Phone'] });
  assert.match(ctx.readAs, /^persona@x's own access/);
  assert.match(ctx.onSave.triggers, /^not read: .*ApexTrigger.*400 INVALID_TYPE/);
  assert.match(ctx.onSave.validationRules, /^not read: .*ValidationRule.*400 INVALID_TYPE/);
  assert.deepEqual(ctx.onSave.flows, [{ name: 'F', label: 'F', when: 'RecordAfterSave', on: 'Create' }]);
  assert.deepEqual(ctx.access['005000000000001AAA'].object, { create: false, read: true, edit: false, delete: false });
  // Controls: an admin's session and one whose flag was not read still fail on the read; a code bug always throws.
  await assert.rejects(discover.objectContext({ viewAllData: true }, 'Account', { fields: ['Phone'] }), { code: 'API_ERROR' });
  await assert.rejects(discover.objectContext({ viewAllData: null }, 'Account', { fields: ['Phone'] }), { code: 'API_ERROR' });
  broken = true;
  await assert.rejects(discover.objectContext(persona, 'Account', { fields: ['Phone'] }), TypeError);
  // An object the token owner cannot read (403 on object-info) fails whole, and says whose access it was.
  api.call = async () => { throw new SfUiError('API_ERROR', 'GET /ui-api/object-info/S4Fix_Item__c as admin answered 403 INSUFFICIENT_ACCESS', { status: 403 }); };
  await assert.rejects(discover.objectContext(persona, 'S4Fix_Item__c'), (e) => e.code === 'API_ERROR' && /^persona@x's own access/.test(e.evidence.readAs));
  await assert.rejects(discover.objectContext({ viewAllData: true }, 'S4Fix_Item__c'), (e) => e.code === 'API_ERROR' && !('readAs' in e.evidence), 'control: an admin');
});

// No org: in a persona session only a 400 is "not read"; a 503 (after validity's one retry) on a Tooling read still fails.
test('objectContext from a persona alias fails on a Tooling read that answers 503, not "not read"', { timeout: 30_000 }, async (t) => {
  const { SfUiError } = require('../src/errors');
  const real = api.call;
  t.after(() => { api.call = real; });
  let blip = 'EntityParticle';
  api.call = async (s, p) => {
    const path = decodeURIComponent(p);
    if (path.startsWith('/tooling/') && path.includes(`FROM ${blip}`)) throw new SfUiError('API_ERROR', `GET ${path} as admin answered 503`, { status: 503 });
    if (path.startsWith('/ui-api/object-info/')) return { label: 'Account', fields: { Phone: {} } };
    return { records: [] };
  };
  const persona = { viewAllData: false, username: 'persona@x' };
  await assert.rejects(discover.objectContext(persona, 'Account', { fields: ['Phone'] }), (e) => e.code === 'API_ERROR' && e.evidence.status === 503, 'the field list');
  blip = 'ApexTrigger';
  await assert.rejects(discover.objectContext(persona, 'Account', { fields: ['Phone'] }), (e) => e.code === 'API_ERROR' && e.evidence.status === 503, 'an onSave part');
});

test('userId takes a User Id, a username or an sf CLI alias, and refuses a user the org does not have', { timeout: 30_000 }, async (t) => {
  const [realCall, realAlias] = [api.call, session.aliasUsername];
  t.after(() => { api.call = realCall; session.aliasUsername = realAlias; });
  session.aliasUsername = async (a) => (a === 'qa-alias' ? 'qa@x' : a);
  api.call = async (s, p) => ({ records: /Username = 'qa@x'/.test(decodeURIComponent(p)) ? [{ Id: '005QA' }] : [] });
  assert.equal(await discover.userId({}, '005000000000001'), '005000000000001');
  assert.equal(await discover.userId({}, '005000000000001AAA'), '005000000000001AAA');
  // A value that only starts 005 is looked up as a username, quote stripped, never sent on as an id.
  await assert.rejects(discover.userId({}, "005' OR AssigneeId != '"), { code: 'USER_NOT_FOUND' });
  assert.equal(await discover.userId({}, 'qa@x'), '005QA');
  assert.equal(await discover.userId({}, 'qa-alias'), '005QA', 'an alias resolves to its username first');
  await assert.rejects(discover.userId({}, 'nobody@x'), { code: 'USER_NOT_FOUND' });
  api.call = async () => ({ records: [{ Id: '005QA' }] });
  assert.equal(await discover.userId({}, '005qa@x.com'), '005QA', 'a username that starts 005 is looked up');
});

test('objectContext on the fixture: the read-only persona cannot edit Count, the admin can, and the validation rule is listed', { skip, timeout: 120_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const [persona] = (await api.call(s, `/query?q=${encodeURIComponent("SELECT Id FROM User WHERE FirstName = 'Probe' AND LastName = 'Platform' AND IsActive = true LIMIT 1")}`, { as: 'admin' })).records;
  const ctx = await discover.objectContext(s, 'SfUiProbe__c', { users: [persona.Id, s.tokenUserId], fields: ['Count__c', 'Name', 'CreatedDate'] });
  assert.deepEqual(ctx.access[persona.Id].fields.Count__c, { read: true, edit: false }, JSON.stringify(ctx.access[persona.Id]));
  assert.deepEqual(ctx.access[s.tokenUserId].fields.Count__c, { read: true, edit: true }, 'the admin is the control');
  // Name takes no field permission: it follows the object; a system field is read-only whoever edits the object.
  assert.deepEqual(ctx.access[persona.Id].fields.Name, { read: true, edit: false }, JSON.stringify(ctx.access[persona.Id]));
  assert.deepEqual(ctx.access[s.tokenUserId].fields.Name, { read: true, edit: true });
  assert.deepEqual(ctx.access[s.tokenUserId].fields.CreatedDate, { read: true, edit: false });
  assert.ok(ctx.onSave.validationRules.some((v) => v.name === 'SfUi_Count_Not_Negative'), JSON.stringify(ctx.onSave));
  // A custom object's trigger and record-triggered flow are found by its API name (its flow row holds the object's Id).
  const mapped = await discover.objectContext(s, 'S4Map_Item__c');
  assert.deepEqual([mapped.onSave.triggers.map((x) => x.name), mapped.onSave.flows.map((x) => x.name)], [['S4Map_ItemTrigger'], ['S4Map_Item_Flow']], JSON.stringify(mapped.onSave));
});
