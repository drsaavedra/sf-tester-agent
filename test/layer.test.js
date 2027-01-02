'use strict';

// layer.onTop on the fixture's probe component: a z-index 9999 button and a plain one under the component's own
// SLDS dialog and under a LightningModal, a button half cut off by an overflow-hidden parent, and an info icon with
// no role in a nested child, which a reader sees only as the text "Info".

const test = require('node:test');
const assert = require('node:assert/strict');
const { session, lwc, act, modal, layer } = require('..');
const { expectReading, expectRelations, map } = require('../src/checks');
const { auth, env, skip, probe, localPage, startSession } = require('./helpers');

test('layer', { skip, timeout: 300_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const id = await probe(s, t);
  const host = () => lwc.scope(s, id, 'sfUiProbe');
  const check = async (name) => layer.onTop(await host(), { name });

  await t.test('with no modal open both layers are on top, every point hitting the button itself', async () => {
    for (const name of ['High layer', 'Low layer']) {
      const r = await check(name);
      assert.equal(r.modalOpen, false);
      assert.equal(r.points.length, 5);
      assert.equal(r.onTop, true, name);
    }
  });

  await t.test('the component\'s own dialog covers the plain button, and the z-index 9999 one draws over it', async () => {
    await act.click(await host(), { name: 'Open inline dialog' });
    try {
      const high = await check('High layer');
      assert.equal(high.modalOpen, true);
      assert.equal(high.onTop, true, 'the z-index 9999 button draws over the open dialog');
      const low = await check('Low layer');
      assert.equal(low.onTop, false);
      for (const p of low.points) {
        assert.equal(p.onTarget, false);
        assert.ok(['div', 'section'].includes(p.top.tag) && p.top.hosts[0] === 'c-sf-ui-probe', JSON.stringify(p.top)); // the dialog, not a host
      }
    } finally {
      await act.click(s.page.getByRole('dialog', { name: 'Inline dialog' }), { name: 'Close inline dialog' });
    }
  });

  // The page behind a LightningModal is aria-hidden, and its stacking context is below the modal at any z-index.
  // The icon's "Info" is 1px assistive text; measuring that span would miss the 16px icon a user sees.
  await t.test('an icon with no role is found by its text, measured as the icon, and covered by the dialog', async () => {
    const help = await lwc.scope(s, id, 'sfUiProbeHelp');
    await assert.rejects(layer.onTop(help, { name: 'Info', role: 'img', timeout: 2_000 }), { code: 'NOT_FOUND' });
    const open = await layer.onTop(help, { text: 'Info' });
    const icon = await help.locator('lightning-icon').boundingBox(); // the helptext's button is 16px too, beside it
    assert.deepEqual([open.onTop, open.box.x, open.box.width, open.box.height], [true, Math.round(icon.x), 16, 16]);
    await act.click(await host(), { name: 'Open inline dialog' });
    try {
      const covered = await layer.onTop(help, { text: 'Info' });
      assert.equal(covered.onTop, false);
      assert.ok(covered.points.every((p) => p.top && p.top.label === 'Inline dialog'), JSON.stringify(covered.points));
    } finally {
      await act.click(s.page.getByRole('dialog', { name: 'Inline dialog' }), { name: 'Close inline dialog' });
    }
  });

  await t.test('a LightningModal covers even the z-index 9999 button, which its page context traps', async () => {
    await act.click(await host(), { name: 'Open dialog' });
    const m = await modal.find(s);
    try {
      const high = await check('High layer');
      assert.equal(high.modalOpen, true);
      assert.equal(high.onTop, false);
      assert.ok(high.points.every((p) => p.top && p.top.hosts.some((h) => h.startsWith('lightning-modal'))), JSON.stringify(high.points));
    } finally {
      await act.click(m, { name: 'Done with dialog' });
      await m.waitFor({ state: 'hidden' });
    }
  });

  await t.test('a button twice as wide as its overflow-hidden parent shows half, and names the parent', async () => {
    const r = await check('Half clipped');
    assert.equal(r.visible, 0.5);
    assert.deepEqual([r.clippedBy.tag, r.clippedBy.hosts[0]], ['div', 'c-sf-ui-probe']);
    const at = Object.fromEntries(r.points.map((p) => [p.at, p.onTarget]));
    assert.deepEqual([at.topLeft, at.topRight], [true, false], 'the cut-off side hits what is behind it');
  });

  await t.test('an unclipped button shows whole', async () => {
    const r = await check('Not clipped');
    assert.deepEqual([r.visible, r.clippedBy], [1, null]);
  });

  // An empty name is the unnamed icon button under that column, not "measure the whole component".
  await t.test('an unnamed icon button is measured by row and column', async () => {
    const r = await layer.onTop(await host(), { name: '', row: 'row two', column: 'Inline' });
    assert.deepEqual([r.onTop, r.box.width, r.box.height], [true, 32, 32], JSON.stringify(r.box));
  });

  // The same clip read by measure agrees with onTop, and a selector inside a synthetic-shadow component counts
  // what getByRole counts there.
  await t.test('measure reads the half-clipped button and sweeps the component\'s buttons', async () => {
    const r = await layer.measure(await host(), { name: 'Half clipped' });
    assert.deepEqual([r.elements[0].visible, r.elements[0].clippedBy.hosts[0], r.viewport.width], [0.5, 'c-sf-ui-probe', session.VIEWPORT.width]);
    const all = await layer.measure(await host(), { selector: 'button' });
    const tagged = await (await host()).getByRole('button', { includeHidden: true }).evaluateAll((els) => els.filter((e) => e.localName === 'button').length);
    assert.equal(all.count, tagged); // role=button also holds non-<button> elements
    assert.ok(all.count > 3 && all.rendered === all.count, JSON.stringify([all.count, all.rendered]));
    const self = await layer.measure(await host());
    assert.ok(self.count === 1 && self.elements[0].tag === 'c-sf-ui-probe', JSON.stringify(self.elements[0]));
  });

  // The control is the same component before the resize; the probe's flexible width must follow the window.
  await t.test('a resize reflows the page, and measure reads the new viewport', async () => {
    const before = (await layer.measure(await host())).elements[0].rect.width;
    try {
      assert.deepEqual(await session.resize(s, { width: 900 }), { width: 900, height: session.VIEWPORT.height });
      const after = await layer.measure(await host());
      assert.equal(after.viewport.width, 900);
      assert.ok(after.elements[0].rect.width < before, JSON.stringify([before, after.elements[0].rect.width]));
    } finally {
      await session.resize(s, session.VIEWPORT);
    }
  });

  // A Lightning tooltip opens on hover; the control is the same text not showing before it.
  await t.test('hovering the helptext opens its tooltip', async () => {
    const help = await lwc.scope(s, id, 'sfUiProbeHelp');
    const tip = s.page.getByText('Help from a nested component').locator('visible=true');
    assert.equal(await tip.count(), 0);
    try {
      await act.hover(help, { name: 'Help' });
      const seen = await act.waitFor(s.page, { text: 'Help from a nested component', timeout: 5_000 }); // the tester's own read
      assert.ok(seen);
      // sf_hover's description sends the tester to sf_wait because the bubble mounts outside main; pin that.
      assert.equal(await s.page.getByRole('main').getByText('Help from a nested component').locator('visible=true').count(), 0);
    } finally {
      await act.hover(await host(), { name: 'Low layer' }); // move off, so later tests see no tooltip
    }
  });

  await t.test('the whole page is no target', async () => {
    await assert.rejects(layer.onTop(s.page), { code: 'BAD_ARGS' });
  });
});

// Lightning may render base components in native shadow, where the assistive text's parent is a shadow root.
test('layer icon text in native shadow, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<x-icon></x-icon>');
  await page.evaluate(() => {
    document.querySelector('x-icon').attachShadow({ mode: 'open' }).innerHTML = '<svg width="16" height="16"><rect width="16" height="16"/></svg>'
      + '<span style="position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0)">Info</span>';
  });
  const r = await layer.onTop(page.locator('body'), { text: 'Info' });
  assert.deepEqual([r.onTop, r.box.width > 1], [true, true], JSON.stringify(r));
});

