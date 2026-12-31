'use strict';

// No org: the host tag lwc.nested looks for, on local pages; test/lwc.test.js covers discover too, so these live here.

const test = require('node:test');
const assert = require('node:assert/strict');
const { lwc } = require('..');
const { localPage } = require('./helpers');

// A custom component named card is c-card or acme-card, never the platform's lightning-card.
test('lwc nested: a platform base component is not a custom component of the same name', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<lightning-card>platform</lightning-card><force-card>platform</force-card>');
  await assert.rejects(lwc.nested({ page }, 'Some_Page', 'card', { timeout: 1_000 }), (e) => e.code === 'NOT_ON_PAGE');
  await page.setContent('<lst-object-home>platform</lst-object-home><laf-progressive-container>platform</laf-progressive-container>'); // seen on a list view and a related list
  await assert.rejects(lwc.nested({ page }, 'Some_Page', 'objectHome', { timeout: 1_000 }), (e) => e.code === 'NOT_ON_PAGE');
  await assert.rejects(lwc.nested({ page }, 'Some_Page', 'progressiveContainer', { timeout: 1_000 }), (e) => e.code === 'NOT_ON_PAGE');
  await page.setContent('<lightning-card>platform</lightning-card><acme-card>custom</acme-card>'); // control: a namespace
  assert.equal((await lwc.nested({ page }, 'Some_Page', 'card', { timeout: 2_000 })).foundBy.tag, 'acme-card');
});

// The name is the model's input: '.*' is a name with no component, not a pattern for any component.
test('lwc nested: a name is matched as written, not as a pattern', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<acme-card>custom</acme-card>');
  await assert.rejects(lwc.nested({ page }, 'Some_Page', '.*', { timeout: 1_000 }), (e) => e.code === 'NOT_ON_PAGE');
  assert.equal((await lwc.nested({ page }, 'Some_Page', 'card', { timeout: 2_000 })).foundBy.tag, 'acme-card'); // control
});

// A recordId that is no id would match any record URL and skip the open: refused before the page is touched.
test('lwc locate: a recordId that is not a record id is BAD_ARGS', { timeout: 30_000 }, async () => {
  const page = { url: () => 'https://x.lightning.force.com/lightning/r/SfUiProbe__c/a01C1000004XyZ9MAK/view' };
  for (const recordId of ['.', 'a01', undefined]) {
    await assert.rejects(lwc.locate({ page }, recordId, 'sfUiProbe'), (e) => e.code === 'BAD_ARGS', String(recordId));
  }
});

const REC = '001000000000001AAA';
// locate on a local page, with the FlexiPage lookups answered here: place null is a component only another one renders.
async function onPage(t, place) {
  const { nav, discover } = require('..');
  t.mock.method(nav, 'showsRecord', () => false);
  t.mock.method(nav, 'openRecord', async () => {});
  t.mock.method(discover, 'renderedPage', async () => 'Some_Page');
  if (place !== undefined) t.mock.method(discover, 'lwcOnPage', async () => place);
  return localPage(t);
}
// Two parents that each draw a c-order-line in a native shadow root, as a list draws one child a row; then a hidden copy.
const TWO_LINES = `<c-order-row></c-order-row><c-order-row></c-order-row><div style="display:none"><c-order-line>old</c-order-line></div>
  <script>document.querySelectorAll('c-order-row').forEach((r, i) => { r.attachShadow({ mode: 'open' }).innerHTML = '<c-order-line></c-order-line>';
    r.shadowRoot.firstChild.attachShadow({ mode: 'open' }).innerHTML = '<p>Line ' + (i + 1) + '</p>'; });</script>`;

test('lwc locate: a child drawn twice is AMBIGUOUS with the count, and lwcNth says which', { timeout: 60_000 }, async (t) => {
  const page = await onPage(t, null);
  await page.setContent(TWO_LINES);
  const locate = (opts) => lwc.locate({ page }, REC, 'orderLine', { timeout: 2_000, ...opts });
  await assert.rejects(locate(), (e) => {
    assert.deepEqual([e.code, e.evidence.count], ['AMBIGUOUS', 2], String(e));
    assert.match(e.message, /orderLine shows 2 times on Some_Page: say which with lwcNth/);
    assert.deepEqual(e.evidence.copies, [1, 2].map((n) => ({ tag: 'c-order-line', inside: ['c-order-row'], text: `Line ${n}` })));
    return true;
  });
  const { host, foundBy } = await locate({ nth: 2 });
  assert.equal(await host.getByText('Line 2').count(), 1);
  assert.deepEqual(foundBy, { via: 'shadowRoots', page: 'Some_Page', tag: 'c-order-line', inside: ['c-order-row'], nth: 2 });
  assert.equal(await (await locate({ nth: 1 })).host.getByText('Line 1').count(), 1);
  await assert.rejects(locate({ nth: 3 }), (e) => e.code === 'NOT_FOUND' && e.evidence.count === 2 && /shows 2 times on Some_Page, so no number 3/.test(e.message));
  await page.evaluate(() => document.querySelector('c-order-row').remove()); // control: one that shows, beside a hidden one
  assert.equal(await (await locate()).host.getByText('Line 2').count(), 1);
});

