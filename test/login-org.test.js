'use strict';

// The CI login hides the org: .github/login-org.sh runs here with a fake sf, and scrub-report.js on a report junit() wrote.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { junit } = require('../src/replay');

const GITHUB = path.join(__dirname, '..', '.github');
const workflow = (f) => fs.readFileSync(path.join(GITHUB, 'workflows', f), 'utf8');
const ORG = { username: 'ci@probe.test', orgId: '00D000000000001AAA', instanceUrl: 'https://probe-dev-ed.develop.my.salesforce.com' };
// A machine with no jq skips; the CI runner has it, and there a missing one is a red.
const skip = !process.env.CI && spawnSync('jq', ['--version']).error ? 'jq is not installed' : false;
const IDENTITY = ['ci@probe.test', '00D000000000001', 'probe-dev-ed'];

function login(t, { reply, exit = 0, url = 'force://id:secret:token@old-host.my.salesforce.com' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'login-org-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, 'reply'), reply);
  fs.writeFileSync(path.join(dir, 'sf'), `#!/bin/sh\ncat > /dev/null\ncase "$*" in *--json*) cat '${dir}/reply';; *) echo "authorized ${ORG.username}";; esac\nexit ${exit}\n`, { mode: 0o755 });
  const r = spawnSync(path.join(GITHUB, 'login-org.sh'), ['ci'], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, AUTH_URL: url, RUNNER_TEMP: dir } });
  const lines = r.stdout.split('\n').filter(Boolean);
  return { dir, status: r.status, masks: lines.filter((l) => l.startsWith('::add-mask::')).map((l) => l.slice(12)), shown: [...lines.filter((l) => !l.startsWith('::add-mask::')), r.stderr].join('\n') };
}

test('a login masks the username, the org Id and the My Domain name, and prints nothing else', { skip }, (t) => {
  const r = login(t, { reply: JSON.stringify({ result: ORG }) });
  assert.deepEqual([r.status, r.masks, r.shown], [0, ['old-host', ...IDENTITY], '']);
});

test('a login that fails, or whose result lacks a value to mask, fails the step', { skip }, (t) => {
  const bad = login(t, { reply: '{"message":"Bad auth url"}', exit: 1 });
  assert.deepEqual([bad.status, bad.masks, bad.shown], [1, ['old-host'], 'Bad auth url\n'], 'the host is masked before the message');
  assert.equal(login(t, { reply: '', exit: 1 }).shown, 'The login failed with no message\n');
  const replies = ['', '{"result":{}}', ...['username', 'orgId', 'instanceUrl'].flatMap((k) => [undefined, ''].map((v) => JSON.stringify({ result: { ...ORG, [k]: v } })))];
  for (const reply of replies) {
    const r = login(t, { reply });
    assert.notEqual(r.status, 0, reply);
    assert.deepEqual(r.masks, ['old-host'], reply);
    for (const v of IDENTITY) assert.ok(!r.shown.includes(v), reply);
  }
  assert.equal(login(t, { reply: JSON.stringify({ result: ORG }), url: '' }).status, 1, 'no secret');
});

test('both workflows log in through the script, and the report is uploaded only after a scrub that worked', () => {
  for (const f of ['validation.yml', 'release-preview.yml']) {
    assert.match(workflow(f), /run: \.github\/login-org\.sh \S+\n/, f);
    assert.doesNotMatch(workflow(f), /sf org login/, f);
  }
  assert.match(workflow('validation.yml'), /id: scrub\n {8}if: always\(\)\n {8}run: node \.github\/scrub-report\.js replay\.xml\n {6}- name: Keep the replay report\n {8}if: \$\{\{ always\(\) && steps\.scrub\.outcome == 'success' \}\}\n/);
});

test('the scrub takes the identity out of a report, escaped or not, and fails when it cannot', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scrub-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const xml = path.join(dir, 'replay.xml');
  const run = () => spawnSync(process.execPath, [path.join(GITHUB, 'scrub-report.js'), xml], { env: { ...process.env, RUNNER_TEMP: dir } }).status;
  assert.equal(run(), 0, 'no report, as when the login failed');
  const user = "o'b|r&n@probe.test";
  const url = `https://probe-dev-ed.develop.lightning.force.com/?oid=${ORG.orgId}`;
  fs.writeFileSync(xml, junit([{ id: 'a@x', status: 'fail', step: 1, ms: 1, error: `${user} at ${url}` }], []));
  assert.notEqual(run(), 0, 'a report with no identity file is not uploaded');
  fs.writeFileSync(path.join(dir, 'org-identity'), '');
  assert.notEqual(run(), 0, 'nor one with an empty file');
  fs.writeFileSync(path.join(dir, 'org-identity'), `${[user, ...IDENTITY.slice(1)].join('\n')}\n`);
  assert.equal(run(), 0);
  const out = fs.readFileSync(xml, 'utf8');
  assert.ok(out.includes('*** at https://***.develop.lightning.force.com/?oid=***AAA'), out);
  for (const v of [...IDENTITY.slice(1), 'probe.test']) assert.ok(!out.includes(v), v);
});
