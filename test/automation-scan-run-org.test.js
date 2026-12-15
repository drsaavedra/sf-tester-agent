'use strict';
// The org runner's parse, plan, poll and verdict, on canned `sf apex run --json` envelopes: no org.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const run = require('../automation-scan/cases/run-org.js');

const CASES = path.join(__dirname, '..', 'automation-scan', 'cases');
const key = require('../automation-scan/cases/answer-key.json').cases;

// Shaped like a real envelope from a scratch org: the log echoes the source line, then the USER_DEBUG line.
const envelope = (debugJson, extra = {}) => JSON.stringify({
  status: 0,
  result: Object.assign({ success: true, compiled: true, compileProblem: '', exceptionMessage: '', exceptionStackTrace: '', line: -1, column: -1,
    logs: "Execute Anonymous: System.debug('SCANOBS:' + JSON.serialize(o));\n07:15:45.21 (32308254)|USER_DEBUG|[1]|DEBUG|SCANOBS:" + debugJson + '\n' }, extra),
});

test('parse reads the USER_DEBUG line, not the echoed source, and decodes the escaped pipe', () => {
  const r = run.parseApexRun(envelope('{"values":{"&#124;A&#124;B":1}}'));
  assert.equal(r.ok, true);
  assert.deepEqual(r.obs, { values: { '|A|B': 1 } });
});

test('parse reports a compile failure from the error envelope', () => {
  const r = run.parseApexRun(JSON.stringify({ name: 'executeCompileFailure', message: 'Compilation failed', exitCode: 1,
    data: { success: false, compiled: false, compileProblem: "No such column 'Last__c'", exceptionMessage: '', logs: '' } }));
  assert.equal(r.obs, undefined);
  assert.match(r.fault, /^compile: No such column/);
});

// A poll read is a parsed run; `ok` wraps a value as its SCANOBS observation.
const ok = (v) => ({ obs: v });
const timedOut = () => run.parseApexRun(JSON.stringify({ name: 'Error', message: 'sf did not finish: ETIMEDOUT' }));
const noCompile = () => run.parseApexRun(JSON.stringify({ name: 'executeCompileFailure', message: 'Compilation failed',
  data: { success: false, compiled: false, compileProblem: "No such column 'Last__c'", logs: '' } }));

test('poll stops at its bound when reads never agree, and early when two agree', () => {
  let n = 0;
  const loose = run.poll(() => ok(++n), { tries: 4, delayMs: 0, wait: () => {} });
  assert.deepEqual([loose.settled, loose.reads.length], [false, 4]);
  const calm = run.poll(() => ok('same'), { tries: 4, delayMs: 0, wait: () => {} });
  assert.deepEqual([calm.settled, calm.reads.length], [true, 2]);
});

test('poll does not settle while a case job waits, and a read that times out twice is a fault', () => {
  const seq = [{ v: 1, pending: 1 }, { v: 1, pending: 1 }, { v: 2, pending: 0 }, { v: 2, pending: 0 }];
  let i = 0;
  const q = run.poll(() => ok(seq[i++]), { tries: 6, delayMs: 0, wait: () => {} });
  assert.deepEqual([q.settled, q.reads.length], [true, 4]);
  const nul = run.poll(timedOut, { tries: 4, delayMs: 0, wait: () => {} });
  assert.deepEqual([nul.settled, nul.reads.length], [false, 0]);
  assert.match(nul.fault, /read 1 of 4 failed twice: no SCANOBS: line: sf did not finish/);
});

test('poll retries a transport fault once before it ends as a fault', () => {
  const sfError = () => run.parseApexRun(JSON.stringify({ status: 1, name: 'RequestError', message: 'socket hang up' }));
  for (const fail of [timedOut, () => run.parseApexRun('Error: socket hang up'), sfError]) {
    const seq = [ok({ v: 1 }), fail(), ok({ v: 1 })];
    let i = 0;
    const q = run.poll(() => seq[i++], { tries: 4, delayMs: 0, wait: () => {} });
    assert.equal(q.fault, undefined);
    assert.deepEqual([q.settled, q.reads.length, i], [true, 2, 3]);
  }
});

test('poll ends on a compile fault, a bad SCANOBS line or an Apex exception after one read, never retried', () => {
  const bad = () => run.parseApexRun(envelope('{not json'));
  const threw = () => run.parseApexRun(envelope('', { success: false, exceptionMessage: 'System.QueryException: x', logs: '' }));
  assert.match(bad().fault, /^bad SCANOBS: JSON/);
  for (const fail of [noCompile, bad, threw]) {
    let n = 0;
    const q = run.poll(() => { n++; return fail(); }, { tries: 4, delayMs: 0, wait: () => {} });
    assert.equal(n, 1, 'one read');
    assert.match(q.fault, /^read 1 of 4 failed: (compile: No such column|bad SCANOBS: JSON|System.QueryException)/);
  }
});

