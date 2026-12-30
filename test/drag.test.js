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
  assert.deepEqual(plain(await drag(page, { source: { text: 'Alpha' }, to: { text: 'Done' } })), { dropped: true, source: { lost: 'Alpha' }, target: { gained: 'Alpha' }, order: 'Beta | Done | Alpha', moved: { x: -24, y: 171 }, resized: { width: 8, height: 0 } });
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

// The texts and dropped, without the px and the order, which cases of their own hold.
const texts = ({ moved, resized, order, ...rest }) => rest;

test('a drop that the page answers in words comes back with the words and their place', { timeout: 60_000 }, async (t) => {
  const page = await at(t, `${CARD}<p id="says"></p><div id="zone">Zone</div>`, "takes($('#zone'), () => { $('#says').textContent = 'You cannot drop here'; });");
  assert.deepEqual(texts(plain(await drag(page, toZone))), { dropped: true, elsewhere: { gained: 'You cannot drop here' } });
  const inside = await at(t, `${CARD}<div id="zone">Zone</div>`, "takes($('#zone'), (z) => { z.append(' Full'); });");
  assert.deepEqual(plain(await drag(inside, toZone)), { dropped: true, target: { gained: 'Full' } });
  // The refusal is read however much text changes before it, and a second Card is no new order.
  const long = await at(t, `${CARD}<p id="log"></p><div id="zone">Zone</div><p id="says"></p>`, "takes($('#zone'), () => { $('#log').textContent = 'x'.repeat(300); $('#says').textContent = 'You cannot drop here'; });");
  assert.match((await drag(long, toZone)).elsewhere.gained, /^x{197}\.\.\. \| You cannot drop here$/);
  const twins = await at(t, `<ul><li draggable="true" id="card" role="option" aria-label="First">A</li><li>B</li><li>A</li></ul><div id="zone">Zone</div>`, "takes($('#zone'), (z) => { z.append($('#card')); });");
  assert.deepEqual(texts(plain(await drag(twins, { source: { role: 'option', name: 'First' }, to: { text: 'Zone' } }))), { dropped: true, source: { lost: 'A' }, target: { gained: 'A' } });
  const moved = await at(t, `${CARD}<div id="zone">Zone</div>`, "takes($('#zone'), (z) => { z.append($('#card')); });");
  assert.deepEqual(texts(plain(await drag(moved, toZone))), { dropped: true, source: { lost: 'Card' }, target: { gained: 'Card' } }, 'the card itself, not what held it, is the place it left');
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
    assert.deepEqual([out.dropped, out.order, out.moved], [true, 'Mid | Zone | Card', { x: 0, y: 90 }], 'two places down, as the target went one up');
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
  assert.deepEqual(plain(await drag(page, toZone)), { dropped: false, order: 'Mid | Zone | Card', moved: { x: 0, y: 90 } });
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
  const smooth = await at(t, `<style>html{scroll-behavior:smooth}</style>${CARD}<div style="height:9000px"></div><div id="zone">Zone</div>`, "takes($('#zone'), (z) => { z.append(' Got it'); });");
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
  assert.deepEqual(plain(await drag(page, toZone)), { dropped: true, target: { gained: 'Got it' }, moved: { x: 0, y: -18 } }, 'the target went down');
  // Drawn lower down when the mouse comes over it: the zone at the first point is no longer there for the release.
  const late = await at(t, `${CARD}<main><div id="zone">Zone</div></main>`, "takes($('#zone'), () => {}); $('#zone').addEventListener('dragenter', () => setTimeout(() => { $('main').innerHTML = '<div style=height:200px></div><div id=zone>Zone</div>'; takes($('#zone'), (z) => { z.append(' Got it'); }); }), { once: true });");
  assert.deepEqual(texts(plain(await drag(late, toZone))), { dropped: true, target: { gained: 'Got it' } });
  // The card's own list takes drops too: the drag is cancelled, not dropped there.
  const gone = await at(t, `<ul>${CARD}</ul><main><div id="zone">Zone</div></main>`, `takes($('ul'), (z) => { z.append(' dropped'); }); ${start("$('main').innerHTML = '';")}`);
  await assert.rejects(drag(gone, { ...toZone, timeout: 2_000 }), code('DRAG_STOPPED', /"Card" was pressed, then the drag stopped: the target "Zone" left the page\. Escape was pressed and the mouse released at \d+, \d+/, (e) => { assert.deepEqual(e.saw, { target: { lost: 'Zone' } }); return true; }));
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
  await assert.rejects(drag(left, { source: Knob, by }), code('DRAG_NO_EFFECT', /drew it again, and its aim now gives NOT_FOUND/));
  const grows = await at(t, knob, "$('#knob').addEventListener('mousedown', () => document.addEventListener('mouseup', () => { $('#knob').style.width = '190px'; }, { once: true }));");
  assert.deepEqual(plain(await drag(grows, { source: Knob, by })), { resized: { width: 70, height: 0 } });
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

const ZONE = '<div id="zone">Zone</div>';
const noEffect = (page, args, re, more) => assert.rejects(drag(page, args), code('DRAG_NO_EFFECT', re, more));

test('a scroll or a layout shift that carries both ends is no move', { timeout: 120_000 }, async (t) => {
  const far = '<div style="height:1500px"></div>';
  const inert = { source: { text: 'Item' }, to: { text: 'Zone' } };
  const item = '<div class="box">Item</div>';
  for (const html of [`<main>${item}${far}${ZONE}</main>`, `<header style="position:fixed;top:0">Top</header><main>${item}${far}${ZONE}</main>`,
    `<div style="height:300px;overflow:auto"><main>${item}${far}${ZONE}</main></div>`,
    // Only one end is in what scrolls: a list of its own, and a bar that stays where it is. The page scrolls back on the release.
    `${item}<div style="height:300px;overflow:auto">${far}${ZONE}</div>`, `<div style="position:fixed;top:0">${item}</div><div style="height:60px"></div>${far}${ZONE}`]) {
    await noEffect(await at(t, html, "document.addEventListener('mouseup', () => { scrollTo(0, 0); document.querySelectorAll('div').forEach((d) => { d.scrollTop = 0; }); });"), inert, /no HTML5 drag began/, (e) => !e.saw);
  }
  const scroller = await at(t, `<div class="box" role="group" aria-label="Item" style="overflow:auto"><div style="height:200px">Text</div></div>${ZONE}`, "document.addEventListener('mouseup', () => { $('.box').scrollTop = 50; });");
  await noEffect(scroller, { source: { role: 'group', name: 'Item' }, to: { text: 'Zone' } }, /no HTML5 drag began/);
  await noEffect(await at(t, `<main>${CARD}${far}${ZONE}</main>`, "takes($('#zone'), () => {});"), toZone, /took the drop event, but nothing/);
  const onUp = (then) => `document.addEventListener('mouseup', () => { ${then} });`;
  const banner = await at(t, `<header>Top</header><main>${item}${ZONE}</main>`, onUp("$('header').insertAdjacentHTML('afterend', '<p>Not allowed</p>');"));
  await noEffect(banner, inert, /no HTML5 drag began/, (e) => e.saw.elsewhere.gained === 'Not allowed');
  const narrower = await at(t, `<style>main,main *{width:auto!important}</style><main>${item}${ZONE}</main>`, onUp("$('main').style.marginRight = '200px'; document.body.append('Not allowed');"));
  await noEffect(narrower, inert, /no HTML5 drag began/, (e) => e.saw.elsewhere.gained === 'Not allowed');
  // Under half a px of the source's own, and over it as seen from the target: no size of 0 by 0.
  const half = await at(t, `${item}${ZONE}`, onUp("$('.box').style.height = '30.3px'; $('#zone').style.height = '59.7px';"));
  await noEffect(half, inert, /no HTML5 drag began/);
  // The known limit: a message between the ends moves one of them, and comes back beside it.
  const between = await at(t, `${item}<p id="says" style="margin:0"></p>${ZONE}`, onUp("$('#says').innerHTML = '<div style=height:34px>Not allowed</div>';"));
  assert.deepEqual(plain(await drag(between, inert)), { moved: { x: 0, y: -34 }, elsewhere: { gained: 'Not allowed' } });
});

test('a new order is named beside a message, inside a row, and in a list drawn again', { timeout: 120_000 }, async (t) => {
  const list = (item, script) => at(t, `<ul>${['Card', 'Mid', 'Zone'].map((x) => `<li draggable="true">${item(x)}</li>`).join('')}</ul><p id="says"></p>`, `const li = () => [...document.querySelectorAll('li')]; ${script}`);
  const sorts = "li()[2].after(li()[0]);";
  const saved = await list((x) => x, `takes(li()[2], () => { ${sorts} $('#says').textContent = 'Order saved'; });`);
  const out = plain(await drag(saved, toZone));
  assert.deepEqual([out.dropped, out.order, out.elsewhere], [true, 'Mid | Zone | Card', { gained: 'Order saved' }]);
  const live = `let done; document.addEventListener('dragenter', (e) => { if (!done && li()[2].contains(e.target)) { done = true; ${sorts}`;
  for (const [name, item, more] of [['a text in the row', (x) => `<span>${x}</span>`, ''], ['drawn again', (x) => x, "$('ul').innerHTML += '';"], ['a handle with no text', (x) => `<b role="img" aria-label="Move ${x}" style="display:inline-block;width:9px;height:9px"></b>${x}`, '']]) {
    const page = await list(item, `${live} ${more} } });`);
    const source = name.startsWith('a handle') ? { role: 'img', name: 'Move Card' } : { text: 'Card' };
    const r = plain(await drag(page, { source, to: { text: 'Zone' } }));
    assert.deepEqual([r.dropped, r.order.replace(/\[Move \w+\] \| /g, '')], [false, 'Mid | Zone | Card'], name);
  }
  // A sibling that comes or goes before the card leaves it where it stood, also one with the same text as another.
  const same = await list((x) => x, "li()[1].addEventListener('dragenter', () => { $('ul').insertAdjacentHTML('afterbegin', '<li>Mid</li>'); }, { once: true }); li()[2].addEventListener('dragenter', () => $('ul').insertAdjacentHTML('afterbegin', '<li>New</li>'), { once: true });");
  await noEffect(same, toZone, /did not accept the drop/);
  // Nor does a message that goes from above the list to below it.
  const message = await at(t, `<p id="top">Not allowed</p><main><div class="box">Item</div>${ZONE}</main><p id="end"></p>`, "document.addEventListener('mouseup', () => { $('#top').textContent = ''; $('#end').textContent = 'Not allowed'; });");
  await noEffect(message, { source: { text: 'Item' }, to: { text: 'Zone' } }, /no HTML5 drag began/);
});

test('a target that never stands still is scrolled to and dropped on', { timeout: 60_000 }, async (t) => {
  const page = await at(t, `<style>@keyframes w{to{transform:scale(1.05)}}.w{animation:w .2s infinite alternate}</style>${CARD}<div style="height:1500px"></div>${ZONE}`, "takes($('#zone'), (z) => { z.append(' Got it'); }); $('#card').addEventListener('dragstart', () => setTimeout(() => $('#zone').classList.add('w')));");
  assert.equal((await drag(page, { ...toZone, timeout: 3_000 })).target?.gained, 'Got it');
});

test('a source that the target\'s hover draws again or moves is pressed where it is', { timeout: 60_000 }, async (t) => {
  const drawn = await at(t, `<main>${CARD}</main>${ZONE}`, "takes($('#zone'), (z) => { z.append(' Got it'); }); $('#zone').addEventListener('mouseenter', () => { $('main').innerHTML += ''; });");
  assert.equal((await drag(drawn, toZone)).target?.gained, 'Got it');
  // The hint opens above the source and stays, or closes when the mouse leaves for the source.
  for (const closes of [false, true]) {
    const page = await at(t, `<style>#zone{position:absolute;top:200px}</style><div id="hint" hidden style="height:60px">Hint</div>${CARD}${ZONE}`, `takes($('#zone'), (z) => { z.append(' Got it'); }); $('#zone').addEventListener('mouseenter', () => { $('#hint').hidden = false; }); if (${closes}) $('#zone').addEventListener('mouseleave', () => { $('#hint').hidden = true; });`);
    assert.equal((await drag(page, toZone)).target?.gained, 'Got it', `closes: ${closes}`);
  }
});

test('an old and a new element with one aim is not settled yet, and is named when it stays', { timeout: 60_000 }, async (t) => {
  const page = (ms) => at(t, '<main><button id="knob" style="position:absolute;left:50px;top:100px">Resize</button></main>', `follow($('#knob'), () => setTimeout(() => { $('main').innerHTML += $('main').innerHTML; setTimeout(() => $('button').remove(), ${ms}); }));`);
  const args = { source: { name: 'Resize' }, by: { x: 70 } };
  assert.deepEqual(plain(await drag(await page(900), args)), { moved: { x: 70, y: 0 } });
  await assert.rejects(drag(await page(60_000), args), (e) => { assert.equal(e.code, 'DRAG_NO_EFFECT', e.stack); assert.match(e.message, /drew it again.*AMBIGUOUS: 2 buttons named "Resize"/); assert.ok(e[AT].released); return true; });
});

test('a page that opens another one during the drag is DRAG_STOPPED with its address', { timeout: 60_000 }, async (t) => {
  const html = `${CARD}<div class="box">Item</div>${ZONE}<script>document.addEventListener(EVENT, (e) => { if (e.type === 'dragstart' || (e.buttons && e.clientX > 540)) location.href = '/next'; });</script>`;
  for (const [event, args] of [['dragstart', toZone], ['mousemove', { source: { text: 'Item' }, by: { x: 80 } }]]) {
    const page = await at(t, '');
    await page.route('https://sf.test/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('next') ? 'Next' : html.replace('EVENT', `'${event}'`) }));
    await page.goto('https://sf.test/first');
    await assert.rejects(drag(page, args), (e) => { assert.equal(e.code, 'DRAG_STOPPED', e.stack); assert.match(e.message, /the page opened https:\/\/sf\.test\/next/); assert.equal(e.evidence.url, 'https://sf.test/next'); assert.ok(e[AT].released); return true; });
  }
});

test('a mouse drag that stops goes back to its start, and the page gets no Escape', { timeout: 60_000 }, async (t) => {
  const page = await at(t, `<div id="item" class="box" style="position:relative">Item</div><main>${ZONE}</main>`, "follow($('#item'), () => {}); $('#item').addEventListener('mousedown', () => setTimeout(() => $('#zone').remove())); window.keys = []; document.addEventListener('keydown', (e) => keys.push(e.key)); document.addEventListener('mouseup', (e) => { window.up = [e.clientX, e.clientY]; });");
  await assert.rejects(drag(page, { source: { text: 'Item' }, to: { text: 'Zone' }, timeout: 1_000 }), code('DRAG_STOPPED', /The mouse went back to its start and was released at 60, 15/));
  assert.deepEqual(await page.evaluate(() => [window.keys, window.up, document.querySelector('#item').offsetLeft]), [[], [60, 15], 0]);
});

test('a target that leaves takes only its own text with it, and an error of the tool itself is no stopped drag', { timeout: 60_000 }, async (t) => {
  const page = await at(t, `<section><h3>To do</h3>${CARD}<p>Beta</p></section><section><h3>Done</h3><p>Gamma</p>${ZONE}</section>`, "$('#card').addEventListener('dragstart', () => setTimeout(() => $('#zone').remove()));");
  await assert.rejects(drag(page, { ...toZone, timeout: 1_000 }), code('DRAG_STOPPED', /left the page/, (e) => { assert.deepEqual(e.saw, { target: { lost: 'Zone' } }); return true; }));
  const bug = await at(t, `${CARD}${ZONE}`);
  const size = bug.viewportSize.bind(bug);
  await bug.evaluate(() => document.addEventListener('mousedown', () => { window.pressed = true; }));
  let pressed;
  const down = bug.mouse.down.bind(bug.mouse);
  bug.mouse.down = async () => { await down(); pressed = true; };
  bug.viewportSize = () => { if (pressed) throw new TypeError('a bug'); return size(); };
  await assert.rejects(drag(bug, toZone), (e) => e instanceof TypeError && e.message === 'a bug');
});

test('a long refusal comes back whole, and the last text is kept after many others', { timeout: 60_000 }, async (t) => {
  const says = 'You cannot move this opportunity to the Closed Won stage before the primary quote has been approved by finance';
  const page = await at(t, `${CARD}${ZONE}<div id="log"></div>`, `takes($('#zone'), () => { $('#log').innerHTML = Array.from({ length: 40 }, (_, i) => '<p>A line that changed too, number ' + i + '</p>').join('') + '<p>${says}</p>'; });`);
  const { gained } = (await drag(page, toZone)).elsewhere;
  assert.match(gained, /^A line that changed too, number 0 \| .* \| and \d+ more \| /);
  assert.ok(gained.endsWith(` | ${says}`), gained);
  assert.ok(gained.length < 460, `${gained.length}`);
});

test('a hover style of the source itself is no effect of a drag by an offset', { timeout: 30_000 }, async (t) => {
  const page = await at(t, '<style>#tip{display:none}#item:hover #tip{display:block}</style><div id="item" class="box"><b>Item</b><i id="tip">Hint</i></div>');
  await noEffect(page, { source: { role: undefined, text: 'Item' }, by: { y: 200 } }, /did not move/);
  await page.evaluate(() => { document.querySelector('#item').tabIndex = 0; document.querySelector('#item').setAttribute('role', 'button'); });
  await noEffect(page, { source: { name: /^Item/ }, by: { y: 200 } }, /did not move/);
});

test('on an org: the HTML5 list, and a list column', { skip, timeout: 180_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  await s.page.goto(`${s.origin}/lightning/cmp/c__sfUiDrag`);
  const c = s.page.locator('c-sf-ui-drag');
  await c.getByText('Alpha', { exact: true }).waitFor({ timeout: 60_000 });
  const { elsewhere: _, ...out } = texts(plain(await drag(c, { source: { text: 'Alpha' }, to: { text: 'Done' } })));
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
