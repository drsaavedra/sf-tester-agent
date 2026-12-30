'use strict';

// Readiness signals measured on a scratch org, never fixed sleeps.

// Milliseconds to a deadline, at least 1 (0 means no timeout to Playwright) and at most cap: a hard deadline.
// A wait that must get one protocol round trip near its deadline takes floored.
const left = (deadline, cap = Infinity) => Math.min(cap, Math.max(1, deadline - Date.now()));

// Milliseconds to a deadline, at least 100: 1 ms is under one protocol round trip
// (no-org test "search gives a wait that starts near its deadline the 100 ms floor" in test/nav.test.js).
const floored = (deadline) => Math.max(100, deadline - Date.now());

// A promise's value, or `other` when it is not there in ms: a page too busy to answer never settles a read. It fails as
// the promise does.
const within = (promise, ms, other) => {
  let timer;
  return Promise.race([promise, new Promise((done) => { timer = setTimeout(done, ms, other); })]).finally(() => clearTimeout(timer));
};
// What a function says in the page: undefined when the page is going, 'busy' when it does not answer in ms.
const ask = (page, fn, ms = 5_000) => within(page.evaluate(fn).catch(() => undefined), ms, 'busy');

const userId = () => window.$A && $A.get && $A.get('$SObjectType.CurrentUser.Id');

// One app is up and knows who the user is.
async function lightning(page, { timeout = 60_000 } = {}) {
  const end = Date.now() + timeout; // the two waits share one timeout
  await page.waitForURL(/\.lightning\.force\.com\/lightning\//, { timeout });
  await page.waitForFunction(userId, null, { timeout: left(end) });
}

module.exports = { lightning, userId, within, ask, left, floored };
