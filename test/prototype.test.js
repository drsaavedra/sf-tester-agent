'use strict';

// prototype.read on local HTML files: what a file draws, as a list, and that the file reaches nothing outside it. prototype.compare: that list held to a page.
// sf_prototype: both on a session, with what has no check at its end.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const dgram = require('node:dgram');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { chromium } = require('playwright-core');
const lib = require('..');
const { prototype, session } = lib;
const { localPage, connectClient } = require('./helpers');

const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-prototype-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  return (name, html) => { const file = path.join(dir, name); fs.writeFileSync(file, html); return file; };
};
// read(html, options) through one browser; look(html, label) gives the style of the element with that label.
async function reader(t) {
  const write = folder(t);
  const browser = (await localPage(t)).context().browser();
  let n = 0;
  const read = (html, options) => prototype.read(browser, { path: write(`${(n += 1)}.html`, html), ...options });
  return { browser, write, read, look: async (html, label = 'Here') => (await read(html)).elements.find((e) => e.label === label).style };
}
const SCREEN = `<title>Not drawn</title><div id="note"><h1>For the reader</h1><button>Empty list</button></div><main id="screen"></main><script>
  const draw = (rows) => { document.querySelector('#screen').innerHTML = '<h2 style="display:inline">Crew</h2> <span>Draft</span><div><label for="f">Find</label> <input id="f" required> <button>Add</button>'
    + '<button disabled>Send</button></div>' + (rows ? '<label><input type="checkbox" checked> Active</label><p>Two <b>new</b> people</p><button>Add</button>' : '<p>Nobody yet</p>'); };
  draw(true);
  document.querySelector('#note button').onclick = () => { draw(false); setTimeout(() => { document.querySelector('#screen').append('Loaded late'); }, 900); };
</script>`;
const ids = (r) => r.elements.map((e) => e.id);

test('what a file draws: controls, headings and the texts that none of them holds, no org', { timeout: 90_000 }, async (t) => {
  const { browser, write, read } = await reader(t);

  await t.test('a page that a script builds, each element with its state and its neighbours', async () => {
    assert.deepEqual(await read(SCREEN, { root: '#screen' }), { elements: [
      { id: 'heading:Crew', kind: 'heading', label: 'Crew' },
      { id: 'text:Draft', kind: 'text', label: 'Draft', rightOf: 'heading:Crew' },
      { id: 'text:Find', kind: 'text', label: 'Find', below: 'heading:Crew' },
      { id: 'textbox:Find', kind: 'control', role: 'textbox', label: 'Find', state: { disabled: false, required: true, readonly: false }, rightOf: 'text:Find', below: 'heading:Crew' },
      { id: 'button:Add', kind: 'control', role: 'button', label: 'Add', state: { disabled: false }, rightOf: 'textbox:Find', below: 'text:Draft' },
      { id: 'button:Send', kind: 'control', role: 'button', label: 'Send', state: { disabled: true }, rightOf: 'button:Add', below: 'text:Draft' },
      { id: 'checkbox:Active', kind: 'control', role: 'checkbox', label: 'Active', state: { disabled: false, checked: true }, below: 'text:Find' },
      { id: 'text:Active', kind: 'text', label: 'Active', rightOf: 'checkbox:Active', below: 'textbox:Find' },
      { id: 'text:Two new people', kind: 'text', label: 'Two new people', below: 'text:Active' },
      { id: 'button:Add #2', kind: 'control', role: 'button', label: 'Add', state: { disabled: false }, below: 'text:Two new people' },
    ] });
  });

  await t.test('root is the part that is read, and one that matches none or two is refused', async () => {
    assert.deepEqual(ids(await read(SCREEN)).slice(0, 3), ['heading:For the reader', 'button:Empty list', 'heading:Crew'], 'control: without it the note is read too');
    await assert.rejects(read(SCREEN, { root: '#none' }), { code: 'NOT_FOUND', evidence: { root: '#none', count: 0 } });
    await assert.rejects(read(SCREEN, { root: 'div' }), { code: 'AMBIGUOUS' });
    await assert.rejects(read(SCREEN, { root: '#screen[' }), (e) => e.code === 'BAD_ARGS' && /#screen\[ is no CSS selector/.test(e.message));
    await assert.rejects(read('<main></main><p>Out</p><img src="logo.png">', { root: 'main' }), (e) => e.code === 'NOT_FOUND' && /draws no control/.test(e.message) && e.evidence.blocked[0] === 'logo.png');
  });

  await t.test('two boxes that meet within a browser\'s rounding are still beside each other', async () => {
    const r = await read('<style>button{position:absolute;top:0;width:50.6px;height:20px}</style><button style="left:0">A</button><button style="left:50px">B</button><button style="left:90px">C</button>');
    assert.deepEqual(r.elements.map((e) => e.rightOf), [undefined, 'button:A', 'button:A'], 'C lies over B, so it is beside A');
  });

  await t.test('a line end or a control parts two texts, and one of no letters or signs is none', async () => {
    assert.deepEqual(ids(await read('<p>Show <a href="#">ten</a> rows<br>a page</p><p>&#xE001; </p>')), ['text:Show', 'link:ten', 'text:rows', 'text:a page']);
  });

  await t.test('what is not drawn is left out, and a hidden checkbox is where its label draws the box', async () => {
    const r = await read(`<style>body{overflow:hidden;height:5px} .sr{position:absolute;width:1px;height:1px;overflow:hidden} .shut{height:0;overflow:hidden} .box{display:inline-block;width:16px;height:16px;border:1px solid red} #c{opacity:0;position:absolute;width:0}</style>
      <p hidden>Hidden</p><p style="visibility:hidden">Unseen</p><p style="opacity:0">Clear</p><p class="sr">Only heard</p><div class="shut"><p>Shut</p><button>In shut</button></div><p style="position:absolute;left:-999px">Away</p>
      <div style="height:20px;overflow:auto"><p>Row 1</p><p>Row 2</p></div><div class="shut"><p style="position:fixed;top:400px">Fixed</p><p style="position:absolute;top:440px">Floats</p></div><div style="display:contents;overflow:hidden"><p>Boxless</p></div>
      <div><span>First</span> <input type="checkbox" id="c"><label for="c"><span class="box"></span> Agree</label></div><label><input type="checkbox" style="opacity:0;position:absolute">Plain</label><button style="opacity:0">Ghost</button><svg width="9" height="9"></svg><button>Icon<svg width="9" height="9"></svg></button>`);
    assert.deepEqual(ids(r), ['text:Row 1', 'text:Row 2', 'text:Fixed', 'text:Floats', 'text:Boxless', 'text:First', 'checkbox:Agree', 'text:Agree', 'checkbox:Plain', 'text:Plain', 'button:Icon']);
    assert.deepEqual(r.elements.filter((e) => e.label === 'Agree').map((e) => [e.rightOf, e.style]), [['text:First', undefined], ['checkbox:Agree', undefined]]);
    assert.deepEqual(r.pictures, { svg: 1 }, 'a picture is no element, and the read says it was there');
  });

  await t.test('in shadow roots and slots', async () => {
    const r = await read('<x-card><b>Slotted</b> bare</x-card><script>document.querySelector("x-card").attachShadow({ mode: "open" }).innerHTML = "<style>button{color:#010203}</style><button>Inner</button><slot></slot>";</script>');
    assert.deepEqual(r.elements.map((e) => [e.id, e.style]), [['button:Inner', { color: 'rgb(1, 2, 3)' }], ['text:Slotted bare', undefined]]);
  });

  await t.test('a path that is no HTML file is refused', async () => {
    const relative = path.relative(process.cwd(), write('there.html', '<p>Here</p>'));
    for (const file of [relative, '/nowhere/x.html', os.tmpdir(), __filename, undefined]) await assert.rejects(prototype.read(browser, { path: file }), { code: 'BAD_ARGS' }, String(file));
  });
});

test('a state behind a press, no org', { timeout: 90_000 }, async (t) => {
  const launched = [];
  const launch = chromium.launch;
  let [quits, all] = [];
  chromium.launch = async (...args) => { const b = await launch.apply(chromium, args); launched.push(b); if (all) quits(b); return b; };
  t.after(() => { chromium.launch = launch; });
  const { browser, write, read } = await reader(t);

  await t.test('press brings the state behind a click, and text one that comes later', async () => {
    const pressed = ids(await read(SCREEN, { root: '#screen', press: ['Empty list'] }));
    assert.deepEqual([pressed.includes('text:Nobody yet'), pressed.includes('checkbox:Active'), pressed.includes('text:Loaded late')], [true, false, false]);
    assert.ok(ids(await read(SCREEN, { root: '#screen', press: ['Empty list'], text: 'Loaded late' })).includes('text:Loaded late'));
    assert.ok(ids(await read('<div role="tab" onclick="this.after(\'Second part\')">Two</div>', { press: ['Two'] })).includes('text:Second part'), 'a tab too');
    await assert.rejects(read(SCREEN, { press: ['Empty'], timeout: 3_000 }), { code: 'NOT_FOUND' });
    await assert.rejects(read(SCREEN, { text: 'Never there', timeout: 3_000 }), { code: 'TIMEOUT' });
    const late = await read('<button onclick="setTimeout(() => this.after(\'First\'), 200); setTimeout(() => this.after(\'Then\'), 400)">Go</button>', { press: ['Go'] });
    assert.ok(ids(late).some((id) => /Then/.test(id)), 'the page is read once it is still');
    assert.deepEqual(ids(await read('<p>Here</p><script>setInterval(() => { document.body.dataset.n = Date.now(); }, 50);</script>')), ['text:Here'], 'and one that never is, all the same');
  });

  await t.test('an open dialog is the screen, and root behind it is refused', async () => {
    const html = '<main><p>Behind</p><button onclick="document.querySelector(\'dialog\').showModal()">New</button></main><dialog><h2>New crew</h2><button>Save</button></dialog>';
    assert.deepEqual(ids(await read(html)), ['text:Behind', 'button:New']);
    assert.deepEqual(ids(await read(html, { press: ['New'] })), ['heading:New crew', 'button:Save']);
    await assert.rejects(read(html, { press: ['New'], root: 'main' }), { code: 'NOT_FOUND' });
  });

  await t.test('a file that never stops is a TIMEOUT, and its page closes', async () => {
    await assert.rejects(read('<p>Here</p><script>for (;;);</script>', { timeout: 2_000 }), { code: 'TIMEOUT' });
    assert.deepEqual(launched.map((b) => b.contexts().length), [1, 1], "the tester's page is open, and the one that keeps the other browser up");
  });

  await t.test('one browser draws every file, and ends with the one of the tester', async () => {
    assert.deepEqual(ids(await read('<p>Here</p>')), ['text:Here']);
    assert.equal(launched.length, 2);
    await launched[1].close();
    assert.deepEqual(ids(await read('<p>Here</p>')), ['text:Here'], 'one that went is started again');
    assert.equal(launched.length, 3);
    const make = launched[2].newContext;
    const gone = async () => { throw new Error('browserContext.close: Target page, context or browser has been closed'); }; // as it can answer when its browser goes
    launched[2].newContext = async (...args) => Object.assign(await make.apply(launched[2], args), { close: gone });
    const reading = read('<p>Here</p><script>setTimeout(() => document.body.append("Later"), 1500)</script>', { text: 'Later' });
    await new Promise((ok) => { setTimeout(ok, 800); });
    const drawing = launched[2].contexts().length;
    await launched[2].close();
    assert.deepEqual([drawing, ids(await reading), launched.length], [2, ['text:Here', 'text:Later'], 4], 'one that went in the middle of a read too');
    // It quits as the read opens its page, and is seen closed only then.
    quits = (b) => { b.newContext = async () => { await b.close(); throw new Error('browser.newContext: Target page, context or browser has been closed'); }; };
    quits(launched[3]);
    assert.deepEqual(ids(await read('<p>Here</p>')), ['text:Here']);
    assert.equal(launched.length, 5);
    await browser.close();
    for (const until = Date.now() + 10_000; launched[4].isConnected() && Date.now() < until;) await new Promise((ok) => { setTimeout(ok, 50); });
    assert.equal(launched[4].isConnected(), false);
  });

  await t.test('a browser that does not start, or gives no page, is a TIMEOUT in the time of the read, and the next read starts another', async () => {
    const other = await launch.call(chromium, { channel: session.browserChannel() });
    const file = write('stuck.html', '<p>Here</p>');
    const shut = async (b) => { for (const until = Date.now() + 10_000; b.isConnected() && Date.now() < until;) await new Promise((ok) => { setTimeout(ok, 50); }); return !b.isConnected(); };
    const never = () => new Promise(() => {});
    const starts = chromium.launch;
    const later = (b, stick) => { const first = b.newPage; b.newPage = async () => { const p = await first.call(b); stick(); return p; }; return b; }; // newPage asks newContext itself
    for (const [name, stuck] of Object.entries({
      'the launch': async (b) => { await new Promise((ok) => { setTimeout(ok, 2_500); }); return b; },
      'its first page': (b) => { b.newPage = never; return b; },
      'the context of the file': (b) => later(b, () => { b.newContext = never; }),
      'the page of the file': (b) => later(b, () => { const make = b.newContext; b.newContext = async (...args) => { const c = await make.apply(b, args); Object.assign(c, { newPage: never, close: never }); return c; }; }),
    })) {
      let made;
      chromium.launch = async (...args) => stuck(made = await launch.apply(chromium, args));
      const from = Date.now();
      const outcome = await Promise.race([prototype.read(other, { path: file, timeout: 2_000 }).then(() => 'read', (e) => e.code), new Promise((ok) => { setTimeout(ok, 6_000, 'hangs').unref(); })]);
      assert.deepEqual([outcome, Date.now() - from < 4_000], ['TIMEOUT', true], name);
      chromium.launch = starts;
      assert.deepEqual(ids(await prototype.read(other, { path: file })), ['text:Here'], `${name}: the next read`);
      assert.equal(await shut(made), true, `${name}: the one that was let go is closed`);
      for (const b of launched.slice(-1)) await b.close(); // so that the next of these starts one
    }
    await other.close();
  });

  await t.test('a browser that does not close the page of a read is let go, and the read still answers', async () => {
    const other = await launch.call(chromium, { channel: session.browserChannel() });
    const file = write('open.html', '<p>Here</p>');
    await prototype.read(other, { path: file });
    const old = launched.at(-1);
    const make = old.newContext;
    old.newContext = async (...args) => Object.assign(await make.apply(old, args), { close: () => new Promise(() => {}) });
    const from = Date.now();
    const outcome = await Promise.race([prototype.read(other, { path: file, timeout: 5_000 }).then(ids), new Promise((ok) => { setTimeout(ok, 8_000, 'hangs').unref(); })]);
    assert.deepEqual([outcome, Date.now() - from < 6_000], [['text:Here'], true], `${Date.now() - from} ms`);
    for (const until = Date.now() + 10_000; old.isConnected() && Date.now() < until;) await new Promise((ok) => { setTimeout(ok, 50); });
    assert.equal(old.isConnected(), false, 'it is closed');
    assert.deepEqual([ids(await prototype.read(other, { path: file })), launched.at(-1) !== old], [['text:Here'], true], 'the next read has another');
    await other.close();
  });

  await t.test('of the browsers that draw, only the one that failed is let go, and it is closed', async () => {
    const other = await launch.call(chromium, { channel: session.browserChannel() });
    const file = write('two.html', '<p>Here</p>');
    const closes = async (b) => { for (const until = Date.now() + 10_000; b.isConnected() && Date.now() < until;) await new Promise((ok) => { setTimeout(ok, 50); }); return !b.isConnected(); };
    const before = launched.length;
    await prototype.read(other, { path: file });
    // Two reads meet the same browser as it quits, the second told later, when the first has started another.
    const old = launched.at(-1);
    let n = 0;
    old.newContext = async () => { n += 1; if (n === 2) await new Promise((ok) => { setTimeout(ok, 1_500); }); throw new Error('browser.newContext: Target page, context or browser has been closed'); };
    assert.deepEqual((await Promise.all([1, 2].map(() => prototype.read(other, { path: file })))).map(ids), [['text:Here'], ['text:Here']]);
    assert.deepEqual([n, launched.length - before], [2, 2], 'the second takes the one that the first started');
    assert.deepEqual([await closes(old), launched.at(-1).isConnected()], [true, true], 'the one that failed is closed, though it was still open');

    await launched.at(-1).close();
    const starts = chromium.launch;
    let bare;
    chromium.launch = async (...args) => { bare = await launch.apply(chromium, args); bare.newPage = async () => { throw new Error('no page for you'); }; return bare; };
    await assert.rejects(prototype.read(other, { path: file }), /no page for you/);
    assert.equal(await closes(bare), true, 'one that gave no first page');
    chromium.launch = starts;
    assert.deepEqual(ids(await prototype.read(other, { path: file })), ['text:Here']);
    await other.close();
  });

  await t.test('a browser that quits each time is started again once, and then it is the error', async () => {
    const other = await chromium.launch({ channel: session.browserChannel() });
    const before = launched.length;
    all = true;
    await assert.rejects(prototype.read(other, { path: write('quits.html', '<p>Here</p>') }), /has been closed/);
    all = false;
    assert.equal(launched.length - before, 2);
    await other.close();
  });
});

test('with two dialogs open the one opened last is read, wherever the file holds it, no org', { timeout: 30_000 }, async (t) => {
  const { browser, read } = await reader(t);
  const html = `<button onclick="edit.showModal()">Edit</button><dialog id="confirm"><p>Delete it?</p><button>Yes</button></dialog><dialog id="edit"><button onclick="document.querySelector('#confirm').showModal()">Delete</button></dialog>`;
  assert.deepEqual(ids(await read(html, { press: ['Edit'] })), ['button:Delete'], 'control: one dialog');
  assert.deepEqual(ids(await read(html, { press: ['Edit', 'Delete'] })), ['text:Delete it?', 'button:Yes']);
  await assert.rejects(read(html, { press: ['Edit', 'Delete'], root: '#edit' }), { code: 'NOT_FOUND' });
  const inner = '<button onclick="a.showModal()">Edit</button><dialog id="a"><button onclick="b.showModal()">Delete</button><dialog id="b"><button>Yes</button></dialog></dialog>';
  assert.deepEqual(ids(await read(inner, { press: ['Edit', 'Delete'] })), ['button:Yes'], 'one inside the other');

  // The page with the same two: a compare of each scope takes the same dialog as the read.
  const page = await browser.newPage();
  const { elements } = await read('<p>Delete it?</p><button>Yes</button>');
  const on = async (scope) => prototype.compare(scope, elements).then((r) => r.passed.length, (e) => e.code);
  const find = () => lib.modal.find({ page }, { inModal: true });
  await page.setContent(html.replace('<p>', '<x-ask><p>').replace('Yes</button>', 'Yes</button></x-ask>'));
  await page.getByRole('button', { name: 'Edit' }).click();
  assert.equal(await (await find()).getAttribute('id'), 'edit', 'control: the one that is open');
  await page.getByRole('button', { name: 'Delete' }).click();
  assert.deepEqual([await on(await find()), await on(page.locator('x-ask')), await on(page.locator('body')), await on(page.locator('#edit'))], [2, 2, 'NOT_FOUND', 'NOT_FOUND'], 'the dialog and a component in it, not the page or the one below');
  await page.setContent('<dialog id="out"><section role="dialog" aria-modal="true" id="in"><button>Yes</button></section></dialog><div role="dialog">Notes</div><script>document.querySelector("#out").showModal()</script>');
  assert.equal(await (await find()).getAttribute('id'), 'in', 'the one that it holds, as before');
});

test('compare refuses what a modal of Lightning covers, and takes what is in it, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const { elements } = await prototype.read(page.context().browser(), { path: folder(t)('go.html', '<button>Go</button>') });
  const on = async (html, scope = 'body') => { await page.setContent(html); return prototype.compare(typeof scope === 'string' ? page.locator(scope) : await scope(), elements).then((r) => r.passed.length, (e) => e.code); };
  const dialog = (attrs, style, inner = '<button>Go</button>') => `<section role="dialog" ${attrs} style="position:fixed;inset:${style}"><div id="in">${inner}</div></section>`;
  const html = (...args) => `<main><button>Go</button></main>${dialog(...args)}`;
  const modal = ['aria-modal="true"', '20% 30%'];
  assert.deepEqual([await on(html(...modal)), await on(html(...modal), 'main')], ['NOT_FOUND', 'NOT_FOUND']);
  assert.deepEqual([await on(html(...modal), '#in'), await on(html(...modal), () => lib.modal.find({ page }, { inModal: true }))], [1, 1], 'a component in the modal, and the modal');
  const own = (...args) => `<x-crew>${html(...args)}</x-crew>`;
  assert.deepEqual([await on(own(...modal), 'x-crew'), await on(own(...modal), 'main'), await on(own(...modal))], [1, 'NOT_FOUND', 'NOT_FOUND'], 'a component that holds the modal is compared whole, a part beside the modal and the page are not');
  const both = await prototype.read(page.context().browser(), { path: folder(t)('both.html', '<button>Crew</button><p>Ask</p>') });
  await page.setContent(own(...modal, 'Ask').replace('Go', 'Crew'));
  assert.equal((await prototype.compare(page.locator('x-crew'), both.elements)).passed.length, 2, 'what is in the modal and what is behind it');
  assert.equal(await on(html('', 'auto 0 0 70%', 'Notes')), 1, 'control: a utility panel beside the page covers nothing');
  assert.equal(await on(html('aria-modal="true" hidden', '20% 30%')), 1, 'control: a modal that does not show');
  assert.equal(await on(`<main><button>Go</button></main><dialog open>Note</dialog>`), 1, 'control: a dialog that is no modal');
  await page.setContent(`<iframe srcdoc="<button>Go</button>"></iframe>${dialog(...modal, 'Ask')}`);
  await page.frameLocator('iframe').getByRole('button').waitFor();
  assert.equal((await prototype.compare(page.frameLocator('iframe').locator('body'), elements)).passed.length, 1, 'what is in a frame is not told from here');
});