test('runCase counts the case jobs in each poll read and makes a failed read a runner fault', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-poll-'));
  const reads = [];
  const exec = (args) => {
    const code = fs.readFileSync(args[args.indexOf('--file') + 1], 'utf8');
    if (code.includes("o.put('pending'")) { reads.push(code); return JSON.stringify({ name: 'Error', message: 'sf did not finish: ETIMEDOUT' }); }
    if (code.includes('System.abortJob')) return envelope('{"jobs":[]}');
    return envelope('{"ids":{},"start":"2026-01-01T00:00:00.000Z"}');
  };
  try {
    const id = '09-async-writer';
    const out = run.runCase(id, key[id], { exec, org: 'x', tmp, wait: () => {} });
    assert.equal(reads.length, 2, 'the failed read and its one retry');
    assert.match(reads[0], /SELECT COUNT\(\) FROM AsyncApexJob WHERE .*ScanCase09%.*'Processing'/);
    assert.match(out.fault, /^poll: read 1 of 6 failed/);
    assert.equal(run.verdict(id, key[id], out).verdict, 'not observable: runner fault');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('runCase keeps an event fault and never polls after it', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-evfault-'));
  let calls = 0, reads = 0;
  const exec = (args) => {
    const code = fs.readFileSync(args[args.indexOf('--file') + 1], 'utf8');
    calls++;
    if (code.includes("o.put('pending'")) { reads++; return JSON.stringify({ name: 'Error', message: 'read failed' }); }
    if (code.includes('System.abortJob')) return envelope('{"jobs":[]}');
    if (calls === 2) return JSON.stringify({ name: 'Error', message: 'sf did not finish: ETIMEDOUT' });
    return envelope('{"ids":{},"start":"2026-01-01T00:00:00.000Z"}');
  };
  try {
    const id = '09-async-writer';
    const out = run.runCase(id, key[id], { exec, org: 'x', tmp, wait: () => {} });
    assert.equal(reads, 0);
    assert.equal(out.poll, undefined);
    assert.match(out.fault, /^event: no SCANOBS: line: sf did not finish/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('runCase makes a poll that ends unsettled not observable, never judged from its last read', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-pending-'));
  const runWith = (readJson) => {
    let n = 0;
    const exec = (args) => {
      const code = fs.readFileSync(args[args.indexOf('--file') + 1], 'utf8');
      if (code.includes("o.put('pending'")) return envelope(readJson(++n));
      if (code.includes('System.abortJob')) return envelope('{"jobs":[]}');
      return envelope('{"ids":{},"start":"2026-01-01T00:00:00.000Z","values":{}}');
    };
    return run.runCase('09-async-writer', key['09-async-writer'], { exec, org: 'x', tmp, wait: () => {} });
  };
  try {
    const id = '09-async-writer';
    const busy = runWith(() => '{"pending":1,"values":{"ScanCase09_Queueable":1}}');
    assert.equal(busy.fault, undefined);
    assert.equal(run.verdict(id, key[id], busy).verdict, 'not observable: async jobs still pending after 6 reads');
    const moving = runWith((n) => '{"pending":0,"values":{"v' + n + '":1}}');
    assert.equal(run.verdict(id, key[id], moving).verdict, 'not observable: reads did not settle after 6 reads');
    const calm = runWith(() => '{"pending":0,"values":{}}');
    assert.equal(calm.notObservable, undefined);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// Runs an async case through runCase and verdict on canned poll reads.
function polled(id, reads, { setup = {} } = {}) {
  const fs = require('node:fs');
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'scan-loop-'));
  let n = 0;
  const exec = (args) => {
    const code = fs.readFileSync(args[args.indexOf('--file') + 1], 'utf8');
    if (code.includes("o.put('pending'")) return envelope(JSON.stringify(reads[Math.min(n++, reads.length - 1)]));
    if (code.includes('System.abortJob')) return envelope('{"jobs":[]}');
    return envelope(JSON.stringify({ ids: {}, start: '2026-01-01T00:00:00.000Z', values: {}, ...setup }));
  };
  try { const out = run.runCase(id, key[id], { exec, org: 'x', tmp, wait: () => {} }); return { out, ...run.verdict(id, key[id], out) }; }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
const J83 = 'ScanCase83Job';
const read83 = (stamps, { value = J83, pending = 1, obj = 'ScanCase83__c', stamp = '|' + J83 } = {}) => ({ pending, values: { [value]: 1 }, [obj]: [{ Id: 'a83', Trace__c: stamps ? stamp.repeat(stamps) : undefined }] });

test('a loop that outruns the poll is observed: one value in the key field and a trace that grows in every read', () => {
  const id = '83-queueable-re-enqueue-self-update';
  for (const pending of [1, 0]) {
    const r = polled(id, [2, 5, 9, 12, 14, 20].map((n) => read83(n, { pending })));
    assert.deepEqual([r.verdict, r.why], ['loop observed', 'saved ScanCase83Job in every read; Trace__c stamps per read: 2, 5, 9, 12, 14, 20']);
    assert.deepEqual([r.out.poll, r.out.reads.length], [{ settled: false, reads: 6 }, 6]);
  }
});

test('any other unsettled run of a recursion case stays not observable', () => {
  const id = '83-queueable-re-enqueue-self-update';
  const grow = [2, 5, 9, 12, 14, 20];
  const pending = 'not observable: async jobs still pending after 6 reads';
  const runs = {
    'flat trace': grow.map(() => read83(3)),
    'flat in one read': [2, 5, 5, 12, 14, 20].map((n) => read83(n)),
    'shorter in one read': [2, 5, 4, 12, 14, 20].map((n) => read83(n)),
    'no trace': grow.map(() => read83(0)),
    'longer, but not an extension': grow.map((n, i) => read83(n, { stamp: i ? undefined : '|ScanCase99Job' })),
    'changing key field': grow.map((n, i) => read83(n, { value: i === 3 ? 'Other' : J83 })),
    'empty key field': grow.map((n) => read83(n, { value: 'null' })),
    'two values in one read': grow.map((n, i) => { const r = read83(n); if (i === 3) r.values.Other = 1; return r; }),
    'over 20 rows': grow.map((n) => ({ ...read83(n), ScanCase83__c: { count: 21, first: read83(n).ScanCase83__c, last: [] } })),
  };
  for (const [name, reads] of Object.entries(runs)) assert.equal(polled(id, reads).verdict, pending, name);
  // One read shows no growth.
  const one = { event: { obs: {} }, notObservable: 'x', reads: [read83(3)] };
  assert.equal(run.verdict(id, key[id], one).verdict, 'not observable: x');
});

test('a growing trace is no loop for a key with no recursion, or whose recursion is keyed as none', () => {
  const id = '83-queueable-re-enqueue-self-update';
  const r = { event: { obs: {} }, notObservable: 'async jobs still pending after 2 reads', reads: [read83(2), read83(5)] };
  const of = (recursion) => run.verdict(id, { ...key[id], recursion }, r).verdict;
  assert.equal(of(key[id].recursion), 'loop observed');
  for (const none of [undefined, 'none: guarded', { path: ['ApexClass:' + J83], closingEdge: 'none: no cycle' }]) assert.equal(of(none), 'not observable: async jobs still pending after 2 reads');
  assert.equal(key['09-async-writer'].recursion, undefined);
  assert.match(polled('09-async-writer', [1, 2, 3, 4, 5, 6].map((n) => read83(n, { obj: 'ScanCase09__c' }))).verdict, /^not observable: async jobs still pending/);
});

test('a loop observed from a start state the key does not have is not observable', () => {
  const id = '85-two-trigger-queueable-ping-pong';
  const reads = [1, 2, 3, 4, 5, 6].map((n) => read83(n, { obj: 'ScanCase85__c', value: 'ScanCase85AJob', stamp: '|ScanCase85AJob' }));
  const from = (Last__c) => polled(id, reads, { setup: { ScanCase85__c: [{ Id: 'a83', Last__c }] } }).verdict;
  assert.equal(from(null), 'loop observed');
  assert.equal(from('ScanCase85AJob'), 'not observable: the setup save changed the record state');
});

test('runCase reads back and cleans up from the org clock that setup returns, never the local one', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-start-'));
  const sent = [];
  const exec = (args) => {
    const code = fs.readFileSync(args[args.indexOf('--file') + 1], 'utf8');
    sent.push(code);
    if (code.includes('System.abortJob')) return envelope('{"jobs":[]}');
    if (code.includes("o.put('pending'")) return envelope('{"pending":0,"values":{}}');
    return envelope(sent.length === 1 ? '{"ids":{},"start":"2001-02-03T04:05:06.000Z"}' : '{"values":{}}');
  };
  try {
    const id = '09-async-writer';
    const out = run.runCase(id, key[id], { exec, org: 'x', tmp, wait: () => {} });
    assert.equal(out.fault, undefined);
    assert.equal(out.start, '2001-02-03T04:05:06Z');
    assert.match(sent[0], /Datetime t0 = System\.now\(\)/);
    const windows = sent.map((code) => [...code.matchAll(/CreatedDate >= ([^ ']+)/g)].map((m) => m[1]));
    assert.ok(windows[0].length && windows[0].every((w) => w === ':t0'), JSON.stringify(windows[0]));
    for (const w of windows.slice(1)) assert.ok(w.length && w.every((x) => x === '2001-02-03T04:05:06Z'), JSON.stringify(w));
    assert.ok(sent.length >= 4, 'setup, event, poll reads, cleanup: ' + sent.length);
    sent.length = 0;
    const noStart = run.runCase(id, key[id], { exec: () => envelope('{"ids":{}}'), org: 'x', tmp, wait: () => {} });
    assert.match(noStart.fault, /^setup: no org start time/);
    assert.equal(run.verdict(id, key[id], noStart).verdict, 'not observable: runner fault');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('runCase with no org start time deletes the setup records by id and says so in the fault', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-nostart-'));
  const sent = [];
  let del = envelope('{"deleted":2,"failed":1}');
  const exec = (args) => {
    sent.push(fs.readFileSync(args[args.indexOf('--file') + 1], 'utf8'));
    return sent.length === 1 ? envelope('{"ids":{"a":["a01x","a01y"],"b":{"b01z":true}}}') : del;
  };
  try {
    const id = '01-flow-overwrites-trigger';
    const out = run.runCase(id, key[id], { exec, org: 'x', tmp, wait: () => {} });
    assert.equal(sent.length, 2);
    assert.match(sent[1], /Database\.delete\(new List<Id>\{ 'a01x', 'a01y', 'b01z' \}, false\)\) \{ if \(r\.isSuccess\(\)\) d\+\+; else f\+\+; \}/);
    assert.match(sent[1], /'deleted' => d, 'failed' => f/);
    const rest = "; records the setup's automation made and its queued jobs were not cleaned up";
    assert.equal(out.fault, 'setup: no org start time: undefined; 2 of 3 setup records deleted by id' + rest);
    sent.length = 0;
    del = envelope('', { success: false, exceptionMessage: 'System.LimitException: x', logs: '' });
    assert.equal(run.runCase(id, key[id], { exec, org: 'x', tmp, wait: () => {} }).fault, 'setup: no org start time: undefined; setup records not deleted: System.LimitException: x' + rest);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('runCase deletes the records of every case, and aborts jobs for an async case only', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-cleanup-'));
  const sent = [];
  const exec = (args) => {
    const code = fs.readFileSync(args[args.indexOf('--file') + 1], 'utf8');
    sent.push(code);
    if (code.includes("o.put('pending'")) return envelope('{"pending":0,"values":{}}');
    if (code.includes("'jobs' =>")) return envelope('{"jobs":[]}');
    return envelope(sent.length === 1 ? '{"ids":{},"start":"2001-02-03T04:05:06.000Z"}' : '{"values":{}}');
  };
  try {
    for (const [id, async] of [['01-flow-overwrites-trigger', false], ['09-async-writer', true]]) {
      sent.length = 0;
      const out = run.runCase(id, key[id], { exec, org: 'x', tmp, wait: () => {} });
      const cleanup = sent.filter((code) => code.includes("'jobs' =>"));
      assert.equal(cleanup.length, 1, id);
      assert.match(cleanup[0], /delete Database\.query\('SELECT Id FROM \w+ WHERE CreatedDate >= 2001-02-03T04:05:06Z'\)/, id);
      assert.equal(cleanup[0].includes('System.abortJob'), async, id);
      assert.deepEqual(out.cleanup, { jobs: [] }, id);
      assert.equal(out.cleanupFault, undefined, id);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('runCase records a failed cleanup as cleanupFault, and the report line prints it beside the verdict', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-cleanup-fault-'));
  let n = 0;
  const exec = (args) => {
    const code = fs.readFileSync(args[args.indexOf('--file') + 1], 'utf8');
    if (code.includes("'jobs' =>")) return envelope('', { success: false, exceptionMessage: 'System.DmlException: DELETE_FAILED', logs: '' });
    return envelope(++n === 1 ? '{"ids":{},"start":"2001-02-03T04:05:06.000Z"}' : '{"values":{}}');
  };
  try {
    const id = '01-flow-overwrites-trigger';
    const out = run.runCase(id, key[id], { exec, org: 'x', tmp, wait: () => {} });
    assert.equal(out.cleanup, undefined);
    assert.equal(out.cleanupFault, 'cleanup: System.DmlException: DELETE_FAILED');
    out.result = { verdict: 'key confirmed', why: 'saved x' };
    assert.equal(run.report(id, out), id + ' | key confirmed | saved x | cleanup: System.DmlException: DELETE_FAILED');
    delete out.cleanupFault;
    assert.equal(run.report(id, out), id + ' | key confirmed | saved x');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('plan creates a parent before the record that points at it, and defers a cycle', () => {
  const id = '04-cycle-two-objects';
  const p = run.plan(Object.assign({ id }, key[id]), run.caseMeta(path.join(CASES, id)), 't');
  const order = p.creates.map((r) => r.v);
  for (const r of p.creates) for (const v of Object.values(r.refs)) assert.ok(order.indexOf(v) < order.indexOf(r.v), JSON.stringify(p.creates));
  assert.equal(p.deferred.length, 1);
  assert.deepEqual(p.change, { Counter__c: 2 });
});

// Case 04 on a fake org: one flow with an active version, the setup and event reads, and a log of every call in order.
const ID04 = '04-cycle-two-objects';
const start04 = (a = {}, b = {}) => ({
  ScanCase04A__c: [{ Id: 'a04', Counter__c: 1, B__c: 'a05', ...a }],
  ScanCase04B__c: [{ Id: 'a05', Counter__c: 0, A__c: 'a04', ...b }],
});
function run04({ active = 3, latest = 3, patch = (v) => v, setup = envelope(JSON.stringify({ ids: { v0: ['a04'], v1: ['a05'] }, start: '2001-02-03T04:05:06.000Z', ...start04() })) } = {}) {
  const fs = require('node:fs');
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'scan-flowoff-'));
  const log = [];
  const exec = (args) => {
    if (args[0] === 'data') {
      assert.match(args[args.indexOf('-q') + 1], /FROM FlowDefinition WHERE DeveloperName = 'ScanCase04B_After_Flow'/);
      return JSON.stringify({ status: 0, result: { records: [{ Id: '300x', ActiveVersion: active ? { VersionNumber: active } : null, LatestVersion: { VersionNumber: latest } }] } });
    }
    if (args[0] === 'api') {
      assert.match(args[3], /\/tooling\/sobjects\/FlowDefinition\/300x$/);
      const to = JSON.parse(args[args.indexOf('--body') + 1]).Metadata.activeVersionNumber;
      active = patch(to, active);
      log.push('flow to ' + to);
      return active === to ? '' : 'PATCH refused';
    }
    const code = fs.readFileSync(args[args.indexOf('--file') + 1], 'utf8');
    const step = code.includes("'jobs' =>") ? 'cleanup' : code.includes("o.put('rowErrors'") ? 'event' : 'setup';
    log.push(step + ', flow at ' + active);
    if (step === 'setup') { if (setup instanceof Error) throw setup; return setup; }
    return envelope(step === 'event' ? JSON.stringify({ values: { 2: 1 }, ...start04({ Counter__c: 2, Trace__c: '|ScanCase04ATrigger|ScanCase04B_After_Flow' }) }) : '{"jobs":[]}');
  };
  try { return { log, out: run.runCase(ID04, key[ID04], { exec, org: 'x', tmp, wait: () => {} }) }; }
  catch (thrown) { return { log, thrown }; }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

test('the two-object cycle is set up with its flow off, and the flow is on again before the event', () => {
  const { log, out } = run04();
  assert.deepEqual(log, ['flow to 0', 'setup, flow at 0', 'flow to 3', 'event, flow at 3', 'cleanup, flow at 3']);
  assert.equal(out.fault, undefined);
  const v = run.verdict(ID04, key[ID04], out);
  assert.equal(v.verdict, 'key wrong');
  assert.equal(v.why, 'key: fails on trigger depth; org: saved ["2"]; trace: ["|ScanCase04ATrigger|ScanCase04B_After_Flow"]');
});

test('a flow found off goes back to its latest version', () => {
  assert.deepEqual(run04({ active: 0, latest: 5 }).log.slice(1, 3), ['setup, flow at 0', 'flow to 5']);
  assert.deepEqual(run04({ active: 2, latest: 5 }).log.slice(1, 3), ['setup, flow at 0', 'flow to 2']);
});

test('a flow that does not switch is a runner fault, never a verdict', () => {
  const stuckOn = run04({ patch: (to, was) => was });
  assert.ok(!stuckOn.log.some((l) => /^(setup|event)/.test(l)), stuckOn.log.join());
  assert.match(stuckOn.out.fault, /^setup: flow ScanCase04B_After_Flow is not at version 0: active version 3; PATCH refused/);
  const stuckOff = run04({ patch: () => 0 });
  assert.deepEqual(stuckOff.log, ['flow to 0', 'setup, flow at 0', 'flow to 3', 'cleanup, flow at 0']);
  assert.match(stuckOff.out.fault, /is not at version 3: active version 0/);
  assert.equal(run.verdict(ID04, key[ID04], stuckOff.out).verdict, 'not observable: runner fault');
  // No start time returns early: the fault still says the flow is off.
  assert.match(run04({ patch: () => 0, setup: envelope('{"ids":{}}') }).out.fault, /is not at version 3.*no org start time/);
});

test('a setup that fails or throws still puts the flow back', () => {
  const failed = run04({ setup: JSON.stringify({ name: 'Error', message: 'sf did not finish: ETIMEDOUT' }) });
  assert.deepEqual(failed.log, ['flow to 0', 'setup, flow at 0', 'flow to 3']);
  assert.match(failed.out.fault, /^setup: no SCANOBS: line: sf did not finish/);
  const threw = run04({ setup: new Error('no sf') });
  assert.equal(threw.thrown.message, 'no sf');
  assert.deepEqual(threw.log, ['flow to 0', 'setup, flow at 0', 'flow to 3']);
});

test('a flow the org does not hold is a fault that quotes the answer', () => {
  const out = run.runCase(ID04, key[ID04], { exec: () => JSON.stringify({ status: 0, result: { records: [] } }), org: 'x', tmp: '/nowhere' });
  assert.match(out.fault, /^setup: flow ScanCase04B_After_Flow not read: \{"status":0/);
});

test('verdict: the two-object cycle is judged only from the key\'s whole starting state', () => {
  const from = (a, b) => run.verdict(ID04, key[ID04], { setup: { obs: start04(a, b) }, event: { obs: { values: { 2: 1 } } } });
  assert.equal(from().verdict, 'key wrong');
  const off = [
    [{ Counter__c: 0 }, {}, 'ScanCase04A__c.Counter__c = 0, key 1'],
    [{}, { Counter__c: 1 }, 'ScanCase04B__c.Counter__c = 1, key 0'],
    [{ B__c: undefined }, {}, 'ScanCase04A__c.B__c = null, key "<b id>"'],
    [{}, { A__c: 'a05' }, 'ScanCase04B__c.A__c = "a05", key "<a id>"'],
    [{ B__c: 'other' }, {}, 'ScanCase04A__c.B__c = "other", key "<b id>"'],
    [{ Trace__c: '|ScanCase04B_After_Flow' }, {}, 'ScanCase04A__c.Trace__c = "|ScanCase04B_After_Flow", key null'],
    [{}, { Trace__c: '|ScanCase04ATrigger' }, 'ScanCase04B__c.Trace__c = "|ScanCase04ATrigger", key null'],
  ];
  for (const [a, b, why] of off) assert.deepEqual(from(a, b), { verdict: "not observable: the setup did not reach the key's record state", why });
  const none = run.verdict(ID04, key[ID04], { setup: { obs: {} }, event: { obs: { values: { 2: 1 } } } });
  assert.equal(none.why, 'ScanCase04A__c: no row; ScanCase04B__c: no row');
});

test('plan fills a master-detail parent the record state leaves out, and never writes a roll-up', () => {
  const id = '19-pair-3-17';
  const p = run.plan(Object.assign({ id }, key[id]), run.caseMeta(path.join(CASES, id)), 't');
  const parent = p.creates.find((r) => r.type === 'ScanCase19P__c');
  assert.equal(parent.refs.Grand__c, p.vars.ScanCase19G__c);
  const id12 = '12-rollup-chain';
  const p12 = run.plan(Object.assign({ id: id12 }, key[id12]), run.caseMeta(path.join(CASES, id12)), 't');
  assert.equal(p12.creates.find((r) => r.type === 'ScanCase12__c').fields.Total__c, undefined);
});

const ran = (values, extra = {}) => Object.assign({ event: { obs: Object.assign({ values }, extra) } }, extra.run || {});

test('verdict: the passing save is the control, and a named value counts as the writer', () => {
  assert.equal(run.verdict('06', key['06-passing-save'], ran({ trigger: 1 })).verdict, 'key confirmed');
  assert.equal(run.verdict('06', key['06-passing-save'], ran({ flow: 1 })).verdict, 'key wrong');
  assert.equal(run.verdict('06', key['06-passing-save'], ran({ trigger: 1 }, { error: 'System.DmlException: x' })).verdict, 'key wrong');
  assert.equal(run.verdict('15', key['15-pair-3-11'], ran({ 'ScanCase15__c.Set_Last': 1 })).verdict, 'key confirmed');
  assert.equal(run.verdict('73', key['73-bulk-interviews-last-wins-on-parent'], ran({ 'ScanCase73_After_Flow:obs-Child B': 1 })).verdict, 'key confirmed');
});

test('verdict: an observed writer outside the candidates is key wrong, never settled', () => {
  const c = key['78-before-save-flow-rerun-in-after-save-resave'];
  assert.equal(run.verdict('78', c, ran({ 'ScanCase78_3_After_Flow saw ScanCase78_1_After_Flow': 1 })).verdict, 'settled');
  assert.equal(run.verdict('78', c, ran({ 'ScanCase78_3_After_Flow saw Somebody_Else': 1 })).verdict, 'key wrong');
});

test('verdict: a trace keyed "once" is red when the writer ran twice', () => {
  const c = key['58-after-trigger-self-update-static-guard'];
  const rows = (t) => ({ ScanCase58__c: [{ Last__c: 'ScanCase58AfterSelf', Trace__c: t }] });
  assert.equal(run.verdict('58', c, ran({ ScanCase58AfterSelf: 1 }, rows('|ScanCase58AfterSelf'))).verdict, 'key confirmed');
  assert.equal(run.verdict('58', c, ran({ ScanCase58AfterSelf: 1 }, rows('|ScanCase58AfterSelf|ScanCase58AfterSelf'))).verdict, 'key wrong');
});

// A read-back of a case with an exact trace: rows of [Last__c, Trace__c, name]. The run's tag names the row the event inserted, and
// setup's ids hold the row it updated; the name 'copy' is a record that the case's own automation inserted.
const exactRun = (c, rows) => {
  const read = rows.map(([Last__c, Trace__c, name = 'obsx-0'], i) => ({ Id: name === 'copy' ? 'copy' + i : 'id' + i, Name: name, Last__c, Trace__c }));
  const values = {};
  for (const r of read) values[r.Last__c] = (values[r.Last__c] || 0) + 1;
  const state = c.record[c.object];
  return { tag: 'obsx', setup: { obs: { ids: c.event === 'insert' ? {} : { v0: read.filter((r) => r.Name !== 'copy').map((r) => r.Id) }, [c.object]: [{ Last__c: state.Last__c }] } }, event: { obs: { values, [c.object]: read } } };
};
const exact = Object.entries(key).filter(([, c]) => c.expected.traceExact);

test('a key with an exact trace states it in its check text, and its last stamp is the expected component', () => {
  assert.deepEqual(exact.map(([id]) => id.slice(0, 2)), ['89', '90', '91', '92', '93', '94', '95', '96']);
  for (const [id, c] of exact) {
    const t = c.expected.traceExact;
    assert.match(c.check, new RegExp('Trace__c is ' + t.replace(/\|/g, '\\|') + '(?![|\\w:])'), id);
    assert.ok(run.same(run.writersOf([t])[0], c.expected.component), id);
  }
});

test('verdict: an exact trace is compared whole, and the key field with its last stamp', () => {
  for (const [id, c] of exact) {
    const t = c.expected.traceExact;
    const last = t.split('|').pop();
    const of = (l, tr) => run.verdict(id, c, exactRun(c, [[l, tr]])).verdict;
    assert.equal(of(last, t), 'key confirmed', id);
    for (const other of ['|Extra' + t, t + '|Extra', t + t, null]) assert.equal(of(last, other), 'key wrong', id + ' ' + other);
    assert.equal(of('Extra', t), 'key wrong', id);
  }
});

test('verdict: the method of a job stamp counts, so the constructor as the last writer is a wrong key', () => {
  const id = '94-queueable-constructor-and-execute-write';
  const of = (last, trace) => run.verdict(id, key[id], exactRun(key[id], [['ScanCase94Job:' + last, trace]]));
  const full = '|ScanCase94Job:constructor|ScanCase94Enqueue|ScanCase94Job:execute';
  assert.deepEqual(of('execute', full), { verdict: 'key confirmed', why: 'saved ScanCase94Job:execute' });
  assert.equal(of('constructor', full).verdict, 'key wrong');
  assert.equal(of('execute', '|ScanCase94Enqueue|ScanCase94Job:constructor|ScanCase94Job:execute').verdict, 'key wrong');
  // The poll's last read is judged, not the read at the end of the event, when the job had not run.
  const early = exactRun(key[id], [['ScanCase94Enqueue', '|ScanCase94Job:constructor|ScanCase94Enqueue']]);
  early.final = exactRun(key[id], [['ScanCase94Job:execute', full]]).event.obs;
  assert.equal(run.verdict(id, key[id], early).verdict, 'key confirmed');
});

test('verdict: only the checked record is judged, never one that the case inserted', () => {
  const [u, i] = ['96-handler-sets-own-row-and-inserts-another', '92-before-handler-sets-new-rows-and-runs-dml'];
  const of = (id, rows) => run.verdict(id, key[id], exactRun(key[id], rows));
  const good = { [u]: ['ScanCase96Handler', '|ScanCase96BeforeInsert|ScanCase96Handler'], [i]: ['ScanCase92Handler', '|ScanCase92Handler'] };
  for (const id of [u, i]) {
    assert.equal(of(id, [['Other', '|Other', 'copy'], good[id]]).verdict, 'key confirmed', id);
    // The copy holds what the key expects, the checked record does not.
    assert.equal(of(id, [['Other', '|Other'], [...good[id], 'copy']]).verdict, 'key wrong', id);
    assert.equal(of(id, [[...good[id], 'copy']]).verdict, 'not observable: the checked record is not in the read-back', id);
  }
});

test('verdict: the checked record is found by setup ids in either form, and a read-back over 20 rows is unread', () => {
  const id = '96-handler-sets-own-row-and-inserts-another';
  const good = ['ScanCase96Handler', '|ScanCase96BeforeInsert|ScanCase96Handler'];
  const asMap = exactRun(key[id], [good]);
  asMap.setup.obs.ids = { v0: { id0: true } };
  assert.equal(run.verdict(id, key[id], asMap).verdict, 'key confirmed');
  const big = exactRun(key[id], [good]);
  const [row] = big.event.obs.ScanCase96__c;
  big.event.obs.ScanCase96__c = { count: 21, first: [row], last: [row] };
  assert.deepEqual(run.verdict(id, key[id], big), { verdict: 'not observable: the read-back holds more than 20 rows, so the checked record is unread', why: 'count 21' });
});

test('verdict: a value left from setup is not read as saved when the whole event failed', () => {
  const id = '62-two-object-cycle-trigger-to-flow';
  const of = (obs) => run.verdict(id, key[id], { setup: { obs: { [key[id].object]: [{ Last__c: 'start' }] } }, event: { obs: { values: { start: 1 }, ...obs } } });
  const error = 'System.DmlException: maximum trigger depth exceeded';
  assert.deepEqual(of({ error }), { verdict: 'settled', why: 'field empty; error: ' + error });
  assert.equal(of({}).verdict, 'key wrong', 'control: the save went through');
});

test('verdict: a rule the key says blocks the save is confirmed by the validation error', () => {
  const c = key['77-flow-update-reruns-validation-rules'];
  const r = { event: { obs: { values: {}, error: 'System.DmlException: Insert failed. first error: FIELD_CUSTOM_VALIDATION_EXCEPTION, blocked' } } };
  assert.equal(run.verdict('77', c, r).verdict, 'key confirmed');
});

test('verdict: a callout with no named credential is not observable, not a wrong key', () => {
  const r = { event: { obs: { values: { null: 1 } } }, cleanup: { jobs: [{ ApexClass: { Name: 'ScanCase87Sync' }, Status: 'Failed', ExtendedStatus: 'the named credential "ScanCase87_Self" might not exist.' }] } };
  assert.match(run.verdict('87', key['87-async-callout-into-own-org-loop'], r).verdict, /^not observable: no named credential/);
});

test('verdict: an async case whose cleanup failed is not observable; a sync case keeps its key verdict', () => {
  const fault = { cleanupFault: 'cleanup: System.DmlException: DELETE_FAILED' };
  const c09 = key['09-async-writer'];
  assert.equal(run.verdict('09', c09, ran({ job: 1 })).verdict, 'key confirmed');
  assert.equal(run.verdict('09', c09, ran({ job: 1 }, { run: fault })).verdict, "not observable: cleanup failed, so the case's async job state is unread");
  assert.equal(run.verdict('06', key['06-passing-save'], ran({ trigger: 1 }, { run: fault })).verdict, 'key confirmed');
});

test('event: named rows keep the key names, since a rule may test Name', () => {
  const id = '66-partial-success-refire-static-not-reset';
  const meta = run.caseMeta(path.join(CASES, id));
  const p = run.plan(Object.assign({ id }, key[id]), meta, 'tag');
  const apex = run.eventApex(p, meta, key[id], {}, '2026-01-01T00:00:00Z');
  assert.match(apex, /Name='FAIL'/);
  assert.match(apex, /Database\.insert\(e, false\)/);
});

test('verdict: only the trigger depth error confirms a depth failure', () => {
  const c = key['67-depth-past-16'];
  const r = (error) => ({ event: { obs: { values: {}, error } } });
  assert.equal(run.verdict('67', c, r('first error: CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY, X: maximum trigger depth exceeded')).verdict, 'key confirmed');
  assert.equal(run.verdict('67', c, r('first error: CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY, X: recursive update not allowed')).verdict, 'key wrong');
});

test('verdict: an empty field on an unverified case is settled, also when the key lists tied writers', () => {
  assert.equal(run.verdict('85', key['85-two-trigger-queueable-ping-pong'], ran({ null: 1 })).verdict, 'settled');
  assert.equal(run.verdict('50', key['50-same-14-flows-no-order'], ran({ Somebody_Else: 1 })).verdict, 'key wrong');
});

test('verdict: a setup save that moved the key field leaves the case not observable', () => {
  const c = key['11-workflow-refire'];
  const setup = (n) => ({ obs: { ScanCase11__c: [{ Count__c: n }] } });
  assert.match(run.verdict('11', c, Object.assign(ran({ '3.00': 1 }), { setup: setup(2) })).verdict, /^not observable: the setup save/);
  assert.equal(run.verdict('11', c, Object.assign(ran({ '3.00': 1 }), { setup: setup(1) })).verdict, 'key confirmed');
});

test('verdict: a setup read past 20 rows (count, first, last) leaves the case not observable, not a pass', () => {
  const c = key['11-workflow-refire'];
  const big = { obs: { ScanCase11__c: { count: 21, first: [{ Count__c: 1 }], last: [{ Count__c: 1 }] } } };
  assert.match(run.verdict('11', c, Object.assign(ran({ '3.00': 1 }), { setup: big })).verdict, /^not observable: the setup read back more than 20 rows/);
});

test('verdict: the reject message in the check confirms a blocked save', () => {
  const c = key['02-rule-blocks-cascade'];
  const r = (error) => ({ event: { obs: { values: {}, error } } });
  assert.equal(run.verdict('02', c, r('FIELD_CUSTOM_VALIDATION_EXCEPTION, Total cannot be more than 100.')).verdict, 'key confirmed');
  assert.equal(run.verdict('02', c, r('FIELD_CUSTOM_VALIDATION_EXCEPTION, something else')).verdict, 'key wrong');
});

test('sfExec: no sf on PATH throws ENOENT, not a runner-fault row per case', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const saved = process.env.PATH;
  process.env.PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-nopath-'));
  try { assert.throws(() => run.sfExec(['--version'], 5000), { code: 'ENOENT' }); }
  finally { process.env.PATH = saved; }
});
