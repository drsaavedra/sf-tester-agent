'use strict';

// act.click on the fixture's list view, inside the probe component, and in the modal it opens: the row decides
// which record's Edit dialog or which "Picked" line appears, so a click in the wrong row comes out red.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { session, act, modal, api, lwc, nav, AT } = require('..');
const { auth, env, skip, record, probe, account, stamp, localPage, startSession } = require('./helpers');
// A scope as a wait asks it: one read that marks the copies of a text, then their count and the cover of each.
const copiesOf = ({ count, nth }) => { let find; const shown = { or: () => shown, locator: () => shown, count: () => count(find), nth }; return { count: async () => 1, evaluate: async (_, a) => { [find] = a; return { copies: 0, held: 0 }; }, locator: () => shown }; };
// A page whose every setContent is a page of its own, on which no wait saw a text yet.
const freshPage = async (t) => {
  const page = await localPage(t);
  const draw = page.setContent.bind(page);
  page.setContent = async (html) => { await draw(html); act.forgetTexts(page); };
  return page;
};
const windows = require('../src/window');

test('act', { skip, timeout: 300_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const run = stamp();
  const rows = [`sf-ui row 1 ${run}`, `sf-ui row 10 ${run}`];
  for (const Name of rows) await probe(s, t, { Name });
  const id = await probe(s, t);
  const [view] = (await api.call(s, `/query?q=${encodeURIComponent("SELECT Id FROM ListView WHERE SobjectType = 'SfUiProbe__c' AND DeveloperName = 'All'")}`, { as: 'admin' })).records;
  const list = async () => {
    await s.page.goto(`${s.origin}/lightning/o/SfUiProbe__c/list?filterName=${view.Id}`);
    return s.page.getByRole('grid');
  };

  await t.test('click in a list row opens that row\'s menu, and a click in the modal closes it', async () => {
    await act.click(await list(), { name: 'Show Actions', row: rows[1] });
    await act.click(s.page.locator('body'), { role: 'menuitem', name: 'Edit' });
    const m = await modal.find(s);
    await m.getByRole('heading', { name: `Edit ${rows[1]}`, exact: true }).waitFor({ timeout: 15_000 });
    await act.click(m, { name: 'Cancel' });
    await m.waitFor({ state: 'hidden' });
  });

  await t.test('fill moves a list column by its divider\'s keys, and fails for a width it cannot hold', async () => {
    await list();
    const at = { role: 'slider', name: 'Probe Name column width' };
    const width = () => s.page.getByRole('slider', { name: at.name, exact: true }).evaluate((e) => { let n = e; while (n.localName !== 'th') n = n.parentNode || n.host; return Math.round(n.getBoundingClientRect().width); });
    const was = await width();
    await act.fill(s.page, { ...at, value: `${was + 50}` });
    assert.equal(await width(), was + 50);
    await assert.rejects(act.fill(s.page, { ...at, value: `${was + 53}` }), (e) => e.code === 'VALUE_NOT_SET' && /moves by 10 a key/.test(e.message));
    await act.fill(s.page, { ...at, value: `${was}` }); // the org keeps a user's widths
    assert.equal(await width(), was);
  });

  await t.test('row text that is only part of a name is refused with the rows that hold it', async () => {
    await assert.rejects(act.click(await list(), { name: 'Show Actions', row: 'sf-ui row 1' }),
      (e) => e.code === 'ROW_NOT_FOUND' && e.evidence.rows.length > 1);
  });

  await t.test('a name that is not there fails with a snapshot of what is', async () => {
    await assert.rejects(act.click(await list(), { name: 'No Such Button', row: rows[1] }),
      (e) => e.code === 'NOT_FOUND' && /Show Actions/.test(e.evidence.snapshot));
  });

  // A Page has no ariaSnapshot, so a miss on the whole page must still come back NOT_FOUND with a snapshot.
  await t.test('a miss with the whole page as scope is NOT_FOUND, not a crash', async () => {
    await list();
    await assert.rejects(act.click(s.page, { name: 'No Such Button', timeout: 2_000 }),
      (e) => e.code === 'NOT_FOUND' && /Show Actions/.test(e.evidence.snapshot));
  });

  await t.test('click in a component\'s table row reaches that row\'s button', async () => {
    const host = await lwc.scope(s, id, 'sfUiProbe');
    await act.click(host, { name: 'Pick', row: 'row two' });
    await host.getByText('Picked row two').waitFor({ timeout: 15_000 });
  });

  // Each row holds two unnamed icon buttons; only the column header says which is the pencil.
  await t.test('column picks one of two unnamed icon buttons in a row by the header above it', async () => {
    const host = await lwc.scope(s, id, 'sfUiProbe');
    await assert.rejects(act.click(host, { name: '', row: 'row two', timeout: 2_000 }), (e) => e.code === 'AMBIGUOUS' && e.evidence.count === 2);
    await act.click(host, { name: '', row: 'row two', column: 'Edit' });
    await host.getByText('Edited row two').waitFor({ timeout: 15_000 });
    await act.click(host, { name: '', row: 'row two', column: 'Inline' });
    const inline = s.page.getByRole('dialog', { name: 'Inline dialog' });
    await inline.waitFor({ timeout: 15_000 });
    await act.click(inline, { name: 'Close inline dialog' });
    await assert.rejects(act.click(host, { name: '', row: 'row two', column: 'No Such Column', timeout: 2_000 }),
      (e) => e.code === 'NOT_FOUND' && e.evidence.role === 'columnheader' && /columnheader "Edit"/.test(e.evidence.snapshot));
  });

  await t.test('click inside a LightningModal reaches its footer button', async () => {
    const host = await lwc.scope(s, id, 'sfUiProbe');
    await act.click(host, { name: 'Open dialog' });
    const m = await modal.find(s);
    await act.click(m, { name: 'Done with dialog' });
    await m.waitFor({ state: 'hidden' });
  });

  // An open modal hides the page behind it from assistive tech, so the snapshot shows the modal, as a screen reader would.
  await t.test('a page snapshot shows the main area, and an open modal when there is one', async () => {
    const host = await lwc.scope(s, id, 'sfUiProbe');
    const page = await act.snapshot(s.page, 6000);
    assert.match(page, /Ping/);
    assert.doesNotMatch(page, /App Launcher/, 'the app shell header is left out');
    await act.click(host, { name: 'Open dialog' });
    const m = await modal.find(s);
    await m.getByText('SF UI Probe Dialog').first().waitFor();
    try {
      assert.match(await act.snapshot(s.page, 6000), /SF UI Probe Dialog/);
    } finally {
      await act.click(m, { name: 'Done with dialog' });
      await m.waitFor({ state: 'hidden' });
    }
  });

  // The modal hands the typed note back to the component, so the line only appears if the fill reached it.
  await t.test('fill types into a textbox in a modal and the component receives it', async () => {
    const host = await lwc.scope(s, id, 'sfUiProbe');
    await act.click(host, { name: 'Open dialog' });
    const m = await modal.find(s);
    await act.fill(m, { name: 'Note', value: `typed ${run}` });
    await act.click(m, { name: 'Done with dialog' });
    await host.getByText(`Note: typed ${run}`).waitFor({ timeout: 15_000 });
  });

  await t.test('fill refuses a textbox that is not there, with a snapshot', async () => {
    const host = await lwc.scope(s, id, 'sfUiProbe');
    await assert.rejects(act.fill(host, { name: 'No Such Box', value: 'x' }), (e) => e.code === 'NOT_FOUND' && /Ping/.test(e.evidence.snapshot));
  });

  await t.test('waitFor sees an async server result arrive', async () => {
    const host = await lwc.scope(s, id, 'sfUiProbe');
    await act.click(host, { name: 'Ping' });
    await act.waitFor(host, { text: `pong ${id}` });
    assert.equal(await host.getByText(`pong ${id}`).isVisible(), true);
  });

  await t.test('waitFor sees text leave the page', async () => {
    const host = await lwc.scope(s, id, 'sfUiProbe');
    await act.click(host, { name: 'Open dialog' });
    const m = await modal.find(s);
    await m.getByText('SF UI Probe Dialog').first().waitFor();
    await act.click(m, { name: 'Done with dialog' });
    await act.waitFor(s.page.locator('body'), { text: 'SF UI Probe Dialog', gone: true });
    assert.equal(await s.page.getByText('SF UI Probe Dialog').locator('visible=true').count(), 0);
  });

  await t.test('a click records the toasts it raises, and toasts reads them back', async () => {
    const host = await lwc.scope(s, id, 'sfUiProbe');
    await act.click(host, { name: 'Ping' });
    const seen = await act.toasts(s.page);
    assert.deepEqual(seen.map(({ type, title, message }) => ({ type, title, message })), [{ type: 'success', title: 'Ping', message: `pong ${id}` }]);
  });

  // Lightning's own force:showToast with no click before it, on a document opened after the last arm.
  await t.test('a toast raised with no click before it is recorded', async () => {
    await nav.openRecord(s, id);
    await s.page.evaluate(() => $A.get('e.force:showToast').setParams({ type: 'info', title: 'Unprompted' }).fire());
    assert.ok((await act.toasts(s.page)).some((x) => x.title === 'Unprompted'), JSON.stringify(s.toasts));
  });

  // Two copies of a text, the first hidden: "gone" must wait for the visible one, not settle on the hidden first.
  await t.test('waitFor gone keeps waiting while any visible copy of the text remains', async () => {
    await lwc.scope(s, id, 'sfUiProbe');
    await s.page.evaluate(() => {
      for (const hidden of [true, false]) {
        const d = document.createElement('div');
        d.textContent = 'sf-ui twin marker';
        d.className = 'sf-ui-twin';
        if (hidden) d.style.display = 'none';
        document.body.appendChild(d);
      }
    });
    try {
      await assert.rejects(act.waitFor(s.page.locator('body'), { text: 'sf-ui twin marker', gone: true, timeout: 1_500 }), { code: 'TIMEOUT' });
    } finally {
      await s.page.evaluate(() => document.querySelectorAll('.sf-ui-twin').forEach((d) => d.remove()));
    }
  });

  await t.test('waitFor throws TIMEOUT with a snapshot when the text never comes', async () => {
    const host = await lwc.scope(s, id, 'sfUiProbe');
    await assert.rejects(act.waitFor(host, { text: 'text that never renders', timeout: 2_000 }), (e) => e.code === 'TIMEOUT' && /Ping/.test(e.evidence.snapshot));
  });

  // The page scope reaches a row button inside the probe (synthetic shadow); a near miss names the button and the probe.
  await t.test('a page-level click reaches a component\'s row, and a miss names the component holding a near match', async () => {
    const host = await lwc.scope(s, id, 'sfUiProbe');
    await act.click(s.page, { name: 'Pick', row: 'row one' });
    await host.getByText('Picked row one').waitFor({ timeout: 15_000 });
    const e = await act.click(s.page, { name: 'Pick it', timeout: 2_000 }).then(() => null, (x) => x);
    assert.equal(e?.code, 'NOT_FOUND', String(e));
    assert.ok(e.evidence.near.some((n) => n.name === 'button "Pick"' && n.hosts.includes('c-sf-ui-probe')), JSON.stringify(e.evidence.near));
  });

  // A record picker lists its matches only once the box was pressed; typing alone opened no list.
  await t.test('fill on a record picker opens its option list', async () => {
    const name = `sf-ui picker ${stamp()}`;
    await account(s, t, { Name: name });
    await act.fill(await lwc.scope(s, id, 'sfUiInputs'), { role: 'combobox', name: 'Company', value: name });
    await act.click(s.page, { role: 'option', name, timeout: 10_000 });
    await s.page.getByText(`Company chosen: ${name}`).waitFor({ timeout: 10_000 });
  });
});

// No org: a long page with the target past the snapshot's cut, inside nested open shadow hosts, as on a large record page.
// GitHub's runners took 3.8 s to over 30 s here, so the cap leaves room for a slow browser.
test('a page-level miss says the snapshot was cut and names the near matches and their components', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  const filler = Array.from({ length: 150 }, (_, i) => `<button>Show filler ${i}</button>`).join('');
  await page.goto(`data:text/html,${encodeURIComponent(`<main>${filler}<c-order-detail></c-order-detail></main><script>
    const host = (tag, html) => customElements.define(tag, class extends HTMLElement { connectedCallback() { if (!this.shadowRoot) this.attachShadow({ mode: 'open' }).innerHTML = html; } });
    host('c-order-detail', '<c-order-line></c-order-line>');
    host('lightning-button', '<button>Invoice</button>');
    host('c-order-line', '<span>Invoice due</span><lightning-button></lightning-button><table><tr><td>Item One</td><td>No Shipping Label</td></tr></table>');
  </script>`)}`);
  await act.click(page, { name: 'Invoice', timeout: 2_000 }); // the control: the page scope reaches it
  const miss = await act.click(page, { name: 'Show Invoice', timeout: 500 }).then(() => null, (x) => x);
  assert.equal(miss?.code, 'NOT_FOUND', String(miss));
  // the longer word first, so "Show" on every filler cannot crowd it out of the five
  assert.deepEqual(miss.evidence.near[0], { name: 'button "Invoice"', hosts: ['c-order-line', 'c-order-detail'] });
  assert.equal(miss.evidence.near.length, 5);
  assert.match(miss.evidence.snapshot, /\n\[cut at 3000 of \d+ characters\]\n- covered check stopped at 100 texts$/); // 150 buttons also hit the covered cap, whose line follows the cut
  const byText = await act.click(page, { text: 'Show Invoice', timeout: 500 }).then(() => null, (x) => x);
  assert.equal(byText?.code, 'NOT_FOUND', String(byText));
  assert.deepEqual(byText.evidence.near.slice(0, 2).map((n) => n.name), ['text: Invoice due', 'button "Invoice"']); // a text with no role too
  const row = await act.click(page, { name: '', row: 'No Shipping Labels', timeout: 500 }).then(() => null, (x) => x);
  assert.equal(row?.code, 'ROW_NOT_FOUND', String(row));
  assert.match(row.message, /0 of 1 rows/);
  assert.deepEqual(row.evidence.near.map((n) => [n.name.startsWith('row "Item One No Shipping Label'), n.hosts]), [[true, ['c-order-line', 'c-order-detail']]]);
});

// No org: a menu button whose popup renders outside main and the dialog (an Aura object picker, a picklist) says what
// opened, since no snapshot shows it; a plain button says nothing.
test('a click that expands a popup returns the popup it controls as opened', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent(`<main><button aria-haspopup="true" aria-expanded="false" aria-controls="12:0"
    onclick="this.setAttribute('aria-expanded','true');setTimeout(()=>document.getElementById('12:0').hidden=false,200)">Pick an object</button>
    <button>Plain</button></main><div id="12:0" role="menu" hidden><div role="menuitem">Accounts</div><div role="menuitem">Cases</div></div>`)}`);
  const r = await act.click(page, { name: 'Pick an object', timeout: 2_000 });
  assert.equal(r.opened, '- menu:\n - menuitem "Accounts"\n - menuitem "Cases"', JSON.stringify(r)); // one space a level, as every snapshot
  assert.equal((await act.click(page, { name: 'Plain', timeout: 2_000 })).opened, undefined);
});

// No org: a component re-rendering after a save (the Path after Mark as Complete) replaces the target while the click
// waits for it to stop moving; the click finds it again by name instead of failing UNEXPECTED.
test('a target replaced while it animates is found again and clicked', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent(`<style>@keyframes slide { from { margin-left: 0 } to { margin-left: 200px } }
    .moving { animation: slide 600ms linear }</style><main><span id="slot"></span><p id="out"></p></main><script>
    const make = (moving) => { const b = document.createElement('button'); b.textContent = 'Done'; if (moving) b.className = 'moving';
      b.onclick = () => { document.getElementById('out').textContent = moving ? 'old clicked' : 'fresh clicked'; }; return b; };
    document.getElementById('slot').append(make(true));
    setTimeout(() => document.getElementById('slot').replaceChildren(make(false)), 200);
  </script>`)}`);
  await act.click(page, { name: 'Done', timeout: 3_000 });
  assert.equal(await page.locator('#out').textContent(), 'fresh clicked');
});

// No org: an Aura dialog (Kanban Settings) or a Visualforce page uses a native select, which takes no typing.
test('fill chooses a native select option by its label, and names the options on a miss', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent(`<main><label>Group By<select onchange="document.getElementById('o').textContent=this.value">
    <option value="d">Detail</option><option value="k">Kind</option></select></label><p id="o"></p></main>`)}`);
  await act.fill(page, { role: 'combobox', name: 'Group By', value: 'Kind' });
  assert.equal(await page.locator('#o').textContent(), 'k');
  await assert.rejects(act.fill(page, { role: 'combobox', name: 'Group By', value: 'Owner' }), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.options.join() === 'Detail,Kind');
});

// No org: a combobox that takes no text (a lightning-combobox button, a read-only input) opens its listbox and picks
// the option; Playwright refused fill on the button and waited 10 s on the read-only input.
const dropdowns = `<main>
  <label id="sl">Size</label><button role="combobox" aria-labelledby="sl" aria-controls="sb" aria-expanded="false">Small</button>
  <div role="listbox" id="sb" hidden><div role="option">Small</div><div role="option">Large</div></div>
  <input readonly role="combobox" aria-label="Stage" aria-controls="tb" aria-expanded="false" value="">
  <div role="listbox" id="tb" hidden><div role="option">Open</div><div role="option">Won</div></div>
  <div><input readonly role="combobox" aria-label="Owner" aria-controls="ob" aria-expanded="false" value="Ann Lee"><button aria-label="Clear Owner Selection">x</button></div>
  <div role="listbox" id="ob" hidden><div role="option">Bo Chen</div></div>
  <input disabled role="combobox" aria-label="Model"><textarea readonly aria-label="Requirements"></textarea>
  <input role="combobox" aria-label="Company" onclick="window.pressed = true">
  <label id="dl">Delay</label><button role="combobox" aria-labelledby="dl" aria-controls="db" aria-expanded="false" data-late="200">Early</button>
  <div role="listbox" id="db" hidden><div role="option">Late</div></div>
  <label id="rl">Region</label><button disabled role="combobox" aria-labelledby="rl" aria-controls="rb" aria-expanded="false">North</button>
  <div role="listbox" id="rb" hidden><div role="option">South</div></div>
  <label id="ql">Tier</label><button aria-disabled="true" role="combobox" aria-labelledby="ql" aria-controls="qb" aria-expanded="false">Bronze</button>
  <div role="listbox" id="qb" hidden><div role="option">Gold</div></div>
</main><script>
  for (const box of document.querySelectorAll('[aria-controls]')) {
    const list = document.getElementById(box.getAttribute('aria-controls'));
    box.addEventListener('click', () => { list.hidden = false; box.setAttribute('aria-expanded', 'true'); });
    const show = (o) => { if (box.localName === 'button') box.textContent = o.textContent; else box.value = o.textContent; };
    for (const o of list.children) o.addEventListener('click', () => { setTimeout(() => show(o), Number(box.dataset.late ?? 0)); list.hidden = true; box.setAttribute('aria-expanded', 'false'); });
  }
</script>`;
const dropdownPage = async (t) => { const page = await localPage(t); await page.goto(`data:text/html,${encodeURIComponent(dropdowns)}`); return page; };

// A lightning-input of type number is a spinbutton: a fill by name alone waited 10 s and named no reason (2026-12-30).
test('fill with no role types into a number box or a search box, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<label>Meetings <input type="number"></label><label>Find <input type="search"></label><label>Both <input id="n" type="number"></label><label>Both <input id="t"></label>');
  const start = Date.now();
  await act.fill(page, { name: 'Meetings', value: '5' });
  await act.fill(page, { name: 'Find', value: 'x' });
  assert.ok(Date.now() - start < 3_000, `no wait for a textbox first: ${Date.now() - start} ms`);
  assert.deepEqual([await page.getByLabel('Meetings').inputValue(), await page.getByLabel('Find').inputValue()], ['5', 'x']);
  await act.fill(page, { name: 'Both', value: '7' }); // control: a textbox of that name goes first
  assert.deepEqual([await page.locator('#t').inputValue(), await page.locator('#n').inputValue()], ['7', '']);
  await assert.rejects(act.fill(page, { name: 'Meetings', value: '6', role: 'textbox', timeout: 500 }), { code: 'NOT_FOUND' }); // control: a role given is that role
  await assert.rejects(act.fill(page, { name: 'Nope', value: '6', timeout: 500 }), { code: 'NOT_FOUND', message: /^NOT_FOUND: 0 textboxs, spinbuttons, searchboxs named "Nope"/ });
  await assert.rejects(act.fill(page, { name: 'Meeting', value: '6', timeout: 500 }), (e) => e.code === 'NOT_FOUND' && JSON.stringify(e.evidence.near).includes('Meetings'));
});

test('fill with no role types into a cell that is itself the box, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  for (const type of ['text', 'number']) {
    await page.setContent(`<div role="grid"><div role="row"><div role="columnheader">Item</div><div role="columnheader">Qty</div></div><div role="row"><div role="cell">Pen</div><input type="${type}" aria-label="Qty"></div></div>`);
    const start = Date.now();
    await act.fill(page, { name: 'Qty', row: 'Pen', column: 'Qty', value: '4' });
    assert.ok(Date.now() - start < 3_000, `${type}: ${Date.now() - start} ms`);
    assert.equal(await page.locator('input').inputValue(), '4');
  }
});

test('fill picks an option on a combobox button', { timeout: 30_000 }, async (t) => {
  const page = await dropdownPage(t);
  await act.fill(page, { role: 'combobox', name: 'Size', value: 'Large', timeout: 2_000 });
  assert.equal(await page.getByRole('combobox', { name: 'Size' }).textContent(), 'Large');
});

test('fill picks an option on a read-only input combobox', { timeout: 30_000 }, async (t) => {
  const page = await dropdownPage(t);
  await act.fill(page, { role: 'combobox', name: 'Stage', value: 'Won', timeout: 2_000 });
  assert.equal(await page.getByRole('combobox', { name: 'Stage' }).inputValue(), 'Won');
});

test('fill on a dropdown with no such option lists the options', { timeout: 30_000 }, async (t) => {
  const page = await dropdownPage(t);
  await assert.rejects(act.fill(page, { role: 'combobox', name: 'Size', value: 'Huge', timeout: 1_000 }),
    (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.options.join() === 'Small,Large');
});

test('fill refuses a read-only combobox that holds a selection, and leaves it as it was', { timeout: 30_000 }, async (t) => {
  const page = await dropdownPage(t);
  await assert.rejects(act.fill(page, { role: 'combobox', name: 'Owner', value: 'Bo Chen', timeout: 2_000 }),
    (e) => e.code === 'SELECTION_HELD' && e.evidence.holds === 'Ann Lee' && e.evidence.clear === 'Clear Owner Selection');
  assert.equal(await page.getByRole('combobox', { name: 'Owner' }).inputValue(), 'Ann Lee');
  assert.equal(await page.getByRole('combobox', { name: 'Owner' }).getAttribute('aria-expanded'), 'false');
});

// No org: sf_fill's frame scope (the iframe's body, as scopeOf builds it) keeps the popup lookups in that frame.
const framed = async (t) => {
  const page = await localPage(t);
  await page.setContent(`<iframe srcdoc="${dropdowns.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>`);
  const scope = page.locator('iframe').contentFrame().locator('body');
  await scope.getByRole('combobox', { name: 'Size' }).waitFor();
  return scope;
};

test('fill picks an option on a combobox button inside an iframe', { timeout: 30_000 }, async (t) => {
  const scope = await framed(t);
  await act.fill(scope, { role: 'combobox', name: 'Size', value: 'Large', timeout: 2_000 });
  assert.equal(await scope.getByRole('combobox', { name: 'Size' }).textContent(), 'Large');
});

test('fill on a dropdown in an iframe with no such option names the box', { timeout: 30_000 }, async (t) => {
  const scope = await framed(t);
  await assert.rejects(act.fill(scope, { role: 'combobox', name: 'Size', value: 'Huge', timeout: 1_000 }),
    (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.name === 'Size' && !('apiName' in e.evidence) && e.evidence.options.join() === 'Small,Large');
});

// No org: the "Clear ... Selection" search keeps to the box's own component, so another field's button is never taken.
const owner = `<div><input readonly role="combobox" aria-label="Owner" aria-controls="ob" aria-expanded="false" value="Ann Lee"><button aria-label="Clear Owner Selection">x</button></div>
  <div role="listbox" id="ob" hidden><div role="option">Bo Chen</div></div>`;
const held = (body) => `<main>${body}</main><script>
  const x = document.querySelector('x-pick');
  if (x) x.attachShadow({ mode: 'open' }).innerHTML = '<button role="combobox" aria-label="Size" aria-controls="sb" aria-expanded="false">Small</button><div role="listbox" id="sb" hidden><div role="option">Large</div></div>';
  const y = document.querySelector('y-lookup');
  if (y) y.attachShadow({ mode: 'open' }).innerHTML = '<input readonly role="combobox" aria-label="Owner" value="Ann Lee">';
  for (const box of [...document.querySelectorAll('[aria-controls]'), ...(x ? x.shadowRoot.querySelectorAll('[aria-controls]') : [])]) {
    const list = box.getRootNode().getElementById(box.getAttribute('aria-controls'));
    box.addEventListener('click', () => { list.hidden = false; box.setAttribute('aria-expanded', 'true'); });
    for (const o of list.children) o.addEventListener('click', () => { if (box.localName === 'button') box.textContent = o.textContent; else box.value = o.textContent; list.hidden = true; box.setAttribute('aria-expanded', 'false'); });
  }
</script>`;
const heldPage = async (t, body) => { const page = await localPage(t); await page.goto(`data:text/html,${encodeURIComponent(held(body))}`); return page; };

test('fill on a plain picklist in its own component is not SELECTION_HELD for a held lookup elsewhere on the page', { timeout: 30_000 }, async (t) => {
  let page = await heldPage(t, `<x-pick></x-pick>${owner}`); // the picklist in a shadow root
  await act.fill(page, { role: 'combobox', name: 'Size', value: 'Large', timeout: 2_000 });
  assert.equal(await page.getByRole('combobox', { name: 'Size' }).textContent(), 'Large');
  page = await heldPage(t, `<c-pick><button role="combobox" aria-label="Tier" aria-controls="tb" aria-expanded="false">Bronze</button>
    <div role="listbox" id="tb" hidden><div role="option">Gold</div></div></c-pick><y-lookup></y-lookup><button aria-label="Clear Owner Selection">x</button>`);
  // ^ in a light-DOM c- host, beside a lookup whose box is in its shadow root and whose clear button is not
  await act.fill(page, { role: 'combobox', name: 'Tier', value: 'Gold', timeout: 2_000 });
  assert.equal(await page.getByRole('combobox', { name: 'Tier' }).textContent(), 'Gold');
});

// A namespaced package's host (any tag with a -) bounds the walk as a lightning- or c- host does.
test('fill on a held box in a namespaced or lightning- host is not SELECTION_HELD for a lookup\'s clear button outside it', { timeout: 30_000 }, async (t) => {
  for (const host of ['acme-pick', 'lightning-pick']) {
    const page = await heldPage(t, `<${host}><input readonly role="combobox" aria-label="Tier" aria-controls="tb" aria-expanded="false" value="Bronze">
      <div role="listbox" id="tb" hidden><div role="option">Gold</div></div></${host}><y-lookup></y-lookup><button aria-label="Clear Owner Selection">x</button>`);
    await act.fill(page, { role: 'combobox', name: 'Tier', value: 'Gold', timeout: 2_000 });
    assert.equal(await page.getByRole('combobox', { name: 'Tier' }).inputValue(), 'Gold', host);
  }
});

// Both sit in the slot of a card inside the wrapper: the composed parent meets the card first and would stop there.
test('fill finds the clear button of a held box that a wrapper component slots into another one, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<c-wrap><input readonly role="combobox" aria-label="Lead" value="Cy Dor"><button aria-label="Clear Lead Selection">x</button></c-wrap>');
  await page.evaluate(() => {
    document.querySelector('c-wrap').attachShadow({ mode: 'open' }).innerHTML = '<x-card><slot></slot></x-card>';
  });
  await assert.rejects(act.fill(page, { role: 'combobox', name: 'Lead', value: 'Di Eng', timeout: 2_000 }), (e) => e.code === 'SELECTION_HELD' && e.evidence.clear === 'Clear Lead Selection');
});

test('fill finds a clear button in the same wrapper as a sibling combobox', { timeout: 30_000 }, async (t) => {
  const page = await heldPage(t, `<div><input readonly role="combobox" aria-label="Lead" aria-controls="lb" aria-expanded="false" value="Cy Dor"><input role="combobox" aria-label="Contact"><button aria-label="Clear Lead Selection">x</button></div>
    <div role="listbox" id="lb" hidden><div role="option">Di Eng</div></div>`);
  await assert.rejects(act.fill(page, { role: 'combobox', name: 'Lead', value: 'Di Eng', timeout: 2_000 }),
    (e) => e.code === 'SELECTION_HELD' && e.evidence.holds === 'Cy Dor' && e.evidence.clear === 'Clear Lead Selection');
});

test('fill on a held box whose name is part of a word in a bulk button is not SELECTION_HELD', { timeout: 30_000 }, async (t) => {
  const page = await heldPage(t, `<div><input readonly role="combobox" aria-label="Re" aria-controls="rb" aria-expanded="false" value="Old"><input aria-label="Search">
    <table><tr><td>row</td></tr></table><button>Remove Selected</button></div>
    <div role="listbox" id="rb" hidden><div role="option">New</div></div>`);
  await act.fill(page, { role: 'combobox', name: 'Re', value: 'New', timeout: 2_000 });
  assert.equal(await page.getByRole('combobox', { name: 'Re' }).inputValue(), 'New');
});

test('fill matches a held box\'s name with regex characters as a whole word in its clear button', { timeout: 30_000 }, async (t) => {
  const page = await heldPage(t, `<div><input readonly role="combobox" aria-label="Lead (Main)" aria-controls="lb" aria-expanded="false" value="Cy Dor"><input role="combobox" aria-label="Contact"><button aria-label="Clear Lead (Main) Selection">x</button></div>
    <div role="listbox" id="lb" hidden><div role="option">Di Eng</div></div>`);
  await assert.rejects(act.fill(page, { role: 'combobox', name: 'Lead (Main)', value: 'Di Eng', timeout: 2_000 }),
    (e) => e.code === 'SELECTION_HELD' && e.evidence.clear === 'Clear Lead (Main) Selection');
});

test('fill on an empty combobox is not SELECTION_HELD for a table\'s bulk button in the same card', { timeout: 30_000 }, async (t) => {
  const page = await heldPage(t, `<div><input readonly role="combobox" aria-label="Status" aria-controls="fb" aria-expanded="false" value=""><input aria-label="Search">
    <table><tr><td>row</td></tr></table><button>Remove Selected</button></div>
    <div role="listbox" id="fb" hidden><div role="option">Open</div></div>`);
  await act.fill(page, { role: 'combobox', name: 'Status', value: 'Open', timeout: 2_000 });
  assert.equal(await page.getByRole('combobox', { name: 'Status' }).inputValue(), 'Open');
});

test('fill on a filter combobox showing a value is not SELECTION_HELD for a table\'s bulk button in the same card', { timeout: 30_000 }, async (t) => {
  const page = await heldPage(t, `<div><input readonly role="combobox" aria-label="Status" aria-controls="fb" aria-expanded="false" value="All"><input aria-label="Search">
    <table><tr><td>row</td></tr></table><button>Remove Selected</button></div>
    <div role="listbox" id="fb" hidden><div role="option">Open</div></div>`);
  await act.fill(page, { role: 'combobox', name: 'Status', value: 'Open', timeout: 2_000 });
  assert.equal(await page.getByRole('combobox', { name: 'Status' }).inputValue(), 'Open');
});

test('fill counts a "Remove selected option" button as the clear button', { timeout: 30_000 }, async (t) => {
  const page = await heldPage(t, `<div><input readonly role="combobox" aria-label="Account" aria-controls="ab" aria-expanded="false" value="Acme"><button aria-label="Remove selected option">x</button></div>
    <div role="listbox" id="ab" hidden><div role="option">Initech</div></div>`);
  await assert.rejects(act.fill(page, { role: 'combobox', name: 'Account', value: 'Initech', timeout: 2_000 }),
    (e) => e.code === 'SELECTION_HELD' && e.evidence.holds === 'Acme' && e.evidence.clear === 'Remove selected option');
});

test('fill refuses a button combobox that shows a selection beside its clear button', { timeout: 30_000 }, async (t) => {
  const page = await heldPage(t, `<div><button role="combobox" aria-label="Owner">Ann Lee</button><button aria-label="Clear Owner Selection">x</button></div>`);
  await assert.rejects(act.fill(page, { role: 'combobox', name: 'Owner', value: 'Bo Chen', timeout: 2_000 }),
    (e) => e.code === 'SELECTION_HELD' && e.evidence.holds === 'Ann Lee' && e.evidence.clear === 'Clear Owner Selection');
});

test('fill on an empty read-only combobox beside a "Clear Selection" button picks the option', { timeout: 30_000 }, async (t) => {
  const page = await heldPage(t, `<div><input readonly role="combobox" aria-label="Region" aria-controls="rb" aria-expanded="false" value=""><button aria-label="Clear Selection">x</button></div>
    <div role="listbox" id="rb" hidden><div role="option">West</div></div>`);
  await act.fill(page, { role: 'combobox', name: 'Region', value: 'West', timeout: 2_000 });
  assert.equal(await page.getByRole('combobox', { name: 'Region' }).inputValue(), 'West');
});

test('fill on a combobox that stays disabled is FIELD_NOT_EDITABLE in under 2 s', { timeout: 30_000 }, async (t) => {
  const page = await dropdownPage(t);
  const start = Date.now();
  await assert.rejects(act.fill(page, { role: 'combobox', name: 'Model', value: 'x', timeout: 5_000 }), (e) => e.code === 'FIELD_NOT_EDITABLE' && e.evidence.disabled === true);
  assert.ok(Date.now() - start < 2_000, `took ${Date.now() - start} ms`);
});

test('fill on a disabled box that a component replaces during the 0.5 s poll is FIELD_NOT_EDITABLE in under 2 s', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent('<div id="w"><input aria-label="Model" disabled></div>')}`);
  // The old box goes at 100 ms and its disabled replacement renders only at 3 s: a look must not wait the whole timeout.
  await page.evaluate(() => { setTimeout(() => { document.getElementById('w').innerHTML = ''; }, 100); setTimeout(() => { document.getElementById('w').innerHTML = '<input aria-label="Model" disabled>'; }, 3_000); });
  const start = Date.now();
  await assert.rejects(act.fill(page, { name: 'Model', value: 'x', timeout: 10_000 }), (e) => e.code === 'FIELD_NOT_EDITABLE' && e.evidence.disabled === true);
  assert.ok(Date.now() - start < 2_000, `took ${Date.now() - start} ms`);
});

test('fill on a disabled box doubled during the 0.5 s poll throws the strict-mode error, not FIELD_NOT_EDITABLE', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent('<div id="w"><input aria-label="Model" disabled></div>')}`);
  // A re-render leaves two matching boxes mid-poll: only a timed-out look keeps the last read.
  await page.evaluate(() => setTimeout(() => { document.getElementById('w').insertAdjacentHTML('beforeend', '<input aria-label="Model" disabled>'); }, 300));
  await assert.rejects(act.fill(page, { name: 'Model', value: 'x', timeout: 10_000 }), (e) => e.code !== 'FIELD_NOT_EDITABLE' && /strict mode violation/.test(e.message));
});

test('fill on a combobox button enabled 200 ms after the call waits for it and picks', { timeout: 30_000 }, async (t) => {
  const page = await dropdownPage(t);
  await page.evaluate(() => setTimeout(() => { document.querySelector('[aria-controls=rb]').disabled = false; }, 200));
  await act.fill(page, { role: 'combobox', name: 'Region', value: 'South', timeout: 5_000 });
  assert.equal(await page.getByRole('combobox', { name: 'Region' }).textContent(), 'South');
});

test('fill on an aria-disabled combobox button is FIELD_NOT_EDITABLE and never opens it', { timeout: 30_000 }, async (t) => {
  const page = await dropdownPage(t);
  await assert.rejects(act.fill(page, { role: 'combobox', name: 'Tier', value: 'Gold', timeout: 5_000 }),
    (e) => e.code === 'FIELD_NOT_EDITABLE' && e.evidence.disabled === true && e.evidence.name === 'Tier');
  assert.equal(await page.getByRole('combobox', { name: 'Tier' }).getAttribute('aria-expanded'), 'false');
  assert.equal(await page.getByRole('combobox', { name: 'Tier' }).textContent(), 'Bronze');
});

test('fill on a read-only textarea is FIELD_NOT_EDITABLE after 0.5 s', { timeout: 30_000 }, async (t) => {
  const page = await dropdownPage(t);
  await assert.rejects(act.fill(page, { name: 'Requirements', value: 'zzz', timeout: 5_000 }), (e) => e.code === 'FIELD_NOT_EDITABLE' && e.evidence.readOnly === true);
});

test('fill on an aria-disabled text input is FIELD_NOT_EDITABLE and leaves it as it was', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent('<input aria-label="Notes" aria-disabled="true" value="old">')}`);
  await assert.rejects(act.fill(page, { name: 'Notes', value: 'new', timeout: 5_000 }), (e) => e.code === 'FIELD_NOT_EDITABLE' && e.evidence.disabled === true);
  assert.equal(await page.getByRole('textbox', { name: 'Notes' }).inputValue(), 'old');
});

test('fill on a text input inside an aria-disabled group is FIELD_NOT_EDITABLE, as setPicklist reads it', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent('<div role="group" aria-disabled="true"><input aria-label="Notes" value="old"></div>')}`);
  await assert.rejects(act.fill(page, { name: 'Notes', value: 'new', timeout: 5_000 }), (e) => e.code === 'FIELD_NOT_EDITABLE' && e.evidence.disabled === true);
  assert.equal(await page.getByRole('textbox', { name: 'Notes' }).inputValue(), 'old');
});

test('fill on a dropdown waits for text a component shows a moment after the pick', { timeout: 30_000 }, async (t) => {
  const page = await dropdownPage(t);
  await act.fill(page, { role: 'combobox', name: 'Delay', value: 'Late', timeout: 2_000 });
  assert.equal(await page.getByRole('combobox', { name: 'Delay' }).textContent(), 'Late');
});

test('fill picks a dropdown option in a dialog under aria-hidden', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<div aria-hidden="true"><div role="dialog" aria-modal="true" aria-label="Drawn"><div class="slds-modal__content">
    <label id="sl">Size</label><button role="combobox" aria-labelledby="sl" aria-controls="sb" aria-expanded="false"
      onclick="document.getElementById('sb').hidden = false; this.setAttribute('aria-expanded', 'true')">Small</button>
    <div role="listbox" id="sb" hidden><div role="option" onclick="this.closest('.slds-modal__content').querySelector('button').textContent = 'Large'">Large</div></div>
  </div></div></div>`);
  const m = await modal.find({ page }, { timeout: 2_000, body: true });
  assert.ok(m.hiddenBy);
  await act.fill(m, { role: 'combobox', name: 'Size', value: 'Large', timeout: 2_000 });
  assert.equal(await page.locator('button').textContent(), 'Large');
});

test('fill on an editable combobox presses it and types, as before', { timeout: 30_000 }, async (t) => {
  const page = await dropdownPage(t);
  await act.fill(page, { role: 'combobox', name: 'Company', value: 'Acme', timeout: 2_000 });
  assert.equal(await page.getByRole('combobox', { name: 'Company' }).inputValue(), 'Acme');
  assert.equal(await page.evaluate(() => window.pressed), true);
});

// No org: an open utility panel or docked composer is a dialog too, and sits after the App Launcher's modal in the
// page, so "the last dialog" picked the panel; a true modal (aria-modal) is the newest one while it shows.
test('modal.find takes an open aria-modal dialog over a later non-modal one, and a non-modal one alone', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent(`<main></main><div role="dialog" aria-modal="true" aria-label="App Launcher" id="m"><input aria-label="Search apps"></div>
    <footer><div role="dialog" aria-label="SF UI Utility"><input aria-label="Utility note"></div></footer>`)}`);
  assert.equal(await (await modal.find({ page })).getAttribute('aria-label'), 'App Launcher');
  await page.evaluate(() => document.getElementById('m').remove());
  assert.equal(await (await modal.find({ page }, { timeout: 2_000 })).getAttribute('aria-label'), 'SF UI Utility');
});

// No org: LightningAlert and LightningConfirm draw role="alertdialog", not dialog, so find and open missed them (F-fixtures-4).
test('modal.find and modal.open take an alertdialog, over a later non-modal dialog too, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<main></main><section role="alertdialog" aria-modal="true" aria-label="SFUIC Alert"><div class="slds-modal__content">SFUIC alert message</div><button>OK</button></section>
    <footer><div role="dialog" aria-label="SF UI Utility"><input aria-label="Utility note"></div></footer>`);
  assert.equal(await (await modal.find({ page }, { timeout: 2_000, body: true })).getAttribute('aria-label'), 'SFUIC Alert');
  await page.setContent('<section role="alertdialog" aria-label="SFUIC Confirm"><button>OK</button><button>Cancel</button></section>');
  assert.equal(await (await modal.open({ page }, { timeout: 500 })).getAttribute('aria-label'), 'SFUIC Confirm');
});

// No org: a dialog the page hides because a newer one opened over it may come later in the DOM than the shown one (R7);
// an aria-modal dialog under aria-hidden still beats a shown non-modal one (a utility panel on an Aura template page).
test('modal.find takes a shown dialog over a later one under aria-hidden, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<section role="alertdialog" aria-modal="true" aria-label="Front"><button>OK</button></section>
    <div aria-hidden="true"><div role="dialog" aria-modal="true" aria-label="Back"><input aria-label="Name"></div></div>`);
  const m = await modal.find({ page }, { timeout: 2_000 });
  assert.equal(await m.getAttribute('aria-label'), 'Front');
  assert.equal(m.hiddenBy, undefined);
  await page.setContent(`<div aria-hidden="true"><div role="dialog" aria-modal="true" aria-label="Drawn"><input aria-label="Name"></div></div>
    <footer><div role="dialog" aria-label="SF UI Utility"><input aria-label="Utility note"></div></footer>`);
  assert.equal(await (await modal.find({ page }, { timeout: 2_000 })).getAttribute('aria-label'), 'Drawn');
});

// No org: a second stacked panel on an Aura template page sets aria-hidden on div.viewport, which holds both dialogs
// (F-fixtures-26). find still takes the drawn dialog, a click reaches inside it, and read gives its text and the hider.
test('modal.find, act.click and modal.read reach a drawn dialog under aria-hidden, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<div class="viewport" aria-hidden="true"><main>Record page</main>
    <div role="dialog" aria-modal="true" aria-label="Shell" class="slds-modal"></div>
    <div role="dialog" aria-modal="true" aria-label="New SFUIC Aura" class="slds-modal"><h2>New SFUIC Aura</h2>
      <div class="slds-modal__content"><input aria-label="Aura Name">
        <label for="code"><abbr title="required" aria-hidden="true">*</abbr>Aura Code</label><input id="code" required>
        <div role="group" aria-labelledby="story"><span id="story"><abbr title="required" aria-hidden="true">*</abbr>Aura Story</span><div role="toolbar"><button>Bold</button></div><div class="read" style="min-height:40px">Tell it</div></div>
      </div><button onclick="this.textContent='Cancelled'">Cancel</button></div></div>
    <div role="dialog" aria-label="Hidden copy" style="display:none"><input></div>`);
  const m = await modal.find({ page }, { timeout: 2_000, body: true });
  assert.equal(await m.getAttribute('aria-label'), 'New SFUIC Aura');
  assert.equal(m.hiddenBy, '<div class="viewport">');
  const r = await modal.read(m, (l) => l.ariaSnapshot());
  assert.equal(r.hiddenBy, '<div class="viewport">');
  assert.match(r.text, /New SFUIC Aura/);
  // A required box's aria-hidden "*" leads its name under includeHidden (R4): fill by the label still finds it.
  await act.fill(m, { name: 'Aura Code', value: 'A-1', timeout: 2_000 });
  assert.equal(await page.locator('#code').inputValue(), 'A-1');
  await page.evaluate(() => document.querySelector('#story ~ .read').addEventListener('click', (e) => { e.target.outerHTML = '<div role="textbox" aria-label="Aura Story" contenteditable="true" style="min-height:40px" oninput="window.typed = this.textContent"></div>'; }));
  await act.fill(m, { name: 'Aura Story', value: 'Once', timeout: 2_000 });
  assert.equal(await page.evaluate(() => window.typed), 'Once');
  await act.click(m, { name: 'Cancel', timeout: 2_000 });
  assert.equal(await m.getByText('Cancelled').count(), 1);
  await m.evaluate((d) => { d.innerHTML += '<button title="Cancel and close" onclick="this.closest(\'[role=dialog]\').remove()">Cancel and close</button>'; });
  await modal.close(m, { timeout: 2_000 });
  assert.equal(await page.getByText('New SFUIC Aura').count(), 0, 'closed');
  // Control: a dialog in the accessibility tree is read by its snapshot and carries no hiddenBy.
  await page.setContent('<div role="dialog" aria-modal="true" aria-label="Plain"><input aria-label="Name"></div>');
  const plain = await modal.find({ page }, { timeout: 2_000 });
  assert.equal(plain.hiddenBy, undefined);
  assert.match((await modal.read(plain, (l) => l.ariaSnapshot())).snapshot, /textbox "Name"/);
});

test('modal.close names the dialog still showing behind the one it closed, no org', { timeout: 90_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const full = 'style="position:fixed;inset:0;background:#fff"'; // over the page's middle, as a modal's own layer is
  const one = (label, gone, modal_ = 'aria-modal="true"') => `<div role="dialog" ${full} ${modal_} aria-label="${label}"><button onclick="setTimeout(() => this.parentNode.remove(), ${gone})">Close</button></div>`;
  await page.setContent(one('File one', 0) + one('File two', 0));
  const close = async () => modal.close(await modal.find({ page }, { timeout: 2_000 }), { timeout: 2_000 });
  assert.deepEqual(await close(), { behind: 'File one' });
  assert.equal(await close(), undefined, 'none behind');
  // Whatever its attributes, one that covers the page is behind: two full-page dialogs with no aria-modal.
  await page.setContent(one('File one', 0, '') + one('File two', 0, ''));
  assert.deepEqual(await close(), { behind: 'File one' }, 'not modal');
  await page.setContent(`<div role="dialog" aria-modal="true" ${full}></div>${one('File', 0)}`);
  assert.deepEqual(await close(), { behind: 'a dialog with no name' });
  // A dialog's own outer frame, gone a moment after it, is not another dialog.
  await page.setContent('<div role="dialog" aria-label="Frame" style="position:fixed;inset:0">File<div role="dialog" aria-label="Player"><button onclick="this.parentNode.remove(); setTimeout(() => document.querySelector(\'[role=dialog]\').remove(), 300)">Close</button></div></div>');
  assert.equal(await close(), undefined, 'its own frame');
  // A modal layer of its own that fades, and a dialog that opens as it closes, before a panel that was there.
  await page.setContent(`<div role="dialog" aria-modal="true" ${full} aria-label="Backdrop">Back</div><div role="dialog" aria-modal="true" ${full} aria-label="File"><button onclick="this.parentNode.remove(); setTimeout(() => document.querySelector('[role=dialog]').remove(), 300)">Close</button></div>`);
  assert.equal(await close(), undefined, 'its own layer');
  await page.setContent(`<div role="dialog" aria-modal="true" aria-label="File"><button onclick="this.parentNode.outerHTML = '<div role=dialog aria-label=Survey style=position:fixed;inset:0>How was it?</div>'">Close</button></div><div role="dialog" aria-label="Notes" style="position:fixed;right:0;bottom:0">Note</div>`);
  assert.deepEqual(await close(), { behind: 'Survey' });
  // A panel or an alert beside it is not behind it, and there is no wait for it to go.
  for (const role of ['dialog', 'alertdialog']) {
    await page.setContent(`<div role="${role}" aria-label="Notes" style="position:fixed;bottom:0">Note</div>${one('File', 0)}`);
    const m = await modal.find({ page }, { timeout: 2_000 });
    const t0 = Date.now();
    assert.equal(await modal.close(m, { timeout: 2_000 }), undefined, `a ${role} beside`);
    assert.ok(Date.now() - t0 < 900, `took ${Date.now() - t0} ms`);
  }
  // A label in the dialog's own shadow root, where synthetic shadow refuses getElementById.
  await page.setContent('<c-box></c-box>');
  await page.evaluate(() => {
    ShadowRoot.prototype.getElementById = () => { throw new Error('Disallowed method "getElementById" on ShadowRoot.'); };
    document.querySelector('c-box').attachShadow({ mode: 'open' }).innerHTML = '<div role="dialog" aria-labelledby="t:0"><b id="t:0">File preview</b></div>';
  });
  assert.equal(await modal.nameOf(page.getByRole('dialog')), 'File preview');
  // A name that cannot be read is no name; any other fault is thrown.
  await assert.rejects(modal.nameOf({ evaluate: async () => { throw new TypeError('a bug'); } }), TypeError);
  assert.equal(await modal.nameOf({ evaluate: async () => { throw new Error('Execution context was destroyed'); } }), 'a dialog with no name', 'a navigation');
});

test('modal.close presses the only OK of a notice, and refuses a dialog with a choice or no button, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const close = async (buttons) => {
    await page.setContent(`<div role="dialog" aria-label="Notice">Read me${buttons.map((b) => `<button onclick="document.body.dataset.pressed='${b}'; this.parentNode.remove()">${b}</button>`).join('')}</div>`);
    return modal.close(await modal.find({ page }, { timeout: 2_000 }), { timeout: 1_000 });
  };
  for (const only of ['OK', 'Close error dialog']) {
    assert.equal(await close([only]), undefined);
    assert.equal(await page.evaluate(() => document.body.dataset.pressed), only);
  }
  const refused = (buttons) => (e) => { assert.deepEqual([e.code, e.evidence], ['ACTION_NOT_AVAILABLE', { dialog: 'Notice', buttons }]); return true; };
  await assert.rejects(close(['Delete', 'OK']), refused(['Delete', 'OK']));
  await assert.rejects(close([]), refused([]));
  assert.equal(await page.getByRole('dialog').count(), 1, 'a refused dialog stays');
});

test('modal.find takes a non-modal panel painted over the form it hid, not one under that form, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const pageOf = (z) => `<div aria-hidden="true"><div role="dialog" aria-modal="true" aria-label="New Task" style="position:fixed;inset:0;z-index:2;background:#fff">Comments</div></div>
    <div role="dialog" aria-label="Quick Text" style="position:fixed;left:50px;top:50px;width:300px;height:200px;z-index:${z};background:#eee">Pick</div>`;
  const found = async (z) => { await page.setContent(pageOf(z)); return (await modal.find({ page }, { timeout: 2_000 })).getAttribute('aria-label'); };
  assert.equal(await found(3), 'Quick Text', 'over the form');
  assert.equal(await found(1), 'New Task', 'under the form');
  // A utility panel beside the form, later in the page, is not the panel over it.
  await page.setContent(`${pageOf(3)}<div role="dialog" aria-label="Notes" style="position:fixed;right:0;bottom:0;width:50px;height:20px;z-index:1">N</div>`);
  assert.equal(await (await modal.find({ page }, { timeout: 2_000 })).getAttribute('aria-label'), 'Quick Text', 'each panel is tried');
  // Synthetic shadow answers an Aura node's parentNode with one far above the real one.
  await page.setContent(pageOf(3).replace('Pick', '<p style="margin:0;height:200px">Pick</p>'));
  await page.evaluate(() => Object.defineProperty(document.querySelector('p'), 'parentNode', { get: () => document.body }));
  assert.equal(await (await modal.find({ page }, { timeout: 2_000 })).getAttribute('aria-label'), 'Quick Text', 'an Aura panel');
});

test('a step in the newest dialog follows it when another replaces it or closes before it, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const box = (label, body, modal_ = true) => `<div role="dialog" ${modal_ ? 'aria-modal="true"' : ''} aria-label="${label}">${body}</div>`;
  // The dialogs before, and 400 ms after the step began.
  const start = async (before, after) => {
    await page.setContent(`<main id="m">${before}</main>`);
    const m = await modal.find({ page }, { timeout: 2_000 });
    await page.evaluate((h) => { setTimeout(typeof h === 'string' ? () => { document.getElementById('m').innerHTML = h; } : () => document.querySelector('[role=dialog]').remove(), 400); }, after ?? null);
    return m;
  };
  const next = box('Second', '<button onclick="document.body.dataset.pressed = 1">Save</button><p>Item Name</p>');
  const timed = async (run) => { const t0 = Date.now(); await run(); assert.ok(Date.now() - t0 < 3_000, `took ${Date.now() - t0} ms`); };
  const covers = `<div aria-hidden="true">${box('First', 'Pick a type')}</div>${next}`;
  const first = await start(box('First', 'Pick a type'), covers);
  await timed(() => act.click(first, { name: 'Save', timeout: 5_000 }));
  assert.equal(await page.evaluate(() => document.body.dataset.pressed), '1');
  const waiting = await start(box('First', 'Pick a type'), covers);
  await timed(() => act.waitFor(waiting, { text: 'Item Name', timeout: 5_000 }));
  // The second of two shown dialogs, when the first closes and the button draws after that.
  const late = await start(box('Alert', 'Read me', false) + box('Form', '<p>Loading</p>', false));
  await page.evaluate(() => { setTimeout(() => { document.querySelector('[aria-label=Form]').innerHTML = '<button>Cancel</button>'; }, 700); });
  await timed(() => act.click(late, { name: 'Cancel', timeout: 5_000 }));
  // The first of two closed: the second is still the dialog that was found.
  await page.setContent(box('Alert', 'Read me', false) + box('Form', 'Loading', false));
  const second = await modal.find({ page }, { timeout: 2_000 });
  await page.evaluate(() => document.querySelector('[role=dialog]').remove());
  assert.equal(await second.getAttribute('aria-label', { timeout: 1_000 }), 'Form');
  // A row too, which its own loop waits for.
  const inRow = await start(box('First', 'Pick a type'), `<div aria-hidden="true">${box('First', 'Pick a type')}</div>${box('Second', '<table><tr><td>Item One</td><td><button onclick="document.body.dataset.pressed = 2">Edit</button></td></tr></table>')}`);
  await timed(() => act.click(inRow, { name: 'Edit', row: 'Item One', timeout: 5_000 }));
  assert.equal(await page.evaluate(() => document.body.dataset.pressed), '2');
  // gone stays with the dialog the wait began in: a panel that opens over it does not make its text gone.
  await page.setContent(box('Form', 'Working'));
  const saving = await modal.find({ page }, { timeout: 2_000 });
  await page.evaluate((h) => document.body.insertAdjacentHTML('beforeend', h), box('Panel', 'Pick'));
  await assert.rejects(act.waitFor(saving, { text: 'Working', gone: true, timeout: 1_500 }), { code: 'TIMEOUT' });
  // Control: nothing replaced it, so a miss is still a miss, read from it.
  await page.setContent(box('Only', '<button>Save</button>'));
  await assert.rejects(act.click(await modal.find({ page }, { timeout: 2_000 }), { name: 'Send', timeout: 1_000 }), (e) => e.code === 'NOT_FOUND' && /Save/.test(e.evidence.snapshot));
});

test('a step in a dialog outlives a navigation, and a fill works in the dialog it followed, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const dialog = (body) => `<div role="dialog" aria-modal="true" aria-label="Form">${body}</div>`;
  // Ten loads in a row, so that some land inside a read of the newest dialog.
  await page.route('https://nav.test/**', (r) => { const n = Number(new URL(r.request().url()).pathname.slice(1));
    r.fulfill({ contentType: 'text/html', body: n < 10 ? `${dialog('Saving')}<script>setTimeout(() => location.replace('/${n + 1}'), 60)</script>` : dialog('Done') }); });
  await page.goto('https://nav.test/0');
  await act.waitFor(await modal.find({ page }, { timeout: 2_000 }), { text: 'Done', timeout: 10_000 });
  // A read that a navigation cuts is made again, not an error: the first look, and the look for a newer dialog.
  await page.setContent(dialog('Saving'));
  const held = await modal.find({ page }, { timeout: 2_000 });
  const locators = Object.getPrototypeOf(page.locator('a'));
  const cutOnce = (message) => { const m = t.mock.method(locators, 'evaluateAll', async () => { m.mock.restore(); throw new Error(message); }); };
  const swapped = 'locator.evaluateAll: Execution context was destroyed, most likely because of a navigation';
  cutOnce(swapped);
  assert.equal(await held.newer(), null);
  cutOnce(swapped);
  assert.equal((await modal.find({ page }, { timeout: 2_000 })).mark, held.mark);
  cutOnce('a bug');
  await assert.rejects(held.newer(), /a bug/);
  // The second dialog holds a Rich Text Area not opened yet, then a picklist while the page hides it: both are found in it.
  const swap = async (first, second) => {
    await page.setContent(`<main id="m">${dialog(first)}</main>`);
    const m = await modal.find({ page }, { timeout: 2_000 });
    await page.evaluate((h) => { setTimeout(() => { document.getElementById('m').innerHTML = h; }, 300); }, second);
    return m;
  };
  const rich = `<div role="group" aria-label="Notes" style="width:300px;height:200px"><div role="toolbar" style="height:30px">B</div><div id="area" style="height:150px"
    onclick="if (!this.firstChild) { this.innerHTML = '<div role=textbox aria-label=Notes contenteditable=true style=height:100px></div>'; this.firstChild.focus(); }"></div></div>`;
  await act.fill(await swap('First', dialog(rich)), { name: 'Notes', value: 'Hello', timeout: 3_000 });
  assert.equal(await page.locator('[contenteditable]').innerText(), 'Hello');
  const list = `<div aria-hidden="true">${dialog(`<button role="combobox" aria-label="Kind" onclick="this.nextElementSibling.hidden = false">Todo</button>
    <div role="listbox" aria-label="Kind" hidden><div role="option" onclick="const l = this.parentNode; l.previousElementSibling.textContent = 'Done'; l.hidden = true">Done</div></div>`)}</div>`;
  await act.fill(await swap('First', list), { role: 'combobox', name: 'Kind', value: 'Done', timeout: 3_000 });
  assert.equal(await page.getByRole('combobox', { includeHidden: true }).innerText(), 'Done');
  await page.close();
  await assert.rejects(held.newer(), /been closed/);
});

test('a dialog replaced after its target was found, or while its header loads, is left for the new one, no org', { timeout: 60_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const dialog = (body) => `<div role="dialog" aria-modal="true" aria-label="Form">${body}</div>`;
  const draw = (body) => page.evaluate((h) => { document.getElementById('m').innerHTML = h; }, dialog(body));
  const start = async (body) => { await page.setContent(`<main id="m">${dialog(body)}</main>`); return modal.find({ page }, { timeout: 2_000 }); };
  const pressed = async (m, aim) => { const t0 = Date.now(); await act.click(m, { ...aim, timeout: 5_000 }); assert.ok(Date.now() - t0 < 4_000, `took ${Date.now() - t0} ms`); return page.evaluate(() => document.body.dataset.pressed); };
  const save = '<p>New</p><button onclick="document.body.dataset.pressed = this.previousElementSibling.textContent">Save</button>';
  await t.test('replaced right after the one Save was counted', async () => {
    const m = await start(save.replace('New', 'Old'));
    const { count } = m;
    const mock = t.mock.method(Object.getPrototypeOf(m), 'count', async function counted() { const n = await count.call(this); mock.mock.restore(); await draw('Loading'); setTimeout(() => draw(save).catch(() => {}), 300); return n; });
    assert.equal(await pressed(m, { name: 'Save' }), 'New');
  });
  // Its row shows and its header does not yet: the next dialog holds both, with the columns the other way round.
  const [act_, item] = ['<td><button onclick="document.body.dataset.pressed = \'row\'">Edit</button></td>', '<td>Item One</td>'];
  await t.test('replaced while its header loads', async () => {
    const m = await start(`<table><tr>${act_}${item}</tr></table>`);
    setTimeout(() => draw(`<table><tr><th scope="col">Item</th><th scope="col">Act</th></tr><tr>${item}${act_}</tr></table>`).catch(() => {}), 500);
    assert.equal(await pressed(m, { name: 'Edit', row: 'Item One', column: 'Act' }), 'row');
  });
  const t0 = Date.now(); // control: a header that never comes is NOT_FOUND within the time given
  await assert.rejects(act.click(await start(`<table><tr>${act_}${item}</tr></table>`), { name: 'Edit', row: 'Item One', column: 'Act', timeout: 1_000 }), (e) => e.code === 'NOT_FOUND' && /columnheaders named "Act"/.test(e.message));
  assert.ok(Date.now() - t0 < 5_000, `took ${Date.now() - t0} ms`);
  await t.test('replaced while its body draws', async () => {
    await start('<button>Close</button>');
    setTimeout(() => draw('<button>Close</button>').then(() => setTimeout(() => page.evaluate(() => { document.querySelector('[role=dialog]').innerHTML = '<label>Name <input></label>'; }).catch(() => {}), 600)), 500);
    const t1 = Date.now();
    const drawn = await modal.find({ page }, { timeout: 5_000, body: true });
    assert.equal(await drawn.locator('input').count(), 1, 'the body of the new one');
    assert.ok(Date.now() - t1 < 3_000, `took ${Date.now() - t1} ms`);
  });
});

test('a miss in a list that drew only some of its rows says so, and one in a list drawn whole does not, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  const list = (status) => `<main><div role="status">${status} • </div><table role="grid"><tr><th role="columnheader">Name</th></tr>
    <tr><td><a href="#">One</a></td></tr><tr><td><a href="#">Two</a></td></tr></table><button>New</button></main>`;
  const missed = (aim) => act.click(page.locator('main'), { ...aim, timeout: 300 }).then(() => 'clicked', (e) => `${e.code} ${/drew [^:]*/.exec(e.message)?.[0] ?? 'no hint'}`);
  await page.setContent(list('50+ items'));
  assert.equal(await missed({ role: 'link', name: 'Forty' }), 'NOT_FOUND drew 2 of 50+ rows');
  assert.equal(await missed({ row: 'Forty', role: 'link' }), 'ROW_NOT_FOUND drew 2 of 50+ rows');
  assert.equal(await missed({ name: 'Save' }), 'NOT_FOUND no hint', 'a button is not in a row that is to come');
  await page.setContent(list('30 items'));
  assert.equal(await missed({ text: 'Forty' }), 'NOT_FOUND drew 2 of 30 rows');
  await page.setContent(list('3 items selected'));
  assert.equal(await missed({ role: 'link', name: 'Forty' }), 'NOT_FOUND no hint', 'the ticked rows are not the size of the list');
  await page.setContent('<main><div role="status">3 items • </div><ul><li><a href="#">A</a></li><li><a href="#">B</a></li><li><a href="#">C</a></li></ul></main>');
  assert.equal(await missed({ role: 'link', name: 'Forty' }), 'NOT_FOUND no hint', 'cards are no rows');
  await page.setContent(list('2 items'));
  assert.equal(await missed({ role: 'link', name: 'Forty' }), 'NOT_FOUND no hint');
  assert.equal(await missed({ row: 'Forty', role: 'link' }), 'ROW_NOT_FOUND no hint');
});

test('a 1 px checkbox with its drawn box beside it and no label is clicked there, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  // As the Recycle Bin and the Add Products picker draw one.
  const html = (cls, on = '') => `<div style="position:relative;width:24px;height:24px" onclick="${on}"><input id="c" type="checkbox" aria-label="Select item 1" style="position:absolute;width:1px;height:1px;margin:0">
    <span class="${cls}" style="position:relative;z-index:1;display:block;width:24px;height:24px" onclick="document.getElementById('c').checked ^= 1"></span></div>`;
  await page.setContent(html('slds-checkbox--faux slds-checkbox_faux'));
  await act.click(page, { role: 'checkbox', name: 'Select item 1', timeout: 1_500 });
  assert.equal(await page.locator('#c').isChecked(), true);
  // One the page ticks a moment later is a click; one it does nothing with is none.
  const press = () => act.click(page, { role: 'checkbox', name: 'Select item 1', timeout: 1_500 }).then(() => 'ok', (e) => `${e.code} ${/still \w+/.exec(e.message)}`);
  const act_ = "document.getElementById('c').checked ^= 1";
  await page.setContent(html('slds-checkbox_faux').replace(act_, `setTimeout(() => { ${act_}; }, 400)`));
  assert.equal(await press(), 'ok');
  await page.setContent(html('slds-checkbox_faux').replace(act_, ''));
  assert.equal(await press(), 'CLICK_MISSED still unticked');
  await assert.rejects(act.click(page, { role: 'checkbox', name: 'Select item 1' }), /read it again before another press, which would undo/);
  const dialog = '<div role="dialog" aria-label="NAME" style="position:fixed;top:60px">Sure?</div>';
  const asks = `document.body.insertAdjacentHTML('beforeend', '${dialog.replaceAll('"', '&quot;').replace('NAME', 'Confirm')}')`;
  for (const [how, does] of [['ticks it at 1.5 s', `setTimeout(() => { ${act_}; }, 1500)`], ['asks first', asks], ['goes on', "location.hash = 'next'"],
    ['says why not', "window.dispatchEvent(new CustomEvent('force:showToast', { detail: { title: 'Full' } }))"]]) {
    await page.unrouteAll();
    await page.route('http://org.test/', (r) => r.fulfill({ contentType: 'text/html', body: html('slds-checkbox_faux').replace(act_, does) }));
    await page.goto('http://org.test/');
    assert.equal(await press(), 'ok', how);
  }
  await page.setContent(html('slds-checkbox_faux').replace(act_, '') + dialog.replace('NAME', 'Before'));
  assert.equal(await press(), 'CLICK_MISSED still unticked', 'control: a dialog that showed before is no answer');
  await page.setContent(html('slds-radio_faux').replace(act_, '').replace('type="checkbox"', 'type="radio" checked'));
  await act.click(page, { role: 'radio', name: 'Select item 1', timeout: 1_500 }); // chosen already: a press changes nothing
  await page.setContent(html('spinner'));
  await assert.rejects(act.click(page, { role: 'checkbox', name: 'Select item 1', timeout: 1_000 }), { name: 'TimeoutError' });
  assert.equal(await page.locator('#c').isChecked(), false);
});

test('a checkbox under the box its own label draws is clicked there, and one under another layer is refused, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const html = (layer) => `<label for="c" style="position:relative;display:block;width:24px;height:24px"><input id="c" type="checkbox" style="position:absolute;margin:0;width:24px;height:24px">
    <span style="position:relative;display:block;width:24px;height:24px;background:#ccc"></span><span style="position:absolute;width:1px;height:1px;overflow:hidden">My task</span></label>${layer}`;
  await page.setContent(html(''));
  await act.click(page, { role: 'checkbox', name: 'My task', timeout: 1_500 });
  assert.equal(await page.locator('#c').isChecked(), true);
  await page.setContent(html('<div style="position:fixed;inset:0"></div>'));
  await assert.rejects(act.click(page, { role: 'checkbox', name: 'My task', timeout: 1_000 }), { name: 'TimeoutError' });
  assert.equal(await page.locator('#c').isChecked(), false);
  await page.setContent(html('').replace('type="checkbox"', 'type="radio"'));
  await act.click(page, { role: 'radio', name: 'My task', timeout: 1_500 });
  assert.equal(await page.locator('#c').isChecked(), true);
  // A disabled one is refused, as a user finds it.
  await page.setContent(html('').replace('type="checkbox"', 'type="checkbox" disabled'));
  await assert.rejects(act.click(page, { role: 'checkbox', name: 'My task', timeout: 1_000 }), { code: 'CONTROL_DISABLED' });
  // A component that takes the press on the label and passes none to the input: no CLICK_MISSED.
  await page.setContent(html(''));
  await page.evaluate(() => { document.querySelector('label').addEventListener('click', (e) => { e.preventDefault(); document.body.dataset.taken = 1; }); });
  await act.click(page, { role: 'checkbox', name: 'My task', timeout: 1_500 });
  assert.equal(await page.evaluate(() => document.body.dataset.taken), '1');
  // Drawn anew between the look and the press (the mark set on a shown menu comes between them): the new one is clicked.
  await page.setContent(html('<div role="menu">Menu</div>'));
  await page.evaluate(() => { const l = document.querySelector('label');
    new MutationObserver((_, o) => { o.disconnect(); l.outerHTML = l.outerHTML; }).observe(document.querySelector('[role=menu]'), { attributes: true }); });
  await act.click(page, { role: 'checkbox', name: 'My task', timeout: 1_500 });
  assert.equal(await page.locator('#c').isChecked(), true, 'the redrawn one');
  // A layer that opens in that same moment is not the label's own, so it takes no press.
  await page.setContent(html('<div role="menu">Menu</div>'));
  await page.evaluate(() => { new MutationObserver((_, o) => { o.disconnect(); document.body.insertAdjacentHTML('beforeend', '<button style="position:fixed;inset:0" onclick="document.body.dataset.taken = 1">Delete</button>'); }).observe(document.querySelector('[role=menu]'), { attributes: true }); });
  await assert.rejects(act.click(page, { role: 'checkbox', name: 'My task', timeout: 1_000 }), { name: 'TimeoutError' });
  assert.equal(await page.evaluate(() => document.body.dataset.taken), undefined, 'the layer was not pressed');
  // A page that stops every click before the label hears it: the release on the label is no miss.
  await page.setContent(html(''));
  await page.evaluate(() => { window.addEventListener('click', (e) => { e.preventDefault(); e.stopImmediatePropagation(); }, true); });
  await act.click(page, { role: 'checkbox', name: 'My task', timeout: 1_500 });
  // Gone from the page by the look: its root is no document. The press then finds it covered, not a raw error.
  await page.setContent(html(''));
  await page.evaluate(() => { document.getElementById('c').getRootNode = () => document.createElement('i'); });
  await assert.rejects(act.click(page, { role: 'checkbox', name: 'My task', timeout: 1_000 }), { name: 'TimeoutError' });
});

test('a click that opens a menu no attribute ties to its button returns it as opened, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const menu = (id, items) => `<div role="menu" id="${id}">${items.map((i) => `<a role="menuitem" href="#">${i}</a>`).join('')}</div>`;
  await page.setContent(`<main><button aria-haspopup="true" id="row">Show Actions</button><button id="nav">Show Navigation Menu</button><button aria-haspopup="true" id="dead">Dead</button><button>Plain</button></main>${menu('old', ['Old'])}`);
  await page.evaluate((h) => {
    const add = (html) => document.body.insertAdjacentHTML('beforeend', html);
    // As a tab's menu: drawn with Loading first, its items 600 ms later.
    document.getElementById('row').onclick = () => { add('<div role="menu" id="late">Loading...</div>'); setTimeout(() => { document.getElementById('late').outerHTML = h[0]; }, 600); };
    document.getElementById('nav').onclick = () => add(h[1]);
  }, [menu('late', ['Edit', 'Delete']), menu('home', ['Home'])]);
  const opened = async (name) => (await act.click(page, { name, timeout: 2_000 })).opened;
  assert.equal(await opened('Plain'), undefined, 'the menu shown before the click is not opened by it');
  assert.equal(await opened('Show Actions'), '- menu:\n - menuitem "Edit"\n - menuitem "Delete"');
  assert.equal(await opened('Show Navigation Menu'), '- menu:\n - menuitem "Home"', 'a button that declares nothing');
  assert.equal(await opened('Dead'), undefined, 'a button that says it opens a menu and opens none');
  // Synthetic shadow hides a menu's slotted items from the page's own queries, as in a record's Show more actions.
  await page.evaluate((h) => { document.querySelector('[role=menu]').remove(); document.getElementById('dead').onclick = () => { document.body.insertAdjacentHTML('beforeend', h); document.getElementById('slotted').querySelectorAll = () => []; }; }, menu('slotted', ['Clone']));
  assert.match((await opened('Dead')) ?? '', /menuitem "Clone"/, 'slotted items');
  // Page content the click draws (a dual listbox) is no popup; a list that is a layer, by itself or in its box, is.
  const list = (at, style) => `<div ${at}><div role="listbox" aria-label="Available" ${style}><div role="option">One</div></div></div>`;
  const after = async (html, says = '') => {
    await page.setContent(`<button ${says}>Go</button>`);
    await page.evaluate((h) => { document.querySelector('button').onclick = () => document.body.insertAdjacentHTML('beforeend', h); }, html);
    const t0 = Date.now();
    return [await opened('Go'), Date.now() - t0];
  };
  assert.equal((await after(`<div role="dialog" style="position:fixed"><p>Pick</p>${list('', '')}</div>`))[0], undefined, 'a list in what the click drew');
  for (const layer of [list('style="position:absolute"', ''), list('', 'style="position:fixed"'), `<div style="position:absolute"><div>${list('', '')}</div></div>`]) assert.match((await after(layer))[0] ?? '', /listbox "Available"/);
  // The host of a shadow root is the layer; a list that is placed as a layer a moment after it draws.
  const later = async (js, says = 'aria-haspopup="true"', more = '') => { await page.setContent(`<button ${says}>Go</button>${more}`); await page.evaluate((f) => { document.querySelector('button').onclick = new Function(f); }, js); const t0 = Date.now(); return [await opened('Go'), Date.now() - t0]; };
  const add = (html) => `document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(html)});`;
  assert.match((await later(`${add('<x-l style="position:absolute"></x-l>')} document.querySelector('x-l').attachShadow({ mode: 'open' }).innerHTML = '${list('', '')}'`))[0] ?? '', /listbox "Available"/, 'a shadow host');
  assert.match((await later(`${add(`<section>${list('', '')}</section>`)} setTimeout(() => { document.querySelector('section').style.position = 'absolute'; }, 400)`))[0] ?? '', /listbox "Available"/, 'placed later');
  // The box that holds the button too is the page's own (Lightning draws every page in one), so a list in it is content.
  await page.setContent('<main style="position:absolute"><button>Go</button></main>');
  await page.evaluate((h) => { document.querySelector('button').onclick = () => document.querySelector('main').insertAdjacentHTML('beforeend', h); }, list('', ''));
  assert.equal(await opened('Go'), undefined, 'a list in the page\'s own box');
  // A popover that is a dialog and fills its menu late; a dialog that shows while the menu the control names, or one
  // that no attribute names, is still to come: the last with a dialog open before the click.
  const fills = "setTimeout(() => { document.querySelector('[role=menu]').innerHTML = '<a role=menuitem href=#>Edit</a>'; document.querySelector('[role=menu]').hidden = false; }, 600)";
  assert.match((await later(`${add('<div role="dialog">Pick<div role="menu"></div></div>')} ${fills}`))[0] ?? '', /menuitem "Edit"/, 'in a dialog');
  assert.match((await later(`this.setAttribute('aria-expanded', 'true'); ${add('<div role="dialog">Tip</div><div role="menu" id="m" hidden></div>')} ${fills}`, 'aria-haspopup="true" aria-controls="m"'))[0] ?? '', /menuitem "Edit"/, 'named by the control');
  assert.match((await later(`${add('<div role="menu"></div>')} ${fills}`, 'aria-haspopup="true"', '<div role="dialog">Notes</div>'))[0] ?? '', /menuitem "Edit"/, 'beside an open dialog');
  assert.match((await later(add('<div role="menu"><div role="treeitem">Region</div></div>')))[0] ?? '', /treeitem "Region"/, 'tree items');
  // A button that says it opens a menu and opens a dialog, or closes its own menu, costs no 2 s.
  const [none, ms] = await after('<div role="dialog">Filters</div>', 'aria-haspopup="true"');
  assert.deepEqual([none, ms < 1_500], [undefined, true], `took ${ms} ms`);
  const [shut, shutMs] = await after('', 'aria-haspopup="true" aria-expanded="true"');
  assert.deepEqual([shut, shutMs < 1_500], [undefined, true], `took ${shutMs} ms`);
  // A click that closes its page while the menu is waited for worked.
  await page.setContent('<button aria-haspopup="true" onclick="setTimeout(() => window.shut(), 300)">Go</button>');
  await page.exposeFunction('shut', () => page.close());
  assert.equal(await opened('Go'), undefined);
});

test('fill picks an option in an Aura picklist, whose name holds its value, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent(`<div role="dialog" aria-label="Mark Done"><span id="l">Kind</span><a href="#" role="combobox" id="box" aria-labelledby="l box" aria-controls="pop" aria-expanded="false"
      onclick="document.getElementById('pop').hidden = false; return false">Todo</a></div>
    <div id="pop" hidden><ul role="listbox">${['Todo', 'Done'].map((v) => `<li role="option" onclick="document.getElementById('box').textContent = '${v}'; document.getElementById('pop').hidden = true">${v}</li>`).join('')}</ul></div>`);
  const m = await modal.find({ page }, { timeout: 2_000 });
  await act.fill(m, { role: 'combobox', name: 'Kind Todo', value: 'Done', timeout: 2_000 });
  assert.equal(await page.locator('#box').innerText(), 'Done');
  await assert.rejects(act.fill(m, { role: 'combobox', name: 'Kind Done', value: 'Never', timeout: 1_000 }), (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.options.join() === 'Todo,Done');
  // The same in an iframe.
  const html = (await page.content()).replace('>Done</a>', '>Todo</a>');
  await page.setContent('<iframe style="width:400px;height:300px"></iframe>');
  await page.locator('iframe').evaluate((f, h) => { f.srcdoc = h; }, html);
  const inside = page.locator('iframe').contentFrame().locator('body');
  await act.fill(inside, { role: 'combobox', name: 'Kind Todo', value: 'Done', timeout: 2_000 });
  assert.equal(await inside.locator('#box').innerText(), 'Done');
});

test('near gives the name that holds all that was asked before ones that share a word, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.setContent(`${[1, 2, 3, 4, 5, 6].map((i) => `<button>SFUIC Aura ${i}</button><p>SFUIC line ${i}</p>`).join('')}<button>SFUIC Aura (Menu) SFUIC Aura (Menu)</button><p>SFUIC Step Three - Not Started</p>`);
  const nearOf = (aim) => act.click(page, { ...aim, timeout: 300 }).then(() => null, (e) => e.evidence.near.map((n) => n.name));
  const menu = await nearOf({ name: 'SFUIC Aura (Menu)' });
  assert.deepEqual([menu[0], menu.length], ['button "SFUIC Aura (Menu) SFUIC Aura (Menu)"', 5]);
  assert.match((await nearOf({ text: 'SFUIC Step Three' }))[0], /SFUIC Step Three - Not Started/);
});

// Synthetic shadow answers an Aura node's parent with one far above the real one: here .aura answers body.
const jump = (page) => page.evaluate(() => {
  for (const n of document.querySelectorAll('.aura')) for (const k of ['parentNode', 'parentElement']) Object.defineProperty(n, k, { get: () => document.body });
});

test('a click says what it opened beside a dialog or a menu that a patched parentElement skips, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  const menu = (name, item) => `<div role="menu" aria-label="${name}" style="position:absolute;top:200px"><button role="menuitem">${item}</button></div>`;
  for (const cls of ['', 'aura']) for (const [what, open, hidden] of [['dialog', '<div role="dialog" aria-label="Edit">Fields</div>', '<div role="dialog" style="display:none"></div>'], ['menu', menu('Old', 'Old item'), '<div role="menu" style="display:none"></div>']]) {
    await t.test(`${what}, ${cls || 'control: no patch'}`, async () => {
      await page.setContent(`<main><button aria-haspopup="menu" aria-expanded="false" onclick="setTimeout(() => document.body.insertAdjacentHTML('beforeend', document.querySelector('template').innerHTML), 500)">More</button>
        <div><div class="${cls}">${open}</div></div></main>${hidden}<template>${menu('New', 'New item')}</template>`);
      await jump(page);
      const { opened } = await act.click(page.locator('main'), { name: 'More' });
      assert.match(String(opened), /New item/);
      assert.doesNotMatch(String(opened), /Old item/);
    });
  }
});

test('modal.find sees the hidden box over a dialog that a patched parentElement skips, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  for (const cls of ['', 'aura']) await t.test(cls || 'control: no patch', async () => {
    await page.setContent(`<div class="viewport" aria-hidden="true"><div class="${cls}"><div role="dialog" aria-modal="true" aria-label="Edit"><input aria-label="Name"></div></div></div>`);
    await jump(page);
    assert.equal((await modal.find({ page }, { timeout: 2_000 })).hiddenBy, '<div class="viewport">');
  });
});

test('modal.find takes the modal that a patched parentElement skips, beside another dialog, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  const other = { hidden: '<div role="dialog" aria-label="Panel" style="display:none"></div>', shown: '<div role="dialog" aria-label="Panel">Notes</div>', native: '<dialog open aria-label="Panel">Notes</dialog>' };
  for (const role of ['dialog', 'alertdialog']) for (const [how, panel] of Object.entries(other)) for (const cls of ['', 'aura']) await t.test(`${role}, ${how}, ${cls || 'control: no patch'}`, async () => {
    await page.setContent(`<main><div><div class="${cls}"><div role="${role}" aria-modal="true" aria-label="Edit"><input aria-label="Name"></div></div></div></main>${panel}`);
    await jump(page);
    // Its own end: the fault was a loop with none.
    const found = await Promise.race([modal.find({ page }, { timeout: 2_000 }), new Promise((ok) => { setTimeout(ok, 5_000, null); })]);
    assert.ok(found, 'no answer in 5 s');
    assert.equal(await found.getAttribute('aria-label'), 'Edit');
  });
  await page.setContent('<main></main><dialog open aria-label="Native">Notes</dialog>');
  assert.equal(await (await modal.find({ page }, { timeout: 2_000 })).getAttribute('aria-label'), 'Native');
});

test('modal.find ends when a dialog shows and cannot be read, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<div role="dialog" aria-label="Edit"><input aria-label="Name"></div>');
  const held = await modal.find({ page }, { timeout: 5_000 });
  // The wait answers at once, so a busy machine does not turn the fault into a wait that found no dialog.
  const locators = Object.getPrototypeOf(page.locator('a'));
  t.mock.method(locators, 'waitFor', async () => {});
  let misses = 1;
  const read = locators.evaluateAll;
  const unread = t.mock.method(locators, 'evaluateAll', function (...a) { return misses-- > 0 ? new Promise((ok) => { setTimeout(ok, 20, null); }) : read.apply(this, a); });
  assert.equal(await held.newer(), null, 'one lost read is made again, with no time left too');
  misses = Infinity;
  const ended = await Promise.race([modal.find({ page }, { timeout: 500 }).catch((e) => e), new Promise((ok) => { setTimeout(ok, 5_000, 'still looking after 5 s'); })]);
  unread.mock.restore(); // ends a loop that has no end of its own
  assert.equal(ended.name, 'TimeoutError', String(ended));
  assert.match(ended.message, /a dialog shows, but it could not be read within 0.5 s/);
});

test('modal.find takes the later of two dialogs when the earlier is in a shadow root, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const box = (label) => `<div role="dialog" aria-modal="true" aria-label="${label}"><input aria-label="Name"></div>`;
  for (const [light, last] of [[`<x-f></x-f><main>${box('Light')}</main>`, 'Light'], [`<main>${box('Light')}</main><x-f></x-f>`, 'Shadow']]) {
    await page.setContent(light);
    await page.evaluate((html) => { document.querySelector('x-f').attachShadow({ mode: 'open' }).innerHTML = html; }, box('Shadow'));
    assert.equal(await (await modal.find({ page }, { timeout: 2_000 })).getAttribute('aria-label'), last);
  }
  // One slotted into another: the inner one is the newer.
  await page.setContent(`<x-f>${box('Inner')}</x-f>`);
  await page.evaluate(() => { document.querySelector('x-f').attachShadow({ mode: 'open' }).innerHTML = '<div role="dialog" aria-modal="true" aria-label="Outer">Outer <slot></slot></div>'; });
  assert.equal(await (await modal.find({ page }, { timeout: 2_000 })).getAttribute('aria-label'), 'Inner');
});

test('modal.find sees a hidden box in the shadow root a dialog is slotted into, or around the root it is in, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const dialog = '<div role="dialog" aria-modal="true" aria-label="Edit"><input aria-label="Name"></div>';
  const hide = (inner) => `<div class="viewport" aria-hidden="true">${inner}</div>`;
  for (const [how, light, shadow] of [['slotted', `<x-f>${dialog}</x-f>`, hide('<slot></slot>')], ['inside', hide('<x-f></x-f>'), dialog], ['control: not hidden', '<x-f></x-f>', dialog]]) await t.test(how, async () => {
    await page.setContent(light);
    await page.evaluate((html) => { document.querySelector('x-f').attachShadow({ mode: 'open' }).innerHTML = html; }, shadow);
    assert.equal((await modal.find({ page }, { timeout: 2_000 })).hiddenBy, how.startsWith('control') ? undefined : '<div class="viewport">');
  });
});

// A second copy of the climb, fixed or not alone, would leave the others wrong.
test('the composed-parent climb is written in one file, no org', () => {
  const src = path.join(__dirname, '../src');
  assert.deepEqual(fs.readdirSync(src).filter((f) => f.endsWith('.js') && fs.readFileSync(path.join(src, f), 'utf8').includes('createTreeWalker')), ['composed.js']);
});

test('a missed click does not blame the button\'s own content that a patched parentNode skips, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  for (const cls of ['', 'aura']) await t.test(cls || 'control: no patch', async () => {
    await page.setContent(`<input id=a onblur="document.getElementById('b').disabled = true"><button id=b><span class="${cls}">Go</span></button>`);
    await jump(page);
    await page.focus('#a');
    const e = await act.click(page, { name: 'Go', timeout: 2_000 }).then(() => null, (x) => x);
    assert.deepEqual([e?.code, e?.evidence.disabled, e?.evidence.over], ['CLICK_MISSED', true, undefined]);
  });
});

// The repro on the component fixture: the second force:editRecord or force:createRecord panel on the Aura template
// record page draws under an aria-hidden div.viewport, so getByRole('dialog') finds none (F-fixtures-26).
test('modal.find reads and clicks in the Edit dialog an Aura template record page hides', { skip, timeout: 300_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const app = await session.openApp(s, 'SfUiC_Aura_Home').catch((e) => { if (e.code === 'APP_UNAVAILABLE') return null; throw e; });
  if (!app) return t.skip('the org has no test/fixture-components app SfUiC_Aura_Home');
  const name = `BREAK fix 38 aura ${stamp()}`;
  const id = await record(s, t, 'SfUiC_Aura__c', { Name: name });
  for (const button of ['force:createRecord', 'force:editRecord']) {
    await nav.openRecord(s, id);
    await act.waitFor(s.page, { text: 'force:recordSave', timeout: 20_000 });
    await act.click(s.page, { name: button });
    await s.page.waitForTimeout(2_000); // the platform sets aria-hidden on div.viewport about a second after the panels open
    const m = await modal.find(s, { timeout: 10_000, body: true });
    if (button === 'force:createRecord') { await s.page.keyboard.press('Escape'); continue; } // the first panel opens unhidden
    assert.equal(m.hiddenBy, '<div class="viewport">', 'control: the page hides this dialog from assistive tech');
    assert.equal(await s.page.getByRole('dialog').count(), 0, 'control: no dialog in the accessibility tree');
    assert.match((await modal.read(m, (l) => l.ariaSnapshot())).text, new RegExp(`Edit ${name}`));
    await act.fill(m, { name: 'Aura Name', value: `${name} edited` }); // required, so named "*Aura Name" there (R4); Cancel drops it
    const handle = await m.elementHandle();
    await act.click(m, { name: 'Cancel' });
    await handle.waitForElementState('hidden', { timeout: 10_000 });
  }
});

// The repro on the component fixture: LightningAlert and LightningConfirm on the Aura Calls tab, read and closed as modals.
test('modal.open reads a LightningAlert and a LightningConfirm, and a click inside closes each', { skip, timeout: 300_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const app = await session.openApp(s, 'SfUiC_App').catch((e) => { if (e.code === 'APP_UNAVAILABLE') return null; throw e; });
  if (!app) return t.skip('the org has no test/fixture-components app SfUiC_App');
  await nav.openTab(s, 'SfUiC_Aura_Calls');
  for (const [button, text, close] of [['SFUIC Open Alert', 'SFUIC alert message', 'OK'], ['SFUIC Open Confirm', 'SFUIC confirm message', 'Cancel']]) {
    await act.click(s.page, { name: button });
    const m = await modal.open(s, { timeout: 5_000, body: true });
    assert.ok(m, `${button}: no dialog found`);
    await m.getByText(text).waitFor({ timeout: 5_000 });
    await act.click(m, { name: close });
    await m.waitFor({ state: 'hidden', timeout: 10_000 }); // it fades out over about a second
    assert.equal(await modal.open(s, { timeout: 0 }), null, `${button}: still open after ${close}`);
  }
});

// No org: a click that starts a download (a file preview's Download) saves it and says what came down.
test('a click with download saves the file it starts, and refuses a click that starts none', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent(`<main><a href="data:text/plain,hello" download="note.txt">Download</a><button>Plain</button></main>`)}`);
  const r = await act.click(page, { role: 'link', name: 'Download', download: true });
  assert.equal(r.download.name, 'note.txt');
  assert.equal(r.download.bytes, 5);
  assert.equal(require('node:fs').readFileSync(r.download.path, 'utf8'), 'hello');
  await assert.rejects(act.click(page, { name: 'Plain', download: true, timeout: 1_000 }), { code: 'NO_DOWNLOAD' });
  // A Salesforce file preview's Download opens a new tab that downloads; the file comes from that tab.
  await page.goto(`data:text/html,${encodeURIComponent(`<main><button onclick="const w = window.open('about:blank');
    w.document.write('<a id=a href=&quot;data:text/plain,popup&quot; download=&quot;p.txt&quot;>x</a>'); w.document.getElementById('a').click();">Download in tab</button></main>`)}`);
  const popup = await act.click(page, { name: 'Download in tab', download: true });
  assert.deepEqual([popup.download.name, popup.download.bytes], ['p.txt', 5]);
});

// No org: near's matches go stale between its list and its per-element reads (a LEX re-render), or its list throws
// (a closed page); the miss stays NOT_FOUND with its snapshot, in well under Playwright's 30 s default.
test('a near match that goes stale or a list that throws leaves the miss NOT_FOUND', { timeout: 90_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent('<main><button class="gone">Report one</button><button>Save</button></main>')}`);
  const main = page.locator('main');
  const scope = (list) => ({ ariaSnapshot: () => {}, locator: (css) => main.locator(css), getByRole: (r, o) => {
    const l = main.getByRole(r, o);
    if (o.name instanceof RegExp) { const all = l.all.bind(l); l.all = () => list(all); }
    return l;
  } });
  // "Report" lists the .gone button, which is then removed; "Save" still matches after it.
  const stale = scope(async (all) => { const els = await all(); await page.evaluate(() => document.querySelectorAll('.gone').forEach((e) => e.remove())); return els; });
  for (const [what, at, near] of [['stale', stale, [{ name: 'button "Save"', hosts: [] }]], ['throws', scope(async () => { throw new Error('Target page, context or browser has been closed'); }), []]]) {
    const start = Date.now();
    const e = await act.click(at, { name: 'Report Save', timeout: 500 }).then(() => null, (x) => x);
    assert.equal(e?.code, 'NOT_FOUND', `${what}: ${e}`);
    assert.ok(Date.now() - start < 10_000, `${what}: ${Date.now() - start} ms`);
    assert.deepEqual(e.evidence.near, near, what);
    assert.match(e.evidence.snapshot, /button "Save"/, what);
  }
  // Marking "Save B" removes "Save A", so nth(1) shifts to "Save C" between reading B's hosts and its name.
  await page.goto(`data:text/html,${encodeURIComponent(`<main><button>Save A</button><button>Save B</button><button>Save C</button></main><script>
    new MutationObserver(() => { const [a, b] = document.querySelectorAll('button'); if (b.textContent === 'Save B' && b.hasAttribute('data-sf-ui-near')) a.remove(); })
      .observe(document.body, { subtree: true, attributeFilter: ['data-sf-ui-near'] });
  </script>`)}`);
  const shift = await act.click(page, { name: 'Save Changes', timeout: 500 }).then(() => null, (x) => x);
  assert.deepEqual(shift?.evidence.near.map((n) => n.name), ['button "Save A"', 'button "Save B"'], String(shift));
});

// No org: an element two asked words both match is listed once, on the button arm and the row arm.
test('near lists an element once however many asked words match it', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent('<main><button>Save Order</button><table><tr><td>Item One</td><td>Attachment</td></tr></table></main>')}`);
  const button = await act.click(page, { name: 'Save Order Details order', timeout: 500 }).then(() => null, (x) => x);
  const row = await act.click(page, { name: '', row: 'Attachment Missing', timeout: 500 }).then(() => null, (x) => x);
  assert.deepEqual([button?.code, row?.code], ['NOT_FOUND', 'ROW_NOT_FOUND'], `${button} ${row}`);
  assert.deepEqual([button.evidence.near.map((n) => n.name), row.evidence.near.map((n) => n.name)], [['button "Save Order"'], ['row "Item One Attachment":']]);
  // The whole text, then each word: one asked twice, in any case, is searched once.
  const searched = [];
  const none = { first: () => ({ waitFor: async () => {} }), count: async () => 0, all: async () => [] };
  const stub = { ariaSnapshot: async () => '', getByRole: (r, o) => { if (o.name instanceof RegExp) searched.push(o.name.source); return none; } };
  await assert.rejects(act.click(stub, { name: 'Order ORDER order', timeout: 0 }), { code: 'NOT_FOUND' });
  assert.deepEqual(searched, ['Order\\s+ORDER\\s+order', 'order']);
});

// No org: near names the three innermost of four custom hosts, and a hidden text is not a near match.
test('near caps hosts at three and leaves out hidden text', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent(`<main><span style="display:none">Gate closed</span><span>Gate open</span><c-a></c-a></main><script>
    const host = (tag, html) => customElements.define(tag, class extends HTMLElement { connectedCallback() { if (!this.shadowRoot) this.attachShadow({ mode: 'open' }).innerHTML = html; } });
    host('c-a', '<c-b></c-b>'); host('c-b', '<c-c></c-c>'); host('c-c', '<c-d></c-d>'); host('c-d', '<button>Deep</button>');
  </script>`)}`);
  const deep = await act.click(page, { name: 'Deep End', timeout: 500 }).then(() => null, (x) => x);
  assert.deepEqual(deep?.evidence.near, [{ name: 'button "Deep"', hosts: ['c-d', 'c-c', 'c-b'] }], String(deep));
  const gate = await act.click(page, { text: 'Gate shut', timeout: 500 }).then(() => null, (x) => x);
  assert.deepEqual(gate?.evidence.near, [{ name: 'text: Gate open', hosts: [] }], String(gate));
});

// No org: an open dialog makes the page behind it aria-hidden, which ariaSnapshot leaves out; near still names
// what matched there, by text and by role with includeHidden (as sf_on_top aims).
test('near names a match in an aria-hidden area behind a dialog', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent('<div aria-hidden="true"><main><span>Invoice  due</span><button>Save Order</button></main></div><div role="dialog" aria-label="M"><button>Close</button></div>')}`);
  const byText = await act.click(page, { text: 'Invoice overdue', timeout: 500 }).then(() => null, (x) => x);
  const byRole = await act.resolve(page, { name: 'Save Order Details', role: 'button', includeHidden: true, timeout: 500 }).then(() => null, (x) => x);
  assert.deepEqual([byText?.code, byRole?.code], ['NOT_FOUND', 'NOT_FOUND'], `${byText} ${byRole}`);
  assert.deepEqual([byText.evidence.near, byRole.evidence.near], [[{ name: 'Invoice due', hosts: [] }], [{ name: 'Save Order', hosts: [] }]]);
});

// No org: an SLDS radio, as a flow's radio buttons render it, is a 1px input under its faux circle; its label takes the click.
test('a visually hidden radio is clicked through its label', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const radio = (v) => `<span style="position:relative;display:block"><input type="radio" id="${v}" name="p" style="position:absolute;left:4px;top:4px;width:1px;height:1px;margin:0;opacity:0"><label for="${v}"><span style="position:relative;display:inline-block;width:16px;height:16px;border:1px solid"></span> ${v}</label></span>`;
  await page.goto(`data:text/html,${encodeURIComponent(`<main><c-radios></c-radios></main><script>
    customElements.define('c-radios', class extends HTMLElement { connectedCallback() { if (!this.shadowRoot) this.attachShadow({ mode: 'open' }).innerHTML = '<fieldset><legend>Steps path</legend>${radio('Short')}${radio('Long')}</fieldset>'; } });
  </script>`)}`);
  await act.click(page, { role: 'radio', name: 'Long', timeout: 2_000 });
  const checked = await page.evaluate(() => [...document.querySelector('c-radios').shadowRoot.querySelectorAll('input')].map((i) => i.checked));
  assert.deepEqual(checked, [false, true]);
});

// No org: the same hidden radio inside an iframe (a Visualforce page); its label is marked and found in that frame.
test('a visually hidden radio in an iframe is clicked through its label', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const radio = (v) => `<span style="position:relative;display:block"><input type="radio" id="${v}" name="p" style="position:absolute;left:4px;top:4px;width:1px;height:1px;margin:0;opacity:0"><label for="${v}"><span style="position:relative;display:inline-block;width:16px;height:16px;border:1px solid"></span> ${v}</label></span>`;
  await page.setContent(`<iframe srcdoc="${`<fieldset><legend>Steps path</legend>${radio('Short')}${radio('Long')}</fieldset>`.replace(/"/g, '&quot;')}"></iframe>`);
  const frame = page.locator('iframe').contentFrame();
  await act.click(frame, { role: 'radio', name: 'Long', timeout: 2_000 });
  assert.equal(await frame.getByRole('radio', { name: 'Long' }).isChecked(), true);
});

// No org: hover with focus on a hidden radio focuses the radio itself, not the label standing in for its box.
test('hover with focus on a visually hidden radio focuses the radio', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const radio = (v) => `<span style="position:relative;display:block"><input type="radio" id="${v}" name="p" style="position:absolute;left:4px;top:4px;width:1px;height:1px;margin:0;opacity:0"><label for="${v}"><span style="position:relative;display:inline-block;width:16px;height:16px;border:1px solid"></span> ${v}</label></span>`;
  await page.setContent(`<main><fieldset><legend>Steps path</legend>${radio('Short')}${radio('Long')}</fieldset></main>`);
  await act.hover(page, { role: 'radio', name: 'Long', focus: true, timeout: 2_000 });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'Long');
});

// No org: a 1px input nothing covers, whose only label is hidden, is clicked itself, not through the hidden label.
test('a hidden input whose label does not show is clicked directly', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<main><input type="checkbox" id="c" aria-label="Opt in" style="width:1px;height:1px;margin:0"><label for="c" style="display:none">Opt in</label></main>');
  await act.click(page, { role: 'checkbox', name: 'Opt in', timeout: 2_000 });
  assert.equal(await page.locator('#c').isChecked(), true);
});

// No org: lightning-input-rich-text shows a read view until clicked, then swaps in its textbox, as on the org.
test('fill opens a rich text editor from its read view, then types', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<main><div role="group" aria-label="Story"><div role="toolbar" aria-label="Text Formatting"><button>Bold</button></div><lightning-formatted-rich-text style="display:block;min-height:40px">Tell it</lightning-formatted-rich-text></div></main><script>
    document.querySelector('lightning-formatted-rich-text').addEventListener('click', (e) => e.target.outerHTML = '<div role="textbox" aria-label="Story" contenteditable="true" style="min-height:40px" oninput="window.typed = this.textContent"></div>');
  </script>`);
  await act.fill(page, { name: 'Story', value: 'Once upon', timeout: 2_000 });
  assert.equal(await page.evaluate(() => window.typed), 'Once upon');
  await assert.rejects(act.fill(page, { name: 'Plot', value: 'x', timeout: 500 }), { code: 'NOT_FOUND' });
  // The editor already open: an nth past its one textbox is a miss, not a closed editor, so nothing is clicked.
  await page.evaluate(() => { window.clicked = 0; document.querySelector('[role=group][aria-label=Story]').addEventListener('click', () => { window.clicked += 1; }); });
  await assert.rejects(act.fill(page, { name: 'Story', value: 'x', nth: 2, timeout: 500 }), (e) => e.code === 'NOT_FOUND' && e.evidence.count === 1);
  assert.equal(await page.evaluate(() => window.clicked), 0);
});

// No org: a closed editor opens only when nothing matched by name: any match, an nth past 1 or an aim by row or column
// is a miss of its own, and nothing on the page is clicked.
test('fill opens a closed rich text editor only when nothing else matched', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const closed = (before) => page.setContent(`<main>${before}<div role="group" aria-label="Story"><div role="toolbar" aria-label="Text Formatting"><button>Bold</button></div><lightning-formatted-rich-text style="display:block;min-height:40px">Tell it</lightning-formatted-rich-text></div></main><script>
    window.clicked = 0;
    document.querySelector('[role=group][aria-label=Story]').addEventListener('click', () => { window.clicked += 1; });
    document.querySelector('lightning-formatted-rich-text').addEventListener('click', (e) => e.target.outerHTML = '<div role="textbox" aria-label="Story" contenteditable="true" style="min-height:40px"></div>');
  </script>`);
  for (const [before, aim, count] of [
    ['', { nth: 2 }, 0],
    ['<input aria-label="Story">', { nth: 2 }, 1],
    ['', { column: 'Nope' }, 0],
    ['<table><tr><td>Acme</td></tr></table>', { row: 'Acme' }, 0],
  ]) {
    await closed(before);
    await assert.rejects(act.fill(page, { name: 'Story', value: 'x', timeout: 500, ...aim }), (e) => e.code === 'NOT_FOUND' && e.evidence.count === count, JSON.stringify(aim));
    assert.equal(await page.evaluate(() => window.clicked), 0, JSON.stringify(aim));
  }
});

// No org: two cards each with a "Invoice" button and no table to narrow by; nth picks the second in page order.
test('nth picks one of several same-named buttons outside a table', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<main><article>Part 1 <button onclick="window.hit = 1">Invoice</button></article><article>Part 2 <button onclick="window.hit = 2">Invoice</button></article></main>');
  await assert.rejects(act.click(page, { name: 'Invoice', timeout: 500 }), { code: 'AMBIGUOUS' });
  await act.click(page, { name: 'Invoice', nth: 2, timeout: 2_000 });
  assert.equal(await page.evaluate(() => window.hit), 2);
  // nth past the matches is not there, so NOT_FOUND naming the nth asked for, not AMBIGUOUS over too few.
  await assert.rejects(act.click(page, { name: 'Invoice', nth: 3, timeout: 500 }), { code: 'NOT_FOUND', message: 'NOT_FOUND: 2 buttons named "Invoice", so no number 3' });
  // One match and nth past it: refused at once, not a 30 s wait on a second element that is not there.
  await page.setContent('<main><article>Part 1 <button>Invoice</button></article></main>');
  const start = Date.now();
  await assert.rejects(act.click(page, { name: 'Invoice', nth: 2, timeout: 500 }), { code: 'NOT_FOUND', message: 'NOT_FOUND: 1 buttons named "Invoice", so no number 2' });
  // Nothing matched at all: the name missed, so the message does not blame nth.
  await assert.rejects(act.click(page, { name: 'Refund', nth: 2, timeout: 500 }), { code: 'NOT_FOUND', message: 'NOT_FOUND: 0 buttons named "Refund"' });
  assert.ok(Date.now() - start < 5_000, `${Date.now() - start} ms`);
});

// No org: a list view names each row's checkbox by its position ("Select Item 2"), so a route picks it by row and role.
test('row and role with no name reach the row\'s one element of that role', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const tr = (n, name) => `<tr><td><input type="checkbox" aria-label="Select Item ${n}"></td><th scope="row">${name}</th><td><button>Edit ${name}</button></td></tr>`;
  await page.setContent(`<main><table><tbody>${tr(1, 'Order one')}${tr(2, 'Order two')}</tbody></table></main>`);
  await act.click(page, { row: 'Order two', role: 'checkbox', timeout: 2_000 });
  assert.deepEqual(await page.getByRole('checkbox').evaluateAll((c) => c.map((x) => x.checked)), [false, true]);
  await assert.rejects(act.click(page, { role: 'checkbox', timeout: 500 }), { code: 'BAD_ARGS' });
  await page.setContent(`<main><table><tbody><tr><td><input type="checkbox" aria-label="a"><input type="checkbox" aria-label="b"></td><th>Order one</th></tr></tbody></table></main>`);
  await assert.rejects(act.click(page, { row: 'Order one', role: 'checkbox', timeout: 500 }), { code: 'AMBIGUOUS' });
});

// No org: a quick action's dialog shows its frame and close button first and its fields a moment later.
test('modal.find with body returns a dialog once its body has drawn, not at its bare frame', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<div role="dialog" aria-modal="true" aria-label="Bump" id="d"><button title="Cancel and close">Cancel and close</button><input style="display:none"></div>
    <script>setTimeout(() => document.getElementById('d').insertAdjacentHTML('beforeend', '<input aria-label="Count"><button>Save</button>'), 800);</script>`);
  const t0 = Date.now();
  const d = await modal.find({ page }, { timeout: 5_000, body: true });
  assert.equal(await d.getByRole('textbox', { name: 'Count' }).count(), 1, 'Count drawn by the time find returns');
  assert.ok(Date.now() - t0 < 3_000, `a hidden field already in the frame is not waited on: ${Date.now() - t0} ms`);
});

// No org: what counts as a dialog's body, how long a dialog with none costs, and that a step inside one never waits.
test('modal.find body: an icon close or a Cancel is not the body, a frame is, text alone costs the timeout, 0 checks once', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  const later = (html) => `<script>setTimeout(() => document.getElementById('d').insertAdjacentHTML('beforeend', '${html}'), 800);</script>`;
  const timed = async (html, opts = { timeout: 3_000, body: true }) => { await page.setContent(html); const t0 = Date.now(); await modal.find({ page }, opts); return Date.now() - t0; };
  const closers = '<button title="Close"><svg></svg></button><button title="Cancel and close"><svg></svg></button><button>Cancel</button>';
  const icon = await timed(`<div role="dialog" aria-modal="true" id="d">${closers}</div>${later('<input aria-label="Count">')}`);
  assert.ok(icon >= 700 && icon < 2_500, `waited for the field past icon closes and a Cancel: ${icon} ms`);
  const frame = await timed('<div role="dialog" aria-modal="true" id="d"><button title="Close">Close</button><iframe srcdoc="<p>vf</p>"></iframe></div>');
  assert.ok(frame < 1_000, `a Visualforce frame is the body: ${frame} ms`);
  const text = '<div role="dialog" aria-modal="true" id="d"><button title="Close">Close</button><p>Record saved.</p></div>';
  const alone = await timed(text);
  assert.ok(alone >= 2_500 && alone < 4_500, `a text-only dialog costs the caller's timeout and no more: ${alone} ms`);
  const once = await timed(text, { timeout: 0, body: true });
  assert.ok(once < 1_000, `timeout 0 checks once instead of waiting for ever: ${once} ms`);
  await page.setContent('<main></main>');
  assert.equal(await modal.open({ page }, { timeout: 0 }), null, 'timeout 0 with no dialog answers null at once');
  // The frame and the body share one deadline: a frame at 1 s whose body never draws returns by the 2 s asked for.
  const late = await timed(`<main></main><script>setTimeout(() => document.querySelector('main').outerHTML = '${text}', 1000);</script>`, { timeout: 2_000, body: true });
  assert.ok(late >= 1_800 && late < 2_800, `frame and body within one timeout: ${late} ms`);
  const step = await timed(text, { timeout: 3_000 });
  assert.ok(step < 1_000, `without body (a step inside the dialog) find returns at the frame: ${step} ms`);
});

// No org: checking that a dialog closed must not cost a 30 s timeout; open answers null after its short wait.
test('modal.open answers null soon when no dialog shows, and the dialog when one does', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<main><button>Go</button></main>');
  const start = Date.now();
  assert.equal(await modal.open({ page }, { timeout: 500 }), null);
  assert.ok(Date.now() - start < 3_000, `${Date.now() - start} ms`);
  await page.setContent('<div role="dialog" aria-label="Edit Qty"><button>Close</button></div>');
  assert.equal(await (await modal.open({ page }, { timeout: 500 })).getAttribute('aria-label'), 'Edit Qty');
});

// No org: a box that reads its value on change (a Lightning date input) takes typed text only once focus leaves it.
test('press sends a key to the focused element, and refuses a key name it does not know', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<main><label>Visit date <input onchange="window.changed = this.value"></label><button>Next</button></main>');
  await act.fill(page, { name: 'Visit date', value: 'Oct 20, 2026' });
  assert.equal(await page.evaluate(() => window.changed), undefined, 'fill alone fires no change');
  await act.press(page, { key: 'Tab' });
  assert.equal(await page.evaluate(() => window.changed), 'Oct 20, 2026');
  await assert.rejects(act.press(page, { key: 'Tabb' }), { code: 'BAD_ARGS' });
});

// No org: a column with no row aims at a cell in every row; a miss there still shows the table to re-aim from.
test('a column miss with no row carries a snapshot', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent('<main><table><thead><tr><th scope="col">Name</th><th scope="col">Act</th></tr></thead><tbody><tr><td>Order one</td><td><button>Save Order</button></td></tr><tr><td>Order two</td><td><button>Save Order</button></td></tr></tbody></table></main>')}`);
  const miss = await act.click(page, { name: 'Save Trp', column: 'Act', timeout: 500 }).then(() => null, (x) => x);
  assert.equal(miss?.code, 'NOT_FOUND', String(miss));
  assert.match(miss.evidence.snapshot, /row "Order two Save Order"/);
});

// No org: a local page shows text 700 ms late and stamps when it did and its own click, on this machine's clock.
test('click and waitFor return when the click happened and when the text showed', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<main><button onclick="window.clickedAt = Date.now()">Go</button></main>');
  await page.evaluate(() => setTimeout(() => { document.querySelector('main').append('late text'); window.shownAt = Date.now(); }, 700));
  const { [AT]: { seen } } = await act.waitFor(page.locator('body'), { text: 'late text' });
  const shownAt = await page.evaluate(() => window.shownAt);
  assert.ok(Date.parse(seen) >= shownAt && Date.parse(seen) - shownAt < 1000, JSON.stringify({ shownAt, seen }));
  const { [AT]: { clicked } } = await act.click(page.locator('body'), { name: 'Go' });
  const inPage = await page.evaluate(() => window.clickedAt);
  assert.ok(Date.parse(clicked) >= inPage && Date.parse(clicked) - inPage < 1000, JSON.stringify({ inPage, clicked }));
});

// No org: waitFor with any on local pages, one per case. A toast is the force:showToast event the recorder hears.
test('waitFor any returns the first condition that holds, and toasts', { timeout: 60_000 }, async (t) => {
  const browser = (await localPage(t)).context().browser();
  const page = async (html = '<main></main>') => { const p = await localPage(t, browser); await p.goto(`data:text/html,${encodeURIComponent(html)}`); return p; };
  const toast = (p, title) => p.evaluate((x) => window.dispatchEvent(new CustomEvent('force:showToast', { detail: { type: 'error', title: x } })), title);
  const later = (p, ms, js) => p.evaluate(([m, j]) => setTimeout(() => { eval(j); window.doneAt = Date.now(); }, m), [ms, js]);

  await t.test('the second condition holding first is matched, and seen is when it showed', { timeout: 30_000 }, async () => {
    const p = await page();
    await later(p, 700, "document.querySelector('main').append('second text')");
    const start = new Date().toISOString();
    const r = await act.waitFor(p.locator('body'), { any: [{ text: 'never there' }, { text: 'second text' }] });
    const end = new Date().toISOString();
    const doneAt = await p.evaluate(() => window.doneAt);
    assert.deepEqual(r.matched, { index: 1, text: 'second text' });
    assert.ok(start <= r[AT].seen && r[AT].seen <= end, JSON.stringify({ start, seen: r[AT].seen, end }));
    assert.ok(Date.parse(r[AT].seen) >= doneAt && Date.parse(r[AT].seen) - doneAt < 500, JSON.stringify({ doneAt, seen: r[AT].seen }));
  });

  await t.test('a gone condition holds only once the text has left', { timeout: 30_000 }, async () => {
    const p = await page('<main><p>Processing</p></main>');
    await later(p, 300, "document.querySelector('p').remove()");
    const r = await act.waitFor(p.locator('body'), { any: [{ text: 'never there' }, { text: 'Processing', gone: true }] });
    assert.deepEqual(r.matched, { index: 1, text: 'Processing', gone: true });
    assert.equal(await p.getByText('Processing').count(), 0);
  });

  // The toast shows 300 to 600 ms, gone long before the text at 1500 ms; the page was never armed before the wait.
  await t.test('a toast that came and went during the wait is matched before a later text', { timeout: 30_000 }, async () => {
    const p = await page();
    await later(p, 300, "window.dispatchEvent(new CustomEvent('force:showToast', { detail: { type: 'error', title: 'Document Scan Error' } }))");
    await later(p, 1500, "document.querySelector('main').append('Fields filled')");
    const r = await act.waitFor(p.locator('body'), { any: [{ text: 'Fields filled' }, { toast: 'Scan Error' }] });
    assert.deepEqual(r.matched, { index: 1, toast: 'Scan Error', type: 'error' });
    assert.deepEqual(r.toasts.map((x) => x.title), ['Document Scan Error']);
  });

  // An action arms (clears) the recorder, so its toast is matched even if it was raised before the wait began,
  // and a toast from the action before it is not.
  await t.test('a toast since the last action matches; one from before that action does not', { timeout: 30_000 }, async () => {
    const p = await page();
    await act.armToasts(p);
    await toast(p, 'Old error');
    await act.armToasts(p);
    await toast(p, 'Scan Error');
    const r = await act.waitFor(p.locator('body'), { any: [{ text: 'never there' }, { toast: 'Scan Error' }], timeout: 1_000 });
    assert.deepEqual([r.matched.index, r.toasts.map((x) => x.title)], [1, ['Scan Error']]);
    await assert.rejects(act.waitFor(p.locator('body'), { any: [{ toast: 'Old error' }], timeout: 500 }), { code: 'TIMEOUT' });
  });

  // The list is kept in Node, so a full document load between the toast and the wait does not drop it.
  await t.test('a toast raised before a reload still matches after it', { timeout: 30_000 }, async () => {
    const p = await page();
    await p.goto('data:text/html,<main>loaded</main>');
    await act.armToasts(p);
    await toast(p, 'Before reload');
    await p.evaluate(() => { window.marker = 1; });
    await p.reload();
    assert.equal(await p.evaluate(() => window.marker), undefined, 'the control: the document was replaced');
    const r = await act.waitFor(p.locator('body'), { any: [{ text: 'never there' }, { toast: 'Before reload' }], timeout: 2_000 });
    assert.deepEqual(r.matched, { index: 1, toast: 'Before reload', type: 'error' });
  });

  // A page script, a quick action or a fill raises a toast with no click before it: recorded all the same.
  await t.test('a toast with no click, save or upload before it is recorded', { timeout: 30_000 }, async () => {
    const p = await page();
    await toast(p, 'Unprompted');
    assert.deepEqual((await act.toasts(p, { timeout: 2_000 })).map((x) => x.title), ['Unprompted']);
  });

  // As a text condition matches: case and runs of whitespace are ignored.
  await t.test('a toast matches whatever its case and spacing', { timeout: 30_000 }, async () => {
    const p = await page();
    await toast(p, 'Document  Scan\nERROR');
    const r = await act.waitFor(p.locator('body'), { any: [{ toast: ' scan error' }], timeout: 1_000 });
    assert.equal((await act.waitFor(p.locator('body'), { any: [{ toast: 'can err' }], timeout: 0 })).matched.index, 0, 'a toast is matched inside a word too');
    assert.deepEqual(r.matched, { index: 0, toast: ' scan error', type: 'error' });
  });

  // Real navigations from a local server (Chrome blocks a page sending itself to a data: URL). /next shows
  // "arrived"; /loop shows "marker" and reloads every 120 ms, so the text is never gone for two polls in a row.
  await t.test('a wait keeps waiting across a navigation, and a closed page fails at once', { timeout: 30_000 }, async () => {
    const send = { '/': '<main>before</main><script>setTimeout(() => { location.href = "/next"; }, 300)</script>',
      '/next': '<main>arrived</main>', '/loop': '<main>marker</main><script>setTimeout(() => location.reload(), 120)</script>' };
    const server = require('node:http').createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(send[q.url] || ''); }).listen(0);
    await require('node:events').once(server, 'listening');
    t.after(() => server.close());
    const url = `http://127.0.0.1:${server.address().port}`;
    const moving = await page();
    await moving.goto(`${url}/`);
    await act.waitFor(moving.locator('body'), { text: 'arrived', timeout: 5_000 });
    assert.equal(moving.url(), `${url}/next`);
    const loop = await page();
    await loop.goto(`${url}/loop`);
    await assert.rejects(act.waitFor(loop.locator('body'), { text: 'marker', gone: true, timeout: 2_000 }), { code: 'TIMEOUT' });
    const p = await page();
    await p.close();
    const start = Date.now();
    await assert.rejects(act.waitFor(p.locator('body'), { text: 'x', timeout: 5_000 }), /has been closed/);
    assert.ok(Date.now() - start < 2_000, `failed after ${Date.now() - start} ms, not at once`);
  });

  // A scope whose count follows a script, so a swap's lone zero lands on a known poll: 1,0,1,0 never holds gone,
  // and 1,1,0,0 holds it with seen at the first zero.
  await t.test('gone holds only on two zero counts in a row, seen at the first', { timeout: 30_000 }, async () => {
    const scripted = (counts, polls) => ({ page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '',
      ...copiesOf({ nth: () => ({ evaluate: async () => ({ covered: [], checked: 1 }) }), // a painted copy
        count: async () => { polls.push(Date.now()); return counts[polls.length - 1] ?? counts.at(-1); } }) });
    const flicker = [];
    await assert.rejects(act.waitFor(scripted([1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1], flicker), { text: 'x', gone: true, timeout: 800 }), { code: 'TIMEOUT' });
    const polls = [];
    const { [AT]: { seen } } = await act.waitFor(scripted([1, 1, 0, 0], polls), { text: 'x', gone: true, timeout: 2_000 });
    assert.ok(polls.length === 4 && Date.parse(seen) >= polls[2] && Date.parse(seen) < polls[3], JSON.stringify({ polls, seen }));
    // A 0 counted while the document was replaced (a reload under load) is no 0: every read here straddles a swap.
    const swapping = { ...scripted([0], []), page: () => { let d = 0; return { context: () => ({}), evaluate: async () => (d += 1) }; } };
    await assert.rejects(act.waitFor(swapping, { text: 'x', gone: true, timeout: 500 }), { code: 'TIMEOUT' });
    // Two document reads that both fail (a closing page) are no evidence the 0 was one document's, so no gone either.
    const unread = { ...scripted([0], []), page: () => ({ context: () => ({}), evaluate: async () => { throw new Error('page closing'); } }) };
    await assert.rejects(act.waitFor(unread, { text: 'x', gone: true, timeout: 500 }), { code: 'TIMEOUT' });
  });

  // Per-text count scripts, one count per condition per poll. The first condition to hold wins, the lower index on the
  // same poll; a lower gone whose first zero is that poll gets one poll to confirm, and seen is never later than first held.
  await t.test('the first condition to hold wins, a gone confirmed a poll late keeps its tie, and waits stop one poll late', { timeout: 10_000 }, async () => {
    const per = (scripts, calls = {}) => { const n = {}; return { page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '', elementHandle: async () => null,
      ...copiesOf({ nth: () => ({ evaluate: async () => ({ covered: [], checked: 0 }) }), count: async (find) => { const x = Object.keys(scripts).find((k) => k.search(find) >= 0); n[x] = (n[x] || 0) + 1; (calls[x] ||= []).push(Date.now()); const c = scripts[x]; return c[n[x] - 1] ?? c.at(-1); } }) }; };
    const pick = async (scripts, any, calls) => (await act.waitFor(per(scripts, calls), { any, timeout: 2_000 }));
    const [A, B, C, D, E] = [{ text: 'A', gone: true }, { text: 'B', gone: true }, { text: 'C' }, { text: 'D', gone: true }, { text: 'E' }];
    // A gone starts from 1 where it must hold: only a text that was there is gone at once.
    // a tie: A's first zero and C on poll 1, A confirms on poll 2, so A wins with seen at poll 1
    assert.deepEqual((await pick({ A: [1, 0, 0], C: [0, 1, 1] }, [A, C])).matched, { index: 0, ...A });
    // A does not confirm, so C wins, with seen at its first poll, not the second
    const calls = {};
    const c = await pick({ A: [0, 1], C: [1, 1] }, [A, C], calls);
    assert.deepEqual(c.matched, { index: 1, ...C });
    assert.ok(Date.parse(c[AT].seen) < calls.C[1], 'seen is the poll C first held');
    // C held on poll 1; D confirms on poll 2 with seen poll 1 but a higher index: C still wins, as over E, which holds a poll after it
    assert.deepEqual((await pick({ A: [1, 0, 1], C: [0, 1, 0], D: [1, 0, 0] }, [A, C, D])).matched, { index: 1, ...C });
    assert.deepEqual((await pick({ A: [0, 1], C: [1, 0], E: [1] }, [A, C, E])).matched, { index: 1, ...C });
    // D's zeros start on poll 1 and confirm on poll 2; C at a lower index only shows on poll 2, so D held first and wins
    assert.deepEqual((await pick({ C: [0, 0, 1], D: [1, 0, 0] }, [C, D])).matched, { index: 1, ...D });
    // B's first zero comes after C held, so C wins at once, not when B confirms
    const t1 = Date.now();
    assert.deepEqual((await pick({ A: [0, 1], B: [1, 0, 0], C: [1] }, [A, B, C])).matched, { index: 2, ...C });
    assert.ok(Date.now() - t1 < 1_000, `returned after ${Date.now() - t1} ms`);
    // two gones pending either side of C: A (lower) confirms and wins; a gone pending only above C does not hold it
    assert.deepEqual((await pick({ A: [1, 0, 0], C: [0, 1], B: [1, 0, 0] }, [A, C, B])).matched, { index: 0, ...A });
    const k3 = {};
    assert.deepEqual((await pick({ C: [1], B: [0, 0] }, [C, B], k3)).matched, { index: 0, ...C });
    assert.equal(k3.B.length, 1, 'a gone above C held it a poll');
    // at timeout 0: a gone's first zero gets its confirming poll; a plain miss gets none; a hold on that poll still returns
    assert.deepEqual((await act.waitFor(per({ A: [0, 0] }), { any: [A], timeout: 0 })).matched, { index: 0, ...A });
    const k4 = {};
    await assert.rejects(act.waitFor(per({ C: [0] }, k4), { any: [C], timeout: 0 }), { code: 'TIMEOUT' });
    assert.equal(k4.C.length, 1, 'a plain miss got an extra poll');
    // a lower gone pending on the deadline winner's poll still gets its confirming poll
    assert.deepEqual((await act.waitFor(per({ A: [1, 0, 0], C: [0, 1] }), { any: [A, C], timeout: 50 })).matched, { index: 0, ...A });
    // a gone whose text never came is still looked for, so C wins when it shows meanwhile, or beside it at the deadline
    assert.deepEqual((await pick({ A: [0], C: [0, 0, 0, 1] }, [A, C])).matched, { index: 1, ...C });
    const beside = await act.waitFor(per({ A: [0], C: [1] }), { any: [A, C], timeout: 0 });
    assert.deepEqual([beside.matched, beside.cutShort], [{ index: 1, ...C }, undefined]);
    // B's first zero, on the last poll, keeps C for a poll that does not come: C held, and A was only looked for
    const kept = await act.waitFor(per({ A: [0], B: [1, 0], C: [0, 1] }), { any: [A, B, C], timeout: 0 });
    assert.deepEqual([kept.matched, kept.cutShort], [{ index: 2, ...C }, undefined]);
    await assert.rejects(act.waitFor(per({ A: [0, 0, 1] }), { any: [A], timeout: 150 }), { code: 'TIMEOUT' }, 'it shows on the last poll');
    assert.deepEqual((await act.waitFor(per({ A: [1, 0], C: [0, 1], B: [0, 1] }), { any: [A, C, B], timeout: 0 })).matched, { index: 1, ...C });
    // the same condition object twice is two conditions: one zero confirms neither
    await assert.rejects(act.waitFor(per({ A: [0, 0, 1] }), { any: [A, A], timeout: 300 }), { code: 'TIMEOUT' }); // A is read twice a poll
    // two gones that alternate past the deadline get one extra poll, not an endless wait
    const t0 = Date.now();
    const alt = (start) => Array.from({ length: 40 }, (_, i) => (i + start) % 2);
    // ... and alternating lower gones never keep a held C waiting: it returns on the next poll
    const t2 = Date.now();
    assert.deepEqual((await pick({ A: alt(0), B: alt(1), C: [1] }, [A, B, C])).matched, { index: 2, ...C });
    assert.ok(Date.now() - t2 < 1_000, `held C returned after ${Date.now() - t2} ms`);
    await assert.rejects(act.waitFor(per({ a: alt(0), b: alt(1) }), { any: [{ text: 'a', gone: true }, { text: 'b', gone: true }], timeout: 0 }), { code: 'TIMEOUT' });
    assert.ok(Date.now() - t0 < 1_000, `stopped after ${Date.now() - t0} ms`);
  });

  // near: stale matches that each burn their read timeout stop at the whole search's 3 s; a closed page keeps the
  // partial list, and any other error (a bug) surfaces instead of an empty near.
  await t.test('near stops at 3 s over stale matches, keeps a closed page partial, and surfaces a bug', { timeout: 20_000 }, async () => {
    const stale = { evaluate: (fn, arg, { timeout }) => new Promise((_, no) => setTimeout(() => no(new Error('Timeout')), timeout)) };
    const t0 = Date.now();
    assert.deepEqual(await act.near('Order', () => ({ all: async () => Array(10).fill(stale) })), []);
    assert.ok(Date.now() - t0 < 5_000, `took ${Date.now() - t0} ms`); // 3 s plus one 1 s read
    assert.deepEqual(await act.near('Order', () => ({ all: async () => { throw new Error('Target page, context or browser has been closed'); } })), []);
    await assert.rejects(act.near('Order', () => ({ all: async () => { throw new TypeError('boom'); } })), /boom/);
  });

  // One match whose evaluate honours the timeout it is given; without one it answers painted after 3 s (a real stall is 30 s).
  await t.test('a match whose covered read is lost is skipped until the time is up, then shown; any other error surfaces', { timeout: 10_000 }, async () => {
    const vanishing = (fail) => ({ page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '',
      ...copiesOf({ count: async () => 1, nth: () => ({ evaluate: (fn, arg, o) => (o?.timeout ? Promise.reject(fail) : new Promise((r) => setTimeout(r, 3_000, { covered: [], checked: 1 }))) }) }) });
    // A busy page, or a match gone since the count, loses every read: the text in the DOM is shown as on main, but only at the deadline.
    const t0 = Date.now();
    const e = await act.waitFor(vanishing(Object.assign(new Error('Timeout 250ms exceeded'), { name: 'TimeoutError' })), { text: 'x', timeout: 600 }).then((r) => r, (x) => x);
    const took = Date.now() - t0;
    assert.equal(e?.coverUnchecked, true, String(e));
    assert.ok(took >= 550 && took < 5_000, `took ${took} ms`);
    // With any, a lost read is weighed after the polls, so another condition's slow poll cannot carry it past the deadline.
    const anyLost = await act.waitFor(vanishing(Object.assign(new Error('Timeout'), { name: 'TimeoutError' })), { any: [{ toast: 'never' }, { text: 'x' }], timeout: 300 });
    assert.deepEqual([anyLost.matched, anyLost.coverUnchecked], [{ index: 1, text: 'x' }, true]);
    // A save that navigates destroys the context mid-read: that match is skipped too, not an error.
    const nav = new Error('locator.evaluate: Execution context was destroyed, most likely because of a navigation');
    assert.equal((await act.waitFor(vanishing(nav), { text: 'x', timeout: 600 })).coverUnchecked, true);
    assert.equal((await act.waitFor(vanishing(new Error('locator.evaluate: Frame was detached')), { text: 'x', timeout: 600 })).coverUnchecked, true);
    // One copy collapsed, the other's read lost on every poll: the lost copy is unread, so shown with coverUnchecked.
    const half = { page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '', ...copiesOf({ count: async () => 2,
      nth: (i) => ({ evaluate: (fn, arg, o) => (i ? new Promise((_, no) => setTimeout(no, o.timeout, Object.assign(new Error('Timeout'), { name: 'TimeoutError' })))
        : Promise.resolve({ covered: [], checked: 0, clipped: true })) }) }) };
    assert.equal((await act.waitFor(half, { text: 'x', timeout: 300 }).then((r) => r, (x) => x))?.coverUnchecked, true);
    // Covered on the early polls, every read skipped on the last: the cover seen last still names the failure.
    let reads = 0;
    const late = { page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '', ...copiesOf({ count: async () => 1,
      nth: () => ({ evaluate: async () => { if ((reads += 1) > 2) throw Object.assign(new Error('Timeout 1000ms exceeded'), { name: 'TimeoutError' }); return { covered: [{ text: 'x', top: { tag: 'span', label: '' } }], checked: 1 }; } }) }) };
    assert.equal((await act.waitFor(late, { text: 'x', timeout: 600 }).then(() => null, (x) => x))?.code, 'TEXT_COVERED');
    await assert.rejects(act.waitFor(vanishing(new Error('boom')), { text: 'x', timeout: 600 }), (x) => x.message === 'boom');
    await assert.rejects(act.waitFor(vanishing(new Error('canvas context lost')), { text: 'x', timeout: 600 }), (x) => x.message === 'canvas context lost'); // a page bug, not a navigation
    // Three slow matches on a short wait: each read gets the time left, not a full second, so the wait ends near its timeout.
    const slow = { page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '', ...copiesOf({ count: async () => 3,
      nth: () => ({ evaluate: (fn, arg, o) => new Promise((_, no) => setTimeout(no, o.timeout, Object.assign(new Error('Timeout'), { name: 'TimeoutError' }))) }) }) };
    const t1 = Date.now();
    assert.equal((await act.waitFor(slow, { text: 'x', timeout: 300 })).coverUnchecked, true);
    assert.ok(Date.now() - t1 < 2_000, `took ${Date.now() - t1} ms`);
    // timeoutMs 0 checks once: a lost read is shown at once, not a TIMEOUT for a text the DOM has.
    assert.equal((await act.waitFor(vanishing(Object.assign(new Error('Timeout'), { name: 'TimeoutError' })), { text: 'x', timeout: 0 })).coverUnchecked, true);
    // A read that has found its match but runs on in the page: Playwright's timeout no longer applies, the time left does.
    const stuck = { page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '', ...copiesOf({ count: async () => 1, nth: () => ({ evaluate: () => new Promise(() => {}) }) }) };
    const t2 = Date.now();
    const out = await Promise.race([act.waitFor(stuck, { text: 'x', timeout: 300 }).then((r) => r, (x) => x), new Promise((r) => { setTimeout(r, 4_000, 'still reading').unref(); })]);
    assert.equal(out?.coverUnchecked, true, String(out));
    assert.ok(Date.now() - t2 < 2_000, `took ${Date.now() - t2} ms`);
  });

  // Both hold on the first poll, in either order: the lower index wins.
  await t.test('a tie goes to the lower index', { timeout: 30_000 }, async () => {
    const p = await page('<main>Done</main>');
    await toast(p, 'Saved');
    const [toastFirst, textFirst] = [[{ toast: 'Saved' }, { text: 'Done' }], [{ text: 'Done' }, { toast: 'Saved' }]];
    assert.deepEqual((await act.waitFor(p.locator('body'), { any: toastFirst, timeout: 1_000 })).matched, { index: 0, toast: 'Saved', type: 'error' });
    assert.deepEqual((await act.waitFor(p.locator('body'), { any: textFirst, timeout: 1_000 })).matched, { index: 0, text: 'Done' });
  });

  await t.test('no conditions, one with neither text nor toast, or a gone toast is BAD_ARGS', { timeout: 30_000 }, async () => {
    const p = await page();
    for (const any of [[], [{}], [{ gone: true }], [{ text: 'x' }, {}]]) {
      await assert.rejects(act.waitFor(p.locator('body'), { any, timeout: 300 }), { code: 'BAD_ARGS' }, JSON.stringify(any));
    }
    // A toast is recorded, never removed, so a gone toast would only be a slow match: refused instead.
    await assert.rejects(act.waitFor(p.locator('body'), { any: [{ toast: 'Saved', gone: true }], timeout: 300 }), { code: 'BAD_ARGS', message: /gone is for text/ });
    await assert.rejects(act.waitFor(p.locator('body'), { any: [{ text: 'x' }], gone: true, timeout: 300 }), { code: 'BAD_ARGS' }, 'a top-level gone beside any');
  });

  await t.test('TIMEOUT names every condition and carries the toasts', { timeout: 30_000 }, async () => {
    const p = await page('<main><p>still here</p></main>');
    await act.armToasts(p);
    await toast(p, 'Unrelated');
    const any = [{ text: 'first missing' }, { text: 'still here', gone: true }, { toast: 'third toast' }];
    const e = await act.waitFor(p.locator('body'), { any, timeout: 500 }).then(() => null, (x) => x);
    assert.equal(e?.code, 'TIMEOUT', String(e));
    for (const word of ['"first missing" to show', '"still here" to go', 'a toast with "third toast"']) assert.ok(e.message.includes(word), e.message);
    assert.deepEqual([e.evidence.conditions, e.evidence.toasts.map((x) => x.title)], [any, ['Unrelated']]);
    await assert.rejects(act.waitFor(p.locator('body'), { any: [{ text: 'x', toast: 'y' }] }), { code: 'BAD_ARGS' });
  });

  // Playwright read 0 as no limit; here it is one check, so a text that is not there yet fails at once.
  await t.test('timeout 0 checks once', { timeout: 30_000 }, async () => {
    const p = await page('<main>here now</main>');
    assert.deepEqual(Object.keys(await act.waitFor(p.locator('body'), { text: 'here now', timeout: 0 })), ['found']);
    const outcome = act.waitFor(p.locator('body'), { any: [{ text: 'not yet' }], timeout: 0 }).then(() => 'held', (e) => e.code);
    assert.equal(await Promise.race([outcome, new Promise((r) => setTimeout(() => r('still waiting'), 2_000))]), 'TIMEOUT');
  });

  await t.test('a single text call returns and fails as before, with no matched or toasts', { timeout: 30_000 }, async () => {
    const p = await page('<main>here now</main>');
    const r = await act.waitFor(p.locator('body'), { text: 'here now' });
    assert.deepEqual([Object.keys(r), Object.getOwnPropertySymbols(r)], [['found'], [AT]]);
    const e = await act.waitFor(p.locator('body'), { text: 'not here', timeout: 300 }).then(() => null, (x) => x);
    assert.deepEqual([e?.code, Object.keys(e.evidence)], ['TIMEOUT', ['text', 'gone', 'timeout', 'snapshot']]);
  });
});

// No org: a chart draws its bars as svg shapes with no role, name or text, two of them the same but for their place.
test('hover by selector reaches an svg bar with no name', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<svg width="200" height="100"><rect class="bar" x="10" y="20" width="30" height="80"></rect><rect class="bar" x="60" y="40" width="30" height="60"></rect></svg><p></p>
    <script>document.querySelectorAll('.bar').forEach((b, i) => b.addEventListener('mouseenter', () => { document.querySelector('p').textContent = 'Bar ' + (i + 1); }));</script>`);
  await act.hover(page, { selector: '.bar', nth: 2, timeout: 2_000 });
  assert.equal(await page.locator('p').innerText(), 'Bar 2');
  await assert.rejects(act.hover(page, { selector: '.bar', timeout: 300 }), (e) => e.code === 'AMBIGUOUS' && e.evidence.count === 2 && /give nth/.test(e.message));
  await assert.rejects(act.hover(page, { selector: '.bar', nth: 3, timeout: 300 }), (e) => e.code === 'NOT_FOUND' && /no number 3/.test(e.message));
  await assert.rejects(act.hover(page, { selector: '.none', timeout: 300 }), { code: 'NOT_FOUND' });
  await assert.rejects(act.hover(page, { selector: '.bar', name: 'Go', timeout: 300 }), { code: 'BAD_ARGS' });
});

// No org: a chart lays one clear shape over a column of bars and opens its tooltip from that; a layer that is not the chart's refuses.
test('hover by selector goes through the chart\'s own clear shape, not a layer over the chart', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<svg width="200" height="100"><rect class="bar" x="10" y="20" width="30" height="80"></rect><path class="arc" d="M100 90 A40 40 0 0 1 180 90 L170 90 A30 30 0 0 0 110 90 Z"></path><rect class="hit" x="0" y="0" width="200" height="100" fill="transparent"></rect></svg><p></p>
    <script>document.querySelector('.hit').addEventListener('mousemove', (e) => { document.querySelector('p').textContent = 'At ' + Math.round(e.offsetX); });</script>`);
  await act.hover(page, { selector: '.bar', timeout: 1_000 });
  assert.match(await page.locator('p').innerText(), /^At \d+/);
  await assert.rejects(act.hover(page, { selector: '.arc', timeout: 500 }), (e) => e.code === 'TARGET_COVERED', 'the centre of an arc is not on it');
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-label="New Order" style="position:fixed;inset:0"></div>'));
  await assert.rejects(act.hover(page, { selector: '.bar', timeout: 500 }), (e) => e.code === 'TARGET_COVERED' && e.evidence.over === 'the dialog "New Order"');
});

test('hover by selector stops at a shape of the chart that shows, and goes over one below it, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const over = async (before, after) => {
    await page.setContent(`<svg width="300" height="200" onmouseover="document.title = event.target.id">${before}<rect class="bar" x="20" y="20" width="60" height="100" fill="blue" pointer-events="none"></rect>${after}</svg>`);
    return act.hover(page, { selector: '.bar', timeout: 500 }).then(() => page.title(), (e) => `${e.code} ${/id="(\w+)"/.exec(e.evidence.over)?.[1]}`);
  };
  const rect = (id, more) => `<rect id="${id}" width="200" height="110" ${more}></rect>`;
  assert.equal(await over('', rect('other', 'fill="red"')), 'TARGET_COVERED other');
  assert.equal(await over('', `${rect('other', 'fill="red"')}${rect('hit', 'fill="transparent"')}`), 'TARGET_COVERED hit', 'a solid one under a clear one');
  assert.equal(await over('', '<path id="line" d="M0 70H200" fill="none" stroke="red" stroke-width="120"></path>'), 'TARGET_COVERED line', 'the line of another series');
  assert.equal(await over(rect('plot', 'fill="white"'), ''), 'plot', 'the plot behind the bar');
  for (const clear of ['fill="none" pointer-events="all"', 'fill="red" fill-opacity="0"', 'fill="red" opacity="0"', 'fill="rgba(1, 2, 3, 0)"', ...['stroke-opacity="0"', 'stroke-width="0"', 'opacity="0"'].map((x) => `fill="transparent" stroke="red" ${x}`)]) assert.equal(await over('', rect('hit', clear)), 'hit', clear);
});

test('hover by selector goes past a value label to a part of the bar that shows, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const over = async (after) => {
    await page.setContent(`<svg width="300" height="200" onmouseover="document.title = event.target.id"><rect id="bar" x="20" y="20" width="60" height="100" fill="blue"></rect>${after}</svg>`);
    return act.hover(page, { selector: '#bar', timeout: 500 }).then(() => page.title(), (e) => e.message);
  };
  const label = '<text id="label" x="36" y="75">420</text>';
  assert.equal(await over(label), 'bar');
  assert.equal(await over('<path id="line" d="M0 70H200" fill="none" stroke="red" stroke-width="4"></path>'), 'bar', 'the line of another series');
  assert.equal(await over(`${label}<rect id="hit" width="200" height="200" fill="transparent"></rect>`), 'hit', 'the clear shape over both');
  assert.match(await over('<rect id="other" width="200" height="200" fill="red"></rect>'), /covered by <rect.*id="other".*: none of the points tried on it shows/);
});

test('a hover names what covers its target inside the same dialog, and a second dialog over it, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const over = async (cover) => {
    await page.setContent(`<div role="dialog" aria-label="New Account" style="position:fixed;inset:0"><button>Help</button>${cover}</div>`);
    return act.hover(page, { name: 'Help', timeout: 500 }).then(() => 'hovered', (e) => `${e.code} ${e.evidence.over}`);
  };
  assert.match(await over('<b class="spin" style="position:absolute;inset:0"></b>'), /^TARGET_COVERED <b [^>]*class="spin"/);
  await page.setContent('<table><tr><td>Acme</td><td><button>Edit</button></td></tr></table>');
  await assert.rejects(act.click(page, { row: 'Acme', download: true, timeout: 500 }), /"button" started no download/);
  await page.setContent('<table><tr><td>Acme</td><td><button>Edit</button></td></tr></table><b style="position:fixed;inset:0"></b>');
  await assert.rejects(act.hover(page, { row: 'Acme', role: 'button', timeout: 500 }), (e) => e.code === 'TARGET_COVERED' && e.message.includes('"button" is covered by <b'), 'one aimed at by its role alone');
  assert.equal(await over('<div role="dialog" aria-label="Discard?" style="position:absolute;inset:0">Sure?</div>'), 'TARGET_COVERED the dialog "Discard?"');
});

// No org: an object home that swaps its address for its list's 700 ms after it opens, as Lightning's does, and one that keeps it.
test('a click on an object home waits until it is its list, and once only on a home that is no list', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: `<button onclick="document.title = location.pathname">Go</button>
    <script>if (/Listed/.test(location.pathname)) setTimeout(() => history.replaceState({}, '', '/lightning/o/Listed/list?filterName=__Recent'), 700);</script>` }));
  const click = async () => { const from = Date.now(); await act.click(page, { name: 'Go' }); return [await page.title(), Date.now() - from]; };
  await page.goto('http://org.test/lightning/o/Listed/home');
  assert.equal((await click())[0], '/lightning/o/Listed/list');
  await page.goto('http://org.test/lightning/o/Custom/home');
  assert.equal((await click())[0], '/lightning/o/Custom/home');
  const [, again] = await click();
  assert.ok(again < 2_500, `the second click waited ${again} ms`);
});

// act.hover on a local page: a hover colour, a tooltip shown only while the mouse is over its wrapper, and a focus
// outline; the control for each is the same reading before the hover, or after a hover without focus.
test('act hover, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<style>button.h:hover{background:rgb(255,0,0)} button.h:focus{outline:3px solid rgb(0,0,255)}
    .tip{display:none} .wrap:hover .tip{display:block} a.v{outline:none} a.v:focus-visible{outline:2px dashed rgb(0,128,0)}</style>
    <div class="wrap"><button class="h">Go</button><span class="tip">Tip text</span></div><button>Other</button>
    <a class="v" href="#x">Visible ring</a><span class="icon">Info</span>`);
  const body = page.locator('body');
  const { layer } = require('..');
  const read = async () => {
    const r = (await layer.measure(body, { selector: 'button.h', styles: ['background-color', 'outline-style'] })).elements[0].styles;
    return [r['background-color'], r['outline-style'], (await layer.measure(body, { selector: '.tip' })).rendered];
  };

  await t.test('hover applies the hover style and shows the tooltip, without focus', async () => {
    const before = await read();
    assert.notEqual(before[0], 'rgb(255, 0, 0)');
    assert.equal(before[2], 0);
    const r = await act.hover(body, { name: 'Go' });
    assert.ok(r[AT].hovered);
    assert.deepEqual(await read(), ['rgb(255, 0, 0)', before[1], 1]);
  });

  await t.test('focus adds the focus outline, and the hover moves with the next hover', async () => {
    await act.hover(body, { name: 'Go', focus: true });
    assert.equal((await read())[1], 'solid');
    await act.hover(body, { name: 'Other' });
    const after = await read();
    assert.deepEqual([after[0] !== 'rgb(255, 0, 0)', after[2]], [true, 0], JSON.stringify(after));
  });

  // After a mouse click Chrome draws no :focus-visible ring on a programmatic focus; the keyboard press restores it.
  await t.test('a focus-visible ring shows after an earlier click', async () => {
    await act.click(body, { name: 'Other' });
    await act.hover(body, { name: 'Visible ring', role: 'link', focus: true });
    const ring = (await layer.measure(body, { selector: 'a.v', styles: ['outline-style'] })).elements[0].styles['outline-style'];
    assert.equal(ring, 'dashed');
  });

  await t.test('the keypress reaches the focused target, not what held focus before', async () => {
    await page.evaluate(() => {
      const i = document.createElement('input'); i.setAttribute('aria-label', 'Earlier box'); document.body.append(i);
      window.keysOnEarlier = 0; i.addEventListener('keydown', () => { window.keysOnEarlier += 1; });
    });
    await act.click(body, { name: 'Earlier box', role: 'textbox' });
    await act.hover(body, { name: 'Go', focus: true });
    assert.equal(await page.evaluate(() => window.keysOnEarlier), 0);
  });

  await t.test('focus on an element that cannot hold it throws NOT_FOCUSABLE', async () => {
    await act.click(body, { name: 'Earlier box', role: 'textbox' });
    const keys = await page.evaluate(() => window.keysOnEarlier);
    await assert.rejects(act.hover(body, { text: 'Info', focus: true }), (e) => e.code === 'NOT_FOCUSABLE' && /focus is on input/.test(e.message));
    assert.equal(await page.evaluate(() => window.keysOnEarlier), keys, 'a refused focus sends no key to what holds focus');
    await act.hover(body, { text: 'Info' }); // a hover alone is fine there
  });
});

// No org: the clip card's label holds its hidden hover card, so the label's text is its own plus the card's (F-flow-21).
test('hover by text reaches a label that holds a hidden hover card, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<style>.card{display:none} .host:hover .card{display:block}</style>
    <span class="host">Shipment<span class="card">Hover card: three parcels, one pallet</span></span><p>Shipment details</p>`);
  const body = page.locator('body');
  const { layer } = require('..');
  assert.equal((await layer.measure(body, { selector: '.card' })).rendered, 0);
  await act.hover(body, { text: 'Shipment', timeout: 1_000 });
  assert.equal((await layer.measure(body, { selector: '.card' })).rendered, 1, 'the mouse is on the label, so its card opens');
  await act.hover(body, { text: 'Shipment details', timeout: 1_000 }); // a plain exact text still aims at its own element
  assert.equal((await layer.measure(body, { selector: '.card' })).rendered, 0);
  await assert.rejects(act.hover(body, { text: 'Shipmen', timeout: 1_000 }), (e) => e.code === 'NOT_FOUND'); // still exact
});

// No org: a row named by a text across two cells ("Todo 60"), as the error's rows print it (F-flow-27).
test('row text that crosses a cell boundary finds its one row, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const tr = (n, kind, score) => `<tr><td>Item ${n}</td><td>${kind}</td><td>${score}</td><td><input type=checkbox aria-label="Select Item ${n}"></td></tr>`;
  await page.setContent(`<table>${tr(1, 'Todo', 6)}${tr(2, 'Todo', 60)}${tr(3, 'Done', 60)}</table>`);
  const checked = () => page.$$eval('input', (els) => els.map((e) => e.checked));
  await act.click(page, { role: 'checkbox', row: 'Todo 60', timeout: 1_000 });
  assert.deepEqual(await checked(), [false, true, false]);
  await act.hover(page, { role: 'checkbox', row: 'todo  60', timeout: 1_000 }); // case and spaces as before
  await act.click(page, { role: 'checkbox', row: 'Todo 6', timeout: 1_000 }); // each cell whole: not the row of 60
  assert.deepEqual(await checked(), [true, true, false]);
  await assert.rejects(act.click(page, { role: 'checkbox', row: '60', timeout: 500 }),
    (e) => e.code === 'AMBIGUOUS_ROW' && /2 of 3 rows/.test(e.message) && e.evidence.rows[0] === 'Item 2 Todo 60');
  // Cells run together, half a cell at either end, and a text no row holds.
  for (const row of ['Item 2Todo', 'odo 60', '2 Todo', 'Todo 61', '60 (']) await assert.rejects(act.click(page, { role: 'checkbox', row, timeout: 300 }), (e) => e.code === 'ROW_NOT_FOUND', row);
  assert.deepEqual(await checked(), [true, true, false]);
});

// No org: "BK-1" pressed Cancel on BK-10 when only that row showed. A row is found by the whole text of a cell (F).
test('row text that is only part of a cell finds no row and lists the rows that hold it, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const show = (...cells) => page.setContent(`<table>${cells.map((c, i) => `<tr><td>${c}</td><td>x</td><td><button onclick="window.hit = ${i}">Cancel</button></td></tr>`).join('')}</table>`);
  const press = (row) => act.click(page, { name: 'Cancel', row, timeout: 500 }).then(() => page.evaluate(() => window.hit), (e) => e);
  await show('BK-10');
  const e = await press('BK-1');
  assert.equal(e.code, 'ROW_NOT_FOUND', String(e));
  assert.match(e.message, /0 of 1 rows contain "BK-1" as a whole cell; 1 hold it as part of one/);
  assert.deepEqual(e.evidence.rows, ['BK-10 x Cancel']);
  assert.equal(await page.evaluate(() => window.hit), undefined, 'nothing was pressed');
  await show('BK-10', 'BK-1');
  assert.equal(await press('bk-1'), 1, 'the exact cell beside a longer one, in any case');
  // One element of a cell's line is not the cell; the whole line is.
  await show('<span>BK-1</span> <span>(old)</span>');
  assert.equal((await press('BK-1')).code, 'ROW_NOT_FOUND');
  assert.equal(await press('BK-1 (old)'), 0);
  // Visually hidden text beside the value (an inline edit pencil) is a line of its own.
  await show('BK-1<span style="position:absolute;width:1px;height:1px;overflow:hidden">Edit Name</span>');
  assert.equal(await press('BK-1'), 0);
  await show(...Array.from({ length: 12 }, (_, i) => `BK-1${i}`));
  assert.equal((await press('BK-1')).evidence.rows.length, 10);
});

// No org: innerText is empty over a native shadow root, where the org's list view keeps the name link.
test('row text in a cell\'s shadow root finds its row, whole only, and again after the row is drawn anew, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<table></table>');
  await page.evaluate(() => {
    window.draw = () => {
      document.querySelector('table').innerHTML = '<tr><th><x-name></x-name></th><td><button onclick="window.hit = true">Cancel</button></td></tr>';
      document.querySelector('x-name').attachShadow({ mode: 'open' }).innerHTML = '<a href="#">SMOKE  TEST 10</a><button>Edit Name</button>';
    };
    window.draw();
  });
  for (const row of ['SMOKE TEST 1', 'TEST 10']) await assert.rejects(act.click(page, { name: 'Cancel', row, timeout: 300 }), (e) => e.code === 'ROW_NOT_FOUND', row);
  const button = await act.resolve(page, { name: 'Cancel', role: 'button', row: 'smoke test 10', timeout: 1_000 });
  await page.evaluate(() => window.draw());
  await button.click({ timeout: 1_000 });
  assert.equal(await page.evaluate(() => window.hit), true);
  // Beside a cell that only holds the text: the shadow cell is still the whole text, and a part of either is none.
  await page.evaluate(() => { document.querySelector('tr').insertAdjacentHTML('beforeend', '<td>Parent of <b>SMOKE TEST 10</b></td><td>SMOKE TEST 100</td>'); window.hit = false; });
  await act.click(page, { name: 'Cancel', row: 'SMOKE TEST 10', timeout: 1_000 });
  assert.equal(await page.evaluate(() => window.hit), true);
  await page.evaluate(() => { document.querySelector('x-name').shadowRoot.querySelector('a').textContent = 'other'; });
  await assert.rejects(act.click(page, { name: 'Cancel', row: 'SMOKE TEST 10', timeout: 300 }), { code: 'ROW_NOT_FOUND' }, 'control: a bold part of a cell is not the cell');
  await page.setContent('<div role="grid"><div role="row">Parent of <b>BK-1</b> <button>Cancel</button></div></div>');
  await assert.rejects(act.click(page, { name: 'Cancel', row: 'BK-1', timeout: 300 }), { code: 'ROW_NOT_FOUND' }, 'nor is a bold part of a row with no cells the row');
  // A part of a shadow cell is not the cell either, nor is text that is not drawn; and a cell drawn anew keeps its row out.
  const refused = (what) => assert.rejects(act.click(page, { name: 'Cancel', row: 'SMOKE TEST 10', timeout: 300 }), { code: 'ROW_NOT_FOUND' }, what);
  await page.setContent('<table><tr><td>SMOKE TEST 100</td><td><x-part></x-part></td><td><button>Cancel</button></td></tr></table>');
  await page.evaluate(() => { document.querySelector('x-part').attachShadow({ mode: 'open' }).innerHTML = 'Parent of <b>SMOKE TEST 10</b>'; });
  await refused('a bold part of a shadow cell');
  await page.setContent('<table><tr><td>SMOKE TEST 100</td><td>Ann<div style="display:none">SMOKE TEST 10</div></td><td><button>Cancel</button></td></tr></table>');
  await refused('a hidden hover card');
  await page.setContent('<table><tr><td>Ann<details><summary>More</summary><p>SMOKE TEST 10</p></details></td><td><button>Cancel</button></td></tr></table>');
  await refused('a text in a closed details');
  await page.locator('details').evaluate((e) => { e.open = true; });
  await act.click(page, { name: 'Cancel', row: 'SMOKE TEST 10', timeout: 1_000 }); // control
  // The row whose cells hold the text nowhere but in the shadow root: a part of it there is not the cell.
  const cell = async (shadow, light = '') => {
    await page.setContent(`<table><tr><td>Ann</td><td><x-part>${light}</x-part></td><td>60</td><td><button onclick="window.hit = 1">Cancel</button></td></tr></table>`);
    await page.evaluate((html) => { window.hit = 0; document.querySelector('x-part').attachShadow({ mode: 'open' }).innerHTML = html; document.querySelector('x-part').shadowRoot.querySelector('x-in')?.attachShadow({ mode: 'open' }).append(document.createElement('slot')); }, shadow);
  };
  await cell('Parent of <b>SMOKE TEST 10</b>');
  await refused('a bold part, with the text in no other cell');
  await cell('<x-in>Parent of <b>SMOKE TEST 10</b></x-in>');
  await refused('a bold part slotted into a component of the shadow root');
  await cell('<span style="visibility:hidden">SMOKE TEST 10</span>');
  await refused('text that is not visible');
  await cell('<span>SMOKE TEST 10</span><span>New</span>');
  await assert.rejects(act.click(page, { name: 'Cancel', row: 'SMOKE TEST 10', timeout: 300 }), (e) => e.code === 'ROW_NOT_FOUND' && /SMOKE TEST 10New/.test(e.evidence.rows[0]), 'the refusal gives the text to use, as drawn');
  for (const [what, shadow, light, row] of [
    ['a badge beside it', '<a>SMOKE TEST 10</a><span style="display:inline-flex">New</span>', '', 'SMOKE TEST 10'],
    ['the text it was refused with', '<span>SMOKE TEST 10</span><span>New</span>', '', 'SMOKE TEST 10New'],
    ['a name slotted into a component of the shadow root', '<x-in><b>SMOKE TEST 10</b></x-in>', '', 'SMOKE TEST 10'],
    ['cells side by side, one of them in a shadow root', '<a>SMOKE TEST 10</a>', '', 'SMOKE TEST 10 60'],
  ]) {
    await cell(shadow, light);
    await act.click(page, { name: 'Cancel', row, timeout: 1_000 });
    assert.equal(await page.evaluate(() => window.hit), 1, what);
  }
  await page.setContent('<table><tr><td>SMOKE TEST 10</td><td><button onclick="window.hit = 1">Cancel</button></td></tr><tr><td id="p">Parent of <b>SMOKE TEST 10</b></td><td><button>Cancel</button></td></tr></table>');
  const kept = await act.resolve(page, { name: 'Cancel', role: 'button', row: 'SMOKE TEST 10', timeout: 1_000 });
  await page.evaluate(() => { const p = document.querySelector('#p'); p.replaceWith(Object.assign(document.createElement('td'), { innerHTML: p.innerHTML })); });
  assert.equal(await kept.count(), 1, 'the other row stays ruled out when its cell is drawn again');
  // In an iframe too (a report), aimed as scopeOf aims.
  await page.setContent('<iframe srcdoc="<table><tr><td>BK-10</td></tr><tr><td>BK-1</td><td><input type=checkbox></td></tr></table>"></iframe>');
  const body = page.locator('iframe').contentFrame().locator('body');
  await act.click(body, { role: 'checkbox', row: 'BK-1', timeout: 2_000 });
  assert.equal(await body.getByRole('checkbox').isChecked(), true);
});

// No org: an SVG row has no innerText; it no longer stops the marking, so a text across two cells after it is found (R12).
test('an SVG row before a table row does not stop the row text across cells, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<svg><g role="row"><text>chart</text></g></svg><table><tr><td>Item 2</td><td>Todo</td><td>60</td>'
    + '<td><input type=checkbox aria-label="Select Item 2"></td></tr></table>');
  await act.click(page, { role: 'checkbox', row: 'Todo 60', timeout: 1_000 });
  assert.equal(await page.$eval('input', (e) => e.checked), true);
  // A page error in the marking is that error, not ROW_NOT_FOUND with no cause.
  await page.$eval('td', (e) => Object.defineProperty(e, 'innerText', { get() { throw new Error('row read broke'); } }));
  await assert.rejects(act.click(page, { role: 'checkbox', row: 'Todo 60', timeout: 500 }), /row read broke/);
});

// No org: sf_on_top and sf_measure aim with includeHidden, which adds aria-hidden text to a name: a column header's
// hidden sort label, a required box's asterisk. The name the page shows still finds them (F-fixtures-11, -21).
test('with includeHidden, a name the page shows finds its element, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<table><thead><tr><th scope="col">SFUIC Email<span aria-hidden="true">Sort</span></th><th scope="col">SFUIC Amount</th></tr></thead>
    <tr><td><a href="#">Email two@example.com</a></td><td>$250.00</td></tr></table>
    <label for="n"><abbr title="required" aria-hidden="true">*</abbr>Name</label><input id="n" required>
    <div aria-hidden="true"><button>Behind</button></div>`);
  const { layer } = require('..');
  const hidden = { timeout: 1_000, includeHidden: true };
  const at = (o) => act.resolve(page, { ...hidden, ...o }).then((l) => l.evaluate((e) => e.localName));
  assert.equal(await at({ role: 'link', name: 'Email two@example.com', row: 'Email two@example.com', column: 'SFUIC Email' }), 'a');
  assert.equal(await at({ role: 'textbox', name: 'Name' }), 'input');
  assert.equal(await at({ role: 'button', name: 'Behind' }), 'button', 'an aria-hidden area still resolves');
  assert.equal((await layer.onTop(page, { text: '$250.00', row: 'Email two@example.com', column: 'SFUIC Amount', timeout: 1_000 })).visible, 1);
  await assert.rejects(act.resolve(page, { ...hidden, role: 'textbox', name: 'Nam' }), (e) => e.code === 'NOT_FOUND'); // still exact
});

// No org: two tables share a column label; the row names one table, so its own header is the column (F-fixtures-12).
test('a column label shared by two tables is the one in the row\'s table, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<table role="treegrid"><thead><tr><th scope="col">SFUIC Name</th><th scope="col">SFUIC Amount</th></tr></thead>
    <tr><td>SFUIC Row One</td><td>$100.00</td></tr></table>
    <table><thead><tr><th scope="col">SFUIC Note</th><th scope="col">SFUIC Name</th><th scope="col">SFUIC Amount</th></tr></thead>
    <tr><td>$250.00</td><td>SFUIC Row Two</td><td><button>$250.00</button></td></tr></table>`);
  const at = (o) => act.resolve(page, { timeout: 1_000, ...o }).then((l) => l.evaluate((e) => e.outerHTML));
  assert.equal(await at({ text: '$250.00', row: 'SFUIC Row Two', column: 'SFUIC Amount' }), '<button>$250.00</button>');
  assert.equal(await at({ text: '$100.00', row: 'SFUIC Row One', column: 'SFUIC Amount' }), '<td>$100.00</td>');
  await act.hover(page, { role: 'button', name: '$250.00', row: 'SFUIC Row Two', column: 'SFUIC Amount', timeout: 1_000 });
  // With no row, nothing names a table: the shared label is still AMBIGUOUS.
  await assert.rejects(act.resolve(page, { text: '$250.00', column: 'SFUIC Amount', timeout: 500 }), (e) => e.code === 'AMBIGUOUS' && /2 columnheaders/.test(e.message));
});

// No org: the target is the cell under the column itself, aimed by its own role (F-fixtures-22, a chart's table).
test('a cell aimed by its own role with row and column is that cell, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<table><tr><th scope="col">Date</th><th scope="col">New</th><th scope="col">Total</th></tr>
    <tr><th scope="row">Jul 12</th><td>3</td><td>8</td></tr><tr><th scope="row">Jul 13</th><td>12</td><td>39</td></tr></table>
    <div role="grid"><div role="row"><span role="columnheader">Part</span><span role="columnheader">Stock</span></div>
    <div role="row"><span role="rowheader">Washer</span><span role="gridcell"><button>2</button></span></div></div>`);
  const at = (o) => act.resolve(page, { timeout: 1_000, ...o }).then((l) => l.evaluate((e) => e.outerHTML));
  assert.equal(await at({ role: 'cell', name: '39', row: 'Jul 13', column: 'Total' }), '<td>39</td>');
  assert.equal(await at({ role: 'rowheader', name: 'Washer', row: 'Washer', column: 'Part' }), '<span role="rowheader">Washer</span>');
  assert.equal(await at({ role: 'gridcell', name: '2', row: 'Washer', column: 'Stock' }), '<span role="gridcell"><button>2</button></span>');
  // What the cell holds is still found below it, and a cell of another name is still a miss.
  assert.equal(await at({ role: 'button', name: '2', row: 'Washer', column: 'Stock' }), '<button>2</button>');
  await assert.rejects(act.resolve(page, { role: 'cell', name: '12', row: 'Jul 13', column: 'Total', timeout: 500 }), (e) => e.code === 'NOT_FOUND');
  await act.hover(page, { role: 'cell', name: '39', row: 'Jul 13', column: 'Total', timeout: 1_000 });
});

// The repro on the component fixture: the Aura page's tree grid and datatable both have "SFUIC Amount".
test('a column label shared by a tree grid and a datatable aims in the row\'s table', { skip, timeout: 300_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const app = await session.openApp(s, 'SfUiC_App').catch((e) => { if (e.code === 'APP_UNAVAILABLE') return null; throw e; });
  if (!app) return t.skip('the org has no test/fixture-components app SfUiC_App');
  await nav.openTab(s, 'SfUiC_Aura_Nav');
  // The currency symbol is the org's locale ("$250.00", "₱250.00"), so the amount is matched without it.
  const aim = { text: /250\.00/, row: 'SFUIC Row Two', column: 'SFUIC Amount', timeout: 15_000 };
  assert.match(await (await act.resolve(s.page, aim)).innerText(), /^\D*250\.00$/);
  await act.hover(s.page, aim);
});

// No org: a validation line that collapses on blur moves the button up between press and release, as on the
// fixture's Check code, so no click reaches it; a click that lands and then moves its own button is not a miss.
test('a click whose target moved before the release is TARGET_MOVED; one that lands and moves is not', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<main><input aria-label="Code" onblur="document.getElementById('err').style.display = 'none'">
    <div id="err" style="height:18px">Use three capital letters</div>
    <button onclick="window.clicks = (window.clicks || 0) + 1">Check code</button>
    <button onclick="window.moves = (window.moves || 0) + 1; this.before(Object.assign(document.createElement('div'), { style: 'height:40px' }))">Grow</button></main>`);
  await page.getByRole('textbox', { name: 'Code' }).focus();
  await assert.rejects(act.click(page, { name: 'Check code', timeout: 2_000 }), (e) => {
    assert.equal(e.code, 'TARGET_MOVED', e.message);
    assert.ok(e.evidence.before.y - e.evidence.after.y > 10, JSON.stringify(e.evidence));
    return true;
  });
  assert.equal(await page.evaluate(() => window.clicks), undefined, 'the button never got the click');
  await act.click(page, { name: 'Check code', timeout: 2_000 });
  assert.equal(await page.evaluate(() => window.clicks), 1, 'with the line gone, the same click lands');
  await act.click(page, { name: 'Grow', timeout: 2_000 });
  assert.equal(await page.evaluate(() => window.moves), 1);
  // A container that takes the click on the way down keeps it from the button, but nothing moved: not a layout shift.
  await page.evaluate(() => {
    const wrap = Object.assign(document.createElement('div'), { innerHTML: '<button>Guarded</button>' });
    wrap.addEventListener('click', (e) => { window.taken = true; e.stopPropagation(); }, { capture: true });
    document.querySelector('main').append(wrap);
  });
  await act.click(page, { name: 'Guarded', timeout: 2_000 });
  assert.equal(await page.evaluate(() => window.taken), true);
  // A press that opens a layer over a button that does not move: the release lands on the layer, so no click either.
  await page.setContent(`<button onmousedown="document.body.insertAdjacentHTML('beforeend', '<div id=veil style=&quot;position:fixed;inset:0&quot;></div>')"
    onclick="window.veiled = true">Veiled</button>`);
  await assert.rejects(act.click(page, { name: 'Veiled', timeout: 2_000 }), (e) => e.code === 'CLICK_MISSED' && e.evidence.box.width > 0 && e.evidence.over?.tag === 'div' && /a layer the press opened over it/.test(e.message));
  assert.equal(await page.evaluate(() => window.veiled), undefined, 'the button never got the click');
  // A blur handler that disables the button at the press: no click reached it either, and no layer is to blame.
  await page.setContent('<input id=a onblur="document.getElementById(\'b\').disabled = true"><button id=b onclick="window.hit = 1">Go</button>');
  await page.focus('#a');
  await assert.rejects(act.click(page, { name: 'Go', timeout: 2_000 }), (e) => e.code === 'CLICK_MISSED' && e.evidence.disabled === true && /disabled/.test(e.message) && !/layer/.test(e.message));
});

// No org: the server sends evidence through JSON.stringify, where a RegExp name becomes {}, as NOT_FOUND already avoids.
test('every act error keeps a RegExp name as text in its evidence, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const named = (code, name) => (e) => e.code === code && JSON.parse(JSON.stringify(e.evidence)).name === String(name);
  await page.setContent(`<input aria-label="Code" onblur="document.getElementById('err').style.display = 'none'">
    <div id="err" style="height:18px">Use three capital letters</div><button>Check code</button>`);
  await page.getByRole('textbox', { name: 'Code' }).focus();
  await assert.rejects(act.click(page, { name: /check code/i, timeout: 2_000 }), named('TARGET_MOVED', /check code/i));
  await page.setContent(`<button onmousedown="document.body.insertAdjacentHTML('beforeend', '<div style=&quot;position:fixed;inset:0&quot;></div>')">Veiled</button>`);
  await assert.rejects(act.click(page, { name: /veiled/i, timeout: 2_000 }), named('CLICK_MISSED', /veiled/i));
  await page.setContent('<span role="img" aria-label="Info icon">i</span>');
  await assert.rejects(act.hover(page, { role: 'img', name: /info/i, focus: true, timeout: 2_000 }), named('NOT_FOCUSABLE', /info/i));
  await page.setContent('<button>Export</button>');
  await assert.rejects(act.click(page, { name: /export/i, download: true, timeout: 1_000 }), named('NO_DOWNLOAD', /export/i));
  await page.setContent('<label>Size<select><option>Small</option></select></label>');
  await assert.rejects(act.fill(page, { name: /size/i, role: 'combobox', value: 'Large', timeout: 2_000 }), named('VALUE_NOT_FOUND', /size/i));
  await page.setContent('<label>Code<input maxlength="2"></label>');
  await assert.rejects(act.fill(page, { name: /code/i, value: 'ABC', timeout: 2_000 }), named('VALUE_NOT_SET', /code/i));
});

// No org: a white span painted over a status line. The text is in the DOM and visible to Playwright, but a user sees
// nothing, so waitFor must not call it shown.
test('waitFor does not take covered text as shown, no org', { timeout: 60_000 }, async (t) => {
  const browser = (await localPage(t)).context().browser();
  const page = async (html) => { const p = await localPage(t, browser); await p.setContent(html); return p; };
  const covered = '<main><p style="position:relative">Size chosen: Large<span style="position:absolute;inset:0;background:#fff"></span></p></main>';
  const clean = '<main><p style="position:relative">Size chosen: Large</p></main>';
  const text = 'Size chosen: Large';

  await t.test('covered text rejects TEXT_COVERED naming what covers it', { timeout: 30_000 }, async () => {
    const p = await page(covered);
    const e = await act.waitFor(p.locator('body'), { text, timeout: 500 }).then(() => null, (x) => x);
    assert.equal(e?.code, 'TEXT_COVERED', String(e));
    assert.equal(e.evidence.reason, 'covered');
    assert.deepEqual([e.evidence.covered.length, e.evidence.covered[0].index, e.evidence.covered[0].text, e.evidence.covered[0].top.tag], [1, 0, text, 'span']);
    assert.match(e.message, /"Size chosen: Large" is on the page but covered by span$/);
  });

  await t.test('covered text in an aria-hidden subtree is not weighed (pinned)', { timeout: 30_000 }, async () => {
    const p = await page('<main><p style="position:relative"><b aria-hidden="true">Size chosen: </b><b aria-hidden="true">Large</b><span style="position:absolute;inset:0;background:#fff"></span></p></main>');
    await act.waitFor(p.locator('body'), { text, timeout: 500 });
  });

  // The fixture's utility bar: text under a fixed bottom bar at this scroll is shown once scrolled to; a fixed layer
  // over the whole window still covers it after the scroll.
  await t.test('text under a fixed bar is shown once scrolled to; a fixed layer over the window still covers it', { timeout: 30_000 }, async () => {
    const under = `<main style="height:3000px"><p style="position:absolute;top:calc(100vh - 30px);margin:0">${text}</p></main>`;
    const bar = '<footer style="position:fixed;bottom:0;left:0;right:0;height:60px;background:#fff">To Do List</footer>';
    const p = await page(under + bar);
    await act.waitFor(p.locator('body'), { text, timeout: 1_000 });
    const q = await page(under + '<div style="position:fixed;inset:0;background:#fff"></div>');
    assert.equal((await act.waitFor(q.locator('body'), { text, timeout: 500 }).then(() => null, (x) => x))?.code, 'TEXT_COVERED');
    // Off-screen where it sits (below the fold, or scrolled out of an inner box) is scrolled to and read, not passed unread.
    const cover = '<div style="position:fixed;inset:0;background:#fff"></div>';
    const below = await page(`<main style="height:3000px"><p style="position:absolute;top:2000px;margin:0">${text}</p></main>${cover}`);
    assert.equal((await act.waitFor(below.locator('body'), { text, timeout: 500 }).then(() => null, (x) => x))?.code, 'TEXT_COVERED');
    const inner = await page(`<div style="height:200px;overflow:auto"><div style="height:1500px"></div><p>${text}</p></div>${cover}`);
    assert.equal((await act.waitFor(inner.locator('body'), { text, timeout: 500 }).then(() => null, (x) => x))?.code, 'TEXT_COVERED');
    const side = await page(`<div style="width:200px;overflow-x:auto;white-space:nowrap"><span style="display:inline-block;width:1500px"></span><span>${text}</span></div>${cover}`);
    assert.equal((await act.waitFor(side.locator('body'), { text, timeout: 500 }).then(() => null, (x) => x))?.code, 'TEXT_COVERED');
    // With nothing over it, off-screen text is scrolled to and shown.
    const free = await page(`<main style="height:3000px"><p style="position:absolute;top:2000px;margin:0">${text}</p></main>`);
    await act.waitFor(free.locator('body'), { text, timeout: 1_000 });
    assert.equal(await free.evaluate(() => window.scrollY), 0, 'the read puts the page back where it was');
    // Shown where it sits: the wait reads it and leaves the page at its scroll.
    const shown = await page(`<main style="height:3000px"><p style="position:absolute;top:calc(50vh + 100px);margin:0">${text}</p></main>`);
    await act.waitFor(shown.locator('body'), { text, timeout: 1_000 });
    assert.equal(await shown.evaluate(() => window.scrollY), 0);
  });

  // Scrolled sideways, the text sits under a fixed side rail; centring it clears the rail as a user's scroll would.
  await t.test('text under a fixed side rail is shown once centred sideways', { timeout: 30_000 }, async () => {
    const p = await page(`<main style="width:3000px;height:100px"><p style="position:absolute;left:1500px;top:20px;margin:0">${text}</p></main><aside style="position:fixed;left:0;top:0;bottom:0;width:200px;background:#fff"></aside>`);
    await p.evaluate(() => window.scrollTo(1400, 0));
    await act.waitFor(p.locator('body'), { text, timeout: 1_000 });
  });

  await t.test('any: covered text rejects TEXT_COVERED when no condition held', { timeout: 30_000 }, async () => {
    const p = await page(covered);
    await assert.rejects(act.waitFor(p.locator('body'), { any: [{ toast: 'x' }, { text }], timeout: 500 }), (e) => e.code === 'TEXT_COVERED' && e.evidence.covered.length === 1 && e.evidence.covered[0].index === 1);
  });

  // The tool promises the conditions and the toasts raised so far on any miss; a goto keeps the toast recorder, setContent drops it.
  await t.test('any: TEXT_COVERED carries the conditions and the toasts, as TIMEOUT does', { timeout: 30_000 }, async () => {
    const p = await localPage(t, browser);
    await p.goto(`data:text/html,${encodeURIComponent(covered)}`);
    await p.evaluate(() => window.dispatchEvent(new CustomEvent('force:showToast', { detail: { type: 'info', title: 'Unrelated' } })));
    const any = [{ text }, { toast: 'x' }];
    const e = await act.waitFor(p.locator('body'), { any, timeout: 500 }).then(() => null, (x) => x);
    assert.equal(e?.code, 'TEXT_COVERED', String(e));
    assert.deepEqual([e.evidence.conditions, e.evidence.toasts.map((x) => x.title)], [any, ['Unrelated']]);
    const single = await act.waitFor(p.locator('body'), { text, timeout: 500 }).then(() => null, (x) => x);
    assert.equal('conditions' in single.evidence, false, 'a single text keeps its evidence as it was');
  });

  await t.test('a match with one text covered and one shown counts as shown', { timeout: 30_000 }, async () => {
    const p = await page('<main><p>Size chosen: <b style="position:relative">Large<span style="position:absolute;inset:0;background:#fff"></span></b></p></main>');
    await act.waitFor(p.locator('body'), { text, timeout: 500 });
  });

  // The 4th copy is the only one a user sees; the first three sit under overlays.
  await t.test('a shown 4th copy of the text holds when the first three are covered', { timeout: 30_000 }, async () => {
    const one = '<p style="position:relative;margin:0">Size chosen: Large<span style="position:absolute;inset:0;background:#fff"></span></p>';
    const p = await page(`<main>${one.repeat(3)}<p style="margin:0">Size chosen: Large</p></main>`);
    await act.waitFor(p.locator('body'), { text, timeout: 1_000 });
  });

  // Ten covered copies, each read slow: the wait reads the first, then only while it has time, and the rest are unread.
  await t.test('no copy is read past the wait\'s deadline', { timeout: 30_000 }, async (st) => {
    const one = '<p style="position:relative;margin:0">Size chosen: Large<span style="position:absolute;inset:0;background:#fff"></span></p>';
    const p = await page(`<main>${one.repeat(10)}</main>`);
    await p.evaluate(() => {
      const was = Document.prototype.elementFromPoint;
      Document.prototype.elementFromPoint = function slow(...a) { for (const t0 = performance.now(); performance.now() - t0 < 300;); return was.apply(this, a); };
    });
    const proto = Object.getPrototypeOf(p.locator('body'));
    const real = proto.evaluate;
    let reads = 0;
    st.mock.method(proto, 'evaluate', function counted(fn, arg, ...rest) { if (arg?.covered) reads += 1; return real.call(this, fn, arg, ...rest); });
    const r = await act.waitFor(p.locator('body'), { text, timeout: 1_000 }).then((x) => x, (x) => x);
    assert.equal(r.coverUnchecked, true, `the unread copies are not all covered: ${r.code}`);
    assert.ok(reads >= 1 && reads <= 5, `${reads} reads in a 1 s wait`);
  });

  // Copy 0 is covered and its read outlasts the deadline, so copy 1 (shown) is never read: that is not "all copies covered".
  await t.test('a copy left unread at the deadline is coverUnchecked, not TEXT_COVERED', { timeout: 30_000 }, async () => {
    const one = '<p style="position:relative;margin:0">Size chosen: Large<span style="position:absolute;inset:0;background:#fff"></span></p>';
    const p = await page(`<main>${one}<p style="margin:0">Size chosen: Large</p></main>`);
    await p.evaluate(() => {
      const was = Document.prototype.elementFromPoint;
      Document.prototype.elementFromPoint = function slow(...a) { for (const t0 = performance.now(); performance.now() - t0 < 150;); return was.apply(this, a); };
    });
    const r = await act.waitFor(p.locator('body'), { text, timeout: 100 }).then((x) => x, (x) => x);
    assert.equal(r?.code, undefined, `threw ${r?.code}`);
    assert.equal(r.coverUnchecked, true);
  });

  // Both copies read covered on the first poll; the last poll is cut after copy 0 at the deadline: the earlier covers stand.
  await t.test('a poll cut at the deadline keeps the covers an earlier complete poll proved', { timeout: 30_000 }, async (st) => {
    const one = '<p style="position:relative;margin:0">Size chosen: Large<span style="position:absolute;inset:0;background:#fff"></span></p>';
    const p = await page(`<main>${one.repeat(2)}</main>`);
    const proto = Object.getPrototypeOf(p.locator('body'));
    const real = proto.evaluate;
    let reads = 0;
    const stop = Date.now() + 320;
    st.mock.method(proto, 'evaluate', async function late(fn, arg, ...rest) {
      if (arg?.covered && ++reads === 3) await new Promise((ok) => setTimeout(ok, Math.max(0, stop - Date.now()))); // copy 0 of the last poll ends past the deadline
      return real.call(this, fn, arg, ...rest);
    });
    const r = await act.waitFor(p.locator('body'), { text, timeout: 300 }).then((x) => x, (x) => x);
    assert.ok(reads >= 3, `${reads} reads`);
    assert.equal(r?.code, 'TEXT_COVERED', String(r?.coverUnchecked ?? r));
  });

  await t.test('a host whose shadow root cannot list layers is weighed as itself, not an error', { timeout: 30_000 }, async () => {
    const p = await page('<main><div style="position:relative"><p>Size chosen: Large</p><x-odd style="position:absolute;inset:0"></x-odd></div></main>');
    await p.evaluate(() => Object.defineProperty(document.querySelector('x-odd'), 'shadowRoot', { value: { elementFromPoint: () => null } }));
    await act.waitFor(p.locator('body'), { text, timeout: 500 });
  });

  await t.test('control: uncovered text resolves', { timeout: 30_000 }, async () => {
    await act.waitFor((await page(clean)).locator('body'), { text, timeout: 500 });
  });

  await t.test('control: gone on covered text is not taken as gone', { timeout: 30_000 }, async () => {
    await assert.rejects(act.waitFor((await page(covered)).locator('body'), { text, gone: true, timeout: 500 }), { code: 'TIMEOUT' });
  });

  await t.test('control: text that is absent is TIMEOUT, not TEXT_COVERED', { timeout: 30_000 }, async () => {
    await assert.rejects(act.waitFor((await page(covered)).locator('body'), { text: 'never there', timeout: 500 }), { code: 'TIMEOUT' });
  });
});

// No org: copy 0's cover read times out on every poll and copy 1 reads covered; copy 0 may be the shown one.
test('a copy whose cover read timed out is cut, not covered by the others, no org', { timeout: 30_000 }, async (t) => {
  const p = await localPage(t);
  const one = '<p style="position:relative;margin:0">Size chosen: Large<span style="position:absolute;inset:0;background:#fff"></span></p>';
  await p.setContent(`<main>${one.repeat(2)}</main>`);
  const proto = Object.getPrototypeOf(p.locator('body'));
  const real = proto.evaluate;
  let timedOut = 0;
  t.mock.method(proto, 'evaluate', function slow(fn, arg, ...rest) {
    if (arg?.covered && / >> nth=0$/.test(this._selector)) { timedOut += 1; return Promise.reject(Object.assign(new Error('read timed out'), { name: 'TimeoutError' })); }
    return real.call(this, fn, arg, ...rest);
  });
  const r = await act.waitFor(p.locator('body'), { text: 'Size chosen: Large', timeout: 500 }).then((x) => x, (x) => x);
  assert.ok(timedOut >= 1, `${timedOut} timed-out reads`);
  assert.equal(r?.code, undefined, `threw ${r?.code}`);
  assert.equal(r.coverUnchecked, true);
});

// No org: a snapshot lists covered text after the cut, and a page with nothing covered is byte for byte as before.
test('snapshot marks covered text, no org', { timeout: 60_000 }, async (t) => {
  const browser = (await localPage(t)).context().browser();
  const page = async (html) => { const p = await localPage(t, browser); await p.setContent(html); return p; };
  const plain = (p) => act.ariaOf(p.getByRole('main')).then((x) => act.cut(x, 3000));
  const over = '<span style="position:absolute;inset:0;background:#fff"></span>';

  await t.test('the T1 overlay page ends with the covered line', { timeout: 30_000 }, async () => {
    const p = await page(`<main><p style="position:relative">Size chosen: Large${over}</p></main>`);
    assert.equal(await act.snapshot(p), `${await plain(p)}\n- covered: "Size chosen: Large" under span`);
    assert.match(await act.snapshot(p.getByRole('main'), 6000), /\n- covered: "Size chosen: Large" under span$/);
  });

  await t.test('a clean page with assistive text and shadow text equals the aria snapshot exactly', { timeout: 30_000 }, async () => {
    // The assistive span is 1px and clipped, with an opaque overlay on its corner: a 1px rule that is dropped reads it as covered.
    const p = await page(`<main><h1>Plain heading</h1><span style="position:absolute;left:0;top:0;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">Assistive only</span>
      <div style="position:absolute;left:0;top:0;width:60px;height:30px;background:#fff"></div><x-host></x-host></main>`);
    await p.evaluate(() => { document.querySelector('x-host').attachShadow({ mode: 'open' }).innerHTML = '<p>Shadow words</p>'; });
    assert.equal(await act.snapshot(p), await plain(p));
  });

  await t.test('a transparent layer over a painting one covers, and the painting one is named', { timeout: 30_000 }, async () => {
    // SLDS: section.slds-modal is fixed, transparent and on top; the .slds-backdrop under it paints.
    const p = await page('<main><p>Behind the modal</p></main><div class="slds-backdrop" style="position:fixed;inset:0;background:rgba(8,7,7,.6)"></div><section style="position:fixed;inset:0"></section>');
    assert.match(await act.snapshot(p.locator('main')), /\n- covered: "Behind the modal" under div$/);
    await assert.rejects(act.waitFor(p.locator('main'), { text: 'Behind the modal', timeout: 500 }), { code: 'TEXT_COVERED' });
  });

  await t.test('an overlay that paints only through ::before covers', { timeout: 30_000 }, async () => {
    const p = await page(`<style>.ov::before { content: ''; position: absolute; inset: 0; background: #fff; }</style>
      <main><div style="position:relative"><h3>Card two</h3><div class="ov" style="position:absolute;inset:0"></div></div></main>`);
    assert.match(await act.snapshot(p), /\n- covered: "Card two" under div$/);
  });

  await t.test('a pseudo that is a nubbin or a divider, not a full-box fill, does not cover', { timeout: 30_000 }, async () => {
    const p = await page(`<style>.nub::after { content: ''; position: absolute; right: 0; top: 0; width: 8px; height: 8px; background: #fff; }</style>
      <main><div style="position:relative"><h3>Field value</h3><div class="nub" style="position:absolute;inset:0"></div></div></main>`);
    assert.equal(await act.snapshot(p), await plain(p));
  });

  await t.test('a full-box pseudo on an overlay with a border still covers', { timeout: 30_000 }, async () => {
    const p = await page(`<style>.veil::after { content: ''; position: absolute; inset: 0; background: #fff; }</style>
      <main><div style="position:relative"><h3>Veiled</h3><div class="veil" style="position:absolute;inset:0;border:3px solid #000"></div></div></main>`);
    assert.match(await act.snapshot(p), /\n- covered: "Veiled" under div$/);
  });

  await t.test('an invisible input or text over the text does not cover it', { timeout: 30_000 }, async () => {
    for (const over of ['<input type="file" style="position:absolute;inset:0;opacity:0">', '<div style="position:absolute;inset:0;opacity:0">hidden tip</div>']) {
      const p = await page(`<main><div style="position:relative"><p>Drop files here</p>${over}</div></main>`);
      assert.equal(await act.snapshot(p), await plain(p), over);
    }
  });

  await t.test('a full-box pseudo at opacity 0 (shown on hover) does not cover', { timeout: 30_000 }, async () => {
    const p = await page(`<style>.hov::after { content: ''; position: absolute; inset: 0; background: #fff; opacity: 0; }</style>
      <main><div style="position:relative"><h3>Hover card</h3><div class="hov" style="position:absolute;inset:0"></div></div></main>`);
    assert.equal(await act.snapshot(p), await plain(p));
  });

  await t.test('a modal inside a shadow root covers the page behind it', { timeout: 30_000 }, async () => {
    const p = await page('<main><p>Behind the shadow modal</p></main><x-modal></x-modal>');
    await p.evaluate(() => { document.querySelector('x-modal').attachShadow({ mode: 'open' }).innerHTML = '<div style="position:fixed;inset:0;background:rgba(8,7,7,.6)"></div><section style="position:fixed;inset:0"></section>'; });
    assert.match(await act.snapshot(p.locator('main')), /\n- covered: "Behind the shadow modal" under div$/);
  });

  await t.test('text that takes no hits weighs only the hit, not the layers under it', { timeout: 30_000 }, async () => {
    const p = await page(`<main><div style="position:relative;height:40px"><div style="position:absolute;inset:0;background:#eee"></div>
      <p style="position:relative;margin:0;pointer-events:none">Floating label</p><div style="position:absolute;inset:0"></div></div></main>`);
    assert.equal(await act.snapshot(p), await plain(p));
  });

  await t.test('covered text inside an open shadow root is marked', { timeout: 30_000 }, async () => {
    const p = await page('<main><x-host></x-host></main>');
    await p.evaluate((o) => { document.querySelector('x-host').attachShadow({ mode: 'open' }).innerHTML = `<p style="position:relative">Shadow status${o}</p>`; }, over);
    assert.match(await act.snapshot(p), /\n- covered: "Shadow status" under span$/);
  });

  // A slot straight under a shadow root has no box, so its text is walked up to the host past the root, which is no element.
  await t.test('covered fallback text of a slot directly in a shadow root is marked', { timeout: 30_000 }, async () => {
    const p = await page('<main><x-host style="display:block;position:relative;width:200px;height:30px"></x-host></main>');
    await p.evaluate((o) => { document.querySelector('x-host').attachShadow({ mode: 'open' }).innerHTML = `<slot>Fallback words</slot>${o}`; }, over);
    assert.match(await act.snapshot(p), /\n- covered: "Fallback words" under span$/);
  });

  await t.test('a sibling overlay with its own text marks the text under it', { timeout: 30_000 }, async () => {
    const p = await page('<main><p style="position:relative">Under text</p><div style="position:absolute;left:0;top:0;width:300px;height:300px;background:#fff"></div></main>');
    assert.match(await act.snapshot(p), /\n- covered: "Under text" under div$/);
  });

  await t.test('a stretched link, and text under pointer-events: none in a button, are not covered', { timeout: 30_000 }, async () => {
    const link = await page('<main><div style="position:relative"><h3>Card title</h3><a href="#x" style="position:absolute;inset:0"></a></div></main>');
    assert.equal(await act.snapshot(link), await plain(link), 'a transparent hit with no text paints nothing');
    await act.waitFor(link.locator('body'), { text: 'Card title', timeout: 500 });
    const button = await page('<main><button><span style="pointer-events:none">Save it</span></button></main>');
    assert.equal(await act.snapshot(button), await plain(button), 'the button is an ancestor of the text');
    await act.waitFor(button.locator('body'), { text: 'Save it', timeout: 500 });
  });

  await t.test('a descendant over the text is not another layer', { timeout: 30_000 }, async () => {
    const p = await page('<main><p style="margin:0;height:20px">Words<span style="position:relative;display:block;top:-1.3em;height:1.3em;background:#ddd"></span></p></main>');
    assert.equal(await act.snapshot(p), await plain(p));
  });

  await t.test('an overlay that paints by a gradient, by its own text, or as a replaced element covers the text', { timeout: 30_000 }, async () => {
    const cases = {
      div: '<div style="position:absolute;left:0;top:0;width:300px;height:300px;background-image:linear-gradient(red,blue)"></div>',
      span: '<span style="position:relative;display:block;top:-1.2em;color:red">Over the words</span>',
      canvas: '<canvas style="position:relative;display:block;top:-20px" width="200" height="20"></canvas>',
    };
    for (const [tag, html] of Object.entries(cases)) {
      const p = await page(`<main><p style="margin:0;line-height:20px">Under</p>${html}</main>`);
      assert.match(await act.snapshot(p), new RegExp(`\\n- covered: "Under" under ${tag}( |$)`), tag);
    }
  });

  await t.test('text behind an open modal backdrop is not reported', { timeout: 30_000 }, async () => {
    const p = await page(`<div aria-hidden="true"><p>Behind the modal</p></div><div style="position:fixed;inset:0;background:#000"></div>
      <div role="dialog" aria-label="Edit" style="position:fixed;left:50px;top:50px;background:#fff"><p>Dialog text</p></div>`);
    assert.equal(await act.snapshot(p), await act.cut(await act.ariaOf(p.locator('body')), 3000));
  });

  await t.test('at most 10 covered lines print, then a count of the rest, and the stop line stays last', { timeout: 30_000 }, async () => {
    const wall = '<div style="position:absolute;left:0;top:0;width:600px;height:900px;background:#fff"></div>';
    const some = await page(`<main>${Array.from({ length: 12 }, (_, i) => `<p style="margin:0">text ${i}</p>`).join('')}${wall}</main>`);
    const lines = (await act.snapshot(some)).split('\n').filter((l) => /^- (covered|and)/.test(l));
    assert.deepEqual([lines.length, lines.filter((l) => l.startsWith('- covered:')).length, lines.at(-1)], [11, 10, '- and 2 more covered']);
    const many = await page(`<main>${Array.from({ length: 120 }, (_, i) => `<p style="margin:0;font-size:4px;line-height:4px">line ${i}</p>`).join('')}${wall}</main>`);
    assert.match(await act.snapshot(many), /\n- and 90 more covered\n- covered check stopped at 100 texts$/);
  });

  await t.test('more than 100 candidate texts print the stop line', { timeout: 30_000 }, async () => {
    const p = await page(`<main>${Array.from({ length: 120 }, (_, i) => `<p style="margin:0;font-size:4px;line-height:4px">line ${i}</p>`).join('')}</main>`);
    assert.match(await act.snapshot(p), /\n- covered check stopped at 100 texts$/);
  });
});

// No browser: a covered check that throws or runs past 2 s says it did not run, not a snapshot with nothing covered.
test('a covered check that fails or runs past 2 s says so in the snapshot', { timeout: 10_000 }, async () => {
  const failing = { evaluate: async () => { throw new Error('Execution context was destroyed\nmore'); } };
  assert.equal(await act.marked(failing, 'snap'), 'snap\n- covered check not run: Execution context was destroyed');
  const hung = { evaluate: () => new Promise(() => {}) };
  const alive = setInterval(() => {}, 500); // the race timer is unref'd and a stub holds no browser, so keep the loop open
  try { assert.equal(await act.marked(hung, 'snap'), 'snap\n- covered check not run: ran past 2 s'); } finally { clearInterval(alive); }
  const clean = { evaluate: async () => ({ covered: [], stopped: false }) };
  assert.equal(await act.marked(clean, 'snap'), 'snap'); // control: a check that ran and found nothing adds nothing
  assert.equal(await act.marked(failing, ''), '', 'an empty snapshot gets no covered line');
  const malformed = { evaluate: async () => ({}) }; // a pass with no covered list: a bug, which surfaces
  await assert.rejects(act.marked(malformed, 'snap'), TypeError);
});

// No org: Tab pressed until a control has the focus, as a keyboard user gets to it.
const reachOn = async (t) => {
  const page = await localPage(t);
  const open = (html) => page.setContent(`<style>body { background: #fff; margin: 40px } button, input, label { margin: 20px }</style>${html}`);
  const to = (aim, key = 'Tab', shows = false) => act.tabTo(page, page, { key, to: aim, shows, timeout: 2_000 });
  const missed = (aim, key) => to(aim, key).then((r) => assert.fail(`reached: ${JSON.stringify(r)}`), (e) => { assert.equal(e.code, 'NOT_REACHED', e.stack); return e; });
  const here = () => page.evaluate(() => { let a = document.activeElement; while (a.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a.id || a.localName; });
  return { page, open, to, missed, here };
};

test('press Tab to a control counts the presses, names what it reached and leaves the focus there, no org', { timeout: 60_000 }, async (t) => {
  const { page, open, to, missed, here } = await reachOn(t);

  await t.test('by name, text and selector, back with Shift+Tab, and round again when it has the focus already', async () => {
    await open('<a href="#">Home</a><input type="date" aria-label="From"><button id="save">Save</button><button id="go"><span>Go on</span></button>');
    const save = await to({ name: 'Save' });
    assert.deepEqual([save.presses, save.control, await here()], [6, { role: 'button', name: 'Save', named: true, disabled: false }, 'save'], 'the date box takes 4');
    assert.deepEqual([(await to({ text: 'Go on' })).presses, await here()], [1, 'go'], 'the button that holds the text');
    assert.deepEqual([(await to({ selector: '#save' }, 'Shift+Tab')).presses, await here()], [1, 'save']);
    assert.ok((await to({ name: 'Save' })).presses > 6, 'a control that has the focus is no reach yet');
    await assert.rejects(to({ name: 'None' }), { code: 'NOT_FOUND' });
  });

  await t.test('a control Tab passes is not reached, and the error says why and where the focus went', async () => {
    await open('<a href="#">Home</a><button tabindex="-1">Save</button><button disabled>Off</button><div onclick="1">Plain</div><button>Last</button>');
    const save = await missed({ name: 'Save' });
    assert.match(save.message, /^NOT_REACHED: Tab did not reach "Save" in \d presses: the focus came round to link "Home"; its tabindex is -1$/);
    assert.deepEqual([save.evidence.stops, save.evidence.control.name], [['link "Home"', 'button "Last"', 'link "Home"'], 'Save']);
    await page.getByRole('button', { name: 'Save' }).focus();
    assert.equal((await missed({ name: 'Save' })).evidence.control.role, 'button', 'a focus set by a script is no reach');
    assert.match((await missed({ name: 'Off' })).message, /it is disabled/);
    assert.match((await missed({ text: 'Plain' })).message, /it is no control that takes the focus/);
    await open('<div role="tablist"><button role="tab">One</button><button role="tab" tabindex="-1">Two</button></div>');
    assert.match((await missed({ role: 'tab', name: 'Two' })).message, /the arrow keys the others/);
  });

  await t.test('a focus trap, one that holds a single control, and a page with nothing to focus', async () => {
    await open(`<div id="trap"><button id="a">First</button><button id="b">Second</button></div><button>Save</button>
      <script>document.querySelector('#b').addEventListener('keydown', (e) => { if (e.key === 'Tab') { e.preventDefault(); document.querySelector('#a').focus(); } });</script>`);
    const trap = await missed({ name: 'Save' });
    assert.deepEqual([trap.evidence.presses, trap.evidence.stops], [3, ['button "First"', 'button "Second"', 'button "First"']]);
    await open('<textarea aria-label="Code" onkeydown="if (event.key === \'Tab\') event.preventDefault()"></textarea><button>Save</button>');
    assert.match((await missed({ name: 'Save' })).message, /the focus stays on textbox "Code"/);
    await open('<div role="button" aria-label="Save">x</div>');
    assert.match((await missed({ name: 'Save' })).message, /nothing took the focus/);
    assert.match((await missed({ selector: 'body' })).message, /nothing took the focus/, 'which is no focus on the page itself');
  });

  await t.test('200 presses at the most', async () => {
    await open(`${'<button>Row</button>'.repeat(205)}<button>Save</button>`);
    const far = await missed({ name: 'Save' });
    assert.deepEqual([far.evidence.presses, far.evidence.stops.length], [200, 5]);
    assert.match(far.message, /sf_click something nearer first/);
  });

  await t.test('in a shadow root, and one that a redraw replaced on the way', async () => {
    await open('<a href="#">Home</a><x-box></x-box>');
    await page.evaluate(() => { document.querySelector('x-box').attachShadow({ mode: 'open' }).innerHTML = '<button id="in">Inner</button><button id="two" tabindex="-1">Out</button>'; });
    assert.deepEqual([(await to({ name: 'Inner' })).presses, await here()], [2, 'in']);
    assert.equal((await to({ selector: 'x-box' })).control.name, 'Inner', 'a component is reached with what it holds');
    await missed({ name: 'Out' });
    await open(`<input aria-label="Name" onfocus="document.querySelector('p').innerHTML = '<button id=new>Save</button>'"><p><button id="old">Save</button></p>`);
    assert.deepEqual([(await to({ name: 'Save' })).presses, await here()], [2, 'new']);
  });
});

test('press Tab to a control that has the focus already reaches it only when the focus comes back to it, no org', { timeout: 60_000 }, async (t) => {
  const { page, open, to, missed } = await reachOn(t);
  const focus = (id) => page.evaluate((i) => document.querySelector(i).focus(), id);
  await open('<textarea id="code" aria-label="Code" onkeydown="if (event.key === \'Tab\') event.preventDefault()"></textarea><button>Save</button>');
  await focus('#code');
  const held = await missed({ role: 'textbox', name: 'Code' });
  assert.deepEqual([held.evidence.presses, held.evidence.stops], [10, []]);
  assert.match(held.message, /the focus stays on textbox "Code"/);
  await open('<input type="date" id="on" aria-label="On" tabindex="-1"><button>Save</button>');
  await focus('#on');
  assert.match((await missed({ selector: '#on' })).message, /the focus came round to button "Save"; its tabindex is -1/, 'its parts take presses, and are no reach');
  await open('<button id="only">Save</button>');
  await focus('#only');
  assert.ok((await to({ name: 'Save' })).presses > 1, 'the one control of a page: the focus left it and came back');
  // A dialog that keeps the focus on its one control: by guards round it, and by its key handler.
  const guard = '<i tabindex="0" onfocus="document.querySelector(\'#close\').focus()"></i>';
  await open(`${guard}<button id="close">Close</button>${guard}<button id="other">Other</button>`);
  await focus('#close');
  assert.deepEqual([(await to({ name: 'Close' })).presses, await page.evaluate(() => document.activeElement.id)], [1, 'close'], 'it left, and was sent back');
  await focus('#close');
  assert.match((await missed({ name: 'Other' })).message, /the focus stays on button "Close"$/, 'which is no reach of another control');
  // Nothing of a walk stays on the control it started from, whether it reached what it was for or not.
  await page.evaluate(() => {
    const close = document.querySelector('#close');
    window.hears = 0;
    for (const [key, by] of [['addEventListener', 1], ['removeEventListener', -1]]) close[key] = (type, fn) => { if (type === 'blur') { window.hears += by; window.most = Math.max(window.most ?? 0, window.hears); } EventTarget.prototype[key].call(close, type, fn); };
  });
  await focus('#close');
  await to({ name: 'Close' });
  await missed({ name: 'Other' });
  assert.deepEqual(await page.evaluate(() => [window.most, window.hears]), [1, 0]);
  await open('<button id="close" onkeydown="event.preventDefault(); this.blur(); this.focus()">Close</button>');
  await focus('#close');
  assert.match((await missed({ name: 'Close' })).message, /the focus stays on button "Close", which had it already: a dialog that keeps/);
  await open('<button id="a">First</button><button>Second</button><p>Words</p>');
  await focus('#a');
  assert.match((await missed({ selector: 'p' })).message, /the focus came round to button "First"/, 'a lap ends where it started');
});

test('press Tab goes on in a frame that loads again on the way, and a control whose blur loads it cannot be told, no org', { timeout: 60_000 }, async (t) => {
  const { page, open } = await reachOn(t);
  // The first time only. gone: what is asked of a control next has no answer, since its document goes: always the same moment.
  const framed = async (html) => {
    await open('<iframe></iframe>');
    await page.evaluate((h) => { window.loads = 0; document.querySelector('iframe').srcdoc = h; }, `${html}<script>
      parent.loads += 1;
      const again = () => { if (parent.loads === 1) location.reload(); };
      const gone = (of, key) => { if (parent.loads === 1) Object.defineProperty(document.querySelector(of), key, { get: () => { again(); return new Promise(() => {}); } }); };
    </script>`);
    await page.frameLocator('iframe').locator('#save').waitFor();
  };
  const to = (shows, aim = { name: 'Save' }) => act.tabTo(page, page.frameLocator('iframe').locator('body'), { key: 'Tab', to: aim, shows, timeout: 5_000 });
  const first = (does) => `<button id="first" onfocus="${does}">First</button><button id="save">Save</button>`;
  // No page can be made to go at just these two, so they throw, once, what Playwright says then.
  const lost = (key, how) => `if (!window.once) { window.once = 1; Object.defineProperty(this, '${key}', { configurable: true, ${how}() { delete this.${key}; throw new Error('Execution context was destroyed'); } }); }`;
  for (const [how, html, aim, loads = 2] of [['with the focus on another control', first("gone('#save', 'isConnected')")], ['with the focus on nothing', first("gone('#save', 'isConnected'); this.blur()")],
    ['as the stop is read', first("gone('#first', 'isContentEditable')")], ['as the stop is marked', first(lost('__sfUiTab', 'set')), undefined, 1],
    ['as the control that was reached is read', `<p id="box"><button id="save" onfocus="${lost('isConnected', 'get')}">Save</button></p>`, { selector: '#box' }, 1]]) {
    await framed(html);
    const r = await to(false, aim);
    assert.deepEqual([r.control.name, r.presses > 1, await page.evaluate(() => window.loads)], ['Save', true, loads], how);
  }
  await framed(first("gone('#save', 'isConnected')"));
  await page.frameLocator('iframe').locator('#first').focus();
  assert.deepEqual([(await to()).control.name, await page.evaluate(() => window.loads)], ['Save', 2], 'when the control it started from goes too');
  await framed('<button id="save" onblur="again()">Save</button>');
  const { control, focusShows, unknown, focusLost } = await to(true);
  assert.deepEqual([control.name, focusShows, unknown, focusLost], ['Save', null, 'the page loaded again when it lost the focus', true]);
});

test('press Tab to a text reaches what takes the focus round it, and not another control there, no org', { timeout: 60_000 }, async (t) => {
  const { open, to, missed, here } = await reachOn(t);
  for (const holder of ['<div id="it" role="treeitem" tabindex="0">', '<div id="it" tabindex="0">', '<div id="it" contenteditable>']) {
    await open(`<button>First</button>${holder}<b><span>Accounts</span></b></div>`);
    assert.deepEqual([(await to({ text: 'Accounts' })).presses, await here()], [2, 'it'], holder);
  }
  await open('<button>First</button><div role="tree"><div role="treeitem" tabindex="-1"><span>Accounts</span></div></div>');
  assert.match((await missed({ text: 'Accounts' })).message, /its tabindex is -1; in a group of these Tab reaches one/);
  await open('<section role="dialog" tabindex="-1"><p>Words</p><button>Save</button></section>');
  assert.match((await missed({ text: 'Words' })).message, /it is no control that takes the focus/, 'a dialog takes the focus by script only');
  await open('<section id="it" tabindex="0"><p>Words</p><button id="in">Save</button></section>');
  assert.equal((await to({ text: 'Words' }), await here()), 'it');
  assert.equal((await to({ text: 'Words' })).presses > 1 && await here(), 'it', 'the button in the same holder is no reach of it');
});

test('press Tab reaches a control in an iframe of another site, and passes none on the way in or out, no org', { timeout: 60_000 }, async (t) => {
  // A frame that works all the time answers the key late: a stop in it that is read too soon is passed unseen.
  const busy = '<script>setInterval(() => { for (const end = performance.now() + 90; performance.now() < end;); }, 1)</script>';
  const server = require('node:http').createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    const far = `<iframe src="http://127.0.0.1:${server.address().port}/far${req.url}"></iframe>`;
    res.end(req.url.startsWith('/far') ? `<button>One</button><button>Two</button>${req.url.endsWith('busy') ? busy : ''}` : `<button>Before</button>${far}<button>After</button>`);
  });
  await new Promise((r) => { server.listen(0, r); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const page = await localPage(t);
  const inside = page.frameLocator('iframe').locator('body');
  for (const [name, scope, presses, at = ''] of [['One', inside, 2, 'busy'], ['One', inside, 2], ['Two', inside, 3], ['After', page, 4]]) {
    await page.goto(`http://localhost:${server.address().port}/${at}`);
    await inside.getByRole('button', { name: 'Two' }).waitFor();
    const r = await act.tabTo(page, scope, { key: 'Tab', to: { name }, shows: true });
    assert.deepEqual([r.control.name, r.presses, r.focusShows], [name, presses, true]);
  }
});

test('press Tab says whether the focus shows, by pictures with it and without it, no org', { timeout: 60_000 }, async (t) => {
  const { page, open, to, here } = await reachOn(t);
  const shows = async (html, aim) => { await open(html); const { focusShows, unknown } = await to(aim, 'Tab', true); return unknown ?? focusShows; };
  const bare = '<style>* { outline: none }</style>';

  await t.test('the ring of the browser, one drawn late or by a class, and none', async () => {
    assert.equal(await shows('<button>Save</button>', { name: 'Save' }), true);
    assert.equal(await shows(`${bare}<button>Save</button>`, { name: 'Save' }), false);
    assert.equal(await shows(`${bare}<style>button:focus { outline: 0 solid red; box-shadow: 0 0 0 0 red }</style><button>Save</button>`, { name: 'Save' }), false, 'a ring of 0 px');
    assert.equal(await shows(`${bare}<style>button { transition: box-shadow 9s } button:focus { box-shadow: 0 0 3px red }</style><button>Save</button>`, { name: 'Save' }), true);
    assert.equal(await shows(`${bare}<style>.on { background: #ccc }</style><button onfocus="this.className = 'on'" onblur="this.className = ''">Save</button>`, { name: 'Save' }), true);
    assert.equal(await shows(`${bare}<style>.on { background: #ccc }</style><button onfocus="setTimeout(() => { this.className = 'on' }, 120)" onblur="this.className = ''">Save</button>`, { name: 'Save' }), true, 'drawn a moment later');
    assert.equal(await shows('<style>button:focus { outline: 1px solid red; outline-offset: 4px }</style><button>Save</button>', { name: 'Save' }), true, 'round the box, not on it');
  });

  await t.test('a ring on the label of a hidden checkbox, and a hidden checkbox with none', async () => {
    const box = (css) => `${bare}<style>input { position: absolute; width: 1px; height: 1px; margin: 0; clip-path: inset(50%) } ${css}</style><input type="checkbox" id="c"><label for="c"><i></i> Inactive</label>`;
    const ring = box('input:focus-visible + label { box-shadow: 0 0 3px blue }');
    for (const aim of [{ role: 'checkbox', name: 'Inactive' }, { selector: '#c' }, { selector: 'label' }, { text: 'Inactive' }]) assert.equal(await shows(ring, aim), true, JSON.stringify(aim));
    assert.equal(await here(), 'c');
    assert.equal(await shows(box(''), { role: 'checkbox', name: 'Inactive' }), false);
  });

  await t.test('in a picture neither selected text nor an error shown once left is a sign of focus', async () => {
    const need = (css = '') => `${bare}<style>input { caret-color: transparent } .bad { border: 2px solid red } ${css}</style><input aria-label="Name" required onblur="this.className = 'bad'; document.querySelector('p').textContent = 'Complete this field'"><p></p>`;
    assert.equal(await shows(`${bare}<input aria-label="Name" style="caret-color: transparent" value="Acme">`, { role: 'textbox', name: 'Name' }), false, 'its text, which Tab selects');
    assert.equal(await shows(need(), { role: 'textbox', name: 'Name' }), false);
    assert.equal(await page.locator('p').textContent(), 'Complete this field', 'control: it was left');
    assert.equal(await shows(need('input:focus { outline: 2px solid blue }'), { role: 'textbox', name: 'Name' }), true);
  });

  await t.test('not told when the page keeps changing, takes the control away or gives the focus back', async () => {
    const tick = '<button>Save <b></b></button><script>setInterval(() => { document.querySelector("b").textContent = performance.now(); }, 20)</script>';
    assert.match(await shows(tick, { selector: 'button' }), /keeps changing/);
    assert.match(await shows('<button onblur="this.remove()">Save</button><button>Next</button>', { name: 'Save' }), /did not take the focus back/);
    assert.match(await shows('<button onblur="this.focus()">Save</button>', { name: 'Save' }), /gives the focus back/);
  });
});

test('press Tab takes no picture and no focus away unless asked, and a picture that fails cannot tell and leaves the focus there, no org', { timeout: 60_000 }, async (t) => {
  const { page, open, to, here } = await reachOn(t);
  const html = '<button id="save" onblur="document.title += 1" onfocus="document.title += 2">Save</button>';
  await open(html);
  const plain = await to({ name: 'Save' });
  assert.deepEqual([Object.keys(plain), await page.title()], [['presses', 'control'], '2']);
  const shot = page.screenshot.bind(page);
  for (const [n, title] of [[0, '2'], [2, '212']]) { // at once, and once the focus is away
    await open(`<title></title>${html}`);
    let taken = 0;
    page.screenshot = async (o) => { if ((taken += 1) > n) throw new Error('page.screenshot: Timeout 10000ms exceeded.\nCall log:'); return shot(o); };
    const r = await to({ name: 'Save' }, 'Tab', true);
    assert.deepEqual([r.presses, r.control.name, r.focusShows, r.unknown], [1, 'Save', null, 'no picture of it could be taken: page.screenshot: Timeout 10000ms exceeded.']);
    assert.deepEqual([await here(), await page.title()], ['save', title], 'the focus is on it');
  }
});

test('press Tab says that the control is off the page, and not so for one that slides in or leaves with the focus, no org', { timeout: 60_000 }, async (t) => {
  const { open, to, here } = await reachOn(t);
  const look = async (css, html) => { await open(`<style>#save { position: fixed; left: 20px; ${css} }</style>${html}`); const { focusShows, offPage, unknown } = await to({ selector: '#save' }, 'Tab', true); return [focusShows, offPage, unknown]; };
  const link = '<a id="save" href="#">Save</a>';
  assert.deepEqual(await look('top: -60px', link), [false, true, undefined]);
  for (const edge of ['top: -26px', 'top: 720px', 'left: -46px; top: 20px', 'left: 1280px; top: 20px']) {
    assert.deepEqual(await look(`${edge}; width: 40px; height: 24px; display: block; outline: 3px solid red; outline-offset: 2px`, link), [false, true, undefined], `only its ring shows: ${edge}`);
  }
  const map = '<img usemap="#m" width="60" height="60" alt=""><map name="m"><area id="save" href="#" shape="rect" coords="0,0,60,60" alt="Save"></map>';
  assert.deepEqual(await look('', map), [null, undefined, 'it has no box of its own'], 'a part of an image, in view');
  const [slid, off] = await look('top: -60px } #save:focus { top: 20px; transition: top .4s', link);
  assert.deepEqual([slid === false, off], [false, undefined], 'seen once it came in');
  // Left once, it goes below the window and stays there.
  const [shows, away, why] = await look('top: 20px } #save.low { top: 5000px', '<button id="save" onblur="this.className = \'low\'">Save</button>');
  assert.deepEqual([shows, away], [null, undefined]);
  assert.match(why, /^it left the window when it lost the focus/);
  assert.equal(await here(), 'save');
  await open('<button id="save" onblur="this.disabled = true; document.querySelector(\'#next\').focus()">Save</button><button id="next">Next</button>');
  const lost = await to({ selector: '#save' }, 'Tab', true);
  assert.deepEqual([lost.focusShows, lost.focusLost, await here()], [null, true, 'next'], 'one that gives the focus to another');
});

test('press Tab to a control that hides itself is a focus no user sees, and one that loses it a moment later says so, no org', { timeout: 60_000 }, async (t) => {
  const { page, open, to } = await reachOn(t);
  const told = async (html) => { await open(`${html}<button id="next">Next</button>`); const { focusShows, offPage, unknown, focusLost } = await to({ selector: '#save' }, 'Tab', true); return [focusShows, offPage ?? unknown, focusLost]; };
  const save = (does) => `<button id="save" onfocus="${does}">Save <b></b></button>`;
  const tick = '<script>setInterval(() => { document.querySelector("b").textContent = performance.now(); }, 20)</script>';
  // labels is read once the control is reached: one that goes sooner can be no stop at all.
  const once = (does) => save(`Object.defineProperty(this, 'labels', { get() { ${does}; return []; } })`);
  for (const css of ['display: none', 'visibility: hidden']) assert.deepEqual(await told(once(`this.style = '${css}'`)), [false, true, undefined], css);
  const changing = 'the page keeps changing around it';
  assert.deepEqual(await told(save("setTimeout(() => document.querySelector('#next').focus(), 300)") + tick), [null, changing, true]);
  assert.deepEqual(await told(save('') + tick), [null, changing, undefined], 'control: it keeps the focus');
  assert.deepEqual(await told(once('this.remove()')), [null, 'it has no box of its own', true], 'one the page took away is not one it hides');
  assert.equal(await page.locator('#save').count(), 0);
});

test('press Tab takes the text cursor for a sign of focus where one is drawn and a user types, and names it, no org', { timeout: 60_000 }, async (t) => {
  const { open, to } = await reachOn(t);
  const box = '[aria-label=Name]';
  const sign = async (html, css = '') => { await open(`<style>* { outline: none } ${css}</style>${html}`); const r = await to({ selector: box }, 'Tab', true); return [r.focusShows, r.shownBy ?? r.unknown]; };
  const [cursor, none] = [[true, 'text cursor'], [false, undefined]];
  const input = '<input aria-label="Name">';
  for (const html of [input, '<input type="email" aria-label="Name" value="a@b.co">', '<textarea aria-label="Name"></textarea>', '<div contenteditable aria-label="Name">Words</div>']) assert.deepEqual(await sign(html), cursor, html);
  for (const [colour, want] of [['transparent', none], ['color(srgb 1 0 0 / 0)', none], ['rgb(255, 0, 0)', cursor]]) assert.deepEqual(await sign(input, `input { caret-color: ${colour} }`), want, colour);
  for (const html of ['<input aria-label="Name" readonly>', '<button aria-label="Name">Save</button>', '<input type="checkbox" aria-label="Name">',
    '<div contenteditable tabindex="-1">Words <button aria-label="Name">Save</button></div>',
    '<div style="opacity: 0"><input aria-label="Name"></div>', '<input id="n" aria-label="Name" style="width: 1px; padding: 0; border: 0"><label for="n">Name</label>']) assert.deepEqual(await sign(html), none, html);
  assert.deepEqual(await sign('<input type="date" aria-label="Name">', '::-webkit-datetime-edit, ::-webkit-calendar-picker-indicator { display: none }'), none, 'a date box marks a part and has no cursor');
  assert.deepEqual(await sign(input, 'input:focus { box-shadow: 0 0 3px red }'), [true, undefined], 'control: a ring is the sign when there is one');
});

// No org: a real click and a real press each start a new toast window, so a toast from before them is gone after.
test('click and press clear the toasts raised before them, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t); // its context records toasts
  await page.goto('data:text/html,<button>Go</button><input aria-label="Box">');
  const toast = (title) => page.evaluate((x) => window.dispatchEvent(new CustomEvent('force:showToast', { detail: { title: x } })), title);
  await toast('Old');
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(act.raised(page).map((x) => x.title), ['Old'], 'control: the toast was recorded');
  await act.click(page, { name: 'Go' });
  assert.deepEqual(act.raised(page), [], 'the click cleared it');
  await toast('Old');
  await new Promise((r) => setTimeout(r, 100));
  await page.getByRole('textbox', { name: 'Box' }).focus();
  await act.press(page, { key: 'Tab' });
  assert.deepEqual(act.raised(page), [], 'the press cleared it');
});

// No org: fill reads the box back, so text a maxlength cut or a handler refused is VALUE_NOT_SET, not typed.
test('fill reads the value back: a cut or refused text is VALUE_NOT_SET, a rich text\'s paragraphs are not', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<main><label>Code<input maxlength="3"></label><label>Quiet<input oninput="this.value=''"></label>
    <label>Remarks<textarea></textarea></label><div role="textbox" aria-label="Story" contenteditable="true" oninput="this.innerHTML=this.innerText.split('\\n').filter(Boolean).map((l)=>'<p>'+l+'</p>').join('')"></div>
    <label>Group By<select><option> Detail </option><option>Kind</option></select></label>
    <label>Rate<input value="10%" onfocus="this.value=this.value.replace('%','')"></label><label>Level<input type="range" min="0" max="10" value="2"></label></main>`);
  await assert.rejects(act.fill(page, { name: 'Code', value: 'ABCDEF' }), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.got === 'ABC');
  await assert.rejects(act.fill(page, { name: 'Quiet', value: 'x' }), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.got === '');
  await act.fill(page, { name: 'Code', value: 'ABC' }); // control: a value that fits
  await act.fill(page, { name: 'Remarks', value: 'a\r\nb' });
  await act.fill(page, { name: 'Story', value: 'two\nlines' });
  await act.fill(page, { role: 'combobox', name: 'Group By', value: 'Detail' });
  await act.fill(page, { name: 'Rate', value: '35' }); // a box that drops its % on focus (as the org's do) gets 35, not 1035
  await act.fill(page, { role: 'slider', name: 'Level', value: '7' }); // a slider is filled, never cleared first
});

// No org: a Chatter poll's form reads its boxes on keyup only, and keeps Ask disabled until each one has text.
test('fill sends each text box a key that types nothing, so a form that listens for keys takes the text', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<form onsubmit="log.push('submit'); return false"><label>Question<textarea></textarea></label><label>Choice 1<input></label><label>Choice 2<input></label>
    <label>Code<input type="password"></label><button disabled>Ask</button></form><div role="textbox" aria-label="Story" contenteditable="true"></div>
    <input role="combobox" aria-label="Company" aria-expanded="false" oninput="found.hidden = false; this.setAttribute('aria-expanded', true)"><div role="listbox" id="found" aria-label="Company" hidden><div role="option">Acme</div></div>
    <script>var log = [], held = new Set(), found = document.getElementById('found');
    for (const type of ['keydown', 'keyup', 'change']) addEventListener(type, (e) => log.push(type + ' ' + (e.key ?? e.target.getAttribute('aria-label') ?? e.target.parentNode.innerText.trim())));
    addEventListener('keydown', (e) => { if (e.key !== 'Shift') found.hidden = true; });
    document.forms[0].addEventListener('keyup', (e) => { if (e.target.value) held.add(e.target); document.querySelector('button').disabled = held.size < 4; });</script>`);
  const boxes = [['Question', 'Lunch?'], ['Choice 1', 'yes'], ['Choice 2', 'no'], ['Code', 'pw-1']];
  for (const [name, value] of boxes) await act.fill(page, { name, value });
  assert.equal(await page.getByRole('button', { name: 'Ask' }).isEnabled(), true, 'the form took each text');
  assert.deepEqual(await page.evaluate(() => [...document.forms[0].querySelectorAll('textarea, input')].map((e) => e.value)), boxes.map(([, v]) => v), 'the key typed nothing');
  await act.fill(page, { name: 'Story', value: 'Once' }); // each fill below reads its own text back
  await act.fill(page, { role: 'combobox', name: 'Company', value: 'Ac' });
  assert.equal(await page.getByRole('option', { name: 'Acme' }).isVisible(), true, 'its list stays open');
  assert.deepEqual(await page.evaluate(() => log.filter((x) => !/^key(down|up) Shift$/.test(x))), ['Question', 'Choice 1', 'Choice 2', 'Code'].map((n) => `change ${n}`), 'no other key, no submit, and Company is not left: its change waits for that');
});

// No org: a slider that listens only for its arrow keys (a column divider), one that listens for nothing, and one with no input.
test('fill moves a slider by its arrow keys when a typed value does not, and fails when neither does', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto('data:text/html,<main></main>');
  await page.evaluate(() => {
    const add = (label, tag, attrs, keys) => {
      const e = document.createElement(tag);
      for (const [k, v] of Object.entries({ 'aria-label': label, 'aria-valuenow': 400, 'aria-valuemin': 60, 'aria-valuemax': 900, tabindex: -1, ...attrs })) e.setAttribute(k, v);
      if (keys) e.addEventListener('keydown', (k) => { const by = { ArrowRight: 10, ArrowLeft: -10 }[k.key]; if (!by) return; k.preventDefault(); const n = Number(keys === 'value' ? e.value : e.getAttribute('aria-valuenow')) + by; e.setAttribute('aria-valuenow', n); e.value = n; });
      document.querySelector('main').append(e);
    };
    const range = { type: 'range', min: 60, max: 900, value: 400 };
    add('Width', 'input', range, true);
    add('Own', 'input', range, 'value'); // its keys count from the box, where a typed number must not stay
    add('Dead', 'input', range, false);
    add('Knob', 'div', { role: 'slider' }, true);
  });
  const now = (name) => page.getByRole('slider', { name }).evaluate((e) => [e.getAttribute('aria-valuenow'), e.value]);
  const fill = (name, value) => act.fill(page, { role: 'slider', name, value });
  await fill('Width', '450');
  assert.deepEqual(await now('Width'), ['450', '450']);
  await fill('Own', '450');
  assert.deepEqual(await now('Own'), ['450', '450']);
  await fill('Knob', '350');
  assert.equal((await now('Knob'))[0], '350');
  await assert.rejects(fill('Width', '455'), (e) => e.code === 'VALUE_NOT_SET' && /moves by 10 a key from 450.*give 450 or 460.*It holds 450 now/.test(e.message));
  assert.deepEqual(await now('Width'), ['450', '450'], 'a value it cannot hold leaves it where it was');
  await assert.rejects(fill('Width', '5000'), (e) => e.code === 'VALUE_NOT_SET' && /from 60 to 900/.test(e.message) && e.evidence.got === 450);
  assert.deepEqual(await now('Width'), ['450', '450'], 'nor does a number past its end');
  await fill('Dead', '500');
  assert.equal((await now('Dead'))[1], '500', 'an input whose aria-valuenow never changes holds what it was given');
});

// No org: sliders at the edges of what keys and typed values do. log holds each value the component heard or set.
test('a slider that refuses a value ends as it was, and an end, a decimal, a right-to-left page and a static number are read right', { timeout: 120_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto('data:text/html,<main></main>');
  // One div slider; by: what a key adds, sum: shows the raw sum, lag: ms a key takes.
  const knob = (o) => page.evaluate(({ now, min = 0, max = 100, by = 10, rtl, dead, focus = true, lag = 0, cap = max, whole, late = 0 }) => {
    const e = document.createElement('div');
    for (const [k, v] of Object.entries({ role: 'slider', 'aria-label': 'S', 'aria-valuenow': now, 'aria-valuemin': min, 'aria-valuemax': max, ...(focus && { tabindex: 0 }) })) e.setAttribute(k, v);
    e.style.cssText = 'width:20px;height:20px'; // one with no box is waited for
    window.log = [];
    let held = now;
    if (!dead) e.addEventListener('keydown', (k) => { const way = { ArrowRight: 1, ArrowLeft: -1 }[k.key] * (rtl ? -1 : 1); for (const t0 = Date.now(); Date.now() - t0 < lag;); const next = held + way * by; if (!whole || (next >= min && next <= max)) held = Math.min(cap, Math.max(min, next)); window.log.push(held); const v = held; if (late) setTimeout(() => e.setAttribute('aria-valuenow', v), late); else e.setAttribute('aria-valuenow', v); });
    document.querySelector('main').replaceChildren(e);
  }, o);
  const fill = (value, more) => act.fill(page, { role: 'slider', name: 'S', value, ...more });
  const now = () => page.getByRole('slider').evaluate((e) => Number(e.getAttribute('aria-valuenow') ?? e.value));
  const refused = async (o, value, re, more) => {
    await knob(o);
    await assert.rejects(fill(value, more), (e) => { assert.equal(e.code, 'VALUE_NOT_SET', e.stack); assert.match(e.message, re); assert.equal(e.evidence.got, o.now); return true; });
    assert.equal(await now(), o.now, `${value} leaves it at ${o.now}`);
  };
  await refused({ now: 80 }, '500', /from 0 to 100, not "500"/);
  assert.deepEqual(await page.evaluate(() => window.log), [], 'no key was pressed');
  await refused({ now: 65, min: 60, max: 900 }, '62', /moves by 10 a key from 65.*give 65/);
  await refused({ now: 40, cap: 60 }, '90', /held 60 after its arrow keys, not 90\. It holds 40 now$/); // stops at a limit of its own
  await refused({ now: 65, min: 60, whole: true }, '60', /held 65 after its arrow keys, not 60/); // no short last key
  await refused({ now: 40, late: 1_300 }, '70', /more than 1 s late/);
  // Off its grid at an end, the first value is out of reach of the keys: the message has the value read last.
  await knob({ now: 95, cap: 90 });
  await assert.rejects(fill('100'), (e) => /It holds 90 now, not the 95 it held before$/.test(e.message) && e.evidence.got === 90);
  await refused({ now: 40, dead: true }, '50', /neither a typed value nor its arrow keys/);
  await refused({ now: 40, focus: false }, '50', /takes no focus/);
  await refused({ now: 0, max: 20_000, by: 1 }, '15000', /needs 14999 arrow keys/);
  await refused({ now: 0, by: 1, lag: 100 }, '90', /ran out of time after \d+ of 89 arrow keys/, { timeout: 1_500 });
  for (const [o, value, want] of [[{ now: 0, rtl: true }, '50', 50], [{ now: 100, rtl: true }, '50', 50], [{ now: 65, min: 60 }, '60', 60], [{ now: 0.5, max: 1, by: 0.1 }, '0.8', 0.8]]) {
    await knob(o);
    await fill(value);
    assert.ok(Math.abs((await now()) - want) < 1e-6, `${JSON.stringify(o)}: ${await now()}`);
  }
  // Native inputs: the component hears each value; one is cut back by it, one shows a number written once.
  const range = (attrs, hears = '') => page.evaluate(([a, h]) => { document.querySelector('main').innerHTML = `<input type="range" aria-label="S" ${a}>`; const e = document.querySelector('input'); window.log = []; e.addEventListener('input', () => { if (h === 'sticks' || (h && e.value > 60)) e.value = 60; window.log.push(e.value); }); }, [attrs, hears]);
  const both = () => page.evaluate(() => [document.querySelector('input').value, window.log.at(-1)]);
  for (const bad of ['500', '45']) {
    await range('value="40" step="10"');
    await assert.rejects(fill(bad), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.got === 40);
    assert.deepEqual(await both(), ['40', undefined], `${bad}: nothing was typed`);
  }
  await range('value="40"', 'cuts');
  await assert.rejects(fill('90'), (e) => e.code === 'VALUE_NOT_SET' && /held 60 when given 90\. It holds 40 now/.test(e.message));
  assert.deepEqual(await both(), ['40', '40'], 'the component heard the old value again');
  await range('value="40" aria-valuenow="40"', 'cuts');
  await assert.rejects(fill('90'), (e) => e.code === 'VALUE_NOT_SET' && /held 60 when given 90\. It holds 40 now$/.test(e.message));
  assert.deepEqual(await both(), ['40', '40'], 'a number written once does not hide what the input holds');
  await range('value="40" aria-valuenow="40"', 'sticks');
  await assert.rejects(fill('90'), (e) => /It holds 60 now, not the 40 it held before$/.test(e.message) && e.evidence.got === 60, 'nor when it cannot go back');
  await range('value="5" step="10"');
  await fill('15');
  assert.deepEqual(await both(), ['15', '15'], 'steps count from the value attribute');
  await range('value="40" aria-valuenow="40"');
  await fill('60');
  assert.deepEqual(await both(), ['60', '60']);
});

test('a slider with no number is refused before any key, and its way back is short and read at its end', { timeout: 120_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto('data:text/html,<main></main>');
  // lag: ms a key takes to show. cap: where it stops.
  const knob = (o) => page.evaluate(({ now, max = 1_000, cap = max, lag = 0 }) => {
    const e = document.createElement('div');
    for (const [k, v] of Object.entries({ role: 'slider', 'aria-label': 'S', 'aria-valuemin': 0, 'aria-valuemax': max, tabindex: 0, ...(now != null && { 'aria-valuenow': now }) })) e.setAttribute(k, v);
    e.style.cssText = 'width:20px;height:20px';
    window.keys = 0;
    let held = Number(now);
    e.addEventListener('keydown', (k) => { window.keys += 1; const by = { ArrowRight: 1, ArrowLeft: -1 }[k.key]; if (!by) return; held = Math.min(cap, Math.max(0, held + by)); const v = held; setTimeout(() => e.setAttribute('aria-valuenow', v), lag); });
    document.querySelector('main').replaceChildren(e);
  }, o);
  const refused = async (value, re, got, more) => {
    const start = Date.now();
    await assert.rejects(act.fill(page, { role: 'slider', name: 'S', value, ...more }), (e) => { assert.equal(e.code, 'VALUE_NOT_SET', e.stack); assert.match(e.message, re); if (got !== undefined) assert.equal(e.evidence.got, got); return true; });
    return Date.now() - start;
  };
  for (const now of [null, '50%', '']) {
    await knob({ now });
    await refused('60', /shows no number/, now);
    assert.equal(await page.evaluate(() => window.keys), 0, `${now}: no key was pressed`);
  }
  // 300 keys there, and 300 back at 150 ms each: the way back ends after 3 s, and the message has the number it shows then.
  await knob({ now: 0, cap: 300, lag: 150 });
  const ms = await refused('900', /held 300 after its arrow keys, not 900\. It holds \d+ now, not the 0 it held before$/, undefined, { timeout: 30_000 });
  const e = await act.fill(page, { role: 'slider', name: 'S', value: '2000' }).then(() => null, (x) => x);
  assert.ok(ms < 20_000 && e.evidence.got > 200 && e.evidence.got < 300, `${ms} ms, ${e.evidence.got}`);
  // An input that writes its aria-valuenow a moment late has gone back, though it still shows the number it held.
  const range = (attrs, script = '') => page.evaluate(([a, s]) => { document.querySelector('main').innerHTML = `<input type="range" aria-label="S" ${a}>`; const e = document.querySelector('input'); new Function('e', s)(e); }, [attrs, script]);
  await range('value="40" aria-valuenow="40"', "e.addEventListener('input', () => { if (e.value > 60) e.value = 60; setTimeout(() => e.setAttribute('aria-valuenow', e.value), 300); });");
  await refused('90', /held 60 when given 90\. It holds 40 now$/, 40);
  // Its own number stands in for an aria-valuenow that is none.
  await range('value="40" aria-valuenow="40%"');
  await act.fill(page, { role: 'slider', name: 'S', value: '60' });
  assert.equal(await page.getByRole('slider').inputValue(), '60');
  // Off the step: the numbers beside it that the input does take.
  for (const [attrs, value, re] of [['value="5" step="10"', '20', /takes no "20": the nearest it takes are 15 and 25\./], ['value="5" step="10"', '98', /the nearest it takes is 95\./], ['value="0.2" min="0" max="1" step="0.1"', '0.75', /are 0\.7 and 0\.8\./]]) {
    await range(attrs);
    await refused(value, re, Number(attrs.match(/value="([^"]+)/)[1]));
  }
});

// No org (F-flow-1, F-flow-2, F-fixtures-6): a Lightning date, time or number box parses its text only on blur, so text
// it then drops reads back as typed. Stand-ins hold the component's value as LWC does, set by the input's blur.
test('fill leaves a Lightning date, time or number box and is VALUE_NOT_SET when the component kept no value, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<main><lightning-datepicker><label>Day<input onblur="this.parentNode.parentNode.value = /^[A-Z][a-z]{2} \\d/.test(this.value) ? '2026-12-31' : null"></label></lightning-datepicker>
    <lightning-input id="n"><label>Count<input type="number" oninput="this.parentNode.parentNode.value = this.validity.valid ? this.value : ''"></label></lightning-input>
    <label>Plain<input onblur="this.value = ''"></label></main>`);
  await page.evaluate(() => { document.getElementById('n').type = 'number'; });
  await assert.rejects(act.fill(page, { name: 'Day', value: '2026-12-31' }), (e) => e.code === 'VALUE_NOT_SET' && e.evidence.want === '2026-12-31');
  await act.fill(page, { name: 'Day', value: 'Dec 31, 2026' }); // control: the format the component takes
  await act.fill(page, { role: 'spinbutton', name: 'Count', value: '1000' });
  await act.fill(page, { name: 'Plain', value: 'x' }); // a box with no Lightning parser is not left: its blur never runs
});

test('fill on a flow screen is VALUE_NOT_SET for a date or time the component drops', { skip, timeout: 180_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const opened = await nav.openTab(s, 'SFUIC Screens').catch((e) => { if (e.code === 'TAB_UNAVAILABLE') return null; throw e; });
  if (!opened) return t.skip('the org has no test/fixture-components flow tab SFUIC Screens');
  const { main } = opened;
  await act.click(main, { role: 'checkbox', name: 'SFUIC Checkbox' });
  await assert.rejects(act.fill(main, { name: 'SFUIC Date', value: '2026-12-31' }), (e) => e.code === 'VALUE_NOT_SET');
  await act.fill(main, { name: 'SFUIC Date', value: 'Dec 31, 2026' }); // control
  await act.fill(main, { name: 'Date', value: 'Dec 31, 2026' });
  await assert.rejects(act.fill(main, { role: 'combobox', name: 'Time', value: '14:30' }), (e) => e.code === 'VALUE_NOT_SET');
  await act.fill(main, { role: 'combobox', name: 'Time', value: '2:30 PM' }); // control
  await assert.rejects(act.fill(main, { role: 'spinbutton', name: 'SFUIC Currency', value: '12abc' }), (e) => e.code === 'VALUE_NOT_SET');
  await act.fill(main, { role: 'spinbutton', name: 'SFUIC Currency', value: '1000' }); // control
});

// F-flow-3, F-fixtures-5: a select a Lightning component renders (flow picklist, multi-select, Aura lightning:select)
// listed no options, so every value was VALUE_NOT_FOUND with options [].
test('fill chooses an option in a native select that a Lightning component renders', { skip, timeout: 180_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const tab = (label) => nav.openTab(s, label).catch((e) => { if (e.code === 'TAB_UNAVAILABLE') return null; throw e; });
  const flow = await tab('SFUIC Screens');
  if (!flow) return t.skip('the org has no test/fixture-components flow tab SFUIC Screens');
  await act.click(flow.main, { role: 'checkbox', name: 'SFUIC Checkbox' });
  await act.click(flow.main, { name: 'Next' });
  await act.waitFor(flow.main, { text: 'Flow: Picklist', timeout: 30_000 });
  await act.fill(flow.main, { role: 'combobox', name: 'SFUIC Picklist', value: 'SFUIC Two' });
  await act.fill(flow.main, { role: 'listbox', name: 'SFUIC Multi Pick', value: 'SFUIC Two' });
  await assert.rejects(act.fill(flow.main, { role: 'combobox', name: 'SFUIC Picklist', value: 'SFUIC Nine' }), // a miss still names the options
    (e) => e.code === 'VALUE_NOT_FOUND' && e.evidence.options.includes('SFUIC Three'));
  const aura = await tab('SFUIC Aura Inputs');
  if (!aura) return t.skip('the org has no test/fixture-components tab SFUIC Aura Inputs');
  await act.fill(aura.main, { role: 'combobox', name: 'SFUIC Select', value: 'SFUIC Blue' });
  await act.waitFor(aura.main, { text: 'Select: blue', timeout: 10_000 });
});

// No org: fill selects, then types, so a colour box fills, a box sees one input event (no empty one first), and a
// box that locks on its first input event still takes the typed value (a clear first left it blank).
test('fill replaces a value with one input event, a colour box included, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<main><label>Hue<input type="color" value="#112233"></label>
    <label>Query<input value="Acme" oninput="(window.seen ||= []).push(this.value)"></label><label>Once<input value="old" oninput="this.readOnly = true"></label></main>`);
  await act.fill(page, { name: 'Hue', value: '#445566' });
  await act.fill(page, { name: 'Query', value: 'Globex' });
  assert.deepEqual(await page.evaluate(() => window.seen), ['Globex']);
  await act.fill(page, { name: 'Once', value: 'new', timeout: 1_500 });
  assert.equal(await page.getByLabel('Once').inputValue(), 'new');
});

// No org: text a collapsed box (height or width 0) cuts to nothing is visible to Playwright, but a user sees none.
test('waitFor does not take text clipped to a box of height 0 as shown, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<main><div style="height:0;overflow:hidden"><p>Saved text</p></div></main>');
  const e = await act.waitFor(page.locator('body'), { text: 'Saved text', timeout: 500 }).then(() => null, (x) => x);
  assert.equal(e?.code, 'TIMEOUT', String(e));
  await page.setContent('<main><div style="height:0"><p>Saved text</p></div></main>'); // control: overflow that still draws
  await act.waitFor(page.locator('body'), { text: 'Saved text', timeout: 500 });
  await page.setContent('<main><div style="width:0;overflow:hidden"><span style="white-space:nowrap">Saved text</span></div></main>'); // collapsed sideways
  assert.equal(await page.getByText('Saved text').locator('visible=true').count(), 1); // control: Playwright sees it
  assert.equal((await act.waitFor(page.locator('body'), { text: 'Saved text', timeout: 500 }).then(() => null, (x) => x))?.code, 'TIMEOUT');
  // Visually hidden (slds-assistive-text: a 1x1 box) and scrolled out of a scroller are not collapsed: shown, as on main.
  await page.setContent(`<main><span style="position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);border:0;padding:0;white-space:nowrap">Assist only</span>
    <div style="height:40px;overflow:auto"><div style="height:400px"></div><span>Scrolled away</span></div></main>`);
  await act.waitFor(page.locator('body'), { text: 'Assist only', timeout: 500 });
  await act.waitFor(page.locator('body'), { text: 'Scrolled away', timeout: 500 });
  // An inline overflow:hidden box (a record page's owner name in span.slds-truncate) clips nothing: shown, and not gone.
  await page.setContent('<main><span style="overflow:hidden">Owner span</span> <a href="#" style="overflow:hidden">Owner link</a></main>');
  await act.waitFor(page.locator('body'), { text: 'Owner span', timeout: 500 });
  await act.waitFor(page.locator('body'), { text: 'Owner link', timeout: 500 });
  assert.equal((await act.waitFor(page.locator('body'), { text: 'Owner span', gone: true, timeout: 500 }).then(() => null, (x) => x))?.code, 'TIMEOUT');
  // A box positioned out of the collapsed one (its containing block is above it) is not cut by it: the file preview's case.
  await page.setContent(`<main style="position:relative"><div style="height:0;overflow:auto"><p style="position:absolute">Out of it</p>
    <p style="position:fixed;top:40px">Fixed out</p></div></main>`);
  await act.waitFor(page.locator('body'), { text: 'Out of it', timeout: 500 });
  await act.waitFor(page.locator('body'), { text: 'Fixed out', timeout: 500 });
  await page.setContent('<main><div style="position:relative;height:0;overflow:hidden"><div style="position:absolute"><p style="position:fixed;top:40px">Fixed in abs</p></div></div></main>');
  await act.waitFor(page.locator('body'), { text: 'Fixed in abs', timeout: 500 }); // the viewport, not the box, is its containing block
  await page.setContent('<main><div style="position:relative;height:0;overflow:hidden"><p style="position:absolute">In it</p></div></main>');
  assert.equal((await act.waitFor(page.locator('body'), { text: 'In it', timeout: 500 }).then(() => null, (x) => x))?.code, 'TIMEOUT'); // its own containing block
});

// No org: a carousel's off-stage slide (F-fixtures-10) is cut off by an overflow:hidden stage the user cannot scroll.
test('waitFor does not take text on an off-stage carousel slide as shown, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const stage = (overflow) => `<main><div id="stage" style="width:300px;overflow:${overflow}"><div id="track" style="display:flex">
    ${['One', 'Two', 'Three'].map((n) => `<div style="flex:0 0 300px"><p>Slide ${n}</p></div>`).join('')}</div></div></main>`;
  const code = (p) => p.then(() => null, (x) => x?.code ?? String(x));
  const body = page.locator('body');
  await page.setContent(stage('hidden'));
  await act.waitFor(body, { text: 'Slide One', timeout: 500 }); // control: the slide on stage
  assert.equal(await code(act.waitFor(body, { text: 'Slide Three', timeout: 500 })), 'TIMEOUT');
  assert.equal(await code(act.waitFor(body, { any: [{ text: 'Slide Two' }, { text: 'zz-control-none' }], timeout: 500 })), 'TIMEOUT');
  assert.equal(await page.evaluate(() => document.getElementById('stage').scrollLeft), 0); // the stage is left where it was
  await page.evaluate(() => { document.getElementById('track').style.transform = 'translateX(-300px)'; });
  await act.waitFor(body, { text: 'Slide Two', timeout: 500 });
  const r = await act.waitFor(body, { any: [{ text: 'Slide One', gone: true }, { text: 'Slide One' }], timeout: 1_500 });
  assert.equal(r.matched.index, 0);
  await page.setContent(stage('auto')); // control: a stage the user can scroll shows the slide, as a scroller does
  await act.waitFor(body, { text: 'Slide Three', timeout: 500 });
});

// No org: a label and its value in two block elements (F-fixtures-16), which the snapshot prints as one text line.
test('waitFor sees a text that spans two block elements, as the snapshot prints it, no org', { timeout: 30_000 }, async (t) => {
  const page = await freshPage(t);
  const code = (p) => p.then(() => null, (x) => x?.code ?? String(x));
  const body = page.locator('body');
  await page.setContent('<main><div><div>Stage</div><div>Working</div></div><p>Other text</p></main>');
  assert.match(await body.ariaSnapshot(), /- text: Stage Working/); // the snapshot's own line
  await act.waitFor(body, { text: 'Stage Working', timeout: 500 });
  assert.equal((await act.waitFor(body, { any: [{ text: 'Stage Working' }, { text: 'Other text' }], timeout: 500 })).matched.index, 0);
  assert.equal(await code(act.waitFor(body, { text: 'Stage Working', gone: true, timeout: 500 })), 'TIMEOUT');
  // Controls: two inline spans read "StageWorking", a hidden value and a box collapsed to nothing are not shown.
  await page.setContent('<main><span>Stage</span><span>Working</span></main>');
  assert.equal(await code(act.waitFor(body, { text: 'Stage Working', timeout: 500 })), 'TIMEOUT');
  await page.setContent('<main><div><div>Stage</div><div style="display:none">Working</div></div></main>');
  assert.equal(await code(act.waitFor(body, { text: 'Stage Working', timeout: 500 })), 'TIMEOUT');
  assert.equal((await act.waitFor(body, { text: 'Stage Working', gone: true, timeout: 500 })).cutShort, true);
  await page.setContent('<main><div style="height:0;overflow:hidden"><div>Stage</div><div>Working</div></div></main>');
  assert.equal(await code(act.waitFor(body, { text: 'Stage Working', timeout: 500 })), 'TIMEOUT');
});

// No org: a page text matches whole words, so a value is not proved by a longer word that holds it.
test('waitFor matches a page text on word edges, any case, no org', { timeout: 30_000 }, async (t) => {
  const page = await freshPage(t);
  const body = page.locator('body');
  const look = (opts, at = body) => act.waitFor(at, { timeout: 0, ...opts }).then((r) => r, (x) => x?.code ?? String(x));
  const read = async (html, text, at) => { await page.setContent(html); const r = await look({ text }, at); return r.found ?? r; };
  await t.test('a longer word does not match, on either side', async () => {
    for (const [html, text] of [['Inactive', 'Active'], ['Activewear', 'Active'], ['15 passengers', '5 passengers'], ['Row 12', 'Row 1'], ['Größe', 'Gr'], ['Größe', 'e'], ['Größe', 'öße'], ['Cafe\u0301', 'Cafe'], ['Espan\u0303a', 'Espan'], ['In\u00adactive', 'active'], ['active\u200bly', 'active']]) {
      assert.equal(await read(`<main><p>${html}</p></main>`, text), 'TIMEOUT', `"${text}" in "${html}"`);
    }
  });
  await t.test('a word with an edge matches, and found is what the page says', async () => {
    for (const [html, text] of [['ACTIVE', 'active'], ['Not Approved', 'Approved'], ['Status: Active.', 'active'], ['Größe 5', 'größe'], ['1 item •Updated', '1 item •'], ['Search apps and items...now', 'Search apps and items...'], ['x(5)y', '(5)'],
      ['Say "hi" >> it\'s 5" / ok\\ `x` [c]', 'say "hi" >> it\'s 5" / ok\\ `x` [c]'], ['Contact&nbsp;  Owner', 'Contact Owner']]) {
      assert.equal(await read(`<main><p>${html}</p></main>`, text), html.replace(/(&nbsp;|\s)+/g, ' '), text);
    }
    assert.equal(await read('<main><p>Ac\u00adtive</p></main>', 'Active'), 'Ac\u00adtive', 'a soft hyphen is no letter and no gap');
    assert.equal(await read('<main><p>A \u200b B</p></main>', 'A B'), 'A \u200b B');
    assert.equal(await read('<main><p>Active</p></main>', 'Ac\u00adtive'), 'Active');
  });
  await t.test('gone matches the same way', async () => {
    await page.setContent('<main><p>Inactive</p></main>');
    assert.equal((await look({ text: 'Active', gone: true })).cutShort, true);
    assert.equal(await look({ text: 'Inactive', gone: true }), 'TIMEOUT');
    // The action took "Inactive" away, which is no sighting of "Active".
    await act.armToasts(page);
    await page.locator('p').evaluate((e) => new Promise((ok) => { setTimeout(() => { e.remove(); ok(); }, 100); }));
    assert.equal((await look({ text: 'Active', gone: true })).cutShort, true);
    assert.equal((await look({ text: 'Inactive', gone: true })).cutShort, undefined, 'control');
    for (const [html, text, never] of [['<button>X</button><span id="go">Saving</span>', 'Saving'], ['<span style="margin-right:9px">3</span><span id="go">Saving</span>', 'Saving'], ['In<span id="go">active</span>', 'active', true], ['<details><summary>More</summary><span id="go">Saving</span></details>', 'Saving', true]]) {
      await page.setContent(`<main><div>${html}</div></main>`);
      await act.armToasts(page);
      await page.locator('#go').evaluate((e) => new Promise((ok) => { setTimeout(() => { e.remove(); ok(); }, 100); }));
      assert.equal((await look({ text, gone: true })).cutShort, never, html);
    }
  });
  await t.test('a script with no space between words has no edge, on the side that ends in it', async () => {
    for (const [html, text] of [['日本語テスト', '日本'], ['日本語テスト', '本語'], ['新しいひらがなです', 'ひらがな'], ['ユーザー名', 'ユーザー'], ['新ｻｰﾊﾞｰ名', 'ｻｰﾊﾞｰ'], ['ไม่อนุมัติแล้ว', 'อนุมัติ'], ['ບໍ່ອະນຸມັດແລ້ວ', 'ອະນຸມັດ'], ['មិនអនុម័តទេ', 'អនុម័ត'], ['မအတည်ပြုပါ', 'အတည်ပြု'],
      ['テストサイト', 'テスト'], ['ユーザーID', 'ユーザー'], ['ｻｰﾊﾞｰID', 'ｻｰﾊﾞｰ'], ['ﾌﾗｸﾞID', 'ﾌﾗｸﾞ'], ['ｶｯﾌﾟID', 'ｶｯﾌﾟ'], ['フラク\u3099ID', 'フラク\u3099'], ['カッフ\u309aID', 'カッフ\u309a'],
      ['商談Acmeの設定', 'Acme'], ['残り5件', '5'], ['第2四半期', '2四半'], ['𠮷野家', '𠮷野']]) {
      assert.equal(await read(`<main><p>${html}</p></main>`, text), html, `"${text}" in "${html}"`);
    }
    for (const [html, text] of [['残り15件', '5件'], ['残り15件', '5'], ['商談Acmes', '談Acme']]) {
      assert.equal(await read(`<main><p>${html}</p></main>`, text), 'TIMEOUT', `"${text}" in "${html}"`);
    }
    assert.equal(await read('<main><div><div>東京都</div><div>日本語</div></div></main>', '京都 日本'), '東京都 日本語', 'across elements');
    await page.setContent('<main><p>日本語</p></main>');
    assert.equal(await look({ text: '日本', gone: true }), 'TIMEOUT', 'gone waits for it');
  });
  await t.test('a Hangul text has an edge at its start, and none at its end, where a particle joins it', async () => {
    for (const [html, text] of [['계정을 저장', '계정'], ['Acme를 저장', 'Acme'], ['5건', '5']]) assert.equal(await read(`<main><p>${html}</p></main>`, text), html, `"${text}" in "${html}"`);
    for (const [html, text] of [['비활성', '활성'], ['미승인', '승인']]) assert.equal(await read(`<main><p>${html}</p></main>`, text), 'TIMEOUT', `"${text}" in "${html}"`);
  });
  await t.test('a text across elements has edges too, down to one word at a break', async () => {
    const two = (a, b) => `<main><div><div>${a}</div><div>${b}</div></div></main>`;
    assert.equal(await read(two('Stage', 'Workings'), 'Stage Working'), 'TIMEOUT');
    assert.equal(await read(two('Backstage', 'Working'), 'Stage Working'), 'TIMEOUT');
    assert.equal(await read(two('Stage', 'Working'), 'Stage Working'), 'Stage Working');
    assert.equal(await read('<main><p>Name<br>Ada</p></main>', 'Ada'), 'Name Ada');
    // A button or a badge is a box of its own, with or without a space beside it; an inline tag is not.
    assert.equal(await read('<main><button>Go</button>late text</main>', 'late text'), 'Go late text');
    assert.equal(await read('<main><span style="display:inline-block">New</span>Acme</main>', 'Acme'), 'New Acme');
    assert.equal(await read('<main><b>In</b>active</main>', 'active'), 'TIMEOUT');
    assert.equal(await read('<main><button>In</button>active<p>inactive</p></main>', 'active'), 'In active inactive', 'a longer word further down does not hide it');
    assert.equal(await read('<x-t><div>Tags</div><div>Alpha</div></x-t>', 'Tags Alpha', page.locator('x-t')), 'Tags Alpha', 'the scope itself is the element');
    assert.equal(await read('<main><select><option>One<option>Closed</select></main>', 'Closed'), 'TIMEOUT', 'an option of a closed list is not shown');
  });
  await t.test('two texts beside each other are one word when the page draws them so', async () => {
    const [turn, dot] = [(by) => `<div style="transform:${by};width:200px;height:200px">`, 'data:image/gif;base64,R0lGODlhAQABAAAAACw='];
    for (const [html, text] of [['<span>In</span><span>active</span>', 'active'], ['In<b>active</b>', 'active'], ['<b>Active</b>ly', 'Active'], ['In<mark style="padding:.1875em">active</mark>', 'active'], ['In<i style="display:contents;margin-left:9px">active</i>', 'active'], ['In<i>\u200b</i><b>active</b>', 'active'], ['In<i style="font-size:0">x</i><b>active</b>', 'active'], ['5<sup>2</sup>', '5'], ['Name<br>Ada', 'NameAda'],
      ['Ac<mark style="padding:0 2px">me</mark>', 'me'], ['Ac<mark style="padding:0 5px;margin:0 -5px">me</mark>', 'me'], [`${turn('rotate(90deg)')}In<b>active</b></div>`, 'active'], ['<div style="writing-mode:vertical-rl">In<b>active</b></div>', 'active'], ['<div style="width:9px;overflow-wrap:anywhere">In<b>active</b></div>', 'active']]) {
      assert.equal(await read(`<main><p>${html}</p></main>`, text), 'TIMEOUT', `"${text}" in ${html}`);
      assert.equal((await look({ text, gone: true })).cutShort, true, `gone "${text}" in ${html}`);
    }
    for (const [html, text, found] of [['<span style="margin-right:8px">3</span>Loading', 'Loading', '3 Loading'], ['<span style="margin-right:2px;font-size:13px">3</span><span>Loading</span>', 'Loading', 'Loading'], ['<b style="margin-right:3px">Total</b><span>5 items</span>', '5 items', '5 items'],
      [`${turn('rotate(90deg)')}3<b style="padding-left:9px">Loading</b></div>`, 'Loading', 'Loading'], ['Ac<mark style="padding:0 2px">me</mark>', 'Acme', 'Acme'], [`3<img src="${dot}" width="16" height="16">Loading`, 'Loading', '3 Loading'],
      // An icon of any kind at a wrap, and a text moved out of its line, which is no wrap to the next one.
      ['<div style="width:20px">3<svg width="16" height="16"></svg>Loading</div>', 'Loading', '3 Loading'],
      ...['position:relative;top:30px', 'position:relative;top:-14px', 'vertical-align:25px', 'vertical-align:-25px'].map((css) => [`Total<b style="${css}">Active</b>`, 'Active', 'Active']),
      ['<span dir="rtl">\u05d0\u05d1<b style="position:relative;top:30px">\u05d2\u05d3</b></span>', '\u05d2\u05d3', '\u05d2\u05d3'], ['m<sup>2</sup>', 'm2', 'm2'],
      ...['text-align:right', 'text-align:center', 'direction:rtl'].map((css) => [`<div style="width:60px;${css}">to Non-<b>Active</b></div>`, 'Non-Active', 'to Non-Active']),
      // A soft wrap inside a word does not part it, at any line height; an icon or a ::before at the wrap does.
      ...['', ';line-height:1', ';line-height:2', ';transform:rotate(90deg);line-height:2', ';writing-mode:vertical-rl;height:50px;line-height:2'].flatMap((css) => [[`<div style="width:50px${css}">Non-<b>Active</b></div>`, 'Non-Active', 'Non-Active'], [`<div style="width:50px${css}">Name/<b>Account</b></div>`, 'Name/Account', 'Name/Account']]),
      [`${turn('rotate(90deg)')}Act<b>ive</b></div>`, 'Active', 'Active'], [`<div style="width:20px">3<img src="${dot}" width="16" height="16">Loading</div>`, 'Loading', '3 Loading'], ['<style>.c::before{content:"\u2022 "}</style><div style="width:20px">3<b class="c">Loading</b></div>', 'Loading', 'Loading'],
      ['<span style="display:flex;gap:1px"><i>3</i><i>Loading</i></span>', 'Loading', 'Loading'], ['<div style="width:50px">Name<br><b>Account</b></div>', 'Account', 'Account'], ['<b style="margin-right:12px">Total</b>5 items', '5 items', 'Total 5 items'], ['3<span style="padding-left:6px">Loading</span>', '3 Loading', '3 Loading'], ['<i style="font-size:0">In</i>active', 'active', 'active'],
      ['<span>In</span><b>active</b>', 'inactive', 'Inactive'], ['<style>.c::before{content:": "}</style>Stage<span class="c">Working</span>', 'Working', 'Working'], ['<span dir="rtl">\u05d0\u05d1<b style="margin-right:9px">\u05d2\u05d3</b></span>', '\u05d2\u05d3', '\u05d2\u05d3']]) {
      assert.equal(await read(`<main><p>${html}</p></main>`, text), found, `"${text}" in ${html}`);
      assert.equal(await look({ text, gone: true }), 'TIMEOUT', `gone "${text}" in ${html}`);
    }
    // A tag that an exact text fills is still an element of its own.
    await page.setContent('<main><p>In<b>active</b></p></main>');
    assert.equal((await look({ text: 'active', exact: true })).found, 'active');
  });
  await t.test('a copy that no user sees does not hide one that shows beside a button', async () => {
    const [shut, over] = ['<div style="height:0;overflow:hidden"><p>Saving</p></div>', '<p style="position:relative">Saving<span style="position:absolute;inset:0;background:#fff"></span></p>'];
    for (const first of [shut, over]) {
      await page.setContent(`<main>${first}<div><button>X</button>Saving</div></main>`);
      assert.equal((await look({ text: 'Saving', timeout: 1_000 })).found, 'X Saving');
      assert.equal(await look({ text: 'Saving', gone: true, timeout: 300 }), 'TIMEOUT');
    }
    assert.equal(await read(`<main>${over}</main>`, 'Saving'), 'TEXT_COVERED', 'control');
  });
  await t.test('a number is one word with its minus and its separators, and an underscore is part of a word', async () => {
    for (const [html, text] of [['2.5', '5'], ['2.5', '2'], ['1,250.00', '250'], ['1,250.00', '1'], ['1,000', '1'], ['1.000', '1'], ['$1,100.00', '100.00'], ['$1,100.00', '100'], ['100.50', '100'], ['1,00,000', '1'], ['-5', '5'], ['a \u22125 b', '5'], ['(-5)', '5'], ['-$5.00', '$5'], ['-$5.00', '5'], ['$-5', '5'],
      ['1\u2019250', '250'], ['1&nbsp;250,00', '250'], ['1\u202f250', '1'], ['3-5', '-5'], ['1.5 items', '5 items'], ['Not_Active', 'Active'], ['Active_c', 'Active'], ['-<b>5</b>', '5'], ['2.<b>5</b>', '5'], ['10,20', '10'], ['1.234,56', '234'], ['1,2,3 or 2.5', '5']]) {
      assert.equal(await read(`<main><p>${html}</p></main>`, text), 'TIMEOUT', `"${text}" in "${html}"`);
    }
    for (const [html, text] of [['100.00', '100'], ['$100.00', '$100'], ['$100.00', '100'], ['100,00 \u20ac', '100'], ['1,250.00', '1,250'], ['1,250.00', '1,250.00'], ['2.0000', '2'], ['Total 100.00.', '100'], ['-5', '-5'], ['-$5.00', '-$5'], ['3-5', '5'], ['3-5', '3'], ['Case-5', '5'],
      ['2026-12-31', '12'], ['2026-12-31', '31'], ['It is 5.', '5'], ['5, then 6', '5'], ['Total: 5,', '5'], ['Step 1.Next', '1'], ['10:30', '30'], ['5%', '5'], ['Room 5 250', '5'], ['Non-Active', 'Active'], ['Active.', 'Active'], ['Size - 5', '5'],
      // A date with dots, a version and a list are no one number.
      ['31.12.2026', '2026'], ['31.12.2026', '31'], ['31.12.2026', '12'], ['v1.2.3', '2'], ['1,2,3', '1'], ['1,2,3', '2'], ['1,2,3', '3'], ['10,20,30', '10'], ['Rooms 2026\u2019100', '100']]) {
      assert.equal(await read(`<main><p>${html}</p></main>`, text), html, `"${text}" in "${html}"`);
    }
    await page.setContent('<main><p>2.5</p></main>');
    assert.equal((await look({ text: '5', gone: true })).cutShort, true);
    await page.setContent('<main><p>31.12.2026</p></main>');
    assert.equal(await look({ text: '2026', gone: true }), 'TIMEOUT');
  });
  await t.test('a hidden text is not taken as shown for a longer word the component draws', async () => {
    const show = async (inside) => { await page.setContent('<x-f>Active </x-f>'); await page.evaluate((h) => { document.querySelector('x-f').attachShadow({ mode: 'open' }).innerHTML = `<h2>${h}</h2><div style="visibility:hidden"><slot></slot></div>`; }, inside); return look({ text: 'Active' }); };
    assert.equal(await show('Inactive'), 'TIMEOUT');
    assert.equal((await show('Active')).found, 'Active', 'control: it draws the word itself');
  });
});

// No org: exact is the whole text of one element, so "Approved" is not proved by "Not Approved".
test('waitFor with exact matches the whole text of an element, in the case given, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const body = page.locator('body');
  const look = (opts) => act.waitFor(body, { timeout: 0, exact: true, ...opts }).then((r) => r, (x) => x?.code ?? String(x));
  const read = async (html, text) => { await page.setContent(html); const r = await look({ text }); return r.found ?? r; };
  await t.test('a longer text or another letter case does not match', async () => {
    for (const [html, text] of [['Not Approved', 'Approved'], ['Approved by Ada', 'Approved'], ['Approved.', 'Approved'], ['approved', 'Approved'], ['APPROVED', 'Approved'], ['日本語', '日本'], ['Not<br>Approved', 'Approved'], ['<button>Not</button>Approved', 'Approved']]) {
      assert.equal(await read(`<main><p>${html}</p></main>`, text), 'TIMEOUT', `"${text}" in "${html}"`);
    }
  });
  await t.test('the whole text matches, white space folded', async () => {
    for (const [html, text, found] of [['Approved', 'Approved'], ['\n  Contact&nbsp;  Owner \n', ' Contact  Owner ', 'Contact Owner'], ['Not <b>Approved</b>', 'Not Approved'], ['Say "hi" >> 5" / ok\\ `x` [c]', 'Say "hi" >> 5" / ok\\ `x` [c]'], ['\u200bAppr\u00adoved\u200b', 'Approved', '\u200bAppr\u00adoved\u200b'],
      ['Approved<i style="display:none"> by Ada</i>', 'Approved'], ['<span style="text-transform:uppercase">Approved</span>', 'APPROVED', 'APPROVED']]) {
      assert.equal(await read(`<main><p>${html}</p><p>Other</p></main>`, text), found ?? text, text);
    }
    assert.equal(await read('<main><div><div>Stage</div><div>Working</div></div><p>Other</p></main>', 'Stage Working'), 'Stage Working', 'across elements');
    assert.equal(await read('<main><input type="submit" value="Send"></main>', 'Send'), 'Send');
    const styled = (as, text) => `<main><p style="text-transform:${as}">${text}</p></main>`;
    for (const [as, source, drawn] of [['uppercase', 'Active', 'ACTIVE'], ['lowercase', 'Active', 'active'], ['capitalize', 'not <b>ac</b>tive', 'Not Active'], ['capitalize', 'not_active', 'Not_active'], ['capitalize', '_active a·b', '_Active A·b'], ['capitalize', "ada's non-active.one", "Ada's Non-Active.One"], ['none', 'Active', 'Active']]) {
      assert.equal(await read(styled(as, source), drawn), drawn, as);
      if (as !== 'none') assert.equal(await read(styled(as, source), source.replace(/<.*?>/g, '')), 'TIMEOUT', `the source of ${as}`);
    }
    assert.equal(await read(styled('uppercase', 'Active'), 'active'), 'TIMEOUT');
  });
  await t.test('a component that draws more round its own text is not that text', async () => {
    const show = async (inside) => { await page.setContent('<main><x-b>Approved</x-b><p>Other</p></main>'); await page.evaluate((h) => { document.querySelector('x-b').attachShadow({ mode: 'open' }).innerHTML = h; }, inside); return look({ text: 'Approved' }); };
    assert.equal(await show('<b>Not </b><slot></slot>'), 'TIMEOUT');
    assert.equal((await show('<b><slot></slot></b>')).found, 'Approved', 'control');
    // The text that a slot shows when nothing fills it is no element: a slot has no box.
    await page.setContent('<main><x-b></x-b><p>Other</p></main>');
    await page.evaluate(() => { document.querySelector('x-b').attachShadow({ mode: 'open' }).innerHTML = '<p>Not <slot>Approved</slot></p>'; });
    assert.equal(await look({ text: 'Approved' }), 'TIMEOUT', 'the text of an empty slot');
    assert.equal((await look({ text: 'Not Approved' })).found, 'Not Approved', 'control: with the text beside it');
  });
  await t.test('inside any, each condition has its own, and a failure names it', async () => {
    await page.setContent('<main><p>Not Approved</p></main>');
    const any = [{ text: 'Approved', exact: true }, { text: 'Approved' }];
    const r = await act.waitFor(body, { any, timeout: 0 });
    assert.deepEqual([r.found, r.matched], ['Not Approved', { index: 1, text: 'Approved' }]);
    assert.deepEqual((await act.waitFor(body, { any: [{ text: 'Not Approved', exact: true }], timeout: 0 })).matched, { index: 0, text: 'Not Approved', exact: true });
    await assert.rejects(act.waitFor(body, { any: any.slice(0, 1), timeout: 0 }), { code: 'TIMEOUT', message: /"Approved" \(exact\) to show/ });
    await assert.rejects(act.waitFor(body, { text: 'Approved', exact: true, timeout: 0 }), (e) => e.code === 'TIMEOUT' && e.evidence.exact === true && /"Approved" \(exact\) did not show/.test(e.message));
    await assert.rejects(act.waitFor(body, { any: [{ toast: 'Saved', exact: true }], timeout: 0 }), { code: 'BAD_ARGS', message: /exact is for text/ });
    await assert.rejects(act.waitFor(body, { any: [{ text: 'x' }], exact: true, timeout: 0 }), { code: 'BAD_ARGS' }, 'a top-level exact beside any');
  });
  await t.test('gone matches the same way, and only the whole text taken away was seen', async () => {
    const leave = async (html, text) => {
      await page.setContent(`<main>${html}<p>Other</p></main>`);
      await act.armToasts(page);
      await page.locator('#go').evaluate((e) => new Promise((ok) => { setTimeout(() => { e.remove(); ok(); }, 100); }));
      return (await look({ text, gone: true })).cutShort;
    };
    assert.equal(await leave('<p id="go">Not Approved</p>', 'Approved'), true);
    assert.equal(await leave('<p id="go">APPROVED</p>', 'Approved'), true, 'another letter case');
    assert.equal(await leave('<p id="go">Approved</p>', 'Approved'), undefined);
    assert.equal(await leave('<table><tr id="go"><td>Ada</td><td>Approved</td><td>Yes</td></tr></table>', 'Approved'), undefined, 'a cell');
    assert.equal(await leave('<div id="go"><div>Stage</div><div>Working</div></div>', 'Stage Working'), undefined, 'across elements');
    assert.equal(await leave('<p id="go" style="text-transform:uppercase">Approved</p>', 'APPROVED'), undefined, 'the case that the page draws');
    assert.equal(await leave('<p id="go" style="text-transform:uppercase">Approved</p>', 'Approved'), true, 'a case that it does not');
    assert.equal(await leave('<div><button>Go</button><span id="go">Approved</span></div>', 'Approved'), undefined, 'beside a button');
    assert.equal(await leave('<x-b id="go"></x-b><script>document.querySelector("x-b").attachShadow({ mode: "open" }).innerHTML = "<b>Not </b><i>Approved</i>"</script>', 'Not Approved'), undefined, 'in a shadow root');
    await page.setContent('<main><p>Approved</p></main>');
    assert.equal(await look({ text: 'Approved', gone: true }), 'TIMEOUT');
  });
});

// No org: a text that only a box holds shows to a user, so a wait finds it, and a gone waits until no box holds it. Not a password's.
test('waitFor reads what an input or a textarea holds, never a password, no org', { timeout: 120_000 }, async (t) => {
  const page = await localPage(t);
  const body = page.locator('body');
  const look = (opts, at = body) => act.waitFor(at, { timeout: 0, ...opts }).then((r) => r, (x) => x?.code ?? String(x));
  // Each page is one of its own, on which no wait saw the text yet.
  const open = async (html, before) => { await page.setContent(`<main>${html}</main>`); act.forgetTexts(page); if (before) await page.evaluate(before); };
  const both = async (html, before, text = 'Acme Corp') => { await open(html, before); const r = await look({ text }); return [r.found ?? r, r.inBox, await look({ text, gone: true })]; };
  const type = (value) => `document.querySelector('input, textarea').value = ${JSON.stringify(value)}`;
  for (const [what, html, before] of [
    ['a disabled input, as a lookup after a save', '<input disabled>', type('Acme Corp')],
    ['a read-only one', '<input readonly value="Acme Corp">'],
    ...['search', 'tel', 'url', 'email'].map((x) => [`type ${x}`, `<input type="${x}" value="Acme Corp">`]),
    ['a textarea', '<textarea></textarea>', type('Acme Corp')],
    ['a textarea with a text of its own', '<textarea>Acme Corp</textarea>'],
    ['in a shadow root', '<x-f></x-f>', () => { document.querySelector('x-f').attachShadow({ mode: 'open' }).innerHTML = '<input value="Acme Corp">'; }],
    ['below the fold', '<div style="height:4000px"></div><input value="Acme Corp">'],
    ['right of its scroller', '<div style="width:200px;overflow:auto"><div style="width:3000px"><input style="margin-left:2000px" value="Acme Corp"></div></div>'],
    ['at opacity 0, as any text', '<input style="opacity:0" value="Acme Corp">'],
  ]) await t.test(what, async () => assert.deepEqual(await both(html, before), ['Acme Corp', true, 'TIMEOUT']));
  for (const [what, html, before] of [
    ['a password', '<input type="password" value="Acme Corp">'],
    ['a password whose dots the page takes off', '<input type="password" style="-webkit-text-security:none" value="Acme Corp">'],
    ['a password that a press switched to show', '<input data-sf-ui-password value="Acme Corp">'],
    ['a text that CSS draws as dots', '<input style="-webkit-text-security:disc" value="Acme Corp">'],
    ['a type that draws no text', '<input type="hidden" value="Acme Corp"><input type="checkbox" value="Acme Corp"><input type="radio" value="Acme Corp">'],
    ['a placeholder', '<input placeholder="Acme Corp">'],
    ['no display', '<input style="display:none" value="Acme Corp">'],
    ['visibility hidden', '<input style="visibility:hidden" value="Acme Corp">'],
    ['a collapsed box', '<div style="height:0;overflow:hidden"><input value="Acme Corp"></div>'],
    ['left of the page', '<input style="position:absolute;left:-9999px" value="Acme Corp">'],
    ['a 1x1 assistive box', '<span style="position:absolute;width:1px;height:1px;overflow:hidden"><input value="Acme Corp"></span>'],
    ['a closed details', '<details><summary>More</summary><input value="Acme Corp"></details>'],
    ['the first text of a textarea that holds another now', '<textarea>Acme Corp</textarea>', type('Other')],
  ]) await t.test(`not ${what}`, async () => { const [shown, , gone] = await both(html, before); assert.deepEqual([shown, gone.cutShort], ['TIMEOUT', true]); });
  await t.test('word edges and exact are those of a page text', async () => {
    await open('<input value="Not Active"><input type="number" value="12.5"><textarea>two\nlines</textarea>');
    const found = async (text, exact) => { const r = await look({ text, ...(exact && { exact }) }); return r.found ?? r; };
    assert.deepEqual([await found('active'), await found('Act'), await found('Active', true), await found('not active', true), await found('Not Active', true)], ['Not Active', 'TIMEOUT', 'TIMEOUT', 'TIMEOUT', 'Not Active']);
    assert.deepEqual([await found('12.5'), await found('12'), await found('two lines', true), await found('two', true)], ['12.5', 'TIMEOUT', 'two lines', 'TIMEOUT']);
  });
  await t.test('exact is in the letters that CSS draws in the box', async () => {
    const found = async (text) => { const r = await look({ text, exact: true }); return r.found ?? r; };
    for (const [as, value, drawn] of [['uppercase', 'abc-1', 'ABC-1'], ['lowercase', 'ABC-1', 'abc-1'], ['capitalize', 'not active', 'Not Active']]) {
      await open(`<input disabled style="text-transform:${as}" value="${value}">`);
      assert.deepEqual([await found(drawn), await found(value)], [drawn, 'TIMEOUT'], as);
    }
  });
  await t.test('a box joins no text beside it, nor parts one', async () => {
    await open('<label>Name <input value="Acme"></label><p>Pay <input value="5" size="2"> EUR</p>');
    assert.deepEqual([await look({ text: 'Name Acme' }), (await look({ text: 'Acme' })).inBox], ['TIMEOUT', true]);
  });
  await t.test('a label with the first text of a textarea that holds another now is not shown', async () => {
    await open('<label>Note <textarea>Acme Corp</textarea></label>');
    assert.equal((await look({ text: 'Note Acme Corp' })).inBox, undefined, 'control: while it holds it');
    await page.evaluate(type('Other'));
    assert.equal(await look({ text: 'Note Acme Corp' }), 'TIMEOUT');
  });
  await t.test('a covered box is covered', async () => {
    await open('<div style="position:relative;width:200px"><input value="Acme Corp"><div class="lid" style="position:absolute;inset:0;background:#fff"></div></div>');
    assert.equal(await look({ text: 'Acme Corp', timeout: 300 }), 'TEXT_COVERED');
    assert.equal(await look({ text: 'Acme Corp', gone: true }), 'TIMEOUT', 'covered is not gone');
  });
  await t.test('a page text wins over a box before it, so inBox says that only a box shows it', async () => {
    await open('<input value="Acme Corp"><p>Acme Corp Ltd</p>');
    const r = await look({ text: 'Acme Corp' });
    assert.deepEqual([r.found, r.inBox], ['Acme Corp Ltd', undefined]);
    await open('<input value="Acme Corp"><p style="height:0;overflow:hidden">Acme Corp Ltd</p>');
    const any = await look({ any: [{ text: 'Nowhere' }, { text: 'Acme Corp' }] });
    assert.deepEqual([any.matched, any.found, any.inBox], [{ index: 1, text: 'Acme Corp' }, 'Acme Corp', true]);
  });
  await t.test('with stays, inBox is of the last look', async () => {
    await open('<input value="Acme Corp"><p></p>', () => { setTimeout(() => { document.querySelector('p').textContent = 'Acme Corp Ltd'; }, 1_000); });
    const r = await look({ text: 'Acme Corp', stays: true });
    assert.deepEqual([r.found, r.inBox], ['Acme Corp Ltd', undefined]);
  });
  await t.test('a gone waits until the box holds it no more, and a value that comes late fails it', async () => {
    const wait = async (was, then, ms) => {
      await open(`<input value="${was}">`);
      await page.evaluate(([v, after]) => { setTimeout(() => { document.querySelector('input').value = v; }, after); }, [then, ms]);
      const from = Date.now();
      const r = await look({ text: 'Acme Corp', gone: true, timeout: 4_000 });
      return [r.neverSeen ?? r.code ?? r, Date.now() - from];
    };
    const [left, ms] = await wait('Acme Corp', '', 1_000);
    assert.ok(typeof left === 'object' && ms >= 900 && ms < 2_900, `${JSON.stringify(left)} after ${ms} ms`);
    assert.equal((await wait('', 'Acme Corp', 1_000))[0], 'TIMEOUT');
  });
  await t.test('a read of a box that holds another text by then is none of it', async () => {
    await open('<input value="Other">');
    const r = await page.locator('input').evaluate(require('../src/layer').read, { covered: true, want: /Acme/ });
    assert.deepEqual([r.hidden, r.said], [true, undefined]);
  });
});

// No org: a name typed in a form shows in its box after a save that failed too, so a box that the session typed in counts only once it is locked.
test('waitFor reads no box that the session typed in while it can be edited, no org', { timeout: 120_000 }, async (t) => {
  const page = await localPage(t);
  const look = (opts) => act.waitFor(page.locator('body'), { timeout: 0, text: 'Acme Corp', ...opts }).then((r) => r, (x) => x?.code ?? String(x));
  // A document of its own each time, not setContent, which drops the listener. onSave runs at the press on Save.
  const open = (box, onSave = '') => page.goto(`data:text/html,${encodeURIComponent(`<main>${box}<button>Save</button><p></p></main><script>
    const box = document.querySelector('input, textarea'); const p = document.querySelector('p');
    document.querySelector('button').onclick = () => { ${onSave} };</script>`)}`);
  const box = () => page.locator('input, textarea').first();
  const byFill = () => act.fill(page, { name: 'Name', value: 'Acme Corp' });
  const byKeys = async () => { await box().focus(); await page.keyboard.type('Acme Corp'); };
  const INPUT = '<label>Name <input></label>';
  const AREA = '<label>Name <textarea></textarea></label>';
  for (const [what, html, type] of [['an input, by fill', INPUT, byFill], ['an input, key by key', INPUT, byKeys], ['a textarea, by fill', AREA, byFill], ['a textarea, key by key', AREA, byKeys],
    ['a textarea whose page copies the value to its text', '<label>Name <textarea oninput="this.defaultValue = this.value"></textarea></label>', byFill],
    ['a page that stops the event', '<label>Name <input oninput="event.stopImmediatePropagation()"></label>', byFill]]) {
    await t.test(`${what}: the save fails`, async () => {
      await open(html, "p.textContent = 'Review the errors'");
      await type();
      await act.click(page, { name: 'Save' });
      assert.equal(await box().inputValue(), 'Acme Corp', 'control: the box still holds it');
      assert.equal((await look({ text: 'Review the errors' })).found, 'Review the errors', 'control: the save failed');
      assert.deepEqual([await look({ timeout: 300 }), await look({ exact: true }), await look({ text: 'Name Acme Corp' })], ['TIMEOUT', 'TIMEOUT', 'TIMEOUT']);
      assert.equal((await look({ gone: true })).cutShort, true, 'a gone does not wait for the box');
    });
  }
  await t.test('in a shadow root, and in a frame', async () => {
    await open('<x-f></x-f><iframe srcdoc="<input>"></iframe>');
    await page.evaluate(() => { document.querySelector('x-f').attachShadow({ mode: 'open' }).innerHTML = '<input>'; });
    const inner = page.frameLocator('iframe').locator('body');
    for (const [at, scope] of [[page.locator('x-f input'), page.locator('body')], [inner.locator('input'), inner]]) {
      const wait = () => act.waitFor(scope, { text: 'Acme Corp', timeout: 0 }).then((r) => r.inBox, (x) => x.code);
      await at.evaluate((e) => { e.value = 'Acme Corp'; });
      assert.equal(await wait(), true, 'control: the page filled it');
      await at.fill('Acme Corp');
      assert.equal(await wait(), 'TIMEOUT');
    }
  });
  await t.test('a box beside it that the page filled still counts', async () => {
    await open(`${INPUT}<input aria-label="Copy">`, "document.querySelector('[aria-label=Copy]').value = box.value");
    await byFill();
    assert.equal(await look(), 'TIMEOUT');
    await act.click(page, { name: 'Save' });
    assert.equal((await look()).inBox, true);
  });
  const later = (then) => `setTimeout(() => { ${then} }, 1000)`;
  for (const [what, then, inBox, html = INPUT] of [
    ['the page shows the text', "p.textContent = 'Acme Corp Ltd'", undefined],
    ['the box turns disabled', 'box.disabled = true', true],
    ['its fieldset turns disabled', "document.querySelector('fieldset').disabled = true", true, `<fieldset>${INPUT}</fieldset>`],
    ['the box turns read only', 'box.readOnly = true', true],
    ['a textarea turns read only', 'box.readOnly = true', true, AREA],
    ['a new box is drawn', "const n = document.createElement('input'); n.value = box.value; box.replaceWith(n)", true],
  ]) {
    await t.test(`typed, then ${what}`, async () => {
      await open(html, later(then));
      await byFill();
      const from = Date.now(); // before the press, so the page's second began after it
      await act.click(page, { name: 'Save' });
      const r = await look({ timeout: 5_000 });
      assert.deepEqual([r.found, r.inBox, r.maybeUnsaved], [inBox ? 'Acme Corp' : 'Acme Corp Ltd', inBox, inBox], JSON.stringify(r));
      assert.ok(Date.now() - from >= 1_000, `after ${Date.now() - from} ms`);
    });
  }
  await t.test('an input event of no element, or with an empty path as synthetic shadow can give, throws nothing in the page', async () => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await open(INPUT);
    await page.evaluate(() => { window.dispatchEvent(new Event('input')); Event.prototype.composedPath = () => []; box.dispatchEvent(new Event('input', { bubbles: true })); setTimeout(() => { throw new Error('control'); }); });
    await page.waitForTimeout(200);
    assert.deepEqual(errors, ['control']);
  });
  await t.test('a rich text box is no such box: its text is the page\'s, and it gets no mark', async () => {
    await open('<div contenteditable role="textbox" aria-label="Name"></div>');
    await page.locator('[contenteditable]').fill('Acme Corp');
    const r = await look();
    assert.deepEqual([r.found, r.inBox, await page.locator('[contenteditable]').evaluate((e) => e.sfUiTyped)], ['Acme Corp', undefined, undefined]);
  });
  const filled = (then, html = INPUT) => open(html, then).then(() => page.evaluate(() => { box.value = 'Acme Corp'; }));
  await t.test('what the page filled is saved only as far as nobody can edit it', async () => {
    for (const [what, then, html, unsaved] of [['editable', '', INPUT, true], ['disabled', 'box.disabled = true', INPUT], ['read only', 'box.readOnly = true', INPUT], ['a read-only textarea', 'box.readOnly = true', AREA],
      ['a read-only combobox, which takes a pick', 'box.readOnly = true', '<label>Name <input role="combobox"></label>', true]]) {
      await filled(then, html);
      await act.click(page, { name: 'Save' });
      const r = await look();
      assert.deepEqual([r.found, r.inBox, r.maybeUnsaved], ['Acme Corp', true, unsaved], what);
    }
    await filled('', `${INPUT}<input disabled value="Acme Corp Ltd">`);
    const r = await look();
    assert.deepEqual([r.found, r.inBox, r.maybeUnsaved], ['Acme Corp Ltd', true, undefined], 'a locked box beside it proves more');
  });
  await t.test('a box that may be unsaved ends a wait only after 3 s without something better', async () => {
    const timed = async (then, opts) => {
      await filled('');
      const from = Date.now(); // before the page's second begins
      await page.evaluate((x) => { setTimeout(() => eval(x), 1_000); }, then);
      const r = await look({ timeout: 6_000, ...opts });
      return [r.found ?? r, r.maybeUnsaved, Math.floor((Date.now() - from) / 1_000), r.cutShort].slice(0, r.cutShort ? 4 : 3);
    };
    assert.deepEqual(await timed(''), ['Acme Corp', true, 3], 'nothing better');
    assert.deepEqual(await timed('', { timeout: 1_000 }), ['Acme Corp', true, 1], 'a shorter time limit');
    assert.deepEqual(await timed("p.textContent = 'Acme Corp Ltd'"), ['Acme Corp Ltd', undefined, 1], 'the page draws it');
    assert.deepEqual(await timed('box.disabled = true'), ['Acme Corp', undefined, 1], 'the box that the page filled is locked');
    await filled('');
    const from = Date.now();
    await page.evaluate(() => { setTimeout(() => { p.textContent = 'Saved'; }, 1_000); });
    const any = await look({ text: undefined, any: [{ text: 'Acme Corp' }, { text: 'Saved' }], timeout: 6_000 });
    assert.deepEqual([any.matched?.index, any.inBox, Date.now() - from < 2_900], [1, undefined, true], JSON.stringify(any));
  });
  await t.test('a save that is refused opens its form again, so the box it locked for a moment proves nothing', async () => {
    await open(INPUT, 'box.disabled = true; setTimeout(() => { box.disabled = false; }, 1000)');
    await byFill();
    await act.click(page, { name: 'Save' });
    assert.equal(await look({ timeout: 4_000 }), 'TIMEOUT');
  });
  await t.test('a value that the page sets with an input event of its own is as one typed', async () => {
    await open(INPUT);
    await page.evaluate(() => { box.value = 'Acme Corp'; box.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal(await look(), 'TIMEOUT');
  });
  await t.test('what is typed in a password box is not kept, also when the page shows it with no press', async () => {
    await open('<label>Name <input type="password"></label>');
    await page.locator('input').fill('Acme Corp');
    await page.evaluate(() => { box.type = 'text'; });
    assert.deepEqual([await look(), await box().evaluate((e) => [e.value, e.sfUiTyped])], ['TIMEOUT', ['Acme Corp', undefined]]);
  });
  await t.test('a box that is typed in between the count and the read is hidden, not shown', async () => {
    await open(INPUT);
    await byFill();
    const r = await box().evaluate(require('../src/layer').read, { covered: true, want: /Acme/ });
    assert.deepEqual([r.hidden, r.said, r.box], [true, undefined, undefined]);
  });
});

// No org: neither a pass nor a gone rests on a box that the session typed in and that is open to edits.
test('what a wait and a gone take from a typed box, by what it holds and where else the text was, no org', { timeout: 120_000 }, async (t) => {
  const page = await localPage(t);
  // typed: in the box Name. onSave: what the page does at Save. read: the next action
  // reads the page after Save. seen: a text that a wait looks for then, before the page does then.
  const ask = async ({ html = '<label>Name <input></label>', typed = 'Acme', onSave = '', read, seen, then = '', ...cond }) => {
    await page.goto(`data:text/html,${encodeURIComponent(`<main>${html}<button>Save</button><p></p></main><script>const box = document.querySelector('input'); const p = document.querySelector('p');
      document.querySelector('button').onclick = () => { ${onSave} };</script>`)}`);
    act.forgetTexts(page);
    await act.armToasts(page);
    await page.locator('input').fill(typed); // a combobox too
    await act.click(page, { name: 'Save' });
    if (read) await act.armToasts(page);
    if (seen) await act.waitFor(page, { text: seen, timeout: 0 });
    await page.evaluate((x) => { (0, eval)(x); }, then);
    const from = Date.now();
    const r = await act.waitFor(page, { timeout: 1_000, ...cond }).catch((e) => e);
    if (r.code) return `${r.code}${/only a box that this session typed in holds/.test(r.message) ? ', typed box' : ''}`;
    return `${['cutShort', 'neverSeen', 'maybeUnsaved'].filter((k) => r[k]).join(' ') || 'pass'}${Date.now() - from < 900 ? ' at once' : ''}`;
  };
  const gone = true;
  const rows = [
    ['as typed, to show', { text: 'Acme' }, 'TIMEOUT, typed box'],
    ['as typed, gone: a search box keeps its term', { html: '<label>Name <input></label><b>Acme</b>', onSave: "document.querySelector('b').remove()", text: 'Acme', gone }, 'pass at once'],
    ['the page words the amount, to show', { typed: '1000', onSave: "box.value = '1,000.00'", text: '1,000.00' }, 'TIMEOUT, typed box'],
    ['the page words the amount, gone: a user reads it', { typed: '1000', onSave: "box.value = '1,000.00'", text: '1,000.00', gone }, 'TIMEOUT'],
    ['the old value is put back, gone', { html: '<label>Name <input value="Old Corp"></label>', typed: 'New Corp', onSave: "box.value = 'Old Corp'", text: 'Old Corp', gone }, 'TIMEOUT'],
    ['a lookup pick, to show', { html: '<label>Name <input role="combobox"></label>', onSave: "box.value = 'Acme Corp Ltd'; box.readOnly = true", text: 'Acme Corp Ltd' }, 'TIMEOUT, typed box'],
    ['the next record in the same box, to show', { onSave: "box.value = 'Beta'", text: 'Beta' }, 'TIMEOUT, typed box'],
    ['in no box, to show', { onSave: "box.value = 'Beta'", text: 'Gamma' }, 'TIMEOUT'],
    ['what the page wrote was read, gone', { onSave: "box.value = 'Beta'", read: true, then: "box.value = 'Acme'", text: 'Beta', gone }, 'pass at once'],
    ['a row that a wait saw left beside a search box, gone', { onSave: "p.textContent = 'Acme'", seen: 'Acme', then: "p.textContent = ''", text: 'Acme', gone }, 'pass at once'],
    ['a wait saw it in the locked box, which opened again, gone', { onSave: 'box.disabled = true', seen: 'Acme', then: 'box.disabled = false', text: 'Acme', gone }, 'cutShort'],
    ['a wait saw it, and the page still has it, cut off, gone', { typed: 'Beta', onSave: "p.textContent = 'Acme'", seen: 'Acme', then: "p.style.cssText = 'height:0;margin:0;overflow:hidden'", text: 'Acme', gone }, 'cutShort'],
  ];
  const got = [];
  for (const [what, args] of rows) got.push([what, await ask(args)]);
  assert.deepEqual(got, rows.map(([what, , want]) => [what, want]));
});

// No org: a box that the page filled and that is open to edits is held for 3 s, as what it was when it first showed the text.
test('a box held for 3 s keeps its first sight, its place in any and its mark, no org', { timeout: 120_000 }, async (t) => {
  const page = await localPage(t);
  const ask = async ({ then = '', late = '', ...cond }) => { // then: what the page does after 1 s, late: after 2 s
    await page.setContent('<main><label>Name <input value="Acme Corp"></label></main>');
    act.forgetTexts(page);
    const from = Date.now();
    await page.evaluate((all) => all.forEach((x, i) => setTimeout(() => eval(x), (i + 1) * 1_000)), [then, late]);
    const r = await act.waitFor(page, { timeout: 5_000, ...cond }).catch((e) => e);
    if (r.code) return `${r.code}${r.evidence.afterMs === undefined ? '' : ` after ${Math.round(r.evidence.afterMs / 1_000)} s`}`;
    return `${r.matched?.index ?? ''} ${r.maybeUnsaved ? 'weak' : 'full'}, seen at ${Math.floor((Date.parse(r[AT].seen) - from) / 1_000)} s`.trim();
  };
  // Saving is away on one poll only, the one on which the 3 s of the box end; then it shows again, and the box is empty.
  const redraw = async () => {
    const t0 = Date.now();
    let swap = 0;
    const count = (find) => {
      if ('Saving'.search(find) < 0) return Number(swap < 2);
      if (Date.now() - t0 >= 3_005) swap += 1;
      return Number(swap !== 1);
    };
    const nth = () => ({ evaluate: async () => ({ covered: [], checked: 1, box: true, maybeUnsaved: true, said: 'Acme Corp' }) });
    const scope = { page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '', elementHandle: async () => null, ...copiesOf({ count: async (find) => count(find), nth }) };
    const r = await act.waitFor(scope, { any: [{ text: 'Saving', gone: true }, { text: 'Acme Corp' }], timeout: 5_000 }).catch((e) => e);
    return r.code ?? `${r.matched.index} ${r.maybeUnsaved ? 'weak' : 'full'}, ${r.found}`;
  };
  const rows = [
    ['stays, and the page empties it', () => ask({ text: 'Acme Corp', stays: true, then: "document.querySelector('input').value = ''" }), 'TEXT_LEFT after 1 s'],
    ['beside a gone whose text never showed', () => ask({ any: [{ text: 'Acme Corp' }, { text: 'Loading', gone: true }] }), '0 weak, seen at 0 s'],
    ['alone', () => ask({ text: 'Acme Corp' }), 'weak, seen at 0 s'],
    ['away for a second', () => ask({ text: 'Acme Corp', then: "document.querySelector('input').value = ''", late: "document.querySelector('input').value = 'Acme Corp'" }), 'weak, seen at 2 s'],
    ['held for a poll while a gone confirms, then away', redraw, '1 weak, Acme Corp'],
  ];
  const got = [];
  for (const [what, run] of rows) got.push([what, await run()]);
  assert.deepEqual(got, rows.map(([what, , want]) => [what, want]));
});

// No org, no browser: a page too busy for any cover read passes the text in its DOM; one that only boxes hold is possibly not saved.
test('a text in boxes alone whose cover no read reached is possibly not saved, no org', { timeout: 30_000 }, async () => {
  const wait = async (read, first = null, timeout = 0) => { // first: what the first cover read says
    const scope = { page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '', ...copiesOf({ count: async () => 1, nth: () => ({ evaluate: async () => { const r = first; first = null; return r; } }) }), evaluate: async () => read };
    const r = await act.waitFor(scope, { text: 'x', timeout });
    return [r.coverUnchecked, r.inBox, r.maybeUnsaved, r.found];
  };
  assert.deepEqual(await wait({ copies: 1, held: 1 }), [true, true, true, undefined]);
  assert.deepEqual(await wait({ copies: 2, held: 1 }), [true, undefined, undefined, undefined], 'control: the page draws it too');
  const box = { covered: [], checked: 1, box: true, maybeUnsaved: true, said: 'x' };
  assert.deepEqual(await wait({ copies: 1, held: 0 }, box, 300), [true, undefined, undefined, undefined], 'the box of an earlier poll is not what shows it now');
});

// No org: a page too busy for a cover read, whose textarea holds the text as its value and as the text node in it.
test('a textarea whose cover no read reached is one copy in a box, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<main><textarea>Acme Corp</textarea></main>');
  await page.evaluate(() => { document.querySelector('textarea').getClientRects = () => { for (const end = Date.now() + 800; Date.now() < end;); return []; }; }); // the cover read is late
  const r = await act.waitFor(page, { text: 'Acme Corp', timeout: 0 });
  assert.deepEqual([r.coverUnchecked, r.inBox, r.maybeUnsaved], [true, true, true], JSON.stringify(r));
});

// No org: what a box held is read before an action as the page's text is, so a gone of it knows that it was there. Not a password's.
test('waitFor gone knows a text that a box held before the action, never a password, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  const html = `<c-card><input value="Acme Corp"><textarea></textarea><input type="password" value="hunter2"></c-card>
    <input id="side" value="Beside it"><button onclick="document.querySelector('c-card').textContent = 'Saved'; document.getElementById('side').remove()">Save</button>`;
  const gone = async (text, more) => { const r = await act.waitFor(page.locator('c-card'), { text, gone: true, timeout: 0, ...more }); return [r.cutShort, r.neverSeen]; };
  await page.setContent(html);
  await page.evaluate(() => { document.querySelector('textarea').value = 'two\nlines'; });
  await act.click(page, { name: 'Save' });
  for (const [text, more] of [['Acme Corp'], ['Acme Corp', { exact: true }], ['two lines', { exact: true }]]) assert.deepEqual(await gone(text, more), [undefined, undefined], text);
  assert.deepEqual(await gone('hunter2'), [true, true]);
  assert.deepEqual(await gone('two', { exact: true }), [true, true], 'exact is all that the box held');
  assert.deepEqual(await gone('Beside it'), [true, undefined], 'read, but it did not leave the part');
  // A box outside the part that the wait reads shows the text too.
  const fresh = await localPage(t, page.context().browser());
  const shut = (value) => `<div style="height:0;overflow:hidden"><input value="${value}"></div>`;
  for (const [card, beside, text, never, more] of [
    ['', '<input value="Side words">', 'Side words'],
    ['', '<input value="Side words">', 'Side wrods', true],
    ['', '<input style="visibility:hidden" value="Hidden words">', 'Hidden words', true],
    [shut('Twice Twice'), '', 'Twice', true],
    ['<input value="Not Active">', '<p>Active</p>', 'Active', undefined, { exact: true }],
  ]) {
    await fresh.setContent(`<c-card>Card${card}</c-card>${beside}`);
    assert.equal((await act.waitFor(fresh.locator('c-card'), { text, gone: true, timeout: 0, ...more })).neverSeen, never, `${text} beside ${beside}`);
  }
});

// No org: typing in a box takes its text out of what a wait reads, but the user still sees it there, so it did not leave.
test('waitFor gone does not take a text for one that left when its box was only typed in, no org', { timeout: 90_000 }, async (t) => {
  const page = await localPage(t);
  const open = async (form, onSave = '') => { await page.goto(`data:text/html,${encodeURIComponent(`<main><c-form>${form}</c-form><button onclick="${onSave}">Save</button></main>`)}`); act.forgetTexts(page); };
  const gone = async (text, more, scope = page) => (await act.waitFor(scope, { text, gone: true, timeout: 1_000, ...more })).cutShort;
  const fill = async (name, value) => { await act.armToasts(page); await act.fill(page, { name, value }); }; // as the tool does
  const NAME = '<label>Name <input value="Acme Corp"></label>';
  for (const [value, cut] of [['Acme Corp Ltd', true], ['Acme Corp', true], ['Beta', undefined]]) {
    for (const scope of [page, page.locator('c-form')]) {
      await open(NAME);
      await fill('Name', value);
      assert.equal(await gone('Acme Corp', {}, scope), cut, `the box holds ${value}`);
    }
  }
  await open('<label>Name <textarea>Acme Corp</textarea></label>');
  await fill('Name', 'Acme Corp Ltd');
  assert.equal(await gone('Acme Corp'), true, 'a textarea that the page drew with its text is one copy, not two');
  await open(NAME);
  await fill('Name', 'Acme Corp Ltd');
  const from = Date.now();
  assert.equal(await gone('Acme Corp', { timeout: undefined }), undefined);
  assert.ok(Date.now() - from >= 3_000, `the whole look, not ${Date.now() - from} ms`);
  await open('<label>Search <input></label><p>Acme Corp</p>', "document.querySelector('p').remove()");
  await fill('Search', 'Acme Corp');
  await act.click(page, { name: 'Save' });
  assert.equal(await gone('Acme Corp'), undefined, 'the row left, beside a search box that holds its name');
  await open('<label>Name <input></label>', "document.querySelector('label').remove()");
  await fill('Name', 'Acme Corp');
  await act.click(page, { name: 'Save' });
  assert.equal(await gone('Acme Corp'), true, 'a typed box that left showed no text of the page');
  // The form locks its box while the save runs, so a wait sees the text there; the save is refused and the box shows it on.
  await open('<label>Name <input></label>', "document.querySelector('input').disabled = true");
  await fill('Name', 'Acme');
  await act.armToasts(page);
  await act.click(page, { name: 'Save' });
  assert.equal((await act.waitFor(page, { text: 'Acme', timeout: 0 })).inBox, true, 'control: a wait saw it in the locked box');
  await page.evaluate(() => { document.querySelector('input').disabled = false; });
  assert.equal(await gone('Acme'), true, 'the box still shows it');
});

// No org: a spinner that comes after the action is in no text read before it, but the wait that saw it knows that it was there.
test('waitFor gone passes at once for a text that a wait saw since the last action, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<main><c-one></c-one><c-two></c-two><button onclick="document.querySelector('c-one').textContent = 'Saving'">Save</button><button>Next</button></main>`);
  const gone = async (scope = page) => (await act.waitFor(scope, { text: 'Saving', gone: true, timeout: 1_000 })).cutShort;
  const [one, two] = ['c-one', 'c-two'].map((x) => page.locator(x));
  const save = async (scope) => {
    await act.click(page, { name: 'Save' });
    if (scope) await act.waitFor(scope, { text: 'Saving', timeout: 1_000 });
    await page.evaluate(() => { document.querySelector('c-one').textContent = ''; });
  };
  await save();
  assert.equal(await gone(), true, 'control: no wait saw it');
  await save(page);
  assert.deepEqual([await gone(), await gone(two)], [undefined, true], 'seen on the page, not in that component');
  await save(one);
  assert.deepEqual([await gone(), await gone(one), await gone(two)], [undefined, undefined, true]);
  await act.click(page, { name: 'Next' });
  assert.equal(await gone(), true, 'seen before the last action');
  await save(page);
  act.forgetTexts(page);
  assert.equal(await gone(), true, 'seen on the page before');
  await page.setContent('<main><iframe id="a" srcdoc="<p>Saving</p>"></iframe><iframe id="b" srcdoc="<p>Idle</p>"></iframe></main>');
  const [a, b] = ['#a', '#b'].map((x) => page.frameLocator(x).locator('body'));
  await act.waitFor(a, { text: 'Saving', timeout: 5_000 });
  await a.evaluate((e) => { e.textContent = ''; });
  assert.deepEqual([await gone(a), await gone(b)], [undefined, true], 'seen in one frame, not in the other');
});

// No org, no browser: count gives the copies of a text at each poll; a promise that never answers is a page that is busy.
test('a gone whose last poll the page blocked keeps the look of the poll before, no org', { timeout: 30_000 }, async () => {
  const wait = (count, opts) => {
    const from = Date.now();
    const scope = { page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '', ...copiesOf({ count: (find) => count(Date.now() - from, find), nth: () => ({ evaluate: async () => ({ covered: [], checked: 1 }) }) }) };
    return act.waitFor(scope, { timeout: 800, ...opts }).then((r) => [r.cutShort, r.matched?.index], (e) => e.code);
  };
  const busy = new Promise(() => {});
  const gone = { text: 'x', gone: true };
  assert.deepEqual(await wait(async (ms) => (ms < 500 ? 0 : busy), gone), [true, undefined]);
  assert.equal(await wait(async (ms) => (ms < 500 ? 1 : busy), gone), 'TIMEOUT', 'control: it was there on the poll before');
  const any = [gone, { text: 'y' }];
  assert.deepEqual(await wait(async (ms, find) => (ms < 500 ? 0 : 'y'.search(find) < 0 ? 0 : busy), { any }), [true, 0]);
  assert.equal(await wait(async (ms, find) => (ms < 500 ? 0 : 'y'.search(find) < 0 ? 1 : busy), { any }), 'TIMEOUT', 'the last poll read it, and it showed');
});

// No org: found tells "Not Approved" from "Approved"; it is short, and never what a password box holds.
test('waitFor says the text of the element that matched, cut short, never a password, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const body = page.locator('body');
  const said = async (html, opts) => { await page.setContent(html); return (await act.waitFor(body, { timeout: 0, ...opts })).found; };
  const any = [{ text: 'never there' }, { text: 'Approved' }];
  await page.setContent('<main><p>Not Approved</p></main>');
  const r = await act.waitFor(body, { any, timeout: 0 });
  assert.deepEqual([r.found, r.matched], ['Not Approved', { index: 1, text: 'Approved' }], 'matched stays the condition: a route saves it');
  // The first copy is covered, so found is the second one, which is shown.
  assert.equal(await said('<main><p style="position:relative">Old Approved<span style="position:absolute;inset:0;background:#fff"></span></p><p>New Approved</p></main>', { text: 'Approved', timeout: 1_000 }), 'New Approved');
  const long = await said(`<main><p>${'before '.repeat(60)}Not Approved ${'after '.repeat(60)}</p></main>`, { text: 'Approved' });
  assert.match(long, /^…before .* Not Approved after .*…$/);
  assert.ok(long.length <= 202, `${long.length} characters`);
  assert.match(await said(`<main><p>Approved ${'after '.repeat(60)}</p></main>`, { text: 'Approved' }), /^Approved after .*…$/);
  const token = `sid=${'k'.repeat(300)}`; // a cut never starts inside a word, which would lose the part that redact knows a token by
  assert.match(await said(`<main><p>${token} is Approved</p></main>`, { text: 'Approved' }), /^…is Approved$/);
  assert.match(await said(`<main><p>${token}: Approved</p></main>`, { text: 'Approved' }), /^…Approved$/);
  assert.match(await said(`<main><p>${token}:Approved</p></main>`, { text: 'Approved' }), /^…Approved$/);
  // With no space to cut at, the cut keeps what stands before the match: 未承認 is "not approved".
  assert.match(await said(`<main><p>${'前'.repeat(100)}未承認${'後'.repeat(200)}</p></main>`, { text: '承認' }), /^…前{59}未承認後+…$/);
  assert.match(await said(`<main><p>${'前'.repeat(100)}${token}承認</p></main>`, { text: '承認' }), /^…承認$/);
  assert.equal(await said('<main><input type="submit" value="Send for approval"></main>', { text: 'approval' }), 'Send for approval');
  assert.equal(await said('<main><label>Password is set <input type="password" value="hunter2"><input data-sf-ui-password value="hunter2"></label></main>', { text: 'is set' }), 'Password is set');
  const read = require('../src/layer').read;
  for (const [i, box] of (await page.locator('input').all()).entries()) assert.equal((await box.evaluate(read, { covered: true, want: /hunter2/ })).said, undefined, `box ${i}`);
});

// No org: an SLDS assistive label (1x1, margin -1px) sits just outside its overflow:hidden box, as the App Launcher's
// search label does; it had nothing a stage could cut, so it stays shown as it was before the carousel rule.
test('waitFor still takes an assistive label at the edge of an overflow:hidden box as shown, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<main><div style="position:relative;overflow:hidden;width:300px">
    <label for="q" style="position:absolute;margin:-1px;border:0;padding:0;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap">Search apps and items...</label>
    <input id="q"></div></main>`);
  await act.waitFor(page.locator('body'), { text: 'Search apps and items...', timeout: 500 });
  // The App Launcher's own shape (measured on an org): the 1x1 label cuts its own text, whose line starts 1 px below it.
  await page.setContent(`<main><div style="overflow:auto;width:320px;height:330px"><div style="position:relative">
    <label for="q" style="position:absolute;margin:-1px;border:0;padding:0;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;font:12px/18px sans-serif">Search apps and items...</label>
    <input id="q"></div></div></main>`);
  await act.waitFor(page.locator('body'), { text: 'Search apps and items...', timeout: 500 });
});

// No org: the host is visible and the box around its slot is not, so its own text is not shown, covered or not.
test('waitFor does not take a component\'s own text in a hidden slot box as shown, no org', { timeout: 30_000 }, async (t) => {
  const page = await freshPage(t);
  const body = page.locator('body');
  const show = async (style, over = '', other = '', top = 0) => {
    await page.setContent(`<div style="position:relative;margin-top:${top}px"><x-f style="display:block;min-height:20px">Saved words here</x-f>${over}</div>`);
    await page.evaluate(([s, o]) => { document.querySelector('x-f').attachShadow({ mode: 'open' }).innerHTML = `${o}<div style="${s}"><slot></slot></div>`; }, [style, other]);
  };
  const code = (p) => p.then(() => null, (x) => x?.code ?? String(x));
  await show('');
  await act.waitFor(body, { text: 'Saved words here', timeout: 500 }); // control
  // Other text of the component, in view or below the fold, says nothing about the text that is waited for.
  for (const [style, over, other, top] of [['visibility:hidden', ''], ['visibility:hidden', '<i style="position:absolute;inset:0;background:#fff"></i>'], ['display:none', ''], ['visibility:hidden', '', '<h2>Head</h2>'], ['visibility:hidden', '', '<h2>Head</h2>', 3000]]) {
    await show(style, over, other, top);
    assert.equal(await code(act.waitFor(body, { text: 'Saved words here', timeout: 500 })), 'TIMEOUT', over);
    assert.equal((await act.waitFor(body, { text: 'Saved words here', gone: true, timeout: 500 })).cutShort, true, over);
  }
});

// No org: a text with nothing drawn (no size, or where no scroll reaches) has a box Playwright calls visible, but a user sees none.
test('waitFor does not take text with nothing drawn as shown, and takes it as gone, no org', { timeout: 90_000 }, async (t) => {
  const page = await localPage(t);
  const body = page.locator('body');
  const code = (p) => p.then(() => 'shown', (x) => x?.code ?? String(x));
  const look = async (html, { slot, before, doctype = '' } = {}) => {
    await page.setContent(`${doctype}<main>${html}</main>`);
    if (slot) await page.evaluate((s) => { document.querySelector('x-f').attachShadow({ mode: 'open' }).innerHTML = `<div style="${s}"><slot></slot></div>`; }, slot);
    if (before) await page.evaluate(before);
    return [await code(act.waitFor(body, { text: 'Saved words', timeout: 300 })), await code(act.waitFor(body, { text: 'Saved words', gone: true, timeout: 300 }))];
  };
  const p = (style) => `<p style="${style}">Saved words</p>`;
  for (const [what, html, opts] of [
    ['font size 0', p('font-size:0;line-height:20px')],
    ['font size 0 beside a drawn text', '<div style="font-size:0">Saved words <b style="font-size:12px">Other</b></div>'],
    ['font size 0 across elements', '<div style="font-size:0"><div style="line-height:9px">Saved</div><div style="line-height:9px">words</div></div>'],
    ['font size 0 in the box around a slot', '<x-f style="display:block;height:20px">Saved words</x-f>', { slot: 'font-size:0' }],
    ['a closed details', '<details><summary>More</summary>Saved words</details>'],
    ['a closed details, in an element', '<details><summary>More</summary><p>Saved words</p></details>'],
    ['a second summary of a closed details', '<details><summary>More</summary><summary>Saved words</summary></details>'],
    ['a second summary with no box', '<details><summary>More</summary><summary style="display:contents">Saved words</summary></details>'],
    ['a closed details with no box', '<details style="display:contents"><summary>More</summary>Saved words</details>'],
    ['the fallback of a canvas', '<canvas width="100" height="50">Saved words</canvas>'],
    ['content-visibility: hidden', p('content-visibility:hidden;height:20px')],
    ['left of the page', p('position:absolute;left:-9999px')],
    ['above the page', p('position:absolute;top:-9999px')],
    ['left of its scroller', `<div style="position:relative;overflow:auto;width:200px;height:50px">${p('position:absolute;left:-9999px')}</div>`],
    ['a closed drawer, fixed past the window', '<div style="position:fixed;right:0;top:0;width:200px;transform:translateX(100%)">Saved words</div><div style="width:4000px">wide</div>'],
  ]) await t.test(what, async () => assert.deepEqual(await look(html, opts), ['TIMEOUT', 'shown']));
  for (const [what, html, opts] of [
    ['one word of the text at font size 0', '<p><span style="font-size:0">Saved</span> words</p>'],
    ['the end of the text at font size 0', '<div>Saved <span style="font-size:0">words</span></div>'],
    ['a part of a word at font size 0, across elements', '<div style="font-size:0"><p style="line-height:9px">Saved</p>wor<b>ds</b></div>'],
    ['one word of the text in a collapsed box', '<div><div style="height:0;overflow:hidden">Saved</div>words</div>'],
    ['one word of the text under content-visibility: hidden', '<div>Saved <div style="content-visibility:hidden"><p>words</p></div></div>'],
    ['one word of the text left of the page', '<div>Saved <span style="position:absolute;left:-9999px">words</span></div>'],
    ['one word of the text in the hidden box around a slot', '<x-f>Saved</x-f>', { before: () => { document.querySelector('x-f').attachShadow({ mode: 'open' }).innerHTML = '<div style="content-visibility:hidden;height:9px"><slot></slot></div>words'; } }],
  ]) await t.test(what, async () => assert.deepEqual(await look(html, opts), ['TIMEOUT', 'shown']));
  // Controls: what a scroll reaches, a text box's or a list's own copy, and a 1x1 assistive box wherever it sits.
  const far = '<div style="height:4000px"></div>';
  for (const [what, html, opts] of [
    ['below the fold', far + p('')],
    ['an undrawn text beside all of it', '<div><i style="font-size:0">Saved</i> Saved words <i style="font-size:0">words</i></div>'],
    ['an open details', '<details open><summary>More</summary>Saved words</details>'],
    ['the summary of a closed details', '<details>More<summary>Saved <b>words</b></summary></details>'],
    ['a summary with no box, of a closed details', '<details><summary style="display:contents">Saved <b>words</b></summary>More</details>'],
    ['a second copy at font size 0', '<div>Saved words <i style="font-size:0">Saved words</i></div>'],
    ['at the end of an element taller than the window', `<div>x${far}Saved words</div>`],
    ['above a page scrolled down', p('') + far, { before: () => window.scrollTo(0, 2000) }],
    ['right of the window', p('position:absolute;left:4000px')],
    ['below the fold of a page that a modal locks', `<style>body{overflow:hidden}</style>${far}${p('')}`],
    ['body has the overflow that scrolls the page', `<style>body{overflow:auto;height:100%}</style>${far}${p('')}`],
    ...['html{height:100%;overflow-y:auto}', 'html{height:100%;overflow-y:scroll}', 'html,body{height:100%}body{overflow:auto}'].map((css) => [`below the fold of a page scrolled halfway, ${css}`,
      `<style>${css}</style><div style="height:1924px"></div>${p('')}<div style="height:1000px"></div>`, { doctype: '<!DOCTYPE html>', before: () => window.scrollTo(0, 1050) }]), // without a doctype html scrolls nothing
    ['body scrolls, not html', `<style>html{overflow:hidden;height:100%}body{overflow:auto;height:100%}</style>${far}${p('')}`],
    ['scrolled out above its scroller', `<div id="s" style="height:40px;overflow:auto">${p('')}${far}</div>`, { before: () => { document.getElementById('s').scrollTop = 900; } }],
    ['in a scroller below the fold', `${far}<div style="height:40px;overflow:auto">${far}${p('')}</div>`],
    ['left in a right-to-left scroller', '<div dir="rtl" style="width:300px;height:60px;overflow:auto"><div style="width:3000px"><span style="float:left">Saved words</span></div></div>'],
    ['left on a right-to-left page', `<script>document.documentElement.dir = 'rtl'</script>${p('position:absolute;left:-3000px')}`],
    ['above in a reversed scroller', `<div style="height:60px;overflow:auto;display:flex;flex-direction:column-reverse"><p>a</p><div style="height:900px;flex:none"></div>${p('')}</div>`],
    ['content-visibility: hidden on a span, which it does not hide', '<span style="content-visibility:hidden">Saved words</span>'],
    ['the same on a span round the text\'s own tag', '<p><span style="content-visibility:hidden">Saved <b>words</b></span></p>'],
    ['content-visibility: auto below the fold', `${far}<div style="content-visibility:auto">${p('')}</div>`],
    ['a text box', '<textarea>Saved words</textarea>'],
    ['an option of an open list', '<select size="3"><option>A<option>Saved words</select>'],
    ['a 1x1 assistive box off the page', '<span style="position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden">Saved words</span>'],
    ['a 1x1 assistive box at font size 0', '<span style="position:absolute;width:1px;height:1px;overflow:hidden;font-size:0">Saved words</span>'],
  ]) await t.test(what, async () => assert.deepEqual(await look(html, opts), ['shown', 'TIMEOUT']));
});

// No org: opacity is not read, in a slot or out of it, and hidden text beside a shown one does not hide it.
test('waitFor takes text at opacity 0, or beside hidden text, as shown, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const body = page.locator('body');
  const slot = (style) => `<div style="${style}"><slot></slot></div>`;
  for (const [what, html, shadow] of [
    ['plain', '<p style="opacity:0">Saved words</p>'],
    ['slotted', '<x-f>Saved words</x-f>', slot('opacity:0')],
    ['hidden from assistive tech, beside hidden text', '<p><i aria-hidden="true">Saved</i> <i aria-hidden="true">words</i><b style="visibility:hidden">more</b></p>'],
  ]) await t.test(what, async () => {
    await page.setContent(html);
    if (shadow) await page.evaluate((s) => { document.querySelector('x-f').attachShadow({ mode: 'open' }).innerHTML = s; }, shadow);
    await act.waitFor(body, { text: 'Saved words', timeout: 500 });
    await assert.rejects(act.waitFor(body, { text: 'Saved words', gone: true, timeout: 500 }), { code: 'TIMEOUT' });
  });
});

// No org: a gone wait's lost read is no sighting, so text collapsed on every read that returned is still no sighting.
test('a gone wait does not count a lost read as seeing the text, no org', { timeout: 30_000 }, async () => {
  let reads = 0;
  const lost = () => new Promise((_, no) => setTimeout(no, 20, Object.assign(new Error('Timeout'), { name: 'TimeoutError' })));
  const scope = { page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '', ...copiesOf({ count: async () => 1,
    nth: () => ({ evaluate: () => (reads++ === 0 ? lost() : Promise.resolve({ covered: [], checked: 0, clipped: true })) }) }) };
  const r = await act.waitFor(scope, { text: 'x', gone: true, timeout: 1_500 });
  assert.ok(reads > 1, `reads ${reads}`); // control: the first read was lost and later ones returned
  assert.equal(r.neverSeen, true);
});

// No org: a page busy with its own work answers no read of its text: the wait ends at its limit, and takes it as neither shown nor gone.
test('a wait whose reads of the page all time out ends at its time limit, no org', { timeout: 30_000 }, async () => {
  const late = () => new Promise((_, no) => setTimeout(no, 200, Object.assign(new Error('Timeout'), { name: 'TimeoutError' })));
  const scope = { page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '', ...copiesOf({ count: async () => 1 }), evaluate: late };
  for (const gone of [false, true]) {
    const t0 = Date.now();
    const code = await Promise.race([act.waitFor(scope, { text: 'x', gone, timeout: 300 }).then(() => 'passed', (e) => e.code), new Promise((ok) => { setTimeout(ok, 5_000, 'still reading').unref(); })]);
    assert.equal(code, 'TIMEOUT', `gone ${gone}`);
    assert.ok(Date.now() - t0 < 1_500, `took ${Date.now() - t0} ms`);
  }
});

// A page's own script can hold its thread, and then no read of it answers, the count and the snapshot included.
test('a wait on a blocked page ends at its time limit, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  const wait = async (ms, opts) => {
    await page.setContent('<main><p>Here</p></main>');
    await page.evaluate((time) => { setTimeout(() => { for (const t0 = Date.now(); Date.now() - t0 < time;); }, 10); }, ms);
    await new Promise((r) => { setTimeout(r, 50); });
    const t0 = Date.now();
    const e = await act.waitFor(page, { timeout: 1_000, ...opts }).then(() => assert.fail('passed'), (x) => x);
    return [e.code, e.evidence.snapshot, Date.now() - t0];
  };
  for (const opts of [{ text: 'Gone' }, { text: 'Here', gone: true }, { any: ['a', 'b', 'c', 'd', 'e'].map((text) => ({ text })) }]) {
    const [code, snapshot, took] = await wait(5_000, opts);
    assert.deepEqual([code, snapshot], ['TIMEOUT', ''], JSON.stringify(opts));
    assert.ok(took < 2_500, `${JSON.stringify(opts)} took ${took} ms`);
  }
  const [code, snapshot] = await wait(0, { text: 'Gone' });
  assert.deepEqual([code, snapshot], ['TIMEOUT', '- main:\n - paragraph: Here'], 'control: one that answers');
});

// No org: the second poll's first copy answers after the time limit, so the other two are not read.
test('a wait whose last poll is cut keeps what the polls before it saw, no org', { timeout: 30_000 }, async () => {
  const shut = { covered: [], checked: 0, drawn: true, clipped: true };
  const wait = async (whole, last = shut) => { // the first reads answer at once, those after them 200 ms later, with last
    let reads = 0;
    const evaluate = async () => { if ((reads += 1) <= whole) return shut; await new Promise((r) => { setTimeout(r, 200); }); return last; };
    const scope = { page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '', ...copiesOf({ count: async () => 3, nth: () => ({ evaluate }) }) };
    return act.waitFor(scope, { text: 'x', timeout: 250 }).then((r) => r.coverUnchecked, (e) => e.code);
  };
  assert.equal(await wait(3), 'TIMEOUT', 'every copy was hidden on the poll before, and one still is');
  assert.equal(await wait(0), true, 'control: no poll read them all');
  // A text hidden on an earlier poll can show by now.
  assert.equal(await wait(3, null), true, 'the last poll read no copy');
  assert.equal(await wait(4, { covered: [{ text: 'x', top: { tag: 'div' } }], checked: 1 }), true, 'it read one hidden, and one drawn under a layer');
});

// No org: one read of the text that a busy page answers too late is asked again, on the same poll.
test('a wait asks again when one read of the page times out, no org', { timeout: 30_000 }, async () => {
  let reads = 0;
  const stub = copiesOf({ count: async () => 1, nth: () => ({ evaluate: async () => ({ covered: [], checked: 1 }) }) });
  const scope = { page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '', ...stub,
    evaluate: async (...a) => { if ((reads += 1) === 1) throw Object.assign(new Error('Timeout'), { name: 'TimeoutError' }); return stub.evaluate(...a); } };
  assert.equal((await act.waitFor(scope, { text: 'x', timeout: 2_000 }))?.coverUnchecked, undefined);
  assert.equal(reads, 2);
});

// No org: a copy removed between the count and its read comes back detached, so it is no sighting either.
test('a gone wait does not count a copy removed mid-read as seeing the text, no org', { timeout: 30_000 }, async () => {
  let reads = 0;
  const scope = (detached) => ({ page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '', ...copiesOf({ count: async () => 1,
    nth: () => ({ evaluate: async () => (reads++ === 0 ? { covered: [], checked: 0, drawn: false, clipped: false, detached } : { covered: [], checked: 0, drawn: true, clipped: true }) }) }) });
  const r = await act.waitFor(scope(true), { text: 'x', gone: true, timeout: 1_500 });
  assert.ok(reads > 1, `reads ${reads}`); // control: the removed copy was read first, collapsed ones after
  assert.equal(r.neverSeen, true);
  reads = 0; // the same empty read from a copy still on the page (text under aria-hidden draws none) is a sighting
  assert.equal((await act.waitFor(scope(false), { text: 'x', gone: true, timeout: 1_500 })).neverSeen, undefined);
});

// No org: the mirror for a plain wait: a copy removed before its read is a lost read, not the text shown and clear.
test('a wait does not take a copy removed mid-read as shown, no org', { timeout: 30_000 }, async () => {
  let reads = 0;
  const scope = { page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '', ...copiesOf({ count: async () => 1,
    nth: () => ({ evaluate: async () => { reads++; return { covered: [], checked: 0, clipped: false, detached: true }; } }) }) };
  const r = await act.waitFor(scope, { text: 'x', timeout: 600 });
  assert.ok(reads > 1, `reads ${reads}`); // control: polled to the deadline, not passed on the first read
  assert.equal(r.coverUnchecked, true, 'still in the DOM by the count, never read: the pass says so');
});

// No org: Kanban Settings draws its selects empty and fills them a moment later.
test('fill waits for a native select to load its options, and names the ones it has', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent(`<select aria-label="Late"></select><select aria-label="Grows"><option>-- None --</option></select><select aria-label="Empty"></select>
    <script>const add = (n, ms, x) => setTimeout(() => document.querySelectorAll('select')[n].add(new Option(x)), ms);</script>`)}`);
  const at = (name, value, timeout) => act.fill(page, { role: 'combobox', name, value, timeout });
  await page.evaluate("add(1, 1000, 'Score')");
  await at('Grows', 'Score');
  await page.evaluate("add(0, 3000, '-- None --'); add(0, 3100, 'Score')");
  await at('Late', 'Score');
  assert.deepEqual(await page.locator('select').evaluateAll((els) => els.map((e) => e.value)), ['Score', 'Score', '']);
  const miss = (options) => (e) => e.code === 'VALUE_NOT_FOUND' && assert.deepEqual(e.evidence.options, options) === undefined;
  const start = Date.now();
  await assert.rejects(at('Grows', 'Size', 20_000), miss(['-- None --', 'Score']));
  assert.ok(Date.now() - start < 10_000, 'a wrong label does not cost the whole timeout');
  await assert.rejects(at('Empty', 'Size', 300), miss([]));
});

// No org: a List View Controls item that does nothing yet is aria-disabled, and a button a page has not enabled is disabled.
test('a click on a control that stays disabled is CONTROL_DISABLED, and one enabled in time is pressed', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent(`<div role="menu"><a role="menuitem" aria-disabled="true" href="javascript:void(0)">Reset Widths</a></div><fieldset disabled><button>Inside</button></fieldset>
    <button disabled onclick="this.textContent = 'Pressed'">Submit</button><button>Under</button><div style="position:fixed;inset:0 0 0 auto;width:0" id="cover"></div>`)}`);
  const off = (what) => (e) => e.code === 'CONTROL_DISABLED' && e.evidence.disabled === true && e.message.includes(`"${what}" is disabled, and stayed so for 0.5 s`);
  await assert.rejects(act.click(page, { role: 'menuitem', name: 'Reset Widths', timeout: 500 }), off('Reset Widths'));
  await assert.rejects(act.click(page, { name: 'Inside', timeout: 500 }), off('Inside'));
  let pressed = false;
  await assert.rejects(act.click(page, { text: 'Submit', timeout: 500, pressing: () => { pressed = true; } }), off('Submit'));
  assert.equal(pressed, false, 'nothing was pressed');
  await page.evaluate(() => { setTimeout(() => { document.querySelectorAll('button')[1].disabled = false; }, 1_500); });
  await act.click(page, { name: 'Submit', timeout: 10_000 });
  assert.equal(await page.getByRole('button', { name: 'Pressed' }).count(), 1);
  // A press that was sent, whose handler disables the button and ends past the time given, was one.
  await page.getByRole('button', { name: 'Pressed' }).evaluate((b) => { b.onclick = () => { b.disabled = true; for (const end = Date.now() + 1_800; Date.now() < end;); document.title = 'saved'; }; });
  await assert.rejects(act.click(page, { name: 'Pressed', timeout: 1_000 }), (e) => e.name === 'TimeoutError' && /performing click action/.test(e.message));
  assert.equal(await page.title(), 'saved');
  await page.evaluate(() => { document.getElementById('cover').style.width = '100%'; });
  await assert.rejects(act.click(page, { name: 'Under', timeout: 500 }), (e) => e.name === 'TimeoutError' && /intercepts pointer events/.test(e.message), 'control: a covered one is not disabled');
});

test('modal.find with no dialog names inModal only to a call that gave it, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<main>Page</main>');
  const said = (more) => modal.find({ page }, { timeout: 0, ...more }).then(() => 'found', (e) => e.message);
  assert.equal(await said(), 'NO_DIALOG: no dialog is open: open it first');
  assert.equal(await said({ inModal: true }), 'NO_DIALOG: no dialog is open: open it first, or look on the page without inModal');
});

// No org: a Close that leaves the page (a page's own error dialog, measured) takes the dialog and its document away.
test('modal.close of a dialog whose page navigates as it closes answers closed', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.context().addInitScript(() => { window.$A = { get: () => 'en_US' }; });
  await page.route('http://org.test/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/next') ? '<main>Next</main>'
    : `<div role="dialog" aria-label="Gone"><button onclick="${r.request().url().endsWith('/stays') ? '' : "location.href = '/next'"}">Close</button></div>` }));
  const close = async (at) => { await page.goto(`http://org.test${at}`); return modal.close(await modal.find({ page }, { timeout: 2_000 }), { timeout: 1_000 }); };
  assert.equal(await close('/leaves'), undefined);
  await page.getByText('Next').waitFor();
  await assert.rejects(close('/stays'), { name: 'TimeoutError' }, 'control: one that stays open is not closed');
});

// No org: a text that the click itself took away was there, though no poll of the wait after it could see it.
test('waitFor gone does not look on for a text the action before it took away', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent(`<main><p>Draft kept</p><p>Draft kept</p><p id="s">Still   here</p><p id="h" style="display:none">Hidden words</p><div id="n"></div><div style="height:0;overflow:hidden">Folded words</div><iframe srcdoc="<p>Framed words</p>"></iframe>
    <button onclick="document.querySelector('p').remove()">One</button><button onclick="for (const e of document.querySelectorAll('p, iframe')) e.remove(); n.remove()">All</button></main>
    <script>n.attachShadow({ mode: 'open' }).innerHTML = '<p>Shadow words</p>'</script>`)}`);
  await page.frameLocator('iframe').getByText('Framed words').waitFor();
  const gone = async (text) => (await act.waitFor(page, { text, gone: true, timeout: 1_000 })).cutShort;
  assert.equal(await gone('Hidden words'), true, 'control: no action yet');
  await act.click(page, { name: 'All' });
  for (const text of ['draft kept', 'Still here', 'Shadow words', 'Framed words']) assert.equal(await gone(text), undefined, text);
  for (const text of ['Hidden words', 'Folded words', 'Draft kpt']) assert.equal(await gone(text), true, text);
  await act.click(page, { name: 'One' }).catch(() => {}); // the next action: the page had none of them before it
  assert.equal(await gone('Still here'), true, 'gone since an earlier action');
});

test('waitFor gone looks on for a text that was only on the page before, or outside the part it reads', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  const html = `<main><p>Draft</p><c-one><p>Status: Draft</p></c-one><c-two></c-two><c-three></c-three><div role="dialog" aria-label="Edit"><p>Edit me</p></div><iframe srcdoc="<p>Framed words</p>"></iframe>
    <button onclick="for (const e of document.querySelectorAll('p')) e.remove(); document.querySelector('c-two').shadowRoot.innerHTML = ''; document.querySelector('c-three').outerHTML = '<c-three>New</c-three>'">Save</button></main>
    <script>document.querySelector('c-two').attachShadow({ mode: 'open' }).innerHTML = '<div><b>Shadow words</b></div>'; document.querySelector('c-three').innerHTML = 'Old three'</script>`;
  await page.route('http://org.test/**', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/b') ? '<main>Record B</main>' : html }));
  await page.goto('http://org.test/a');
  const gone = async (scope, text) => (await act.waitFor(scope, { text, gone: true, timeout: 1_000 })).cutShort;
  await act.click(page, { name: 'Save' });
  const [one, two, three, dialog] = ['c-one', 'c-two', 'c-three', '[role=dialog]'].map((x) => page.locator(x));
  for (const [scope, text] of [[page, 'Draft'], [one, 'Draft'], [two, 'Shadow words'], [three, 'Old three'], [dialog, 'Edit me']]) assert.equal(await gone(scope, text), undefined, `${text} left the part read`);
  for (const [scope, text] of [[two, 'Draft'], [dialog, 'Draft'], [one, 'Shadow words'], [page.frameLocator('iframe').locator('body'), 'Draft']]) assert.equal(await gone(scope, text), true, `${text} was elsewhere`);
  await page.goto('http://org.test/a');
  const found = await modal.find({ page }, { timeout: 2_000 });
  await page.getByRole('button').evaluate((b) => { b.addEventListener('click', () => document.querySelector('[role=dialog]').remove()); });
  await act.click(page, { name: 'Save' });
  assert.deepEqual([await gone(found, 'Edit me'), await gone(found, 'Shadow words')], [undefined, true], 'the dialog closed with its own text only');
  await page.goto('http://org.test/a');
  await act.armToasts(page);
  await page.title(); // the page has answered what it said
  await windows.visit({ page }, 'http://org.test/b');
  assert.equal(await gone(page, 'Draft'), true, 'only on the page before');
});

test('waitFor gone in a standard component does not look on for a text the action before it took away', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  for (const tag of ['lst-related-list', 'runtime_sales_path-assistant', 'c-one']) {
    await page.setContent(`<main><${tag}><p>Draft</p></${tag}><button onclick="document.querySelector('p').remove()">Save</button></main>`);
    await act.click(page, { name: 'Save' });
    const gone = async (text) => (await act.waitFor(page.locator(tag), { text, gone: true, timeout: 1_000 })).cutShort;
    assert.deepEqual([await gone('Draft'), await gone('Typo')], [undefined, true], tag);
  }
});

// No org: a card that opens a moment after the action is no absence, so a gone looks for a text that was not there for 3 s.
test('waitFor gone looks 3 s for a text that was not there, no org', { timeout: 90_000 }, async (t) => {
  const page = await localPage(t);
  // Card shows showMs after the page is set, and leaves at hideMs; undefined is never.
  const wait = async ({ showMs, hideMs, ...opts }) => {
    await page.setContent('<main><p id="p"></p><button onclick="this.remove()">Gone card</button></main>');
    act.forgetTexts(page); // a page of its own, on which no wait saw the card yet
    await page.evaluate(([show, hide]) => {
      if (show !== undefined) setTimeout(() => { document.getElementById('p').textContent = 'Late card'; }, show);
      if (hide !== undefined) setTimeout(() => { document.getElementById('p').textContent = ''; }, hide);
    }, [showMs, hideMs]);
    const from = Date.now();
    const r = await act.waitFor(page.locator('body'), opts).then((x) => x, (e) => { if (e.code !== 'TIMEOUT') throw e; return e; });
    return { code: r.code, neverSeen: r.neverSeen, cutShort: r.cutShort, index: r.matched?.index, ms: Date.now() - from };
  };
  const card = { text: 'Late card', gone: true };
  await t.test('one that shows after 1 s and stays fails it, alone and inside any', async () => {
    assert.equal((await wait({ showMs: 1_000, ...card, timeout: 4_000 })).code, 'TIMEOUT');
    assert.equal((await wait({ showMs: 1_000, any: [{ text: 'never there' }, card], timeout: 4_000 })).code, 'TIMEOUT');
  });
  await t.test('one that shows and leaves again passes once it has left', async () => {
    const r = await wait({ showMs: 700, hideMs: 1_500, ...card, timeout: 10_000 });
    assert.deepEqual([r.code, r.neverSeen, r.cutShort], [undefined, undefined, undefined]);
    assert.ok(r.ms >= 1_400 && r.ms < 2_900, `took ${r.ms} ms`);
  });
  await t.test('one that never shows passes after 3 s, also when that is the time limit', async () => {
    for (const timeout of [undefined, 3_000]) {
      const r = await wait({ ...card, ...(timeout && { timeout }) });
      assert.deepEqual([r.code, r.cutShort], [undefined, undefined], `limit ${timeout}`);
      assert.ok(r.ms >= 3_000 && r.ms < 6_000, `took ${r.ms} ms`);
    }
  });
  await t.test('a read that began before the 3 s were over does not end them', async () => {
    const from = Date.now();
    let slow = 0; // the one read that begins after 2.5 s, answers 1 s later, and is the last with no text
    const count = async () => { if (slow) return 1; if (Date.now() - from < 2_500) return 0; slow += 1; await new Promise((r) => { setTimeout(r, 1_000); }); return 0; };
    const scope = { page: () => ({ context: () => ({}), evaluate: async () => 1 }), ariaSnapshot: async () => '', ...copiesOf({ count, nth: () => ({ evaluate: async () => ({ covered: [], checked: 1 }) }) }) };
    await assert.rejects(act.waitFor(scope, { ...card, timeout: 4_000 }), { code: 'TIMEOUT' });
    assert.equal(slow, 1, 'control: the slow read ran');
  });
  await t.test('a shorter time limit says that it cut the look short, and 0 still checks once', async () => {
    for (const [timeout, most] of [[500, 2_000], [0, 1_500]]) {
      const r = await wait({ ...card, timeout });
      assert.deepEqual([r.code, r.cutShort], [undefined, true], `limit ${timeout}`);
      assert.ok(r.ms < most, `took ${r.ms} ms`);
    }
    const inAny = await wait({ any: [{ text: 'never there' }, card], timeout: 500 });
    assert.deepEqual([inAny.index, inAny.cutShort], [1, true]);
  });
  await t.test('another condition of any wins meanwhile', async () => {
    const r = await wait({ showMs: 1_000, any: [{ text: 'never there', gone: true }, { text: 'Late card' }], timeout: 10_000 });
    assert.deepEqual([r.index, r.cutShort], [1, undefined]);
    assert.ok(r.ms < 2_900, `took ${r.ms} ms`);
  });
  await t.test('a text that the last action took away passes at once, with no mark', async () => {
    await wait({ ...card, timeout: 0 });
    await act.click(page, { name: 'Gone card' });
    const from = Date.now();
    const r = await act.waitFor(page.locator('body'), { text: 'Gone card', gone: true });
    assert.deepEqual([r.neverSeen, r.cutShort], [undefined, undefined]);
    assert.ok(Date.now() - from < 2_500, `took ${Date.now() - from} ms`);
  });
});

// No org: "still here" after an action is proved only by a text that shows on for 3 s, so one that a slow page takes away fails.
test('waitFor stays holds only for a text that shows on for 3 s, no org', { timeout: 90_000 }, async (t) => {
  const page = await localPage(t);
  // Each step is [ms after the page is set, script]; b is the text's own box.
  const wait = async (steps, opts, html = '<main><div id="b"><p>On the board</p></div></main>') => {
    await page.setContent(html);
    await page.evaluate((all) => { for (const [ms, js] of all) setTimeout(() => { const b = document.getElementById('b'); eval(js); window.didAt = Date.now(); }, ms); }, steps);
    const from = Date.now();
    const r = await act.waitFor(page.locator('body'), { text: 'On the board', stays: true, ...opts }).then((x) => x, (e) => { if (!['TIMEOUT', 'TEXT_LEFT'].includes(e.code)) throw e; return e; });
    return { r, ms: Date.now() - from };
  };
  const took = (ms, least, most) => assert.ok(ms >= least && ms < most, `took ${ms} ms`);
  await t.test('one that leaves after 1 s fails, and the error says when', async () => {
    const { r, ms } = await wait([[1_000, 'b.remove()']]);
    const didAt = await page.evaluate(() => window.didAt);
    assert.equal(r.code, 'TEXT_LEFT');
    assert.match(r.message, /"On the board" showed, but left after \d+ ms/);
    assert.ok(Date.parse(r.evidence.left) >= didAt - 150 && Date.parse(r.evidence.left) < didAt + 600, JSON.stringify([didAt, r.evidence]));
    assert.equal(r.evidence.afterMs, Date.parse(r.evidence.left) - Date.parse(r.evidence.seen));
    took(ms, 900, 2_500);
    assert.equal((await act.waitFor(page, { text: 'On the board', gone: true, timeout: 0 })).neverSeen, undefined, 'a later gone knows it');
  });
  await t.test('one that stays passes after 3 s, also when the time limit is shorter or 0', async () => {
    for (const timeout of [undefined, 500, 0]) {
      const { r, ms } = await wait([], { timeout });
      assert.deepEqual([r.code, r.found, r.coverUnchecked], [undefined, 'On the board', undefined], `limit ${timeout}`);
      took(ms, 3_000, 5_000);
    }
  });
  await t.test('one that shows late is looked at for 3 s from then', async () => {
    const late = "b.innerHTML = '<p>On the board</p>'";
    const empty = '<main><div id="b"></div></main>';
    took((await wait([[1_000, late]], { timeout: 2_000 }, empty)).ms, 3_900, 6_000);
    assert.equal((await wait([[1_000, late], [3_500, 'b.remove()']], { timeout: 2_000 }, empty)).r.code, 'TEXT_LEFT');
  });
  await t.test('one that leaves and comes back, is hidden, or gets a longer text with exact, has left', async () => {
    assert.equal((await wait([[500, "b.style.display = 'none'"], [1_200, "b.style.display = ''"]])).r.code, 'TEXT_LEFT');
    assert.equal((await wait([[500, "b.style.cssText = 'height:0;overflow:hidden'"]])).r.code, 'TEXT_LEFT');
    const longer = [[500, "b.firstChild.textContent = 'Not On the board'"]];
    const { r } = await wait(longer, { exact: true });
    assert.deepEqual([r.code, r.evidence.exact], ['TEXT_LEFT', true]);
    assert.equal((await wait(longer)).r.found, 'Not On the board', 'control: without exact it is still there');
  });
  await t.test('one that a layer covers does not show on, and the error names the layer', async () => {
    const { r } = await wait([[700, "document.body.insertAdjacentHTML('beforeend', '<div role=\"dialog\" aria-label=\"Over\" style=\"position:fixed;inset:0;background:#fff\"></div>')"]]);
    assert.equal(r.code, 'TEXT_LEFT');
    assert.match(r.message, /showed, but div \(Over\) covered it after \d+ ms/);
    assert.equal(r.evidence.coveredBy.label, 'Over');
  });
  await t.test('one that never shows is a TIMEOUT at the time limit', async () => {
    const { r, ms } = await wait([], { text: 'never there', timeout: 500 });
    assert.equal(r.code, 'TIMEOUT');
    took(ms, 500, 2_000);
  });
  await t.test('one in a dialog is looked for in that dialog, also when another opens beside it', async () => {
    const box = (label, body) => `<div role="dialog" aria-label="${label}">${body}</div>`;
    const stays = async (js) => {
      await page.setContent(box('Form', 'On the board'));
      const m = await modal.find({ page }, { timeout: 2_000 });
      await page.evaluate((x) => { setTimeout(() => eval(x), 700); }, js);
      return act.waitFor(m, { text: 'On the board', stays: true }).then(() => 'held', (e) => e);
    };
    assert.equal(await stays(`document.body.insertAdjacentHTML('beforeend', '${box('Panel', 'Pick')}')`), 'held');
    const from = Date.now();
    const closed = await stays("document.querySelector('[role=dialog]').outerHTML = '<main>Back on the page</main>'");
    assert.equal(closed.code, 'TEXT_LEFT', 'its dialog closes');
    assert.match(closed.evidence.snapshot, /Back on the page/, 'the page, as the dialog is gone');
    took(Date.now() - from, 700, 3_000);
  });
  await t.test('it goes with one text only', async () => {
    for (const args of [{ text: 'x', gone: true }, { any: [{ text: 'x' }] }]) await assert.rejects(act.waitFor(page, { ...args, stays: true, timeout: 0 }), { code: 'BAD_ARGS', message: /stays is for one text that shows/ });
  });
});

// No org, no browser: count and doc give, per poll of the text, its copies and the document that each count ran in.
test('waitFor stays takes one poll without the text for no leaving, nor one it cannot tell, no org', { timeout: 60_000 }, async () => {
  const wait = async ({ count = () => 1, doc = () => 1, read = () => ({ covered: [], checked: 1 }) }) => {
    let [poll, reads] = [0, 0];
    const scope = { page: () => ({ context: () => ({}), url: () => 'http://org.test/', evaluate: async () => doc((reads += 1)) }), ariaSnapshot: async () => '',
      ...copiesOf({ count: async () => count((poll += 1)), nth: () => ({ evaluate: async () => read(poll) }) }) };
    const from = Date.now();
    const r = await act.waitFor(scope, { text: 'x', stays: true, timeout: 500 }).then((x) => x.coverUnchecked ?? 'held', (e) => e.code);
    return [r, Date.now() - from];
  };
  const layer = { covered: [{ text: 'x', top: { tag: 'div' } }], checked: 1 };
  const shown = { covered: [], checked: 1 };
  const but = (...lost) => (n) => Number(!lost.includes(n)); // one copy on every poll but these
  let slow = 0;
  const t0 = Date.now();
  await Promise.all([
    ['each second poll lost', { count: (n) => n % 2 }, 'held'],
    ['two in a row', { count: but(3, 4) }, 'TEXT_LEFT'],
    // The document is read before each count, and again after a 0.
    ['two 0s counted across a swap, then one', { count: but(3, 4, 5), doc: (n) => Math.min(n, 6) }, 'held'],
    ['one 0 counted across a swap, then two', { count: but(3, 4, 5), doc: (n) => Math.min(n, 4) }, 'TEXT_LEFT'],
    ['no document answered', { count: but(3, 4), doc: () => null }, 'held'],
    ['covered once, then a read that was lost', { read: (n) => (n === 3 ? layer : n === 4 ? null : shown) }, 'held'],
    ['a 0 counted across a swap, then covered twice', { count: but(3), doc: (n) => n, read: (n) => ([4, 5].includes(n) ? layer : shown) }, 'TEXT_LEFT'],
    ['lost, then in the page with its cover unread, then lost', { count: but(3, 5), read: (n) => (n === 4 ? null : shown) }, 'held'],
    ['no cover read until the time limit, then each one', { read: () => (Date.now() - t0 < 700 ? null : shown) }, 'held', 3_000],
    ['covered twice', { read: (n) => ([3, 4].includes(n) ? layer : shown) }, 'TEXT_LEFT'],
    // A cover that no read reaches is said, as on a wait without stays, and looked for until 6 s.
    ['no cover read at all', { read: () => null }, true, 5_900],
    ['no cover read after the first', { read: (n) => (n > 1 ? null : shown) }, true, 5_900],
    ['a page that stops answering', { count: (n) => (n < 3 ? 1 : new Promise(() => {})) }, 'TIMEOUT', 5_900],
    ['once without it, then no answer', { count: (n) => (n < 3 ? 1 : n === 3 ? 0 : new Promise(() => {})) }, 'TIMEOUT', 5_900],
    ['no cover read, then no answer', { count: (n) => (n < 3 ? 1 : new Promise(() => {})), read: (n) => (n > 1 ? null : shown) }, 'TIMEOUT', 5_900],
    ['no cover read, no answer at the time limit, then none', { count: (n) => (n === 1 ? 1 : n === 2 ? new Promise(() => {}) : 0), read: () => null }, 'TEXT_LEFT'],
    ['a read that began before the 3 s were over, then none', { count: async () => { if (slow) return 0; if (Date.now() - t0 < 2_500) return 1; slow += 1; await new Promise((r) => { setTimeout(r, 1_000); }); return 1; } }, 'TEXT_LEFT', 3_000],
  ].map(async ([name, page, want, least = 0]) => {
    const [r, ms] = await wait(page);
    assert.equal(r, want, name);
    assert.ok(ms >= least && ms < 8_000, `${name}: took ${ms} ms`);
  }));
  assert.equal(slow, 1, 'control: the slow read ran');
});

// No org, no browser: the text shows from the first count to lastMs after it; a count answers takes(ms) later.
test('waitFor stays asks once more when the 3 s are over, and that look decides, no org', { timeout: 30_000 }, async () => {
  const wait = async (lastMs, takes) => {
    let from;
    const count = async () => { from ??= Date.now(); const ms = Date.now() - from; await new Promise((r) => { setTimeout(r, takes(ms)); }); return Number(ms < lastMs); };
    const scope = { page: () => ({ context: () => ({}), url: () => 'http://org.test/', evaluate: async () => 1 }), ariaSnapshot: async () => '', ...copiesOf({ count, nth: () => ({ evaluate: async () => ({ covered: [], checked: 1 }) }) }) };
    return act.waitFor(scope, { text: 'x', stays: true }).then(() => 'held', (e) => e);
  };
  // Seen at 150 ms, so the 3 s are over at 3,150 ms; a look each 250 ms alone would miss that moment.
  const [late, slow] = await Promise.all([wait(3_210, () => 150), wait(3_300, (ms) => (ms > 2_700 && ms < 3_300 ? 1_000 : 0))]);
  assert.equal(late, 'held', `it left after the 3 s: ${late.message}`);
  assert.deepEqual([slow.code, slow.evidence?.afterMs, Date.parse(slow.evidence?.left) - Date.parse(slow.evidence?.seen)], ['TEXT_LEFT', 3_000, 3_000], 'a look that began too early tells nothing of the end');
});

test('waitFor stays fails for a text that shows on, but on another page, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('http://org.test/**', (r) => r.fulfill({ contentType: 'text/html', body: '<main><p>On the board</p></main>' }));
  const at = (id, tail = 'view') => `http://org.test/lightning/r/Account/${id}/${tail}`;
  const [one, two] = ['001000000000001AAA', '001000000000002AAA'];
  const stays = async (start, js, on = page) => {
    await on.goto(start);
    await on.evaluate((x) => { setTimeout(() => eval(x), 700); }, js);
    return act.waitFor(on, { text: 'On the board', stays: true }).then(() => 'held', (e) => e);
  };
  for (const [start, js, to] of [[at(one), `history.pushState(null, '', '${at(two)}')`, at(two)], [at(one), `location.href = '${at(two)}'`, at(two)], ['http://org.test/lightning/n/One', "history.pushState(null, '', '/lightning/n/Two')", 'http://org.test/lightning/n/Two']]) {
    const e = await stays(start, js);
    assert.deepEqual([e.code, e.evidence?.movedTo], ['TEXT_LEFT', to], js);
    assert.ok(e.message.includes(`showed, but the page moved to ${to} after `) && e.evidence.afterMs >= 300 && e.evidence.afterMs < 2_000, e.message);
  }
  assert.equal(await stays(at(one), 'location.reload()'), 'held', 'the same page again');
  assert.equal(await stays(at(one, 'edit'), `history.pushState(null, '', '${at(one)}')`), 'held', 'its edit dialog closed');
  // Each on a page of its own, all at once: an address that Lightning writes anew, or a dialog that closes, is the same page.
  await page.context().route('http://org.test/**', (r) => r.fulfill({ contentType: 'text/html', body: '<main><p>On the board</p></main>' }));
  const over = (path, back) => `${path}?count=1&backgroundContext=${encodeURIComponent(back)}`;
  const [list, record] = ['/lightning/o/Account/list', `/lightning/r/Account/${one}/view`];
  const moved = await Promise.all([
    ['/lightning/o/Account/home', `${list}?filterName=__Recent`, 'held'],
    [list, `${list}?filterName=__Recent`, 'held'],
    [`${list}?filterName=AllAccounts`, `${list}?filterName=00B000000000001AAA`, 'held'],
    ['/lightning/n/standard-Account', '/lightning/o/Account/home', 'held'],
    ['/lightning/o/Account/new', list, 'held'],
    [over('/lightning/o/Contact/new', record), record, 'held'],
    [over('/lightning/o/Contact/new', `${list}?filterName=__Recent`), list, 'held'],
    [over(`/lightning/r/Account/${one}/edit`, list), list, 'held'],
    [`/lightning/r/Account/${one}/clone?count=1`, record, 'held'],
    [over('/lightning/o/Contact/new', '/lightning/n/One?c__tab=1'), '/lightning/n/One', 'held'],
    [over('/lightning/o/Contact/new', record), `/lightning/r/Account/${two}/view`],
    [list, '/lightning/o/Contact/list'],
    [`${list}?filterName=All`, `${list}?filterName=Mine`],
    [record, `/lightning/r/Account/${one}/related/Contacts/view`],
    [list, record],
    ['/lightning/cmp/c__One', '/lightning/cmp/c__Two'],
    ['/lightning/setup/SetupOneHome/home', '/lightning/setup/ManageUsers/home'],
  ].map(async ([from, to, held]) => {
    const on = await page.context().newPage();
    const r = await stays(`http://org.test${from}`, `history.pushState(null, '', '${to}')`, on);
    return [from, to, r.code ?? r, held ?? 'TEXT_LEFT'];
  }));
  assert.deepEqual(moved.filter(([, , got, want]) => got !== want), []);
});

// No org: gone keeps its pass for text that never showed, and says so with neverSeen; text that left has none.
test('waitFor gone marks neverSeen when the text was at no time on the page, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<main><p>Loading</p></main>');
  assert.equal((await act.waitFor(page.locator('body'), { text: 'Saving', gone: true, timeout: 1_000 })).neverSeen, true);
  assert.equal((await act.waitFor(page.locator('body'), { any: [{ toast: 'x' }, { text: 'Saving', gone: true }], timeout: 1_000 })).neverSeen, true);
  await page.evaluate(() => setTimeout(() => document.querySelector('p').remove(), 300));
  const left = await act.waitFor(page.locator('body'), { text: 'Loading', gone: true, timeout: 2_000 });
  assert.equal(left.neverSeen, undefined, 'the text was there, then left');
  assert.equal((await act.waitFor(page.locator('body'), { text: 'Gone already', timeout: 0 }).then(() => null, (x) => x))?.code, 'TIMEOUT'); // control: a plain wait is unchanged
  // Shown and gone agree on text a collapsed box cuts to nothing: it is gone, and no user saw it, so neverSeen.
  await page.setContent('<main><div id="acc" style="overflow:hidden"><p>Details</p></div></main>');
  await page.evaluate(() => setTimeout(() => { document.getElementById('acc').style.height = '0'; }, 300));
  const shut = await act.waitFor(page.locator('body'), { text: 'Details', gone: true, timeout: 2_000 });
  assert.equal(shut.neverSeen, undefined, 'it showed, then the box collapsed');
  assert.equal((await act.waitFor(page.locator('body'), { text: 'Details', gone: true, timeout: 1_000 })).cutShort, true);
  await page.setContent(`<main><div style="height:0;overflow:hidden">${'<p>Row</p>'.repeat(10)}</div><p>Row</p></main>`);
  assert.equal((await act.waitFor(page.locator('body'), { text: 'Row', gone: true, timeout: 1_000 }).then(() => null, (x) => x))?.code, 'TIMEOUT', 'an 11th copy shows');
  // Eleven copies all collapsed, one removed later: the 11th was never read, so it is no sighting either.
  await page.setContent(`<main><div id="c" style="height:0;overflow:hidden">${'<p>Row</p>'.repeat(11)}</div></main>`);
  await page.evaluate(() => setTimeout(() => document.querySelector('#c p').remove(), 600));
  assert.equal((await act.waitFor(page.locator('body'), { text: 'Row', gone: true, timeout: 3_000 })).neverSeen, true);
});

// No org, the delta-B's row 18: a miss by a pattern name (sf_list mass's "Show N more actions") keeps that pattern in
// its evidence as text, where JSON would make a RegExp {}.
test('a click missed by a pattern name keeps the pattern in its evidence, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<main><button>Edit</button></main>');
  const miss = await act.click(page, { name: /^Show (\d+ )?more actions$/, timeout: 500 }).then(() => null, (x) => x);
  assert.equal(miss?.code, 'NOT_FOUND', String(miss));
  assert.equal(JSON.parse(JSON.stringify(miss.evidence)).name, '/^Show (\\d+ )?more actions$/');
});

// No org, no browser: a page that is only its toast list, as recordToasts keeps it.
async function toastPage(...raised) {
  const context = { exposeFunction: async (n, fn) => { context.raise = fn; }, addInitScript: async () => {} };
  await act.recordToasts(context);
  raised.forEach((x) => context.raise(x));
  return { context: () => context, ariaSnapshot: async () => 'page' };
}
// No org: a mistyped text is one that the session read nowhere, so a gone of it says neverSeen, and a gone of any text that it read does not.
test('waitFor gone says neverSeen only for a text that the session has not read, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  const mark = async (text, { on = page, ...more } = {}) => { const r = await act.waitFor(on, { text, gone: true, timeout: 0, ...more }); return r.neverSeen ?? r.neverSeenSince; };
  await page.setContent(`<main><p>Not Approved</p><p>Draft</p><iframe srcdoc="<p>Framed words</p>"></iframe><input aria-label="Pass" type="password" value="hunter2">
    <button onclick="for (const e of document.querySelectorAll('p, iframe')) e.remove(); document.querySelector('input').type = 'text'">Save</button><button>Next</button></main>`);
  await page.frameLocator('iframe').getByText('Framed words').waitFor();
  assert.equal(await mark('Drfat'), true, 'control: nothing read yet');
  await act.click(page, { name: 'Save' });
  await act.click(page, { name: 'Next' });
  await page.setContent('<main>Another page</main>');
  act.forgetTexts(page);
  for (const text of ['Draft', 'Framed words', 'Approved']) assert.equal(await mark(text), undefined, `${text}: before an earlier action, on a page that is gone`);
  for (const text of ['Drfat', 'hunter2']) assert.equal(await mark(text), true, text);
  assert.deepEqual([await mark('Not Approved', { exact: true }), await mark('Approved', { exact: true })], [undefined, true], 'exact is the whole line');
  const inAny = async (text) => (await act.waitFor(page, { any: [{ text: 'Nowhere' }, { text, gone: true }], timeout: 0 })).neverSeen;
  assert.deepEqual([await inAny('Draft'), await inAny('Drfat')], [undefined, true]);
  await t.test('a page that a look left to open a record is read first', async () => {
    await page.route('http://org.test/**', (r) => r.fulfill({ contentType: 'text/html', body: `<main>Record ${r.request().url().slice(-1)}</main>` }));
    await page.goto('http://org.test/a');
    await windows.visit({ page }, 'http://org.test/b');
    assert.deepEqual([await mark('Record a'), await mark('Recrod a')], [undefined, true]);
  });
  await t.test('each open window is read before the others close, not only the one in front', async () => {
    const over = await page.context().newPage();
    await page.setContent('<main>Draft 42</main>');
    await over.setContent('<main>Popup 42</main>');
    const s = { page: over, windows: [page, over], context: page.context(), arriving: [], left: [] };
    await windows.home(s);
    assert.deepEqual([s.page === page, over.isClosed()], [true, true], 'control');
    await page.setContent('<main>Next</main>');
    assert.deepEqual([await mark('Draft 42'), await mark('Popup 42'), await mark('Darft 42')], [undefined, undefined, true]);
  });
  await t.test('a page that does not answer holds that read for 500 ms at most', async () => {
    const busy = await page.context().newPage();
    const held = busy.evaluate(() => { for (const t0 = Date.now(); Date.now() - t0 < 2_000;); });
    const from = Date.now();
    await windows.home({ page: busy });
    const ms = Date.now() - from;
    assert.ok(ms >= 400 && ms < 1_200, `${ms} ms`);
    await held;
  });
  await t.test('it waits for a page text that is still being read, in any window', async () => {
    const busy = await page.context().newPage();
    await busy.setContent('<main>Slow words</main>');
    const held = busy.evaluate(() => { for (const t0 = Date.now(); Date.now() - t0 < 1_500;); });
    await act.armToasts(busy);
    await act.armToasts(page);
    assert.equal(await mark('Slow words'), undefined);
    await held;
  });
  await t.test('another session has read nothing', async () => {
    const on = await localPage(t, page.context().browser());
    assert.equal(await mark('Draft', { on }), true);
  });
});

// No org: a wait on a part of the page does not read the rest, so the page is read once more before it says neverSeen.
test('a gone of a text that the page shows outside the part it reads is not neverSeen, no org', { timeout: 60_000 }, async (t) => {
  const browser = (await localPage(t)).context().browser();
  const wait = (page, opts) => act.waitFor(page.locator('c-card'), { timeout: 0, ...opts });
  const open = async (html) => { // a session of its own, which has read nothing
    const page = await localPage(t, browser);
    await page.setContent(html);
    if (html.includes('iframe')) await page.frameLocator('iframe').getByText('Framed words').waitFor();
    return page;
  };
  const mark = async (html, text, more) => (await wait(await open(html), { text, gone: true, ...more })).neverSeen;
  const html = '<c-card>Card</c-card><p>Side words</p><p style="display:none">Hidden words</p><iframe srcdoc="<p>Framed words</p>"></iframe>';
  for (const [text, never, more] of [['Side wrods', true], ['Hidden words', true], ['Side words'], ['Framed words'], ['Side words', undefined, { exact: true }], ['Side', true, { exact: true }]]) {
    assert.equal(await mark(html, text, more), never, `${text} ${JSON.stringify(more)}`);
  }
  const { matched } = await wait(await open(html), { any: [{ text: 'Nowhere' }, { text: 'Side words', gone: true }] });
  assert.deepEqual([matched.index, matched.neverSeen], [1, undefined]);
  // A copy that the wait found in its part and judged cut off is in the page's text too, and shows nowhere.
  const shut = '<c-card>Card<div style="height:0;overflow:hidden"><p>Details</p><p>Details Details</p></div></c-card>';
  for (const more of [{}, { exact: true }]) {
    assert.equal(await mark(`${shut}<p>Other</p>`, 'Details', more), true, `only cut off ${JSON.stringify(more)}`);
    assert.equal(await mark(`${shut}<p>Details</p>`, 'Details', more), undefined, `cut off in the part, shown outside it ${JSON.stringify(more)}`);
  }
  const page = await open(html);
  const gone = async (text) => (await wait(page, { text, gone: true })).neverSeen;
  assert.equal(await gone('Side words'), undefined);
  await page.setContent('<c-card>Card</c-card>');
  assert.deepEqual([await gone('Side words'), await gone('Side wrods')], [undefined, true], 'what that read found is read, also when it has left');
});

// No org, no browser: the one frame of the page answers each read of its text with said().
test('the page is read once more only for a neverSeen, and one that does not answer keeps it, no org', { timeout: 30_000 }, async () => {
  const wait = async (said, text) => {
    const context = (await toastPage({ title: 'Saved' })).context();
    let reads = 0;
    const frame = { evaluate: () => { reads += 1; return said(); } };
    const r = await act.waitFor({ page: () => ({ context: () => context, frames: () => [frame], evaluate: async () => 1 }), ariaSnapshot: async () => '', ...copiesOf({ count: async () => 0 }) }, { text, gone: true, timeout: 0 });
    return [r.neverSeen, reads];
  };
  assert.deepEqual(await wait(async () => ({ body: 'Side words' }), 'Saved'), [undefined, 0], 'a toast said it: no read');
  assert.deepEqual(await wait(async () => ({ body: 'Side words' }), 'Side words'), [undefined, 1]);
  assert.deepEqual(await wait(() => new Promise(() => {}), 'Side words'), [true, 1], 'no answer');
});

// No org, no browser: r is what the cover read of the one copy answers, null when it was lost; none is a text that is not on the page.
test('a text that a wait saw, or a toast said, is not neverSeen later, no org', { timeout: 30_000 }, async () => {
  const wait = (context, r, opts) => act.waitFor({ page: () => ({ context: () => context, evaluate: async () => 1 }), ariaSnapshot: async () => '',
    ...copiesOf({ count: async () => Number(r !== undefined), nth: () => ({ evaluate: async () => r }) }) }, { timeout: 0, ...opts }).then((x) => x, (e) => e);
  const [text, said] = ['Loading', 'Loading 3 rows'];
  const top = { tag: 'div' };
  for (const [name, r, opts, words, code] of [
    ['a gone that ran out', { covered: [], checked: 1, said }, { gone: true }, [text, '3 rows'], 'TIMEOUT'],
    ['a wait that passed', { covered: [], checked: 1, said }, {}, [text, '3 rows']],
    ['a covered text', { covered: [{ text, top }], checked: 1, said }, {}, [text, '3 rows'], 'TEXT_COVERED'],
    ['a read that names no text', { covered: [], checked: 1 }, {}, [text]],
    ['a cover that no read reached', null, {}, [text]],
  ]) {
    const { context } = await toastPage().then((p) => ({ context: p.context() }));
    assert.equal((await wait(context, undefined, { text, gone: true })).neverSeen, true, `${name}: control, before it`);
    assert.equal((await wait(context, r, { text, ...opts })).code, code, name);
    for (const x of words) assert.equal((await wait(context, undefined, { text: x, gone: true })).neverSeen, undefined, `${name}: ${x}`);
    assert.equal((await wait(context, undefined, { text: 'Loadign', gone: true })).neverSeen, true, `${name}: a mistyped one`);
  }
  const cut = (await toastPage()).context();
  await wait(cut, { covered: [], checked: 0, clipped: true }, { text });
  assert.equal((await wait(cut, undefined, { text, gone: true })).neverSeen, true, 'a text cut off was not seen');
  const toasts = (await toastPage({ type: 'success', title: 'Saved', message: 'Case 12 is open' })).context();
  for (const [x, never] of [['Saved', undefined], ['Case 12', undefined], ['Case 13', true]]) assert.equal((await wait(toasts, undefined, { text: x, gone: true })).neverSeen, never, x);
});

// No org, no browser: 2,000,000 characters are kept, here in toasts of 700,000.
test('once text was dropped, a gone says since when the session has not read its text, no org', { timeout: 30_000 }, async () => {
  const context = (await toastPage()).context();
  const say = async (word) => { const at = [Date.now()]; context.raise({ title: `${word} ${'-'.repeat(700_000)}` }); at.push(Date.now()); await new Promise((r) => { setTimeout(r, 20); }); return at; };
  const mark = async (text) => { const { neverSeen, neverSeenSince: since } = await act.waitFor({ page: () => ({ context: () => context, evaluate: async () => 1 }), ariaSnapshot: async () => '', ...copiesOf({ count: async () => 0 }) }, { text, gone: true, timeout: 0 }); return neverSeen ?? (since && Date.parse(since)); };
  await say('Alpha');
  const beta = await say('Beta');
  for (let i = 0; i < 3; i += 1) await say('Alpha'); // read again: kept once, and now later than Beta
  assert.deepEqual([await mark('Alpha'), await mark('Beta'), await mark('Typo')], [undefined, undefined, true], 'control: nothing dropped yet');
  const alpha = await say('Alpha');
  const near = (got, [from, to]) => assert.ok(got >= from && got <= to, `${got}, not ${from} to ${to}`);
  await say('Gamma');
  assert.deepEqual([await mark('Alpha'), await mark('Gamma')], [undefined, undefined]);
  for (const text of ['Beta', 'Typo']) near(await mark(text), beta);
  await say('Delta');
  assert.deepEqual([await mark('Gamma'), await mark('Delta')], [undefined, undefined]);
  for (const text of ['Alpha', 'Beta']) near(await mark(text), alpha);
});

test('a toast condition with a type holds only on a toast of that type, no org', async () => {
  const page = await toastPage({ type: 'error', title: 'Error', message: 'Account could not be saved' });
  const wait = (c) => act.waitFor(page, { any: [c], timeout: 0 }).then((r) => r.matched, (e) => `${e.code}: ${e.message}`);
  assert.match(await wait({ toast: 'saved', type: 'success' }), /^TIMEOUT: .*none of a toast with "saved" of type success/);
  assert.deepEqual(await wait({ toast: 'saved', type: 'error' }), { index: 0, toast: 'saved', type: 'error' });
  assert.deepEqual(await wait({ toast: 'saved' }), { index: 0, toast: 'saved', type: 'error' }, 'control: with no type the text alone holds, and matched says what it met');
  const both = await toastPage({ type: 'error', title: 'Not saved' }, { type: 'success', title: 'Saved' });
  assert.equal((await act.waitFor(both, { any: [{ toast: 'saved' }], timeout: 0 })).matched.type, 'success', 'an error toast beside one that is not does not name the type');
});

test('an empty text or toast, or a type with no toast, is BAD_ARGS, no org', async () => {
  const page = await toastPage({ type: 'success', title: 'Saved' });
  const code = (args) => act.waitFor(page, { ...args, timeout: 0 }).then(() => 'held', (e) => e.code);
  for (const args of [{ text: '' }, { text: ' \n' }, { any: [{ toast: '' }] }, { any: [{ toast: ' ' }] }, { any: [{ toast: 'Saved' }, { text: '' }] }, { any: [{ toast: 'Saved' }, { text: 'x', type: 'error' }] }]) {
    assert.equal(await code(args), 'BAD_ARGS', JSON.stringify(args));
  }
  assert.equal(await code({ any: [{ toast: 'Saved' }] }), 'held', 'control');
});

// An LWC ShowToastEvent with messageData never reaches the window as force:showToast: Lightning renders the toast
// itself, so the recorder reads it off the page. A plain one still comes once, from its force:showToast.
test('toasts records an LWC toast that carries messageData', { skip, timeout: 180_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const tab = await nav.openTab(s, 'SFUIC Panel').catch((e) => { if (e.code === 'TAB_UNAVAILABLE') return null; throw e; });
  if (!tab) return t.skip('the org has no test/fixture-components tab SFUIC Panel');
  const seen = async () => (await act.toasts(s.page, { timeout: 4_000 })).map(({ type, title, message }) => ({ type, title, message }));
  await act.click(tab.main, { name: 'Toast with link' });
  const r = await act.waitFor(tab.main, { any: [{ toast: 'link' }, { text: 'SFUIC link toast' }], timeout: 4_000 });
  assert.equal(r.matched.index, 0, JSON.stringify(r));
  assert.deepEqual(await seen(), [{ type: 'success', title: 'SFUIC link toast', message: 'Open SFUIC Shapes' }]);
  await act.click(tab.main, { name: 'Toast success' });
  await new Promise((done) => setTimeout(done, 2_000)); // a second copy, read off the page, would come after the event
  assert.deepEqual(await seen(), [{ type: 'success', title: 'SFUIC success toast', message: 'A success toast' }]);
});

// No org: the same two shapes on a local page, the toast markup as Lightning renders it.
test('toasts reads a rendered toast that no force:showToast announced, once, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent('<main><c-panel></c-panel></main>')}`);
  const raise = (title, event) => page.evaluate(([x, e]) => {
    document.querySelector('c-panel').dispatchEvent(new CustomEvent('lightning__showtoast', { detail: { label: x }, bubbles: true, composed: true }));
    if (e) window.dispatchEvent(new CustomEvent('force:showToast', { detail: { data: { type: 'info', title: x, message: 'From the event' } } }));
    setTimeout(() => document.body.insertAdjacentHTML('beforeend', `<div data-key="success" class="forceToastMessage"><div class="toastTitle">${x}</div>
      <span class="toastMessage">Open <a href="#"><div>SFUIC  Shapes</div></a></span></div>`), 300);
  }, [title, event]);
  await act.armToasts(page);
  await raise('Linked', false);
  assert.deepEqual((await act.toasts(page, { timeout: 2_000 })).map(({ type, title, message }) => ({ type, title, message })),
    [{ type: 'success', title: 'Linked', message: 'Open SFUIC Shapes' }]);
  await act.armToasts(page);
  await raise('Plain', true);
  await new Promise((done) => setTimeout(done, 1_000));
  assert.deepEqual((await act.toasts(page)).map(({ type, title, message }) => ({ type, title, message })),
    [{ type: 'info', title: 'Plain', message: 'From the event' }]);
});

// F-cascade-34: the favorites star's toast is a template whose last entry has no label; it read "...  undefined".
test('toasts records the favorites star toast as the page shows it', { skip, timeout: 180_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const Name = `BREAK fix favorite ${stamp()}`;
  await nav.openRecord(s, await probe(s, t, { Name }));
  await act.click(s.page.locator('body'), { name: 'Add favorite' });
  try {
    const seen = await act.toasts(s.page);
    assert.deepEqual(seen.map((x) => x.message), [`"${Name}" was added to your favorites.`], JSON.stringify(seen));
  } finally {
    await act.click(s.page.locator('body'), { name: 'Remove favorite' });
  }
});

// No org, F-cascade-34: a template entry with no label, or no entry at all, fills as nothing, not "undefined".
test('toasts fills a template entry with no label as nothing, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent('<main></main>')}`);
  const raise = (messageTemplate, messageTemplateData) => page.evaluate(([m, d]) => window.dispatchEvent(new CustomEvent('force:showToast',
    { detail: { type: 'success', messageTemplate: m, messageTemplateData: d } })), [messageTemplate, messageTemplateData]);
  await act.armToasts(page);
  await raise('"{0}" was added to your favorites.  {1}', [{ label: 'Alpha' }, { url: '/x' }]);
  await raise('"{0}" was added to your favorites.  {1}', ['Beta']);
  await raise('{0} of {1} saved', [2, { label: 'three' }]);
  assert.deepEqual((await act.toasts(page)).map((x) => x.message),
    ['"Alpha" was added to your favorites.', '"Beta" was added to your favorites.', '2 of three saved']);
});

// A lightning/toast toast fires no force:showToast and no .forceToastMessage: it renders as a lightning-toast inside
// lightning-toastContainer's shadow, so the recorder reads it there. A sticky one still on screen is not read again.
test('toasts records a toast shown with the lightning/toast module', { skip, timeout: 180_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const tab = await nav.openTab(s, 'SfUiC_Modules').catch((e) => { if (e.code === 'TAB_UNAVAILABLE') return null; throw e; });
  if (!tab) return t.skip('the org has no test/fixture-components tab SfUiC_Modules');
  const seen = async () => (await act.toasts(s.page, { timeout: 4_000 })).map(({ type, title, message }) => ({ type, title, message }));
  await act.click(tab.main, { name: 'SFUIC Show Sticky Toast' });
  assert.deepEqual(await seen(), [{ type: 'warning', title: 'SFUIC Sticky Toast 1', message: 'SFUIC sticky toast' }]);
  await act.click(tab.main, { name: 'SFUIC Show Toast' });
  const r = await act.waitFor(tab.main, { any: [{ toast: 'SFUIC Toast 2' }, { text: 'never on this page' }], timeout: 4_000 });
  assert.equal(r.matched.index, 0, JSON.stringify(r));
  assert.deepEqual(await seen(), [{ type: 'success', title: 'SFUIC Toast 2', message: 'SFUIC lightning/toast message' }]);
});

// No org: the same shape on a local page, lightning-toast in the container in the overlay container, as Lightning nests it.
test('toasts reads a lightning/toast toast in its container, once, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent('<main><c-modules></c-modules></main><lightning-overlay-container></lightning-overlay-container>')}`);
  await act.armToasts(page);
  await page.evaluate(() => {
    document.querySelector('c-modules').dispatchEvent(new CustomEvent('lightning__showtoast',
      { detail: { label: 'Sticky', message: 'It stays', variant: 'warning', mode: 'sticky' }, bubbles: true, composed: true }));
    setTimeout(() => {
      const toast = document.createElement('lightning-toast');
      toast.attachShadow({ mode: 'open' }).innerHTML = `<div role="alert"><div class="slds-notify slds-notify_toast slds-theme_warning">
        <div class="slds-notify__content"><h2 class="slds-text-heading_small"><slot>Sticky</slot></h2><slot name="message">It  stays</slot>
        <span class="slds-assistive-text">Press Command + F6 to navigate to the next toast notification or focusable region.</span></div></div></div>`;
      const box = document.createElement('lightning-toast-container');
      box.attachShadow({ mode: 'open' }).append(toast);
      document.querySelector('lightning-overlay-container').attachShadow({ mode: 'open' }).append(box);
    }, 300);
  });
  await new Promise((done) => setTimeout(done, 1_000)); // a second copy would come from a later look
  assert.deepEqual((await act.toasts(page, { timeout: 2_000 })).map(({ type, title, message }) => ({ type, title, message })),
    [{ type: 'warning', title: 'Sticky', message: 'It stays' }]);
});

test('the text of a dialog hidden from assistive technology says where it was cut', async () => {
  const hidden = (n) => ({ hiddenBy: '<div>', innerText: async () => 'x'.repeat(n) });
  assert.equal((await modal.read({}, async (_, max) => max)).snapshot, 20_000, 'a shown dialog has the same limit');
  assert.equal((await modal.read(hidden(20_000))).text, 'x'.repeat(20_000));
  assert.equal((await modal.read(hidden(21_000))).text, `${'x'.repeat(20_000)}\n[cut at 20000 of 21000 characters]`);
});

// Counts of past runs: an eighth of what snapshots held was indentation.
test('a snapshot has one space a level, with nothing else of it changed, and the cut counts what is left', async () => {
  const deep = ['- main:', '  - region "A":', '    - text: "x  - y"', '    - link "L":', '      - /url: /a  b', '- button "B"'].join('\n');
  const want = ['- main:', ' - region "A":', '  - text: "x  - y"', '  - link "L":', '   - /url: /a  b', '- button "B"'].join('\n');
  const loc = (text) => ({ locator() { return this; }, ariaSnapshot: async () => text, evaluate: async () => ({ covered: [] }) });
  assert.equal(await act.ariaOf(loc(deep)), want);
  assert.equal(await act.snapshot(loc(deep)), want);
  const long = Array.from({ length: 900 }, () => '      - x').join('\n'); // 9,000 characters as Playwright gives it, 6,299 as shown
  assert.match(await act.snapshot(loc(long)), /\[cut at 3000 of 6299 characters\]$/);
});