test('lwc locate: a placed component that another component draws too is AMBIGUOUS with the count', { timeout: 60_000 }, async (t) => {
  const page = await onPage(t, { tag: 'c-order-line', componentName: 'c:orderLine', identifier: 'a1', tabs: [] });
  await page.setContent('<div data-component-id="a1"><c-order-line>placed</c-order-line></div><section role="dialog"><c-order-line>in a dialog</c-order-line></section>');
  const locate = (opts) => lwc.locate({ page }, REC, 'orderLine', { timeout: 3_000, ...opts });
  await assert.rejects(locate(), (e) => e.code === 'AMBIGUOUS' && e.evidence.count === 2 && e.evidence.copies[1].text === 'in a dialog');
  const { host, foundBy } = await locate({ nth: 2 });
  assert.deepEqual([await host.textContent(), foundBy], ['in a dialog', { via: 'flexiPage', page: 'Some_Page', tabs: [], nth: 2 }]);
  await page.evaluate(() => document.querySelector('section').remove()); // control
  assert.equal(await (await locate()).host.textContent(), 'placed');
});

test('lwc locate: lwcNth reaches one of two placed copies that both show', { timeout: 60_000 }, async (t) => {
  const page = await onPage(t);
  const placed = ['a1', 'a2'].map((identifier) => ({ componentInstance: { componentName: 'c:orderLine', identifier } }));
  t.mock.method(require('../src/api'), 'call', async () => ({ records: [{ Metadata: { flexiPageRegions: [{ name: 'main', itemInstances: placed }] } }] }));
  await page.setContent('<div data-component-id="a1"><c-order-line>one</c-order-line></div><div data-component-id="a2"><c-order-line>two</c-order-line></div>');
  await assert.rejects(lwc.locate({ page }, REC, 'orderLine', { timeout: 3_000 }), (e) => e.code === 'AMBIGUOUS' && /placed 2 times on Some_Page and 2 show.*give lwcNth/.test(e.message));
  assert.equal(await (await lwc.locate({ page }, REC, 'orderLine', { nth: 2, timeout: 3_000 })).host.textContent(), 'two');
});

const item = (componentName, identifier, props = {}, visibilityRule) => ({ componentInstance: { componentName, identifier, visibilityRule, componentInstanceProperties: Object.entries(props).map(([name, value]) => ({ name, value })) } });
const metadata = (t, ...flexiPageRegions) => t.mock.method(require('../src/api'), 'call', async (s, path) => ({ records: path.includes('AuraDefinitionBundle') ? [] : [{ Metadata: { flexiPageRegions } }] }));
const wrap = (id, text) => `<div data-component-id="${id}"><c-order-line>${text}</c-order-line></div>`;
// Three tabs, C open and empty: place a1 on A, the other places on B. body is what each tab draws.
async function onTabs(t, body, onB = ['a2']) {
  const page = await onPage(t);
  page.setDefaultTimeout(5_000);
  const line = (id) => item('c:orderLine', id);
  metadata(t, { name: 'main', itemInstances: [item('flexipage:tabset', 'ts', { tabs: 'tabs' })] },
    { name: 'tabs', itemInstances: ['A', 'B', 'C'].map((x) => item('flexipage:tab', `tab${x}`, { title: x, body: `body${x}` })) },
    { name: 'bodyA', itemInstances: [line('a1')] }, { name: 'bodyB', itemInstances: onB.map(line) });
  const open = () => page.setContent(`<div data-component-id="ts"><div role="tablist">${['A', 'B', 'C'].map((x) => `<button role="tab" aria-selected="${x === 'C'}">${x}</button>`).join('')}</div><main></main></div>
    <script>{ const body = ${JSON.stringify({ C: '', ...body })};
      document.querySelectorAll('[role=tab]').forEach((b) => { b.onclick = () => { document.querySelectorAll('[role=tab]').forEach((x) => x.setAttribute('aria-selected', x === b)); document.querySelector('main').innerHTML = body[b.textContent]; }; }); }</script>`);
  const read = async (nth) => { const { host, foundBy } = await lwc.locate({ page }, REC, 'orderLine', { nth, timeout: 5_000 }); return [await host.textContent(), ...foundBy.tabs]; };
  await open();
  return { page, open, read };
}

