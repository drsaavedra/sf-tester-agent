'use strict';

// automation-scan/read.js on small inline metadata: flows, rules, roll-ups, workflow, triggers and one-level handlers. No org.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const r = require('../automation-scan/read');

const flow = (start, body = '', root = '<status>Active</status>') => `<?xml version="1.0"?><Flow>${body}<start>${start}</start>${root}</Flow>`;
const edge = (g, kind, to) => g.edges.find((e) => e.kind === kind && e.to === to);
const classes = (o) => new Map(Object.entries(o).map(([name, src]) => [name.toLowerCase(), { name, src, source: `classes/${name}.cls` }]));

test('before-save flow: start, root trigger order, raw entry conditions, $Record writes in memory', () => {
  const g = r.flowGraph('Gold', flow(
    '<object>Acc__c</object><recordTriggerType>CreateAndUpdate</recordTriggerType><triggerType>RecordBeforeSave</triggerType><filterLogic>and</filterLogic><filters><field>Tier__c</field><operator>EqualTo</operator><value><stringValue>A &amp; B</stringValue></value></filters>',
    '<assignments><assignmentItems><assignToReference>$Record.Status__c</assignToReference><operator>Assign</operator></assignmentItems><name>Set_Status</name></assignments>'
    + '<recordUpdates><inputAssignments><field>Band__c</field></inputAssignments><inputReference>$Record</inputReference><name>Fast</name></recordUpdates>',
    '<status>Active</status><triggerOrder>20</triggerOrder>'), 'flows/Gold.flow-meta.xml');
  const n = g.nodes[0];
  assert.deepEqual([n.id, n.object, n.timing, n.stage, n.order, n.events], ['Flow:Gold', 'Acc__c', 'before', 'before-save-flows', 20, ['insert', 'update']]);
  assert.deepEqual(n.entry.filters, [{ field: 'Tier__c', operator: 'EqualTo', value: { stringValue: 'A & B' } }]);
  assert.equal(edge(g, 'writes', 'Field:Acc__c.Status__c').via, 'record');
  assert.equal(edge(g, 'writes', 'Field:Acc__c.Band__c').via, 'record');
  assert.equal(g.edges.filter((e) => e.kind === 'dml').length, 0, 'a before-save $Record update is not a DML');
  assert.ok(g.edges.every((e) => e.confidence === 'extracted'));
});

test('after-save flow: $Record update and another object update are DML writes; a draft flow is not read', () => {
  const start = '<object>Item__c</object><recordTriggerType>Create</recordTriggerType><triggerType>RecordAfterSave</triggerType>';
  const g = r.flowGraph('After', flow(start,
    '<recordUpdates><inputAssignments><field>Status__c</field></inputAssignments><inputReference>$Record</inputReference><name>Self</name></recordUpdates>'
    + '<recordUpdates><filters><field>Id</field></filters><inputAssignments><field>Total__c</field></inputAssignments><name>Parent</name><object>Head__c</object></recordUpdates>'));
  assert.equal(edge(g, 'writes', 'Field:Item__c.Status__c').via, 'dml');
  assert.equal(edge(g, 'dml', 'CustomObject:Item__c').op, 'update');
  assert.equal(edge(g, 'writes', 'Field:Head__c.Total__c').element, 'Parent');
  assert.ok(edge(g, 'dml', 'CustomObject:Head__c'));
  assert.equal(g.nodes[0].order, null);
  assert.deepEqual(r.flowGraph('Draft', flow(start, '', '<status>Draft</status>')), { nodes: [], edges: [] });
});

