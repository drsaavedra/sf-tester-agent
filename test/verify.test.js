'use strict';

// verify with no org: selection, the check file's rules and the report run offline; the org tests at the end need SF_TESTER_ORG.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cli = require('../src/cli');
const verify = require('../src/verify');
const { components } = require('../src/page');
const { SfUiError } = require('../src/errors');

const RULE = 'objects/SfUiProbe__c/validationRules/SfUi_Count_Not_Negative';
const LAYOUT = 'layouts/SfUiTyped__c-SF UI Typed Layout';
// Field keys any record or pageRequired check may cover, for tests about something else.
const [F_X, F_Y, F_K] = ['X', 'Y', 'K'].map((f) => `objects/SfUiProbe__c/fields/${f}__c`);
const rec = (id, covers, extra = {}) => ({ id, kind: 'record', requirement: `req ${id}`, covers, persona: { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe'] }, object: 'SfUiProbe__c',
  cases: [{ name: 'rejects', fields: { Name: 'v', Count__c: -1 }, expect: { saves: false, error: 'Count cannot be negative' } }, { name: 'accepts', fields: { Name: 'v', Count__c: 0 }, expect: { saves: true } }], ...extra });
const page = (id, covers) => ({ id, kind: 'pageRequired', covers, persona: { profile: 'Standard Platform User', permissionSets: [] }, object: 'SfUiTyped__c', recordType: 'Beta_Type', field: 'Size__c', expect: { required: true } });

// A project in a temp dir with a check file; git answers from a table of args to stdout.
function project(t, checks) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
  const file = path.join(dir, 'checks.json');
  fs.writeFileSync(file, typeof checks === 'string' ? checks : JSON.stringify({ checks }));
  return { dir, file };
}
// The changed files exist on disk unless a test means them deleted.
const touch = (dir, files) => files.forEach((f) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), '<x/>'); });
const gitOf = (changed, head = []) => (args) => {
  if (args.includes('--name-only')) return (args.includes('HEAD') && !args.some((x) => x.includes('...')) ? head : changed).join('\0');
  if (args.includes('--others')) return ''; // test/since.test.js has the untracked files, on real git
  throw new Error(`unexpected git ${args}`);
};
const D = 'force-app/main/default/';
// The default sf answers like a CLI with no job: every record case is an ERROR.
const NOJOB = async () => JSON.stringify({ status: 1, name: 'NoJob', message: 'no validate' });
// With no api of the test's own, the org holds each set the persona names as a regular one; any other read is the real one.
const API = require('../src/api');
const REGULAR = { records: [{ Id: '0PSnamed', Type: 'Regular', HasActivationRequired: false, PermissionSetGroup: null }] };
const REGULAR_SETS = { ...API, call: async (s, p, ...a) => (/FROM PermissionSet WHERE Name/.test(decodeURIComponent(p)) ? REGULAR : API.call(s, p, ...a)) };
async function run(argv, more = {}) {
  const out = [];
  const code = await cli.main(argv, { log: (l) => out.push(l), warn: (l) => out.push(l), connect: async () => ({ production: false, orgApiVersion: '68.0' }), sf: NOJOB, api: REGULAR_SETS, ...more });
  return { code, out };
}

test('an item key is the path inside its package directory, less main/default and the meta suffix', () => {
  const proj = { dirs: ['force-app', 'other/pkg'] };
  assert.equal(verify.itemOf(`${D}${RULE}.validationRule-meta.xml`, proj).key, RULE);
  assert.equal(verify.itemOf(`${D}${LAYOUT}.layout-meta.xml`, proj).key, LAYOUT);
  assert.equal(verify.itemOf(`${D}objects/SfUiProbe__c/fields/Tags__c.field-meta.xml`, proj).key, 'objects/SfUiProbe__c/fields/Tags__c');
  assert.equal(verify.itemOf(`${D}flexipages/SfUi_Dyn_Record_Page.flexipage-meta.xml`, proj).key, 'flexipages/SfUi_Dyn_Record_Page');
  assert.equal(verify.itemOf('other/pkg/layouts/A-B.layout-meta.xml', proj).key, 'layouts/A-B', 'no main/default');
  assert.equal(verify.itemOf('README.md', proj), null, 'outside a package directory');
  assert.equal(verify.itemOf(`${D}objects/SfUiProbe__c/SfUiProbe__c.object-meta.xml`, proj).type, 'objects');
});

test('verify --since maps a changed file under a package directory of . or ./ to its item', () => {
  for (const d of ['.', './']) {
    const proj = { dirs: [verify.pkgDir(d)] };
    assert.equal(verify.itemOf(`${D}${RULE}.validationRule-meta.xml`, proj)?.key, RULE, d);
    assert.equal(verify.itemOf('layouts/A-B.layout-meta.xml', proj)?.key, 'layouts/A-B', `${d}: no main/default`);
  }
  const both = { dirs: ['.', 'other/pkg'] };
  assert.equal(verify.itemOf('other/pkg/layouts/A-B.layout-meta.xml', both).key, 'layouts/A-B', 'the longer package directory wins');
});

test('verify --since matches a package directory in any case, main/default in lower case only', () => {
  const proj = { dirs: ['force-app'] };
  assert.equal(verify.itemOf('Force-App/main/default/classes/Foo.cls', proj)?.key, 'classes/Foo');
  assert.equal(verify.itemOf('Force-App/Main/Default/classes/Foo.cls', proj)?.key, 'Main/Default/classes/Foo.cls', 'no supported type');
});

test('a package directory loads as the folder on disk spells it, so a class under it stays live on a case-sensitive disk', { timeout: 30_000 }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app' }, { path: 'not-here' }] }));
  fs.mkdirSync(path.join(dir, 'Force-App/main/default/classes'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Force-App/main/default/classes/Foo.cls'), 'public class Foo { @AuraEnabled public static void a() {} }');
  caseSensitive(t);
  assert.equal(fs.existsSync(path.join(dir, 'force-app')), false, 'the disk is case-sensitive');
  const proj = verify.loadProject(path.join(dir, 'checks.json'));
  const got = verify.changes(['Force-App/main/default/classes/Foo.cls'], proj, new Set(['classes/Foo']));
  assert.equal(got.items.get('classes/Foo')?.[0].deleted, false);
  assert.deepEqual([...got.gone], []);
  assert.deepEqual(proj.dirs, ['Force-App', 'not-here'], 'a folder not on disk keeps the json spelling');
});

// Linux CI's disk on any OS: a path whose case differs from its folder's listing is not there.
function caseSensitive(t) {
  const { existsSync, statSync, readdirSync } = fs;
  const exact = (p) => {
    const full = path.resolve(String(p));
    let at = path.parse(full).root;
    for (const seg of full.split(path.sep).filter(Boolean)) {
      try { if (!readdirSync(at).includes(seg)) return false; } catch { return false; }
      at = path.join(at, seg);
    }
    return true;
  };
  const gone = (p) => Object.assign(new Error(`ENOENT: no such file or directory, '${p}'`), { code: 'ENOENT' });
  t.mock.method(fs, 'existsSync', (p) => existsSync(p) && exact(p));
  t.mock.method(fs, 'statSync', (p, ...o) => { if (!exact(p)) throw gone(p); return statSync(p, ...o); });
  t.mock.method(fs, 'readdirSync', (p, ...o) => { if (!exact(p)) throw gone(p); return readdirSync(p, ...o); });
}

test('a path segment takes the exact name over a differently cased one, for the package directory and under it', { timeout: 30_000 }, (t) => {
  const { dir, file } = project(t, []);
  touch(dir, [`${D}classes/Foo.cls`]);
  const { readdirSync } = fs;
  // A differently cased twin listed first, as a case-sensitive disk may hold one beside the exact name.
  const twins = { [dir]: 'FORCE-APP', [path.join(dir, 'force-app/main/default')]: 'CLASSES' };
  t.mock.method(fs, 'readdirSync', (p, ...o) => (twins[p] && !o.length ? [twins[p], ...readdirSync(p)] : readdirSync(p, ...o)));
  const proj = verify.loadProject(file);
  assert.deepEqual(proj.dirs, ['force-app']);
  assert.equal(verify.resolveCI({ root: dir, dirs: ['force-app'] }, 'classes/Foo.cls'), path.join(dir, D, 'classes/Foo.cls'));
});

test('sf_verify_checks\' project loads its package directories as the disk spells them, as a check file\'s does', { timeout: 30_000 }, async (t) => {
  const { dir, file } = project(t, [rec('count-rule', [RULE])]);
  const changed = [`Force-App/main/default/classes/Foo.cls`, `Force-App/main/default/${RULE}.validationRule-meta.xml`];
  touch(dir, changed);
  caseSensitive(t);
  assert.equal(fs.existsSync(path.join(dir, 'force-app')), false, 'the disk is case-sensitive');
  const plan = async (a) => { const out = []; assert.equal(await verify.main({ plan: true, since: 'main', ...a }, { git: gitOf(changed), log: (l) => out.push(l), warn: (l) => out.push(l) }), 0, out.join('\n')); return out; };
  for (const a of [{ checks: file }, { checks: [rec('count-rule', [RULE])], project: dir }]) assert.ok((await plan(a)).includes('would carry: Foo'), JSON.stringify(a));
});

test('a trigger is one item for its source and meta file, nested or not, keyed as the cascade keys it, no org', () => {
  const proj = { dirs: ['force-app'] };
  for (const f of ['triggers/T.trigger', 'triggers/T.trigger-meta.xml', 'triggers/sub/T.trigger', 'triggers/sub/T.trigger-meta.xml']) assert.equal(verify.itemOf(`${D}${f}`, proj).key, 'triggers/T', f);
});

test('a dead link under classes/ is no class file, and a link to a file still is, no org', { timeout: 30_000 }, (t) => {
  const { dir } = project(t, []);
  touch(dir, [`${D}classes/Real.cls`]);
  fs.symlinkSync(path.join(dir, 'gone.cls'), path.join(dir, D, 'classes/Dead.cls'));
  fs.symlinkSync(path.join(dir, D, 'classes/Real.cls'), path.join(dir, D, 'classes/Linked.cls'));
  const proj = { root: dir, dirs: ['force-app'] };
  assert.equal(verify.classFile(proj, 'Dead', '.cls'), null);
  assert.equal(verify.classFile(proj, 'Linked', '.cls'), path.join(dir, D, 'classes/Linked.cls'), 'control: a link to a file is kept');
});

// A temp bench key folder set as SF_TESTER_BENCH for one test.
const benchKey = (t) => {
  const key = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-key-'));
  const was = process.env.SF_TESTER_BENCH;
  process.env.SF_TESTER_BENCH = key;
  t.after(() => { if (was === undefined) delete process.env.SF_TESTER_BENCH; else process.env.SF_TESTER_BENCH = was; fs.rmSync(key, { recursive: true, force: true }); });
  return key;
};
// A branch file moved into the key and linked back, after any guard walk, so only the read sees it.
const intoKey = (key, file) => { fs.renameSync(file, path.join(key, 'answer.xml')); fs.symlinkSync(path.join(key, 'answer.xml'), file); };
// Refused as bad usage: exit 2, a line naming the linked file, and no ERROR line for the check.
const refused = (r, file) => {
  assert.equal(r.code, 2, r.out.join('\n'));
  assert.ok(r.out.some((l) => l.includes(file) && l.includes('bench key')), r.out.join('\n'));
  assert.ok(!r.out.some((l) => /^ERROR /.test(l)), r.out.join('\n'));
};

test('a project file that resolves into the bench key at read time is refused, no org', { timeout: 30_000 }, (t) => {
  const key = benchKey(t);
  const { dir } = project(t, []);
  const imp = "import go from '@salesforce/apex/Ctl.go';";
  fs.writeFileSync(path.join(key, 'answers.js'), imp);
  touch(dir, [`${D}lwc/ok/ok.js`, `${D}lwc/b/b.html`]);
  fs.writeFileSync(path.join(dir, D, 'lwc/ok/ok.js'), imp);
  // Made after any guard walk: the link into the key is seen only when verify reads it.
  fs.symlinkSync(path.join(key, 'answers.js'), path.join(dir, D, 'lwc/b/b.js'));
  const proj = { root: dir, dirs: ['force-app'] };
  assert.deepEqual(verify.apexImports(proj, 'lwc/ok'), ['Ctl'], 'control: a file outside the key is read');
  assert.throws(() => verify.apexImports(proj, 'lwc/b'), (e) => e instanceof verify.Usage && e.message.includes(path.join(dir, D, 'lwc/b/b.js')) && /bench key/.test(e.message) && !e.message.includes('answers.js'), 'the key file is not named');

  // Every other project read goes through the same helper: only the check file and sfdx-project.json, which the guard judges, read directly.
  const direct = (f) => (fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8').match(/fs\.(readFileSync|copyFileSync|cpSync|createReadStream)\(/g) ?? []).length;
  assert.deepEqual([direct('verify.js'), direct('cascade.js')], [2, 1], 'verify.js: readProject and the check file; cascade.js: readIn itself');
  // The visible, page, page's object read, class, grants, recordAccess, flowAccess (check and element), grantedBy, runAs session-set, runAs session-grant, runAs group-member, org-copy compare and sf_preflight UserEntityAccess org-lookup catches have end-to-end tests; the two matrix ones and matrix itself only this count.
  assert.equal(fs.readFileSync(path.join(__dirname, '..', 'src', 'verify.js'), 'utf8').match(/notUsage\(e\)/g)?.length, 17);
});

test('a class is one item for its source and meta file, an lwc file is its bundle, and only an Apex-calling bundle is checkable', { timeout: 30_000 }, (t) => {
  const proj = { dirs: ['force-app'] };
  for (const f of ['classes/SfUiProbeController.cls', 'classes/SfUiProbeController.cls-meta.xml']) assert.equal(verify.itemOf(`${D}${f}`, proj).key, 'classes/SfUiProbeController', f);
  const lwc = verify.itemOf(`${D}lwc/sfUiProbe/sfUiProbe.js`, proj);
  assert.deepEqual([lwc.key, lwc.type], ['lwc/sfUiProbe', 'lwc']);
  for (const f of ['classes/services/Foo.cls', 'classes/services/Foo.cls-meta.xml']) assert.equal(verify.itemOf(`${D}${f}`, proj).key, 'classes/services/Foo', f);
  assert.equal(verify.itemOf(`${D}lwc/sfUiProbe/__tests__/a.test.js`, proj).key, 'lwc/sfUiProbe');
  const { dir } = project(t, []);
  touch(dir, [`${D}lwc/plain/plain.js`, `${D}lwc/plain/plain.html`]);
  fs.writeFileSync(path.join(dir, D, 'lwc/plain/plain.js'), "import { LightningElement } from 'lwc';");
  touch(dir, [`${D}lwc/calls/calls.js`, `${D}lwc/calls/calls.html`, `${D}classes/A.cls`]);
  touch(dir, [`${D}classes/Plain.cls`, `${D}classes/Plain.cls-meta.xml`]);
  fs.writeFileSync(path.join(dir, D, 'classes/Plain.cls'), 'public class Plain { public static void go() {} }');
  fs.writeFileSync(path.join(dir, D, 'classes/A.cls'), 'public class A { @auraenabled public static void go() {} }');
  fs.writeFileSync(path.join(dir, D, 'lwc/calls/calls.js'), "import go from '@salesforce/apex/A.go';");
  const p = { root: dir, dirs: ['force-app'] };
  touch(dir, [`${D}lwc/jsconfig.json`]);
  const loose = verify.changes([`${D}lwc/jsconfig.json`, `${D}lwc/.eslintrc.json`], p, new Set());
  assert.deepEqual([[...loose.items.keys()], loose.other.sort()], [[], ['lwc/.eslintrc.json', 'lwc/jsconfig.json']], 'a loose file under lwc/ is not a bundle: not checkable, no crash');
  const got = verify.changes([`${D}lwc/plain/plain.js`, `${D}lwc/calls/calls.css`, `${D}classes/A.cls`, `${D}classes/Plain.cls-meta.xml`, `${D}permissionsets/S.permissionset-meta.xml`, `${D}lwc/gone/gone.js`, `${D}lwc/ui/ui.js`], p, new Set(['lwc/gone']));
  assert.deepEqual([...got.items.keys()].sort(), ['classes/A', 'lwc/calls', 'lwc/gone', 'permissionsets/S'], 'a deleted bundle a check covers is an item, so its checks fail');
  assert.deepEqual(got.other.sort(), ['classes/Plain', 'lwc/plain', 'lwc/ui'], 'no Apex import, no @AuraEnabled, or deleted and uncovered: not checkable yet');
  assert.ok(got.items.get('lwc/calls').every((x) => !x.deleted), 'one deleted file does not delete the bundle');
  assert.deepEqual([...got.gone].sort(), ['lwc/gone', 'permissionsets/S'], 'changes() returns the gone keys (S is not on disk)');
  assert.deepEqual([...verify.changes([`${D}lwc/gone/gone.js`], p).other], ['lwc/gone'], 'covers defaults to none');
  const own = verify.changes([`${D}lwc/gone/gone.js`, `${D}classes/Old.cls`], p, new Set(['lwc/gone']));
  assert.deepEqual([[...own.items.keys()], own.other], [['lwc/gone'], ['classes/Old']], 'a deleted class no check covers is not checkable');
});

test('BAD_CHECK names the check and the reason, exit 2, for each rule', { timeout: 30_000 }, async (t) => {
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  assert.match(bad({ ...rec('a', [F_X]), kind: 'nope' }), /^a: unknown kind/);
  assert.match(bad({ ...rec('a', [F_X]), id: '' }), /no id/);
  assert.match(bad({ ...rec('a', [F_X]), persona: undefined }), /no persona/);
  assert.match(bad({ ...rec('a', [F_X]), object: undefined }), /no object/);
  assert.match(bad({ ...rec('a', []) }), /no covers/);
  assert.match(verify.badChecks({ checks: [rec('a', [F_X]), rec('a', [F_Y])] })[0], /^a: duplicate id/);
  const one = (saves) => rec('a', [F_X]).cases.filter((c) => c.expect.saves === saves);
  assert.match(bad(rec('a', [F_X], { cases: one(true) })), /case that saves and a case that does not/);
  assert.match(bad(rec('a', [F_X], { cases: one(false) })), /case that saves and a case that does not/);
  assert.match(bad({ ...page('p', [F_X]), field: undefined }), /field must be a plain API name/);
  assert.match(bad({ ...page('p', [F_X]), field: "A' OR Id != '" }), /^p: field must be a plain API name/);
  assert.match(bad({ ...page('p', [F_X]), field: '../x' }), /field must be a plain API name/);
  assert.match(bad({ ...page('p', [F_X]), expect: { required: 'yes' } }), /expect.required/);
  assert.match(bad(rec('a', [F_X], { cases: [...rec('a', [F_X]).cases, { name: 'd', fields: { Due__c: { date: '31/01/2026' } }, expect: { saves: true } }] })), /bad field Due__c/, 'a date needs { date }');
  const noText = rec('a', [F_X]);
  delete noText.cases[0].expect.error;
  assert.match(bad(noText), /^a: case "rejects": a case that does not save needs expect.error/);
  assert.deepEqual(verify.badChecks({ checks: [rec('a', [F_X]), page('p', [F_Y])] }), []);
  const { file } = project(t, [rec('a', [F_X], { cases: one(true) })]);
  const r = await run(['verify', '--org', 'o', '--checks', file]);
  assert.equal(r.code, 2);
  assert.match(r.out[0], /^BAD_CHECK a: /);
});

test('BAD_CHECK for a check id verify keeps for its own rows', () => {
  for (const id of ['carried', 'cascade']) assert.deepEqual(verify.badChecks({ checks: [rec(id, [RULE])] }), [`${id}: the id ${id} is reserved for verify's own rows`], id);
  assert.deepEqual(verify.badChecks({ checks: [rec('Carried-rule', [RULE])] }), [], 'control: another id');
});

test('BAD_CHECK for a cover key of a type the kind cannot test', () => {
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  assert.match(bad(rec('a', [RULE, 'permissionsets/X'])), /^a: a record check cannot cover permissionsets\/X; it covers fields, validationRules$/);
  assert.match(bad(page('p', [LAYOUT, 'classes/C'])), /^p: a pageRequired check cannot cover classes\/C/);
  assert.match(bad(klass('k', { covers: ['classes/SfUiProbeController', F_X, 'objects/SfUiProbe__c'] })), /^k: a classAccess check cannot cover objects\/SfUiProbe__c\/fields\/X__c, objects\/SfUiProbe__c;/);
  assert.match(bad(rec('a', ['x'])), /cannot cover x;/, 'a key with no type folder');
  assert.deepEqual(verify.badChecks({ checks: [rec('a', [RULE, F_X]), page('p', [LAYOUT, 'flexipages/F', F_X, 'permissionsets/S']), klass('k', { covers: ['classes/C', 'permissionsets/S', 'lwc/b'] })] }), [], 'each allowed type passes');
});

test('BAD_CHECK for a cover key with no name, of every type, no org', () => {
  const flow = (covers) => ({ id: 'f', kind: 'flow', requirement: 'req f', covers, persona: { profile: 'Standard Platform User', permissionSets: [] }, flow: 'F' });
  const cases = [
    [page('p', ['layouts/']), 'layouts/'], [page('p', ['flexipages/']), 'flexipages/'], [page('p', ['permissionsets/']), 'permissionsets/'],
    [page('p', ['permissionsets']), 'permissionsets'], [page('p', ['objects/SfUiTyped__c/fields/']), 'objects/SfUiTyped__c/fields/'],
    [page('p', ['objects/SfUiTyped__c/fields']), 'objects/SfUiTyped__c/fields'], [page('p', ['objects//fields/Size__c']), 'objects//fields/Size__c'],
    [rec('a', ['objects/SfUiProbe__c/validationRules/']), 'objects/SfUiProbe__c/validationRules/'],
    [klass('k', { covers: ['classes/SfUiProbeController', 'lwc/'] }), 'lwc/'], [flow(['flows/']), 'flows/'],
  ];
  for (const [c, key] of cases) assert.deepEqual(verify.badChecks({ checks: [c] }), [`${c.id}: ${key}: a cover key must end in the name of an item`], key);
  assert.deepEqual(verify.badChecks({ checks: [page('p', [LAYOUT, 'flexipages/F', 'permissionsets/S', 'objects/SfUiTyped__c/fields/Size__c'])] }), [], 'control: named keys');
});

test('usage: no check file, no org, a bad ref and a production org all exit 2', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [rec('a', [RULE])]);
  assert.equal((await run(['verify', '--org', 'o'])).code, 2);
  assert.equal((await run(['verify', '--checks', file])).code, 2);
  assert.equal((await run(['verify', '--org', 'o', '--checks', file, '--only', '('])).code, 2);
  const ref = await run(['verify', '--org', 'o', '--checks', file, '--since', 'nope'], { git: () => { throw Object.assign(new Error('x'), { stderr: 'fatal: bad revision' }); } });
  assert.equal(ref.code, 2);
  assert.match(ref.out[0], /bad revision/);
  const prod = await run(['verify', '--org', 'o', '--checks', file], { connect: async () => ({ production: true }), sf: async () => assert.fail('ran on production') });
  assert.equal(prod.code, 2);
  assert.match(prod.out[0], /^o is a production org: verify runs on a scratch org, a sandbox, a trial or a Developer Edition org\n/);
  const noAuth = await run(['verify', '--org', 'o', '--checks', file], { connect: async () => { throw Object.assign(new Error('no auth'), { code: 'NO_AUTH' }); } });
  assert.equal(noAuth.code, 2);
  const unread = await run(['verify', '--org', 'o', '--checks', file], { connect: async () => { throw new SfUiError('API_ERROR', '/services/data/ listed no API version'); } });
  assert.equal(unread.code, 2);
  assert.match(unread.out[0], /^o could not be read: .*listed no API version/);
  assert.ok(!unread.out.join('\n').includes('usage:'), 'an org fault is not a usage error');
});

test('an apex check below API 67.0 exits 2 before any deploy; a record check still runs there', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [apex('probe-ping'), rec('a', [RULE])]);
  const old = await run(['verify', '--org', 'o', '--checks', file], { connect: async () => ({ production: false, orgApiVersion: '66.0' }), sf: async () => assert.fail('ran below 67.0') });
  assert.equal(old.code, 2, old.out.join('\n'));
  assert.match(old.out.join('\n'), /^o reports API 66\.0: apex checks need 67\.0 or later/m);
  let ran = false;
  const recOnly = project(t, [rec('a', [RULE])]);
  await run(['verify', '--org', 'o', '--checks', recOnly.file], { connect: async () => ({ production: false, orgApiVersion: '66.0' }), sf: async () => { ran = true; return NOJOB(); } });
  assert.ok(ran, 'a record check deploys on a 66.0 org');
  ran = false;
  await run(['verify', '--org', 'o', '--checks', file, '--only', '^a$'], { connect: async () => ({ production: false, orgApiVersion: '66.0' }), sf: async () => { ran = true; return NOJOB(); } });
  assert.ok(ran, '--only leaving the apex check out runs the record check');
});

test('defaultConnect takes the last version /services/data/ lists, keeps the pinned version for reads and keeps the skew', { timeout: 30_000 }, async (t) => {
  const session = require('../src/session');
  const asked = [];
  t.mock.method(session, 'fromAlias', async () => ({ instanceUrl: 'https://x', accessToken: 't', username: 'u@o' }));
  t.mock.method(session, 'aliasUsername', async () => assert.fail('a second alias lookup'));
  t.mock.method(globalThis, 'fetch', async (url) => { asked.push(url); return { ok: true, headers: new Headers({ date: new Date().toUTCString() }), json: async () => [{ version: '20.0' }, { version: '67.0' }, { version: '68.0' }] }; });
  const api = { PINNED_VERSION: '60.0', call: async (s) => { asked.push(`query at ${s.apiVersion}`); return { records: [{ IsSandbox: true }] }; } };
  const s = await verify.defaultConnect('o', api);
  assert.deepEqual([s.orgApiVersion, s.apiVersion, s.production, s.username], ['68.0', '60.0', false, 'u@o']);
  assert.equal(typeof s.serverSkewMs, 'number', 'the skew the version read measures stays on s');
  assert.deepEqual(asked.sort(), ['https://x/services/data/', 'query at 60.0', 'query at 60.0', 'query at 60.0'], 'the version, the Organization row, its namespace and the user\'s View All Data');
  assert.equal(s.viewAllData, null, 'a row with no PermissionsViewAllData stops nothing');
});

test('defaultConnect reads the alias\'s user\'s own View All Data; a failed read is null', { timeout: 30_000 }, async (t) => {
  const session = require('../src/session');
  t.mock.method(session, 'fromAlias', async () => ({ instanceUrl: 'https://x', accessToken: 't', username: 'p@o' }));
  t.mock.method(session, 'latestVersion', async () => '68.0');
  const answer = (upa) => ({ PINNED_VERSION: '60.0', call: async (s, p) => {
    if (!decodeURIComponent(p).includes('FROM UserPermissionAccess')) return { records: [{ IsSandbox: true }] };
    if (upa instanceof Error) throw upa;
    return { records: [{ PermissionsViewAllData: upa }] };
  } });
  assert.equal((await verify.defaultConnect('o', answer(false))).viewAllData, false);
  assert.equal((await verify.defaultConnect('o', answer(true))).viewAllData, true);
  assert.equal((await verify.defaultConnect('o', answer(new Error('INVALID_TYPE')))).viewAllData, null);
});

test('through defaultConnect, an org answering /services/data/ with no JSON exits 2 and deploys nothing', { timeout: 30_000 }, async (t) => {
  const session = require('../src/session');
  const { file } = project(t, [rec('a', [RULE])]);
  t.mock.method(session, 'fromAlias', async () => ({ instanceUrl: 'https://x', accessToken: 't' }));
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => { throw new SyntaxError('Unexpected token <'); } }));
  const api = { PINNED_VERSION: '60.0', call: async () => ({ records: [{ IsSandbox: true }] }) };
  const r = await run(['verify', '--org', 'o', '--checks', file], { connect: undefined, api, sf: async () => assert.fail('deployed') });
  assert.equal(r.code, 2, r.out.join('\n'));
  assert.match(r.out[0], /^o could not be read: API_ERROR: \/services\/data\/ answered 200, not JSON/);
});

test('defaultConnect is an API_ERROR, not a TypeError, when the Organization query returns no row', { timeout: 30_000 }, async (t) => {
  const session = require('../src/session');
  t.mock.method(session, 'fromAlias', async () => ({ instanceUrl: 'https://x', accessToken: 't' }));
  t.mock.method(session, 'latestVersion', async () => '68.0');
  for (const answer of [null, { records: [] }]) {
    await assert.rejects(verify.defaultConnect('o', { PINNED_VERSION: '60.0', call: async () => answer }), { code: 'API_ERROR' }, JSON.stringify(answer));
  }
});

// The org's own test class as a namespaced org logs it: acme.SfTesterVerifyTest.c0_0 and its constructor.
const NSLOG = [fs.readFileSync(path.join(__dirname, 'cascade-samples', 'trigger-rule-flow.log'), 'utf8').replaceAll('S4Cas_ProbeTest.fires', 'SfTesterVerifyTest.c0_0'), fs.readFileSync(path.join(__dirname, 'cascade-samples', 'control.log'), 'utf8').replaceAll('S4Cas_ProbeTest.control', 'SfTesterVerifyTest.c0_1')].join('\n').replaceAll('S4Cas_ProbeTest', 'SfTesterVerifyTest').replaceAll('|SfTesterVerifyTest.', '|acme.SfTesterVerifyTest.');
test('a project with no namespace on a namespaced org drops its own test class, no org', { timeout: 30_000 }, async (t) => {
  const session = require('../src/session');
  t.mock.method(session, 'fromAlias', async () => ({ instanceUrl: 'https://x', accessToken: 't' }));
  t.mock.method(session, 'latestVersion', async () => '68.0');
  const withLog = JSON.parse(REPORT);
  withLog.result.debugLog = NSLOG;
  const ran = async (prefix) => {
    const { file } = project(t, [rec('count-rule', [RULE])]);
    const api = { PINNED_VERSION: '60.0', call: async (s, p) => {
      if (/FROM PermissionSet WHERE Name/.test(decodeURIComponent(p))) return REGULAR;
      if (!decodeURIComponent(p).includes('NamespacePrefix')) return { records: [{ IsSandbox: true }] };
      if (prefix instanceof Error) throw prefix;
      return { records: [{ NamespacePrefix: prefix }] };
    } };
    const r = await run(['verify', '--org', 'o', '--checks', file], { connect: undefined, api, sf: async (args) => (args[2] === 'validate' ? OK_ENVELOPE : JSON.stringify(withLog)) });
    return r.out[r.out.findIndex((l) => l.startsWith('PASS count-rule rejects')) + 1] ?? r.out.join('\n');
  };
  const own = /class [^;]*\bacme\.SfTesterVerifyTest\b/;
  assert.doesNotMatch(await ran('acme'), own, 'the org\'s namespace drops its own test class');
  assert.match(await ran('acme'), /^ {2}RAN .*class S4Cas_Tally$/, 'the class it called still shows');
  // Control: an org with no namespace, or a read that fails, keeps it, as step 8 does.
  assert.match(await ran(null), own);
  assert.match(await ran(new Error('INVALID_FIELD')), own, 'a failed read leaves ns null and verify runs');
});

test('latestVersion is an API_ERROR, not a TypeError, when /services/data/ lists no version', { timeout: 30_000 }, async (t) => {
  const session = require('../src/session');
  for (const body of [[], {}, [{}], undefined, 'not json']) {
    t.mock.method(globalThis, 'fetch', async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => { if (body === 'not json') throw new SyntaxError('Unexpected end of JSON input'); return body; } }));
    await assert.rejects(session.latestVersion({ instanceUrl: 'https://x', accessToken: 't' }), { code: 'API_ERROR' }, JSON.stringify(body));
    t.mock.restoreAll();
  }
});

test('--plan lists each changed item with the checks that cover it, or UNCOVERED, and runs nothing', { timeout: 30_000 }, async (t) => {
  const { dir, file } = project(t, [rec('count-rule', [RULE]), page('size', [LAYOUT])]);
  const git = gitOf([`${D}${RULE}.validationRule-meta.xml`, `${D}objects/SfUiProbe__c/validationRules/SfUi_Other.validationRule-meta.xml`, `${D}objects/SfUiProbe__c/SfUiProbe__c.object-meta.xml`, 'README.md']);
  const r = await run(['verify', '--plan', '--checks', file, '--since', 'main'], { git });
  assert.equal(r.code, 0);
  assert.deepEqual(r.out.slice(1), [`not checkable yet: objects/SfUiProbe__c/SfUiProbe__c`, `${RULE} count-rule`, 'objects/SfUiProbe__c/validationRules/SfUi_Other UNCOVERED', 'would run: count-rule']);
  assert.ok(dir);
});

test('--since runs the checks a changed item reaches; an uncovered item is red; the last line counts', { timeout: 30_000 }, async (t) => {
  const { dir, file } = project(t, [rec('count-rule', [RULE]), rec('other', ['objects/SfUiProbe__c/validationRules/SfUi_Due_Not_Before_2000'])]);
  touch(dir, [`${D}${RULE}.validationRule-meta.xml`, `${D}objects/SfUiProbe__c/fields/Gone__c.field-meta.xml`]);
  const git = gitOf([`${D}${RULE}.validationRule-meta.xml`], [`${D}objects/SfUiProbe__c/fields/Gone__c.field-meta.xml`]);
  const r = await run(['verify', '--org', 'o', '--checks', file, '--since', 'main'], { git });
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('UNCOVERED objects/SfUiProbe__c/fields/Gone__c'));
  assert.ok(r.out.some((l) => l.startsWith('ERROR count-rule rejects')), 'a selected check reached its runner, the other did not');
  assert.ok(!r.out.some((l) => /other/.test(l)));
  assert.equal(r.out.at(-1), 'changed 2, covered 1, uncovered 1, ran 2, passed 0, failed 0, errors 2');
});

test('nothing ran is never green; a change with no supported item is', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [rec('count-rule', [RULE])]);
  const none = await run(['verify', '--org', 'o', '--checks', project(t, []).file]);
  assert.equal(none.code, 2);
  assert.match(none.out.at(-1), /^no check ran/);
  const git = gitOf([`${D}triggers/T.trigger-meta.xml`]);
  const green = await run(['verify', '--org', 'o', '--checks', file, '--since', 'main'], { git });
  assert.equal(green.code, 0);
  assert.ok(green.out.includes('no checkable change since main'));
  assert.ok(green.out.includes('not checkable yet: triggers/T'));
});

test('--only narrows what runs, not what counts as covered; --junit writes UNCOVERED as a failed case', { timeout: 30_000 }, async (t) => {
  const { dir, file } = project(t, [rec('count-rule', [RULE]), rec('other', [RULE])]);
  const out = path.join(dir, 'v.xml');
  touch(dir, [`${D}${RULE}.validationRule-meta.xml`, `${D}objects/SfUiProbe__c/fields/Gone__c.field-meta.xml`]);
  const git = gitOf([`${D}${RULE}.validationRule-meta.xml`, `${D}objects/SfUiProbe__c/fields/Gone__c.field-meta.xml`]);
  const r = await run(['verify', '--org', 'o', '--checks', file, '--since', 'main', '--only', '^other$', '--junit', out], { git });
  assert.match(r.out.at(-1), /^changed 2, covered 1, uncovered 1, ran 2/);
  const xml = fs.readFileSync(out, 'utf8');
  assert.match(xml, /name="uncovered\/objects\/SfUiProbe__c\/fields\/Gone__c"[^>]*><failure message="UNCOVERED"/);
  assert.match(xml, /<testsuite name="sf-tester verify" tests="3" failures="1" errors="2"/);
  assert.match(xml, /<testcase classname="sf-tester.verify" name="other\/rejects" time="0.000"><error message="NoJob: no validate"\/>/);
  assert.match(xml, /name="other\/accepts"/, 'each error case has its own name');
});

test('a profile in the diff prints the layout-assignment limit once', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [rec('count-rule', [RULE])]);
  const r = await run(['verify', '--plan', '--checks', file, '--since', 'main'], { git: gitOf([`${D}profiles/A.profile-meta.xml`, `${D}profiles/B.profile-meta.xml`]) });
  assert.equal(r.out.filter((l) => /layoutAssignments/.test(l)).length, 1);
  assert.ok(r.out.some((l) => /class access are read from the org.*classAccesses/.test(l)), r.out.join('\n'));
});

// ---- record checks: the generated Apex, the payload, the validate and its report ----
const sample = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'verify-samples', name), 'utf8'));
const THREE = rec('count-rule', [RULE], { cases: [
  { name: 'rejects negative', fields: { Name: 'v', Count__c: -1 }, expect: { saves: false, error: 'Count cannot be negative' } },
  { name: 'accepts zero', fields: { Name: 'v', Count__c: 0 }, expect: { saves: true } },
  { name: 'wrong expectation', fields: { Name: 'v', Count__c: -1 }, expect: { saves: true } }] });
// The sample report's real method names, renamed to the generated c0_0, c0_1, c0_2.
const REPORT = JSON.stringify(sample('validate-report.json')).replace('ruleRejectsNegative', 'c0_0').replace('ruleAcceptsZero', 'c0_1').replace('controlMustGoRed', 'c0_2').replace(/VerifyProbeE1Test/g, 'SfTesterVerifyTest');
const OK_ENVELOPE = JSON.stringify({ status: 0, result: { id: '0Af9H000009Y79xSAC' } });

test('the generator emits a method per case with the persona, the put, the insert as it and the asserts', () => {
  const { apex, methods } = verify.generate([{ ...THREE, persona: { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe'] } }]);
  assert.deepEqual([...methods.keys()], ['c0_0', 'c0_1', 'c0_2']);
  assert.deepEqual(methods.get('c0_1'), { check: 'count-rule', name: 'accepts zero' });
  assert.match(apex, /@IsTest static void c0_0\(\) \{\n        User u = persona\('Standard Platform User', new List<String>\{'SfUi_Probe'\}\);/);
  assert.match(apex, /rec\.put\('Count__c', -1\);/);
  assert.match(apex, /System\.runAs\(u\) \{ res = Database\.insert\(rec, false, AccessLevel\.USER_MODE\); \}/);
  assert.match(apex, /e\.getMessage\(\)\.equals\('Count cannot be negative'\)/);
  assert.match(apex, /System\.assert\(res\.isSuccess\(\), 'expected a save, got: ' \+ msgs\);/);
  // Each error is its message quoted once, then its code and its fields unless the message names them already,
  // joined by ' | ' with none after the last: "Required fields are missing: [Name]" (REQUIRED_FIELD_MISSING).
  assert.ok(apex.includes(`        List<String> errs = new List<String>();
        for (Database.Error e : res.getErrors()) {
            String f = e.getFields().isEmpty() ? '' : '[' + String.join(e.getFields(), ', ') + ']';
            errs.add('"' + e.getMessage() + '" (' + String.valueOf(e.getStatusCode()) + (f == '' || e.getMessage().contains(f) ? '' : ' ' + f) + ')');
        }
        String msgs = String.join(errs, ' | ');
`), apex);
  assert.ok(apex.includes(`System.assert(hit, 'expected the error "' + 'Count cannot be negative' + '", got: ' + msgs);`), apex);
  assert.match(apex, /System\.runAs\(new User\(Id = UserInfo\.getUserId\(\)\)\) \{\n            try \{ insert as system usr; \} catch \(DmlException e\) \{ System\.assert\(false, 'SETUP: '/);
});

test('persona() setup runs every query and insert in system mode, as the class deploys at the org\'s version', () => {
  const { apex } = verify.generate([rec('g', [F_K], { persona: { profile: 'P', permissionSets: ['Plain'] } })]);
  const setup = apex.slice(apex.indexOf('static User persona('), apex.indexOf('return usr;'));
  const inline = setup.match(/\[SELECT[^\]]*\]/g) || [];
  const dynamic = setup.match(/Database\.query\(.*?\)(?=;|\.isEmpty)/g) || [];
  const dml = setup.match(/\binsert\b[^;]*;/g) || [];
  assert.deepEqual([inline.length, dynamic.length, dml.length], [4, 2, 2], 'denominator: every statement was found');
  assert.ok(inline.every((q) => q.includes('WITH SYSTEM_MODE')), inline.join('\n'));
  assert.ok(dynamic.every((q) => q.endsWith('AccessLevel.SYSTEM_MODE)')), dynamic.join('\n'));
  assert.ok(dml.every((d) => d.startsWith('insert as system ')), dml.join('\n'));
});

test('the generator escapes a quote and a newline, and types a date, a datetime, a boolean and a null', () => {
  const c = rec('x', [F_K], { cases: [{ name: 'q', fields: { Name: "it's\nhere\\", Due__c: { date: '2026-01-31' }, At__c: { datetime: '2026-01-31T10:00:00Z' }, Done__c: true, Detail__c: null }, expect: { saves: true } },
    { name: 'r', fields: {}, expect: { saves: false, error: 'No' } }], persona: { profile: "O'Brien", permissionSets: [] } });
  const { apex } = verify.generate([c]);
  assert.match(apex, /rec\.put\('Name', 'it\\'s\\nhere\\\\'\);/);
  assert.match(apex, /Date\.valueOf\('2026-01-31'\)/);
  assert.match(apex, /JSON\.deserialize\('"2026-01-31T10:00:00Z"', Datetime\.class\)/);
  assert.match(apex, /rec\.put\('Done__c', true\);/);
  assert.match(apex, /rec\.put\('Detail__c', null\);/);
  assert.match(apex, /persona\('O\\'Brien', new List<String>\{\}\)/);
});

test('a permission set name is a set first, else a group, else a named failure; a group assigns by PermissionSetGroupId', () => {
  const { apex } = verify.generate([rec('g', [F_K], { persona: { profile: 'P', permissionSets: ['ns__Grp', 'Plain'] } })]);
  // A null prefix for an unprefixed name, or null or the project's own, the unprefixed row first, as the JS lookups do.
  assert.ok(apex.includes("String projNs = null;"));
  assert.ok(apex.includes("String nsFilter = ns != null ? ' AND NamespacePrefix = :ns' : projNs == null ? ' AND NamespacePrefix = null' : ' AND (NamespacePrefix = null OR NamespacePrefix = :projNs)';"));
  assert.ok(verify.generate([rec('g', [F_K])], "o'ns").apex.includes("String projNs = 'o\\'ns';"), 'the project namespace is passed in, escaped');
  // A group's own set has the group's name, and Type Group or, session-based, Session: the set lookup skips both by PermissionSetGroupId.
  assert.ok(apex.includes("'SELECT Id FROM PermissionSet WHERE Name = :nm' + nsFilter + ' AND IsOwnedByProfile = false AND PermissionSetGroupId = null ORDER BY NamespacePrefix NULLS FIRST LIMIT 1'"));
  assert.ok(apex.includes("'SELECT Id FROM PermissionSetGroup WHERE DeveloperName = :nm' + nsFilter + ' ORDER BY NamespacePrefix NULLS FIRST LIMIT 1'"));
  assert.doesNotMatch(apex, /NamespacePrefix = :ns AND/);
  assert.match(apex, /PermissionSetGroupId = groups\[0\]\.Id/);
  assert.match(apex, /new List<String>\{'ns__Grp', 'Plain'\}/);
  assert.match(apex, /'SETUP: permission set or group not found: ' \+ full/);
});

function selecting(t, extra = {}) {
  const { dir, file } = project(t, extra.checks || [THREE]);
  const seen = [];
  const sf = async (args, { cwd }) => {
    seen.push({ args, cwd, files: fs.existsSync(cwd) ? fs.readdirSync(path.join(cwd, 'force-app/main/default'), { recursive: true }).sort() : [] });
    return (extra.answers || [OK_ENVELOPE, REPORT])[seen.length - 1];
  };
  return { dir, file, seen, sf };
}

// A change to ranlog.VALIDATE reaches the sf route; cascade-log.test.js checks the SOAP route through --cascade.
test('the sf route takes the test level and time limit from VALIDATE', { timeout: 30_000 }, async (t) => {
  const ranlog = require('../src/cascade-log');
  const was = { ...ranlog.VALIDATE };
  t.after(() => Object.assign(ranlog.VALIDATE, was));
  Object.assign(ranlog.VALIDATE, { testLevel: 'RunLocalTests', minutes: 1 });
  const { file, seen, sf } = selecting(t);
  await run(['verify', '--org', 'o', '--checks', file], { sf });
  const a = seen[0].args;
  assert.deepEqual([a[a.indexOf('--test-level') + 1], a[a.indexOf('--wait') + 1]], ['RunLocalTests', '1']);
});

test('a validate report maps each method: pass, fail with its message, and a method in neither is ERROR', { timeout: 30_000 }, async (t) => {
  const { file, seen, sf } = selecting(t);
  const r = await run(['verify', '--org', 'o', '--checks', file], { sf });
  assert.deepEqual(r.out.slice(0, 3), ['PASS count-rule rejects negative (not checked: Apex class access, the page layer, real records and their sharing, a real user\'s role and groups) [verified]', 'PASS count-rule accepts zero (not checked: Apex class access, the page layer, real records and their sharing, a real user\'s role and groups) [verified]', 'FAIL count-rule wrong expectation E1 CONTROL: Count cannot be negative [verified] (requirement: req count-rule)']);
  assert.equal(r.out.at(-1), 'changed 0, covered 0, uncovered 0, ran 3, passed 2, failed 1');
  assert.equal(r.code, 1);
  assert.deepEqual(seen[0].args, ['project', 'deploy', 'validate', '--source-dir', 'force-app', '--test-level', 'RunSpecifiedTests', '--tests', 'SfTesterVerifyTest', '-o', 'o', '--wait', '30', '--json']);
  assert.deepEqual(seen[1].args, ['project', 'deploy', 'report', '--job-id', '0Af9H000009Y79xSAC', '-o', 'o', '--json']);
  assert.equal(fs.existsSync(seen[0].cwd), false, 'the temp project is removed');
  const missing = selecting(t, { answers: [OK_ENVELOPE, REPORT.replace('"c0_1"', '"c0_9"')] });
  const m = await run(['verify', '--org', 'o', '--checks', missing.file], { sf: missing.sf });
  assert.ok(m.out.some((l) => l.startsWith('ERROR count-rule accepts zero no result for c0_1')), m.out.join('\n'));
  assert.match(m.out.at(-1), /passed 1, failed 1, errors 1$/);
});

test('a succeeded validate that prints its test results is not read again; any other answer still is', { timeout: 30_000 }, async (t) => {
  const ok = { id: '0Af9H000009Y79xSAC', done: true, status: 'Succeeded', details: { runTestResult: { numTestsRun: '3', successes: ['c0_0', 'c0_1', 'c0_2'].map((methodName) => ({ name: 'SfTesterVerifyTest', methodName })) } } };
  const calls = async (env) => {
    const { file, seen, sf } = selecting(t, { answers: [JSON.stringify(env), REPORT] });
    const r = await run(['verify', '--org', 'o', '--checks', file], { sf });
    return [seen.map((x) => x.args[2]), r.code];
  };
  assert.deepEqual(await calls({ status: 0, result: ok }), [['validate'], 0]);
  // REPORT holds a failure, so each of these exits 1 only when the report was read.
  for (const [why, env] of Object.entries({
    'a failed exit': { status: 1, result: ok },
    'not done': { status: 0, result: { ...ok, done: false } },
    'not Succeeded': { status: 0, result: { ...ok, status: 'Failed' } },
    'no test result': { status: 0, result: { ...ok, details: {} } },
    'only the id': { status: 1, data: { deployId: ok.id } },
  })) assert.deepEqual(await calls(env), [['validate', 'report'], 1], why);
});

test('a run prints its time per stage before the counts, and splits the validate by the deploy result\'s own dates', { timeout: 30_000 }, async (t) => {
  const dated = JSON.parse(REPORT);
  Object.assign(dated.result, { createdDate: '2026-11-25T00:00:00.000Z', startDate: '2026-11-25T00:00:02.000Z', completedDate: '2026-11-25T00:00:09.000Z' });
  dated.result.details.runTestResult.totalTime = '4000.0';
  const { file, sf } = selecting(t, { answers: [OK_ENVELOPE, JSON.stringify(dated)] });
  const r = await run(['verify', '--org', 'o', '--checks', file], { sf });
  assert.match(r.out.at(-2), /^time: connect \d+ ms, generate \d+ ms, validate \d+ ms \(queue 2000 ms, deploy 3000 ms, tests 4000 ms\), report \d+ ms, total \d+ ms$/);
  assert.match(r.out.at(-1), /^changed 0, /, 'the counts stay the last line');
  // A report with no dates prints the validate with no split.
  const plain = selecting(t);
  const p = await run(['verify', '--org', 'o', '--checks', plain.file], { sf: plain.sf });
  assert.match(p.out.at(-2), /^time: connect \d+ ms, generate \d+ ms, validate \d+ ms, report \d+ ms, total \d+ ms$/);
  // A junit path that cannot be written throws, after the time and the counts.
  const bad = selecting(t);
  const out = [];
  await assert.rejects(cli.main(['verify', '--org', 'o', '--checks', bad.file, '--junit', path.join(bad.dir, 'no-such-dir', 'x.xml')], { log: (l) => out.push(l), warn: (l) => out.push(l), connect: async () => ({ production: false, orgApiVersion: '68.0' }), sf: bad.sf }), /ENOENT/);
  assert.deepEqual([/^time: /.test(out.at(-2)), /^changed 0, /.test(out.at(-1))], [true, true], out.join('\n'));
  // With --since, the diff has a stage of its own.
  const since = selecting(t);
  touch(since.dir, [`${D}${RULE}.validationRule-meta.xml`]);
  const d = await run(['verify', '--org', 'o', '--checks', since.file, '--since', 'main'], { sf: since.sf, git: gitOf([`${D}${RULE}.validationRule-meta.xml`]) });
  assert.match(d.out.at(-2), /^time: connect \d+ ms, diff \d+ ms, generate \d+ ms, /, d.out.join('\n'));
});

test('a compile error or refused metadata makes every record case ERROR with the problem; an envelope with no job id too', { timeout: 30_000 }, async (t) => {
  const failed = sample('validate-report.json');
  failed.result.details = { componentFailures: [{ fullName: 'SfTesterVerifyTest', problem: 'Invalid type: Schema.Nope (33:25)' }] };
  const a = selecting(t, { answers: [JSON.stringify(sample('validate-compile-error.json')), JSON.stringify(failed)] });
  const r = await run(['verify', '--org', 'o', '--checks', a.file], { sf: a.sf });
  assert.equal(r.out.filter((l) => l.startsWith('ERROR count-rule') && /SfTesterVerifyTest: Invalid type: Schema\.Nope/.test(l)).length, 3);
  assert.equal(r.code, 1);
  // No deployId anywhere: the envelope's own name and message.
  const b = selecting(t, { answers: [`Update available\n${JSON.stringify({ status: 1, name: 'NoDefaultEnvError', message: 'no org' })}`] });
  const n = await run(['verify', '--org', 'o', '--checks', b.file], { sf: b.sf });
  assert.equal(n.out.filter((l) => /ERROR count-rule .* NoDefaultEnvError: no org/.test(l)).length, 3);
});

test('with --since the payload carries every changed rule and field, covered or not, and no layout, page or other type', { timeout: 30_000 }, async (t) => {
  const { dir, file, seen, sf } = selecting(t);
  const files = [`${D}${RULE}.validationRule-meta.xml`, `${D}layouts/Unrelated-L.layout-meta.xml`, `${D}objects/SfUiProbe__c/fields/New__c.field-meta.xml`, `${D}triggers/T.trigger-meta.xml`];
  touch(dir, files);
  await run(['verify', '--org', 'o', '--checks', file, '--since', 'main'], { git: gitOf(files), sf });
  assert.deepEqual(seen[0].files.filter((f) => /\.xml$|\.cls$/.test(f)), ['classes/SfTesterVerifyTest.cls', 'classes/SfTesterVerifyTest.cls-meta.xml', 'objects/SfUiProbe__c/fields/New__c.field-meta.xml', 'objects/SfUiProbe__c/validationRules/SfUi_Count_Not_Negative.validationRule-meta.xml']);
});

test('the payload carries a changed file byte for byte, its XML comments included', { timeout: 30_000 }, async (t) => {
  const { dir, file, sf } = selecting(t);
  const rel = `${D}${RULE}.validationRule-meta.xml`;
  touch(dir, [rel]);
  const bytes = Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\r\n<!-- kept: \u00e9 -->\n<ValidationRule><active>true</active></ValidationRule>\n');
  fs.writeFileSync(path.join(dir, rel), bytes);
  let sent;
  const read = (args, o) => { const f = path.join(o?.cwd ?? '', rel); if (o?.cwd && fs.existsSync(f)) sent = fs.readFileSync(f); return sf(args, o); };
  await run(['verify', '--org', 'o', '--checks', file, '--since', 'main'], { git: gitOf([rel]), sf: read });
  assert.deepEqual(sent, bytes);
});

test('the payload carries a permission set only when a selected grants object or field check\'s persona names it, with or without --since', { timeout: 30_000 }, async (t) => {
  const sets = (s) => s.files.filter((f) => f.startsWith('permissionsets/') && f.endsWith('.xml'));
  const files = [`${D}${RULE}.validationRule-meta.xml`, `${D}permissionsets/SfUi_Probe.permissionset-meta.xml`, `${D}permissionsets/SfUiBenchNew.permissionset-meta.xml`, `${D}permissionsets/Gone.permissionset-meta.xml`];
  // A record check alone: no changed set goes in, since a set's other references could fail the whole validate.
  const a = selecting(t);
  touch(a.dir, files.slice(0, 3));
  await run(['verify', '--org', 'o', '--checks', a.file, '--since', 'main'], { git: gitOf(files), sf: a.sf });
  assert.deepEqual([a.seen[0].args.slice(0, 3), sets(a.seen[0])], [['project', 'deploy', 'validate'], []]);
  // Control: a grants check whose persona names SfUi_Probe carries that set, and still not the set no persona names.
  const b = selecting(t, { checks: [THREE, grants('g1', { read: true })] });
  touch(b.dir, files.slice(0, 3));
  await run(['verify', '--org', 'o', '--checks', b.file, '--since', 'main'], { git: gitOf(files), sf: b.sf });
  assert.deepEqual(sets(b.seen[0]), ['permissionsets/SfUi_Probe.permissionset-meta.xml']);
  // With no --since, the persona's set as the branch holds it (one the org may not have yet) goes in too.
  const c = selecting(t, { checks: [THREE, grants('g1', { read: true })] });
  touch(c.dir, files.slice(1, 3));
  await run(['verify', '--org', 'o', '--checks', c.file], { sf: c.sf });
  assert.deepEqual(sets(c.seen[0]), ['permissionsets/SfUi_Probe.permissionset-meta.xml']);
  // A group the persona names carries its changed member set, read from the branch group file.
  const grouped = grants('g2', { read: true }, { persona: { profile: 'Standard Platform User', permissionSets: ['Sales_Group'] }, covers: ['permissionsets/Sales_PS'] });
  const d = selecting(t, { checks: [THREE, grouped] });
  const gfiles = [`${D}permissionsetgroups/Sales_Group.permissionsetgroup-meta.xml`, `${D}permissionsets/Sales_PS.permissionset-meta.xml`, `${D}permissionsets/Other_PS.permissionset-meta.xml`];
  touch(d.dir, gfiles);
  fs.writeFileSync(path.join(d.dir, gfiles[0]), '<PermissionSetGroup><permissionSets>Sales_PS</permissionSets></PermissionSetGroup>');
  await run(['verify', '--org', 'o', '--checks', d.file, '--since', 'main'], { git: gitOf(gfiles), sf: d.sf });
  assert.deepEqual(sets(d.seen[0]), ['permissionsets/Sales_PS.permissionset-meta.xml']);
  // The changed group file goes in too, so runAs sees the branch's membership.
  assert.ok(d.seen[0].files.includes('permissionsetgroups/Sales_Group.permissionsetgroup-meta.xml'), d.seen[0].files.join('\n'));
  // --items with no --since is a run without since: the persona's set goes in though the map does not name it.
  const e = selecting(t, { checks: [THREE, grants('g1', { read: true })] });
  touch(e.dir, files.slice(1, 2));
  const map = path.join(e.dir, 'map.json');
  fs.writeFileSync(map, JSON.stringify({ items: [RULE] }));
  await run(['verify', '--org', 'o', '--checks', e.file, '--items', map], { sf: e.sf, api: org().api });
  assert.deepEqual(sets(e.seen[0]), ['permissionsets/SfUi_Probe.permissionset-meta.xml']);
});

test('a persona group carries its branch group file and member sets, an org group its members, and runAs recalculates groups', { timeout: 30_000 }, async (t) => {
  const carriedOf = async (persona, setup) => {
    const s = selecting(t, { checks: [THREE, grants('g', { read: true }, { persona: { profile: 'Standard Platform User', permissionSets: [persona] } })] });
    setup(s);
    await run(['verify', '--org', 'o', '--checks', s.file], { sf: s.sf, api: org({ members: [['Org_Group', 'Sales_PS'], ['Org_Group', 'Org_Only_PS']] }).api });
    return s.seen[0].files.filter((f) => /^permissionset(group)?s\/.*-meta\.xml$/.test(f));
  };
  // A branch group: its own file goes in with its member set, so runAs sees the branch's membership.
  const branch = await carriedOf('Sales_Group', (s) => {
    put(s, 'permissionsetgroups/Sales_Group.permissionsetgroup-meta.xml', '<PermissionSetGroup><permissionSets>Sales_PS</permissionSets></PermissionSetGroup>');
    put(s, 'permissionsets/Sales_PS.permissionset-meta.xml', SET_XML(true));
  });
  assert.deepEqual(branch, ['permissionsetgroups/Sales_Group.permissionsetgroup-meta.xml', 'permissionsets/Sales_PS.permissionset-meta.xml']);
  // An org group: the org's components name its members, and the one the branch holds goes in.
  const orgGroup = await carriedOf('Org_Group', (s) => put(s, 'permissionsets/Sales_PS.permissionset-meta.xml', SET_XML(true)));
  assert.deepEqual(orgGroup, ['permissionsets/Sales_PS.permissionset-meta.xml']);
  // The persona's groups are recalculated in the test, so their aggregate holds the carried sets' grants.
  const { apex } = verify.generate([grants('g', { read: true })]);
  assert.ok(apex.includes('Test.calculatePermissionSetGroup(psgs);'), apex);
});

test('a carried set that fails the validate runs it again without the sets: only that persona\'s grants rows are ERROR', { timeout: 30_000 }, async (t) => {
  const go = async (failure) => {
    const p = project(t, [grants('g1', { read: true }), rec('r', [RULE])]);
    put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_XML(true));
    const seen = [];
    const failed = JSON.stringify({ status: 0, result: { status: 'Failed', details: { componentFailures: [failure] } } });
    const answers = [OK_ENVELOPE, failed, OK_ENVELOPE, REPORT_OF(['c0_0', 'c1_0', 'c1_1'], {})];
    const sf = async (args, { cwd }) => { seen.push(fs.readdirSync(path.join(cwd, D), { recursive: true }).filter((f) => f.endsWith('-meta.xml') && f.startsWith('permissionsets'))); return answers[seen.length - 1]; };
    return { seen, r: await run(['verify', '--org', 'o', '--checks', p.file], { sf, api: org().api }) };
  };
  const { seen, r } = await go({ componentType: 'PermissionSet', fullName: 'SfUi_Probe', problem: 'In field: field - no CustomField named SfUiProbe__c.New__c found' });
  assert.deepEqual(seen.map((s) => s.length), [1, 1, 0, 0], 'the second validate carries no set');
  assert.ok(r.out.some((l) => l.startsWith('PASS r rejects')) && r.out.some((l) => l.startsWith('PASS r accepts')), r.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith('ERROR g1 read SfUiProbe__c') && l.includes('SfUi_Probe: In field: field - no CustomField named SfUiProbe__c.New__c found')), r.out.join('\n'));
  // Control: a failure on anything but a carried set is not retried, and every row is an ERROR.
  const other = await go({ componentType: 'CustomField', fullName: 'SfUiProbe__c.Count__c', problem: 'bad' });
  assert.equal(other.seen.length, 2, 'one validate');
  assert.ok(other.r.out.some((l) => l.startsWith('ERROR r rejects')), other.r.out.join('\n'));
  // A second persona whose set was valid keeps its verdict, on the org's copy, and is not blamed.
  const p = project(t, [grants('g1', { read: true }), grants('g2', { read: true }, { persona: { profile: 'Standard Platform User', permissionSets: ['Other_PS'] } })]);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_XML(true));
  put(p, 'permissionsets/Other_PS.permissionset-meta.xml', SET_XML(true));
  const two = [OK_ENVELOPE, JSON.stringify({ status: 0, result: { status: 'Failed', details: { componentFailures: [{ componentType: 'PermissionSet', fullName: 'SfUi_Probe', problem: 'bad' }] } } }), OK_ENVELOPE, REPORT_OF(['c0_0', 'c1_0'], {})];
  let n = 0;
  const both = await run(['verify', '--org', 'o', '--checks', p.file], { sf: async () => two[n++], api: org().api });
  assert.ok(both.out.some((l) => l.startsWith('ERROR g1 read') && l.includes('SfUi_Probe: bad')), both.out.join('\n'));
  assert.ok(both.out.some((l) => l.startsWith('PASS g2 read') && l.includes('Other_PS was not carried (SfUi_Probe failed the validate)')), both.out.join('\n'));
  // A flow that shares the set's name is not the set: no retry.
  const flow = await go({ componentType: 'Flow', fullName: 'SfUi_Probe', problem: 'bad' });
  assert.equal(flow.seen.length, 2, 'one validate');
});

test('a failed group lookup for a persona set carries none of its members, says so, and the run still validates', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [grants('g1', { read: true })]);
  const o = org();
  const call = o.api.call;
  o.api.call = async (x, p, ...more) => { if (/FROM PermissionSetGroupComponent/.test(decodeURIComponent(p))) throw new SfUiError('API_ERROR', 'down'); return call(x, p, ...more); };
  const sf = async (args) => (args[2] === 'validate' ? OK_ENVELOPE : REPORT_OF(['c0_0'], {}));
  const r = await run(['verify', '--org', 'o', '--checks', file], { sf, api: o.api }).catch((e) => ({ out: [`rejected: ${e.message}`] }));
  assert.ok(r.out.some((l) => l.startsWith('PASS g1 read SfUiProbe__c') && l.includes("SfUi_Probe's group members could not be read (API_ERROR: down), so runAs used the org's copy")), r.out.join('\n'));
});

test('with no ref, --items marks each mapped item no check covers UNCOVERED, and every check still runs', { timeout: 30_000 }, async (t) => {
  const { dir, file, seen, sf } = selecting(t);
  const items = path.join(dir, 'map.json');
  // sf_map_feature's answer as saved, or the keys alone.
  fs.writeFileSync(items, JSON.stringify({ seconds: 1, items: [RULE, 'flexipages/P_Record', 'lwc/probeCard'] }));
  const r = await run(['verify', '--org', 'o', '--checks', file, '--items', items], { sf });
  assert.deepEqual(r.out.filter((l) => l.startsWith('UNCOVERED')), ['UNCOVERED flexipages/P_Record', 'UNCOVERED lwc/probeCard']);
  assert.equal(seen[0].args[2], 'validate', 'the checks run as with no ref');
  assert.match(r.out.at(-1), /^mapped 3, covered 1, uncovered 2, ran 3, /);
  fs.writeFileSync(items, JSON.stringify(['lwc/probeCard']));
  assert.deepEqual((await run(['verify', '--org', 'o', '--checks', file, '--items', items], { sf: selecting(t).sf })).out.filter((l) => l.startsWith('UNCOVERED')), ['UNCOVERED lwc/probeCard']);
  // Control: no items, no UNCOVERED.
  const plain = await run(['verify', '--org', 'o', '--checks', file], { sf: selecting(t).sf });
  assert.deepEqual([plain.out.filter((l) => l.startsWith('UNCOVERED')).length, /^changed 0, /.test(plain.out.at(-1))], [0, true]);
  // A diff and a map are two answers to one question; a file that is not a list of keys is a usage error.
  assert.equal((await run(['verify', '--org', 'o', '--checks', file, '--items', items, '--since', 'main'], { git: gitOf([]), sf })).code, 2);
  fs.writeFileSync(items, JSON.stringify({ items: [3] }));
  assert.equal((await run(['verify', '--org', 'o', '--checks', file, '--items', items], { sf })).code, 2);
  assert.equal((await run(['verify', '--org', 'o', '--checks', file, '--items', path.join(dir, 'none.json')], { sf })).code, 2);
});

test('a covered item the branch deletes fails its checks, which do not run', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [rec('count-rule', [RULE]), rec('other', ['objects/SfUiProbe__c/validationRules/SfUi_Due_Not_Before_2000'])]);
  const git = gitOf([`${D}${RULE}.validationRule-meta.xml`]);
  const r = await run(['verify', '--org', 'o', '--checks', file, '--since', 'main'], { git, sf: async () => assert.fail('a deleted item runs no validate') });
  assert.equal(r.code, 1);
  assert.equal(r.out[1], `FAIL count-rule ${RULE} deleted on the branch: ${RULE} [predicted] (requirement: req count-rule)`);
  assert.equal(r.out.at(-1), 'changed 1, covered 1, uncovered 0, ran 1, passed 0, failed 1');
});

// ---- pageRequired checks: metadata reads, no DML ----
const read = (f) => fs.readFileSync(path.join(__dirname, 'fixture/force-app/main/default', f), 'utf8');
const LAYOUT_XML = (behavior) => `<Layout><layoutSections><layoutColumns><layoutItems><behavior>Required</behavior><field>Name</field></layoutItems><layoutItems><behavior>${behavior}</behavior><field>Size__c</field></layoutItems></layoutColumns></layoutSections></Layout>`;
const FLEXI_XML = (v) => `<FlexiPage><flexiPageRegions><itemInstances><fieldInstance><fieldInstanceProperties><name>uiBehavior</name><value>${v}</value></fieldInstanceProperties><fieldItem>Record.Size__c</fieldItem></fieldInstance></itemInstances><itemInstances><componentInstance><componentName>x</componentName></componentInstance></itemInstances><itemInstances><fieldInstance><fieldItem>Record.Name</fieldItem></fieldInstance></itemInstances></flexiPageRegions></FlexiPage>`;

test('layout and FlexiPage XML read to field maps, entities decoded; the fixture layouts say what the checks expect', () => {
  assert.deepEqual(verify.layoutXml(LAYOUT_XML('Edit').replace('Size__c', 'A&amp;B__c')), { Name: 'Required', 'A&B__c': 'Edit' });
  assert.deepEqual(components(FLEXI_XML('required')).filter((x) => x.field).map((x) => [x.field, x.behavior]), [['Size__c', 'required'], ['Name', 'none']]);
  assert.equal(verify.layoutXml(read('layouts/SfUiTyped__c-SF UI Typed Layout.layout-meta.xml')).Size__c, 'Required');
  assert.equal(verify.layoutXml(read('layouts/SfUiTyped__c-SF UI Typed Alpha Layout.layout-meta.xml')).Size__c, 'Edit');
});

// What each answer of a check with no flexiPage says it did not read.
const LAYOUT_ONLY = '; not checked: the Lightning page, only the layout was read (a Dynamic Forms page can differ)';

// The app the org's Tooling API gives by default: it sends the gate and dynamic objects to the pages the componentVisible tests read.
const view = (content, object) => ({ actionName: 'View', type: 'Flexipage', content, formFactor: 'Large', pageOrSobjectType: object });
const APP_MD = { actionOverrides: [view('SfUi_Dyn_Gated_Page', 'SfUiDyn__c'), view('SfUi_Gate_Record_Page', 'SfUiGate__c'), view('SfUi_Dyn_Typed', 'SfUiTyped__c')], profileActionOverrides: [] };
// The org: Tooling rows by the SOQL's shape; the queries it was asked are kept.
function org({ layout = 'SF UI Typed Layout', rows, md, describe = { name: 'Size__c', nillable: true, createable: true, defaultedOnCreate: false }, flexi, readable = true, setFound = true, objectName, noProfile = false, noObject = false, objectViews = [], viewsOf = {}, unread = [], apexClass, grantedBy = [], authorApex = [], managed = { sets: [], groups: [] }, mutingSet = false, objectReadable = true, objectRows = true, typed = false, profileFullName = 'StandardAul', appMd = APP_MD, fieldDefs = [], typeActive = true, allData = null, groupSet = false, groupStatus = 'Updated', members = [], objectGrants = null, fieldGrants = null, grantors = [], holders = [{ Name: 'X00eProfileSet', NamespacePrefix: null, IsOwnedByProfile: true, Profile: { Name: 'Standard Platform User' } }], matched = 1, users = [['005A', ['SfUi_Probe']]], access = [], models = ['Private', 'Private'], entity = objectName ?? 'SfUiPrivate__c', describe404 = false, flowDef = '300FLOW', activeVersion = '301V', flowMeta = { isAdditionalPermissionRequiredToRun: true, runInMode: null }, runFlow = [], manageFlow = [], appSets = ['0PSprofile', '0PSnamed'], appMenu = [{ ApplicationId: '02uAPP', Name: 'SfUi_App', NamespacePrefix: null }, { ApplicationId: '02uAPP', Name: 'SfUi_App', NamespacePrefix: 'ns' }, { ApplicationId: '02uAPP', Name: 'SfUi_B', NamespacePrefix: null }], consoles = [], rules = [], bypass = [], sessions = [], sessionSets = [], allDataIds = ['0PSprofile'], grantIds = null, fieldGrantIds = null, sessionReads = [] } = {}) {
  const asked = [];
  const call = async (s, p) => {
    const q = decodeURIComponent(p.split('q=')[1] || '');
    asked.push(p.startsWith('/sobjects') ? p : q);
    // sessionReads: the sets assigned to the user that grant read on the object, as Parent rows, or by name for a session-based one.
    if (/^SELECT Parent\.Type.* FROM ObjectPermissions .*AND IsActive = true\)$/.test(q)) return { records: sessionReads.map((n) => ({ Parent: n.Name ? n : { Name: n, NamespacePrefix: null, Type: 'Session', HasActivationRequired: true, PermissionSetGroup: null } })) };
    // recordAccess: matched records of SfUiPrivate__c; users as [Id, set names] of the profile; access the UserRecordAccess rows in turn, the last kept.
    if (/FROM UserRecordAccess/.test(q)) return { records: access.length > 1 ? [access.shift()] : access };
    // rules: the active RestrictionRule rows (Tooling), or 'fail' for a refused read; bypass: the user's own columns
    // (ViewAllData, ModifyAllData from its sets; ViewAllRecords, ModifyAllRecords on the object) that are true.
    if (/FROM RestrictionRule/.test(q)) { if (rules === 'fail') throw new (require('../src/errors').SfUiError)('API_ERROR', "sObject type 'RestrictionRule' is not supported.", { status: 400, errorCode: 'INVALID_TYPE' }); return { records: rules }; }
    if (/FROM PermissionSet WHERE Id IN \(SELECT PermissionSetId FROM PermissionSetAssignment WHERE AssigneeId/.test(q)) return { records: [{ PermissionsViewAllData: bypass.includes('ViewAllData'), PermissionsModifyAllData: bypass.includes('ModifyAllData') }] };
    if (/FROM ObjectPermissions WHERE SobjectType = .* AssigneeId/.test(q)) return { records: bypass.some((b) => /AllRecords/.test(b)) ? [{ PermissionsViewAllRecords: bypass.includes('ViewAllRecords'), PermissionsModifyAllRecords: bypass.includes('ModifyAllRecords') }] : [] };
    // sessions: the session-based sets 005A holds, by name, or as [group, its own set's name]; rows as measured, both Type Session.
    if (/FROM PermissionSetAssignment/.test(q)) {
      const row = (AssigneeId, Name, on, group) => ({ AssigneeId, PermissionSet: { Name, NamespacePrefix: null, Type: on ? 'Session' : 'Regular', HasActivationRequired: on }, PermissionSetGroup: group ? { DeveloperName: group, NamespacePrefix: null } : null });
      const all = [...users.flatMap(([id, sets]) => sets.map((n) => row(id, n, false))), ...sessions.map((n) => (Array.isArray(n) ? row('005A', n[1], true, n[0]) : row('005A', n, true)))];
      const id = q.match(/WHERE AssigneeId = '(\w+)'/)?.[1];
      return { records: all.filter((r) => (!id || r.AssigneeId === id) && !(q.includes("Type != 'Session'") && r.PermissionSet.Type === 'Session')) };
    }
    if (/FROM User WHERE Id/.test(q)) return { records: [{ Username: `user-${q.match(/Id = '(\w+)'/)[1]}@x` }] };
    if (/FROM User WHERE IsActive/.test(q)) return { records: users.map(([Id]) => ({ Id })) };
    // models: the InternalSharingModel and ExternalSharingModel of entity, the one QualifiedApiName with a row.
    if (/FROM EntityDefinition/.test(q)) return { records: q.includes(`QualifiedApiName = '${entity}'`) ? [{ InternalSharingModel: models[0], ExternalSharingModel: models[1] }] : [] };
    if (/FROM (\w+__)?SfUiPrivate__c WHERE/.test(q)) return { records: Array.from({ length: matched }, (_, i) => ({ Id: `a0T00000000000${i}` })) };
    // holders: the persona's own sets (Parent rows) an unexpected grant's lookup finds, whatever it asks.
    if (/^SELECT Parent\.Name, Parent\.NamespacePrefix, Parent\.IsOwnedByProfile/.test(q)) { if (holders === 'fail') throw new Error('lookup down'); return { records: holders.map((Parent) => ({ Parent })) }; }
    // grantors: the set names a fail's granted-by lookup finds, whatever it asks.
    if (/IsOwnedByProfile = false AND (Parent\.)?PermissionSetGroupId = null/.test(q)) { if (grantors === 'fail') throw new Error('lookup down'); return { records: grantors.map((Name) => (/^SELECT Parent\./.test(q) ? { Parent: { Name, NamespacePrefix: null } } : { Name, NamespacePrefix: null })) }; }
    // flowAccess: flowDef the flow's DurableId (null for none); runFlow and manageFlow the set ids that hold Run Flows and Manage Flow.
    // activeVersion the flow's ActiveVersionId; flowMeta that version's Tooling Metadata (null for no row).
    if (/FROM FlowDefinitionView/.test(q)) return { records: flowDef ? [{ DurableId: flowDef, ActiveVersionId: activeVersion }] : [] };
    if (p.startsWith('/tooling/') && /FROM Flow WHERE Id/.test(q)) return { records: flowMeta && q.includes(`'${activeVersion}'`) ? [{ Metadata: flowMeta }] : [] };
    if (/PermissionsRunFlow = true/.test(q)) return { records: q.match(/Id IN \(([^)]*)\)/)[1].split(',').some((x) => runFlow.includes(x.replace(/'/g, ''))) ? [{ Id: '0PS' }] : [] };
    if (/PermissionsManageInteraction = true/.test(q)) return { records: q.match(/Id IN \(([^)]*)\)/)[1].split(',').some((x) => manageFlow.includes(x.replace(/'/g, ''))) ? [{ Id: '0PS' }] : [] };
    if (/FROM CustomField/.test(q)) return { records: fieldDefs.map((n) => ({ DeveloperName: n.replace(/__c$/i, ''), NamespacePrefix: null })) };
    if (/FROM Profile WHERE Name/.test(q)) return { records: profileFullName ? [{ FullName: profileFullName }] : [] };
    if (/FROM CustomApplication/.test(q)) return { records: appMd ? [{ Metadata: appMd }] : [] };
    // objectReadable: the persona's sets hold a read grant; objectRows: any set holds a row for the object at all.
    // objectGrants: the verbs (Read, Create, Edit, Delete) the persona's org sets hold, asked by Permissions<Verb> = true.
    // grantIds: only these set ids hold the persona's object or field rows (objectGrants still names the verbs); fieldGrantIds, the field rows' own.
    if (/FROM FieldPermissions/.test(q) && fieldGrantIds && /ParentId IN/.test(q)) return { records: fieldGrantIds.some((x) => q.includes(`'${x}'`)) ? [{ Id: '01k' }] : [] };
    if (/FROM (Object|Field)Permissions/.test(q) && grantIds && /ParentId IN/.test(q)) return { records: grantIds.some((x) => q.includes(`'${x}'`)) && (!objectGrants || objectGrants.some((v) => q.includes(`Permissions${v} = true`))) ? [{ Id: '0o' }] : [] };
    if (/FROM ObjectPermissions/.test(q) && objectGrants && /ParentId IN/.test(q)) return { records: objectGrants.some((v) => q.includes(`Permissions${v} = true`)) ? [{ Id: '0o' }] : [] };
    if (/FROM ObjectPermissions/.test(q)) return { records: (/ParentId IN/.test(q) ? objectReadable : objectRows) ? [{ Id: '0o' }] : [] };
    // fieldGrants: the columns (Read, Edit) the persona's org sets hold for the field, asked by Permissions<Verb> = true.
    if (/FROM FieldPermissions/.test(q) && fieldGrants) return { records: fieldGrants.some((v) => q.includes(`Permissions${v} = true`)) ? [{ Id: '01k' }] : [] };
    // readable: true, false, or the list of fields the persona can read.
    if (/FROM FieldPermissions/.test(q)) return { records: readable === true || (Array.isArray(readable) && readable.some((f) => q.includes(`.${f}'`))) ? [{ Id: '01k' }] : [] };
    if (/FROM ApexClass/.test(q)) return { records: apexClass ? [apexClass] : [] };
    // appSets: the set ids whose TabSet row gives an app; appMenu: the AppMenuItem rows that name it by ApplicationId.
    if (/FROM SetupEntityAccess WHERE SetupEntityType = 'TabSet'/.test(q)) return { records: q.match(/ParentId IN \(([^)]*)\)/)[1].split(',').some((x) => appSets.includes(x.replace(/'/g, ''))) ? [{ SetupEntityId: '02uAPP' }] : [] };
    // consoles: the AppDefinition rows of NavType Console, as { DeveloperName, NamespacePrefix }.
    if (/FROM AppDefinition WHERE NavType = 'Console'/.test(q)) return { records: consoles };
    if (/FROM AppMenuItem/.test(q)) return { records: appMenu.filter((a) => (q.match(/ApplicationId IN \(([^)]*)\)/)?.[1] ?? '').split(',').includes(`'${a.ApplicationId}'`)) };
    if (/FROM SetupEntityAccess/.test(q)) return { records: q.match(/ParentId IN \(([^)]*)\)/)[1].split(',').some((x) => grantedBy.includes(x.replace(/'/g, ''))) ? [{ Id: '0Jx' }] : [] };
    if (/FROM MutingPermissionSet WHERE DeveloperName/.test(q)) return { records: mutingSet ? [{ Id: '0QMm' }] : [] };
    if (/NamespacePrefix != null/.test(q)) return { records: (/FROM PermissionSetGroup /.test(q) ? managed.groups : managed.sets).map((NamespacePrefix) => ({ NamespacePrefix })) };
    if (/PermissionsAuthorApex = true/.test(q)) return { records: q.match(/Id IN \(([^)]*)\)/)[1].split(',').some((x) => authorApex.includes(x.replace(/'/g, ''))) ? [{ Id: '0PS' }] : [] };
    // allData also answers the profile set's View All Data or Modify All Data column, asked as a user permission.
    if (/Permissions(ModifyAllData|ViewAllData) = true/.test(q)) return { records: allDataIds.some((x) => q.includes(`'${x}'`)) && q.includes(`Permissions${allData === 'modify' ? 'Modify' : 'View'}AllData = true`) && allData ? [{ Id: '0PS' }] : [] };
    // members: a group's components as [group, set name] pairs, a null set name for a muting set (named by a third item, else Mute); asked by PermissionSet.Name.
    if (/FROM MutingPermissionSet WHERE Id IN/.test(q)) return { records: members.flatMap(([, n, m], i) => (n ? [] : [{ Id: `0QMm${i}`, DeveloperName: m ?? 'Mute' }])) };
    if (/FROM PermissionSetGroupComponent/.test(q) && /PermissionSet\.Name/.test(q)) return { records: members.flatMap(([g, n], i) => (!q.includes(`'${g}'`) ? [] : [{ PermissionSetGroup: { DeveloperName: g, NamespacePrefix: null }, PermissionSetId: n ? `0PSm${i}` : `0QMm${i}`, PermissionSet: n && { Name: n, NamespacePrefix: null } }])) };
    // allData: the profile's set holds 'view' (View All Data) or 'modify' (Modify All Data).
    if (/FROM PermissionSet WHERE Profile.Name/.test(q)) return { records: noProfile ? [] : [{ Id: '0PSprofile', PermissionsViewAllData: allData === 'view', PermissionsModifyAllData: allData === 'modify' }] };
    // groupSet: the name is a group, found as its own set, which holds its PermissionSetGroup; groupStatus is the group's recalculation Status.
    // sessionSets: the set names that need session activation (Type Session for a set and for a group's own set, measured).
    // Each name is the one set 0PSnamed, but SfUi_Second is a second set, 0PSsecond.
    if (/FROM PermissionSet WHERE Name/.test(q)) return { records: setFound ? [{ Id: q.includes("Name = 'SfUi_Second'") ? '0PSsecond' : '0PSnamed', Type: sessionSets.some((n) => q.includes(`Name = '${n}'`)) ? 'Session' : groupSet ? 'Group' : 'Regular', HasActivationRequired: sessionSets.some((n) => q.includes(`Name = '${n}'`)), PermissionSetGroup: groupSet ? { Status: groupStatus } : null }] : [] };
    // The org has no Metadata column on Tooling CustomObject (400 at v60, sfui-pool-3); a page assignment is read by readMetadata (soap below).
    if (/SELECT Metadata FROM CustomObject/.test(q)) throw Object.assign(new Error("No such column 'Metadata' on entity 'CustomObject'"), { evidence: { status: 400 } });
    if (/FROM CustomObject/.test(q)) return { records: noObject ? [] : [{ Id: '01I9H000000abcd' }] };
    // typed: the object has record types (Beta_Type, or the names listed), active unless typeActive is false. Master has no RecordType row.
    if (/FROM RecordType/.test(q)) return { records: typed ? [].concat(typed === true ? 'Beta_Type' : typed).map((DeveloperName) => ({ Id: '0129H000000beta', DeveloperName, NamespacePrefix: null, IsActive: typeActive })) : [] };
    if (/FROM ProfileLayout/.test(q)) return { records: rows || [{ LayoutId: '00hDEFAULT', Layout: { Name: 'Default Layout' }, RecordTypeId: null }, { LayoutId: '00hBETA', Layout: { Name: layout }, RecordTypeId: '0129H000000betaQAA' }, { LayoutId: '00hOTHER', Layout: { Name: 'Other' }, RecordTypeId: '0129H000000zzzzQAA' }] };
    if (/FROM Layout/.test(q)) return { records: md ? [{ Metadata: md }] : [] };
    if (/FROM FlexiPage/.test(q)) return { records: flexi ? [{ Metadata: flexi }] : [] };
    // describe404: the org has no such object.
    if (p.startsWith('/sobjects/') && describe404) throw Object.assign(new Error('NOT_FOUND'), { evidence: { status: 404 } });
    if (p.startsWith('/sobjects/')) return { name: objectName, fields: [].concat(describe) };
    throw new Error(`unexpected ${p}`);
  };
  // readMetadata CustomObject: each fullName asked, in order, a record unless noObject or in unread, holding objectViews ([page] or [page, formFactor]),
  // or viewsOf[name], as View overrides; one view is one element, which xmlObj gives as an object.
  const soap = async (s, body) => {
    asked.push(body);
    if (!body.includes('<met:type>CustomObject</met:type>')) throw new Error(`unexpected SOAP ${body}`);
    const views = (n) => (viewsOf[n] ?? objectViews).map(([page, ff = 'Large']) => `<actionOverrides><actionName>View</actionName><content>${page}</content><formFactor>${ff}</formFactor><type>Flexipage</type></actionOverrides>`).join('');
    const recs = [...body.matchAll(/<met:fullNames>([^<]*)<\/met:fullNames>/g)].map(([, n]) => (noObject || unread.includes(n) ? '<records xsi:nil="true"/>' : `<records xsi:type="CustomObject"><fullName>${n}</fullName>${views(n)}</records>`));
    return `<soapenv:Envelope><soapenv:Body><readMetadataResponse><result>${recs.join('')}</result></readMetadataResponse></soapenv:Body></soapenv:Envelope>`;
  };
  return { api: { call, PINNED_VERSION: '60.0' }, asked, soap };
}
const ORG_MD = (b) => ({ layoutSections: [{ layoutColumns: [{ layoutItems: [{ field: 'Name', behavior: 'Required' }, { field: 'Size__c', behavior: b }] }] }] });
const pageProject = (t, layoutXml, fieldXml) => {
  const p = project(t, [page('size', [LAYOUT])]);
  const put = (rel, text) => { const f = path.join(p.dir, D, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  if (layoutXml) put('layouts/SfUiTyped__c-SF UI Typed Layout.layout-meta.xml', layoutXml);
  if (fieldXml) put('objects/SfUiTyped__c/fields/Size__c.field-meta.xml', fieldXml);
  return p;
};
// A page check names the record type its object has: an org with none listed gets Beta_Type, as the old per-check query found it.
const BETA = { Id: '0129H000000beta', DeveloperName: 'Beta_Type', NamespacePrefix: null, IsActive: true };
const go = (p, o, extra = []) => {
  const call = o.api.call;
  // beta: false leaves an empty RecordType result empty, for a test of the missing-type error.
  o.api.call = async (s, q) => { const r = await call(s, q); return o.beta !== false && /FROM RecordType/.test(decodeURIComponent(q)) && !r.records.length ? { records: [BETA] } : r; };
  return run(['verify', '--org', 'x', '--checks', p.file, ...extra], { api: o.api, soap: o.soap, sf: async () => assert.fail('a page check runs no sf') });
};

test('pageRequired takes the layout from the branch first, the org otherwise, and says which', { timeout: 30_000 }, async (t) => {
  const p = pageProject(t, LAYOUT_XML('Required'));
  const branch = await go(p, org({ md: ORG_MD('Edit') }));
  assert.equal(branch.code, 0);
  assert.equal(branch.out[0], `PASS size Size__c (layout SF UI Typed Layout from branch file: Required; readable from org${LAYOUT_ONLY}) [predicted]`);
  const q = pageProject(t);
  const fromOrg = await go(q, org({ md: ORG_MD('Required') }));
  assert.equal(fromOrg.out[0], `PASS size Size__c (layout SF UI Typed Layout from org: Required; readable from org${LAYOUT_ONLY}) [predicted]`);
  const weak = await go(pageProject(t, LAYOUT_XML('Edit')), org({ md: ORG_MD('Required'), describe: { name: 'Size__c', nillable: true, createable: true, defaultedOnCreate: true } }));
  assert.equal(weak.code, 1);
  assert.match(weak.out[0], /^FAIL size Size__c required is false, the requirement says true \(layout SF UI Typed Layout from branch file: Edit; readable from org; field required false from org; not checked: the Lightning page, /);
  assert.equal(weak.out.at(-1), 'changed 0, covered 0, uncovered 0, ran 1, passed 0, failed 1');
});

test('pageRequired finds a branch layout whose file name Salesforce escaped, by its decoded name', { timeout: 30_000 }, async (t) => {
  const ask = async (layout, files) => {
    const p = pageProject(t);
    for (const [name, behavior] of files) { const f = path.join(p.dir, D, `layouts/${name}.layout-meta.xml`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, LAYOUT_XML(behavior)); }
    return (await go(p, org({ layout, md: ORG_MD('Edit') }))).out[0];
  };
  const found = (layout) => `PASS size Size__c (layout ${layout} from branch file: Required; readable from org${LAYOUT_ONLY}) [predicted]`;
  for (const [layout, file] of [
    ['Typed (Sales) Layout', 'SfUiTyped__c-Typed %28Sales%29 Layout'],
    ['Typed A/B Layout', 'SfUiTyped__c-Typed A%2FB Layout'],
    ['Typed (Sales) Layout', 'sfuityped__c-typed %28sales%29 layout'],
    ['Typed 50% Layout', 'SfUiTyped__c-Typed 50% Layout'], // does not decode: compared as it is
    ['Typed %28 Layout', 'SfUiTyped__c-Typed %2528 Layout'],
  ]) assert.equal(await ask(layout, [[file, 'Required']]), found(layout), file);
  const other = await ask('Typed (Sales) Layout', [['SfUiTyped__c-Typed %28Service%29 Layout', 'Required']]);
  assert.match(other, /^FAIL size .*layout Typed \(Sales\) Layout from org: Edit/, 'another layout\'s file never answers');
  const literal = await ask('Typed %28 Layout', [['SfUiTyped__c-Typed %28 Layout', 'Required']]);
  assert.match(literal, /^FAIL size .*from org: Edit/, 'the file of "Typed ( Layout" is not the file of "Typed %28 Layout"');
  // The two names differ by escape too, so that a disk that ignores case holds both files.
  const exact = await ask('Typed (b) Layout', [['SfUiTyped__c-Typed %28B%29 Layout', 'Edit'], ['SfUiTyped__c-Typed (b) Layout', 'Required']]);
  assert.equal(exact, found('Typed (b) Layout'), 'the exact name wins over a differently cased one');
  const two = pageProject(t, LAYOUT_XML('Edit'));
  fs.writeFileSync(path.join(two.dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app' }, { path: 'other' }], sourceApiVersion: '66.0' }));
  fs.mkdirSync(path.join(two.dir, 'other/layouts'), { recursive: true });
  fs.writeFileSync(path.join(two.dir, 'other/layouts/SfUiTyped__c-Typed %28Sales%29 Layout.layout-meta.xml'), LAYOUT_XML('Required'));
  assert.equal((await go(two, org({ layout: 'Typed (Sales) Layout', md: ORG_MD('Edit') }))).out[0], found('Typed (Sales) Layout'), 'a second package directory is read when the first has no such layout');
});

test('a check whose branch file resolves into the bench key at read time is refused, not an ERROR line, no org', { timeout: 30_000 }, async (t) => {
  const key = benchKey(t);
  const p = pageProject(t, LAYOUT_XML('Required'));
  assert.equal((await go(p, org({ md: ORG_MD('Edit') }))).code, 0, 'control: the check runs with no link into the key');
  const layout = path.join(p.dir, D, 'layouts/SfUiTyped__c-SF UI Typed Layout.layout-meta.xml');
  intoKey(key, layout);
  refused(await go(p, org({ md: ORG_MD('Edit') })), layout);
  // A set file that only the object read of a hand-off reads, as the field has no field-level security.
  const q = project(t, [{ ...page('size', [LAYOUT]), persona: NAMED }]);
  put(q, `${LAYOUT}.layout-meta.xml`, LAYOUT_XML('Required'));
  put(q, 'flexipages/Dyn.flexipage-meta.xml', dynFile('SfUiTyped__c'));
  put(q, 'permissionsets/SfUi_Probe.permissionset-meta.xml', '<PermissionSet></PermissionSet>');
  const exempt = () => org({ describe: { name: 'Size__c', permissionable: false, nillable: true, createable: true, defaultedOnCreate: false } });
  assert.match((await go(q, exempt())).out[0], /^NEEDS BROWSER size /, 'control');
  const set = path.join(q.dir, D, 'permissionsets/SfUi_Probe.permissionset-meta.xml');
  fs.renameSync(set, path.join(key, 'set.xml'));
  fs.symlinkSync(path.join(key, 'set.xml'), set);
  refused(await go(q, exempt()), set);
});

// A project whose size check names no flexiPage, with these FlexiPage files and changes to the check.
const DYN_FIELD = '<itemInstances><fieldInstance><fieldItem>Record.Size__c</fieldItem><identifier>f</identifier></fieldInstance></itemInstances>';
const dynFile = (object, { type = 'RecordPage', items = DYN_FIELD } = {}) => `<FlexiPage><flexiPageRegions>${items}</flexiPageRegions><sobjectType>${object}</sobjectType><type>${type}</type></FlexiPage>`;
const besideDyn = async (t, { pages = { Typed_Page: dynFile('sfuityped__c') }, check = {}, ...o } = {}) => {
  const p = pageProject(t);
  for (const [name, xml] of Object.entries(pages)) { const f = path.join(p.dir, D, `flexipages/${name}.flexipage-meta.xml`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, xml); }
  const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  Object.assign(c.checks[0], check);
  fs.writeFileSync(p.file, JSON.stringify(c));
  const at = org({ typed: true, md: ORG_MD('Required'), ...o });
  const r = await run(['verify', '--org', 'x', '--checks', p.file], { api: at.api, soap: at.soap });
  return { line: r.out[0], code: r.code, asked: at.asked };
};

test('pageRequired with no flexiPage hands off a PASS of the layout alone when the project holds a Dynamic Forms page of the object, and names it', { timeout: 30_000 }, async (t) => {
  const plain = await besideDyn(t, { pages: {} });
  assert.match(plain.line, /^PASS size Size__c /, plain.line);
  const held = await besideDyn(t);
  assert.match(held.line, /^NEEDS BROWSER size Size__c the project holds the Dynamic Forms page Typed_Page of SfUiTyped__c, .*: give app, or flexiPage and app for a persona who gets that page \(layout SF UI Typed Layout from org: Required;/, held.line);
  assert.equal(held.code, 0);
  assert.deepEqual(held.asked.filter((q) => !plain.asked.includes(q)), [], 'no org call for it');
  // Controls: a page of another object, one that is no record page, one with no field on it, and one with the field in a comment.
  const none = await besideDyn(t, { pages: { A: dynFile('Account'), B: dynFile('SfUiTyped__c', { type: 'AppPage' }), C: dynFile('SfUiTyped__c', { items: '<itemInstances/>' }), E: dynFile('SfUiTyped__c', { items: `<!-- ${DYN_FIELD} -->` }) } });
  assert.match(none.line, /^PASS size Size__c .*only the layout was read/, none.line);
});

test('pageRequired beside a Dynamic Forms page keeps a FAIL of the layout, a record type error and what the field itself decides', { timeout: 30_000 }, async (t) => {
  const optional = await besideDyn(t, { md: ORG_MD('Edit') });
  assert.match(optional.line, /^FAIL size Size__c required is false, the requirement says true \(.*only the layout was read \(the Dynamic Forms page Typed_Page can differ/, optional.line);
  assert.equal(optional.code, 1);
  const off = await besideDyn(t, { md: { layoutSections: [] } });
  assert.match(off.line, /^FAIL size Size__c not on layout SF UI Typed Layout \(.*Typed_Page can differ/, off.line);
  const typo = await besideDyn(t, { check: { recordType: 'Beta_Typo' } });
  assert.match(typo.line, /^ERROR size Size__c no record type Beta_Typo on SfUiTyped__c$/, typo.line);
  const unnamed = await besideDyn(t, { check: { recordType: undefined } });
  assert.match(unnamed.line, /^ERROR size Size__c name a recordType: SfUiTyped__c has record types$/, unnamed.line);
  // Required on the field itself, so on every form: with the layout's Required and without it.
  const describe = { name: 'Size__c', nillable: false, createable: true, defaultedOnCreate: false };
  for (const b of ['Required', 'Edit']) {
    const own = await besideDyn(t, { md: ORG_MD(b), describe });
    assert.match(own.line, new RegExp(`^PASS size Size__c \\(layout SF UI Typed Layout from org: ${b}.*; field required true from org`), own.line);
  }
  // An optional field is not decided by its definition, as a page can make it required.
  assert.match((await besideDyn(t, { md: ORG_MD('Edit'), check: { expect: { required: false } } })).line, /^NEEDS BROWSER size Size__c /);
});

test('pageRequired with an app and no flexiPage asks which page the persona gets there, and its advice can be followed', { timeout: 30_000 }, async (t) => {
  const check = { app: 'SfUi_App' };
  const placing = (field) => ({ flexiPageRegions: [{ itemInstances: field ? [{ fieldInstance: { fieldItem: `Record.${field}`, fieldInstanceProperties: [{ name: 'uiBehavior', value: 'required' }] } }] : [{ componentInstance: { componentName: 'force:detailPanel' } }] }] });
  const bare = await besideDyn(t, { check, flexi: placing(null) });
  assert.match(bare.line, /^PASS size Size__c \(layout SF UI Typed Layout from org: Required.*; the persona gets SfUi_Dyn_Typed in SfUi_App, which places no fields\) \[predicted\]$/, bare.line);
  const standard = await besideDyn(t, { check, appMd: { actionOverrides: [], profileActionOverrides: [] } });
  assert.match(standard.line, /^PASS size Size__c .*; the persona gets Lightning's own page in SfUi_App, which places no fields\) \[predicted\]$/, standard.line);
  const dyn = await besideDyn(t, { check, flexi: placing('Size__c') });
  assert.match(dyn.line, /^NEEDS BROWSER size Size__c the persona gets the Dynamic Forms page SfUi_Dyn_Typed in SfUi_App, .*: give flexiPage SfUi_Dyn_Typed too \(/, dyn.line);
  assert.match((await besideDyn(t, { check: { ...check, flexiPage: 'SfUi_Dyn_Typed' }, flexi: placing('Size__c') })).line, /^PASS size Size__c \(page SfUi_Dyn_Typed /);
  // The app finds a page that only the org holds.
  assert.match((await besideDyn(t, { pages: {}, check, flexi: placing('Size__c') })).line, /^NEEDS BROWSER size Size__c the persona gets the Dynamic Forms page SfUi_Dyn_Typed /);
  assert.match((await besideDyn(t, { check, flexi: placing(null), appSets: [] })).line, /^ERROR size Size__c Standard Platform User cannot open app SfUi_App/);
  assert.match((await besideDyn(t, { check, flexi: null })).line, /^ERROR size Size__c no FlexiPage SfUi_Dyn_Typed on the branch or in the org/, 'the page it gets cannot be read');
  // One layout for every record type: no recordType is asked for, and each type's page is read.
  const rows = [{ LayoutId: '00hDEFAULT', Layout: { Name: 'Default Layout' }, RecordTypeId: null }];
  const untyped = { check: { ...check, recordType: undefined }, rows };
  assert.match((await besideDyn(t, { ...untyped, flexi: placing(null) })).line, /^PASS size Size__c \(layout Default Layout /);
  const appMd = { actionOverrides: [], profileActionOverrides: [{ ...view('SfUi_Dyn_Typed', 'SfUiTyped__c'), profile: 'StandardAul', recordType: 'SfUiTyped__c.Beta_Type' }] };
  const beta = await besideDyn(t, { ...untyped, appMd, flexi: placing('Size__c') });
  assert.match(beta.line, /^NEEDS BROWSER size Size__c the persona gets the Dynamic Forms page SfUi_Dyn_Typed for record type Beta_Type in SfUi_App, .*: give flexiPage SfUi_Dyn_Typed and recordType Beta_Type too \(/, beta.line);
  assert.match(verify.badChecks({ checks: [{ ...page('p', [LAYOUT]), app: 'a b' }] })[0], /^p: app must be a plain API name/);
  assert.match(verify.badChecks({ checks: [{ ...page('p', [LAYOUT]), form: 'pageLayout' }] })[0], /^p: form is no key of a check/);
});

// The page the persona gets answers before the layout does, so a FAIL of the layout needs it as much as a PASS.
test('pageRequired with an app finds the page before a FAIL of the layout too', { timeout: 30_000 }, async (t) => {
  const check = { app: 'SfUi_App' };
  const placing = (field) => ({ flexiPageRegions: [{ itemInstances: field ? [{ fieldInstance: { fieldItem: `Record.${field}` } }] : [{ componentInstance: { componentName: 'force:detailPanel' } }] }] });
  for (const [md, said] of [[ORG_MD('Edit'), 'required is false, the requirement says true'], [{ layoutSections: [] }, 'not on layout SF UI Typed Layout']]) {
    const ask = (o) => besideDyn(t, { md, check, ...o });
    const dyn = await ask({ flexi: placing('Size__c') });
    assert.match(dyn.line, /^NEEDS BROWSER size Size__c the persona gets the Dynamic Forms page SfUi_Dyn_Typed in SfUi_App, .*: give flexiPage SfUi_Dyn_Typed too \(layout SF UI Typed Layout from org/, dyn.line);
    const bare = await ask({ flexi: placing(null) });
    assert.match(bare.line, new RegExp(`^FAIL size Size__c ${said} \\(.*; the persona gets SfUi_Dyn_Typed in SfUi_App, which places no fields\\)`), bare.line);
    const standard = await ask({ appMd: { actionOverrides: [], profileActionOverrides: [] } });
    assert.match(standard.line, new RegExp(`^FAIL size Size__c ${said} \\(.*; the persona gets Lightning's own page in SfUi_App`), standard.line);
    assert.match((await ask({ appMd: null })).line, /^ERROR size Size__c no app SfUi_App on the branch or in the org/);
    assert.match((await ask({ flexi: placing(null), appSets: [] })).line, /^ERROR size Size__c Standard Platform User cannot open app SfUi_App/);
  }
  // Required on the field itself: the layout's answer holds on each form that has the field, and only then.
  const describe = { name: 'Size__c', nillable: false, createable: true, defaultedOnCreate: false };
  const own = await besideDyn(t, { check, describe, md: ORG_MD('Edit'), flexi: placing('Size__c') });
  assert.match(own.line, /^PASS size Size__c /, own.line);
  assert.ok(!own.asked.some((q) => /FROM CustomApplication/.test(q)), 'the field decides, so no page is looked for');
  assert.match((await besideDyn(t, { check, describe, md: { layoutSections: [] }, flexi: placing('Size__c') })).line, /^NEEDS BROWSER size Size__c the persona gets/);
});

test('layout checks with an app read the profile, the app and each page once a run, not once a record type', { timeout: 30_000 }, async (t) => {
  const p = pageProject(t);
  const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  const { recordType, ...one } = { ...c.checks[0], app: 'SfUi_App' };
  fs.writeFileSync(p.file, JSON.stringify({ checks: [one, { ...one, id: 'again' }] }));
  const o = org({ typed: ['A_Type', 'B_Type', 'C_Type'], md: ORG_MD('Required'), rows: [{ LayoutId: '00hDEFAULT', Layout: { Name: 'Default Layout' }, RecordTypeId: null }], flexi: { flexiPageRegions: [] } });
  const r = await go(p, o);
  for (const id of ['size', 'again']) assert.ok(r.out.some((l) => l.startsWith(`PASS ${id} `) && l.includes('the persona gets SfUi_Dyn_Typed in SfUi_App')), r.out.join('\n'));
  const count = (re) => o.asked.filter((q) => re.test(q)).length;
  assert.deepEqual([/FROM Profile WHERE Name/, /FROM CustomApplication/, /FROM FlexiPage/].map(count), [1, 1, 1], o.asked.join('\n'));
});

test('a layout check lists the bench key once for all the FlexiPage files of the project', { timeout: 30_000 }, async (t) => {
  const homes = t.mock.method(require('node:os'), 'homedir');
  const count = async (n) => { homes.mock.resetCalls(); await besideDyn(t, { pages: Object.fromEntries(Array.from({ length: n }, (_, i) => [`P${i}`, dynFile('Account')])) }); return homes.mock.callCount(); };
  assert.equal(await count(12), await count(1));
});

test('pageRequired picks the record type row, else the default row, and escapes every value in a query', { timeout: 30_000 }, async (t) => {
  const o = org({ md: ORG_MD('Required') });
  const p = pageProject(t);
  const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  c.checks[0].persona.profile = "O'Brien";
  fs.writeFileSync(p.file, JSON.stringify(c));
  await go(p, o);
  assert.ok(o.asked.some((q) => q.includes("Profile.Name = 'O\\'Brien'") && q.includes("TableEnumOrId = '01I9H000000abcd'")), o.asked.join('\n'));
  assert.ok(o.asked.some((q) => q.includes("FROM Layout WHERE Id = '00hBETA'")), 'the record-type row\'s layout by id, not the default row');
  const noRt = org({ md: ORG_MD('Required'), rows: [{ LayoutId: '00hDEFAULT', Layout: { Name: 'Default Layout' }, RecordTypeId: null }] });
  c.checks[0].recordType = undefined;
  fs.writeFileSync(p.file, JSON.stringify(c));
  await go(p, noRt);
  assert.ok(noRt.asked.some((q) => q.includes("FROM Layout WHERE Id = '00hDEFAULT'")), 'the null row without a record type');
  assert.ok(!noRt.asked.some((q) => /FROM RecordType/.test(q)));
  const named = await go(p, org({ md: ORG_MD('Required') }));
  assert.match(named.out[0], /^ERROR size Size__c name a recordType: SfUiTyped__c has record types/);
  c.checks[0].recordType = 'Beta_Type';
  fs.writeFileSync(p.file, JSON.stringify(c));
  const miss = await go(p, org({ md: ORG_MD('Required'), rows: [{ Layout: { Name: 'Default Layout' }, RecordTypeId: null }, { Layout: { Name: 'Other' }, RecordTypeId: '0129H000000zzzzQAA' }] }));
  assert.match(miss.out[0], /^ERROR size Size__c no layout row for record type Beta_Type on SfUiTyped__c/);
});

test('pageRequired on an object whose record types are all inactive does not ask for one to be named', { timeout: 30_000 }, async (t) => {
  const p = pageProject(t);
  const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  c.checks[0].recordType = undefined;
  fs.writeFileSync(p.file, JSON.stringify(c));
  const idle = await go(p, org({ md: ORG_MD('Required'), typed: true, typeActive: false }));
  assert.match(idle.out[0], /^PASS size Size__c \(layout Default Layout from org: Required/, idle.out.join('\n'));
  const live = await go(p, org({ md: ORG_MD('Required'), typed: true }));
  assert.match(live.out[0], /^ERROR size Size__c name a recordType: SfUiTyped__c has record types/, 'the control: an active type still has to be named');
});

test('pageRequired errors on a record type the object lacks, or one that is inactive', { timeout: 30_000 }, async (t) => {
  const p = pageProject(t);
  const run1 = async (o) => { o.beta = false; return (await go(p, o)).out[0]; };
  assert.match(await run1(org({ md: ORG_MD('Required') })), /^ERROR size Size__c no record type Beta_Type on SfUiTyped__c$/, 'the object has no record type at all');
  assert.match(await run1(org({ md: ORG_MD('Required'), typed: ['Other'] })), /^ERROR size Size__c no record type Beta_Type on SfUiTyped__c$/, 'only another one');
  assert.match(await run1(org({ md: ORG_MD('Required'), typed: true, typeActive: false })), /^ERROR size Size__c no active record type Beta_Type on SfUiTyped__c$/);
  assert.match(await run1(org({ md: ORG_MD('Required'), typed: true })), /^PASS size Size__c /, 'the control: an active one passes');
});

test('pageRequired takes Master as no record type, and shares one RecordType query per object with the other checks', { timeout: 30_000 }, async (t) => {
  const p = pageProject(t);
  const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  const named = (id, recordType) => ({ ...c.checks[0], id, recordType });
  c.checks = [named('a', 'Beta_Type'), named('b', 'Beta_Type'), named('m', 'Master')];
  fs.writeFileSync(p.file, JSON.stringify(c));
  const o = org({ md: ORG_MD('Required'), typed: true });
  const r = await go(p, o);
  assert.match(r.out[2], /^PASS m Size__c \(layout Default Layout from org: Required/, r.out.join('\n'));
  assert.equal(o.asked.filter((q) => /FROM RecordType/.test(q)).length, 1, o.asked.join('\n'));
});

test('a record type name that several rows match takes the active one, then the local one over the own namespace', { timeout: 30_000 }, async (t) => {
  const row = (Id, NamespacePrefix, IsActive) => ({ Id: `0129H000000${Id}`, DeveloperName: 'Beta_Type', NamespacePrefix, IsActive });
  const layoutRow = (id) => ({ LayoutId: `00h${id}`, Layout: { Name: id }, RecordTypeId: `0129H000000${id}QAA` });
  const pick = async (types) => {
    const p = pageProject(t);
    fs.writeFileSync(path.join(p.dir, 'sfdx-project.json'), JSON.stringify({ namespace: 'pk', packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
    const o = org({ md: ORG_MD('Required'), rows: [layoutRow('local'), layoutRow('own'), layoutRow('idle')] });
    const call = o.api.call;
    o.api.call = async (s, q) => (/FROM RecordType/.test(decodeURIComponent(q)) ? { records: types } : call(s, q));
    const r = await go(p, o);
    return { r, layout: o.asked.find((q) => /FROM Layout WHERE Id/.test(q)) };
  };
  const a = await pick([row('idle', null, false), row('own', 'pk', true), row('local', null, true)]);
  assert.match(a.layout, /Id = '00hlocal'/, `${a.layout} ${a.r.out}`);
  const b = await pick([row('own', 'pk', true), row('local', null, true)]);
  assert.match(b.layout, /Id = '00hlocal'/, `${b.layout} ${b.r.out}`);
});

test('a field not on the layout is FAIL whatever the expectation says; field-level required counts', { timeout: 30_000 }, async (t) => {
  const o = org({ md: { layoutSections: [{ layoutColumns: [{ layoutItems: [{ field: 'Name', behavior: 'Required' }] }] }] } });
  const gone = await go(pageProject(t), o);
  assert.match(gone.out[0], /^FAIL size Size__c not on layout SF UI Typed Layout \(layout SF UI Typed Layout from org; not checked: the Lightning page, /);
  const p = pageProject(t, LAYOUT_XML('Edit'), '<CustomField><required>true</required></CustomField>');
  const fieldLevel = await go(p, org());
  assert.match(fieldLevel.out[0], /^PASS size Size__c \(layout SF UI Typed Layout from branch file: Edit; field required true from branch file; not checked: the Lightning page, /);
  const describe = await go(pageProject(t, LAYOUT_XML('Edit')), org({ describe: { name: 'Size__c', nillable: false, createable: true, defaultedOnCreate: false } }));
  assert.match(describe.out[0], /field required true from org/);
  const nothing = await go(pageProject(t, LAYOUT_XML('Edit')), org({ describe: { name: 'Other__c' } }));
  assert.match(nothing.out[0], /^ERROR size Size__c no field Size__c on SfUiTyped__c/);
  assert.equal(nothing.code, 1);
});

test('a check that names a flexiPage reads that page: its uiBehavior on the branch, else in the org', { timeout: 30_000 }, async (t) => {
  const p = project(t, [{ ...page('dyn', ['flexipages/SfUi_Dyn_Typed']), flexiPage: 'SfUi_Dyn_Typed', app: 'SfUi_App', recordType: 'Master' }]);
  const org1 = org({ flexi: { flexiPageRegions: [{ itemInstances: [{ fieldInstance: { fieldItem: 'Record.Size__c', fieldInstanceProperties: [{ name: 'uiBehavior', value: 'required' }] } }] }] } });
  const r = await go(p, org1);
  assert.equal(r.out[0], 'PASS dyn Size__c (page SfUi_Dyn_Typed from org: required; readable from org; the persona gets it from app) [predicted]');
  const f = path.join(p.dir, D, 'flexipages/SfUi_Dyn_Typed.flexipage-meta.xml');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, FLEXI_XML('readonly'));
  const b = await go(p, org1);
  assert.match(b.out[0], /^FAIL dyn Size__c required is false, the requirement says true \(page SfUi_Dyn_Typed from branch file: readonly; readable from org; the persona gets it from app; field required false from org\)/);
});

// One placement of Size__c as the branch XML and as the org's Tooling JSON hold it; stage gives it a visibility rule.
const placedXml = ([ui, stage]) => `<itemInstances><fieldInstance><fieldInstanceProperties><name>uiBehavior</name><value>${ui}</value></fieldInstanceProperties><fieldItem>Record.Size__c</fieldItem><identifier>Size_${ui}</identifier>${stage ? `<visibilityRule><criteria><leftValue>{!Record.Stage__c}</leftValue><operator>EQUAL</operator><rightValue>${stage}</rightValue></criteria></visibilityRule>` : ''}</fieldInstance></itemInstances>`;
const placedJson = ([ui, stage]) => ({ fieldInstance: { fieldItem: 'Record.Size__c', identifier: `Size_${ui}`, fieldInstanceProperties: [{ name: 'uiBehavior', value: ui }], visibilityRule: stage ? { booleanFilter: null, criteria: [{ leftValue: '{!Record.Stage__c}', operator: 'EQUAL', rightValue: stage }] } : null } });
// The answer for Size__c on a page, from the branch file and from the org.
const onPage = async (t, { xml, json, required = true, describe }) => {
  const make = () => project(t, [{ ...page('dyn', ['flexipages/SfUi_Dyn_Typed']), flexiPage: 'SfUi_Dyn_Typed', app: 'SfUi_App', recordType: 'Master', expect: { required } }]);
  const p = make();
  put(p, 'flexipages/SfUi_Dyn_Typed.flexipage-meta.xml', `<FlexiPage>${xml}</FlexiPage>`);
  const o = () => org({ flexi: { flexiPageRegions: json }, ...(describe && { describe }) });
  return { 'branch file': await go(p, o()), org: await go(make(), o()) };
};
const placements = (list) => ({ xml: `<flexiPageRegions>${list.map(placedXml).join('')}<name>main</name><type>Region</type></flexiPageRegions>`, json: [{ name: 'main', type: 'Region', itemInstances: list.map(placedJson) }] });

test('pageRequired hands off when a copy the page makes required has a visibility rule, whatever the order and the expectation', { timeout: 30_000 }, async (t) => {
  for (const list of [[['required', 'Lost']], [['required', 'Lost'], ['none', 'Open']], [['none', 'Open'], ['required', 'Lost']], [['required', 'Lost'], ['required', 'Open']]]) for (const required of [true, false]) {
    for (const [from, r] of Object.entries(await onPage(t, { ...placements(list), required }))) {
      assert.match(r.out[0], /^NEEDS BROWSER dyn Size__c /, `${from} ${JSON.stringify(list)} ${r.out[0]}`);
      assert.match(r.out[0], /required only while a visibility rule shows it \(Size_required: \{!Record\.Stage__c\} EQUAL Lost/);
      assert.ok(r.out[0].includes(`page SfUi_Dyn_Typed from ${from}: `), r.out[0]);
      assert.equal(r.code, 0);
    }
  }
});

test('pageRequired hands off when the page makes one copy of the field required and another not', { timeout: 30_000 }, async (t) => {
  for (const list of [[['required'], ['none']], [['readonly'], ['required']], [['required'], ['none', 'Open']]]) {
    for (const r of Object.values(await onPage(t, placements(list)))) assert.match(r.out[0], new RegExp(`^NEEDS BROWSER dyn Size__c the page's 2 copies of the field differ in required: only the rendered page answers .*: ${list[0][0]} \\| ${list[1][0]};`), r.out[0]);
  }
});

test('pageRequired still answers when the copies agree with no rule, or no copy is required', { timeout: 30_000 }, async (t) => {
  for (const r of Object.values(await onPage(t, placements([['required'], ['required']])))) assert.match(r.out[0], /^PASS dyn Size__c \(page SfUi_Dyn_Typed from (org|branch file): required \| required;/);
  // A rule on a copy that is not required cannot make the field required.
  for (const r of Object.values(await onPage(t, { ...placements([['none', 'Open'], ['readonly', 'Lost']]), required: false }))) assert.match(r.out[0], /^PASS dyn Size__c \(page SfUi_Dyn_Typed from (org|branch file): none \| readonly;.*field required false from org/);
});

test('pageRequired hands off for a required field in a container that has a visibility rule', { timeout: 30_000 }, async (t) => {
  const rule = '<visibilityRule><criteria><leftValue>{!Record.Stage__c}</leftValue><operator>EQUAL</operator><rightValue>Lost</rightValue></criteria></visibilityRule>';
  const xml = (r) => `<flexiPageRegions>${placedXml(['required'])}<name>Facet-1</name><type>Facet</type></flexiPageRegions><flexiPageRegions><itemInstances><componentInstance><componentInstanceProperties><name>columns</name><value>Facet-1</value></componentInstanceProperties><componentName>flexipage:fieldSection</componentName><identifier>details</identifier>${r}</componentInstance></itemInstances><name>main</name><type>Region</type></flexiPageRegions>`;
  const json = (r) => [{ name: 'Facet-1', type: 'Facet', itemInstances: [placedJson(['required'])] }, { name: 'main', type: 'Region', itemInstances: [{ componentInstance: { componentName: 'flexipage:fieldSection', identifier: 'details', componentInstanceProperties: [{ name: 'columns', value: 'Facet-1' }], visibilityRule: r } }] }];
  const ruled = await onPage(t, { xml: xml(rule), json: json({ booleanFilter: null, criteria: [{ leftValue: '{!Record.Stage__c}', operator: 'EQUAL', rightValue: 'Lost' }] }) });
  for (const r of Object.values(ruled)) assert.match(r.out[0], /^NEEDS BROWSER dyn Size__c .*\(details: \{!Record\.Stage__c\} EQUAL Lost\)/, r.out[0]);
  // Control: the same section with no rule.
  for (const r of Object.values(await onPage(t, { xml: xml(''), json: json(null) }))) assert.match(r.out[0], /^PASS dyn Size__c /, r.out[0]);
});

test('pageRequired answers a field required at field level from the field, whatever rule or copy the page has', { timeout: 30_000 }, async (t) => {
  const describe = { name: 'Size__c', nillable: false, createable: true, defaultedOnCreate: false };
  for (const list of [[['required', 'Lost']], [['required'], ['none']]]) for (const r of Object.values(await onPage(t, { ...placements(list), describe }))) assert.match(r.out[0], /^PASS dyn Size__c \(.*field required true from org\)/, r.out[0]);
});

test('a flexiPage check that names a record type the object lacks, or one inactive, is an ERROR; a real one or Master passes', { timeout: 30_000 }, async (t) => {
  const flexi = { flexiPageRegions: [{ itemInstances: [{ fieldInstance: { fieldItem: 'Record.Size__c', fieldInstanceProperties: [{ name: 'uiBehavior', value: 'required' }] } }] }] };
  const once = (recordType, o = {}) => go(project(t, [{ ...page('dyn', ['flexipages/SfUi_Dyn_Typed']), flexiPage: 'SfUi_Dyn_Typed', app: 'SfUi_App', recordType }]), org({ flexi, typed: true, ...o }));
  const none = await once('No_Such_Type');
  assert.equal(none.code, 1, none.out.join('\n'));
  assert.match(none.out[0], /^ERROR dyn Size__c no record type No_Such_Type on SfUiTyped__c/);
  assert.match((await once('Beta_Type', { typeActive: false })).out[0], /^ERROR dyn Size__c no active record type Beta_Type/);
  for (const rt of ['Beta_Type', 'Master']) assert.match((await once(rt)).out[0], /^PASS dyn Size__c \(page SfUi_Dyn_Typed from org/, rt);

  // A record type only the branch adds is read from its file: active passes, inactive is an ERROR, whatever the org lacks.
  const branchRt = async (active) => {
    const p = project(t, [{ ...page('dyn', ['flexipages/SfUi_Dyn_Typed']), flexiPage: 'SfUi_Dyn_Typed', app: 'SfUi_App', recordType: 'New_RT' }]);
    put(p, 'objects/SfUiTyped__c/recordTypes/New_RT.recordType-meta.xml', `<RecordType><active>${active}</active><label>New</label></RecordType>`);
    return (await go(p, org({ flexi, typed: true }))).out[0];
  };
  assert.match(await branchRt(true), /^PASS dyn Size__c \(page SfUi_Dyn_Typed from org/);
  assert.match(await branchRt(false), /^ERROR dyn Size__c no active record type New_RT on SfUiTyped__c/);
});

test('a page check that names its flexiPage with the own namespace prefix reads the unprefixed branch file', { timeout: 30_000 }, async (t) => {
  const p = project(t, [{ ...page('dyn', ['flexipages/SfUi_Dyn_Typed']), flexiPage: 'ns__SfUi_Dyn_Typed', app: 'SfUi_App', recordType: 'Master' }]);
  inNamespace(p, 'ns');
  const f = path.join(p.dir, D, 'flexipages/SfUi_Dyn_Typed.flexipage-meta.xml');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, FLEXI_XML('required'));
  assert.match((await go(p, org({}))).out[0], /^PASS dyn Size__c \(page ns__SfUi_Dyn_Typed from branch file: required;/);
});

test('pageRequired on a flexiPage is an ERROR naming both pages when the persona gets another page in the app', { timeout: 30_000 }, async (t) => {
  const flexi = { flexiPageRegions: [{ itemInstances: [{ fieldInstance: { fieldItem: 'Record.Size__c', fieldInstanceProperties: [{ name: 'uiBehavior', value: 'required' }] } }] }] };
  const p = project(t, [{ ...page('dyn', ['flexipages/SfUi_Dyn_Typed']), flexiPage: 'SfUi_Dyn_Typed', app: 'SfUi_App' }]);
  // The persona's profile row sends Beta_Type to another page; the control's row sends it to the named one.
  const appMd = (content) => ({ actionOverrides: [view('SfUi_Dyn_Typed', 'SfUiTyped__c')], profileActionOverrides: [{ ...view(content, 'SfUiTyped__c'), profile: 'StandardAul', recordType: 'SfUiTyped__c.Beta_Type' }] });
  const other = await go(p, org({ flexi, typed: true, appMd: appMd('SfUi_Typed_AppRtProfile_Page') }));
  assert.equal(other.code, 1);
  assert.match(other.out[0], /^ERROR dyn Size__c Standard Platform User \(profile StandardAul\) gets SfUi_Typed_AppRtProfile_Page \(appProfile\) for SfUiTyped__c Beta_Type in SfUi_App, not SfUi_Dyn_Typed$/, other.out.join('\n'));
  const same = await go(p, org({ flexi, typed: true, appMd: appMd('SfUi_Dyn_Typed') }));
  assert.equal(same.out[0], 'PASS dyn Size__c (page SfUi_Dyn_Typed from org: required; readable from org; the persona gets it from appProfile) [predicted]');
});

test('pageRequired on a flexiPage is an ERROR naming the persona and the app when the persona cannot open the app; a layout check asks no app', { timeout: 30_000 }, async (t) => {
  const flexi = { flexiPageRegions: [{ itemInstances: [{ fieldInstance: { fieldItem: 'Record.Size__c', fieldInstanceProperties: [{ name: 'uiBehavior', value: 'required' }] } }] }] };
  const p = project(t, [{ ...page('dyn', ['flexipages/SfUi_Dyn_Typed']), flexiPage: 'SfUi_Dyn_Typed', app: 'SfUi_App', recordType: 'Master' }]);
  // Control: the profile's own set gives the app, so the verdict is the page's.
  assert.match((await go(p, org({ flexi }))).out[0], /^PASS dyn Size__c \(page SfUi_Dyn_Typed from org: required;/);
  const none = await go(p, org({ flexi, appSets: [] }));
  assert.equal(none.code, 1, none.out.join('\n'));
  assert.equal(none.out[0], 'ERROR dyn Size__c Standard Platform User cannot open app SfUi_App: its profile and permission sets give no visibility of it');
  // The page comes first: an app the org lacks is named as missing, not as one the persona cannot open.
  assert.match((await go(p, org({ flexi, appSets: [], appMd: null }))).out[0], /^ERROR dyn Size__c no app SfUi_App on the branch or in the org/);
  // A layout check names no app: no TabSet row is read and the layout decides.
  const o = org({ md: ORG_MD('Required'), appSets: [] });
  assert.match((await go(pageProject(t), o)).out[0], /^PASS size Size__c \(layout SF UI Typed Layout from org/);
  assert.equal(o.asked.filter((q) => /SetupEntityType = 'TabSet'/.test(q)).length, 0, o.asked.join('\n'));
});

test('the fixture check file is valid and every item it covers is a file in the fixture', () => {
  const file = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixture/verify-checks.json'), 'utf8'));
  // With its project, as main reads it: a screen-flow check there gives no cases.
  assert.deepEqual(verify.badChecks(file, verify.loadProject(path.join(__dirname, 'fixture/verify-checks.json'))), []);
  const proj = { dirs: ['force-app'] };
  const keys = new Set(fs.readdirSync(path.join(__dirname, 'fixture/force-app'), { recursive: true }).map((f) => verify.itemOf(`force-app/${f}`, proj)?.key));
  const covers = file.checks.flatMap((c) => c.covers);
  assert.equal(covers.length, 27);
  assert.deepEqual(covers.filter((k) => !keys.has(k)), []);
});

// The fixture org's profiles hold no SfUi_App TabSet row (System Administrator measured 2026-12-03), so a branch set must give it.
test('every fixture componentVisible persona holds a branch set that makes its app visible', () => {
  const sets = path.join(__dirname, 'fixture/force-app/main/default/permissionsets');
  const gives = (set, app) => { const f = path.join(sets, `${set}.permissionset-meta.xml`); return fs.existsSync(f) && new RegExp(`<application>${app}</application><visible>true</visible>`).test(fs.readFileSync(f, 'utf8')); };
  const vis = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixture/verify-checks.json'), 'utf8')).checks.filter((c) => c.kind === 'componentVisible');
  assert.equal(vis.length, 5);
  assert.deepEqual(vis.filter((c) => !c.persona.permissionSets.some((s) => gives(s, c.app))).map((c) => c.id), []);
});

// ---- against an org: SF_TESTER_ORG names a scratch org with test/fixture deployed; these are skipped without it ----
const ORG = process.env.SF_TESTER_ORG;
// Two validates per test: most run one, and the rest of verify is unmeasured on an org; a test that runs more passes its own.
const live = { skip: !ORG && 'set SF_TESTER_ORG to a scratch org with test/fixture deployed', timeout: require('./live').liveTimeout(2) };
const FIXTURE_DIR = path.join(__dirname, 'fixture');

test('verify on the fixture with no --since is all green', live, async () => {
  const r = await run(['verify', '--org', ORG, '--checks', path.join(FIXTURE_DIR, 'verify-checks.json')], { sf: undefined, connect: undefined });
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.equal(r.out.at(-1), 'changed 0, covered 0, uncovered 0, ran 36, passed 35, failed 0, needs browser 1');
});

test('an unprefixed name of a managed set is an ERROR that names the set back, from the org and from the generated Apex', live, async (t) => {
  const dir = fixtureCopy(t, 'verify-hint-');
  const persona = { profile: 'Standard Platform User', permissionSets: ['SalesConsoleUser'] };
  const base = JSON.parse(fs.readFileSync(path.join(dir, 'verify-checks.json'), 'utf8')).checks;
  const checks = ['probe-count-rule', 'typed-size-required'].map((id) => ({ ...base.find((c) => c.id === id), persona }));
  fs.writeFileSync(path.join(dir, 'verify-checks.json'), JSON.stringify({ checks }));
  const r = await run(['verify', '--org', ORG, '--checks', path.join(dir, 'verify-checks.json')], { sf: undefined, connect: undefined });
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.ok(r.out.some((l) => /^ERROR typed-size-required .*not found: SalesConsoleUser; did you mean force__SalesConsoleUser\? \(requirement/.test(l)), r.out.join('\n'));
  assert.ok(r.out.some((l) => /^ERROR probe-count-rule .*not found: SalesConsoleUser; did you mean force__SalesConsoleUser\?/.test(l)), r.out.join('\n'));
});

test('a persona that names a muting set is an ERROR that says so, from the generated Apex', live, async (t) => {
  const dir = fixtureCopy(t, 'verify-mute-hint-');
  const base = JSON.parse(fs.readFileSync(path.join(dir, 'verify-checks.json'), 'utf8')).checks;
  const checks = [{ ...base.find((c) => c.id === 'probe-count-rule'), persona: { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe_Mute'] } }];
  fs.writeFileSync(path.join(dir, 'verify-checks.json'), JSON.stringify({ checks }));
  const r = await run(['verify', '--org', ORG, '--checks', path.join(dir, 'verify-checks.json')], { sf: undefined, connect: undefined });
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.ok(r.out.some((l) => /^ERROR probe-count-rule .*not found: SfUi_Probe_Mute; it is a muting set, name its group/.test(l)), r.out.join('\n'));
});

// A group's own set carries the group's name; the setup assigns the group itself, by PermissionSetGroupId.
// Not a red proof: assigning the group's own set also passed here (sfui-pool-1, 2026-12-01); the generated-text test is.
test('a persona that names a group runs a record check as a member of the group', live, async (t) => {
  const dir = fixtureCopy(t, 'verify-group-persona-');
  const base = JSON.parse(fs.readFileSync(path.join(dir, 'verify-checks.json'), 'utf8')).checks;
  const checks = [{ ...base.find((c) => c.id === 'probe-count-rule'), persona: { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe_Group'] } }];
  fs.writeFileSync(path.join(dir, 'verify-checks.json'), JSON.stringify({ checks }));
  const r = await run(['verify', '--org', ORG, '--checks', path.join(dir, 'verify-checks.json')], { sf: undefined, connect: undefined });
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith('PASS probe-count-rule')), r.out.join('\n'));
});

// The fixture in a temp dir, less its .sf and .sfdx state, removed when the test ends.
function fixtureCopy(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(FIXTURE_DIR, dir, { recursive: true, filter: (f) => !/\/\.sf(dx)?(\/|$)/.test(f) });
  return dir;
}

// A copy of the fixture as a git repo with one commit, a change applied and staged, then verify --since HEAD.
async function changed(t, edit, extra = [], checks) {
  const dir = fixtureCopy(t, 'verify-red-');
  if (checks) fs.writeFileSync(path.join(dir, 'verify-checks.json'), JSON.stringify({ checks }));
  const git = (...a) => require('node:child_process').execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  edit((f) => path.join(dir, D, f));
  git('add', '-A');
  return run(['verify', '--org', ORG, '--checks', path.join(dir, 'verify-checks.json'), '--since', 'HEAD', ...extra], { sf: undefined, connect: undefined });
}
const rewrite = (f, from, to) => { const s = fs.readFileSync(f, 'utf8'); assert.ok(s.includes(from), `${from} is in ${f}`); fs.writeFileSync(f, s.replace(from, to)); };

test('red proof: weakening SfUi_Count_Not_Negative goes red', live, async (t) => {
  const r = await changed(t, (at) => rewrite(at(`${RULE}.validationRule-meta.xml`), 'Count__c &lt; 0', 'Count__c &lt; -100'));
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith('FAIL probe-count-rule rejects negative')), r.out.join('\n'));
});

test('red proof: a carried repo test that fails turns verify red and is named in a row of its own, beside a case that fails or passes', live, async (t) => {
  const cls = (n, src) => (at) => { fs.writeFileSync(at(`classes/${n}.cls`), src); fs.writeFileSync(at(`classes/${n}.cls-meta.xml`), '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>66.0</apiVersion><status>Active</status></ApexClass>\n'); };
  const carry = (at) => {
    cls('SfUiCarried', 'public class SfUiCarried { public static Integer one() { return 1; } }')(at);
    cls('SfUiCarriedTest', "@IsTest private class SfUiCarriedTest { @IsTest static void t() { System.assertEquals(2, SfUiCarried.one(), 'carried test fails on purpose'); } }")(at);
  };
  const named = (r) => r.out.some((l) => /^ERROR carried SfUiCarriedTest\.t carried test failed: .*carried test fails on purpose/.test(l));
  const r = await changed(t, (at) => { rewrite(at(`${RULE}.validationRule-meta.xml`), 'A business rule', 'A carried-test business rule'); carry(at); }, ['--only', '^probe-count-rule$']);
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.ok(named(r), r.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith('PASS probe-count-rule rejects negative')), r.out.join('\n'));
  // A weakened rule beside it: the case FAIL stands, and the carried test is still named.
  const mixed = await changed(t, (at) => { rewrite(at(`${RULE}.validationRule-meta.xml`), 'Count__c &lt; 0', 'Count__c &lt; -5'); carry(at); }, ['--only', '^probe-count-rule$']);
  assert.ok(mixed.out.some((l) => l.startsWith('FAIL probe-count-rule rejects negative')), mixed.out.join('\n'));
  assert.ok(named(mixed), mixed.out.join('\n'));
});

test('red proof: Size__c back to Edit on SF UI Typed Layout goes red', live, async (t) => {
  const r = await changed(t, (at) => rewrite(at('layouts/SfUiTyped__c-SF UI Typed Layout.layout-meta.xml'), '<behavior>Required</behavior><field>Size__c', '<behavior>Edit</behavior><field>Size__c'));
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith('FAIL typed-size-required Size__c required is false')), r.out.join('\n'));
});

test('green proof: a description edit on the rule and a help text edit on Size__c stay green', live, async (t) => {
  const r = await changed(t, (at) => {
    rewrite(at(`${RULE}.validationRule-meta.xml`), '<description>A business rule', '<description>An edited business rule');
    rewrite(at('objects/SfUiTyped__c/fields/Size__c.field-meta.xml'), '<label>Size</label>', '<inlineHelpText>How many</inlineHelpText>\n    <label>Size</label>');
  });
  assert.equal(r.code, 0, r.out.join('\n'));
  // The rule and Size__c are changed and covered; their three checks run four cases and all pass.
  assert.equal(r.out.at(-1), 'changed 2, covered 2, uncovered 0, ran 4, passed 4, failed 0', r.out.join('\n'));
});

const GATED_FILE = 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml';

test('red proof: a rule that hides the component from every user goes red', live, async (t) => {
  const r = await changed(t, (at) => rewrite(at(GATED_FILE), '<rightValue>High</rightValue>', '<rightValue>Nobody</rightValue>'));
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith('FAIL dyn-more-gated shown when High and open')), r.out.join('\n'));
});

test('red proof: stripping the custom permission from SfUi_Probe hides the component and goes red', live, async (t) => {
  const r = await changed(t, (at) => rewrite(at('permissionsets/SfUi_Probe.permissionset-meta.xml'), '    <customPermissions><enabled>true</enabled><name>SfUi_See_More</name></customPermissions>\n', ''));
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith('FAIL dyn-more-gated shown when High and open')), r.out.join('\n'));
});

test('green proof: a label edit on the gated page stays green', live, async (t) => {
  const r = await changed(t, (at) => rewrite(at(GATED_FILE), '<masterLabel>SF UI Dyn Gated Page</masterLabel>', '<masterLabel>SF UI Dyn Gated Page Renamed</masterLabel>'));
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.equal(r.out.at(-1), 'changed 1, covered 1, uncovered 0, ran 5, passed 5, failed 0', r.out.join('\n'));
});

const GATE_FILE = 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml';

test('red proof: a dynamic action rule that hides Delete from every persona, administrator included, goes red', live, async (t) => {
  const r = await changed(t, (at) => rewrite(at(GATE_FILE), '<rightValue>High</rightValue>', '<rightValue>Nobody</rightValue>'));
  assert.equal(r.code, 1, r.out.join('\n'));
  for (const id of ['gate-delete-action', 'gate-delete-action-user']) assert.ok(r.out.some((l) => l.startsWith(`FAIL ${id} offered when High`)), r.out.join('\n'));
});

test('green proof: a label edit on the gate page stays green', live, async (t) => {
  const r = await changed(t, (at) => rewrite(at(GATE_FILE), '<masterLabel>SF UI Gate Record Page</masterLabel>', '<masterLabel>SF UI Gate Record Page Renamed</masterLabel>'));
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.equal(r.out.at(-1), 'changed 1, covered 1, uncovered 0, ran 7, passed 7, failed 0', r.out.join('\n'));
});

test('red proof: stripping the class grant from SfUi_Probe goes red and names the class API version', live, async (t) => {
  const r = await changed(t, (at) => rewrite(at('permissionsets/SfUi_Probe.permissionset-meta.xml'), '    <classAccesses><apexClass>SfUiProbeController</apexClass><enabled>true</enabled></classAccesses>\n', ''));
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith('FAIL probe-class-access SfUiProbeController') && l.includes('class API 66.0')), r.out.join('\n'));
});

test('green proof: a description edit on SfUi_Probe keeps the class check green', live, async (t) => {
  const r = await changed(t, (at) => rewrite(at('permissionsets/SfUi_Probe.permissionset-meta.xml'), '<label>SF UI Probe</label>', '<description>An edited probe set</description>\n    <label>SF UI Probe</label>'));
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith('PASS probe-class-access SfUiProbeController')), r.out.join('\n'));
});

// A check whose persona names a fixture group holding SfUi_Probe; it covers SfUi_Probe, which no persona names.
const groupClass = (group) => [{ id: 'group-class-access', kind: 'classAccess', requirement: 'A group user can call the probe controller', covers: ['classes/SfUiProbeController', 'permissionsets/SfUi_Probe'], persona: { profile: 'Standard Platform User', permissionSets: [group] }, class: 'SfUiProbeController', expect: { access: true } }];
const SET_FILE = 'permissionsets/SfUi_Probe.permissionset-meta.xml';
const CLASS_GRANT = '    <classAccesses><apexClass>SfUiProbeController</apexClass><enabled>true</enabled></classAccesses>\n';

test('red and green proof: a group member set is covered and read from the branch; a muted group\'s muting set takes its grant away', { ...live, timeout: require('./live').liveTimeout(5) }, async (t) => {
  const green = await changed(t, (at) => rewrite(at(SET_FILE), '<label>SF UI Probe</label>', '<description>An edited probe set</description>\n    <label>SF UI Probe</label>'), [], groupClass('SfUi_Probe_Group'));
  assert.equal(green.code, 0, green.out.join('\n'));
  assert.ok(green.out.includes('PASS group-class-access SfUiProbeController (branch permission set SfUi_Probe in group SfUi_Probe_Group; class API 66.0 from branch) [predicted]'), green.out.join('\n'));
  const red = await changed(t, (at) => rewrite(at(SET_FILE), CLASS_GRANT, ''), [], groupClass('SfUi_Probe_Group'));
  assert.equal(red.code, 1, red.out.join('\n'));
  assert.ok(red.out.some((l) => l.startsWith('FAIL group-class-access SfUiProbeController Standard Platform User + SfUi_Probe_Group cannot call')), red.out.join('\n'));
  assert.equal(red.out.at(-1), 'changed 1, covered 1, uncovered 0, ran 1, passed 0, failed 1', red.out.join('\n'));
  // SfUi_Probe_Mute mutes the class SfUi_Probe grants: the muted group cannot call it, and dropping that row on the branch lets it.
  const describe = (at) => rewrite(at(SET_FILE), '<label>SF UI Probe</label>', '<description>An edited probe set</description>\n    <label>SF UI Probe</label>');
  const muted = await changed(t, describe, [], groupClass('SfUi_Probe_Muted_Group'));
  assert.equal(muted.code, 1, muted.out.join('\n'));
  assert.ok(muted.out.some((l) => l.startsWith('FAIL group-class-access SfUiProbeController Standard Platform User + SfUi_Probe_Muted_Group cannot call')), muted.out.join('\n'));
  const deny = groupClass('SfUi_Probe_Muted_Group').map((c) => ({ ...c, expect: { access: false } }));
  const denied = await changed(t, describe, [], deny);
  assert.equal(denied.code, 0, denied.out.join('\n'));
  const unmuted = await changed(t, (at) => { describe(at); rewrite(at('mutingpermissionsets/SfUi_Probe_Mute.mutingpermissionset-meta.xml'), CLASS_GRANT, ''); }, [], groupClass('SfUi_Probe_Muted_Group'));
  assert.ok(unmuted.out.includes('PASS group-class-access SfUiProbeController (branch permission set SfUi_Probe in group SfUi_Probe_Muted_Group; class API 66.0 from branch) [predicted]'), unmuted.out.join('\n'));
});

// SfUi_Probe_Mute mutes Grade__c and SfUiDyn__c, which SfUi_Probe grants and no live check reads through the muted group.
test('the org holds a muting set\'s field and object rows under its 0QM id, and its group\'s own set lacks them', live, async () => {
  const api = require('../src/api');
  const rest = async (q) => (await api.call(s, `/query?q=${encodeURIComponent(q)}`, { as: 'admin' })).records;
  const s = await verify.defaultConnect(ORG, api);
  const [mute] = await rest("SELECT Id FROM MutingPermissionSet WHERE DeveloperName = 'SfUi_Probe_Mute'");
  assert.match(mute.Id, /^0QM/);
  const field = (id) => rest(`SELECT Id FROM FieldPermissions WHERE Field = 'SfUiTyped__c.Grade__c' AND PermissionsRead = true AND ParentId = '${id}'`);
  const object = (id) => rest(`SELECT Id FROM ObjectPermissions WHERE SobjectType = 'SfUiDyn__c' AND PermissionsRead = true AND ParentId = '${id}'`);
  assert.equal((await field(mute.Id)).length, 1, 'the muted field row, by the 0QM id');
  assert.equal((await object(mute.Id)).length, 1, 'the muted object row, by the 0QM id');
  const own = async (g) => (await rest(`SELECT Id FROM PermissionSet WHERE Name = '${g}' AND Type = 'Group'`))[0].Id;
  const [muted, plain] = [await own('SfUi_Probe_Muted_Group'), await own('SfUi_Probe_Group')];
  assert.deepEqual([(await field(muted)).length, (await object(muted)).length], [0, 0], 'the muted group\'s own set has the grants less the muting');
  assert.deepEqual([(await field(plain)).length, (await object(plain)).length], [1, 1], 'control: the group with no muting keeps them');
});

test('verify reads an org-only muting set\'s field row by its 0QM id: the muted group cannot read Grade__c', live, async (t) => {
  const grade = (group) => [{ id: 'muted-grade', kind: 'pageRequired', requirement: 'Grade is optional on the Beta form', covers: ['objects/SfUiTyped__c/fields/Grade__c'], persona: { profile: 'Standard Platform User', permissionSets: [group] }, object: 'SfUiTyped__c', recordType: 'Beta_Type', field: 'Grade__c', expect: { required: false } }];
  // The member and muting files go, so the group file's names are read from the org by id.
  const runIt = async (group) => {
    const dir = fixtureCopy(t, 'verify-mute-');
    fs.writeFileSync(path.join(dir, 'verify-checks.json'), JSON.stringify({ checks: grade(group) }));
    for (const f of [SET_FILE, 'mutingpermissionsets/SfUi_Probe_Mute.mutingpermissionset-meta.xml']) fs.rmSync(path.join(dir, D, f));
    return run(['verify', '--org', ORG, '--checks', path.join(dir, 'verify-checks.json')], { sf: undefined, connect: undefined });
  };
  const muted = await runIt('SfUi_Probe_Muted_Group');
  assert.ok(muted.out.some((l) => l.startsWith('FAIL muted-grade Grade__c Standard Platform User + SfUi_Probe_Muted_Group cannot read Grade__c')), muted.out.join('\n'));
  const plain = await runIt('SfUi_Probe_Group');
  assert.ok(plain.out.some((l) => l.startsWith('PASS muted-grade Grade__c') && l.includes('readable from org member of branch group SfUi_Probe_Group')), plain.out.join('\n'));
});

test('red proof: a group file that takes SfUi_Probe out of the group leaves it uncovered, and its grant no longer counts', live, async (t) => {
  const swap = (at) => { rewrite(at(SET_FILE), '<label>SF UI Probe</label>', '<description>An edited probe set</description>\n    <label>SF UI Probe</label>'); rewrite(at('permissionsetgroups/SfUi_Probe_Group.permissionsetgroup-meta.xml'), '<permissionSets>SfUi_Probe</permissionSets>', '<permissionSets>SfUi_Gate_NoteOnly</permissionSets>'); };
  const r = await changed(t, swap, [], groupClass('SfUi_Probe_Group'));
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.ok(r.out.includes('UNCOVERED permissionsets/SfUi_Probe: group-class-access cover it but do not read it'), r.out.join('\n'));
  // With no --since the check runs, and the group is judged from its file's members.
  const dir = fixtureCopy(t, 'verify-group-');
  fs.writeFileSync(path.join(dir, 'verify-checks.json'), JSON.stringify({ checks: groupClass('SfUi_Probe_Group') }));
  swap((f) => path.join(dir, D, f));
  const all = await run(['verify', '--org', ORG, '--checks', path.join(dir, 'verify-checks.json')], { sf: undefined, connect: undefined });
  assert.ok(all.out.some((l) => l.startsWith('FAIL group-class-access SfUiProbeController Standard Platform User + SfUi_Probe_Group cannot call')), all.out.join('\n'));
});

test('red proof: a changed validation rule no check covers is UNCOVERED', live, async (t) => {
  const r = await changed(t, (at) => {
    const rule = fs.readFileSync(at(`${RULE}.validationRule-meta.xml`), 'utf8').replace('SfUi_Count_Not_Negative', 'SfUi_Brand_New');
    fs.writeFileSync(at('objects/SfUiProbe__c/validationRules/SfUi_Brand_New.validationRule-meta.xml'), rule);
  });
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.ok(r.out.includes('UNCOVERED objects/SfUiProbe__c/validationRules/SfUi_Brand_New'), r.out.join('\n'));
});

test('an UNCOVERED item alone makes the run red, with every selected check passing', { timeout: 30_000 }, async (t) => {
  const two = rec('count-rule', [RULE], { cases: THREE.cases.slice(0, 2) });
  const { dir, file } = project(t, [two]);
  const sf = async (args) => (args[2] === 'validate' ? OK_ENVELOPE : REPORT);
  touch(dir, [`${D}${RULE}.validationRule-meta.xml`, `${D}objects/SfUiProbe__c/fields/Gone__c.field-meta.xml`]);
  const git = gitOf([`${D}${RULE}.validationRule-meta.xml`, `${D}objects/SfUiProbe__c/fields/Gone__c.field-meta.xml`]);
  const r = await run(['verify', '--org', 'o', '--checks', file, '--since', 'main'], { git, sf });
  assert.equal(r.out.at(-1), 'changed 2, covered 1, uncovered 1, ran 2, passed 2, failed 0');
  assert.equal(r.code, 1);
});

test('a package path written ./force-app, force-app/ or with a backslash still matches git paths', { timeout: 30_000 }, (t) => {
  for (const written of ['./force-app', 'force-app/', 'force-app\\', '.\\force-app\\', './force-app//']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: written }], sourceApiVersion: '66.0' }));
    fs.writeFileSync(path.join(dir, 'checks.json'), '{}');
    const proj = verify.loadProject(path.join(dir, 'checks.json'));
    assert.equal(verify.itemOf(`${D}${RULE}.validationRule-meta.xml`, proj)?.key, RULE, written);
  }
});

test('an sfdx-project.json of the wrong shape is bad usage; one with no packageDirectories has none', { timeout: 30_000 }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sfdx-project.json');
  for (const json of ['null', '[]', '{"packageDirectories":{}}', '{"packageDirectories":[{"package":"x"}]}']) {
    fs.writeFileSync(file, json);
    assert.throws(() => verify.loadProject(path.join(dir, 'checks.json')), (e) => e instanceof verify.Usage && /has no valid packageDirectories/.test(e.message), json);
  }
  fs.writeFileSync(file, '{}');
  assert.deepEqual(verify.readProject(file).dirs, [], 'control: no key');
});

test('--only that filters out every check covering a changed item prints NOT RUN for it and counts it, not red', { timeout: 30_000 }, async (t) => {
  const due = 'objects/SfUiProbe__c/validationRules/SfUi_Due_Not_Before_2000';
  const { dir, file } = project(t, [rec('count-rule', [RULE], { cases: THREE.cases.slice(0, 2) }), rec('due-rule', [due], { cases: THREE.cases.slice(0, 2) })]);
  const files = [`${D}${RULE}.validationRule-meta.xml`, `${D}${due}.validationRule-meta.xml`];
  touch(dir, files);
  const sf = async (args) => (args[2] === 'validate' ? OK_ENVELOPE : REPORT);
  const r = await run(['verify', '--org', 'o', '--checks', file, '--since', 'main', '--only', '^count-rule$'], { git: gitOf(files), sf });
  assert.ok(r.out.includes(`NOT RUN ${due} (--only)`), r.out.join('\n'));
  assert.ok(!r.out.includes(`NOT RUN ${RULE} (--only)`));
  assert.equal(r.out.at(-1), 'changed 2, covered 2, uncovered 0, ran 2, passed 2, failed 0, not run 1');
  assert.equal(r.code, 0);
});

test('pageRequired fails a field the persona cannot read, from the profile set, named sets and a group\'s own set', { timeout: 30_000 }, async (t) => {
  const p = pageProject(t, LAYOUT_XML('Required'));
  const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  c.checks[0].persona = { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe'] };
  fs.writeFileSync(p.file, JSON.stringify(c));
  const o = org({ readable: false });
  const r = await go(p, o);
  assert.match(r.out[0], /^FAIL size Size__c Standard Platform User \+ SfUi_Probe cannot read Size__c/);
  assert.equal(r.code, 1);
  const fls = o.asked.find((q) => /FROM FieldPermissions/.test(q));
  assert.match(fls, /Field = 'SfUiTyped__c\.Size__c' AND PermissionsRead = true AND ParentId IN \('0PSprofile','0PSnamed'\)/);
  // An org group with no member on the branch is read through its own set of Type Group, which holds its members' grants less its muting.
  const grp = org({ groupSet: true, members: [['SfUi_Probe', 'A'], ['SfUi_Probe', 'B']] });
  assert.equal((await go(p, grp)).code, 0);
  assert.match(grp.asked.find((q) => /FROM FieldPermissions/.test(q)), /IN \('0PSprofile','0PSnamed'\)/);
  const gone = await go(p, org({ setFound: false }));
  assert.match(gone.out[0], /^ERROR size Size__c permission set or group not found: SfUi_Probe$/);
  const hint = await go(p, org({ setFound: false, managed: { sets: ['pkg'], groups: ['pkg', 'other'] } }));
  assert.match(hint.out[0], /^ERROR size Size__c permission set or group not found: SfUi_Probe; did you mean pkg__SfUi_Probe or other__SfUi_Probe\?$/, 'named back, never taken');
  const mute = await go(p, org({ setFound: false, mutingSet: true, managed: { sets: ['pkg'], groups: [] } }));
  assert.match(mute.out[0], /not found: SfUi_Probe; it is a muting set, name its group$/, 'a muting set named directly is named as one, not as a typo');
  const down = org({ setFound: false });
  const call = down.api.call;
  down.api.call = async (x, q) => (/NamespacePrefix != null/.test(decodeURIComponent(q)) ? Promise.reject(new Error('HTTP 503')) : call(x, q));
  assert.match((await go(p, down)).out[0], /not found: SfUi_Probe; the hint lookup failed: HTTP 503$/, 'a failed hint keeps the cause');
  const named = project(t, [{ ...page('size', [LAYOUT]), persona: { profile: 'Standard Platform User', permissionSets: ['zz__SfUi_Probe'] } }]);
  const pre = org({ setFound: false, managed: { sets: ['pkg'], groups: [] } });
  assert.match((await go(named, pre)).out[0], /not found: zz__SfUi_Probe$/, 'a prefixed name gets no hint');
  assert.ok(!pre.asked.some((q) => /NamespacePrefix != null/.test(q)), 'and asks nothing more');
  const asked = org({ setFound: false });
  await go(p, asked);
  assert.ok(asked.asked.some((q) => /FROM PermissionSet WHERE Name = 'SfUi_Probe' AND NamespacePrefix != null AND IsOwnedByProfile = false$/.test(q)), 'no dead Type filter: ' + asked.asked.join('\n'));
});

// Why a yes of the persona + SfUi_Probe that only this session-based set gives is the page's; miss: what a Login As session may show.
const onlySession = (can, miss) => `session-based source: valid only in the session that activates it: Standard Platform User + SfUi_Probe ${can} only in a session that activates SfUi_Probe; sf_login_as runs no login flow, so its session may not activate SfUi_Probe: ${miss} there is not a FAIL`;
// A componentVisible answer that a session can change: the line names the session-based sets that can, and says nothing of what is enough.
const inWhich = (sets) => `the answer can depend on ${sets.length > 1 ? `which of ${sets.join(', ')} the session activates` : `whether the session activates ${sets[0]}`}`;
const visibleBy = (sets, says, miss) => `has ${says}, and ${inWhich(sets)}; sf_login_as runs no login flow, so its session may not activate ${sets.join(', ')}: ${miss} there is not a FAIL`;
const NAMED = { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe'] };
const onlyProbe = (says, miss) => `session-based source: Standard Platform User + SfUi_Probe ${visibleBy(['SfUi_Probe'], says, miss)}`;

test('pageRequired: a PASS on a field only a session-based set lets the persona read is NEEDS BROWSER naming the set; another source, or a FAIL, is unchanged', { timeout: 30_000 }, async (t) => {
  const go1 = async (o, { required = true, behavior = 'Required', set, form } = {}) => {
    const p = project(t, [{ ...page('size', [LAYOUT]), persona: NAMED, expect: { required } }]);
    put(p, `${LAYOUT}.layout-meta.xml`, LAYOUT_XML(behavior));
    if (form) put(p, 'flexipages/Dyn.flexipage-meta.xml', form);
    if (set) put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', set);
    return (await go(p, org({ sessionSets: ['SfUi_Probe'], fieldGrantIds: ['0PSnamed'], ...o }))).out[0];
  };
  const handed = `NEEDS BROWSER size Size__c ${onlySession('gets Size__c on the form', 'no Size__c')} (layout SF UI Typed Layout from branch file: `;
  assert.ok((await go1({})).startsWith(handed), await go1({}));
  assert.ok((await go1({}, { required: false, behavior: 'Edit' })).startsWith(handed), 'not required is also a PASS on a field the persona gets');
  assert.match(await go1({ sessionSets: [] }), /^PASS size /, 'control: the same set needing no activation');
  assert.match(await go1({ fieldGrantIds: ['0PSprofile', '0PSnamed'] }), /^PASS size /, 'the profile reads it too: no session needed');
  assert.match(await go1({}, { required: false }), /^FAIL size Size__c required is true, the requirement says false/, 'a FAIL is unchanged');
  assert.match(await go1({ fieldGrantIds: [] }), /^FAIL size Size__c .* cannot read Size__c/, 'a no is unchanged');
  // A branch set file that needs activation.
  const set = SESSION_SET('<fieldPermissions><editable>false</editable><field>SfUiTyped__c.Size__c</field><readable>true</readable></fieldPermissions>');
  assert.ok((await go1({ fieldGrantIds: [] }, { set })).startsWith(handed));
  assert.match(await go1({ fieldGrantIds: [] }, { set: set.replace('Required>true', 'Required>false') }), /^PASS size /, 'control: the same file needing no activation');
  // The object: a record page opens only for a persona that reads it. A no on it is not what this check answers.
  const object = (grantIds, o = {}) => go1({ fieldGrantIds: ['0PSprofile'], grantIds, ...o });
  assert.ok((await object(['0PSnamed'])).startsWith(handed), await object(['0PSnamed']));
  assert.match(await object(['0PSnamed'], { sessionSets: [] }), /^PASS size /, 'control: the same set needing no activation');
  assert.match(await object(['0PSprofile', '0PSnamed']), /^PASS size /, 'the profile reads the object too');
  assert.match(await object(['0PSnamed'], { allData: 'view' }), /^PASS size /, 'View All Data on the profile reads it too');
  assert.match(await object([]), /^PASS size /, 'a no on the object is unchanged');
  assert.ok((await object([], { allData: 'view', allDataIds: ['0PSnamed'] })).startsWith(handed), 'View All Data of the set, with no row for the object');
  // A failed read of the object is an ERROR for a PASS, and takes no FAIL away.
  const outdated = { describe: { name: 'Size__c', permissionable: false, nillable: false, createable: true, defaultedOnCreate: false }, groupSet: true, groupStatus: 'Outdated' };
  assert.match(await go1(outdated), /^ERROR size Size__c group SfUi_Probe has Status Outdated, not Updated/);
  assert.match(await go1(outdated, { required: false }), /^FAIL size Size__c required is true, the requirement says false/);
  // A hand-off for another reason also says what a Login As session may lack.
  const dyn = await go1({}, { form: FLEXI_XML('required').replace('<FlexiPage>', '<FlexiPage><sobjectType>SfUiTyped__c</sobjectType><type>RecordPage</type>') });
  assert.match(dyn, /^NEEDS BROWSER size Size__c the project holds the Dynamic Forms page Dyn of SfUiTyped__c, .*; sf_login_as runs no login flow, so its session may not activate SfUi_Probe: no Size__c there is not a FAIL \(/, dyn);
  // So for the object, and a failed read of it keeps the hand-off and says so.
  const form = FLEXI_XML('required').replace('<FlexiPage>', '<FlexiPage><sobjectType>SfUiTyped__c</sobjectType><type>RecordPage</type>');
  assert.match(await go1({ fieldGrantIds: ['0PSprofile'], grantIds: ['0PSnamed'] }, { form }), /^NEEDS BROWSER size Size__c the project holds the Dynamic Forms page Dyn .*; sf_login_as runs no login flow, so its session may not activate SfUi_Probe: no Size__c there is not a FAIL \(/);
  assert.match(await go1({ ...outdated, describe: { ...outdated.describe, nillable: true } }, { form }), /^NEEDS BROWSER size Size__c the project holds the Dynamic Forms page Dyn .*; what gives the read of SfUiTyped__c could not be read: group SfUi_Probe has Status Outdated/);
  // View All Fields of another set reads the field outside the session.
  const two = project(t, [{ ...page('size', [LAYOUT]), persona: { ...NAMED, permissionSets: ['SfUi_Probe', 'All_Fields'] } }]);
  put(two, `${LAYOUT}.layout-meta.xml`, LAYOUT_XML('Required'));
  const all = (v) => put(two, 'permissionsets/All_Fields.permissionset-meta.xml', `<PermissionSet><objectPermissions><allowRead>true</allowRead><object>SfUiTyped__c</object><viewAllFields>${v}</viewAllFields></objectPermissions></PermissionSet>`);
  const vaf = async () => (await go(two, org({ sessionSets: ['SfUi_Probe'], fieldGrantIds: ['0PSnamed'] }))).out[0];
  all(true);
  assert.match(await vaf(), /^PASS size /);
  all(false);
  assert.match(await vaf(), /^NEEDS BROWSER size /, 'control: no View All Fields');
});

test('pageRequired: a PASS in an app only a session-based set opens is NEEDS BROWSER, with a flexiPage, without one, and on a field its definition requires', { timeout: 30_000 }, async (t) => {
  const flexi = (field) => ({ flexiPageRegions: [{ itemInstances: field ? [{ fieldInstance: { fieldItem: 'Record.Size__c', fieldInstanceProperties: [{ name: 'uiBehavior', value: 'required' }] } }] : [{ componentInstance: { componentName: 'force:detailPanel' } }] }] });
  for (const [flexiPage, describe] of [['SfUi_Dyn_Typed'], [undefined], [undefined, { name: 'Size__c', nillable: false, createable: true, defaultedOnCreate: false }]]) {
    const go1 = async (o) => (await go(project(t, [{ ...page('size', [LAYOUT]), persona: NAMED, app: 'SfUi_App', flexiPage }]), org({ md: ORG_MD('Required'), flexi: flexi(flexiPage), typed: true, sessionSets: ['SfUi_Probe'], fieldGrantIds: ['0PSprofile'], describe, ...o }))).out[0];
    const line = await go1({ appSets: ['0PSnamed'] });
    assert.ok(line.startsWith(`NEEDS BROWSER size Size__c ${onlySession('gets Size__c on the form', 'no Size__c')} (`), line);
    assert.match(await go1({ appSets: ['0PSnamed'], sessionSets: [] }), /^PASS size /, 'control: the same set needing no activation');
    assert.match(await go1({ appSets: ['0PSprofile', '0PSnamed'] }), describe ? /^PASS size .*; not checked: the Lightning page, / : /^PASS size /, 'the profile opens it too');
    assert.match(await go1({ appSets: [] }), /^ERROR size Size__c Standard Platform User \+ SfUi_Probe cannot open app SfUi_App: /, 'nothing opens it');
    assert.match(await go1({ appSets: [], appMd: null }), /^ERROR size Size__c no app SfUi_App on the branch or in the org/, 'an app that is nowhere');
  }
});

test('pageRequired reads a compound field\'s part by its compound\'s row', { timeout: 30_000 }, async (t) => {
  const o = org({ readable: ['Whole__c'], describe: { name: 'Size__c', nillable: true, createable: true, defaultedOnCreate: false, compoundFieldName: 'Whole__c' } });
  const r = await go(pageProject(t, LAYOUT_XML('Required')), o);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.ok(o.asked.some((q) => q.includes("Field = 'SfUiTyped__c.Whole__c'")), o.asked.join('\n'));
});

// A standard Contact's parts as the describe gives them: LastName is required on the field, the others are not.
const partOf = (name, compoundFieldName, nillable = true) => ({ name, compoundFieldName, nillable, createable: true, defaultedOnCreate: false });
const PARTS = [partOf('Name', 'Name'), partOf('LastName', 'Name', false), partOf('FirstName', 'Name'), partOf('MailingCity', 'MailingAddress'), partOf('OtherCity', 'OtherAddress'), partOf('Geo__Latitude__s', 'Geo__c')];
// The answer for one field of a layout that lists the items given, from the branch file and from the org.
const onLayout = async (t, field, items, { object = 'Contact', required = true, describe = PARTS } = {}) => {
  const make = () => project(t, [{ id: 'part', kind: 'pageRequired', covers: [`layouts/${object}-Std Layout`], persona: { profile: 'Standard Platform User', permissionSets: [] }, object, field, expect: { required } }]);
  const o = () => org({ objectName: object, describe, rows: [{ LayoutId: '00hSTD', Layout: { Name: 'Std Layout' }, RecordTypeId: null }], md: { layoutSections: [{ layoutColumns: [{ layoutItems: items.map(([name, behavior]) => ({ field: name, behavior })) }] }] } });
  const p = make();
  put(p, `layouts/${object}-Std Layout.layout-meta.xml`, `<Layout><layoutSections><layoutColumns>${items.map(([name, behavior]) => `<layoutItems><behavior>${behavior}</behavior><field>${name}</field></layoutItems>`).join('')}</layoutColumns></layoutSections></Layout>`);
  return Object.entries({ 'branch file': (await go(p, o())).out[0], org: (await go(make(), o())).out[0] });
};

test('pageRequired reads the compound field for a part the layout does not list, and says so', { timeout: 30_000 }, async (t) => {
  for (const [from, line] of await onLayout(t, 'LastName', [['Name', 'Required']])) assert.ok(line.startsWith(`PASS part LastName (layout Std Layout from ${from}: Required, read from its compound field Name; readable from org`), line);
  // Required on Name alone answers for LastName, with nothing from the field.
  const loose = PARTS.map((f) => ({ ...f, nillable: true }));
  for (const [, line] of await onLayout(t, 'lastname', [['Name', 'Required']], { describe: loose })) assert.match(line, /^PASS part lastname /);
  for (const [, line] of await onLayout(t, 'MailingCity', [['MailingAddress', 'Edit']], { required: false })) assert.match(line, /^PASS part MailingCity \(.*: Edit, read from its compound field MailingAddress; .*field required false from org/);
});

test('pageRequired: Name required on the layout does not make FirstName required', { timeout: 30_000 }, async (t) => {
  for (const [, line] of await onLayout(t, 'FirstName', [['Name', 'Required']])) assert.match(line, /^FAIL part FirstName required is false, the requirement says true \(.*: Required, read from its compound field Name, whose Required holds for LastName only; .*field required false from org/);
  for (const [, line] of await onLayout(t, 'FirstName', [['Name', 'Required']], { required: false })) assert.match(line, /^PASS part FirstName /);
});

test('pageRequired hands off a part whose compound the layout requires, since it does not say which parts', { timeout: 30_000 }, async (t) => {
  for (const [field, whole] of [['MailingCity', 'MailingAddress'], ['Geo__Latitude__s', 'Geo__c']]) for (const required of [true, false]) {
    for (const [, line] of await onLayout(t, field, [[whole, 'Required']], { required })) assert.ok(line.startsWith(`NEEDS BROWSER part ${field} ${whole} is required, which does not say whether its part ${field} is: only the rendered page answers (`), line);
  }
  // A part required on the field itself needs no answer from its compound.
  const own = PARTS.map((f) => (f.name === 'MailingCity' ? { ...f, nillable: false } : f));
  for (const [, line] of await onLayout(t, 'MailingCity', [['MailingAddress', 'Required']], { describe: own })) assert.match(line, /^PASS part MailingCity .*field required true from org/);
});

test('pageRequired hands off a name part of an Account, whose Name is the company on a business account', { timeout: 30_000 }, async (t) => {
  for (const field of ['LastName', 'FirstName']) for (const [, line] of await onLayout(t, field, [['Name', 'Required']], { object: 'Account' })) assert.ok(line.startsWith(`NEEDS BROWSER part ${field} Name on an Account is a person's name only on a person account: only the rendered page answers (`), line);
});

test('pageRequired reads the part itself when the layout lists it, and fails one whose compound is not there either', { timeout: 30_000 }, async (t) => {
  for (const [, line] of await onLayout(t, 'MailingCity', [['MailingCity', 'Required'], ['MailingAddress', 'Edit']])) { assert.match(line, /^PASS part MailingCity \(.*: Required; readable/); assert.doesNotMatch(line, /compound/); }
  for (const [from, line] of await onLayout(t, 'OtherCity', [['Name', 'Required'], ['MailingAddress', 'Required']])) assert.ok(line.startsWith(`FAIL part OtherCity not on layout Std Layout (layout Std Layout from ${from}; its compound field OtherAddress is not on it either; `), line);
  // The describe names a Contact's Name as its own compound: that is no other field to look for.
  for (const [, line] of await onLayout(t, 'Name', [['MailingAddress', 'Edit']])) { assert.match(line, /^FAIL part Name not on layout Std Layout /); assert.doesNotMatch(line, /compound/); }
});

test('pageRequired reads the compound field on a Lightning page too, with its visibility rule', { timeout: 30_000 }, async (t) => {
  const describe = [partOf('Size__c', 'Whole__c')];
  const whole = (list) => JSON.parse(JSON.stringify(placements(list)).replaceAll('Record.Size__c', 'Record.Whole__c'));
  for (const r of Object.values(await onPage(t, { ...whole([['none']]), describe, required: false }))) assert.match(r.out[0], /^PASS dyn Size__c \(page SfUi_Dyn_Typed from (org|branch file): none, read from its compound field Whole__c;/, r.out[0]);
  for (const r of Object.values(await onPage(t, { ...whole([['required', 'Lost']]), describe }))) assert.match(r.out[0], /^NEEDS BROWSER dyn Size__c Whole__c is required, which .*; required only while a visibility rule shows it \(Size_required: /, r.out[0]);
});

test('a field with no permissions to set is always readable, and a branch-added required field too', { timeout: 30_000 }, async (t) => {
  const p = pageProject(t, LAYOUT_XML('Required'));
  const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  c.checks[0].persona = { profile: 'Standard Platform User', permissionSets: [] };
  fs.writeFileSync(p.file, JSON.stringify(c));
  const o = org({ readable: false, describe: { name: 'Size__c', permissionable: false, nillable: false, createable: true } });
  assert.equal((await go(p, o)).code, 0);
  assert.ok(!o.asked.some((q) => /FROM FieldPermissions/.test(q)));
  const added = pageProject(t, LAYOUT_XML('Required'), '<CustomField><required>true</required></CustomField>');
  assert.equal((await go(added, org({ readable: false, describe: { name: 'Other__c' } }))).code, 0);
});

test('a namespaced custom object is looked up by DeveloperName and NamespacePrefix, a plain one with a null prefix', { timeout: 30_000 }, async (t) => {
  const p = pageProject(t);
  const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  for (const [object, want] of [['ns__My_Obj__c', "DeveloperName = 'My_Obj' AND NamespacePrefix = 'ns' ORDER BY NamespacePrefix NULLS FIRST LIMIT 1"], ['SfUiTyped__c', "DeveloperName = 'SfUiTyped' AND NamespacePrefix = null ORDER BY NamespacePrefix NULLS FIRST LIMIT 1"]]) {
    c.checks[0].object = object;
    fs.writeFileSync(p.file, JSON.stringify(c));
    const o = org({ md: ORG_MD('Required') });
    await go(p, o);
    assert.ok(o.asked.some((q) => q.includes(`FROM CustomObject WHERE ${want}`)), o.asked.join('\n'));
  }
});

test('an item moved between package directories is not deleted: only an item with every changed path deleted is', { timeout: 30_000 }, async (t) => {
  const { dir, file } = project(t, [rec('count-rule', [RULE], { cases: THREE.cases.slice(0, 2) })]);
  fs.writeFileSync(path.join(dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app' }, { path: 'other' }], sourceApiVersion: '66.0' }));
  touch(dir, [`${D}${RULE}.validationRule-meta.xml`]);
  const git = gitOf([`other/main/default/${RULE}.validationRule-meta.xml`, `${D}${RULE}.validationRule-meta.xml`]);
  const r = await run(['verify', '--org', 'o', '--checks', file, '--since', 'main'], { git, sf: async (args) => (args[2] === 'validate' ? OK_ENVELOPE : REPORT) });
  assert.ok(!r.out.some((l) => /deleted on the branch/.test(l)), r.out.join('\n'));
  assert.equal(r.out.at(-1), 'changed 1, covered 1, uncovered 0, ran 2, passed 2, failed 0');
});

test('a branch field file of type MasterDetail counts as required on the form', { timeout: 30_000 }, async (t) => {
  const p = pageProject(t, LAYOUT_XML('Edit'), '<CustomField><type>MasterDetail</type></CustomField>');
  const r = await go(p, org());
  assert.match(r.out[0], /^PASS size Size__c \(.*field required true from branch file; not checked: the Lightning page, /);
});

test('a JSON integer is an Integer literal, a larger safe one a Long, anything else a Decimal', () => {
  const c = rec('n', [F_K], { cases: [{ name: 'a', fields: { A__c: 5, B__c: 2147483647, C__c: 2147483648, D__c: -3000000000, E__c: 1.5, F__c: 5.0, G__c: -2147483648, H__c: -2147483649 }, expect: { saves: true } }, { name: 'b', fields: {}, expect: { saves: false, error: 'x' } }] });
  const { apex } = verify.generate([c]);
  for (const want of ["'A__c', 5)", "'B__c', 2147483647)", "'C__c', 2147483648L)", "'D__c', -3000000000L)", "'E__c', Decimal.valueOf('1.5'))", "'F__c', 5)", "'G__c', Integer.valueOf('-2147483648'))", "'H__c', -2147483649L)"]) assert.ok(apex.includes(`rec.put(${want}`), want);
});

test('BAD_CHECK for a date that does not round-trip, a datetime on one, and an integer past the safe range', () => {
  const bad = (v) => verify.badChecks({ checks: [rec('a', [F_X], { cases: [...rec('a', [F_X]).cases, { name: 'd', fields: { F__c: v }, expect: { saves: true } }] })] })[0];
  assert.match(bad({ date: '2026-13-45' }), /^a: case "d": bad field F__c/);
  assert.match(bad({ date: '2026-02-30' }), /bad field/);
  assert.match(bad({ datetime: '2026-02-30T10:00:00Z' }), /bad field/);
  for (const t of ['2026-01-01T24:00:00Z', '2026-01-01T10:60:00Z', '2026-01-01T10:00:60Z', '2026-01-01T25:00Z']) assert.match(bad({ datetime: t }), /bad field/, t);
  assert.match(bad(9007199254740993), /bad field/);
  assert.match(bad(1e21), /bad field/);
  for (const ok of [{ date: '2024-02-29' }, { datetime: '2026-01-31T10:00:00Z' }, { datetime: '2026-01-31T10:00+01:00' }, { datetime: '2026-01-31T23:59:59.999Z' }, 9007199254740991, 1.5, 0, -7]) assert.equal(bad(ok), undefined, JSON.stringify(ok));
});

test('a field matches a layout or page item in any case, and a layout item with no behavior reads as Edit', { timeout: 30_000 }, async (t) => {
  const lower = await go(pageProject(t, LAYOUT_XML('Required').replace('Size__c', 'size__C')), org());
  assert.equal(lower.out[0], `PASS size Size__c (layout SF UI Typed Layout from branch file: Required; readable from org${LAYOUT_ONLY}) [predicted]`);
  const none = '<Layout><layoutSections><layoutColumns><layoutItems><field>Size__c</field></layoutItems></layoutColumns></layoutSections></Layout>';
  assert.deepEqual(verify.layoutXml(none), { Size__c: 'Edit' });
  const edit = await go(pageProject(t, none), org());
  assert.match(edit.out[0], /^FAIL size Size__c required is false.*branch file: Edit/);
  const fromOrg = await go(pageProject(t), org({ md: { layoutSections: [{ layoutColumns: [{ layoutItems: [{ field: 'SIZE__C' }] }] }] } }));
  assert.match(fromOrg.out[0], /^FAIL size Size__c required is false.*org: Edit/);
});

test('a malformed sfdx-project.json is bad usage, exit 2, not a crash', { timeout: 30_000 }, async (t) => {
  const { dir, file } = project(t, [rec('a', [RULE])]);
  fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{ "packageDirectories": [');
  const r = await run(['verify', '--org', 'o', '--checks', file]);
  assert.equal(r.code, 2);
  assert.match(r.out[0], /sfdx-project\.json is not JSON/);
});

test('BAD_CHECK for two cases with one name, and for a recordType or flexiPage that is not a plain API name', () => {
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  const same = rec('a', [F_X]);
  same.cases[1].name = same.cases[0].name;
  assert.match(bad(same), /^a: two cases have the same name/);
  assert.match(bad({ ...page('p', [F_X]), recordType: '../x' }), /^p: recordType must be a plain API name/);
  assert.match(bad({ ...page('p', [F_X]), flexiPage: "A' OR Id != '" }), /flexiPage must be a plain API name/);
  assert.match(bad({ ...page('p', [F_X]), flexiPage: 5 }), /flexiPage must be/);
  assert.equal(bad({ ...page('p', [F_X]), flexiPage: 'SfUi_Dyn_Record_Page', app: 'SfUi_App', recordType: 'Beta_Type' }), undefined);
  // The app decides the persona's page: a flexiPage check needs one, a plain API name; a layout check does not.
  assert.match(bad({ ...page('p', [F_X]), flexiPage: 'SfUi_Dyn_Record_Page' }), /^p: a check that names a flexiPage needs app/);
  assert.match(bad({ ...page('p', [F_X]), flexiPage: 'SfUi_Dyn_Record_Page', app: '../x' }), /^p: a check that names a flexiPage needs app/);
  assert.equal(bad(page('p', [F_X])), undefined);
});

test('two deleted items of one check have different case names, and replay.junit keeps its own suite and error name', { timeout: 30_000 }, async (t) => {
  const due = 'objects/SfUiProbe__c/validationRules/SfUi_Due_Not_Before_2000';
  const { file } = project(t, [rec('both', [RULE, due])]);
  const r = await run(['verify', '--org', 'o', '--checks', file, '--since', 'main'], { git: gitOf([`${D}${RULE}.validationRule-meta.xml`, `${D}${due}.validationRule-meta.xml`]), sf: async () => assert.fail('no validate') });
  assert.deepEqual(r.out.filter((l) => l.startsWith('FAIL')).map((l) => l.split(' ')[2]), [RULE, due]);
  const xml = require('../src/replay').junit([], ['boom']);
  assert.match(xml, /<testsuite name="sf-tester replay" tests="1"/);
  assert.match(xml, /<testcase classname="sf-tester.replay" name="replay" time="0.000"><error message="boom"\/>/);
});

test('a parse error on verify prints the verify usage, and on replay the replay usage', { timeout: 30_000 }, async () => {
  const v = await run(['verify', '--nope']);
  assert.equal(v.code, 2);
  assert.match(v.out.at(-1), /\nusage: sf-tester verify /);
  const r = await run(['replay', '--nope']);
  assert.match(r.out.at(-1), /\nusage: sf-tester replay /);
});

test('the stop signal reaches sf, and a stopped validate removes the temp folder', { timeout: 30_000 }, async (t) => {
  const ac = new AbortController();
  const { file } = project(t, [THREE]);
  let got;
  const sf = async (args, { cwd, signal }) => { got = { cwd, signal }; return NOJOB(); };
  await run(['verify', '--org', 'o', '--checks', file], { sf, signal: ac.signal });
  assert.equal(got.signal, ac.signal);
  assert.equal(fs.existsSync(got.cwd), false);
  // The real runner: an aborted sf child ends at once instead of running out its 30 minutes.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-sf-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  fs.writeFileSync(path.join(bin, 'sf'), '#!/bin/sh\nsleep 30\n', { mode: 0o755 });
  const was = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${was}`;
  t.after(() => { process.env.PATH = was; });
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 150);
  const t0 = Date.now();
  await assert.rejects(verify.execSf(['x'], { cwd: bin, signal: stop.signal }), { name: 'AbortError' });
  assert.ok(Date.now() - t0 < 5000);
});

test('the sf child runs with its log file off, unless the caller sets it', { timeout: 30_000 }, async (t) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-sf-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  fs.writeFileSync(path.join(bin, 'sf'), '#!/bin/sh\necho "log off: $SF_DISABLE_LOG_FILE"\n', { mode: 0o755 });
  const was = { PATH: process.env.PATH, SF_DISABLE_LOG_FILE: process.env.SF_DISABLE_LOG_FILE };
  t.after(() => { for (const [k, v] of Object.entries(was)) if (v == null) delete process.env[k]; else process.env[k] = v; });
  process.env.PATH = `${bin}${path.delimiter}${was.PATH}`;
  delete process.env.SF_DISABLE_LOG_FILE;
  assert.equal(await verify.execSf(['x'], { cwd: bin }), 'log off: true\n');
  process.env.SF_DISABLE_LOG_FILE = ''; // a CI variable that is not defined
  assert.equal(await verify.execSf(['x'], { cwd: bin }), 'log off: true\n', 'set but empty');
  process.env.SF_DISABLE_LOG_FILE = 'false';
  assert.equal(await verify.execSf(['x'], { cwd: bin }), 'log off: false\n');
});

test('a FlexiPage check does not look up the custom object, which only a layout needs', { timeout: 30_000 }, async (t) => {
  const p = project(t, [{ ...page('dyn', ['flexipages/SfUi_Dyn_Typed']), flexiPage: 'SfUi_Dyn_Typed', app: 'SfUi_App', recordType: 'Master' }]);
  const o = org({ flexi: { flexiPageRegions: [{ itemInstances: [{ fieldInstance: { fieldItem: 'Record.Size__c', fieldInstanceProperties: [{ name: 'uiBehavior', value: 'required' }] } }] }] } });
  assert.equal((await go(p, o)).code, 0);
  assert.ok(!o.asked.some((q) => /FROM CustomObject/.test(q)), o.asked.join('\n'));
});

test('BAD_CHECK for an expect.error that is not a string, on a case that saves or not', () => {
  const bad = (i, error) => { const c = rec('a', [F_X]); c.cases[i].expect.error = error; return verify.badChecks({ checks: [c] })[0]; };
  assert.match(bad(0, 5), /^a: case "rejects": expect.error must be a string/);
  assert.match(bad(1, ['x']), /^a: case "accepts": expect.error must be a string/);
  assert.equal(bad(1, undefined), undefined);
});

test('a persona or object that cannot be built is ERROR, not a failed requirement', { timeout: 30_000 }, async (t) => {
  const { apex } = verify.generate([{ ...THREE, persona: { profile: 'P', permissionSets: ['S'] } }]);
  assert.match(apex, /if \(ns == null && groups\.isEmpty\(\)\) \{\s*Set<String> named = new Set<String>\(\);\s*for \(PermissionSet m : \[SELECT NamespacePrefix FROM PermissionSet WHERE Name = :nm AND NamespacePrefix != null AND IsOwnedByProfile = false WITH SYSTEM_MODE\]\) named\.add\(m\.NamespacePrefix \+ '__' \+ nm\);\s*for \(PermissionSetGroup m : \[SELECT NamespacePrefix FROM PermissionSetGroup WHERE DeveloperName = :nm AND NamespacePrefix != null WITH SYSTEM_MODE\]\) named\.add/, 'the generated persona names each managed set or group back once');
  assert.match(apex, /if \(groups\.isEmpty\(\)\) System\.assert\(\[SELECT Id FROM MutingPermissionSet WHERE DeveloperName = :nm WITH SYSTEM_MODE LIMIT 1\]\.isEmpty\(\), .*it is a muting set, name its group'\);/, 'the generated persona names a muting set as one');
  for (const want of ["'SETUP: profile not found: '", "'SETUP: permission set or group not found: ' + full", "'SETUP: object not found: '", "try { insert as system a; } catch (DmlException e) { System.assert(false, 'SETUP: '"]) assert.ok(apex.includes(want), want);
  const { file } = project(t, [THREE]);
  const failing = REPORT.replace('E1 CONTROL: Count cannot be negative', 'SETUP: profile not found: P');
  const r = await run(['verify', '--org', 'o', '--checks', file], { sf: async (args) => (args[2] === 'validate' ? OK_ENVELOPE : failing) });
  assert.ok(r.out.some((l) => l.startsWith('ERROR count-rule wrong expectation SETUP: profile not found: P')), r.out.join('\n'));
  assert.ok(!r.out.some((l) => l.startsWith('FAIL')));
});

test('--only that leaves a single changed item with nothing to run is green with NOT RUN, not exit 2', { timeout: 30_000 }, async (t) => {
  const { dir, file } = project(t, [rec('count-rule', [RULE]), rec('zzz', ['objects/SfUiProbe__c/validationRules/SfUi_Due_Not_Before_2000'])]);
  const files = [`${D}${RULE}.validationRule-meta.xml`];
  touch(dir, files);
  const r = await run(['verify', '--org', 'o', '--checks', file, '--since', 'main', '--only', '^zzz$'], { git: gitOf(files), sf: async () => assert.fail('nothing runs') });
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.ok(r.out.includes(`NOT RUN ${RULE} (--only)`));
  assert.equal(r.out.at(-1), 'changed 1, covered 1, uncovered 0, ran 0, passed 0, failed 0, not run 1');
});

test('a check that covers a deleted item and a live one is dropped; the live item is NOT RUN unless another check covers it', { timeout: 30_000 }, async (t) => {
  const due = 'objects/SfUiProbe__c/validationRules/SfUi_Due_Not_Before_2000';
  const both = rec('both', [RULE, due], { cases: THREE.cases.slice(0, 2) });
  const { dir, file } = project(t, [both, rec('rule-only', [RULE], { cases: THREE.cases.slice(0, 2) })]);
  touch(dir, [`${D}${RULE}.validationRule-meta.xml`]);
  const git = gitOf([`${D}${RULE}.validationRule-meta.xml`, `${D}${due}.validationRule-meta.xml`]);
  const sf = async (args) => (args[2] === 'validate' ? OK_ENVELOPE : REPORT);
  const covered = await run(['verify', '--org', 'o', '--checks', file, '--since', 'main'], { git, sf });
  assert.ok(!covered.out.some((l) => l.startsWith('NOT RUN')), 'rule-only still runs the live item');
  const alone = project(t, [both]);
  touch(alone.dir, [`${D}${RULE}.validationRule-meta.xml`]);
  const r = await run(['verify', '--org', 'o', '--checks', alone.file, '--since', 'main'], { git, sf: async () => assert.fail('both is dropped') });
  assert.ok(r.out.includes(`NOT RUN ${RULE} (a covering check covers or selects a deleted item)`), r.out.join('\n'));
  assert.equal(r.out.at(-1), 'changed 2, covered 2, uncovered 0, ran 1, passed 0, failed 1, not run 1');
  assert.equal(r.code, 1);
});

test('a describe 404: a FlexiPage check carries on from the branch, a layout check needs the object deployed, a wrong name is ERROR', { timeout: 30_000 }, async (t) => {
  const o404 = (extra = {}) => { const o = org({ noObject: true, ...extra }); const was = o.api.call; o.api.call = async (s, p) => { if (p.startsWith('/sobjects/')) throw Object.assign(new Error('GET describe answered 404'), { evidence: { status: 404 } }); return was(s, p); }; return o; };
  const fx = project(t, [{ ...page('dyn', ['flexipages/X']), flexiPage: 'SfUi_Dyn_Typed', app: 'SfUi_App', recordType: 'Master' }]);
  const put = (p, rel, text) => { const f = path.join(p.dir, D, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  put(fx, 'flexipages/SfUi_Dyn_Typed.flexipage-meta.xml', FLEXI_XML('required'));
  put(fx, 'objects/SfUiTyped__c/fields/Size__c.field-meta.xml', '<CustomField><required>true</required></CustomField>');
  const ok = await go(fx, o404());
  assert.match(ok.out[0], /^PASS dyn Size__c/, ok.out.join('\n'));
  const added = pageProject(t, LAYOUT_XML('Required'), '<CustomField><required>true</required></CustomField>');
  const layout = await go(added, o404());
  assert.match(layout.out[0], /^ERROR size Size__c no custom object SfUiTyped__c in the org: a layout check needs the object deployed/, layout.out.join('\n'));
  const c = JSON.parse(fs.readFileSync(added.file, 'utf8'));
  c.checks[0].object = 'Acount';
  fs.writeFileSync(added.file, JSON.stringify(c));
  const wrong = await go(added, o404());
  assert.match(wrong.out[0], /^ERROR size Size__c no object Acount: check the name/);
  const other = org({});
  other.api.call = async (s, p) => { if (p.startsWith('/sobjects/')) throw Object.assign(new Error('boom'), { evidence: { status: 500 } }); return {}; };
  assert.match((await go(pageProject(t, LAYOUT_XML('Required')), other)).out[0], /^ERROR size Size__c boom/);
});

// A permission set file as a branch holds it, granting Size__c or not.
const SET_XML = (grant) => `<PermissionSet>${grant ? '<fieldPermissions><editable>false</editable><field>SfUiTyped__c.Size__c</field><readable>true</readable></fieldPermissions>' : '<fieldPermissions><editable>true</editable><field>SfUiTyped__c.Grade__c</field><readable>true</readable></fieldPermissions>'}</PermissionSet>`;
function flsProject(t, grant) {
  const p = pageProject(t, LAYOUT_XML('Required'), '<CustomField><type>Number</type></CustomField>');
  const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  c.checks[0].persona = { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe'] };
  fs.writeFileSync(p.file, JSON.stringify(c));
  touch(p.dir, [`${D}permissionsets/SfUi_Probe.permissionset-meta.xml`]);
  fs.writeFileSync(path.join(p.dir, D, 'permissionsets/SfUi_Probe.permissionset-meta.xml'), SET_XML(grant));
  return p;
}

test('a branch permission set decides for itself: a field the branch adds and grants is readable, one it drops is not', { timeout: 30_000 }, async (t) => {
  const granted = org({ readable: false, describe: { name: 'Other__c' } });
  const ok = await go(flsProject(t, true), granted);
  assert.match(ok.out[0], /^PASS size Size__c \(.*readable from branch permission set SfUi_Probe; not checked: /);
  assert.ok(!granted.asked.some((q) => /FROM FieldPermissions/.test(q)), 'the org is not asked');
  const dropped = org({ readable: false, describe: { name: 'Size__c', nillable: true, createable: true, defaultedOnCreate: false } });
  const no = await go(flsProject(t, false), dropped);
  assert.match(no.out[0], /^FAIL size Size__c Standard Platform User \+ SfUi_Probe cannot read Size__c \(field-level security from org\)/);
  assert.match(dropped.asked.find((q) => /FROM FieldPermissions/.test(q)), /ParentId IN \('0PSprofile'\)/, 'the branch set is not in the org list');
  assert.ok(!dropped.asked.some((q) => /FROM PermissionSet WHERE Name/.test(q)), 'the set is not looked up in the org');
});

test('the branch field file decides whether FLS applies: required exempts it, dropping required does not, whatever the describe says', { timeout: 30_000 }, async (t) => {
  const exemptByBranch = org({ readable: false, describe: { name: 'Size__c', permissionable: true } });
  const yes = await go(pageProject(t, LAYOUT_XML('Required'), '<CustomField><required>true</required></CustomField>'), exemptByBranch);
  assert.equal(yes.code, 0, yes.out.join('\n'));
  assert.ok(!exemptByBranch.asked.some((q) => /FROM FieldPermissions/.test(q)));
  const dropped = org({ readable: false, describe: { name: 'Size__c', permissionable: false } });
  const no = await go(pageProject(t, LAYOUT_XML('Required'), '<CustomField><type>Number</type></CustomField>'), dropped);
  assert.match(no.out[0], /cannot read Size__c/);
});

test('an unprefixed name filters on a null prefix, or null or the project namespace, and takes the unprefixed row first; a prefixed one filters on its prefix', { timeout: 30_000 }, async (t) => {
  const p = pageProject(t, undefined, undefined);
  const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  c.checks[0].persona = { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe', 'pk__Grp'] };
  c.checks[0].recordType = 'ns__Beta_Type';
  fs.writeFileSync(p.file, JSON.stringify(c));
  const o = org({ md: ORG_MD('Required'), describe: { name: 'Size__c', nillable: true, createable: true, defaultedOnCreate: false } });
  await go(p, o);
  const has = (re) => o.asked.some((q) => re.test(q));
  assert.ok(has(/FROM PermissionSet WHERE Name = 'SfUi_Probe' AND NamespacePrefix = null AND IsOwnedByProfile = false ORDER BY PermissionSetGroup.DeveloperName NULLS FIRST, NamespacePrefix NULLS FIRST LIMIT 1/), o.asked.join('\n'));
  assert.ok(has(/FROM PermissionSet WHERE Name = 'Grp' AND NamespacePrefix = 'pk' AND IsOwnedByProfile/));
  assert.ok(has(/FROM RecordType WHERE SobjectType = 'SfUiTyped__c'$/), o.asked.join('\n'));
  const plain = org({ groupSet: true });
  c.checks[0].persona.permissionSets = ['G'];
  c.checks[0].recordType = 'Beta_Type';
  fs.writeFileSync(p.file, JSON.stringify(c));
  await go(p, plain);
  assert.ok(plain.asked.some((q) => /WHERE PermissionSetGroup.DeveloperName IN \('G'\)$/.test(q)), plain.asked.join('\n'));
  fs.writeFileSync(path.join(p.dir, 'sfdx-project.json'), JSON.stringify({ namespace: 'pk', packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
  const own = org({ groupSet: true });
  await go(p, own);
  assert.ok(own.asked.some((q) => /FROM CustomObject WHERE DeveloperName = 'SfUiTyped' AND \(NamespacePrefix = null OR NamespacePrefix = 'pk'\) ORDER BY/.test(q)), own.asked.join('\n'));
});

test('a group\'s component rows follow the name rule: an unprefixed name takes no prefix or the project\'s, never another package\'s', { timeout: 30_000 }, async (t) => {
  const rowsAs = (ns, ownNs) => {
    const p = grpCheck(t, true);
    if (ownNs) inNamespace(p, ownNs);
    const o = org({ apexClass: CLS, groupSet: true });
    const call = o.api.call;
    o.api.call = async (x, q) => (/FROM PermissionSetGroupComponent/.test(decodeURIComponent(q)) ? { records: [{ PermissionSetGroup: { DeveloperName: 'Grp', NamespacePrefix: ns }, PermissionSetId: '0PSa', PermissionSet: { Name: 'SfUi_Probe', NamespacePrefix: null } }] } : call(x, q));
    return since(p, o);
  };
  assert.ok((await rowsAs('zz')).out.includes('UNCOVERED permissionsets/SfUi_Probe: g cover it but do not read it'), 'another package\'s group');
  assert.ok((await rowsAs('zz', 'pk')).out.includes('UNCOVERED permissionsets/SfUi_Probe: g cover it but do not read it'), 'another package\'s group, in a namespaced project');
  assert.ok(!(await rowsAs(null)).out.some((l) => l.startsWith('UNCOVERED')), 'control: the unprefixed group');
  assert.ok(!(await rowsAs('pk', 'pk')).out.some((l) => l.startsWith('UNCOVERED')), 'control: the project\'s own group');
});

test('coverage reads member names only: a group file\'s from the file, every org name in one component query, no id lookup', { timeout: 30_000 }, async (t) => {
  const p = project(t, [klass('g', { covers: ['classes/SfUiProbeController', 'permissionsets/SfUi_Probe'], persona: { profile: 'Standard Platform User', permissionSets: ['A', 'B', 'C', 'D', 'Grp'] } })]);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CLS('SfUiProbeController', true));
  put(p, 'permissionsetgroups/Grp.permissionsetgroup-meta.xml', GROUP_FILE(['M1', 'M2', 'M3', 'M4', 'M5']));
  const o = org({ apexClass: CLS, members: [] });
  const call = o.api.call;
  // A member id lookup fails: coverage never needs one, so it is never asked and the run does not exit 2.
  o.api.call = async (x, q) => (/FROM PermissionSet WHERE Name = 'M\d'/.test(decodeURIComponent(q)) ? Promise.reject(new SfUiError('API_ERROR', 'GET /query answered 503')) : call(x, q));
  const r = await since(p, o);
  assert.ok(r.out.includes('UNCOVERED permissionsets/SfUi_Probe: g cover it but do not read it'), r.out.join('\n'));
  assert.equal(r.code, 1, r.out.join('\n'));
  const comp = o.asked.filter((q) => /PermissionSetGroupComponent/.test(q));
  assert.deepEqual(comp.length, 1, comp.join('\n'));
  assert.match(comp[0], /DeveloperName IN \('A','B','C','D'\)$/);
  assert.equal(o.asked.filter((q) => /FROM PermissionSet WHERE Name = 'M\d'/.test(q)).length, 0, o.asked.join('\n'));
});

// ---- classAccess ----
const CLS = { Id: '01pCLASS', ApiVersion: 66 };
const klass = (id, extra = {}) => ({ id, kind: 'classAccess', requirement: `req ${id}`, covers: ['classes/SfUiProbeController'], persona: { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe'] }, class: 'SfUiProbeController', expect: { access: true }, ...extra });
const SET_CLS = (cls, enabled = true) => `<PermissionSet><classAccesses><apexClass>${cls}</apexClass><enabled>${enabled}</enabled></classAccesses></PermissionSet>`;
const put = (p, rel, text) => { const f = path.join(p.dir, D, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const goc = (p, o) => run(['verify', '--org', 'x', '--checks', p.file], { api: o.api, sf: async () => assert.fail('a class check runs no sf') });

test('classAccess: a branch permission set that grants the class passes without asking the org', { timeout: 30_000 }, async (t) => {
  const p = project(t, [klass('c')]);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CLS('sfuiprobecontroller'));
  const o = org({ apexClass: CLS });
  const r = await goc(p, o);
  assert.equal(r.out[0], 'PASS c SfUiProbeController (branch permission set SfUi_Probe; class API 66.0 from org) [predicted]');
  assert.ok(!o.asked.some((q) => /FROM SetupEntityAccess/.test(q)), 'the org is not asked');
});

test('classAccess: a branch set present without the grant fails although the org grants it (the stripped-grants defect)', { timeout: 30_000 }, async (t) => {
  const p = project(t, [klass('c')]);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', '<PermissionSet><label>x</label></PermissionSet>');
  const o = org({ apexClass: CLS, grantedBy: ['0PSnamed'] });
  const r = await goc(p, o);
  assert.equal(r.code, 1);
  assert.match(r.out[0], /^FAIL c SfUiProbeController Standard Platform User \+ SfUi_Probe cannot call SfUiProbeController \(org; class API 66.0 from org\)/);
  const off = project(t, [klass('d')]);
  put(off, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CLS('SfUiProbeController', false));
  assert.match((await goc(off, o)).out[0], /^FAIL d .* cannot call/, 'enabled false is no grant');
  assert.ok(!o.asked.some((q) => /FROM PermissionSet WHERE Name/.test(q)), 'the set is not looked up in the org');
});

test('classAccess: the profile grants in the org; an org group grants through its own set, muting applied; a direct set beside it still grants', { timeout: 30_000 }, async (t) => {
  const prof = await goc(project(t, [klass('c', { persona: { profile: 'System Administrator', permissionSets: [] } })]), org({ apexClass: CLS, grantedBy: ['0PSprofile'] }));
  assert.match(prof.out[0], /^PASS c SfUiProbeController \(org; class API 66.0 from org\)/);
  const grp = (sets, o) => goc(project(t, [klass('g', { persona: { profile: 'Standard Platform User', permissionSets: sets } })]), o);
  // The org writes a group's grants, less its muting, onto the group's own set, so that set answers.
  assert.match((await grp(['Grp'], org({ apexClass: CLS, groupSet: true, grantedBy: ['0PSnamed'] }))).out[0], /^PASS g SfUiProbeController \(org; /);
  const muted = await grp(['Grp'], org({ apexClass: CLS, groupSet: true, members: [['Grp', 'Other'], ['Grp', null]], grantedBy: ['0PSm0'] }));
  assert.match(muted.out[0], /^FAIL g SfUiProbeController .* cannot call/, 'the member grants, but the group\'s own set, muted, does not: ' + muted.out.join('\n'));
  // A direct set still grants when a group mutes it: muting is per group.
  const o = org({ apexClass: CLS, grantedBy: ['0PSdirect'] });
  const call = o.api.call;
  o.api.call = async (s, q) => { const d = decodeURIComponent(q); return /FROM PermissionSet WHERE Name = 'Direct'/.test(d) ? { records: [{ Id: '0PSdirect', Type: 'Regular' }] } : /FROM PermissionSet WHERE Name = 'Grp'/.test(d) ? { records: [{ Id: '0PSgrp', Type: 'Group', PermissionSetGroup: { Status: 'Updated' } }] } : call(s, q); };
  assert.match((await grp(['Direct', 'Grp'], o)).out[0], /^PASS g /, 'the direct set grants although the group is muted');
});

test('classAccess: a yes only a session-based set gives is NEEDS BROWSER naming the set; another source, or a no, is unchanged', { timeout: 30_000 }, async (t) => {
  const go = (o, access = true) => goc(project(t, [klass('c', { expect: { access } })]), org({ apexClass: CLS, ...o }));
  const session = { sessionSets: ['SfUi_Probe'], grantedBy: ['0PSnamed'] };
  const only = 'session-based source: valid only in the session that activates it: Standard Platform User + SfUi_Probe can call SfUiProbeController only in a session that activates SfUi_Probe; sf_login_as runs no login flow, so its session may not activate SfUi_Probe: a no read there is not a FAIL';
  const r = await go(session);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.equal(r.out[0], `NEEDS BROWSER c SfUiProbeController ${only} (org; class API 66.0 from org) [verified] (requirement: req c)`, r.out.join('\n'));
  // Author Apex reaches the class too, and holds only in the session as well.
  assert.ok((await go({ sessionSets: ['SfUi_Probe'], authorApex: ['0PSnamed'] })).out[0].startsWith(`NEEDS BROWSER c SfUiProbeController ${only} (org, Author Apex; `));
  // A branch set file that needs activation.
  const p = project(t, [klass('c')]);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CLS('SfUiProbeController').replace('</PermissionSet>', '<hasActivationRequired>true</hasActivationRequired></PermissionSet>'));
  assert.ok((await goc(p, org({ apexClass: CLS }))).out[0].startsWith(`NEEDS BROWSER c SfUiProbeController ${only} (branch permission set SfUi_Probe; `));
  assert.match((await goc(p, org({ apexClass: CLS, grantedBy: ['0PSprofile'] }))).out[0], /^PASS c /, 'the profile grants it beside the branch set');
  assert.match((await go({ grantedBy: ['0PSnamed'] })).out[0], /^PASS c /, 'control: the same set needing no activation');
  assert.match((await go({ ...session, grantedBy: ['0PSprofile', '0PSnamed'] })).out[0], /^PASS c /, 'the profile grants it too: no session needed');
  assert.match((await go({ sessionSets: ['SfUi_Probe'] })).out[0], /^FAIL c .* cannot call SfUiProbeController/, 'a no is unchanged');
  assert.match((await go({ sessionSets: ['SfUi_Probe'] }, false)).out[0], /^PASS c /, 'an expected no is unchanged');
  assert.match((await go(session, false)).out[0], /^FAIL c .* can call SfUiProbeController, the requirement says not/, 'an unexpected yes stays a FAIL');
});

// Only a source that grants can be what the session lacks, and any one of several that grant is enough.
const BOTH = { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe', 'SfUi_Second'] };
const SESSION_SET = (body) => `<PermissionSet><hasActivationRequired>true</hasActivationRequired>${body}</PermissionSet>`;
const userPermission = (name) => `<userPermissions><enabled>true</enabled><name>${name}</name></userPermissions>`;
test('a yes of two session-based sets names each one that grants it, with or, and no other', { timeout: 30_000 }, async (t) => {
  const p = project(t, [klass('c', { persona: BOTH })]);
  const go1 = async (grantedBy) => (await goc(p, org({ apexClass: CLS, sessionSets: BOTH.permissionSets, grantedBy }))).out[0];
  const names = (line, sets) => assert.ok(line.includes(`can call SfUiProbeController only in a session that activates ${sets}; sf_login_as runs no login flow, so its session may not activate ${sets}: `), line);
  names(await go1(['0PSnamed']), 'SfUi_Probe');
  names(await go1(['0PSsecond']), 'SfUi_Second');
  names(await go1(['0PSnamed', '0PSsecond']), 'SfUi_Probe or SfUi_Second');
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SESSION_SET('<classAccesses><apexClass>SfUiProbeController</apexClass><enabled>true</enabled></classAccesses>'));
  names(await go1([]), 'SfUi_Probe');
  names(await go1(['0PSsecond']), 'SfUi_Probe or SfUi_Second');
  assert.match(await go1(['0PSprofile', '0PSsecond']), /^PASS c /, 'a source outside the session still wins');
});

// A check whose persona names group Grp, covering a member set's key; the member's branch file grants the class or not.
const MEMBER = `${D}permissionsets/SfUi_Probe.permissionset-meta.xml`;
const grpCheck = (t, grant, extra = {}) => {
  const p = project(t, [klass('g', { covers: ['classes/SfUiProbeController', 'permissionsets/SfUi_Probe'], persona: { profile: 'Standard Platform User', permissionSets: ['Grp'] }, ...extra })]);
  if (grant != null) put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CLS('SfUiProbeController', grant));
  return p;
};
const since = (p, o, extra = []) => run(['verify', '--org', 'x', '--checks', p.file, '--since', 'main', ...extra], { api: o.api, git: gitOf([MEMBER]), sf: async () => assert.fail('a class check runs no sf') });

test('a member set of a group the persona names is covered, and judged from its branch file, not the group\'s org set', { timeout: 30_000 }, async (t) => {
  // The org's copy grants, through the group's own set and the member's: the branch's drop decides.
  const o = org({ apexClass: CLS, groupSet: true, members: [['Grp', 'SfUi_Probe'], ['Grp', 'Other']], grantedBy: ['0PSnamed', '0PSm0'] });
  const r = await since(grpCheck(t, false), o);
  assert.match(r.out.find((l) => / g /.test(l)), /^FAIL g SfUiProbeController Standard Platform User \+ Grp cannot call/, r.out.join('\n'));
  assert.equal(r.out.at(-1), 'changed 1, covered 1, uncovered 0, ran 1, passed 0, failed 1');
  assert.ok(o.asked.some((q) => /FROM SetupEntityAccess .* ParentId IN \('0PSm1'\)/.test(q)), 'the other member from the org, not the group set: ' + o.asked.join('\n'));
  assert.ok(!o.asked.some((q) => /'0PSnamed'/.test(q)), 'the group set is not asked');
  const ok = await since(grpCheck(t, true), org({ apexClass: CLS, groupSet: true, members: [['Grp', 'SfUi_Probe']] }));
  assert.match(ok.out.find((l) => / g /.test(l)), /^PASS g SfUiProbeController \(branch permission set SfUi_Probe in group Grp; /, ok.out.join('\n'));
  // Control: no member file, so the group's own set answers, muting and all.
  const orgSet = org({ apexClass: CLS, groupSet: true, members: [['Grp', 'SfUi_Probe']], grantedBy: ['0PSnamed'] });
  assert.match((await goc(grpCheck(t, null), orgSet)).out[0], /^PASS g SfUiProbeController \(org; /);
});

test('a set in a group the persona does not name stays uncovered; a failed member read is exit 2', { timeout: 30_000 }, async (t) => {
  const r = await since(grpCheck(t, true), org({ apexClass: CLS, groupSet: true, members: [['Other', 'SfUi_Probe']] }));
  assert.ok(r.out.includes('UNCOVERED permissionsets/SfUi_Probe: g cover it but do not read it'), r.out.join('\n'));
  // The same reason in JUnit; a key no check names in covers has none.
  const xml = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-junit-')), 'out.xml');
  t.after(() => fs.rmSync(path.dirname(xml), { recursive: true, force: true }));
  await since(grpCheck(t, true), org({ apexClass: CLS, groupSet: true, members: [['Other', 'SfUi_Probe']] }), ['--junit', xml]);
  assert.match(fs.readFileSync(xml, 'utf8'), /UNCOVERED: g cover it but do not read it/);
  const bare = await since(grpCheck(t, true, { covers: ['classes/SfUiProbeController'] }), org({ apexClass: CLS }));
  assert.ok(bare.out.includes('UNCOVERED permissionsets/SfUi_Probe'), bare.out.join('\n'));
  const o = org({ apexClass: CLS });
  const call = o.api.call;
  o.api.call = async (x, q) => (/PermissionSet\.Name/.test(decodeURIComponent(q)) ? Promise.reject(new SfUiError('API_ERROR', 'GET /query answered 503')) : call(x, q));
  const down = await since(grpCheck(t, true), o);
  assert.deepEqual([down.code, down.out[0]], [2, 'x could not be read: API_ERROR: GET /query answered 503']);
});

test('a group\'s muting set takes away its members\' grant: from its branch file, else the org by its 0QM id; per reason', { timeout: 30_000 }, async (t) => {
  const MUTE = 'mutingpermissionsets/Mute.mutingpermissionset-meta.xml';
  const grp = (members, grantedBy, extra = {}) => org({ apexClass: CLS, groupSet: true, members, grantedBy, ...extra });
  // The org's muting set mutes the class the branch member grants.
  const o = grp([['Grp', 'SfUi_Probe'], ['Grp', null]], ['0QMm1']);
  const r = await since(grpCheck(t, true), o);
  assert.match(r.out.find((l) => / g /.test(l)), /^FAIL g SfUiProbeController Standard Platform User \+ Grp cannot call/, r.out.join('\n'));
  assert.ok(o.asked.some((q) => /FROM SetupEntityAccess .* ParentId IN \('0QMm1'\)/.test(q)), o.asked.join('\n'));
  assert.ok(o.asked.some((q) => /FROM MutingPermissionSet WHERE Id IN \('0QMm1'\) AND PermissionsAuthorApex = true/.test(q)), 'Author Apex from the muting set\'s own column: ' + o.asked.join('\n'));
  // Control: the muting set does not hold the class.
  const ok = await since(grpCheck(t, true), grp([['Grp', 'SfUi_Probe'], ['Grp', null]], []));
  assert.match(ok.out.find((l) => / g /.test(l)), /^PASS g SfUiProbeController \(branch permission set SfUi_Probe in group Grp; /, ok.out.join('\n'));
  // The muting set's branch file decides over the org: it mutes an org member's grant, and its drop unmutes it.
  const filed = grpCheck(t, null);
  put(filed, MUTE, SET_CLS('SfUiProbeController'));
  const m = await goc(filed, grp([['Grp', 'Other'], ['Grp', null]], ['0PSm0']));
  assert.match(m.out[0], /^FAIL g SfUiProbeController .* cannot call/, m.out.join('\n'));
  const dropped = grpCheck(t, null);
  put(dropped, MUTE, '<MutingPermissionSet><label>x</label></MutingPermissionSet>');
  assert.match((await goc(dropped, grp([['Grp', 'Other'], ['Grp', null]], ['0PSm0', '0QMm1']))).out[0], /^PASS g SfUiProbeController \(org group Grp; /);
  // Muting is per reason: a muted class grant leaves the member's Author Apex.
  const both = grpCheck(t, null);
  put(both, 'permissionsets/SfUi_Probe.permissionset-meta.xml', '<PermissionSet><classAccesses><apexClass>SfUiProbeController</apexClass><enabled>true</enabled></classAccesses><userPermissions><enabled>true</enabled><name>AuthorApex</name></userPermissions></PermissionSet>');
  put(both, MUTE, SET_CLS('SfUiProbeController'));
  assert.match((await goc(both, grp([['Grp', 'SfUi_Probe'], ['Grp', null]], []))).out[0], /^PASS g SfUiProbeController \(branch permission set SfUi_Probe in group Grp, Author Apex; /);
});

test('group members are asked only for a check covering a changed permission set: no --since, or another change, asks nothing', { timeout: 30_000 }, async (t) => {
  const o = org({ apexClass: CLS, grantedBy: ['0PSnamed'] });
  const call = o.api.call;
  o.api.call = async (x, q) => (/PermissionSetGroupComponent/.test(decodeURIComponent(q)) ? Promise.reject(new SfUiError('API_ERROR', 'GET /query answered 503')) : call(x, q));
  const p = grpCheck(t, null);
  const all = await goc(p, o);
  assert.match(all.out[0], /^PASS g SfUiProbeController/, all.out.join('\n'));
  const cls = `${D}classes/SfUiProbeController.cls`;
  put(p, 'classes/SfUiProbeController.cls', 'public class SfUiProbeController { @AuraEnabled public static void go() {} }');
  const other = await run(['verify', '--org', 'x', '--checks', p.file, '--since', 'main'], { api: o.api, git: gitOf([cls]), sf: async () => assert.fail('no sf') });
  assert.equal(other.code, 0, other.out.join('\n'));
  assert.equal(other.out.at(-1), 'changed 1, covered 1, uncovered 0, ran 1, passed 1, failed 0');
});

// A group file on the branch, holding the named sets and muting sets.
const GROUP_FILE = (sets, mutes = []) => `<PermissionSetGroup>${sets.map((n) => `<permissionSets>${n}</permissionSets>`).join('')}${mutes.map((n) => `<mutingPermissionSets>${n}</mutingPermissionSets>`).join('')}<label>G</label></PermissionSetGroup>`;

test('a group file on the branch decides the group\'s members and muting, over the org\'s components', { timeout: 30_000 }, async (t) => {
  // The branch takes SfUi_Probe out of the group the org has it in: no longer covered, and its grant no longer counts.
  const out = grpCheck(t, true);
  put(out, 'permissionsetgroups/Grp.permissionsetgroup-meta.xml', GROUP_FILE(['Other']));
  const o = org({ apexClass: CLS, groupSet: true, members: [['Grp', 'SfUi_Probe']] });
  const r = await since(out, o);
  assert.ok(r.out.includes('UNCOVERED permissionsets/SfUi_Probe: g cover it but do not read it'), r.out.join('\n'));
  const all = await goc(out, org({ apexClass: CLS, groupSet: true, members: [['Grp', 'SfUi_Probe']] }));
  assert.match(all.out[0], /^FAIL g SfUiProbeController Standard Platform User \+ Grp cannot call/, all.out.join('\n'));
  assert.ok(!o.asked.some((q) => /FROM PermissionSetGroupComponent/.test(q)), 'the org\'s components are not read: ' + o.asked.join('\n'));
  // The branch adds SfUi_Probe to a group the org does not have it in: covered and read from its file.
  const added = grpCheck(t, true);
  put(added, 'permissionsetgroups/Grp.permissionsetgroup-meta.xml', GROUP_FILE(['SfUi_Probe']));
  const a = await since(added, org({ apexClass: CLS, groupSet: true, members: [] }));
  assert.match(a.out.find((l) => / g /.test(l)), /^PASS g SfUiProbeController \(branch permission set SfUi_Probe in group Grp; /, a.out.join('\n'));
  // An org member of the branch group grants by its id; the group's muting set on the branch mutes it.
  const viaOrg = grpCheck(t, null);
  put(viaOrg, 'permissionsetgroups/Grp.permissionsetgroup-meta.xml', GROUP_FILE(['Other']));
  assert.match((await goc(viaOrg, org({ apexClass: CLS, grantedBy: ['0PSnamed'] }))).out[0], /^PASS g SfUiProbeController \(org member of branch group Grp; /);
  const muted = grpCheck(t, null);
  put(muted, 'permissionsetgroups/Grp.permissionsetgroup-meta.xml', GROUP_FILE(['Other'], ['Mute']));
  put(muted, 'mutingpermissionsets/Mute.mutingpermissionset-meta.xml', SET_CLS('SfUiProbeController'));
  assert.match((await goc(muted, org({ apexClass: CLS, grantedBy: ['0PSnamed'] }))).out[0], /^FAIL g SfUiProbeController .* cannot call/);
  // A set the group file names that neither the branch nor the org holds is an ERROR, not a quiet no-grant.
  const gone = grpCheck(t, null);
  put(gone, 'permissionsetgroups/Grp.permissionsetgroup-meta.xml', GROUP_FILE(['Nowhere']));
  assert.match((await goc(gone, org({ apexClass: CLS, setFound: false }))).out[0], /^ERROR g SfUiProbeController group Grp on the branch holds Nowhere, which is neither on the branch nor in the org/);
});

test('coverage and grants read a group\'s members once, by one name rule: the unprefixed group before the project namespace\'s', { timeout: 30_000 }, async (t) => {
  const p = grpCheck(t, true, { covers: ['classes/SfUiProbeController', 'permissionsets/SfUi_Probe', 'permissionsets/B'] });
  inNamespace(p, 'pk');
  put(p, 'permissionsets/B.permissionset-meta.xml', SET_CLS('Nothing'));
  const o = org({ apexClass: CLS, groupSet: true });
  const call = o.api.call;
  // Two groups answer for Grp: the local one holds SfUi_Probe, pk__Grp holds B.
  o.api.call = async (x, q) => (/FROM PermissionSetGroupComponent/.test(decodeURIComponent(q)) ? (o.asked.push(decodeURIComponent(q)), { records: [
    { PermissionSetGroup: { DeveloperName: 'Grp', NamespacePrefix: 'pk' }, PermissionSetId: '0PSb', PermissionSet: { Name: 'B', NamespacePrefix: 'pk' } },
    { PermissionSetGroup: { DeveloperName: 'Grp', NamespacePrefix: null }, PermissionSetId: '0PSa', PermissionSet: { Name: 'SfUi_Probe', NamespacePrefix: null } }] }) : call(x, q));
  const r = await run(['verify', '--org', 'x', '--checks', p.file, '--since', 'main'], { api: o.api, git: gitOf([MEMBER, `${D}permissionsets/B.permissionset-meta.xml`]), sf: async () => assert.fail('no sf') });
  assert.ok(r.out.includes('UNCOVERED permissionsets/B: g cover it but do not read it'), r.out.join('\n'));
  assert.match(r.out.find((l) => /^(PASS|FAIL|ERROR) g /.test(l)), /^PASS g SfUiProbeController \(branch permission set SfUi_Probe in group Grp; /, r.out.join('\n'));
  const reads = o.asked.filter((q) => /FROM PermissionSetGroupComponent/.test(q));
  assert.equal(reads.length, 1, reads.join('\n'));
  assert.match(reads[0], /WHERE PermissionSetGroup\.DeveloperName IN \('Grp'\)$/);
});

test('a failed component query is not kept: a later read of the same group asks the org again', { timeout: 30_000 }, async (t) => {
  const p = project(t, ['g1', 'g2'].map((id) => klass(id, { persona: { profile: 'Standard Platform User', permissionSets: ['Grp'] } })));
  const o = org({ apexClass: CLS, groupSet: true, members: [['Grp', 'SfUi_Probe']], grantedBy: ['0PSnamed'] });
  const call = o.api.call;
  let n = 0;
  o.api.call = async (x, q) => (/FROM PermissionSetGroupComponent/.test(decodeURIComponent(q)) && n++ === 0 ? Promise.reject(new SfUiError('API_ERROR', 'GET /query answered 503')) : call(x, q));
  const r = await goc(p, o);
  assert.match(r.out[0], /^ERROR g1 /, r.out.join('\n'));
  assert.match(r.out[1], /^PASS g2 SfUiProbeController/, r.out.join('\n'));
  assert.equal(n, 2, 'the second read asks again');
});

test('a branch group file\'s org members are looked up once per run, however many checks name the group', { timeout: 30_000 }, async (t) => {
  const p = project(t, ['g1', 'g2'].map((id) => klass(id, { persona: { profile: 'Standard Platform User', permissionSets: ['Grp'] } })));
  put(p, 'permissionsetgroups/Grp.permissionsetgroup-meta.xml', GROUP_FILE(['Other']));
  const o = org({ apexClass: CLS, grantedBy: ['0PSnamed'] });
  const r = await goc(p, o);
  assert.equal(r.out.filter((l) => /^PASS g[12] SfUiProbeController \(org member of branch group Grp; /.test(l)).length, 2, r.out.join('\n'));
  assert.equal(o.asked.filter((q) => /FROM PermissionSet WHERE Name = 'Other'/.test(q)).length, 1, o.asked.join('\n'));
});

test('--plan names a group member key as dropped, and says it reads no org', { timeout: 30_000 }, async (t) => {
  const r = await run(['verify', '--plan', '--checks', grpCheck(t, true).file]);
  assert.ok(r.out.includes('NOTE g: covers permissionsets/SfUi_Probe, which it does not read, so it covers nothing (--plan reads no org, so a member of a permission set group the persona names is not known)'), r.out.join('\n'));
});

test('classAccess: Author Apex on the profile, an org set or a branch set reaches the class without a class grant', { timeout: 30_000 }, async (t) => {
  const prof = await goc(project(t, [klass('c')]), org({ apexClass: CLS, authorApex: ['0PSprofile'] }));
  assert.equal(prof.out[0], 'PASS c SfUiProbeController (org, Author Apex; class API 66.0 from org) [verified]');
  assert.match((await goc(project(t, [klass('c')]), org({ apexClass: CLS, authorApex: ['0PSnamed'] }))).out[0], /^PASS c .*\(org, Author Apex;/);
  assert.match((await goc(project(t, [klass('c')]), org({ apexClass: CLS }))).out[0], /^FAIL c .* cannot call/, 'control: neither grant fails');
  const p = project(t, [klass('c')]);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', '<PermissionSet><userPermissions><enabled>true</enabled><name>AuthorApex</name></userPermissions></PermissionSet>');
  assert.equal((await goc(p, org({ apexClass: CLS }))).out[0], 'PASS c SfUiProbeController (branch permission set SfUi_Probe, Author Apex; class API 66.0 from org) [predicted]');
  const off = project(t, [klass('c')]);
  put(off, 'permissionsets/SfUi_Probe.permissionset-meta.xml', '<PermissionSet><userPermissions><enabled>false</enabled><name>AuthorApex</name></userPermissions></PermissionSet>');
  assert.match((await goc(off, org({ apexClass: CLS }))).out[0], /^FAIL c .* cannot call/, 'enabled false is no grant');
  const not = await goc(project(t, [klass('n', { expect: { access: false } })]), org({ apexClass: CLS, authorApex: ['0PSprofile'] }));
  assert.match(not.out[0], /^FAIL n SfUiProbeController .* can call SfUiProbeController, the requirement says not \(org, Author Apex;/);
});

test('classAccess asks for Author Apex only when class access does not grant, outside a group', { timeout: 30_000 }, async (t) => {
  const authorAsked = async (grantedBy) => {
    const o = org({ apexClass: CLS, grantedBy, authorApex: ['0PSprofile'] });
    const r = await goc(project(t, [klass('g', { persona: { profile: 'Standard Platform User', permissionSets: [] } })]), o);
    assert.match(r.out[0], /^PASS g /, r.out.join('\n'));
    return o.asked.filter((q) => /PermissionsAuthorApex/.test(q)).length;
  };
  assert.equal(await authorAsked(['0PSprofile']), 0, 'class access grants');
  assert.equal(await authorAsked([]), 1, 'control: no class access, so Author Apex decides');
});

test('classAccess: a misspelt set after a granting group or branch set is still an ERROR', { timeout: 30_000 }, async (t) => {
  const two = (sets) => project(t, [klass('c', { persona: { profile: 'Standard Platform User', permissionSets: sets } })]);
  const typo = (o) => { const call = o.api.call; o.api.call = async (x, q) => (/FROM PermissionSet WHERE Name = 'Typo'/.test(decodeURIComponent(q)) ? { records: [] } : call(x, q)); return o; };
  const grp = await goc(two(['Grp', 'Typo']), typo(org({ apexClass: CLS, groupSet: true, grantedBy: ['0PSnamed'] })));
  assert.match(grp.out[0], /^ERROR c SfUiProbeController permission set or group not found: Typo/, grp.out.join('\n'));
  const p = two(['SfUi_Probe', 'Typo']);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CLS('SfUiProbeController'));
  const file = await goc(p, typo(org({ apexClass: CLS, setFound: false })));
  assert.match(file.out[0], /^ERROR c SfUiProbeController permission set or group not found: Typo/, file.out.join('\n'));
  assert.match((await goc(two(['Grp']), org({ apexClass: CLS, groupSet: true, grantedBy: ['0PSnamed'] }))).out[0], /^PASS c SfUiProbeController \(org;/, 'control: the group alone grants');
});

test('classAccess: a class in neither the org nor the branch is an ERROR; a misspelt profile is an ERROR; a class only the branch holds can be granted by a branch set', { timeout: 30_000 }, async (t) => {
  const none = await goc(project(t, [klass('c')]), org({}));
  assert.match(none.out[0], /^ERROR c SfUiProbeController no Apex class SfUiProbeController/);
  assert.equal(none.code, 1);
  const bad = await goc(project(t, [klass('c')]), org({ apexClass: CLS, noProfile: true }));
  assert.match(bad.out[0], /^ERROR c SfUiProbeController no profile Standard Platform User in the org/);
  const p = project(t, [klass('c')]);
  put(p, 'classes/SfUiProbeController.cls', 'public class SfUiProbeController {}');
  put(p, 'classes/SfUiProbeController.cls-meta.xml', '<ApexClass><apiVersion>67.0</apiVersion></ApexClass>');
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CLS('SfUiProbeController'));
  assert.match((await goc(p, org({}))).out[0], /^PASS c SfUiProbeController \(branch permission set SfUi_Probe; class API 67.0 from branch\)/);
});

test('a classAccess check whose branch class meta file resolves into the bench key at read time is refused, not an ERROR line, no org', { timeout: 30_000 }, async (t) => {
  const key = benchKey(t);
  const p = project(t, [klass('c')]);
  put(p, 'classes/SfUiProbeController.cls', 'public class SfUiProbeController {}');
  put(p, 'classes/SfUiProbeController.cls-meta.xml', '<ApexClass><apiVersion>67.0</apiVersion></ApexClass>');
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CLS('SfUiProbeController'));
  assert.equal((await goc(p, org({}))).code, 0, 'control: the check runs with no link into the key');
  const meta = path.join(p.dir, D, 'classes/SfUiProbeController.cls-meta.xml');
  intoKey(key, meta);
  refused(await goc(p, org({})), meta);
});

test('classAccess walks the classes folder once for its class file and its meta file', { timeout: 30_000 }, async (t) => {
  const p = project(t, [klass('c')]);
  put(p, 'classes/Other.cls', 'public class Other {}');
  const walks = [];
  const real = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (dir, ...rest) => { if (String(dir).endsWith('/classes')) walks.push(dir); return real(dir, ...rest); });
  const r = await goc(p, org({}));
  assert.match(r.out[0], /^ERROR c SfUiProbeController no Apex class/, r.out.join('\n'));
  assert.equal(walks.length, 1, walks.join('\n'));
});

test('classAccess finds a nested class and its API version on the branch', { timeout: 30_000 }, async (t) => {
  const p = project(t, [klass('c')]);
  put(p, 'classes/services/SfUiProbeController.cls', 'public class SfUiProbeController {}');
  put(p, 'classes/services/SfUiProbeController.cls-meta.xml', '<ApexClass><apiVersion>68.0</apiVersion></ApexClass>');
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CLS('SfUiProbeController'));
  assert.match((await goc(p, org({}))).out[0], /^PASS c SfUiProbeController \(branch permission set SfUi_Probe; class API 68.0 from branch\)/);
});

test('classAccess takes the exact-case class file over a differently cased one, found at any depth', { timeout: 30_000 }, async (t) => {
  const p = project(t, [klass('c')]);
  put(p, 'classes/a/sfuiprobecontroller.cls-meta.xml', '<ApexClass><apiVersion>50.0</apiVersion></ApexClass>');
  put(p, 'classes/b/c/SfUiProbeController.cls-meta.xml', '<ApexClass><apiVersion>69.0</apiVersion></ApexClass>');
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CLS('SfUiProbeController'));
  assert.match((await goc(p, org({}))).out[0], /class API 69.0 from branch\)/);
});

test('classAccess: expect.access false is a requirement, and a grant fails it; the detail always carries the API version', { timeout: 30_000 }, async (t) => {
  const p = project(t, [klass('c', { expect: { access: false }, persona: { profile: 'Standard Platform User', permissionSets: [] } })]);
  const denied = await goc(p, org({ apexClass: CLS }));
  assert.match(denied.out[0], /^PASS c .*class API 66.0 from org\)/);
  const granted = await goc(p, org({ apexClass: CLS, grantedBy: ['0PSprofile'] }));
  assert.equal(granted.code, 1);
  assert.match(granted.out[0], /^FAIL c SfUiProbeController Standard Platform User can call SfUiProbeController, the requirement says not \(org; class API 66.0 from org\)/);
  assert.match(granted.out[0], /\(requirement: req c\)$/);
});

test('classAccess without a class takes the entry classes the covered bundles import, ns.Class.method as ns__Class', { timeout: 30_000 }, async (t) => {
  const p = project(t, [klass('c', { class: undefined, covers: ['lwc/a'] }), klass('d', { class: undefined, covers: ['lwc/b'] })]);
  put(p, 'lwc/b/b.js', "import q from '@salesforce/apex/Fourth.go';");
  put(p, 'lwc/a/a.js', "import x from '@salesforce/apex/First.go';\nimport y from '@salesforce/apex/pk.Second.go';\nimport z from '@salesforce/apex/First.other';");
  put(p, 'lwc/a/a.html', '<template></template>');
  const o = org({ apexClass: CLS, grantedBy: ['0PSprofile'] });
  const r = await goc(p, o);
  assert.deepEqual(r.out.slice(0, 2).map((l) => l.split(' ').slice(0, 3).join(' ')), ['PASS c First', 'PASS c pk__Second']);
  assert.ok(o.asked.some((q) => /FROM ApexClass WHERE Name = 'Second' AND NamespacePrefix = 'pk'/.test(q)), o.asked.join('\n'));
  assert.ok(o.asked.some((q) => /FROM ApexClass WHERE Name = 'First' AND NamespacePrefix = null ORDER BY/.test(q)));
});

test('classAccess reads .ts files and apexContinuation imports, and skips commented-out ones', { timeout: 30_000 }, async (t) => {
  const p = project(t, [klass('c', { class: undefined, covers: ['lwc/a'] })]);
  put(p, 'lwc/a/a.ts', "import x from '@salesforce/apex/FromTs.go';\n  // import o from '@salesforce/apex/Old.go';");
  put(p, 'lwc/a/a.js', "import y from '@salesforce/apexContinuation/Cont.go';");
  const o = org({ apexClass: CLS });
  const r = await goc(p, o);
  assert.deepEqual(r.out.filter((l) => /^(PASS|FAIL|ERROR) c /.test(l)).map((l) => l.split(' ')[2]).sort(), ['Cont', 'FromTs']);
  assert.equal(o.asked.filter((q) => /PermissionsAuthorApex/.test(q)).length, 1, 'two classes, one Author Apex query');
  const flaky = org({ apexClass: CLS });
  const call = flaky.api.call;
  let failed = 0;
  flaky.api.call = async (x, q) => (/PermissionsAuthorApex/.test(decodeURIComponent(q)) && !failed++ ? Promise.reject(new Error('HTTP 503')) : call(x, q));
  const out = (await goc(p, flaky)).out.filter((l) => /^(PASS|FAIL|ERROR) c /.test(l)).map((l) => l.split(' ')[0]);
  assert.deepEqual(out.sort(), ['ERROR', 'FAIL'], 'one 503 errors one class, not the next, in either order');
});

test('an unprefixed class is looked up with no prefix, or the project namespace when it has one', { timeout: 30_000 }, async (t) => {
  const o = org({ apexClass: CLS });
  await goc(project(t, [klass('c')]), o);
  assert.ok(o.asked.some((q) => /FROM ApexClass WHERE Name = 'SfUiProbeController' AND NamespacePrefix = null ORDER BY/.test(q)), o.asked.join('\n'));
  const p = project(t, [klass('c')]);
  fs.writeFileSync(path.join(p.dir, 'sfdx-project.json'), JSON.stringify({ namespace: 'ns', packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
  const o2 = org({ apexClass: CLS });
  await goc(p, o2);
  assert.ok(o2.asked.some((q) => /Name = 'SfUiProbeController' AND \(NamespacePrefix = null OR NamespacePrefix = 'ns'\) ORDER BY/.test(q)), o2.asked.join('\n'));
});

test('a project in namespace ns reads a branch set granting Cls as granting ns__Cls', { timeout: 30_000 }, async (t) => {
  const p = project(t, [klass('c', { class: 'ns__Cls' })]);
  fs.writeFileSync(path.join(p.dir, 'sfdx-project.json'), JSON.stringify({ namespace: 'ns', packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CLS('Cls'));
  assert.match((await goc(p, org({ apexClass: CLS }))).out[0], /^PASS c ns__Cls \(branch permission set SfUi_Probe/);
  const other = project(t, [klass('c', { class: 'other__Cls' })]);
  fs.writeFileSync(path.join(other.dir, 'sfdx-project.json'), JSON.stringify({ namespace: 'ns', packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
  put(other, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CLS('Cls'));
  assert.match((await goc(other, org({ apexClass: CLS }))).out[0], /^FAIL c other__Cls/, 'the unprefixed name stands for ns__ only in the project namespace');
});

test('a stop partway through a classless check lists the unrun classes as skipped stopped/<check>/<class> cases', { timeout: 30_000 }, async (t) => {
  const ac = new AbortController();
  const p = project(t, [klass('c', { class: undefined, covers: ['lwc/a'] }), klass('d', { class: undefined, covers: ['lwc/b'] }), klass('e', { class: undefined, covers: ['lwc/none'] })]);
  put(p, 'lwc/b/b.js', "import q from '@salesforce/apex/Fourth.go';");
  put(p, 'lwc/a/a.js', "import x from '@salesforce/apex/First.go';\nimport y from '@salesforce/apex/Second.go';\nimport z from '@salesforce/apex/Third.go';");
  const o = org({ apexClass: CLS, grantedBy: ['0PSprofile'] });
  const call = o.api.call;
  o.api.call = async (...a) => { ac.abort(); return call(...a); };
  const out = path.join(p.dir, 'v.xml');
  const r = await run(['verify', '--org', 'x', '--checks', p.file, '--junit', out], { api: o.api, signal: ac.signal });
  assert.ok(!r.out.some((l) => /^ERROR e/.test(l)), 'a check after the stop is not visited: no ERROR from its missing import');
  for (const l of ['STOPPED c Second', 'STOPPED c Third', 'STOPPED d ', 'STOPPED e ']) assert.ok(r.out.some((x) => x.startsWith(l)), `${l}: ${r.out.join('\n')}`);
  assert.match(r.out.at(-1), /, stopped 4$/);
  const xml = fs.readFileSync(out, 'utf8');
  assert.ok(xml.includes('name="stopped/c/Second"') && xml.includes('name="stopped/c/Third"'), xml);
  assert.ok(!xml.includes('stopped/c/First') && !xml.includes('name="stopped/c"'), 'First ran, and the check has results');
  assert.ok(xml.includes('name="stopped/d"') && !xml.includes('stopped/d/'), 'a check with no result is reported whole, not per class');
  assert.ok(xml.includes('name="stopped/e"'));
  assert.match(xml, /skipped="4"/);
});

test('--since runs a covered class with no @AuraEnabled and a covered bundle that lost its last import, and does not exit 0 on nothing', { timeout: 30_000 }, async (t) => {
  const p = project(t, [klass('c', { covers: ['classes/Rest'], class: 'Rest' })]);
  put(p, 'classes/Rest.cls', '@RestResource(urlMapping=\'/x\') global class Rest { @HttpGet global static String get() { return \'\'; } }');
  const git = gitOf([`${D}classes/Rest.cls`]);
  const rest = await run(['verify', '--org', 'x', '--checks', p.file, '--since', 'main'], { git, api: org({ apexClass: CLS }).api });
  assert.equal(rest.code, 1, rest.out.join('\n'));
  assert.ok(rest.out.some((l) => l.startsWith('FAIL c Rest ')), rest.out.join('\n'));
  assert.ok(!rest.out.some((l) => /no checkable change/.test(l)));
  const b = project(t, [klass('d', { class: undefined, covers: ['lwc/a'] })]);
  put(b, 'lwc/a/a.js', "import { LightningElement } from 'lwc';");
  const lost = await run(['verify', '--org', 'x', '--checks', b.file, '--since', 'main'], { git: gitOf([`${D}lwc/a/a.js`]), api: org({ apexClass: CLS }).api });
  assert.equal(lost.code, 1, lost.out.join('\n'));
  assert.ok(lost.out.some((l) => /^ERROR d d no class, and no covered lwc bundle imports Apex/.test(l)), lost.out.join('\n'));
});

test('a class moved into a subfolder is not deleted, and a bundle with no .js, .ts or .html left is gone', { timeout: 30_000 }, (t) => {
  const { dir } = project(t, []);
  const p = { root: dir, dirs: ['force-app'] };
  put({ dir }, 'classes/services/Moved.cls', 'public class Moved { @AuraEnabled public static void go() {} }');
  put({ dir }, 'lwc/cssonly/cssonly.css', '.a {}');
  put({ dir }, 'lwc/live/live.html', '<template></template>');
  const covers = new Set(['classes/Moved', 'classes/Gone', 'lwc/cssonly', 'lwc/live']);
  const got = verify.changes([`${D}classes/Moved.cls`, `${D}classes/services/Moved.cls`, `${D}classes/Gone.cls`, `${D}lwc/cssonly/cssonly.js`, `${D}lwc/live/live.js`], p, covers);
  const del = (k) => got.items.get(k)?.every((x) => x.deleted);
  assert.deepEqual([del('classes/Moved'), del('classes/services/Moved')], [false, false], 'neither path of a moved class is deleted: its name is on the branch');
  assert.equal(del('classes/Gone'), true);
  assert.equal(del('lwc/cssonly'), true, 'a css-only bundle is gone');
  assert.equal(del('lwc/live'), false);
});

test('a bundle is gone only when no package directory holds it with code: an earlier code-less folder does not hide the live one', { timeout: 30_000 }, (t) => {
  const { dir } = project(t, []);
  const p = { root: dir, dirs: ['first', 'force-app'] };
  fs.mkdirSync(path.join(dir, 'first/main/default/lwc/x'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'first/main/default/lwc/x/x.css'), '.a {}');
  put({ dir }, 'lwc/x/x.js', "import go from '@salesforce/apex/A.go';");
  const got = verify.changes(['first/main/default/lwc/x/x.css', `${D}lwc/x/x.js`], p, new Set());
  assert.deepEqual([[...got.items.keys()], [...got.gone]], [['lwc/x'], []], 'the bundle is live in the later directory');
});

test('a class is live-checkable only with an @AuraEnabled method: not a DTO property, not a commented-out annotation', { timeout: 30_000 }, (t) => {
  const { dir } = project(t, []);
  const p = { root: dir, dirs: ['force-app'] };
  const src = { Method: 'public with sharing class A { @AuraEnabled(cacheable=true) public static String go() { return null; } }', Dto: 'public class D { @AuraEnabled public String name; @AuraEnabled public Integer n { get; set; } }',
    Stacked: "public class S { @AuraEnabled(cacheable=true)\n @SuppressWarnings('PMD.X')\n @Deprecated\n public static String go() { return null; } }", Slashes: 'public class P { // handles /api/* paths\n @AuraEnabled public static void go() {} /* end */ }',
    DtoThenMethod: 'public class T { @AuraEnabled public String name; public static void other() {} }',
    Line: 'public class L { // @AuraEnabled public static void go() {}\n public static void other() {} }', Block: 'public class B { /* @AuraEnabled\n public static void go() {} */ }', Lower: 'public class W { @auraenabled\n global static void go() {} }' };
  for (const [n, c] of Object.entries(src)) touch(dir, [`${D}classes/${n}.cls`]) || fs.writeFileSync(path.join(dir, D, `classes/${n}.cls`), c);
  const got = verify.changes(Object.keys(src).map((n) => `${D}classes/${n}.cls`), p, new Set());
  assert.deepEqual([...got.items.keys()].sort(), ['classes/Lower', 'classes/Method', 'classes/Slashes', 'classes/Stacked']);
  assert.deepEqual(got.other.sort(), ['classes/Block', 'classes/Dto', 'classes/DtoThenMethod', 'classes/Line']);
});

test('classAccess BAD_CHECK is shape only: no class and no lwc key, a non-boolean expect.access, a bad class name, no object needed', { timeout: 30_000 }, async (t) => {
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  assert.match(bad(klass('a', { class: undefined, covers: ['classes/X'] })), /^a: no class, and covers names no lwc bundle/);
  assert.equal(bad(klass('a', { class: undefined, covers: ['lwc/plain'] })), undefined, 'a bundle the branch may have changed is not a shape error');
  assert.match(bad(klass('a', { expect: { access: 'yes' } })), /^a: expect.access must be true or false/);
  assert.match(bad(klass('a', { expect: {} })), /expect.access/);
  assert.match(bad(klass('a', { class: "X'; DROP" })), /^a: class must be a plain API name/);
  assert.match(bad(klass('a', { class: 5 })), /class must be a plain API name/);
  assert.equal(bad(klass('a', { class: 'ns__Name' })), undefined, 'ns__Name is a plain name, and no object is needed');
  const r = await run(['verify', '--org', 'o', '--checks', project(t, [klass('z', { class: undefined, covers: ['classes/X'] })]).file]);
  assert.equal(r.code, 2);
  assert.match(r.out[0], /^BAD_CHECK z: no class, and covers names no lwc bundle/);
});

test('--plan notes a classless check whose bundles import no Apex, and exits 0', { timeout: 30_000 }, async (t) => {
  const p = project(t, [klass('c', { class: undefined, covers: ['lwc/a'] }), klass('d', { class: undefined, covers: ['lwc/b'] }), klass('e', { covers: ['lwc/b'] }), klass('f', { class: undefined, covers: ['lwc/b', 'lwc/gone'] })]);
  put(p, 'lwc/a/a.js', "import x from '@salesforce/apex/First.go';");
  put(p, 'lwc/b/b.js', "import { LightningElement } from 'lwc';");
  const r = await run(['verify', '--plan', '--checks', p.file, '--since', 'main'], { git: gitOf([`${D}lwc/gone/gone.js`, `${D}lwc/b/b.js`]) });
  assert.equal(r.code, 0);
  assert.ok(r.out.some((l) => l.startsWith('NOTE d: no covered lwc bundle imports Apex on the branch, so it will be an ERROR at run time')), r.out.join('\n'));
  assert.ok(!r.out.some((l) => /^NOTE [cef]: no covered lwc bundle/.test(l)), 'c imports Apex, e names its class, f covers a deleted bundle and FAILs as deleted');
});

test('a classless check whose bundle is deleted or has no Apex import is an ERROR result, not exit 2', { timeout: 30_000 }, async (t) => {
  const p = project(t, [klass('c', { class: undefined, covers: ['lwc/plain'] })]);
  const r = await goc(p, org({}));
  assert.equal(r.code, 1);
  assert.match(r.out[0], /^ERROR c c no class, and no covered lwc bundle imports Apex/, r.out.join('\n'));
  put(p, 'lwc/plain/plain.js', "import { LightningElement } from 'lwc';");
  assert.match((await goc(p, org({}))).out[0], /^ERROR c c no class/);
});

// ---- grants under runAs: object and field verbs from the persona's describe, in the record validate ----
const grants = (id, expect, extra = {}) => ({ id, kind: 'grants', requirement: `req ${id}`, covers: ['permissionsets/SfUi_Probe'], persona: { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe'] }, object: 'SfUiProbe__c', expect, ...extra });

test('a grants object or field check becomes one runAs method per verb, each failing with what the persona can or cannot do', () => {
  const { apex, methods } = verify.generate([grants('g1', { create: true, delete: false }), grants('g2', { read: false, edit: true }, { field: 'Count__c' })]);
  assert.deepEqual([...methods], [['c0_0', { check: 'g1', name: 'create SfUiProbe__c' }], ['c0_1', { check: 'g1', name: 'delete SfUiProbe__c' }],
    ['c1_0', { check: 'g2', name: 'read SfUiProbe__c.Count__c' }], ['c1_1', { check: 'g2', name: 'edit SfUiProbe__c.Count__c' }]]);
  assert.ok(apex.includes("String no = denied(u, 'SfUiProbe__c', null, 'create');\n        if ((no == null) != true) System.assert(false, 'Standard Platform User + SfUi_Probe cannot create SfUiProbe__c' + no);"));
  assert.ok(apex.includes("String no = denied(u, 'SfUiProbe__c', null, 'delete');\n        if ((no == null) != false) System.assert(false, 'Standard Platform User + SfUi_Probe can delete SfUiProbe__c, the requirement says not');"));
  assert.ok(apex.includes("denied(u, 'SfUiProbe__c', 'Count__c', 'edit')"));
  assert.equal(apex.split('static String denied(').length, 2, 'one helper');
  // The precedence: a field the persona cannot reach says nothing more; a field check on an object it cannot reach names the object.
  assert.ok(apex.includes("        return !fl ? '' : !o && fld != null ? ': it cannot ' + verb + ' ' + obj : !o ? '' : null;\n    }\n"), 'the return expression as written');
  // The object and field must exist before runAs: else a typo would read as "cannot". The verbs are read as the persona.
  for (const part of ["'SETUP: object not found: ' + obj", "'SETUP: field not found: ' + obj + '.' + fld", 'System.runAs(u) {', 'd.isCreateable()', 'd.isDeletable()', 'd.isUpdateable()', 'd.isAccessible()', 'x.isUpdateable()', 'x.isAccessible()']) assert.ok(apex.includes(part), part);
  assert.ok(!verify.generate([rec('r0', ['k'])]).apex.includes('denied('), 'a record-only class has no helper');
});

test('a namespaced object and field in a grants check reach the runAs Apex as written', () => {
  const c = grants('n1', { read: true }, { object: 'ns__Obj__c', field: 'ns__F__c' });
  const { apex } = verify.generate([c], 'ns');
  assert.ok(apex.includes("String no = denied(u, 'ns__Obj__c', 'ns__F__c', 'read');"), apex);
});

test('verify runs grants object and field checks in the record validate, verified, and a permission check still reads', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [grants('g1', { create: true, delete: false }), rec('count-rule', [RULE])]);
  const seen = [];
  const sf = async (args, { cwd }) => {
    seen.push({ args, src: fs.existsSync(cwd) ? fs.readFileSync(path.join(cwd, D, 'classes/SfTesterVerifyTest.cls'), 'utf8') : '' });
    return seen.length === 1 ? OK_ENVELOPE : REPORT_OF(['c0_0', 'c1_0', 'c1_1'], { c0_1: 'Standard Platform User + SfUi_Probe can delete SfUiProbe__c, the requirement says not' });
  };
  // The org answers whether SfUi_Probe, which has no branch file, is a group whose member sets go in.
  let rows;
  const r = await run(['verify', '--org', 'o', '--checks', file], { sf, api: org().api, counts: (c) => { rows = c.rows; } });
  assert.deepEqual(rows.map((x) => [x.check.id, x.check.requirement, x.name, x.status, x.evidence]), [['g1', 'req g1', 'create SfUiProbe__c', 'pass', 'verified'], ['g1', 'req g1', 'delete SfUiProbe__c', 'fail', 'verified'], ['count-rule', 'req count-rule', 'rejects', 'pass', 'verified'], ['count-rule', 'req count-rule', 'accepts', 'pass', 'verified']], 'each answer with the check that asked it');
  assert.ok(rows.every((x) => r.out.includes(x.line)), 'its line as printed');
  assert.equal(seen.filter((s) => s.args[2] === 'validate').length, 1, 'one validate for both kinds');
  assert.ok(seen[0].src.includes('static String denied('));
  assert.ok(r.out.includes("PASS g1 create SfUiProbe__c (the persona's describe under runAs; not checked: a save, Apex class access, the page layer, record sharing, a real user's role and groups) [verified]"), r.out.join('\n'));
  assert.ok(r.out.includes("FAIL g1 delete SfUiProbe__c Standard Platform User + SfUi_Probe can delete SfUiProbe__c, the requirement says not (the persona's describe under runAs) [verified] (requirement: req g1)"), r.out.join('\n'));
  // Every runAs PASS says what it did not check, by kind; a FAIL already answers, so it does not.
  assert.ok(r.out.includes("PASS count-rule rejects (not checked: Apex class access, the page layer, real records and their sharing, a real user's role and groups) [verified]"), r.out.join('\n'));
  assert.deepEqual([verify.validates({ kind: 'grants', object: 'X' }), verify.validates({ kind: 'grants', permission: 'X' })], [true, false], "the replay's ceiling counts the validate");
  // A permission check deploys nothing: no validate runs for it.
  const p = project(t, [grants('p1', { held: true }, { object: undefined, permission: 'SfUi_See_More' })]);
  const o = org();
  await run(['verify', '--org', 'o', '--checks', p.file], { api: o.api, sf: async () => assert.fail('a permission check runs no sf') });
});
test('a runAs no on an expected grants yes is NEEDS BROWSER naming the session-based set that grants it; a no stays a PASS', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [grants('g1', { read: true, delete: false })]);
  const go = (o, bad, checks = file) => run(['verify', '--org', 'o', '--checks', checks], { api: o.api, sf: async (args) => (args[2] === 'validate' ? OK_ENVELOPE : REPORT_OF(bad ? [] : ['c0_1'], bad ?? { c0_0: 'Standard Platform User + SfUi_Probe cannot read SfUiProbe__c' })) });
  // A test cannot activate a session-based set (measured), so runAs cannot show a grant that rests on one.
  const r = await go(org({ sessionSets: ['SfUi_Probe'], grantIds: ['0PSnamed'] }));
  assert.ok(r.out.some((l) => l.startsWith('NEEDS BROWSER g1 read SfUiProbe__c runAs cannot activate the session-based SfUi_Probe') && l.includes('so it cannot show a grant that rests on it; sf_login_as runs no login flow')), r.out.join('\n'));
  // Two that each grant it are "them".
  const two = project(t, [grants('g1', { read: true, delete: false }, { persona: BOTH })]).file;
  const them = await go(org({ sessionSets: BOTH.permissionSets, grantIds: ['0PSnamed', '0PSsecond'] }), undefined, two);
  assert.ok(them.out.some((l) => l.startsWith('NEEDS BROWSER g1 read SfUiProbe__c runAs cannot activate the session-based SfUi_Probe or SfUi_Second, so it cannot show a grant that rests on them; ')), them.out.join('\n'));
  // Control: the session-based set grants delete, not read, so it cannot be why read is missing: the FAIL stands.
  const other = await go(org({ sessionSets: ['SfUi_Probe'], grantIds: ['0PSnamed'], objectGrants: ['Delete'] }));
  assert.ok(other.out.some((l) => l.startsWith('FAIL g1 read SfUiProbe__c Standard Platform User + SfUi_Probe cannot read SfUiProbe__c')), other.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith('PASS g1 delete SfUiProbe__c ')), 'an expected no is unchanged');
  // Control: the same answer with no session-based set stays a FAIL.
  assert.ok((await go(org())).out.some((l) => l.startsWith('FAIL g1 read SfUiProbe__c Standard Platform User + SfUi_Probe cannot read SfUiProbe__c')));
  // A runAs yes on an expected no is a FAIL whatever the sets: activation only adds grants.
  const yes = await go(org({ sessionSets: ['SfUi_Probe'], grantIds: ['0PSnamed'] }), { c0_1: 'Standard Platform User + SfUi_Probe can delete SfUiProbe__c, the requirement says not' });
  assert.ok(yes.out.some((l) => l.startsWith('FAIL g1 delete SfUiProbe__c ')), yes.out.join('\n'));
  // A failed set read is an ERROR that keeps the runAs answer, never a silent FAIL.
  const down = org();
  const call = down.api.call;
  down.api.call = async (x, p, ...more) => { if (/FROM PermissionSet WHERE Name/.test(decodeURIComponent(p))) throw new (require('../src/errors').SfUiError)('API_ERROR', 'down'); return call(x, p, ...more); };
  const dn = await go(down);
  assert.ok(dn.out.includes('ERROR g1 read SfUiProbe__c Standard Platform User + SfUi_Probe cannot read SfUiProbe__c; whether a set is session-based could not be read: API_ERROR: down (requirement: req g1)'), dn.out.join('\n'));
  // So is a failed read of what the session-based set grants.
  const rows = org({ sessionSets: ['SfUi_Probe'], grantIds: ['0PSnamed'] });
  const via = rows.api.call;
  rows.api.call = async (x, p, ...more) => { if (/FROM ObjectPermissions/.test(decodeURIComponent(p))) throw new (require('../src/errors').SfUiError)('API_ERROR', 'down'); return via(x, p, ...more); };
  const gr = await go(rows);
  assert.ok(gr.out.includes('ERROR g1 read SfUiProbe__c Standard Platform User + SfUi_Probe cannot read SfUiProbe__c; whether a session-based set grants it could not be read: API_ERROR: down (requirement: req g1)'), gr.out.join('\n'));
});

test('each PASS and FAIL of a record, apex or flow case is NEEDS BROWSER for a persona with a session-based set, and starts with what the test got', { timeout: 30_000 }, async (t) => {
  const persona = { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe'] };
  const flow = { id: 'f', kind: 'flow', requirement: 'req f', covers: ['flows/F'], persona, flow: 'F', cases: [{ name: 'greets', expect: { returns: { out: 'hi' } } }, { name: 'stops', expect: { throws: 'no' } }] };
  const p = project(t, [rec('r', [RULE]), apex('a'), flow]);
  put(p, 'flows/F.flow-meta.xml', '<Flow><processType>AutoLaunchedFlow</processType><status>Active</status></Flow>');
  // Each row as generate's asserts answer it: a message for a FAIL, null for a PASS. c0 the record, c1 the apex, c2 the flow check.
  const go = async (o, rows) => {
    const ok = Object.keys(rows).filter((m) => rows[m] === null);
    const bad = Object.fromEntries(Object.entries(rows).filter(([, m]) => m !== null));
    const r = await run(['verify', '--org', 'o', '--checks', p.file], { api: o.api, sf: async (args) => (args[2] === 'validate' ? OK_ENVELOPE : REPORT_OF(ok, bad)) });
    return ['r rejects', 'r accepts', 'a returns pong', 'a a bad id throws', 'f greets', 'f stops'].map((n) => r.out.find((l) => l.replace(/^(NEEDS BROWSER|[A-Z]+) /, '').startsWith(`${n} `)) ?? assert.fail(`${n}: ${r.out.join('\n')}`));
  };
  const passes = { c0_0: null, c0_1: null, c1_0: null, c1_1: null, c2_0: null, c2_1: null };
  const refused = { c0_0: 'expected the error "Count cannot be negative", got: "no access"', c0_1: 'expected a save, got: "no access"', c1_0: 'expected a return, but it threw System.NoAccessException: x', c1_1: 'expected an error containing Invalid id, got: x', c2_0: 'System.LimitException: x', c2_1: null };
  const went = { ...passes, c0_0: 'expected a rejection, but it saved', c1_0: 'expected "pong null", got true', c1_1: 'expected a throw, but it returned a', c2_0: 'expected true, got null', c2_1: 'expected a throw, but it returned a' };
  const status = (rows) => rows.map((l) => l.match(/^(NEEDS BROWSER|[A-Z]+) /)[1]);
  const [N, P, F] = ['NEEDS BROWSER', 'PASS', 'FAIL'];
  const sess = () => org({ sessionSets: ['SfUi_Probe'] });
  const by = 'the test ran without the session-based SfUi_Probe, which it cannot activate, so this is not the persona\'s answer; sf_login_as runs no login flow, so ';
  // The test ran without the set, so no answer is that persona's: each PASS too, whatever its case expects.
  const passed = await go(sess(), passes);
  assert.deepEqual(status(passed), [N, N, N, N, N, N], passed.join('\n'));
  assert.ok(passed[0].startsWith(`NEEDS BROWSER r rejects the case went as expected; ${by}`) && passed[0].endsWith('(requirement: req r)'), passed[0]);
  assert.match(passed[4], /^NEEDS BROWSER f greets the case went as expected; .*\(the flow ran with system access, not the persona's; /, 'a note of the row stays');
  for (const rows of [refused, went]) {
    const lines = await go(sess(), rows);
    assert.deepEqual(status(lines), [N, N, N, N, N, N], lines.join('\n'));
    ['r rejects', 'r accepts', 'a returns pong', 'a a bad id throws', 'f greets', 'f stops'].forEach((n, i) => assert.ok(lines[i].startsWith(`NEEDS BROWSER ${n} ${rows[['c0_0', 'c0_1', 'c1_0', 'c1_1', 'c2_0', 'c2_1'][i]] ?? 'the case went as expected'}; ${by}`), lines[i]));
    assert.ok(lines[4].includes("(the flow ran with system access, not the persona's)"), lines[4]);
  }
  const { apex: src } = verify.generate([rec('r', [RULE]), apex('a')]);
  // A value the record does not take fails before the act, so no session changes it: SETUP, an ERROR.
  assert.match(src, /try \{\n( +rec\.put\(.*\);\n)+ +\} catch \(Exception e\) \{ System\.assert\(false, 'SETUP: ' \+ e\.getMessage\(\)\); \}/);
  const fault = await go(sess(), { ...passes, c0_1: 'SETUP: Invalid field Nope__c for SfUiProbe__c' });
  assert.match(fault[1], /^ERROR r accepts SETUP: Invalid field Nope__c/);
  // Either column of the org's row says session-based.
  for (const more of [{ Type: 'Session' }, { HasActivationRequired: true }]) {
    const o = org();
    const { call } = o.api;
    o.api.call = async (x, q) => { const r = await call(x, q); return /FROM PermissionSet WHERE Name/.test(decodeURIComponent(q)) ? { records: r.records.map((y) => ({ ...y, ...more })) } : r; };
    assert.deepEqual(status(await go(o, refused)), [N, N, N, N, N, N], JSON.stringify(more));
  }
  // Control: no session-based set, so each answer stays.
  assert.deepEqual(status(await go(org(), went)), [F, P, F, F, F, F]);
  assert.deepEqual(status(await go(org(), passes)), [P, P, P, P, P, P]);
  assert.deepEqual(status(await go(org(), refused)), [F, F, F, F, F, P]);
});

test('session-based is what the test ran with: the branch file only when the validate carried it, else the org', { timeout: 30_000 }, async (t) => {
  const NO = { c0_1: 'expected a save, got: "no access"' };
  const go = async (rel, session, { inOrg, carry, fails }) => {
    const p = project(t, [rec('r', [RULE]), ...(carry ? [grants('g', { read: true })] : [])]);
    put(p, rel, `<X><hasActivationRequired>${session}</hasActivationRequired></X>`);
    const failed = JSON.stringify({ status: 0, result: { status: 'Failed', details: { componentFailures: [{ componentType: 'PermissionSet', fullName: 'SfUi_Probe', problem: 'bad' }] } } });
    const answers = [...(fails ? [OK_ENVELOPE, failed] : []), OK_ENVELOPE, REPORT_OF(['c0_0', 'c1_0'], NO)];
    const r = await run(['verify', '--org', 'o', '--checks', p.file], { sf: async () => answers.shift(), api: org({ sessionSets: inOrg ? ['SfUi_Probe'] : [] }).api });
    return r.out.find((l) => / r accepts /.test(l)).split(' r ')[0];
  };
  for (const rel of ['permissionsets/SfUi_Probe.permissionset-meta.xml', 'permissionsetgroups/SfUi_Probe.permissionsetgroup-meta.xml']) {
    assert.equal(await go(rel, false, { inOrg: true }), 'NEEDS BROWSER', `${rel}: not carried, session-based in the org`);
    assert.equal(await go(rel, true, { inOrg: false }), 'FAIL', `${rel}: not carried, regular in the org`);
    assert.equal(await go(rel, false, { inOrg: true, carry: true }), 'FAIL', `${rel}: carried for a grants check, regular on the branch`);
    assert.equal(await go(rel, true, { inOrg: false, carry: true }), 'NEEDS BROWSER', `${rel}: carried, session-based on the branch`);
    assert.equal(await go(rel, true, { inOrg: false, carry: true, fails: true }), 'FAIL', `${rel}: dropped from the second validate, regular in the org`);
  }
  // Under since an unchanged file is not carried: record and grants both read the org's copy, as runAs did.
  const persona = { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe', 'Other'] };
  const files = [`${D}${RULE}.validationRule-meta.xml`, `${D}permissionsets/Other.permissionset-meta.xml`];
  const unchanged = async (session, o) => {
    const p = project(t, [rec('r', [RULE], { persona }), grants('g', { read: true }, { persona, covers: ['permissionsets/Other'] })]);
    touch(p.dir, files);
    put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', `<PermissionSet><hasActivationRequired>${session}</hasActivationRequired><objectPermissions><allowRead>${session}</allowRead><object>SfUiProbe__c</object></objectPermissions></PermissionSet>`);
    const r = await run(['verify', '--org', 'o', '--checks', p.file, '--since', 'main'], { git: gitOf(files), api: o.api, sf: async (args) => (args[2] === 'validate' ? OK_ENVELOPE : REPORT_OF(['c0_0'], { ...NO, c1_0: 'Standard Platform User + SfUi_Probe + Other cannot read SfUiProbe__c' })) });
    return ['r accepts', 'g read'].map((n) => r.out.find((l) => l.includes(` ${n} `)).split(` ${n} `)[0]);
  };
  assert.deepEqual(await unchanged(true, org({ objectReadable: false })), ['FAIL', 'FAIL'], 'regular in the org');
  assert.deepEqual(await unchanged(false, org({ sessionSets: ['SfUi_Probe'], grantIds: ['0PSnamed'] })), ['NEEDS BROWSER', 'NEEDS BROWSER'], 'session-based in the org, and it gives the grant there');
  // A set dropped from the second validate because another one failed is the org's copy too.
  const two = project(t, [grants('g', { read: true }), grants('bad', { read: true }, { persona: { ...persona, permissionSets: ['Broken'] } })]);
  for (const n of ['SfUi_Probe', 'Broken']) put(two, `permissionsets/${n}.permissionset-meta.xml`, '<PermissionSet/>');
  const failed = JSON.stringify({ status: 0, result: { status: 'Failed', details: { componentFailures: [{ componentType: 'PermissionSet', fullName: 'Broken', problem: 'bad' }] } } });
  const answers = [OK_ENVELOPE, failed, OK_ENVELOPE, REPORT_OF([], { c0_0: 'Standard Platform User + SfUi_Probe cannot read SfUiProbe__c', c1_0: 'x' })];
  const r = await run(['verify', '--org', 'o', '--checks', two.file], { sf: async () => answers.shift(), api: org({ sessionSets: ['SfUi_Probe'], grantIds: ['0PSnamed'] }).api });
  assert.ok(r.out.some((l) => l.startsWith('NEEDS BROWSER g read SfUiProbe__c runAs cannot activate the session-based SfUi_Probe')), r.out.join('\n'));
  // A lookup with no row is no "regular".
  const p = project(t, [rec('r', [RULE])]);
  const none = await run(['verify', '--org', 'o', '--checks', p.file], { api: org({ setFound: false }).api, sf: async (args) => (args[2] === 'validate' ? OK_ENVELOPE : REPORT_OF(['c0_0'], NO)) });
  assert.ok(none.out.some((l) => l.startsWith('ERROR r accepts expected a save, got: "no access"; whether a set is session-based could not be read: the org has no permission set or group SfUi_Probe')), none.out.join('\n'));
});

test('a runAs no on Task, whose access no permission row decides, stays a FAIL for a persona with a session-based set', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [grants('t1', { read: true }, { object: 'Task' })]);
  const o = org({ sessionSets: ['SfUi_Probe'], grantIds: [], objectRows: false });
  const r = await run(['verify', '--org', 'o', '--checks', file], { api: o.api, sf: async (args) => (args[2] === 'validate' ? OK_ENVELOPE : REPORT_OF([], { c0_0: 'Standard Platform User + SfUi_Probe cannot read Task' })) });
  assert.ok(r.out.some((l) => l.startsWith('FAIL t1 read Task Standard Platform User + SfUi_Probe cannot read Task')), r.out.join('\n'));
});
test('a runAs no stays an ERROR when the session-grant read fails for any reason but rows that cannot answer', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [grants('s1', { read: true })]);
  const go = (o) => run(['verify', '--org', 'o', '--checks', file], { api: o.api, sf: async (args) => (args[2] === 'validate' ? OK_ENVELOPE : REPORT_OF([], { c0_0: 'Standard Platform User + SfUi_Probe cannot read SfUiProbe__c' })) });
  const err = (r, why) => r.out.some((l) => l.startsWith('ERROR s1 read SfUiProbe__c') && l.includes(`whether a session-based set grants it could not be read: ${why}`));
  // A session group not recalculated, and a profile the org lacks: no answer, never a verified FAIL.
  const stale = await go(org({ sessionSets: ['SfUi_Probe'], groupSet: true, groupStatus: 'Outdated' }));
  assert.ok(err(stale, 'group SfUi_Probe has Status Outdated'), stale.out.join('\n'));
  const noProf = await go(org({ sessionSets: ['SfUi_Probe'], noProfile: true }));
  assert.ok(err(noProf, 'no profile Standard Platform User in the org'), noProf.out.join('\n'));
  // Control: a field only the branch holds has no rows to answer (NO_ROWS), so the FAIL stays.
  const g = project(t, [grants('s2', { read: true }, { field: 'Gone__c' })]);
  put(g, 'objects/SfUiProbe__c/fields/Gone__c.field-meta.xml', '<CustomField><fullName>Gone__c</fullName><type>Text</type></CustomField>');
  const gone = await run(['verify', '--org', 'o', '--checks', g.file], { api: org({ sessionSets: ['SfUi_Probe'], readable: false }).api, sf: async (args) => (args[2] === 'validate' ? OK_ENVELOPE : REPORT_OF([], { c0_0: 'Standard Platform User + SfUi_Probe cannot read SfUiProbe__c.Gone__c' })) });
  assert.ok(gone.out.some((l) => l.startsWith('FAIL s2 read SfUiProbe__c.Gone__c')), gone.out.join('\n'));
});
test('a runAs no on a field grant is NEEDS BROWSER when its object verb or its field-level security rests on a session-based set', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [grants('f1', { read: true }, { field: 'Size__c' })]);
  const go = (o) => run(['verify', '--org', 'o', '--checks', file], { api: o.api, sf: async (args) => (args[2] === 'validate' ? OK_ENVELOPE : REPORT_OF([], { c0_0: 'Standard Platform User + SfUi_Probe cannot read SfUiProbe__c.Size__c: it cannot read SfUiProbe__c' })) });
  const handed = (r) => r.out.some((l) => l.startsWith('NEEDS BROWSER f1 read SfUiProbe__c.Size__c runAs cannot activate the session-based SfUi_Probe'));
  // The profile gives the field-level security, and only the session-based set gives read on the object.
  const obj = await go(org({ sessionSets: ['SfUi_Probe'], grantIds: ['0PSnamed'], fieldGrantIds: ['0PSprofile'] }));
  assert.ok(handed(obj), obj.out.join('\n'));
  // Only the session-based set gives the field-level security.
  const fls = await go(org({ sessionSets: ['SfUi_Probe'], grantIds: ['0PSprofile'], fieldGrantIds: ['0PSnamed'] }));
  assert.ok(handed(fls), fls.out.join('\n'));
  // Control: the profile gives both, so no session-based set is why runAs said no: the FAIL stands.
  const none = await go(org({ sessionSets: ['SfUi_Probe'], grantIds: ['0PSprofile'], fieldGrantIds: ['0PSprofile'] }));
  assert.ok(none.out.some((l) => l.startsWith('FAIL f1 read SfUiProbe__c.Size__c')), none.out.join('\n'));
});


const gog = (p, o) => run(['verify', '--org', 'x', '--checks', p.file], { api: o.api, sf: async () => assert.fail('a grants check runs no sf') });
const NOTE = 'a grant read: it proves the grant, not that a save succeeds';

test('grants BAD_CHECK: expect needs one or more of read, create, edit, delete, each true or false; it covers permission sets, fields and custom permissions', () => {
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  assert.equal(bad(grants('a', { read: true, delete: false })), undefined, 'control: a good check');
  assert.match(bad(grants('a', {})), /^a: expect needs one or more of read, create, edit, delete/);
  assert.match(bad(grants('a', undefined)), /^a: expect needs one or more/);
  assert.match(bad(grants('a', [true])), /^a: expect needs one or more/);
  assert.match(bad(grants('a', { view: true })), /^a: expect.view: a grants check asks read, create, edit or delete/);
  assert.match(bad(grants('a', { toString: true })), /^a: expect.toString: a grants check asks/);
  assert.match(bad(grants('a', { edit: 'yes' })), /^a: expect.edit must be true or false/);
  assert.equal(bad(grants('a', { read: true }, { covers: [F_X, 'customPermissions/P'] })), undefined, 'a field and a custom permission are covers');
  assert.match(bad(grants('a', { read: true }, { covers: ['classes/C'] })), /^a: a grants check cannot cover classes\/C; it covers permissionsets, permissionsetgroups, mutingpermissionsets, profiles, fields, customPermissions/);
  assert.match(bad(grants('a', { read: true }, { object: undefined })), /^a: no object/);
});

test('--since selects a grants check through the field or custom permission it names, not an object or other permission check', { timeout: 30_000 }, async (t) => {
  const PERM = 'customPermissions/Probe_Perm';
  const checks = [grants('fg', { read: true }, { field: 'X__c', covers: [F_X] }), grants('og', { read: true }, { covers: [F_X] }),
    grants('pc', { held: true }, { object: undefined, permission: 'Probe_Perm', covers: [PERM] }), grants('po', { held: true }, { object: undefined, permission: 'Other_Perm', covers: [PERM] })];
  const out = await coverPlan(t, checks, [`${F_X}.field-meta.xml`, `${PERM}.customPermission-meta.xml`]);
  assert.ok(out.includes(`${F_X} fg`), 'the field check only: ' + out.join('\n'));
  assert.ok(out.includes(`${PERM} pc`), 'the permission check only: ' + out.join('\n'));
  assert.equal(out.at(-1), 'would run: fg, pc');
});

// 11b W3: a persona alias reads an org filtered by its own access, so a missing object was a wrong cause.
test('sf_preflight reads an object for its real user from UserEntityAccess: true passes, false fails naming who grants it, no row is no answer', { timeout: 30_000 }, async () => {
  const c = grants('o0', { read: true });
  const go = async (o) => verify.userObjectRead([c], { s: { production: false }, api: o.api, proj: { root: process.cwd(), dirs: [], namespace: null }, self: '005U' });
  const [pass] = await go(computedOrg(org(), { uea: { '005U': [1, 0, 0, 0] } }));
  assert.deepEqual([pass.status, pass.evidence, pass.detail], ['pass', 'verified', "the user's UserEntityAccess row"]);
  const no = computedOrg(org({ grantors: ['Typed_One'] }), { uea: { '005U': [0, 1, 1, 1] } });
  const [fail] = await go(no);
  assert.equal(fail.status, 'fail');
  assert.match(fail.error, /^Standard Platform User \+ SfUi_Probe cannot read SfUiProbe__c; granted by: Typed_One \(org\)$/, fail.error);
  assert.ok(no.asked.some((q) => /FROM UserEntityAccess WHERE UserId = '005U' AND EntityDefinitionId = '01I0'/.test(q)), 'the data API row for that user');
  // A false row while an assigned session-based set grants read: the row leaves the set out until a session activates it, so no answer.
  const [sess] = await go(computedOrg(org({ grantors: ['Typed_One'], sessionReads: ['Sess_Read'] }), { uea: { '005U': [0, 1, 1, 1] } }));
  assert.equal(sess.status, 'handoff', JSON.stringify(sess));
  assert.match(sess.error, /^UserEntityAccess says 005U cannot read SfUiProbe__c, but it holds the session-based Sess_Read, which grants read only in a session that activates it; sf_login_as runs no login flow/, sess.error);
  // Either column says session-based, a group has the group's name, and a regular set beside them is not named.
  const held = [{ Name: 'X0P1', NamespacePrefix: null, Type: 'Session', HasActivationRequired: false, PermissionSetGroup: { DeveloperName: 'Night_Shift', NamespacePrefix: 'ns' } }, { Name: 'Plain', NamespacePrefix: null, Type: 'Regular', HasActivationRequired: false, PermissionSetGroup: null }];
  const [named] = await go(computedOrg(org({ sessionReads: held }), { uea: { '005U': [0, 1, 1, 1] } }));
  assert.match(named.error, /but it holds the session-based ns__Night_Shift, which grants read only/, named.error);
  const [plain] = await go(computedOrg(org({ sessionReads: held.slice(1) }), { uea: { '005U': [0, 1, 1, 1] } }));
  assert.equal(plain.status, 'fail', 'control: no session-based one');
  // A false row is no access; no row is no answer, never a FAIL.
  const [none] = await go(computedOrg(org(), { uea: {} }));
  assert.deepEqual([none.status, none.error], ['error', 'UserEntityAccess has no row for 005U on SfUiProbe__c, so it gives no answer']);
  const [gone] = await go(computedOrg(org({ describe404: true }), { uea: { '005U': ALL } }));
  assert.deepEqual([gone.status, gone.error], ['error', 'no object SfUiProbe__c in the org']);
  // A failed read is an ERROR with its message, never a FAIL.
  const down = computedOrg(org(), { uea: { '005U': ALL } });
  const call = down.api.call;
  down.api.call = async (x, p, ...more) => { if (/FROM UserEntityAccess/.test(decodeURIComponent(p))) throw new (require('../src/errors').SfUiError)('API_ERROR', 'down'); return call(x, p, ...more); };
  const [err] = await go(down);
  assert.deepEqual([err.status, err.error], ['error', 'API_ERROR: down']);
});

// ---- grants on a field: only its BAD_CHECK here, as runAs answers it ----
const fgrants = (id, expect, extra = {}) => grants(id, expect, { field: 'Size__c', ...extra });

test('grants on a field BAD_CHECK: field is a plain API name, and expect asks read or edit only', () => {
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  assert.equal(bad(fgrants('a', { read: true, edit: false })), undefined, 'control: a good field check');
  assert.match(bad(fgrants('a', { create: true })), /^a: expect.create: a grants check on a field asks read or edit/);
  assert.match(bad(fgrants('a', { delete: false })), /^a: expect.delete: a grants check on a field asks read or edit/);
  assert.match(bad(fgrants('a', {})), /^a: expect needs read, edit or both/);
  assert.match(bad(fgrants('a', { read: true }, { field: "X' OR" })), /^a: field must be a plain API name/);
});

// ---- grants on a permission: a custom permission through SetupEntityAccess, a user permission through its column ----
const pgrants = (id, permission, held, extra = {}) => grants(id, { held }, { object: undefined, permission, ...extra });
const PNOTE = 'a grant read: it proves the grant, not that an action succeeds';
// cps: the custom permissions the org holds; cols: PermissionSet's Permissions<X> columns; std: the set ids holding the asked column.
const porg = ({ cps = ['SfUi_Gate_Perm'], cols = ['ViewSetup', 'ModifyAllData'], std = [], ...o } = {}) => {
  const r = org(o);
  const call = r.api.call;
  r.api.call = async (s, p) => {
    const q = decodeURIComponent(p.split('q=')[1] || '');
    if (p === '/sobjects/PermissionSet/describe') return (r.asked.push(p), { fields: ['Id', 'Name', ...cols.map((c) => `Permissions${c}`)].map((name) => ({ name })) });
    if (/^SELECT Id FROM CustomPermission/.test(q)) return (r.asked.push(q), { records: cps.some((n) => q.includes(`DeveloperName = '${n}'`)) ? [{ Id: '01qCP' }] : [] });
    if (/FROM PermissionSet WHERE Id IN .*Permissions\w+ = true/.test(q)) return (r.asked.push(q), { records: q.match(/Id IN \(([^)]*)\)/)[1].split(',').some((x) => std.includes(x.replace(/'/g, ''))) ? [{ Id: '0PS' }] : [] });
    return call(s, p);
  };
  return r;
};
const USER_SET = (name, enabled = true) => `<PermissionSet><userPermissions><enabled>${enabled}</enabled><name>${name}</name></userPermissions></PermissionSet>`;
const SESSION_FLAG = 'session-based source: valid only in the session that activates it';

test('grants on a permission BAD_CHECK: no object, a plain permission name, expect.held alone', () => {
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  assert.equal(bad(pgrants('a', 'SfUi_Gate_Perm', true)), undefined, 'control: a good check names no object');
  assert.match(bad(pgrants('a', "X' OR", true)), /^a: permission must be a plain API name/);
  assert.match(bad(pgrants('a', 'ViewSetup', true, { object: 'Account' })), /^a: a grants check on a permission names no object or field/);
  assert.match(bad(pgrants('a', 'ViewSetup', true, { field: 'Name' })), /^a: a grants check on a permission names no object or field/);
  assert.match(bad(pgrants('a', 'ViewSetup', 'yes')), /^a: expect.held must be true or false, and alone/);
  assert.match(bad(grants('a', { held: true, read: true }, { object: undefined, permission: 'ViewSetup' })), /^a: expect.held must be true or false, and alone/);
  assert.match(bad(grants('a', { read: true }, { object: undefined, permission: 'ViewSetup' })), /^a: expect.held must be true or false, and alone/);
});

test('grants on a custom permission: the branch set file decides, else SetupEntityAccess in the org', { timeout: 30_000 }, async (t) => {
  const p = project(t, [pgrants('g', 'SfUi_Gate_Perm', true)]);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_Gate_Perm'));
  const o = porg();
  const r = await gog(p, o);
  assert.equal(r.out[0], `PASS g held SfUi_Gate_Perm (branch permission set SfUi_Probe; ${PNOTE}) [predicted]`, r.out.join('\n'));
  assert.ok(!o.asked.some((q) => /FROM SetupEntityAccess/.test(q)), 'the org is not asked');
  // The branch set without it: the profile alone is asked, and does not grant.
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_Gate_Perm', false));
  const o2 = porg({ grantedBy: ['0PSnamed'] });
  const red = await gog(p, o2);
  assert.equal(red.out[0], `FAIL g held SfUi_Gate_Perm Standard Platform User + SfUi_Probe does not hold SfUi_Gate_Perm; no set in the branch or the org grants it (org; ${PNOTE}) [predicted] (requirement: req g)`, red.out.join('\n'));
  assert.ok(o2.asked.some((q) => q === "SELECT Id FROM SetupEntityAccess WHERE SetupEntityId = '01qCP' AND ParentId IN ('0PSprofile') LIMIT 1"), o2.asked.join('\n'));
  // No branch file: the org's sets answer.
  const q = project(t, [pgrants('g', 'SfUi_Gate_Perm', true)]);
  assert.equal((await gog(q, porg({ grantedBy: ['0PSnamed'] }))).out[0], `PASS g held SfUi_Gate_Perm (org; ${PNOTE}) [verified]`);
  assert.match((await gog(q, porg({ grantedBy: [] }))).out[0], /^FAIL g held SfUi_Gate_Perm .* does not hold SfUi_Gate_Perm/);
  const held = await gog(project(t, [pgrants('g', 'SfUi_Gate_Perm', false)]), porg({ grantedBy: ['0PSprofile'] }));
  assert.match(held.out[0], /^FAIL g held SfUi_Gate_Perm Standard Platform User \+ SfUi_Probe holds SfUi_Gate_Perm, the requirement says not/, held.out.join('\n'));
});

test('grants on a custom permission the branch adds: its file makes it custom, and an org without it holds it nowhere', { timeout: 30_000 }, async (t) => {
  const p = project(t, [pgrants('g', 'New_Perm', false)]);
  put(p, 'customPermissions/New_Perm.customPermission-meta.xml', '<CustomPermission><label>n</label></CustomPermission>');
  const r = await gog(p, porg({ cps: [], cols: [] }));
  assert.equal(r.out[0], `PASS g held New_Perm (org; ${PNOTE}) [predicted]`, r.out.join('\n'));
});

test('grants on a user permission: the branch set file decides, else the set column in the org', { timeout: 30_000 }, async (t) => {
  const p = project(t, [pgrants('g', 'ViewSetup', true)]);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', USER_SET('ViewSetup'));
  assert.equal((await gog(p, porg())).out[0], `PASS g held ViewSetup (branch permission set SfUi_Probe; ${PNOTE}) [predicted]`);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', USER_SET('ViewSetup', false));
  assert.match((await gog(p, porg({ std: ['0PSnamed'] }))).out[0], /^FAIL g held ViewSetup .* does not hold ViewSetup; no set in the branch or the org grants it \(org; /, 'the branch set drops it, whatever the org copy holds');
  const q = project(t, [pgrants('g', 'ViewSetup', true)]);
  const o = porg({ std: ['0PSprofile'] });
  assert.equal((await gog(q, o)).out[0], `PASS g held ViewSetup (org; ${PNOTE}) [verified]`);
  assert.ok(o.asked.includes("SELECT Id FROM PermissionSet WHERE Id IN ('0PSprofile','0PSnamed') AND PermissionsViewSetup = true LIMIT 1"), o.asked.join('\n'));
  assert.match((await gog(q, porg({ std: [] }))).out[0], /^FAIL g held ViewSetup .* does not hold ViewSetup/);
});

// ---- a grants FAIL names the sets that would grant what the persona lacks ----
const BY_ASK = /IsOwnedByProfile = false AND (Parent\.)?PermissionSetGroupId = null/;
test('grants on a permission FAIL names the sets that hold it: a branch set for a custom one, org sets by SetupEntityAccess or the set column', { timeout: 30_000 }, async (t) => {
  const p = project(t, [pgrants('g', 'SfUi_Gate_Perm', true)]);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_Gate_Perm', false));
  put(p, 'permissionsets/SfUi_Gate_Full.permissionset-meta.xml', SET_CP('SfUi_Gate_Perm'));
  assert.match((await gog(p, porg())).out[0], /does not hold SfUi_Gate_Perm; granted by: SfUi_Gate_Full \(branch\) \(org; /);
  const c = porg({ grantors: ['Org_Gate'] });
  assert.match((await gog(project(t, [pgrants('g', 'SfUi_Gate_Perm', true)]), c)).out[0], /does not hold SfUi_Gate_Perm; granted by: Org_Gate \(org\) /);
  assert.ok(c.asked.includes("SELECT Parent.Name, Parent.NamespacePrefix FROM SetupEntityAccess WHERE SetupEntityId IN (SELECT Id FROM CustomPermission WHERE DeveloperName = 'SfUi_Gate_Perm' AND NamespacePrefix = null) AND Parent.IsOwnedByProfile = false AND Parent.PermissionSetGroupId = null ORDER BY Parent.IsCustom DESC, Parent.Name LIMIT 5"), c.asked.join('\n'));
  const u = porg({ grantors: ['Org_Setup'] });
  assert.match((await gog(project(t, [pgrants('g', 'ViewSetup', true)]), u)).out[0], /does not hold ViewSetup; granted by: Org_Setup \(org\) /);
  assert.ok(u.asked.includes("SELECT Name, NamespacePrefix FROM PermissionSet WHERE PermissionsViewSetup = true AND IsOwnedByProfile = false AND PermissionSetGroupId = null ORDER BY IsCustom DESC, Name LIMIT 5"), u.asked.join('\n'));
});

test('grants on a permission neither the org nor the branch knows is an ERROR, even when it asks held false', { timeout: 30_000 }, async (t) => {
  const p = project(t, [pgrants('g', 'ViewSetpu', false)]);
  const r = await gog(p, porg());
  assert.equal(r.code, 1);
  assert.match(r.out[0], /^ERROR g ViewSetpu no custom permission or user permission ViewSetpu in the org or on the branch/, r.out.join('\n'));
  assert.equal((await gog(project(t, [pgrants('g', 'ViewSetup', false)]), porg())).code, 0, 'control: a real column, not held');
});

test('grants on a permission: a describe that fails is not kept, so the next check in the run asks again', { timeout: 30_000 }, async (t) => {
  const p = project(t, [pgrants('a', 'ViewSetup', false), pgrants('b', 'ViewSetup', false)]);
  const o = porg();
  const call = o.api.call;
  let fails = 1;
  o.api.call = async (s, p2, ...r) => (p2 === '/sobjects/PermissionSet/describe' && fails-- > 0 ? Promise.reject(new Error('describe down')) : call(s, p2, ...r));
  const r = await gog(p, o);
  assert.match(r.out[0], /^ERROR a ViewSetup describe down/, r.out.join('\n'));
  assert.equal(r.out[1], `PASS b held ViewSetup (org; ${PNOTE}) [verified]`, r.out.join('\n'));
});

test('grants on a permission: a persona\'s profile is read once per run, whatever case a check names it in; a failed read is asked again', { timeout: 30_000 }, async (t) => {
  const p = project(t, [pgrants('a', 'ViewSetup', true), pgrants('b', 'ViewSetup', true, { persona: { profile: 'standard platform user', permissionSets: ['SfUi_Probe'] } })]);
  const o = porg({ std: ['0PSprofile'] });
  const r = await gog(p, o);
  assert.equal(r.out.filter((l) => l.startsWith('PASS ')).length, 2, r.out.join('\n'));
  assert.equal(o.asked.filter((q) => /WHERE Profile\.Name = /.test(q)).length, 1, o.asked.join('\n'));
  const f = porg({ std: ['0PSprofile'] });
  const call = f.api.call;
  let n = 0;
  f.api.call = async (s, q, ...x) => (/WHERE Profile\.Name = /.test(decodeURIComponent(q)) && n++ === 0 ? Promise.reject(new Error('profile down')) : call(s, q, ...x));
  const e = await gog(p, f);
  assert.match(e.out[0], /^ERROR a ViewSetup profile down/, e.out.join('\n'));
  assert.match(e.out.find((l) => / b /.test(l)), /^PASS b held /, e.out.join('\n'));
  assert.equal(n, 2, 'the failed read is not kept: the next check asks again');
});

test('a grant inside an XML comment of a branch permission set is not held, and a comment beside a live grant changes nothing', { timeout: 30_000 }, async (t) => {
  const p = project(t, [pgrants('g', 'ViewSetup', true)]);
  put(p, SET_FILE, USER_SET('ViewSetup').replace(/<userPermissions>.*<\/userPermissions>/s, '<!-- removed: $& -->'));
  assert.match((await gog(p, porg())).out[0], /^FAIL g held ViewSetup .* does not hold ViewSetup/);
  put(p, SET_FILE, USER_SET('ViewSetup').replace('<userPermissions>', '<!-- kept -->$&'));
  assert.match((await gog(p, porg())).out[0], /^PASS g held ViewSetup \(branch permission set SfUi_Probe/, 'control: a comment beside the live grant');
});

test('a grants check whose branch permission set file resolves into the bench key at read time is refused, not an ERROR line, no org', { timeout: 30_000 }, async (t) => {
  const key = benchKey(t);
  const p = project(t, [pgrants('g', 'ViewSetup', true)]);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', USER_SET('ViewSetup'));
  assert.equal((await gog(p, porg())).code, 0, 'control: the check runs with no link into the key');
  const set = path.join(p.dir, D, 'permissionsets/SfUi_Probe.permissionset-meta.xml');
  intoKey(key, set);
  refused(await gog(p, porg()), set);
});

test('grants on a permission: a yes only an org session-based set gives is NEEDS BROWSER naming the set; another source, or a no, is unchanged', { timeout: 30_000 }, async (t) => {
  const p = project(t, [pgrants('g', 'ViewSetup', true)]);
  const o = porg({ sessionSets: ['SfUi_Probe'], std: ['0PSnamed'] });
  const r = await gog(p, o);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.match(r.out[0], new RegExp(`^NEEDS BROWSER g held ViewSetup ${SESSION_FLAG}: Standard Platform User [+] SfUi_Probe holds ViewSetup only in a session that activates SfUi_Probe; sf_login_as runs no login flow, so its session may not activate SfUi_Probe: a no read there is not a FAIL \\(org; .*\\) \\[verified\\]`), r.out.join('\n'));
  assert.ok(o.asked.includes("SELECT Id FROM PermissionSet WHERE Id IN ('0PSprofile') AND PermissionsViewSetup = true LIMIT 1"), 'the other sources are asked without the session set: ' + o.asked.join('\n'));
  assert.match((await gog(p, porg({ std: ['0PSnamed'] }))).out[0], /^PASS g held ViewSetup \(org; /, 'control: the same set needing no activation');
  assert.match((await gog(p, porg({ sessionSets: ['SfUi_Probe'], std: ['0PSprofile', '0PSnamed'] }))).out[0], /^PASS g held /, 'the profile holds it too: no session needed');
  assert.match((await gog(p, porg({ sessionSets: ['SfUi_Probe'] }))).out[0], /^FAIL g held ViewSetup .* does not hold ViewSetup/, 'a no is unchanged');
  // An unexpected yes from a session set stays a FAIL: "must not hold" never goes to the page.
  const not = await gog(project(t, [pgrants('g', 'ViewSetup', false)]), porg({ sessionSets: ['SfUi_Probe'], std: ['0PSnamed'] }));
  assert.match(not.out[0], /^FAIL g held ViewSetup .* holds ViewSetup, the requirement says not/, not.out.join('\n'));
});

test('a set the org calls session-based in either column is one, and a plain set goes before a group of its name', { timeout: 30_000 }, async (t) => {
  const go = async (rows) => {
    const o = porg({ std: ['0PSnamed'] });
    const { call } = o.api;
    // The org's rows for the name, in the order the query asks for.
    const sorted = (by) => rows.toSorted((a, b) => by.reduce((d, f) => {
      const [x, y] = [a, b].map((r) => f.split('.').reduce((v, k) => v?.[k], r) ?? ''); // '' first, as NULLS FIRST
      return d || (x < y ? -1 : x > y ? 1 : 0);
    }, 0));
    o.api.call = async (x, q) => (/FROM PermissionSet WHERE Name = 'SfUi_Probe'/.test(decodeURIComponent(q)) ? { records: sorted(decodeURIComponent(q).match(/ORDER BY (.*) LIMIT 1/)[1].split(', ').map((f) => f.replace(' NULLS FIRST', ''))).slice(0, 1) } : call(x, q));
    const p = project(t, [pgrants('g', 'ViewSetup', true)]);
    fs.writeFileSync(path.join(p.dir, 'sfdx-project.json'), JSON.stringify({ namespace: 'ns', packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
    return (await gog(p, o)).out[0];
  };
  const set = (more) => ({ Id: '0PSnamed', Type: 'Regular', HasActivationRequired: false, PermissionSetGroup: null, ...more });
  assert.match(await go([set()]), /^PASS g /, 'control: a plain set');
  for (const more of [{ Type: 'Session' }, { HasActivationRequired: true }]) assert.match(await go([set(more)]), new RegExp(`^NEEDS BROWSER g held ViewSetup ${SESSION_FLAG}`), JSON.stringify(more));
  const twin = set({ Id: '0PSgroup', Type: 'Group', PermissionSetGroupId: '0PG1', PermissionSetGroup: { DeveloperName: 'SfUi_Probe', Status: 'Outdated' } });
  assert.match(await go([twin, set()]), /^PASS g /, 'runAs assigns the plain set, so its grant answers');
  // Two groups of the name, the project's own managed one with the lower id: the unprefixed one, as runAs takes it.
  const group = (Id, NamespacePrefix, Status) => set({ Id, NamespacePrefix, Type: 'Group', PermissionSetGroupId: `0PG${Id}`, PermissionSetGroup: { DeveloperName: 'SfUi_Probe', Status } });
  for (const more of [{ Type: 'Session' }, { HasActivationRequired: true }]) assert.match(await go([{ ...group('0PSnamed', null, 'Updated'), ...more }]), new RegExp(`^NEEDS BROWSER g held ViewSetup ${SESSION_FLAG}`), `a group, ${JSON.stringify(more)}`);
  assert.match(await go([group('0PSa', 'ns', 'Outdated'), group('0PSnamed', null, 'Updated')]), /^PASS g /, 'never the lowest id');
  assert.match(await go([group('0PSa', null, 'Updated'), set({ NamespacePrefix: 'ns' })]), /^PASS g /, 'a plain set goes first, prefixed or not');
});

test('a session group only the org holds is read as a group: no answer until it is recalculated, a branch member decides, and a yes stays session-tagged', { timeout: 30_000 }, async (t) => {
  // Its own set is Type Session, so its PermissionSetGroup says it is a group.
  const go = (held, more) => gog(project(t, [pgrants('g', 'ViewSetup', held)]), porg({ sessionSets: ['SfUi_Probe'], groupSet: true, std: ['0PSnamed'], ...more }));
  for (const held of [true, false]) {
    const stale = await go(held, { groupStatus: 'Outdated' });
    assert.match(stale.out[0], /^ERROR g .*group SfUi_Probe has Status Outdated, not Updated/, stale.out.join('\n'));
  }
  const yes = await go(true);
  assert.match(yes.out[0], new RegExp(`^NEEDS BROWSER g held ViewSetup ${SESSION_FLAG}: .* only in a session that activates SfUi_Probe;`), yes.out.join('\n'));
  assert.match((await go(false)).out[0], /^FAIL g held ViewSetup .* holds ViewSetup, the requirement says not/);
  // A member on the branch decides over the group's org set, and its grant holds only in the session.
  const member = (enabled, std) => {
    const p = project(t, [pgrants('g', 'ViewSetup', true, { persona: { profile: 'Standard Platform User', permissionSets: ['Grp'] } })]);
    put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', `<PermissionSet><userPermissions><enabled>${enabled}</enabled><name>ViewSetup</name></userPermissions></PermissionSet>`);
    return gog(p, porg({ sessionSets: ['Grp'], groupSet: true, members: [['Grp', 'SfUi_Probe']], std }));
  };
  const filed = await member(true, []);
  assert.match(filed.out[0], new RegExp(`^NEEDS BROWSER g held ViewSetup ${SESSION_FLAG}: .* only in a session that activates Grp;.*branch permission set SfUi_Probe in group Grp`), filed.out.join('\n'));
  const dropped = await member(false, ['0PSnamed']);
  assert.match(dropped.out[0], /^FAIL g held ViewSetup .* does not hold ViewSetup/, dropped.out.join('\n'));
});

test('grants on a permission asks who grants only for a FAIL where the persona lacks it, and a failed lookup leaves the FAIL a FAIL', { timeout: 30_000 }, async (t) => {
  const pass = porg({ std: ['0PSprofile'], grantors: ['Org_A'] });
  assert.equal((await gog(project(t, [pgrants('g', 'ViewSetup', true)]), pass)).code, 0);
  const over = porg({ std: ['0PSprofile'], grantors: ['Org_A'] });
  assert.match((await gog(project(t, [pgrants('g', 'ViewSetup', false)]), over)).out[0], /holds ViewSetup, the requirement says not \(org; /);
  const lack = porg({ grantors: ['Org_A'] });
  assert.match((await gog(project(t, [pgrants('g', 'ViewSetup', true)]), lack)).out[0], /does not hold ViewSetup; granted by: Org_A \(org\)/, 'control: a lacking FAIL asks');
  assert.deepEqual([pass, over, lack].map((o) => o.asked.filter((q) => BY_ASK.test(q)).length), [0, 0, 1]);
  assert.match((await gog(project(t, [pgrants('g', 'ViewSetup', true)]), porg({ grantors: 'fail' }))).out[0], /^FAIL g held ViewSetup .* does not hold ViewSetup; granted by: the org lookup failed: lookup down \(org; /);
});

test('grants on a permission: a stop gives no ERROR line, and the run lists the cut check and every later one STOPPED', { timeout: 30_000 }, async (t) => {
  const p = project(t, [pgrants('a', 'ViewSetup', true), pgrants('b', 'ViewSetup', true)]);
  // thrown: the read the stop cuts short throws; else the stop lands while a read still answers, before the next check.
  const stopAt = async (thrown) => {
    const o = porg({ std: ['0PSprofile'] });
    const call = o.api.call;
    const stop = new AbortController();
    o.api.call = async (x, q, ...more) => {
      if (!stop.signal.aborted && /PermissionsViewSetup = true/.test(decodeURIComponent(q))) { stop.abort(); if (thrown) throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }); }
      return call(x, q, ...more);
    };
    return run(['verify', '--org', 'x', '--checks', p.file], { api: o.api, sf: async () => assert.fail('no sf'), signal: stop.signal });
  };
  for (const thrown of [true, false]) {
    const r = await stopAt(thrown);
    assert.ok(!r.out.some((l) => /^ERROR /.test(l)), `${thrown}: ${r.out.join('\n')}`);
    assert.ok(r.out.includes('STOPPED b (stopped by a signal)'), `${thrown}: ${r.out.join('\n')}`);
    if (thrown) assert.ok(r.out.includes('STOPPED a (stopped by a signal)'), r.out.join('\n'));
  }
});

test('an org alias whose user lacks View All Data is not run, with NOT_ADMIN_ALIAS naming the user', { timeout: 30_000 }, async (t) => {
  const p = project(t, [pgrants('g', 'ViewSetup', true)]);
  const as = (viewAllData) => run(['verify', '--org', 'persona', '--checks', p.file], { api: porg({ std: ['0PSprofile'] }).api, connect: async () => ({ production: false, orgApiVersion: '68.0', username: 'p@o', viewAllData }), sf: async () => assert.fail('a grants check runs no sf') });
  const r = await as(false);
  assert.equal(r.code, 2, r.out.join('\n'));
  assert.deepEqual(r.out, ['NOT_ADMIN_ALIAS persona connects as p@o, who lacks View All Data: these reads need an admin, as a user\'s own access hides objects and apps from them; give an admin\'s alias']);
  // Control: an admin alias on the same org runs the check as before.
  assert.match((await as(true)).out[0], /^PASS g held ViewSetup /);
  assert.match((await as(null)).out[0], /^PASS g held ViewSetup /, 'a failed View All Data read stops nothing');
});

test('grants on a permission, live: Standard User holds View Setup, not Modify All Data, and SfUi_See_More only through SfUi_Probe', live, async (t) => {
  const dir = fixtureCopy(t, 'verify-grants-perm-');
  const alone = { profile: 'Standard User', permissionSets: [] };
  const c = (id, permission, held, persona = alone) => ({ id, kind: 'grants', requirement: `req ${id}`, covers: ['permissionsets/SfUi_Probe'], persona, permission, expect: { held } });
  const checks = [c('setup', 'ViewSetup', true), c('mad', 'ModifyAllData', false), c('more-alone', 'SfUi_See_More', false), c('more-probe', 'SfUi_See_More', true, { profile: 'Standard User', permissionSets: ['SfUi_Probe'] })];
  fs.writeFileSync(path.join(dir, 'verify-checks.json'), JSON.stringify({ checks }));
  const r = await run(['verify', '--org', ORG, '--checks', path.join(dir, 'verify-checks.json')], { sf: undefined, connect: undefined });
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.deepEqual(r.out.slice(0, 4), [`PASS setup held ViewSetup (org; ${PNOTE}) [verified]`, `PASS mad held ModifyAllData (org; ${PNOTE}) [verified]`, `PASS more-alone held SfUi_See_More (org; ${PNOTE}) [verified]`, `PASS more-probe held SfUi_See_More (branch permission set SfUi_Probe; ${PNOTE}) [predicted]`], r.out.join('\n'));
});

// sf_preflight's UserEntityAccess read: uea a user id's row ([read, create, edit, delete]), none when absent; entity the
// object's EntityDefinition DurableId. The describe gives the object every verb.
const computedOrg = (o, { uea = {}, entity = '01I0' } = {}) => {
  const call = o.api.call;
  const row = (cols, v) => Object.fromEntries(cols.map((c, i) => [c, Boolean(v[i])]));
  o.api.call = async (s, p, ...x) => {
    const q = decodeURIComponent(p.split('q=')[1] || '');
    const ok = (records) => (o.asked.push(q), { records });
    if (/FROM UserEntityAccess/.test(q)) { const v = uea[q.match(/UserId = '(\w+)'/)[1]]; return ok(v ? [row(['IsReadable', 'IsCreatable', 'IsEditable', 'IsDeletable'], v)] : []); }
    if (/^SELECT DurableId FROM EntityDefinition/.test(q)) return ok(entity ? [{ DurableId: entity }] : []);
    const r = await call(s, p, ...x);
    return p.startsWith('/sobjects/') ? { ...r, queryable: true, createable: true, updateable: true, deletable: true } : r;
  };
  return o;
};
const ALL = [1, 1, 1, 1];

test('a grants object or field check that reaches the read runner is an ERROR naming the bug, never a read', async () => {
  const [row] = await verify.RUNNERS.grants([grants('g', { read: true })], {});
  assert.deepEqual([row?.status, row?.error], ['error', 'bug: grants check g has no permission, and object and field checks run under runAs, not here']);
  assert.equal(verify.validates(grants('g', { read: true })), true, 'runnerFor sends it to the record validate');
});

test('grants controls BAD_CHECK: controls is no longer read, so a check that still sets it is refused', () => {
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  const WHY = 'a: controls is no longer read: runAs answers field access';
  assert.equal(bad(fgrants('a', { read: true })), undefined, 'control: a field check with no controls');
  for (const controls of [{ deny: 'Hidden__c', allow: 'Open__c' }, {}, 'Hidden__c']) assert.equal(bad(fgrants('a', { read: true }, { controls })), WHY, JSON.stringify(controls));
  assert.equal(bad(grants('a', { read: true }, { controls: { deny: 'Hidden__c' } })), WHY, 'an object check');
});

test('classAccess puts every SOQL value through sq', { timeout: 30_000 }, async (t) => {
  const p = project(t, [klass('c', { class: 'ns__Cls', persona: { profile: "O'Brien\\", permissionSets: ["Se'x"] } })]);
  const o = org({ apexClass: CLS });
  await goc(p, o);
  const q = o.asked.join('\n');
  assert.match(q, /Profile.Name = 'O\\'Brien\\\\'/);
  assert.match(q, /Name = 'Se\\'x'/);
  assert.match(q, /FROM ApexClass WHERE Name = 'Cls' AND NamespacePrefix = 'ns'/);
});

test('selecting on a changed class or set runs the classAccess check that covers it', { timeout: 30_000 }, async (t) => {
  const { file, dir } = project(t, [klass('c')]);
  touch(dir, [`${D}classes/SfUiProbeController.cls-meta.xml`]);
  put({ dir }, 'classes/SfUiProbeController.cls', 'public class SfUiProbeController { @AuraEnabled public static void ping() {} }');
  const r = await run(['verify', '--org', 'x', '--checks', file, '--since', 'main'], { git: gitOf([`${D}classes/SfUiProbeController.cls-meta.xml`]), api: org({ apexClass: CLS, grantedBy: ['0PSnamed'] }).api });
  assert.equal(r.out.at(-1), 'changed 1, covered 1, uncovered 0, ran 1, passed 1, failed 0', r.out.join('\n'));
});

test('the generated class deploys at the org\'s latest API version, whatever the project\'s', { timeout: 30_000 }, async (t) => {
  for (const [written, orgApiVersion] of [['50.0', '68.0'], ['66.0', '68.0'], ['69.0', '68.0'], [undefined, '68.0'], ['66.0', '69.0']]) {
    const { dir, file } = project(t, [THREE]);
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app' }], sourceApiVersion: written }));
    let seen;
    await run(['verify', '--org', 'o', '--checks', file], { connect: async () => ({ production: false, orgApiVersion }), sf: async (args, { cwd }) => { seen ??= [fs.readFileSync(path.join(cwd, 'sfdx-project.json'), 'utf8'), fs.readFileSync(path.join(cwd, D, 'classes/SfTesterVerifyTest.cls-meta.xml'), 'utf8')]; return NOJOB(); } });
    assert.ok(seen[0].includes(`"sourceApiVersion":"${orgApiVersion}"`) && seen[1].includes(`<apiVersion>${orgApiVersion}</apiVersion>`), `${written} on ${orgApiVersion}: ${seen.join('\n')}`);
  }
});

test('the deployed persona() carries the project namespace', { timeout: 30_000 }, async (t) => {
  const { dir, file } = project(t, [THREE]);
  fs.writeFileSync(path.join(dir, 'sfdx-project.json'), JSON.stringify({ namespace: 'pk', packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
  let seen;
  await run(['verify', '--org', 'o', '--checks', file], { sf: async (args, { cwd }) => { seen ??= fs.readFileSync(path.join(cwd, D, 'classes/SfTesterVerifyTest.cls'), 'utf8'); return NOJOB(); } });
  assert.ok(seen.includes("String projNs = 'pk';"), seen);
});

test('a deleted covered item fails its checks whatever --only filters out', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [rec('count-rule', [RULE]), rec('other', ['objects/SfUiProbe__c/validationRules/SfUi_Due_Not_Before_2000'])]);
  const r = await run(['verify', '--org', 'o', '--checks', file, '--since', 'main', '--only', '^other$'], { git: gitOf([`${D}${RULE}.validationRule-meta.xml`]), sf: async () => assert.fail('nothing runs') });
  assert.ok(r.out.some((l) => l.startsWith(`FAIL count-rule ${RULE} deleted on the branch`)), r.out.join('\n'));
  assert.ok(!r.out.some((l) => l.startsWith('NOT RUN')));
  assert.equal(r.out.at(-1), 'changed 1, covered 1, uncovered 0, ran 1, passed 0, failed 1');
  assert.equal(r.code, 1);
});

test('an --only that matches no check id in the file is a typo, exit 2; one that matches checks no change reaches is not', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [rec('count-rule', [RULE])]);
  const typo = await run(['verify', '--org', 'o', '--checks', file, '--only', 'cuont']);
  assert.equal(typo.code, 2);
  assert.match(typo.out[0], /^--only cuont matches no check/);
  const plan = await run(['verify', '--plan', '--checks', file, '--only', 'cuont']);
  assert.equal(plan.code, 2);
});

test('after a stop signal the next kind of check and the next page check do not start', { timeout: 30_000 }, async (t) => {
  const ac = new AbortController();
  const two = [page('p1', [F_X]), page('p2', [F_Y])];
  const { file } = project(t, [THREE, ...two]);
  const sf = async () => { ac.abort(); return NOJOB(); };
  const o = org();
  const r = await run(['verify', '--org', 'o', '--checks', file], { sf, signal: ac.signal, api: o.api });
  assert.equal(o.asked.length, 0, 'no page check after the validate was stopped');
  assert.ok(r.out.some((l) => l.startsWith('ERROR count-rule')));
  const ac2 = new AbortController();
  const { file: f2 } = project(t, two);
  const o2 = org({ md: ORG_MD('Required') });
  const call = o2.api.call;
  o2.api.call = async (...a) => { ac2.abort(); return call(...a); };
  const r2 = await run(['verify', '--org', 'o', '--checks', f2], { signal: ac2.signal, api: o2.api });
  assert.equal(r2.out.filter((l) => /^(PASS|FAIL|ERROR) p\d/.test(l)).length, 1, r2.out.join('\n'));
});

test('a signal already aborted starts no validate', { timeout: 30_000 }, async (t) => {
  const ac = new AbortController();
  ac.abort();
  const { file } = project(t, [THREE]);
  let called = false;
  await run(['verify', '--org', 'o', '--checks', file], { signal: ac.signal, sf: async () => { called = true; return NOJOB(); } });
  assert.equal(called, false);
});

test('--junit writes each NOT RUN item as a skipped case named notrun/<key>', { timeout: 30_000 }, async (t) => {
  const due = 'objects/SfUiProbe__c/validationRules/SfUi_Due_Not_Before_2000';
  const { dir, file } = project(t, [rec('count-rule', [RULE], { cases: THREE.cases.slice(0, 2) }), rec('due-rule', [due], { cases: THREE.cases.slice(0, 2) })]);
  const files = [`${D}${RULE}.validationRule-meta.xml`, `${D}${due}.validationRule-meta.xml`];
  touch(dir, files);
  const out = path.join(dir, 'v.xml');
  await run(['verify', '--org', 'o', '--checks', file, '--since', 'main', '--only', '^count-rule$', '--junit', out], { git: gitOf(files), sf: async (args) => (args[2] === 'validate' ? OK_ENVELOPE : REPORT) });
  const xml = fs.readFileSync(out, 'utf8');
  assert.ok(xml.includes(`name="notrun/${due}"`) && xml.includes('<skipped message="--only"/>'), xml);
  assert.match(xml, /skipped="1"/);
});

test('a parse error with verify after the options prints the verify usage', { timeout: 30_000 }, async () => {
  const v = await run(['--org', 'x', 'verify', '--bogus']);
  assert.equal(v.code, 2);
  assert.match(v.out.at(-1), /\nusage: sf-tester verify /);
});

test('a branch field file is found in any case', { timeout: 30_000 }, async (t) => {
  const p = pageProject(t, LAYOUT_XML('Edit'));
  const f = path.join(p.dir, D, 'objects/SfUiTyped__c/fields/size__C.field-meta.xml');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '<CustomField><required>true</required></CustomField>');
  const r = await go(p, org({ describe: { name: 'Size__c', permissionable: true, nillable: true, createable: true, defaultedOnCreate: true } }));
  assert.match(r.out[0], /^PASS size Size__c \(.*field required true from branch file; not checked: /, r.out.join('\n'));
});

test('a standard field with a file on the branch keeps its exemption and its required state from the org', { timeout: 30_000 }, async (t) => {
  const LAYOUT_NAME = '<Layout><layoutSections><layoutColumns><layoutItems><behavior>Edit</behavior><field>Name</field></layoutItems></layoutColumns></layoutSections></Layout>';
  const p = pageProject(t, LAYOUT_NAME);
  const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  c.checks[0].field = 'Name';
  fs.writeFileSync(p.file, JSON.stringify(c));
  const f = path.join(p.dir, D, 'objects/SfUiTyped__c/fields/Name.field-meta.xml');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '<CustomField><fullName>Name</fullName><label>Name</label></CustomField>');
  const o = org({ readable: false, describe: { name: 'Name', permissionable: false, nillable: false, createable: true, defaultedOnCreate: false } });
  const r = await go(p, o);
  assert.match(r.out[0], /^PASS size Name \(.*field required true from org; not checked: /, r.out.join('\n'));
  assert.ok(!o.asked.some((q) => /FROM FieldPermissions/.test(q)));
});

test('in a namespaced org the FieldPermissions and RecordType queries use the describe\'s prefixed names', { timeout: 30_000 }, async (t) => {
  const p = pageProject(t);
  const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  c.checks[0].persona = { profile: 'Standard Platform User', permissionSets: [] };
  fs.writeFileSync(p.file, JSON.stringify(c));
  const o = org({ md: ORG_MD('Required'), objectName: 'ns__SfUiTyped__c', describe: { name: 'ns__Size__c', nillable: true, createable: true, defaultedOnCreate: false } });
  await go(p, o);
  assert.ok(o.asked.some((q) => q.includes("FROM FieldPermissions WHERE SobjectType = 'ns__SfUiTyped__c' AND Field = 'ns__SfUiTyped__c.ns__Size__c'")), o.asked.join('\n'));
  assert.ok(o.asked.some((q) => q.includes("FROM RecordType WHERE SobjectType = 'ns__SfUiTyped__c'")));
});

test('a misspelt profile is ERROR even when a branch permission set grants the field', { timeout: 30_000 }, async (t) => {
  const r = await go(flsProject(t, true), org({ noProfile: true, describe: { name: 'Other__c' } }));
  assert.match(r.out[0], /^ERROR size Size__c no profile Standard Platform User in the org/);
});

test('a field the org lacks that no branch permission set grants is ERROR, not a failed read', { timeout: 30_000 }, async (t) => {
  const o = org({ readable: false, describe: { name: 'Other__c' } });
  const r = await go(flsProject(t, false), o);
  assert.match(r.out[0], /^ERROR size Size__c read access to Size__c is not checkable: the org lacks the field and no permission set on the branch grants it/);
  assert.equal(r.code, 1);
});

test('an unprefixed permission set file stands for ns__Name only in the project\'s own namespace', { timeout: 30_000 }, async (t) => {
  const asNamed = (namespace) => {
    const p = flsProject(t, true);
    const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
    c.checks[0].persona.permissionSets = ['pk__SfUi_Probe'];
    fs.writeFileSync(p.file, JSON.stringify(c));
    fs.writeFileSync(path.join(p.dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0', namespace }));
    return p;
  };
  const own = await go(asNamed('pk'), org({ readable: false, describe: { name: 'Other__c' } }));
  assert.match(own.out[0], /^PASS size Size__c \(.*readable from branch permission set pk__SfUi_Probe; not checked: /, own.out.join('\n'));
  const other = await go(asNamed('zz'), org({ readable: false, describe: { name: 'Other__c' } }));
  assert.match(other.out[0], /^ERROR size Size__c read access to Size__c is not checkable/, other.out.join('\n'));
});

test('an option value of verify does not pick the verify usage for a replay call', { timeout: 30_000 }, async () => {
  const r = await run(['replay', '--only', 'verify', '--bogus']);
  assert.equal(r.code, 2);
  assert.match(r.out.at(-1), /\nusage: sf-tester replay /);
});

test('every branch lookup matches its path in any case: layout, permission set, FlexiPage, field folder and object folder', { timeout: 30_000 }, async (t) => {
  const put = (p, rel, text) => { const f = path.join(p.dir, D, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  const p = project(t, [page('size', [LAYOUT])]);
  put(p, 'LAYOUTS/sfuityped__c-sf ui typed layout.layout-meta.xml', LAYOUT_XML('Required'));
  put(p, 'PermissionSets/SFUI_PROBE.permissionset-meta.xml', SET_XML(true));
  put(p, 'OBJECTS/sfuityped__C/FIELDS/SIZE__c.field-meta.xml', '<CustomField><type>Number</type></CustomField>');
  const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  c.checks[0].persona = { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe'] };
  fs.writeFileSync(p.file, JSON.stringify(c));
  const r = await go(p, org({ readable: false, describe: { name: 'Other__c' } }));
  assert.match(r.out[0], /^PASS size Size__c \(layout SF UI Typed Layout from branch file: Required; readable from branch permission set SfUi_Probe; not checked: the Lightning page, /, r.out.join('\n'));
  const fx = project(t, [{ ...page('dyn', ['flexipages/X']), flexiPage: 'SfUi_Dyn_Typed', app: 'SfUi_App', recordType: 'Master' }]);
  put(fx, 'FlexiPages/SFUI_DYN_TYPED.flexipage-meta.xml', FLEXI_XML('required'));
  const o = org({ describe: { name: 'Size__c', permissionable: false } });
  const rx = await go(fx, o);
  assert.match(rx.out[0], /^PASS dyn Size__c \(page SfUi_Dyn_Typed from branch file: required; the persona gets it from app\)/, rx.out.join('\n'));
  assert.ok(!o.asked.some((q) => /FROM FlexiPage/.test(q)));
});

test('after a stop the JUnit file lists each runnable check with no result as a skipped stopped/<id> case', { timeout: 30_000 }, async (t) => {
  const ac = new AbortController();
  const { dir, file } = project(t, [THREE, page('p1', [F_X]), page('p2', [F_Y])]);
  const out = path.join(dir, 'v.xml');
  await run(['verify', '--org', 'o', '--checks', file, '--junit', out], { sf: async () => { ac.abort(); return NOJOB(); }, signal: ac.signal, api: org().api });
  const xml = fs.readFileSync(out, 'utf8');
  assert.ok(xml.includes('name="stopped/p1"') && xml.includes('name="stopped/p2"'), xml);
  assert.ok(!xml.includes('stopped/count-rule'), 'the record check has results');
  assert.match(xml, /skipped="2"/);
});

// ---- apex checks: an act snippet, cases that return or throw, the asserts generated ----
const ACT = "return SfUiProbeController.ping((Id) input.get('recordId'));";
const apex = (id, extra = {}) => ({ id, kind: 'apex', requirement: `req ${id}`, covers: ['classes/SfUiProbeController'], persona: { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe'] }, act: ACT,
  cases: [{ name: 'returns pong', expect: { returns: 'pong null' } }, { name: 'a bad id throws', input: { recordId: 'not-an-id' }, expect: { throws: 'Invalid id' } }], ...extra });

test('apex BAD_CHECK: no act, an assert or Test call, no return, no pass-and-fail pair, a bad expect or input; no object needed', () => {
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  assert.deepEqual(verify.badChecks({ checks: [apex('a')] }), [], 'a valid apex check, no object');
  assert.match(bad(apex('a', { act: '  ' })), /^a: no act/);
  assert.match(bad(apex('a', { act: undefined })), /^a: no act/);
  for (const act of ["System.assertEquals(1, 1); return 1;", 'system . assert(true); return 1;', 'Assert.isTrue(true); return 1;', 'Test.startTest(); return 1;', 'System.Test.setMock(HttpCalloutMock.class, m); return 1;']) assert.match(bad(apex('a', { act })), /^a: act must not assert/, act);
  assert.deepEqual(verify.badChecks({ checks: [apex('a', { act: "String latest = 'x'; return latest;" })] }), [], 'a name ending in Test is not Test.');
  for (const act of ['// return later\nInteger x = 1;', 'Integer x = 1; // return x;', "String s = 'return 1;';", 'return 1; Integer x = 2;', '/* return 1; */']) assert.match(bad(apex('a', { act })), /act must end in a return statement/, act);
  // Comments and strings are not code, a field named test is not the Test class, and a local test with no call on it is fine.
  for (const act of ["Account test = [SELECT Name FROM Account LIMIT 1];\nreturn test.Name;", "return Foo.get((String) input.get('test.key'));", "// Test.startTest() is not called\nreturn 'System.assert(x)';", "String url = 'http://x//y'; /* Assert.isTrue(1) */ return url;", "return Foo.go('it\\'s;');",
    'return wrapper.test.size();', 'return wrapper.Test.size();', 'return MyTest.run();',
    // The one Test call allowed: the standard price book's id, for a PricebookEntry.
    'Id p = Test.getStandardPricebookId(); return p;', 'return System.Test.getStandardPricebookId();', 'return Test . getStandardPricebookId ( );', 'Id p = Test.GetStandardPricebookId(); return p;']) assert.deepEqual(verify.badChecks({ checks: [apex('a', { act })] }), [], act);
  // A call on a local named test is refused with a rename hint: a regex cannot tell when the local shadows the class.
  for (const act of ['Foo test = new Foo(); return test.run();', "Map<String,Object> test = input; return test.get('k');", 'List<Integer> test = new List<Integer>(); test.add(1); return test.size();',
    'Test.startTest(); Integer test = 0; return test;', 'if (input == null) { Integer test = 0; } Test.startTest(); return 1;', 'for (Integer test = 0; test < 1; test++) {} Test.startTest(); return 1;',
    'Object o = 1; Boolean isT = o instanceof Test; Test.startTest(); return isT;']) assert.match(bad(apex('a', { act })), /a call on a local named test counts too, as verify cannot tell it from the Test class: rename the local/, act);
  for (const act of ['System.assert(true); return 1;', 'System.assert(true); Test.startTest(); return 1;']) assert.doesNotMatch(bad(apex('a', { act })), /rename/, `an assert gets no rename hint: ${act}`);
  for (const act of ['Test.setMock(HttpCalloutMock.class, m); return 1;', 'Test.loadData(Account.sObjectType, \'r\'); return 1;', 'Test.isRunningTest(); return 1;', 'System.assert(true); return 1;', 'Test.startTest(); Id p = Test.getStandardPricebookId(); return p;', 'Test . enableChangeDataCapture(); return 1;', 'Test.getStandardPricebookIdX(); return 1;']) assert.match(bad(apex('a', { act })), /act must not assert/, act);
  // Apex names are case-insensitive, so every case of Test reaches the class.
  for (const act of ['test.startTest(); return 1;', 'TEST.stopTest(); return 1;', 'system.Test.startTest(); return 1;', 'System.test.startTest(); return 1;', 'test.isRunningTest(); return 1;', 'test.setMock(HttpCalloutMock.class, m); return 1;']) assert.match(bad(apex('a', { act })), /act must not assert/, act);
  assert.match(bad(apex('a', { act: 'Integer x = 1;' })), /^a: act must end in a return statement/);
  const [pass, fail] = apex('a').cases;
  assert.match(bad(apex('a', { cases: [pass] })), /needs a case that returns and a case that throws/);
  assert.match(bad(apex('a', { cases: [fail] })), /needs a case that returns and a case that throws/);
  assert.match(bad(apex('a', { cases: [] })), /each case needs a name and expect/);
  assert.match(bad(apex('a', { cases: [pass, { ...fail, name: pass.name }] })), /two cases have the same name/);
  assert.match(bad(apex('a', { cases: [pass, { ...fail, expect: { returns: 1, throws: 'x' } }] })), /case "a bad id throws": expect needs exactly one/);
  assert.match(bad(apex('a', { cases: [pass, { ...fail, expect: {} }] })), /expect needs exactly one/);
  assert.match(bad(apex('a', { cases: [pass, { ...fail, expect: { throws: '' } }] })), /expect.throws must be non-empty text/);
  assert.match(bad(apex('a', { cases: [pass, { ...fail, input: { recordId: { nested: 1 } } }] })), /input must be an object of plain values/);
  assert.match(bad(apex('a', { cases: [pass, { ...fail, input: [1] }] })), /input must be an object/);
  assert.deepEqual(verify.badChecks({ checks: [apex('a', { cases: [{ name: 'null', expect: { returns: null } }, fail] })] }), [], 'returns takes any JSON value, null too');
  for (const returns of [9007199254740993, [1, { n: 9007199254740993 }]]) assert.match(bad(apex('a', { cases: [{ name: 'big', expect: { returns } }, fail] })), /expect.returns holds an integer past the safe range/);
  assert.deepEqual(verify.badChecks({ checks: [apex('a', { cases: [{ name: 'ok', expect: { returns: [9007199254740991, 1.5, 'x'] } }, fail] })] }), [], 'a safe integer and a decimal pass');
});

test('the apex generator emits act_c<i>, the runAs call, the try/catch and both assert shapes, act as code and expect as literals', () => {
  const act = "String s = 'it\\'s';\n// a \"note\"\nreturn s + (String) input.get('k');";
  const c = apex('ap', { act, cases: [{ name: 'q', input: { k: "a'b\nc", n: 5, d: { date: '2026-01-31' } }, expect: { returns: { say: "it's\n\"x\"" } } }, { name: 'r', expect: { throws: "can't\nfind" } }] });
  const { apex: src, methods } = verify.generate([rec('r0', ['k']), c]);
  assert.deepEqual([...methods.keys()], ['c0_0', 'c0_1', 'c1_0', 'c1_1'], 'one class, unique method names');
  assert.deepEqual(methods.get('c1_1'), { check: 'ap', name: 'r' });
  assert.ok(src.includes(`static Object act_c1(Map<String,Object> input) {\n${act}\n    }`), 'act verbatim: quote, newline and comment untouched');
  assert.equal(src.split('static Object act_c1').length, 2, 'act_c1 once, not per case');
  assert.match(src, /@IsTest static void c1_0\(\) \{\n        User u = persona\('Standard Platform User', new List<String>\{'SfUi_Probe'\}\);/);
  assert.match(src, /new Map<String,Object>\{'k' => 'a\\'b\\nc', 'n' => 5, 'd' => Date\.valueOf\('2026-01-31'\)\}/);
  assert.match(src, /System\.runAs\(u\) \{\n            try \{ got = act_c1\(input\); \} catch \(Exception e\) \{ threw = e\.getTypeName\(\) \+ ': ' \+ e\.getMessage\(\); \}\n        \}/);
  assert.ok(src.includes("System.assert(threw == null, 'expected a return, but it threw ' + threw);"));
  assert.ok(src.includes('JSON.deserializeUntyped(\'{"say":"it\\\'s\\\\n\\\\"x\\\\""}\')'), 'expected JSON as an escaped string literal');
  // A return JSON cannot serialize is the check's fault: SETUP, an ERROR for each persona, not a raw JSONException.
  assert.ok(src.includes("Object have;\n        try { have = JSON.deserializeUntyped(JSON.serialize(got)); } catch (Exception ex) { System.assert(false, 'SETUP: returned a value JSON cannot serialize: ' + ex.getMessage()); }"));
  // The message is built only on failure, so an unserializable value cannot hide the verdict.
  assert.ok(src.includes("if (!same(have, want)) System.assert(false, 'expected ' + JSON.serialize(want) + ', got ' + JSON.serialize(have));"));
  // One by-value helper: numbers as Decimals, maps by key set, lists by index, the rest by equals.
  assert.equal(src.split('static Boolean same(Object a, Object b)').length, 2, 'one helper');
  for (const part of ['dec(a) - dec(b) == 0', 'x.keySet().equals(y.keySet())', 'if (x.size() != y.size()) return false;', 'return a.equals(b);', 'same(x.get(k), y.get(k))', 'same(x[i], y[i])']) assert.ok(src.includes(part), part);
  assert.ok(!verify.generate([rec('r0', ['k'])]).apex.includes('same('), 'a record-only class has no helper');
  assert.ok(src.includes("if (threw == null) System.assert(false, 'expected a throw, but it returned ' + String.valueOf(got));"));
  assert.ok(src.includes("if (!threw.contains('can\\'t\\nfind')) System.assert(false, 'expected an error containing ' + 'can\\'t\\nfind' + ', got: ' + threw);"));
  assert.equal(verify.generate([apex('x', { cases: apex('x').cases.map((k) => ({ name: k.name, expect: k.expect })) })]).apex.includes('new Map<String,Object>{}'), true, 'no input is an empty map');
});

const REPORT_OF = (ok, bad) => JSON.stringify({ status: 0, result: { status: Object.keys(bad).length ? 'Failed' : 'Succeeded', details: { runTestResult: { successes: ok.map((methodName) => ({ methodName })), failures: Object.entries(bad).map(([methodName, message]) => ({ methodName, message: `System.AssertException: Assertion Failed: ${message}` })) } } } });

test('record and apex checks share one class and one validate, and each apex case maps back with its own verdict', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [rec('count-rule', [RULE]), apex('probe-ping')]);
  const seen = [];
  const sf = async (args, { cwd }) => {
    seen.push({ args, src: fs.existsSync(cwd) ? fs.readFileSync(path.join(cwd, D, 'classes/SfTesterVerifyTest.cls'), 'utf8') : '' });
    return seen.length === 1 ? OK_ENVELOPE : REPORT_OF(['c0_0', 'c0_1', 'c1_0'], { c1_1: "expected an error containing Invalid id, got: System.StringException: nope" });
  };
  const r = await run(['verify', '--org', 'o', '--checks', file], { sf });
  assert.equal(seen.filter((s) => s.args[1] === 'deploy' && s.args[2] === 'validate').length, 1, 'one validate');
  assert.ok(r.out.some((l) => l.startsWith('PASS probe-ping ') && l.includes("(not checked: Apex class access (runAs ignores it: pair a classAccess check), the page layer, real records and their sharing, a real user's role and groups) [verified]")), r.out.join('\n'));
  assert.ok(/act_c1/.test(seen[0].src) && /void c0_0/.test(seen[0].src) && /void c1_1/.test(seen[0].src), 'both kinds in the one class');
  assert.deepEqual(r.out.slice(0, 4), ['PASS count-rule rejects (not checked: Apex class access, the page layer, real records and their sharing, a real user\'s role and groups) [verified]', 'PASS count-rule accepts (not checked: Apex class access, the page layer, real records and their sharing, a real user\'s role and groups) [verified]', 'PASS probe-ping returns pong (not checked: Apex class access (runAs ignores it: pair a classAccess check), the page layer, real records and their sharing, a real user\'s role and groups) [verified]',
    'FAIL probe-ping a bad id throws expected an error containing Invalid id, got: System.StringException: nope [verified] (requirement: req probe-ping)']);
  assert.equal(r.code, 1);
  assert.match(r.out.at(-1), /ran 4, passed 3, failed 1/);
  // A persona that cannot be built is the setup failing, not the requirement.
  const s2 = await run(['verify', '--org', 'o', '--checks', file], { sf: async (a) => (a[2] === 'validate' ? OK_ENVELOPE : REPORT_OF(['c0_0', 'c0_1', 'c1_0'], { c1_1: 'SETUP: profile not found: X' })) });
  assert.ok(s2.out.some((l) => l.startsWith('ERROR probe-ping a bad id throws SETUP: profile not found: X')), s2.out.join('\n'));
  // An apex check alone still runs the validate.
  const only = project(t, [apex('probe-ping')]);
  const o = await run(['verify', '--org', 'o', '--checks', only.file], { sf: async (a) => (a[2] === 'validate' ? OK_ENVELOPE : REPORT_OF(['c0_0', 'c0_1'], {})) });
  assert.equal(o.out.at(-1), 'changed 0, covered 0, uncovered 0, ran 2, passed 2, failed 0');
});

test('with --since the payload carries every changed class and the branch tests that name one, and --tests lists them', { timeout: 30_000 }, async (t) => {
  const { dir, file } = project(t, [apex('probe-ping'), rec('count-rule', [RULE])]);
  const files = [`${D}classes/SfUiProbeController.cls`, `${D}classes/Other.cls`, `${D}${RULE}.validationRule-meta.xml`, `${D}classes/Gone.cls`, `${D}classes/ChangedTest.cls`];
  touch(dir, [...files.slice(0, 3), `${D}classes/SfUiProbeController.cls-meta.xml`, `${D}classes/Other.cls-meta.xml`]);
  const w = (n, src) => { put({ dir }, `classes/${n}.cls`, src); put({ dir }, `classes/${n}.cls-meta.xml`, '<x/>'); };
  w('SfUiProbeController', 'public class SfUiProbeController { @AuraEnabled public static String ping(Id i) { return null; } }');
  w('Other', 'public class Other { public static void go() {} }');
  w('OtherTest', '@isTest private class OtherTest { @isTest static void t() { Other.go(); } }');
  w('PingTest', '@IsTest\nprivate class PingTest { @IsTest static void t() { SfUiProbeController.ping(null); } }');
  w('UnrelatedTest', '@IsTest private class UnrelatedTest { @IsTest static void t() { Integer other2 = 1; } }');
  w('CommentTest', '@IsTest private class CommentTest { // Other is not called\n @IsTest static void t() { /* SfUiProbeController */ } }');
  w('ChangedTest', '@IsTest private class ChangedTest { @IsTest static void t() { Integer x = 1; } }');
  w('Helper', 'public class Helper { Other o; }');
  const seen = [];
  const sf = async (args, { cwd }) => { seen.push({ args, files: fs.readdirSync(path.join(cwd, 'force-app/main/default'), { recursive: true }).filter((f) => /\.cls$/.test(f)).sort() }); return NOJOB(); };
  await run(['verify', '--org', 'o', '--checks', file, '--since', 'main'], { git: gitOf(files), sf });
  assert.deepEqual(seen[0].files, ['classes/ChangedTest.cls', 'classes/Other.cls', 'classes/OtherTest.cls', 'classes/PingTest.cls', 'classes/SfTesterVerifyTest.cls', 'classes/SfUiProbeController.cls'], 'changed classes (a changed test too), the tests naming them; a deleted class, a test that names none, a comment mention and a plain referencer are not');
  assert.ok(fs.existsSync(path.join(dir, D, 'classes/Other.cls-meta.xml')));
  assert.deepEqual(seen[0].args.slice(seen[0].args.indexOf('--tests')).slice(0, 8), ['--tests', 'SfTesterVerifyTest', '--tests', 'ChangedTest', '--tests', 'OtherTest', '--tests', 'PingTest']);
  // A record check alone carries them too: its verdict does not depend on which apex checks run.
  const rc = project(t, [rec('count-rule', [RULE])]);
  for (const f of ['Other', 'OtherTest']) put(rc, `classes/${f}.cls`, f === 'Other' ? 'public class Other {}' : '@IsTest class OtherTest { static void t() { Other.x(); } }');
  touch(rc.dir, [`${D}${RULE}.validationRule-meta.xml`]);
  const rec1 = [];
  await run(['verify', '--org', 'o', '--checks', rc.file, '--since', 'main'], { git: gitOf([`${D}classes/Other.cls`, `${D}${RULE}.validationRule-meta.xml`]), sf: async (a, { cwd }) => { rec1.push(fs.readdirSync(path.join(cwd, 'force-app/main/default/classes')).sort()); return NOJOB(); } });
  assert.ok(rec1[0]?.includes('Other.cls') && rec1[0].includes('OtherTest.cls'), String(rec1[0]));
  // Without --since nothing extra goes in and the validate names one test.
  const plain = [];
  await run(['verify', '--org', 'o', '--checks', file], { sf: async (a, { cwd }) => { plain.push([fs.readdirSync(path.join(cwd, 'force-app/main/default/classes')).sort(), a]); return NOJOB(); } });
  assert.deepEqual(plain[0][0], ['SfTesterVerifyTest.cls', 'SfTesterVerifyTest.cls-meta.xml']);
  assert.equal(plain[0][1].filter((x) => x === '--tests').length, 1);
});

test('an apex check that covers an @AuraEnabled class also gets a generated classAccess check; a plain class gets none', { timeout: 30_000 }, async (t) => {
  const sf = async (a) => (a[2] === 'validate' ? OK_ENVELOPE : REPORT_OF(['c0_0', 'c0_1'], {}));
  const once = async (checks, src) => {
    const p = project(t, checks);
    put(p, 'classes/SfUiProbeController.cls', src);
    put(p, 'classes/SfUiProbeController.cls-meta.xml', '<x/>');
    const o = org({ apexClass: CLS, grantedBy: ['0PSnamed'] });
    return run(['verify', '--org', 'x', '--checks', p.file], { api: o.api, sf });
  };
  const AURA = 'public class SfUiProbeController { @AuraEnabled public static String ping(Id i) { return null; } }';
  const r = await once([apex('probe-ping')], AURA);
  assert.deepEqual(r.out.slice(0, 3), ['PASS probe-ping returns pong (not checked: Apex class access (runAs ignores it: pair a classAccess check), the page layer, real records and their sharing, a real user\'s role and groups) [verified]', 'PASS probe-ping a bad id throws (not checked: Apex class access (runAs ignores it: pair a classAccess check), the page layer, real records and their sharing, a real user\'s role and groups) [verified]', 'PASS probe-ping/classAccess SfUiProbeController (org; class API 66.0 from org) [verified]']);
  assert.match(r.out.at(-1), /ran 3, passed 3, failed 0/);
  // A persona the class is not granted to fails the generated check, naming the check and the requirement.
  const p = project(t, [apex('probe-ping')]);
  put(p, 'classes/SfUiProbeController.cls', AURA);
  let rows;
  const denied = await run(['verify', '--org', 'x', '--checks', p.file], { api: org({ apexClass: CLS }).api, sf, counts: (c) => { rows = c.rows; } });
  assert.deepEqual(rows.filter((x) => x.status === 'fail').map((x) => [x.check?.id, x.check?.class, x.check?.requirement]), [['probe-ping/classAccess', 'SfUiProbeController', 'req probe-ping']], 'its row holds the check verify made');
  assert.ok(denied.out.some((l) => /^FAIL probe-ping\/classAccess SfUiProbeController .* cannot call SfUiProbeController \(.*\(requirement: req probe-ping\)$/.test(l)), denied.out.join('\n'));
  assert.equal(denied.code, 1);
  assert.equal((await once([apex('probe-ping')], 'public class SfUiProbeController { public static String ping(Id i) { return null; } }')).out.at(-1), 'changed 0, covered 0, uncovered 0, ran 2, passed 2, failed 0', 'a plain class: none');
});

const PING = 'classes/SfUiProbeController.cls';
test('red proof: ping returning pang goes red on the returns case', live, async (t) => {
  const r = await changed(t, (at) => rewrite(at(PING), "'pong ' + recordId", "'pang ' + recordId"));
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith('FAIL probe-ping returns pong')), r.out.join('\n'));
});

test('red proof: ping throwing for a null id fails the returns case and names the exception', live, async (t) => {
  const r = await changed(t, (at) => rewrite(at(PING), 'return', "if (recordId == null) throw new AuraHandledException('no id');\n        return"));
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.ok(r.out.some((l) => /^FAIL probe-ping returns pong .*AuraHandledException/.test(l)), r.out.join('\n'));
});

test('red proof: stamping with another prefix goes red on the stamps case', live, async (t) => {
  const r = await changed(t, (at) => rewrite(at('classes/S4Fix_Stamp.cls'), "'stamped:'", "'marked:'"));
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith('FAIL s4fix-stamp stamps the text')), r.out.join('\n'));
});

test('same() in the org: a Decimal equals a whole JSON number, a map at any key order, a list by item; a wrong value fails', live, async (t) => {
  const dir = fixtureCopy(t, 'verify-same-');
  const value = (id, ret, want) => apex(id, { act: `if (input.get('t') == true) throw new IllegalArgumentException('control'); ${ret}`,
    cases: [{ name: 'returns', expect: { returns: want } }, { name: 'throws', input: { t: true }, expect: { throws: 'control' } }] });
  const map = "Map<String, Object> m = new Map<String, Object>(); m.put('b', 2); m.put('a', 1.0); return m;";
  const checks = [value('scale', 'return 2.0;', 2), value('order', map, { a: 1, b: 2 }), value('list', "return new List<Object>{ 1, 'x' };", [1, 'x']), value('wrong', 'return 1.50;', 1.6)];
  fs.writeFileSync(path.join(dir, 'verify-checks.json'), JSON.stringify({ checks }));
  const r = await run(['verify', '--org', ORG, '--checks', path.join(dir, 'verify-checks.json')], { sf: undefined, connect: undefined });
  const verdict = (id) => r.out.find((l) => l.startsWith(`PASS ${id} returns`) || l.startsWith(`FAIL ${id} returns`) || l.startsWith(`ERROR ${id} returns`))?.split(' ')[0];
  assert.deepEqual(['scale', 'order', 'list', 'wrong'].map(verdict), ['PASS', 'PASS', 'PASS', 'FAIL'], r.out.join('\n'));
});

test('red proof: a plain insert in an act is refused for a persona without create; with create, or set up with insert as system, it passes', live, async (t) => {
  const dir = fixtureCopy(t, 'verify-crud-');
  // No field the read-only set cannot edit, so only object create can refuse the insert.
  const rec = "new SfUiProbe__c(Name = 'verify crud', Tags__c = 'Alpha')";
  const check = (id, sets, body, want) => apex(id, { persona: { profile: 'Standard Platform User', permissionSets: sets },
    act: `if (input.get('t') == true) throw new IllegalArgumentException('control'); ${body}`,
    cases: [{ name: 'returns', expect: { returns: want } }, { name: 'throws', input: { t: true }, expect: { throws: 'control' } }] });
  const checks = [check('denied', ['SfUi_Probe_Read'], `insert ${rec}; return 'inserted';`, 'inserted'),
    check('granted', ['SfUi_Probe'], `insert ${rec}; return 'inserted';`, 'inserted'),
    check('setup', ['SfUi_Probe_Read'], `insert as system ${rec}; return [SELECT COUNT() FROM SfUiProbe__c WHERE Name = 'verify crud'];`, 1)];
  fs.writeFileSync(path.join(dir, 'verify-checks.json'), JSON.stringify({ checks }));
  const r = await run(['verify', '--org', ORG, '--checks', path.join(dir, 'verify-checks.json')], { sf: undefined, connect: undefined });
  const verdict = (id) => r.out.find((l) => /^(PASS|FAIL|ERROR) /.test(l) && l.split(' ')[1] === id && l.split(' ')[2] === 'returns')?.split(' ')[0];
  assert.ok(r.out.some((l) => /^FAIL denied returns .*DML operation INSERT not allowed on SfUiProbe__c/.test(l)), r.out.join('\n'));
  assert.deepEqual(['denied', 'granted', 'setup'].map(verdict), ['FAIL', 'PASS', 'PASS'], r.out.join('\n'));
});

test('green control: a comment edit in SfUiProbeController stays green', live, async (t) => {
  const r = await changed(t, (at) => rewrite(at(PING), 'return', '// an edited comment\n        return'));
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith('PASS probe-ping returns pong')), r.out.join('\n'));
});

test('a validate that ended Failed with every method passed is ERROR, naming the status and the coverage warning', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [apex('probe-ping')]);
  const cov = JSON.stringify(sample('validate-coverage-warning.json'));
  const r = await run(['verify', '--org', 'o', '--checks', file], { sf: async (a) => (a[2] === 'validate' ? OK_ENVELOPE : cov) });
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.deepEqual(r.out.slice(0, 2).map((l) => l.replace(/ \(requirement.*/, '')), ['ERROR probe-ping returns pong validate 0Af9H000009Y79xSAC ended Failed: Test coverage of selected Apex Class is 4.762%, at least 75% test coverage is required', 'ERROR probe-ping a bad id throws validate 0Af9H000009Y79xSAC ended Failed: Test coverage of selected Apex Class is 4.762%, at least 75% test coverage is required']);
  assert.match(r.out.at(-1), /passed 0, failed 0, errors 2$/);
  // No warning text: the status names the reason. A Succeeded deploy still passes.
  const bare = JSON.parse(cov);
  delete bare.result.details.runTestResult.codeCoverageWarnings;
  const b = await run(['verify', '--org', 'o', '--checks', file], { sf: async (a) => (a[2] === 'validate' ? OK_ENVELOPE : JSON.stringify(bare)) });
  assert.ok(b.out[0].startsWith('ERROR probe-ping returns pong validate 0Af9H000009Y79xSAC ended Failed'), b.out.join('\n'));
  bare.result.status = 'Succeeded';
  const ok = await run(['verify', '--org', 'o', '--checks', file], { sf: async (a) => (a[2] === 'validate' ? OK_ENVELOPE : JSON.stringify(bare)) });
  assert.equal(ok.code, 0, ok.out.join('\n'));
});

test('--since reads a change under <package>/<folder>/main/default/: the item, the payload and the branch file', { timeout: 30_000 }, async (t) => {
  const { dir, file } = project(t, [rec('count-rule', [RULE])]);
  const f = `force-app/sales/main/default/${RULE}.validationRule-meta.xml`;
  touch(dir, [f]);
  assert.equal(verify.itemOf(f, { dirs: ['force-app'] }).key, RULE);
  // Main/Default is no root for rootsOf, so itemOf does not strip it either: the two agree on every file system.
  assert.equal(verify.itemOf(`force-app/sales/Main/Default/${RULE}.validationRule-meta.xml`, { dirs: ['force-app'] }).key, `sales/Main/Default/${RULE}`);
  assert.equal(verify.resolveCI(verify.loadProject(file), `${RULE}.validationRule-meta.xml`), path.join(dir, f), 'the branch file is read, not the org\'s');
  const seen = [];
  const r = await run(['verify', '--org', 'o', '--checks', file, '--since', 'main'], { git: gitOf([f]), sf: async (a, { cwd }) => { seen.push(fs.existsSync(path.join(cwd, D, `${RULE}.validationRule-meta.xml`))); return a[2] === 'validate' ? OK_ENVELOPE : REPORT_OF(['c0_0', 'c0_1'], {}); } });
  assert.equal(r.out.at(-1), 'changed 1, covered 1, uncovered 0, ran 2, passed 2, failed 0', r.out.join('\n'));
  assert.deepEqual(seen.slice(0, 1), [true], 'the changed rule is in the validate payload');
});

test('a record check on a rule whose formula reads ISNEW, ISCHANGED or PRIORVALUE says it is insert only; text outside the formula and a plain rule get no note', { timeout: 30_000 }, async (t) => {
  const sf = async (a) => (a[2] === 'validate' ? OK_ENVELOPE : REPORT_OF(['c0_0', 'c0_1'], {}));
  const once = async (formula, around = '') => {
    const p = project(t, [rec('count-rule', [RULE])]);
    put(p, `${RULE}.validationRule-meta.xml`, `<ValidationRule>${around}<errorConditionFormula>${formula}</errorConditionFormula></ValidationRule>`);
    return (await run(['verify', '--org', 'o', '--checks', p.file], { sf })).out.slice(0, 2);
  };
  assert.deepEqual(await once('AND(ischanged(Count__c), Count__c &lt; 0)'), ['PASS count-rule rejects (insert only: the rule reads ISCHANGED, which an update would exercise and this check does not; not checked: Apex class access, the page layer, real records and their sharing, a real user\'s role and groups) [verified]', 'PASS count-rule accepts (insert only: the rule reads ISCHANGED, which an update would exercise and this check does not; not checked: Apex class access, the page layer, real records and their sharing, a real user\'s role and groups) [verified]']);
  assert.match((await once('PRIORVALUE(Count__c) &gt; Count__c'))[0], /reads PRIORVALUE,/);
  // An insert makes ISNEW() true, so a NOT(ISNEW()) rule never fires on one; a description that names ISCHANGED( is no formula.
  assert.match((await once('AND(NOT(ISNEW()), Count__c &lt; 0)'))[0], /^PASS count-rule rejects \(insert only: the rule reads ISNEW, which an update would exercise/);
  assert.deepEqual(await once('Count__c &lt; 0', '<description>Unlike ISCHANGED(Count__c), a business rule</description><errorMessage>PRIORVALUE( is not read</errorMessage>'), ['PASS count-rule rejects (not checked: Apex class access, the page layer, real records and their sharing, a real user\'s role and groups) [verified]', 'PASS count-rule accepts (not checked: Apex class access, the page layer, real records and their sharing, a real user\'s role and groups) [verified]']);
  assert.deepEqual(await once('Count__c &lt; 0'), ['PASS count-rule rejects (not checked: Apex class access, the page layer, real records and their sharing, a real user\'s role and groups) [verified]', 'PASS count-rule accepts (not checked: Apex class access, the page layer, real records and their sharing, a real user\'s role and groups) [verified]'], 'control: a plain rule');
});

test('the report step keeps a stop\'s or a code bug\'s own message; only the org or the CLI failing there is "did not answer"', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [rec('count-rule', [RULE])]);
  const once = async (err, ac) => (await run(['verify', '--org', 'o', '--checks', file], { signal: ac?.signal, sf: async (a) => { if (a[2] === 'validate') return OK_ENVELOPE; ac?.abort(); throw err; } })).out[0];
  assert.match(await once(new TypeError('x is not a function')), /^ERROR count-rule rejects x is not a function \(/);
  assert.match(await once(new Error('The operation was aborted'), new AbortController()), /^ERROR count-rule rejects The operation was aborted \(/);
  assert.match(await once(new Error('sf: socket hang up')), /^ERROR count-rule rejects report 0Af9H000009Y79xSAC did not answer: sf: socket hang up/, 'control: a fault');
});

test('a carried repo test that fails is a row of its own beside the case rows, which stand; a Failed validate is never green', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [rec('count-rule', [RULE])]);
  // As the org answered on sfui-s4-cascade: Failed, the generated methods in successes, the carried test in failures.
  const rep = (failures, successes = ['c0_0', 'c0_1'], status = failures.length ? 'Failed' : 'Succeeded') => JSON.stringify({ status: 0, result: { status, details: { runTestResult: { numTestsRun: 3, successes: successes.map((methodName) => ({ name: 'SfTesterVerifyTest', methodName })), failures } } } });
  const go2 = (body) => run(['verify', '--org', 'o', '--checks', file], { sf: async (a) => (a[2] === 'validate' ? OK_ENVELOPE : body) });
  const bad = [{ name: 'OtherTest', methodName: 't', message: 'System.AssertException: Assertion Failed: nope' }];
  const r = await go2(rep(bad));
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.deepEqual(r.out.slice(0, 3).map((l) => l.replace(/ \(requirement.*/, '')), ['PASS count-rule rejects (not checked: Apex class access, the page layer, real records and their sharing, a real user\'s role and groups) [verified]', 'PASS count-rule accepts (not checked: Apex class access, the page layer, real records and their sharing, a real user\'s role and groups) [verified]', 'ERROR carried OtherTest.t carried test failed: System.AssertException: Assertion Failed: nope']);
  assert.equal(r.out.at(-1), 'changed 0, covered 0, uncovered 0, ran 2, passed 2, failed 0, errors 1');
  // A case that fails beside it: both are named.
  const mixed = await go2(rep([...bad, { name: 'SfTesterVerifyTest', methodName: 'c0_0', message: 'System.AssertException: Assertion Failed: expected a rejection, but it saved' }], ['c0_1']));
  assert.deepEqual(mixed.out.slice(0, 3).map((l) => l.replace(/ \(requirement.*/, '')), ['FAIL count-rule rejects expected a rejection, but it saved [verified]', 'PASS count-rule accepts (not checked: Apex class access, the page layer, real records and their sharing, a real user\'s role and groups) [verified]', 'ERROR carried OtherTest.t carried test failed: System.AssertException: Assertion Failed: nope']);
  // A carried test method that shares a generated method's name is the carried row's, never that case's FAIL.
  const twin = await go2(rep([{ name: 'RepoTest', methodName: 'c0_0', message: 'repo boom' }]));
  assert.deepEqual(twin.out.slice(0, 3).map((l) => l.replace(/ \(requirement.*/, '')), ['PASS count-rule rejects (not checked: Apex class access, the page layer, real records and their sharing, a real user\'s role and groups) [verified]', 'PASS count-rule accepts (not checked: Apex class access, the page layer, real records and their sharing, a real user\'s role and groups) [verified]', 'ERROR carried RepoTest.c0_0 carried test failed: repo boom']);
  const passTwin = JSON.parse(rep([], ['c0_1']));
  passTwin.result.details.runTestResult.successes.push({ name: 'RepoTest', methodName: 'c0_0' });
  assert.match((await go2(JSON.stringify(passTwin))).out[0], /^ERROR count-rule rejects no result for c0_0/, 'a carried success is not our pass');
  // A failure row with no name is the generated class's only by one of its methods; any other is carried and red.
  const nameless = await go2(rep([{ methodName: 'x', message: 'boom' }]));
  assert.equal(nameless.code, 1, nameless.out.join('\n'));
  assert.ok(nameless.out.includes('ERROR carried a test with no name.x carried test failed: boom'), nameless.out.join('\n'));
  const ownNameless = await go2(rep([{ methodName: 'c0_0', message: 'System.AssertException: Assertion Failed: expected a rejection, but it saved' }], ['c0_1']));
  assert.match(ownNameless.out[0], /^FAIL count-rule rejects expected a rejection/, ownNameless.out.join('\n'));
  assert.ok(!ownNameless.out.some((l) => l.startsWith('ERROR carried')), `no carried row for a nameless row of ours: ${ownNameless.out.join('\n')}`);
  // Failed with a carried failure and coverage warnings: the warnings are a row of their own too.
  const warned = JSON.parse(rep(bad));
  warned.result.details.runTestResult.codeCoverageWarnings = [{ message: 'Average test coverage across all Apex Classes and Triggers is 70%' }];
  const cw = await go2(JSON.stringify(warned));
  assert.ok(cw.out.some((l) => l.startsWith('ERROR carried coverage validate 0Af9H000009Y79xSAC ended Failed: Average test coverage')), cw.out.join('\n'));
  // Failed with no test failing, a coverage failure: every case ERROR, as before.
  const cover = await go2(rep([], ['c0_0', 'c0_1'], 'Failed'));
  assert.equal(cover.out.filter((l) => /^ERROR count-rule .* ended Failed/.test(l)).length, 2, cover.out.join('\n'));
  const ok = await go2(rep([]));
  assert.equal(ok.code, 0, `control: no carried failure is green: ${ok.out.join('\n')}`);
});

test('red proof: eight uncovered methods leave SfUiProbeController under 75% and every probe-ping case ERROR, never PASS', live, async (t) => {
  const more = Array.from({ length: 8 }, (_, i) => `    public static Integer extra${i}() { Integer x = ${i}; x++; return x; }`).join('\n');
  const r = await changed(t, (at) => rewrite(at(PING), '    @AuraEnabled', `${more}\n    @AuraEnabled`), ['--only', '^probe-ping$']);
  const out = r.out.join('\n');
  assert.equal(r.code, 1, out);
  const mine = r.out.filter((l) => /^(PASS|FAIL|ERROR) probe-ping (returns pong|a bad id throws)/.test(l));
  assert.equal(mine.length, 2, out);
  assert.ok(mine.every((l) => l.startsWith('ERROR ') && /ended Failed: .*coverage/i.test(l)), out);
});

test('a compile error in one act names that check; the others say the class did not compile because of it', { timeout: 30_000 }, async (t) => {
  const bad = apex('broken', { act: 'Integer x = 1;\nreturn Nope.call(); // BROKEN\n' });
  const { file } = project(t, [rec('count-rule', [RULE]), apex('fine'), bad]);
  let src = '';
  const sf = async (args, { cwd }) => {
    if (args[2] === 'validate') { src = fs.readFileSync(path.join(cwd, D, 'classes/SfTesterVerifyTest.cls'), 'utf8'); return OK_ENVELOPE; }
    const lineNumber = src.split('\n').findIndex((l) => l.includes('// BROKEN')) + 1;
    return JSON.stringify({ status: 1, result: { status: 'Failed', details: { componentFailures: [{ fullName: 'SfTesterVerifyTest', lineNumber, problem: 'Variable does not exist: Nope' }] } } });
  };
  const r = await run(['verify', '--org', 'o', '--checks', file], { sf });
  assert.ok(r.out.some((l) => /^ERROR broken returns pong .*SfTesterVerifyTest: Variable does not exist: Nope/.test(l)), r.out.join('\n'));
  assert.equal(r.out.filter((l) => /^ERROR (count-rule|fine) .*did not compile because of check broken/.test(l)).length, 4, r.out.join('\n'));
  assert.ok(!r.out.some((l) => /^ERROR (count-rule|fine) .*Variable does not exist/.test(l)), 'the compiler message stays on the check that caused it');
});

test('a generated classAccess check needs the act to name the class, and yields to an identical check of the user', { timeout: 30_000 }, async (t) => {
  const AURA = (n) => `public class ${n} { @AuraEnabled public static String ping(Id i) { return null; } }`;
  const sf = async (a) => (a[2] === 'validate' ? OK_ENVELOPE : REPORT_OF(['c0_0', 'c0_1'], {}));
  let rows;
  const generated = async (checks, namespace) => {
    const p = project(t, checks);
    if (namespace) fs.writeFileSync(path.join(p.dir, 'sfdx-project.json'), JSON.stringify({ namespace, packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
    for (const n of ['SfUiProbeController', 'OrderController']) put(p, `classes/${n}.cls`, AURA(n));
    const r = await run(['verify', '--org', 'x', '--checks', p.file], { api: org({ apexClass: CLS, grantedBy: ['0PSnamed'] }).api, sf, counts: (c) => { rows = c.rows; } });
    return r.out.filter((l) => /^(PASS|FAIL|ERROR) \S+\/classAccess /.test(l)).map((l) => l.split(' ').slice(1, 3).join(' '));
  };
  const both = ['classes/SfUiProbeController', 'classes/OrderController'];
  // OrderController is covered but named only in a comment and a string: no check for it.
  const act = "// OrderController is not called\nString s = 'OrderController';\nreturn SfUiProbeController.ping((Id) input.get('recordId'));";
  assert.deepEqual(await generated([apex('probe-ping', { covers: both, act })]), ['probe-ping/classAccess SfUiProbeController']);
  const both2 = "return OrderController.ping(null) + SfUiProbeController.ping(null);";
  assert.deepEqual((await generated([apex('probe-ping', { covers: both, act: both2 })])).sort(), ['probe-ping/classAccess OrderController', 'probe-ping/classAccess SfUiProbeController']);
  // The user's own check for the same class, persona and access true stands in; one that expects false does not.
  assert.deepEqual(await generated([apex('probe-ping'), klass('mine')]), []);
  assert.deepEqual(await generated([apex('probe-ping'), klass('mine', { expect: { access: false } })]), ['probe-ping/classAccess SfUiProbeController']);
  // The project's own prefix is no other set; another package's is.
  const named = (set) => [apex('probe-ping'), klass('mine', { persona: { profile: 'Standard Platform User', permissionSets: [set] } })];
  assert.deepEqual(await generated(named('ns__SfUi_Probe'), 'ns'), []);
  assert.deepEqual(await generated(named('pkg__SfUi_Probe'), 'ns'), ['probe-ping/classAccess SfUiProbeController']);
  assert.deepEqual([...new Set(rows.map((x) => x.namespace))], ['ns'], 'each row names the project\'s namespace');
  // A class in a subfolder is read at its cover key.
  const nested = project(t, [apex('probe-ping', { covers: ['classes/services/Nested'], act: 'return Nested.ping(null);' })]);
  put(nested, 'classes/services/Nested.cls', AURA('Nested'));
  const nr = await run(['verify', '--org', 'x', '--checks', nested.file], { api: org({ apexClass: CLS, grantedBy: ['0PSnamed'] }).api, sf });
  assert.ok(nr.out.some((l) => /^PASS probe-ping\/classAccess Nested /.test(l)), nr.out.join('\n'));
  // Its id could collide with the generated one.
  assert.match(verify.badChecks({ checks: [klass('probe-ping/classAccess')] })[0], /^probe-ping\/classAccess: an id cannot hold a slash/);
});

test('generated classAccess checks are STOPPED and skipped in JUnit after a stop, and --plan lists them and the carried classes', { timeout: 30_000 }, async (t) => {
  const ac = new AbortController();
  const p = project(t, [apex('probe-ping')]);
  put(p, 'classes/SfUiProbeController.cls', 'public class SfUiProbeController { @AuraEnabled public static String ping(Id i) { return null; } }');
  put(p, 'classes/SfUiProbeController.cls-meta.xml', '<x/>');
  const out = path.join(p.dir, 'v.xml');
  const sf = async (a) => { if (a[2] === 'validate') return OK_ENVELOPE; ac.abort(); return REPORT_OF(['c0_0', 'c0_1'], {}); };
  const r = await run(['verify', '--org', 'x', '--checks', p.file, '--junit', out], { api: org({ apexClass: CLS, grantedBy: ['0PSnamed'] }).api, sf, signal: ac.signal });
  assert.ok(r.out.includes('STOPPED probe-ping/classAccess SfUiProbeController (stopped by a signal)'), r.out.join('\n'));
  assert.match(r.out.at(-1), /, stopped 1$/);
  assert.ok(fs.readFileSync(out, 'utf8').includes('name="stopped/probe-ping/classAccess/SfUiProbeController"'));
  const files = [`${D}classes/SfUiProbeController.cls`];
  const plan = await run(['verify', '--checks', p.file, '--plan', '--since', 'main'], { git: gitOf(files) });
  assert.ok(plan.out.includes('would run: probe-ping, probe-ping/classAccess SfUiProbeController'), plan.out.join('\n'));
  assert.ok(plan.out.includes('would carry: SfUiProbeController'), plan.out.join('\n'));
});

test('one runner per kind, for every kind a check can have, drives the run loop', () => {
  assert.deepEqual(Object.keys(verify.RUNNERS).sort(), ['apex', 'classAccess', 'componentVisible', 'flow', 'flowAccess', 'grants', 'pageRequired', 'record', 'recordAccess']);
  assert.equal(verify.validates({ kind: 'flowAccess' }), false, 'a flowAccess check reads, with no validate');
  assert.equal(verify.RUNNERS.apex, verify.RUNNERS.record, 'apex rides in the record validate');
  assert.equal(verify.RUNNERS.flow, verify.RUNNERS.record, 'a flow check is generated as apex, in the same validate');
});

// recordAccess: one record's access for the persona's real user, read from UserRecordAccess with no deploy.
const SHARE = 'sharingRules/SfUiPrivate__c';
const ra = (id, expect, extra = {}) => ({ id, kind: 'recordAccess', requirement: `req ${id}`, covers: [SHARE], persona: { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe'] }, object: 'SfUiPrivate__c', match: { Name: 'Shared', Shared__c: true }, expect, ...extra });
const URA = (read, edit = false) => ({ RecordId: 'a0T000000000000', HasReadAccess: read, HasEditAccess: edit, HasDeleteAccess: false, HasTransferAccess: false, HasAllAccess: false });
const gora = (p, o, more = {}) => run(['verify', '--org', 'x', '--checks', p.file], { api: o.api, sf: async () => assert.fail('a recordAccess check runs no sf'), ...more });

test('recordAccess BAD_CHECK: match of plain fields and values, expect of read, edit, delete, transfer, share, timeoutMs to 120000, covers its object\'s sharing', () => {
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  assert.equal(bad(ra('a', { read: true, share: false }, { covers: [SHARE, 'objects/SfUiPrivate__c/SfUiPrivate__c'], timeoutMs: 120000 })), undefined, 'control: a good check');
  assert.match(bad(ra('a', { read: true }, { match: {} })), /^a: match must be an object of one or more plain field names/);
  assert.match(bad(ra('a', { read: true }, { match: { "Name' OR Id != null": 'x' } })), /^a: match must be an object/);
  assert.match(bad(ra('a', { read: true }, { match: { Due__c: { date: '2026-01-01' } } })), /^a: match.Due__c must be text, a number, or true or false/);
  assert.match(bad(ra('a', {})), /^a: expect needs one or more of read, edit, delete, transfer, share/);
  assert.match(bad(ra('a', { create: true })), /^a: expect.create: a recordAccess check asks read, edit, delete, transfer or share/);
  assert.match(bad(ra('a', { read: 'yes' })), /^a: expect.read must be true or false/);
  assert.match(bad(ra('a', { read: true }, { timeoutMs: 120001 })), /^a: timeoutMs must be a whole number of milliseconds, 1 to 120000/);
  assert.match(bad(ra('a', { read: true }, { covers: ['objects/SfUiPrivate__c/listViews/All'] })), /^a: objects\/SfUiPrivate__c\/listViews\/All: a recordAccess check covers an object by its own file/);
  assert.match(bad(ra('a', { read: true }, { covers: ['objects/SfUiPrivate__c/fields/Shared__c'] })), /^a: a recordAccess check cannot cover objects\/SfUiPrivate__c\/fields\/Shared__c; it covers sharingRules, objects/);
  assert.match(bad(rec('r', ['objects/SfUiProbe__c/SfUiProbe__c'])), /^r: a record check cannot cover objects\/SfUiProbe__c\/SfUiProbe__c/, 'only recordAccess covers an object file');
});

test('recordAccess reads the one matched record for the persona\'s user: pass, fail, and an ERROR for 0 or 2 records or no user, no org', { timeout: 30_000 }, async (t) => {
  const p = project(t, [ra('ra', { read: true, edit: false })]);
  const o = org({ access: [URA(true)] });
  const pass = await gora(p, o);
  assert.equal(pass.out[0], 'PASS ra SfUiPrivate__c a0T000000000000 (read from UserRecordAccess for user-005A@x; no active restriction or scoping rule on SfUiPrivate__c) [verified]');
  assert.equal(pass.code, 0);
  assert.ok(o.asked.includes("SELECT Id FROM SfUiPrivate__c WHERE Name = 'Shared' AND Shared__c = true LIMIT 2"), o.asked.join('\n'));
  assert.ok(o.asked.includes("SELECT RecordId, HasReadAccess, HasEditAccess, HasDeleteAccess, HasTransferAccess, HasAllAccess FROM UserRecordAccess WHERE UserId = '005A' AND RecordId = 'a0T000000000000'"));
  const fail = await gora(p, org({ access: [URA(false)] }));
  assert.equal(fail.code, 1);
  assert.match(fail.out[0], /^FAIL ra SfUiPrivate__c a0T000000000000 read is false, the requirement says true \(read from UserRecordAccess for user-005A@x; restriction rules not read, as no access asked is true\) \[verified\]/);
  for (const [matched, said] of [[0, 'no'], [2, '2 or more']]) {
    const r = await gora(p, org({ matched, access: [URA(true)] }));
    assert.equal(r.out[0], `ERROR ra SfUiPrivate__c match finds ${said} SfUiPrivate__c records; it must find exactly 1 (requirement: req ra)`);
  }
  // Only a user with exactly the persona's sets is the persona: a superset is another view.
  const none = await gora(p, org({ users: [['005B', ['SfUi_Probe', 'Other']]], access: [URA(true)] }));
  assert.match(none.out[0], /^ERROR ra SfUiPrivate__c NO_PERSONA_USER: no active user with profile Standard Platform User has exactly these perm sets: SfUi_Probe/);
});

// URA ignores restriction rules (Help; box 1 part 3 measured the false pass): a yes under a restriction rule on the object
// that the user does not bypass is the browser's; a no stays final (choice 15). A scoping rule restricts no access (finding C).
const RRULE = (TargetEntity, EnforcementType = 'Restrict', DeveloperName = 'R_Open') => ({ DeveloperName, TargetEntity, EnforcementType });
test('recordAccess: a yes under an active restriction rule on the object is NEEDS BROWSER unless the user bypasses it; a scoping rule only is named; a no stays final', { timeout: 30_000 }, async (t) => {
  const p = project(t, [ra('ra', { read: true })]);
  const o = org({ access: [URA(true)], rules: [RRULE('SfUiPrivate__c'), RRULE('Other__c', 'Scoping', 'S_Other')] });
  const r = await gora(p, o);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.equal(r.out[0], 'NEEDS BROWSER ra SfUiPrivate__c a0T000000000000 read true in UserRecordAccess, which ignores restriction rules: as user-005A@x, read /ui-api/records/a0T000000000000?layoutTypes=Full&modes=View with sf_api as=user after sf_login_as, and open the page only if that read cannot answer (403: no access) (read from UserRecordAccess for user-005A@x; restriction rule R_Open) (requirement: req ra)');
  assert.ok(o.asked.includes('SELECT DeveloperName, TargetEntity, EnforcementType FROM RestrictionRule WHERE IsActive = true'), o.asked.join('\n'));
  const scoped = await gora(p, org({ access: [URA(true)], rules: [RRULE('sfuiprivate__c', 'Scoping', 'S_Mine')] }));
  assert.match(scoped.out[0], /^PASS ra .*scoping rule S_Mine, which scopes default views and restricts no access\) \[verified\]/, 'a scoping rule only is named and hands nothing off, the object name case aside');
  const both = await gora(p, org({ access: [URA(true)], rules: [RRULE('SfUiPrivate__c'), RRULE('SfUiPrivate__c', 'Scoping', 'S_Mine')] }));
  assert.match(both.out[0], /^NEEDS BROWSER ra .*restriction rule R_Open, scoping rule S_Mine\)/, 'a restriction rule beside a scoping rule still hands off');
  const other = await gora(p, org({ access: [URA(true)], rules: [RRULE('Other__c')] }));
  assert.match(other.out[0], /^PASS ra .*no active restriction or scoping rule on SfUiPrivate__c\) \[verified\]/, 'control: a rule on another object');
  // Bypass: View All for read, Modify All for the rest, from the user's sets and profile or the object.
  for (const b of ['ViewAllRecords', 'ViewAllData', 'ModifyAllRecords', 'ModifyAllData']) {
    const by = await gora(p, org({ access: [URA(true)], rules: [RRULE('SfUiPrivate__c')], bypass: [b] }));
    assert.match(by.out[0], /^PASS ra .*restriction rule R_Open; the user bypasses it for read/, b);
  }
  // Only an active assignment that needs no session activation bypasses: a not-activated session set grants nothing.
  const o2 = org({ access: [URA(true)], rules: [RRULE('SfUiPrivate__c')], bypass: ['ViewAllData'] });
  await gora(p, o2);
  const bySets = o2.asked.filter((x) => /IN \(SELECT PermissionSetId FROM PermissionSetAssignment WHERE AssigneeId = '005A'/.test(x));
  assert.equal(bySets.length, 2, o2.asked.join('\n'));
  assert.ok(bySets.every((x) => x.includes("AssigneeId = '005A' AND IsActive = true AND PermissionSet.Type != 'Session' AND PermissionSet.HasActivationRequired = false)")), bySets.join('\n'));
  const edit = project(t, [ra('ra', { read: true, edit: true })]);
  const viewOnly = await gora(edit, org({ access: [URA(true, true)], rules: [RRULE('SfUiPrivate__c')], bypass: ['ViewAllRecords'] }));
  assert.match(viewOnly.out[0], /^NEEDS BROWSER ra .* edit true in UserRecordAccess.*the user bypasses it for read \(View All\)/, 'View All does not bypass an edit');
  const modify = await gora(edit, org({ access: [URA(true, true)], rules: [RRULE('SfUiPrivate__c')], bypass: ['ModifyAllRecords'] }));
  assert.match(modify.out[0], /^PASS ra .*bypasses it for read, edit \(Modify All\)/);
  // A no stays final: a FAIL for a true the requirement wants, a PASS for a false it does not.
  const no = await gora(p, org({ access: [URA(false)], rules: [RRULE('SfUiPrivate__c')] }));
  assert.match(no.out[0], /^FAIL ra .*read is false, the requirement says true/);
  const mixed = await gora(edit, org({ access: [URA(true, false)], rules: [RRULE('SfUiPrivate__c')] }));
  assert.match(mixed.out[0], /^FAIL ra .*edit is false, the requirement says true \(/, 'the final no decides; the open yes is not reported as a fail');
  assert.doesNotMatch(mixed.out[0], /read is/);
  // A yes the requirement says is false may be the rule's no: not a FAIL.
  const notWanted = await gora(project(t, [ra('ra', { read: false })]), org({ access: [URA(true)], rules: [RRULE('SfUiPrivate__c')] }));
  assert.match(notWanted.out[0], /^NEEDS BROWSER ra .*read true in UserRecordAccess/);
});

test('recordAccess: under a restriction rule the line names the UI API read for every verb, unless the user bypasses the rule for read', { timeout: 30_000 }, async (t) => {
  for (const [verb, action] of Object.entries({ edit: 'Edit', delete: 'Delete', transfer: 'Change Owner', share: 'Sharing' })) {
    const yes = { HasReadAccess: true, HasEditAccess: true, HasDeleteAccess: true, HasTransferAccess: true, HasAllAccess: true };
    const r = await gora(project(t, [ra('ra', { [verb]: true })]), org({ access: [yes], rules: [RRULE('SfUiPrivate__c')] }));
    assert.ok(r.out[0].includes(`as user-005A@x, read /ui-api/records/a0T000000000000?layoutTypes=Full&modes=View with sf_api as=user after sf_login_as, and open the page only if that read cannot answer (403: no access at all; a record it shows answers read only); for ${verb}, open the record page after sf_login_as and look for its own ${action} action, which a layout can leave out, so a missing one alone is no answer (`), r.out[0]);
  }
  // A user with View All sees the record whatever the rule, so that read settles nothing: the page's own action alone.
  const view = await gora(project(t, [ra('ra', { edit: true })]), org({ access: [URA(true, true)], rules: [RRULE('SfUiPrivate__c')], bypass: ['ViewAllRecords'] }));
  assert.match(view.out[0], /^NEEDS BROWSER ra .*ignores restriction rules: as user-005A@x, for edit, open the record page after sf_login_as and look for its own Edit action/, view.out.join('\n'));
  // With a session-based source beside the rule, a 403 may be the missing session.
  const both = await gora(project(t, [ra('ra', { edit: true })]), org({ access: [URA(true, true)], rules: [RRULE('SfUiPrivate__c')], sessions: ['SfUi_Sess'] }));
  assert.match(both.out[0], /\(403: no access in that session; a record it shows answers read only\); for edit, .*; sf_login_as runs no login flow, so its session may not activate SfUi_Sess: a no read there is not a FAIL \(/, both.out.join('\n'));
});

test('recordAccess: a yes for a user who holds a session-based set or group is NEEDS BROWSER naming it; a no of one the persona does not name stays a FAIL', { timeout: 30_000 }, async (t) => {
  const p = project(t, [ra('ra', { read: true })]);
  const o = org({ access: [URA(true)], sessions: ['SfUi_Sess'] });
  const r = await gora(p, o);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.equal(r.out[0], 'NEEDS BROWSER ra SfUiPrivate__c a0T000000000000 session-based source: valid only in the session that activates it: user-005A@x holds SfUi_Sess, so read true may need that session: as user-005A@x, read /ui-api/records/a0T000000000000?layoutTypes=Full&modes=View with sf_api as=user after sf_login_as, and open the page only if that read cannot answer (403: no access in that session); sf_login_as runs no login flow, so its session may not activate SfUi_Sess: a no read there is not a FAIL (read from UserRecordAccess for user-005A@x; no active restriction or scoping rule on SfUiPrivate__c; session-based SfUi_Sess) (requirement: req ra)');
  assert.ok(o.asked.some((q) => q.includes("FROM PermissionSetAssignment WHERE AssigneeId = '005A' AND IsActive = true AND ")), o.asked.join('\n'));
  assert.match((await gora(p, org({ access: [URA(true)] }))).out[0], /^PASS ra /, 'control: no session-based source');
  assert.match((await gora(p, org({ access: [URA(true)], sessions: ['SfUi_Sess', 'Other_Sess'] }))).out[0], /its session may not activate SfUi_Sess, Other_Sess: a no read there is not a FAIL \(.*; session-based SfUi_Sess, Other_Sess\)/);
  const no = org({ access: [URA(false)], sessions: ['SfUi_Sess'] });
  assert.match((await gora(p, no)).out[0], /^FAIL ra .* read is false, the requirement says true/);
  // URA ignored a session set not activated (11f): a yes the requirement says should not be there stays a FAIL.
  const unexpected = await gora(project(t, [ra('ra', { read: false })]), org({ access: [URA(true)], sessions: ['SfUi_Sess'] }));
  assert.equal(unexpected.code, 1);
  assert.match(unexpected.out[0], /^FAIL ra .* read is true, the requirement says false/, unexpected.out.join('\n'));
});

// URA does not count a session-based source until a session activates it, so its no is not final for a persona that names one.
const raSess = (expect, extra = {}) => ra('ra', expect, { persona: { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe', 'SfUi_Sess'] }, ...extra });
const sessOrg = (o = {}) => org({ sessions: ['SfUi_Sess'], access: [URA(false)], ...o });

test('recordAccess: a no on an expected yes is NEEDS BROWSER when the persona names a session-based set that the user holds', { timeout: 30_000 }, async (t) => {
  const p = project(t, [raSess({ read: true })]);
  const r = await gora(p, sessOrg());
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.equal(r.out[0], 'NEEDS BROWSER ra SfUiPrivate__c a0T000000000000 read false in UserRecordAccess, which does not count the session-based SfUi_Sess until a session activates it: as user-005A@x, read /ui-api/records/a0T000000000000?layoutTypes=Full&modes=View with sf_api as=user after sf_login_as, and open the page only if that read cannot answer (403: no access in that session); sf_login_as runs no login flow, so its session may not activate SfUi_Sess: a no read there is not a FAIL (read from UserRecordAccess for user-005A@x; restriction rules not read, as no access asked is true; session-based SfUi_Sess) (requirement: req ra)');
  // Any other answer keeps its verdict.
  const no = await gora(project(t, [raSess({ read: false })]), sessOrg());
  assert.match(no.out[0], /^PASS ra /, 'an expected no that reads no');
  const extra = await gora(project(t, [raSess({ read: false })]), sessOrg({ access: [URA(true)] }));
  assert.match(extra.out[0], /^FAIL ra .* read is true, the requirement says false/, 'an expected no that reads yes');
  const both = await gora(project(t, [raSess({ read: true, edit: false })]), sessOrg({ access: [URA(false, true)] }));
  assert.match(both.out[0], /^FAIL ra \S+ \S+ edit is true, the requirement says false \(/, 'a FAIL of another verb decides, and the open no is not in it');
  const none = await gora(project(t, [ra('ra', { read: true })]), sessOrg());
  assert.match(none.out[0], /^FAIL ra .* read is false, the requirement says true/, 'one the persona does not name');
});

test('recordAccess: the rule of a no reads no grant of the source, for each verb', { timeout: 30_000 }, async (t) => {
  for (const verb of ['read', 'edit', 'delete', 'transfer', 'share']) {
    const o = sessOrg({ objectRows: false, objectReadable: false });
    const r = await gora(project(t, [raSess({ [verb]: true })]), o);
    assert.match(r.out[0], new RegExp(`^NEEDS BROWSER ra \\S+ \\S+ ${verb} false in UserRecordAccess, which does not count the session-based SfUi_Sess`), verb);
    // The UI API read answers read alone, so any other verb names the page's own action.
    const action = { edit: 'Edit', delete: 'Delete', transfer: 'Change Owner', share: 'Sharing' }[verb];
    assert.equal(r.out[0].includes('/ui-api/records/'), !action, r.out[0]);
    if (action) assert.ok(r.out[0].includes(`: as user-005A@x, for ${verb}, open the record page after sf_login_as and look for its own ${action} action, which a layout can leave out, so a missing one alone is no answer; sf_login_as runs no`), r.out[0]);
    assert.ok(!o.asked.some((q) => /FROM ObjectPermissions|PermissionSetGroup\.Status/.test(q)), o.asked.join('\n'));
  }
});

test('recordAccess: a session-based group has the name of the group in the line, once, beside a yes too', { timeout: 30_000 }, async (t) => {
  const r = await gora(project(t, [raSess({ read: true, edit: true })]), sessOrg({ sessions: [['SfUi_Sess', 'Other_Set_Name']], access: [URA(true)] }));
  assert.match(r.out[0], /^NEEDS BROWSER ra .* holds SfUi_Sess, so read true may need that session; edit false in UserRecordAccess, which does not count the session-based SfUi_Sess until .*; session-based SfUi_Sess\) \(requirement/, r.out.join('\n'));
  assert.doesNotMatch(r.out[0], /Other_Set_Name/);
  assert.match(r.out[0], /\(403: no access in that session\); for edit, open the record page after sf_login_as and look for its own Edit action, which a layout can leave out, so a missing one alone is no answer; /, 'both hints for both verbs');
});

test('recordAccess: the persona names a session-based set with the project namespace and case aside', { timeout: 30_000 }, async (t) => {
  const go = async (name, namespace) => {
    const p = project(t, [raSess({ read: true }, { persona: { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe', name] } })]);
    fs.writeFileSync(path.join(p.dir, 'sfdx-project.json'), JSON.stringify({ namespace, packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
    return (await gora(p, sessOrg())).out[0];
  };
  assert.match(await go('ns__sfui_sess', 'ns'), /^NEEDS BROWSER ra .* the session-based SfUi_Sess until/);
  assert.match(await go('pk__SfUi_Sess', 'ns'), /^ERROR ra .*NO_PERSONA_USER/, 'control: a set of another package');
});

test('recordAccess: a name the user also holds as a regular set is that set, so its no is a FAIL', { timeout: 30_000 }, async (t) => {
  const r = await gora(project(t, [raSess({ read: true })]), sessOrg({ users: [['005A', ['SfUi_Probe', 'SfUi_Sess']]], sessions: [['SfUi_Sess', 'SfUi_Sess']] }));
  assert.match(r.out[0], /^FAIL ra .* read is false, the requirement says true/, r.out.join('\n'));
});

test('recordAccess with timeoutMs: the last read decides before a session-based source hands a no off', { timeout: 30_000 }, async (t) => {
  const p = project(t, [raSess({ read: true }, { timeoutMs: 1000 })]);
  const more = { sleep: async () => {}, now: () => 0 };
  const late = sessOrg({ access: [URA(false), URA(true)] });
  assert.match((await gora(p, late, more)).out[0], /^NEEDS BROWSER ra .* holds SfUi_Sess, so read true may need that session: as /, 'a yes that comes late is the answer');
  const never = sessOrg();
  assert.match((await gora(p, never, more)).out[0], /^NEEDS BROWSER ra .* read false in UserRecordAccess/);
  assert.equal(never.asked.filter((q) => /FROM UserRecordAccess/.test(q)).length, 3);
});

test('recordAccess: a refused rule read is "not read: can apply", and the rules are read once a run', { timeout: 30_000 }, async (t) => {
  const r = await gora(project(t, [ra('ra', { read: true })]), org({ access: [URA(true)], rules: 'fail' }));
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.match(r.out[0], /^NEEDS BROWSER ra .*restriction rules not read \(.*RestrictionRule.*\): can apply\)/);
  const refused = org({ access: [URA(true)], rules: 'fail' });
  const both = await gora(project(t, [ra('a', { read: true }), ra('b', { read: true })]), refused);
  assert.ok(both.out.filter((l) => /^NEEDS BROWSER (a|b) .*restriction rules not read/.test(l)).length === 2, both.out.join('\n'));
  assert.equal(refused.asked.filter((x) => /FROM RestrictionRule/.test(x)).length, 1, 'a refused read is kept for the run, not read again');
  const o = org({ access: [URA(true)], rules: [] });
  const two = await gora(project(t, [ra('a', { read: true }), ra('b', { read: true })]), o);
  assert.equal(two.code, 0, two.out.join('\n'));
  assert.equal(o.asked.filter((x) => /FROM RestrictionRule/.test(x)).length, 1);
  // A stop during the rule read is no answer, not "not read": the run lists the check STOPPED.
  const ac = new AbortController();
  const cut = { ...o.api, call: async (s, p, x) => { if (/RestrictionRule/.test(decodeURIComponent(p))) { assert.equal(x?.signal, ac.signal); ac.abort(); throw new Error('This operation was aborted'); } return o.api.call(s, p, x); } };
  const stopped = await gora(project(t, [ra('ra', { read: true })]), { api: cut }, { signal: ac.signal });
  assert.ok(stopped.out.includes('STOPPED ra (stopped by a signal)'), stopped.out.join('\n'));
  assert.ok(!stopped.out.some((l) => l.startsWith('NEEDS BROWSER ra')), stopped.out.join('\n'));
});

// A paged read's one retry sleeps on mock timers, so no test pays a real second: tick until the run ends.
const ticking = async (t, p) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let over = false;
  p.then(() => { over = true; }, () => { over = true; });
  while (!over) { await new Promise((done) => setImmediate(done)); t.mock.timers.tick(1000); }
  t.mock.timers.reset();
  return p;
};

test('recordAccess: a rule read that fails other than 400 is that check\'s ERROR, not cached; the next check reads again', { timeout: 30_000 }, async (t) => {
  const o = org({ access: [URA(true)], rules: [] });
  let n = 0;
  // Two 503s: the paged read's one retry takes the first.
  const blip = { ...o.api, call: async (s, p, x) => { if (/RestrictionRule/.test(decodeURIComponent(p)) && n++ < 2) throw Object.assign(new Error('Service Unavailable'), { evidence: { status: 503 } }); return o.api.call(s, p, x); } };
  const r = await ticking(t, gora(project(t, [ra('a', { read: true }), ra('b', { read: true })]), { ...o, api: blip }));
  assert.ok(r.out.some((l) => /^ERROR a .*Service Unavailable/.test(l)), r.out.join('\n'));
  assert.ok(!r.out.some((l) => /can apply/.test(l)), r.out.join('\n'));
  assert.match(r.out.find((l) => / b /.test(l)), /^PASS b /, r.out.join('\n'));
  assert.equal(o.asked.filter((x) => /FROM RestrictionRule/.test(x)).length, 1, 'the 503 is not cached: b reads the rules again');
});

test('recordAccess with timeoutMs reads again every 500 ms until the answer matches or the time ends; without it, one read', { timeout: 30_000 }, async (t) => {
  const p = project(t, [ra('ra', { read: true })]);
  const naps = [];
  const sleep = async (ms) => { naps.push(ms); };
  const once = await gora(p, org({ access: [URA(false), URA(true)] }), { sleep });
  assert.equal(once.code, 1, 'control: no timeoutMs, one read');
  assert.deepEqual(naps, []);
  const q = project(t, [ra('ra', { read: true }, { timeoutMs: 1000 })]);
  const late = await gora(q, org({ access: [URA(false), URA(true)] }), { sleep });
  assert.equal(late.code, 0, late.out.join('\n'));
  assert.deepEqual(naps, [500], 'passes on the second read');
  naps.length = 0;
  const o = org({ access: [URA(false)] });
  const never = await gora(q, o, { sleep });
  assert.equal(never.code, 1);
  assert.deepEqual(naps, [500, 500], 'fails when the time ends');
  assert.equal(o.asked.filter((x) => /FROM UserRecordAccess/.test(x)).length, 3);
});

test('recordAccess with timeoutMs and an expected no reads until the time ends, and the last read decides', { timeout: 30_000 }, async (t) => {
  const reads = async (expect, access, extra = { timeoutMs: 1000 }) => {
    const o = org({ access });
    const r = await gora(project(t, [ra('ra', expect, extra)]), o, { sleep: async () => {} });
    return [r.out[0].split(' ')[0], o.asked.filter((x) => /FROM UserRecordAccess/.test(x)).length];
  };
  assert.deepEqual(await reads({ read: false }, [URA(false), URA(true)]), ['FAIL', 3], 'a late share is seen');
  assert.deepEqual(await reads({ read: true, edit: false }, [URA(true), URA(true), URA(true, true)]), ['FAIL', 3], 'one expected no among the verbs is enough');
  assert.deepEqual(await reads({ read: false }, [URA(true), URA(false)]), ['PASS', 3], 'access taken away late');
  assert.deepEqual(await reads({ read: false }, [URA(false)]), ['PASS', 3]);
  assert.deepEqual(await reads({ read: true }, [URA(true)]), ['PASS', 1], 'control: an expected yes stops at the first match');
  assert.deepEqual(await reads({ read: false }, [URA(false), URA(true)], {}), ['PASS', 1], 'control: no timeoutMs, one read');
});

test('recordAccess finds the persona\'s user by set names as other verify lookups do, case aside', { timeout: 30_000 }, async (t) => {
  const c = ra('ra', { read: true }, { persona: { profile: 'Standard Platform User', permissionSets: ['sfui_probe'] } });
  const r = await gora(project(t, [c]), org({ access: [URA(true)] }));
  assert.match(r.out[0], /^PASS ra .*user-005A@x/, r.out.join('\n'));
  const other = await gora(project(t, [{ ...c, persona: { ...c.persona, permissionSets: ['SfUi_Other'] } }]), org({ access: [URA(true)] }));
  assert.match(other.out[0], /^ERROR ra .*NO_PERSONA_USER/, 'control: another set name finds no user');
});

test('verify reads every page of an org query: a persona user on the second page of users is found', { timeout: 30_000 }, async (t) => {
  const o = org({ access: [URA(true)] });
  const call = o.api.call;
  o.api.call = async (s, p) => {
    if (p === '/query/01gNEXT-2000') { o.asked.push(p); return { done: true, records: [{ Id: '005A' }] }; }
    return /FROM User WHERE IsActive/.test(decodeURIComponent(p)) ? { ...(await call(s, p)), done: false, records: [{ Id: '005Z' }], nextRecordsUrl: '/services/data/v60.0/query/01gNEXT-2000' } : call(s, p);
  };
  const r = await gora(project(t, [ra('ra', { read: true })]), o);
  assert.match(r.out[0], /^PASS ra .*user-005A@x/, r.out.join('\n'));
  assert.ok(o.asked.includes('/query/01gNEXT-2000'), 'the next page is asked by its path under the version root');
});

test('verify retries a blip on a later page once, and a second blip is the check\'s ERROR', { timeout: 30_000 }, async (t) => {
  const run = async (blips) => {
    const o = org({ access: [URA(true)] });
    const call = o.api.call;
    let asks = 0;
    o.api.call = async (s, p) => {
      if (p === '/query/01gNEXT-2000') { if (asks++ < blips) throw new SfUiError('API_ERROR', 'GET /query answered 503', { status: 503 }); return { done: true, records: [{ Id: '005A' }] }; }
      return /FROM User WHERE IsActive/.test(decodeURIComponent(p)) ? { ...(await call(s, p)), done: false, records: [{ Id: '005Z' }], nextRecordsUrl: '/services/data/v60.0/query/01gNEXT-2000' } : call(s, p);
    };
    return { out: (await ticking(t, gora(project(t, [ra('ra', { read: true })]), o))).out, asks };
  };
  const once = await run(1);
  assert.match(once.out[0], /^PASS ra .*user-005A@x/, once.out.join('\n'));
  assert.equal(once.asks, 2, 'page 2 is asked again after its blip');
  const twice = await run(2);
  assert.match(twice.out[0], /^ERROR ra .*answered 503/, twice.out.join('\n'));
  assert.equal(twice.asks, 2, 'one retry, not more');
});

test('recordAccess pairs the persona\'s sets with the user\'s one to one, the project namespace aside', { timeout: 30_000 }, async (t) => {
  const run1 = async (sets, held) => {
    const p = project(t, [ra('ra', { read: true }, { persona: { profile: 'Standard Platform User', permissionSets: sets } })]);
    fs.writeFileSync(path.join(p.dir, 'sfdx-project.json'), JSON.stringify({ namespace: 'ns', packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
    return (await gora(p, org({ users: [['005A', held]], access: [URA(true)] }))).out[0];
  };
  assert.match(await run1(['SfUi_Probe'], ['ns__SfUi_Probe']), /^PASS ra .*user-005A@x/, 'a namespaced assignment is the set the persona names');
  assert.match(await run1(['SfUi_Probe'], ['pkg__SfUi_Probe']), /^ERROR ra .*NO_PERSONA_USER/, 'control: another package\'s set is not');
  assert.match(await run1(['SfUi_Probe', 'ns__SfUi_Probe'], ['ns__SfUi_Probe']), /^ERROR ra .*NO_PERSONA_USER/, 'one assignment cannot answer for two names');
  assert.match(await run1(['SfUi_Probe', 'ns__SfUi_Probe'], ['ns__SfUi_Probe', 'SfUi_Probe']), /^PASS ra /, 'two names, two assignments');
});

test('recordAccess checks with timeoutMs wait at the same time, and each keeps its own line in the order given', { timeout: 30_000 }, async (t) => {
  const p = project(t, [ra('r1', { read: false }, { timeoutMs: 2000 }), ra('r2', { read: false }), ra('r3', { read: false }, { timeoutMs: 1000 }), ra('r4', { read: true }, { timeoutMs: 1000 })]);
  let [waiting, most] = [0, 0];
  const sleep = async () => { waiting += 1; most = Math.max(most, waiting); await new Promise((r) => { setTimeout(r, 20); }); waiting -= 1; };
  const r = await gora(p, org({ access: [URA(false)] }), { sleep });
  assert.equal(most, 3, 'the three that wait');
  assert.deepEqual(r.out.slice(0, 4).map((l) => l.split(' ').slice(0, 2).join(' ')), ['PASS r1', 'PASS r2', 'PASS r3', 'FAIL r4'], r.out.join('\n'));
});

test('one failed read that waiting recordAccess checks share is read again once before it fails them', { timeout: 30_000 }, async (t) => {
  const go = async (fails) => {
    const o = org({ access: [URA(true)] });
    const call = async (s, p, x) => { if (p.startsWith('/sobjects/') && fails-- > 0) throw Object.assign(new Error('Service Unavailable'), { evidence: { status: 503 } }); return o.api.call(s, p, x); };
    const r = await ticking(t, gora(project(t, ['a', 'b', 'c'].map((id) => ra(id, { read: true }, { timeoutMs: 1000 }))), { ...o, api: { ...o.api, call } }));
    return r.out.slice(0, 3).map((l) => l.split(' ')[0]);
  };
  assert.deepEqual(await go(1), ['PASS', 'PASS', 'PASS']);
  assert.deepEqual(await go(2), ['ERROR', 'ERROR', 'ERROR'], 'control: a read that fails again');
});

test('recordAccess stops reading when the clock passes timeoutMs, though naps are left', { timeout: 30_000 }, async (t) => {
  const q = project(t, [ra('ra', { read: true }, { timeoutMs: 1000 })]);
  // Each nap and its slow read take 1500 ms of the clock: the second read is past the time.
  let clock = 0;
  const o = org({ access: [URA(false)] });
  const r = await gora(q, o, { sleep: async (ms) => { clock += ms + 1000; }, now: () => clock });
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.equal(o.asked.filter((x) => /FROM UserRecordAccess/.test(x)).length, 2);
});

test('recordAccess stopped while it waits gives no answer and is listed STOPPED; a stop after the time ended keeps the FAIL', { timeout: 30_000 }, async (t) => {
  const stopIn = () => { const ac = new AbortController(); return { signal: ac.signal, sleep: async () => { ac.abort(); } }; };
  const q = project(t, [ra('ra', { read: true }, { timeoutMs: 1000 })]);
  const r = await gora(q, org({ access: [URA(false)] }), stopIn());
  assert.ok(r.out.includes('STOPPED ra (stopped by a signal)'), r.out.join('\n'));
  assert.ok(!r.out.some((l) => l.startsWith('FAIL ra')), r.out.join('\n'));
  const late = await gora(q, org({ access: [URA(false), URA(true)] }), stopIn());
  assert.match(late.out[0], /^PASS ra /, 'control: the read after the stop answers');
  const once = await gora(project(t, [ra('ra', { read: true })]), org({ access: [URA(false)] }), stopIn());
  assert.match(once.out[0], /^FAIL ra /, 'control: with no time left the one read is the answer');
});

test('a recordAccess check covers its own object\'s changed sharing rule; any other sharing or object file stays not checkable yet', { timeout: 30_000 }, async (t) => {
  const p = project(t, [ra('ra', { read: true }, { covers: [SHARE, 'sharingRules/Case'] })]);
  const git = gitOf([`${D}${SHARE}.sharingRules-meta.xml`, `${D}sharingRules/Case.sharingRules-meta.xml`, `${D}sharingRules/Account.sharingRules-meta.xml`, `${D}objects/SfUiPrivate__c/SfUiPrivate__c.object-meta.xml`, `${D}objects/SfUiPrivate__c/listViews/All.listView-meta.xml`]);
  const plan = await run(['verify', '--plan', '--checks', p.file, '--since', 'main'], { git });
  assert.equal(plan.code, 0);
  assert.deepEqual(plan.out.slice(1, 3), ['not checkable yet: sharingRules/Case, sharingRules/Account, objects/SfUiPrivate__c/SfUiPrivate__c, objects/SfUiPrivate__c/listViews/All', `${SHARE} ra`], plan.out.join('\n'));
  assert.ok(plan.out.includes('NOTE ra: covers sharingRules/Case, which it does not read, so it covers nothing'), plan.out.join('\n'));
});

// The fixture's sharing rule, and a readMetadata answer that holds a SharingRules body, as the org sends it.
const PRIVATE_RULES = fs.readFileSync(path.join(__dirname, 'fixture', D, `${SHARE}.sharingRules-meta.xml`), 'utf8');
const PRIVATE_OBJECT = fs.readFileSync(path.join(__dirname, 'fixture', D, 'objects/SfUiPrivate__c/SfUiPrivate__c.object-meta.xml'), 'utf8');
const soapRules = (xml) => async (s, body) => {
  assert.match(body, /<met:type>SharingRules<\/met:type><met:fullNames>SfUiPrivate__c<\/met:fullNames>/);
  return `<soapenv:Envelope><soapenv:Body><readMetadataResponse><result><records xsi:type="SharingRules"><fullName>SfUiPrivate__c</fullName>${xml.match(/<SharingRules[^>]*>([\s\S]*)<\/SharingRules>/)[1]}</records></result></readMetadataResponse></soapenv:Body></soapenv:Envelope>`;
};
// A recordAccess run under --since where the branch holds these sharing files, against an org holding orgRules and models.
async function sharedRun(t, branch, { orgRules = PRIVATE_RULES, models, soap = soapRules(orgRules), wrap = (o) => o, signal, ...more } = {}) {
  const p = project(t, [ra('ra', { read: true }, { covers: [SHARE, 'objects/SfUiPrivate__c/SfUiPrivate__c'] })]);
  for (const [rel, text] of Object.entries(branch)) put(p, rel, text);
  const git = gitOf(Object.keys(branch).map((rel) => `${D}${rel}`));
  return run(['verify', '--org', 'x', '--checks', p.file, '--since', 'main'], { git, api: wrap(org({ access: [URA(true)], models, ...more }).api), soap, signal });
}
const RULE_FILE = `${SHARE}.sharingRules-meta.xml`;
const OBJECT_FILE = 'objects/SfUiPrivate__c/SfUiPrivate__c.object-meta.xml';
// An item given with no since is no change, so its text does not say which side is behind.
const APART = (k) => `${k}: the project and the org differ: retrieve or deploy, then run again`;
const DIFFERS = (k) => `ERROR ra SfUiPrivate__c ${k} on the branch differs from the org: deploy the sharing change, then run again`;

test('recordAccess with a changed sharing rule answers when the org holds the same rules, and is an ERROR while it differs', { timeout: 30_000 }, async (t) => {
  const same = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES });
  assert.match(same.out.find((l) => /^(PASS|FAIL|ERROR) ra /.test(l)), /^PASS ra SfUiPrivate__c .*\[verified\]$/, same.out.join('\n'));
  assert.equal(same.code, 0);
  // The org still shares Read where the branch shares Edit: no answer about the old sharing.
  const edit = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES.replace('<accessLevel>Read<', '<accessLevel>Edit<') });
  assert.ok(edit.out.some((l) => l.startsWith(DIFFERS(SHARE))), edit.out.join('\n'));
  assert.ok(!edit.out.some((l) => l.startsWith('PASS ra')), edit.out.join('\n'));
  assert.notEqual(edit.code, 0);
  // Who it shares to and its criteria decide too; a rule's label does not.
  const group = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES.replace('<allInternalUsers></allInternalUsers>', '<group>Probe</group>') });
  assert.ok(group.out.some((l) => l.startsWith(DIFFERS(SHARE))), group.out.join('\n'));
  const crit = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES.replace('<value>True<', '<value>False<') });
  assert.ok(crit.out.some((l) => l.startsWith(DIFFERS(SHARE))), crit.out.join('\n'));
  const label = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES.replace('<label>SF UI Private Shared<', '<label>Renamed<') });
  assert.match(label.out.find((l) => /^(PASS|FAIL|ERROR) ra /.test(l)), /^PASS ra /, label.out.join('\n'));
  // A rule the org lacks, or a read that fails, is never a match.
  const none = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES }, { soap: async () => '<soapenv:Envelope><soapenv:Body><readMetadataResponse><result><records><fullName>SfUiPrivate__c</fullName></records></result></readMetadataResponse></soapenv:Body></soapenv:Envelope>' });
  assert.ok(none.out.some((l) => l.startsWith(DIFFERS(SHARE))), none.out.join('\n'));
  const down = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES }, { soap: async () => { throw new Error('SOAP 500: down'); } });
  assert.ok(down.out.some((l) => l.startsWith('ERROR ra SfUiPrivate__c SOAP 500: down')), down.out.join('\n'));
});

test('recordAccess on a sharing rule given in items is an ERROR while the org holds other sharing, with no --since', { timeout: 30_000 }, async (t) => {
  const go = async (rules, more = []) => {
    const p = project(t, [ra('ra', { read: true }, { covers: [SHARE] })]);
    if (rules) put(p, RULE_FILE, rules);
    const map = path.join(p.dir, 'map.json');
    fs.writeFileSync(map, JSON.stringify([SHARE]));
    return run(['verify', '--org', 'x', '--checks', p.file, '--items', map, ...more], { api: org({ access: [URA(true)] }).api, soap: soapRules(PRIVATE_RULES) });
  };
  const other = await go(PRIVATE_RULES.replace('<accessLevel>Read<', '<accessLevel>Edit<'));
  assert.ok(other.out[0].startsWith(`ERROR ra SfUiPrivate__c ${APART(SHARE)} (`) && other.code === 1, other.out.join('\n'));
  // A rule that only the org holds may be one the project never retrieved: no advice to delete it.
  const fewer = await go('<SharingRules></SharingRules>');
  assert.ok(fewer.out[0].startsWith(`ERROR ra SfUiPrivate__c ${APART(SHARE)} (`), fewer.out.join('\n'));
  // The project holds no file of it, so there is nothing to compare.
  const none = await go(null);
  assert.ok(none.out[0].startsWith('PASS ra ') && none.code === 0, none.out.join('\n'));
  const same = await go(PRIVATE_RULES);
  assert.ok(same.out[0].startsWith('PASS ra ') && same.code === 0, same.out.join('\n'));
});

test('recordAccess: a sharing rules file with only whitespace inside holds no rules, as an org with none does', { timeout: 30_000 }, async (t) => {
  const none = soapRules('<SharingRules></SharingRules>');
  const blank = await sharedRun(t, { [RULE_FILE]: '<SharingRules xmlns="http://soap.sforce.com/2006/04/metadata">\n    \n</SharingRules>' }, { soap: none });
  assert.match(blank.out.find((l) => /^(PASS|FAIL|ERROR) ra /.test(l)), /^PASS ra /, blank.out.join('\n'));
  const rule = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES }, { soap: none });
  assert.ok(rule.out.some((l) => l.startsWith(DIFFERS(SHARE))), `control: a rule the org lacks differs\n${rule.out.join('\n')}`);
});

test('recordAccess sharing: each key the branch rule sets must hold its value in the org; a key only the org sets, or an empty one, is no difference', { timeout: 30_000 }, async (t) => {
  const verdict = (r) => r.out.find((l) => /^(PASS|FAIL|ERROR) ra /.test(l));
  // The org sends a nil booleanFilter and a key a newer API version adds; the branch leaves both out, or sets the filter empty.
  const orgMore = PRIVATE_RULES.replace('<accessLevel>', '<booleanFilter xsi:nil="true"/><newerKey>x</newerKey><accessLevel>');
  const more = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES }, { orgRules: orgMore });
  assert.match(verdict(more), /^PASS ra /, more.out.join('\n'));
  const emptyFilter = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES.replace('<accessLevel>', '<booleanFilter></booleanFilter><accessLevel>') });
  assert.match(verdict(emptyFilter), /^PASS ra /, emptyFilter.out.join('\n'));
  // A key the branch sets empty sets nothing, though the org holds a value for it.
  const orgFilter = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES.replace('<accessLevel>', '<booleanFilter></booleanFilter><accessLevel>') }, { orgRules: PRIVATE_RULES.replace('<accessLevel>', '<booleanFilter>1</booleanFilter><accessLevel>') });
  assert.match(verdict(orgFilter), /^PASS ra /, orgFilter.out.join('\n'));
  // A rule element with only whitespace inside is no rule.
  const blankRule = await sharedRun(t, { [RULE_FILE]: '<SharingRules><sharingCriteriaRules>\n  </sharingCriteriaRules></SharingRules>' }, { soap: soapRules('<SharingRules></SharingRules>') });
  assert.match(verdict(blankRule), /^PASS ra /, blankRule.out.join('\n'));
  // A key the branch sets that the org holds nil, or another value of, still differs.
  const filter = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES.replace('<accessLevel>', '<booleanFilter>1</booleanFilter><accessLevel>') }, { orgRules: orgMore });
  assert.ok(filter.out.some((l) => l.startsWith(DIFFERS(SHARE))), filter.out.join('\n'));
  // An all-empty sharedTo still says who: all internal users, either spelling, is not a group.
  const group = PRIVATE_RULES.replace('<allInternalUsers></allInternalUsers>', '<group>Probe</group>');
  for (const spell of ['<allInternalUsers></allInternalUsers>', '<allInternalUsers/>']) {
    const r = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES.replace('<allInternalUsers></allInternalUsers>', spell) }, { orgRules: group });
    assert.ok(r.out.some((l) => l.startsWith(DIFFERS(SHARE))), `${spell}\n${r.out.join('\n')}`);
  }
  // The rule names must be the same on both sides: a renamed rule differs.
  const renamed = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES.replace('<fullName>SfUi_Private_Shared<', '<fullName>SfUi_Renamed<') });
  assert.ok(renamed.out.some((l) => l.startsWith(DIFFERS(SHARE))), renamed.out.join('\n'));
});

test('recordAccess sharing: a rule only the org holds is named, as a deploy never removes it', { timeout: 30_000 }, async (t) => {
  const old = '<sharingOwnerRules><fullName>SfUi_Old</fullName><accessLevel>Read</accessLevel></sharingOwnerRules>';
  const extra = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES }, { orgRules: PRIVATE_RULES.replace('</SharingRules>', `${old}</SharingRules>`) });
  const line = `ERROR ra SfUiPrivate__c ${SHARE}: the org holds SfUi_Old, which the branch file lacks: a destructive deploy removes it, then run again`;
  assert.ok(extra.out.some((l) => l.startsWith(line)), extra.out.join('\n'));
  // With a changed rule as well, both are said.
  const both = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES.replace('<accessLevel>Read<', '<accessLevel>Edit<') }, { orgRules: PRIVATE_RULES.replace('</SharingRules>', `${old}</SharingRules>`) });
  assert.ok(both.out.some((l) => l.startsWith(`${DIFFERS(SHARE)}; ${SHARE}: the org holds SfUi_Old`)), both.out.join('\n'));
});

test('recordAccess sharing: the org reads carry the run\'s signal, and a stop during one lists the check STOPPED', { timeout: 30_000 }, async (t) => {
  // The SOAP read gets the signal, stops the run and rejects as a cut-short fetch does.
  const ac = new AbortController();
  const soap = async (s, body, o) => { assert.equal(o?.signal, ac.signal); ac.abort(); throw new Error('This operation was aborted'); };
  const r = await sharedRun(t, { [RULE_FILE]: PRIVATE_RULES }, { soap, signal: ac.signal });
  assert.ok(r.out.includes('STOPPED ra (stopped by a signal)'), r.out.join('\n'));
  assert.ok(!r.out.some((l) => l.startsWith('ERROR ra')), r.out.join('\n'));
  // The describe and EntityDefinition reads get it too.
  const go = new AbortController();
  const seen = [];
  const wrap = (api) => ({ ...api, call: (s, p, o) => { if (!/UserRecordAccess|User|PermissionSet|SfUiPrivate__c WHERE/.test(decodeURIComponent(p))) seen.push([p.split('?')[0], o?.signal === go.signal]); return api.call(s, p, o); } });
  const models = await sharedRun(t, { [OBJECT_FILE]: PRIVATE_OBJECT }, { wrap, signal: go.signal });
  assert.match(models.out[1], /^PASS ra /, models.out.join('\n'));
  assert.deepEqual(seen, [['/sobjects/SfUiPrivate__c/describe', true], ['/query', true], ['/tooling/query', true]], 'the restriction rule read last');
});

test('recordAccess sharing: checks covering one key read it once a run', { timeout: 30_000 }, async (t) => {
  const both = [SHARE, 'objects/SfUiPrivate__c/SfUiPrivate__c'];
  const p = project(t, ['ra', 'rb'].map((id) => ra(id, { read: true }, { covers: both })));
  for (const rel of [RULE_FILE, OBJECT_FILE]) put(p, rel, rel === RULE_FILE ? PRIVATE_RULES : PRIVATE_OBJECT);
  let reads = 0;
  const soap = soapRules(PRIVATE_RULES);
  const o = org({ access: [URA(true)] });
  const r = await run(['verify', '--org', 'x', '--checks', p.file, '--since', 'main'], { git: gitOf([RULE_FILE, OBJECT_FILE].map((rel) => `${D}${rel}`)), api: o.api, soap: (...a) => { reads += 1; return soap(...a); } });
  assert.deepEqual(r.out.filter((l) => /^(PASS|FAIL|ERROR) r[ab] /.test(l)).map((l) => l.split(' ').slice(0, 2).join(' ')), ['PASS ra', 'PASS rb'], r.out.join('\n'));
  assert.equal(reads, 1);
  assert.equal(o.asked.filter((q) => /FROM EntityDefinition/.test(q)).length, 1);
  // A failed read is not kept: the next check reads again.
  let calls = 0;
  const flaky = async (...a) => { calls += 1; if (calls === 1) throw new Error('SOAP 500: down'); return soap(...a); };
  const again = await run(['verify', '--org', 'x', '--checks', p.file, '--since', 'main'], { git: gitOf([`${D}${RULE_FILE}`]), api: org({ access: [URA(true)] }).api, soap: flaky });
  assert.deepEqual(again.out.filter((l) => /^(PASS|FAIL|ERROR) r[ab] /.test(l)).map((l) => l.split(' ').slice(0, 2).join(' ')), ['ERROR ra', 'PASS rb'], again.out.join('\n'));
});

test('recordAccess with a changed object file compares only its sharing models with the org', { timeout: 30_000 }, async (t) => {
  const label = await sharedRun(t, { [OBJECT_FILE]: PRIVATE_OBJECT.replace('<label>SF UI Private<', '<label>Renamed<') });
  assert.match(label.out.find((l) => /^(PASS|FAIL|ERROR) ra /.test(l)), /^PASS ra SfUiPrivate__c .*\[verified\]$/, label.out.join('\n'));
  const internal = await sharedRun(t, { [OBJECT_FILE]: PRIVATE_OBJECT }, { models: ['ReadWrite', 'Private'] });
  assert.ok(internal.out.some((l) => l.startsWith(DIFFERS('objects/SfUiPrivate__c/SfUiPrivate__c'))), internal.out.join('\n'));
  const external = await sharedRun(t, { [OBJECT_FILE]: PRIVATE_OBJECT }, { models: ['Private', 'Read'] });
  assert.ok(external.out.some((l) => l.startsWith(DIFFERS('objects/SfUiPrivate__c/SfUiPrivate__c'))), external.out.join('\n'));
  // A file that sets no sharing model makes no claim about it.
  const bare = await sharedRun(t, { [OBJECT_FILE]: '<CustomObject><label>X</label></CustomObject>' }, { models: ['ReadWrite', 'Read'] });
  assert.match(bare.out.find((l) => /^(PASS|FAIL|ERROR) ra /.test(l)), /^PASS ra /, bare.out.join('\n'));
});

test('recordAccess sharing: the object\'s models are read by the describe\'s qualified name; no EntityDefinition row is its own ERROR', { timeout: 30_000 }, async (t) => {
  // In a namespaced org the describe names ns__SfUiPrivate__c, and only that name has a row.
  const ns = await sharedRun(t, { [OBJECT_FILE]: PRIVATE_OBJECT }, { objectName: 'ns__SfUiPrivate__c' });
  assert.match(ns.out.find((l) => /^(PASS|FAIL|ERROR) ra /.test(l)), /^PASS ra /, ns.out.join('\n'));
  const none = await sharedRun(t, { [OBJECT_FILE]: PRIVATE_OBJECT }, { entity: 'Other__c' });
  assert.ok(none.out.some((l) => l.startsWith('ERROR ra SfUiPrivate__c EntityDefinition has no row for SfUiPrivate__c, so its sharing models cannot be compared')), none.out.join('\n'));
  const gone = await sharedRun(t, { [OBJECT_FILE]: PRIVATE_OBJECT }, { describe404: true });
  assert.ok(gone.out.some((l) => l.startsWith('ERROR ra SfUiPrivate__c no object SfUiPrivate__c in the org, so its sharing models cannot be compared: deploy it, then run again')), gone.out.join('\n'));
});

// Runs three checks, then answers the report with componentFailures built from the line of the broken act.
async function compileRun(t, failures) {
  const { file } = project(t, [rec('count-rule', [RULE]), apex('fine'), apex('broken', { act: 'Integer x = 1;\nreturn Nope.call(); // BROKEN\n' })]);
  let src = '';
  const sf = async (args, { cwd }) => {
    if (args[2] === 'validate') { src = fs.readFileSync(path.join(cwd, D, 'classes/SfTesterVerifyTest.cls'), 'utf8'); return OK_ENVELOPE; }
    const at = src.split('\n').findIndex((l) => l.includes('// BROKEN')) + 1;
    return JSON.stringify({ status: 1, result: { status: 'Failed', details: { componentFailures: failures(at) } } });
  };
  return run(['verify', '--org', 'o', '--checks', file], { sf });
}

test('a compile failure in another component is never blamed on an act, even on a line inside one', { timeout: 30_000 }, async (t) => {
  const r = await compileRun(t, (at) => [{ fullName: 'OrderController', componentType: 'ApexClass', lineNumber: at, problem: 'Nope in a carried class' }]);
  assert.equal(r.out.filter((l) => /^ERROR \S+ .*OrderController: Nope in a carried class/.test(l)).length, 6, r.out.join('\n'));
  assert.ok(!r.out.some((l) => /did not compile because of check/.test(l)), r.out.join('\n'));
});

test('two compile errors in one act, or one with only a (line:col) in its text, still name that act', { timeout: 30_000 }, async (t) => {
  const two = await compileRun(t, (at) => [{ fullName: 'SfTesterVerifyTest', lineNumber: at, problem: 'First' }, { fullName: 'SfTesterVerifyTest', lineNumber: at, problem: 'Second' }]);
  assert.ok(two.out.some((l) => /^ERROR broken returns pong .*First; SfTesterVerifyTest: Second/.test(l)), two.out.join('\n'));
  assert.equal(two.out.filter((l) => /^ERROR (count-rule|fine) .*did not compile because of check broken$/.test(l.replace(/ \(requirement.*/, ''))).length, 4, two.out.join('\n'));
  const text = await compileRun(t, (at) => [{ fullName: 'SfTesterVerifyTest', problem: `Variable does not exist: Nope (${at}:5)` }]);
  assert.ok(text.out.some((l) => /^ERROR broken returns pong .*Variable does not exist: Nope/.test(l)), text.out.join('\n'));
  assert.ok(text.out.some((l) => /^ERROR fine returns pong .*did not compile because of check broken/.test(l)), text.out.join('\n'));
});

test('an act line range is recorded while the class is built, even when an act holds a line that looks like another act header', () => {
  const header = '    static Object act_c1(Map<String,Object> input) {';
  const { apex: src, acts } = verify.generate([apex('a', { act: `${header}\nreturn 1;` }), apex('b', { act: 'Integer x = 1;\nreturn x;' })]);
  const lines = src.split('\n');
  const real = (n) => lines.lastIndexOf(`    static Object act_c${n}(Map<String,Object> input) {`) + 1;
  assert.deepEqual(acts, [{ check: 'a', from: real(0), to: real(0) + 3 }, { check: 'b', from: real(1), to: real(1) + 3 }]);
  assert.equal(lines[acts[1].from - 1], header);
  assert.equal(lines[acts[1].to - 1], '    }', 'the range ends on the closing brace');
});

test('the generated classAccess check yields only to a user check that runs, in a run and in --plan', { timeout: 30_000 }, async (t) => {
  const p = project(t, [apex('probe-ping'), klass('mine')]);
  put(p, 'classes/SfUiProbeController.cls', 'public class SfUiProbeController { @AuraEnabled public static String ping(Id i) { return null; } }');
  const sf = async (a) => (a[2] === 'validate' ? OK_ENVELOPE : REPORT_OF(['c0_0', 'c0_1'], {}));
  const api = () => org({ apexClass: CLS, grantedBy: ['0PSnamed'] }).api;
  const only = await run(['verify', '--org', 'x', '--checks', p.file, '--only', 'probe-ping'], { api: api(), sf });
  assert.ok(only.out.some((l) => /^PASS probe-ping\/classAccess SfUiProbeController/.test(l)), only.out.join('\n'));
  const plan = await run(['verify', '--checks', p.file, '--plan', '--only', 'probe-ping']);
  assert.ok(plan.out.includes('would run: probe-ping, probe-ping/classAccess SfUiProbeController'), plan.out.join('\n'));
  const all = await run(['verify', '--org', 'x', '--checks', p.file], { api: api(), sf });
  assert.ok(!all.out.some((l) => /probe-ping\/classAccess/.test(l)), 'both selected: the user check stands in');
});

test('the classAccess dedupe compares class names in any case', { timeout: 30_000 }, async (t) => {
  const p = project(t, [apex('probe-ping'), klass('mine', { class: 'sfUiProbeController' })]);
  put(p, 'classes/SfUiProbeController.cls', 'public class SfUiProbeController { @AuraEnabled public static String ping(Id i) { return null; } }');
  const plan = await run(['verify', '--checks', p.file, '--plan']);
  assert.equal(plan.out.at(-1), 'would run: probe-ping, mine', plan.out.join('\n'));
});

test('a slash in any check id, or in a record or apex case name, is BAD_CHECK', () => {
  for (const c of [rec('a/classAccess', [F_X]), page('a/classes', [F_Y]), apex('a/classAccess'), klass('a/b')]) assert.match(verify.badChecks({ checks: [c] })[0], /: an id cannot hold a slash/, c.kind);
  const r = rec('r', [F_X]);
  r.cases[0].name = 'y/z';
  assert.match(verify.badChecks({ checks: [r] })[0], /^r: case "y\/z": a case name cannot hold a slash/);
});

test('a classes/ cover key must end in a plain API name, so no pattern text reaches a RegExp', () => {
  for (const key of ['classes/Foo(Bar', 'classes/Foo.Bar', 'classes/']) assert.match(verify.badChecks({ checks: [apex('a', { covers: [key] })] })[0], /^a: .*plain API name/, key);
  assert.match(verify.badChecks({ checks: [klass('k', { covers: ['classes/Foo*'] })] })[0], /plain API name/);
  assert.deepEqual(verify.badChecks({ checks: [apex('a', { covers: ['classes/sub/ns__Foo_1'] })] }), []);
});

test('a covered class in a subfolder still gets its generated classAccess check', { timeout: 30_000 }, async (t) => {
  const p = project(t, [apex('probe-ping')]);
  put(p, 'classes/controllers/SfUiProbeController.cls', 'public class SfUiProbeController { @AuraEnabled public static String ping(Id i) { return null; } }');
  const plan = await run(['verify', '--checks', p.file, '--plan']);
  assert.equal(plan.out.at(-1), 'would run: probe-ping, probe-ping/classAccess SfUiProbeController', plan.out.join('\n'));
});

test('--plan carries classes only for a runnable record or apex check, leaves out deleted ones, and lists no generated check for a check that will not run', { timeout: 30_000 }, async (t) => {
  const AURA = 'public class SfUiProbeController { @AuraEnabled public static String ping(Id i) { return null; } }';
  const files = [`${D}classes/SfUiProbeController.cls`, `${D}classes/Gone.cls`];
  const plan = async (checks) => { const p = project(t, checks); put(p, 'classes/SfUiProbeController.cls', AURA); return (await run(['verify', '--checks', p.file, '--plan', '--since', 'main'], { git: gitOf(files) })).out; };
  // Only a classAccess check: the run never calls runRecords, so nothing is carried.
  assert.ok(!(await plan([klass('k')])).some((l) => l.startsWith('would carry')));
  // An apex check carries the live class and not the deleted one.
  assert.ok((await plan([apex('probe-ping')])).includes('would carry: SfUiProbeController'));
  // An apex check that covers a deleted class FAILs as deleted: no generated check, no carry.
  const gone = await plan([apex('probe-ping', { covers: ['classes/SfUiProbeController', 'classes/Gone'] })]);
  assert.ok(gone.includes('would run: probe-ping'), gone.join('\n'));
  assert.ok(!gone.some((l) => l.startsWith('would carry')), gone.join('\n'));
});

test('a changed class no check covers and no test names is carried all the same: a covered class may call it', { timeout: 30_000 }, async (t) => {
  const p = project(t, [apex('probe-ping')]);
  put(p, 'classes/SfUiProbeController.cls', 'public class SfUiProbeController { @AuraEnabled public static String ping(Id i) { return Helper.same(); } }');
  put(p, 'classes/Helper.cls', 'public class Helper { public static String same() { return null; } }');
  const files = [`${D}classes/SfUiProbeController.cls`, `${D}classes/Helper.cls`];
  const plan = await run(['verify', '--checks', p.file, '--plan', '--since', 'main'], { git: gitOf(files) });
  assert.ok(plan.out.includes('would carry: SfUiProbeController, Helper'), plan.out.join('\n'));
  assert.ok(!plan.out.some((l) => /left out of the validate/.test(l)), plan.out.join('\n'));
});

test('the scan for tests that name a changed class walks the classes folder as often for one class as for many, and reads no class when none changed', { timeout: 30_000 }, async (t) => {
  const p = project(t, [apex('probe-ping'), rec('count-rule', [RULE])]);
  touch(p.dir, [`${D}${RULE}.validationRule-meta.xml`]);
  put(p, 'classes/SfUiProbeController.cls', 'public class SfUiProbeController { @AuraEnabled public static String ping(Id i) { return null; } }');
  put(p, 'classes/sub/PingTest.cls', '@IsTest private class PingTest { @IsTest static void t() { sfuiprobecontroller.ping(null); } }');
  put(p, 'classes/ProseTest.cls', '@IsTest private class ProseTest { /* SfUiProbeController */ }');
  for (let i = 0; i < 20; i++) put(p, `classes/Other${i}.cls`, `public class Other${i} {}`);
  const real = { readdirSync: fs.readdirSync, readFileSync: fs.readFileSync };
  let walks, reads, homes;
  t.mock.method(fs, 'readdirSync', (d, ...o) => { if (String(d).endsWith('/classes') && o.length) walks += 1; if (d === os.homedir()) homes += 1; return real.readdirSync(d, ...o); });
  t.mock.method(fs, 'readFileSync', (f, ...o) => { if (/\/Other\d+\.cls$/.test(String(f))) reads += 1; return real.readFileSync(f, ...o); });
  const plan = async (files) => { walks = reads = homes = 0; return (await run(['verify', '--checks', p.file, '--plan', '--since', 'main'], { git: gitOf(files) })).out; };
  const none = await plan([`${D}${RULE}.validationRule-meta.xml`]);
  assert.ok(none.some((l) => l.startsWith('would run: count-rule')) && !none.some((l) => l.startsWith('would carry')), none.join('\n'));
  assert.deepEqual([reads, walks], [0, 0], 'no class changed, so none is read and the folder is not walked');
  const quiet = homes;
  const one = await plan([`${D}classes/SfUiProbeController.cls`]);
  assert.ok(one.includes('would carry: SfUiProbeController, PingTest'), one.join('\n'));
  assert.equal(reads, 20, 'every class is read once');
  const [walksOfOne, homesOfOne] = [walks, homes];
  // Two walks: what the diff changed, and what the run carries, looked up afresh.
  assert.deepEqual([walksOfOne, homesOfOne - quiet], [2, 3], 'walks of the folder and reads of the home folder for 23 classes');
  const many = await plan(['SfUiProbeController', ...Array.from({ length: 20 }, (_, i) => `Other${i}`)].map((n) => `${D}classes/${n}.cls`));
  assert.ok(many.some((l) => l.startsWith('would carry: SfUiProbeController, Other0,')), many.join('\n'));
  assert.equal(walks, walksOfOne, 'twenty more changed classes walk the folder no more often');
});

test('a class that moves while the run waits on the org is found in its new folder', { timeout: 30_000 }, (t) => {
  const p = project(t, []);
  put(p, 'classes/Foo.cls', 'public class Foo {}');
  put(p, 'classes/Gone.cls', 'public class Gone {}');
  const proj = { root: p.dir, dirs: ['force-app'] };
  const at = (rel) => path.join(p.dir, D, 'classes', rel);
  assert.deepEqual(['Foo', 'Gone'].map((n) => verify.classFile(proj, n, '.cls')), [at('Foo.cls'), at('Gone.cls')]);
  fs.mkdirSync(at('svc'));
  fs.renameSync(at('Foo.cls'), at('svc/Foo.cls'));
  fs.rmSync(at('Gone.cls'));
  assert.deepEqual(['Foo', 'Gone'].map((n) => verify.classFile(proj, n, '.cls')), [at('svc/Foo.cls'), null]);
});

test('a class that comes to the branch while the run waits on the org is found, and one that no folder holds is not looked for again at once', { timeout: 30_000 }, (t) => {
  const p = project(t, []);
  put(p, 'classes/Foo.cls', 'public class Foo {}');
  const proj = { root: p.dir, dirs: ['force-app'] };
  let now = 0;
  let walks = 0;
  const real = fs.readdirSync;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(fs, 'readdirSync', (d, ...o) => { if (String(d).endsWith('/classes')) walks += 1; return real(d, ...o); });
  const has = (n) => verify.classFile(proj, n, '.cls') !== null;
  assert.deepEqual([has('Foo'), has('System'), has('Math'), has('New'), walks], [true, false, false, false, 1]);
  put(p, 'classes/New.cls', 'public class New {}');
  now = 60_000;
  assert.deepEqual([has('New'), has('System'), walks], [true, false, 2]);
});

// The org answers minutes after the diff is read: its first read of the dependency table changes the branch here.
test('a changed class or rule that leaves the branch while the run waits on the org is an ERROR, never a PASS from the org\'s copy', { timeout: 30_000 }, async (t) => {
  const at = (p, rel) => path.join(p.dir, D, rel);
  const go = async (then, sf = async (args) => (args[2] === 'validate' ? OK_ENVELOPE : REPORT)) => {
    const p = project(t, [rec('count-rule', [RULE], { cases: THREE.cases.slice(0, 2) }), klass('k', { covers: ['classes/Foo'], class: 'Foo' })]);
    touch(p.dir, [`${D}${RULE}.validationRule-meta.xml`]);
    put(p, 'classes/Foo.cls', 'public class Foo { @AuraEnabled public static void f() { Helper.go(); insert new Bar__c(); } }');
    put(p, 'classes/Helper.cls', 'public class Helper { public static void go() {} }');
    const { api } = org();
    const call = api.call;
    let waited = false;
    api.call = async (s, q) => { if (!waited && decodeURIComponent(q).includes('FROM ApexClass')) { waited = true; then(p); } return call(s, q); };
    const r = await run(['verify', '--org', 'o', '--checks', p.file, '--since', 'main'], { api, sf, git: gitOf([`${D}${RULE}.validationRule-meta.xml`, `${D}classes/Foo.cls`, `${D}classes/Helper.cls`]) });
    assert.ok(waited, 'control: the run read the org before its validate');
    return r.out.filter((l) => /^(PASS|FAIL|ERROR) count-rule /.test(l));
  };
  const no = async () => assert.fail('a validate ran');
  const quiet = await go(() => {});
  assert.deepEqual(quiet.map((l) => l.slice(0, 5)), ['PASS ', 'PASS '], quiet.join('\n'));
  for (const [what, rel] of [['a covered class', 'classes/Foo.cls'], ['a class no check covers', 'classes/Helper.cls'], ['a rule', `${RULE}.validationRule-meta.xml`]]) {
    const rows = await go((p) => fs.rmSync(at(p, rel)), no);
    assert.equal(rows.length, 2, `${what}: ${rows.join('\n')}`);
    for (const l of rows) assert.ok(l.startsWith('ERROR ') && l.includes(`${rel.split('.')[0]} moved or was deleted while verify ran`), `${what}: ${l}`);
  }
  const moved = await go((p) => { fs.mkdirSync(at(p, 'classes/svc')); fs.renameSync(at(p, 'classes/Foo.cls'), at(p, 'classes/svc/Foo.cls')); });
  assert.deepEqual(moved.map((l) => l.slice(0, 5)), ['PASS ', 'PASS '], 'control: a class in a new folder is carried from there');
});

test('a class deleted while the scan reads the others is left out of it', { timeout: 30_000 }, async (t) => {
  const p = project(t, [apex('probe-ping')]);
  put(p, 'classes/SfUiProbeController.cls', 'public class SfUiProbeController { @AuraEnabled public static String ping(Id i) { return null; } }');
  put(p, 'classes/ATest.cls', '@IsTest private class ATest { SfUiProbeController c; }');
  put(p, 'classes/ZTest.cls', '@IsTest private class ZTest { SfUiProbeController c; }');
  const real = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (f, ...o) => { const src = real(f, ...o); const read = /\/([AZ])Test\.cls$/.exec(String(f))?.[1]; if (read) fs.rmSync(path.join(p.dir, D, `classes/${read === 'A' ? 'Z' : 'A'}Test.cls`), { force: true }); return src; });
  const plan = await run(['verify', '--checks', p.file, '--plan', '--since', 'main'], { git: gitOf([`${D}classes/SfUiProbeController.cls`]) });
  assert.ok(plan.out.some((l) => /^would carry: SfUiProbeController, [AZ]Test$/.test(l)), plan.out.join('\n'));
});

test('the bench key list is made once for all the permission sets a FAIL reads', { timeout: 30_000 }, async (t) => {
  const real = fs.readdirSync;
  let homes = 0;
  t.mock.method(fs, 'readdirSync', (d, ...o) => { if (d === os.homedir()) homes += 1; return real(d, ...o); });
  const of = async (n) => {
    const p = project(t, [pgrants('g', 'SfUi_Gate_Perm', true)]);
    put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_Gate_Perm', false));
    for (let i = 0; i < n; i++) put(p, `permissionsets/Set${i}.permissionset-meta.xml`, SET_CP('SfUi_Gate_Perm'));
    homes = 0;
    assert.match((await gog(p, porg())).out[0], /granted by: Set0/);
    return homes;
  };
  assert.equal(await of(12), await of(1));
});

test('a class that is in two folders is read where the run takes it from', { timeout: 30_000 }, async (t) => {
  const p = project(t, [apex('probe-ping')]);
  fs.writeFileSync(path.join(p.dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }, { path: 'extra' }] }));
  const at = (rel, src) => { fs.mkdirSync(path.dirname(path.join(p.dir, rel)), { recursive: true }); fs.writeFileSync(path.join(p.dir, rel), src); };
  const names = (n) => `@IsTest private class ${n} { @IsTest static void t() { SfUiProbeController.ping(null); } }`;
  put(p, 'classes/SfUiProbeController.cls', 'public class SfUiProbeController { @AuraEnabled public static String ping(Id i) { return null; } }');
  // TwiceTest: two subfolders of one package, the first in the walk wins. OtherCase: two packages, the first package wins, in any case.
  put(p, 'classes/a/TwiceTest.cls', names('TwiceTest')); put(p, 'classes/b/TwiceTest.cls', 'public class TwiceTest {}');
  put(p, 'classes/a/LateTest.cls', 'public class LateTest {}'); put(p, 'classes/b/LateTest.cls', names('LateTest'));
  put(p, 'classes/OTHERCASE.cls', 'public class OTHERCASE {}'); at('extra/main/default/classes/OtherCase.cls', names('OtherCase'));
  at('extra/main/default/classes/ExtraTest.cls', names('ExtraTest'));
  const plan = await run(['verify', '--checks', p.file, '--plan', '--since', 'main'], { git: gitOf([`${D}classes/SfUiProbeController.cls`]) });
  assert.ok(plan.out.includes('would carry: SfUiProbeController, ExtraTest, TwiceTest'), plan.out.join('\n'));
  assert.equal(verify.classFile({ root: p.dir, dirs: ['force-app', 'extra'] }, 'OtherCase', '.cls'), path.join(p.dir, D, 'classes/OTHERCASE.cls'), 'the file a run deploys is the one the scan read');
});

test('a class the scan reads that links into the bench key is refused', { timeout: 30_000 }, async (t) => {
  const key = benchKey(t);
  const p = project(t, [apex('probe-ping')]);
  put(p, 'classes/SfUiProbeController.cls', 'public class SfUiProbeController { @AuraEnabled public static String ping(Id i) { return null; } }');
  put(p, 'classes/PingTest.cls', '@IsTest private class PingTest {}');
  const linked = path.join(p.dir, D, 'classes/PingTest.cls');
  intoKey(key, linked);
  refused(await run(['verify', '--checks', p.file, '--plan', '--since', 'main'], { git: gitOf([`${D}classes/SfUiProbeController.cls`]) }), linked);
});

test('a deleted class pulls in no test: the run and --plan carry the same classes', { timeout: 30_000 }, async (t) => {
  const p = project(t, [apex('probe-ping')]);
  put(p, 'classes/SfUiProbeController.cls', 'public class SfUiProbeController { @AuraEnabled public static String ping(Id i) { return null; } }');
  put(p, 'classes/GoneTest.cls', '@IsTest private class GoneTest { @IsTest static void t() { Gone.go(); } }');
  const files = [`${D}classes/SfUiProbeController.cls`, `${D}classes/Gone.cls`];
  const plan = await run(['verify', '--checks', p.file, '--plan', '--since', 'main'], { git: gitOf(files) });
  assert.ok(plan.out.includes('would carry: SfUiProbeController'), plan.out.join('\n'));
  const seen = [];
  await run(['verify', '--org', 'x', '--checks', p.file, '--since', 'main'], { git: gitOf(files), api: org({ apexClass: CLS, grantedBy: ['0PSnamed'] }).api, sf: async (a) => { seen.push(a); return NOJOB(); } });
  assert.ok(seen[0].includes('--tests') && !seen[0].includes('GoneTest'), seen[0].join(' '));
  // Every changed class deleted: nothing to carry, so no line.
  const none = await run(['verify', '--checks', p.file, '--plan', '--since', 'main'], { git: gitOf([`${D}classes/Gone.cls`]) });
  assert.ok(!none.out.some((l) => l.startsWith('would carry')), none.out.join('\n'));
});

test('the generated classAccess check also yields to a classless user check whose bundle imports the class, and to a persona that differs only in profile case', { timeout: 30_000 }, async (t) => {
  const AURA = 'public class SfUiProbeController { @AuraEnabled public static String ping(Id i) { return null; } }';
  const plan = async (user) => {
    const p = project(t, [apex('probe-ping'), user]);
    put(p, 'classes/SfUiProbeController.cls', AURA);
    put(p, 'lwc/probe/probe.js', "import ping from '@salesforce/apex/SfUiProbeController.ping';");
    return (await run(['verify', '--checks', p.file, '--plan'])).out.at(-1);
  };
  assert.equal(await plan(klass('mine', { class: undefined, covers: ['lwc/probe'] })), 'would run: probe-ping, mine');
  // The bundle imports another class: the generated check stays.
  assert.equal(await plan(klass('mine', { class: undefined, covers: ['lwc/other'] })), 'would run: probe-ping, mine, probe-ping/classAccess SfUiProbeController');
  assert.equal(await plan(klass('mine', { persona: { profile: 'standard platform user', permissionSets: ['SfUi_Probe'] } })), 'would run: probe-ping, mine');
  assert.equal(await plan(klass('mine', { persona: { profile: 'Standard Platform User', permissionSets: [] } })), 'would run: probe-ping, mine, probe-ping/classAccess SfUiProbeController', 'a different set list is another persona');
  assert.equal(await plan(klass('mine', { persona: { profile: 'Standard Platform User', permissionSets: ['sfui_probe'] } })), 'would run: probe-ping, mine', 'set names in any case');
  assert.equal(await plan(klass('mine', { class: 'pk__SfUiProbeController' })), 'would run: probe-ping, mine', 'a namespaced class is the same class');
  const ns = project(t, [apex('probe-ping'), klass('mine', { class: undefined, covers: ['lwc/probe'] })]);
  put(ns, 'classes/SfUiProbeController.cls', AURA);
  put(ns, 'lwc/probe/probe.js', "import ping from '@salesforce/apex/pk.SfUiProbeController.ping';");
  assert.equal((await run(['verify', '--checks', ns.file, '--plan'])).out.at(-1), 'would run: probe-ping, mine', 'a namespaced bundle import');
});

test('a compile failure names the generated class by a namespaced fullName or by fileName alone', { timeout: 30_000 }, async (t) => {
  for (const named of [{ fullName: 'ns__SfTesterVerifyTest' }, { fileName: 'classes/SfTesterVerifyTest.cls', componentType: 'ApexClass' }, { fileName: 'force-app\\main\\default\\classes\\SfTesterVerifyTest.cls', componentType: 'ApexClass' }]) {
    const r = await compileRun(t, (at) => [{ ...named, lineNumber: at, problem: 'Variable does not exist: Nope' }]);
    assert.ok(r.out.some((l) => /^ERROR fine returns pong .*did not compile because of check broken/.test(l)), `${JSON.stringify(named)}\n${r.out.join('\n')}`);
  }
  const other = await compileRun(t, (at) => [{ fullName: 'OrderControllerSfTesterVerifyTest', lineNumber: at, problem: 'p' }]);
  assert.ok(!other.out.some((l) => /did not compile because of check/.test(l)), 'a class that only ends in the name is another class');
});

test('an apex case name with a slash is BAD_CHECK, so a result id cannot match a generated or deleted-item id', () => {
  const [pass, fail] = apex('a').cases;
  assert.match(verify.badChecks({ checks: [apex('a', { cases: [{ ...pass, name: 'classAccess/SfUiProbeController' }, fail] })] })[0], /^a: case "classAccess\/SfUiProbeController": a case name cannot hold a slash/);
  assert.deepEqual(verify.badChecks({ checks: [apex('a')] }), []);
});

// ---- componentVisible ----
const GATED = fs.readFileSync(path.join(__dirname, 'fixture', D, 'flexipages', 'SfUi_Dyn_Gated_Page.flexipage-meta.xml'), 'utf8');
const vis = (id, extra = {}) => ({ id, kind: 'componentVisible', requirement: `req ${id}`, covers: ['flexipages/SfUi_Dyn_Gated_Page'], persona: { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe'] }, object: 'SfUiDyn__c', flexiPage: 'SfUi_Dyn_Gated_Page', component: 'c:sfUiMore', app: 'SfUi_App',
  cases: [{ name: 'shown', record: { Level__c: 'High', Note__c: 'open' }, expect: { visible: true } }, { name: 'hidden', record: { Level__c: 'Low', Note__c: 'open' }, expect: { visible: false } }], ...extra });
// A changed file of the five types a persona or a page is made of, its item key and its path.
const ACCESS_FILE = { 'profiles/P': 'profile', 'permissionsetgroups/Grp': 'permissionsetgroup', 'mutingpermissionsets/Mute': 'mutingpermissionset', 'restrictionRules/R': 'rule', 'objects/SfUiDyn__c/recordTypes/T': 'recordType' };
const accessPath = (key, ext) => `${D}${key}.${ext ?? ACCESS_FILE[key]}-meta.xml`;

test('a changed profile, group, muting set, restriction rule or record type no check covers is UNCOVERED, red', { timeout: 30_000 }, async (t) => {
  const p = project(t, [grants('g', { read: true })]);
  const since = (key, ext) => run(['verify', '--org', 'o', '--checks', p.file, '--since', 'main'], { git: gitOf([accessPath(key, ext)]), api: org().api });
  for (const key of Object.keys(ACCESS_FILE)) {
    touch(p.dir, [accessPath(key)]);
    const r = await since(key);
    assert.deepEqual([r.code, r.out.includes(`UNCOVERED ${key}`), r.out.at(-1)], [1, true, 'changed 1, covered 0, uncovered 1, ran 0, passed 0, failed 0'], `${key}: ${r.out.join('\n')}`);
  }
  // Control: another file under an object stays a note.
  const view = await since('objects/SfUiDyn__c/listViews/All', 'listView');
  assert.deepEqual([view.code, view.out.includes('not checkable yet: objects/SfUiDyn__c/listViews/All')], [0, true], view.out.join('\n'));
});

test('a check covers a changed profile, group, restriction rule or record type only when it reads it', { timeout: 30_000 }, async (t) => {
  const rule = (on) => `<RestrictionRule><targetEntity>${on}</targetEntity></RestrictionRule>`;
  const inGroup = { persona: { profile: 'Sales (EU)', permissionSets: ['Grp'] } };
  for (const [check, key, reads, text] of [
    [grants('c', { read: true }, { ...inGroup, covers: ['profiles/sales %28EU%29'] }), 'profiles/sales %28EU%29', true],
    [grants('c', { read: true }, { ...inGroup, covers: ['profiles/Sales'] }), 'profiles/Sales', false],
    [grants('c', { read: true }, { ...inGroup, covers: ['permissionsetgroups/Grp'] }), 'permissionsetgroups/Grp', true],
    [grants('c', { read: true }, { ...inGroup, covers: ['permissionsetgroups/Other'] }), 'permissionsetgroups/Other', false],
    [ra('c', { read: true }, { covers: ['restrictionRules/R'] }), 'restrictionRules/R', true, rule('SfUiPrivate__c')],
    [ra('c', { read: true }, { covers: ['restrictionRules/R'] }), 'restrictionRules/R', false, rule('Task')],
    [vis('c', { recordType: 'T', covers: ['objects/SfUiDyn__c/recordTypes/T'] }), 'objects/SfUiDyn__c/recordTypes/T', true],
    [vis('c', { recordType: 'T', covers: ['objects/SfUiDyn__c/recordTypes/U'] }), 'objects/SfUiDyn__c/recordTypes/U', false],
    [vis('c', { recordType: 'T', covers: ['objects/Account/recordTypes/T'] }), 'objects/Account/recordTypes/T', false],
    [vis('c', { covers: ['objects/SfUiDyn__c/recordTypes/T'] }), 'objects/SfUiDyn__c/recordTypes/T', false],
  ]) {
    const p = project(t, [check]);
    const ext = { profiles: 'profile', permissionsetgroups: 'permissionsetgroup', restrictionRules: 'rule', objects: 'recordType' }[key.split('/')[0]];
    put(p, `${key}.${ext}-meta.xml`, text ?? '<x/>');
    const r = await run(['verify', '--plan', '--checks', p.file, '--since', 'main'], { git: gitOf([accessPath(key, ext)]) });
    assert.ok(r.out.includes(`${key} ${reads ? 'c' : 'UNCOVERED'}`), `${key} ${reads}: ${r.out.join('\n')}`);
    assert.equal(r.out.some((l) => l.startsWith(`NOTE c: covers ${key}, which it does not read`)), !reads, r.out.join('\n'));
  }
  // A deleted rule names no object any more: the check that covers it fails, as for any deleted item.
  const gone = project(t, [ra('c', { read: true }, { covers: ['restrictionRules/R'] })]);
  const r = await run(['verify', '--org', 'o', '--checks', gone.file, '--since', 'main'], { git: gitOf([accessPath('restrictionRules/R')]), api: org().api });
  assert.ok(r.out.some((l) => l.startsWith('FAIL c restrictionRules/R deleted on the branch')), r.out.join('\n'));
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  assert.match(bad(grants('c', { read: true }, { covers: ['restrictionRules/R'] })), /a grants check cannot cover restrictionRules\/R/);
  assert.match(bad(ra('c', { read: true }, { covers: ['profiles/P'] })), /a recordAccess check cannot cover profiles\/P/);
  assert.match(bad(vis('c', { covers: ['objects/SfUiDyn__c/recordTypes'] })), /must end in the name of an item/);
  const holds = ['permissionsets/S', 'permissionsetgroups/Grp', 'mutingpermissionsets/Mute', 'profiles/P'];
  const flowAccess = { id: 'c', kind: 'flowAccess', persona: { profile: 'P' }, flow: 'F', expect: { run: true } };
  for (const c of [grants('c', { read: true }), klass('c'), vis('c'), page('c', []), flowAccess]) for (const k of holds) assert.equal(bad({ ...c, covers: c.kind === 'flowAccess' ? ['flows/F', k] : [k] }), undefined, `${c.kind} ${k}`);
  assert.equal(bad(page('c', ['objects/SfUiTyped__c/recordTypes/Beta_Type'])), undefined);
});

test('the org names a standard profile\'s file and an org group\'s muting set, so a check of that persona covers their change; --plan says it cannot know', { timeout: 30_000 }, async (t) => {
  const covered = async (check, key, o, files = {}) => {
    const p = project(t, [check]);
    put(p, `${key}.${key.startsWith('profiles') ? 'profile' : 'mutingpermissionset'}-meta.xml`, '<x/>');
    for (const [rel, text] of Object.entries(files)) put(p, rel, text);
    const git = gitOf([accessPath(key, key.startsWith('profiles') ? 'profile' : 'mutingpermissionset')]);
    const r = await run(['verify', '--org', 'o', '--checks', p.file, '--since', 'main'], { git, api: o.api });
    const plan = await run(['verify', '--plan', '--checks', p.file, '--since', 'main'], { git });
    return { yes: /^changed 1, covered 1, uncovered 0, /.test(r.out.at(-1)), no: /^changed 1, covered 0, uncovered 1, /.test(r.out.at(-1)), note: plan.out.find((l) => l.startsWith('NOTE c: covers')), out: r.out.join('\n') };
  };
  const byProfile = grants('c', { read: true }, { covers: ['profiles/Admin'] });
  const admin = await covered(byProfile, 'profiles/Admin', org({ profileFullName: 'Admin' }));
  assert.ok(admin.yes, admin.out);
  assert.match(admin.note, /which it does not read, so it covers nothing \(--plan reads no org, so the file name of a standard profile is not known\)$/);
  assert.equal((await covered(byProfile, 'profiles/Admin', org({ profileFullName: 'Standard' }))).no, true, 'control: another profile');
  const muted = grants('c', { read: true }, { persona: { profile: 'Standard Platform User', permissionSets: ['Grp'] }, covers: ['mutingpermissionsets/Mute'] });
  const viaOrg = await covered(muted, 'mutingpermissionsets/Mute', org({ groupSet: true, members: [['Grp', 'S'], ['Grp', null]] }));
  assert.ok(viaOrg.yes, viaOrg.out);
  assert.match(viaOrg.note, /so a muting set of a group the persona names is not known\)$/);
  const viaFile = await covered(muted, 'mutingpermissionsets/Mute', org(), { 'permissionsetgroups/Grp.permissionsetgroup-meta.xml': GROUP_FILE(['S'], ['Mute']) });
  assert.ok(viaFile.yes, viaFile.out);
  assert.equal((await covered(muted, 'mutingpermissionsets/Mute', org({ groupSet: true, members: [['Grp', 'S'], ['Grp', null, 'Other']] }))).no, true, 'control: the group holds another muting set');
});

// readMetadata answers from copies ({ 'Profile/P': body }), a missing name nil; asked keeps each type and names.
const copiesSoap = (copies, asked = []) => async (s, body) => {
  const [, type] = body.match(/<met:type>(\w+)<\/met:type>/);
  const names = [...body.matchAll(/<met:fullNames>([^<]*)<\/met:fullNames>/g)].map((m) => m[1]);
  asked.push(`${type} ${names.join(' ')}`);
  const recs = names.map((n) => (copies[`${type}/${n}`] == null ? '<records xsi:nil="true"/>' : `<records xsi:type="${type}"><fullName>${n}</fullName>${copies[`${type}/${n}`]}</records>`));
  return `<soapenv:Envelope><soapenv:Body><readMetadataResponse><result>${recs.join('')}</result></readMetadataResponse></soapenv:Body></soapenv:Envelope>`;
};
const CLASS_ROW = (on, name = 'SfUiProbeController') => `<classAccesses><apexClass>${name}</apexClass><enabled>${on}</enabled></classAccesses>`;
const FIELD_ROW = (field, read, edit) => `<fieldPermissions><editable>${edit}</editable><field>${field}</field><readable>${read}</readable></fieldPermissions>`;
const RULE_BODY = (filter = "Owner.Department = 'Sales'", active = true) => `<active>${active}</active><description>d</description><enforcementType>Restrict</enforcementType><masterLabel>R</masterLabel><recordFilter>${filter}</recordFilter><targetEntity>SfUiPrivate__c</targetEntity><userCriteria>$User.IsActive = true</userCriteria><version>1</version>`;

test('a check that covers a changed profile, restriction rule or, under runAs, muting set is an ERROR until the org holds the change', { timeout: 60_000 }, async (t) => {
  const MUTE = 'mutingpermissionsets/Mute';
  const line = (r) => r.out.find((l) => /^(PASS|FAIL|NEEDS BROWSER|ERROR) c /.test(l)) ?? r.out.join('\n');
  const NOT_YET = (k) => `${k} on the branch differs from the org: deploy the change, then run again`;
  // The run of one check with these branch files, against an org that holds copies.
  const go = async (check, branch, copies, asked) => {
    const p = selecting(t, { checks: [check], answers: [OK_ENVELOPE, REPORT_OF(['c0_0'], {})] });
    for (const [key, body] of Object.entries(branch)) { const f = path.join(p.dir, accessPath(key)); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); }
    const o = org({ access: [URA(true)], apexClass: CLS, groupSet: true, members: [['Grp', 'S'], ['Grp', null]], grantedBy: ['0PSm0', '0PSprofile'] });
    return run(['verify', '--org', 'x', '--checks', p.file, '--since', 'main'], { api: o.api, sf: p.sf, soap: copiesSoap(copies, asked), git: gitOf(Object.keys(branch).map((k) => accessPath(k))) });
  };
  const grouped = { persona: { profile: 'P', permissionSets: ['Grp'] } };
  const cases = [
    [klass('c', { ...grouped, covers: ['profiles/P'] }), 'profiles/P', 'Profile/P', 'Profile', CLASS_ROW(true), CLASS_ROW(false)],
    [ra('c', { read: true }, { covers: ['restrictionRules/R'] }), 'restrictionRules/R', 'RestrictionRule/R', 'RestrictionRule', RULE_BODY(), RULE_BODY("Owner.Department = 'Ops'")],
    [grants('c', { read: true }, { ...grouped, covers: [MUTE] }), MUTE, 'MutingPermissionSet/Mute', 'MutingPermissionSet', CLASS_ROW(true), CLASS_ROW(true, 'Other')],
  ];
  for (const [check, key, copy, type, same, other] of cases) {
    const file = { [key]: `<?xml version="1.0"?>\n<${type} xmlns="http://soap.sforce.com/2006/04/metadata">\n  ${same}\n</${type}>` };
    const asked = [];
    const held = await go(check, file, { [copy]: same }, asked);
    assert.match(line(held), /^PASS c /, `${key}\n${held.out.join('\n')}`);
    assert.ok(!held.out.join('\n').includes("the org's copy"), held.out.join('\n'));
    assert.equal(held.code, 0, held.out.join('\n'));
    assert.deepEqual(asked, [copy.replace('/', ' ')]);
    for (const [what, copies] of [['differs', { [copy]: other }], ['no copy', {}]]) {
      const r = await go(check, file, copies);
      assert.ok(line(r).startsWith('ERROR c ') && line(r).includes(NOT_YET(key)), `${key} ${what}\n${r.out.join('\n')}`);
      assert.ok(!r.out.some((l) => l.startsWith('PASS c')) && r.code === 1, r.out.join('\n'));
    }
  }
  // Control: a check that reads the muting set's branch file does not ask the org for its copy.
  const asked = [];
  const read = await go(klass('c', { ...grouped, covers: [MUTE] }), { [MUTE]: '<MutingPermissionSet/>' }, {}, asked);
  assert.match(line(read), /^PASS c /, read.out.join('\n'));
  assert.deepEqual(asked, []);
  // Items given with no since answer from the org's copy too, so they are compared with no --since.
  const ruled = project(t, [cases[1][0]]);
  put(ruled, 'restrictionRules/R.rule-meta.xml', `<RestrictionRule>${RULE_BODY()}</RestrictionRule>`);
  const map = path.join(ruled.dir, 'map.json');
  fs.writeFileSync(map, JSON.stringify(['restrictionRules/R']));
  const mapped = (copies) => run(['verify', '--org', 'x', '--checks', ruled.file, '--items', map], { api: org({ access: [URA(true)] }).api, soap: copiesSoap(copies, asked) });
  const old = await mapped({});
  assert.ok(line(old).includes(APART('restrictionRules/R')) && old.code === 1, old.out.join('\n'));
  assert.match(line(await mapped({ 'RestrictionRule/R': RULE_BODY() })), /^PASS c /);
  // Control: with neither, nothing is compared.
  asked.length = 0;
  assert.match(line(await run(['verify', '--org', 'x', '--checks', ruled.file], { api: org({ access: [URA(true)] }).api, soap: copiesSoap({}, asked) })), /^PASS c /);
  assert.deepEqual(asked, []);
});

test('two checks of two kinds that cover one changed profile read its copy once a run', { timeout: 30_000 }, async (t) => {
  const covers = ['profiles/P'];
  const p = project(t, [klass('c', { persona: { profile: 'P', permissionSets: [] }, covers }), klass('d', { persona: { profile: 'P', permissionSets: [] }, covers }), { ...page('e', covers), persona: { profile: 'P', permissionSets: [] } }]);
  put(p, 'profiles/P.profile-meta.xml', `<Profile>${CLASS_ROW(true)}</Profile>`);
  const asked = [];
  const r = await run(['verify', '--org', 'x', '--checks', p.file, '--since', 'main'], { api: org({ apexClass: CLS }).api, soap: copiesSoap({ 'Profile/P': CLASS_ROW(false) }, asked), git: gitOf([accessPath('profiles/P')]) });
  assert.equal(r.out.filter((l) => /^ERROR [cde] .*profiles\/P on the branch differs/.test(l)).length, 3, r.out.join('\n'));
  assert.deepEqual(asked, ['Profile P']);
});

test('a changed profile file that resolves into the bench key is bad usage, not an ERROR of the check that covers it', { timeout: 30_000 }, async (t) => {
  const key = benchKey(t);
  const p = project(t, [klass('c', { persona: { profile: 'P', permissionSets: [] }, covers: ['profiles/P'] })]);
  put(p, 'profiles/P.profile-meta.xml', `<Profile>${CLASS_ROW(true)}</Profile>`);
  const file = path.join(p.dir, accessPath('profiles/P'));
  intoKey(key, file);
  refused(await run(['verify', '--org', 'x', '--checks', p.file, '--since', 'main'], { api: org({ apexClass: CLS }).api, soap: copiesSoap({}), git: gitOf([accessPath('profiles/P')]) }), file);
});

test('a check that covers a changed record type says that its picklist values were not checked', { timeout: 30_000 }, async (t) => {
  const TYPE = 'objects/SfUiTyped__c/recordTypes/Beta_Type';
  const p = project(t, [page('c', [TYPE, LAYOUT])]);
  put(p, `${TYPE}.recordType-meta.xml`, '<RecordType><active>true</active></RecordType>');
  const go = async (files) => {
    const r = await run(['verify', '--org', 'x', '--checks', p.file, '--since', 'main'], { api: org({ typed: true, md: ORG_MD('Required') }).api, git: gitOf(files) });
    return r.out.find((l) => l.startsWith('PASS c ')) ?? r.out.join('\n');
  };
  const said = `not checked: the picklist values of ${TYPE}`;
  assert.ok((await go([accessPath(TYPE, 'recordType')])).includes(`; ${said})`), await go([accessPath(TYPE, 'recordType')]));
  // Control: only the layout changed.
  put(p, `${LAYOUT}.layout-meta.xml`, '<Layout><layoutSections><layoutColumns><layoutItems><behavior>Required</behavior><field>Size__c</field></layoutItems></layoutColumns></layoutSections></Layout>');
  const other = await go([`${D}${LAYOUT}.layout-meta.xml`]);
  assert.ok(other.startsWith('PASS c ') && !other.includes('picklist'), other);
});

test('what counts as a difference between a branch file and the org\'s copy, by type', async (t) => {
  const dir = project(t, []).dir;
  const proj = verify.loadProject(path.join(dir, 'checks.json'));
  const differs = async (type, key, branch, copy, { namespace = null, name } = {}) => {
    const f = path.join(dir, accessPath(key));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, `<${type}>${branch}</${type}>`);
    return (await verify.sharingDiffers(key, { s: {}, proj: { ...proj, namespace }, soap: copiesSoap(copy == null ? {} : { [`${type}/${name ?? key.split('/')[1]}`]: copy }) })) != null;
  };
  const LAYOUT_ROW = (layout, rt) => `<layoutAssignments><layout>${layout}</layout>${rt ? `<recordType>${rt}</recordType>` : ''}</layoutAssignments>`;
  const A = CLASS_ROW(true, 'A');
  const profile = (...a) => differs('Profile', 'profiles/P', ...a);
  assert.equal(await profile(A + FIELD_ROW('Account.Name', true, false), `\n ${FIELD_ROW('account.name', true, false)}\n${CLASS_ROW(' true ', ' a ')}`), false, 'order, white space and case');
  assert.equal(await profile(A, A + CLASS_ROW(true, 'B') + FIELD_ROW('Account.Name', true, true)), false, 'what the org adds: a profile file is partial');
  assert.equal(await profile('<custom>true</custom><description>new</description>', '<custom>true</custom>'), false, 'a file that lists no entry');
  assert.equal(await profile(FIELD_ROW('Account.Name', true, false), FIELD_ROW('Account.Name', true, true)), true, 'a grant taken away');
  assert.equal(await profile(A + CLASS_ROW(true, 'New'), A), true, 'an entry the org lacks');
  assert.equal(await profile('<userPermissions><enabled>false</enabled><name>ApiEnabled</name></userPermissions>', A), false, 'an entry that is off has no row in the org');
  assert.equal(await profile('<userPermissions><enabled>false</enabled><name>ApiEnabled</name></userPermissions>', '<userPermissions><enabled>true</enabled><name>ApiEnabled</name></userPermissions>'), true, 'one that is on in the org');
  assert.equal(await profile(LAYOUT_ROW('Account-B'), LAYOUT_ROW('Account-A') + LAYOUT_ROW('Account-B', 'Account.X')), true, 'the default layout is not the one of a record type');
  assert.equal(await profile(LAYOUT_ROW('Account-B'), LAYOUT_ROW('Account-B') + LAYOUT_ROW('Account-A', 'Account.X')), false);
  assert.equal(await profile(FIELD_ROW('ns__Obj__c.F__c', true, true) + LAYOUT_ROW('Obj__c-ns__L'), FIELD_ROW('ns__Obj__c.ns__F__c', true, true) + LAYOUT_ROW('ns__Obj__c-ns__L'), { namespace: 'ns', name: 'ns__P' }), false, 'the project\'s own prefix');
  assert.equal(await profile(FIELD_ROW('Obj__c.F__c', true, true), FIELD_ROW('pkg__Obj__c.F__c', true, true), { namespace: 'ns' }), true, 'another package\'s prefix');
  const mute = (...a) => differs('MutingPermissionSet', 'mutingpermissionsets/Mute', ...a);
  assert.equal(await mute(A, CLASS_ROW(true, 'B') + A), true, 'a mute the branch dropped');
  assert.equal(await mute('<label>Mute</label>', A), true, 'also when it dropped the last one');
  assert.equal(await mute(A, A + FIELD_ROW('Account.Name', false, false)), false);
  assert.equal(await mute(A + FIELD_ROW('Account.Name', true, false), A), false, 'a mute of readable alone stores no row');
  assert.equal(await mute(A + FIELD_ROW('Account.Name', true, true), A), true);
  const rule = (...a) => differs('RestrictionRule', 'restrictionRules/R', ...a);
  assert.equal(await rule(RULE_BODY().replace('<version>1', '<version>2').replace('>d<', '>e<'), RULE_BODY('owner.department  =  \'Sales\'')), false, 'its description and version decide nothing');
  assert.equal(await rule(RULE_BODY(), RULE_BODY("Owner.Department = 'sales'")), true, 'the case of a quoted value');
  assert.equal(await rule(RULE_BODY(), RULE_BODY(undefined, false)), true, 'a rule not active yet');
  assert.equal(await rule(RULE_BODY(undefined, false), null), true, 'a rule the org lacks');
});

test('a FlexiPage, a layout or a class key the check does not read covers nothing: --plan names it UNCOVERED', { timeout: 30_000 }, async (t) => {
  const fp = (n) => `flexipages/${n}`;
  const p = project(t, [vis('v', { covers: [fp('SfUi_Dyn_Gated_Page'), fp('Other_Page')] }),
    { ...page('pr', [fp('P_Page'), LAYOUT, fp('Q_Page')]), flexiPage: 'P_Page', app: 'SfUi_App' }, page('lay', [LAYOUT, fp('R_Page')]),
    klass('k', { class: undefined, covers: ['lwc/a', 'classes/First', 'classes/Other'] })]);
  const AURA = (n) => `public class ${n} { @AuraEnabled public static void go() {} }`;
  put(p, 'lwc/a/a.js', "import x from '@salesforce/apex/First.go';");
  put(p, 'classes/First.cls', AURA('First'));
  put(p, 'classes/Other.cls', AURA('Other'));
  const pages = ['SfUi_Dyn_Gated_Page', 'Other_Page', 'P_Page', 'Q_Page', 'R_Page'].map((n) => `${D}${fp(n)}.flexipage-meta.xml`);
  touch(p.dir, [...pages, `${D}${LAYOUT}.layout-meta.xml`]);
  const r = await run(['verify', '--plan', '--checks', p.file, '--since', 'main'], { git: gitOf([...pages, `${D}${LAYOUT}.layout-meta.xml`, `${D}lwc/a/a.js`, `${D}classes/First.cls`, `${D}classes/Other.cls`]) });
  const plan = Object.fromEntries(r.out.filter((l) => /^(flexipages|layouts|classes|lwc)\//.test(l)).map((l) => [l.slice(0, l.lastIndexOf(' ')), l.slice(l.lastIndexOf(' ') + 1)]));
  assert.deepEqual(plan, { [fp('SfUi_Dyn_Gated_Page')]: 'v', [fp('Other_Page')]: 'UNCOVERED', [fp('P_Page')]: 'pr', [fp('Q_Page')]: 'UNCOVERED', [fp('R_Page')]: 'UNCOVERED',
    [LAYOUT]: 'lay', 'lwc/a': 'k', 'classes/First': 'k', 'classes/Other': 'UNCOVERED' }, r.out.join('\n'));
  assert.deepEqual(r.out.filter((l) => l.startsWith('NOTE ')), ['NOTE v: covers flexipages/Other_Page, which it does not read, so it covers nothing', 'NOTE pr: covers layouts/SfUiTyped__c-SF UI Typed Layout, which it does not read, so it covers nothing',
    'NOTE pr: covers flexipages/Q_Page, which it does not read, so it covers nothing', 'NOTE lay: covers flexipages/R_Page, which it does not read, so it covers nothing', 'NOTE k: covers classes/Other, which it does not read, so it covers nothing'], 'one NOTE per dropped key, none for a key read');
  const only = await run(['verify', '--plan', '--checks', p.file, '--only', '^k$']);
  assert.deepEqual(only.out.filter((l) => l.startsWith('NOTE ')), ['NOTE k: covers classes/Other, which it does not read, so it covers nothing'], 'under --only, the selected checks only');
});

const SET_CP = (name, enabled = true) => `<PermissionSet><customPermissions><enabled>${enabled}</enabled><name>${name}</name></customPermissions></PermissionSet>`;
// o.std: whether any set holds the standard permission asked; org's allData answers for View and Modify All Data.
const govApi = (o) => {
  const call = o.api.call;
  o.api.call = async (s, q) => (/FROM CustomPermission/.test(decodeURIComponent(q)) ? (o.asked.push(decodeURIComponent(q).split('q=')[1]), { records: [{ Id: '01qCP' }] }) : /FROM PermissionSet WHERE Id IN .*Permissions\w+ = true/.test(decodeURIComponent(q)) && (o.std || !/AllData = true/.test(decodeURIComponent(q))) ? { records: o.std ? [{ Id: '0PS' }] : [] } : call(s, q));
  return o.api;
};
const gov = (p, o = org({ grantedBy: [] }), extra = [], more = {}) => run(['verify', '--org', 'x', '--checks', p.file, ...extra], { api: govApi(o), soap: o.soap, sf: async () => assert.fail('a visibility check runs no sf'), ...more });

test('componentVisible: BAD_CHECK without a shown case, a plain page name, a boolean expectation', () => {
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  const [shown, hidden] = vis('a').cases;
  assert.deepEqual(verify.badChecks({ checks: [vis('a')] }), []);
  // A shown case alone loads: only the page says whether the target has a rule that needs the hidden arm.
  assert.deepEqual(verify.badChecks({ checks: [vis('a', { cases: [shown] })] }), []);
  assert.match(bad(vis('a', { cases: [hidden] })), /^a: needs a case where it shows/);
  assert.match(bad(vis('a', { flexiPage: '../x' })), /^a: flexiPage must be a plain API name/);
  assert.match(bad(vis('a', { component: '' })), /^a: no component/);
  assert.match(bad(vis('a', { cases: [shown, { name: 'h', expect: { visible: 'no' } }] })), /^a: each case needs a name and expect.visible/);
  assert.match(bad(vis('a', { cases: [shown, { ...hidden, record: [] }] })), /^a: record, user/);
  assert.match(bad(vis('a', { covers: ['classes/X'] })), /^a: a componentVisible check cannot cover classes\/X/);
});

test('componentVisible: the component and its tab rule decide, and a granted custom permission is read from the branch set', { timeout: 30_000 }, async (t) => {
  const p = project(t, [vis('v')]);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  const r = await gov(p);
  assert.deepEqual(r.out.slice(0, 2).map((l) => l.split(' (')[0]), ['PASS v shown', 'PASS v hidden'], r.out.join('\n'));
  assert.match(r.out[0], /branch file; c_sfUiMore: .*gatedTab: \{!Record.Note__c\} NE closed/);
  const closed = project(t, [vis('c', { cases: [{ name: 'tab hides it', record: { Level__c: 'High', Note__c: 'closed' }, expect: { visible: true } }, { name: 'open', record: { Level__c: 'Low', Note__c: 'open' }, expect: { visible: false } }] })]);
  put(closed, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(closed, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  const c = await gov(closed);
  assert.equal(c.code, 1);
  assert.match(c.out[0], /^FAIL c tab hides it .*\(requirement:/);
  assert.match(c.out[0], /c:sfUiMore is hidden, the requirement says shown/);
});

test('a componentVisible check whose branch FlexiPage resolves into the bench key at read time is refused, not an ERROR line, no org', { timeout: 30_000 }, async (t) => {
  const key = benchKey(t);
  const p = project(t, [vis('v')]);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  assert.equal((await gov(p)).code, 0, 'control: the check runs with no link into the key');
  const flexi = path.join(p.dir, D, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml');
  intoKey(key, flexi);
  refused(await gov(p), flexi);
});

test('componentVisible: a set without the custom permission hides the component, and enabled false is no grant', { timeout: 30_000 }, async (t) => {
  for (const set of ['<PermissionSet><label>x</label></PermissionSet>', SET_CP('SfUi_See_More', false)]) {
    const p = project(t, [vis('n')]);
    put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
    put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', set);
    const r = await gov(p);
    assert.equal(r.code, 1, r.out.join('\n'));
    assert.match(r.out[0], /^FAIL n shown .*c:sfUiMore is hidden, the requirement says shown/);
  }
});

test('componentVisible: a case may grant a custom permission the persona lacks, as a what-if', { timeout: 30_000 }, async (t) => {
  const p = project(t, [vis('w', { cases: [{ name: 'granted', record: { Level__c: 'High', Note__c: 'open' }, customPermissions: { SfUi_See_More: true }, expect: { visible: true } }, { name: 'not granted', record: { Level__c: 'High', Note__c: 'open' }, expect: { visible: false } }] })]);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', '<PermissionSet><label>x</label></PermissionSet>');
  const r = await gov(p);
  assert.deepEqual(r.out.slice(0, 2).map((l) => l.split(' (')[0]), ['PASS w granted', 'PASS w not granted'], r.out.join('\n'));
});

test('componentVisible: a null what-if is no what-if', { timeout: 30_000 }, async (t) => {
  const p = project(t, [vis('v', { cases: [{ name: 'shown', record: { Level__c: 'High', Note__c: 'open' }, customPermissions: null, standardPermissions: null, expect: { visible: true } }, { name: 'hidden', record: { Level__c: 'Low', Note__c: 'open' }, expect: { visible: false } }] })]);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  const r = await gov(p);
  assert.deepEqual(r.out.slice(0, 2).map((l) => l.split(' (')[0]), ['PASS v shown', 'PASS v hidden'], r.out.join('\n'));
});

test('componentVisible: a what-if names a permission in any case', { timeout: 30_000 }, async (t) => {
  const open = { Level__c: 'High', Note__c: 'open' };
  const p = project(t, [vis('w', { cases: [{ name: 'lower', record: open, customPermissions: { sfui_see_more: true }, expect: { visible: true } }, { name: 'none', record: open, expect: { visible: false } }] })]);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', '<PermissionSet><label>x</label></PermissionSet>');
  const r = await gov(p);
  assert.deepEqual(r.out.slice(0, 2).map((l) => l.split(' (')[0]), ['PASS w lower', 'PASS w none'], r.out.join('\n'));
});

test('componentVisible: an input the case leaves out is a NEEDS BROWSER hand-off: exit 0, never a pass', { timeout: 30_000 }, async (t) => {
  const p = project(t, [vis('u', { cases: [{ name: 'no record', expect: { visible: true } }, { name: 'hidden', record: { Level__c: 'Low' }, expect: { visible: false } }] })]);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  const r = await gov(p);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.match(r.out[0], /^NEEDS BROWSER u no record .*UNKNOWN/);
  assert.match(r.out.at(-1), /ran 2, passed 1, failed 0, needs browser 1$/);
  const owned = project(t, [vis('o', { handoff: 'route sfui-more-card', cases: [{ name: 'no record', expect: { visible: true } }, { name: 'hidden', record: { Level__c: 'Low' }, expect: { visible: false } }] })]);
  put(owned, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(owned, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  assert.match((await gov(owned)).out[0], /owner: route sfui-more-card/);
  const junit = path.join(p.dir, 'out.xml');
  await gov(p, undefined, ['--junit', junit]);
  assert.match(fs.readFileSync(junit, 'utf8'), /<skipped/);
  // A real failure beside a hand-off still exits 1.
  const mixed = project(t, [vis('x', { cases: [{ name: 'no record', expect: { visible: true } }, { name: 'wrong', record: { Level__c: 'Low' }, expect: { visible: true } }, { name: 'right', record: { Level__c: 'Low' }, expect: { visible: false } }] })]);
  put(mixed, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(mixed, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  assert.equal((await gov(mixed)).code, 1);
  // Level Low settles the AND whatever the tab rule would read.
  assert.match(r.out[1], /^PASS u hidden/);
});

test('verify reports its counts, and takes parsed checks with their project root as it takes the file', { timeout: 30_000 }, async (t) => {
  const checks = [vis('u', { cases: [{ name: 'no record', expect: { visible: true } }, { name: 'hidden', record: { Level__c: 'Low' }, expect: { visible: false } }] })];
  const p = project(t, checks);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  const got = [];
  const r = await gov(p, undefined, [], { counts: (c) => got.push(c) });
  assert.deepEqual(got.map((c) => [c.ran, c.passed, c.rows.map((x) => x.status)]), [[2, 1, ['handoff', 'pass']]], r.out.join('\n'));
  // No file: the parsed checks and the root give the same lines and counts, and the caller's checks are not written on.
  fs.rmSync(p.file);
  const before = JSON.stringify(checks);
  const out = [];
  const parsed = [];
  const code = await verify.main({ org: 'x', checks, project: p.dir }, { log: (l) => out.push(l), warn: (l) => out.push(l), connect: async () => ({ production: false, orgApiVersion: '68.0' }), api: govApi(org({ grantedBy: [] })), sf: async () => assert.fail('no sf'), counts: (c) => parsed.push(c) });
  const notTime = (ls) => ls.filter((l) => !l.startsWith('time: '));
  assert.equal(code, 0, out.join('\n'));
  const numbers = (cs) => cs.map((c) => ({ ...c, rows: c.rows.map(({ check, ...x }) => x) })); // the checks differ in covers, on purpose
  assert.deepEqual([notTime(out), numbers(parsed)], [notTime(r.out), numbers(got)]);
  assert.equal(JSON.stringify(checks), before);
});

test('componentVisible: a custom permission the branch adds is read from the branch set, though the org has no row for it', { timeout: 30_000 }, async (t) => {
  const NEW = GATED.replace('SfUi_See_More', 'New_Perm');
  const mk = (set) => {
    const p = project(t, [vis('n')]);
    put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', NEW);
    put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', set);
    return p;
  };
  const noRow = (p) => {
    const o = org({ grantedBy: [] });
    const call = o.api.call;
    o.api.call = async (s, q) => (/FROM CustomPermission/.test(decodeURIComponent(q)) ? { records: [] } : call(s, q));
    return run(['verify', '--org', 'x', '--checks', p.file], { api: o.api, sf: async () => assert.fail('a visibility check runs no sf') });
  };
  const granted = await noRow(mk(SET_CP('New_Perm')));
  assert.deepEqual(granted.out.slice(0, 2).map((l) => l.split(' (')[0]), ['PASS n shown', 'PASS n hidden'], granted.out.join('\n'));
  const bare = mk('<PermissionSet><label>x</label></PermissionSet>');
  assert.match((await noRow(bare)).out[0], /^ERROR n n no custom permission New_Perm in the org/, 'unknown to the branch and the org: a misspelling');
  put(bare, 'customPermissions/New_Perm.customPermission-meta.xml', '<CustomPermission><label>n</label></CustomPermission>');
  assert.match((await noRow(bare)).out[0], /^FAIL n shown /, 'on the branch, in no set: the org cannot grant it yet');
});

// The project's own namespace, as sfdx-project.json holds it.
const inNamespace = (p, namespace) => fs.writeFileSync(path.join(p.dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0', namespace }));

test('componentVisible: in the project\'s own namespace, a permission or app file on the branch is found without its prefix', { timeout: 30_000 }, async (t) => {
  const p = project(t, [vis('n', { app: 'ns__SfUi_App' })]);
  inNamespace(p, 'ns');
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED.replace('SfUi_See_More', 'ns__New_Perm'));
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', '<PermissionSet><label>x</label></PermissionSet>');
  put(p, 'customPermissions/New_Perm.customPermission-meta.xml', '<CustomPermission><label>n</label></CustomPermission>');
  put(p, 'applications/SfUi_App.app-meta.xml', '<CustomApplication><actionOverrides><actionName>View</actionName><content>SfUi_Dyn_Gated_Page</content><formFactor>Large</formFactor><pageOrSobjectType>SfUiDyn__c</pageOrSobjectType><type>Flexipage</type></actionOverrides></CustomApplication>');
  const o = org({ grantedBy: [], appMd: null });
  const call = o.api.call;
  o.api.call = async (s, q) => (/FROM CustomPermission/.test(decodeURIComponent(q)) ? { records: [] } : call(s, q));
  const r = await run(['verify', '--org', 'x', '--checks', p.file], { api: o.api, sf: async () => assert.fail('a visibility check runs no sf') });
  assert.match(r.out[0], /^FAIL n shown /, `on the branch, in no set: not held, not an ERROR: ${r.out.join('\n')}`);
});

test('componentVisible: in the project\'s own namespace, a branch set that grants the permission by its unprefixed name is read as a grant', { timeout: 30_000 }, async (t) => {
  const p = project(t, [vis('n')]);
  inNamespace(p, 'ns');
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED.replace('SfUi_See_More', 'ns__SfUi_See_More'));
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  const r = await gov(p);
  assert.match(r.out[0], /^PASS n shown /, r.out.join('\n'));
});

test('componentVisible: a component not placed, or placed twice, is an ERROR', { timeout: 30_000 }, async (t) => {
  const missing = project(t, [vis('m', { component: 'c:nope' })]);
  put(missing, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  assert.match((await gov(missing)).out[0], /^ERROR m m c:nope is not placed on SfUi_Dyn_Gated_Page/);
  const twice = project(t, [vis('d')]);
  put(twice, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED.replace('</FlexiPage>', '').replace(/(<flexiPageRegions>[\s\S]*?<name>gatedTabContent<\/name>[\s\S]*?<\/flexiPageRegions>)/, '$1$1') + '</FlexiPage>');
  assert.match((await gov(twice)).out[0], /^ERROR d d c:sfUiMore is placed 2 times/);
});

test('componentVisible: a persona that cannot open the app is an ERROR per case naming the persona and the app; one that can keeps its verdict', { timeout: 30_000 }, async (t) => {
  const p = project(t, [vis('v')]);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  // Control: the profile's own set gives the app, so the verdict is the rule's.
  assert.deepEqual((await gov(p)).out.slice(0, 2).map((l) => l.split(' (')[0]), ['PASS v shown', 'PASS v hidden']);
  const none = await gov(p, org({ grantedBy: [], appSets: [] }));
  assert.equal(none.code, 1);
  assert.deepEqual(none.out.slice(0, 2), ['ERROR v shown Standard Platform User + SfUi_Probe cannot open app SfUi_App: its profile and permission sets give no visibility of it (requirement: req v)', 'ERROR v hidden Standard Platform User + SfUi_Probe cannot open app SfUi_App: its profile and permission sets give no visibility of it (requirement: req v)'], none.out.join('\n'));
  // Another app's TabSet row is no visibility of this one.
  assert.match((await gov(p, org({ grantedBy: [], appMenu: [{ ApplicationId: '02uAPP', Name: 'SfUi_B', NamespacePrefix: null }] }))).out[0], /^ERROR v shown .* cannot open app SfUi_App/);
  // The app is named only through the TabSet rows' ids: an AppMenuItem row of an app no row gives is no visibility.
  assert.match((await gov(p, org({ grantedBy: [], appMenu: [{ ApplicationId: '02uOTHER', Name: 'SfUi_App', NamespacePrefix: null }] }))).out[0], /^ERROR v shown .* cannot open app SfUi_App/);
  // A standard app's AppMenuItem row carries the standard prefix, which a check does not name.
  const std = project(t, [vis('s', { app: 'LightningSales' })]);
  put(std, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(std, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  assert.match((await gov(std, org({ grantedBy: [], appMd: { ...APP_MD }, appMenu: [{ ApplicationId: '02uAPP', Name: 'LightningSales', NamespacePrefix: 'standard' }] }))).out[0], /^PASS s shown /);
  // A check may name it standard__LightningSales, the spelling the page lookup's CustomApplication row needs.
  const stdNs = project(t, [vis('s', { app: 'standard__LightningSales' })]);
  put(stdNs, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(stdNs, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  assert.match((await gov(stdNs, org({ grantedBy: [], appMd: { ...APP_MD }, appMenu: [{ ApplicationId: '02uAPP', Name: 'LightningSales', NamespacePrefix: 'standard' }] }))).out[0], /^PASS s shown /);
  // Only the standard prefix may be left out: another namespace's app of the same name is not this one.
  assert.match((await gov(p, org({ grantedBy: [], appMenu: [{ ApplicationId: '02uAPP', Name: 'SfUi_App', NamespacePrefix: 'other' }] }))).out[0], /^ERROR v shown .* cannot open app SfUi_App/);
  // A branch set that makes the app visible decides; visible false is no visibility.
  const app = (v) => `<PermissionSet><applicationVisibilities><application>SfUi_App</application><visible>${v}</visible></applicationVisibilities><customPermissions><enabled>true</enabled><name>SfUi_See_More</name></customPermissions></PermissionSet>`;
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', app(true));
  assert.match((await gov(p, org({ grantedBy: [], appSets: [] }))).out[0], /^PASS v shown /);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', app(false));
  assert.match((await gov(p, org({ grantedBy: [], appSets: [] }))).out[0], /^ERROR v shown .* cannot open app SfUi_App/);
  // A branch file writes a standard app standard__X, which a check may name bare, as the org rows allow.
  const svc = project(t, [vis('s', { app: 'LightningService' })]);
  put(svc, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(svc, 'permissionsets/SfUi_Probe.permissionset-meta.xml', app(true).replace('SfUi_App', 'standard__LightningService'));
  assert.match((await gov(svc, org({ grantedBy: [], appSets: [] }))).out[0], /^PASS s shown /);
});

test('componentVisible: a console app also needs Lightning Console User; any other app does not ask for it', { timeout: 30_000 }, async (t) => {
  const p = project(t, [vis('v')]);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  const consoles = [{ DeveloperName: 'SfUi_App', NamespacePrefix: null }];
  const without = await gov(p, org({ grantedBy: [], consoles }));
  assert.equal(without.code, 1);
  assert.equal(without.out[0], 'ERROR v shown Standard Platform User + SfUi_Probe cannot open console app SfUi_App: its profile and permission sets give no Lightning Console User (requirement: req v)', without.out.join('\n'));
  const held = org({ grantedBy: [], consoles }); held.std = true;
  assert.match((await gov(p, held)).out[0], /^PASS v shown /);
  // A branch set's userPermissions gives it too, by its exact name: the org fake above answers any Permissions column.
  const lcu = (name) => SET_CP('SfUi_See_More').replace('</PermissionSet>', `<userPermissions><enabled>true</enabled><name>${name}</name></userPermissions></PermissionSet>`);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', lcu('LightningConsoleAllowedForUser'));
  assert.match((await gov(p, org({ grantedBy: [], consoles }))).out[0], /^PASS v shown /);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', lcu('LightningConsoleUser'));
  assert.match((await gov(p, org({ grantedBy: [], consoles }))).out[0], /^ERROR v shown .* cannot open console app SfUi_App/);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  // Another console app is not this one: no Lightning Console User needed.
  const other = org({ grantedBy: [], consoles: [{ DeveloperName: 'SfUi_B', NamespacePrefix: null }] });
  assert.match((await gov(p, other)).out[0], /^PASS v shown /);
  // A standard console app is named bare or standard__X, as its AppMenuItem row is.
  const std = project(t, [vis('s', { app: 'LightningService' })]);
  put(std, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(std, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  const svc = { grantedBy: [], appMenu: [{ ApplicationId: '02uAPP', Name: 'LightningService', NamespacePrefix: 'standard' }], consoles: [{ DeveloperName: 'LightningService', NamespacePrefix: 'standard' }] };
  assert.match((await gov(std, org(svc))).out[0], /^ERROR s shown .* cannot open console app LightningService/);
  // A branch app file's navType decides over the org: Console asks for the permission, no navType is standard.
  const appXml = (nav) => `<CustomApplication><actionOverrides><actionName>View</actionName><content>SfUi_Dyn_Gated_Page</content><formFactor>Large</formFactor><pageOrSobjectType>SfUiDyn__c</pageOrSobjectType><type>Flexipage</type></actionOverrides>${nav}</CustomApplication>`;
  put(p, 'applications/SfUi_App.app-meta.xml', appXml('<navType>Console</navType>'));
  assert.match((await gov(p, org({ grantedBy: [] }))).out[0], /^ERROR v shown .* cannot open console app SfUi_App/);
  put(p, 'applications/SfUi_App.app-meta.xml', appXml(''));
  assert.match((await gov(p, org({ grantedBy: [], consoles }))).out[0], /^PASS v shown /);
  // An explicit Standard decides, and a navType inside an XML comment is not read.
  put(p, 'applications/SfUi_App.app-meta.xml', appXml('<!-- was <navType>Console</navType> --><navType>Standard</navType>'));
  assert.match((await gov(p, org({ grantedBy: [], consoles }))).out[0], /^PASS v shown /);
  // In namespace ns, ns__SfUi_App finds the branch file written SfUi_App.
  const ns = project(t, [vis('n', { app: 'ns__SfUi_App' })]);
  fs.writeFileSync(path.join(ns.dir, 'sfdx-project.json'), JSON.stringify({ namespace: 'ns', packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
  put(ns, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(ns, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  put(ns, 'applications/SfUi_App.app-meta.xml', appXml('<navType>Console</navType>'));
  assert.match((await gov(ns, org({ grantedBy: [] }))).out[0], /^ERROR n shown .* cannot open console app ns__SfUi_App/);
  // A standard app named bare finds its branch file, written standard__X.
  put(std, 'applications/standard__LightningService.app-meta.xml', appXml('<navType>Standard</navType>'));
  assert.match((await gov(std, org(svc))).out[0], /^PASS s shown /);
  // A standard__ app file with no navType falls back to the org, named bare or standard__X.
  put(std, 'applications/standard__LightningService.app-meta.xml', appXml(''));
  assert.match((await gov(std, org(svc))).out[0], /^ERROR s shown .* cannot open console app LightningService/);
  const full = project(t, [vis('f', { app: 'standard__LightningService' })]);
  put(full, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(full, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  put(full, 'applications/standard__LightningService.app-meta.xml', appXml(''));
  assert.match((await gov(full, org(svc))).out[0], /^ERROR f shown .* cannot open console app standard__LightningService/);
  // An empty navType is no navType: the org still decides.
  put(full, 'applications/standard__LightningService.app-meta.xml', appXml('<navType> </navType>'));
  assert.match((await gov(full, org(svc))).out[0], /^ERROR f shown .* cannot open console app standard__LightningService/);
});

test('componentVisible: the app answer is read once per persona and app in a run', { timeout: 30_000 }, async (t) => {
  const p = project(t, [vis('a'), vis('b'), vis('c', { app: 'SfUi_B' })]);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  const o = org({ grantedBy: [] });
  const r = await gov(p, o);
  assert.deepEqual(r.out.filter((l) => / shown /.test(l)).map((l) => l.split(' (')[0]), ['PASS a shown', 'PASS b shown', 'PASS c shown'], r.out.join('\n'));
  assert.equal(o.asked.filter((q) => /SetupEntityType = 'TabSet'/.test(q)).length, 2, o.asked.join('\n'));
  // The org's console apps are one list for the run, read once for both apps.
  assert.equal(o.asked.filter((q) => /FROM AppDefinition/.test(q)).length, 1, o.asked.join('\n'));
  // A failed console read is not kept either: the next app asks again.
  const c = org({ grantedBy: [] });
  const cCall = c.api.call;
  let cFailed = false;
  c.api.call = async (s, q) => { if (/FROM AppDefinition/.test(decodeURIComponent(q)) && !cFailed) { cFailed = true; throw new Error('boom'); } return cCall(s, q); };
  const cAgain = await gov(p, c);
  assert.match(cAgain.out[0], /^ERROR a .*boom/, cAgain.out.join('\n'));
  assert.deepEqual(cAgain.out.filter((l) => / shown /.test(l)).map((l) => l.split(' (')[0]), ['PASS b shown', 'PASS c shown'], cAgain.out.join('\n'));
  // A failed read is not kept: the next check for the same persona and app asks again.
  const f = org({ grantedBy: [] });
  const call = f.api.call;
  let failed = false;
  f.api.call = async (s, q) => { if (/SetupEntityType = 'TabSet'/.test(decodeURIComponent(q)) && !failed) { failed = true; throw new Error('boom'); } return call(s, q); };
  const again = await gov(p, f);
  assert.match(again.out[0], /^ERROR a .*boom/, again.out.join('\n'));
  assert.match(again.out.find((l) => l.startsWith('PASS b ') || l.startsWith('ERROR b ')), /^PASS b shown/, again.out.join('\n'));
});

test('matrix: a persona that cannot open the app is an ERROR line, and the matrix goes on, red', { timeout: 30_000 }, async (t) => {
  const r = await mat(matrixProject(t, [vis('a'), vis('b', { persona: readPersona })]), org({ grantedBy: [], appSets: [] }));
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.deepEqual(r.out.slice(1, 3), ['Standard Platform User + SfUi_Probe: ERROR Standard Platform User + SfUi_Probe cannot open app SfUi_App: its profile and permission sets give no visibility of it', 'Standard Platform User + SfUi_Probe_Read: ERROR Standard Platform User + SfUi_Probe_Read cannot open app SfUi_App: its profile and permission sets give no visibility of it'], r.out.join('\n'));
  assert.match(r.out.at(-1), /^matrix 1 component\(s\), 0 cells, 0 UNKNOWN, 2 ERROR/);
});

test('componentVisible: a standard permission is read from the set\'s column, and a name that is not one is refused', { timeout: 30_000 }, async (t) => {
  const rule = (name) => GATED.replace('{!$Permission.CustomPermission.SfUi_See_More}', `{!$Permission.StandardPermission.${name}}`);
  const cases = [{ name: 'shown', record: { Level__c: 'High', Note__c: 'open' }, expect: { visible: true } }, { name: 'hidden', record: { Level__c: 'Low', Note__c: 'open' }, expect: { visible: false } }];
  const run1 = async (name, std) => {
    const p = project(t, [vis('s', { cases })]);
    put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', rule(name));
    put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', '<PermissionSet><label>x</label></PermissionSet>');
    const o = org({}); o.std = std;
    return gov(p, o);
  };
  assert.match((await run1('ViewSetup', true)).out[0], /^PASS s shown/);
  assert.match((await run1('ViewSetup', false)).out[0], /^FAIL s shown/);
  assert.match((await run1('View_Setup', true)).out[0], /^ERROR s s .*not a standard permission name/);
});

test('componentVisible and pageRequired: a group\'s muting set takes away a standard permission and a field read its member grants', { timeout: 30_000 }, async (t) => {
  const rule = GATED.replace('{!$Permission.CustomPermission.SfUi_See_More}', '{!$Permission.StandardPermission.ViewSetup}');
  const cases = [{ name: 'shown', record: { Level__c: 'High', Note__c: 'open' }, expect: { visible: true } }, { name: 'hidden', record: { Level__c: 'Low', Note__c: 'open' }, expect: { visible: false } }];
  const std = async (muted) => {
    const p = project(t, [vis('s', { cases, persona: { profile: 'Standard Platform User', permissionSets: ['Grp'] } })]);
    put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', rule);
    put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', '<PermissionSet><userPermissions><enabled>true</enabled><name>ViewSetup</name></userPermissions></PermissionSet>');
    const o = org({ groupSet: true, members: [['Grp', 'SfUi_Probe'], ['Grp', null]] });
    const call = o.api.call;
    // The org's muting set holds ViewSetup when muted; its column is read from MutingPermissionSet, not PermissionSet.
    o.api.call = async (x, q) => (/FROM MutingPermissionSet WHERE Id IN \('0QMm1'\) AND PermissionsViewSetup = true/.test(decodeURIComponent(q)) ? { records: muted ? [{ Id: '0QMm1' }] : [] } : call(x, q));
    return gov(p, o);
  };
  assert.match((await std(true)).out[0], /^FAIL s shown/, 'muted');
  assert.match((await std(false)).out[0], /^PASS s shown/, 'control: not muted');
  const page = (muteXml) => {
    const p = pageProject(t, LAYOUT_XML('Required'));
    const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
    c.checks[0].persona = { profile: 'Standard Platform User', permissionSets: ['Grp'] };
    fs.writeFileSync(p.file, JSON.stringify(c));
    const fls = '<fieldPermissions><editable>false</editable><field>SfUiTyped__c.Size__c</field><readable>true</readable></fieldPermissions>';
    put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', `<PermissionSet>${fls}</PermissionSet>`);
    put(p, 'mutingpermissionsets/Mute.mutingpermissionset-meta.xml', muteXml(fls));
    return go(p, org({ readable: false, groupSet: true, members: [['Grp', 'SfUi_Probe'], ['Grp', null]] }));
  };
  // A field read mute needs editable muted too: readable alone stores no row (measured 2026-12-01).
  assert.match((await page((f) => `<MutingPermissionSet>${f.replace('<editable>false<', '<editable>true<')}</MutingPermissionSet>`)).out[0], /^FAIL size Size__c Standard Platform User \+ Grp cannot read Size__c/);
  assert.match((await page(() => '<MutingPermissionSet/>')).out[0], /^PASS size Size__c .*readable from branch permission set SfUi_Probe in group Grp; not checked: /, 'control: nothing muted');
});

test('a muting set takes away Read only by its read flag: muted Edit, View All or Modify All leaves Read, and its row alone decides nothing', { timeout: 30_000 }, async (t) => {
  const FLS = (edit, read) => `<fieldPermissions><editable>${edit}</editable><field>SfUiTyped__c.Size__c</field><readable>${read}</readable></fieldPermissions>`;
  const field = (mute) => {
    const p = pageProject(t, LAYOUT_XML('Required'));
    const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
    c.checks[0].persona = { profile: 'Standard Platform User', permissionSets: ['Grp'] };
    fs.writeFileSync(p.file, JSON.stringify(c));
    put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', `<PermissionSet>${FLS(true, true)}</PermissionSet>`);
    put(p, 'mutingpermissionsets/Mute.mutingpermissionset-meta.xml', `<MutingPermissionSet>${mute}</MutingPermissionSet>`);
    return go(p, org({ readable: false, groupSet: true, members: [['Grp', 'SfUi_Probe'], ['Grp', null]] }));
  };
  assert.match((await field(FLS(true, false))).out[0], /^PASS size Size__c .*readable from branch permission set SfUi_Probe in group Grp/, 'Edit muted: Read stays');
  assert.match((await field(FLS(true, true))).out[0], /^FAIL size Size__c Standard Platform User \+ Grp cannot read Size__c/, 'control: Read muted');
  assert.match((await field('')).out[0], /^PASS size Size__c /, 'control: nothing muted');
  const OBJ = (flags) => `<objectPermissions>${flags}<object>SfUiGate__c</object></objectPermissions>`;
  const object = async (mute) => {
    const p = project(t, [gateCheck('o', { persona: { profile: 'System Administrator', permissionSets: ['Grp'] } })]);
    put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
    put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', `<PermissionSet>${OBJ('<allowRead>true</allowRead><modifyAllRecords>true</modifyAllRecords><viewAllRecords>true</viewAllRecords>')}</PermissionSet>`);
    put(p, 'mutingpermissionsets/Mute.mutingpermissionset-meta.xml', `<MutingPermissionSet>${mute}</MutingPermissionSet>`);
    return (await gov(p, org({ objectReadable: false, readable: true, describe: GATE_FIELDS, groupSet: true, members: [['Grp', 'SfUi_Probe'], ['Grp', null]] }))).out[0];
  };
  assert.match(await object(OBJ('<allowRead>false</allowRead><modifyAllRecords>true</modifyAllRecords>')), /^PASS o high/, 'Modify All muted: Read stays');
  assert.match(await object(OBJ('<allowRead>false</allowRead><viewAllRecords>true</viewAllRecords>')), /^PASS o high/, 'View All muted: Read stays');
  assert.match(await object(OBJ('<allowRead>true</allowRead>')), /^FAIL o high .*cannot read SfUiGate__c/, 'control: Read muted');
  assert.match(await object(''), /^PASS o high/, 'control: nothing muted');
  // Members org-only and granting nothing: a muting file's row for a branch object must not turn UNKNOWN into hidden.
  const unknown = async (mute) => {
    const p = project(t, [gateCheck('t', { persona: { profile: 'Standard User', permissionSets: ['Grp'] } })]);
    put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
    put(p, 'objects/SfUiGate__c/SfUiGate__c.object-meta.xml', FX('objects/SfUiGate__c/SfUiGate__c.object-meta.xml'));
    put(p, 'mutingpermissionsets/Mute.mutingpermissionset-meta.xml', mute);
    return (await gov(p, org({ objectReadable: false, objectRows: false, groupSet: true, members: [['Grp', 'OrgOnly'], ['Grp', null]] }))).out[0];
  };
  assert.match(await unknown(`<MutingPermissionSet>${OBJ('<allowRead>false</allowRead><allowEdit>true</allowEdit>')}</MutingPermissionSet>`), /^NEEDS BROWSER t high UNKNOWN/, 'a muting row alone');
  assert.match(await unknown('<MutingPermissionSet/>'), /^NEEDS BROWSER t high UNKNOWN/, 'control: empty muting file');
});

test('a record type only the branch adds: a FlexiPage and a componentVisible check agree, a layout check says why it cannot', { timeout: 30_000 }, async (t) => {
  const RT = (active) => `<RecordType><active>${active}</active><label>New</label></RecordType>`;
  const vis = async (active) => {
    const p = project(t, [gateCheck('r', { recordType: 'New_RT' })]);
    put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
    if (active != null) put(p, 'objects/SfUiGate__c/recordTypes/New_RT.recordType-meta.xml', RT(active));
    return (await gov(p, org({ typed: ['Beta_Type'] }))).out[0];
  };
  assert.match(await vis(true), /^PASS r high/, 'componentVisible, active branch file');
  assert.match(await vis(false), /^ERROR r r no active record type New_RT on SfUiGate__c/, 'control: inactive branch file');
  assert.match(await vis(null), /^ERROR r r no record type New_RT on SfUiGate__c/, 'control: no file, no org row');
  const p = pageProject(t, LAYOUT_XML('Required'));
  const c = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  c.checks[0].recordType = 'New_RT';
  fs.writeFileSync(p.file, JSON.stringify(c));
  put(p, 'objects/SfUiTyped__c/recordTypes/New_RT.recordType-meta.xml', RT(true));
  assert.match((await go(p, org({ typed: true }))).out[0], /^ERROR size Size__c New_RT is on the branch only; the layout assignment is read from the org's profile/);
});

test('a group with no members grants nothing and is no ERROR, from the org or from a branch group file', { timeout: 30_000 }, async (t) => {
  const empty = await goc(grpCheck(t, null), org({ apexClass: CLS, groupSet: true, members: [] }));
  assert.match(empty.out[0], /^FAIL g SfUiProbeController Standard Platform User \+ Grp cannot call/, empty.out.join('\n'));
  assert.match((await goc(grpCheck(t, null), org({ apexClass: CLS, groupSet: true, members: [], grantedBy: ['0PSnamed'] }))).out[0], /^PASS g /, 'control: its own set grants');
  assert.match((await goc(grpCheck(t, null), org({ apexClass: CLS, setFound: false, members: [] }))).out[0], /^ERROR g .*not found: Grp/, 'control: no set or group of that name');
  const filed = grpCheck(t, null);
  put(filed, 'permissionsetgroups/Grp.permissionsetgroup-meta.xml', '<PermissionSetGroup><label>G</label></PermissionSetGroup>');
  assert.match((await goc(filed, org({ apexClass: CLS, groupSet: true, members: [], grantedBy: ['0PSnamed'] }))).out[0], /^FAIL g SfUiProbeController .* cannot call/, 'the branch file decides, over the org set that would grant');
});

test('componentVisible: a permission the second placement of a field reads is fetched for it', { timeout: 30_000 }, async (t) => {
  const second = '<itemInstances>\n            <fieldInstance>\n                <fieldItem>Record.Note__c</fieldItem>\n                <identifier>RecordNoteField2</identifier>\n                <visibilityRule><criteria><leftValue>{!$Permission.StandardPermission.ViewSetup}</leftValue><operator>EQUAL</operator><rightValue>true</rightValue></criteria></visibilityRule>\n            </fieldInstance>\n        </itemInstances>\n        <name>Facet-gate-col1</name>';
  const cases = [{ name: 'low', record: { Level__c: 'Low', Note__c: 'n' }, expect: { visible: true } }, { name: 'section', record: { Level__c: 'High', Note__c: 'y' }, expect: { visible: false } }];
  const once = async (held) => {
    const p = project(t, [gateCheck('f', { component: undefined, action: undefined, field: 'Note__c', cases })]);
    put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE.replace('<name>Facet-gate-col1</name>', second));
    const o = org({ readable: ['Level__c', 'Note__c'], describe: GATE_FIELDS });
    o.std = held;
    return (await gov(p, o)).out[0];
  };
  assert.match(await once(true), /^PASS f low/, 'shown by the second placement, as the persona holds ViewSetup');
  assert.match(await once(false), /^FAIL f low Note__c is hidden/, 'control: not held');
});

// ---- matrix ----
const mat = (p, o = org({ grantedBy: [] })) => {
  const call = o.api.call;
  o.api.call = async (s, q) => (/FROM CustomPermission/.test(decodeURIComponent(q)) ? { records: [{ Id: '01qCP' }] } : call(s, q));
  return run(['verify', '--org', 'x', '--checks', p.file, '--matrix'], { api: o.api, sf: async () => assert.fail('a matrix runs no sf') });
};
const matrixProject = (t, checks, bundle) => {
  const p = project(t, checks);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  put(p, 'permissionsets/SfUi_Probe_Read.permissionset-meta.xml', '<PermissionSet><label>x</label></PermissionSet>');
  if (bundle) { put(p, 'lwc/sfUiMore/sfUiMore.js', bundle.js); put(p, 'lwc/sfUiMore/sfUiMore.html', bundle.html); }
  return p;
};
const readPersona = { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe_Read'] };

test('matrix: every persona of the checks against every state, whatever each expects', { timeout: 30_000 }, async (t) => {
  const p = matrixProject(t, [vis('a'), vis('b', { persona: readPersona })]);
  const r = await mat(p);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.deepEqual(r.out, [
    'matrix SfUi_App SfUi_Dyn_Gated_Page c:sfUiMore: shown | hidden',
    'Standard Platform User + SfUi_Probe: shown | hidden',
    'Standard Platform User + SfUi_Probe_Read: hidden | hidden',
    'matrix 1 component(s), 4 cells, 0 UNKNOWN',
  ]);
});

// The matrix lists states, not a check's arms: a ruled target with a shown case alone still gets its cells.
test('matrix: a check with only a shown case on a ruled target gives cells, not an ERROR', { timeout: 30_000 }, async (t) => {
  const r = await mat(matrixProject(t, [vis('a', { cases: [vis('a').cases[0]] })]));
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.deepEqual(r.out, ['matrix SfUi_App SfUi_Dyn_Gated_Page c:sfUiMore: shown', 'Standard Platform User + SfUi_Probe: shown', 'matrix 1 component(s), 1 cells, 0 UNKNOWN']);
});

test('matrix: checks that differ in app or recordType are separate groups, each resolved in its own app', { timeout: 30_000 }, async (t) => {
  const r = await matx(matrixProject(t, [vis('a', { recordType: 'Beta_Type' }), vis('b', { app: 'SfUi_B', recordType: 'Beta_Type' }), vis('c', { recordType: 'Alpha_Type' })]), [], {}, { typed: ['Beta_Type', 'Alpha_Type'] });
  assert.match(r.out.at(-1), /^matrix 3 component\(s\), 6 cells/, r.out.join('\n'));
  assert.equal(r.out.filter((l) => /^matrix SfUi/.test(l)).length, 3, r.out.join('\n'));
});

test('matrix: a state the rule cannot settle is UNKNOWN and counted, and no componentVisible check is bad usage', { timeout: 30_000 }, async (t) => {
  const p = matrixProject(t, [vis('a', { cases: [{ name: 'no record', expect: { visible: true } }, { name: 'low', record: { Level__c: 'Low' }, expect: { visible: false } }] })]);
  const r = await mat(p);
  assert.deepEqual(r.out.slice(1), ['Standard Platform User + SfUi_Probe: UNKNOWN | hidden', 'matrix 1 component(s), 2 cells, 1 UNKNOWN']);
  const none = await mat(project(t, [rec('r', [F_X])]));
  assert.equal(none.code, 2);
  assert.match(none.out[0], /^no componentVisible check to build a matrix from/);
});

test('matrix: a static customPermission gate in the bundle is added per persona, a mixed one is NOT_STATIC', { timeout: 30_000 }, async (t) => {
  const js = (body) => ({ js: `import has from '@salesforce/customPermission/SfUi_See_More';\nexport default class C {\n${body}\n}`, html: '<template><p lwc:if={show}></p></template>' });
  const plain = await mat(matrixProject(t, [vis('a'), vis('b', { persona: readPersona })], js('get show() { return has; }')));
  assert.equal(plain.out.at(-2), 'lwc gate SfUi_See_More: Standard Platform User + SfUi_Probe shown | Standard Platform User + SfUi_Probe_Read hidden', plain.out.join('\n'));
  const mixed = await mat(matrixProject(t, [vis('a')], js('get show() { return has && this.x; }')));
  assert.match(mixed.out.at(-2), /^NOT_STATIC lwc gate SfUi_See_More: .*mixes/, mixed.out.join('\n'));
});

test('matrix: two states with one name but different records are two columns, and a negated gate flips shown and hidden', { timeout: 30_000 }, async (t) => {
  const other = vis('b', { cases: [{ name: 'shown', record: { Level__c: 'Mid', Note__c: 'open' }, expect: { visible: false } }, { name: 'x', record: { Level__c: 'High', Note__c: 'open' }, expect: { visible: true } }] });
  const r = await mat(matrixProject(t, [vis('a'), other]));
  assert.equal(r.out[0], 'matrix SfUi_App SfUi_Dyn_Gated_Page c:sfUiMore: shown | hidden | shown (2)');
  assert.equal(r.out[1], 'Standard Platform User + SfUi_Probe: shown | hidden | hidden');
  const js = "import has from '@salesforce/customPermission/SfUi_See_More';\nexport default class C {\nget show() { return has; }\n}";
  const neg = await mat(matrixProject(t, [vis('a')], { js, html: '<template><p lwc:if={!show}></p></template>' }));
  assert.equal(neg.out.at(-2), 'lwc gate SfUi_See_More: Standard Platform User + SfUi_Probe hidden');
});

// ---- componentVisible: dynamic actions and fields ----
const GATE = fs.readFileSync(path.join(__dirname, 'fixture', D, 'flexipages', 'SfUi_Gate_Record_Page.flexipage-meta.xml'), 'utf8');
const gateCheck = (id, extra = {}) => ({ id, kind: 'componentVisible', requirement: `req ${id}`, covers: ['flexipages/SfUi_Gate_Record_Page'], persona: { profile: 'System Administrator', permissionSets: [] }, object: 'SfUiGate__c', app: 'SfUi_App', flexiPage: 'SfUi_Gate_Record_Page', component: 'force:highlightsPanel', action: 'Delete',
  cases: [{ name: 'high', record: { Level__c: 'High' }, expect: { visible: true } }, { name: 'low', record: { Level__c: 'Low' }, expect: { visible: false } }], ...extra });
const gateRun = async (t, c, page = GATE) => {
  const p = project(t, [c]);
  put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', page);
  return gov(p);
};

const PROBE_GATED = (t, extra, flexi = GATED) => { const p = project(t, [vis('v', extra)]); put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', flexi); return p; };
const HIGH = { Level__c: 'High', Note__c: 'open' };

test('componentVisible: a PASS that rests on a permission only a session-based set gives is NEEDS BROWSER, shown or hidden; another source, or a FAIL, is unchanged', { timeout: 30_000 }, async (t) => {
  const held = { sessionSets: ['SfUi_Probe'], grantedBy: ['0PSnamed'] };
  const go1 = async (o, extra, flexi) => (await gov(PROBE_GATED(t, extra, flexi), org(o))).out;
  const out = await go1(held);
  assert.ok(out[0].startsWith(`NEEDS BROWSER v shown ${onlyProbe('c:sfUiMore shown', 'hidden')} (page SfUi_Dyn_Gated_Page `), out[0]);
  assert.match(out[1], /^PASS v hidden /, 'hidden by the record in any session');
  assert.match((await go1({ ...held, sessionSets: [] }))[0], /^PASS v shown /, 'control: the same set needing no activation');
  assert.match((await go1({ ...held, grantedBy: ['0PSprofile', '0PSnamed'] }))[0], /^PASS v shown /, 'the profile holds it too: no session needed');
  // The case sets the permission itself, so the persona's set decides nothing.
  assert.match((await go1(held, { cases: [{ name: 'given', record: HIGH, customPermissions: { SfUi_See_More: true }, expect: { visible: true } }, vis('v').cases[1]] }))[0], /^PASS v given /);
  assert.match((await go1(held, { cases: [vis('v').cases[0], { name: 'no', record: HIGH, expect: { visible: false } }] }))[1], /^FAIL v no c:sfUiMore is shown, the requirement says hidden/, 'an unexpected yes stays a FAIL');
  // A rule on the permission not held: the set hides the component, which any other session shows.
  const not = GATED.replace('<rightValue>true</rightValue>', '<rightValue>false</rightValue>');
  assert.notEqual(not, GATED);
  const hides = { cases: [{ name: 'low', record: HIGH, customPermissions: { SfUi_See_More: false }, expect: { visible: true } }, { name: 'held', record: HIGH, expect: { visible: false } }] };
  const hid = (await go1(held, hides, not))[1];
  assert.ok(hid.startsWith(`NEEDS BROWSER v held ${onlyProbe('c:sfUiMore hidden', 'shown')} (`), hid);
  assert.match((await go1({ ...held, sessionSets: [] }, hides, not))[1], /^PASS v held /, 'control: the same set needing no activation');
  // An UNKNOWN is handed off already, and says what a Login As session may lack.
  const unknown = { cases: [{ name: 'no level', record: { Note__c: 'open' }, expect: { visible: true } }, vis('v').cases[1]] };
  assert.match((await go1(held, unknown))[0], /^NEEDS BROWSER v no level UNKNOWN: .* not measured; sf_login_as runs no login flow, so its session may not activate SfUi_Probe: hidden there is not a FAIL \(/);
  assert.match((await go1({ ...held, sessionSets: [] }, unknown))[0], /^NEEDS BROWSER v no level UNKNOWN: .* not measured \(/, 'control');
  // The words say what a session without the set shows, whatever the case expects.
  const open = { cases: [vis('v').cases[0], { name: 'open', record: { Note__c: 'open' }, expect: { visible: false } }] };
  assert.match((await go1(held, open))[1], /^NEEDS BROWSER v open UNKNOWN: .*may not activate SfUi_Probe: hidden there is not a FAIL \(/);
  const either = GATED.replace('1 AND 2</booleanFilter>', '1 OR 2</booleanFilter>').replace('<rightValue>true</rightValue>', '<rightValue>false</rightValue>');
  assert.match((await go1(held, open, either))[1], /^NEEDS BROWSER v open UNKNOWN: .*may not activate SfUi_Probe: shown there is not a FAIL \(/);
  // A standard permission, from a branch set file that needs activation.
  const std = PROBE_GATED(t, {}, GATED.replace('CustomPermission.SfUi_See_More', 'StandardPermission.ViewSetup'));
  const file = (on) => put(std, 'permissionsets/SfUi_Probe.permissionset-meta.xml', `<PermissionSet><hasActivationRequired>${on}</hasActivationRequired><userPermissions><enabled>true</enabled><name>ViewSetup</name></userPermissions></PermissionSet>`);
  file(true);
  assert.match((await gov(std)).out[0], /^NEEDS BROWSER v shown session-based source: /);
  file(false);
  assert.match((await gov(std)).out[0], /^PASS v shown /);
});

test('componentVisible: a PASS that rests on an object or field read only a session-based set gives is NEEDS BROWSER', { timeout: 30_000 }, async (t) => {
  const note = { component: undefined, action: undefined, field: 'Note__c' };
  const cases = [{ name: 'high', record: HIGH_NOTE, expect: { visible: true } }, { name: 'low', record: { Level__c: 'Low', Note__c: null }, expect: { visible: false } }];
  // reads: the set ids that hold the object's row, and each field's.
  const go1 = async ({ object = ['0PSprofile'], level = ['0PSprofile'], own = ['0PSprofile'], sessionSets = ['SfUi_Probe'], std, set }, extra = {}) => {
    const p = project(t, [gateCheck('g', { persona: { ...NAMED, permissionSets: ['SfUi_Probe', ...(set ? ['Other'] : [])] }, cases, ...extra })]);
    put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
    if (set) put(p, 'permissionsets/Other.permissionset-meta.xml', set);
    const o = org({ describe: GATE_FIELDS, sessionSets });
    o.std = std;
    const call = o.api.call;
    o.api.call = async (s, q) => {
      const text = decodeURIComponent(q);
      const ids = !/ParentId IN/.test(text) ? null : /FROM ObjectPermissions/.test(text) ? object : /\.Level__c'/.test(text) ? level : /\.Note__c'/.test(text) ? own : null;
      return ids ? { records: ids.some((x) => text.includes(`'${x}'`)) ? [{ Id: '01k' }] : [] } : call(s, q);
    };
    return (await gov(p, o)).out;
  };
  const N = ['0PSnamed'];
  const handed = (line, what) => assert.ok(line.startsWith(`NEEDS BROWSER g high ${onlyProbe(`${what} shown`, 'hidden')} (`), line);
  const DELETE = 'Delete on force:highlightsPanel';
  assert.match((await go1({}))[0], /^PASS g high /, 'control: the profile reads all of it');
  // The object, a field the rule reads, and the field the check names.
  const obj = await go1({ object: N });
  handed(obj[0], DELETE);
  assert.match(obj[1], /^PASS g low /, 'hidden in any session');
  assert.match((await go1({ object: N, sessionSets: [] }))[0], /^PASS g high /, 'control: the same set needing no activation');
  handed((await go1({ level: N }))[0], DELETE);
  handed((await go1({ own: N }, note))[0], 'Note__c');
  assert.match((await go1({ level: N, own: N, sessionSets: [] }, note))[0], /^PASS g high /, 'control');
  // Another source that reads every object, or every field of this one, reads it outside the session.
  assert.match((await go1({ object: N, std: true }))[0], /^PASS g high /, 'View or Modify All Data on the profile');
  const set = '<PermissionSet><objectPermissions><allowRead>true</allowRead><object>SfUiGate__c</object><viewAllFields>true</viewAllFields></objectPermissions></PermissionSet>';
  assert.match((await go1({ level: N, own: N, set }, note))[0], /^PASS g high /, 'View All Fields in another set');
  assert.match((await go1({ level: N, own: N, set: set.replace('<viewAllFields>true', '<viewAllFields>false') }, note))[0], /^NEEDS BROWSER g high /, 'control: no View All Fields');
});

test('componentVisible: a PASS in an app, or a console, only a session-based set opens is NEEDS BROWSER; a hidden one stays a PASS', { timeout: 30_000 }, async (t) => {
  const free = { sessionSets: ['SfUi_Probe'], grantedBy: ['0PSprofile'] };
  const go1 = async (o, set) => {
    const p = PROBE_GATED(t, {});
    if (set) put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', set);
    return (await gov(p, org({ ...free, ...o }))).out;
  };
  const line = `NEEDS BROWSER v shown ${onlyProbe('c:sfUiMore shown', 'hidden')} (`;
  const app = await go1({ appSets: ['0PSnamed'] });
  assert.ok(app[0].startsWith(line), app[0]);
  assert.match(app[1], /^PASS v hidden /);
  assert.match((await go1({ appSets: ['0PSnamed'], sessionSets: [] }))[0], /^PASS v shown /, 'control: the same set needing no activation');
  assert.match((await go1({ appSets: ['0PSprofile', '0PSnamed'] }))[0], /^PASS v shown /, 'the profile opens it too');
  // An object that no permission row decides is UNKNOWN, and without the app nothing shows.
  const task = { objectReadable: false, objectRows: false };
  assert.match((await go1({ ...task, appSets: ['0PSnamed'] }))[0], /^NEEDS BROWSER v shown UNKNOWN: .*may not activate SfUi_Probe: hidden there is not a FAIL \(/);
  assert.match((await go1(task))[0], /^NEEDS BROWSER v shown UNKNOWN: .* not measured \(/, 'control: the profile opens the app');
  const consoles = [{ DeveloperName: 'SfUi_App', NamespacePrefix: null }];
  const lcu = (on) => `<PermissionSet><hasActivationRequired>${on}</hasActivationRequired><userPermissions><enabled>true</enabled><name>LightningConsoleAllowedForUser</name></userPermissions></PermissionSet>`;
  assert.ok((await go1({ consoles }, lcu(true)))[0].startsWith(line));
  assert.match((await go1({ consoles }, lcu(false)))[0], /^PASS v shown /, 'control');
});

test('componentVisible: with several session-based sources, an answer that some of them can change is NEEDS BROWSER and names them', { timeout: 30_000 }, async (t) => {
  // The rule reads the level, SfUi_See_More from SfUi_Probe and Second_Perm from SfUi_Second: filter combines them, second is what the rule wants of Second_Perm.
  const go1 = async (filter, visible, { second = true, sets = [SET_CP('SfUi_See_More'), SET_CP('Second_Perm')], ...o } = {}) => {
    const more = `<criteria><leftValue>{!$Permission.CustomPermission.Second_Perm}</leftValue><operator>EQUAL</operator><rightValue>${second}</rightValue></criteria>`;
    const p = PROBE_GATED(t, { persona: BOTH, cases: [{ name: 'high', record: HIGH, expect: { visible } }, { name: 'low', record: { ...HIGH, Level__c: 'Low' }, expect: { visible: false } },
      { name: 'given', record: HIGH, customPermissions: { SfUi_See_More: true, Second_Perm: second }, expect: { visible: true } }] },
      GATED.replace('1 AND 2</booleanFilter>', `${filter}</booleanFilter>`).replace(/(SfUi_See_More}[\s\S]*?<\/criteria>)/, `$1${more}`));
    sets.forEach((x, i) => put(p, `permissionsets/${BOTH.permissionSets[i]}.permissionset-meta.xml`, x.replace('</PermissionSet>', '<hasActivationRequired>true</hasActivationRequired></PermissionSet>')));
    return (await gov(p, org({ grantedBy: [], ...o }))).out;
  };
  const names = ([high, low, given], says, sources, miss) => {
    assert.ok(high.includes(visibleBy(sources, `c:sfUiMore ${says}`, miss)), high);
    assert.match(low, /^PASS v low /, 'the record hides it in any session');
    return given;
  };
  // Hidden with the two sets and with none, but SfUi_Probe alone shows it.
  names(await go1('1 AND 2 AND 3', false, { second: false }), 'hidden', BOTH.permissionSets, 'shown');
  assert.match(names(await go1('1 AND 2 AND 3', true), 'shown', BOTH.permissionSets, 'hidden'), /^PASS v given /, 'the case gives both permissions itself');
  names(await go1('1 AND (2 OR 3)', true), 'shown', BOTH.permissionSets, 'hidden');
  assert.match((await go1('1 AND (2 OR 3)', true, { grantedBy: ['0PSprofile'], sets: [SET_CP('SfUi_See_More'), '<PermissionSet></PermissionSet>'] }))[0], /^PASS v high /, 'the profile holds one that is enough');
  // The level read by FLS of one set and by View All Fields of another, both session-based.
  const reads = ['<viewAllFields>true</viewAllFields>', ''].map((x) => `<PermissionSet><objectPermissions><allowRead>true</allowRead><object>SfUiDyn__c</object>${x}</objectPermissions>${x ? '' : '<fieldPermissions><editable>false</editable><field>SfUiDyn__c.Level__c</field><readable>true</readable></fieldPermissions>'}</PermissionSet>`);
  names(await go1('1 AND (2 OR 3)', true, { sets: reads, grantedBy: ['0PSprofile'], fieldGrantIds: [], describe: ['Level__c', 'Note__c'].map((name) => ({ name, permissionable: name === 'Level__c' })) }), 'shown', ['SfUi_Second', 'SfUi_Probe'], 'hidden');
  // No read of the object hides it in any session, also when the permission needs one.
  assert.deepEqual((await go1('1 AND 2 AND 3', false, { objectReadable: false })).slice(0, 2).map((l) => l.slice(0, 11)), ['PASS v high', 'PASS v low ']);
});

test('componentVisible: every combination of up to 10 session-based sources is tried, and above that a PASS is handed off unasked', { timeout: 30_000 }, async (t) => {
  // One custom permission for each set, which the rule wants held, or not held for the sets in not; filter joins criteria 2 on, criterion 1 is the level.
  const named = async (sets, filter, { not = [], visible = true, names = sets, given = {}, low = /^PASS v hidden / } = {}) => {
    const one = GATED.match(/<criteria>(?:(?!<\/criteria>)[\s\S])*SfUi_See_More[\s\S]*?<\/criteria>/)[0];
    const p = PROBE_GATED(t, { persona: { ...NAMED, permissionSets: sets }, cases: [{ ...vis('v').cases[0], customPermissions: given, expect: { visible } }, vis('v').cases[1], ...(visible ? [] : [{ name: 'given', record: HIGH, customPermissions: Object.fromEntries(sets.map((n) => [`${n}_Perm`, !not.includes(n)])), expect: { visible: true } }])] }, GATED.replace(one, sets.map((n) => one.replace('SfUi_See_More', `${n}_Perm`).replace('>true<', `>${!not.includes(n)}<`)).join('')).replace('1 AND 2</booleanFilter>', `1 AND (${filter})</booleanFilter>`));
    for (const n of sets) put(p, `permissionsets/${n}.permissionset-meta.xml`, SET_CP(`${n}_Perm`).replace('</PermissionSet>', '<hasActivationRequired>true</hasActivationRequired></PermissionSet>'));
    const { out } = await gov(p, org({ grantedBy: [] }));
    assert.ok(out[0].includes(visibleBy(names, ...(visible ? ['c:sfUiMore shown', 'hidden'] : ['c:sfUiMore hidden', 'shown']))), out[0]);
    assert.match(out[1], low, 'the record hides it in any session');
  };
  await named(['A', 'B', 'C'], '2 OR (3 AND 4)');
  await named(['A', 'B', 'C', 'D'], '(2 AND 3) OR (4 AND 5)');
  // Only one source alone changes this one, only all but one the next, and only a pair of four the last.
  await named(['A', 'B', 'C'], '2 AND 3 AND 4', { not: ['B', 'C'], visible: false });
  await named(['A', 'B', 'C'], '2 OR 3 OR 4', { not: ['B', 'C'] });
  await named(['A', 'B', 'C', 'D'], '2 AND 3 AND 4 AND 5', { not: ['C', 'D'], visible: false });
  // The case gives B's permission itself, so B changes nothing and is not named.
  await named(['A', 'B'], '2 AND 3', { given: { B_Perm: true }, names: ['A'] });
  const evaluate = t.mock.method(require('../src/rule'), 'evaluate');
  const calls = async (n, more) => {
    const sets = Array.from({ length: n }, (_, i) => `S${i}`);
    const before = evaluate.mock.callCount();
    await named(sets, sets.map((_, i) => i + 2).join(' OR '), more);
    return evaluate.mock.callCount() - before;
  };
  // Two cases, each with the rule of the component and of its tab.
  assert.equal(await calls(10), 2 * 2 * 1024);
  assert.equal(await calls(11, { low: /^NEEDS BROWSER v hidden .*: shown there is not a FAIL \(/ }), 2 * 2);
});

test('matrix: a cell or a gate that rests on a session-based set names it', { timeout: 30_000 }, async (t) => {
  const js = "import has from '@salesforce/customPermission/SfUi_See_More';\nexport default class C {\nget show() { return has; }\n}";
  const go1 = async (on, extra = {}) => {
    const p = matrixProject(t, [vis('a', extra)], { js, html: '<template><p lwc:if={show}></p></template>' });
    put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More').replace('</PermissionSet>', `<hasActivationRequired>${on}</hasActivationRequired></PermissionSet>`));
    return (await mat(p)).out;
  };
  const who = 'Standard Platform User + SfUi_Probe';
  const rests = `shown (${inWhich(['SfUi_Probe'])})`;
  assert.deepEqual((await go1(true)).slice(1, 3), [`${who}: ${rests} | hidden`, `lwc gate SfUi_See_More: ${who} ${rests}`]);
  assert.deepEqual((await go1(false)).slice(1, 3), [`${who}: shown | hidden`, `lwc gate SfUi_See_More: ${who} shown`], 'control');
  assert.equal((await go1(true, { cases: [{ name: 'no level', record: { Note__c: 'open' }, expect: { visible: true } }] }))[1], `${who}: UNKNOWN`);
});

// sf_preflight asks whether a component shows, so its one shown case needs no hidden arm (ctx.arms false).
test('componentVisible: a caller that sets arms false gets a verdict on a ruled target from a shown case alone', { timeout: 30_000 }, async (t) => {
  const p = project(t, [gateCheck('d', { cases: [{ name: 'any', record: { Level__c: 'High' }, expect: { visible: true } }] })]);
  put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
  const ctx = (arms) => ({ s: { production: false, orgApiVersion: '68.0' }, api: govApi(org({ grantedBy: [] })), proj: verify.loadProject(p.file), unrun: [], time: {}, ...(arms === false && { arms }) });
  const c = JSON.parse(fs.readFileSync(p.file, 'utf8')).checks[0];
  const [held] = await verify.RUNNERS.componentVisible([c], ctx());
  assert.match(held.error ?? '', /add a case where it does not show/, JSON.stringify(held));
  const [got] = await verify.RUNNERS.componentVisible([c], ctx(false));
  assert.equal(got.status, 'pass', JSON.stringify(got));
});

test('componentVisible: a dynamic action follows its own rule, an action with no rule shows, an action not in the list is an ERROR', { timeout: 30_000 }, async (t) => {
  const r = await gateRun(t, gateCheck('a'));
  assert.deepEqual(r.out.slice(0, 2).map((l) => l.split(' (')[0]), ['PASS a high', 'PASS a low'], r.out.join('\n'));
  assert.match(r.out[0], /action Delete: \{!Record.Level__c\} EQUAL High/);
  const edit = await gateRun(t, gateCheck('e', { action: 'Edit', cases: [{ name: 'low', record: { Level__c: 'Low' }, expect: { visible: true } }, { name: 'never', record: {}, expect: { visible: false } }] }));
  assert.deepEqual(edit.out.slice(0, 2).map((l) => l.split(' (')[0]), ['PASS e low', 'FAIL e never Edit on force:highlightsPanel is shown, the requirement says hidden'], edit.out.join('\n'));
  assert.match((await gateRun(t, gateCheck('m', { action: 'Nope' }))).out[0], /^ERROR m m Nope is not one of the dynamic actions/);
});

test('componentVisible: a target with no rule runs on a shown case alone; a target with a rule still needs a hidden case', { timeout: 30_000 }, async (t) => {
  const one = [{ name: 'any', record: { Level__c: 'Low' }, expect: { visible: true } }];
  const edit = await gateRun(t, gateCheck('e', { action: 'Edit', cases: one }));
  assert.equal(edit.code, 0, edit.out.join('\n'));
  assert.match(edit.out[0], /^PASS e any .*no rule/);
  const del = await gateRun(t, gateCheck('d', { cases: one }));
  assert.equal(del.code, 1, del.out.join('\n'));
  assert.match(del.out[0], /^ERROR d d Delete on force:highlightsPanel has a visibility rule \(action Delete: \{!Record.Level__c\} EQUAL High\): add a case where it does not show/);
  // A field placed twice, once with no rule (in the header, outside the ruled section): a shown case alone runs.
  const header = '<itemInstances><fieldInstance><fieldItem>Record.Note__c</fieldItem><identifier>RecordNoteHeader</identifier></fieldInstance></itemInstances>\n        <name>header</name>';
  const twice = GATE.replace('<name>header</name>', header);
  assert.notEqual(twice, GATE);
  const fp = project(t, [gateCheck('f', { component: undefined, action: undefined, field: 'Note__c', cases: one })]);
  put(fp, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', twice);
  const field = await gov(fp, org({ readable: ['Level__c', 'Note__c'], describe: ['Level__c', 'Note__c'].map((name) => ({ name, permissionable: true })) }));
  assert.match(field.out[0], /^PASS f any .*placed 2 times.*no rule of its own/, field.out.join('\n'));
  // The control arm on a no-rule target is the persona's access: one with no read on the object fails the shown case.
  const bp = project(t, [gateCheck('b', { action: 'Edit', cases: one })]);
  put(bp, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
  const blind = await gov(bp, org({ objectReadable: false }));
  assert.match(blind.out[0], /^FAIL b any .*Edit on force:highlightsPanel is hidden, the requirement says shown/);
});

test('componentVisible: an action hidden from every persona is red whichever way the expectation is read', { timeout: 30_000 }, async (t) => {
  const never = GATE.replace('<rightValue>High</rightValue>', '<rightValue>Nobody</rightValue>');
  const r = await gateRun(t, gateCheck('n'), never);
  assert.equal(r.code, 1);
  assert.match(r.out[0], /^FAIL n high .*Delete on force:highlightsPanel is hidden, the requirement says shown/);
});

test('componentVisible: a field instance follows its rule and its containers\' rules; a blank right value reads as null', { timeout: 30_000 }, async (t) => {
  const f = (id, field, cases) => gateRun(t, gateCheck(id, { component: undefined, action: undefined, field, cases }));
  const note = await f('f', 'Note__c', [{ name: 'high', record: { Level__c: 'High', Note__c: null }, expect: { visible: true } }, { name: 'low', record: { Level__c: 'Low', Note__c: null }, expect: { visible: false } }, { name: 'section rule', record: { Level__c: 'High', Note__c: 'y' }, expect: { visible: false } }]);
  assert.deepEqual(note.out.slice(0, 3).map((l) => l.split(' (')[0]), ['PASS f high', 'PASS f low', 'PASS f section rule'], note.out.join('\n'));
  assert.match(note.out[2], /flexipage_fieldSection: \{!Record.Note__c\} NE y/);
  const clone = await gateRun(t, gateCheck('c', { action: 'Clone', cases: [{ name: 'empty', record: { Note__c: null }, expect: { visible: true } }, { name: 'set', record: { Note__c: 'x' }, expect: { visible: false } }] }));
  assert.deepEqual(clone.out.slice(0, 2).map((l) => l.split(' (')[0]), ['PASS c empty', 'PASS c set'], clone.out.join('\n'));
});

test('componentVisible: a field check reads the exact name over a namespaced one listed first, in the describe and in the Tooling list', { timeout: 30_000 }, async (t) => {
  const p = project(t, [gateCheck('f', { component: undefined, action: undefined, field: 'Size__c', cases: [{ name: 'high', record: { Level__c: 'High', Size__c: null }, expect: { visible: true } }, { name: 'low', record: { Level__c: 'Low', Size__c: null }, expect: { visible: false } }] })]);
  put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE.replaceAll('Note__c', 'Size__c'));
  // Only the exact field (and the rule's Level__c) is readable, so reading pkg__Size__c would hide it.
  const readable = ['Size__c', 'Level__c'];
  const described = org({ grantedBy: [], describe: [{ name: 'pkg__Size__c', permissionable: true }, { name: 'Size__c', permissionable: true }, { name: 'Level__c', permissionable: true }], readable });
  const listed = org({ grantedBy: [], describe: [], fieldDefs: ['pkg__Size__c', 'Size__c', 'Level__c'], readable });
  for (const [why, o] of [['describe', described], ['Tooling', listed]]) {
    const r = await gov(p, o);
    assert.match(r.out[0], /^PASS f high /, `${why}: ${r.out.join('\n')}`);
    const asked = o.asked.filter((q) => /FROM FieldPermissions/.test(q) && /Size__c/.test(q));
    assert.ok(asked.length && asked.every((q) => q.includes("Field = 'SfUiGate__c.Size__c'")), `${why}: ${asked.join('\n')}`);
  }
});

test('componentVisible: BAD_CHECK for a field with a component or action, or a bad field name', () => {
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  assert.deepEqual(verify.badChecks({ checks: [gateCheck('a')] }), []);
  assert.deepEqual(verify.badChecks({ checks: [gateCheck('a', { component: undefined, action: undefined, field: 'Note__c' })] }), []);
  assert.match(bad(gateCheck('a', { field: 'Note__c' })), /^a: a field check names no component or action/);
  assert.match(bad(gateCheck('a', { component: undefined, action: undefined, field: 'No te' })), /^a: field must be a plain API name/);
  assert.match(bad(gateCheck('a', { action: '' })), /^a: action must be an action name/);
});

// ---- componentVisible: object access and field-level security ----
const flsRun = async (t, c, o) => {
  const p = project(t, [c]);
  put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
  return gov(p, o);
};
const HIGH_NOTE = { Level__c: 'High', Note__c: null };
// The org's describe of SfUiGate__c: both fields are permissionable.
const GATE_FIELDS = ['Level__c', 'Note__c'].map((name) => ({ name, permissionable: true }));

test('componentVisible: a persona with no read on the object sees nothing of the page, whatever the rules say', { timeout: 30_000 }, async (t) => {
  const r = await flsRun(t, gateCheck('o', { cases: [{ name: 'high', record: HIGH_NOTE, expect: { visible: true } }, { name: 'low', record: { Level__c: 'Low', Note__c: null }, expect: { visible: false } }] }), org({ objectReadable: false }));
  assert.match(r.out[0], /^FAIL o high .*Delete on force:highlightsPanel is hidden, the requirement says shown.*persona cannot read SfUiGate__c/, r.out.join('\n'));
  assert.match(r.out[1], /^PASS o low/);
});

test('componentVisible: an object no permission set holds a row for (Task, Event, User) is UNKNOWN, not hidden', { timeout: 30_000 }, async (t) => {
  const r = await flsRun(t, gateCheck('t'), org({ objectReadable: false, objectRows: false }));
  assert.match(r.out[0], /^NEEDS BROWSER t high /, r.out.join('\n'));
  assert.equal(r.code, 0);
});

test('componentVisible: a branch set row that grants no read does not decide an object the org holds no row for', { timeout: 30_000 }, async (t) => {
  const p = project(t, [gateCheck('t', { persona: { profile: 'System Administrator', permissionSets: ['SfUi_Probe'] } })]);
  put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', '<PermissionSet><objectPermissions><allowCreate>false</allowCreate><allowRead>false</allowRead><object>SfUiGate__c</object></objectPermissions></PermissionSet>');
  const r = await gov(p, org({ objectReadable: false, objectRows: false }));
  assert.match(r.out[0], /^NEEDS BROWSER t high /, r.out.join('\n'));
});

const DENY_NEW = '<PermissionSet><objectPermissions><allowCreate>false</allowCreate><allowRead>false</allowRead><object>SfUiGate__c</object></objectPermissions></PermissionSet>';
const newObject = (t, profile) => {
  const p = project(t, [gateCheck('t', { persona: { profile, permissionSets: ['SfUi_Probe'] } })]);
  put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
  put(p, 'objects/SfUiGate__c/SfUiGate__c.object-meta.xml', FX('objects/SfUiGate__c/SfUiGate__c.object-meta.xml'));
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', DENY_NEW);
  return p;
};

test('componentVisible: a branch set row that denies read decides an object the branch defines, though the org holds no row for it', { timeout: 30_000 }, async (t) => {
  const r = await gov(newObject(t, 'Standard User'), org({ objectReadable: false, objectRows: false }));
  assert.match(r.out[0], /^FAIL t high .*persona cannot read SfUiGate__c/, r.out.join('\n'));
});

test('componentVisible: View All Data or Modify All Data reads the object, whatever its rows say, as for a grants check', { timeout: 30_000 }, async (t) => {
  for (const allData of ['view', 'modify']) {
    const r = await gov(newObject(t, 'System Administrator'), org({ objectReadable: false, objectRows: false, allData }));
    assert.match(r.out[0], /^PASS t high /, `${allData}: ${r.out.join('\n')}`);
    // An object that the persona's sets hold no row for, and a session-based set that holds the permission.
    const c = gateCheck('v', { persona: NAMED });
    const none = { objectReadable: false, describe: GATE_FIELDS, allData };
    assert.match((await flsRun(t, c, org(none))).out[0], /^PASS v high /, allData);
    assert.match((await flsRun(t, c, org({ ...none, sessionSets: ['SfUi_Probe'], allDataIds: ['0PSnamed'] }))).out[0], /^NEEDS BROWSER v high session-based source: /, allData);
  }
});

// An own-namespace gate check: the object is named with its prefix, the app and the branch files without.
const nsGate = (t, set, o) => {
  const p = project(t, [gateCheck('t', { object: 'ns__SfUiGate__c', persona: { profile: 'System Administrator', permissionSets: ['SfUi_Probe'] } })]);
  inNamespace(p, 'ns');
  put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', set);
  return gov(p, o);
};
const NS_APP = { actionOverrides: [view('SfUi_Gate_Record_Page', 'ns__SfUiGate__c')], profileActionOverrides: [] };

test('componentVisible: in the project\'s own namespace, a branch set that grants read by the unprefixed object name is a grant', { timeout: 30_000 }, async (t) => {
  const grant = '<PermissionSet><objectPermissions><allowRead>true</allowRead><object>SfUiGate__c</object></objectPermissions></PermissionSet>';
  const r = await nsGate(t, grant, org({ objectReadable: false, readable: true, describe: GATE_FIELDS, objectName: 'ns__SfUiGate__c', appMd: NS_APP }));
  assert.match(r.out[0], /^PASS t high /, r.out.join('\n'));
});

test('componentVisible: in the project\'s own namespace, a branch set that grants a field by its unprefixed object name is a grant', { timeout: 30_000 }, async (t) => {
  const grant = '<PermissionSet><objectPermissions><allowRead>true</allowRead><object>SfUiGate__c</object></objectPermissions><fieldPermissions><editable>false</editable><field>SfUiGate__c.Level__c</field><readable>true</readable></fieldPermissions></PermissionSet>';
  const r = await nsGate(t, grant, org({ objectReadable: false, readable: false, describe: GATE_FIELDS, objectName: 'ns__SfUiGate__c', appMd: NS_APP }));
  assert.match(r.out[0], /^PASS t high /, r.out.join('\n'));
});

test('componentVisible: the object grant is asked of the describe\'s name, which a namespaced org prefixes', { timeout: 30_000 }, async (t) => {
  const o = org({ readable: true, describe: GATE_FIELDS, objectName: 'ns__SfUiGate__c' });
  const r = await flsRun(t, gateCheck('n'), o);
  assert.match(r.out[0], /^PASS n high/, r.out.join('\n'));
  assert.ok(o.asked.some((q) => q.includes("FROM ObjectPermissions WHERE SobjectType = 'ns__SfUiGate__c'")), o.asked.join('\n'));
});

test('componentVisible: the object is described once per verdict, not once for the page and again for access', { timeout: 30_000 }, async (t) => {
  const o = org({ readable: true, describe: GATE_FIELDS });
  const r = await flsRun(t, gateCheck('d'), o);
  assert.match(r.out[0], /^PASS d high/, r.out.join('\n'));
  assert.equal(o.asked.filter((q) => q.startsWith('/sobjects/')).length, 1, o.asked.join('\n'));
});

test('componentVisible: an administrator with no FLS on the rule\'s field loses the action', { timeout: 30_000 }, async (t) => {
  const cases = [{ name: 'high', record: HIGH_NOTE, expect: { visible: true } }, { name: 'low', record: { Level__c: 'Low', Note__c: null }, expect: { visible: false } }];
  const withFls = await flsRun(t, gateCheck('a', { cases }), org({ readable: true, describe: GATE_FIELDS }));
  assert.deepEqual(withFls.out.slice(0, 2).map((l) => l.split(' (')[0]), ['PASS a high', 'PASS a low'], withFls.out.join('\n'));
  const without = await flsRun(t, gateCheck('a', { cases }), org({ readable: ['Note__c'], describe: GATE_FIELDS }));
  assert.match(without.out[0], /^FAIL a high .*Delete on force:highlightsPanel is hidden, the requirement says shown.*persona cannot read level__c/i, without.out.join('\n'));
  assert.equal(without.code, 1);
});

test('componentVisible: a field with no FLS for the persona is hidden, and a path across objects is UNKNOWN', { timeout: 30_000 }, async (t) => {
  const f = (readable, cases) => flsRun(t, gateCheck('f', { component: undefined, action: undefined, field: 'Note__c', cases }), org({ readable, describe: GATE_FIELDS }));
  const cases = [{ name: 'high', record: HIGH_NOTE, expect: { visible: true } }, { name: 'low', record: { Level__c: 'Low', Note__c: null }, expect: { visible: false } }];
  assert.match((await f(['Level__c'], cases)).out[0], /^FAIL f high Note__c is hidden, the requirement says shown/);
  assert.match((await f(['Level__c', 'Note__c'], cases)).out[0], /^PASS f high/);
  // A compound's part (Note__c standing in for BillingCity) is read by its compound's row.
  const part = GATE_FIELDS.map((x) => (x.name === 'Note__c' ? { ...x, compoundFieldName: 'Whole__c' } : x));
  assert.match((await flsRun(t, gateCheck('f', { component: undefined, action: undefined, field: 'Note__c', cases }), org({ readable: ['Level__c', 'Whole__c'], describe: part }))).out[0], /^PASS f high/);
  const cross = GATE.replace('{!Record.Level__c}</leftValue>\n                            <operator>NE</operator>', '{!Record.Owner.Name}</leftValue>\n                            <operator>NE</operator>');
  const p = project(t, [gateCheck('x', { component: undefined, action: undefined, field: 'Note__c', cases: [{ name: 'a', record: { ...HIGH_NOTE, Owner: { Name: 'x' } }, expect: { visible: true } }, { name: 'b', record: { ...HIGH_NOTE, Owner: { Name: 'x' } }, expect: { visible: false } }] })]);
  put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', cross);
  assert.match((await gov(p)).out[0], /^NEEDS BROWSER x a /);
});

test('componentVisible: a field placed twice shows where either placement shows, and a component placed twice stays an ERROR', { timeout: 30_000 }, async (t) => {
  // The second Note__c placement shows on Note__c = z, where the first (Level__c NE Low) hides it.
  const second = '<itemInstances>\n            <fieldInstance>\n                <fieldItem>Record.Note__c</fieldItem>\n                <identifier>RecordNoteField2</identifier>\n                <visibilityRule><criteria><leftValue>{!Record.Note__c}</leftValue><operator>EQUAL</operator><rightValue>z</rightValue></criteria></visibilityRule>\n            </fieldInstance>\n        </itemInstances>\n        <name>Facet-gate-col1</name>';
  const twice = GATE.replace('<name>Facet-gate-col1</name>', second);
  assert.notEqual(twice, GATE);
  const cases = [{ name: 'second', record: { Level__c: 'Low', Note__c: 'z' }, expect: { visible: true } }, { name: 'neither', record: { Level__c: 'Low', Note__c: 'n' }, expect: { visible: false } }];
  const p = project(t, [gateCheck('f', { component: undefined, action: undefined, field: 'Note__c', cases })]);
  put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', twice);
  const r = await gov(p, org({ readable: ['Level__c', 'Note__c'], describe: GATE_FIELDS }));
  assert.deepEqual(r.out.slice(0, 2).map((l) => l.split(' (')[0]), ['PASS f second', 'PASS f neither'], r.out.join('\n'));
  assert.match(r.out[0], /placed 2 times, shown where any placement is: RecordNoteField: \{!Record\.Level__c\} NE Low \| RecordNoteField2: \{!Record\.Note__c\} EQUAL z; /, r.out.join('\n'));
  // A second placement with no rule of its own in the same section: said so, and the section's rule once.
  const bare = GATE.replace('<name>Facet-gate-col1</name>', second.replace(/<visibilityRule>.*<\/visibilityRule>\n\s*/, ''));
  assert.ok(!bare.includes('RecordNoteField2</identifier>\n                <visibilityRule>'));
  const pb = project(t, [gateCheck('f', { component: undefined, action: undefined, field: 'Note__c', cases })]);
  put(pb, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', bare);
  const line = (await gov(pb, org({ readable: ['Level__c', 'Note__c'], describe: GATE_FIELDS }))).out[0];
  assert.match(line, /placed 2 times, shown where any placement is: RecordNoteField: \{!Record\.Level__c\} NE Low \| no rule of its own; on every placement: flexipage_fieldSection: \{!Record\.Note__c\} NE y; its evaluator matched the rendered page at the tested release \(checked 270, matched 270\)\) \[predicted\]/, line);
  assert.equal(line.split('flexipage_fieldSection').length, 2, `the section rule once: ${line}`);
  const comp = project(t, [gateCheck('c', { action: undefined, component: 'force:highlightsPanel' })]);
  put(comp, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE.replace(/(<itemInstances>\s*<componentInstance>[\s\S]*?force:highlightsPanel[\s\S]*?<\/itemInstances>)/, '$1$1'));
  assert.match((await gov(comp)).out[0], /^ERROR c c force:highlightsPanel is placed 2 times .*name its identifier/);
});

test('componentVisible: a field the org lacks and no set grants is UNKNOWN, never read as hidden', { timeout: 30_000 }, async (t) => {
  const r = await flsRun(t, gateCheck('n'), org({ readable: false }));
  assert.match(r.out[0], /^NEEDS BROWSER n high /, r.out.join('\n'));
  assert.equal(r.code, 0);
});

// ---- componentVisible: the page the persona resolves to ----
const FX = (rel) => fs.readFileSync(path.join(__dirname, 'fixture', D, rel), 'utf8');
const withApp = (t, c, { app = FX('applications/SfUi_App.app-meta.xml'), object = 'SfUiGate__c' } = {}) => {
  const p = project(t, [c]);
  put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
  if (app) put(p, 'applications/SfUi_App.app-meta.xml', app);
  put(p, `objects/${object}/${object}.object-meta.xml`, FX(`objects/${object}/${object}.object-meta.xml`));
  return p;
};
const landing = (extra) => gateCheck('p', { app: 'SfUi_App', persona: { profile: 'Standard Platform User', permissionSets: ['SfUi_Gate_Access'] }, ...extra });

test('componentVisible: with an app named, the persona\'s resolved page is the one the check reads', { timeout: 30_000 }, async (t) => {
  const r = await gov(withApp(t, landing()), org({ readable: true, describe: GATE_FIELDS }));
  assert.match(r.out[0], /^PASS p high \(page SfUi_Gate_Record_Page from org; branch file;/, r.out.join('\n'));
  const other = await gov(withApp(t, landing({ flexiPage: 'SfUi_Dyn_Gated_Page' })));
  assert.match(other.out[0], /^ERROR p p .*gets SfUi_Gate_Record_Page \(org\) for SfUiGate__c in SfUi_App, not SfUi_Dyn_Gated_Page/, other.out.join('\n'));
  assert.equal(other.code, 1);
});

test('componentVisible: in the project\'s own namespace, the object file is found for an object the check names with its prefix', { timeout: 30_000 }, async (t) => {
  const p = withApp(t, landing({ object: 'ns__SfUiGate__c' }));
  inNamespace(p, 'ns');
  const r = await gov(p, org({ readable: true, describe: GATE_FIELDS, objectName: 'ns__SfUiGate__c' }));
  assert.match(r.out[0], /^PASS p high \(page SfUi_Gate_Record_Page from org; branch file;/, r.out.join('\n'));
});

test('componentVisible: the resolved page matches the check\'s page in another case or with the own namespace prefix', { timeout: 30_000 }, async (t) => {
  for (const content of ['ns__SfUi_Gate_Record_Page', 'sfui_gate_record_page']) {
    const p = project(t, [gateCheck('p')]);
    inNamespace(p, 'ns');
    put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
    const appMd = { actionOverrides: [view(content, 'SfUiGate__c')], profileActionOverrides: [] };
    const r = await gov(p, org({ appMd, readable: true, describe: GATE_FIELDS }));
    assert.match(r.out[0], /^PASS p high /, `${content}: ${r.out.join('\n')}`);
  }
});

test('componentVisible: a check that names its page with the own namespace prefix loads the unprefixed branch file, or asks the org for the bare name', { timeout: 30_000 }, async (t) => {
  const check = () => gateCheck('p', { flexiPage: 'ns__SfUi_Gate_Record_Page' });
  const appMd = { actionOverrides: [view('SfUi_Gate_Record_Page', 'SfUiGate__c')], profileActionOverrides: [] };
  const onBranch = project(t, [check()]);
  inNamespace(onBranch, 'ns');
  put(onBranch, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
  assert.match((await gov(onBranch, org({ appMd, readable: true, describe: GATE_FIELDS }))).out[0], /^PASS p high /, 'the branch file');
  const inOrg = project(t, [check()]);
  inNamespace(inOrg, 'ns');
  const o = org({ appMd, readable: true, describe: GATE_FIELDS, flexi: { flexiPageRegions: [] } });
  const r = await gov(inOrg, o);
  assert.match(r.out[0], /is not placed on ns__SfUi_Gate_Record_Page/, r.out.join('\n'));
  assert.ok(o.asked.some((q) => q.includes("FROM FlexiPage WHERE DeveloperName = 'SfUi_Gate_Record_Page' AND NamespacePrefix = 'ns'")), o.asked.join('\n'));
});

test('componentVisible: in the project\'s own namespace, a profile row for a prefixed record type decides for the check\'s bare name', { timeout: 30_000 }, async (t) => {
  const p = project(t, [gateCheck('p', { object: 'ns__SfUiGate__c', recordType: 'Beta_Type' })]);
  inNamespace(p, 'ns');
  put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
  const appMd = { actionOverrides: [], profileActionOverrides: [{ ...view('SfUi_Gate_Record_Page', 'ns__SfUiGate__c'), profile: 'StandardAul', recordType: 'ns__SfUiGate__c.ns__Beta_Type' }] };
  const r = await gov(p, org({ appMd, typed: true, readable: true, describe: GATE_FIELDS, objectName: 'ns__SfUiGate__c' }));
  assert.match(r.out[0], /^PASS p high \(page SfUi_Gate_Record_Page from appProfile;/, r.out.join('\n'));
});

test('componentVisible: the persona\'s Profile comes from the org, so a standard profile picks its own row', { timeout: 30_000 }, async (t) => {
  const typed = (profileFullName) => gov(withApp(t, landing({ object: 'SfUiTyped__c', recordType: 'Beta_Type', flexiPage: 'SfUi_Typed_App_Page' }), { object: 'SfUiTyped__c' }), org({ profileFullName, typed: true }));
  const r = await typed('StandardAul');
  assert.match(r.out[0], /^ERROR p p .*\(profile StandardAul\) gets SfUi_Typed_AppRtProfile_Page \(appProfile\) for SfUiTyped__c Beta_Type in SfUi_App, not SfUi_Typed_App_Page/, r.out.join('\n'));
  assert.match((await typed(null)).out[0], /^ERROR p p no profile Standard Platform User in the org/);
});

test('componentVisible: the app\'s assignments come from the org when the branch has no app file, as Tooling JSON', { timeout: 30_000 }, async (t) => {
  const appMd = { actionOverrides: [{ actionName: 'View', type: 'Flexipage', content: 'SfUi_Dyn_Gated_Page', formFactor: 'Large', pageOrSobjectType: 'SfUiGate__c' }], profileActionOverrides: [] };
  const r = await gov(withApp(t, landing(), { app: null }), org({ appMd, readable: true, describe: GATE_FIELDS }));
  assert.match(r.out[0], /^ERROR p p .*gets SfUi_Dyn_Gated_Page \(app\) for SfUiGate__c in SfUi_App, not SfUi_Gate_Record_Page/, r.out.join('\n'));
  assert.match((await gov(withApp(t, landing(), { app: null }), org({ appMd: null }))).out[0], /^ERROR p p no app SfUi_App on the branch or in the org/);
});

test('componentVisible: a standard object needs no object file when the app decides the page; when the app does not, the org\'s default does', { timeout: 30_000 }, async (t) => {
  const appXml = (rows) => `<CustomApplication>${rows}</CustomApplication>`;
  const row = '<actionOverrides><actionName>View</actionName><content>SfUi_Gate_Record_Page</content><formFactor>Large</formFactor><pageOrSobjectType>Account</pageOrSobjectType><type>Flexipage</type></actionOverrides>';
  const account = (app) => {
    const p = project(t, [landing({ object: 'Account' })]);
    put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
    put(p, 'applications/SfUi_App.app-meta.xml', appXml(app));
    return p;
  };
  const o = () => org({ readable: true, describe: GATE_FIELDS });
  assert.match((await gov(account(row), o())).out[0], /^PASS p high \(page SfUi_Gate_Record_Page from app;/, 'the app row decides, with no Account object file');
  assert.match((await gov(account(''), o())).out[0], /^ERROR p p .*gets Lightning's own page \(none\) for Account in SfUi_App, not SfUi_Gate_Record_Page/, 'no app row: the org\'s Account, here with no View, decides');
});

test('componentVisible: an app row spelled with the namespace, or in another case, still matches the check\'s object and profile', { timeout: 30_000 }, async (t) => {
  const row = { actionName: 'View', type: 'Flexipage', content: 'SfUi_Gate_Record_Page', formFactor: 'Large', pageOrSobjectType: 'ns__SfUiGate__c' };
  const appMd = { actionOverrides: [row], profileActionOverrides: [] };
  const r = await gov(withApp(t, landing(), { app: null }), org({ appMd, objectName: 'ns__SfUiGate__c', readable: true, describe: GATE_FIELDS }));
  assert.match(r.out[0], /^PASS p high \(page SfUi_Gate_Record_Page from app;/, r.out.join('\n'));
  const lower = await gov(withApp(t, landing(), { app: null }), org({ appMd: { ...appMd, actionOverrides: [{ ...row, pageOrSobjectType: 'sfuigate__c' }] }, readable: true, describe: GATE_FIELDS }));
  assert.match(lower.out[0], /^PASS p high \(page SfUi_Gate_Record_Page from app;/, lower.out.join('\n'));
});

test('componentVisible: the org lookups of an app and a FlexiPage take the unprefixed row first', { timeout: 30_000 }, async (t) => {
  const p = project(t, [landing()]);
  inNamespace(p, 'ns');
  const appMd = { actionOverrides: [view('SfUi_Gate_Record_Page', 'SfUiGate__c')], profileActionOverrides: [] };
  const o = org({ appMd, flexi: { flexiPageRegions: [] }, readable: true, describe: GATE_FIELDS });
  await gov(p, o);
  const has = (re) => o.asked.some((q) => re.test(q));
  assert.ok(has(/FROM CustomApplication WHERE DeveloperName = 'SfUi_App' AND \(NamespacePrefix = null OR NamespacePrefix = 'ns'\) ORDER BY NamespacePrefix NULLS FIRST LIMIT 1$/), o.asked.join('\n'));
  assert.ok(has(/FROM FlexiPage WHERE DeveloperName = 'SfUi_Gate_Record_Page' AND \(NamespacePrefix = null OR NamespacePrefix = 'ns'\) ORDER BY NamespacePrefix NULLS FIRST LIMIT 1$/), o.asked.join('\n'));
});

test('componentVisible: the object\'s org default page is read by readMetadata, the unprefixed name first, and decides the page', { timeout: 30_000 }, async (t) => {
  const p = project(t, [vis('d')]);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  const noApp = { actionOverrides: [], profileActionOverrides: [] };
  const read = (o) => o.asked.filter((q) => q.includes('<met:readMetadata>'));
  // The org's default for the object is the check's page: the persona lands on it, so the check runs past the page guard.
  const lands = org({ grantedBy: [], appMd: noApp, objectViews: [['SfUi_Dyn_Gated_Page']] });
  const r = await gov(p, lands);
  assert.deepEqual(read(lands), ['<met:readMetadata><met:type>CustomObject</met:type><met:fullNames>SfUiDyn__c</met:fullNames></met:readMetadata>']);
  assert.ok(!r.out.some((l) => /^ERROR /.test(l)), r.out.join('\n'));
  // A default for the small form factor only is no View for this one: Lightning's own page, an ERROR naming both.
  const small = await gov(p, org({ grantedBy: [], appMd: noApp, objectViews: [['SfUi_Dyn_Gated_Page', 'Small']] }));
  assert.match(small.out.join('\n'), /^ERROR d .*gets Lightning's own page \(none\) for SfUiDyn__c in SfUi_App, not SfUi_Dyn_Gated_Page/m);
  // In a namespaced project the bare name is asked first, then the project's prefixed one.
  inNamespace(p, 'ns');
  // Both found: the bare one, first, decides; the prefixed one's page would be an ERROR.
  const ns = org({ grantedBy: [], appMd: noApp, viewsOf: { SfUiDyn__c: [['SfUi_Dyn_Gated_Page']], ns__SfUiDyn__c: [['Other_Page']] } });
  const both = await gov(p, ns);
  assert.ok(!both.out.some((l) => /^ERROR /.test(l)), both.out.join('\n'));
  assert.deepEqual(read(ns), ['<met:readMetadata><met:type>CustomObject</met:type><met:fullNames>SfUiDyn__c</met:fullNames><met:fullNames>ns__SfUiDyn__c</met:fullNames></met:readMetadata>']);
  // The org has only the prefixed object: its record, the second, is the one read.
  const prefixed = await gov(p, org({ grantedBy: [], appMd: noApp, objectViews: [['SfUi_Dyn_Gated_Page']], unread: ['SfUiDyn__c'] }));
  assert.ok(!prefixed.out.some((l) => /^ERROR /.test(l)), prefixed.out.join('\n'));
});

test('componentVisible: a standard object\'s org default page is read by readMetadata under its own name', { timeout: 30_000 }, async (t) => {
  const p = project(t, [vis('d', { object: 'Account' })]);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  inNamespace(p, 'ns');
  // readMetadata CustomObject reads Account too (sfui-pool-3: 54 actionOverrides, three of them View); no namespace on a standard name.
  const o = org({ grantedBy: [], appMd: { actionOverrides: [], profileActionOverrides: [] }, objectViews: [['SfUi_Dyn_Gated_Page']] });
  const r = await gov(p, o);
  assert.deepEqual(o.asked.filter((q) => q.includes('<met:readMetadata>')), ['<met:readMetadata><met:type>CustomObject</met:type><met:fullNames>Account</met:fullNames></met:readMetadata>']);
  assert.ok(!r.out.some((l) => /^ERROR /.test(l)), r.out.join('\n'));
  // The org has no record for it: an ERROR that no longer says only a custom object's is read.
  const none = await gov(p, org({ grantedBy: [], appMd: { actionOverrides: [], profileActionOverrides: [] }, noObject: true }));
  assert.match(none.out.join('\n'), /^ERROR d .*the page assignment of Account is not readable: no object file on the branch, and none in the org/m);
});

test('componentVisible: an object\'s org default page is read once per run, however many checks need it', { timeout: 30_000 }, async (t) => {
  const p = project(t, [vis('d'), vis('e')]);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  const o = org({ grantedBy: [], appMd: { actionOverrides: [], profileActionOverrides: [] }, objectViews: [['SfUi_Dyn_Gated_Page']] });
  const r = await gov(p, o);
  assert.ok(!r.out.some((l) => /^ERROR /.test(l)), r.out.join('\n'));
  assert.equal(o.asked.filter((q) => q.includes('<met:readMetadata>')).length, 1);
});

test('componentVisible: a standard app by its bare developer name is read from the org\'s standard row', { timeout: 30_000 }, async (t) => {
  const p = project(t, [vis('d', { app: 'LightningSales' })]);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  // The persona opens the standard app, so only the page lookup is under test.
  const o = org({ grantedBy: [], appMenu: [{ ApplicationId: '02uAPP', Name: 'LightningSales', NamespacePrefix: 'standard' }] });
  // Tooling keeps a standard app under NamespacePrefix 'standard' (sfui-pool-3, 2026-12-03): no row for a local one.
  const call = o.api.call;
  o.api.call = async (s, q) => (/FROM CustomApplication/.test(decodeURIComponent(q)) && !decodeURIComponent(q).includes("NamespacePrefix = 'standard'") ? { records: [] } : call(s, q));
  const r = await gov(p, o);
  assert.ok(!r.out.some((l) => /^ERROR /.test(l)), r.out.join('\n'));
});

test('componentVisible: the org lookup of a custom permission takes the unprefixed row first', { timeout: 30_000 }, async (t) => {
  const p = project(t, [vis('d')]);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  const o = org({ grantedBy: [] });
  await gov(p, o);
  assert.ok(o.asked.some((q) => /FROM CustomPermission WHERE DeveloperName = 'SfUi_See_More' AND NamespacePrefix = null ORDER BY NamespacePrefix NULLS FIRST LIMIT 1$/.test(q)), o.asked.join('\n'));
});

test('componentVisible: an object with record types needs a recordType, as a layout check does', { timeout: 30_000 }, async (t) => {
  const r = await gov(withApp(t, landing()), org({ typed: true }));
  assert.match(r.out[0], /^ERROR p p name a recordType: SfUiGate__c has record types/, r.out.join('\n'));
  assert.match((await gov(withApp(t, landing({ recordType: 'Beta_Type' })), org({ typed: true, readable: true, describe: GATE_FIELDS }))).out[0], /^PASS p high/, 'a named recordType passes the guard');
  assert.match((await gov(withApp(t, landing()), org({ readable: true, describe: GATE_FIELDS }))).out[0], /^PASS p high/, 'an object without record types needs none');
});

test('componentVisible: a recordType the object does not have is an ERROR, not a fall-through to the app default', { timeout: 30_000 }, async (t) => {
  const r = await gov(withApp(t, landing({ recordType: 'Beta_Typo' })), org({ typed: true, readable: true, describe: GATE_FIELDS }));
  assert.match(r.out[0], /^ERROR p p no record type Beta_Typo on SfUiGate__c/, r.out.join('\n'));
  assert.equal(r.code, 1);
});

test('componentVisible: a recordType that exists but is inactive is an ERROR', { timeout: 30_000 }, async (t) => {
  const r = await gov(withApp(t, landing({ recordType: 'Beta_Type' })), org({ typed: true, typeActive: false, readable: true, describe: GATE_FIELDS }));
  assert.match(r.out[0], /^ERROR p p no active record type Beta_Type on SfUiGate__c/, r.out.join('\n'));
});

test('componentVisible: Master is a valid recordType although it has no RecordType row', { timeout: 30_000 }, async (t) => {
  const r = await gov(withApp(t, landing({ recordType: 'Master' })), org({ typed: true, readable: true, describe: GATE_FIELDS }));
  assert.match(r.out[0], /^PASS p high /, r.out.join('\n'));
});

test('componentVisible: Master finds the profile row that has no record type, on an object that has one', { timeout: 30_000 }, async (t) => {
  const appMd = { actionOverrides: [], profileActionOverrides: [{ ...view('SfUi_Gate_Record_Page', 'SfUiTyped__c'), profile: 'StandardAul' }] };
  const p = withApp(t, landing({ object: 'SfUiTyped__c', recordType: 'Master', app: 'SfUi_App' }), { app: null, object: 'SfUiTyped__c' });
  const r = await gov(p, org({ appMd, readable: true, describe: GATE_FIELDS }));
  assert.match(r.out[0], /^PASS p high \(page SfUi_Gate_Record_Page from appProfile;/, r.out.join('\n'));
});

test('componentVisible: both record type guards share one query per object across the verdicts of a run', { timeout: 30_000 }, async (t) => {
  const p = withApp(t, landing({ recordType: 'Beta_Type' }));
  const file = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  file.checks.push({ ...file.checks[0], id: 'q' });
  fs.writeFileSync(p.file, JSON.stringify(file));
  const o = org({ typed: true, readable: true, describe: GATE_FIELDS });
  const r = await gov(p, o);
  assert.match(r.out[0], /^PASS p high /, r.out.join('\n'));
  assert.equal(o.asked.filter((q) => /FROM RecordType/.test(q)).length, 1, o.asked.join('\n'));
});

test('componentVisible: a failed record type query is not kept, so the next check asks again', { timeout: 30_000 }, async (t) => {
  const p = withApp(t, landing({ recordType: 'Beta_Type' }));
  const file = JSON.parse(fs.readFileSync(p.file, 'utf8'));
  file.checks.push({ ...file.checks[0], id: 'q' });
  fs.writeFileSync(p.file, JSON.stringify(file));
  const o = org({ typed: true, readable: true, describe: GATE_FIELDS });
  const call = o.api.call;
  let failed = false;
  o.api.call = async (s, q) => { if (/FROM RecordType/.test(decodeURIComponent(q)) && !failed) { failed = true; throw new Error('boom'); } return call(s, q); };
  const r = await gov(p, o);
  assert.match(r.out[0], /^ERROR p p boom/, r.out.join('\n'));
  assert.match(r.out[1], /^PASS q high /, r.out.join('\n'));
});

test('componentVisible: an object whose record types are all inactive needs no recordType named', { timeout: 30_000 }, async (t) => {
  const r = await gov(withApp(t, landing()), org({ typed: true, typeActive: false, readable: true, describe: GATE_FIELDS }));
  assert.match(r.out[0], /^PASS p high/, r.out.join('\n'));
});

test('componentVisible: app and recordType must be plain API names', () => {
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  assert.deepEqual(verify.badChecks({ checks: [landing({ recordType: 'Beta_Type' })] }), []);
  assert.match(bad(landing({ app: '../x' })), /^p: app must be a plain API name/);
  assert.match(bad(landing({ app: undefined })), /^p: app must be a plain API name/, 'the app is required');
  assert.match(bad(landing({ recordType: "A' OR" })), /^p: recordType must be a plain API name/);
});

test('componentVisible: handoff is text on a component check, a field check and a single case', () => {
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  const field = (extra) => gateCheck('h', { component: undefined, action: undefined, field: 'Note__c', ...extra });
  assert.deepEqual(verify.badChecks({ checks: [field({ handoff: 'route note-card' })] }), []);
  assert.match(bad(field({ handoff: {} })), /^h: handoff must be text/);
  assert.match(bad(gateCheck('h', { handoff: 42 })), /^h: handoff must be text/);
  assert.match(bad(field({ cases: [{ name: 'a', handoff: 42, expect: { visible: true } }, { name: 'b', expect: { visible: false } }] })), /^h: a case handoff must be text/);
  assert.deepEqual(verify.badChecks({ checks: [field({ cases: [{ name: 'a', handoff: 'jest', expect: { visible: true } }, { name: 'b', expect: { visible: false } }] })] }), []);
});

// ---- matrix: usage, API gate, junit, stop, gates ----
const matx = (p, extra = [], more = {}, orgOpts = {}) => {
  const o = org({ grantedBy: [], ...orgOpts });
  const call = o.api.call;
  o.api.call = async (s, q) => (/FROM CustomPermission/.test(decodeURIComponent(q)) ? { records: [{ Id: '01qCP' }] } : call(s, q));
  return run(['verify', '--org', 'x', '--checks', p.file, '--matrix', ...extra], { api: o.api, sf: async () => assert.fail('a matrix runs no sf'), ...more });
};

test('matrix: --plan with --matrix is bad usage, and an apex check below API 67.0 leaves the matrix alone with a note', { timeout: 30_000 }, async (t) => {
  const p = matrixProject(t, [vis('a'), apex('x')]);
  const both = await matx(p, ['--plan']);
  assert.equal(both.code, 2);
  assert.match(both.out[0], /^--plan and --matrix are mutually exclusive/);
  const low = await matx(p, [], { connect: async () => ({ production: false, orgApiVersion: '66.0' }) });
  assert.equal(low.code, 0, low.out.join('\n'));
  assert.match(low.out[0], /^note: apex checks are left out of a matrix \(they need API 67.0, x reports 66.0\)/);
  assert.equal(low.out.at(-1), 'matrix 1 component(s), 2 cells, 0 UNKNOWN');
  const plain = await run(['verify', '--org', 'x', '--checks', p.file], { connect: async () => ({ production: false, orgApiVersion: '66.0' }) });
  assert.equal(plain.code, 2, 'the same file without --matrix is still refused below 67.0');
});

test('matrix: two states with one name get two cell ids, so a report keeps both verdicts', { timeout: 30_000 }, async (t) => {
  const other = vis('b', { cases: [{ name: 'shown', record: { Level__c: 'Mid', Note__c: 'open' }, expect: { visible: false } }, { name: 'other', record: { Level__c: 'Mid', Note__c: 'x' }, expect: { visible: true } }] });
  const p = matrixProject(t, [vis('a'), other]);
  const out = path.join(p.dir, 'm.xml');
  await matx(p, ['--junit', out]);
  const names = [...fs.readFileSync(out, 'utf8').matchAll(/<testcase [^>]*name="([^"]+)"/g)].map((m) => m[1].split('/').at(-1));
  assert.deepEqual(names, ['shown', 'hidden', 'shown (2)', 'other']);
  assert.equal(new Set(names).size, names.length);
});

test('matrix: a numbered state name never repeats a name an author typed or an earlier state took', { timeout: 30_000 }, async (t) => {
  const state = (name, Level__c, Note__c, visible) => ({ name, record: { Level__c, Note__c }, expect: { visible } });
  const b = vis('b', { cases: [state('shown', 'Mid', 'open', false), state('b on', 'Mid', 'x', true)] });
  const c = vis('c', { cases: [state('shown (2)', 'Mid', 'y', true), state('c off', 'Low', 'y', false)] });
  const p = matrixProject(t, [vis('a'), b, c]);
  const out = path.join(p.dir, 'm.xml');
  const r = await matx(p, ['--junit', out]);
  assert.ok(fs.existsSync(out), r.out.join('\n'));
  const names = [...fs.readFileSync(out, 'utf8').matchAll(/<testcase [^>]*name="([^"]+)"/g)].map((m) => m[1].split('/').at(-1));
  assert.equal(names.length, 6, names.join(' | '));
  assert.equal(new Set(names).size, names.length, names.join(' | '));
});

test('matrix: --junit writes a case per cell, UNKNOWN skipped, and a stop signal ends the matrix red', { timeout: 30_000 }, async (t) => {
  const p = matrixProject(t, [vis('a', { cases: [{ name: 'no record', expect: { visible: true } }, { name: 'low', record: { Level__c: 'Low' }, expect: { visible: false } }] })]);
  const out = path.join(p.dir, 'm.xml');
  const r = await matx(p, ['--junit', out]);
  assert.equal(r.code, 0, r.out.join('\n'));
  const xml = fs.readFileSync(out, 'utf8');
  assert.match(xml, /tests="2" failures="0" errors="0" skipped="1"/);
  assert.match(xml, /name="matrix\/SfUi_App SfUi_Dyn_Gated_Page c:sfUiMore\/Standard Platform User \+ SfUi_Probe\/no record"/);
  const ac = new AbortController();
  ac.abort();
  const stopped = await matx(p, [], { signal: ac.signal });
  assert.equal(stopped.code, 1);
  assert.match(stopped.out.at(-1), /, stopped by a signal$/);
  assert.ok(!stopped.out.some((l) => /^Standard Platform User/.test(l)), 'no persona was read after the stop');
});

test('matrix: a persona the org cannot read is an ERROR line and the matrix goes on, red', { timeout: 30_000 }, async (t) => {
  const p = matrixProject(t, [vis('a'), vis('b', { persona: { profile: 'No Such Profile', permissionSets: [] } })]);
  const o = org({ grantedBy: [] });
  const call = o.api.call;
  o.api.call = async (s, q) => { const d = decodeURIComponent(q); return /FROM CustomPermission/.test(d) ? { records: [{ Id: '01qCP' }] } : /Profile\.Name = 'No Such Profile'/.test(d) ? { records: [] } : call(s, q); };
  const r = await run(['verify', '--org', 'x', '--checks', p.file, '--matrix'], { api: o.api, sf: async () => assert.fail('no sf') });
  assert.ok(r.out.includes('Standard Platform User + SfUi_Probe: shown | hidden'), r.out.join('\n'));
  assert.ok(r.out.includes('No Such Profile: ERROR no profile No Such Profile in the org'), r.out.join('\n'));
  assert.match(r.out.at(-1), /2 cells, 0 UNKNOWN, 1 ERROR$/);
  assert.equal(r.code, 1);
});

test('matrix: blocks that read a permission both ways get one line each, and a component named by identifier says the scan was skipped', { timeout: 30_000 }, async (t) => {
  const both = { js: "import has from '@salesforce/customPermission/SfUi_See_More';\nexport default class C {\nget show() { return has; }\nget hide() { return !has; }\n}", html: '<template><p lwc:if={show}></p><p lwc:if={hide}></p></template>' };
  const r = await matx(matrixProject(t, [vis('a')], both));
  assert.deepEqual(r.out.slice(-3), ['lwc gate SfUi_See_More (blocks shown when held): Standard Platform User + SfUi_Probe shown', 'lwc gate SfUi_See_More (blocks shown when not held): Standard Platform User + SfUi_Probe hidden', 'matrix 1 component(s), 2 cells, 0 UNKNOWN'], r.out.join('\n'));
  const byId = await matx(matrixProject(t, [vis('a', { component: 'c_sfUiMore' })], both));
  assert.ok(byId.out.some((l) => /^lwc gate scan skipped: c_sfUiMore is named by identifier/.test(l)), byId.out.join('\n'));
  assert.ok(!byId.out.some((l) => /^lwc gate SfUi_See_More/.test(l)));
});

test('componentVisible: a field the describe leaves out but Tooling lists is one the persona cannot read, not one the org lacks', { timeout: 30_000 }, async (t) => {
  const r = await flsRun(t, gateCheck('d'), org({ readable: ['Note__c'], describe: [{ name: 'Note__c', permissionable: true }], fieldDefs: ['level__C', 'Note__c'] }));
  assert.match(r.out[0], /^FAIL d high .*Delete on force:highlightsPanel is hidden.*persona cannot read Level__c/i, r.out.join('\n'));
});

test('componentVisible: the field definitions are asked of the describe\'s object name, which a namespaced org prefixes', { timeout: 30_000 }, async (t) => {
  const o = org({ readable: ['Note__c'], describe: [{ name: 'Note__c', permissionable: true }], fieldDefs: ['level__C', 'Note__c'], objectName: 'ns__SfUiGate__c' });
  const r = await flsRun(t, gateCheck('d'), o);
  assert.match(r.out[0], /^FAIL d high .*persona cannot read Level__c/i, r.out.join('\n'));
  assert.ok(o.asked.some((q) => q.includes("FROM CustomField WHERE EntityDefinition.QualifiedApiName = 'ns__SfUiGate__c'")), o.asked.join('\n'));
});

// ---- --since reaches the bundle a componentVisible check names and the custom permissions it imports ----
const GATE_JS = "import has from '@salesforce/customPermission/SfUi_See_More';\nexport default class C {\nget show() { return has; }\n}";
const sinceProject = (t, extra = {}) => {
  const p = matrixProject(t, [vis('a', extra)], { js: GATE_JS, html: '<template><p lwc:if={show}></p></template>' });
  put(p, 'customPermissions/SfUi_See_More.customPermission-meta.xml', '<CustomPermission><label>x</label></CustomPermission>');
  return p;
};

test('a standard or foreign component is not scanned as the local bundle that shares its bare name', { timeout: 30_000 }, async (t) => {
  const gates = (component, namespace) => {
    const p = matrixProject(t, [vis('a', { component })], { js: GATE_JS, html: '<template><p lwc:if={show}></p></template>' });
    put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED.replace('c:sfUiMore', component));
    if (namespace) inNamespace(p, namespace);
    return gov(p);
  };
  assert.match((await gates('c:sfUiMore')).out[0], /lwc gates: SfUi_See_More static/, 'c: is the local bundle');
  assert.match((await gates('ns:sfUiMore', 'ns')).out[0], /lwc gates: SfUi_See_More static/, 'so is the project\'s own namespace');
  assert.doesNotMatch((await gates('force:sfUiMore')).out[0], /lwc gates/, 'a standard component');
  assert.doesNotMatch((await gates('other:sfUiMore', 'ns')).out[0], /lwc gates/, 'another package\'s');
});

test('--since: a change to the bundle of a componentVisible check, or to a permission the bundle imports, selects that check', { timeout: 30_000 }, async (t) => {
  const p = sinceProject(t);
  touch(p.dir, [`${D}lwc/other/other.js`]);
  const since = (...changed) => gov(p, undefined, ['--since', 'main'], { git: gitOf(changed.map((f) => `${D}${f}`)) });
  for (const f of ['lwc/sfUiMore/sfUiMore.html', 'customPermissions/SfUi_See_More.customPermission-meta.xml']) {
    const r = await since(f);
    assert.match(r.out.join('\n'), /^PASS a shown .*lwc gates: SfUi_See_More static/m, `${f}: ${r.out.join('\n')}`);
    assert.ok(!r.out.some((l) => /UNCOVERED|not checkable/.test(l)), r.out.join('\n'));
    assert.match(r.out.at(-1), /^changed 1, covered 1, uncovered 0, ran 2/);
  }
  const unrelated = await since('lwc/other/other.js', 'customPermissions/Other.customPermission-meta.xml');
  assert.deepEqual(unrelated.out.filter((l) => !l.startsWith('time: ')), ['since main, 2 files changed', 'not checkable yet: lwc/other, customPermissions/Other', 'no checkable change since main']);
  assert.match(unrelated.out.at(-2), /^time: .*diff \d+ ms, total \d+ ms$/, 'a run that checks nothing still says where its time went');
});

test('--since: deleting the custom permission a covered bundle imports fails the check that selects it', { timeout: 30_000 }, async (t) => {
  const p = sinceProject(t);
  const gone = 'customPermissions/SfUi_See_More.customPermission-meta.xml';
  fs.rmSync(path.join(p.dir, D, gone));
  const r = await gov(p, undefined, ['--since', 'main'], { git: gitOf([`${D}${gone}`]) });
  assert.ok(r.out.some((l) => l.startsWith('FAIL a customPermissions/SfUi_See_More deleted on the branch')), r.out.join('\n'));
  assert.equal(r.code, 1);
});

test('--since: the Apex imports of a bundle are read once per run, however many checks ask', { timeout: 30_000 }, async (t) => {
  const p = matrixProject(t, ['a', 'b', 'c'].map((id) => vis(id)), { js: GATE_JS, html: '<template><p lwc:if={show}></p></template>' });
  put(p, 'customPermissions/SfUi_See_More.customPermission-meta.xml', '<CustomPermission><label>x</label></CustomPermission>');
  // Only the Apex scan reads every .js file of a bundle, so a helper file counts its scans.
  const helper = path.join(p.dir, D, 'lwc/sfUiMore/helper.js');
  fs.writeFileSync(helper, 'export const x = 1;');
  let scans = 0;
  const real = fs.readFileSync;
  // verify reads at the real path (readIn), which on macOS is under /private.
  const at = fs.realpathSync.native(helper);
  const spy = t.mock.method(fs, 'readFileSync', (f, ...rest) => { if (path.resolve(String(f)) === at) scans++; return real(f, ...rest); });
  const r = await gov(p, undefined, ['--since', 'main'], { git: gitOf([`${D}lwc/sfUiMore/sfUiMore.html`]) });
  spy.mock.restore();
  assert.match(r.out.at(-1), /^changed 1, covered 1, uncovered 0, ran 6/, r.out.join('\n'));
  assert.equal(scans, 1);
});

test('--since: an own-namespace permission the bundle imports with its prefix is selected by its unprefixed file', { timeout: 30_000 }, async (t) => {
  const p = matrixProject(t, [vis('a')], { js: GATE_JS.replace('customPermission/SfUi_See_More', 'customPermission/ns__SfUi_See_More'), html: '<template><p lwc:if={show}></p></template>' });
  inNamespace(p, 'ns');
  put(p, 'customPermissions/SfUi_See_More.customPermission-meta.xml', '<CustomPermission><label>x</label></CustomPermission>');
  const r = await gov(p, undefined, ['--since', 'main'], { git: gitOf([`${D}customPermissions/SfUi_See_More.customPermission-meta.xml`]) });
  assert.ok(!r.out.some((l) => /not checkable/.test(l)), r.out.join('\n'));
  assert.match(r.out.at(-1), /^changed 1, covered 1, uncovered 0, ran 2/, r.out.join('\n'));
});

test('--since: a componentVisible check selects a bundle that imports Apex, but does not cover its class-access gap', { timeout: 30_000 }, async (t) => {
  const js = `import go from '@salesforce/apex/SfUiProbeController.ping';\n${GATE_JS}`;
  const p = matrixProject(t, [vis('a')], { js, html: '<template><p lwc:if={show}></p></template>' });
  put(p, 'customPermissions/SfUi_See_More.customPermission-meta.xml', '<CustomPermission><label>x</label></CustomPermission>');
  const r = await gov(p, undefined, ['--since', 'main'], { git: gitOf([`${D}lwc/sfUiMore/sfUiMore.js`]) });
  assert.match(r.out.join('\n'), /^PASS a shown /m, 'the check still runs');
  assert.ok(r.out.includes('UNCOVERED lwc/sfUiMore'), r.out.join('\n'));
  assert.equal(r.code, 1);
  assert.match(r.out.at(-1), /^changed 1, covered 0, uncovered 1, ran 2/);
  // Under --only that check does not keep the bundle in the cascade map either: selecting is not covering.
  const only = await gov(p, undefined, ['--since', 'main', '--only', '^a$'], { git: gitOf([`${D}lwc/sfUiMore/sfUiMore.js`]) });
  assert.ok(only.out.includes('NOTE cascade --only leaves out what no selected check covers: lwc/sfUiMore'), only.out.join('\n'));
});

test('componentVisible: a field the persona cannot read counts as null in the kinds of rule calibrated, and is UNKNOWN in any other', { timeout: 30_000 }, async (t) => {
  const cases = [{ name: 'high', record: HIGH_NOTE, expect: { visible: true } }, { name: 'low', record: { Level__c: 'Low', Note__c: null }, expect: { visible: false } }];
  // Note__c unreadable: the tab's rule reads it, and so does the component's rule, both calibrated kinds.
  const noNote = org({ readable: ['Level__c'], describe: GATE_FIELDS });
  const p = matrixProject(t, [vis('c', { cases: [{ name: 'high', record: { Level__c: 'High' }, expect: { visible: true } }, { name: 'low', record: { Level__c: 'Low' }, expect: { visible: false } }] })]);
  const calibrated = await gov(p, noNote);
  assert.deepEqual(calibrated.out.slice(0, 2).map((l) => l.split(' (')[0]), ['PASS c high', 'PASS c low'], calibrated.out.join('\n'));
  // The gate page's section rule reads Level__c for a field target: a container of a field is not calibrated.
  const section = GATE.replace('{!Record.Note__c}</leftValue>\n                            <operator>NE</operator>\n                            <rightValue>y', '{!Record.Level__c}</leftValue>\n                            <operator>NE</operator>\n                            <rightValue>y');
  const q = project(t, [gateCheck('f', { component: undefined, action: undefined, field: 'Note__c', cases })]);
  put(q, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', section);
  const unknown = await gov(q, org({ readable: ['Note__c'], describe: GATE_FIELDS }));
  assert.match(unknown.out[0], /^NEEDS BROWSER f high /, unknown.out.join('\n'));
  // With Level__c readable the same page decides.
  assert.match((await gov(q, org({ readable: true, describe: GATE_FIELDS }))).out[0], /^PASS f high /);
});

test('componentVisible: a tab\'s rule on an unreadable field is null whether the tab holds a component or an action, and a section\'s stays UNKNOWN', { timeout: 30_000 }, async (t) => {
  const rule = '<visibilityRule><criteria><leftValue>{!Record.Note__c}</leftValue><operator>NE</operator><rightValue>closed</rightValue></criteria></visibilityRule>';
  const panel = '<componentInstance><componentInstanceProperties><name>actionNames</name><valueList><valueListItems><value>Delete</value></valueListItems></valueList></componentInstanceProperties><componentName>force:highlightsPanel</componentName><identifier>panel</identifier></componentInstance>';
  const page = (container) => `<FlexiPage><flexiPageRegions><itemInstances>${panel}</itemInstances><name>body</name><type>Facet</type></flexiPageRegions><flexiPageRegions><itemInstances><componentInstance><componentInstanceProperties><name>body</name><value>body</value></componentInstanceProperties><componentName>${container}</componentName><identifier>box</identifier>${rule}</componentInstance></itemInstances><name>main</name><type>Region</type></flexiPageRegions></FlexiPage>`;
  const cases = [{ name: 'open', record: { Note__c: 'open' }, expect: { visible: true } }, { name: 'closed', record: { Note__c: 'closed' }, expect: { visible: false } }];
  // Note__c unreadable, Level__c readable: the tab's rule reads it as null, which is NE closed, so the action shows.
  const run1 = async (container) => {
    const p = project(t, [gateCheck('a', { cases })]);
    put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', page(container));
    return gov(p, org({ readable: ['Level__c'], describe: GATE_FIELDS }));
  };
  const tab = await run1('flexipage:tab');
  // Unreadable counts as null, which is NE closed, so both states show the action: the second case, expected hidden, fails.
  assert.deepEqual(tab.out.slice(0, 2).map((l) => l.split(' (')[0]), ['PASS a open', 'FAIL a closed Delete on force:highlightsPanel is shown, the requirement says hidden'], `a tab holding an action is calibrated: ${tab.out.join('\n')}`);
  assert.match((await run1('flexipage:fieldSection')).out[0], /^NEEDS BROWSER a open /, 'a section was never measured');
});

test('componentVisible: a field target the org lacks is UNKNOWN, and a field with no FLS to set (Name) is always readable', { timeout: 30_000 }, async (t) => {
  const f = await flsRun(t, gateCheck('u', { component: undefined, action: undefined, field: 'Level__c', cases: [{ name: 'high', record: HIGH_NOTE, expect: { visible: true } }, { name: 'low', record: HIGH_NOTE, expect: { visible: false } }] }), org({ readable: ['Note__c'], describe: [{ name: 'Note__c', permissionable: true }] }));
  assert.match(f.out[0], /^NEEDS BROWSER u high /, 'a field the page lists, the org lacks and no set grants');
  const byName = GATE.replace(/\{!Record\.Level__c\}/g, '{!Record.Name}');
  const p = project(t, [gateCheck('n', { cases: [{ name: 'high', record: { Name: 'High', Note__c: null }, expect: { visible: true } }, { name: 'low', record: { Name: 'Low', Note__c: null }, expect: { visible: false } }] })]);
  put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', byName);
  const r = await gov(p, org({ readable: false, describe: [{ name: 'Name', permissionable: false }] }));
  assert.deepEqual(r.out.slice(0, 2).map((l) => l.split(' (')[0]), ['PASS n high', 'PASS n low'], r.out.join('\n'));
});

test('matrix: a stop between groups, or between personas, reads nothing more', { timeout: 30_000 }, async (t) => {
  const other = vis('b', { component: 'c:nope' });
  const stopAfterFirstQuery = (p) => {
    const ac = new AbortController();
    const o = org({ grantedBy: [] });
    const call = o.api.call;
    o.api.call = async (s, q) => { ac.abort(); return /FROM CustomPermission/.test(decodeURIComponent(q)) ? { records: [{ Id: '01qCP' }] } : call(s, q); };
    return run(['verify', '--org', 'x', '--checks', p.file, '--matrix'], { api: o.api, sf: async () => assert.fail('no sf'), signal: ac.signal });
  };
  const groups = await stopAfterFirstQuery(matrixProject(t, [vis('a'), other]));
  assert.ok(!groups.out.some((l) => /c:nope/.test(l)), groups.out.join('\n'));
  assert.equal(groups.code, 1);
  const personas = await stopAfterFirstQuery(matrixProject(t, [vis('a'), vis('b', { persona: readPersona })]));
  assert.ok(personas.out.some((l) => /^Standard Platform User \+ SfUi_Probe:/.test(l)) && !personas.out.some((l) => /SfUi_Probe_Read:/.test(l)), personas.out.join('\n'));
});

// A cover key counts only where the check reads that item; --plan prints UNCOVERED for the item otherwise.
async function coverPlan(t, checks, changed, ns) {
  const p = project(t, checks);
  if (ns) fs.writeFileSync(path.join(p.dir, 'sfdx-project.json'), JSON.stringify({ namespace: ns, packageDirectories: [{ path: 'force-app' }], sourceApiVersion: '66.0' }));
  touch(p.dir, changed.map((k) => `${D}${k}`));
  for (const k of changed.filter((f) => f.endsWith('.js'))) fs.writeFileSync(path.join(p.dir, D, k), "import x from '@salesforce/apex/First.go';"); // a bundle that calls Apex stays an item
  for (const k of changed.filter((f) => f.endsWith('.cls'))) fs.writeFileSync(path.join(p.dir, D, k), 'public class C { @AuraEnabled public static String ping(Id i) { return null; } }'); // a class with @AuraEnabled stays an item
  return (await run(['verify', '--checks', p.file, '--plan', '--since', 'main'], { git: gitOf(changed.map((k) => `${D}${k}`)) })).out;
}
const SIZE = 'objects/SfUiTyped__c/fields/Size__c';

test('a pageRequired check covers the field it reads, not another, and matches a namespaced name', { timeout: 30_000 }, async (t) => {
  const other = await coverPlan(t, [{ ...page('p', [SIZE]), field: 'Other__c' }], [`${SIZE}.field-meta.xml`]);
  assert.ok(other.includes(`${SIZE} UNCOVERED`), other.join('\n'));
  const own = await coverPlan(t, [page('p', [SIZE])], [`${SIZE}.field-meta.xml`]);
  assert.ok(own.includes(`${SIZE} p`), own.join('\n'));
  const ns = await coverPlan(t, [{ ...page('p', [SIZE]), object: 'ns__SfUiTyped__c', field: 'ns__Size__c' }], [`${SIZE}.field-meta.xml`], 'ns');
  assert.ok(ns.includes(`${SIZE} p`), ns.join('\n'));
});

test('a check covers a permission set its persona holds, not another, and matches a namespaced name', { timeout: 30_000 }, async (t) => {
  const PS = 'permissionsets/SfUi_Probe';
  const none = { profile: 'Standard Platform User', permissionSets: ['SfUi_Other'] };
  const other = await coverPlan(t, [klass('k', { covers: ['classes/SfUiProbeController', PS], persona: none })], [`${PS}.permissionset-meta.xml`]);
  assert.ok(other.includes(`${PS} UNCOVERED`), other.join('\n'));
  const own = await coverPlan(t, [klass('k', { covers: ['classes/SfUiProbeController', PS] })], [`${PS}.permissionset-meta.xml`]);
  assert.ok(own.includes(`${PS} k`), own.join('\n'));
  const ns = await coverPlan(t, [klass('k', { covers: ['classes/SfUiProbeController', PS], persona: { profile: 'Standard Platform User', permissionSets: ['ns__SfUi_Probe'] } })], [`${PS}.permissionset-meta.xml`], 'ns');
  assert.ok(ns.includes(`${PS} k`), ns.join('\n'));
});

test('a classAccess check naming its class covers that class, not another or a bundle of another class, and matches a namespaced name', { timeout: 30_000 }, async (t) => {
  const other = await coverPlan(t, [klass('k', { class: 'Elsewhere', covers: ['classes/SfUiProbeController'] })], ['classes/SfUiProbeController.cls']);
  assert.ok(other.includes('classes/SfUiProbeController UNCOVERED'), other.join('\n'));
  const bundle = await coverPlan(t, [klass('k', { covers: ['classes/SfUiProbeController', 'lwc/probe'] })], ['lwc/probe/probe.js']);
  assert.ok(bundle.includes('lwc/probe UNCOVERED'), bundle.join('\n'));
  const own = await coverPlan(t, [klass('k')], ['classes/SfUiProbeController.cls']);
  assert.ok(own.includes('classes/SfUiProbeController k'), own.join('\n'));
  const ns = await coverPlan(t, [klass('k', { class: 'ns__SfUiProbeController' })], ['classes/SfUiProbeController.cls'], 'ns');
  assert.ok(ns.includes('classes/SfUiProbeController k'), ns.join('\n'));
});

test('a cover key with no item name is BAD_CHECK, not a crash', { timeout: 30_000 }, async (t) => {
  const p = project(t, [page('p', ['objects/SfUiTyped__c/fields']), klass('k', { covers: ['classes/SfUiProbeController', 'permissionsets'] })]);
  const r = await run(['verify', '--checks', p.file, '--plan']);
  assert.equal(r.code, 2, r.out.join('\n'));
  assert.deepEqual(r.out.join('\n').split('\n').filter((l) => l.startsWith('BAD_CHECK')), ['BAD_CHECK p: objects/SfUiTyped__c/fields: a cover key must end in the name of an item', 'BAD_CHECK k: permissionsets: a cover key must end in the name of an item']);
});

test('a classAccess check naming its class still covers a bundle whose Apex imports are all that class', { timeout: 30_000 }, async (t) => {
  const dir = fixtureCopy(t, 'verify-bundle-');
  const git = (...a) => require('node:child_process').execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const js = path.join(dir, D, 'lwc/sfUiProbe/sfUiProbe.js');
  fs.appendFileSync(js, '\n// edit\n');
  const plan = async () => (await run(['verify', '--checks', path.join(dir, 'verify-checks.json'), '--plan', '--since', 'HEAD'])).out;
  const own = await plan();
  assert.ok(own.includes('lwc/sfUiProbe probe-class-access'), own.join('\n'));
  assert.ok(own.includes('would run: probe-class-access'), own.join('\n'));
  // Another class beside it in the bundle's imports leaves the check not reading the whole gap.
  fs.appendFileSync(js, "import other from '@salesforce/apex/Other.go';\n");
  const mixed = await plan();
  assert.ok(mixed.includes('lwc/sfUiProbe UNCOVERED'), mixed.join('\n'));
});

test('a field named after the project namespace is matched whole, as the permission read does', { timeout: 30_000 }, async (t) => {
  const key = 'objects/SfUiTyped__c/fields/Region__c';
  const out = await coverPlan(t, [{ ...page('p', [key]), field: 'region__Region__c' }], [`${key}.field-meta.xml`], 'region');
  assert.ok(out.includes(`${key} p`), out.join('\n'));
});

test('a field cover key must name the check\'s object as well as its field', { timeout: 30_000 }, async (t) => {
  const out = await coverPlan(t, [{ ...page('p', [SIZE]), object: 'Other__c' }], [`${SIZE}.field-meta.xml`]);
  assert.ok(out.includes(`${SIZE} UNCOVERED`), out.join('\n'));
});

test('--since selects a check by the keys it reads, so a key it does not read selects nothing', { timeout: 30_000 }, async (t) => {
  const stray = await coverPlan(t, [{ ...page('p', [SIZE]), field: 'Other__c' }], [`${SIZE}.field-meta.xml`]);
  assert.ok(stray.includes('would run: nothing'), stray.join('\n'));
  const own = await coverPlan(t, [page('p', [SIZE])], [`${SIZE}.field-meta.xml`]);
  assert.ok(own.includes('would run: p'), own.join('\n'));
});

test('a deleted item fails the check that reads it, and one it does not read is not checkable', { timeout: 30_000 }, async (t) => {
  const key = 'classes/SfUiProbeController';
  const deleted = async (checks) => {
    const { file } = project(t, checks);
    return run(['verify', '--org', 'o', '--checks', file, '--since', 'main'], { git: gitOf([`${D}${key}.cls`]), sf: async () => assert.fail('a deleted item runs no validate') });
  };
  const own = await deleted([klass('k')]);
  assert.ok(own.out.some((l) => l.startsWith(`FAIL k ${key} deleted on the branch`)), own.out.join('\n'));
  const other = await deleted([klass('k', { class: 'Elsewhere' })]);
  assert.ok(!other.out.some((l) => /deleted on the branch/.test(l)), other.out.join('\n'));
});

test('a deleted bundle still fails a classAccess check that names its class', { timeout: 30_000 }, async (t) => {
  const { file } = project(t, [klass('k', { covers: ['lwc/sfUiProbe'] })]);
  const r = await run(['verify', '--org', 'o', '--checks', file, '--since', 'main'], { git: gitOf([`${D}lwc/sfUiProbe/sfUiProbe.js`]), sf: async () => assert.fail('a deleted item runs no validate') });
  assert.ok(r.out.some((l) => l.startsWith('FAIL k lwc/sfUiProbe deleted on the branch')), r.out.join('\n'));
});

test('a classless classAccess check and a record check still cover by type', { timeout: 30_000 }, async (t) => {
  const bundle = await coverPlan(t, [klass('k', { class: undefined, covers: ['lwc/probe'] })], ['lwc/probe/probe.js']);
  assert.ok(bundle.includes('lwc/probe k'), bundle.join('\n'));
  const field = await coverPlan(t, [rec('r', [F_X])], [`${F_X}.field-meta.xml`]);
  assert.ok(field.includes(`${F_X} r`), field.join('\n'));
  // A record check's field keys are not matched against its object.
  const foreign = 'objects/Elsewhere__c/fields/X__c';
  const typed = await coverPlan(t, [rec('r', [foreign])], [`${foreign}.field-meta.xml`]);
  assert.ok(typed.includes(`${foreign} r`), typed.join('\n'));
});

test('sameName: a missing name matches nothing, no org', () => {
  for (const [a, b] of [[undefined, undefined], [null, null], [undefined, 'Size__c'], ['Size__c', null]]) assert.equal(verify.sameName('ns', a, b), false, `${a} and ${b}`);
  assert.equal(verify.sameName('ns', 'ns__Size__c', 'size__c'), true, 'control: the namespace stripped and the case ignored');
});

test('a .git or node_modules folder under a metadata folder is not walked, no org', { timeout: 30_000 }, (t) => {
  const { dir } = project(t, []);
  touch(dir, [`${D}classes/sub/Kept.cls`, `${D}classes/node_modules/Dep.cls`, `${D}classes/.git/Git.cls`]);
  const proj = { root: dir, dirs: ['force-app'] };
  assert.equal(verify.classFile(proj, 'Kept', '.cls'), path.join(dir, D, 'classes/sub/Kept.cls'), 'control: a normal subfolder is walked');
  assert.equal(verify.classFile(proj, 'Dep', '.cls'), null);
  assert.equal(verify.classFile(proj, 'Git', '.cls'), null);
});

// The evidence tag: [verified] when the org or runAs answered, [predicted] when a branch file or metadata worked it out.
const TAG = /\[(verified|predicted)\]/;
test('evidence: a grants permission or classAccess answer is verified from the org and predicted when a branch file took part', { timeout: 30_000 }, async (t) => {
  const g = project(t, [pgrants('g', 'ViewSetup', true)]);
  assert.match((await gog(g, porg({ std: ['0PSprofile'] }))).out[0], /^PASS g held ViewSetup \(org; .*\) \[verified\]$/);
  put(g, 'permissionsets/SfUi_Probe.permissionset-meta.xml', USER_SET('ViewSetup'));
  assert.match((await gog(g, porg())).out[0], /^PASS g held ViewSetup \(branch permission set SfUi_Probe; .*\) \[predicted\]$/);
  // classAccess: the org's SetupEntityAccess, a group file on the branch holding an org member, and a class only the branch holds.
  assert.match((await goc(project(t, [klass('c')]), org({ apexClass: CLS, grantedBy: ['0PSnamed'] }))).out[0], /^PASS c SfUiProbeController \(org; .*\) \[verified\]$/);
  const viaOrg = grpCheck(t, null);
  put(viaOrg, 'permissionsetgroups/Grp.permissionsetgroup-meta.xml', GROUP_FILE(['Other']));
  assert.match((await goc(viaOrg, org({ apexClass: CLS, grantedBy: ['0PSnamed'] }))).out[0], /^PASS g SfUiProbeController \(org member of branch group Grp; .*\) \[predicted\]$/);
  const only = project(t, [klass('c')]);
  put(only, 'classes/SfUiProbeController.cls', 'public class SfUiProbeController {}');
  put(only, 'classes/SfUiProbeController.cls-meta.xml', '<ApexClass><apiVersion>67.0</apiVersion></ApexClass>');
  assert.match((await goc(only, org({}))).out[0], /^FAIL c SfUiProbeController .* cannot call SfUiProbeController \(org; class API 67\.0 from branch\) \[predicted\] \(requirement: req c\)$/);
});

test('evidence: an ERROR or a NEEDS BROWSER line carries no tag; a componentVisible answer is predicted and names its evaluator match', { timeout: 30_000 }, async (t) => {
  const err = await gog(project(t, [pgrants('g', 'ViewSetpu', false)]), porg());
  assert.match(err.out[0], /^ERROR g /);
  assert.doesNotMatch(err.out[0], TAG);
  // A record case the validate could not run is an ERROR too.
  const failed = sample('validate-report.json');
  failed.result.details = { componentFailures: [{ fullName: 'SfTesterVerifyTest', problem: 'Invalid type: Schema.Nope (33:25)' }] };
  const a = selecting(t, { answers: [JSON.stringify(sample('validate-compile-error.json')), JSON.stringify(failed)] });
  const rec = (await run(['verify', '--org', 'o', '--checks', a.file], { sf: a.sf })).out.filter((l) => l.startsWith('ERROR count-rule'));
  assert.equal(rec.length, 3, 'control: three ERROR lines');
  assert.ok(rec.every((l) => !TAG.test(l)), rec.join('\n'));
  const p = project(t, [vis('u', { cases: [{ name: 'no record', expect: { visible: true } }, { name: 'hidden', record: { Level__c: 'Low' }, expect: { visible: false } }] })]);
  put(p, 'flexipages/SfUi_Dyn_Gated_Page.flexipage-meta.xml', GATED);
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', SET_CP('SfUi_See_More'));
  const r = await gov(p);
  assert.match(r.out[0], /^NEEDS BROWSER u no record /);
  assert.doesNotMatch(r.out[0], TAG);
  assert.doesNotMatch(r.out[0], /its evaluator matched/);
  assert.match(r.out[1], /^PASS u hidden \(.*; its evaluator matched the rendered page at the tested release \(checked 270, matched 270\)\) \[predicted\]$/, r.out.join('\n'));
});

// ---- flowAccess: run access, run context and the data grants of a screen flow, read with no deploy ----
const FA = 'SfUi_Access_Flow';
const fa = (id, extra = {}) => ({ id, kind: 'flowAccess', requirement: `req ${id}`, covers: [`flows/${FA}`, 'permissionsets/SfUi_Probe'], persona: { profile: 'Standard Platform User', permissionSets: ['SfUi_Probe'] }, flow: FA, expect: { run: true }, ...extra });
const FA_GET = '<recordLookups><name>Get_Kind</name><filters><field>Id</field></filters><object>SfUiProbe__c</object><outputAssignments><assignToReference>v</assignToReference><field>Kind__c</field></outputAssignments><queriedFields>Name</queriedFields></recordLookups>';
const FA_UPD = '<recordUpdates><name>Set_Count</name><filters><field>Id</field></filters><inputAssignments><field>Count__c</field></inputAssignments><object>SfUiProbe__c</object></recordUpdates>';
// status: falsy leaves the tag out, which deploys as Draft.
const FA_FLOW = ({ restricted = true, mode = 'DefaultMode', type = 'Flow', body = FA_GET + FA_UPD, status = 'Active' } = {}) => `<Flow>${restricted ? '<isAdditionalPermissionRequiredToRun>true</isAdditionalPermissionRequiredToRun>' : ''}<processType>${type}</processType>${body}${mode ? `<runInMode>${mode}</runInMode>` : ''}${status ? `<status>${status}</status>` : ''}</Flow>`;
const FA_SET = ({ flow = true, read = true, edit = true, kind = true, count = true, runFlow = false, manageFlow = false } = {}) => `<PermissionSet>${flow ? `<flowAccesses><enabled>true</enabled><flow>${FA}</flow></flowAccesses>` : ''}<objectPermissions><allowEdit>${edit}</allowEdit><allowRead>${read}</allowRead><object>SfUiProbe__c</object></objectPermissions><fieldPermissions><editable>false</editable><field>SfUiProbe__c.Kind__c</field><readable>${kind}</readable></fieldPermissions><fieldPermissions><editable>${count}</editable><field>SfUiProbe__c.Count__c</field><readable>true</readable></fieldPermissions>${runFlow ? '<userPermissions><enabled>true</enabled><name>RunFlow</name></userPermissions>' : ''}${manageFlow ? '<userPermissions><enabled>true</enabled><name>ManageInteraction</name></userPermissions>' : ''}</PermissionSet>`;
const FA_DESCRIBE = [{ name: 'Kind__c', permissionable: true }, { name: 'Count__c', permissionable: true, updateable: true }, { name: 'Name', permissionable: false, updateable: true }];
// The org grants nothing: the branch set file decides every answer.
const faOrg = (extra = {}) => org({ objectGrants: [], fieldGrants: [], describe: FA_DESCRIBE, ...extra });
const faProject = (t, check, flow = FA_FLOW(), set = FA_SET()) => {
  const p = project(t, [check]);
  if (flow != null) put(p, `flows/${FA}.flow-meta.xml`, flow);
  if (set != null) put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', set);
  return p;
};
const gofa = (p, o = faOrg()) => run(['verify', '--org', 'x', '--checks', p.file], { api: o.api, sf: async () => assert.fail('a flowAccess check runs no sf') });
const DEFAULT_CTX = 'runs in user context when launched from the UI (measured: a quick action): object, field and sharing limits apply, restriction rules too; a system-context caller runs it in system context';
const RUN_NOTE = 'a grant read: it proves the grant, not that a run succeeds';
const NO_DATA = 'data not read: the persona cannot run the flow';
const FA_DATA = `PASS f ${FA} data (every object and field its Get, Create, Update and Delete elements name is granted, filters and sorts included; a Get Records still leaves out records the persona cannot see (restriction rules included, measured)) [predicted]`;

test('flowAccess BAD_CHECK: flow, covers flows/<flow> and expect.run are required; it covers flows, permission sets and fields, and needs no object', () => {
  const bad = (c) => verify.badChecks({ checks: [c] })[0];
  assert.equal(bad(fa('a')), undefined, 'control: a good check, with no object');
  assert.equal(bad(fa('a', { covers: [`flows/${FA}`, 'objects/SfUiProbe__c/fields/Kind__c'] })), undefined, 'a field is a cover');
  assert.match(bad(fa('a', { expect: {} })), /^a: expect.run must be true or false/);
  assert.match(bad(fa('a', { expect: { run: 'yes' } })), /^a: expect.run must be true or false/);
  assert.match(bad(fa('a', { covers: ['permissionsets/SfUi_Probe'] })), new RegExp(`^a: covers must include flows/${FA}`));
  assert.match(bad(fa('a', { covers: [`flows/${FA}`, 'classes/C'] })), /^a: a flowAccess check cannot cover classes\/C; it covers flows, permissionsets, permissionsetgroups, mutingpermissionsets, profiles, fields/);
  assert.match(bad(fa('a', { flow: 'ns__F', covers: ['flows/ns__F'] })), /^a: flow must be the API name without a namespace/);
  assert.match(bad(fa('a', { persona: { permissionSets: [] } })), /^a: no persona.profile/);
});

test('--since: a flowAccess check reads its own flow only', { timeout: 30_000 }, async (t) => {
  const out = await coverPlan(t, [fa('f', { covers: [`flows/${FA}`, 'flows/Other_Flow'] })], [`flows/${FA}.flow-meta.xml`, 'flows/Other_Flow.flow-meta.xml']);
  assert.ok(out.includes('flows/Other_Flow UNCOVERED'), out.join('\n'));
  assert.ok(out.includes('NOTE f: covers flows/Other_Flow, which it does not read, so it covers nothing'), out.join('\n'));
  assert.ok(out.includes(`flows/${FA} f`), out.join('\n'));
});

test('--since: a flowAccess check reads a field only where its flow reads the data, in a data element on that object', { timeout: 30_000 }, async (t) => {
  const F = 'objects/SfUiProbe__c/fields/';
  const changed = [`${F}Kind__c.field-meta.xml`, `${F}Count__c.field-meta.xml`, `${F}Name.field-meta.xml`, `${F}Size__c.field-meta.xml`, `${F}Other__c.field-meta.xml`, 'objects/Account/fields/Kind__c.field-meta.xml'].map((k) => `${D}${k}`);
  const plan = async (mode, expect = { run: true }, status = 'Active') => {
    const p = project(t, [fa('f', { expect, covers: [`flows/${FA}`, `${F}Kind__c`, `${F}Count__c`, `${F}Name`, `${F}Size__c`, `${F}Other__c`, 'objects/Account/fields/Kind__c'] })]);
    touch(p.dir, changed);
    put(p, `flows/${FA}.flow-meta.xml`, FA_FLOW({ mode, status, body: FA_GET.replace('</recordLookups>', '<sortField>Size__c</sortField></recordLookups>') + FA_UPD }));
    return (await run(['verify', '--checks', p.file, '--plan', '--since', 'main'], { git: gitOf(changed) })).out;
  };
  const out = await plan('DefaultMode');
  // Kind__c an output, Count__c an input, Name a queried field, Size__c a sort field.
  for (const k of [`${F}Kind__c f`, `${F}Count__c f`, `${F}Name f`, `${F}Size__c f`, `${F}Other__c UNCOVERED`, 'objects/Account/fields/Kind__c UNCOVERED']) assert.ok(out.includes(k), `${k}: ${out.join('\n')}`);
  // A system-context flow reads no grant, so it covers no field.
  const sys = await plan('SystemModeWithSharing');
  assert.ok(sys.includes(`${F}Kind__c UNCOVERED`), sys.join('\n'));
  // A persona that must not run the flow reads none of its data.
  const off = await plan('DefaultMode', { run: false });
  assert.ok(off.includes(`${F}Kind__c UNCOVERED`), off.join('\n'));
  // A non-Active flow, or one with no status (deployed as Draft), reads no data.
  for (const status of ['Draft', null]) {
    const draft = await plan('DefaultMode', { run: true }, status);
    assert.ok(draft.includes(`${F}Kind__c UNCOVERED`), `${status}: ${draft.join('\n')}`);
  }
});

test('flowAccess: a restricted flow a branch set enables passes, its data granted, the screens handed to the browser; a Name field needs no row', { timeout: 30_000 }, async (t) => {
  const o = faOrg();
  const r = await gofa(faProject(t, fa('f')), o);
  assert.equal(r.out[0], `PASS f ${FA} run (branch permission set SfUi_Probe; ${DEFAULT_CTX}; ${RUN_NOTE}) [predicted]`, r.out.join('\n'));
  assert.equal(r.out[1], FA_DATA, r.out.join('\n'));
  assert.equal(r.out[2], `NEEDS BROWSER f ${FA} screens what the screens show and save needs a browser (requirement: req f)`);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.ok(!o.asked.some((q) => /FROM SetupEntityAccess|FROM FlowDefinitionView/.test(q)), 'the org is not asked for flow access');
  const runFlow = o.asked.filter((q) => /PermissionsRunFlow/.test(q));
  assert.deepEqual(runFlow, [], 'a restricted flow does not ask Run Flows');
});

test('flowAccess: a restricted flow no set enables fails on expect.run true, and passes on expect.run false', { timeout: 30_000 }, async (t) => {
  const r = await gofa(faProject(t, fa('f'), FA_FLOW(), FA_SET({ flow: false })));
  assert.equal(r.code, 1, r.out.join('\n'));
  assert.equal(r.out[0], `FAIL f ${FA} run Standard Platform User + SfUi_Probe cannot run ${FA}; no set in the branch or the org grants it (org; ${DEFAULT_CTX}; ${NO_DATA}; ${RUN_NOTE}) [predicted] (requirement: req f)`, r.out.join('\n'));
  const off = await gofa(faProject(t, fa('f', { expect: { run: false } }), FA_FLOW(), FA_SET({ flow: false })));
  assert.match(off.out[0], new RegExp(`^PASS f ${FA} run \\(org; `), off.out.join('\n'));
});

test('flowAccess: a persona that cannot run the flow gets no data lines, and the run line says so', { timeout: 30_000 }, async (t) => {
  // The set cannot read Kind__c, so a data line would fail if the data were read.
  const off = await gofa(faProject(t, fa('f', { expect: { run: false } }), FA_FLOW(), FA_SET({ flow: false, kind: false })));
  assert.equal(off.out[0], `PASS f ${FA} run (org; ${DEFAULT_CTX}; ${NO_DATA}; ${RUN_NOTE}) [predicted]`, off.out.join('\n'));
  assert.ok(!off.out.some((l) => l.startsWith('NEEDS BROWSER')), 'no screens hand-off for a persona that cannot run the flow: ' + off.out.join('\n'));
  assert.equal(off.code, 0, off.out.join('\n'));
  // A system-context flow reads no data for anyone, so it gets no note.
  const sys = await gofa(faProject(t, fa('f', { expect: { run: false } }), FA_FLOW({ mode: 'SystemModeWithSharing' }), FA_SET({ flow: false })));
  assert.match(sys.out[0], new RegExp(`^PASS f ${FA} run \\(org; runs in system context with sharing: [^;]*; [^;]*; ${RUN_NOTE}\\) \\[predicted\\]$`), sys.out.join('\n'));
  // Control: the persona that can run it gets the failing data line.
  const on = await gofa(faProject(t, fa('f'), FA_FLOW(), FA_SET({ kind: false })));
  assert.ok(on.out.some((l) => l.startsWith(`FAIL f ${FA} Get_Kind SfUiProbe__c.Kind__c cannot read`)), on.out.join('\n'));
});

test('flowAccess: a persona that must not run the flow but can gets the run FAIL and no data lines', { timeout: 30_000 }, async (t) => {
  const r = await gofa(faProject(t, fa('f', { expect: { run: false } }), FA_FLOW(), FA_SET({ kind: false })));
  assert.match(r.out[0], new RegExp(`^FAIL f ${FA} run .* can run ${FA}, the requirement says not`), r.out.join('\n'));
  assert.ok(!r.out.some((l) => / Get_Kind | data \(/.test(l)), r.out.join('\n'));
});

test('flowAccess: the screens are handed to the browser only when the persona should run the flow and can', { timeout: 30_000 }, async (t) => {
  const screens = (r) => r.out.some((l) => l.startsWith(`NEEDS BROWSER f ${FA} screens`));
  assert.equal(screens(await gofa(faProject(t, fa('f'), FA_FLOW(), FA_SET({ flow: false })))), false, 'cannot run, should');
  assert.equal(screens(await gofa(faProject(t, fa('f', { expect: { run: false } })))), false, 'can run, must not');
  assert.equal(screens(await gofa(faProject(t, fa('f')))), true, 'control: can run, should');
});

test('flowAccess: the org\'s SetupEntityAccess decides a restricted flow for a set with no branch file, verified', { timeout: 30_000 }, async (t) => {
  const o = faOrg({ grantedBy: ['0PSnamed'], objectGrants: ['Read', 'Edit'], fieldGrants: ['Read', 'Edit'] });
  const r = await gofa(faProject(t, fa('f'), FA_FLOW(), null), o);
  assert.equal(r.out[0], `PASS f ${FA} run (org; ${DEFAULT_CTX}; the org's active version matches the branch flow; ${RUN_NOTE}) [verified]`, r.out.join('\n'));
  assert.equal(r.out[1], FA_DATA);
  assert.ok(o.asked.some((q) => q.includes("SetupEntityType = 'FlowDefinition' AND SetupEntityId = '300FLOW' AND ParentId IN")), o.asked.join('\n'));
  // The run read resolved the persona, so a not-permissionable field reads no grant; control: Kind__c does.
  const rows = o.asked.filter((q) => /FROM FieldPermissions/.test(q));
  assert.ok(rows.some((q) => q.includes(".Kind__c'")), rows.join('\n'));
  assert.ok(!rows.some((q) => q.includes(".Name'")), rows.join('\n'));
  // Control: the same set without the org's grant fails, verified.
  const red = await gofa(faProject(t, fa('f'), FA_FLOW(), null), faOrg({ grantedBy: [], objectGrants: ['Read', 'Edit'], fieldGrants: ['Read', 'Edit'] }));
  assert.match(red.out[0], new RegExp(`^FAIL f ${FA} run .* cannot run ${FA}; no set in the branch or the org grants it \\(org; .*\\) \\[verified\\]`), red.out.join('\n'));
  // A flow the org does not hold: no org set can enable it, so the answer is the branch's.
  const gone = await gofa(faProject(t, fa('f'), FA_FLOW(), null), faOrg({ flowDef: null, grantedBy: ['0PSnamed'], objectGrants: ['Read', 'Edit'], fieldGrants: ['Read', 'Edit'] }));
  assert.match(gone.out[0], new RegExp(`^FAIL f ${FA} run .* cannot run ${FA}; no set in the branch grants it, and the org does not hold the flow \\(org; .*\\) \\[predicted\\]`), gone.out.join('\n'));
});

test('flowAccess: a restricted flow only the branch holds names the branch sets that enable it in a fail', { timeout: 30_000 }, async (t) => {
  const p = faProject(t, fa('f'), FA_FLOW(), FA_SET({ flow: false }));
  put(p, 'permissionsets/SfUi_X_Access.permissionset-meta.xml', `<PermissionSet><flowAccesses><enabled>true</enabled><flow>${FA}</flow></flowAccesses></PermissionSet>`);
  const o = faOrg({ flowDef: null });
  const r = await gofa(p, o);
  assert.match(r.out[0], new RegExp(`^FAIL f ${FA} run .* cannot run ${FA}; granted by: SfUi_X_Access \\(branch\\) \\(`), r.out.join('\n'));
  // With no branch set to name, the org is not asked who grants it: it does not hold the flow.
  const none = faOrg({ flowDef: null });
  const q = await gofa(faProject(t, fa('f'), FA_FLOW(), FA_SET({ flow: false })), none);
  assert.match(q.out[0], /; no set in the branch grants it, and the org does not hold the flow \(/, q.out.join('\n'));
  assert.ok(!none.asked.some((x) => /FROM SetupEntityAccess/.test(x)), none.asked.join('\n'));
});

test('flowAccess: its own org reads and its describe carry the run\'s stop signal', { timeout: 30_000 }, async (t) => {
  const o = faOrg({ grantedBy: ['0PSnamed'], objectGrants: ['Read', 'Edit'], fieldGrants: ['Read', 'Edit'] });
  const call = o.api.call;
  const carried = [];
  o.api.call = async (x, p, opts) => { if (opts?.signal) carried.push(decodeURIComponent(p)); return call(x, p, opts); };
  const stop = new AbortController();
  const r = await run(['verify', '--org', 'x', '--checks', faProject(t, fa('f'), FA_FLOW(), null).file], { api: o.api, sf: async () => assert.fail('no sf'), signal: stop.signal });
  assert.match(r.out[0], /^PASS f /, r.out.join('\n'));
  for (const want of ['FROM FlowDefinitionView', 'FROM SetupEntityAccess', '/tooling/query', '/sobjects/SfUiProbe__c/describe']) assert.ok(carried.some((q) => q.includes(want)), `${want}: ${carried.join('\n')}`);
});

test('flowAccess: a stop mid-check gives no ERROR line, and the run lists the check STOPPED', { timeout: 30_000 }, async (t) => {
  // at: the read the stop cuts short, in flowData (the describe) or before it (FlowDefinitionView).
  const stopAt = async (at) => {
    const o = faOrg({ grantedBy: ['0PSnamed'], objectGrants: ['Read', 'Edit'], fieldGrants: ['Read', 'Edit'] });
    const call = o.api.call;
    const stop = new AbortController();
    o.api.call = async (x, p, opts) => { if (decodeURIComponent(p).includes(at)) { stop.abort(); throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }); } return call(x, p, opts); };
    return run(['verify', '--org', 'x', '--checks', faProject(t, fa('f'), FA_FLOW(), null).file], { api: o.api, sf: async () => assert.fail('no sf'), signal: stop.signal });
  };
  for (const at of ['/sobjects/SfUiProbe__c/describe', 'FROM FlowDefinitionView']) {
    const r = await stopAt(at);
    assert.ok(!r.out.some((l) => l.startsWith('ERROR f ')), `${at}: ${r.out.join('\n')}`);
    assert.ok(r.out.includes('STOPPED f (stopped by a signal)'), `${at}: ${r.out.join('\n')}`);
  }
});

test('flowAccess: a stop during a grant read, which carries no signal, gives no lines for the check', { timeout: 30_000 }, async (t) => {
  // The grant read still answers; the stop lands while it runs. Two elements: the next one ends the check; one: the loop's end does.
  for (const [at, body] of [['FROM FieldPermissions', undefined], ['FROM ObjectPermissions', undefined], ['FROM FieldPermissions', FA_GET], ['FROM ObjectPermissions', FA_UPD]]) {
    const o = faOrg({ grantedBy: ['0PSnamed'], objectGrants: ['Read', 'Edit'], fieldGrants: ['Read', 'Edit'] });
    const call = o.api.call;
    const stop = new AbortController();
    o.api.call = async (x, p, opts) => { if (!stop.signal.aborted && decodeURIComponent(p).includes(at)) stop.abort(); return call(x, p, opts); };
    const r = await run(['verify', '--org', 'x', '--checks', faProject(t, fa('f'), FA_FLOW(body ? { body } : {}), null).file], { api: o.api, sf: async () => assert.fail('no sf'), signal: stop.signal });
    assert.ok(!r.out.some((l) => /^(PASS|FAIL|ERROR|NEEDS BROWSER) f /.test(l)), `${at}${body ? ' (one element)' : ''}: ${r.out.join('\n')}`);
    assert.ok(r.out.includes('STOPPED f (stopped by a signal)'), `${at}: ${r.out.join('\n')}`);
  }
});

test('flowAccess: the flow\'s DurableId is the local row first, as its sibling lookups order it', { timeout: 30_000 }, async (t) => {
  const o = faOrg({ grantedBy: ['0PSnamed'], objectGrants: ['Read', 'Edit'], fieldGrants: ['Read', 'Edit'] });
  await gofa(faProject(t, fa('f'), FA_FLOW(), null), o);
  const def = o.asked.filter((q) => /FROM FlowDefinitionView/.test(q));
  assert.equal(def.length, 1, o.asked.join('\n'));
  assert.match(def[0], /ORDER BY NamespacePrefix NULLS FIRST LIMIT 1$/, def[0]);
});

test('flowAccess: the run line is verified only when the org\'s active version matches the branch flow on restrict and runInMode', { timeout: 30_000 }, async (t) => {
  const grant = { grantedBy: ['0PSnamed'], objectGrants: ['Read', 'Edit'], fieldGrants: ['Read', 'Edit'] };
  const line = async (extra, flow = FA_FLOW()) => {
    const o = faOrg({ ...grant, ...extra });
    return { o, l: (await gofa(faProject(t, fa('f'), flow, null), o)).out[0] };
  };
  // An absent runInMode in the org's Metadata is DefaultMode, as on the branch.
  const ok = await line({});
  assert.equal(ok.l, `PASS f ${FA} run (org; ${DEFAULT_CTX}; the org's active version matches the branch flow; ${RUN_NOTE}) [verified]`);
  assert.ok(ok.o.asked.includes("SELECT Metadata FROM Flow WHERE Id = '301V'"), ok.o.asked.join('\n'));
  const open = await line({ flowMeta: { isAdditionalPermissionRequiredToRun: false, runInMode: 'DefaultMode' } });
  assert.equal(open.l, `PASS f ${FA} run (org; ${DEFAULT_CTX}; the org's active version differs: restricted false vs true; ${RUN_NOTE}) [predicted]`);
  const sys = await line({ flowMeta: { isAdditionalPermissionRequiredToRun: true, runInMode: 'SystemModeWithSharing' } });
  assert.equal(sys.l, `PASS f ${FA} run (org; ${DEFAULT_CTX}; the org's active version differs: runInMode SystemModeWithSharing vs DefaultMode; ${RUN_NOTE}) [predicted]`);
  const none = await line({ activeVersion: null });
  assert.equal(none.l, `PASS f ${FA} run (org; ${DEFAULT_CTX}; the org has no active version of ${FA}; ${RUN_NOTE}) [predicted]`);
  assert.ok(!none.o.asked.some((q) => /FROM Flow WHERE/.test(q)), 'no active version, no Tooling read');
  // A branch set took part: the line is predicted already and the org's version is not asked.
  const o = faOrg();
  const br = await gofa(faProject(t, fa('f')), o);
  assert.match(br.out[0], /\) \[predicted\]$/, br.out.join('\n'));
  assert.ok(!o.asked.some((q) => /FROM Flow WHERE|FROM FlowDefinitionView/.test(q)), o.asked.join('\n'));
});

test('flowAccess: a branch flow whose status is not Active runs for no one, quoting Help; an Active one runs as before', { timeout: 30_000 }, async (t) => {
  const quote = '(Help, flow_distribute_internal_action: "The flow must be active. If you later deactivate the flow, the action doesn\'t appear at runtime.")';
  // The org holds no active version, so no one runs the flow.
  const none = faOrg({ activeVersion: null });
  const r = await gofa(faProject(t, fa('f'), FA_FLOW({ status: 'Draft' })), none);
  assert.equal(r.out[0], `FAIL f ${FA} run Standard Platform User + SfUi_Probe cannot run ${FA} (status Draft on the branch: no one can run it ${quote}; ${DEFAULT_CTX}; ${NO_DATA}; ${RUN_NOTE}) [predicted] (requirement: req f)`, r.out.join('\n'));
  const off = await gofa(faProject(t, fa('f', { expect: { run: false } }), FA_FLOW({ status: 'Obsolete' })), faOrg({ flowDef: null }));
  assert.match(off.out[0], new RegExp(`^PASS f ${FA} run \\(status Obsolete on the branch: `), off.out.join('\n'));
  // No status deploys as Draft (Metadata API, Flow type).
  const bare = await gofa(faProject(t, fa('f'), FA_FLOW({ status: null })), faOrg({ activeVersion: null }));
  assert.match(bare.out[0], new RegExp(`^FAIL f ${FA} run .* cannot run ${FA} \\(no status \\(it deploys as Draft\\) on the branch: no one can run it `), bare.out.join('\n'));
  // The org keeps its active version running, so the branch file does not say what the persona runs.
  for (const status of ['Draft', null]) {
    const kept = await gofa(faProject(t, fa('f'), FA_FLOW({ status })));
    assert.equal(kept.out.filter((l) => l.includes(` f ${FA}`)).length, 1, kept.out.join('\n'));
    assert.match(kept.out[0], new RegExp(`^ERROR f ${FA} flows/${FA} has ${status ? 'status Draft' : 'no status \\(it deploys as Draft\\)'} on the branch, but the org's active version keeps running \\(measured: a Draft or Obsolete deploy adds an inactive version\\), so the branch file does not say what the persona runs\\. Update or remove the check`), kept.out.join('\n'));
  }
  // Control: Active runs as before, and asks the org nothing about the flow.
  const o = faOrg();
  const on = await gofa(faProject(t, fa('f'), FA_FLOW()), o);
  assert.match(on.out[0], new RegExp(`^PASS f ${FA} run \\(branch permission set SfUi_Probe; `), on.out.join('\n'));
  assert.ok(!o.asked.some((q) => /FROM FlowDefinitionView/.test(q)), o.asked.join('\n'));
});

test('flowAccess: an unrestricted flow needs Run Flows', { timeout: 30_000 }, async (t) => {
  const flow = FA_FLOW({ restricted: false });
  const r = await gofa(faProject(t, fa('f'), flow, FA_SET({ flow: false, runFlow: true })));
  assert.equal(r.out[0], `PASS f ${FA} run (branch permission set SfUi_Probe; ${DEFAULT_CTX}; ${RUN_NOTE}) [predicted]`, r.out.join('\n'));
  const red = await gofa(faProject(t, fa('f'), flow, FA_SET({ flow: true, runFlow: false })));
  assert.match(red.out[0], new RegExp(`^FAIL f ${FA} run .* cannot run ${FA}; `), 'flow access alone does not run an unrestricted flow: ' + red.out.join('\n'));
  const org1 = await gofa(faProject(t, fa('f'), flow, null), faOrg({ runFlow: ['0PSnamed'], objectGrants: ['Read', 'Edit'], fieldGrants: ['Read', 'Edit'], flowMeta: {} }));
  assert.match(org1.out[0], new RegExp(`^PASS f ${FA} run \\(org; .*\\) \\[verified\\]`), org1.out.join('\n'));
});

test('flowAccess: Manage Flow also runs an unrestricted flow, from a branch set or the org', { timeout: 30_000 }, async (t) => {
  const flow = FA_FLOW({ restricted: false });
  const r = await gofa(faProject(t, fa('f'), flow, FA_SET({ flow: false, manageFlow: true })));
  assert.equal(r.out[0], `PASS f ${FA} run (branch permission set SfUi_Probe, Manage Flow; ${DEFAULT_CTX}; ${RUN_NOTE}) [predicted]`, r.out.join('\n'));
  const o = faOrg({ manageFlow: ['0PSnamed'], objectGrants: ['Read', 'Edit'], fieldGrants: ['Read', 'Edit'], flowMeta: {} });
  const org1 = await gofa(faProject(t, fa('f'), flow, null), o);
  assert.equal(org1.out[0], `PASS f ${FA} run (org, Manage Flow; ${DEFAULT_CTX}; the org's active version matches the branch flow; ${RUN_NOTE}) [verified]`, org1.out.join('\n'));
  // A fail names the sets that hold either permission: a branch file first, else the org's.
  const q = faProject(t, fa('f'), flow, FA_SET({ flow: false }));
  put(q, 'permissionsets/Flow_Admin.permissionset-meta.xml', '<PermissionSet><userPermissions><enabled>true</enabled><name>ManageInteraction</name></userPermissions></PermissionSet>');
  assert.match((await gofa(q)).out[0], /; granted by: Flow_Admin \(branch\) \(org; /);
  const red = faOrg({ grantors: ['Flow_Admins'] });
  await gofa(faProject(t, fa('f'), flow, FA_SET({ flow: false })), red);
  assert.ok(red.asked.some((q) => q.includes('FROM PermissionSet WHERE (PermissionsRunFlow = true OR PermissionsManageInteraction = true) AND IsOwnedByProfile = false')), red.asked.join('\n'));
});

test('flowAccess: a run only a session-based set gives is NEEDS BROWSER naming the set; another source, or a no, is unchanged', { timeout: 30_000 }, async (t) => {
  const go = async (o, { run: want = true, restricted = true } = {}) => (await gofa(faProject(t, fa('f', { expect: { run: want } }), FA_FLOW({ restricted }), null),
    faOrg({ sessionSets: ['SfUi_Probe'], objectGrants: ['Read', 'Edit'], fieldGrants: ['Read', 'Edit'], ...(restricted ? {} : { flowMeta: {} }), ...o }))).out[0];
  const handed = (line, from) => assert.ok(line.startsWith(`NEEDS BROWSER f ${FA} run session-based source: valid only in the session that activates it: Standard Platform User + SfUi_Probe can run ${FA} only in a session that activates SfUi_Probe; sf_login_as runs no login flow, so its session may not activate SfUi_Probe: a no read there is not a FAIL (${from}; `), line);
  const PASS = new RegExp(`^PASS f ${FA} run `);
  const UNWANTED = new RegExp(`^FAIL f ${FA} run .* can run ${FA}, the requirement says not`);
  // A restricted flow, by its flow access.
  handed(await go({ grantedBy: ['0PSnamed'] }), 'org');
  assert.match(await go({ grantedBy: ['0PSnamed'], sessionSets: [] }), PASS, 'control: the same set needing no activation');
  assert.match(await go({ grantedBy: ['0PSprofile', '0PSnamed'] }), PASS, 'the profile enables it too: no session needed');
  assert.match(await go({ grantedBy: ['0PSnamed'] }, { run: false }), UNWANTED, 'an unexpected yes stays a FAIL');
  assert.match(await go({}), new RegExp(`^FAIL f ${FA} run .* cannot run ${FA}`), 'a no is unchanged');
  // An unrestricted flow, by Run Flows or Manage Flow.
  const open = { restricted: false };
  handed(await go({ runFlow: ['0PSnamed'] }, open), 'org');
  handed(await go({ manageFlow: ['0PSnamed'] }, open), 'org, Manage Flow');
  handed(await go({ runFlow: ['0PSnamed'], manageFlow: ['0PSnamed'] }, open), 'org');
  assert.match(await go({ runFlow: ['0PSnamed'], manageFlow: ['0PSprofile'] }, open), new RegExp(`^PASS f ${FA} run \\(org, Manage Flow; `), 'Manage Flow on the profile runs it outside the session');
  assert.match(await go({ runFlow: ['0PSnamed'], manageFlow: ['0PSprofile'] }, { ...open, run: false }), new RegExp(`${UNWANTED.source} \\(org, Manage Flow; `), 'an unexpected yes names the source that holds in every session');
  // One set gives Run Flows and another Manage Flow: either one runs it.
  const two = faProject(t, fa('f', { persona: BOTH }), FA_FLOW({ restricted: false }), SESSION_SET(userPermission('RunFlow')));
  put(two, 'permissionsets/SfUi_Second.permissionset-meta.xml', SESSION_SET(userPermission('ManageInteraction')));
  const either = (await gofa(two, faOrg({ flowMeta: {} }))).out[0];
  assert.ok(either.includes(`can run ${FA} only in a session that activates SfUi_Probe or SfUi_Second; `), either);
});

test('flowAccess: each runInMode gives its context sentence; only the user modes read the data', { timeout: 30_000 }, async (t) => {
  const modes = [
    ['DefaultMode', DEFAULT_CTX, true], [null, DEFAULT_CTX, true],
    ['UserMode', 'runs in user context and enforces user permissions, even under a system-context caller', true],
    ['SystemModeWithSharing', 'runs in system context with sharing: the persona\'s object and field limits do not apply; sharing does', false],
    ['SystemModeWithoutSharing', 'runs in system context without sharing: the persona\'s object, field and sharing limits do not apply', false],
    ['OddMode', 'runInMode OddMode not known: limits not read', false],
  ];
  for (const [mode, sentence, data] of modes) {
    // The set cannot read Kind__c: a data line fails wherever data is read.
    const r = await gofa(faProject(t, fa('f'), FA_FLOW({ mode }), FA_SET({ kind: false })));
    assert.equal(r.out[0], `PASS f ${FA} run (branch permission set SfUi_Probe; ${sentence}; ${RUN_NOTE}) [predicted]`, `${mode}: ${r.out.join('\n')}`);
    assert.equal(r.out.some((l) => l.startsWith(`FAIL f ${FA} Get_Kind`)), data, `${mode}: ${r.out.join('\n')}`);
    if (!data) assert.deepEqual(r.out.slice(1, 2), [`NEEDS BROWSER f ${FA} screens what the screens show and save needs a browser (requirement: req f)`], `${mode}: no data lines`);
  }
});

test('flowAccess data: a Get field the persona cannot read fails, an Update object it cannot edit fails, an Update field it cannot edit is handed off', { timeout: 30_000 }, async (t) => {
  const get = await gofa(faProject(t, fa('f'), FA_FLOW(), FA_SET({ kind: false })));
  assert.equal(get.code, 1);
  assert.equal(get.out[1], `FAIL f ${FA} Get_Kind SfUiProbe__c.Kind__c cannot read SfUiProbe__c.Kind__c; the flow ends with an error (measured) [predicted] (requirement: req f)`, get.out.join('\n'));
  assert.ok(!get.out.some((l) => / data \(/.test(l)), 'no data pass line beside a finding');
  const obj = await gofa(faProject(t, fa('f'), FA_FLOW(), FA_SET({ edit: false })));
  assert.equal(obj.out[1], `FAIL f ${FA} Set_Count cannot edit SfUiProbe__c; the flow ends with an error (Help: flow_distribute_context) [predicted] (requirement: req f)`, obj.out.join('\n'));
  assert.ok(!obj.out.some((l) => l.includes('SfUiProbe__c.Count__c')), 'no field line past a missing object verb');
  const fld = await gofa(faProject(t, fa('f'), FA_FLOW(), FA_SET({ count: false })));
  assert.equal(fld.out[1], `NEEDS BROWSER f ${FA} Set_Count SfUiProbe__c.Count__c cannot edit SfUiProbe__c.Count__c: not measured (Help: the field is inaccessible to the flow) (requirement: req f)`, fld.out.join('\n'));
  assert.equal(fld.code, 0, fld.out.join('\n'));
  const vars = await gofa(faProject(t, fa('f'), FA_FLOW({ body: '<recordUpdates><name>Save_Var</name><inputReference>rec</inputReference></recordUpdates><recordLookups><name>Get_All</name><object>SfUiProbe__c</object><storeOutputAutomatically>true</storeOutputAutomatically></recordLookups>' })));
  assert.deepEqual(vars.out.slice(1, 3), [`NEEDS BROWSER f ${FA} Get_All all fields stores all fields: not measured (requirement: req f)`, `NEEDS BROWSER f ${FA} Save_Var object from a variable: not read (requirement: req f)`], vars.out.join('\n'));
});

test('flowAccess data: Create and Delete need their object verb, a Get its object read; View All Fields reads a field; a field nobody can write is handed off', { timeout: 30_000 }, async (t) => {
  const el = (tag, name, extra = '') => `<${tag}><name>${name}</name><object>SfUiProbe__c</object>${extra}</${tag}>`;
  const body = el('recordCreates', 'Add_Probe') + el('recordDeletes', 'Drop_Probe');
  const r = await gofa(faProject(t, fa('f'), FA_FLOW({ body })));
  assert.deepEqual(r.out.slice(1, 3), [`FAIL f ${FA} Add_Probe cannot create SfUiProbe__c; the flow ends with an error (Help: flow_distribute_context) [predicted] (requirement: req f)`,
    `FAIL f ${FA} Drop_Probe cannot delete SfUiProbe__c; the flow ends with an error (Help: flow_distribute_context) [predicted] (requirement: req f)`], r.out.join('\n'));
  const read = await gofa(faProject(t, fa('f'), FA_FLOW(), FA_SET({ read: false, edit: false })));
  assert.equal(read.out[1], `FAIL f ${FA} Get_Kind cannot read SfUiProbe__c; the flow ends with an error (Help: flow_distribute_context) [predicted] (requirement: req f)`, read.out.join('\n'));
  const vaf = await gofa(faProject(t, fa('f'), FA_FLOW(), FA_SET({ kind: false }).replace('<object>SfUiProbe__c</object>', '<viewAllFields>true</viewAllFields><object>SfUiProbe__c</object>')));
  assert.equal(vaf.out[1], FA_DATA, 'View All Fields reads Kind__c: ' + vaf.out.join('\n'));
  const locked = FA_FLOW({ body: el('recordUpdates', 'Set_Auto', '<inputAssignments><field>Auto__c</field></inputAssignments>') });
  const lock = await gofa(faProject(t, fa('f'), locked), faOrg({ describe: [...FA_DESCRIBE, { name: 'Auto__c', permissionable: false, updateable: false, createable: false }] }));
  assert.equal(lock.out[1], `NEEDS BROWSER f ${FA} Set_Auto SfUiProbe__c.Auto__c cannot edit SfUiProbe__c.Auto__c: not permissionable, and the describe says the field is not updateable (requirement: req f)`, lock.out.join('\n'));
});

test('flowAccess data: Modify All Data grants every object verb with no object row, View All Data object read only, and neither grants a field', { timeout: 30_000 }, async (t) => {
  const el = (tag, name) => `<${tag}><name>${name}</name><object>SfUiProbe__c</object></${tag}>`;
  const flow = FA_FLOW({ body: el('recordCreates', 'Add_Probe') + el('recordDeletes', 'Drop_Probe') });
  const none = FA_SET({ read: false, edit: false });
  assert.equal((await gofa(faProject(t, fa('f'), flow, none), faOrg({ allData: 'modify' }))).out[1], FA_DATA, 'Modify All Data creates and deletes');
  assert.match((await gofa(faProject(t, fa('f'), flow, none))).out[1], /^FAIL f \S+ Add_Probe cannot create SfUiProbe__c/, 'control: no row and no Modify All Data');
  const view = await gofa(faProject(t, fa('f'), FA_FLOW(), none), faOrg({ allData: 'view' }));
  assert.equal(view.out[1], `FAIL f ${FA} Set_Count cannot edit SfUiProbe__c; the flow ends with an error (Help: flow_distribute_context) [predicted] (requirement: req f)`, 'View All Data reads, it does not edit: ' + view.out.join('\n'));
  // Help, users_profiles_view_all_mod_all: neither overrides field-level security.
  const fls = await gofa(faProject(t, fa('f'), FA_FLOW(), FA_SET({ kind: false })), faOrg({ allData: 'modify' }));
  assert.equal(fls.out[1], `FAIL f ${FA} Get_Kind SfUiProbe__c.Kind__c cannot read SfUiProbe__c.Kind__c; the flow ends with an error (measured) [predicted] (requirement: req f)`, fls.out.join('\n'));
});

test('flowAccess data: access only a session-based set gives is NEEDS BROWSER naming the set; another source, a no and an expected no are unchanged', { timeout: 30_000 }, async (t) => {
  // Two org sets, SfUi_Probe (0PSnamed) and the profile (0PSprofile); by default the profile enables the flow and only SfUi_Probe is session-based.
  const lines = async (o, { body, run: want = true, set = null } = {}) => (await gofa(faProject(t, fa('f', { expect: { run: want } }), FA_FLOW({ body }), set),
    faOrg({ sessionSets: ['SfUi_Probe'], grantedBy: ['0PSprofile'], objectGrants: ['Read', 'Edit'], ...o }))).out.filter((l) => !l.includes(' screens ') && /^(PASS|FAIL|ERROR|NEEDS)/.test(l)).slice(1);
  const handed = (el, can) => `NEEDS BROWSER f ${FA} ${el} session-based source: valid only in the session that activates it: Standard Platform User + SfUi_Probe can ${can} only in a session that activates SfUi_Probe; sf_login_as runs no login flow, so its session may not activate SfUi_Probe: an error or a missing value at ${el} there is not a FAIL (requirement: req f)`;
  const K = 'SfUiProbe__c.Kind__c', C = 'SfUiProbe__c.Count__c';
  const NAMED = ['0PSnamed'], PROFILE = ['0PSprofile'];
  assert.deepEqual(await lines({ grantIds: NAMED }), [handed('Get_Kind', `read SfUiProbe__c, read ${K}`), handed('Set_Count', `edit SfUiProbe__c, edit ${C}`)], 'object and fields');
  assert.deepEqual(await lines({ grantIds: NAMED, sessionSets: [] }), [FA_DATA], 'control: the same set needing no activation');
  assert.deepEqual(await lines({ grantIds: ['0PSnamed', '0PSprofile'] }), [FA_DATA], 'the profile gives it too: no session needed');
  // One side only: the object from the set, then the fields.
  assert.deepEqual(await lines({ grantIds: NAMED, fieldGrantIds: PROFILE }), [handed('Get_Kind', 'read SfUiProbe__c'), handed('Set_Count', 'edit SfUiProbe__c')], 'the object alone');
  assert.deepEqual(await lines({ grantIds: PROFILE, fieldGrantIds: NAMED, objectGrants: ['Read', 'Edit'] }), [handed('Get_Kind', `read ${K}`), handed('Set_Count', `edit ${C}`)], 'the fields alone');
  // A filter field is read too.
  const filter = `<recordLookups><name>Find</name><filters><field>Kind__c</field></filters><object>SfUiProbe__c</object><queriedFields>Name</queriedFields></recordLookups>`;
  assert.deepEqual(await lines({ grantIds: PROFILE, fieldGrantIds: NAMED }, { body: filter }), [handed('Find', `read ${K}`)], 'a filter field');
  // View All Data or Modify All Data on the profile gives the object outside the session.
  assert.deepEqual(await lines({ grantIds: NAMED, fieldGrantIds: PROFILE, allData: 'modify' }), [FA_DATA], 'Modify All Data on the profile');
  // A session-based Modify All Data does not hide the profile's View All Data.
  const modify = SESSION_SET(`<objectPermissions><allowRead>true</allowRead><object>SfUiProbe__c</object></objectPermissions>${userPermission('ModifyAllData')}`);
  assert.deepEqual(await lines({ grantIds: PROFILE, objectGrants: [], fieldGrantIds: PROFILE, allData: 'view' }, { set: modify, body: FA_GET }), [FA_DATA], 'View All Data on the profile');
  assert.deepEqual(await lines({ grantIds: PROFILE, objectGrants: [], fieldGrantIds: PROFILE }, { set: modify, body: FA_GET }), [handed('Get_Kind', 'read SfUiProbe__c')], 'control: no View All Data');
  // The object from some sets and its field from others: the session needs one set for each, and one that gives both is enough.
  const READ = { object: '<objectPermissions><allowRead>true</allowRead><object>SfUiProbe__c</object></objectPermissions>', field: '<fieldPermissions><editable>false</editable><field>SfUiProbe__c.Kind__c</field><readable>true</readable></fieldPermissions>' };
  for (const [sets, sources] of [
    [{ A: ['object'], B: ['field'] }, 'A and B'],
    [{ A: ['object'], B: ['field'], C: ['field'] }, 'A and (B or C)'],
    [{ A: ['object', 'field'], B: ['field'] }, 'A'],
  ]) {
    const p = faProject(t, fa('f', { persona: { ...BOTH, permissionSets: Object.keys(sets) } }), FA_FLOW({ body: FA_GET }), null);
    for (const [name, reads] of Object.entries(sets)) put(p, `permissionsets/${name}.permissionset-meta.xml`, SESSION_SET(reads.map((x) => READ[x]).join('')));
    const line = (await gofa(p, faOrg({ grantedBy: ['0PSprofile'] }))).out.find((l) => l.includes(' Get_Kind '));
    assert.ok(line.includes(`can read SfUiProbe__c, read ${K} only in a session that activates ${sources}; `), line);
  }
  // A no stays a FAIL, and an expected no gives no data line.
  assert.deepEqual(await lines({ grantIds: [] }), [`FAIL f ${FA} Get_Kind cannot read SfUiProbe__c; the flow ends with an error (Help: flow_distribute_context) [predicted] (requirement: req f)`, `FAIL f ${FA} Set_Count cannot edit SfUiProbe__c; the flow ends with an error (Help: flow_distribute_context) [predicted] (requirement: req f)`], 'a no is unchanged');
  assert.deepEqual(await lines({ grantIds: NAMED, fieldGrantIds: [] }, { body: FA_GET }), [`FAIL f ${FA} Get_Kind ${K} cannot read ${K}; the flow ends with an error (measured) [predicted] (requirement: req f)`, handed('Get_Kind', 'read SfUiProbe__c')], 'a field FAIL stays beside the object\'s hand-off');
  assert.deepEqual(await lines({ grantIds: NAMED }, { run: false }), [], 'an expected no reads no data');
  // A branch set file that needs activation answers as the org's does.
  const file = FA_SET().replace('<PermissionSet>', '<PermissionSet><hasActivationRequired>true</hasActivationRequired>');
  assert.deepEqual(await lines({ grantIds: [] }, { set: file }), [handed('Get_Kind', `read SfUiProbe__c, read ${K}`), handed('Set_Count', `edit SfUiProbe__c, edit ${C}`)], 'a branch set file');
});

test('flowAccess data: a group muting row takes a field\'s edit when it mutes editable, and its read only when it mutes readable and editable', { timeout: 30_000 }, async (t) => {
  const MUTE = (f, readable, editable) => `<MutingPermissionSet><fieldPermissions><editable>${editable}</editable><field>SfUiProbe__c.${f}</field><readable>${readable}</readable></fieldPermissions></MutingPermissionSet>`;
  const go = async (mute) => {
    const p = faProject(t, fa('f', { persona: { profile: 'Standard Platform User', permissionSets: ['Grp'] } }));
    put(p, 'permissionsetgroups/Grp.permissionsetgroup-meta.xml', GROUP_FILE(['SfUi_Probe'], ['Mute']));
    put(p, 'mutingpermissionsets/Mute.mutingpermissionset-meta.xml', mute);
    return (await gofa(p)).out[1];
  };
  assert.equal(await go('<MutingPermissionSet/>'), FA_DATA, 'control: a mute with no field row');
  assert.equal(await go(MUTE('Count__c', false, true)), `NEEDS BROWSER f ${FA} Set_Count SfUiProbe__c.Count__c cannot edit SfUiProbe__c.Count__c: not measured (Help: the field is inaccessible to the flow) (requirement: req f)`, 'muting editable takes edit');
  // Measured 2026-12-01: readable alone stores no row, and the group keeps Read.
  assert.equal(await go(MUTE('Kind__c', true, false)), FA_DATA, 'a readable-only mute leaves read');
  assert.equal(await go(MUTE('Kind__c', true, true)), `FAIL f ${FA} Get_Kind SfUiProbe__c.Kind__c cannot read SfUiProbe__c.Kind__c; the flow ends with an error (measured) [predicted] (requirement: req f)`, 'muting both takes read away');
});

test('flowAccess data: a not-permissionable field an Update sets must be updateable, one a Create sets createable', { timeout: 30_000 }, async (t) => {
  const el = (tag, name) => `<${tag}><name>${name}</name><inputAssignments><field>Parent__c</field></inputAssignments><object>SfUiProbe__c</object></${tag}>`;
  const set = FA_SET().replace('<allowEdit>', '<allowCreate>true</allowCreate><allowEdit>');
  const go1 = async (tag, flags) => (await gofa(faProject(t, fa('f'), FA_FLOW({ body: el(tag, 'Set_Parent') }), set), faOrg({ describe: [...FA_DESCRIBE, { name: 'Parent__c', permissionable: false, ...flags }] }))).out[1];
  // A master-detail that cannot be reparented: createable, not updateable.
  assert.equal(await go1('recordUpdates', { createable: true, updateable: false }), `NEEDS BROWSER f ${FA} Set_Parent SfUiProbe__c.Parent__c cannot edit SfUiProbe__c.Parent__c: not permissionable, and the describe says the field is not updateable (requirement: req f)`);
  assert.equal(await go1('recordCreates', { createable: false, updateable: true }), `NEEDS BROWSER f ${FA} Set_Parent SfUiProbe__c.Parent__c cannot edit SfUiProbe__c.Parent__c: not permissionable, and the describe says the field is not createable (requirement: req f)`);
  // Control: a Create of that master-detail sets it.
  assert.equal(await go1('recordCreates', { createable: true, updateable: false }), FA_DATA);
});

test('flowAccess data: a not-permissionable field the describe locks reads no grant once the run resolved the persona', { timeout: 30_000 }, async (t) => {
  const o = faOrg({ grantedBy: ['0PSnamed'], objectGrants: ['Read', 'Edit'], fieldGrants: ['Read', 'Edit'], describe: [...FA_DESCRIBE, { name: 'Auto__c', permissionable: false, updateable: false, createable: false }] });
  const body = FA_UPD.replace('</inputAssignments>', '</inputAssignments><inputAssignments><field>Auto__c</field></inputAssignments>');
  const r = await gofa(faProject(t, fa('f'), FA_FLOW({ body }), null), o);
  assert.equal(r.out[1], `NEEDS BROWSER f ${FA} Set_Count SfUiProbe__c.Auto__c cannot edit SfUiProbe__c.Auto__c: not permissionable, and the describe says the field is not updateable (requirement: req f)`, r.out.join('\n'));
  // Control: Count__c, which is permissionable, does read its row.
  const rows = o.asked.filter((q) => /FROM FieldPermissions/.test(q));
  assert.ok(rows.some((q) => q.includes(".Count__c'")), rows.join('\n'));
  assert.ok(!rows.some((q) => q.includes(".Auto__c'")), rows.join('\n'));
});

test('flowAccess data: an element that cannot be read is an ERROR line, and the run line and other elements still print', { timeout: 30_000 }, async (t) => {
  const body = '<recordLookups><name>Get_Odd</name><object>Bad-Obj</object></recordLookups><recordLookups><name>Get_Missing</name><object>SfUiProbe__c</object><queriedFields>Missing__c</queriedFields></recordLookups>' + FA_UPD;
  const r = await gofa(faProject(t, fa('f'), FA_FLOW({ body })));
  assert.match(r.out[0], new RegExp(`^PASS f ${FA} run `), r.out.join('\n'));
  assert.deepEqual(r.out.slice(1, 3), [`ERROR f ${FA} Get_Odd object Bad-Obj is not a plain API name (requirement: req f)`, `ERROR f ${FA} Get_Missing no field Missing__c on SfUiProbe__c in the org or on the branch (requirement: req f)`], r.out.join('\n'));
  assert.match(r.out[3], new RegExp(`^NEEDS BROWSER f ${FA} screens`), 'Set_Count is granted, so no line, and the screens still print: ' + r.out.join('\n'));
});

test('flowAccess data: a line names the element by its own name, not a processMetadataValues name inside it', { timeout: 30_000 }, async (t) => {
  const meta = FA_GET.replace('<recordLookups>', '<recordLookups><processMetadataValues><name>evaluationType</name><value><stringValue>always</stringValue></value></processMetadataValues>');
  const r = await gofa(faProject(t, fa('f'), FA_FLOW({ body: meta }), FA_SET({ kind: false })));
  assert.equal(r.out[1], `FAIL f ${FA} Get_Kind SfUiProbe__c.Kind__c cannot read SfUiProbe__c.Kind__c; the flow ends with an error (measured) [predicted] (requirement: req f)`, r.out.join('\n'));
});

test('flowAccess data: a Get\'s Id is granted for read, even for an object only the branch holds', { timeout: 30_000 }, async (t) => {
  const body = '<recordLookups><name>Get_New</name><object>SfUiProbe__c</object><queriedFields>Id</queriedFields><queriedFields>Kind__c</queriedFields></recordLookups>';
  const p = faProject(t, fa('f'), FA_FLOW({ body }), FA_SET({ kind: false }));
  put(p, 'objects/SfUiProbe__c/fields/Kind__c.field-meta.xml', '<CustomField><fullName>Kind__c</fullName><type>Text</type></CustomField>');
  const r = await gofa(p, faOrg({ describe404: true }));
  assert.deepEqual(r.out.slice(1, 3), [`FAIL f ${FA} Get_New SfUiProbe__c.Kind__c cannot read SfUiProbe__c.Kind__c; the flow ends with an error (measured) [predicted] (requirement: req f)`,
    `NEEDS BROWSER f ${FA} screens what the screens show and save needs a browser (requirement: req f)`], r.out.join('\n'));
});

test('flowAccess data: a filter or sort on a standard field of an object only the branch holds is granted, not an ERROR', { timeout: 30_000 }, async (t) => {
  const body = '<recordLookups><name>Get_New</name><filters><field>OwnerId</field></filters><object>SfUiProbe__c</object><queriedFields>Id</queriedFields><sortField>CreatedDate</sortField></recordLookups>'
    + '<recordUpdates><name>Set_Mine</name><filters><field>OwnerId</field></filters><inputAssignments><field>Count__c</field></inputAssignments><object>SfUiProbe__c</object></recordUpdates>';
  const p = faProject(t, fa('f'), FA_FLOW({ body }));
  put(p, 'objects/SfUiProbe__c/fields/Count__c.field-meta.xml', '<CustomField><fullName>Count__c</fullName><type>Number</type></CustomField>');
  const r = await gofa(p, faOrg({ describe404: true }));
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.equal(r.out[1], FA_DATA, r.out.join('\n'));
});

test('flowAccess data: a Create or Update that sets a standard field of an object only the branch holds is handed off, not granted or an ERROR', { timeout: 30_000 }, async (t) => {
  const body = '<recordCreates><name>Add_New</name><inputAssignments><field>Name</field></inputAssignments><inputAssignments><field>CreatedDate</field></inputAssignments><object>SfUiProbe__c</object></recordCreates>'
    + '<recordUpdates><name>Set_Name</name><filters><field>Id</field></filters><filters><field>OwnerId</field></filters><inputAssignments><field>Name</field></inputAssignments><object>SfUiProbe__c</object></recordUpdates>';
  const set = FA_SET().replace('<allowEdit>', '<allowCreate>true</allowCreate><allowEdit>');
  const p = faProject(t, fa('f'), FA_FLOW({ body }), set);
  put(p, 'objects/SfUiProbe__c/SfUiProbe__c.object-meta.xml', '<CustomObject><label>Probe</label></CustomObject>');
  const r = await gofa(p, faOrg({ describe404: true }));
  const why = (el, fld) => `NEEDS BROWSER f ${FA} ${el} SfUiProbe__c.${fld} edit of SfUiProbe__c.${fld} not read: the org lacks the object, so its describe flags are not read (requirement: req f)`;
  // Read of a standard field (the OwnerId filter) stays granted: no line for it.
  assert.deepEqual(r.out.slice(1, 4), [why('Add_New', 'Name'), why('Add_New', 'CreatedDate'), why('Set_Name', 'Name')], r.out.join('\n'));
  assert.ok(!r.out.some((l) => /OwnerId|^ERROR/.test(l)), r.out.join('\n'));
});

test('flowAccess data: a compound part on an object only the branch holds is handed off for read, edit and a filter, never granted', { timeout: 30_000 }, async (t) => {
  const body = '<recordLookups><name>Get_Geo</name><filters><field>Geo__Longitude__s</field></filters><object>SfUiProbe__c</object><queriedFields>Geo__Latitude__s</queriedFields></recordLookups>'
    + '<recordUpdates><name>Set_Geo</name><filters><field>Id</field></filters><inputAssignments><field>Geo__Latitude__s</field></inputAssignments><object>SfUiProbe__c</object></recordUpdates>';
  const p = faProject(t, fa('f'), FA_FLOW({ body }));
  put(p, 'objects/SfUiProbe__c/SfUiProbe__c.object-meta.xml', '<CustomObject><label>Probe</label></CustomObject>');
  const r = await gofa(p, faOrg({ describe404: true }));
  const why = (el, fld) => `NEEDS BROWSER f ${FA} ${el} SfUiProbe__c.${fld} a compound part on an object the org lacks: not read (requirement: req f)`;
  assert.equal(r.out[1], why('Get_Geo', 'Geo__Latitude__s'), `read: ${r.out.join('\n')}`);
  assert.equal(r.out[2], why('Get_Geo', 'Geo__Longitude__s filter'), `filter: ${r.out.join('\n')}`);
  assert.equal(r.out[3], why('Set_Geo', 'Geo__Latitude__s'), `edit: ${r.out.join('\n')}`);
});

test('flowAccess data: a filter or sort field the persona cannot read is handed off, once per field an element reads', { timeout: 30_000 }, async (t) => {
  const get = (name, extra) => `<recordLookups><name>${name}</name><object>SfUiProbe__c</object>${extra}</recordLookups>`;
  const body = get('Get_Filter', '<filters><field>Kind__c</field><operator>EqualTo</operator></filters><queriedFields>Name</queriedFields><sortField>Count__c</sortField>')
    + get('Get_Sort', '<queriedFields>Name</queriedFields><sortField>Kind__c</sortField>')
    + get('Get_Both', '<filters><field>Kind__c</field></filters><queriedFields>Kind__c</queriedFields>')
    + '<recordUpdates><name>Set_By_Kind</name><filters><field>Kind__c</field></filters><inputAssignments><field>Count__c</field></inputAssignments><object>SfUiProbe__c</object></recordUpdates>';
  const r = await gofa(faProject(t, fa('f'), FA_FLOW({ body }), FA_SET({ kind: false })));
  const off = (n) => `NEEDS BROWSER f ${FA} ${n} SfUiProbe__c.Kind__c filter filters or sorts on SfUiProbe__c.Kind__c it cannot read: not measured (requirement: req f)`;
  assert.deepEqual(r.out.slice(1, 5), [off('Get_Filter'), off('Get_Sort'), `FAIL f ${FA} Get_Both SfUiProbe__c.Kind__c cannot read SfUiProbe__c.Kind__c; the flow ends with an error (measured) [predicted] (requirement: req f)`, off('Set_By_Kind')], r.out.join('\n'));
  assert.match(r.out[5], new RegExp(`^NEEDS BROWSER f ${FA} screens`), r.out.join('\n'));
  // Control: a persona that reads Kind__c gets the data pass line.
  assert.equal((await gofa(faProject(t, fa('f'), FA_FLOW({ body })))).out[1], FA_DATA);
});

test('flowAccess data: each finding on one element has its own line name, so its own result id', { timeout: 30_000 }, async (t) => {
  const body = '<recordLookups><name>Get_Two</name><object>SfUiProbe__c</object><queriedFields>Kind__c</queriedFields><queriedFields>Count__c</queriedFields></recordLookups>'
    + '<recordUpdates><name>Set_Kind</name><filters><field>Kind__c</field></filters><inputAssignments><field>Kind__c</field></inputAssignments><object>SfUiProbe__c</object></recordUpdates>';
  const set = FA_SET({ kind: false, count: false }).replace('<field>SfUiProbe__c.Count__c</field><readable>true</readable>', '<field>SfUiProbe__c.Count__c</field><readable>false</readable>');
  const r = await gofa(faProject(t, fa('f'), FA_FLOW({ body }), set));
  const names = r.out.slice(1, 5).map((l) => l.match(/^(?:FAIL|NEEDS BROWSER) f (\S+ \S+(?: SfUiProbe__c\.\w+)?(?: filter)?) /)?.[1]);
  assert.deepEqual(names, [`${FA} Get_Two SfUiProbe__c.Kind__c`, `${FA} Get_Two SfUiProbe__c.Count__c`, `${FA} Set_Kind SfUiProbe__c.Kind__c`, `${FA} Set_Kind SfUiProbe__c.Kind__c filter`], r.out.join('\n'));
  // The store-all hand-off and the element's error line differ: a filter field in neither the org nor the branch throws.
  const all = '<recordLookups><name>Get_All</name><filters><field>Gone__c</field></filters><object>SfUiProbe__c</object><storeOutputAutomatically>true</storeOutputAutomatically></recordLookups>';
  const both = (await gofa(faProject(t, fa('f'), FA_FLOW({ body: all })))).out.filter((l) => / Get_All /.test(l)).map((l) => l.match(/^(?:NEEDS BROWSER|ERROR) f (\S+ Get_All(?: all fields)?) /)?.[1]);
  assert.deepEqual(both, [`${FA} Get_All all fields`, `${FA} Get_All`], both.join('\n'));
  // An element named as a check-level line takes " element": a run line and a cannot-edit line on run never share an id.
  // One named data keeps its name: the data PASS line prints only when no element gives a line.
  for (const [el, own] of [['run', 'run element'], ['screens', 'screens element'], ['data', 'data']]) {
    const r2 = await gofa(faProject(t, fa('f'), FA_FLOW({ body: FA_UPD.replace('Set_Count', el) }), FA_SET({ edit: false })));
    const ids = r2.out.filter((l) => / f /.test(l)).map((l) => l.match(/^(?:PASS|FAIL|NEEDS BROWSER|ERROR) f (\S+ \S+(?: element)?)[ (]/)?.[1]);
    assert.ok(ids.includes(`${FA} ${own}`), `${el}: ${r2.out.join('\n')}`);
    assert.equal(new Set(ids).size, ids.length, `${el}: ${ids.join(', ')}`);
  }
});

test('flowAccess data: a flow with no data element says it read no grant, not that every grant is held', { timeout: 30_000 }, async (t) => {
  const r = await gofa(faProject(t, fa('f'), FA_FLOW({ body: '<screens><name>Only_Screen</name></screens>' })));
  assert.equal(r.out[1], `PASS f ${FA} data (no Get, Create, Update or Delete element, so no object or field grant was read; subflows and actions are not read) [predicted]`, r.out.join('\n'));
  // Control: a flow with granted data elements keeps the every-grant line.
  assert.equal((await gofa(faProject(t, fa('f')))).out[1], FA_DATA);
});

test('flowAccess data: an object in neither the org nor the branch is an ERROR that names it', { timeout: 30_000 }, async (t) => {
  const body = '<recordLookups><name>Get_Typo</name><object>SfUiProbo__c</object><queriedFields>Id</queriedFields></recordLookups>';
  const r = await gofa(faProject(t, fa('f'), FA_FLOW({ body })), faOrg({ describe404: true, objectRows: false }));
  assert.equal(r.out[1], `ERROR f ${FA} Get_Typo no object SfUiProbo__c in the org or on the branch (requirement: req f)`, r.out.join('\n'));
});

test('flowAccess: a branch set\'s flowAccesses row with enabled false does not enable the flow', { timeout: 30_000 }, async (t) => {
  const off = FA_SET().replace('<enabled>true</enabled><flow>', '<enabled>false</enabled><flow>');
  const r = await gofa(faProject(t, fa('f'), FA_FLOW(), off));
  assert.match(r.out[0], new RegExp(`^FAIL f ${FA} run .* cannot run ${FA}; `), r.out.join('\n'));
});

test('flowAccess data: a field the org lacks and no branch set holds a row for is an ERROR, not a fail', { timeout: 30_000 }, async (t) => {
  const body = '<recordLookups><name>Get_New</name><object>SfUiProbe__c</object><queriedFields>New__c</queriedFields></recordLookups>';
  const p = faProject(t, fa('f'), FA_FLOW({ body }));
  put(p, 'objects/SfUiProbe__c/fields/New__c.field-meta.xml', '<CustomField><fullName>New__c</fullName><type>Text</type></CustomField>');
  const r = await gofa(p);
  assert.equal(r.out[1], `ERROR f ${FA} Get_New read access to SfUiProbe__c.New__c is not checkable: the org lacks the field and no permission set on the branch holds a row for it (requirement: req f)`, r.out.join('\n'));
});

test('flowAccess data: a Get that stores its output automatically and lists its fields reads those fields, with no hand-off', { timeout: 30_000 }, async (t) => {
  const body = '<recordLookups><name>Get_Kind</name><object>SfUiProbe__c</object><queriedFields>Kind__c</queriedFields><storeOutputAutomatically>true</storeOutputAutomatically></recordLookups>';
  const r = await gofa(faProject(t, fa('f'), FA_FLOW({ body })));
  assert.equal(r.out[1], FA_DATA, r.out.join('\n'));
});

test('flowAccess data: each object keeps its own permission-row memo', { timeout: 30_000 }, async (t) => {
  // The org grants nothing; SfUiProbe__c has permission rows, Task none, so only Task has no answer.
  const o = faOrg({ grantedBy: ['0PSnamed'] });
  const call = o.api.call;
  o.api.call = async (x, q) => (/FROM ObjectPermissions WHERE SobjectType = 'Task' LIMIT 1/.test(decodeURIComponent(q)) ? { records: [] } : call(x, q));
  const body = '<recordLookups><name>Get_Probe</name><object>SfUiProbe__c</object></recordLookups><recordLookups><name>Get_Task</name><object>Task</object></recordLookups>';
  const r = await gofa(faProject(t, fa('f'), FA_FLOW({ body }), null), o);
  assert.deepEqual(r.out.slice(1, 3), [`FAIL f ${FA} Get_Probe cannot read SfUiProbe__c; the flow ends with an error (Help: flow_distribute_context) [predicted] (requirement: req f)`,
    `ERROR f ${FA} Get_Task no permission set in the org holds a row for Task, so permission rows do not decide its access: no answer (requirement: req f)`], r.out.join('\n'));
});

test('flowAccess data: an object\'s describe is read once per run, and a failed one is asked again by the next check', { timeout: 30_000 }, async (t) => {
  const o = faOrg();
  const call = o.api.call;
  let fail = 1, reads = 0;
  o.api.call = async (x, p, opts) => { if (p.startsWith('/sobjects/SfUiProbe__c/describe') && (reads += 1) && fail-- > 0) throw new Error('describe down'); return call(x, p, opts); };
  const p = project(t, [fa('a'), fa('b'), fa('c')]);
  put(p, `flows/${FA}.flow-meta.xml`, FA_FLOW());
  put(p, 'permissionsets/SfUi_Probe.permissionset-meta.xml', FA_SET());
  const r = await gofa(p, o);
  assert.ok(r.out.some((l) => l.startsWith(`ERROR a ${FA} Get_Kind describe down`)), r.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith(`PASS b ${FA} data`)) && r.out.some((l) => l.startsWith(`PASS c ${FA} data`)), r.out.join('\n'));
  assert.equal(reads, 2, 'the failed read, then one read for b and c');
});

test('a flowAccess check whose flow file, or a field file one element reads, resolves into the bench key at read time is refused, not an ERROR line', { timeout: 30_000 }, async (t) => {
  const key = benchKey(t);
  const p = faProject(t, fa('f'));
  put(p, 'objects/SfUiProbe__c/fields/Kind__c.field-meta.xml', '<CustomField><fullName>Kind__c</fullName></CustomField>');
  assert.equal((await gofa(p)).code, 0, 'control: the check runs with no link into the key');
  // The field file is read only inside the element's catch.
  const field = path.join(p.dir, D, 'objects/SfUiProbe__c/fields/Kind__c.field-meta.xml');
  intoKey(key, field);
  refused(await gofa(p), field);
  const q = faProject(t, fa('f'));
  const flow = path.join(q.dir, D, `flows/${FA}.flow-meta.xml`);
  intoKey(key, flow);
  refused(await gofa(q), flow);
});

test('flowAccess: no branch flow file, or a flow that is not a screen flow, is an ERROR', { timeout: 30_000 }, async (t) => {
  const none = await gofa(faProject(t, fa('f'), null));
  assert.equal(none.out[0], `ERROR f ${FA} flowAccess reads the flow from the branch: no flows/${FA}.flow-meta.xml (requirement: req f)`, none.out.join('\n'));
  const auto = await gofa(faProject(t, fa('f'), FA_FLOW({ type: 'AutoLaunchedFlow' })));
  assert.equal(auto.out[0], `ERROR f ${FA} ${FA} is not a screen flow (processType AutoLaunchedFlow) (requirement: req f)`, auto.out.join('\n'));
});

// Each kind and the exact title of the test that pins its tag, in this file or verify-flow.test.js.
// A new RUNNERS kind fails here until its tag is tested and listed.
const TAG_TESTED = {
  record: 'a validate report maps each method: pass, fail with its message, and a method in neither is ERROR',
  apex: 'record and apex checks share one class and one validate, and each apex case maps back with its own verdict',
  flow: 'with --since a changed flow selects the checks covering it, goes in the payload, and its cases run as apex in one validate',
  pageRequired: 'pageRequired takes the layout from the branch first, the org otherwise, and says which',
  classAccess: 'evidence: a grants permission or classAccess answer is verified from the org and predicted when a branch file took part',
  componentVisible: 'evidence: an ERROR or a NEEDS BROWSER line carries no tag; a componentVisible answer is predicted and names its evaluator match',
  grants: 'evidence: a grants permission or classAccess answer is verified from the org and predicted when a branch file took part',
  recordAccess: 'recordAccess reads the one matched record for the persona\'s user: pass, fail, and an ERROR for 0 or 2 records or no user, no org',
  flowAccess: 'flowAccess: the org\'s SetupEntityAccess decides a restricted flow for a set with no branch file, verified',
};
test('evidence: every RUNNERS kind has a test that pins its tag', () => {
  assert.deepEqual(Object.keys(verify.RUNNERS).sort(), Object.keys(TAG_TESTED).sort());
  const src = ['verify.test.js', 'verify-flow.test.js'].map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8')).join('\n');
  for (const [kind, title] of Object.entries(TAG_TESTED)) assert.ok(src.includes(`test('${title.replace(/'/g, "\\'")}',`), `${kind}: no test titled ${title}`);
});

test('evidence: a classAccess org yes beside a branch set that does not grant is verified', { timeout: 30_000 }, async (t) => {
  const c = project(t, [klass('c')]);
  put(c, 'permissionsets/SfUi_Probe.permissionset-meta.xml', '<PermissionSet><label>x</label></PermissionSet>');
  assert.match((await goc(c, org({ apexClass: CLS, grantedBy: ['0PSprofile'] }))).out[0], /^PASS c SfUiProbeController \(org; .*\) \[verified\]$/);
});

// ---- a namespaced project: the org's REST API knows a custom object only as pk__<name>, so a bare name is resolved ----
// A bare name 404s on describe, 400s in SOQL, has no record types; found false hides the prefixed one too; seen logs paths.
const pkOrg = (o, found = true) => {
  const call = o.api.call;
  o.seen = [];
  o.api.call = async (s, p) => {
    o.seen.push(decodeURIComponent(p));
    if (/FROM RecordType WHERE SobjectType = '(?!pk__)\w+__c'/.test(decodeURIComponent(p))) return { records: [] };
    // A bare custom field in the WHERE of a prefixed object is INVALID_FIELD (measured on PD-2208).
    if (/(^|[\s(])(?!pk__)[A-Za-z]\w*__c =/.test(decodeURIComponent(p).match(/ FROM pk__\w+ WHERE (.*)/)?.[1] ?? '')) throw Object.assign(new Error('INVALID_FIELD'), { evidence: { status: 400 } });
    const name = p.match(/^\/sobjects\/(\w+)\/describe/)?.[1] ?? decodeURIComponent(p).match(/ FROM (\w+__c) /)?.[1];
    if (name && (!found || !name.startsWith('pk__'))) throw Object.assign(new Error(`${name} answered INVALID_TYPE`), { evidence: { status: p.startsWith('/sobjects/') ? 404 : 400 } });
    return call(s, name ? p.replace(`FROM%20${name}`, `FROM%20${name.slice(4)}`) : p);
  };
  return o;
};
const pkProject = (p) => { inNamespace(p, 'pk'); return p; };

test('namespaced project: recordAccess queries the prefixed object and match fields a bare name resolves to', { timeout: 30_000 }, async (t) => {
  const o = pkOrg(org({ access: [URA(true)], objectName: 'pk__SfUiPrivate__c', describe: [{ name: 'Name' }, { name: 'pk__Shared__c' }] }));
  const r = await gora(pkProject(project(t, [ra('ra', { read: true })])), o);
  assert.match(r.out[0], /^PASS ra SfUiPrivate__c a0T000000000000 /, r.out.join('\n'));
  assert.ok(o.seen.some((q) => q.includes("SELECT Id FROM pk__SfUiPrivate__c WHERE Name = 'Shared' AND pk__Shared__c = true")), o.seen.join('\n'));
});

test('namespaced project: pageRequired finds the prefixed object instead of "check the name"', { timeout: 30_000 }, async (t) => {
  const r = await go(pkProject(pageProject(t)), pkOrg(org({ md: ORG_MD('Required'), objectName: 'pk__SfUiTyped__c' })));
  assert.match(r.out[0], /^PASS size Size__c \(layout SF UI Typed Layout from org: Required/, r.out.join('\n'));
});

test('namespaced project: the page a persona gets is read with the prefixed object\'s record types', { timeout: 30_000 }, async (t) => {
  const flexi = { flexiPageRegions: [{ itemInstances: [{ fieldInstance: { fieldItem: 'Record.Size__c', fieldInstanceProperties: [{ name: 'uiBehavior', value: 'required' }] } }] }] };
  const p = pkProject(project(t, [{ ...page('dyn', ['flexipages/SfUi_Dyn_Typed']), flexiPage: 'SfUi_Dyn_Typed', app: 'SfUi_App', recordType: 'Beta_Type' }]));
  // The pageCheck describe is routed too; personaPage's own describe is what this test reads.
  const o = pkOrg(org({ flexi, typed: true, objectName: 'pk__SfUiTyped__c' }));
  o.beta = false;
  const r = await go(p, o);
  assert.match(r.out[0], /^PASS dyn Size__c \(page SfUi_Dyn_Typed from org/, r.out.join('\n'));
  assert.ok(o.seen.some((q) => q.includes("FROM RecordType WHERE SobjectType = 'pk__SfUiTyped__c'")), o.seen.join('\n'));
});

test('namespaced project: flowAccess data reads the prefixed object\'s describe', { timeout: 30_000 }, async (t) => {
  const r = await gofa(pkProject(faProject(t, fa('f'))), pkOrg(faOrg({ objectName: 'pk__SfUiProbe__c' })));
  assert.equal(r.out[1], FA_DATA, r.out.join('\n'));
});

test('namespaced project: a name neither form finds keeps today\'s answer, after asking both', { timeout: 30_000 }, async (t) => {
  // sf_preflight's object read describes the object as every kind does.
  const read = async (object, namespace) => {
    const o = pkOrg(org(), false);
    const [r] = await verify.userObjectRead([grants('o0', { read: true }, { object })], { s: { production: false }, api: o.api, proj: { root: process.cwd(), dirs: [], namespace }, self: '005U' });
    return [r, o.seen.filter((q) => q.startsWith('/sobjects/'))];
  };
  const [r, seen] = await read('SfUiProbe__c', 'pk');
  assert.deepEqual([r.status, r.error], ['error', 'no object SfUiProbe__c in the org']);
  assert.deepEqual(seen, ['/sobjects/SfUiProbe__c/describe', '/sobjects/pk__SfUiProbe__c/describe']);
  // Only a bare custom name in a namespaced project is tried again.
  assert.deepEqual((await read('SfUiProbe__c', null))[1], ['/sobjects/SfUiProbe__c/describe'], 'no namespace');
  assert.deepEqual((await read('pk__SfUiProbe__c', 'pk'))[1], ['/sobjects/pk__SfUiProbe__c/describe'], 'a prefixed name');
  const page = await go(pkProject(pageProject(t)), pkOrg(org({ md: ORG_MD('Required') }), false));
  assert.match(page.out[0], /^ERROR size Size__c no object SfUiTyped__c: check the name/, page.out.join('\n'));
});

// Another package's ns__Shared__c is not the match's Shared__c: only the project's own prefix resolves a bare name.
test('recordAccess: a bare match field resolves only to the project namespace, never another package\'s field', { timeout: 30_000 }, async (t) => {
  const plain = org({ access: [URA(true)], objectName: 'SfUiPrivate__c', describe: [{ name: 'Name' }, { name: 'otherpkg__Shared__c' }] });
  await gora(project(t, [ra('ra', { read: true })]), plain);
  assert.ok(plain.asked.some((q) => q.includes("FROM SfUiPrivate__c WHERE Name = 'Shared' AND Shared__c = true")), plain.asked.join('\n'));
  const both = pkOrg(org({ access: [URA(true)], objectName: 'pk__SfUiPrivate__c', describe: [{ name: 'Name' }, { name: 'otherpkg__Shared__c' }, { name: 'pk__Shared__c' }] }));
  await gora(pkProject(project(t, [ra('ra', { read: true })])), both);
  assert.ok(both.seen.some((q) => q.includes("FROM pk__SfUiPrivate__c WHERE Name = 'Shared' AND pk__Shared__c = true")), both.seen.join('\n'));
  // No namespace adds no candidate: a package whose prefix is the text "null" is another package too.
  const odd = org({ access: [URA(true)], objectName: 'SfUiPrivate__c', describe: [{ name: 'Name' }, { name: 'null__Shared__c' }] });
  await gora(project(t, [ra('ra', { read: true })]), odd);
  assert.ok(odd.asked.some((q) => q.includes("WHERE Name = 'Shared' AND Shared__c = true")), odd.asked.join('\n'));
});

// The missing hidden arm is known once the page's rules are: no permission or access read is spent on it.
test('componentVisible: a ruled target with no hidden case is an ERROR before any access read', { timeout: 30_000 }, async (t) => {
  const p = project(t, [gateCheck('d', { cases: [{ name: 'any', record: { Level__c: 'Low' }, expect: { visible: true } }] })]);
  put(p, 'flexipages/SfUi_Gate_Record_Page.flexipage-meta.xml', GATE);
  const o = org({ grantedBy: [] });
  const r = await gov(p, o);
  assert.match(r.out[0], /^ERROR d d Delete on force:highlightsPanel has a visibility rule/, r.out.join('\n'));
  assert.ok(!o.asked.some((q) => /FROM (ObjectPermissions|FieldPermissions|CustomPermission)/.test(q)), o.asked.join('\n'));
});

// Checks as sf_verify_checks sends the ones written in a call: parsed, with their project.
const inline = async (t, checks, o, more = {}) => {
  const out = [];
  const code = await verify.main({ org: 'x', checks, project: project(t, []).dir }, { log: (l) => out.push(l), warn: (l) => out.push(l), connect: async () => ({ production: false, orgApiVersion: '68.0' }), api: o.api, sf: async () => assert.fail('no sf'), ...more });
  return { code, out };
};

test('checks written in a call need covers only with since or items, or where the run reads it', { timeout: 30_000 }, async (t) => {
  const answers = () => org({ access: [URA(true)], users: [['005A', ['SfUi_Probe']]] });
  const noTime = (r) => [r.code, r.out.filter((l) => !l.startsWith('time: '))];
  const one = (covers) => ra('r', { read: true }, { covers });
  const good = noTime(await inline(t, [one([SHARE])], answers()));
  assert.equal(good[0], 0, good[1].join('\n'));
  for (const covers of [undefined, [], ['objects/SfUiPrivate__c/fields/X__c'], 'x']) assert.deepEqual(noTime(await inline(t, [one(covers)], answers())), good, `the same lines with covers ${JSON.stringify(covers)}`);
  // Every kind whose run does not read covers passes the shape check without it; the three that read it do not.
  const flow = { id: 'f', kind: 'flow', flow: 'F_Auto', persona: one().persona, cases: [{ name: 'a', expect: { returns: { x: 1 } } }, { name: 'b', expect: { returns: { x: 2 } } }] };
  const free = [one(), grants('g', { read: true }), page('p'), vis('v'), klass('k'), flow, { ...flow, id: 'fa', kind: 'flowAccess', cases: undefined, expect: { run: true } }];
  const reads = [rec('a', []), apex('b'), klass('c', { class: undefined })];
  const problems = async (checks, more) => (await inline(t, checks.map((c) => ({ ...c, covers: undefined })), answers(), { connect: async () => ({ production: true }), ...more })).out.join('\n');
  assert.match(await problems(free), /^x is a production org/, 'past the shape check');
  assert.equal((await problems([...free, ...reads])).split('\nusage')[0], ['a', 'b', 'c'].map((id) => `BAD_CHECK ${id}: no covers`).join('\n'));
  const empty = await inline(t, reads.map((c) => ({ ...c, covers: [] })), answers());
  assert.equal(empty.out.join('\n').split('\nusage')[0], ['a', 'b', 'c'].map((id) => `BAD_CHECK ${id}: no covers`).join('\n'), 'an empty list too');
  // A flow kind that gives covers names its own flow there; another flow's key is a slip, not a detail to drop.
  const other = await inline(t, free.slice(-2).map((c) => ({ ...c, covers: ['flows/F_Other'] })), answers());
  assert.equal(other.out.join('\n').split('\nusage')[0], ['f', 'fa'].map((id) => `BAD_CHECK ${id}: covers must include flows/F_Auto`).join('\n'));
  // With since or items, a check with no covers would leave its change UNCOVERED, so it is asked for.
  const { dir } = project(t, []);
  for (const map of [{ since: 'main' }, { items: [SHARE] }]) {
    const out = [];
    assert.equal(await verify.main({ org: 'x', checks: [one()], project: dir, ...map }, { log: (l) => out.push(l), warn: (l) => out.push(l), connect: async () => assert.fail('no connect'), api: answers().api }), 2);
    assert.match(out.join('\n'), /^BAD_CHECK r: no covers/, JSON.stringify(map));
  }
  // A check file is for every change, so it always needs covers.
  assert.match((await gora(project(t, [one([])]), answers())).out.join('\n'), /^BAD_CHECK r: no covers/);
});
