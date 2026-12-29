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

// The room a cut list or object has left. The names of what is left out may take a third of it, and what they do not need goes
// back to the values.
function purse(names, room) {
  const most = Math.floor(room / 3);
  let left = room - 2;
  let toName = names.reduce((n, k) => n + k.length + 2, 0);
  return { most, free: () => left - Math.min(most, toName), take: (chars, name) => { left -= chars; toName -= name ? name.length + 2 : 0; } };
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
  return Array.isArray(v) ? partOfList(v, room, at, cuts) : partOfObject(v, room, at, cuts);
}
function partOfList(v, room, at, cuts) {
  const out = [];
  const names = v.map(nameOf);
  const { most, free, take } = purse(names.filter(Boolean), room);
  // The list ends at the first ordinary item with no room. One large by itself is shown in part, in half of what is left
  // unless it is the last, so it does not hide the ones after it.
  for (const [i, item] of v.entries()) {
    const left = free();
    if (size(item) >= left && size(item) <= room / 4) break;
    const kept = part(item, Math.floor(size(item) < left || i === v.length - 1 ? left - 1 : left / 2), join(at, i), cuts);
    if (kept === undefined) break;
    out.push(kept);
    take(size(kept) + 1, names[i]);
  }
  if (out.length < v.length) cuts.push({ at, shown: out.length, of: v.length, unit: 'items', ...listed(names.slice(out.length).filter(Boolean), most) });
  return out;
}
// The room each key may take, its name included, when those that need less leave the rest to those that need more.
function level(costs, room) {
  let left = room;
  for (const [i, c] of [...costs].sort((a, b) => a - b).entries()) { if (c > left / (costs.length - i)) return left / (costs.length - i); left -= c; }
  return Infinity;
}
function partOfObject(v, room, at, cuts) {
  const names = Object.keys(v);
  const key = (k) => size(k) + 2;
  const cost = (k) => size(v[k]) + key(k);
  const each = level(names.map(cost), room - 2);
  const over = names.filter((k) => cost(k) > each);
  const least = (x) => (typeof x === 'string' ? TEXT : x && typeof x === 'object' ? PART : Infinity);
  const kept = {};
  // Room for a part of each large value: every key is shown.
  if (over.every((k) => each - key(k) >= least(v[k]))) for (const k of names) kept[k] = part(v[k], Math.floor(cost(k) > each ? each - key(k) : size(v[k])), join(at, k), cuts);
  else {
    // Too many large values for that: whole ones in their own order while they fit, then a part of one that is large by
    // itself, and the rest by name.
    const { most, free, take } = purse(names, room);
    const put = (k, value) => { if (value !== undefined) { kept[k] = value; take(size(value) + key(k), k); } };
    for (const k of names) if (cost(k) <= free()) put(k, v[k]);
    const next = names.find((k) => !(k in kept));
    if (size(v[next]) > room / 4 && free() - key(next) >= least(v[next])) put(next, part(v[next], Math.floor(free() - key(next)), join(at, next), cuts));
    const gone = names.filter((k) => !(k in kept));
    if (gone.length) cuts.push({ at, shown: names.length - gone.length, of: names.length, unit: 'values', ...listed(gone, most) });
  }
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
// What a failed check found, which can be the rows, one row or the answer.
const found = (v) => (Array.isArray(v) ? v.map(bare) : bare(rowsBare(v)));

// An sf_api answer as the model is shown it. cut comes first, so it is read before what it is about.
function answer(whole) {
  const out = rowsBare(whole);
  const { value, cuts } = fit(out);
  if (!cuts.length) return out;
  return { cut: { characters: size(out), ...told(cuts), next: 'This is part of the answer: a row, field or value that is not here can still exist. Ask for less (fewer fields, a WHERE, a LIMIT, one record), or check one value with expect, which reads the whole answer.' }, ...value };
}

// A failed expect's evidence, whose actual can be as large as the answer.
const evidence = (ev) => answer('actual' in ev ? { ...ev, actual: found(ev.actual) } : ev);

// A failed call's error, its message first: that is what the call is read for. undefined: no room for any of it.
function why(error, room, cuts) {
  if (size(error) <= room) return error;
  const [first, ...others] = Array.isArray(error) ? error : [];
  if (typeof first?.message !== 'string') { const own = []; const kept = part(error, room, 'error', own); if (!size(kept) || !kept.length) return undefined; cuts.push(...own); return kept; }
  let left = room - 4; // the brackets
  const kept = {};
  const gone = [];
  for (const [k, v] of [['message', first.message], ...Object.entries(first).filter(([name]) => name !== 'message')]) {
    const value = part(v, Math.floor(left - size(k) - 2), `error.0.${k}`, cuts);
    if (value === undefined) { gone.push(k); continue; }
    kept[k] = value;
    left -= size(value) + size(k) + 2;
  }
  if (kept.message === undefined) return undefined;
  if (gone.length) cuts.push({ at: 'error.0', shown: Object.keys(kept).length, of: Object.keys(first).length, unit: 'values', leftOut: gone.join(', ') });
  if (others.length) cuts.push({ at: 'error', shown: 1, of: error.length, unit: 'items' });
  return [kept];
}

// sf_apex's calls. Every call is listed with its class, method, state and time; what it sent and got shares the room, which
// a failed call takes from first. only: one call was asked for, which then has the whole room.
const RETURNED = 300; // characters of a return value beside other calls
const FAILED = 2000; // the most a failed call takes before the others share
const LINE = 60; // what the line that says a value is cut takes
const WHY = 250; // and the least its error gets, while there is room: an even share of many would show no message
const line = (c) => `${c.at || 'values'}: ${c.shown} of ${c.of} ${c.unit}${c.leftOut ? `, left out ${c.leftOut}` : ''}${c.notNamed ? ` and ${c.notNamed} more` : ''}`;
function calls({ calls: all, ...rest }, only = false) {
  const rows = all.map(({ classname, method, state, ms, ...body }, i) => ({ i, ran: { classname, method, state, ms }, body, failed: state !== 'SUCCESS' }));
  const shown = [];
  const most = only ? Infinity : RETURNED;
  let left = READ_CHARS - rows.reduce((n, r) => n + size(r.ran), 0);
  const fits = rows.reduce((n, { body: { returnValue, ...sent } }) => n + size(sent) + Math.min(size(returnValue), most + LINE), 0) <= left;
  let failures = rows.filter((r) => r.failed).length;
  const order = [...rows].sort((a, b) => b.failed - a.failed || size(a.body) - size(b.body));
  order.forEach(({ i, ran, body: { error, returnValue, ...sent }, failed }, n) => {
    const share = fits ? Infinity : Math.max(left / (order.length - n), failed ? Math.min(FAILED, left / failures--) : 0, 0);
    const [ofError, ofReturn] = [[], []];
    const failure = error === undefined ? undefined : why(error, Math.floor(Math.max(share, Math.min(left, WHY))), ofError);
    const room = share - size(failure) - (size(all[i]) - size(ran) > share ? LINE : 0);
    const got = returnValue === undefined ? undefined : part(returnValue, Math.floor(Math.min(most, Math.max(room - size(sent), room / 2))), 'returnValue', ofReturn);
    const more = fit(sent, Math.floor(Math.max(room - size(got), TEXT)));
    // No room for a part: what the call held is named, so it never looks as if it sent nothing.
    const gone = [...(error !== undefined && failure === undefined ? ['error'] : []), ...(more.value === undefined ? Object.keys(sent) : []), ...(returnValue !== undefined && got === undefined ? ['returnValue'] : [])];
    if (gone.length) more.cuts.push({ at: '', shown: Object.keys(all[i]).length - gone.length, of: Object.keys(all[i]).length, unit: 'values', leftOut: gone.join(', ') });
    const lines = [...ofError, ...more.cuts, ...ofReturn].map(line);
    const cut = lines.length > PARTS ? [...lines.slice(0, PARTS), `and ${lines.length - PARTS} more`] : lines;
    const own = { ...(failure !== undefined && { error: failure }), ...more.value, ...(got !== undefined && { returnValue: got }), ...(cut.length && { cut }) };
    left -= size(own);
    shown[i] = { ...ran, ...own };
  });
  return { ...(!only && shown.some((c) => c.cut) && { cut: { next: 'Some calls are shown in part, each with its own cut. For one with the whole room, read again with call: its place in this list, from 0.' } }), ...rest, calls: shown };
}

// A check that compared a large value holds that value: a part of it, on the check itself.
const CHECKED = 1000;
function checked(out) {
  if (!out.checks) return out;
  return { ...out, checks: out.checks.map((c) => {
    const actual = found(c.actual);
    const { value, cuts } = fit(actual, CHECKED);
    if (!cuts.length) return actual === c.actual ? c : { ...c, actual };
    return { ...c, actual: value, cut: told(cuts.map((x) => ({ ...x, at: join('actual', x.at) }))) };
  }) };
}

module.exports = { READ_CHARS, size, head, told, fit, answer, evidence, calls, checked };
