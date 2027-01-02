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

  for (const bad of [{}, { end: 'x' }, { result: 'PASS', start: 'x' }]) {
    const r = await call(bad);
    assert.equal(r.isError, true, JSON.stringify(bad));
    assert.equal(r.body.code, 'BAD_ARGS', JSON.stringify(r.body));
  }
  // An argument the tool does not have is refused before it runs, by its name.
  for (const bad of [{ questions: [{ text: 'Which app?' }] }, { planned: true }]) {
    const r = await client.callTool({ name: 'sf_scenario', arguments: bad });
    assert.deepEqual([r.isError, r.content[0].text.includes(Object.keys(bad)[0])], [true, true], JSON.stringify(r));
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

test('a plan cannot change the kind of the open scenario, and a refused one applies nothing', { timeout: 30_000 }, async (t) => {
  const client = new Client({ name: 'sf-ui-scenario-kind', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError, body: JSON.parse(r.content[0].text) };
  };
  const mark = (args) => call('sf_scenario', args);
  const failCheck = () => call('sf_api', { path: '/string', expect: { path: 'result', equals: 'other' } });
  await call('sf_start', { org: 'stub' });
  await mark({ plan: [{ title: 'P', kind: 'positive' }, { title: 'N', kind: 'negative' }] });

  // U is in no plan, so it is judged as positive: a late plan cannot make it negative either.
  for (const [title, kind, other] of [['P', 'positive', 'negative'], ['N', 'negative', 'positive'], ['U', 'positive', 'negative']]) {
    await mark({ start: title });
    await failCheck();
    const plan = [{ title: `Beside ${title}`, kind: 'negative' }, { title, kind: other }];
    for (const more of [{}, { start: title }, { end: title, result: 'PASS' }]) {
      const r = await mark({ plan, ...more });
      assert.deepEqual([r.isError, r.body.code], [true, 'BAD_ARGS'], `${title} ${JSON.stringify(more)}: ${JSON.stringify(r.body)}`);
      assert.match(r.body.message, new RegExp(`"${title}" is open as ${kind}`));
    }
    // The kind it already has is no change.
    if (title !== 'U') assert.equal((await mark({ plan: [{ title, kind }] })).isError, undefined, title);
    const { body } = await mark({ end: title, result: 'PASS' });
    assert.deepEqual([body.verdict, body.checks.length], [kind === 'negative' ? 'PASS' : 'FAIL', 1], JSON.stringify(body));
    await mark({ start: `Beside ${title}` });
    assert.equal((await mark({ end: `Beside ${title}`, result: 'FAIL', reason: 'probe' })).body.unplanned, true, 'the refused plan stored no other scenario');
  }

  // A plan that comes late with the kind it is judged by is taken, and once ended a title can be planned as the other kind.
  await mark({ start: 'Late' });
  assert.equal((await mark({ plan: [{ title: 'Late', kind: 'positive' }] })).isError, undefined);
  assert.equal('unplanned' in (await mark({ end: 'Late', result: 'FAIL', reason: 'probe' })).body, false);
  assert.equal((await mark({ plan: [{ title: 'P', kind: 'negative' }], start: 'P' })).isError, undefined);
  await failCheck();
  assert.equal((await mark({ end: 'P', result: 'PASS' })).body.verdict, 'PASS');
});

// A pass replaces a fail only when the same user looked, and at the same page size when the check read the page.
test('a pass as another user or at another viewport does not hide a failed check, and a retry as the same does', { timeout: 60_000 }, async (t) => {
  const client = new Client({ name: 'sf-ui-scenario-ran-as', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (name, args) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  const as = (user) => () => call('sf_login_as', { user });
  const at = (width) => () => call('sf_viewport', { width, height: 900 });
  // /polls counts its reads up and /polled reads the count, so the same check fails, then passes.
  await call('sf_start', { org: 'stub' });
  let n = 0;
  const polled = (more) => async (pass) => { if (pass) { await call('sf_api', { path: '/polls' }); n += 1; } return call('sf_api', { path: '/polled', expect: { path: 'polls', equals: pass ? n : n + 1 }, ...more }); };
  const verdict = async (title, check, between, first = async () => {}) => {
    await first();
    await call('sf_scenario', { plan: [{ title, kind: 'positive' }], start: title });
    assert.equal((await check(false)).code, 'VALUE_MISMATCH', `control: ${title} fails first`);
    await between();
    assert.equal((await check(true)).code, undefined, `control: ${title} then passes`);
    return call('sf_scenario', { end: title, result: 'PASS' });
  };
  const same = async () => {};
  // The alias owner, before any login: one check that reads the page and one that does not.
  await call('sf_scenario', { plan: [{ title: 'owner', kind: 'positive' }], start: 'owner' });
  for (const via of ['both', 'api']) await call('sf_assert_field', { recordId: '001STUB0000000A', field: 'Name', expected: 'x', via });
  const owner = await call('sf_scenario', { end: 'owner', result: 'PASS' });
  assert.deepEqual(owner.checks.map((c) => [/^005stub/.test(c.user), c.viewport]), [[true, { width: 1470, height: 956 }], [true, undefined]], JSON.stringify(owner));
  const other = await verdict('another user', polled(), as('005bbbbbbbbbbbbBBB'), as('005aaaaaaaaaaaaAAA'));
  assert.deepEqual([other.verdict, other.checks.map((c) => c.user)], ['FAIL', ['005aaaaaaaaaaaa', '005bbbbbbbbbbbb']], JSON.stringify(other));
  assert.equal((await verdict('the same user', polled(), same)).verdict, 'PASS');
  assert.equal((await verdict('the same user, its id in 15 characters', polled(), as('005bbbbbbbbbbbb'))).verdict, 'PASS');
  const admin = await verdict('an admin read', polled({ as: 'admin' }), as('005aaaaaaaaaaaaAAA'));
  assert.deepEqual([admin.verdict, admin.checks.map((c) => /^005stub/.test(c.user))], ['PASS', [true, true]], 'the alias owner reads it, whoever is logged in');
  const api = await verdict('an API read at another size', polled(), at(600), at(1200));
  assert.deepEqual([api.verdict, api.checks.some((c) => 'viewport' in c)], ['PASS', false], 'it reads no page');
});

// The stub's access check answers what each check's stub key holds; the stub's org says that the alias owner has the profile Alias.
async function accessRun(t) {
  const client = new Client({ name: 'sf-ui-scenario-access', version: '0' });
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), path.join(__dirname, '..', 'src', 'server.js')] }));
  const call = async (name, args, opts) => JSON.parse((await client.callTool({ name, arguments: args }, undefined, opts)).content[0].text);
  const check = (id, requirement, status, more) => ({ id, requirement, persona: { profile: 'Alias' }, expect: { edit: true }, stub: { name: id, status, evidence: 'verified', line: `${status} ${id}` }, ...more });
  const verify = (checks, more) => call('sf_verify_checks', { org: 'stub', project: '/p', checks, ...more });
  const passing = { path: '/string', expect: { path: 'result', equals: 'abc' } };
  const scenario = async (title, more, session = {}) => { await call('sf_scenario', { start: title, ...session }); await call('sf_api', { ...passing, ...session }); return call('sf_scenario', { end: title, result: 'PASS', ...more, ...session }); };
  const plan = (session) => call('sf_scenario', { ...session, plan: [{ title: 'A', kind: 'positive', requirement: 'Reps edit' }, { title: 'B', kind: 'positive', requirement: 'Reps read' }] });
  await call('sf_start', { org: 'stub' });
  await plan();
  return { call, check, verify, scenario, plan };
}

