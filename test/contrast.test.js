'use strict';

// contrast.read on local pages: the contrast of the text an element draws, over every layer that paints under it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { contrast } = require('..');
const { localPage } = require('./helpers');

const readIn = async (scope, css) => contrast.read(await scope.locator(css).elementHandles());
const one = async (scope, css = '#t') => { const all = await readIn(scope, css); assert.equal(all.length, 1, css); return all[0]; };

// The same contrast from the pixels Chrome draws: the middle of a solid block letter, and of the same place with the letter clear.
async function drawn(page, css = '#t') {
  const { x, y, width, height } = await page.locator(css).boundingBox();
  const clip = { x: Math.round(x + width / 2) - 1, y: Math.round(y + height / 2) - 1, width: 2, height: 2 };
  const pixel = async () => page.evaluate(async (png) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const pen = new OffscreenCanvas(2, 2).getContext('2d');
    pen.drawImage(image, 0, 0);
    return [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, (await page.screenshot({ clip })).toString('base64'));
  const text = await pixel();
  await page.locator(css).evaluate((e) => e.style.setProperty('-webkit-text-fill-color', 'transparent'));
  const under = await pixel();
  await page.locator(css).evaluate((e) => e.style.removeProperty('-webkit-text-fill-color'));
  const light = (c) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [hi, lo] = [light(text), light(under)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}
const BLOCK = '\u2588'.repeat(3); // three, so that no seam is in the middle
const agrees = async (page, label) => {
  const [got, seen] = [await one(page), await drawn(page)];
  assert.ok(got.ratio > 1.2 && Math.abs(got.ratio - seen) < 0.03 * seen + 0.01, `${label}: read ${JSON.stringify(got)}, drawn ${seen}`);
};

test('the contrast of a text over what is under it, no org', { timeout: 120_000 }, async (t) => {
  const page = await localPage(t);
  const set = (html, css = '') => page.setContent(`<style>body { margin: 20px; background: #fff; font: 16px Arial } ${css}</style>${html}`);

  await t.test('the ratio against 4.5, never rounded up', async () => {
    await set('<p id="a" style="color:#000">Black</p><p id="b" style="color:#767676">Just enough</p><p id="c" style="color:#777">Just not</p>');
    assert.deepEqual(await readIn(page, 'p'), [
      { ratio: 21, needs: 4.5, ok: true, text: 'Black' }, { ratio: 4.54, needs: 4.5, ok: true, text: 'Just enough' }, { ratio: 4.47, needs: 4.5, ok: false, text: 'Just not' }]);
    assert.deepEqual(await contrast.read([]), []);
  });

  await t.test('large text needs 3: 24 px, or 18.66 px and bold', async () => {
    const needs = { '24px 400': 3, '23.9px 700': 3, '23.9px 400': 4.5, '18.67px 700': 3, '18.6px 700': 4.5, '18.67px 600': 4.5 };
    for (const [font, want] of Object.entries(needs)) {
      const [size, weight] = font.split(' ');
      await set(`<p id="t" style="color:#949494;font-size:${size};font-weight:${weight}">Large</p>`);
      assert.deepEqual(await one(page), { ratio: 3.03, needs: want, ok: want === 3, text: 'Large' }, font);
    }
  });

  await t.test('every form of a colour, as Chrome draws it', async () => {
    for (const colour of ['rgb(200, 30, 90)', 'hsl(200 50% 40%)', 'rgba(0, 0, 0, 0.5)', 'color(srgb 0.2 0.4 0.6 / 0.7)', 'color(display-p3 0.9 0.1 0.1)', 'oklch(0.5 0.1 200)', 'oklch(0.5 none 200 / 0.6)',
      'oklab(0.5 0.1 0.1)', 'lab(40 20 30)', 'lch(40 20 30)', 'color(xyz-d65 0.1 0.2 0.3)', 'color-mix(in oklab, red, blue 30%)', 'color(srgb-linear 0.1 0.1 0.1)']) {
      await set(`<span id="t" style="color:${colour}">${BLOCK}</span>`);
      await agrees(page, colour);
      await set(`<span id="t" style="color:#fff;background:${colour}">${BLOCK}</span>`);
      await agrees(page, `on ${colour}`);
    }
    await set('<p id="t" style="color:#fff;-webkit-text-fill-color:#000">Filled</p>');
    assert.equal((await one(page)).ratio, 21, 'the fill colour is the one drawn');
    for (const clear of ['rgb(0 0 0 / 0)', 'oklch(0.2 0.1 200 / none)']) {
      await set(`<p id="t" style="color:${clear}">Clear</p>`);
      assert.deepEqual(await one(page), { ratio: 1, needs: 4.5, ok: false, text: 'Clear' }, clear);
    }
  });

  await t.test('clear layers and faded ancestors, as Chrome draws them', async () => {
    const pages = {
      'two clear layers': `<div style="background:#024"><div style="background:rgb(255 255 255 / .6)"><div style="background:rgb(200 0 0 / .3)"><span id="t">${BLOCK}</span></div></div></div>`,
      'a faded box with its own background': `<div style="background:#024"><div style="opacity:.6;background:#fff"><span id="t" style="color:#a00">${BLOCK}</span></div></div>`,
      'a faded box in a faded box': `<div style="background:#024"><div style="opacity:.7;background:#ff0"><div style="opacity:.5;background:#fff"><span id="t" style="color:#a00">${BLOCK}</span></div></div></div>`,
      'a faded text': `<span id="t" style="opacity:.5;display:inline-block">${BLOCK}</span>`,
      'a faded layer that is no ancestor': `<div style="position:relative"><div style="position:absolute;inset:0;opacity:.5;background:#00f"></div><span id="t" style="position:relative">${BLOCK}</span></div>`,
      'a layer behind the text and over the background of its box': `<div style="background:#fff;isolation:isolate;position:relative"><span id="t" style="color:#f80">${BLOCK}</span><i style="position:absolute;inset:0;background:#024;z-index:-1"></i></div>`,
      'a card with a clear link over it': `<style>#c::after { content: ""; position: absolute; inset: 0 }</style><div id="c" style="background:#fff;position:relative"><div style="background:#024"><span id="t" style="position:relative;z-index:1;color:#f80">${BLOCK}</span></div></div>`,
      'a card with a clear link over its text': `<style>#c::after { content: ""; position: absolute; inset: 0 }</style><div id="c" style="background:#fff;position:relative"><div style="background:#024"><span id="t" style="color:#f80">${BLOCK}</span></div></div>`,
      'a clear background of body': `<style>body { background: rgb(0 0 90 / .5) }</style><span id="t">${BLOCK}</span>`,
      'the background of html': `<style>html { background: #cde } body { background: #024 }</style><span id="t" style="color:#fff">${BLOCK}</span>`,
      'the background of body': `<style>body { background: #024; height: 5px }</style><span id="t" style="color:#9ab;position:absolute;top:200px">${BLOCK}</span>`,
      'a table row': `<table style="background:#fff"><tbody style="background:#8ac"><tr style="background:rgb(0 0 0 / .5)"><td><span id="t" style="color:#fff">${BLOCK}</span></td></tr></tbody></table>`,
    };
    for (const [label, html] of Object.entries(pages)) { await set(html); await agrees(page, label); }
  });

  await t.test('a layer that is no ancestor, and one that takes no clicks', async () => {
    const layer = (more) => `<div style="position:relative;height:40px"><div style="position:absolute;inset:0;background:#000;${more}"></div><p id="t" style="position:relative;color:#111;margin:0">Dark</p></div>`;
    await set(layer(''));
    assert.equal((await one(page)).ok, false);
    await set(layer('pointer-events:none'));
    assert.equal((await one(page)).ok, false, 'no clicks');
    assert.deepEqual(await page.evaluate(() => [document.adoptedStyleSheets.length, getComputedStyle(document.querySelector('#t').previousSibling).pointerEvents]), [0, 'none'], 'the page is as it was');
    await set(layer('width:8px'));
    assert.equal((await one(page)).ok, false, 'under a part of the text');
    for (const where of ['left:603px;right:auto;width:9px', 'top:12px;bottom:auto;height:7px', 'top:0;bottom:auto;height:7px']) {
      await set(layer(where).replace('Dark', 'Dark '.repeat(40)), '#t { white-space: nowrap }');
      assert.equal((await one(page)).ok, false, `a strip: ${where}`);
    }
    await set(layer('left:0;right:auto;width:900px;top:43px;bottom:auto;height:9px').replace('Dark', 'Dark Dark'), '#t { font-size: 80px; line-height: 1 }');
    assert.equal((await one(page)).ok, false, 'a strip in large letters');
    await set(layer('visibility:hidden'));
    assert.equal((await one(page)).ok, true, 'control: a hidden one paints nothing');
    for (const where of ['', 'z-index:1']) {
      await set(layer(`opacity:0;${where}`));
      assert.equal((await one(page)).ok, true, `nor does a clear one ${where}`);
    }
  });

  await t.test('the value of a box, its placeholder, and never a password', async () => {
    await set('<input id="v" value="Acme" placeholder="Name"><input id="p" placeholder="Search"><textarea id="a">Notes</textarea><select id="s"><option>One</option></select><input type="submit" id="b" value="Send"><input id="w" type="password" value="hunter2"><input id="e">',
      'input, textarea, select { background: #fff; color: #000 } ::placeholder { color: #aaa } #b { background: #000 }');
    const got = async (id) => one(page, `#${id}`);
    assert.deepEqual(await got('v'), { ratio: 21, needs: 4.5, ok: true, text: 'Acme' });
    assert.deepEqual(await got('p'), { ratio: 2.32, needs: 4.5, ok: false, text: 'Search' });
    assert.deepEqual([(await got('a')).text, (await got('s')).text], ['Notes', 'One']);
    assert.deepEqual(await got('b'), { ratio: 1, needs: 4.5, ok: false, text: 'Send' });
    assert.equal((await got('w')).text, 'password');
    await page.locator('#w').evaluate((e) => { e.type = 'text'; });
    assert.equal((await got('w')).text, 'password', 'nor one the page switched to show');
    assert.deepEqual(await got('e'), { unknown: 'no text drawn' });
    await set('<input id="a" value="4111" placeholder="Card"><p id="b">4111</p><p id="c" data-key="4111"></p><input id="d" placeholder="Card"><select id="s"><option value="">4111</option></select>', '* { -webkit-text-security: disc } #c::before { content: attr(data-key) }');
    assert.deepEqual(await Promise.all(['a', 'b', 'c', 'd', 's'].map(async (id) => (await got(id)).text)), ['password', 'password', 'password', 'Card', 'password'], 'nor a text that CSS draws as dots');
    await set(['button', 'submit', 'reset'].map((type) => `<input id="${type}" type="${type}" value="">`).join('') + '<input id="own" type="submit"><input id="date" type="date">', 'input { width: 90px; height: 30px }');
    for (const id of ['button', 'submit', 'reset']) assert.deepEqual(await got(id), { unknown: 'no text drawn' }, `an empty ${id}`);
    assert.deepEqual([(await got('own')).text, (await got('date')).text], ['submit', 'date'], 'the word Chrome draws for a submit, and the format of a date');
    await set('<input id="t" placeholder="Search">', '::placeholder { color: #000; opacity: .3 }');
    assert.equal((await one(page)).ok, false, 'a faded placeholder');
  });

  await t.test('a disabled control has no minimum', async () => {
    const off = { ratio: 1.6, ok: true, exempt: 'disabled' };
    await set('<button id="a" disabled>Save</button><div role="button" id="b" aria-disabled="true"><span>Save</span></div><label id="c">Save<input disabled></label><fieldset disabled><button id="d">Save</button><p id="e">Save</p></fieldset><button id="f">Save</button><label id="g">Save<input aria-disabled="true"></label>',
      '* { color: #ccc !important; background: #fff !important }');
    for (const id of ['a', 'b', 'c', 'd', 'g']) assert.deepEqual(await one(page, `#${id}`), { ...off, text: 'Save' }, id);
    for (const id of ['e', 'f']) assert.equal((await one(page, `#${id}`)).ok, false, id);
    await set('<div id="t"><button disabled>Off</button> <b>Plain</b></div>', 'button { color: #ccc }');
    assert.deepEqual(await one(page), { ratio: 21, needs: 4.5, ok: true, text: 'Plain' }, 'the text beside it is judged');
    await set('<button id="t" disabled style="background:linear-gradient(red, blue)">Off</button>');
    assert.deepEqual(await one(page), { ok: true, exempt: 'disabled', text: 'Off' });
  });

  await t.test('the text with the lowest margin is the one told, and a fail is told whatever else is unknown', async () => {
    await set('<div id="t"><h1 style="color:#8c8c8c">Title</h1><p style="color:#737373">Body</p></div>');
    assert.deepEqual(await one(page), { ratio: 4.74, needs: 4.5, ok: true, text: 'Body' }, 'the title has the lower ratio and the wider margin');
    const shade = '<p style="background:linear-gradient(red, blue)">Shade</p>';
    await set(`<div id="t">${shade}<p style="color:#ccc">Pale</p></div>`);
    assert.deepEqual(await one(page), { ratio: 1.6, needs: 4.5, ok: false, text: 'Pale' });
    await set(`<div id="t">${shade}<p>Plain</p></div>`);
    assert.deepEqual(await one(page), { unknown: 'a gradient', text: 'Shade' });
  });

  await t.test('each reason it cannot tell', async () => {
    const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    const over = (layer, more = '') => `<div style="position:relative;height:40px">${layer}<p id="t" style="position:relative;margin:0;${more}">Words</p></div>`;
    const reasons = [
      ['a gradient', '<p id="t" style="background:linear-gradient(red, blue)">Words</p>'],
      ['an image', `<p id="t" style="background:url(${PIXEL})">Words</p>`],
      ['an image', over(`<img src="${PIXEL}" style="position:absolute;width:100%;height:100%">`)],
      ['an image', over('<svg style="position:absolute;width:100%;height:100%"><rect width="100%" height="100%"/></svg>')],
      ['a gradient', '<style>body { background: linear-gradient(red, blue) }</style><p id="t">Words</p>'],
      ['a blend mode', '<div style="mix-blend-mode:multiply"><p id="t">Words</p></div>'],
      ['a blend mode', over('<div style="position:absolute;inset:0;background:#eee;mix-blend-mode:multiply"></div>')],
      ['a filter', '<div style="filter:contrast(.5)"><p id="t">Words</p></div>'],
      ['a filter', '<p id="t" style="backdrop-filter:blur(2px)">Words</p>'],
      ['a mask', '<p id="t" style="mask-image:linear-gradient(#000, transparent)">Words</p>'],
      ['a text shadow', '<p id="t" style="text-shadow:0 0 2px #000">Words</p>'],
      ['a text stroke', '<p id="t" style="-webkit-text-stroke:1px red">Words</p>'],
      ['a background cut to the letters', '<p id="t" style="background:#00f;background-clip:text;color:transparent">Words</p>'],
      ['an inset shadow', '<p id="t" style="box-shadow:inset 0 0 0 99px #000">Words</p>'],
      ['a ::before', '<p id="t" style="position:relative">Words</p>', '#t::before { content: ""; position: absolute; inset: 0; background: #000; z-index: -1 }'],
      ['a ::after', '<p id="t" style="position:relative">Words</p>', '#t::after { content: ""; position: absolute; inset: 0; top: 90px; height: 20px; translate: 0 -90px; background: #000 }'],
      ['a ::after', '<div style="position:relative"><p id="t">Words</p></div>', 'div::after { content: ""; position: absolute; inset: 0; background: rgb(255 255 255 / .8) }'],
      ['a layer over it', over('<div style="position:absolute;inset:0;background:rgb(255 255 255 / .8);z-index:1"></div>')],
      ['layers whose order is not known', '<div id="t" style="background:#fff">Words</div><div style="height:30px;margin-top:-20px;background:#000"></div>'],
      ['a coloured table column', '<table><col style="background:#000"><tr><td id="t">Words</td></tr></table>'],
      ['a part of the page that is inert', '<div inert><p id="t">Words</p></div>'],
      ['a part of the page that is inert', over('<div inert style="position:absolute;inset:0;background:#000"></div>')],
      ['text in an svg', '<svg id="t"><text y="20">Words</text></svg>'],
      ['the text of a ::before', '<p id="t"></p>', '#t::before { content: "Words" }'],
      ['the page in a frame', '<div id="t">Words<iframe srcdoc="Words"></iframe></div>'],
      ['a list box', '<select id="t" multiple><option selected>Words</option></select>'],
      ['a file box', '<input id="t" type="file">'],
      ["the browser's own dark page", '<style>html { color-scheme: dark } body { background: none }</style><p id="t">Words</p>'],
      ['its colours are changing', '<p id="t">Words</p>', '@keyframes k { to { color: #fff } } #t { animation: k 3s infinite }'],
      ['more than 300 lines of text', `<div id="t">${'<p>Words</p>'.repeat(301)}</div>`],
    ];
    for (const [why, html, css] of reasons) {
      await set(html, css);
      const got = await one(page);
      assert.equal(got.unknown, why, `${html.slice(0, 120)}: ${JSON.stringify(got)}`);
      assert.deepEqual(Object.keys(got).filter((k) => ['ok', 'ratio'].includes(k)), [], why);
    }
  });

  await t.test('what is under one part of a long line counts', async () => {
    const long = 'Words '.repeat(20);
    const on = (layer) => `<div style="position:relative">${layer}<p id="t" style="position:relative;margin:0;white-space:nowrap">${long}</p></div>`;
    await set(on(''), '#t::before { content: ""; position: absolute; left: 603px; width: 9px; top: 0; height: 18px; background: #000 }');
    assert.equal((await one(page)).unknown, 'a ::before');
    await set(on('<div inert style="position:absolute;left:603px;width:9px;top:0;height:18px;background:#000"></div>'));
    assert.equal((await one(page)).unknown, 'a part of the page that is inert');
    await set(`<p id="t" style="width:max-content;padding:30px 0 30px 99px;box-shadow:inset 0 0 0 20px #000">${long}</p>`);
    assert.equal((await one(page)).unknown, 'an inset shadow');
  });

  await t.test('an inert part is not known only where it is, in any shadow root', async () => {
    const on = (layer) => `<div style="position:relative">${layer}<p id="t" style="position:relative;margin:0;white-space:nowrap;color:#ccc">${'Words '.repeat(20)}</p></div>`;
    for (const side of ['left', 'right']) {
      await set(on(`<div inert style="position:absolute;${side}:0;width:100px;top:0;height:18px;background:#fff"></div>`), '#t { width: max-content }');
      assert.equal((await one(page)).ratio, 1.6, `a fail beside one at the ${side}`);
    }
    await set(on('<div inert><x-a></x-a></div>').replace('#ccc', '#000'));
    await page.evaluate(() => {
      const root = document.querySelector('x-a').attachShadow({ mode: 'open' });
      root.innerHTML = '<x-b></x-b>';
      root.firstChild.attachShadow({ mode: 'open' }).innerHTML = '<i style="position:absolute;inset:0;background:#000"></i>';
    });
    assert.equal((await one(page)).unknown, 'a part of the page that is inert', 'in a shadow root inside another');
    await set(on('<div inert style="position:absolute;top:-90px;height:9px;width:9px"></div>').replace('#ccc', '#000'), '[inert]::after { content: ""; position: absolute; left: 0; top: 90px; width: 99px; height: 18px; background: #000 }');
    assert.equal((await one(page)).unknown, 'a ::after', 'one that runs out of its box');
  });

  await t.test('what is there and does not touch the text leaves the reading as it is', async () => {
    const tidy = [
      ['a strip along the edge', '<p id="t" style="position:relative">Words</p>', '#t::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: #000 }'],
      ['an inset line', '<p id="t" style="padding:9px;box-shadow:inset 0 0 0 1px #000">Words</p>'],
      ['a gradient under a solid layer', '<div style="background:linear-gradient(red, blue)"><p id="t" style="background:#fff">Words</p></div>'],
      ['a card over the page', '<div style="height:80px;background:#000"></div><div style="position:absolute;top:0;background:#fff"><ul><li id="t" style="background:#fff">Words</li></ul></div>'],
      ['an inert part elsewhere', '<div inert style="background:#000">Off</div><p id="t">Words</p>'],
      ['a tall box, and a strip above its letters', '<div style="position:relative"><i style="position:absolute;top:8px;width:200px;height:18px;background:#000"></i><input id="t" value="Words" style="position:relative;height:80px;background:none;border:0;color:#000"></div>'],
      ['a closed panel that is inert', '<div inert style="visibility:hidden;position:fixed;inset:0;background:#000">Off</div><p id="t">Words</p>'],
      ['an inert panel in a part that is not drawn', '<div style="content-visibility:hidden;position:fixed;inset:0"><div inert style="height:99px;background:#000">Off</div></div><p id="t">Words</p>'],
      ['a tip that shows on hover', '<p id="t">Words</p>', '#t::after { content: "More"; position: absolute; opacity: 0 }'],
      ['text for a screen reader only', '<p id="t">Words<span style="position:absolute;width:1px;height:1px;overflow:hidden;color:#fff">More</span><span style="position:absolute;left:-9999px;color:#fff">More</span><span style="opacity:0">More</span></p>'],
      ['a closed details', '<div id="t">Words<details><summary>Words</summary><p style="color:#fff">More</p><svg><text y="9">More</text></svg></details><svg style="visibility:hidden;position:absolute"><text y="9">More</text></svg></div>'],
      ['a page for both schemes, in the light one', '<style>html { color-scheme: light dark } body { background: none }</style><p id="t">Words</p>'],
      ['a fade that ends', '<p id="t">Words</p>', '@keyframes k { from { color: #fff } } #t { animation: k .4s }'],
    ];
    for (const [label, html, css] of tidy) { await set(html, css); assert.deepEqual(await one(page), { ratio: 21, needs: 4.5, ok: true, text: 'Words' }, label); }
  });

  await t.test('colours on their way are waited for once, for all the elements', async () => {
    await set(`<p>Still</p><p class="soon">Soon</p>${'<p class="never">Never</p>'.repeat(5)}`, '@keyframes a { from { color: #fff } } @keyframes b { to { color: #fff } } .soon { animation: a .5s } .never { animation: b 3s infinite }');
    const from = performance.now();
    const got = await readIn(page, 'p');
    const took = performance.now() - from;
    const plain = { ratio: 21, needs: 4.5, ok: true };
    assert.deepEqual(got, [{ ...plain, text: 'Still' }, { ...plain, text: 'Soon' }, ...Array(5).fill({ unknown: 'its colours are changing', text: 'Never' })]);
    assert.ok(took > 900 && took < 2_500, `${Math.round(took)} ms`);
  });

  await t.test('a text out of view is read where a user scrolls it to, and the page goes back', async () => {
    await set('<div id="bar" style="position:fixed;top:0;left:0;right:0;height:60px;background:#000"></div><p id="under" style="position:absolute;top:20px">Under the bar</p><div style="height:3000px"></div><div id="box" style="height:60px;overflow:auto"><div style="height:500px"></div><p id="t" style="color:#ccc">Words</p></div><div style="height:2000px"></div>');
    await page.evaluate(() => scrollTo(0, 15));
    assert.deepEqual(await one(page), { ratio: 1.6, needs: 4.5, ok: false, text: 'Words' });
    assert.deepEqual(await page.evaluate(() => [scrollY, document.querySelector('#box').scrollTop]), [15, 0]);
    await set('<div style="position:fixed;top:0;left:0;right:0;height:60px;background:#000"></div><div style="height:1000px"></div><p id="t">Words</p><div style="height:2000px"></div>');
    await page.evaluate(() => scrollTo(0, 1000));
    assert.equal((await one(page)).ratio, 21, 'from under a fixed bar');
    await set('<div style="width:300px;overflow:hidden;position:relative;height:40px"><p id="t" style="position:absolute;left:5000px">Words</p></div>');
    assert.equal((await one(page)).unknown, 'off the screen');
    await set('<p id="t" style="white-space:nowrap;font-size:20px;position:absolute">' + 'Words '.repeat(90) + '</p>');
    assert.equal((await one(page)).unknown, 'off the screen', 'a line wider than the window, read in part');
    await set('<div id="box" style="position:relative;z-index:0;height:40px;overflow:auto"><div style="height:200px"></div><p id="t" style="margin:0;height:200px">Words</p></div>', '#box::before { content: ""; position: absolute; left: 0; top: 200px; width: 99px; height: 30px; background: #000; z-index: -1 }');
    await page.locator('#box').evaluate((e) => { e.scrollTop = 200; });
    assert.equal((await one(page)).unknown, 'a ::before', 'one that scrolled with its box');
  });

  await t.test('in an open dialog, and behind it', async () => {
    await set('<p id="behind">Behind</p><div style="opacity:.1"><dialog id="solid">Solid<span style="position:absolute;width:1px;height:1px;overflow:hidden">More</span></dialog></div><dialog id="clear" style="background:none">Clear</dialog>');
    await page.evaluate(() => document.querySelector('#solid').showModal());
    assert.equal((await one(page, '#solid')).ratio, 21, 'no ancestor fades it');
    assert.equal((await one(page, '#behind')).unknown, 'a part of the page that is inert');
    await page.evaluate(() => { document.querySelector('#solid').close(); document.querySelector('#clear').showModal(); });
    assert.equal((await one(page, '#clear')).unknown, 'the page behind its dialog');
  });

  await t.test('in an open shadow root, over its layers and under its slot', async () => {
    await set('<x-card><b id="t" style="color:#222">Words</b></x-card>');
    await page.evaluate(() => {
      document.querySelector('x-card').attachShadow({ mode: 'open' }).innerHTML = '<style>i { pointer-events: none !important }</style><div style="position:relative;height:40px"><i style="position:absolute;inset:0;background:#000;"></i><div style="position:relative"><slot></slot></div></div>';
    });
    assert.equal((await one(page)).ok, false, 'a layer in the root under the slotted text');
    assert.deepEqual(await one(page, 'x-card'), await one(page));
    await set('<x-deck><div style="position:absolute;inset:0;z-index:1;background:#fff"><p>Slotted</p></div></x-deck>');
    await page.evaluate(() => { document.querySelector('x-deck').attachShadow({ mode: 'open' }).innerHTML = '<div style="position:relative;height:40px"><i style="position:absolute;inset:0;background:#000"></i><slot></slot><b style="position:absolute;z-index:2;color:#eee">Words</b><u style="position:absolute;inset:0;z-index:3"></u></div>'; });
    assert.equal((await one(page, 'x-deck b')).ok, false, 'a slotted layer between two of the root');
    await page.locator('x-deck u').evaluate((e) => { e.style.background = 'rgb(0 0 0 / .5)'; });
    assert.equal((await one(page, 'x-deck p')).unknown, 'a layer over it', 'one of the root over the slotted text');
    await set('<x-text>Words</x-text>');
    await page.evaluate(() => { document.querySelector('x-text').attachShadow({ mode: 'open' }).innerHTML = '<style>slot { color: #ccc }</style><p><slot></slot></p>'; });
    assert.deepEqual(await one(page, 'x-text'), { ratio: 1.6, needs: 4.5, ok: false, text: 'Words' }, 'the colour of the slot');
  });

  await t.test("in LWC's synthetic shadow, which hides the layers from the page", async () => {
    await set('<x-synthetic><div style="position:relative;height:40px"><i style="position:absolute;inset:0;background:#000"></i><b id="t" style="position:relative">Words</b></div></x-synthetic>');
    await page.evaluate(() => { document.elementsFromPoint = () => [document.querySelector('x-synthetic'), document.body, document.documentElement]; });
    assert.equal((await one(page)).ratio, 1);
  });

  await t.test('in an iframe, where a clear page shows the one around it', async () => {
    await set('<iframe id="clear" srcdoc="<p>Words</p>"></iframe><iframe id="solid" srcdoc="<body style=\'background:#fff\'><p style=\'color:#ccc\'>Words</p>"></iframe>');
    assert.equal((await one(page.frameLocator('#clear'), 'p')).unknown, 'the page around its frame');
    assert.equal((await one(page.frameLocator('#solid'), 'p')).ratio, 1.6);
  });

  await t.test('an element that left the page is no reading', async () => {
    await set('<p id="t">Words</p>');
    const els = await page.locator('#t').elementHandles();
    await page.locator('#t').evaluate((e) => e.remove());
    await assert.rejects(contrast.read(els), { code: 'NOT_FOUND', evidence: { detached: true } });
  });
});

test('the contrast of 50 texts beside 300 inert elements takes no long time, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<div inert>${'<div><b>Off</b> </div>'.repeat(150)}</div>${`<p>${'Words '.repeat(20)}</p>`.repeat(50)}`);
  const from = performance.now();
  const got = await Promise.race([readIn(page, 'p'), new Promise((ok) => { setTimeout(ok, 3_000, 'not read in 3 s').unref(); })]);
  assert.notEqual(got, 'not read in 3 s');
  t.diagnostic(`${Math.round(performance.now() - from)} ms`);
  assert.deepEqual([got.length, got.every((c) => c.ok)], [50, true]);
});

test('the contrast of 20 lines reads the ::before and ::after of each inert element once, no org', { timeout: 60_000 }, async (t) => {
  // The reader with a count in the page, since it runs in a world that no test can reach.
  const shared = require('../src/composed');
  const [file, { composed }] = [require.resolve('../src/contrast'), shared];
  const kept = require.cache[file];
  delete require.cache[file];
  shared.composed = (fn) => composed(`(el, arg) => {
    const getComputedStyle = (n, pseudo) => { if (pseudo && n.closest('[inert]')) document.body.dataset.reads = Number(document.body.dataset.reads ?? 0) + 1; return window.getComputedStyle(n, pseudo); };
    return (${fn})(el, arg);
  }`);
  let counted;
  try { counted = require('../src/contrast'); } finally { shared.composed = composed; require.cache[file] = kept; }
  const page = await localPage(t);
  await page.setContent(`<div inert>${'<b>Off</b> '.repeat(9)}</div><main>${'<p>Words</p>'.repeat(20)}</main>`);
  const [got] = await counted.read(await page.locator('main').elementHandles());
  assert.deepEqual([got.ok, await page.evaluate(() => document.body.dataset.reads)], [true, '20'], 'two for each of 10 elements');
});
