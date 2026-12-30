'use strict';

// The component manifest names a tool for each component an org can hold, and docs/coverage is made from it. No org.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const MANIFEST = path.join(__dirname, 'fixture-components', 'manifest.md');
const GLOSSARY = path.join(__dirname, 'fixture-components', 'glossary.py');
const COVERAGE = path.join(__dirname, '..', 'docs', 'coverage');
const SERVER = path.join(__dirname, '..', 'src', 'server.js');
const HELD = new Set(['deployed', 'in fixture', 'new', 'built']);
// Pairs that no run has worked yet, so no tool and no reason is on record. Take a row out when it gets one; add none.
const NO_TOOL_YET = ['P-001', 'P-002', 'P-003', 'P-004', 'P-012', 'P-016', 'P-020', 'P-022', 'P-023', 'P-030', 'P-033', 'P-034'];

const python = (...args) => {
  const r = spawnSync('python3', args, { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || String(r.error));
};

function rows(text) {
  const [head, , ...body] = text.split('\n').filter((l) => l.startsWith('|')).map((l) => l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  return body.map((cells) => Object.fromEntries(head.map((h, i) => [h, cells[i]])));
}

const registered = new Set([...fs.readFileSync(SERVER, 'utf8').matchAll(/^tool\('(sf_\w+)'/gm)].map((m) => m[1]));
// A driven row needs its tools; another row may say none, with "no tool: <why>" in its note.
const answered = (r) => r.tool.split(', ').every((t) => registered.has(t)) || (r.tested !== 'driven' && r.tool === 'none' && /no tool: \S/.test(r.note));

test('each component an org can hold names its tool, or says why it has none', () => {
  const held = rows(fs.readFileSync(MANIFEST, 'utf8')).filter((r) => HELD.has(r.status));
  assert.ok(held.length > 600, `read only ${held.length} rows that an org can hold`);
  const open = held.filter((r) => !answered(r)).map((r) => r.id);
  assert.deepEqual(open.filter((id) => !NO_TOOL_YET.includes(id)), [], 'these rows name no tool of src/server.js and have no "no tool: <why>" in the note');
  assert.deepEqual(NO_TOOL_YET.filter((id) => !open.includes(id)), [], 'these rows are answered now: take them out of NO_TOOL_YET');
  assert.ok(NO_TOOL_YET.length <= 12, 'NO_TOOL_YET may only get shorter: give the new row a tool or a reason');
});

test('docs/coverage is what glossary.py makes from the manifest', (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'glossary-'));
  t.after(() => fs.rmSync(out, { recursive: true }));
  python(GLOSSARY, MANIFEST, out);
  const made = fs.readdirSync(out);
  assert.equal(made.length, 4);
  for (const f of made) assert.ok(fs.readFileSync(path.join(out, f), 'utf8') === fs.readFileSync(path.join(COVERAGE, f), 'utf8'), `docs/coverage/${f} is old: run glossary.py again`);
});

test('glossary.py passes its own checks', () => python(path.join(__dirname, 'fixture-components', 'test_glossary.py')));