test('a failed access check of the session fails the scenario of its requirement, and an unmatched one comes back at the close', { timeout: 30_000 }, async (t) => {
  const { call, check, verify, scenario } = await accessRun(t);
  const first = await verify([check('edit', 'Reps edit', 'fail'), check('extra', 'Reps delete', 'fail'), check('support', 'Reps read', 'fail', { persona: { profile: 'Support' } })]);
  assert.deepEqual([first.verdict, 'rows' in first, 'note' in first], ['red', false, false]);
  const denied = await scenario('A');
  assert.deepEqual([denied.verdict, denied.overruled, denied.access, 'explain' in denied], ['FAIL', true, ['fail edit'], false], JSON.stringify(denied));
  const other = await scenario('B');
  assert.deepEqual([other.verdict, other.accessWarning], ['PASS', ['fail support']], 'a fail of a persona the session does not run as');
  await verify([check('edit', 'Reps edit', 'pass')]);
  assert.equal((await scenario('A')).verdict, 'PASS', 'the same check passed');
  await verify([check('edit', 'Reps edit', 'fail')]);
  const last = await scenario('A', { close: true });
  assert.deepEqual([last.verdict, last.closed], ['FAIL', false], JSON.stringify(last));
  assert.match(last.stillOpen, /^a failed access check overruled the result/);
  await verify([check('edit', 'Reps edit', 'pass')]);
  const passed = await scenario('A');
  assert.deepEqual([passed.verdict, 'accessWarning' in passed], ['PASS', false], JSON.stringify(passed));
  assert.deepEqual((await call('sf_end', {})).access, ['fail extra', 'fail support']);
});

