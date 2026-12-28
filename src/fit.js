'use strict';

// Cuts a read to what a tester can afford. Only what the model is shown is cut: expect, a saved route and a {{stepN.path}}
// read the whole answer. Each cut is listed with how much is shown of how much, and names what a tester could look for.

// About 2,700 tokens. Past it, a second narrower call costs less than carrying the rest through every later turn.
const READ_CHARS = 8000;
const TEXT = 60; // the least room worth a part of a text
const PART = 200; // and a part of a list or an object
const PARTS = 5; // the cuts a result lists, the outer ones first

const size = (v) => (v === undefined ? 0 : JSON.stringify(v).length);
const join = (...keys) => keys.filter((k) => k !== '').join('.');
// The name a tester would look a described item up by, such as a field of a describe or an action of a list.
const nameOf = (item) => [item?.name, item?.apiName].find((n) => typeof n === 'string');

// The start of a text whose JSON, escapes included, is within room characters.
function head(text, room) {
  let n = Math.min(text.length, room);
  for (let is; n > 0 && (is = size(text.slice(0, n))) > room;) n = Math.min(n - 1, Math.floor((n * room) / is));
  return text.slice(0, Math.max(n, 0));
}
// The names of what is left out, within room, and how many more there are.
function listed(names, room) {
  let n = 0;
  for (let used = 0; n < names.length && (used += names[n].length + 2) <= room; n++);
  return { ...(n && { leftOut: names.slice(0, n).join(', ') }), ...(n < names.length && { notNamed: names.length - n }) };
}

// v within room characters, each cut told to cuts as { at, shown, of, unit }. undefined: no part of it is worth the room.
function part(v, room, at, cuts) {
  if (size(v) <= room) return v;
  if (typeof v === 'string') {
    if (room < TEXT) return undefined;
    const kept = head(v, room - 1);
    cuts.push({ at, shown: kept.length, of: v.length, unit: 'characters' });
    return `${kept}…`;
  }
  if (typeof v !== 'object' || room < PART) return undefined;
  const list = Array.isArray(v);
  const names = list ? v.map(nameOf) : Object.keys(v);
  // Room for the names is set aside first, so what is shown and what is named share the one room.
  const forNames = names.some(Boolean) ? Math.floor(room / 3) : 0;
  let left = room - 2;
  if (list) {
    const out = [];
    left -= forNames;
    // The list ends at the first ordinary item with no room. One large by itself is shown in part, in half of what is left
    // unless it is the last, so it does not hide the ones after it.
    for (const [i, item] of v.entries()) {
      if (size(item) >= left && size(item) <= room / 4) break;
      const kept = part(item, Math.floor(size(item) < left || i === v.length - 1 ? left - 1 : left / 2), join(at, i), cuts);
      if (kept === undefined) break;
      out.push(kept);
      left -= size(kept) + 1;
    }
    if (out.length < v.length) cuts.push({ at, shown: out.length, of: v.length, unit: 'items', ...listed(names.slice(out.length).filter(Boolean), forNames) });
    return out;
  }
  const cost = (k) => size(k) + 2;
  const kept = {};
  const many = room / names.length < (Object.values(v).some((x) => x && typeof x === 'object') ? PART : TEXT);
  if (many) left -= forNames;
  // Few keys share the room, the smallest first, so a count or a flag beside a long list is whole. Many keys are kept
  // whole in their own order while they fit, since a share of the room each would show no value.
  const order = many ? names : [...names].sort((a, b) => size(v[a]) - size(v[b]));
  order.forEach((k, i) => {
    const share = Math.floor(many ? left : left / (order.length - i)) - cost(k);
    const value = many && size(v[k]) > share ? undefined : part(v[k], share, join(at, k), cuts);
    if (value !== undefined) { kept[k] = value; left -= size(value) + cost(k); }
  });
  const gone = names.filter((k) => !(k in kept));
  if (gone.length) cuts.push({ at, shown: names.length - gone.length, of: names.length, unit: 'values', ...listed(gone, forNames) });
  return Object.fromEntries(names.filter((k) => k in kept).map((k) => [k, kept[k]]));
}

