'use strict';

// UI combinations with a checked route on the fixture org (combinations.json), so a tester replays a known route with
// sf_run_route instead of exploring; test/combinations.test.js replays them all, so a stale route goes red.
// The session's sf_start catalogue (the server passes it as file), else SF_TESTER_COMBINATIONS, names a catalogue of the user's own org (same shape) read instead; not there yet is empty.
const fs = require('node:fs');
const path = require('node:path');
const { SfUiError } = require('./errors');
const validity = require('./validity');
const { idsIn } = require('./nav');
const { size, fit, told, READ_CHARS } = require('./fit');

const BUNDLED = path.join(__dirname, 'combinations.json');
// A session's own catalogue is sf_start's, kept on its ledger by the server and passed as file; this is the one with none.
const ownFile = () => process.env.SF_TESTER_COMBINATIONS || undefined; // empty is unset, so a default parameter applies
const defaultFile = () => ownFile() || BUNDLED;
const FILES = { sf_verify_checks: ['checksFile', 'project'], sf_prototype: ['path'] }; // the arguments of a step that name a local file
// The one place they change form: stored relative to the catalogue's folder, loaded absolute.
function checkPaths(route, file, store = false) {
  const dir = path.dirname(path.resolve(file));
  const to = store ? (p) => (path.isAbsolute(p) ? path.relative(dir, p) || '.' : p) : (p) => path.resolve(dir, p);
  return route.map((s) => (!Object.hasOwn(FILES, s.tool) ? s : {
    ...s, args: Object.fromEntries(Object.entries(s.args || {}).map(([k, v]) => [k, FILES[s.tool].includes(k) && typeof v === 'string' ? to(v) : v])) }));
}
// The local files that steps name, as the catalogue holds them.
const filesOf = (steps) => steps.flatMap((s) => (Object.hasOwn(FILES, s.tool) ? FILES[s.tool].map((k) => s.args?.[k]).filter((v) => typeof v === 'string') : []));
// Read on every call, so a route saved since the server started is listed.
const filled = (doc) => ({ placeholders: {}, combinations: [], candidates: [], ...doc });
function catalogue({ file = defaultFile() } = {}) {
  if (!fs.existsSync(file)) return filled();
  return filled(JSON.parse(fs.readFileSync(file, 'utf8')));
}

// Case, spaces and punctuation aside, so the sf-ui-inputs a tester reads off a component finds a task that says SF UI Inputs.
const has = (value, part) => !part || (value ?? '').toLowerCase().includes(part.toLowerCase()) || (!!slug(part) && slug(value ?? '').includes(slug(part)));

// Tested routes in combinations, routes a person has not promoted yet in candidates; both are listed, only tested replay.
function list({ component, container, file = defaultFile() } = {}) {
  const all = catalogue({ file });
  return [...all.combinations, ...all.candidates.map((c) => ({ ...c, status: 'candidate' }))].map((c) => (c.route ? { ...c, route: checkPaths(c.route, file), ...(c.cleanup && { cleanup: checkPaths(c.cleanup, file) }) } : c))
    .filter((c) => [c.component, c.id, c.task, c.requirement].some((v) => has(v, component)) && has(c.container, container));
}

// The whole catalogue in a read a tester can afford: each component (the id before @) once, with its interaction and
// the containers (the slug after @) its route is tested in, a note beside a slug whose interaction differs, a legend
// of the slugs, and the candidates apart. An id is component@slug, and a persona's route ends the slug with ~persona.
function index(entries) {
  const components = {};
  const containers = {};
  for (const c of entries.filter((e) => e.status === 'tested')) {
    const [name, slug] = c.id.split('@');
    const it = (components[name] ??= { does: c.interaction, in: [] });
    it.in.push(c.interaction === it.does ? slug : `${slug} (${c.interaction})`);
    containers[slug] ??= c.container;
  }
  const candidates = entries.filter((e) => e.status !== 'tested').map(({ id, interaction }) => ({ id, interaction }));
  return { components, containers, candidates };
}