// layer.measure on a local page: a CSS grid, an icon pair inside a shadow root (one display:none, the copy a
// querySelectorAll would count as on screen), a box twice as wide as its overflow-hidden parent, and a button.
test('layer measure, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setViewportSize({ width: 1000, height: 600 });
  await page.setContent(`<div class="grid" style="display:grid;grid-template-columns:200px 100px;width:300px"><i>a</i><i>b</i></div>
    <x-card></x-card>
    <div class="clip" style="overflow:hidden;width:100px"><div class="wide" style="width:250px;height:10px"></div></div>
    <button style="width:80px">Go</button>`);
  await page.evaluate(() => {
    document.querySelector('x-card').attachShadow({ mode: 'open' }).innerHTML = '<span class="icon" style="display:inline-block;width:16px;height:16px"></span>'
      + '<span class="icon" style="display:none;width:16px;height:16px"></span>';
  });
  const body = page.locator('body');

  await t.test('a selector crosses the shadow root and counts every match, rendered or not', async () => {
    const r = await layer.measure(body, { selector: '.icon' });
    assert.deepEqual([r.count, r.rendered, r.inView, r.elements.length], [2, 1, 1, 2]);
    assert.deepEqual(r.elements[0].hosts, ['x-card']);
    assert.deepEqual(r.viewport, { width: 1000, height: 600 });
  });

  await t.test('named computed styles come back, kebab or camel case', async () => {
    const r = await layer.measure(body, { selector: '.grid', styles: ['grid-template-columns', 'gridTemplateColumns', 'display'] });
    assert.deepEqual(r.elements[0].styles, { 'grid-template-columns': '200px 100px', gridTemplateColumns: '200px 100px', display: 'grid' });
    assert.equal(r.elements[0].rect.width, 300);
  });

  await t.test('overflow on the clipping parent, visible share and clippedBy on the wide child', async () => {
    const parent = (await layer.measure(body, { selector: '.clip' })).elements[0];
    assert.deepEqual(parent.overflow, { x: 150, y: 0 });
    const child = (await layer.measure(body, { selector: '.wide' })).elements[0];
    assert.deepEqual([child.rect.width, child.rect.right - child.rect.x, child.visible, child.clippedBy.tag], [250, 250, 0.4, 'div']);
  });

  await t.test('one element by role and name, and a miss is a count of 0, not an error', async () => {
    const r = await layer.measure(body, { name: 'Go' });
    assert.deepEqual([r.count, r.elements[0].tag, r.elements[0].rect.width], [1, 'button', 80]);
    assert.equal((await layer.measure(body, { selector: '.none', timeout: 100 })).count, 0);
  });

  // The agent proves with it that an icon button is not there: no text is drawn for a wait to see.
  await t.test('a role= selector finds an icon button by its whole name, in a shadow root too, and not one that is hidden', async () => {
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', `<div id="icons"><button aria-label="Delete"><svg></svg></button><button title="New Case"><svg></svg></button>
      <button aria-label="Edit" style="display:none"><svg></svg></button><x-icons></x-icons></div>`));
    await page.evaluate(() => { document.querySelector('x-icons').attachShadow({ mode: 'open' }).innerHTML = '<button aria-label="Clone"><svg></svg></button>'; });
    const rendered = async (name) => (await layer.measure(body, { selector: `role=button[name="${name}"]`, timeout: 100 })).rendered;
    assert.deepEqual(await Promise.all(['Delete', 'New Case', 'Clone', 'New', 'Edit'].map(rendered)), [1, 1, 1, 0, 0]);
    // Under aria-hidden it reads 0 though drawn, as an Aura page marks what holds a dialog: [include-hidden] finds it, and none that CSS hides.
    await page.evaluate(() => document.querySelector('#icons').setAttribute('aria-hidden', 'true'));
    const all = async (name) => (await layer.measure(body, { selector: `role=button[name="${name}"][include-hidden]`, timeout: 100 })).rendered;
    assert.deepEqual([await rendered('Delete'), await all('Delete'), await all('Edit')], [0, 1, 0]);
    await page.evaluate(() => document.querySelector('#icons').remove());
    assert.deepEqual([await rendered('Delete'), await all('Delete')], [0, 0]);
  });

  await t.test('expect holds a measured px within its tolerance, and a count exactly', async () => {
    const r = await layer.measure(body, { selector: '.wide' }); // 250 px wide
    assert.equal(expectReading(r, { path: 'elements.0.rect.width', value: 252, tolerance: 2 }), r);
    assert.throws(() => expectReading(r, { path: 'elements.0.rect.width', value: 253, tolerance: 2 }), { code: 'MEASURE_MISMATCH' });
    assert.throws(() => expectReading(r, { path: 'count', value: 2, tolerance: 1 }), { code: 'MEASURE_MISMATCH' });
  });

  await t.test('an element that CSS hides is 0 visible and not in view, a faded one is not', async () => {
    const box = (id, css, inner = 'Text') => `<div id="${id}" style="width:100px;height:20px;${css}">${inner}</div>`;
    await page.setContent(box('plain', '') + box('hidden', 'visibility:hidden', '<b>In</b><u style="visibility:visible">Back</u>') + box('skips', 'content-visibility:hidden', '<b>In</b>')
      + box('auto', 'content-visibility:auto') + box('faded', 'opacity:0') + '<span id="inline" style="content-visibility:hidden">Drawn</span>'
      + '<svg style="content-visibility:hidden;width:20px;height:20px"></svg><iframe style="content-visibility:hidden;width:200px;height:60px" srcdoc="<p>Framed</p>"></iframe>');
    const seen = async (selector) => { const r = await layer.measure(body, { selector }); return [r.elements[0].visible, r.inView, r.rendered]; };
    for (const s of ['#plain', '#hidden u', '#auto', '#faded', '#inline']) assert.deepEqual(await seen(s), [1, 1, 1], s);
    for (const s of ['#hidden', '#hidden b', '#skips', '#skips b', 'svg', 'iframe']) assert.deepEqual(await seen(s), [0, 0, 1], s);
    assert.equal((await layer.measure(body, { selector: '#faded' })).elements[0].drawnOpacity, 0);
    const framed = await layer.measure(body, { frame: 'iframe', selector: 'p' });
    assert.deepEqual([framed.elements[0].visible, framed.inView], [0, 0], 'in an iframe that CSS hides');
  });

  await t.test('a page with no aim is refused', async () => {
    await assert.rejects(layer.measure(page), { code: 'BAD_ARGS' });
  });
});

// What a screen reader gets and the contrast of the text, each only when asked, beside the layout reading and a relation.
test('layer measure adds control and contrast only when asked, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  const body = page.locator('body');
  const open = (html) => page.setContent(`<style>body { background: #fff; margin: 0 } button { color: #000; background: #fff; border: 0 }</style>${html}`);
  const pick = ({ elements }) => elements.map((e) => [e.control?.name, e.contrast?.ok, e.contrast?.ratio]);
  await open('<button>Save</button><button aria-label="Close" style="color:#ccc">x</button><p style="background:linear-gradient(#fff, #000)">Words</p>');

  await t.test('neither without being asked, one without the other, and each on its own element', async () => {
    const [plain, control, contrast, both] = await Promise.all([{}, { control: true }, { contrast: true }, { control: true, contrast: true }].map((more) => layer.measure(body, { selector: 'button', ...more })));
    assert.deepEqual(plain.elements.map((e) => ['control' in e, 'contrast' in e]), [[false, false], [false, false]]);
    assert.deepEqual(pick(control), [['Save', undefined, undefined], ['Close', undefined, undefined]]);
    assert.deepEqual(pick(contrast), [[undefined, true, 21], [undefined, false, 1.6]]);
    assert.deepEqual(pick(both), [['Save', true, 21], ['Close', false, 1.6]]);
    assert.deepEqual(both.elements.map((e) => e.rect), plain.elements.map((e) => e.rect));
  });

  await t.test('one element by name, a component itself, a gradient, no match, and the first 50 of more', async () => {
    assert.deepEqual(pick(await layer.measure(body, { name: 'Close', control: true, contrast: true })), [['Close', false, 1.6]]);
    assert.equal((await layer.measure(page.locator('button').first(), { control: true })).elements[0].control.role, 'button');
    const words = await layer.measure(body, { selector: 'p', contrast: true });
    assert.equal(words.elements[0].contrast.unknown, 'a gradient');
    assert.throws(() => expectReading(words, { path: 'elements.0.contrast.ok', value: true }), { code: 'CANNOT_TELL' });
    assert.deepEqual((await layer.measure(body, { selector: '.none', timeout: 100, control: true, contrast: true })).elements, []);
    await open('<button>Many</button>'.repeat(52));
    const many = await layer.measure(body, { selector: 'button', control: true });
    assert.deepEqual([many.count, many.elements.length, many.elements[49].control.name], [52, 50, 'Many']);
  });

  await t.test('with a label that gives no text drawn as dots, as onTop gives none', async () => {
    await open('<style>.dots { -webkit-text-security: disc } #over { position: fixed; inset: 0 0 auto; height: 200px; background: #eee }</style><p class="dots" id="key"> <b>4111</b> </p><div id="row">Key <b class="dots">4111</b> end</div><select class="dots"><option>4111</option></select><textarea class="dots">4111</textarea><div id="plain">Own</div>');
    const labels = async (selector) => (await layer.measure(body, { selector, contrast: true })).elements.map((e) => e.label);
    assert.deepEqual([await labels('#key'), await labels('#row'), await labels('select'), await labels('textarea')], [['password'], ['Key password end'], ['password'], ['password']]);
    await page.evaluate(() => Object.defineProperty(document.querySelector('#plain'), 'textContent', { get: () => 'Light' }));
    assert.deepEqual(await labels('#plain'), ['Light'], "what LWC's synthetic shadow gives for a component stays");
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div id="over" class="dots">4222</div>'));
    const under = JSON.stringify([await layer.onTop(page.locator('#key')), await layer.onTop(page.locator('#row'))]);
    assert.match(under, /"label":"password"/);
    assert.doesNotMatch(under, /4111|4222/);
    const { covered } = await page.locator('#row').evaluate(layer.read, { covered: true });
    assert.deepEqual(covered.map((c) => [c.text, c.top.label]), [['Key', 'password'], ['password', 'password'], ['end', 'password']], 'the covered texts');
  });

  await t.test('with the label of a component whose template holds a text of its own', async () => {
    await open('<x-own>Hello <b>you</b></x-own><x-dots style="-webkit-text-security: disc">4111</x-dots><div id="over" style="position:fixed;inset:0;background:#eee"></div>');
    // As LWC's synthetic shadow: the parent of a text at the root of a template is the shadow root, which is no element.
    await page.evaluate(() => { for (const host of document.querySelectorAll('x-own, x-dots')) Object.defineProperty(host.firstChild, 'parentElement', { get: () => null }); });
    const labels = async (selector) => (await layer.measure(body, { selector })).elements.map((e) => e.label);
    assert.deepEqual([await labels('x-own'), await labels('x-dots')], [['Hello you'], ['password']]);
    await page.evaluate(() => document.querySelector('#over').replaceWith(Object.assign(document.querySelector('x-own'), { style: 'position:fixed;inset:0;background:#eee' })));
    assert.equal((await layer.onTop(page.locator('x-dots'))).points[0].top.label, 'Hello you', 'the layer on top');
  });

  await t.test('of the control itself when its label stands for it, and the rest of what is drawn', async () => {
    // As SLDS draws them: a checkbox hidden beside its label, a toggle hidden inside it.
    await open(`<style>input.off { position: absolute; width: 1px; height: 1px; opacity: 0 }</style>
      <input class="off" type="checkbox" id="a"><label id="box" for="a" style="color:#ccc">Show inactive</label>
      <label id="toggle"><span>Notify by email</span><input class="off" type="checkbox" role="switch" checked></label>
      <label id="typed">Phone <input></label><label id="loose">Nothing</label>`);
    const read = async (aim) => (await layer.measure(body, { ...aim, control: true, contrast: true })).elements[0];
    const said = ({ control: { role, name, checked } }) => [role, name, checked];
    const drawn = ({ tag, rect, contrast }) => ({ tag, rect, contrast });
    for (const [role, name, selector, was] of [['checkbox', 'Show inactive', '#box', false], ['switch', 'Notify by email', '#toggle', true]]) {
      const label = drawn((await layer.measure(body, { selector, contrast: true })).elements[0]);
      for (const checked of [was, !was]) {
        for (const aim of [{ role, name }, { selector }]) {
          const e = await read(aim);
          assert.deepEqual(said(e), [role, name, checked], JSON.stringify(aim));
          assert.deepEqual(drawn(e), label, 'the box, the styles and the contrast are those of the label');
        }
        await page.getByRole(role, { name }).press('Space');
      }
    }
    assert.equal((await read({ selector: '#box' })).contrast.ok, false);
    assert.deepEqual(said(await read({ selector: '#typed' })), ['textbox', 'Phone', undefined]);
    assert.equal((await read({ selector: '#loose' })).control.named, false, 'a label of no control is read as itself');
    await open('<button>Save</button><input aria-label="Other">');
    await page.evaluate(() => { document.querySelector('button').control = document.querySelector('input'); });
    assert.deepEqual(said(await read({ selector: 'button' })), ['button', 'Save', undefined], 'a control property of a component is its own affair');
  });

  await t.test('of the control that holds a text, and of a text in none as itself', async () => {
    await open(`<label><input type="checkbox" checked><span>Show inactive</span></label><button><b>Save</b></button>
      <div role="tree"><div role="treeitem" tabindex="0"><span>Accounts</span></div></div><section role="dialog" aria-label="Box" tabindex="-1"><p>Words</p></section>`);
    const said = async (text) => { const { elements: [{ tag, control }] } = await layer.measure(body, { text, control: true }); return [tag, control.role, control.name]; };
    assert.deepEqual([await said('Show inactive'), await said('Save'), await said('Accounts')], [['span', 'checkbox', 'Show inactive'], ['b', 'button', 'Save'], ['span', 'treeitem', 'Accounts']]);
    assert.deepEqual(await said('Words'), ['p', 'paragraph', ''], 'not the dialog round it');
    for (const [html, want] of [['<input type="button" value="Remove">', ['input', 'button', 'Remove']], ['<input type="submit" value="Remove">', ['input', 'button', 'Remove']],
      ['<textarea aria-label="Own">Remove</textarea>', ['textarea', 'textbox', 'Own']], ['<select aria-label="Own" size="2"><option>Remove</option></select>', ['option', 'listbox', 'Own']],
      ...['textbox', 'searchbox', 'spinbutton', 'slider'].map((role) => [`<div role="${role}" aria-label="Own" tabindex="0"><span>Remove</span></div>`, ['span', role, 'Own']])]) {
      await open(`<div role="listbox"><div role="option" aria-label="Row">${html}</div></div>`);
      assert.deepEqual(await said('Remove'), want, 'not the option round it');
    }
    await open('<div role="region" aria-label="Details" tabindex="0"><h2>Billing</h2></div><div tabindex="0"><h3>Card</h3></div>');
    assert.deepEqual([await said('Billing'), await said('Card')], [['h2', 'heading', 'Billing'], ['h3', 'heading', 'Card']], 'nor what only takes the focus: a region that scrolls, or a card');
  });

  await t.test('beside a relation, for each match and not for the one it is held to', async () => {
    await open('<button>Save</button><button style="color:#ccc">Copy</button><p id="low">Under</p>');
    const r = await layer.relate(body, { selector: 'button', control: true, contrast: true }, body, { selector: '#low' });
    assert.equal(expectRelations(r, { relations: ['above'] }), r);
    assert.deepEqual([pick(r), r.to.control, r.to.contrast], [[['Save', true, 21], ['Copy', false, 1.6]], undefined, undefined]);
  });

  await t.test('in an iframe, and not told when the frame is faded, mixed or hidden around it', async () => {
    const framed = async (css, { around = '', button = '' } = {}) => {
      await open(`<div style="${around}"><iframe style="${css}" srcdoc="<body style='background:#fff'><button ${button} style='color:#000;background:#fff'>In</button>"></iframe></div>`);
      return (await layer.measure(body, { frame: 'iframe', selector: 'button', control: true, contrast: true })).elements[0];
    };
    const plain = await framed('');
    assert.deepEqual([plain.control.name, plain.contrast.ok], ['In', true]);
    const mixed = 'its frame is faded or mixed with the page';
    for (const [css, around] of [['opacity:.3'], ['', 'opacity:.3'], ['filter:invert(1)'], ['mix-blend-mode:multiply'], ['mask-image:linear-gradient(#000, #0000)']]) assert.equal((await framed(css, { around })).contrast.unknown, mixed, css || around);
    assert.equal((await framed('', { around: 'display:contents;opacity:.3' })).contrast.ok, true, 'an element with no box fades nothing');
    const again = async (change) => { await framed('', { around: 'opacity:.3' }); await page.evaluate(change); return (await layer.measure(body, { frame: 'iframe', selector: 'button', contrast: true })).elements[0].contrast; };
    assert.equal((await again(() => { const d = document.createElement('dialog'); document.querySelector('div').append(d); d.append(document.querySelector('iframe')); d.showModal(); return new Promise((ok) => { document.querySelector('iframe').onload = ok; }); })).ok, true, 'nor does one round an open dialog');
    assert.equal((await again(() => Object.defineProperty(document.querySelector('iframe'), 'parentNode', { value: document.body }))).unknown, mixed, 'a faded one that the synthetic shadow leaves out of parentNode');
    assert.ok((await framed('content-visibility:hidden')).contrast.unknown, 'a hidden frame');
    assert.equal((await framed('opacity:.3', { button: 'disabled' })).contrast.exempt, 'disabled', 'a disabled control has no minimum in any frame');
  });
});

// Two controls and the button they sit beside, a hidden and a boxless one, and the button's own row, which it is centred in.
test('layer relate reads two elements in one state of the page, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  const body = page.locator('body');
  const at = (x, y, width, height, css = '') => `style="position:absolute;left:${x}px;top:${y}px;width:${width}px;height:${height}px;${css}"`;
  const open = (more = '') => page.setContent(`<section ${at(0, 0, 400, 60)}><button class="c" ${at(10, 10, 80, 40)}>Clear</button><button class="c" ${at(100, 10, 80, 40)}>Copy</button><button id="add" ${at(190, 10, 20, 40)}>Add</button></section>
    <button id="hidden" ${at(10, 10, 80, 40, 'visibility:hidden')}>Hidden</button><button id="gone" style="display:none">Gone</button>${more}`);
  await open();
  const held = async (aim, to, relations, toScope = body) => expectRelations(await layer.relate(body, { timeout: 1_000, ...aim }, toScope, { timeout: 1_000, ...to }), { relations });
  const code = (c, re = /./) => (e) => e.code === c && re.test(e.message);

  await t.test('one element, every match of a selector, and a box it is centred in', async () => {
    const r = await held({ name: 'Clear' }, { name: 'Add' }, ['leftOf', 'sameRow', 'alignedTop']);
    assert.deepEqual([r.elements[0].rect.right, r.to.rect.x, r.to.label, r.to.shown, r.elements[0].hides], [90, 190, 'Add', undefined, undefined]);
    assert.equal((await held({ selector: '.c' }, { selector: '#add' }, ['leftOf', 'sameRow', 'centredY'])).count, 2);
    await held({ name: 'Add' }, {}, ['centredX', 'centredY'], page.locator('section'));
    await assert.rejects(held({ selector: 'section button' }, { selector: '#hidden' }, ['alignedTop']), code('MEASURE_MISMATCH', /"Hidden" has no box or is hidden/));
    await assert.rejects(held({ selector: '.c' }, { name: 'Copy', nth: 1 }, ['leftOf']), code('BAD_ARGS', /one of those the selector matches/));
    await assert.rejects(held({ selector: '.c' }, { selector: 'section' }, ['centredX']), code('MEASURE_MISMATCH', /2 of 2 matches fail/));
  });

  await t.test('nth picks one match of a selector on either side, and to must be one', async () => {
    assert.deepEqual((await held({ selector: '.c', nth: 1 }, { selector: '.c', nth: 2 }, ['leftOf'])).count, 1);
    await assert.rejects(held({ name: 'Add' }, { selector: '.c' }, ['rightOf']), code('AMBIGUOUS'));
    await assert.rejects(held({ name: 'Add' }, { selector: '.none' }, ['rightOf']), code('NOT_FOUND'));
  });

  await t.test('a name or a row beside a selector is refused, on either side and with no relation', async () => {
    await assert.rejects(layer.measure(body, { name: 'Add', selector: '.c' }), code('BAD_ARGS', /a selector and name/));
    await assert.rejects(held({ selector: '.c', row: 'Ada' }, { name: 'Add' }, ['leftOf']), code('BAD_ARGS', /a selector and row/));
    await assert.rejects(held({ name: 'Clear' }, { selector: '#add', text: 'Add' }, ['leftOf']), code('BAD_ARGS', /expect\.to gives a selector and text/));
  });

  await t.test('nth beside a selector with no relation, and an empty selector on either side, are refused', async () => {
    await assert.rejects(layer.measure(body, { selector: '.c', nth: 2 }), code('BAD_ARGS', /read match 2 at elements\.1/));
    await assert.rejects(layer.measure(body, { selector: '' }), code('BAD_ARGS', /the call gives an empty selector/));
    await assert.rejects(held({ name: 'Clear' }, { selector: '' }, ['leftOf']), code('BAD_ARGS', /expect\.to gives an empty selector/));
  });

  await t.test('the element itself is no other element, however it is aimed', async () => {
    await assert.rejects(held({ name: 'Add' }, { selector: '#add' }, ['sameRow']), code('BAD_ARGS', /the element itself/));
  });

  await t.test('the page keeps no handle of an element, after a pass or a refusal', async () => {
    const proto = Object.getPrototypeOf(body);
    const real = { one: proto.elementHandle, all: proto.elementHandles };
    const made = [];
    proto.elementHandle = async function (...a) { const h = await real.one.apply(this, a); made.push(h); return h; };
    proto.elementHandles = async function (...a) { const hs = await real.all.apply(this, a); made.push(...hs); return hs; };
    try {
      await held({ selector: '.c' }, { name: 'Add' }, ['leftOf']);
      await assert.rejects(held({ selector: 'section button' }, { name: 'Add' }, ['leftOf']), code('BAD_ARGS'));
    } finally { Object.assign(proto, { elementHandle: real.one, elementHandles: real.all }); }
    const live = await Promise.all(made.map((h) => h.evaluate(() => true).catch(() => false)));
    assert.deepEqual([made.length >= 7, live.filter(Boolean).length], [true, 0], `of ${made.length}`);
  });

  await t.test('no box, hidden and no match hold nothing', async () => {
    for (const aim of [{ selector: '#gone' }, { selector: '#hidden' }]) await assert.rejects(held(aim, { name: 'Add' }, ['leftOf']), code('MEASURE_MISMATCH', /holds no relation/), aim.selector);
    await assert.rejects(held({ selector: '.none' }, { name: 'Add' }, ['leftOf']), code('MEASURE_MISMATCH', /no element matches/));
  });

  await t.test('in an iframe both are in page px, and an iframe that CSS hides hides what it holds', async () => {
    const frame = (css) => `<iframe srcdoc="<button style='position:absolute;left:0;top:0;width:50px;height:40px'>In</button>" ${at(300, 10, 100, 60, `border:0;${css}`)}></iframe>`;
    await open(frame(''));
    assert.equal((await held({ frame: 'iframe', name: 'In' }, { name: 'Add' }, ['rightOf', 'alignedTop'])).elements[0].rect.x, 300);
    assert.equal((await held({ name: 'Add' }, { selector: 'iframe' }, ['leftOf', 'alignedTop'])).to.rect.width, 100, 'the iframe itself, by its selector');
    await open(frame('content-visibility:hidden'));
    await assert.rejects(held({ frame: 'iframe', text: 'In' }, { name: 'Add' }, ['rightOf']), code('MEASURE_MISMATCH', /"In" has no box or is hidden/));
  });

  await t.test('an iframe of another site, as a Visualforce page is, is compared with the page around it', async () => {
    const server = require('node:http').createServer((_, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<button style="position:absolute;left:0;top:0;height:40px">Far</button>'); });
    await new Promise((r) => server.listen(0, r));
    try {
      await page.goto(`http://127.0.0.1:${server.address().port}`); // localhost is another site, so its frame has a process of its own
      await open(`<iframe src="http://localhost:${server.address().port}" ${at(300, 10, 100, 60, 'border:0')}></iframe>`);
      await held({ frame: 'iframe', name: 'Far' }, { name: 'Add' }, ['rightOf', 'sameRow']);
      await held({ name: 'Add' }, { frame: 'iframe', name: 'Far' }, ['leftOf', 'sameRow']);
    } finally { server.closeAllConnections(); server.close(); }
  });

  await t.test('a move between the two reads is read again, and one that does not stop is no reading', async () => {
    // Reading Add moves Clear under it: times says how often.
    const moving = async (times) => {
      await open();
      await page.evaluate((n) => {
        const [add, clear] = [document.querySelector('#add'), document.querySelector('.c')];
        const box = add.getBoundingClientRect.bind(add);
        add.getBoundingClientRect = () => { if (n-- > 0) clear.style.top = `${parseInt(clear.style.top, 10) + 50}px`; return box(); };
      }, times);
    };
    await moving(1);
    await assert.rejects(held({ name: 'Clear' }, { name: 'Add' }, ['sameRow']), (e) => code('MEASURE_MISMATCH')(e) && e.evidence.actual.box.y === 60);
    await moving(Infinity);
    await assert.rejects(held({ name: 'Clear' }, { name: 'Add' }, ['leftOf']), code('TARGET_MOVED', /still moved after 5 s/));
  });

  await t.test('matches that leave after the first read are no match, not a move', async () => {
    await open();
    await page.evaluate(() => {
      const add = document.querySelector('#add');
      const box = add.getBoundingClientRect.bind(add);
      add.getBoundingClientRect = () => { setTimeout(() => document.querySelectorAll('.c').forEach((e) => e.remove())); return box(); };
    });
    // The wait for a match is longer than the 5 s the two have to stand still.
    await assert.rejects(held({ selector: '.c', timeout: 5_200 }, { name: 'Add' }, ['leftOf']), code('MEASURE_MISMATCH', /no element matches, so none is leftOf to button "Add"/));
  });

  // Add goes to each place in turn, once per read of it, or every 60 ms from the first read.
  const sliding = async (places, every) => {
    await open();
    await page.evaluate(([lefts, every]) => {
      const add = document.querySelector('#add');
      const box = add.getBoundingClientRect.bind(add);
      const go = () => { if (lefts.length) add.style.left = `${lefts.shift()}px`; };
      let started;
      add.getBoundingClientRect = () => { if (!every) setTimeout(go); else started ??= setInterval(go, every); return box(); };
    }, [places, every]);
  };

  await t.test('a to that moves beside a still element is read where it stops, for a pass and for a miss', async () => {
    await sliding([190]);
    await page.evaluate(() => { document.querySelector('#add').style.left = '20px'; });
    await held({ name: 'Clear' }, { name: 'Add' }, ['leftOf']); // it was over Clear when it was read first
    await sliding([20]);
    await assert.rejects(held({ name: 'Clear' }, { name: 'Add' }, ['leftOf']), (e) => code('MEASURE_MISMATCH')(e) && e.evidence.actual.to.x === 20);
  });

  await t.test('a to that stands still for a moment on its way has not stopped', async () => {
    await sliding([300, 280, 260, 240, 220, 200, 180, 160, 140, 120, 100, 80, 60, 40, 20], 60);
    await assert.rejects(held({ name: 'Clear' }, { name: 'Add' }, ['leftOf']), (e) => code('MEASURE_MISMATCH')(e) && e.evidence.actual.to.x === 20);
  });

  await t.test('two elements that never show together hold nothing', async () => {
    await open();
    await page.evaluate(() => {
      const [add, clear] = [document.querySelector('#add'), document.querySelector('.c')];
      const [its, mine] = [add, clear].map((e) => e.getBoundingClientRect.bind(e));
      let read; // Add is hidden when it is read first, and shows once Clear, read again, hides
      add.style.visibility = 'hidden';
      add.getBoundingClientRect = () => { read = true; return its(); };
      clear.getBoundingClientRect = () => { if (read) setTimeout(() => { clear.style.visibility = 'hidden'; add.style.visibility = ''; }); return mine(); };
    });
    await assert.rejects(held({ selector: '.c', nth: 1 }, { selector: '#add' }, ['leftOf']), code('MEASURE_MISMATCH', /"Clear" has no box or is hidden/));
  });

  await t.test('the wait for an element to show takes nothing from the 5 s it has to stand still', async () => {
    await open();
    await page.evaluate(() => {
      const [add, clear] = [document.querySelector('#add'), document.querySelector('.c')];
      clear.remove();
      setTimeout(() => {
        document.querySelector('section').prepend(clear);
        const box = add.getBoundingClientRect.bind(add);
        add.getBoundingClientRect = () => { setTimeout(() => { add.style.left = '20px'; }, 50); return box(); };
      }, 5_200);
    });
    await assert.rejects(held({ name: 'Clear', timeout: 10_000 }, { name: 'Add' }, ['leftOf']), code('MEASURE_MISMATCH', /leftOf is off by 70 px/));
  });
});

// textBox on a local page: a label whose block is wider than its text, the same label with its last word in a span
// (the control: the span's own box), the label wrapped onto two lines, and the text inside a shadow root.
// No org: Chrome draws a PDF in an embed, which has no document that a tool can read.
test('a frame that is no iframe is refused, an embed with what does show it', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<embed type="application/pdf" src="data:application/pdf,x" width="200" height="100"><div class="box">Box</div><iframe srcdoc="<p>In</p>"></iframe>');
  await assert.rejects(layer.oneFrame(page, 'embed', 1_000), (e) => e.code === 'BAD_ARGS' && /only sf_screenshot shows it/.test(e.message));
  await assert.rejects(layer.oneFrame(page, '.box', 1_000), (e) => e.code === 'BAD_ARGS' && /a <div>, not an iframe/.test(e.message));
  assert.equal(await (await layer.oneFrame(page, 'iframe', 1_000)).contentFrame().locator('p').innerText(), 'In');
});

test('layer measure textBox, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<style>div{font:14px Arial;width:400px}</style>
    <div class="a" style="white-space:pre-wrap">  Customer number  </div><div class="b" style="white-space:pre-wrap">  <i style="font-style:normal">Customer</i> <span>number</span>  </div>
    <div class="wrap" style="width:70px">Customer number</div><x-label></x-label>
    <div class="assist">Customer number<span style="position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap">Help text for this field</span><span style="visibility:hidden"> hidden tail</span></div>
    <div class="trunc" style="width:60px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Customer number</div>
    <x-slotted>Customer number</x-slotted><span class="contents" style="display:contents">Customer number</span>
    <div class="short" style="overflow:hidden;white-space:nowrap;height:10px;font:14px Arial">Short</div>
    <div class="cols" style="display:flex;flex-direction:row-reverse;justify-content:flex-end;gap:40px"><span>Left label</span><span>Right value</span></div><x-rootslot></x-rootslot><div class="aria"><span aria-hidden="true">Customer number</span></div>`);
  await page.evaluate(() => { document.querySelector('x-rootslot').attachShadow({ mode: 'open' }).innerHTML = '<slot>Root slot words</slot>'; });
  await page.evaluate(() => { document.querySelector('x-slotted').attachShadow({ mode: 'open' }).innerHTML = '<div><slot></slot></div><div><slot name="none">Fallback words</slot></div>'; });
  await page.evaluate(() => { document.querySelector('x-label').attachShadow({ mode: 'open' }).innerHTML = '<div style="font:14px Arial">Customer number</div>'; });
  const body = page.locator('body');
  const lines = async (selector) => (await layer.measure(body, { selector, textBox: true })).elements[0];

  await t.test('the last line ends where the last word does, inside a wider block', async () => {
    const a = await lines('.a');
    const word = (await layer.measure(body, { selector: '.b span' })).elements[0].rect;
    assert.equal(a.textLines.length, 1);
    assert.equal((await lines('.b')).textLines.length, 1, 'two text nodes on one line make one line');
    assert.ok(Math.abs(a.textLines[0].right - word.right) < 0.5, JSON.stringify([a.textLines[0], word]));
    assert.ok(a.rect.right - a.textLines[0].right > 200, 'the block runs well past the text');
    const first = (await layer.measure(body, { selector: '.b i' })).elements[0].rect;
    assert.ok(Math.abs(a.textLines[0].x - first.x) < 0.5 && first.x > a.rect.x, 'edge spaces are trimmed, though pre-wrap draws them');
  });

  await t.test('wrapped text gives a box per line, top to bottom', async () => {
    const w = await lines('.wrap');
    assert.equal(w.textLines.length, 2);
    assert.ok(w.textLines[1].y > w.textLines[0].y);
  });

  // The control is .a: the same words with nothing hidden end at the same x.
  await t.test('assistive and hidden text are left out of the line', async () => {
    const [assist, a] = [await lines('.assist'), await lines('.a')];
    assert.equal(assist.textLines.length, 1);
    assert.ok(Math.abs(assist.textLines[0].right - (a.textLines[0].right - (a.textLines[0].x - a.rect.x))) < 0.5, JSON.stringify([assist.textLines, a.textLines]));
  });

  await t.test('truncated text ends at its clipping box and says clipped', async () => {
    const tr = await lines('.trunc');
    assert.deepEqual([tr.textLines.length, tr.textLines[0].right <= tr.rect.right, tr.textLines[0].clipped], [1, true, true], JSON.stringify(tr));
    assert.equal((await lines('.wrap')).textLines[0].clipped, undefined);
  });

  // A <slot> is display:contents in Chrome, so slotted text and slot fallback text have a parent with no box.
  await t.test('slotted, fallback and display:contents text are read', async () => {
    assert.equal((await lines('x-slotted')).textLines.length, 2, 'the slotted words and the fallback words');
    assert.equal((await lines('.contents')).textLines.length, 1);
  });

  await t.test('a glyph box cut only at top and bottom is not clipped', async () => {
    assert.equal((await lines('.short')).textLines[0].clipped, undefined);
  });

  await t.test('two columns at one height are two lines, left to right as drawn, not in DOM order', async () => {
    const cols = await lines('.cols');
    const right = (await layer.measure(body, { selector: '.cols span:first-child' })).elements[0].rect;
    assert.equal(cols.textLines.length, 2);
    assert.ok(Math.abs(cols.textLines[1].x - right.x) < 0.5 && cols.textLines[0].x < cols.textLines[1].x, JSON.stringify(cols.textLines));
  });

  await t.test('fallback text of a slot directly in a shadow root is read from the host box', async () => {
    assert.equal((await lines('x-rootslot')).textLines.length, 1);
  });

  await t.test('aria-hidden text still draws, so it is a line', async () => {
    assert.equal((await lines('.aria')).textLines.length, 1);
  });

  await t.test('text inside a shadow root is found from its host, and no textBox means no textLines', async () => {
    assert.equal((await lines('x-label')).textLines.length, 1);
    assert.equal((await layer.measure(body, { selector: '.a' })).elements[0].textLines, undefined);
  });
});

test('layer read covered, no org', { timeout: 30_000 }, async (t) => {
  // Pins the walk's current document order (a host's light children before its shadow content) for the shared walk, not composed order.
  await t.test('covered texts come in document order', async () => {
    const pg = await localPage(t);
    await pg.setContent('<p style="position:relative"><b>First</b> <x-h>Second</x-h> <i>Third</i><span style="position:absolute;inset:0;background:#fff"></span></p>');
    await pg.evaluate(() => { document.querySelector('x-h').attachShadow({ mode: 'open' }).innerHTML = '<u>Shadow</u><slot></slot>'; });
    const r = await pg.locator('p').evaluate(layer.read, { covered: true });
    assert.deepEqual(r.covered.map((c) => c.text), ['First', 'Second', 'Shadow', 'Third']);
  });
});

test('a pointer-events none label is not covered by the input under it, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  await pg.setContent(`<div style="position:relative;width:200px"><input style="width:200px"><label style="position:absolute;left:4px;top:4px;pointer-events:none">Hint</label></div>
    <p style="position:relative;pointer-events:none">Blind<span style="position:absolute;inset:0;background:#fff;pointer-events:auto"></span></p>`);
  assert.deepEqual((await pg.locator('label').evaluate(layer.read, { covered: true })).covered, []);
  assert.deepEqual((await pg.locator('p').evaluate(layer.read, { covered: true })).covered.map((c) => c.text), ['Blind'], 'control: an overlay still covers blind text');
});

// drawnOpacity on a local page: each text's own opacity reads 1 but one, and the fade sits on an ancestor. The controls
// are a text beside each fade that nothing fades, so a walk that stops early or goes too far misreads one of them.
test('layer measure drawnOpacity, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<style>@keyframes in { from { opacity: 0 } } @keyframes pulse { from { opacity: 0.2 } to { opacity: 0.3 } }</style>
    <p>Plain</p><div style="opacity:0.5"><div><p>Parent</p></div><p style="opacity:0.5">Both</p>
      <dialog><p>Dialog</p></dialog><div popover><p>Popover</p></div></div>
    <div style="filter:brightness(1) opacity(40%)"><p>Filter</p></div>
    <div style="display:contents;opacity:0.5"><p>No box</p></div>
    <x-shell style="display:block;opacity:0.8"><p>Slotted</p></x-shell><x-shell>Host text</x-shell>
    <div style="opacity:0.5"><p id="aura">Aura</p></div>
    <button disabled style="opacity:0.45">Disabled</button><input placeholder="Placeholder">
    <iframe title="Faded" style="opacity:0.5" srcdoc="<div style='opacity:0.5'><p>Framed</p></div><i style='opacity:0.446'>Rounded once</i>"></iframe>`);
  await page.evaluate(() => {
    for (const x of document.querySelectorAll('x-shell')) x.attachShadow({ mode: 'open' }).innerHTML = '<div style="opacity:0.5"><slot></slot></div><p>Inner</p>';
    // As synthetic shadow answers for an Aura component on a record page: a parent far above the real one.
    Object.defineProperty(document.getElementById('aura'), 'parentNode', { get: () => document.body });
    document.querySelector('dialog').showModal();
    document.querySelector('[popover]').showPopover();
  });
  const body = page.locator('body');
  const read = async (aim) => (await layer.measure(body, { styles: ['opacity'], ...aim })).elements[0];
  const drawn = async (text) => (await read({ text })).drawnOpacity;

  await t.test('a faded parent fails an expect of 1 that the text\'s own opacity passes', async () => {
    const r = await layer.measure(body, { text: 'Parent', styles: ['opacity'] });
    assert.equal(expectReading(r, { path: 'elements.0.styles.opacity', value: '1' }), r, 'control: its own CSS reads as not faded');
    assert.throws(() => expectReading(r, { path: 'elements.0.drawnOpacity', value: 1 }), (e) => e.code === 'MEASURE_MISMATCH' && e.evidence.actual === 0.5);
    assert.deepEqual([await drawn('Plain'), await drawn('Both')], [1, 0.25]);
  });

  await t.test('filter: opacity() on a parent counts', async () => assert.equal(await drawn('Filter'), 0.4));

  await t.test('the walk goes through the slot an element, or a host\'s own text, is drawn in', async () => {
    assert.deepEqual([await drawn('Slotted'), await drawn('Host text')], [0.4, 0.5]);
    assert.equal((await read({ selector: 'x-shell p:text("Inner")' })).drawnOpacity, 0.8, 'from inside the shadow root to the host');
  });

  await t.test('a parent that a patched parentNode skips still counts', async () => assert.equal(await drawn('Aura'), 0.5));

  await t.test('a parent with no box, or below a modal dialog or a popover, fades nothing', async () => {
    assert.deepEqual([await drawn('No box'), await drawn('Dialog'), await drawn('Popover')], [1, 1, 1]);
  });

  await t.test('a disabled button reads its own fade, and an input with a placeholder reads 1', async () => {
    assert.deepEqual([(await read({ selector: 'button' })).drawnOpacity, (await read({ selector: 'input' })).drawnOpacity], [0.45, 1]);
  });

  await t.test('the iframe\'s fade reaches the text inside it', async () => {
    assert.equal((await read({ frame: 'iframe', selector: 'p' })).drawnOpacity, 0.25);
    assert.equal((await read({ frame: 'iframe', selector: 'i' })).drawnOpacity, 0.22, '0.446 at half is 0.223; rounded to 0.45 first it is 0.23');
  });

  await t.test('a parent still fading in is read once it is done, and one that repeats is read as it is', async () => {
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<div style="animation:in 0.8s linear"><p>Fading in</p></div><div style="animation:pulse 0.4s infinite"><p>Pulse</p></div>');
    });
    const done = await read({ text: 'Fading in' });
    assert.deepEqual([done.drawnOpacity, 'fading' in done], [1, false]);
    const [from, pulse] = [Date.now(), await read({ text: 'Pulse' })];
    assert.ok(pulse.drawnOpacity >= 0.2 && pulse.drawnOpacity <= 0.3 && Date.now() - from < 900, `${pulse.drawnOpacity} after ${Date.now() - from} ms`);
    assert.equal(pulse.fading, true);
  });

  await t.test('a parent that only moves is not waited for', async () => {
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<div id="moves"><p>Moves</p></div>');
      window.move = document.getElementById('moves').animate([{ transform: 'translateX(9px)' }, { transform: 'none' }], 900);
    });
    const r = await read({ selector: '#moves p' });
    assert.deepEqual([r.drawnOpacity, r.fading, await page.evaluate(() => window.move.playState)], [1, undefined, 'running'], 'the read ended before the move did');
  });

  await t.test('the time a fade has left counts its speed and its direction', async () => {
    // The read itself starts the fade, so it always meets the whole of the time left.
    const play = (text, duration, at, rate) => page.evaluate(([x, d, c, r]) => {
      const box = document.createElement('div');
      box.innerHTML = `<p>${x}</p>`;
      document.body.append(box);
      const a = box.animate([{ opacity: 0.2 }, { opacity: 0.4 }], d);
      a.pause();
      [a.currentTime, a.playbackRate] = [c, r];
      box.getAnimations = () => { if (a.playState === 'paused') a.play(); return [a]; };
    }, [text, duration, at, rate]);
    for (const [text, ...how] of [['Sped up', 6_000, 0, 10], ['Reversed', 60_000, 600, -1]]) { // 0.6 s left each; 6 s and 59 s by the clock of a plain fade
      await play(text, ...how);
      const r = await read({ text });
      assert.deepEqual([r.drawnOpacity, r.fading], [1, undefined], text);
    }
    await play('Long', 60_000, 30_000, -1);
    const from = Date.now();
    assert.equal((await read({ text: 'Long' })).fading, true);
    assert.ok(Date.now() - from < 900, `30 s left is not waited for: ${Date.now() - from} ms`);
  });

  await t.test('an iframe that is itself fading marks what it holds as fading', async () => {
    assert.equal((await read({ frame: 'iframe', selector: 'p' })).fading, undefined, 'control: a still iframe');
    await page.evaluate(() => { document.querySelector('iframe').style.animation = 'pulse 0.4s infinite'; });
    assert.equal((await read({ frame: 'iframe', selector: 'p' })).fading, true);
  });
});

