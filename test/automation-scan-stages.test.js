'use strict';

// automation-scan/stages.json: the 20 save order steps, each quoted, plus the ordering rules. No org.
const test = require('node:test');
const assert = require('node:assert/strict');

const data = require('../automation-scan/stages.json');
const SOURCE = /^\[[123]:\d+\]$/;

test('stages run 1 to 20 in order, each with an id, a label, a quote and a source', () => {
  assert.equal(data.stages.length, 20);
  data.stages.forEach((s, i) => {
    assert.equal(s.step, i + 1);
    assert.ok(s.id && s.label, `step ${s.step} has an id and a label`);
    assert.match(s.source, SOURCE);
    // The page numbers its steps, so a quote under the wrong step shows here without the cache.
    assert.ok(s.quote.startsWith(`${s.step}. `), `step ${s.step} quote: ${s.quote}`);
  });
  assert.equal(new Set(data.stages.map(s => s.id)).size, 20);
});

test('each ordering rule has an effect, quotes with sources, and names known stages', () => {
  const ids = new Set(data.stages.map(s => s.id));
  const effects = Object.fromEntries(data.rules.map(r => [r.id, r.effect]));
  assert.deepEqual(effects, {
    'multiple-apex-triggers': 'ambiguous',
    'flows-without-trigger-order': 'ambiguous',
    'flow-trigger-order-bands': 'ordered',
    'flows-equal-trigger-order': 'ordered',
    'trigger-order-within-stage': 'ordered',
    'process-builder-unordered': 'ambiguous',
    'workflow-field-update-rerun': 'rerun',
    'recursive-save-skip': 'skip',
    'static-once-per-transaction': 'once',
  });
  for (const r of data.rules) {
    assert.ok(r.quotes.length > 0, `${r.id} has a quote`);
    for (const q of r.quotes) {
      assert.ok(q.quote, `${r.id} quote text`);
      assert.match(q.source, SOURCE);
    }
    for (const s of r.stages) assert.ok(ids.has(s), `${r.id} names stage ${s}`);
  }
  assert.equal(data.rules.find(r => r.id === 'flows-without-trigger-order').basis, 'inference');
  assert.equal(data.rules.find(r => r.id === 'recursive-save-skip').stages.length, 9);
  // Equal orders stay ordered; a case- or collation-sensitive name order is the exception chain.js ties.
  assert.match(data.rules.find(r => r.id === 'flows-equal-trigger-order').ambiguousWhen, /case or collation/);
  // Statics hold for the transaction: the general statement and the re-fire one the case keys cite.
  assert.deepEqual(data.rules.find(r => r.id === 'static-once-per-transaction').quotes.map(q => q.source), ['[3:44]', '[1:99]', '[3:72]']);
  // A workflow rerun of the triggers spends the flag too.
  assert.deepEqual(data.rules.find(r => r.id === 'static-once-per-transaction').stages, ['before-triggers', 'after-triggers', 'workflow-rules']);
  assert.equal(Object.keys(data.sources).length, 3);
});
