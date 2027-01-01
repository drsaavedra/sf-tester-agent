'use strict';

// semantics.read on local pages: the role, name and states Chrome gives a screen reader for an element.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { semantics } = require('..');
const { localPage } = require('./helpers');

const readIn = async (scope, css) => semantics.read(await scope.locator(css).elementHandles());
const one = async (scope, css) => { const all = await readIn(scope, css); assert.equal(all.length, 1, css); return all[0]; };

test('role, name and state as a screen reader gets them, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  const button = (name, more) => ({ role: 'button', name, named: true, disabled: false, ...more });

  await t.test('each name comes from where the page gives it, and a button with none is not named', async () => {
    await page.setContent(`<button id="own">Save</button><button id="label" aria-label="Delete row">x</button><span id="n1">Close</span><span id="n2">case</span>
      <button id="by" aria-labelledby="n1 n2"></button><button id="icon"><svg width="9" height="9"></svg></button><button id="blank">&#8203;</button><button id="glyph">&#xE001;</button>
      <label>Phone <input id="wrapped"></label><h2 id="head">Details</h2>`);
    assert.deepEqual(await readIn(page, '#own, #label, #by'), [button('Save'), button('Delete row'), button('Close case')], 'in the order given');
    for (const id of ['icon', 'blank', 'glyph']) assert.equal((await one(page, `#${id}`)).named, false, id);
    assert.deepEqual(await one(page, '#wrapped'), { role: 'textbox', name: 'Phone', named: true, disabled: false, required: false, readonly: false });
    assert.deepEqual(await one(page, '#head'), { role: 'heading', name: 'Details', named: true, disabled: false });
    assert.deepEqual(await semantics.read([]), []);
  });

  await t.test('each state is there only when the element has it, as true, false or mixed', async () => {
    await page.setContent(`<button id="off" disabled>Off</button><fieldset disabled><button id="set">Set</button></fieldset><button id="aria" aria-disabled="true">Aria</button>
      <input type="checkbox" id="on" aria-label="On" checked><input type="checkbox" id="some" aria-label="Some"><button id="menu" aria-expanded="false">Menu</button>
      <button id="bold" aria-pressed="true">Bold</button><div role="tab" id="tab" aria-selected="true">Tab</div><input id="must" aria-label="Must" required readonly>`);
    await page.evaluate(() => { document.querySelector('#some').indeterminate = true; });
    for (const id of ['off', 'set', 'aria']) assert.equal((await one(page, `#${id}`)).disabled, true, id);
    assert.deepEqual(await one(page, '#on'), { role: 'checkbox', name: 'On', named: true, disabled: false, checked: true });
    assert.equal((await one(page, '#some')).checked, 'mixed');
    assert.deepEqual(await one(page, '#menu'), button('Menu', { expanded: false }));
    assert.deepEqual(await one(page, '#bold'), button('Bold', { pressed: true }));
    assert.deepEqual(await one(page, '#tab'), { role: 'tab', name: 'Tab', named: true, disabled: false, selected: true });
    assert.deepEqual(await one(page, '#must'), { role: 'textbox', name: 'Must', named: true, disabled: false, required: true, readonly: true });
  });

  await t.test('a text drawn as dots is dots in a name too, but not what Chrome takes from a value or a placeholder', async () => {
    await page.setContent('<style>.dots { -webkit-text-security: disc }</style><button id="part">Key <b class="dots">4111</b></button><input id="value" type="button" class="dots" value="4111"><input id="hint" class="dots" placeholder="4111">');
    assert.deepEqual([(await one(page, '#part')).name, (await one(page, '#value')).name, (await one(page, '#hint')).name], ['Key ••••', '4111', '4111']);
  });

  await t.test('an element kept from a screen reader has no name, and says why', async () => {
    await page.setContent('<button id="hid" aria-hidden="true">Hidden</button><button id="none" style="display:none">None</button><div inert><button id="inert">Inert</button></div><p><span>Words</span></p>');
    for (const [css, ignored] of [['#hid', 'ariaHiddenElement'], ['#none', 'notRendered'], ['#inert', 'inertElement'], ['p span', 'uninteresting']]) {
      assert.deepEqual(await one(page, css), { role: 'none', name: '', named: false, ignored }, css);
    }
  });

  await t.test('in an open shadow root, and in a synthetic one that hides its elements from the page', async () => {
    await page.setContent('<x-native></x-native><x-synthetic><label id="l-7">Amount</label><input id="amount" aria-labelledby="l-7"></x-synthetic>');
    await page.evaluate(() => {
      document.querySelector('x-native').attachShadow({ mode: 'open' }).innerHTML = '<span id="t">Inner</span><button aria-labelledby="t"></button>';
      // As LWC's synthetic shadow: the elements are in the page's own tree, and the page's reads of it do not give them.
      const inside = document.querySelectorAll('x-synthetic *');
      const root = Object.assign(document.createDocumentFragment(), { synthetic: true });
      for (const n of inside) for (const k of ['parentNode', 'parentElement']) Object.defineProperty(n, k, { get: () => (k === 'parentNode' ? root : null) });
      for (const k of ['querySelector', 'querySelectorAll', 'getElementById']) document[k] = () => (k === 'querySelectorAll' ? [] : null);
    });
    assert.equal(await page.evaluate(() => document.querySelector('input')), null, 'control: the page does not find it');
    assert.deepEqual(await one(page, 'x-native button'), button('Inner'));
    assert.equal((await one(page, '#amount')).name, 'Amount');
  });

  await t.test('an element that left the page is no reading, and the page keeps nothing of the read', async () => {
    await page.setContent('<button id="stays">Stays</button><button id="goes">Goes</button>');
    const els = await page.locator('button').elementHandles();
    const before = await page.evaluate(() => Object.getOwnPropertyNames(window).length);
    const [both, last] = await Promise.all([semantics.read(els), semantics.read(els.slice(1))]);
    assert.deepEqual([both, last].map((r) => r.map((c) => c.name)), [['Stays', 'Goes'], ['Goes']], 'two reads at once');
    assert.equal(await page.evaluate(() => Object.getOwnPropertyNames(window).length), before);
    await page.locator('#goes').evaluate((e) => e.remove());
    await assert.rejects(semantics.read(els), { code: 'NOT_FOUND', evidence: { detached: true } });
  });
});

