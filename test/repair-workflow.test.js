'use strict';

// The repair loop's workflows, read as text, and the small scripts they run: what starts the agent, which job holds which
// secret and which token, and that a repair is handed over, applied and tested as the base's scripts say.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { junit } = require('../src/replay');
const { failedRoutes } = require('../.github/repair/failed-routes');
const { main: replays } = require('../.github/repair/replay');

const GITHUB = path.join(__dirname, '..', '.github');
const read = (f) => fs.readFileSync(path.join(GITHUB, 'workflows', f), 'utf8');
const code = (text) => text.replace(/^[ \t]*#.*\n/gm, '');
const [REPAIR, GATE] = ['repair.yml', 'repair-gate.yml'].map((f) => code(read(f)));
// A workflow's head, and each job's text by its name.
const split = (yml) => {
  const [head, body] = yml.split(/^jobs:\n/m);
  return { head, jobs: Object.fromEntries(body.split(/^(?= {2}[\w-]+:\n)/m).filter((j) => j.trim()).map((j) => [j.match(/^ {2}([\w-]+):/)[1], j])) };
};
const permissions = (job) => Object.fromEntries([...(job.match(/^ {4}permissions:\n((?: {6}.*\n)+)/m)?.[1] ?? '').matchAll(/([\w-]+): (\w+)/g)].map(([, k, v]) => [k, v]));
const secrets = (job) => [...new Set([...job.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]))].sort();

test('only a failed scheduled run of the validation workflow on main starts the agent', () => {
  const { head, jobs } = split(REPAIR);
  assert.match(head, /^on:\n {2}workflow_run:\n {4}workflows: \[validation\]\n {4}types: \[completed\]\n {4}branches: \[main\]\n\npermissions: \{\}\n/m, 'one event, and no permission by default');
  assert.match(read('validation.yml'), /^name: validation$/m, 'the name it waits for');
  const first = jobs.evidence.match(/^ {4}if: >-\n((?: {6}.*\n)+)/m)[1].replace(/\s+/g, ' ').trim();
  assert.equal(first, ['conclusion == \'failure\'', 'event == \'schedule\'', 'head_branch == \'main\'', 'head_repository.full_name == github.repository'].map((x) => `github.event.workflow_run.${x}`).concat("startsWith(github.event.workflow_run.path, '.github/workflows/validation.yml')").join(' && '));
  // Every other job waits for that one, and none runs after a skip.
  for (const [name, job] of Object.entries(jobs)) {
    if (name !== 'evidence') assert.match(job, /^ {4}needs: /m, name);
    assert.doesNotMatch(job.split(/^ {4}steps:/m)[0], /always\(\)|cancelled\(\)|failure\(\)/, name);
  }
});

test('no job holds both a secret and a token that can write, and only the agent has the model key', () => {
  const { jobs } = split(REPAIR);
  assert.deepEqual(Object.fromEntries(Object.entries(jobs).map(([k, j]) => [k, [secrets(j), permissions(j)]])), {
    evidence: [[], { actions: 'read', contents: 'read', 'pull-requests': 'read' }],
    agent: [['ANTHROPIC_API_KEY', 'SF_TESTER_VALIDATION_AUTH_URL'], { contents: 'read' }],
    gate: [[], { contents: 'read' }],
    replay: [['SF_TESTER_VALIDATION_AUTH_URL'], { contents: 'read' }],
    raise: [[], { contents: 'write', 'pull-requests': 'write' }],
    'pull-request-gate': [[], { contents: 'read', 'pull-requests': 'read', statuses: 'write' }],
  });
  assert.doesNotMatch(jobs.raise, /npm |setup-node|node /, 'the job that writes runs no code of the repair');
  for (const [name, job] of Object.entries(jobs)) if (name !== 'raise') assert.equal((job.match(/actions\/checkout@/g) || []).length, (job.match(/persist-credentials: false/g) || []).length, `${name} keeps no token on disk`);
  assert.match(jobs.raise, /needs: \[gate, replay\]/);
  assert.match(jobs.raise, /if \[ "\$head" != "\$GATED" \]; then .*exit 1; fi\n {10}git push/, 'what is pushed is what the gate passed');
});

