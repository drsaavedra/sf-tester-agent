'use strict';

// The CI login hides the org: .github/login-org.sh runs here with a fake sf, and the report scrub as validation.yml has it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const GITHUB = path.join(__dirname, '..', '.github');
const workflow = (f) => fs.readFileSync(path.join(GITHUB, 'workflows', f), 'utf8');
const ORG = { username: 'ci@probe.test', orgId: '00D000000000001AAA', instanceUrl: 'https://probe-dev-ed.develop.my.salesforce.com' };
const IDENTITY = ['ci@probe.test', '00D000000000001', 'probe-dev-ed'];

function login(t, { reply, exit = 0, url = 'force://SECRET' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'login-org-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, 'reply'), reply);
  fs.writeFileSync(path.join(dir, 'sf'), `#!/bin/sh\ncat > /dev/null\ncase "$*" in *--json*) cat '${dir}/reply';; *) echo "authorized ${ORG.username}";; esac\nexit ${exit}\n`, { mode: 0o755 });
  const r = spawnSync(path.join(GITHUB, 'login-org.sh'), ['ci'], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, AUTH_URL: url, RUNNER_TEMP: dir } });
  const lines = r.stdout.split('\n').filter(Boolean);
  return { dir, status: r.status, masks: lines.filter((l) => l.startsWith('::add-mask::')).map((l) => l.slice(12)), shown: [...lines.filter((l) => !l.startsWith('::add-mask::')), r.stderr].join('\n') };
}

test('a login masks the username, the org Id and the My Domain name, and prints nothing else', (t) => {
  const r = login(t, { reply: JSON.stringify({ result: ORG }) });
  assert.deepEqual([r.status, r.masks, r.shown], [0, IDENTITY, '']);
});

test('a login that fails, or whose result lacks a value to mask, fails the step', (t) => {
  const bad = login(t, { reply: '{"message":"Bad auth url"}', exit: 1 });
  assert.deepEqual([bad.status, bad.masks, bad.shown], [1, [], 'Bad auth url\n']);
  const replies = ['', '{"result":{}}', ...['username', 'orgId', 'instanceUrl'].flatMap((k) => [undefined, ''].map((v) => JSON.stringify({ result: { ...ORG, [k]: v } })))];
  for (const reply of replies) {
    const r = login(t, { reply });
    assert.notEqual(r.status, 0, reply);
    assert.deepEqual(r.masks, [], reply);
    for (const v of IDENTITY) assert.ok(!r.shown.includes(v), reply);
  }
  assert.equal(login(t, { reply: JSON.stringify({ result: ORG }), url: '' }).status, 1, 'no secret');
});

test('both workflows log in through the script, and the validation report is scrubbed before its upload', (t) => {
  for (const f of ['validation.yml', 'release-preview.yml']) {
    assert.match(workflow(f), /run: \.github\/login-org\.sh \S+\n/, f);
    assert.doesNotMatch(workflow(f), /sf org login/, f);
  }
  const [, scrub, after] = /replay report\n {8}if: always\(\)\n {8}run: \|\n((?: {10}.*\n)+)([\s\S]*)/.exec(workflow('validation.yml'));
  assert.match(after, /path: replay\.xml/, 'the upload comes after');
  const { dir } = login(t, { reply: JSON.stringify({ result: ORG }) });
  const run = () => spawnSync('bash', ['-e', '-c', scrub], { cwd: dir, env: { ...process.env, RUNNER_TEMP: dir } }).status;
  assert.equal(run(), 0, 'no report, as when the login failed');
  const xml = path.join(dir, 'replay.xml');
  fs.writeFileSync(xml, `<failure message="${ORG.username} at https://probe-dev-ed.develop.lightning.force.com/?oid=${ORG.orgId} step 2"/>`);
  assert.equal(run(), 0);
  assert.equal(fs.readFileSync(xml, 'utf8'), '<failure message="*** at https://***.develop.lightning.force.com/?oid=***AAA step 2"/>');
});
