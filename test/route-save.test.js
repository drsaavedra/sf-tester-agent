'use strict';

// A scenario that ends PASS saves its steps as a candidate route. No org: stub-server.js stands in for it.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { connectClient } = require('./helpers');
const { CLASSES, NOT_A_STEP, ENTRY, PAGE_OPENERS } = require('../src/tool-limits');
const { slug } = require('../src/combinations');

async function serve(t, { catalogue = true, broken = false, env: more, prefix = 'sf-route-', app, started = true, org = 'stub' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const file = path.join(dir, 'catalogue.json');
  // manual keeps an end save a candidate, which saved() reads; a test of the default passes SF_TESTER_PROMOTE: ''.
  const env = { ...process.env, SF_TESTER_IMPROVEMENTS: path.join(dir, 'imp.jsonl'), SF_TESTER_PROMOTE: 'manual', ...more };
  delete env.SF_TESTER_COMBINATIONS;
  if (catalogue) env.SF_TESTER_COMBINATIONS = file;
  if (broken) fs.mkdirSync(file); // a catalogue that cannot be read: EISDIR, no SfUiError
  const client = new Client({ name: 'sf-route-save', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), path.join(__dirname, '..', 'src', 'server.js')], env }));
  const call = async (name, args = {}, timeout = 10_000) => {
    const r = await client.callTool({ name, arguments: args }, undefined, { timeout });
    return { isError: !!r.isError, body: JSON.parse(r.content[0].text) };
  };
  if (started) await call('sf_start', { org, ...(app && { app }) });
  const saved = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).candidates : []);
  return { call, saved, file, dir };
}
const check = { path: '/number', expect: { path: 'result', equals: 0 } };
// The reported command: the cli by its absolute path, so it runs from any folder.
const cli = path.join(__dirname, '..', 'src', 'cli.js');
const replayOf = (file, id) => `node '${cli}' replay --catalogue '${file}' --org 'stub' --only '^${id}$'`;
// The id a title gets: its slug, or scenario when it has none, and 6 hex of its sha1.
const idOf = (title) => `${slug(title) || 'scenario'}-${createHash('sha1').update(title).digest('hex').slice(0, 6)}@scenario`;
// The step a scenario opens its page with.
const open = ['sf_open_tab', { tab: 'SfUi_Vf' }];
const opened = { tool: 'sf_open_tab', args: { tab: 'SfUi_Vf' } };
// A scenario that ends with the given result, running the given calls between its start and end; it sends its plan first.
const run = async (call, title, result, calls = [], plan = true) => {
  if (plan) await call('sf_scenario', { plan: [{ title, kind: 'positive' }] });
  await call('sf_scenario', { start: title });
  for (const [name, args] of calls) await call(name, args);
  return call('sf_scenario', { end: title, result, ...(result === 'FAIL' && { reason: 'probe' }) });
};

test('a PASS saves the navigation and the check, not the failed call, with the plan\'s requirement', { timeout: 30_000 }, async (t) => {
  const { call, saved, file } = await serve(t);
  await call('sf_scenario', { plan: [{ title: 'Case A saves', kind: 'positive', requirement: 'Close a Case' }] });
  await call(...open); // before start: the scenario's own
  const end = await run(call, 'Case A saves', 'PASS', [['sf_api', { path: '/fails' }], ['sf_api', { ...check, session: 'default' }]]); // run's own re-plan leaves requirement out
  const id = idOf('Case A saves');
  assert.deepEqual(end.body.route, { saved: true, id, file, replay: replayOf(file, id), promoted: false }, JSON.stringify(end.body));
  const [entry, ...rest] = saved();
  assert.equal(rest.length, 0);
  assert.deepEqual(entry.route, [opened, { tool: 'sf_api', args: check }]);
  assert.deepEqual([entry.id, entry.requirement, entry.container, entry.task], [id, 'Close a Case', 'scenario', 'Case A saves']);
  assert.deepEqual(entry.validity, { page: { object: 'Stub__c', formHash: 'now' } });
});

test('a session that sent no plan captures nothing', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  await call('sf_scenario', { start: 'Unplanned' });
  await call('sf_api', check);
  assert.deepEqual((await call('sf_scenario', { end: 'Unplanned', result: 'PASS' })).body.route, { saved: false, reason: 'NO_STEPS' });
  assert.deepEqual(saved(), []);
});

test('a negative scenario is NEGATIVE and writes nothing', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  await call('sf_scenario', { plan: [{ title: 'Refused', kind: 'negative' }] });
  const end = await run(call, 'Refused', 'PASS', [open, ['sf_api', check]], false);
  assert.deepEqual(end.body.route, { saved: false, reason: 'NEGATIVE' });
  await call('sf_scenario', { plan: [{ title: 'Refused by api', kind: 'negative' }] });
  assert.deepEqual((await run(call, 'Refused by api', 'PASS', [['sf_api', check]], false)).body.route, { saved: false, reason: 'NEGATIVE' }); // no page needed
  await call('sf_scenario', { plan: [{ title: 'Refused on purpose', kind: 'negative' }] });
  const refused = await run(call, 'Refused on purpose', 'PASS', [open, ['sf_api', { path: '/fails', expect: { path: 'x', equals: 1 } }]], false);
  assert.deepEqual(refused.body.route, { saved: false, reason: 'NEGATIVE' }, JSON.stringify(refused.body)); // its failing check was never captured
  assert.deepEqual((await run(call, 'Api only', 'PASS', [['sf_api', check]])).body.route, { saved: false, reason: 'NO_ENTRY' }); // a check, but no page
  // Its check ran inside a route that then failed, so no check is left in the steps: NO_CHECK, not the NO_ENTRY of what is left.
  const trimmed = await run(call, 'Trimmed', 'PASS', [['sf_viewport', { width: 600 }], ['sf_run_route', { steps: [{ tool: 'sf_open_tab', args: { tab: 'SfUi_Vf' } }, { tool: 'sf_api', args: check }, { tool: 'sf_api', args: { path: '/fails' } }] }]]);
  assert.deepEqual(trimmed.body.route, { saved: false, reason: 'NO_CHECK' }, JSON.stringify(trimmed.body));
  assert.deepEqual(saved(), []);
});

const click = ['sf_click', { name: 'Approve' }]; // acts on the page that is open
test('a scenario that begins mid-page with no page left open is NO_ENTRY; a page opened after the last end and before start counts', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  assert.deepEqual((await run(call, 'Blind', 'PASS', [click, ['sf_api', check]])).body.route, { saved: false, reason: 'NO_ENTRY' });
  await call(...open); // between the last end and this start: part of the scenario
  const second = await run(call, 'Second', 'PASS', [['sf_api', check]]); // the check follows the open, so it is kept
  assert.equal(second.body.route.saved, true, JSON.stringify(second.body));
  assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: check }]);
});
test('a scenario that enters by an sf_open_list on a custom home, which warns, saves its route: not NO_ENTRY', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const home = { tool: 'sf_open_list', args: { objectApiName: 'CustomHome__c' } };
  await call('sf_scenario', { plan: [{ title: 'Custom home', kind: 'positive' }] });
  await call('sf_scenario', { start: 'Custom home' });
  const opened = await call(home.tool, home.args);
  assert.match(opened.body.warning, /custom page and not a list/, JSON.stringify(opened.body)); // the warning reaches the result
  assert.match(opened.body.snapshot, /^custom home/);
  assert.equal(opened.body.reloaded, true);
  await call('sf_api', check);
  const end = await call('sf_scenario', { end: 'Custom home', result: 'PASS' });
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route, [home, { tool: 'sf_api', args: check }]);
});
test('a scenario that goes on in a component that overrides New saves the press that opens it, and leaves no form', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const form = await call('sf_create_record', { objectApiName: 'Stub__c' }); // an earlier form, which the component must not leave in use
  assert.equal(form.body.reloaded, true);
  assert.equal((await call('sf_create_record', { objectApiName: 'Slow__c' })).body.evidence.reloaded, true);
  await run(call, 'Overridden New', 'PASS', [['sf_create_record', { objectApiName: 'Custom__c' }], ['sf_api', check]]);
  assert.deepEqual(saved()[0].route.map((x) => x.tool), ['sf_create_record', 'sf_api']);
  const next = await call('sf_set_fields', { values: { Name: 'x' } });
  assert.equal(next.body.code, 'NO_FORM');
  assert.match(next.body.message, /customForm.*sf_fill and sf_click/);
  await call('sf_create_record', { objectApiName: 'Stub__c' });
  assert.equal((await call('sf_edit_record', { recordId: '001STUB0000000A' })).body.customForm, true);
  assert.equal((await call('sf_set_fields', { values: { Name: 'x' } })).body.code, 'NO_FORM', 'an overridden Edit leaves no form either');
});

test('a scenario that starts on the page the last one left saves a route that opens it', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const record = { tool: 'sf_open_record', args: { recordId: '001STUB0000000A' } };
  await run(call, 'Opens', 'FAIL', [[record.tool, record.args]]); // a FAIL leaves its page open too
  const end = await run(call, 'Clicks', 'PASS', [click, ['sf_api', check]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route, [{ ...record, args: { recordId: '{{record1Id}}' } }, { tool: click[0], args: click[1] }, { tool: 'sf_api', args: check }]); // the end save's placeholder
  // The page it started on, not one it opened later; and that entry's check is not this scenario's.
  await run(call, 'Asserts', 'PASS', [['sf_assert_field', { recordId: '001STUB', field: 'Name', expected: 'x', via: 'ui' }]]);
  assert.deepEqual((await run(call, 'Check before', 'PASS', [['sf_api', check], click])).body.route, { saved: false, reason: 'NO_CHECK' }); // the kept page's check does not count
  const kept = await run(call, 'Clicks on Asserts\' page', 'PASS', [click, ['sf_api', check]]);
  assert.equal(kept.body.route.saved, true, JSON.stringify(kept.body));
  assert.deepEqual(saved().at(-1).route, [{ tool: 'sf_open_record', args: { recordId: '001STUB' } }, { tool: click[0], args: click[1] }, { tool: 'sf_api', args: check }], 'Asserts\' page, not its check');
  // One that opens its own page after a step that is not a look is NO_ENTRY: the kept page is not put first.
  assert.deepEqual((await run(call, 'Opens later', 'PASS', [click, open, ['sf_api', check]])).body.route, { saved: false, reason: 'NO_ENTRY' });
  const next = await run(call, 'After', 'PASS', [click, ['sf_api', check]]);
  assert.deepEqual(saved().at(-1).route[0], opened, JSON.stringify(next.body)); // Opens later left SfUi_Vf open
});
test('sf_go to a page is a route entry; back and reload are not, and a flow is not kept for the next scenario', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const flow = { tool: 'sf_go', args: { to: 'flow', name: 'My_Flow' } };
  const home = { tool: 'sf_go', args: { to: 'home' } };
  assert.equal((await run(call, 'Runs a flow', 'PASS', [[flow.tool, flow.args], ['sf_api', check]])).body.route.saved, true);
  assert.deepEqual(saved()[0].route[0], flow);
  assert.deepEqual((await run(call, 'Goes on in it', 'PASS', [click, ['sf_api', check]])).body.route, { saved: false, reason: 'NO_ENTRY' }, 'a flow starts again');
  await run(call, 'Goes home', 'PASS', [[home.tool, home.args], ['sf_api', check]]);
  assert.equal((await run(call, 'Reloads it', 'PASS', [['sf_go', { to: 'reload' }], ['sf_api', check]])).body.route.saved, true);
  assert.deepEqual(saved()[2].route.slice(0, 2), [home, { tool: 'sf_go', args: { to: 'reload' } }], 'the page it reloads is opened first');
});

test('a route with back is saved only when it opened the page back lands on', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const go = (args) => ['sf_go', args];
  const route = async (title, steps) => (await run(call, title, 'PASS', [...steps, ['sf_api', check]])).body.route;
  assert.equal((await route('Both pages', [go({ to: 'home' }), go({ to: 'chatter' }), go({ to: 'back' })])).saved, true);
  assert.equal((await route('After back', [click])).reason, 'NO_ENTRY', 'no route can open the page back landed on');
  await route('One, then two', [go({ to: 'home' }), go({ to: 'component', name: 'two' })]);
  assert.equal((await route('Starts with back', [go({ to: 'back' })])).reason, 'NO_ENTRY');
  await route('One again', [go({ to: 'home' })]);
  const refused = await route('Two and back', [go({ to: 'chatter' }), go({ to: 'back' })]);
  assert.deepEqual([refused.reason, /sf_go back/.test(refused.message)], ['NO_ENTRY', true]);
  await route('A page', [go({ to: 'home' })]);
  assert.equal((await route('A window closed', [go({ to: 'component', name: 'Popup' }), go({ to: 'back' })])).saved, true);
  assert.equal((await route('After the window', [click])).saved, true, 'the page under it is as it was');
  const id = 'a0X5g00000NeWrEcAF';
  assert.equal((await route('Reads the record shown', [go({ to: 'component', name: 'Record' }), ['sf_api', { path: `/echo/${id}` }]])).saved, true);
  assert.doesNotMatch(JSON.stringify(saved().at(-1).route), /step0/, 'a place that shows a record did not make it');
});
test('a check on the kept record keeps the carry; one on another record is NO_ENTRY', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const record = { tool: 'sf_open_record', args: { recordId: '001STUB0000000A' } };
  const assertOn = (recordId) => ['sf_assert_field', { recordId, field: 'Name', expected: 'x', via: 'ui' }];
  await run(call, 'Opens', 'FAIL', [[record.tool, record.args]]);
  const same = await run(call, 'Approves', 'PASS', [click, assertOn('001STUB0000000A')]);
  assert.equal(same.body.route.saved, true, JSON.stringify(same.body));
  assert.deepEqual(saved().at(-1).route.map((x) => [x.tool, x.args.recordId]), [['sf_open_record', '{{record1Id}}'], ['sf_click', undefined], ['sf_assert_field', '{{step0.recordId}}']]); // the opened record, by reference
  await run(call, 'Opens again', 'FAIL', [[record.tool, record.args]]);
  assert.deepEqual((await run(call, 'Elsewhere', 'PASS', [click, assertOn('001STUB0000000B')])).body.route, { saved: false, reason: 'NO_ENTRY' });
  await run(call, 'Opens once more', 'FAIL', [[record.tool, record.args]]);
  const first = await run(call, 'Asserts first', 'PASS', [assertOn('001STUB0000000A'), click]);
  assert.equal(first.body.route.saved, true, JSON.stringify(first.body));
  assert.deepEqual(saved().at(-1).route.map((x) => x.tool), ['sf_assert_field', 'sf_click'], 'a first step that opens the kept record needs no carry');
});
// A drag is an action of the route: a scenario keeps it, its target included, and a step fills an earlier value into it.
test('a drag is captured with its target and runs as a route step', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const drag = ['sf_drag', { text: 'Card', to: { text: 'Done', nth: 2 } }];
  const out = await run(call, 'Drags', 'PASS', [open, drag, ['sf_api', check]]);
  assert.equal(out.body.route.saved, true, JSON.stringify(out.body));
  assert.deepEqual(saved().at(-1).route[1], { tool: 'sf_drag', args: drag[1] });
  const r = await call('sf_run_route', { steps: [{ tool: 'sf_open_record', args: { recordId: '001STUB0000000A' } }, { tool: 'sf_drag', args: { text: 'Card', to: { text: 'x {{step0.recordId}}' } } }] });
  assert.equal(r.body.last?.dragged?.to.text ?? JSON.stringify(r.body), 'x 001STUB0000000A');
  const bad = await call('sf_run_route', { steps: [{ tool: 'sf_drag', args: { text: 'Card', to: { txet: 'Done' } } }] });
  assert.equal(bad.body.code, 'BAD_ARGS', 'a mistyped target key is refused before the run');
  // Its own rules too: both or neither end, an offset of nothing, a page for no component.
  for (const ends of [{}, { to: { text: 'Done' }, by: { x: 5 } }, { by: { x: 0 } }, { to: { text: 'Done', flexiPageApiName: 'Page' } }]) {
    const { body } = await call('sf_run_route', { steps: [{ tool: 'sf_open_record', args: { recordId: '001STUB0000000A' } }, { tool: 'sf_drag', args: { text: 'Card', ...ends } }] });
    assert.deepEqual([body.code, body.evidence?.step, body.ran], ['BAD_ARGS', 1, undefined], JSON.stringify(body));
    assert.match(body.message, /^(BAD_ARGS: )?step 1 sf_drag: /, 'refused before the first step');
  }
});
// A layout relation is a check: its verdict stands, the route keeps both aims, and a broken one is refused before the run.
test('a layout relation decides a scenario, is captured with its to, and is checked before a route runs', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const beside = (name, more) => ({ name, expect: { relations: ['leftOf', 'sameRow'], to: { name: 'Add' }, ...more } });
  const out = await run(call, 'Beside', 'PASS', [open, ['sf_measure', beside('Clear')]]);
  assert.deepEqual([out.body.verdict, out.body.weak, out.body.route.saved], ['PASS', undefined, true], JSON.stringify(out.body));
  assert.deepEqual(out.body.checks.map((c) => [c.expected, c.target.to, c.actual.box.right, c.actual.to.x]), [[['leftOf', 'sameRow'], { name: 'Add' }, 100, 110]]);
  assert.deepEqual(saved().at(-1).route.at(-1), { tool: 'sf_measure', args: beside('Clear') });
  const low = await run(call, 'Below', 'PASS', [open, ['sf_measure', beside('Low')]]);
  assert.deepEqual([low.body.verdict, low.body.checks[0].pass, low.body.checks[0].actual.box.y], ['FAIL', false, 50], 'a failed relation overrules the PASS');
  // to is looked for where the element is, its frame included, unless it names a place of its own.
  const given = async (args) => (await call('sf_measure', args)).body.given;
  assert.deepEqual(await given({ ...beside('Clear'), frame: 'iframe' }), { to: { name: 'Add', frame: 'iframe' }, placed: false });
  const elsewhere = beside('Clear', { to: { name: 'Add', lwcApiName: 'copy', lwcNth: 2, flexiPageApiName: 'Page' } });
  assert.deepEqual(await given({ ...elsewhere, recordId: '001STUB0000000A', lwcApiName: 'deep', frame: 'iframe' }),
    { to: { name: 'Add' }, placed: true, looked: ['001STUB0000000A', 'copy', { flexiPageApiName: 'Page', nth: 2 }] }, 'on the same record');
  assert.deepEqual((await given({ ...beside('Clear', { to: { name: 'Add', frame: '#its' } }), frame: 'iframe' })).to, { name: 'Add', frame: '#its' });
  // foundBy is how the element itself was found, in a drag too, never how the other one was.
  const from = { name: 'Clear', recordId: '001STUB0000000A', lwcApiName: 'deep' };
  for (const [tool, args] of [['sf_measure', { ...elsewhere, ...from }], ['sf_drag', { ...from, to: elsewhere.expect.to }]]) assert.deepEqual((await call(tool, args)).body.foundBy, { via: 'deep' }, tool);
  assert.equal((await call('sf_drag', { text: 'Card', to: { text: 'Done', frame: '#its' } })).body.dragged.frame, '#its', 'a drag goes inside the frame of its target');
  for (const expect of [{ relations: ['leftOf'] }, { relations: ['leftOf'], to: {} }, { relations: ['leftOf'], to: { role: 'img' } }, { relations: ['leftOf'], to: { name: 'Add', lwcNth: 2 } }, { relations: ['leftOf'], to: { lwcApiName: 'copy' } }, { relations: ['nextTo'], to: { name: 'Add' } }, { relations: [], to: { name: 'Add' } }, { relations: ['leftOf'], to: { nmae: 'Add' } }, { path: 'count' }]) {
    const { body } = await call('sf_run_route', { steps: [{ tool: 'sf_open_record', args: { recordId: '001STUB0000000A' } }, { tool: 'sf_measure', args: { name: 'Clear', expect } }] });
    assert.deepEqual([body.code, body.evidence?.step, body.ran], ['BAD_ARGS', 1, undefined], JSON.stringify(body));
  }
  assert.equal((await call('sf_measure', { name: 'Clear', expect: { relations: ['leftOf'] } })).body.code, 'BAD_ARGS', 'a direct call meets the same rules');
  assert.equal((await call('sf_measure', { selector: 'td', row: 'Ada Park' })).body.code, 'BAD_ARGS', 'a row beside a selector, with no expect');
  const { body: later } = await call('sf_run_route', { steps: [{ tool: 'sf_open_record', args: { recordId: '001STUB0000000A' } }, { tool: 'sf_measure', args: { name: 'Clear', recordId: '{{step0.recordId}}', lwcApiName: 'deep', expect: { relations: ['leftOf'], to: { lwcApiName: 'copy' } } } }] });
  assert.equal(later.steps?.length, 2, `a component as to, on the record of an earlier step, runs: ${JSON.stringify(later)}`);
  const { body: none } = await call('sf_run_route', { steps: [{ tool: 'sf_open_record', args: { recordId: '001STUB0000000A' } }, { tool: 'sf_measure', args: { expect: beside('Clear').expect } }] });
  assert.deepEqual([none.code, none.evidence?.step, none.ran], ['BAD_ARGS', 1, undefined], 'a call that names no element');
  assert.equal((await call('sf_measure', { lwcApiName: 'deep', recordId: '001STUB0000000A' })).isError, false, 'control: a component is measured itself');
  for (const args of [{ selector: '' }, { name: 'Clear', expect: { relations: ['leftOf'], to: { selector: '' } } }]) assert.equal((await call('sf_measure', args)).body.code, 'BAD_ARGS', `an empty selector: ${JSON.stringify(args)}`);
});
test('sf_login_as and sf_start drop the page the last scenario left', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  await run(call, 'Opens', 'PASS', [open, ['sf_api', check]]);
  assert.equal((await call('sf_login_as', { user: '005other' })).isError, false);
  assert.deepEqual((await run(call, 'As another user', 'PASS', [click, ['sf_api', check]])).body.route, { saved: false, reason: 'NO_ENTRY' });
  await run(call, 'Opens again', 'PASS', [open, ['sf_api', check]]);
  await call('sf_start', { org: 'stub' });
  assert.deepEqual((await run(call, 'Restarted', 'PASS', [click, ['sf_api', check]])).body.route, { saved: false, reason: 'NO_ENTRY' });
});
test('a scenario after one that created a record keeps no page, so its route never writes again', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const made = await run(call, 'Creates', 'PASS', [['sf_create_record', { objectApiName: 'Stub__c' }], ['sf_api', check]]);
  assert.equal(made.body.route.saved, true, JSON.stringify(made.body)); // the create itself counted as its entry
  assert.deepEqual((await run(call, 'After create', 'PASS', [click, ['sf_api', check]])).body.route, { saved: false, reason: 'NO_ENTRY' });
});
test('a step that acts on the page and fails drops the page the last scenario left', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const record = ['sf_open_record', { recordId: '001STUB0000000A' }];
  const nowhere = ['sf_click', { name: 'Nowhere' }]; // the stub throws NOT_FOUND
  await run(call, 'Opens', 'PASS', [record, ['sf_api', check]]);
  // A route that opened another page and then failed: its steps are unwound, the page it opened is still there.
  const routed = await run(call, 'Routed', 'PASS', [['sf_run_route', { steps: [{ tool: open[0], args: open[1] }, { tool: nowhere[0], args: nowhere[1] }] }], click, ['sf_api', check]]);
  assert.deepEqual(routed.body.route, { saved: false, reason: 'NO_ENTRY' }, 'not Opens\' record');
  await run(call, 'Opens first', 'PASS', [record, ['sf_api', check]]);
  const looked = await run(call, 'Routed to a look', 'PASS', [['sf_run_route', { steps: [{ tool: open[0], args: open[1] }, { tool: 'sf_api', args: { path: '/fails' } }] }], click, ['sf_api', check]]);
  assert.deepEqual(looked.body.route, { saved: false, reason: 'NO_ENTRY' }, 'a route that failed on a look after its entry');
  await run(call, 'Opens then fails', 'FAIL', [record, nowhere]); // after its own entry
  assert.deepEqual((await run(call, 'After the failure', 'PASS', [click, ['sf_api', check]])).body.route, { saved: false, reason: 'NO_ENTRY' }, 'a failure after the entry');
  await run(call, 'Opens again', 'PASS', [record, ['sf_api', { path: '/fails' }], ['sf_api', check]]); // control: a failed look moves nothing
  assert.equal((await run(call, 'After a failed look', 'PASS', [click, ['sf_api', check]])).body.route.saved, true);
});
test('a scenario that clicks from record X to record Y keeps no X entry; a tab or list entry is kept as before', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const x = ['sf_open_record', { recordId: '001STUB0000000B' }];
  await run(call, 'Opens X, lands on Y', 'PASS', [x, ['sf_click', { text: 'navigate' }], ['sf_api', check]]); // the stub moves to 001STUB0000000A
  assert.deepEqual((await run(call, 'After the move', 'PASS', [click, ['sf_api', check]])).body.route, { saved: false, reason: 'NO_ENTRY' }, 'not X');
  await run(call, 'Opens X, stays', 'PASS', [x, click, ['sf_api', check]]); // control: a click that moves nothing
  assert.equal((await run(call, 'After staying', 'PASS', [click, ['sf_api', check]])).body.route.saved, true);
  assert.deepEqual(saved().at(-1).route[0], { tool: x[0], args: { recordId: '{{record1Id}}' } });
  await run(call, 'Opens a tab', 'PASS', [open, ['sf_click', { text: 'navigate' }], ['sf_api', check]]); // a tab entry is not checked against the URL
  assert.equal((await run(call, 'After the tab', 'PASS', [click, ['sf_api', check]])).body.route.saved, true);
});
test('an entry that ran but was not recorded drops the page the last scenario left', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  await run(call, 'Opens', 'PASS', [['sf_open_record', { recordId: '001STUB0000000A' }], ['sf_api', check]]);
  await call('sf_scenario', { plan: [{ title: 'Late open', kind: 'positive' }] });
  await call('sf_scenario', { start: 'Late open' });
  await assert.rejects(call('sf_open_record', { recordId: '001SLOW00000000' }, 300), /timed out/i); // cancelled, as an interrupt does
  await new Promise((r) => setTimeout(r, 1200)); // past the stub's open: the page is 001SLOW now
  await call(...click);
  await call('sf_api', check);
  const end = await call('sf_scenario', { end: 'Late open', result: 'PASS' });
  assert.deepEqual(end.body.route, { saved: false, reason: 'NO_ENTRY' }, 'not Opens\' record');
});
test('a page whose id a step of that scenario returned is not kept, so no route opens it by a literal id', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const made = await run(call, 'Finds', 'PASS', [['sf_api', { path: '/created' }], ['sf_open_record', { recordId: '001STUB' }], ['sf_api', check]]);
  assert.equal(made.body.route.saved, true, JSON.stringify(made.body)); // its own route opens {{step0.recordId}}
  assert.deepEqual((await run(call, 'After find', 'PASS', [click, ['sf_api', check]])).body.route, { saved: false, reason: 'NO_ENTRY' });
  await run(call, 'Opens by id', 'PASS', [['sf_open_record', { recordId: '001STUB0000000A' }], ['sf_api', check]]); // control: an id only the open itself returned
  assert.equal((await run(call, 'After open', 'PASS', [click, ['sf_api', check]])).body.route.saved, true);
  const twice = { recordId: '001STUB0000000A' }; // an open echoes its id: opening it again, or asserting on it, makes nothing
  await run(call, 'Opens twice', 'PASS', [['sf_open_record', twice], ['sf_assert_field', { ...twice, field: 'Name', expected: 'x', via: 'ui' }], ['sf_api', check]]);
  assert.equal((await run(call, 'After two opens', 'PASS', [click, ['sf_api', check]])).body.route.saved, true, 'an echoed id is not a made one');
});
test('an id an earlier step returned is saved as a {{stepN.recordId}} reference, and the id itself is not stored', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const echo = { path: '/echo/001STUB', expect: { path: 'echo', equals: '/echo/001STUB' } };
  const longer = { path: '/echo/001STUBAAA', expect: { path: 'echo', equals: '/echo/001STUBAAA' } }; // the id with more id characters after it
  const inside = { path: '/echo/X001STUB', expect: { path: 'echo', equals: '/echo/X001STUB' } }; // and with one before it
  const coded = { path: '/echo/X%30001STUB', expect: { path: 'echo', equals: '/echo/X%30001STUB' } }; // %30 is 0, an id character
  const codedAfter = { path: '/echo/001STUB%41', expect: { path: 'echo', equals: '/echo/001STUB%41' } }; // %41 is A
  const echoes = ['%27001STUB%27', 'line\n001STUB'].map((tail) => ({ path: `/echo/${tail}`, expect: { path: 'echo', equals: `/echo/${tail}` } })); // after an encoded quote, after a newline
  const end = await run(call, 'Create then assert', 'PASS', [open, ['sf_api', { path: '/created' }], ['sf_api', longer], ['sf_api', inside], ['sf_api', coded], ['sf_api', codedAfter], ['sf_api', echo], ...echoes.map((x) => ['sf_api', x])]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: { path: '/created' } },
    { tool: 'sf_api', args: longer }, { tool: 'sf_api', args: inside }, { tool: 'sf_api', args: coded }, { tool: 'sf_api', args: codedAfter }, { tool: 'sf_api', args: { path: '/echo/{{step1.recordId}}', expect: { path: 'echo', equals: '/echo/{{step1.recordId}}' } } },
    ...['%27{{step1.recordId}}%27', 'line\n{{step1.recordId}}'].map((tail) => ({ tool: 'sf_api', args: { path: `/echo/${tail}`, expect: { path: 'echo', equals: `/echo/${tail}` } } }))]);
});

