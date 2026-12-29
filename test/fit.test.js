'use strict';

// What the model is shown of a large read: cut to a size, with every cut said, while the server keeps the whole answer.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { connectClient } = require('./helpers');
const { fit, answer, evidence, calls, checked, size, READ_CHARS } = require('../src/fit');
const { afford } = require('../src/combinations');

const rows = (n, chars = 100) => ({ totalSize: n, done: true, records: Array.from({ length: n }, (_, i) => ({ Id: `001${i}`, Note__c: 'n'.repeat(chars) })) });
const fields = (n, chars) => Array.from({ length: n }, (_, i) => ({ name: `F${i}__c`, about: 'a'.repeat(chars) }));
const byName = (list) => Object.fromEntries(list.map((f) => [f.name, f]));
const NOTE = 700; // what a cut says of itself, beside the names it lists

test('an answer that fits comes back as it is, with no cut', () => {
  const small = rows(5);
  assert.equal(answer(small), small);
  assert.deepEqual(fit(small), { value: small, cuts: [] });
  const edge = 'x'.repeat(READ_CHARS - 2); // its quotes take it to the limit
  assert.deepEqual([fit(edge).cuts.length, fit(`${edge}x`).cuts.length], [0, 1]);
});

test('no shape of answer passes the limit, whatever is large in it', () => {
  const nulls = Object.fromEntries([['Id', '001'], ...Array.from({ length: 500 }, (_, i) => [`Field_${i}__c`, i % 9 ? null : 'v'.repeat(30)])]);
  const shapes = { rows: rows(3000), wide: rows(5, 40_000), describe: { name: 'X', fields: fields(800, 200) }, info: { apiName: 'X', fields: byName(fields(800, 300)) }, nulls,
    keys: Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`${'K'.repeat(50)}${i}`, 'v'.repeat(200)])), many: byName(fields(60, 9000)),
    text: { Body: 'x'.repeat(200_000) }, escapes: { Body: '"\n'.repeat(100_000) }, nested: { a: { b: { c: rows(900) } } }, list: { result: Array.from({ length: 5000 }, (_, i) => i) } };
  for (const [name, shape] of Object.entries(shapes)) {
    const out = answer(shape);
    assert.equal(Object.keys(out)[0], 'cut', name);
    assert.match(out.cut.next, /can still exist/);
    assert.ok(size(out) <= READ_CHARS + NOTE, `${name}: ${size(out)} characters`);
    assert.ok(size(out) > READ_CHARS / 3, `${name} leaves the room unused: ${size(out)} characters`);
  }
});

test('a long list keeps whole items and its count, and the cut says how many there are', () => {
  const out = answer(rows(500));
  assert.equal(out.totalSize, 500);
  assert.ok(out.records.length > 40 && out.records.every((r) => r.Note__c.length === 100), 'whole records only');
  assert.deepEqual(out.cut.parts, [{ at: 'records', shown: out.records.length, of: 500, unit: 'items' }]);
  for (let chars = 300; chars < 1900; chars += 50) assert.ok(answer(rows(60, chars)).records.every((x) => x.Note__c.length === chars), `no fragment of a ${chars}-character row at the end`);
});

test('what is left out of a described list or a wide object is named, and past the room for names counted', () => {
  const all = fields(120, 300).map((f) => f.name);
  for (const shape of [{ name: 'X', fields: fields(120, 300) }, { name: 'X', fields: byName(fields(120, 300)) }]) {
    const out = answer(shape);
    const { shown, of, leftOut, notNamed } = out.cut.parts[0];
    const kept = Array.isArray(out.fields) ? out.fields.map((f) => f.name) : Object.keys(out.fields);
    assert.deepEqual([shown, of, notNamed], [kept.length, 120, undefined]);
    assert.ok(kept.length > 5 && Object.values(out.fields).every((f) => f.about.length === 300), 'whole fields only');
    assert.deepEqual([...kept, ...leftOut.split(', ')], all);
  }
  const part = answer({ name: 'X', fields: fields(2000, 50) }).cut.parts[0];
  assert.equal(part.shown + part.leftOut.split(', ').length + part.notNamed, 2000, 'every field is shown, named or counted');
});