// Synthetic shadow answers parentNode for an Aura component on a record page with a node far above the real parent: here
// .aura elements answer body. The control beside each is the same markup with no patch.
const jump = (page) => page.evaluate(() => {
  for (const n of document.querySelectorAll('.aura')) Object.defineProperty(n, 'parentNode', { get: () => document.body });
});

test('a box that a patched parentNode skips still cuts what it holds, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const half = (name, cls) => `<div id="${name}-box" title="${name} box" style="width:50px;height:20px;overflow:hidden"><button class="${cls}" style="width:100px;height:20px;padding:0;border:0">${name}</button></div>`;
  await page.setContent(`${half('Control', '')}${half('Aura', 'aura')}<button class="aura">Whole</button>`);
  await jump(page);
  const body = page.locator('body');
  for (const [how, read] of [
    ['measure', async (name) => (await layer.measure(body, { name })).elements[0]],
    ['onTop', (name) => layer.onTop(body, { name })],
  ]) await t.test(how, async () => {
    const [control, aura, whole] = [await read('Control'), await read('Aura'), await read('Whole')];
    assert.deepEqual([control.visible, control.clippedBy?.label], [0.5, 'Control box'], 'control: no patch');
    assert.deepEqual([whole.visible, whole.clippedBy], [1, null], 'control: nothing cuts it');
    assert.deepEqual([aura.visible, aura.clippedBy?.label], [0.5, 'Aura box']);
  });
});