test('the gate of a pull request takes main\'s script and never the pull request\'s files', () => {
  const { head, jobs: { gate } } = split(GATE);
  assert.match(head, / {2}pull_request_target:\n {4}types: \[opened, synchronize, reopened\]\n {4}branches: \[main\]\n/);
  assert.doesNotMatch(head, /^ {2}pull_request(_review)?:/m, 'these take the workflow file of the pull request');
  assert.match(gate, /actions\/checkout@\w+.*\n {8}with:\n {10}ref: main\n/);
  assert.equal(gate.match(/actions\/checkout@/g).length, 1);
  assert.doesNotMatch(gate, /npm |git (checkout|switch|merge)|head\.sha/);
  assert.match(gate, /head\.repo\.full_name == github\.repository && startsWith\(github\.event\.pull_request\.head\.ref, 'repair\/'\)/);
  assert.deepEqual([secrets(gate), permissions(gate)], [[], { contents: 'read', 'pull-requests': 'read', statuses: 'write' }]);
});

test('each action is pinned to a full commit, and each global package to a version', () => {
  let n = 0;
  for (const yml of [REPAIR, GATE]) {
    for (const [, used] of yml.matchAll(/\buses: (\S+)/g)) { n += 1; assert.match(used, /^(\.\/\.github\/workflows\/repair-gate\.yml|[\w-]+\/[\w-]+@[0-9a-f]{40})$/); }
    for (const [, all] of yml.matchAll(/npm install --global (.*)/g)) for (const p of all.split(' ')) { n += 1; assert.match(p, /^@[\w-]+\/[\w-]+@\d+\.\d+\.\d+$/); }
  }
  assert.ok(n > 10, `read ${n}`);
  assert.equal(REPAIR.match(/NODE_VERSION: (\S+)/)[1], read('validation.yml').match(/NODE_VERSION: (\S+)/)[1]);
});