test('a wait that ran out and passed when sent again is saved with the time the page had, so a slow page replays green and a wrong one red', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { org: 'toasts' });
  const wait = (timeoutMs) => ['sf_wait', { any: [{ toast: 'Saved' }], ...(timeoutMs !== undefined && { timeoutMs }) }];
  const late = ['sf_press', { key: 'Late' }];
  const times = async (title, calls) => { const end = await run(call, title, 'PASS', [open, ...calls]); assert.equal(end.body.route.saved, true, JSON.stringify(end.body)); return saved().at(-1).route.filter((x) => x.tool === 'sf_wait').map((x) => x.args.timeoutMs); };
  const [ms] = await times('Slow save', [late, wait(300), wait(500)]);
  assert.ok(ms >= 800 && ms < 5_000, `the first wait's 300 ms and the time between count: ${ms}`);
  const { route } = saved()[0];
  assert.deepEqual(route.map((x) => x.tool), ['sf_open_tab', 'sf_press', 'sf_wait']);
  const replayOn = async (more) => (await (await serve(t, { org: 'toasts', env: { STUB_LATE: JSON.stringify(more) } })).call('sf_run_route', { steps: route })).body;
  assert.equal((await replayOn({})).last?.matched.toast, 'Saved', 'a slow page that is right');
  const wrong = await replayOn({ type: 'error', title: 'Not allowed' });
  assert.deepEqual([wrong.evidence?.code, wrong.evidence?.evidence.timeout], ['TIMEOUT', ms], 'a page that never says Saved is red, at the saved time');
  // Controls: a wait that passed at once, one with no timeoutMs, and one whose page was acted on again keep their own.
  assert.deepEqual(await times('At once', [['sf_press', { key: 'Toast' }], wait(500), wait()]), [500, undefined]);
  assert.deepEqual(await times('Pressed again', [['sf_press', { key: 'None' }], wait(100), ['sf_press', { key: 'Toast' }], wait(500), wait(500)]), [500, 500]);
  // The default counts as its 30 s, a second pass keeps its own, and no raise goes past 120 s; a longer wait of the tester's stands.
  const [first, second] = await times('Default', [late, wait(300), wait(), wait(500)]);
  assert.ok(first > 30_300 && first < 35_000, String(first));
  assert.equal(second, 500);
  assert.deepEqual(await times('Bounded', [late, wait(300), wait(119_900)]), [120_000]);
  // A probe that checks once gave the page no wait, so it does not start the count.
  assert.deepEqual(await times('Probed', [late, wait(0), ['sf_api', { path: '/slow' }], wait(500)]), [500]);
  assert.deepEqual(await times('Longer', [late, wait(300), wait(150_000)]), [150_000]);
});

test('a wait for the first of several is saved as the one condition that held, with its toast\'s type, so the other outcome replays red', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { org: 'toasts' });
  const wait = ['sf_wait', { any: [{ toast: 'Could not save' }, { toast: 'Saved' }], timeoutMs: 1_500 }];
  const end = await run(call, 'Save works', 'PASS', [open, ['sf_press', { key: 'Late' }], wait]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(end.body.checks[0].expected, wait[1].any, 'the check keeps the wait as it was sent');
  const { route } = saved()[0];
  assert.deepEqual(route.at(-1), { tool: 'sf_wait', args: { any: [{ toast: 'Saved', type: 'success' }], timeoutMs: 1_500 } });
  const replayOn = async (late) => (await (await serve(t, { org: 'toasts', env: { STUB_LATE: JSON.stringify(late) } })).call('sf_run_route', { steps: route })).body;
  assert.equal((await replayOn({})).last?.matched.toast, 'Saved', 'control: the page that saves');
  assert.equal((await replayOn({ type: 'error', title: 'Could not save' })).evidence?.code, 'TIMEOUT');
  assert.equal((await replayOn({ type: 'error', title: 'Not saved' })).evidence?.code, 'TIMEOUT', 'the same text in an error toast');
});

test('a saved route keeps exact on a wait, alone or inside any, so a longer text fails its replay', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { org: 'toasts' });
  for (const [title, args] of [['Alone', { text: 'Done', exact: true }], ['Inside any', { any: [{ text: 'Done', exact: true }] }]]) {
    const end = await run(call, title, 'PASS', [open, ['sf_wait', { ...args, timeoutMs: 300 }]]);
    assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
    assert.deepEqual(end.body.checks[0].expected, args.any ?? args, 'the check says that the wait was exact');
    const { route } = saved().at(-1);
    assert.deepEqual(route.at(-1), { tool: 'sf_wait', args: { ...args, timeoutMs: 300 } });
    const replayOn = async (text) => (await (await serve(t, { org: 'toasts', env: { STUB_TEXT: text } })).call('sf_run_route', { steps: route })).body;
    assert.equal((await replayOn('Done')).evidence, undefined, 'control: the page that says it');
    assert.equal((await replayOn('Not Done')).evidence?.code, 'TIMEOUT', title);
  }
  for (const args of [{ any: [{ toast: 'Saved', exact: true }] }, { any: [{ text: 'Done' }], exact: true }]) {
    const r = await call('sf_run_route', { steps: [opened, { tool: 'sf_wait', args }] });
    assert.deepEqual([r.body.code, r.body.evidence?.step], ['BAD_ARGS', 1], JSON.stringify(r.body));
  }
});

test('a toast whose type no condition can name is saved with no type', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { org: 'toasts', env: { STUB_LATE: JSON.stringify({ type: 'other' }) } });
  const end = await run(call, 'Plain toast', 'PASS', [open, ['sf_press', { key: 'Late' }], ['sf_wait', { any: [{ toast: 'Saved' }], timeoutMs: 1_500 }]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route.at(-1).args.any, [{ toast: 'Saved' }]);
});

test('a saved route keeps stays on a wait, so a text that leaves fails its replay', { timeout: 60_000 }, async (t) => {
  const { call, saved } = await serve(t, { org: 'toasts' });
  const args = { text: 'Done', stays: true, timeoutMs: 300 };
  const end = await run(call, 'Still here', 'PASS', [open, ['sf_wait', args]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(end.body.checks[0].expected, { text: 'Done', stays: true });
  const { route } = saved()[0];
  assert.deepEqual(route.at(-1), { tool: 'sf_wait', args });
  const replayOn = async (env) => (await (await serve(t, { org: 'toasts', env })).call('sf_run_route', { steps: route })).body;
  assert.equal((await replayOn({})).evidence, undefined, 'control: the page that keeps it');
  assert.equal((await replayOn({ STUB_LEAVES: '1000' })).evidence?.code, 'TEXT_LEFT');
  for (const bad of [{ text: 'Done', gone: true, stays: true }, { any: [{ text: 'Done' }], stays: true }, { any: [{ text: 'Done', stays: true }] }]) {
    const r = await call('sf_run_route', { steps: [opened, { tool: 'sf_wait', args: bad }] });
    assert.deepEqual([r.body.code, r.body.evidence?.step], ['BAD_ARGS', 1], JSON.stringify(r.body));
  }
});

test('a PASS whose only check an untyped error toast met is weak and saves no route; one that names the error is not', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { org: 'toasts', env: { STUB_LATE: JSON.stringify({ type: 'error', title: 'Could not be saved' }) } });
  const ends = async (title, cond) => (await run(call, title, 'PASS', [open, ['sf_press', { key: 'Late' }], ['sf_wait', { any: [cond], timeoutMs: 1_500 }]])).body;
  const untyped = await ends('Untyped', { toast: 'saved' });
  assert.deepEqual([untyped.weak, untyped.checks[0].weak, untyped.route], [true, true, { saved: false, reason: 'NO_CHECK' }], JSON.stringify(untyped));
  const typed = await ends('Typed', { toast: 'saved', type: 'error' });
  assert.deepEqual([typed.weak, typed.checks[0].weak, typed.route.saved], [undefined, undefined, true], JSON.stringify(typed));
  // Beside a check from before the page opened, the untyped wait is still no check of the route's own.
  await call('sf_scenario', { plan: [{ title: 'Beside', kind: 'positive' }] });
  await call('sf_scenario', { start: 'Beside' });
  for (const [name, args] of [['sf_api', check], open, ['sf_press', { key: 'Late' }], ['sf_wait', { any: [{ toast: 'saved' }], timeoutMs: 1_500 }]]) await call(name, args);
  const beside = (await call('sf_scenario', { end: 'Beside', result: 'PASS' })).body;
  assert.deepEqual([beside.weak, beside.route], [undefined, { saved: false, reason: 'NO_CHECK' }], JSON.stringify(beside));
});

test('a route whose wait has an empty text or toast is refused before its first step', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { org: 'toasts' });
  for (const args of [{ text: ' ' }, { any: [{ toast: '' }] }]) {
    const r = await call('sf_run_route', { steps: [opened, { tool: 'sf_wait', args }] });
    assert.deepEqual([r.body.code, r.body.evidence?.step], ['BAD_ARGS', 1], JSON.stringify(r.body));
  }
});

test('a route whose hover gives a selector and a name is refused before its first step', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const { body } = await call('sf_run_route', { steps: [opened, { tool: 'sf_hover', args: { selector: 'rect', name: 'Go' } }] });
  assert.deepEqual([body.code, body.evidence?.step, body.evidence?.tool], ['BAD_ARGS', 1, 'sf_hover'], JSON.stringify(body));
});

test('the stored id is read from the path its reference names, not from another recordId in the answer', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const echo = (id) => ({ path: `/echo/${id}`, expect: { path: 'echo', equals: `/echo/${id}` } });
  const end = await run(call, 'Mixed answer', 'PASS', [open, ['sf_api', { path: '/created-mixed' }], ['sf_api', echo('5')], ['sf_api', echo('001MIX')]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route.slice(2).map((x) => x.args.path), ['/echo/5', '/echo/{{step1.result.recordId}}']); // the 5 is not the id
});

test('an id inside an answer that has its own at is saved as a reference that sf_run_route resolves', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const echo = { path: '/echo/001ATBOX', expect: { path: 'echo', equals: '/echo/001ATBOX' } };
  const end = await run(call, 'Boxed id', 'PASS', [open, ['sf_api', { path: '/created-at' }], ['sf_api', echo]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.equal(saved()[0].route[2].args.path, '/echo/{{step1.result.recordId}}');
  const replayed = await call('sf_run_route', { steps: saved()[0].route }); // the saved route runs: the reference finds the id
  assert.equal(replayed.isError, false, JSON.stringify(replayed.body));
});

test('an sf_assert_field in the page and sf_actions are entries; a component read and an api assert are not', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const id = { recordId: '001STUB' };
  const entry = async (title, first) => (await run(call, title, 'PASS', [first, ['sf_api', check]])).body.route;
  assert.deepEqual(await entry('Asserts by api', ['sf_assert_field', { ...id, field: 'Name', expected: 'x', via: 'api' }]), { saved: false, reason: 'NO_ENTRY' });
  assert.deepEqual(await entry('Reads the New form', ['sf_form_model', { objectApiName: 'Stub__c', mode: 'Create' }]), { saved: false, reason: 'NO_ENTRY' }); // no recordId: no page opened
  // A component read reuses an open page, so a route starting with one would replay on a page it never opened.
  assert.deepEqual(await entry('Reads a component', ['sf_lwc_read', { ...id, lwcApiName: 'long' }]), { saved: false, reason: 'NO_ENTRY' });
  assert.equal((await entry('Asserts in the page', ['sf_assert_field', { ...id, field: 'Name', expected: 'x', via: 'ui' }])).saved, true);
  assert.equal((await entry('Asserts both', ['sf_assert_field', { ...id, field: 'Name', expected: 'x' }])).saved, true);
  assert.equal((await entry('Reads a record form', ['sf_form_model', { recordId: '001000000000STB', mode: 'Edit' }])).saved, true);
  assert.equal((await entry('Lists actions', ['sf_actions', id])).saved, true); // it opens the record to read its page
  for (const tool of ['sf_open_record', 'sf_open_tab', 'sf_open_list', 'sf_open_related_list', 'sf_search', 'sf_create_record', 'sf_edit_record']) assert.ok(ENTRY.includes(tool), tool);
});
test('reads before the scenario opens its page are dropped, and what is left must still hold a check', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const end = await run(call, 'Look first', 'PASS', [['sf_page_errors', {}], ['sf_whoami', {}], ['sf_api', check], open, ['sf_api', check]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: check }]); // the leading read and the leading api check are gone
  const only = await run(call, 'Look only', 'PASS', [['sf_api', check], open, ['sf_api', { path: '/string' }]]); // its one check was before the page
  assert.deepEqual(only.body.route, { saved: false, reason: 'NO_CHECK' });
  // A step that sets state before the scenario opens its own page leaves NO_ENTRY: the last scenario's page is not put first.
  const sized = await run(call, 'Sized first', 'PASS', [['sf_viewport', { width: 600, height: 800 }], open, ['sf_api', check]]);
  assert.deepEqual(sized.body.route, { saved: false, reason: 'NO_ENTRY' });
  // A leading look whose id a later step uses stays, so the reference is made.
  const looked = await run(call, 'Id first', 'PASS', [['sf_api', { path: '/created' }], ['sf_assert_field', { recordId: '001STUB', field: 'Name', expected: 'x', via: 'ui' }], ['sf_api', check]]);
  assert.equal(looked.body.route.saved, true, JSON.stringify(looked.body));
  assert.deepEqual(saved().at(-1).route.slice(0, 2).map((x) => x.args.path ?? x.args.recordId), ['/created', '{{step0.recordId}}']);
  const unused = await run(call, 'Id unused', 'PASS', [['sf_api', { path: '/created' }], open, ['sf_api', check]]); // no later step uses the id
  assert.equal(unused.body.route.saved, true, JSON.stringify(unused.body));
  assert.deepEqual(saved().at(-1).route, [opened, { tool: 'sf_api', args: check }]);
  // The id only inside a longer one is no use, as the swap reads it, so that look goes too.
  const inside = await run(call, 'Id inside', 'PASS', [['sf_api', { path: '/created' }], open, ['sf_api', { path: '/echo/X001STUB', expect: { path: 'echo', equals: '/echo/X001STUB' } }]]);
  assert.equal(inside.body.route.saved, true, JSON.stringify(inside.body));
  assert.deepEqual(saved().at(-1).task, 'Id inside');
  assert.equal(saved().at(-1).route[0].tool, 'sf_open_tab');
  // A chain: the second look uses the first one's id and a later step uses the second's, so both stay as references.
  const chain = await run(call, 'Id chain', 'PASS', [['sf_api', { path: '/created' }], ['sf_api', { path: '/chain/001STUB' }], ['sf_assert_field', { recordId: '001CHAIN', field: 'Name', expected: 'x', via: 'ui' }], ['sf_api', check]]);
  assert.equal(chain.body.route.saved, true, JSON.stringify(chain.body));
  assert.deepEqual(saved().at(-1).route.slice(0, 3).map((x) => x.args.path ?? x.args.recordId), ['/created', '/chain/{{step0.recordId}}', '{{step1.recordId}}']);
  // Two reads that return the same id: the swap points at the first, so only that one stays.
  const same = await run(call, 'Same id twice', 'PASS', [['sf_api', { path: '/created' }], ['sf_api', { path: '/created' }], ['sf_assert_field', { recordId: '001STUB', field: 'Name', expected: 'x', via: 'ui' }], ['sf_api', check]]);
  assert.equal(same.body.route.saved, true, JSON.stringify(same.body));
  assert.deepEqual(saved().at(-1).route.map((x) => x.args.path ?? x.args.recordId), ['/created', '{{step0.recordId}}', check.path]);
  // The planner is never a step: the agent acts on its answer with steps of its own.
  const planned = await run(call, 'Planned', 'PASS', [['sf_map_feature', {}], open, ['sf_map_feature', { to: 'card' }], ['sf_api', check]]);
  assert.equal(planned.body.route.saved, true, JSON.stringify(planned.body));
  assert.deepEqual(saved().at(-1).route, [opened, { tool: 'sf_api', args: check }]);
});

test('a snapshot of a page left from before the scenario stays out of the route, and its id stays literal', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { env: { STUB_SNAP_ID: '001SNAP' } });
  const end = await run(call, 'Snapshot first', 'PASS', [['sf_page_snapshot', {}], ['sf_assert_field', { recordId: '001SNAP', field: 'Name', expected: 'x', via: 'ui' }], ['sf_api', check]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route.map((x) => x.tool), ['sf_assert_field', 'sf_api']);
  assert.equal(saved()[0].route[0].args.recordId, '001SNAP');
});
test('a read after a snapshot of the same record is kept, and the id becomes its reference', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { env: { STUB_SNAP_ID: '001STUB' } }); // the snapshot and /created answer one id
  const read = await run(call, 'Snapshot then read', 'PASS', [['sf_page_snapshot', {}], ['sf_api', { path: '/created' }], ['sf_assert_field', { recordId: '001STUB', field: 'Name', expected: 'x', via: 'ui' }], ['sf_api', check]]);
  assert.equal(read.body.route.saved, true, JSON.stringify(read.body));
  assert.deepEqual(saved().at(-1).route.slice(0, 2).map((x) => x.args.path ?? x.args.recordId), ['/created', '{{step0.recordId}}']);
});

test('a saved route is checked before it runs: stale runs no step unless asked, unknown runs and says so', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const page = (flexiPage) => ({ page: { object: 'Stub__c', flexiPage, flexiPageHash: 'h', formHash: 'f' } });
  const steps = [{ tool: 'sf_api', args: { path: '/created' } }];
  const stale = await call('sf_run_route', { steps, validity: page('Stale_Page') });
  assert.equal(stale.isError, true);
  assert.deepEqual([stale.body.code, stale.body.evidence.decision, stale.body.evidence.stale], ['STALE_ROUTE', 'remap', ['FlexiPage Stale_Page']]);
  assert.equal(stale.body.evidence.done, undefined, 'no step ran');
  const forced = await call('sf_run_route', { steps, validity: page('Stale_Page'), onStale: 'run' });
  assert.deepEqual([forced.isError, 'check' in forced.body, forced.body.steps.length], [false, false, 1], 'run: no check, the steps run');
  assert.equal((await call('sf_run_route', { steps, validity: page('Probe_Page') })).body.check.state, 'valid');
  const blank = await call('sf_run_route', { steps, validity: {} });
  assert.deepEqual([blank.isError, blank.body.check.state], [false, 'unknown'], 'nothing saved to compare: it runs');
  assert.equal('check' in (await call('sf_run_route', { steps })).body, false, 'a route given no validity is not a saved one');
  const refused = await call('sf_run_route', { steps, validity: page('Api_Error_Page') });
  assert.deepEqual([refused.isError, refused.body.check.state, refused.body.check.unchecked[0]], [false, 'unknown', 'the check failed: API_ERROR: stub: the org refused the check'], 'an org error runs the route as unknown');
  assert.equal((await call('sf_run_route', { steps, validity: page('Bug_Page') })).isError, true, 'a bug in the check is not hidden as unknown');
  const odd = await call('sf_run_route', { steps, validity: { page: { object: 'X', formHash: 'f', extra: 1 } } });
  assert.deepEqual([odd.isError, odd.body.check], [false, { state: 'unknown', unchecked: ['the saved validity is not a shape this version reads'] }]);
});

test('a remap saves a new Draft that names the stale route, and leaves the stale route as it was', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const first = await run(call, 'Find it', 'PASS', [open, ['sf_api', check]]);
  const stale = saved()[0];
  await call('sf_scenario', { plan: [{ title: 'Find it', kind: 'positive', replaces: first.body.route.id }] });
  const remap = await run(call, 'Find it', 'PASS', [open, ['sf_api', check]], false);
  assert.equal(remap.body.route.saved, true, JSON.stringify(remap.body));
  assert.notEqual(remap.body.route.id, stale.id, 'its own id, though the title is the same');
  assert.deepEqual([saved()[1].replaces, saved()[1].status], [stale.id, 'candidate']);
  assert.deepEqual(saved()[0], stale, 'the stale route is not overwritten');
  assert.equal('replaces' in stale, false, 'control: a first run replaces nothing');
  await call('sf_scenario', { plan: [{ title: 'Find it', kind: 'positive' }] });
  const third = await run(call, 'Find it', 'PASS', [open, ['sf_api', check]], false);
  assert.deepEqual([third.body.route.reason, third.body.route.id], ['DUPLICATE_ID', stale.id], 'the end cleared replaces: a re-plan without it is the first route again');
});

test('a remap whose end is DUPLICATE_ID is cleared: its Draft already stands, so a later run is the plain title again', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const first = await run(call, 'Find it', 'PASS', [open, ['sf_api', check]]);
  const remap = async () => {
    await call('sf_scenario', { plan: [{ title: 'Find it', kind: 'positive', replaces: first.body.route.id }] });
    return run(call, 'Find it', 'PASS', [open, ['sf_api', check]], false);
  };
  const saved = await remap();
  const twice = await remap();
  assert.deepEqual([saved.body.route.saved, twice.body.route.reason], [true, 'DUPLICATE_ID'], JSON.stringify([saved.body, twice.body]));
  assert.notEqual(twice.body.route.id, first.body.route.id, 'control: the second end hit the remap\'s id');
  const later = await run(call, 'Find it', 'PASS', [open, ['sf_api', check]], false); // no re-plan
  assert.deepEqual([later.body.route.reason, later.body.route.id], ['DUPLICATE_ID', first.body.route.id], 'the DUPLICATE_ID end cleared replaces');
});

test('a remap that fails once and is run again under the same title still names the stale route', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const page = { page: { object: 'Stub__c', flexiPage: 'Stale_Page', flexiPageHash: 'h', formHash: 'f' } };
  const refused = ['sf_run_route', { steps: [{ tool: 'sf_open_tab', args: { tab: 'SfUi_Vf' } }], id: 'old@x', validity: page }];
  await run(call, 'Find it', 'FAIL', [refused]);
  await run(call, 'Find it', 'PASS', [open, ['sf_api', check]], false);
  assert.equal(saved()[0].replaces, 'old@x', 'the first end was a FAIL, which does not clear it');
  const later = await run(call, 'Find it', 'PASS', [open, ['sf_api', check]], false);
  assert.equal(later.body.route.saved, true, JSON.stringify(later.body));
  assert.equal(saved().at(-1).replaces, undefined, 'control: a PASS cleared it, so a later run of the title is no remap');
});

test('a remap whose PASS saved nothing still names the stale route when the title is run again', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  await call('sf_scenario', { plan: [{ title: 'Find it', kind: 'positive', replaces: 'old@x' }] });
  const bare = await run(call, 'Find it', 'PASS', [open], false);
  assert.deepEqual(bare.body.route, { saved: false, reason: 'NO_CHECK' }, 'a PASS with no check saves nothing');
  const again = await run(call, 'Find it', 'PASS', [open, ['sf_api', check]], false);
  assert.equal(again.body.route.saved, true, JSON.stringify(again.body));
  assert.equal(saved()[0].replaces, 'old@x', 'the first end saved nothing, so it did not clear the remap');
});

test('a different remap of one route waits beside the first Draft; the same remap again is refused', { timeout: 30_000 }, async (t) => {
  const readFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-read-')), 'read.json');
  const { call, saved } = await serve(t, { env: { STUB_READ_FILE: readFile } });
  const first = await run(call, 'Find it', 'PASS', [open, ['sf_api', check]]);
  const persona = (hash) => ({ profile: 'P', permissionSets: ['X'], permissionSetHashes: { X: hash } });
  // The remap's read: the page's form hash and the persona's set hash, as the org gave them this time.
  const remap = async (steps, { form = 'now', set = 'h1' } = {}) => {
    fs.writeFileSync(readFile, JSON.stringify({ page: { object: 'Stub__c', formHash: form }, persona: persona(set) }));
    await call('sf_scenario', { plan: [{ title: 'Find it', kind: 'positive', replaces: first.body.route.id }] });
    return run(call, 'Find it', 'PASS', [...steps, open, ['sf_api', check]], false);
  };
  const one = await remap([]);
  const otherRoute = await remap([open]); // one more step
  const otherPage = await remap([], { form: 'changed' }); // the same steps, a page that reads otherwise
  const sameSetsLate = await remap([], { set: 'h2' }); // the same steps and page; only the persona's set hash differs
  assert.deepEqual([one, otherRoute, otherPage].map((x) => x.body.route.saved), [true, true, true], JSON.stringify([one.body, otherRoute.body, otherPage.body]));
  assert.equal(new Set([one, otherRoute, otherPage].map((x) => x.body.route.id)).size, 3, 'each different remap has an id of its own');
  assert.deepEqual([sameSetsLate.body.route.reason, sameSetsLate.body.route.id], ['DUPLICATE_ID', one.body.route.id], 'a persona hash a timeout can drop is not part of the remap');
  assert.equal(saved().length, 4, 'the stale route and three Drafts');
});

test('a stale refusal inside a scenario makes its Draft name the stale route; a valid route names nothing', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const page = (flexiPage) => ({ page: { object: 'Stub__c', flexiPage, flexiPageHash: 'h', formHash: 'f' } });
  const steps = [{ tool: 'sf_open_tab', args: { tab: 'SfUi_Vf' } }];
  await call('sf_scenario', { plan: [{ title: 'Found again', kind: 'positive' }, { title: 'Still valid', kind: 'positive' }] });
  await call('sf_scenario', { start: 'Found again' });
  const stale = await call('sf_run_route', { steps, id: 'old@x', validity: page('Stale_Page') });
  assert.deepEqual([stale.body.code, stale.body.evidence.replaces], ['STALE_ROUTE', 'old@x']);
  await call(...open);
  await call('sf_api', check);
  await call('sf_scenario', { end: 'Found again', result: 'PASS' });
  assert.equal(saved()[0].replaces, 'old@x');
  await call('sf_scenario', { start: 'Still valid' });
  assert.equal((await call('sf_run_route', { steps, id: 'ok@x', validity: page('Probe_Page') })).isError, false);
  await call('sf_api', check);
  await call('sf_scenario', { end: 'Still valid', result: 'PASS' });
  assert.equal('replaces' in saved()[1], false, 'a valid route is replayed, not replaced');
});

test('a second stale refusal in one scenario does not take the place of the route already named', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const stale = { page: { object: 'Stub__c', flexiPage: 'Stale_Page', flexiPageHash: 'h', formHash: 'f' } };
  const steps = [{ tool: 'sf_open_tab', args: { tab: 'SfUi_Vf' } }];
  await call('sf_scenario', { plan: [{ title: 'Two stale', kind: 'positive' }, { title: 'Planned', kind: 'positive', replaces: 'a@x' }] });
  await call('sf_scenario', { start: 'Two stale' });
  assert.equal((await call('sf_run_route', { steps, id: 'a@x', validity: stale })).body.evidence.replaces, 'a@x');
  const second = await call('sf_run_route', { steps, id: 'b@x', validity: stale });
  assert.equal(second.body.evidence.replaces, 'a@x', 'the Draft still names the first');
  assert.match(second.body.message, /b@x needs a scenario of its own/, 'and the refusal says the second route is not handled by it');
  const again = await call('sf_run_route', { steps, id: 'a@x', validity: stale });
  assert.match(again.body.message, /Draft will name a@x$/, 'control: the first route again is the one the Draft names');
  await call(...open);
  await call('sf_api', check);
  await call('sf_scenario', { end: 'Two stale', result: 'PASS' });
  await call('sf_scenario', { start: 'Planned' });
  assert.equal((await call('sf_run_route', { steps, id: 'b@x', validity: stale })).body.evidence.replaces, 'a@x', 'a route the plan named is not overwritten');
  await call(...open);
  await call('sf_api', check);
  await call('sf_scenario', { end: 'Planned', result: 'PASS' });
  assert.deepEqual(saved().map((c) => c.replaces), ['a@x', 'a@x']);
});

test('a persona route run as the alias\'s own user keeps that persona in its read, so --baseline can take its new set hashes', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const steps = [{ tool: 'sf_open_tab', args: { tab: 'SfUi_Vf' } }, { tool: 'sf_api', args: { path: '/created' } }];
  const same = await call('sf_run_route', { steps, validity: { persona: { profile: 'Alias', permissionSets: [] } } });
  assert.deepEqual(same.body.validity.persona, { profile: 'Alias', permissionSets: [] }, JSON.stringify(same.body));
  const other = await call('sf_run_route', { steps, validity: { persona: { profile: 'Other', permissionSets: [] } } });
  assert.equal(other.body.validity?.persona, undefined, 'another persona is read to compare, never kept');
  // With no entry step no page is read, but the persona still is, so --baseline can take its set hashes.
  const bare = await call('sf_run_route', { steps: steps.slice(1), validity: { persona: { profile: 'Alias', permissionSets: [] } } });
  assert.deepEqual([bare.body.validity, bare.body.unread], [{ persona: { profile: 'Alias', permissionSets: [] } }, ['page: the route opened no page']], JSON.stringify(bare.body));
});

test('a FAIL saves nothing and has no route key', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const end = await run(call, 'Red', 'FAIL', [['sf_api', check]]);
  assert.equal(end.isError, false);
  assert.equal('route' in end.body, false);
  assert.deepEqual(saved(), []);
});

test('a PASS the code verdict overrules saves nothing', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const end = await run(call, 'Overruled', 'PASS', [open, ['sf_api', { path: '/number', expect: { path: 'result', equals: 1 } }], ['sf_api', check]]);
  assert.deepEqual([end.body.verdict, end.body.overruled], ['FAIL', true], JSON.stringify(end.body));
  assert.equal('route' in end.body, false);
  assert.deepEqual(saved(), []);
  const control = await run(call, 'Green', 'PASS', [open, ['sf_api', check]]);
  assert.equal(control.body.route?.saved, true, 'control: the same steps without the failed check save');
});

test('a PASS with no check is NO_CHECK and writes nothing', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const end = await run(call, 'Weak', 'PASS', [['sf_api', { path: '/string' }]]);
  assert.deepEqual(end.body.route, { saved: false, reason: 'NO_CHECK' });
  assert.deepEqual(saved(), []);
  assert.deepEqual((await run(call, 'Empty', 'PASS')).body.route, { saved: false, reason: 'NO_STEPS' });
});

test('a weak PASS is NO_CHECK even when a check ran before its start', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  await call('sf_scenario', { plan: [{ title: 'Early', kind: 'positive' }] });
  await call('sf_api', check); // before start: in the steps, not in this scenario's checks
  const end = await run(call, 'Early', 'PASS', [['sf_api', { path: '/string' }]], false);
  assert.deepEqual([end.body.weak, end.body.route], [true, { saved: false, reason: 'NO_CHECK' }]);
  assert.deepEqual(saved(), []);
});

test('steps run through sf_run_route are captured with resolved args, and sf_run_route is not one', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const steps = [opened, { tool: 'sf_api', args: { path: '/own-at' } }, { tool: 'sf_api', args: { path: '/null?n={{step1.result.n}}' } }, { tool: 'sf_api', args: check }];
  const end = await run(call, 'Routed', 'PASS', [['sf_run_route', { steps }]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: { path: '/own-at' } }, { tool: 'sf_api', args: { path: '/null?n=1' } }, { tool: 'sf_api', args: check }]);
});

test('a route step that names no tool of the server says so, apart from a tool that cannot be a step', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const refused = async (tool) => (await call('sf_run_route', { steps: [{ tool }] })).body;
  assert.deepEqual([(await refused('sf_verify_live')).code, (await refused('sf_verify_live')).message], ['BAD_ARGS', 'BAD_ARGS: step 0: sf_verify_live is not an sf-tester tool: correct the name, or find a saved route again']);
  assert.match((await refused('sf_start')).message, /sf_start cannot be a route step/);
});