test('covered read: text in a collapsed box that a patched parentNode skips is clipped, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  const shut = (id, cls) => `<div id="${id}" style="height:0;overflow:hidden"><p class="${cls}" style="margin:0">${id} words</p></div>`;
  await pg.setContent(`${shut('control', '')}${shut('aura', 'aura')}<div id="open"><p class="aura">Open words</p></div>`);
  await jump(pg);
  const read = async (id) => { const r = await pg.locator(`#${id} p`).evaluate(layer.read, { covered: true }); return [r.drawn, r.checked, r.clipped]; };
  assert.deepEqual(await read('control'), [true, 0, true], 'control: no patch');
  assert.deepEqual(await read('open'), [true, 1, false], 'control: a box that cuts nothing');
  assert.deepEqual(await read('aura'), [true, 0, true]);
});

test('covered read: a blind text is not covered by its own ancestor that a patched parentNode skips, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  const blind = (id, cls, top, over = '') => `<div id="${id}" style="position:absolute;top:${top}px;background:#eee;width:300px;height:40px"><p class="${cls}" style="margin:0;pointer-events:none">${id} words</p>${over}</div>`;
  await pg.setContent(`${blind('control', '', 0)}${blind('aura', 'aura', 50)}${blind('under', 'aura', 100, '<i style="position:absolute;inset:0;background:#fff"></i>')}`);
  await jump(pg);
  const read = async (id) => (await pg.locator(`#${id} p`).evaluate(layer.read, { covered: true })).covered.map((c) => c.top.tag);
  assert.deepEqual(await read('control'), [], 'control: no patch');
  assert.deepEqual(await read('under'), ['i'], 'control: a real overlay still covers it');
  assert.deepEqual(await read('aura'), []);
});

// A host's own text draws in its slot, inside the shadow root: the boxes there cut it and hide it, as they do any text.
test('a component\'s own text is cut and hidden by the boxes around its slot, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  const read = async (inside, textBox) => {
    await pg.setContent('<x-f>Slotted words that run past the box</x-f>');
    await pg.evaluate((html) => { document.querySelector('x-f').attachShadow({ mode: 'open' }).innerHTML = html; }, inside);
    if (textBox) return (await layer.measure(pg.locator('body'), { selector: 'x-f', textBox: true })).elements[0].textLines.map((l) => [l.width, l.clipped]);
    const r = await pg.locator('x-f').evaluate(layer.read, { covered: true, want: /slotted\s+words/i });
    return [r.drawn, r.checked, r.clipped, r.covered.length, r.hidden];
  };
  const box = (style, slot = '') => `<div style="white-space:nowrap;${style}"><slot style="${slot}"></slot></div>`;
  const shown = [true, 1, false, 0, undefined];
  assert.deepEqual(await read(box('')), shown, 'control: a box that cuts nothing');
  assert.deepEqual(await read(box('height:0;overflow:hidden')), [true, 0, true, 0, undefined], 'a closed box');
  assert.deepEqual(await read(box('width:50px;overflow:hidden'), true), [[50, true]], 'a box that cuts the line');
  assert.deepEqual(await read(box('visibility:hidden')), [false, 0, false, 0, true], 'a hidden box');
  assert.deepEqual(await read(box('display:none')), [false, 0, false, 0, true], 'a box that is not drawn');
  assert.deepEqual(await read(box('opacity:0')), [false, 0, false, 0, undefined], 'a transparent box: sf_wait does not read opacity');
  assert.deepEqual(await read(box('visibility:hidden', 'visibility:visible')), shown, 'a slot that shows its text in a hidden box');
  assert.deepEqual(await read(`<p style="margin-top:3000px">Shown</p>${box('visibility:hidden')}`), [true, 0, false, 0, true], 'a hidden box beside another text');
  assert.equal((await pg.locator('x-f').evaluate(layer.read, { covered: true, want: /more/ })).hidden, undefined, 'another text is asked for');
  assert.deepEqual(await read(`<p>Slotted words</p>${box('visibility:hidden')}`), shown, 'a hidden box beside the same text');
  assert.deepEqual(await read('<div style="position:relative"><span><slot></slot></span><input style="position:absolute;inset:0;background:transparent"></div>'), shown, 'a label under its own transparent input');
});

