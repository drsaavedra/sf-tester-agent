'use strict';

// Keeps automation-scan light enough to move to a repo of its own: node built-ins only, under about 1,500 lines.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'automation-scan');
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.js')).map((f) => path.join(DIR, f));

test('automation-scan requires only node built-ins and its own files', () => {
  const bad = files.flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)]
    .map((m) => m[1]).filter((r) => !r.startsWith('node:') && !r.startsWith('./')).map((r) => `${path.basename(f)}: ${r}`));
  assert.ok(files.length >= 5, `checked ${files.length} files`);
  assert.deepStrictEqual(bad, []);
});

test('automation-scan code stays under 1,500 lines', () => {
  const lines = files.reduce((n, f) => n + fs.readFileSync(f, 'utf8').split('\n').length - 1, 0);
  assert.ok(lines < 1500, `${lines} lines in ${files.length} files`);
});
