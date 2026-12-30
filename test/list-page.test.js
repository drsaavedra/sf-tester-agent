'use strict';

// sf_open_list and sf_list on a local page shaped like Lightning's list page, with the UI API stubbed, no org: the
// guards whose red needs a page the fixture org does not give.

const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../src/api');
const nav = require('../src/nav');
const { localPage } = require('./helpers');

const ORIGIN = 'https://x.lightning.force.com';
const ID = 'a03000000000001AAA';
const INFO = { label: 'All', listReference: { listViewApiName: 'All', id: '00B000000000001AAA' }, displayColumns: [{ label: 'Kind', fieldApiName: 'Kind__c' }], orderedByInfo: [] };

// A session on a page that serves body at any URL of the fake origin (a script in it runs).
async function page(t, body) {
  const p = await localPage(t);
  await p.route(`${ORIGIN}/**`, (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>${body}</body></html>` }));
  return { page: p, origin: ORIGIN };
}
// api.call answers answer for this test (src/ reads it off the module).
const REAL = api.call;
const stub = (t, answer = async () => INFO) => { api.call = answer; t.after(() => { api.call = REAL; }); };
const STATUS = '<div role="status" aria-label="All">1 item</div>';
const SPLIT_PANE = `<table role="grid" aria-label="${nav.SPLIT}"><tr><th role="rowheader"><a href="/lightning/r/${ID}/view">probe one</a></th></tr></table>`;
const KANBAN = '<h2>Fruit (1)</h2><ul><li>probe one</li></ul>';
const list = require('../src/list');
const act = require('../src/act');
const window = require('../src/window');
const c = { s: {}, objectApiName: 'SfUiProbe__c' }; // confirmField reads only api.call

test('sf_open_list opens a list shown as Split View or as Kanban, and refuses one whose URL names another list', { timeout: 30_000 }, async (t) => {
  stub(t);
  const s = await page(t, `<div role="main">${STATUS}<h3>No record selected</h3></div>${SPLIT_PANE}`);
  const pane = await nav.openList(s, 'SfUiProbe__c', 'All', { timeout: 2_000 });
  assert.equal(await pane.getAttribute('aria-label'), nav.SPLIT, 'the split pane is what the list shows');

  const late = await page(t, `<div role="main">${STATUS}<h3>No record selected</h3></div><script>setTimeout(() => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(SPLIT_PANE)}), 800)</script>`);
  assert.equal(await (await nav.openList(late, 'SfUiProbe__c', 'All', { timeout: 5_000 })).getAttribute('aria-label'), nav.SPLIT, 'a pane that renders after its heading is waited for');

  const none = await page(t, `<div role="main">${STATUS}<h3>No record selected</h3></div>`);
  assert.match((await nav.openList(none, 'SfUiProbe__c', 'All', { timeout: 1_000 })).warning, /list pane did not render/, 'main, and says so');

  // An object home (no list view named) in Split View: the same pane, and the same warning.
  assert.equal(await (await nav.openList(late, 'SfUiProbe__c', undefined, { timeout: 5_000 })).getAttribute('aria-label'), nav.SPLIT, 'a home shown as Split View');
  assert.match((await nav.openList(none, 'SfUiProbe__c', undefined, { timeout: 1_000 })).warning ?? '', /list pane did not render/, 'a home with no pane says so');

  const k = await page(t, `<div role="main">${STATUS}${KANBAN}</div>`);
  assert.equal(await (await nav.openList(k, 'SfUiProbe__c', 'All', { timeout: 2_000 })).getAttribute('role'), 'main');

  const other = await page(t, `<script>history.replaceState(null, '', '?filterName=Recent')</script><div role="main">${STATUS}${KANBAN}</div>`);
  await assert.rejects(nav.openList(other, 'SfUiProbe__c', 'All', { timeout: 2_000 }), (e) => e.code === 'LIST_UNAVAILABLE' && e.evidence.display === 'Kanban');
});

// Two split panes match (one 0x0, so hidden to Playwright but still a grid): the shown one is the list, not a strict-mode error.
test('sf_open_list with two split panes opens the shown one, no org', { timeout: 30_000 }, async (t) => {
  stub(t);
  const hidden = SPLIT_PANE.replace('<table', '<table style="display:block;width:0;height:0;overflow:hidden"').replace('probe one', 'probe hidden');
  const s = await page(t, `<div role="main">${STATUS}<h3>No record selected</h3></div>${hidden}${SPLIT_PANE}`);
  const pane = await nav.openList(s, 'SfUiProbe__c', 'All', { timeout: 2_000 });
  assert.equal(pane.warning, undefined);
  assert.equal(await pane.textContent(), 'probe one', 'the shown pane');
});

// list-info gives a label HTML-escaped (Today&#39;s Agenda, measured on sfui-s4-map); the page shows it plain.
test('sf_open_list and an sf_list action read a list label with an apostrophe as the page shows it', { timeout: 30_000 }, async (t) => {
  stub(t, async () => ({ ...INFO, label: 'Today&#39;s Agenda', listReference: { listViewApiName: 'TodaysAgenda' } }));
  const s = await page(t, `<div role="main"><div role="status" aria-label="Today's Agenda">1 item</div><table role="grid" aria-label="Today's Agenda"><tr><td>x</td></tr></table></div>`);
  assert.equal(await (await nav.openList(s, 'Event', 'TodaysAgenda', { timeout: 2_000 })).getAttribute('role'), 'main');
  const c = await list.context(s);
  assert.equal(c.info.label, "Today's Agenda");
  assert.equal(await c.status.count(), 1);
});

test('edit confirms a number by its value and an empty cell as no value, and a value not held still fails', { timeout: 30_000 }, async (t) => {
  let field;
  stub(t, async () => ({ fields: { Count__c: field } }));
  field = { value: 8, displayValue: null };
  await list.confirmField(c, ID, 'Count__c', '08', 500);
  await list.confirmField(c, ID, 'Count__c', '8.0', 500);
  await assert.rejects(list.confirmField(c, ID, 'Count__c', '9', 500), { code: 'NOT_SAVED' });
  field = { value: 1500, displayValue: null };
  await list.confirmField(c, ID, 'Count__c', '1,500', 500); // the number typeNumber types for it
  await assert.rejects(list.confirmField(c, ID, 'Count__c', '15,00', 500), { code: 'NOT_SAVED' });
  field = { value: null, displayValue: null };
  await list.confirmField(c, ID, 'Count__c', '', 500);
  await assert.rejects(list.confirmField(c, ID, 'Count__c', '0', 500), { code: 'NOT_SAVED' }, '0 is a value, not an empty cell');
  field = { value: 'x', displayValue: null };
  await assert.rejects(list.confirmField(c, ID, 'Count__c', '', 500), { code: 'NOT_SAVED' });
});

// A list with no rows: each display item of the menu swaps main for what that display shows when empty.
const EMPTY = `<div role="main">${STATUS}<button>Select list display</button>
<div role="menu"><div role="menuitemcheckbox" tabindex="0" onclick="show('<h3>Nothing to see here</h3>')">Table</div>
<div role="menuitemcheckbox" tabindex="0" onclick="show('<p>You don\\'t have any SF UI Probes.</p>')">Kanban</div>
<div role="menuitemcheckbox" tabindex="0" onclick="show('<h3>No record selected</h3>')">Split View</div></div>
<div id="view"><h3>Nothing to see here</h3></div></div>
<script>function show(h) { document.getElementById('view').innerHTML = h; }</script>`;

test('display confirms each display on a list with no rows', { timeout: 30_000 }, async (t) => {
  stub(t);
  const s = await page(t, EMPTY);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  for (const to of ['Kanban', 'Split View', 'Table']) assert.equal((await list.ACTIONS.display[0](s, { display: to, timeout: 2_000 })).display, to);
});

test('an action that reads the rows refuses a list shown as Kanban or Split View, and one with no rows, at once', { timeout: 30_000 }, async (t) => {
  stub(t);
  const kanban = await page(t, `<div role="main">${STATUS}${KANBAN}</div>`);
  await kanban.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const t0 = Date.now();
  await assert.rejects(list.run(kanban, 'sort', { column: 'Kind' }), (e) => e.code === 'NOT_TABLE' && e.evidence.display === 'Kanban');
  await assert.rejects(list.run(kanban, 'search', { text: 'x' }), { code: 'NOT_TABLE' });
  await assert.rejects(list.run(kanban, 'filter', { field: 'Kind', operator: 'equals', value: 'x' }), { code: 'NOT_TABLE' });
  const split = await page(t, `<div role="main">${STATUS}<h3>No record selected</h3></div>${SPLIT_PANE}`);
  await split.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.run(split, 'select', { rows: ['probe one'] }), (e) => e.code === 'NOT_TABLE' && e.evidence.display === 'Split View');
  const empty = await page(t, `<div role="main">${STATUS}<h3>Nothing to see here</h3></div>`);
  await empty.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  for (const [action, args] of [['sort', { column: 'Kind' }], ['select', { rows: ['x'] }], ['edit', { row: 'x', column: 'Kind', value: 'y' }], ['delete', { row: 'x' }]]) {
    await assert.rejects(list.run(empty, action, args), { code: 'LIST_EMPTY' }, action);
  }
  assert.ok(Date.now() - t0 < 10_000, `refused in ${Date.now() - t0} ms, not after a wait`);
});

test('an action on a list that shows Lightning\'s error card throws LIST_UNAVAILABLE within its own timeout', { timeout: 30_000 }, async (t) => {
  stub(t);
  const s = await page(t, '<h1>Something went wrong</h1>');
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const t0 = Date.now();
  await assert.rejects(list.ACTIONS.sort[0](s, { column: 'Kind', timeout: 6_000 }), { code: 'LIST_UNAVAILABLE' });
  assert.ok(Date.now() - t0 < 4_500, `refused in ${Date.now() - t0} ms: a page with no main is finished once 3 s pass without one`);
  const blank = await page(t, '<div role="main"></div>');
  await blank.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const t1 = Date.now();
  await assert.rejects(list.ACTIONS.sort[0](blank, { column: 'Kind', timeout: 1_000 }), { name: 'TimeoutError' });
  assert.ok(Date.now() - t1 < 3_000, `a page that shows nothing ends at the caller's timeout, not 15 s: ${Date.now() - t1} ms`);
});

test('only the list\'s own error card is LIST_UNAVAILABLE, in main as on the org or with no main: two such headings too, and none beside a list that rendered', { timeout: 30_000 }, async (t) => {
  stub(t, LISTS);
  const s = await page(t, '<h1>Something went wrong</h1><h2>Something went wrong</h2>');
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.sort[0](s, { column: 'Kind', timeout: 2_000 }), { code: 'LIST_UNAVAILABLE' });
  // The org's card (probe-inherited2: a list URL of an object the user cannot see): a level 3 heading inside main.
  const inMain = await page(t, '<div role="main"><h3>Something went wrong</h3><p>You don\'t have access to this record.</p></div>');
  await inMain.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.sort[0](inMain, { column: 'Kind', timeout: 2_000 }), { code: 'LIST_UNAVAILABLE' });
  const beside = await page(t, `<aside><h2>Something went wrong</h2><h2>Something went wrong</h2></aside>${SORTS}`);
  await beside.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  assert.equal((await list.ACTIONS.sort[0](beside, { column: 'Kind', timeout: 2_000 })).rows, 1, 'another component\'s error card');
});

// Another component's card that shows before the list renders (gate G4): the list still opens.
test('an error card outside main that shows before the list renders does not end the wait', { timeout: 30_000 }, async (t) => {
  stub(t, LISTS);
  const s = await page(t, `<aside><h2>Something went wrong</h2></aside><div role="main" id="m"></div><script>setTimeout(() => { document.getElementById('m').outerHTML = ${JSON.stringify(TABLE())}; }, 1500)</script>`);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  assert.deepEqual((await list.ACTIONS.select[0](s, { rows: ['probe one'], timeout: 5_000 })).recordIds, [ID]);
  // The same card while the page has no main yet (Lightning mounts main after its shell): still not the list's (gate N1).
  const early = await page(t, `<aside><h2>Something went wrong</h2></aside><div id="m"></div><script>setTimeout(() => { document.getElementById('m').outerHTML = ${JSON.stringify(TABLE())}; }, 1500)</script>`);
  await early.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  assert.deepEqual((await list.ACTIONS.select[0](early, { rows: ['probe one'], timeout: 5_000 })).recordIds, [ID]);
});

test('edit carries the page\'s own reason when a save fails, at once', { timeout: 30_000 }, async (t) => {
  stub(t, async () => ({ fields: { Count__c: { value: null, displayValue: null } } }));
  const why = async () => ['Fix the errors and try saving again'];
  const t0 = Date.now();
  await assert.rejects(list.confirmField(c, ID, 'Count__c', '-1', 5_000, why), (e) => e.code === 'NOT_SAVED' && e.evidence.errors?.[0] === 'Fix the errors and try saving again');
  assert.ok(Date.now() - t0 < 1_000, `${Date.now() - t0} ms`);
});

// A Table list of one row: its checkbox counts in the status line, Change Owner opens a dialog, Refresh opens nothing,
// and Enter in the search box empties it.
const TABLE = (extra = '') => `${extra}<div role="main"><div role="status" aria-label="All" id="st">1 item</div>
<button>Refresh</button><button onclick="document.body.insertAdjacentHTML('beforeend', '<div role=dialog aria-modal=true aria-label=&quot;Change Owner&quot;><input aria-label=Owner></div>')">Change Owner</button>
<input type="search" aria-label="Search this list..." onkeydown="if (event.key === 'Enter') this.value = ''">
<table role="grid" aria-label="All"><tr><th role="columnheader">Probe Name</th></tr>
<tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${ID}/view">probe one</a></th>
<td><input type="checkbox" aria-label="Select item 1" onchange="document.getElementById('st').textContent = this.checked ? '1 item selected' : '1 item'"></td></tr></table></div>`;
const LISTS = async (_s, p) => (p.startsWith('/ui-api/list-records') ? { records: [{ id: ID }] } : INFO);

test('mass counts a dialog only when one more shows after the click, so an open utility panel is not the button\'s dialog', { timeout: 30_000 }, async (t) => {
  stub(t, LISTS);
  const s = await page(t, TABLE('<div role="dialog" aria-label="Utility Bar">notes</div>'));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.mass[0](s, { rows: ['probe one'], button: 'Refresh', timeout: 1_000 }), (e) => e.code === 'ACTION_NOT_OPENED' && e.evidence.dialogsBefore === 1);
  const r = await list.ACTIONS.mass[0](s, { rows: ['probe one'], button: 'Change Owner', timeout: 2_000 });
  assert.match(r.dialog, /Change Owner/);
});

test('mass takes a window its button opens as the page it opened, and no window from before the press', { timeout: 30_000 }, async (t) => {
  stub(t, LISTS);
  const s = await page(t, TABLE().replace('<button>Refresh', `<button onclick="window.open('').document.write('<main>Printed</main>')">Print</button><button>Refresh`));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  Object.assign(s, { context: s.page.context(), browser: s.page.context().browser() });
  await window.track(s);
  const list1 = s.page;
  const r = await list.ACTIONS.mass[0](s, { rows: ['probe one'], button: 'Print', timeout: 2_000 });
  assert.deepEqual([r.selected, r.url, await s.page.locator('main').innerText()], [1, 'about:blank', 'Printed']);
  await window.home(s);
  assert.equal(s.page, list1);
  await list1.evaluate(() => { window.open('').document.write('<main>Late</main>'); });
  await assert.rejects(list.ACTIONS.mass[0](s, { rows: ['probe one'], button: 'Refresh', timeout: 1_000 }), { code: 'ACTION_NOT_OPENED' });
  await window.home(s);
  const setting = (run) => list1.evaluate((js) => { document.querySelectorAll('button').forEach((b) => { if (b.textContent === 'Refresh') b.setAttribute('onclick', js); }); }, run);
  await setting("window.open(''); setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<div role=dialog aria-label=Asks>Sure?</div>'), 800)");
  assert.match((await list.ACTIONS.mass[0](s, { rows: ['probe one'], button: 'Refresh' })).dialog, /Sure/, 'its dialog draws after a window opened');
  await window.home(s);
  await list1.evaluate(() => document.querySelector('[role=dialog]').remove());
  await setting("window.open('')");
  const empty = await list.ACTIONS.mass[0](s, { rows: ['probe one'], button: 'Refresh' });
  assert.deepEqual([empty.selected, 'url' in empty, (await window.take(s)).windowPending], [1, false, true], 'a window that shows nothing is not the page it opened');
});

// A Task list header counts its overflow ("Show 3 more actions"); mass finds the button in it as in "Show more actions".
test('mass runs a list button from an overflow menu that counts its items', { timeout: 30_000 }, async (t) => {
  stub(t, LISTS);
  const menu = '<div role="menu" id="m" hidden><button role="menuitem" onclick="document.body.insertAdjacentHTML(\'beforeend\', \'<div role=dialog aria-modal=true aria-label=Delete>sure?</div>\')">Delete</button></div>';
  const s = await page(t, TABLE().replace('<button>Refresh</button>', `<button aria-haspopup="true" onclick="document.getElementById('m').hidden=false">Show 3 more actions</button>${menu}`));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const r = await list.ACTIONS.mass[0](s, { rows: ['probe one'], button: 'Delete', timeout: 2_000 });
  assert.match(r.dialog, /sure\?/);
  assert.equal(r.hiddenBy, undefined, 'control: a shown dialog is its snapshot');
});

// R9: a stacked panel hides the viewport holding the dialog once it is counted (F-fixtures-26). Its accessibility
// snapshot is empty, so mass answers the dialog's text and the hider, as sf_modal does.
test('mass answers the text and the hider of a dialog the page hid after it opened', { timeout: 30_000 }, async (t) => {
  stub(t, LISTS);
  // Hidden and drawn right after the tool picked it, by the mark it leaves, so the pick knows of neither.
  const draw = "const v = document.getElementById('vp'); const d = v.querySelector('[role=dialog]'); new MutationObserver((_, o) => { o.disconnect(); v.setAttribute('aria-hidden', 'true'); d.insertAdjacentHTML('beforeend', '<input aria-label=Owner>'); }).observe(d, { attributes: true })";
  const open = `document.body.insertAdjacentHTML('beforeend', '<div class=viewport id=vp><div role=dialog aria-modal=true aria-label=Hidden><p>Move these?</p></div></div>'); ${draw}`;
  const s = await page(t, TABLE().replace('<button>Refresh</button>', `<button onclick="${open}">Move</button>`));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const r = await list.ACTIONS.mass[0](s, { rows: ['probe one'], button: 'Move', timeout: 3_000 });
  assert.equal(r.hiddenBy, '<div class="viewport">');
  assert.match(r.dialog, /Move these\?/);
});

test('mass refuses before it ticks anything when a row not named is selected, and names it', { timeout: 30_000 }, async (t) => {
  stub(t, LISTS);
  const r = (n, on) => `<tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/a0300000000000${n}AAA/view">probe ${n}</a></th><td><input type="checkbox" aria-label="Select item ${n}"${on ? ' checked' : ''}></td></tr>`;
  const s = await page(t, `<div role="main"><div role="status" aria-label="All">2 items • 1 item selected</div><button>Change Owner</button>
<table role="grid" aria-label="All">${r(1, true)}${r(2, false)}</table></div>`);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.mass[0](s, { rows: ['probe 2'], button: 'Change Owner', timeout: 1_000 }),
    (e) => e.code === 'OTHER_ROWS_SELECTED' && JSON.stringify(e.evidence.others) === '["probe 1"]');
  assert.equal(await s.page.getByRole('checkbox', { name: 'Select item 2' }).isChecked(), false, 'the named row was not ticked');
});

test('mass refuses a ticked row not named beside a named row whose header holds two links', { timeout: 30_000 }, async (t) => {
  stub(t, LISTS);
  const r = (n, links) => `<tr><th role="rowheader">${Array(links).fill(`<a href="/lightning/r/SfUiProbe__c/a0300000000000${n}AAA/view">probe ${n}</a>`).join(' ')}</th><td><input type="checkbox" aria-label="Select item ${n}" checked></td></tr>`;
  const s = await page(t, `<div role="main"><div role="status" aria-label="All">2 items • 2 items selected</div><button onclick="window.clicked = true">Change Owner</button>
<table role="grid" aria-label="All">${r(1, 2)}${r(2, 1)}</table></div>`);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.mass[0](s, { rows: ['probe 1'], button: 'Change Owner', timeout: 1_000 }),
    (e) => e.code === 'OTHER_ROWS_SELECTED' && e.evidence.others.join() === 'probe 2');
  assert.equal(await s.page.evaluate(() => window.clicked), undefined, 'the button was not clicked');
});