test('a dialog that the page hides from assistive tech has controls that are unread, not missing, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const write = folder(t);
  const at = (name, html) => ({ path: write(name, html), viewport: { width: 1000, height: 700 } });
  const hold = async (proto, hidden, scope = () => lib.modal.find({ page }, { inModal: true }), run = new Map()) => {
    await page.setContent(`<div class="viewport" ${hidden ? 'aria-hidden="true"' : ''}><div role="dialog" aria-label="New"><x-crew><h2>New crew</h2><p>Add a person</p><button>Save</button></x-crew></div></div>`);
    const out = await prototype.hold(run, page.context().browser(), await scope(), proto).catch((e) => ({ code: e.code, message: e.message, ...e.evidence }));
    return { ...out, noCheck: prototype.report(run)[0]?.noCheck?.ids };
  };
  const proto = at('new.html', '<h2>New crew</h2><p>Add a person</p><button>Save</button>');
  assert.deepEqual(await hold(proto, false), { compared: 3, passed: 3, noCheck: undefined }, 'control: one that is not hidden');
  const r = await hold(proto, true);
  assert.equal(r.notCompared, 1, 'the button, so the whole is not proved');
  assert.deepEqual([r.code, r.compared, r.passed, Object.entries(r.unread).map(([id, what]) => [id, Object.keys(what)]), r.told, r.noCheck], [undefined, 2, 2, [['heading:New crew', ['role']], ['button:Save', ['presence']]], undefined, ['button:Save']]);
  assert.match(r.unread['button:Save'].presence, /^<div class="viewport"> hides this part/);
  const inner = () => page.locator('x-crew');
  assert.deepEqual([await hold(proto, true, inner), (await hold(proto, false, inner)).passed], [r, 3], 'a component in that dialog is hidden with it');
  const gone = await hold(at('gone.html', '<p>Add a person</p><p>And a role</p><button>Save</button>'), true);
  assert.deepEqual([gone.code, gone.failed.map((x) => x.id)], ['PROTOTYPE_MISMATCH', ['text:And a role']], 'control: a text that is missing still fails');
  const none = await hold(at('save.html', '<button>Save</button>'), true);
  assert.deepEqual([none.code, /^NOT_FOUND: nothing was compared/.test(none.message), none.noCheck, Object.keys(none.unread), none.moreUnread], ['NOT_FOUND', true, ['button:Save'], ['button:Save'], undefined]);
  // A component that holds its own dialog in a part that is hidden.
  const own = at('own.html', '<p>Crew</p><button>Save</button>');
  const inside = async (html, attrs = 'aria-hidden="true"') => { await page.setContent(`<x-crew><p>Crew</p><div ${attrs}>${html}</div></x-crew>`); const r_ = await prototype.hold(new Map(), page.context().browser(), page.locator('x-crew'), own).catch((e) => ({ code: e.code, ...e.evidence })); return [r_.code, r_.passed, r_.notCompared]; };
  const dialog = '<section role="dialog" aria-modal="true"><button>Save</button></section>';
  assert.deepEqual([await inside(dialog), await inside(dialog, '')], [[undefined, 1, 1], [undefined, 2, undefined]]);
  assert.deepEqual(await inside('<button>Save</button></div></x-crew><div aria-hidden="true"><section role="dialog">Notes</section>'), ['PROTOTYPE_MISMATCH', 1, undefined], 'control: a dialog beside the component hides nothing of it');
  const many = await hold(at('many.html', Array.from({ length: 25 }, (_, k) => `<button>Go ${k}</button>`).join('')), true);
  assert.deepEqual([many.code, Object.keys(many.unread).length, many.moreUnread, Object.keys(many.unread['button:Go 0'])], ['NOT_FOUND', 10, 15, ['presence']]);
});

test('the end of a run lists of the whole file only what no compare read under any root, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const write = folder(t);
  // Two states side by side, each with a button of its own that looks like the other one once read alone.
  const file = (more = '') => write('beside.html', `<h1>Notes</h1><section id="many"><h2>Crew</h2><button>Add</button></section><section id="none"><h2>Nobody</h2><button>Add</button></section>${more}`);
  const at = { path: file(), viewport: { width: 1000, height: 700 } };
  await page.setContent('<h2>Crew</h2><button>Add</button>');
  const look = (run, args) => prototype.show(run, page.context().browser(), { ...at, ...args });
  const hold = (run, args) => prototype.hold(run, page.context().browser(), page.locator('body'), { ...at, ...args });
  const left = (run) => prototype.report(run).map((x) => [x.root, x.noCheck?.ids]);
  for (const first of [true, false]) {
    const run = new Map();
    if (first) await look(run);
    await hold(run, { root: '#many' });
    if (!first) await look(run);
    const all = [undefined, ['heading:Notes', 'heading:Nobody', 'button:Add #2']];
    assert.deepEqual(left(run), first ? [all, ['#many', undefined]] : [['#many', undefined], all], `the whole file ${first ? 'first' : 'last'}`);
    await look(run, { root: '#none' });
    assert.deepEqual(left(run).at(-1), ['#none', ['heading:Nobody', 'button:Add']], 'its own button, though it reads like the one that was compared');
    await hold(run, { ignore: [{ selector: '#none, h1', reason: 'another state' }] });
    assert.deepEqual(left(run).map(([, ids_]) => ids_), [undefined, undefined, undefined]);
  }
  const run = new Map();
  await hold(run, { root: '#many' });
  file('<p>New</p>');
  await look(run, { root: '#none' });
  assert.deepEqual(left(run).map(([root]) => root), ['#none'], 'what was compared was the file before');
});

