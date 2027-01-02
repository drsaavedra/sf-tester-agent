'use strict';

// Typed check records: what a checking tool compared and with which oracle. Pure, so the server and a route share it.
const { SfUiError } = require('./errors');
const { GONE_MS, oneAim } = require('./act');
const FAIL = { sf_assert_field: ['FIELD_VALUE_MISMATCH', 'FIELD_NOT_SHOWN'], sf_api: ['VALUE_MISMATCH'], sf_wait: ['TIMEOUT', 'TEXT_COVERED', 'TEXT_LEFT'], sf_measure: ['MEASURE_MISMATCH'], sf_on_top: ['MEASURE_MISMATCH'], sf_press: ['NOT_REACHED', 'FOCUS_NOT_SHOWN'], sf_prototype: ['PROTOTYPE_MISMATCH'], sf_list: ['SORT_NOT_APPLIED', 'LIST_MISMATCH', 'SEARCH_NOT_APPLIED', 'SELECTION_MISMATCH', 'NOT_DELETED', 'ROW_STILL_SHOWN', 'NOT_SAVED', 'FILTER_NOT_SAVED', 'NOT_MOVED', 'RECORD_NOT_SHOWN', 'OWNER_NOT_CHANGED'] };
// The code of a check whose value the page does not let it read: its record passes nothing and fails nothing.
const CANNOT_TELL = 'CANNOT_TELL';
// sf_list actions that confirm only that a view rendered (display) or a dialog opened (mass): no check.
const LIST_UNCHECKED = ['display', 'mass'];
// Tools that check only when called with expect; without it they are readings.
const LAYOUT = ['sf_measure', 'sf_on_top'];
const NEEDS_EXPECT = ['sf_api', ...LAYOUT];
// Whether a call is a check, and whether what it finds depends on the page size. sf_press is one only on the way to a control, sf_prototype only to compare.
const checking = (tool, args) => tool in FAIL && !(NEEDS_EXPECT.includes(tool) && !args.expect) && !(tool === 'sf_press' && !args.to) && !(tool === 'sf_prototype' && args.action !== 'compare') && !(tool === 'sf_list' && LIST_UNCHECKED.includes(args.action));
const sized = (tool, args) => [...LAYOUT, 'sf_press', 'sf_prototype'].includes(tool) && checking(tool, args);
// The value at a dotted path of keys, or undefined.
const at = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);

const record = (list, entry) => { list.push({ ...entry, at: new Date().toISOString() }); return list; };
// What can prove a PASS: a check that could have come out red. A weak one could not (its reason says why). A density, or the
// dialog that saves one gone, says what was drawn, not that it is right. Neither is marked weak, so a retry clears its fail.
const SAVES_DENSITY = 'Refresh Now';
const ofDensity = (tool, compared) => (LAYOUT.includes(tool) && compared?.path === 'density')
  || (tool === 'sf_wait' && !!compared?.gone && words(compared.text) === words(SAVES_DENSITY));
const proves = (tool, compared, isWeak) => !isWeak && !ofDensity(tool, compared);
// What met a wait with any is the actual of its record.
const weak = (result, checks) => result === 'PASS' && !checks.some((c) => proves(c.tool, c.tool !== 'sf_wait' ? c.target : Array.isArray(c.expected) ? c.actual : c.expected, c.weak));

