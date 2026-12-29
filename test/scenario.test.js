'use strict';

// sf_scenario marks the scenarios a tester runs a requirement with; it needs no org, so this suite runs anywhere.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { connectClient } = require('./helpers');

test('sf_scenario takes a plan, a start and an end with its result, and refuses a mark that says nothing', { timeout: 30_000 }, async (t) => {
  const client = new Client({ name: 'sf-ui-scenario', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: [path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (args) => {
    const r = await client.callTool({ name: 'sf_scenario', arguments: args });
    return { isError: r.isError, body: JSON.parse(r.content[0].text) };
  };

  const plan = [{ title: 'A complete case saves', kind: 'positive' }, { title: 'No Subject is refused', kind: 'negative' }];
  const first = await call({ plan, start: plan[0].title });
  assert.equal(first.isError, undefined, JSON.stringify(first.body));
  assert.equal('plan' in first.body, false, 'the caller has the plan it sent');
  assert.equal(first.body.start, 'A complete case saves');

  const next = await call({ end: plan[0].title, result: 'PASS', start: plan[1].title });
  assert.equal(next.isError, undefined, JSON.stringify(next.body));
  // No check ran, so the PASS is weak: no control that could have come out red.
  assert.deepEqual(next.body.checks, []);
  assert.equal(next.body.weak, true);
  const last = await call({ end: plan[1].title, result: 'FAIL', reason: 'the case saved with no Subject' });
  assert.deepEqual([last.body.end, last.body.verdict, 'result' in last.body, 'reason' in last.body], [plan[1].title, 'FAIL', false, false]);
  assert.deepEqual(last.body.checks, []);
  assert.equal('weak' in last.body, false, 'a FAIL is not weak');

  // Each scenario under its requirement with its source, technique and persona.
  const tagged = { title: 'Reason_Required blocks a blank Reason', kind: 'negative', requirement: 'Close a Case', source: 'org rule', technique: 'invalid partition', persona: 'sales-rep' };
  const marked = await call({ plan: [tagged] });
  assert.equal(marked.isError, undefined, JSON.stringify(marked.body));
  const { tools } = await client.listTools();
  const { properties } = tools.find((x) => x.name === 'sf_scenario').inputSchema.properties.plan.items;
  for (const k of Object.keys(tagged)) assert.ok(properties[k], `the plan takes ${k}`);
  // A check ends PASS or FAIL: the schema refuses OBSERVED.
  const observed = await client.callTool({ name: 'sf_scenario', arguments: { end: tagged.title, result: 'OBSERVED' } });
  assert.equal(observed.isError, true, 'OBSERVED is not a result');

  // One call with the same start and end does both, so a scenario FAILed without trying is not a BAD_ARGS.
  const untried = await call({ start: 'Untried', end: 'Untried', result: 'FAIL', reason: 'the step it needs failed' });
  assert.equal(untried.isError, undefined, JSON.stringify(untried.body));
  assert.deepEqual(untried.body.checks, []);
  assert.equal('weak' in untried.body, false);
  // The same call with PASS is refused: a PASS needs steps of its own between its start and its end.
  const unearned = await call({ start: 'Unearned', end: 'Unearned', result: 'PASS' });
  assert.deepEqual([unearned.isError, unearned.body.code], [true, 'BAD_ARGS']);
  assert.match(unearned.body.message, /a PASS needs its own steps/);
  assert.doesNotMatch(unearned.body.message, /plan/, 'no plan was sent, so the message names none');
  // The refusal applies nothing: a plan sent with it is not stored, and the message says to send it again.
  const planned = await call({ plan: [{ title: 'Unearned', kind: 'positive' }], start: 'Unearned', end: 'Unearned', result: 'PASS' });
  assert.deepEqual([planned.isError, planned.body.code], [true, 'BAD_ARGS']);
  assert.match(planned.body.message, /the plan in this call was not applied: send it again with the start/);
  assert.equal((await call({ start: 'Unearned' })).isError, undefined);
  assert.equal((await call({ end: 'Unearned', result: 'FAIL', reason: 'probe' })).body.unplanned, true, 'the refused plan was not stored');
  assert.equal((await call({ start: 'Next one' })).isError, undefined, 'the scenario is closed again');
  assert.equal((await call({ end: 'Next one', result: 'FAIL', reason: 'probe' })).isError, undefined);

  // A plan with two scenarios of one title is refused: records are kept per scenario, and a title names one.
  const twin = await call({ plan: [{ title: 'Same', kind: 'positive' }, { title: 'Same', kind: 'negative' }] });
  assert.deepEqual([twin.isError, twin.body.code], [true, 'BAD_ARGS']);
  assert.match(twin.body.message, /"Same"/);

  // One scenario is open at a time, on the default session too: a second title is refused, a retried start is not.
  assert.equal((await call({ start: 'Open one' })).isError, undefined);
  assert.equal((await call({ start: 'Open one' })).isError, undefined);
  const other = await call({ start: 'Open two' });
  assert.deepEqual([other.isError, other.body.code], [true, 'BAD_ARGS']);
  assert.match(other.body.message, /"Open one"/);
  assert.equal((await call({ end: 'Open one', result: 'PASS' })).isError, undefined);

  // A session id nothing started is NO_SESSION, as on every other tool; with no id the mark needs none.
  const gone = await call({ start: 'x', session: 's9' });
  assert.deepEqual([gone.isError, gone.body.code], [true, 'NO_SESSION']);

  for (const bad of [{}, { end: 'x' }, { result: 'PASS', start: 'x' }, { questions: [{ text: 'Which app?' }] }, { planned: true }]) {
    const r = await call(bad);
    assert.equal(r.isError, true, JSON.stringify(bad));
    assert.equal(r.body.code, 'BAD_ARGS', JSON.stringify(r.body));
  }
});

// No org: the stub answers /string with 'abc', so an expect of another value records a failed check.
test('a plan\'s kind reaches end: a positive scenario with a failed check is FAIL over a PASS', { timeout: 30_000 }, async (t) => {
  const client = new Client({ name: 'sf-ui-scenario-verdict', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError, body: JSON.parse(r.content[0].text) };
  };
  await call('sf_start', { org: 'stub' });
  await call('sf_scenario', { plan: [{ title: 'P', kind: 'positive' }, { title: 'N', kind: 'negative' }] });
  for (const [title, verdict] of [['P', 'FAIL'], ['N', 'PASS']]) {
    await call('sf_scenario', { start: title });
    const w = await call('sf_api', { path: '/string', expect: { path: 'result', equals: 'other' } });
    assert.equal(w.body.code, 'VALUE_MISMATCH', JSON.stringify(w.body));
    const end = await call('sf_scenario', { end: title, result: 'PASS' });
    assert.deepEqual([end.body.verdict, end.body.checks.length, 'overruled' in end.body], [verdict, 1, verdict === 'FAIL'], JSON.stringify(end.body));
    // A cause comes only with a red, after its verdict.
    assert.deepEqual(end.body.explain, verdict === 'FAIL' ? ['NO CAUSE: searched 0'] : undefined, JSON.stringify(end.body));
  }
});

test('a failed access check of the session fails the scenario of its requirement, and an unmatched one comes back at the close', { timeout: 30_000 }, async (t) => {
  const client = new Client({ name: 'sf-ui-scenario-access', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (name, args) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  const check = (id, requirement, status, evidence = 'verified') => ({ id, requirement, persona: { profile: 'Rep' }, expect: { edit: true }, stub: { status, evidence, line: `${status} ${id}` } });
  const verify = (checks, org = 'stub') => call('sf_verify_checks', { org, project: '/p', checks });
  const passing = { path: '/string', expect: { path: 'result', equals: 'abc' } };
  const scenario = async (title, more) => { await call('sf_scenario', { start: title }); await call('sf_api', passing); return call('sf_scenario', { end: title, result: 'PASS', ...more }); };
  await call('sf_start', { org: 'stub' });
  await call('sf_scenario', { plan: [{ title: 'A', kind: 'positive', requirement: 'Reps edit' }, { title: 'B', kind: 'positive', requirement: 'Reps read' }] });
  const answer = await verify([check('other-org', 'Reps read', 'fail')], 'elsewhere');
  assert.equal(answer.verdict, 'red', 'control: the check on the other org failed');
  const first = await verify([check('edit', 'Reps edit', 'fail'), check('extra', 'Reps delete', 'fail')]);
  assert.deepEqual([first.verdict, 'rows' in first], ['red', false]);
  const denied = await scenario('A');
  assert.deepEqual([denied.verdict, denied.overruled, denied.access, 'explain' in denied], ['FAIL', true, ['fail edit'], false], JSON.stringify(denied));
  assert.equal((await scenario('B')).verdict, 'PASS', 'another org\'s check, and another requirement\'s, fail nothing here');
  await verify([check('edit', 'Reps edit', 'pass')]);
  assert.equal((await scenario('A')).verdict, 'PASS', 'the same check passed');
  await verify([check('edit', 'Reps edit', 'fail')]);
  const last = await scenario('A', { close: true });
  assert.deepEqual([last.verdict, last.access, last.closed.access], ['FAIL', ['fail edit'], ['fail extra']], JSON.stringify(last));
});