test('an sf_verify_checks step runs on the session\'s org, takes absolute paths only, and fails the route unless green', { timeout: 30_000 }, async (t) => {
  const { call, dir } = await serve(t);
  const app = path.join(dir, 'app');
  fs.mkdirSync(app);
  fs.writeFileSync(path.join(app, 'sfdx-project.json'), '{}');
  const step = (args) => call('sf_run_route', { steps: [{ tool: 'sf_verify_checks', args }] });
  assert.deepEqual((await step({ checksFile: '/abs/ok.json' })).body.last.lines, ['PASS stub /abs/ok.json']);
  assert.deepEqual((await step({ checks: [{}], project: app })).body.last.lines, [`PASS stub ${app}`]);
  // The call's own argument rules are met before any step runs: a relative path, both or neither file, a project with no sfdx-project.json.
  for (const [args, why] of [[{ checksFile: 'checks/ok.json' }, /checksFile must be an absolute path/], [{ checks: [{}], project: 'app' }, /checks need project/],
    [{ checksFile: '/abs/ok.json', checks: [{}] }, /not both/], [{}, /not neither/], [{ checksFile: '/abs/ok.json', project: app }, /project goes with checks/], [{ checks: [{}], project: dir }, /checks need project/]]) {
    const out = await call('sf_run_route', { steps: [{ tool: 'sf_open_tab', args: { tab: 'SfUi_Vf' } }, { tool: 'sf_verify_checks', args }] });
    assert.deepEqual([out.body.code, out.body.message.startsWith('BAD_ARGS: step 1 sf_verify_checks: '), why.test(out.body.message)], ['BAD_ARGS', true, true], JSON.stringify(out.body));
  }
  const red = await step({ checksFile: '/abs/red.json' });
  assert.deepEqual([red.body.code, red.body.evidence.code, red.body.evidence.evidence.lines], ['ROUTE_STEP_FAILED', 'VERIFY_NOT_GREEN', ['FAIL stub /abs/red.json']], JSON.stringify(red.body));
  for (const [file, message] of [['/abs/notrun.json', 'verdict not run: stub: git diffs past 60 s'], ['/abs/none.json', 'verdict nothing checked: no check passed'], ['/abs/timed.json', 'verdict not run: changed 0, covered 0']]) { // timed: the time line is never the reason
    const out = await step({ checksFile: file });
    assert.deepEqual([out.body.evidence.code, out.body.evidence.error], ['VERIFY_NOT_RUN', `VERIFY_NOT_RUN: ${message}`], JSON.stringify(out.body));
  }
  const org = await step({ org: 'other', checksFile: '/abs/ok.json' });
  assert.deepEqual([org.body.code, /org/.test(org.body.message)], ['BAD_ARGS', true], 'a step leaves out org');
  const since = await step({ since: 'origin/main', checksFile: '/abs/ok.json' });
  assert.deepEqual([since.body.code, /since/.test(since.body.message)], ['BAD_ARGS', true], 'a step takes no since');
  // Called by itself, org is required and a red verdict is the answer, not an error.
  await assert.rejects(call('sf_verify_checks', { checksFile: '/abs/ok.json' }), /MCP error/, 'the input schema refuses a call with no org');
  const alone = await call('sf_verify_checks', { org: 'other', checksFile: '/abs/red.json' });
  assert.deepEqual([alone.isError, alone.body.verdict, alone.body.lines], [false, 'red', ['FAIL other /abs/red.json']]);
});

// A route step meets its tool's schema made strict: a key the tool does not take is refused before step 0 runs.
test('sf_run_route refuses a step with a key its tool does not take, as BAD_ARGS naming the step', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const route = (args) => call('sf_run_route', { steps: [{ tool: 'sf_open_tab', args }] });
  assert.equal((await route({ tab: 'SfUi_Vf' })).isError, false, 'control: the step without the key runs');
  const r = await route({ tab: 'SfUi_Vf', bogus: 1 });
  assert.deepEqual([r.isError, r.body.code, r.body.evidence], [true, 'BAD_ARGS', { step: 0, tool: 'sf_open_tab' }], JSON.stringify(r.body));
});

// The step schema is the call's with since omitted, and strict, so since is refused, not dropped.
test('an sf_verify_checks route step with since is refused as BAD_ARGS naming the step', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const route = (args) => call('sf_run_route', { steps: [{ tool: 'sf_verify_checks', args }] });
  assert.equal((await route({ checksFile: '/abs/ok.json' })).isError, false, 'control: the step without since runs');
  const r = await route({ since: 'origin/main', checksFile: '/abs/ok.json' });
  assert.deepEqual([r.isError, r.body.code, r.body.evidence], [true, 'BAD_ARGS', { step: 0, tool: 'sf_verify_checks' }], JSON.stringify(r.body));
});

test('a verify call is captured with no org and a path relative to the catalogue, which sf_combinations gives back absolute', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  const abs = { tool: 'sf_verify_checks', args: { checksFile: path.join(dir, 'checks', 'ok.json') } };
  const verify = { tool: 'sf_verify_checks', args: { checksFile: path.join('checks', 'ok.json') } };
  // A call with since checked what a git diff picked, not the whole file a replay would run: it is not captured.
  const since = await run(call, 'Verify since', 'PASS', [['sf_verify_checks', { org: 'stub', since: 'origin/main', ...abs.args }], open, ['sf_api', check]]);
  assert.equal(since.body.route.saved, true, JSON.stringify(since.body));
  assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: check }]);
  const first = await run(call, 'Verify first', 'PASS', [['sf_verify_checks', { org: 'stub', ...abs.args }], open, ['sf_api', check]]);
  assert.equal(first.body.route.saved, true, JSON.stringify(first.body));
  assert.deepEqual(saved()[1].route, [verify, opened, { tool: 'sf_api', args: check }]);
  const routed = await run(call, 'Verify routed', 'PASS', [['sf_run_route', { steps: [opened, abs, { tool: 'sf_api', args: check }] }]]);
  assert.equal(routed.body.route.saved, true, JSON.stringify(routed.body));
  assert.deepEqual(saved()[2].route, [opened, verify, { tool: 'sf_api', args: check }]);
  // sf_save_route stores it the same way, and a path outside the catalogue's folder climbs out of it.
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-proj-'));
  t.after(() => fs.rmSync(project, { recursive: true }));
  fs.writeFileSync(path.join(project, 'sfdx-project.json'), '{}');
  const out = await call('sf_save_route', { id: 'v@x', component: 'v', container: 'x', interaction: 'i', task: 't', requirement: 'r',
    route: [opened, { tool: 'sf_verify_checks', args: { checks: [{}], project } }] });
  assert.equal(out.isError, false, JSON.stringify(out.body));
  assert.deepEqual(saved()[3].route[1].args, { checks: [{}], project: path.join('..', path.basename(project)) });
  // A verify path is never a placeholder: refused on save and on a run, before any step, and nothing is stored.
  const held = await call('sf_save_route', { id: 'h@x', component: 'h', container: 'x', interaction: 'i', task: 't', requirement: 'r', needs: ['checks'],
    route: [opened, { tool: 'sf_verify_checks', args: { checksFile: '{{checks}}' } }] });
  assert.equal(held.body.code, 'BAD_ARGS', JSON.stringify(held.body));
  assert.equal(saved().length, 4);
  const ref = await call('sf_run_route', { steps: [opened, { tool: 'sf_verify_checks', args: { checksFile: path.join(dir, '{{step0.recordId}}.json') } }] });
  assert.deepEqual([ref.body.code, ref.body.evidence.step, ref.body.evidence.done], ['BAD_ARGS', 1, undefined], JSON.stringify(ref.body));
  assert.match(ref.body.message, /checksFile must be an absolute path/);
  // Loaded, each comes back absolute from the catalogue's folder, so the route runs as sf_combinations gives it.
  const listed = (await call('sf_combinations', { component: 'v@x' })).body.combinations[0];
  assert.deepEqual(listed.route[1].args, { checks: [{}], project });
  const first0 = (await call('sf_combinations', { component: idOf('Verify first') })).body.combinations[0];
  assert.deepEqual(first0.route[0], abs);
  assert.equal((await call('sf_run_route', { steps: first0.route })).isError, false, 'a listed route runs as given');
});

test('each verify step in a route counts against the session\'s budget, as a direct call does', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { started: false });
  await call('sf_start', { org: 'stub', budget: 4 });
  const verify = { tool: 'sf_verify_checks', args: { checksFile: '/abs/ok.json' } };
  assert.equal((await call('sf_run_route', { steps: [verify, verify] })).isError, false);
  // The route would be call 4 and its step 5: refused before its first step, which would have saved a record.
  const spent = await call('sf_run_route', { steps: [opened, { tool: 'sf_save', args: {} }, verify] });
  assert.deepEqual([spent.body.code, spent.body.evidence], ['BUDGET_SPENT', { used: 3, budget: 4 }], JSON.stringify(spent.body));
  assert.equal((await call('sf_whoami')).isError, false, 'the refusal spent nothing');
  // A budget refusal is not a tool error, so sf_end lists none.
  const end = (await call('sf_end')).body;
  assert.deepEqual([end.calls, end.improvements], [{ used: 4, budget: 4 }, undefined], JSON.stringify(end));
});

test('a verify step runs on the ledger\'s org with no live browser', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { org: 'closed' });
  const out = await call('sf_run_route', { steps: [{ tool: 'sf_verify_checks', args: { checksFile: '/abs/ok.json' } }] });
  assert.deepEqual(out.body.last?.lines, ['PASS closed /abs/ok.json'], JSON.stringify(out.body));
  const page = await call('sf_run_route', { steps: [{ tool: 'sf_page_snapshot' }] });
  assert.equal(page.body.evidence?.code, 'NO_SESSION', 'control: a step that needs the browser fails');
});

test('a verify step runs on the ledger its route started on, not the next run\'s', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { started: false });
  await call('sf_start', { org: 'stub', budget: 10 });
  const ok = { tool: 'sf_verify_checks', args: { checksFile: '/abs/ok.json' } };
  const route = call('sf_run_route', { steps: [{ tool: 'sf_verify_checks', args: { checksFile: '/abs/slow.json' } }, ok] });
  await new Promise((r) => setTimeout(r, 300)); // the first step is waiting on its validate
  await call('sf_end');
  await call('sf_start', { org: 'other', budget: 10 });
  const out = await route;
  assert.deepEqual(out.body.last?.lines, ['PASS stub /abs/ok.json'], JSON.stringify(out.body));
  assert.deepEqual((await call('sf_end')).body.calls, { used: 0, budget: 10 }, 'the next run was charged nothing');
});

test('a verify call whose verdict is not green is not captured', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const end = await run(call, 'Verify red', 'PASS', [['sf_verify_checks', { org: 'stub', checksFile: '/abs/red.json' }], open, ['sf_api', check]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: check }]);
});

test('before the page opens, a verify call repeated with the same args is kept once', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  const a = { org: 'stub', checksFile: path.join(dir, 'a.json') };
  const b = { org: 'stub', checksFile: path.join(dir, 'b.json') };
  const end = await run(call, 'Verify retried', 'PASS', [['sf_verify_checks', a], ['sf_verify_checks', b], ['sf_verify_checks', a], open, ['sf_api', check]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route.map((x) => x.args.checksFile), ['b.json', 'a.json', undefined, undefined]);
});

test('before the page opens, a verify call repeated with the same args in another key order is kept once', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{}');
  const a = { org: 'stub', project: dir, checks: [{ id: 'c', kind: 'record' }] };
  const b = { checks: [{ kind: 'record', id: 'c' }], project: dir, org: 'stub' }; // the same call, keys in another order at every level
  const end = await run(call, 'Verify reordered', 'PASS', [['sf_verify_checks', a], ['sf_verify_checks', b], open, ['sf_api', check]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route.map((x) => x.tool), ['sf_verify_checks', 'sf_open_tab', 'sf_api'], JSON.stringify(saved()[0].route));
});

test('before the page opens, a verify call with only or a persona\'s sets in another order is kept once; another array order is not', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{}');
  const args = (only, sets, covers = ['fields/A', 'fields/B']) => ({ org: 'stub', project: dir, only, checks: [{ id: 'c', kind: 'grants', covers, persona: { profile: 'P', permissionSets: sets } }] });
  const end = await run(call, 'Verify sets reordered', 'PASS', [['sf_verify_checks', args(['c', 'd'], ['S1', 'S2'])], ['sf_verify_checks', args(['d', 'c'], ['S2', 'S1'])], open, ['sf_api', check]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route.map((x) => x.tool), ['sf_verify_checks', 'sf_open_tab', 'sf_api'], JSON.stringify(saved()[0].route));
  const other = await run(call, 'Verify covers reordered', 'PASS', [['sf_verify_checks', args(['c'], ['S1'])], ['sf_verify_checks', args(['c'], ['S1'], ['fields/B', 'fields/A'])], open, ['sf_api', check]]);
  assert.equal(other.body.route.saved, true, JSON.stringify(other.body));
  assert.deepEqual(saved()[1].route.map((x) => x.tool), ['sf_verify_checks', 'sf_verify_checks', 'sf_open_tab', 'sf_api'], 'control: covers order is kept, so two steps');
});

test('the session\'s last green verify, run before any plan, leads every route saved until a start on another org', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  const args = { org: 'stub', checksFile: path.join(dir, 'access.json') };
  const verify = { tool: 'sf_verify_checks', args: { checksFile: 'access.json' } };
  const route = [opened, { tool: 'sf_api', args: check }];
  await call('sf_verify_checks', args); // before the plan: no steps are captured yet
  assert.equal((await run(call, 'Access A', 'PASS', [open, ['sf_api', check]])).body.route.saved, true);
  assert.deepEqual(saved()[0].route, [verify, ...route]);
  assert.deepEqual((await run(call, 'Access B', 'PASS', [open, ['sf_api', check]])).body.route.saved, true, 'a second scenario, after an end');
  assert.deepEqual(saved()[1].route, [verify, ...route]);
  // A route that already holds the same verify, before or after its page, holds it once.
  await run(call, 'Access C', 'PASS', [['sf_verify_checks', { checksFile: args.checksFile, org: 'stub' }], open, ['sf_api', check]]);
  assert.deepEqual(saved()[2].route, [verify, ...route]);
  await run(call, 'Access D', 'PASS', [open, ['sf_verify_checks', args], ['sf_api', check]]);
  assert.deepEqual(saved()[3].route, [opened, verify, { tool: 'sf_api', args: check }]);
  // A red verify or one with since is not kept, so the green one still leads.
  await call('sf_verify_checks', { org: 'stub', checksFile: path.join(dir, 'red.json') });
  await call('sf_verify_checks', { ...args, checksFile: path.join(dir, 'since.json'), since: 'origin/main' });
  const e = await run(call, 'Access E', 'PASS', [open, ['sf_api', check]]);
  assert.equal(e.body.route.saved, true, JSON.stringify(e.body));
  assert.deepEqual(saved()[4].route, [verify, ...route]);
  // Each check runs as its own persona, so a login keeps it; a start back on the same org does too.
  assert.equal((await call('sf_login_as', { user: '005other' })).isError, false);
  await run(call, 'Access F', 'PASS', [open, ['sf_api', check]]);
  assert.deepEqual(saved()[5].route, [verify, ...route], JSON.stringify(saved()[5].route));
  await call('sf_start', { org: 'stub' });
  await run(call, 'Access G', 'PASS', [open, ['sf_api', check]]);
  assert.deepEqual(saved()[6].route, [verify, ...route], JSON.stringify(saved()[6].route));
  await call('sf_start', { org: 'other', session: 'default' }); // a start on another org drops it
  await run(call, 'Access H', 'PASS', [open, ['sf_api', check]]);
  assert.deepEqual(saved()[7].route, route, JSON.stringify(saved()[7].route));
});

test('in the agent\'s order, verify then sf_login_as then the plan, every route is led by the check', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  await call('sf_verify_checks', { org: 'stub', checksFile: path.join(dir, 'access.json') });
  assert.equal((await call('sf_login_as', { user: '005other' })).isError, false);
  for (const title of ['Persona A', 'Persona B']) {
    const end = await run(call, title, 'PASS', [open, ['sf_api', check]]);
    assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  }
  assert.deepEqual(saved().map((x) => x.route[0]), [1, 2].map(() => ({ tool: 'sf_verify_checks', args: { checksFile: 'access.json' } })));
});

test('a verify inside an open scenario, or one with only, does not replace the kept check', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  const access = { tool: 'sf_verify_checks', args: { checksFile: 'access.json' } };
  const route = [opened, { tool: 'sf_api', args: check }];
  await call('sf_verify_checks', { org: 'stub', checksFile: path.join(dir, 'access.json') });
  const inside = await run(call, 'Narrow inside', 'PASS', [['sf_verify_checks', { org: 'stub', checksFile: path.join(dir, 'narrow.json') }], open, ['sf_api', check]]);
  assert.equal(inside.body.route.saved, true, JSON.stringify(inside.body));
  assert.deepEqual(saved()[0].route, [access, { tool: 'sf_verify_checks', args: { checksFile: 'narrow.json' } }, ...route], 'its own call stays in its route');
  await run(call, 'After inside', 'PASS', [open, ['sf_api', check]]);
  assert.deepEqual(saved()[1].route, [access, ...route], JSON.stringify(saved()[1].route));
  await call('sf_verify_checks', { org: 'stub', checksFile: path.join(dir, 'only.json'), only: ['c'] });
  await run(call, 'After only', 'PASS', [open, ['sf_api', check]]);
  // A call between scenarios is the next one's own step, so it stays, after the kept check.
  assert.deepEqual(saved()[2].route, [access, { tool: 'sf_verify_checks', args: { checksFile: 'only.json', only: ['c'] } }, ...route], JSON.stringify(saved()[2].route));
});

test('a green verify on another org than the session\'s leads no route', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  assert.equal((await call('sf_verify_checks', { org: 'other', checksFile: path.join(dir, 'access.json') })).body.verdict, 'green');
  const end = await run(call, 'Other org check', 'PASS', [open, ['sf_api', check]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: check }], JSON.stringify(saved()[0].route));
});

// A verify call the stub holds until the test releases it, and whether it has answered.
const held = async (call, dir, title) => {
  const file = path.join(dir, `${title}-held.json`);
  const state = { pending: true };
  const settle = () => { state.pending = false; };
  const out = call('sf_verify_checks', { org: 'stub', checksFile: file }).then((r) => (settle(), r), (e) => { settle(); throw e; });
  out.catch(() => {}); // the error is surfaced below, or by release
  const deadline = Date.now() + 5000; // a stub that never holds it fails the test, not hangs the file
  while (!fs.existsSync(`${file}.started`)) {
    if (!state.pending) { await out; throw new Error(`the verify ${title} answered before the stub held it`); } // a rejection throws its own error
    if (Date.now() > deadline) throw new Error(`the stub did not hold the verify ${title} within 5 s`);
    await new Promise((r) => setTimeout(r, 10));
  }
  return { state, release: () => { fs.writeFileSync(`${file}.go`, ''); return out; } };
};

test('the org is compared by username: an alias of the session\'s org keeps the check, an alias that cannot be read does not', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  const verify = { tool: 'sf_verify_checks', args: { checksFile: 'access.json' } };
  const route = [opened, { tool: 'sf_api', args: check }];
  await call('sf_verify_checks', { org: 'stub-alias', checksFile: path.join(dir, 'access.json') });
  await run(call, 'By alias', 'PASS', [open, ['sf_api', check]]);
  assert.deepEqual(saved()[0].route, [verify, ...route], JSON.stringify(saved()[0].route));
  assert.equal((await call('sf_start', { org: 'stub-alias' })).isError, false); // the same org by its alias keeps it
  await run(call, 'Start by alias', 'PASS', [open, ['sf_api', check]]);
  assert.deepEqual(saved()[1].route, [verify, ...route], JSON.stringify(saved()[1].route));
  const { call: call2, saved: saved2, dir: dir2 } = await serve(t);
  const unread = await call2('sf_verify_checks', { org: 'unresolvable', checksFile: path.join(dir2, 'access.json') });
  assert.deepEqual([unread.isError, unread.body.verdict], [false, 'green'], 'an alias that cannot be read is answered, not an error');
  await run(call2, 'Unresolved', 'PASS', [open, ['sf_api', check]]);
  assert.deepEqual(saved2()[0].route, route, JSON.stringify(saved2()[0].route));
});

test('a verify still running when sf_start moves the session to another org leads no route', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  const v = await held(call, dir, 'start');
  assert.equal((await call('sf_start', { org: 'other', session: 'default' })).isError, false);
  assert.equal(v.state.pending, true, 'control: the verify had not answered when the start returned');
  assert.equal((await v.release()).body.verdict, 'green', 'control: the verify itself went green');
  const end = await run(call, 'Start mid verify', 'PASS', [open, ['sf_api', check]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: check }], JSON.stringify(saved()[0].route));
});

test('a verify started inside a scenario that ends before it answers is not kept', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  await call('sf_scenario', { plan: [{ title: 'Inside', kind: 'positive' }] });
  await call('sf_scenario', { start: 'Inside' });
  const v = await held(call, dir, 'inside');
  await call(...open);
  await call('sf_api', check);
  assert.equal((await call('sf_scenario', { end: 'Inside', result: 'PASS' })).body.route.saved, true);
  assert.equal(v.state.pending, true, 'control: the verify had not answered when the scenario ended');
  assert.equal((await v.release()).body.verdict, 'green');
  await run(call, 'After inside', 'PASS', [open, ['sf_api', check]]);
  assert.deepEqual(saved()[1].route, [opened, { tool: 'sf_api', args: check }], JSON.stringify(saved()[1].route));
});

test('a verify that answers while a scenario is open is not kept', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  await call('sf_scenario', { plan: [{ title: 'Opened mid verify', kind: 'positive' }, { title: 'After it', kind: 'positive' }] });
  const v = await held(call, dir, 'answered');
  await call('sf_scenario', { start: 'Opened mid verify' });
  assert.equal((await v.release()).body.verdict, 'green');
  await call(...open);
  await call('sf_api', check);
  assert.equal((await call('sf_scenario', { end: 'Opened mid verify', result: 'PASS' })).body.route.saved, true);
  await run(call, 'After it', 'PASS', [open, ['sf_api', check]], false);
  assert.deepEqual(saved()[1].route, [opened, { tool: 'sf_api', args: check }], JSON.stringify(saved()[1].route));
});

test('a restart of the live session on the same org keeps the check and the open scenario; another org drops both', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  const verify = { tool: 'sf_verify_checks', args: { checksFile: 'access.json' } };
  const route = [opened, { tool: 'sf_api', args: check }];
  await call('sf_verify_checks', { org: 'stub', checksFile: path.join(dir, 'access.json') });
  await call('sf_scenario', { plan: [{ title: 'Live', kind: 'positive' }, { title: 'Elsewhere', kind: 'positive' }, { title: 'Next', kind: 'positive' }] });
  await call('sf_scenario', { start: 'Live' });
  assert.equal((await call('sf_start', { org: 'stub' })).isError, false); // a live restart: the run goes on
  await call(...open);
  await call('sf_api', check);
  const live = await call('sf_scenario', { end: 'Live', result: 'PASS' });
  assert.equal(live.body.route?.saved, true, JSON.stringify(live.body));
  assert.deepEqual(saved()[0].route, [verify, ...route], JSON.stringify(saved()[0].route));
  await call('sf_scenario', { start: 'Elsewhere' });
  assert.equal((await call('sf_start', { org: 'other', session: 'default' })).isError, false); // another org: a new run
  const next = await call('sf_scenario', { start: 'Next' });
  assert.equal(next.isError, false, JSON.stringify(next.body));
});

test('a same-org restart with no live browser keeps the open scenario, which still judges its records, and drops the check', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  await call('sf_verify_checks', { org: 'stub', checksFile: path.join(dir, 'access.json') });
  await call('sf_scenario', { plan: [{ title: 'Recover', kind: 'positive' }, { title: 'After recover', kind: 'positive' }] });
  await call('sf_scenario', { start: 'Recover' });
  await call(...open);
  await call('sf_api', check);
  assert.equal((await call('sf_start', { org: 'slowlogin', session: 'default' })).isError, true, 'control: the failed start leaves no browser');
  assert.equal((await call('sf_start', { org: 'stub' })).isError, false); // the documented recovery: the same id again
  assert.equal((await call('sf_scenario', { start: 'After recover' })).body.evidence?.open, 'Recover', 'the scenario is still open');
  const end = await call('sf_scenario', { end: 'Recover', result: 'PASS' });
  assert.deepEqual([end.isError, end.body.verdict, end.body.checks?.length], [false, 'PASS', 1], JSON.stringify(end.body));
  await run(call, 'After recover', 'PASS', [open, ['sf_api', check]], false);
  assert.deepEqual(saved().at(-1).route, [opened, { tool: 'sf_api', args: check }], 'no live browser: the check is run again');
});

test('a restart over a browser that closed is not live: the check goes', { timeout: 30_000 }, async (t) => {
  for (const dead of ['closed-stub', 'shut-stub']) { // the stub org with a disconnected browser, or a closed page
    const { call, saved, dir } = await serve(t, { org: dead });
    await call('sf_verify_checks', { org: 'stub', checksFile: path.join(dir, 'access.json') });
    assert.equal((await call('sf_start', { org: 'stub' })).isError, false);
    const end = await run(call, `After ${dead}`, 'PASS', [open, ['sf_api', check]]);
    assert.equal(end.body.route?.saved, true, JSON.stringify(end.body));
    assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: check }], `${dead}: ${JSON.stringify(saved()[0].route)}`);
  }
});

test('a verify a whole scenario opened and closed around is not kept', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  await call('sf_scenario', { plan: [{ title: 'Blink', kind: 'positive' }, { title: 'After blink', kind: 'positive' }] });
  const v = await held(call, dir, 'blink');
  await call('sf_scenario', { start: 'Blink' });
  await call('sf_scenario', { end: 'Blink', result: 'PASS' });
  assert.equal(v.state.pending, true, 'control: the verify had not answered when the scenario ended');
  assert.equal((await v.release()).body.verdict, 'green');
  await run(call, 'After blink', 'PASS', [open, ['sf_api', check]], false);
  assert.deepEqual(saved().at(-1).route, [opened, { tool: 'sf_api', args: check }], JSON.stringify(saved().at(-1).route));
});

test('a verify from a run that died, answering after the same-org start that dropped the check, is not kept', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  const v = await held(call, dir, 'dead');
  assert.equal((await call('sf_start', { org: 'slowlogin', session: 'default' })).isError, true, 'control: the failed start leaves no browser');
  assert.equal((await call('sf_start', { org: 'stub' })).isError, false);
  assert.equal(v.state.pending, true, 'control: the verify had not answered when the start returned');
  assert.equal((await v.release()).body.verdict, 'green');
  await run(call, 'After dead run', 'PASS', [open, ['sf_api', check]]);
  assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: check }], JSON.stringify(saved()[0].route));
});

test('usernames compare without case', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  await call('sf_verify_checks', { org: 'STUB', checksFile: path.join(dir, 'access.json') });
  await run(call, 'Upper case', 'PASS', [open, ['sf_api', check]]);
  assert.deepEqual(saved()[0].route[0], { tool: 'sf_verify_checks', args: { checksFile: 'access.json' } }, JSON.stringify(saved()[0].route));
});

test('a red verify or one with since, run before any plan, leads no route', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  await call('sf_verify_checks', { org: 'stub', checksFile: path.join(dir, 'red.json') });
  const red = await run(call, 'Red first', 'PASS', [open, ['sf_api', check]]);
  assert.equal(red.body.route.saved, true, JSON.stringify(red.body));
  assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: check }]);
  await call('sf_verify_checks', { org: 'stub', checksFile: path.join(dir, 'ok.json'), since: 'origin/main' });
  const since = await run(call, 'Since first', 'PASS', [open, ['sf_api', check]]);
  assert.equal(since.body.route.saved, true, JSON.stringify(since.body));
  assert.deepEqual(saved()[1].route, [opened, { tool: 'sf_api', args: check }]);
});

test('a failed sf_run_route leaves none of its steps behind', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  await call('sf_scenario', { plan: [{ title: 'Retry', kind: 'positive' }] });
  await call('sf_scenario', { start: 'Retry' });
  const failed = await call('sf_run_route', { steps: [{ tool: 'sf_api', args: { path: '/string' } }, { tool: 'sf_api', args: { path: '/fails' } }] });
  assert.equal(failed.body.code, 'ROUTE_STEP_FAILED');
  await call(...open);
  await call('sf_api', check);
  assert.equal((await call('sf_scenario', { end: 'Retry', result: 'PASS' })).body.route.saved, true);
  assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: check }]);
});

test('sf_login_as empties the steps; sf_scenario and sf_screenshot are never captured', { timeout: 30_000 }, async (t) => {
  const { call, saved, dir } = await serve(t);
  await call('sf_scenario', { start: 'Persona' });
  await call(...open);
  await call('sf_api', { path: '/list' });
  assert.equal((await call('sf_login_as', { user: '005other' })).isError, false);
  await call('sf_screenshot', { path: path.join(dir, 'a.png') });
  await call('sf_scenario', { plan: [{ title: 'x', kind: 'positive' }] });
  await call(...open);
  await call('sf_api', check);
  const end = await call('sf_scenario', { end: 'Persona', result: 'PASS' });
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: check }]);
  assert.match(end.body.route.id, /~read-only~probe-read$/);
});

test('a second end of the same title is DUPLICATE_ID with the id and replay already there', { timeout: 30_000 }, async (t) => {
  const { call, saved, file } = await serve(t);
  await run(call, 'Twice', 'PASS', [open, ['sf_api', check]]);
  const again = await run(call, 'Twice', 'PASS', [open, ['sf_api', check]]);
  const id = idOf('Twice');
  const { message, ...rest } = again.body.route;
  assert.deepEqual(rest, { saved: false, reason: 'DUPLICATE_ID', id, replay: replayOf(file, id) });
  assert.match(message, /already in/);
  assert.equal(saved().length, 1);
});

test('with no SF_TESTER_COMBINATIONS the end succeeds and says NO_CATALOGUE', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { catalogue: false });
  const end = await run(call, 'Nowhere', 'PASS', [open, ['sf_api', check]]);
  const { message, ...rest } = end.body.route;
  assert.deepEqual([end.isError, rest], [false, { saved: false, reason: 'NO_CATALOGUE' }]);
  assert.match(message, /sf_start[^]*SF_TESTER_COMBINATIONS/, 'the sf_start parameter is named first');
  assert.equal((await call('sf_api', { path: '/reads' })).body.reads, 0); // no page or persona read was paid for it
  assert.equal('improvements' in (await call('sf_end')).body, false); // a coded refusal is not a bug to list
});

