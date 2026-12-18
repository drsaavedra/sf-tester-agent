'use strict';

// The seeded cases and their answer key agree: every case has a key entry, and every component,
// object and field a key entry names is a file in that case's folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CASES = path.join(__dirname, 'automation-scan', 'cases');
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
    const shaped = !!(e && (e.component || e.blindSpot || (Array.isArray(e.ambiguous) && e.ambiguous.length > 1)
      || (e.outcome === 'unverified until org' && Array.isArray(e.candidates) && e.candidates.length)));
    if (!shaped) out.push(`${name}: expected names no component or blind spot`);
    // Cases 01 to 12 were keyed before the scan existed; every later one is its own cohort.
    if (Number(name.slice(0, 2)) > 12 && entry.keyed !== 'after-scan') out.push(`${name}: keyed after the scan without keyed: after-scan`);
    // An excluded case leaves every score total, so it must say why.
    if ('outOfScope' in entry && !String(entry.outOfScope ?? '').trim()) out.push(`${name}: outOfScope with no reason`);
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
  assert.equal(Object.values(key).filter((e) => !e.keyed).length, 12);
  assert.deepEqual([key['06-passing-save'].expected.component, key['06-passing-save'].expected.notWriter], ['ApexTrigger:ScanCase06Trigger', 'Flow:ScanCase06_After_Flow']);
  assert.equal(key['08-persona-bypass'].expected.criteria, 'UNKNOWN');
  assert.equal(key['10-opaque-writer'].expected.blindSpot, 'ApexTrigger:ScanCase10Dispatcher');
  assert.deepEqual(problems(CASES), []);
});

// The trace rides on the two updates the loop already makes: one more DML, or an entry criterion, would be another loop.
test('both writers of the two-object cycle append to Trace__c in their one update', () => {
  const src = path.join(CASES, '04-cycle-two-objects/force-app/main/default');
  const trigger = fs.readFileSync(path.join(src, 'triggers/ScanCase04ATrigger.trigger'), 'utf8');
  const flow = fs.readFileSync(path.join(src, 'flows/ScanCase04B_After_Flow.flow-meta.xml'), 'utf8');
  assert.match(trigger, /Trace__c = \(a\.Trace__c == null \? '' : a\.Trace__c\) \+ '\|ScanCase04ATrigger'/);
  assert.equal(trigger.match(/^\s*(update|insert|upsert|delete) /gm).length, 1);
  assert.match(flow, /\{!\$Record\.Trace__c\} &amp; &quot;\|ScanCase04B_After_Flow&quot;/);
  assert.match(flow, /<field>Trace__c<\/field>\s*<value>\s*<elementReference>TraceValue</);
  assert.equal(flow.match(/<recordUpdates>/g).length, 1);
  assert.doesNotMatch(flow.match(/<start>[\s\S]*<\/start>/)[0], /filter/i);
  for (const o of ['ScanCase04A__c', 'ScanCase04B__c']) assert.match(fs.readFileSync(path.join(src, `objects/${o}/fields/Trace__c.field-meta.xml`), 'utf8'), /<type>LongTextArea</);
});

// A flow that finds a record by one of its own lookups (Id = $Record.<lookup>) must update the object the lookup points to.
function parentTargets(dir) {
  const out = [];
  let checked = 0;
  for (const name of fs.readdirSync(dir)) {
    const src = path.join(dir, name, 'force-app', 'main', 'default');
    if (!fs.existsSync(path.join(src, 'flows'))) continue;
    for (const f of fs.readdirSync(path.join(src, 'flows'))) {
      const xml = fs.readFileSync(path.join(src, 'flows', f), 'utf8');
      const object = (s) => s.match(/<object>(\w+)<\/object>/)?.[1];
      for (const [update] of xml.matchAll(/<recordUpdates>[\s\S]*?<\/recordUpdates>/g)) {
        const lookup = update.match(/<field>Id<\/field>[\s\S]*?<elementReference>\$Record\.(\w+__c)</)?.[1];
        if (!lookup) continue;
        checked++;
        const field = path.join(src, 'objects', object(xml.match(/<start>[\s\S]*<\/start>/)[0]), 'fields', `${lookup}.field-meta.xml`);
        const parent = fs.readFileSync(field, 'utf8').match(/<referenceTo>(\w+)</)[1];
        if (object(update) !== parent) out.push(`${name}: ${f} finds a ${parent} and updates ${object(update)}`);
      }
    }
  }
  return { checked, out };
}

test('a flow that updates its parent record targets the parent object', (t) => {
  const { checked, out } = parentTargets(CASES);
  t.diagnostic(`parent updates: ${checked}`);
  assert.deepEqual(out, []);
  assert.equal(checked, 8);
  // That flow writes the parent's Last__c, so it cannot be a candidate for the child's.
  const key = JSON.parse(fs.readFileSync(path.join(CASES, 'answer-key.json'), 'utf8')).cases['80-cycle-through-rollup'];
  assert.deepEqual(key.expected.candidates, ['ApexTrigger:ScanCase80PAfter']);
});