test('the addresses a file asked for and the ids with no check are cut and counted, no org', { timeout: 30_000 }, async (t) => {
  const browser = (await localPage(t)).context().browser();
  const long = (k) => `${k} ${'word '.repeat(9)}`;
  const many = `${Array.from({ length: 150 }, (_, k) => `<p>${long(k)}</p>`).join('')}${Array.from({ length: 60 }, (_, k) => `<img src="${k}-${'x'.repeat(150)}.png">`).join('')}<button onclick="this.after('More')">Go</button>`;
  const write = folder(t);
  const [run, at] = [new Map(), { path: write('many.html', many), viewport: { width: 1000, height: 700 } }];
  const r = await prototype.show(run, browser, at);
  assert.deepEqual([r.count, r.ids.length + r.more, r.blocked.length, r.moreBlocked], [151, 151, 10, 50]);
  assert.ok(JSON.stringify(r).length < 12_000, `${JSON.stringify(r).length} characters`);
  await prototype.show(run, browser, { ...at, press: ['Go'] });
  const end = prototype.report(run);
  assert.deepEqual(end.map((x) => x.noCheck.ids.length + x.noCheck.more), [151, 152]);
  assert.ok(end.every((x) => x.noCheck.ids.length > 20) && JSON.stringify(end).length < 9_000, `${JSON.stringify(end).length} characters for the two states`);
  const lists = await prototype.show(run, browser, { path: write('lists.html', Array.from({ length: 12 }, (_, n) => `<ul>${Array.from({ length: 9 }, (_x, k) => `<li>${n} ${k}</li>`).join('')}</ul>`).join('')), viewport: at.viewport });
  assert.deepEqual([lists.rows.length, lists.moreRows], [10, 2]);
  const nested = await prototype.show(run, browser, { path: write('nested.html', Array.from({ length: 10 }, (_, n) => `${'<div>'.repeat(40)}<ul>${Array.from({ length: 9 }, (_x, k) => `<li>${n} ${k}</li>`).join('')}</ul>${'</div>'.repeat(40)}`).join('')), viewport: at.viewport });
  assert.deepEqual([nested.elements, nested.ids?.length, nested.rows.length + nested.moreRows, JSON.stringify(nested).length < 9_000], [undefined, 10, 10, true], `few elements, with ${JSON.stringify(nested).length} characters for their long lists`);
  // Long lists one in the other, so that each has a long selector, in six states: the lists take their part of the room too.
  const deep = Array.from({ length: 12 }, (_, n) => `${'<div>'.repeat(20)}<ul>${Array.from({ length: 9 }, (_x, k) => `<li>${n} ${k}</li>`).join('')}</ul>${'</div>'.repeat(20)}`).join('');
  const six = new Map();
  const names = ['A', 'B', 'C', 'D', 'E'];
  const file = write('deep.html', `${names.map((x) => `<button onclick="this.after('${x}!')">${x}</button>`).join('')}${Array.from({ length: 60 }, (_, k) => `<p>${long(k)}</p>`).join('')}${deep}`);
  for (const press of [undefined, ...names.map((x) => [x])]) await prototype.show(six, browser, { path: file, press, viewport: at.viewport });
  const told = prototype.report(six).map((x) => x.noCheck);
  assert.deepEqual([told.length, JSON.stringify(told).length < 9_000], [6, true], `${JSON.stringify(told).length} characters for the six states`);
  for (const x of told) assert.deepEqual([x.ids.length > 5, x.more > 50, x.rows.length > 0, x.rows.length + x.moreRows], [true, true, true, 12], JSON.stringify(x));
  const none = await prototype.show(run, browser, { path: write('none.html', many.slice(many.indexOf('<img'), many.indexOf('<button'))), viewport: at.viewport }).catch((e) => e);
  assert.deepEqual([none.code, none.evidence.blocked.length, none.evidence.moreBlocked], ['NOT_FOUND', 10, 50]);
});

test('a press that loads the file again leaves the state it brought, and the answer says so, no org', { timeout: 30_000 }, async (t) => {
  const { read } = await reader(t);
  const state = `<p id="s">Old</p><script>const go = () => { document.querySelector('#s').textContent = 'New'; };</script>`;
  for (const button of ['<form method="post"><button onclick="go()">Go</button></form>', '<form><button onclick="go()">Go</button></form>', '<a href="" onclick="go()">Go</a>', '<button onclick="go(); location.reload()">Go</button>']) {
    const r = await read(`${state}${button}`, { press: ['Go'] });
    assert.deepEqual([r.elements[0].id, r.blocked], ['text:New', [button.startsWith('<form>') ? '?' : 'the file itself, again']], button);
  }
});

test('a file is read in the charset it names, else as UTF-8, no org', { timeout: 30_000 }, async (t) => {
  const { read } = await reader(t);
  const label = async (meta, as) => (await read(Buffer.from(`${meta}<button>Équipage</button>`, as))).elements.at(-1).label;
  assert.deepEqual([await label('<meta charset="windows-1252">', 'latin1'), await label('<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">', 'latin1'), await label('<meta charset="utf-8">', 'utf8'), await label('', 'utf8'), await label('<meta name="description" content="No charset here">', 'utf8')], Array(5).fill('Équipage'));
  const long = `<!-- ${'note '.repeat(300)} -->`;
  for (const [name, meta, as] of [['after a long comment', `<head>${long}<meta charset="windows-1252"></head><body>`, 'latin1'], ['in a comment', '<!-- <meta charset="windows-1252"> -->', 'utf8'],
    ['in a script', '<script>const old = \'<meta charset="windows-1252">\';</script>', 'utf8'], ['in the body', `<head><title>Crew</title></head><body>${long}<meta charset="windows-1252">`, 'utf8'],
    // With neither a head nor a body tag, the head ends at the first tag that cannot stand in one.
    ['far down a file with no head', `<p>${'word '.repeat(300)}</p><meta charset="windows-1252">`, 'utf8'], ['in a frame far down', `<p>${'word '.repeat(300)}</p><iframe srcdoc="<meta charset=windows-1252>hi"></iframe>`, 'utf8'],
    ['in a frame at the start', '<iframe srcdoc="<meta charset=windows-1252>hi"></iframe>', 'utf8'], ['at the start of the body', '<!doctype html><body><meta charset=windows-1252>', 'latin1'],
    ['after a long style, with no head', `<title>Crew</title><style>/* ${'note '.repeat(300)} */</style><meta charset="windows-1252">`, 'latin1']]) assert.equal(await label(meta, as), 'Équipage', name);
  for (const [tag, as] of [['object', 'latin1'], ['noscript', 'latin1'], ['template', 'utf8'], ['svg', 'utf8']]) assert.equal(await label(`<!-- ${'note '.repeat(300)} --><${tag}></${tag}><meta charset="windows-1252">`, as), 'Équipage', `after ${tag}, where Chrome ${as === 'utf8' ? 'stops looking' : 'still looks'}`);
});

test('a file as it stands after a press, its animations at their end, no org', { timeout: 30_000 }, async (t) => {
  const { read } = await reader(t);
  const html = `<style>@keyframes out { to { opacity: 0 } } @keyframes in { from { opacity: 0 } }</style>
    <button onclick="this.insertAdjacentHTML('afterend', '<p style=\\'animation: out .2s 9s forwards\\'>Crew saved</p><p style=\\'animation: in .2s 9s both\\'>Next step</p><p style=\\'animation: out .9s forwards\\'>Old step</p>')">Save</button>`;
  assert.deepEqual(ids(await read(html, { press: ['Save'], text: 'Crew saved' })), ['button:Save', 'text:Crew saved', 'text:Next step'], 'a message that fades later is there, one that fades in is in, one that fades now is gone');
  const late = `<style>@keyframes in { to { opacity: 1; visibility: visible } } @keyframes out { to { opacity: 0 } } .in { opacity: 0; animation: in .2s 9s forwards } .out { animation: out .2s 9s forwards }</style>
    <p class="in">Card</p><p class="in" style="opacity:1;visibility:hidden">Hint</p><div class="in"><p class="out">Saved</p></div><p style="opacity:0">Never</p><p>Crew</p>`;
  assert.deepEqual(ids(await read(late)), ['text:Card', 'text:Hint', 'text:Saved', 'text:Crew'], 'hidden until its late start is in, also round one that fades out later');
  // One that fades out later and is hidden when the page is first looked at: a script shows it a moment after, or a press does.
  const out = '<style>@keyframes out { to { opacity: 0 } } .t { opacity: 0; animation: out .3s 9s forwards } .show { opacity: 1 } #p { visibility: hidden } #p .t { opacity: 1 }</style><p>Crew</p>';
  assert.deepEqual(ids(await read(`${out}<p class="t">Saved</p><script>setTimeout(() => document.querySelector('.t').classList.add('show'), 50);</script>`)), ['text:Crew', 'text:Saved']);
  assert.deepEqual(ids(await read(`${out}<button onclick="p.style.visibility = 'visible'">Open</button><div id="p"><p class="t">Saved</p></div>`, { press: ['Open'] })), ['text:Crew', 'button:Open', 'text:Saved']);
  assert.deepEqual(ids(await read(`${out}<p class="t">Saved</p>`)), ['text:Crew'], 'control: one that nothing shows');
  const turns = '<style>@keyframes blue { to { color: blue } } p { color: red; animation: blue .3s 9s forwards }</style><p>Crew</p>';
  assert.deepEqual([(await read(turns)).elements[0].style.color, (await read(turns.replace(' 9s', ''))).elements[0].style.color], ['rgb(255, 0, 0)', 'rgb(0, 0, 255)'], 'one that shows and turns blue later is as it is now');
});

test('the look that the file\'s own CSS sets on the element itself, no org', { timeout: 90_000 }, async (t) => {
  const { read, look } = await reader(t);
  const RED = { color: 'rgb(255, 0, 0)' };

  await t.test('set by a class, inline, by a variable, in a media query that holds', async () => {
    assert.deepEqual(await look('<style>.s{background:#fff3d6;color:#5c3b00;font-size:12px;border:1px solid #00f;border-radius:4px;width:5em;height:30px;box-sizing:border-box;display:inline-block}</style><span class="s">Here</span>'), {
      color: 'rgb(92, 59, 0)', fontSize: 12, backgroundColor: 'rgb(255, 243, 214)', borderColor: 'rgb(0, 0, 255)', borderRadius: 4, width: 60, height: 30 });
    assert.deepEqual(await look('<button style="color:red;border-bottom:2px solid blue">Here</button>'), { ...RED, borderBottomColor: 'rgb(0, 0, 255)' });
    assert.deepEqual(await look('<style>:root{--a:var(--b);--b:red;--w:50%;--h:40px} p{background:var(--a) none;color:var(--none, rgb(1, 2, 3));width:var(--w);height:var(--h);border-radius:var(--gone)}</style><p>Here</p>'), { color: 'rgb(1, 2, 3)', backgroundColor: 'rgb(255, 0, 0)', height: 40 });
    assert.deepEqual(await look('<style>@media (min-width:600px){p{color:red}} @media (min-width:6000px){p{font-size:40px}}</style><p>Here</p>'), RED);
  });

  await t.test('not one that is inherited, comes from *, or is no colour or length of its own', async () => {
    for (const css of ['div{color:red;font-size:30px}', '*{color:red;font-size:30px}', 'div *{color:red}', 'p{color:inherit;background:none;border:1px solid}', 'p{background:transparent;border:0 solid red}',
      'p{width:50%;height:calc(10vh + 2px);font-size:120%;border-radius:50%}', 'p{width:auto;font-size:large}', 'p{colour:red;/*color:red;*/}', 'p::before{color:red}']) {
      assert.equal(await look(`<style>${css}</style><div><p>Here</p></div>`), undefined, css);
    }
    assert.equal(await look('<style>span{width:50px}</style><span>Here</span>'), undefined, 'an inline box takes no width');
  });

  await t.test('the rule that wins is the one that tells', async () => {
    assert.equal(await look('<style>p{color:red;font-size:12px} *{color:blue!important} #p{font-size:2vw}</style><p id="p">Here</p>'), undefined);
    assert.deepEqual(await look('<style>p{color:red!important} #p{color:inherit}</style><p id="p">Here</p>'), RED);
  });

  await t.test('a text that shares its box tells its letters only, and one in several elements what holds them all', async () => {
    const shared = '<style>div{color:red;background:#eee;width:300px}</style><div>Here <button>Go</button></div>';
    assert.deepEqual(await look(shared), RED);
    assert.deepEqual(await look(shared.replace('<button>Go</button>', '')), { ...RED, backgroundColor: 'rgb(238, 238, 238)', width: 300 }, 'control: alone it tells the box too');
    assert.deepEqual(await look('<style>p{color:red} b{color:blue}</style><p>Are <b>we</b></p>', 'Are we'), RED);
    assert.deepEqual(await look('<style>b{color:red;border-radius:4px}</style><p><a href="#">Link</a> <b>Here</b> <i hidden>x</i></p>'), { ...RED, borderRadius: 4 }, 'the blank before it is not part of it');
    assert.deepEqual(ids(await read('<p><b>Two</b> <i>parts</i></p>')), ['text:Two parts']);
  });

  await t.test('a rule counts when it needs no hover or focus, also by :not() and in the rule that it is nested in', async () => {
    const color = async (css) => (await read(`<style>${css}</style><div><p>Here</p><button>Go</button></div>`, { press: ['Go'] })).elements[0].style?.color;
    for (const css of ['div:focus-within p{color:red}', 'div:focus-within{p{color:red}}', 'body{div:focus-within{p{color:red}}}', 'div:is(.zz, :focus-within){p{color:red}}']) assert.equal(await color(css), undefined, css);
    for (const css of ['p:not(:hover){color:red}', 'div:not(:is(.a, :hover)) p{color:red}', 'div:not(:hover){p{color:red}}', 'div, div:focus-within{p{color:red}}']) assert.equal(await color(css), RED.color, css);
  });

  await t.test('at rest: no hover or focus of the button pressed last, and past a transition', async () => {
    const html = '<style>button{color:red;background:#fff;transition:background 2s} button:hover{color:blue} button:focus{color:green} .on{background:#000} p{color:red;animation:blink 1s infinite} @keyframes blink{to{opacity:.5}}</style><button onclick="this.className=\'on\'">Here</button><p>Blinks</p>';
    const r = await read(html, { press: ['Here'] });
    assert.deepEqual(r.elements.map((e) => e.style), [{ backgroundColor: 'rgb(0, 0, 0)' }, RED]);
    assert.deepEqual((await read(html.replace('button:focus{color:green}', ''), { press: ['Here'] })).elements[0].style.color, 'rgb(255, 0, 0)');
  });
});