test('the copies of a closed details are read as it is drawn, by its first summary, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  await pg.setContent('<details><summary>One</summary><summary>Two</summary>Three</details>');
  const text = () => pg.locator('details').evaluateAll(require('../src/lwc').whereabouts, true).then(([c]) => c.text);
  assert.equal(await text(), 'One');
  await pg.locator('details').evaluate((e) => { e.open = true; });
  assert.equal(await text(), 'One Two Three', 'control');
});

// The browser hides the text by a slot of its own, which no style of the page shows.
test('the own text of a closed details is hidden, and its summary is not, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  for (const [open, lines] of [['', 1], ['open', 2]]) {
    await pg.setContent(`<details ${open}><summary>More</summary>Secret</details>`);
    const r = await pg.locator('details').evaluate(layer.read, { covered: true, want: /Secret/ });
    assert.deepEqual([r.checked, !!r.hidden], [lines, !open], open);
    assert.equal((await layer.measure(pg.locator('body'), { selector: 'details', textBox: true })).elements[0].textLines.length, lines, open);
  }
});

test('a closed box cuts a text whose own element has no box, whatever its position, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  for (const position of ['static', 'absolute']) {
    await pg.setContent(`<div id="shut" style="height:0;overflow:hidden"><span style="display:contents;position:${position}">Hidden words</span></div>`);
    const r = await pg.locator('#shut').evaluate(layer.read, { covered: true });
    assert.deepEqual([r.drawn, r.checked, r.clipped], [true, 0, true], position);
  }
});

// A link removed from the page is its own root, and an <a> has a host of its own: its URL's, a string and not a node.
test('covered read of a removed link says detached, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  await pg.setContent('<a href="https://example.com/x">Link</a>');
  const link = await pg.locator('a').elementHandle();
  assert.equal((await link.evaluate(layer.read, { covered: true })).detached, undefined, 'control: still on the page');
  await link.evaluate((a) => a.remove());
  assert.equal((await link.evaluate(layer.read, { covered: true })).detached, true);
});

// An element whose read finds a fade, started by that read, and whose node goes on the fade's first frame: always inside
// the wait, however slow the machine.
test('layer measure of an element that goes mid-read, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const body = page.locator('body');
  const rows = '<div><p>First</p></div><div class="goes"><p>Row</p></div><div style="opacity:0.5"><p>Last</p></div>';
  // goes: a selector in the page, or with inside in its iframe; with replace a new row takes its place.
  // drops: the row that goes instead, while goes is read.
  const open = async ({ goes = '.goes', inside = false, replace = false, drops = goes } = {}) => {
    await page.setContent(inside ? `<iframe srcdoc='${rows}'></iframe>` : rows);
    await (inside ? page.frameLocator('iframe') : page).getByText('Row').waitFor();
    await page.evaluate(([sel, frame, again, other]) => {
      const n = (frame && sel !== 'iframe' ? document.querySelector('iframe').contentDocument : document).querySelector(sel);
      const leaves = n.ownerDocument.querySelector(other);
      n.getAnimations = () => {
        const fade = n.animate([{ opacity: 0 }, { opacity: 1 }], 900);
        fade.ready.then(() => (again ? leaves.replaceWith(leaves.cloneNode(true)) : leaves.remove()));
        return [fade];
      };
    }, [goes, inside, replace, drops]);
  };
  const gone = (e) => e.code === 'NOT_FOUND' && e.evidence.detached === true && /: the element left the page while it was read: measure again$/.test(e.message);

  for (const [name, scope, aim, how] of [['a text', body, { text: 'Row' }], ['no aim', page.locator('.goes p'), {}],
    ['a text inside an iframe', body, { frame: 'iframe', text: 'Row' }, { inside: true }], ['an iframe that goes itself', body, { frame: 'iframe', text: 'Row' }, { inside: true, goes: 'iframe' }]]) {
    await t.test(`${name}: NOT_FOUND that says to measure again, not a reading of 0`, async () => {
      await open({ ...how, replace: true });
      await assert.rejects(layer.measure(scope, { timeout: 2_000, ...aim }), gone);
    });
  }

  for (const [name, how] of [['removed', {}], ['replaced', { replace: true }], ['removed inside an iframe', { inside: true }], ['removed while the one before it is read', { drops: 'div:last-child' }]]) {
    await t.test(`a sweep with a match ${name} is that NOT_FOUND, which no expect turns into a check`, async () => {
      await open(how);
      const args = { selector: 'p', ...(how.inside && { frame: 'iframe' }) };
      const e = await layer.measure(body, args).then((r) => assert.fail(JSON.stringify(r)), (err) => err);
      assert.ok(gone(e), e.message);
      assert.equal(map('sf_measure', { ...args, expect: { path: 'rendered', value: 0 } }, undefined, e), null);
    });
  }

  await t.test('a sweep lets go of every node it held, when it throws too', async () => {
    let held;
    const spied = { locator: (selector) => {
      const all = page.locator(selector);
      const own = all.elementHandles;
      all.elementHandles = async () => { held = await own.call(all); return held; };
      return all;
    } };
    await open();
    await assert.rejects(layer.measure(spied, { selector: 'p' }), gone);
    assert.equal(held.length, 3);
    assert.equal(await page.evaluate(() => 1), 1); // control: the page is open, so closed below is the handle
    for (const h of held) await assert.rejects(h.evaluate(() => 1), /has been closed/);
  });

  await t.test('a frame that navigates away mid-read is not a gone element', async () => {
    await open({ inside: true });
    await page.evaluate(() => {
      const f = document.querySelector('iframe');
      const n = f.contentDocument.querySelector('.goes');
      const a = n.animate([{ opacity: 0 }, { opacity: 1 }], 900);
      n.getAnimations = () => { a.currentTime = 0; f.srcdoc = 'Next'; return [a]; };
    });
    await assert.rejects(layer.measure(body, { frame: 'iframe', text: 'Row', timeout: 2_000 }), (e) => e.code === undefined && /Execution context was destroyed.*navigation/.test(e.message));
  });
});

// frame on a local page: an iframe 50 px in with a 2 px border, holding a 100 px box and a button; the control is
// the same selector without frame, which cannot see inside.
test('layer measure frame, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const doc = "<body style='margin:8px'><div class='box' style='width:100px;height:20px;font:14px Arial'>Inside words</div><button>Inside</button></body>";
  await page.setContent(`<iframe class="old" style="display:none" srcdoc="${doc}"></iframe>
    <iframe title="Narrow" style="border:0;width:60px;height:40px" srcdoc="<body style='margin:0'><div class='wide' style='width:300px;font:14px Arial;white-space:nowrap'>Customer number field</div></body>"></iframe>
    <div style="margin:50px"><iframe title="Legacy page" style="border:2px solid;padding:5px;width:400px;height:200px" srcdoc="${doc}"></iframe></div>
    <div style="height:2000px"></div><iframe title="Below" style="border:0;width:400px;height:100px" srcdoc="${doc}"></iframe>
    <div style="transform:scale(0.5);transform-origin:0 0"><iframe title="Scaled" style="border:4px solid;padding:6px;width:400px;height:100px" srcdoc="${doc}"></iframe></div>
    <iframe title="Above" style="position:absolute;top:-60px;left:0;border:0;width:400px;height:200px"
      srcdoc="<body style='margin:0'><div style='height:50px;overflow:hidden'><div class='box' style='height:100px'>cut</div></div></body>"></iframe>`);
  const body = page.locator('body');
  const frameAt = await page.locator('iframe[title="Legacy page"]').boundingBox();
  await page.frameLocator('iframe[title="Legacy page"]').locator('.box').waitFor();

  await t.test('a selector inside the frame is measured in page px, which plain selectors cannot reach', async () => {
    assert.equal((await layer.measure(body, { selector: '.box', timeout: 200 })).count, 0);
    const r = await layer.measure(body, { frame: 'iframe[title="Legacy page"]', selector: '.box', textBox: true });
    const box = r.elements[0];
    assert.deepEqual([r.count, box.rect.x, box.rect.y, box.rect.width], [1, frameAt.x + 2 + 5 + 8, frameAt.y + 2 + 5 + 8, 100]);
    assert.equal(box.textLines[0].x, box.rect.x, 'textLines shift with the rect');
    assert.deepEqual(r.frame, { selector: 'iframe[title="Legacy page"]', x: frameAt.x + 7, y: frameAt.y + 7 });
    assert.equal(box.visible, 1);
  });

  await t.test('a named aim works inside the frame, and a missing frame is NOT_FOUND', async () => {
    const r = await layer.measure(body, { frame: 'iframe[title="Legacy page"]', name: 'Inside' });
    assert.equal(r.elements[0].tag, 'button');
    await assert.rejects(layer.measure(body, { frame: 'iframe.none', name: 'Inside', timeout: 200 }), { code: 'NOT_FOUND' });
  });

  // The hidden iframe comes first in the DOM, as an old tab's Visualforce page would.
  await t.test('only visible iframes count, and two visible are AMBIGUOUS', async () => {
    await assert.rejects(layer.measure(body, { frame: 'iframe', selector: '.box', timeout: 200 }), (e) => e.code === 'AMBIGUOUS' && e.evidence.matches.some((m) => m.title === 'Below'));
    // The scoped tools (sf_click, sf_fill... with frame) find their iframe the same way, matches included.
    await assert.rejects(layer.oneFrame(body, 'iframe', 200), (e) => e.code === 'AMBIGUOUS' && e.evidence.matches.some((m) => m.title === 'Below'));
    const only = await layer.measure(body, { frame: 'iframe.old, iframe[title="Legacy page"]', selector: '.box' });
    assert.ok(only.elements[0].rect.width === 100 && only.inView === 1, JSON.stringify(only));
  });

  // The frame shows page y -60..-10 (off-screen); the page shows frame y 60..200, where the box is already cut away.
  await t.test('what shows inside the frame and what the page shows of the frame must overlap', async () => {
    const r = await layer.measure(body, { frame: 'iframe[title="Above"]', selector: '.box' });
    assert.deepEqual([r.elements[0].visible, r.inView, r.elements[0].shown], [0, 0, undefined], JSON.stringify(r.elements[0]));
  });

  await t.test('an iframe that slides as it fades in is placed where it ends', async () => {
    const f = page.locator('iframe[title="Legacy page"]');
    await f.evaluate((el) => {
      const fade = el.animate([{ opacity: 0, transform: 'translateX(90px)' }, { opacity: 1, transform: 'none' }], 600);
      fade.pause(); // at its first frame until the read finds it, so nothing before the wait sees the end
      el.getAnimations = () => { if (fade.playState === 'paused') fade.play(); return [fade]; };
    });
    const r = await layer.measure(body, { frame: 'iframe[title="Legacy page"]', selector: '.box' });
    assert.deepEqual([r.frame.x, r.elements[0].rect.x, r.elements[0].visible], [frameAt.x + 7, frameAt.x + 15, 1]);
  });

  // The frame's own viewport does not cut the text (its div is 300 px wide); the iframe's 60 px box must.
  await t.test('text past the iframe edge is cut to it and marked clipped', async () => {
    const r = await layer.measure(body, { frame: 'iframe[title="Narrow"]', selector: '.wide', textBox: true });
    const at = await page.locator('iframe[title="Narrow"]').boundingBox();
    const line = r.elements[0].textLines[0];
    assert.deepEqual([line.right, line.clipped], [at.x + 60, true], JSON.stringify(line));
    const legacy = await layer.measure(body, { frame: 'iframe[title="Legacy page"]', selector: '.box', textBox: true });
    assert.equal(legacy.elements[0].textLines[0].clipped, undefined, 'a line inside the iframe is not marked');
  });

  await t.test('an iframe below the fold shows nothing on screen, and a scaled iframe scales its rects', async () => {
    const below = await layer.measure(body, { frame: 'iframe[title="Below"]', selector: '.box' });
    assert.deepEqual([below.elements[0].visible, below.inView, below.elements[0].clippedBy.tag], [0, 0, 'iframe']);
    const scaled = await layer.measure(body, { frame: 'iframe[title="Scaled"]', selector: '.box' });
    const at = await page.locator('iframe[title="Scaled"]').boundingBox();
    assert.deepEqual([scaled.elements[0].rect.width, scaled.elements[0].rect.x, scaled.frame.scale], [50, at.x + (4 + 6 + 8) / 2, 0.5]);
  });
});

// The fixture's Visualforce tab: Lightning shows the page in a cross-origin iframe. The control for each number is
// Playwright's own box for the same element, which it maps from the frame to the page itself.
test('layer measure frame on a Visualforce tab', { skip, timeout: 300_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const { nav } = require('..');
  const { main } = await nav.openTab(s, 'SfUi_Vf');
  const frame = 'iframe[name^="vfFrameId"]';
  const box = s.page.frameLocator(frame).locator('.box');
  await box.waitFor({ timeout: 30_000 });

  await t.test('a selector inside the Visualforce page is measured in page px', async () => {
    assert.equal((await layer.measure(main, { selector: '.box', timeout: 500 })).count, 0, 'plain selectors stop at the iframe');
    const r = await layer.measure(main, { frame, selector: '.box', textBox: true });
    const want = await box.boundingBox();
    const got = r.elements[0];
    assert.ok(['x', 'y', 'width', 'height'].every((k) => Math.abs(got.rect[k] - want[k]) < 0.6), JSON.stringify([got.rect, want]));
    assert.deepEqual([got.visible, r.inView, got.textLines.length], [1, 1, 1]);
  });

  await t.test('a button in the page is aimed by name', async () => {
    const r = await layer.measure(main, { frame, name: 'VF button' });
    assert.equal(r.elements[0].tag, 'button');
  });

  await t.test('a tab that does not exist is TAB_UNAVAILABLE', async () => {
    await assert.rejects(nav.openTab(s, 'No_Such_Tab', { timeout: 30_000 }), { code: 'TAB_UNAVAILABLE' });
  });
});

