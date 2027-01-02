'use strict';

// The test selector: which test files a diff reaches, over small made-up repos and over this one.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { select, graph, units, changedNames } = require('./select-tests');

// Writes a made-up repo and returns its folder.
function repo(files) {
  const root = fs.mkdtempSync(path.join(tmp, 'repo-'));
  for (const [f, text] of Object.entries({ 'package.json': '{"main":"src/index.js"}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
  return root;
}
// Five tests: one through a, one reading a fixture folder, one a JSON, one through index; four reach shared.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-select-tests-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const files = {
  'package.json': '{"main":"src/index.js"}',
  'src/index.js': "require('./shared');",
  'src/a.js': "require('./b');",
  'src/b.js': "require('./c.js');",
  'src/c.js': '',
  'src/shared.js': '',
  'src/data.json': '{}',
  // Split, so this file holds no dynamic require of its own.
  'src/loader.js': ['module.exports = (m) => require', '(m);'].join(''),
  'test/helpers.js': '',
  'test/fixture/x.xml': '',
  'test/one.test.js': "require('../src/a');",
  'test/two.test.js': "const path = require('node:path');\nconst F = path.join(__dirname, 'fixture');\nfs.readdirSync(path.join(F, 'x.xml'));\nrequire('../src/shared');",
  'test/three.test.js': "require('../src/data.json'); require('./helpers'); require('../src/shared');",
  'test/four.test.js': "require('..'); require('../src/shared');",
  'test/five.test.js': "require('../src/shared'); require('../src/loader');",
  'agents/guard.js': '',
};
for (const [f, text] of Object.entries(files)) {
  fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true });
  fs.writeFileSync(path.join(tmp, f), text);
}
const g = graph(tmp);
const run = (...changed) => select(changed, g);

test('a src file two requires away from a test selects that test', () => {
  assert.deepEqual(run('src/c.js'), ['test/one.test.js']);
});

test('a changed test file selects itself', () => {
  assert.deepEqual(run('test/two.test.js'), ['test/two.test.js']);
});

test('a file reached by a path built on __dirname, or a required JSON, follows the graph', () => {
  assert.deepEqual(run('test/fixture/x.xml'), ['test/two.test.js']);
  assert.deepEqual(run('src/data.json'), ['test/three.test.js']);
});

test('a file more than 60% of the tests reach runs everything', () => {
  assert.equal(g.tests.length, 5);
  assert.deepEqual(run('src/index.js'), ['test/four.test.js'], 'control: one test of five');
  assert.equal(run('src/shared.js'), 'ALL', 'four of five');
});

test('what npm installs runs everything, and a package.json that differs only in its scripts does not', () => {
  for (const f of ['package.json', 'package-lock.json']) assert.equal(run(f), 'ALL', f);
  const pkg = (o) => JSON.stringify({ name: 'x', dependencies: { zod: '1' }, ...o });
  const diff = (before, after) => select(['package.json'], g, { 'package.json': { before, after } });
  assert.deepEqual(diff(pkg({}), pkg({ scripts: { t: 'x' }, version: '2' })), []);
  assert.equal(diff(pkg({}), pkg({ dependencies: { zod: '2' } })), 'ALL');
  assert.equal(diff(pkg({}), '{ broken'), 'ALL');
});

test('a helper of the tests selects the tests that require it, and a workflow file those that read it', () => {
  assert.deepEqual(run('test/helpers.js'), ['test/three.test.js']);
  assert.deepEqual(run('.github/workflows/validation.yml'), []);
});

test('an unknown path, a deleted src file, or a file with a dynamic require runs everything', () => {
  assert.equal(run('agents/guard.js'), 'ALL', 'a file no test reaches');
  assert.equal(run('src/gone.js'), 'ALL', 'deleted, or the old side of a rename');
  assert.deepEqual(g.opaque, [{ file: 'src/loader.js', sites: 1 }]);
  assert.equal(run('src/loader.js'), 'ALL');
});