test('lwc locate: with no copy on the open tab, lwcNth opens the tab of that place, and again on the next call', { timeout: 60_000 }, async (t) => {
  const { open, read } = await onTabs(t, { A: wrap('a1', 'one'), B: wrap('a2', 'two') });
  assert.deepEqual(await read(2), ['two', 'B']);
  assert.deepEqual(await read(2), ['two', 'B'], 'its own tab is open now');
  assert.deepEqual(await read(1), ['one', 'A']);
  await open();
  assert.deepEqual(await read(), ['one', 'A'], 'control: with no number, the first place');
  await assert.rejects(read(3), (e) => e.code === 'NOT_FOUND' && e.evidence.places.length === 2, 'control: there is no third place');
});

test('lwc locate: lwcNth is the same place while two others show', { timeout: 60_000 }, async (t) => {
  const { read } = await onTabs(t, { A: wrap('a1', 'one'), B: wrap('a2', 'two') + wrap('a3', 'three') }, ['a2', 'a3']);
  assert.deepEqual(await read(2), ['two', 'B']);
  assert.deepEqual(await read(2), ['two', 'B'], 'two places show now');
  assert.deepEqual(await read(3), ['three', 'B']);
  assert.deepEqual(await read(1), ['one', 'A']);
});

test('lwc locate: lwcNth counts the places in the order of the metadata, whatever has painted', { timeout: 60_000 }, async (t) => {
  const page = await onPage(t);
  metadata(t, { name: 'sidebar', itemInstances: [item('c:orderLine', 'side')] }, { name: 'main', itemInstances: [item('c:orderLine', 'top')] });
  const read = async (nth) => (await lwc.locate({ page }, REC, 'orderLine', { nth, timeout: 5_000 })).host.textContent();
  await page.setContent(wrap('top', 'main') + wrap('side', 'sidebar'));
  assert.deepEqual([await read(1), await read(2)], ['sidebar', 'main'], 'both show, the main one first');
  await assert.rejects(read(), (e) => e.code === 'AMBIGUOUS' && /in the order of places/.test(e.message) && e.evidence.places.map((p) => p.identifier).join() === 'side,top');
  await page.setContent(wrap('top', 'main'));
  await page.evaluate((late) => setTimeout(() => document.body.insertAdjacentHTML('beforeend', late), 700), wrap('side', 'late'));
  assert.equal(await read(1), 'late', 'only the main one has painted');
  await page.setContent(`${wrap('top', 'main')}<section role="dialog"><c-order-line>in a dialog</c-order-line></section>`);
  await assert.rejects(read(), (e) => e.code === 'AMBIGUOUS' && /in the order of places/.test(e.message) && e.evidence.places.length === 2 && e.evidence.copies[1].text === 'in a dialog');
});

test('lwc locate: lwcNth finds a place by its wrapper, never by a count of copies', { timeout: 120_000 }, async (t) => {
  const bare = (...texts) => texts.map((x) => `<c-order-line>${x}</c-order-line>`).join('');
  const { read } = await onTabs(t, { A: bare('one'), B: bare('two', 'three') }, ['a2', undefined]);
  for (const nth of [1, 2, 3]) await assert.rejects(read(nth), (e) => e.code === 'NOT_ON_PAGE' && e.evidence.reason === 'notRendered' && e.message.includes(`its place ${nth} `), `place ${nth}`);
  assert.deepEqual(await read(), ['one', 'A'], 'control: with no number, the one copy that shows');
});

test('lwc locate: a place that its rule hides is not another copy', { timeout: 120_000 }, async (t) => {
  const page = await onPage(t);
  const rule = { criteria: [{ leftValue: '{!Record.Name}', operator: 'EQUAL', rightValue: 'x' }] };
  const locate = (nth) => lwc.locate({ page }, REC, 'orderLine', { nth, timeout: 3_000 });
  const hidden = (nth) => assert.rejects(locate(nth), (e) => e.code === 'NOT_ON_PAGE' && e.evidence.reason === 'notRendered' && /its visibility rule may hide it/.test(e.message));
  metadata(t, { name: 'main', itemInstances: [item('c:orderLine', 'a1'), item('c:orderLine', 'a2', {}, rule), item('c:orderLine', 'a3')] });
  await page.setContent(wrap('a1', 'one') + wrap('a3', 'three'));
  await hidden(2);
  assert.equal(await (await locate(3)).host.textContent(), 'three', 'control');
  metadata(t, { name: 'sidebar', itemInstances: [item('c:orderLine', 'a1', {}, rule)] }, { name: 'main', itemInstances: [item('flexipage:tabset', 'ts', { tabs: 'tabs' })] },
    { name: 'tabs', itemInstances: [item('flexipage:tab', 'tabA', { title: 'A', body: 'bodyA' })] }, { name: 'bodyA', itemInstances: [item('c:orderLine', 'a2')] });
  await page.setContent(wrap('a2', 'two'));
  await hidden(1); // the one copy that shows is the place of an open tab
});

