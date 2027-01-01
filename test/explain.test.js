'use strict';

// explain names a red's likely cause from its evidence; it reads, so it needs no org and no browser.

const test = require('node:test');
const assert = require('node:assert/strict');
const { explain } = require('../src/explain');

test('explain gives each family\'s causes, or NO CAUSE with how many it searched', () => {
  const evidence = { failed: [{ tool: 'sf_assert_field', expected: 'Closed', actual: { api: 'Open' } }] };
  assert.deepEqual(explain(evidence), ['NO CAUSE: searched 0'], 'no family: nothing searched');
  const none = () => ({ causes: [], searched: 3 });
  const skip = () => undefined;
  assert.deepEqual(explain(evidence, [none, skip, none]), ['NO CAUSE: searched 6']);
  let seen;
  const found = (e) => { seen = e; return { causes: ['flow F sets Status'], searched: 1 }; };
  assert.deepEqual(explain(evidence, [none, found]), ['CAUSE flow F sets Status [predicted]']);
  assert.equal(seen, evidence, 'a family reads the evidence as given');
});

test('a family that throws is named, and the others still answer', () => {
  const broken = function scan() { throw new Error('no project'); };
  const found = () => ({ causes: ['rule R'], searched: 1 });
  assert.deepEqual(explain({ failed: [] }, [broken]), ['NO CAUSE: searched 0', 'NOT SEARCHED: scan: no project']);
  assert.deepEqual(explain({ failed: [] }, [broken, found]), ['NOT SEARCHED: scan: no project', 'CAUSE rule R [predicted]']);
});

// 1a: a field that did not hold its value, named by the static automation scan over the session's project.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { connectClient } = require('./helpers');
const { fieldWriter } = require('../src/explain/field');

const CASES = path.join(__dirname, 'automation-scan', 'cases');
const ONE = path.join(CASES, '01-flow-overwrites-trigger'); // an after-save flow is the one sure last writer of Status__c on insert
const FLOW = 'CAUSE Flow:ScanCase01_After_Flow writes ScanCase01__c.Status__c last on insert (after-save-flows; branch file force-app/main/default/flows/ScanCase01_After_Flow.flow-meta.xml)';
const CREATE = { tool: 'sf_create_record', args: { objectApiName: 'ScanCase01__c' } };
const assertRed = (object, expected, api) => ({ tool: 'sf_assert_field', target: { recordId: 'a01x', field: 'Status__c' }, expected, actual: { api, ui: api }, pass: false, ...(object && { object }) });
const unheld = (code, object) => ({ tool: 'sf_save', code, evidence: { recordId: 'a01x', ...(object && { object }), values: { mismatched: [{ apiName: 'Status__c', typed: 'New', stored: 'Done' }] } } });

test('a field red names the sure last writer the scan finds, from an assert or a save that did not hold', () => {
  const steps = [CREATE, { tool: 'sf_set_fields', args: {} }];
  assert.deepEqual(explain({ failed: [assertRed('ScanCase01__c', 'New', 'Done')], steps, verify: { project: ONE } }), [`${FLOW}; observed: Status__c held "Done", expected "New" [predicted]`]);
  assert.deepEqual(explain({ failed: [unheld('CREATE_UNCONFIRMED', 'ScanCase01__c')], steps, verify: { project: ONE } }), [`${FLOW}; observed: Status__c held "Done", expected "New" [predicted]`]);
  // The same red after an edit: the flow runs on create only, so nothing writes the field on update.
  assert.deepEqual(explain({ failed: [assertRed('ScanCase01__c', 'New', 'Done')], steps: [{ tool: 'sf_edit_record', args: { recordId: 'a01x' } }], verify: { project: ONE } }), ['NO CAUSE: searched 0']);
});

test('a field red names no flow when a trigger after it writes in a form the scan cannot read, or calls a class outside the project', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tester-explain-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'F.flow-meta.xml'), '<Flow><assignments><assignmentItems><assignToReference>$Record.S__c</assignToReference></assignmentItems><name>S</name></assignments><start><object>A__c</object><recordTriggerType>Create</recordTriggerType><triggerType>RecordBeforeSave</triggerType></start><status>Active</status></Flow>');
  const red = (body) => {
    fs.writeFileSync(path.join(dir, 'Trig.trigger'), `trigger Trig on A__c (before insert) { ${body} }`);
    return explain({ failed: [{ ...assertRed('A__c', 'New', 'Done'), target: { recordId: 'a01x', field: 'S__c' } }], steps: [{ tool: 'sf_create_record', args: { objectApiName: 'A__c' } }], verify: { project: dir } });
  };
  assert.match(red('Integer i = 1;')[0], /^CAUSE Flow:F writes A__c\.S__c last on insert/, 'control');
  assert.match(red("Trigger.new[0].S__c = 'x';")[0], /^CAUSE ApexTrigger:Trig writes A__c\.S__c last on insert/);
  for (const body of ['Trigger.new[0].put(field, 1);', 'pkg.Handler.run(Trigger.new);']) assert.deepEqual(red(body), ['NO CAUSE: searched 1'], body);
  // A handler whose base class writes the field, and one whose base only calls it.
  fs.writeFileSync(path.join(dir, 'H.cls'), 'public class H extends Base { }');
  const base = (body) => fs.writeFileSync(path.join(dir, 'Base.cls'), `public virtual class Base { public void run() { go(); } protected virtual void go() { ${body} } }`);
  base("for (A__c r : (List<A__c>) Trigger.new) r.S__c = 'x';");
  assert.match(red('new H().run();')[0], /^CAUSE ApexClass:H writes A__c\.S__c last on insert/);
  base('');
  assert.match(red('new H().run();')[0], /^CAUSE Flow:F writes A__c\.S__c last on insert/);
});

test('a field red names no flow whose only write of the field is on a scheduled path', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tester-explain-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const to = '<connector><targetReference>Set</targetReference></connector>';
  const red = (paths) => {
    fs.writeFileSync(path.join(dir, 'F.flow-meta.xml'), `<Flow><recordUpdates><name>Set</name><inputAssignments><field>S__c</field></inputAssignments><inputReference>$Record</inputReference></recordUpdates><start>${paths}<object>A__c</object><recordTriggerType>Create</recordTriggerType><triggerType>RecordAfterSave</triggerType></start><status>Active</status></Flow>`);
    return explain({ failed: [{ ...assertRed('A__c', 'New', 'Done'), target: { recordId: 'a01x', field: 'S__c' } }], steps: [{ tool: 'sf_create_record', args: { objectApiName: 'A__c' } }], verify: { project: dir } });
  };
  assert.match(red(to)[0], /^CAUSE Flow:F writes A__c\.S__c last on insert/, 'control: the immediate path');
  assert.deepEqual(red(`<scheduledPaths><name>In_1_Day</name>${to}<offsetNumber>1</offsetNumber><offsetUnit>Days</offsetUnit><timeSource>RecordTriggerEvent</timeSource></scheduledPaths>`), ['NO CAUSE: searched 1']);
});

test('a field red names no after-save flow that assigns $Record and never updates it', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tester-explain-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const red = (rest = '', next = '') => {
    fs.writeFileSync(path.join(dir, 'F.flow-meta.xml'), `<Flow><assignments><name>Set</name><assignmentItems><assignToReference>$Record.S__c</assignToReference></assignmentItems>${next}</assignments>${rest}<start><connector><targetReference>Set</targetReference></connector><object>A__c</object><recordTriggerType>Create</recordTriggerType><triggerType>RecordAfterSave</triggerType></start><status>Active</status></Flow>`);
    return explain({ failed: [{ ...assertRed('A__c', 'New', 'Done'), target: { recordId: 'a01x', field: 'S__c' } }], steps: [{ tool: 'sf_create_record', args: { objectApiName: 'A__c' } }], verify: { project: dir } });
  };
  assert.match(red('<recordUpdates><name>Save</name><inputReference>$Record</inputReference></recordUpdates>', '<connector><targetReference>Save</targetReference></connector>')[0], /^CAUSE Flow:F writes A__c\.S__c last on insert/, 'control: the update after it');
  assert.deepEqual(red(), ['NO CAUSE: searched 0']);
});

test('two writers with no order, or a red that is not a field, names no cause', () => {
  const two = { failed: [{ ...assertRed('ScanCase50__c', 'A', 'B'), target: { recordId: 'a01x', field: 'Last__c' } }], steps: [{ tool: 'sf_create_record', args: { objectApiName: 'ScanCase50__c' } }], verify: { project: path.join(CASES, '50-same-14-flows-no-order') } };
  assert.deepEqual(explain(two), ['NO CAUSE: searched 2']);
  assert.equal(fieldWriter({ failed: [{ tool: 'sf_wait', expected: 'x', actual: null, pass: false }] }), undefined, 'not a field red: the family stays out');
  assert.equal(fieldWriter({ failed: [assertRed(undefined, 'New', 'Done')] }), undefined, 'no object, nothing to scan');
});

test('a field red says why it searched nothing: no project, or no create or edit before it', () => {
  const failed = [assertRed('ScanCase01__c', 'New', 'Done')];
  assert.deepEqual(explain({ failed, steps: [CREATE] }), ['NO CAUSE: searched 0', 'NOT SEARCHED: field writer: no project (no sf_verify_checks ran with one)']);
  assert.deepEqual(explain({ failed, steps: [{ tool: 'sf_open_record', args: { recordId: 'a01x' } }], verify: { project: ONE } }), ['NO CAUSE: searched 0', 'NOT SEARCHED: field writer: no create or edit in the steps, so the save is not known']);
});

