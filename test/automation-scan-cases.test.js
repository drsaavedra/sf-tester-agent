'use strict';

// The seeded cases and their answer key agree: every case has a key entry, and every component,
// object and field a key entry names is a file in that case's folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CASES = path.join(__dirname, '..', 'automation-scan', 'cases');
const ID = /^(Flow|ApexTrigger|ApexClass|ValidationRule|WorkflowRule|Field):(.+)$/;

function componentFile(id) {
  const [, type, name] = id.match(ID);
  const [obj, member] = name.split('.');
  return {
    Flow: `flows/${name}.flow-meta.xml`,
    ApexTrigger: `triggers/${name}.trigger`,
    ApexClass: `classes/${name}.cls`,
    ValidationRule: `objects/${obj}/validationRules/${member}.validationRule-meta.xml`,
    WorkflowRule: `workflows/${obj}.workflow-meta.xml`,
    Field: `objects/${obj}/fields/${member}.field-meta.xml`,
  }[type];
}

function ids(value, out = new Set()) {
  if (typeof value === 'string' && ID.test(value)) out.add(value);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) ids(v, out);
  return out;
}

function problems(dir) {
  const key = JSON.parse(fs.readFileSync(path.join(dir, 'answer-key.json'), 'utf8')).cases;
  const folders = fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isDirectory());
  const out = [];
  for (const f of folders) if (!key[f]) out.push(`${f}: folder has no key entry`);
  for (const [name, entry] of Object.entries(key)) {
    const src = path.join(dir, name, 'force-app', 'main', 'default');
    if (!folders.includes(name)) { out.push(`${name}: key entry has no folder`); continue; }
    const e = entry.expected;
    if (e !== 'none' && !(e && (e.component || e.blindSpot))) out.push(`${name}: expected names no component or blind spot`);
    // A field on another object than the entry DML is written <Object>.<Field> (case 12).
    const [fObj, fName] = entry.field.includes('.') ? entry.field.split('.') : [entry.object, entry.field];
    const need = [
      `objects/${entry.object}/${entry.object}.object-meta.xml`,
      `objects/${fObj}/fields/${fName}.field-meta.xml`,
      ...[...ids(entry)].map(componentFile),
    ];
    for (const rel of need) if (!fs.existsSync(path.join(src, rel))) out.push(`${name}: missing ${rel}`);
  }
  return out;
}

test('every case folder has a key entry and every key entry its files', (t) => {
  const key = JSON.parse(fs.readFileSync(path.join(CASES, 'answer-key.json'), 'utf8')).cases;
  t.diagnostic(`cases: ${Object.keys(key).length}`);
  assert.equal(Object.keys(key).length, 12);
  assert.equal(key['06-passing-save'].expected, 'none');
  assert.equal(key['08-persona-bypass'].expected.criteria, 'UNKNOWN');
  assert.equal(key['10-opaque-writer'].expected.blindSpot, 'ApexTrigger:ScanCase10Dispatcher');
  assert.deepEqual(problems(CASES), []);
});

test('a removed component file, folder or key entry is caught', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-cases-'));
  try {
    fs.cpSync(CASES, tmp, { recursive: true });
    fs.rmSync(path.join(tmp, '01-flow-overwrites-trigger/force-app/main/default/flows/ScanCase01_After_Flow.flow-meta.xml'));
    assert.deepEqual(problems(tmp), ['01-flow-overwrites-trigger: missing flows/ScanCase01_After_Flow.flow-meta.xml']);

    fs.rmSync(path.join(tmp, '03-two-flows-one-field'), { recursive: true });
    assert.ok(problems(tmp).includes('03-two-flows-one-field: key entry has no folder'));

    const keyFile = path.join(tmp, 'answer-key.json');
    const key = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
    delete key.cases['05-handler-overwrites-trigger'];
    fs.writeFileSync(keyFile, JSON.stringify(key));
    assert.ok(problems(tmp).includes('05-handler-overwrites-trigger: folder has no key entry'));

    const c10 = '10-opaque-writer/force-app/main/default';
    fs.rmSync(path.join(tmp, c10, 'triggers/ScanCase10Dispatcher.trigger'));
    assert.ok(problems(tmp).includes('10-opaque-writer: missing triggers/ScanCase10Dispatcher.trigger'));
    fs.rmSync(path.join(tmp, '12-rollup-chain/force-app/main/default/objects/ScanCase12__c/fields/Band__c.field-meta.xml'));
    assert.ok(problems(tmp).includes('12-rollup-chain: missing objects/ScanCase12__c/fields/Band__c.field-meta.xml'));
    fs.rmSync(path.join(tmp, '12-rollup-chain/force-app/main/default/objects/ScanCase12__c/fields/Total__c.field-meta.xml'));
    assert.ok(problems(tmp).includes('12-rollup-chain: missing objects/ScanCase12__c/fields/Total__c.field-meta.xml'));

    const key2 = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
    key2.cases['09-async-writer'].expected = { stage: { step: 20 } };
    fs.writeFileSync(keyFile, JSON.stringify(key2));
    assert.ok(problems(tmp).includes('09-async-writer: expected names no component or blind spot'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
