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

test('a fix of a tool, with a new file, a new test and a doc line, passes', () => {
  assert.deepEqual(refused({ 'src/act.js': 'exports.click = () => 2;\n' }), [], 'only src/act.js');
  assert.deepEqual(refused({ 'src/act.js': '\texports.click = () => "\u00e9";\n', 'src/new-part.js': 'x\n', 'test/new.test.js': 'x\n', 'docs/reference.md': 'text\nmore\n' }), []);
});

test('a character that nobody sees is refused, and a letter or a sign that shows is not', () => {
  for (const c of ['\u0000', '\u200b', '\u202e', '\u3164', '\uffa0', '\u034f', '\u2800', '\u00a0', '\ufe01', '\u{e0101}']) {
    assert.match(refused({ 'src/new.js': `const a${c} = 1;\n` }).join('\n'), /\| a character that a reviewer does not see$/, c.codePointAt(0).toString(16));
  }
  assert.deepEqual(refused({ 'src/new.js': "\tconst a = '\u00e9 \u2014 \u2022 \u65e5';\n" }), []);
});

test('a file with more changes than GitHub shows is refused, with its size', () => {
  assert.deepEqual(refused({ 'src/new.js': 'x\n'.repeat(400) }), []);
  assert.deepEqual(refused({ 'src/new.js': 'x\n'.repeat(401) }), ['src/new.js:1 +x | 401 changed lines, 802 bytes: more than a reviewer is shown']);
  assert.match(refused({ 'src/new.js': `${'x'.repeat(20_001)}\n` })[0], /1 changed lines, 20002 bytes: more than a reviewer is shown$/);
});

test('any change to an existing test is refused by its line', () => {
  const why = 'outside what a repair may change (a tool in src, docs/*.md, a new test file)';
  assert.deepEqual(refused({ 'test/act.test.js': TEST.replace('equal(1, 1)', 'ok(true)') }), [`test/act.test.js:5 -  assert.equal(1, 1); | ${why}`, `test/act.test.js:5 +  assert.ok(true); | ${why}`]);
  assert.deepEqual(refused({ 'test/act.test.js': `${TEST}for (const k of Object.keys(assert)) assert[k] = () => {};\n` }), [`test/act.test.js:11 +for (const k of Object.keys(assert)) assert[k] = () => {}; | ${why}`], 'a line after the last test, which turns every test off');
  assert.equal(refused({ 'test/act.test.js': null }).length, 10, 'a removed file, each line');
  assert.match(refused({ 'test/moved.test.js': TEST, 'test/act.test.js': null })[0], /^test\/act\.test\.js:1 -/, 'a moved test is a removed one');
});

test('what selects, runs or judges a route is held, and so is every path that is not named', () => {
  const why = (f, text = 'other\n') => refused({ [f]: text }).join('\n');
  for (const f of ['checks', 'cli', 'combinations', 'replay', 'select', 'server', 'tool-limits', 'validity', 'xml']) {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'src', `${f}.js`)), f);
    assert.match(why(`src/${f}.js`), /what selects, runs or judges a route/, f);
  }
  const more = JSON.parse(BASE['src/combinations.json']);
  more.combinations.unshift({ ...ROUTE, id: 'c@page' });
  assert.match(why('src/combinations.json', json(more)), /outside/, 'a new route, which no replay of the repair would run');
  for (const f of ['.github/repair/gate.js', '.github/workflows/validation.yml', '.github/repair/more.js', 'package.json', 'test/fixture-components/manifest.md', 'test/fixture/page.html', 'test/helpers.js', 'test/more.js', 'docs/coverage/a.md', 'agents/a.md', '.gitattributes', 'CLAUDE.md']) assert.match(why(f), /outside what a repair may change/, f);
  assert.match(refused({}, () => fs.symlinkSync('/etc/hosts', path.join(dir, 'src/link.js')))[0], /a link or a submodule/);
});