test('in an iframe of the same process, of another site, and one inside that, no org', { timeout: 60_000 }, async (t) => {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(req.url === '/far' ? '<button>Far</button><iframe id="deep" srcdoc="<button>Deep</button>"></iframe>'
      : `<button>Top</button><iframe id="near" srcdoc="<button>Near</button>"></iframe><iframe id="far" src="http://localhost:${server.address().port}/far"></iframe>`);
  });
  await new Promise((ok) => { server.listen(0, ok); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const page = await localPage(t);
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const far = page.frameLocator('#far');
  await far.frameLocator('#deep').locator('button').waitFor();
  const own = await page.context().newCDPSession(page.frames().find((f) => f.url().endsWith('/far')));
  await own.detach(); // control: the other site's iframe has a session of its own, or the line above throws
  for (const [scope, name] of [[page, 'Top'], [page.frameLocator('#near'), 'Near'], [far, 'Far'], [far.frameLocator('#deep'), 'Deep']]) assert.equal((await one(scope, 'button')).name, name);
});

// The worlds are those of every frame in the process, so one that closes during the read is often not the element's.
test('a world that went is passed over, and with none left the element is gone, no org', async () => {
  const held = { 2: 'list' };
  const els = (worlds, { clean, detach, enable } = {}) => { // the errors of the two clean-ups
    let tell;
    const send = async (method, { contextId, objectId } = {}) => {
      if (enable) throw new Error(enable);
      if (method === 'Runtime.enable') worlds.forEach((id) => tell({ context: { id } }));
      if (method === 'Runtime.evaluate' && !held[contextId]) throw new Error('Cannot find context with specified id');
      if (method === 'Runtime.evaluate') return { result: { objectId: held[contextId] } };
      if (method === 'Runtime.callFunctionOn') return { result: { objectId: `${objectId}[0]` } };
      return { nodes: [{ role: { value: 'button' }, name: { value: objectId } }] };
    };
    const cdp = { on: (_, run) => { tell = run; }, send, detach: async () => { if (detach) throw new Error(detach); } };
    return [{ ownerFrame: async () => ({ page: () => ({ context: () => ({ newCDPSession: async () => cdp }) }), evaluate: async (_, arg) => { if (clean && typeof arg === 'string') throw new Error(clean); return true; } }) }];
  };
  assert.equal((await semantics.read(els([1, 2])))[0].name, 'list[0]');
  await assert.rejects(semantics.read(els([1])), { code: 'NOT_FOUND' });
  const went = 'Target page, context or browser has been closed';
  assert.equal((await semantics.read(els([2], { clean: went, detach: went })))[0].name, 'list[0]', 'a page that closed needs no clean-up');
  for (const key of ['clean', 'detach']) await assert.rejects(semantics.read(els([2], { [key]: 'a bug' })), /a bug/, `any other error of ${key} is told`);
  for (const key of ['clean', 'detach']) await assert.rejects(semantics.read(els([1], { [key]: 'a bug' })), { code: 'NOT_FOUND' }, `the error of the reading stands over that of ${key}`);
  await assert.rejects(semantics.read(els([2], { clean: 'a bug', detach: 'a second' })), /a bug/, 'and the first clean-up over the second');
  await assert.rejects(semantics.read(els([], { enable: 'no worlds', detach: 'a bug' })), /no worlds/, 'nor in place of one before the reading');
});