test('a verify check file gives its project: the folder above it that holds sfdx-project.json', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explain-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(ONE, dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }] }));
  fs.mkdirSync(path.join(dir, 'checks'));
  const checksFile = path.join(dir, 'checks', 'access.json');
  assert.deepEqual(explain({ failed: [assertRed('ScanCase01__c', 'New', 'Done')], steps: [CREATE], verify: { checksFile } }), [`${FLOW}; observed: Status__c held "Done", expected "New" [predicted]`]);
});

test('sf_scenario end explains a red from the session\'s verify project, its create, and a save that did not hold', { timeout: 30_000 }, async (t) => {
  const client = new Client({ name: 'sf-ui-explain', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), '-r', path.join(__dirname, 'explain-stub.js'), path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError, body: JSON.parse(r.content[0].text) };
  };
  await call('sf_start', { org: 'stub' });
  const v = await call('sf_verify_checks', { org: 'stub', checks: [{}], project: ONE });
  assert.equal(v.body.verdict, 'green', JSON.stringify(v.body));
  await call('sf_scenario', { plan: [{ title: 'S', kind: 'positive' }, { title: 'A', kind: 'positive' }] });
  await call('sf_scenario', { start: 'S' });
  assert.equal((await call('sf_create_record', { objectApiName: 'ScanCase01__c' })).isError, undefined);
  assert.equal((await call('sf_save', {})).body.code, 'CREATE_UNCONFIRMED');
  const s = await call('sf_scenario', { end: 'S', result: 'FAIL', reason: 'Status did not hold' });
  assert.deepEqual([s.body.verdict, s.body.explain], ['FAIL', [`${FLOW}; observed: Status__c held "Done", expected "New" [predicted]`]], JSON.stringify(s.body));
  // A tester's PASS that a failed assert overrules is a FAIL whose cause comes after it; the earlier save is not this scenario's.
  await call('sf_scenario', { start: 'A' });
  await call('sf_create_record', { objectApiName: 'ScanCase01__c' });
  assert.equal((await call('sf_assert_field', { recordId: 'a01x', field: 'Status__c', expected: 'New' })).body.code, 'FIELD_VALUE_MISMATCH');
  const a = await call('sf_scenario', { end: 'A', result: 'PASS' });
  assert.deepEqual([a.body.verdict, a.body.overruled, a.body.explain], ['FAIL', true, [`${FLOW}; observed: Status__c held "Done", expected "New" [predicted]`]], JSON.stringify(a.body));  // A check whose retry passed is not a red: explain reads the last record per check, as the verdict does.
  await call('sf_scenario', { start: 'R' });
  await call('sf_create_record', { objectApiName: 'ScanCase01__c' });
  assert.equal((await call('sf_assert_field', { recordId: 'a0RETRY', field: 'Status__c', expected: 'New' })).body.code, 'FIELD_VALUE_MISMATCH');
  assert.equal((await call('sf_assert_field', { recordId: 'a0RETRY', field: 'Status__c', expected: 'New' })).isError, undefined);
  const r = await call('sf_scenario', { end: 'R', result: 'FAIL', reason: 'another step failed' });
  assert.deepEqual([r.body.verdict, r.body.explain], ['FAIL', ['NO CAUSE: searched 0']], JSON.stringify(r.body));
});

test('a replay red explains from the route\'s own verify step and the steps up to the one that failed', () => {
  const { failure } = require('../src/replay');
  const steps = [{ tool: 'sf_verify_checks', args: { checks: [{}], project: ONE } }, { tool: 'sf_create_record', args: { objectApiName: 'ScanCase01__c' } }, { tool: 'sf_save', args: {} }, { tool: 'sf_edit_record', args: {} }];
  const red = JSON.stringify({ code: 'ROUTE_STEP_FAILED', message: 'x', evidence: { failedAt: 2, tool: 'sf_save', code: 'CREATE_UNCONFIRMED', error: 'it does not hold Status__c', evidence: unheld('CREATE_UNCONFIRMED', 'ScanCase01__c').evidence } });
  assert.deepEqual(failure(red, steps).explain, [`${FLOW}; observed: Status__c held "Done", expected "New" [predicted]`], 'the edit after the failed step is not the save');
  assert.deepEqual(failure(red, steps.slice(1)).explain, ['NO CAUSE: searched 0', 'NOT SEARCHED: field writer: no project (no sf_verify_checks ran with one)']);
});

// The writer runs on the save the red follows, so a field of any other record has no cause in it.
const REC_A = '001000000000001AAA';
const REC_B = '001000000000002AAA';
const checkOf = (recordId) => ({ tool: 'sf_assert_field', args: { recordId, field: 'Status__c', expected: 'New' } });
// A route's red at its last step, a check of Status__c on a ScanCase01__c record: what explain says.
const routeRed = (project, ...steps) => require('../src/replay').failure(JSON.stringify({ code: 'ROUTE_STEP_FAILED', message: 'x', evidence: { failedAt: steps.length, tool: 'sf_assert_field', code: 'FIELD_VALUE_MISMATCH', error: 'x', evidence: { expected: 'New', api: 'Done', apiDisplay: 'Done', ui: 'Done', object: 'ScanCase01__c' } } }),
  [{ tool: 'sf_verify_checks', args: { checks: [{}], project } }, ...steps]).explain;
const elsewhere = (why) => ['NO CAUSE: searched 0', `NOT SEARCHED: field writer: the save was ${why}`];

test('a create names a writer only for its own object, and only for the record it made', () => {
  const create = (objectApiName) => [{ tool: 'sf_create_record', args: { objectApiName } }, { tool: 'sf_save', args: {} }];
  const caused = [`${FLOW}; observed: Status__c held "Done", expected "New" [predicted]`];
  assert.deepEqual(routeRed(ONE, ...create('Contact'), checkOf(REC_A)), elsewhere('on Contact, not ScanCase01__c'), 'another object');
  assert.deepEqual(routeRed(ONE, ...create('ScanCase01__c'), checkOf(REC_A)), elsewhere(`not on ScanCase01__c ${REC_A}`), 'another record of the object');
  assert.deepEqual(routeRed(ONE, ...create('scancase01__c'), checkOf('{{step2.recordId}}')), caused, 'control: the record the create made');
  // A scenario's steps hold the id the save returned.
  const live = (id) => explain({ failed: [{ ...assertRed('ScanCase01__c', 'New', 'Done'), target: { recordId: id, field: 'Status__c' } }], steps: [CREATE, { tool: 'sf_save', args: {}, recordId: REC_A }], verify: { project: ONE } });
  assert.deepEqual([live(REC_B), live(REC_A)], [elsewhere(`not on ScanCase01__c ${REC_B}`), caused], 'the id the save returned');
});

test('an edit names a writer only for the record it was on', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tester-explain-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(ONE, dir, { recursive: true });
  const flow = path.join(dir, 'force-app/main/default/flows/ScanCase01_After_Flow.flow-meta.xml');
  fs.writeFileSync(flow, fs.readFileSync(flow, 'utf8').replace('<recordTriggerType>Create</recordTriggerType>', '<recordTriggerType>CreateAndUpdate</recordTriggerType>'));
  const caused = [`${FLOW.replace('on insert', 'on update')}; observed: Status__c held "Done", expected "New" [predicted]`];
  for (const tool of ['sf_edit_record', 'sf_edit_inline']) {
    const edit = [{ tool, args: { recordId: REC_A } }, { tool: 'sf_save', args: {} }];
    assert.deepEqual(routeRed(dir, ...edit, checkOf(REC_B)), elsewhere(`not on ScanCase01__c ${REC_B}`), tool);
    assert.deepEqual(routeRed(dir, ...edit, checkOf(REC_A.slice(0, 15))), caused, `control: the same record by its 15 characters, ${tool}`);
    assert.deepEqual(routeRed(dir, ...edit, checkOf('{{step2.recordId}}')), caused, `control: the same record by its save, as a saved route names it, ${tool}`);
  }
});

test('a create or an edit that sf_cancel closed is no save: the form before it is', () => {
  const [create, edit, save, cancel] = [['sf_create_record', { objectApiName: 'ScanCase01__c' }], ['sf_edit_record', { recordId: REC_A }], ['sf_save', {}], ['sf_cancel', {}]].map(([tool, args]) => ({ tool, args }));
  const caused = [`${FLOW}; observed: Status__c held "Done", expected "New" [predicted]`];
  const none = ['NO CAUSE: searched 0'];
  const run = (...steps) => explain({ failed: [{ ...assertRed('ScanCase01__c', 'New', 'Done'), target: { recordId: REC_A, field: 'Status__c' } }], steps: steps.map((x) => (x === save ? { ...x, recordId: REC_A } : x)), verify: { project: ONE } });
  assert.deepEqual(run(create, save, edit, cancel), caused, 'the flow runs on create only');
  assert.deepEqual(run(create, save, edit, cancel, { ...edit, tool: 'sf_edit_inline' }, cancel), caused, 'two cancelled edits');
  assert.deepEqual(run(create, save, edit, save), none, 'control: the edit saved');
  assert.deepEqual(run(create, save, edit, save, cancel), none, 'control: a cancel after the save closed another form');
  assert.deepEqual(run(create, cancel), [...none, 'NOT SEARCHED: field writer: no create or edit in the steps, so the save is not known'], 'nothing was saved');
});

