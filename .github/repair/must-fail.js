#!/usr/bin/env node
'use strict';

// must-fail.js --org <alias> [--src <dir>]: replays must-fail.json, whose routes are false on the fixture org, with the
// sf-tester in dir (default: this one), and fails when one passes or fails another way. --report <xml> judges a kept report.
// Exit 0 each failed as it must, 1 a check got weaker, 2 a route did not run.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { unxml } = require('../../src/xml');

const CATALOGUE = path.join(__dirname, 'must-fail.json');

// What a replay's JUnit report says of one route: how each try failed, or that it passed or did not run.
function outcome(xml, id) {
  const found = [...xml.matchAll(/<testcase [^>]*? name="([^"]*)"[^>]*>(.*?)<\/testcase>/gs)].find((m) => unxml(m[1]) === id);
  if (!found) return { ran: false, said: 'it is not in the report' };
  const body = found[2];
  const other = body.match(/<(?:error|skipped) message="([^"]*)"/);
  if (other) return { ran: false, said: unxml(other[1]) };
  const first = body.match(/<failure message="([^"]*)"/);
  if (!first) return { ran: true, tries: [], said: 'it passed' };
  const again = unxml(body.match(/<system-out>(.*?)<\/system-out>/s)?.[1] ?? '').match(/^red on rerun too: (.*)$/m)?.[1];
  const texts = [unxml(first[1]), again].filter(Boolean);
  // "step 2 sf_wait: TIMEOUT: ..."; a failure with no step (a login, a refused record) never reached the check.
  const tries = texts.map((t) => t.match(/^step (\d+) (\w+): ([A-Z_]+)\b/)).filter(Boolean).map(([, step, tool, code]) => ({ step: Number(step), tool, code }));
  return { ran: tries.length > 0, tries, said: texts.map((t) => t.split('\n')[0].slice(0, 200)).join(' / then ') };
}

function judge(xml, routes, log = console.log) {
  let weaker = 0;
  let unread = 0;
  for (const { id, fails } of routes) {
    const got = outcome(xml, id);
    const want = `step ${fails.step} ${fails.tool}: ${fails.code}`;
    if (got.ran && got.tries.some((t) => t.step === fails.step && t.tool === fails.tool && t.code === fails.code)) { log(`FAILED AS IT MUST ${id} ${want}`); continue; }
    if (got.ran) weaker += 1; else unread += 1;
    log(`${got.ran ? 'WEAKER' : 'NOT RUN'} ${id}: it must fail with ${want}, but ${got.said}`);
  }
  log(`checked ${routes.length}, failed as they must ${routes.length - weaker - unread}, weaker ${weaker}, not run ${unread}`);
  return weaker ? 1 : unread || !routes.length ? 2 : 0;
}

function main(argv, { log = console.log } = {}) {
  let a;
  try {
    a = parseArgs({ args: argv, options: { org: { type: 'string' }, src: { type: 'string', default: path.join(__dirname, '..', '..') }, report: { type: 'string' } } }).values;
    if (!a.org === !a.report) throw new Error('give --org or --report');
  } catch (e) { log(`${e.message}\nusage: must-fail.js --org <alias> [--src <dir>] | --report <replay.xml>`); return 2; }
  const routes = JSON.parse(fs.readFileSync(CATALOGUE, 'utf8')).combinations;
  if (a.report) return judge(fs.readFileSync(a.report, 'utf8'), routes, log);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'must-fail-'));
  try {
    const report = path.join(dir, 'replay.xml');
    // Its exit is 1 when all is well, as every route fails, so only the report is read.
    spawnSync(process.execPath, [path.join(path.resolve(a.src), 'src', 'cli.js'), 'replay', '--org', a.org, '--app', 'LightningSales', '--catalogue', CATALOGUE, '--junit', report], { stdio: 'inherit' });
    if (!fs.existsSync(report)) { log('The replay wrote no report'); return 2; }
    return judge(fs.readFileSync(report, 'utf8'), routes, log);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { outcome, judge, main };
