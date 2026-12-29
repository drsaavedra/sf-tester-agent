'use strict';

// sf_verify_checks: verify's checks with no browser, so a tester checks access before the UI. Only org, the check file, since,
// only and items reach verify: --cascade deploys, and --junit writes a local file.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const verify = require('./verify');
const { SfUiError } = require('./errors');

// It blocks the shared server while it runs, so verify's diffs share one 60 s deadline per run; verify reports a timeout as bad usage.
// ponytail: still synchronous; an async git needs verify to await it.
const gitUntil = (end) => (args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, timeout: Math.max(1, end - Date.now()) });
const VERDICT = { 0: 'green', 1: 'red', 2: 'not run' };
const bad = (why, evidence) => new SfUiError('BAD_ARGS', why, evidence);
// only is check ids, matched whole: a regular expression from the tester could backtrack and stall the shared server.
const idsPattern = (ids) => `^(?:${ids.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`;

// verify's argument rules, which a route's verify step meets before its first step.
// A path is absolute and holds no {{: a route never fills a verify path, so a placeholder there is refused up front.
const real = (p) => typeof p === 'string' && path.isAbsolute(p) && !p.includes('{{');
function check({ checksFile, checks, project, since, items }) {
  if ((checksFile == null) === (checks == null)) throw bad('give checksFile or checks, not both and not neither', { checksFile, checks: checks != null });
  // verify takes the project from the check file, so a project beside one would be a folder nobody reads.
  if (checksFile != null && project != null) throw bad('project goes with checks, not with checksFile', { checksFile, project });
  // The guard judges these paths before the call, and the server's folder is not the agent's.
  if (checksFile != null && !real(checksFile)) throw bad(`checksFile must be an absolute path, not ${checksFile}`, { checksFile });
  // verify reads sfdx-project.json in that folder, so a folder with none is refused here, not as a JSON error there.
  if (checks != null && !(real(project) && fs.existsSync(path.join(project, 'sfdx-project.json')))) throw bad(`checks need project: the absolute path of the folder that holds sfdx-project.json, not ${project}`, { project });
  // verify passes since to git diff, where a leading - is an option (--output writes a file).
  if (since?.startsWith('-')) throw bad(`since must be a git ref, not an option: ${since}`, { since });
  if (items != null && since != null) throw bad('items are what a page map holds, with no since; since takes them from the diff', { since });
}

async function run({ org, checksFile, checks, project, since, only, items }, { signal, rows, main = verify.main } = {}) {
  check({ checksFile, checks, project, since, items });
  const lines = [];
  // The CLI's usage line is no help to a tool caller, and only is the ids it sent, not the pattern made from them.
  const problems = [];
  const pattern = only && idsPattern(only);
  // Inline checks go to verify parsed, with their project, so no file of the tool's is written in the project.
  const given = checks != null ? { checks, project } : { checks: checksFile };
  let passed = 0;
  const exit = await main({ org, ...given, since, only: pattern, ...(items && { items }) }, { log: (l) => lines.push(l), warn: (l) => problems.push(l.replace(`\n${verify.USAGE}`, '').replace(`--only ${pattern}`, () => `only ${JSON.stringify(only)}`)), git: gitUntil(Date.now() + 60_000), signal, counts: (c) => { passed = c.passed; rows?.(c.rows ?? []); } });
  // verify exits 0 with no pass when since touches no covered item, only leaves none, or every case needs the browser:
  // no access was checked, so it is never green.
  const verdict = exit === 0 && !passed ? 'nothing checked' : VERDICT[exit];
  return { verdict, exit, lines, ...(problems.length && { problems }) };
}

module.exports = { run, check };
