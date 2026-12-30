'use strict';

// The gate over a repair's diff (.github/repair/gate.js), on a small repository of its own: each kind of change that
// weakens a check is refused by name, and a fix of a tool passes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const gate = require('../.github/repair/gate');

const ROUTE = { id: 'a@page', task: 't', needs: ['name'], route: [{ tool: 'sf_open_tab', args: { tab: 'A' } }, { tool: 'sf_wait', args: { text: 'Done' } }], status: 'tested' };
const CATALOGUE = { placeholders: { name: { value: 'n{{stamp}}' } }, combinations: [ROUTE, { ...ROUTE, id: 'b@page' }], candidates: [] };
const json = (x) => `${JSON.stringify(x, null, 2)}\n`;
const TEST = "'use strict';\nconst test = require('node:test');\n\ntest('one', () => {\n  assert.equal(1, 1);\n});\n\ntest('two', () => {\n  assert.equal(2, 2);\n});\n";
const BASE = {
  'src/act.js': 'exports.click = () => 1;\n', 'src/tool-limits.js': 'read: []\n', 'src/checks.js': 'FAIL\n', 'src/replay.js': 'isRed\n', 'src/combinations.json': json(CATALOGUE),
  'test/act.test.js': TEST, 'test/helpers.js': 'help\n', 'test/fixture/page.html': 'Done\n', 'test/fixture-components/manifest.md': '| A1 | driven |\n',
  '.github/repair/gate.js': 'gate\n', '.github/workflows/validation.yml': 'on:\n', 'package.json': '{ "scripts": { "test": "node --test" } }\n', 'docs/reference.md': 'text\n', 'docs/coverage/a.md': 'driven\n', 'agents/a.md': 'text\n',
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-gate-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@probe.test', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8' }).trim();
const put = (files) => {
  for (const [f, text] of Object.entries(files)) {
    if (text === null) fs.rmSync(path.join(dir, f));
    else { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  }
};
git('init', '-q', '-b', 'main');
put(BASE);
git('add', '-A'); git('commit', '-qm', 'base');
const base = git('rev-parse', 'HEAD');
// The commit of these files over the base; the tree goes back to the base after it.
const commit = (files, before = () => {}) => {
  put(files); before(); git('add', '-A'); git('commit', '-qm', 'repair');
  const head = git('rev-parse', 'HEAD');
  git('reset', '-q', '--hard', base); git('clean', '-qfd');
  return head;
};
const refused = (files, before) => gate.refusals(base, commit(files, before), dir).map((x) => `${x.file}:${x.line} ${x.side}${x.text} | ${x.why}`);
const routes = (change) => { const c = JSON.parse(json(CATALOGUE)); change(c); return { 'src/combinations.json': json(c) }; };

test('a fix of a tool, with a new test, a new route and a doc line, passes', () => {
  assert.deepEqual(refused({ 'src/act.js': 'exports.click = () => 2;\n' }), [], 'only src/act.js');
  const added = "\ntest('three', () => {\n  assert.equal(3, 3);\n});\n";
  assert.deepEqual(refused({ 'src/act.js': 'exports.click = () => 2;\n', 'src/new.js': 'x\n', 'test/new.test.js': 'x\n', 'test/act.test.js': TEST + added, 'docs/reference.md': 'text\nmore\n', ...routes((c) => { c.placeholders.more = { value: 'm' }; c.combinations.push({ ...ROUTE, id: 'c@page' }); }) }), []);
  assert.deepEqual(refused({ 'test/act.test.js': TEST.replace("test('two'", `${added.trimStart()}\ntest('two'`) }), [], 'a test between two tests, which git can show from inside the one before');
});

test('an existing test: a changed, removed or inner line is refused by its line', () => {
  assert.deepEqual(refused({ 'test/act.test.js': TEST.replace('equal(1, 1)', 'ok(true)') }), ['test/act.test.js:5 -  assert.equal(1, 1); | an existing test: a line changed or removed']);
  assert.match(refused({ 'test/act.test.js': TEST.replace("  assert.equal(2, 2);\n", '') })[0], /^test\/act\.test\.js:9 -  assert\.equal\(2, 2\);/);
  assert.deepEqual(refused({ 'test/act.test.js': TEST.replace("() => {\n  assert.equal(2", "() => {\n  return;\n  assert.equal(2") }), ['test/act.test.js:9 +  return; | an existing test: a line added inside it']);
  assert.equal(refused({ 'test/act.test.js': null }).length, 10, 'a removed file, each line');
});

test('a line added between tests that stops, skips or comments out the tests is refused', () => {
  const at = (add) => refused({ 'test/act.test.js': TEST.replace("\ntest('one'", `\n${add}\ntest('one'`) }).join('\n');
  assert.match(at('process.exit(0);'), /stops or skips tests/);
  assert.match(at("test.only('x', () => {});"), /stops or skips tests/);
  assert.match(at('/*'), /left open over it/);
  assert.match(at('const x = `'), /left open over it/);
});

test('a saved route: a removed, changed or doubled one is refused, and a step that checks is named', () => {
  assert.match(refused(routes((c) => c.combinations.shift()))[0], /^src\/combinations\.json:\d+ -"id": "a@page" \| route a@page was removed$/);
  const text = refused(routes((c) => { c.combinations[1].route[1].args.text = 'D'; }));
  assert.equal(text.length, 1);
  assert.match(text[0], /"text":"Done".* -> .*"text":"D".* \| route b@page step 1, a step that checks, changed$/);
  assert.equal(Number(/json:(\d+)/.exec(text[0])[1]), BASE['src/combinations.json'].split('\n').findIndex((l) => l.includes('b@page')) + 1, 'the line of its own route');
  assert.match(refused(routes((c) => { c.combinations[0].route[0].args.tab = 'B'; }))[0], /step 0 changed$/, 'a step that does not check');
  assert.match(refused(routes((c) => c.combinations[0].route.pop()))[0], /-> nothing \| route a@page step 1, a step that checks/);
  assert.match(refused(routes((c) => { c.combinations[0].status = 'candidate'; }))[0], /status: "tested" -> "candidate"/, 'a candidate is not replayed');
  assert.match(refused(routes((c) => { c.combinations[0].sideEffects = 'x'; }))[0], /sideEffects: nothing -> "x"/, 'a sideEffects route is skipped');
  assert.match(refused(routes((c) => c.combinations.push(ROUTE)))[0], /a@page is there 2 times/);
  assert.match(refused(routes((c) => { c.placeholders.name.value = ''; }))[0], /placeholder name: a value the routes check against/);
  assert.match(refused({ 'src/combinations.json': '{' })[0], /not JSON/);
  assert.match(refused({ 'src/combinations.json': null })[0], /not JSON/);
});

test('what else says what is expected is held, and so is every path that is not named', () => {
  const why = (f, text = 'other\n') => refused({ [f]: text }).join('\n');
  assert.match(why('src/tool-limits.js'), /what each tool may do/);
  for (const f of ['src/checks.js', 'src/replay.js']) assert.match(why(f), /what decides that a check or a route failed/, f);
  for (const f of ['.github/repair/gate.js', '.github/workflows/validation.yml', '.github/repair/more.js']) assert.match(why(f), /the gate, the must-fail routes and the workflows/, f);
  assert.match(why('package.json'), /^package\.json:1 -.*the scripts and packages/);
  assert.match(why('test/fixture-components/manifest.md', '| A1 | no |\n'), /its tested column/);
  assert.match(why('test/fixture/page.html'), /the fixture org/);
  assert.match(why('test/helpers.js'), /what one reads/);
  for (const f of ['docs/coverage/a.md', 'agents/a.md', '.gitattributes', 'CLAUDE.md']) assert.match(why(f), /outside what a repair may change/, f);
  assert.match(refused({}, () => fs.symlinkSync('/etc/hosts', path.join(dir, 'src/link.js')))[0], /a link or a submodule/);
  assert.match(refused({ 'test/moved.test.js': TEST, 'test/act.test.js': null })[0], /^test\/act\.test\.js:1 -/, 'a moved test is a removed one');
});

test('an attribute cannot hide a line', () => {
  const attributes = path.join(dir, '.git', 'info', 'attributes');
  fs.mkdirSync(path.dirname(attributes), { recursive: true });
  fs.writeFileSync(attributes, 'test/*.js -diff\n');
  try { assert.match(refused({ 'test/act.test.js': TEST.replace('equal(1, 1)', 'ok(true)') })[0], /^test\/act\.test\.js:5 -/); } finally { fs.rmSync(attributes); }
});

test('one insertion that git shows from inside a test is read at the place between tests', () => {
  const [base, one] = [TEST.trimEnd().split('\n'), "test('x', () => {"];
  assert.equal(gate.betweenTests(base, 5, ['});', '', one, '  a();']), true, 'shown before the closing line');
  assert.equal(gate.betweenTests(base, 6, ['', one, '  a();', '});']), true);
  assert.equal(gate.betweenTests(base, 5, ['  a();']), false);
  assert.equal(gate.betweenTests(base, 4, [one, '  a();', '});']), false, 'a whole test, but inside another');
});

const HEAD = 'h'.repeat(40);
const review = (over = {}, user = {}) => ({ state: 'APPROVED', commit_id: HEAD, user: { login: 'owner', type: 'User', ...user }, ...over });
const asks = (reviews, over = {}) => gate.approver({ reviews, author: 'github-actions[bot]', head: HEAD, canWrite: async (l) => l !== 'stranger', ...over });

test('only a review by a person who can write, of this commit, approves', async () => {
  assert.equal(await asks([review()]), 'owner');
  assert.equal(await asks([]), undefined);
  assert.equal(await asks([review({}, { login: 'github-actions[bot]', type: 'Bot' })], { author: 'other' }), undefined, 'the workflow token is a Bot');
  assert.equal(await asks([review()], { author: 'owner' }), undefined, 'the author');
  assert.equal(await asks([review({}, { login: 'stranger' })]), undefined, 'anyone can review in a public repository');
  assert.equal(await asks([review({ commit_id: 'o'.repeat(40) })]), undefined, 'an earlier commit');
  assert.equal(await asks([review({ state: 'COMMENTED' })]), undefined);
  assert.equal(await asks([review(), review({ state: 'CHANGES_REQUESTED' })]), undefined, 'taken back');
  assert.equal(await asks([review(), review({ state: 'COMMENTED' })]), 'owner', 'a comment after it takes nothing back');
});

test('the gate exits 1 on a refusal, 0 on a pass or an approval read from GitHub, and 2 when it cannot judge', async () => {
  const run = async (head, args = [], inject = {}) => { const out = []; return [await gate.main([base, head, ...args], { log: (l) => out.push(l), dir, ...inject }), out.join('\n')]; };
  const weak = commit({ 'test/act.test.js': TEST.replace('equal(1, 1)', 'ok(true)') });
  assert.equal((await run(commit({ 'src/act.js': 'x\n' })))[0], 0);
  const [code, said] = await run(weak);
  assert.equal(code, 1);
  assert.match(said, /REFUSED test\/act\.test\.js:5 .*\nchecked 1 files from \w{7} to \w{7}, refused 1 lines/);
  const asked = [];
  const get = (reviews, permission = 'admin') => async (url) => {
    asked.push(url);
    return { ok: true, json: async () => (url.includes('/reviews') ? reviews : url.includes('/permission') ? { permission } : { user: { login: 'github-actions[bot]' } }) };
  };
  const gh = (reviews, permission) => ({ repo: 'o/r', token: 't', get: get(reviews, permission) });
  assert.deepEqual([(await run(weak, ['--pr', '7'], gh([])))[0], (await run(weak, ['--pr', '7'], gh([review({ commit_id: weak })])))[0]], [1, 0]);
  assert.equal((await run(weak, ['--pr', '7'], gh([review({ commit_id: weak })], 'read')))[0], 1, 'a reader');
  assert.ok(asked.includes('https://api.github.com/repos/o/r/pulls/7/reviews?per_page=100&page=1'));
  assert.equal((await run(base))[0], 2, 'nothing changed');
  assert.equal((await run(weak, ['--pr', 'x']))[0], 2);
  const control = commit({ 'agents/a.md': 'x\r::set-output name=a::b\n' });
  assert.doesNotMatch((await run(control))[1], /\r/, 'the text of a repair starts no line of the log');
});