test('the replay command runs from any folder and survives an apostrophe in the catalogue path or the org', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t, { prefix: "sf-o'route-", org: "o'neil@x.com" });
  const { replay } = (await run(call, 'Quoted', 'PASS', [open, ['sf_api', check]])).body.route;
  // The shell reads each quoted word back as the path it was made from.
  const words = replay.match(/^node (.+) replay --catalogue (.+) --org (.+) --only '\^quoted-[0-9a-f]{6}@scenario\$'$/);
  const unquote = (word) => execFileSync('sh', ['-c', `printf %s ${word}`], { encoding: 'utf8' });
  assert.deepEqual([unquote(words[1]), unquote(words[2]), unquote(words[3])], [fs.realpathSync(cli), file, "o'neil@x.com"]);
  assert.ok(file.includes("'") && path.isAbsolute(unquote(words[1])));
});

test('the app is saved as sf_start or sf_login_as took it, not as the developer name', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { app: 'sf ui app' });
  await run(call, 'In start app', 'PASS', [open, ['sf_api', check]]);
  await call('sf_login_as', { user: '005other', app: 'sf ui console' });
  await run(call, 'In login app', 'PASS', [open, ['sf_api', check]]);
  assert.deepEqual(saved().map((x) => x.app), ['sf ui app', 'sf ui console']);
});

test('appLabel is saved in place of the developer name sf_start or sf_login_as opened', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { started: false });
  await call('sf_start', { org: 'stub', app: 'SfUi_App', appLabel: 'SF UI App' });
  await run(call, 'Label at start', 'PASS', [open, ['sf_api', check]]);
  await call('sf_login_as', { user: '005other', app: 'SfUi_Console', appLabel: 'SF UI Console' });
  await run(call, 'Label at login', 'PASS', [open, ['sf_api', check]]);
  await call('sf_start', { org: 'stub', appLabel: 'SF UI App' }); // no app: nothing opened, so no label either
  await run(call, 'Label alone', 'PASS', [open, ['sf_api', check]]);
  assert.deepEqual(saved().map((x) => x.app), ['SF UI App', 'SF UI Console', undefined]);
});

test('an app sf_login_as could not open leaves a route with no app, until one opens', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { app: 'sf ui app' });
  const login = await call('sf_login_as', { user: '005other', app: 'No Such App' });
  assert.deepEqual([login.isError, login.body.code], [true, 'APP_UNAVAILABLE']);
  await run(call, 'After a failed app', 'PASS', [open, ['sf_api', check]]);
  assert.equal('app' in saved()[0], false); // not the app that failed, not the sf_start one, and not a guess
  await call('sf_start', { org: 'stub', app: 'sf ui app' }); // control: a start takes the null back too
  await run(call, 'After a start', 'PASS', [open, ['sf_api', check]]);
  assert.equal(saved()[1].app, 'sf ui app');
  assert.equal((await call('sf_login_as', { user: '005other', app: 'crash' })).isError, true); // not an SfUiError
  await run(call, 'After a crash', 'PASS', [open, ['sf_api', check]]);
  assert.equal('app' in saved()[2], false);
  const kept = await call('sf_login_as', { user: '005other' }); // no app: the session's app opens again
  assert.equal(kept.body.appKept, true, JSON.stringify(kept.body));
  await run(call, 'After the kept app', 'PASS', [open, ['sf_api', check]]);
  assert.equal(saved()[3].app, 'sf ui app'); // a kept app that opens ends it too, under the label sf_start took
  await call('sf_login_as', { user: '005other', app: 'No Such App' });
  assert.equal((await call('sf_login_as', { user: '005other', app: 'sf ui console' })).isError, false);
  await run(call, 'After an app that opens', 'PASS', [open, ['sf_api', check]]);
  assert.equal(saved()[4].app, 'sf ui console'); // an app that opens takes the null back
});

test('a plan sent before sf_start is kept, so the run is captured', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { started: false });
  await call('sf_scenario', { plan: [{ title: 'Early plan', kind: 'positive', requirement: 'Close a Case' }] });
  await call('sf_start', { org: 'stub' });
  const end = await run(call, 'Early plan', 'PASS', [open, ['sf_api', check]], false);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.equal(saved()[0].requirement, 'Close a Case');
});

test('every id carries a hash of the title, so titles that slug alike or not at all keep ids of their own', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const titles = ['Save: ok', 'Save ok', '中文 1', '日本語 1', '🙂🙂'];
  const ids = [];
  for (const title of titles) ids.push((await run(call, title, 'PASS', [open, ['sf_api', check]])).body.route.id);
  assert.deepEqual(ids, titles.map(idOf));
  assert.deepEqual(ids.map((id) => id.replace(/-[0-9a-f]{6}@scenario$/, '')), ['save-ok', 'save-ok', '1', '1', 'scenario']); // written out, not from slug
  assert.equal(new Set(ids).size, titles.length);
  assert.deepEqual(saved().map((x) => x.component), ids.map((id) => id.replace('@scenario', '')));
});
test('a persona the page read already names is not read again', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { env: { STUB_READ_PERSONA: '1' } });
  await call('sf_scenario', { plan: [{ title: 'As reader', kind: 'positive' }] });
  await call('sf_scenario', { start: 'As reader' });
  await call('sf_login_as', { user: '005other' });
  await call(...open);
  await call('sf_api', check);
  const end = await call('sf_scenario', { end: 'As reader', result: 'PASS' });
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].validity.persona, { profile: 'Read Only', permissionSets: ['Probe_Read'] });
});

test('a save that throws keeps its message, and a non-SfUiError is listed by sf_end', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { broken: true });
  const end = await run(call, 'Broken', 'PASS', [open, ['sf_api', check]]);
  assert.equal(end.isError, false);
  assert.deepEqual([end.body.route.saved, end.body.route.reason], [false, 'EISDIR']);
  assert.match(end.body.route.message, /EISDIR/);
  const [noted] = (await call('sf_end')).body.improvements.errors;
  assert.deepEqual([noted.tool, noted.code], ['sf_scenario', 'EISDIR']);
  assert.match(noted.message, /EISDIR/);
});

test('a call that settles after its scenario ended does not join the next scenario', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  await call('sf_scenario', { plan: [{ title: 'A', kind: 'positive' }, { title: 'B', kind: 'positive' }] });
  await call('sf_scenario', { start: 'A' });
  const slow = call('sf_api', { path: '/slow' }); // answers after 2 s
  await call('sf_scenario', { end: 'A', result: 'FAIL', reason: 'probe' });
  await call('sf_scenario', { start: 'B' });
  await call(...open);
  await call('sf_api', check);
  assert.equal((await slow).isError, false);
  const end = await call('sf_scenario', { end: 'B', result: 'PASS' });
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: check }]);
});
test('a call that settles after sf_login_as does not join the route run as the new user', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  await call('sf_scenario', { plan: [{ title: 'Relogged', kind: 'positive' }] });
  await call('sf_scenario', { start: 'Relogged' });
  const slow = call('sf_api', { path: '/slow' }); // answers after 2 s, after the login
  await call('sf_login_as', { user: '005other' });
  await call(...open);
  await call('sf_api', check);
  assert.equal((await slow).isError, false);
  const end = await call('sf_scenario', { end: 'Relogged', result: 'PASS' });
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: check }]);
});
test('sf_start empties the steps of the session it restarts', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  await call('sf_scenario', { plan: [{ title: 'Restarted', kind: 'positive' }] });
  await call('sf_api', { path: '/string' });
  await call('sf_start', { org: 'stub' });
  const end = await run(call, 'Restarted', 'PASS', [open, ['sf_api', check]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route, [opened, { tool: 'sf_api', args: check }]);
});

test('sf_combinations and sf_improvements are never captured', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const end = await run(call, 'Looked up', 'PASS', [open, ['sf_combinations', {}], ['sf_improvements', {}], ['sf_api', check]]);
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved()[0].route.map((x) => x.tool), ['sf_open_tab', 'sf_api']);
});

test('sf_launch_action returns the toasts of an action that opens no dialog', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const r = await call('sf_launch_action', { recordId: 'a01x', apiName: 'Toast_Only' });
  assert.deepEqual([r.isError, r.body.toasts], [false, [{ type: 'success', title: 'Bumped' }]], JSON.stringify(r.body));
  assert.equal((await call('sf_launch_action', { recordId: 'a01x', apiName: 'Printable_View' })).body.navigated, true); // control: no dialog, no toast
});

test('sf_improvements says how many log lines did not parse, and only when some did', { timeout: 30_000 }, async (t) => {
  const { call, dir } = await serve(t);
  const ok = { area: 'a', kind: 'missing', what: 'w', seen: 1 };
  fs.writeFileSync(path.join(dir, 'imp.jsonl'), `${JSON.stringify(ok)}\n`);
  assert.equal('skipped' in (await call('sf_improvements')).body, false);
  fs.appendFileSync(path.join(dir, 'imp.jsonl'), '{"cut short\n');
  const r = await call('sf_improvements');
  assert.deepEqual([r.body.improvements.length, r.body.skipped], [1, 1], JSON.stringify(r.body));
});

test('sf_scenario is a localFile tool, so a route cannot hold it', { timeout: 30_000 }, async (t) => {
  assert.ok(CLASSES.localFile.includes('sf_scenario'));
  assert.ok(NOT_A_STEP.includes('sf_scenario'));
  const { call } = await serve(t);
  const r = await call('sf_run_route', { steps: [{ tool: 'sf_scenario', args: { start: 'x' } }] });
  assert.deepEqual([r.isError, r.body.code], [true, 'BAD_ARGS']);
});

test('a stale route in a negative scenario takes no remap, and the refusal says to remap in a positive scenario of its own', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const stale = { page: { object: 'Stub__c', flexiPage: 'Stale_Page', flexiPageHash: 'h', formHash: 'f' } };
  await call('sf_scenario', { plan: [{ title: 'Refused', kind: 'negative' }, { title: 'Control', kind: 'positive' }] });
  await call('sf_scenario', { start: 'Refused' });
  const refused = await call('sf_run_route', { steps: [opened], id: 'old@x', validity: stale });
  assert.equal(refused.body.code, 'STALE_ROUTE');
  assert.equal('replaces' in refused.body.evidence, false, 'a negative scenario takes no remap');
  assert.match(refused.body.message, /a negative scenario saves no Draft: remap old@x in a positive scenario planned with replaces: old@x$/);
  await call('sf_scenario', { end: 'Refused', result: 'FAIL', reason: 'probe' });
  await call('sf_scenario', { start: 'Control' });
  const control = await call('sf_run_route', { steps: [opened], id: 'old@x', validity: stale });
  assert.equal(control.body.evidence.replaces, 'old@x', 'control: a positive scenario takes it');
});

test('a negative scenario already planned with replaces gets the same refusal', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const stale = { page: { object: 'Stub__c', flexiPage: 'Stale_Page', flexiPageHash: 'h', formHash: 'f' } };
  await call('sf_scenario', { plan: [{ title: 'Refused', kind: 'negative', replaces: 'old@x' }] });
  await call('sf_scenario', { start: 'Refused' });
  const refused = await call('sf_run_route', { steps: [opened], id: 'old@x', validity: stale });
  assert.equal('replaces' in refused.body.evidence, false);
  assert.match(refused.body.message, /a negative scenario saves no Draft: remap old@x in a positive scenario planned with replaces: old@x$/);
});

test('a stale route with no id in a negative scenario is told to pass its id', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const stale = { page: { object: 'Stub__c', flexiPage: 'Stale_Page', flexiPageHash: 'h', formHash: 'f' } };
  await call('sf_scenario', { plan: [{ title: 'Refused', kind: 'negative' }] });
  await call('sf_scenario', { start: 'Refused' });
  const refused = await call('sf_run_route', { steps: [opened], validity: stale });
  assert.equal(refused.body.code, 'STALE_ROUTE');
  assert.match(refused.body.message, /a negative scenario saves no Draft: pass the route's id so the remap can name it/);
  assert.doesNotMatch(refused.body.message, /replaces: the stale route/);
});

test('a stale route with no id in a positive scenario is told to pass its id, not to plan replaces again', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const stale = { page: { object: 'Stub__c', flexiPage: 'Stale_Page', flexiPageHash: 'h', formHash: 'f' } };
  await call('sf_scenario', { plan: [{ title: 'Remap', kind: 'positive', replaces: 'old@x' }] });
  await call('sf_scenario', { start: 'Remap' });
  const refused = await call('sf_run_route', { steps: [opened], validity: stale });
  assert.equal(refused.body.code, 'STALE_ROUTE');
  assert.match(refused.body.message, /; pass the route's id so the remap can name it$/);
  assert.doesNotMatch(refused.body.message, /plan the scenario with replaces/);
});

test('a remap planned on a scenario that ends NEGATIVE survives a re-plan as positive and saves its Draft', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  await call('sf_scenario', { plan: [{ title: 'Find it', kind: 'negative', replaces: 'old@x' }] });
  const neg = await run(call, 'Find it', 'PASS', [open, ['sf_api', check]], false);
  assert.equal(neg.body.route.reason, 'NEGATIVE');
  const pos = await run(call, 'Find it', 'PASS', [open, ['sf_api', check]]);
  assert.equal(pos.body.route.saved, true, JSON.stringify(pos.body));
  assert.equal(saved()[0].replaces, 'old@x', 'the NEGATIVE end did not clear the remap');
});

test('sf_measure and sf_on_top with expect throw MEASURE_MISMATCH outside the tolerance and return the reading inside it', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const at = (path, value, tolerance) => ({ expect: { path, value, tolerance } });
  assert.equal((await call('sf_measure', { selector: 'x', ...at('elements.0.rect.height', 204, 5) })).isError, false);
  const bad = await call('sf_measure', { selector: 'x', ...at('elements.0.rect.height', 204, 3) });
  assert.deepEqual([bad.isError, bad.body.code, bad.body.evidence.actual], [true, 'MEASURE_MISMATCH', 200]);
  assert.equal((await call('sf_on_top', { ...at('onTop', true) })).isError, false);
  assert.equal((await call('sf_on_top', { ...at('visible', 1) })).body.code, 'MEASURE_MISMATCH');
  assert.equal((await call('sf_measure', { selector: 'x' })).isError, false); // no expect: a reading, as before
});

test('a layout reading, its mismatch, its check and sf_whoami name the display density, and null when the page does not say', { timeout: 30_000 }, async (t) => {
  for (const [env, density] of [[{ STUB_DENSITY: 'Compact' }, 'Compact'], [{}, null]]) {
    const { call } = await serve(t, { env });
    const tall = (value) => ({ selector: 'x', expect: { path: 'elements.0.rect.height', value } });
    const near = (name) => ({ name, expect: { relations: ['sameRow'], to: { name: 'Add' } } });
    await call('sf_scenario', { plan: [{ title: 'Drawn', kind: 'positive' }], start: 'Drawn' });
    for (const [name, args] of [['sf_whoami', {}], ['sf_measure', { selector: 'x' }], ['sf_on_top', {}], ['sf_measure', tall(200)], ['sf_measure', near('High')], ['sf_on_top', { expect: { path: 'onTop', value: true } }]]) {
      const { isError, body } = await call(name, args);
      assert.deepEqual([isError, body.density], [false, density], `${name} ${JSON.stringify(args)}: ${JSON.stringify(body)}`);
    }
    for (const [name, args] of [['sf_measure', tall(1)], ['sf_measure', near('Low')], ['sf_on_top', { expect: { path: 'visible', value: 1 } }]]) {
      const { body } = await call(name, args);
      assert.deepEqual([body.code, body.evidence.density], ['MEASURE_MISMATCH', density], `${name} ${JSON.stringify(args)}: ${JSON.stringify(body)}`);
    }
    const { checks } = (await call('sf_scenario', { end: 'Drawn', result: 'FAIL' })).body;
    assert.deepEqual(checks.map((c) => [c.pass, c.density]), [true, true, true, false, false, false].map((pass) => [pass, density]), JSON.stringify(checks));
  }
});

test('a layout reading over which the page loaded again at another density names none; one on a page that loads first names it', { timeout: 30_000 }, async (t) => {
  for (const [name, args] of [['sf_measure', { selector: 'x' }], ['sf_measure', { name: 'High', expect: { relations: ['sameRow'], to: { name: 'Add' } } }], ['sf_on_top', {}]]) {
    const { call } = await serve(t, { env: { STUB_DENSITY: 'Comfy,Compact,Comfy,,,Compact' } });
    const read = [];
    for (let i = 0; i < 4; i += 1) read.push((await call(name, args)).body.density);
    assert.deepEqual(read, [null, null, 'Compact', 'Compact'], `${name} ${JSON.stringify(args)}`);
  }
});

test('a wait names the density of its page, none when the page loaded again at another, and fails at one though it passes at the other', { timeout: 60_000 }, async (t) => {
  // The text leaves 300 ms after the first look, so the first wait fails and the next one passes. Each wait reads the density twice.
  const gone = (timeoutMs) => ['sf_wait', { text: 'Done', gone: true, timeoutMs }];
  await Promise.all([
    ['Comfy', 'PASS', ['Comfy', 'Comfy']], ['', 'PASS', [undefined, undefined]], ['Comfy,Comfy,Compact', 'FAIL', ['Comfy', 'Compact']], ['Comfy,Compact', 'PASS', [undefined, 'Compact']], [',Compact', 'PASS', ['Compact', 'Compact']],
    ['hang,Comfy', 'PASS', [undefined, 'Comfy']],
  ].map(async ([said, verdict, densities]) => {
    const { call } = await serve(t, { org: 'toasts', env: { STUB_DENSITY: said, STUB_LEAVES: '300' } });
    const { body } = await run(call, 'Leaves', 'PASS', [gone(100), gone(5_000)]);
    assert.deepEqual([body.checks.map((c) => c.pass), body.checks.map((c) => c.density), body.verdict], [[false, true], densities, verdict], `${said}: ${JSON.stringify(body)}`);
  }));
});

test('a field check reads the density of the page it opened only, and a layout reading of a busy page names none', { timeout: 30_000 }, async (t) => {
  const field = ['sf_assert_field', { recordId: '001STUB0000000A', field: 'Name', expected: 'x' }];
  const { call } = await serve(t, { env: { STUB_DENSITY: 'Comfy,Compact' } });
  assert.deepEqual((await run(call, 'Two fields', 'PASS', [field, field])).body.checks.map((c) => c.density), ['Comfy', 'Compact']);
  const busy = await serve(t, { env: { STUB_DENSITY: 'hang,Comfy' } });
  assert.equal((await busy.call('sf_measure', { selector: 'h2' })).body.density, null);
});

test('the end of a scenario waits for the density of a check that ran beside it', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { org: 'toasts', env: { STUB_DENSITY: 'Comfy,late' } });
  await call('sf_scenario', { plan: [{ title: 'Beside', kind: 'positive' }], start: 'Beside' });
  const wait = call('sf_wait', { text: 'Done' });
  await new Promise((done) => { setTimeout(done, 200); }); // the wait has passed, and its second read still runs
  const { body } = await call('sf_scenario', { end: 'Beside', result: 'PASS' });
  await wait;
  assert.deepEqual(body.checks.map((c) => c.density), ['Comfy'], JSON.stringify(body));
});

test('a check that reads no page names no density', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { env: { STUB_DENSITY: 'Comfy' } });
  const { body } = await run(call, 'Two reads', 'PASS', [['sf_api', check], ['sf_assert_field', { recordId: '001STUB0000000A', field: 'Name', expected: 'x', via: 'api' }], ['sf_assert_field', { recordId: '001STUB0000000A', field: 'Name', expected: 'x' }]]);
  assert.deepEqual(body.checks.map((c) => c.density), [undefined, undefined, 'Comfy'], JSON.stringify(body));
});

// Started in an app, so the lookup of sf_whoami is the first one.
test('sf_whoami reads the density once the app lookup has waited for the page', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { app: 'SfUi_App', env: { STUB_DENSITY: ',Compact', STUB_APP_LOADS: '1' } });
  const { body } = await call('sf_whoami');
  assert.deepEqual([body.app?.developerName, body.density], ['SfUi_App', 'Compact'], JSON.stringify(body));
});

test('a scenario that ends PASS with a failed sf_measure is FAIL; one expect holds the route to NO_CHECK without it', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const hold = { selector: 'x', expect: { path: 'elements.0.rect.height', value: 200 } };
  const ok = await run(call, 'Box height holds', 'PASS', [open, ['sf_measure', hold]]);
  assert.equal(ok.body.route.saved, true, JSON.stringify(ok.body));
  assert.equal(saved().at(-1).route.at(-1).args.expect.value, 200);
  const looked = await run(call, 'Box looked at', 'PASS', [open, ['sf_measure', { selector: 'x' }]]);
  assert.deepEqual(looked.body.route, { saved: false, reason: 'NO_CHECK' });
  await call('sf_scenario', { plan: [{ title: 'Box too tall', kind: 'positive' }] });
  const bad = await run(call, 'Box too tall', 'PASS', [open, ['sf_measure', { ...hold, expect: { ...hold.expect, value: 150 } }]], false);
  assert.equal(bad.body.verdict, 'FAIL', JSON.stringify(bad.body));
});

test('a route holding a layout check sets the laptop viewport after its page opens, unless it sets one before the check', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const hold = ['sf_measure', { selector: 'x', expect: { path: 'count', value: 1 } }];
  await run(call, 'Sized by the route', 'PASS', [open, hold]);
  assert.deepEqual(saved().at(-1).route.map((x) => x.tool), ['sf_open_tab', 'sf_viewport', 'sf_measure']);
  assert.deepEqual(saved().at(-1).route[1].args, { width: 1470, height: 956 });
  await run(call, 'Sized by the agent', 'PASS', [open, ['sf_viewport', { width: 800, height: 600 }], hold]);
  assert.deepEqual(saved().at(-1).route.map((x) => x.args.width), [undefined, 800, undefined]);
  await run(call, 'No layout check', 'PASS', [open, ['sf_api', check]]);
  assert.deepEqual(saved().at(-1).route.map((x) => x.tool), ['sf_open_tab', 'sf_api']);
});

test('a route saved after an earlier scenario resized sets the size that is live, not the laptop one', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  await call('sf_viewport', { width: 800, height: 600 }); // an earlier scenario's resize holds for the session
  await run(call, 'Saved at 800', 'PASS', [open, ['sf_measure', { selector: 'x', expect: { path: 'count', value: 1 } }]]);
  assert.deepEqual(saved().at(-1).route[1], { tool: 'sf_viewport', args: { width: 800, height: 600 } });
});

test('a route sets the size its first layout check ran at, not the one live when it is saved', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  await call('sf_viewport', { width: 1000, height: 700 });
  const hold = ['sf_measure', { selector: 'x', expect: { path: 'count', value: 1 } }];
  await run(call, 'Resized after', 'PASS', [open, hold, ['sf_viewport', { width: 800, height: 600 }]]);
  assert.deepEqual(saved().at(-1).route[1], { tool: 'sf_viewport', args: { width: 1000, height: 700 } });
});

test('a route saves when the browser is gone at the end, at the size its check ran at', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { env: { SF_TESTER_IDLE_MS: '50' }, started: false });
  const session = (await call('sf_start', { org: 'stub', session: 'new' })).body.session;
  const on = (args) => ({ ...args, session });
  await call('sf_viewport', on({ width: 1000, height: 700 }));
  await call('sf_scenario', on({ plan: [{ title: 'Reaped', kind: 'positive' }] }));
  await call('sf_scenario', on({ start: 'Reaped' }));
  await call(open[0], on(open[1]));
  await call('sf_measure', on({ selector: 'x', expect: { path: 'count', value: 1 } }));
  await new Promise((r) => setTimeout(r, 200));
  await call('sf_start', { org: 'stub' }); // a start reaps every session idle past the window
  const end = await call('sf_scenario', on({ end: 'Reaped', result: 'PASS' }));
  assert.equal(end.body.route.saved, true, JSON.stringify(end.body));
  assert.deepEqual(saved().at(-1).route[1], { tool: 'sf_viewport', args: { width: 1000, height: 700 } });
});

test('a sf_measure with no expect after the page opens is no check, even when an sf_api before it has one', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const end = await run(call, 'Looks only after open', 'PASS', [['sf_api', check], open, ['sf_measure', { selector: 'x' }]]);
  assert.deepEqual(end.body.route, { saved: false, reason: 'NO_CHECK' }, JSON.stringify(end.body));
  assert.deepEqual(saved(), []);
});

test('expect takes a null value and refuses a negative tolerance', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  assert.equal((await call('sf_measure', { selector: 'x', expect: { path: 'elements.0.clippedBy', value: null } })).body.code, 'MEASURE_MISMATCH'); // the stub's element has no clippedBy: not there is not null
  const bad = await call('sf_run_route', { steps: [{ tool: 'sf_measure', args: { selector: 'x', expect: { path: 'count', value: 1, tolerance: -1 } } }] });
  assert.deepEqual([bad.isError, bad.body.code], [true, 'BAD_ARGS'], JSON.stringify(bad.body)); // a route meets the schema before its first step
});

test('an expect equal to an earlier reading of the same aim is marked weak, not refused; another aim is not', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const hold = (selector) => ['sf_measure', { selector, expect: { path: 'elements.0.rect.height', value: 200 } }];
  const end = await run(call, 'Copied', 'PASS', [['sf_measure', { selector: 'x' }], hold('x'), hold('y')]);
  const [copied, other] = end.body.checks;
  assert.deepEqual([copied.pass, copied.weak, copied.reason], [true, true, 'expect copied from a reading in this run'], JSON.stringify(end.body));
  assert.deepEqual([other.pass, other.weak], [true, undefined]);
});

test('a press of Tab to a control is a check, saved with the page size it ran at', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const reach = (name, more) => ['sf_press', { key: 'Tab', to: { name }, ...more }];
  const shows = { focusShows: true };
  const ok = await run(call, 'Reached', 'PASS', [open, reach('Save'), reach('Save', shows)]);
  assert.deepEqual([ok.body.verdict, ok.body.weak, ok.body.route?.saved], ['PASS', undefined, true], JSON.stringify(ok.body));
  assert.deepEqual(saved().at(-1).route.map((x) => x.tool), ['sf_open_tab', 'sf_viewport', 'sf_press', 'sf_press']);
  assert.deepEqual(saved().at(-1).route.at(-1).args, reach('Save', shows)[1]);
  for (const step of [reach('Out'), reach('Bare', shows)]) assert.equal((await run(call, `Fails ${step[1].to.name}`, 'PASS', [open, step], false)).body.verdict, 'FAIL', step[1].to.name);
  // Not asked for, nothing is said of its focus: the control was reached.
  const bare = (await call(...reach('Bare'))).body;
  assert.deepEqual([bare.presses, bare.focusShows, bare.given], [3, undefined, { key: 'Tab', to: { name: 'Bare' } }]);
  const unsaid = await run(call, 'Ticks', 'PASS', [open, reach('Ticking', shows)], false);
  assert.deepEqual([unsaid.body.weak, unsaid.body.route, unsaid.body.checks.map((c) => [c.pass, c.weak])], [true, { saved: false, reason: 'NO_CHECK' }, [[null, true]]], JSON.stringify(unsaid.body));
});

test('a press of Tab whose focus cannot be told stays in the route, without the check, for the key after it', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const args = { key: 'Tab', to: { name: 'Ticking' } };
  const end = await run(call, 'Opens by Enter', 'PASS', [open, ['sf_press', { ...args, focusShows: true }], ['sf_api', check]]);
  assert.deepEqual([end.body.verdict, end.body.weak, end.body.route?.saved], ['PASS', undefined, true], JSON.stringify(end.body));
  assert.deepEqual(saved().at(-1).route.filter((x) => x.tool === 'sf_press').map((x) => x.args), [args]);
  assert.equal((await call('sf_press', { ...args, focusShows: true })).body.code, 'CANNOT_TELL', 'control: the call itself still throws');
});

test('a press that ends with the focus elsewhere is a failed act, and no step', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const kept = [];
  for (const name of ['Ticking', 'Leaving']) {
    const end = await run(call, name, 'PASS', [open, ['sf_press', { key: 'Tab', to: { name }, focusShows: true }], ['sf_api', check]]);
    assert.equal(end.body.route?.saved, true, JSON.stringify(end.body));
    kept.push(saved().at(-1).route.map((x) => x.tool).includes('sf_press'));
  }
  assert.deepEqual(kept, [true, false]);
});

test('a press that no Tab can hold, or whose to names no control, is refused, in a route before its first step', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  for (const args of [{ key: 'Enter', to: { name: 'Save' } }, { key: 'Tab', focusShows: true }, { key: 'Tab', to: { role: 'button' } }, { key: 'Tab', to: { name: 'Save', selector: 'button' } }]) {
    assert.equal((await call('sf_press', args)).body.code, 'BAD_ARGS', JSON.stringify(args));
    const { body } = await call('sf_run_route', { steps: [opened, { tool: 'sf_press', args }] });
    assert.deepEqual([body.code, body.evidence?.step, body.evidence?.tool], ['BAD_ARGS', 1, 'sf_press'], JSON.stringify(body));
  }
  // To find a component opens its page, which moves the focus the walk starts from: no such key.
  for (const key of ['lwcApiName', 'lwcNth', 'flexiPageApiName']) {
    const { body } = await call('sf_run_route', { steps: [opened, { tool: 'sf_press', args: { key: 'Tab', to: { name: 'Save', [key]: key === 'lwcNth' ? 2 : 'crew' } } }] });
    assert.deepEqual([body.code, body.evidence?.step], ['BAD_ARGS', 1], JSON.stringify(body));
    assert.match(body.message, new RegExp(key), 'the refusal names the key');
  }
});

test('an expect on control or contrast turns its reading on, and one that cannot tell saves no route and proves nothing', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const hold = (selector, key, value) => ['sf_measure', { selector, expect: { path: `elements.0.${key}`, value } }];
  const has = async (args) => { const { elements: [e] } = (await call('sf_measure', { selector: 'x', ...args })).body; return ['control' in e, 'contrast' in e]; };
  assert.deepEqual([await has({}), await has({ control: true }), await has({ contrast: true })], [[false, false], [true, false], [false, true]]);
  const ok = await run(call, 'Readable', 'PASS', [open, hold('x', 'control.role', 'button'), hold('x', 'contrast.ok', true)]);
  assert.deepEqual([ok.body.verdict, ok.body.weak, ok.body.route?.saved], ['PASS', undefined, true], JSON.stringify(ok.body));
  assert.deepEqual(saved().at(-1).route.at(-1).args, hold('x', 'contrast.ok', true)[1]);
  const unsaid = await run(call, 'Over a gradient', 'PASS', [open, hold('.gradient', 'contrast.ok', true)], false);
  assert.deepEqual([unsaid.body.weak, unsaid.body.route, unsaid.body.checks.map((c) => [c.pass, c.weak, c.reason])], [true, { saved: false, reason: 'NO_CHECK' }, [[null, true, 'cannot tell: a gradient']]], JSON.stringify(unsaid.body));
  assert.equal((await call('sf_measure', hold('.gradient', 'contrast.ok', true)[1])).body.code, 'CANNOT_TELL');
  const pale = await run(call, 'Pale', 'PASS', [open, hold('.pale', 'contrast.ok', true)], false);
  assert.equal(pale.body.verdict, 'FAIL', JSON.stringify(pale.body));
});