// A cancel says that nothing was saved only when nothing tried: the record may hold what the failed save, or a click, wrote.
test('a form cancelled after a try to save it is not ruled out, and the form before it names no cause', () => {
  const [create, edit, save, cancel] = [['sf_create_record', { objectApiName: 'ScanCase01__c' }], ['sf_edit_record', { recordId: REC_A }], ['sf_save', {}], ['sf_cancel', {}]].map(([tool, args]) => ({ tool, args }));
  const run = (...steps) => explain({ failed: [{ ...assertRed('ScanCase01__c', 'New', 'Done'), target: { recordId: REC_A, field: 'Status__c' } }], steps, verify: { project: ONE } });
  const made = [create, { ...save, recordId: REC_A }];
  const unsure = ['NO CAUSE: searched 0', 'NOT SEARCHED: field writer: a form was cancelled after a try to save it, so the last save is not known'];
  assert.match(run(...made, edit, cancel)[0], /^CAUSE /, 'control: nothing tried to save the edit');
  assert.deepEqual(run(...made, { ...edit, tried: true }, cancel), unsure, 'a save that threw leaves no step');
  // A save that was refused wrote nothing, whether the form was cancelled then or left open.
  for (const refused of ['was blocked', 'met a conflict', 'met a duplicate alert']) for (const end of [[cancel], []]) assert.match(run(...made, edit, { ...save, refused }, ...end)[0], /^CAUSE /, `${refused}, ${end.length ? 'cancelled' : 'left open'}`);
  assert.deepEqual(run(...made, edit, { ...save, refused: 'met a conflict' }, { tool: 'sf_click', args: { name: 'Save', inModal: true } }, cancel), unsure, 'the click answered the conflict');
  assert.match(run(create, { ...save, recordId: REC_A, refused: 'changed nothing' }, cancel)[0], /^CAUSE /, 'a save that changed nothing ended its form: the cancel closed another');
  for (const x of [{ tool: 'sf_click', args: { role: 'tab', name: 'Details' } }, { tool: 'sf_press', args: { key: 'Tab' } }, { tool: 'sf_press', args: { key: 'Escape' } }]) assert.match(run(...made, edit, x, cancel)[0], /^CAUSE /, `${JSON.stringify(x)} cannot save`);
  assert.deepEqual(run(...made, edit, { tool: 'sf_click', args: { name: 'Save' } }, cancel), unsure, 'a click can save a form');
  assert.deepEqual(run(...made, edit, { tool: 'sf_press', args: { key: 'Enter' } }, cancel), unsure, 'a key can save a form');
  assert.deepEqual(run({ ...create, tried: true }, cancel), unsure, 'no other form');
});

test('sf_scenario end names no cause from an earlier form when the last one was cancelled after a save that failed', { timeout: 30_000 }, async (t) => {
  const client = new Client({ name: 'sf-ui-explain-cancel', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), '-r', path.join(__dirname, 'explain-stub.js'), path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (name, args) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  await call('sf_start', { org: 'stub' });
  await call('sf_verify_checks', { org: 'stub', checks: [{}], project: ONE });
  await call('sf_scenario', { plan: [{ title: 'S', kind: 'positive' }, { title: 'C', kind: 'positive' }, { title: 'D', kind: 'positive' }] });
  const end = async (title, ...saves) => {
    await call('sf_scenario', { start: title });
    await call('sf_create_record', { objectApiName: 'ScanCase01__c' });
    await call('sf_create_record', { objectApiName: saves[0] === 'FORM_COVERED' ? 'Covered__c' : 'ScanCase01__c' });
    for (const code of saves) assert.equal((await call('sf_save', {})).code, code);
    await call('sf_cancel', {});
    await call('sf_assert_field', { recordId: 'a01x', field: 'Status__c', expected: 'Open' });
    return (await call('sf_scenario', { end: title, result: 'FAIL', reason: 'x' })).explain.filter((l) => /expected "Open"|try to save/.test(l));
  };
  assert.deepEqual(await end('S', 'CREATE_UNCONFIRMED'), ['NOT SEARCHED: field writer: a form was cancelled after a try to save it, so the last save is not known']);
  assert.match((await end('C'))[0], /^CAUSE /, 'control: no save');
  // The save of a form under a dialog pressed nothing, so the create before it is still the last save.
  assert.match((await end('D', 'FORM_COVERED'))[0], /^CAUSE /, 'a covered form that nothing pressed');
});

test('a save that did not hold is read on its own object and event, whatever form came after it', () => {
  const after = [{ tool: 'sf_edit_record', args: { recordId: REC_B } }];
  assert.deepEqual(explain({ failed: [unheld('CREATE_UNCONFIRMED', 'ScanCase01__c')], steps: after, verify: { project: ONE } }), [`${FLOW}; observed: Status__c held "Done", expected "New" [predicted]`], 'the create that failed');
  assert.deepEqual(explain({ failed: [unheld('SAVE_UNCONFIRMED', 'ScanCase01__c')], steps: [CREATE], verify: { project: ONE } }), ['NO CAUSE: searched 0'], 'an edit that failed, and the flow runs on create only');
});

test('sf_scenario end names no writer for a field of a record the scenario\'s save was not on', { timeout: 30_000 }, async (t) => {
  const client = new Client({ name: 'sf-ui-explain', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), '-r', path.join(__dirname, 'explain-stub.js'), path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (name, args) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  await call('sf_start', { org: 'stub' });
  await call('sf_verify_checks', { org: 'stub', checks: [{}], project: ONE });
  await call('sf_scenario', { plan: [{ title: 'O', kind: 'positive' }, { title: 'S', kind: 'positive' }] });
  const run = async (title, objectApiName, ...save) => {
    await call('sf_scenario', { start: title });
    await call('sf_create_record', { objectApiName });
    for (const name of save) assert.equal((await call(name, {})).outcome, 'saved');
    assert.equal((await call('sf_assert_field', { recordId: 'a01x', field: 'Status__c', expected: 'New' })).code, 'FIELD_VALUE_MISMATCH');
    return (await call('sf_scenario', { end: title, result: 'PASS' })).explain;
  };
  assert.deepEqual(await run('O', 'Same__c', 'sf_save'), elsewhere('on Same__c, not ScanCase01__c'));
  assert.deepEqual(await run('S', 'ScanCase01__c'), [`${FLOW}; observed: Status__c held "Done", expected "New" [predicted]`], 'control: the object the form was opened on');
});

// 1b: a blocked save whose shown message is exactly one active org validation rule's.
const { saveBlocked } = require('../src/explain/blocked');
const RULES = [{ name: 'Amount_Positive', field: 'Amount__c', message: 'Amount must be positive' }, { name: 'Close_Date', field: null, message: 'Close date is past' }];
const block = (...pageErrors) => ({ object: 'Opp__c', fieldErrors: [], pageErrors });
const RULE = 'CAUSE validation rule Opp__c.Amount_Positive blocks the save (org; shown on Amount__c); observed: "Amount must be positive" [predicted]';

test('a blocked save names the one org rule whose message it shows, once, and no rule for none or two', () => {
  const blocked = [{ object: 'Opp__c', fieldErrors: [{ apiName: 'Amount__c', message: 'Amount must be positive ' }], pageErrors: ['Amount must be positive'] }];
  assert.deepEqual(explain({ blocked, rules: { Opp__c: RULES } }), [RULE], 'a field and the page showing one message is one cause');
  assert.deepEqual(explain({ blocked: [block('Amount must be')], rules: { Opp__c: RULES } }), ['NO CAUSE: searched 2'], 'part of a message is no match');
  assert.deepEqual(explain({ blocked: [block('Amount must be positive')], rules: { Opp__c: [...RULES, { name: 'Twin', field: null, message: 'Amount must be positive' }] } }), ['NO CAUSE: searched 3'], 'two rules share it');
  assert.deepEqual(explain({ blocked: [block('Amount must be positive')], rules: { Opp__c: 'not read: refused' } }), ['NO CAUSE: searched 0', 'NOT SEARCHED: save blocked: Opp__c validation rules not read: refused']);
  assert.equal(saveBlocked({}), undefined, 'no blocked save: the family stays out');
});

test('sf_scenario end explains a blocked save on a FAIL from the org rules, and a negative scenario\'s expected block not at all', { timeout: 30_000 }, async (t) => {
  const client = new Client({ name: 'sf-ui-explain-blocked', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), '-r', path.join(__dirname, 'explain-stub.js'), path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError, body: JSON.parse(r.content[0].text) };
  };
  await call('sf_start', { org: 'stub' });
  // A block before any scenario is the tester's to read, not a scenario's red.
  await call('sf_create_record', { objectApiName: 'Blocked__c' });
  assert.equal((await call('sf_save', {})).body.outcome, 'blocked');
  await call('sf_scenario', { plan: [{ title: 'P', kind: 'positive' }, { title: 'N', kind: 'negative' }, { title: 'U', kind: 'positive' }, { title: 'R', kind: 'positive' }] });
  const blocked = async (title, objectApiName, result) => {
    await call('sf_scenario', { start: title });
    await call('sf_create_record', { objectApiName });
    assert.equal((await call('sf_save', {})).body.outcome, 'blocked');
    return (await call('sf_scenario', { end: title, result, ...(result === 'FAIL' && { reason: 'the save was blocked' }) })).body;
  };
  const p = await blocked('P', 'Blocked__c', 'FAIL');
  assert.deepEqual([p.verdict, p.explain], ['FAIL', ['CAUSE validation rule Blocked__c.Amount_Positive blocks the save (org; shown on Amount__c); observed: "Amount must be positive" [predicted]']], JSON.stringify(p));
  const n = await blocked('N', 'Blocked__c', 'PASS');
  assert.deepEqual([n.verdict, 'explain' in n], ['PASS', false], JSON.stringify(n));
  const u = await blocked('U', 'Unread__c', 'FAIL');
  assert.deepEqual(u.explain, ['NO CAUSE: searched 0', 'NOT SEARCHED: save blocked: Unread__c validation rules not read: API_ERROR: stub: tooling refused'], JSON.stringify(u));
  // A block the same form then saved past is resolved: it is no cause of a later red.
  await call('sf_scenario', { start: 'R' });
  await call('sf_create_record', { objectApiName: 'Retry__c' });
  assert.equal((await call('sf_save', {})).body.outcome, 'blocked');
  assert.equal((await call('sf_save', {})).body.outcome, 'saved');
  const r = (await call('sf_scenario', { end: 'R', result: 'FAIL', reason: 'red' })).body;
  assert.deepEqual(r.explain, ['NO CAUSE: searched 0'], JSON.stringify(r));
});

test('a save that is blocked or in conflict fails its route step, and explain still names the rule that blocked it', { timeout: 30_000 }, async (t) => {
  const client = new Client({ name: 'sf-ui-route-save', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), '-r', path.join(__dirname, 'explain-stub.js'), path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError, body: JSON.parse(r.content[0].text) };
  };
  await call('sf_start', { org: 'stub' });
  await call('sf_scenario', { plan: [{ title: 'B', kind: 'positive' }] });
  await call('sf_scenario', { start: 'B' });
  // The last step passes whatever the save did, as an assert does on a record that already holds the final value.
  const after = { tool: 'sf_api', args: { path: '/list' } };
  const route = (objectApiName) => call('sf_run_route', { steps: [{ tool: 'sf_create_record', args: { objectApiName } }, { tool: 'sf_save', args: {} }, after] });
  const { code, evidence } = (await route('Blocked__c')).body;
  assert.deepEqual([code, evidence.failedAt, evidence.tool, evidence.code, evidence.error], ['ROUTE_STEP_FAILED', 1, 'sf_save', 'SAVE_BLOCKED', 'SAVE_BLOCKED: nothing was saved: Amount: Amount must be positive; Amount must be positive'], JSON.stringify(evidence));
  assert.deepEqual([evidence.evidence.outcome, evidence.evidence.fieldErrors[0].apiName, evidence.done.length], ['blocked', 'Amount__c', 1]);
  const end = (await call('sf_scenario', { end: 'B', result: 'FAIL', reason: 'the save was blocked' })).body;
  assert.deepEqual(end.explain, ['CAUSE validation rule Blocked__c.Amount_Positive blocks the save (org; shown on Amount__c); observed: "Amount must be positive" [predicted]'], JSON.stringify(end));
  const conflict = (await route('Conflict__c')).body;
  assert.deepEqual([conflict.code, conflict.evidence.code, conflict.evidence.evidence.snapshot], ['ROUTE_STEP_FAILED', 'SAVE_CONFLICT', 'Choose values to keep'], JSON.stringify(conflict));
  // Controls: a direct save still answers with its block, and a route whose save saves goes on.
  await call('sf_create_record', { objectApiName: 'Retry__c' });
  const direct = await call('sf_save', {});
  assert.deepEqual([direct.isError, direct.body.outcome], [undefined, 'blocked'], JSON.stringify(direct.body));
  const saved = await call('sf_run_route', { steps: [{ tool: 'sf_save', args: {} }, after] });
  assert.deepEqual([saved.isError, saved.body.steps?.length], [undefined, 2], JSON.stringify(saved.body));
});

