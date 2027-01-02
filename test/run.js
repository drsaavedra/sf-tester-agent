#!/usr/bin/env node
'use strict';

// Runs one test by name, and fails when no test of that name ran. npm test runs them all.
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { run } = require('node:test');
const { spec } = require('node:test/reporters');

const ROOT = fs.realpathSync(path.join(__dirname, '..'));
const USAGE = `usage: node test/run.js --name "<test name>" <test file>    one test; a subtest as its own name or "parent > subtest"`;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Runs the files one at a time, as npm test does, and never with Node's force exit, which drops tests. Resolves to each test that ran: { name, nesting, file, ok, skip }.
function runTests(files, { patterns, root = ROOT } = {}) {
  return new Promise((resolve, reject) => {
    const ran = [];
    const stream = run({ files: files.map((f) => path.resolve(root, f)), cwd: root, concurrency: 1, ...(patterns && { testNamePatterns: patterns }) });
    for (const [event, ok] of [['test:pass', true], ['test:fail', false]]) {
      // A file is reported as a test of its own path when none of its tests ran, or when it broke.
      stream.on(event, (d) => ran.push({ name: d.name, nesting: d.nesting, file: d.file, ok, skip: d.skip, whole: path.resolve(root, d.name) === d.file }));
    }
    stream.on('error', reject);
    stream.on('end', () => resolve(ran));
    stream.compose(spec).pipe(process.stdout, { end: false });
  });
}

// The name patterns that reach a test: Node runs a subtest only when its parent's name matches too. A subtest named
// alone is found in the file's text.
function patternsFor(name, text) {
  const quoted = [`'${name.replace(/'/g, "\\'")}'`, JSON.stringify(name), `\`${name}\``];
  const trail = quoted.some((q) => text.includes(q)) ? [name] : name.split(' > ');
  if (trail.length === 1) {
    const parent = text.split(/^(?=\S)/m).find((u) => u.startsWith('test(') && quoted.some((q) => u.includes(`.test(${q}`)));
    const own = parent && /^test\((['"`])(.*?)(?<!\\)\1/.exec(parent)?.[2].replace(/\\(['"`])/g, '$1');
    if (own) trail.unshift(own);
  }
  return trail.map((_, i) => new RegExp(`^${trail.slice(0, i + 1).map(esc).join(' ')}$`));
}

async function byName(name, file, { log = console.log, root = ROOT } = {}) {
  const ran = await runTests([file], { patterns: patternsFor(name, fs.readFileSync(path.resolve(root, file), 'utf8')), root });
  if (ran.some((t) => t.whole && !t.ok)) { log(`NOT RUN: ${file} broke outside its tests, as it says above`); return 1; }
  const mine = ran.filter((t) => [name, name.split(' > ').at(-1)].includes(t.name));
  const did = mine.filter((t) => t.skip === undefined || t.skip === false);
  if (!did.length) {
    log(mine.length ? `NOT RUN: "${name}" was skipped${typeof mine[0].skip === 'string' ? `: ${mine[0].skip}` : ''}`
      : `NOT RUN: no test named "${name}" in ${file}. Give the whole name, and a subtest whose name is made in code as "parent > subtest"`);
    return 1;
  }
  const failed = did.some((t) => !t.ok);
  // Node runs each subtest of a parent it runs, so another one's failure is named and is not this test's.
  const others = failed ? [] : ran.filter((t) => !t.ok && !t.whole).map((t) => `"${t.name}"`);
  log(`ran "${name}" ${did.length === 1 ? 'once' : `${did.length} times`}: ${failed ? 'failed' : 'passed'}${others.length ? `. Beside it failed: ${others.join(', ')}` : ''}`);
  return failed ? 1 : 0;
}

async function main(argv) {
  let a;
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { name: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
    a = values;
    if (a.help) { console.log(USAGE); return 0; }
    if (positionals.length !== 1 || !a.name) throw new Error('--name takes one test name and one test file');
    if (!fs.existsSync(path.resolve(ROOT, positionals[0]))) throw new Error(`no test file ${positionals[0]}`);
    a.file = positionals[0];
  } catch (e) { console.error(`${e.message}\n${USAGE}`); return 2; }
  return byName(a.name, a.file);
}

module.exports = { patternsFor };

if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.stderr ? String(e.stderr).trim() : e); process.exitCode = 2; });
