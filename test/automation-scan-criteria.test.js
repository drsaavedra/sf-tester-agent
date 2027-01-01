'use strict';

// automation-scan/criteria.js and chain's --record: flow entry conditions and validation formulas, true, false and UNKNOWN.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { UNKNOWN, formula, flowEntry, changeOnly, getter } = require('../automation-scan/criteria');
const { chain } = require('../automation-scan/chain');
const { read } = require('../automation-scan/read');
const scan = require('../automation-scan/scan');

const get = getter({ Total__c: 150, Note__c: null, Reviewed__c: true, Status__c: 'Open' });

test('validation formula: plain comparisons are true or false; $globals, other functions, arithmetic and missing fields are UNKNOWN', () => {
  assert.equal(formula('Total__c > 100', get), true);
  assert.equal(formula('Total__c <= 100', get), false);
  assert.equal(formula('AND(Reviewed__c, Status__c = "Open")', get), true);
  assert.equal(formula('OR(ISBLANK(Note__c), Total__c < 0)', get), true);
  assert.equal(formula('NOT(Reviewed__c) && Total__c > 0', get), false);
  assert.equal(formula('AND(NOT($Permission.Bypass), Total__c > 10)', get), UNKNOWN, 'no running user');
  assert.equal(formula('AND(NOT($Permission.Bypass), Total__c > 1000)', get), false, 'a settled false side still decides AND');
  assert.equal(formula('ISCHANGED(Total__c)', get), UNKNOWN);
  assert.equal(formula('Total__c + 1 > 100', get), UNKNOWN);
  assert.equal(formula('Missing__c = "a"', get), UNKNOWN, 'a field the state does not give');
  assert.equal(formula('-Total__c > 100', get), UNKNOWN, 'a sign it does not read');
  assert.equal(formula('Parent__r.Total__c > 1', get), UNKNOWN);
  assert.equal(formula('Status__c = "open"', get), UNKNOWN, 'case rules not measured');
  assert.equal(formula('Note__c > 1', get), UNKNOWN, 'a blank in an ordering compare');
  assert.equal(formula('Note__c = 0', get), UNKNOWN, 'a blank number may count as zero');
  assert.equal(formula('Note__c = "a"', get), false, 'a blank text is not "a"');
  assert.equal(formula('Note__c = ""', get), UNKNOWN, 'null beside "" is not documented');
  assert.equal(formula('Note__c != ""', get), UNKNOWN);
  assert.equal(formula('AND(Total__c > 1', get), UNKNOWN, 'text it cannot parse');
});

test('flow entry: filters by and, or and custom logic; no conditions is true; on-change-only on update is UNKNOWN', () => {
  const f = (field, operator, value) => ({ field, operator, value });
  const gt = f('Total__c', 'GreaterThan', { numberValue: '100.0' });
  const eqOverwrite = f('Note__c', 'EqualTo', { stringValue: 'overwrite' });
  const viaRef = f('Status__c', 'EqualTo', { elementReference: '$Record.Note__c' });
  const other = f('Total__c', 'Contains', { stringValue: '1' });
  assert.equal(flowEntry({ logic: 'and', filters: [gt] }, get, 'update'), true);
  assert.equal(flowEntry({ logic: 'and', filters: [gt, eqOverwrite] }, get, 'insert'), false, 'a null Note__c is not "overwrite"');
  assert.equal(flowEntry({ logic: 'or', filters: [gt, eqOverwrite] }, get, 'insert'), true);
  assert.equal(flowEntry({ logic: '1 AND (2 OR 3)', filters: [gt, eqOverwrite, viaRef] }, get, 'insert'), false);
  assert.equal(flowEntry({ logic: '1 AND 2 OR 3', filters: [gt, eqOverwrite, viaRef] }, get, 'insert'), UNKNOWN, 'precedence not measured');
  assert.equal(flowEntry({ logic: 'and', filters: [gt, other] }, get, 'insert'), UNKNOWN, 'an operator it does not read');
  assert.equal(flowEntry({ logic: 'and', filters: [f('Note__c', 'IsNull', { booleanValue: 'true' })] }, get, 'insert'), true);
  assert.equal(flowEntry({ formula: '{!$Record.Total__c} > 100', filters: [] }, get, 'insert'), UNKNOWN, 'a flow formula is not parsed');
  assert.equal(flowEntry({ logic: null, filters: [], formula: null }, get, 'insert'), true);
  assert.equal(flowEntry({ logic: 'and', filters: [gt], onChangeOnly: true }, get, 'update'), UNKNOWN, 'needs the prior state');
  assert.equal(flowEntry({ logic: 'and', filters: [gt], onChangeOnly: true }, get, 'insert'), true);
  for (const ev of ['delete', 'undelete']) {
    assert.equal(flowEntry({ logic: 'and', filters: [gt], onChangeOnly: true }, get, ev), true, `change-only is an update rule: ${ev}`);
    assert.equal(changeOnly({ onChangeOnly: true }, ev), false, ev);
  }
});