// A ledger per session id holds its checks, open scenario and improvements, kept apart from the browser entry so a restart
// cannot lose them. checks holds only the open scenario's records; begin and finish swap in a new array, which is what names an instance.
const ledger = (ledgers, id) => ledgers.get(id) || ledgers.set(id, { open: null, ranAs: new Set(), gen: 0, checks: [], steps: [], kinds: new Map(), waits: new Map(), errors: [], readings: [], names: new Set(), copies: new WeakSet(), dropped: 0, recorded: 0, calls: 0, reads: 0, used: Date.now() }).get(id);
// The tool errors a run met, newest 20 and a count of older ones, so sf_end can ask for each one to be accounted for.
const ERRORS_KEPT = 20;
const READINGS_KEPT = 20; // layout readings kept to tell an expect copied from one; the names that presses gave are kept apart, so they push none out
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
  (led.begun ??= new Set()).add(title); // the run's titles, for whose a tested route is
  led.ranAs = new Set(); // each user a step of it ran as
  led.checks = [];
  led.missed = []; // saves that did not hold, and saves blocked, for explain
  led.blocked = [];
  led.apexFailed = []; // Apex actions in an ERROR state, newest APEX_KEPT
  Object.assign(led, { readings: [], names: new Set() }); // a look from an earlier scenario is not one this scenario's expect copied
  led.used = Date.now();
}
// A requirement as both sides send it: case, runs of space, and quotes or a full stop around it are no difference.
const words = (t) => String(t ?? '').toLowerCase().replace(/\s+/g, ' ').replace(/^["'\u201c\u2018 ]+|["'\u201d\u2019. ]+$/g, '');
// A value as text with its keys sorted at every level, so two orders are one value.
const keyed = (x) => JSON.stringify(x, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([m], [n]) => (m < n ? -1 : m > n ? 1 : 0))) : v));
// One profile and the same sets, in any case and order; ns: the project's namespace, which a name can leave out, as another
// package's prefix cannot. session: sets that count only once activated, so neither side counts them.
function samePersona(a, b, ns) {
  const own = (names) => (names ?? []).map((n) => n.toLowerCase()).map((n) => (ns && n.startsWith(`${ns.toLowerCase()}__`) ? n.slice(ns.length + 2) : n));
  const off = own([...(a.session ?? []), ...(b.session ?? [])]);
  const [x, y] = [a, b].map((p) => keyed([p.profile.toLowerCase(), [...new Set(own(p.permissionSets))].filter((n) => !off.includes(n)).sort()]));
  return x === y;
}
const accessKey = (c) => keyed([c.id, c.kind, words(c.requirement), c.expect, c.cases?.map((k) => k.expect)]);
// What a check reads, and what its case of this name reads: neither what it expects nor how long it waits.
function targetOf({ id, kind, requirement, persona, expect, covers, keys, selects, members, mutes, profileName, timeoutMs, handoff, cases, ...reads }, name) {
  const { expect: want, handoff: owner, ...own } = cases?.find((k) => k.name === name) ?? {};
  return { check: keyed(reads), row: keyed(own) };
}
// Each access answer that failed last, by its check, persona and name (what it asked: "edit Account.Rating", a case). A
// verified one decides a verdict until a verified pass of the same answer clears it, or until settled makes it a warning.
function noteAccess(led, rows) {
  const asked = new Map();
  for (const r of rows) if (r.check) { const key = accessKey(r.check); asked.set(key, [...(asked.get(key) ?? []), r]); }
  let kept = led.access ?? [];
  const is = (r, ...statuses) => statuses.includes(r.status);
  for (const [key, all] of asked) {
    const { check, namespace } = all[0];
    const mine = kept.filter((f) => f.key === key && samePersona(f.persona, check.persona, namespace));
    const clean = !all.some((r) => is(r, 'fail', 'error')) && all.some((r) => is(r, 'pass'));
    const cleared = new Set();
    for (const f of mine) {
      const now = all.filter((r) => r.name === f.name);
      const target = targetOf((now[0] ?? all[0]).check, f.name);
      if (now.some((r) => is(r, 'fail', 'error'))) continue;
      const proof = (now.length ? now : all).some((r) => is(r, 'pass') && r.evidence === 'verified');
      if (now.some((r) => is(r, 'handoff'))) f.settled = true; // only the page can answer now
      else if (now.length && target.check === f.target.check && target.row === f.target.row) { if (proof || !f.verified) cleared.add(f); }
      // The check reads something else now, or has no such line: a predicted fail of a check that is clean goes, a verified one warns.
      else if (!f.verified && clean && target.check === f.target.check) cleared.add(f);
      else if (clean && proof) f.settled = true;
    }
    kept = kept.filter((f) => !cleared.has(f));
    for (const { status, evidence, name, line, check: of } of all) {
      if (status !== 'fail') continue;
      const verified = evidence === 'verified';
      const old = mine.find((f) => f.name === name);
      const target = targetOf(of, name);
      const same = old && old.verified === verified && !old.settled && keyed(old.target) === keyed(target);
      if (!old) kept.push({ key, requirement: of.requirement, persona: of.persona, namespace, name, target, verified, line, met: false });
      else if (verified || !old.verified) Object.assign(old, { target, verified, line, settled: false, met: same && old.met });
    }
  }
  led.access = kept;
}
// The failed access answers of a scenario's requirement.
const accessOf = (led, title) => {
  const want = words(led.plan?.[title]?.requirement ?? title);
  return (led.access ?? []).filter((f) => words(f.requirement) === want);
};
// Ending a title that is not open is loud: another scenario open is BAD_ARGS naming it; with none open it returns
// stray records if there are any, else refuses, so an end sent to the wrong session is not read as a weak pass.
// personas: the users the scenario ran as; with none known, a failed access check counts for it.
function finish(led, title, result, personas) {
  if (led.open !== title) {
    if (led.open) throw new SfUiError('BAD_ARGS', `scenario "${led.open}" is open, not "${title}"`, { open: led.open, end: title });
    if (!led.checks.length) throw new SfUiError('BAD_ARGS', `no scenario named "${title}" is open on this session`, { end: title });
    Object.assign(led, { missed: [], blocked: [], apexFailed: [] }); // stray records: the last scenario's evidence is not theirs
  }
  const checks = led.checks;
  // gen moves: a verify that ran across a scenario is not the run's access check (one still open is refused by open).
  Object.assign(led, { checks: [], open: null, ranAs: new Set(), gen: led.gen + 1, used: Date.now() });
  const page = decide(checks, led.kinds.get(title), result);
  // A verified access fail of the scenario's persona stands over a PASS, a negative scenario's too; any other only warns.
  // met: a scenario of that persona had it, so the session's close does not list it.
  const access = [], accessWarning = [];
  for (const f of accessOf(led, title)) {
    const own = !personas || personas.some((p) => samePersona(p, f.persona, f.namespace));
    if (own) f.met = true;
    (own && f.verified && !f.settled ? access : accessWarning).push(f.line);
  }
  const verdict = access.length ? 'FAIL' : page;
  // unplanned: no plan on this session named the title (a recovered session starts with none), so it was judged as positive.
  return { checks, verdict, ...(verdict !== result && { overruled: true }), ...(access.length && { access }), ...(accessWarning.length && { accessWarning }), ...(!led.kinds.has(title) && { unplanned: true }), ...(weak(result, checks) && { weak: true }) };
}
// A positive scenario (also one no plan named) fails when the last record of any check is a fail, so a retried wait that passed
// stands, unless that pass is weak; a negative keeps the tester's result, since an expected failure is its pass.
function decide(checks, kind, result) {
  if (kind === 'negative') return result;
  return latest(checks).some((c) => c.pass === false) ? 'FAIL' : result;
}
const SWITCH = 'switch';
// The density in the key of each record, for a user whose checks name two. One that read a page and names none has the density that the nearest
// checks before and after it both name. Else, or with a wait for the dialog that saves one between them, it can have run at either, so it
// stands alone. With one named it says nothing. What is of the density itself, or read no page, has none: its retry is the same check.
const densities = (checks) => {
  const named = (user) => new Set(checks.filter((c) => c.user === user && c.density).map((c) => c.density)).size;
  const compared = (c) => (c.tool === 'sf_wait' ? [c.expected].flat() : [c.target]);
  const switches = (c) => c.tool === 'sf_wait' && compared(c).some((x) => ofDensity(c.tool, x));
  const beside = (i, step) => {
    for (let j = i + step; checks[j]; j += step) {
      if (checks[j].user === checks[i].user && (switches(checks[j]) || checks[j].density)) return switches(checks[j]) ? SWITCH : checks[j].density;
    }
    return undefined;
  };
  return checks.map((c, i) => {
    if (!(c.viewport || 'density' in c) || compared(c).every((x) => ofDensity(c.tool, x)) || named(c.user) < 2) return undefined;
    if (c.density) return c.density;
    const before = beside(i, -1);
    return before !== SWITCH && before === beside(i, 1) && !switches(c) ? before : `?${i}`;
  });
};
// The last record of each check, for the verdict and explain: a retry that passed replaces its fail, but not as another user, at another
// page size or display density, or marked weak. A pass with a target (a wait re-aimed with lwcNth) also replaces the same check with none.
const latest = (checks) => {
  const last = new Map();
  const drawn = densities(checks);
  const same = (c, target, density) => JSON.stringify([c.tool, c.oracle, target, c.expected, c.user, c.viewport, density]);
  // A fail at an unknown density is cleared once the same check passed at each one after it: it ran at one of them.
  const passedAt = (c, i) => new Set(checks.slice(i + 1).filter((x) => x.pass && !x.weak && x.density && same(x, x.target) === same(c, c.target)).map((x) => x.density));
  for (const [i, c] of checks.entries()) {
    if (passedAt(c, i).size > 1) continue;
    const key = (target) => same(c, target, drawn[i]);
    if (c.pass !== false && c.weak && last.has(key(c.target))) continue;
    if (c.pass && !c.weak) last.delete(key());
    last.set(key(c.target), c);
  }
  return [...last.values()];
};
// What sf_end hands back before the ledger goes: the records since the last scenario start or end, one still open, and
// the run's improvements, its prototypes, and the failed access checks no ended scenario had. Nothing at all when none has anything.
function drain(led) {
  const access = (led?.access ?? []).filter((f) => !f.met).map((f) => f.line);
  const out = {
    ...(access.length && { access }),
    ...((led?.checks.length || led?.open) && { checks: led.checks, ...(led.open && { open: led.open }) }),
    ...(led?.prototypes && { prototypes: led.prototypes }),
    ...((led?.recorded || led?.errors.length) && { improvements: { recorded: led.recorded, errors: led.errors, ...(led.dropped && { dropped: led.dropped }) } }),
  };
  return Object.keys(out).length ? out : undefined;
}

