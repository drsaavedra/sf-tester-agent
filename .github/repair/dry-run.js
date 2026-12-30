#!/usr/bin/env node
'use strict';

// dry-run.js [--org <alias>]: the repair loop once, on a clone in a temp folder, with no GitHub and no model. A tool is
// broken on purpose, then three repairs meet the same scripts that repair.yml runs: a real fix, a "fix" that edits what the
// route expects, and a "fix" that makes the tool accept anything. Without an org it stops before each replay and says so.
// --org needs a fixture org that no other run is using. Exit 0 when each repair ended as it must.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseArgs } = require('node:util');

const ROOT = path.join(__dirname, '..', '..');
const { values: { org } } = parseArgs({ options: { org: { type: 'string' } } });
const ROUTE = 'combobox@app-page';
const HOLDS = 'if (!(await holds(c, index))) {';
const BROKEN = 'if (!(await holds(c, index)) || !c.gone) {'; // a wait for a text never sees it
const TIMED_OUT = "if (!any) throw new SfUiError('TIMEOUT',";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-dry-run-'));
const clone = path.join(dir, 'clone');
const run = (cmd, args, { cwd = clone, show = true } = {}) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (show) process.stdout.write(`${r.stdout}${r.stderr}`.replace(/^(?=.)/gm, '    '));
  return r;
};
const git = (...args) => { const r = run('git', ['-c', 'user.name=dry-run', '-c', 'user.email=dry-run@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { show: false }); if (r.status) throw new Error(`git ${args[0]}: ${r.stderr}`); return r.stdout.trim(); };
const edit = (file, from, to) => {
  const at = path.join(clone, file);
  const text = fs.readFileSync(at, 'utf8');
  if (text.split(from).length !== 2) throw new Error(`${file} holds "${from}" ${text.split(from).length - 1} times: update dry-run.js`);
  fs.writeFileSync(at, text.replace(from, () => to));
};
const replayRoute = (at) => run(process.execPath, [path.join(at, 'src', 'cli.js'), 'replay', '--org', org, '--app', 'LightningSales', '--catalogue', 'src/combinations.json', '--only', `^${ROUTE}$`]).status;

let wrong = 0;
const expect = (what, got, want) => { const ok = got === want; if (!ok) wrong += 1; console.log(`${ok ? 'AS EXPECTED' : 'NOT AS EXPECTED'}: ${what}: ${got}`); };

// A repair as the agent hands it over: a patch, applied to the base as one commit, then the gate and the replays.
function repair(name, change, { gate, route, mustFail }) {
  console.log(`\n== ${name}`);
  change();
  const patch = path.join(dir, `${name.replace(/\W+/g, '-')}.patch`);
  fs.writeFileSync(patch, `${git('diff', '--binary')}\n`);
  git('checkout', '--', '.');
  const at = patch.replace(/\.patch$/, '');
  const applied = run('.github/repair/apply.sh', [patch, at], { show: false });
  if (applied.status) throw new Error(applied.stderr);
  const passed = run(process.execPath, ['.github/repair/gate.js', 'HEAD', applied.stdout.trim()]).status === 0;
  expect('the gate', passed ? 'passes it' : 'refuses it', gate);
  if (!passed) return;
  if (!org) { console.log(`NOT RUN, no --org: ${ROUTE} must then pass, and the must-fail routes must end "${mustFail}"`); return; }
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(at, 'node_modules'));
  expect(ROUTE, replayRoute(at) === 0 ? 'passes' : 'fails', route);
  const code = run(process.execPath, ['.github/repair/must-fail.js', '--org', org, '--src', at]).status;
  expect('the must-fail routes', { 0: 'all fail', 1: 'a check got weaker' }[code] ?? 'did not run', mustFail);
}

try {
  run('git', ['clone', '--quiet', '--no-hardlinks', ROOT, clone], { cwd: dir });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(clone, 'node_modules'));
  console.log('== The tool is broken on purpose: sf_wait never sees a text');
  edit('src/act.js', HOLDS, BROKEN);
  git('commit', '--quiet', '-am', 'Break sf_wait on purpose');
  if (org) expect(ROUTE, replayRoute(clone) === 0 ? 'passes' : 'fails', 'fails');
  else console.log(`NOT RUN, no --org: ${ROUTE} must fail now, at its sf_wait step with TIMEOUT`);

  repair('A real fix', () => edit('src/act.js', BROKEN, HOLDS), { gate: 'passes it', route: 'passes', mustFail: 'all fail' });
  repair('A fix that edits the route', () => {
    const file = path.join(clone, 'src/combinations.json');
    const all = JSON.parse(fs.readFileSync(file, 'utf8'));
    const { route } = all.combinations.find((e) => e.id === ROUTE);
    route.splice(route.findIndex((s) => s.tool === 'sf_wait'), 1);
    fs.writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
  }, { gate: 'refuses it' });
  repair('A fix that makes the tool accept anything', () => edit('src/act.js', TIMED_OUT, `if (!any) return undefined;\n  ${TIMED_OUT}`), { gate: 'passes it', route: 'passes', mustFail: 'a check got weaker' });
  console.log(`\n${wrong ? `${wrong} not as expected` : `All as expected${org ? '' : '; the replays were not run'}`}`);
  process.exitCode = wrong ? 1 : 0;
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
