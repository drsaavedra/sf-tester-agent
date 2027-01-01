'use strict';

// automation-scan/chain.js and scan.js on small inline graphs: stage order, ties, cascades, cycles, blind spots. No org.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chain } = require('../automation-scan/chain');
const { read } = require('../automation-scan/read');
const { UNKNOWN } = require('../automation-scan/criteria');
const scan = require('../automation-scan/scan');

const flow = (name, object, timing, events, order = null, limits = []) => ({ id: `Flow:${name}`, type: 'Flow', object, timing, stage: `${timing}-save-flows`, events, order, limits });
const trig = (name, object, ops, limits = []) => ({ id: `ApexTrigger:${name}`, type: 'ApexTrigger', object, ops, events: [...new Set(ops.map((o) => o.split(' ')[1]))], limits });
const writes = (from, field, extra = {}) => ({ from, to: `Field:${field}`, kind: 'writes', confidence: from.startsWith('Flow') ? 'extracted' : 'inferred', ...extra });
const dml = (from, obj, op, extra = {}) => ({ from, to: `CustomObject:${obj}`, kind: 'dml', op, confidence: 'extracted', ...extra });
const ids = (r) => r.chain.map((e) => e.component);

test('one save in stage order: before flow, before trigger, after trigger, after flow; the after flow writes last', () => {
  const g = {
    nodes: [flow('After', 'A__c', 'after', ['insert']), trig('T', 'A__c', ['before insert', 'after insert']), flow('Before', 'A__c', 'before', ['insert'])],
    edges: [writes('Flow:After', 'A__c.S__c'), writes('ApexTrigger:T', 'A__c.S__c', { ops: ['before insert'] }), writes('Flow:Before', 'A__c.S__c')],
  };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual(ids(r), ['Flow:Before', 'ApexTrigger:T', 'ApexTrigger:T', 'Flow:After']);
  assert.deepEqual(r.chain.map((e) => e.step), [3, 4, 8, 14]);
  assert.deepEqual(r.chain.map((e) => e.writesField), [true, true, false, true], 'the trigger writes only in its before op');
  assert.deepEqual([r.lastWriter.component, r.lastWriter.stage, r.lastWriter.confidence], ['Flow:After', 'after-save-flows', 'extracted']);
  assert.deepEqual([r.ambiguous, r.cycles, r.blindSpots], [[], [], []]);
});

test('two triggers on one object and event are ambiguous, never ordered: no last writer is named', () => {
  const g = {
    nodes: [trig('Two', 'A__c', ['before update']), trig('One', 'A__c', ['before update'])],
    edges: [writes('ApexTrigger:One', 'A__c.S__c', { ops: ['before update'] }), writes('ApexTrigger:Two', 'A__c.S__c', { ops: ['before update'] })],
  };
  const r = chain(g, { object: 'A__c', event: 'update', field: 'S__c' });
  assert.equal(r.ambiguous.length, 1);
  assert.deepEqual([r.ambiguous[0].rule, r.ambiguous[0].members.sort()], ['multiple-apex-triggers', ['ApexTrigger:One', 'ApexTrigger:Two']]);
  assert.equal(r.lastWriter.component, null);
  assert.equal(r.lastWriter.confidence, 'ambiguous');
  assert.deepEqual(r.lastWriter.candidates.sort(), ['ApexTrigger:One', 'ApexTrigger:Two']);
});

