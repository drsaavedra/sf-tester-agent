'use strict';

// What the org stores for Modify All Data, View All Data and View All Fields, measured so the grants check can rely on it.
// Read-only, as the admin, with no browser: no fixture set holds View All Fields, so that half reads the org's own sets.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { session, api } = require('..');
const { env, skip } = require('./helpers');

const OBJECTS = fs.readdirSync(path.join(__dirname, 'fixture', 'force-app', 'main', 'default', 'objects'));
const FLAGS = ['PermissionsRead', 'PermissionsCreate', 'PermissionsEdit', 'PermissionsDelete', 'PermissionsViewAllRecords', 'PermissionsModifyAllRecords'];
const inList = (xs) => xs.map((x) => `'${x}'`).join(', ');

test('all-data permissions as the org stores them', { skip, timeout: 120_000 }, async (t) => {
  // View All Fields came in API 63.0; the admin token needs no page.
  const s = { ...(await session.fromAlias(env.org)), apiVersion: '63.0' };
  const rest = async (soql) => (await api.call(s, `/query?q=${encodeURIComponent(soql)}`, { as: 'admin' })).records;
  const admin = await rest("SELECT Id, PermissionsModifyAllData, PermissionsViewAllData FROM PermissionSet WHERE Profile.Name = 'System Administrator'");
  assert.equal(admin.length, 1);
  assert.equal(admin[0].PermissionsModifyAllData, true);
  assert.equal(admin[0].PermissionsViewAllData, true);

  await t.test('Modify All Data: a row per fixture object, Id starting 000, every flag true, no field rows', async () => {
    const rows = await rest(`SELECT Id, SobjectType, ${FLAGS.join(', ')} FROM ObjectPermissions WHERE ParentId = '${admin[0].Id}' AND SobjectType IN (${inList(OBJECTS)})`);
    console.log(`checked ${OBJECTS.length} objects, rows ${rows.length}`);
    assert.deepEqual(rows.map((r) => r.SobjectType).sort(), [...OBJECTS].sort());
    for (const r of rows) {
      assert.match(r.Id, /^000/, r.SobjectType);
      for (const f of FLAGS) assert.equal(r[f], true, `${r.SobjectType}.${f}`);
    }
    const fields = await rest(`SELECT Field FROM FieldPermissions WHERE ParentId = '${admin[0].Id}' AND SobjectType IN (${inList(OBJECTS)})`);
    assert.deepEqual(fields.map((r) => r.Field), []);
  });

  await t.test('View All Fields: the set still holds a read row for each field', async () => {
    const vaf = await rest('SELECT ParentId, Parent.Name, SobjectType FROM ObjectPermissions WHERE PermissionsViewAllFields = true AND Parent.IsOwnedByProfile = false');
    assert.ok(vaf.length, 'no permission set on this org holds View All Fields');
    for (const v of vaf) {
      const fields = await rest(`SELECT Field, PermissionsRead FROM FieldPermissions WHERE ParentId = '${v.ParentId}' AND SobjectType = '${v.SobjectType}'`);
      console.log(`${v.Parent.Name} ${v.SobjectType}: field rows ${fields.length}, read ${fields.filter((r) => r.PermissionsRead).length}`);
      assert.ok(fields.length, `${v.Parent.Name} ${v.SobjectType}`);
      assert.deepEqual(fields.filter((r) => !r.PermissionsRead).map((r) => r.Field), []);
    }
  });
});