test('room set aside for names goes back to the values when the names do not need it', () => {
  const wide = answer({ Body: 'x'.repeat(20_000), ...Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`F${i}`, 'v'.repeat(70)])) });
  assert.ok(size(wide) > 7500, `an object: ${size(wide)} characters`);
  const list = answer({ name: 'X', fields: fields(120, 300) });
  assert.ok(size(list) > 7500, `a list: ${size(list)} characters`);
});

// A describe has some 45 flags beside its fields, and a record its columns beside one long text or a subquery's rows.
test('one large value among many small ones takes the room they leave', () => {
  const flags = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`flag${i}`, i % 2 === 0]));
  const described = answer({ ...flags(43), fields: fields(300, 200), childRelationships: Array.from({ length: 200 }, (_, i) => ({ childSObject: `C${i}`, field: 'x'.repeat(60) })) });
  assert.equal(Object.keys(described).length, 46, 'every key');
  assert.ok(described.fields.length > 5 && described.childRelationships.length > 5, `${described.fields.length} fields`);
  assert.match(described.cut.parts.find((p) => p.at === 'fields').leftOut, /^F\d+__c, F/);
  const record = answer({ records: [{ Id: '001', ...flags(41), Contacts: { totalSize: 900, records: rows(900).records } }] });
  assert.ok(record.records[0].Contacts.records.length > 30, 'the child rows');
  const long = answer({ ...flags(45), Description: 'd'.repeat(9000) });
  assert.ok(long.Description.length > 5000, `${long.Description.length} characters of the text`);
  // Too many large ones for a part each: whole ones first, the rest by name.
  const wide = answer(byName(fields(60, 3000)));
  assert.equal(wide.F0__c.about.length, 3000);
  assert.match(wide.cut.parts.find((p) => p.unit === 'values').leftOut, /F59__c/);
});

test('a text is called cut only when some of it is, and by its own length', () => {
  const whole = `${'"'.repeat(3900)}${'x'.repeat(100)}`; // 4,000 characters, 7,900 as JSON
  assert.deepEqual(answer({ Body: whole }), { Body: whole });
  const body = '"'.repeat(7000);
  const out = answer({ Body: body });
  const { shown, of } = out.cut.parts[0];
  assert.deepEqual([of, out.Body], [7000, `${body.slice(0, shown)}…`]);
  assert.ok(shown < 7000);
});

test('one large value is shown in part, with small ones beside it whole and later rows still shown', () => {
  const { value, cuts } = fit({ body: 'x'.repeat(2_000_000), id: '001', n: 0, none: null });
  assert.deepEqual([value.id, value.n, value.none], ['001', 0, null]);
  assert.deepEqual(cuts, [{ at: 'body', shown: value.body.length - 1, of: 2_000_000, unit: 'characters' }]);
  const uneven = answer({ records: [{ Body: 'a' }, { Body: 'b'.repeat(9000) }, { Body: 'c' }] });
  assert.deepEqual([uneven.records.length, uneven.records[2]], [3, { Body: 'c' }]);
  assert.equal(uneven.cut.parts[0].at, 'records.1.Body');
  const outer = fit({ records: Array.from({ length: 9 }, () => ({ body: 'x'.repeat(20_000) })) }).cuts;
  assert.equal(outer[0].at, 'records', 'the outer cut is listed first');
  assert.equal(answer({ a: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, 'x'.repeat(5000)])) }).cut.moreParts, 4, 'cuts past the first five are counted');
});