// No org: an overlay inside the target. The first two are the falsifiers; the controls hold with or without the predicate.
test('onTop sees an overlay that is a descendant of the target, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const sr = 'position:absolute;margin:-1px;border:0;padding:0;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap';
  await page.setContent(`
    <p style="position:relative;width:300px">Size chosen: Large<span style="position:absolute;inset:0;background:#fff"></span></p>
    <div role="region" aria-label="Spinner card" style="position:relative;width:300px;height:60px"><p>Content under spinner</p>
      <div style="position:absolute;inset:0;background:rgba(255,255,255,0.75)"><div role="status"><span style="${sr}">Loading</span></div></div></div>
    <div style="position:relative;width:300px;height:60px"><p>Under a sibling</p><div style="position:absolute;inset:0;background:rgba(255,255,255,0.75)">Saving</div></div>
    <p style="width:300px"><span>Nested text here</span></p>
    <button style="width:160px;height:40px"><svg width="20" height="20"><rect width="20" height="20"/></svg>Save</button>
    <p style="width:300px">Shipped <svg width="40" height="20" style="vertical-align:middle"><rect width="40" height="20"/></svg></p>`);
  const top = async (opts) => (await layer.onTop(page.locator('body'), opts)).onTop;
  assert.equal(await top({ text: 'Size chosen: Large' }), false, 'T1 overlay: an empty white span over the text');
  assert.equal(await top({ role: 'region', name: 'Spinner card' }), false, 'a spinner container inside the card it covers');
  assert.equal(await top({ text: 'Under a sibling' }), false, 'an overlay beside the target covers it: the walk up, not the predicate');
  assert.equal(await top({ text: 'Nested text here' }), true, 'control: text in a child span');
  assert.equal(await top({ name: 'Save' }), true, 'control: a button with an icon child');
  assert.equal(await top({ text: 'Shipped' }), true, 'control: <p>Shipped <svg/></p>');
});

// No org: one control per occluder condition, each a child that covers its button; each goes red with its condition gone.
test('onTop counts a covering child as the target unless all three occluder conditions hold, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const btn = 'position:relative;width:160px;height:40px;padding:0';
  await page.setContent(`
    <button style="${btn}" aria-label="Static"><span style="display:block;width:100%;height:100%;background:#0176d3"></span></button>
    <button style="${btn}" aria-label="Clear"><span style="position:absolute;inset:0"></span></button>
    <button style="${btn}" aria-label="Badge"><span style="position:absolute;inset:0;background:#c23934;color:#fff">3</span></button>
    <button style="position:absolute;top:300px;width:160px;height:40px;background:#fff" aria-label="Close"><svg width="8" height="8"></svg></button>
    <button style="${btn};top:360px" aria-label="Upload"><span style="position:absolute;inset:0;background:#fff;opacity:0"></span></button>
    <button style="${btn}" aria-label="Faded"><span style="opacity:0"><span style="position:absolute;inset:0;background:#fff"></span></span></button>
    <button style="${btn}" aria-label="None"><span style="position:absolute;inset:0;background:oklch(0.5 0.1 200 / none)"></span></button>
    <button style="${btn}" aria-label="Hook"><span style="position:absolute;inset:0;background:oklch(0.5 0.1 200 / 0)"></span></button>
    <p style="position:relative;width:300px">Hook overlay<span style="position:absolute;inset:0;background:oklch(1 0 0 / 0.75)"></span></p>`);
  const top = async (name) => (await layer.onTop(page.locator('body'), { name })).onTop;
  assert.equal(await top('Static'), true, 'control: a painted icon container that is not absolute (SLDS utility icon)');
  assert.equal(await top('Clear'), true, 'control: an absolute hit area that paints nothing');
  assert.equal(await top('Badge'), true, 'control: an absolute painted badge with its own text');
  assert.equal(await top('Close'), true, 'control: a target that is itself absolute, white and textless');
  assert.equal(await top('Upload'), true, 'control: an absolute white child at opacity 0 (a styled file input)');
  assert.equal(await top('Faded'), true, 'control: a white child of a wrapper at opacity 0 (a faded-out backdrop)');
  assert.equal(await top('None'), true, 'control: an absolute child whose oklch alpha is none');
  assert.equal(await top('Hook'), true, 'control: an absolute child whose oklch background has alpha 0');
  assert.equal((await layer.onTop(page.locator('body'), { text: 'Hook overlay' })).onTop, false, 'an oklch overlay with alpha 0.75 covers');
});

// No org: the hit is a plain child of an overlay that wraps it; the overlay is the cover, found on the walk up.
test('onTop weighs the ancestors between the hit and the target, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const btn = 'position:relative;width:160px;height:40px;padding:0';
  await page.setContent(`
    <button style="${btn}" aria-label="Wrapped"><span style="position:absolute;inset:0;background:#fff"><i style="display:block;height:100%"></i></span></button>
    <button style="${btn}" aria-label="Labelled"><span style="position:absolute;inset:0;background:#fff"><i style="display:block;height:100%">Go</i></span></button>`);
  const top = async (name) => (await layer.onTop(page.locator('body'), { name })).onTop;
  assert.equal(await top('Wrapped'), false, 'an empty child inside a white overlay');
  assert.equal(await top('Labelled'), true, 'control: text inside the wrapper makes it a styled control, not an overlay');
});