test('a save that changes no value fails its route step, and a direct save says so and does not fail', { timeout: 30_000 }, async (t) => {
  const client = new Client({ name: 'sf-ui-route-same', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), '-r', path.join(__dirname, 'explain-stub.js'), path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError, body: JSON.parse(r.content[0].text) };
  };
  await call('sf_start', { org: 'toasts' });
  const open = { tool: 'sf_create_record', args: { objectApiName: 'Same__c' } };
  const route = (...between) => call('sf_run_route', { steps: [open, ...between, { tool: 'sf_save', args: {} }, { tool: 'sf_api', args: { path: '/list' } }] });
  const { code, evidence } = (await route()).body;
  assert.deepEqual([code, evidence.failedAt, evidence.code, evidence.error], ['ROUTE_STEP_FAILED', 1, 'SAVE_UNCHANGED', 'SAVE_UNCHANGED: the record already held every value set (Amount__c), so this save proves nothing'], JSON.stringify(evidence));
  assert.deepEqual([evidence.evidence.recordId, evidence.done.length], ['a0SAME', 1]);
  // A click or a key on the open form can change a box the form does not track, so the save is not called unchanged.
  for (const step of [{ tool: 'sf_click', args: { name: 'Done' } }, { tool: 'sf_drag', args: { name: 'Done', by: { x: 1 } } }, { tool: 'sf_press', args: { key: 'Space' } }]) {
    const r = await route(step);
    assert.deepEqual([r.isError, r.body.steps?.length], [undefined, 4], JSON.stringify(r.body));
  }
  assert.equal((await route({ tool: 'sf_press', args: { key: 'Shift+Tab' } })).body.evidence?.code, 'SAVE_UNCHANGED', 'control: Tab only moves the focus');
  await call('sf_create_record', open.args);
  const direct = await call('sf_save', {});
  assert.deepEqual([direct.isError, direct.body.outcome, direct.body.unchanged], [undefined, 'saved', ['Amount__c']], JSON.stringify(direct.body));
});

// 1b: a save blocked for a required field, traced by a pageRequired check of that field as the persona.
const { requiredField } = require('../src/explain/required');
const req = (line, extra) => ({ object: 'Req__c', field: 'Amount__c', message: 'Complete this field.', profile: 'Standard User', line, ...extra });

test('a required-field block names where the persona\'s form requires it, or that the form does not show it', () => {
  const pass = 'PASS explain0 Amount__c (layout L from org: required; readable from granted by: S (org)) [predicted]';
  assert.deepEqual(requiredField({ required: [req(pass)] }).causes, ['Req__c.Amount__c is required for profile Standard User (layout L from org: required; readable from granted by: S (org)); observed: "Complete this field."']);
  const byPage = { message: 'These required fields must be completed: Amount' };
  assert.deepEqual(requiredField({ required: [req('FAIL explain0 Amount__c not on layout L (layout L from branch file) [predicted]', byPage)] }).causes, ['Req__c.Amount__c is required but not on layout L, the form profile Standard User gets (layout L from branch file); observed: "These required fields must be completed: Amount"']);
  // Any other FAIL (the form does not require it, the persona cannot read it) is no cause, and explain says what verify said.
  assert.deepEqual(requiredField({ required: [req('FAIL explain0 Amount__c required is false, the requirement says true (layout L from org: edit) [predicted]')] }), { causes: ['NOT SEARCHED: required field: Req__c.Amount__c: FAIL explain0 Amount__c required is false, the requirement says true (layout L from org: edit) [predicted]'], searched: 1 });
  assert.deepEqual(explain({ required: [req('FAIL explain0 Amount__c cannot read Amount__c (layout L from org: required) [predicted]')] }), ['NO CAUSE: searched 1', 'NOT SEARCHED: required field: Req__c.Amount__c: FAIL explain0 Amount__c cannot read Amount__c (layout L from org: required) [predicted]']);
  assert.deepEqual(explain({ required: [req('ERROR explain0 Amount__c name a recordType: Req__c has record types')] }), ['NO CAUSE: searched 1', 'NOT SEARCHED: required field: Req__c.Amount__c: ERROR explain0 Amount__c name a recordType: Req__c has record types']);
  assert.deepEqual(explain({ required: [{ object: 'Req__c', unread: 'no project (no sf_verify_checks ran with one)' }] }), ['NO CAUSE: searched 0', 'NOT SEARCHED: required field: Req__c: no project (no sf_verify_checks ran with one)']);
});

// A Dynamic Forms page can hold a field that the layout does not, so the form the save was on wins over the layout read.
const NOT_ON = 'FAIL explain0 Amount__c not on layout L (layout L from org) [predicted]';
const onForm = ['NO CAUSE: searched 1', `NOT SEARCHED: required field: Req__c.Amount__c: the form of the blocked save has this field, so the layout is not the cause: ${NOT_ON}`];
const PAGE_SAYS = 'These required fields must be completed: Amount';
const blockOf = (over) => ({ object: 'Req__c', fieldErrors: [], pageErrors: [PAGE_SAYS], form: { model: { fields: [{ apiName: 'Other__c' }] } }, ...over });

test('a field with an error on the form is never "not on layout"', () => {
  assert.deepEqual(explain({ required: [req(NOT_ON)], blocked: [{ object: 'Req__c', fieldErrors: [{ apiName: 'Amount__c', message: 'Complete this field.' }] }], rules: { Req__c: [] } }), onForm);
});

test('a field that only the page names is never "not on layout" when the form has it, and is when no form of that object does', () => {
  const lines = (...blocked) => explain({ required: [req(NOT_ON, { message: PAGE_SAYS })], blocked, rules: { Req__c: [], Other__c: [] } });
  const has = { model: { fields: [{ apiName: 'Amount__c' }] } };
  assert.deepEqual(lines(blockOf({ form: has })), onForm);
  const caused = [`CAUSE Req__c.Amount__c is required but not on layout L, the form profile Standard User gets (layout L from org); observed: "${PAGE_SAYS}" [predicted]`];
  assert.deepEqual(lines(blockOf()), caused, 'the form does not have it');
  assert.deepEqual(lines(blockOf(), { object: 'Other__c', fieldErrors: [{ apiName: 'Amount__c', message: 'Complete this field.' }], form: has }), caused, 'a field of the same name on another object');
});