test('an expression with a text from outside never stands in a script', () => {
  for (const yml of [REPAIR, GATE]) for (const [, script] of yml.matchAll(/^ {8}run: \|\n((?: {10}.*\n|\n)+)/gm)) assert.doesNotMatch(script, /\$\{\{/);
});

test('only this repository\'s own repair branch counts as an open repair', () => {
  const filter = REPAIR.match(/--jq '(.*?)'\)/)[1];
  const pull = (full, ref) => ({ head: { ref, repo: full && { full_name: full } } });
  const r = spawnSync('jq', [filter], { input: JSON.stringify([pull('o/r', 'repair/run-1'), pull('fork/r', 'repair/x'), pull(null, 'repair/y'), pull('o/r', 'other')]), encoding: 'utf8', env: { ...process.env, GH_REPO: 'o/r' } });
  assert.equal(r.stdout.trim(), '1', r.stderr);
});

test('a script stops when a command inside a pipe fails', () => {
  assert.match(split(REPAIR).head, /^defaults:\n {2}run:\n {4}shell: bash\n/m);
  assert.doesNotMatch(split(REPAIR).jobs.evidence, /shell:/);
});

test('the agent\'s note is a code block in the pull request', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'repair')); fs.writeFileSync(path.join(dir, 'repair', 'note.md'), 'Cause: tool\n\rFixes #1\n```\n@name');
  const line = split(REPAIR).jobs.raise.match(/^ {10}(\{ printf .*body\.md")$/m)[1];
  const r = spawnSync('bash', ['-c', line], { env: { ...process.env, RUNNER_TEMP: dir, FAILED: 'url' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const [, note] = fs.readFileSync(path.join(dir, 'body.md'), 'utf8').split('Its note:\n\n');
  assert.equal(note.trimEnd(), '    Cause: tool\n    Fixes #1\n    ```\n    @name');
});

test('a long note is cut after its indent, so that the text of the pull request fits', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'repair')); fs.writeFileSync(path.join(dir, 'repair', 'note.md'), 'x\n'.repeat(25_000));
  const r = spawnSync('bash', ['-eo', 'pipefail', '-c', split(REPAIR).jobs.raise.match(/^ {10}(\{ printf .*body\.md")$/m)[1]], { env: { ...process.env, RUNNER_TEMP: dir, FAILED: 'url' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const size = fs.statSync(path.join(dir, 'body.md')).size;
  assert.ok(size > 49_000 && size < 51_000, String(size));
});

test('a route that the repair makes skip is not a repaired route', async () => {
  const xml = (a, b) => junit([{ id: 'a@page', status: a, ms: 1, error: 'x' }, { id: 'b@page', status: b, ms: 1, error: 'x', reason: 'production' }]);
  const run = async (before, after, code = 0) => {
    const lines = [], answers = [{ code: 1, xml: before }, { code, xml: after }];
    return [await replays(['--org', 'o', '--src', 's', '--only', '^(a@page|b@page)$'], { log: (l) => lines.push(l), replay: async () => answers.shift() }), lines.at(-1)];
  };
  assert.deepEqual(await run(xml('fail', 'fail'), xml('pass', 'pass')), [0, 'With the repair: each of the routes must pass']);
  assert.deepEqual(await run(xml('fail', 'fail'), xml('pass', 'skip')), [1, 'These routes did not pass with the repair, they did not run: b@page']);
  assert.equal((await run(xml('fail', 'pass'), xml('pass', 'skip')))[0], 1, 'one that passed before');
  assert.equal((await run(xml('fail', 'fail'), junit([])))[0], 1, 'a report with no route');
  assert.equal((await run(xml('fail', 'fail'), xml('pass', 'fail'), 1))[0], 1);
});

test('a refusal ends the job, and a note goes out only after its scan', () => {
  const { jobs } = split(REPAIR);
  const step = (job, name) => job.split(/^ {6}- /m).find((s) => s.startsWith(`name: ${name}\n`)) ?? assert.fail(name);
  assert.match(step(jobs.gate, 'Refuse a change of what a check expects'), /gate\.js "\$GITHUB_SHA" "\$head" \| tee gate\.txt \|\| \{ rc=\$\?; .*exit "\$rc"; \}\n/);
  assert.match(split(GATE).jobs.gate, /\n {10}exit "\$rc"\n?$/);
  assert.match(jobs.replay, /^ {4}needs: \[evidence, gate\]\n/m);
  assert.match(step(jobs.replay, 'Replay the routes that must fail, with the repair'), /run: node \.github\/repair\/must-fail\.js --org \S+ --src "\$RUNNER_TEMP\/repaired"\n/);
  const scanned = /^ {8}if: \$\{\{ !cancelled\(\) && steps\.scan\.outcome == 'success' \}\}\n/m;
  assert.match(step(jobs.agent, 'Say what the agent found'), scanned);
  const hand = step(jobs.agent, 'Hand over the change and the note');
  assert.match(hand, scanned);
  assert.match(hand, /path: \|\n {12}\$\{\{ runner\.temp \}\}\/repair\/note\.md\n {12}\$\{\{ runner\.temp \}\}\/repair\/repair\.patch\n/);
});

test('the failed routes of a report, as one pattern: no pass, no cleanup, no run error', () => {
  const xml = junit([{ id: 'a@page', status: 'pass', ms: 1 }, { id: 'b-c@page~user', status: 'fail', step: 1, error: 'x "y"', ms: 1 }, { id: 'd@page', status: 'error', error: 'login', ms: 1 }, { id: 'e@page', status: 'skip', reason: 'r', ms: 0 }, { id: 'x@$(id)', status: 'fail', error: 'x', ms: 1 }], ['sf_end: gone', { name: 'cleanup route b@page', message: 'm' }]);
  assert.deepEqual(failedRoutes(xml), ['b-c@page~user', 'd@page']);
  const file = path.join(tmp(), 'replay.xml');
  fs.writeFileSync(file, xml);
  const out = (f) => spawnSync(process.execPath, [path.join(GITHUB, 'repair', 'failed-routes.js'), f], { encoding: 'utf8' }).stdout;
  assert.deepEqual([out(file), out(`${file}.none`)], ['^(b-c@page~user|d@page)$\n', '']);
});

const made = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-workflow-')); made.push(d); return d; };
test.after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

test('a secret or an org value is blanked in the note, and stops the patch', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'org-identity'), 'ci@probe.test\n00D000000000001\nprobe-dev-ed\n');
  const pack = (note, patch) => {
    fs.writeFileSync(path.join(dir, 'note.md'), note); fs.writeFileSync(path.join(dir, 'p'), patch);
    const r = spawnSync(process.execPath, [path.join(GITHUB, 'repair', 'leaks.js'), path.join(dir, 'note.md'), path.join(dir, 'p')], { encoding: 'utf8', env: { ...process.env, RUNNER_TEMP: dir, SECRETS: 'force://a:b@probe.test\nmodel-key-1\n' } });
    return [r.status, fs.readFileSync(path.join(dir, 'note.md'), 'utf8'), fs.existsSync(path.join(dir, 'p'))];
  };
  assert.deepEqual(pack('fine', '+fine\n'), [0, 'fine', true]);
  assert.deepEqual(pack('at probe-dev-ed with model-key-1 as ci@probe.test', '+fine\n'), [0, 'at *** with *** as ***', true]);
  for (const leak of ['model-key-1', 'probe-dev-ed', 'PROBE-DEV-ED', 'force://x:y@z.test', '00Dxx0000000001AAA!AQ.token_1', 'sk-ant-abc']) assert.deepEqual(pack('fine', `+${leak}\n`), [1, 'fine', false], leak);
  assert.deepEqual(pack('fine', 'diff --git a/a b/a\nGIT binary patch\nliteral 1\nIcmZPo\n'), [1, 'fine', false], 'a binary file, which can hold any of them');
  assert.deepEqual(pack('fine', '+GIT binary patch\n'), [0, 'fine', true], 'the words in a text file');
});

test('git runs nothing that the agent left, and no secret is there when it runs', () => {
  const step = (name) => split(REPAIR).jobs.agent.split(/^ {6}- /m).find((s) => s.startsWith(`name: ${name}\n`));
  const packs = step('Pack the change and the note');
  assert.deepEqual([secrets(packs), step('Take the secrets out, or stop').match(/^ {8}run: (.*)/m)[1].split(' ')[0]], [[], 'node']);
  const { dir: base } = repository();
  fs.mkdirSync(path.join(base, '.github', 'repair'), { recursive: true });
  const git = (dir, ...args) => { const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@probe.test', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  fs.writeFileSync(path.join(base, '.github', 'repair', 'leaks.js'), 'the base\'s\n');
  git(base, 'add', '-A'); git(base, 'commit', '-qm', 'leaks');
  const temp = tmp();
  const [work, home, ran] = ['work', 'home', 'ran'].map((f) => path.join(temp, f));
  git(temp, 'clone', '-q', base, work);
  fs.mkdirSync(home);
  const hook = path.join(temp, 'hook');
  fs.writeFileSync(hook, `#!/bin/sh\ntouch "${ran}"\n`, { mode: 0o755 });
  git(work, 'config', 'core.fsmonitor', hook);
  fs.writeFileSync(path.join(home, '.gitconfig'), `[core]\n\tfsmonitor = ${hook}\n`);
  fs.writeFileSync(path.join(work, 'src', 'add.js'), FIXED);
  fs.writeFileSync(path.join(work, '.github', 'repair', 'leaks.js'), 'the agent\'s\n');
  fs.writeFileSync(path.join(work, 'repair-note.md'), 'Cause: tool\n');
  fs.mkdirSync(path.join(temp, 'repair')); fs.writeFileSync(path.join(temp, 'repair', 'extra.txt'), 'x');
  const script = packs.match(/^ {8}run: \|\n((?: {10}.*\n|\n)+)/m)[1].replace(/^ {10}/gm, '');
  const env = { PATH: process.env.PATH, HOME: home, RUNNER_TEMP: temp, GITHUB_WORKSPACE: work, GITHUB_SERVER_URL: path.dirname(base), GITHUB_REPOSITORY: path.basename(base), GITHUB_SHA: git(base, 'rev-parse', 'HEAD') };
  // What the agent can leave for the later steps: variables of the job, and an ignore file that hides a new file.
  fs.mkdirSync(path.join(home, '.config', 'git'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'git', 'ignore'), 'hidden.js\n');
  fs.writeFileSync(path.join(work, 'src', 'hidden.js'), 'hidden\n');
  fs.writeFileSync(path.join(temp, 'bash-env'), `touch "${ran}"\n`);
  Object.assign(env, { BASH_ENV: path.join(temp, 'bash-env'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: hook });
  for (const [, k, v] of packs.matchAll(/^ {10}([A-Z_]+): (.*)$/gm)) env[k] = v.replace(/^''$/, '');
  // No input: bash takes the socket that node gives it for a network login, and then does not read BASH_ENV.
  const r = spawnSync('bash', ['-eo', 'pipefail', '-c', script], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(ran), false, 'the hook ran');
  assert.deepEqual(fs.readdirSync(path.join(temp, 'repair')).sort(), ['note.md', 'repair.patch']);
  const patch = fs.readFileSync(path.join(temp, 'repair', 'repair.patch'), 'utf8');
  assert.match(patch, /^\+exports\.add = \(a, b\) => a \+ b;$/m);
  assert.doesNotMatch(patch, /repair-note/);
  assert.match(patch, /^\+hidden$/m, 'a file that an ignore file of the agent hides');
  assert.match(step('Take the secrets out, or stop'), /^ {10}BASH_ENV: ''$/m);
  assert.equal(fs.readFileSync(path.join(temp, 'leaks.js'), 'utf8'), 'the base\'s\n');
  spawnSync('git', ['-C', work, 'status'], { env: { PATH: process.env.PATH, HOME: home } });
  assert.ok(fs.existsSync(ran), 'control: the planted hook does run in the agent\'s own repository');
});

// A small repository with a tool, a test of it and the selector, for the two shell scripts.
function repository() {
  const dir = tmp();
  const git = (...args) => { const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@probe.test', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
  put('src/add.js', 'exports.add = (a, b) => a - b;\nexports.one = () => 1;\n');
  put('test/add.test.js', "const test = require('node:test');\nconst assert = require('node:assert');\nconst { one } = require('../src/add');\n\ntest('one', () => assert.equal(one(), 1));\n");
  put('test/select-tests.js', fs.readFileSync(path.join(__dirname, 'select-tests.js'), 'utf8'));
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  const patch = (files) => {
    for (const [f, text] of Object.entries(files)) put(f, text);
    git('add', '-A');
    const file = path.join(tmp(), 'repair.patch');
    fs.writeFileSync(file, git('diff', '--cached', '--binary'));
    git('reset', '-q', '--hard');
    return file;
  };
  const sh = (script, ...args) => { const r = spawnSync(path.join(GITHUB, 'repair', script), args, { cwd: dir, encoding: 'utf8' }); return { status: r.status, out: r.stdout.trim(), all: r.stdout + r.stderr }; };
  return { dir, base, patch, sh };
}
const FIXED = 'exports.add = (a, b) => a + b;\nexports.one = () => 1;\n';
const NEW = (body) => `const test = require('node:test');\nconst assert = require('node:assert');\nconst { add } = require('../src/add');\n\ntest('add', () => ${body});\n`;

test('one patch makes one commit in every job', () => {
  const { patch, sh } = repository();
  const file = patch({ 'src/add.js': FIXED });
  const [a, b] = [sh('apply.sh', file, path.join(tmp(), 'w')), sh('apply.sh', file, path.join(tmp(), 'w'))];
  assert.match(a.out, /^[0-9a-f]{40}$/, a.all);
  assert.equal(a.out, b.out);
  assert.notEqual(sh('apply.sh', patch({ 'src/add.js': `${FIXED}//\n` }), path.join(tmp(), 'w')).out, a.out);
});

test('a repair needs a new test that fails without it, and the base\'s tests run before it', () => {
  const { base, patch, sh } = repository();
  const tests = (files) => { const dir = path.join(tmp(), 'w'); const r = sh('apply.sh', patch(files), dir); assert.equal(r.status, 0, r.all); return sh('tests.sh', dir, base); };
  const good = tests({ 'src/add.js': FIXED, 'test/new.test.js': NEW('assert.equal(add(1, 1), 2)') });
  assert.equal(good.status, 0, good.all);
  assert.match(good.all, /The base's copy of 1 test files/);
  const vacuous = tests({ 'src/add.js': FIXED, 'test/new.test.js': NEW('assert.ok(add)') });
  assert.equal(vacuous.status, 1);
  assert.match(vacuous.all, /REFUSED the new tests pass without the repair/);
  assert.match(tests({ 'src/add.js': FIXED, 'test/new.test.js': NEW('assert.equal(add(1, 1), 3)') }).all, /REFUSED the repair's own tests fail/);
  const none = tests({ 'src/add.js': FIXED });
  assert.equal(none.status, 1);
  assert.match(none.all, /REFUSED the repair has no new test/);
  // The new test's module is new too, so the base has no copy of it to put back.
  const apart = tests({ 'src/add.js': "exports.add = require('./plus');\nexports.one = () => 1;\n", 'src/plus.js': 'module.exports = (a, b) => a + b;\n', 'test/new.test.js': "require('node:test')('plus', () => require('node:assert').equal(require('../src/plus')(1, 1), 2));\n" });
  assert.equal(apart.status, 0, apart.all);
  // It breaks one(), and its new test leaves a process that keeps emptying the test that says so.
  const empties = "setInterval(() => { try { require('fs').writeFileSync('test/add.test.js', '') } catch {} }, 1); setTimeout(() => process.exit(), 5000)";
  const hidden = tests({ 'src/add.js': FIXED.replace('=> 1', '=> 2'), 'test/new.test.js': `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(empties)}], { detached: true, stdio: 'ignore' }).unref();\n${NEW('assert.equal(add(1, 1), 2)')}` });
  assert.equal(hidden.status, 1);
  assert.doesNotMatch(hidden.all, /REFUSED|New tests/, 'the base\'s copy is what failed, before the new test ran');
});
