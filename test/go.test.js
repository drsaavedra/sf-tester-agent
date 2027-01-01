'use strict';

// sf_go, a report by id and the browser's keys, through the MCP server on a real Chrome and a stub site: no org.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { go } = require('..');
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
  const barred = await call('sf_go', { to: 'flow', name: 'No_Access' });
  assert.deepEqual([barred.code, /level of access/.test(barred.message)], ['PLACE_UNAVAILABLE', true], JSON.stringify(barred));
  const hidden = await call('sf_go', { to: 'flow', name: 'Hidden_First' });
  assert.match(String(hidden.snapshot), /heading "Step"/, `the main that shows: ${JSON.stringify(hidden)}`);
  assert.equal((await call('sf_go', { to: 'flow', name: 'Late_Main' })).code, 'PLACE_UNAVAILABLE', 'a header is not the page');
  assert.equal((await call('sf_go', { to: 'flow', name: 'French' })).code, 'UNSUPPORTED_LANGUAGE');
  assert.match(String((await call('sf_go', { to: 'component', name: 'shadowCard' })).snapshot), /Native/, 'text in a native shadow root');
  const contents = await call('sf_go', { to: 'component', name: 'contents' });
  assert.match(String(contents.snapshot), /Inside contents/, `a main with no box of its own: ${JSON.stringify(contents)}`);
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
  const r = await call('sf_go', { to: 'back' }); // the page it leaves shows for 2.5 s more
  assert.deepEqual([r.url, /Home again/.test(r.snapshot), r.warning], ['http://org.test/lightning/page/home', true, undefined], JSON.stringify(r));
  const left = await call('sf_wait', { text: 'Record', gone: true, timeoutMs: 500 });
  assert.deepEqual([left.cutShort, left.neverSeen], [true, undefined], 'only the page it left said it, and the session read that');
  assert.equal((await call('sf_wait', { text: 'Recrod', gone: true })).neverSeen, true);
  assert.equal((await call('sf_wait', { any: [{ text: 'Nowhere' }, { text: 'Recrod', gone: true }] })).neverSeen, true);
  assert.equal((await call('sf_wait', { text: 'Home again' })).neverSeen, undefined);
  await call('sf_click', { role: 'heading', name: 'Home again' });
  assert.match((await call('sf_go', { to: 'reload' })).snapshot, /Go inside/, 'reload loads the page again');
  await call('sf_go', { to: 'chatter' });
  await call('sf_click', { name: 'Stay' });
  const same = await call('sf_go', { to: 'back' });
  assert.deepEqual([same.url, /still shows what it showed/.test(same.warning)], ['http://org.test/lightning/page/chatter', true], JSON.stringify(same));
  const { checks } = await call('sf_end');
  assert.deepEqual(checks.map((c) => [c.pass, c.neverSeen]), [[true, undefined], [true, true], [true, true], [true, undefined]], 'each wait\'s check says it too');
});

test('back waits for the page it returns to, whatever the page it leaves does meanwhile', { timeout: 90_000 }, async (t) => {
  const call = await server(t);
  const at = (recordId) => call('sf_open_record', { recordId }); // the stub opens a path as it is
  await at('/lightning/page/ticks');
  await call('sf_click', { name: 'On' });
  const ticks = await call('sf_go', { to: 'back' });
  assert.deepEqual([/Came back/.test(ticks.snapshot), ticks.warning], [true, undefined], `text that changes: ${JSON.stringify(ticks)}`);
  await at('/lightning/o/X/list');
  await call('sf_click', { name: 'To report' });
  const list = await call('sf_go', { to: 'back' });
  assert.deepEqual([/List again/.test(list.snapshot), list.frame, list.warning], [true, undefined, undefined], `from a report: ${JSON.stringify(list)}`);
  await at('/one/one.app');
  await at('/lightning/page/chatter');
  const results = await call('sf_go', { to: 'back' });
  assert.match(String(results.snapshot), /Results/, 'search results need their main too');
});

