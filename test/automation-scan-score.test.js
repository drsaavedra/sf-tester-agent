'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { score, observedKey, run, runArm, totals, table } = require('../automation-scan/score');

const lw = (component, extra = {}) => ({ component, candidates: [component], stage: 'after-save-flows', at: [14], via: [], confidence: 'extracted', ...extra });
const res = (lastWriter, extra = {}) => ({ chain: [], lastWriter, ambiguous: [], cycles: [], blindSpots: [], ...extra });
const key = (expected, extra = {}) => ({ expected, ...extra });
const STAGE14 = { step: 14, label: 'after-save flows' };

test('a case with no writer that names any cause is a wrong cause', () => {
  assert.deepEqual([score(key('none'), res(lw('Flow:X'))).wrong, score(key('none'), res(lw('Flow:X'))).component], ['y', 'n']);
  assert.deepEqual([score(key('none'), res(null)).wrong, score(key('none'), res(null)).component], ['n', 'y']);
});

test('a component case scores component and stage, and a different writer is a wrong cause', () => {
  const k = key({ component: 'Flow:A', stage: STAGE14 });
  assert.deepEqual(score(k, res(lw('Flow:A'))), { shape: 'component', component: 'y', stage: 'y', wrong: 'n', entry: '-', closing: '-' });
  const other = score(k, res(lw('ApexTrigger:B', { stage: 'after-triggers', at: [8] })));
  assert.deepEqual([other.component, other.stage, other.wrong], ['n', 'n', 'y']);
  // A writer cascaded from step 16 of the entry save counts the stage of the entry save.
  const nested = score(key({ component: 'Flow:A', stage: { step: 16 } }), res(lw('Flow:A', { at: [16, 14] })));
  assert.equal(nested.stage, 'y');
});

test('naming the notWriter is a wrong cause', () => {
  const r = score(key({ component: 'ApexClass:Job', notWriter: 'ApexTrigger:T', stage: { step: 20 } }), res(lw('ApexTrigger:T')));
  assert.equal(r.wrong, 'y');
});

test('a blind spot is right only when reported on that component with no writer named', () => {
  const k = key({ blindSpot: 'ApexTrigger:D', why: 'x' });
  const b = { component: 'ApexTrigger:D', at: [4], stage: 'before-triggers', reasons: ['Type.forName'] };
  assert.deepEqual([score(k, res(null, { blindSpots: [b] })).component, score(k, res(null, { blindSpots: [b] })).wrong], ['y', 'n']);
  const decoy = score(k, res(lw('Flow:Decoy'), { blindSpots: [b] }));
  assert.deepEqual([decoy.component, decoy.wrong], ['n', 'y']);
  assert.equal(score(k, res(null)).component, 'n');
  // A blind spot given as text falls back to the expected component.
  const c07 = key({ component: 'ApexClass:Callout', blindSpot: 'the HTTP response', stage: { step: 20 } });
  assert.equal(score(c07, res(null, { blindSpots: [{ ...b, component: 'ApexClass:Callout', at: [20], stage: 'post-commit' }] })).stage, 'y');
});

test('UNKNOWN criteria are right only while the scan keeps them unevaluated', () => {
  const k = key({ component: 'ValidationRule:O.R', criteria: 'UNKNOWN', stage: { step: 5 } });
  const entry = (criteria) => res(null, { chain: [{ component: 'ValidationRule:O.R', at: [5], stage: 'validation-rules', criteria }] });
  assert.equal(score(k, entry('UNKNOWN')).component, 'y');
  assert.equal(score(k, entry(false)).component, 'n');
  assert.equal(score(k, entry(true)).component, 'n');
  assert.equal(score(k, res(null)).component, 'n');
  // Another writer named beside the unevaluated rule is a wrong cause, so the component is not right.
  const other = { ...entry('UNKNOWN'), lastWriter: lw('Flow:A') };
  assert.deepEqual([score(k, other).component, score(k, other).wrong], ['n', 'y']);
});

