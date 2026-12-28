'use strict';

// Cuts a read to what a tester can afford. Only what the model is shown is cut: expect, a saved route and a {{stepN.path}}
// read the whole answer. A cut never hides that something exists: each key stays, and the cut names the named items it left out.

// About 2,700 tokens. Past it, a second narrower call costs less than carrying the rest through every later turn.
const READ_CHARS = 8000;
const SMALL = 40; // a value this short is never cut
const SHARE = 200; // the least room worth a part of a value; with less for each key, whole values are kept while they fit
const CUT = '(cut)';
const PARTS = 5; // the cuts a result lists, the outer ones first

const size = (v) => (v === undefined ? 0 : JSON.stringify(v).length);
const join = (...keys) => keys.filter((k) => k !== '').join('.');
// The name a tester would look an item up by, such as a field of a describe or an action of a list.
const nameOf = (item) => [item?.name, item?.apiName].find((n) => typeof n === 'string');

const list = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

// v within about room characters, each cut told to cuts as { at, shown, of, unit }.
function part(v, room, at, cuts) {
  if (v === null || !['object', 'string'].includes(typeof v) || size(v) <= Math.max(room, SMALL)) return v;
  if (typeof v === 'string') {
    const shown = Math.max(room, SMALL);
    cuts.push({ at, shown, of: v.length, unit: 'characters' });
    return `${v.slice(0, shown)}…`;
  }
  if (Array.isArray(v)) {
    const out = [];
    let left = room;
    while (out.length < v.length && size(v[out.length]) + 1 <= left) { left -= size(v[out.length]) + 1; out.push(v[out.length]); }
    if (!out.length) out.push(part(v[0], room, join(at, 0), cuts)); // one item larger than the room: a part of it
    const names = v.slice(out.length).map(nameOf).filter(Boolean);
    if (out.length < v.length) cuts.push({ at, shown: out.length, of: v.length, unit: 'items', ...(names.length && { leftOut: list(names.join(', '), room * 2) }) });
    return out;
  }
  // Smallest first, so a count or a flag beside a long list is whole; the keys then go back in their own order.
  const sizes = Object.fromEntries(Object.keys(v).map((k) => [k, size(v[k])]));
  const keys = Object.keys(v).sort((a, b) => sizes[a] - sizes[b]);
  const kept = {};
  let left = room;
  keys.forEach((k, i) => {
    const share = left / (keys.length - i); // the last key takes what is left
    if (sizes[k] <= Math.max(SMALL, share >= SHARE ? share : left)) kept[k] = v[k];
    else if (share >= SHARE || (i === keys.length - 1 && left > SMALL)) kept[k] = part(v[k], Math.floor(share), join(at, k), cuts);
    else kept[k] = CUT;
    left -= size(kept[k]) + k.length + 4;
  });
  const whole = keys.filter((k) => kept[k] !== CUT).length;
  if (whole < keys.length) cuts.push({ at, shown: whole, of: keys.length, unit: 'values' });
  return Object.fromEntries(Object.keys(v).map((k) => [k, kept[k]]));
}

// { value, cuts }: cuts is empty, and value is v itself, when v fits.
function fit(v, room = READ_CHARS) {
  const cuts = [];
  const value = size(v) <= room ? v : part(v, room, '', cuts);
  const depth = ({ at }) => (at ? at.split('.').length : 0);
  return { value, cuts: cuts.sort((a, b) => depth(a) - depth(b)) };
}

// A query's row repeats its object and its own URL under attributes: about 60 characters or more that its Id already says.
// A row with no Id keeps them, since the URL is then its only id, and so does a parent row, whose type can differ by row.
function bare(row) {
  if (!row?.attributes?.type || !(row.Id || row.attributes.type === 'AggregateResult')) return row;
  const { attributes, ...own } = row;
  return own;
}

// An sf_api answer as the model is shown it. cut comes first, so it is read before what it is about.
function answer(whole) {
  const out = Array.isArray(whole?.records) && whole.records.some((r) => bare(r) !== r) ? { ...whole, records: whole.records.map(bare) } : whole;
  const { value, cuts } = fit(out);
  if (!cuts.length) return out;
  return { cut: { characters: size(out), parts: cuts.slice(0, PARTS), ...(cuts.length > PARTS && { moreParts: cuts.length - PARTS }), next: 'This is part of the answer: a row, field or value that is not here can still exist. Ask for less (fewer fields, a WHERE, a LIMIT, one record), or check one value with expect, which reads the whole answer.' }, ...value };
}

// sf_apex's calls: none is left out, and the room is shared between them, so what each call sent and got is cut, not that it ran.
function calls(out) {
  if (!out.calls || size(out) <= READ_CHARS) return out;
  const room = Math.max(SHARE, Math.floor(READ_CHARS / out.calls.length / 2));
  return { ...out, calls: out.calls.map((c) => {
    const params = fit(c.params, room);
    const error = fit(c.error, room);
    const cut = [...params.cuts.map((x) => ({ ...x, at: join('params', x.at) })), ...error.cuts.map((x) => ({ ...x, at: join('error', x.at) }))];
    return { ...c, params: params.value, error: error.value, ...(cut.length && { cut: cut.slice(0, PARTS) }) };
  }) };
}

module.exports = { READ_CHARS, size, fit, answer, calls };