test('a file reaches no network and no local file, no org', { timeout: 90_000 }, async (t) => {
  const { browser, write } = await reader(t);
  const reached = { tcp: 0, udp: 0 };
  const tcp = net.createServer((c) => { reached.tcp += 1; c.on('error', () => {}); c.end('HTTP/1.1 200 OK\r\ncontent-length: 0\r\naccess-control-allow-origin: *\r\n\r\n'); });
  const udp = dgram.createSocket('udp4', () => { reached.udp += 1; });
  await new Promise((ok) => { tcp.listen(0, '127.0.0.1', ok); });
  await new Promise((ok) => { udp.bind(0, '127.0.0.1', ok); });
  t.after(() => { tcp.close(); udp.close(); });
  const [at, far] = [`127.0.0.1:${tcp.address().port}`, `http://127.0.0.1:${tcp.address().port}`];
  const secret = write('secret.js', 'document.querySelector("#out").textContent = "Secret read";');
  const file = write('asks.html', `<link rel="preconnect" href="${far}"><link rel="stylesheet" href="${far}/a.css"><link rel="stylesheet" href="b.css"><p id="out">Nothing read</p><img src="${far}/a.png"><iframe src="${far}/frame"></iframe>
    <iframe src="${pathToFileURL(secret)}"></iframe><script src="${pathToFileURL(secret)}"></script><script>
    const said = (e) => document.body.append(Object.assign(document.createElement('p'), { textContent: e }));
    const call = (w) => { const c = new w.RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udp.address().port}' }] }); c.createDataChannel('x'); c.createOffer().then((o) => c.setLocalDescription(o)); };
    const go = (run) => { try { run(); } catch (e) { /* the lock */ } };
    go(() => call(window));
    go(() => { const f = document.createElement('iframe'); document.body.append(f); call(f.contentWindow); });
    go(() => new WebSocket('ws://${at}/socket'));
    go(() => navigator.sendBeacon('${far}/beacon', document.cookie));
    go(() => window.open('${far}/window'));
    go(() => new Worker(URL.createObjectURL(new Blob(['fetch("${far}/worker"); new WebSocket("ws://${at}/worker-socket")']))));
    fetch('${far}/data').catch(() => said('No data'));
    fetch('${pathToFileURL(secret)}').then(() => said('Fetched'), () => said('No file'));
    setTimeout(() => { location.href = '${far}/away'; }, 100);
  </script>`);

  await t.test('control: in a page with no locks the same file reaches all three', async () => {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(file).href, { waitUntil: 'commit' });
    await page.getByText('Secret read').waitFor({ timeout: 5_000 });
    for (const end = Date.now() + 5_000; !(reached.tcp && reached.udp) && Date.now() < end;) await page.waitForTimeout(50);
    assert.ok(reached.tcp > 0 && reached.udp > 0, JSON.stringify(reached));
    await page.context().close();
  });

  await t.test('read from the tester, it reaches none, draws what it holds and names what it asked for', async () => {
    await new Promise((ok) => { setTimeout(ok, 500); });
    Object.assign(reached, { tcp: 0, udp: 0 });
    const r = await prototype.read(browser, { path: file });
    assert.deepEqual(reached, { tcp: 0, udp: 0 });
    assert.deepEqual(r.elements.map((e) => e.label).sort(), ['No data', 'No file', 'Nothing read'], 'the page that asked to leave stayed');
    for (const x of ['b.css', `${far}/a.css`, `${far}/a.png`, `${far}/data`, `${far}/away`]) assert.ok(r.blocked.includes(x), `${x} of ${r.blocked}`);
  });

  // Some frames run no init script, and no frame's script can be seen in the answer: what arrives tells.
  await t.test('nor from a frame of its own, sandboxed or not', async () => {
    const called = `<script>const c = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udp.address().port}' }] }); c.createDataChannel('x'); c.createOffer().then((o) => c.setLocalDescription(o)); window.c = c; fetch('${far}/frame-data', { mode: 'no-cors' }); new WebSocket('ws://${at}/frame-socket');</script>`;
    const frames = ['', 'allow-scripts', 'allow-same-origin', 'allow-scripts allow-same-origin'].flatMap((sandbox) => ["f.srcdoc = html", "f.src = 'data:text/html;base64,' + btoa(html)", "f.src = URL.createObjectURL(new Blob([html], { type: 'text/html' }))"]
      .map((fill) => [`${sandbox} ${fill}`, `<p>Here</p><script>const html = atob('${Buffer.from(called).toString('base64')}'); const f = document.createElement('iframe'); ${sandbox && `f.sandbox = '${sandbox}';`} ${fill}; document.body.append(f);</script>`]))
      .filter(([name]) => !name.startsWith('allow-same-origin ')); // it runs no script of its own
    frames.push(['called from outside', `<p>Here</p><script>const f = document.createElement('iframe'); f.sandbox = 'allow-same-origin'; document.body.append(f); const c = new f.contentWindow.RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udp.address().port}' }] }); c.createDataChannel('x'); c.createOffer().then((o) => c.setLocalDescription(o)); window.c = c;</script>`]);
    const arrived = async (run) => { const out = []; for (const [name, html] of frames) { Object.assign(reached, { tcp: 0, udp: 0 }); await run(write('frame.html', html)); if (reached.udp || reached.tcp) out.push(name); } return out; };
    assert.deepEqual(await arrived(async (at_) => {
      const page = await browser.newPage();
      await page.goto(pathToFileURL(at_).href);
      for (const until = Date.now() + 5_000; !reached.udp && Date.now() < until;) await page.waitForTimeout(20);
      await page.context().close();
    }), frames.map(([name]) => name), 'control: in a page with no locks each frame reaches the listener');
    assert.deepEqual(await arrived((at_) => prototype.read(browser, { path: at_ })), []);
  });

  await t.test('nor by WebRTC in a browser that takes no switch for it', async (x) => {
    const launch = chromium.launch;
    let given;
    chromium.launch = ({ args, ...options }) => { given = args; return launch.call(chromium, options); };
    x.after(() => { chromium.launch = launch; });
    const other = await launch.call(chromium, { channel: session.browserChannel() });
    x.after(() => other.close());
    Object.assign(reached, { tcp: 0, udp: 0 });
    await prototype.read(other, { path: file });
    assert.equal(reached.udp, 0);
    assert.deepEqual(given.map((a) => a.split('=')[0]), ['--webrtc-ip-handling-policy', '--force-webrtc-ip-handling-policy'], 'Chrome takes one name and its headless shell the other');
  });

  await t.test('it starts with no cookie of another page', async () => {
    const page = await browser.newPage();
    await page.context().addCookies([{ name: 'sid', value: 'x', domain: 'prototype.invalid', path: '/' }]);
    const r = await prototype.read(browser, { path: write('cookie.html', '<p id="c"></p><script>document.querySelector("#c").textContent = `Cookies: ${document.cookie || "none"}`;</script>') });
    assert.equal(r.elements[0].label, 'Cookies: none');
    await page.context().close();
  });
});

// The crew prototype, and the same screen built another way: other tags, SLDS-like rows, a toggle with its label on the left, labels above their boxes.
const CREW = fs.readFileSync(path.join(__dirname, 'prototype', 'crew.html'), 'utf8');
const swap = (html, ...pairs) => pairs.reduce((out, [from, to]) => { assert.equal(out.split(from).length, 2, `once in the page: ${from}`); return out.replace(from, () => to); }, html);
const BUILT = `<style>* { box-sizing: border-box } body { margin: 40px 0 0 300px; font: 13px sans-serif } .line { display: flex; gap: 8px; align-items: center } .far { justify-content: space-between } .status { padding: 2px 8px; border-radius: 4px; background: #fff3d6; color: #5c3b00; font-size: 12px }
  .list { height: 120px; overflow: auto } .real { position: absolute; opacity: 0; width: 1px } .mark { display: inline-block; width: 16px; height: 16px; border: 1px solid #777 } .track { display: block; width: 48px; height: 24px; border-radius: 24px; background: #777 }</style>
  <button>Back</button><article id="built"><header class="line"><h2>Crew for flight 418</h2><div><span class="status"><b style="font-weight:400">Draft</b></span></div></header>
  <div class="line far"><div class="line"><label for="f">Find crew</label><input id="f" value="Typed"></div><div class="line"><button>Export</button><button>Clear</button><button>Add crew</button></div></div>
  <div class="line"><span><input class="real" type="checkbox" id="i"><label for="i"><span class="mark"></span> Show inactive</label></span><label class="line"><span>Notify by email</span><input class="real" type="checkbox"><span class="track"></span></label></div>
  <div class="list"><p>No crew yet</p><p>Add a person or load the sample crew.</p></div><div class="line far"><p></p><div class="line"><button>Load sample crew</button><button disabled>Send plan</button></div></div></article>`;