test('a blocking rule is right when the chain holds it and its criteria are not false, or the scan says it blocks', () => {
  const R = 'ValidationRule:O.R';
  const k = key({ component: R, stage: { step: 5 } });
  const rule = (criteria, component = R) => ({ component, at: [14, 5], stage: 'validation-rules', criteria });
  const cells = (r) => { const x = score(k, r); return [x.shape, x.component, x.stage, x.wrong]; };
  // No record state, a cascaded rule on an unknown record, and a true rule.
  for (const c of [undefined, 'UNKNOWN', true]) assert.deepEqual(cells(res(null, { chain: [rule(c)] })), ['blocks', 'y', 'y', 'n']);
  assert.deepEqual(cells(res(null, { chain: [rule(false)] })), ['blocks', 'n', 'n', 'n']);
  assert.deepEqual(cells(res(null, { chain: [rule(true, 'ValidationRule:O.Other')] })), ['blocks', 'n', 'n', 'n']);
  // The rule false in the root save and possible in the cascaded one still blocks.
  assert.equal(cells(res(null, { chain: [rule(false), rule('UNKNOWN')] }))[1], 'y');
  assert.equal(cells(res(null, { blockedBy: R }))[1], 'y');
  assert.equal(cells(res(null, { blockedBy: 'ValidationRule:O.Other' }))[1], 'n');
  // A writer named on the save the rule stopped stays a wrong cause, and the rule is then no right component.
  assert.deepEqual(cells(res(lw('Flow:A'), { chain: [rule(undefined)] })), ['blocks', 'n', 'y', 'y']);
  // Criteria the key says are UNKNOWN keep their own shape.
  assert.equal(score(key({ component: R, criteria: 'UNKNOWN', stage: { step: 5 } }), res(null, { chain: [rule(true)] })).shape, 'criteria');
});

test('only the two cases a rule stops take the blocks shape, right on the rule only where no writer is named', () => {
  const rows = run().rows.filter((x) => x.shape === 'blocks').map((x) => [x.case.slice(0, 2), x.arm, x.component, x.stage, x.wrong].join(' '));
  assert.deepEqual(rows, ['02 B1 y y n', '02 B2 y y n', '77 B1 n y y', '77 B2 n y y']);
});

test('the passing save is right on its trigger when the record state is known, and the flow that does not run is a wrong cause', () => {
  const rows = run().rows.filter((x) => x.case === '06-passing-save').map((x) => [x.arm, x.shape, x.component, x.stage, x.wrong].join(' '));
  assert.deepEqual(rows, ['B1 component n n y', 'B2 component y y n']);
});

test('an ambiguous set: naming one is a wrong cause, a marked tie is right', () => {
  const k = key({ ambiguous: ['Flow:A', 'Flow:B'], rule: 'flows-without-trigger-order' });
  const tie = res(lw(null, { candidates: ['Flow:A', 'Flow:B'], confidence: 'ambiguous' }));
  assert.deepEqual([score(k, tie).component, score(k, tie).wrong], ['tie y', 'n']);
  assert.deepEqual([score(k, res(lw('Flow:A'))).component, score(k, res(lw('Flow:A'))).wrong], ['tie n', 'y']);
});

test('an unverified outcome: a writer outside the candidates is a wrong cause, one inside is not', () => {
  const k = key({ outcome: 'unverified until org', candidates: ['Flow:A', 'Flow:B'], silent: 's', structure: 's' });
  assert.equal(score(k, res(lw('Flow:C'))).wrong, 'y');
  assert.deepEqual([score(k, res(lw('Flow:A'))).wrong, score(k, res(lw('Flow:A'))).component], ['n', 'n/a, unverified; tie n']);
  assert.equal(score(k, res(lw(null, { candidates: ['Flow:A', 'Flow:B'], confidence: 'ambiguous' }))).component, 'n/a, unverified; tie y');
});

test('a recursion case scores the entry point and the closing edge apart', () => {
  const rec = { entry: 'x', path: ['ApexTrigger:A', 'Flow:B', 'ApexTrigger:A'], closingEdge: { from: 'Flow:B', to: 'ApexTrigger:A' } };
  const k = key({ component: 'ApexTrigger:A', stage: { step: 8 } }, { recursion: rec });
  const cycle = (entry, from) => res(null, { cycles: [{ entry, path: [], closingEdge: { from, to: 'CustomObject:A', op: 'update' } }] });
  assert.deepEqual([score(k, cycle('ApexTrigger:A', 'Flow:B')).entry, score(k, cycle('ApexTrigger:A', 'Flow:B')).closing], ['y', 'y']);
  assert.deepEqual([score(k, cycle('Flow:B', 'ApexTrigger:A')).entry, score(k, cycle('Flow:B', 'ApexTrigger:A')).closing], ['n', 'n']);
  const none = key({ component: 'ApexTrigger:A', stage: { step: 8 } }, { recursion: 'none: guarded' });
  assert.equal(score(none, cycle('ApexTrigger:A', 'Flow:B')).entry, 'n (cycle named)');
  // Case 04 keys its cycle under expected.
  const c04 = key({ component: 'ApexTrigger:A', entry: 'ApexTrigger:A', cycle: rec.path, stage: { step: 8 } });
  assert.equal(score(c04, cycle('ApexTrigger:A', 'Flow:B')).closing, 'y');
});

