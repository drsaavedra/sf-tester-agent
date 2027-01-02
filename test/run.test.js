'use strict';

// The local test command: one test by name, and the map of what each test file ran.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { patternsFor, preload, reachOf } = require('./run');

const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sf run test-')); // a space, as a checkout can have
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
test('first', async (t) => { await t.test('same', () => {}); });
test('second', async (t) => { await t.test('same', () => { throw new Error('broke'); }); });
test('twice', () => {});
for (const n of [1, 2]) test(\`loop \${n}\`, async (t) => { await t.test('shared', () => { throw new Error('broke'); }); });
test('plain', async (t) => { await t.test('shared', () => {}); });
test('holds twice', async (t) => { await t.test('twice', () => { throw new Error('broke'); }); });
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

test('--name asks which one when subtests of two parents have the name, and takes the test over a subtest', { timeout: 60_000 }, () => {
  assert.deepEqual(named('same'), { code: 1, said: 'NOT RUN: 2 tests in made.js have the name "same". Give one as "first > same" or "second > same"' });
  assert.equal(named('second > same').code, 1);
  assert.deepEqual(named('first > same'), { code: 0, said: 'ran "first > same" once: passed' });
  assert.deepEqual(named('shared'), { code: 1, said: 'NOT RUN: 2 tests in made.js have the name "shared". Give one as "plain > shared", or under the name that the code makes for its parent' });
  assert.equal(named('loop 2 > shared').code, 1);
  assert.deepEqual(named('plain > shared'), { code: 0, said: 'ran "plain > shared" once: passed' });
  assert.deepEqual(named('twice'), { code: 0, said: 'ran "twice" once: passed' });
});

test('--name says that the file broke, not that the test is missing', { timeout: 60_000 }, () => {
  assert.deepEqual(named('alone', 'broken.js'), { code: 1, said: 'NOT RUN: broken.js broke outside its tests, as it says above' });
});

test('--name reports a test that fails', { timeout: 60_000 }, () => {
  assert.deepEqual(named('red child'), { code: 1, said: 'ran "red child" once: failed' });
});

test('a name is matched as text, not as a pattern', () => {
  const [re] = patternsFor(['a.b']);
  assert.deepEqual(['a.b', 'axb', 'a.bc'].map((n) => re.test(n)), [true, false, false]);
});

test('bad usage exits 2 and prints the usage', () => {
  for (const args of [['--name', 'x'], ['--name', 'x', 'test/gone.test.js'], ['--name', '', 'test/run.test.js'], ['stray'], ['--since', '--list'], ['--name', 'x', '--list', 'test/run.test.js']]) {
    const r = cli(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /usage: node test\/run\.js/, args.join(' '));
  }
});

test('the map names the declaration that each recorded function starts in', () => {
  const src = "'use strict';\nconst one = () => 1;\nfunction two() {\n  return [1].map((x) => x);\n}\nfunction valueOf() {}\n";
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/a.js'), src);
  fs.writeFileSync(path.join(root, 'own.test.js'), '');
  const at = (s) => src.indexOf(s);
  assert.deepEqual(reachOf(['t0', 't1', 't2', 't3'], [{ 'src/a.js': [0] }, { 'src/a.js': [0, at('() => 1'), at('function valueOf')] }, { 'src/a.js': [at('(x) =>')] }, { 'src/a.js': [0, at('function two')], 'gone.js': [0], 'own.test.js': [0] }], root),
    { tests: ['t0', 't1', 't2', 't3'], files: { 'src/a.js': { '': '0-3', one: '1', two: '2-3', valueOf: '1' } } });
});

// The recorder itself: a test that runs a function in its own process and another in a process it starts with a short environment.
test('the recorder sees what a test ran, and what a process it started ran', { timeout: 60_000 }, () => {
  const dir = path.join(root, 'reach');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(root, 'far child.js'), 'const far = () => 1;\nfar();\nprocess.on("SIGTERM", () => process.exit(143));\nconsole.log("up");\nsetTimeout(() => {}, process.argv[2] ? 30000 : 1);\n');
  fs.writeFileSync(path.join(root, 'own.js'), `const near = () => 1;
const never = () => 2;
near();
const cp = require('node:child_process');
cp.spawnSync(process.execPath, [__dirname + '/far child.js'], { env: { PATH: '' } });
const c = cp.spawn(process.execPath, [__dirname + '/far child.js', 'stay'], { env: { PATH: '' } });
c.stdout.on('data', () => c.kill());
`);
  const r = spawnSync(process.execPath, [path.join(root, 'own.js')], { encoding: 'utf8', env: { ...process.env, REACH_DIR: dir, REACH_ROOT: root, NODE_OPTIONS: preload('--no-warnings') } });
  assert.equal(r.status, 0, r.stderr);
  const records = fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.equal(records.length, 3, 'its own process and two children');
  const merged = reachOf(records.map((_, i) => `${i}`), records, root).files;
  assert.deepEqual(Object.keys(merged['own.js']).sort(), ['', "c.stdout.on('data', () => c.kill());", 'near']);
  assert.equal(merged['far child.js'].far.split(/[-,]/).length, 2, 'both children');
});

// So that this file can be recorded itself: its own recordings are kept apart from the one around them.
test('a recording inside a recording keeps what each one saw', { timeout: 60_000 }, () => {
  const [outer, inner] = ['outer', 'inner'].map((n) => { const d = path.join(root, n); fs.mkdirSync(d); return d; });
  fs.copyFileSync(path.join(__dirname, 'record-reach.js'), path.join(root, 'again.js')); // the recorder of another checkout
  fs.writeFileSync(path.join(root, 'in.js'), 'const mine = () => 1;\nmine();\n');
  fs.writeFileSync(path.join(root, 'out.js'), `const env = { ...process.env, REACH_DIR: ${JSON.stringify(inner)}, NODE_OPTIONS: process.env.NODE_OPTIONS + ' --require="' + __dirname + '/again.js"' };
require('node:child_process').spawnSync(process.execPath, [__dirname + '/in.js'], { env });\n`);
  const r = spawnSync(process.execPath, [path.join(root, 'out.js')], { encoding: 'utf8', env: { ...env, REACH_DIR: outer, REACH_ROOT: root, NODE_OPTIONS: preload('') } });
  assert.equal(r.status, 0, r.stderr);
  const saw = (dir) => fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.deepEqual(saw(outer).map(Object.keys), [['out.js']]);
  assert.deepEqual(saw(inner).map((x) => x['in.js']), [[0, 'const mine = '.length]]);
});

// A repo of its own with this repo's source and command, and five small tests. Each path stands in full, so that a change to
// what the command runs selects this test.
test('--record writes the map when every test passes, and --since runs what the diff reaches and says what fails', { timeout: 120_000 }, () => {
  const at = path.join(root, 'repo');
  const write = (f, text) => fs.writeFileSync(path.join(at, f), text);
  const extra = (two) => `const twice = (n) => n * ${two};\nconst other = () => 1;\nmodule.exports = { twice, other };\n`;
  const one = (want) => `const { twice } = require('../src/extra');\nrequire('node:test')('one', () => require('node:assert').equal(twice(2), ${want}));\n`;
  fs.mkdirSync(path.join(at, 'test'), { recursive: true });
  for (const f of [path.join(__dirname, '..', 'src'), path.join(__dirname, '..', 'automation-scan'), path.join(__dirname, '..', 'bench', 'paths.js'), path.join(__dirname, '..', 'package.json'),
    path.join(__dirname, 'run.js'), path.join(__dirname, 'select-tests.js'), path.join(__dirname, 'record-reach.js')]) fs.cpSync(f, path.join(at, path.relative(path.join(__dirname, '..'), f)), { recursive: true });
  fs.symlinkSync(path.join(require.resolve('playwright-core/package.json'), '..', '..'), path.join(at, 'node_modules')); // a worktree can have none of its own
  write('.gitignore', 'node_modules\n');
  write('src/extra.js', extra(2));
  write('test/one.test.js', one(5));
  write('test/two.test.js', "require('../src/extra').other();\nrequire('node:test')('two', () => require('./select-tests').graph());\n"); // reads the map, as a test of this repo does
  // Of the three that no run without an org can record, four only mentions the variable.
  write('test/helpers.js', "module.exports = { skip: !process.env.SF_TESTER_ORG };\n");
  write('test/four.test.js', "require('../src/extra');\nrequire('node:test')('four', () => ({ env: { SF_TESTER_ORG: '' } }));\n");
  write('test/three.test.js', "require('../src/extra');\nconst { skip } = require('./helpers');\nconst lib = require('..');\nrequire('node:test')('three', { skip }, () => ['sf_go', lib.apex]);\n");
  write('test/five.test.js', "const { drag: { drag }, extra } = require('..');\nconst ORG = process.env.SF_TESTER_ORG;\nrequire('node:test')('five', { skip: !ORG }, () => drag(extra));\n");
  const go = (...args) => { const r = spawnSync(process.execPath, [path.join(at, 'test/run.js'), ...args], { encoding: 'utf8', env: { ...env, SF_TESTER_ORG: '' } }); return { code: r.status, out: r.stdout + r.stderr }; };
  const git = (...args) => assert.equal(spawnSync('git', ['-C', at, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).status, 0, args[0]);

  for (const more of [['--list'], ['--since', 'main']]) assert.equal(go('--record', ...more).code, 2, more[0]); // here, so that a broken check runs the small tests
  write('test/reach.json', '<<<<<<< HEAD');
  const red = go('--record');
  assert.equal(red.code, 1);
  assert.match(red.out, /test\/reach\.json is unchanged: 1 tests failed\n$/);
  assert.equal(fs.readFileSync(path.join(at, 'test/reach.json'), 'utf8'), '<<<<<<< HEAD');
  write('test/one.test.js', one(4));
  assert.equal(go('--record').code, 0, 'it writes a broken map again');
  const map = JSON.parse(fs.readFileSync(path.join(at, 'test/reach.json'), 'utf8'));
  assert.deepEqual([map.tests, map.files['src/extra.js']], [['test/five.test.js', 'test/four.test.js', 'test/one.test.js', 'test/three.test.js', 'test/two.test.js'], { '': '1-4', other: '4', twice: '2' }]);

  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'x');
  assert.match(go().out, /^since main \(merge base \w{7}\), 0 files changed: 0 of 5 test files\n/);
  write('src/extra.js', extra('2 * 1'));
  const green = go();
  assert.equal(green.code, 0, green.out);
  assert.match(green.out, /1 files changed: 1 of 5 test files\n {2}test\/one\.test\.js\nnot chosen, [^\n]*: test\/five\.test\.js test\/three\.test\.js, which use a changed file\nroutes, for node src\/cli\.js replay --org <org> --catalogue src\/combinations\.json --since main:\n/);
  assert.match(green.out, /✔ one/);
  assert.doesNotMatch(green.out, /✔ two/);
  write('src/extra.js', extra(3));
  assert.equal(go().code, 1, 'the test that the change breaks');
  const list = go('--list');
  assert.equal(list.code, 0);
  assert.doesNotMatch(list.out, /✖ one/, 'it only prints them');
  write('src/late.js', 'const late = () => 1;\nmodule.exports = { late };\n');
  write('src/extra.js', extra("require('./late').late()"));
  git('add', '-A');
  git('commit', '-q', '-m', 'y');
  write('src/late.js', 'const late = () => 2;\nmodule.exports = { late };\n');
  assert.match(go('--list').out, /: 1 of 5 test files\n {2}test\/one\.test\.js\nnot chosen, [^\n]*: 2 more that only load one\nroutes,/, 'a source file newer than the map, which no org test names');
  git('commit', '-q', '-a', '-m', 'z');
  const noted = (f) => { const was = fs.readFileSync(path.join(at, f), 'utf8'); write(f, `${was}// more\n`); const said = /^not chosen, .*?: (.*)$/m.exec(go('--list').out)?.[1]; write(f, was); return said; };
  const three = 'test/three.test.js, which use a changed file; 1 more that only load one';
  assert.equal(noted('src/go.js'), three, 'by the tool it calls');
  assert.equal(noted('src/apex.js'), three, 'by the name it takes off the barrel');
  assert.equal(noted('src/drag.js'), 'test/five.test.js, which use a changed file; 1 more that only load one', 'by a name of a name');
  assert.equal(noted('src/explain/apex.js'), '2 more that only load one', 'another file of that name');
  assert.equal(noted('src/index.js'), 'test/five.test.js test/three.test.js, which use a changed file');
  assert.equal(noted('test/helpers.js'), 'test/three.test.js, which use a changed file');
  write('src/combinations.json', '{');
  assert.equal(go('--list').code, 1, 'the routes could not be read');
});
