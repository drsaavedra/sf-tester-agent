'use strict';

// sf_go, a report by id and the browser's keys, through the MCP server on a real Chrome and a stub site: no org.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { connectClient } = require('./helpers');

async function server(t) {
  const client = new Client({ name: 'go-test', version: '0' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-go-'));
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'window-stub.js'), path.join(__dirname, '..', 'src', 'server.js')],
    env: { ...process.env, SF_TESTER_IMPROVEMENTS: path.join(dir, 'improvements.jsonl'), SF_TESTER_COMBINATIONS: path.join(dir, 'routes.json') } }));
  const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); return JSON.parse(r.content[0].text); };
  await call('sf_start', { org: 'stub', saveRoutes: false });
  return call;
}

test('sf_go opens a flow once it has drawn, with its record, and reads only its main', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const r = await call('sf_go', { to: 'flow', name: 'Good_Flow', recordId: '001000000000001' });
  assert.equal(r.url, 'http://org.test/lightning/flow/Good_Flow?flow__recordId=001000000000001', JSON.stringify(r));
  assert.match(r.snapshot, /heading "Step"/);
  assert.doesNotMatch(r.snapshot, /Header/);
  const none = await call('sf_go', { to: 'flow', name: 'No_Flow' });
  assert.equal(none.code, 'PLACE_UNAVAILABLE', JSON.stringify(none));
  assert.equal((await call('sf_go', { to: 'component', name: 'myCard', recordId: '001000000000001' })).url, 'http://org.test/lightning/cmp/c__myCard?c__recordId=001000000000001');
});

test('sf_go takes no URL: a name and a record id are one path segment, and only a place that takes them', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  for (const args of [{ to: 'flow', name: '../../setup' }, { to: 'flow', name: 'Good_Flow?x=1' }, { to: 'flow', name: 'Good_Flow', recordId: '001&retURL=x' }, { to: 'component', name: 'a/b' },
    { to: 'flow' }, { to: 'home', name: 'x' }, { to: 'home', recordId: '001000000000001' }, { to: 'back', name: 'x' }]) {
    assert.equal((await call('sf_go', args)).code, 'BAD_ARGS', JSON.stringify(args));
  }
});

test('back with nowhere to go is an error; back inside a page waits for the page it returns to', { timeout: 90_000 }, async (t) => {
  const call = await server(t);
  await call('sf_go', { to: 'home' });
  assert.equal((await call('sf_go', { to: 'back' })).code, 'NOTHING_BACK');
  await call('sf_click', { name: 'Go inside' });
  const r = await call('sf_go', { to: 'back' });
  assert.deepEqual([r.url, /Home again/.test(r.snapshot)], ['http://org.test/lightning/page/home', true], JSON.stringify(r));
  await call('sf_click', { role: 'heading', name: 'Home again' });
  assert.match((await call('sf_go', { to: 'reload' })).snapshot, /Go inside/, 'reload loads the page again');
});

test('back in a window a click opened closes it, and the page under it is as it was', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_open_tab', { tab: 'First' });
  await call('sf_fill', { name: 'Note', value: 'kept' });
  await call('sf_click', { role: 'link', name: 'Open second' });
  const r = await call('sf_go', { to: 'back' });
  assert.deepEqual([r.url, r.windowClosed], ['http://org.test/lightning/n/First', ['http://org.test/second']], JSON.stringify(r));
  assert.match(r.snapshot, /textbox "Note"[^\n]*: kept/);
});

test('sf_open_record opens a report in its frame, and another tool names it instead of waiting', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const r = await call('sf_open_record', { recordId: '00O000000000001' });
  assert.deepEqual([r.objectApiName, r.frame, /Total Records 3/.test(r.snapshot)], ['Report', 'iframe[title="Analytics"]', true], JSON.stringify(r));
  await call('sf_click', { role: 'link', name: 'Drill in', frame: r.frame });
  await call('sf_wait', { text: 'Third', frame: r.frame });
  const back = await call('sf_go', { to: 'back' });
  assert.equal(back.url, r.url, `back inside the iframe: ${JSON.stringify(back)}`);
  assert.equal((await call('sf_wait', { text: 'Total Records 3', frame: r.frame, timeoutMs: 5_000 })).ok, true);
  assert.equal((await call('sf_open_record', { recordId: '01Z000000000001' })).code, 'RECORD_UNAVAILABLE');
  const other = await call('sf_actions', { recordId: '00O000000000001' });
  assert.deepEqual([other.code, /sf_open_record/.test(other.message)], ['BAD_ARGS', true], JSON.stringify(other));
});

test('sf_press refuses a key the browser takes, but not one that edits the text box in focus', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_open_tab', { tab: 'First' });
  for (const key of ['Alt+ArrowLeft', 'Meta+[', 'Meta+BracketLeft', 'Meta+ArrowLeft', 'F5', 'Meta+r', 'Control+Shift+R', 'ControlOrMeta+KeyR']) {
    const r = await call('sf_press', { key });
    assert.deepEqual([r.code, /sf_go (back|reload)/.test(r.message)], ['BAD_ARGS', true], `${key} ${JSON.stringify(r)}`);
  }
  for (const key of ['Meta+t', 'Control+w', 'Meta+Shift+t', 'Control+Tab']) assert.equal((await call('sf_press', { key })).code, 'BAD_ARGS', key);
  for (const key of ['Tab', 'Shift+Tab', 'ArrowLeft', 'Meta+a', 'Escape']) assert.equal((await call('sf_press', { key })).ok, true, key);
  await call('sf_click', { name: 'Inner', frame: 'iframe[title="inner"]' });
  assert.equal((await call('sf_press', { key: 'Alt+ArrowLeft' })).code, 'BAD_ARGS', 'focus on a button in an iframe');
  await call('sf_click', { role: 'textbox', name: 'Note' });
  assert.equal((await call('sf_press', { key: 'Alt+ArrowLeft' })).ok, true);
  assert.equal((await call('sf_press', { key: 'Meta+r' })).code, 'BAD_ARGS');
});