test('an active Process Builder process is one unread node at its stage, on the object and events its metadata states', () => {
  const pmv = (n, v) => `<processMetadataValues><name>${n}</name><value>${v}</value></processMetadataValues>`;
  const str = (v) => `<stringValue>${v}</stringValue>`;
  const proc = ({ on, object = pmv('ObjectType', str('Acc__c')), status = 'Active', type = 'Workflow' }) => r.flowGraph('P', `<Flow>${object}${pmv('ObjectVariable', '<elementReference>cur</elementReference>')}${on ? pmv('TriggerType', str(on)) : ''}`
    + `<processType>${type}</processType><recordUpdates><inputAssignments><field>S__c</field></inputAssignments><name>U</name><object>Acc__c</object></recordUpdates><status>${status}</status></Flow>`, 'flows/P.flow-meta.xml');
  const g = proc({ on: 'onCreateOnly' });
  assert.deepEqual(g.nodes.map((n) => [n.id, n.type, n.object, n.stage, n.events, n.limits]), [['Flow:P', 'Flow', 'Acc__c', 'process-builder', ['insert'], ['process: not read']]]);
  assert.deepEqual(g.edges, [], 'its field updates are not read');
  assert.deepEqual(proc({ on: 'onAllChanges' }).nodes[0].events, ['insert', 'update']);
  assert.deepEqual(proc({}).nodes[0].events, ['insert', 'update'], 'no event stated: it may run on both');
  assert.equal(proc({ on: 'onCreateOnly', object: '<start><object>Bcc__c</object></start>' }).nodes[0].object, 'Bcc__c', 'the object from its start');
  const empty = { nodes: [], edges: [] };
  assert.deepEqual(proc({ on: 'onCreateOnly', status: 'Draft' }), empty);
  assert.deepEqual(proc({ on: 'onCreateOnly', status: 'Obsolete' }), empty);
  assert.deepEqual(proc({ on: 'onCreateOnly', object: '' }), empty, 'no object: no node');
  assert.deepEqual(proc({ on: 'onCreateOnly', type: 'InvocableProcess' }), empty, 'an invocable process starts on no record');
});

test('validation rule: decoded formula, fields read, no function names, literals or $Permission as fields', () => {
  const g = r.ruleGraph('Opp__c', 'Cap', '<ValidationRule><active>true</active><errorConditionFormula>AND(NOT($Permission.Bypass), Discount__c &gt; 10, ISPICKVAL(Stage__c, "Closed Won"), Owner__r.Name = "x")</errorConditionFormula></ValidationRule>');
  const n = g.nodes[0];
  assert.equal(n.id, 'ValidationRule:Opp__c.Cap');
  assert.match(n.formula, /Discount__c > 10/);
  assert.deepEqual(n.globals, ['$Permission.Bypass']);
  assert.deepEqual(g.edges.map((e) => e.to), ['Field:Opp__c.Discount__c', 'Field:Opp__c.Owner__r.Name', 'Field:Opp__c.Stage__c']);
  assert.deepEqual(r.ruleGraph('Opp__c', 'Off', '<ValidationRule><active>false</active></ValidationRule>').nodes, []);
});

test('roll-up summary field and workflow field update are extracted edges; inactive workflow rules are not read', () => {
  const s = r.fieldGraph('Head__c', 'Total__c', '<CustomField><summaryForeignKey>Item__c.Head__c</summaryForeignKey><summaryOperation>sum</summaryOperation><summarizedField>Item__c.Amount__c</summarizedField><type>Summary</type></CustomField>');
  assert.deepEqual(r.fieldGraph('Head__c', 'Plain__c', '<CustomField><summaryForeignKey>Item__c.Head__c</summaryForeignKey><type>Number</type></CustomField>').edges, []);
  assert.deepEqual(s.edges.map((e) => [e.from, e.kind, e.to]), [['CustomObject:Item__c', 'rollup_summary', 'Field:Head__c.Total__c']]);
  const w = r.workflowGraph('Acc__c', '<Workflow><fieldUpdates><fullName>Set_R</fullName><field>Reviewed__c</field></fieldUpdates>'
    + '<rules><fullName>Mark</fullName><actions><name>Set_R</name><type>FieldUpdate</type></actions><active>true</active><formula>true</formula><triggerType>onAllChanges</triggerType></rules>'
    + '<rules><fullName>Old</fullName><actions><name>Set_R</name><type>FieldUpdate</type></actions><active>false</active></rules></Workflow>');
  assert.deepEqual(w.nodes.map((n) => [n.id, n.stage, n.events.join()]), [['WorkflowRule:Acc__c.Mark', 'workflow-rules', 'insert,update']]);
  assert.deepEqual(w.edges.map((e) => [e.from, e.to, e.confidence]), [['WorkflowRule:Acc__c.Mark', 'Field:Acc__c.Reviewed__c', 'extracted']]);
});

