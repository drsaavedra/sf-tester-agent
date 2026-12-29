'use strict';

// Typed check records: what a checking tool compared and with which oracle. Pure, so the server and a route share it.
const { SfUiError } = require('./errors');
const FAIL = { sf_assert_field: ['FIELD_VALUE_MISMATCH', 'FIELD_NOT_SHOWN'], sf_api: ['VALUE_MISMATCH'], sf_wait: ['TIMEOUT', 'TEXT_COVERED'], sf_measure: ['MEASURE_MISMATCH'], sf_on_top: ['MEASURE_MISMATCH'], sf_list: ['SORT_NOT_APPLIED', 'LIST_MISMATCH', 'SEARCH_NOT_APPLIED', 'SELECTION_MISMATCH', 'NOT_DELETED', 'ROW_STILL_SHOWN', 'NOT_SAVED', 'FILTER_NOT_SAVED', 'NOT_MOVED', 'RECORD_NOT_SHOWN', 'OWNER_NOT_CHANGED'] };
// sf_list actions that confirm only that a view rendered (display) or a dialog opened (mass): no check.
const LIST_UNCHECKED = ['display', 'mass'];
// Tools that check only when called with expect; without it they are readings.
const LAYOUT = ['sf_measure', 'sf_on_top'];
const NEEDS_EXPECT = ['sf_api', ...LAYOUT];
// The value at a dotted path of keys, or undefined.
const at = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);

const record = (list, entry) => { list.push({ ...entry, at: new Date().toISOString() }); return list; };
// A PASS with no check behind it has no control that could have come out red.
// A check marked weak (an expect copied from a reading, a wait an untyped error toast met) is no check either.
const weak = (result, checks) => result === 'PASS' && !checks.some((c) => !c.weak);

