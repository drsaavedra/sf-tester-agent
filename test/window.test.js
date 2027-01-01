'use strict';

// Windows a click opens and prompts a page raises, through the MCP server on a real Chrome and a stub site: no org.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { chromium } = require('playwright-core');
const { window, act, session, nav, api, apex } = require('..');
const { connectClient } = require('./helpers');

async function server(t) {
  const client = new Client({ name: 'window-test', version: '0' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-window-'));
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'window-stub.js'), path.join(__dirname, '..', 'src', 'server.js')],
    env: { ...process.env, SF_TESTER_IMPROVEMENTS: path.join(dir, 'improvements.jsonl'), SF_TESTER_COMBINATIONS: path.join(dir, 'routes.json') } }));
  const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); return JSON.parse(r.content[0].text); };
  await call('sf_start', { org: 'stub', saveRoutes: false });
  await call('sf_open_tab', { tab: 'First' });
  return call;
}
const timed = async (run) => { const from = Date.now(); const r = await run(); return [r, Date.now() - from]; };
const heading = async (call) => (await call('sf_page_snapshot')).snapshot.match(/heading "(\w+)"/)?.[1];

test('a link to a new window puts every tool in it, and its own Close button goes back', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const r = await call('sf_click', { role: 'link', name: 'Open second' });
  assert.deepEqual(r.window, { url: 'http://org.test/second', title: 'Second title' }, JSON.stringify(r));
  assert.equal(await heading(call), 'Second');
  await call('sf_click', { name: 'Fail' });
  assert.match(JSON.stringify(await call('sf_page_errors')), /from second/, 'errors are heard in the new window');
  await call('sf_click', { name: 'Toast' });
  assert.equal((await call('sf_toasts')).toasts?.[0]?.title, 'Raised', 'toasts are heard in the new window');
  const closed = await call('sf_click', { name: 'Close me' });
  assert.deepEqual([closed.windowClosed, closed.front], [['http://org.test/second'], 'http://org.test/lightning/n/First'], JSON.stringify(closed));
  assert.equal(await heading(call), 'First');
});

test('a step in a dialog says when none is open, takes the time sf_wait gives, and finds one that opens late', { timeout: 90_000 }, async (t) => {
  const call = await server(t);
  const [none, ms] = await timed(() => call('sf_wait', { text: 'Go late', inModal: true, timeoutMs: 1_000 }));
  assert.deepEqual([none.code, none.message], ['NO_DIALOG', 'NO_DIALOG: no dialog is open, and none opened within 1 s: open it first, or look on the page without inModal']);
  assert.ok(ms < 10_000, `${ms} ms`);
  assert.equal((await call('sf_wait', { text: 'Go late', inModal: true, timeoutMs: 0 })).message, 'NO_DIALOG: no dialog is open: open it first, or look on the page without inModal');
  await call('sf_click', { name: 'Late dialog' });
  assert.equal((await call('sf_click', { name: 'Go late', inModal: true })).ok, true);
  assert.equal((await call('sf_wait', { text: 'Not in it', inModal: true, timeoutMs: 500 })).code, 'TIMEOUT', 'control: a dialog without the text');
});

test('settle waits for a window that says it is closed before Playwright hears it', async () => {
  const page = (url, says) => { let closed = false; return { url: () => url, isClosed: () => closed, evaluate: async () => says, waitForEvent: async () => { closed = true; } }; };
  const [first, second] = [page('first', false), page('second', true)];
  const s = { windows: [first, second], page: second, opening: new Map([['never named', Date.now() - 6_000]]), arriving: [], opened: [], left: [], files: [], prompts: [] };
  const [, ms] = await timed(() => window.settle(s));
  assert.ok(ms < 1_000, `a window Playwright never names held it ${ms} ms`);
  assert.equal(s.page, first);
  assert.deepEqual(await window.take(s), { windowClosed: ['second'], front: 'first' });
});

test('a window that closes itself between two calls leaves the session on its opener', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_click', { role: 'link', name: 'Open second' });
  await call('sf_click', { name: 'Close soon' });
  await new Promise((r) => { setTimeout(r, 900); });
  const r = await call('sf_page_snapshot');
  assert.match(r.snapshot, /First/, JSON.stringify(r));
  assert.deepEqual(r.windowClosed, ['http://org.test/second']);
});

test('a late window is said by the next result that sees it, and a wait or a click goes on in it', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  assert.equal((await call('sf_click', { name: 'Open late' })).window, undefined);
  const waited = await call('sf_wait', { text: 'Close soon', timeoutMs: 6_000 });
  assert.equal(waited.window?.title, 'Second title', JSON.stringify(waited));
  await call('sf_open_tab', { tab: 'First' });
  await call('sf_click', { name: 'Open late' });
  const clicked = await call('sf_click', { name: 'Close me' }); // it is not on the first page: found in the window
  assert.equal(clicked.window?.title ?? clicked.windowClosed?.[0], 'http://org.test/second', JSON.stringify(clicked));
  await call('sf_click', { name: 'Open late' });
  await new Promise((r) => { setTimeout(r, 2_500); });
  const seen = await call('sf_page_snapshot');
  assert.equal(seen.window?.title, 'Second title', JSON.stringify(seen));
  assert.match(seen.snapshot, /Second/);
});