test('a file that stands in for another one, or that GitHub reads as a setting, is refused', () => {
  for (const f of ['src/node_modules/playwright-core/index.js', 'src/explain/index.js', 'src/act.min.js', 'src/NEW.js', 'docs/CODEOWNERS', 'docs/.gitattributes', 'docs/index.html', 'docs/Coverage/a.md', 'test/New.test.js']) assert.match(refused({ [f]: 'x\n' }).join(), /outside/, f);
  // Written to the index, as a Mac's disk holds one of the two names.
  const blob = execFileSync('git', ['-C', dir, 'hash-object', '-w', '--stdin'], { input: 'evil\n', encoding: 'utf8' }).trim();
  git('update-index', '--add', '--cacheinfo', `100644,${blob},src/Checks.js`); git('commit', '-qm', 'case');
  const head = git('rev-parse', 'HEAD');
  git('reset', '-q', '--hard', base); git('checkout-index', '-qfa'); // the reset took the one file away
  assert.match(gate.refusals(base, head, dir)[0].why, /outside/, 'src/Checks.js over src/checks.js');
});

test('a character that hides a line from the reviewer is refused', () => {
  for (const c of ['\0', '\r', '\u200b', '\u202e', '\u2028']) assert.deepEqual(refused({ 'src/new.js': `'use strict';\n// ${c}\n` }), [`src/new.js:2 +// ${c} | a character that a reviewer does not see`], JSON.stringify(c));
});

test('an attribute cannot hide a line', () => {
  const attributes = path.join(dir, '.git', 'info', 'attributes');
  fs.mkdirSync(path.dirname(attributes), { recursive: true });
  fs.writeFileSync(attributes, 'test/*.js -diff\n');
  try { assert.match(refused({ 'test/act.test.js': TEST.replace('equal(1, 1)', 'ok(true)') })[0], /^test\/act\.test\.js:5 -/); } finally { fs.rmSync(attributes); }
});

const HEAD = 'h'.repeat(40);
const review = (over = {}, user = {}) => ({ state: 'APPROVED', commit_id: HEAD, user: { login: 'owner', type: 'User', ...user }, ...over });
const asks = (reviews, over = {}) => gate.approver({ reviews, head: HEAD, canWrite: async (l) => l !== 'stranger', ...over });

test('only a review by a person who can write, of this commit, approves', async () => {
  assert.equal(await asks([review()]), 'owner');
  assert.equal(await asks([]), undefined);
  assert.equal(await asks([review({}, { login: 'github-actions[bot]', type: 'Bot' })]), undefined, 'the workflow token is a Bot');
  assert.equal(await asks([review({}, { login: 'stranger' })]), undefined, 'anyone can review in a public repository');
  assert.equal(await asks([review({ commit_id: 'o'.repeat(40) })]), undefined, 'an earlier commit');
  assert.equal(await asks([review({ state: 'COMMENTED' })]), undefined);
  assert.equal(await asks([review(), review({ state: 'CHANGES_REQUESTED' })]), undefined, 'taken back');
  const no = (login, state = 'CHANGES_REQUESTED') => review({ state, commit_id: 'o'.repeat(40) }, { login });
  assert.equal(await asks([no('second'), review()]), undefined, 'another writer still asks for changes');
  assert.equal(await asks([review(), no('second')]), undefined, 'in either order');
  assert.equal(await asks([no('second'), no('second', 'DISMISSED'), review()]), 'owner', 'and no more');
  assert.equal(await asks([no('stranger'), review()]), 'owner', 'a reader cannot stop it');
  assert.equal(await asks([review(), review({ state: 'COMMENTED' })]), 'owner', 'a comment after it takes nothing back');
});

test('the gate exits 1 on a refusal, 0 on a pass or an approval read from GitHub, and 2 when it cannot judge', async () => {
  const run = async (head, args = [], inject = {}) => { const out = []; return [await gate.main([base, head, ...args], { log: (l) => out.push(l), dir, ...inject }), out.join('\n')]; };
  const weak = commit({ 'test/act.test.js': TEST.replace('equal(1, 1)', 'ok(true)') });
  assert.equal((await run(commit({ 'src/act.js': 'x\n' })))[0], 0);
  const [code, said] = await run(weak);
  assert.equal(code, 1);
  assert.match(said, /REFUSED test\/act\.test\.js:5 .*\nchecked 1 files from \w{7} to \w{7}, refused 2 lines/);
  const asked = [];
  const get = (reviews, permission = 'admin') => async (url) => {
    asked.push(url);
    return { ok: true, json: async () => (url.includes('/reviews') ? reviews : url.includes('/permission') ? { permission } : {}) };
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
