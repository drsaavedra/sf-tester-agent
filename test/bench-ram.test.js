'use strict';

// The bench RAM sampler's parse and sum of `ps` output, without running ps.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sum, DEFAULT_MATCH } = require('../bench/ram');

const PS = [
  '  101 204800 /Users/x/Library/Caches/ms-playwright/chromium-1254/chrome-mac/Chromium.app/Contents/MacOS/Chromium --headless',
  '  102 102400 /Users/x/Library/Caches/ms-playwright/chromium-1254/chrome-mac/Chromium.app/Contents/Frameworks/Chromium Helper (Renderer) --type=renderer',
  '  103 512000 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '  104 999999 node bench/ram.js --run r --match ms-playwright/chromium',
].join('\n');

test('ram: sums the resident memory of the matching rows only', () => {
  assert.deepEqual(sum(PS, new RegExp(DEFAULT_MATCH), 104), { processes: 2, rssMB: 300 });
});

test('ram: no match gives 0 processes and 0 MB', () => {
  assert.deepEqual(sum(PS, /no-such-browser/, 104), { processes: 0, rssMB: 0 });
});