test('trigger: before and after handlers split by if/else, inferred writes, no == or Id or comment writes', () => {
  const g = r.triggerGraph('AccTrigger', `trigger AccTrigger on Acc__c (before insert, after insert) {
    // r.Ghost__c = 'x';
    if (Trigger.isBefore) { Before.run(Trigger.new); } else { After.run(Trigger.newMap.keySet()); }
  }`, '<status>Active</status>', classes({
    Before: `public class Before { public static void run(List<Acc__c> rs) { for (Acc__c r : rs) { // r.Ghost__c = 1;
      if (r.Status__c == 'x' || r.Name != 'r.Fake__c = 1') { r.Status__c = 'trigger'; } } } }`,
    After: `public class After { public static void run(Set<Id> ids) { List<Acc__c> rows = new List<Acc__c>(); for (Id i : ids) rows.add(new Acc__c(Id = i, Status__c = 'flow')); update rows; } }`,
  }), 'triggers/AccTrigger.trigger');
  assert.deepEqual(g.nodes[0].ops, ['before insert', 'after insert']);
  assert.deepEqual(edge(g, 'calls', 'ApexClass:Before').ops, ['before insert']);
  assert.deepEqual(edge(g, 'calls', 'ApexClass:After').ops, ['after insert']);
  const writes = g.edges.filter((e) => e.kind === 'writes').map((e) => `${e.from} ${e.to} ${e.confidence}`);
  assert.deepEqual(writes, ['ApexClass:Before Field:Acc__c.Status__c inferred', 'ApexClass:After Field:Acc__c.Status__c inferred']);
  assert.equal(edge(g, 'dml', 'CustomObject:Acc__c').from, 'ApexClass:After');
});

test('trigger context: switch on operationType, else if chains, and a non-trigger condition keeps every op', () => {
  const ops = ['before insert', 'before update', 'after update'];
  const body = `{ switch on Trigger.operationType { when BEFORE_INSERT { mA; } when AFTER_UPDATE { mB; } }
    if (Trigger.isInsert) { mC; } else if (Trigger.isBefore) { mD; } else { mE; }
    if (x > 1) { mF; } else { mG; }
    if (Trigger.isInsert || Trigger.isAfter) { mH; } }`;
  const at = (s) => r.opsAt(body, body.indexOf(`m${s};`), ops);
  assert.deepEqual([at('A'), at('B')], [['before insert'], ['after update']]);
  assert.deepEqual([at('C'), at('D'), at('E')], [['before insert'], ['before update'], ['after update']]);
  assert.deepEqual([at('F'), at('G')], [ops, ops]);
  assert.deepEqual(at('H'), ['before insert', 'after update']);
});

test('a name with two declared types gives ambiguous writes', () => {
  const g = r.triggerGraph('T', `trigger T on A__c (before insert) { for (A__c r : Trigger.new) { r.X__c = 1; } for (B__c r : bs) { r.X__c = 2; } }`, null, new Map());
  assert.deepEqual(g.edges.filter((e) => e.kind === 'writes').map((e) => `${e.to} ${e.confidence}`).sort(), ['Field:A__c.X__c ambiguous', 'Field:A__c.X__c ambiguous', 'Field:B__c.X__c ambiguous', 'Field:B__c.X__c ambiguous']);
});

test('a variable written in another case than it is declared in keeps its type and its new record', () => {
  const g = r.triggerGraph('T', `trigger T on A__c (after insert) { for (A__c Row : Trigger.new) { ROW.X__c = 1; } B__c Made = new B__c(); MADE.Y__c = 2; insert made; }`, null, new Map());
  assert.deepEqual(g.edges.map((e) => [e.kind, e.to, !!e.built]), [['writes', 'Field:A__c.X__c', false], ['writes', 'Field:B__c.Y__c', true], ['dml', 'CustomObject:B__c', false]]);
  const h = r.triggerGraph('T', 'trigger T on A__c (after insert) { new H().go(Trigger.new[0]); }', null, classes({ H: 'public class H { A__c Rec = new A__c(); void go(A__c rEC) { REC.X__c = 1; } }' }));
  assert.deepEqual(h.edges.filter((e) => e.kind === 'writes').map((e) => [e.to, !!e.built]), [['Field:A__c.X__c', false]], 'the parameter, not the new record of the field');
});