test('compare: a page held to the prototype, no org', { timeout: 120_000 }, async (t) => {
  const page = await localPage(t);
  const write = folder(t);
  const readAt = (html, options) => prototype.read(page.context().browser(), { path: write('crew.html', html), ...options });
  const crew = await readAt(CREW, { root: '#screen' });
  const loaded = await readAt(CREW, { root: '#screen', press: ['Load sample crew'], text: 'Sample crew loaded' });
  const open = (html) => page.goto(pathToFileURL(write('built.html', html)).href); // not setContent, which keeps the last page's script names
  const against = async (html, elements = crew.elements, options = {}, root = '#screen') => { if (html) { await page.mouse.move(0, 0); await open(html); } return prototype.compare(page.locator(root), elements, options); };
  const failed = async (...args) => { try { await against(...args); } catch (e) { assert.equal(e.code, 'PROTOTYPE_MISMATCH', e.stack); return e.evidence.failed; } return []; };
  const local = async (html, built, options) => against(built, (await readAt(html)).elements, options, 'body');
  const localFailed = async (html, built, options) => failed(built, (await readAt(html)).elements, options, 'body');
  const all = crew.elements.map((e) => e.id);
  const show = async (html) => { await open(html); await page.getByRole('button', { name: 'Load sample crew' }).click(); await page.getByText('Sample crew loaded').waitFor(); };

  await t.test('the same page passes, each element of it, and so does one moved as a whole', async () => {
    assert.ok(all.length >= 15);
    assert.deepEqual(await against(CREW), { passed: all });
    assert.deepEqual(await against(swap(CREW, ['<main id="screen">', '<main id="screen" style="position:absolute;left:333px;top:777px;width:900px">'])), { passed: all });
    await show(CREW);
    assert.deepEqual(await against(null, loaded.elements), { passed: loaded.elements.map((e) => e.id) });
  });

  await t.test('one difference fails on its element only', async () => {
    const EXPORT = '      <button type="button" id="export">Export</button>\n';
    const ADD = '      <button type="button" id="add">Add crew</button>\n';
    const look = (from, to) => [CREW.match(/\.crew-status \{.*\}/)[0], CREW.match(/\.crew-status \{.*\}/)[0].replace(from, to)];
    for (const [pairs, expected] of [
      [[['<p>No crew yet</p>', '']], { id: 'text:No crew yet', presence: { expected: 'shown', page: 'not shown' } }],
      [[[EXPORT, EXPORT.replace('">', '" style="visibility:hidden">')]], { id: 'button:Export', presence: { expected: 'shown', page: 'not shown' } }],
      [[['>Export<', '>Export all<']], { id: 'button:Export', label: { expected: 'Export', page: 'Export all' } }],
      [[['id="send" disabled', 'id="send"']], { id: 'button:Send plan', state: { expected: { disabled: true }, page: { disabled: false } } }],
      [[['id="inactive"', 'id="inactive" checked']], { id: 'checkbox:Show inactive', state: { expected: { checked: false }, page: { checked: true } } }],
      [[[EXPORT, ''], [ADD, ADD + EXPORT]], { id: 'button:Export', position: { expected: ['leftOf button:Clear'], page: ['rightOf button:Add crew', 'below text:Draft'] } }],
      [[look('#fff3d6', '#e3f3ff')], { id: 'text:Draft', style: { expected: { backgroundColor: 'rgb(255, 243, 214)' }, page: { backgroundColor: 'rgb(227, 243, 255)' } } }],
      [[look('#5c3b00', '#5c3b01')], { id: 'text:Draft', style: { expected: { color: 'rgb(92, 59, 0)' }, page: { color: 'rgb(92, 59, 1)' } } }],
      [[look('background: #fff3d6;', '')], { id: 'text:Draft', style: { expected: { backgroundColor: 'rgb(255, 243, 214)' }, page: { backgroundColor: 'none' } } }],
      [[look('12px', '13px')], { id: 'text:Draft', style: { expected: { fontSize: 12 }, page: { fontSize: 13 } } }],
      [[look('12px', '14px')], { id: 'text:Draft', style: { expected: { fontSize: 12 }, page: { fontSize: 14 } } }],
      [[look('4px', '0')], { id: 'text:Draft', style: { expected: { borderRadius: 4 }, page: { borderRadius: 0 } } }],
      [[[EXPORT, ''], ['</main>', '<button>Other</button></main>']], { id: 'button:Export', presence: { expected: 'shown', page: 'not shown' } }],
    ]) assert.deepEqual(await failed(swap(CREW, ...pairs)), [expected], JSON.stringify(pairs));
  });

  await t.test('a renamed element is held against the one in its place, and one that is gone against none', async () => {
    const TITLE = '<h2 class="crew-title">Crew for flight 418</h2>';
    const around = ['<main id="screen">', '<h1>Sales</h1><nav><a href="#">Home</a> <a href="#">Accounts</a></nav><main id="screen">'];
    const named = async (html, built, options) => (await localFailed(html, built, options)).map((e) => [e.id, e.label?.page ?? e.presence?.page]);
    assert.deepEqual(await failed(swap(CREW, around, [TITLE, TITLE.replace('418', '419')]), crew.elements, {}, 'body'), [{ id: 'heading:Crew for flight 418', label: { expected: 'Crew for flight 418', page: 'Crew for flight 419' } }]);
    assert.deepEqual(await failed(swap(CREW, around, [TITLE, '']), crew.elements, {}, 'body'), [{ id: 'heading:Crew for flight 418', presence: { expected: 'shown', page: 'not shown' } }]);

    const row = '<p>Top</p>One <button>Export</button> Two';
    assert.deepEqual(await named(row, '<p>Top</p>One <button>Download</button> Two <button>Export all</button>'), [['button:Export', 'Download']], 'more neighbours count before the label');
    assert.deepEqual(await named('<p>Top</p><button>Export</button>', '<p>Top</p><button>Print</button> <button>Export all</button>'), [['button:Export', 'Export all']], 'then the label most alike');
    assert.deepEqual(await named('<p>Top</p><button>Export</button> <button>Clear</button> <button>Add</button>', '<p>Top</p><button>Clear all</button> <button>Add</button>'), [['button:Export', 'not shown'], ['button:Clear', 'Clear all']], 'one of the page stands for one');

    const ignore = [{ ids: ['text:Ada'], reason: 'a name' }];
    assert.deepEqual(await named('<p>Top</p><p>Ada</p><button>Save</button>', '<p>Top</p><p>Ada</p><button>Store</button>', { ignore }), [['button:Save', 'Store']], 'what is ignored stands between nothing');
    assert.deepEqual(await named('<p>Top</p><button>Save</button><p>Ada</p>', '<button>Store</button><p>Ada</p><p>Top</p>', { ignore }), [['button:Save', 'not shown']], 'and is no neighbour');
  });

  await t.test('one that moved to another row is the one that fails, not its neighbours', async () => {
    const CLEAR = '      <button type="button" id="clear">Clear</button>\n';
    const r = await failed(swap(CREW, [CLEAR, ''], ['<p id="count"></p>', `<p id="count"></p>${CLEAR}`]));
    assert.deepEqual(r.map((e) => [e.id, Object.keys(e), e.position.expected]), [['button:Clear', ['id', 'position'], ['rightOf button:Export', 'leftOf button:Add crew', 'above button:Send plan']]]);
  });

  await t.test('a label on another side of its control does not count against the two', async () => {
    const html = '<style>div{display:flex;gap:8px}</style><div><button>Go</button><label for="f">Find</label><input id="f"></div>';
    const above = '<div style="display:block"><label for="f">Find</label><br><input id="f"></div>';
    assert.deepEqual(Object.keys((await local(html, html.replace('<label for="f">Find</label><input id="f">', above))).told), ['textbox:Find'], 'control: that alone is no failure');
    const moved = html.replace('<button>Go</button><label for="f">Find</label><input id="f"></div>', `${above}</div><button>Go</button>`);
    assert.deepEqual((await localFailed(html, moved)).map((e) => [e.id, e.position.expected]), [['button:Go', ['leftOf text:Find']]]);
  });

  await t.test('the error names each element, what was expected and what the page has, and keeps the rest', async () => {
    const e = await against(swap(CREW, ['>Export<', '>Export all<'], ['id="send" disabled', 'id="send"'])).catch((x) => x);
    assert.match(e.message, /^PROTOTYPE_MISMATCH: 2 of 15 elements differ from the prototype: button:Export \(label "Export all", not "Export"\), button:Send plan \(state \{"disabled":false\}, not \{"disabled":true\}\)$/);
    assert.deepEqual(e.evidence.passed, all.filter((id) => !/Export|Send/.test(id)));
    await assert.rejects(local('<p>A</p><p>B</p><p>C</p><p>D</p><p>E</p><p>F</p>', '<i></i>'), /text:E \(not shown\) and 1 more$/);
  });

  await t.test('the same screen built another way passes: what a box holds is no difference, and another role or side of a label is told', async () => {
    const r = await against(BUILT, crew.elements, {}, '#built');
    assert.deepEqual(r, { passed: all, told: { 'switch:Notify by email': { role: 'checkbox' }, 'text:Notify by email': { position: 'leftOf switch:Notify by email, its label or control, not rightOf' } } });
    const form = await readAt(CREW, { root: '#form', press: ['Add crew'] });
    const stacked = '<div id="built" style="display:flex;flex-wrap:wrap;width:400px"><div style="width:50%"><label for="n">Name</label><br><input id="n" required></div><div style="width:50%"><label for="r">Role</label><br><input id="r"></div><div><button>Cancel</button> <button>Save</button></div></div>';
    assert.deepEqual(Object.keys((await against(stacked, form.elements, {}, '#built')).told), ['textbox:Name', 'textbox:Role']);
    assert.deepEqual((await failed(stacked.replace('flex-wrap:wrap', 'flex-wrap:wrap;flex-direction:row-reverse'), form.elements, {}, '#built')).length > 0, true, 'control: the boxes still have their order');
  });

  await t.test('a page with other data passes once the data is ignored', async () => {
    const other = swap(CREW, ["'Ada', 'Ben'", "'Zoe', 'Yan', 'Xena', 'Will'"], ["['Captain', 'First officer', 'Purser', 'Flight attendant']", "['Pilot', 'Name', 'Role']"]);
    await show(other);
    const first = loaded.elements.findIndex((e) => e.label === 'Ada Park');
    const data = loaded.elements.slice(first, first + 120).map((e) => e.id);
    const ignore = [{ ids: data, reason: 'sample rows' }, { ids: ['text:60 crew'], reason: 'a count of them' }];
    assert.ok((await failed(null, loaded.elements)).length > 20, 'control: without it the rows fail');
    const ignored = await local('<p>Ada</p><p>Crew</p>', '<p>Crew</p><p>Ada</p>', { ignore: [{ ids: ['text:Ada'], reason: 'a name' }] });
    assert.deepEqual(ignored.passed, ['text:Crew'], 'nothing is placed by what is ignored');
    await show(other);
    const r = await against(null, loaded.elements, { ignore });
    assert.deepEqual([r.passed.length, r.ignored['text:60 crew'], Object.keys(r.ignored).length], [loaded.elements.length - 121, 'a count of them', 121]);
  });

  await t.test('only compares some now, each still held to where the others stand', async () => {
    assert.deepEqual(await against(CREW, crew.elements, { only: ['button:Add crew'] }), { passed: ['button:Add crew'] });
    const gone = swap(CREW, ['<p>No crew yet</p>', '']);
    assert.deepEqual(await against(gone, crew.elements, { only: ['button:Add crew'] }), { passed: ['button:Add crew'] });
    const ADD = '      <button type="button" id="add">Add crew</button>\n';
    const r = await failed(swap(CREW, [ADD, ''], ['<p id="count"></p>', `<p id="count"></p>${ADD}`]), crew.elements, { only: ['button:Add crew'] });
    assert.deepEqual(r.map((e) => [e.id, Object.keys(e)]), [['button:Add crew', ['id', 'position']]]);
    const EXPORT = '      <button type="button" id="export">Export</button>\n';
    const other = await failed(swap(CREW, [EXPORT, ''], [ADD, ADD + EXPORT]), crew.elements, { only: ['button:Clear'] });
    assert.deepEqual(other.map((e) => [e.id, e.position.expected]), [['button:Clear', ['rightOf button:Export']]], 'it stands elsewhere to one that is not asked');
  });

  await t.test('an id that is not there, no reason, one both named and ignored, and nothing left are refused', async () => {
    for (const [options, said] of [[{ only: ['button:No'] }, /no element button:No/], [{ ignore: [{ ids: ['button:No'], reason: 'x' }] }, /no element button:No/], [{ ignore: [{ ids: ['button:Export'] }] }, /a reason/], [{ ignore: [{ ids: ['button:Export'], reason: ' ' }] }, /a reason/],
      [{ only: ['button:Export', 'button:Clear'], ignore: [{ ids: ['button:Export'], reason: 'x' }] }, /leaves out: button:Export/], [{ only: [] }, /no element is left/], [{ ignore: [{ ids: all, reason: 'x' }] }, /no element is left/]]) {
      await assert.rejects(against(null, crew.elements, options), (e) => e.code === 'BAD_ARGS' && said.test(e.message), JSON.stringify(options));
    }
  });

  await t.test('several of one label pair up in order, and with one gone the others keep their place', async () => {
    const html = '<div><b>One</b> <button>Go</button></div><div><b>Two</b> <button disabled>Go</button></div><div><b>Three</b> <button>Go</button></div>';
    assert.deepEqual(await localFailed(html, html), []);
    assert.deepEqual((await localFailed(html, html.replace(' disabled', ''))).map((e) => e.id), ['button:Go #2']);
    assert.deepEqual(await localFailed(html, html.replace(' <button>Go</button>', '')), [{ id: 'button:Go', presence: { expected: 'shown', page: 'not shown' } }]);
    assert.deepEqual((await local(html, `<button>Go</button>${html}`)).told, Object.fromEntries(['button:Go', 'button:Go #2', 'button:Go #3'].map((id) => [id, { count: 4 }])));
    const two = await localFailed('<div>One <button>Go</button></div><div><button>Go</button></div>', '<div><button>Go</button></div><div><button>Go</button></div><div>One <button>Go</button></div>');
    assert.ok(two.length && two.every((e) => !e.presence), 'both are on the page, wherever they stand');
    const first = await localFailed('<button>Go</button><p>One <button>Go</button></p>', '<p>One <button>Go</button></p><p><button>Go</button></p><p><button>Go</button></p>');
    assert.deepEqual(first.map((e) => e.id), ['button:Go'], 'the one beside its neighbour is not the one that moved');
  });

  await t.test('what is ignored, or not asked now, takes no element that a checked one needs', async () => {
    const rows = '<p>Ada <button>Edit</button></p><p>Ben <button>Edit</button></p><p>Cy <button>Edit</button></p>';
    const ignore = [{ ids: ['button:Edit', 'button:Edit #2', 'button:Edit #3', 'text:Ada', 'text:Ben', 'text:Cy'], reason: 'sample rows' }];
    const gone = [{ id: 'button:Edit #4', presence: { expected: 'shown', page: 'not shown' } }];
    const only = ['button:Edit #4'];
    assert.deepEqual((await local(`${rows}<button>Edit</button>`, '<button>Edit</button>', { ignore })).passed, only);
    assert.deepEqual((await local(`${rows}<button>Edit</button>`, '<button>Edit</button>', { only })).passed, only);
    assert.deepEqual(await localFailed(`${rows}<button>Edit</button>`, '<p>Ada</p>', { ignore }), gone, 'control: one that the page does not show');

    const two = '<p>Crew</p><h2>Crew</h2>';
    for (const options of [{ ignore: [{ ids: ['text:Crew'], reason: 'sample' }] }, { only: ['heading:Crew'] }]) {
      assert.deepEqual(await local(two, '<p>Crew</p>', options).then(({ passed, told }) => [passed, told]), [['heading:Crew'], { 'heading:Crew': { role: 'text' } }]);
    }
    assert.deepEqual(await localFailed('<p>Save</p><button>Save</button>', '<p>Save</p>', { ignore: [{ ids: ['text:Save'], reason: 'a note' }] }), [{ id: 'button:Save', presence: { expected: 'shown', page: 'not shown' } }], 'but no text for a control');

    // Fewer rows than the prototype, and no neighbour to tell the buttons apart: the checked one is still the last.
    const off = rows.replaceAll('<button>', '<button disabled>');
    assert.deepEqual((await local(`${off}<button>Edit</button>`, '<p>Zoe <button disabled>Edit</button></p><button>Edit</button>', { ignore })).passed, only);
  });

  await t.test('a text is no control, and a control may be another one', async () => {
    assert.deepEqual(await localFailed('<button>Save</button>', '<p>Save</p>'), [{ id: 'button:Save', presence: { expected: 'shown', page: 'not shown' } }]);
    assert.deepEqual((await local('<button>Save</button><p>Ada</p>', '<a href="#">Save</a><p><a href="#">Ada</a></p>')).told, { 'button:Save': { role: 'link' }, 'text:Ada': { role: 'link' } });
  });

  await t.test('what a list has chosen is data, and a state the page does not give is not compared', async () => {
    const list = '<div role="listbox" aria-label="Rank"><div role="option" aria-selected="true">Captain</div><div role="option" aria-selected="false">Purser</div></div>';
    assert.deepEqual((await readAt(list)).elements.find((e) => e.label === 'Captain').state, { disabled: false, selected: true }, 'control: the read has it');
    assert.deepEqual(await localFailed(list, list.replace('"true"', '"x"').replace('"false"', '"true"').replace('"x"', '"false"')), []);
    assert.deepEqual(await localFailed(list.replaceAll('option', 'tab').replace('listbox', 'tablist'), list.replaceAll('option', 'tab').replace('listbox', 'tablist').replace('"true"', '"false"')), [{ id: 'tab:Captain', state: { expected: { selected: true }, page: { selected: false } } }]);
    assert.deepEqual((await local('<input aria-label="Rank" required>', '<select aria-label="Rank" required></select>')).unread, { 'textbox:Rank': { state: 'required, readonly' } });
  });

  await t.test('a row scrolled down a list is still in the list, and in no row with what is beside it', async () => {
    const rows = '<p>One</p><p>Two</p><p>Three</p>';
    const html = `<div>${rows}</div><button>Under</button>`;
    const scrolls = html.replace('<div>', '<div style="height:40px;overflow:auto">');
    assert.deepEqual(await localFailed(html, scrolls), []);
    assert.deepEqual(await localFailed(scrolls, scrolls), []);
    assert.deepEqual((await localFailed(html, scrolls.replace('<p>Two</p><p>Three</p>', '<p>Three</p><p>Two</p>'))).length, 1, 'control: in the list its rows keep their order');
    const beside = '<div style="display:flex;align-items:end"><div>One<br>Two</div><button>Beside</button></div>';
    assert.deepEqual((await local(beside, beside.replace('<div>', '<div style="height:12px;overflow:auto;line-height:20px">'))).unread, { 'button:Beside': { position: 'rightOf text:Two: one of the two is scrolled out of view' } });
    const down = await readAt(`${beside.replace('One<br>Two', 'Above<br>I').replace('<div>', '<div id="d" style="height:12px;overflow:auto;line-height:20px">')}<script>document.querySelector('#d').scrollTop = 99;</script>`);
    assert.equal(down.elements.find((e) => e.label === 'Beside').rightOf, 'text:I', 'not the line above what shows, though it ends nearer');
  });

  await t.test('the look: what the page cannot give is unread, what is not there fails, a pill is a pill', async () => {
    const LOOK = '<style>.s{box-sizing:border-box;display:inline-block;background:#abcdef;border:1px solid #123456;border-radius:999px;width:100px;height:20px}</style>';
    const html = `${LOOK}<span class="s">Here</span>`;
    const style = async (built) => { const [e] = await localFailed(html, built); return e?.style.page; };
    const unread = async (built) => { const e = await against(built, (await readAt(html)).elements, {}, 'body').catch((x) => x.evidence); return e.unread?.['text:Here']?.style; };
    assert.equal(await style(html.replace('999px', '50px').replace('#abcdef', 'color(srgb 0.6706 0.8039 0.9373)').replace('20px', '20.9px')), undefined);
    assert.equal(await style('<div style="background:#abcdef;border:1px solid #123456;border-radius:10px;box-sizing:border-box;width:100px;height:20px"><b>Here</b></div>'), undefined, 'painted by the element round it');
    assert.deepEqual(await style('<div style="background:#abcdef"><p>More</p><b>Here</b></div>'), { backgroundColor: 'none', borderColor: 'none', borderRadius: 0, width: (await page.locator('b').boundingBox()).width.toFixed(1) * 1, height: Math.round((await page.locator('b').boundingBox()).height * 10) / 10 }, 'but not by one that holds more');
    assert.equal((await style('<div style="background:#abcdef"><b>Here</b><input></div>')).backgroundColor, 'none', 'nor by one that holds a box');
    assert.deepEqual(await style(html.replace('1px solid #123456', '0')), { borderColor: 'none' });
    const wide = '<p style="width:200px;height:60px;border-radius:10px">Here</p>';
    assert.deepEqual(await localFailed(wide, wide.replace('10px"', '5%"')), []);
    assert.deepEqual(await style(html.replace('999px', '999px 0 0 0')), { borderRadius: '10 0 0 0' });
    assert.deepEqual(await unread(html.replace('background:#abcdef', 'background:linear-gradient(red,blue)')), { backgroundColor: 'the page paints an image or a gradient there' });
    assert.deepEqual(Object.keys(await unread(html.replace('Here', 'Here<button>Go</button>'))), ['borderColor', 'borderRadius', 'width', 'height']);
    const box = '<style>input{width:20px;height:20px}</style><label><input type="checkbox"> On</label>';
    assert.deepEqual((await local(box, '<label><input type="checkbox" style="opacity:0;position:absolute;width:0"><span style="display:inline-block;width:16px;height:16px;border:1px solid"></span> On</label>')).unread, { 'checkbox:On': { style: 'the page draws it with another element' } });
  });

  await t.test('a font size has no tolerance but its rounding, a width has 1 px', async () => {
    const html = '<p style="font-size:13.33px;width:200px">Here</p>';
    assert.deepEqual(await localFailed(html, html.replace('200px', '200.9px').replace('13.33px', '13.36px')), []);
    assert.deepEqual((await localFailed(html, html.replace('13.33px', '13.6px')))[0].style, { expected: { fontSize: 13.3 }, page: { fontSize: 13.6 } });
  });

  await t.test('a look that the focus may have changed is unread, one under the mouse is read at rest, and one on its way fails and says so', async () => {
    const html = '<style>button{color:#111111} button:hover{color:#222222}</style><button>Go</button>';
    const look = async (css, act = () => {}) => {
      const [e] = (await readAt(html)).elements;
      await page.mouse.move(600, 600);
      await open(html.replace('button:hover{color:#222222}', css));
      await act();
      const r = await prototype.compare(page.locator('body'), [e]).catch((x) => x.evidence);
      return r.failed?.[0].style.during ?? (r.failed ? 'fails' : r.unread?.[e.id].style ?? 'passes');
    };
    const go = page.getByRole('button');
    const focus = { color: 'rgb(34, 34, 34) now, but it has the focus: sf_press Tab to move the focus, then compare again' };
    assert.equal(await look('button:hover{color:#222222}', () => go.hover()), 'passes');
    assert.equal(await look('button:hover{color:#222222} button{transition:color .3s}', () => go.hover().then(() => page.waitForTimeout(400))), 'passes', 'past its transition');
    assert.deepEqual(await look('button:focus{color:#222222}', () => go.focus()), focus);
    assert.deepEqual(await look('button:is(:hover,:focus){color:#222222}', () => go.click()), focus, 'just clicked: only the focus is left');
    assert.equal(await look('button:focus{color:#111111}', () => go.focus()), 'passes', 'no difference, so nothing is unread');
    assert.equal(await look('button{animation:x 60s} @keyframes x{from,to{color:#222222}}'), 'an animation');
    assert.equal(await look('button{color:#222222}'), 'fails');
    // The known limits: a look that only the focus makes right, and a rule of an element round the one with the focus or round what is compared.
    assert.equal(await look('button{color:#222222} button:focus{color:#111111}', () => go.focus()), 'passes');
    const ada = (await readAt('<style>p{color:#111111}</style><p>Ada</p>')).elements;
    for (const [css, act] of [['section:focus-within p', () => go.focus()], ['section:hover p', () => page.getByText('Beside').hover()]]) {
      await open(`<style>p{color:#111111} ${css}{color:#222222}</style><section><main><p>Ada</p></main><button>Go</button><b>Beside</b></section>`);
      await act();
      await assert.rejects(prototype.compare(page.locator('main'), ada), { code: 'PROTOTYPE_MISMATCH' }, css);
    }
    const label = (await readAt('<style>label{color:#111111}</style><label><input type="checkbox"> Active</label>')).elements;
    await open('<label style="color:#222222"><input type="checkbox"> Active</label>');
    await page.getByRole('checkbox').focus();
    assert.deepEqual(await prototype.compare(page.locator('body'), label).then((r) => [r.passed, r.notCompared]), [['checkbox:Active'], 1], 'a text that stands in a control');
  });

  await t.test('what the mouse gives is no look of the page: each part is read at rest, for a match and for a difference', async () => {
    const row = '<table><tr><td>Ada</td><td>Crew <button>Edit</button></td><td><i style="display:block;width:20px;height:20px"></i></td></tr></table><p>Far</p>';
    const base = 'td{color:#111111;background:#eeeeee} button,p{color:#111111}';
    const { elements } = await readAt(`<style>${base}</style>${row}`);
    const ada = () => page.getByText('Ada').hover();
    const failed_ = async (css, act = ada, built = row, its = elements) => {
      await page.mouse.move(600, 600);
      await open(`<style>${css}</style>${built}`);
      await act();
      const r = await prototype.compare(page.locator('body'), its).catch((x) => { assert.equal(x.code, 'PROTOTYPE_MISMATCH', x.stack); return x.evidence; });
      assert.equal(r.notCompared, undefined, 'nothing is left open for the mouse');
      return (r.failed ?? []).map((x) => [x.id, Object.keys(x.style.page)]);
    };
    const ADA = [['text:Ada', ['backgroundColor']]]; // Crew shares its box with a button, so its background is not compared
    for (const [name, css] of Object.entries({
      'no rule for the mouse': '', 'the row': 'tr:hover td{background:#f3f3f3}', 'a nested rule': 'tr:not(.a,.b):hover{td{background:#f3f3f3}}', 'a variable': 'tr{--b:#eeeeee} tr:hover{--b:#f3f3f3} td{background:var(--b) none}', 'a transition': 'td{transition:background .3s} tr:hover td{background:#f3f3f3}',
    })) assert.deepEqual(await failed_(`${base} ${css}`), [], name);
    assert.deepEqual(await failed_(`${base} tr:is(:hover,.selected) td{background:#f3f3f3}`, () => page.mouse.move(600, 600), row.replace('<tr>', '<tr class="selected">')), ADA, 'a selected row, the mouse elsewhere');
    assert.deepEqual(await failed_(`${base} tr:is(:hover,.selected) td{background:#f3f3f3}`, ada, row.replace('<tr>', '<tr class="selected">')), ADA, 'and with the mouse on it');
    assert.deepEqual(await failed_('td{color:#111111;background:#ffffff} tr:hover td{background:#eeeeee} button,p{color:#111111}'), ADA, 'wrong at rest, right under the mouse');
    assert.deepEqual(await failed_('td{color:#111111;background:#ffffff} tr:hover td{background:#eeeeee} button,p{color:#111111}', () => page.locator('i').hover()), ADA, 'the mouse on a part of the row that no check is for');
    const onEnter = `${row}<style>.on td{background:#f3f3f3}</style><script>const r = document.querySelector('tr'); r.onmouseenter = () => r.classList.add('on'); r.onmouseleave = () => r.classList.remove('on');</script>`;
    assert.deepEqual(await failed_(base, async () => { await ada(); assert.equal(await page.locator('tr.on').count(), 1, 'control: the class is there'); }, onEnter), [], 'a class that a script adds');

    const card = '<p>Card</p>';
    for (const [name, css, hover] of [['a transform', 'p{width:200px}', 'transform:scale(1.1)'], ['a padding', 'p{width:200px}', 'padding:0 8px'], ['currentcolor', 'p{color:#111111;border:1px solid #111111}', 'color:#222222;border-color:currentcolor']]) {
      const its = (await readAt(`<style>${css}</style>${card}`)).elements;
      assert.deepEqual(await failed_(`${css} p:hover{${hover}}`, () => page.locator('p').hover(), card, its), [], name);
      assert.equal((await failed_(`${css} p{${hover}}`, () => {}, card, its)).length, 1, `control: ${name} that stays fails`);
    }
    const slotted = '<x-card>Here</x-card><script>document.querySelector("x-card").attachShadow({ mode: "open" }).innerHTML = "<slot></slot>";</script>';
    const bare = (await readAt('<style>body{color:#111111}</style>Here')).elements;
    assert.deepEqual(await failed_('x-card{display:block;color:#222222} x-card:hover{color:#111111}', () => page.locator('x-card').hover({ position: { x: 5, y: 8 } }), slotted, bare), [['text:Here', ['color']]], 'a text in a slot, which has no box');
    assert.deepEqual(await failed_('body{color:#ff0000}', () => page.mouse.move(310, 45), 'Here', bare), [['text:Here', ['color']]], 'a text right in body');

    // A panel that shows only under the mouse, hidden or taken away without it, is compared as it is under it.
    const tip = (await readAt('<style>b{color:#111111}</style><p>Crew</p><b>Tip</b>')).elements;
    const gone = `<div><p>Crew</p></div><script>const d = document.querySelector('div'); d.onmouseenter = () => d.insertAdjacentHTML('beforeend', '<b>Tip</b>'); d.onmouseleave = () => d.querySelector('b').remove();</script>`;
    for (const [name, css, built] of [['hidden', 'b{visibility:hidden} div:hover b{visibility:visible}', '<div><p>Crew</p><b>Tip</b></div>'], ['faded', 'b{opacity:0} div:hover b{opacity:1}', '<div><p>Crew</p><b>Tip</b></div>'], ['taken away', '', gone]]) {
      const crew_ = () => page.getByText('Crew').hover();
      assert.deepEqual(await failed_(`${css} b{color:#111111}`, crew_, built, tip), [], name);
      assert.deepEqual(await failed_(`${css} b{color:#222222}`, crew_, built, tip), [['text:Tip', ['color']]], `${name}, in a wrong colour`);
    }
  });

  await t.test('the mouse is back where it was after a compare, also one that fails, and stays when it is not on what is compared', async () => {
    const html = '<style>button{color:#111111}</style><main><button>Go</button></main><p style="margin-top:80px">Far</p>';
    const { elements } = await readAt(html, { root: 'main' });
    const track = '<script>window.out = 0; document.addEventListener("mouseout", () => { window.out += 1; });</script>';
    const on = async (built, over, scope = page) => {
      await page.mouse.move(600, 600);
      await open(`${built}${track}`);
      if (scope !== page) await scope.locator('main').waitFor();
      await scope.locator(over).hover();
      await page.evaluate(() => { window.out = 0; });
      const code = await prototype.compare(scope.locator('main'), elements).then(() => 'passes', (e) => e.code);
      return [code, await page.evaluate(() => window.out > 0), await scope.locator(over).evaluate((n) => n.matches(':is(:hover)'))];
    };
    assert.deepEqual(await on(html, 'button'), ['passes', true, true]);
    assert.deepEqual(await on(html.replace('#111111', '#222222'), 'button'), ['PROTOTYPE_MISMATCH', true, true]);
    assert.deepEqual(await on(html, 'p'), ['passes', false, true], 'the mouse beside what is compared');
    assert.deepEqual(await on(html.replace('#111111', '#222222'), 'p'), ['PROTOTYPE_MISMATCH', false, true]);
    const slotted = html.replace('<button>', '<x-card><button>').replace('</button>', '</button></x-card>') + '<style>x-card{display:block;width:500px}</style><script>document.querySelector("x-card").attachShadow({ mode: "open" }).innerHTML = "<slot></slot>";</script>';
    assert.deepEqual(await on(slotted, 'button'), ['passes', true, true], 'in a slot');
    const tall = (act) => { const own = Object.create(page); own.locator = (q) => (q === 'i' ? { hover: act, evaluate: (f) => page.locator('i').evaluate(f) } : page.locator(q)); return own; };
    assert.deepEqual(await on(html.replace('<main>', '<main><i style="display:block;height:4000px;width:300px"></i>'), 'i', tall(() => page.mouse.move(100, 300))), ['passes', true, true], 'on one whose middle is off the window');
    const framed = `<iframe style="margin:50px" srcdoc='${html}<p>In</p>'></iframe>`;
    assert.deepEqual(await on(framed, 'button', page.frameLocator('iframe')), ['passes', true, true], 'in a frame');
  });

  await t.test('a long list in another order, or with some rows gone, takes no long time', async () => {
    const list = (rows) => `<h2>Crew</h2><table>${rows.map((n) => `<tr><td>Name ${n}</td><td>Role ${n}</td><td><button>Edit</button></td></tr>`).join('')}</table>`;
    const rows = [...Array(200).keys()];
    const { elements } = await readAt(list(rows));
    for (const [built, differ] of [[rows.toReversed(), 200], [rows.filter((n) => n % 50 !== 5), 12]]) {
      await open(list(built));
      const from = process.cpuUsage();
      const e = await prototype.compare(page.locator('body'), elements).catch((x) => x);
      const { user, system } = process.cpuUsage(from);
      assert.ok(e.evidence.failed.length >= differ, `${e.evidence.failed.length} differ`);
      assert.ok((user + system) / 1e6 < 3, `${(user + system) / 1e6} s of work for ${built.length} rows`);
    }
  });

  await t.test('a page of many texts is read in time, and one that does not answer is a TIMEOUT', async () => {
    const deep = (html) => '<div>'.repeat(30) + html + '</div>'.repeat(30);
    const { elements } = await readAt('<h2>Crew</h2>');
    await open(`<h2>Crew</h2>${deep([...Array(2000).keys()].map((n) => deep(`<p>Text ${n}</p>`)).join(''))}`);
    assert.deepEqual(await prototype.compare(page.locator('body'), elements, { timeout: 5_000 }), { passed: ['heading:Crew'] });
    await open('<h2>Crew</h2>');
    await page.evaluate(() => { setTimeout(() => { for (const end = Date.now() + 4_000; Date.now() < end;); }, 0); });
    await assert.rejects(prototype.compare(page.locator('body'), elements, { timeout: 500 }), (e) => e.code === 'TIMEOUT' && /^TIMEOUT: nothing was compared \(wait until/.test(e.message));
  });

  await t.test('a part behind an open dialog is refused', async () => {
    await page.setContent('<main><button>Go</button></main><dialog><button>Save</button></dialog><script>document.querySelector("dialog").showModal()</script>');
    await assert.rejects(prototype.compare(page.locator('main'), crew.elements), (e) => e.code === 'NOT_FOUND' && /compare the dialog/.test(e.message));
  });
});

test('compare leaves nothing of the page behind, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const cdp = await page.context().newCDPSession(page);
  const draw = () => page.evaluate(() => { document.body.innerHTML = Array.from({ length: 200 }, (_, k) => `<button>Row ${k}</button>`).join(''); });
  const nodes = async () => { await draw(); await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Memory.getDOMCounters')).nodes; };
  await draw();
  const { elements } = await prototype.read(page.context().browser(), { path: folder(t)('row.html', '<button>Row 1</button><button>Row 2</button>') });
  await prototype.compare(page.locator('body'), elements);
  const before = await nodes();
  for (let k = 0; k < 3; k += 1) { await prototype.compare(page.locator('body'), elements); await draw(); }
  const after = await nodes();
  assert.ok(after - before < 200, `${before} nodes, then ${after}`);
  const wrong = (await prototype.read(page.context().browser(), { path: folder(t)('wrong.html', '<style>b{background:#abcdef}</style><button>Row 1</button><button>Gone</button><p><b>Row 2</b></p>') })).elements;
  for (let k = 0; k < 3; k += 1) { await assert.rejects(prototype.compare(page.locator('body'), wrong), { code: 'PROTOTYPE_MISMATCH' }); await draw(); }
  const failed = await nodes();
  assert.ok(failed - before < 200, `${before} nodes, then ${failed} after three that failed`);
});

test('a compare reads again when the page draws an element anew in the middle of it, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const { elements } = await prototype.read(page.context().browser(), { path: folder(t)('go.html', '<h1>Crew</h1><button>Go</button>') });
  // Each of the first times that a read collects the button, the page puts a new one in its place right after.
  const open = (times) => page.setContent(`<h1>Crew</h1><button>Go</button><script>
    window.reads = 0;
    window.was ??= Element.prototype.matches; // the window stays from one content to the next
    Element.prototype.matches = function (q) {
      if (this.localName === 'button' && q.includes('summary') && (window.reads += 1) <= ${times}) setTimeout(() => this.replaceWith(this.cloneNode(true)));
      return window.was.call(this, q);
    };
  </script>`);
  const reads = () => page.evaluate(() => window.reads);
  await open(0);
  assert.deepEqual([(await prototype.compare(page.locator('body'), elements)).passed.length, await reads()], [2, 1], 'control: one read of a page that stays');
  await open(1);
  assert.deepEqual([(await prototype.compare(page.locator('body'), elements)).passed.length, await reads()], [2, 2]);
  await open(1e9);
  const from = Date.now();
  await assert.rejects(prototype.compare(page.locator('body'), elements, { timeout: 1_500 }), (e) => e.code === 'NOT_FOUND' && e.evidence.detached === true && /^NOT_FOUND: an element left the page while it was read: compare again$/.test(e.message));
  assert.ok(Date.now() - from >= 1_000 && Date.now() - from < 4_000 && await reads() > 2, 'until its deadline');
});