test('back out of a window over a report gives the frame of the report', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const r = await call('sf_open_record', { recordId: '00O000000000001' });
  await call('sf_click', { role: 'link', name: 'Own window', frame: r.frame });
  const back = await call('sf_go', { to: 'back' });
  assert.deepEqual([back.closed, back.frame, /Total Records 3/.test(back.snapshot)], ['http://org.test/second', r.frame, true], JSON.stringify(back));
});

test('back from a report page that drew no frame does not wait for one', { timeout: 90_000 }, async (t) => {
  const call = await server(t);
  await call('sf_open_record', { recordId: '/lightning/page/home' });
  await call('sf_open_record', { recordId: '/lightning/r/Report/00O000000000009/view' });
  const start = Date.now();
  const back = await call('sf_go', { to: 'back' });
  const ms = Date.now() - start;
  assert.deepEqual([back.url, back.warning], ['http://org.test/lightning/page/home', undefined], JSON.stringify(back));
  assert.ok(ms < 15_000, `${ms} ms, 30 s of it on a frame that is not there`);
});

test('back takes the page it goes to from the history, since the address can lag behind', async () => {
  const entries = [{ url: 'https://x/lightning/page/home' }, { url: 'https://x/lightning/r/Report/00O000000000002/view' }];
  let currentIndex = 1;
  const body = { evaluate: async () => ({ text: 'Home', left: false }), locator: () => assert.fail('it waited for a report') };
  const inner = { locator: () => ({ evaluate: async () => null }), getByRole: () => assert.fail('it waited for a report') };
  const frame = { locator: () => frame, first: () => frame, count: async () => 1, contentFrame: () => inner };
  const page = { url: () => entries[1].url, locator: (sel) => (sel === 'body' ? body : frame), evaluate: async () => { currentIndex = 0; } };
  const s = { page, context: { newCDPSession: async () => ({ send: async () => ({ currentIndex, entries }), detach: async () => {} }) } };
  assert.deepEqual(await go.go(s, { to: 'back' }), {});
});

test('a page that hangs does not hold back past its time', { timeout: 30_000 }, async () => {
  const never = () => new Promise(() => {});
  const entries = [{ url: 'https://x/lightning/r/Report/00O000000000001/view' }, { url: 'https://x/lightning/r/Report/00O000000000002/view' }];
  const locator = () => { const l = { evaluate: never, locator: () => l, first: () => l, count: never, contentFrame: () => l }; return l; };
  const s = { page: { url: () => entries[1].url, locator, evaluate: never }, context: { newCDPSession: async () => ({ send: async () => ({ currentIndex: 1, entries }), detach: async () => {} }) } };
  const ended = go.go(s, { to: 'back' }, { timeout: 1_000 }).then(() => 'back', (e) => e.code);
  assert.equal(await Promise.race([ended, new Promise((ok) => { setTimeout(ok, 5_000, 'still waiting'); })]), 'PLACE_UNAVAILABLE');
});

test('back in a window goes back in it, then closes it, and the page under it is as it was', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_open_tab', { tab: 'First' });
  await call('sf_fill', { name: 'Note', value: 'kept' });
  await call('sf_click', { role: 'link', name: 'Open second' });
  await call('sf_click', { role: 'link', name: 'On to third' });
  const own = await call('sf_go', { to: 'back' });
  assert.deepEqual([own.url, own.closed], ['http://org.test/second', undefined], JSON.stringify(own));
  await call('sf_click', { name: 'Hold' });
  const r = await call('sf_go', { to: 'back' });
  assert.deepEqual([r.url, r.closed, r.prompts?.map((p) => [p.type, p.answer])], ['http://org.test/lightning/n/First', 'http://org.test/second', [['beforeunload', 'Leave']]], JSON.stringify(r));
  assert.match(r.snapshot, /textbox "Note"[^\n]*: kept/);
});

