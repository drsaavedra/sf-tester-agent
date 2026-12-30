'use strict';

// The test helpers themselves, no org.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { session } = require('..');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { localPage, startSession, connectClient } = require('./helpers');

// A test that times out while Chrome launches never registers a hook after that point, so Chrome would outlive the file.
test('localPage registers the browser close before the launch resolves, no org', { timeout: 30_000 }, async (t) => {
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

// Chrome wakes an updater that keeps its stdout and stderr, so a plain close can end minutes after the test did.
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
test('localPage ends a Chrome whose pipes a process it started still holds, no org', { skip: !fs.existsSync(CHROME) && `needs ${CHROME}`, timeout: 60_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-'));
  fs.writeFileSync(path.join(dir, 'chrome.sh'), `#!/bin/sh\nsleep 120 & echo $! > '${dir}/held'\nexec '${CHROME}' "$@"\n`, { mode: 0o755 });
  t.after(() => process.kill(Number(fs.readFileSync(path.join(dir, 'held'), 'utf8')), 'SIGKILL'));
  const { launch } = chromium;
  t.mock.method(chromium, 'launch', () => launch.call(chromium, { headless: true, executablePath: path.join(dir, 'chrome.sh') }));
  const hooks = [];
  await localPage({ after: (fn) => hooks.push(fn) });
  assert.equal(await Promise.race([hooks[0]().then(() => 'ended'), new Promise((r) => { setTimeout(r, 15_000, 'hung'); })]), 'ended');
});

test('localPage closes nothing when the launch fails, no org', { timeout: 30_000 }, async (t) => {
  t.mock.method(chromium, 'launch', async () => { throw new Error('no chrome'); });
  const hooks = [];
  await assert.rejects(localPage({ after: (fn) => hooks.push(fn) }), /no chrome/);
  const logged = t.mock.method(console, 'error', () => {});
  await hooks[0](); // must not throw
  // A test that timed out never sees the rejection, so the hook is the only place the cause shows.
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments), [['localPage launch failed: no chrome']]);
});

// A test that times out mid-start runs its hooks before the session exists, so the hook must wait for the start.
test('startSession registers the end before the start resolves and ends the session it gets, no org', { timeout: 30_000 }, async (t) => {
  let resolve;
  t.mock.method(session, 'start', () => new Promise((r) => { resolve = r; }));
  const ended = t.mock.method(session, 'end', async () => {});
  const hooks = [];
  let creds;
  const started = startSession({ after: (fn) => hooks.push(fn) }, new Promise((r) => { creds = r; }), { headless: false });
  assert.equal(hooks.length, 1, 'the end hook is registered before the creds, let alone the start, resolve');
  const ending = hooks[0](); // a timed-out test runs its hooks while the start is still pending
  creds({ accessToken: 'x' });
  await new Promise(setImmediate);
  assert.deepEqual(session.start.mock.calls[0].arguments, [{ accessToken: 'x' }, { headless: false }]);
  const s = { page: 'page' };
  resolve(s);
  assert.equal(await started, s);
  await ending;
  assert.deepEqual(ended.mock.calls.map((c) => c.arguments[0]), [s]);
});

test('startSession ends nothing when the start fails, and logs why, no org', { timeout: 30_000 }, async (t) => {
  t.mock.method(session, 'start', async () => { throw new Error('no org'); });
  const ended = t.mock.method(session, 'end', async () => {});
  const hooks = [];
  await assert.rejects(startSession({ after: (fn) => hooks.push(fn) }, {}), /no org/);
  const logged = t.mock.method(console, 'error', () => {});
  await hooks[0](); // must not throw
  assert.equal(ended.mock.callCount(), 0);
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments), [['startSession creds or start failed: no org']]);
});