test('search fails when the search box no longer holds the text, though the rows match', { timeout: 30_000 }, async (t) => {
  stub(t, LISTS);
  const s = await page(t, TABLE());
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.search[0](s, { text: 'probe', timeout: 1_000 }), (e) => e.code === 'SEARCH_NOT_APPLIED' && e.evidence.box === '');
});

// A Table list that searches on Enter: the page draws the ids pageIds() answers and counts them on the status line, and the
// server lists those server() answers. Both are asked at each search and each read, so either can change late.
const searchable = async (t, { server, pageIds = server, status = '' }) => {
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-records') ? { records: (p.includes('searchTerm=') ? server() : [ID]).map((id) => ({ id })) } : INFO));
  const s = await page(t, `<div role="main"><div role="status" aria-label="All">1 item</div><button>Refresh</button><input type="search" aria-label="Search this list...">
<table role="grid" aria-label="All"><tbody><tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${ID}/view">probe one</a></th></tr></tbody></table></div>
<script>document.querySelector('input').onkeydown = async (e) => { if (e.key !== 'Enter') return; const ids = await found();
  document.querySelector('tbody').innerHTML = ids.map((id) => '<tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/' + id + '/view">probe</a></th></tr>').join('');
  document.querySelector('[role=status]').textContent = '${status}' || ids.length + ' items'; }</script>`);
  let searches = 0;
  await s.page.exposeFunction('found', () => { searches += 1; return pageIds(); });
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  return { s, searches: () => searches };
};
const searchList = (s, args) => list.ACTIONS.search[0](s, { text: 'probe', timeout: 1_500, ...args });

test('a search that finds no row fails, though the page and the server agree; one that finds a row passes', { timeout: 30_000 }, async (t) => {
  const none = await searchable(t, { server: () => [] });
  await assert.rejects(searchList(none.s), (e) => e.code === 'RECORD_NOT_SHOWN' && /"probe"/.test(e.message) && /noRow/.test(e.message));
  const one = await searchable(t, { server: () => [ID] });
  assert.equal((await searchList(one.s)).rows, 1);
  assert.equal(one.searches(), 1, 'a search that found its row is not run twice');
});

test('a search with noRow passes on no row and fails on a row', { timeout: 30_000 }, async (t) => {
  const none = await searchable(t, { server: () => [] });
  const r = await searchList(none.s, { noRow: true });
  assert.deepEqual([r.rows, r.items, r.noRow], [0, 0, true]);
  const one = await searchable(t, { server: () => [ID] });
  await assert.rejects(searchList(one.s, { noRow: true }), (e) => e.code === 'ROW_STILL_SHOWN' && e.evidence.seen.join() === ID);
});

test('a search runs again when the index lists a new record late, or drops a deleted one late', { timeout: 30_000 }, async (t) => {
  for (const [noRow, first, then] of [[false, [], [ID]], [true, [ID], []]]) {
    let reads = 0;
    const late = await searchable(t, { server: () => ((reads += 1) > 2 ? then : first), pageIds: () => (reads > 2 ? then : first) });
    assert.equal((await searchList(late.s, { noRow })).rows, then.length);
    assert.equal(late.searches(), 2);
  }
});

test('a search whose index lists the row once and then drops it still fails', { timeout: 30_000 }, async (t) => {
  let reads = 0;
  const flap = await searchable(t, { server: () => ((reads += 1) === 2 ? [ID] : []), pageIds: () => [] });
  await assert.rejects(searchList(flap.s), { code: 'RECORD_NOT_SHOWN' });
});

test('a search with noRow does not pass on a grid that is empty while the status line still counts rows', { timeout: 30_000 }, async (t) => {
  const loading = await searchable(t, { server: () => [], status: '2 items' });
  await assert.rejects(searchList(loading.s, { noRow: true }), (e) => e.code === 'SEARCH_NOT_APPLIED' && e.evidence.seen.items === 2);
});

test('noRow is for search only', () => {
  list.check({ action: 'search', text: 'probe', noRow: true });
  assert.throws(() => list.check({ action: 'select', rows: ['probe'], noRow: true }), { code: 'BAD_ARGS' });
});

// A Table list with no search box; its Kind header sorts on a click, at once or late (window.slow), or toggles only between
// descending and none (window.wrong).
const SORTS = `<div role="main"><div role="status" aria-label="All">1 item</div><table role="grid" aria-label="All"><thead><tr>
<th role="columnheader" aria-label="Kind" aria-sort="none" id="h"><button onclick="step()">Sort by: Kind</button>Kind</th></tr></thead>
<tbody><tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${ID}/view">probe one</a></th></tr></tbody></table></div>
<script>function step() { const h = document.getElementById('h'); const now = h.getAttribute('aria-sort');
const next = window.wrong ? (now === 'descending' ? 'none' : 'descending') : (now === 'ascending' ? 'descending' : 'ascending');
setTimeout(() => h.setAttribute('aria-sort', next), window.slow ? 400 : 0); }</script>`;

test('sort reads a list with no search box as not searched; search still needs the box', { timeout: 40_000 }, async (t) => {
  stub(t, LISTS);
  const s = await page(t, SORTS);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  assert.equal((await list.ACTIONS.sort[0](s, { column: 'Kind', timeout: 2_000 })).rows, 1);
  await assert.rejects(list.ACTIONS.search[0](s, { text: 'probe', timeout: 1_000 }));
});

test('each SORT_NOT_APPLIED check has its own red: a header that changes late is waited for, one that skips the direction is refused', { timeout: 30_000 }, async (t) => {
  stub(t, LISTS);
  const s = await page(t, SORTS);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await s.page.evaluate(() => { window.slow = true; });
  assert.equal((await list.ACTIONS.sort[0](s, { column: 'Kind', timeout: 2_000 })).direction, 'ascending', 'one click, its change waited for');
  await s.page.evaluate(() => { window.slow = false; window.wrong = true; document.getElementById('h').setAttribute('aria-sort', 'none'); });
  await assert.rejects(list.ACTIONS.sort[0](s, { column: 'Kind', timeout: 2_000 }), (e) => e.code === 'SORT_NOT_APPLIED' && e.evidence.sorted === 'none');
});

test('removeFilter reads a list with no search box as not searched', { timeout: 30_000 }, async (t) => {
  const s = await page(t, `<div role="main"><div role="status" aria-label="All">1 item</div><button aria-pressed="true">Filters</button><button>Add Filter</button>
<button onclick="window.removed = true">Remove filter: "Kind equals x"</button><button onclick="window.saved = window.removed">Save</button>
<table role="grid" aria-label="All"><tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${ID}/view">probe one</a></th></tr></table></div>`);
  const KIND = [{ label: 'Kind', operator: 'Equals', operandLabels: ['x'] }];
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-records') ? { records: [{ id: ID }] }
    : { ...INFO, filteredByInfo: (await s.page.evaluate(() => window.saved)) ? [] : KIND }));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  assert.deepEqual(await list.ACTIONS.removeFilter[0](s, { field: 'Kind', operator: 'equals', value: 'x', timeout: 2_000 }), { field: 'Kind', value: 'x', filters: 0, rows: 1 });
});

// The Filters panel as an org draws it for a picklist field: Value is a combobox, which stays empty and lists each value
// picked under it. The popover's Save puts the filter in the panel's draft, the panel's Save saves it.
const COMBO = (name, options) => `<div><input role="combobox" aria-label="${name}" aria-expanded="false" onclick="pop('${name}', true)"><div role="listbox" aria-label="${name}" hidden>
${options.map((o) => `<div role="option" onclick="picks['${name}'] = '${o}'; pop('${name}', false)">${o}</div>`).join('')}</div></div>`;
const FILTERS = `<div role="main"><div role="status" aria-label="All">1 item</div><button aria-pressed="true">Filters</button><button onclick="ask.hidden = false">Add Filter</button>
<button id="keep" hidden onclick="saved = [...saved, draft]; keep.hidden = undo.hidden = true">Save</button><button id="undo" hidden onclick="draft = null; keep.hidden = undo.hidden = true">Cancel</button>
<table role="grid" aria-label="All"><tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${ID}/view">probe one</a></th></tr></table></div>
<div role="dialog" id="ask" hidden>${COMBO('Field', ['Probe Name', 'Kind'])}${COMBO('Operator', ['equals'])}${COMBO('Value', ['--None--', 'Fruit', 'Tool'])}
<button onclick="if (picks.Value) { draft = { ...picks }; ask.hidden = true; keep.hidden = undo.hidden = false; }">Save</button></div>
<script>var [saved, picks, draft] = [[], {}, null]; const [ask, keep, undo] = ['ask', 'keep', 'undo'].map((i) => document.getElementById(i));
function pop(name, open) { document.querySelector('input[aria-label=' + name + ']').setAttribute('aria-expanded', open); document.querySelector('[role=listbox][aria-label=' + name + ']').hidden = !open; }
addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; const list = document.querySelector('[role=listbox]:not([hidden])'); if (list) pop(list.getAttribute('aria-label'), false); else ask.hidden = true; });</script>`;

test('filter picks a picklist value, and refuses one its list does not offer with nothing saved', { timeout: 60_000 }, async (t) => {
  const s = await page(t, FILTERS);
  const saved = () => s.page.evaluate(() => window.saved);
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-records') ? { records: [{ id: ID }] }
    : { ...INFO, filteredByInfo: (await saved()).map((f) => ({ label: f.Field, operator: 'Equals', operandLabels: [f.Value] })) }));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const f = { field: 'Kind', operator: 'equals' };
  await assert.rejects(list.ACTIONS.filter[0](s, { ...f, value: 'Too', timeout: 2_000 }),
    (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.options.join() === '--None--,Fruit,Tool' && !e.evidence.cleanup);
  assert.deepEqual([await saved(), await s.page.getByRole('dialog').count()], [[], 0], 'nothing is saved and the popover is closed');
  assert.deepEqual(await list.ACTIONS.filter[0](s, { ...f, value: 'Tool', timeout: 2_000 }), { field: 'Kind', value: 'Tool', filters: 1, rows: 1 });
  assert.deepEqual(await saved(), [{ Field: 'Kind', Operator: 'equals', Value: 'Tool' }]);
});

// A replay's cleanup after a red that came before the filter's save must tell "none to remove" from "could not remove".
test('removeFilter is refused, its panel untouched, when the list view holds no such filter', { timeout: 30_000 }, async (t) => {
  const s = await page(t, `<div role="main"><div role="status" aria-label="All">1 item</div><button onclick="window.opened = true">Filters</button>
<table role="grid" aria-label="All"><tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${ID}/view">probe one</a></th></tr></table></div>`);
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-records') ? { records: [{ id: ID }] } : { ...INFO, filteredByInfo: [{ label: 'Kind', operator: 'Equals', operandLabels: ['y'] }] }));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.removeFilter[0](s, { field: 'Kind', operator: 'equals', value: 'x', timeout: 2_000 }), (e) => e.code === 'FILTER_NOT_FOUND' && /holds no filter "Kind equals x"/.test(e.message) && e.evidence.filters === 0);
  assert.equal(await s.page.evaluate(() => window.opened), undefined, 'the Filters panel was not opened');
});

test('removeFilter waits for a filter that list-info shows late, then removes it', { timeout: 30_000 }, async (t) => {
  const s = await page(t, `<div role="main"><div role="status" aria-label="All">1 item</div><button aria-pressed="true">Filters</button><button>Add Filter</button>
<button onclick="window.removed = true">Remove filter: "Kind equals x"</button><button onclick="window.saved = window.removed">Save</button>
<table role="grid" aria-label="All"><tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${ID}/view">probe one</a></th></tr></table></div>`);
  let reads = 0;
  stub(t, async (_s, p) => {
    if (p.startsWith('/ui-api/list-records')) return { records: [{ id: ID }] };
    reads += 1;
    const saved = await s.page.evaluate(() => window.saved);
    return { ...INFO, filteredByInfo: reads > 2 && !saved ? [{ label: 'Kind', operator: 'Equals', operandLabels: ['x'] }] : [] };
  });
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  assert.equal((await list.ACTIONS.removeFilter[0](s, { field: 'Kind', operator: 'equals', value: 'x', timeout: 2_000 })).filters, 0);
  assert.equal(await s.page.evaluate(() => window.saved), true, 'it was removed and saved');
});

// A wait in which no list-info read answered is API_ERROR, never FILTER_NOT_FOUND, which a cleanup takes as clean.
// A timeout of its own: with none, a regression waits on the hung read forever and Chrome never closes.
test('removeFilter reports a list-info read that hangs past its wait, not FILTER_NOT_FOUND', { timeout: 30_000 }, async (t) => {
  const s = await page(t, `<div role="main"><div role="status" aria-label="All">1 item</div><button>Filters</button>
<table role="grid" aria-label="All"><tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${ID}/view">probe one</a></th></tr></table></div>`);
  let reads = 0;
  stub(t, async (_s, p) => {
    if (p.startsWith('/ui-api/list-records')) return { records: [{ id: ID }] };
    reads += 1;
    if (reads > 1) return new Promise(() => {}); // never settles
    return { ...INFO, filteredByInfo: [] };
  });
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.removeFilter[0](s, { field: 'Kind', operator: 'equals', value: 'x', timeout: 2_000 }), (e) => e.code === 'API_ERROR' && /did not answer within 2000 ms/.test(e.message));
});

test('removeFilter reads list-info again after a transient error while it waits for a late filter', { timeout: 30_000 }, async (t) => {
  const s = await page(t, `<div role="main"><div role="status" aria-label="All">1 item</div><button aria-pressed="true">Filters</button><button>Add Filter</button>
<button onclick="window.removed = true">Remove filter: "Kind equals x"</button><button onclick="window.saved = window.removed">Save</button>
<table role="grid" aria-label="All"><tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${ID}/view">probe one</a></th></tr></table></div>`);
  let reads = 0;
  stub(t, async (_s, p) => {
    if (p.startsWith('/ui-api/list-records')) return { records: [{ id: ID }] };
    reads += 1;
    if (reads === 2) throw new SfUiError('API_ERROR', 'GET list-info answered 503', { status: 503 });
    const saved = await s.page.evaluate(() => window.saved);
    return { ...INFO, filteredByInfo: reads > 2 && !saved ? [{ label: 'Kind', operator: 'Equals', operandLabels: ['x'] }] : [] };
  });
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  assert.equal((await list.ACTIONS.removeFilter[0](s, { field: 'Kind', operator: 'equals', value: 'x', timeout: 2_000 })).filters, 0);
});

// On the org the grid sometimes keeps the filtered rows after the panel's Save until its Refresh (gate N6): one Refresh
// on the first mismatch; none when the rows match at once.
const STALE = (stale) => `<div role="main"><div role="status" aria-label="All">1 item</div><button aria-pressed="true">Filters</button><button>Add Filter</button>
<button onclick="window.removed = true">Remove filter: "Kind equals x"</button><button onclick="window.saved = window.removed; if (!${stale}) more()">Save</button>
<button onclick="window.refreshes = (window.refreshes || 0) + 1; if (window.saved) more()">Refresh</button>
<table role="grid" aria-label="All" id="g"><tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${ID}/view">probe one</a></th></tr></table></div>
<script>function more() { if (!document.getElementById('r2')) document.getElementById('g').insertAdjacentHTML('beforeend', '<tr id="r2"><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${ID2}/view">probe two</a></th></tr>'); }</script>`;
const staleRun = async (t, stale) => {
  const s = await page(t, STALE(stale));
  const KIND = [{ label: 'Kind', operator: 'Equals', operandLabels: ['x'] }];
  stub(t, async (_s, p) => {
    const saved = await s.page.evaluate(() => window.saved);
    return p.startsWith('/ui-api/list-records') ? { records: saved ? [{ id: ID }, { id: ID2 }] : [{ id: ID }] } : { ...INFO, filteredByInfo: saved ? [] : KIND };
  });
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const r = await list.ACTIONS.removeFilter[0](s, { field: 'Kind', operator: 'equals', value: 'x', timeout: 2_000 });
  return [r.rows, await s.page.evaluate(() => window.refreshes || 0)];
};
test('a grid that keeps its filtered rows after the panel\'s Save is refreshed once; one that shows the rows is not', { timeout: 30_000 }, async (t) => {
  assert.deepEqual(await staleRun(t, true), [2, 1]);
  assert.deepEqual(await staleRun(t, false), [2, 0]);
});

// Just after a panel's Cancel the toggle still reads pressed while the panel closes (gate: the filter flake).
test('a Filters toggle that reads pressed with no panel is waited out, then the panel is opened', { timeout: 30_000 }, async (t) => {
  const s = await page(t, `<div role="main"><div role="status" aria-label="All">1 item</div>
<button aria-pressed="true" id="f" onclick="this.setAttribute('aria-pressed', 'true'); document.getElementById('p').hidden = false">Filters</button>
<div id="p" hidden><button>Add Filter</button><button onclick="window.removed = true">Remove filter: "Kind equals x"</button></div>
<button onclick="window.saved = window.removed">Save</button>
<table role="grid" aria-label="All"><tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${ID}/view">probe one</a></th></tr></table></div>
<script>setTimeout(() => document.getElementById('f').setAttribute('aria-pressed', 'false'), 300)</script>`);
  const KIND = [{ label: 'Kind', operator: 'Equals', operandLabels: ['x'] }];
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-records') ? { records: [{ id: ID }] }
    : { ...INFO, filteredByInfo: (await s.page.evaluate(() => window.saved)) ? [] : KIND }));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  assert.equal((await list.ACTIONS.removeFilter[0](s, { field: 'Kind', operator: 'equals', value: 'x', timeout: 2_000 })).filters, 0);
});

// F5: confirmSplit needs the URL, the highlights and the split pane; each condition missing alone is a red.
test('confirmSplit fails without the record\'s highlights or without the split pane, each alone', { timeout: 30_000 }, async (t) => {
  stub(t);
  const at = `${ORIGIN}/lightning/r/SfUiProbe__c/${ID}/view`;
  for (const [body, ok] of [[`<div role="main"><records-highlights2>h</records-highlights2></div>${SPLIT_PANE}`, true],
    // A console keeps the record opened before in the page, in its own hidden tab.
    [`<div role="main"><records-highlights2 style="display:none">old</records-highlights2><records-highlights2>h</records-highlights2></div>${SPLIT_PANE}`, true],
    [`<div role="main"><records-highlights2 style="display:none">old</records-highlights2></div>${SPLIT_PANE}`, false], [`<div role="main"></div>${SPLIT_PANE}`, false], ['<div role="main"><records-highlights2>h</records-highlights2></div>', false]]) {
    const s = await page(t, body);
    await s.page.goto(at);
    if (ok) await list.confirmSplit(s, ID, 500);
    else await assert.rejects(list.confirmSplit(s, ID, 500), { code: 'RECORD_NOT_SHOWN' }, body);
  }
});

test('a poll throws what the server answered, retries a network failure, and a slow read ends at the deadline', { timeout: 30_000 }, async (t) => {
  // A dropped network is what the real api.call throws for it: page.evaluate's raw error, no code (gate probe K1).
  const fail = (status) => (status ? Object.assign(new Error(`API_ERROR ${status}`), { code: 'API_ERROR', evidence: { status } })
    : new Error('page.evaluate: TypeError: Failed to fetch\n    at eval (eval at evaluate (:290:30), <anonymous>:2:23)'));
  let answers;
  stub(t, async () => { const a = answers.shift(); if (a instanceof Error) throw a; return a; });
  answers = [fail(401)];
  await assert.rejects(list.confirmGone(c, ID, 2_000), (e) => e.evidence.status === 401, 'a 401 is not NOT_DELETED');
  answers = [fail(), fail(503), fail(404)];
  await list.confirmGone(c, ID, 3_000); // two transient failures, then gone
  answers = [];
  const slow = Date.now();
  stub(t, () => new Promise((r) => setTimeout(() => r({ fields: { Count__c: { value: 1 } } }), 3_000)));
  await assert.rejects(list.confirmField(c, ID, 'Count__c', '2', 500), { code: 'NOT_SAVED' });
  assert.ok(Date.now() - slow < 2_000, `ended ${Date.now() - slow} ms after a 500 ms deadline`);
  stub(t, async () => { throw fail(); });
  await assert.rejects(list.confirmGone(c, ID, 600), (e) => /Failed to fetch/.test(e.message), 'a failure to the end is thrown, not NOT_DELETED');
});