test('a failed access check leaves an extra negative with no requirement alone, and fails the same one that gives it', { timeout: 30_000 }, async (t) => {
  const { call, check, verify, scenario } = await accessRun(t);
  const extra = { title: 'Extra: Alias edits', kind: 'negative', technique: 'access' };
  await call('sf_scenario', { plan: [extra, { ...extra, title: 'Alias edits', requirement: 'Reps edit' }] });
  await verify([check('edit', 'Reps edit', 'fail')]);
  const free = await scenario('Extra: Alias edits');
  assert.deepEqual([free.verdict, 'overruled' in free, 'access' in free, 'accessWarning' in free], ['PASS', false, false, false], JSON.stringify(free));
  const named = await scenario('Alias edits');
  assert.deepEqual([named.verdict, named.overruled, named.access], ['FAIL', true, ['fail edit']], JSON.stringify(named));
});

// The usual block comes before any check: a button the user does not get. The PASS is weak, so the close waits for sf_end.
test('an extra negative blocked before any check stays a weak PASS, and the close lists the access fail once', { timeout: 30_000 }, async (t) => {
  const { call, check, verify, scenario } = await accessRun(t);
  await call('sf_scenario', { plan: [{ title: 'Extra: Alias edits', kind: 'negative', technique: 'access' }] });
  await verify([check('edit', 'Reps edit', 'fail')]);
  await call('sf_scenario', { start: 'Extra: Alias edits' });
  assert.equal((await call('sf_click', { role: 'button', name: 'Nowhere' })).code, 'NOT_FOUND', 'control: the user is blocked');
  const end = await call('sf_scenario', { end: 'Extra: Alias edits', result: 'PASS', close: true });
  assert.deepEqual([end.verdict, end.checks, end.weak, end.closed], ['PASS', [], true, false], JSON.stringify(end));
  assert.deepEqual(['overruled', 'access', 'accessWarning'].filter((k) => k in end), [], JSON.stringify(end));
  assert.match(end.stillOpen, /^no check proves the PASS/);
  assert.equal((await scenario('Extra: Alias edits')).weak, undefined, 'control: with a check it is not weak');
  assert.deepEqual((await call('sf_end', {})).access, ['fail edit'], 'the extra scenario covers no requirement, so the line is still told');
});

test('a cause is still looked for when a check on the page failed beside the access check', { timeout: 30_000 }, async (t) => {
  const { call, check, verify } = await accessRun(t);
  await verify([check('edit', 'Reps edit', 'fail')]);
  await call('sf_scenario', { start: 'A' });
  await call('sf_api', { path: '/string', expect: { path: 'result', equals: 'other' } });
  const end = await call('sf_scenario', { end: 'A', result: 'PASS', close: true });
  assert.match(end.stillOpen, /^a failed check overruled .*; a failed access check overruled /);
  assert.deepEqual([end.verdict, end.access, end.explain], ['FAIL', ['fail edit'], ['NO CAUSE: searched 0']], JSON.stringify(end));
});

