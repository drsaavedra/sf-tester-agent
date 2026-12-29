'use strict';

// sf_verify_checks: what reaches verify from a tool argument, and the verdict it reads back. No org.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../src/access');

const FILE = '/repo/verify-checks.json';
// passed is what verify's counts report; a run that never reaches its counts line reports none.
const stub = (exit = 0, { lines = [], problems = [], passed } = {}) => {
  const calls = [];
  const main = async (a, o) => { calls.push({ a, o }); lines.forEach(o.log); problems.forEach(o.warn); if (passed != null) o.counts({ ran: passed, passed }); return exit; };
  return { calls, main };
};
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-access-'));
fs.writeFileSync(path.join(project, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app"}]}');
test.after(() => fs.rmSync(project, { recursive: true, force: true }));
const CHECKS = [{ id: 'a', kind: 'record' }];

test('checksFile must be an absolute path, which the guard can judge', { timeout: 30_000 }, async () => {
  const { calls, main } = stub();
  for (const checksFile of ['verify-checks.json', './x.json', '../bench/defects.json']) await assert.rejects(run({ org: 'o', checksFile }, { main }), { code: 'BAD_ARGS' }, checksFile);
  assert.equal(calls.length, 0);
  await run({ org: 'o', checksFile: FILE }, { main });
  assert.equal(calls.length, 1, 'control: an absolute path reaches verify');
});

test('one of checksFile and checks, and checks need the folder that holds sfdx-project.json', { timeout: 30_000 }, async () => {
  const { calls, main } = stub();
  await assert.rejects(run({ org: 'o' }, { main }), { code: 'BAD_ARGS' }, 'neither');
  await assert.rejects(run({ org: 'o', checksFile: FILE, checks: CHECKS, project }, { main }), { code: 'BAD_ARGS' }, 'both');
  await assert.rejects(run({ org: 'o', checks: CHECKS }, { main }), { code: 'BAD_ARGS' }, 'no project');
  await assert.rejects(run({ org: 'o', checksFile: FILE, project }, { main }), { code: 'BAD_ARGS' }, 'a project beside a check file');
  await assert.rejects(run({ org: 'o', checks: CHECKS, project: path.relative(process.cwd(), project) }, { main }), { code: 'BAD_ARGS' }, 'a relative project');
  // A folder below a project would make verify find the one above it.
  fs.mkdirSync(path.join(project, 'sub'), { recursive: true });
  await assert.rejects(run({ org: 'o', checks: CHECKS, project: path.join(project, 'sub') }, { main }), { code: 'BAD_ARGS' }, 'no sfdx-project.json in the folder');
  assert.equal(calls.length, 0);
});

test('inline checks reach verify parsed, with their project, and no file is written in the project', { timeout: 30_000 }, async () => {
  const { calls, main } = stub(0, { passed: 1 });
  const before = fs.readdirSync(project);
  assert.equal((await run({ org: 'o', checks: CHECKS, project }, { main })).verdict, 'green');
  assert.deepEqual(calls[0].a, { org: 'o', checks: CHECKS, project, since: undefined, only: undefined });
  assert.deepEqual(fs.readdirSync(project), before);
});

test('since is a ref, never a git option', { timeout: 30_000 }, async () => {
  const { calls, main } = stub();
  for (const since of ['--output=/tmp/x', '-p']) await assert.rejects(run({ org: 'o', checksFile: FILE, since }, { main }), { code: 'BAD_ARGS' }, since);
  assert.equal(calls.length, 0);
  await run({ org: 'o', checksFile: FILE, since: 'origin/main' }, { main });
  assert.equal(calls[0].a.since, 'origin/main', 'control: a ref reaches verify');
});

test('only org, the check file, since and only reach verify: no --cascade deploy, no --junit file', { timeout: 30_000 }, async () => {
  const { calls, main } = stub();
  await run({ org: 'o', checksFile: FILE, since: 'HEAD~1', only: ['a'], cascade: true, junit: '/tmp/x.xml', plan: true, matrix: true }, { main });
  assert.deepEqual(calls[0].a, { org: 'o', checks: FILE, since: 'HEAD~1', only: '^(?:a)$' });
  assert.equal(typeof calls[0].o.git, 'function', 'a git runner, as the CLI passes');
});

test('items reach verify as keys, never with since', { timeout: 30_000 }, async () => {
  const { calls, main } = stub();
  await run({ org: 'o', checksFile: FILE, items: ['lwc/probeCard'] }, { main });
  assert.deepEqual(calls[0].a.items, ['lwc/probeCard']);
  await assert.rejects(run({ org: 'o', checksFile: FILE, items: ['lwc/x'], since: 'main' }, { main }), { code: 'BAD_ARGS' });
  assert.equal(calls.length, 1);
});

test('only is check ids, matched whole and literally, never a pattern', { timeout: 30_000 }, async () => {
  const { calls, main } = stub();
  await run({ org: 'o', checksFile: FILE, only: ['probe-ping', '(a+)+$', 'x.y'] }, { main });
  const re = new RegExp(calls[0].a.only);
  assert.deepEqual(['probe-ping', '(a+)+$', 'x.y', 'probe-ping-2', 'aaaa', 'xzy'].map((id) => re.test(id)), [true, true, true, false, false, false]);
});

test('a problem about only names the ids sent, not the pattern made from them', { timeout: 30_000 }, async () => {
  // verify's own wording: it refuses an only that names no check before it reads the org.
  const fixture = path.join(__dirname, 'fixture', 'verify-checks.json');
  for (const id of ['probe-png', "a$'b$&"]) {
    assert.deepEqual((await run({ org: 'no-such-alias', checksFile: fixture, only: [id] })).problems, [`only ${JSON.stringify([id])} matches no check`], id);
  }
});

test('the exit code is the verdict, and verify\'s lines come back', { timeout: 30_000 }, async () => {
  assert.deepEqual(await run({ org: 'o', checksFile: FILE }, { main: stub(1, { lines: ['FAIL a/b x'] }).main }), { verdict: 'red', exit: 1, lines: ['FAIL a/b x'] });
  assert.equal((await run({ org: 'o', checksFile: FILE }, { main: stub(0, { lines: ['PASS a/b'], passed: 1 }).main })).verdict, 'green');
  assert.equal((await run({ org: 'o', checksFile: FILE, since: 'x' }, { main: stub(0, { lines: ['since x, 2 files changed', 'no checkable change since x'] }).main })).verdict, 'nothing checked', 'exit 0 with no check run');
  const usage = `p is a production org\n${require('../src/verify').USAGE}`;
  assert.deepEqual(await run({ org: 'o', checksFile: FILE }, { main: stub(2, { problems: [usage] }).main }), { verdict: 'not run', exit: 2, lines: [], problems: ['p is a production org'] });
});

test('the rows verify counted go to the caller that asks, never into the answer', { timeout: 30_000 }, async () => {
  const main = async (a, o) => { o.counts({ ran: 1, passed: 1, rows: [{ status: 'pass' }] }); return 0; };
  let rows;
  assert.deepEqual(await run({ org: 'o', checksFile: FILE }, { main, rows: (r) => { rows = r; } }), { verdict: 'green', exit: 0, lines: [] });
  assert.deepEqual(rows, [{ status: 'pass' }]);
});

test('nothing checked comes from verify\'s count of passes, never from a PASS in its lines', { timeout: 30_000 }, async () => {
  assert.equal((await run({ org: 'o', checksFile: FILE }, { main: stub(0, { lines: ['changed 0, covered 0, uncovered 0, ran 0, passed 0, failed 0'], passed: 0 }).main })).verdict, 'nothing checked', 'checked 0');
  assert.equal((await run({ org: 'o', checksFile: FILE }, { main: stub(0, { lines: ['PASS a/b'], passed: 0 }).main })).verdict, 'nothing checked', 'a PASS line, checked 0');
  assert.equal((await run({ org: 'o', checksFile: FILE }, { main: stub(0, { lines: ['NEEDS BROWSER a/b'], passed: 1 }).main })).verdict, 'green', 'control: a pass counted');
});