test('a query row is shown without the attributes its Id already says, and keeps them where they say more', () => {
  const attributes = { type: 'Contact', url: '/services/data/v60.0/sobjects/Contact/003A' };
  const parent = { attributes: { type: 'Account', url: '/x/001A' }, Name: 'Acme' };
  const out = answer({ totalSize: 3, records: [{ attributes, Id: '003A', Account: parent }, { attributes, Name: 'No Id' }, { attributes: { type: 'AggregateResult' }, expr0: 4 }] });
  assert.deepEqual(out, { totalSize: 3, records: [{ Id: '003A', Account: parent }, { attributes, Name: 'No Id' }, { expr0: 4 }] });
  // A UI API answer or a record field of that name is not a query row.
  const other = { records: [{ id: '1', attributes: { label: 'x' } }] };
  assert.equal(answer(other), other);
});

test('the child rows of a subquery lose their attributes too', () => {
  const child = (i) => ({ attributes: { type: 'Contact', url: `/c/${i}` }, Id: `003${i}` });
  const out = answer({ records: [{ attributes: { type: 'Account', url: '/a' }, Id: '001', Contacts: { totalSize: 2, done: true, records: [child(1), child(2)] } }] });
  assert.deepEqual(out, { records: [{ Id: '001', Contacts: { totalSize: 2, done: true, records: [{ Id: '0031' }, { Id: '0032' }] } }] });
});

test('sf_apex lists every call, gives a failed one its message, and reads one call whole', () => {
  const ok = (i) => ({ classname: 'Ctl', method: `m${i}`, state: 'SUCCESS', ms: 1, params: { note: 'p'.repeat(300) }, returnValue: `"${'r'.repeat(300)}"` });
  const message = `Insert failed: ${'M'.repeat(300)}`;
  const failed = { classname: 'Ctl', method: 'save', state: 'ERROR', ms: 1, params: { id: 1 }, returnValue: 'null', error: [{ message, stackTrace: 's'.repeat(400) }] };
  const all = [...Array.from({ length: 29 }, (_, i) => ok(i)), failed];
  const out = calls({ calls: all });
  assert.deepEqual(out.calls.map((c) => c.method), all.map((c) => c.method), 'in their order');
  assert.equal(out.calls[29].error[0].message, message);
  assert.match(out.calls[0].cut.join(), /returnValue: \d+ of 302 characters|params/);
  assert.match(out.cut.next, /read again with call/);
  const big = { ...failed, params: { body: 'p'.repeat(20_000) }, error: [{ message: 'E'.repeat(20_000) }] };
  const cut = calls({ calls: [big, ...all] }).calls[0];
  assert.ok(cut.error[0].message.length < 20_000 && cut.cut.some((c) => /^error\.0\.message: \d+ of 20000/.test(c)), 'a long error is cut, and says so');
  const alone = { ...ok(3), returnValue: 'r'.repeat(5000), params: { body: 'p'.repeat(2000) } };
  assert.deepEqual(calls({ calls: [alone] }, true), { calls: [alone] }, 'one call has the whole room');
  assert.ok(size(calls({ calls: [{ ...alone, returnValue: 'r'.repeat(50_000), params: { body: 'p'.repeat(50_000) } }] }, true)) < READ_CHARS + NOTE);
  assert.ok(size(calls({ calls: Array.from({ length: 200 }, (_, i) => ok(i)) })) < 200 * 200, 'about 200 characters a call at the most');
  // With no room left for a part, a call still names what it sent and got.
  assert.match(calls({ calls: Array.from({ length: 200 }, (_, i) => ok(i)) }).calls[0].cut[0], /left out .*params/);
});

test('each Apex call names a cut once, and every failed call keeps a part of its message', () => {
  const run = (n, extra) => calls({ calls: Array.from({ length: n }, (_, i) => ({ classname: 'Ctl', method: `m${i}`, state: 'SUCCESS', ms: 1, params: { p: 'p'.repeat(500) }, returnValue: 'r'.repeat(5000), ...extra })) }).calls;
  for (const n of [1, 5, 12, 20, 40]) for (const c of run(n)) {
    const told = c.cut.filter((x) => x.startsWith('returnValue'));
    if (!c.returnValue) assert.match(c.cut.join(), /left out .*returnValue/);
    assert.equal(told.length, c.returnValue ? 1 : 0, `${n} calls: ${c.cut.join(' | ')}`);
    if (c.returnValue) assert.equal(told[0], `returnValue: ${c.returnValue.length - 1} of 5000 characters`);
  }
  for (const c of run(10, { state: 'ERROR', returnValue: 'null', error: [{ message: `Why${'M'.repeat(3000)}` }] })) assert.match(c.error[0].message, /^WhyM{60}/);
  const wide = run(1, { params: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`p${i}`, 'x'.repeat(3000)])) })[0];
  assert.deepEqual([wide.cut.length, wide.cut[5]], [6, 'and 5 more']);
});