test('a page\'s required message names a field by its label, and a label two fields share names none', async (t) => {
  const { requiredOf } = require('../src/explain/gather');
  t.mock.method(require('../src/api'), 'call', async () => ({ fields: { A__c: { apiName: 'A__c', label: 'Amount' }, B__c: { apiName: 'B__c', label: 'Twin' }, C__c: { apiName: 'C__c', label: 'Twin' } } }));
  const got = await requiredOf({}, { object: 'X__c', fieldErrors: [{ apiName: 'A__c', message: 'Complete this field.' }, { apiName: 'D__c', message: 'Too big' }], pageErrors: ['These required fields must be completed: Amount, Twin'] });
  assert.deepEqual(got, [{ object: 'X__c', field: 'A__c', message: 'Complete this field.' }], 'Amount once, by its apiName; Twin names two fields; Too big is no required message');
});

test('sf_scenario end traces a required-field block with a pageRequired check as the session\'s persona and project', { timeout: 30_000 }, async (t) => {
  const client = new Client({ name: 'sf-ui-explain-required', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), '-r', path.join(__dirname, 'explain-stub.js'), path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError, body: JSON.parse(r.content[0].text) };
  };
  await call('sf_start', { org: 'stub' });
  await call('sf_scenario', { plan: [{ title: 'R', kind: 'positive' }, { title: 'V', kind: 'positive' }, { title: 'P', kind: 'positive' }] });
  const red = async (title, objectApiName = 'Req__c') => {
    await call('sf_scenario', { start: title });
    await call('sf_create_record', { objectApiName });
    assert.equal((await call('sf_save', {})).body.outcome, 'blocked');
    return (await call('sf_scenario', { end: title, result: 'FAIL', reason: 'blocked' })).body;
  };
  const before = await red('R');
  assert.deepEqual(before.explain, ['NO CAUSE: searched 2', 'NOT SEARCHED: required field: Req__c.Amount__c: no project (no sf_verify_checks ran with one)', 'NOT SEARCHED: required field: Req__c.Hidden__c: no project (no sf_verify_checks ran with one)'], JSON.stringify(before));
  await call('sf_verify_checks', { org: 'stub', checks: [{}], project: ONE });
  const after = await red('V');
  assert.deepEqual(after.explain, [
    'CAUSE Req__c.Amount__c is required for profile Standard User (layout Req Layout from org: required; as Standard User [Sales] in 01-flow-overwrites-trigger (org)); observed: "Complete this field." [predicted]',
    'CAUSE Req__c.Hidden__c is required but not on layout Req Layout, the form profile Standard User gets (layout Req Layout from org; as Standard User [Sales] in 01-flow-overwrites-trigger); observed: "These required fields must be completed: Hidden Field" [predicted]',
  ], JSON.stringify(after));
  // ReqPage__c: its form has both fields, and the layout neither.
  const shown = await red('P', 'ReqPage__c');
  const none = (f, i) => `NOT SEARCHED: required field: ReqPage__c.${f}: the form of the blocked save has this field, so the layout is not the cause: FAIL explain${i} ${f} not on layout Req Layout (layout Req Layout from org; as Standard User [Sales] in 01-flow-overwrites-trigger) [predicted]`;
  assert.deepEqual(shown.explain, ['NO CAUSE: searched 4', none('Amount__c', 0), none('Hidden__c', 1)], JSON.stringify(shown));
});

test('sf_start explain: false leaves a FAIL unexplained, a restart on the same org keeps it, and explain: true brings it back', { timeout: 30_000 }, async (t) => {
  const client = new Client({ name: 'sf-ui-explain-off', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), '-r', path.join(__dirname, 'explain-stub.js'), path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError, body: JSON.parse(r.content[0].text) };
  };
  const fail = async (title) => {
    await call('sf_scenario', { plan: [{ title, kind: 'positive' }], start: title });
    return (await call('sf_scenario', { end: title, result: 'FAIL', reason: 'red' })).body;
  };
  const off = await call('sf_start', { org: 'stub', explain: false });
  assert.equal(off.body.explain, false, JSON.stringify(off.body));
  assert.deepEqual([(await fail('A')).verdict, 'explain' in (await fail('B'))], ['FAIL', false]);
  const kept = await call('sf_start', { org: 'stub' });
  assert.equal(kept.body.explain, false, 'a restart on the same org keeps it off');
  assert.equal('explain' in (await fail('C')), false);
  const on = await call('sf_start', { org: 'stub', explain: true });
  assert.equal('explain' in on.body, false, 'on is the default, so the result does not say it');
  assert.deepEqual((await fail('D')).explain, ['NO CAUSE: searched 0']);
});

// 2: an api/ui split, read again after a reload and reported as observed, never as a cause.
const { SfUiError } = require('../src/errors');
const REC = 'a01000000000001AAA';
const splitRed = (ui, extra) => ({ tool: 'sf_assert_field', oracle: 'both', target: { recordId: REC, field: 'Stage__c' }, expected: 'Won', actual: { api: 'Won', apiDisplay: 'Won', ui }, pass: false, object: 'Opp__c', ...extra });

test('an api/ui split is STALE or NOT STALE after a reload, and neither is a cause', () => {
  assert.deepEqual(explain({ splits: [{ object: 'Opp__c', field: 'Stage__c', ui: 'Open', api: 'Won', after: 'Won' }] }), ['NO CAUSE: searched 1', 'STALE: Opp__c.Stage__c showed "Open" until a reload, then "Won" as the record holds [verified]']);
  assert.deepEqual(explain({ splits: [{ object: 'Opp__c', field: 'Stage__c', ui: 'Open', api: 'Won', after: 'Open', still: true }] }), ['NO CAUSE: searched 1', 'NOT STALE: Opp__c.Stage__c still shows "Open" after a reload while the record holds "Won" [verified]']);
  assert.deepEqual(explain({ splits: [{ object: 'Opp__c', field: 'Stage__c', unread: 'a dialog is open' }] }), ['NO CAUSE: searched 0', 'NOT SEARCHED: api/ui split: Opp__c.Stage__c: a dialog is open']);
  const found = () => ({ causes: ['rule R'], searched: 1 });
  assert.deepEqual(explain({ splits: [{ object: 'O', field: 'F', ui: 'a', api: 'b', after: 'b' }] }, [require('../src/explain/split').apiUiSplit, found]), ['STALE: O.F showed "a" until a reload, then "b" as the record holds [verified]', 'CAUSE rule R [predicted]'], 'a CAUSE line drops NO CAUSE');
});