// A ledger per session id holds its checks, open scenario and improvements, kept apart from the browser entry so a restart
// cannot lose them. checks holds only the open scenario's records; begin and finish swap in a new array, which is what names an instance.
const ledger = (ledgers, id) => ledgers.get(id) || ledgers.set(id, { open: null, gen: 0, checks: [], steps: [], kinds: new Map(), waits: new Map(), errors: [], readings: [], copies: new WeakSet(), dropped: 0, recorded: 0, calls: 0, reads: 0, used: Date.now() }).get(id);
// The tool errors a run met, newest 20 and a count of older ones, so sf_end can ask for each one to be accounted for.
const ERRORS_KEPT = 20;
const READINGS_KEPT = 20; // layout readings kept to tell an expect copied from one
const APEX_KEPT = 20;
// A failed Apex call during the open scenario, for explain; the oldest goes past APEX_KEPT.
const noteApex = (led, call) => { if ((led.apexFailed ??= []).push(call) > APEX_KEPT) led.apexFailed.shift(); };
const noteError = (led, entry) => {
  if (record(led.errors, entry).length <= ERRORS_KEPT) return;
  led.errors.shift();
  led.dropped += 1;
};
// Freed once nothing keeps it: no browser (default always counts as having one) and nothing for sf_end to hand back,
// its call count aside.
function free(ledgers, browsers, id) {
  const led = ledgers.get(id);
  if (led && !drain(led) && id !== 'default' && !browsers.has(id)) ledgers.delete(id);
}
// An abandoned ledger (no browser, the close stamp in used older than the idle window) goes, open or not;
// default and keep stay.
function sweep(ledgers, browsers, idleMs, keep, now = Date.now()) {
  for (const [id, led] of ledgers) if (id !== 'default' && id !== keep && !browsers.has(id) && now - led.used > idleMs) ledgers.delete(id);
}
function begin(led, title) {
  if (led.open === title) return; // a retried start has already been applied
  if (led.open) throw new SfUiError('BAD_ARGS', `scenario "${led.open}" is still open: end it before starting "${title}"`, { open: led.open, start: title });
  led.open = title;
  led.checks = [];
  led.missed = []; // saves that did not hold, and saves blocked, for explain
  led.blocked = [];
  led.apexFailed = []; // Apex actions in an ERROR state, newest APEX_KEPT
  led.readings = []; // a look from an earlier scenario is not one this scenario's expect copied
  led.used = Date.now();
}
// A requirement as both sides send it: case, runs of space, and quotes or a full stop around it are no difference.
const words = (t) => String(t ?? '').toLowerCase().replace(/\s+/g, ' ').replace(/^["'\u201c\u2018 ]+|["'\u201d\u2019. ]+$/g, '');
// A persona by what it can do: names in any case, each set once, in any order.
const personaId = (p) => JSON.stringify([p.profile, ...[...new Set((p.permissionSets ?? []).map((x) => x.toLowerCase()))].sort()].map((x) => x.toLowerCase()));
// The project's prefix is not in every set name a check gives, and the org's own names carry it.
const bareSets = (p) => ({ ...p, permissionSets: (p.permissionSets ?? []).map((x) => x.replace(/^\w+?__/, '')) });
const samePersona = (a, b) => personaId(bareSets(a)) === personaId(bareSets(b));
const sorted = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, v]) => [k, sorted(v)])) : o);
// The same access check: its id, kind, requirement, persona and what it expects. What it reads is its target.
const accessKey = (c) => JSON.stringify([c.id, c.kind, words(c.requirement), personaId(c.persona), sorted(c.expect), c.cases?.map((k) => sorted(k.expect)), c.id.includes('/') && c.class]);
const targetOf = ({ id, kind, requirement, persona, expect, covers, keys, selects, ...reads }) => JSON.stringify(sorted(reads));
// The access checks that failed last, kept for the session. verified: the FAIL decides a verdict; otherwise it only warns.
// A predicted answer never replaces or clears a verified fail. A rerun that reads something else, or that only the page can
// answer, makes it a warning.
function noteAccess(led, rows) {
  const ran = new Map();
  for (const r of rows) if (r.check) { const k = accessKey(r.check); ran.set(k, [...(ran.get(k) ?? []), r]); }
  led.access ??= new Map();
  for (const [key, all] of ran) {
    const old = led.access.get(key);
    const { requirement, persona } = all[0].check;
    const target = targetOf(all[0].check);
    const fails = all.filter((r) => r.status === 'fail');
    const proven = fails.filter((r) => r.evidence === 'verified');
    const verified = !!proven.length;
    if (verified || (fails.length && !old?.verified)) led.access.set(key, { requirement, persona, target, verified, lines: (verified ? proven : fails).map((r) => r.line), met: !!old?.met && old.verified === verified });
    else if (old && !fails.length && all.every((r) => ['pass', 'handoff'].includes(r.status)) && (!old.verified || all.some((r) => r.status === 'handoff' || r.evidence === 'verified'))) {
      if (old.target === target && all.every((r) => r.status === 'pass')) led.access.delete(key);
      else old.verified = false;
    }
  }
}
// The failed access checks of a scenario's requirement.
const accessOf = (led, title) => {
  const want = words(led.plan?.[title]?.requirement ?? title);
  return [...(led.access?.values() ?? [])].filter((f) => words(f.requirement) === want);
};
// Ending a title that is not open is loud: another scenario open is BAD_ARGS naming it; with none open it returns
// stray records if there are any, else refuses, so an end sent to the wrong session is not read as a weak pass.
// persona is who the scenario ran as; with none known, a failed access check counts for it.
function finish(led, title, result, persona) {
  if (led.open !== title) {
    if (led.open) throw new SfUiError('BAD_ARGS', `scenario "${led.open}" is open, not "${title}"`, { open: led.open, end: title });
    if (!led.checks.length) throw new SfUiError('BAD_ARGS', `no scenario named "${title}" is open on this session`, { end: title });
    Object.assign(led, { missed: [], blocked: [], apexFailed: [] }); // stray records: the last scenario's evidence is not theirs
  }
  const checks = led.checks;
  // gen moves: a verify that ran across a scenario is not the run's access check (one still open is refused by open).
  Object.assign(led, { checks: [], open: null, gen: led.gen + 1, used: Date.now() });
  const page = decide(checks, led.kinds.get(title), result);
  // A verified access fail of the scenario's persona stands over a PASS, a negative scenario's too; any other only warns.
  // met: a scenario of that persona had it, so the session's close does not list it.
  const access = [], accessWarning = [];
  for (const f of accessOf(led, title)) {
    const own = !persona || samePersona(persona, f.persona);
    if (own) f.met = true;
    (own && f.verified ? access : accessWarning).push(...f.lines);
  }
  const verdict = access.length ? 'FAIL' : page;
  // unplanned: no plan on this session named the title (a recovered session starts with none), so it was judged as positive.
  return { checks, verdict, ...(verdict !== result && { overruled: true }), ...(access.length && { access }), ...(accessWarning.length && { accessWarning }), ...(!led.kinds.has(title) && { unplanned: true }), ...(weak(result, checks) && { weak: true }) };
}
// A positive scenario (also one no plan named) fails when the last record of any check is a fail, so a retried wait that passed
// stands; a negative keeps the tester's result, since an expected failure is its pass.
function decide(checks, kind, result) {
  if (kind === 'negative') return result;
  return latest(checks).some((c) => c.pass === false) ? 'FAIL' : result;
}
// The last record of each check, so a retry that passed replaces its earlier fail; the verdict and explain both read it.
const latest = (checks) => [...new Map(checks.map((c) => [JSON.stringify([c.tool, c.oracle, c.target, c.expected]), c])).values()];
// What sf_end hands back before the ledger goes: the records since the last scenario start or end, one still open, and
// the run's improvements, and the failed access checks no ended scenario had. Nothing at all when none has anything.
function drain(led) {
  const access = [...(led?.access?.values() ?? [])].filter((f) => !f.met).flatMap((f) => f.lines);
  const out = {
    ...(access.length && { access }),
    ...((led?.checks.length || led?.open) && { checks: led.checks, ...(led.open && { open: led.open }) }),
    ...((led?.recorded || led?.errors.length) && { improvements: { recorded: led.recorded, errors: led.errors, ...(led.dropped && { dropped: led.dropped }) } }),
  };
  return Object.keys(out).length ? out : undefined;
}