// What a filter found, in a read a tester can afford: whole while it fits; past that, the entry whose id was given stays
// whole and any other keeps what a tester picks it by, or, when even that is too much, the index.
function afford({ combinations: entries, placeholders }, id) {
  const needed = (list) => Object.fromEntries(Object.entries(placeholders).filter(([k]) => list.some((e) => e.needs?.includes(k))));
  if (entries.length < 2 || size(entries) + size(placeholders) <= READ_CHARS) return { combinations: entries, placeholders };
  if (size(entries) + size(needed(entries)) <= READ_CHARS) return { combinations: entries, placeholders: needed(entries) };
  const isIt = (e) => slug(e.id) === slug(id ?? ''); // as list() finds it, case and punctuation aside
  const exact = entries.filter(isIt);
  const others = entries.filter((e) => !isIt(e));
  const next = `Too many routes match to give whole${exact.length ? `; ${exact[0].id} is` : ''}. Pass the id of the one you need (component@container) as component for its route.`;
  const brief = others.map((e) => ({ id: e.id, task: e.task, ...(e.requirement && { requirement: e.requirement }), needs: e.needs, status: e.status }));
  if (size(brief) + size(needed(entries)) <= READ_CHARS) return { cut: { routes: entries.length, next }, combinations: [...exact, ...brief], placeholders: needed(entries) };
  // The index, or only each component's containers when that is too much too: the two halves of an id come before what a route does.
  const all = index(others);
  const ids = size(all) <= READ_CHARS ? all : { components: {}, candidates: all.candidates.map((c) => c.id) };
  if (ids !== all) for (const { id } of others.filter((e) => e.status === 'tested')) { const [name, ...container] = id.split('@'); (ids.components[name] ??= []).push(...(container.length ? [container.join('@')] : [])); }
  const { value, cuts } = fit(ids);
  return { cut: { routes: entries.length, ...(cuts.length && told(cuts)), next }, combinations: exact, ...value, placeholders: needed(exact) };
}

// Each placeholder's description, as an agent reads it: the object form (how a replay makes it) shows its about.
const describe = (placeholders) => Object.fromEntries(Object.entries(placeholders).map(([k, v]) => [k, typeof v === 'string' ? v : v.about]));

// The route with every {{name}} replaced by the run's value; a placeholder with no value is BAD_ARGS, never sent.
// placeholders: the catalogue in use, listed in that error; the default catalogue's when not given.
function fill(route, values, placeholders) {
  const missing = new Set();
  const text = JSON.stringify(route).replace(/\{\{(\w+)\}\}/g, (_, k) => (k in values ? JSON.stringify(String(values[k])).slice(1, -1) : (missing.add(k), '')));
  if (missing.size) throw new SfUiError('BAD_ARGS', `no value for ${[...missing].join(', ')}`, { missing: [...missing], placeholders: describe(placeholders || catalogue().placeholders) });
  return JSON.parse(text);
}

// The bundled fixture file, by inode, so another case of the name, a link or a hard link to it is it too.
function bundled(file) {
  const at = fs.statSync(file, { throwIfNoEntry: false });
  const fixture = fs.statSync(BUNDLED);
  return !!at && at.ino === fixture.ino && at.dev === fixture.dev;
}
// A save rewrites the file whole, so one that is there must be a catalogue: a JSON object of a catalogue's keys only,
// placeholders an object, its lists lists. Gives { doc }, or { why } it is not one; a file that cannot be read throws as it is.
const LISTS = ['combinations', 'candidates', 'replaced'];
function readOwn(file) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e instanceof SyntaxError) return { why: `is not valid JSON: ${e.message}` }; throw e; }
  const fits = doc?.constructor === Object && Object.keys(doc).every((k) => ['about', 'placeholders', ...LISTS].includes(k))
    && LISTS.every((k) => doc[k] === undefined || Array.isArray(doc[k])) && (doc.placeholders === undefined || doc.placeholders?.constructor === Object);
  return fits ? { doc } : { why: 'is not a route catalogue (a JSON object of about, placeholders, combinations, candidates and replaced only, placeholders an object, its lists lists)' };
}
// The user's own catalogue, never the bundled fixture one, which only fixture routes go into.
const own = (file) => {
  if (!file || bundled(file)) throw new SfUiError('NO_CATALOGUE', 'pass catalogue to sf_start (or set SF_TESTER_COMBINATIONS) naming your own catalogue file to save routes; the bundled one holds only fixture routes', { file });
  if (!fs.existsSync(file)) return filled();
  const { doc, why } = readOwn(file);
  if (why) throw new SfUiError('NO_CATALOGUE', `${file} ${why}; name a new file or a catalogue`, { file });
  return filled(doc);
};
// How many entries carry an id across both lists: the one invariant save and promote keep is at most one.
const copies = (all, id) => [...all.combinations, ...all.candidates].filter((c) => c.id === id).length;
const write = (file, all) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(all, null, 2) + '\n');
};

