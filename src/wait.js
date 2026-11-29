'use strict';

// Readiness signals measured on a scratch org, never fixed sleeps.

// Milliseconds to a deadline, at least 1 (0 means no timeout to Playwright) and at most cap: a hard deadline.
// A wait that must get one protocol round trip near its deadline takes floored.
const left = (deadline, cap = Infinity) => Math.min(cap, Math.max(1, deadline - Date.now()));

// Milliseconds to a deadline, at least 100: 1 ms is under one protocol round trip
// (no-org test "search gives a wait that starts near its deadline the 100 ms floor" in test/nav.test.js).
const floored = (deadline) => Math.max(100, deadline - Date.now());

// One app is up and knows who the user is.
async function lightning(page, { timeout = 60_000 } = {}) {
  const end = Date.now() + timeout; // the two waits share one timeout
  await page.waitForURL(/\.lightning\.force\.com\/lightning\//, { timeout });
  await page.waitForFunction(() => window.$A && $A.get && $A.get('$SObjectType.CurrentUser.Id'), null, { timeout: left(end) });
}

module.exports = { lightning, left, floored };