// The check itself, on an org whose layout requires Amount__c, in a project that holds a Dynamic Forms page of the object.
test('explain names a field the layout or its definition requires beside a Dynamic Forms page, by the form the session saw', { timeout: 30_000 }, async (t) => {
  const { gather } = require('../src/explain/gather');
  const access = require('../src/access');
  const verify = require('../src/verify');
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-explain-dyn-'));
  t.after(() => fs.rmSync(project, { recursive: true }));
  fs.writeFileSync(path.join(project, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'app' }], sourceApiVersion: '66.0' }));
  fs.mkdirSync(path.join(project, 'app/flexipages'), { recursive: true });
  fs.writeFileSync(path.join(project, 'app/flexipages/Req_Page.flexipage-meta.xml'), '<FlexiPage><flexiPageRegions><itemInstances><fieldInstance><fieldItem>Record.Amount__c</fieldItem></fieldInstance></itemInstances></flexiPageRegions><sobjectType>Req__c</sobjectType><type>RecordPage</type></FlexiPage>');
  const rows = (q, own, on) => (/FROM CustomObject/.test(q) ? [{ Id: '01I' }] : /FROM ProfileLayout/.test(q) ? [{ LayoutId: '00h', Layout: { Name: 'L' }, RecordTypeId: null }]
    : /FROM Layout/.test(q) ? [{ Metadata: { layoutSections: [{ layoutColumns: [{ layoutItems: on ? [{ field: 'Amount__c', behavior: own ? 'Edit' : 'Required' }] : [] }] }] } }] : assert.fail(q));
  const saved = async (source, { own = false, on = true, fields = [{ apiName: 'Amount__c' }] } = {}) => {
    api = { PINNED_VERSION: '66.0', call: async (s, p) => (p.startsWith('/sobjects/') ? { name: 'Req__c', fields: [{ name: 'Amount__c', permissionable: false, nillable: !own, createable: true, defaultedOnCreate: false }] } : { records: rows(decodeURIComponent(p), own, on) }) };
    const blocked = [].concat(source).map((x) => ({ object: 'Req__c', fieldErrors: [{ apiName: 'Amount__c', message: 'Complete this field.' }], form: { model: { source: x, fields } } }));
    const { required } = await gather({}, blocked, { org: 'o', verify: { project } });
    return requiredField({ required, blocked: blocked.map((b) => ({ ...b, fieldErrors: [] })) }).causes[0];
  };
  const { run } = access;
  let api;
  t.mock.method(access, 'run', (a, given) => run(a, { ...given, main: (x, o) => verify.main(x, { ...o, api, connect: async () => ({ orgApiVersion: '67.0' }) }) }));
  t.mock.method(require('../src/discover'), 'objectContext', async () => ({ onSave: { validationRules: [] } }));
  // The user was on the form, so no grant of the set is read: rows() fails on that query.
  t.mock.method(require('../src/validity'), 'personaOf', async () => ({ profile: 'P', permissionSets: ['Grp'] }));
  assert.match(await saved('pageLayout'), /^Req__c\.Amount__c is required for profile P \(layout L from org: Required/);
  assert.match(await saved('pageLayout', { on: false, fields: [] }), /^Req__c\.Amount__c is required but not on layout L/);
  assert.match(await saved('dynamicForms', { own: true }), /^Req__c\.Amount__c is required for profile P \(layout L from org: Edit; field required true from org/);
  assert.match(await saved(['pageLayout', 'dynamicForms']), /^NOT SEARCHED: /, 'one of two blocked forms was the page, so the layout does not decide');
  // On the page itself the layout is no cause, and the line asks for no page or app, which its reader cannot give.
  for (const line of [await saved('dynamicForms'), await saved('dynamicForms', { on: false, fields: [] })]) {
    assert.match(line, /^NOT SEARCHED: required field: Req__c\.Amount__c: .*Req_Page/);
    assert.doesNotMatch(line, /give /);
  }
  // The definition decides on that page also for a field that the layout does not hold.
  assert.match(await saved('dynamicForms', { own: true, on: false, fields: [] }), /^Req__c\.Amount__c is required for profile P \(field required true from org/);
  // Only the org holds the page: the form the session saw still says that the layout is no cause.
  fs.rmSync(path.join(project, 'app/flexipages'), { recursive: true });
  for (const line of [await saved('dynamicForms'), await saved('dynamicForms', { on: false, fields: [] })]) assert.match(line, /^NOT SEARCHED: required field: Req__c\.Amount__c: NEEDS BROWSER .*Dynamic Forms page/);
  assert.match(await saved('dynamicForms', { own: true }), /^Req__c\.Amount__c is required for profile P /);
  assert.match(await saved('pageLayout'), /^Req__c\.Amount__c is required for profile P \(layout L from org: Required/);
});

test('gather marks a required-field check that did not run, or could not be read, as not searched, per asking object', async (t) => {
  const { gather } = require('../src/explain/gather');
  t.mock.method(require('../src/discover'), 'objectContext', async () => ({ onSave: { validationRules: [] } }));
  t.mock.method(require('../src/validity'), 'personaOf', async () => ({ profile: 'P', permissionSets: [] }));
  t.mock.method(require('../src/access'), 'run', async () => ({ lines: [], verdict: 'ERROR', problems: ['NOT_ADMIN_ALIAS'] }));
  const blocked = [{ object: 'Req__c', fieldErrors: [{ apiName: 'Amount__c', message: 'Complete this field.' }] }];
  const { required } = await gather({}, blocked, { org: 'o', verify: { project: '/p' } });
  assert.deepEqual(required, [{ object: 'Req__c', field: 'Amount__c', message: 'Complete this field.', unread: 'not run: NOT_ADMIN_ALIAS' }]);

  // A check verify hands to the page did run: its own line says why it gave no answer.
  const handed = 'NEEDS BROWSER explain0 Amount__c Whole__c is required, which does not say whether its part Amount__c is: only the rendered page answers (layout L from org: Required)';
  t.mock.method(require('../src/access'), 'run', async () => ({ lines: [handed], verdict: 'green' }));
  const page = (await gather({}, blocked, { org: 'o', verify: { project: '/p' } })).required;
  assert.equal(page[0].line, handed);
  assert.deepEqual(requiredField({ required: page }).causes, [`NOT SEARCHED: required field: Req__c.Amount__c: ${handed}`]);

  // A read that throws names every object that asked for required fields, not the first block's.
  t.mock.method(require('../src/validity'), 'personaOf', async () => { throw new Error('VIEWER_UNKNOWN'); });
  const two = await gather({}, [{ object: 'Account', pageErrors: ['Rule says no'] }, ...blocked], { org: 'o', verify: { project: '/p' } });
  assert.deepEqual(two.required, [{ object: 'Req__c', unread: 'required fields not read: VIEWER_UNKNOWN' }]);
});

test('gather reloads a split only on its record page with no form or dialog, and only when the record holds the expected value', async (t) => {
  const { splitsOf } = require('../src/explain/gather');
  const modal = require('../src/modal');
  const asserts = require('../src/assert');
  let dialog = null;
  let slow = 0;
  t.mock.method(modal, 'open', async () => { if (slow) await new Promise((r) => { setTimeout(r, slow); }); return dialog; });
  let page = { ui: 'Won', api: 'Won' };
  const reads = t.mock.method(asserts, 'fieldValue', async (s, id, field, expected) => {
    if (page.ui !== expected || page.api !== expected) throw new SfUiError('FIELD_VALUE_MISMATCH', 'x', { expected, api: page.api, apiDisplay: page.api, ui: page.ui });
    return { api: page.api, apiDisplay: page.api, ui: page.ui };
  });
  const s = { page: { url: () => `https://x/lightning/r/Opp__c/${REC}/view` } };
  const base = { object: 'Opp__c', field: 'Stage__c', ui: 'Open', api: 'Won' };
  assert.deepEqual(await splitsOf(s, [splitRed('Open')]), [{ ...base, after: 'Won' }], 'the reload shows the record\'s value');
  page = { ui: 'Open', api: 'Won' };
  assert.deepEqual(await splitsOf(s, [splitRed('Open')]), [{ ...base, after: 'Open', still: true }]);
  page = { ui: 'Lost', api: 'Lost' };
  assert.deepEqual(await splitsOf(s, [splitRed('Open')]), [{ ...base, unread: 'the record now holds "Lost"' }]);
  const n = reads.mock.callCount();
  assert.deepEqual(await splitsOf(s, [splitRed('Open')], { form: true }), [{ ...base, unread: 'a form is open' }]);
  assert.deepEqual(await splitsOf({ page: { url: () => 'https://x/lightning/o/Opp__c/list' } }, [splitRed('Open')]), [{ ...base, unread: `the page no longer shows ${REC}` }]);
  dialog = {};
  assert.deepEqual(await splitsOf(s, [splitRed('Open')]), [{ ...base, unread: 'a dialog is open' }]);
  assert.equal(reads.mock.callCount(), n, 'no reload past a guard');
  // Not a split: the record does not hold the expected value, the page showed nothing, or the field was read by ui alone.
  assert.deepEqual(await splitsOf(s, [{ ...splitRed('Open'), actual: { api: 'Lost', ui: 'Open' } }, splitRed(null), { ...splitRed('Open'), actual: { ui: 'Open' } }]), []);
  // A dialog look that outlasts the time left still gives the reload a timeout above 0, which Playwright reads as none.
  dialog = null;
  slow = 30;
  await splitsOf(s, [splitRed('Open')], { until: Date.now() + 10, ms: 10 });
  assert.ok(reads.mock.calls.at(-1).arguments[4].timeout > 0, String(reads.mock.calls.at(-1).arguments[4].timeout));
});

test('sf_scenario end reads a FAIL\'s api/ui split again after a reload, and says what it saw', { timeout: 30_000 }, async (t) => {
  const client = new Client({ name: 'sf-ui-explain-split', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), '-r', path.join(__dirname, 'explain-stub.js'), path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError, body: JSON.parse(r.content[0].text) };
  };
  await call('sf_start', { org: 'stub' });
  await call('sf_scenario', { plan: [{ title: 'S', kind: 'positive' }, { title: 'W', kind: 'positive' }] });
  const red = async (title, recordId) => {
    await call('sf_scenario', { start: title });
    assert.equal((await call('sf_assert_field', { recordId, field: 'Stage__c', expected: 'Won' })).body.code, 'FIELD_VALUE_MISMATCH');
    return (await call('sf_scenario', { end: title, result: 'FAIL', reason: 'the page shows Open' })).body;
  };
  assert.deepEqual((await red('S', 'a0STALE00000001')).explain, ['NO CAUSE: searched 1', 'STALE: Split__c.Stage__c showed "Open" until a reload, then "Won" as the record holds [verified]']);
  assert.deepEqual((await red('W', 'a0WRONG00000001')).explain, ['NO CAUSE: searched 1', 'NOT STALE: Split__c.Stage__c still shows "Open" after a reload while the record holds "Won" [verified]']);
});

// 3: a failed Apex call the page made during the scenario, named by its class file and the bundles that import it.
const EventEmitter = require('node:events');
const apexProject = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explain-apex-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const base = path.join(dir, 'force-app', 'main', 'default');
  fs.writeFileSync(path.join(dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }] }));
  fs.mkdirSync(path.join(base, 'classes'), { recursive: true });
  fs.writeFileSync(path.join(base, 'classes', 'OrderCtl.cls'), 'public with sharing class OrderCtl { @AuraEnabled public static void save() {} }');
  for (const [b, js] of [['orderForm', "import save from '@salesforce/apex/OrderCtl.save';"], ['other', "import x from '@salesforce/apex/OtherCtl.x';"]]) {
    fs.mkdirSync(path.join(base, 'lwc', b), { recursive: true });
    fs.writeFileSync(path.join(base, 'lwc', b, `${b}.js`), js);
  }
  return dir;
};
const apexError = [{ exceptionType: 'System.DmlException', message: 'Insert failed: REQUIRED_FIELD_MISSING\nline two', stackTrace: 'Class.OrderCtl.save: line 3, column 1' }];
const APEX = 'CAUSE OrderCtl.save failed: Insert failed: REQUIRED_FIELD_MISSING (branch file force-app/main/default/classes/OrderCtl.cls; called from lwc orderForm); observed: ' + JSON.stringify(apexError) + ' [predicted]';