test('a diff of docs, Markdown, a licence file or an unread bench file selects nothing', () => {
  assert.deepEqual(run('docs/x.md', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES', 'bench/README.md'), []);
  assert.deepEqual(run('docs/x.md', 'src/c.js'), ['test/one.test.js'], 'control: a src file beside them still selects');
});

test('the command prints one file a line, ALL, or nothing, from argv or stdin', () => {
  const cli = path.join(__dirname, 'select-tests.js');
  const out = (args, input) => spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8' });
  assert.equal(out(['package.json']).stdout, 'ALL\n');
  assert.equal(out([], 'docs/a.md\n\n').stdout, '');
  // guard.test.js names the test/ folder as a path, so every test file change selects it too.
  assert.equal(out([], 'test/select-tests.test.js\n').stdout, 'test/guard.test.js\ntest/select-tests.test.js\n');
});

// The same walk in a repo whose two hub files require everything.
test('the walk stops at src/index.js and src/server.js, and a change to one still selects the tests that name it', () => {
  const at = repo({ 'src/index.js': "require('./a'); require('./b');", 'src/server.js': "require('.');", 'src/a.js': '', 'src/b.js': '',
    'test/all.test.js': "require('..');", 'test/a.test.js': "require('../src/a');", 'test/server.test.js': "const path = require('node:path');\npath.join(__dirname, '..', 'src', 'server.js');" });
  assert.deepEqual(select(['src/a.js'], graph(at)), ['test/a.test.js']);
  assert.deepEqual(select(['src/index.js'], graph(at)), ['test/all.test.js']);
  assert.deepEqual(select(['src/server.js'], graph(at)), ['test/server.test.js']);
});

// A repo with a map of what ran: five test files, each of which loads src/a.js through the barrel.
const A = `'use strict';
const { b } = require('./b');
const LIMIT = 10;
// what click does
async function click(x) {
  return x < LIMIT;
}
const inPage = (el) => el.id;
const read = (page) => page.evaluate(inPage);
const wait = () => b();
const maybe = (x) => (x ? b() : 0);
function unused() { return 1; }
tool('sf_x', 'text', () => click(1));
module.exports = { click, read, wait, LIMIT };
`;
const B = "const b = () => 2;\nmodule.exports = { b };\n";
const MAPPED = { 'src/index.js': "module.exports = { a: require('./a') };", 'src/a.js': A, 'src/b.js': B, 'src/c.js': "const a = require('./a');\nconst over = (n, inPage) => n > a.LIMIT;\nmodule.exports = { over };\n",
  ...Object.fromEntries(['click', 'over', 'read', 'server', 'wait'].map((n) => [`test/${n}.test.js`, "require('..');"])),
  'test/server.test.js': "const path = require('node:path');\npath.join(__dirname, '..', 'src', 'a.js');",
  'test/reach.json': JSON.stringify({ tests: ['click', 'over', 'read', 'server', 'wait'].map((n) => `test/${n}.test.js`),
    files: { 'src/a.js': { '': '0-4', click: '0', maybe: '0', read: '2', wait: '4', sf_x: '3' }, 'src/b.js': { '': '0-4', b: '4' }, 'src/c.js': { '': '0-4', over: '1' } } }) };
const mapped = graph(repo(MAPPED));
const reached = (file, edit) => { const before = MAPPED[file]; const after = edit(before); assert.notEqual(after, before, 'the edit changed something'); return select([file], mapped, { [file]: { before, after } }).map((t) => t.slice(5, -8)); };
// server.test.js names src/a.js by its path, so each change there selects it.

// maybe names b and ran in click, without ever calling b; c.js has an inPage of its own.
test('a changed function selects the tests that ran it', () => {
  assert.deepEqual(reached('src/a.js', (s) => s.replace('return x <', 'return x <=')), ['click', 'server']);
  assert.deepEqual(reached('src/b.js', (s) => s.replace('=> 2', '=> 3')), ['wait']);
});

test('a changed constant selects the tests of each function that names it, in another file too', () => {
  assert.deepEqual(reached('src/a.js', (s) => s.replace('LIMIT = 10', 'LIMIT = 11')), ['click', 'over', 'server']);
});

test('a function that runs in the page selects the tests of what hands it over', () => {
  assert.deepEqual(reached('src/a.js', (s) => s.replace('=> el.id', '=> el.name')), ['read', 'server']);
});

test('a tool selects the tests that called it, and a function no test ran the tests that load its file', () => {
  assert.deepEqual(reached('src/a.js', (s) => s.replace("'text'", "'other'")), ['server']);
  assert.deepEqual(reached('src/a.js', (s) => s.replace('return 1', 'return 2')), ['click', 'over', 'read', 'server', 'wait']);
});

test('a comment, or a name added to an import or export line, selects no test that runs the file', () => {
  assert.deepEqual(reached('src/a.js', (s) => s.replace('// what click does', '// other words')), ['server']);
  assert.deepEqual(reached('src/b.js', (s) => s.replace('{ b }', '{ b, more }')), []);
  assert.deepEqual(reached('src/a.js', (s) => s.replace('{ b } =', '{ b, more } =')), ['server']);
});

test('a new function selects the tests of what calls it, and a removed one the tests that ran it', () => {
  assert.deepEqual(reached('src/a.js', (s) => s.replace('const wait = () => b();', 'const twice = () => b() + b();\nconst wait = () => twice();')), ['server', 'wait']);
  assert.deepEqual(reached('src/b.js', (s) => `function valueOf() {}\n${s}`), ['click', 'over', 'read', 'server', 'wait'], 'a name that every object has');
  assert.deepEqual(reached('src/a.js', (s) => s.replace('const read = (page) => page.evaluate(inPage);\n', '')), ['read', 'server']);
});

test('an import that now takes another module, or another name of it, selects the tests of what uses it', () => {
  assert.deepEqual(reached('src/a.js', (s) => s.replace("require('./b')", "require('./b2')")), ['click', 'server', 'wait']);
  assert.deepEqual(reached('src/a.js', (s) => s.replace('{ b } =', '{ c: b } =')), ['click', 'server', 'wait']);
  assert.deepEqual(reached('src/c.js', (s) => s.replace("require('./a')", "require('./b')")), ['over'], 'the module under one name');
});

test('without the text a changed file selects every test that loaded it, and one that is gone or newer than the map runs everything', () => {
  const files = { ...MAPPED, 'src/d.js': '', 'src/new.js': '' };
  const { tests, files: ran } = JSON.parse(MAPPED['test/reach.json']);
  files['test/reach.json'] = JSON.stringify({ tests, files: { ...ran, 'src/d.js': { '': '1-2', x: '1' }, 'src/gone.js': { '': '1' } } });
  const at = graph(repo(files));
  assert.deepEqual(select(['src/d.js'], at), ['test/over.test.js', 'test/read.test.js'], 'its constants too');
  assert.equal(select(['src/a.js'], at), 'ALL', 'five of five tests');
  assert.equal(select(['src/gone.js'], at), 'ALL');
  assert.equal(select(['src/new.js'], at), 'ALL');
});

test('a source file newer than the map selects the tests of what uses it, and everything when nothing names its change', () => {
  const late = "const LATE = 3;\nconst add = (x) => x + LATE;\nmodule.exports = { add };\n";
  const at = graph(repo({ ...MAPPED, 'src/late.js': late, 'src/c.js': "const a = require('./a');\nconst late = require('./late');\nconst over = (n) => late.add(n) > a.LIMIT;\nmodule.exports = { over };\n" }));
  const diff = (from, to) => select(['src/late.js'], at, { 'src/late.js': { before: late, after: late.replace(from, to) } });
  assert.deepEqual(diff('= 3', '= 4'), ['test/over.test.js']);
  assert.equal(diff('const LATE', 'process.on(1);\nconst LATE'), 'ALL');
  const scan = graph(repo({ ...MAPPED, 'automation-scan/late.js': late, 'src/c.js': "const late = require('../automation-scan/late');\nconst over = (n) => late.add(n);\nmodule.exports = { over };\n" }));
  const edited = { before: late, after: late.replace('= 3', '= 4') };
  assert.deepEqual(select(['automation-scan/late.js'], scan, { 'automation-scan/late.js': edited }), ['test/over.test.js'], 'a module of automation-scan that src/ loads is no other');
  assert.equal(select(['automation-scan/late.js'], scan), 'ALL');
  const before = MAPPED['src/a.js'];
  const through = graph(repo({ ...MAPPED, 'src/late.js': "const a = require('./a');\nconst add = () => a.LIMIT;\nmodule.exports = { add };\n", 'src/c.js': "const late = require('./late');\nconst over = () => late.add();\nmodule.exports = { over };\n" }));
  assert.deepEqual(select(['src/a.js'], through, { 'src/a.js': { before, after: before.replace('= 10', '= 11') } }), ['test/click.test.js', 'test/over.test.js', 'test/server.test.js'], 'and a change that reaches a test through it');
  assert.equal(diff('{ add }', '[add]'), 'ALL');
});

test('a changed export that is no object selects every test that loads the file', () => {
  const list = "const row = 1;\nmodule.exports = [\n  { a: 1 },\n  { b: row },\n];\n";
  const { tests, files: ran } = JSON.parse(MAPPED['test/reach.json']);
  const at = graph(repo({ ...MAPPED, 'test/cases.js': list, 'test/reach.json': JSON.stringify({ tests, files: { ...ran, 'test/cases.js': { '': '0,2' } } }) }));
  for (const [from, to] of [['a: 1', 'a: 2'], ['row = 1', 'row = 2']]) {
    assert.deepEqual(select(['test/cases.js'], at, { 'test/cases.js': { before: list, after: list.replace(from, to) } }), ['test/click.test.js', 'test/read.test.js'], to);
  }
});

test('a test file the map does not know is selected by what it requires, through the barrel too', () => {
  const g2 = graph(repo({ ...MAPPED, 'test/new.test.js': "require('../src/c');", 'test/other.test.js': "require('..');" }));
  assert.deepEqual(select(['src/b.js'], g2, { 'src/b.js': { before: B, after: B.replace('2', '3') } }), ['test/new.test.js', 'test/other.test.js', 'test/wait.test.js']);
});

// Each way a file takes a name from another: a table of values, the module, one name under another, and through the barrel.
const USES = {
  'src/index.js': "module.exports = { table: require('./table'), tool: require('./tool'), STEPS: require('./tool').STEP };",
  'src/table.js': "module.exports = Object.freeze({\n  tab: '.tab, [data-x=\"{\"]', // a tab's own\n  row: '.row',\n  tool: '.tool',\n});\n",
  'src/tool.js': "const ROWS = [1];\nconst hidden = 7;\nconst peek = (x) => hidden + x.LIMIT;\nconst shape = () => ({ LIMIT: 2 });\nconst OLD = 3;\nconst size = (n) => n * 2;\nconst LIMIT = { a: size(1) };\nconst first = (x) => LIMIT.a + x;\nconst STEP = 5;\nconst SOLE = 9;\nmodule.exports = { ALL: [2, ...ROWS], LIMIT, first, size, STEP, SOLE, peek, shape };\n",
  'src/held.js': "const A = require('./table');\nconst tab = (page) => page.find(A.tab);\nconst row = (page) => page.find(A.row).first();\nmodule.exports = { tab, row };\n",
  'src/taken.js': "const { ALL: every, LIMIT } = require('./tool');\nconst { STEP } = require('./other');\nconst count = () => every.length;\nconst limit = () => ({ first: LIMIT.a, url: 'a // x' });\nconst step = () => STEP;\nmodule.exports = { count, limit, step };\n",
  'src/barrel.js': "const lib = require('.');\nconst { first: head } = lib.tool;\nconst far = () => lib.tool.LIMIT;\nconst heads = (xs) => xs.map(head);\nconst near = (tool) => tool.hidden;\nconst steps = () => lib.STEPS;\nmodule.exports = { far, heads, near, steps };\n",
  'src/small.js': "const one = () => 1;\nconst two = () => one();\nmodule.exports = { one, two };\n",
};
const MANY = Array.from({ length: 21 }, (_, i) => `test/t${String(i).padStart(2, '0')}.test.js`);
const used = graph(repo({ ...USES, ...Object.fromEntries(MANY.map((t) => [t, "require('..');"])), [MANY[19]]: "const t = require('../src/tool');\nassert(t.SOLE);", [MANY[20]]: "const { tool } = require('..');\nassert(tool.STEP);",
  'test/reach.json': JSON.stringify({ tests: MANY, files: { 'src/index.js': { '': '0-20' },
    'src/table.js': { '': '0-20' }, 'src/tool.js': { '': '0-20', size: '0-20', first: '1', peek: '8', shape: '9' }, 'src/held.js': { '': '0-20', tab: '2', row: '3' },
    'src/taken.js': { '': '0-20', count: '4', limit: '5', step: '6' }, 'src/barrel.js': { '': '0-20', far: '7', heads: '10', near: '11', steps: '12' }, 'src/small.js': { '': '13-14', one: '13-14', two: '13' } } }) }));
const uses = (file, from, to) => { const before = USES[file]; assert.equal(before.split(from).length, 2, from); return select([file], used, { [file]: { before, after: before.replace(from, to) } }).map((t) => Number(t.slice(6, 8))); };

test('a changed value of an export table selects the tests of what reads that key', () => {
  assert.deepEqual(uses('src/table.js', '[data-x', '[data-y'), [2]);
  assert.deepEqual(uses('src/table.js', "'.row'", "'.rows'"), [3]);
});

test('a name is followed under the name it is exported or taken as, through the barrel, and into a test that reads it', () => {
  assert.deepEqual(uses('src/tool.js', '[1]', '[1, 1]'), [4], 'ROWS, exported in ALL, taken as every');
  assert.deepEqual(uses('src/tool.js', 'STEP = 5', 'STEP = 6'), [12, 20], 'STEPS of the barrel, and not the STEP of another module');
  assert.deepEqual(uses('src/tool.js', 'SOLE = 9', 'SOLE = 8'), [19], 'only a test reads it');
  assert.deepEqual(uses('src/tool.js', 'hidden = 7', 'hidden = 8'), [8], 'not exported, so not the tool.hidden of barrel.js');
});

test('a function that every test ran, since loading its file does, selects the tests of what it makes', () => {
  assert.deepEqual(uses('src/tool.js', 'n * 2', 'n * 3'), [1, 5, 7, 10], 'not peek or shape, whose LIMIT is a property and a key');
  assert.deepEqual(uses('src/small.js', '=> 1', '=> 2'), [13, 14], 'two tests are not many: both ran it');
});

test('a property, a key or a comment of the same name is no use of it, and a name that is gone selects nothing', () => {
  assert.deepEqual(uses('src/tool.js', 'LIMIT.a + x', 'LIMIT.a - x'), [1, 10], 'heads hands it on as head; not .first() in held.js or first: in taken.js');
  assert.deepEqual(uses('src/table.js', "// a tab's own", '// another'), []);
  assert.deepEqual(uses('src/tool.js', 'const OLD = 3;\n', ''), []);
  assert.deepEqual(uses('src/taken.js', 'a // x', 'a // y'), [5], 'in a string it is no comment');
});

test('generated text in column 0 of a template literal stays in its declaration', () => {
  const text = 'const gen = (x) => `\n${x}\nprivate class T {\n}`;\nconst [P, Q] = [1, 2];\nmodule.exports = { gen };\n';
  assert.deepEqual(units(text).map((u) => u.names), [['gen'], ['P', 'Q'], ['module.exports = { gen };']]);
  assert.deepEqual([...changedNames(text, text.replace('class T', 'class U'))], ['gen']);
});

// Every test file reaches src/, automation-scan/ or its cases in test/automation-scan/, or is listed as self-contained,
// so an unselectable test is noticed.
// The one dynamic require loads the sf CLI's @salesforce/core, not repo code.
const SELF_CONTAINED = ['test/bench-ram.test.js'];
const SOURCE = /^(src|automation-scan|test\/automation-scan)(\/|$)/;
test('in this repo every test file is reached from src, and the dynamic requires are known', () => {
  const real = graph();
  assert.ok(real.tests.length > 50, `${real.tests.length} test files`);
  const orphans = real.tests.filter((t) => ![...real.reach.get(t)].some((n) => SOURCE.test(n)) && !SELF_CONTAINED.includes(t));
  assert.deepEqual(orphans, []);
  assert.ok(select(['automation-scan/scan.js'], real).includes('test/automation-scan-chain.test.js'), 'a scan change selects its tests');
  for (const t of ['test/automation-scan-cases.test.js', 'test/automation-scan-run-org.test.js', 'test/automation-scan-score.test.js']) {
    assert.ok(select(['test/automation-scan/cases/answer-key.json'], real).includes(t), `a case change selects ${t}`);
  }
  assert.ok(select(['test/automation-scan/score.js'], real).includes('test/automation-scan-score.test.js'), 'a score.js change selects its test');
  assert.deepEqual(real.opaque, []);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'session.js'), 'utf8'), /try \{ return require\(dir\); \}/, 'the one computed require loads the sf CLI');
});