test('a 15 and an 18 character Id of one record are UNKNOWN in a filter and a formula; two records are a sure false', () => {
  const at = (left, right) => {
    const state = getter({ Ref__c: left });
    const entry = (operator) => flowEntry({ logic: 'and', filters: [{ field: 'Ref__c', operator, value: { stringValue: right } }] }, state, 'insert');
    const both = [entry('EqualTo'), entry('NotEqualTo')];
    assert.deepEqual([formula(`Ref__c = "${right}"`, state), formula(`Ref__c <> "${right}"`, state)], both, 'a formula reads as a filter');
    return both;
  };
  assert.deepEqual(at('0015g00000AbCdEAAV', '0015g00000AbCdE'), [UNKNOWN, UNKNOWN], 'the docs do not say how the two widths compare');
  assert.deepEqual(at('0015g00000AbCdE', '0015g00000AbCdEAAV'), [UNKNOWN, UNKNOWN]);
  assert.deepEqual(at('0015g00000AbCdEAAV', '0015g00000AbCdEAAV'), [true, false]);
  assert.deepEqual(at('0015g00000AbCdEAAV', '0015g00000AbCde'), [false, true], 'another record');
  assert.deepEqual(at('0015g00000AbCdE', '0015g00000AbCdEAAA'), [false, true], 'the last three characters are not of this Id');
  assert.deepEqual(at('0015g00000AbCdE', '0015g00000AbCdF'), [false, true], 'two Ids of 15 characters');
  assert.deepEqual(at('0015g00000AbCdE', '0015g00000AbCde'), [UNKNOWN, UNKNOWN], 'two records, or one text code in two cases');
  assert.deepEqual(at('ABC123456789DEF', 'abc123456789def'), [UNKNOWN, UNKNOWN], 'a text code');
  assert.deepEqual(at('0015g00000AbCdEAAV', '0015g00000abcdeaav'), [UNKNOWN, UNKNOWN], 'case rules of 18 characters are not measured');
  assert.deepEqual(at('Internationally', 'internationally'), [UNKNOWN, UNKNOWN], '15 letters are a word');
  assert.deepEqual(at('Open', 'Closed'), [false, true]);
});

// One save of A__c: a before flow that writes Note__c, an after flow gated on Note__c, a rule and two more flows.
const flow = (name, timing, entry) => ({ id: `Flow:${name}`, type: 'Flow', object: 'A__c', timing, stage: `${timing}-save-flows`, events: ['insert'], order: null, entry, limits: [] });
const rule = (name, f) => ({ id: `ValidationRule:A__c.${name}`, type: 'ValidationRule', object: 'A__c', stage: 'validation-rules', events: ['insert', 'update'], formula: f, globals: [] });
const writes = (from, field) => ({ from, to: `Field:A__c.${field}`, kind: 'writes', confidence: 'extracted' });
const when = (field, value) => ({ logic: 'and', filters: [{ field, operator: 'EqualTo', value: { stringValue: value } }] });
const graph = {
  nodes: [
    flow('Early', 'before', when('Kind__c', 'x')), flow('Late', 'after', when('Kind__c', 'y')),
    flow('Gated', 'after', when('Note__c', 'set')), rule('Cap', 'Total__c > 100'), rule('Persona', '$Permission.Bypass'),
  ],
  edges: [writes('Flow:Early', 'S__c'), writes('Flow:Early', 'Note__c'), writes('Flow:Late', 'S__c')],
};

