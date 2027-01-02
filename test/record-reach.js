'use strict';

// Preloaded into a test process and the processes it starts: which of this repo's functions ran, by start offset, into
// REACH_DIR. test/run.js --record sets it up and makes test/reach.json from it.
const { REACH_DIR, REACH_ROOT, NODE_OPTIONS } = process.env;

function follow() {
  // A child started with an environment of its own (the MCP client passes a short one) is recorded too.
  const cp = require('node:child_process');
  const more = { REACH_DIR, REACH_ROOT, NODE_OPTIONS };
  const start = cp.ChildProcess.prototype.spawn;
  cp.ChildProcess.prototype.spawn = function spawn(o) {
    if (o?.envPairs && !o.envPairs.some((x) => x.startsWith('REACH_DIR='))) o.envPairs.push(...Object.entries(more).map(([k, v]) => `${k}=${v}`));
    return start.call(this, o);
  };
  for (const name of ['spawnSync', 'execFileSync']) {
    const real = cp[name];
    cp[name] = (cmd, args, o) => {
      const [list, opts] = Array.isArray(args) ? [args, o] : [[], args ?? o];
      return real(cmd, list, opts?.env && !opts.env.REACH_DIR ? { ...opts, env: { ...opts.env, ...more } } : opts); // one that records elsewhere keeps its own
    };
  }
}

function record() {
  const fs = require('node:fs');
  const path = require('node:path');
  const { Session } = require('node:inspector');
  const s = new Session();
  s.connect();
  const post = (method, params) => { let out; s.post(method, params, (e, r) => { if (e) throw e; out = r; }); return out; };
  post('Profiler.enable');
  post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
  const root = `${require('node:url').pathToFileURL(REACH_ROOT)}/`;
  process.on('exit', () => {
    const ran = {};
    for (const { url, functions } of post('Profiler.takePreciseCoverage').result) {
      if (!url.startsWith(root) || url.includes('/node_modules/')) continue;
      const hit = functions.filter((f) => f.ranges[0].count).map((f) => f.ranges[0].startOffset);
      if (hit.length) ran[decodeURIComponent(url.slice(root.length))] = hit;
    }
    fs.writeFileSync(path.join(REACH_DIR, `${process.pid}-${Date.now()}.json`), JSON.stringify(ran));
  });
}

// The runner itself (node --test) runs no test, and a file from outside the repo (the sf CLI) has nothing to record.
// Once: a second reading of the counts would find them at zero.
const once = Symbol.for('sf-tester reach');
if (REACH_DIR && !globalThis[once]) {
  globalThis[once] = true;
  follow();
  if (!process.execArgv.includes('--test') && (process.argv[1] || '').startsWith(`${REACH_ROOT}/`)) record();
}
