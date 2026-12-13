'use strict';

// The bench RAM sampler's parse and sum of `ps` output, without running ps.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { sum, DEFAULT_MATCH } = require('../bench/ram');
const RAM = path.join(__dirname, '..', 'bench', 'ram.js');

const PS = [
  '  101 204800 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless --user-data-dir=/var/folders/x/T/playwright_chromiumdev_profile-Ab12',
  '  102 102400 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer) --type=renderer --user-data-dir=/var/folders/x/T/playwright_chromiumdev_profile-Ab12',
  '  103 512000 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '  104 51200 /Users/x/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-mac/headless_shell --user-data-dir=/var/folders/x/T/playwright_chromiumdev_profile-Cd34',
  '  105 999999 node bench/ram.js --run r --match playwright_chromiumdev_profile-',
  '  106 888888 sh -c node bench/ram.js --run r --match playwright_chromiumdev_profile-',
].join('\n');

test('ram: sums the Playwright-launched browser rows and not a Chrome the person has open', { timeout: 30_000 }, () => {
  assert.deepEqual(sum(PS, new RegExp(DEFAULT_MATCH), [105, 106]), { processes: 3, rssMB: 350 });
});

test('ram: no match gives 0 processes and 0 MB', { timeout: 30_000 }, () => {
  assert.deepEqual(sum(PS, /no-such-browser/, [105, 106]), { processes: 0, rssMB: 0 });
});

test('ram: by default the sampler and the process that started it are left out', { timeout: 30_000 }, () => {
  const rows = [`  ${process.pid} 1024 node bench/ram.js --match zz`, `  ${process.ppid} 1024 sh -c node bench/ram.js --match zz`, '  1 2048 zz-browser'].join('\n');
  assert.deepEqual(sum(rows, /zz/), { processes: 1, rssMB: 2 });
});

test('ram: a bad --match is bad usage, exit 2 with the usage line', { timeout: 30_000 }, () => {
  const r = spawnSync(process.execPath, [RAM, '--run', 'r', '--match', '('], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: ram\.js --run <name>/);
});

test('ram: a ps that does not answer skips the sample, and the peak line says how many', { timeout: 30_000 }, async (t) => {
  const bench = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-ram-'));
  t.after(() => fs.rmSync(bench, { recursive: true, force: true }));
  // No ps on an empty PATH: every sample fails, and the sampler must still end on its peak line.
  const p = spawn(process.execPath, [RAM, '--run', 'r'], { env: { SF_TESTER_BENCH: bench, PATH: '' } });
  t.after(() => { if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL'); });
  let out = '';
  let err = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { err += d; if (/sample skipped/.test(err)) p.kill('SIGINT'); });
  const code = await new Promise((done) => { p.on('exit', done); });
  assert.equal(code, 0, err);
  assert.match(out, /^peak 0 MB over 0 processes, (\d+) of \1 samples skipped; /);
});