test('an element drawn anew at any moment of a compare is read again, not passed or failed unread, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const write = folder(t);
  const readAt = async (html) => (await prototype.read(page.context().browser(), { path: write('at.html', html) })).elements;
  // hook: once, in the page, what runs (anew, which draws q again) at a moment of the read.
  const compare = async (html, q, hook, elements, scope = 'body') => {
    await page.goto(pathToFileURL(write('page.html', `${html}<script>
      window.done = 0;
      const anew = () => { const n = document.querySelector('${q}'); n.replaceWith(n.cloneNode(true)); };
      const once = (run) => { if (!window.done) { window.done = 1; run(); } };
      ${hook}
    </script>`)).href);
    const r = await prototype.compare(page.locator(scope), elements).catch((e) => ({ code: e.code ?? e.message, ...e.evidence }));
    assert.equal(await page.evaluate(() => window.done), 1, 'control: it was drawn again');
    return [r.code, r.passed, r.failed?.map((x) => [x.id, Object.keys(x.style?.page ?? x)])];
  };
  const [names, looks] = ['const was = Element.prototype.checkVisibility; Element.prototype.checkVisibility = function (...a) { once(anew); return was.apply(this, a); };', (run) => `const Was = OffscreenCanvas; window.OffscreenCanvas = function (...a) { once(${run}); return new Was(...a); };`];
  const css = '<style>h1,button{color:#111111;font-size:12px}</style>';
  const crew = '<h1>Crew</h1><button>Go</button>';
  const both = await readAt(css + crew);
  assert.deepEqual(await compare(`${css}<style>button{color:#222222;font-size:20px}</style>${crew}`, 'button', looks('anew'), both), ['PROTOTYPE_MISMATCH', ['heading:Crew'], [['button:Go', ['color', 'fontSize']]]], 'before its look is read');
  const texts = '<style>p{color:#111111}</style><p>Crew</p><p id="b">Ada</p>';
  assert.deepEqual(await compare(`${texts}<style>#b{color:#222222}</style>`, '#b', looks('anew'), await readAt(texts)), ['PROTOTYPE_MISMATCH', ['text:Crew'], [['text:Ada', ['color']]]], 'a text too');
  assert.deepEqual(await compare(css + crew, 'button', names, both), [undefined, ['heading:Crew', 'button:Go'], undefined], 'after its name is read');
  const collected = `const was = Element.prototype.matches; Element.prototype.matches = function (q) { if (this.localName === 'p' && q.includes('summary')) once(() => setTimeout(anew)); return was.call(this, q); };`;
  assert.deepEqual(await compare('<section><p>Crew</p></section>', 'section', collected, await readAt('<p>Crew</p>'), 'section'), [undefined, ['text:Crew'], undefined], 'a part that holds texts only');
  const pill = (colour) => `<style>div{background:${colour}}</style><div><b>Crew</b></div>`;
  assert.deepEqual(await compare(pill('#222222'), 'b', looks('() => setTimeout(anew)'), await readAt(pill('#111111').replace(/<b>|<[/]b>/g, ''))), ['PROTOTYPE_MISMATCH', [], [['text:Crew', ['backgroundColor']]]], 'right after its look');
});