// { value, cuts }: cuts is empty, and value is v itself, when v fits.
function fit(v, room = READ_CHARS) {
  const cuts = [];
  const value = part(v, room, '', cuts);
  const depth = ({ at }) => (at ? at.split('.').length : 0);
  return { value, cuts: cuts.sort((a, b) => depth(a) - depth(b)) };
}
const told = (cuts) => ({ parts: cuts.slice(0, PARTS), ...(cuts.length > PARTS && { moreParts: cuts.length - PARTS }) });

// A query's row repeats its object and its own URL under attributes: about 60 characters or more that its Id already says.
// A row with no Id keeps them, since the URL is then its only id, and so does a parent row, whose type can differ by row.
function bare(row) {
  if (!row || typeof row !== 'object') return row;
  const said = row.attributes?.type && (row.Id || row.attributes.type === 'AggregateResult');
  const own = Object.entries(row).filter(([k]) => !said || k !== 'attributes').map(([k, v]) => [k, rowsBare(v)]);
  return said || own.some(([k, v]) => v !== row[k]) ? Object.fromEntries(own) : row;
}
// A query answer, or the child rows a subquery gives in the same shape.
function rowsBare(v) {
  if (!Array.isArray(v?.records)) return v;
  const records = v.records.map(bare);
  return records.some((r, i) => r !== v.records[i]) ? { ...v, records } : v;
}

// An sf_api answer as the model is shown it. cut comes first, so it is read before what it is about.
function answer(whole) {
  const out = rowsBare(whole);
  const { value, cuts } = fit(out);
  if (!cuts.length) return out;
  return { cut: { characters: size(out), ...told(cuts), next: 'This is part of the answer: a row, field or value that is not here can still exist. Ask for less (fewer fields, a WHERE, a LIMIT, one record), or check one value with expect, which reads the whole answer.' }, ...value };
}

// sf_apex's calls. Every call is listed with its class, method, state and time; what it sent and got shares the room, a
// failed call first. only: the index of one call, which then has the whole room.
const RETURNED = 300; // characters of a return value beside other calls
const FAILED = 2000; // the room a failed call gets before the others share
function calls({ calls: all, ...rest }, only) {
  const rows = all.map(({ classname, method, state, ms, ...body }, i) => ({ i, ran: { classname, method, state, ms }, body, failed: state !== 'SUCCESS' }));
  const shown = [];
  let left = READ_CHARS - rows.reduce((n, r) => n + size(r.ran), 0);
  const order = [...rows].sort((a, b) => b.failed - a.failed || size(a.body) - size(b.body));
  order.forEach(({ i, ran, body, failed }, n) => {
    const cuts = [];
    const own = only === undefined && typeof body.returnValue === 'string' ? { ...body, returnValue: part(body.returnValue, RETURNED, 'returnValue', cuts) } : body;
    const share = left / (order.length - n);
    const got = fit(own, Math.max(TEXT, Math.floor(failed ? Math.min(left, Math.max(share, FAILED)) : share)));
    // No room for a part: the keys it had are named, so a call never looks as if it sent nothing.
    if (got.value === undefined) got.cuts.push({ at: '', shown: 0, of: Object.keys(own).length, unit: 'values', leftOut: Object.keys(own).join(', ') });
    left -= size(got.value);
    const each = [...got.cuts, ...cuts].map((c) => `${c.at || 'values'}: ${c.shown} of ${c.of} ${c.unit}${c.leftOut ? `, left out ${c.leftOut}` : ''}`);
    shown[i] = { ...ran, ...got.value, ...(each.length && { cut: each.slice(0, PARTS) }) };
  });
  return { ...(only === undefined && shown.some((c) => c.cut) && { cut: { next: 'Some calls are shown in part, each with its own cut. For one with the whole room, read again with call: its place in this list, from 0.' } }), ...rest, calls: shown };
}

// A check that compared a large value holds that value: a part of it, on the check itself.
const CHECKED = 1000;
function checked(out) {
  if (!out.checks) return out;
  return { ...out, checks: out.checks.map((c) => {
    const { value, cuts } = fit(c.actual, CHECKED);
    return cuts.length ? { ...c, actual: value, cut: told(cuts.map((x) => ({ ...x, at: join('actual', x.at) }))) } : c;
  }) };
}

module.exports = { READ_CHARS, size, head, told, fit, answer, calls, checked };