// In the cases from 89 on, each writer saves its name in Last__c and appends it to Trace__c, so one org run shows every write.
// A component with two writers stamps `Name:<method>`, one for each.
function unstamped(dir) {
  const key = JSON.parse(fs.readFileSync(path.join(dir, 'answer-key.json'), 'utf8')).cases;
  const out = [];
  let checked = 0;
  for (const [name, entry] of Object.entries(key)) {
    if (Number(name.slice(0, 2)) < 89) continue;
    for (const component of new Set(entry.writers.map((w) => w.component))) {
      const want = entry.writers.filter((w) => w.component === component).length;
      checked += want;
      const src = fs.readFileSync(path.join(dir, name, 'force-app', 'main', 'default', componentFile(component)), 'utf8');
      const stamp = component.split(':')[1];
      const stamps = (before) => new Set([...src.matchAll(new RegExp(`${before}(${stamp}${want > 1 ? ':\\w+' : ''})'`, 'g'))].map((m) => m[1])).size;
      if (stamps("Last__c = '") !== want) out.push(`${name}: ${stamp} does not stamp Last__c`);
      if (stamps("'\\|") !== want) out.push(`${name}: ${stamp} does not append to Trace__c`);
    }
  }
  return { checked, out };
}

test('each writer of the cases from 89 on stamps its name and appends to the trace', (t) => {
  const { checked, out } = unstamped(CASES);
  t.diagnostic(`writers: ${checked}`);
  assert.deepEqual(out, []);
  assert.ok(checked >= 16, `only ${checked} writers checked`);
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
    key2.cases['06-passing-save'].expected = 'none';
    fs.writeFileSync(keyFile, JSON.stringify(key2));
    assert.ok(problems(tmp).includes('09-async-writer: expected names no component or blind spot'));
    assert.ok(problems(tmp).includes('06-passing-save: expected names no component or blind spot'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// The cells each axis must hold, derived from stages.json so a deleted cell is as red as an empty one.
const WRITER_STAGES = [3, 4, 8, 11, 13, 14, 16, 17, 20];
function expectedCells(stages) {
  const step = Object.fromEntries(stages.stages.map((s) => [s.id, s.step]));
  const pairs = [];
  WRITER_STAGES.forEach((a, i) => WRITER_STAGES.slice(i + 1).forEach((b) => pairs.push(`${a}-${b}`)));
  const same = new Set();
  for (const r of stages.rules) if (['ordered', 'ambiguous'].includes(r.effect)) for (const s of r.stages) if (WRITER_STAGES.includes(step[s])) same.add(step[s]);
  for (const s of [...same].sort((x, y) => x - y)) pairs.push(`${s}-${s}`);
  return { pairs, rules: stages.rules.map((r) => r.id), events: ['insert', 'update', 'delete', 'undelete'] };
}

// A recursion case states its entry point, its cycle path and the edge that closes it (or 'none: <reason>').
function recursionShaped(r) {
  const edge = r && r.closingEdge;
  return !!(r && typeof r.entry === 'string' && r.entry && Array.isArray(r.path) && r.path.length
    && ((edge && edge.from && edge.to) || (typeof edge === 'string' && edge.startsWith('none:') && edge.slice(5).trim())));
}

function coverageProblems(dir, stages, log = () => {}) {
  const cov = JSON.parse(fs.readFileSync(path.join(dir, 'coverage.json'), 'utf8')).axes;
  const key = JSON.parse(fs.readFileSync(path.join(dir, 'answer-key.json'), 'utf8')).cases;
  const want = { ...expectedCells(stages), recursion: Object.keys(cov.recursion || {}) };
  const out = [];
  for (const [axis, cells] of Object.entries(want)) {
    const got = cov[axis] || {};
    for (const c of cells) if (!(c in got)) out.push(`${axis} ${c}: missing cell`);
    for (const c of Object.keys(got)) if (!cells.includes(c)) out.push(`${axis} ${c}: not a cell of this axis`);
    let covered = 0;
    for (const c of cells) {
      const v = (got[c] || '').trim();
      if (!v) { if (c in got) out.push(`${axis} ${c}: empty cell`); continue; }
      if (v.startsWith('not covered:')) {
        if (!v.slice('not covered:'.length).trim()) out.push(`${axis} ${c}: not covered with no reason`);
        continue;
      }
      covered++;
      if (!fs.existsSync(path.join(dir, v)) || !key[v]) out.push(`${axis} ${c}: case ${v} has no folder or key entry`);
      else if (key[v].outOfScope) out.push(`${axis} ${c}: case ${v} is out of scope, so it covers no cell`);
      else if (axis === 'recursion' && !recursionShaped(key[v].recursion)) out.push(`${axis} ${c}: case ${v} has no entry, path or closing edge`);
    }
    log(`${axis}: covered ${covered} of ${cells.length}`);
  }
  return out;
}

const STAGES_JSON = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'automation-scan', 'stages.json'), 'utf8'));

test('every coverage cell names a case or a reason', (t) => {
  const want = expectedCells(STAGES_JSON);
  assert.equal(want.pairs.length, 41);
  assert.equal(want.rules.length, 9);
  assert.deepEqual(coverageProblems(CASES, STAGES_JSON, (m) => t.diagnostic(m)), []);
});

test('a case out of the scan\'s scope with no reason, or that covers a cell, is caught', () => {
  const id = '78-before-save-flow-rerun-in-after-save-resave';
  const all = JSON.parse(fs.readFileSync(path.join(CASES, 'answer-key.json'), 'utf8')).cases;
  assert.deepEqual(Object.keys(all).filter((k) => 'outOfScope' in all[k]), [id]);
  const cov = JSON.parse(fs.readFileSync(path.join(CASES, 'coverage.json'), 'utf8')).axes.recursion;
  assert.equal(cov[id.slice(3)], `not covered: ${all[id].outOfScope}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-scope-'));
  try {
    fs.cpSync(CASES, tmp, { recursive: true });
    const keyFile = path.join(tmp, 'answer-key.json');
    for (const reason of ['', '  ', null]) {
      fs.writeFileSync(keyFile, JSON.stringify({ cases: { ...all, [id]: { ...all[id], outOfScope: reason } } }));
      assert.deepEqual(problems(tmp), [`${id}: outOfScope with no reason`]);
    }
    fs.writeFileSync(keyFile, JSON.stringify({ cases: { ...all, '77-flow-update-reruns-validation-rules': { ...all['77-flow-update-reruns-validation-rules'], outOfScope: 'why' } } }));
    assert.deepEqual(coverageProblems(tmp, STAGES_JSON), ['recursion flow-update-reruns-validation-rules: case 77-flow-update-reruns-validation-rules is out of scope, so it covers no cell']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('an emptied, deleted or dangling coverage cell is caught', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-cov-'));
  try {
    fs.cpSync(CASES, tmp, { recursive: true });
    const file = path.join(tmp, 'coverage.json');
    const base = fs.readFileSync(file, 'utf8');
    const edit = (fn) => { const c = JSON.parse(base); fn(c.axes); fs.writeFileSync(file, JSON.stringify(c)); return coverageProblems(tmp, STAGES_JSON); };
    assert.deepEqual(edit((a) => { a.pairs['3-4'] = ''; }), ['pairs 3-4: empty cell']);
    assert.deepEqual(edit((a) => { delete a.rules['recursive-save-skip']; }), ['rules recursive-save-skip: missing cell']);
    assert.deepEqual(edit((a) => { a.events.delete = '99-nowhere'; }), ['events delete: case 99-nowhere has no folder or key entry']);
    assert.deepEqual(edit((a) => { a.pairs['3-99'] = '13-pair-3-4'; }), ['pairs 3-99: not a cell of this axis']);
    assert.deepEqual(edit((a) => { a.pairs['3-3'] = 'not covered: a stated reason'; }), []);
    assert.deepEqual(edit((a) => { a.pairs['3-3'] = 'not covered: '; }), ['pairs 3-3: not covered with no reason']);
    assert.deepEqual(edit((a) => { a.rules['recursive-save-skip'] = 'not covered:   '; }), ['rules recursive-save-skip: not covered with no reason']);
    assert.deepEqual(edit((a) => { a.pairs['3-4'] = '   '; }), ['pairs 3-4: empty cell']);
    assert.deepEqual(edit((a) => { a.recursion['depth-past-16'] = ''; }), ['recursion depth-past-16: empty cell']);
    assert.deepEqual(edit((a) => { a.recursion['three-object-cycle'] = ''; }), ['recursion three-object-cycle: empty cell']);
    fs.writeFileSync(file, base);

    const keyFile = path.join(tmp, 'answer-key.json');
    const key = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
    delete key.cases['67-depth-past-16'].recursion.closingEdge;
    key.cases['70-entry-criteria-updated-to-meet-or'].recursion.closingEdge = 'none: ';
    fs.writeFileSync(keyFile, JSON.stringify(key));
    assert.deepEqual(coverageProblems(tmp, STAGES_JSON), ['recursion depth-past-16: case 67-depth-past-16 has no entry, path or closing edge',
      'recursion entry-criteria-updated-to-meet-or: case 70-entry-criteria-updated-to-meet-or has no entry, path or closing edge']);
    delete key.cases['13-pair-3-4'].keyed;
    fs.writeFileSync(keyFile, JSON.stringify(key));
    assert.ok(problems(tmp).includes('13-pair-3-4: keyed after the scan without keyed: after-scan'));
    key.cases['50-same-14-flows-no-order'].expected.ambiguous.pop();
    key.cases['54-rule-recursive-save-skip'].expected.candidates = [];
    fs.writeFileSync(keyFile, JSON.stringify(key));
    const shapes = problems(tmp);
    assert.ok(shapes.includes('50-same-14-flows-no-order: expected names no component or blind spot'));
    assert.ok(shapes.includes('54-rule-recursive-save-skip: expected names no component or blind spot'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