// No org: a script reacts to the scroll the read makes (here it drops a banner); the read waits one frame to see it.
test('covered read with scroll waits one frame for scroll scripts, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  await pg.setContent(`<main style="height:3000px"><p style="position:absolute;top:2000px;margin:0">Docked</p></main><div id="bar" style="position:fixed;inset:0;background:#fff"></div>
    <script>addEventListener('scroll', () => { document.getElementById('bar').style.display = 'none'; });</script>`);
  const r = await pg.locator('p').evaluate(layer.read, { covered: true, scroll: true });
  assert.deepEqual([r.covered.length, r.checked], [0, 1], JSON.stringify(r));
});

// No org: scrolling clears a fixed bar, not a cover that scrolls with the text, so only the first moves the page.
test('covered read with scroll moves the page only for a fixed or sticky cover, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  const read = async (cover) => {
    await pg.setContent(`<main style="height:3000px;position:relative"><p style="position:absolute;top:600px;margin:0">Words</p>${cover}</main>`);
    await pg.evaluate(() => { window.looked = 0; const o = Element.prototype.scrollIntoView; Element.prototype.scrollIntoView = function (...a) { window.looked++; return o.apply(this, a); }; });
    const r = await pg.locator('p').evaluate(layer.read, { covered: true, scroll: true });
    return [r.covered.length, await pg.evaluate(() => window.looked > 0), 'pinned' in r];
  };
  assert.deepEqual(await read('<div style="position:absolute;left:0;top:560px;width:300px;height:100px;background:#fff"></div>'), [1, false, false], 'absolute cover: the page stays');
  assert.deepEqual(await read('<div style="position:fixed;left:0;top:560px;width:300px;height:100px;background:#fff"></div>'), [0, true, false], 'fixed cover: the page moves and clears it');
});

// No org: the read scrolls to look and puts every scroll position back, so sf_wait stays read-only.
test('covered read with scroll restores the scroll of the window and of an inner box, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  await pg.setContent(`<div id="box" style="height:200px;overflow:auto"><div style="height:1500px"></div><p>Deep words</p></div><div style="height:3000px"></div>`);
  const r = await pg.locator('p').evaluate(layer.read, { covered: true, scroll: true });
  assert.deepEqual([r.covered.length, r.checked], [0, 1], 'the text was scrolled to and read');
  assert.deepEqual(await pg.evaluate(() => [scrollY, document.getElementById('box').scrollTop]), [0, 0]);
});

// No org: a pointer-events none label under a fixed panel whose hit is the panel's static, text-bearing child is covered by the panel.
test('a blind label under a fixed panel is covered through the hit\'s ancestors, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  await pg.setContent(`<p style="position:absolute;left:10px;top:10px;margin:0;pointer-events:none">Hint</p>
    <div style="position:fixed;left:0;top:0;width:300px;height:300px;background:#fff"><p style="margin:0;height:300px">Modal body</p></div>`);
  assert.deepEqual((await pg.locator('p').first().evaluate(layer.read, { covered: true })).covered.map((c) => c.text), ['Hint']);
  await pg.setContent(`<div style="position:relative;width:200px"><input style="width:200px"><label style="position:absolute;left:4px;top:4px;pointer-events:none">Hint</label></div>`);
  assert.deepEqual((await pg.locator('label').evaluate(layer.read, { covered: true })).covered, [], 'control: the input a label floats over is not a cover');
});

// No org: a blind label z-indexed over a map wrapper is not covered by it; the same wrapper z-indexed over the label is.
test('a blind label above a textless absolute wrapper is not covered by it, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  const html = (z) => `<div style="position:absolute;left:0;top:0;width:300px;height:300px;background:#ccc;z-index:${z}"><canvas width="300" height="300"></canvas></div>
    <p style="position:absolute;z-index:5;left:10px;top:10px;margin:0;pointer-events:none">Pin</p>`;
  await pg.setContent(html(1));
  assert.deepEqual((await pg.locator('p').evaluate(layer.read, { covered: true })).covered, [], 'the wrapper paints under the label');
  await pg.setContent(html(9));
  assert.deepEqual((await pg.locator('p').evaluate(layer.read, { covered: true })).covered.map((c) => c.text), ['Pin'], 'control: the wrapper paints over the label');
});

// No org: the stacking level of a branch is that of its outermost stacking-context node, not of the node at the fork.
test('a blind label is covered by a z-indexed fixed section inside a static portal, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  const cover = 'left:0;top:0;width:300px;height:300px;background:#fff';
  await pg.setContent(`<div id="app" style="position:relative"><p style="margin:0;pointer-events:none">Hint</p></div>
    <div id="portal"><section style="position:fixed;z-index:9000;${cover}"></section></div>`);
  assert.deepEqual((await pg.locator('p').evaluate(layer.read, { covered: true })).covered.map((c) => c.text), ['Hint'], 'a fixed z-index 9000 section in a static portal paints over the label');
});

test('a blind label with a z-index inside a static wrapper paints over an auto overlay, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  const cover = 'left:0;top:0;width:300px;height:300px;background:#fff';
  await pg.setContent(`<div><p style="position:absolute;z-index:5;left:10px;top:10px;margin:0;pointer-events:none">Pin</p></div>
    <div style="position:absolute;${cover}"></div>`);
  assert.deepEqual((await pg.locator('p').evaluate(layer.read, { covered: true })).covered, [], 'a z-index 5 label in a static wrapper paints over a z-index auto overlay');
});

// No org: the styled-control exemption counts text that draws; text in a shadow root counts, hidden text does not.
test('onTop tells an overlay from a styled control by the text it draws, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const btn = 'position:relative;width:160px;height:40px;padding:0';
  await page.setContent(`
    <button style="${btn}" aria-label="Shadowed"><x-lbl style="position:absolute;inset:0;background:#fff;display:block"></x-lbl></button>
    <button style="${btn}" aria-label="Hidden"><span style="position:absolute;inset:0;background:#fff"><i style="display:block;height:100%"></i><b style="display:none">sr only</b></span></button>`);
  await page.evaluate(() => { document.querySelector('x-lbl').attachShadow({ mode: 'open' }).innerHTML = '<i style="display:block;height:100%">Go</i>'; });
  const top = async (name) => (await layer.onTop(page.locator('body'), { name })).onTop;
  assert.equal(await top('Shadowed'), true, 'text in a shadow root is drawn text: a styled control');
  assert.equal(await top('Hidden'), false, 'text that does not draw does not make an overlay a control');
});

// No org: the text sits in a scrolling panel under a header that is not in the panel; scrolling the panel clears it.
test('covered read with scroll clears a cover that sits outside the text\'s scroller, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  const html = (header) => `<div style="position:relative;width:300px"><div style="${header};left:0;top:0;width:300px;height:40px;background:#fff"></div>
    <div id="panel" style="height:200px;overflow:auto"><div style="height:300px"></div><p style="margin:0">Panel words</p><div style="height:500px"></div></div></div>`;
  const read = async (header) => {
    await pg.setContent(html(header));
    await pg.evaluate(() => { document.getElementById('panel').scrollTop = 270; }); // the text now sits at 30 px, under the header
    const r = await pg.locator('p').evaluate(layer.read, { covered: true, scroll: true });
    return [r.covered.length, await pg.evaluate(() => document.getElementById('panel').scrollTop)];
  };
  assert.deepEqual(await read('position:absolute'), [0, 270], 'the header outside the panel is cleared by centring, and the scroll put back');
  await pg.setContent('<div id="panel" style="height:200px;overflow:auto;position:relative"><div style="height:300px"></div><p style="margin:0">Panel words</p><div style="position:absolute;left:0;top:300px;width:300px;height:30px;background:#fff"></div><div style="height:500px"></div></div>');
  assert.equal((await pg.locator('p').evaluate(layer.read, { covered: true, scroll: true })).covered.length, 1, 'control: a cover inside the panel scrolls with the text, so it still covers');
});

// No org: overflow hidden is not a box a user scrolls, so a cover outside it is not cleared by scrolling it by script.
test('covered read with scroll does not scroll an overflow-hidden box to clear a cover, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  const html = (overflow) => `<div style="position:relative;width:300px"><div style="position:absolute;left:0;top:0;width:300px;height:40px;background:#fff"></div>
    <div id="panel" style="height:200px;overflow:${overflow}"><div style="height:300px"></div><p style="margin:0">Panel words</p><div style="height:500px"></div></div></div>`;
  const read = async (overflow) => {
    await pg.setContent(html(overflow));
    await pg.evaluate(() => { document.getElementById('panel').scrollTop = 270; });
    return (await pg.locator('p').evaluate(layer.read, { covered: true, scroll: true })).covered.length;
  };
  assert.equal(await read('hidden'), 1, 'the header still covers the text a user cannot scroll out from under it');
  assert.equal(await read('auto'), 0, 'control: an auto panel is scrolled and clears it');
});

// The read scrolls the stage and puts it back before it looks; a smooth stage must be back at that look, not on its way.
test('covered read with scroll does not see an off-stage slide of a smooth carousel, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  const read = async (style, slide) => {
    await pg.setContent(`<div id="stage" style="width:300px;overflow:hidden;white-space:nowrap;${style}"><p style="display:inline-block;width:300px;margin:0">One</p><p style="display:inline-block;width:300px;margin:0">Two</p></div>`);
    const r = await pg.locator('p').nth(slide).evaluate(layer.read, { covered: true, scroll: true });
    return [r.checked, r.clipped];
  };
  assert.deepEqual(await read('', 1), [0, true], 'control: a stage that jumps');
  assert.deepEqual(await read('scroll-behavior:smooth', 0), [1, false], 'control: the slide on the stage');
  assert.deepEqual(await read('scroll-behavior:smooth', 1), [0, true]);
});

// No org: one copy of the text is on screen under an absolute overlay, another is below the fold; scrolling reads the other.
test('covered read with scroll still looks at text that is only off-screen, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  const html = (cover) => `<div style="height:300px"></div><div id="t"><p style="position:relative;margin:0">One${cover}</p><p style="margin:500px 0 0">Two</p></div><div style="height:2000px"></div>`;
  await pg.setContent(html('<i style="position:absolute;inset:0;background:#fff"></i>'));
  const r = await pg.locator('#t').evaluate(layer.read, { covered: true, scroll: true });
  assert.deepEqual([r.covered.map((c) => c.text), r.checked], [['One'], 2], 'the copy below the fold is read, shown, and One stays covered');
  assert.equal(await pg.evaluate(() => scrollY), 0);
  await pg.setContent(html('<i style="position:absolute;inset:0"></i>'));
  assert.equal((await pg.locator('#t').evaluate(layer.read, { covered: true, scroll: true })).covered.length, 0, 'control: no overlay');
});

// No org: the text is off-screen inside an iframe that is itself below the fold; the read scrolls both and puts both back.
test('covered read with scroll restores the parent document when el is in an iframe, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  await pg.setContent(`<div style="height:1500px"></div><iframe style="width:300px;height:200px;border:0" srcdoc="<body style=margin:0><div style=height:1000px></div><p>Frame words</p>"></iframe><div style="height:2000px"></div>`);
  const p = pg.frameLocator('iframe').locator('p');
  await p.waitFor();
  const r = await p.evaluate(layer.read, { covered: true, scroll: true });
  assert.deepEqual([r.covered.length, r.checked], [0, 1], 'the text was scrolled to and read');
  assert.deepEqual(await pg.evaluate(() => [scrollY, document.querySelector('iframe').contentWindow.scrollY]), [0, 0]);
});

// No org: the second pass throws (here the scroll breaks a Range); the read rejects at once and the page is put back.
test('covered read with scroll rejects when its second pass throws, and restores the scroll, no org', { timeout: 20_000 }, async (t) => {
  const pg = await localPage(t);
  await pg.setContent(`<main style="height:3000px"><p style="position:absolute;top:2000px;margin:0">Deep</p></main>
    <script>addEventListener('scroll', () => { Range.prototype.getClientRects = () => { throw new Error('boom'); }; });</script>`);
  const t0 = Date.now();
  await assert.rejects(pg.locator('p').evaluate(layer.read, { covered: true, scroll: true }, { timeout: 5_000 }), /boom/);
  assert.ok(Date.now() - t0 < 2_000, `rejected after ${Date.now() - t0} ms`);
  assert.equal(await pg.evaluate(() => scrollY), 0);
});

// No org: two reads in flight at once (the first lost its race in Node) must not leave the page at the first one's scroll.
test('two covered reads with scroll at once leave the scroll where it was, no org', { timeout: 30_000 }, async (t) => {
  const pg = await localPage(t);
  await pg.setContent('<main style="height:4000px"><p id="a" style="position:absolute;top:1500px;margin:0">One</p><p id="b" style="position:absolute;top:2500px;margin:0">Two</p></main>');
  const both = await Promise.all(['#a', '#b'].map((id) => pg.locator(id).evaluate(layer.read, { covered: true, scroll: true })));
  assert.deepEqual(both.map((r) => [r.covered.length, r.checked]), [[0, 1], [0, 1]], 'each was scrolled to and read');
  assert.equal(await pg.evaluate(() => scrollY), 0);
});

// No org: a previous read that never settles holds the next one for its time budget, not for ever.
test('a covered read waits for a stalled earlier read only for its own budget, no org', { timeout: 20_000 }, async (t) => {
  const pg = await localPage(t);
  await pg.setContent('<p>Words</p>');
  await pg.evaluate(() => { window.sfCoverRead = new Promise(() => {}); });
  const t0 = Date.now();
  const stuck = new Promise((ok) => { setTimeout(ok, 3_000, null).unref(); });
  const r = await Promise.race([pg.locator('p').evaluate(layer.read, { covered: true, budget: 300 }), stuck]);
  assert.ok(r, 'the read came back');
  assert.deepEqual([r.covered.length, r.checked], [0, 1], 'the read ran');
  assert.ok(Date.now() - t0 < 3_000, `took ${Date.now() - t0} ms`);
});

// No org: the call waitFor makes, evaluate timeout and all, against a stalled earlier read still gets its answer.
test('waitFor reads a text past a stalled earlier read within the time it was given, no org', { timeout: 20_000 }, async (t) => {
  const pg = await localPage(t);
  await pg.setContent('<main><p>Words</p></main>');
  await pg.evaluate(() => { window.sfCoverRead = new Promise(() => {}); });
  const r = await act.waitFor(pg.locator('body'), { text: 'Words', timeout: 800 });
  assert.equal(r.coverUnchecked, undefined, 'the read ran inside the time the call was given');
});

// No org: a read whose budget expired before the earlier one settled looks only; the earlier one may be mid-scroll.
test('a covered read that outwaited its budget does not scroll, no org', { timeout: 20_000 }, async (t) => {
  const pg = await localPage(t);
  await pg.setContent('<main style="height:4000px"><p style="position:absolute;top:2000px;margin:0">Deep</p></main>');
  await pg.evaluate(() => { Element.prototype.scrollIntoView = function spy() { window.scrolled = true; }; });
  await pg.locator('p').evaluate(layer.read, { covered: true, scroll: true });
  assert.equal(await pg.evaluate(() => window.scrolled), true, 'control: with no earlier read it scrolls');
  await pg.evaluate(() => { window.scrolled = false; window.sfCoverRead = new Promise(() => {}); });
  await pg.locator('p').evaluate(layer.read, { covered: true, scroll: true, budget: 200 });
  assert.equal(await pg.evaluate(() => window.scrolled), false, 'it read without scrolling');
});

// No org: a button below the fold is scrolled to before the hit test, so onTop does not follow the viewport's height;
// visible and box are read as the user sees the page before it, and the page is put back after.
test('onTop scrolls to an element past the viewport edge before it reads, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<div style="height:3000px">tall</div><button>Low</button>');
  const r = await layer.onTop(page.locator('body'), { name: 'Low' });
  assert.equal(r.onTop, true, JSON.stringify(r.points));
  assert.ok(r.scrolled.y > 1000, JSON.stringify(r.scrolled));
  assert.deepEqual([r.visible, r.box.y > 2000], [0, true], 'visible and box are the unscrolled page\'s');
  assert.equal(await page.evaluate(() => scrollY), 0, 'the page is put back');
  await page.setContent('<html style="scroll-behavior:smooth"><body><div style="height:3000px">tall</div><button>Low</button></body></html>');
  const smooth = await layer.onTop(page.locator('body'), { name: 'Low' });
  assert.deepEqual([smooth.onTop, smooth.scrolled.y > 1000], [true, true], `smooth scrolling: ${JSON.stringify(smooth)}`);
  assert.equal(await page.evaluate(() => scrollY), 0, 'smooth scrolling: the page is put back');
  await page.setContent('<button>High</button>');
  assert.equal((await layer.onTop(page.locator('body'), { name: 'High' })).scrolled, undefined, 'control: one in view is not scrolled');
});

// Each button sits far down its own box, or to its side, so centring it scrolls that box. Late's box overflows only once
// the scroll has laid its section out.
test('onTop puts back a scrolled box that parentNode does not climb through, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const box = (inner) => `<div class="box" style="height:300px;overflow:auto"><div style="height:1000px"></div>${inner}<div style="height:1000px"></div></div>`;
  await page.setContent(`${box('<button>Control</button>')}${box('<button class="aura">Aura</button>')}<x-tab><button>Slotted</button></x-tab>${box('<x-in></x-in>')}<div style="height:2000px"></div>
    <div class="box" style="height:300px;overflow:auto"><section style="content-visibility:auto"><div style="height:1000px"></div><button>Late</button><div style="height:1000px"></div></section></div>
    <div class="box" style="width:300px;overflow:auto"><div style="width:3000px"><button style="margin-left:1500px">Sideways</button></div></div><div style="height:2000px"></div>`);
  await page.evaluate((html) => { document.querySelector('x-tab').attachShadow({ mode: 'open' }).innerHTML = html; document.querySelector('x-in').attachShadow({ mode: 'open' }).innerHTML = '<button>Shadowed</button>'; }, box('<slot></slot>'));
  await jump(page);
  const boxes = page.locator('.box');
  for (const name of ['Control', 'Aura', 'Slotted', 'Shadowed', 'Late', 'Sideways']) await t.test(name, async () => {
    await boxes.evaluateAll((all) => all.forEach((b) => { b.scrollTop = 5; b.scrollLeft = 5; }));
    const at = () => boxes.evaluateAll((all) => all.map((b) => [b.scrollLeft, b.scrollTop]));
    const before = await at();
    const r = await layer.onTop(page.locator('body'), { name });
    assert.deepEqual([r.onTop, r.scrolled.y > 500], [true, true], 'control: it was scrolled to and read');
    assert.deepEqual(await at(), before);
  });
});

// A script can scroll an overflow:hidden stage and a user cannot, so its off-stage slide is not on top. The stage sits
// below the fold, so the target is scrolled to first.
test('onTop does not count a button on a hidden carousel slide as on top, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const read = async (overflow, name) => {
    await page.setContent(`<div style="height:2000px"></div><div id="stage" style="width:300px;overflow:${overflow}"><div style="display:flex">
      ${['One', 'Two', 'Three'].map((n) => `<div style="flex:0 0 300px"><button>${n}</button></div>`).join('')}</div></div><div style="height:2000px"></div>`);
    const r = await layer.onTop(page.locator('body'), { name });
    return [r.onTop, r.scrolled.y > 500, await page.evaluate(() => [scrollY, document.getElementById('stage').scrollLeft])];
  };
  assert.deepEqual(await read('hidden', 'One'), [true, true, [0, 0]], 'control: the slide on the stage');
  assert.deepEqual(await read('auto', 'Two'), [true, true, [0, 0]], 'control: a stage the user can scroll');
  assert.deepEqual(await read('hidden', 'Two'), [false, true, [0, 0]]);
});

// What a user can scroll is decided for each axis: overflow-x: hidden alone computes overflow-y to auto.
test('onTop puts back only the axis a user cannot scroll, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const read = async (style, inner) => {
    await page.setContent(`<div style="height:2000px"></div><div style="width:300px;${style}">${inner}</div><div style="height:2000px"></div>`);
    return (await layer.onTop(page.locator('body'), { name: 'Go' })).onTop;
  };
  const right = '<div style="width:900px;height:40px"><button style="margin-left:600px">Go</button></div>';
  const down = '<div style="height:900px"><button style="margin-top:600px">Go</button></div>';
  assert.equal(await read('overflow-x:hidden', right), false, 'sideways, cut');
  assert.equal(await read('overflow-x:auto;overflow-y:hidden', right), true, 'sideways, scrolls');
  assert.equal(await read('height:100px;overflow-y:hidden', down), false, 'down, cut');
  assert.equal(await read('height:100px;overflow-y:auto;overflow-x:hidden', down), true, 'down, scrolls');
});

// The card holds more than it shows, so centring its button scrolls the card and the page. With the card put back the
// button is off-centre, past the viewport for the taller card, and a user still scrolls the page to it.
test('a target that a hidden box moves as it goes back is centred again, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  for (const [what, open, close] of [['the page', '', ''], ['a panel', '<div id="panel" style="height:600px;overflow:auto">', '</div>']]) for (const [height, top] of [[1200, 900], [2000, 1500]]) await t.test(`${what} scrolls, ${height} px`, async () => {
    await page.setContent(`${open}<div style="height:2000px"></div><div id="card" style="position:relative;height:${height}px;overflow:hidden">
      <p style="position:absolute;top:${top}px;margin:0"><button>Go</button> Shown words</p><i style="position:absolute;top:${height * 2}px">x</i></div><div style="height:2000px"></div>${close}
      <div style="position:fixed;bottom:0;left:0;right:0;height:60px;background:#fff">Bar</div>`);
    const at = () => page.evaluate(() => [scrollY, document.getElementById('card').scrollTop, document.getElementById('panel')?.scrollTop ?? 0]);
    const r = await layer.onTop(page.locator('body'), { name: 'Go' });
    assert.equal(r.onTop, true, JSON.stringify(r.points[0]));
    assert.deepEqual(await at(), [0, 0, 0], 'the page is put back');
    const text = await page.locator('p').evaluate(layer.read, { covered: true, scroll: true });
    assert.deepEqual([text.checked > 0, text.covered.length], [true, 0], 'the covered read, as sf_wait does it');
    assert.deepEqual(await at(), [0, 0, 0], 'the page is put back');
  });
});

// Each card holds more than it shows, to the side, and its button lies past the right edge of the panel or the page.
test('a target that a hidden box moves sideways is centred again, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  for (const [what, open, close] of [['the page', '', ''], ['a panel', '<div style="width:600px;overflow:auto">', '</div>']]) await t.test(`${what} scrolls`, async () => {
    await page.setContent(`${open}<div style="width:8000px"><div style="position:relative;margin-left:3000px;width:3000px;height:60px;overflow:hidden">
      <button style="position:absolute;left:2500px">Go</button><i style="position:absolute;left:6000px">x</i></div></div>${close}`);
    const r = await layer.onTop(page.locator('body'), { name: 'Go' });
    assert.equal(r.onTop, true, JSON.stringify(r.points[0]));
  });
});

// The text is longer than the box that cuts it, so its middle is a part no user sees: the part that shows is centred.
test('covered read with scroll keeps the part of a long text that shows in view, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const read = async (cover) => {
    await page.setContent(`<div style="height:2000px"></div><div style="position:relative;height:200px;overflow:hidden"><p style="margin:0;height:3000px">Long words</p>${cover}</div><div style="height:4000px"></div>`);
    const r = await page.locator('p').evaluate(layer.read, { covered: true, scroll: true });
    return [r.checked, r.covered.length, r.clipped];
  };
  assert.deepEqual(await read(''), [1, 0, false]);
  assert.deepEqual(await read('<i style="position:absolute;inset:0;background:#fff"></i>'), [1, 1, false], 'its cover is seen');
});

// The card holds more than it shows and its button lies past the viewport once the card is back.
test('a target is centred again only by what a user can scroll, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const card = '<div style="height:2000px"></div><div style="position:relative;height:2000px;overflow:hidden"><button style="position:absolute;top:1500px">Go</button><i style="position:absolute;top:4000px">x</i></div><div style="height:2000px"></div>';
  const top = async (css) => { await page.setContent(`<!DOCTYPE html><style>${css}</style><body>${card}</body>`); return (await layer.onTop(page.locator('body'), { name: 'Go' })).onTop; };
  assert.equal(await top(''), true, 'control: the page scrolls');
  assert.equal(await top('body { overflow: hidden }'), false, 'a page locked on body');
  assert.equal(await top('html { overflow: hidden }'), false, 'a page locked on html');
  const wide = '<div style="width:8000px"><div style="position:relative;margin-left:3000px;width:3000px;height:60px;overflow:hidden"><button style="position:absolute;left:2500px">Go</button><i style="position:absolute;left:6000px">x</i></div></div>';
  await page.setContent(`<!DOCTYPE html><body style="overflow-x:hidden">${wide}</body>`);
  assert.equal((await layer.onTop(page.locator('body'), { name: 'Go' })).onTop, false, 'a page locked sideways');
  assert.equal(await top('html { overflow: hidden; height: 100% } body { overflow: auto; height: 100%; margin: 0 }'), true, 'a body that scrolls in a locked page');
});

// One layout for each rule of the centring; the expected answer is whether a user can scroll the whole button into view.
test('onTop answers what a user can scroll to, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t); // 1280 x 720
  const gap = (n) => `<div style="height:${n}px"></div>`;
  const box = (style, inner) => `<div style="${style}">${inner}</div>`;
  const go = '<button style="height:20px">Go</button>';
  const card = box('height:900px;overflow:hidden', `${gap(700)}${go}${gap(1500)}`);
  for (const [what, want, html] of [
    ['a page locked on body', false, `<body style="overflow:hidden">${gap(3000)}${go}</body>`],
    ['a page locked on html', false, `<html style="overflow:hidden"><body>${gap(3000)}${go}</body>`],
    ['a body that html does not take its overflow from', true, `<html style="contain:layout"><body style="overflow:hidden">${gap(2000)}${card}${gap(2000)}</body>`],
    ['a sticky header the page scrolls clear of', true, `<html style="scroll-padding-top:400px"><body style="margin:0">${box('position:sticky;top:0;height:400px;background:#fff', 'Bar')}${gap(3000)}${go}${gap(3000)}</body>`],
    ['a panel whose wrapper is as tall as it is', true, `${gap(2000)}${box('height:600px;overflow:hidden', box('height:600px;overflow:auto', `${gap(2000)}${card}${gap(2000)}`))}${gap(2000)}`],
    ['a panel that a hidden box cuts short', true, `${gap(2000)}${box('height:120px;overflow:hidden', box('height:900px;overflow:auto', `${gap(700)}${go}${gap(1300)}`))}${gap(2000)}`],
    ['a panel that a locked page cuts short', true, `<body style="overflow:hidden;margin:0">${box('height:1100px;overflow:hidden', box('height:1400px;overflow:auto', `${gap(900)}${go}${gap(1500)}`))}</body>`],
    ['a fixed layer that a transformed box holds', true, `${gap(2000)}${box('transform:translateZ(0);height:2000px', box('position:fixed;top:0;height:2000px;overflow:hidden', `${gap(1500)}${go}${gap(3000)}`))}${gap(2000)}`],
    ['an absolute button that a hidden box round it does not hold', true, `${gap(2000)}${box('position:relative;height:2000px;overflow:hidden', `${box('height:50px;overflow:hidden', '<button style="position:absolute;top:1500px">Go</button>')}${gap(4000)}`)}${gap(2000)}`],
    ['a panel past the edge of a locked page', true, `<body style="overflow:hidden;margin:0">${gap(600)}${box('height:900px;overflow:auto', `${gap(1300)}${go}${gap(1500)}`)}</body>`],
  ]) await t.test(what, async () => {
    await page.setContent(`<!DOCTYPE html>${html}`);
    const r = await layer.onTop(page.locator('body'), { name: 'Go' });
    assert.equal(r.onTop, want, JSON.stringify(r.points[0]));
    assert.deepEqual(await page.evaluate(() => [scrollY, [...document.querySelectorAll('div')].filter((d) => d.scrollTop).length]), [0, 0], 'the page is put back');
  });
});

// The panel is not what holds the button, so scrolling it does nothing for the read and can close what listens to it.
test('onTop does not scroll a panel its target is not held by, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<div style="position:relative;height:6000px"><div id="panel" style="height:300px;overflow:auto"><div style="height:3000px"></div>
    <div style="position:absolute;top:2000px;height:900px;overflow:hidden"><div style="height:700px"></div><button>Go</button><div style="height:1500px"></div></div></div></div>`);
  await page.evaluate(() => { window.scrolls = 0; document.getElementById('panel').addEventListener('scroll', () => { window.scrolls++; }); });
  assert.equal((await layer.onTop(page.locator('body'), { name: 'Go' })).onTop, true);
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => window.scrolls), 0);
});