test('apex.failures passes on each Apex action in an ERROR state, and nothing else', async () => {
  const { failures } = require('../src/apex');
  const page = new EventEmitter();
  page.off = page.removeListener;
  const got = [];
  const stop = failures({ context: page }, (c) => got.push(c));
  const request = (url, actions, out) => ({
    url: () => url, timing: () => ({ responseEnd: 5 }),
    postData: () => new URLSearchParams({ message: JSON.stringify({ actions }) }).toString(),
    response: async () => ({ text: async () => `while(1);\n${JSON.stringify({ actions: out })}` }),
  });
  const two = [{ id: '1', params: { classname: 'OrderCtl', method: 'save' } }, { id: '2', params: { classname: 'OrderCtl', method: 'load' } }];
  page.emit('requestfinished', request('https://x/aura?r=1&aura.ApexAction.execute=2', two, [{ id: '1', state: 'ERROR', error: apexError }, { id: '2', state: 'SUCCESS', returnValue: 1 }]));
  page.emit('requestfinished', request('https://x/aura?r=2&other.Action=1', two, [{ id: '1', state: 'ERROR', error: apexError }]));
  await new Promise((r) => { setTimeout(r, 20); });
  assert.deepEqual(got.map((c) => [c.classname, c.method, c.state]), [['OrderCtl', 'save', 'ERROR']]);
  stop();
  assert.equal(page.listenerCount('requestfinished'), 0, 'stop removes the listener');
});

test('a scenario keeps the newest Apex failures only, and a start clears them', () => {
  const checks = require('../src/checks');
  const led = checks.ledger(new Map(), 'x');
  checks.begin(led, 'A');
  for (let i = 0; i < 25; i++) checks.noteApex(led, { method: `m${i}` });
  assert.deepEqual([led.apexFailed.length, led.apexFailed[0].method, led.apexFailed.at(-1).method], [20, 'm5', 'm24']);
  checks.finish(led, 'A', 'FAIL');
  checks.begin(led, 'B');
  assert.deepEqual(led.apexFailed, []);
});

test('a failed Apex call names its class file and the bundles that import it, once per call and message', (t) => {
  const { apexFailed } = require('../src/explain/apex');
  const project = apexProject(t);
  const call = { classname: 'OrderCtl', method: 'save', state: 'ERROR', error: apexError };
  assert.deepEqual(explain({ apex: [call, call], verify: { project } }), [APEX]);
  const lost = { classname: 'Gone', method: 'run', state: 'ERROR', error: [{ message: 'boom' }] };
  assert.deepEqual(apexFailed({ apex: [lost], verify: { project } }).causes, ['Gone.run failed: boom (branch file not in the project); observed: [{"message":"boom"}]']);
  assert.deepEqual(explain({ apex: [call] }), ['NO CAUSE: searched 0', 'NOT SEARCHED: failed apex: no project (no sf_verify_checks ran with one)']);
  assert.equal(apexFailed({ apex: [] }), undefined, 'no failed call: the family stays out');
});

test('sf_scenario end names a failed Apex call made during that scenario only', { timeout: 30_000 }, async (t) => {
  const project = apexProject(t);
  const client = new Client({ name: 'sf-ui-explain-apex', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), '-r', path.join(__dirname, 'explain-stub.js'), path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError, body: JSON.parse(r.content[0].text) };
  };
  await call('sf_start', { org: 'stub' });
  await call('sf_verify_checks', { org: 'stub', checks: [{}], project });
  await call('sf_create_record', { objectApiName: 'Apex__c' }); // before any scenario: not one's red
  await call('sf_scenario', { plan: [{ title: 'X', kind: 'positive' }, { title: 'Y', kind: 'positive' }], start: 'X' });
  await call('sf_create_record', { objectApiName: 'Apex__c' });
  const x = (await call('sf_scenario', { end: 'X', result: 'FAIL', reason: 'the save errored' })).body;
  const cause = APEX.replace(JSON.stringify(apexError), JSON.stringify([{ exceptionType: 'System.DmlException', message: 'Insert failed: REQUIRED_FIELD_MISSING\nline two' }]));
  assert.deepEqual(x.explain, [cause], JSON.stringify(x));
  await call('sf_scenario', { start: 'Y' });
  assert.deepEqual((await call('sf_scenario', { end: 'Y', result: 'FAIL', reason: 'red' })).body.explain, ['NO CAUSE: searched 0'], 'the last scenario\'s call is not this one\'s');
});

test('a field red whose record held the expected value names no writer: only the page differed', () => {
  const split = { ...assertRed('ScanCase01__c', 'New', 'New'), actual: { api: 'New', apiDisplay: 'New', ui: 'Old' } };
  assert.deepEqual(explain({ failed: [split], steps: [CREATE], verify: { project: ONE } }), ['NO CAUSE: searched 0']);
  assert.deepEqual(explain({ failed: [split, assertRed('ScanCase01__c', 'New', 'Done')], steps: [CREATE], verify: { project: ONE } }), [`${FLOW}; observed: Status__c held "Done", expected "New" [predicted]`], 'control: a record that missed still names its writer');
});

test('a field checked twice that missed both times gives its cause once', () => {
  const twice = [assertRed('ScanCase01__c', 'New', 'Done'), assertRed('ScanCase01__c', 'New', 'Done')];
  assert.deepEqual(explain({ failed: twice, steps: [CREATE], verify: { project: ONE } }), [`${FLOW}; observed: Status__c held "Done", expected "New" [predicted]`]);
});

test('a replay red on a field check names the field writer, as a scenario red does', () => {
  const { failure } = require('../src/replay');
  const steps = [{ tool: 'sf_verify_checks', args: { checks: [{}], project: ONE } }, { tool: 'sf_create_record', args: { objectApiName: 'ScanCase01__c' } }, { tool: 'sf_save', args: {} }, { tool: 'sf_assert_field', args: { recordId: '{{step2.recordId}}', field: 'Status__c', expected: 'New' } }];
  const red = JSON.stringify({ code: 'ROUTE_STEP_FAILED', message: 'x', evidence: { failedAt: 3, tool: 'sf_assert_field', code: 'FIELD_VALUE_MISMATCH', error: 'Status__c expected "New"', evidence: { expected: 'New', api: 'Done', apiDisplay: 'Done', ui: 'Done', object: 'ScanCase01__c' } } });
  assert.deepEqual(failure(red, steps).explain, [`${FLOW}; observed: Status__c held "Done", expected "New" [predicted]`]);
});

test('a field red reads assert\'s own api verdict: a checkbox "True" or a decimal "1000.50" the record holds names no writer', async (t) => {
  const checks = require('../src/checks');
  const red = (expected, api, apiOk) => checks.map('sf_assert_field', { recordId: REC, field: 'Status__c', expected }, undefined,
    { code: 'FIELD_VALUE_MISMATCH', evidence: { expected, api, apiDisplay: String(api), ui: 'Old', object: 'ScanCase01__c', apiOk } });
  const run = { steps: [CREATE], verify: { project: ONE } };
  assert.equal(red('True', true, true).apiOk, true, 'the record keeps assert\'s verdict');
  assert.deepEqual(explain({ failed: [red('True', true, true)], ...run }), ['NO CAUSE: searched 0']);
  assert.deepEqual(explain({ failed: [red('1000.50', 1000.5, true)], ...run }), ['NO CAUSE: searched 0']);
  assert.deepEqual(explain({ failed: [red('True', false, false)], ...run }), [`${FLOW}; observed: Status__c held false, expected "True" [predicted]`], 'control: a record that missed');
  // The split reload reads the same verdict, on the first red and on the reload.
  const { splitsOf } = require('../src/explain/gather');
  t.mock.method(require('../src/modal'), 'open', async () => null);
  t.mock.method(require('../src/assert'), 'fieldValue', async (s, id, field, expected) => { throw new SfUiError('FIELD_VALUE_MISMATCH', 'x', { expected, api: true, apiDisplay: 'true', ui: 'Old', apiOk: true }); });
  const s = { page: { url: () => `https://x/lightning/r/ScanCase01__c/${REC}/view` } };
  assert.deepEqual(await splitsOf(s, [red('True', true, true)]), [{ object: 'ScanCase01__c', field: 'Status__c', ui: 'Old', api: true, after: 'Old', still: true }]);
});

test('an Apex request whose response rejects (the browser closed) is caught in the listener, not left unhandled', async () => {
  const { failures } = require('../src/apex');
  const page = new EventEmitter();
  page.off = page.removeListener;
  const got = [];
  failures({ context: page }, (c) => got.push(c));
  const [listener] = page.listeners('requestfinished');
  await listener({ url: () => 'https://x/aura?r=1&aura.ApexAction.execute=1', postData: () => '', response: () => Promise.reject(new Error('Target page, context or browser has been closed')) });
  assert.deepEqual(got, [], 'no ERROR call to explain');
});

test('sf_scenario end gives its verdict when an org read for explain never answers, and names what it did not reach', { timeout: 30_000 }, async (t) => {
  const { getDefaultEnvironment } = require('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'sf-ui-explain-hang', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), '-r', path.join(__dirname, 'explain-stub.js'), path.join(__dirname, '..', 'src', 'server.js')], env: { ...getDefaultEnvironment(), SF_TESTER_EXPLAIN_READ_MS: '300' } }));
  const call = async (name, args) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  await call('sf_start', { org: 'stub' });
  await call('sf_scenario', { start: 'H' });
  await call('sf_create_record', { objectApiName: 'Hang__c' });
  assert.equal((await call('sf_save', {})).outcome, 'blocked');
  const h = await call('sf_scenario', { end: 'H', result: 'FAIL', reason: 'the save was blocked' });
  assert.deepEqual([h.verdict, h.explain], ['FAIL', ['NO CAUSE: searched 0', 'NOT SEARCHED: save blocked: Hang__c validation rules not read: no answer within 300 ms']], JSON.stringify(h));
});

test('a field red reads the project again once a file in it changes, as a developer edits a flow between two reds', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tester-explain-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(ONE, dir, { recursive: true });
  const red = { failed: [assertRed('ScanCase01__c', 'New', 'Done')], steps: [CREATE], verify: { project: dir } };
  assert.deepEqual(explain(red), [`${FLOW}; observed: Status__c held "Done", expected "New" [predicted]`]);
  const flow = path.join(dir, 'force-app/main/default/flows/ScanCase01_After_Flow.flow-meta.xml');
  fs.writeFileSync(flow, fs.readFileSync(flow, 'utf8').replace('<status>Active</status>', '<status>Draft</status>'));
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(flow, later, later);
  assert.ok(!explain(red).some((l) => l.includes('Flow:ScanCase01_After_Flow')), 'a draft flow runs on no save');
});

