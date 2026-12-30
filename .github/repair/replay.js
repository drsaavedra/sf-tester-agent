#!/usr/bin/env node
'use strict';

// replay.js --org <alias> --src <dir> --only <pattern>: the routes that failed, first with this sf-tester, where one must
// still fail, then with the repaired one in dir, where each must pass. Exit 0 the repair fixes them, 1 it does not or
// nothing shows it, 2 a replay did not run.
//
// Only the server, which holds the tools, comes from dir. The code here picks the routes, reads each answer and writes the
// report. The server still answers for itself, so this catches a mistaken fix and not hostile code.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const cli = require('../../src/cli');
const { server } = require('../../src/replay');
const { routes, failedRoutes } = require('./failed-routes');

const ROOT = path.join(__dirname, '..', '..');

// One replay with the server of src: the exit code, and its JUnit report when it wrote one.
async function run({ org, src, catalogue = path.join(ROOT, 'src', 'combinations.json'), only }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-replay-'));
  const report = path.join(dir, 'replay.xml');
  const tools = await server(process.env, path.join(path.resolve(src), 'src', 'server.js'));
  try {
    const code = await cli.main(['replay', '--org', org, '--app', 'LightningSales', '--catalogue', catalogue, '--junit', report, ...(only ? ['--only', only] : [])], { tools });
    return { code, xml: fs.existsSync(report) ? fs.readFileSync(report, 'utf8') : '' };
  } finally {
    await tools.close().catch(() => {}); // the replay has closed it, unless it never started
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main(argv, { log = console.log, replay = run } = {}) {
  const { org, src, only } = parseArgs({ args: argv, options: { org: { type: 'string' }, src: { type: 'string' }, only: { type: 'string' } } }).values;
  if (!org || !src || !only) { log('usage: replay.js --org <alias> --src <dir> --only <pattern>'); return 2; }
  log('Without the repair: one of the routes must still fail');
  const before = await replay({ org, src: ROOT, only });
  if (before.code === 0) {
    const note = 'The failed routes pass now without the repair, so nothing shows that the repair fixes them. No pull request was opened.';
    log(note);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${note}\n`);
    return 1;
  }
  if (!failedRoutes(before.xml).length) { log('The replay without the repair did not run'); return 2; }
  log('With the repair: each of the routes must pass');
  const after = await replay({ org, src, only });
  if (after.code !== 0) return after.code;
  // A skipped route does not fail the replay, but it shows nothing: a repair can be what makes it skip.
  const passed = new Set(routes(after.xml).filter((r) => !r.failed && !r.skipped).map((r) => r.id));
  const left = routes(before.xml).map((r) => r.id).filter((id) => !passed.has(id));
  if (left.length) log(`These routes did not pass with the repair, they did not run: ${left.join(', ')}`);
  return left.length ? 1 : 0;
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); return 2; }).then((code) => process.stdout.write('', () => process.exit(code)));

module.exports = { run, main };