test('lwc locate: a copy that another component draws beside two places has no number, and the errors say so', { timeout: 60_000 }, async (t) => {
  const page = await onPage(t);
  metadata(t, { name: 'main', itemInstances: [item('c:orderLine', 'a1'), item('c:orderLine', 'a2')] });
  const drawn = '<c-order-line>drawn by a parent</c-order-line>';
  const locate = (nth) => lwc.locate({ page }, REC, 'orderLine', { nth, timeout: 3_000 });
  const says = (code) => (e) => e.code === code && /a number is a place, so none reaches a copy that another component draws/.test(e.message);
  await page.setContent(wrap('a1', 'one') + wrap('a2', 'two') + drawn);
  await assert.rejects(locate(), says('AMBIGUOUS'));
  await assert.rejects(locate(3), says('NOT_FOUND'));
  await page.setContent(wrap('a1', 'one') + drawn);
  await assert.rejects(locate(), (e) => says('AMBIGUOUS')(e) && e.evidence.count === 2 && e.evidence.places.length === 2);
  assert.equal(await (await locate(1)).host.textContent(), 'one', 'control');
});

test('lwc nested: a component of the same name in two namespaces is counted as two, in page order', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<c-card>own</c-card><acme-card>packaged</acme-card><c-card>own again</c-card>');
  await assert.rejects(lwc.nested({ page }, 'Some_Page', 'card', { timeout: 2_000 }), (e) => e.code === 'AMBIGUOUS' && e.evidence.copies.map((c) => c.text).join() === 'own,packaged,own again');
  assert.equal((await lwc.nested({ page }, 'Some_Page', 'card', { nth: 2, timeout: 2_000 })).foundBy.tag, 'acme-card');
});

// A redraw shows the old copy and the new one for a moment, and the copy asked for can paint after the first.
test('lwc nested: a second copy that goes at once is no tie, and a late lwcNth is waited for', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<acme-card>old</acme-card><acme-card>new</acme-card>');
  await page.evaluate(() => setTimeout(() => document.querySelector('acme-card').remove(), 700));
  assert.equal(await (await lwc.nested({ page }, 'Some_Page', 'card', { timeout: 2_000 })).host.textContent(), 'new');
  await page.evaluate(() => setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<acme-card>late</acme-card>'), 700));
  assert.equal(await (await lwc.nested({ page }, 'Some_Page', 'card', { nth: 2, timeout: 3_000 })).host.textContent(), 'late');
});

test('lwc nested: lwcNth picks a copy once the count holds, not the first to paint', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  const nested = (nth) => lwc.nested({ page }, 'Some_Page', 'card', { nth, timeout: 10_000 });
  const before = (text, ms) => page.evaluate(([html, wait]) => setTimeout(() => document.body.insertAdjacentHTML('afterbegin', html), wait), [`<acme-card>${text}</acme-card>`, ms]);
  await page.setContent('<acme-card>second</acme-card>');
  await before('first', 1_500);
  assert.equal(await (await nested(1)).host.textContent(), 'first', 'the first in the page paints last');
  await page.setContent('<acme-card>second</acme-card><acme-card>third</acme-card>');
  await before('first', 600);
  assert.equal(await (await nested(2)).host.textContent(), 'second', 'two show, and one before them paints late');
  await page.setContent('<acme-card>only</acme-card>'); // control
  assert.equal(await (await nested(1)).host.textContent(), 'only');
});

test('lwc nested: a count that never holds ends at the time limit', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<acme-card>1</acme-card><acme-card>2</acme-card>');
  await page.evaluate(() => setInterval(() => document.body.insertAdjacentHTML('beforeend', '<acme-card>more</acme-card>'), 300));
  assert.equal(await (await lwc.nested({ page }, 'Some_Page', 'card', { nth: 2, timeout: 3_000 })).host.textContent(), '2');
});
