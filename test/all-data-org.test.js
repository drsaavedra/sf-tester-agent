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

  await t.test('Modify All Data: a row per fixture object, Id starting 000, every flag true, no field rows', { timeout: 120_000 }, async () => {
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

  await t.test('View All Fields: the set holds a read row for each permissionable field, a compound part on its compound', { timeout: 120_000 }, async (tt) => {
    const vaf = await rest('SELECT ParentId, Parent.Name, SobjectType FROM ObjectPermissions WHERE PermissionsViewAllFields = true AND Parent.IsOwnedByProfile = false');
    if (!vaf.length) return tt.skip('no permission set on this org holds View All Fields');
    let checked = 0;
    for (const v of vaf) {
      const rows = await rest(`SELECT Field, PermissionsRead FROM FieldPermissions WHERE ParentId = '${v.ParentId}' AND SobjectType = '${v.SobjectType}'`);
      const read = new Set(rows.filter((r) => r.PermissionsRead).map((r) => r.Field));
      const perm = (await api.call(s, `/sobjects/${v.SobjectType}/describe`, { as: 'admin' })).fields.filter((f) => f.permissionable);
      const key = (n) => `${v.SobjectType}.${n}`;
      checked += perm.length;
      console.log(`${v.Parent.Name} ${v.SobjectType}: permissionable ${perm.length}, read rows ${read.size}, rows for fields the admin describe lacks ${[...read].filter((r) => !perm.some((f) => key(f.name) === r)).length}`);
      assert.deepEqual(rows.filter((r) => !r.PermissionsRead).map((r) => r.Field), []);
      // Measured 2026-12-01 on sfui-pool-3: a compound part (BillingCity) has no row of its own, only its compound
      // (BillingAddress), so "a read row per permissionable field" (src/verify.js viewAllFields) does not hold for it.
      const rowless = perm.filter((f) => !read.has(key(f.name)));
      assert.deepEqual(rowless.filter((f) => !f.compoundFieldName || !read.has(key(f.compoundFieldName))).map((f) => f.name), [], `${v.Parent.Name} ${v.SobjectType}`);
    }
    console.log(`checked ${vaf.length} sets, ${checked} permissionable fields`);
  });
});