test('a name or a ratio equal to an earlier reading of the same aim is marked weak; a role or an ok is not', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const hold = (key, value) => ['sf_measure', { selector: 'x', expect: { path: `elements.0.${key}`, value } }];
  const end = await run(call, 'Copied name', 'PASS', [['sf_measure', { selector: 'x', control: true, contrast: true }],
    hold('control.name', 'Save'), hold('contrast.ratio', 9.15), hold('control.role', 'button'), hold('contrast.ok', true)]);
  assert.deepEqual(end.body.checks.map((c) => [c.pass, c.weak]), [[true, true], [true, true], [true, undefined], [true, undefined]], JSON.stringify(end.body));
});

test('a name that a press gave makes an equal expect weak for any aim, but not one the press was aimed by', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const hold = (value, selector = 'x') => ['sf_measure', { selector, expect: { path: 'elements.0.control.name', value } }];
  const marks = async (title, ...calls) => (await run(call, title, 'PASS', calls)).body.checks.filter((c) => c.tool === 'sf_measure').map((c) => [c.pass, c.weak, c.reason]);
  const press = (to, more) => ['sf_press', { key: 'Tab', to, ...more }];
  const copied = [true, true, 'expect copied from a reading in this run'];
  assert.deepEqual(await marks('Copied', press({ selector: '#save' }), hold('Save'), hold('Save', 'y')), [copied, copied]);
  for (const key of ['name', 'text']) assert.deepEqual(await marks(`Stated as ${key}`, press({ [key]: 'Save' }), hold('Save')), [[true, undefined, undefined]], key);
  assert.deepEqual(await marks('Before', hold('Save'), press({ selector: '#save' })), [[true, undefined, undefined]], 'control: the last scenario\'s press is no reading of this one');
  for (const move of [open, ['sf_go', { to: 'back' }]]) assert.deepEqual(await marks(`Moved by ${move[0]}`, open, press({ selector: '#save' }), move, hold('Save')), [[true, undefined, undefined]], 'nor one of the page before');
  assert.deepEqual(await marks('Missed', press({ selector: '#out' }), hold('Save')), [copied], 'an error gives the name too');
});

test('a style equal to an earlier reading of the same aim is marked weak, a keyword too; a differing style or another string is not', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const styles = ['background-color', 'position'];
  const hold = (path, value) => ['sf_measure', { selector: 'x', styles, expect: { path, value } }];
  const end = await run(call, 'Copied style', 'PASS', [['sf_measure', { selector: 'x', styles }],
    hold('elements.0.styles.background-color', 'rgb(6, 106, 254)'), hold('elements.0.styles.background-color', 'rgb(1, 118, 211)'),
    hold('elements.0.styles.position', 'sticky'), hold('elements.0.tag', 'h2')]);
  const [copied, spec, keyword, tag] = end.body.checks;
  assert.deepEqual([copied.pass, copied.weak, copied.reason], [true, true, 'expect copied from a reading in this run'], JSON.stringify(end.body));
  assert.deepEqual([spec.pass, spec.weak], [false, undefined]);
  assert.deepEqual([keyword.pass, keyword.weak, tag.pass, tag.weak], [true, true, true, undefined], JSON.stringify(end.body));
});

test('an expect that states what a requirement states is not copied, though a look gave the same value', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const end = await run(call, 'Requirement shapes', 'PASS', [open, ['sf_on_top', { name: 'Save' }], ['sf_on_top', { name: 'Save', expect: { path: 'onTop', value: true } }],
    ['sf_measure', { selector: 'x' }], ['sf_measure', { selector: 'x', expect: { path: 'elements.0.visible', value: 0.5 } }],
    ['sf_measure', { selector: 'x', expect: { path: 'elements.0.drawnOpacity', value: 1 } }]]);
  assert.deepEqual(end.body.checks.map((c) => c.weak), [undefined, undefined, undefined], JSON.stringify(end.body));
  assert.equal(end.body.route.saved, true);
  assert.equal(saved().length, 1);
  assert.equal(saved()[0].route.at(-1).args.expect.path, 'elements.0.drawnOpacity', 'a replay reads it again');
});

test('a look in an earlier scenario, or before the page opened, is not one an expect copies', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  const look = ['sf_measure', { selector: 'x' }];
  const copy = ['sf_measure', { selector: 'x', expect: { path: 'elements.0.rect.height', value: 200 } }];
  await run(call, 'First', 'PASS', [open, look]);
  const next = await run(call, 'Second', 'PASS', [copy]); // no page opens, so only begin can clear the look
  assert.equal(next.body.checks[0].weak, undefined, JSON.stringify(next.body)); // the first scenario's look is gone
  const reopened = await run(call, 'Third', 'PASS', [look, open, copy]);
  assert.equal(reopened.body.checks[0].weak, undefined, JSON.stringify(reopened.body)); // the look was at the page before
});

test('a copied expect after the page opens is no check, even when a real one ran before it', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const copy = ['sf_measure', { selector: 'x', expect: { path: 'elements.0.rect.height', value: 200 } }];
  const end = await run(call, 'Real before open', 'PASS', [['sf_api', check], open, ['sf_measure', { selector: 'x' }], copy]);
  assert.deepEqual([end.body.weak, end.body.checks.map((c) => !!c.weak), end.body.route], [undefined, [false, true], { saved: false, reason: 'NO_CHECK' }], JSON.stringify(end.body));
  assert.deepEqual(saved(), []);
});

test('a scenario whose only checks are copied expects is NO_CHECK; one real check beside them saves', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const look = ['sf_measure', { selector: 'x' }];
  const copy = ['sf_measure', { selector: 'x', expect: { path: 'elements.0.rect.height', value: 200 } }];
  const only = await run(call, 'Copy only', 'PASS', [open, look, copy]);
  assert.deepEqual([only.body.route, only.body.weak], [{ saved: false, reason: 'NO_CHECK' }, true], JSON.stringify(only.body));
  const real = await run(call, 'Copy and real', 'PASS', [open, look, copy, ['sf_api', check]]);
  assert.equal(real.body.route.saved, true, JSON.stringify(real.body));
  assert.equal(saved().length, 1);
});

// A production org saves no route by default: sf_start's saveRoutes turns it on, and a restart on the same org keeps it.
test('on a production org a PASS saves no route unless sf_start asks with saveRoutes', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { started: false });
  const started = await call('sf_start', { org: 'prod' });
  assert.deepEqual([started.body.production, started.body.saveRoutes], [true, false]);
  assert.deepEqual((await run(call, 'Prod off', 'PASS', [open, ['sf_api', check]])).body.route, { saved: false, reason: 'SAVE_ROUTES_OFF' });
  assert.deepEqual(saved(), []);
  assert.equal((await call('sf_start', { org: 'prod', saveRoutes: true })).body.saveRoutes, true);
  assert.equal((await run(call, 'Prod on', 'PASS', [open, ['sf_api', check]])).body.route.saved, true);
  assert.equal((await call('sf_start', { org: 'prod' })).body.saveRoutes, true, 'a restart keeps the last one given');
  // Asked on a scratch org, it does not follow a restart onto production: the default is back there.
  assert.equal((await call('sf_start', { org: 'stub', session: 'default', saveRoutes: true })).body.saveRoutes, true);
  assert.equal((await call('sf_start', { org: 'prod', session: 'default' })).body.saveRoutes, false, 'another org takes its own default');
  // Control: off by request on a scratch org too, and on by default there.
  const other = await serve(t, { started: false });
  assert.equal((await other.call('sf_start', { org: 'stub' })).body.saveRoutes, true);
  assert.equal((await other.call('sf_start', { org: 'stub', saveRoutes: false })).body.saveRoutes, false);
  assert.equal((await run(other.call, 'Stub off', 'PASS', [open, ['sf_api', check]])).body.route.reason, 'SAVE_ROUTES_OFF');
  // The same org by its alias is a restart on that org: the choice is kept, not the default (on) taken again.
  assert.equal((await other.call('sf_start', { org: 'stub-alias' })).body.saveRoutes, false, 'the org is compared by username');
});

test('sf_start\'s catalogue is the one every reader and writer uses, instead of SF_TESTER_COMBINATIONS', { timeout: 30_000 }, async (t) => {
  const { call, dir, file: env } = await serve(t, { started: false }); // SF_TESTER_COMBINATIONS names env
  const ticket = path.join(dir, 'ticket', 'routes.json');
  fs.mkdirSync(path.dirname(ticket));
  const start = await call('sf_start', { org: 'stub', catalogue: ticket });
  assert.equal(start.isError, false, JSON.stringify(start.body));
  assert.equal((await run(call, 'Ticket', 'PASS', [open, ['sf_api', check]])).body.route.file, ticket, 'the scenario end saves there');
  const out = await call('sf_save_route', { id: 'k@x', component: 'k', container: 'x', interaction: 'i', task: 't', requirement: 'r', route: [opened, { tool: 'sf_api', args: check }] });
  assert.equal(out.body.file, ticket, JSON.stringify(out.body));
  assert.deepEqual((await call('sf_combinations', { component: 'k@x' })).body.combinations.map((c) => c.id), ['k@x'], 'sf_combinations lists it');
  assert.equal((await call('sf_promote_route', { id: 'k@x' })).body.file, ticket);
  assert.equal(fs.existsSync(env), false, 'the SF_TESTER_COMBINATIONS file is not touched');
  await call('sf_start', { org: 'stub' }); // a start that leaves it out keeps it
  assert.equal((await run(call, 'Kept', 'PASS', [open, ['sf_api', check]])).body.route.file, ticket);
});

test('each session keeps its own catalogue, and one that names none never reads another session\'s', { timeout: 30_000 }, async (t) => {
  const { call, dir, file: env } = await serve(t, { started: false }); // SF_TESTER_COMBINATIONS names env
  const [a, b] = ['a.json', 'b.json'].map((n) => path.join(dir, n));
  const one = (await call('sf_start', { org: 'stub', session: 'new', catalogue: a })).body.session;
  const two = (await call('sf_start', { org: 'stub', session: 'new', catalogue: b })).body.session; // the last one set, until now the server's
  const route = [opened, { tool: 'sf_api', args: check }];
  const save = (session, id) => call('sf_save_route', { ...(session && { session }), id, component: id, container: 'x', interaction: 'i', task: 't', requirement: 'r', route });
  const ids = async (session) => (await call('sf_combinations', { ...(session && { session }), container: 'x' })).body.combinations.map((c) => c.id);
  const ends = async (session, title) => {
    const at = (args) => ({ ...args, session });
    await call('sf_scenario', at({ plan: [{ title, kind: 'positive' }] }));
    await call('sf_scenario', at({ start: title }));
    await call(open[0], at(open[1]));
    await call('sf_api', at(check));
    return (await call('sf_scenario', at({ end: title, result: 'PASS' }))).body.route;
  };
  assert.equal((await save(one, 'a@x')).body.file, a, 'sf_save_route');
  assert.equal((await save(two, 'b@x')).body.file, b);
  assert.equal((await ends(one, 'Ticket A')).file, a, 'the sf_scenario end save');
  assert.equal((await ends(two, 'Ticket B')).file, b);
  assert.deepEqual([await ids(one), await ids(two)], [['a@x'], ['b@x']], 'sf_combinations lists its own session\'s');
  assert.equal((await call('sf_promote_route', { session: one, id: 'a@x' })).body.file, a, 'sf_promote_route');
  assert.equal((await call('sf_promote_route', { session: one, id: 'b@x' })).body.code, 'NOT_FOUND', 'never the other session\'s');
  assert.equal((await call('sf_combinations', { session: 'nope' })).body.code, 'NO_SESSION', 'a session it cannot find reads no catalogue');
  // A later session that names none, a new id or the default one after sf_end, gets SF_TESTER_COMBINATIONS.
  const three = (await call('sf_start', { org: 'stub', session: 'new' })).body.session;
  assert.equal((await save(three, 'c@x')).body.file, env, 'a new session');
  await call('sf_start', { org: 'stub', catalogue: a });
  await call('sf_end', { session: 'default' });
  await call('sf_start', { org: 'stub' });
  assert.deepEqual(await ids('default'), ['c@x'], 'the default session after sf_end');
  assert.equal((await save('default', 'd@x')).body.file, env);
  // A restart on the same org that leaves it out keeps the session's; another org is a new run with none.
  await call('sf_start', { org: 'stub', session: one });
  assert.equal((await save(one, 'e@x')).body.file, a, 'a same-org restart keeps it');
  await call('sf_start', { org: 'other', session: one });
  assert.equal((await save(one, 'f@x')).body.file, env, 'another org drops it');
});