test('a tool that opens a page closes the windows and says so', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const two = await call('sf_click', { name: 'Open two' });
  assert.deepEqual([two.window?.title, two.windowsUnder?.map((w) => w.title)], ['Third title', ['Second title']], JSON.stringify(two));
  const r = await call('sf_open_tab', { tab: 'First' });
  assert.deepEqual(r.windowClosed, ['http://org.test/second', 'http://org.test/third'], JSON.stringify(r));
  assert.match(r.snapshot, /First/);
});

test('a window its opener writes counts, and a tab that is only a download does not', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const file = await call('sf_click', { role: 'link', name: 'Open file' });
  assert.deepEqual([file.downloaded, file.window], [['a.txt'], undefined], JSON.stringify(file));
  assert.equal(await heading(call), 'First');
  const kept = await call('sf_click', { name: 'Blank file' }); // Chrome leaves this tab open, blank
  assert.deepEqual([kept.downloaded, kept.window], [['a.txt'], undefined], JSON.stringify(kept));
  assert.equal(await heading(call), 'First');
  const saved = await call('sf_click', { role: 'link', name: 'Open file', download: true });
  assert.deepEqual([saved.download?.name, saved.downloaded, saved.windowClosed], ['a.txt', undefined, undefined], JSON.stringify(saved));
  const two = await call('sf_click', { name: 'Two files', download: true });
  assert.deepEqual([[two.download?.name, ...(two.downloaded ?? [])].sort(), two.window], [['a.txt', 'b.txt'], undefined], JSON.stringify(two));
  await call('sf_click', { name: 'File late' });
  await new Promise((ok) => { setTimeout(ok, 1_200); });
  const own = await call('sf_click', { role: 'link', name: 'Open file', download: true });
  assert.deepEqual([own.download?.name, own.downloaded], ['a.txt', ['b.txt']], 'the file its own click started');
  await call('sf_click', { name: 'Slow export' }); // its server sends the file after the next press
  const after = await call('sf_click', { name: 'Own export', download: true });
  assert.deepEqual([after.download?.name, after.downloaded], ['a.txt', ['b.txt']], JSON.stringify(after));
  await call('sf_click', { name: 'Write one' });
  assert.equal(await heading(call), 'Written');
});

test('a resize holds in a window, and a watch is read on the page it started on', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_viewport', { width: 640, height: 500 });
  await call('sf_watch', { action: 'start', selector: 'h1' });
  await call('sf_click', { role: 'link', name: 'Open second' });
  assert.equal((await call('sf_measure', { selector: 'h1' })).viewport.width, 640);
  assert.equal((await call('sf_watch', { action: 'stop' })).samples?.[0].text, 'First');
  await call('sf_viewport', { width: 800, height: 500 });
  await call('sf_click', { name: 'Close me' });
  assert.equal((await call('sf_measure', { selector: 'h1' })).viewport.width, 800, 'a resize in a window holds on the page under it');
});

test('a window that opened with a size of its own keeps it, and a resize in it holds on the page under it', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const size = async () => { const { viewport: v } = await call('sf_measure', { selector: 'h1' }); return [v.width, v.height]; };
  await call('sf_viewport', { width: 640, height: 500 });
  await call('sf_click', { name: 'Open sized' });
  assert.deepEqual(await size(), [500, 400]);
  assert.deepEqual((await call('sf_viewport', { width: 800 })).viewport, { width: 800, height: 400 });
  await call('sf_click', { name: 'Close me' });
  assert.deepEqual(await size(), [800, 500], 'the page under it keeps its height');
});

test('a layout check in a window with its own size is one per size of that window; a wait that passes there clears the first page\'s', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_scenario', { plan: [{ title: 'Wait', kind: 'positive' }, { title: 'Layout', kind: 'positive' }], start: 'Wait' });
  assert.equal((await call('sf_wait', { text: 'Second', exact: true, timeoutMs: 300 })).code, 'TIMEOUT');
  await call('sf_click', { name: 'Open sized' });
  assert.equal((await call('sf_wait', { text: 'Second', exact: true, timeoutMs: 5_000 })).code, undefined);
  const waited = await call('sf_scenario', { end: 'Wait', result: 'PASS', start: 'Layout' });
  assert.equal(waited.verdict, 'PASS', JSON.stringify(waited.checks));
  const wide = () => call('sf_measure', { selector: 'h1', expect: { path: 'viewport.width', value: 800 } });
  assert.equal((await wide()).code, 'MEASURE_MISMATCH');
  await call('sf_viewport', { width: 800 });
  assert.equal((await wide()).code, undefined);
  const { verdict, checks } = await call('sf_scenario', { end: 'Layout', result: 'PASS' });
  assert.deepEqual([verdict, checks.map((c) => c.viewport)], ['FAIL', [{ width: 500, height: 400 }, { width: 800, height: 400 }]]);
});

test('a wait in a window that sf_viewport resized does not clear its fail from before, at the first page\'s size or another', { timeout: 60_000 }, async (t) => {
  // A resize also reaches the page under it, so only one with no height leaves the two at different sizes.
  const first = { width: 640, height: 500 };
  for (const [resized, verdict, viewport] of [[null, 'PASS', first], [first, 'FAIL', { ...first, popup: true }], [{ width: 700 }, 'FAIL', { width: 700, height: 400, popup: true }]]) {
    const call = await server(t);
    await call('sf_viewport', first);
    await call('sf_scenario', { plan: [{ title: 'Wait', kind: 'positive' }], start: 'Wait' });
    await call('sf_click', { name: 'Open sized' });
    assert.equal((await call('sf_wait', { text: 'Third', exact: true, timeoutMs: 300 })).code, 'TIMEOUT');
    await call('sf_click', { role: 'link', name: 'On to third' });
    if (resized) await call('sf_viewport', resized);
    assert.equal((await call('sf_wait', { text: 'Third', exact: true, timeoutMs: 5_000 })).code, undefined);
    const ended = await call('sf_scenario', { end: 'Wait', result: 'PASS' });
    assert.equal(ended.verdict, verdict, JSON.stringify(ended.checks));
    assert.deepEqual(ended.checks.at(-1).viewport, viewport);
  }
});