test('many failed calls still show why, as many as there is room for, and never an empty error', () => {
  const failed = (chars, extra = {}) => ({ classname: 'Ctl', method: 'save', state: 'ERROR', ms: 1, params: { p: 'p'.repeat(500) }, returnValue: 'null', error: [{ message: `Why${'M'.repeat(chars)}`, ...extra }] });
  const said = (list) => calls({ calls: list }).calls.filter((c) => /^Why/.test(c.error?.[0]?.message)).length;
  for (const [n, chars, least] of [[18, 300, 14], [24, 300, 14], [40, 300, 14], [60, 150, 14]]) {
    const list = Array.from({ length: n }, () => failed(chars));
    assert.ok(said(list) >= least, `${n} failed calls: ${said(list)} messages`);
    for (const c of calls({ calls: list }).calls) { assert.notDeepEqual(c.error, []); if (!c.error) assert.match(c.cut.join(), /left out error/); }
  }
  // The message comes before the stack trace, and what does not fit is named.
  const both = calls({ calls: Array.from({ length: 20 }, () => failed(150, { stackTrace: 's'.repeat(900) })) }).calls[0];
  assert.equal(both.error[0].message.length, 153);
  assert.match(both.cut.join(), /error\.0\.stackTrace: \d+ of 900|left out stackTrace/);
  const two = calls({ calls: [{ ...failed(100), error: [{ message: 'Why' }, { message: 'x'.repeat(9000) }] }] }, true).calls[0];
  assert.deepEqual([two.error, two.cut.includes('error: 1 of 2 items')], [[{ message: 'Why' }], true]);
  const long = calls({ calls: [{ ...failed(9000), error: [{ message: 'M'.repeat(9000), stackTrace: 's'.repeat(200) }] }] }, true).calls[0];
  assert.ok(long.cut.includes('error.0: 1 of 2 values, left out stackTrace'), long.cut.join(' | '));
  const coded = Array.from({ length: 20 }, () => ({ ...failed(1), error: [{ code: 'c'.repeat(300) }, { code: 'd'.repeat(300) }] }));
  for (const c of calls({ calls: coded }).calls) { assert.notDeepEqual(c.error, [], 'an error with no message'); if (!c.error) assert.match(c.cut.join(), /left out error/); }
  const text = calls({ calls: [{ classname: '?', method: '?', state: 'UNPARSED', error: 'e'.repeat(9000) }] }, true).calls[0];
  assert.match(text.error, /^e{60}/);
});

test('a failed call takes from first but not all of it, and a long one takes what the short ones leave', () => {
  const ok = (i, chars) => ({ classname: 'Ctl', method: `m${i}`, state: 'SUCCESS', ms: 1, params: { p: 'p'.repeat(chars) }, returnValue: 'null' });
  const failed = { ...ok('f', 1500), state: 'ERROR', error: [{ message: 'M'.repeat(1500) }] };
  const beside = calls({ calls: [...Array.from({ length: 20 }, (_, i) => ok(i, 900)), failed] }).calls;
  assert.equal(beside[20].error[0].message.length, 1500, 'more than an even share');
  const huge = calls({ calls: [{ ...failed, params: { p: 'p'.repeat(20_000) } }, ...Array.from({ length: 9 }, (_, i) => ok(i, 400))] }).calls;
  assert.ok(huge.slice(1).every((c) => c.params.p.length === 400 && !c.cut), 'the others keep theirs');
  const mixed = calls({ calls: [...Array.from({ length: 6 }, (_, i) => ok(i, 5000)), ...Array.from({ length: 6 }, (_, i) => ok(i + 6, 100))] }).calls;
  assert.ok(mixed.slice(6).every((c) => c.params.p.length === 100), 'the short ones are whole');
  assert.ok(mixed.slice(0, 6).every((c) => c.params.p.length > 800), `${mixed.map((c) => c.params.p.length)}`);
});