// A call that forgot its session would read SF_TESTER_COMBINATIONS and miss the ticket's routes.
test('with no session given, sf_combinations and sf_promote_route refuse while a named session keeps its own catalogue', { timeout: 30_000 }, async (t) => {
  const { call, dir } = await serve(t, { started: false });
  const ticket = path.join(dir, 'ticket.json');
  const plain = (await call('sf_start', { org: 'stub', session: 'new' })).body.session;
  assert.equal((await call('sf_combinations', { container: 'x' })).isError, false, 'control: a named session with no catalogue of its own is not affected');
  const one = (await call('sf_start', { org: 'stub', session: 'new', catalogue: ticket })).body.session;
  for (const [name, args] of [['sf_combinations', { container: 'x' }], ['sf_promote_route', { id: 'a@x' }]]) {
    const r = await call(name, args);
    assert.deepEqual([r.body.code, r.body.evidence?.open], ['BAD_ARGS', [one]], `${name}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.message, new RegExp(`pass your session \\(open: ${one}\\), or "default" for the default session's`), name);
  }
  assert.equal((await call('sf_combinations', { session: 'default', container: 'x' })).isError, false, 'the default session named, it reads its own');
  assert.equal((await call('sf_combinations', { session: one, container: 'x' })).isError, false, 'its session given, it reads');
  assert.equal((await call('sf_combinations', { session: plain, container: 'x' })).isError, false, 'another session given, it reads its own');
  await call('sf_end', { session: one });
  assert.equal((await call('sf_combinations', { container: 'x' })).isError, false, 'after its sf_end nothing holds a catalogue');
});

test('a record call refused for its missing session is no error of the default session', { timeout: 30_000 }, async (t) => {
  const { call, dir } = await serve(t); // the default session is another tester's
  const one = (await call('sf_start', { org: 'stub', session: 'new' })).body.session;
  const refused = async (name, args, why) => { const { body } = await call(name, args); assert.equal(body.code, 'BAD_ARGS', name); assert.match(body.message, why, name); };
  const entry = { id: 'p@x', component: 'p', container: 'x', interaction: 'i', task: 't', requirement: 'r', route: [opened, { tool: 'sf_api', args: check }] };
  await refused('sf_save_route', entry, /lose its persona/);
  await refused('sf_scenario', { plan: [{ title: 'T', kind: 'positive' }] }, /the session your checks run on/);
  const two = (await call('sf_start', { org: 'stub', session: 'new', catalogue: path.join(dir, 'ticket.json') })).body.session;
  await refused('sf_combinations', { container: 'x' }, /keeps its own catalogue/);
  const end = async () => (await call('sf_end', { session: 'default' })).body.improvements;
  assert.equal(await end(), undefined);
  await call('sf_start', { org: 'stub', session: 'default' });
  assert.equal((await call('sf_scenario', { session: 'default', end: 'never started' })).isError, true);
  assert.ok(await end(), 'control: an error of its own is listed');
  for (const session of [one, two]) await call('sf_end', { session });
});

test('a named session whose browser closed does not refuse a call with no session', { timeout: 30_000 }, async (t) => {
  const { call, dir } = await serve(t, { started: false, env: { SF_TESTER_IDLE_MS: '1000' } });
  const [own, ticket] = ['own.json', 'ticket.json'].map((n) => path.join(dir, n));
  await call('sf_start', { org: 'stub', catalogue: own });
  const one = (await call('sf_start', { org: 'stub', session: 'new', catalogue: ticket })).body.session;
  assert.equal((await call('sf_combinations', { container: 'x' })).body.code, 'BAD_ARGS', 'control: refused while its browser is open');
  await call('sf_api', { session: one, path: '/fails' }); // an error keeps its ledger past the idle close
  await new Promise((r) => setTimeout(r, 1500));
  await call('sf_start', { org: 'stub' }); // closes the idle session's browser
  const end = await run(call, 'Opens', 'PASS', [open, ['sf_api', check]]);
  assert.equal(end.body.route.file, own, JSON.stringify(end.body.route));
  assert.equal((await call('sf_combinations', { container: 'x' })).isError, false, 'the default session reads its own');
  assert.ok((await call('sf_end', { session: one })).body.improvements, 'control: its ledger outlived the browser');
});

test('a catalogue given to sf_combinations or sf_promote_route is used before the session\'s, so a ticket\'s candidate is promoted after sf_end', { timeout: 30_000 }, async (t) => {
  const { call, dir, file: env } = await serve(t, { started: false });
  const [ticket, other] = ['ticket.json', 'other.json'].map((n) => path.join(dir, n));
  const one = (await call('sf_start', { org: 'stub', session: 'new', catalogue: ticket })).body.session;
  const saved = await call('sf_save_route', { session: one, id: 'k@x', component: 'k', container: 'x', interaction: 'i', task: 't', requirement: 'r', route: [opened, { tool: 'sf_api', args: check }] });
  assert.equal(saved.body.file, ticket, JSON.stringify(saved.body));
  await call('sf_end', { session: one });
  assert.equal((await call('sf_promote_route', { session: one, id: 'k@x' })).body.code, 'NO_SESSION', 'control: its session is gone');
  assert.equal((await call('sf_combinations', { catalogue: ticket })).body.candidates.length, 1, 'the candidate is listed from the file');
  const promoted = await call('sf_promote_route', { id: 'k@x', catalogue: ticket });
  assert.equal(promoted.body.file, ticket, JSON.stringify(promoted.body));
  assert.deepEqual((await call('sf_combinations', { catalogue: ticket, component: 'k@x' })).body.combinations.map((c) => c.id), ['k@x'], 'now tested');
  assert.equal(fs.existsSync(env), false, 'the SF_TESTER_COMBINATIONS file is not touched');
  // Before the session's: a session on another file still reads the one given.
  const two = (await call('sf_start', { org: 'stub', session: 'new', catalogue: other })).body.session;
  assert.deepEqual((await call('sf_combinations', { session: two, catalogue: ticket, component: 'k@x' })).body.combinations.map((c) => c.id), ['k@x']);
  assert.deepEqual((await call('sf_combinations', { session: two, component: 'k@x' })).body.combinations, [], 'control: the session\'s own has none');
  // Checked as sf_start checks it.
  for (const name of ['sf_combinations', 'sf_promote_route']) {
    const r = await call(name, { [name === 'sf_combinations' ? 'component' : 'id']: 'k@x', catalogue: 'routes.json' });
    assert.deepEqual([r.body.code, r.body.evidence?.catalogue], ['BAD_ARGS', 'routes.json'], `${name}: ${JSON.stringify(r.body)}`);
  }
  // A route step runs around the guard hook, which judges a call's catalogue only.
  const step = await call('sf_save_route', { session: two, id: 'c@x', component: 'c', container: 'x', interaction: 'i', task: 't', requirement: 'r', route: [{ tool: 'sf_combinations', args: { catalogue: ticket } }, opened, { tool: 'sf_api', args: check }] });
  assert.deepEqual([step.body.code, step.body.evidence?.step], ['BAD_ARGS', 0], JSON.stringify(step.body));
});

test('a persona route is saved to the catalogue it is given after sf_end, and refused with no session while a named one keeps a catalogue; a catalogue given comes before a live session\'s', { timeout: 30_000 }, async (t) => {
  const { call, dir, file: env } = await serve(t, { started: false });
  const ticket = path.join(dir, 'ticket.json');
  const entry = { id: 'p@x', component: 'p', container: 'x', interaction: 'i', task: 't', requirement: 'r', route: [opened, { tool: 'sf_api', args: check }], validity: { persona: { profile: 'Read Only', permissionSets: [] } } };
  const one = (await call('sf_start', { org: 'stub', session: 'new', catalogue: ticket })).body.session;
  const bare = await call('sf_save_route', entry);
  assert.deepEqual([bare.body.code, bare.body.evidence?.open], ['BAD_ARGS', [one]], `a persona needs no login, but its catalogue still comes from a session: ${JSON.stringify(bare.body)}`);
  await call('sf_end', { session: one });
  const saved = await call('sf_save_route', { ...entry, session: one, catalogue: ticket });
  assert.deepEqual([saved.body.file, saved.body.saved?.id], [ticket, 'p@x~read-only'], JSON.stringify(saved.body));
  assert.equal(fs.existsSync(env), false, 'the SF_TESTER_COMBINATIONS file is not touched');
  assert.equal((await call('sf_save_route', { ...entry, id: 'p@y', session: one })).body.code, 'NO_SESSION', 'control: with no catalogue its ended session names none');
  const bad = await call('sf_save_route', { ...entry, id: 'p@z', catalogue: 'routes.json' });
  assert.deepEqual([bad.body.code, bad.body.evidence?.catalogue], ['BAD_ARGS', 'routes.json'], 'checked as sf_start checks it');
  const { validity, ...plain } = entry; // a route with no persona takes it from its open session, catalogue or not
  assert.equal((await call('sf_save_route', { ...plain, id: 'q@x', session: one, catalogue: ticket })).body.code, 'NO_SESSION', 'after sf_end only a persona route');
  // Before the session's: a live session on another file saves to the one given.
  const other = path.join(dir, 'other.json');
  const two = (await call('sf_start', { org: 'stub', session: 'new', catalogue: other })).body.session;
  assert.equal((await call('sf_save_route', { ...plain, id: 'q@y', session: two, catalogue: ticket })).body.file, ticket);
  assert.equal(fs.existsSync(other), false, 'the session\'s own file is not touched');
  assert.equal((await call('sf_save_route', { ...plain, id: 'q@z', session: two })).body.file, other, 'control: with none given, the session\'s');
});

test('sf_start refuses a catalogue it cannot own, before the browser opens, and keeps none', { timeout: 30_000 }, async (t) => {
  const { call, dir } = await serve(t, { catalogue: false, started: false });
  const { BUNDLED } = require('../src/combinations');
  fs.writeFileSync(path.join(dir, 'afile'), '');
  fs.mkdirSync(path.join(dir, 'dir.json')); // a folder with a catalogue's name: every read and save would fail EISDIR
  const others = { 'package.json': '{"name":"x"}', 'list.json': '[1]', 'bad-list.json': '{"candidates":[],"combinations":5}', 'no-placeholders.json': '{"placeholders":null}' }; // a save would rewrite each
  fs.writeFileSync(path.join(dir, 'text.json'), 'nope'); // said as bad JSON, with the parser's words
  fs.writeFileSync(path.join(dir, 'locked.json'), '{}');
  fs.chmodSync(path.join(dir, 'locked.json'), 0o000); // a read error is said as one, not as a shape (root reads it anyway: not checked there)
  fs.writeFileSync(path.join(dir, 'empty.json'), '{}'); // a catalogue with no lists yet, as the reader takes it
  for (const [name, text] of Object.entries(others)) fs.writeFileSync(path.join(dir, name), text);
  fs.writeFileSync(path.join(dir, 'kept.json'), '{"candidates":[]}'); // a catalogue already there
  fs.symlinkSync(path.dirname(BUNDLED), path.join(dir, 'src-link'));
  fs.symlinkSync(BUNDLED, path.join(dir, 'link.json'));
  const upper = path.join(path.dirname(BUNDLED), 'Combinations.json'); // the bundled file where names ignore case (macOS), else no file
  for (const [bad, why] of [['routes.json', /absolute/], [path.join(dir, 'routes.txt'), /\.json/], [path.join(dir, 'gone', 'routes.json'), /folder that exists/],
    [path.join(dir, 'afile', 'routes.json'), /folder that exists/], [path.join(dir, 'dir.json'), /not a file/], [BUNDLED, /bundled/], [path.join(dir, 'src-link', 'combinations.json'), /bundled/],
    [path.join(dir, 'link.json'), /bundled/], ...(fs.existsSync(upper) ? [[upper, /bundled/]] : []), ...Object.keys(others).map((name) => [path.join(dir, name), /not a route catalogue/]), ...(process.getuid?.() === 0 ? [] : [[path.join(dir, 'locked.json'), /cannot be read/]]), [path.join(dir, 'text.json'), /not valid JSON: /]]) {
    const r = await call('sf_start', { org: 'launch', catalogue: bad }); // the launch alias throws STUB_LAUNCH once the browser starts
    assert.deepEqual([r.isError, r.body.code, r.body.evidence?.catalogue], [true, 'BAD_ARGS', bad], `${bad}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.message, why, bad);
  }
  assert.equal((await call('sf_start', { org: 'launch', catalogue: path.join(dir, 'routes.json') })).body.code, 'STUB_LAUNCH', 'control: a good path reaches the launch');
  assert.equal((await call('sf_start', { org: 'launch', catalogue: path.join(dir, 'kept.json') })).body.code, 'STUB_LAUNCH', 'control: so does a catalogue that exists');
  assert.equal((await call('sf_start', { org: 'launch', catalogue: path.join(dir, 'empty.json') })).body.code, 'STUB_LAUNCH', 'and one with no lists yet');
  await call('sf_start', { org: 'stub' });
  assert.equal((await run(call, 'Refused', 'PASS', [open, ['sf_api', check]])).body.route.reason, 'NO_CATALOGUE', 'no refused path, nor a failed start, became the catalogue');
  await call('sf_start', { org: 'stub', catalogue: path.join(dir, 'routes.json') });
  assert.equal((await run(call, 'Named', 'PASS', [open, ['sf_api', check]])).body.route.file, path.join(dir, 'routes.json'), 'with no SF_TESTER_COMBINATIONS, the sf_start one saves');
});

test('a save refuses the bundled catalogue by a link to it too, as sf_start does', () => {
  const { promote, BUNDLED } = require('../src/combinations');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-bundled-'));
  const link = path.join(dir, 'link.json');
  fs.symlinkSync(BUNDLED, link); // as SF_TESTER_COMBINATIONS could name it
  assert.throws(() => promote('x', { file: link }), { code: 'NO_CATALOGUE' });
  assert.throws(() => promote('x', { file: path.join(dir, 'own.json') }), { code: 'NOT_FOUND' }); // control: a file of its own reaches the lookup
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"x"}'); // as SF_TESTER_COMBINATIONS could name it: never rewritten
  assert.throws(() => promote('x', { file: path.join(dir, 'package.json') }), { code: 'NO_CATALOGUE', message: /not a route catalogue/ });
  assert.equal(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'), '{"name":"x"}');
});

// A record literal ties a route to one record of one org (synthetic ids and Names in the shape of a real run's).
const LIT = 'a0X5g000001AbCdEAF';
const made = (list) => ({ STUB_RECORDS: JSON.stringify(list) });
const entryOf = (id, route) => ({ id, component: id, container: 'x', interaction: 'i', task: 't', requirement: 'r', route });

test('sf_save_route refuses a literal record Id, plain or %27-encoded, and the Name of a record the run created', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { env: made([{ Id: LIT, Name: 'SQ00000001', made: 'after' }, { Id: 'a0X5g000009OlDeEAF', Name: 'SQ00000009', made: 'before' }]) });
  const route = [opened, { tool: 'sf_api', args: { path: `/echo/q%27${LIT}%27` } }, { tool: 'sf_api', args: { path: '/echo/SQ00000001' } }, { tool: 'sf_api', args: check }];
  const out = await call('sf_save_route', entryOf('lit@x', route));
  assert.equal(out.body.code, 'BAD_ARGS', JSON.stringify(out.body));
  assert.deepEqual(out.body.evidence.literals.map((h) => [h.step, h.arg, h.value, h.kind]), [[1, 'path', LIT, 'id'], [2, 'path', 'SQ00000001', 'name']]);
  assert.match(out.body.message, /\{\{name\}\} placeholder/);
  assert.match(out.body.message, /\{\{stepN\.records\.0\.Name\}\}/);
  assert.match(out.body.message, /whose Id no step held is not caught/, 'the known limit');
  // A record made before the session is not this run's: its Name stays, its Id is still refused.
  const old = await call('sf_save_route', entryOf('old@x', [opened, { tool: 'sf_api', args: { path: '/echo/a0X5g000009OlDeEAF/SQ00000009' } }, { tool: 'sf_api', args: check }]));
  assert.deepEqual(old.body.evidence.literals.map((h) => h.kind), ['id']);
  // Controls: a placeholder route, and a field name of an id's length (ConvertedAccountId), save.
  assert.equal((await call('sf_save_route', entryOf('ph@x', [opened, { tool: 'sf_api', args: { path: '/echo/{{squawkId}}/ConvertedAccountId' } }, { tool: 'sf_api', args: check }]))).isError, false);
  assert.deepEqual(saved().map((c) => c.id), ['ph@x']);
});

test('sf_save_route finds a created record\'s Name a step holds URL-encoded, quoted or with its spaces as +', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { env: made([{ Id: 'a0X5g000005SmOkEAF', Name: 'SMOKE TEST 42', made: 'after' }, { Id: 'a0X5g000007QuOtEAF', Name: 'SQ00000007', made: 'after' }]) });
  const route = [opened, { tool: 'sf_api', args: { path: '/echo/a0X5g000005SmOkEAF/a0X5g000007QuOtEAF' } },
    { tool: 'sf_api', args: { path: '/echo/q=Name%3D%27SMOKE+TEST+42%27' } }, { tool: 'sf_api', args: { path: '/echo/q=Name%3D%27SQ00000007%27' } }, { tool: 'sf_api', args: check }];
  const out = await call('sf_save_route', entryOf('enc@x', route));
  assert.deepEqual(out.body.evidence?.literals.filter((h) => h.kind === 'name').map((h) => [h.step, h.value]), [[2, 'SMOKE TEST 42'], [3, 'SQ00000007']], JSON.stringify(out.body));
});

test('the Name check reads the field object-info marks as the name, such as a Case\'s CaseNumber, not the first one listed', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { env: { ...made([{ Id: LIT, FirstName: 'Jane', CaseNumber: '00001026', made: 'after' }]), STUB_NAME_FIELD: 'CaseNumber' } });
  const out = await call('sf_save_route', entryOf('case@x', [opened, { tool: 'sf_api', args: { path: `/echo/${LIT}` } }, { tool: 'sf_api', args: { path: '/echo/00001026' } }, { tool: 'sf_api', args: check }]));
  assert.deepEqual(out.body.evidence?.literals.map((h) => [h.step, h.value, h.kind]), [[1, LIT, 'id'], [2, '00001026', 'name']], JSON.stringify(out.body));
});

test('the Name check also reads an autonumber a step holds, such as a squawk number inside a longer Name, and not a formula', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { env: { ...made([{ Id: LIT, Name: 'SQ00000001 | Trip: None', SquawkID__c: 'SQ00000001', Formula__c: 'Client 1', made: 'after' }]), STUB_AUTO_FIELD: 'SquawkID__c' } });
  const out = await call('sf_save_route', entryOf('auto@x', [opened, { tool: 'sf_api', args: { path: `/echo/${LIT}` } }, { tool: 'sf_fill', args: { name: 'Search', value: 'SQ00000001' } }, { tool: 'sf_click', args: { text: 'Client 1' } }, { tool: 'sf_api', args: check }]));
  assert.deepEqual(out.body.evidence?.literals.map((h) => [h.step, h.value, h.kind]), [[1, LIT, 'id'], [2, 'SQ00000001', 'name']], JSON.stringify(out.body));
});

test('a name field that is a picklist, such as a Task\'s Subject, names nothing: a button label holds the same word', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { env: { ...made([{ Id: LIT, Subject: 'Call', made: 'after' }]), STUB_NAME_FIELD: 'Subject', STUB_NAME_TYPE: 'ComboBox' } });
  const out = await call('sf_save_route', entryOf('task@x', [opened, { tool: 'sf_api', args: { path: `/echo/${LIT}` } }, { tool: 'sf_click', args: { text: 'Call' } }, { tool: 'sf_api', args: check }]));
  assert.deepEqual(out.body.evidence?.literals.map((h) => h.kind), ['id'], JSON.stringify(out.body));
});

test('the Name check reads every object under one deadline, so a hung org holds a save once, not once per id', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { env: made([{ Id: LIT, Name: 'SQ00000001', made: 'after' }]) });
  await call('sf_save_route', entryOf('two@x', [opened, { tool: 'sf_api', args: { path: `/echo/${LIT}/a0X5g000009OlDeEAF` } }, { tool: 'sf_api', args: check }]));
  assert.equal((await call('sf_api', { path: '/signals' })).body.distinct, 1);
});

test('a code bug in the Name check stops the save rather than passing the route with its Names unchecked', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { env: { ...made([{ Id: LIT, Name: 'SQ00000001', made: 'after' }]), STUB_OBJECT: 'bug' } });
  const out = await call('sf_save_route', entryOf('bug@x', [opened, { tool: 'sf_api', args: { path: `/echo/${LIT}/SQ00000001` } }, { tool: 'sf_api', args: check }]));
  assert.deepEqual([out.body.code, saved().length], ['UNEXPECTED', 0], JSON.stringify(out.body));
});

test('the end save swaps a literal Id or a created record\'s Name for a placeholder that defaults to it, and sf_promote_route takes it', { timeout: 30_000 }, async (t) => {
  const { call, saved, file } = await serve(t, { env: made([{ Id: 'a0X5g000002MaDeEAF', Name: 'SQ00000002', made: 'after' }, { Id: 'a0X5g000003TyPeEAF', Name: 'TYPED00001', made: 'after' }]) });
  const id = (await run(call, 'Literal', 'PASS', [open, ['sf_api', { path: `/echo/${LIT}` }], ['sf_api', check]])).body.route;
  assert.deepEqual([id.saved, id.literals, id.note, id.placeholders], [true, undefined, undefined, [{ step: 1, arg: 'path', value: LIT, placeholder: '{{stubId}}' }]], JSON.stringify(id));
  // The run's create returned the id, so the route reads it as {{step1.recordId}}; its Name becomes a placeholder.
  const name = (await run(call, 'Made', 'PASS', [open, ['sf_api', { path: '/made' }], ['sf_api', { path: '/echo/SQ00000002' }], ['sf_api', check]])).body.route;
  assert.deepEqual(name.placeholders, [{ step: 2, arg: 'path', value: 'SQ00000002', placeholder: '{{stubName}}' }], JSON.stringify(name));
  // A Name a step up to the create holds is typed by the route, which makes it again on a replay.
  const typed = (await run(call, 'Typed', 'PASS', [open, ['sf_api', { path: '/echo/TYPED00001' }], ['sf_api', { path: '/made-typed' }], ['sf_api', { path: '/echo/TYPED00001' }], ['sf_api', check]])).body.route;
  assert.deepEqual([typed.saved, typed.placeholders, typed.literals], [true, undefined, undefined], JSON.stringify(typed));
  assert.deepEqual(saved().map((c) => [c.id, c.status, c.needs, c.literals, c.route[1].args.path]), [[idOf('Literal'), 'candidate', ['stubId'], undefined, '/echo/{{stubId}}'], [idOf('Made'), 'candidate', ['stubName'], undefined, '/made'], [idOf('Typed'), 'candidate', [], undefined, '/echo/TYPED00001']]);
  assert.equal(saved()[1].route[2].args.path, '/echo/{{stubName}}');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).placeholders, { stubId: { about: `a Stub__c record Id, saved from ${LIT}`, value: LIT }, stubName: { about: 'the Name of a Stub__c record, saved from SQ00000002', value: 'SQ00000002' } });
  for (const t2 of ['Literal', 'Made', 'Typed']) assert.equal((await call('sf_promote_route', { id: idOf(t2) })).isError, false, t2);
});

test('a Name seen before a step that only opened its record by Id is not typed by the route: both become placeholders', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { env: made([{ Id: 'a0X5g000004OpEnEAF', Name: 'SQ00000004', made: 'after' }]) });
  const out = (await run(call, 'Seen', 'PASS', [open, ['sf_api', { path: '/echo/SQ00000004' }], ['sf_open_record', { recordId: 'a0X5g000004OpEnEAF' }], ['sf_api', check]])).body.route;
  assert.deepEqual(out.placeholders?.map((h) => [h.step, h.placeholder]), [[2, '{{stubId}}'], [1, '{{stubName}}']], JSON.stringify(out));
});

test('the end save of a run\'s shape (an opened record, its autonumber, two user Ids in a query) leaves no literal in any step', { timeout: 30_000 }, async (t) => {
  const users = ['0058s00000NRUxdAAH', '0058s00000MmNhVAAV'];
  const rows = [{ Id: LIT, Name: 'SQ00000001 | Trip: None', ns__SquawkID__c: 'SQ00000001', made: 'after' }, { Id: users[0], Name: 'Ann Probe', made: 'before' }, { Id: users[1], Name: 'Bo Probe', made: 'before' }];
  const { call, saved, file } = await serve(t, { env: { ...made(rows), STUB_NS: '1', STUB_AUTO_FIELD: 'ns__SquawkID__c' } });
  const query = `/echo/q=SELECT+Id+FROM+X+WHERE+CreatedById+IN+(%27${users[0]}%27,%27${users[1]}%27)`;
  const out = (await run(call, 'Rated', 'PASS', [open, ['sf_open_record', { recordId: LIT }], ['sf_fill', { name: 'Search', value: 'SQ00000001' }], ['sf_api', { path: query }], ['sf_api', check]])).body.route;
  assert.deepEqual(out.placeholders?.map((h) => [h.step, h.arg, h.placeholder]), [[1, 'recordId', '{{stubId}}'], [3, 'path', '{{userId}}'], [3, 'path', '{{user2Id}}'], [2, 'value', '{{stubSquawkID}}']], JSON.stringify(out));
  assert.equal(out.literals, undefined);
  const [entry] = saved();
  const { literalIds, holdsName, fill } = require('../src/combinations');
  assert.deepEqual(literalIds(entry.route), []);
  assert.ok(!JSON.stringify(entry.route).includes('SQ00000001'), JSON.stringify(entry.route));
  assert.deepEqual(entry.needs, ['stubId', 'userId', 'user2Id', 'stubSquawkID']);
  const { placeholders } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(placeholders, {
    stubId: { about: 'a ns__Stub__c record Id, saved from SQ00000001 | Trip: None', value: LIT },
    userId: { about: 'a User record Id, saved from Ann Probe', value: users[0] },
    user2Id: { about: 'a User record Id, saved from Bo Probe', value: users[1] },
    stubSquawkID: { about: 'the ns__SquawkID__c of a ns__Stub__c record, saved from SQ00000001', value: 'SQ00000001' },
  });
  assert.ok(!holdsName(JSON.stringify(entry.route), 'SQ00000001'));
  // The placeholder route replays, filled with the saved values.
  const values = Object.fromEntries(Object.entries(placeholders).map(([k, v]) => [k, v.value]));
  assert.deepEqual(fill(entry.route, values), [opened, { tool: 'sf_open_record', args: { recordId: LIT } }, { tool: 'sf_fill', args: { name: 'Search', value: 'SQ00000001' } }, { tool: 'sf_api', args: { path: query } }, { tool: 'sf_api', args: check }], 'filled, the route is the run');
  const replayed = await call('sf_run_route', { steps: fill(entry.route, values) });
  assert.equal(replayed.isError, false, JSON.stringify(replayed.body));
});

test('an end-save placeholder whose name the catalogue holds with another value gets the route id\'s hash; the same value reuses it', { timeout: 30_000 }, async (t) => {
  const other = 'a0X5g000008OtHeEAF';
  const { call, saved, file } = await serve(t, { env: made([{ Id: 'a0X5g000009SmOkEAF', Name: 'SMOKE TEST 9', made: 'after' }, { Id: 'a0X5g000007QuOtEAF', Name: 'SQ00000007', made: 'after' }]) });
  await run(call, 'First', 'PASS', [open, ['sf_api', { path: `/echo/${LIT}` }], ['sf_api', check]]);
  const clash = (await run(call, 'Second', 'PASS', [open, ['sf_api', { path: `/echo/${other}` }], ['sf_api', check]])).body.route;
  const hash = idOf('Second').split('@')[0].slice(-6);
  assert.deepEqual(clash.placeholders?.map((h) => h.placeholder), [`{{stubId_${hash}}}`], JSON.stringify(clash));
  const same = (await run(call, 'Third', 'PASS', [open, ['sf_api', { path: `/echo/${LIT}/${LIT.slice(0, 15)}` }], ['sf_api', check]])).body.route;
  assert.deepEqual(same.placeholders?.map((h) => h.placeholder), ['{{stubId}}', '{{stubId}}'], 'the same value, and its 15-character form, reuse the name');
  const short = (await run(call, 'Short', 'PASS', [open, ['sf_api', { path: `/echo/${LIT.slice(0, 15)}` }], ['sf_api', check]])).body.route;
  assert.deepEqual(short.placeholders?.map((h) => h.placeholder), ['{{stubId}}'], 'the 15-character form alone too');
  const { placeholders } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.entries(placeholders).map(([k, v]) => [k, v.value]), [['stubId', LIT], [`stubId_${hash}`, other]], 'the first value is kept');
  // A Name held only URL-encoded is not swapped: it stays a literal the promote refuses; the Id beside it is swapped.
  const encoded = (await run(call, 'Encoded', 'PASS', [open, ['sf_api', { path: '/echo/a0X5g000009SmOkEAF/q=SMOKE+TEST+9' }], ['sf_api', check]])).body.route;
  assert.deepEqual([encoded.placeholders?.map((h) => h.placeholder), encoded.literals?.map((h) => h.value)], [['{{stubId_' + idOf('Encoded').split('@')[0].slice(-6) + '}}'], ['SMOKE TEST 9']], JSON.stringify(encoded));
  assert.match(encoded.note, /sf_promote_route refuses/);
  assert.ok(!Object.values(JSON.parse(fs.readFileSync(file, 'utf8')).placeholders).some((v) => v.value === 'SMOKE TEST 9'), 'no entry for a literal left in the route');
  assert.equal(saved().at(-1).literals.length, 1);
  // A Name quoted as %27...%27 is swapped; a longer word that holds it (SQ000000071) is not.
  const quoted = (await run(call, 'Quoted', 'PASS', [open, ['sf_api', { path: '/echo/a0X5g000007QuOtEAF/q=Name%3D%27SQ00000007%27/SQ000000071' }], ['sf_api', check]])).body.route;
  const qh = idOf('Quoted').split('@')[0].slice(-6);
  assert.deepEqual([quoted.placeholders?.map((h) => h.placeholder), quoted.literals], [[`{{stubId_${qh}}}`, '{{stubName}}'], undefined], JSON.stringify(quoted));
  assert.equal(saved().at(-1).route[1].args.path, `/echo/{{stubId_${qh}}}/q=Name%3D%27{{stubName}}%27/SQ000000071`);
});

test('an end-save hashed placeholder name the catalogue holds with another value is not reused: it gets a number', { timeout: 30_000 }, async (t) => {
  const [x, y, z] = ['a0X5g000008OtHeEAF', 'a0X5g000004YyYyEAF', 'a0X5g000006ZzZzEAF'];
  const { call, file } = await serve(t, { env: made([]) });
  const hash = idOf('Second').split('@')[0].slice(-6);
  fs.writeFileSync(file, JSON.stringify({ placeholders: { stubId: { about: 'a', value: LIT }, [`stubId_${hash}`]: { about: 'b', value: x } } }));
  const out = (await run(call, 'Second', 'PASS', [open, ['sf_api', { path: `/echo/${y}/${z}` }], ['sf_api', check]])).body.route;
  assert.deepEqual(out.placeholders?.map((h) => h.placeholder), [`{{stubId_${hash}_2}}`, '{{stub2Id}}'], JSON.stringify(out));
  const { placeholders } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([placeholders[`stubId_${hash}`].value, placeholders[`stubId_${hash}_2`]?.value, placeholders.stub2Id?.value], [x, y, z]);
});

test('an end-save Name swapped in one step and left URL-encoded in another keeps its catalogue entry and its need', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t, { env: made([{ Id: 'a0X5g000009SmOkEAF', Name: 'SMOKE TEST 9', made: 'after' }]) });
  const out = (await run(call, 'Both', 'PASS', [open, ['sf_api', { path: '/echo/a0X5g000009SmOkEAF/q=SMOKE+TEST+9' }], ['sf_click', { text: 'SMOKE TEST 9' }], ['sf_api', check]])).body.route;
  assert.deepEqual([...new Set(out.literals?.map((h) => h.value))], ['SMOKE TEST 9'], JSON.stringify(out)); // the encoded one stays: a candidate
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(doc.candidates[0].route.find((x) => x.tool === 'sf_click').args.text, '{{stubName}}');
  assert.deepEqual([doc.placeholders.stubName?.value, doc.candidates[0].needs], ['SMOKE TEST 9', ['stubId', 'stubName']], JSON.stringify(doc));
});

test('an end-save placeholder name the catalogue holds with no value (a create, a text) gets the hash too', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t, { env: { ...made([{ Id: 'a0X5g000003NaMeEAF', Name: 'SQ00000003 | Trip: None', SquawkID__c: 'SQ00000003', made: 'after' }]), STUB_AUTO_FIELD: 'SquawkID__c' } });
  fs.writeFileSync(file, JSON.stringify({ placeholders: { stubId: { about: 'made', create: { sobject: 'Stub__c', fields: {} } }, stubName: 'a text' } }));
  const out = (await run(call, 'Held', 'PASS', [open, ['sf_api', { path: '/echo/a0X5g000003NaMeEAF' }], ['sf_click', { text: 'SQ00000003 | Trip: None' }], ['sf_api', check]])).body.route;
  const h = idOf('Held').split('@')[0].slice(-6);
  // The autonumber is only inside the Name, which is swapped whole: it gets no placeholder of its own.
  assert.deepEqual(out.placeholders?.map((x) => x.placeholder), [`{{stubId_${h}}}`, `{{stubName_${h}}}`], JSON.stringify(out));
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(doc.placeholders), ['stubId', 'stubName', `stubId_${h}`, `stubName_${h}`]);
  assert.deepEqual(doc.candidates[0].needs, [`stubId_${h}`, `stubName_${h}`]);
});

test('an end-save Id whose object cannot be read becomes record<N>Id', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const out = (await run(call, 'Unread', 'PASS', [open, ['sf_api', { path: `/echo/${LIT}/a0X5g000008OtHeEAF` }], ['sf_api', check]])).body.route;
  assert.deepEqual(out.placeholders?.map((h) => h.placeholder), ['{{record1Id}}', '{{record2Id}}'], JSON.stringify(out));
  assert.equal(saved()[0].route[1].args.path, '/echo/{{record1Id}}/{{record2Id}}');
});

test('the Name check reads CreatedDate in org time, from the second the run first started', { timeout: 30_000 }, async (t) => {
  const route = (id, name) => [opened, { tool: 'sf_api', args: { path: `/echo/${id}/${name}` } }, { tool: 'sf_api', args: check }];
  const kinds = (out) => out.body.evidence?.literals?.map((h) => h.kind);
  // The org clock an hour behind: a record made now is stamped an hour ago, after the run's start in org time.
  const skewed = await serve(t, { org: 'skewed', env: made([{ Id: 'a0X5g000005SkEwEAF', Name: 'SQ00000005', made: 'after' }]) });
  assert.deepEqual(kinds(await skewed.call('sf_save_route', entryOf('skew@x', route('a0X5g000005SkEwEAF', 'SQ00000005')))), ['id', 'name']);
  // A file read at each query, so a CreatedDate can be set once the start's time is known.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-made-'));
  const rows = path.join(dir, 'records.json');
  const stamp = (ms) => fs.writeFileSync(rows, JSON.stringify([{ Id: 'a0X5g000006StAmEAF', Name: 'SQ00000006', made: new Date(ms).toISOString() }]));
  stamp(0);
  const { call } = await serve(t, { started: false, env: { STUB_RECORDS: rows } });
  // CreatedDate has whole seconds: a record made in the second the session started is stamped before its first millisecond.
  let session;
  for (let i = 0; i < 5 && !session; i += 1) {
    const before = Date.now();
    const id = (await call('sf_start', { org: 'stub', session: 'new' })).body.session;
    if (Math.floor(Date.now() / 1000) === Math.floor(before / 1000)) { session = id; stamp(Math.floor(before / 1000) * 1000); }
  }
  assert.ok(session, 'a start inside one second');
  assert.deepEqual(kinds(await call('sf_save_route', { ...entryOf('floor@x', route('a0X5g000006StAmEAF', 'SQ00000006')), session })), ['id', 'name']);
  // A restart on the same org is the same run: a record made between the two starts is still this run's.
  await call('sf_start', { org: 'stub' });
  const between = Date.now();
  await new Promise((ok) => { setTimeout(ok, 1100); });
  await call('sf_start', { org: 'stub' });
  stamp(between + 50);
  assert.deepEqual(kinds(await call('sf_save_route', { ...entryOf('restart@x', route('a0X5g000006StAmEAF', 'SQ00000006')), session: 'default' })), ['id', 'name']);
});

// Route first: a tested route whose requirement the started scenario shares, written straight into the catalogue.
const tested = (file, entries) => fs.writeFileSync(file, JSON.stringify({ combinations: entries.map((e) => ({ component: 'k', container: 'x', interaction: 'i', task: 't', status: 'tested', route: [opened, { tool: 'sf_api', args: { path: '/number', expect: { path: 'result', equals: '{{count}}' } } }], ...e })) }));
const replayed = [opened, { tool: 'sf_api', args: check }]; // the fixture's steps, {{count}} filled
const firstOf = async (call, title, requirement) => {
  await call('sf_scenario', { plan: [{ title, kind: 'positive', requirement }] });
  return call('sf_scenario', { start: title });
};

test('a scenario whose requirement matches a tested route refuses the tools that act until sf_run_route ran it; looks stay allowed', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case\n' }]); // spaces, case and a full stop are no difference
  const start = await firstOf(call, 'Closes', '  close a  Case. ');
  assert.deepEqual(start.body.routeFirst.map((r) => [r.id, r.placeholders, r.call.tool, r.call.args.id]), [['r1@x', ['count'], 'sf_run_route', 'r1@x']], JSON.stringify(start.body));
  const refused = await call(...open);
  assert.deepEqual([refused.isError, refused.body.code, refused.body.evidence.routes[0].id], [true, 'ROUTE_FIRST', 'r1@x'], JSON.stringify(refused.body));
  assert.equal((await call('sf_api', check)).isError, false, 'a look is allowed');
  const other = await call('sf_run_route', { id: 'other@x', steps: [opened] });
  assert.deepEqual([other.body.code, /before sf_open_tab;/.test(other.body.message)], ['ROUTE_FIRST', true], 'another route that acts is refused, its acting step named');
  assert.equal((await call('sf_run_route', { steps: [opened] })).body.code, 'ROUTE_FIRST', 'and so is a route with no id');
  assert.equal((await call('sf_run_route', { steps: [{ tool: 'sf_api', args: check }] })).isError, false, 'a route of looks only runs');
  assert.equal((await call(...open)).body.code, 'ROUTE_FIRST', 'none of them lifted it');
  const replay = await call('sf_run_route', { id: 'r1@x', steps: replayed });
  assert.equal(replay.isError, false, JSON.stringify(replay.body));
  assert.equal((await call(...open)).isError, false, 'a green replay lifts it');
});

test('route first: a red or STALE_ROUTE replay lifts it, and so does ending the scenario', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case' }, { id: 'r2@x', requirement: 'Close a Case' }, { id: 'r3@x', requirement: 'Reopen a Case' }, { id: 'r4@x', requirement: 'Merge a Case' }]);
  const start = await firstOf(call, 'Red', 'Close a Case');
  assert.deepEqual(start.body.routeFirst.map((r) => r.id), ['r1@x', 'r2@x'], 'two matches list both');
  assert.equal((await call('sf_run_route', { id: 'r2@x', steps: [opened, { tool: 'sf_api', args: { ...check, expect: { path: 'result', equals: 1 } } }] })).body.code, 'ROUTE_STEP_FAILED');
  assert.equal((await call(...open)).isError, false, 'a red replay lifts it');
  await call('sf_scenario', { end: 'Red', result: 'FAIL', reason: 'probe' });
  await firstOf(call, 'Stale', 'Reopen a Case'); // a lifted requirement waits no more, so each scenario has its own
  const stale = await call('sf_run_route', { id: 'r3@x', steps: replayed, validity: { page: { object: 'Stub__c', flexiPage: 'Stale_Page', flexiPageHash: 'h', formHash: 'f' } } });
  assert.equal(stale.body.code, 'STALE_ROUTE');
  assert.equal((await call(...open)).isError, false, 'a stale replay lifts it');
  await call('sf_scenario', { end: 'Stale', result: 'FAIL', reason: 'probe' });
  await firstOf(call, 'Ended', 'Merge a Case');
  assert.equal((await call(...open)).body.code, 'ROUTE_FIRST');
  await call('sf_scenario', { end: 'Ended', result: 'FAIL', reason: 'probe' });
  assert.equal((await call(...open)).isError, false, 'the end lifts it, before any next start');
});

test('route first: a retried start that brings the plan the first start lacked sets it', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case' }]);
  assert.equal((await call('sf_scenario', { start: 'Late' })).body.routeFirst, undefined, 'control: no plan, no route');
  const again = await call('sf_scenario', { plan: [{ title: 'Late', kind: 'positive', requirement: 'Close a Case' }], start: 'Late' });
  assert.deepEqual(again.body.routeFirst?.map((r) => r.id), ['r1@x'], JSON.stringify(again.body));
  assert.equal((await call(...open)).body.code, 'ROUTE_FIRST');
});

test('route first: a retry that rewords the requirement keeps a refusal still due', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case' }]);
  await firstOf(call, 'Kept', 'Close a Case');
  await call('sf_scenario', { plan: [{ title: 'Kept', kind: 'positive', requirement: 'Close a Case (edited)' }], start: 'Kept' });
  assert.equal((await call(...open)).body.code, 'ROUTE_FIRST');
});

test('route first: a negative scenario gets none; a positive one of the same requirement does', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case' }]);
  await call('sf_scenario', { plan: [{ title: 'Neg', kind: 'negative', requirement: 'Close a Case' }, { title: 'Pos', kind: 'positive', requirement: 'Close a Case' }] });
  const neg = await call('sf_scenario', { start: 'Neg' });
  assert.equal(neg.body.routeFirst, undefined, JSON.stringify(neg.body));
  assert.equal((await call(...open)).isError, false, 'a negative scenario acts without a replay');
  await call('sf_scenario', { end: 'Neg', result: 'PASS' });
  const pos = await call('sf_scenario', { start: 'Pos' });
  assert.deepEqual(pos.body.routeFirst?.map((r) => r.id), ['r1@x'], 'control: the positive one waits');
});

test('route first: after one replay of a requirement, later scenarios of it, the same title too, go free until a start on another org', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case' }]);
  await call('sf_scenario', { plan: [{ title: 'A', kind: 'positive', requirement: 'Close a Case' }, { title: 'B', kind: 'positive', requirement: ' close a case.' }] });
  await call('sf_scenario', { start: 'A' });
  await call('sf_run_route', { id: 'r1@x', steps: replayed });
  await call('sf_scenario', { end: 'A', result: 'FAIL', reason: 'probe' });
  const b = await call('sf_scenario', { start: 'B' });
  assert.equal(b.body.routeFirst, undefined, JSON.stringify(b.body));
  assert.equal((await call(...open)).isError, false, 'B acts without a replay');
  await call('sf_scenario', { end: 'B', result: 'FAIL', reason: 'probe' });
  assert.equal((await call('sf_scenario', { start: 'A' })).body.routeFirst, undefined, 'A started again is free too');
  await call('sf_start', { org: 'other', session: 'default' });
  const moved = await call('sf_scenario', { start: 'B' });
  assert.deepEqual(moved.body.routeFirst?.map((r) => r.id), ['r1@x'], 'another org is a new run');
});

// The states of one screen share its requirement: the route of one tests nothing of another.
const CREW = 'The list shows the crew';
const states = (...titles) => titles.map((title) => ({ title, kind: 'positive', requirement: CREW }));
const routeOf = (id, task, requirement = CREW) => ({ id, task, requirement });
const idsOf = (r) => r.body.routeFirst?.map((x) => x.id);
const next = (call, end, start, more = {}) => call('sf_scenario', { end, result: 'FAIL', reason: 'probe', start, ...more });

test('route first: a scenario waits only on the route saved under its own title, planned alone too', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [routeOf('full@x', 'List: full'), routeOf('empty@x', 'List: empty')]);
  const start = await call('sf_scenario', { plan: states('list:  Empty.'), start: 'list:  Empty.' });
  assert.deepEqual(start.body.routeFirst?.map((r) => [r.id, r.task]), [['empty@x', 'List: empty']], JSON.stringify(start.body));
  assert.equal((await call('sf_run_route', { id: 'full@x', steps: replayed })).body.code, 'ROUTE_FIRST', 'the route of another state lifts nothing');
  assert.equal((await call('sf_run_route', { id: 'empty@x', steps: replayed })).isError, false);
  assert.equal((await call(...open)).isError, false, 'its own route lifts it');
  assert.equal(idsOf(await next(call, 'list:  Empty.', 'List: empty', { plan: states('List: empty') })), undefined, 'replayed once, its title goes free, however it is written');
});

test('route first: a state with no route is not held to another state\'s, and the replay of one does not free one with its own', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [routeOf('empty@x', 'List: empty'), routeOf('full@x', 'List: full')]);
  const fresh = await call('sf_scenario', { plan: states('List: error', 'List: empty', 'List: full'), start: 'List: error' });
  assert.equal(fresh.body.routeFirst, undefined, JSON.stringify(fresh.body));
  assert.equal((await call(...open)).isError, false, 'it acts without a replay');
  assert.deepEqual(idsOf(await next(call, 'List: error', 'List: empty')), ['empty@x']);
  assert.equal((await call('sf_run_route', { id: 'empty@x', steps: replayed })).isError, false);
  assert.deepEqual(idsOf(await next(call, 'List: empty', 'List: full')), ['full@x']);
});

test('route first: a route under other words, or a title planned and never started, goes to a scenario with none of its own', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [routeOf('hand@x', 'the crew shows'), routeOf('old@x', 'List: none'), routeOf('full@x', 'List: full')]);
  await call('sf_scenario', { plan: states('List: none', 'List: full') });
  assert.deepEqual(idsOf(await call('sf_scenario', { plan: states('List: empty', 'List: full'), start: 'List: empty' })), ['hand@x', 'old@x']);
  await next(call, 'List: empty', 'List: none', { plan: states('List: none') });
  assert.deepEqual(idsOf(await next(call, 'List: none', 'List: empty', { plan: states('List: empty') })), ['hand@x', 'full@x'], 'a started title keeps its route, a plan left behind does not');
  await call('sf_start', { org: 'other', session: 'default' });
  assert.deepEqual(idsOf(await call('sf_scenario', { start: 'List: empty' })), ['hand@x', 'old@x', 'full@x'], 'another org is a new run');
});

test('route first: a negative scenario, or one of another requirement, owns no route of this one', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [routeOf('empty@x', 'List: empty')]);
  const [one, two] = states('List: full', 'List: empty');
  for (const beside of [{ ...two, kind: 'negative' }, { ...two, requirement: 'The list sorts' }]) {
    await call('sf_start', { org: 'stub' });
    assert.deepEqual(idsOf(await call('sf_scenario', { plan: [one, beside], start: one.title })), ['empty@x'], JSON.stringify(beside));
    await call('sf_end', {});
  }
  await call('sf_start', { org: 'stub' });
  assert.equal(idsOf(await call('sf_scenario', { plan: [one, two], start: one.title })), undefined, 'control: a positive one of it does');
});

test('route first: a replay lifts the title and the requirement, each for itself', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  const routes = [routeOf('hand@x', 'the crew shows'), routeOf('empty@x', 'List: empty'), routeOf('crew@x', CREW)];
  tested(file, routes);
  await call('sf_scenario', { plan: states('List: empty', 'List: error', CREW), start: 'List: empty' });
  await call('sf_run_route', { id: 'empty@x', steps: replayed });
  assert.equal(idsOf(await next(call, 'List: empty', 'List: error')), undefined, 'the replay of its own route lifts the requirement too');
  assert.deepEqual(idsOf(await next(call, 'List: error', CREW)), ['crew@x'], 'a lifted requirement is not a lifted title');
  await call('sf_end', {});
  await call('sf_start', { org: 'stub' });
  assert.deepEqual(idsOf(await call('sf_scenario', { plan: states('List: error'), start: 'List: error' })), ['hand@x', 'empty@x', 'crew@x']);
  await call('sf_run_route', { id: 'hand@x', steps: replayed });
  tested(file, [...routes, routeOf('error@x', 'List: error')]);
  assert.equal(idsOf(await next(call, 'List: error', 'List: none', { plan: states('List: none') })), undefined);
  assert.equal(idsOf(await next(call, 'List: none', 'List: error')), undefined, 'the replay of another route lifts the title too');
});

test('route first: a retried start keeps its own route due, and drops those of another title of the run', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [routeOf('hand@x', 'the crew shows'), routeOf('empty@x', 'List: empty'), routeOf('full@x', 'List: full')]);
  const edited = (title) => ({ ...states(title)[0], requirement: `${CREW} (edited)` });
  assert.deepEqual(idsOf(await call('sf_scenario', { plan: states('List: error', 'List: full'), start: 'List: error' })), ['hand@x', 'empty@x']);
  assert.deepEqual(idsOf(await call('sf_scenario', { plan: [edited('List: error'), ...states('List: empty')], start: 'List: error' })), ['hand@x'], 'less the route that now has its scenario');
  assert.deepEqual(idsOf(await next(call, 'List: error', 'List: full', { plan: states('List: full', 'List: empty') })), ['full@x']);
  assert.deepEqual(idsOf(await call('sf_scenario', { plan: [edited('List: full'), ...states('List: empty')], start: 'List: full' })), ['full@x'], 'its own stays due under a reworded requirement');
  await call('sf_scenario', { plan: states('List: full', 'List: empty') });
  fs.writeFileSync(file, '{');
  assert.deepEqual(idsOf(await call('sf_scenario', { start: 'List: full' })), ['full@x'], 'and with a catalogue that cannot be read');
});

test('route first: a retried start goes free when its only route due is another title\'s', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [routeOf('empty@x', 'List: empty')]);
  await call('sf_scenario', { plan: states('List: error'), start: 'List: error' });
  assert.equal((await call(...open)).body.code, 'ROUTE_FIRST', 'control: alone, it waits on any route of the requirement');
  await call('sf_scenario', { plan: states('List: error', 'List: empty'), start: 'List: error' });
  assert.equal((await call(...open)).isError, false);
});

test('route first: a start on another org closes the scenario, and its refusal with it', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case' }]);
  await firstOf(call, 'Moved', 'Close a Case');
  assert.equal((await call(...open)).body.code, 'ROUTE_FIRST', 'control: refused before the move');
  await call('sf_start', { org: 'other', session: 'default' });
  const after = await call(...open);
  assert.equal(after.isError, false, JSON.stringify(after.body));
});

test('route first: a retried start keeps a replay that lifted it, and repeats a refusal still due', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case' }]);
  await firstOf(call, 'Again', 'Close a Case');
  const due = await call('sf_scenario', { start: 'Again' });
  assert.deepEqual(due.body.routeFirst?.map((r) => r.id), ['r1@x'], 'a retry before the replay still names the route');
  await call('sf_run_route', { id: 'r1@x', steps: replayed });
  await call('sf_scenario', { start: 'Again' });
  const after = await call(...open);
  assert.equal(after.isError, false, JSON.stringify(after.body));
});

test('route first: the waited-on id lifts it only with its saved steps, each {{placeholder}} filled', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case' }]);
  await firstOf(call, 'Steps', 'Close a Case');
  const changed = await call('sf_run_route', { id: 'r1@x', steps: [opened, { tool: 'sf_api', args: { ...check, path: '/string' } }] });
  assert.deepEqual([changed.body.code, /r1@x was sent with steps other than its saved ones, from step 1 \(sf_api, saved sf_api\)/.test(changed.body.message)], ['ROUTE_FIRST', true], changed.body.message);
  assert.equal((await call('sf_run_route', { id: 'r1@x', steps: [opened] })).body.code, 'ROUTE_FIRST', 'a step left out is refused');
  assert.equal((await call('sf_run_route', { id: 'r1@x', steps: [{ tool: 'sf_api', args: check }] })).isError, false, 'control: a route of looks only runs');
  assert.equal((await call(...open)).body.code, 'ROUTE_FIRST', 'but with other steps it is another route, and lifts nothing');
  assert.equal((await call('sf_run_route', { id: 'r1@x', steps: replayed })).isError, false);
  assert.equal((await call(...open)).isError, false, 'the saved steps with {{count}} filled lift it');
});

test('route first: a {{placeholder}} inside a string takes a non-empty value, and a {{stepN.path}} is compared as written', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  const made = { tool: 'sf_api', args: { path: '/created' } };
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case', route: [{ tool: 'sf_open_tab', args: { tab: 'SfUi_{{tab}}' } }, made, { tool: 'sf_api', args: { path: '/x/{{step1.recordId}}/{{n}}' } }] }]);
  await firstOf(call, 'Refs', 'Close a Case');
  const tab = (name, ref = '{{step1.recordId}}') => [{ tool: 'sf_open_tab', args: { tab: name } }, made, { tool: 'sf_api', args: { path: `/x/${ref}/5` } }];
  assert.equal((await call('sf_run_route', { id: 'r1@x', steps: tab('Other_Vf') })).body.code, 'ROUTE_FIRST', 'the literal part around the placeholder must match');
  assert.equal((await call('sf_run_route', { id: 'r1@x', steps: tab('SfUi_') })).body.code, 'ROUTE_FIRST', 'an empty placeholder is not filled');
  const ref = await call('sf_run_route', { id: 'r1@x', steps: tab('SfUi_Vf', '{{step1.Id}}') });
  assert.deepEqual([ref.body.code, /from step 2 \(sf_api/.test(ref.body.message)], ['ROUTE_FIRST', true], ref.body.message);
  assert.equal((await call('sf_run_route', { id: 'r1@x', steps: tab('SfUi_Vf', '{{step1-recordId}}') })).body.code, 'ROUTE_FIRST', 'the text around a placeholder is literal, its dot included');
  const replay = await call('sf_run_route', { id: 'r1@x', steps: tab('SfUi_Vf') });
  assert.notEqual(replay.body.code, 'ROUTE_FIRST', JSON.stringify(replay.body));
  assert.equal((await call(...open)).isError, false, 'the filled placeholder and the same reference lift it');
});

test('route first: a {{name}} sent unfilled is BAD_ARGS and lifts nothing; a {{stepN.path}} sent as saved still lifts', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  const made = { tool: 'sf_api', args: { path: '/created' } };
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case' }, { id: 'r2@x', requirement: 'Open a Case', route: [made, opened, { tool: 'sf_api', args: { ...check, path: '/x/{{step0.recordId}}' } }] }]);
  const start = await firstOf(call, 'Unfilled', 'Close a Case');
  const sent = start.body.routeFirst[0].call;
  const raw = await call(sent.tool, sent.args);
  assert.deepEqual([raw.body.code, raw.body.evidence?.step, raw.body.evidence?.arg, raw.body.evidence?.placeholder], ['BAD_ARGS', 1, 'expect.equals', '{{count}}'], JSON.stringify(raw.body));
  assert.equal((await call(...open)).body.code, 'ROUTE_FIRST', 'route first stays due');
  assert.equal((await call('sf_run_route', { id: 'r1@x', steps: replayed })).isError, false);
  assert.equal((await call(...open)).isError, false, 'the same replay filled lifts it');
  await call('sf_scenario', { end: 'Unfilled', result: 'FAIL', reason: 'x' });
  const ref = await firstOf(call, 'Ref', 'Open a Case');
  const lifted = await call('sf_run_route', ref.body.routeFirst[0].call.args);
  assert.notEqual(lifted.body.code, 'BAD_ARGS', JSON.stringify(lifted.body));
  assert.equal((await call(...open)).isError, false, 'a {{step0.recordId}} sent as saved is no placeholder to fill');
});

test('an unfilled {{name}} in a replay with no route first due runs as before', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case' }]);
  const steps = JSON.parse(fs.readFileSync(file, 'utf8')).combinations[0].route;
  const r = await call('sf_run_route', { id: 'r1@x', steps });
  assert.notEqual(r.body.code, 'BAD_ARGS', JSON.stringify(r.body));
});

test('route first: a refusal is the server holding the tester, not a tool error sf_end asks it to account for', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case' }]);
  await firstOf(call, 'Held', 'Close a Case');
  assert.equal((await call(...open)).body.code, 'ROUTE_FIRST');
  assert.equal((await call('sf_api', { path: '/fails' })).isError, true, 'control: a real tool error');
  const end = await call('sf_end', {});
  assert.deepEqual(end.body.improvements?.errors.map((e) => e.tool), ['sf_api'], JSON.stringify(end.body));
});

test('route first: no requirement, another requirement, a candidate or another app leaves the session unchanged', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t, { app: 'SfUi_App' });
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case', app: 'Other' }, { id: 'r2@x', requirement: 'Open a Case', app: 'SfUi_App' }, { id: 'r3@x' }, { id: 'r4@x', requirement: 'Any app' }]); // r3: no requirement; r4: no app
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...doc, candidates: [{ ...doc.combinations[1], id: 'c1@x', requirement: 'Draft a Case' }] }));
  for (const [title, requirement] of [['None', undefined], ['Other req', 'Delete a Case'], ['Other app', 'Close a Case'], ['Candidate', 'Draft a Case']]) {
    await call('sf_scenario', { plan: [{ title, kind: 'positive', ...(requirement && { requirement }) }] });
    const start = await call('sf_scenario', { start: title });
    assert.equal(start.body.routeFirst, undefined, title);
    assert.equal((await call(...open)).isError, false, title);
    await call('sf_scenario', { end: title, result: 'FAIL', reason: 'probe' });
  }
  await firstOf(call, 'Same app', 'Open a Case');
  assert.equal((await call(...open)).body.code, 'ROUTE_FIRST', 'control: the app the session started with matches');
  await call('sf_scenario', { end: 'Same app', result: 'FAIL', reason: 'probe' });
  await firstOf(call, 'Any app', 'Any app');
  assert.equal((await call(...open)).body.code, 'ROUTE_FIRST', 'a route that names no app matches in any app');
});

test('route first: a session started with the app\'s label matches a route that names its developer name', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t, { started: false });
  await call('sf_start', { org: 'stub', app: 'SfUi_App', appLabel: 'SF UI App' });
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case', app: 'SfUi_App' }]);
  await firstOf(call, 'Label', 'Close a Case');
  assert.equal((await call(...open)).body.code, 'ROUTE_FIRST');
});

test('route first: a login whose app failed matches on the requirement alone; an unreadable catalogue matches nothing', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t, { app: 'SfUi_App' });
  tested(file, [{ id: 'r1@x', requirement: 'Close a Case', app: 'Other' }]);
  assert.equal((await call('sf_login_as', { user: '005noapps' }, 10_000)).body.code, 'APP_UNAVAILABLE');
  await firstOf(call, 'No app', 'Close a Case');
  assert.equal((await call(...open)).body.code, 'ROUTE_FIRST');
  const broken = await serve(t, { broken: true });
  const start = await firstOf(broken.call, 'Broken', 'Close a Case');
  assert.equal(start.isError, false, JSON.stringify(start.body));
  assert.equal((await broken.call(...open)).isError, false);
});

// The end save promotes as sf_save_route does: under SF_TESTER_PROMOTE auto, the default, a route with no literal left is tested.
const lists = (file) => { const doc = JSON.parse(fs.readFileSync(file, 'utf8')); return [doc.combinations ?? [], doc.candidates ?? []].map((l) => l.map((c) => [c.id, c.status])); };

test('end save: under auto, the default, a route with no literal left is saved tested and says promoted; manual or a typo keeps a candidate', { timeout: 30_000 }, async (t) => {
  const a = await serve(t, { env: { ...made([{ Id: LIT, Name: 'SQ00000001', made: 'after' }]), SF_TESTER_PROMOTE: '' } });
  const out = (await run(a.call, 'Auto', 'PASS', [open, ['sf_api', { path: `/echo/${LIT}` }], ['sf_api', check]])).body.route;
  assert.deepEqual([out.saved, out.promoted, out.placeholders?.map((h) => h.placeholder), out.warning], [true, true, ['{{stubId}}'], undefined], JSON.stringify(out));
  assert.deepEqual(lists(a.file), [[[idOf('Auto'), 'tested']], []]);
  for (const [mode, warned] of [['manual', false], ['off', true]]) {
    const m = await serve(t, { env: { SF_TESTER_PROMOTE: mode } });
    const kept = (await run(m.call, 'Kept', 'PASS', [open, ['sf_api', check]])).body.route;
    assert.deepEqual([kept.saved, kept.promoted, /SF_TESTER_PROMOTE is "off"/.test(kept.warning ?? '')], [true, false, warned], JSON.stringify(kept));
    assert.deepEqual(lists(m.file), [[], [[idOf('Kept'), 'candidate']]], mode);
  }
});

test('end save: under auto, a literal left, a persona route or a remap stays a candidate', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t, { env: { ...made([{ Id: 'a0X5g000009SmOkEAF', Name: 'SMOKE TEST 9', made: 'after' }]), SF_TESTER_PROMOTE: 'auto' } });
  // A Name held only URL-encoded stays a literal (see the placeholder tests), so the route is no one's to promote.
  const literal = (await run(call, 'Encoded', 'PASS', [open, ['sf_api', { path: '/echo/a0X5g000009SmOkEAF/q=SMOKE+TEST+9' }], ['sf_api', check]])).body.route;
  assert.deepEqual([literal.saved, literal.promoted, literal.literals?.length], [true, false, 1], JSON.stringify(literal));
  const first = (await run(call, 'Find it', 'PASS', [open, ['sf_api', check]])).body.route;
  assert.equal(first.promoted, true, 'control: a plain route is promoted');
  await call('sf_scenario', { plan: [{ title: 'Find it', kind: 'positive', replaces: first.id }] });
  const remap = (await run(call, 'Find it', 'PASS', [open, ['sf_api', check]], false)).body.route;
  assert.deepEqual([remap.saved, remap.promoted], [true, false], JSON.stringify(remap));
  assert.equal((await call('sf_login_as', { user: '005other' })).isError, false);
  const persona = (await run(call, 'As another user', 'PASS', [open, ['sf_api', check]])).body.route;
  assert.deepEqual([persona.saved, persona.promoted], [true, false], JSON.stringify(persona));
  assert.deepEqual(lists(file), [[[idOf('Find it'), 'tested']], [[idOf('Encoded'), 'candidate'], [remap.id, 'candidate'], [persona.id, 'candidate']]]);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(doc.candidates.at(-1).validity?.persona, 'the last candidate is the persona route');
});

// A record the route made is new at each replay; one it only edits holds the result from the first run.
test('end save: under auto, a route that edits a record it did not create stays a candidate and says why; one that creates it is promoted', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t, { env: { STUB_SAVES: '1', SF_TESTER_PROMOTE: 'auto' } });
  const [MADE, OTHER] = ['a0X5g00000NeWrEcAF', 'a0X5g00000OtHeRAAV'];
  const create = [['sf_create_record', { objectApiName: 'Stub__c' }], ['sf_save', {}]];
  const edit = (recordId) => [['sf_edit_record', { recordId }], ['sf_save', {}]];
  const inline = (recordId) => [['sf_edit_inline', { recordId, field: 'Name' }], ['sf_save', {}]];
  const row = (action, args) => [['sf_list', { action, ...args }]];
  const saves = async (title, calls) => (await run(call, title, 'PASS', [...calls, ['sf_api', check]])).body.route;
  const why = (step, tool = 'sf_save') => `step ${step} ${tool} edits a record that no sf_create_record of the route made, so a replay may find the new value already there: read the route, and unless it makes that record itself, give it one of its own (create and perRoute) before you promote it`;
  const drafts = [];
  for (const [title, calls, reasons] of [
    ['Edits', edit(OTHER), [why(1)]],
    ['Edits inline', [open, ...inline(OTHER)], [why(2)]],
    ['Creates one, edits another', [...create, ...edit(OTHER)], [why(3)]],
    ['Creates one, edits another inline', [...create, ...inline(OTHER)], [why(3)]],
    ['Edits, then creates', [...edit(OTHER), ...create], [why(1)]],
    ['Edits a row', [open, ...row('edit', { row: OTHER, column: 'Name', value: 'x' })], [why(1, 'sf_list')]],
    ['Edits rows, one its own', [...create, ...row('massEdit', { rows: [MADE, OTHER], column: 'Name', value: 'x' })], [why(2, 'sf_list')]],
    ['Gives rows away', [open, ...row('changeOwner', { rows: [OTHER], owner: 'A' })], [why(1, 'sf_list')]],
    // The record that the put-right save made is the route's own: its later edit is no reason.
    ['Is blocked, then creates and edits it', [create[0], ['sf_set_fields', { values: { Name: 'block' } }], ['sf_save', {}], ['sf_set_fields', { values: { Name: 'ok' } }], ['sf_save', {}], ...edit(MADE)], ['step 3 sf_save put right a blocked save that is left out, so the route does not test that block']],
    ['Edits its own, blocked then right', [...create, edit(MADE)[0], ['sf_set_fields', { values: { Name: 'block' } }], ['sf_save', {}], ['sf_set_fields', { values: { Name: 'ok' } }], ['sf_save', {}]], ['step 5 sf_save put right a blocked save that is left out, so the route does not test that block']],
    ['Moves a card', [open, ...row('move', { row: OTHER, to: 'Done' })], [why(1, 'sf_list')]],
  ]) {
    const out = await saves(title, calls);
    assert.deepEqual([out.saved, out.promoted], [true, false], `${title}: ${JSON.stringify(out)}`);
    assert.equal(out.note, `kept a candidate, as a replay may fail or prove nothing: ${reasons.join('; ')}`, title);
    drafts.push([out.id, 'candidate']);
  }
  const promoted = [];
  for (const [title, calls] of [
    ['Creates', create],
    ['Creates, then edits it', [...create, ...edit(MADE), ...inline(MADE.slice(0, 15))]],
    ['Creates, then edits its row', [...create, ...row('edit', { row: MADE, column: 'Name', value: 'x' }), ...row('changeOwner', { rows: [MADE], owner: 'A' })]],
    ['Only opens an edit', [open, edit(OTHER)[0]]],
    ['Selects a row', [open, ...row('select', { rows: [OTHER] })]],
  ]) {
    const out = await saves(title, calls);
    assert.deepEqual([out.saved, out.promoted, out.note], [true, true, undefined], `${title}: ${JSON.stringify(out)}`);
    promoted.push([out.id, 'tested']);
  }
  assert.deepEqual(lists(file), [promoted, drafts]);
});

test('end save: under auto, a route whose wait matched an error toast, or one of several conditions with no success toast, stays a candidate and says why', { timeout: 30_000 }, async (t) => {
  const late = ['sf_press', { key: 'Late' }];
  const either = [{ toast: 'Saved' }, { toast: 'Could not save' }];
  const none = 'waited for any of 2 conditions and matched no success toast';
  for (const [toast, any, reason] of [
    [{ type: 'error', title: 'Not saved' }, [{ toast: 'saved', type: 'error' }], 'matched an error toast'],
    [{ type: 'error', title: 'Not saved' }, [{ toast: 'saved' }], 'matched an error toast'],
    [{ type: 'error', title: 'Could not save' }, either, 'matched an error toast'],
    [{ type: 'warning' }, either, none],
    [{ type: 'other' }, either, none],
    [{}, [{ toast: 'Could not save' }, { text: 'Done' }], none],
    [{}, [{ text: 'Done' }], undefined],
    [{}, either, undefined],
    [{}, [{ toast: 'Saved', type: 'success' }, { toast: 'save', type: 'error' }], undefined],
    [{}, [{ toast: 'Saved' }], undefined],
    [{ type: 'warning' }, [{ toast: 'Saved' }], undefined],
  ]) {
    const { call, file } = await serve(t, { org: 'toasts', env: { STUB_LATE: JSON.stringify(toast), SF_TESTER_PROMOTE: '' } });
    const out = (await run(call, 'Waits', 'PASS', [open, late, ['sf_wait', { any, timeoutMs: 1_500 }], ['sf_api', check]])).body.route;
    const note = reason && `kept a candidate, as a replay may fail or prove nothing: step 2 sf_wait ${reason}`;
    assert.deepEqual([out.saved, out.promoted, out.note], [true, !reason, note], JSON.stringify([toast, any, out]));
    assert.deepEqual(lists(file)[reason ? 1 : 0], [[idOf('Waits'), reason ? 'candidate' : 'tested']]);
  }
});

// The page takes the text away for a second, as a redraw after a save does: the saved route holds only the wait that passed after it.
test('end save: under auto, a stays wait that passed only after its text left keeps the route a candidate and says why', { timeout: 60_000 }, async (t) => {
  const stays = ['sf_wait', { text: 'Done', stays: true, timeoutMs: 5_000 }];
  const card = (lwcNth) => ['sf_wait', { ...stays[1], lwcApiName: 'card', ...(lwcNth && { lwcNth }) }];
  for (const [env, calls, step] of [
    [{ STUB_LEAVES: '500', STUB_BACK: '1500' }, [stays, stays], 1],
    // The same check, aimed or written in another way.
    [{ STUB_LEAVES: '500', STUB_BACK: '1500' }, [stays, ['sf_wait', { ...stays[1], exact: false }]], 1],
    [{ STUB_LEAVES: '500', STUB_BACK: '1500' }, [stays, ['sf_wait', { ...stays[1], inModal: false }]], 1],
    [{ STUB_LEAVES: '500', STUB_BACK: '1500' }, [card(), card(2)], 1],
    // Another copy is another check: only the retry of the copy whose text left is in doubt.
    [{ STUB_LEAVES: '500', STUB_BACK: '1500' }, [card(1), card(2), card(1)], 2],
    [{ STUB_LEAVES: '500', STUB_BACK: '1500' }, [stays, ['sf_press', { key: 'Late' }], stays]],
    [{}, [stays, stays]],
  ]) {
    const { call, file } = await serve(t, { org: 'toasts', env: { ...env, SF_TESTER_PROMOTE: '' } });
    const end = (await run(call, 'Waits', 'PASS', [open, ...calls])).body;
    assert.equal(end.verdict, 'PASS', JSON.stringify(end));
    const note = step && `kept a candidate, as a replay may fail or prove nothing: step ${step} sf_wait with stays passed only after its text left on an earlier try`;
    assert.deepEqual([end.route.saved, end.route.promoted, end.route.note], [true, !step, note], JSON.stringify(end.route));
    assert.deepEqual(lists(file)[step ? 1 : 0], [[idOf('Waits'), step ? 'candidate' : 'tested']]);
  }
});

test('a check of the density is kept in the route, and a replay at another density, or on a page that does not say, fails on it', { timeout: 30_000 }, async (t) => {
  const held = { selector: 'x', expect: { path: 'density', value: 'Compact' } };
  const tall = { selector: 'x', expect: { path: 'elements.0.rect.height', value: 200 } };
  const { call, saved } = await serve(t, { env: { STUB_DENSITY: 'Compact' } });
  const end = await run(call, 'Drawn at Compact', 'PASS', [open, ['sf_measure', held], ['sf_measure', tall]]);
  assert.deepEqual(end.body.checks.map((c) => [c.pass, c.weak]), [[true, undefined], [true, undefined]], JSON.stringify(end.body)); // the density check is no look that the next one copies
  const [{ route: steps }] = saved();
  assert.deepEqual(steps.filter((s) => s.tool === 'sf_measure').map((s) => s.args), [held, tall]);
  assert.equal((await call('sf_run_route', { steps })).isError, false);
  for (const [env, actual] of [[{ STUB_DENSITY: 'Comfy' }, 'Comfy'], [{}, null]]) {
    const { isError, body } = await (await serve(t, { env })).call('sf_run_route', { steps });
    assert.deepEqual([isError, body.code, body.evidence.failedAt, body.evidence.code], [true, 'ROUTE_STEP_FAILED', 2, 'MEASURE_MISMATCH'], `${actual}: ${JSON.stringify(body)}`);
    assert.match(body.message, new RegExp(`density is ${JSON.stringify(actual)}, not "Compact"`));
  }
});

test('a check of the density alone proves no PASS and saves no route, and its fail counts', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { env: { STUB_DENSITY: ',,Compact' } }); // the first call reads it twice
  const held = ['sf_measure', { selector: 'x', expect: { path: 'density', value: 'Compact' } }];
  const ends = async (title, calls) => { const { body } = await run(call, title, 'PASS', calls); return [body.verdict, body.weak, body.route?.reason]; };
  assert.deepEqual(await ends('Not read', [open, held, ['sf_api', check]]), ['FAIL', undefined, undefined]);
  assert.deepEqual(await ends('Alone', [open, held]), ['PASS', true, 'NO_CHECK']);
  assert.deepEqual(await ends('Checked too early', [['sf_api', check], open, held]), ['PASS', undefined, 'NO_CHECK']);
  assert.deepEqual(saved(), []);
});

test('a whole switch of the density, its dialog gone and the density read, proves no PASS and saves no route; a layout check beside it does', { timeout: 30_000 }, async (t) => {
  const held = ['sf_measure', { selector: 'x', expect: { path: 'density', value: 'Compact' } }];
  const tall = ['sf_measure', { selector: 'x', expect: { path: 'elements.0.rect.height', value: 200 } }];
  const clicks = ['View profile', 'Compact', 'Refresh Now'].map((text) => ['sf_click', { text }]);
  const gone = { text: 'Refresh Now', gone: true };
  // A session each, side by side: the text leaves once a session, and a wait for one already gone takes 3 s.
  await Promise.all([gone, { any: [gone] }].flatMap((wait) => [
    ['Only switches', [], [], [true, 'NO_CHECK']],
    ['Checked too early', [['sf_api', check]], [], [undefined, 'NO_CHECK']], // strong, so only the steps of the route refuse it
    ['Checks the layout', [], [tall], [undefined, undefined]],
  ].map(async ([title, before, after, expected]) => {
    const { call } = await serve(t, { org: 'toasts', env: { STUB_DENSITY: 'Compact', STUB_TEXT: 'Refresh Now', STUB_LEAVES: '300' } });
    const { body } = await run(call, title, 'PASS', [...before, open, ...clicks, ['sf_wait', wait], held, ...after]);
    assert.deepEqual(body.checks.slice(before.length).map((c) => [c.tool, c.pass, c.weak]), [['sf_wait', true, undefined], ['sf_measure', true, undefined], ...after.map(([tool]) => [tool, true, undefined])], title);
    assert.deepEqual([body.verdict, body.weak, body.route.reason], ['PASS', ...expected], `${title}: ${JSON.stringify(body)}`);
  })));
});

// The switch is saved on the user, and its put-back is a later step that a replay which fails never reaches.
test('end save: a route that switches the display density stays a candidate and says why; a click on one of its words alone does not', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { env: { SF_TESTER_PROMOTE: 'auto', STUB_DENSITY: 'Compact' } });
  const click = (by, label) => ['sf_click', { [by]: label }];
  const held = ['sf_measure', { selector: 'x', expect: { path: 'density', value: 'Compact' } }];
  const tall = ['sf_measure', { selector: 'x', expect: { path: 'elements.0.rect.height', value: 200 } }]; // the proof, which a density is not
  const refresh = click('text', 'Refresh Now');
  const there = [click('name', 'View profile'), click('text', 'Compact'), refresh, held, tall];
  for (const [title, calls, step] of [
    ['Switches and puts back', [open, ...there, click('name', 'View profile'), click('text', 'Comfy'), refresh], 3], // the viewport step that a layout check adds counts
    ['Clicks a Compact of the page, then switches', [open, click('name', 'Compact'), ...there], 4],
    ['Switches by name', [open, click('name', 'Comfy'), click('name', 'Refresh Now'), ['sf_api', check]], 1],
    ['Holds the user\'s own', [open, held, tall]],
    ['Clicks a Compact of the page', [open, click('name', 'Compact'), held, tall]],
    ['Refreshes only', [open, refresh, held, tall]],
    ['Refreshes, then clicks a Compact', [open, refresh, click('name', 'Compact'), held, tall]],
  ]) {
    const out = (await run(call, title, 'PASS', calls)).body.route;
    assert.deepEqual([out.saved, out.promoted], [true, step === undefined], `${title}: ${JSON.stringify(out)}`);
    assert.equal(out.note, step && `kept a candidate, as a replay may fail or prove nothing: step ${step} sf_click switches the display density, a setting saved on the user: a replay that stops before the route puts it back leaves it switched, and the next replay cannot click the density that is already on`, title);
  }
});

// The same route saved by hand: the tester's word that it is sound does not promote it either.
test('sf_save_route with promote keeps a route that switches the display density a candidate, and says why', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t, { env: { SF_TESTER_PROMOTE: 'auto' } });
  const click = (text) => ({ tool: 'sf_click', args: { text } });
  const save = async (id, steps, promote) => (await call('sf_save_route', { id, component: id, container: 'x', interaction: 'i', task: 't', requirement: 'r', promote, route: [opened, ...steps, { tool: 'sf_api', args: check }] })).body;
  const out = await save('switch@x', [click('Compact'), click('Refresh Now')], true);
  assert.deepEqual([out.promoted, out.note], [false, 'kept a candidate, as a replay may fail or prove nothing: step 1 sf_click switches the display density, a setting saved on the user: a replay that stops before the route puts it back leaves it switched, and the next replay cannot click the density that is already on'], JSON.stringify(out));
  const plain = await save('plain@x', [click('Compact')], true);
  assert.deepEqual([plain.promoted, plain.note], [true, undefined], JSON.stringify(plain));
  const unasked = await save('unasked@x', [click('Compact'), click('Refresh Now')]);
  assert.deepEqual([unasked.promoted, unasked.note], [false, undefined], JSON.stringify(unasked));
  const bare = await save('bare@x', [{ tool: 'sf_click' }], true); // a click with no args is no switch
  assert.equal(bare.promoted, true, JSON.stringify(bare));
  assert.deepEqual(lists(file), [[['plain@x', 'tested'], ['bare@x', 'tested']], [['switch@x', 'candidate'], ['unasked@x', 'candidate']]]);
});

test('sf_save_route reads the label of a density click as sf_click does', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { env: { SF_TESTER_PROMOTE: 'auto' } });
  let n = 0;
  const promoted = async (...clicks) => (await call('sf_save_route', { id: `clicks${n += 1}@x`, component: 'clicks', container: 'x', interaction: 'i', task: 't', requirement: 'r', promote: true, route: [opened, ...clicks.map(({ tool = 'sf_click', ...args }) => ({ tool, args })), { tool: 'sf_api', args: check }] })).body.promoted;
  const refresh = { text: 'Refresh Now' };
  for (const [args, expected] of [
    [{ name: 'Display density', text: 'Compact' }, false],
    [{ name: 'Compact', text: 'Save' }, true], // text is the one it aims at
    [{ name: 'Compact', text: '' }, false],
    [{ text: '{{density}}' }, false],
    [{ name: 'Density {{density}}' }, false],
  ]) assert.equal(await promoted(args, refresh), expected, JSON.stringify(args));
  assert.equal(await promoted({ text: '{{density}}' }), true, 'nothing saves it');
  assert.equal(await promoted({ tool: 'sf_wait', text: '{{note}}' }, refresh), true, 'no click');
  assert.equal(await promoted(refresh, { text: '{{density}}' }), true, 'saved before it');
});

// Why a success toast that met one of several conditions is no doubt: the step is saved with that toast's type.
test('end save: a promoted wait for either of two toasts fails a replay that shows the error toast', { timeout: 30_000 }, async (t) => {
  const wait = (...any) => [open, ['sf_press', { key: 'Late' }], ['sf_wait', { any, timeoutMs: 1_500 }], ['sf_api', check]];
  const { call, file } = await serve(t, { org: 'toasts', env: { SF_TESTER_PROMOTE: '' } });
  await run(call, 'Untyped', 'PASS', wait({ toast: 'Could not save' }, { toast: 'Saved' }));
  await run(call, 'Typed', 'PASS', wait({ toast: 'save', type: 'error' }, { toast: 'save', type: 'success' }));
  const routes = JSON.parse(fs.readFileSync(file, 'utf8')).combinations;
  assert.deepEqual(routes.map((r) => r.id), [idOf('Untyped'), idOf('Typed')], 'both are promoted');
  for (const [toast, code] of [[{}, undefined], [{ type: 'error', title: 'Could not save' }, 'TIMEOUT'], [{ type: 'error', title: 'Not saved' }, 'TIMEOUT']]) {
    const page = await serve(t, { org: 'toasts', env: { STUB_LATE: JSON.stringify(toast) } });
    for (const { id, route } of routes) {
      const { body } = await page.call('sf_run_route', { steps: route });
      assert.deepEqual([body.evidence?.code, body.evidence?.failedAt], [code, code && 2], `${id} ${JSON.stringify(toast)}: ${JSON.stringify(body)}`);
    }
  }
});

// sf_run_route fails a save that was blocked, met a conflict or changed nothing, so a promoted route must hold none.
test('end save: a blocked save that was put right is left out, and it or any other save a replay refuses keeps the route a candidate', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t, { env: { STUB_SAVES: '1', SF_TESTER_PROMOTE: 'auto' } });
  const [create, save] = [['sf_create_record', { objectApiName: 'Stub__c' }], ['sf_save', {}]];
  const set = (Name) => ['sf_set_fields', { values: { Name } }];
  const edit = ['sf_edit_record', { recordId: 'a0X5g00000NeWrEcAF' }];
  const saves = async (title, calls) => (await run(call, title, 'PASS', [...calls, ['sf_api', check]])).body.route;
  for (const [title, calls, tools] of [
    ['Put right', [create, set('block'), save, set('ok'), save], ['sf_create_record', 'sf_set_fields', 'sf_set_fields', 'sf_save', 'sf_api']],
    ['Put right by a fill', [create, set('block'), save, ['sf_fill', { name: 'Reason', value: 'x' }], save], ['sf_create_record', 'sf_set_fields', 'sf_fill', 'sf_save', 'sf_api']],
    ['Put right at the second try', [create, set('block'), save, ['sf_page_errors', {}], set('block'), save, set('ok'), save], ['sf_create_record', 'sf_set_fields', 'sf_page_errors', 'sf_set_fields', 'sf_set_fields', 'sf_save', 'sf_api']],
    ['Put right, then past a duplicate alert', [create, set('block'), save, set('duplicate'), save, save], ['sf_create_record', 'sf_set_fields', 'sf_set_fields', 'sf_save', 'sf_save', 'sf_api']],
  ]) {
    const out = await saves(title, calls);
    // The block can be what the scenario proves, and the route no longer tries it: a person decides.
    const at = tools.indexOf('sf_save');
    assert.deepEqual([out.promoted, out.note], [false, `kept a candidate, as a replay may fail or prove nothing: step ${at} sf_save put right a blocked save that is left out, so the route does not test that block`], `${title}: ${JSON.stringify(out)}`);
    const { route } = JSON.parse(fs.readFileSync(file, 'utf8')).candidates.find((c) => c.id === out.id);
    assert.deepEqual(route.map((x) => x.tool), tools, title);
  }
  for (const [title, calls, reason] of [
    ['Stays blocked', [create, set('block'), save], 'step 2 sf_save was blocked'],
    ['Saved again as it was', [create, set('block'), save, ['sf_page_errors', {}], save], 'step 2 sf_save was blocked'],
    ['Blocked, then a new form', [create, set('block'), save, create, save], 'step 2 sf_save was blocked'],
    ['Blocked, and a step that may need the block', [create, set('block'), save, open, save], 'step 2 sf_save was blocked'],
    ['Blocked, then a conflict', [create, set('block'), save, set('conflict'), save, save], 'step 2 sf_save was blocked, and a replay fails on such a save; step 4 sf_save met a conflict'],
    ['Conflict', [create, save, edit, set('conflict'), save, save], 'step 4 sf_save met a conflict'],
    ['Duplicate alert', [create, set('duplicate'), save, ['sf_page_errors', {}], save], 'step 2 sf_save met a duplicate alert'],
    ['Unchanged', [create, save, edit, set('held'), save], 'step 4 sf_save changed nothing'],
  ]) {
    const out = await saves(title, calls);
    assert.deepEqual([out.promoted, out.note], [false, `kept a candidate, as a replay may fail or prove nothing: ${reason}, and a replay fails on such a save`], `${title}: ${JSON.stringify(out)}`);
  }
  // A duplicate alert the next step saves past is how the flow goes, so the route is promoted and replays.
  const past = await saves('Saved past the alert', [create, set('duplicate'), save, save]);
  assert.deepEqual([past.promoted, past.note], [true, undefined], JSON.stringify(past));
  const { route } = JSON.parse(fs.readFileSync(file, 'utf8')).combinations.find((c) => c.id === past.id);
  const replay = await call('sf_run_route', { steps: route });
  assert.equal(replay.isError, false, JSON.stringify(replay.body));
  assert.equal(replay.body.steps.some((x) => x.skipped), false, 'the save past the alert runs');
  // With the similar record gone the first save saves, and no form is left for the second: skipped, and the step says so.
  // A later step still reads the record's id from it.
  const [step, ok] = [{ tool: 'sf_save' }, { tool: 'sf_set_fields', args: { values: { Name: 'ok' } } }];
  const gone = await call('sf_run_route', { steps: [route[0], ok, step, step, { tool: 'sf_edit_record', args: { recordId: '{{step3.recordId}}' } }] });
  assert.equal(gone.isError, false, JSON.stringify(gone.body));
  assert.deepEqual(gone.body.steps.map((x) => !!x.skipped), [false, false, false, true, false]);
  const alone = await call('sf_run_route', { steps: [...route.slice(0, 3), { tool: 'sf_page_errors' }, step] });
  assert.deepEqual([alone.body.evidence?.failedAt, alone.body.evidence?.code], [2, 'SAVE_BLOCKED'], JSON.stringify(alone.body));
  assert.match(alone.body.evidence.error, /a duplicate alert showed and the next step is no sf_save/);
});

test('end save: a route with a literal left and a doubt says both', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { env: { ...made([{ Id: 'a0X5g000009SmOkEAF', Name: 'SMOKE TEST 9', made: 'after' }]), STUB_SAVES: '1', SF_TESTER_PROMOTE: 'auto' } });
  const out = (await run(call, 'Both', 'PASS', [['sf_edit_record', { recordId: 'a0X5g000009SmOkEAF' }], ['sf_save', {}], ['sf_api', { path: '/echo/q=SMOKE+TEST+9' }], ['sf_api', check]])).body.route;
  assert.equal(out.promoted, false, JSON.stringify(out));
  assert.match(out.note, /^kept a candidate that sf_promote_route refuses: .*\. kept a candidate, as a replay may fail or prove nothing: step 1 sf_save edits/);
});

test('end save: a route promoted under auto lifts route first for its requirement for the rest of the run, not the next run', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { env: { SF_TESTER_PROMOTE: 'auto' } });
  await call('sf_scenario', { plan: [{ title: 'Saves', kind: 'positive', requirement: 'Close a Case' }, { title: 'Again', kind: 'positive', requirement: ' close a case. ' }] });
  assert.equal((await run(call, 'Saves', 'PASS', [open, ['sf_api', check]], false)).body.route.promoted, true);
  const again = await call('sf_scenario', { start: 'Again' });
  assert.equal(again.body.routeFirst, undefined, JSON.stringify(again.body));
  assert.equal((await call(...open)).isError, false, 'the open tool is allowed');
  await call('sf_end', {});
  await call('sf_start', { org: 'stub' }); // control: a new run waits on it again
  assert.deepEqual((await firstOf(call, 'Next', 'Close a Case')).body.routeFirst?.map((r) => r.id), [idOf('Saves')]);
});

test('end save: a state saved promoted goes free for the rest of the run, and does not free one with a route of its own', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t, { env: { SF_TESTER_PROMOTE: 'auto' } });
  tested(file, [routeOf('full@x', 'List: full')]);
  await call('sf_scenario', { plan: states('List: empty', 'List: full') });
  assert.equal((await run(call, 'List: empty', 'PASS', [open, ['sf_api', check]], false)).body.route.promoted, true);
  assert.equal(idsOf(await call('sf_scenario', { start: 'List: empty' })), undefined);
  assert.deepEqual(idsOf(await next(call, 'List: empty', 'List: full')), ['full@x']);
});

test('route first lists the value each placeholder was saved with, so the saved record can be replayed', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { env: { ...made([{ Id: LIT, Name: 'SQ00000001', made: 'after' }]), SF_TESTER_PROMOTE: 'auto' } });
  await call('sf_scenario', { plan: [{ title: 'Saves', kind: 'positive', requirement: 'Close a Case' }] });
  assert.equal((await run(call, 'Saves', 'PASS', [open, ['sf_api', { path: `/echo/${LIT}` }], ['sf_api', check]], false)).body.route.promoted, true);
  await call('sf_end', {});
  await call('sf_start', { org: 'stub' });
  const [due] = (await firstOf(call, 'Next', 'Close a Case')).body.routeFirst ?? [];
  assert.deepEqual([due?.placeholders, due?.values], [['stubId'], { stubId: LIT }], JSON.stringify(due));
  const bare = await serve(t, { catalogue: false }); // the bundled routes only: no saved values, and the start still opens
  const start = await firstOf(bare.call, 'Plain', 'Close a Case');
  assert.equal(start.isError, false, JSON.stringify(start.body));
});

test('end save: a password that a step typed is a placeholder with no value, in a candidate that says so', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t, { env: { SF_TESTER_PROMOTE: 'auto' } });
  const typed = (name) => ['sf_fill', { name, value: 'hunter2' }];
  const out = (await run(call, 'Signs in', 'PASS', [open, typed('Pass phrase'), ['sf_api', check]])).body.route;
  assert.deepEqual([out.saved, out.promoted], [true, false], JSON.stringify(out));
  assert.match(out.note, /step 1 sf_fill typed a password, which is not kept: a replay needs a value for \{\{password_Pass_phrase\}\}/);
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.doesNotMatch(JSON.stringify(kept), /hunter2/);
  assert.deepEqual([kept.candidates[0].route[1].args.value, kept.candidates[0].needs, kept.placeholders.password_Pass_phrase],
    ['{{password_Pass_phrase}}', ['password_Pass_phrase'], { about: 'what to type in the password box "Pass phrase"; its value is not kept' }]);
  assert.equal((await run(call, 'Types', 'PASS', [open, typed('Notes'), ['sf_api', check]])).body.route.promoted, true, 'control: a plain box');
  assert.match(fs.readFileSync(file, 'utf8'), /hunter2/);
});

test('end save: a placeholder holds one password of one box, and never one the catalogue holds', { timeout: 30_000 }, async (t) => {
  const { call, file } = await serve(t);
  const typed = (name, value) => ['sf_fill', { name, value }];
  const kept = async (title, fills) => {
    assert.equal((await run(call, title, 'PASS', [open, ...fills, ['sf_api', check]])).body.route.saved, true);
    const { candidates, placeholders } = JSON.parse(fs.readFileSync(file, 'utf8'));
    const { route, needs } = candidates.at(-1);
    const names = route.slice(1, -1).map((x) => x.args.value.slice(2, -2));
    assert.deepEqual([...needs].sort(), [...new Set(names)].sort());
    return { names, about: names.map((n) => placeholders[n].about.match(/"(.*)"/)[1]) };
  };
  const [first, again, right] = (await kept('Wrong then right', [typed('Pass', 'wrong'), typed('Pass', 'wrong'), typed('Pass', 'right')])).names;
  assert.equal(first, 'password_Pass');
  assert.equal(again, first, 'control: the same password in the same box');
  assert.notEqual(right, first, 'another password in that box');
  const signs = await kept('Two labels', [typed('密码 pass', 'one'), typed('口令 pass', 'one')]);
  assert.notEqual(signs.names[0], signs.names[1], 'two boxes whose labels give one name');
  assert.deepEqual(signs.about, ['密码 pass', '口令 pass']);
  const other = await kept('Another site', [typed('Pass', 'wrong')]);
  assert.notEqual(other.names[0], first, 'a value given for the first route is not typed in this one');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /"(wrong|right|one)"/);
});

test('end save: under auto, a route whose Name read failed stays a candidate and says unread', { timeout: 30_000 }, async (t) => {
  for (const [fails, promoted] of [['1', false], ['', true]]) {
    const { call, file } = await serve(t, { env: { ...made([{ Id: LIT, Name: 'SQ00000001', made: 'after' }]), STUB_QUERY_FAILS: fails, SF_TESTER_PROMOTE: 'auto' } });
    const out = (await run(call, 'Unread', 'PASS', [open, ['sf_api', { path: `/echo/${LIT}` }], ['sf_click', { text: 'SQ00000001' }], ['sf_api', check]])).body.route;
    assert.deepEqual([out.saved, out.promoted, out.unread], [true, promoted, fails ? true : undefined], JSON.stringify(out));
    assert.deepEqual(lists(file)[promoted ? 0 : 1], [[idOf('Unread'), promoted ? 'tested' : 'candidate']], fails ? 'failed read' : 'control');
  }
});

test('end save: a route promoted under auto meets the next run\'s scenario of the same requirement with routeFirst; under manual none', { timeout: 30_000 }, async (t) => {
  for (const [mode, due] of [['', [idOf('Saves')]], ['manual', undefined]]) {
    const { call } = await serve(t, { env: { SF_TESTER_PROMOTE: mode } });
    await call('sf_scenario', { plan: [{ title: 'Saves', kind: 'positive', requirement: 'Close a Case' }] });
    assert.equal((await run(call, 'Saves', 'PASS', [open, ['sf_api', check]], false)).body.route.saved, true, mode);
    await call('sf_end', {});
    await call('sf_start', { org: 'stub' }); // a new run
    const start = await firstOf(call, 'Again', 'Close a Case');
    assert.deepEqual(start.body.routeFirst?.map((r) => r.id), due, `${mode || 'auto'}: ${JSON.stringify(start.body)}`);
  }
});

test('the end of the last scenario closes the session with close, and hands back what sf_end does', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const body = async (args) => (await call('sf_scenario', args)).body;
  const live = async () => (await call('sf_whoami')).body.code !== 'NO_SESSION';
  await call('sf_scenario', { plan: [{ title: 'Last', kind: 'positive' }], start: 'Last' });
  await call(...open);
  await call('sf_click', { name: 'Nowhere' }); // an error sf_end lists
  await call('sf_api', check);
  const end = await body({ end: 'Last', result: 'PASS', close: true });
  assert.deepEqual([end.verdict, end.route.saved, saved().length], ['PASS', true, 1], JSON.stringify(end));
  assert.deepEqual(end.closed.improvements.errors.map((e) => [e.tool, e.code]), [['sf_click', 'NOT_FOUND']]);
  assert.equal(await live(), false, 'the browser is gone');
  assert.equal((await call('sf_end')).body.improvements, undefined, 'and so is what it held');
});

test('close leaves the session open while its last scenario needs another step', { timeout: 60_000 }, async (t) => {
  const { call } = await serve(t);
  const live = async () => (await call('sf_whoami')).body.code !== 'NO_SESSION';
  const end = async (title, calls, args, kind = 'positive') => {
    await call('sf_scenario', { plan: [{ title, kind }], start: title });
    for (const [name, a] of calls) await call(name, a);
    return (await call('sf_scenario', { end: title, close: true, ...args })).body;
  };
  const weak = await end('Weak', [open], { result: 'PASS' });
  assert.deepEqual([weak.closed, weak.stillOpen, await live()], [false, 'no check proves the PASS: run the scenario again with a check of what the requirement says', true]);
  const over = await end('Overruled', [open, ['sf_api', { path: '/number', expect: { path: 'result', equals: 5 } }]], { result: 'PASS' });
  assert.deepEqual([over.verdict, over.closed, await live()], ['FAIL', false, true]);
  assert.match(over.stillOpen, /^a failed check overruled the result: the FAIL stands/);
  // Its check ran before its page opened, so the route proves nothing after the entry and waits for a save by hand.
  const unsaved = await end('Not saved', [['sf_api', check], ['sf_create_record', { objectApiName: 'Stub__c' }]], { result: 'PASS' });
  assert.deepEqual([unsaved.verdict, unsaved.route.saved, unsaved.closed], ['PASS', false, false], JSON.stringify(unsaved));
  assert.match(unsaved.stillOpen, new RegExp(`the route was not saved \\(${unsaved.route.reason}\\): save it with sf_save_route`));
  // A FAIL the tester reports, and a negative that saves no route, need nothing more.
  const fail = await end('Failed', [open, ['sf_api', { path: '/number', expect: { path: 'result', equals: 5 } }]], { result: 'FAIL', reason: 'probe' });
  assert.deepEqual([fail.verdict, fail.stillOpen, await live()], ['FAIL', undefined, false], JSON.stringify(fail));
});

test('close goes with an end that starts nothing, and a refused one changes nothing', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t);
  await call('sf_scenario', { plan: [{ title: 'A', kind: 'negative' }, { title: 'B', kind: 'positive' }], start: 'A' });
  for (const args of [{ start: 'B', close: true }, { end: 'A', result: 'PASS', start: 'B', close: true }, { end: 'A', result: 'PASS', plan: [{ title: 'C', kind: 'positive' }], close: true },
    { plan: [{ title: 'D', kind: 'positive' }, { title: 'E', kind: 'positive' }], start: 'D', end: 'D', result: 'FAIL', close: true }]) assert.equal((await call('sf_scenario', args)).body.code, 'BAD_ARGS', JSON.stringify(args));
  await call('sf_api', check);
  const end = (await call('sf_scenario', { plan: [{ title: 'A', kind: 'negative' }], end: 'A', result: 'PASS', close: true })).body; // its own plan is no other scenario
  assert.deepEqual([end.verdict, end.checks.length, end.route.reason, end.stillOpen], ['PASS', 1, 'NEGATIVE', undefined], JSON.stringify(end));
  assert.deepEqual(end.closed.improvements.errors.map((e) => e.code), ['BAD_ARGS', 'BAD_ARGS', 'BAD_ARGS', 'BAD_ARGS']);
  assert.equal((await call('sf_whoami')).body.code, 'NO_SESSION');
  // One call that plans, starts and ends the same scenario is a FAIL not tried, and can close.
  await call('sf_start', { org: 'stub' });
  const once = (await call('sf_scenario', { plan: [{ title: 'D', kind: 'positive' }], start: 'D', end: 'D', result: 'FAIL', reason: 'not tested', close: true })).body;
  assert.deepEqual([once.verdict, once.stillOpen, (await call('sf_whoami')).body.code], ['FAIL', undefined, 'NO_SESSION'], JSON.stringify(once));
});

test('a browser that does not close keeps the verdict, and close closes the named session only', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { org: 'noquit' });
  await call('sf_scenario', { plan: [{ title: 'A', kind: 'positive' }], start: 'A' });
  const end = await call('sf_scenario', { end: 'A', result: 'FAIL', reason: 'probe', close: true });
  assert.deepEqual([end.isError, end.body.verdict, end.body.closed], [false, 'FAIL', false]);
  assert.match(end.body.stillOpen, /closing the browser failed \(stub: Chrome would not quit\).*: only sf_end is left/);
  assert.deepEqual((await call('sf_end')).body.improvements.errors.map((e) => [e.tool, e.code]), [['sf_scenario', 'UNEXPECTED']], 'the failed close is one of the run\'s errors');
  const leak = await serve(t, { org: 'noquit-leak' });
  await leak.call('sf_scenario', { plan: [{ title: 'A', kind: 'positive' }], start: 'A' });
  const cut = JSON.stringify((await leak.call('sf_scenario', { end: 'A', result: 'FAIL', reason: 'probe', close: true })).body);
  assert.ok(cut.includes('x'.repeat(266)) && !cut.includes('00Dstub') && !cut.includes('y'.repeat(100)), cut.slice(0, 900));
  const two = await serve(t);
  const id = (await two.call('sf_start', { org: 'stub', session: 'new' })).body.session;
  await two.call('sf_scenario', { session: id, plan: [{ title: 'A', kind: 'negative' }], start: 'A' });
  await two.call('sf_api', { ...check, session: id });
  const closed = (await two.call('sf_scenario', { session: id, end: 'A', result: 'PASS', close: true })).body;
  assert.deepEqual([closed.stillOpen, closed.closed.calls], [undefined, { used: 1, budget: 0 }]);
  assert.equal((await two.call('sf_whoami', { session: id })).body.code, 'NO_SESSION');
  assert.notEqual((await two.call('sf_whoami')).body.code, 'NO_SESSION', 'the default session is still open');
});

test('a last scenario whose route an org read kept from being saved leaves its session open to save it by hand', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { env: { STUB_SAVE_FAILS: '1' } });
  await call('sf_scenario', { plan: [{ title: 'Last', kind: 'positive' }], start: 'Last' });
  await call(...open);
  await call('sf_api', check);
  const { body } = await call('sf_scenario', { end: 'Last', result: 'PASS', close: true });
  assert.deepEqual([body.route.reason, body.closed], ['API_ERROR', false], JSON.stringify(body));
  assert.match(body.stillOpen, /save it with sf_save_route after one replay, unless the brief says not to save/);
  assert.notEqual((await call('sf_whoami')).body.code, 'NO_SESSION');
});

test('a last scenario closes its session when its route cannot be saved by hand either', { timeout: 60_000 }, async (t) => {
  const last = async (opts, before) => {
    const { call } = await serve(t, opts);
    await before?.(call);
    await call('sf_scenario', { plan: [{ title: 'Last', kind: 'positive' }], start: 'Last' });
    await call(...open);
    await call('sf_api', check);
    const { body } = await call('sf_scenario', { end: 'Last', result: 'PASS', close: true });
    assert.equal(body.route.saved, false, JSON.stringify(body));
    assert.deepEqual([body.stillOpen, (await call('sf_whoami')).body.code], [undefined, 'NO_SESSION'], body.route.reason);
    return body.route.reason;
  };
  assert.equal(await last({}, (call) => call('sf_start', { org: 'stub', saveRoutes: false })), 'SAVE_ROUTES_OFF');
  assert.equal(await last({ catalogue: false }), 'NO_CATALOGUE');
  assert.equal(await last({}, (call) => run(call, 'Last', 'PASS', [open, ['sf_api', check]])), 'DUPLICATE_ID');
  assert.equal(await last({ broken: true }), 'EISDIR', 'a catalogue file that cannot be read fails by hand too');
  // A negative saves no route by hand either, with no step captured too.
  const { call } = await serve(t);
  await call('sf_scenario', { plan: [{ title: 'Refused', kind: 'negative' }], start: 'Refused' });
  await call('sf_api', { path: '/number', expect: { path: 'result', equals: 5 } });
  await call('sf_api', { path: '/queryAll?q=SELECT Id FROM Case', as: 'admin' });
  const { body } = await call('sf_scenario', { end: 'Refused', result: 'PASS', close: true });
  assert.deepEqual([body.route.reason, body.stillOpen], ['NEGATIVE', undefined], JSON.stringify(body));
});

test('a close with nothing to hand back says so with an empty answer', { timeout: 30_000 }, async (t) => {
  const { call } = await serve(t, { started: false });
  const { body } = await call('sf_scenario', { plan: [{ title: 'A', kind: 'positive' }], start: 'A', end: 'A', result: 'FAIL', reason: 'no org', close: true });
  assert.deepEqual([body.verdict, body.closed], ['FAIL', {}], JSON.stringify(body));
});

test('the read of the run\'s records before the last scenario ends is no step of its route', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t);
  const records = (as) => ['sf_api', { path: "/queryAll?q=SELECT Id, IsDeleted FROM Case WHERE Id IN ('500000000000001AAA')", ...(as && { as }) }];
  await run(call, 'Records', 'PASS', [open, ['sf_api', check], records('admin')]);
  assert.deepEqual([saved()[0].route.map((x) => x.tool), saved()[0].needs], [[open[0], 'sf_api'], []], JSON.stringify(saved()[0]));
  assert.equal(JSON.stringify(saved()[0].route).includes('queryAll'), false);
  await run(call, 'As the user', 'PASS', [open, ['sf_api', check], records()]);
  assert.equal(JSON.stringify(saved()[1].route).includes('queryAll'), true, 'control: a read as the user is a step');
});

test('an end that was cancelled, or whose session was started again meanwhile, closes nothing', { timeout: 60_000 }, async (t) => {
  const { call } = await serve(t, { env: { STUB_SAVE_MS: '1200' } });
  const begin = async (title) => { await call('sf_scenario', { plan: [{ title, kind: 'positive' }], start: title }); await call(...open); await call('sf_click', { name: 'Nowhere' }); await call('sf_api', check); };
  const live = async () => (await call('sf_whoami')).body.code !== 'NO_SESSION';
  await begin('Again');
  const slow = call('sf_scenario', { end: 'Again', result: 'PASS', close: true });
  await new Promise((r) => setTimeout(r, 300));
  await call('sf_start', { org: 'stub' });
  const { body } = await slow;
  assert.deepEqual([body.verdict, body.closed, await live()], ['PASS', false, true], JSON.stringify(body));
  assert.match(body.stillOpen, /started again during this call: go on in it/);
  await begin('Cancelled');
  await assert.rejects(call('sf_scenario', { end: 'Cancelled', result: 'PASS', close: true }, 300), /timed out/i);
  await new Promise((r) => setTimeout(r, 1800));
  assert.equal(await live(), true, 'the browser is still open');
  assert.deepEqual((await call('sf_end')).body.improvements.errors.map((e) => e.code), ['NOT_FOUND', 'NOT_FOUND'], 'and sf_end still hands back the errors of both scenarios');
});

test('an end whose session went away while it saved says so, and never to save by hand in it', { timeout: 60_000 }, async (t) => {
  const { call } = await serve(t, { env: { STUB_SAVE_MS: '1200', STUB_SAVE_FAILS: '1' } });
  const id = (await call('sf_start', { org: 'stub', session: 'new' })).body.session;
  const mine = (name, args) => call(name, { ...args, session: id });
  const during = async (title, act) => {
    await mine('sf_scenario', { plan: [{ title, kind: 'positive' }], start: title }); await mine(...open); await mine('sf_api', check);
    const slow = mine('sf_scenario', { end: title, result: 'PASS', close: true });
    await new Promise((r) => setTimeout(r, 300));
    await act();
    return (await slow).body;
  };
  const again = await during('Again', () => mine('sf_start', { org: 'stub' }));
  assert.equal(again.route.reason, 'API_ERROR', JSON.stringify(again));
  assert.match(again.stillOpen, /started again during this call/);
  const ended = await during('Ended', () => mine('sf_end', {}));
  assert.deepEqual([ended.closed, ended.stillOpen], [false, 'the session was ended during this call: nothing is left to close'], JSON.stringify(ended));
});

test('a session started again while the browser quits keeps its own run', { timeout: 60_000 }, async (t) => {
  for (const [name, args] of [['sf_scenario', { end: 'A', result: 'FAIL', reason: 'probe', close: true }], ['sf_end', {}]]) {
    const { call } = await serve(t, { env: { STUB_QUIT_MS: '1000' } });
    await call('sf_scenario', { plan: [{ title: 'A', kind: 'positive' }, { title: 'B', kind: 'positive' }], start: 'A' });
    const slow = call(name, args);
    await new Promise((r) => setTimeout(r, 200));
    await call('sf_start', { org: 'stub' });
    if (name === 'sf_end') await call('sf_scenario', { end: 'A', result: 'FAIL', reason: 'probe' });
    await call('sf_scenario', { start: 'B' });
    await slow;
    const end = await call('sf_scenario', { end: 'B', result: 'FAIL', reason: 'probe' });
    assert.deepEqual([end.isError, end.body.verdict], [false, 'FAIL'], `${name}: ${JSON.stringify(end.body)}`);
  }
});

// The calls of a replay can finish in another number or order, so a place in the list is no step a route can repeat.
test('an sf_apex read of one call is no step of a route, saved by a scenario or by hand', { timeout: 30_000 }, async (t) => {
  const { call, saved } = await serve(t, { env: { STUB_APEX: '[[1,1],[2,2]]' } });
  await run(call, 'Reads one call', 'PASS', [open, ['sf_apex', { action: 'start' }], ['sf_apex', { action: 'read' }], ['sf_apex', { action: 'stop' }], ['sf_apex', { action: 'read', call: 0 }], ['sf_api', check]]);
  assert.deepEqual(saved()[0].route.filter((x) => x.tool === 'sf_apex').map((x) => x.args), [{ action: 'start' }, { action: 'read' }, { action: 'stop' }]);
  const byHand = (id, args) => call('sf_save_route', { id, component: 'k', container: 'x', interaction: 'i', task: 't', requirement: 'r', route: [opened, { tool: 'sf_apex', args: { action: 'start' } }, { tool: 'sf_apex', args }, { tool: 'sf_api', args: check }] });
  const refused = await byHand('one@x', { action: 'read', call: 0 });
  assert.deepEqual([refused.isError, refused.body.code, refused.body.evidence.step], [true, 'BAD_ARGS', 2]);
  assert.equal((await byHand('all@x', { action: 'read' })).isError, false, 'control: a read of them all is saved');
});