test('a resize leaves a window under the front one its own size', async () => {
  const page = (width) => { const p = { size: { width, height: 400 }, isClosed: () => false, viewportSize: () => p.size, setViewportSize: async (size) => { p.size = size; } }; return p; };
  const s = { windows: [page(1000), page(500), page(1000)] };
  s.page = s.windows[2];
  await window.resize(s, { width: 800 });
  assert.deepEqual(s.windows.map((p) => p.size.width), [800, 500, 800]);
});

test('the size a route sets on its first page is that page\'s, never a popup\'s', () => {
  const page = (width) => ({ isClosed: () => false, viewportSize: () => ({ width, height: 400 }) });
  const s = { windows: [page(1000), page(600)] };
  s.page = s.windows[1];
  assert.equal(session.viewportOf(s).width, 1000);
});

test('a prompt with no answer gets Cancel and is reported, late ones by the next call', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  assert.deepEqual((await call('sf_click', { name: 'Ask confirm' })).prompts, [{ type: 'confirm', message: 'Delete it?', answer: 'Cancel' }]);
  assert.deepEqual((await call('sf_click', { name: 'Ask alert' })).prompts, [{ type: 'alert', message: 'Noted', answer: 'OK' }]);
  assert.equal((await call('sf_click', { name: 'Ask late' })).prompts, undefined);
  assert.equal((await call('sf_wait', { text: 'late false', timeoutMs: 4_000 })).prompts?.[0].message, 'Still there?');
});

test('sf_click answers a prompt, and a text never presses OK on a confirm', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_click', { name: 'Ask confirm', answer: true });
  assert.match((await call('sf_page_snapshot')).snapshot, /confirm true/);
  await call('sf_click', { name: 'Ask prompt', answer: 'Mine' });
  assert.match((await call('sf_page_snapshot')).snapshot, /prompt Mine/);
  await call('sf_click', { name: 'Ask prompt', answer: true });
  assert.match((await call('sf_page_snapshot')).snapshot, /prompt Draft/);
  await call('sf_click', { name: 'Ask confirm', answer: 'no' });
  assert.match((await call('sf_page_snapshot')).snapshot, /confirm false/);
  const box = await call('sf_click', { role: 'checkbox', name: 'Agree', answer: true });
  assert.match((await call('sf_page_snapshot')).snapshot, /agree true/, `a checkbox under the box its label draws: ${JSON.stringify(box)}`);
  assert.equal((await call('sf_click', { role: 'link', name: 'Open second', answer: true })).code, 'NO_PROMPT');
});

test('leave the page: a tool that opens a page leaves and says so, a click can stay', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_click', { name: 'Guard' });
  const stay = await call('sf_click', { role: 'link', name: 'Go third', answer: false });
  assert.deepEqual(stay.prompts?.map((p) => [p.type, p.answer]), [['beforeunload', 'Stay']], JSON.stringify(stay));
  assert.equal(await heading(call), 'First');
  const left = await call('sf_open_tab', { tab: 'First' });
  assert.deepEqual(left.prompts?.map((p) => p.answer), ['Leave'], JSON.stringify(left));
});

test('a route reports the window and the prompts of each step', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const r = await call('sf_run_route', { steps: [{ tool: 'sf_open_tab', args: { tab: 'First' } }, { tool: 'sf_click', args: { name: 'Ask confirm' } },
    { tool: 'sf_click', args: { role: 'link', name: 'Open second' } }, { tool: 'sf_wait', args: { text: 'Close soon' } }] });
  assert.deepEqual([r.steps?.[1].prompts?.[0].answer, r.steps?.[2].window?.title], ['Cancel', 'Second title'], JSON.stringify(r));
  const all = await call('sf_run_route', { steps: [{ tool: 'sf_open_tab', args: { tab: 'First' } }, { tool: 'sf_click', args: { name: 'Open two' } }, { tool: 'sf_open_tab', args: { tab: 'First' } },
    { tool: 'sf_click', args: { role: 'link', name: 'Open file' } }, { tool: 'sf_wait', args: { text: 'First' } }] });
  assert.deepEqual([all.steps?.[1].windowsUnder?.length, all.steps?.[2].windowClosed?.length, all.steps?.[2].front, all.steps?.[3].downloaded], [1, 2, 'http://org.test/lightning/n/First', ['a.txt']], JSON.stringify(all));
});

test('a form under a window is not saved or cancelled from the window, and is there again after it', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_edit_record', { recordId: '001000000000001' });
  await call('sf_click', { role: 'link', name: 'Open second' });
  const r = await call('sf_cancel');
  assert.deepEqual([r.code, r.evidence?.formUrl], ['NO_FORM', 'http://org.test/lightning/n/First'], JSON.stringify(r));
  await call('sf_click', { name: 'Close me' });
  assert.equal((await call('sf_cancel')).ok, true);
  assert.match((await call('sf_page_snapshot')).snapshot, /cancelled/, 'on the form\'s own page');
});