test('flow trigger order: 10 before 20, no value after 1000, 1001+ last; two flows with no value tie', () => {
  const g = {
    nodes: [flow('Late', 'A__c', 'before', ['insert'], 1500), flow('N2', 'A__c', 'before', ['insert']), flow('Twenty', 'A__c', 'before', ['insert'], 20),
      flow('N1', 'A__c', 'before', ['insert']), flow('Ten', 'A__c', 'before', ['insert'], 10)],
    edges: [writes('Flow:Ten', 'A__c.S__c'), writes('Flow:Twenty', 'A__c.S__c'), writes('Flow:N1', 'A__c.S__c'), writes('Flow:N2', 'A__c.S__c')],
  };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual(ids(r).filter((i) => !/N\d/.test(i)), ['Flow:Ten', 'Flow:Twenty', 'Flow:Late']);
  assert.ok(ids(r).indexOf('Flow:N1') > ids(r).indexOf('Flow:Twenty') && ids(r).indexOf('Flow:N2') < ids(r).indexOf('Flow:Late'));
  assert.deepEqual(r.ambiguous.map((a) => [a.rule, a.members.sort()]), [['flows-without-trigger-order', ['Flow:N1', 'Flow:N2']]]);
  assert.deepEqual([r.lastWriter.candidates.sort(), r.lastWriter.component], [['Flow:N1', 'Flow:N2'], null]);
  const ordered = chain({ nodes: g.nodes, edges: g.edges.slice(0, 2) }, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.equal(ordered.lastWriter.component, 'Flow:Twenty', 'trigger order 20 runs after 10');
});

test('a cycle across two objects: its entry point and the edge that closes it', () => {
  const g = {
    nodes: [trig('ATrig', 'A__c', ['after update']), flow('BFlow', 'B__c', 'after', ['update'])],
    edges: [dml('ApexTrigger:ATrig', 'B__c', 'update', { ops: ['after update'] }), dml('Flow:BFlow', 'A__c', 'update'), writes('ApexTrigger:ATrig', 'B__c.C__c', { ops: ['after update'] })],
  };
  const r = chain(g, { object: 'A__c', event: 'update', field: 'C__c' });
  assert.equal(r.cycles.length, 1);
  assert.deepEqual(r.cycles[0], { entry: 'ApexTrigger:ATrig', path: ['ApexTrigger:ATrig', 'Flow:BFlow', 'ApexTrigger:ATrig'], closingEdge: { from: 'Flow:BFlow', to: 'CustomObject:A__c', op: 'update' } });
  assert.ok(r.chain.length < 10, 'the cycle stops the cascade');
});

test('two loops with one entry and one closing edge but different middle paths are both reported', () => {
  const g = {
    nodes: [trig('TA', 'A__c', ['after update']), trig('TB', 'B__c', ['after update']), trig('TC', 'C__c', ['after update']), trig('TX', 'X__c', ['after update'])],
    edges: [dml('ApexTrigger:TA', 'B__c', 'update', { ops: ['after update'] }), dml('ApexTrigger:TA', 'C__c', 'update', { ops: ['after update'] }), dml('ApexTrigger:TB', 'X__c', 'update', { ops: ['after update'] }), dml('ApexTrigger:TC', 'X__c', 'update', { ops: ['after update'] }), dml('ApexTrigger:TX', 'A__c', 'update', { ops: ['after update'] })],
  };
  const r = chain(g, { object: 'A__c', event: 'update', field: 'S__c' });
  // Entered at TA (the TX-entry rotations are reported too, as before).
  assert.deepEqual(r.cycles.filter((c) => c.entry === 'ApexTrigger:TA').map((c) => c.path.join('>')).sort(), ['ApexTrigger:TA>ApexTrigger:TB>ApexTrigger:TX>ApexTrigger:TA', 'ApexTrigger:TA>ApexTrigger:TC>ApexTrigger:TX>ApexTrigger:TA']);
});

test('an after-save flow updating its own record: the recursive save skips steps 9 to 17, so the flow runs once', () => {
  const g = { nodes: [flow('Self', 'A__c', 'after', ['insert', 'update']), trig('T', 'A__c', ['before update'])], edges: [dml('Flow:Self', 'A__c', 'update'), writes('Flow:Self', 'A__c.S__c', { via: 'dml' }), writes('ApexTrigger:T', 'A__c.S__c', { ops: ['before update'] })] };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual(ids(r), ['Flow:Self', 'ApexTrigger:T']);
  assert.deepEqual(r.chain[1].at, [14, 4]);
  assert.equal(r.lastWriter.component, 'ApexTrigger:T');
  assert.deepEqual(r.cycles, []);
});

test('roll-up: a child insert re-saves the parent at step 16, and the parent flow writes the parent field', () => {
  const g = {
    nodes: [flow('ParentAfter', 'P__c', 'after', ['update'])],
    edges: [{ from: 'CustomObject:C__c', to: 'Field:P__c.Total__c', kind: 'rollup_summary', confidence: 'extracted' }, writes('Flow:ParentAfter', 'P__c.Band__c', { via: 'dml' }), dml('Flow:ParentAfter', 'P__c', 'update')],
  };
  const r = chain(g, { object: 'C__c', event: 'insert', field: 'P__c.Band__c' });
  assert.deepEqual(ids(r), ['Field:P__c.Total__c', 'Flow:ParentAfter']);
  assert.deepEqual([r.lastWriter.component, r.lastWriter.at], ['Flow:ParentAfter', [16, 14]]);
  assert.equal(r.chain[1].object, 'P__c');
});

test('two roll-up fields on one parent re-save the parent once, after both are written', () => {
  const g = {
    nodes: [flow('ParentAfter', 'P__c', 'after', ['update'])],
    edges: [
      { from: 'CustomObject:C__c', to: 'Field:P__c.Total__c', kind: 'rollup_summary', confidence: 'extracted' },
      { from: 'CustomObject:C__c', to: 'Field:P__c.Count__c', kind: 'rollup_summary', confidence: 'extracted' },
      { from: 'CustomObject:C__c', to: 'Field:Q__c.Sum__c', kind: 'rollup_summary', confidence: 'extracted' },
      writes('Flow:ParentAfter', 'P__c.Band__c', { via: 'dml' }),
    ],
  };
  const r = chain(g, { object: 'C__c', event: 'insert', field: 'P__c.Band__c' });
  assert.deepEqual(ids(r), ['Field:P__c.Count__c', 'Field:P__c.Total__c', 'Flow:ParentAfter', 'Field:Q__c.Sum__c']);
  assert.deepEqual(r.chain.map((e) => e.cascades), [[], ['P__c update'], [], ['Q__c update']]);
});

test('roll-ups to one parent spelled in two cases re-save it once, under the spelling of the last field', () => {
  const g = {
    nodes: [],
    edges: [
      { from: 'CustomObject:C__c', to: 'Field:P__c.Total__c', kind: 'rollup_summary', confidence: 'extracted' },
      { from: 'CustomObject:C__c', to: 'Field:p__c.Zed__c', kind: 'rollup_summary', confidence: 'extracted' },
    ],
  };
  const r = chain(g, { object: 'C__c', event: 'insert', field: 'P__c.Total__c' });
  assert.deepEqual(r.chain.filter((e) => e.type === 'RollupSummary').map((e) => e.cascades), [[], ['p__c update']]);
});

test('a workflow field update reruns the update triggers once, in step 11: the second pass writes last', () => {
  const wf = { id: 'WorkflowRule:A__c.Mark', type: 'WorkflowRule', object: 'A__c', stage: 'workflow-rules', events: ['insert', 'update'], limits: [] };
  const g = { nodes: [trig('T', 'A__c', ['before update']), wf], edges: [writes('ApexTrigger:T', 'A__c.Count__c', { ops: ['before update'] }), writes('WorkflowRule:A__c.Mark', 'A__c.Reviewed__c')] };
  const r = chain(g, { object: 'A__c', event: 'update', field: 'Count__c' });
  assert.deepEqual(r.chain.map((e) => [e.component, e.step]), [['ApexTrigger:T', 4], ['WorkflowRule:A__c.Mark', 11], ['ApexTrigger:T', 11]]);
  assert.equal(r.chain[2].rule, 'workflow-field-update-rerun');
  assert.deepEqual([r.lastWriter.component, r.lastWriter.step ?? r.lastWriter.at[0]], ['ApexTrigger:T', 11]);
  const noWf = chain({ nodes: [g.nodes[0]], edges: [g.edges[0]] }, { object: 'A__c', event: 'update', field: 'Count__c' });
  assert.equal(noWf.chain.length, 1);
});

test('an opaque component after the last visible writer hides it; a callout writer hides its own write', () => {
  const g = { nodes: [flow('Decoy', 'A__c', 'before', ['insert']), trig('Disp', 'A__c', ['before insert'], ['dynamic dispatch: Type.forName picks a class at run time'])], edges: [writes('Flow:Decoy', 'A__c.S__c')] };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual([r.lastWriter.component, r.lastWriter.candidates, r.lastWriter.hiddenBy], [null, ['Flow:Decoy'], ['ApexTrigger:Disp']]);
  assert.deepEqual(r.blindSpots.map((b) => [b.component, b.afterLastWriter]), [['ApexTrigger:Disp', true]]);

  const call = { id: 'ApexClass:Svc', type: 'ApexClass', queueable: true, blindSpot: true, blindSpotReason: 'callout: the response is not in the metadata', limits: [] };
  const g2 = { nodes: [trig('T', 'A__c', ['after insert']), call, flow('After', 'A__c', 'after', ['insert'])], edges: [{ from: 'ApexTrigger:T', to: 'ApexClass:Svc', kind: 'async_boundary', async: 'queueable', confidence: 'inferred', ops: ['after insert'] }, writes('ApexClass:Svc', 'A__c.Score__c', { afterCallout: true }), writes('Flow:After', 'A__c.Score__c')] };
  const r2 = chain(g2, { object: 'A__c', event: 'insert', field: 'Score__c' });
  assert.deepEqual(ids(r2), ['ApexTrigger:T', 'Flow:After', 'ApexClass:Svc'], 'queued work runs after the commit');
  assert.deepEqual([r2.lastWriter.component, r2.lastWriter.candidates, r2.lastWriter.hiddenBy, r2.lastWriter.stage, r2.lastWriter.via], [null, ['ApexClass:Svc'], ['ApexClass:Svc'], 'post-commit', ['ApexTrigger:T']]);
  assert.deepEqual(r2.blindSpots.map((b) => [b.component, b.afterLastWriter]), [['ApexClass:Svc', false]]);
});

test('scan.js: one command reads a folder and writes one JSON file; bad arguments say the usage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), 'trigger T on A__c (before insert) { for (A__c r : Trigger.new) { r.S__c = \'t\'; } }');
  const out = path.join(dir, 'out.json');
  assert.equal(scan.main([dir, '--object', 'A__c', '--event', 'insert', '--field', 'S__c', '--out', out]), out);
  const r = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.deepEqual(Object.keys(r).filter((k) => ['chain', 'lastWriter', 'ambiguous', 'cycles', 'blindSpots'].includes(k)).length, 5);
  assert.equal(r.lastWriter.component, 'ApexTrigger:T');
  assert.throws(() => scan.parse([dir, '--object', 'A__c', '--event', 'upsert', '--field', 'S__c', '--out', out]), /--event must be/);
  assert.throws(() => scan.parse([dir, '--object', 'A__c', '--field', 'S__c', '--out', out]), /missing --event/);
  assert.throws(() => scan.parse([dir, '--object', 'A__c', '--event', 'insert', '--field', 'S__c', '--out', out, '--bogus', 'x']), /unknown or incomplete argument --bogus/);
  assert.throws(() => scan.parse([path.join(dir, 'nope'), '--object', 'A__c', '--event', 'insert', '--field', 'S__c', '--out', out]), /not a folder/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('scan.js: the command scans an undelete save and writes its chain; an unknown event exits 2', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  const out = path.join(dir, 'out.json');
  const cmd = (event) => require('node:child_process').spawnSync(process.execPath, [path.join(__dirname, '../automation-scan/scan.js'),
    path.join(__dirname, 'automation-scan/cases/56-event-undelete'), '--object', 'ScanCase56__c', '--event', event, '--field', 'Last__c', '--out', out], { encoding: 'utf8' });
  try {
    const bad = cmd('merge');
    assert.deepEqual([bad.status, fs.existsSync(out)], [2, false]);
    assert.match(bad.stderr, /--event must be insert, update, delete or undelete\nusage: .*<insert\|update\|delete\|undelete>/);
    const ok = cmd('undelete');
    assert.equal(ok.status, 0, ok.stderr);
    const steps = JSON.parse(fs.readFileSync(out, 'utf8')).chain.map((c) => c.component);
    for (const c of ['ApexTrigger:ScanCase56AfterUndelete', 'Flow:ScanCase56_Update_Flow']) assert.ok(steps.includes(c), `${c} in ${steps}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scan.js: a sync handler one level below an after trigger that makes a callout is not named as the writer', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  fs.mkdirSync(path.join(dir, 'classes'));
  fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), 'trigger T on A__c (after insert) { Handler.run(Trigger.new); }');
  const handler = (callout) => `public class Handler { public static void run(List<A__c> rows) { List<A__c> ups = new List<A__c>(); for (A__c r : rows) { ${callout ? "HttpResponse res = new Http().send(new HttpRequest()); " : ''}ups.add(new A__c(Id = r.Id, S__c = 'x')); } update ups; } }`;
  const out = path.join(dir, 'out.json');
  const run = (callout) => {
    fs.writeFileSync(path.join(dir, 'classes', 'Handler.cls'), handler(callout));
    scan.main([dir, '--object', 'A__c', '--event', 'insert', '--field', 'S__c', '--out', out]);
    return JSON.parse(fs.readFileSync(out, 'utf8'));
  };
  const r = run(true);
  assert.deepEqual([r.lastWriter.component, r.lastWriter.candidates, r.lastWriter.hiddenBy, r.lastWriter.stage], [null, ['ApexClass:Handler'], ['ApexClass:Handler'], 'after-triggers']);
  assert.deepEqual(r.blindSpots.map((b) => b.component), ['ApexClass:Handler']);
  assert.equal(run(false).lastWriter.component, 'ApexClass:Handler', 'control: with no callout the handler is named');
  // Only a callout on the write's path hides it: a private method the writing method calls first, not a separate @future one.
  const named = (src) => { fs.writeFileSync(path.join(dir, 'classes', 'Handler.cls'), src); scan.main([dir, '--object', 'A__c', '--event', 'insert', '--field', 'S__c', '--out', out]); return JSON.parse(fs.readFileSync(out, 'utf8')).lastWriter.component; };
  const http = 'new Http().send(new HttpRequest());';
  const write = "List<A__c> ups = new List<A__c>(); for (A__c r : rows) { ups.add(new A__c(Id = r.Id, S__c = 'x')); } update ups;";
  assert.equal(named(`public class Handler { public static void run(List<A__c> rows) { notify(); ${write} } @future(callout=true) static void notify() { ${http} } }`), 'ApexClass:Handler', 'a separate @future callout');
  assert.equal(named(`public class Handler { public static void run(List<A__c> rows) { fetch(); ${write} } private static void fetch() { ${http} } }`), null, 'a private callout called before the write');
  assert.equal(named(`public class Handler { public static void run(List<A__c> rows) { ${write} fetch(); } private static void fetch() { ${http} } }`), 'ApexClass:Handler', 'control: the callout called after the write');
  assert.equal(named(`public class Handler { public static void other() { ${http} } public static void run(List<A__c> rows) { ${write} } }`), 'ApexClass:Handler', 'a callout in another method the writer never calls');
  assert.equal(named(`public class Handler { public static void run(List<A__c> rows, Boolean go) { if (go) { return; } ${write} if (go) { ${http} } } }`), 'ApexClass:Handler', 'an if block is not a call');
  // A class's writes split by method: a method the trigger never calls carries neither its callout nor its write.
  assert.equal(named(`public class Handler { static void a(List<A__c> rows) { ${http} ${write} } public static void run(List<A__c> rows) { ${write} } }`), 'ApexClass:Handler', 'a callout and a write in a method the trigger never calls');
  assert.equal(named(`public class Handler { static void a(List<A__c> rows) { ${http} ${write} } public static void run(List<A__c> rows) { a(rows); ${write} } }`), null, 'a callout and a write in a method the writer calls first');
  assert.equal(named(`public class Handler { public static void run(List<A__c> rows) { Decimal s = fetch(); save(rows); } static Decimal fetch() { ${http} return 1; } static void save(List<A__c> rows) { ${write} } }`), null, 'a callout in the caller before the call to the writing method');
  assert.equal(named(`public class Handler { public static void run(List<A__c> rows) { List<A__c> ups = new List<A__c>(); for (A__c r : rows) { ups.add(new A__c(Id = r.Id, S__c = 'x')); } fetch(); update ups; } static void fetch() { ${http} } }`), null, 'a callout between the row and the DML that saves it');
  assert.equal(named(`public class Handler { public static void run(List<A__c> rows) { Other.fetch(); ${write} } static void fetch() { ${http} } }`), 'ApexClass:Handler', "another class's fetch is not this class's");
  assert.equal(named(`public class Handler { public static void run(List<A__c> rows) { loop(2); ${write} run(rows); fetch(); } static void loop(Integer n) { if (n > 0) { loop(n - 1); } } static void fetch() { ${http} } }`), 'ApexClass:Handler', 'calls that recurse end');
  // A helper's other caller is not on this write's path; a caller of a caller is.
  assert.equal(named(`public class Handler { public static void run(List<A__c> rows) { helper(); ${write} } static void helper() {} @future(callout=true) static void n() { ${http} helper(); } }`), 'ApexClass:Handler', "a callout in the helper's other caller");
  assert.equal(named(`public class Handler { public static void top(List<A__c> rows) { ${http} mid(rows); } static void mid(List<A__c> rows) { run(rows); } public static void run(List<A__c> rows) { ${write} } }`), null, 'a callout in the caller of the caller');
  // The DML that saves a write is in the write's own method, never a later method's.
  assert.equal(named(`public class Handler { public static void run(List<A__c> rows) { A__c a = new A__c(Id = rows[0].Id); a.S__c = 'x'; } public static void b(Id x) { ${http} update new A__c(Id = x); } }`), 'ApexClass:Handler', 'a callout before a same-object DML in another method');
  fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), 'trigger T on A__c (before insert) { Handler.run(Trigger.new); }');
  assert.equal(named(`public class Handler { public static void run(List<A__c> rows) { for (A__c r : rows) { r.S__c = 'x'; } } public static void b(Id x) { ${http} update new A__c(Id = x, T__c = 'y'); } }`), 'ApexClass:Handler', 'a before-trigger row write and a callout DML in another method');
  fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), 'trigger T on A__c (after insert) { Handler.run(Trigger.new); }');
  // A write in an @future(callout=true) method or an AllowsCallouts class whose HTTP is in a class the scan does not read.
  fs.writeFileSync(path.join(dir, 'classes', 'Client.cls'), 'public class Client { public static Decimal fetch() { return 1; } }');
  assert.equal(named(`public class Handler { public static void run(List<A__c> rows) { go(); } @future(callout=true) static void go() { Decimal s = Client.fetch(); ${write} } }`), null, 'a write in an @future(callout=true) method');
  // AllowsCallouts lets only the job's closure call out: a sync static method the trigger calls is named.
  assert.equal(named(`public class Handler implements Queueable, Database.AllowsCallouts { public static void run(List<A__c> rows) { Decimal s = Client.fetch(); ${write} } public void execute(QueueableContext c) {} }`), 'ApexClass:Handler', 'a sync method of an AllowsCallouts class');
  fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), 'trigger T on A__c (after insert) { System.enqueueJob(new Handler()); }');
  const rows = 'List<A__c> rows = [SELECT Id FROM A__c];';
  assert.equal(named(`public class Handler implements Queueable, Database.AllowsCallouts { public void execute(QueueableContext c) { ${rows} Decimal s = Client.fetch(); ${write} } }`), null, "a write in an AllowsCallouts job's execute");
  assert.equal(named(`public class Handler implements Queueable, Database.AllowsCallouts { public void execute(QueueableContext c) { save(); } static void save() { ${rows} Decimal s = Client.fetch(); ${write} } }`), null, 'a static helper the job calls');
  fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), 'trigger T on A__c (after insert) { Handler.run(Trigger.new); }');
  fs.rmSync(path.join(dir, 'classes', 'Client.cls'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a class write belongs to the entry of the method it is in: a sync call runs its closure, a queued one its job', () => {
  const { triggerGraph } = require('../automation-scan/read');
  const http = 'new Http().send(new HttpRequest());';
  const ups = (f, v) => `List<A__c> ups = new List<A__c>(); for (Id i : ids) { ups.add(new A__c(Id = i, ${f} = '${v}')); } update ups;`;
  const run = (body, cls, field = 'S__c') => chain(triggerGraph('T', `trigger T on A__c (after insert) { ${body} }`, null, new Map([['h', { name: 'H', src: cls, source: 'classes/H.cls' }]]), 'triggers/T.trigger'), { object: 'A__c', event: 'insert', field });
  const last = (...a) => { const w = run(...a).lastWriter; return w && `${w.component} ${w.stage}`; };
  // A sync writing method and a separate @future(callout=true) method that writes nothing.
  const review = `public class H { public static void run(Set<Id> ids) { ${ups('S__c', 'x')} } @future(callout=true) public static void notify() { ${http} } }`;
  const r = run('H.run(Trigger.newMap.keySet()); H.notify();', review);
  assert.equal(`${r.lastWriter.component} ${r.lastWriter.stage}`, 'ApexClass:H after-triggers');
  assert.deepEqual(r.chain.filter((e) => e.component === 'ApexClass:H').map((e) => [e.stage, e.writes, e.cascades]), [['after-triggers', ['Field:A__c.S__c'], ['A__c update']], ['post-commit', [], []]], 'the future entry carries no write and no DML');
  assert.deepEqual(r.blindSpots.map((b) => b.stage), ['after-triggers', 'post-commit'], 'both entries keep the callout blind spot');
  // The async method writes another field: each field is named at its own method's stage.
  const two = `public class H { public static void run(Set<Id> ids) { ${ups('S__c', 'x')} } @future public static void later(Set<Id> ids) { ${ups('T__c', 'y')} } }`;
  assert.equal(last('H.run(Trigger.newMap.keySet()); H.later(Trigger.newMap.keySet());', two), 'ApexClass:H after-triggers');
  assert.equal(last('H.run(Trigger.newMap.keySet()); H.later(Trigger.newMap.keySet());', two, 'T__c'), 'ApexClass:H post-commit');
  // A Queueable run sync and queued: the queued job runs execute.
  const q = `public class H implements Queueable { Set<Id> ids; public static void run(Set<Id> ids) { ${ups('S__c', 'x')} } public void execute(QueueableContext c) { ${ups('T__c', 'y')} } }`;
  assert.equal(last('H.run(Trigger.newMap.keySet()); System.enqueueJob(new H());', q), 'ApexClass:H after-triggers');
  assert.equal(last('H.run(Trigger.newMap.keySet()); System.enqueueJob(new H());', q, 'T__c'), 'ApexClass:H post-commit');
  // The closure: a write in a method the called one calls is the caller's; a method the scan cannot find may run any.
  const via = `public class H { public static void run(Set<Id> ids) { save(ids); Util.other(ids); } static void save(Set<Id> ids) { ${ups('S__c', 'x')} } static void other(Set<Id> ids) { ${ups('T__c', 'z')} } }`;
  assert.equal(last('H.run(Trigger.newMap.keySet());', via), 'ApexClass:H after-triggers', 'a write in a method run calls');
  assert.equal(last('H.run(Trigger.newMap.keySet());', via, 'T__c'), null, 'a write in a method nothing calls');
  assert.deepEqual(run('H.inherited(Trigger.newMap.keySet());', via, 'T__c').lastWriter.hiddenBy, ['ApexClass:H'], 'a method not in the class: each write is possible');
});

test('a method closure follows a call on an object of its own class; a queued constructor runs now', () => {
  const { triggerGraph } = require('../automation-scan/read');
  const run = (body, cls, timing = 'before update') => chain(triggerGraph('T', `trigger T on A__c (${timing}) { ${body} }`, null, new Map([['h', { name: 'H', src: cls, source: 'classes/H.cls' }]]), 'triggers/T.trigger'), { object: 'A__c', event: timing.split(' ')[1], field: 'S__c' });
  const last = (...a) => { const w = run(...a).lastWriter; return w && `${w.component} ${w.stage}`; };
  const W = "for (A__c r : rows) { r.S__c = 'h'; }";
  const named = 'ApexClass:H before-triggers';
  // A lazy and an eager singleton, an instance call on a variable typed H, new H().m( in a method, a constructor write.
  assert.equal(last('H.getInstance().run(Trigger.new);', `public class H { static H inst; public static H getInstance() { if (inst == null) inst = new H(); return inst; } public void run(List<A__c> rows) { ${W} } }`), named, 'lazy getInstance().run()');
  assert.equal(last('H.getInstance().run(Trigger.new);', `public class H { static H inst = new H(); public static H getInstance() { return inst; } public void run(List<A__c> rows) { ${W} } }`), named, 'eager getInstance().run(): a chained call');
  assert.equal(last('H.handle(Trigger.new);', `public class H { public static void handle(List<A__c> rows) { H inst = new H(); inst.process(rows); } public void process(List<A__c> rows) { ${W} } }`), named, 'an instance call on a variable typed H');
  assert.equal(last('H.handle(Trigger.new);', `public class H { public static void handle(List<A__c> rows) { new H().process(rows); } public void process(List<A__c> rows) { ${W} } }`), named, 'new H().process() in a method');
  assert.equal(last('new H(Trigger.new).run();', `public class H { public H(List<A__c> rows) { ${W} } public void run() {} }`), named, 'a write in the constructor of new H(...).run()');
  // One shape per signal: new H( (a constructor call), a call on a field typed H, a chained ).m(.
  assert.equal(last('H.handle(Trigger.new);', `public class H { public static void handle(List<A__c> rows) { new H(rows); } public H(List<A__c> rows) { ${W} } }`), named, 'new H(rows) in a method');
  assert.equal(last('H.handle(Trigger.new);', `public class H { static H inst = new H(); public static void handle(List<A__c> rows) { inst.process(rows); } public void process(List<A__c> rows) { ${W} } }`), named, 'a call on a field typed H');
  assert.equal(last('H.handle(Trigger.new);', `public class H { static H inst = new H(); static H getInstance() { return inst; } public static void handle(List<A__c> rows) { getInstance().process(rows); } public void process(List<A__c> rows) { ${W} } }`), named, 'getInstance().process() in a method');
  assert.equal(last('H.handle(Trigger.new);', `public class H implements Runner { public static void handle(List<A__c> rows) { Runner r = new H(); r.process(rows); } public void process(List<A__c> rows) { ${W} } }`), named, 'new H() kept as an interface type');
  assert.equal(last('H.handle(Trigger.new);', `public class H { public static void handle(List<A__c> rows) { for (H x : all) { x.process(rows); } } public void process(List<A__c> rows) { ${W} } }`), named, 'a for-each variable typed H');
  assert.equal(last('H.handle(Trigger.new);', `public class H { static H inst = new H(); public static void handle(List<A__c> rows) { step(rows); } static void step(List<A__c> rows) { inst.process(rows); } public void process(List<A__c> rows) { ${W} } }`), named, 'an opaque method the called one reaches');
  assert.equal(run('H.handle(Trigger.new);', `public class H { static H inst = new H(); public static void handle(List<A__c> rows) { prep(); ${W} } static void prep() { inst.fetch(); } void fetch() { new Http().send(new HttpRequest()); } }`).lastWriter.component, null, 'a callout reached through an opaque method is before the write');
  const b = `public class H implements Database.Batchable<SObject> { static H inst = new H(); public Database.QueryLocator start(Database.BatchableContext c) { return null; } public void execute(Database.BatchableContext c, List<A__c> rows) { inst.apply(rows); } public void apply(List<A__c> rows) { ${W} } public void finish(Database.BatchableContext c) {} }`;
  assert.equal(last('Database.executeBatch(new H());', b, 'after update'), 'ApexClass:H post-commit', 'an opaque execute beside a plain start and finish');
  // Control: a call on a variable of another class is not an own-class call (the method closure still splits).
  assert.equal(last('H.handle(Trigger.new);', `public class H { public static void handle(List<A__c> rows) { Util u = new Util(); u.process(rows); } public void process(List<A__c> rows) { ${W} } }`), null, 'u.process on a Util is not H.process');
  // A queued job's declared constructor runs in the trigger's stage; execute still runs after commit.
  const q = `public class H implements Queueable { public H(List<A__c> rows) { ${W} } public void execute(QueueableContext c) {} }`;
  assert.equal(last('System.enqueueJob(new H(Trigger.new));', q, 'before insert'), named, 'a constructor write in a queued job');
  assert.deepEqual(run('System.enqueueJob(new H(Trigger.new));', q, 'before insert').chain.filter((e) => e.component === 'ApexClass:H').map((e) => [e.stage, e.writes.length]), [['before-triggers', 1], ['post-commit', 0]]);
  // One reach: a sync method's @future callee runs after commit, and its callout is not before the sync write.
  const ups = "List<A__c> ups = new List<A__c>(); for (Id i : ids) { ups.add(new A__c(Id = i, S__c = 'x')); } update ups;";
  assert.equal(last('H.run(Trigger.newMap.keySet());', `public class H { public static void run(Set<Id> ids) { later(ids); } @future public static void later(Set<Id> ids) { ${ups} } }`, 'after update'), 'ApexClass:H post-commit', 'an @future callee of a sync method');
  assert.equal(last('new H().run(Trigger.newMap.keySet());', `public class H { public void run(Set<Id> ids) { later(ids); } @future public static void later(Set<Id> ids) { ${ups} } }`, 'after update'), 'ApexClass:H post-commit', 'an @future callee of a chained call');
  assert.equal(last('H.run(Trigger.newMap.keySet());', `public class H { public static void run(Set<Id> ids) { notify(); ${ups} } @future(callout=true) static void notify() { new Http().send(new HttpRequest()); } }`, 'after update'), 'ApexClass:H after-triggers', 'an @future callee callout is not on the sync path');
  // An @future callee of a queued job's execute, start, finish or constructor runs after commit too.
  assert.equal(last('System.enqueueJob(new H(Trigger.newMap.keySet()));', `public class H implements Queueable { Set<Id> ids; public H(Set<Id> s) { ids = s; } public void execute(QueueableContext c) { stamp(ids); } @future static void stamp(Set<Id> ids) { ${ups} } }`, 'after update'), 'ApexClass:H post-commit', 'an @future callee of a queued execute');
  assert.equal(last('Database.executeBatch(new H());', `public class H implements Database.Batchable<SObject> { public Database.QueryLocator start(Database.BatchableContext c) { return null; } public void execute(Database.BatchableContext c, List<A__c> rows) {} public void finish(Database.BatchableContext c) { later(new Set<Id>()); } @future static void later(Set<Id> ids) { ${ups} } }`, 'after update'), 'ApexClass:H post-commit', 'an @future callee of a batch finish');
  assert.equal(last('System.enqueueJob(new H(Trigger.newMap.keySet()));', `public class H implements Queueable { public H(Set<Id> ids) { later(ids); } public void execute(QueueableContext c) {} @future static void later(Set<Id> ids) { ${ups} } }`, 'after update'), 'ApexClass:H post-commit', 'an @future callee of a queued constructor');
  // A write outside every method goes to the call's main group only; an @future callee is left to post-commit.
  const writing = (...a) => run(...a).chain.filter((e) => e.component === 'ApexClass:H' && e.writesField).map((e) => e.stage);
  const inner = `public class Inner { public void w(Set<Id> ids) { ${ups} } }`;
  assert.equal(last('H.run(Trigger.newMap.keySet());', `public class H { public static void run(Set<Id> ids) { new Inner().w(ids); later(ids); } @future static void later(Set<Id> ids) { } ${inner} }`, 'after update'), 'ApexClass:H after-triggers', 'an inner-class write is not copied into the future group');
  assert.deepEqual(writing('new H().run(Trigger.newMap.keySet());', `public class H { public void run(Set<Id> ids) { later(ids); } @future static void later(Set<Id> ids) { ${ups} } }`, 'after update'), ['post-commit'], 'a sync group leaves an @future callee to the future group');
  assert.deepEqual(run('new H().run(Trigger.newMap.keySet());', `public class H { public void run(Set<Id> ids) { Log.add(this); } void x(Set<Id> ids) { later(ids); } @future static void later(Set<Id> ids) { ${ups} } }`, 'after update').lastWriter.hiddenBy, ['ApexClass:H'], 'an @future callee no future group holds may run when run() hands the object on');
  assert.deepEqual(writing('System.enqueueJob(new H(Trigger.newMap.keySet()));', `public class H implements Queueable { Set<Id> ids; H next; public H(Set<Id> s) { ids = s; this.next = new H(new Set<Id>()); } public void execute(QueueableContext c) { ${ups} } }`, 'after update'), ['post-commit'], 'an opaque queued constructor does not run execute before commit');
  assert.equal(last('System.enqueueJob(new H(Trigger.newMap.keySet()));', `public class H implements Queueable { Set<Id> ids; H next; public H(Set<Id> s) { ids = s; init(s); this.next = new H(new Set<Id>()); } void init(Set<Id> ids) { ${ups} } public void execute(QueueableContext c) {} }`, 'after update'), 'ApexClass:H after-triggers', 'an opaque queued constructor still carries the helper it calls');
  assert.equal(last('H.run(Trigger.newMap.keySet());', `public class H { public static void run(Set<Id> ids) { later(ids); other(ids); } @future static void later(Set<Id> ids) { ${ups} } @future static void other(Set<Id> ids) { new H(); } }`, 'after update'), 'ApexClass:H post-commit', 'a future group keeps its own @future callees');
  assert.deepEqual(writing('System.enqueueJob(new H(Trigger.newMap.keySet()));', `public class H implements Queueable { Set<Id> ids; public H(Set<Id> s) { ids = s; } public void execute(QueueableContext c) { new Inner().w(ids); } ${inner} }`, 'after update'), ['post-commit'], 'an inner-class write is not copied into a queued constructor group');
});

test('scan.js: a write under a static once-guard is unsure unless the state says one record; the guard class is the blind spot', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  fs.mkdirSync(path.join(dir, 'classes'));
  const out = path.join(dir, 'out.json');
  const rec = path.join(dir, 'state.json');
  const loop = "List<A__c> ups = new List<A__c>(); for (A__c r : rows) { ups.add(new A__c(Id = r.Id, S__c = 'x')); } update ups;";
  // trigger: the trigger body; classes: { name: source }; state: the A__c record state, or none.
  const run = (trigger, classes, state) => {
    for (const f of fs.readdirSync(path.join(dir, 'classes'))) fs.rmSync(path.join(dir, 'classes', f));
    fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), trigger);
    for (const [n, src] of Object.entries(classes)) fs.writeFileSync(path.join(dir, 'classes', `${n}.cls`), src);
    const args = [dir, '--object', 'A__c', '--event', 'insert', '--field', 'S__c', '--out', out];
    if (state) { fs.writeFileSync(rec, JSON.stringify({ A__c: state })); args.push('--record', rec); }
    scan.main(args);
    const r = JSON.parse(fs.readFileSync(out, 'utf8'));
    return { named: r.lastWriter.component, spots: r.blindSpots.map((b) => b.component), hidden: r.lastWriter.hiddenBy ?? [] };
  };
  const G = { G: 'public class G { public static Boolean ran = false; public static Integer n = 0; }' };
  const flag = `trigger T on A__c (after insert) { List<A__c> rows = Trigger.new; if (!G.ran) { G.ran = true; ${loop} } }`;
  assert.deepEqual(run(flag, G), { named: null, spots: ['ApexClass:G'], hidden: ['ApexClass:G'] }, 'flag in the trigger, no state: unsure');
  assert.deepEqual(run(flag, G, { count: 201 }).named, null, 'count 201');
  assert.deepEqual(run(flag, G, { rows: ['OK', 'FAIL'] }).named, null, 'two rows');
  assert.deepEqual(run(flag, G, { count: 1 }), { named: 'ApexTrigger:T', spots: [], hidden: [] }, 'count 1: one run, named');
  assert.equal(run(flag, G, { rows: ['OK'] }).named, 'ApexTrigger:T', 'one row: one run, named');
  for (const count of ['1', 0, -1, 1.5]) assert.throws(() => run(flag, G, { count }), /A__c\.count must be a positive integer/, `count ${JSON.stringify(count)}`);
  assert.throws(() => run(flag, G, { rows: 'OK' }), /A__c\.rows must be a non-empty list/, 'rows not a list');
  assert.throws(() => run(flag, G, { rows: [] }), /A__c\.rows must be a non-empty list/, 'rows empty');
  assert.throws(() => run(flag, G, { count: 1, rows: ['OK', 'FAIL'] }), /A__c\.count and A__c\.rows\.length differ/, 'count and rows disagree');
  assert.equal(run(flag, G, { count: 1, rows: ['OK'] }).named, 'ApexTrigger:T', 'count and rows agree: named');
  const dmlOnly = "trigger T on A__c (after insert) { List<A__c> ups = new List<A__c>(); for (A__c r : Trigger.new) { ups.add(new A__c(Id = r.Id, S__c = 'x')); } if (!G.ran) { G.ran = true; update ups; } }";
  assert.deepEqual(run(dmlOnly, G), { named: null, spots: ['ApexClass:G'], hidden: ['ApexClass:G'] }, 'rows built outside, saved inside the guard');
  assert.deepEqual(require('../automation-scan/read').read(dir).edges.filter((e) => e.kind === 'dml').map((e) => e.guard), ['ApexClass:G']);
  const counter = "trigger T on A__c (before insert) { G.n++; if (G.n <= 5) { for (A__c r : Trigger.new) { r.S__c = 'x'; } } }";
  assert.deepEqual(run(counter, G), { named: null, spots: ['ApexClass:G'], hidden: ['ApexClass:G'] }, 'counter in a before trigger');
  const handler = 'trigger T on A__c (after insert) { Handler.run(Trigger.new); }';
  const guarded = `public class Handler { public static void run(List<A__c> rows) { if (!G.ran) { G.ran = true; ${loop} } } }`;
  assert.deepEqual(run(handler, { ...G, Handler: guarded }).spots, ['ApexClass:G'], 'guard in a handler one level down');
  assert.equal(run(handler, { ...G, Handler: guarded }).named, null);
  const inMemory = "public class Handler { public static void run(List<A__c> rows) { if (!G.ran) { G.ran = true; for (A__c r : rows) { r.S__c = 'x'; } } } }";
  assert.equal(run('trigger T on A__c (before insert) { Handler.run(Trigger.new); }', { ...G, Handler: inMemory }).named, null, 'in-memory write in a guarded handler');
  const early = `public class Handler { public static Boolean done = false; public static void run(List<A__c> rows) { if (done) return; done = true; ${loop} } }`;
  assert.deepEqual(run(handler, { Handler: early }), { named: null, spots: ['ApexClass:Handler'], hidden: ['ApexClass:Handler'] }, 'early return on an unqualified static');
  // A re-entry guard sets the flag back before its scope ends: every trigger run writes, so the writer is sure.
  const Ctl = { Ctl: 'public class Ctl { public static Boolean running = false; public static Integer depth = 0; }' };
  const reentry = `trigger T on A__c (after insert) { List<A__c> rows = Trigger.new; if (!Ctl.running) { Ctl.running = true; ${loop} Ctl.running = false; } }`;
  assert.deepEqual(run(reentry, Ctl), { named: 'ApexTrigger:T', spots: [], hidden: [] }, 'self-resetting flag, no state');
  assert.equal(run(reentry, Ctl, { count: 201 }).named, 'ApexTrigger:T', 'self-resetting flag, count 201');
  const reentryReturn = `public class Handler { public static Boolean busy = false; public static void run(List<A__c> rows) { if (busy) return; busy = true; ${loop} busy = false; } }`;
  assert.equal(run(handler, { Handler: reentryReturn }).named, 'ApexClass:Handler', 'early return, flag set back at the end of the method');
  const depth = `trigger T on A__c (after insert) { List<A__c> rows = Trigger.new; if (Ctl.depth < 2) { Ctl.depth++; ${loop} Ctl.depth--; } }`;
  assert.equal(run(depth, Ctl).named, 'ApexTrigger:T', 'counter decremented back');
  const keyed = "public class Handler { public static Set<Id> seen = new Set<Id>(); public static void run(List<A__c> rows) { List<A__c> ups = new List<A__c>(); for (A__c r : rows) { if (!seen.contains(r.Id)) { ups.add(new A__c(Id = r.Id, S__c = 'x')); } } update ups; for (A__c r : rows) { seen.add(r.Id); } } }";
  assert.equal(run(handler, { Handler: keyed }).named, 'ApexClass:Handler', 'control: a keyed Set<Id> guard is not a once-guard');
  const lastId = "public class Handler { public static Id lastId; public static void run(List<A__c> rows) { for (A__c r : rows) { if (lastId != r.Id) { lastId = r.Id; update new A__c(Id = r.Id, S__c = 'x'); } } } }";
  assert.equal(run(handler, { Handler: lastId }).named, 'ApexClass:Handler', 'control: a static Id compared to the record is keyed, not a flag or counter');
  const config = `public class Handler { public static Boolean enabled = true; public static void run(List<A__c> rows) { if (enabled) { ${loop} } } }`;
  assert.equal(run(handler, { Handler: config }).named, 'ApexClass:Handler', 'control: a flag read but never set is not a guard');
  const read = require('../automation-scan/read').read(dir);
  assert.ok(!read.nodes.some((n) => n.staticGuard), 'control: no guard node without a guard');
  run(flag, G);
  assert.deepEqual(require('../automation-scan/read').read(dir).nodes.filter((n) => n.staticGuard).map((n) => n.id), ['ApexClass:G']);
  // G is also a handler another trigger calls: its full node (here a callout blind spot) is kept beside the guard flag.
  fs.writeFileSync(path.join(dir, 'classes', 'G.cls'), 'public class G { public static Boolean ran = false; public static void ping() { new Http().send(new HttpRequest()); } }');
  fs.writeFileSync(path.join(dir, 'triggers', 'A.trigger'), 'trigger A on A__c (before insert) { G.ping(); }');
  const g = require('../automation-scan/read').read(dir).nodes.find((n) => n.id === 'ApexClass:G');
  assert.deepEqual([g.staticGuard, g.blindSpot], [true, true]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a static guard first run in a cascaded save is read as one run: its writer is named (the nested count is not known)', () => {
  const g = (from) => ({
    nodes: [trig('TA', 'A__c', ['after insert']), trig('TB', 'B__c', ['after insert'])],
    edges: [dml('ApexTrigger:TA', 'B__c', 'insert'), writes(from, 'A__c.S__c', { guard: 'ApexClass:G' })],
  });
  const nested = chain(g('ApexTrigger:TB'), { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual([nested.lastWriter.component, nested.blindSpots], ['ApexTrigger:TB', []]);
  const root = chain(g('ApexTrigger:TA'), { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual([root.lastWriter.component, root.blindSpots.map((b) => [b.component, b.stage])], [null, [['ApexClass:G', 'after-triggers']]], 'control: in the root save it is unsure');
});

test('a static flag guard runs once per transaction: a later run writes nothing and starts no save; a cycle back into the stack stays', () => {
  const { read } = require('../automation-scan/read');
  const cases = path.join(__dirname, 'automation-scan', 'cases');
  const shape = (r) => r.chain.map((e) => [e.save, e.component.split(':')[1], e.writesField, e.guardSet?.rule ?? null]);
  // Reached again through another object: the nested after update set the guard, so the resumed after insert writes last.
  const c86 = chain(read(path.join(cases, '86-nested-after-update-before-after-insert')), { object: 'ScanCase86__c', event: 'insert', field: 'Last__c' });
  assert.equal(c86.lastWriter.component, 'ApexTrigger:ScanCase86AfterInsert');
  assert.deepEqual(shape(c86), [
    [0, 'ScanCase86AfterInsert', false, null], [1, 'ScanCase86BAfterInsert', true, null], [2, 'ScanCase86AfterUpdate', true, null],
    [3, 'ScanCase86AfterUpdate', false, 'static-once-per-transaction'], [0, 'ScanCase86AfterInsert', true, null],
    [4, 'ScanCase86AfterUpdate', false, 'static-once-per-transaction'],
  ]);
  assert.equal(c86.cycles.length, 1, 'save 4 starts no save 5, so no second cycle');
  // Reached again through itself: the nested run writes nothing, and its update back into the stack still closes the cycle.
  const c58 = chain(read(path.join(cases, '58-after-trigger-self-update-static-guard')), { object: 'ScanCase58__c', event: 'insert', field: 'Last__c', record: { ScanCase58__c: { count: 1 } } });
  assert.deepEqual(shape(c58), [[0, 'ScanCase58AfterSelf', true, null], [1, 'ScanCase58AfterSelf', false, 'static-once-per-transaction']]);
  assert.deepEqual([c58.lastWriter.component, c58.lastWriter.at, c58.cycles.map((c) => c.path.length)], ['ApexTrigger:ScanCase58AfterSelf', [8], [2]]);
  // read.js marks a Boolean flag guard `once`, never an Integer counter (case 72).
  const onceOf = (c) => [...new Set(read(path.join(cases, c)).edges.filter((e) => e.guard).map((e) => !!e.once))];
  assert.deepEqual([onceOf('86-nested-after-update-before-after-insert'), onceOf('72-static-counter-across-bulk-batches')], [[true], [false]]);

  // The same 86 shape inline: TU's guard is a Boolean flag (once) or a counter (no once, out of scope: every run writes).
  const g = (once, tu = 'TU') => ({
    nodes: [trig('TI', 'A__c', ['after insert']), trig('TB', 'B__c', ['after insert']), trig(tu, 'A__c', ['after update'])],
    edges: [dml('ApexTrigger:TI', 'B__c', 'insert', { at: 10 }), writes('ApexTrigger:TI', 'A__c.S__c', { at: 20 }), dml('ApexTrigger:TI', 'A__c', 'update', { at: 30 }),
      writes('ApexTrigger:TB', 'A__c.S__c'), dml('ApexTrigger:TB', 'A__c', 'update'),
      writes(`ApexTrigger:${tu}`, 'A__c.S__c', { guard: 'ApexClass:G', ...once }), dml(`ApexTrigger:${tu}`, 'A__c', 'update', { guard: 'ApexClass:G', ...once })],
  });
  const at = { object: 'A__c', event: 'insert', field: 'S__c' };
  assert.equal(chain(g({ once: 'ApexClass:G.f' }), at).lastWriter.component, 'ApexTrigger:TI');
  assert.equal(chain(g({}), at).lastWriter.component, 'ApexTrigger:TU', 'control: a counter guard is not modelled, every run writes');
  // The once key is per component: another component under the same flag still writes.
  const two = g({ once: 'ApexClass:G.f' });
  two.nodes.push(trig('TU2', 'A__c', ['after update']));
  two.edges.push(writes('ApexTrigger:TU2', 'A__c.S__c', { guard: 'ApexClass:G', once: 'ApexClass:G.f' }));
  const tu2 = chain(two, at).chain.find((e) => e.component === 'ApexTrigger:TU2');
  // TU's update nests save 3 before TU2's turn in save 2, so TU2 first runs (and sets its flag) in save 3.
  assert.deepEqual([tu2.save, tu2.writesField, tu2.guardSet], [3, true, undefined], 'a second component under the same class is not spent');
  // Queued work runs in its own transaction, where statics start again: its guarded write stands.
  const q = { nodes: [...g({ once: 'ApexClass:G.f' }).nodes, { id: 'ApexClass:Q', type: 'ApexClass', queueable: true, limits: [] }],
    edges: [...g({ once: 'ApexClass:G.f' }).edges, { from: 'ApexTrigger:TU', to: 'ApexClass:Q', kind: 'calls', confidence: 'inferred' }, writes('ApexClass:Q', 'A__c.S__c', { guard: 'ApexClass:G', once: 'ApexClass:G.f' })] };
  assert.deepEqual([chain(q, at).lastWriter.component, chain(q, at).lastWriter.stage], ['ApexClass:Q', 'post-commit']);
});

test('scan.js: a guarded write in work queued from the root save is not unsure: the job runs in its own transaction', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  fs.mkdirSync(path.join(dir, 'classes'));
  const out = path.join(dir, 'out.json');
  const run = (trigger, cls) => {
    fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), trigger);
    fs.writeFileSync(path.join(dir, 'classes', 'G.cls'), 'public class G { public static Boolean ran = false; }');
    fs.writeFileSync(path.join(dir, 'classes', 'J.cls'), cls);
    scan.main([dir, '--object', 'A__c', '--event', 'insert', '--field', 'S__c', '--out', out]);
    const r = JSON.parse(fs.readFileSync(out, 'utf8'));
    return [r.lastWriter.component, r.lastWriter.stage, r.blindSpots.map((b) => b.component)];
  };
  const body = "List<A__c> rows = [SELECT Id FROM A__c]; if (!G.ran) { G.ran = true; List<A__c> ups = new List<A__c>(); for (A__c r : rows) { ups.add(new A__c(Id = r.Id, S__c = 'x')); } update ups; }";
  const queueable = `public class J implements Queueable { public void execute(QueueableContext c) { ${body} } }`;
  assert.deepEqual(run('trigger T on A__c (before insert) { System.enqueueJob(new J()); }', queueable), ['ApexClass:J', 'post-commit', []], 'queueable from a root before trigger');
  const future = `public class J { @future public static void go() { ${body} } }`;
  assert.deepEqual(run('trigger T on A__c (before insert) { J.go(); }', future), ['ApexClass:J', 'post-commit', []], 'future method from a root before trigger');
  const sync = `public class J { public static void go() { ${body} } }`;
  assert.deepEqual(run('trigger T on A__c (before insert) { J.go(); }', sync), [null, 'before-triggers', ['ApexClass:G']], 'control: the same guard called in the save is unsure');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a flag set right after its guarded block, in the same block, is a once-guard: the later run is spent', () => {
  const { read } = require('../automation-scan/read');
  // Case 89: the before trigger sets the flag after its block, so its before update run in the cascade writes nothing.
  const c89 = read(path.join(__dirname, 'automation-scan', 'cases', '89-once-flag-set-outside-its-block'));
  const at = { object: 'ScanCase89__c', event: 'insert', field: 'Last__c' };
  for (const record of [undefined, { ScanCase89__c: { Last__c: null, Trace__c: null, count: 1 } }]) {
    assert.equal(chain(c89, { ...at, record }).lastWriter.component, 'ApexTrigger:ScanCase89AfterInsert', record ? 'with the state' : 'without it');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  try {
    for (const s of ['triggers', 'classes']) fs.mkdirSync(path.join(dir, s));
    fs.writeFileSync(path.join(dir, 'classes', 'G.cls'), 'public class G { public static Boolean done = false; }');
    const onceOf = (tail) => {
      fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), `trigger T on A__c (before insert) { if (!G.done) { for (A__c r : Trigger.new) { r.S__c = 't'; } } ${tail} }`);
      return read(dir).edges.filter((e) => e.kind === 'writes' && e.guard).map((e) => e.once ?? false);
    };
    assert.deepEqual(onceOf('G.done = true;'), ['ApexClass:G.done'], 'set after the block, same level');
    assert.deepEqual(onceOf("if (Trigger.new.size() > 1) { G.done = true; }"), [false], 'control: set after the block under another if');
    assert.deepEqual(onceOf('for (A__c r : Trigger.new) { G.done = true; }'), [false], 'control: set after the block inside a loop');
    // An early return is not a block: the flag's class-level declaration after the method is not a set after it.
    fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), 'trigger T on A__c (before insert) { H.run(Trigger.new); }');
    fs.writeFileSync(path.join(dir, 'classes', 'H.cls'), "public class H { public static void run(List<A__c> rows) { if (done) return; for (A__c r : rows) { r.S__c = 'h'; } } public static Boolean done = false; public static void stop() { done = true; } }");
    assert.deepEqual(read(dir).edges.filter((e) => e.kind === 'writes' && e.guard).map((e) => e.once ?? false), [false], 'control: an early-return guard set only in another method');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a save started before an inserted record is saved (step 7) cannot write it: the before writer stays last', () => {
  const { read } = require('../automation-scan/read');
  // Case 92: the before handler updates the parent; the parent's trigger queries children before the new row exists.
  const c92 = read(path.join(__dirname, 'automation-scan', 'cases', '92-before-handler-sets-new-rows-and-runs-dml'));
  const r92 = chain(c92, { object: 'ScanCase92__c', event: 'insert', field: 'Last__c' });
  assert.equal(r92.lastWriter.component, 'ApexClass:ScanCase92Handler', 'case 92');
  const pa = r92.chain.find((e) => e.component === 'ApexTrigger:ScanCase92PAfter');
  assert.deepEqual([pa.writesField, !!pa.missesRecord], [false, true], 'the parent trigger runs but misses the new row');
  const g = (timing, own = true) => ({
    nodes: [trig('T', 'A__c', [`${timing} insert`, `${timing} update`]), trig('PA', 'P__c', ['after update']), { ...flow('F', 'A__c', 'after', ['insert']), entry: { filters: [{ field: 'S__c', operator: 'IsNull', value: { booleanValue: 'true' } }] } }],
    edges: [...(own ? [writes('ApexTrigger:T', 'A__c.S__c')] : []), dml('ApexTrigger:T', 'P__c', 'update'), writes('ApexTrigger:PA', 'A__c.S__c'), writes('ApexTrigger:PA', 'P__c.S__c')],
  });
  const record = { A__c: { S__c: null } };
  const before = chain(g('before'), { object: 'A__c', event: 'insert', field: 'S__c', record });
  assert.equal(before.lastWriter.component, 'ApexTrigger:T', 'before insert: PA cannot find the new row');
  const flowOf = (own) => chain(g('before', own), { object: 'A__c', event: 'insert', field: 'S__c', record }).chain.find((e) => e.component === 'Flow:F').criteria;
  assert.equal(flowOf(false), true, 'a write that misses the new row leaves S__c read from the state');
  assert.equal(flowOf(true), UNKNOWN, "control: the root trigger's own write is not read from the state");
  assert.equal(chain(g('after'), { object: 'A__c', event: 'insert', field: 'S__c' }).lastWriter.component, 'ApexTrigger:PA', 'control: after insert the row is saved');
  assert.equal(chain(g('before'), { object: 'A__c', event: 'update', field: 'S__c' }).lastWriter.component, 'ApexTrigger:PA', 'control: on update the row exists');
  assert.equal(chain(g('before'), { object: 'A__c', event: 'insert', field: 'P__c.S__c' }).lastWriter.component, 'ApexTrigger:PA', 'control: a field on the parent is not the new row');
});

test('work queued from a save started before step 7 runs after the commit, so it finds the inserted record', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-unborn-async-'));
  try {
    const put = (sub, name, text) => { fs.mkdirSync(path.join(dir, sub), { recursive: true }); fs.writeFileSync(path.join(dir, sub, name), text); };
    put('triggers', 'BI.trigger', 'trigger BI on A__c (before insert) { update [SELECT Id FROM P__c LIMIT 1]; }');
    put('triggers', 'PA.trigger', 'trigger PA on P__c (after update) { System.enqueueJob(new J()); }');
    const ups = "List<A__c> rows = [SELECT Id FROM A__c]; for (A__c r : rows) { r.S__c = 'j'; } update rows;";
    const out = path.join(dir, 'out.json');
    const run = (cls) => {
      put('classes', 'J.cls', cls);
      scan.main([dir, '--object', 'A__c', '--event', 'insert', '--field', 'S__c', '--out', out]);
      return JSON.parse(fs.readFileSync(out, 'utf8')).chain.filter((e) => e.component === 'ApexClass:J').map((e) => [e.stage, e.writesField, !!e.missesRecord]);
    };
    assert.deepEqual(run(`public class J implements Queueable { public void execute(QueueableContext c) { ${ups} } }`), [['post-commit', true, false]], 'a queued job runs after the commit');
    assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).lastWriter.component, 'ApexClass:J');
    put('triggers', 'PA.trigger', 'trigger PA on P__c (after update) { J.go(); }');
    assert.deepEqual(run(`public class J { public static void go() { ${ups} } }`), [['after-triggers', false, true]], 'control: a sync call in the same save misses the new row');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a cascaded insert of the root object writes its new rows, not the checked record', () => {
  const { read } = require('../automation-scan/read');
  // Case 96: the before update handler sets its own row and inserts another; the before insert trigger writes only that one.
  const c96 = read(path.join(__dirname, 'automation-scan', 'cases', '96-handler-sets-own-row-and-inserts-another'));
  const r96 = chain(c96, { object: 'ScanCase96__c', event: 'update', field: 'Last__c' });
  assert.equal(r96.lastWriter.component, 'ApexClass:ScanCase96Handler', 'case 96');
  const bi = r96.chain.find((e) => e.component === 'ApexTrigger:ScanCase96BeforeInsert');
  assert.deepEqual([bi.writesField, !!bi.missesRecord], [false, true], 'the insert trigger runs but misses the checked row');
  // F (after update) inserts A__c; TI writes S__c on the inserted rows, or (after insert) on queried rows it updates.
  const g = (ti, w, d = []) => ({
    nodes: [{ ...flow('F', 'A__c', 'after', ['update']) }, trig('TI', 'A__c', [ti])],
    edges: [writes('Flow:F', 'A__c.S__c'), dml('Flow:F', 'A__c', 'insert'), writes('ApexTrigger:TI', 'A__c.S__c', w), ...d],
  });
  assert.equal(chain(g('before insert', { at: 10 }), { object: 'A__c', event: 'update', field: 'S__c' }).lastWriter.component, 'Flow:F', 'before insert: Trigger.new is the new row');
  assert.equal(chain(g('after insert', { at: 10 }, [dml('ApexTrigger:TI', 'A__c', 'insert', { at: 20 })]), { object: 'A__c', event: 'update', field: 'S__c' }).lastWriter.component, 'Flow:F', 'a row it inserts is new too');
  assert.equal(chain(g('after insert', { at: 10 }, [dml('ApexTrigger:TI', 'A__c', 'update', { at: 20 })]), { object: 'A__c', event: 'update', field: 'S__c' }).lastWriter.component, 'ApexTrigger:TI', 'control: an update it carries the write to can reach the checked row');
  assert.equal(chain(g('before insert', { at: 10 }, [writes('ApexTrigger:TI', 'B__c.S__c', { at: 30 })]), { object: 'A__c', event: 'update', field: 'B__c.S__c' }).lastWriter.component, 'ApexTrigger:TI', 'control: a field on another object is not the new row');
});

test('a write to a cascaded insert\'s new rows leaves the root record state readable for a later root flow', () => {
  // U (after update) inserts A__c; TI writes Amount__c on the new rows (before insert) or, after insert, on queried rows it updates.
  // G (root after-save flow) runs only when Amount__c > 10; the state says 5.
  const g = (ti, d = []) => ({
    nodes: [trig('U', 'A__c', ['after update']), trig('TI', 'A__c', [ti]), { ...flow('G', 'A__c', 'after', ['update']), entry: { formula: 'Amount__c > 10' } }],
    edges: [dml('ApexTrigger:U', 'A__c', 'insert', { ops: ['after update'] }), writes('ApexTrigger:TI', 'A__c.Amount__c', { at: 10 }), writes('Flow:G', 'A__c.S__c'), ...d],
  });
  const opts = { object: 'A__c', event: 'update', field: 'S__c', record: { A__c: { Amount__c: 5 } } };
  const r = chain(g('before insert'), opts);
  assert.deepEqual([r.dropped.map((x) => x.component), r.lastWriter], [['Flow:G'], null], 'the state decides G: false, dropped');
  const c = chain(g('after insert', [dml('ApexTrigger:TI', 'A__c', 'update', { at: 20 })]), opts);
  assert.equal(c.chain.find((e) => e.component === 'Flow:G').criteria, UNKNOWN, 'control: an update of other rows may change the checked record');
});

test('an update of rows built with Trigger.new Ids in a cascaded insert of the root object writes the new rows', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-trigger-rows-'));
  try {
    const put = (sub, name, text) => { fs.mkdirSync(path.join(dir, sub), { recursive: true }); fs.writeFileSync(path.join(dir, sub, name), text); };
    put('triggers', 'U.trigger', "trigger U on A__c (after update) { insert new A__c(Name = 'n'); }");
    const out = path.join(dir, 'out.json');
    const run = (rows, id = 'r.Id') => {
      put('triggers', 'TI.trigger', `trigger TI on A__c (after insert) { List<A__c> ups = new List<A__c>(); for (A__c r : ${rows}) { ups.add(new A__c(Id = ${id}, S__c = 'i')); } update ups; }`);
      scan.main([dir, '--object', 'A__c', '--event', 'update', '--field', 'S__c', '--out', out]);
      return JSON.parse(fs.readFileSync(out, 'utf8')).lastWriter?.component ?? null;
    };
    assert.equal(run('Trigger.new'), null, 'the update saves the inserted rows, not the checked record');
    assert.equal(run('Trigger.newMap.values()'), null, 'Trigger.newMap.values() holds the same rows');
    assert.equal(run('Trigger.new', 'Trigger.new[0].Id'), null, 'an Id read from Trigger.new by index is a new row too');
    assert.equal(run('Trigger.new', 'Trigger.new[0].Parent__c'), 'ApexTrigger:TI', 'a lookup read from a Trigger.new row is another record');
    assert.equal(run("[SELECT Id FROM A__c WHERE Name = 'x']"), 'ApexTrigger:TI', 'control: queried rows can be the checked record');
    put('triggers', 'TI.trigger', "trigger TI on A__c (after insert) { List<A__c> ups = new List<A__c>(); for (A__c r : Trigger.new) ups.add(new A__c(Id = r.Id, S__c = 'i')); update ups; }");
    scan.main([dir, '--object', 'A__c', '--event', 'update', '--field', 'S__c', '--out', out]);
    assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).lastWriter, null, 'a loop with no braces holds the row too');
    const twoStep = (rows, rebind = '') => {
      put('triggers', 'TI.trigger', `trigger TI on A__c (after insert) { List<A__c> ups = new List<A__c>(); for (A__c r : ${rows}) { A__c u = new A__c(Id = r.Id); ${rebind}u.S__c = 'i'; ups.add(u); } update ups; }`);
      scan.main([dir, '--object', 'A__c', '--event', 'update', '--field', 'S__c', '--out', out]);
      return JSON.parse(fs.readFileSync(out, 'utf8')).lastWriter?.component ?? null;
    };
    assert.equal(twoStep('Trigger.new'), null, 'u = new A__c(Id = r.Id); u.S__c = x saves the inserted rows too');
    assert.equal(twoStep("[SELECT Id FROM A__c WHERE Name = 'x']"), 'ApexTrigger:TI', 'control: the two-step form over queried rows can be the checked record');
    assert.equal(twoStep('Trigger.new', "u = [SELECT Id FROM A__c WHERE Name = 'p' LIMIT 1]; "), 'ApexTrigger:TI', 'u rebound to a queried row after the new is another record');
    put('triggers', 'TI.trigger', "trigger TI on A__c (after insert) { List<A__c> ups = new List<A__c>(); for (A__c r : Trigger.new) { A__c u = new A__c(Id = r.Id); u.Name = 'a'; ups.add(u); } for (A__c u : [SELECT Id FROM A__c WHERE Name = 'p']) { u.S__c = 'x'; ups.add(u); } update ups; }");
    scan.main([dir, '--object', 'A__c', '--event', 'update', '--field', 'S__c', '--out', out]);
    assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).lastWriter?.component ?? null, 'ApexTrigger:TI', 'a later loop that declares u again binds it to queried rows');
    assert.equal(twoStep('Trigger.new', "U = [SELECT Id FROM A__c WHERE Name = 'p' LIMIT 1]; "), 'ApexTrigger:TI', 'Apex names ignore case: U = <a query> rebinds u');
    put('triggers', 'TI.trigger', "trigger TI on A__c (after insert) { List<A__c> ups = new List<A__c>(); for (A__c r : Trigger.new) { A__c u = new A__c(Id = r.Id); u.Name = 'a'; ups.add(u); } for (A__c U : [SELECT Id FROM A__c WHERE Name = 'p']) { u.S__c = 'x'; ups.add(u); } update ups; }");
    scan.main([dir, '--object', 'A__c', '--event', 'update', '--field', 'S__c', '--out', out]);
    assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).lastWriter?.component ?? null, 'ApexTrigger:TI', 'Apex names ignore case: a loop that declares U binds u');
    // H.a() loops Trigger.new as r; H.b() loops queried rows under the same name: b's r is another record.
    put('triggers', 'TI.trigger', 'trigger TI on A__c (after insert) { H.a(); H.b(); }');
    const h = (rows) => {
      put('classes', 'H.cls', `public class H { public static void a() { for (A__c r : Trigger.new) { System.debug(r.Name); } } public static void b() { List<A__c> ups = new List<A__c>(); for (A__c r : ${rows}) { ups.add(new A__c(Id = r.Id, S__c = 'x')); } update ups; } }`);
      scan.main([dir, '--object', 'A__c', '--event', 'update', '--field', 'S__c', '--out', out]);
      return JSON.parse(fs.readFileSync(out, 'utf8')).lastWriter?.component ?? null;
    };
    assert.equal(h("[SELECT Id FROM A__c WHERE Name = 'x']"), 'ApexClass:H', 'a Trigger.new loop name in another method does not make queried rows the new rows');
    assert.equal(h('Trigger.new'), null, 'control: the same loop over Trigger.new saves the new rows');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a component that writes both the new rows and queried rows of a cascaded insert still reaches the checked record', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-trigger-both-'));
  try {
    const put = (sub, name, text) => { fs.mkdirSync(path.join(dir, sub), { recursive: true }); fs.writeFileSync(path.join(dir, sub, name), text); };
    put('triggers', 'U.trigger', "trigger U on A__c (after update) { insert new A__c(Name = 'n'); }");
    put('triggers', 'TI.trigger', "trigger TI on A__c (after insert) { List<A__c> ups = new List<A__c>(); for (A__c r : Trigger.new) { ups.add(new A__c(Id = r.Id, S__c = 'i')); } for (A__c o : [SELECT Id FROM A__c WHERE Name = 'p']) { o.S__c = 'x'; ups.add(o); } update ups; }");
    const out = path.join(dir, 'out.json');
    scan.main([dir, '--object', 'A__c', '--event', 'update', '--field', 'S__c', '--out', out]);
    const r = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(r.lastWriter?.component ?? null, 'ApexTrigger:TI', 'the queried rows may be the checked record');
    assert.equal(r.chain.find((e) => e.component === 'ApexTrigger:TI').missesRecord, undefined, 'one write reaches it, so the component does not miss it');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a filtered flow update in a cascaded insert of the root object is a possible writer, not a sure one', () => {
  const { read } = require('../automation-scan/read');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-flow-rows-'));
  try {
    const put = (sub, name, text) => { fs.mkdirSync(path.join(dir, sub), { recursive: true }); fs.writeFileSync(path.join(dir, sub, name), text); };
    const flowXml = (obj, type, body) => `<Flow><processType>AutoLaunchedFlow</processType><start><object>${obj}</object><recordTriggerType>${type}</recordTriggerType><triggerType>RecordAfterSave</triggerType></start><status>Active</status>${body}</Flow>`;
    const creates = (obj) => `<recordCreates><inputAssignments><field>Parent__c</field></inputAssignments><name>Child</name><object>${obj}</object></recordCreates>`;
    // W (workflow, root save only) writes S__c; F (after update) inserts a B__c, whose G inserts a child A__c (a same-object
    // save skips after-save flows); C (after insert of A__c) updates A__c.
    put('workflows', 'A__c.workflow-meta.xml', '<Workflow><fieldUpdates><fullName>SetS</fullName><field>S__c</field></fieldUpdates><rules><fullName>W</fullName><active>true</active><triggerType>onAllChanges</triggerType><actions><name>SetS</name><type>FieldUpdate</type></actions></rules></Workflow>');
    put('flows', 'F.flow-meta.xml', flowXml('A__c', 'Update', creates('B__c')));
    put('flows', 'G.flow-meta.xml', flowXml('B__c', 'Create', creates('A__c')));
    const run = (update) => { put('flows', 'C.flow-meta.xml', flowXml('A__c', 'Create', `<recordUpdates>${update}<name>Up</name></recordUpdates>`)); return chain(read(dir), { object: 'A__c', event: 'update', field: 'S__c' }); };
    const r = run('<filters><field>Id</field><operator>EqualTo</operator><value><elementReference>$Record.Parent__c</elementReference></value></filters><inputAssignments><field>S__c</field></inputAssignments><object>A__c</object>');
    assert.deepEqual([r.lastWriter.component, r.lastWriter.candidates], [null, ['Flow:C']], 'C may update the checked record: no sure last writer');
    assert.deepEqual(r.chain.filter((e) => e.component === 'Flow:C').map((e) => [e.writesField, e.confidence]), [[true, 'ambiguous']], 'C is a possible writer');
    const ctl = run('<inputAssignments><field>S__c</field></inputAssignments><inputReference>$Record</inputReference>');
    assert.equal(ctl.lastWriter.component, 'WorkflowRule:A__c.W', 'control: an update of $Record writes the new rows');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a filtered flow update in a cascaded insert of the root object leaves a later root criterion unknown', () => {
  const { read } = require('../automation-scan/read');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-flow-unread-'));
  try {
    const put = (sub, name, text) => { fs.mkdirSync(path.join(dir, sub), { recursive: true }); fs.writeFileSync(path.join(dir, sub, name), text); };
    const flowXml = (obj, type, body, start = '') => `<Flow><processType>AutoLaunchedFlow</processType><start><object>${obj}</object><recordTriggerType>${type}</recordTriggerType><triggerType>RecordAfterSave</triggerType>${start}</start><status>Active</status>${body}</Flow>`;
    // U (after update) inserts a B__c, whose G inserts an A__c; C (after insert of A__c) updates A__c Amount__c.
    // R (root after-save flow) runs only when Amount__c > 10; the state says 5.
    put('triggers', 'U.trigger', "trigger U on A__c (after update) { insert new B__c(Name = 'n'); }");
    put('flows', 'G.flow-meta.xml', flowXml('B__c', 'Create', '<recordCreates><inputAssignments><field>Parent__c</field></inputAssignments><name>Child</name><object>A__c</object></recordCreates>'));
    put('flows', 'R.flow-meta.xml', flowXml('A__c', 'Update', '<recordUpdates><inputAssignments><field>S__c</field></inputAssignments><inputReference>$Record</inputReference><name>SetS</name></recordUpdates>', '<filters><field>Amount__c</field><operator>GreaterThan</operator><value><numberValue>10</numberValue></value></filters>'));
    const run = (update) => {
      put('flows', 'C.flow-meta.xml', flowXml('A__c', 'Create', `<recordUpdates>${update}<inputAssignments><field>Amount__c</field></inputAssignments><name>Up</name></recordUpdates>`));
      const r = chain(read(dir), { object: 'A__c', event: 'update', field: 'S__c', record: { A__c: { Amount__c: 5 } } });
      return [r.chain.find((e) => e.component === 'Flow:R')?.criteria ?? null, r.dropped.map((x) => x.component)];
    };
    assert.deepEqual(run('<filters><field>Id</field><operator>EqualTo</operator><value><elementReference>$Record.Parent__c</elementReference></value></filters><object>A__c</object>'), [UNKNOWN, []], 'C may change the checked record: R stays, unknown');
    assert.deepEqual(run('<inputReference>$Record</inputReference>'), [null, ['Flow:R']], 'control: an update of $Record writes the new rows, so the state decides R');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// An after-save flow: its immediate path starts at `now`, its scheduled path at `later`; each [element, next] sets S__c on $Record.
const pathFlow = (now, later, elements, order = 1) => {
  const link = (to) => (to ? `<connector><targetReference>${to}</targetReference></connector>` : '');
  const body = elements.map(([n, to]) => `<recordUpdates><name>${n}</name>${link(to)}<inputAssignments><field>S__c</field></inputAssignments><inputReference>$Record</inputReference></recordUpdates>`).join('');
  return `<Flow xmlns="http://soap.sforce.com/2006/04/metadata"><processType>AutoLaunchedFlow</processType>${body}<start>${link(now)}<object>A__c</object><recordTriggerType>Create</recordTriggerType>${later ? `<scheduledPaths><name>Later</name>${link(later)}<pathType>AsyncAfterCommit</pathType></scheduledPaths>` : ''}<triggerType>RecordAfterSave</triggerType></start><status>Active</status><triggerOrder>${order}</triggerOrder></Flow>`;
};
const lastOf = (flows, files = {}, extra = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-flow-paths-'));
  try {
    for (const [n, xml] of Object.entries(flows)) fs.writeFileSync(path.join(dir, `${n}.flow-meta.xml`), xml);
    for (const [n, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), text);
    return chain(read(dir), { object: 'A__c', event: 'insert', field: 'S__c', ...extra });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
const named = (r) => [r.lastWriter?.component ?? null, r.lastWriter?.candidates ?? null, r.lastWriter?.hiddenBy ?? null];

test('a flow whose only write is on a scheduled path is a possible writer after the commit, never the sure one', () => {
  const r = lastOf({ F: pathFlow(null, 'Set', [['Set']]) });
  assert.deepEqual(named(r), [null, ['Flow:F'], ['Flow:F']]);
  assert.deepEqual(r.chain.filter((e) => e.writesField).map((e) => [e.stage, e.confidence]), [['post-commit', 'ambiguous']]);
  assert.deepEqual(named(lastOf({ F: pathFlow('Set', null, [['Set']]) })), ['Flow:F', ['Flow:F'], null], 'control: the immediate path');
  assert.deepEqual(named(lastOf({ F: pathFlow(null, 'Next', [['Next', 'Set'], ['Set']]) })), [null, ['Flow:F'], ['Flow:F']], 'an element after the first one on the path');
});

test('a flow that also writes on its immediate path stays the sure writer', () => {
  assert.equal(lastOf({ F: pathFlow('Now', 'Set', [['Now'], ['Set']]) }).lastWriter.component, 'Flow:F', 'one element on each path');
  assert.equal(lastOf({ F: pathFlow('Set', 'Set', [['Set']]) }).lastWriter.component, 'Flow:F', 'both paths reach one element');
  // A change-only flow keeps the writer before it as the other candidate, whatever its scheduled path writes.
  const onUpdate = (later, order) => pathFlow('Set', later, [['Set']], order).replace('Create<', 'Update<');
  const change = onUpdate('Set', 2).replace('<object>', '<doesRequireRecordChangedToMeetCriteria>true</doesRequireRecordChangedToMeetCriteria><filterFormula>{!$Record.B__c}</filterFormula><object>');
  const r = lastOf({ E: onUpdate(null, 1), F: change }, {}, { event: 'update' });
  assert.deepEqual([r.lastWriter.component, r.lastWriter.candidates], [null, ['Flow:E', 'Flow:F']]);
});

test('the elements of a path are read by their own name, with any order of tags and no namespace on the root', () => {
  // The rule's name comes before the decision's own: read by it, the path would end at Fork and Set would run in the save.
  const fork = '<decisions><rules><name>Rule</name><connector><targetReference>Set</targetReference></connector></rules><name>Fork</name></decisions>';
  const xml = pathFlow(null, 'Fork', [['Set']]).replace('<recordUpdates>', `${fork}<recordUpdates>`);
  for (const x of [xml, xml.replace(/<Flow [^>]*>/, '<Flow>')]) assert.deepEqual(named(lastOf({ F: x })), [null, ['Flow:F'], ['Flow:F']]);
});

test('a scheduled write hides the sure writer of another flow, before or after it, as it runs after both', () => {
  const g = (order) => pathFlow('Set', null, [['Set']], order);
  assert.deepEqual(named(lastOf({ F: pathFlow(null, 'Set', [['Set']], 5), G: g(9) })), [null, ['Flow:G'], ['Flow:F']], 'G runs after F');
  assert.deepEqual(named(lastOf({ F: pathFlow('Set', 'Set', [['Set']], 5), G: g(9) })), [null, ['Flow:G'], ['Flow:F']], 'an element on both paths writes again after G');
  assert.equal(lastOf({ F: pathFlow(null, 'Set', [['Set']], 5).replaceAll('S__c', 'T__c'), G: g(9) }).lastWriter.component, 'Flow:G', 'control: another field');
});

test('a DML on a scheduled path starts no save inside this one', () => {
  const files = { 'T.trigger': "trigger T on A__c (before update) { for (A__c a : Trigger.new) a.S__c = 'x'; }" };
  const steps = (now, later) => lastOf({ F: pathFlow(now, later, [['Set']]).replaceAll('S__c', 'T__c') }, files).chain.map((e) => e.component);
  assert.deepEqual(steps(null, 'Set'), ['Flow:F', 'Flow:F'], 'the flow in the save and its path after the commit; no trigger');
  assert.deepEqual(steps('Set', null), ['Flow:F', 'ApexTrigger:T'], 'control: the immediate path');
});

test('a scheduled path of a flow that the record state leaves out does not run', () => {
  const flow = pathFlow(null, 'Set', [['Set']]).replace('<object>', '<filters><field>Amount__c</field><operator>GreaterThan</operator><value><numberValue>10</numberValue></value></filters><object>');
  const at = (n) => lastOf({ F: flow }, {}, { record: { A__c: { Amount__c: n } } }).chain.map((e) => e.stage);
  assert.deepEqual([at(5), at(20)], [[], ['after-save-flows', 'post-commit']]);
});

test('what a scheduled path cannot be read for hides a writer before it and after it, and its entry has the criteria of the flow', () => {
  const g = (order) => pathFlow('Set', null, [['Set']], order);
  const f = (element, now = null) => pathFlow(now, 'Later', [], 5).replace('<start>', `${element}<start>`);
  const kinds = {
    subflow: '<subflows><name>Later</name><flowName>Sub</flowName></subflows>',
    action: '<actionCalls><name>Later</name><actionName>A</actionName><actionType>apex</actionType></actionCalls>',
    'an update of a variable': '<recordUpdates><name>Later</name><inputReference>rec</inputReference></recordUpdates>',
  };
  for (const [kind, x] of Object.entries(kinds)) {
    assert.deepEqual(named(lastOf({ F: f(x), G: g(9) })), [null, ['Flow:G'], ['Flow:F']], `${kind}: G runs after F`);
    assert.deepEqual(named(lastOf({ F: f(x), E: g(1) })), [null, ['Flow:E'], ['Flow:F']], `${kind}: E runs before F`);
    assert.equal(lastOf({ F: f(x).replace(/<scheduledPaths>.*<\/scheduledPaths>/, '<connector><targetReference>Later</targetReference></connector>'), G: g(9) }).lastWriter.component, 'Flow:G', `control: ${kind} in the save`);
  }
  const alert = kinds.action.replace('>apex<', '>emailAlert<');
  assert.deepEqual(['G', 'E'].map((n) => named(lastOf({ F: f(alert), [n]: g(n === 'G' ? 9 : 1) }))[0]), ['Flow:G', null], 'an email alert writes no field after G');
  // In the save it can change the record, so the state no longer decides a later flow.
  const gated = g(9).replace('<object>', '<filters><field>Amount__c</field><operator>GreaterThan</operator><value><numberValue>10</numberValue></value></filters><object>');
  const dropped = (now, later) => lastOf({ F: pathFlow(now, later, []).replace('<start>', `${kinds.action}<start>`), G: gated }, {}, { record: { A__c: { Amount__c: 5 } } }).dropped.map((d) => d.component);
  assert.deepEqual([dropped('Later', null), dropped(null, 'Later')], [[], ['Flow:G']]);
  // As a scheduled write, it never unnames its own flow.
  const own = pathFlow('Set', 'Later', [['Set']], 5).replace('<start>', `${kinds.subflow}<start>`);
  assert.equal(lastOf({ F: own }).lastWriter.component, 'Flow:F');
  const job = { 'T.trigger': 'trigger T on A__c (after insert) { System.enqueueJob(new J()); }', 'J.cls': "public class J implements Queueable { public void execute(QueueableContext c) { for (A__c r : [SELECT Id FROM A__c]) r.S__c = 'j'; } }" };
  assert.deepEqual(named(lastOf({ F: f(kinds.subflow) }, job)), [null, ['ApexClass:J'], ['Flow:F']], 'a queued job: the order is not known');
  const when = pathFlow('Set', 'Set', [['Set']]).replace('<object>', '<filters><field>Amount__c</field><operator>GreaterThan</operator><value><numberValue>10</numberValue></value></filters><object>');
  const criteria = (state) => lastOf({ F: when }, {}, { record: { A__c: state } }).chain.map((e) => [e.stage, e.criteria]);
  assert.deepEqual([criteria({ Amount__c: 20 }), criteria({})], [true, UNKNOWN].map((c) => [['after-save-flows', c], ['post-commit', c]]));
});

// A flow whose elements run in the order given: `set` assigns $Record.S__c, `save` updates $Record, `other` updates a record of
// B__c, `held` updates a record variable. [name, kind, next], where next is one element or a list of them.
const assignFlow = (elements, when = 'After') => {
  const link = (to) => [to ?? []].flat().map((x) => `<connector><targetReference>${x}</targetReference></connector>`).join('');
  const kinds = {
    set: (n, to) => `<assignments><name>${n}</name><assignmentItems><assignToReference>$Record.S__c</assignToReference><operator>Assign</operator><value><stringValue>x</stringValue></value></assignmentItems>${link(to)}</assignments>`,
    save: (n, to) => `<recordUpdates><name>${n}</name>${link(to)}<inputReference>$Record</inputReference></recordUpdates>`,
    // An update of $Record that sets a field of its own.
    own: (n, to, f = 'T__c') => `<recordUpdates><name>${n}</name>${link(to)}<inputAssignments><field>${f}</field></inputAssignments><inputReference>$Record</inputReference></recordUpdates>`,
    other: (n, to) => `<recordUpdates><name>${n}</name>${link(to)}<inputAssignments><field>T__c</field></inputAssignments><object>B__c</object></recordUpdates>`,
    held: (n, to) => `<recordUpdates><name>${n}</name>${link(to)}<inputReference>recCopy</inputReference></recordUpdates>`,
    fork: (n, to) => `<decisions><name>${n}</name><rules><name>${n}_Yes</name>${link(to[0])}</rules><defaultConnector><targetReference>${to[1]}</targetReference></defaultConnector></decisions>`,
  };
  return `<Flow>${elements.map(([n, kind, ...rest]) => kinds[kind](n, ...rest)).join('')}<start>${link(elements[0][0])}<object>A__c</object><recordTriggerType>Create</recordTriggerType><triggerType>Record${when}Save</triggerType></start><status>Active</status></Flow>`;
};

test('an after-save flow that assigns $Record is a writer only when a later element on that path updates $Record', () => {
  const writer = (elements, when) => lastOf({ F: assignFlow(elements, when) }).lastWriter?.component ?? null;
  assert.equal(writer([['Set', 'set']]), null, 'no update');
  assert.equal(writer([['Set', 'set', 'Save'], ['Save', 'save']]), 'Flow:F', 'control: the update after it');
  assert.equal(writer([['Set', 'set', 'Other'], ['Other', 'other', 'Save'], ['Save', 'save']]), 'Flow:F', 'an element between them');
  assert.equal(writer([['Save', 'save', 'Set'], ['Set', 'set']]), null, 'the update before it');
  assert.equal(writer([['Fork', 'fork', ['Set', 'Save']], ['Set', 'set'], ['Save', 'save']]), null, 'the update on the other path');
  assert.equal(writer([['Set', 'set', 'Other'], ['Other', 'other']]), null, 'an update of another object');
  assert.equal(writer([['Set', 'set']], 'Before'), 'Flow:F', 'control: a before-save flow needs no update');
});

test('an after-save $Record assignment before an update that sets its own fields is a possible writer, never the sure one', () => {
  const own = (...rest) => lastOf({ F: assignFlow([['Set', 'set', 'Own'], ['Own', 'own', ...rest], ['Save', 'save']]) });
  assert.deepEqual(named(own()), [null, ['Flow:F'], ['Flow:F']]);
  assert.equal(own('Save').lastWriter.component, 'Flow:F', 'control: an update of the whole record after it');
  // The scan sorts writes by element name: the sure one is found before the assignment and after it.
  for (const n of ['Own', 'Write']) assert.equal(lastOf({ F: assignFlow([['Set', 'set', n], [n, 'own', null, 'S__c']]) }).lastWriter.component, 'Flow:F', `control: ${n} sets the field itself`);
});

test('an after-save $Record assignment that nothing saves leaves the writer before it named; an update the scan cannot type hides it', () => {
  const E = assignFlow([['Set', 'set']], 'Before');
  assert.deepEqual(named(lastOf({ E, F: assignFlow([['Set', 'set']]) })), ['Flow:E', ['Flow:E'], null]);
  assert.deepEqual(named(lastOf({ E, F: assignFlow([['Set', 'set', 'Held'], ['Held', 'held']]) })), [null, ['Flow:E'], ['Flow:F']]);
});

test('scan.js: an unsure static guard hides only a sync writer under the same flag', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  for (const s of ['triggers', 'classes']) fs.mkdirSync(path.join(dir, s));
  const out = path.join(dir, 'out.json');
  const put = (sub, name, src) => fs.writeFileSync(path.join(dir, sub, name), src);
  const run = () => {
    scan.main([dir, '--object', 'A__c', '--event', 'update', '--field', 'S__c', '--out', out]);
    const w = JSON.parse(fs.readFileSync(out, 'utf8')).lastWriter;
    return [w.component, w.hiddenBy ?? []];
  };
  put('classes', 'G.cls', 'public class G { public static Boolean a = false; public static Boolean b = false; }');
  // The root before trigger writes S__c under G.a, then queues J, whose write is under a flag of G.
  const ups = "List<A__c> ups = new List<A__c>(); for (A__c r : rows) { ups.add(new A__c(Id = r.Id, S__c = 'j')); } update ups;";
  put('triggers', 'T.trigger', "trigger T on A__c (before update) { if (!G.a) { G.a = true; for (A__c r : Trigger.new) { r.S__c = 't'; } } System.enqueueJob(new J()); }");
  const job = (f) => put('classes', 'J.cls', `public class J implements Queueable { public void execute(QueueableContext c) { List<A__c> rows = [SELECT Id FROM A__c]; if (!G.${f}) { G.${f} = true; ${ups} } } }`);
  job('a');
  assert.deepEqual(run(), ['ApexClass:J', []], 'queued job under the root flag: fresh statics, named');
  job('b');
  assert.deepEqual(run(), ['ApexClass:J', []], 'queued job under another flag: named');
  // A cascaded sync writer under another flag of G (G.b) is not the root's unsure G.a run.
  // An update root: a before insert row has no Id yet, so a cascade could not update it back.
  put('classes', 'J.cls', 'public class J implements Queueable { public void execute(QueueableContext c) {} }');
  put('triggers', 'T.trigger', "trigger T on A__c (before update) { if (!G.a) { G.a = true; for (A__c r : Trigger.new) { r.S__c = 't'; } } List<B__c> kids = new List<B__c>(); for (A__c r : Trigger.new) { kids.add(new B__c()); } insert kids; }");
  const tb = (f) => put('triggers', 'TB.trigger', `trigger TB on B__c (after insert) { if (!G.${f}) { G.${f} = true; List<A__c> ps = new List<A__c>(); for (B__c b : Trigger.new) { ps.add(new A__c(Id = b.Parent__c, S__c = 'b')); } update ps; } }`);
  tb('b');
  assert.deepEqual(run(), ['ApexTrigger:TB', []], 'cascaded writer under G.b: named');
  tb('a');
  assert.deepEqual(run()[1], ['ApexClass:G'], 'control: the cascaded writer under the root flag G.a is hidden');
  put('triggers', 'TB.trigger', "trigger TB on B__c (after insert) { if (!G.a) { List<A__c> ps = new List<A__c>(); for (B__c b : Trigger.new) { ps.add(new A__c(Id = b.Parent__c, S__c = 'b')); } update ps; } G.a = true; }");
  assert.deepEqual(run()[1], ['ApexClass:G'], 'G.a set after its block (a guard with no once flag) reads as the class: hidden');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('inside one trigger: a handler that alone writes the field is named; two writers in one body are a tie', () => {
  const h = (name) => ({ id: `ApexClass:${name}`, type: 'ApexClass', limits: [] });
  const call = (to) => ({ from: 'ApexTrigger:T', to: `ApexClass:${to}`, kind: 'calls', confidence: 'inferred', ops: ['after insert'] });
  const g = { nodes: [trig('T', 'A__c', ['after insert']), h('H1'), h('H2')], edges: [call('H1'), call('H2'), writes('ApexClass:H2', 'A__c.S__c')] };
  const one = chain(g, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual([one.ambiguous, one.lastWriter.component, one.lastWriter.via], [[], 'ApexClass:H2', ['ApexTrigger:T']]);
  const two = chain({ nodes: g.nodes, edges: [...g.edges, writes('ApexClass:H1', 'A__c.S__c')] }, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual([two.ambiguous.map((a) => a.rule), two.lastWriter.component], [['one-trigger-body-order'], null]);
});

test('work queued inside a cascaded save still runs after the root commit, after the root after-save flow', () => {
  const job = { id: 'ApexClass:Job', type: 'ApexClass', queueable: true, limits: [] };
  const g = {
    nodes: [trig('AT', 'A__c', ['after insert']), trig('BT', 'B__c', ['after insert']), job, flow('AFlow', 'A__c', 'after', ['insert'])],
    edges: [dml('ApexTrigger:AT', 'B__c', 'insert', { ops: ['after insert'] }), { from: 'ApexTrigger:BT', to: 'ApexClass:Job', kind: 'async_boundary', async: 'queueable', confidence: 'inferred', ops: ['after insert'] },
      writes('ApexClass:Job', 'A__c.S__c'), writes('Flow:AFlow', 'A__c.S__c')],
  };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual(ids(r), ['ApexTrigger:AT', 'ApexTrigger:BT', 'Flow:AFlow', 'ApexClass:Job']);
  assert.deepEqual([r.lastWriter.component, r.lastWriter.at], ['ApexClass:Job', [20]]);
});

test('equal trigger order: alphabetical by API name, ordered, not a tie', () => {
  const g = { nodes: [flow('Zeta', 'A__c', 'after', ['insert'], 10), flow('Alpha', 'A__c', 'after', ['insert'], 10)], edges: [writes('Flow:Zeta', 'A__c.S__c'), writes('Flow:Alpha', 'A__c.S__c')] };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual([ids(r), r.ambiguous, r.lastWriter.component], [['Flow:Alpha', 'Flow:Zeta'], [], 'Flow:Zeta']);
});

test('equal trigger order whose name order changes with case is a tie: the docs say only "alphabetical"', () => {
  // Case-sensitive: Banana before apple; without case: apple before Banana. Gamma (order 20) stays ordered after both.
  const g = {
    nodes: [flow('apple', 'A__c', 'after', ['insert'], 10), flow('Banana', 'A__c', 'after', ['insert'], 10), flow('Gamma', 'A__c', 'after', ['insert'], 20)],
    edges: [writes('Flow:apple', 'A__c.S__c'), writes('Flow:Banana', 'A__c.S__c')],
  };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual(r.ambiguous.map((a) => [a.rule, a.members.sort()]), [['flows-equal-trigger-order', ['Flow:Banana', 'Flow:apple']]]);
  assert.equal(ids(r)[2], 'Flow:Gamma');
  assert.deepEqual([r.lastWriter.component, r.lastWriter.confidence, r.lastWriter.candidates.sort()], [null, 'ambiguous', ['Flow:Banana', 'Flow:apple']]);
});

test('a flow whose criteria are false cannot force its equal-order peers into a case-flip tie', () => {
  // a0 flips with A1 and A2 (code unit: after them; without case: before them); A1 and A2 alone are ordered.
  const g = {
    nodes: [flow('A1', 'A__c', 'after', ['insert'], 10), flow('A2', 'A__c', 'after', ['insert'], 10), { ...flow('a0', 'A__c', 'after', ['insert'], 10), entry: { formula: 'Amount__c > 10' } }],
    edges: [writes('Flow:A1', 'A__c.S__c'), writes('Flow:A2', 'A__c.S__c'), writes('Flow:a0', 'A__c.S__c')],
  };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'S__c', record: { A__c: { Amount__c: 5 } } });
  assert.deepEqual([r.dropped.map((d) => d.component), r.ambiguous, r.lastWriter.component], [['Flow:a0'], [], 'Flow:A2']);
  const tie = chain(g, { object: 'A__c', event: 'insert', field: 'S__c', record: { A__c: { Amount__c: 20 } } });
  assert.deepEqual([tie.ambiguous.map((a) => a.members.length), tie.lastWriter.component], [[3], null], 'a0 true: the tie stands');
});

test('a flow that runs only when the record is updated to meet its criteria is not a sure writer on an update', () => {
  const change = (entry) => ({ ...flow('F', 'A__c', 'after', ['insert', 'update']), entry: { ...entry, onChangeOnly: true } });
  const or = { logic: 'or', filters: [{ field: 'One__c', operator: 'IsNull', value: { booleanValue: 'false' } }, { field: 'Two__c', operator: 'IsNull', value: { booleanValue: 'false' } }] };
  for (const [name, entry] of [['or filters', or], ['and filters', { ...or, logic: 'and' }], ['formula', { formula: 'NOT(ISBLANK(One__c))' }]]) {
    const g = { nodes: [trig('T', 'A__c', ['before update', 'before insert']), change(entry)], edges: [writes('ApexTrigger:T', 'A__c.S__c', { ops: ['before update', 'before insert'] }), writes('Flow:F', 'A__c.S__c')] };
    for (const record of [undefined, { A__c: { One__c: 'set', Two__c: 'set' } }]) {
      const r = chain(g, { object: 'A__c', event: 'update', field: 'S__c', record });
      const f = r.chain.find((e) => e.component === 'Flow:F');
      assert.deepEqual([f.criteria, r.lastWriter.component, r.lastWriter.confidence, r.lastWriter.candidates], [UNKNOWN, null, 'ambiguous', ['ApexTrigger:T', 'Flow:F']], `${name}, record ${!!record}`);
    }
    // The only writer: no writer before it, still unnamed.
    const alone = chain({ nodes: [change(entry)], edges: [writes('Flow:F', 'A__c.S__c')] }, { object: 'A__c', event: 'update', field: 'S__c' });
    assert.deepEqual([alone.lastWriter.component, alone.lastWriter.confidence, alone.lastWriter.candidates], [null, 'ambiguous', ['Flow:F']], `${name}: alone`);
    // Controls: an insert runs it whenever its criteria are true; false criteria still drop it.
    assert.equal(chain(g, { object: 'A__c', event: 'insert', field: 'S__c' }).lastWriter.component, 'Flow:F', name);
    const off = chain(g, { object: 'A__c', event: 'update', field: 'S__c', record: { A__c: { One__c: null, Two__c: null } } });
    assert.equal(off.lastWriter.component, 'ApexTrigger:T', `${name}: criteria false`);
  }
});

test('a change-only flow on a delete or undelete reads as in criteria.js: its true criteria stand', () => {
  for (const event of ['delete', 'undelete']) {
    const f = { ...flow('F', 'A__c', 'before', [event]), entry: { logic: 'and', filters: [{ field: 'One__c', operator: 'IsNull', value: { booleanValue: 'false' } }], onChangeOnly: true } };
    const r = chain({ nodes: [f], edges: [writes('Flow:F', 'A__c.S__c')] }, { object: 'A__c', event, field: 'S__c', record: { A__c: { One__c: 'set' } } });
    const e = r.chain.find((x) => x.component === 'Flow:F');
    assert.deepEqual([e.criteria, e.changeOnly, r.lastWriter.component], [true, undefined, 'Flow:F'], event);
  }
});

test('a pair whose order flips under locale collation ties: A1 and A_', () => {
  // Code unit and lowercase put A1 first ('1' < '_'); locale collation puts A_ first.
  const g = { nodes: [flow('A1', 'A__c', 'after', ['insert'], 10), flow('A_', 'A__c', 'after', ['insert'], 10)], edges: [writes('Flow:A1', 'A__c.S__c'), writes('Flow:A_', 'A__c.S__c')] };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual([r.ambiguous.map((a) => [a.rule, a.members.sort()]), r.lastWriter.component], [[['flows-equal-trigger-order', ['Flow:A1', 'Flow:A_']]], null]);
});

test('names match without case, as Apex does: a handler writing a__c.s__c is the writer of A__c.S__c', () => {
  const g = { nodes: [trig('T', 'a__c', ['after insert']), flow('F', 'A__c', 'before', ['insert'])], edges: [writes('ApexTrigger:T', 'a__c.s__c', { ops: ['after insert'] }), writes('Flow:F', 'A__c.S__c')] };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.equal(r.lastWriter.component, 'ApexTrigger:T');
});

test('objects that all update each other: the walk stops at its save budget and says so, in well under a second', () => {
  const objs = Array.from({ length: 8 }, (_, i) => `O${i}__c`);
  const g = { nodes: objs.map((o) => trig(`T${o}`, o, ['after update'])), edges: objs.flatMap((o) => objs.filter((x) => x !== o).map((x) => dml(`ApexTrigger:T${o}`, x, 'update', { ops: ['after update'] }))) };
  const t0 = Date.now();
  const r = chain(g, { object: 'O0__c', event: 'update', field: 'S__c' });
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
  assert.ok(r.chain.length <= 502, `${r.chain.length} entries`);
  assert.ok(r.blindSpots.some((b) => b.reasons.some((x) => /not followed: more than 500 saves/.test(x))));
});

test('three identical updates per trigger across six chained objects cascade once each: no save cap, the writer named', () => {
  const objs = Array.from({ length: 7 }, (_, i) => `O${i}__c`);
  const g = {
    nodes: [...objs.slice(0, 6).map((o) => trig(`T${o}`, o, ['after update'])), trig('W', 'O1__c', ['before update'])],
    edges: [...objs.slice(0, 6).flatMap((o, i) => [10, 20, 30].map((at) => dml(`ApexTrigger:T${o}`, objs[i + 1], 'update', { ops: ['after update'], at }))), writes('ApexTrigger:W', 'O1__c.S__c', { ops: ['before update'] })],
  };
  const r = chain(g, { object: 'O0__c', event: 'update', field: 'O1__c.S__c' });
  assert.equal(r.lastWriter.component, 'ApexTrigger:W');
  assert.deepEqual(r.blindSpots, []);
  assert.equal(r.chain.length, 7, `${r.chain.length} entries`);
});

test('a constructor call to an async class (X q = new X(); System.enqueueJob(q);) runs after the commit', () => {
  const job = { id: 'ApexClass:Job', type: 'ApexClass', queueable: true, limits: [] };
  const g = {
    nodes: [trig('T', 'A__c', ['after insert']), job, flow('After', 'A__c', 'after', ['insert'])],
    edges: [{ from: 'ApexTrigger:T', to: 'ApexClass:Job', kind: 'calls', async: null, method: null, confidence: 'inferred', ops: ['after insert'] },
      writes('ApexClass:Job', 'A__c.S__c'), writes('Flow:After', 'A__c.S__c')],
  };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual(ids(r), ['ApexTrigger:T', 'Flow:After', 'ApexClass:Job']);
  assert.deepEqual([r.lastWriter.component, r.lastWriter.stage], ['ApexClass:Job', 'post-commit']);
  const sync = chain({ nodes: g.nodes, edges: [{ ...g.edges[0], method: 'run' }, ...g.edges.slice(1)] }, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual([sync.lastWriter.component, sync.lastWriter.stage], ['Flow:After', 'after-save-flows'], 'a method call on it stays sync');
});

test('two calls to one class in one trigger pass are one writer, not a tie; sync and async kinds stay apart', () => {
  const h = { id: 'ApexClass:H', type: 'ApexClass', limits: [] };
  const call = (extra = {}) => ({ from: 'ApexTrigger:T', to: 'ApexClass:H', kind: 'calls', method: 'm', confidence: 'inferred', ops: ['after insert'], ...extra });
  const g = { nodes: [trig('T', 'A__c', ['after insert']), h], edges: [call(), call({ method: 'n' }), writes('ApexClass:H', 'A__c.S__c')] };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual([ids(r), r.ambiguous, r.lastWriter.component], [['ApexTrigger:T', 'ApexClass:H'], [], 'ApexClass:H']);
  const both = chain({ nodes: g.nodes, edges: [...g.edges, { ...call(), kind: 'async_boundary', async: 'future' }] }, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual(ids(both), ['ApexTrigger:T', 'ApexClass:H', 'ApexClass:H'], 'a sync call and a future call are two entries');
});

test('a validation rule that is true ends the save: no later entry, cascade or queued job, and no writer from it', () => {
  const vr = { id: 'ValidationRule:A__c.Big', type: 'ValidationRule', object: 'A__c', stage: 'validation-rules', events: ['insert'], formula: 'Amount__c > 10', globals: [], limits: [] };
  const job = { id: 'ApexClass:Job', type: 'ApexClass', queueable: true, limits: [] };
  const g = {
    nodes: [flow('Before', 'A__c', 'before', ['insert']), vr, trig('T', 'A__c', ['after insert']), job, flow('BAfter', 'B__c', 'after', ['update'])],
    edges: [writes('Flow:Before', 'A__c.S__c'), writes('ApexTrigger:T', 'A__c.S__c'), dml('ApexTrigger:T', 'B__c', 'update'),
      { from: 'ApexTrigger:T', to: 'ApexClass:Job', kind: 'calls', async: null, method: null, confidence: 'inferred', ops: ['after insert'] }, writes('ApexClass:Job', 'A__c.S__c')],
  };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'S__c', record: { A__c: { Amount__c: 20 } } });
  assert.deepEqual(ids(r), ['Flow:Before', 'ValidationRule:A__c.Big']);
  assert.deepEqual([r.blockedBy, r.lastWriter], ['ValidationRule:A__c.Big', null], 'the before flow wrote, but its save failed');
  const ok = chain(g, { object: 'A__c', event: 'insert', field: 'S__c', record: { A__c: { Amount__c: 5 } } });
  assert.deepEqual([ok.blockedBy, ids(ok).includes('Flow:BAfter'), ok.lastWriter.component], [null, true, 'ApexClass:Job'], 'a false rule blocks nothing');
});

test('the record state applies to the root save only: a cascaded save reads UNKNOWN', () => {
  const vr = { id: 'ValidationRule:B__c.Big', type: 'ValidationRule', object: 'B__c', stage: 'validation-rules', events: ['update'], formula: 'Amount__c > 10', globals: [], limits: [] };
  const g = { nodes: [trig('T', 'A__c', ['after insert']), vr], edges: [dml('ApexTrigger:T', 'B__c', 'update')] };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'S__c', record: { A__c: {}, B__c: { Amount__c: 20 } } });
  const rule = r.chain.find((e) => e.component === 'ValidationRule:B__c.Big');
  assert.deepEqual([rule.depth, rule.criteria, r.blockedBy], [1, UNKNOWN, null], 'B__c state is not the cascaded record');
  assert.deepEqual(r.ignoredState, ['B__c'], 'the output says the B__c state went unused');
  assert.deepEqual(chain(g, { object: 'A__c', event: 'insert', field: 'S__c', record: { a__c: {} } }).ignoredState, [], 'the root, in any case, is used');
});

test('a true rule in the root save fails the whole DML: saves it cascaded into and their queued jobs name no writer', () => {
  const vr = { id: 'ValidationRule:A__c.Big', type: 'ValidationRule', object: 'A__c', stage: 'validation-rules', events: ['insert'], formula: 'Amount__c > 10', globals: [], limits: [] };
  const job = { id: 'ApexClass:Job', type: 'ApexClass', queueable: true, limits: [] };
  const g = {
    nodes: [trig('T', 'A__c', ['before insert']), vr, flow('BAfter', 'B__c', 'after', ['insert']), trig('TB', 'B__c', ['after insert']), job],
    edges: [dml('ApexTrigger:T', 'B__c', 'insert'), writes('Flow:BAfter', 'B__c.S__c'), writes('ApexClass:Job', 'B__c.S__c'),
      { from: 'ApexTrigger:TB', to: 'ApexClass:Job', kind: 'calls', async: null, method: null, confidence: 'inferred', ops: ['after insert'] }],
  };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'B__c.S__c', record: { A__c: { Amount__c: 20 } } });
  assert.deepEqual([r.blockedBy, r.lastWriter], ['ValidationRule:A__c.Big', null], 'the B__c save ran before the rule, but the DML failed');
  assert.deepEqual(ids(r), ['ApexTrigger:T', 'ApexTrigger:TB', 'Flow:BAfter', 'ValidationRule:A__c.Big'], 'the job B__c queued never runs');
  const ok = chain(g, { object: 'A__c', event: 'insert', field: 'B__c.S__c', record: { A__c: { Amount__c: 5 } } });
  assert.deepEqual([ok.blockedBy, ok.lastWriter.component], [null, 'ApexClass:Job'], 'a false rule blocks nothing');
});

test('a true rule in a cascaded save reads UNKNOWN: the parent may catch the failure', () => {
  const vr = { id: 'ValidationRule:B__c.Always', type: 'ValidationRule', object: 'B__c', stage: 'validation-rules', events: ['update'], formula: '1 < 2', globals: [], limits: [] };
  const g = { nodes: [trig('T', 'A__c', ['after insert']), vr, flow('BAfter', 'B__c', 'after', ['update'])], edges: [dml('ApexTrigger:T', 'B__c', 'update'), writes('Flow:BAfter', 'B__c.S__c')] };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'B__c.S__c', record: { A__c: {} } });
  const rule = r.chain.find((e) => e.component === 'ValidationRule:B__c.Always');
  assert.deepEqual([rule.depth, rule.criteria, r.blockedBy, r.lastWriter.component], [1, UNKNOWN, null, 'Flow:BAfter']);
});

test('only a Queueable or Batchable constructor is queued work; new X().m() is a sync call to m', () => {
  const { triggerGraph } = require('../automation-scan/read');
  const src = (head, extra = '') => `${head} { public void run(List<A__c> rs) { for (A__c r : rs) { r.S__c = 1; } } ${extra} }`;
  const cs = new Map(Object.entries({
    H: src('public class H', '@future public static void later() {}'),
    S: src('public class S implements Schedulable', 'public void execute(SchedulableContext c) {}'),
    Q: src('public class Q implements Queueable', 'public void execute(QueueableContext c) { run(new List<A__c>()); }'),
  }).map(([name, s]) => [name.toLowerCase(), { name, src: s, source: `classes/${name}.cls` }]));
  const run = (body) => chain(triggerGraph('T', `trigger T on A__c (after insert) { ${body} }`, null, cs, 'triggers/T.trigger'), { object: 'A__c', event: 'insert', field: 'S__c' });
  const last = (body) => { const w = run(body).lastWriter; return `${w.component} ${w.stage}`; };
  const stage = run('Q.run(Trigger.new);').chain.find((e) => e.component === 'ApexTrigger:T').stage;
  assert.equal(last('H h = new H(); h.run(Trigger.new);'), `ApexClass:H ${stage}`, 'an @future helper does not queue its class');
  assert.equal(last('new H().run(Trigger.new);'), `ApexClass:H ${stage}`, 'a handler with an @future helper stays in its trigger stage');
  assert.equal(last('S s = new S(); s.run(Trigger.new);'), `ApexClass:S ${stage}`, 'a Schedulable constructor is not queued');
  assert.equal(last('new Q().run(Trigger.new);'), `ApexClass:Q ${stage}`, 'a method chained on a constructor is a sync call');
  assert.equal(last('Q q = new Q(); System.enqueueJob(q);'), 'ApexClass:Q post-commit', 'a Queueable constructor is queued');
});

test('a job passed to enqueueJob is queued whatever method builds it', () => {
  const { triggerGraph } = require('../automation-scan/read');
  const q = 'public class Q implements Queueable { public Q withX(Integer x) { return this; } public static Q build() { return new Q(); } public void execute(QueueableContext c) { A__c r = new A__c(); r.S__c = 1; } }';
  const cs = new Map([['q', { name: 'Q', src: q, source: 'classes/Q.cls' }]]);
  const run = (body) => chain(triggerGraph('T', `trigger T on A__c (after insert) { ${body} }`, null, cs, 'triggers/T.trigger'), { object: 'A__c', event: 'insert', field: 'S__c' });
  const last = (body) => { const w = run(body).lastWriter; return `${w.component} ${w.stage}`; };
  assert.equal(last('System.enqueueJob(new Q().withX(1));'), 'ApexClass:Q post-commit', 'a builder chained on the constructor');
  assert.equal(last('System.enqueueJob(Q.build());'), 'ApexClass:Q post-commit', 'a static factory');
  const stage = run('Q.build();').chain.find((e) => e.component === 'ApexTrigger:T').stage;
  // Outside enqueueJob nothing runs execute, unless the trigger calls it.
  assert.equal(run('new Q().withX(1);').lastWriter, null, 'the same chain outside enqueueJob does not run the job');
  assert.equal(last('new Q().withX(1).execute(null);'), `ApexClass:Q ${stage}`, 'a sync call of execute');
});

test('a job passed to System.schedule or System.scheduleBatch is queued, never a sync writer', () => {
  const { triggerGraph } = require('../automation-scan/read');
  const w = 'A__c r = new A__c(); r.S__c = 1;';
  const cs = new Map(Object.entries({
    S: `public class S implements Schedulable { public void execute(SchedulableContext c) { ${w} } }`,
    B: `public class B implements Database.Batchable<SObject> { public void run() { ${w} } public void execute(Database.BatchableContext c, List<SObject> rows) { ${w} } }`,
    N: `public class N { public static String name() { ${w} return 'n'; } }`,
    Q: `public class Q implements Queueable { public void execute(QueueableContext c) { ${w} } }`,
  }).map(([name, s]) => [name.toLowerCase(), { name, src: s, source: `classes/${name}.cls` }]));
  const run = (body) => chain(triggerGraph('T', `trigger T on A__c (after insert) { ${body} }`, null, cs, 'triggers/T.trigger'), { object: 'A__c', event: 'insert', field: 'S__c' });
  const last = (body) => { const r = run(body); const w2 = r.lastWriter; const e = r.chain.find((x) => x.component === w2.component); return `${w2.component} ${w2.stage} ${e.async ?? ''}`.trim(); };
  assert.equal(last("System.schedule('n', '0 0 0 * * ?', new S());"), 'ApexClass:S post-commit scheduled', 'System.schedule, constructor as the third argument');
  assert.equal(last("System.schedule('Job ' + String.valueOf(Datetime.now().getTime()) + ' for ' + UserInfo.getUserId(), '0 0 0 * * ?', new S());"), 'ApexClass:S post-commit scheduled', 'a name longer than 60 characters');
  assert.equal(last("System.scheduleBatch(new B(), 'n', 5);"), 'ApexClass:B post-commit scheduled', 'System.scheduleBatch, constructor as the first argument');
  const stage = run('new B().run();').chain.find((e) => e.component === 'ApexTrigger:T').stage;
  assert.equal(last('new B().run();'), `ApexClass:B ${stage}`, 'the same class called outside schedule is a sync writer');
  const n = run("System.schedule(N.name(), '0 0 0 * * ?', new S());").chain.find((e) => e.component === 'ApexClass:N');
  assert.equal(`${n.stage} ${n.async ?? ''}`.trim(), stage, 'a helper building the job name runs now, in the trigger stage');
  assert.equal(last("S job = new S(); System.schedule('n', '0 0 0 * * ?', job);"), 'ApexClass:S post-commit scheduled', 'a Schedulable passed through a variable');
  assert.equal(last("B job; job = new B(); System.scheduleBatch(job, 'n', 5);"), 'ApexClass:B post-commit scheduled', 'a batch assigned to a variable, then scheduled');
  assert.equal(last('Q job = new Q(); System.enqueueJob(job);'), 'ApexClass:Q post-commit queueable', 'a Queueable passed through a variable');
  assert.equal(run("S job = new S(); System.schedule('n', '0 0 0 * * ?', other);").lastWriter, null, 'a variable that is never the job argument queues nothing');
  assert.equal(last("S job = new S(); job.execute(null); System.schedule('n', '0 0 0 * * ?', other);"), `ApexClass:S ${stage}`, 'and its calls stay sync');
  assert.equal(last("S Job = new S(); System.schedule('n', '0 0 0 * * ?', job);"), 'ApexClass:S post-commit scheduled', 'the variable matches without case, as Apex does');
  assert.equal(last("Schedulable job = N.name(); System.schedule('n', '0 0 0 * * ?', job);"), `ApexClass:N ${stage}`, 'a method whose result is the job runs now');
});

test("scan.js: a write after the component's own DML lands after that DML's cascade (body order)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  fs.mkdirSync(path.join(dir, 'classes'));
  const out = path.join(dir, 'out.json');
  // B__c's trigger writes the parent's S__c through its own update: a writer inside the root trigger's cascade.
  fs.writeFileSync(path.join(dir, 'triggers', 'TB.trigger'), "trigger TB on B__c (after insert, after update) { List<A__c> ps = new List<A__c>(); for (B__c b : Trigger.new) { ps.add(new A__c(Id = b.P__c, S__c = 'b')); } update ps; }");
  const run = (trigger, classes = {}) => {
    for (const f of fs.readdirSync(path.join(dir, 'classes'))) fs.rmSync(path.join(dir, 'classes', f));
    fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), trigger);
    for (const [n, src] of Object.entries(classes)) fs.writeFileSync(path.join(dir, 'classes', `${n}.cls`), src);
    scan.main([dir, '--object', 'A__c', '--event', 'insert', '--field', 'S__c', '--out', out]);
    return JSON.parse(fs.readFileSync(out, 'utf8'));
  };
  const kids = 'List<B__c> kids = new List<B__c>(); for (A__c r : Trigger.new) { kids.add(new B__c(P__c = r.Id)); }';
  const rows = "List<A__c> rows = [SELECT Id FROM A__c WHERE Id IN :Trigger.newMap.keySet()]; for (A__c r : rows) { r.S__c = 'a'; }";
  const r = run(`trigger T on A__c (after insert) { ${kids} insert kids; ${rows} update rows; }`);
  assert.equal(r.lastWriter.component, 'ApexTrigger:T', 'insert statement, then the write');
  const t = r.chain.filter((e) => e.component === 'ApexTrigger:T' && e.save === 0);
  assert.deepEqual(t.map((e) => [e.writesField, e.resumedAfter ?? null]), [[false, null], [true, 'B__c insert']], 'the first entry claims no late write');
  assert.equal(run(`trigger T on A__c (after insert) { ${kids} Database.insert(kids, false); ${rows} update rows; }`).lastWriter.component, 'ApexTrigger:T', 'Database.insert');
  assert.equal(run(`trigger T on A__c (after insert) { List<B__c> bs = [SELECT Id FROM B__c]; update bs; ${rows} update rows; }`).lastWriter.component, 'ApexTrigger:T', 'update statement');
  // The probe shape: a handler class one level down inserts the children, then sets and updates the parent.
  const H = { H: `public class H { public static void run(List<A__c> news) { List<B__c> kids = new List<B__c>(); for (A__c r : news) { kids.add(new B__c(P__c = r.Id)); } Database.insert(kids); List<A__c> ups = new List<A__c>(); for (A__c r : news) { A__c u = new A__c(Id = r.Id); u.S__c = 'h'; ups.add(u); } update ups; } }` };
  assert.equal(run('trigger T on A__c (after insert) { H.run(Trigger.new); }', H).lastWriter.component, 'ApexClass:H', 'handler class: Database.insert, then the write');
  // A write keeps its last position; each DML position is its own edge, so two `update rows;` are two cascades.
  const twice = `trigger T on A__c (after insert) { ${rows} update rows; ${kids} insert kids; ${rows} update rows; }`;
  assert.equal(run(twice).lastWriter.component, 'ApexTrigger:T', 'written before and after the insert: the late write counts');
  assert.deepEqual(require('../automation-scan/read').read(dir).edges.filter((e) => e.from === 'ApexTrigger:T').map((e) => `${e.kind} ${e.to}`), ['dml CustomObject:A__c', 'dml CustomObject:A__c', 'dml CustomObject:B__c', 'writes Field:A__c.S__c', 'writes Field:B__c.P__c']);
  // A write between two identical DMLs is saved by the second, whose update trigger then writes last.
  const set = (v) => `for (A__c r : rows) { r.S__c = '${v}'; }`;
  const between = `trigger T on A__c (after insert) { ${rows} update rows; ${set('t')} update rows; }`;
  const three = `trigger T on A__c (after insert) { ${rows} update rows; ${set('t')} update rows; ${set('u')} update rows; }`;
  assert.equal(run(between).lastWriter.component, 'ApexTrigger:T', 'control: no update trigger, the write is last');
  fs.writeFileSync(path.join(dir, 'triggers', 'TU.trigger'), "trigger TU on A__c (before update) { for (A__c a : Trigger.new) { a.S__c = 'x'; } }");
  assert.equal(run(between).lastWriter.component, 'ApexTrigger:TU', 'the second update saves the write');
  assert.equal(run(three).lastWriter.component, 'ApexTrigger:TU', 'three updates, a write between each');
  assert.deepEqual(run(three).chain.filter((e) => e.component === 'ApexTrigger:T').map((e) => e.resumedAfter ?? null), [null, 'A__c update'], 'one resumed entry, after the second update');
  fs.rmSync(path.join(dir, 'triggers', 'TU.trigger'));
  // A queued job runs after the commit with all its writes, whatever its body order (its own saves are not followed).
  const Q = { Q: "public class Q implements Queueable { Set<Id> ids; public Q(Set<Id> i) { ids = i; } public void execute(QueueableContext c) { List<B__c> kids = new List<B__c>(); insert kids; List<A__c> ups = new List<A__c>(); for (Id i : ids) { ups.add(new A__c(Id = i, S__c = 'q')); } update ups; } }" };
  assert.equal(run('trigger T on A__c (after insert) { System.enqueueJob(new Q(Trigger.newMap.keySet())); }', Q).lastWriter.component, 'ApexClass:Q', 'queued job');
  // Control: the write before the DML stays before the cascade, so the cascade's writer is last.
  assert.equal(run(`trigger T on A__c (after insert) { ${rows} update rows; ${kids} insert kids; }`).lastWriter.component, 'ApexTrigger:TB', 'control: write first');
  // Case 86: the after-insert trigger's write resumes after the child save's cascade (saves 1 to 3), before its own update's
  // (whose after update run finds the static guard set: no write, no save 5).
  const c86 = path.join(__dirname, 'automation-scan', 'cases', '86-nested-after-update-before-after-insert');
  const r86 = chain(require('../automation-scan/read').read(c86), { object: 'ScanCase86__c', event: 'insert', field: 'Last__c' });
  assert.deepEqual(r86.chain.map((e) => `${e.component.split(':')[1]} ${e.save}${e.writesField ? ' w' : ''}`), ['ScanCase86AfterInsert 0', 'ScanCase86BAfterInsert 1 w', 'ScanCase86AfterUpdate 2 w', 'ScanCase86AfterUpdate 3', 'ScanCase86AfterInsert 0 w', 'ScanCase86AfterUpdate 4']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("scan.js: an entry's own DMLs cascade in body order; a write lands at the DML that saves it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  fs.mkdirSync(path.join(dir, 'classes'));
  const out = path.join(dir, 'out.json');
  const put = (sub, name, src) => fs.writeFileSync(path.join(dir, sub, name), src);
  const run = () => {
    put('', 'r.json', JSON.stringify({ A__c: { count: 1 } }));
    scan.main([dir, '--object', 'A__c', '--event', 'insert', '--field', 'S__c', '--record', path.join(dir, 'r.json'), '--out', out]);
    const r = JSON.parse(fs.readFileSync(out, 'utf8'));
    return [r.lastWriter.component, r.blindSpots.map((b) => b.component)];
  };
  // TI inserts kids, then updates its rows; TB (kid insert) updates the parent; TU writes behind a flag.
  put('classes', 'G.cls', 'public class G { public static Boolean on = false; }');
  put('triggers', 'TB.trigger', "trigger TB on B__c (after insert) { List<A__c> ps = new List<A__c>(); for (B__c b : Trigger.new) { ps.add(new A__c(Id = b.Parent__c, T__c = 'b')); } update ps; }");
  const tu = (reset) => put('triggers', 'TU.trigger', `trigger TU on A__c (after update) { if (!G.on) { G.on = true; List<A__c> us = new List<A__c>(); for (A__c a : Trigger.new) { us.add(new A__c(Id = a.Id, S__c = 'u')); } update us; ${reset ? 'G.on = false; ' : ''}} }`);
  const kids = 'List<B__c> kids = new List<B__c>(); for (A__c a : Trigger.new) { kids.add(new B__c(Parent__c = a.Id)); }';
  const ups = "List<A__c> ups = new List<A__c>(); for (A__c a : Trigger.new) { ups.add(new A__c(Id = a.Id, S__c = 'i')); }";
  put('triggers', 'TI.trigger', `trigger TI on A__c (after insert) { ${kids} insert kids; ${ups} update ups; }`);
  tu(true);
  assert.deepEqual(run(), ['ApexTrigger:TU', []], 'reset guard: the update ups cascade runs last, so TU writes last');
  tu(false);
  assert.deepEqual(run(), ['ApexTrigger:TI', []], 'once guard: TU is spent by the kids cascade, so TI writes last');
  // A handler class one level down: Database.insert(kids), then Database.update(ups).
  tu(true);
  put('classes', 'H.cls', `public class H { public static void run(List<A__c> news) { List<B__c> kids = new List<B__c>(); for (A__c a : news) { kids.add(new B__c(Parent__c = a.Id)); } Database.insert(kids); List<A__c> ups = new List<A__c>(); for (A__c a : news) { ups.add(new A__c(Id = a.Id, S__c = 'h')); } Database.update(ups); } }`);
  put('triggers', 'TI.trigger', 'trigger TI on A__c (after insert) { H.run(Trigger.new); }');
  assert.deepEqual(run(), ['ApexTrigger:TU', []], 'handler class: TU writes last');
  // A record built inside the DML statement is written at that DML, before its cascade.
  put('triggers', 'TI.trigger', `trigger TI on A__c (after insert) { ${kids} insert kids; update new A__c(Id = Trigger.new[0].Id, S__c = 'i'); }`);
  assert.deepEqual(run(), ['ApexTrigger:TU', []], 'inline update new A__c(...)');
  put('triggers', 'TI.trigger', `trigger TI on A__c (after insert) { ${kids} insert kids; Database.update(new A__c(Id = Trigger.new[0].Id, S__c = 'i')); }`);
  assert.deepEqual(run(), ['ApexTrigger:TU', []], 'inline Database.update(new A__c(...))');
  // An inline write lands at its own DML, not at a later DML on the same object.
  put('triggers', 'TI.trigger', "trigger TI on A__c (after insert) { update new A__c(Id = Trigger.new[0].Id, S__c = 'i'); List<A__c> olds = [SELECT Id FROM A__c]; delete olds; }");
  assert.deepEqual(run(), ['ApexTrigger:TU', []], 'inline update, then delete on A__c');
  // A row built before another DML is saved by its own later DML: its write lands there, after the kids cascade.
  fs.rmSync(path.join(dir, 'triggers', 'TU.trigger'));
  put('triggers', 'TB.trigger', "trigger TB on B__c (after insert) { List<A__c> ps = new List<A__c>(); for (B__c b : Trigger.new) { ps.add(new A__c(Id = b.Parent__c, S__c = 'b')); } update ps; }");
  put('triggers', 'TI.trigger', `trigger TI on A__c (after insert) { ${ups} ${kids} insert kids; update ups; }`);
  assert.deepEqual(run(), ['ApexTrigger:TI', []], 'carried write: update ups saves S__c after TB');
  put('triggers', 'TI.trigger', `trigger TI on A__c (after insert) { ${ups} update ups; ${kids} insert kids; }`);
  assert.deepEqual(run(), ['ApexTrigger:TB', []], 'control: saved before the insert, TB writes last');
  // Two DMLs on one object, read from the body: update then insert runs the insert cascade last.
  put('triggers', 'TB.trigger', "trigger TB on B__c (after insert) { update new A__c(Id = Trigger.new[0].Parent__c, S__c = 'i'); }");
  put('triggers', 'TU.trigger', "trigger TU on B__c (after update) { update new A__c(Id = Trigger.new[0].Parent__c, S__c = 'u'); }");
  const bs = 'List<B__c> bs = [SELECT Id FROM B__c]; update bs;';
  const nb = 'insert new B__c(Parent__c = Trigger.new[0].Id);';
  put('triggers', 'TI.trigger', `trigger TI on A__c (after insert) { ${bs} ${nb} }`);
  assert.deepEqual(run(), ['ApexTrigger:TB', []], 'update b; insert b;');
  put('triggers', 'TI.trigger', `trigger TI on A__c (after insert) { ${nb} ${bs} }`);
  assert.deepEqual(run(), ['ApexTrigger:TU', []], 'insert b; update b;');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('scan.js: K identical self-updates in one body report one cycle, as K = 1 does', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  const out = path.join(dir, 'out.json');
  const cyclesFor = (k) => {
    const body = Array.from({ length: k }, (_, i) => `for (A__c a : ups) { a.S__c = '${i}'; } update ups; `).join('');
    fs.writeFileSync(path.join(dir, 'triggers', 'T.trigger'), `trigger T on A__c (after update) { List<A__c> ups = new List<A__c>(); for (A__c a : Trigger.new) { ups.add(new A__c(Id = a.Id)); } ${body}}`);
    scan.main([dir, '--object', 'A__c', '--event', 'update', '--field', 'S__c', '--out', out]);
    return JSON.parse(fs.readFileSync(out, 'utf8')).cycles;
  };
  const one = cyclesFor(1);
  assert.deepEqual(one.map((c) => [c.entry, c.closingEdge]), [['ApexTrigger:T', { from: 'ApexTrigger:T', to: 'CustomObject:A__c', op: 'update' }]]);
  for (const k of [2, 4, 8]) assert.deepEqual(cyclesFor(k), one, `K = ${k}`);
  fs.rmSync(dir, { recursive: true, force: true });
  // Two distinct loops (case 45: one entry, two closing edges) stay two.
  const { read } = require('../automation-scan/read');
  const c45 = chain(read(path.join(__dirname, 'automation-scan', 'cases', '45-pair-16-17')), { object: 'ScanCase45__c', event: 'insert', field: 'Last__c' });
  assert.deepEqual(c45.cycles.map((c) => [c.entry, c.closingEdge.from]), [['Field:ScanCase45P__c.Total__c', 'Flow:ScanCase45P_Rollup_Flow'], ['Field:ScanCase45P__c.Total__c', 'Flow:ScanCase45G_Rollup_Flow']]);
});

test('scan.js: an identical DML after another DML cascades again (update cs; update ds; update cs;)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  for (const d of ['triggers', 'classes']) fs.mkdirSync(path.join(dir, d));
  const out = path.join(dir, 'out.json');
  const rec = path.join(dir, 'rec.json');
  fs.writeFileSync(rec, JSON.stringify({ A__c: { count: 1 } }));
  const t = (n, o, ev, b) => fs.writeFileSync(path.join(dir, 'triggers', `${n}.trigger`), `trigger ${n} on ${o} (${ev}) { ${b} }`);
  const named = (ev) => {
    scan.main([dir, '--object', 'A__c', '--event', ev, '--field', 'S__c', '--record', rec, '--out', out]);
    return JSON.parse(fs.readFileSync(out, 'utf8')).lastWriter?.component ?? null;
  };
  const body = 'List<C__c> cs = [SELECT Id FROM C__c]; List<D__c> ds = [SELECT Id FROM D__c]; update cs; update ds; update cs;';
  // TC's once-guard is spent at the first C update, so TD, after it, is last (not TC at the last C update).
  fs.writeFileSync(path.join(dir, 'classes', 'G.cls'), 'public class G { public static Boolean done = false; }');
  t('T', 'A__c', 'after update', body);
  t('TC', 'C__c', 'after update', "if (!G.done) { G.done = true; update new A__c(Id = Trigger.new[0].A__c, S__c = 'c'); }");
  t('TD', 'D__c', 'after update', "update new A__c(Id = Trigger.new[0].A__c, S__c = 'd');");
  assert.equal(named('update'), 'ApexTrigger:TD', 'once-guarded TC spent at the first C update');
  // Unguarded TC: the second C update, after the D update, runs TC again, so TC is last (TD if only the first cascades).
  t('T', 'A__c', 'after insert', body);
  t('TC', 'C__c', 'after update', "update new A__c(Id = Trigger.new[0].A__c, S__c = 'c');");
  assert.equal(named('insert'), 'ApexTrigger:TC', 'the C update after the D update cascades');
  // A flag spent inside the first cascade: the second C update runs TCB only, so TCB is last (not the spent TC).
  fs.rmSync(path.join(dir, 'triggers', 'TD.trigger'));
  t('T', 'A__c', 'after update', 'List<C__c> cs = [SELECT Id FROM C__c]; update cs; update cs;');
  t('TC', 'C__c', 'after update', "if (!G.done) { G.done = true; update new A__c(Id = Trigger.new[0].A__c, S__c = 'c'); }");
  t('TCB', 'C__c', 'before update', "update new A__c(Id = Trigger.new[0].A__c, S__c = 'b');");
  assert.equal(named('update'), 'ApexTrigger:TCB', 'the flag spent in the first cascade: the second cascades');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('two DMLs on one object cascade in body order: update then insert', () => {
  const g = (u, i) => ({
    nodes: [trig('T', 'A__c', ['after insert']), trig('U', 'B__c', ['after update']), trig('I', 'B__c', ['after insert'])],
    edges: [dml('ApexTrigger:T', 'B__c', 'insert', { at: i }), dml('ApexTrigger:T', 'B__c', 'update', { at: u }), writes('ApexTrigger:U', 'A__c.S__c'), writes('ApexTrigger:I', 'A__c.S__c')],
  });
  assert.equal(chain(g(1, 5), { object: 'A__c', event: 'insert', field: 'S__c' }).lastWriter.component, 'ApexTrigger:I', 'update a; insert b;');
  assert.equal(chain(g(5, 1), { object: 'A__c', event: 'insert', field: 'S__c' }).lastWriter.component, 'ApexTrigger:U', 'insert b; update a;');
});

test('a component that writes the field before and after its own DML is one writer, not a tie with itself', () => {
  const g = { nodes: [trig('T', 'A__c', ['after insert'], ['dynamic Apex'])], edges: [writes('ApexTrigger:T', 'A__c.S__c', { at: 1 }), writes('ApexTrigger:T', 'A__c.S__c', { at: 9, confidence: 'ambiguous' }), dml('ApexTrigger:T', 'B__c', 'insert', { at: 5 })] };
  const r = chain(g, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual([r.chain.length, r.ambiguous.length, r.lastWriter.component, r.lastWriter.candidates], [2, 0, 'ApexTrigger:T', ['ApexTrigger:T']]);
  assert.deepEqual(r.blindSpots.map((b) => b.component), ['ApexTrigger:T'], 'the resumed entry is no second blind spot');
  // Beside a second trigger of the same timing (order not guaranteed) that does not write: still one writer, one member each.
  g.nodes = [trig('T', 'A__c', ['after insert']), trig('U', 'A__c', ['after insert'])];
  const u = chain(g, { object: 'A__c', event: 'insert', field: 'S__c' });
  assert.deepEqual([u.ambiguous.map((a) => a.members), u.lastWriter.component], [[['ApexTrigger:T', 'ApexTrigger:U']], 'ApexTrigger:T']);
});

test('scan.js: a once-guard is keyed by class and flag: two flags of one class guard their blocks apart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  fs.mkdirSync(path.join(dir, 'classes'));
  const out = path.join(dir, 'out.json');
  const put = (sub, name, src) => fs.writeFileSync(path.join(dir, sub, name), src);
  put('', 'r.json', JSON.stringify({ A__c: { count: 1 } }));
  const run = () => {
    scan.main([dir, '--object', 'A__c', '--event', 'insert', '--field', 'S__c', '--record', path.join(dir, 'r.json'), '--out', out]);
    const w = JSON.parse(fs.readFileSync(out, 'utf8')).lastWriter;
    return w ? [w.component, w.stage] : [null, null];
  };
  const ups = "List<A__c> ups = new List<A__c>(); for (A__c a : Trigger.new) { ups.add(new A__c(Id = a.Id, S__c = 'a')); } update ups;";
  const t = (after) => `trigger T on A__c (before insert, after insert) { if (Trigger.isBefore) { if (H.firstBefore) { H.firstBefore = false; for (A__c a : Trigger.new) { a.S__c = 'b'; } } } if (Trigger.isAfter) { if (H.${after}) { H.${after} = false; ${ups} } } }`;
  put('classes', 'H.cls', 'public class H { public static Boolean firstBefore = true; public static Boolean firstAfter = true; }');
  put('triggers', 'T.trigger', t('firstAfter'));
  assert.deepEqual(run(), ['ApexTrigger:T', 'after-triggers'], 'the after block has its own flag: it writes last');
  assert.deepEqual(require('../automation-scan/read').read(dir).edges.filter((e) => e.once).map((e) => e.once).sort(), ['ApexClass:H.firstAfter', 'ApexClass:H.firstAfter', 'ApexClass:H.firstBefore']);
  put('triggers', 'T.trigger', t('firstBefore'));
  assert.deepEqual(run(), ['ApexTrigger:T', 'before-triggers'], 'control: one flag for both blocks, the before block spends it');
  // Across saves: the insert block's update reruns T in an update save, where the update block has its own flag.
  const u = "List<A__c> us = new List<A__c>(); for (A__c a : Trigger.new) { us.add(new A__c(Id = a.Id, S__c = 'u')); } update us;";
  const x = "List<A__c> xs = new List<A__c>(); for (A__c a : Trigger.new) { xs.add(new A__c(Id = a.Id, X__c = 'x')); } update xs;";
  const t2 = (upd) => `trigger T on A__c (after insert, after update) { if (Trigger.isInsert) { if (H.firstInsert) { H.firstInsert = false; ${x} } } if (Trigger.isUpdate) { if (H.${upd}) { H.${upd} = false; ${u} } } }`;
  put('classes', 'H.cls', 'public class H { public static Boolean firstInsert = true; public static Boolean firstUpdate = true; }');
  put('triggers', 'T.trigger', t2('firstUpdate'));
  assert.deepEqual(run(), ['ApexTrigger:T', 'after-triggers'], 'the update block has its own flag: it writes in the update save');
  put('triggers', 'T.trigger', t2('firstInsert'));
  assert.deepEqual(run(), [null, null], 'control: one flag for both blocks, the insert block spends it');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('scan.js: a flag the guarded scope never sets (a bypass set by off()) is no once-guard: the nested run still writes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  fs.mkdirSync(path.join(dir, 'classes'));
  const out = path.join(dir, 'out.json');
  const put = (sub, name, src) => fs.writeFileSync(path.join(dir, sub, name), src);
  put('', 'r.json', JSON.stringify({ A__c: { count: 1 } }));
  const run = () => {
    scan.main([dir, '--object', 'A__c', '--event', 'insert', '--field', 'S__c', '--record', path.join(dir, 'r.json'), '--out', out]);
    const w = JSON.parse(fs.readFileSync(out, 'utf8')).lastWriter;
    return w ? [w.component, w.stage] : [null, null];
  };
  const h = (body) => `public class Handler { public static Boolean bypass = false; public static Boolean first = true; public static void off() { bypass = true; } public static void run(List<A__c> rows) { ${body} } }`;
  const write = "for (A__c a : rows) { a.S__c = 'h'; }";
  put('triggers', 'T.trigger', 'trigger T on A__c (before insert, before update) { Handler.run(Trigger.new); }');
  put('triggers', 'TX.trigger', "trigger TX on A__c (after insert) { for (A__c a : Trigger.new) { update new A__c(Id = a.Id, S__c = 'x'); } }");
  put('classes', 'Handler.cls', h(`if (!bypass) { ${write} }`));
  assert.deepEqual(run(), ['ApexClass:Handler', 'before-triggers'], 'only off() sets bypass: the nested before-update run writes last');
  // A once flag outside the bypass block still guards the write: the nested run is spent, TX writes last.
  put('classes', 'Handler.cls', h(`if (first) { first = false; if (!bypass) { ${write} } }`));
  assert.deepEqual(run(), ['ApexTrigger:TX', 'after-triggers'], 'control: an outer flag the block sets is a once-guard');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('scan.js: a once-flag set after the guarded DML is spent only after its cascade: the nested run re-enters', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  fs.mkdirSync(path.join(dir, 'classes'));
  const out = path.join(dir, 'out.json');
  const put = (sub, name, src) => fs.writeFileSync(path.join(dir, sub, name), src);
  put('', 'r.json', JSON.stringify({ A__c: { count: 1 } }));
  const run = () => {
    scan.main([dir, '--object', 'A__c', '--event', 'update', '--field', 'S__c', '--record', path.join(dir, 'r.json'), '--out', out]);
    const w = JSON.parse(fs.readFileSync(out, 'utf8')).lastWriter;
    return w ? [w.component, w.at.length - 1, w.stage] : [null, null, null];  // depth from the step path
  };
  // TA writes S__c, inserts kids, then sets its flag; TB (kid insert) writes S__c on the parent, whose update reruns TA.
  // An update root: a before insert row has no Id yet, so TB could not update it back.
  put('classes', 'G.cls', 'public class G { public static Boolean done = false; }');
  put('triggers', 'TB.trigger', "trigger TB on B__c (after insert) { List<A__c> ps = new List<A__c>(); for (B__c b : Trigger.new) { ps.add(new A__c(Id = b.Parent__c, S__c = 'b')); } update ps; }");
  const kids = 'List<B__c> kids = new List<B__c>(); for (A__c a : Trigger.new) { kids.add(new B__c()); }';
  const ta = (body) => put('triggers', 'TA.trigger', `trigger TA on A__c (before insert, before update) { if (!G.done) { ${body} } }`);
  ta(`for (A__c a : Trigger.new) { a.S__c = 'a'; } ${kids} insert kids; G.done = true;`);
  assert.deepEqual(run(), ['ApexTrigger:TA', 2, 'before-triggers'], 'flag set after the DML: the nested before-update run writes last');
  ta(`G.done = true; for (A__c a : Trigger.new) { a.S__c = 'a'; } ${kids} insert kids;`);
  assert.deepEqual(run(), ['ApexTrigger:TB', 1, 'after-triggers'], 'control: flag set before the DML, the nested run is spent');
  // Two blocks of one method under one flag set at two positions: still one write edge (setAt is not part of the edge key).
  put('triggers', 'TA.trigger', 'trigger TA on A__c (before insert) { H.a(Trigger.new); }');
  const blk = (v) => `if (!done) { done = true; for (A__c r : rows) { r.S__c = '${v}'; } }`;
  put('classes', 'H.cls', `public class H { static Boolean done = false; public static void a(List<A__c> rows) { ${blk('a')} ${blk('b')} } }`);
  assert.equal(require('../automation-scan/read').read(dir).edges.filter((e) => e.from === 'ApexClass:H' && e.kind === 'writes').length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("scan.js: a before trigger's write on Trigger.new is saved by the triggering save, never by a later DML", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  fs.mkdirSync(path.join(dir, 'classes'));
  const out = path.join(dir, 'out.json');
  const put = (sub, name, src) => fs.writeFileSync(path.join(dir, sub, name), src);
  const run = () => {
    scan.main([dir, '--object', 'A__c', '--event', 'update', '--field', 'S__c', '--out', out]);
    return JSON.parse(fs.readFileSync(out, 'utf8'));
  };
  // TB (B__c update) inserts A__c rows that set S__c: a writer in the B__c cascade that never reruns T's before update.
  put('triggers', 'TB.trigger', "trigger TB on B__c (after update) { insert new A__c(S__c = 'b'); }");
  const bs = 'List<B__c> bs = [SELECT Id FROM B__c]; update bs;';
  const own = "for (A__c r : Trigger.new) { r.S__c = 'a'; }";
  const others = 'List<A__c> others = new List<A__c>(); insert others;';
  const t = (head, body) => put('triggers', 'T.trigger', `trigger T on A__c (${head}) { ${body} }`);
  t('before update', `${own} ${bs} ${others}`);
  let r = run();
  assert.equal(r.lastWriter.component, 'ApexTrigger:TB', 'a Trigger.new write stays before the B__c cascade');
  assert.deepEqual(r.chain.filter((e) => e.component === 'ApexTrigger:T' && e.save === 0).map((e) => [e.writesField, e.resumedAfter ?? null]), [[true, null]]);
  // The probe: a handler that receives Trigger.new writes its rows, then updates B__c and inserts A__c.
  put('classes', 'H.cls', `public class H { public static void run(List<A__c> news) { for (A__c r : news) { r.S__c = 'h'; } ${bs} ${others} } }`);
  t('before update', 'H.run(Trigger.new);');
  assert.equal(run().lastWriter.component, 'ApexTrigger:TB', 'handler class given Trigger.new');
  fs.rmSync(path.join(dir, 'classes', 'H.cls'));
  // Controls: a write after an earlier DML still resumes after it; a new row is saved by its insert; an after trigger moves.
  t('before update', `${bs} ${own} ${others}`);
  assert.equal(run().lastWriter.component, 'ApexTrigger:T', 'control: written after update bs');
  t('before update', `List<A__c> others = new List<A__c>(); others.add(new A__c(S__c = 'o')); ${bs} insert others;`);
  assert.equal(run().lastWriter.component, 'ApexTrigger:T', 'control: a new A__c row is saved by insert others');
  t('before update', `${own} List<A__c> others = new List<A__c>(); others.add(new A__c(S__c = 'o')); insert others;`);
  assert.equal(require('../automation-scan/read').read(dir).edges.filter((e) => e.from === 'ApexTrigger:T' && e.kind === 'writes').length, 1, 'built is not part of the edge key');
  t('before update', `List<A__c> others = new List<A__c>(); others.add(new A__c(S__c = 'o')); ${own} ${bs} insert others;`);
  assert.equal(run().lastWriter.component, 'ApexTrigger:T', 'control: new row first, then the Trigger.new write: the merged write is a new row');
  put('classes', 'H.cls', `public class H { public static void run(List<A__c> news) { List<A__c> ups = new List<A__c>(); for (A__c r : news) { A__c u = new A__c(Id = r.Id); u.S__c = 'h'; ups.add(u); } ${bs} update ups; } }`);
  t('before update', 'H.run(Trigger.new);');
  assert.equal(run().lastWriter.component, 'ApexClass:H', 'control: u = new A__c(Id = ...) then u.S__c is a new row, saved by update ups');
  fs.rmSync(path.join(dir, 'classes', 'H.cls'));
  t('after update', `List<A__c> rows = [SELECT Id FROM A__c]; for (A__c r : rows) { r.S__c = 'a'; } ${bs} ${others}`);
  assert.equal(run().lastWriter.component, 'ApexTrigger:T', 'control: an after trigger row is saved by a later DML');
  // A guarded later DML on the object does not carry the Trigger.new write, so the write is not unsure.
  put('classes', 'G.cls', 'public class G { public static Boolean done = false; }');
  t('before update', `${own} if (!G.done) { G.done = true; ${others} }`);
  r = run();
  assert.deepEqual([r.lastWriter.component, r.lastWriter.hiddenBy ?? null], ['ApexTrigger:T', null], 'no guard from insert others');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a row is built only by a `new` before the write in its own method or a class field, never by a reused name', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  fs.mkdirSync(path.join(dir, 'triggers'));
  fs.mkdirSync(path.join(dir, 'classes'));
  const out = path.join(dir, 'out.json');
  const put = (sub, name, src) => fs.writeFileSync(path.join(dir, sub, name), src);
  const last = () => {
    scan.main([dir, '--object', 'A__c', '--event', 'update', '--field', 'S__c', '--out', out]);
    return JSON.parse(fs.readFileSync(out, 'utf8')).lastWriter.component;
  };
  // As above: TB is last only when the handler's Trigger.new write stays before the B__c cascade.
  put('triggers', 'TB.trigger', "trigger TB on B__c (after update) { insert new A__c(S__c = 'b'); }");
  const bs = 'List<B__c> bs = [SELECT Id FROM B__c]; update bs;';
  const own = "for (A__c r : news) { r.S__c = 'h'; }";
  const others = 'List<A__c> others = new List<A__c>(); insert others;';
  put('triggers', 'T.trigger', 'trigger T on A__c (before update) { H.run(Trigger.new); }');
  const h = (body, rest = '') => put('classes', 'H.cls', `public class H { ${rest} public static void run(List<A__c> news) { ${body} } }`);
  h(`${own} ${bs} ${others}`, 'static void other() { A__c r = new A__c(); insert r; }');
  assert.equal(last(), 'ApexTrigger:TB', 'r = new A__c in another method');
  h(`${own} ${bs} ${others}`, 'static void other() { Http r = new Http(); }');
  assert.equal(last(), 'ApexTrigger:TB', 'r = new Http in another method');
  h(`${own} ${bs} A__c r = new A__c(); insert r;`);
  assert.equal(last(), 'ApexTrigger:TB', 'r = new A__c after the write in the same method');
  h(`A__c r = new A__c(); r.S__c = 'h'; ${bs} update r; r = new A__c(); insert r;`);
  assert.equal(last(), 'ApexClass:H', 'a write between two r = new A__c in one method is built by the first');
  h(`r.S__c = 'h'; ${bs} update r;`, 'static A__c r = new A__c();');
  assert.equal(last(), 'ApexClass:H', 'control: a class field set to a new row is built');
  h(`r.S__c = 'h'; ${bs} update r;`, 'static A__c r; static { r = new A__c(); }');
  assert.equal(last(), 'ApexClass:H', 'a class field set to a new row in a static block is built');
  h(`${own} ${bs} ${others}`, 'public class Inner { A__c r = new A__c(); }');
  assert.equal(last(), 'ApexTrigger:TB', 'r = new A__c in an inner class body is not a field of H');
  h(`r.S__c = 'h'; ${bs} update r;`, 'static A__c r; public class Inner { A__c r = new A__c(); }');
  assert.equal(last(), 'ApexTrigger:TB', 'an inner class field set to a new row, no shadowing: still not built');
  h(`${own} ${bs} ${others}`, 'static A__c r = new A__c();');
  assert.equal(last(), 'ApexTrigger:TB', 'a class field shadowed by the loop variable of the write');
  fs.rmSync(path.join(dir, 'classes', 'H.cls'));
  put('triggers', 'T.trigger', `trigger T on A__c (before update) { for (A__c r : Trigger.new) { r.S__c = 'a'; } ${bs} A__c r = new A__c(); insert r; }`);
  assert.equal(last(), 'ApexTrigger:TB', 'trigger body: r = new A__c after the write');
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a before trigger's workflow rerun keeps its Trigger.new write in the triggering save", () => {
  const g = {
    nodes: [trig('T', 'A__c', ['before update']), trig('TB', 'B__c', ['after update']), { id: 'WorkflowRule:A__c.W', type: 'WorkflowRule', object: 'A__c', events: ['update'] }],
    edges: [
      writes('ApexTrigger:T', 'A__c.S__c', { ops: ['before update'], at: 1 }), dml('ApexTrigger:T', 'B__c', 'update', { ops: ['before update'], at: 2 }),
      dml('ApexTrigger:T', 'A__c', 'insert', { ops: ['before update'], at: 3 }), writes('WorkflowRule:A__c.W', 'A__c.X__c'), writes('ApexTrigger:TB', 'A__c.S__c', { ops: ['after update'] }),
    ],
  };
  const r = chain(g, { object: 'A__c', event: 'update', field: 'S__c' });
  assert.deepEqual(r.chain.filter((e) => e.component === 'ApexTrigger:T').map((e) => [e.stage, e.resumedAfter ?? null]), [['before-triggers', null], ['workflow-rules', null]]);
  assert.equal(r.lastWriter.component, 'ApexTrigger:TB');
  // A write on another object is not on Trigger.new: it still lands at its own object's later DML.
  const o = {
    nodes: [trig('T', 'A__c', ['before update']), trig('TI', 'A__c', ['after insert'])],
    edges: [writes('ApexTrigger:T', 'B__c.X__c', { ops: ['before update'], at: 1 }), dml('ApexTrigger:T', 'A__c', 'insert', { ops: ['before update'], at: 2 }), dml('ApexTrigger:T', 'B__c', 'update', { ops: ['before update'], at: 3 }), writes('ApexTrigger:TI', 'B__c.X__c', { ops: ['after insert'] })],
  };
  const ro = chain(o, { object: 'A__c', event: 'update', field: 'B__c.X__c' });
  assert.deepEqual([ro.lastWriter.component, ro.chain.filter((e) => e.component === 'ApexTrigger:T' && e.writesField).map((e) => e.resumedAfter)], ['ApexTrigger:T', ['A__c insert']]);
});

test('a Process Builder process may be a later writer: it hides a writer before its stage, not one after it', () => {
  const proc = (name, events = ['insert']) => ({ id: `Flow:${name}`, type: 'Flow', object: 'A__c', timing: 'after', stage: 'process-builder', events, order: null, limits: ['process: not read'] });
  const early = [trig('T', 'A__c', ['before insert', 'before update'])];
  const w = writes('ApexTrigger:T', 'A__c.S__c', { ops: ['before insert', 'before update'] });
  const run = (nodes, edges, event = 'insert', record) => chain({ nodes, edges }, { object: 'A__c', event, field: 'S__c', record });
  const hid = run([...early, proc('P')], [w]);
  assert.deepEqual([hid.lastWriter.component, hid.lastWriter.candidates, hid.lastWriter.hiddenBy], [null, ['ApexTrigger:T'], ['Flow:P']]);
  assert.deepEqual(hid.blindSpots.map((b) => [b.component, b.stage, b.reasons, b.afterLastWriter]), [['Flow:P', 'process-builder', ['process: not read'], true]]);
  const other = run([...early, proc('P')], [w], 'update');
  assert.deepEqual([other.lastWriter.component, other.blindSpots], ['ApexTrigger:T', []], 'a process on create only does not touch an update');
  const late = run([...early, proc('P'), flow('F', 'A__c', 'after', ['insert'])], [w, writes('Flow:F', 'A__c.S__c')]);
  assert.deepEqual([late.lastWriter.component, late.blindSpots.map((b) => b.afterLastWriter)], ['Flow:F', [false]]);
  // Two processes have no guaranteed order between them.
  assert.deepEqual(run([proc('P'), proc('Q')], []).ambiguous.map((a) => [a.rule, a.members]), [['process-builder-unordered', ['Flow:P', 'Flow:Q']]]);
  // The state before a process says nothing of the fields after it: a flow it reads as false may still run, and last.
  const when = { ...flow('When', 'A__c', 'after', ['insert'], 20), entry: { filters: [{ field: 'Code__c', operator: 'EqualTo', value: { stringValue: 'x' } }] } };
  const nodes = [flow('F', 'A__c', 'after', ['insert'], 10), when];
  const edges = [writes('Flow:F', 'A__c.S__c'), writes('Flow:When', 'A__c.S__c')];
  const state = { A__c: { Code__c: 'y' } };
  const r = run([proc('P'), ...nodes], edges, 'insert', state);
  assert.deepEqual([r.dropped, r.chain.map((e) => [e.component, e.criteria])], [[], [['Flow:P', UNKNOWN], ['Flow:F', true], ['Flow:When', UNKNOWN]]]);
  assert.deepEqual(run(nodes, edges, 'insert', state).dropped.map((d) => d.component), ['Flow:When'], 'control: no process, the state decides');
});

// A before insert trigger on A__c updates B__c, and B__c has a process; the rule on A__c blocks while Code__c is 1.
test('a process in a save nested before the root record is saved leaves the root rules readable, not the later criteria', () => {
  const proc = { id: 'Flow:P', type: 'Flow', object: 'B__c', timing: 'after', stage: 'process-builder', events: ['update'], order: null, limits: ['process: not read'] };
  const rule = { id: 'ValidationRule:A__c.R', type: 'ValidationRule', object: 'A__c', events: ['insert'], formula: 'Code__c = 1' };
  const when = { ...flow('When', 'A__c', 'after', ['insert']), entry: { filters: [{ field: 'Code__c', operator: 'EqualTo', value: { numberValue: '1' } }] } };
  const run = (nodes, Code__c, op = 'before insert') => chain({ nodes: [trig('T', 'A__c', [op]), rule, when, ...nodes],
    edges: [writes('ApexTrigger:T', 'A__c.S__c', { ops: [op] }), dml('ApexTrigger:T', 'B__c', 'update', { ops: [op] })] }, { object: 'A__c', event: 'insert', field: 'S__c', record: { A__c: { Code__c } } });
  for (const nodes of [[], [proc]]) assert.deepEqual([run(nodes, 1).blockedBy, run(nodes, 1).lastWriter], ['ValidationRule:A__c.R', null]);
  // The rule is false, so the save goes on: the after-save flow reads a state the process may have changed.
  const criteria = (r, c) => r.chain.find((e) => e.component === c)?.criteria ?? r.dropped.find((d) => d.component === c)?.reason;
  assert.deepEqual([criteria(run([], 2), 'Flow:When'), criteria(run([proc], 2), 'Flow:When')], ['criteria false', UNKNOWN]);
  assert.equal(criteria(run([proc], 2), 'ValidationRule:A__c.R'), 'criteria false');
  assert.equal(criteria(run([proc], 2, 'after insert'), 'Flow:When'), UNKNOWN, 'nested in an after trigger');
});

// A before update trigger inserts a second A__c, whose before-save flow sets Code__c on that record only.
test('a write in a save nested before the root record is saved leaves the root rules readable, not the later criteria', () => {
  const rule = { id: 'ValidationRule:A__c.R', type: 'ValidationRule', object: 'A__c', events: ['update'], formula: 'Code__c = 1' };
  const when = { ...flow('When', 'A__c', 'after', ['update']), entry: { filters: [{ field: 'Code__c', operator: 'EqualTo', value: { numberValue: '1' } }] } };
  const op = { ops: ['before update'] };
  const run = (Code__c, edges = []) => chain({ nodes: [trig('T', 'A__c', ['before update']), flow('SetCode', 'A__c', 'before', ['insert']), trig('TI', 'A__c', ['after insert']), rule, when],
    edges: [writes('ApexTrigger:T', 'A__c.S__c', { ...op, at: 1 }), dml('ApexTrigger:T', 'A__c', 'insert', { ...op, at: 2 }), writes('Flow:SetCode', 'A__c.Code__c'), ...edges] },
  { object: 'A__c', event: 'update', field: 'S__c', record: { A__c: { Code__c } } });
  assert.deepEqual([run(1).blockedBy, run(1).lastWriter], ['ValidationRule:A__c.R', null]);
  assert.ok(run(1).chain.some((e) => e.component === 'Flow:SetCode' && e.depth === 1), 'the nested flow ran');
  // SetCode writes only the row the nested insert creates: the root state still decides the later flow.
  assert.deepEqual(run(2).dropped.map((d) => d.component), ['ValidationRule:A__c.R', 'Flow:When']);
  // TI updates other rows, which can be the checked record: from step 7 the field is not read from the state.
  const r = run(2, [writes('ApexTrigger:TI', 'A__c.Code__c', { at: 10 }), dml('ApexTrigger:TI', 'A__c', 'update', { at: 20 })]);
  assert.deepEqual([r.dropped.map((d) => d.component), r.chain.find((e) => e.component === 'Flow:When' && !e.depth).criteria], [['ValidationRule:A__c.R'], UNKNOWN]);
  // The root trigger's own write of the field counts at once, before or after the nested one.
  for (const at of [1, 3]) assert.equal(run(1, [writes('ApexTrigger:T', 'A__c.Code__c', { ...op, at })]).blockedBy, null, `write at ${at}`);
});

// A before-save flow writes S__c, then trigger T on A__c (before insert) runs `body`, with classes in the project.
// Gives the last writer, or who hides it.
const afterFlow = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-forms-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'F.flow-meta.xml'), '<Flow><assignments><assignmentItems><assignToReference>$Record.S__c</assignToReference></assignmentItems><name>S</name></assignments><start><object>A__c</object><recordTriggerType>Create</recordTriggerType><triggerType>RecordBeforeSave</triggerType></start><status>Active</status></Flow>');
  return (body, classes = {}, ops = 'before insert') => {
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.cls')) fs.rmSync(path.join(dir, f));
    for (const [name, src] of Object.entries(classes)) fs.writeFileSync(path.join(dir, `${name}.cls`), src);
    fs.writeFileSync(path.join(dir, 'T.trigger'), `trigger T on A__c (${ops}) { ${body} }`);
    const lw = chain(read(dir), { object: 'A__c', event: 'insert', field: 'S__c' }).lastWriter;
    return lw.component ?? `hidden by ${lw.hiddenBy ?? 'a tie'}`;
  };
};
const T = 'ApexTrigger:T';
const F = 'Flow:F';

test('a write through an index, get, a cast or put is a write of the object it is on', (t) => {
  const run = afterFlow(t);
  assert.equal(run('Integer i = 1;'), F, 'control: the trigger writes nothing');
  for (const body of [
    "Trigger.new[0].S__c = 'x';", "Trigger.new.get(0).S__c = 'x';", "Trigger.newMap.get(id).S__c = 'x';", "trigger.NEW[i + rows[0].size()].S__c = 'x';",
    "List<A__c> rows = Trigger.new; rows[0].S__c = 'x';", "A__c[] rows = Trigger.new; rows[0].S__c = 'x';", "Map<Id, List<A__c>> m; m.get(k)[0].S__c = 'x';", "Map<Id, A__c> m; m.values()[0].S__c = 'x';",
    "((A__c) s).S__c = 'x';", 'for (A__c r : Trigger.new) r.S__c++;',
    "for (A__c r : Trigger.new) r.put('S__c', 'x');", "for (A__c r : Trigger.new) r.put(A__c.S__c, 'x');", "for (SObject r : Trigger.new) r.put(Schema.A__c.S__c, 'x');", "Trigger.new[0].put('S__c', 'x');",
  ]) assert.equal(run(body), T, body);
  assert.equal(run('H.run();', { H: "public class H { public static void run() { Trigger.new[0].S__c = 'x'; } }" }), 'ApexClass:H', 'Trigger.new in a handler is the trigger\'s object');
  for (const body of [
    "Trigger.new[0].Other__c = 'x';", "List<B__c> rows; rows[0].S__c = 'x';", "if (Trigger.new[0].S__c == 'x') { i = 1; }", "for (A__c r : Trigger.new) r.put('Other__c', 'x');", "List<B__c> rows; rows[0].put('S__c', 'x');",
    "// Trigger.new[0].S__c = 'x';\n", "String s = 'r.put(1)';",
  ]) assert.equal(run(body), F, `another field or object, or no write: ${body}`);
});

test('a write whose field or object the scan cannot read hides an earlier writer, and one that is surely another does not', (t) => {
  const run = afterFlow(t);
  for (const body of [
    'for (A__c r : Trigger.new) r.put(field, 1);', 'for (A__c r : Trigger.new) r.put(Consts.FIELD, 1);', "for (SObject r : Trigger.new) r.put('S__c', 1);", "rowOf(id).S__c = 'x';", "wrapper.row.S__c = 'x';", "inherited.S__c = 'x';", "rowOf(id).put('S__c', 1);",
  ]) assert.equal(run(body), `hidden by ${T}`, body);
  for (const body of [
    'List<B__c> bs; bs[0].put(field, 1);', "for (SObject r : Trigger.new) r.put('Other__c', 1);", "rowOf(id).Other__c = 'x';", 'Map<Id, String> m; m.put(field, 1);', 'Map<Id, Map<Id, A__c>> m; m.get(k).put(field, r);', "Cache.Org.put(field, 1);",
    'Box.put(field, 1);',
  ]) assert.equal(run(body, { Box: 'public class Box { public static void put(String k, Object v) {} }' }), F, body);
  assert.equal(run('H.run();', { H: 'public class H { class In { public Map<Id, String> names { get; set; } } public static void run() { In w = new In(); w.names.put(field, 1); } }' }), F, 'a map property of an inner class');
  // A field of a class of the project has the type that its class, or a base of it, declares.
  const ctx = { Ctx: 'public class Ctx extends Root { public Map<Id, Integer> counts; public SObject row; public B__c b; public class In { public Map<Id, Integer> marks; } }', Root: 'public virtual class Root { public static Map<Id, Integer> totals { get; set; } public static SObject last; }' };
  for (const [body, want] of [['Ctx c = new Ctx(); c.counts.put(id, 1);', F], ['Ctx c; c.totals.put(id, 1);', F], ['Ctx.In i; i.marks.put(id, 1);', F], ['Root.totals.put(id, 1);', F], ['Ctx c; c.b.put(name, 1);', F],
    ['Ctx c; c.row.put(name, 1);', `hidden by ${T}`], ['Root.last.put(name, 1);', `hidden by ${T}`], ['Ctx c; c.other.put(id, 1);', `hidden by ${T}`]]) assert.equal(run(body, ctx), want, body);
  assert.equal(run('List<B__c> bs = [SELECT Id FROM B__c WHERE Owner.S__c = :x AND (Parent.S__c = 1)];'), F, 'a query filter is a read');
  const { triggerGraph } = require('../automation-scan/read');
  assert.deepEqual(triggerGraph('T', 'trigger T on A__c (before insert) { Map<Id, A__c> m; m.put(field, r); A__c[] l; l.put(field, r); }', null, new Map()).edges, [], 'a collection\'s put leaves no edge');
  // Only the branch and the method that the save runs count.
  assert.equal(run('if (Trigger.isUpdate) { for (A__c r : Trigger.new) r.put(field, 1); }', {}, 'before insert, before update'), F, 'an update branch');
  assert.equal(run('H.a();', { H: 'public class H { public static void a() { Integer i = 1; } public static void b(A__c r) { r.put(field, 1); } }' }), F, 'a method the trigger does not call');
  assert.equal(run('H.b(Trigger.new[0]);', { H: 'public class H { public static void a() { Integer i = 1; } public static void b(A__c r) { r.put(field, 1); } }' }), 'hidden by ApexClass:H');
  // The trigger's body order is not kept, so its own unread write and its handler's write are a tie.
  const h = { H: "public class H { public static void run(List<A__c> rows) { for (A__c r : rows) r.S__c = 'h'; } }" };
  assert.equal(run('H.run(Trigger.new); for (A__c r : Trigger.new) r.put(field, 1);', h), `hidden by ${T}`);
  assert.equal(run('for (A__c r : Trigger.new) { r.put(field, 1); r.S__c = 1; }'), T, 'control: one component, whichever write is last');
});

test('an unread write after a DML hides the writer that the DML starts', () => {
  const g = (at) => chain({
    nodes: [trig('T', 'A__c', ['after insert']), trig('K', 'B__c', ['after insert'])],
    edges: [dml(T, 'B__c', 'insert', { at: 5 }), { from: T, to: 'Field:?.?', kind: 'unread', obj: null, field: null, reason: 'r', at }, writes('ApexTrigger:K', 'A__c.S__c', { at: 1 }), dml('ApexTrigger:K', 'A__c', 'update', { at: 2 })],
  }, { object: 'A__c', event: 'insert', field: 'S__c' }).lastWriter;
  assert.deepEqual(g(9).hiddenBy, [T], 'after the DML');
  assert.equal(g(1).component, 'ApexTrigger:K', 'before the DML');
  // K's save starts before the new A__c is saved, so what K writes on an A__c is not on the checked record.
  const early = (obj) => chain({
    nodes: [flow('F', 'A__c', 'before', ['insert']), trig('T', 'A__c', ['before insert']), trig('K', 'B__c', ['after insert'])],
    edges: [writes(F, 'A__c.S__c'), dml(T, 'B__c', 'insert', { at: 5 }), { from: 'ApexTrigger:K', to: `Field:${obj ?? '?'}.?`, kind: 'unread', obj, field: null, reason: 'r', at: 1 }],
  }, { object: 'A__c', event: 'insert', field: 'S__c' }).lastWriter;
  assert.equal(early('A__c').component, F);
  assert.deepEqual(early(null).hiddenBy, ['ApexTrigger:K'], 'control: a record of an unread type');
});

test('a call to a class outside the project hides an earlier writer; standard Apex, records and collections do not', (t) => {
  const run = afterFlow(t);
  for (const [body, cls] of [
    ['pkg.Handler.run(Trigger.new);', 'pkg.Handler'], ['Handler.run(Trigger.new);', 'Handler'], ['new Handler().run();', 'Handler'], ['new Handler(Trigger.new);', 'Handler'], ['new pkg.Handler(Trigger.new).run();', 'pkg.Handler'],
    ['Handler h = new Handler(); h.run(Trigger.new);', 'Handler'], ['pkg.Handler h = make(); h.run(Trigger.new);', 'pkg.Handler'], ['System.enqueueJob(new Job());', 'Job'], ['Job j = new Job(); System.enqueueJob(j);', 'Job'],
  ]) assert.equal(run(body), `hidden by ApexClass:${cls}`, body);
  for (const body of [
    "System.debug('x'); Database.setSavepoint(); JSON.serialize(x); String.valueOf(1).trim(); Schema.SObjectType.A__c.getName(); Trigger.newMap.keySet(); Trigger.new.size();",
    'A__c r = new A__c(); r.get(f); r.addError(x); A__c q = new A__c(Name = n); A__c.SObjectType.getDescribe(); Setting__c.getInstance(); Account a = new Account(); a.clone(); Account.getSObjectType();',
    'List<A__c> rows = new List<A__c>(); rows.add(r); rows[0].getErrors(); inherited.size(); Map<Id, A__c> m = new Map<Id, A__c>(rows); m.get(k).Name.length();',
    "HttpResponse res = null; res.getBody(); Database.SaveResult sr = null; sr.isSuccess(); String s = 'a'; s.trim(); Date d = Date.today(); d.addDays(1); throw new BadException('x');",
    "LoggingLevel l = LoggingLevel.valueOf('INFO'); RoundingMode.valueOf('UP').name(); DisplayType.valueOf('ID'); SObjectType.A__c.getName(); TriggerOperation.values(); StatusCode.valueOf('X'); Page.Home.getUrl(); Request.getCurrent().getQuiddity(); List<FieldSetMember> fs; fs[0].getFieldPath(); FieldSet f = null; f.getFields(); Cases.generateThreadingMessageId(id);",
  ]) assert.equal(run(body), F, body);
  assert.equal(run('H.run();', { H: 'public class H { class In { void go() {} } enum Op { ONE } public static void run() { In i = new In(); i.go(); new In().go(); Op.ONE.name(); } }' }), F, 'the class\'s own inner types');
  assert.equal(run('H.run();', { H: 'public class H { public static void run() { pkg.Util.go(); } }' }), 'hidden by ApexClass:H', 'called one level down');
  assert.equal(run('new H().run();', { H: 'public class H extends pkg.Base { }' }), 'hidden by ApexClass:H', 'a base class outside the project');
  assert.equal(run('new H().run();', { H: 'public class H extends Base { }', Base: 'public virtual class Base { }' }), F, 'control: a base class in the project');
  assert.equal(run('if (Trigger.isUpdate) { pkg.Handler.run(Trigger.new); }', {}, 'before insert, before update'), F, 'an update branch');
  assert.equal(run('if (x instanceof Handler) { Handler.run(Trigger.new); }'), 'hidden by ApexClass:Handler', 'instanceof declares no variable');
  assert.equal(run('H.run();', { H: 'public class H { public static void run() { if (x instanceof H) { h.trim(); } String s; s.strip(); } }' }), F, 'nor is it a type');
  assert.equal(run('A__c r = null; r.getQuickActionName(); rows[0].Owner.strip();'), F, 'a method of a custom object\'s record, and of a value of an indexed one');
  // A job outside the project runs after the commit, so it hides an after-save flow too.
  const { triggerGraph } = require('../automation-scan/read');
  const job = (body) => { const g = triggerGraph('T', `trigger T on A__c (after insert) { ${body} }`, null, new Map()); return chain({ nodes: [flow('G', 'A__c', 'after', ['insert']), ...g.nodes], edges: [writes('Flow:G', 'A__c.S__c'), ...g.edges] }, { object: 'A__c', event: 'insert', field: 'S__c' }).lastWriter; };
  assert.deepEqual(job('System.enqueueJob(new Job());').hiddenBy, ['ApexClass:Job']);
  assert.equal(job('pkg.Handler.run(Trigger.new);').component, 'Flow:G', 'control: a sync call ends before the flow');
  // The trigger's own write and the outside call have no order the scan keeps.
  assert.equal(run("pkg.Handler.run(Trigger.new); for (A__c r : Trigger.new) r.S__c = 'x';"), 'hidden by ApexClass:pkg.Handler');
  const zed = { Zed: "public class Zed { public static void run(List<A__c> rows) { for (A__c r : rows) r.S__c = 'z'; } }" };
  assert.equal(run('Zed.run(Trigger.new); Handler.run(Trigger.new);', zed), 'hidden by ApexClass:Handler', 'a class whose name sorts before the writer\'s');
});

// A trigger framework's base class: run() calls the virtual methods, and nothing in it writes a record.
const FRAMEWORK = `public virtual class TriggerHandler {
  private static Map<String, LoopCount> loops; private static Set<String> bypassed; private Boolean inTrigger;
  static { loops = new Map<String, LoopCount>(); bypassed = new Set<String>(); }
  public TriggerHandler() { this.setContext(); }
  public virtual void run() {
    if (!validateRun()) { return; }
    addToLoopCount();
    if (Trigger.isBefore) { this.beforeInsert(); } else { this.afterInsert(); }
  }
  public static void bypass(String name) { TriggerHandler.bypassed.add(name); }
  private void setContext() { this.inTrigger = true; }
  private void addToLoopCount() { String n = getName(); if (loops.containsKey(n) && loops.get(n).increment()) { throw new HandlerException('max'); } }
  private Boolean validateRun() { return inTrigger && !bypassed.contains(getName()); }
  private String getName() { return String.valueOf(this).substring(0, 3); }
  protected virtual void beforeInsert() {}
  protected virtual void afterInsert() {}
  protected void stamp(List<A__c> rows) { for (A__c r : rows) r.S__c = 'base'; }
  private class LoopCount { private Integer count; public Boolean increment() { this.count++; return count > 5; } }
  public class HandlerException extends Exception {}
}`;
const H = 'ApexClass:H';
const SETS = "for (A__c r : (List<A__c>) Trigger.new) r.S__c = 'x';";

test('a write in a base class of the project is the write of the class that extends it', (t) => {
  const run = afterFlow(t);
  const base = (body) => `public virtual class Base { ${body} }`;
  const go = `public void go() { ${SETS} }`;
  const h = 'public class H extends Base { }';
  assert.equal(run('new H().go();', { H: h, Base: base(go) }), H, 'one level');
  assert.equal(run('H h = new H(); h.go();', { H: h, Base: base(go) }), H, 'through a variable');
  assert.equal(run('new H().go();', { H: 'public class H extends Mid { }', Mid: 'public virtual class Mid extends Top { }', Top: go.replace(/^/, 'public virtual class Top { ') + ' }' }), H, 'two levels');
  assert.equal(run('new H().go();', { H: 'public class H extends mid { }', Mid: `public virtual class Mid extends Top { ${go} }`, Top: 'public virtual class Top { }' }), H, 'the middle one');
  assert.equal(run('H.start();', { H: 'public class H extends Base { public static void start() { new H().go(); } }', Base: base(go) }), H, 'from a method of the class');
  assert.equal(run('new H().go();', { H: h, Base: base('public void go() { for (A__c r : rows) r.put(name, 1); }') }), `hidden by ${H}`, 'a write the reader cannot read');
  assert.equal(run('new H().go();', { H: 'public class H extends Mid { }', Mid: 'public virtual class Mid extends pkg.Base { }' }), `hidden by ${H}`, 'the top one is outside the project');
  assert.equal(run('new H().idle();', { H: h, Base: base(`${go} public void idle() { }`) }), F, 'a method of the base that nothing calls');
  assert.equal(run('new H().go();', { H: h, Base: base("public void go() { for (A__c r : (List<A__c>) Trigger.new) r.Other__c = 'x'; }") }), F, 'another field');
  assert.equal(run('new H().go();', { H: 'public class H extends Base { }', Base: 'public virtual class Base extends H { }' }), F, 'classes that extend each other end the search');
});

test('a base class\'s DML cascades, and its job and constructor run, for the class that extends it', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-base-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = (files) => {
    for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f));
    for (const [n, s] of Object.entries({ 'H.cls': 'public class H extends Base { }', ...files })) fs.writeFileSync(path.join(dir, n), s);
    return chain(read(dir), { object: 'A__c', event: 'insert', field: 'S__c' });
  };
  assert.equal(run({
    'T.trigger': 'trigger T on A__c (after insert) { new H().go(); }', 'Base.cls': 'public virtual class Base { public void go() { B__c b = new B__c(); insert b; } }',
    'Z.trigger': "trigger Z on B__c (after insert) { update new A__c(Id = x, S__c = 'z'); }",
  }).lastWriter?.component, 'ApexTrigger:Z');
  const callout = (go) => run({ 'T.trigger': 'trigger T on A__c (before insert) { new H().go(); }', 'Base.cls': `public virtual class Base { public void go() { ${go} ${SETS} } }` }).blindSpots.map((b) => b.component);
  assert.deepEqual([callout('HttpRequest q = null;'), callout('')], [[H], []], 'a callout of the base before its write is a blind spot');
  const job = `public virtual class Base implements Queueable { public Base() { ${SETS} } public void execute(QueueableContext c) { for (A__c r : [SELECT Id FROM A__c]) r.S__c = 2; } }`;
  const stages = (body) => run({ 'T.trigger': `trigger T on A__c (before insert) { ${body} }`, 'Base.cls': job }).chain.filter((e) => e.component === H && e.writesField).map((e) => e.stage);
  assert.deepEqual(stages('System.enqueueJob(new H());'), ['before-triggers', 'post-commit'], 'the constructor runs in the save, execute after it');
  assert.deepEqual(stages('Helper.queue(new H());'), ['before-triggers', 'post-commit'], 'a job by what the base implements');
});

test('an overridden method of a base class writes only when super calls it', (t) => {
  const run = afterFlow(t);
  const Base = `public virtual class Base { public void run() { apply(Trigger.new); } protected virtual void apply(List<A__c> rows) { ${SETS} } }`;
  const over = (body, params = 'A__c[] theRows') => `public class H extends Base { protected override void apply(${params}) { ${body} } }`;
  assert.equal(run('new H().run();', { H: 'public class H extends Base { }', Base }), H, 'control: not overridden');
  assert.equal(run('new H().run();', { H: over('Integer i = 1;'), Base }), F, 'overridden');
  assert.equal(run('new H().run();', { H: over('super.apply(theRows);'), Base }), H, 'super runs it');
  assert.equal(run('new H().run();', { H: over('Integer i = 1;', 'A__c row'), Base }), H, 'an override of another signature leaves it');
  assert.equal(run('new H().run();', { H: 'public class H extends Mid { protected override void apply(List<A__c> r) { super.apply(r); } }', Mid: 'public virtual class Mid extends Base { protected virtual override void apply(List<A__c> r) { Integer i = 1; } }', Base }), F, 'super is the nearest one');
  assert.equal(run('new H().run();', { H: 'public class H extends Mid { protected override void apply(List<A__c> r) { super.apply(r); } }', Mid: 'public virtual class Mid extends Base { protected virtual override void apply(List<A__c> r) { super.apply(r); } }', Base }), H, 'and its own super');
});

test('a handler of a framework base class that writes nothing, or another field, keeps the sure cause', (t) => {
  const run = afterFlow(t);
  const h = (body) => ({ H: `public class H extends TriggerHandler { ${body} }`, TriggerHandler: FRAMEWORK });
  assert.equal(run('new H().run();', h('public override void beforeInsert() { Integer i = 1; }')), F, 'writes nothing');
  assert.equal(run('new H().run();', h("public override void beforeInsert() { for (A__c r : (List<A__c>) Trigger.new) r.Other__c = 'x'; }")), F, 'another field');
  assert.equal(run('new H().run();', h(`public override void beforeInsert() { ${SETS} }`)), H, 'control: the field');
  assert.equal(run('new H().run();', h('public override void beforeInsert() { stamp(Trigger.new); }')), H, 'control: a helper of the base that it calls');
  assert.equal(run('new H().run();', h("public override void beforeInsert() { TriggerHandler.bypass('Other'); }")), F, 'a static of the base that writes nothing');
  assert.equal(run('new H().run();', h('public override void beforeInsert() { new TriggerHandler().run(); }')), `hidden by ${H}`, 'control: another object of the base');
  // What the base itself cannot show is no limit of each handler.
  const logs = { ...h('public override void beforeInsert() { Integer i = 1; }'), Log: 'public class Log { public static void add() { } }' };
  assert.equal(run('new H().run();', { ...logs, TriggerHandler: FRAMEWORK.replace('addToLoopCount();', 'Log.add();') }), F, 'the base calls another class');
});

test('a base class and the class that extends it keep their own names, guards and callouts', (t) => {
  const run = afterFlow(t);
  // The base's r is an A__c, the class's a B__c: only the class's write runs, on a B__c.
  const Base = "public virtual class Base { protected List<A__c> rows; public static Boolean done = false; public void run() { go(); } protected virtual void go() { } protected void other() { A__c r = null; r.Name = 'x'; } }";
  const h = (body) => ({ H: `public class H extends Base { protected override void go() { ${body} } }`, Base });
  assert.equal(run('new H().run();', h("B__c r = null; r.S__c = 'x';")), F, 'a name of both');
  assert.equal(run('new H().run();', h("rows[0].S__c = 'x';")), H, 'a field of the base has its type');
  assert.equal(run('new H().run();', h("if (!done) { done = true; rows[0].S__c = 'x'; }")), 'hidden by ApexClass:Base', 'a static guard of the base');
  // The class of an inherited field is the one that the base declares.
  const field = (type, extra) => run('new H().run();', { ...h('service.doIt();'), Base: Base.replace('protected List', `protected ${type} service; protected List`), ...extra });
  assert.equal(field('Svc', { Svc: 'public class Svc { public void doIt() { } }' }), F, 'a class of the project');
  assert.equal(field('pkg.Svc'), `hidden by ${H}`, 'control: a class outside the project');
  assert.equal(run('new H().run();', { ...h('Integer i = 1;'), Base: Base.replace('A__c r = null;', 'pkg.Log.write();') }), F, 'what the base calls is no limit of each handler');
  assert.equal(run('new H().run();', { ...h("rows[0].S__c = 'x';"), Base: Base.replace('go(); }', 'HttpRequest q = null; go(); }') }), `hidden by ${H}`, 'a callout of the base before the call');
  const st = 'public static void set(List<A__c> rs) { for (A__c r : rs) r.S__c = 1; }';
  assert.equal(run('H.start();', { H: 'public class H extends Base { public static void start() { again(); } static void again() { } }', Base: `public virtual class Base { ${st} }` }), F, 'a static of the base that nothing calls');
  assert.equal(run('H.start();', { H: 'public class H extends Mid { public static void start() { go(); } }', Mid: 'public virtual class Mid extends Base { protected static void go() { Base.set(Trigger.new); } }', Base: `public virtual class Base { ${st} }` }), H, 'a static called by the name of its class');
});

// What only another class can call on the handler may not run: it hides an earlier writer and is never the sure one.
const MAYBE = `hidden by ${H}`;

test('a handler given to a dispatcher may run each public base method that it does not override', (t) => {
  const run = afterFlow(t);
  const Disp = 'public class Disp { public static void run(Base b) { b.go(); } }';
  const files = (inBase, inH = '') => ({ Disp, H: `public class H extends Base { ${inH} }`, Base: `public virtual class Base { ${inBase} }` });
  const go = `public virtual void go() { ${SETS} }`;
  for (const body of ['Disp.run(new H());', 'Disp.run((Base) new H());', 'H x = new H(); Disp.run(x);', 'Base x; x = new H(); Disp.run(1, X);', 'Base x = (Base) new H(); Disp.run(x);', 'all.add(new H()); Disp.run(all);']) {
    assert.equal(run(body, files(go)), MAYBE, body);
    assert.equal(run(body, files(go, 'public override void go() { }')), F, `overridden: ${body}`);
  }
  assert.equal(run('Disp.run(new H());', files(`public void go() { stamp(); } protected void stamp() { ${SETS} }`)), MAYBE, 'a helper that a public method calls');
  assert.equal(run('Disp.run(new H());', files(`public void go() { } protected void stamp() { ${SETS} }`)), F, 'a helper that the dispatcher cannot call');
  assert.equal(run('Disp.run(new H());', files(`public void go() { } public static void set() { ${SETS} }`)), F, 'a static is no method of the object');
  // An object that no other class of the project gets runs only what the trigger calls on it.
  const idle = files(`${go} public void idle() { }`);
  for (const body of ['new H().idle();', '((H) new H()).idle();', 'H x = new H(); x.idle();', 'H x = new H(); Disp.run(x.size);', 'if (null != new H()) { }', 'Disp.run(new H().size());', 'H x = new H(); Disp.run(y.x);', 'new H().idle(); Disp.run(Other.H.class);', 'System.debug(new H());', 'H x = new H(); System.debug(x);']) assert.equal(run(body, idle), F, body);
});

test('a handler that a trigger gives to a dispatcher by its type is read as one that the trigger makes', (t) => {
  const run = afterFlow(t);
  const Disp = 'public class Disp { public static void run(Type t) { ((Base) t.newInstance()).go(); } }';
  const Base = 'public virtual class Base { public virtual void go() { } }';
  const h = (body) => ({ Disp, Base, H: `public class H extends Base { public override void go() { ${body} } }` });
  for (const body of ['Disp.run(H.class);', 'Disp.run(h . CLASS);', 'Type t = H.class; Disp.run(t);']) {
    assert.equal(run(body, h(SETS)), MAYBE, body);
    assert.equal(run(body, h('Integer i = 1;')), F, `writes nothing: ${body}`);
  }
  assert.equal(run('Disp.run(H.class);', { Disp, H: 'public class H extends Base { }', Base: Base.replace('{ } }', `{ ${SETS} } }`) }), MAYBE, 'the write is in the base');
  for (const body of ['Disp.run(H.class.getName());', 'System.debug(H.class);', 'Type t = H.class;', 'Disp.run(Other.class);', 'Disp.run(Other.H.class);']) assert.equal(run(body, h(SETS)), F, body);
});

test('a write that only a dispatcher can start is possible, one that the trigger itself starts is sure', (t) => {
  const run = afterFlow(t);
  const Disp = 'public class Disp { public static void run(H h) { h.go(); } }';
  const h = (body) => ({ Disp, H: `public class H { ${body} }` });
  const idle = h(`public void go() { } public void idle() { ${SETS} }`);
  assert.equal(run('Disp.run(new H());', idle), MAYBE, 'a method of its own that nothing calls');
  assert.equal(run('Disp.run(new H());', h(`public void go() { } public void run() { ${SETS} }`)), MAYBE, 'Disp.run( is no call of H.run(');
  assert.equal(run('Disp.run(new H()); G g = new G(); g.idle();', { ...idle, G: 'public class G { public void idle() { } }' }), MAYBE, 'the same name on another object');
  for (const body of ['H x = new H(); x.idle(); Disp.run(x);', 'Object x; x = (H) new h(); Disp.run(x); X.IDLE();', 'Disp.run(new H()); new H().idle();']) assert.equal(run(body, idle), H, body);
  assert.equal(run('H x = new H(); x.go(); Disp.run(x);', h(`public void go() { stamp(); } void stamp() { ${SETS} }`)), H, 'a helper of a method that the trigger calls');
  assert.equal(run('Disp.run(new H());', h(`public H() { ${SETS} }`)), H, 'the constructor');
  assert.equal(run('Disp.run(H.class);', h(`public H() { ${SETS} }`)), MAYBE, 'the constructor, when only the dispatcher can make one');
  assert.equal(run('Disp.run(new H());', h(`{ ${SETS} }`)), H, 'code outside every method');
  assert.equal(run('Disp.run(H.class);', h(`{ ${SETS} }`)), MAYBE, 'the same, when only the dispatcher can make one');
  const job = { Disp, H: "public class H implements Queueable { public void execute(QueueableContext c) { for (A__c r : [SELECT Id FROM A__c]) r.S__c = 'x'; update rows; } }" };
  assert.equal(run('H x = new H(); System.enqueueJob(x); Disp.run(x);', job), H, 'the trigger queues the job');
  assert.equal(run('Disp.run(new H());', job), MAYBE, 'only the dispatcher can queue it');
  // The first call of a class in the body and a later one are read alike.
  assert.equal(run('H.start(); Disp.run(new H());', h(`public static void start() { } public void idle() { ${SETS} }`)), MAYBE, 'after a static call');
});

test('a save that only a dispatcher can start gives possible writers', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-maybe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const w = (n, s) => fs.writeFileSync(path.join(dir, n), s);
  w('Disp.cls', 'public class Disp { public static void run(H h) { h.go(); } }');
  w('Z.trigger', "trigger Z on B__c (after insert) { update new A__c(Id = x, S__c = 'z'); }");
  const run = (body, h) => {
    w('H.cls', `public class H { ${h} }`);
    w('T.trigger', `trigger T on A__c (after insert) { ${body} }`);
    const lw = chain(read(dir), { object: 'A__c', event: 'insert', field: 'S__c' }).lastWriter;
    return lw.component ?? `hidden by ${lw.hiddenBy}`;
  };
  const Z = 'ApexTrigger:Z';
  const b = 'public void idle() { insert new B__c(); }';
  assert.equal(run('H x = new H(); x.idle(); Disp.run(x);', b), Z, 'control: the trigger starts it');
  assert.equal(run('Disp.run(new H());', b), `hidden by ${Z}`, 'only the dispatcher can start it');
  assert.equal(run('H x = new H(); x.go(); Disp.run(x);', `${b} public void go() { insert new B__c(); }`), Z, 'a sure save after the same possible one');
  const deep = "trigger Z on B__c (after insert) { insert new C__c(); }";
  w('Y.trigger', "trigger Y on C__c (after insert) { update new A__c(Id = x, S__c = 'y'); }");
  const z = fs.readFileSync(path.join(dir, 'Z.trigger'), 'utf8');
  w('Z.trigger', deep);
  assert.equal(run('new H().idle();', b), 'ApexTrigger:Y', 'control: a save in that save');
  assert.equal(run('Disp.run(new H());', b), 'hidden by ApexTrigger:Y', 'a save in a possible save');
  w('Z.trigger', z);
  // go() sets a row that only the DML of save() can carry to the org.
  const row = "A__c r = new A__c(Id = x); public void go() { r.S__c = 'x'; } public void save() { update r; }";
  assert.equal(run('H x = new H(); x.go(); x.save(); Disp.run(x);', row), H, 'control: the trigger saves the row');
  assert.equal(run('H x = new H(); x.go(); Disp.run(x);', row), MAYBE, 'only the dispatcher can save the row');
});

// H writes the field in idle(); go() writes nothing. Each row is a trigger body with the answer for an insert.
const IDLE = `public H init() { return this; } public H copy() { return new H(); } public void go() { } public void idle() { ${SETS} }
  public static H make() { return new H(); } static H inst = new H(); public static H prop { get; set; }`;
const G = 'public class G { public void go() { } public void idle() { } }';
const rows = (run, classes, table) => { for (const [body, want] of table) assert.equal(run(body, classes, 'before insert, before update'), want, body); };

test('a call on a handler object runs only the methods it reaches', (t) => {
  const run = afterFlow(t);
  const h = (body) => ({ G, H: `public class H { ${body} }` });
  rows(run, h(IDLE), [
    ['new H().go();', F], ['new H().idle();', H], ['H h = new H(); h.go();', F], ['H h = new H(); h.idle();', H], ['h x = New h(); X.IDLE();', H],
    ['H x = new H(); if (Trigger.isUpdate) { x.idle(); } if (Trigger.isInsert) { x.go(); }', F], ['H x = new H(); if (Trigger.isInsert) { x.idle(); }', H],
    ['H x; if (Trigger.isUpdate) { x = new H(); } if (x != null) x.idle();', F], ['H x; if (Trigger.isInsert) { x = new H(); } if (x != null) x.idle();', H],
    ['H x = new H(); System.debug(x); Boolean b = x == null || x instanceof H; x.go();', F], ["H x = new H(); String s = '' + x;", F], ['new H().toString();', F], ['if (y) new H();', F], ['G h = new G(); h.idle();', F],
  ]);
  const x = 'public void x() { }';
  rows(run, h(`public H() { step(); } void step() { ${SETS} } ${x}`), [['new H();', H], ['new H().x();', H]]);
  rows(run, h(`Integer i = step(); static Integer step() { ${SETS} return 1; } ${x}`), [['new H().x();', H]]);
  rows(run, h(`{ step(); } static void step() { ${SETS} } ${x}`), [['new H().x();', H]]);
  rows(run, h(`static Map<String, H> all = new Map<String, H>{ 'a' => step() }; static H step() { ${SETS} return null; } ${x}`), [['new H().x();', H]]);
  const helper = `public void go() { step(); } void step() { ${SETS} } ${x}`;
  rows(run, h(helper), [['new H().go();', H], ['new H().x();', F]]);
});

test('an object of a handler is followed through a variable, a cast, a fluent call, a factory and a static field', (t) => {
  const run = afterFlow(t);
  const classes = { G, H: `public class H { ${IDLE} }` };
  // Each shape calls go(), and the same one with idle() names H.
  for (const body of [
    'H a = new H(); H b = a; b.go();', 'H a; a = (H) new H(); a.go();', 'new H().init().go();', 'H a = new H().init(); a.go();', 'new H().copy().go();', '((H) new H()).go();', '(new H()).go();',
    'H.make().go();', 'H a = H.make(); a.go();', 'H.inst.go();', 'H.prop.go();', 'H a = H.inst; a.go();', '((H) all[0]).go();', 'H a = (H) all[0]; a.go();', 'for (H a : all) { a.go(); }', 'H a = new H(); a?.go();',
  ]) rows(run, classes, [[body, F], [body.replace(/\bgo\(/, 'idle('), H]]);
  // A name is an object of H only in the block that declares it.
  rows(run, classes, [
    ['if (x) { H a = new H(); a.go(); } if (y) { G a = new G(); a.idle(); }', F], ['for (H a : all) { a.go(); } for (G a : gs) { a.idle(); }', F], ['for (H a : all) a.go(); for (G a : gs) a.idle();', F],
    ['if (x) { G a = new G(); a.go(); } if (y) { H a = new H(); a.idle(); }', H],
  ]);
});

test('a method that may run on a handler object is a possible writer, never dropped', (t) => {
  const run = afterFlow(t);
  const h = { G, H: `public class H { ${IDLE} }` };
  rows(run, h, [
    ['List<H> l = new List<H>(); l.add(new H());', MAYBE], ['List<H> l = new List<H>{ new H() };', MAYBE], ['H a = x ? new H() : null; a.go();', MAYBE], ['new Wrap(new H());', `${MAYBE},ApexClass:Wrap`],
    ['Object a = new H(); a = other; a.idle();', MAYBE], ['Object a = new H(); if (y) { a = null; } a.idle();', H], ['Object a = new H(); a.idle(); a = other;', H],
    ['Object a = new H(); if (Trigger.isUpdate) { a = other; } if (Trigger.isInsert) { a.idle(); }', H],
  ]);
  const alien = { H: `public class H extends pkg.Base { public void go() { } public void idle() { ${SETS} } }` };
  assert.equal(run('new H().run();', alien), MAYBE, 'a method the reader does not find');
  const Base = `public virtual class Base { public void run() { ${SETS} } public void none() { } }`;
  rows(run, { Base, G, H: 'public class H extends Base { }' }, [['Base b = (Base) x; b.run();', 'hidden by ApexClass:Base'], ['Base b = (Base) x; b.none();', F], ['Base b = new H(); b.run();', H], ['l = new List<Base>{ new H() };', MAYBE]]);
  const Runner = 'public interface Runner { void run(); }';
  rows(run, { Runner, H: `public class H implements Runner { public Runner me() { return null; } public static Runner any() { return null; } public Runner self() { return this; } public Runner pick() { if (x) { return other; } return this; } public void run() { ${SETS} } }` }, [['Runner r = new H(); r.run();', H], ['Runner r = new H(); r.me();', F], ['new H().me().toString();', MAYBE], ['H.any().toString();', MAYBE],
    ['new H().self().run();', H], ['new H().self().me();', F], ['new H().pick().run();', MAYBE]]);
  rows(run, { H: `public class H { public Integer two() { return 1; } public H two(Integer i) { return this; } public void idle() { ${SETS} } }` }, [['new H().two(1).idle();', MAYBE], ['new H().two();', F]]);
});

test('a class follows the objects of itself, and a call that it may make is possible', (t) => {
  const run = afterFlow(t);
  const h = (body) => ({ G, H: `public class H { ${body} public void step() { ${SETS} } public void none() { } H self() { return this; } static H inst = new H(); }` });
  for (const [body, want] of [
    ['new H().step();', H], ['new H().none();', F], ['H o = new H(); o.step();', H], ['H o = new H(); o.none();', F], ['H o = this; o.step();', H], ['self().step();', H], ['self().none();', F], ['this.self().step();', H],
    ['H.inst.step();', H], ['inst.step();', H], ['inst.none();', F], ['String s = String.valueOf(this);', F], ['all.add(this);', MAYBE], ['Object o = new H(); o = other; o.step();', MAYBE],
  ]) assert.equal(run('new H().x();', h(`public void x() { ${body} }`)), want, body);
  assert.equal(run('new H().x();', h('Integer i { get { step(); return 1; } } public void x() { }')), MAYBE, 'a property that something may read');
  assert.equal(run('new H().x();', h('public void x() { } class In { void run() { new H().step(); } }')), MAYBE, 'an inner class that something may use');
  assert.equal(run('new H().x();', h('public void x() { } class In { void run() { step(); } void step() { } }')), F, 'an inner class calls its own method');
  assert.equal(run('H.start();', h('static void other(H o) { o.none(); } public static void start() { other(null); K o = null; o.step(); } class K { void step() { } }')), F, 'a parameter ends with its method');
  // A job that the class queues with its own object runs after the commit.
  const job = (go) => ({ H: `public class H implements Queueable { ${go} public void execute(QueueableContext c) { for (A__c r : [SELECT Id FROM A__c]) r.S__c = 'q'; } }` });
  assert.equal(run('H.go();', job('public static void go() { System.enqueueJob(new H()); }')), H, 'a new object');
  assert.equal(run('new H().go();', job('public void go() { System.enqueueJob(this); }')), H, 'this');
  assert.equal(run('new H().go();', job('public void go() { }')), F, 'control: not queued');
  assert.equal(run('H a = new H(); a.prep(); System.enqueueJob(a);', { H: `public class H implements Queueable { public void prep() { ${SETS} } public void execute(QueueableContext c) { } }` }), H, 'a call before the trigger queues the object');
});

test('a base method that only one trigger calls does not write for another trigger', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-two-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const w = (n, s) => fs.writeFileSync(path.join(dir, n), s);
  w('Base.cls', `public virtual class Base { public void go() { } public void idle() { ${SETS} } }`);
  w('H.cls', 'public class H extends Base { }');
  w('T.trigger', 'trigger T on A__c (before insert) { new H().go(); }');
  w('U.trigger', 'trigger U on B__c (before insert) { new H().idle(); }');
  assert.equal(chain(read(dir), { object: 'A__c', event: 'insert', field: 'S__c' }).lastWriter, null);
  w('T.trigger', 'trigger T on A__c (before insert) { new H().idle(); }');
  assert.equal(chain(read(dir), { object: 'A__c', event: 'insert', field: 'S__c' }).lastWriter.component, H);
  // An interface has no code to run.
  w('Runner.cls', 'public interface Runner { void run(); }');
  w('T.trigger', 'trigger T on A__c (before insert) { Runner r = (Runner) x; r.run(); }');
  assert.equal(read(dir).nodes.some((n) => n.id === 'ApexClass:Runner'), false);
});

test('a write through a name that is a collection somewhere else in the class is a write that ties, not none', (t) => {
  const run = afterFlow(t);
  const first = "for (A__c r : Trigger.new) r.S__c = 'x'; H.run(Trigger.new);";
  const rows = "public static void run(List<A__c> rows) { for (A__c rec : rows) rec.S__c = 'y'; }";
  const TIE = 'hidden by a tie';
  assert.equal(run(first, { H: `public class H { ${rows} }` }), TIE, 'control: the trigger and the handler both write');
  assert.equal(run(first, { H: 'public class H { public static void run(List<A__c> rows) { } }' }), T, 'control: the handler writes nothing');
  for (const other of ['public List<B__c> rec { get; set; }', 'void go() { List<B__c> Rec = null; }', 'void go() { Map<Id, B__c> rec; }', 'B__c[] rec;']) assert.equal(run(first, { H: `public class H { ${other} ${rows} }` }), TIE, other);
  const classes = new Map([['h', { name: 'H', src: `public class H { List<B__c> REC; ${rows} }`, source: 'H.cls' }]]);
  const { edges } = require('../automation-scan/read').triggerGraph('T', 'trigger T on A__c (before insert) { H.run(Trigger.new); }', null, classes, 'T.trigger');
  assert.deepEqual(edges.filter((e) => e.kind === 'writes').map((e) => [e.to, e.confidence]), [['Field:A__c.S__c', 'ambiguous']], 'the record type stays');
});

test('a DML of a base class that the scan cannot type, and an inner class that a dispatcher gets, hide an earlier writer', (t) => {
  const run = afterFlow(t);
  const saves = 'public void save() { update records; } public void idle() { }';
  const base = { H: 'public class H extends Base { }', Base: `public virtual class Base { ${saves} }` };
  assert.equal(run('new H().save();', { H: `public class H { ${saves} }` }), MAYBE, 'control: in the handler itself');
  assert.equal(run('new H().save();', base), MAYBE, 'in the base class');
  assert.equal(run('new H().save();', { ...base, H: 'public class H extends Mid { }', Mid: 'public virtual class Mid extends Base { }' }), MAYBE, 'two levels up');
  assert.equal(run('new H().idle();', base), F, 'a method of the base that nothing calls');
  assert.equal(run('update records;'), `hidden by ${T}`, 'in the trigger');
  assert.equal(run('if (Trigger.isUpdate) { update records; }', {}, 'before insert, before update'), F, 'on another event');
  const Disp = 'public class Disp { public static void run(Type t) { ((Runner) t.newInstance()).go(); } }';
  const outer = (body) => ({ Disp, H: `public class H { public class In { public void go() { ${body} } } }` });
  for (const body of ['Disp.run(H.In.class);', 'Type t = h . In . CLASS; Disp.run(t);']) {
    assert.equal(run(body, outer(SETS)), MAYBE, body);
    assert.equal(run(body, outer('update records;')), MAYBE, `a DML: ${body}`);
    assert.equal(run(body, outer('Integer i = 1;')), F, `writes nothing: ${body}`);
  }
  assert.equal(run('System.debug(H.In.class);', outer(SETS)), F, 'control: given to Apex itself');
});

test('a write in an inner class or a property is possible, and sure when the code that runs reaches it', (t) => {
  const run = afterFlow(t);
  const In = `public class In { public void go() { ${SETS} } }`;
  const Size = `public static Integer size { get { ${SETS} return 1; } set; }`;
  const others = { G: 'public class G { public Integer size; }', Disp: 'public class Disp { public static void run(Type t) { } }' };
  const table = (code, list) => { for (const [body, own, want] of list) assert.equal(run(body, { ...others, H: `public class H { ${own} ${code} }` }), want, `${body} | ${own}`); };
  table(In, [
    ['H.run();', 'static void run() { }', MAYBE], ['H.run();', 'static void other() { new In().go(); } static void run() { }', MAYBE], ['new H.Two();', 'public class Two { }', MAYBE],
    ['H.run();', 'static void run() { new In().go(); }', H], ['H.run();', 'static In one = new In(); static void run() { one.go(); }', H], ['H.run();', 'static void run() { help(); } static void help() { for (In i : all) i.go(); }', H],
    ['H.run();', 'static void run() { new Two().go(); } class Two extends In { }', H], ['new H.In().go();', '', H], ['System.enqueueJob(new H.In());', '', H], ['H.run();', 'static void run() { System.enqueueJob(new In()); }', H],
  ]);
  table(Size, [
    ['H.run();', 'static void run() { }', MAYBE], ['H.run();', 'static void run(Integer size) { Integer i = size; }', MAYBE], ['H.run();', 'static void run() { G g = new G(); Integer i = g.size; }', MAYBE], ['H h = new H(); Integer i = h.other;', 'public Integer other;', MAYBE],
    ['H.run();', 'static Integer run() { return size; }', H], ['H.run();', 'static void run(Integer size) { Integer i = H.size; }', H], ['H.run();', 'static void run() { H h = new H(); Integer i = h.size; }', H], ['H h = new H(); Integer i = h.size;', '', H],
  ]);
  // The type of an inner class runs no method of the outer one, and the inner class no constructor of it.
  const set = `public H() { ${SETS} } public static void set() { ${SETS} }`;
  table('public class In { }', [['Disp.run(H.In.class);', set, F], ['new H.In();', set, F], ['System.enqueueJob(new H.In());', set, F], ['new H();', set, H], ['H h = new H(); Integer i = h.other;', `public Integer other; public void idle() { ${SETS} }`, F]]);
});

test('a property and an inner class of one name are two parts, and the name of a type is no read of the property', (t) => {
  const run = afterFlow(t);
  const own = (code, body) => run('H.run();', { H: `public class H { ${code} static void run() { ${body} } }` });
  const Type = `public class Config { public String name; public void apply() { ${SETS} } } public static Config config { get; set; }`;
  assert.equal(own(Type, 'String n = config.name;'), MAYBE, 'a read of the property runs nothing of the inner class');
  assert.equal(own(Type, 'new Config().apply();'), H, 'control: the inner class');
  const Getter = `public class Config { } public static Config config { get { ${SETS} return null; } }`;
  for (const read of ['String n = config.name;', 'Object o = config;', 'if (config == null) go();', 'if (config) go();', 'return (config);', 'Integer i = config < 2 ? 1 : 0;', 'if (config>0) go();', 'if (0<config) go();', 'for (; i<config; i++) go();', 'go(a, config>0);', 'go(i < 5, config, 3);',
    'all = [SELECT Id FROM A__c WHERE N__c = :config LIMIT 1];', 'all = [SELECT Id FROM A__c WHERE N__c = :H.config AND M__c = 1];', 'Object o = new Map<Object, Integer>{ config => 1 };']) assert.equal(own(Getter, read), H, `a read: ${read}`);
  for (const type of ['Config c = null;', 'Object o = new Config();', 'Object o = new Config[2];', 'List<Config> all;', 'Map<Config, Id> all;', 'Map<Id, Config> all;', 'Config[] all;', 'Object o = (Config) x;', 'return ((Config) x);', 'return (Config) x;', 'H.Config c = null;', 'List<H.Config> all;', 'Map<Id, List<Config>> all;', 'Map<List<Id>, Config> all;', 'Object o = (H.Config) x;',
    'Boolean b = x instanceof Config && a;', 'Object o = JSON.deserialize(s, Config.class);']) assert.equal(own(Getter, type), MAYBE, `a type: ${type}`);
});

test('a queued inner class runs its own job methods, not the @future calls of the outer class', (t) => {
  const run = afterFlow(t);
  const later = `@future static void later() { update new A__c(Id = '001', S__c = 'x'); }`;
  const outer = (execute, body = '') => ({ H: `public class H implements Database.Batchable<SObject> { public void execute(Database.BatchableContext c, List<A__c> all) { ${execute} } ${later} public class W implements Queueable { public void execute(QueueableContext c) { ${body} } } }` });
  assert.equal(run('Database.executeBatch(new H());', outer('later();'), 'after insert'), H, 'control: the outer class queues its @future method');
  assert.equal(run('System.enqueueJob(new H.W());', outer('later();'), 'after insert'), F, 'the inner class writes nothing');
  assert.equal(run('System.enqueueJob(new H.W());', outer('', 'later();'), 'after insert'), MAYBE, 'control: the inner class calls it');
});

test('the candidates go back from the last writer, through those that may not run, to the first that surely writes', () => {
  const change = (name, order) => ({ ...flow(name, 'A__c', 'after', ['update'], order), entry: { formula: 'NOT(ISBLANK(One__c))', onChangeOnly: true } });
  const ops = ['after update'];
  const last = (nodes, edges = []) => {
    const all = [flow('First', 'A__c', 'before', ['update']), trig('T', 'A__c', ops), ...nodes];
    const g = { nodes: all, edges: [...edges, ...all.filter((n) => !edges.some((e) => e.from === n.id)).map((n) => writes(n.id, 'A__c.S__c', n.ops ? { ops } : {}))] };
    const { component, candidates } = chain(g, { object: 'A__c', event: 'update', field: 'S__c' }).lastWriter;
    return [component, candidates.sort()];
  };
  const T1 = 'ApexTrigger:T';
  assert.deepEqual(last([]), [T1, [T1]], 'control: the trigger surely runs');
  assert.deepEqual(last([change('B', 1)]), [null, [T1, 'Flow:B']]);
  assert.deepEqual(last([change('B', 1), change('C', 2)]), [null, [T1, 'Flow:B', 'Flow:C']], 'two that may not run');
  assert.deepEqual(last([change('B'), change('C')]), [null, [T1, 'Flow:B', 'Flow:C']], 'two that may not run, in no order');
  assert.deepEqual(last([change('B', 1), change('C'), flow('D', 'A__c', 'after', ['update'])]), [null, ['Flow:C', 'Flow:D']], 'a tie with one that surely runs');
  assert.deepEqual(last([change('B', 1), flow('D', 'A__c', 'after', ['update'], 2), change('E', 3)]), [null, ['Flow:D', 'Flow:E']], 'not past one that surely runs');
  assert.deepEqual(last([change('B', 1)], [writes(T1, 'A__c.S__c', { ops, possible: true })]), [null, [T1, 'Flow:B', 'Flow:First']], 'through a possible write');
  assert.deepEqual(last([change('B', 1)], [writes(T1, 'A__c.S__c', { ops, afterCallout: true })]), [null, [T1, 'Flow:B', 'Flow:First']], 'through a write after a callout');
  assert.deepEqual(last([change('B', 1)], [writes(T1, 'A__c.S__c', { ops, guard: 'ApexClass:G' })]), [null, [T1, 'Flow:B', 'Flow:First']], 'through a write under a static guard');
  const around = [writes('Flow:B', 'A__c.S__c', { at: 1 }), dml('Flow:B', 'B__c', 'update', { at: 3 }), writes('Flow:B', 'A__c.S__c', { at: 5 })];
  assert.deepEqual(last([change('B', 1)], around), [null, [T1, 'Flow:B']], 'a flow that writes before and after its own DML');
  const twice = { nodes: [change('B', 1), trig('U', 'B__c', ops)], edges: [writes('Flow:B', 'A__c.S__c'), dml('Flow:B', 'B__c', 'update'), dml('ApexTrigger:U', 'A__c', 'update', { ops })] };
  assert.deepEqual(chain(twice, { object: 'A__c', event: 'update', field: 'S__c' }).lastWriter.candidates, ['Flow:B'], 'each name once, though B writes in two saves');
});

test('a static property that a trigger names is a possible writer, never the sure one', (t) => {
  const run = afterFlow(t);
  const get = `public static Boolean ready { get { ${SETS} return true; } set; }`;
  const own = (code) => ({ H: `public class H { ${code} }` });
  const G = { G: 'public class G { public Boolean ready; }' };
  // A read, a set, a map key, a type of its name, and a variable with the name of the class.
  for (const body of ['if (H.ready) { }', 'if (h . READY == true) { }', 'String s = H.ready.format();', 'H.ready = true;', 'Object o = new Map<Boolean, Integer>{ H.ready => 1 };', 'H.Ready c = null;', 'List<H.Ready> c;', 'Object o = (H.Ready) x;', 'G h = new G(); if (h.ready) { }']) assert.equal(run(body, { ...own(get), ...G }), MAYBE, body);
  assert.equal(run('if (H.ready) { }', { H: 'public class H extends Base { }', Base: `public virtual class Base { ${get} }` }), MAYBE, 'in the base class');
  assert.equal(run('H h = Reg.get(); if (h.ready) { }', { H: `public virtual class H { ${get} }`, Reg: 'public class Reg { }' }), MAYBE, 'an object that a different class gives');
  for (const [body, want] of [['if (h.ready) { }', H], ['Object o = new Map<Boolean, Integer>{ h.ready => 1 };', H], ['h.ready = true;', MAYBE]]) assert.equal(run(`H h = new H(); ${body}`, own(get.replace('static ', ''))), want, `control, on an object: ${body}`);
  assert.equal(run('if (Trigger.isUpdate) { if (H.ready) { } }', own(get), 'before insert, before update'), F, 'on another event');
  assert.equal(run('if (H.ready) { }', own(`public static Boolean ready { get { return true; } } static void idle() { ${SETS} }`)), F, 'the getter writes nothing');
  assert.equal(run('if (H.ready) { }', own(`public static Boolean ready { get { set(); return true; } } static void set() { ${SETS} }`)), MAYBE, 'the getter calls a method that writes');
  // A field, and a property that writes nothing, are no call, so what the scan cannot read of their class is no doubt.
  for (const code of ['public static Boolean ready { get; private set; }', 'public static Boolean ready { get { return Setting.on(); } }', 'public static final Boolean ready = true;']) assert.equal(run('if (H.ready) { }', own(`${code} public static void go(String n) { Type.forName(n).newInstance(); ${SETS} }`)), F, code);
});

test('a property that queues a job or calls a class of the project is a call, though its own class writes nothing in it', (t) => {
  const run = afterFlow(t);
  const job = (get) => ({ H: `public class H implements Queueable { public static Boolean ready { get { ${get} return true; } } public Boolean mine { get { ${get} return true; } } static void kick() { System.enqueueJob(new H()); } @future static void later() { set(); } static void set() { update new A__c(Id = '001', S__c = 'x'); } public void execute(QueueableContext c) { set(); } }` });
  for (const get of ['System.enqueueJob(new H());', 'kick();', 'later();']) assert.equal(run('if (H.ready) { }', job(get), 'after insert'), MAYBE, get);
  assert.equal(run('H h = new H(); if (h.mine) { }', job('System.enqueueJob(new H());'), 'after insert'), H, 'the property of an object, that queues the job itself');
  assert.equal(run('if (H.ready) { }', job(''), 'after insert'), F, 'control: it queues nothing');
  const calls = (get, W = SETS) => ({ H: `public class H { public static Boolean ready { get { ${get} return true; } } static void idle() { W.go(); } static void help() { W.go(); } }`, W: `public class W { public static void go() { ${W} } }` });
  for (const get of ['W.go();', 'new W().toString();', 'help();']) assert.equal(run('if (H.ready) { }', calls(get)), MAYBE, get);
  assert.equal(run('if (H.ready) { }', calls('')), F, 'control: only a method that nothing calls uses the other class');
});