test('chain with a record: a false writer drops out, a true one stays, UNKNOWN stays marked; a field written earlier is UNKNOWN', () => {
  const ids = (r) => r.chain.map((e) => e.component);
  const none = chain(graph, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.equal(none.lastWriter.component, 'Flow:Late', 'no record: every writer stays');
  assert.equal(none.dropped, undefined);

  const r = chain(graph, { object: 'A__c', event: 'insert', field: 'S__c', record: { a__c: { Kind__c: 'x', Note__c: null, Total__c: 5 } } });
  assert.deepEqual(r.dropped.map((d) => d.component).sort(), ['Flow:Late', 'ValidationRule:A__c.Cap']);
  assert.equal(r.lastWriter.component, 'Flow:Early', 'the false after flow no longer writes last');
  const by = Object.fromEntries(r.chain.map((e) => [e.component, e.criteria]));
  assert.equal(by['Flow:Early'], true);
  assert.equal(by['ValidationRule:A__c.Persona'], UNKNOWN);
  assert.equal(by['Flow:Gated'], UNKNOWN, 'Early wrote Note__c before it, so the given null is stale');
  assert.ok(ids(r).includes('Flow:Gated'));

  const y = chain(graph, { object: 'A__c', event: 'insert', field: 'S__c', record: { A__c: { Kind__c: 'y', Note__c: null, Total__c: 500 } } });
  // Total__c 500 makes Cap true: the save ends there, so the after flows never run and nothing writes last.
  assert.equal(y.blockedBy, 'ValidationRule:A__c.Cap');
  assert.equal(y.lastWriter, null);
  assert.deepEqual(ids(y), ['ValidationRule:A__c.Cap']);
  assert.deepEqual(y.dropped.map((d) => d.component), ['Flow:Early']);
  assert.equal(r.blockedBy, null, 'a false rule blocks nothing');
});

test('scan.js --record: reads the state file and drops the flow whose entry is false', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-rec-'));
  fs.mkdirSync(path.join(dir, 'flows'));
  fs.writeFileSync(path.join(dir, 'flows', 'F.flow-meta.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
  <assignments><name>Set</name><assignmentItems><assignToReference>$Record.S__c</assignToReference><operator>Assign</operator><value><stringValue>f</stringValue></value></assignmentItems></assignments>
  <start><object>A__c</object><filterLogic>and</filterLogic><filters><field>Kind__c</field><operator>EqualTo</operator><value><stringValue>x</stringValue></value></filters><recordTriggerType>Create</recordTriggerType><triggerType>RecordBeforeSave</triggerType></start>
  <status>Active</status>
</Flow>`);
  const out = path.join(dir, 'out.json');
  const state = path.join(dir, 'state.json');
  const run = (kind) => {
    fs.writeFileSync(state, JSON.stringify({ A__c: { Kind__c: kind } }));
    scan.main([dir, '--object', 'A__c', '--event', 'insert', '--field', 'S__c', '--record', state, '--out', out]);
    return JSON.parse(fs.readFileSync(out, 'utf8'));
  };
  assert.equal(run('x').lastWriter.component, 'Flow:F');
  const no = run('z');
  assert.equal(no.lastWriter, null);
  assert.deepEqual(no.dropped.map((d) => d.component), ['Flow:F']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an Apex write that the scan cannot read makes the later criteria on its field unknown, on any field when it has no name', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-unread-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const flowXml = (when, filter = '') => `<Flow><assignments><assignmentItems><assignToReference>$Record.S__c</assignToReference></assignmentItems><connector><targetReference>Save</targetReference></connector><name>Set</name></assignments><recordUpdates><inputReference>$Record</inputReference><name>Save</name></recordUpdates><start><object>A__c</object>${filter}<recordTriggerType>Create</recordTriggerType><triggerType>Record${when}Save</triggerType></start><status>Active</status></Flow>`;
  fs.writeFileSync(path.join(dir, 'Early.flow-meta.xml'), flowXml('Before'));
  fs.writeFileSync(path.join(dir, 'When.flow-meta.xml'), flowXml('After', '<filters><field>Status__c</field><operator>EqualTo</operator><value><stringValue>New</stringValue></value></filters>'));
  const rule = path.join(dir, 'A__c', 'validationRules', 'R.validationRule-meta.xml');
  fs.mkdirSync(path.dirname(rule), { recursive: true });
  fs.writeFileSync(rule, '<ValidationRule><active>true</active><errorConditionFormula>Status__c = "Old"</errorConditionFormula></ValidationRule>');
  const run = (body, state = 'Old') => {
    fs.writeFileSync(path.join(dir, 'T.trigger'), `trigger T on A__c (before insert) { ${body} }`);
    const r = chain(read(dir), { object: 'A__c', event: 'insert', field: 'S__c', record: { A__c: { Status__c: state } } });
    return [r.blockedBy, r.dropped.map((d) => d.component), r.lastWriter?.component ?? r.lastWriter?.candidates ?? null];
  };
  const R = 'ValidationRule:A__c.R';
  assert.deepEqual(run('Integer i = 1;'), [R, [], null], 'control: the state decides the rule');
  assert.deepEqual(run('Integer i = 1;', 'Other'), [null, [R, 'Flow:When'], 'Flow:Early'], 'control: the state decides the flow');
  for (const body of ["for (SObject s : Trigger.new) s.put('Status__c', 'New');", 'for (A__c a : Trigger.new) a.put(name, v);', 'for (SObject s : Trigger.new) s.put(name, v);', "rowOf(id).Status__c = 'New';"]) {
    for (const state of ['Old', 'Other']) assert.deepEqual(run(body, state), [null, [], ['Flow:Early', 'Flow:When']], `${state}: ${body}`);
  }
  assert.deepEqual(run('for (A__c a : Trigger.new) a.put(name, v);', 'New'), [null, [], 'Flow:When'], 'control: the state as given lets the flow run');
  for (const body of ["for (SObject s : Trigger.new) s.put('Other__c', 'New');", 'for (B__c b : bs) b.put(name, v);']) assert.deepEqual(run(body), [R, [], null], `surely another field: ${body}`);
});