test('a window that does not answer holds no call: not a wait of 0, and not a tool that drives no page', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_click', { name: 'Open busy' });
  await new Promise((r) => { setTimeout(r, 700); });
  const [, none] = await timed(() => call('sf_combinations'));
  assert.ok(none < 250, `sf_combinations took ${none} ms`);
  const [r, ms] = await timed(() => call('sf_modal', { action: 'snapshot', timeoutMs: 0 }));
  assert.ok(ms < 3_000, `sf_modal took ${ms} ms: ${JSON.stringify(r)}`);
  await call('sf_open_tab', { tab: 'First' });
  const [stuck, late] = await timed(() => call('sf_click', { role: 'link', name: 'Open stuck' }));
  assert.ok(late < 8_000 && stuck.window?.url === 'http://org.test/stuck', `${late} ms ${JSON.stringify(stuck)}`);
});

test('an empty window is given up early and is not the page until its opener fills it', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const [r, ms] = await timed(() => call('sf_click', { name: 'Open empty' }));
  assert.deepEqual([r.ok, r.window], [true, undefined], JSON.stringify(r));
  assert.ok(ms < 4_500, `the click took ${ms} ms`);
  assert.equal(await heading(call), 'First');
  await new Promise((ok) => { setTimeout(ok, 4_000); });
  assert.equal((await call('sf_page_snapshot')).window?.title, 'Third title');
});

test('a window whose server is slow is not waited for past 5 s, and a later call finds it', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const [r, ms] = await timed(() => call('sf_click', { name: 'Open slow' }));
  assert.ok(ms > 4_000 && ms < 6_500 && !r.window && r.windowPending === true, `${ms} ms ${JSON.stringify(r)}`);
  const [again, next] = await timed(() => call('sf_page_snapshot'));
  assert.ok(next < 1_000 && !again.windowPending, `the next call waited or said it again: ${next} ms`);
  await new Promise((ok) => { setTimeout(ok, 3_000); });
  assert.equal((await call('sf_page_snapshot')).window?.title, 'Slow title');
  await call('sf_open_tab', { tab: 'First' });
  await call('sf_click', { name: 'Open slow' });
  assert.deepEqual((await call('sf_open_tab', { tab: 'First' })).windowClosed, ['a window that had not loaded yet']);
  await new Promise((ok) => { setTimeout(ok, 3_500); });
  assert.equal(await heading(call), 'First', 'a tool that opens a page closes a window still to show too');
});

test('the wait for a window counts inside the timeout the caller gave', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_click', { name: 'Open slow late' });
  await new Promise((ok) => { setTimeout(ok, 500); });
  const [r, ms] = await timed(() => call('sf_modal', { action: 'snapshot', timeoutMs: 700 }));
  assert.ok(ms < 1_200, `${ms} ms ${JSON.stringify(r)}`);
});

test('sf_wait looks on the page it was asked about and in a window that opened, and says where', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_click', { name: 'Export' });
  const here = await call('sf_wait', { text: 'Export done', timeoutMs: 6_000 });
  assert.deepEqual([here.ok, here.on, here.window?.title], [true, 'http://org.test/lightning/n/First', 'Second title'], JSON.stringify(here));
  await call('sf_open_tab', { tab: 'First' });
  await call('sf_click', { name: 'Export' });
  await new Promise((ok) => { setTimeout(ok, 1_300); }); // the window shows before the wait is called
  const [after, ms] = await timed(() => call('sf_wait', { text: 'Export done', timeoutMs: 6_000 }));
  assert.equal(after.on, 'http://org.test/lightning/n/First', JSON.stringify(after));
  assert.ok(ms < 3_000, `${ms} ms`);
  await call('sf_open_tab', { tab: 'First' });
  await call('sf_click', { name: 'Open slow' });
  const there = await call('sf_wait', { any: [{ text: 'no such text' }, { text: 'Slow page' }], timeoutMs: 8_000 });
  assert.deepEqual([there.matched?.index, there.on], [1, 'http://org.test/slow'], JSON.stringify(there));
  await call('sf_open_tab', { tab: 'First' });
  await call('sf_click', { name: 'Export' });
  await new Promise((ok) => { setTimeout(ok, 1_300); });
  assert.equal((await call('sf_wait', { text: 'Close me', timeoutMs: 0 })).on, 'http://org.test/second', 'one look looks in the window too');
  await call('sf_open_tab', { tab: 'First' });
  await call('sf_click', { name: 'Open late' });
  const [never, spent] = await timed(() => call('sf_wait', { text: 'never there', timeoutMs: 3_000 }));
  assert.ok(never.code === 'TIMEOUT' && spent < 4_300, `the window's part ends with the wait: ${spent} ms ${JSON.stringify(never)}`);
});

test('sf_wait with stays looks on the page it was asked about, not in a window that opens', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_click', { name: 'Export' });
  const other = await call('sf_wait', { text: 'Close me', stays: true, timeoutMs: 7_000 }); // the window shows it by 2 s, and on to 5 s
  assert.equal(other.code, 'TIMEOUT', JSON.stringify(other));
  await call('sf_open_tab', { tab: 'First' });
  const here = await call('sf_wait', { text: 'First', stays: true });
  assert.deepEqual([here.code, here.on], [undefined, undefined], `control: a text of this page ${JSON.stringify(here)}`);
});