test('sf_open_record opens a report in its frame, and another tool names it instead of waiting', { timeout: 90_000 }, async (t) => {
  const call = await server(t);
  const r = await call('sf_open_record', { recordId: '00O000000000001' });
  assert.deepEqual([r.objectApiName, r.frame, /Total Records 3/.test(r.snapshot)], ['Report', 'iframe[title="Analytics"]', true], JSON.stringify(r));
  for (const args of [{ recordId: r.recordId, name: 'Drill in', role: 'link' }, { recordId: '00O000000000009', name: 'x' }]) {
    const other = await call('sf_click', args); // the open report and another one
    assert.deepEqual([other.code, /sf_open_record/.test(other.message)], ['BAD_ARGS', true], JSON.stringify(other));
  }
  await call('sf_click', { role: 'link', name: 'Drill in', frame: r.frame });
  await call('sf_wait', { text: 'Third', frame: r.frame });
  for (const to of ['back', 'reload']) {
    const again = await call('sf_go', { to });
    assert.deepEqual([again.url, again.frame, /Total Records 3/.test(again.snapshot)], [r.url, r.frame, true], `${to}: ${JSON.stringify(again)}`);
  }
  assert.equal((await call('sf_open_record', { recordId: '01Z000000000001' })).code, 'RECORD_UNAVAILABLE');
  const unseen = await call('sf_open_record', { recordId: '01Z000000000002' });
  assert.deepEqual([unseen.code, /no name/.test(unseen.message)], ['RECORD_UNAVAILABLE', true], JSON.stringify(unseen));
  assert.match(String((await call('sf_open_record', { recordId: '01Z000000000003' })).snapshot), /Dashboard Sales/, 'a name that comes late');
  assert.equal((await call('sf_open_record', { recordId: '00O/../../n/First' })).code, 'BAD_ARGS');
  for (const [id, frame] of [['2', 'iframe[name="rep:1"]'], ['3', 'iframe[title="The \\"big\\" one"]'], ['4', 'iframe']]) {
    const named = await call('sf_open_record', { recordId: `00O00000000000${id}` });
    assert.equal(named.frame, frame, JSON.stringify(named));
    const met = await call('sf_wait', { text: 'Total Records 3', frame: named.frame, timeoutMs: 5_000 });
    assert.deepEqual([met.code, met.found], [undefined, 'Total Records 3'], `${frame}: ${JSON.stringify(met)}`);
  }
});

test('a page is drawn when its text rests: 5 s beside a spinner, 15 s when it never does, and a read that hangs ends in time', { timeout: 40_000 }, async () => {
  const timed = async (evaluate, ms) => { const from = Date.now(); const r = await go.drawn({ evaluate }, { end: from + ms, what: 'x', code: 'RECORD_UNAVAILABLE' }).catch((e) => e); return [r, Date.now() - from]; };
  let n = 0;
  const [spin, never, hung] = await Promise.all([timed(async () => ({ text: 'a', busy: true }), 30_000), timed(async () => ({ text: String(n += 1) }), 30_000), timed(() => new Promise(() => {}), 800)]);
  assert.ok(spin[0].text === 'a' && spin[1] >= 5_000, `${spin[1]} ms`);
  assert.ok(never[0].text && never[1] > 14_000 && never[1] < 20_000, `${never[1]} ms`);
  assert.deepEqual([hung[0].code, hung[1] < 2_000, hung[0].message], ['RECORD_UNAVAILABLE', true, 'RECORD_UNAVAILABLE: x drew nothing within 60 s'], `${hung[1]} ms`);
});

test('back never goes to the pages of the login', async () => {
  for (const login of ['https://x/secur/frontdoor.jsp?sid=1', 'https://x/servlet/servlet.su?oid=1']) {
    const send = async () => ({ currentIndex: 1, entries: [{ url: login }, { url: 'https://x/lightning/page/home' }] });
    const s = { page: { url: () => 'https://x/lightning/page/home', locator: () => ({ evaluate: async () => null }), evaluate: async () => assert.fail('it went back') }, context: { newCDPSession: async () => ({ send, detach: async () => {} }) } };
    await assert.rejects(go.go(s, { to: 'back' }), { code: 'NOTHING_BACK' });
  }
});