test('a dialog or a component drawn anew in the middle of a compare is found again, and one that is gone is told at once, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const { elements } = await prototype.read(page.context().browser(), { path: folder(t)('go.html', '<button>Go</button>') });
  for (const [name, find] of [['a dialog', () => lib.modal.find({ page }, { inModal: true })], ['a component', async () => page.locator('section')]]) {
    for (const [anew, expected] of [['this.replaceWith(Object.assign(document.createElement("section"), { role: "dialog", innerHTML: this.innerHTML }))', 1], ['this.remove()', 'NOT_FOUND']]) {
      await page.setContent(`<section role="dialog"><button>Go</button></section><script>
        window.done = 0; window.was ??= Element.prototype.matches;
        Element.prototype.matches = function (q) { if (this.localName === 'section' && q.includes('summary') && !window.done) { window.done = 1; setTimeout(() => { ${anew}; }); } return window.was.call(this, q); };
      </script>`);
      const scope = await find();
      const from = Date.now();
      const r = await prototype.compare(scope, elements, { timeout: 8_000 }).then((x) => x.passed.length, (e) => { assert.match(e.message, /left the page while it was read: compare again$/); return e.code; });
      assert.deepEqual([r, Date.now() - from < 4_000, await page.evaluate(() => window.done)], [expected, true, 1], `${name}: ${Date.now() - from} ms`);
    }
  }
});