test('the last look of a window counts when the wait on the first page has just ended', async () => {
  const page = (url) => ({ url: () => url, isClosed: () => false, evaluate: async () => true });
  const [first, second] = [page('first'), page('second')];
  const run = async (p) => { if (p === first) throw new Error('TIMEOUT'); await new Promise((ok) => { setTimeout(ok, 200); }); return {}; };
  assert.equal((await window.watching({ page: first, arriving: [{ page: second, at: Date.now() }] }, run)).on, 'second');
});

test('a click whose window closed before its press is an error, not ok', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_click', { role: 'link', name: 'Open second' });
  await call('sf_click', { name: 'Close later' });
  const r = await call('sf_click', { name: 'Submit order' }); // disabled, so no press is sent
  assert.deepEqual([r.code, r.evidence?.windowClosed, /do it again if/.test(r.message)], ['WINDOW_CLOSED', ['http://org.test/second'], true], JSON.stringify(r));
  await call('sf_click', { role: 'link', name: 'Open second' });
  const fill = await call('sf_fill', { name: 'Box', value: 'x' }); // the typing closes it
  assert.deepEqual([fill.code, /look at what it did/.test(fill.message)], ['WINDOW_CLOSED', true], JSON.stringify(fill));
});

test('an error of a tool that closed the window itself keeps its own code', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const recordId = '001000000000001';
  await call('sf_click', { recordId, role: 'link', name: 'Open second' });
  const r = await call('sf_click', { recordId, name: 'Quiet soon' }); // disabled, on the record under the window
  assert.deepEqual([r.code, r.evidence?.windowClosed], ['CONTROL_DISABLED', ['http://org.test/second']], JSON.stringify(r));
  for (const [id, message] of [['closes it', /has been closed/], ['has a bug', /a bug/]]) {
    await call('sf_click', { recordId, role: 'link', name: 'Open second' });
    const own = await call('sf_actions', { recordId: id });
    assert.deepEqual([own.code === 'WINDOW_CLOSED', message.test(own.message)], [false, true], JSON.stringify(own));
  }
});

test('a window that hangs holds a wait 1 s past its end at most', async () => {
  const page = (url) => ({ url: () => url, isClosed: () => false, evaluate: async () => true });
  const [first, second] = [page('first'), page('second')];
  const run = (p) => (p === first ? new Promise((ok, no) => { setTimeout(no, 200, new Error('TIMEOUT')); }) : new Promise(() => {}));
  const waited = window.watching({ page: first, arriving: [{ page: second, at: Date.now() }] }, run).catch((e) => e.message);
  assert.equal(await Promise.race([waited, new Promise((ok) => { setTimeout(ok, 2_500, 'still waiting'); })]), 'TIMEOUT');
});

test('a slow window goes in under one that opened after it, and is not said to be in front', async () => {
  const page = (url, says) => ({ url: () => url, isClosed: () => false, title: async () => url, evaluate: async (fn) => !/window\.closed/.test(fn) && says(), viewportSize: () => null });
  let ready;
  const [first, slow, quick] = [page('first', () => false), page('slow', () => ready), page('quick', () => true)];
  slow.url = () => (ready ? 'slow' : '');
  const s = { windows: [first], page: first, opening: new Map(), arriving: [{ page: slow, n: 1, at: Date.now() - 6_000 }, { page: quick, n: 2, at: Date.now() }], opened: [], left: [], files: [], prompts: [] };
  await window.settle(s);
  assert.deepEqual([s.page, await window.take(s)], [quick, { window: { url: 'quick', title: 'quick' }, windowPending: true }]);
  ready = true;
  await window.settle(s);
  assert.deepEqual([s.page, await window.take(s)], [quick, { windowsUnder: [{ url: 'slow', title: 'slow' }] }]);
});

test('a window Playwright never names does not take the place of the next one', async () => {
  const heard = {};
  const s = { page: { on: () => {}, viewportSize: () => null }, context: { pages: () => [], on: (name, run) => { (heard[name] ??= []).push(run); } }, browser: { newBrowserCDPSession: async () => ({ on: (name, run) => { heard[name] = run; }, send: async () => {} }) } };
  await window.track(s);
  s.opening.set('another person\'s', Date.now() - 6_000);
  assert.equal((await window.take(s)).windowPending, undefined);
  heard['Target.targetCreated']({ targetInfo: { type: 'page', targetId: 'ours' } });
  assert.equal((await window.take(s)).windowPending, true, 'Chrome made it, and Playwright names it later');
  for (const run of heard.page) run({ on: () => {}, once: () => {} });
  assert.deepEqual([...s.opening.keys()], []);
});

test('a scenario that ends after its window closed itself is judged on the page in front', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const recordId = '001000000000001';
  await call('sf_start', { org: 'stub', saveRoutes: true });
  await call('sf_scenario', { plan: ['Opens', 'Goes on'].map((title) => ({ title, kind: 'positive' })) });
  await call('sf_scenario', { start: 'Opens' });
  await call('sf_open_record', { recordId });
  await call('sf_click', { role: 'link', name: 'Open second' });
  await call('sf_click', { name: 'Close soon' });
  await new Promise((r) => { setTimeout(r, 900); });
  await call('sf_scenario', { end: 'Opens', result: 'PASS' });
  await call('sf_scenario', { start: 'Goes on' });
  await call('sf_measure', { selector: 'h1', expect: { path: 'count', value: 1 } });
  const { route } = await call('sf_scenario', { end: 'Goes on', result: 'PASS' });
  assert.notEqual(route?.reason ?? 'none', 'NO_ENTRY', JSON.stringify(route)); // the record page is still its entry
  assert.ok(route, 'a route was tried');
});