test('an access fail counts for no scenario when its call was on another org, stopped, or with no session, and the answer says so', { timeout: 30_000 }, async (t) => {
  const { call, check, verify, scenario, plan } = await accessRun(t);
  const fails = [check('edit', 'Reps edit', 'fail')];
  assert.match((await verify(fails, { org: 'elsewhere' })).note, /^no scenario counts this answer/);
  assert.equal((await scenario('A')).verdict, 'PASS', 'another org');
  const slow = [{ ...fails[0], stub: { ...fails[0].stub, ms: 400 } }];
  await verify(slow);
  assert.equal((await scenario('A')).verdict, 'FAIL', 'control: the slow call left alone counts');
  await verify([check('edit', 'Reps edit', 'pass')]);
  const stop = new AbortController();
  const cut = call('sf_verify_checks', { org: 'stub', project: '/p', checks: slow }, { signal: stop.signal });
  setTimeout(() => stop.abort(), 100);
  await assert.rejects(cut);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal((await scenario('A')).verdict, 'PASS', 'the caller stopped the call');
  const { session } = await call('sf_start', { org: 'stub', session: 'new' });
  assert.match((await verify(fails)).note, /^no scenario counts/, 'no session beside a named one');
  assert.match((await verify([check('edit', 'Reps edit', 'pass')])).note, /^no scenario counts/, 'a pass that clears nothing says so too');
  await plan({ session });
  assert.equal((await scenario('A', {}, { session })).verdict, 'PASS');
  assert.equal('note' in await verify(fails, { session }), false);
  assert.equal((await scenario('A', {}, { session })).verdict, 'FAIL', 'control: the same call with its session');
});

test('an access fail counts for each user the scenario ran as, and one that nobody can read is said', { timeout: 30_000 }, async (t) => {
  const { call, check, verify, scenario } = await accessRun(t);
  const rep = (status) => check('edit', 'Reps edit', status, { persona: { profile: 'Rep', permissionSets: ['A', 'S'] } });
  await verify([rep('fail')]);
  assert.deepEqual((await scenario('A')).accessWarning, ['fail edit'], 'control: the alias owner is no rep');
  const look = () => call('sf_api', { path: '/string', expect: { path: 'result', equals: 'abc' } });
  await call('sf_login_as', { user: '005rep' });
  await call('sf_scenario', { start: 'A' });
  await look();
  await call('sf_login_as', { user: '005boss' });
  assert.deepEqual((await call('sf_scenario', { end: 'A', result: 'PASS' })).access, ['fail edit'], 'a step ran as the rep');
  await call('sf_login_as', { user: '005rep' });
  await call('sf_scenario', { start: 'A' });
  await verify([check('other', 'Reps delete', 'pass')]);
  await call('sf_login_as', { user: '005boss' });
  await look();
  assert.deepEqual((await call('sf_scenario', { end: 'A', result: 'PASS' })).accessWarning, ['fail edit'], 'no step ran as the rep');
  await call('sf_login_as', { user: '005rep' });
  await look();
  await call('sf_login_as', { user: '005boss' });
  assert.deepEqual((await scenario('A')).accessWarning, ['fail edit'], 'a step of the rep came before the start');
  assert.deepEqual((await scenario('A')).accessWarning, ['fail edit'], 'the next scenario has only the boss');
  await call('sf_login_as', { user: '005rep' });
  await call('sf_scenario', { start: 'A' });
  await look();
  assert.equal((await call('sf_start', { org: 'stub', session: 'default', app: 'Unloaded' })).code, 'APP_NOT_OPENED', 'control: a start that failed');
  await call('sf_start', { org: 'stub', session: 'default' });
  const again = await call('sf_scenario', { end: 'A', result: 'PASS' });
  assert.deepEqual(again.access ?? again.accessWarning, undefined, 'the default session dropped it with its browser');
  await verify([rep('fail')]);
  await look(); // as the owner, with no scenario open
  assert.deepEqual((await call('sf_scenario', { end: 'A', result: 'PASS' })).accessWarning, ['fail edit'], 'an end over stray checks asks who ran them');
  const untried = await call('sf_scenario', { start: 'A', end: 'A', result: 'FAIL', reason: 'fail edit' });
  assert.deepEqual([untried.access, 'personaUnread' in untried], [['fail edit'], false], 'a FAIL without trying ran as nobody');
  const only = await verify([{ ...rep('handoff'), stub: { name: 'edit', status: 'handoff', line: 'browser' } }]);
  assert.equal(only.verdict, 'green', 'control: its one line is for the browser');
  await call('sf_login_as', { user: '005rep' });
  assert.deepEqual((await scenario('A')).accessWarning, ['fail edit'], 'a rerun that only the page can answer leaves a warning');
  await verify([rep('fail')]);
  await call('sf_login_as', { user: '005unread' });
  const unread = await scenario('A');
  assert.deepEqual([unread.verdict, unread.personaUnread], ['FAIL', 'stub: unread']);
  assert.equal((await call('sf_scenario', { end: 'Never', result: 'PASS' })).code, 'BAD_ARGS');
});