test('a poll that ends leaves no deadline timer behind', { timeout: 30_000 }, async (t) => {
  stub(t, async () => { throw Object.assign(new Error('API_ERROR 404'), { code: 'API_ERROR', evidence: { status: 404 } }); });
  const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
  const before = timers();
  await list.confirmGone(c, ID, 15_000);
  assert.equal(timers(), before);
});

test('select throws when the status line cannot be read, not a count of 0 selected', { timeout: 40_000 }, async (t) => {
  stub(t, LISTS);
  const s = await page(t, TABLE().replace('role="status" aria-label="All"', 'aria-label="no status"'));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.select[0](s, { rows: ['probe one'], timeout: 500 }), (e) => e.name === 'TimeoutError' && /status/.test(e.message));
});

// Refresh draws every card of a board anew, as on the org.
const REDRAWS = `<button onclick="const u = this.parentElement.querySelector('ul'); u.outerHTML = String(u.outerHTML)">Refresh</button>`;

test('move names no card ROW_NOT_FOUND and two cards of one name AMBIGUOUS_ROW', { timeout: 30_000 }, async (t) => {
  stub(t);
  const card = (n) => `<li><a href="/lightning/r/${ID}/view">${n}</a><button>Change column for ${n}.</button></li>`;
  const s = await page(t, `<div role="main">${STATUS}${REDRAWS}<h2>Fruit (2)</h2><ul>${card('twin')}${card('twin')}</ul></div>`);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.move[0](s, { row: 'twin', to: 'Tool', timeout: 500 }), { code: 'AMBIGUOUS_ROW' });
  await assert.rejects(list.ACTIONS.move[0](s, { row: 'nobody', to: 'Tool', timeout: 500 }), { code: 'ROW_NOT_FOUND' });
});

test('open finds the split view row through act.resolve: no row ROW_NOT_FOUND, two AMBIGUOUS_ROW', { timeout: 40_000 }, async (t) => {
  stub(t);
  const r = (n) => `<tr><td><input type="checkbox" aria-label="Select item ${n}"></td><th role="rowheader"><a href="/lightning/r/${ID}/view">${n}</a></th></tr>`;
  const s = await page(t, `<div role="main">${STATUS}<h3>No record selected</h3></div><table role="grid" aria-label="${nav.SPLIT}">${r('probe 1')}${r('probe 10')}</table>`);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.open[0](s, { row: 'probe 1', timeout: 500 }), { code: 'AMBIGUOUS_ROW' });
  const miss = (re) => (e) => e.code === 'ROW_NOT_FOUND' && re.test(e.message);
  await assert.rejects(list.ACTIONS.open[0](s, { row: 'nobody', timeout: 500 }), miss(/rows contain "nobody"$/));
  await s.page.evaluate(() => { document.querySelector('[role=status]').textContent = '50+ items'; });
  await assert.rejects(list.ACTIONS.open[0](s, { row: 'nobody', timeout: 500 }), miss(/rows contain "nobody"; the page drew 2 of 50\+ rows: sf_hover the last one/));
  await s.page.evaluate(() => { document.querySelector('[role=status]').textContent = '3 items'; document.querySelector('table').insertAdjacentHTML('afterbegin', '<thead><tr><th role="columnheader">Name</th></tr></thead>'); });
  await assert.rejects(list.ACTIONS.open[0](s, { row: 'nobody', timeout: 500 }), miss(/the page drew 2 of 3 rows/), 'a header row is not a row drawn');
  let infos = 0;
  stub(t, async () => { if ((infos += 1) > 1) throw Object.assign(new Error('API_ERROR 503'), { code: 'API_ERROR' }); return INFO; });
  await assert.rejects(list.ACTIONS.open[0](s, { row: 'nobody', timeout: 500 }), (e) => miss(/rows contain "nobody"$/)(e) && e.evidence.hintUnread === 'API_ERROR 503' && !!e.evidence.snapshot, 'the miss outlives a hint that fails');
  stub(t);
  // It writes nothing, so a text in the row is enough: the link is pressed, and no record page follows here.
  await s.page.evaluate(() => document.querySelectorAll('a').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); window.hit = a.textContent; })));
  await assert.rejects(list.ACTIONS.open[0](s, { row: 'be 10', timeout: 500 }), { code: 'RECORD_NOT_SHOWN' });
  assert.equal(await s.page.evaluate(() => window.hit), 'probe 10');
});

// The three guards the fixture org cannot make fire (after the review's no-org page, question 19).
const GUARDS = `<div role="main"><div role="status" aria-label="All">2 items</div>
<button>Select list display</button><div role="menu"><div role="menuitemcheckbox" tabindex="0">Kanban</div></div>
<table role="grid" aria-label="All"><thead><tr><th role="columnheader" aria-label="Kind" aria-sort="none"><button>Sort by: Kind</button>Kind</th></tr></thead>
<tbody><tr><th role="rowheader" scope="row"><a href="/lightning/r/SfUiProbe__c/${ID}/view">probe one</a></th><td><button>Show Actions</button></td></tr></tbody></table></div>
<div role="menu"><div role="menuitem" tabindex="0">Delete</div></div>
<div role="dialog" aria-modal="true" aria-label="Delete"><button>Delete</button></div>`;

test('SORT_NOT_APPLIED when the header never changes, DISPLAY_NOT_SHOWN when the view never renders, ROW_STILL_SHOWN when a deleted row stays', { timeout: 30_000 }, async (t) => {
  stub(t, async (_s, p) => {
    if (p.startsWith('/ui-api/list-info')) return INFO;
    throw Object.assign(new Error('API_ERROR 404'), { code: 'API_ERROR', evidence: { status: 404 } });
  });
  const s = await page(t, GUARDS);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.sort[0](s, { column: 'Kind', timeout: 1_000 }), { code: 'SORT_NOT_APPLIED' });
  await assert.rejects(list.ACTIONS.display[0](s, { display: 'Kanban', timeout: 1_000 }), { code: 'DISPLAY_NOT_SHOWN' });
  await assert.rejects(list.ACTIONS.delete[0](s, { row: 'probe one', timeout: 1_000 }), { code: 'ROW_STILL_SHOWN' });
});

// Finding 4: Kanban on a list with no Kanban grouping opens Kanban Settings; it is cancelled, never saved.
const NO_KANBAN = `<div role="main">${STATUS}<button>Select list display</button>
<div role="menu"><div role="menuitemcheckbox" tabindex="0" onclick="document.getElementById('g').hidden = true; document.body.insertAdjacentHTML('beforeend', document.getElementById('ks').innerHTML)">Kanban</div>
<div role="menuitemcheckbox" tabindex="0" onclick="document.getElementById('g').hidden = false">Table</div></div>
<table role="grid" aria-label="All" id="g"><tr><th role="rowheader">probe one</th></tr></table></div>
<template id="ks"><div role="dialog" aria-modal="true" aria-label="Kanban Settings" id="dlg"><h1>Kanban Settings</h1>
<button onclick="document.getElementById('dlg').remove()">Cancel</button><button onclick="window.saved = true">Save</button></div></template>`;

test('display Kanban and move on a list with no Kanban grouping refuse KANBAN_NOT_SET, cancel the settings dialog and show the list as before', { timeout: 30_000 }, async (t) => {
  stub(t);
  const s = await page(t, NO_KANBAN);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  for (const [action, args] of [['display', { display: 'Kanban' }], ['move', { row: 'probe one', to: 'Tool' }]]) {
    const t0 = Date.now();
    await assert.rejects(list.ACTIONS[action][0](s, { ...args, timeout: 5_000 }), { code: 'KANBAN_NOT_SET', message: /Group By .* keeps it per user/ }, action);
    assert.ok(Date.now() - t0 < 4_000, `${action} refused in ${Date.now() - t0} ms`);
    assert.equal(await s.page.getByRole('dialog').count(), 0, `${action}: the settings dialog is closed`);
    assert.equal(await s.page.getByRole('grid').isVisible(), true, `${action}: the list is a Table again`);
  }
  assert.equal(await s.page.evaluate(() => window.saved), undefined, 'never saved');
});

test('display Kanban stays KANBAN_NOT_SET when the list cannot be put back as a Table, the failure in its evidence', { timeout: 30_000 }, async (t) => {
  stub(t);
  const s = await page(t, NO_KANBAN.replace(`onclick="document.getElementById('g').hidden = false"`, ''));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.display[0](s, { display: 'Kanban', timeout: 1_000 }),
    (e) => e.code === 'KANBAN_NOT_SET' && /did not show as Table/.test(e.evidence.cleanup));
});

// Inline edit of Count on one row. A marker left by an earlier failed save is already on the page; Save adds one when
// the server keeps the old value (window.fail), and the grid's Cancel drops the draft and its markers.
const EDIT = `<div role="main"><div role="status" aria-label="All">1 item</div>
<button class="err">Row Number 1 has 1 errors</button>
<table role="grid" aria-label="All"><tr><th role="columnheader">Count</th></tr>
<tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${ID}/view">probe one</a></th>
<td><button onclick="document.getElementById('ed').hidden = false">Edit Count</button></td></tr></table>
<button onclick="if (window.fail) this.insertAdjacentHTML('beforebegin', '<button class=err>Fix the errors and try saving again</button>')">Save</button>
<button onclick="document.querySelectorAll('.err').forEach((e) => e.remove()); window.cancelled = true">Cancel</button></div>
<div role="dialog" aria-label="Edit Count" id="ed" hidden><input type="number"></div>`;
const COUNT = { ...INFO, displayColumns: [{ label: 'Count', fieldApiName: 'Count__c' }] };

test('edit reports only the errors its own save raised: a marker already on the page does not fail a good save', { timeout: 30_000 }, async (t) => {
  let reads = 0;
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-info') ? COUNT : { fields: { Count__c: { value: (reads += 1) < 2 ? 1 : 5, displayValue: null } } }));
  const s = await page(t, EDIT);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const r = await list.ACTIONS.edit[0](s, { row: 'probe one', column: 'Count', value: 5, timeout: 3_000 });
  assert.equal(r.value, '5', 'the server held 5 on its second read');
  reads = -99; // the server keeps 1 from here: this save fails and raises its own marker
  await s.page.evaluate(() => { window.fail = true; });
  const t0 = Date.now();
  await assert.rejects(list.ACTIONS.edit[0](s, { row: 'probe one', column: 'Count', value: 5, timeout: 3_000 }),
    (e) => e.code === 'NOT_SAVED' && JSON.stringify(e.evidence.errors) === '["Fix the errors and try saving again"]');
  assert.ok(Date.now() - t0 < 2_500, `its own marker ended it at once, ${Date.now() - t0} ms`);
});

// A de_DE user's cell editor, whose number box parses as Lightning's does: the point is a grouping mark, the comma the
// decimal mark. The server holds what Enter then Save wrote (window.saved).
const EDIT_DE = (max = '') => EDIT.replace('<button onclick="if (window.fail)', '<button onclick="window.saved = window.draft; if (window.fail)')
  .replace('<input type="number">', `<lightning-input><input role="spinbutton" id="n" data-max="${max}"></lightning-input>`)
  + `<script>window.$A = { get: (k) => (k === '$Locale.decimal' ? ',' : undefined) }; const box = document.getElementById('n');
  box.oninput = () => { const n = Number(box.value.split('.').join('').replace(',', '.')); box.parentNode.value = String(Math.min(n, box.dataset.max || Infinity)); };
  document.addEventListener('keydown', (e) => { if (!['Enter', 'Escape'].includes(e.key)) return; if (e.key === 'Enter') window.draft = [box.value, box.parentNode.value]; document.getElementById('ed').hidden = true; });</script>`;
const deApi = (s, dataType) => async (_s, p) => {
  if (p.startsWith('/ui-api/list-info')) return COUNT;
  if (p.startsWith('/ui-api/object-info')) return { fields: { Count__c: { apiName: 'Count__c', dataType } } };
  const w = await s.page.evaluate(() => window.saved);
  return { fields: { Count__c: { value: !w ? 1 : dataType === 'Double' ? Number(w[1]) : w[0], displayValue: null } } };
};

// A list of two record types draws no pencil, and a button in its header says why (scratch org, 2026-12-30).
test('edit on a locked list is LIST_LOCKED with the list\'s own words, and a lock beside a pencil is none', { timeout: 30_000 }, async (t) => {
  let reads = -99; // the server holds 1 until the last run's second read
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-info') ? COUNT : { fields: { Count__c: { value: (reads += 1) < 2 ? 1 : 5, displayValue: null } } }));
  const lock = '<button title="Edit List"><span class="slds-assistive-text">Inline Edit is disabled. To edit, filter by one record type.</span></button>';
  const pencil = /<button onclick="[^"]*">Edit Count<\/button>/;
  const run = async (html) => {
    const s = await page(t, html);
    await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
    return list.ACTIONS.edit[0](s, { row: 'probe one', column: 'Count', value: 5, timeout: 2_000 });
  };
  const locked = EDIT.replace('<table', `${lock}<table`);
  const start = Date.now();
  await assert.rejects(run(locked.replace(pencil, '')), (e) => e.code === 'LIST_LOCKED' && /the list says: Inline Edit is disabled\. To edit, filter by one record type\.$/.test(e.message));
  assert.ok(Date.now() - start < 9_000, 'at once, with no wait for a pencil');
  await assert.rejects(run(EDIT.replace(pencil, '')), { code: 'NOT_FOUND' }, 'control: no pencil and no lock');
  reads = 0;
  assert.equal((await run(locked)).value, '5');
});

test('edit types a number in the user\'s own format, and a text cell as given', { timeout: 30_000 }, async (t) => {
  for (const [dataType, typed] of [['Double', '1500,5'], ['String', '1500.5']]) {
    const s = await page(t, EDIT_DE());
    stub(t, deApi(s, dataType));
    await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
    await list.ACTIONS.edit[0](s, { row: 'probe one', column: 'Count', value: 1500.5, timeout: 2_000 });
    assert.equal((await s.page.evaluate(() => window.saved))[0], typed, dataType);
  }
});

test('edit refuses a cell that parsed another number than the one asked for, with nothing saved', { timeout: 30_000 }, async (t) => {
  const s = await page(t, EDIT_DE(100));
  stub(t, deApi(s, 'Double'));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.edit[0](s, { row: 'probe one', column: 'Count', value: 1500.5, timeout: 2_000 }), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.want === '1500.5' && e.evidence.got === '100');
  assert.deepEqual(await s.page.evaluate(() => [window.draft, window.saved, document.getElementById('ed').hidden]), [undefined, undefined, true], 'the editor is closed and no draft is left');
});

test('edit ends NOT_SAVED at once when its save raises a second marker of a text already on the page', { timeout: 30_000 }, async (t) => {
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-info') ? COUNT : { fields: { Count__c: { value: 1, displayValue: null } } }));
  const s = await page(t, EDIT.replace('Row Number 1 has 1 errors', 'Fix the errors and try saving again'));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await s.page.evaluate(() => { window.fail = true; });
  const t0 = Date.now();
  await assert.rejects(list.ACTIONS.edit[0](s, { row: 'probe one', column: 'Count', value: 5, timeout: 3_000 }),
    (e) => e.code === 'NOT_SAVED' && JSON.stringify(e.evidence.errors) === '["Fix the errors and try saving again"]');
  assert.ok(Date.now() - t0 < 2_500, `${Date.now() - t0} ms`);
});

test('a failed edit cancels its draft, so its markers do not stay, and says so', { timeout: 30_000 }, async (t) => {
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-info') ? COUNT : { fields: { Count__c: { value: 1, displayValue: null } } }));
  const s = await page(t, EDIT);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await s.page.evaluate(() => { window.fail = true; });
  await assert.rejects(list.ACTIONS.edit[0](s, { row: 'probe one', column: 'Count', value: 5, timeout: 3_000 }),
    (e) => e.code === 'NOT_SAVED' && e.evidence.draft === 'cancelled' && /draft was cancelled/.test(e.message));
  assert.deepEqual([await s.page.evaluate(() => window.cancelled), await s.page.locator('.err').count()], [true, 0]);
});

test('a failed edit stays NOT_SAVED when main shows a second Cancel, its cleanup in the evidence', { timeout: 30_000 }, async (t) => {
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-info') ? COUNT : { fields: { Count__c: { value: 1, displayValue: null } } }));
  const s = await page(t, EDIT.replace('<div role="main">', '<div role="main"><button>Cancel</button>'));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await s.page.evaluate(() => { window.fail = true; });
  await assert.rejects(list.ACTIONS.edit[0](s, { row: 'probe one', column: 'Count', value: 5, timeout: 2_000 }),
    (e) => e.code === 'NOT_SAVED' && /AMBIGUOUS/.test(e.evidence.cleanup));
});

test('an edit whose reads all fail on the network still cancels its draft', { timeout: 30_000 }, async (t) => {
  stub(t, async (_s, p) => { if (p.startsWith('/ui-api/list-info')) return COUNT; if (p.startsWith('/ui-api/object-info')) return { fields: {} }; throw new Error('page.evaluate: TypeError: Failed to fetch'); });
  const s = await page(t, EDIT);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.edit[0](s, { row: 'probe one', column: 'Count', value: 5, timeout: 1_000 }),
    (e) => /Failed to fetch/.test(e.message) && e.evidence.draft === 'cancelled');
  assert.equal(await s.page.evaluate(() => window.cancelled), true);
});

// A Kanban card whose "Tool" menu item loses its first click (the NOT_MOVED flake's likeliest cause, gate question 1):
// window.moved is the server's Kind__c, read through the stubbed api.call.
const BOARD = `<div role="main">${STATUS}${REDRAWS}<h2>Fruit (1)</h2><ul><li><a href="/lightning/r/${ID}/view">card</a>
<button>Change column for card.</button></li></ul></div>
<div role="menu"><div role="menuitem" tabindex="0" onclick="window.clicks = (window.clicks || 0) + 1; if (window.clicks > 1 && !window.never) window.moved = true">Tool</div></div>`;
const boardApi = (s) => async (_s, p) => {
  if (p.startsWith('/ui-api/list-info')) return INFO;
  if (p.startsWith('/ui-api/object-info')) return { fields: { Kind__c: { apiName: 'Kind__c', dataType: 'Picklist' } } };
  return { fields: { Kind__c: { value: (await s.page.evaluate(() => window.moved)) ? 'Tool' : 'Fruit', displayValue: null } } };
};