test('a wait in a dialog that had not opened yet, and passed when sent again, is saved with the time the page had', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const catalogue = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-window-')), 'routes.json');
  await call('sf_start', { org: 'stub', saveRoutes: true, catalogue });
  await call('sf_scenario', { plan: [{ title: 'Late', kind: 'positive' }] });
  await call('sf_scenario', { start: 'Late' });
  await call('sf_open_tab', { tab: 'First' });
  await call('sf_click', { name: 'Late dialog' });
  const wait = (timeoutMs) => call('sf_wait', { text: 'Go late', inModal: true, timeoutMs });
  assert.equal((await wait(500)).code, 'NO_DIALOG');
  const met = await wait(5_000);
  assert.deepEqual([met.code, met.found], [undefined, 'Go late'], JSON.stringify(met));
  const end = await call('sf_scenario', { end: 'Late', result: 'PASS' });
  assert.equal(end.route?.saved, true, JSON.stringify(end));
  const { combinations, candidates } = JSON.parse(fs.readFileSync(catalogue, 'utf8'));
  const ms = [...combinations, ...candidates][0].route.find((x) => x.tool === 'sf_wait').args.timeoutMs;
  assert.ok(ms >= 5_500, `the first wait's time counts: ${ms}`);
});

test('a click or a key that closed its own window is ok, and one sent to a closed window is not', { timeout: 30_000 }, async (t) => {
  const browser = await chromium.launch({ channel: session.browserChannel(), headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = async () => { const p = await context.newPage(); await p.setContent('<button>Go</button>'); return p; };
  const gone = (log) => async function closes() { await (this.page?.() ?? shown).close(); throw new Error(`Target page, context or browser has been closed\nCall log:\n${log}`); };
  let shown = await page();
  const pressing = t.mock.method(Object.getPrototypeOf(shown.locator('a')), 'click', gone('  -   performing click action'));
  assert.ok(await act.click(shown, { name: 'Go' }));
  pressing.mock.restore();
  shown = await page();
  t.mock.method(shown.keyboard, 'press', gone(''));
  assert.ok(await act.press(shown, { key: 'Enter' }));
  await assert.rejects(act.press(shown, { key: 'Enter' }), /has been closed/);
  assert.equal(await act.waitFor(await page(), { text: 'never there', timeout: 60_000, stop: () => true }), undefined, 'a wait another page ended');
});

test('an answer is for the prompts from its press on, all of them, and not for an older one', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_click', { name: 'Enable' });
  await call('sf_click', { name: 'Ask old' });
  const r = await call('sf_click', { name: 'Delete soon', answer: true }); // it waits to be enabled while the old prompt shows
  assert.deepEqual(r.prompts?.map((p) => [p.message, p.answer]), [['Old question?', 'Cancel'], ['Delete all?', 'OK']], JSON.stringify(r));
  const twice = await call('sf_click', { name: 'Ask twice', answer: true });
  assert.deepEqual(twice.prompts?.map((p) => p.answer), ['OK', 'OK'], JSON.stringify(twice));
  assert.equal((await call('sf_click', { name: 'Ask confirm' })).prompts?.[0].answer, 'Cancel', 'the answer ends with its call');
  await call('sf_click', { name: 'Enable' });
  await call('sf_click', { name: 'Ask old' });
  const none = await call('sf_click', { name: 'Quiet soon', answer: true }); // its own press raises none
  assert.equal(none.code, 'NO_PROMPT', JSON.stringify(none));
});

test('a prompt whose answer did not arrive is not said to be answered', async () => {
  const heard = {};
  const s = { page: { on: () => {}, viewportSize: () => null }, context: { pages: () => [], on: (name, run) => { heard[name] = run; } }, browser: { newBrowserCDPSession: async () => ({ on: () => {}, send: async () => {} }) } };
  await window.track(s);
  s.answer = 'Mine';
  await heard.dialog({ type: () => 'prompt', message: () => 'Name it', defaultValue: () => 'Draft', accept: async () => { throw new Error('closed'); } });
  assert.deepEqual((await window.take(s)).prompts, [{ type: 'prompt', message: 'Name it', default: 'Draft', answer: 'none: its page closed first' }]);
});

test('a tool that names the record under a window goes back to it and does not reload it', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const recordId = '001000000000001';
  await call('sf_click', { recordId, name: 'Ask alert' }); // opens the record, and writes on it
  await call('sf_click', { recordId, role: 'link', name: 'Open second' });
  const r = await call('sf_wait', { recordId, text: 'noted', timeoutMs: 1_000 }); // a reload would lose it
  assert.deepEqual([r.code, r.found, r.windowClosed], [undefined, 'noted', ['http://org.test/second']], JSON.stringify(r));
  await call('sf_click', { recordId, role: 'link', name: 'Open second' });
  assert.equal((await call('sf_click', { recordId: '001000000000002', name: 'Ask alert' })).ok, true, 'another record opens on the first page');
});

