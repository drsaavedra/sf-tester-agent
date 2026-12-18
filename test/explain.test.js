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
  const found = (e) => { seen = e; return { causes: ['predicted: flow F set Status'], searched: 1 }; };
  assert.deepEqual(explain(evidence, [none, found]), ['predicted: flow F set Status']);
  assert.equal(seen, evidence, 'a family reads the evidence as given');
});

test('a family that throws is named, and the others still answer', () => {
  const broken = function scan() { throw new Error('no project'); };
  const found = () => ({ causes: ['predicted: rule R'], searched: 1 });
  assert.deepEqual(explain({ failed: [] }, [broken]), ['NO CAUSE: searched 0', 'NOT SEARCHED: scan: no project']);
  assert.deepEqual(explain({ failed: [] }, [broken, found]), ['NOT SEARCHED: scan: no project', 'predicted: rule R']);
});
