'use strict';

// Which manifest rows a replay covered, on a report that the replay's own junit() wrote.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { junit } = require('../src/replay');
const { report } = require('./fixture-components/replayed-rows');

const SCRIPT = path.join(__dirname, 'fixture-components', 'replayed-rows.js');
const row = (id, note, tested = 'driven') => `| ${id} | ${tested} | g | shape ${id} | x | ${note} |\n`;
const MANIFEST = `| id | tested | group | row | doc URL | note |\n|---|---|---|---|---|---|\n${[
  row('A6-001', 'handled by route: a@page'), row('A6-002', 'a file; handled by route: b@page; more'), row('A6-003', 'handled by route: c@page~x'),
  row('A6-004', 'handled by route: d@page'), row('A6-005', 'handled by route: e@page'), row('A6-006', 'handled by route: f@page'), row('A6-007', ''), row('A6-008', 'seen', 'seen'),
].join('')}`;

test('each driven row counts as passed, failed, not run or not driven again', () => {
  const xml = junit([
    { id: 'a@page', status: 'pass', ms: 1 },
    { id: 'b@page', status: 'fail', step: 2, error: 'no toast', ms: 1 },
    { id: 'c@page~x', status: 'skip', reason: 'sideEffects: mail', ms: 0 },
    { id: 'd@page', status: 'error', error: 'no org', ms: 1 },
    { id: 'e@page', status: 'pass', ms: 1, retried: { step: 1, error: 'slow' } },
  ]);
  assert.deepEqual(report(MANIFEST, xml), [
    'Rows covered, and the route passed: 2', '  A6-001 shape A6-001 (a@page)', '  A6-005 shape A6-005 (e@page)',
    'Rows whose route FAILED: 2', '  A6-002 shape A6-002 (b@page)', '  A6-004 shape A6-004 (d@page)',
    'Rows whose route did not run here: 2', '  A6-003 shape A6-003 (c@page~x)', '  A6-006 shape A6-006 (f@page)',
    'Not driven again: 1 of 7 driven rows have no saved route, so this run says nothing about them',
  ]);
});

test('no report from the replay fails the step', () => {
  const r = spawnSync(process.execPath, [SCRIPT, path.join(__dirname, 'no-such-replay.xml')], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no row was driven again/);
});
