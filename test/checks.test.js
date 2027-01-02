'use strict';

// checks.map turns a checking tool's result or error into a typed record; no org, no server.

const test = require('node:test');
const assert = require('node:assert/strict');
const checks = require('../src/checks');

const fail = (code, evidence) => Object.assign(new Error(code), { code, evidence });

test('sf_assert_field records its oracle and both sides, on a pass and on a mismatch', () => {
  const args = { recordId: '001', field: 'Rating', expected: 'Warm' };
  assert.deepEqual(checks.map('sf_assert_field', args, { api: 'Warm', ui: 'Warm', apiDisplay: 'Warm', extra: 1 }),
    { tool: 'sf_assert_field', oracle: 'both', target: { recordId: '001', field: 'Rating' }, expected: 'Warm', actual: { api: 'Warm', apiDisplay: 'Warm', ui: 'Warm' }, pass: true });
  const bad = checks.map('sf_assert_field', { ...args, via: 'api' }, null, fail('FIELD_VALUE_MISMATCH', { expected: 'Warm', api: 'Hot' }));
  assert.deepEqual(bad, { tool: 'sf_assert_field', oracle: 'api', target: { recordId: '001', field: 'Rating' }, expected: 'Warm', actual: { api: 'Hot' }, pass: false });
  // A field the page does not show is a failed check, so a scenario ended PASS over it is FAIL.
  const gone = checks.map('sf_assert_field', args, null, fail('FIELD_NOT_SHOWN', { apiName: 'Rating', tabs: ['Related'], hidden: true }));
  assert.deepEqual([gone.pass, gone.actual], [false, { ui: null, notShown: true, hidden: true }]);
  // The other field that the page shows under the label is kept beside the verdict, and never in the key.
  const other = checks.map('sf_assert_field', args, null, fail('FIELD_NOT_SHOWN', { apiName: 'Rating', shows: 'Contact.Rating', hidden: false }));
  assert.deepEqual([other.shows, other.target, other.actual], ['Contact.Rating', gone.target, { ui: null, notShown: true, hidden: false }]);
  assert.equal(checks.latest([other, gone]).length, 1, 'one check with the fail that has no shows');
  assert.equal(checks.map('sf_assert_field', args, null, fail('LOCATOR_TIMEOUT', {})), null, 'control: another error is no check');
});

test('sf_api records only with expect, and takes the actual from the evidence on a failure', () => {
  const args = { path: '/x', expect: { path: 'a.b', equals: 3 } };
  assert.deepEqual(checks.map('sf_api', args, { a: { b: 3 } }), { tool: 'sf_api', oracle: 'api', target: { path: '/x', as: 'user', at: 'a.b' }, expected: 3, actual: 3, pass: true });
  assert.deepEqual(checks.map('sf_api', args, null, fail('VALUE_MISMATCH', { actual: 4 })), { tool: 'sf_api', oracle: 'api', target: { path: '/x', as: 'user', at: 'a.b' }, expected: 3, actual: 4, pass: false });
  assert.equal(checks.map('sf_api', { path: '/x' }, { a: 1 }), null);
  // Nothing at the path is not a null: expecting null of a missing value must not read as null against null.
  const none = checks.map('sf_api', { path: '/x', expect: { path: 'a.b', equals: null } }, null, fail('VALUE_MISMATCH', { path: 'a.b', expected: null, actual: undefined }));
  assert.deepEqual([none.expected, none.actual, none.pass, none.missing], [null, null, false, true]);
  const lookalike = checks.map('sf_api', args, null, fail('VALUE_MISMATCH', { actual: { missing: true } }));
  assert.deepEqual([lookalike.actual, 'missing' in lookalike], [{ missing: true }, false], 'an API value shaped like the flag is not the flag');
  assert.equal(checks.map('sf_api', args, null, fail('VALUE_MISMATCH', { actual: null })).actual, null, 'a real null stays null');
});

test('sf_wait records matched, or null on a timeout; a gone wait carries its text', () => {
  const any = [{ toast: 'Saved' }];
  assert.deepEqual(checks.map('sf_wait', { any }, { matched: { index: 0 } }), { tool: 'sf_wait', oracle: 'rendered', expected: any, actual: { index: 0 }, pass: true });
  assert.deepEqual(checks.map('sf_wait', { text: 'Busy', gone: true }, {}, fail('TIMEOUT', {})), { tool: 'sf_wait', oracle: 'rendered', expected: { text: 'Busy', gone: true }, actual: null, pass: false });
  const covered = [{ index: 1, text: 'Done', top: { tag: 'span' } }]; // index is the condition that was covered
  const both = [{ toast: 'Saved' }, { text: 'Done' }];
  assert.deepEqual(checks.map('sf_wait', { any: both }, {}, fail('TEXT_COVERED', { covered })), { tool: 'sf_wait', oracle: 'rendered', expected: both, actual: { covered }, pass: false });
  assert.deepEqual(checks.map('sf_wait', { text: 'Done' }, {}, fail('TEXT_COVERED', { covered })).actual.covered.map((c) => c.index), [1]);
  assert.equal(checks.map('sf_wait', { text: 'Done' }, {}, fail('BAD_ARGS')), null);
  assert.equal(checks.map('sf_wait', { text: 'Done' }, {}).actual, 'Done');
  // actual is what the page says, not a copy of what was asked; expected, which keys the check, is as asked.
  const met = checks.map('sf_wait', { text: 'Approved' }, { found: 'Not Approved' });
  assert.deepEqual([met.expected, met.actual], ['Approved', 'Not Approved']);
  assert.deepEqual(checks.map('sf_wait', { any }, { matched: { index: 0 }, found: 'All Done' }).actual, { index: 0, found: 'All Done' });
  assert.deepEqual(checks.map('sf_wait', { text: 'Busy', gone: true }, {}).actual, { text: 'Busy', gone: true });
  // exact is part of what was asked, so a pass without it is another check and does not clear the exact one's fail.
  const exact = checks.map('sf_wait', { text: 'Approved', exact: true }, {}, fail('TIMEOUT', {}));
  assert.deepEqual([exact.expected, exact.actual, checks.latest([exact, met]).length], [{ text: 'Approved', exact: true }, null, 2]);
  assert.deepEqual(checks.map('sf_wait', { text: 'Busy', gone: true, exact: true }, {}).actual, { text: 'Busy', gone: true, exact: true });
  assert.equal(checks.map('sf_wait', { any }, {}).actual, null);
});

test('a wait with stays is a check of its own, and a text that left fails it with how long it showed', () => {
  const args = { text: 'On the board', stays: true };
  const left = checks.map('sf_wait', args, undefined, fail('TEXT_LEFT', { afterMs: 900, seen: 'a', left: 'b' }));
  assert.deepEqual(left, { tool: 'sf_wait', oracle: 'rendered', expected: args, actual: { afterMs: 900 }, pass: false });
  const top = { tag: 'div' };
  assert.deepEqual(checks.map('sf_wait', args, undefined, fail('TEXT_LEFT', { afterMs: 900, coveredBy: top })).actual, { afterMs: 900, coveredBy: top });
  assert.deepEqual(checks.map('sf_wait', args, undefined, fail('TEXT_LEFT', { afterMs: 900, movedTo: 'http://x/b' })).actual, { afterMs: 900, movedTo: 'http://x/b' });
  const verdict = (then) => checks.decide([left, checks.map('sf_wait', then, { found: 'On the board' })], 'positive', 'PASS');
  assert.equal(verdict({ text: 'On the board' }), 'FAIL', 'a text that shows once does not prove that it stays');
  assert.equal(verdict(args), 'PASS', 'control: the same wait again');
});

// A pass that no poll saw, or whose cover went unread, says so on its record; the verdict does not read it yet.
test('a wait\'s check keeps neverSeen, neverSeenSince, coverUnchecked and inBox, also inside any, and they change no verdict', () => {
  const gone = { text: 'Busy', gone: true };
  const any = [{ toast: 'Saved' }, gone, { text: 'Done' }];
  for (const [flag, args, out] of [
    ['neverSeen', gone, {}],
    ['neverSeen', { any }, { matched: { index: 1, ...gone } }],
    ['neverSeenSince', gone, {}],
    ['neverSeenSince', { any }, { matched: { index: 1, ...gone } }],
    ['coverUnchecked', { text: 'Done' }, { found: 'Done' }],
    ['coverUnchecked', { any }, { matched: { index: 2, text: 'Done' }, found: 'Done' }],
    ['inBox', { text: 'Done' }, { found: 'Done' }],
    ['inBox', { any }, { matched: { index: 2, text: 'Done' }, found: 'Done' }],
  ]) {
    const plain = checks.map('sf_wait', args, out);
    const told = checks.map('sf_wait', args, { ...out, [flag]: true });
    assert.ok(!(flag in plain), 'control: no flag in the result, none on the record');
    assert.deepEqual(told, { ...plain, [flag]: true });
    assert.equal(checks.weak('PASS', [told]), false, 'not weak');
    const failed = { ...plain, actual: null, pass: false };
    assert.deepEqual(checks.latest([failed, told]), [told], 'the same check, so its pass still replaces a fail');
    assert.equal(checks.decide([failed, told], 'positive', 'PASS'), 'PASS');
  }
});

test('a gone wait whose look the time limit cut short is weak, also inside any', () => {
  const gone = { text: 'Busy', gone: true };
  for (const [args, out] of [[gone, {}], [{ any: [gone] }, { matched: { index: 0, ...gone } }]]) {
    assert.equal(checks.weak('PASS', [checks.map('sf_wait', args, { ...out, neverSeen: true })]), false, 'control: a whole look');
    const cut = checks.map('sf_wait', args, { ...out, neverSeen: true, cutShort: true });
    assert.deepEqual([cut.pass, cut.weak, cut.reason], [true, true, 'timeoutMs ended the 3 s look for a text that was not there']);
    assert.equal(checks.weak('PASS', [cut]), true);
  }
});

test('a wait that only a box met is weak when what it holds is possibly not saved, also inside any', () => {
  for (const [args, out] of [[{ text: 'Acme' }, { found: 'Acme' }], [{ any: [{ text: 'Acme' }] }, { matched: { index: 0, text: 'Acme' }, found: 'Acme' }]]) {
    assert.equal(checks.weak('PASS', [checks.map('sf_wait', args, { ...out, inBox: true })]), false, 'control: a box that the page filled and locked');
    const held = checks.map('sf_wait', args, { ...out, inBox: true, maybeUnsaved: true });
    assert.deepEqual([held.pass, held.inBox, held.maybeUnsaved, held.weak, held.reason], [true, true, true, true, 'only a box shows the text, and what it holds is possibly not saved: read it with sf_api or sf_assert_field']);
    assert.equal(checks.weak('PASS', [held]), true);
  }
});