test('async calls, callouts as blind spots, one level only, and Type.forName as a limit', () => {
  const cs = classes({
    Job: 'public class Job implements Queueable, Database.AllowsCallouts { public void execute(QueueableContext c) { HttpRequest q = new HttpRequest(); Deep.go(); } }',
    Fut: 'public class Fut { @future(callout=true) public static void fetch(Set<Id> ids) { new Http().send(null); } }',
    Plain: 'public class Plain { public static void go() {} }',
    Deep: 'public class Deep { public static void go() { } }',
  });
  const g = r.triggerGraph('T', `trigger T on A__c (after insert) {
    System.enqueueJob(new Job()); Fut.fetch(Trigger.newMap.keySet()); Plain.go();
    Step s = (Step) Type.forName(name).newInstance(); }`, null, cs);
  assert.equal(edge(g, 'async_boundary', 'ApexClass:Job').async, 'queueable');
  assert.equal(edge(g, 'async_boundary', 'ApexClass:Fut').async, 'future');
  assert.equal(edge(g, 'calls', 'ApexClass:Plain').async, null);
  const node = (id) => g.nodes.find((n) => n.id === id);
  assert.deepEqual([node('ApexClass:Job').blindSpot, node('ApexClass:Fut').blindSpot, node('ApexClass:Plain').blindSpot], [true, true, undefined]);
  assert.equal(node('ApexClass:Job').queueable, true);
  assert.equal(node('ApexClass:Deep'), undefined, 'a class the handler calls is not read');
  assert.match(node('ApexClass:Job').limits.join(), /Deep: not read \(one level\)/);
  assert.match(node('ApexTrigger:T').limits.join(), /Type\.forName/);
  assert.equal(node('ApexTrigger:T').blindSpot, undefined, 'dynamic dispatch is a limit, not a blind spot');
});