test('a list of calls that fits is as it was, but for a return value past its limit', () => {
  const ok = (chars, i) => ({ classname: 'Ctl', method: `m${i}`, state: 'SUCCESS', ms: 1, params: {}, returnValue: 'r'.repeat(chars) });
  for (const [n, chars] of [[20, 250], [40, 80]]) {
    const all = { calls: Array.from({ length: n }, (_, i) => ok(chars, i)) };
    assert.deepEqual(calls(all), all, `${n} calls`);
  }
  const uneven = { calls: [{ ...ok(0, 0), state: 'ERROR', params: { p: 'p'.repeat(5000) } }, ok(200, 1)] };
  assert.deepEqual(calls(uneven), uneven, 'a failed call takes all it needs when nothing else needs the room');
  const [long] = calls({ calls: [ok(400, 0)] }).calls;
  assert.deepEqual(long.cut, [`returnValue: ${long.returnValue.length - 1} of 400 characters`]);
  // Past the limit, a return value takes what its call did not use of its share.
  const past = calls({ calls: Array.from({ length: 30 }, (_, i) => ok(280, i)) }).calls;
  assert.ok(past.every((c) => c.returnValue.length > 120), `${past.map((c) => c.returnValue?.length)}`);
});

test('a check that compared a large value shows a part of it', () => {
  const small = { tool: 'sf_api', expected: 1, actual: 2, pass: false };
  const out = checked({ ok: true, checks: [small, { ...small, actual: rows(3000).records }] });
  assert.equal(out.checks[0], small);
  assert.deepEqual([out.checks[1].cut.parts[0].at, out.checks[1].cut.parts[0].of, out.checks[1].expected], ['actual', 3000, 1]);
  assert.ok(size(out) < 2000, `${size(out)} characters`);
  // What it found can be query rows, whose attributes say nothing their Id does not.
  const row = (i) => ({ attributes: { type: 'Account', url: `/a/${i}` }, Id: `001${i}` });
  const thirty = checked({ checks: [{ ...small, actual: Array.from({ length: 30 }, (_, i) => row(i)) }] }).checks[0];
  assert.deepEqual([thirty.actual.length, thirty.actual[1], thirty.cut], [30, { Id: '0011' }, undefined], 'all 30 fit without them');
  const ev = { path: 'records', expected: 'x', actual: Array.from({ length: 200 }, (_, i) => row(i)) };
  assert.deepEqual(evidence(ev), { ...ev, actual: ev.actual.map(({ Id }) => ({ Id })) }, 'all 200 rows fit without them');
  assert.deepEqual(evidence({ why: 'x' }), { why: 'x' });
  const none = { ok: true };
  assert.equal(checked(none), none);
});

