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
const { fit, answer, size, READ_CHARS } = require('../src/fit');
const { afford } = require('../src/combinations');

const rows = (n, chars = 100) => ({ totalSize: n, done: true, records: Array.from({ length: n }, (_, i) => ({ Id: `001${i}`, Note__c: 'n'.repeat(chars) })) });

test('an answer that fits comes back as it is, with no cut', () => {
  const small = rows(5);
  assert.equal(answer(small), small);
  assert.deepEqual(fit(small), { value: small, cuts: [] });
  const edge = 'x'.repeat(READ_CHARS - 2); // its quotes take it to the limit
  assert.deepEqual([fit(edge).cuts.length, fit(`${edge}x`).cuts.length], [0, 1]);
});

test('a long list keeps whole items and its count, and the cut comes first and says how many are left out', () => {
  const out = answer(rows(500));
  assert.equal(Object.keys(out)[0], 'cut');
  assert.equal(out.totalSize, 500);
  assert.ok(out.records.length > 40 && out.records.every((r) => r.Note__c.length === 100), 'whole records only');
  assert.deepEqual(out.cut.parts, [{ at: 'records', shown: out.records.length, of: 500, unit: 'items' }]);
  assert.match(out.cut.next, /can still exist/);
  assert.ok(size(out) < READ_CHARS + 600, `${size(out)} characters`);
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

test('a described field that is left out is still named', () => {
  const out = answer({ name: 'X', fields: Array.from({ length: 300 }, (_, i) => ({ name: `F${i}__c`, about: 'a'.repeat(300) })) });
  const { shown, leftOut } = out.cut.parts[0];
  assert.deepEqual([...out.fields.map((f) => f.name), ...leftOut.split(', ')], Array.from({ length: 300 }, (_, i) => `F${i}__c`));
  assert.equal(shown, out.fields.length);
});

test('an object of many large values keeps every key', () => {
  const fields = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`F${i}__c`, { apiName: `F${i}__c`, about: 'a'.repeat(300) }]));
  const out = answer({ apiName: 'X', fields });
  assert.deepEqual(Object.keys(out.fields), Object.keys(fields));
  const whole = Object.values(out.fields).filter((f) => f !== '(cut)');
  assert.ok(whole.length > 10 && whole.every((f) => f.about.length === 300), `${whole.length} whole`);
  assert.deepEqual(out.cut.parts, [{ at: 'fields', shown: whole.length, of: 300, unit: 'values' }]);
});

test('one value larger than the room is shown in part, and small values beside it stay whole', () => {
  const { value, cuts } = fit({ body: 'x'.repeat(2_000_000), id: '001', n: 0, none: null });
  assert.deepEqual([value.id, value.n, value.none], ['001', 0, null]);
  assert.ok(value.body.endsWith('…') && value.body.length < READ_CHARS);
  assert.deepEqual(cuts, [{ at: 'body', shown: value.body.length - 1, of: 2_000_000, unit: 'characters' }]);
  assert.equal(fit({ records: [{ body: 'x'.repeat(20_000) }, { body: 'y' }] }).cuts[0].at, 'records', 'the outer cut is listed first');
});

test('a filter that finds too much keeps the entry whose id it names whole, and what another is picked by', () => {
  const entry = (id, chars) => ({ id, component: 'c', container: 'x', task: `task ${id}`, needs: ['probeId'], status: 'tested', interaction: 'i', route: [{ tool: 'sf_fill', args: { value: 'v'.repeat(chars) } }] });
  const few = [entry('c@x', 100), entry('c@y', 100)];
  assert.deepEqual(afford(few, 'c'), { combinations: few });
  assert.deepEqual(afford([entry('c@x', 20_000)], 'c'), { combinations: [entry('c@x', 20_000)] }, 'a single match is whole at any size');
  const many = Array.from({ length: 10 }, (_, i) => entry(`c@x${i}`, 2000));
  const out = afford(many, 'c@x3');
  assert.deepEqual([out.combinations[0], out.combinations.length], [many[3], 10]);
  assert.deepEqual(out.combinations[1], { id: 'c@x0', task: 'task c@x0', needs: ['probeId'], status: 'tested' });
  assert.match(out.cut, /10 routes match.*c@x3 is whole/);
  const crowd = afford(Array.from({ length: 200 }, (_, i) => entry(`c@x${i}`, 100)), 'c');
  assert.deepEqual([crowd.combinations, crowd.components.c.in.length], [[], 200], 'past that, the index names each id');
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
  assert.equal(alone.body.evidence.cut.parts[0].at, 'actual');
  assert.ok(alone.text.length < READ_CHARS + 1500, `${alone.text.length} characters`);
  const step = await call('sf_run_route', { steps: [{ tool: 'sf_api', args }] });
  assert.equal(step.body.code, 'ROUTE_STEP_FAILED');
  assert.equal(step.body.evidence.evidence.cut.parts[0].at, 'actual');
  assert.ok(step.text.length < READ_CHARS + 2500, `${step.text.length} characters`);
});

test('sf_apex leaves no call out, and says where it cut what a call sent or got', { timeout: 30_000 }, async (t) => {
  const call = await serve(t, { STUB_APEX: JSON.stringify([[2_000_000, 10], ...Array.from({ length: 19 }, () => [50, 5000])]) });
  await call('sf_apex', { action: 'start' });
  const { text, body } = await call('sf_apex', { action: 'read' });
  assert.deepEqual(body.calls.map((c) => c.method), Array.from({ length: 20 }, (_, i) => `m${i}`));
  assert.deepEqual([body.calls[0].params.id, body.calls[0].cut[0].at, body.calls[0].cut[0].of], [0, 'params.body', 2_000_000]);
  assert.equal(body.calls[1].params.body.length, 50, 'a small call is whole');
  assert.equal(body.calls[1].cut, undefined);
  assert.match(body.calls[1].returnValue, /\[cut at 300 of 5002 characters\]$/);
  assert.ok(text.length < 15_000, `${text.length} characters`);
});

test('sf_combinations shows a wide filter without routes, and the route of an id it names', { timeout: 30_000 }, async (t) => {
  const call = await serve(t, { SF_TESTER_COMBINATIONS: '' });
  const wide = await call('sf_combinations', { container: 'record page tab' });
  assert.ok(wide.body.cut && wide.text.length < READ_CHARS + 2500, `${wide.text.length} characters`);
  assert.equal(JSON.stringify(wide.body).includes('"route"'), false);
  assert.equal(typeof wide.body.placeholders.probeId, 'string');
  const one = await call('sf_combinations', { component: 'slider@record-tab' });
  assert.ok(one.body.combinations.find((c) => c.id === 'slider@record-tab').route.length);
});
