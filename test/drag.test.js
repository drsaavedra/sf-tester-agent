'use strict';

// The drag tool: a page of the test's own for each way a drag can end, then the fixture's HTML5 list and a list's column on an org.
const test = require('node:test');
const assert = require('node:assert/strict');
const { drag: { drag }, nav, AT } = require('..');
const { auth, env, skip, localPage, startSession } = require('./helpers');

const code = (c, re, more = () => true) => (e) => { assert.equal(e.code, c, e.stack); assert.match(e.message, re); assert.ok(more(e.evidence), JSON.stringify(e.evidence)); return true; };
const plain = ({ [AT]: at, ...out }) => { assert.ok(at.released); return out; };

// Three drop zones: Done keeps the drop, Locked only highlights, Ignored takes the event and does nothing.
const BOARD = `<style>section,li{border:1px solid;padding:10px;margin:5px}.hot{background:gold}[role=img]{position:absolute;top:600px;width:40px;height:40px;background:teal;left:50px}#stuck{left:300px}</style>
<main><ul aria-label="Open"><li draggable="true">Alpha</li><li draggable="true">Beta</li></ul>
<section aria-label="Done"><h3>Done</h3></section><section aria-label="Locked"><h3>Locked</h3></section><section aria-label="Ignored"><h3>Ignored</h3></section></main>
<button disabled>Off</button><button id="under">Under</button><div role="img" aria-label="Knob" id="knob"></div><div role="img" aria-label="Stuck" id="stuck"></div>
<script>
window.log = [];
document.querySelectorAll('li').forEach((li) => li.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', li.textContent)));
for (const z of document.querySelectorAll('section')) {
  const n = z.getAttribute('aria-label');
  z.addEventListener('dragenter', () => z.classList.add('hot'));
  z.addEventListener('dragleave', () => { z.classList.remove('hot'); if (window.say && n === 'Locked') document.querySelector('ul').insertAdjacentHTML('afterend', '<p>Not here</p>'); });
  z.addEventListener('dragover', (e) => { if (n !== 'Locked') e.preventDefault(); });
  z.addEventListener('drop', (e) => { e.preventDefault(); z.classList.remove('hot'); const t = e.dataTransfer.getData('text/plain'); log.push(t); if (n !== 'Done') return;
    const li = [...document.querySelectorAll('li')].find((x) => x.textContent === t); z.append(li); if (window.refuse) setTimeout(() => document.querySelector('ul').prepend(li), 600); });
}
const knob = document.getElementById('knob');
knob.addEventListener('mousedown', (d) => { const x0 = knob.offsetLeft; const move = (e) => { knob.style.left = x0 + e.pageX - d.pageX + 'px'; };
  document.addEventListener('mousemove', move); document.addEventListener('mouseup', () => document.removeEventListener('mousemove', move), { once: true }); });
</script>`;
const board = async (t) => { const page = await localPage(t); await page.goto(`data:text/html,${encodeURIComponent(BOARD)}`); return page; };

test('an HTML5 drop that the page keeps is an effect, and the DataTransfer carries its data', { timeout: 60_000 }, async (t) => {
  const page = await board(t);
  assert.deepEqual(plain(await drag(page, { source: { text: 'Alpha' }, to: { text: 'Done' } })), { changed: 'content', dropped: true });
  assert.deepEqual(await page.evaluate(() => [window.log, document.querySelector('section').innerText.split(/\s+/)]), [['Alpha'], ['Done', 'Alpha']]);
});

test('a zone that only highlights has not taken the drop, though a message opens between it and the source', { timeout: 60_000 }, async (t) => {
  const page = await board(t);
  await page.evaluate(() => { window.say = true; });
  await assert.rejects(drag(page, { source: { text: 'Alpha' }, to: { text: 'Locked' } }), code('DRAG_NO_EFFECT', /did not accept the drop/, (e) => e.started === true && e.dropped === false));
  assert.ok(await page.getByText('Not here').count() > 0, 'control: the page did change, and the zone moved down');
});

test('a drop the page takes and ignores, or puts back, is no effect', { timeout: 60_000 }, async (t) => {
  const page = await board(t);
  await assert.rejects(drag(page, { source: { text: 'Alpha' }, to: { text: 'Ignored' } }), code('DRAG_NO_EFFECT', /took the drop event, but nothing/, (e) => e.dropped === true));
  assert.deepEqual(await page.evaluate(() => window.log), ['Alpha'], 'control: the drop event ran');
  await page.evaluate(() => { window.refuse = true; });
  await assert.rejects(drag(page, { source: { text: 'Alpha' }, to: { text: 'Done' } }), code('DRAG_NO_EFFECT', /took the drop event/));
});

