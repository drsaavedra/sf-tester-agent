'use strict';

// What a password box holds is in no answer: a snapshot, a near, an error, a watch. No org.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { act, session, watch } = require('..');
const { localPage, connectClient } = require('./helpers');

const HELD = 'hunter2';

// The server on a page served from window-stub.js that has a password box; saves are stubbed.
async function server(t) {
  const client = new Client({ name: 'password-test', version: '0' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-password-'));
  const file = path.join(dir, 'routes.json');
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'window-stub.js'), path.join(__dirname, '..', 'src', 'server.js')],
    env: { ...process.env, SF_TESTER_IMPROVEMENTS: path.join(dir, 'improvements.jsonl'), SF_TESTER_COMBINATIONS: file, SF_TESTER_PROMOTE: 'manual' } }));
  const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); return JSON.parse(r.content[0].text); };
  await call('sf_start', { org: 'stub' });
  await call('sf_open_tab', { tab: 'Signs' });
  return { call, file };
}

// First in this file: the mask is registered once a process, which the count of registers proves. No browser.
test('no start asks for a context before the mask is registered, and a register that failed is tried again', { timeout: 10_000 }, async (t) => {
  const { selectors, chromium } = require('playwright-core');
  const real = selectors.register.bind(selectors);
  let [tries, ready] = [0, false];
  t.mock.method(selectors, 'register', async (...a) => {
    if ((tries += 1) === 1) throw new Error('stub register');
    await new Promise((ok) => { setTimeout(ok, 50); });
    await real(...a);
    ready = true;
  });
  const asked = [];
  t.mock.method(chromium, 'launch', async () => ({ close: async () => {}, newContext: async () => { asked.push(ready); throw new Error('stub context'); } }));
  const start = () => session.start({ instanceUrl: 'https://sf-ui.invalid', accessToken: 'x' }).then(() => 'started', (e) => e.message);
  assert.equal(await start(), 'stub register');
  assert.deepEqual(await Promise.all([start(), start()]), ['stub context', 'stub context']);
  assert.deepEqual([asked, tries], [[true, true], 2]);
});