test('sf_launch_action goes on in the window its action opens, and only then says navigated', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const launch = (apiName) => call('sf_launch_action', { recordId: '001000000000001', apiName });
  const [print, ms] = await timed(() => launch('Print'));
  assert.ok(ms < 12_000, `the window ends the wait for a dialog: ${ms} ms`);
  assert.deepEqual([print.navigated, print.url], [true, 'http://org.test/second'], JSON.stringify(print));
  const file = await launch('Export');
  assert.deepEqual([file.navigated, file.toasts, file.downloaded], [undefined, undefined, ['a.txt']], JSON.stringify(file));
  assert.match(JSON.stringify(await launch('Both')), /button.*Go/, 'a dialog that draws after a window opened');
  const slow = await launch('Slow');
  assert.deepEqual([slow.windowPending, slow.navigated, slow.toasts], [true, undefined, undefined], JSON.stringify(slow));
  await call('sf_click', { name: 'Open late' }); // its window comes while the launch opens the record
  const quick = await launch('Quick');
  assert.match(JSON.stringify(quick), /button.*Go/, 'its dialog');
});

test('an error keeps its own evidence beside the window facts, and sf_end tells what no result told', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_click', { recordId: '001000000000001', role: 'link', name: 'Open second' });
  const r = await call('sf_lwc_read', { recordId: '001000000000001', lwcApiName: 'orderLine' }); // it closes the window, then finds no component
  assert.deepEqual([r.evidence?.page, r.evidence?.front], ['Order_Record_Page', 'http://org.test/lightning/r/Account/001000000000001/view'], JSON.stringify(r));
  await call('sf_open_tab', { tab: 'First' });
  await call('sf_click', { name: 'Ask late' });
  await new Promise((ok) => { setTimeout(ok, 1_200); });
  assert.deepEqual((await call('sf_end')).prompts?.map((p) => p.message), ['Still there?']);
  await call('sf_start', { org: 'stub', saveRoutes: false });
  await call('sf_open_tab', { tab: 'First' });
  await call('sf_click', { name: 'Close all' });
  await new Promise((ok) => { setTimeout(ok, 900); });
  const gone = await call('sf_end');
  assert.deepEqual([gone.windowClosed, gone.front], [['http://org.test/lightning/n/First'], undefined], JSON.stringify(gone));
});

test('an end of a session leaves the browser that a start beside it opened', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_click', { name: 'Open busy' });
  await new Promise((r) => { setTimeout(r, 700); });
  const [, started] = await Promise.all([call('sf_end'), call('sf_start', { org: 'stub', saveRoutes: false })]);
  assert.equal(started.code, undefined, JSON.stringify(started));
  assert.equal((await call('sf_open_tab', { tab: 'First' })).code, undefined);
});

test('a window with a leave prompt that does not answer is closed by force, and one that closed already is no error', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  await call('sf_click', { name: 'Open hang' });
  await call('sf_click', { role: 'heading', name: 'Hang' }); // Chrome asks only after the user touched the page
  await new Promise((r) => { setTimeout(r, 1_000); });
  const r = await Promise.race([timed(() => call('sf_open_tab', { tab: 'First' })), new Promise((ok) => { setTimeout(ok, 20_000, [{ code: 'still waiting' }]); })]);
  assert.deepEqual([r[0].code, r[0].windowClosed, r[1] < 8_000], [undefined, ['http://org.test/hang'], true], `${r[1]} ms ${JSON.stringify(r[0])}`);
  const closed = (after) => { const p = { isClosed: () => after || p.done, waitForEvent: async () => {}, close: async () => { p.done = true; throw new Error('Target page, context or browser has been closed'); } }; return p; };
  await window.leave({}, closed(true));
  await window.leave({}, closed(false)); // it closed while this asked
});

test('a tool that opens a page lets the file of an empty tab arrive before it closes the tab', async () => {
  let here;
  const page = (url) => { const p = { closed: false, url: () => url, isClosed: () => p.closed, close: async () => { p.closed = true; } }; return p; };
  const [first, tab] = [page('first'), page('about:blank')];
  const s = { windows: [first], page: first, arriving: [{ page: tab, download: { path: () => new Promise((ok) => { here = ok; }) } }], left: [] };
  await window.home(s);
  assert.deepEqual([tab.closed, s.left], [false, []]);
  here();
  await new Promise((ok) => { setTimeout(ok, 20); });
  assert.equal(tab.closed, true);
});