test('on a run: a short answer, and what no compare reached, no org', { timeout: 90_000 }, async (t) => {
  const page = await localPage(t);
  const browser = page.context().browser();
  const write = folder(t);
  const viewport = { width: 1470, height: 956 };
  const rows = (n, row = (k) => `<li>Row ${k}</li>`) => Array.from({ length: n }, (_, k) => row(k + 1)).join('');
  const open = (html) => page.goto(pathToFileURL(write('built.html', html)).href);
  const held = async (run, args, options = {}) => { try { return await prototype.hold(run, browser, page.locator('body'), { viewport, ...args, ...options }); } catch (e) { return { code: e.code, message: e.message, ...e.evidence }; } };
  const showing = (run, args) => prototype.show(run, browser, { viewport, ...args });

  await t.test('a long list shows its first row and is counted, a short one is listed', async () => {
    const at = write('rows.html', `<h1>Crew</h1><table><tr><th>Name</th></tr><tbody id="rows">${rows(9, (k) => `<tr><td>Name ${k}</td><td>Role ${k} <ul><li>In ${k}</li></ul></td></tr>`)}</tbody></table><ul>${rows(8)}</ul><section><ul>${rows(9, (k) => `<li>Step ${k}</li>`)}</ul></section><button disabled>Send</button><img width=9 height=9 alt="">`);
    const r = await showing(new Map(), { path: at });
    assert.deepEqual(r.elements.map((e) => e.id), ['heading:Crew', 'text:Name', 'text:Name 1', 'text:Role 1', 'text:In 1', ...Array.from({ length: 8 }, (_, k) => `text:Row ${k + 1}`), 'text:Step 1', 'button:Send']);
    assert.deepEqual([r.count, r.viewport, r.pictures, r.rows.map((x) => [x.rows, x.elements])], [1 + 1 + 27 + 8 + 9 + 1, '1470x956', { img: 1 }, [[9, 27], [9, 9]]]);
    assert.equal(r.rows[0].selector, '#rows');
    assert.deepEqual(r.elements.at(-1), { id: 'button:Send', state: { disabled: true }, below: 'text:Step 9' });
    assert.equal('state' in (await showing(new Map(), { path: write('on.html', '<button>Send</button>') })).elements[0], false, 'a state that is off is left out');
    // A selector it gives is one that ignore takes, for a list with no id too.
    await open(`<h1>Crew</h1><button disabled>Send</button><p>Name</p><ul>${rows(8)}</ul>`);
    const c = await held(new Map(), { path: at }, { ignore: r.rows.map(({ selector }) => ({ selector, reason: 'sample data' })) });
    assert.deepEqual(c.ignored.map((x) => [x.reason, x.count, x.ids.length, x.moreIds]), [['sample data', 27, 5, 22], ['sample data', 9, 5, 4]]);
    assert.deepEqual([c.compared, c.pictures], [11, { img: 1 }], JSON.stringify(c));
  });

  await t.test('a screen too big to print is ids only, and says how many are left out', async () => {
    const r = await showing(new Map(), { path: write('big.html', rows(230, (k) => `<p>Some line number ${k}</p>`)) });
    assert.deepEqual([r.count, r.elements, r.ids.length, r.ids[0], r.more, /root/.test(r.cut)], [230, undefined, 200, 'text:Some line number 1', 30, true]);
  });

  await t.test('a long list of differences or of parts not compared is cut and counted', async () => {
    const at = write('many.html', `<style>p { background: #fff3d6 }</style>${rows(25, (k) => `<p>Line ${k}</p>`)}`);
    await open('<h1>None</h1>');
    const r = await held(new Map(), { path: at });
    assert.deepEqual([r.code, r.compared, r.passed, r.failed.length, r.moreFailed], ['PROTOTYPE_MISMATCH', 25, 0, 20, 5]);
    await open(`<style>p { background: linear-gradient(red, blue) }</style>${rows(25, (k) => `<p>Line ${k}</p>`)}`);
    const u = await held(new Map(), { path: at });
    assert.deepEqual([u.compared, u.passed, Object.keys(u.unread).length, u.moreUnread], [25, 25, 10, 15]);
  });

  await t.test('an element not compared as it has the focus has no check, until a compare with the focus away', async () => {
    const html = '<style>button{color:#111111} button:focus{color:#222222}</style><h1>Crew</h1><button>Add</button>';
    const [run, at] = [new Map(), write('focused.html', html)];
    await open(html);
    await page.getByRole('button').focus();
    const r = await held(run, { path: at });
    assert.deepEqual([r.code, r.compared, r.passed, r.notCompared, Object.keys(r.unread), prototype.report(run)[0].noCheck], [undefined, 1, 1, 1, ['button:Add'], { ids: ['button:Add'] }]);
    const alone = await held(run, { path: at }, { only: ['button:Add'] });
    assert.deepEqual([alone.code, alone.unknown, alone.compared, alone.notCompared, Object.keys(alone.unread)], ['CANNOT_TELL', 'nothing was compared, as unread says', 0, 1, ['button:Add']]);
    await page.getByRole('button').blur();
    assert.deepEqual(await held(run, { path: at }), { compared: 2, passed: 2 });
    assert.equal(prototype.report(run)[0].noCheck, undefined);
  });

  await t.test('an ignore that names nothing is refused', async () => {
    const at = write('ignore.html', '<h1>Crew</h1><p id="blank"></p>');
    await open('<h1>Crew</h1>');
    const run = new Map();
    assert.equal((await held(run, { path: at })).passed, 1);
    for (const [selector, code, said] of [['#blank', 'NOT_FOUND', /#blank holds no element/], ['#no', 'NOT_FOUND', /holds no element/], ['p[', 'BAD_ARGS', /p\[ is no CSS selector/]]) {
      const r = await held(run, { path: at }, { ignore: [{ selector, reason: 'a note' }] });
      assert.deepEqual([r.code, said.test(r.message)], [code, true], JSON.stringify(r));
    }
  });

  await t.test('the end names each element with neither a check nor a reason, a failed one being checked', async () => {
    const at = write('two.html', `<div id="note"><p>Note</p></div><main><h1>Crew</h1><button onclick="document.querySelector('h1').insertAdjacentHTML('afterend', '<p>Saved</p>')">Save</button><button>Send</button></main>`);
    const run = new Map();
    await open('<main><h1>Crew</h1><button>Save</button></main>');
    await showing(run, { path: at, root: 'main' });
    const of = { path: at, root: 'main', viewport: '1470x956' };
    assert.deepEqual(prototype.report(run), [{ ...of, elements: 3, compared: 0, ignored: 0, noCheck: { ids: ['heading:Crew', 'button:Save', 'button:Send'] } }]);
    assert.equal((await held(run, { path: at, root: 'main' }, { only: ['button:Send'] })).code, 'PROTOTYPE_MISMATCH');
    assert.deepEqual(prototype.report(run), [{ ...of, elements: 3, compared: 1, ignored: 0, noCheck: { ids: ['heading:Crew', 'button:Save'] } }]);
    assert.equal((await held(run, { path: at, root: 'main' }, { only: ['heading:Crew'], ignore: [{ ids: ['button:Save', 'button:Send'], reason: 'later' }] })).passed, 1);
    assert.deepEqual(prototype.report(run), [{ ...of, elements: 3, compared: 2, ignored: 1 }], 'one that was compared stays so');
    // Another state draws the heading alike and the buttons elsewhere, and another page size is another check.
    await showing(run, { path: at, root: 'main', press: ['Save'] });
    assert.deepEqual(prototype.report(run)[1], { path: at, root: 'main', press: ['Save'], viewport: '1470x956', elements: 4, compared: 1, ignored: 0, noCheck: { ids: ['text:Saved', 'button:Save', 'button:Send'] } });
    await showing(run, { path: at, root: 'main', viewport: { width: 500, height: 956 } });
    assert.deepEqual(prototype.report(run).map((x) => x.noCheck?.ids.length), [undefined, 3, 3]);
  });

  await t.test('a look that nothing was compared with gives way to the same one at another size, and a file that changed is read again', async () => {
    const html = '<p>Note</p><main><h1>Crew</h1></main><section><h2>Plan</h2></section>';
    const at = write('looks.html', html);
    const roots = async (...looks) => { const run = new Map(); for (const x of looks) await (x.held ? held : showing)(run, { path: at, ...x }); return [...run.values()].map((e) => [e.of.root, e.of.viewport]); };
    await open(html);
    const narrow = { width: 500, height: 956 };
    assert.deepEqual(await roots({}, { root: 'main' }), [[undefined, '1470x956'], ['main', '1470x956']], 'the whole file can hold another state beside the screen');
    assert.deepEqual(await roots({ root: 'main' }, { root: 'main', viewport: narrow }), [['main', '500x956']]);
    assert.deepEqual(await roots({ root: 'main' }, { root: 'section' }), [['main', '1470x956'], ['section', '1470x956']], 'two screens of one file');
    assert.deepEqual(await roots({ held: true }, { root: 'main' }), [[undefined, '1470x956'], ['main', '1470x956']], 'one that was compared stays');
    assert.deepEqual(await roots({}, { press: ['Crew'] }).catch((e) => e.code), 'NOT_FOUND');
    const run = new Map();
    const same = await held(run, { path: at });
    assert.equal(same.passed, 3, JSON.stringify(same));
    write('looks.html', `${html}<h3>New</h3>`);
    assert.equal((await held(run, { path: at })).failed?.[0].id, 'heading:New');
    assert.equal(prototype.report(run).length, 1);
    write('looks.html', `${html}<h3>Newer</h3>`);
    await showing(run, { path: at });
    assert.equal(prototype.report(run)[0].noCheck.ids.length, 4, 'what was compared was the file before');
  });
});

test('sf_prototype on a session: its record, its route and the end of the run, no org', { timeout: 120_000 }, async (t) => {
  const client = new Client({ name: 'prototype-test', version: '0' });
  const write = folder(t);
  const routes = path.join(path.dirname(write('crew.html', CREW)), 'routes.json');
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'window-stub.js'), path.join(__dirname, '..', 'src', 'server.js')],
    env: { ...process.env, SF_TESTER_IMPROVEMENTS: write('improvements.jsonl', ''), SF_TESTER_COMBINATIONS: routes, SF_TESTER_PROMOTE: 'manual' } }));
  const call = async (name, args = {}) => { const { at, ...out } = JSON.parse((await client.callTool({ name, arguments: args })).content[0].text); return out; };
  const crew = { path: write('crew.html', CREW), root: '#screen' };
  await call('sf_start', { org: 'stub' });

  await t.test('a compare that passes is the check of a route, which draws the file by itself at the same size', async () => {
    await call('sf_scenario', { plan: [{ title: 'As drawn', kind: 'positive' }], start: 'As drawn' });
    assert.equal((await call('sf_prototype', { session: 'default', action: 'read', ...crew })).count, 15);
    await call('sf_open_tab', { tab: 'Crew' });
    assert.deepEqual(await call('sf_prototype', { action: 'compare', ...crew }), { compared: 15, passed: 15 });
    const end = await call('sf_scenario', { end: 'As drawn', result: 'PASS' });
    assert.deepEqual([end.verdict, end.weak, end.route?.saved, end.checks.length, end.checks[0].oracle, end.checks[0].pass], ['PASS', undefined, true, 1, 'prototype', true], JSON.stringify(end));
    const { route } = JSON.parse(fs.readFileSync(routes, 'utf8')).candidates[0];
    assert.deepEqual(route.slice(1), [{ tool: 'sf_viewport', args: { width: 1000, height: 700 } }, { tool: 'sf_prototype', args: { action: 'compare', path: 'crew.html', root: '#screen' } }]);
    const [found] = (await call('sf_combinations', { component: 'As drawn' })).combinations;
    const ran = await call('sf_run_route', { steps: found.route });
    assert.deepEqual(ran.last, { compared: 15, passed: 15 }, JSON.stringify(ran));
  });

  await t.test('one seeded difference fails on its element, and the scenario with it', async () => {
    const seeded = { ...crew, path: write('seeded.html', swap(CREW, ['background: #fff3d6', 'background: #e3f3ff'])) };
    await call('sf_scenario', { start: 'Seeded' });
    await call('sf_open_tab', { tab: 'Crew' });
    await call('sf_viewport', { width: 1200 });
    const r = await call('sf_prototype', { action: 'compare', ...seeded });
    assert.deepEqual([r.code, r.evidence.failed.map((x) => x.id), r.evidence.passed], ['PROTOTYPE_MISMATCH', ['text:Draft'], 14]);
    const end = await call('sf_scenario', { end: 'Seeded', result: 'PASS' });
    assert.deepEqual([end.verdict, end.checks[0].actual.failed[0].id, end.checks[0].viewport.width], ['FAIL', 'text:Draft', 1200]);
  });

  await t.test('a compare that compared nothing stops a route, and one that compared some does not', async () => {
    const file = write('focused.html', swap(CREW, ['</style>', '#export { color: #123456 }</style>']));
    const steps = (only) => [{ tool: 'sf_open_tab', args: { tab: 'Crew' } }, { tool: 'sf_click', args: { name: 'Export' } }, { tool: 'sf_prototype', args: { action: 'compare', ...crew, path: file, only } }];
    const some = await call('sf_run_route', { steps: steps(['button:Export', 'button:Clear']) });
    assert.deepEqual([some.code, some.last?.compared, some.last?.notCompared], [undefined, 1, 1], JSON.stringify(some));
    const none = await call('sf_run_route', { steps: steps(['button:Export']) });
    assert.deepEqual([none.code, none.evidence.code, none.evidence.failedAt], ['ROUTE_STEP_FAILED', 'CANNOT_TELL', 2], JSON.stringify(none));
  });

  await t.test('it looks in a frame, in the dialog, or on the page', async () => {
    await call('sf_open_tab', { tab: 'First' });
    const button = (name) => ({ action: 'compare', path: write(`${name}.html`, `<button>${name}</button>`) });
    await call('sf_click', { name: 'Late dialog' });
    for (const [name, where, other] of [['Inner', { frame: 'iframe[title=inner]' }, {}], ['Go late', { inModal: true }, { frame: 'iframe[title=inner]' }], ['Ask late', {}, { inModal: true }]]) {
      assert.equal((await call('sf_prototype', { ...button(name), ...where })).passed, 1, name);
      assert.equal((await call('sf_prototype', { ...button(name), ...other })).code, 'PROTOTYPE_MISMATCH', `control: ${name} elsewhere`);
    }
  });

  await t.test('the end of the run lists each element with no check, and a start on another org begins again', async () => {
    await call('sf_prototype', { action: 'read', ...crew, press: ['Add crew'] });
    const { prototypes } = await call('sf_end');
    assert.deepEqual(prototypes.map((x) => [path.basename(x.path), x.viewport, x.elements, x.compared]), [['crew.html', '1000x700', 15, 15], ['seeded.html', '1200x700', 15, 15], ['focused.html', '1200x700', 15, 1], ['Inner.html', '1200x700', 1, 1], ['Go late.html', '1200x700', 1, 1], ['Ask late.html', '1200x700', 1, 1], ['crew.html', '1200x700', 21, 0]]);
    assert.equal(prototypes.at(-1).noCheck.ids.length, 21);
    const after = async (again) => {
      await call('sf_start', { org: 'stub' });
      await call('sf_prototype', { action: 'read', ...crew });
      await call('sf_start', again);
      return (await call('sf_end')).prototypes?.length;
    };
    assert.equal(await after({ org: 'stub' }), 1, 'control: a restart on the same org keeps it');
    assert.equal(await after({ org: 'other', session: 'default' }), undefined);
    // With its browser gone, the default session can be another tester's next run.
    const lost = async (session) => {
      const { session: id } = await call('sf_start', { org: 'stub', session });
      await call('sf_prototype', { action: 'read', ...crew, session: id });
      await call('sf_open_tab', { tab: 'First', session: id });
      await call('sf_click', { name: 'Close all', session: id });
      await new Promise((ok) => { setTimeout(ok, 1_000); });
      const { prototypesDropped } = await call('sf_start', { org: 'stub', session: id });
      return [prototypesDropped, (await call('sf_end', { session: id })).prototypes?.length];
    };
    assert.deepEqual(await lost('default'), [[crew.path], undefined]);
    assert.deepEqual(await lost('new'), [undefined, 1], "a named session is one run's");
  });
});