test('a snapshot and a near say that a password box holds something, not what', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent(`<main><input aria-label="User" value="${HELD}"><input type="password" aria-label="Pass" value="${HELD}">
    <input type="password" aria-label="Hint" placeholder="eight or more" value="${HELD}"><input type="password" aria-label="None">
    <table><tr><td>Row <input type="password" aria-label="Cell" value="${HELD}"></td></tr></table><div id="h"></div>
    <iframe srcdoc="<input type=password aria-label=Framed value=${HELD}>"></iframe></main>
    <script>h.attachShadow({ mode: 'open' }).innerHTML = '<input type="password" aria-label="Shadow" value="${HELD}">'</script>`)}`);
  const shown = await act.snapshot(page);
  assert.deepEqual(shown.match(/.*hunter2.*/g), [`- textbox "User": ${HELD}`].map((x) => ` ${x}`), 'only the plain box');
  for (const line of [`textbox "Pass": ${act.SECRET}`, `text: ${act.SECRET}`, `row "Row ${act.SECRET}"`, `textbox "Shadow": ${act.SECRET}`]) assert.ok(shown.includes(line), `${line} in ${shown}`);
  assert.match(shown, /textbox "None"$/m, 'an empty one still reads as empty');
  assert.equal(await act.snapshot(page.frameLocator('iframe').locator('body')), `- textbox "Framed": ${act.SECRET}`);
  await page.reload(); // a document no snapshot has read yet
  const e = await act.click(page, { role: 'textbox', name: 'Pas', timeout: 100 }).catch((x) => x);
  assert.deepEqual(e.evidence.near.map((n) => n.name), [`textbox "Pass": ${act.SECRET}`]);
  assert.equal(await page.getByLabel('Pass').evaluate((x) => x.value), HELD, 'the page still reads its own value');
});

test('sf_fill in a password box: the value goes in, and no error holds it', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto(`data:text/html,${encodeURIComponent(`<main><input type="password" aria-label="Pass"><input type="password" aria-label="Cut" maxlength="3">
    <input type="password" aria-label="Same" oninput="if (this.value) this.value = 'zzzzzzz'"><input type="password" aria-label="Off" disabled><input aria-label="Plain" maxlength="3"></main>`)}`);
  assert.equal(await act.fill(page, { name: 'Pass', value: HELD }), act.SECRET);
  assert.equal(await page.getByLabel('Pass').evaluate((x) => x.value), HELD);
  const fail = async (name, code) => {
    const e = await act.fill(page, { name, value: HELD }).then(() => assert.fail(`${name} took it`), (x) => x);
    assert.equal(e.code, code, e.message);
    return { message: e.message, all: JSON.stringify([e.message, e.evidence]) };
  };
  const cut = await fail('Cut', 'VALUE_NOT_SET');
  assert.match(cut.message, /Cut holds 3 characters, not the 7 typed$/);
  assert.match((await fail('Same', 'VALUE_NOT_SET')).message, /7 characters, not the 7 typed: other ones$/);
  for (const all of [cut.all, (await fail('Off', 'FIELD_NOT_EDITABLE')).all]) assert.doesNotMatch(all, /hun/);
  assert.match((await fail('Plain', 'VALUE_NOT_SET')).message, /holds "hun", not "hunter2"/, 'control: a plain box says it');
});

test('a fill that Playwright gives up on quotes no password', { timeout: 30_000 }, async () => {
  const box = { evaluate: async () => ({ kind: 'password', tag: 'input' }), isDisabled: async () => false, selectText: async () => {},
    fill: async (v) => { throw new Error(`locator.fill: Timeout\nCall log:\n  - fill("${v}")`); } };
  const target = { waitFor: async () => {}, count: async () => 1, evaluate: async (_, arg) => (Array.isArray(arg) ? false : box.evaluate()), first: () => target, isDisabled: box.isDisabled, selectText: box.selectText, fill: box.fill };
  const e = await act.fill({ getByRole: () => target }, { name: 'Pass', value: HELD, timeout: 100 }).catch((x) => x);
  assert.equal(e.message, `locator.fill: Timeout\nCall log:\n  - fill("${act.SECRET}")`);
});

test('sf_watch reads the value attribute of a plain box, not of a password one', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<input id="a" type="password" value="${HELD}"><input id="b" value="${HELD}">`);
  const read = async (selector, as = 'value') => { await watch.start(page, { selector, attrs: [as] }); return (await watch.read(page, { stop: true })).samples[0].attrs[as]; };
  assert.deepEqual([await read('#a'), await read('#b')], [act.SECRET, HELD]);
  assert.deepEqual([await read('#a', 'VALUE'), await read('#b', 'VALUE')], [act.SECRET, HELD], 'in any case, as HTML reads it');
});

test('a password typed while a form is open counts as a change to it', { timeout: 30_000 }, async (t) => {
  const { call } = await server(t);
  for (const [name, touched] of [['User', false], ['Pass', true]]) { // a plain box is told to the form by its label instead
    await call('sf_edit_record', { recordId: '001000000000001' });
    assert.equal((await call('sf_fill', { name, value: HELD })).ok, true);
    assert.equal((await call('sf_save')).touched, touched, name);
  }
});

test('an error that quotes a password box as the page wrote it leaves its value out', { timeout: 90_000 }, async (t) => {
  const { call } = await server(t);
  for (const name of ['Short', 'Quoted']) {
    const e = await call('sf_click', { role: 'textbox', name });
    assert.match(JSON.stringify(e), /<input[^\n]*type=[^\n]*password/, 'the error still names the box');
    assert.doesNotMatch(JSON.stringify(e), /hun|and more/, name);
    assert.match(JSON.stringify(e), new RegExp(`value=[^ ]*${act.SECRET}`));
  }
  assert.match(JSON.stringify(await call('sf_click', { role: 'textbox', name: 'Plain' })), /value=[^ ]*hunter2/, 'control: a plain box says it');
  assert.match((await call('sf_page_snapshot')).snapshot, /<input type=.*password.*> <apex:outputText value=.*Hello/, 'control: the element after one in source text');
  await call('sf_click', { name: 'Show' });
  const shown = JSON.stringify(await call('sf_click', { role: 'textbox', name: 'Short' }));
  assert.match(shown, new RegExp(`<input value=[^ ]*${act.SECRET}[^ ]* type=[^ ]*text`), 'one that shows its text now');
  assert.doesNotMatch(shown, /hun/);
});