// Wraps a handler so its check lands on the session's ledger once, after the call settles. A call the client cancelled,
// or one that outlived its scenario (an end or a rerun), records nothing; it writes to the ledger it started on, so an sf_end's stays gone.
const recorded = (ledgers, idOf, tool, handler) => async (args, extra = {}) => {
  const id = idOf();
  const led = ledgers.get(id);
  const list = led?.checks;
  const readings = led?.readings; // a scenario start or a new page replaces it: a look still running then belongs to neither
  let out, err;
  try { out = await handler(args, extra); } catch (e) { err = e; }
  const rec = led && !extra.signal?.aborted && led.checks === list && map(tool, args, out, err);
  if (rec) {
    if (rec.weak) led.copies.add(args); // names the call to its captured step
    // A px number or a style string equal to an earlier reading of the same aim was copied from it. Only those are flagged:
    // any other value (a true, a null, a count, a share, a tag) is a shape a requirement states.
    const aim = LAYOUT.includes(tool) && JSON.stringify(pick(args, AIM));
    if (aim && args.expect && copiable(args.expect) && led.readings.some((r) => r.tool === tool && r.aim === aim && at(r.out, args.expect.path) === args.expect.value)) { Object.assign(rec, { weak: true, reason: 'expect copied from a reading in this run' }); led.copies.add(args); } // copies names the call to its captured step
    record(led.checks, rec); led.used = Date.now();
  } else if (led && led.readings === readings && LAYOUT.includes(tool) && !args.expect && out && !err && !extra.signal?.aborted) { // a look the client cancelled was never seen
    led.readings.push({ tool, aim: JSON.stringify(pick(args, AIM)), out });
    if (led.readings.length > READINGS_KEPT) led.readings.shift();
  }
  if (err) throw err;
  return out;
};

// The keys a layout result gives in px; every other number (count, rendered, inView, a share) is not a measure.
const PX = ['x', 'y', 'width', 'height', 'left', 'top', 'right', 'bottom'];
const isPx = (path) => PX.includes(path.split('.').at(-1));
// A value a run can copy from a reading: a px number, or a computed style string.
const copiable = ({ path, value }) => (typeof value === 'number' && isPx(path)) || (typeof value === 'string' && path.split('.').at(-2) === 'styles');

// A layout reading held to a value: expect.path is dotted keys into the result, and a number may differ by tolerance px.
// The value comes from the requirement or a design, or from a first reading a person approved, never from the run itself.
function expectReading(out, { path, value, tolerance = 0 }) {
  const actual = at(out, path);
  // Tolerance is for px keys. A count, a share (visible, 0 to 1), a boolean, a string or null compares exactly.
  const px = typeof value === 'number' && typeof actual === 'number' && isPx(path);
  const ok = px ? Math.abs(actual - value) <= tolerance : actual === value;
  const fading = at(out, path.split('.', 2).join('.'))?.fading; // of the element the path names: elements.0
  if (!ok) throw new SfUiError('MEASURE_MISMATCH', `${path} is ${JSON.stringify(actual ?? null)}, not ${JSON.stringify(value)}${px && tolerance ? ` (tolerance ${tolerance} px)` : ''}${fading ? '; a fade was still running: wait for it to end, then measure again' : ''}`, { path, expected: value, tolerance, actual: actual ?? null, ...(fading && { fading }) });
  return out;
}

