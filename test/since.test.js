'use strict';

// What --since counts as changed, on real git repos: verify and replay read it with one function, verify.changedFiles.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const cli = require('../src/cli');
const verify = require('../src/verify');

const D = 'force-app/main/default/';
const RULES = `${D}objects/A__c/validationRules/`;
const CHECK = { id: 'a', kind: 'record', covers: ['objects/A__c/validationRules/Old'], persona: { profile: 'Standard User', permissionSets: [] }, object: 'A__c', cases: [{ name: 'ok', fields: {}, expect: { saves: true } }, { name: 'no', fields: {}, expect: { saves: false, error: 'x' } }] };
const ROUTE = { id: 'r@x', needs: [], status: 'tested', container: 'record page', task: 'Open it', route: [{ tool: 'sf_go', args: { path: '/' } }] };

// A committed project, in a subfolder of its repo when sub is given. git runs in the repo, as the CLI runs in the user's.
function repo(t, sub = '') {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'since-')));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const root = path.join(top, sub);
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const put = (f, text = '<x/>') => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); };
  const commit = () => { git(['add', '-A']); git(['commit', '-q', '-m', 'c']); return git(['rev-parse', 'HEAD']).trim(); };
  put('sfdx-project.json', JSON.stringify({ packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
  put('checks.json', JSON.stringify({ checks: [CHECK] }));
  put('routes.json', JSON.stringify({ combinations: [ROUTE] }));
  put('.gitignore', 'ignored/\n');
  for (const n of ['Old', 'Edited', 'Staged', 'Gone', 'Moved']) put(`${RULES}${n}.validationRule-meta.xml`, `<x>${n}</x>`);
  git(['init', '-q']);
  return { top, root, git, put, commit, base: commit() };
}
async function run(r, argv) {
  const out = [];
  const code = await cli.main(argv, { log: (l) => out.push(l), warn: (l) => out.push(l), git: r.git });
  return { code, out };
}
const plans = (r, ref) => ({
  verify: () => run(r, ['verify', '--plan', '--checks', path.join(r.root, 'checks.json'), `--since=${ref}`]),
  replay: () => run(r, ['replay', '--plan', '--catalogue', path.join(r.root, 'routes.json'), `--since=${ref}`]),
});

test('changedFiles gives commits, uncommitted edits and untracked files that are not ignored, relative to the root', { timeout: 60_000 }, (t) => {
  for (const sub of ['', 'app']) {
    const r = repo(t, sub);
    assert.deepEqual(verify.changedFiles(r.base, r.root, r.git), [], 'control: nothing changed');
    r.put(`${RULES}Committed.validationRule-meta.xml`);
    r.git(['mv', path.join(r.root, `${RULES}Moved.validationRule-meta.xml`), path.join(r.root, `${RULES}New.validationRule-meta.xml`)]);
    r.commit();
    r.put(`${RULES}Staged.validationRule-meta.xml`);
    r.git(['add', '-A']);
    r.put(`${RULES}Edited.validationRule-meta.xml`);
    fs.rmSync(path.join(r.root, `${RULES}Gone.validationRule-meta.xml`));
    r.put(`${RULES}Untracked.validationRule-meta.xml`);
    r.put('ignored/x.xml');
    if (sub) fs.writeFileSync(path.join(r.top, 'beside.txt'), 'outside the project');
    const names = ['Committed', 'Edited', 'Gone', 'Moved', 'New', 'Staged', 'Untracked'];
    assert.deepEqual(verify.changedFiles(r.base, r.root, r.git).sort(), names.map((n) => `${RULES}${n}.validationRule-meta.xml`), sub || 'top');
  }
});

// git quotes a non-ASCII path without -z, and a quoted path is in no package directory.
test('changedFiles gives a non-ASCII path as it is on disk, committed, edited or untracked', { timeout: 60_000 }, (t) => {
  const r = repo(t);
  const [one, two, three] = ['Pr\u00fcfung', '\u5ba1\u6838', '\u0416'].map((n) => `${D}layouts/A__c-${n}.layout-meta.xml`);
  r.put(two);
  const base = r.commit();
  r.put(one);
  r.commit();
  r.put(two, '<y/>');
  r.put(three);
  assert.deepEqual(new Set(verify.changedFiles(base, r.root, r.git)), new Set([one, two, three]));
});

test('verify --since names a rule that is not committed, and replay --since replays for it', { timeout: 60_000 }, async (t) => {
  for (const [how, change] of [
    ['untracked', (r) => r.put(`${RULES}Fresh.validationRule-meta.xml`)],
    ['staged', (r) => { r.put(`${RULES}Fresh.validationRule-meta.xml`); r.git(['add', '-A']); }],
    ['edited', (r) => r.put(`${RULES}Edited.validationRule-meta.xml`, '<y/>')],
  ]) {
    const r = repo(t);
    const plan = plans(r, r.base);
    assert.ok((await plan.verify()).out.includes(`since ${r.base}, 0 files changed`), 'control: no change');
    assert.equal((await plan.replay()).out.at(-1), 'total 0', 'control: no change');
    change(r);
    const v = await plan.verify();
    assert.ok(v.out.includes(`objects/A__c/validationRules/${how === 'edited' ? 'Edited' : 'Fresh'} UNCOVERED`), `${how}: ${v.out.join('\n')}`);
    const p = await plan.replay();
    assert.deepEqual([p.code, p.out.at(-1)], [0, 'total 1'], `${how}: ${p.out.join('\n')}`);
  }
});

test('a --since that starts with - is bad usage in verify and replay, and git writes no file', { timeout: 60_000 }, async (t) => {
  const r = repo(t);
  for (const name of ['verify', 'replay']) {
    for (const ref of [`--output=${path.join(r.top, 'written')}`, '-p']) {
      const got = await plans(r, ref)[name]();
      assert.deepEqual([got.code, got.out[0].split('\n')[0]], [2, `--since must be a git ref, not an option: ${ref}`], `${name} ${ref}`);
      assert.match(got.out[0], new RegExp(`\nusage: sf-tester ${name} `));
      assert.deepEqual(fs.readdirSync(r.top).filter((f) => f.startsWith('written')), [], `${name} ${ref}`);
    }
  }
});

test('replay --since selects the route whose prototype changed, from the folder of the catalogue', { timeout: 60_000 }, async (t) => {
  const r = repo(t, 'app');
  const step = (file) => ({ tool: 'sf_prototype', args: { action: 'compare', path: file } });
  r.put('routes/own.json', JSON.stringify({ combinations: [{ ...ROUTE, route: [...ROUTE.route, step('../design/crew.html')] }, { ...ROUTE, id: 'other@x', route: [...ROUTE.route, step('../design/other.html')] }] }));
  r.put('design/crew.html', '<h1>Crew</h1>');
  r.put('design/other.html', '<h1>Other</h1>');
  const base = r.commit();
  const plan = () => run(r, ['replay', '--plan', '--catalogue', path.join(r.root, 'routes/own.json'), `--since=${base}`]);
  assert.equal((await plan()).out.at(-1), 'total 0', 'control: nothing changed');
  r.put('design/crew.html', '<h1>Crew list</h1>');
  const { out } = await plan();
  assert.deepEqual([out.find((l) => l.includes('catalogue 1')), out.at(-1)], ['  catalogue 1: app/design/crew.html', 'total 1'], 'the other route names another file');
  fs.rmSync(path.join(r.root, 'design/crew.html'));
  assert.equal((await plan()).out.at(-1), 'total 1', 'one that is gone changed too');
});

test('replay --since finds a prototype from the folder of the catalogue as given, through links as the replay does', { timeout: 60_000 }, async (t) => {
  const r = repo(t, 'app');
  const step = { tool: 'sf_prototype', args: { action: 'compare', path: '../design/crew.html' } };
  r.put('shared/deep/own.json', JSON.stringify({ combinations: [{ ...ROUTE, route: [...ROUTE.route, step] }] }));
  r.put('design/crew.html', '<h1>Crew</h1>');
  fs.mkdirSync(path.join(r.root, 'routes'));
  fs.symlinkSync('../shared/deep/own.json', path.join(r.root, 'routes/own.json'));
  const beside = `${r.top}-link`;
  fs.symlinkSync(r.top, beside);
  t.after(() => fs.rmSync(beside));
  const base = r.commit();
  const total = async (top) => (await run(r, ['replay', '--plan', '--catalogue', path.join(top, 'app/routes/own.json'), `--since=${base}`])).out.at(-1);
  assert.equal(await total(r.top), 'total 0', 'control: nothing changed');
  r.put('design/crew.html', '<h1>Crew list</h1>');
  assert.deepEqual([await total(r.top), await total(beside)], ['total 1', 'total 1'], 'the catalogue is a link, and so is a folder above it');
  fs.rmSync(path.join(r.root, 'design/crew.html'));
  assert.equal(await total(beside), 'total 1', 'one that is gone, through a link');
});

test('replay --since selects a route by each link on the way to its prototype, and by what the last one leads to', { timeout: 60_000 }, async (t) => {
  const r = repo(t, 'app');
  const step = { tool: 'sf_prototype', args: { action: 'compare', path: '../design/now/crew.html' } };
  r.put('routes/own.json', JSON.stringify({ combinations: [{ ...ROUTE, route: [...ROUTE.route, step] }] }));
  for (const v of ['v1', 'v2']) r.put(`design/${v}/crew-${v}.html`, `<h1>${v}</h1>`);
  const at = (p) => path.join(r.root, 'design', p);
  const link = (to, p) => { fs.rmSync(at(p), { force: true }); fs.symlinkSync(to, at(p)); };
  fs.mkdirSync(at('links'));
  link('links', 'now');
  link('../latest.html', 'links/crew.html');
  link('v1/crew-v1.html', 'latest.html');
  const base = r.commit();
  const total = async () => (await run(r, ['replay', '--plan', '--catalogue', path.join(r.root, 'routes/own.json'), `--since=${base}`])).out.at(-1);
  const back = () => r.git(['checkout', '-q', base, '--', r.root]);
  assert.equal(await total(), 'total 0', 'control: nothing changed');
  for (const [name, change, expected] of [
    ['the file that the links lead to', () => r.put('design/v1/crew-v1.html', '<h1>new</h1>'), 1], ['a file that they do not', () => r.put('design/v2/crew-v2.html', '<h1>new</h1>'), 0],
    ['the link that the step names', () => link('../v1/crew-v1.html', 'links/crew.html'), 1], ['the link after it', () => link('v2/crew-v2.html', 'latest.html'), 1],
    ['a link of its folder', () => link('links/.', 'now'), 1], ['the last file, now gone', () => fs.rmSync(at('v1/crew-v1.html')), 1],
  ]) {
    change();
    assert.equal(await total(), `total ${expected}`, name);
    back();
    assert.equal(await total(), 'total 0', `control: after ${name}`);
  }
  link('crew.html', 'links/crew.html');
  assert.equal(await total(), 'total 1', 'a link that leads to itself ends');
});