test('move clicks the column once more when neither a dialog nor a saved value follows within 3 s, and NOT_MOVED names what it saw', { timeout: 30_000 }, async (t) => {
  const s = await page(t, BOARD);
  stub(t, boardApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const r = await list.ACTIONS.move[0](s, { row: 'card', to: 'Tool', timeout: 6_000 });
  assert.deepEqual([r.field, await s.page.evaluate(() => window.clicks)], ['Kind__c', 2]);
  await s.page.evaluate(() => { window.moved = false; window.clicks = 0; window.never = true; });
  await assert.rejects(list.ACTIONS.move[0](s, { row: 'card', to: 'Tool', timeout: 5_000 }), (e) => e.code === 'NOT_MOVED'
    && JSON.stringify([e.evidence.dependencies, e.evidence.dialogShown, e.evidence.clickedAgain, e.evidence.toasts]) === '[false,false,true,[]]');
  assert.equal(await s.page.evaluate(() => window.clicks), 2, 'once more, not again and again');
});

// Each column draws two cards, and two more on a scroll to its end; Refresh answers in 1 s with the first two again
// (measured on a scratch org, 2026-12-30: a card that a hover drew was found, and gone at its click).
test('move waits out the cards that its Refresh takes away, and scrolls each column on to the card', { timeout: 60_000 }, async (t) => {
  const s = await page(t, `<div role="main">${STATUS.replace(/\d+ items?/, '12 items')}<button onclick="window.stale = true; setTimeout(draw, 1000)">Refresh</button><h2>Fruit (12)</h2><div id="board"></div></div>
<div role="menu"><div role="menuitem" tabindex="0" onclick="window.moved = window.row">Tool</div></div>
<script>const draw = () => { window.stale = false; board.innerHTML = ''; for (const col of ['a', 'b']) {
  const u = board.appendChild(document.createElement('ul')); u.style = 'height:40px;overflow-y:auto;margin:0'; let n = 0;
  const more = () => { for (const to = Math.min(6, n + 2); n < to;) { n += 1; u.insertAdjacentHTML('beforeend', '<li style="height:40px"><a href="/lightning/r/${ID}/view">' + col + n + '</a><button onclick="if (!window.stale) window.row = \\'' + col + n + '\\'">Change column for ' + col + n + '.</button></li>'); } };
  more(); u.onscroll = () => { if (u.scrollTop + u.clientHeight >= u.scrollHeight - 2) setTimeout(more, 200); }; } }; draw();</script>`);
  stub(t, boardApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await s.page.evaluate(() => { document.querySelector('ul').scrollTop = 1_000; });
  await s.page.getByRole('link', { name: 'a4' }).waitFor(); // drawn by a scroll, as a hover does
  for (const row of ['a4', 'b6']) {
    await s.page.evaluate(() => { window.moved = undefined; window.row = undefined; });
    assert.equal((await list.ACTIONS.move[0](s, { row, to: 'Tool', timeout: 8_000 })).to, 'Tool');
    assert.equal(await s.page.evaluate(() => window.moved), row);
  }
  await assert.rejects(list.ACTIONS.move[0](s, { row: 'c1', to: 'Tool', timeout: 20_000 }), { code: 'ROW_NOT_FOUND' });
});

// The retry still running when NOT_MOVED is thrown: a Tool item that hides on its click (the retry's click waits 10 s,
// then fails), or a Change column button that hides for 5 s (the retry clicks it after the throw).
const LATE = (tool, change) => `<div role="main">${STATUS}${REDRAWS}<h2>Fruit (1)</h2><ul><li><a href="/lightning/r/${ID}/view">card</a>
<button onclick="window.changes = (window.changes || 0) + 1; ${change}">Change column for card.</button></li></ul></div>
<div role="menu"><div role="menuitem" tabindex="0" onclick="window.clicks = (window.clicks || 0) + 1; ${tool}">Tool</div></div>
<script>document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.esc = true; });</script>`;

test('once move has thrown NOT_MOVED, its retry clicks no menu item and presses no Escape', { timeout: 50_000 }, async (t) => {
  stub(t, async (_s, p) => {
    if (p.startsWith('/ui-api/list-info')) return INFO;
    if (p.startsWith('/ui-api/object-info')) return { fields: { Kind__c: { apiName: 'Kind__c', dataType: 'Picklist' } } };
    return { fields: { Kind__c: { value: 'Fruit', displayValue: null } } };
  });
  const run = async (body) => {
    const s = await page(t, body);
    await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
    await assert.rejects(list.ACTIONS.move[0](s, { row: 'card', to: 'Tool', timeout: 3_500 }), { code: 'NOT_MOVED' });
    await new Promise((r) => { setTimeout(r, 11_000); }); // past the retry's 10 s click wait
    return s.page.evaluate(() => [window.changes, window.clicks, !!window.esc]);
  };
  const [esc, click] = await Promise.all([run(LATE("this.style.display = 'none'", '')), run(LATE('', 'this.hidden = true; setTimeout(() => { this.hidden = false; }, 5000)'))]);
  assert.deepEqual(esc, [2, 1, false], 'no Escape after the throw');
  assert.deepEqual(click, [2, 1, false], 'no menu click after the throw');
});

// A card whose Tool item opens Edit Dependencies loading for 800 ms: a Done before its picklists show saves nothing.
const DEPS = `<div role="main">${STATUS}${REDRAWS}<h2>Fruit (1)</h2><ul><li><a href="/lightning/r/${ID}/view">card</a>
<button>Change column for card.</button></li></ul></div>
<div role="menu"><div role="menuitem" tabindex="0" onclick="open_()">Tool</div></div>
<script>function open_() { document.body.insertAdjacentHTML('beforeend', '<div role=dialog aria-modal=true id=dd><h1>Edit Dependencies</h1><div role=status id=ld>Loading</div><button onclick=done()>Done</button></div>');
setTimeout(() => { document.getElementById('ld').outerHTML = '<input role=combobox aria-label=Detail>'; }, 800); }
function done() { if (document.querySelector('#dd [role=combobox]')) window.moved = true; else window.early = true; document.getElementById('dd').remove(); }</script>`;

test('move clicks Done only once the dependencies dialog shows its picklists', { timeout: 30_000 }, async (t) => {
  const s = await page(t, DEPS);
  stub(t, boardApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const r = await list.ACTIONS.move[0](s, { row: 'card', to: 'Tool', timeout: 5_000 });
  assert.deepEqual([r.dependencies, await s.page.evaluate(() => window.early)], [true, undefined]);
});

test('move does not choose the column again while the dependencies dialog is still loading after 3 s', { timeout: 30_000 }, async (t) => {
  const slow = DEPS.replace('}, 800); }', '}, 3800); }').replace('function open_() {', 'function open_() { if (document.getElementById(\'dd\')) return;').replace('<button>Change column for card.</button>', '<button onclick="window.changes = (window.changes || 0) + 1">Change column for card.</button>');
  const s = await page(t, slow);
  stub(t, boardApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const r = await list.ACTIONS.move[0](s, { row: 'card', to: 'Tool', timeout: 8_000 });
  assert.deepEqual([r.dependencies, await s.page.evaluate(() => window.changes)], [true, 1], 'one menu click');
});

// Two rows of Count: the editor's "Update 2 selected items" ticks only on a click on its label; Apply then Save writes
// window.saved, every row when it was ticked and only the first when not (or always, with window.firstOnly).
const ID2 = 'a03000000000002AAA';
const MASS_ROW = (id, n) => `<tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${id}/view">probe ${n}</a></th>
<td><input type="checkbox" aria-label="Select item ${n}" onchange="count()"></td><td><button onclick="window.row = '${id}'; document.getElementById('ed').hidden = false">Edit Count</button></td></tr>`;
const MASS = `<div role="main"><div role="status" aria-label="All" id="st">2 items</div>
<table role="grid" aria-label="All"><tr><th role="columnheader">Count</th></tr>${MASS_ROW(ID, 1)}${MASS_ROW(ID2, 2)}</table>
<button onclick="window.saved = window.applied">Save</button><button>Cancel</button></div>
<div role="dialog" aria-label="Edit Count" id="ed" hidden><input type="number" id="v">
<input type="checkbox" id="all" aria-label="Update 2 selected items" onclick="return false"><span onclick="document.getElementById('all').checked = true">Update 2 selected items</span>
<button onclick="window.applied = { v: document.getElementById('v').value, all: document.getElementById('all').checked && !window.firstOnly }; document.getElementById('ed').hidden = true">Apply</button></div>
<script>function count() { const n = document.querySelectorAll('[aria-label^="Select item"]:checked').length; document.getElementById('st').textContent = n ? n + ' items selected' : '2 items'; }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.getElementById('ed').hidden = true; }); </script>`;
const massApi = (s) => async (_s, p) => {
  if (p.startsWith('/ui-api/list-info')) return COUNT;
  const w = await s.page.evaluate(() => window.saved);
  const held = w && (p.includes(ID) || w.all) ? Number(w.v) : 1;
  return { fields: { Count__c: { value: held, displayValue: null } } };
};

test('massEdit ticks "Update N selected items" by its label and confirms every record on the server', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS);
  stub(t, massApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const r = await list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 2_000 });
  assert.deepEqual([r.recordIds, r.field, await s.page.evaluate(() => window.saved.all)], [[ID, ID2], 'Count__c', true]);
});

// A write took the one row that only held the text: "probe 1" deleted probe 10, "Acme" the row whose Parent says Acme.
const BIN = (rows) => `<div role="main"><div role="status" aria-label="All">2 items</div><table role="grid" aria-label="All"><tr><th role="columnheader">Acme column</th></tr>${rows.map(([id, name, cell, object = 'SfUiProbe__c']) => `<tr id="r${id}">
<th role="rowheader"><a href="/lightning/r/${object}/${id}/view">${name}</a></th><td>${cell}</td><td><input type="checkbox" aria-label="Select item"></td><td><button onclick="window.at = '${id}'; document.getElementById('menu').hidden = false">Show Actions</button></td></tr>`).join('')}</table></div>
<div role="menu" id="menu" hidden><a href="#" role="menuitem" onclick="document.getElementById('del').hidden = false; return false">Delete</a></div>
<div role="dialog" aria-modal="true" id="del" hidden><button onclick="window.gone = window.at; document.getElementById('r' + window.at).remove(); document.getElementById('del').hidden = true; document.getElementById('menu').hidden = true">Delete</button></div>`;
async function bin(t, rows) {
  const s = await page(t, BIN(rows));
  stub(t, async (_s, p) => {
    if (!p.startsWith('/ui-api/records/')) return INFO;
    if (p.includes(await s.page.evaluate(() => window.gone))) throw Object.assign(new Error('404'), { code: 'API_ERROR', evidence: { status: 404 } });
    return {};
  });
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  return s;
}
const deleted = (s) => s.page.evaluate(() => window.gone);

test('delete refuses a row whose name only holds the text, or whose other cell is the text, and names the candidates', { timeout: 30_000 }, async (t) => {
  const s = await bin(t, [[ID, 'probe 10', 'x'], [ID2, 'Globex', 'Acme']]);
  await assert.rejects(list.ACTIONS.delete[0](s, { row: 'probe 1', timeout: 500 }), (e) => e.code === 'ROW_NOT_FOUND'
    && JSON.stringify(e.evidence.candidates.map((x) => [x.recordId, x.name])) === JSON.stringify([[ID, 'probe 10']]));
  await assert.rejects(list.ACTIONS.delete[0](s, { row: 'Acme', timeout: 500 }), (e) => e.code === 'ROW_NOT_FOUND' && e.evidence.candidates[0].recordId === ID2);
  await assert.rejects(list.ACTIONS.delete[0](s, { row: 'nobody', timeout: 500 }), (e) => e.code === 'ROW_NOT_FOUND' && !e.evidence.candidates.length && /probe 10/.test(e.evidence.snapshot));
  assert.equal(await deleted(s), undefined, 'nothing was deleted');
  const many = await bin(t, Array.from({ length: 12 }, (_, i) => [`a030000000000${10 + i}AAA`, `probe 1${i}`, 'x']));
  await assert.rejects(list.ACTIONS.delete[0](many, { row: 'probe', timeout: 500 }), (e) => e.code === 'ROW_NOT_FOUND' && e.evidence.candidates.length === 10);
});

test('delete takes the row of that exact name beside one that holds it, and of two rows of one name only the one its Id gives', { timeout: 30_000 }, async (t) => {
  const s = await bin(t, [[ID2, 'probe 10', 'probe 1'], [ID, 'probe 1', 'x']]);
  assert.equal((await list.ACTIONS.delete[0](s, { row: 'probe  1 ', timeout: 2_000 })).deleted, ID, 'spaces collapse, as the page shows them');
  for (const id of [ID2, ID2.slice(0, 15)]) {
    const twins = await bin(t, [[ID, 'twin', 'x'], [ID2, 'twin', 'y']]);
    await assert.rejects(list.ACTIONS.delete[0](twins, { row: 'twin', timeout: 500 }), (e) => e.code === 'AMBIGUOUS_ROW' && e.evidence.candidates.map((x) => x.recordId).join() === `${ID},${ID2}`);
    assert.equal((await list.ACTIONS.delete[0](twins, { row: id, timeout: 2_000 })).deleted, ID2, id);
  }
});

test('a record name of 15 letters is a name, not an Id that every link of its object holds', { timeout: 30_000 }, async (t) => {
  const s = await bin(t, [[ID, 'ServiceContract', 'x', 'ServiceContract'], [ID2, 'other', 'y', 'ServiceContract']]);
  assert.equal((await list.ACTIONS.delete[0](s, { row: 'ServiceContract', timeout: 2_000 })).deleted, ID);
});

test('select waits for a row that renders late', { timeout: 30_000 }, async (t) => {
  stub(t, LISTS);
  const s = await page(t, TABLE().replace('>probe one<', ' id="late">probe<'));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await s.page.evaluate(() => { setTimeout(() => { document.getElementById('late').textContent = 'probe one'; }, 1_500); });
  assert.deepEqual((await list.ACTIONS.select[0](s, { rows: ['probe one'], timeout: 5_000 })).recordIds, [ID]);
});

test('edit and massEdit act on the rows of those names beside a row that holds one, and massEdit unticks a row its save renamed', { timeout: 30_000 }, async (t) => {
  const body = MASS.replace('</table>', `${MASS_ROW('a03000000000010AAA', 10)}</table>`);
  const s = await page(t, body.replace('window.saved = window.applied', "window.saved = window.applied; document.querySelector('th a').textContent = 'renamed'"));
  stub(t, massApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const r = await list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 2_000 });
  assert.deepEqual([r.recordIds, await s.page.evaluate(() => window.row), await ticks(s)], [[ID, ID2], ID, [false, false, false]]);
  await assert.rejects(list.ACTIONS.massEdit[0](s, { rows: ['nobody', 'probe 2'], column: 'Count', value: 6, timeout: 500 }), { code: 'ROW_NOT_FOUND' });
  const one = await page(t, body.replace("document.getElementById('ed').hidden = false", "document.getElementById('ed').hidden = false; document.getElementById('v').onkeydown = (e) => { if (e.key === 'Enter') { window.applied = { v: e.target.value }; document.getElementById('ed').hidden = true; } }")
    .replace('<input type="checkbox" id="all" aria-label="Update 2 selected items" onclick="return false">', ''));
  stub(t, massApi(one));
  await one.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  assert.equal((await list.ACTIONS.edit[0](one, { row: 'probe 1', column: 'Count', value: 5, timeout: 2_000 })).recordId, ID);
  assert.equal(await one.page.evaluate(() => window.row), ID);
});

test('massEdit unticks a row that was drawn after the call began', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS);
  stub(t, massApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await s.page.evaluate(() => {
    const row = [...document.querySelectorAll('tr')].find((r) => /probe 2/.test(r.textContent));
    const [home, next] = [row.parentNode, row.nextSibling];
    row.remove();
    setTimeout(() => home.insertBefore(row, next), 1_000);
  });
  const r = await list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 5_000 });
  assert.deepEqual([r.recordIds, await ticks(s)], [[ID, ID2], [false, false]]);
});

test('massEdit fails NOT_SAVED naming the record the save left, and refuses rows not named before ticking', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS);
  stub(t, massApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await s.page.evaluate(() => { window.firstOnly = true; });
  await assert.rejects(list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 1_000 }), (e) => e.code === 'NOT_SAVED' && e.evidence.recordId === ID2);
  const other = await page(t, MASS);
  await other.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await other.page.getByRole('checkbox', { name: 'Select item 2' }).check();
  await assert.rejects(list.ACTIONS.massEdit[0](other, { rows: ['probe 1'], column: 'Count', value: 5, timeout: 1_000 }), (e) => e.code === 'OTHER_ROWS_SELECTED' && e.evidence.others.join() === 'probe 2');
  assert.equal(await other.page.getByRole('checkbox', { name: 'Select item 1' }).isChecked(), false);
});

// Change Owner's dialog: typing lists two users, the notification box starts ticked, Submit sets window.owner (unless
// window.ignore) and records what it sent in window.sent. Escape does not close it, its Cancel does (as on the org).
const OWNER = `<div role="main"><div role="status" aria-label="All" id="st">1 item</div>
<button onclick="document.body.insertAdjacentHTML('beforeend', document.getElementById('co').innerHTML)">Change Owner</button>
<table role="grid" aria-label="All"><tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${ID}/view">probe one</a></th>
<td><input type="checkbox" aria-label="Select item 1" onchange="document.getElementById('st').textContent = this.checked ? '1 item selected' : '1 item'"></td></tr></table></div>
<template id="co"><div role="dialog" aria-modal="true" aria-label="Change Owner" id="dlg">
<input role="combobox" aria-label="Select New Owner" oninput="document.getElementById('lb').hidden = false">
<div role="listbox" id="lb" hidden><div role="option" onclick="pick(this)">Probe Platform Two</div><div role="option" onclick="pick(this)">Probe Platform</div></div>
<input type="checkbox" id="mail" aria-label="Send notification email" checked>
<button onclick="document.getElementById('dlg').remove()">Cancel</button>
<button onclick="window.sent = { owner: window.picked, mail: document.getElementById('mail').checked }; if (!window.ignore) window.owner = window.picked; document.getElementById('dlg').remove()">Submit</button></div></template>
<script>function pick(o) { window.picked = o.textContent; document.getElementById('lb').hidden = true; }</script>`;
const ownerApi = (s) => async (_s, p) => {
  if (p.startsWith('/ui-api/list-info')) return INFO;
  if (p.startsWith('/ui-api/list-records')) return { records: [{ id: ID }] };
  const name = (await s.page.evaluate(() => window.owner)) || 'User User';
  return { fields: { OwnerId: { value: name === 'User User' ? '005000000000001AAA' : '005000000000002AAA' }, Owner: { value: { fields: { Name: { value: name } } } } } };
};

test('changeOwner picks the exact user, unticks the notification email unless notify, and confirms the owner on the server', { timeout: 30_000 }, async (t) => {
  const s = await page(t, OWNER);
  stub(t, ownerApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const r = await list.ACTIONS.changeOwner[0](s, { rows: ['probe one'], owner: 'Probe Platform', timeout: 2_000 });
  assert.deepEqual([r.ownerId, r.notify, await s.page.evaluate(() => window.sent)], ['005000000000002AAA', false, { owner: 'Probe Platform', mail: false }]);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await list.ACTIONS.changeOwner[0](s, { rows: ['probe one'], owner: 'Probe Platform', notify: true, timeout: 2_000 });
  assert.equal(await s.page.evaluate(() => window.sent.mail), true, 'notify keeps the email');
});

test('changeOwner fails OWNER_NOT_CHANGED when the server keeps the old owner, and NOTIFY_NOT_SET before Submit when the email box will not change', { timeout: 30_000 }, async (t) => {
  const s = await page(t, OWNER);
  stub(t, ownerApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await s.page.evaluate(() => { window.ignore = true; });
  await assert.rejects(list.ACTIONS.changeOwner[0](s, { rows: ['probe one'], owner: 'Probe Platform', timeout: 1_000 }), (e) => e.code === 'OWNER_NOT_CHANGED' && e.evidence.recordId === ID);
  const stuck = await page(t, OWNER.replace('checked>', 'checked onclick="return false">'));
  await stuck.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.changeOwner[0](stuck, { rows: ['probe one'], owner: 'Probe Platform', timeout: 1_000 }), { code: 'NOTIFY_NOT_SET' });
  assert.equal(await stuck.page.evaluate(() => window.sent), undefined, 'nothing submitted');
  assert.equal(await stuck.page.locator('#dlg').count(), 0, 'the dialog is closed');
});

test('changeOwner whose dialog stays open after Submit carries the dialog\'s reason, then closes it', { timeout: 30_000 }, async (t) => {
  const s = await page(t, OWNER.replace("document.getElementById('dlg').remove()\">Submit", "if (window.ignore) document.getElementById('dlg').insertAdjacentHTML('beforeend', '<p>Error: this user cannot own the record</p>'); else document.getElementById('dlg').remove()\">Submit"));
  stub(t, ownerApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await s.page.evaluate(() => { window.ignore = true; });
  await assert.rejects(list.ACTIONS.changeOwner[0](s, { rows: ['probe one'], owner: 'Probe Platform', timeout: 1_000 }), (e) => e.code === 'OWNER_NOT_CHANGED' && /cannot own the record/.test(e.evidence.dialog));
  assert.equal(await s.page.locator('#dlg').count(), 0, 'the dialog is closed');
});

test('massEdit on a column whose editor has no one box is EDITOR_UNSUPPORTED, its editor closed', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS.replace('<input type="number" id="v">', ''));
  stub(t, massApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 1_000 }), { code: 'EDITOR_UNSUPPORTED' });
  assert.equal(await s.page.locator('#ed').isVisible(), false, 'the editor is closed');
});

