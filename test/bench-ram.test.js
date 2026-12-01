'use strict';

// The bench RAM sampler's parse and sum of `ps` output, without running ps.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sum, DEFAULT_MATCH } = require('../bench/ram');

const PS = [
  '  101 204800 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless --user-data-dir=/var/folders/x/T/playwright_chromiumdev_profile-Ab12',
  '  102 102400 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer) --type=renderer --user-data-dir=/var/folders/x/T/playwright_chromiumdev_profile-Ab12',
  '  103 512000 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '  104 51200 /Users/x/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-mac/headless_shell --user-data-dir=/var/folders/x/T/playwright_chromiumdev_profile-Cd34',
  '  105 999999 node bench/ram.js --run r --match playwright_chromiumdev_profile-',
  '  106 888888 sh -c node bench/ram.js --run r --match playwright_chromiumdev_profile-',
].join('\n');

test('ram: sums the Playwright-launched browser rows and not a Chrome the person has open', () => {
  assert.deepEqual(sum(PS, new RegExp(DEFAULT_MATCH), [105, 106]), { processes: 3, rssMB: 350 });
});

test('ram: no match gives 0 processes and 0 MB', () => {
  assert.deepEqual(sum(PS, /no-such-browser/, [105, 106]), { processes: 0, rssMB: 0 });
});
