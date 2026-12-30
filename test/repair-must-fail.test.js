'use strict';

// The must-fail routes (.github/repair/must-fail.json) and the runner that judges their replay, with no org: the replay's
// own code runs over a fake server, and its own report is judged.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { replay, junit, order } = require('../src/replay');
const { FAIL } = require('../src/checks');
const { NOT_A_STEP } = require('../src/tool-limits');
const { judge, main } = require('../.github/repair/must-fail');
const again = require('../.github/repair/replay');

const FILE = path.join(__dirname, '..', '.github', 'repair', 'must-fail.json');
const { combinations: routes, placeholders } = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'must-fail-test-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const failed = ({ step, tool, code }) => ({ isError: true, text: JSON.stringify({ code: 'ROUTE_STEP_FAILED', message: 'x', evidence: { failedAt: step, tool, code, error: `${code}: "a" & <b>`, evidence: {} } }) });
// The report of a replay whose route n answers answer(route, try).
async function report(answer) {
  let n = -1;
  const tries = {};
  const tools = {
    call: async (name, args) => {
      if (name === 'sf_start') return { isError: false, text: JSON.stringify({ production: false, userId: 'u' }) };
      if (name !== 'sf_run_route') return { isError: false, text: '{}' };
      const id = routes[n].id;
      return answer(routes[n], (tries[id] = (tries[id] ?? 0) + 1));
    },
    close: async () => {},
  };
  // Each route here makes its own probe or none, so the route is counted by the results so far.
  n = 0;
  const out = await replay({ org: 'x', file: FILE, tools, rest: { create: async () => 'a00000000000001AAA', remove: async () => {} }, madeDir: dir, onResult: () => { n += 1; } });
  return junit(out.results, out.errors);
}
const said = (xml) => { const out = []; return [judge(xml, routes, (l) => out.push(l)), out]; };

test('each route names the step, the tool and the code it must fail with, and a replay can fill it', () => {
  assert.ok(routes.length >= 10, `${routes.length} routes`);
  assert.equal(new Set(routes.map((r) => r.id)).size, routes.length);
  for (const r of routes) {
    assert.equal(r.route[r.fails.step]?.tool, r.fails.tool, r.id);
    assert.equal(r.fails.step, r.route.length - 1, `${r.id}: what must fail is its last step`);
    assert.equal(r.status, 'tested', `${r.id}: a replay runs only tested routes`);
    assert.ok(!r.sideEffects && r.route.every((s) => !NOT_A_STEP.includes(s.tool)), r.id);
    order(placeholders, r.needs);
    for (const [, name] of JSON.stringify(r.route).matchAll(/\{\{(\w+)\}\}/g)) assert.ok(r.needs.includes(name), `${r.id} uses ${name}`);
  }
});

test('each tool that checks has a route that it must fail, and so has each way a field or a wait fails', () => {
  const at = (tool, code) => routes.some((r) => r.fails.tool === tool && (!code || r.fails.code === code));
  // A route also fails on a save that did not hold and on an access check that is not true.
  const tools = [...Object.keys(FAIL), 'sf_save', 'sf_verify_checks'];
  assert.deepEqual(tools.filter((x) => !at(x)), [], `of ${tools.length} tools`);
  for (const [tool, code] of [...FAIL.sf_assert_field.map((x) => ['sf_assert_field', x]), ...FAIL.sf_wait.map((x) => ['sf_wait', x])]) assert.ok(at(tool, code), `${tool} ${code}`);
  assert.ok(routes.some((r) => r.fails.tool === 'sf_wait' && r.route.at(-1).args.any), 'sf_wait with any');
  const { checksFile } = routes.find((r) => r.fails.tool === 'sf_verify_checks').route.at(-1).args;
  assert.ok(fs.existsSync(path.resolve(path.dirname(FILE), checksFile)), checksFile);
});

test('all fail as they must: 0', async () => {
  const [code, out] = said(await report((r) => failed(r.fails)));
  assert.equal(code, 0, out.join('\n'));
  assert.equal(out.at(-1), `checked ${routes.length}, failed as they must ${routes.length}, weaker 0, not run 0`);
});