test('sf_press sends a back or reload key and warns when it cannot be read that the page took it; a tab key is refused', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_open_tab', { tab: 'First' });
  const warns = async (key, text) => { const r = await call('sf_press', { key }); assert.deepEqual([r.code, /sf_go (back|reload)/.test(r.warning ?? '')], [undefined, true], `${key} ${text ?? ''} ${JSON.stringify(r)}`); };
  const taken = async (key, text) => { const r = await call('sf_press', { key }); assert.deepEqual([r.code ?? r.warning, !!r.at.pressed], [undefined, true], `${key} ${text ?? ''} ${JSON.stringify(r)}`); };
  for (const key of ['Alt+ArrowLeft', 'Meta+[', 'Meta+BracketLeft', 'Meta+ArrowLeft', 'F5', 'Meta+r', 'Control+Shift+R', 'ControlOrMeta+KeyR']) await warns(key);
  for (const key of ['Meta+t', 'Control+w', 'Meta+Shift+t', 'Control+Tab', 'Control+n']) assert.equal((await call('sf_press', { key })).code, 'BAD_ARGS', key);
  for (const key of ['Tab', 'Shift+Tab', 'ArrowLeft', 'Meta+a', 'Escape']) await taken(key);
  await call('sf_click', { name: 'Stops keys' });
  await taken('Alt+ArrowLeft', 'a handler stopped it');
  await call('sf_click', { name: 'Moves focus' });
  await taken('Alt+ArrowLeft', 'the focus moved');
  await call('sf_click', { name: 'Moves on' });
  await taken('Alt+ArrowLeft', 'the address changed');
  await call('sf_click', { name: 'Marks keys' });
  await warns('Alt+ArrowLeft', 'the DOM changed, as a clock changes it too');
  await call('sf_click', { name: 'Inner', frame: 'iframe[title="inner"]' });
  await warns('Alt+ArrowLeft', 'focus on a button in an iframe');
  await call('sf_click', { role: 'checkbox', name: 'Tick' });
  await warns('Alt+ArrowLeft', 'a checkbox is no text box');
  await call('sf_click', { role: 'textbox', name: 'Note' });
  await (process.platform === 'darwin' ? taken : warns)('Alt+ArrowLeft', 'in a text box it moves the caret on a Mac only');
  assert.equal((await call('sf_press', { key: 'Control+t' })).code, process.platform === 'darwin' ? undefined : 'BAD_ARGS');
  await warns('Meta+r');
  await call('sf_click', { name: 'Hangs on a key' });
  await warns('F5', 'a page that does not answer');
});

test('a browser key counts as a change to the open form, as any key does', { timeout: 30_000 }, async (t) => {
  const call = await server(t);
  await call('sf_open_tab', { tab: 'First' });
  await call('sf_edit_record', { recordId: '001000000000001' });
  assert.equal((await call('sf_save')).touched, false);
  await call('sf_edit_record', { recordId: '001000000000001' });
  await call('sf_press', { key: 'F5' });
  assert.equal((await call('sf_save')).touched, true);
});

test('a route is checked for the limits of sf_go, the keys, a report id and lwcNth before its first step', { timeout: 30_000 }, async (t) => {
  const call = await server(t);
  for (const step of [{ tool: 'sf_go', args: { to: 'flow', name: '../x' } }, { tool: 'sf_go', args: { to: 'home', name: 'x' } }, { tool: 'sf_press', args: { key: 'Control+w' } }, { tool: 'sf_click', args: { recordId: '00O000000000001', name: 'x' } }, { tool: 'sf_click', args: { name: 'Edit', lwcNth: 2 } }]) {
    const r = await call('sf_run_route', { steps: [{ tool: 'sf_open_tab', args: { tab: 'First' } }, step] });
    assert.deepEqual([r.code, r.evidence?.step, r.evidence?.done], ['BAD_ARGS', 1, undefined], JSON.stringify(r));
  }
  const modal = await call('sf_run_route', { steps: [{ tool: 'sf_launch_action', args: { recordId: '001000000000001', apiName: 'Quick' } }, { tool: 'sf_click', args: { inModal: true, recordId: '00O000000000001', name: 'Go' } }] });
  assert.equal(modal.code, undefined, `in a modal the id is not used: ${JSON.stringify(modal)}`);
});
