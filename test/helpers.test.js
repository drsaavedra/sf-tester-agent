'use strict';

// The test helpers themselves, no org.

const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { localPage } = require('./helpers');

// A test that times out while Chrome launches never registers a hook after that point, so Chrome would outlive the file.
test('localPage registers the browser close before the launch resolves, no org', async (t) => {
  let resolve;
  t.mock.method(chromium, 'launch', () => new Promise((r) => { resolve = r; }));
  const hooks = [];
  const fake = { after: (fn) => hooks.push(fn) };
  const page = localPage(fake);
  await new Promise(setImmediate);
  assert.equal(hooks.length, 1, 'the close hook is registered while the launch is still pending');
  let closed = 0;
  const closing = hooks[0](); // a timed-out test runs its hooks while the launch is still pending
  const context = { newPage: async () => 'page', exposeFunction: async () => {}, addInitScript: async () => {} };
  resolve({ close: async () => { closed++; }, newContext: async () => context });
  assert.equal(await page, 'page');
  await closing;
  assert.equal(closed, 1);
});

test('localPage closes nothing when the launch fails, no org', async (t) => {
  t.mock.method(chromium, 'launch', async () => { throw new Error('no chrome'); });
  const hooks = [];
  await assert.rejects(localPage({ after: (fn) => hooks.push(fn) }), /no chrome/);
  const logged = t.mock.method(console, 'error', () => {});
  await hooks[0](); // must not throw
  // A test that timed out never sees the rejection, so the hook is the only place the cause shows.
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments), [['localPage launch failed: no chrome']]);
});