test('a weak pass does not take away an earlier fail of the same check; a later pass that is not weak does', () => {
  const failed = Object.assign(new Error('x'), { code: 'TIMEOUT', evidence: {} });
  const gone = { text: 'Busy', gone: true };
  const toast = { any: [{ toast: 'saved' }] };
  const px = { tool: 'sf_measure', oracle: 'layout', target: { selector: '.a', path: 'elements.0.width' }, expected: 48 };
  for (const [name, fail, weak, strong] of [
    ['a gone wait cut short', checks.map('sf_wait', gone, undefined, failed), checks.map('sf_wait', gone, { cutShort: true }), checks.map('sf_wait', gone, {})],
    ['met by a box alone', checks.map('sf_wait', { text: 'Acme' }, undefined, failed), checks.map('sf_wait', { text: 'Acme' }, { found: 'Acme', inBox: true, maybeUnsaved: true }), checks.map('sf_wait', { text: 'Acme' }, { found: 'Acme' })],
    ['met by an untyped error toast', checks.map('sf_wait', toast, undefined, failed), checks.map('sf_wait', toast, { matched: { index: 0, toast: 'saved', type: 'error' } }), checks.map('sf_wait', toast, { matched: { index: 0, toast: 'saved', type: 'success' } })],
    ['an expect copied from a reading', { ...px, actual: 40, pass: false }, { ...px, actual: 48, pass: true, weak: true }, { ...px, actual: 48, pass: true }],
  ]) {
    assert.deepEqual([fail.pass, weak.pass, weak.weak, strong.pass, !!strong.weak], [false, true, true, true, false], `${name}: the records are what they say`);
    const verdict = (...list) => checks.decide(list, 'positive', 'PASS');
    assert.equal(verdict(fail, weak), 'FAIL', name);
    assert.deepEqual(checks.latest([fail, weak]), [fail], `${name}: explain reads the fail`);
    assert.equal(verdict(fail, weak, strong), 'PASS', `${name}: a pass that proves it stands`);
    assert.equal(verdict(fail, strong, weak), 'PASS', `${name}: a weak pass after it changes nothing`);
    assert.equal(verdict(weak), 'PASS', `${name}: a weak pass alone fails nothing`);
    assert.equal(verdict(weak, fail), 'FAIL', `${name}: the fail came last`);
  }
});

test('a weak pass on one copy of a component does not take away the fail of the wait that named none', () => {
  const failed = Object.assign(new Error('x'), { code: 'TIMEOUT', evidence: {} });
  const wait = (aim, out, err) => checks.map('sf_wait', { text: 'Busy', gone: true, lwcApiName: 'card', ...aim }, out, err);
  const verdict = (out) => checks.decide([wait({}, undefined, failed), wait({ lwcNth: 2 }, out)], 'positive', 'PASS');
  assert.equal(verdict({ cutShort: true }), 'FAIL');
  assert.equal(verdict({}), 'PASS', 'control: a whole look on that copy');
});

test('a wait met only by an error toast, through a condition with no type, is weak', () => {
  const met = (any, matched) => { const { pass, weak, reason } = checks.map('sf_wait', { any }, { matched }); return { pass, weak, reason }; };
  const strong = { pass: true, weak: undefined, reason: undefined };
  assert.deepEqual(met([{ text: 'Done' }, { toast: 'saved' }], { index: 1, toast: 'saved', type: 'error' }), { pass: true, weak: true, reason: 'met by an error toast, and the condition names no type' });
  assert.deepEqual(met([{ toast: 'saved', type: 'error' }], { index: 0, toast: 'saved', type: 'error' }), strong, 'the wait meant the error');
  assert.deepEqual(met([{ toast: 'saved' }], { index: 0, toast: 'saved', type: 'success' }), strong);
  assert.deepEqual(met([{ toast: 'saved' }, { text: 'Done' }], { index: 1, text: 'Done' }), strong);
});

test('an error that is not the check outcome, and a tool that does not check, record nothing', () => {
  for (const code of ['NO_SESSION', 'BAD_ARGS', 'RECORD_UNAVAILABLE', 'VALUE_MISMATCH']) assert.equal(checks.map('sf_assert_field', {}, null, fail(code, {})), null, code);
  assert.equal(checks.map('sf_wait', { text: 'x' }, null, fail('NO_SESSION')), null);
  assert.equal(checks.map('sf_measure', {}, {}), null); // a reading with no expect is not a check
  assert.equal(checks.map('sf_on_top', {}, {}), null);
});

test('a raw Playwright TimeoutError records nothing on any of the checking tools', () => {
  const raw = Object.assign(new Error('Timeout 5000ms exceeded'), { name: 'TimeoutError' });
  const args = { sf_assert_field: {}, sf_api: { expect: { path: 'a', equals: 1 } }, sf_wait: { text: 'x' } };
  for (const [tool, a] of Object.entries(args)) assert.equal(checks.map(tool, a, null, raw), null, tool);
});

