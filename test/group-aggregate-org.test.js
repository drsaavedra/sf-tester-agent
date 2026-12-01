'use strict';

// Does a permission set group's aggregate PermissionSet row (Type Group) apply its muting set? Read-only: it reads the
// aggregate rows of SfUi_Probe_Group (control, no muting) and SfUi_Probe_Muted_Group (SfUi_Probe_Mute): it does.

const test = require('node:test');
const assert = require('node:assert/strict');
const { session, api } = require('..');
const { env, skip } = require('./helpers');

async function aggregate(rest, group) {
  const [g] = await rest(`SELECT Id, Status FROM PermissionSetGroup WHERE DeveloperName = '${group}'`);
  assert.equal(g?.Status, 'Updated', `${group} is recalculated`);
  const set = await rest(`SELECT Id, Type FROM PermissionSet WHERE PermissionSetGroupId = '${g.Id}'`);
  assert.equal(set.length, 1, `${group} has one aggregate set`);
  const id = set[0].Id;
  const [obj] = await rest(`SELECT PermissionsRead, PermissionsCreate, PermissionsEdit, PermissionsDelete FROM ObjectPermissions WHERE ParentId = '${id}' AND SobjectType = 'SfUiDyn__c'`);
  const [fld] = await rest(`SELECT PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE ParentId = '${id}' AND Field = 'SfUiTyped__c.Grade__c'`);
  const cls = await rest(`SELECT Id FROM SetupEntityAccess WHERE ParentId = '${id}' AND SetupEntityId IN (SELECT Id FROM ApexClass WHERE Name = 'SfUiProbeController')`);
  return {
    type: set[0].Type,
    object: obj ? [obj.PermissionsRead, obj.PermissionsCreate, obj.PermissionsEdit, obj.PermissionsDelete] : null,
    field: fld ? [fld.PermissionsRead, fld.PermissionsEdit] : null,
    classAccess: cls.length > 0,
  };
}

test('a group aggregate set and its muting set', { skip, timeout: 120_000 }, async () => {
  const s = { ...(await session.fromAlias(env.org)), apiVersion: api.PINNED_VERSION };
  const rest = async (soql) => (await api.call(s, `/query?q=${encodeURIComponent(soql)}`, { as: 'admin' })).records;
  const plain = await aggregate(rest, 'SfUi_Probe_Group');
  const muted = await aggregate(rest, 'SfUi_Probe_Muted_Group');
  console.log(JSON.stringify({ plain, muted }));
  assert.deepEqual(plain, { type: 'Group', object: [true, true, true, true], field: [true, true], classAccess: true });
  // Measured 2026-12-01 on sfui-pool-1: muting removes the rows from the aggregate set (no row, not a row of false).
  assert.deepEqual(muted, { type: 'Group', object: null, field: null, classAccess: false });
});