test('a drag by an offset gives the px moved, and one that moves nothing along it fails', { timeout: 60_000 }, async (t) => {
  const page = await board(t);
  assert.deepEqual(plain(await drag(page, { source: { role: 'img', name: 'Knob' }, by: { x: 70 } })), { moved: { x: 70, y: 0 } });
  const { moved } = await drag(page, { source: { role: 'img', name: 'Knob' }, to: { role: 'img', name: 'Stuck' } }); // no HTML5 drag: it moves itself
  assert.equal(moved.x, 180);
  // Down 30 px on the press, as a line of text that opens above does, and nothing sideways.
  await page.evaluate(() => { const s = document.getElementById('stuck'); s.addEventListener('mousedown', () => { s.style.top = '630px'; }); });
  await assert.rejects(drag(page, { source: { role: 'img', name: 'Stuck' }, by: { x: 50 } }), code('DRAG_NO_EFFECT', /did not move or change size along 50, 0 px/));
});

test('a covered, disabled or off-page end stops the drag before the press', { timeout: 60_000 }, async (t) => {
  const page = await board(t);
  await page.evaluate(() => {
    window.presses = 0;
    window.addEventListener('mousedown', () => { window.presses += 1; }, true);
    const r = document.getElementById('under').getBoundingClientRect();
    document.body.insertAdjacentHTML('beforeend', `<div style="position:absolute;left:${r.x}px;top:${r.y}px;width:${r.width}px;height:${r.height}px"></div>`);
  });
  const blocked = (args, reason, end) => assert.rejects(drag(page, { timeout: 1_000, ...args }), code('DRAG_BLOCKED', /Nothing was dragged/, (e) => e.reason === reason && e.end === end));
  await blocked({ source: { name: 'Under' }, by: { x: 5 } }, 'covered', 'source');
  await blocked({ source: { text: 'Alpha' }, to: { name: 'Under' } }, 'covered', 'target');
  await blocked({ source: { name: 'Off', role: undefined }, by: { x: 5 } }, 'disabled', 'source');
  await blocked({ source: { role: 'img', name: 'Knob' }, by: { x: 5_000 } }, 'offPage', 'release');
  await assert.rejects(drag(page, { source: { text: 'Alpha' } }), code('BAD_ARGS', /give to .* or by/));
  await assert.rejects(drag(page, { source: { text: 'Alpha' }, by: { x: 0 } }), code('BAD_ARGS', /moves nothing/));
  assert.equal(await page.evaluate(() => window.presses), 0);
  await drag(page, { source: { role: 'img', name: 'Knob' }, by: { x: 5 } });
  assert.equal(await page.evaluate(() => window.presses), 1, 'control: a drag that runs is counted');
});

test('on an org: the HTML5 list, and a list column', { skip, timeout: 180_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  await s.page.goto(`${s.origin}/lightning/cmp/c__sfUiDrag`);
  const c = s.page.locator('c-sf-ui-drag');
  await c.getByText('Alpha', { exact: true }).waitFor({ timeout: 60_000 });
  assert.deepEqual(plain(await drag(c, { source: { text: 'Alpha' }, to: { text: 'Done' } })), { changed: 'content', dropped: true });
  assert.equal(await c.getByRole('status').innerText(), 'Dropped Alpha on Done');
  await assert.rejects(drag(c, { source: { text: 'Beta' }, to: { text: 'Locked' } }), code('DRAG_NO_EFFECT', /did not accept the drop/));
  await nav.openList(s, 'SfUiProbe__c', 'All');
  const slider = { role: 'slider', name: (await s.page.getByRole('slider', { name: /column width$/ }).first().getAttribute('aria-label')).trim() };
  const width = () => s.page.getByRole('slider', { name: slider.name, exact: true }).evaluate((e) => { let n = e; while (n.localName !== 'th') n = n.parentNode || n.host; return Math.round(n.getBoundingClientRect().width); });
  // The org keeps a user's widths, so the column ends where it began.
  const was = await width();
  assert.equal((await drag(s.page, { source: slider, by: { x: 80 } })).moved.x, 80);
  assert.equal(await width(), was + 80);
  await drag(s.page, { source: slider, by: { x: -80 } });
  assert.equal(await width(), was);
});