// Wraps a handler so its check lands on the session's ledger once, after the call settles. A call the client cancelled,
// or one that outlived its scenario (an end or a rerun), records nothing; it writes to the ledger it started on, so an sf_end's stays gone.
const recorded = (ledgers, idOf, tool, handler, ranAs) => async (args, extra = {}) => {
  const id = idOf();
  const led = ledgers.get(id);
  const list = led?.checks;
  const readings = led?.readings; // a scenario start or a new page replaces it: a look still running then belongs to neither
  const ran = ranAs?.(args); // the user is read now, the page size and the density after the call
  let out, err;
  try { out = await handler(args, extra); } catch (e) { err = e; }
  const rec = led && !extra.signal?.aborted && led.checks === list && map(tool, args, out, err);
  if (rec) {
    const { density, ...who } = ran?.() ?? {};
    Object.assign(rec, who);
    if (rec.weak) led.copies.add(args); // names the call to its captured step
    // A px number, a style string, a name or a contrast ratio equal to an earlier reading of the same aim was copied from it. Only those are flagged:
    // any other value (a true, a null, a count, a share, a tag) is a shape a requirement states.
    const aim = LAYOUT.includes(tool) && JSON.stringify(pick(args, AIM));
    if (aim && args.expect && copiable(args.expect) && (led.readings.some((r) => r.tool === tool && r.aim === aim && at(r.out, args.expect.path) === args.expect.value) || (/\.control\.name$/.test(args.expect.path) && led.names.has(args.expect.value)))) { Object.assign(rec, { weak: true, reason: 'expect copied from a reading in this run' }); led.copies.add(args); } // copies names the call to its captured step
    const kept = record(led.checks, rec).at(-1); led.used = Date.now();
    // The name that a press gave is a reading too, unless the press was aimed by it: then the run had it before.
    const { control } = (tool === 'sf_press' && (out ?? err.evidence)) || {};
    if (control?.named && ![args.to.name, args.to.text].includes(control.name) && led.readings === readings) led.names.add(control.name);
    // Kept before this read, and the end of the scenario waits for it. A fault in it is told, but never in place of the check's own.
    const reading = Promise.resolve(density).then((drawn) => { if (drawn) kept.density = drawn; }).catch((e) => { err ??= e; });
    led.reading = Promise.all([led.reading, reading]);
    await reading;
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
// A value a run can copy from a reading: a px number, a computed style string, an accessible name or a contrast ratio.
const copiable = ({ path, value }) => (typeof value === 'number' && isPx(path)) || /\.(control\.name|contrast\.ratio)$/.test(path) || (typeof value === 'string' && path.split('.').at(-2) === 'styles');

// The reading a path is in that sf_measure takes only when asked: control, contrast, or undefined.
const told = (path = '') => path.match(/^elements\.\d+\.(control|contrast)(?:\.|$)/)?.[1];

// A layout reading held to a value: expect.path is dotted keys into the result, and a number may differ by tolerance px.
// The value comes from the requirement or a design, or from a first reading a person approved, never from the run itself.
function expectReading(out, { path, value, tolerance = 0 }) {
  const actual = at(out, path);
  const reading = told(path) && at(out, path.split('.', 3).join('.'));
  if (reading?.unknown) throw new SfUiError(CANNOT_TELL, `${path} cannot be told${reading.text ? ` for "${reading.text}"` : ''}: ${reading.unknown}. This is no pass and no fail: report it as not measured`, { path, expected: value, ...reading });
  // Tolerance is for px keys. A count, a share (visible, 0 to 1), a boolean, a string or null compares exactly.
  const px = typeof value === 'number' && typeof actual === 'number' && isPx(path);
  const ok = px ? Math.abs(actual - value) <= tolerance : actual === value;
  const fading = at(out, path.split('.', 2).join('.'))?.fading; // of the element the path names: elements.0
  if (!ok) throw new SfUiError('MEASURE_MISMATCH', `${path} is ${JSON.stringify(actual ?? null)}, not ${JSON.stringify(value)}${px && tolerance ? ` (tolerance ${tolerance} px)` : ''}${fading ? '; a fade was still running: wait for it to end, then measure again' : ''}`, { path, expected: value, tolerance, actual: actual ?? null, ...(reading && { reading }), ...(fading && { fading }) });
  return out;
}

// The rules of an sf_press with to, which a route meets before its first step.
function checkPress({ key, to, focusShows }) {
  if (!to) { if (focusShows !== undefined) throw new SfUiError('BAD_ARGS', 'focusShows is of the control at to: give to', { focusShows }); return; }
  if (!/^(Shift\+)?Tab$|\{\{/.test(key)) throw new SfUiError('BAD_ARGS', `to takes key Tab or Shift+Tab, not ${key}: reach the control first, then press ${key} with no to`, { key });
  oneAim(to);
  if (to.name == null && to.text == null && !to.selector && !to.row) throw new SfUiError('BAD_ARGS', 'to names no control: give a name ("" for an unnamed one), a text or a selector', { to });
}

// The focus on the control that Tab reached, held to show.
function expectFocus(out) {
  const { focusShows, unknown, offPage, focusLost, presses, control } = out;
  const which = `${control.role} "${control.name}"`;
  if (focusShows === null) throw new SfUiError(CANNOT_TELL, `Tab reached ${which}, but whether its focus shows cannot be told: ${unknown}. This is no pass and no fail: report it as not measured`, { presses, control, focusShows, unknown, ...(focusLost && { focusLost }) });
  if (!focusShows) throw new SfUiError('FOCUS_NOT_SHOWN', `Tab reached ${which}, but ${offPage ? 'it is off the page, so no user sees it with the focus' : 'it shows no text cursor and is drawn the same with the focus and without it, selected text aside'}`, { presses, control, focusShows, ...(offPage && { offPage }) });
  return out;
}

// How many px a box is off from each relation to another. sameRow: the shorter of the two shares at least half its height.
const apart = (from, to) => (a, b) => Math.abs((a[from] + a[to]) / 2 - (b[from] + b[to]) / 2);
const RELATIONS = {
  leftOf: (a, b) => a.right - b.x,
  rightOf: (a, b) => b.right - a.x,
  above: (a, b) => a.bottom - b.y,
  below: (a, b) => b.bottom - a.y,
  sameRow: (a, b) => Math.min(a.height, b.height) / 2 - (Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y)),
  alignedLeft: apart('x', 'x'),
  alignedRight: apart('right', 'right'),
  alignedTop: apart('y', 'y'),
  alignedBottom: apart('bottom', 'bottom'),
  centredX: apart('x', 'right'),
  centredY: apart('y', 'bottom'),
};
const RELATION_PX = 1; // the default tolerance: a browser rounds

// The rules of an sf_measure aim and its expect, which a route meets before its first step.
function checkExpect({ expect, ...aim }) {
  const { path, value, relations, to } = expect ?? {};
  oneAim(aim, { nth: !!relations }); // with any expect or none: a row beside a selector would be left out in silence
  // A frame is where to look, so alone it would measure the body inside, whose box is not the iframe's.
  for (const [who, x] of [...(relations ? [['the call', aim]] : []), ['expect.to', to]]) {
    if (x?.frame && x.name == null && x.text == null && !x.selector) throw new SfUiError('BAD_ARGS', `${who} gives a frame and no element in it: name one, or for the iframe itself give its selector in place of frame`, { expect });
  }
  for (const [who, x] of [['the call', aim], ...(to ? [['expect.to', to]] : [])]) {
    if (x.selector === '' || (x.name == null && x.text == null && !x.selector && !['lwcApiName', 'inModal', 'frame'].some((k) => x[k]))) throw new SfUiError('BAD_ARGS', `${who} names no element: give it a name, a text or a selector, or a component${who === 'the call' && !relations ? ', modal or iframe' : ' or modal'} to measure`, { selector: x.selector, expect });
  }
  if (!expect) return;
  const related = relations || to;
  if (related ? !relations || !to || path !== undefined || value !== undefined : path === undefined || value === undefined) throw new SfUiError('BAD_ARGS', 'give expect.path with value, or expect.relations with to', { expect });
  if (related) oneAim(to, { who: 'expect.to' });
  for (const [who, x] of related ? [['the call', aim], ['expect.to', to]] : []) {
    if (x.name == null && x.text == null && !x.selector && ['role', 'row', 'column', 'nth'].some((k) => x[k] != null)) throw new SfUiError('BAD_ARGS', `${who} gives role, row, column or nth with no name, text or selector, which aims at the whole component: give one`, { expect });
  }
  // A component is looked for on a record page, which to has no key for; inModal goes before it.
  if (to?.lwcApiName && !to.inModal && !aim.recordId) throw new SfUiError('BAD_ARGS', `expect.to gives the component ${to.lwcApiName} and the call gives no recordId, the record page it is looked for on: give the call its recordId`, { expect });
}

// Every match held to all the relations, each to the one element at out.to. One with no box, or that CSS hides, holds none.
function expectRelations(out, { relations, tolerance = RELATION_PX }) {
  const { to, elements, count } = out;
  const unread = count - elements.length;
  const said = (e) => `${e.tag}${e.label ? ` "${e.label}"` : ''}`;
  const unseen = (e) => e.hidden || !(e.rect.width > 0 && e.rect.height > 0);
  const widened = (r) => r !== 'sameRow'; // it takes no tolerance
  const off = (r, e) => Math.round(RELATIONS[r](e.rect, to.rect) * 100) / 100;
  const misses = elements.flatMap((e, element) => {
    const failed = relations.filter((r) => unseen(e) || unseen(to) || off(r, e) > (widened(r) ? tolerance : 0));
    return failed.length ? [{ e, element, failed }] : [];
  });
  if (count && !misses.length) {
    if (unread) throw new SfUiError('BAD_ARGS', `${count} elements match and only the first ${elements.length} were read, so the rest are not checked: narrow the selector`, { count, measured: elements.length });
    return out;
  }
  const [{ e, element, failed } = { failed: relations }] = misses;
  const blank = [e, to].find((x) => x && unseen(x));
  const why = !e ? `no element matches, so none is ${relations.join(', ')} to ${said(to)}`
    : blank ? `${said(blank)} has no box or is hidden by CSS, so it holds no relation`
    : `${said(e)} against ${said(to)}: ${failed.map((r) => `${r} is off by ${off(r, e)} px${widened(r) ? ` (tolerance ${tolerance} px)` : ''}`).join(', ')}`;
  throw new SfUiError('MEASURE_MISMATCH', `${why}${unread ? `; ${misses.length} of the ${elements.length} read fail, and ${unread} more match but were not read` : count > 1 ? `; ${misses.length} of ${count} matches fail` : ''}`, { expected: relations, failed, ...(failed.some(widened) && { tolerance }), ...(count > 1 && { element }), actual: { box: e?.rect ?? null, to: to.rect } });
}

const AIM = ['selector', 'name', 'role', 'text', 'row', 'column', 'nth', 'recordId', 'lwcApiName', 'lwcNth', 'inModal', 'frame', 'flexiPageApiName'];
const pick = (args, keys) => Object.fromEntries(keys.filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
// The one condition of an sf_wait, as its check names it: a retry with another aim is the same check.
const waited = ({ text, gone, exact, stays }) => (gone || exact || stays ? { text, ...(gone && { gone: true }), ...(exact && { exact: true }), ...(stays && { stays: true }) } : text);
// The record a call makes, or null: a tool that does not check, or an error that is not a check outcome.
function map(tool, args, out, err) {
  const code = err && err.code; // a raw Playwright TimeoutError has none: the thing was never looked for
  if (!checking(tool, args) || (err && code !== CANNOT_TELL && !FAIL[tool].includes(code))) return null;
  const pass = code === CANNOT_TELL ? null : !err;
  const got = (err ? err.evidence : out) || {};
  const doubt = pass === null && { weak: true, reason: `cannot tell: ${got.unknown}` };
  const make = (oracle, expected, actual, target, extra) => ({ tool, oracle, ...(target && { target }), expected, actual, pass, ...extra });
  if (tool === 'sf_assert_field') {
    // A field the page does not show fails as ui null, with hidden saying whether a copy is in the page (2026-11-11).
    const actual = code === 'FIELD_NOT_SHOWN' ? { ui: null, notShown: true, hidden: !!got.hidden }
      : Object.fromEntries(['api', 'apiDisplay', 'ui'].filter((k) => k in got).map((k) => [k, got[k]]));
    // Outside the key: the object and assert's api verdict for explain, the other field shown for the reader. A pass has none to give.
    return make(args.via || 'both', args.expected, actual, pick(args, ['recordId', 'field']), pick(got, ['object', 'apiOk', 'shows']));
  }
  if (tool === 'sf_api') {
    // Nothing at the path is actual null with missing true, a flag no value the API returns can imitate.
    const missing = !pass && got.actual === undefined;
    return make('api', args.expect.equals, pass ? args.expect.equals : got.actual ?? null, { path: args.path, as: args.as || 'user', at: args.expect.path }, missing && { missing: true });
  }
  if (LAYOUT.includes(tool)) {
    const { path, value, tolerance, relations, to } = args.expect;
    const drawn = { ...pick(got, ['density']), ...doubt }; // latest puts the density in the key
    // The same relations in another order are one check; box is the first match's, or the one that failed.
    if (relations) return make('layout', [...new Set(relations)].sort(), pass ? { box: out.elements[0].rect, to: out.to.rect, ...(out.count > 1 && { count: out.count }) } : got.actual, { ...pick(args, AIM), to, tolerance: tolerance ?? RELATION_PX }, drawn);
    // The aim is in the key: a pass on one element must not replace a fail on another that shares the path.
    return make('layout', value, pass ? at(out, path) ?? null : got.actual ?? null, { ...pick(args, AIM), path, ...(tolerance && { tolerance }) }, drawn);
  }
  if (tool === 'sf_press') {
    const reached = code !== 'NOT_REACHED';
    return make('rendered', { reached: true, ...(args.focusShows && { focusShows: true }) }, { reached, ...pick(got, ['presses', 'stops', 'focusShows', 'shownBy', 'offPage']) }, { key: args.key, ...args.to }, doubt);
  }
  if (tool === 'sf_prototype') {
    // ignored rides outside the key, as more sample data named is the same check; only is in it, so a part never replaces the whole.
    // An element that the focus or a hidden dialog kept from being compared leaves the whole not proved.
    const open = pass && got.notCompared && { weak: true, reason: `notCompared: ${got.notCompared} elements were not compared, as unread says` };
    return make('prototype', 'as the prototype draws it', pick(got, ['compared', 'passed', 'notCompared', 'failed', 'moreFailed', 'unread', 'moreUnread']), pick(args, ['path', 'root', 'press', 'text', 'only', ...AIM]), { ...pick(got, ['ignored']), ...doubt, ...open });
  }
  if (tool === 'sf_wait') {
    const cond = waited(args);
    const actual = pass ? (args.any ? (got.matched ? { ...got.matched, ...pick(got, ['found']) } : null) : got.found ?? cond) : code === 'TEXT_COVERED' ? { covered: got.covered } : code === 'TEXT_LEFT' ? pick(got, ['afterMs', 'coveredBy', 'movedTo']) : null; // covered: the text was there, under a layer; afterMs: it showed for so long
    // An error toast that a condition with no type met does not show that the wait meant the error.
    const met = pass && args.any && got.matched;
    const untyped = met && met.toast != null && met.type === 'error' && !args.any[met.index]?.type;
    // A re-aimed wait is one check, so of its aim only lwcNth is in the key; what it could not see rides outside it.
    // ponytail: the same text in two components can let a pass in one hide a fail in the other; key by the resolved scope if that matters.
    const reason = untyped ? 'met by an error toast, and the condition names no type' : got.cutShort ? `timeoutMs ended the ${GONE_MS / 1_000} s look for a text that was not there`
      : got.maybeUnsaved && 'only a box shows the text, and what it holds is possibly not saved: read it with sf_api or sf_assert_field';
    return make('rendered', args.any || cond, actual, args.lwcNth && { lwcNth: args.lwcNth }, { ...pick(got, ['neverSeen', 'neverSeenSince', 'coverUnchecked', 'inBox', 'maybeUnsaved']), ...(reason && { weak: true, reason }) });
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

module.exports = { CANNOT_TELL, noteAccess, accessOf, samePersona, keyed, words, decide, isPx, LAYOUT, told, at, AIM, RELATIONS, RELATION_PX, checkExpect, checkPress, checking, sized, expectFocus, expectRelations, expectReading, record, proves, SAVES_DENSITY, weak, ledger, noteError, noteApex, free, sweep, begin, finish, latest, drain, recorded, waited, map, FAIL };