// A Level picklist cell: its editor is a combobox whose option closes the editor; Save keeps the picked option.
const PICK = `<div role="main"><div role="status" aria-label="All">1 item</div>
<table role="grid" aria-label="All"><tr><th role="columnheader">Level</th></tr>
<tr><th role="rowheader"><a href="/lightning/r/SfUiDyn__c/${ID}/view">dyn one</a></th>
<td><button onclick="document.getElementById('ed').hidden = false">Edit Level</button></td></tr></table>
<button onclick="window.saved = window.draft">Save</button><button>Cancel</button></div>
<div role="dialog" aria-label="Edit Level" id="ed" hidden><input role="combobox" aria-label="Level" onclick="document.getElementById('lb').hidden = false">
<div role="listbox" id="lb" hidden><div role="option" onclick="pick(null)">--None--</div><div role="option" onclick="pick('Low')">Low</div><div role="option" onclick="pick('High')">High</div></div></div>
<script>function pick(v) { window.draft = v; document.getElementById('lb').hidden = true; document.getElementById('ed').hidden = true; }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.getElementById('ed').hidden = true; }); </script>`;

const LEVEL = { fields: { Level__c: { apiName: 'Level__c', dataType: 'Picklist' } } };
test('edit picks a picklist cell\'s option, an empty value as --None--, and the server must hold it', { timeout: 40_000 }, async (t) => {
  const s = await page(t, PICK);
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-info') ? { ...INFO, displayColumns: [{ label: 'Level', fieldApiName: 'Level__c' }] }
    : p.startsWith('/ui-api/object-info') ? LEVEL : { fields: { Level__c: { value: (await s.page.evaluate(() => window.saved)) ?? null, displayValue: null } } }));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiDyn__c/list?filterName=All`);
  assert.equal((await list.ACTIONS.edit[0](s, { row: 'dyn one', column: 'Level', value: 'High', timeout: 2_000 })).field, 'Level__c');
  assert.equal(await s.page.evaluate(() => window.saved), 'High');
  await list.ACTIONS.edit[0](s, { row: 'dyn one', column: 'Level', value: '', timeout: 2_000 });
  assert.equal(await s.page.evaluate(() => window.saved), null, '--None--');
  await assert.rejects(list.ACTIONS.edit[0](s, { row: 'dyn one', column: 'Level', value: 'Medium', timeout: 1_000 }), { code: 'NOT_FOUND' });
  assert.equal(await s.page.locator('#ed').isVisible(), false, 'an option not listed: the editor is closed');
});

// A lookup cell's editor is one combobox too (Opportunity Account Name, gate M4): only a Picklist field takes the option.
test('edit refuses a lookup cell EDITOR_UNSUPPORTED at once, though its editor is one combobox', { timeout: 30_000 }, async (t) => {
  const s = await page(t, PICK.replace(/Level/g, 'Account Name').replace('>High<', '>Acme<'));
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-info') ? { ...INFO, displayColumns: [{ label: 'Account Name', fieldApiName: 'Account.Name' }] }
    : p.startsWith('/ui-api/object-info') ? LEVEL : { fields: {} }));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiDyn__c/list?filterName=All`);
  const t0 = Date.now();
  await assert.rejects(list.ACTIONS.edit[0](s, { row: 'dyn one', column: 'Account Name', value: 'Globex', timeout: 2_000 }), { code: 'EDITOR_UNSUPPORTED' });
  assert.ok(Date.now() - t0 < 3_000, `at once, ${Date.now() - t0} ms`);
});

// Lightning shows no "Update 1 selected items" for one row (gate M2): refused before the page is touched.
test('massEdit with one row, or one row named twice, is BAD_ARGS before any page read; two rows are not', { timeout: 30_000 }, async () => {
  for (const rows of [['probe 1'], ['probe 1', 'probe 1']]) {
    await assert.rejects(list.run({}, 'massEdit', { rows, column: 'Count', value: 5 }), (e) => e.code === 'BAD_ARGS' && /two or more different rows/.test(e.message));
  }
  assert.doesNotThrow(() => list.check({ action: 'massEdit', rows: ['probe 1', 'probe 2'], column: 'Count', value: 5 }));
});

// A row named twice beside another (gate G1): Lightning shows "Update 2 selected items", so the rows are the distinct ones.
test('massEdit with one row named twice beside another edits the two rows', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS);
  stub(t, massApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const r = await list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 2_000 });
  assert.deepEqual([r.recordIds, await s.page.evaluate(() => window.saved.all)], [[ID, ID2], true]);
});

// Rows a massEdit or changeOwner ticked would make the next action on other rows OTHER_ROWS_SELECTED (gate G2).
const ticks = (s) => s.page.evaluate(() => [...document.querySelectorAll('[aria-label^="Select item"]')].map((b) => b.checked));
test('massEdit and changeOwner untick the rows they ticked, on success and on a failure; a row ticked before stays ticked', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS);
  stub(t, massApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 2_000 });
  assert.deepEqual(await ticks(s), [false, false], 'after a save');
  await s.page.getByRole('checkbox', { name: 'Select item 1' }).check();
  await s.page.evaluate(() => { window.firstOnly = true; });
  await assert.rejects(list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 6, timeout: 1_000 }), { code: 'NOT_SAVED' });
  assert.deepEqual(await ticks(s), [true, false], 'after a failure: the row ticked before stays');
  const o = await page(t, OWNER2);
  stub(t, ownerApi(o));
  await o.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await list.ACTIONS.changeOwner[0](o, { rows: ['probe 1', 'probe 2'], owner: 'Probe Platform', timeout: 2_000 });
  assert.deepEqual(await ticks(o), [false, false], 'after a change of owner');
  await list.ACTIONS.select[0](o, { rows: ['probe 1', 'probe 2'] });
  assert.deepEqual(await ticks(o), [true, true], 'select keeps its rows');
});

// On the org Lightning clears every tick after Change Owner's Submit, the caller's row too (gate N2): the result names it.
test('changeOwner names the rows ticked before it that Lightning unticked; a massEdit that keeps them names none', { timeout: 30_000 }, async (t) => {
  const o = await page(t, OWNER2.replace('<button onclick="window.sent', '<button onclick="document.querySelectorAll(\'[aria-label^=&quot;Select item&quot;]\').forEach((b) => { b.checked = false; }); count(); window.sent'));
  stub(t, ownerApi(o));
  await o.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await o.page.getByRole('checkbox', { name: 'Select item 1' }).check();
  const r = await list.ACTIONS.changeOwner[0](o, { rows: ['probe 1', 'probe 2'], owner: 'Probe Platform', timeout: 2_000 });
  assert.deepEqual([r.unticked, await ticks(o)], [['probe 1'], [false, false]]);
  const s = await page(t, MASS);
  stub(t, massApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await s.page.getByRole('checkbox', { name: 'Select item 1' }).check();
  const m = await list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 2_000 });
  assert.deepEqual([m.unticked, await ticks(s)], [undefined, [true, false]]);
});

// The first of two records deleted after it was selected (gate M3): the second is still read, saved or changed.
const { SfUiError } = require('../src/errors');
const gone = (p) => { if (p.includes(ID)) throw new SfUiError('API_ERROR', `GET ${p} as user answered 404 NOT_FOUND`, { status: 404 }); };
test('massEdit confirms every record when one is gone: NOT_SAVED names it gone and the one saved, and cancels the draft', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS);
  const real = massApi(s);
  stub(t, async (_s, p) => { gone(p); return real(_s, p); });
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 1_000 }), (e) => e.code === 'NOT_SAVED'
    && e.evidence.gone === true && e.evidence.recordId === ID && e.evidence.draft === 'cancelled' && /1 of 2 confirmed/.test(e.message)
    && JSON.stringify(e.evidence.records) === JSON.stringify([{ recordId: ID, confirmed: false, gone: true }, { recordId: ID2, confirmed: true, holds: { value: 5, displayValue: null } }]));
});

const OWNER2 = OWNER.replace(/<table[\s\S]*<\/table>/, `<table role="grid" aria-label="All">${MASS_ROW(ID, 1)}${MASS_ROW(ID2, 2)}</table>`).replace('>1 item<', '>2 items<')
  .replace('<script>', '<script>function count() { const n = document.querySelectorAll(\'[aria-label^="Select item"]:checked\').length; document.getElementById(\'st\').textContent = n ? n + \' items selected\' : \'2 items\'; } ');
test('changeOwner reads the owner of every record: one gone is OWNER_NOT_CHANGED naming it gone and the one changed', { timeout: 30_000 }, async (t) => {
  const s = await page(t, OWNER2);
  const real = ownerApi(s);
  stub(t, async (_s, p) => { gone(p); return real(_s, p); });
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.changeOwner[0](s, { rows: ['probe 1', 'probe 2'], owner: 'Probe Platform', timeout: 1_000 }), (e) => e.code === 'OWNER_NOT_CHANGED'
    && e.evidence.gone === true && e.evidence.recordId === ID && /1 of 2 confirmed/.test(e.message)
    && JSON.stringify(e.evidence.records) === JSON.stringify([{ recordId: ID, confirmed: false, gone: true }, { recordId: ID2, confirmed: true, holds: { ownerId: '005000000000002AAA', name: 'Probe Platform' } }]));
});

// Rows already owned by the target: a change to them confirms nothing.
test('changeOwner refuses before Submit when every row already has the owner, and names the rows that had it when some do', { timeout: 30_000 }, async (t) => {
  const s = await page(t, OWNER);
  stub(t, ownerApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await s.page.evaluate(() => { window.owner = 'Probe Platform'; });
  await assert.rejects(list.ACTIONS.changeOwner[0](s, { rows: ['probe one'], owner: 'Probe Platform', timeout: 1_000 }), (e) => e.code === 'OWNER_ALREADY_SET' && e.evidence.recordIds.join() === ID);
  assert.deepEqual([await s.page.evaluate(() => window.sent), await s.page.locator('#dlg').count()], [undefined, 0], 'nothing submitted, the dialog closed');
  const two = await page(t, OWNER2);
  const real = ownerApi(two);
  stub(t, async (_s, p) => { const r = await real(_s, p); if (p.includes(ID)) r.fields.Owner.value.fields.Name.value = 'Probe Platform'; return r; });
  await two.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const r = await list.ACTIONS.changeOwner[0](two, { rows: ['probe 1', 'probe 2'], owner: 'Probe Platform', timeout: 1_000 });
  assert.deepEqual([r.recordIds, r.already, await two.page.evaluate(() => window.sent.owner)], [[ID, ID2], [ID], 'Probe Platform']);
});

// A picklist column in a mass edit (measured on the org, probe-pickmass P1): the option leaves the editor open, then
// "Update 2 selected items" and Apply, as for a number.
const MASS_PICK = MASS.replace('<input type="number" id="v">', '<input role="combobox" aria-label="Count" id="v" onclick="document.getElementById(\'lb\').hidden = false">'
  + '<div role="listbox" id="lb" hidden><div role="option" onclick="document.getElementById(\'v\').value = \'High\'; this.parentNode.hidden = true">High</div></div>');
test('massEdit picks a picklist column\'s option, ticks "Update N selected items" and confirms every record', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS_PICK);
  stub(t, async (_s, p) => {
    if (p.startsWith('/ui-api/list-info')) return COUNT;
    if (p.startsWith('/ui-api/object-info')) return { fields: { Count__c: { apiName: 'Count__c', dataType: 'Picklist' } } };
    const w = await s.page.evaluate(() => window.saved);
    return { fields: { Count__c: { value: w && (p.includes(ID) || w.all) ? w.v : 'Low', displayValue: null } } };
  });
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const r = await list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 'High', timeout: 2_000 });
  assert.deepEqual([r.recordIds, await s.page.evaluate(() => window.saved)], [[ID, ID2], { v: 'High', all: true }]);
});

// A cell that already holds the value makes no draft, so there is no Save (measured on the org, probe-pickmass Q7: text
// and picklist each ended NOT_FOUND "Save" after 11 s). One rule for every kind: refused before the editor opens.
test('edit and massEdit to the value every record already holds are VALUE_ALREADY_SET at once, with no editor opened', { timeout: 30_000 }, async (t) => {
  const s = await page(t, PICK);
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-info') ? { ...INFO, displayColumns: [{ label: 'Level', fieldApiName: 'Level__c' }] }
    : p.startsWith('/ui-api/object-info') ? LEVEL : { fields: { Level__c: { value: 'High', displayValue: 'High' } } }));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiDyn__c/list?filterName=All`);
  const t0 = Date.now();
  await assert.rejects(list.ACTIONS.edit[0](s, { row: 'dyn one', column: 'Level', value: 'High', timeout: 2_000 }), (e) => e.code === 'VALUE_ALREADY_SET' && e.evidence.recordIds.join() === ID);
  assert.ok(Date.now() - t0 < 2_000, `at once, ${Date.now() - t0} ms`);
  assert.equal(await s.page.locator('#ed').isVisible(), false, 'no editor opened');
  const text = await page(t, EDIT);
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-info') ? COUNT : { fields: { Count__c: { value: 5, displayValue: null } } }));
  await text.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.edit[0](text, { row: 'probe one', column: 'Count', value: 5, timeout: 2_000 }), { code: 'VALUE_ALREADY_SET' });
  const mass = await page(t, MASS);
  stub(t, massApi(mass)); // both hold 1 before a save
  await mass.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.massEdit[0](mass, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 1, timeout: 2_000 }), (e) => e.code === 'VALUE_ALREADY_SET' && e.evidence.recordIds.length === 2);
});

test('massEdit fails NOT_SAVED when "Update N selected items" will not tick, before Apply, its editor closed', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS.replace('<span onclick="document.getElementById(\'all\').checked = true">', '<span>'));
  stub(t, massApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 1_000 }), (e) => e.code === 'NOT_SAVED' && /did not tick/.test(e.message));
  assert.deepEqual([await s.page.evaluate(() => window.applied), await s.page.locator('#ed').isVisible()], [undefined, false], 'not applied, editor closed');
});

test('changeOwner takes notify; the other actions refuse it', () => {
  assert.doesNotThrow(() => list.check({ action: 'changeOwner', rows: ['a'], owner: 'Probe Platform', notify: true }));
  assert.throws(() => list.check({ action: 'mass', rows: ['a'], button: 'Change Owner', notify: true }), { code: 'BAD_ARGS' });
});

// On the org a row header's link sits in a shadow root, where querySelector does not reach (probe-ticked: no a[href]).
const SHADOW = MASS.replace(/<a href="([^"]+)">(probe \d)<\/a>/g, '<x-link data-href="$1">$2</x-link>')
  .replace('<script>', '<script>customElements.define(\'x-link\', class extends HTMLElement { connectedCallback() { const a = document.createElement(\'a\'); a.href = this.dataset.href; a.textContent = this.textContent; this.textContent = \'\'; this.attachShadow({ mode: \'open\' }).append(a); } }); ');
test('massEdit on two named rows already ticked is not refused when their links sit in a shadow root', { timeout: 30_000 }, async (t) => {
  const s = await page(t, SHADOW);
  stub(t, massApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  for (const n of [1, 2]) await s.page.getByRole('checkbox', { name: `Select item ${n}` }).check();
  const r = await list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 2_000 });
  assert.deepEqual(r.recordIds, [ID, ID2]);
});

// On the org the status line can lag a ticked row for a moment (list.test.js mass, 1 run in 3: it read 0 selected).
test('mass refuses a ticked row not named while the status line does not yet count it', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS);
  stub(t, massApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await s.page.evaluate(() => { document.querySelector('[aria-label="Select item 2"]').checked = true; }); // no change event: the status still reads 2 items
  await assert.rejects(list.ACTIONS.mass[0](s, { rows: ['probe 1'], button: 'Change Owner', timeout: 1_000 }), (e) => e.code === 'OTHER_ROWS_SELECTED' && e.evidence.others.join() === 'probe 2');
});

// edit on one of two ticked rows opens the mass editor (gate G2, measured on the org: probe-measure A): its box left
// unticked, Apply then Save writes that row only.
test('edit on a row while two rows are ticked applies to that row only and leaves the other ticked row as it was', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS);
  stub(t, async (_s, p) => {
    if (p.startsWith('/ui-api/list-info')) return COUNT;
    const { w, row } = await s.page.evaluate(() => ({ w: window.saved, row: window.row }));
    return { fields: { Count__c: { value: w && (w.all || p.includes(`/${row}?`)) ? Number(w.v) : 1, displayValue: null } } };
  });
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await list.ACTIONS.select[0](s, { rows: ['probe 1', 'probe 2'] });
  const r = await list.ACTIONS.edit[0](s, { row: 'probe 2', column: 'Count', value: 7, timeout: 2_000 });
  const other = (await api.call(s, `/ui-api/records/${ID}?fields=SfUiProbe__c.Count__c`)).fields.Count__c.value;
  assert.deepEqual([r.recordId, other, await s.page.evaluate(() => window.saved.all), await s.page.locator('#ed').isVisible()], [ID2, 1, false, false]);
});

test('an edit with no Save to click closes its cell editor', { timeout: 40_000 }, async (t) => {
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-info') ? COUNT : { fields: { Count__c: { value: 1, displayValue: null } } }));
  const s = await page(t, `${EDIT.replace(/<button onclick="if \(window.fail\)[^\n]*\n/, '')}<script>document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.getElementById('ed').hidden = true; });</script>`);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.edit[0](s, { row: 'probe one', column: 'Count', value: 5, timeout: 1_000 }), (e) => e.code === 'NOT_FOUND' && e.evidence.name === 'Save');
  assert.equal(await s.page.locator('#ed').isVisible(), false, 'the editor is closed');
});

// A record the session user can no longer see answers it 404, as a deleted one does (gate G3, probe-unseen): admin reads
// it once more, and that read decides between unseen and gone.
const hidden = (real, adminToo) => async (_s, p, o) => { if (p.includes(ID) && p.startsWith('/ui-api/records') && (o?.as !== 'admin' || adminToo)) gone(p); return real(_s, p); };
test('a record that answers 404 to the session user is confirmed by admin\'s read as unseen, and is gone only when admin gets 404 too', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS);
  stub(t, hidden(massApi(s)));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const m = await list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 2_000 });
  assert.deepEqual([m.recordIds, m.unseen], [[ID, ID2], [ID]]);
  const o = await page(t, OWNER2);
  stub(t, hidden(ownerApi(o)));
  await o.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const r = await list.ACTIONS.changeOwner[0](o, { rows: ['probe 1', 'probe 2'], owner: 'Probe Platform', timeout: 2_000 });
  assert.deepEqual([r.recordIds, r.unseen], [[ID, ID2], [ID]]);
  const g = await page(t, OWNER2);
  stub(t, hidden(ownerApi(g), true));
  await g.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.changeOwner[0](g, { rows: ['probe 1', 'probe 2'], owner: 'Probe Platform', timeout: 1_000 }), (e) => e.code === 'OWNER_NOT_CHANGED' && e.evidence.gone === true && e.evidence.recordId === ID);
});

// The user's read answers 404 and admin's read holds the old value or owner (gate N4, N5): a failure, marked unseen.
const oldToAdmin = (real, old) => async (_s, p, o) => { if (p.includes(ID) && p.startsWith('/ui-api/records')) { if (o?.as !== 'admin') gone(p); return old; } return real(_s, p); };
const unseenFail = (code, holds) => (e) => e.code === code && e.evidence.recordId === ID && e.evidence.unseen === true && /session user's read answered 404/.test(e.message)
  && JSON.stringify(e.evidence.records[0]) === JSON.stringify({ recordId: ID, confirmed: false, holds, unseen: true });
test('a record unseen by the session user whose admin read holds the old value or owner fails, and says the value is admin\'s', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS);
  const count = { fields: { Count__c: { value: 1, displayValue: null } } };
  stub(t, oldToAdmin(massApi(s), count));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 2_000 }), unseenFail('NOT_SAVED', count.fields.Count__c));
  const o = await page(t, OWNER2);
  stub(t, oldToAdmin(ownerApi(o), { fields: { OwnerId: { value: '005000000000001AAA' }, Owner: { value: { fields: { Name: { value: 'User User' } } } } } }));
  await o.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.changeOwner[0](o, { rows: ['probe 1', 'probe 2'], owner: 'Probe Platform', timeout: 2_000 }), unseenFail('OWNER_NOT_CHANGED', { ownerId: '005000000000001AAA', name: 'User User' }));
});

