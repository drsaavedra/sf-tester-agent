'use strict';

// A window a click opens and the prompts of a page, through the MCP server on the fixture's SF UI Windows tab.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { env, skip, connectClient } = require('./helpers');

test('windows and prompts on the org', { skip, timeout: 300_000 }, async (t) => {
  const client = new Client({ name: 'window-org-test', version: '0' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-window-org-'));
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: [path.join(__dirname, '..', 'src', 'server.js')],
    env: { ...process.env, SF_TESTER_IMPROVEMENTS: path.join(dir, 'improvements.jsonl'), SF_TESTER_COMBINATIONS: path.join(dir, 'routes.json') } }));
  const call = async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 })).content[0].text);
  await call('sf_start', { org: env.org, saveRoutes: false });
  const opened = await call('sf_open_tab', { tab: 'SfUi_Windows' });
  assert.equal(opened.tab?.name, 'SfUi_Windows', JSON.stringify(opened));
  const frame = 'iframe[name^=vfFrameId]'; // the tab shows the page in a frame, a window shows it alone

  await t.test('confirm and prompt get the answer the click gives, else Cancel', async () => {
    const none = await call('sf_click', { frame, name: 'Ask confirm' });
    assert.deepEqual(none.prompts, [{ type: 'confirm', message: 'Delete the draft?', answer: 'Cancel' }], JSON.stringify(none));
    await call('sf_click', { frame, name: 'Ask confirm', answer: true });
    assert.equal((await call('sf_wait', { frame, text: 'confirm true', timeoutMs: 5_000 })).code, undefined);
    await call('sf_click', { frame, name: 'Ask prompt', answer: 'Draft 9' });
    assert.equal((await call('sf_wait', { frame, text: 'prompt Draft 9', timeoutMs: 5_000 })).code, undefined);
  });

  await t.test('a link to a new window puts the session in it, and its own close goes back', async () => {
    const r = await call('sf_click', { frame, role: 'link', name: 'Open in a new window' });
    assert.match(String(r.window?.url), /SfUiWindows\?child=1/, JSON.stringify(r));
    assert.match((await call('sf_page_snapshot')).snapshot, /Second page/);
    const back = await call('sf_click', { name: 'Close this window' });
    assert.match(String(back.front), /\/lightning\/n\/SfUi_Windows/, JSON.stringify(back));
  });

  await t.test('sf_wait finds a text in a window that opens while it waits', async () => {
    await call('sf_click', { frame, name: 'Open late' });
    const r = await call('sf_wait', { text: 'Second page', timeoutMs: 20_000 });
    assert.match(String(r.on), /SfUiWindows\?child=1/, JSON.stringify(r));
  });
});