test('a filter that finds too much keeps the entry whose id it names whole, and what another is picked by', () => {
  const entry = (id, chars, needs = ['probeId']) => ({ id, component: 'c', container: 'x', task: `task ${id}`, needs, status: 'tested', interaction: 'i', route: [{ tool: 'sf_fill', args: { value: 'v'.repeat(chars) } }] });
  const placeholders = { probeId: 'a probe', other: 'not used' };
  const few = { combinations: [entry('c@x', 100), entry('c@y', 100)], placeholders };
  assert.deepEqual(afford(few, 'c'), few);
  const single = { combinations: [entry('c@x', 20_000)], placeholders };
  assert.deepEqual(afford(single, 'c'), single, 'a single match is whole at any size');
  const many = Array.from({ length: 10 }, (_, i) => entry(`c@x${i}`, 2000));
  const out = afford({ combinations: many, placeholders }, 'C@X3');
  assert.deepEqual([out.combinations[0], out.combinations.length, out.cut.routes], [many[3], 10, 10], 'an id in another case is the same id');
  assert.deepEqual(out.combinations[1], { id: 'c@x0', task: 'task c@x0', needs: ['probeId'], status: 'tested' });
  assert.match(out.cut.next, /c@x3 is\./);
  assert.deepEqual(out.placeholders, { probeId: 'a probe' });
  const crowd = afford({ combinations: Array.from({ length: 200 }, (_, i) => entry(`c@x${i}`, 100)), placeholders }, 'c');
  assert.deepEqual([crowd.combinations, crowd.components.c.in.length], [[], 200], 'past that, the index names each id');
  const parts = afford({ combinations: Array.from({ length: 400 }, (_, i) => ({ ...entry(`c${i % 90}@place-${i}`, 100), interaction: `does ${'d'.repeat(200)}` })), placeholders }, 'c');
  assert.deepEqual(parts.components.c89, ['place-89', 'place-179', 'place-269', 'place-359'], 'and then only the two halves of each id');
  assert.ok(size(parts) < READ_CHARS + NOTE, `${size(parts)} characters`);
  const near = afford({ combinations: [entry('c@x', 3700), entry('c@y', 3700)], placeholders: { probeId: 'a'.repeat(900) } }, 'c');
  assert.ok(near.cut, 'the placeholders count too');
  const named = afford({ combinations: [entry('c@x', 3500), entry('c@y', 3500)], placeholders: { probeId: 'a probe', other: 'a'.repeat(2000) } }, 'c');
  assert.deepEqual([named.cut, named.combinations.length, named.placeholders], [undefined, 2, { probeId: 'a probe' }], 'one that no route needs does not count, and is left out');
  const heavy = afford({ combinations: Array.from({ length: 60 }, (_, i) => entry(`c@x${i}`, 300)), placeholders: { probeId: 'a'.repeat(6000) } }, 'c');
  assert.deepEqual([heavy.combinations, heavy.components.c.in.length], [[], 60], 'one that is needed counts beside the short entries too');
  // sf_save_route takes any text as an id.
  const long = (id) => ({ ...entry(id, 100), interaction: `does ${id} ${'d'.repeat(200)}` });
  const odd = afford({ combinations: [...Array.from({ length: 100 }, (_, i) => long(`plain-${i}`)), long('btn@modal (small)'), long('btn@modal (large)'), long('a@b@c')], placeholders }, 'x');
  assert.deepEqual([odd.components['plain-1'], odd.components.btn, odd.components.a], [[], ['modal (small)', 'modal (large)'], ['b@c']]);
  const own = afford({ combinations: Array.from({ length: 900 }, (_, i) => entry(`scenario-${i}@scenario`, 100)), placeholders }, 'scenario');
  assert.ok(size(own) < READ_CHARS + NOTE && own.cut.parts.length, `${size(own)} characters`);
});

async function serve(t, env = {}) {
  const client = new Client({ name: 'sf-fit', version: '0' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-fit-'));
  await connectClient(t, client, new StdioClientTransport({ command: process.execPath, args: ['-r', path.join(__dirname, 'stub-server.js'), path.join(__dirname, '..', 'src', 'server.js')], env: { ...process.env, SF_TESTER_IMPROVEMENTS: path.join(dir, 'i.jsonl'), ...env } }));
  const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); return { isError: !!r.isError, text: r.content[0].text, body: JSON.parse(r.content[0].text) }; };
  await call('sf_start', { org: 'stub' });
  return call;
}

