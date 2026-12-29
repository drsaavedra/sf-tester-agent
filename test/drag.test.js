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
  assert.deepEqual(plain(await drag(page, { source: { text: 'Alpha' }, to: { text: 'Done' } })), { dropped: true, source: { lost: 'Alpha' }, target: { gained: 'Alpha' } });
  assert.deepEqual(await page.evaluate(() => [window.log, document.querySelector('section').innerText.split(/\s+/)]), [['Alpha'], ['Done', 'Alpha']]);
});

test('a zone that only highlights has not taken the drop, though a message opens between it and the source', { timeout: 60_000 }, async (t) => {
  const page = await board(t);
  await page.evaluate(() => { window.say = true; });
  await assert.rejects(drag(page, { source: { text: 'Alpha' }, to: { text: 'Locked' } }), code('DRAG_NO_EFFECT', /did not accept the drop/, (e) => e.started === true && e.dropped === false && e.saw.elsewhere.gained.startsWith('Not here')));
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

// One small page per way a page can answer a drag. takes: a zone that accepts the drop, then does what the case says.
const browsers = new WeakMap(); // one browser a test, a page a case
const at = async (t, html, script = '') => {
  const page = await localPage(t, browsers.get(t));
  browsers.set(t, page.context().browser());
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.goto(`data:text/html,${encodeURIComponent(`<style>body{margin:0}[draggable],.box{width:120px;height:30px;background:%23cde}#zone{width:200px;height:60px;border:1px solid}</style>${html}<script>
    const $ = (s) => document.querySelector(s);
    const takes = (z, then) => { z.addEventListener('dragover', (e) => e.preventDefault()); z.addEventListener('drop', (e) => { e.preventDefault(); then(z, e); }); };
    const follow = (el, up = () => {}) => el.addEventListener('mousedown', (d) => { d.preventDefault(); const x0 = el.offsetLeft;
      const move = (e) => { el.style.left = x0 + e.pageX - d.pageX + 'px'; };
      document.addEventListener('mousemove', move); document.addEventListener('mouseup', (e) => { document.removeEventListener('mousemove', move); up(e); }, { once: true }); });
    ${script}</script>`)}`);
  return page;
};
const CARD = '<div draggable="true" id="card">Card</div>';
const toZone = { source: { text: 'Card' }, to: { text: 'Zone' } };

test('a drop that the page answers in words comes back with the words and their place, and no move', { timeout: 60_000 }, async (t) => {
  const page = await at(t, `${CARD}<p id="says"></p><div id="zone">Zone</div>`, "takes($('#zone'), () => { $('#says').textContent = 'You cannot drop here'; });");
  assert.deepEqual(plain(await drag(page, toZone)), { dropped: true, elsewhere: { gained: 'You cannot drop here' } });
  const inside = await at(t, `${CARD}<div id="zone">Zone</div>`, "takes($('#zone'), (z) => { z.append(' Full'); });");
  assert.deepEqual(plain(await drag(inside, toZone)), { dropped: true, target: { gained: 'Full' } });
  // The refusal is read however much text changes before it, and a second Card is no new order.
  const long = await at(t, `${CARD}<p id="log"></p><div id="zone">Zone</div><p id="says"></p>`, "takes($('#zone'), () => { $('#log').textContent = 'x'.repeat(300); $('#says').textContent = 'You cannot drop here'; });");
  assert.match((await drag(long, toZone)).elsewhere.gained, /^x{80}\.\.\. \| You cannot drop here$/);
  const twins = await at(t, `<ul><li draggable="true" id="card" role="option" aria-label="First">A</li><li>B</li><li>A</li></ul><div id="zone">Zone</div>`, "takes($('#zone'), (z) => { z.append($('#card')); });");
  assert.deepEqual(plain(await drag(twins, { source: { role: 'option', name: 'First' }, to: { text: 'Zone' } })), { dropped: true, source: { lost: 'A' }, target: { gained: 'A' } });
  const moved = await at(t, `${CARD}<div id="zone">Zone</div>`, "takes($('#zone'), (z) => { z.append($('#card')); });");
  assert.deepEqual(plain(await drag(moved, toZone)), { dropped: true, source: { lost: 'Card' }, target: { gained: 'Card' } }, 'the card itself, not what held it, is the place it left');
});

test('with no drop event an HTML5 drag has no effect, whatever text changed at either end', { timeout: 60_000 }, async (t) => {
  const page = await at(t, `<div>${CARD}<i id="n">0</i></div><div id="zone">Zone</div>`, "setInterval(() => { $('#n').textContent += 1; }, 100); $('#card').addEventListener('dragend', () => { $('#zone').append(' Not allowed'); });");
  await assert.rejects(drag(page, toZone), code('DRAG_NO_EFFECT', /did not accept the drop/, (e) => e.saw.target.gained === 'Not allowed' && e.saw.source.gained));
});

test('a value, a choice or an image that a drop puts in is what the target gained', { timeout: 90_000 }, async (t) => {
  for (const [html, script, gained] of [
    ['<textarea id="zone" aria-label="Zone"></textarea>', "z.value = '{!Name}'", '{!Name}'],
    ['<select id="zone" aria-label="Zone"><option>None<option>Card</select>', "z.value = 'Card'", 'Card'],
    ['<div id="zone" role="group" aria-label="Zone"></div>', "z.insertAdjacentHTML('beforeend', '<img alt=Photo width=20 height=20>')", '[Photo]'],
    ['<div id="zone" role="group" aria-label="Zone"><input type="checkbox"></div>', 'z.firstChild.checked = true', 'checked'],
  ]) {
    const page = await at(t, `${CARD}${html}`, `takes($('#zone'), (z) => { ${script}; });`);
    const role = { textarea: 'textbox', select: 'combobox' }[html.match(/\w+/)[0]] || 'group';
    assert.equal((await drag(page, { source: { text: 'Card' }, to: { role, name: 'Zone' } })).target?.gained, gained, html);
  }
});

test('a drag by the mouse that changes only text elsewhere, or a box the layout pushed, is no effect, and the error has the text', { timeout: 60_000 }, async (t) => {
  const page = await at(t, '<div class="box" id="gap" hidden></div><div class="box" id="item">Item</div><div id="zone">Zone</div><p id="total">Total 0</p>', "$('#item').addEventListener('mousedown', () => document.addEventListener('mouseup', () => { if (window.push) $('#gap').hidden = false; else $('#total').textContent = 'Total 1'; }, { once: true }));");
  const args = { source: { text: 'Item' }, to: { text: 'Zone' } };
  await assert.rejects(drag(page, args), code('DRAG_NO_EFFECT', /nothing at the source or the target changed/, (e) => e.saw.elsewhere.gained === 'Total 1'));
  await page.evaluate(() => { window.push = true; });
  await assert.rejects(drag(page, args), code('DRAG_NO_EFFECT', /no HTML5 drag began/));
  assert.equal(await page.locator('#gap').isVisible(), true, 'control: the item was pushed down');
});

test('a dragstart that the page cancels is a drag by the mouse', { timeout: 60_000 }, async (t) => {
  const page = await at(t, `${CARD}<div id="zone">Zone</div>`, "$('#card').addEventListener('dragstart', (e) => e.preventDefault()); document.addEventListener('mouseup', () => { $('#zone').append(' Card in'); });");
  assert.deepEqual(plain(await drag(page, toZone)), { target: { gained: 'Card in' } });
});

test('a list sorted by a drag gives its new order, also when the page draws the list again', { timeout: 60_000 }, async (t) => {
  for (const redraw of [false, true]) {
    const page = await at(t, `<ul id="list">${['Card', 'Mid', 'Zone', 'End'].map((x) => `<li draggable="true">${x}</li>`).join('')}</ul>`, `document.querySelectorAll('li').forEach((li) => takes(li, (z) => { z.after($('li')); if (${redraw}) $('ul').outerHTML += ''; }));`);
    const out = plain(await drag(page, toZone));
    // New nodes are read place by place: Card now stands where Zone did.
    if (redraw) assert.deepEqual(out.target, { lost: 'Zone', gained: 'Card' });
    else assert.deepEqual(out, { dropped: true, order: 'Mid | Zone | Card | End' });
    assert.deepEqual(await page.locator('li').allInnerTexts(), ['Mid', 'Zone', 'Card', 'End']);
  }
});

test('a board drawn again with the same content is no effect', { timeout: 60_000 }, async (t) => {
  const page = await at(t, `<main>${CARD}<div id="zone">Zone</div></main>`, "takes($('#zone'), () => { $('main').innerHTML += ''; window.drawn = true; });");
  await assert.rejects(drag(page, toZone), code('DRAG_NO_EFFECT', /took the drop event, but nothing/));
  assert.equal(await page.evaluate(() => window.drawn), true, 'control: the drop drew it again');
});

test('a drop that opens another page gives its url, and a page that closes or loads itself again is an error', { timeout: 60_000 }, async (t) => {
  const go = await at(t, `${CARD}<div id="zone">Zone</div>`, "takes($('#zone'), () => { location.href = 'about:blank'; });");
  assert.equal((await drag(go, toZone)).url, 'about:blank');
  const same = await at(t, `${CARD}<div id="zone">Zone</div>`, "takes($('#zone'), () => location.reload());");
  const body = await same.content(); // a data: address does not load again
  await same.route('https://sf.test/', (r) => r.fulfill({ contentType: 'text/html', body }));
  await same.goto('https://sf.test/');
  await assert.rejects(drag(same, toZone), /destroyed/);
  for (const args of [toZone, { source: { text: 'Card' }, by: { x: 50 } }]) {
    const page = await at(t, `${CARD}<div id="zone">Zone</div>`, "takes($('#zone'), () => {});");
    const closing = drag(page, args);
    setTimeout(() => page.close(), 2_000);
    await assert.rejects(closing, /closed/);
  }
});

test('a list that sorts while the card is over it and never takes a drop has the new order, with dropped: false', { timeout: 30_000 }, async (t) => {
  const page = await at(t, `<ul>${['Card', 'Mid', 'Zone'].map((x) => `<li draggable="true">${x}</li>`).join('')}</ul>`, "const zone = document.querySelectorAll('li')[2]; zone.addEventListener('dragenter', () => zone.after($('li')), { once: true });");
  assert.deepEqual(plain(await drag(page, toZone)), { dropped: false, order: 'Mid | Zone | Card' });
});

test('a source that the page places or sizes by any property is an effect of a drag onto a target', { timeout: 60_000 }, async (t) => {
  const bar = (up, more = '') => at(t, `<div style="width:900px"><div class="box" id="bar">Bar</div>${more}</div><svg width="900" height="60"><circle id="dot" role="img" aria-label="Dot" cx="20" cy="30" r="15"></circle></svg><div id="zone" style="margin-left:300px">Zone</div>`, `document.addEventListener('mouseup', () => { ${up} });`);
  const by = async (page, source) => plain(await drag(page, { source, to: { text: 'Zone' } }));
  assert.deepEqual(await by(await bar("$('#bar').style.marginLeft = '180px';"), { text: 'Bar' }), { moved: { x: 180, y: 0 } });
  assert.deepEqual(await by(await bar("$('#bar').style.width = '200px';", '<div class="box">Next</div>'), { text: 'Bar' }), { resized: { width: 80, height: 0 } });
  assert.deepEqual(await by(await bar("$('#dot').setAttribute('cx', 200);"), { role: 'img', name: 'Dot' }), { moved: { x: 180, y: 0 } });
});

test('a drop that a frame answers with another page gives its address', { timeout: 30_000 }, async (t) => {
  const page = await at(t, '');
  await page.route('https://sf.test/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('next') ? 'Next' : `${CARD}<div id="zone">Zone</div><script>const z = document.querySelector('#zone'); z.ondragover = (e) => e.preventDefault(); z.ondrop = (e) => { e.preventDefault(); location.href = '/next'; };</script>` }));
  await page.setContent('<iframe src="https://sf.test/first" width="600" height="400"></iframe>');
  assert.equal((await drag(page.frameLocator('iframe'), toZone)).url, 'https://sf.test/next');
});

test('a drop goes to the part of a target that shows: a tall column, a zone longer than its scroller', { timeout: 60_000 }, async (t) => {
  for (const html of [`${CARD}<div style="height:300px"></div><section id="zone" aria-label="Zone" style="height:3000px"></section>`,
    `${CARD}<div style="height:200px;width:300px;overflow:auto"><section id="zone" aria-label="Zone" style="height:900px"></section></div><p style="height:600px">Below</p>`]) {
    const page = await at(t, html, "takes($('#zone'), (z) => { z.append('Got it'); });");
    assert.deepEqual(plain(await drag(page, { source: { text: 'Card' }, to: { role: 'region', name: 'Zone' } })), { dropped: true, target: { gained: 'Got it' } }, html);
  }
  // And the press: the middle of this source's whole box is under the window.
  const smooth = await at(t, `<style>html{scroll-behavior:smooth}</style>${CARD}<div style="height:900px"></div><div id="zone">Zone</div>`, "takes($('#zone'), (z) => { z.append(' Got it'); });");
  assert.equal((await drag(smooth, toZone)).target?.gained, 'Got it', 'a page that scrolls smoothly');
  const page = await at(t, '<div draggable="true" role="group" aria-label="Tall" style="position:absolute;top:400px;height:2000px">Tall</div><div id="zone">Zone</div>', "takes($('#zone'), (z) => { z.append('Got it'); });");
  assert.equal((await drag(page, { source: { role: 'group', name: 'Tall' }, to: { text: 'Zone' } })).target.gained, 'Got it');
});

test('a source that the way to its target scrolled under a fixed header is moved clear before the press', { timeout: 60_000 }, async (t) => {
  const page = await at(t, `<header style="position:fixed;top:0;width:100%;height:100px;background:gray">Header</header><div style="height:450px"></div>${CARD}<div style="height:480px"></div><div id="zone">Zone</div><div style="height:900px"></div>`, "takes($('#zone'), (z) => { z.append(' Got it'); });");
  assert.equal((await drag(page, toZone)).target?.gained, 'Got it');
});

test('a target that the page draws again once a drag begins is found again, and one that leaves is said to be gone', { timeout: 60_000 }, async (t) => {
  const start = (then) => `const zones = () => takes($('#zone'), (z) => { z.append(' Got it'); }); zones(); $('#card').addEventListener('dragstart', () => setTimeout(() => { ${then} }));`;
  const page = await at(t, `${CARD}<main><div id="zone">Zone</div></main>`, start("$('main').innerHTML = '<br><div id=zone>Zone</div>'; zones();"));
  assert.deepEqual(plain(await drag(page, toZone)), { dropped: true, target: { gained: 'Got it' } });
  // Drawn lower down when the mouse comes over it: the zone at the first point is no longer there for the release.
  const late = await at(t, `${CARD}<main><div id="zone">Zone</div></main>`, "takes($('#zone'), () => {}); $('#zone').addEventListener('dragenter', () => setTimeout(() => { $('main').innerHTML = '<div style=height:200px></div><div id=zone>Zone</div>'; takes($('#zone'), (z) => { z.append(' Got it'); }); }), { once: true });");
  assert.deepEqual(plain(await drag(late, toZone)), { dropped: true, target: { gained: 'Got it' } });
  const gone = await at(t, `${CARD}<main><div id="zone">Zone</div></main>`, start("$('main').innerHTML = '';"));
  await assert.rejects(drag(gone, { ...toZone, timeout: 2_000 }), code('DRAG_STOPPED', /"Card" was pressed, then the drag stopped: the target "Zone" left the page\. Escape was pressed and the mouse released at \d+, \d+/, (e) => e.saw.target.lost === 'Zone'));
  // Gone when the mouse is over it: the release must not drop on what stands there now.
  const under = await at(t, `${CARD}<main><div id="zone">Zone</div></main>`, "takes($('#zone'), () => {}); $('#zone').addEventListener('dragenter', () => { $('main').innerHTML = '<div id=other style=height:80px>Other</div>'; takes($('#other'), (z) => { z.append(' dropped'); }); }, { once: true });");
  await assert.rejects(drag(under, { ...toZone, timeout: 2_000 }), code('DRAG_STOPPED', /left the page/));
  assert.equal(await under.locator('#other').innerText(), 'Other', 'Escape came before the release');
  const two = await at(t, `${CARD}<main><div id="zone">Zone</div></main>`, start("$('main').innerHTML = '<p>Zone</p><p>Zone</p>';"));
  await assert.rejects(drag(two, { ...toZone, timeout: 2_000 }), code('DRAG_STOPPED', /AMBIGUOUS: 2 elements with text "Zone"/));
});

test('a drag by an offset measures an element drawn again, one that grows, a value it sets, and no scroll', { timeout: 90_000 }, async (t) => {
  const by = { x: 70 };
  const knob = '<div id="knob" class="box" role="img" aria-label="Knob" style="position:absolute;left:50px;top:100px"></div>';
  const Knob = { role: 'img', name: 'Knob' };
  const again = await at(t, `<main>${knob}</main>`, "follow($('#knob'), () => { $('main').innerHTML += ''; });");
  assert.deepEqual(plain(await drag(again, { source: Knob, by })), { moved: { x: 70, y: 0 } });
  const named = await at(t, '<main><button id="knob" style="position:absolute;left:50px;top:100px">Resize</button></main>', "follow($('#knob'), () => { $('main').innerHTML += ''; });");
  assert.deepEqual(plain(await drag(named, { source: { name: 'Resize', role: undefined }, by })), { moved: { x: 70, y: 0 } });
  const left = await at(t, `<main>${knob}</main>`, "follow($('#knob'), () => { $('main').innerHTML = ''; });");
  await assert.rejects(drag(left, { source: Knob, by }), code('DRAG_NO_EFFECT', /nothing there has that aim now/));
  const grows = await at(t, knob, "$('#knob').addEventListener('mousedown', () => document.addEventListener('mouseup', () => { $('#knob').style.width = '190px'; }, { once: true }));");
  assert.deepEqual(plain(await drag(grows, { source: Knob, by })), { moved: { x: 0, y: 0 }, resized: { width: 70, height: 0 } });
  const range = await at(t, '<input type="range" aria-label="Level" style="width:400px" value="50">');
  assert.deepEqual(Object.keys(plain(await drag(range, { source: { role: 'slider', name: 'Level' }, by })).source), ['lost', 'gained']);
  const scrolls = await at(t, `<div id="s" style="width:400px;overflow:auto"><div style="width:2000px;height:200px;position:relative">${knob}</div></div>`, "$('#knob').addEventListener('mousedown', () => { $('#s').scrollLeft = 20; });");
  await assert.rejects(drag(scrolls, { source: Knob, by }), code('DRAG_NO_EFFECT', /did not move/));
  assert.equal(await scrolls.evaluate(() => document.querySelector('#s').scrollLeft), 20, 'control: the table did scroll');
});

test('an end that the page draws again while it is checked is checked again', { timeout: 30_000 }, async (t) => {
  const page = await at(t, `<main>${CARD}</main><div id="zone">Zone</div>`, "takes($('#zone'), (z) => { z.append(' Got it'); });");
  // Drawn again once, between the first look at the card and the check that it takes a click.
  let drawn = 0;
  const get = page.getByText.bind(page);
  page.getByText = (...a) => { const l = get(...a); const inner = l.locator.bind(l);
    l.locator = (...b) => { const m = inner(...b); const click = m.click.bind(m); m.click = async (o) => { if (a[0] === 'Card' && !drawn) { drawn += 1; await page.evaluate(() => { document.querySelector('main').innerHTML += ''; }); } return click(o); }; return m; };
    return l; };
  assert.equal((await drag(page, toZone)).target?.gained, 'Got it');
  assert.equal(drawn, 1);
});

test('a divider aimed as its slider is dragged by the handle beside it', { timeout: 30_000 }, async (t) => {
  const page = await at(t, `<style>input{position:absolute;opacity:0;width:1px;height:1px}</style><div style="position:relative"><input type="range" aria-label="Name column width" tabindex="-1"><span class="slds-resizable__handle" style="position:absolute;left:200px;width:10px;height:30px;background:red"></span></div>`, "follow($('.slds-resizable__handle'));");
  assert.deepEqual(plain(await drag(page, { source: { role: 'slider', name: 'Name column width' }, by: { x: 70 } })), { moved: { x: 70, y: 0 } });
});

test('a hover style at the target is no effect, and ends in two frames are refused', { timeout: 60_000 }, async (t) => {
  const page = await at(t, `<style>#tip{display:none}#zone:hover #tip{display:block}</style>${CARD}<div id="zone"><b>Zone</b><i id="tip">Hint</i></div><iframe srcdoc="<p>Inner</p>"></iframe>`, "takes($('#zone'), () => {});");
  await assert.rejects(drag(page, toZone), code('DRAG_NO_EFFECT', /took the drop event, but nothing/, (e) => !e.saw));
  await assert.rejects(drag(page, { source: { text: 'Card' }, to: { text: 'Inner' }, toScope: page.frameLocator('iframe') }), code('BAD_ARGS', /different frames/));
});

test('an end with no name is called by its role, and a page for no component is refused', { timeout: 30_000 }, async (t) => {
  const page = await at(t, '<button disabled></button>');
  await assert.rejects(drag(page, { source: { name: '' }, by: { x: 5 }, timeout: 1_000 }), code('DRAG_BLOCKED', /the source button with no name takes no drag/));
  await assert.rejects(drag(page, { source: { name: '' }, to: { text: 'x', flexiPageApiName: 'Page' } }), code('BAD_ARGS', /give to\.lwcApiName/));
});

test('on an org: the HTML5 list, and a list column', { skip, timeout: 180_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  await s.page.goto(`${s.origin}/lightning/cmp/c__sfUiDrag`);
  const c = s.page.locator('c-sf-ui-drag');
  await c.getByText('Alpha', { exact: true }).waitFor({ timeout: 60_000 });
  const { elsewhere: _, ...out } = plain(await drag(c, { source: { text: 'Alpha' }, to: { text: 'Done' } }));
  assert.deepEqual(out, { dropped: true, source: { lost: 'Alpha' }, target: { gained: 'Alpha' } });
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