test('read walks a metadata dir into sorted nodes and edges, skipping node_modules and inactive triggers', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-read-'));
  const put = (p, s) => { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), s); };
  const d = 'force-app/main/default/';
  put(`${d}objects/A__c/validationRules/Cap.validationRule-meta.xml`, '<ValidationRule><active>true</active><errorConditionFormula>X__c &gt; 1</errorConditionFormula></ValidationRule>');
  put(`${d}flows/F.flow-meta.xml`, flow('<object>A__c</object><recordTriggerType>Create</recordTriggerType><triggerType>RecordAfterSave</triggerType>'));
  put(`${d}triggers/On.trigger`, 'trigger On on A__c (before insert) { H.run(Trigger.new); }');
  put(`${d}triggers/Off.trigger`, 'trigger Off on A__c (before insert) { }');
  put(`${d}triggers/Off.trigger-meta.xml`, '<ApexTrigger><status>Inactive</status></ApexTrigger>');
  put(`${d}classes/H.cls`, 'public class H { public static void run(List<A__c> rs) { for (A__c a : rs) a.X__c = 2; } }');
  put('node_modules/x/flows/G.flow-meta.xml', flow('<object>A__c</object><recordTriggerType>Create</recordTriggerType><triggerType>RecordAfterSave</triggerType>'));
  try {
    const g = r.read(dir);
    assert.deepEqual(g.nodes.map((n) => n.id), ['ApexClass:H', 'ApexTrigger:On', 'Flow:F', 'ValidationRule:A__c.Cap']);
    assert.equal(g.nodes.find((n) => n.id === 'Flow:F').source, `${d}flows/F.flow-meta.xml`);
    assert.deepEqual(g.edges.map((e) => `${e.from} ${e.kind} ${e.to}`), ['ApexClass:H writes Field:A__c.X__c', 'ApexTrigger:On calls ApexClass:H', 'ValidationRule:A__c.Cap reads Field:A__c.X__c']);
    assert.ok(g.edges.every((e) => ['extracted', 'inferred', 'ambiguous'].includes(e.confidence)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a commented-out element is not read: no write from it, no Active trigger status, and the live element beside it stays', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-comment-'));
  const put = (p, s) => { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), s); };
  const upd = (field) => `<recordUpdates><name>U_${field}</name><inputAssignments><field>${field}</field></inputAssignments><inputReference>$Record</inputReference></recordUpdates>`;
  const start = '<object>A__c</object><recordTriggerType>Create</recordTriggerType><triggerType>RecordAfterSave</triggerType>';
  put('flows/F.flow-meta.xml', flow(start, `<!-- was:\n${upd('Old__c')} -->${upd('New__c')}<!-- ${upd('Older__c')} -->`));
  put('triggers/Off.trigger', 'trigger Off on A__c (before insert) { }');
  put('triggers/Off.trigger-meta.xml', '<ApexTrigger><!-- <status>Active</status> --><status>Inactive</status></ApexTrigger>');
  try {
    const g = r.read(dir);
    assert.deepEqual(g.nodes.map((n) => n.id), ['Flow:F']);
    assert.deepEqual(g.edges.filter((e) => e.kind === 'writes').map((e) => e.to), ['Field:A__c.New__c']);
    // Apex is not XML: the code between two strings that hold the comment marks is read.
    put('triggers/On.trigger', "trigger On on A__c (before insert) { String a = '<!--'; for (A__c r : Trigger.new) r.X__c = 2; String b = '-->'; }");
    assert.ok(r.read(dir).edges.some((e) => e.kind === 'writes' && e.from === 'ApexTrigger:On' && e.to === 'Field:A__c.X__c'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('read stays linear on a large handler: 1600 if-blocks, each with a write, under 1 s', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-read-'));
  let body = '';
  for (let i = 0; i < 1600; i++) body += `public static void m${i}(List<A__c> rows) { if (rows.size() > ${i}) { for (A__c r : rows) { r.F${i}__c = ${i}; } } }\n`;
  fs.mkdirSync(path.join(dir, 'classes'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  fs.writeFileSync(path.join(dir, 'classes/H.cls'), `public class H { public static Boolean ran = false; ${body} }`);
  fs.writeFileSync(path.join(dir, 'triggers/T.trigger'), 'trigger T on A__c (before insert) { H.m0(Trigger.new); }');
  try {
    const t = Date.now();
    const g = r.read(dir);
    const ms = Date.now() - t;
    assert.equal(g.edges.filter((e) => e.from === 'ApexClass:H' && e.kind === 'writes').length, 1600);
    assert.ok(ms < 1000, `read took ${ms} ms`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('read stays linear with a callout: 6400 methods, each with a write, and one Http method, under 1 s', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-read-'));
  let body = '';
  for (let i = 0; i < 6400; i++) body += `public static void m${i}(List<A__c> rows) { if (rows.size() > ${i}) { for (A__c r : rows) { r.F${i}__c = ${i}; } } }\n`;
  fs.mkdirSync(path.join(dir, 'classes'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  fs.writeFileSync(path.join(dir, 'classes/H.cls'), `public class H { public static void c() { new Http().send(new HttpRequest()); } ${body} }`);
  fs.writeFileSync(path.join(dir, 'triggers/T.trigger'), 'trigger T on A__c (before insert) { H.m0(Trigger.new); }');
  try {
    const t = Date.now();
    const g = r.read(dir);
    const ms = Date.now() - t;
    assert.equal(g.edges.filter((e) => e.from === 'ApexClass:H' && e.kind === 'writes').length, 6400);
    assert.ok(ms < 1000, `read took ${ms} ms`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('read stays linear on a wide handler: 8000 ifs of four names each, three writes per block, under 1 s', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-read-'));
  let body = '';
  for (let i = 0; i < 8000; i++) body += `public static void m${i}(List<A__c> rows) { if (a${i} && b${i} && c${i} && d${i} && rows.size() > ${i}) { for (A__c r : rows) { r.F${i}__c = 1; r.G${i}__c = 2; r.H${i}__c = 3; } } }\n`;
  fs.mkdirSync(path.join(dir, 'classes'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  fs.writeFileSync(path.join(dir, 'classes/H.cls'), `public class H { public static Boolean ran = false; ${body} }`);
  fs.writeFileSync(path.join(dir, 'triggers/T.trigger'), 'trigger T on A__c (before insert) { H.m0(Trigger.new); }');
  try {
    const t = Date.now();
    const g = r.read(dir);
    const ms = Date.now() - t;
    assert.equal(g.edges.filter((e) => e.from === 'ApexClass:H' && e.kind === 'writes').length, 24000);
    assert.ok(ms < 1000, `read took ${ms} ms`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('read stays linear on guards: an early-return guard in a handler, over 8000 writes, 8000 ifs on a flag set at the end, under 1 s', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-read-'));
  const n = 8000;
  fs.mkdirSync(path.join(dir, 'classes'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  const writes = Array.from({ length: n }, (_, i) => `a.F${i}__c = ${'i + '.repeat(50)}${i};`).join(' ');
  const ms = Array.from({ length: n }, (_, i) => `public static void m${i}(List<A__c> rows) { A__c a = rows[0]; if (!ran && rows.size() > ${i}) { a.G${i}__c = 1; } }`).join('\n');
  fs.writeFileSync(path.join(dir, 'classes/H.cls'), `public class H { public static Boolean ran = false; ${ms} public static void stop() { ran = true; } public static void run(List<A__c> rows) { A__c a = rows[0]; if (ran) return; ran = true; ${writes} update a; } }`);
  fs.writeFileSync(path.join(dir, 'triggers/T.trigger'), `trigger T on A__c (before update) { H.run(Trigger.new); H.m0(Trigger.new); }`);
  try {
    const t = Date.now();
    const g = r.read(dir);
    const took = Date.now() - t;
    assert.equal(g.edges.filter((e) => e.kind === 'writes' && e.guard).length, 2 * n);
    assert.ok(took < 1000, `read took ${took} ms`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a flag set after its block is once only when no other set in that block resets it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-read-'));
  for (const s of ['triggers', 'classes']) fs.mkdirSync(path.join(dir, s));
  fs.writeFileSync(path.join(dir, 'classes', 'G.cls'), 'public class G { public static Boolean done = false; }');
  const onceOf = (head) => {
    fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), `trigger T on A__c (before insert) { ${head} if (!G.done) { for (A__c r : Trigger.new) { r.S__c = 't'; } } G.done = true; }`);
    return r.read(dir).edges.filter((e) => e.kind === 'writes' && e.guard).map((e) => e.once ?? false);
  };
  try {
    assert.deepEqual(onceOf('G.done = false;'), [], 'reset before the if: every run writes, no guard');
    assert.deepEqual(onceOf('if (Trigger.new.size() > 1) { G.done = false; }'), [false], 'a reset under another if');
    assert.deepEqual(onceOf(''), ['ApexClass:G.done'], 'control: no reset, once');
    assert.deepEqual(onceOf('G.done = true;'), [false], 'control: a set to the closed value before the if is no reset to open');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a once value must close its guard: true for if (!F), false for if (F), true after if (F) return', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-read-'));
  for (const s of ['triggers', 'classes']) fs.mkdirSync(path.join(dir, s));
  fs.writeFileSync(path.join(dir, 'classes', 'G.cls'), 'public class G { public static Boolean done = false; }');
  const w = 'for (A__c r : Trigger.new) { r.S__c = \'t\'; }';
  const onceOf = (body) => {
    fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), `trigger T on A__c (before insert) { ${body} }`);
    return r.read(dir).edges.filter((e) => e.kind === 'writes' && e.guard).map((e) => e.once ?? false);
  };
  try {
    assert.deepEqual(onceOf(`if (!G.done) { ${w} } G.done = false;`), [false], 'set after the block re-opens it');
    assert.deepEqual(onceOf(`if (!G.done) { G.done = false; ${w} }`), [], 'set only to its open value: no guard');
    assert.deepEqual(onceOf(`if (!G.done) { G.done = false; ${w} } G.done = true;`), ['ApexClass:G.done'], 'an inner set is no reset: once');
    assert.deepEqual(onceOf(`if (G.done) { G.done = true; ${w} }`), [], 'if (F) closes on false only: true opens it, no guard');
    assert.deepEqual(onceOf(`if (!G.done) { G.done = true; ${w} }`), ['ApexClass:G.done'], 'control: true closes if (!F)');
    assert.deepEqual(onceOf(`if (!G.done) { ${w} } G.done = true;`), ['ApexClass:G.done'], 'control: true after the block');
    assert.deepEqual(onceOf(`if (G.done) { G.done = false; ${w} }`), ['ApexClass:G.done'], 'control: false closes if (F)');
    assert.deepEqual(onceOf(`if (G.done) return; G.done = true; ${w}`), ['ApexClass:G.done'], 'control: if (F) return closes on true');
    assert.deepEqual(onceOf(`G.done = false; if (!G.done) { G.done = true; ${w} }`), [], 'a reset before the if wins over a set inside it: no guard');
    assert.deepEqual(onceOf(`G.done = true; if (!G.done) { G.done = true; ${w} }`), ['ApexClass:G.done'], 'control: a closed set before the if, once');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a once guard reads the flag through parentheses and a literal on the left', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-read-'));
  for (const s of ['triggers', 'classes']) fs.mkdirSync(path.join(dir, s));
  fs.writeFileSync(path.join(dir, 'classes', 'G.cls'), 'public class G { public static Boolean done = false; }');
  const w = 'for (A__c r : Trigger.new) { r.S__c = \'t\'; }';
  const onceOf = (body) => {
    fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), `trigger T on A__c (before insert) { ${body} }`);
    return r.read(dir).edges.filter((e) => e.kind === 'writes' && e.guard).map((e) => e.once ?? false);
  };
  const once = ['ApexClass:G.done'];
  try {
    assert.deepEqual(onceOf(`if (!(G.done)) { G.done = true; ${w} }`), once, '!(F) closes on true');
    assert.deepEqual(onceOf(`if (false == G.done) { G.done = true; ${w} }`), once, 'false == F closes on true');
    assert.deepEqual(onceOf(`if (true != G.done) { G.done = true; ${w} }`), once, 'true != F closes on true');
    assert.deepEqual(onceOf(`if (!(G.done)) { G.done = false; ${w} }`), [], 'control: false re-opens !(F)');
    assert.deepEqual(onceOf(`if ((G.done)) { G.done = false; ${w} }`), once, 'control: ((F)) closes on false, as before');
    assert.deepEqual(onceOf(`if ((G.done)) { G.done = true; ${w} }`), [], 'control: true re-opens ((F))');
    // A comparison with a non-literal leaves the polarity unread: a consistent set is once either way.
    assert.deepEqual(onceOf(`if (G.done != Trigger.isInsert) { G.done = true; ${w} }`), once, 'unread polarity, set true');
    assert.deepEqual(onceOf(`if (G.done != Trigger.isInsert) { G.done = false; ${w} }`), once, 'unread polarity, set false');
    assert.deepEqual(onceOf(`if (G.done != Trigger.isInsert) { ${w} } G.done = false;`), once, 'unread polarity, set after the block');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a return before a flag set after its block lets a run skip the set: not once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-read-'));
  for (const s of ['triggers', 'classes']) fs.mkdirSync(path.join(dir, s));
  fs.writeFileSync(path.join(dir, 'classes', 'G.cls'), 'public class G { public static Boolean done = false; public static Boolean off = false; public static void stop() { off = true; } }');
  const w = 'for (A__c r : Trigger.new) { r.S__c = \'t\'; }';
  const onceOf = (body) => {
    fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), `trigger T on A__c (before insert) { ${body} }`);
    return r.read(dir).edges.filter((e) => e.kind === 'writes' && e.guard).map((e) => e.once ?? false);
  };
  try {
    assert.deepEqual(onceOf(`if (!G.done) { ${w} } if (G.off) return; G.done = true;`), [false], 'return between the block and the set');
    assert.deepEqual(onceOf(`if (!G.done) { ${w} return; } G.done = true;`), [false], 'return inside the guarded block');
    assert.deepEqual(onceOf(`if (!G.done) { ${w} } G.done = true;`), ['ApexClass:G.done'], 'control: no return, once');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
