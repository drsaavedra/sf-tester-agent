'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { score, run, totals } = require('../automation-scan/score');

const lw = (component, extra = {}) => ({ component, candidates: [component], stage: 'after-save-flows', at: [14], via: [], confidence: 'extracted', ...extra });
const res = (lastWriter, extra = {}) => ({ chain: [], lastWriter, ambiguous: [], cycles: [], blindSpots: [], ...extra });
const key = (expected, extra = {}) => ({ expected, ...extra });
const STAGE14 = { step: 14, label: 'after-save flows' };

test('a passing case that names any cause is a wrong cause', () => {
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

test('every case runs in both B arms, each cohort totals apart, and a refused argument is an error row', () => {
  const { key: all, rows } = run();
  const ids = Object.keys(all);
  assert.equal(rows.length, ids.length * 2);
  for (const arm of ['B1', 'B2']) assert.deepEqual(rows.filter((x) => x.arm === arm).map((x) => x.case), ids);
  assert.deepEqual(totals(rows).map((t) => `${t.arm} ${t.cohort} ${t.cases}`), ['B1 01-12 12', 'B2 01-12 12', `B1 after-scan ${ids.length - 12}`, `B2 after-scan ${ids.length - 12}`]);
  const undelete = rows.find((x) => x.case === '56-event-undelete');
  assert.match(undelete.error, /--event must be/);
});