// The npm-tests matrix holds only the shard axis: strategy.job-total, the --test-shard total, counts every axis.
function shardCount() {
  const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'validation.yml'), 'utf8');
  const matrix = /^ {2}npm-tests:\n[\s\S]*?^ {6}matrix:\n((?: {8}.*\n)+)/m.exec(yml)?.[1];
  assert.match(matrix ?? '', /^ {8}shard: \[[\d, ]+\]\n$/, 'npm-tests has a matrix of one key, shard, as a flow list');
  return { yml, shards: matrix.match(/\[([\d, ]+)\]/)[1].split(',').map(Number) };
}

// A hard-coded total in --test-shard, or one the matrix disagrees with, runs some files nowhere, and CI stays green.
test('the workflow shards the suite as many ways as its matrix has shards', () => {
  const { yml, shards } = shardCount();
  assert.deepEqual(shards, shards.map((_, i) => i + 1), 'shards number 1 to N');
  assert.equal([...yml.matchAll(/--test-shard=\$\{\{ matrix\.shard \}\}\/\$\{\{ strategy\.job-total \}\}/g)].length, 1);
});

// Node deals the sorted files to shards in turn: files added among the form ones can put two on one runner again.
test('the four long form test files run on four different shards', () => {
  const n = shardCount().shards.length;
  const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js')).sort();
  const at = ['form.test.js', 'form-save.test.js', 'form-left-save.test.js', 'form-fields.test.js'].map((f) => [f, files.indexOf(f)]);
  assert.deepEqual(at.filter(([, i]) => i < 0), [], 'a form test file was renamed or removed: name it here');
  const shardOf = at.map(([, i]) => i % n);
  assert.equal(new Set(shardOf).size, 4, `shards ${shardOf.map((x) => x + 1)} of ${n}: change the shard count`);
});