// A test that times out mid-connect never registers a hook after that point, so the server child would outlive the file.
test('connectClient registers the sf_end and close before the connect resolves, no org', { timeout: 30_000 }, async () => {
  let connected;
  const calls = [];
  const client = { connect: () => new Promise((r) => { connected = r; }), callTool: async ({ name }) => { calls.push(name); }, close: async () => { calls.push('close'); } };
  const hooks = [];
  const connecting = connectClient({ after: (fn) => hooks.push(fn) }, client, 'transport', { end: true });
  assert.equal(hooks.length, 1, 'the hook is registered while the connect is still pending');
  connected();
  assert.equal(await connecting, client);
  await hooks[0]();
  assert.deepEqual(calls, ['sf_end', 'close']);
});

// A server that dies at startup fails the connect; the hook has nothing to end and only closes.
test('connectClient on a server that exits at once gives one failure, the connect, no org', { timeout: 30_000 }, async (t) => {
  const client = new Client({ name: 'sf-ui-test', version: '0' });
  const hooks = [];
  const transport = new StdioClientTransport({ command: process.execPath, args: ['-e', 'process.exit(0)'], stderr: 'ignore' });
  await assert.rejects(connectClient({ after: (fn) => hooks.push(fn) }, client, transport, { end: true }));
  const called = t.mock.method(client, 'callTool');
  await hooks[0](); // must not throw
  assert.equal(called.mock.callCount(), 0);
});

// A test that times out mid-connect runs its hook first: an sf_end there would wait out the SDK's request timeout.
test('connectClient sends no sf_end while the connect is pending, and still closes, no org', { timeout: 30_000 }, async () => {
  const calls = [];
  const client = { connect: () => new Promise(() => {}), callTool: async ({ name }) => { calls.push(name); }, close: async () => { calls.push('close'); } };
  const hooks = [];
  connectClient({ after: (fn) => hooks.push(fn) }, client, 'transport', { end: true });
  await hooks[0]();
  assert.deepEqual(calls, ['close']);
});

test('connectClient fails the hook on a failed sf_end after a good connect, and still closes, no org', { timeout: 30_000 }, async () => {
  const calls = [];
  const client = { connect: async () => {}, callTool: async () => { throw new Error('end hung'); }, close: async () => { calls.push('close'); } };
  const hooks = [];
  await connectClient({ after: (fn) => hooks.push(fn) }, client, 'transport', { end: true });
  await assert.rejects(hooks[0](), /end hung/);
  assert.deepEqual(calls, ['close']);
});

// The server answers a failed sf_end with a resolved isError result, not a rejection.
test('connectClient fails the hook on an sf_end tool error, and still closes, no org', { timeout: 30_000 }, async () => {
  const calls = [];
  const client = { connect: async () => {}, callTool: async () => ({ isError: true, content: [{ type: 'text', text: 'close broke' }] }), close: async () => { calls.push('close'); } };
  const hooks = [];
  await connectClient({ after: (fn) => hooks.push(fn) }, client, 'transport', { end: true });
  await assert.rejects(hooks[0](), /sf_end failed: close broke/);
  assert.deepEqual(calls, ['close']);
});

for (const [kind, callTool, cause] of [
  ['throws', async () => { throw new Error('end hung'); }, /end hung/],
  ['resolves isError', async () => ({ isError: true, content: [{ type: 'text', text: 'end broke' }] }), /sf_end failed: end broke/],
  ['resolves isError with no content', async () => ({ isError: true }), /sf_end failed: \{"isError":true\}/],
]) {
  test(`connectClient keeps the sf_end error when it ${kind} and the close fails too, no org`, { timeout: 30_000 }, async () => {
    const calls = [];
    const client = { connect: async () => {}, callTool, close: async () => { calls.push('close'); throw new Error('close broke'); } };
    const hooks = [];
    await connectClient({ after: (fn) => hooks.push(fn) }, client, 'transport', { end: true });
    await assert.rejects(hooks[0](), cause);
    assert.deepEqual(calls, ['close']);
  });
}