// A route is identified by route + persona, so one route can be saved once per persona. The id carries it because every
// reader (--only, --baseline, sf_promote_route, JUnit) goes by id. No character here means anything in a regex.
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const personaId = (id, { profile, permissionSets }) => {
  const suffix = ['', slug(profile), ...permissionSets.map(slug)].join('~');
  return id.endsWith(suffix) ? id : `${id}${suffix}`;
};

// Each string in a step's args with its dotted path (fields.Name, expect.equals), where a record literal is looked for.
const argStrings = (v, at = []) => (typeof v === 'string' ? [[at.join('.'), v]] : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => argStrings(x, [...at, k])) : []);
// The record ids a route's steps hold as literals: a replay on another org, or after the record goes, cannot open them.
const literalIds = (route) => route.flatMap(({ tool, args }, step) => argStrings(args).flatMap(([arg, text]) => [...new Set(idsIn(text))].map((value) => ({ step, tool, arg, value, kind: 'id' }))));
// Whether a text holds a record's Name as a word of its own, so SQ1 is not found inside SQ10; save and promote both ask it.
// An sf_api path holds it URL-encoded (%27SQ1%27, SMOKE+TEST+1), so the decoded text is read too.
// Each escaped character is decoded alone (é is %C3%A9, one UTF-8 sequence), so a stray % or bad byte leaves the rest read.
const CHAR_ESCAPE = /%[0-7][0-9A-F]|%[C-D][0-9A-F]%[89AB][0-9A-F]|%E[0-9A-F](?:%[89AB][0-9A-F]){2}|%F[0-7](?:%[89AB][0-9A-F]){3}/gi;
const decoded = (text) => text.replace(/\+/g, ' ').replace(CHAR_ESCAPE, (c) => { try { return decodeURIComponent(c); } catch { return c; } });
const holdsName = (text, name) => { const re = new RegExp(`(?<![A-Za-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`); return re.test(text) || re.test(decoded(text)); };
const USE = {
  id: 'use a {{name}} placeholder listed in needs, or {{stepN.recordId}} when a step of the route returns it',
  name: 'the Name of a record this run created: use {{stepN.<path>}} to a step that returns it, such as an sf_api read\'s {{stepN.records.0.Name}}',
};
// One refusal names every literal, so fixing one leaves none unnamed. A record the run made whose id no step held is not caught by name.
const literalMessage = (hits) => `the route holds record literals a replay cannot reach: ${hits.map((h) => `step ${h.step} ${h.tool} ${h.arg} holds ${h.value}, ${h.kind === 'id' ? `a record Id: ${USE.id}` : USE.name}`).join('; ')} (a record the run made whose Id no step held is not caught by its Name)`;
const refuseLiterals = (hits, id) => { if (hits.length) throw new SfUiError('BAD_ARGS', literalMessage(hits), { id, literals: hits }); };

// Appends a route a tester just checked: a candidate, listed at once and replayed only once a person promotes it; or,
// promoted (auto mode), straight into the tested routes that replays and CI run.
// placeholders: new top-level entries the route's needs name (the end save's, never one the catalogue holds).
function save({ id, component, container, interaction, task, requirement, replaces, needs = [], app, route, validity, literals }, { file = ownFile(), promoted = false, placeholders = {} } = {}) {
  const all = own(file);
  all.placeholders = { ...all.placeholders, ...placeholders };
  route = checkPaths(route, file, true); // portable with the catalogue
  if (validity?.persona) id = personaId(id, validity.persona);
  if (copies(all, id)) throw new SfUiError('DUPLICATE_ID', `${id} is already in ${file}`, { id, file });
  const entry = { id, component, container, interaction, task, ...(requirement && { requirement }), ...(replaces && { replaces }), needs, ...(app && { app }), route, ...(validity && { validity }), ...(literals?.length && { literals }),
    status: promoted ? 'tested' : 'candidate', verified: { on: new Date().toISOString().slice(0, 10), by: promoted ? 'sf-tester run, promoted by the tester' : 'sf-tester run' } };
  (promoted ? all.combinations : all.candidates).push(entry);
  write(file, all);
  return { saved: entry, file };
}