test('covered read with scroll leaves the target\'s own scroll, and one with no box where it is, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<div style="height:2000px"></div><div style="height:200px;overflow:hidden"><div id="log" style="height:500px;overflow:auto"><div style="height:950px"></div><p style="margin:0">Last line</p><div style="height:900px"></div></div></div><div style="height:2000px"></div>');
  await page.evaluate(() => { document.getElementById('log').scrollTop = 900; });
  const log = await page.locator('#log').evaluate(layer.read, { covered: true, scroll: true });
  assert.deepEqual([log.checked, log.clipped, await page.evaluate(() => document.getElementById('log').scrollTop)], [1, false, 900]);
  await page.setContent('<div style="height:1500px"></div><span style="display:contents">Saved words</span><div style="height:3000px"></div><div style="position:fixed;inset:0;background:#fff"></div>');
  await page.evaluate(() => scrollTo(0, 1200));
  assert.equal((await page.locator('span').evaluate(layer.read, { covered: true, scroll: true })).covered.length, 1, 'still seen as covered');
});

// Scrolling the page cannot move a fixed layer, and a popover that closes on scroll would be gone.
test('onTop does not scroll the page behind a fixed layer, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<div style="height:4000px"></div><div id="pop" style="position:fixed;top:20px;left:20px;width:200px;height:100px;overflow:hidden"><button style="margin-top:900px">Below</button></div>`);
  await page.evaluate(() => { scrollTo(0, 500); window.scrolls = 0; });
  await page.waitForTimeout(100);
  await page.evaluate(() => { window.scrolls = 0; addEventListener('scroll', () => { window.scrolls++; }); });
  assert.equal((await layer.onTop(page.locator('body'), { name: 'Below' })).onTop, false);
  await page.waitForTimeout(100);
  assert.deepEqual(await page.evaluate(() => [scrollY, window.scrolls]), [500, 0]);
});

// Centring a target in an iframe scrolls the page around the iframe too, a box and the window; the second page scrolls its
// window alone (quirks mode, a body that scrolls), so no element holds the scroll.
test('onTop puts back the page around an iframe, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const frame = '<iframe style="width:300px;height:200px;border:0" srcdoc="<body style=margin:0><div style=height:1000px></div><button>Deep</button><div style=height:1000px></div>"></iframe>';
  const read = async (html) => {
    await page.setContent(html);
    await page.evaluate(() => { document.getElementById('box').scrollTop = 5; scrollTo(0, 7); });
    const r = await layer.onTop(page.frameLocator('iframe').locator('body'), { name: 'Deep' });
    assert.deepEqual([r.onTop, r.scrolled.y > 500], [true, true], 'control: it was scrolled to and read');
    return page.evaluate(() => [document.getElementById('box').scrollTop, scrollY, document.querySelector('iframe').contentWindow.scrollY]);
  };
  const box = `<div style="height:1500px"></div><div id="box" style="height:300px;overflow:auto"><div style="height:900px"></div>${frame}<div style="height:900px"></div></div><button>Low</button><div style="height:2000px"></div>`;
  await t.test('its box and window', async () => assert.deepEqual(await read(box), [5, 7, 0]));
  await t.test('a window that no element scrolls', async () => {
    assert.deepEqual(await read(`<style>html { overflow: scroll } body { overflow: auto }</style>${box}`), [5, 7, 0]);
    assert.equal(await page.evaluate(() => document.scrollingElement), null, 'control: no element scrolls the window');
    assert.ok((await layer.onTop(page.locator('body'), { name: 'Low' })).scrolled.y > 500, 'control: it was scrolled to');
    assert.equal(await page.evaluate(() => scrollY), 7, 'the target\'s own window');
  });
});

// A component can have a scrollTo of its own (a public method), which is not the browser's.
test('a component\'s own scrollTo is not called to put the page back, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setContent('<div style="height:3000px"></div><x-own style="display:block"><button>Low</button></x-own><div style="height:3000px"></div>');
  await page.evaluate(() => { document.querySelector('x-own').scrollTo = () => { throw new Error('its own scrollTo'); }; scrollTo(0, 7); });
  const at = async () => [await page.evaluate(() => scrollY), errors];
  await t.test('onTop', async () => {
    const r = await layer.onTop(page.locator('body'), { name: 'Low' }).catch((e) => e);
    assert.deepEqual([r.onTop, ...await at()], [true, 7, []], String(r));
  });
  await t.test('covered read', async () => {
    await page.evaluate(() => scrollTo(0, 7));
    const r = await page.locator('button').evaluate(layer.read, { covered: true, scroll: true });
    assert.deepEqual([r.checked, ...await at()], [1, 7, []]);
  });
});

// The parent of a frame on another origin cannot be read: its frameElement is null, and any other look at it throws.
test('onTop answers for a target in a cross-origin iframe, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const deep = '<div style="height:3000px"></div><button>Deep</button>';
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: route.request().url().includes('inner') ? deep : '<iframe src="https://inner.example/"></iframe>' }));
  await page.goto('https://outer.example/');
  const body = page.frameLocator('iframe').locator('body');
  assert.equal(await body.evaluate(() => { try { return parent.scrollX; } catch (e) { return e.name; } }), 'SecurityError', 'control: another origin');
  const r = await layer.onTop(body, { name: 'Deep' });
  assert.deepEqual([r.onTop, r.scrolled.y > 1000, await body.evaluate(() => scrollY)], [true, true, 0]);
});

// No org (F-flow-16): a fixed or absolute dropdown escapes an overflow box that is not its containing block, as the date
// picker's calendar draws past a scrolling modal; the controls are clipped by the box that is their containing block.
test('a fixed or absolute dropdown is not clipped by an overflow box it escapes, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setViewportSize({ width: 1000, height: 600 });
  const pop = (pos, top, name, gap) => `<div class="${name}-pop" style="position:${pos};top:${top}px;left:10px;width:120px;height:80px;background:#fff"><button style="display:block;width:60px;height:30px;margin-top:${gap}px">${name}</button></div>`;
  await page.setContent(`
    <div style="position:fixed;top:20px;left:20px;width:300px;height:200px;overflow:auto"><div style="height:400px">${pop('fixed', 180, 'Today', 45)}</div></div>
    <div style="position:absolute;top:20px;left:400px;width:250px;height:300px;overflow:hidden"><div style="overflow:auto;height:100px">${pop('absolute', 60, 'Escapes', 45)}</div></div>
    <div style="position:absolute;top:350px;left:20px;width:250px;height:100px;overflow:hidden"><div style="overflow:auto;height:50px">${pop('absolute', 60, 'Cut', 25)}</div></div>
    <div style="position:absolute;top:350px;left:400px;width:250px;height:100px;overflow:hidden;transform:translateZ(0)">${pop('fixed', 60, 'Pinned', 25)}</div>`);
  const body = page.locator('body');
  const read = async (name) => { const r = await layer.onTop(body, { name }); return [r.visible, r.clippedBy]; };
  assert.deepEqual(await read('Today'), [1, null], 'a fixed calendar below a scrolling modal');
  assert.deepEqual(await read('Escapes'), [1, null], 'an absolute dropdown out of a static scroller, inside its containing block');
  const own = (await layer.measure(body, { selector: '.Today-pop' })).elements[0];
  assert.deepEqual([own.visible, own.clippedBy], [1, null], 'measure on the fixed box itself');
  const [cut, cutBy] = await read('Cut');
  assert.ok(cut === 0.5 && cutBy, `control: its positioned containing block clips it: ${cut}`);
  const [pinned, pinnedBy] = await read('Pinned');
  assert.ok(pinned === 0.5 && pinnedBy, `control: a transformed box is a fixed box's containing block: ${pinned}`);
});

// No org (R14): backdrop-filter and content-visibility auto also make the containing block of a fixed box, so they clip it.
test('a fixed box is clipped by a backdrop-filter or content-visibility auto ancestor, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setViewportSize({ width: 1000, height: 600 });
  const pop = (name) => `<div style="position:fixed;top:60px;left:10px;width:120px;height:80px"><button style="display:block;width:60px;height:30px;margin-top:25px">${name}</button></div>`;
  const box = (left, style, name) => `<div style="position:absolute;top:100px;left:${left}px;width:250px;height:100px;overflow:hidden;${style}">${pop(name)}</div>`;
  await page.setContent(box(20, 'backdrop-filter:blur(1px)', 'Blurred') + box(400, 'content-visibility:auto', 'Skipped') + box(700, '', 'Free'));
  const read = async (name) => { const r = await layer.onTop(page.locator('body'), { name }); return [r.visible, !!r.clippedBy]; };
  assert.deepEqual(await read('Blurred'), [0.5, true], 'backdrop-filter');
  assert.deepEqual(await read('Skipped'), [0.5, true], 'content-visibility auto');
  assert.deepEqual(await read('Free'), [1, false], 'control: a plain overflow box does not clip a fixed child');
});

// No org: a cover read says when its element left the page before the read, so a wait does not take the empty read as text.
test('a cover read of a removed element says detached, and one still on the page does not, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<main><p>Row</p><p>Row</p></main>');
  const [gone, kept] = [await page.locator('p').nth(0).elementHandle(), await page.locator('p').nth(1).elementHandle()];
  await page.evaluate(() => document.querySelector('p').remove());
  assert.equal((await gone.evaluate(layer.read, { covered: true })).detached, true);
  assert.equal((await kept.evaluate(layer.read, { covered: true })).detached, undefined); // control
});
