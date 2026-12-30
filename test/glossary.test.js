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

const python = (...args) => {
  const r = spawnSync('python3', args, { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || String(r.error));
};

function rows(text) {
  const [head, , ...body] = text.split('\n').filter((l) => l.startsWith('|')).map((l) => l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  return body.map((cells) => Object.fromEntries(head.map((h, i) => [h, cells[i]])));
}

const registered = new Set([...fs.readFileSync(SERVER, 'utf8').matchAll(/^tool\('(sf_\w+)'/gm)].map((m) => m[1]));
const named = (r) => r.tool.split(', ').every((t) => registered.has(t));
// A driven row needs its tools. Another row that an org can hold needs them too, or "no tool: <why>", and the why is a
// sentence. A row that no org holds needs a note.
function answered(r) {
  if (r.tested === 'driven') return named(r);
  if (!HELD.has(r.status)) return r.note !== '';
  return named(r) || (r.tool === 'none' && /no tool: \w\S*(\s+\S+){3,}/.test(r.note));
}
const row = (r) => ({ status: 'deployed', tested: 'no', tool: 'none', note: '', ...r });

test('each component an org can hold names its tool, or says why it has none', () => {
  const text = fs.readFileSync(MANIFEST, 'utf8');
  const all = rows(text);
  assert.ok(all.filter((r) => HELD.has(r.status)).length > 600, `read only ${all.length} rows`);
  const open = all.filter((r) => !answered(r)).map((r) => r.id);
  assert.deepEqual(open, [], 'these rows name no tool of src/server.js, or do not say why in the note');
  // Markdown draws a row with no pipe or a space at its start, but no parser here reads it.
  const lost = text.slice(text.indexOf('\n| id |') + 1).split('\n').filter((l) => l.trim() && !l.startsWith('|'));
  assert.deepEqual(lost, [], 'these lines of the table do not start with a pipe');
});

test('a row with no real answer is caught, whatever its status', () => {
  const caught = [{ note: 'no tool: .' }, { note: 'no tool: TODO' }, { note: 'no tool: ; page x' }, { note: 'only a note about it' }, { tool: 'unknown' }, { tool: 'sf_gone' },
    { status: 'limitation' }, { status: 'not UI' }, { status: 'limitation', tested: 'driven', note: 'needs a licence' }, { tested: 'driven', note: 'no tool: it is only plain text' }];
  for (const r of caught) assert.equal(answered(row(r)), false, JSON.stringify(r));
  for (const r of [{ note: 'no tool: it is only plain text' }, { tool: 'sf_click' }, { tested: 'driven', tool: 'sf_click, sf_wait' }, { status: 'limitation', note: 'needs a licence' }]) assert.equal(answered(row(r)), true, JSON.stringify(r));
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