// A person's promotion of a candidate to tested, so replays and CI run it.
function promote(id, { file = ownFile() } = {}) {
  const all = own(file);
  const at = all.candidates.findIndex((c) => c.id === id);
  if (at < 0) throw new SfUiError('NOT_FOUND', `no candidate ${id} in ${file}`, { id, file, candidates: all.candidates.map((c) => c.id) });
  // A hand-edited file can hold the id twice, in both lists or among the candidates; promoting would keep a duplicate.
  if (copies(all, id) > 1) throw new SfUiError('DUPLICATE_ID', `${id} appears more than once in ${file}`, { id, file });
  // A literal Id, or the created record's Name the end save found (literals), would replay against a record no other run has.
  const entryOf = all.candidates[at];
  const held = (h) => argStrings((entryOf.route || []).map((x) => x.args)).some(([, v]) => holdsName(v, h.value)); // a Name edited out is not refused
  refuseLiterals([...literalIds(entryOf.route || []), ...(entryOf.literals || []).filter((h) => h.kind === 'name' && held(h))], id);
  // Two remaps can name one stale route: the first to be promoted retires it, and the other is found against a route that is gone.
  // An id retired before and saved again is live, so a remap of it retires it again.
  const { replaces } = all.candidates[at];
  const by = !all.combinations.some((c) => c.id === replaces) && all.replaced?.findLast((c) => c.id === replaces)?.replacedBy; // the last to retire it
  if (by) throw new SfUiError('ALREADY_REPLACED', `${all.candidates[at].replaces} was retired by ${by.id}: run the remap again against that route, or leave this draft`, { id, replaces: all.candidates[at].replaces, replacedBy: by.id });
  const [entry] = all.candidates.splice(at, 1);
  const on = new Date().toISOString().slice(0, 10);
  const tested = { ...entry, status: 'tested', verified: { ...entry.verified, promoted: { on, by: 'a person' } } };
  all.combinations.push(tested);
  // A remap's promotion retires the stale route it names: kept under replaced, so no replay or lookup reaches it again.
  const gone = entry.replaces ? all.combinations.findIndex((c) => c.id === entry.replaces) : -1;
  // The change a route makes outlives a remap of its page: hand-kept cleanup and sideEffects carry over unless it names its own.
  if (gone >= 0) for (const k of ['cleanup', 'sideEffects']) if (tested[k] === undefined && all.combinations[gone][k] !== undefined) tested[k] = all.combinations[gone][k];
  if (gone >= 0) all.replaced = [...(all.replaced || []), { ...all.combinations.splice(gone, 1)[0], replacedBy: { id, on } }];
  write(file, all);
  return { promoted: tested, file, ...(gone >= 0 && { retired: entry.replaces }) };
}

// A replay's reads become the new baselines: a part read replaces the saved one, a part not read keeps its own, but a persona's
// set hashes merge per set. Returns the ids of routes that kept a saved set hash. Read raw: catalogue() would reorder the file.
function baseline(reads, { file }) {
  const all = JSON.parse(fs.readFileSync(file, 'utf8'));
  const carried = [];
  for (const e of all.combinations.filter((c) => reads[c.id])) {
    const { app, page, persona } = e.validity || {}; // only these: a stray key would make the saved value count as no baseline
    const read = reads[e.id];
    // A set the read could not hash keeps its saved hash, safe as the read is of the same persona; a set the persona dropped loses it.
    const own = read.persona?.permissionSetHashes || {};
    // The profile's own set is kept the same way.
    const kept = [...(read.persona?.permissionSets || []), validity.PROFILE].filter((n) => !own[n] && persona?.permissionSetHashes?.[n]);
    const hashes = { ...Object.fromEntries(kept.map((n) => [n, persona.permissionSetHashes[n]])), ...own };
    const merged = kept.length > 0;
    if (merged) carried.push(e.id);
    e.validity = { ...(app && { app }), ...(page && { page }), ...(persona && { persona }), ...(merged ? { ...read, persona: { ...read.persona, permissionSetHashes: hashes } } : read) };
    // Who the route was saved as stays: the read is of whoever the replay ran as, a fallback user included.
    if (persona?.userId && e.validity.persona) e.validity.persona = { ...e.validity.persona, userId: persona.userId };
  }
  write(file, all);
  return carried;
}

module.exports = { list, index, afford, fill, describe, save, promote, literalIds, argStrings, holdsName, literalMessage, refuseLiterals, baseline, catalogue, own, ownFile, bundled, readOwn, slug, filesOf, BUNDLED };