test('a click for a download closes the empty tab the file came through, tracked or not', { timeout: 30_000 }, async (t) => {
  const browser = await chromium.launch({ channel: session.browserChannel(), headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.route('**/*', (r) => (/file/.test(r.request().url()) ? r.fulfill({ body: 'x', headers: { 'content-disposition': 'attachment; filename="a.txt"' } })
    : r.fulfill({ contentType: 'text/html', body: `<button onclick="const f = window.open(''); setTimeout(() => { f.location = '/file'; }, 100)">Blank file</button>` })));
  const page = await context.newPage();
  await page.goto('http://org.test/');
  assert.equal((await act.click(page, { name: 'Blank file', download: true })).download.name, 'a.txt');
  assert.equal(context.pages().length, 1);
});

// A first page and a window over it, which record what is asked of them; every read of the first answers body.
function two(body = {}) {
  const page = (url) => {
    const p = { asked: [], closed: false, url: () => url, isClosed: () => p.closed, close: async () => { p.closed = true; }, waitForEvent: async () => {} };
    const no = (what) => async () => { p.asked.push(what); throw new Error(`${url}: ${what}`); };
    return Object.assign(p, { goto: no('goto'), evaluate: async () => { p.asked.push('evaluate'); return { status: 200, text: JSON.stringify(body) }; }, waitForFunction: no('waitForFunction'), locator: () => { throw new Error(`${url}: locator`); } });
  };
  const s = { windows: [page('first'), page('second')], arriving: [], left: [], origin: 'https://x', instanceUrl: 'https://x', apiVersion: '60.0' };
  s.page = s.windows[1];
  return { s, first: s.windows[0], second: s.windows[1] };
}

test('each tool that opens a page opens it on the first window and closes the one over it', async (t) => {
  const apps = { apps: [{ appId: '02u', label: 'Sales', developerName: 'Sales', type: 'Lightning' }], records: [], fields: {}, navItems: [] };
  t.mock.method(api, 'call', async () => apps);
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, text: async () => '<enableAdminLoginAsAnyUser>true</enableAdminLoginAsAnyUser>' }));
  const opens = { openRecord: (s) => nav.openRecord(s, '001000000000001'), openList: (s) => nav.openList(s, 'Account', 'All'), openTab: (s) => nav.openTab(s, 'First'),
    openApp: (s) => session.openApp(s, 'Sales'), loginAs: (s) => session.loginAs(s, '005000000000001'), search: (s) => nav.search(s, 'x') };
  for (const [name, open] of Object.entries(opens)) {
    const { s, first, second } = two();
    await open(s).catch(() => {}); // the first page opens nothing here
    assert.deepEqual([second.closed, s.page === first, second.asked.filter((x) => x === 'goto')], [true, true, []], name);
    assert.ok(name === 'search' ? first.asked.includes('evaluate') : first.asked.includes('goto'), `${name}: ${first.asked}`);
  }
});

test('the user, the app and the API as the user are read on the first window, whatever covers it', async (t) => {
  const reads = { call: (s) => api.call(s, '/ui-api/apps'), whoAmI: (s) => session.whoAmI(s), currentApp: (s) => session.currentApp(s, []) };
  for (const [name, read] of Object.entries(reads)) {
    const { s, first, second } = two();
    await read(s).catch(() => {});
    assert.deepEqual([first.asked.includes('evaluate'), second.asked], [true, []], name);
  }
});

test('a list step in a window leaves the console page under it held to the list it opened last', async () => {
  const page = (born) => ({ on: () => {}, evaluate: async () => ({ born, reload: false }) });
  const [console_, over] = [page(1), page(2)];
  const s = { page: console_ };
  await nav.hold(s, { title: 'Accounts All' });
  s.page = over;
  assert.equal(await nav.held(s), null, 'the window shows no panel');
  s.page = console_;
  assert.equal((await nav.held(s))?.title, 'Accounts All');
});

test('an Apex call in a window is heard', { timeout: 30_000 }, async (t) => {
  const heard = [];
  const context = { on: (name) => heard.push(name), off: () => heard.pop() };
  const rec = apex.record({ context, page: { on: () => assert.fail('the page hears its own requests only') } });
  assert.deepEqual(heard, ['requestfinished']);
  rec.stop();
  assert.deepEqual(heard, []);
});

test('a page opens though the one before it is still reloading', { timeout: 60_000 }, async (t) => {
  const browser = await chromium.launch({ channel: session.browserChannel(), headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  let asked = 0;
  await context.route('**/*', async (r) => {
    const { pathname } = new URL(r.request().url());
    if (pathname === '/next') { asked += 1; await new Promise((ok) => { setTimeout(ok, 500); }); }
    await r.fulfill({ contentType: 'text/html', body: `<h1>${pathname}</h1>` }).catch(() => {}); // a cancelled one takes no answer
  });
  const page = await context.newPage();
  await page.goto('http://org.test/first');
  await page.evaluate(() => { setTimeout(() => window.location.reload(), 150); });
  await window.visit({ page }, 'http://org.test/next');
  assert.equal(await page.locator('h1').innerText(), '/next');
  assert.equal(asked, 2, 'the reload cancelled the first try');
});

test('a load that is cancelled every time ends coded, and any other failure at once', async () => {
  let tries = 0;
  const failing = (message) => ({ page: { url: () => 'http://org.test/now', waitForLoadState: async () => {}, goto: async () => { tries += 1; throw new Error(message); } } });
  await assert.rejects(window.visit(failing('page.goto: net::ERR_ABORTED at x'), 'x'), (e) => e.code === 'PAGE_NOT_OPENED' && e.evidence.url === 'http://org.test/now' && /or the address gives no page/.test(e.message));
  assert.equal(tries, 3);
  await assert.rejects(window.visit(failing('page.goto: net::ERR_NAME_NOT_RESOLVED at x'), 'x'), /NAME_NOT_RESOLVED/);
  assert.equal(tries, 4);
});

test('a tab whose page opens a dialog on load answers with that dialog', { timeout: 60_000 }, async (t) => {
  const call = await server(t);
  const r = await call('sf_open_tab', { tab: 'Greets' });
  assert.match(r.snapshot ?? JSON.stringify(r), /dialog "New Order":\n\s*- button "Save"/);
  assert.match((await call('sf_open_tab', { tab: 'First' })).snapshot, /^- main:/, 'a page with no dialog is still its main area');
});