test('record stamps at, weak is only an empty PASS', () => {
  const list = [];
  checks.record(list, { tool: 'a' });
  checks.record(list, { tool: 'b' });
  assert.match(list[0].at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(checks.weak('PASS', []), true);
  assert.equal(checks.weak('PASS', list), false);
  assert.equal(checks.weak('FAIL', []), false);
});

test('a ledger is made on first use and is the same object after', () => {
  const ledgers = new Map();
  const led = checks.ledger(ledgers, 's1');
  assert.deepEqual([led.open, led.checks, typeof led.used], [null, [], 'number']);
  assert.equal(checks.ledger(ledgers, 's1'), led);
  assert.notEqual(checks.ledger(ledgers, 's2'), led);
});

test('finish returns the scenario\'s checks and empties the list', () => {
  const led = checks.ledger(new Map(), 'default');
  checks.begin(led, 'A');
  checks.record(led.checks, { tool: 'x' });
  assert.deepEqual(checks.finish(led, 'A', 'PASS').checks.map((c) => c.tool), ['x']);
  assert.deepEqual([led.open, led.checks], [null, []]);
});

test('noteError keeps the newest 20 and drain lists them with the recorded count, then nothing when both are empty', () => {
  const led = checks.ledger(new Map(), 'default');
  for (let i = 0; i < 25; i += 1) checks.noteError(led, { tool: 'sf_click', code: 'NOT_FOUND', message: `m${i}` });
  const { improvements } = checks.drain(led);
  assert.deepEqual([improvements.errors.length, improvements.errors[0].message, improvements.errors.at(-1).message, improvements.recorded, improvements.dropped], [20, 'm5', 'm24', 0, 5]);
  assert.match(improvements.errors[0].at, /^\d{4}-/);
  const recordedOnly = checks.ledger(new Map(), 'default');
  recordedOnly.recorded = 2;
  assert.deepEqual(checks.drain(recordedOnly), { improvements: { recorded: 2, errors: [] } }, 'no checks key beside it');
});

test('sf_prototype records a compare and no read: what was ignored is beside the key, a part of the elements is a check of its own', () => {
  const args = { action: 'compare', path: '/a.html', root: '#screen', press: ['Add'], lwcApiName: 'crew' };
  const target = { path: '/a.html', root: '#screen', press: ['Add'], lwcApiName: 'crew' };
  const expected = 'as the prototype draws it';
  assert.equal(checks.map('sf_prototype', { ...args, action: 'read' }, { count: 2 }), null);
  const miss = Object.assign(new Error('x'), { code: 'PROTOTYPE_MISMATCH', evidence: { compared: 2, passed: 1, failed: [{ id: 'text:A' }] } });
  const bad = checks.map('sf_prototype', args, null, miss);
  assert.deepEqual(bad, { tool: 'sf_prototype', oracle: 'prototype', target, expected, actual: { compared: 2, passed: 1, failed: [{ id: 'text:A' }] }, pass: false });
  assert.equal(checks.map('sf_prototype', args, null, Object.assign(new Error('x'), { code: 'NOT_FOUND' })), null, 'nothing was compared');
  const ignored = [{ reason: 'sample data', count: 1, ids: ['text:A'] }];
  const good = checks.map('sf_prototype', { ...args, ignore: [{ ids: ['text:A'], reason: 'sample data' }] }, { compared: 1, passed: 1, unread: { 'text:B': { style: 'a gradient' } }, ignored });
  assert.deepEqual(good, { tool: 'sf_prototype', oracle: 'prototype', target, expected, actual: { compared: 1, passed: 1, unread: { 'text:B': { style: 'a gradient' } } }, pass: true, ignored });
  const part = checks.map('sf_prototype', { ...args, only: ['text:B'] }, { compared: 1, passed: 1 });
  assert.deepEqual([checks.latest([bad, good]).length, checks.latest([bad, part]).length], [1, 2]);

  // One that the focus or a hidden dialog kept from being compared: the rest passed, but the whole is not proved.
  const some = checks.map('sf_prototype', args, { compared: 1, passed: 1, notCompared: 1, unread: { 'text:A': { style: 'the focus' } } });
  assert.deepEqual([some.pass, some.weak, some.actual.notCompared, /^notCompared: 1 /.test(some.reason)], [true, true, 1, true]);
  assert.deepEqual([checks.weak('PASS', [some]), checks.decide([bad, some], 'positive', 'PASS'), checks.decide([bad, some, good], 'positive', 'PASS')], [true, 'FAIL', 'PASS'], 'it proves no PASS and clears no fail');
  const none = checks.map('sf_prototype', args, null, Object.assign(new Error('x'), { code: 'CANNOT_TELL', evidence: { unknown: 'nothing was compared', compared: 0, passed: 0, notCompared: 1, unread: { 'text:A': { style: 'the focus' } }, ignored } }));
  assert.deepEqual([none.pass, none.weak, none.reason, none.actual.notCompared, none.ignored], [null, true, 'cannot tell: nothing was compared', 1, ignored]);
  assert.equal(checks.decide([bad, none], 'positive', 'PASS'), 'FAIL', 'it clears no fail');
  const both = checks.map('sf_prototype', args, null, Object.assign(new Error('x'), { code: 'PROTOTYPE_MISMATCH', evidence: { compared: 1, passed: 0, notCompared: 1, failed: [{ id: 'text:B' }] } }));
  assert.deepEqual([both.pass, both.weak], [false, undefined], 'a fail is a fail');
});

test('drain hands sf_end the records since the last start or end, with a scenario still open, and nothing when there are none', () => {
  assert.equal(checks.drain(undefined), undefined, 'a session with no ledger');
  const led = checks.ledger(new Map(), 'default');
  assert.equal(checks.drain(led), undefined, 'a ledger with no records');
  checks.record(led.checks, { tool: 'stray' });
  assert.deepEqual(checks.drain(led), { checks: [led.checks[0]] }, 'records made with no scenario at all');
  checks.begin(led, 'A');
  assert.deepEqual(checks.drain(led), { checks: [], open: 'A' }, 'a scenario left open with no records is still named');
  checks.record(led.checks, { tool: 'x' });
  assert.deepEqual([checks.drain(led).checks.map((c) => c.tool), checks.drain(led).open], [['x'], 'A']);
  checks.finish(led, 'A', 'PASS');
  assert.equal(checks.drain(led), undefined, 'what an sf_scenario end returned is not handed back again');
  led.prototypes = [{ path: '/a.html', noCheck: { ids: ['text:A'] } }];
  assert.deepEqual(checks.drain(led), { prototypes: led.prototypes });
});

test('an end naming another title than the open one is BAD_ARGS naming the open one, and changes nothing', () => {
  const led = checks.ledger(new Map(), 'default');
  checks.begin(led, 'B');
  checks.record(led.checks, { tool: 'x' });
  assert.throws(() => checks.finish(led, 'A', 'PASS'), (e) => e.code === 'BAD_ARGS' && e.message.includes('"B"') && e.message.includes('"A"'));
  assert.deepEqual([led.open, led.checks.length], ['B', 1]);
});

test('an end with nothing open returns stray records, else is BAD_ARGS', () => {
  const led = checks.ledger(new Map(), 'default');
  checks.begin(led, 'A');
  led.blocked.push({ object: 'O' });
  led.missed.push({ tool: 'sf_save' });
  checks.finish(led, 'A', 'FAIL');
  assert.throws(() => checks.finish(led, 'A', 'PASS'), (e) => e.code === 'BAD_ARGS' && e.message.includes('no scenario named "A"'));
  checks.record(led.checks, { tool: 'stray' });
  checks.noteApex(led, { classname: 'C' });
  assert.deepEqual(checks.finish(led, 'Z', 'PASS').checks.map((c) => c.tool), ['stray']);
  // Stray records are no scenario: A's blocks, saves and Apex calls are not theirs to explain.
  assert.deepEqual([led.blocked, led.missed, led.apexFailed], [[], [], []]);
  assert.throws(() => checks.finish(led, 'Z', 'PASS'), { code: 'BAD_ARGS' });
});

test('begin of the open title is a no-op that keeps its checks; another title is BAD_ARGS naming the open one', () => {
  const led = checks.ledger(new Map(), 'default');
  checks.begin(led, 'A');
  checks.record(led.checks, { tool: 'x' });
  checks.begin(led, 'A');
  assert.equal(led.checks.length, 1, 'a retried start keeps what the scenario recorded');
  assert.throws(() => checks.begin(led, 'B'), (e) => e.code === 'BAD_ARGS' && e.message.includes('"A"'));
  assert.throws(() => checks.finish(led, 'B', 'PASS'), (e) => e.code === 'BAD_ARGS' && e.message.includes('"A"'));
  assert.equal(led.open, 'A', 'a refused call changes nothing');
  checks.finish(led, 'A', 'PASS');
  checks.begin(led, 'B');
});

test('a start drops records made while no scenario was open', () => {
  const led = checks.ledger(new Map(), 'default');
  checks.record(led.checks, { tool: 'stray' });
  checks.begin(led, 'A');
  assert.deepEqual(led.checks, []);
});

// A fake handler over a real ledger map: what the server's wrapper does for every tool.
const harness = (run) => {
  const ledgers = new Map();
  const led = checks.ledger(ledgers, 's1');
  return { led, call: (args, extra) => checks.recorded(ledgers, () => 's1', 'sf_wait', run)(args, extra) };
};

test('recorded leaves one record after the call settles, a failure included, and rethrows the error', { timeout: 30_000 }, async () => {
  const ok = harness(async () => ({ matched: { index: 0 } }));
  assert.deepEqual(await ok.call({ any: [{ text: 'a' }] }), { matched: { index: 0 } });
  assert.deepEqual(ok.led.checks.map((c) => c.pass), [true]);
  const bad = harness(async () => { throw fail('TIMEOUT', {}); });
  await assert.rejects(bad.call({ text: 'a' }), { code: 'TIMEOUT' });
  assert.deepEqual(bad.led.checks.map((c) => c.pass), [false]);
  const other = harness(async () => { throw fail('NO_SESSION'); });
  await assert.rejects(other.call({ text: 'a' }), { code: 'NO_SESSION' });
  assert.deepEqual(other.led.checks, []);
});

test('recorded drops the record of a cancelled call', { timeout: 30_000 }, async () => {
  const h = harness(async () => ({}));
  const ac = new AbortController();
  const late = h.call({ text: 'a' }, { signal: ac.signal });
  ac.abort();
  await late;
  assert.deepEqual(h.led.checks, []);
});

test('recorded drops the record of a call that straddled an end and a start', { timeout: 30_000 }, async () => {
  let release;
  const h = harness(() => new Promise((r) => { release = r; }));
  checks.begin(h.led, 'A');
  const late = h.call({ text: 'a' });
  checks.finish(h.led, 'A', 'PASS');
  checks.begin(h.led, 'B');
  release({});
  await late;
  assert.deepEqual(h.led.checks, [], 'the result belongs to A, not to B');
  // The same call inside one scenario still records.
  const same = harness(async () => ({}));
  checks.begin(same.led, 'A');
  await same.call({ text: 'a' });
  assert.equal(same.led.checks.length, 1);
});

test('recorded drops a late record after a rerun of the same title', { timeout: 30_000 }, async () => {
  let release;
  const h = harness(() => new Promise((r) => { release = r; }));
  checks.begin(h.led, 'A');
  const late = h.call({ text: 'a' });
  checks.finish(h.led, 'A', 'FAIL');
  checks.begin(h.led, 'A');
  release({});
  await late;
  assert.deepEqual(h.led.checks, [], 'the same title, a new instance');
});

test('recorded does not bring back a ledger that sf_end deleted', { timeout: 30_000 }, async () => {
  let release;
  const ledgers = new Map();
  checks.ledger(ledgers, 's1');
  const call = checks.recorded(ledgers, () => 's1', 'sf_wait', () => new Promise((r) => { release = r; }));
  const late = call({ text: 'a' });
  ledgers.delete('s1');
  release({});
  await late;
  assert.equal(ledgers.has('s1'), false);
});

test('recorded drops a record whose scenario ended with none started after, or began after the call did', { timeout: 30_000 }, async () => {
  let release;
  const gate = () => new Promise((r) => { release = r; });
  const ended = harness(gate);
  checks.begin(ended.led, 'A');
  const a = ended.call({ text: 'a' });
  checks.finish(ended.led, 'A', 'PASS');
  release({});
  await a;
  assert.deepEqual(ended.led.checks, [], 'an end alone makes the call stale');
  const stray = harness(gate);
  const b = stray.call({ text: 'a' });
  checks.begin(stray.led, 'B');
  release({});
  await b;
  assert.deepEqual(stray.led.checks, [], 'a call made before the scenario began is not its check');
});

test('recorded makes no ledger for a session that has none', { timeout: 30_000 }, async () => {
  const ledgers = new Map();
  assert.deepEqual(await checks.recorded(ledgers, () => 'ghost', 'sf_wait', async () => ({}))({ text: 'a' }), {});
  assert.equal(ledgers.size, 0);
});

test('free drops a ledger with no browser and nothing for sf_end to hand back, and keeps one a restart took or default is', () => {
  const led = (more) => ({ open: null, checks: [], errors: [], recorded: 0, ...more });
  const ledgers = new Map([['a', led()], ['b', led()], ['c', led({ open: 'X' })], ['default', led()], ['e', led({ errors: [{}] })], ['r', led({ recorded: 1 })], ['k', led({ checks: [{}] })]]);
  const browsers = new Map([['b', {}]]); // a same-id sf_start took b while the close was awaited
  for (const id of ['a', 'b', 'c', 'default', 'e', 'r', 'k']) {
    checks.free(ledgers, browsers, id);
  }
  assert.deepEqual([...ledgers.keys()], ['b', 'c', 'default', 'e', 'r', 'k'], 'e, r and k hold what sf_end still has to hand back');
});

test('sweep drops an abandoned ledger past the idle window, open or not, and spares default, a live browser and a recent one', () => {
  const ledgers = new Map([['old', { open: 'X', used: 0 }], ['oldfree', { open: null, used: 0 }], ['default', { open: 'X', used: 0 }], ['live', { open: null, used: 0 }], ['fresh', { open: 'X', used: 900 }], ['kept', { open: 'X', used: 0 }]]);
  checks.sweep(ledgers, new Map([['live', {}]]), 500, 'kept', 1000);
  assert.deepEqual([...ledgers.keys()], ['default', 'live', 'fresh', 'kept'], 'kept is the id being started');
});

test('recorded and begin keep used current', { timeout: 30_000 }, async () => {
  const ledgers = new Map();
  const led = checks.ledger(ledgers, 's1');
  led.used = 0;
  checks.begin(led, 'A');
  assert.ok(led.used > 0, 'begin');
  led.used = 0;
  await checks.recorded(ledgers, () => 's1', 'sf_wait', async () => ({}))({ text: 'a' });
  assert.ok(led.used > 0, 'a record');
  led.used = 0;
  checks.finish(led, 'A', 'PASS');
  assert.ok(led.used > 0, 'finish');
});

// finish decides the verdict: a positive scenario cannot end PASS over a check whose last record failed.
const wait = (pass, text = 'Saved') => ({ tool: 'sf_wait', oracle: 'rendered', expected: text, actual: pass ? text : { covered: [{ text }] }, pass });
const ended = (kinds, records, title, result) => {
  const led = checks.ledger(new Map(), 'default');
  for (const [k, v] of Object.entries(kinds)) led.kinds.set(k, v);
  checks.begin(led, title);
  records.forEach((r) => checks.record(led.checks, r));
  return checks.finish(led, title, result);
};

test('a positive scenario with failed checks is FAIL whatever the tester passed, and says so', () => {
  const out = ended({ A: 'positive' }, [wait(false), wait(false)], 'A', 'PASS');
  assert.deepEqual([out.verdict, out.overruled], ['FAIL', true]);
});

test('a retried check that ends passing stands, but a still-failing retry does not', () => {
  const out = ended({ A: 'positive' }, [wait(false), wait(true)], 'A', 'PASS');
  assert.deepEqual([out.verdict, 'overruled' in out], ['PASS', false]);
  assert.equal(ended({ A: 'positive' }, [wait(true), wait(false)], 'A', 'PASS').verdict, 'FAIL');
  assert.equal(ended({ A: 'positive' }, [wait(false, 'X'), wait(true, 'Y')], 'A', 'PASS').verdict, 'FAIL', 'a different expected is a different check');
});

test('a negative scenario keeps the tester result over a failed check', () => {
  const out = ended({ A: 'negative' }, [wait(false)], 'A', 'PASS');
  assert.deepEqual([out.verdict, 'overruled' in out], ['PASS', false]);
});

test('a title no plan named is judged as positive', () => {
  assert.equal(ended({}, [wait(false)], 'A', 'PASS').verdict, 'FAIL');
});

test('a tester FAIL stands over passing checks, and a PASS with no checks is still weak', () => {
  const failed = ended({ A: 'positive' }, [wait(true)], 'A', 'FAIL');
  assert.deepEqual([failed.verdict, 'overruled' in failed], ['FAIL', false]);
  const bare = ended({ A: 'positive' }, [], 'A', 'PASS');
  assert.deepEqual([bare.verdict, bare.weak, 'overruled' in bare], ['PASS', true, false]);
});

// A check is what it looked at as well as what it expected: a pass on another field must not hide a fail.
test('a pass on another field, record or path does not hide a failed check', () => {
  const field = (recordId, f, bad) => checks.map('sf_assert_field', { recordId, field: f, expected: true }, bad ? null : { api: true, ui: true }, bad && fail('FIELD_VALUE_MISMATCH', { api: false }));
  assert.equal(ended({ A: 'positive' }, [field('001', 'X', true), field('001', 'Y')], 'A', 'PASS').verdict, 'FAIL');
  assert.equal(ended({ A: 'positive' }, [field('001', 'X', true), field('002', 'X')], 'A', 'PASS').verdict, 'FAIL');
  const api = (path, bad) => checks.map('sf_api', { path, expect: { path: 'a', equals: 1 } }, bad ? null : { a: 1 }, bad && fail('VALUE_MISMATCH', { actual: 2 }));
  assert.equal(ended({ A: 'positive' }, [api('/p1', true), api('/p2')], 'A', 'PASS').verdict, 'FAIL');
});

test('a retry of the same field with a longer timeout is still the same check', () => {
  const args = { path: '/x', expect: { path: 'a', equals: 1 } };
  const first = checks.map('sf_api', args, null, fail('VALUE_MISMATCH', { actual: 2 }));
  const retry = checks.map('sf_api', { ...args, expect: { ...args.expect, timeoutMs: 5000 } }, { a: 1 });
  assert.equal(ended({ A: 'positive' }, [first, retry], 'A', 'PASS').verdict, 'PASS');
});

test('an end with no plan on the ledger says unplanned, and a planned one does not', () => {
  const failing = [wait(false)];
  const bare = ended({}, failing, 'A', 'PASS');
  assert.deepEqual([bare.verdict, bare.unplanned], ['FAIL', true]);
  for (const kind of ['positive', 'negative']) assert.equal('unplanned' in ended({ A: kind }, failing, 'A', 'PASS'), false, kind);
});

test('an sf_api read as the user that failed is not hidden by a pass as admin', () => {
  const args = { path: '/x', expect: { path: 'a', equals: 1 } };
  const user = checks.map('sf_api', args, null, fail('VALUE_MISMATCH', { actual: 2 }));
  const admin = checks.map('sf_api', { ...args, as: 'admin' }, { a: 1 });
  assert.equal(ended({ A: 'positive' }, [user, admin], 'A', 'PASS').verdict, 'FAIL');
  assert.equal(ended({ A: 'positive' }, [user, checks.map('sf_api', { ...args, as: 'user' }, { a: 1 })], 'A', 'PASS').verdict, 'PASS', 'an explicit user is the default');
});

test('a wait re-aimed at another scope is one check, and a covered text stays failed in any scope', () => {
  const timeout = checks.map('sf_wait', { text: 'Saved', inModal: true }, {}, fail('TIMEOUT', {}));
  const pass = checks.map('sf_wait', { text: 'Saved' }, {});
  assert.equal(ended({ A: 'positive' }, [timeout, pass], 'A', 'PASS').verdict, 'PASS');
  const covered = (scope) => checks.map('sf_wait', { text: 'Saved', ...scope }, {}, fail('TEXT_COVERED', { covered: [{ text: 'Saved' }] }));
  assert.equal(ended({ A: 'positive' }, [covered({ inModal: true }), covered({})], 'A', 'PASS').verdict, 'FAIL');
});

test('the check of each tool that reads the page is one per viewport, and a re-aimed wait at one size is still one', { timeout: 30_000 }, async () => {
  const [wide, narrow] = [{ width: 1470, height: 956 }, { width: 600, height: 956 }];
  const run = async (tool, code, args, sizes) => {
    const ledgers = new Map();
    const led = checks.ledger(ledgers, 's1');
    checks.begin(led, 'A');
    for (const [i, viewport] of sizes.entries()) {
      const call = checks.recorded(ledgers, () => 's1', tool, async () => { if (!i) throw fail(code, {}); return {}; }, () => () => ({ user: 'u', viewport }));
      await (i ? call(args[1] ?? args[0]) : assert.rejects(call(args[0]), { code }));
    }
    return checks.finish(led, 'A', 'PASS').verdict;
  };
  const expect = { path: 'count', value: 1 };
  for (const [tool, code, ...args] of [['sf_wait', 'TIMEOUT', { text: 'Saved', inModal: true }, { text: 'Saved' }], ['sf_measure', 'MEASURE_MISMATCH', { selector: 'h1', expect }], ['sf_on_top', 'MEASURE_MISMATCH', { text: 'x', expect }],
    ['sf_assert_field', 'FIELD_NOT_SHOWN', { recordId: '001', field: 'Name', expected: 'x' }], ['sf_list', 'SORT_NOT_APPLIED', { action: 'sort', column: 'Name' }]]) {
    assert.equal(await run(tool, code, args, [wide, narrow]), 'FAIL', `${tool} at another size`);
    assert.equal(await run(tool, code, args, [wide, { ...wide }]), 'PASS', `${tool} at the same size`);
  }
});

test('a wait on one copy of a component does not clear a fail on another; one re-aimed without lwcNth does', () => {
  const wait = (aim, err) => checks.map('sf_wait', { text: 'Saved', recordId: '001', lwcApiName: 'card', ...aim }, {}, err);
  const failed = Object.assign(new Error('x'), { code: 'TIMEOUT', evidence: {} });
  const verdict = (from, to) => checks.decide([wait(from, failed), wait(to)], 'positive', 'PASS');
  assert.equal(verdict({ lwcNth: 1 }, { lwcNth: 2 }), 'FAIL');
  assert.equal(verdict({ lwcNth: 1 }, { lwcNth: 1 }), 'PASS', 'control: a retry on the same copy');
  assert.equal(verdict({}, { lwcApiName: 'panel' }), 'PASS', 'control: re-aimed at another component');
  assert.equal(verdict({}, { lwcNth: 2 }), 'PASS', 're-aimed with the number that AMBIGUOUS asks for');
  assert.equal(verdict({ lwcNth: 1 }, {}), 'FAIL', 'nobody says which copy passed');
  assert.equal(checks.decide([wait({ lwcNth: 2 }), wait({}, failed)], 'positive', 'PASS'), 'FAIL', 'the fail came last');
  assert.equal(checks.decide([wait({}, failed), wait({ lwcNth: 2 }, failed), wait({ lwcNth: 1 })], 'positive', 'PASS'), 'FAIL', 'the number that failed stays');
  assert.equal(checks.latest([wait({}, failed), wait({ lwcNth: 2 }, failed)]).length, 2, 'a fail clears nothing');
});

test('a check has the user from before its call and the page size from after it', { timeout: 30_000 }, async () => {
  const ledgers = new Map();
  const led = checks.ledger(ledgers, 's1');
  const s = { user: 'before', width: 1 };
  const ranAs = () => { const { user } = s; return () => ({ user, viewport: { width: s.width } }); };
  await checks.recorded(ledgers, () => 's1', 'sf_wait', async () => { Object.assign(s, { user: 'after', width: 2 }); return {}; }, ranAs)({ text: 'a' });
  assert.deepEqual([led.checks[0].user, led.checks[0].viewport], ['before', { width: 2 }]);
});

test('the record of a layout check names the density it ran at, and a pass at one density leaves the fail at the other', () => {
  const rect = { x: 0, y: 0, width: 9, height: 9, right: 9, bottom: 9 };
  const out = (density) => ({ count: 1, elements: [{ rect }], to: { rect }, density });
  for (const expect of [{ path: 'count', value: 1 }, { relations: ['alignedTop'], to: { name: 'B' } }]) {
    const record = (density, code) => checks.map('sf_measure', { name: 'A', expect }, code ? undefined : out(density), code && Object.assign(new Error('x'), { code, evidence: { actual: 2, density } }));
    const [failed, passed, unsaid] = [record('Comfy', 'MEASURE_MISMATCH'), record('Compact'), record(null)];
    assert.deepEqual([failed.density, failed.pass, passed.density, passed.pass, unsaid.density], ['Comfy', false, 'Compact', true, null], JSON.stringify(expect));
    const verdict = (...records) => checks.decide(records, 'positive', 'PASS');
    assert.deepEqual([verdict(failed, passed), verdict(failed, passed, record('Comfy')), verdict(record('Compact', 'MEASURE_MISMATCH'), record('Comfy'), passed)], ['FAIL', 'PASS', 'PASS'], JSON.stringify(expect));
  }
});

// C and K are a layout check at Comfy and at Compact, n one on a page that named no density, a wC, wK and w a wait at each, u a layout check
// of another user at Compact, x the dialog of a switch gone, d the density itself; an F behind one is its fail, and a ? a check that could not tell.
test('a pass clears a fail at its own density only, once the checks of that user name two', () => {
  const page = { user: 'a', viewport: { width: 1 } };
  const layout = (density, more) => ({ ...page, tool: 'sf_measure', oracle: 'layout', target: { name: 'A', path: 'count' }, expected: 1, density, ...more });
  const wait = (density, expected = 'Saved') => ({ ...page, tool: 'sf_wait', oracle: 'rendered', expected, ...(density && { density }) });
  const gone = { text: 'Refresh Now', gone: true };
  const itself = { target: { name: 'A', path: 'density' } };
  const made = {
    C: layout('Comfy'), K: layout('Compact'), Kw: layout('Compact', { weak: true }), n: layout(null), u: layout('Compact', { user: 'b' }), wC: wait('Comfy'), wK: wait('Compact'), w: wait(),
    xC: wait('Comfy', gone), x: wait(undefined, gone), anyC: wait('Comfy', [gone]), any: wait(undefined, [gone]), orC: wait('Comfy', [gone, { text: 'Saved' }]), or: wait(undefined, [gone, { text: 'Saved' }]), orK: wait('Compact', [gone, { text: 'Saved' }]),
    dC: layout('Comfy', itself), dK: layout('Compact', itself), dn: layout(null, itself), api: { tool: 'sf_api', oracle: 'api', target: { path: '/x' }, expected: 1, user: 'a' },
  };
  const verdict = (line) => checks.decide(line.split(' ').map((x) => ({ ...made[x.replace(/[F?]$/, '')], pass: x.endsWith('?') ? undefined : !x.endsWith('F') })), 'positive', 'PASS');
  for (const [line, expected] of [
    // One density named, or none: a retry clears its fail, as on a page that still loads.
    ['nF C', 'PASS'], ['CF n', 'PASS'], ['C nF n', 'PASS'], ['nF n', 'PASS'], ['wF w', 'PASS'], ['wF wK', 'PASS'], ['wCF w', 'PASS'],
    // Two: what failed at one is cleared only there. What names none has the one named on both sides of it, if no dialog of a switch is between.
    ['C nF C K', 'PASS'], ['C wF wC K', 'PASS'], ['C w wCF w C K', 'PASS'], ['C nF x C wK', 'FAIL'], ['C x nF C wK', 'FAIL'], ['C nF any C wK', 'FAIL'], ['C nF xF C wK', 'FAIL'], ['C nF u C wK', 'PASS'],
    ['C nF xC C wK', 'FAIL'], ['C x wF x K x w x C', 'FAIL'], ['C orF C K orC', 'FAIL'], ['C K nF n', 'FAIL'], ['C orF or C K', 'FAIL'], ['C w wF K w', 'FAIL'],
    // Else it clears nothing, and only a pass at each density after it clears it.
    ['nF C K', 'PASS'], ['nF C x K', 'PASS'], ['C x nF K x C', 'PASS'], ['nF C CF K', 'FAIL'], ['nF C? K', 'FAIL'], ['nF C C', 'PASS'], ['nF C wK', 'FAIL'], ['nF C Kw', 'FAIL'], ['C nF x K', 'FAIL'], ['nF C u K', 'PASS'], ['nF C u wK', 'FAIL'],
    ['wCF wK', 'FAIL'], ['wCF wK wC', 'PASS'], ['C wF K wK', 'FAIL'], ['CF n K', 'FAIL'], ['K nF C n', 'FAIL'], ['orCF orK', 'FAIL'],
    // The density itself and its dialog are checks of no density, and so is what reads no page.
    ['dCF dK', 'PASS'], ['dnF dC dK', 'PASS'], ['xCF K x', 'PASS'], ['anyCF K any', 'PASS'], ['C apiF K api', 'PASS'],
    // The density is each user's own.
    ['C nF u n', 'PASS'], ['uF K', 'FAIL'],
  ]) assert.equal(verdict(line), expected, line);
});

test('a check is on the ledger before its density is read, and a fault of that read never hides its own', { timeout: 30_000 }, async () => {
  const ledgers = new Map();
  const led = checks.ledger(ledgers, 's1');
  const look = (density, handler = async () => ({})) => checks.recorded(ledgers, () => 's1', 'sf_wait', handler, () => () => ({ user: 'a', density }))({ text: 'a' });
  let say;
  const first = look(new Promise((done) => { say = done; }));
  for (let i = 0; i < 20 && !led.checks.length; i += 1) await new Promise((done) => { setImmediate(done); });
  assert.deepEqual([led.checks.length, led.checks[0].user, 'density' in led.checks[0]], [1, 'a', false]);
  setTimeout(say, 50, 'Comfy');
  await led.reading; // what the end of a scenario waits for
  assert.equal(led.checks[0].density, 'Comfy');
  await first;
  await look(Promise.resolve(null));
  assert.equal('density' in led.checks[1], false);
  await assert.rejects(look(Promise.reject(new Error('density'))), /^Error: density$/);
  await assert.rejects(look(Promise.reject(new Error('density')), async () => { throw Object.assign(new Error('not there'), { code: 'TIMEOUT' }); }), /not there/);
  assert.deepEqual(led.checks.map((c) => c.pass), [true, true, true, false]);
});

test('a pass of the density alone proves nothing, and still clears its own fail; an API value at a path of that name is a proof', () => {
  for (const tool of checks.LAYOUT) {
    const args = { name: 'A', expect: { path: 'density', value: 'Compact' } };
    const passed = checks.map(tool, args, { density: 'Compact' });
    const failed = checks.map(tool, args, undefined, Object.assign(new Error('x'), { code: 'MEASURE_MISMATCH', evidence: { actual: null, density: null } }));
    assert.equal(checks.weak('PASS', [passed]), true, tool);
    assert.deepEqual([checks.decide([failed], 'positive', 'PASS'), checks.decide([failed, passed], 'positive', 'PASS')], ['FAIL', 'PASS'], `${tool}: a density read as null first`);
  }
  const api = { path: '/x', expect: { path: 'density', equals: 1 } };
  assert.deepEqual([checks.proves('sf_api', api.expect), checks.proves('sf_api', api.expect, true), checks.proves('sf_measure', api.expect)], [true, false, false]);
});

test('the dialog that saves a density, gone, proves no pass, also inside any, and its fail counts; shown, or another text gone, it is a proof', () => {
  const wait = (args, out, code) => checks.map('sf_wait', args, out, code && Object.assign(new Error('x'), { code, evidence: {} }));
  const gone = { text: 'Refresh Now', gone: true };
  const weak = (...records) => checks.weak('PASS', records);
  const passed = wait(gone, {});
  assert.deepEqual([passed.weak, weak(passed), weak(wait({ text: 'refresh now', gone: true }, {}))], [undefined, true, true]);
  const met = (index, ...any) => wait({ any }, { matched: { index, ...any[index] } });
  assert.deepEqual([weak(met(0, gone, { text: 'Saved' })), weak(met(1, gone, { text: 'Saved' }))], [true, false]);
  assert.deepEqual([weak(wait({ text: 'Refresh Now', exact: true }, {})), weak(wait({ text: 'Loading', gone: true }, {}))], [false, false]);
  const failed = wait(gone, undefined, 'TIMEOUT');
  assert.deepEqual([checks.decide([failed], 'positive', 'PASS'), checks.decide([failed, passed], 'positive', 'PASS')], ['FAIL', 'PASS']);
});

test('expectReading passes within the tolerance and throws MEASURE_MISMATCH outside it, for a number, a boolean and a missing path', () => {
  const out = { onTop: true, elements: [{ rect: { y: -94 } }] };
  assert.equal(checks.expectReading(out, { path: 'elements.0.rect.y', value: -90, tolerance: 4 }), out);
  assert.equal(checks.expectReading(out, { path: 'onTop', value: true }), out);
  const miss = (e) => { try { checks.expectReading(out, e); } catch (err) { return err; } };
  assert.deepEqual([miss({ path: 'elements.0.rect.y', value: -90, tolerance: 3 })?.code, miss({ path: 'elements.0.rect.y', value: -90 })?.evidence.actual], ['MEASURE_MISMATCH', -94]);
  assert.equal(miss({ path: 'onTop', value: false })?.code, 'MEASURE_MISMATCH');
  assert.equal(miss({ path: 'elements.3.rect.y', value: 0 })?.evidence.actual, null);
});

test('a miss on an element read mid-fade says to wait and measure again; a miss on another does not', () => {
  const out = { count: 2, elements: [{ drawnOpacity: 0.4, fading: true }, { drawnOpacity: 0.5 }] };
  const miss = (path) => { try { checks.expectReading(out, { path, value: 1 }); } catch (e) { return [e.evidence.fading, e.message.split('; ')[1]]; } };
  assert.deepEqual(miss('elements.0.drawnOpacity'), [true, 'a fade was still running: wait for it to end, then measure again']);
  for (const path of ['elements.1.drawnOpacity', 'count']) assert.deepEqual(miss(path), [undefined, undefined], path);
});

test('sf_measure and sf_on_top with expect record the layout oracle, the reading on a pass and the miss on a fail', () => {
  const args = { expect: { path: 'elements.0.rect.height', value: 204, tolerance: 5 } };
  const target = { path: 'elements.0.rect.height', tolerance: 5 };
  assert.deepEqual(checks.map('sf_measure', args, { elements: [{ rect: { height: 200 } }] }),
    { tool: 'sf_measure', oracle: 'layout', target, expected: 204, actual: 200, pass: true });
  const bad = checks.map('sf_measure', args, null, fail('MEASURE_MISMATCH', { actual: 150 }));
  assert.deepEqual([bad.pass, bad.actual], [false, 150]);
  assert.deepEqual(checks.map('sf_on_top', { expect: { path: 'onTop', value: true } }, { onTop: true }),
    { tool: 'sf_on_top', oracle: 'layout', target: { path: 'onTop' }, expected: true, actual: true, pass: true });
  assert.equal(checks.map('sf_on_top', { expect: { path: 'onTop', value: true } }, null, fail('NOT_FOUND', {})), null);
});

test('a pass on one aim does not replace a fail on another that shares the path', () => {
  const led = checks.ledger(new Map(), 'a');
  checks.begin(led, 'Two elements');
  const expect = { path: 'elements.0.visible', value: 1 };
  led.checks.push(checks.map('sf_measure', { selector: '.hover-card', expect }, null, fail('MEASURE_MISMATCH', { actual: 0.2 })));
  led.checks.push(checks.map('sf_measure', { selector: '.modal-header', expect }, { elements: [{ visible: 1 }] }));
  assert.deepEqual(led.checks.map((c) => c.target.selector), ['.hover-card', '.modal-header']);
  assert.equal(checks.finish(led, 'Two elements', 'PASS').verdict, 'FAIL');
});

test('a look the client cancelled is not kept as a reading', { timeout: 30_000 }, async () => {
  const ledgers = new Map();
  const led = checks.ledger(ledgers, 's1');
  const look = checks.recorded(ledgers, () => 's1', 'sf_measure', async () => ({ count: 1 }));
  await look({ selector: 'x' }, { signal: { aborted: true } });
  assert.equal(led.readings.length, 0);
  await look({ selector: 'x' }, {});
  assert.equal(led.readings.length, 1); // control: a look nobody cancelled is kept
});

test('the names that presses gave push no layout reading out', { timeout: 30_000 }, async () => {
  const ledgers = new Map();
  const led = checks.ledger(ledgers, 's1');
  checks.begin(led, 'Many');
  const measure = checks.recorded(ledgers, () => 's1', 'sf_measure', async () => ({ elements: [{ contrast: { ratio: 9.15 }, control: { name: 'B0' } }] }));
  await measure({ selector: 'x' });
  for (let i = 0; i < 25; i += 1) await checks.recorded(ledgers, () => 's1', 'sf_press', async () => ({ presses: 1, control: { role: 'button', name: `B${i}`, named: true } }))({ key: 'Tab', to: { selector: `#b${i}` } });
  await measure({ selector: 'x', expect: { path: 'elements.0.contrast.ratio', value: 9.15 } });
  await measure({ selector: 'y', expect: { path: 'elements.0.control.name', value: 'B0' } });
  assert.deepEqual(led.checks.slice(-2).map((c) => c.weak), [true, true], 'the ratio, and the first name of 25');
  checks.finish(led, 'Many', 'PASS');
  checks.begin(led, 'Next');
  await measure({ selector: 'y', expect: { path: 'elements.0.control.name', value: 'B0' } });
  assert.equal(led.checks.at(-1).weak, undefined, 'control: a name of the last scenario is none of this one');
});

test('a look still running when its scenario ends is not a reading of the next scenario', { timeout: 30_000 }, async () => {
  const ledgers = new Map();
  const led = checks.ledger(ledgers, 's1');
  checks.begin(led, 'First');
  let finish;
  const look = checks.recorded(ledgers, () => 's1', 'sf_measure', () => new Promise((r) => { finish = r; }));
  const running = look({ selector: 'x' }, {});
  checks.finish(led, 'First', 'PASS');
  checks.begin(led, 'Second');
  finish({ count: 1 });
  await running;
  assert.equal(led.readings.length, 0);
  await checks.recorded(ledgers, () => 's1', 'sf_measure', async () => ({ count: 1 }))({ selector: 'x' }, {});
  assert.equal(led.readings.length, 1); // control: a look inside the scenario is kept
});

test('a pass on one FlexiPage does not replace a fail on another that shares the aim and the path', () => {
  const led = checks.ledger(new Map(), 'a');
  checks.begin(led, 'Two pages');
  const args = (flexiPageApiName) => ({ recordId: '001', lwcApiName: 'card', flexiPageApiName, expect: { path: 'onTop', value: true } });
  led.checks.push(checks.map('sf_on_top', args('Page_A'), null, fail('MEASURE_MISMATCH', { actual: false })));
  led.checks.push(checks.map('sf_on_top', args('Page_B'), { onTop: true }));
  assert.equal(checks.finish(led, 'Two pages', 'PASS').verdict, 'FAIL');
});

test('a pass on one copy of a component does not replace a fail on another', () => {
  const led = checks.ledger(new Map(), 'a');
  checks.begin(led, 'Two copies');
  const args = (lwcNth) => ({ recordId: '001', lwcApiName: 'card', lwcNth, expect: { path: 'onTop', value: true } });
  led.checks.push(checks.map('sf_on_top', args(1), null, fail('MEASURE_MISMATCH', { actual: false })));
  led.checks.push(checks.map('sf_on_top', args(2), { onTop: true }));
  assert.equal(checks.finish(led, 'Two copies', 'PASS').verdict, 'FAIL');
});

test('tolerance is for px: a visible share and a null compare exactly, and the message says so', () => {
  const miss = (out, e) => { try { checks.expectReading(out, e); } catch (err) { return err; } };
  assert.equal(miss({ elements: [{ visible: 0.97 }] }, { path: 'elements.0.visible', value: 1, tolerance: 5 })?.code, 'MEASURE_MISMATCH');
  assert.doesNotMatch(miss({ elements: [{ visible: 0.5 }] }, { path: 'elements.0.visible', value: 1, tolerance: 5 }).message, /tolerance/);
  assert.match(miss({ box: { y: 9 } }, { path: 'box.y', value: 0, tolerance: 5 }).message, /tolerance 5 px/);
  const out = { elements: [{ clippedBy: null }, { clippedBy: { tag: 'div' } }] };
  assert.equal(checks.expectReading(out, { path: 'elements.0.clippedBy', value: null }), out);
  assert.equal(miss(out, { path: 'elements.1.clippedBy', value: null })?.code, 'MEASURE_MISMATCH');
  assert.equal(miss(out, { path: 'elements.5.clippedBy', value: null })?.code, 'MEASURE_MISMATCH'); // a path that is not there is not null
});

test('tolerance widens a px key only: a count compares exactly', () => {
  const out = { count: 2, rendered: 2, inView: 2, viewport: { width: 1470 }, elements: [{ rect: { y: 40 }, overflow: { x: 3 }, textLines: [{ right: 9 }] }] };
  const code = (e) => { try { checks.expectReading(out, e); } catch (err) { return err.code; } };
  assert.deepEqual(['count', 'rendered', 'inView'].map((path) => code({ path, value: 4, tolerance: 2 })), Array(3).fill('MEASURE_MISMATCH'));
  const near = [['elements.0.rect.y', 42], ['viewport.width', 1471], ['elements.0.overflow.x', 4], ['elements.0.textLines.0.right', 10]];
  assert.deepEqual(near.map(([path, value]) => code({ path, value, tolerance: 2 })), Array(4).fill(undefined));
});

test('an expect on a contrast that is unknown throws CANNOT_TELL, whatever it expects, and a miss gives the reading', () => {
  const [unknown, low] = [{ unknown: 'a gradient', text: 'Words' }, { ratio: 1.6, needs: 4.5, ok: false, text: 'Words' }];
  const out = { count: 2, elements: [{ contrast: unknown, control: { role: 'button', name: '' } }, { contrast: low }] };
  const miss = (path, value) => { try { checks.expectReading(out, { path, value }); } catch (e) { return e; } };
  for (const [key, value] of [['ok', true], ['ok', false], ['ratio', null], ['unknown', 'a gradient'], ['text', 'Words']]) {
    const e = miss(`elements.0.contrast.${key}`, value);
    assert.deepEqual([e?.code, e?.evidence.unknown], ['CANNOT_TELL', 'a gradient'], key);
  }
  assert.match(miss('elements.0.contrast.ok', true).message, /elements\.0\.contrast\.ok cannot be told for "Words": a gradient\. This is no pass and no fail/);
  const [pale, nameless] = [miss('elements.1.contrast.ok', true), miss('elements.0.control.name', 'Save')];
  assert.deepEqual([pale.code, pale.evidence.reading, nameless.code, nameless.evidence.reading], ['MEASURE_MISMATCH', low, 'MEASURE_MISMATCH', out.elements[0].control]);
  assert.equal(miss('elements.1.contrast.ok', false), undefined);
});

test('told names the reading that only an expect path into it turns on', () => {
  assert.deepEqual(['elements.0.control.name', 'elements.12.contrast.ok', 'elements.0.contrast', 'elements.0.styles.contrast', 'elements.0.contrasts', 'count', undefined].map(checks.told),
    ['control', 'contrast', 'contrast', undefined, undefined, undefined, undefined]);
});

test('a CANNOT_TELL record passes nothing, fails nothing and never takes the place of a fail', () => {
  const args = { selector: 'p', expect: { path: 'elements.0.contrast.ok', value: true } };
  const unsaid = checks.map('sf_measure', args, null, fail('CANNOT_TELL', { unknown: 'a gradient', density: 'Comfy' }));
  assert.deepEqual([unsaid.pass, unsaid.weak, unsaid.reason, unsaid.actual, unsaid.density], [null, true, 'cannot tell: a gradient', null, 'Comfy']);
  const failed = checks.map('sf_measure', args, null, fail('MEASURE_MISMATCH', { actual: false }));
  const passed = checks.map('sf_measure', args, { elements: [{ contrast: { ok: true } }] });
  const end = (...list) => {
    const led = checks.ledger(new Map(), 'a');
    checks.begin(led, 'Readable');
    led.checks.push(...list);
    const { verdict, weak } = checks.finish(led, 'Readable', 'PASS');
    return [verdict, weak];
  };
  assert.deepEqual(end(unsaid), ['PASS', true], 'alone it proves nothing');
  assert.deepEqual(end(failed, unsaid), ['FAIL', undefined], 'after a fail the fail stands');
  assert.deepEqual(end(unsaid, failed), ['FAIL', undefined]);
  assert.deepEqual(end(unsaid, passed), ['PASS', undefined]);
  assert.deepEqual(end(failed, unsaid, passed), ['PASS', undefined], 'a later real pass still replaces the fail');
  assert.equal(checks.map('sf_measure', { selector: 'p' }, null, fail('CANNOT_TELL', {})), null, 'no expect, no check');
});

test('a press of Tab to a control is one check by its key and aim: reached, and with focusShows a focus that shows', () => {
  const out = (focusShows, more) => ({ presses: 3, control: { role: 'button', name: 'Save' }, focusShows, ...more });
  const code = (o) => { try { return checks.expectFocus(o) === o; } catch (e) { return e; } };
  assert.equal(code(out(true)), true);
  const [bare, unsaid] = [code(out(false)), code(out(null, { unknown: 'it moves' }))];
  assert.deepEqual([bare.code, bare.evidence.presses, unsaid.code, unsaid.evidence.unknown], ['FOCUS_NOT_SHOWN', 3, 'CANNOT_TELL', 'it moves']);
  assert.match(bare.message, /drawn the same with the focus and without it/);
  assert.deepEqual([unsaid, code(out(null, { unknown: 'it went', focusLost: true }))].map((e) => e.evidence.focusLost), [undefined, true]);
  const args = { key: 'Tab', to: { name: 'Save' }, focusShows: true };
  const rec = (o, err, a = args) => checks.map('sf_press', a, o, err);
  const passed = rec(out(true));
  assert.deepEqual(passed, { tool: 'sf_press', oracle: 'rendered', target: { key: 'Tab', name: 'Save' }, expected: { reached: true, focusShows: true }, actual: { reached: true, presses: 3, focusShows: true }, pass: true });
  assert.equal(rec(out(true, { shownBy: 'text cursor' })).actual.shownBy, 'text cursor', 'the record says what showed it');
  const away = code(out(false, { offPage: true }));
  assert.match(away.message, /^FOCUS_NOT_SHOWN: Tab reached button "Save", but it is off the page, so no user sees it with the focus$/);
  assert.deepEqual(rec(null, away).actual, { reached: true, presses: 3, focusShows: false, offPage: true });
  const missed = rec(null, fail('NOT_REACHED', { presses: 9, stops: ['link "Home"'] }));
  assert.deepEqual([missed.pass, missed.actual], [false, { reached: false, presses: 9, stops: ['link "Home"'] }]);
  assert.deepEqual([rec(null, bare).pass, rec(null, unsaid).pass, rec(null, unsaid).weak, rec(null, unsaid).reason], [false, null, true, 'cannot tell: it moves']);
  assert.deepEqual([rec(null, fail('NOT_FOUND', {})), rec(out(true), undefined, { key: 'Tab' })], [null, null], 'an aim that finds nothing, and a plain key, are no check');
  assert.equal(checks.decide([missed, rec(null, unsaid)], 'positive', 'PASS'), 'FAIL', 'one that cannot tell never takes the place of a fail');
  assert.equal(checks.decide([missed, passed], 'positive', 'PASS'), 'PASS');
  assert.equal(checks.decide([missed, rec(out(true), undefined, { ...args, key: 'Shift+Tab' })], 'positive', 'PASS'), 'FAIL', 'the other way is another check');
});

// A box and the one it is held to, as the layout reading gives them. TO is 100 by 40 px at 200, 100.
const rect = (x, y, width, height) => ({ x, y, width, height, right: x + width, bottom: y + height });
const TO = { tag: 'button', label: 'Add', rect: rect(200, 100, 100, 40) };
const related = (boxes, expect, to = TO) => { try { checks.expectRelations({ count: boxes.length, elements: boxes.map((r, i) => ({ tag: 'button', label: `B${i}`, rect: r })), to }, expect); } catch (e) { return e; } };
// Each relation with boxes that just hold it at the default 1 px, then ones 1 px further off.
for (const [relation, holds, fails] of [
  ['leftOf', [rect(101, 0, 100, 10)], [rect(102, 0, 100, 10)]],
  ['rightOf', [rect(299, 0, 50, 10)], [rect(298, 0, 50, 10)]],
  ['above', [rect(0, 81, 10, 20)], [rect(0, 82, 10, 20)]],
  ['below', [rect(0, 139, 10, 20)], [rect(0, 138, 10, 20)]],
  ['sameRow', [rect(0, 90, 10, 20), rect(0, 130, 10, 20), rect(0, 40, 10, 80)], [rect(0, 89, 10, 20), rect(0, 131, 10, 20), rect(0, 39, 10, 80)]], // the shorter one decides; no tolerance
  ['alignedLeft', [rect(199, 0, 10, 10), rect(201, 0, 10, 10)], [rect(198, 0, 10, 10), rect(202, 0, 10, 10)]],
  ['alignedRight', [rect(289, 0, 10, 10), rect(291, 0, 10, 10)], [rect(288, 0, 10, 10), rect(292, 0, 10, 10)]],
  ['alignedTop', [rect(0, 99, 10, 10), rect(0, 101, 10, 10)], [rect(0, 98, 10, 10), rect(0, 102, 10, 10)]],
  ['alignedBottom', [rect(0, 129, 10, 10), rect(0, 131, 10, 10)], [rect(0, 128, 10, 10), rect(0, 132, 10, 10)]],
  ['centredX', [rect(244, 0, 10, 10), rect(246, 0, 10, 10)], [rect(243, 0, 10, 10), rect(247, 0, 10, 10)]],
  ['centredY', [rect(0, 114, 10, 10), rect(0, 116, 10, 10)], [rect(0, 113, 10, 10), rect(0, 117, 10, 10)]],
]) {
  test(`the relation ${relation} holds up to its limit and fails 1 px past it`, () => {
    for (const r of holds) assert.equal(related([r], { relations: [relation] }), undefined, `holds: ${JSON.stringify(r)}`);
    for (const r of fails) {
      const e = related([r], { relations: [relation] });
      assert.deepEqual([e?.code, e?.evidence.failed, e?.evidence.actual], ['MEASURE_MISMATCH', [relation], { box: r, to: TO.rect }], `fails: ${JSON.stringify(r)}`);
    }
  });
}

test('every relation above has a test, and a tolerance widens all but sameRow', () => {
  assert.deepEqual(Object.keys(checks.RELATIONS), ['leftOf', 'rightOf', 'above', 'below', 'sameRow', 'alignedLeft', 'alignedRight', 'alignedTop', 'alignedBottom', 'centredX', 'centredY']);
  const near = rect(105, 89, 100, 20); // 5 px over the left edge, 1 px short of the row
  assert.equal(related([near], { relations: ['leftOf'], tolerance: 5 }), undefined);
  assert.match(related([near], { relations: ['leftOf', 'sameRow'], tolerance: 0 }).message, /^MEASURE_MISMATCH: button "B0" against button "Add": leftOf is off by 5 px \(tolerance 0 px\), sameRow is off by 1 px$/);
  assert.equal(related([near], { relations: ['leftOf', 'sameRow'], tolerance: 0 }).evidence.tolerance, 0);
  const row = related([near], { relations: ['leftOf', 'sameRow'], tolerance: 5 });
  assert.deepEqual([row.evidence.failed, 'tolerance' in row.evidence], [['sameRow'], false]);
  assert.match(row.message, /sameRow is off by 1 px$/, 'no tolerance beside a miss that takes none');
});

test('a relation fails for one match of several, for none, and for a box that does not show', () => {
  const good = rect(0, 100, 50, 40);
  const one = related([good, rect(400, 100, 50, 40), good], { relations: ['leftOf', 'sameRow'] });
  assert.deepEqual([one.evidence.element, one.evidence.failed, one.evidence.actual.box.x], [1, ['leftOf'], 400]);
  assert.match(one.message, /; 1 of 3 matches fail$/);
  const none = related([], { relations: ['leftOf'] });
  assert.deepEqual([none.code, none.evidence.actual], ['MEASURE_MISMATCH', { box: null, to: TO.rect }]);
  const blank = /has no box or is hidden by CSS, so it holds no relation$/;
  assert.match(related([rect(0, 0, 0, 0)], { relations: ['leftOf'] }).message, blank);
  assert.match(related([good], { relations: ['leftOf'] }, { ...TO, hidden: true }).message, new RegExp(`button "Add" ${blank.source}`));
  const over = { count: 51, elements: [{ tag: 'i', rect: good }], to: TO };
  assert.throws(() => checks.expectRelations(over, { relations: ['leftOf'] }), { code: 'BAD_ARGS' }, 'matches nobody read are no pass');
  const missed = { ...over, count: 60, elements: [{ tag: 'i', rect: rect(400, 100, 50, 40) }, ...over.elements] };
  assert.throws(() => checks.expectRelations(missed, { relations: ['leftOf'] }), { code: 'MEASURE_MISMATCH', message: /; 1 of the 2 read fail, and 58 more match but were not read$/ });
});

test('an sf_measure expect is a path with a value, or relations with to, each aimed by something', () => {
  const code = (expect, aim = { name: 'Clear' }) => { try { checks.checkExpect({ expect, ...aim }); } catch (e) { return e.code; } };
  const [relations, to] = [['leftOf'], { name: 'Add' }];
  for (const good of [undefined, { path: 'count', value: null }, { relations, to }, { relations, to: { inModal: true } }, { relations, to: { selector: 'b', nth: 2 } }]) assert.equal(code(good), undefined, JSON.stringify(good));
  for (const bad of [{}, { path: 'count' }, { value: 1 }, { relations }, { to }, { relations, to, path: 'count' }, { relations, to, value: 1 }, { relations, to: { role: 'img' } }, { relations, to: { selector: 'b', text: 'x' } }]) assert.equal(code(bad), 'BAD_ARGS', JSON.stringify(bad));
  for (const empty of [{}, { selector: '' }, { inModal: false }]) assert.throws(() => checks.checkExpect({ expect: { relations, to: empty }, name: 'Clear', lwcApiName: 'card' }), { code: 'BAD_ARGS', message: /expect\.to names no element/ }, JSON.stringify(empty));
  for (const inside of [{ frame: 'iframe' }, { frame: 'iframe', inModal: true }]) assert.throws(() => checks.checkExpect({ expect: { relations, to: inside }, name: 'Clear' }), { code: 'BAD_ARGS', message: /expect\.to gives a frame and no element in it.* its selector in place of frame/ }, JSON.stringify(inside));
  for (const inside of [{ frame: 'iframe' }, { frame: 'iframe', lwcApiName: 'card' }]) assert.throws(() => checks.checkExpect({ expect: { relations, to }, ...inside }), { code: 'BAD_ARGS', message: /the call gives a frame and no element in it/ }, JSON.stringify(inside));
  const nothing = { code: 'BAD_ARGS', message: /the call names no element/ };
  for (const expect of [undefined, { path: 'count', value: 1 }, { relations, to }]) {
    for (const aim of [{}, { role: 'img' }, { inModal: false }, { selector: '', lwcApiName: 'card' }]) assert.throws(() => checks.checkExpect({ expect, ...aim }), nothing, JSON.stringify([expect, aim]));
    for (const aim of [{ inModal: true }, { lwcApiName: 'card' }, ...(expect?.relations ? [] : [{ frame: 'iframe' }])]) assert.doesNotThrow(() => checks.checkExpect({ expect, ...aim }), JSON.stringify([expect, aim]));
  }
  assert.throws(() => checks.checkExpect({ expect: { relations, to: { selector: '', lwcApiName: 'card' } }, name: 'Clear' }), { code: 'BAD_ARGS', message: /expect\.to names no element/ }, 'an empty selector beside a place');
  const offers = (args) => { try { checks.checkExpect(args); } catch (e) { return e.message.match(/or a component.*/)?.[0]; } };
  const [withIframe, without] = ['or a component, modal or iframe to measure', 'or a component or modal to measure'];
  assert.deepEqual([{}, { expect: { path: 'count', value: 1 } }, { expect: { relations, to } }, { name: 'Clear', expect: { relations, to: {} } }, { name: 'Clear', expect: { to: {} } }].map(offers), [withIframe, withIframe, without, without, without], 'an iframe alone is offered only where it is taken');
  for (const one of [{ name: '' }, { lwcApiName: 'card', inModal: true }, { frame: 'iframe', name: 'In' }, { selector: 'iframe' }]) assert.equal(code({ relations, to: one }), undefined, JSON.stringify(one));
  assert.throws(() => checks.checkExpect({ expect: { relations, to: { name: 'Add', lwcApiName: 'card' } }, name: 'Clear' }), { code: 'BAD_ARGS', message: /the component card and the call gives no recordId/ });
  assert.equal(code({ relations, to: { lwcApiName: 'card' } }, { name: 'Clear', recordId: '{{step0.recordId}}' }), undefined, 'a record that an earlier step gives');
  assert.equal(code({ relations, to }, { lwcApiName: 'card', role: 'img' }), 'BAD_ARGS', 'a role alone is no aim');
  assert.equal(code({ relations, to }, { lwcApiName: 'card' }), undefined, 'the component itself');
});

test('a selector with a name, role, text, row or column is refused, whatever the expect', () => {
  const given = (aim, expect) => { try { checks.checkExpect({ selector: 'td', ...aim, expect }); } catch (e) { return e.code; } };
  const forms = [undefined, { path: 'count', value: 1 }, { relations: ['leftOf'], to: { name: 'Add' } }];
  for (const key of ['name', 'role', 'text', 'row', 'column']) assert.deepEqual(forms.map((f) => given({ [key]: 'x' }, f)), ['BAD_ARGS', 'BAD_ARGS', 'BAD_ARGS'], key);
  const said = (args) => { try { checks.checkExpect(args); } catch (e) { return e.message; } };
  assert.match(said({ selector: 'td', row: 'Ada', column: 'Name' }), /the call gives a selector and row, column, .* give the selector alone, or leave it out$/, 'nth picks none here');
  assert.match(said({ selector: 'td', role: 'cell', expect: forms[2] }), /the call gives a selector and role, .* with nth for one match/);
  assert.match(said({ name: 'Clear', expect: { ...forms[2], to: { selector: 'b', text: 'x' } } }), /expect\.to gives a selector and text, .* with nth for one match/);
});

test('nth beside a selector is refused unless the call has relations, and the message says where that match is', () => {
  const given = (expect, nth = 2) => () => checks.checkExpect({ selector: 'td', nth, expect });
  for (const expect of [undefined, { path: 'elements.0.rect.width', value: 50 }]) assert.throws(given(expect), { code: 'BAD_ARGS', message: /read match 2 at elements\.1 in expect\.path/ }, JSON.stringify(expect));
  assert.doesNotThrow(given({ relations: ['leftOf'], to: { name: 'Add' } }));
  assert.throws(given(undefined, 50), { code: 'BAD_ARGS', message: /read match 50 at elements\.49 / }, 'the last one read');
  assert.throws(given(undefined, 51), { code: 'BAD_ARGS', message: /only the first 50 are read, so narrow the selector to reach match 51\. / });
});

test('a relation is recorded with both boxes, and its key holds the relations and to', async () => {
  const args = (relations, to, more) => ({ name: 'Clear', expect: { relations, to, ...more } });
  const box = rect(0, 100, 50, 40);
  const out = { count: 1, elements: [{ rect: box }], to: TO };
  const miss = fail('MEASURE_MISMATCH', { actual: { box, to: TO.rect } });
  assert.deepEqual(checks.map('sf_measure', args(['sameRow', 'leftOf'], { name: 'Add' }), out),
    { tool: 'sf_measure', oracle: 'layout', target: { name: 'Clear', to: { name: 'Add' }, tolerance: 1 }, expected: ['leftOf', 'sameRow'], actual: { box, to: TO.rect }, pass: true });
  const verdict = (then) => {
    const led = checks.ledger(new Map(), 'a');
    checks.begin(led, 'Beside');
    led.checks.push(checks.map('sf_measure', args(['leftOf', 'sameRow'], { name: 'Add' }), null, miss), checks.map('sf_measure', then, out));
    return checks.finish(led, 'Beside', 'PASS').verdict;
  };
  assert.equal(verdict(args(['sameRow', 'leftOf'], { name: 'Add' }, { tolerance: 1 })), 'PASS', 'the same check, tried again');
  assert.equal(verdict(args(['leftOf', 'sameRow', 'leftOf'], { name: 'Add' })), 'PASS', 'a relation named twice is the same check');
  assert.equal(verdict(args(['leftOf', 'sameRow'], { name: 'Save' })), 'FAIL', 'another element');
  assert.equal(verdict(args(['leftOf'], { name: 'Add' })), 'FAIL', 'fewer relations');
  assert.equal(verdict(args(['leftOf', 'sameRow'], { name: 'Add' }, { tolerance: 9 })), 'FAIL', 'a wider tolerance');
  // A look at the element first does not make the relation a copied value.
  const ledgers = new Map();
  const led = checks.ledger(ledgers, 's1');
  const call = checks.recorded(ledgers, () => 's1', 'sf_measure', async () => out);
  await call({ name: 'Clear' }, {});
  await call(args(['leftOf'], { name: 'Add' }), {});
  assert.deepEqual([led.readings.length, led.checks.length, led.checks[0].weak], [1, 1, undefined]);
});

test('at reads a dotted path and gives undefined where nothing is', () => {
  assert.equal(checks.at({ a: [{ b: 7 }] }, 'a.0.b'), 7);
  assert.equal(checks.at({ a: null }, 'a.0.b'), undefined);
  assert.deepEqual(checks.LAYOUT, ['sf_measure', 'sf_on_top']);
});

// Access checks: a row is one answer of verify, with the check that asked it.
const REQ = 'Reps can edit the amount';
const REP = { profile: 'Rep', permissionSets: ['B', 'ns__A'], session: ['S'] }; // ns is the project's own namespace
const asked = (more) => ({ id: 'edit', kind: 'grants', requirement: REQ, persona: { profile: 'Rep', permissionSets: ['B', 'A'] }, expect: { read: true, edit: true }, ...more });
const row = (status, evidence = 'verified', more = {}, name = 'edit Amount') => ({ name, status, evidence, line: `${status} [${evidence}]`, check: asked(more), namespace: 'ns' });
const access = (runs, { kind = 'positive', result = 'PASS', requirement = REQ, personas = [REP] } = {}) => {
  const led = checks.ledger(new Map(), 'default');
  led.kinds.set('A', kind);
  led.plan = { A: { requirement } };
  for (const rows of runs) checks.noteAccess(led, rows);
  checks.begin(led, 'A');
  const { verdict, overruled, access: failed, accessWarning } = checks.finish(led, 'A', result, personas);
  return { verdict, overruled, failed, accessWarning, left: checks.drain(led)?.access };
};
const stands = { verdict: 'PASS', overruled: undefined, failed: undefined, accessWarning: undefined, left: undefined };
const F = ['fail [verified]'];
const denied = { ...stands, verdict: 'FAIL', overruled: true, failed: F };
const warned = { ...stands, accessWarning: F };
const OTHER = { profile: 'Support', permissionSets: ['A', 'B'] };

test('a verified access fail makes a PASS on its requirement a FAIL, a negative scenario\'s too', () => {
  assert.deepEqual(access([[row('fail')]]), denied);
  assert.deepEqual(access([[row('fail')]], { kind: 'negative' }), denied);
  assert.deepEqual(access([[row('fail')]], { requirement: ` "reps can  edit\nthe Amount." ` }), denied, 'case, spaces, quotes and a full stop are no difference');
  assert.deepEqual(access([[row('pass')]]), stands, 'control: a pass changes nothing');
  assert.deepEqual(access([[row('fail')]], { result: 'FAIL' }), { ...denied, overruled: undefined }, 'a FAIL shows its line too');
  assert.deepEqual(access([[row('error')]]), stands, 'an ERROR is no answer');
  assert.deepEqual(access([[row('fail', 'predicted')]]), { ...stands, accessWarning: ['fail [predicted]'] }, 'a predicted one warns');
});

test('an access fail counts for a scenario that ran as its persona, and warns and stays for any other', () => {
  const as = (...personas) => access([[row('fail')]], { personas });
  assert.deepEqual(as(OTHER), { ...warned, left: F });
  assert.deepEqual(as({ profile: 'Rep', permissionSets: ['A'] }), { ...warned, left: F }, 'fewer sets');
  assert.deepEqual(as({ profile: 'Rep', permissionSets: ['A', 'B', 'C'] }), { ...warned, left: F }, 'more sets');
  assert.deepEqual(as({ profile: 'REP', permissionSets: ['a', 'b', 'B'] }), denied, 'case, order and a repeat are no difference');
  assert.deepEqual(as(REP, OTHER), denied, 'it ran as both');
  assert.deepEqual(access([[row('fail')]], { personas: null }), denied, 'nobody could read who');
});

test('a set is one set with the project\'s prefix or without, never with another package\'s; a session-based set is not compared', () => {
  const same = (mine, yours, session) => checks.samePersona({ profile: 'P', permissionSets: mine, session }, { profile: 'P', permissionSets: yours }, 'NS');
  assert.equal(same(['ns__A'], ['A']), true);
  assert.equal(same(['A'], ['NS__a']), true);
  assert.equal(same(['x__A'], ['y__A']), false);
  assert.equal(same(['x__A'], ['A']), false);
  assert.equal(same(['x__A', 'ns__A'], ['A']), false);
  assert.equal(same(['A'], ['A', 'S']), false, 'control');
  assert.equal(same(['A'], ['A', 'S'], ['ns__S']), true);
});

test('a failed access check of another requirement is handed back at the close', () => {
  assert.deepEqual(access([[row('fail')]], { requirement: 'Reps can read the amount' }), { ...stands, left: F });
  assert.deepEqual(access([[row('fail', 'verified', { requirement: undefined })]]), { ...stands, left: F }, 'a check that names none');
});

test('a fail that no scenario had yet is handed back at the close: one that became verified, or that reads something else', () => {
  const led = checks.ledger(new Map(), 'default');
  led.plan = { A: { requirement: REQ } };
  const end = () => { checks.begin(led, 'A'); return checks.finish(led, 'A', 'PASS', [REP]).verdict; };
  checks.noteAccess(led, [row('fail', 'predicted')]);
  assert.equal(end(), 'PASS');
  assert.equal(checks.drain(led), undefined, 'control: the scenario had it as a warning');
  checks.noteAccess(led, [row('fail')]);
  assert.deepEqual(checks.drain(led).access, F);
  assert.equal(end(), 'FAIL');
  checks.noteAccess(led, [row('fail')]);
  assert.equal(checks.drain(led), undefined, 'the same fail again is not a new one');
  checks.noteAccess(led, [{ ...row('fail'), name: 'edit Total', line: 'total' }]);
  assert.deepEqual(checks.drain(led).access, ['total']);
});

test('only a verified pass of the same access answer clears its fail', () => {
  const after = (...a) => access([[row('fail')], [row(...a)]]);
  assert.deepEqual(after('pass'), stands);
  assert.deepEqual(after('pass', 'verified', { persona: { profile: 'rep', permissionSets: ['ns__a', 'B', 'b'] } }), stands, 'the persona written another way');
  assert.deepEqual(after('pass', 'verified', { expect: { edit: true, read: true } }), stands, 'the order of the keys of expect');
  assert.deepEqual(after('pass', 'verified', { timeoutMs: 9, covers: ['x'], handoff: 'me', members: ['m'], mutes: ['s'], profileName: 'Admin', keys: [], selects: [] }), stands, 'keys that are not what it asks');
  assert.deepEqual(after('pass', 'verified', { object: 'Account' }), warned, 'the same line about another object: a warning is left');
  const twice = access([[row('fail')], [row('pass', 'verified', { object: 'Account' })], [row('pass', 'verified', { object: 'Account' })]]);
  assert.deepEqual(twice, warned, 'also when that check runs again');
  assert.deepEqual(access([[row('fail')], [row('handoff', undefined)], [row('fail')]]), denied, 'a new fail decides again');
  assert.deepEqual(access([[row('fail', 'predicted')], [row('pass', 'predicted', {}, 'F data')]]), stands, 'a predicted fail whose line is gone from a clean check');
  assert.deepEqual(access([[row('fail', 'predicted')], [row('pass', 'predicted', { object: 'Account' }, 'F data')]]), { ...stands, accessWarning: ['fail [predicted]'] }, 'but not from a check of something else');
  assert.deepEqual(after('pass', 'verified', {}, 'edit Total'), warned, 'it asks about another field: a warning is left');
  assert.deepEqual(after('handoff', undefined), warned, 'only the page can answer now');
  assert.deepEqual(access([[row('fail', 'predicted')], [row('pass', 'predicted')]]), stands, 'a predicted fail by a predicted pass');
  for (const [why, ...a] of [['a predicted pass', 'pass', 'predicted'], ['a predicted fail', 'fail', 'predicted'], ['an error', 'error'], ['another field, predicted', 'pass', 'predicted', {}, 'edit Total'], ['another field, no answer', 'error', undefined, {}, 'edit Total'],
    ['another id', 'pass', 'verified', { id: 'other' }], ['another kind', 'pass', 'verified', { kind: 'recordAccess' }], ['another persona', 'pass', 'verified', { persona: OTHER }],
    ['the expectation turned round', 'pass', 'verified', { expect: { read: true, edit: false } }], ['another requirement', 'pass', 'verified', { requirement: 'Reps can read' }]]) assert.deepEqual(after(...a), denied, why);
  const cased = (saves, status) => [row(status, 'verified', { expect: undefined, cases: [{ name: 'a', expect: { saves } }] })];
  assert.equal(access([cased(true, 'fail'), cased(true, 'pass')]).verdict, 'PASS');
  assert.equal(access([cased(true, 'fail'), cased(false, 'pass')]).verdict, 'FAIL', 'the expectation of a case was turned round');
  const saves = (status, fields, others = []) => [row(status, 'verified', { expect: undefined, cases: [{ name: 'saves', fields, expect: { saves: true } }, ...others] }, 'saves')];
  assert.deepEqual(access([saves('fail', { A: 1 }), saves('pass', { A: 1 })]), stands);
  assert.deepEqual(access([saves('fail', { A: 1 }), saves('pass', { B: 1 })]), warned, 'the case saves other fields now');
});

test('each answer of an access check is kept on its own', () => {
  const screens = row('handoff', undefined, {}, 'F screens');
  assert.deepEqual(access([[row('fail')], [row('pass'), screens]]), stands, 'a line for the browser beside the pass is no doubt');
  assert.deepEqual(access([[row('fail')], [row('pass', 'predicted'), screens]]), denied, 'nor does it make a predicted pass a proof');
  const read = (status) => ({ ...row(status, 'verified', {}, 'read Amount'), line: `read ${status}` });
  assert.deepEqual(access([[row('fail'), read('fail')], [row('fail'), read('pass')]]), denied);
  assert.deepEqual(access([[row('fail'), read('pass')], [row('pass'), read('fail')]]), { ...denied, failed: ['read fail'] });
  assert.deepEqual(access([[row('fail')], [read('pass'), row('error', undefined, {}, 'x')]]), denied, 'a run with an error settles nothing it does not name');
});
