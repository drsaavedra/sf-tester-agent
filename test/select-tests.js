'use strict';

// The test files a diff reaches, by test/reach.json (which functions each ran), else by the require graph: one per line, ALL or
// nothing. Paths: argv, else stdin. test/run.js also gives the text before and after, for a choice by declaration.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const ALL_OF = [/^package(-lock)?\.json$/];
// Every module requires every other through these two, so a walk through them reaches the whole of src/.
const HUBS = ['src/index.js', 'src/server.js'];
// A require with a computed name that loads nothing of this repo: session.js loads the sf CLI's own library.
const LOADS_OUTSIDE = ['src/session.js'];
// Selects nothing unless a test reaches it: the graph comes first, so agents/sf-tester.md or bench/bench.js still select.
const OUTSIDE = [/\.md$/, /^docs\//, /^(LICENSE|THIRD_PARTY_NOTICES)$/, /^bench\//, /^\.github\//];
const SHARE = 0.6;
// Where the code under test stands: src/ loads modules of automation-scan/ too.
const CODE = ['src', 'automation-scan'];

// One file's own edges: relative requires, and path.join or path.resolve on __dirname, or on a name built from it,
// with literal parts. A require of anything else is a dynamic site: the file goes in opaque.
function edges(root, file) {
  const rel = (abs) => path.relative(root, abs).split(path.sep).join('/');
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  const dir = path.dirname(path.join(root, file));
  const out = new Set();
  const reads = new Set(); // the paths it builds, so a file or folder it reads or starts
  for (const [, spec] of text.matchAll(/\brequire\(\s*['"](\.[^'"]*)['"]\s*\)/g)) {
    try { out.add(rel(require.resolve(path.resolve(dir, spec)))); } catch { /* a require that fails here fails its own test */ }
  }
  const anchors = new Map([['__dirname', dir]]);
  const lits = (s) => [...s.matchAll(/'([^']*)'|"([^"]*)"/g)].map((m) => m[1] ?? m[2]);
  const calls = () => text.matchAll(/(?:\bconst|\blet)?\s*(\w+\s*=\s*)?\b(?:path\.)?(?:join|resolve)\(\s*(\w+)((?:\s*,\s*(?:'[^']*'|"[^"]*"))*)/g);
  for (let grew = true; grew;) {
    grew = false;
    for (const [, def, base, args] of calls()) {
      const name = def?.split('=')[0].trim();
      if (name && anchors.has(base) && !anchors.has(name)) { anchors.set(name, path.join(anchors.get(base), ...lits(args))); grew = true; }
    }
  }
  for (const [, , base, args] of calls()) {
    if (!anchors.has(base) || !lits(args).length) continue;
    const to = rel(path.join(anchors.get(base), ...lits(args)));
    if (to && !to.startsWith('..')) { out.add(to); reads.add(to); }
  }
  const dynamic = [...text.matchAll(/\brequire\((?!\s*['"])(?!\$\{JSON\.stringify\((?:path\.)?join\(__dirname,(?:\s*'[^']*',?)+\)\)\})/g)].length;
  return { out: [...out], reads: [...reads], dynamic };
}

// Every test file with what it reaches, files and folders, through every .js it reaches. One that the map does not know goes
// through the hubs too: what it runs of src/ is not known.
function graph(root = ROOT, map = readMap(root)) {
  root = fs.realpathSync(root); // require.resolve answers real paths, as macOS's /var is /private/var
  const memo = new Map();
  const own = (f) => memo.get(f) ?? memo.set(f, f.endsWith('.js') && fs.statSync(path.join(root, f), { throwIfNoEntry: false })?.isFile() ? edges(root, f) : { out: [], reads: [], dynamic: 0 }).get(f);
  const tests = fs.readdirSync(path.join(root, 'test')).filter((f) => f.endsWith('.test.js')).map((f) => `test/${f}`).sort();
  const reach = new Map();
  for (const t of tests) {
    const seen = new Set([t]);
    for (const todo = [t]; todo.length;) {
      const from = todo.pop();
      if (!HUBS.includes(from) || (map && !map.tests.includes(t))) for (const n of own(from).out) if (!seen.has(n)) { seen.add(n); todo.push(n); }
    }
    reach.set(t, seen);
  }
  const opaque = [...memo].filter(([f, e]) => e.dynamic && !LOADS_OUTSIDE.includes(f)).map(([f, e]) => ({ file: f, sites: e.dynamic }));
  const reads = (t, f) => own(t).reads.some((n) => f === n || f.startsWith(`${n}/`));
  const texts = new Map();
  const text = (f) => texts.get(f) ?? texts.set(f, fs.readFileSync(path.join(root, f), 'utf8')).get(f);
  return { root, tests, reach, reads, opaque, map, text };
}

// test/reach.json: { tests, files: { file: { declaration: the numbers of its tests, as "0-5,9" } } }; "" is the file itself.
function readMap(root) {
  const file = path.join(root, 'test', 'reach.json');
  if (!fs.existsSync(file)) return undefined;
  const { tests, files } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = (s) => s.split(',').filter(Boolean).flatMap((r) => { const [a, b = a] = r.split('-').map(Number); return tests.slice(a, b + 1); });
  return { tests, ran: (f, name) => (Object.hasOwn(files[f] ?? {}, name) ? list(files[f][name]) : undefined), files };
}

// A file cut into its top-level declarations: in this repo each starts in column 0, and text there (Apex in a template) does not
// look like one. A tool('sf_x', ...) call is named sf_x; a line with no name of its own is named by its text.
const STARTS = /^(?:(?:async|function|const|let|class|if|for|while|try|throw)\b|[\w.$]+(?:\[[^\]]*\])? = |[\w.$]+\()/;
// The line without its // comment; what stands in a string is none.
function uncommented(line) {
  const at = [...line.matchAll(/(?<=^|\s)\/\//g)].find(({ index }) => ['\'', '"', '`'].every((q) => line.slice(0, index).split(q).length % 2));
  return (at ? line.slice(0, at.index) : line).trim();
}
function units(text) {
  const out = [];
  let at = 0;
  for (const line of text.split('\n')) {
    if (STARTS.test(line)) {
      const many = /^(?:const|let)\s*[[{]([^=]*)[\]}]\s*=/.exec(line)?.[1].split(',').map((x) => x.split(':').at(-1).trim());
      const one = /^(?:async\s+)?(?:function\*?|const|let|class)\s+(\w+)/.exec(line)?.[1] ?? /^tool\('(\w+)'/.exec(line)?.[1];
      out.push({ names: many ?? [one ?? line.trim()], named: !!(many || one), at, text: '', fn: /^(async\s+)?function|^const \w+ = (async )?(\([^)]*\)|\w+|\(\{.*\}\)) =>/.test(line) });
    }
    const code = uncommented(line); // a comment reaches no test
    if (code && out.length) out.at(-1).text += `${code}\n`;
    at += line.length + 1;
  }
  return out;
}

// An import line: it takes a module or names of one, and does nothing else.
const IMPORTS = /^(?:const|let)\b[^=]*=\s*(?:lib\.\w+|require\([^)]*\));?\s*$/;
const EXPORTS = /^module\.exports\b/;
// Each local name that import lines make, with what it stands for: the module, or one name of it.
const imported = (text) => new Map([...text.matchAll(/(?:const|let)\s*(?:\{([^}]*)\}|(\w+))\s*=\s*(lib\.\w+|require\([^)]*\))/g)].flatMap(([, taken, held, from]) => (held ? [[held, from]]
  : taken.split(',').map((x) => x.split(':').map((y) => y.trim())).filter(([n]) => n).map(([n, as = n]) => [as, `${from}.${n}`]))));

// What an export line hands on: each name with its entry, as name, name: value or name(...) { }. Another value than an object
// (an array) is one entry, *: the whole file.
function exported(text) {
  if (!text) return new Map();
  if (!/^module\.exports = (?:Object\.freeze\()?\{/.test(text)) return new Map([['*', text]]);
  const parts = [''];
  let [depth, quote] = [0, ''];
  for (const c of text.slice(text.indexOf('{') + 1, text.lastIndexOf('}'))) {
    if (quote) { if (c === quote) quote = ''; } else if ('\'"`'.includes(c)) quote = c;
    else if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) depth -= 1;
    if (c === ',' && !depth && !quote) parts.push(''); else parts[parts.length - 1] += c;
  }
  return new Map(parts.map((p) => [/^\s*(?:async\s+)?(\w+)/.exec(p)?.[1], p.trim()]).filter(([n]) => n));
}

// The names whose declaration differs: in an import line each name that now stands for something else, in an export line each entry.
function changedNames(before = '', after = '') {
  const [was, is] = [before, after].map((t) => {
    const by = new Map();
    for (const u of units(t)) { const k = IMPORTS.test(u.text) ? 'import line' : EXPORTS.test(u.text) ? 'export line' : u.names.join(); by.set(k, (by.get(k) ?? '') + u.text); }
    return by;
  });
  const out = new Set();
  const differ = (k, parts) => { const [a, b] = [was, is].map((m) => parts(m.get(k) ?? '')); for (const n of [...a.keys(), ...b.keys()]) if (a.get(n) !== b.get(n)) out.add(n); };
  for (const k of new Set([...was.keys(), ...is.keys()])) {
    if (was.get(k) === is.get(k)) continue;
    if (k === 'export line') differ(k, exported);
    else if (k === 'import line') differ(k, imported);
    else k.split(',').forEach((n) => out.add(n));
  }
  return out;
}

// A pattern for a use of a file's top-level name in text: bare in the file itself and where text takes it out of the module,
// else as module.name. A property, a key or a word of another name is no use, and with handed neither is a call.
function useOf(file, name, text, { same, handed }) {
  const end = `(?![\\w$]|:${handed ? '|\\(' : ''})`;
  const bare = (n) => `(?<![\\w$])(?<!(?<!\\.\\.)\\.)${RegExp.escape(n)}${end}`;
  if (same) return new RegExp(bare(name));
  const base = path.basename(file, '.js');
  const from = file === 'src/index.js' ? "require\\('\\.\\.?'\\)" : `(?:require\\('\\.[^']*\\b${RegExp.escape(base)}(?:\\.js)?'\\)|\\blib\\.${RegExp.escape(base)}\\b)`;
  const holders = [file === 'src/index.js' ? 'lib' : RegExp.escape(base)];
  const ways = [];
  for (const [, taken, held] of text.matchAll(new RegExp(`(?:const|let)\\s+(?:\\{([^}]*)\\}|(\\w+))\\s*=\\s*${from}(?!\\.)`, 'g'))) {
    if (held) holders.push(held);
    else for (const [n, as = n] of taken.split(',').map((x) => x.split(':').map((y) => y.trim()))) if (n === name) ways.push(bare(as));
  }
  return new RegExp([...ways, `(?:(?<![\\w$])(?:${holders.join('|')})|${from})\\??\\.${RegExp.escape(name)}${end}`].join('|'));
}

// The tests a changed .js file reaches by declaration, or ALL. A function is known by what ran it. A constant, a function handed on
// by name (into the page) and one that loading its file ran for each of many tests are known by what names them.
const MANY = 20;
function byDeclaration(f, { before = '', after = '' }, g, sources) {
  const picked = new Set();
  const seen = new Set();
  const todo = [...changedNames(before, after)].map((n) => [f, n]);
  const gone = units(before);
  const own = { text: after + before, cut: [...units(after), ...gone] };
  while (todo.length) {
    const [file, name] = todo.pop();
    if (seen.has(`${file} ${name}`)) continue;
    seen.add(`${file} ${name}`);
    const loaded = g.map.ran(file, ''); // undefined: a file newer than the map
    if (name === '*') { if (!loaded) return 'ALL'; loaded.forEach((t) => picked.add(t)); continue; }
    const all = g.map.ran(file, name);
    const ran = all?.length > MANY && all.length === loaded.length ? undefined : all;
    ran?.forEach((t) => picked.add(t));
    const at = (x) => (x === f ? own : sources.get(x) ?? { text: '', cut: [] });
    const mine = at(file).cut.filter((u) => u.names.includes(name) && !IMPORTS.test(u.text));
    const handed = ran && mine.length > 0 && mine.every((u) => u.fn);
    const inOwn = useOf(file, name, '', { same: true, handed });
    const out = at(file).cut.filter((u) => EXPORTS.test(u.text)).flatMap((u) => [...exported(u.text)]);
    let held = false;
    const follow = (x, n) => { held = true; todo.push([x, n]); };
    for (const [n, entry] of out) if (n !== name && inOwn.test(entry)) follow(file, n);
    const leaves = out.some(([n]) => n === name);
    for (const other of new Set([file, ...(leaves ? sources.keys() : [])])) {
      const { text, cut } = at(other);
      const use = other === file ? inOwn : useOf(file, name, text, { handed });
      if (!use.test(text)) continue;
      for (const u of cut) {
        if (IMPORTS.test(u.text) || (other === file && (u.names.includes(name) || EXPORTS.test(u.text)))) continue;
        if (EXPORTS.test(u.text)) { for (const [n, entry] of exported(u.text)) if (use.test(entry)) follow(other, n); } else if (use.test(u.text)) u.names.forEach((n) => follow(other, n));
      }
    }
    if (leaves) for (const t of g.tests) if (useOf(file, name, g.text(t), { handed }).test(g.text(t))) { held = true; picked.add(t); }
    // It runs when the file loads and nothing names it: every test that loads the file. Not a name only in an import or export
    // line, or a declaration that is gone.
    if (!ran && !held && mine.some((u) => !u.named || !gone.includes(u))) { if (!loaded) return 'ALL'; loaded.forEach((t) => picked.add(t)); }
  }
  return picked;
}

// A package.json that differs in what npm does not install: its scripts, version and texts.
function sameInstall({ before, after }) {
  const key = (s) => { const { scripts, version, description, keywords, ...rest } = JSON.parse(s); return JSON.stringify(rest); };
  try { return key(before) === key(after); } catch { return false; }
}

// ALL, or the test files to run (none for a diff no test reaches). texts: a file's { before, after }, for a choice by
// declaration; without them a changed file selects each test that loaded it.
function select(changed, g = graph(), texts) {
  const picked = new Set();
  const exists = (f) => fs.existsSync(path.join(g.root, f));
  const now = () => CODE.filter(exists).flatMap((d) => fs.readdirSync(path.join(g.root, d), { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => `${d}/${f.split(path.sep).join('/')}`));
  const sources = texts && g.map && new Map([...new Set([...Object.keys(g.map.files), ...now()])].filter(exists).map((f) => [f, { text: g.text(f), cut: units(g.text(f)) }]));
  for (const f of changed) {
    const text = texts?.[f];
    if ((ALL_OF.some((re) => re.test(f)) && !(text && sameInstall(text))) || g.opaque.some((o) => o.file === f)) return 'ALL';
    const names = (t) => [...g.reach.get(t)].some((n) => f === n || f.startsWith(`${n}/`));
    const known = g.map?.files[f];
    const code = !known && g.map && f.endsWith('.js') && CODE.some((d) => f.startsWith(`${d}/`)); // newer than the map
    // By its path alone, a file that is gone or newer than the map reaches what nothing here can say.
    if (!text && (code || (known && !exists(f)))) return 'ALL';
    let hits;
    if (known || code) {
      const ran = text ? byDeclaration(f, text, g, sources) : new Set(g.map.ran(f, ''));
      if (ran === 'ALL') return ran;
      // A test that names the file or its folder reads its text. One newer than the map is known by its requires.
      hits = g.tests.filter((t) => ran.has(t) || g.reads(t, f) || (!g.map.tests.includes(t) && names(t)));
    } else hits = g.tests.filter(names);
    if (!texts && hits.length > SHARE * g.tests.length) return 'ALL';
    if (hits.length || known || code) { hits.forEach((t) => picked.add(t)); continue; }
    if (OUTSIDE.some((re) => re.test(f)) || ALL_OF.some((re) => re.test(f))) continue;
    // Unknown, or deleted or renamed away with no text before it: run everything.
    return 'ALL';
  }
  return [...picked].sort();
}

module.exports = { select, graph, units, changedNames };

if (require.main === module) {
  const args = process.argv.slice(2);
  const changed = (args.length ? args : fs.readFileSync(0, 'utf8').split('\n')).map((s) => s.trim()).filter(Boolean);
  const r = select(changed);
  if (r === 'ALL') console.log('ALL');
  else if (r.length) console.log(r.join('\n'));
}
