#!/usr/bin/env node
'use strict';

// Browser RAM for a bench run: samples `ps` once a second and appends the summed resident memory of the matching
// processes to <bench>/<run>/ram.tsv. Stop it with Ctrl-C; it prints the peak on exit.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { benchRoot } = require('./paths');

// The temp profile Playwright passes to every browser and helper it launches, Google Chrome or its own Chromium;
// a Chrome the person has open has no such profile. playwright-core lib/server/browserType.js names it.
const DEFAULT_MATCH = 'playwright_chromiumdev_profile-';

// `ps -axo pid=,rss=,command=` text (rss in KB) to the count and summed MB of the rows whose command matches.
// The sampler and the process that started it are skipped: with --match, their command lines can hold the pattern.
function sum(text, re, skip = [process.pid, process.ppid]) {
  let processes = 0, kb = 0;
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (!m || skip.includes(Number(m[1])) || !re.test(m[3])) continue;
    processes++;
    kb += Number(m[2]);
  }
  return { processes, rssMB: Math.round(kb / 1024) };
}

module.exports = { sum, DEFAULT_MATCH };

if (require.main === module) {
  let opt;
  let re;
  try {
    ({ values: opt } = parseArgs({ options: { run: { type: 'string' }, match: { type: 'string' } }, strict: true }));
    if (!opt.run) throw new Error('--run is required');
    re = new RegExp(opt.match ?? DEFAULT_MATCH); // a bad --match is bad usage too
  } catch (e) { console.error(`${e.message}\nusage: ram.js --run <name> [--match <regex>]`); process.exit(2); }
  const file = path.join(benchRoot(), opt.run, 'ram.tsv');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let peak = { processes: 0, rssMB: 0 };
  let ticks = 0;
  let skipped = 0; // samples ps did not answer: a peak over no samples is not a measurement
  const tick = () => {
    ticks++;
    let text;
    // A Ctrl-C reaches ps too and can end it first: skip that sample, so the handler still prints the peak.
    try { text = execFileSync('ps', ['-axo', 'pid=,rss=,command='], { encoding: 'utf8' }); } catch (e) { skipped++; console.error(`ps gave no list, sample skipped: ${e.message.split('\n')[0]}`); return; }
    const s = sum(text, re);
    fs.appendFileSync(file, `${new Date().toISOString()}\t${s.processes}\t${s.rssMB}\n`);
    if (s.rssMB > peak.rssMB) peak = s;
  };
  // The handlers first: a signal during the first sample must still end on the peak line.
  let timer;
  const stop = () => { clearInterval(timer); console.log(`peak ${peak.rssMB} MB over ${peak.processes} processes${skipped ? `, ${skipped} of ${ticks} samples skipped` : ''}; ${file}`); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  tick();
  timer = setInterval(tick, 1000);
}
