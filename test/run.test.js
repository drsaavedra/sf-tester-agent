'use strict';

// The local test command: one test by name.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { patternsFor } = require('./run');

const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sf-run-test-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(path.join(root, 'made.js'), `const test = require('node:test');
test('alone', () => {});
test('parent (a+b)', async (t) => {
  await t.test('it\\'s a child', () => {});
  await t.test('red child', () => { throw new Error('broke'); });
  for (const n of [1, 2]) await t.test(\`made \${n}\`, () => {});
});
test('needs an org', { skip: 'set SF_TESTER_ORG' }, () => {});
test('a > b', () => {});
`);
fs.writeFileSync(path.join(root, 'broken.js'), "require('node:test')('alone', () => {}); throw new Error('no load');");
// The command as a person runs it: Node starts no test run inside another, so without this run's own context.
const { NODE_TEST_CONTEXT, ...env } = process.env;
const cli = (...args) => spawnSync(process.execPath, [path.join(__dirname, 'run.js'), ...args], { encoding: 'utf8', env });
// What --name said at its end, and its exit code.
const named = (name, file = 'made.js') => { const r = cli('--name', name, path.join(root, file)); return { code: r.status, said: r.stdout.trim().split('\n').at(-1).replace(`${root}${path.sep}`, '') }; };

test('--name runs a test, a subtest by its own name, and one whose name is made in code under its parent', { timeout: 60_000 }, () => {
  assert.deepEqual(named('alone'), { code: 0, said: 'ran "alone" once: passed' });
  assert.deepEqual(named('it\'s a child'), { code: 0, said: 'ran "it\'s a child" once: passed. Beside it failed: "red child", "parent (a+b)"' });
  assert.deepEqual(named('parent (a+b) > made 2'), { code: 0, said: 'ran "parent (a+b) > made 2" once: passed. Beside it failed: "red child", "parent (a+b)"' });
});

test('--name fails when no test of that name ran: none has it, the parent alone ran, or it was skipped', { timeout: 60_000 }, () => {
  for (const name of ['no such test', 'made 2', 'child', 'parent (a+b) > no such child']) {
    const { code, said } = named(name);
    assert.equal(code, 1, name);
    assert.match(said, /^NOT RUN: no test named /, name);
  }
  assert.deepEqual(named('needs an org'), { code: 1, said: 'NOT RUN: "needs an org" was skipped: set SF_TESTER_ORG' });
});

test('--name runs a test whose own name holds " > "', { timeout: 60_000 }, () => {
  assert.deepEqual(named('a > b'), { code: 0, said: 'ran "a > b" once: passed' });
});

test('--name says that the file broke, not that the test is missing', { timeout: 60_000 }, () => {
  assert.deepEqual(named('alone', 'broken.js'), { code: 1, said: 'NOT RUN: broken.js broke outside its tests, as it says above' });
});

test('--name reports a test that fails', { timeout: 60_000 }, () => {
  assert.deepEqual(named('red child'), { code: 1, said: 'ran "red child" once: failed' });
});

test('a name is matched as text, not as a pattern', () => {
  assert.deepEqual(patternsFor('a.b', ''), [/^a\.b$/]);
});

test('bad usage exits 2 and prints the usage', () => {
  for (const args of [['--name', 'x'], ['--name', 'x', 'test/gone.test.js'], ['--name', '', 'test/run.test.js'], ['stray'], []]) {
    const r = cli(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /usage: node test\/run\.js/, args.join(' '));
  }
});