test('gather starts no split reload past its deadline, and names each org read that missed on its own', async (t) => {
  const { gather } = require('../src/explain/gather');
  t.mock.method(require('../src/modal'), 'open', async () => null);
  // A reload that keeps to the time it is given, as the page's own timeouts do.
  const reads = t.mock.method(require('../src/assert'), 'fieldValue', async (s, id, field, expected, { timeout } = {}) => {
    await new Promise((r) => { setTimeout(r, Math.min(400, timeout ?? 400)); });
    throw new SfUiError('FIELD_VALUE_MISMATCH', 'x', { expected, api: 'Won', apiDisplay: 'Won', ui: 'Open' });
  });
  t.mock.method(require('../src/discover'), 'objectContext', async (s, o) => ({ objectApiName: o, onSave: { validationRules: [] } }));
  t.mock.method(require('../src/validity'), 'personaOf', async () => ({ profile: 'Standard User', permissionSets: [] }));
  t.mock.method(require('../src/access'), 'run', () => new Promise(() => {})); // the required-field check never answers
  const s = { page: { url: () => `https://x/lightning/r/Opp__c/${REC}/view` } };
  const two = [splitRed('Open'), { ...splitRed('Open'), target: { recordId: REC, field: 'Other__c' } }];
  const blocked = [{ object: 'Opp__c', fieldErrors: [{ apiName: 'Amount__c', message: 'Complete this field.' }] }];
  const got = await gather(s, blocked, { failed: two, verify: { project: ONE }, ms: 300 });
  assert.deepEqual(got.splits.map((x) => x.unread ?? 'read'), ['read', 'no time left to reload it within 300 ms']);
  assert.deepEqual(got.rules, { Opp__c: [] }, 'the rules answered in time, so they stand');
  assert.deepEqual(got.required, [{ object: 'Opp__c', unread: 'required fields not read: no answer within 300 ms' }]);
  await new Promise((r) => { setTimeout(r, 500); });
  assert.equal(reads.mock.callCount(), 1, 'no page read after gather answered');
});

test('gather gives a split reload at most half its deadline, so a reload that would hang ends in time', async (t) => {
  const { gather } = require('../src/explain/gather');
  t.mock.method(require('../src/modal'), 'open', async () => null);
  const given = [];
  t.mock.method(require('../src/assert'), 'fieldValue', (s, id, field, expected, { timeout } = {}) => new Promise((_, no) => {
    given.push(timeout);
    setTimeout(() => no(new SfUiError('NO_HIGHLIGHTS', `no page within ${timeout} ms`)), timeout ?? 2_000); // 2 s stands for a hang
  }));
  const s = { page: { url: () => `https://x/lightning/r/Opp__c/${REC}/view` } };
  const t0 = Date.now();
  const got = await gather(s, [], { failed: [splitRed('Open')], ms: 300 });
  assert.ok(Date.now() - t0 < 300, `answered in ${Date.now() - t0} ms`);
  assert.ok(given[0] > 0 && given[0] <= 150, `the reload's timeout ${given[0]}`);
  assert.match(got.splits[0].unread, /^NO_HIGHLIGHTS: no page within/);
});

test('assert.fieldValue passes its timeout to the record page load', async (t) => {
  const nav = require('../src/nav');
  let opts;
  t.mock.method(nav, 'openRecord', async (s, id, o) => { opts = o; throw new Error('stop'); });
  t.mock.method(require('../src/discover'), 'formModel', async () => ({ objectApiName: 'Opp__c', fields: [{ apiName: 'Stage__c', label: 'Stage', dataType: 'Picklist' }] }));
  t.mock.method(require('../src/api'), 'call', async () => ({ fields: { Stage__c: { value: 'Won', displayValue: 'Won' } } }));
  await assert.rejects(require('../src/assert').fieldValue({}, REC, 'Stage__c', 'Won', { timeout: 123 }), /stop/);
  assert.equal(opts?.timeout, 123);
  t.mock.restoreAll();
  let gone;
  await assert.rejects(nav.openRecord({ origin: 'https://x', page: { goto: async (u, o) => { gone = o; throw new Error('stop'); } } }, REC, { timeout: 45 }), /stop/);
  assert.equal(gone?.timeout, 45, 'the navigation too');
});

test('gather past its deadline starts no org read and names each as missed', async (t) => {
  const { gather } = require('../src/explain/gather');
  t.mock.method(require('../src/modal'), 'open', async () => null);
  t.mock.method(require('../src/assert'), 'fieldValue', async () => { await new Promise((r) => { setTimeout(r, 400); }); return { api: 'Won', apiDisplay: 'Won', ui: 'Won' }; });
  const rules = t.mock.method(require('../src/discover'), 'objectContext', async (s, o) => ({ objectApiName: o, onSave: { validationRules: [] } }));
  const runs = t.mock.method(require('../src/access'), 'run', async () => ({ lines: [] }));
  const s = { page: { url: () => `https://x/lightning/r/Opp__c/${REC}/view` } };
  const blocked = [{ object: 'Opp__c', fieldErrors: [{ apiName: 'Amount__c', message: 'Complete this field.' }] }];
  const got = await gather(s, blocked, { failed: [splitRed('Open')], verify: { project: ONE }, ms: 300 });
  assert.deepEqual(got.rules, { Opp__c: 'not read: no answer within 300 ms' });
  assert.deepEqual(got.required, [{ object: 'Opp__c', unread: 'required fields not read: no answer within 300 ms' }]);
  assert.deepEqual([rules.mock.callCount(), runs.mock.callCount()], [0, 0], 'no org read started');
});

test('gather names required fields not read only for objects whose block asked for one', async (t) => {
  const { gather } = require('../src/explain/gather');
  t.mock.method(require('../src/discover'), 'objectContext', async (s, o) => ({ objectApiName: o, onSave: { validationRules: [] } }));
  t.mock.method(require('../src/validity'), 'personaOf', async () => ({ profile: 'Standard User', permissionSets: [] }));
  t.mock.method(require('../src/access'), 'run', () => new Promise(() => {}));
  const blocked = [{ object: 'Rule__c', pageErrors: ['Amount must be positive'] }, { object: 'Opp__c', fieldErrors: [{ apiName: 'Amount__c', message: 'Complete this field.' }] }];
  const got = await gather({}, blocked, { verify: { project: ONE }, ms: 100 });
  assert.deepEqual(got.required, [{ object: 'Opp__c', unread: 'required fields not read: no answer within 100 ms' }]);
});

test('gather with no deadline waits for every org read', async (t) => {
  const { gather } = require('../src/explain/gather');
  t.mock.method(require('../src/discover'), 'objectContext', async (s, o) => { await new Promise((r) => { setTimeout(r, 20); }); return { objectApiName: o, onSave: { validationRules: [] } }; });
  const got = await gather({}, [{ object: 'Opp__c' }], {});
  assert.deepEqual(got.rules, { Opp__c: [] }, 'Infinity is no deadline, never a 1 ms timer');
});

test('the server refuses an explain read deadline of 0 ms or less, not finite, or past a timer\'s 2147483647 ms', () => {
  const { spawnSync } = require('node:child_process');
  for (const ms of ['0', '-1', 'abc', 'Infinity', '3e9']) {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { PATH: process.env.PATH, SF_TESTER_EXPLAIN_READ_MS: ms }, input: '', timeout: 10_000, encoding: 'utf8' });
    assert.notEqual(r.status, 0, ms);
    assert.match(r.stderr, /SF_TESTER_EXPLAIN_READ_MS must be above 0/, r.stderr);
  }
});

test('a field red reads the project again when a flow is swapped for one with an older time, and a file gone mid-read is skipped', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tester-explain-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(ONE, dir, { recursive: true });
  const flows = path.join(dir, 'force-app/main/default/flows');
  const flow = path.join(flows, 'ScanCase01_After_Flow.flow-meta.xml');
  const newest = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(dir, 'force-app/main/default/triggers/ScanCase01Trigger.trigger'), newest, newest); // the newest file is not the flow
  const red = { failed: [assertRed('ScanCase01__c', 'New', 'Done')], steps: [CREATE], verify: { project: dir } };
  assert.deepEqual(explain(red), [`${FLOW}; observed: Status__c held "Done", expected "New" [predicted]`]);
  // The same count and the same newest time: a copy with its time kept (cp -p) replaces the flow, as a draft.
  const old = fs.statSync(flow).mtime;
  fs.writeFileSync(path.join(flows, 'Other.flow-meta.xml'), fs.readFileSync(flow, 'utf8').replace('<status>Active</status>', '<status>Draft</status>'));
  fs.utimesSync(path.join(flows, 'Other.flow-meta.xml'), old, old);
  fs.rmSync(flow);
  assert.ok(!explain(red).some((l) => l.includes('Flow:ScanCase01_After_Flow')), 'the removed flow is no writer');
  // A file removed between the walk and its stat is skipped, not a failed explain.
  const real = fs.statSync;
  t.mock.method(fs, 'statSync', (f, ...a) => { if (String(f).endsWith('.trigger-meta.xml')) throw Object.assign(new Error('gone'), { code: 'ENOENT' }); return real(f, ...a); });
  assert.ok(!explain(red).some((l) => l.startsWith('NOT SEARCHED')), explain(red).join('\n'));
});
