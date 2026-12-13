'use strict';

// The seeded cases and their answer key agree: every case has a key entry, and every component,
// object and field a key entry names is a file in that case's folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CASES = path.join(__dirname, '..', 'automation-scan', 'cases');
const ID = /^(Flow|ApexTrigger|ApexClass|ValidationRule|WorkflowRule):(.+)$/;

function componentFile(id) {
  const [, type, name] = id.match(ID);
  const [obj, member] = name.split('.');
  return {
    Flow: `flows/${name}.flow-meta.xml`,
    ApexTrigger: `triggers/${name}.trigger`,
    ApexClass: `classes/${name}.cls`,
    ValidationRule: `objects/${obj}/validationRules/${member}.validationRule-meta.xml`,
    WorkflowRule: `workflows/${obj}.workflow-meta.xml`,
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
    const need = [
      `objects/${entry.object}/${entry.object}.object-meta.xml`,
      `objects/${entry.object}/fields/${entry.field}.field-meta.xml`,
      ...[...ids(entry)].map(componentFile),
    ];
    for (const rel of need) if (!fs.existsSync(path.join(src, rel))) out.push(`${name}: missing ${rel}`);
  }
  return out;
}

test('every case folder has a key entry and every key entry its files', () => {
  const key = JSON.parse(fs.readFileSync(path.join(CASES, 'answer-key.json'), 'utf8')).cases;
  assert.equal(Object.keys(key).length, 7);
  assert.equal(key['06-passing-save'].expected, 'none');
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
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
