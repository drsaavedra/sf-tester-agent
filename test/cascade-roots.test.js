'use strict';
// cascade reads triggers and record-triggered flows under every metadata root of a package, <folder>/main/default too.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { onSave, rootsOf } = require('../src/cascade');
const { resolveCI } = require('../src/verify');

test('onSave finds a trigger and a record-triggered flow under <package>/<folder>/main/default, beside main/default', { timeout: 30_000 }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-roots-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); };
  put('force-app/sales/main/default/triggers/T.trigger', 'trigger T on Foo__c (before insert) {}');
  put('force-app/sales/main/default/flows/F.flow-meta.xml', '<Flow>\n    <label>F</label>\n    <start><object>Foo__c</object><triggerType>RecordBeforeSave</triggerType></start>\n    <status>Active</status>\n</Flow>');
  put('force-app/main/default/triggers/U.trigger', 'trigger U on Foo__c (before insert) {}');
  const proj = { root, dirs: ['force-app'], namespace: null };
  assert.deepEqual(onSave(proj, 'Foo__c', resolveCI), ['flows/F', 'triggers/T', 'triggers/U']);
  assert.deepEqual(rootsOf(proj, 'force-app'), ['force-app/main/default', 'force-app', 'force-app/sales/main/default']);
});

test('onSave finds a trigger and a flow in a subfolder, no org', { timeout: 30_000 }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-sub-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); };
  put('force-app/main/default/triggers/sales/T.trigger', 'trigger T on Foo__c (before insert) {}');
  put('force-app/main/default/flows/sales/deep/F.flow-meta.xml', '<Flow>\n    <label>F</label>\n    <start><object>Foo__c</object><triggerType>RecordAfterSave</triggerType></start>\n    <status>Active</status>\n</Flow>');
  assert.deepEqual(onSave({ root, dirs: ['force-app'], namespace: null }, 'Foo__c', resolveCI), ['flows/F', 'triggers/T']);
});

test('onSave lists a flow once when a link under flows/ points back up, and keeps a linked file, no org', { timeout: 30_000 }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-link-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flows = path.join(root, 'force-app/main/default/flows');
  fs.mkdirSync(flows, { recursive: true });
  fs.writeFileSync(path.join(flows, 'F.flow-meta.xml'), '<Flow>\n    <label>F</label>\n    <start><object>Foo__c</object><triggerType>RecordAfterSave</triggerType></start>\n    <status>Active</status>\n</Flow>');
  fs.symlinkSync('..', path.join(flows, 'up'));
  fs.symlinkSync('F.flow-meta.xml', path.join(flows, 'G.flow-meta.xml')); // a link to a file is a flow of its own
  fs.symlinkSync('gone.flow-meta.xml', path.join(flows, 'Dead.flow-meta.xml'));
  fs.symlinkSync('Loop.flow-meta.xml', path.join(flows, 'Loop.flow-meta.xml')); // a link to itself (ELOOP)
  assert.deepEqual(onSave({ root, dirs: ['force-app'], namespace: null }, 'Foo__c', resolveCI), ['flows/F', 'flows/G']);
});
