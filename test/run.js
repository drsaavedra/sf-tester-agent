#!/usr/bin/env node
'use strict';

// Runs the tests a change reaches, or one test by name, on this machine. npm test runs them all.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { run } = require('node:test');
const { spec } = require('node:test/reporters');
const { select, graph, units } = require('./select-tests');

const ROOT = fs.realpathSync(path.join(__dirname, '..'));
const USAGE = `usage: node test/run.js [--since <git-ref>] [--list]        the test files the diff reaches (since main), and its routes
       node test/run.js --name "<test name>" <test file>    one test; a subtest as its own name or "parent > subtest"
       node test/run.js --record                            every test file, and a new test/reach.json`;
const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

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

// Where a test stands: its own name alone, or under its parent's. A subtest named alone is found in the file's text, and there
// can be more than one, also under a parent whose name the text does not say.
function trailsOf(name, text) {
  const quoted = [`'${name.replace(/'/g, "\\'")}'`, JSON.stringify(name), `\`${name}\``];
  if (!quoted.some((q) => text.includes(q))) return [name.split(' > ')];
  const cut = units(text);
  const nameOf = (u) => /^test\((['"`])((?:(?!\$\{).)*?)(?<!\\)\1/.exec(u.text)?.[2].replace(/\\(['"`])/g, '$1');
  const parents = cut.filter((u) => quoted.some((q) => u.text.includes(`.test(${q}`))).map(nameOf);
  return cut.some((u) => nameOf(u) === name) || !parents.some(Boolean) ? [[name]] : parents.map((p) => p && [p, name]);
}
// Node runs a subtest only when its parent's name matches too.
const patternsFor = (trail) => trail.map((_, i) => new RegExp(`^${trail.slice(0, i + 1).map(RegExp.escape).join(' ')}$`));

async function byName(name, file, { log = console.log, root = ROOT } = {}) {
  const trails = trailsOf(name, fs.readFileSync(path.resolve(root, file), 'utf8'));
  if (trails.length > 1) { log(`NOT RUN: ${trails.length} tests in ${file} have the name "${name}". Give one as ${trails.filter(Boolean).map((t) => `"${t.join(' > ')}"`).join(' or ')}${trails.includes(undefined) ? ', or under the name that the code makes for its parent' : ''}`); return 1; }
  const ran = await runTests([file], { patterns: patternsFor(trails[0]), root });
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

// The files that differ from the merge base with ref, each with its text there and now.
function changedSince(ref) {
  const files = require('../src/verify').changedFiles(ref, ROOT, git);
  const base = git(['merge-base', ref, 'HEAD']).trim();
  const old = new Set(git(['ls-tree', '-r', '-z', '--name-only', base]).split('\0'));
  const texts = Object.fromEntries(files.filter((f) => /\.js$|^package\.json$/.test(f)).map((f) => [f, {
    before: old.has(f) ? git(['show', `${base}:${f}`]) : '',
    after: fs.existsSync(path.join(ROOT, f)) ? fs.readFileSync(path.join(ROOT, f), 'utf8') : '',
  }]));
  return { files, base, texts };
}

// A test file with tests that need an org: it takes skip from the helpers, or reads the variable itself.
const ORG_TEST = /^const \{[^}]*\bskip\b[^}]*\} = require\('\.\/helpers'\)|^const \w+ = process\.env\.SF_TESTER_ORG;/m;
// A test's text that takes the file by its path, a module of src/ out of the barrel, or calls a tool that runs that module.
function named(f, server) {
  const to = path.posix.relative('test', f).replace(/\.js$/, '').replace(/^(?!\.)/, './').replace(/(?<=\.)\/src\/index$|\/index$/, '');
  const m = /^src\/(?!index)(\w[\w-]*)\.js$/.exec(f)?.[1];
  const inside = '(?:[^{}]|\\{[^{}]*\\})*';
  const uses = new RegExp(`\\blib\\.${m}\\b|require\\('\\./${m}'\\)`);
  const tools = m ? server.filter((u) => /^sf_/.test(u.names[0]) && uses.test(u.text)).map((u) => `'${u.names[0]}'`) : [];
  return new RegExp([`require\\('${RegExp.escape(to)}(?:\\.js)?'\\)`, ...(m ? [`\\blib\\.${m}\\b`, `^const \\{${inside}\\b${m}\\b${inside}\\} = (?:lib|require\\('\\.\\.'\\));`] : []), ...tools].join('|'), 'm');
}
async function since(ref, { list, log = console.log }) {
  const { files, base, texts } = changedSince(ref);
  const g = graph();
  const picked = select(files, g, texts);
  const every = g.tests;
  const run = picked === 'ALL' ? every : picked;
  log(`since ${ref} (merge base ${base.slice(0, 7)}), ${files.length} files changed: ${run.length} of ${every.length} test files${picked === 'ALL' ? ', as the change reaches every test' : ''}`);
  run.forEach((f) => log(`  ${f}`));
  // An org test skips while the record is made, so the record cannot say what it runs.
  const js = files.filter((f) => f.endsWith('.js'));
  const uses = js.map((f) => named(f, units(g.text('src/server.js'))));
  const loads = new Set(js.flatMap((f) => g.map?.ran(f, '') ?? (/^(src|automation-scan)\//.test(f) ? g.map?.ran('src/index.js', '') : undefined) ?? []));
  const org = every.filter((t) => !run.includes(t) && ORG_TEST.test(g.text(t)));
  const by = org.filter((t) => uses.some((re) => re.test(g.text(t))));
  const rest = org.filter((t) => !by.includes(t) && loads.has(t)).length;
  if (by.length || rest) log(`not chosen, with tests that need an org, so the record does not know what they run: ${by.length ? `${by.join(' ')}, which use a changed file` : ''}${by.length && rest ? '; ' : ''}${rest ? `${rest} more that only load one` : ''}`);
  const flags = ['--catalogue', 'src/combinations.json', '--since', ref];
  log(`routes, for node src/cli.js replay --org <org> ${flags.join(' ')}:`);
  const plan = spawnSync(process.execPath, ['src/cli.js', 'replay', '--plan', ...flags], { cwd: ROOT, encoding: 'utf8' });
  log(`${plan.stdout}${plan.stderr}`.trim().split('\n').map((l) => `  ${l}`).join('\n'));
  if (plan.status) return 1;
  if (list || !run.length) return 0;
  const ran = await runTests(run);
  return ran.some((t) => !t.ok) ? 1 : 0;
}

// test/reach.json from a run's records: per file, each top-level declaration with the test files that ran it.
function reachOf(tests, records, root = ROOT) {
  const cut = new Map();
  const nameAt = (file, offset) => {
    if (!cut.has(file)) cut.set(file, units(fs.readFileSync(path.join(root, file), 'utf8')));
    return offset === 0 ? '' : cut.get(file).findLast((u) => u.at <= offset)?.names[0] ?? '';
  };
  const files = {};
  records.forEach((ran, i) => {
    for (const [file, offsets] of Object.entries(ran)) {
      if (file.endsWith('.test.js') || !fs.existsSync(path.join(root, file))) continue; // a test selects itself; a copy a test made is gone
      for (const o of [0, ...offsets]) ((files[file] ??= Object.create(null))[nameAt(file, o)] ??= new Set()).add(i);
    }
  });
  const ranges = (set) => [...set].sort((a, b) => a - b).reduce((out, n) => { const r = out.at(-1); if (r && r[1] === n - 1) r[1] = n; else out.push([n, n]); return out; }, []).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join();
  const sorted = (o, f) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, f(o[k])]));
  return { tests, files: sorted(files, (names) => sorted(names, ranges)) };
}

// NODE_OPTIONS with the recorder behind what is set already; quoted, since the path can hold a space.
const preload = (own = process.env.NODE_OPTIONS) => [own, `--require="${path.join(__dirname, 'record-reach.js').replace(/[\\"]/g, '\\$&')}"`].filter(Boolean).join(' ');

const parses = (text) => { try { return !!JSON.parse(text); } catch { return false; } };
async function record({ log = console.log } = {}) {
  const { tests } = graph(ROOT, null);
  // A map that a merge broke would fail the tests that read it, so it is out of the way while they run.
  const file = path.join(__dirname, 'reach.json');
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
  const broken = old !== undefined && !parses(old);
  const options = preload();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tester-reach-'));
  const records = [];
  let failed = 0;
  if (broken) fs.rmSync(file);
  try {
    for (const [i, t] of tests.entries()) {
      const own = path.join(dir, String(i));
      fs.mkdirSync(own);
      Object.assign(process.env, { REACH_DIR: own, REACH_ROOT: ROOT, NODE_OPTIONS: options });
      failed += (await runTests([t])).filter((x) => !x.ok).length;
      const merged = {};
      for (const f of fs.readdirSync(own)) for (const [file, at] of Object.entries(JSON.parse(fs.readFileSync(path.join(own, f), 'utf8')))) merged[file] = [...new Set([...(merged[file] ?? []), ...at])];
      records.push(merged);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    if (broken) fs.writeFileSync(file, old);
  }
  // A failed test stops early, so its map would miss what it did not reach.
  if (failed) { log(`test/reach.json is unchanged: ${failed} tests failed`); return 1; }
  fs.writeFileSync(file, `${JSON.stringify(reachOf(tests, records), null, 1)}\n`);
  log(`test/reach.json: ${tests.length} test files`);
  return 0;
}

async function main(argv) {
  let a;
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { since: { type: 'string' }, list: { type: 'boolean' }, name: { type: 'string' }, record: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
    a = values;
    if (a.help) { console.log(USAGE); return 0; }
    if (a.name !== undefined ? positionals.length !== 1 || !a.name || a.since || a.list || a.record : positionals.length) throw new Error(a.name !== undefined ? '--name takes one test name and one test file' : `unexpected ${positionals.join(' ')}`);
    if (a.record && (a.since || a.list)) throw new Error('--record runs every test file, so it takes no other flag');
    if (a.name !== undefined && !fs.existsSync(path.resolve(ROOT, positionals[0]))) throw new Error(`no test file ${positionals[0]}`);
    a.file = positionals[0];
  } catch (e) { console.error(`${e.message}\n${USAGE}`); return 2; }
  if (a.name !== undefined) return byName(a.name, a.file);
  if (a.record) return record();
  return since(a.since ?? 'main', { list: a.list });
}

module.exports = { patternsFor, preload, reachOf };

if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.stderr ? String(e.stderr).trim() : e); process.exitCode = 2; });