test('a password box switched to show what it holds is still one to sf_fill, so a route keeps no value', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const flip = (box) => `onclick="const b = ${box}; b.type = b.type === 'text' ? 'password' : 'text'"`;
  await page.goto(`data:text/html,${encodeURIComponent(`<main><input type="password" aria-label="Pass"><button ${flip('this.previousSibling')}>Show</button><input aria-label="Plain" maxlength="3"><div id="h"></div></main>
    <script>h.attachShadow({ mode: 'open' }).innerHTML = \`<input type="password" aria-label="Inner" maxlength="3"><button ${flip('this.previousSibling')}>Show inner</button>\`</script>`)}`);
  await act.click(page, { name: 'Show' });
  assert.equal(await page.getByLabel('Pass').getAttribute('type'), 'text', 'the box shows what it holds');
  assert.equal(await act.fill(page, { name: 'Pass', value: HELD }), act.SECRET);
  assert.match(await act.snapshot(page), /textbox "Pass": hunter2/, 'a snapshot says what the page shows');
  await page.reload(); // no box is marked yet
  await page.getByRole('button', { name: 'Show inner' }).focus();
  await act.press(page, { key: 'Enter' });
  assert.equal(await page.getByLabel('Inner').getAttribute('type'), 'text');
  const inner = await act.fill(page, { name: 'Inner', value: HELD }).catch((e) => e);
  assert.match(inner.message, /Inner holds 3 characters, not the 7 typed$/, 'in a shadow root, by the keyboard, and in an error');
  assert.equal(await act.fill(page, { name: 'Plain', value: 'abc' }), 'input', 'control: a box that was never one');
});

test('sf_save_route refuses a password typed in a box this session masked, and takes a placeholder', { timeout: 30_000 }, async (t) => {
  const { call, file } = await server(t);
  const save = (id, name, value) => call('sf_save_route', { id, component: 'c', container: 'x', interaction: 'i', task: 't', requirement: 'r', needs: ['pass'],
    route: [{ tool: 'sf_open_tab', args: { tab: 'Signs' } }, { tool: 'sf_fill', args: { name, value } }] });
  const early = await save('early@x', 'Pass', 'typed before');
  assert.equal(early.saved?.id, 'early@x', 'the limit: no run has shown that the box is a password one');
  await call('sf_run_route', { steps: [{ tool: 'sf_open_tab', args: { tab: 'Signs' } }, { tool: 'sf_fill', args: { name: 'Pass', value: HELD } }, { tool: 'sf_fill', args: { name: 'User', value: 'ann' } }] });
  for (const value of [HELD, `${HELD}{{pass}}`, `{{step0.code}} ${HELD}`]) {
    const no = await save('no@x', 'Pass', value);
    assert.equal(no.code, 'BAD_ARGS', JSON.stringify(no));
    assert.match(no.message, /^BAD_ARGS: step 1 sf_fill: "Pass" is a password box/);
    assert.doesNotMatch(JSON.stringify(no), /hunter2/);
  }
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /hunter2/);
  for (const [id, name, value] of [['ph@x', 'Pass', '{{pass}}'], ['step@x', 'Pass', '{{step0.app.label}}'], ['both@x', 'Pass', '{{pass}}{{step0.code}}{{pass}}'], ['clear@x', 'Pass', ''], ['plain@x', 'User', 'ann']]) assert.equal((await save(id, name, value)).saved?.id, id, `control: ${id}`);
});