test('a start on another org drops the access fails; one on the same org keeps them, but the default session lists what it drops with a dead browser', { timeout: 30_000 }, async (t) => {
  const { call, check, verify, scenario, plan } = await accessRun(t);
  const fails = [check('edit', 'Reps edit', 'fail')];
  await verify(fails);
  assert.equal('accessDropped' in await call('sf_start', { org: 'stub', session: 'default' }), false);
  assert.equal((await scenario('A')).verdict, 'FAIL', 'control: a live restart');
  await call('sf_start', { org: 'closed-stub', session: 'default' }); // the same org, on a browser that is dead from here
  await verify(fails);
  assert.deepEqual((await call('sf_start', { org: 'stub', session: 'default' })).accessDropped, ['fail edit']);
  assert.equal((await scenario('A')).verdict, 'PASS', 'the browser had died');
  await verify(fails);
  assert.equal('accessDropped' in await call('sf_start', { org: 'other', session: 'default' }), false);
  assert.equal((await scenario('A')).verdict, 'PASS', 'another org');
  await verify(fails, { org: 'other' });
  assert.equal((await scenario('A')).verdict, 'FAIL', 'control: a check on that org counts');
  // The org changes while the check runs: its answer is about the org left behind.
  const late = verify([check('late', 'Reps read', 'fail', { stub: { name: 'late', status: 'fail', evidence: 'verified', line: 'fail late', ms: 500 } })], { org: 'other' });
  await call('sf_start', { org: 'stub', session: 'default' });
  assert.match((await late).note, /^no scenario counts/);
  assert.equal((await scenario('B')).verdict, 'PASS');
  // A named session is one run's: its fails outlive its browser.
  const { session } = await call('sf_start', { org: 'closed-stub', session: 'new' });
  await plan({ session });
  await verify(fails, { session });
  assert.equal('accessDropped' in await call('sf_start', { org: 'stub', session }), false);
  assert.equal((await scenario('A', {}, { session })).verdict, 'FAIL');
  // The user a step ran as outlives the browser too.
  await verify([check('edit', 'Reps edit', 'pass')], { session });
  await verify([check('rep', 'Reps edit', 'fail', { persona: { profile: 'Rep', permissionSets: ['A'] } })], { session });
  await call('sf_login_as', { user: '005rep', session });
  await call('sf_scenario', { start: 'A', session });
  await call('sf_api', { path: '/string', expect: { path: 'result', equals: 'abc' }, session });
  await call('sf_start', { org: 'closed-stub', session });
  await call('sf_start', { org: 'stub', session });
  assert.deepEqual((await call('sf_scenario', { end: 'A', result: 'PASS', session })).access, ['fail rep']);
});