const AIM = ['selector', 'name', 'role', 'text', 'row', 'column', 'nth', 'recordId', 'lwcApiName', 'inModal', 'frame', 'flexiPageApiName'];
const pick = (args, keys) => Object.fromEntries(keys.filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
// The record a call makes, or null: a tool that does not check, or an error that is not a check outcome.
function map(tool, args, out, err) {
  const code = err && err.code; // a raw Playwright TimeoutError has none: the thing was never looked for
  if (!(tool in FAIL) || (err && !FAIL[tool].includes(code)) || (NEEDS_EXPECT.includes(tool) && !args.expect)) return null;
  if (tool === 'sf_list' && LIST_UNCHECKED.includes(args.action)) return null;
  const pass = !err;
  const got = (err ? err.evidence : out) || {};
  const make = (oracle, expected, actual, target, extra) => ({ tool, oracle, ...(target && { target }), expected, actual, pass, ...extra });
  if (tool === 'sf_assert_field') {
    // A field the page does not show fails as ui null, with hidden saying whether a copy is in the page (2026-11-11).
    const actual = code === 'FIELD_NOT_SHOWN' ? { ui: null, notShown: true, hidden: !!got.hidden }
      : Object.fromEntries(['api', 'apiDisplay', 'ui'].filter((k) => k in got).map((k) => [k, got[k]]));
    // The object and assert's api verdict ride outside the key, for explain: a pass has none to give.
    return make(args.via || 'both', args.expected, actual, pick(args, ['recordId', 'field']), got.object && { object: got.object, ...('apiOk' in got && { apiOk: got.apiOk }) });
  }
  if (tool === 'sf_api') {
    // Nothing at the path is actual null with missing true, a flag no value the API returns can imitate.
    const missing = !pass && got.actual === undefined;
    return make('api', args.expect.equals, pass ? args.expect.equals : got.actual ?? null, { path: args.path, as: args.as || 'user', at: args.expect.path }, missing && { missing: true });
  }
  if (LAYOUT.includes(tool)) {
    const { path, value, tolerance } = args.expect;
    // The aim is in the key: a pass on one element must not replace a fail on another that shares the path.
    return make('layout', value, pass ? at(out, path) ?? null : got.actual ?? null, { ...pick(args, AIM), path, ...(tolerance && { tolerance }) });
  }
  if (tool === 'sf_wait') {
    const cond = args.gone ? { text: args.text, gone: true } : args.text;
    const actual = pass ? (args.any ? got.matched ?? null : cond) : code === 'TEXT_COVERED' ? { covered: got.covered } : null; // covered: the text was there, under a layer
    // ponytail: the same text in two components can let a pass in one hide a fail in the other; key by the resolved scope if that matters.
    // A wait aimed at the wrong place and then re-aimed is one check, so it is keyed by its condition alone.
    // An error toast that a condition with no type met does not show that the wait meant the error.
    const met = pass && args.any && got.matched;
    const untyped = met && met.toast != null && met.type === 'error' && !args.any[met.index]?.type;
    return make('rendered', args.any || cond, actual, undefined, untyped && { weak: true, reason: 'met by an error toast, and the condition names no type' });
  }
  if (tool === 'sf_list') {
    // The action and its aim are the target; the result, or the evidence of the signal that never came, is actual.
    const { action, ...aim } = args;
    // A failed save keeps the page's own errors, and a record's failure its id and the others', beside what the server held.
    // select and open are confirmed from the page (the status line, the record beside the pane); the rest from the server.
    const failed = got.errors || got.recordId ? { seen: got.seen ?? null, ...pick(got, ['errors', 'recordId', 'gone', 'records', 'toasts', 'dialog']) } : got.seen ?? got;
    return make(['select', 'open'].includes(action) ? 'rendered' : 'server', action, pass ? got : failed, { action, ...pick(aim, ['row', 'rows', 'column', 'direction', 'text', 'noRow', 'value', 'field', 'operator', 'to', 'owner']) });
  }
}

module.exports = { noteAccess, accessOf, words, personaId, decide, isPx, LAYOUT, NEEDS_EXPECT, LIST_UNCHECKED, at, AIM, expectReading, record, weak, ledger, noteError, noteApex, free, sweep, begin, finish, latest, drain, recorded, map, FAIL };
