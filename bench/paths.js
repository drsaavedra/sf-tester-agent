'use strict';

// Where the bench keeps its files: bench.js writes them; agents/guard.js keeps testers out of them with inKey.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_ROOT = path.join(os.homedir(), '.sf-tester', 'bench');
const benchRoot = () => process.env.SF_TESTER_BENCH || DEFAULT_ROOT;
const beside = (suffix) => path.join(path.dirname(benchRoot()), `${path.basename(benchRoot())}-${suffix}`);

// The real path in its case on disk (macOS folders ignore case), of the nearest existing parent for a file not there.
const real = (p) => {
  let head = p, tail = '';
  while (!fs.existsSync(head)) { if (path.dirname(head) === head) return p; tail = path.join(path.basename(head), tail); head = path.dirname(head); }
  return path.join(fs.realpathSync.native(head), tail);
};
// Whether p is dir or inside it. The guard and bench.js both judge real paths with it, so a link cannot split them.
const within = (p, dir) => { const r = path.relative(dir, p); return r === '' || (r.split(path.sep)[0] !== '..' && !path.isAbsolute(r)); };


const isKey = (d) => path.basename(d) === 'bench' && fs.existsSync(path.join(d, 'defects.json'));
// A path that resolves to no folder (a dead link, a loop, a link through a file, no home folder) holds no transcript and
// is skipped; any other error, such as EACCES, refuses.
const absent = (read, empty) => { try { return read(); } catch (e) { if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(e.code)) return empty; throw e; } };
const isDir = (d) => absent(() => fs.statSync(d).isDirectory(), false);
// The key: bench folders, each config's history, each checkout's bench/; a resumed session copies its transcript to every ~/.claude*.
// ponytail: a config dir outside the home folder or not named .claude* is not seen; add it here if one is used.
const keyList = (checkouts = []) => {
  const home = os.homedir();
  const configs = [...new Set([process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'),
    ...absent(() => fs.readdirSync(home), []).filter((d) => d.startsWith('.claude')).map((d) => path.join(home, d)).filter(isDir)].map((c) => real(path.resolve(c))))];
  const keys = [benchRoot(), beside('defect-state'), ...configs.flatMap((c) => [path.join(c, 'file-history'), path.join(c, 'history.jsonl')]),
    ...checkouts.filter((c) => isKey(path.join(c, 'bench'))).flatMap((c) => [path.join(c, 'bench'), path.join(c, 'test', 'bench.test.js')])].map((k) => real(path.resolve(k)));
  // Session transcripts record what the main session read; a tester's saved tool results beside them stay readable.
  const projects = configs.map((c) => real(path.join(c, 'projects')));
  return { keys, projects };
};
// Whether real path p is in the key; a bench/ with defects.json above p is found with no checkout list.
const inKey = (p, { keys, projects } = keyList()) => {
  if (keys.some((k) => within(p, k)) || (projects.some((d) => within(p, d)) && p.endsWith('.jsonl'))) return true;
  if (path.basename(p) === 'bench.test.js' && isKey(path.join(path.dirname(p), '..', 'bench'))) return true;
  for (let d = p; path.dirname(d) !== d; d = path.dirname(d)) if (isKey(d)) return true;
  return false;
};

module.exports = { DEFAULT_ROOT, absent, benchRoot, beside, inKey, keyList, real, within };