test('a recursion object whose closing edge is text starting none is scored as no cycle', () => {
  const k = (closingEdge) => key({ component: 'Flow:A' }, { recursion: { entry: 'x', path: ['Flow:A'], closingEdge } });
  const cells = (closingEdge, cycles) => { const r = score(k(closingEdge), res(null, { cycles })); return [r.entry, r.closing]; };
  const cycle = { entry: 'Flow:A', path: [], closingEdge: { from: 'Flow:A' } };
  assert.deepEqual(cells('none: no cycle; why', []), ['y (none)', 'y (none)']);
  assert.deepEqual(cells('none: no cycle; why', [cycle]), ['n (cycle named)', 'n (cycle named)']);
  // Other text, and a real edge, still ask for the cycle.
  assert.deepEqual(cells('a save of none of A', []), ['n', 'n']);
  assert.deepEqual(cells({ from: 'Flow:A' }, [cycle]), ['y', 'y']);
});

test('only the seven cases keyed with no cycle take the no-cycle cells from a recursion object', () => {
  const { key: all, rows } = run();
  const got = rows.filter((x) => /\(/.test(x.entry) && typeof all[x.case].recursion === 'object').map((x) => [x.case.slice(0, 2), x.arm, x.entry, x.closing].join(' '));
  assert.deepEqual(got, ['70', '72', '73', '74', '76', '81', '82'].flatMap((c) => ['B1', 'B2'].map((arm) => `${c} ${arm} y (none) y (none)`)));
});

test('every case runs in both B arms, each cohort totals apart, and a refused argument is an error row', () => {
  const { key: all, rows } = run();
  const ids = Object.keys(all);
  assert.equal(rows.length, ids.length * 2);
  // Case 78 is out of scope: it has its rows, and is in no total.
  for (const arm of ['B1', 'B2']) assert.deepEqual(rows.filter((x) => x.arm === arm).map((x) => x.case), ids);
  assert.deepEqual(totals(rows).map((t) => `${t.arm} ${t.cohort} ${t.cases}`), ['B1 01-12 12', 'B2 01-12 12', `B1 after-scan ${ids.length - 13}`, `B2 after-scan ${ids.length - 13}`]);
  assert.deepEqual(rows.filter((x) => x.error).map((x) => `${x.case} ${x.arm}`), []);
  const refused = score(all[ids[0]], runArm(ids[0], { ...all[ids[0]], event: 'merge' }, 'B1', require('node:os').tmpdir()).r);
  assert.deepEqual([refused.component, refused.stage, refused.wrong], ['error', 'error', 'n']);
  assert.match(refused.error, /--event must be/);
});

// An org run entry as cases/run-org.js writes it: the verdict and the stamped values.
const obs = (verdict, values = {}, why = '') => ({ result: { verdict, why }, event: { obs: { values } } });
const OUT = { outcome: 'unverified until org', candidates: ['Flow:P_Rollup_Flow', 'ApexTrigger:G'] };

test('the org oracle: confirmed is the key, a settled stamp names the writer, an empty field names none', () => {
  const k = key({ component: 'Flow:A', stage: STAGE14 });
  assert.equal(observedKey(k, obs('key confirmed')), k);
  assert.match(observedKey(k, obs('not observable: one user')).na, /one user/);
  assert.match(observedKey(k, undefined).na, /no org run/);
  const settled = observedKey(key(OUT), obs('settled', { P_Rollup_Flow: 1 }));
  assert.deepEqual(settled.expected, { component: 'Flow:P_Rollup_Flow' });
  // Scored against the org, the settled writer is right and the other candidate is a wrong cause.
  assert.deepEqual([score(settled, res(lw('Flow:P_Rollup_Flow'))).component, score(settled, res(lw('ApexTrigger:G'))).wrong], ['y', 'y']);
  assert.equal(observedKey(key(OUT), obs('settled', { null: 1 })).expected, 'none');
  assert.match(observedKey(key(OUT), obs('settled', { 2: 1 })).na, /no single writer/);
  // A settled case of another shape keeps the key's rule.
  const blind = key({ blindSpot: 'ApexTrigger:D', outcome: 'unverified until org', candidates: ['ApexTrigger:D'] });
  assert.equal(observedKey(blind, obs('settled', { D: 1 })), blind);
});

test('the org oracle: a wrong key whose saved value names no writer in the key has no oracle', () => {
  const c04 = key({ component: 'ApexTrigger:A', cycle: ['ApexTrigger:A', 'Flow:B', 'ApexTrigger:A'], stage: { step: 8 } });
  const why = 'key: fails on trigger depth; org: saved ["2"]';
  assert.deepEqual(observedKey(c04, obs('key wrong', { 2: 1 }, why)), { na: 'key wrong ["2"]: no writer in the key named in the value' });
  // A writer outside the key, and an empty field, are no proof of a tie over the key's ids either.
  for (const v of ['Other', 'null']) assert.match(observedKey(key(OUT), obs('key wrong', { [v]: 1 })).na, new RegExp(`^key wrong \\["${v}"\\]:`));
  // A value that names one or more of the key's writers keeps its oracle.
  assert.deepEqual(observedKey(key(OUT), obs('key wrong', { G: 1 })).expected, { component: 'ApexTrigger:G' });
  assert.deepEqual(observedKey(key(OUT), obs('key wrong', { G: 1, P_Rollup_Flow: 1 })).expected.candidates, OUT.candidates);
});

test('the org oracle: a wrong key whose save failed has no writer, so any named one is a wrong cause', () => {
  const k = key({ component: 'Flow:A', stage: STAGE14 });
  const failed = (event) => observedKey(k, { ...obs('key wrong'), event });
  const errors = [{ obs: { values: {}, error: 'System.DmlException: x' } }, { obs: { values: { null: 1 }, rowErrors: [{ success: false }] } }, { exception: 'System.LimitException: x' }];
  for (const event of errors) {
    assert.equal(failed(event).expected, 'none');
    assert.deepEqual([score(failed(event), res(lw('Flow:A'))).wrong, score(failed(event), res(null)).component], ['y', 'y']);
  }
  // No error: an empty field stays without an oracle. A saved writer beside an error stays the writer.
  assert.match(failed({ obs: { values: { null: 1 }, rowErrors: [] } }).na, /no writer in the key/);
  assert.deepEqual(failed({ obs: { values: { A: 1 }, rowErrors: [{ success: false }] } }).expected, { component: 'Flow:A' });
});

test('the org oracle: an event that failed as a whole stored nothing, so a value left from setup is no writer', () => {
  const id = '96-handler-sets-own-row-and-inserts-another';
  const k = require('../automation-scan/cases/answer-key.json').cases[id];
  const B = 'ScanCase96BeforeInsert';
  const ran96 = (verdict, event) => ({ result: { verdict, why: '' }, setup: { obs: { ids: { v0: ['a'] } } }, event: { ...event, obs: event.obs && { values: { [B]: 1 }, [k.object]: [{ Id: 'a', Last__c: B }], ...event.obs } } });
  const expected = (kk, verdict, event) => observedKey(kk, ran96(verdict, event)).expected;
  const error = { obs: { error: 'System.DmlException: x' } };
  for (const event of [error, { exception: 'System.LimitException: x' }]) assert.equal(expected(k, 'key wrong', event), 'none');
  assert.equal(score(observedKey(k, ran96('key wrong', error)), res(lw(`ApexTrigger:${B}`))).wrong, 'y');
  // Settled too, whatever the shape of the key.
  for (const kk of [key({ ...OUT, candidates: [`ApexTrigger:${B}`] }), key({ ...OUT, blindSpot: 'ApexClass:G' })]) assert.equal(expected(kk, 'settled', error), 'none');
  // One failed row leaves the other rows saved. A confirmed failure keeps its key.
  assert.deepEqual(expected(k, 'key wrong', { obs: { rowErrors: [{ success: false }] } }), { component: `ApexTrigger:${B}` });
  const fails = key({ component: 'Flow:A', fails: 'x' });
  assert.equal(observedKey(fails, ran96('key confirmed', error)), fails);
});

test('the org oracle: a wrong key is scored on any component the key names, and a tie on the saved ones only', () => {
  // The saved row is for the keys with an exact trace, which read the checked record.
  const one = (k, v) => observedKey(k, { ...obs('key wrong'), tag: 'obsx', setup: { obs: { ids: { v0: ['a'] } } }, event: { obs: { values: { [v]: 1 }, [k.object]: [{ Id: 'a', Name: 'obsx-0', [k.field]: v }] } } }).expected;
  const X = { component: 'ApexTrigger:X' };
  const base = { component: 'Flow:A', stage: STAGE14 };
  for (const k of [key(base, { writers: [X] }), key({ ambiguous: ['Flow:A', 'ApexTrigger:X'] }), key({ ...base, overwrites: 'ApexTrigger:X' }), key({ ...base, notWriter: 'ApexTrigger:X' })]) assert.deepEqual(one(k, 'X'), X);
  // Each writer that each key lists finds its own component.
  let n = 0;
  for (const k of Object.values(require('../automation-scan/cases/answer-key.json').cases)) for (const w of k.writers ?? []) {
    n++;
    assert.equal(one(k, w.component.replace(/^\w+:/, ''))?.component, w.component);
  }
  assert.ok(n > 100, String(n));
  // Two values saved: a third component the key names is still a wrong cause.
  const two = observedKey(key({ ...base, notWriter: 'ApexTrigger:X' }, { writers: [{ component: 'Flow:B' }] }), obs('key wrong', { X: 1, B: 1 }));
  assert.deepEqual(two.expected.candidates, ['Flow:B', 'ApexTrigger:X']);
  assert.equal(score(two, res(lw('Flow:A'))).wrong, 'y');
});

test('the org oracle: a keyed cycle that saved on the org leaves the cycle unscored', () => {
  const c04 = key({ component: 'ApexTrigger:A', cycle: ['ApexTrigger:A', 'Flow:B', 'ApexTrigger:A'], stage: { step: 8 } });
  const o = observedKey(c04, obs('key wrong', { B: 1 }, 'key: fails on trigger depth; org: saved ["B"]'));
  // The save ended; nothing shows the loop never ran, so the cycle cells are n/a, not scored either way.
  assert.match(o.cycleNa, /no trace/);
  assert.deepEqual(o.expected, { component: 'Flow:B' });
  const cycle = res(null, { cycles: [{ entry: 'ApexTrigger:A', path: [], closingEdge: { from: 'Flow:B' } }] });
  assert.equal(score(o, cycle).entry, '-');
});

test('the org oracle: a loop observed is scored on the writer that held the field, with its recursion cells', () => {
  const rec = { path: ['ApexTrigger:T', 'ApexClass:J', 'ApexTrigger:T'], closingEdge: { from: 'ApexClass:J', to: 'ApexTrigger:T' } };
  const k = key({ outcome: 'unverified until org', candidates: ['ApexClass:J'] }, { recursion: rec });
  const o = observedKey(k, obs('loop observed', { J: 1 }));
  assert.deepEqual([o.expected, o.recursion, o.cycleNa], [{ component: 'ApexClass:J' }, rec, undefined]);
  const cycles = [{ entry: 'ApexTrigger:T', path: [], closingEdge: { from: 'ApexClass:J' } }];
  const cells = (r) => { const x = score(o, r); return [x.component, x.wrong, x.entry, x.closing]; };
  assert.deepEqual(cells(res(lw('ApexClass:J'), { cycles })), ['y', 'n', 'y', 'y']);
  assert.deepEqual(cells(res(lw('ApexTrigger:T'))), ['n', 'y', 'n', 'n']);
  // A tie in the key gives way to the writer that held; a keyed blind spot on that writer stays the right answer.
  assert.deepEqual(observedKey(key({ ambiguous: ['ApexClass:J', 'ApexClass:K'] }, { recursion: rec }), obs('loop observed', { J: 1 })).expected, { component: 'ApexClass:J' });
  const blind = key({ blindSpot: 'ApexClass:J' }, { recursion: rec });
  assert.equal(observedKey(blind, obs('loop observed', { J: 1 })), blind);
  assert.deepEqual(observedKey(key({ blindSpot: 'ApexClass:J' }, { recursion: rec }), obs('loop observed', { T: 1 })).expected, { component: 'ApexTrigger:T' });
  assert.match(observedKey(k, obs('loop observed', { Other: 1 })).na, /^loop observed \["Other"\]: no single writer/);
});

test('the org oracle: a key with an exact trace reads the writer from the checked record only', () => {
  const k = { object: 'O__c', event: 'insert', field: 'Last__c', expected: { component: 'ApexClass:H', candidates: ['ApexTrigger:T'], traceExact: '|H' } };
  const rows = [{ Id: 'a', Name: 'obsx-0', Last__c: 'T' }, { Id: 'b', Name: 'copy', Last__c: 'H' }];
  const o = { tag: 'obsx', result: { verdict: 'key wrong', why: '' }, event: { obs: { values: { T: 1, H: 1 }, O__c: rows } } };
  assert.deepEqual(observedKey(k, o).expected, { component: 'ApexTrigger:T' });
});

// A saved run of the two-object cycle: the key field holds a number, and each row may carry a trace.
const ID04 = '04-cycle-two-objects';
const ran04 = (a, b, setup) => ({ ...obs('key wrong', { 2: 1 }, 'key: fails on trigger depth; org: saved ["2"]'), ...(setup && { setup: { obs: { ScanCase04A__c: [{ Id: 'a04', Trace__c: setup }] } } }),
  event: { obs: { values: { 2: 1 }, ScanCase04A__c: [{ Id: 'a04', Trace__c: a }], ScanCase04B__c: [{ Id: 'a05', Trace__c: b }], rowErrors: [] } } });
const T = '|ScanCase04ATrigger';
const F = '|ScanCase04B_After_Flow';

test('a wrong key with no writer in the value scores its cycle cells from the trace, and no writer cell', () => {
  const na = 'n/a: key wrong ["2"]: no writer in the key named in the value';
  const cells = (o) => run({ [ID04]: o }).rows.filter((x) => x.case === ID04).map((x) => (x.org.na ? [x.org.na] : [x.org.component, x.org.stage, x.org.wrong, x.org.entry, x.org.closing]));
  const both = (c) => [c, c];
  // The loop ran: the cycle the scan names is right. The longest trace counts, on whichever row it is.
  const loop = [na, 'n/a', 'n/a', 'y', 'y'];
  assert.deepEqual(cells(ran04(T + F, T + F + T)), both(loop));
  assert.deepEqual(cells(ran04(T + F + T + F, T)), both(loop));
  // One pass each: no loop, so the cycle the scan names is not what the org did.
  const none = [na, 'n/a', 'n/a', 'n (cycle named)', 'n (cycle named)'];
  assert.deepEqual(cells(ran04(T + F, T)), both(none));
  // A writer outside the cycle that repeats is no proof of this loop.
  assert.deepEqual(cells(ran04(T + '|Other|Other')), both(none));
  // No trace: no oracle at all.
  assert.deepEqual(cells(ran04()), both([na.slice(5)]));
});

test('a wrong key that names its saved writer also scores its cycle cells from the trace, and n/a only without one', () => {
  const id = '79-three-object-cycle';
  const k = require('../automation-scan/cases/answer-key.json').cases[id];
  const name = (c) => c.replace(/^\w+:/, '');
  const [first, second] = k.recursion.path.map(name);
  const cells = (trace, why = 'key: fails on trigger depth; org: saved ["x"]') => {
    const o = { ...obs('key wrong', {}, why), event: { obs: { values: { [first]: 1 }, [k.object]: [{ Id: 'a', Trace__c: trace }] } } };
    const { org } = run({ [id]: o }).rows.find((x) => x.case === id);
    return [observedKey(k, o).expected.component, org.entry, org.closing];
  };
  const w = k.recursion.path[0];
  assert.deepEqual(cells(`|${first}|${second}|${first}`), [w, 'y', 'y']);
  assert.deepEqual(cells(`|${first}|${second}`), [w, 'n (cycle named)', 'n (cycle named)']);
  for (const why of [undefined, 'key trace: x; org: y']) assert.deepEqual(cells(undefined, why), [w, 'n/a: no trace shows whether the loop ran', 'n/a']);
  // Case 04 keys its cycle under expected, which the saved writer replaces.
  assert.deepEqual(run({ [ID04]: { ...ran04(T + F + T), event: { obs: { values: { ScanCase04B_After_Flow: 1 }, ScanCase04A__c: [{ Id: 'a04', Trace__c: T + F + T }] } } } }).rows.filter((x) => x.case === ID04).map((x) => [x.org.entry, x.org.closing]), [['y', 'y'], ['y', 'y']]);
});

test('a trace with no repeat is no proof against a cycle that the key says is stopped, or whose path has no repeat', () => {
  const all = require('../automation-scan/cases/answer-key.json').cases;
  const of = (k, stamps) => observedKey(k, { ...obs('key wrong', { [stamps[0]]: 1 }), event: { obs: { values: { [stamps[0]]: 1 }, X__c: [{ Id: 'a', Trace__c: '|' + stamps.join('|') }] } } });
  const path = ['Flow:A', 'Flow:B', 'Flow:A'];
  const edge = { from: 'Flow:B', to: 'Flow:A' };
  const k = (expected = {}, recursion = {}, extra = {}) => key({ component: 'Flow:A', ...expected }, { recursion: { path, closingEdge: edge, ...recursion }, ...extra });
  assert.match(of(k(), ['A', 'B']).recursion, /^none/, 'control: an open cycle');
  const stopped = [k({}, { closingEdge: { ...edge, stoppedBy: 'entry criteria' } }), k({ guard: 'ApexClass:G' }), k({}, {}, { writers: [{ component: 'Flow:A', guard: 'ApexClass:G' }] }), k({}, { path: ['Flow:A', 'Flow:B'] })];
  for (const kk of stopped) {
    assert.deepEqual([of(kk, ['A', 'B']).recursion, of(kk, ['A', 'B']).cycleNa], [undefined, 'no trace shows whether the loop ran']);
    assert.deepEqual(of(kk, ['A', 'B', 'A']).recursion, kk.recursion, 'a repeat is still proof');
  }
  for (const id of ['58-after-trigger-self-update-static-guard', '65-cycle-stopped-by-entry-criteria', '86-nested-after-update-before-after-insert']) {
    const stamps = [...new Set(all[id].recursion.path)].map((c) => c.replace(/^\w+:/, ''));
    assert.ok(of(all[id], stamps).cycleNa, id);
  }
});

test('a wrong key that says there is no cycle keeps its own cycle cells', () => {
  const id = '74-before-save-flow-reads-before-trigger-field';
  const k = require('../automation-scan/cases/answer-key.json').cases[id];
  const w = k.recursion.path[0];
  const stamp = w.replace(/^\w+:/, '');
  const of = (saved, trace) => observedKey(k, { ...obs('key wrong', {}, 'org: saved'), event: { obs: { values: { [saved]: 1 }, [k.object]: [{ Id: 'a', Trace__c: trace }] } } });
  const o = of(stamp, `|${stamp}`);
  assert.deepEqual([o.expected, o.cycleNa], [{ component: w }, undefined]);
  const cell = (cycles) => score(o, res(null, { cycles })).entry;
  assert.deepEqual([cell([]), cell([{ entry: w, path: [], closingEdge: { from: w } }])], ['y (none)', 'n (cycle named)']);
  // A saved value that names no known writer takes the writer cells only; a component that ran twice takes the cycle cells.
  const nobody = of('Nobody', `|${stamp}`);
  assert.match(nobody.writerNa, /no writer in the key/);
  assert.equal(score(nobody, res(null)).entry, 'y (none)');
  const twice = of(stamp, `|${stamp}|${stamp}`);
  assert.deepEqual([twice.expected, twice.cycleNa], [{ component: w }, 'the trace repeats a component, which does not prove a loop']);
  assert.match(of('Nobody', `|${stamp}|${stamp}`).na, /no writer in the key/);
});

test('the trace of a wrong key counts only what the event stamped, and only for a keyed cycle', () => {
  const k = require('../automation-scan/cases/answer-key.json').cases[ID04];
  const cycle = (o, kk = k) => { const r = observedKey(kk, o); return r.na ? 'na' : /^none/.test(r.recursion) ? r.recursion : 'keyed'; };
  assert.equal(cycle(ran04(T + F + T)), 'keyed');
  // Setup stamped the first pass: one pass is left, or none when the event was rolled back.
  assert.match(cycle(ran04(T + F + T, undefined, T + F)), /^none/);
  assert.equal(cycle(ran04(T + F + T, undefined, T + F + T)), 'na');
  // A trace the event started afresh is read whole.
  assert.equal(cycle(ran04(T + F + T, undefined, F)), 'keyed');
  // The poll's last read counts, not the read at the end of the event.
  const late = ran04(T + F);
  assert.match(cycle(late), /^none/);
  assert.equal(cycle({ ...late, final: ran04(T + F + T).event.obs }), 'keyed');
  // A key with no cycle keeps its answer, unless the trace repeats a component of its path.
  const none = { path: k.expected.cycle, closingEdge: 'none: no cycle' };
  for (const recursion of ['none: guarded', none]) assert.deepEqual(observedKey({ ...k, recursion }, ran04(T + F)).recursion, recursion);
  assert.equal(cycle(ran04(T + F + T), { ...k, recursion: none }), 'na');
  assert.equal(cycle(ran04(T + F + T), { ...k, expected: { component: k.expected.component } }), 'na');
});

test('--observed adds org columns and org totals, leaving out rows with no oracle', () => {
  const rows = [
    { case: 'c1', cohort: '01-12', arm: 'B1', ms: 1, shape: 'component', component: 'y', stage: 'y', wrong: 'n', entry: '-', closing: '-', org: { component: 'n', stage: 'n', wrong: 'y', entry: '-', closing: '-' } },
    { case: 'c2', cohort: '01-12', arm: 'B1', ms: 1, shape: 'component', component: 'y', stage: 'y', wrong: 'n', entry: '-', closing: '-', org: { na: 'not observable: x' } },
  ];
  const t = table(rows);
  assert.match(t, /org: component/);
  assert.match(t, /\| B1 \| 01-12 \| 2 \| 2 of 2 \| 2 of 2 \| 0 \| 0 \|/);
  assert.match(t, /Against the org[^\n]*\n\n[^\n]*\n[^\n]*\n\| B1 \| 01-12 \| 1 \| 0 of 1 \| 0 of 1 \| 1 \| 0 \|/);
  assert.doesNotMatch(table(rows.map(({ org, ...x }) => x)), /org:/);
});

test('an excluded row is printed and marked, left out of every total, and listed once with its reason', () => {
  const row = (id, arm, extra = {}) => ({ case: id, cohort: 'after-scan', arm, ms: 1, shape: 'component', component: 'y', stage: 'y', wrong: 'n', entry: '-', closing: '-', ...extra });
  const out = { excluded: 'asks what was read', component: 'n', stage: 'n', wrong: 'y', error: 'x' };
  const org = (wrong) => ({ org: { component: 'y', stage: 'y', wrong, entry: '-', closing: '-' } });
  const rows = ['B1', 'B2'].flatMap((arm) => [row('13-in', arm, org('n')), row('78-out', arm, { ...out, ...org('y') })]);
  const lines = table(rows).split('\n');
  assert.equal(lines.filter((l) => l.startsWith('| 78-out (excluded) | after-scan |')).length, 2);
  assert.equal(lines.filter((l) => l.startsWith('| 13-in | after-scan |')).length, 2);
  // The same total line per arm, against the key and against the org.
  for (const arm of ['B1', 'B2']) assert.equal(lines.filter((l) => l === `| ${arm} | after-scan | 1 | 1 of 1 | 1 of 1 | 0 | 0 |`).length, 2);
  assert.deepEqual(lines.slice(-2), ['', 'excluded: 1 (78: asks what was read)']);
  assert.doesNotMatch(table(rows.filter((x) => !x.excluded)), /excluded/);
});

test('only case 78 is excluded from the score, with the reason its key gives', () => {
  const { key: all, rows } = run();
  const id = '78-before-save-flow-rerun-in-after-save-resave';
  assert.deepEqual(rows.filter((x) => x.excluded).map((x) => [x.case, x.arm, x.excluded]), ['B1', 'B2'].map((arm) => [id, arm, all[id].outOfScope]));
});

test('the command reads --observed: with an empty org run every org cell says why it has no oracle', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scan-obs-')), 'obs.json');
  fs.writeFileSync(f, '{}');
  const out = require('node:child_process').spawnSync(process.execPath, [path.join(__dirname, '../automation-scan/score.js'), '--observed', f], { encoding: 'utf8' }).stdout;
  assert.match(out, /\| 01-flow-overwrites-trigger \| 01-12 \| component \| B1 \|[^\n]*\| n\/a: not observable: no org run \|/);
});

test('a run with org results marks a saved cycle n/a in the org columns', () => {
  const { rows } = run({ '04-cycle-two-objects': obs('key wrong', { ScanCase04B_After_Flow: 1 }, 'key: fails on trigger depth; org: saved ["ScanCase04B_After_Flow"]') });
  const r = rows.find((x) => x.case === '04-cycle-two-objects' && x.arm === 'B1');
  assert.deepEqual([r.org.entry.slice(0, 4), r.org.closing], ['n/a:', 'n/a']);
  assert.match(rows.find((x) => x.case === '01-flow-overwrites-trigger').org.na, /no org run/);
});

test('a run that throws still removes its temp folder', (t) => {
  const fs = require('node:fs');
  const made = t.mock.method(fs, 'mkdtempSync');
  const bad = new Proxy({}, { get() { throw new Error('bad org run'); } });
  assert.throws(() => run(bad), /bad org run/);
  assert.equal(fs.existsSync(made.mock.calls[0].result), false);
});