test('a route that passes, or fails with another code or at another step, is a weaker check: 1', async () => {
  const pass = { isError: false, text: '{}' };
  for (const [what, answer, want] of [
    ['passes', () => pass, /^WEAKER locked-field: it must fail with step 1 sf_set_fields: FIELD_NOT_EDITABLE, but it passed$/],
    ['another code', (r) => failed({ ...r.fails, code: 'TIMEOUT' }), /^WEAKER locked-field: .* but step 1 sf_set_fields: TIMEOUT/],
    ['another step', (r) => failed({ step: 0, tool: r.route[0].tool, code: r.fails.code }), /^WEAKER locked-field: .* but step 0 sf_edit_record/],
    ['passes on its rerun', (r, n) => (n === 1 ? failed({ ...r.fails, code: 'TIMEOUT' }) : pass), /^WEAKER locked-field: .* it passed$/],
  ]) {
    const [code, out] = said(await report((r, n) => (r.id === 'locked-field' ? answer(r, n) : failed(r.fails))));
    assert.equal(code, 1, what);
    assert.match(out.find((l) => l.includes('locked-field')), want, what);
    assert.match(out.at(-1), /weaker 1, not run 0$/, what);
  }
});

test('the same tool and code at an earlier step is not the check that must fail', async () => {
  const [code, out] = said(await report((r) => failed(r.id === 'text-gone-with-no-reload' ? { ...r.fails, step: 2 } : r.fails)));
  assert.equal(code, 1);
  assert.match(out.join('\n'), /^WEAKER text-gone-with-no-reload: .* but step 2 sf_wait: TIMEOUT/m);
});

test('a first try that failed another way counts when its rerun failed as it must', async () => {
  assert.equal(said(await report((r, n) => failed(n === 1 ? { ...r.fails, code: 'PAGE_NOT_OPENED' } : r.fails)))[0], 0);
});

test('a route with no result, or one that never reached a step, is not a pass: 2', async () => {
  const xml = await report((r) => failed(r.fails));
  assert.equal(said(xml.replace(/ {2}<testcase [^\n]*name="covered-text"[^\n]*\n/, ''))[0], 2);
  assert.equal(said('<testsuite></testsuite>')[0], 2);
  const [code, out] = said(await report((r) => (r.id === 'covered-text' ? { isError: true, text: 'APP_UNAVAILABLE: no app' } : failed(r.fails))));
  assert.equal(code, 2);
  assert.match(out.join('\n'), /^NOT RUN covered-text: .*APP_UNAVAILABLE/m);
});

test('a kept report is judged, and a call with neither an org nor a report is refused', async () => {
  const file = path.join(dir, 'replay.xml');
  fs.writeFileSync(file, await report((r) => failed(r.fails)));
  assert.equal(await main(['--report', file], { log: () => {} }), 0);
  const out = [];
  assert.equal(await main([], { log: (l) => out.push(l) }), 2);
  assert.match(out[0], /^give --org or --report\nusage: /);
});

test('a repair counts only when a route still fails without it, and then each passes with it', async () => {
  const red = { code: 1, xml: junit([{ id: 'a@page', status: 'fail', step: 0, error: 'x', ms: 1 }]) };
  const pass = { code: 0, xml: junit([{ id: 'a@page', status: 'pass', ms: 1 }]) };
  const ended = async (...replays) => {
    const [asked, out] = [[], []];
    const code = await again.main(['--org', 'o', '--src', 'fixed', '--only', '^a@page$'], { log: (l) => out.push(l), replay: async (a) => { asked.push(a.src); return replays[asked.length - 1]; } });
    return [code, asked.map((x) => (x === path.join(__dirname, '..') ? 'base' : x)).join(), out.at(-1)];
  };
  assert.deepEqual((await ended(red, pass)).slice(0, 2), [0, 'base,fixed']);
  assert.deepEqual((await ended(red, red)).slice(0, 2), [1, 'base,fixed']);
  const [code, asked, said] = await ended(pass, pass);
  assert.deepEqual([code, asked], [1, 'base']);
  assert.match(said, /^The failed routes pass now without the repair/);
  for (const none of [{ code: 2, xml: '' }, { code: 1, xml: junit([], ['sf_start: gone']) }]) assert.deepEqual((await ended(none, pass)).slice(0, 2), [2, 'base'], 'no route ran, which is no failure of one');
});

test('a replay of a repair takes only the server from it', { timeout: 60_000 }, async () => {
  const src = path.join(dir, 'fixed', 'src');
  const ran = (f) => path.join(dir, `ran-${f}`);
  fs.mkdirSync(src, { recursive: true });
  for (const f of ['server', 'cli', 'replay']) fs.writeFileSync(path.join(src, `${f}.js`), `require('node:fs').writeFileSync(${JSON.stringify(ran(f))}, '');\n`);
  fs.appendFileSync(path.join(src, 'server.js'), `require(${JSON.stringify(path.join(__dirname, '..', 'src', 'server.js'))});\n`);
  const got = await again.run({ org: 'no-such-org-alias', src: path.join(dir, 'fixed'), only: '^combobox@app-page$' });
  assert.equal(got.code, 2, 'no such org');
  assert.deepEqual(['server', 'cli', 'replay'].filter((f) => fs.existsSync(ran(f))), ['server']);
});