// On the org the Cancel goes before its dialog does (gate G5): one click, and no cleanup failure when it closed.
test('changeOwner closes its dialog with one Cancel though the dialog takes a moment to go, with no cleanup evidence', { timeout: 30_000 }, async (t) => {
  const s = await page(t, OWNER.replace('<button onclick="document.getElementById(\'dlg\').remove()">Cancel', '<button onclick="window.cancels = (window.cancels || 0) + 1; this.remove(); setTimeout(() => document.getElementById(\'dlg\').remove(), 300)">Cancel'));
  stub(t, ownerApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await s.page.evaluate(() => { window.owner = 'Probe Platform'; });
  const t0 = Date.now();
  await assert.rejects(list.ACTIONS.changeOwner[0](s, { rows: ['probe one'], owner: 'Probe Platform', timeout: 1_000 }), (e) => e.code === 'OWNER_ALREADY_SET' && !e.evidence.cleanup);
  assert.ok(Date.now() - t0 < 5_000, `${Date.now() - t0} ms`);
  assert.deepEqual([await s.page.evaluate(() => window.cancels), await s.page.locator('#dlg').count()], [1, 0]);
});

// After a save that failed on a record gone, the grid's error popover stays open on the org (gate G6, probe-measure C).
test('a failed massEdit closes the grid\'s error popover with its draft', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS.replace('<button onclick="window.saved = window.applied">Save</button>', '<button onclick="window.saved = window.applied; document.body.insertAdjacentHTML(\'beforeend\', \'<div role=dialog aria-label=&quot;Your attention, please&quot; id=pop>Item 1 has an error</div>\')">Save</button>')
    + '<script>document.addEventListener(\'keydown\', (e) => { if (e.key === \'Escape\') document.getElementById(\'pop\')?.remove(); });</script>');
  const real = massApi(s);
  stub(t, async (_s, p) => { gone(p); return real(_s, p); });
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 1_000 }), (e) => e.code === 'NOT_SAVED' && e.evidence.gone === true);
  assert.equal(await s.page.locator('#pop').count(), 0, 'the popover is closed');
});

// Gate 3's guards with no red test (m06, m01, m05, m14, m15, m23).
test('massEdit is not refused when only the first row already holds the value: every record is read', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS);
  const real = massApi(s);
  stub(t, async (_s, p) => { const r = await real(_s, p); if (p.includes(ID) && r.fields && !(await s.page.evaluate(() => window.saved))) r.fields.Count__c.value = 5; return r; });
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  assert.deepEqual((await list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 2_000 })).recordIds, [ID, ID2]);
});

test('a record read after one that used the whole deadline still gets its 2 s; of two failures the first is the error', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS);
  let second = true; // the second record takes the value; false: neither does
  stub(t, async (_s, p) => {
    if (p.startsWith('/ui-api/list-info')) return COUNT;
    const w = await s.page.evaluate(() => window.saved);
    if (w && p.includes(ID2)) await new Promise((r) => setTimeout(r, 200)); // a read that takes a moment, as on the org
    return { fields: { Count__c: { value: w && second && p.includes(ID2) ? Number(w.v) : 1, displayValue: null } } };
  });
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 500 }),
    (e) => e.code === 'NOT_SAVED' && e.evidence.recordId === ID && e.evidence.records[1].confirmed === true);
  second = false;
  await assert.rejects(list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 6, timeout: 500 }),
    (e) => e.code === 'NOT_SAVED' && e.evidence.recordId === ID && e.evidence.records.every((r) => !r.confirmed));
});

test('a dialog that will not close is named in the cleanup evidence, and so is a close that fails', { timeout: 60_000 }, async (t) => {
  const s = await page(t, MASS.replace('<input type="number" id="v">', '').replace("if (e.key === 'Escape') document.getElementById('ed').hidden = true;", ''));
  stub(t, massApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.massEdit[0](s, { rows: ['probe 1', 'probe 2'], column: 'Count', value: 5, timeout: 1_000 }),
    (e) => e.code === 'EDITOR_UNSUPPORTED' && e.evidence.cleanup === 'still open after 3 tries to close it');
  const o = await page(t, OWNER.replace('<button onclick="document.getElementById(\'dlg\').remove()">Cancel</button>', ''));
  stub(t, ownerApi(o));
  await o.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await o.page.evaluate(() => { window.owner = 'Probe Platform'; });
  await assert.rejects(list.ACTIONS.changeOwner[0](o, { rows: ['probe one'], owner: 'Probe Platform', timeout: 1_000 }),
    (e) => e.code === 'OWNER_ALREADY_SET' && /Cancel/.test(e.evidence.cleanup));
});

test('mass refuses when the status line counts rows ticked off this page, though every ticked row on it is named', { timeout: 30_000 }, async (t) => {
  const s = await page(t, MASS);
  stub(t, massApi(s));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await s.page.evaluate(() => { document.querySelector('[aria-label="Select item 1"]').checked = true; document.getElementById('st').textContent = '3 items selected'; });
  await assert.rejects(list.ACTIONS.mass[0](s, { rows: ['probe 1'], button: 'Change Owner', timeout: 1_000 }), (e) => e.code === 'OTHER_ROWS_SELECTED' && e.evidence.selected === 3 && /none on this page/.test(e.message));
});

// On the org the Filters panel sometimes never renders on a page load though its toggle reads pressed, and a reload
// brings it (probe-lostclick). Here the first load's panel never renders; the second opens at once.
const PANEL = (delay, dead) => `<div role="main"><div role="status" aria-label="All">1 item</div>
<button aria-pressed="false" id="f" onclick="sessionStorage.clicks = +(sessionStorage.clicks || 0) + 1; this.setAttribute('aria-pressed', 'true'); if (!(${dead} && sessionStorage.loads === '1')) setTimeout(() => { document.getElementById('p').hidden = false; }, ${delay})">Filters</button>
<div id="p" hidden><button>Add Filter</button><button onclick="sessionStorage.removed = 1">Remove filter: "Kind equals x"</button>
<button onclick="sessionStorage.saved = sessionStorage.removed">Save</button></div>
<table role="grid" aria-label="All"><tr><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/${ID}/view">probe one</a></th></tr></table></div>
<script>sessionStorage.loads = +(sessionStorage.loads || 0) + 1;</script>`;
const panelRun = async (t, delay, dead, before = () => {}) => {
  const s = await page(t, PANEL(delay, dead));
  before(s.page);
  const KIND = [{ label: 'Kind', operator: 'Equals', operandLabels: ['x'] }];
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-records') ? { records: [{ id: ID }] }
    : { ...INFO, filteredByInfo: (await s.page.evaluate(() => sessionStorage.saved)) ? [] : KIND }));
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const r = await list.ACTIONS.removeFilter[0](s, { field: 'Kind', operator: 'equals', value: 'x', timeout: 2_000 });
  return [r.filters, r.reloaded, await s.page.evaluate(() => [+sessionStorage.loads, +sessionStorage.clicks])];
};
test('a Filters panel that never renders on its page load is opened after one reload, and the result says so', { timeout: 30_000 }, async (t) => {
  assert.deepEqual(await panelRun(t, 0, true), [0, true, [2, 2]]);
});
test('a reload for the Filters panel that another page load cancels is made again', { timeout: 30_000 }, async (t) => {
  let cancelled = 0;
  const cut = (page) => { const reload = page.reload.bind(page); page.reload = async (o) => { if (cancelled) return reload(o); cancelled = 1; throw new Error('page.reload: net::ERR_ABORTED; maybe frame was detached?'); }; };
  assert.deepEqual([await panelRun(t, 0, true, cut), cancelled], [[0, true, [2, 2]], 1]);
});
test('a Filters panel that takes 2 s to open gets one click and no reload', { timeout: 30_000 }, async (t) => {
  assert.deepEqual(await panelRun(t, 2_000, false), [0, undefined, [1, 1]]);
});
// Gate N3: no reload over ticked rows or an inline draft; a panel dead after the reload, or locked, is a coded error.
// The list view holds the filter, so removeFilter reaches its panel.
const HOLDS_X = async (_s, p) => (p.startsWith('/ui-api/list-records') ? { records: [{ id: ID }] } : { ...INFO, filteredByInfo: [{ label: 'Kind', operator: 'Equals', operandLabels: ['x'] }] });
const panelFail = async (t, html) => {
  const s = await page(t, html);
  stub(t, HOLDS_X);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  const e = await list.ACTIONS.removeFilter[0](s, { field: 'Kind', operator: 'equals', value: 'x', timeout: 2_000 }).then(() => ({}), (x) => x);
  return [e.code, e.evidence, await s.page.evaluate(() => +sessionStorage.loads)];
};
test('a Filters panel that never renders is not reloaded over ticked rows or an inline draft, and says why', { timeout: 30_000 }, async (t) => {
  assert.deepEqual(await panelFail(t, PANEL(0, true).replace('>1 item<', '>1 item selected<')), ['NOT_FOUND', { ticked: 1 }, 1]);
  assert.deepEqual(await panelFail(t, PANEL(0, true).replace('<table', '<button>Cancel</button><button>Save</button><table')), ['NOT_FOUND', { draft: true }, 1]);
});
test('a Filters panel dead after its reload, or shown with no Add Filter, is NOT_FOUND; a locked panel is not reloaded', { timeout: 420_000 }, async (t) => {
  assert.deepEqual(await panelFail(t, PANEL(0, true).replace("sessionStorage.loads === '1'", 'true')), ['NOT_FOUND', { reloaded: true }, 2]);
  assert.deepEqual(await panelFail(t, PANEL(0, false).replace('<button>Add Filter</button>', '<h2>Filters</h2><h3>Locked Filters</h3>')), ['NOT_FOUND', { locked: true }, 1]);
});
test('a Filters panel that never renders on a searched list is NOT_FOUND, not reloaded away from the search', { timeout: 30_000 }, async (t) => {
  const s = await page(t, PANEL(0, true).replace('<button aria-pressed', '<input type="search" aria-label="Search this list..." value="probe"><button aria-pressed'));
  stub(t, HOLDS_X);
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  await assert.rejects(list.ACTIONS.removeFilter[0](s, { field: 'Kind', operator: 'equals', value: 'x', timeout: 2_000 }), (e) => e.code === 'NOT_FOUND' && e.evidence.search === 'probe');
  assert.equal(await s.page.evaluate(() => +sessionStorage.loads), 1);
});

// An object home that a custom page replaces shows main and no list: one describe of the object, read beside the
// navigation and kept per session, tells it (api.call stubbed, no org). It lists only overrides that are not the default.
const CUSTOM = '<div role="main"><h1>Custom Home</h1><button>New Thing</button></div>';
const overrides = (...ov) => ({ name: 'ns__Thing__c', actionOverrides: ov.map(([name, formFactor = 'LARGE']) => ({ name, formFactor, pageId: '0Ab000000000001', url: null })) });
const describeStub = (t, answer) => {
  const asked = [];
  api.call = async (s, path) => { if (!path.endsWith('/describe')) return INFO; asked.push(path); return answer(); };
  t.after(() => { api.call = REAL; });
  return asked;
};

test('a click on an object home that the session knows is a custom page does not wait for a list, no org', { timeout: 40_000 }, async (t) => {
  describeStub(t, async () => overrides(['Tab']));
  const s = await page(t, '<div role="main"><h1>My home</h1><button>Go</button></div>');
  const click = async () => { const from = Date.now(); await act.click(s.page, { name: 'Go' }); return Date.now() - from; };
  const home = `${ORIGIN}/lightning/o/ns__Thing__c/home`;
  await s.page.goto(home);
  assert.ok(await click() >= 3_000, 'control: not known yet');
  await nav.openList(s, 'ns__Thing__c', undefined, { timeout: 10_000 });
  await s.page.goto(`${ORIGIN}/lightning/page/home`);
  await click();
  await s.page.goto(home); // by its own tab
  const ms = await click();
  assert.ok(ms < 2_500, `${ms} ms`);
});

test('sf_open_list on a custom object home returns main with a warning at once, no org', { timeout: 40_000 }, async (t) => {
  stub(t);
  const asked = describeStub(t, async () => overrides(['Tab']));
  const s = await page(t, CUSTOM);
  const began = Date.now();
  const main = await nav.openList(s, 'ns__Thing__c', undefined, { timeout: 30_000 });
  assert.ok(Date.now() - began < 3_000, `${Date.now() - began} ms`);
  assert.equal(main.customHome, true);
  assert.match(main.warning, /home of ns__Thing__c is a custom page and not a list.*sf_click and sf_fill/);
  assert.equal(asked.length, 1, 'one read');
  assert.match(asked[0], /\/sobjects\/ns__Thing__c\/describe$/);
});

test('sf_open_list on a custom home waits for its first button before it returns, no org', { timeout: 20_000 }, async (t) => {
  stub(t);
  describeStub(t, async () => overrides(['Tab']));
  const s = await page(t, '<div role="main"><p>Loading</p></div><script>setTimeout(() => { document.querySelector("[role=main]").innerHTML = "<button>New Thing</button>"; }, 800)</script>');
  assert.equal((await nav.openList(s, 'ns__Thing__c', undefined, { timeout: 10_000 })).customHome, true);
  assert.equal(await s.page.getByRole('button', { name: 'New Thing' }).isVisible(), true);
});

// The fixture's custom home (sfUiInputs) holds a lightning-datatable; a card "Items (3)" reads as a Kanban column.
test('sf_open_list on a custom home whose page shows a card "Items (3)" and a named grid still warns, no org', { timeout: 40_000 }, async (t) => {
  stub(t);
  const s = await page(t, CUSTOM.replace('</div>', '<h2>Items (3)</h2><table role="grid" aria-label="Items"><tr><td>x</td></tr></table></div>'));
  const asked = describeStub(t, async () => overrides(['Tab']));
  const main = await nav.openList(s, 'ns__Thing__c', undefined, { timeout: 30_000 });
  assert.equal(main.customHome, true);
  assert.equal(asked.length, 1, 'one read');
  const unnamed = await page(t, CUSTOM.replace('</div>', '<table role="grid"><tr><td>x</td></tr></table></div>'));
  assert.equal((await nav.openList(unnamed, 'ns__Thing__c', undefined, { timeout: 30_000 })).customHome, true);
});