test('sf_api shows a cut answer, while expect and a later route step read the whole one', { timeout: 30_000 }, async (t) => {
  const call = await serve(t);
  const read = await call('sf_api', { path: '/rows/300' });
  assert.ok(read.text.length < READ_CHARS + 700, `${read.text.length} characters`);
  assert.equal(read.body.cut.parts[0].of, 300);
  assert.ok(read.body.records.length < 299);
  const last = { path: 'records.299.Id', equals: '001ROW000000299' };
  assert.equal((await call('sf_api', { path: '/rows/300', expect: last })).isError, false, 'a row that is not shown is still checked');
  const route = await call('sf_run_route', { steps: [{ tool: 'sf_api', args: { path: '/rows/300' } }, { tool: 'sf_api', args: { path: '/echo/{{step0.records.299.Id}}' } }] });
  assert.equal(route.body.last.echo, '/echo/001ROW000000299', 'a step reads what is not shown');
  const ended = await call('sf_run_route', { steps: [{ tool: 'sf_api', args: { path: '/rows/300' } }] });
  assert.equal(ended.body.last.cut.parts[0].of, 300, 'a route\'s last result is cut too');
  assert.equal(ended.body.steps.length, 1);
});

test('a failed expect on a large value is cut, alone and as a route step', { timeout: 30_000 }, async (t) => {
  const call = await serve(t);
  const args = { path: '/rows/300', expect: { path: 'records', equals: 'x' } };
  const alone = await call('sf_api', args);
  assert.deepEqual([alone.isError, alone.body.code], [true, 'VALUE_MISMATCH']);
  assert.match(alone.body.message, /…, not "x"$/, 'the message names what was expected');
  assert.equal(alone.body.evidence.cut.parts[0].at, 'actual');
  assert.ok(alone.text.length < READ_CHARS + 1500, `${alone.text.length} characters`);
  const typed = await call('sf_api', { path: '/typed/200', expect: { path: 'records', equals: 'x' } });
  assert.deepEqual([typed.body.evidence.actual.length, typed.body.evidence.cut], [200, undefined], 'the rows it found are shown without their attributes');
  const step = await call('sf_run_route', { steps: [{ tool: 'sf_api', args }] });
  assert.equal(step.body.code, 'ROUTE_STEP_FAILED');
  assert.match(step.body.message, /not "x"$/, 'on one line, so a route step\'s message names it too');
  assert.equal(step.body.evidence.evidence.cut.parts[0].at, 'actual');
  assert.ok(step.text.length < READ_CHARS + 2500, `${step.text.length} characters`);
});

test('sf_apex shows its calls cut, one call whole, and a later step reads the whole return value', { timeout: 30_000 }, async (t) => {
  const stops = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-stops-')), 'stops');
  const call = await serve(t, { STUB_APEX_STOPS: stops, STUB_APEX: JSON.stringify([[2_000_000, 10], ...Array.from({ length: 19 }, () => [50, 5000])]) });
  assert.equal((await call('sf_apex', { action: 'start' })).isError, false);
  const { text, body } = await call('sf_apex', { action: 'read' });
  assert.deepEqual(body.calls.map((c) => c.method), Array.from({ length: 20 }, (_, i) => `m${i}`));
  assert.equal(body.calls[0].params.id, 0);
  assert.ok(text.length < 12_000, `${text.length} characters`);
  const one = await call('sf_apex', { action: 'read', call: 1 });
  assert.deepEqual([one.body.calls.length, one.body.calls[0].returnValue.length, one.body.cut], [1, 5002, undefined]);
  const first = (await call('sf_apex', { action: 'read', call: 0 })).body;
  assert.deepEqual([first.calls[0].method, first.cut], ['m0', undefined], 'the first one too, with no word to read it again');
  const none = await call('sf_apex', { action: 'read', call: 20 });
  assert.deepEqual([none.body.code, none.body.evidence.recorded], ['BAD_ARGS', 20]);
  const route = await call('sf_run_route', { steps: [{ tool: 'sf_apex', args: { action: 'read' } }, { tool: 'sf_api', args: { path: '/echo/{{step0.calls.1.returnValue}}' } }] });
  assert.equal(route.body.last.echo.length, '/echo/'.length + 5002);
  const ended = await call('sf_run_route', { steps: [{ tool: 'sf_apex', args: { action: 'read' } }] });
  assert.ok(ended.body.last.cut && ended.text.length < 12_000, `a route's last result: ${ended.text.length} characters`);
  const stopped = await call('sf_apex', { action: 'stop' });
  assert.match(stopped.body.cut.next, /read again with call/);
  assert.equal(fs.readFileSync(stops, 'utf8'), 'stop\n', 'the page is no longer listened to');
  assert.equal((await call('sf_apex', { action: 'read', call: 1 })).body.calls[0].returnValue.length, 5002, 'as its cut says, also after a stop');
  for (const args of [{ action: 'read' }, { action: 'stop' }, { action: 'stop', call: 1 }]) {
    const late = await call('sf_apex', args);
    assert.deepEqual([late.body.code, /ended at sf_apex stop/.test(late.body.message)], ['NOT_RECORDING', true], `${JSON.stringify(args)}: the calls of an ended recording never look current`);
  }
});

