'use strict';

// Apart from act.test.js, which takes minutes: a test that reads all of src/ runs for each change there.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// A second copy of the climb, fixed or not alone, would leave the others wrong.
test('the composed-parent climb is written in one file, no org', () => {
  const src = path.join(__dirname, '../src');
  assert.deepEqual(fs.readdirSync(src).filter((f) => f.endsWith('.js') && fs.readFileSync(path.join(src, f), 'utf8').includes('createTreeWalker')), ['composed.js']);
});