test('sf_open_list asks for a home\'s overrides before it navigates, no org', { timeout: 20_000 }, async (t) => {
  stub(t);
  const s = await page(t, CUSTOM);
  const at = [];
  api.call = async (_, path) => { if (!path.endsWith('/describe')) return INFO; at.push(s.page.url()); return overrides(['Tab']); };
  assert.equal((await nav.openList(s, 'ns__Thing__c', undefined, { timeout: 10_000 })).customHome, true);
  assert.equal(at.length, 1);
  assert.doesNotMatch(at[0], /\/lightning\/o\//);
});

test('sf_open_list on a custom home that shows the error card and no main is LIST_UNAVAILABLE, no org', { timeout: 20_000 }, async (t) => {
  stub(t);
  describeStub(t, async () => overrides(['Tab']));
  const s = await page(t, '<h2>Something went wrong</h2>');
  await assert.rejects(nav.openList(s, 'ns__Thing__c', undefined, { timeout: 10_000 }), (e) => e.code === 'LIST_UNAVAILABLE');
});

test('sf_open_list on a custom home whose main shows the error card is LIST_UNAVAILABLE, no org', { timeout: 20_000 }, async (t) => {
  stub(t);
  describeStub(t, async () => overrides(['Tab']));
  const s = await page(t, '<div role="main"><h3>Something went wrong</h3><p>You don\'t have access to this page.</p></div>');
  await assert.rejects(nav.openList(s, 'ns__Thing__c', undefined, { timeout: 10_000 }), (e) => e.code === 'LIST_UNAVAILABLE');
});

test('sf_open_list on an unnamed list grid with no override opens in under 3 s, no org', { timeout: 20_000 }, async (t) => {
  stub(t);
  describeStub(t, async () => overrides());
  const s = await page(t, '<div role="main"><table role="grid"><tr><td>x</td></tr></table></div>'); // as on Event
  const began = Date.now();
  const plain = await nav.openList(s, 'ns__Thing__c', undefined, { timeout: 10_000 });
  assert.ok(Date.now() - began < 3_000, `${Date.now() - began} ms`);
  assert.equal(plain.customHome, undefined);
});

test('sf_open_list reads a list home\'s overrides once for two opens of the object in a session, no org', { timeout: 20_000 }, async (t) => {
  stub(t);
  const asked = describeStub(t, async () => overrides());
  const s = await page(t, `<div role="main">${STATUS}<table role="grid" aria-label="Recently Viewed"><tr><td>x</td></tr></table></div>`);
  for (let i = 0; i < 2; i++) assert.equal((await nav.openList(s, 'ns__Thing__c', undefined, { timeout: 10_000 })).customHome, undefined);
  assert.equal(asked.length, 1);
});

// The main session drives one server between deploys: a Tab override deployed after a "no" must be seen.
test('sf_open_list reads a home\'s overrides again after a "not custom" answer timed out, no org', { timeout: 20_000 }, async (t) => {
  stub(t);
  let answer = overrides();
  const asked = describeStub(t, async () => answer);
  const s = await page(t, CUSTOM);
  await assert.rejects(nav.openList(s, 'ns__Thing__c', undefined, { timeout: 3_000 }), (e) => e.name === 'TimeoutError');
  answer = overrides(['Tab']);
  assert.equal((await nav.openList(s, 'ns__Thing__c', undefined, { timeout: 3_000 })).customHome, true);
  assert.equal(asked.length, 2);
});

test('sf_open_list on a home with no list and no desktop Tab override ends as before, no org', { timeout: 60_000 }, async (t) => {
  stub(t);
  for (const [why, answer] of [
    ['no override', async () => overrides()],
    ['a View override only', async () => overrides(['View'])],
    ['a phone-only Tab override', async () => overrides(['Tab', 'SMALL'])],
    ['a Tab override with no form factor', async () => overrides(['Tab', null])],
  ]) {
    const s = await page(t, CUSTOM); // a new session: no answer kept
    describeStub(t, answer);
    await assert.rejects(nav.openList(s, 'ns__Thing__c', undefined, { timeout: 4_000 }), (e) => e.name === 'TimeoutError', why);
  }
});

test('sf_open_list on a home with no list whose override read fails is LIST_UNAVAILABLE with overridesUnread, read again next time, no org', { timeout: 30_000 }, async (t) => {
  stub(t);
  const asked = describeStub(t, async () => { throw new Error('describe 500: down'); });
  const s = await page(t, CUSTOM);
  for (let i = 0; i < 2; i++) {
    await assert.rejects(nav.openList(s, 'ns__Thing__c', undefined, { timeout: 4_000 }), (e) => e.code === 'LIST_UNAVAILABLE' && e.evidence.overridesUnread === 'describe 500: down');
  }
  assert.equal(asked.length, 2, 'a failed read is not kept');
});

test('sf_open_list on a home whose describe answers late keeps one deadline: no list, and a custom home that shows nothing, no org', { timeout: 30_000 }, async (t) => {
  stub(t);
  const late = (answer) => describeStub(t, () => new Promise((r) => setTimeout(() => r(answer), 3_000)));
  for (const [why, answer, html, ends] of [
    ['no list', overrides(), CUSTOM, (p) => assert.rejects(p, (e) => e.name === 'TimeoutError')],
    ['a custom home with no heading or button', overrides(['Tab']), '<div role="main"><p>Loading</p></div>', async (p) => assert.equal((await p).customHome, true)],
  ]) {
    late(answer);
    const s = await page(t, html); // a new session: no answer kept
    const began = Date.now();
    await ends(nav.openList(s, 'ns__Thing__c', undefined, { timeout: 4_000 }));
    assert.ok(Date.now() - began < 5_000, `${why}: ${Date.now() - began} ms`);
  }
});

test('sf_open_list with a list view named never reads the overrides, whatever the page shows, no org', { timeout: 20_000 }, async (t) => {
  stub(t);
  const asked = describeStub(t, async () => overrides(['Tab']));
  const s = await page(t, CUSTOM);
  await assert.rejects(nav.openList(s, 'ns__Thing__c', 'All', { timeout: 6_000 }), (e) => e.name === 'TimeoutError');
  assert.equal(asked.length, 0);
});

// A list of n records at the size measured on an org: the server's page holds 50, the page draws 22 rows of 38 px in a
// 598 px scroller and the next 22 on a scroll to its end. rows: the ids drawn; more: false draws no more; spacer: px of blank.
const idAt = (i) => `a03${String(i).padStart(12, '0')}AAA`;
const upTo = (n) => Array.from({ length: n }, (_, i) => idAt(i + 1));
const longList = async (t, { n = 68, rows = upTo(22), status = n > 50 ? '50+ items' : `${n} items`, more = true, spacer = 0, box = true, extra = '' } = {}) => {
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-records') ? { records: upTo(Math.min(n, 50)).map((id) => ({ id })) } : INFO));
  const s = await page(t, `<div role="main"><div role="status" aria-label="All">${status}</div>${extra}<button onclick="window.refreshes = (window.refreshes || 0) + 1">Refresh</button><input type="search" aria-label="Search this list...">
<div id="view" style="height:598px;overflow-y:auto"><table role="grid" aria-label="All" style="border-spacing:0"><thead style="position:sticky;top:0"><tr><th role="columnheader" aria-label="Kind" aria-sort="none" id="h">
<button onclick="document.getElementById('h').setAttribute('aria-sort', 'ascending')">Sort by: Kind</button></th><td>${box ? `<input type="checkbox" aria-label="Select ${Math.min(n, 50)} items">` : ''}</td></tr></thead><tbody></tbody></table><div style="height:${spacer}px"></div></div></div>
<script>const all = ${JSON.stringify(upTo(n))}; const view = document.getElementById('view');
const draw = (ids) => { document.querySelector('tbody').innerHTML = ids.map((id) => '<tr style="height:38px"><th role="rowheader"><a href="/lightning/r/SfUiProbe__c/' + id + '/view">probe ' + Number(id.slice(3, 15)) + '</a></th><td><input type="checkbox" aria-label="Select Item" onclick="tick()"></td></tr>').join(''); };
const tick = () => { document.querySelector('[role=status]').textContent = document.querySelectorAll('tbody :checked').length + ' items selected'; };
let shown = ${JSON.stringify(rows)}; draw(shown);
if (${more}) view.onscroll = () => { if (view.scrollTop + view.clientHeight >= view.scrollHeight - 1) draw(shown = all.slice(0, shown.length + 22)); };</script>`);
  await s.page.route(/aura\?/, async (r) => { if (/never/.test(r.request().url())) return; if (/slow/.test(r.request().url())) await new Promise((ok) => { setTimeout(ok, 1_200); }); await r.fulfill({ body: '{}' }); });
  await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`);
  // As Lightning asks for a list's records: the rows are drawn once the answer is there.
  await s.page.evaluate(() => { window.ask = (searchTerm) => fetch('/aura?slow&aura.ListUi.postListRecordsByName=1', { method: 'POST', body: new URLSearchParams({ message: JSON.stringify({ params: { searchTerm } }) }) }).then(() => { window.reloaded = true; draw(shown); }); });
  return s;
};
const sortLong = (s) => list.ACTIONS.sort[0](s, { column: 'Kind', timeout: 1_000 });
const mismatch = (why) => (e) => e.code === 'LIST_MISMATCH' && why.test(e.message);

test('sort passes a list longer than the rows drawn, and says how many of the server\'s rows it checked', { timeout: 60_000 }, async (t) => {
  const s = await longList(t);
  assert.deepEqual(await sortLong(s), { column: 'Kind', field: 'Kind__c', direction: 'ascending', rows: 22, serverRows: 50 });
  await s.page.evaluate(() => { document.getElementById('view').scrollTop = 1e6; });
  await s.page.getByText('probe 44', { exact: true }).waitFor();
  assert.deepEqual([(await sortLong(s)).rows, (await sortLong(s)).serverRows], [44, 50], 'after one scroll');
  const mid = await longList(t, { n: 32 });
  assert.deepEqual([(await sortLong(mid)).rows, (await sortLong(mid)).serverRows], [22, 32]);
});

test('sort fails a long list whose drawn rows are out of order or lack one', { timeout: 30_000 }, async (t) => {
  const rows = upTo(22);
  await assert.rejects(sortLong(await longList(t, { rows: [...rows.slice(0, 20), rows[21], rows[20]] })), mismatch(/22 rows on the page, 50 from the server; row 21 differs/));
  await assert.rejects(sortLong(await longList(t, { rows: upTo(23).filter((id) => id !== idAt(5)) })), mismatch(/row 5 differs/));
});

test('sort fails a long list that drew too few rows: none, a part of the view, or no more at the end of the scroll', { timeout: 30_000 }, async (t) => {
  await assert.rejects(sortLong(await longList(t, { rows: [] })), mismatch(/0 rows on the page, 50 from the server; the list did not draw the rest/));
  await assert.rejects(sortLong(await longList(t, { rows: upTo(8), spacer: 900 })), mismatch(/the list did not draw the rest/), 'blank below row 8, though it scrolls');
  const stuck = await longList(t, { more: false });
  await stuck.page.evaluate(() => { document.getElementById('view').scrollTop = 1e6; });
  await assert.rejects(sortLong(stuck), mismatch(/22 rows on the page, 50 from the server; the list did not draw the rest/));
});

test('sort fails a long list whose status line does not count the rows not drawn', { timeout: 30_000 }, async (t) => {
  await assert.rejects(sortLong(await longList(t, { status: '22 items' })), mismatch(/the page counts 22\)/));
  await assert.rejects(sortLong(await longList(t, { n: 32, status: '50+ items' })), mismatch(/the page counts 50\+\)/), 'rows of a wider list');
});

test('a status line gone during the wait is read again: the sort passes once it is back, and ends LIST_MISMATCH when it is not', { timeout: 60_000 }, async (t) => {
  const back = await longList(t);
  await back.page.evaluate(() => { const st = document.querySelector('[role=status]'); const main = st.parentElement; st.remove(); setTimeout(() => main.prepend(st), 2_000); });
  assert.equal((await list.ACTIONS.sort[0](back, { column: 'Kind', timeout: 6_000 })).rows, 22);
  await back.page.evaluate(() => document.querySelector('[role=status]').remove());
  await assert.rejects(list.ACTIONS.sort[0](back, { column: 'Kind', timeout: 2_500 }), mismatch(/the page gives no count/));
  await back.page.evaluate(() => document.querySelector('[role=main]').insertAdjacentHTML('afterbegin', '<div role="status" aria-label="All">50+ items</div>'.repeat(2)));
  await assert.rejects(sortLong(back), /strict mode violation/, 'only a timeout means no count');
});

// With rows ticked the status line counts those only; the header's checkbox still counts every row loaded.
test('a ticked row does not hide the count of a long list, and a result says when the count was hidden', { timeout: 60_000 }, async (t) => {
  const status = '1 item selected';
  const ticked = await sortLong(await longList(t, { status }));
  assert.deepEqual([ticked.rows, ticked.serverRows, ticked.countHidden], [22, 50, undefined]);
  const wide = await longList(t, { n: 32, status });
  await wide.page.evaluate(() => document.querySelector('thead input').setAttribute('aria-label', 'Select 50 items'));
  await assert.rejects(sortLong(wide), mismatch(/the page counts 50\+\)/), 'rows of a wider list');
  assert.equal((await sortLong(await longList(t, { status, box: false }))).countHidden, true);
});

test('select of a drawn row and then one not drawn says that the second may not be drawn', { timeout: 60_000 }, async (t) => {
  const both = (s) => list.ACTIONS.select[0](s, { rows: ['probe 1', 'probe 30'], timeout: 1_000 });
  await assert.rejects(both(await longList(t, { n: 32 })), (e) => e.code === 'ROW_NOT_FOUND' && /no row drawn is named "probe 30"; the page drew 22 of 32 rows/.test(e.message));
  await assert.rejects(both(await longList(t, { rows: upTo(50).filter((id) => id !== idAt(30)).concat(idAt(51)) })), (e) => /the page drew 50 of 50\+ rows/.test(e.message), 'the whole first page is drawn, and there is more');
  await assert.rejects(both(await longList(t, { n: 32, box: false })), (e) => e.code === 'ROW_NOT_FOUND' && /no row drawn is named "probe 30"; the page drew 22 rows and gives no count of them all: search/.test(e.message));
});

test('search passes a result longer than the rows drawn and fails one out of order', { timeout: 30_000 }, async (t) => {
  assert.deepEqual(await searchList(await longList(t)), { text: 'probe', items: 50, more: true, rows: 22, serverRows: 50 });
  await assert.rejects(searchList(await longList(t, { rows: upTo(22).reverse() })), (e) => e.code === 'SEARCH_NOT_APPLIED' && /row 1 differs/.test(e.message));
});

test('a row the page has not drawn is not reported as absent from the list', { timeout: 60_000 }, async (t) => {
  const select = (s, row) => list.ACTIONS.select[0](s, { rows: [row], timeout: 500 });
  const missed = (re) => (e) => e.code === 'ROW_NOT_FOUND' && re.test(e.message);
  await assert.rejects(select(await longList(t, { n: 32 }), 'probe 30'), missed(/no row drawn is named "probe 30"; the page drew 22 of 32 rows: search for it, or sf_hover the last one/));
  await assert.rejects(select(await longList(t), 'probe 60'), missed(/drew 22 of 50\+ rows/));
  await assert.rejects(select(await longList(t, { n: 22 }), 'probe 30'), missed(/no row is named "probe 30"$/), 'every row is drawn');
  await assert.rejects(select(await longList(t, { status: '' }), 'probe 60'), missed(/no row drawn is named "probe 60"; the page drew 22 rows and gives no count of them all: search/), 'a blank status line');
  const noLink = await longList(t, { n: 5, rows: upTo(5) });
  await noLink.page.evaluate(() => document.querySelector('tbody a').replaceWith('no link'));
  await assert.rejects(select(noLink, 'probe 30'), missed(/no row is named "probe 30"$/), 'a row with no name link is drawn too');
  const board = async (status, more = '') => { const s = await page(t, `<div role="main"><div role="status" aria-label="All">${status}</div>${REDRAWS}<h2>Fruit (2)</h2><ul><li><a href="/lightning/r/${ID}/view">probe 1</a><button>Change column for probe 1.</button></li>${more}</ul></div>`); await s.page.goto(`${ORIGIN}/lightning/o/SfUiProbe__c/list?filterName=All`); return s; };
  await assert.rejects(list.ACTIONS.move[0](await board('2 items'), { row: 'probe 2', to: 'x', timeout: 500 }), missed(/0 Kanban cards drawn are named "probe 2".*drew 1 of 2 cards: sort the Table/));
  await assert.rejects(list.ACTIONS.move[0](await board('1 item'), { row: 'probe 2', to: 'x', timeout: 500 }), missed(/0 Kanban cards are named "probe 2" \(a card is named in full\)$/));
  const fixed = await board('2 items', `<li><a href="/lightning/r/${ID2}/view">probe 2</a></li>`);
  await assert.rejects(list.ACTIONS.move[0](fixed, { row: 'probe 2', to: 'x', timeout: 500 }), missed(/\(a card is named in full\)$/), 'a card that cannot be moved is drawn too');
});

// The grid keeps its old rows after the panel's Save, and the first 22 are the filtered list's too: only Refresh shows that.
test('filter and removeFilter on a long list wait for the reload of the Save, else of one Refresh, though the old rows drawn begin as the new ones do', { timeout: 60_000 }, async (t) => {
  const option = (x) => `<div role="option" tabindex="0">${x}</div>`;
  const panel = `<button aria-pressed="true">Filters</button><button onclick="document.querySelector('[role=dialog]').hidden = false">Add Filter</button>
<button onclick="window.touched = true">Remove filter: "Kind equals x"</button><button onclick="window.saved = window.touched">Save</button>
<div role="dialog" aria-label="Edit Filter" hidden><div role="combobox" tabindex="0" aria-label="Field">Kind</div>${option('Kind')}<div role="combobox" tabindex="0" aria-label="Operator">equals</div>${option('equals')}
<input aria-label="Value"><button onclick="window.touched = true; this.parentElement.hidden = true">Save</button></div>`;
  for (const action of ['filter', 'removeFilter']) {
    const s = await longList(t, { extra: panel });
    const KIND = [{ label: 'Kind', operator: 'Equals', operandLabels: ['x'] }];
    stub(t, async (_s, p) => {
      const saved = Boolean(await s.page.evaluate(() => window.saved));
      if (p.startsWith('/ui-api/list-records')) return { records: [...upTo(22), ...upTo(90).slice(40, 68)].map((id) => ({ id })) };
      return { ...INFO, filteredByInfo: saved === (action === 'filter') ? KIND : [] };
    });
    // As on an org, the Save asks for the records and is answered 1.2 s later; quiet leaves that to the Refresh.
    const asks = (text) => s.page.evaluate((b) => [...document.querySelectorAll('button')].filter((x) => x.textContent === b && !x.closest('[role=dialog]'))[0].addEventListener('click', () => { if (window.asker === b) setTimeout(() => ask(''), 300); }), text);
    await asks('Save');
    await asks('Refresh');
    for (const [asker, refreshes] of [['Save', undefined], ['Refresh', 1]]) {
      await s.page.evaluate((x) => { window.asker = x; window.saved = window.touched = window.reloaded = false; }, asker);
      const r = await list.ACTIONS[action][0](s, { field: 'Kind', operator: 'equals', value: 'x', timeout: 8_000 });
      assert.deepEqual([action, asker, r.rows, r.serverRows, ...(await s.page.evaluate(() => [window.refreshes, window.reloaded]))], [action, asker, 22, 50, refreshes, true]);
    }
    if (action === 'removeFilter') {
      await s.page.evaluate(() => { window.asker = 'Save'; window.ask = () => fetch('/aura?never&aura.ListUi.postListRecordsByName=1', { method: 'POST', body: new URLSearchParams({ message: '' }) }); window.saved = window.touched = false; });
      await assert.rejects(list.ACTIONS.removeFilter[0](s, { field: 'Kind', operator: 'equals', value: 'x', timeout: 2_000 }), (e) => e.code === 'LIST_MISMATCH' && /did not finish loading/.test(e.message));
    }
  }
});

test('search on a long list waits for its reload, though the old rows drawn begin as the found ones do', { timeout: 30_000 }, async (t) => {
  const s = await longList(t);
  stub(t, async (_s, p) => (p.startsWith('/ui-api/list-records') ? { records: [...upTo(22), ...upTo(90).slice(40, 68)].map((id) => ({ id })) } : INFO));
  await s.page.evaluate(() => document.querySelector('input[type=search]').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    fetch('/aura?aura.ListUi.postListRecordsByName=1', { method: 'POST', body: new URLSearchParams({ message: '{"searchTerm":"older"}' }) }); // the Refresh's own, still under way
    if (window.asks !== false) setTimeout(() => ask(e.target.value), 100);
  }));
  const search = (text) => list.ACTIONS.search[0](s, { text, timeout: 5_000 });
  const r = await search('probe "5"');
  assert.deepEqual([r.rows, r.serverRows, await s.page.evaluate(() => window.reloaded)], [22, 50, true]);
  await s.page.evaluate(() => { window.asks = false; });
  assert.equal((await search('probe "5"')).rows, 22, 'a search the page answers from its cache asks for nothing');
});

test('a row that is not there is ROW_NOT_FOUND though the count beside it cannot be read', { timeout: 30_000 }, async (t) => {
  const s = await longList(t);
  await s.page.evaluate(() => { setTimeout(() => document.querySelector('[role=status]').insertAdjacentHTML('afterend', '<div role="status" aria-label="All">twice</div>'), 200); });
  await assert.rejects(list.ACTIONS.select[0](s, { rows: ['nobody'], timeout: 500 }), (e) => e.code === 'ROW_NOT_FOUND' && /gives no count of them all/.test(e.message));
});

// On an org the grid and its links sit in shadow roots, the scroller outside them.
test('sort reads a long list whose grid is in a shadow root', { timeout: 30_000 }, async (t) => {
  const s = await longList(t);
  await s.page.evaluate(() => { const table = document.querySelector('table'); const host = document.createElement('div'); table.replaceWith(host); host.attachShadow({ mode: 'open' }).append(table);
    window.sorted = () => table.querySelector('#h').setAttribute('aria-sort', 'ascending'); table.querySelector('#h button').setAttribute('onclick', 'sorted()'); });
  assert.deepEqual([(await sortLong(s)).rows, (await sortLong(s)).serverRows], [22, 50]);
});

// A console app's page, as measured: the list panel beside main, which holds the selected tab at url. The tab and its URL
// are restored together, a moment after the load.
// tabAt: ms until its tabs are restored (null: it has none, and the URL stays /lightning); mainAt: ms until main is drawn.
const consolePage = ({ url, title, plural = 'Things', main = '', rows = '', empty = 'No items to display.', tabAt = 0, mainAt = 300 }) => `<div class="oneConsoleTabset" style="height:0"><div role="tab" aria-selected="true">Loading...</div>
  <div class="split-left"><div class="compact navexSplitViewWrapper"><h1><span>${plural}</span> <span>${title}</span></h1><button>Select a List View: ${plural}</button>
  <ul role="grid" aria-label="Select an item from this list to open it." ${rows ? '' : 'hidden'}>${rows}</ul>${rows ? '' : `<p>${empty}</p>`}</div></div>
  <div role="main"><section class="oneConsoleTab active"></section></div></div>
  <script>const at = ${JSON.stringify(url)};
  const tabAt = ${tabAt};
  const list = at.includes('/o/'); // a list tab's URL comes with the tab; a record tab's goes by /lightning and comes later
  const [tab, section] = [document.querySelector('[role=tab]'), document.querySelector('section')];
  if (tabAt !== 0) { tab.remove(); section.classList.remove('active'); }
  setTimeout(() => { if (!list) history.replaceState(null, '', '/lightning'); }, 50);
  setTimeout(() => { section.innerHTML = ${JSON.stringify(main)}; }, ${mainAt});
  if (tabAt !== null) {
    setTimeout(() => { document.querySelector('.oneConsoleTabset').prepend(tab); section.classList.add('active'); }, tabAt);
    setTimeout(() => { tab.textContent = 'Restored'; if (list) history.replaceState(null, '', at); }, tabAt + 300);
    setTimeout(() => { if (!list) history.replaceState(null, '', at); }, tabAt + 600);
  }</script>`;
const consoleApi = (t, over = async () => undefined) => t.mock.method(api, 'call', async (s, path) => (await over(path)) || (/object-info/.test(path) ? { labelPlural: 'Things' }
  : /list-info/.test(path) ? { ...INFO, label: 'All' } : { actionOverrides: [] }));
const others = '<h1>Accounts</h1><h1>Accounts All</h1><table role="grid" aria-label="All"><tr><td>Acme</td></tr></table>';
const ACCOUNTS = '/lightning/o/Account/list?filterName=All';
const ROW = `<li role="row"><a href="/lightning/r/${ID}/view">SMOKE TEST A</a></li>`;
const RECORD = `/lightning/r/Thing__c/${ID}/view`;

test('sf_open_list in a console app takes the side panel that shows the list, never another object\'s list, no org', { timeout: 60_000 }, async (t) => {
  consoleApi(t);
  for (const [view, title] of [['All', 'All'], [undefined, 'Recently Viewed']]) {
    const s = await page(t, consolePage({ url: ACCOUNTS, title, main: others, rows: ROW }));
    const got = await nav.openList(s, 'Thing__c', view, { timeout: 4_000 });
    assert.match(await got.ariaSnapshot(), /SMOKE TEST A/);
    assert.doesNotMatch(await got.ariaSnapshot(), /Acme/);
    assert.match(got.warning, /side panel/);
    assert.equal(await s.page.getByRole('tab').innerText(), 'Restored', 'the open tab is restored before the panel is handed out');
  }
  // The panel is handed out once the tab's own URL is back, though its rows' links never hold their ids (measured).
  const late = await page(t, consolePage({ url: RECORD, title: 'All', rows: ROW.replace(/href="[^"]*"/, 'href="javascript: void();"') }));
  await nav.openList(late, 'Thing__c', 'All', { timeout: 4_000 });
  assert.equal(await late.page.evaluate(() => window.location.pathname), RECORD);
  for (const empty of ['No items to display.', "You haven't viewed any Things recently."]) {
    const s = await page(t, consolePage({ url: RECORD, title: 'Recently Viewed', empty }));
    assert.equal((await nav.openList(s, 'Thing__c', undefined, { timeout: 4_000 })).consolePanel, true, empty);
  }
  // Neither shows it: another view of the object, or an object whose plural label starts with this one's.
  for (const [view, wrong] of [['All', { title: 'Mine' }], [undefined, { plural: 'Things Lines', title: 'Recently Viewed' }]]) {
    const s = await page(t, consolePage({ url: ACCOUNTS, main: others, rows: ROW, ...wrong }));
    s.page.url = () => `${ORIGIN}/lightning/o/Thing__c/home`; // Playwright's copy can lag the page's own location
    await assert.rejects(nav.openList(s, 'Thing__c', view, { timeout: 1_500 }), { code: 'LIST_UNAVAILABLE' });
  }
});

// Measured: with no open tab the panel is full, holds the list itself, and has no list view button once that has drawn.
test('sf_open_list in a console app takes a list drawn in the full panel as main\'s, no org', { timeout: 60_000 }, async (t) => {
  consoleApi(t);
  const s = await page(t, `<div class="oneConsoleTabset"><div role="main"><div class="full navexSplitViewWrapper"><h1>Things</h1><h1>Things Recently Viewed</h1><table role="grid" aria-label="Recently Viewed"><tr><td>SMOKE TEST A</td></tr></table></div></div></div>
    <script>history.replaceState(null, '', '/lightning/o/Thing__c/list?filterName=__Recent')</script>`);
  const got = await nav.openList(s, 'Thing__c', undefined, { timeout: 5_000 });
  assert.deepEqual([got.consolePanel, /SMOKE TEST A/.test(await got.ariaSnapshot())], [undefined, true]);
});

test('sf_open_list in a console app with no open tab takes the side panel once no tab comes back, no org', { timeout: 60_000 }, async (t) => {
  consoleApi(t);
  // Measured: the tabs came back about 2 s after the panel drew, and the URL is /lightning until then.
  for (const [tabAt, path] of [[2_500, RECORD], [null, '/lightning']]) {
    const s = await page(t, consolePage({ url: RECORD, title: 'All', rows: ROW, tabAt }));
    assert.equal((await nav.openList(s, 'Thing__c', 'All', { timeout: 12_000 })).consolePanel, true);
    assert.equal(await s.page.evaluate(() => window.location.pathname), path);
  }
});

test('sf_open_list reloads a console that stays blank, once, and says so, no org', { timeout: 120_000 }, async (t) => {
  consoleApi(t);
  const p = await localPage(t);
  let [loads, draws, wrapper] = [0, 2, 'compact'];
  // A blank console: its app name, no tab, and a panel that is empty or collapsed.
  const blank = () => `<div class="oneConsoleTabset" style="height:0"><h1>My Console</h1><div class="split-left"><div class="${wrapper} navexSplitViewWrapper"></div></div><div role="main"></div></div>`;
  let drawn = consolePage({ url: RECORD, title: 'All', rows: ROW });
  await p.route(`${ORIGIN}/**`, (r) => { loads += 1; return r.fulfill({ contentType: 'text/html', body: `<!doctype html><body>${loads >= draws ? drawn : blank()}</body>` }); });
  const s = { page: p, origin: ORIGIN };
  for (wrapper of ['compact', 'collapsed']) {
    loads = 0;
    const got = await nav.openList(s, 'Thing__c', 'All', { timeout: 15_000 });
    assert.deepEqual([got.consolePanel, got.reloaded, loads], [true, true, 2]);
  }
  // A page load on its way cancels the reload: it is made again.
  loads = 0;
  const { reload } = p;
  p.reload = async () => { p.reload = reload; throw new Error('page.reload: net::ERR_ABORTED; maybe frame was detached?'); };
  assert.equal((await nav.openList(s, 'Thing__c', 'All', { timeout: 15_000 })).reloaded, true);
  [loads, draws] = [0, 1];
  assert.equal((await nav.openList(s, 'Thing__c', 'All', { timeout: 15_000 })).reloaded, undefined);
  [loads, draws] = [0, 9]; // control: a console blank after its reload too ends coded, with no second reload
  await assert.rejects(nav.openList(s, 'Thing__c', 'All', { timeout: 18_000 }), (e) => e.code === 'LIST_UNAVAILABLE' && e.evidence.reloaded === true);
  assert.equal(loads, 2);
  // An object home that is a custom page is reloaded and told so too.
  t.mock.restoreAll();
  consoleApi(t, async (path) => (/describe/.test(path) ? overrides(['Tab']) : undefined));
  [loads, draws, drawn] = [0, 2, consolePage({ url: '/lightning/o/Thing__c/home', title: 'Mine', plural: 'Accounts', main: '<h1>My home</h1><button>Go</button>' })];
  const custom = await nav.openList({ page: p, origin: ORIGIN }, 'Thing__c', undefined, { timeout: 15_000 });
  assert.deepEqual([custom.customHome, custom.reloaded, loads], [true, true, 2]);
});

test('sf_open_list in a console app takes main for a list or a page that opens as a tab of its own, no org', { timeout: 60_000 }, async (t) => {
  consoleApi(t, async (path) => { if (/object-info\/Dashboard/.test(path)) throw Object.assign(new Error('INVALID_TYPE'), { code: 'API_ERROR', evidence: { status: 400 } }); if (/object-info\/Down__c/.test(path)) throw Object.assign(new Error('down'), { code: 'API_ERROR', evidence: { status: 503 } }); });
  const own = (object, main) => page(t, consolePage({ url: `/lightning/o/${object}/list?filterName=All`, title: 'Mine', rows: '<li role="row">Panel row</li>', main }));
  const table = '<h1>Things</h1><table role="grid" aria-label="All"><tr><td>Tab row</td></tr></table>';
  for (const [object, view] of [['Thing__c', 'All'], ['Dashboard', undefined]]) { // no object-info for a Dashboard (measured)
    const got = await nav.openList(await own(object, table), object, view, { timeout: 4_000 });
    assert.match(await got.ariaSnapshot(), /Tab row/);
    assert.equal(got.warning, undefined);
  }
  await assert.rejects(nav.openList(await own('Down__c', table), 'Down__c', undefined, { timeout: 2_000 }), { code: 'API_ERROR' }, 'any other failed read is told');
  const began = Date.now();
  await assert.rejects(nav.openList(await own('Thing__c', '<h2>Something went wrong</h2>'), 'Thing__c', 'All', { timeout: 20_000 }), { code: 'LIST_UNAVAILABLE' });
  assert.ok(Date.now() - began < 10_000, `the error card ends it at once, not at its timeout: ${Date.now() - began} ms`);
});

test('a console\'s main counts only for the list asked for, and never through the side panel, no org', { timeout: 60_000 }, async (t) => {
  consoleApi(t);
  const table = (label, row) => `<h1>Things</h1><table role="grid" aria-label="${label}"><tr><td>${row}</td></tr></table>`;
  const at = (view) => `/lightning/o/Thing__c/list?filterName=${view}`;
  // The open tab shows another view of the object, as a Table or a Kanban: the panel shows the one asked for.
  for (const [view, title, main] of [[undefined, 'Recently Viewed', table('Mine', 'Mine row')], ['All', 'All', '<h2>New (2)</h2>']]) {
    const s = await page(t, consolePage({ url: at('Mine'), title, rows: ROW, main }));
    assert.match(await (await nav.openList(s, 'Thing__c', view, { timeout: 4_000 })).ariaSnapshot(), /SMOKE TEST A/, title);
  }
  // The first instant of a load: the asked URL and a full wrapper with no list view button, beside the last tab's list.
  const s = await page(t, `${consolePage({ url: ACCOUNTS, title: 'Recently Viewed', rows: ROW, main: others, tabAt: 800, mainAt: 0 })}<script>const w = document.querySelector('.compact'); const b = w.querySelector('button');
    w.className = 'full navexSplitViewWrapper'; b.remove(); setTimeout(() => { w.className = 'compact navexSplitViewWrapper'; w.append(b); }, 700)</script>`);
  assert.equal((await nav.openList(s, 'Thing__c', undefined, { timeout: 5_000 })).consolePanel, true);
  // Another object's panel, with rows or empty, is not the asked list's Split View while its own tab still loads.
  for (const rows of ['<li role="row">Panel row</li>', '']) {
    const s = await page(t, consolePage({ url: at('All'), title: 'Mine', plural: 'Accounts', rows, tabAt: 1_000, mainAt: 2_000, main: table('All', 'Tab row') }));
    assert.match(await (await nav.openList(s, 'Thing__c', 'All', { timeout: 6_000 })).ariaSnapshot(), /Tab row/);
    assert.equal(await nav.displayOf(s.page, 'All'), 'Table');
    await s.page.locator('table').evaluate((e) => e.remove());
    assert.equal(await nav.displayOf(s.page, 'All'), undefined, 'the panel is no display of main\'s list');
  }
});

test('sf_open_list in a console app keeps the custom home, the unread home, one deadline and the language, no org', { timeout: 60_000 }, async (t) => {
  let answer = async () => overrides(['Tab']);
  consoleApi(t, async (path) => (/describe/.test(path) ? answer() : undefined));
  const custom = await page(t, consolePage({ url: '/lightning/o/Thing__c/home', title: 'Mine', plural: 'Accounts', rows: ROW, main: '<h1>My home</h1><button>Go</button>' }));
  assert.equal((await nav.openList(custom, 'Thing__c', undefined, { timeout: 10_000 })).customHome, true);
  answer = () => new Promise((_, no) => { setTimeout(() => no(new Error('describe is down')), 2_000); });
  const unread = await page(t, consolePage({ url: ACCOUNTS, title: 'Mine', plural: 'Accounts', rows: ROW, main: others }));
  const began = Date.now();
  await assert.rejects(nav.openList(unread, 'Thing__c', undefined, { timeout: 4_000 }), (e) => e.code === 'LIST_UNAVAILABLE' && /describe is down/.test(e.evidence.overridesUnread));
  assert.ok(Date.now() - began < 5_500, `one deadline: ${Date.now() - began} ms`);
  // A Tab override deployed since the home was read as not custom: the open that times out has the next one read again.
  answer = async () => overrides([]);
  const deployed = await page(t, consolePage({ url: ACCOUNTS, title: 'Mine', plural: 'Accounts', rows: ROW, main: others }));
  await assert.rejects(nav.openList(deployed, 'Thing__c', undefined, { timeout: 1_500 }), { code: 'LIST_UNAVAILABLE' });
  answer = async () => overrides(['Tab']);
  assert.equal((await nav.openList(deployed, 'Thing__c', undefined, { timeout: 5_000 })).customHome, true);
  const german = await page(t, `${consolePage({ url: ACCOUNTS, title: 'Alle', rows: ROW })}<script>window.$A = { get: () => 'de' }</script>`);
  const asked = Date.now();
  await assert.rejects(nav.openList(german, 'Thing__c', 'All', { timeout: 15_000 }), { code: 'UNSUPPORTED_LANGUAGE' });
  assert.ok(Date.now() - asked < 5_000, `the language ends it at once: ${Date.now() - asked} ms`);
});

test('sf_list acts only on the list opened last: open in a console\'s side panel, every other action refused, no org', { timeout: 60_000 }, async (t) => {
  const calls = consoleApi(t);
  const link = `<li role="row"><a href="/lightning/r/${ID}/view" onclick="event.preventDefault(); history.replaceState(null, '', '${RECORD}'); document.querySelector('section').innerHTML = '<records-highlights2>SMOKE TEST A</records-highlights2>'">SMOKE TEST A</a></li>`;
  const s = await page(t, consolePage({ url: ACCOUNTS, title: 'All', main: others, rows: link }));
  await nav.openList(s, 'Thing__c', 'All', { timeout: 4_000 });
  const before = calls.mock.callCount();
  const args = { sort: { column: 'Kind' }, delete: { row: 'Acme' }, edit: { row: 'Acme', column: 'Kind', value: 'x' }, massEdit: { rows: ['Acme', 'B'], column: 'Kind', value: 'x' }, changeOwner: { rows: ['Acme'], owner: 'x' }, search: { text: 'x' }, select: { rows: ['Acme'] }, mass: { rows: ['Acme'], button: 'x' }, filter: { field: 'x', operator: 'equals', value: 'x' }, removeFilter: { field: 'x', operator: 'equals', value: 'x' }, display: { display: 'Table' }, move: { row: 'Acme', to: 'x' } };
  assert.deepEqual([...Object.keys(args), 'open'].sort(), Object.keys(list.ACTIONS).sort(), 'every action is tried');
  for (const [action, a] of Object.entries(args)) await assert.rejects(list.run(s, action, a), (e) => e.code === 'LIST_IN_PANEL' && /Things All/.test(e.message) && /Split view mode/.test(e.message), action);
  assert.equal(calls.mock.callCount(), before, 'none of them read or wrote another list');
  assert.equal((await list.run(s, 'open', { row: 'SMOKE TEST A' })).recordId, ID);
});

// Which list a delete would act on: the panel shows Things All, the open tab Accounts All, and both could hold the row.
test('sf_list is held to the list opened last until the page has left: a failed open, a search, a reload and a closed panel, no org', { timeout: 60_000 }, async (t) => {
  consoleApi(t, async (path) => { if (/Typo|list-ui/.test(path)) throw Object.assign(new Error('gone'), { evidence: { status: 404 } }); if (/list-info\/Thing__c\/Mine/.test(path)) return { ...INFO, label: 'Mine' }; return undefined; });
  const s = await page(t, consolePage({ url: ACCOUNTS, title: 'All', main: others, rows: ROW }));
  const refused = (code, what) => assert.rejects(list.run(s, 'delete', { row: 'Acme' }), (e) => e.code === code && /Things? All|Thing__c Mine/.test(e.message), what);
  await nav.openList(s, 'Thing__c', 'All', { timeout: 4_000 });
  await assert.rejects(nav.openList(s, 'Thing__c', 'Typo', { timeout: 4_000 }), { code: 'LIST_UNAVAILABLE' });
  await refused('LIST_IN_PANEL', 'an open that failed before it left the page');
  await assert.rejects(nav.search({ ...s, page: { evaluate: async () => { throw new Error('stop'); } } }, 'x'), /stop/);
  await refused('LIST_IN_PANEL', 'a search');
  await s.page.reload();
  await s.page.getByText('Acme').waitFor();
  await refused('LIST_IN_PANEL', 'a reload');
  // The panel is closed: the open tab still holds another list, until the user opens the asked one there.
  await s.page.locator('.compact').evaluate((e) => { e.className = 'collapsed navexSplitViewWrapper'; e.hidden = true; });
  await refused('NOT_ON_LIST', 'a closed panel');
  await s.page.evaluate(() => history.replaceState(null, '', '/lightning/o/Thing__c/list?filterName=All'));
  await assert.rejects(list.run(s, 'delete', { row: 'nobody' }), { code: 'ROW_NOT_FOUND' }); // it goes to the page
  // An open that left the page and did not find its list holds sf_list to that list too.
  await assert.rejects(nav.openList(s, 'Thing__c', 'Mine', { timeout: 1_500 }), { code: 'LIST_UNAVAILABLE' });
  await refused('NOT_ON_LIST', 'an open that failed after it left the page');
  await s.page.goto(ORIGIN + ACCOUNTS); // another page: what it shows is what the caller opened last
  await s.page.getByText('Acme').waitFor();
  await assert.rejects(list.run(s, 'delete', { row: 'nobody' }), { code: 'ROW_NOT_FOUND' });
});

test('sf_list open on a console\'s own list as Split View goes on from the panel it becomes beside the record, no org', { timeout: 30_000 }, async (t) => {
  consoleApi(t);
  // Measured: with no tab selected the panel is main's own list; a row opens in a tab and the panel stays, with no list in the URL.
  const press = "event.preventDefault(); history.replaceState(null, '', this.getAttribute('href')); section.classList.add('active'); section.innerHTML = '<records-highlights2>h</records-highlights2>'";
  const s = await page(t, consolePage({ url: RECORD, title: 'All', tabAt: null, rows: [ID, ID2].map((id, i) => `<li role="row"><a href="/lightning/r/Thing__c/${id}/view" onclick="${press}">SMOKE TEST ${i}</a></li>`).join('') }));
  await s.page.goto(`${ORIGIN}/lightning/o/Thing__c/list?filterName=All`);
  await s.page.waitForURL(`${ORIGIN}/lightning`);
  await s.page.evaluate(() => history.replaceState(null, '', '/lightning/o/Thing__c/list?filterName=All'));
  assert.equal((await list.run(s, 'open', { row: 'SMOKE TEST 0' })).recordId, ID);
  assert.equal((await list.run(s, 'open', { row: 'SMOKE TEST 1' })).recordId, ID2);
  // A row whose link holds no id: its checkbox does.
  await s.page.locator('a').first().evaluate((a, id) => { a.setAttribute('onclick', a.getAttribute('onclick').replace("this.getAttribute('href')", JSON.stringify(a.getAttribute('href')))); a.setAttribute('href', 'javascript: void();'); a.insertAdjacentHTML('beforebegin', `<input type="checkbox" id="23:0__${id}">`); }, ID);
  const again = () => list.ACTIONS.open[0](s, { row: 'SMOKE TEST 0', timeout: 10_000 });
  assert.equal((await again()).recordId, ID);
  await s.page.locator('input').evaluate((e) => e.remove());
  await assert.rejects(again(), (e) => e.code === 'RECORD_NOT_SHOWN' && /no record id/.test(e.message));
  await assert.rejects(list.run(s, 'delete', { row: 'SMOKE TEST 1' }), (e) => e.code === 'LIST_IN_PANEL' && /Things All/.test(e.message));
  await assert.rejects(list.run(s, 'open', { row: 'nobody' }), (e) => e.code === 'ROW_NOT_FOUND' && /drew 2 rows/.test(e.message) && !e.evidence.hintUnread);
  await s.page.locator('h1 span').last().evaluate((e) => { e.textContent = 'Mine'; }); // the user picks another list in the panel
  await assert.rejects(list.run(s, 'open', { row: 'SMOKE TEST 0' }), { code: 'NOT_ON_LIST' });
});

test('sf_list open on a console tab\'s own list never takes a row from the side panel, no org', { timeout: 60_000 }, async (t) => {
  consoleApi(t);
  const s = await page(t, consolePage({ url: '/lightning/o/Thing__c/list?filterName=All', title: 'Mine', rows: ROW.replace('SMOKE TEST A', 'Panel row'), main: '<h1>Things</h1><table role="grid" aria-label="All"><tr><td>Tab row</td></tr></table>' }));
  await nav.openList(s, 'Thing__c', 'All', { timeout: 4_000 });
  await assert.rejects(list.run(s, 'open', { row: 'SMOKE TEST A' }), { code: 'NOT_FOUND' }); // this tab has no display menu
  assert.equal(await nav.displayOf(s.page, 'All'), 'Table');
  await s.page.locator('table').evaluate((e) => e.remove());
  assert.equal(await nav.displayOf(s.page, 'All'), undefined, 'the panel is not this list as Split View');
  // The tab's list as Split View has a pane of its own, beside the panel's.
  await s.page.locator('section').evaluate((e, html) => { e.innerHTML = html; }, `<records-highlights2>h</records-highlights2><ul role="grid" aria-label="Select an item from this list to open it."><li role="row"><a href="${RECORD}" onclick="event.preventDefault(); history.replaceState(null, '', '${RECORD}'); document.querySelector('section').dataset.opened = 1">SMOKE TEST A</a></li></ul>`);
  const own = await nav.openList(Object.assign(s, { page: Object.assign(s.page, { goto: async () => {} }) }), 'Thing__c', 'All', { timeout: 4_000 });
  assert.doesNotMatch(await own.ariaSnapshot(), /Panel row/);
  assert.equal((await list.run(s, 'open', { row: 'SMOKE TEST A' })).recordId, ID);
});