// redact finds a whole token only, so it runs before every cut.
test('no cut leaves the start of a session token', { timeout: 60_000 }, async (t) => {
  const call = await serve(t, { STUB_APEX: JSON.stringify([[-3960, 1], [-7850, 1]]) });
  const start = '00Dstub!'; // the token is 00Dstub!tok-secret
  const clean = (text, what) => assert.ok(!text.includes(start) && text.includes('…'), `${what}: ${text.slice(-400)}`);
  for (let at = 7930; at < 7990; at += 6) clean((await call('sf_api', { path: `/leak-at/${at}` })).text, `an answer, token at ${at}`);
  for (let at = 270; at < 310; at += 4) clean((await call('sf_api', { path: `/leak-at/${at}`, expect: { path: 'body', equals: 'z' } })).text, `a failed expect, token at ${at}`);
  for (let at = 7800; at < 7990; at += 6) clean((await call('sf_api', { path: `/leak-at/${at}`, expect: { path: 'body', equals: 'z' } })).text, `its evidence, token at ${at}`);
  await call('sf_apex', { action: 'start' });
  clean((await call('sf_apex', { action: 'read' })).text, 'the Apex calls');
  clean((await call('sf_apex', { action: 'read', call: 1 })).text, 'one Apex call');
});

test('the record of a failed check on a large value is cut where a scenario ends', { timeout: 30_000 }, async (t) => {
  const call = await serve(t);
  await call('sf_scenario', { plan: [{ title: 'A', kind: 'positive' }], start: 'A' });
  await call('sf_api', { path: '/rows/3000', expect: { path: 'records', equals: 'x' } });
  const end = await call('sf_scenario', { end: 'A', result: 'FAIL', reason: 'probe' });
  assert.equal(end.body.checks[0].cut.parts[0].of, 3000);
  assert.ok(end.text.length < 6000, `${end.text.length} characters`);
  await call('sf_scenario', { start: 'A' });
  await call('sf_api', { path: '/rows/3000', expect: { path: 'records', equals: 'x' } });
  const closed = await call('sf_end');
  assert.deepEqual([closed.body.checks[0].cut.parts[0].of, closed.text.length < 6000], [3000, true], 'sf_end hands back an open scenario\'s checks the same way');
});

test('sf_combinations shows a wide filter without routes, alone and as a route\'s last step, and the route of an id it names', { timeout: 30_000 }, async (t) => {
  const call = await serve(t, { SF_TESTER_COMBINATIONS: '' });
  const args = { container: 'record page tab' };
  const wide = await call('sf_combinations', args);
  assert.ok(wide.body.cut && wide.text.length < READ_CHARS + NOTE, `${wide.text.length} characters`);
  assert.equal(JSON.stringify(wide.body).includes('"route"'), false);
  const last = await call('sf_run_route', { steps: [{ tool: 'sf_combinations', args }] });
  assert.equal(last.body.last.cut.routes, wide.body.cut.routes);
  const one = await call('sf_combinations', { component: 'slider@record-tab' });
  assert.ok(one.body.combinations.find((c) => c.id === 'slider@record-tab').route.length);
  assert.equal(typeof one.body.placeholders, 'object');
});
