#!/usr/bin/env node
'use strict';

// MCP server over sf-tester: browser sessions that outlive a tool call, so a Login As, an open form or an armed
// recorder survives between calls. Results are compact JSON; coded errors come back as tool errors.
const { AsyncLocalStorage } = require('node:async_hooks');
const { dirname, isAbsolute, join, resolve } = require('node:path');
const { existsSync, statSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const lib = require('.');
const checks = require('./checks');
const { explain } = require('./explain');
const { UNHELD } = require('./explain/field');
const { gather } = require('./explain/gather');
const { CLASSES, NOT_CAPTURED, ENTRY, PAGE_OPENERS, LOOKS } = require('./tool-limits');

// Sessions by id, each with its browser (s), open form and Apex recorder. A call with no session input uses
// 'default', as before ids existed; sf_start with session "new" opens another, so testers can run in parallel.
const sessions = new Map();
// Checks, the open scenario and the run's errors by session id, apart from the browser entry. sf_end drops one; an idle or
// cap close drops it unless it holds something sf_end hands back (its call count aside), and an abandoned one goes at the idle window.
const ledgers = new Map();
// A session id is known while it has a browser or a ledger; default always is.
const known = (id) => id === 'default' || sessions.has(id) || ledgers.has(id);
// A positive env number up to a timer's 2147483647 ms (a bigger delay fires at 1 ms); a bad one keeps the default, or with
// strict refuses the start.
const envNumber = (name, fallback, strict = false) => {
  const raw = process.env[name];
  const n = raw ? Number(raw) : fallback;
  if (n > 0 && n <= 2147483647) return n;
  if (strict) throw new Error(`${name} must be above 0 and at most 2147483647, not ${raw}`);
  return fallback;
};
const MAX_SESSIONS = envNumber('SF_TESTER_MAX_SESSIONS', 4);
const IDLE_MS = envNumber('SF_TESTER_IDLE_MS', 30 * 60_000);
const CAP_IDLE_MS = envNumber('SF_TESTER_CAP_IDLE_MS', 2 * 60_000);
// sf_scenario end's explain budget: page reloads get half and the org reads race the rest. A reload past half adds at most
// the field's own waits (14 s) and its API reads, so end answers within this or half of it plus that.
const EXPLAIN_READ_MS = envNumber('SF_TESTER_EXPLAIN_READ_MS', 30_000, true);
let minted = 0;
// `state` is the calling tool's session: the wrapper runs each call inside a frame of its own holding that session.
// foundBy stays in the frame, so a cancelled call still running cannot write it into the next call's result.
const current = new AsyncLocalStorage();
const slot = (k) => (k === 'foundBy' || k === 'scoped' ? current.getStore() : current.getStore().entry);
const state = new Proxy({}, { get: (_, k) => slot(k)[k], set: (_, k, v) => { slot(k)[k] = v; return true; } });
const assertPng = (path) => {
  if (!(isAbsolute(path) && path.endsWith('.png'))) throw new lib.SfUiError('BAD_ARGS', `path must be an absolute .png path, not ${path}`, { path });
  // A .png in the project can be source (a static resource), and the tester never replaces one.
  if (existsSync(path)) throw new lib.SfUiError('BAD_ARGS', `a file already exists at ${path}; give a new path, sf_screenshot never replaces a file`, { path });
};
const server = new McpServer({ name: 'sf-tester', version: require('../package.json').version });

const noSession = (id) => new lib.SfUiError('NO_SESSION', `no open session ${id}: never started, ended, or closed after ${IDLE_MS / 60_000} min idle (${CAP_IDLE_MS / 60_000} min at the session cap); sf_start opens one`, { session: id });
// A catalogue the call names, else the calling session's own (its sf_start's), else SF_TESTER_COMBINATIONS: never another session's.
const catalogueOf = (given) => {
  if (given !== undefined) { assertCatalogue(given); return given; } // a ticket's file after sf_end dropped its session
  // A call that forgot its session would read the env file and miss the ticket's routes: refuse, as sf_save_route does.
  // Only an open session counts: one whose browser closed keeps its ledger, and sf_scenario would let the call through.
  const holders = openNamed().filter((k) => ledgers.get(k)?.catalogue);
  if (!state.scoped && holders.length) throw new lib.SfUiError('BAD_ARGS', `no session given and a named session keeps its own catalogue, so this could read the wrong file; pass your session (open: ${holders.join(', ')}), or "default" for the default session's`, { open: holders });
  if (state.scoped && !known(state.id)) throw noSession(state.id); // a mistyped session would read the wrong file
  return ledgers.get(state.id)?.catalogue || lib.combinations.ownFile();
};
const openNamed = () => [...sessions].filter(([k, v]) => k !== 'default' && v.s).map(([k]) => k);
const need = () => {
  if (!state.s) throw state.id === 'default' ? new lib.SfUiError('NO_SESSION', 'call sf_start first') : noSession(state.id);
  // A person closed the headed window, or Chrome died: the session is gone, not an unexpected error. macOS keeps a
  // headed Chrome running after its last window closes, so the page is closed while the browser stays connected.
  if (state.s.browser?.isConnected?.() === false || state.s.page?.isClosed?.()) {
    const id = state.id;
    // Only the entry this call started on: a restart on the same id must not lose its new browser to a stale call.
    if (sessions.get(id) === current.getStore().entry) close(id).catch((e) => console.error(`sf-tester: closing session ${id} failed: ${e?.message || e}`)); // the ledger stays for sf_end
    throw new lib.SfUiError('NO_SESSION', `the browser of session ${id} was closed (a person closing the window?); sf_start opens a new one`, { session: id });
  }
  return state.s;
};

// No result carries an access token: a frontdoor sid= (Playwright's call log has it) or the session's own token.
// Run before any cut, so a cut cannot leave a prefix of one.
const redact = (text) => {
  const out = text.replace(/sid=[^&"\s\\]+/g, 'sid=<redacted>');
  return [state.s?.accessToken, state.token].filter(Boolean).reduce((o, tok) => o.split(tok).join('<redacted>'), out);
};

const sessionInput = z.string().min(1).optional().describe('the session id sf_start returned; leave out for the one default session');
const appLabelInput = z.string().min(1).optional().describe('with app as a developer name, the app label the brief quotes: a route sf_scenario end saves names it in place of app, so its replay fails on a rename; ignored without app');
const catalogueInput = z.string().min(1).optional().describe('absolute path of a route catalogue (.json) to use instead of the session\'s, such as <ticket task folder>/assets/routes.json after sf_end; checked as sf_start checks its catalogue');

// Each tool's handler and argument schema by name, so sf_run_route can run tools as steps of one call.
const handlers = new Map();

// A result's image rides beside its JSON as MCP image content, so nothing is written to disk for it.
const IMAGE = Symbol('image');
// A call's milliseconds per stage, for its timings: mark(stage) closes the stage that ran since the last mark.
// performance.now, not Date.now: a clock correction during a call would give a negative or stretched stage.
const stopwatch = () => {
  const ms = {};
  let at = performance.now();
  return { ms, mark: (stage) => { const now = performance.now(); ms[stage] = Math.round(now - at); at = now; } };
};
// A tool's return as its result shows it, so a route's {{stepN.path}} reads the same keys.
function wrap(out) {
  if (out === undefined) return { ok: true };
  // An sf_api answer that is a list, a primitive, null, {} or has its own at arrives whole under result.
  if (out === null || typeof out !== 'object' || Array.isArray(out) || 'at' in out || !Reflect.ownKeys(out).length) out = { result: out };
  return Object.keys(out).length ? out : { ok: true, ...out }; // a result of moments only (a click) is ok too
}
// An sf_api /query 400 for a wrong name gets the one name ending in __<name> as realName (an sf_start session has no
// namespace), two or more as matches, else a field's 10 nearest. One describe as admin, the query not resent.
async function nameHint(s, path, e, signal) {
  const ev = e.evidence;
  const msg = /^query(All)?\/?$/.test(lib.api.routeOf(path)) ? String(ev?.body?.[0]?.message ?? '') : '';
  const field = ev?.errorCode === 'INVALID_FIELD' && /No such column '([^']+)' on entity '([^']+)'/.exec(msg);
  const object = ev?.errorCode === 'INVALID_TYPE' && /sObject type '([^']+)' is not supported/.exec(msg);
  if (!field && !object) return;
  // Never the wrong name echoed back (an object can be listed and still not open to a query), and never a guess of one.
  const hintOf = (names, typed) => {
    const t = typed.toLowerCase();
    const m = names.filter((n) => n.toLowerCase() !== t && n.toLowerCase().endsWith(`__${t}`));
    return m.length === 1 ? { realName: m[0] } : m.length > 1 && { matches: m };
  };
  try {
    if (object) {
      const hint = hintOf(((await lib.api.call(s, '/sobjects', { as: 'admin', signal }))?.sobjects ?? []).map((x) => x.name), object[1]);
      if (hint) e.evidence = { ...ev, ...hint };
      return;
    }
    const names = (await require('./verify').describeOf({ s, api: lib.api, signal }, field[2]))?.fields.map((f) => f.name);
    const nearest = names && [...names].sort((a, b) => lib.session.distance(a, field[1]) - lib.session.distance(b, field[1])).slice(0, 10);
    e.evidence = { ...ev, ...(names && (hintOf(names, field[1]) || { nearest })) };
  } catch (x) { e.evidence = { ...ev, hintUnread: x.message }; } // the first error stands, and says why it has no hint
}
// sf_start's catalogue: an absolute .json path in a folder that exists, never the bundled fixture file. The file is made at the first save.
function assertCatalogue(file) {
  if (!(isAbsolute(file) && file.endsWith('.json') && statSync(dirname(file), { throwIfNoEntry: false })?.isDirectory())) throw new lib.SfUiError('BAD_ARGS', `catalogue must be an absolute .json path in a folder that exists, not ${file}`, { catalogue: file });
  const at = statSync(file, { throwIfNoEntry: false });
  if (at && !at.isFile()) throw new lib.SfUiError('BAD_ARGS', `catalogue ${file} exists and is not a file`, { catalogue: file });
  if (lib.combinations.bundled(file)) throw new lib.SfUiError('BAD_ARGS', `catalogue ${file} is the bundled fixture catalogue; name a file of your own, such as <task folder>/assets/routes.json`, { catalogue: file });
  // Never another JSON file, such as package.json, which the first save would rewrite.
  const why = (() => { try { return at && lib.combinations.readOwn(file).why; } catch (e) { throw new lib.SfUiError('BAD_ARGS', `catalogue ${file} cannot be read: ${e.message}`, { catalogue: file }); } })();
  if (why) throw new lib.SfUiError('BAD_ARGS', `catalogue ${file} ${why}; name a new file or a catalogue`, { catalogue: file });
}
// Holds a click timeout's call log with one blocker (1,625 characters). It keeps the head, so a log whose blocker keeps
// changing can still lose its last line.
const ERROR_CHARS = 2000;
// A raw Playwright TimeoutError (a locator, goto or waitForFunction that ran out) is not sf_wait's own coded TIMEOUT.
const codeOf = (e) => e instanceof lib.SfUiError ? e.code : e.name === 'TimeoutError' ? 'LOCATOR_TIMEOUT' : 'UNEXPECTED';
// A step that succeeded joins its session's steps, so a scenario that passes can be saved as a route. A call the client
// cancelled, one that outlived its scenario's reset, or one on a session with no plan (a CLI replay) adds nothing.
const isEntry = (x) => ENTRY.includes(x.tool) || (PAGE_OPENERS.includes(x.tool) && !!x.args.recordId && x.args.via !== 'api');
// A step given the record the page shows reuses that page; a look (sf_whoami) or an API-only assert never does.
const reuses = (name, args, url) => !!url && lib.nav.isId(args.recordId) && args.via !== 'api' && !LOOKS.includes(name) && lib.nav.showsRecord(url, args.recordId);
// The username an alias or username names, lower case as Salesforce compares them; undefined when the alias cannot be read.
const usernameOf = async (org) => (await lib.session.aliasUsername(org).catch(() => undefined))?.toLowerCase();
// Whether org names the org a start resolved to user; an alias that cannot be read never does.
const sameOrg = async (org, user) => !!user && (await usernameOf(org)) === user;
// A step's args as a route stores them: no session, and a verify without org, since a route runs it on the route session's.
const stored = (name, { session, ...own }) => (name === 'sf_verify_checks' ? (({ org, ...rest }) => rest)(own) : own);
const captured = (name, run) => async (args, extra = {}) => {
  const led = ledgers.get(state.id);
  const steps = led?.kinds.size && led.steps;
  const user = led?.user;
  const gen = led?.gen; // a scenario end, or a start that drops the check, moves it while the call runs
  let out;
  // A step that acts on the page and fails may have moved it: the page left is not known until an entry.
  try { out = await run(args, extra); } catch (e) { if (led && arms(name, args)) Object.assign(led, { lastEntry: undefined, lost: true }); throw e; }
  // The project a red's explain scans: the one this session's last verify read.
  if (led && name === 'sf_verify_checks') led.verifyAt = { project: args.project, checksFile: args.checksFile };
  // A verify verdict that is not green is an answer, not a step: a route replaying it would fail every time. A call with
  // since checked only what a moving git diff picked, so a replay of the whole file is not what went green: not kept.
  const green = name === 'sf_verify_checks' && out?.verdict === 'green' && args.since === undefined;
  // The last green whole-file verify made outside any scenario leads every route the session saves, plan or none, until
  // sf_end or an sf_start that is not a live restart on the same org drops it.
  if (green && led && args.only === undefined && !extra.signal?.aborted && await sameOrg(args.org, user) && led.gen === gen && !led.open) led.verify = { tool: name, args: stored(name, args) };
  const recorded = steps && led.steps === steps && !extra.signal?.aborted && (name !== 'sf_verify_checks' || green);
  // A new page: a look at the last one is not one an expect copies. One not recorded (cancelled, or past its scenario) is not a known page.
  if (led && isEntry({ tool: name, args })) Object.assign(led, { readings: [] }, recorded ? { lost: false } : { lastEntry: undefined, lost: true });
  if (recorded) {
    const own = stored(name, args);
    // A later step that uses the id is saved as a reference into the result as sf_run_route sees it: an answer with its own at is boxed.
    const shown = wrap(out);
    const [idAt, recordId] = typeof shown.recordId === 'string' ? ['recordId', shown.recordId]
      : typeof shown.result?.recordId === 'string' ? ['result.recordId', shown.result.recordId] : [];
    // A layout check reads px at the size live now, so the step keeps it for the route to set before the check.
    const viewport = checks.LAYOUT.includes(name) && args.expect && state.s ? { ...lib.session.viewportOf(state.s) } : undefined;
    led.steps.push({ tool: name, args: own, ...(idAt && { recordId, idAt }), ...(viewport && { viewport }), ...(led.copies.has(args) && { weak: true }) });
  }
  return out;
};
// A route that fails leaves none of its successful prefix in the scenario's steps: the retry is what the route holds.
// A page that prefix opened is still open, so the page left is not known until an entry.
const unwound = (run) => async (args, extra) => {
  const led = ledgers.get(state.id);
  const steps = led?.steps;
  const mark = steps?.length;
  try { return await run(args, extra); } catch (e) {
    if (steps && led.steps === steps) {
      if (steps.slice(mark).some(isEntry)) Object.assign(led, { lastEntry: undefined, lost: true });
      steps.length = mark;
    }
    throw e;
  }
};
// A tester must always be able to close its scenario, record the gap that cost it its budget and read the catalogue: these are the
// tools that keep the run's records or need no session, bar sf_verify_checks, counted whether or not its checks run a validate. ponytail: any other tool called with no session is charged to the default ledger.
const NEVER_COUNTED = ['sf_scenario', 'sf_end', 'sf_record_improvement', 'sf_improvements', 'sf_fix_improvement', 'sf_combinations', 'sf_save_route', 'sf_promote_route'];
// The one read a spent session may still make: the run's records, which step 8 of the agent reads before sf_end.
// ponytail: five reads cover step 8's objects; led.reads counts them, so a restart that lowers the budget cannot hide them. Raise it if a run touches more.
const READS_PAST_BUDGET = 5;
// One call against the session's budget. A ledger with no budget has had no sf_start, so counts nothing.
function charge(led, name, args) {
  if (led?.budget === undefined || NEVER_COUNTED.includes(name)) return;
  // A route is one call plus one per verify step, all charged before any step runs, so a route that does not fit runs nothing.
  const cost = name === 'sf_run_route' ? 1 + args.steps.filter((s) => s.tool === 'sf_verify_checks').length : 1;
  const spent = led.budget && led.calls + cost > led.budget;
  if (spent && !(readsRecords(name, args) && led.reads < READS_PAST_BUDGET)) throw new lib.SfUiError('BUDGET_SPENT', `this session used its budget of ${led.budget} tool calls: end an open scenario with a reason that starts "not tested:", then call sf_end`, { used: led.calls, budget: led.budget });
  if (spent) led.reads += 1; // only a record read gets here once spent
  led.calls += cost;
}
// Route first: in a scenario whose requirement matches a tested route, the tools that act on the org or the page wait
// until sf_run_route ran that route; looks, logins and the run's records stay allowed (finding 2026-12-06 (b)).
const ACTS = [...CLASSES.readSideEffect, ...CLASSES.uiWrite];
function routesFor(led, title) {
  const want = led.plan?.[title]?.requirement?.trim();
  // Positive scenarios only (an unplanned one is judged positive), and a requirement once a run: a replay lifts it for every later scenario.
  if (!want || led.kinds.get(title) === 'negative' || led.lifted?.has(want)) return undefined;
  let entries;
  try { entries = lib.combinations.list({ file: catalogueOf() }); } catch { return undefined; } // no readable catalogue: nothing to replay
  // No catalogue of its own (the bundled routes only): no saved values to show.
  const saved = (() => { try { return lib.combinations.own(catalogueOf()).placeholders ?? {}; } catch (e) { if (e?.code !== 'NO_CATALOGUE') throw e; return {}; } })();
  const apps = [led.app, state.s?.app?.developerName];
  const routes = entries.filter((c) => c.status !== 'candidate' && c.requirement?.trim() === want && (!c.app || led.noApp || apps.includes(c.app)))
    .map(({ id, route, validity }) => {
      const placeholders = [...new Set([...JSON.stringify(route).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))];
      // The value each placeholder was saved with (Dave, 2026-12-06: it defaults to the saved record), so the tester can fill it.
      const values = Object.fromEntries(placeholders.filter((n) => saved[n]?.value !== undefined).map((n) => [n, saved[n].value]));
      return { id, placeholders, ...(Object.keys(values).length && { values }), call: { tool: 'sf_run_route', args: { id, steps: route, ...(validity && { validity }) } } };
    });
  return routes.length ? { scenario: title, requirement: want, routes } : undefined;
}
// A sent value matches a saved one when deep-equal, a {{name}} in a saved string read as a non-empty wildcard
// (a saved string that is only {{name}} takes any scalar); {{stepN.path}} is literal.
const PLACEHOLDER = /\{\{\w+\}\}/g;
function sameArg(saved, sent) {
  if (typeof saved === 'string' && saved.match(PLACEHOLDER)) {
    if (/^\{\{\w+\}\}$/.test(saved)) return sent !== null && typeof sent !== 'object';
    const literal = saved.split(PLACEHOLDER).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return typeof sent === 'string' && new RegExp(`^${literal.join('.+')}$`, 's').test(sent);
  }
  if (Array.isArray(saved)) return Array.isArray(sent) && saved.length === sent.length && saved.every((v, i) => sameArg(v, sent[i]));
  if (saved && typeof saved === 'object') {
    if (!sent || typeof sent !== 'object' || Array.isArray(sent)) return false;
    const keys = Object.keys(saved);
    return keys.length === Object.keys(sent).length && keys.every((k) => Object.hasOwn(sent, k) && sameArg(saved[k], sent[k]));
  }
  return saved === sent;
}
// The first sent step that differs from the saved route's, named, or undefined when they all match.
function stepDiff(saved = [], sent = []) {
  for (let i = 0; i < Math.max(saved.length, sent.length); i += 1) {
    const [a, b] = [saved[i], sent[i]];
    if (!a || !b || a.tool !== b.tool || !sameArg(a.args ?? {}, b.args ?? {})) return `step ${i} (${b?.tool ?? 'none sent'}, saved ${a?.tool ?? 'none'})`;
  }
  return undefined;
}
// The first {{name}} a sent value still holds, as [arg path, placeholder]: the wildcard matches it, the replay tests nothing.
function unfilled(value, at = '') {
  if (typeof value === 'string') { const hit = value.match(PLACEHOLDER); return hit && [at || 'args', hit[0]]; }
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { const hit = unfilled(v, at ? `${at}.${k}` : k); if (hit) return hit; }
  return undefined;
}
// The waited-on route a replay runs: its id and its saved steps, placeholders filled.
const waitedOn =(due, args) => due.routes.find((r) => r.id === args.id && !stepDiff(r.call.args.steps, args.steps));
function routeFirst(led, name, args) {
  const due = led?.routeFirst;
  if (!due || due.scenario !== led.open) return; // a start on another org, or sf_end, closes the scenario with no end
  // A route of other steps is the same acts, run one call around this check: only the waited-on route passes.
  const acts = name === 'sf_run_route' ? !waitedOn(due, args) && args.steps?.find((x) => ACTS.includes(x.tool))?.tool : ACTS.includes(name) && name;
  if (!acts) return;
  const ids = due.routes.map((r) => r.id).join(', ');
  const same = name === 'sf_run_route' && due.routes.find((r) => r.id === args.id);
  const differs = same ? `; ${same.id} was sent with steps other than its saved ones, from ${stepDiff(same.call.args.steps, args.steps)}` : '';
  throw new lib.SfUiError('ROUTE_FIRST', `scenario "${due.scenario}" matches the tested route ${ids}: replay it with sf_run_route (its id, its steps with each {{placeholder}} filled, its validity) before ${acts}; a green, a red or a STALE_ROUTE replay lifts this, and so does ending the scenario or a start on another org${differs}`, { routes: due.routes });
}
function readsRecords(name, args) {
  if (name !== 'sf_api' || args.as !== 'admin') return false;
  try { const route = lib.api.routeOf(args.path); return route === 'queryAll' || route.startsWith('queryAll/'); } catch { return false; } // as assertRead reads it
}
// Every action, edit and page open starts a new toast window before it runs, even one that then fails, so no toast
// from before it is left to match (2026-11-11). Looks never do. The library arms again once a target is found.
const ARMS = [...CLASSES.uiWrite, 'sf_set_fields', 'sf_edit_inline'];
const arms = (name, args) => ARMS.includes(name) || isEntry({ tool: name, args });
function tool(name, description, shape, handler) {
  const run = async (args, extra) => { if (arms(name, args) && state.s?.page?.context) await lib.act.armToasts(state.s.page); return handler(args, extra); };
  // The checking tools (checks.FAIL) are recorded here, once, so the MCP call and a route step both leave their check.
  const checking = name in checks.FAIL ? checks.recorded(ledgers, () => state.id, name, run) : run;
  const recording = NOT_CAPTURED.includes(name) ? checking : captured(name, checking);
  handlers.set(name, { run: recording, schema: z.object(shape).strict() });
  server.registerTool(name, { description, inputSchema: { session: sessionInput, ...shape } }, (args = {}, extra = {}) => {
    const entry = sessions.get(args.session || 'default') || { id: args.session || 'default' };
    const start = new Date();
    entry.used = start.getTime();
    entry.busy = (entry.busy || 0) + 1; // a call in work: the cap close passes it by (a call stuck past IDLE_MS still goes)
    // Every result and error says when the call ran, in this machine's UTC clock, so a tester times from it.
    // A tool's own moments (clicked, seen, fileSet, done) sit between them.
    const at = (moments) => ({ start: start.toISOString(), ...moments, end: new Date().toISOString() });
    const led = ledgers.get(entry.id); // the one the call started on: a call that outlives sf_end must not reach the next run's
    return current.run({ entry, foundBy: null, scoped: !!args.session }, async () => {
      try {
        routeFirst(led, name, args);
        charge(led, name, args);
        const out = wrap(await recording(args, extra));
        // A tool that reached a component says how: from the FlexiPage, or inside another component.
        const text = { type: 'text', text: redact(JSON.stringify({ ...out, ...(state.foundBy && { foundBy: state.foundBy }), at: at(out[lib.AT]) })) };
        return { content: out[IMAGE] ? [text, { type: 'image', data: out[IMAGE], mimeType: 'image/png' }] : [text] };
      } catch (e) {
        // A Playwright wait that ran out is still a LOCATOR_TIMEOUT the agent can act on, so it gets the code and the page.
        const message = redact(String(e.message || e)).slice(0, ERROR_CHARS);
        // A save that did not hold is no check, so explain keeps it apart; a route's failed step is the one it threw.
        const failed = e.code === 'ROUTE_STEP_FAILED' ? e.evidence : e;
        if (led?.open && UNHELD.includes(failed?.code) && failed.evidence?.values) led.missed?.push({ tool: 'sf_save', code: failed.code, evidence: failed.evidence });
        if (led && !extra.signal?.aborted && !['BUDGET_SPENT', 'ROUTE_FIRST'].includes(e.code)) checks.noteError(led, { tool: name, code: e.code === 'ROUTE_STEP_FAILED' ? e.evidence.code : codeOf(e), message: message.slice(0, 200) });
        const body = e instanceof lib.SfUiError ? { code: e.code, message: e.message, evidence: e.evidence }
          : { code: codeOf(e), message, ...(e.name === 'TimeoutError' && { evidence: { url: state.s ? state.s.page.url() : undefined } }) };
        return { isError: true, content: [{ type: 'text', text: redact(JSON.stringify({ ...body, at: at(e?.[lib.AT]) })) }] };
      } finally {
        entry.busy -= 1;
        entry.used = Date.now(); // idle counts from the end of the last call, not its start
      }
    });
  });
}

// Ends a session and frees its id; a session nobody ended goes once it has been idle IDLE_MS (checked at sf_start).
async function close(id) {
  if (ledgers.has(id)) ledgers.get(id).used = Date.now(); // the browser is lost now: the ledger's idle window starts here
  const { s } = sessions.get(id) || {};
  sessions.delete(id);
  if (s) await lib.session.end(s);
}

// An idle or cap close frees the session's ledger too, unless checks.free keeps it or a same-id sf_start took the id meanwhile.
async function reap(id) {
  await close(id);
  checks.free(ledgers, sessions, id);
}

// The page's app when none was asked for is only information: a failure answers app null and why, never an error.
const appNow = (s, list) => lib.session.currentApp(s, list).then(
  ({ reason, ...app }) => (app.id ? { app, ...(reason && { appReason: reason }) } : { app: null, appReason: 'the page shows no Lightning app' }),
  (e) => ({ app: null, appReason: String(e.message || e).slice(0, 300) }));

const snapshot = async (locator, max = 6000) => lib.act.marked(locator, lib.act.cut(await locator.ariaSnapshot(), max));

tool('sf_improvements', 'For maintainers: known gaps and workarounds in the sf-tester tools, most seen first, from earlier testing; optionally one area. Fixed ones only with all; skipped counts log lines that did not parse, when any. Needs no session.',
  { area: z.string().optional(), all: z.boolean().optional().describe('include entries already marked fixed') },
  async ({ area, all }) => { const l = lib.improvements.list({ area, all }); return { improvements: l, ...(l.skipped && { skipped: l.skipped }) }; });

tool('sf_combinations', 'UI combinations (a base component in a container: record page tab, sidebar, LightningModal, screen flow...) that already have a checked route: on the sf-tester fixture org, or on your own org when the catalogue your session\'s sf_start named (pass that session), or else SF_TESTER_COMBINATIONS, names your catalogue file. Optionally filtered by component or container (any part, any case). Each gives a user-terms task, the placeholders it needs and a route: fill the {{name}} placeholders and run it with sf_run_route instead of exploring. An entry that has a validity (what the route was saved against: app and page hashes, and the persona it ran as) lists it: pass it to sf_run_route with the id, and log in as a user who matches a persona in it first. With no filter it gives an index: components, each with what the route does and the containers it is tested in (an id is component@container, e.g. slider@record-tab), a legend of those containers, and candidates (routes not yet promoted to tested); pass an id as component for that entry\'s route. An sf_verify_checks step\'s checksFile or project, stored relative to the catalogue\'s folder, comes absolute. catalogue reads that file instead of the session\'s, such as a ticket\'s after sf_end. With no session and no catalogue given while an open named session keeps its own catalogue, it refuses BAD_ARGS: pass your session, "default" for the default one. Needs no open browser.',
  { component: z.string().optional().describe('any part of the component, an entry id, or its task or requirement (case, spaces and punctuation aside), so the name of the card or field the requirement names finds its route'), container: z.string().optional(), catalogue: catalogueInput },
  async ({ component, container, catalogue }) => {
    const file = catalogueOf(catalogue); // none: the module's default, the bundled one
    const list = lib.combinations.list({ component, container, file });
    const placeholders = lib.combinations.describe(lib.combinations.catalogue({ file }).placeholders);
    // The whole catalogue is too big to read in one result, so no filter gives an index to pick from.
    if (!component && !container) return { ...lib.combinations.index(list), placeholders };
    return { combinations: list, placeholders };
  });

const verifyShape = {
  checksFile: z.string().min(1).optional().describe('absolute path to a check file; or give checks'),
  checks: z.array(z.object({}).passthrough()).min(1).optional().describe('the checks themselves, as a check file\'s checks list holds them; needs project'),
  project: z.string().min(1).optional().describe('with checks: absolute path of the folder that holds sfdx-project.json'),
  since: z.string().min(1).optional().describe('a git ref: run only the checks that cover what changed since it, and validate the branch\'s changed rules, fields and classes'),
  only: z.array(z.string().min(1)).min(1).optional().describe('run only the checks with these ids'),
  items: z.array(z.string().min(1)).min(1).optional().describe('with no since: sf_map_feature\'s items; each one no check covers comes back UNCOVERED, for the browser'),
};
tool('sf_verify_checks', 'Check access before the UI, with no browser: runs sf-tester verify, each check as its persona, on a check file kept in the project (checksFile) or on checks you write (checks, with project). A check is { id (no slash), kind, requirement, persona: { profile, permissionSets: [] }, covers: [item keys such as objects/Account/fields/X__c, objects/Account/validationRules/R, layouts/Account-Account Layout, flexipages/P, classes/C, permissionsets/S, lwc/b, flows/F] (the change or page item it answers for: in checks with no since or items, only record, apex and classAccess with no class need it; else every kind does: flows/<flow> for flow and flowAccess, permissionsets/<set>, the field or customPermissions/<p> for grants, sharingRules/<object> or objects/<object>/<object> for recordAccess) } plus, by kind: record { object, cases: [{ name, fields: {}, expect: { saves, error } }], one that saves and one that does not, with its error text }; pageRequired { object, field, recordType? (required when the object has active record types; without flexiPage, only when the profile\'s layouts are assigned by record type), flexiPage? with app (the persona must get that page in the app; an ERROR when the persona cannot open it), expect: { required } }; classAccess { class, or covers naming an lwc bundle, expect: { access } }; apex { act: Apex ending in return, cases: [{ name, input?, expect: { returns } or { throws } }], one of each }; flow { flow, object when a case uses record, cases: two or more [{ name, input?, record?, expect: { returns?, record? } or { throws } }], or none (left out or []) for a flow verify hands off whose file is in the project: a screen flow, one with a later path or a Wait, one triggered only on update or delete, or another process type }; componentVisible { object, flexiPage, app (an ERROR when the persona cannot open it), component or field, action?, recordType? (required when the object has active record types), cases: [{ name, record?, user?, customPermissions?, expect: { visible } }], one shown, and one hidden when every placement of the target has a visibility rule (its own, its action\'s or a container\'s); a target with an unruled placement can run on one shown case }; grants { object, field?, expect: { read?, create?, edit?, delete? } (a field asks read or edit), or permission (a custom or user permission, no object) with expect: { held } }; an object or field check runs as Apex under runAs in the record validate and reads the persona\'s describe, so the platform answers muting and View All Fields, and the branch file of each permission set its persona names, and of a named group with its member sets, is in that validate (with since, only a changed one; no other set goes in); when one of those files fails the validate, it runs once more without them, the other checks keep that answer and only that persona\'s grants rows are an ERROR naming the set and the deploy error (controls is a BAD_CHECK); a permission check reads the org\'s grants; an expected yes only a session-based set or group gives (hasActivationRequired) is NEEDS BROWSER: it holds only in a session that activates it, a test has no session, so a runAs no on an expected yes for a persona naming one goes there too, and sf_login_as runs no login flow, so a no read in its session is not a FAIL; recordAccess { object, match: { field: value } finding exactly one record, expect: { read?, edit?, delete?, transfer?, share? }, timeoutMs? (to 120000, read again every 500 ms for sharing an async job writes) }; flowAccess { flow (a screen flow file in the project), expect: { run } }. A requirement that only asks whether the persona can read, create, edit or delete an object or field, or holds a permission, is a grants check; one about what a save, a call or a flow does is a record, apex or flow check, run under runAs. Whether the persona can run a screen flow, and what its Get, Create, Update and Delete elements need, is a flowAccess check (a branch flow whose status is not Active, or is missing, which deploys as Draft, runs for no one; it is an ERROR when the org keeps an active version, which still runs; data lines and the screens hand-off come only when the persona should run it and can); what its screens show and save goes to the browser. A requirement about one record (can she see this Case, can he edit an Opportunity he does not own) is a recordAccess check, read from UserRecordAccess for a real user with exactly the persona\'s profile and sets; it folds in object permissions, not restriction rules, so a true answer on an object with an active one (or when the rules cannot be read) is NEEDS BROWSER unless the user bypasses it (View All for read, Modify All for the rest), and so is an expected true answer for a user who holds a session-based set or group: read /ui-api/records/<id> with sf_api as=user before the page; a false stays final; with since, a sharing rule or object file it covers that changed is compared with the org (the same rule names, and each key a branch rule sets has its value in the org; the object\'s sharingModel and externalSharingModel, not its label) and is an ERROR while they differ: deploy it, then run again; a rule only the org holds needs a destructive deploy. Without since nothing is compared. A bad one comes back as a BAD_CHECK problem naming what to fix; a problem or line that names --checks, --only or --since means checksFile or checks, only and since. record, apex and flow checks and grants object and field checks run in one check-only validate, so nothing stays in the org, and each PASS of theirs ends with what it did not check (not checked: ...); pageRequired, classAccess, componentVisible, a grants permission check, recordAccess and flowAccess read the org or metadata, with no deploy; a grants green proves the grant, not that a save succeeds. Each PASS or FAIL line ends [verified] when the platform answered (a record, apex or flow check or a grants object or field check under runAs, a grants permission or classAccess answer read from the org, every recordAccess line, a flowAccess run line no branch set decided when the org\'s active flow matches the branch file on restrict and runInMode) or [predicted] when a branch file or metadata worked it out (a grants permission or classAccess answer a branch file took part in, every pageRequired and componentVisible line, every flowAccess data line, an item the branch deletes); report a [predicted] PASS as predicted, never as verified. With since, a grants check for a persona with no permission set runs only when the field or custom permission it names and covers changed (a profile change selects no check), so call without since for that persona. Returns verdict (green, red, nothing checked when no check passed or failed, or not run: a production org, a bad check, an org it could not read, an org alias whose user lacks View All Data (problem NOT_ADMIN_ALIAS naming that user: verify reads the org as an admin, so give an admin\'s alias), git diffs past 60 s), exit, verify\'s lines (PASS, FAIL, ERROR, UNCOVERED, NEEDS BROWSER for a case only the page decides, and a time: line of milliseconds per stage, which is no verdict) and problems. Needs no session; a session\'s budget counts every call, one whose checks run no validate too. As an sf_run_route step it leaves out org and runs on the route session\'s org, takes no since (a call with since is not captured), its paths are absolute, and a verdict other than green fails the step; called by itself, it returns the verdict.',
  { org: z.string().min(1).describe('sf CLI alias or username; a route step leaves it out'), ...verifyShape },
  (args, extra) => require('./access').run(args, { signal: extra.signal }));

tool('sf_preflight', 'Before sf_start, whether each user the brief names is ready, with no browser: per user, its persona (profile and assigned permission sets and groups) and items, each ok, missing (with the setup step) or unknown (with why). loginAs: the org\'s "Administrators Can Log in as Any User", the user active and not frozen; with that setting off the user\'s own login-access grant is not read (grant unknown); the alias\'s own user needs no Login As. app (a Lightning app\'s developer name, else its label in any case; a label two Lightning apps share is AMBIGUOUS, naming their developer names, unless only one of them is given to any named user; a developer name that is also such an app\'s label adds sf_start\'s warning to a user given that app): the profile\'s and sets\' grants of that Lightning app, named by its developer name, plus Lightning Console User for a console app, marked predicted (the user\'s own app list can differ for a standard app). object (each of objects): that user\'s own UserEntityAccess row, read: a false row fails and names the sets that grant read, and no row is unknown. record (each id of records): the recordAccess check, read, from UserRecordAccess for that user (unknown for an inactive user, for a record whose object has an active restriction rule the user does not bypass, or one not among the persona\'s users the check reads; an id whose prefix no object has is missing). component (each of components, in app): the componentVisible check with one shown case (record gives the field values its rules read), predicted; not placed on the page is missing, and so is a component in an app the org has and the user cannot open, whatever the check says (unknown when the app is not in the org or not Lightning). A fail is missing with the check\'s own error as the setup step, a hand-off or an ERROR unknown. A username with no user is a missing user item. Returns { users: [{ user, persona, items }], setup }: setup is every missing item as one line a developer acts on, named by user. Reads only, through the API as the alias\'s user, which must be an admin: an alias whose user lacks View All Data fails NOT_ADMIN_ALIAS naming that user, as its own access would hide objects and apps; needs no session.',
  require('./preflight').ARGS,
  (args, extra) => require('./preflight').run(args, { signal: extra.signal }));
// In a route: the route session's org, and a verdict other than green fails the step.
const verifyStep = {
  schema: z.object(verifyShape).omit({ since: true }).strict(),
  run: async (args, { led, ...extra }) => {
    // The ledger the route started on: a route that outlives sf_end must not run on the next run's org.
    if (!led?.org) throw noSession(state.id);
    const out = await handlers.get('sf_verify_checks').run({ ...args, org: led.org }, extra);
    // red is an access regression; not run and nothing checked are a run that checked no access (a bad check, git, the org).
    if (out.verdict !== 'green') throw new lib.SfUiError(out.verdict === 'red' ? 'VERIFY_NOT_GREEN' : 'VERIFY_NOT_RUN', `verdict ${out.verdict}: ${out.lines.find((l) => !l.startsWith('PASS ') && !l.startsWith('time: ')) ?? out.problems?.[0] ?? 'no check passed'}`, out);
    return out;
  },
};

tool('sf_fix_improvement', 'Mark a recorded improvement fixed by a commit, so testing stops working around it. Recording it again reopens it. Needs no session.',
  {
    area: z.string(),
    what: z.string().describe('the entry\'s what, as sf_improvements lists it'),
    fixedBy: z.string().describe('the commit that fixed it'),
  },
  async (entry) => lib.improvements.fix(entry));

tool('sf_record_improvement', 'Record something the sf-tester tools could not do, or did only by a workaround, so the tools improve. A repeat counts up. sameArea in the answer lists the area\'s other gaps: when one is the same gap, make the call once more with sameAs, and the two become one. Needs no session; pass yours so sf_end counts it.',
  {
    area: z.string().describe('the tool area or page part: form, lookup, navigation, modal, upload, actions, flow, search, a component name'),
    kind: z.enum(['missing', 'broken', 'workaround', 'flaky']),
    what: z.string().describe('one sentence: what a user can do that the tools could not'),
    sameAs: z.string().optional().describe('the line of sameArea that is the same gap'),
    tried: z.string().optional().describe('the tool calls tried'),
    evidence: z.string().optional().describe('error code, message, snapshot excerpt'),
    suggestion: z.string().optional().describe('the tool or option that would have done it'),
  },
  async (entry) => {
    const out = lib.improvements.record(entry, { session: state.id });
    const led = ledgers.get(state.id);
    if (led && !out.folded) led.recorded += 1; // a fold is a gap this session already counted
    return out;
  });

// A mark in the transcript for a person following the run; end also returns the checks its session recorded since start.
// A passing scenario's steps as a candidate route; any refusal, or a throw, comes back as the reason it was not saved.
const { NON_ID_CODE, ID_CODE } = lib.nav; // an id is on its own when no id character, or %XX code for one, is beside it
const idPattern = (id) => new RegExp(`(?:(?<![A-Za-z0-9])|(?<=${NON_ID_CODE}))${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9]|${ID_CODE})`, 'g');
// Every string value in a step's args, where an id is looked for.
const strings = (args) => { const out = []; JSON.stringify(args, (_, v) => (typeof v === 'string' && out.push(v), v)); return out; };
// The Names of the records with these ids that were created since the session started, read as admin: one name-field read
// and one query per object. A read that fails, or runs past the one 10 s deadline, names nothing for its object and sets unread,
// so the end save, which swaps the Ids, does not promote. A bug still throws.
const quiet = (e) => { if (!(e instanceof lib.SfUiError) && !['TimeoutError', 'AbortError'].includes(e?.name)) throw e; };
// Also gives each id's object and each record's name (made or not), keyed by its 15-character id, for the end save's placeholders.
async function madeNames(led, ids) {
  const objects = new Map();
  const labels = new Map();
  let unread = false;
  const miss = (e) => { quiet(e); unread = true; };
  if (!state.s || !led?.started || !ids.length) return { made: [], objects, labels, unread };
  const since = Math.floor(led.started / 1000) * 1000; // CreatedDate has whole seconds
  const signal = AbortSignal.timeout(10_000); // one for every read, so a hung org holds a save 10 s, not 10 s per id
  const byObject = new Map();
  for (const id of new Set(ids.filter(lib.nav.isId))) { // id-shaped only: it goes into SOQL
    const o = await lib.discover.objectOf(state.s, id, { as: 'admin', signal }).catch(miss);
    if (o) { byObject.set(o, [...(byObject.get(o) || []), id]); objects.set(id.slice(0, 15), o); }
  }
  const out = [];
  for (const [o, list] of byObject) {
    // A Case's name is CaseNumber: the field object-info marks nameField (a Contact lists FirstName first), Name when it cannot be read.
    const info = await lib.api.call(state.s, `/ui-api/object-info/${o}`, { as: 'admin', signal }).catch(miss);
    const field = Object.entries(info?.fields ?? {}).find(([, f]) => f?.nameField)?.[0] ?? info?.nameFields?.[0] ?? 'Name';
    // A Task's Subject is a picklist word such as Call, which a button label holds too: the org's value, not this record's.
    const named = ['Picklist', 'ComboBox'].includes(info?.fields?.[field]?.dataType) ? [] : [field];
    // An autonumber (a squawk's SQ26115715 inside a longer Name): UI API has no flag, so a read-only String that is no formula.
    const autos = Object.entries(info?.fields ?? {}).filter(([k, f]) => k !== 'Id' && f?.dataType === 'String' && f.createable === false && f.updateable === false && f.calculated === false).map(([k]) => k);
    const fields = [...new Set([...named, ...autos])];
    if (!fields.length) continue;
    const q = `SELECT Id, ${fields.join(', ')}, CreatedDate FROM ${o} WHERE Id IN (${list.map((x) => `'${x}'`).join(',')})`;
    const rows = (await lib.api.call(state.s, `/query?q=${encodeURIComponent(q)}`, { as: 'admin', signal }).then((r) => r?.records, miss)) ?? [];
    for (const r of rows) {
      if (r[fields[0]]) labels.set(r.Id.slice(0, 15), String(r[fields[0]]));
      if (Date.parse(r.CreatedDate) >= since) for (const f of fields) if (r[f]) out.push({ id: r.Id, name: String(r[f]), field: f, nameField: named.includes(f) });
    }
  }
  return { made: out, objects, labels, unread };
}
// The literals a route holds: every record Id, and the Name of a record this run created in every step that holds it, unless
// a step up to the one that returned its id (from) holds it: the route typed that Name, so a replay makes it again.
async function literalsOf(led, route, from = new Map()) {
  const ids = lib.combinations.literalIds(route);
  const { made, objects, labels, unread } = await madeNames(led, [...ids.map((h) => h.value), ...from.keys()]);
  const names = made.flatMap(({ id, name, field, nameField }) => {
    const record = { record: id.slice(0, 15), object: objects.get(id.slice(0, 15)), field, nameField };
    const at = route.flatMap(({ tool, args }, step) => { const hit = lib.combinations.argStrings(args).find(([, v]) => lib.combinations.holdsName(v, name)); return hit ? [{ step, tool, arg: hit[0], value: name, kind: 'name', ...record }] : []; });
    return at[0]?.step <= (from.get(id.slice(0, 15)) ?? -1) ? [] : at;
  });
  const of = (h) => { const record = h.value.slice(0, 15); return { record, object: objects.get(record), label: labels.get(record) }; };
  return { hits: [...ids.map((h) => ({ ...h, ...of(h) })), ...names], unread };
}
// The end save's swap (Dave, 2026-12-06): each literal becomes a {{name}} whose catalogue value is the saved one, so a same-org replay
// runs. taken is the catalogue's placeholders; a name there with another value gets _<hash>. Gives the route, new entries, swaps and leftovers.
const bare = (api) => api.replace(/__c$/, '').replace(/^[A-Za-z0-9]+?__/, ''); // stackng__SquawkID__c -> SquawkID
function swapLiterals(route, hits, taken, hash) {
  const index = new Map(); // a record's number among its object's records
  const count = {};
  const entries = {};
  const named = new Map(); // value -> placeholder
  for (const h of hits) {
    if (named.has(h.value)) continue;
    const obj = h.object ? bare(h.object).replace(/^./, (c) => c.toLowerCase()) : 'record';
    if (!index.has(`${obj}:${h.record}`)) index.set(`${obj}:${h.record}`, (count[obj] = (count[obj] || 0) + 1));
    const n = index.get(`${obj}:${h.record}`);
    const base = `${obj === 'record' || n > 1 ? `${obj}${n}` : obj}${h.kind === 'id' ? 'Id' : h.nameField ? 'Name' : bare(h.field)}`;
    // Free when unused, or holding this value (an Id's 15- or 18-character form); an entry with no value (create, text) is not.
    const fits = (n) => { const had = entries[n] ?? (n in taken ? taken[n] ?? {} : undefined); return had === undefined || (h.kind === 'id' ? String(had.value).slice(0, 15) === h.record : had.value === h.value); };
    // The hashed name is checked too: one held with another value would replay against that record.
    let name = base;
    for (let k = 1; !fits(name); k += 1) name = k === 1 ? `${base}_${hash}` : `${base}_${hash}_${k}`;
    const where = h.object ? `a ${h.object} record` : 'a record whose object could not be read';
    if (!entries[name] && !(name in taken)) entries[name] = { about: `${h.kind === 'id' ? `${where} Id` : `the ${h.field} of ${where}`}, saved from ${h.label ?? h.value}`, value: h.value };
    named.set(h.value, name);
  }
  const swap = (v) => [...named].reduce((text, [lit, name]) => text.replace(idPattern(lit), `{{${name}}}`), v);
  const out = route.map((x) => ({ ...x, args: JSON.parse(JSON.stringify(x.args), (_, v) => (typeof v === 'string' ? swap(v) : v)) }));
  // ponytail: a Name held only URL-encoded (SMOKE+TEST+42) is not swapped; it stays a literal the promote refuses.
  const all = lib.combinations.argStrings(out.map((x) => x.args)).map(([, v]) => v);
  const left = hits.filter((h) => all.some((v) => (h.kind === 'id' ? new RegExp(idPattern(h.value).source).test(v) : lib.combinations.holdsName(v, h.value))));
  // A literal inside another one swapped first (an autonumber inside its Name) is gone with it: no placeholder of its own.
  const held = JSON.stringify(out);
  const swapped = hits.filter((h) => !left.includes(h) && held.includes(`{{${named.get(h.value)}}}`)).map(({ step, arg, value }) => ({ step, arg, value, placeholder: `{{${named.get(value)}}}` }));
  // Entries and needs follow the placeholders the saved route holds: a value swapped in one step and left in another still needs its entry.
  const inRoute = (k) => held.includes(`{{${k}}}`);
  return { route: out, entries: Object.fromEntries(Object.entries(entries).filter(([k]) => inRoute(k))), swapped, left, needs: [...new Set(named.values())].filter(inRoute) };
}
// auto, the default, lets the tester promote what it judges sound; manual leaves every route to a person. An unknown value
// reads as manual, so a typo meant to keep a person in the loop never promotes; the route is still kept, with a warning.
function promoteMode() {
  const raw = String(process.env.SF_TESTER_PROMOTE || '').trim().toLowerCase();
  const mode = raw === '' || raw === 'auto' ? 'auto' : 'manual';
  return { mode, ...(!['', 'auto', 'manual'].includes(raw) && { warning: `SF_TESTER_PROMOTE is "${raw}", read as manual: set auto or manual` }) };
}
async function saveRun(led, title, steps, weak, from) {
  const no = (reason, more) => ({ saved: false, reason, ...more });
  // replay runs only tested routes: a route kept as a candidate runs once it is promoted.
  const sq = (text) => `'${text.replace(/'/g, `'\\''`)}'`; // single-quoted for a shell, an apostrophe closed and escaped
  const replay = (id, file) => `node ${sq(join(__dirname, 'cli.js'))} replay --catalogue ${sq(file)} --org ${sq(led.org)} --only '^${id}$'`;
  try {
    if (led.saveRoutes === false) return no('SAVE_ROUTES_OFF'); // sf_start's saveRoutes, off by default on production
    if (!steps.length) return no('NO_STEPS');
    const checked = (list) => list.some((x) => !x.weak && x.tool in checks.FAIL && (!checks.NEEDS_EXPECT.includes(x.tool) || x.args.expect) && !(x.tool === 'sf_list' && checks.LIST_UNCHECKED.includes(x.args.action)));
    // A negative scenario's step that fails on purpose is never captured, so its route would pass what it should refuse.
    if (led.kinds.get(title) === 'negative') return no('NEGATIVE');
    // weak: no check ran in this scenario; a check that ran but was never captured (a trimmed route) leaves none in steps.
    if (weak || !checked(steps)) return no('NO_CHECK');
    // A look before the scenario opens its page (errors, toasts, whoami) is not replayed, except an sf_api whose id a kept later
    // step uses (no page read, so it replays alone; a snapshot's id came from an earlier page). Walked from the page back, so a
    // chain of ids keeps every link.
    // A verify call needs no page, so one before the page opens is kept where it ran and is no entry.
    const cut = steps.findIndex((x) => !LOOKS.includes(x.tool) && x.tool !== 'sf_verify_checks');
    const at = cut < 0 ? steps.length : cut;
    const rest = steps.slice(at);
    // A scenario that starts on the page the last one left, and opens none of its own, opens it with that one's last entry
    // (sf_open_record for a page opener); one that opens its own after a step that is not a look stays NO_ENTRY.
    // Only a step that moves the page counts (a page opener on the kept record does not); a first step that opens it needs none.
    const kept = from?.tool === 'sf_open_record' ? String(from.args.recordId).slice(0, 15) : undefined;
    const moves = (x) => isEntry(x) && (ENTRY.includes(x.tool) || String(x.args.recordId).slice(0, 15) !== kept);
    if (from && rest[0] && !isEntry(rest[0]) && !rest.some(moves)) rest.unshift({ ...from, weak: true });
    const later = rest.map((y) => strings(y.args));
    // The first sf_api that returned each id is the one the swap points at, so a later read of the same id would replay for nothing.
    const first = new Map();
    steps.slice(0, at).forEach((y, k) => { if (y.tool === 'sf_api' && y.recordId && !first.has(y.recordId)) first.set(y.recordId, k); });
    const lead = [];
    const verified = new Set(); // a retried verify keeps its last run only, so a replay runs each validate once
    // Keys sorted at every level, and only and each persona's permissionSets (sets, not lists), so another order is one call.
    const keyOf = (x) => {
      const sorted = (a) => (Array.isArray(a) ? [...a].sort() : a);
      const { only, checks } = x.args ?? {};
      const args = { ...x.args, only: sorted(only), checks: Array.isArray(checks) ? checks.map((c) => (c?.persona ? { ...c, persona: { ...c.persona, permissionSets: sorted(c.persona.permissionSets) } } : c)) : checks };
      return JSON.stringify(args, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
    };
    for (let i = at - 1; i >= 0; i -= 1) {
      const x = steps[i];
      if (x.tool === 'sf_verify_checks') {
        const key = keyOf(x);
        if (verified.has(key)) continue;
        verified.add(key);
      } else {
        if (first.get(x.recordId) !== i) continue;
        const re = new RegExp(idPattern(x.recordId).source); // no g, so test keeps no lastIndex
        if (!later.some((list) => list.some((v) => re.test(v)))) continue;
      }
      lead.unshift(x);
      later.push(strings(x.args));
    }
    // The session's access check leads the route, unless the route already runs the same call.
    if (led.verify && !steps.some((x) => x.tool === 'sf_verify_checks' && keyOf(x) === keyOf(led.verify))) lead.unshift(led.verify);
    // A route must open its own page to replay alone: the first step that is not a look opens it.
    if (!rest[0] || !isEntry(rest[0])) return no('NO_ENTRY');
    // The route's own check comes after its page opens.
    if (!checked(rest)) return no('NO_CHECK');
    // A layout check reads px: unless a step of the route sets the viewport before it, the route sets the size the first check ran at
    // (no browser is read at save time) after its page opens.
    const gauge = rest.findIndex((x) => checks.LAYOUT.includes(x.tool) && x.args.expect);
    const sized = gauge < 0 || rest.slice(0, gauge).some((x) => x.tool === 'sf_viewport') ? rest : [rest[0], { tool: 'sf_viewport', args: { ...(rest[gauge].viewport ?? lib.session.VIEWPORT) } }, ...rest.slice(1)];
    steps = [...lead, ...sized];
    // An id an earlier step returned is that run's record: the route reads it from the step again, as sf_run_route resolves.
    // Swapped inside each string value, so a JSON escape such as the n of a newline is not read as an id character.
    const ids = []; // each earlier step's id, as its pattern (built once) and the reference that replaces it
    const route = steps.map(({ tool, args, recordId, idAt }, j) => {
      const refer = (v) => (typeof v === 'string' ? ids.reduce((text, [re, ref]) => text.replace(re, () => ref), v) : v);
      const step = { tool, args: JSON.parse(JSON.stringify(args, (_, v) => refer(v))) };
      if (recordId) ids.push([idPattern(recordId), `{{step${j}.${idAt}}}`]);
      return step;
    });
    try { planRoute(route); } catch (e) { return no('BAD_ARGS', { message: e.message }); }
    const into = catalogueOf(); // the session's own catalogue
    const { placeholders: taken } = lib.combinations.own(into); // NO_CATALOGUE before any org read
    // Each record literal becomes a {{name}} placeholder; one that cannot be swapped keeps the route a candidate sf_promote_route refuses.
    // A step whose own args held the id (an open) only echoed it: it made nothing, so a Name before it is no typed one.
    const echoed = (x) => strings(x.args).some((v) => new RegExp(idPattern(x.recordId).source).test(v));
    const returned = new Map(steps.flatMap((x, j) => (x.recordId && !echoed(x) ? [[x.recordId.slice(0, 15), j]] : [])));
    const { hits, unread } = await literalsOf(led, route, returned);
    const own = (await lib.validity.read(state.s)) || {};
    const persona = own.persona ?? await lib.validity.personaOf(state.s); // the read already names a logged-in user
    // Every id carries a short hash of the title: two titles that slug alike, or not at all, keep ids of their own. A remap
    // also hashes the route it replaces, its steps, app and page, not the persona's set hashes, which a timeout can drop:
    // its Draft never takes the stale route's id, a different remap waits beside it, the same remap twice is DUPLICATE_ID.
    const replaces = led.plan?.[title]?.replaces;
    const validity = persona ? { ...own, persona } : Object.keys(own).length ? own : undefined;
    const hash = createHash('sha1').update(replaces ? `${title}\0${replaces}\0${JSON.stringify([route, validity?.app, validity?.page])}` : title).digest('hex').slice(0, 6);
    const slug = `${lib.combinations.slug(title) || 'scenario'}-${hash}`;
    const { route: swappedRoute, entries, swapped, left: literals, needs } = swapLiterals(route, hits, taken, hash);
    // A route with no literal left is promoted as sf_save_route promotes; a persona route or a remap waits for a person.
    const { mode, warning } = promoteMode();
    const promoted = mode === 'auto' && !literals.length && !unread && !validity?.persona && !replaces;
    const { saved, file } = lib.combinations.save({
      id: `${slug}@scenario`, component: slug, container: 'scenario', interaction: 'as the scenario ran', task: title,
      requirement: led.plan?.[title]?.requirement ?? title, ...(replaces && { replaces }), needs, ...(!led.noApp && { app: led.app ?? state.s?.app?.developerName }), route: swappedRoute, validity, literals,
    }, { file: into, promoted, placeholders: entries });
    // A route promoted now just passed in this run: its requirement waits no more this run, as a replay lifts it.
    const want = led.plan?.[title]?.requirement?.trim();
    if (promoted && want) (led.lifted ??= new Set()).add(want);
    return { saved: true, id: saved.id, file, replay: replay(saved.id, file), promoted, ...(warning && { warning }), ...(swapped.length && { placeholders: swapped }), ...(literals.length && { literals, note: `kept a candidate that sf_promote_route refuses: ${lib.combinations.literalMessage(literals)}` }), ...(unread && !literals.length && { unread, note: 'kept a candidate: a record\'s Name could not be read, so a created Name may be left in a step; check the steps before sf_promote_route' }) };
  } catch (e) {
    const code = e.code ?? 'UNEXPECTED';
    // Only a bug in saving is not an SfUiError: sf_end lists it with the run's tool errors.
    if (!(e instanceof lib.SfUiError)) checks.noteError(led, { tool: 'sf_scenario', code, message: e.message });
    return no(code, { message: e.message, ...(code === 'DUPLICATE_ID' && { id: e.evidence.id, replay: replay(e.evidence.id, e.evidence.file) }) });
  }
}

tool('sf_scenario', 'Mark the scenarios you test the requirements with, so the transcript shows each one under its requirement and `end` can judge it. plan lists them before the first step, each with its requirement, its source (requirement, brief or org rule) and a technique where one applies. start names the one you begin; end with result closes one: PASS or FAIL, with reason on a FAIL. One call can end one scenario and start the next; start a scenario before ending it, and one call with the same start and end does both, for a scenario you FAIL without trying (a PASS that way is BAD_ARGS). end returns checks, the typed records its session made since start; verdict, PASS or FAIL by code (on a positive scenario any check whose last record failed makes it FAIL whatever result says; a negative keeps result); overruled: true when verdict differs from result; unplanned: true when no plan on this session named the scenario, so it was judged as positive; explain, on a FAIL verdict only: the likely cause of the red read from metadata, one line each (CAUSE <what, its source: org or branch file>; observed: <what the run saw> [predicted]), else NO CAUSE: searched N, plus NOT SEARCHED: <why> for a source it could not read, and for a failed sf_assert_field whose record holds the expected value while the page showed another, that page read again after a reload when the page still shows the record and no form or dialog is open: STALE: <Obj>.<Field> showed "<ui>" until a reload, then "<api>" as the record holds [verified], or NOT STALE: <Obj>.<Field> still shows "<ui>" after a reload while the record holds "<api>" [verified], observed and never a cause (all read after the verdict, which they never change); an Apex action the page made during the scenario that came back in an ERROR state (recorded from sf_start on, whether or not sf_apex records) is a CAUSE naming its Class.method, its error\'s first line, its class file and the LWC bundles that import the class, in the project the session\'s sf_verify_checks read; and weak: true on a PASS whose checks are all missing or marked weak (a layout check whose expect copied a px number or a style value from an earlier reading of the same aim carries weak: true and a reason, and counts as no check). On a session that sent a plan (steps are captured only after one, else end gives NO_STEPS), a PASS verdict whose steps open a page (or, when the first step after the leading looks opens no page and no later step opens one, an sf_assert_field, sf_form_model or sf_actions on the record shown not counting, start on the page the last scenario\'s last entry step opened, since sf_start or sf_login_as, which then leads the route: an sf_assert_field, sf_form_model or sf_actions page as sf_open_record of its record; never after sf_create_record or sf_edit_record, an entry by an id a step of that scenario returned, an entry that ran but was not recorded, a failed step that acts on the page, a route that failed after its entry, or a record page the page no longer shows at its end, which leave NO_ENTRY until the next entry) and then hold a check also saves them as a route in your catalogue, the session\'s sf_start catalogue or else SF_TESTER_COMBINATIONS (looks before the page opens are left out, except the first sf_api that returned an id a later step uses; an sf_verify_checks call with a green verdict and no since is kept where it ran, before the page opens too (there, a call repeated with the same arguments once, the last), with no org and its checksFile or project stored relative to the catalogue\'s folder; the session\'s last such call on its own org, outside a scenario and with no only, before the plan too, leads every route end saves until sf_end, or an sf_start that is not a restart of the live session on the same org, unless the route holds the same call; a route needs a check that is not marked weak after its page opens). A route that holds an sf_measure or sf_on_top with expect also gets an sf_viewport step you never ran, at the size live when its first such check ran. End returns route, { saved: true, id, file, replay, promoted } with replay the command that runs it once it is tested. Each record Id the route holds, and the Name or an autonumber of a record created since sf_start whose Id a step returned and that no step up to that one holds, becomes a {{name}} placeholder (squawkId, squawkName, squawkSquawkID; a second record squawk2Id; record1Id for an Id whose object cannot be read; _<hash> for a name your catalogue holds with another value), listed in the route\'s needs, given a catalogue entry whose value is the saved one so a replay on the same org runs as saved, and returned as placeholders (step, arg, value, placeholder). A route with no literal left is saved tested (promoted: true) under SF_TESTER_PROMOTE auto, the default, and a candidate under manual or any other value (with a warning); a persona route or a remap stays a candidate. A literal end cannot swap (a Name held only URL-encoded) is returned in literals with a note: that candidate sf_promote_route refuses. Or { saved: false, reason } (NO_CATALOGUE, DUPLICATE_ID, NO_CHECK, NEGATIVE, NO_ENTRY, BAD_ARGS, NO_STEPS, SAVE_ROUTES_OFF when sf_start\'s saveRoutes is off, or the code of the error that stopped the save, with its message); a FAIL has no route. A start of a positive scenario whose planned requirement (trimmed) equals a tested route\'s in your catalogue, in the session\'s app or a route that names none, returns routeFirst, each such route\'s id, placeholders, the values they were saved with and sf_run_route call: until sf_run_route replays one of those routes in the scenario (its id and its saved steps, a {{name}} placeholder a wildcard and a {{stepN.path}} sent as saved; green, red or STALE_ROUTE), the tools that open, read through or act on the page are refused ROUTE_FIRST; looks, logins and the run\'s records are not, and the scenario\'s end, or a start on another org, lifts it (a retried start keeps a refusal a replay lifted or one still due, and sets one when its plan brings the requirement). A replay lifts its requirement for the run: a later scenario of it gets no routeFirst until sf_end or a start on another org, and a negative scenario never gets one. Pass the session the checks ran on; with no session a plan, start or end is refused while a named session is open, and "default" names the default one. Changes nothing in the org.',
  {
    plan: z.array(z.object({
      title: z.string().min(1),
      kind: z.enum(['positive', 'negative']),
      requirement: z.string().min(1).optional().describe('the requirement it belongs to, word for word from the brief (a saved route reports it); the title is its short label'),
      source: z.enum(['requirement', 'brief', 'org rule']).optional(),
      technique: z.string().min(1).optional().describe('invalid partition, boundary, decision table, state transition, access'),
      persona: z.string().min(1).optional().describe('the user it runs as'),
      replaces: z.string().min(1).optional().describe('the id of the saved route sf_run_route refused as STALE_ROUTE, which this scenario finds again: its Draft names it, and the stale route is left as it is. A different remap of the same route waits beside the first Draft; once a person promotes one, the other cannot be promoted (ALREADY_REPLACED) and is run again'),
    })).min(1).optional(),
    start: z.string().min(1).optional().describe('the title of the scenario you begin'),
    end: z.string().min(1).optional().describe('the title of the scenario you finish'),
    result: z.enum(['PASS', 'FAIL']).optional().describe('with end'),
    reason: z.string().optional().describe('on a FAIL: what the page did instead'),
  },
  async ({ session, ...mark }) => { // session only leaves mark: the wrapper already made it state.id
    const id = state.id;
    if (!known(id)) throw noSession(id);
    if (!mark.plan && !mark.start && !mark.end) throw new lib.SfUiError('BAD_ARGS', 'give plan, start or end', {});
    if (!mark.end !== !mark.result) throw new lib.SfUiError('BAD_ARGS', 'end and result go together', { end: mark.end, result: mark.result });
    // A one-call start and end ran no steps, so it can only be a FAIL without trying, never a PASS.
    // The refusal applies nothing, so a plan sent with it must be sent again.
    if (mark.end && mark.end === mark.start && mark.result === 'PASS') throw new lib.SfUiError('BAD_ARGS', `a PASS needs its own steps: start the scenario, run them, then end it${mark.plan ? '; the plan in this call was not applied: send it again with the start' : ''}`, { start: mark.start, end: mark.end });
    // A call (or a route) naming no session lands on the default ledger; a named session's checks would miss it.
    if (!state.scoped && (mark.plan || mark.start || mark.end)) {
      const open = openNamed();
      if (open.length) throw new lib.SfUiError('BAD_ARGS', `no session given and a named session is open; pass the session your checks run on (open: ${open.join(', ')}), or "default" for a plan or scenario for it; in a route, pass it to sf_run_route`, { open });
    }
    const seen = new Set();
    const dup = mark.plan?.find((p) => seen.has(p.title) || (seen.add(p.title), false));
    if (dup) throw new lib.SfUiError('BAD_ARGS', `plan has two scenarios titled "${dup.title}": a title names one scenario`, { title: dup.title });
    const out = { ok: true, ...mark };
    // The plan's kinds ride on the session's ledger, kept even when the plan comes before sf_start, so end can judge a positive scenario by its checks.
    const led = (mark.plan || mark.start || mark.end) && checks.ledger(ledgers, id);
    for (const p of mark.plan || []) led.kinds.set(p.title, p.kind);
    if (mark.end && mark.end === mark.start) checks.begin(led, mark.start); // one call does both: a FAIL without trying
    // The plan keeps each title's requirement; a re-plan that leaves it out keeps the earlier one.
    if (mark.plan) {
      led.plan = { ...led.plan };
      for (const { title, requirement, replaces } of mark.plan) if (requirement || replaces) led.plan[title] = { ...led.plan[title], ...(requirement && { requirement }), ...(replaces && { replaces }) };
    }
    if (mark.end) {
      Object.assign(out, checks.finish(led, mark.end, mark.result));
      const steps = led.steps;
      // Read after the verdict, so a cause never decides one.
      // sf_start's explain: false leaves a run's reds unexplained, as a bench arm without explain needs.
      if (out.verdict === 'FAIL' && led.explain !== false) {
        const failed = [...checks.latest(out.checks).filter((c) => c.pass === false), ...(led.missed || [])];
        // A copy: an Apex call failing during gather's reload came after the verdict.
        out.explain = explain({ failed, steps: steps.map((x) => x.tool), verify: led.verifyAt, blocked: led.blocked, apex: [...(led.apexFailed ?? [])], ...(await gather(state.s, led.blocked, { org: led.org, verify: led.verifyAt, failed, form: !!state.form, ms: EXPLAIN_READ_MS })) });
      }
      led.steps = [];
      // The page this scenario started on, then the one it leaves.
      const from = led.lastEntry;
      // A create or edit leaves a form, not a page a replay can reopen: no page is kept after one.
      const last = steps.findLast(isEntry);
      // A page opener (an assert, a form read) is kept as its record page, so the next route never replays its check.
      const page = (x) => (PAGE_OPENERS.includes(x.tool) ? { tool: 'sf_open_record', args: { recordId: x.args.recordId } } : x);
      // An id a step of this scenario returned is a reference in its own route, never a literal another route can open;
      // a step whose own args held the id it returned (an open, an assert) only echoed it.
      const has = (x, id) => strings(x.args).some((v) => new RegExp(idPattern(id).source).test(v));
      const made = (x) => steps.slice(0, steps.lastIndexOf(x)).some((y) => y.recordId && !has(y, y.recordId) && has(x, y.recordId));
      const kept = led.lost ? undefined : !last ? from : ['sf_create_record', 'sf_edit_record'].includes(last.tool) || made(last) ? undefined : page(last);
      // A record page is kept only while the page still shows it: a click may have moved to another record since.
      // ponytail: a tab, list, related list or search entry is not checked against the URL; check it if such a replay fails.
      led.lastEntry = kept?.tool === 'sf_open_record' && !lib.nav.showsRecord(state.s?.page?.url?.() ?? '', kept.args.recordId) ? undefined : kept;
      // The code's verdict decides, so a PASS that a failed check overruled saves nothing.
      if (out.verdict === 'PASS') out.route = await saveRun(led, mark.end, steps, out.weak, from);
      // A remap is cleared once it has saved (or its Draft already stands); a FAIL, or a PASS that saved nothing, keeps it for the retry.
      if ((out.route?.saved || out.route?.reason === 'DUPLICATE_ID') && led.plan?.[mark.end]?.replaces) { const { replaces, ...kept } = led.plan[mark.end]; led.plan = { ...led.plan, [mark.end]: kept }; }
    }
    if (led?.routeFirst?.scenario === mark.end) delete led.routeFirst;
    if (mark.start && mark.start !== mark.end) {
      const retried = led.open === mark.start;
      checks.begin(led, mark.start);
      // A retried start keeps a refusal still due; one that brings the plan the first lacked sets it.
      led.routeFirst = routesFor(led, mark.start) ?? (retried ? led.routeFirst : undefined);
      if (led.routeFirst) out.routeFirst = led.routeFirst.routes;
    }
    return out;
  });

const MIN_APP_MS = 5_000; // the least time worth giving openApp
tool('sf_start', 'Start a browser session logged into Lightning as the owner of an sf CLI alias, ending that session first if open. With session "new" it opens another browser beside the others (a parallel tester) and returns its id to pass as session on every later call. serverSkewMs is the org clock minus the one every at uses, to about 1 s. timings is the milliseconds each stage of the start took, also in a failure\'s evidence, where failed is the stage that threw. At SF_TESTER_MAX_SESSIONS (default 4) it first closes the "new" session idle longest past SF_TESTER_CAP_IDLE_MS (default 2 min), then throws TOO_MANY_SESSIONS if none is. With app it opens that Lightning app (record pages, layouts and components can differ by app); without, the page is in the user\'s last-used app. appLabel, with app only, is the app label a route sf_scenario end saves in place of app. Returns app, the app the page is in (a developer name that is also another app\'s label opens the one it names, with warning on app; with no app asked for, null and appReason when it cannot be read), headed, whether the browser shows a window, and production: true on a production org: edit or delete only test records and ones the brief names there. saveRoutes says whether sf_scenario end saves a passing scenario\'s route (reason SAVE_ROUTES_OFF when not): off by default on a production org. explain: false leaves every FAIL that sf_scenario end gives without its explain lines, and the result then says explain: false. A start on the same org keeps the open scenario, and keeps the access check that leads saved routes (the last green whole-file sf_verify_checks) only when it restarts a live browser; a start on another org drops both: after a start that was not a live restart, run sf_verify_checks again. Throws APP_UNAVAILABLE, listing the apps the user can open, AMBIGUOUS for a label two apps share, and APP_NOT_OPENED when the app\'s page never loads. The whole call has one 150 s deadline, covering the browser launch, the login, the page\'s user and app reads, opening app and the Login As policy read: START_TIMEOUT when any of them runs past it, or when under 5 s is left to open app. When the alias\'s user is not known to hold View All Data (a persona\'s own alias, or one whose View All Data read failed), a failed policy read gives loginAsEnabled null and loginAsUnread with the reason; the start goes on, and sf_login_as reads the policy again. On an alias known to hold View All Data a failed policy read fails the start. headed: true on a host with no display throws NO_DISPLAY. budget is the tool calls this session may make (none by default, and 0 is none; a restart that leaves it out keeps it). A call past it throws BUDGET_SPENT, a restart of the same session included (a restart with a new budget too); the server cannot tie a new session to the run, so a tester must not start one after it; sf_scenario, sf_end, the tools that need no session (bar sf_verify_checks, which is counted) and up to five admin sf_api reads of /queryAll are never refused, and a route is one call, plus one for each sf_verify_checks step. The first sf_start of a session is not counted. catalogue names this session\'s own route catalogue, which sf_combinations, sf_scenario end, sf_save_route and sf_promote_route given this session read instead of SF_TESTER_COMBINATIONS (BAD_ARGS before the browser opens for a path that is not absolute, not .json, in no folder, not a file, an existing file that is not a route catalogue or cannot be read, or the bundled one); a restart on the same org that leaves it out keeps the session\'s, and a new session or another org starts with none, never another session\'s.',
  {
    org: z.string().min(1).describe('sf CLI alias or username'),
    session: z.string().min(1).optional().describe('"new" for a session of your own; an id sf_start returned to restart it; leave out for the default session'),
    app: z.string().min(1).optional().describe('the Lightning app to test in, by developer name or label (any case); a later sf_login_as re-opens it'),
    appLabel: appLabelInput,
    headed: z.boolean().optional().describe('true opens a visible browser window, for a person who wants to watch the run; a restart that leaves it out keeps the last choice for that session, headless at first'),
    budget: z.number().int().min(0).optional().describe('tool calls this session may make before BUDGET_SPENT; 0 for no limit; a restart that leaves it out keeps the last one for that session, none at first'),
    saveRoutes: z.boolean().optional().describe('whether sf_scenario end saves a passing scenario\'s route; off by default on a production org, on elsewhere; a restart that leaves it out keeps the last one given for that session on the same org, and takes the default on another'),
    explain: z.boolean().optional().describe('whether sf_scenario end explains a FAIL (on by default); false turns it off for this session, as a comparison without explain needs; a restart on the same org that leaves it out keeps the last one given'),
    catalogue: z.string().min(1).optional().describe('absolute path of your own route catalogue (.json; the file is made at the first save), e.g. <ticket task folder>/assets/routes.json: sf_combinations, sf_scenario end, sf_save_route and sf_promote_route given this session use it instead of SF_TESTER_COMBINATIONS'),
  },
  async ({ org, session = 'default', app, appLabel, headed, budget, saveRoutes, catalogue, explain: explainOn }, { signal }) => {
    if (catalogue !== undefined) assertCatalogue(catalogue); // before the browser opens
    const deadline = Date.now() + lib.session.START_MS; // one deadline for the launch, the login and the app open
    const sw = stopwatch();
    if (session !== 'new' && !known(session)) throw noSession(session);
    const id = session === 'new' ? `s${(minted += 1)}` : session;
    // The last start that ran on this id, kept on its ledger, so a restart that leaves headed out keeps the window.
    const show = headed ?? ledgers.get(id)?.headed ?? false;
    // No default: calls per run differ by org, so only a stated budget caps a run (2026-11-11); the bench states none.
    const limit = budget ?? ledgers.get(id)?.budget ?? 0;
    const user = await usernameOf(org); // unread: never the same org
    const sameUser = !!user && ledgers.get(id)?.user === user; // the org of the last start on this id, by username
    const routesAsked = saveRoutes ?? (sameUser ? ledgers.get(id).routesAsked : undefined); // kept on the same org only
    const explaining = explainOn ?? (sameUser ? ledgers.get(id).explain : undefined) ?? true; // so is explain, on by default
    // A live browser on this id: a restart within the run, not a new run on a ledger a dead one left.
    const was = sessions.get(id)?.s;
    const live = !!was && was.browser?.isConnected?.() !== false && !was.page?.isClosed?.();
    await close(id);
    const idle = [...sessions.values()].filter((e) => e.id !== 'default' && Date.now() - e.used > IDLE_MS);
    await Promise.all(idle.map((e) => reap(e.id)));
    checks.sweep(ledgers, sessions, IDLE_MS, id); // not the id being started: its browser is between close and launch
    // At the cap, the session idle longest past CAP_IDLE_MS (a tester that ended without sf_end) gives way first.
    if (sessions.size >= MAX_SESSIONS) {
      const stale = [...sessions.values()].filter((e) => e.id !== 'default' && e.s && !e.busy && Date.now() - e.used > CAP_IDLE_MS).sort((x, y) => x.used - y.used)[0];
      if (stale) await reap(stale.id);
    }
    if (sessions.size >= MAX_SESSIONS) {
      const open = [...sessions.values()].map((e) => ({ session: e.id, ...(e.busy ? { busy: true } : { idleS: Math.round((Date.now() - e.used) / 1000) }) })); // used is a busy call's start
      throw new lib.SfUiError('TOO_MANY_SESSIONS', `${MAX_SESSIONS} sessions are open (${open.map((o) => o.session).join(', ')}); sf_end one, or raise SF_TESTER_MAX_SESSIONS`, { max: MAX_SESSIONS, open });
    }
    const entry = { id, s: null, form: null, rec: null, used: Date.now() };
    sessions.set(id, entry); // held while the browser starts, so parallel starts count against the cap
    sw.mark('close'); // ending this id's last session and any idle ones
    try {
      const creds = await lib.session.fromAlias(org);
      sw.mark('auth');
      state.token = creds.accessToken; // the call's own entry: a first start has no session to redact by yet
      entry.s = await lib.session.start(creds, { headless: !show, deadline });
      // Every Apex action in an ERROR state from here on; a scenario start clears them, so explain names only its own.
      lib.apex.failures(entry.s, (call) => { const l = ledgers.get(id); if (l) checks.noteApex(l, call); });
      sw.mark('browser'); // the launch, the org reads and the first Lightning page
      // Too little left to open an app is the start's deadline, not an app that failed to open in 0.001 s.
      if (app && lib.session.left(deadline) < MIN_APP_MS) throw new lib.SfUiError('START_TIMEOUT', `the start deadline left under ${MIN_APP_MS / 1000} s to open ${app}`, { deadlineMs: lib.session.START_MS });
      // openApp's cuts are all timeouts: one at a timeout the start deadline set is START_TIMEOUT, at its own 60 s cap APP_NOT_OPENED.
      const rest = lib.session.left(deadline);
      const inApp = app ? { app: await lib.session.openApp(entry.s, app, { timeout: Math.min(rest, 60_000) }).catch((e) => { throw e.code === 'APP_NOT_OPENED' && rest <= 60_000 ? lib.session.startTimeout({ read: true, message: e.message.replace(/^APP_NOT_OPENED: /, ''), evidence: e.evidence }, lib.session.START_MS) : e; }) }
        : await lib.session.byDeadline(appNow(entry.s), deadline, "the page's app").catch((e) => { throw e.name === 'TimeoutError' ? lib.session.startTimeout(e, lib.session.START_MS) : e; });
      sw.mark('app');
      // The same deadline: a hung org answer is START_TIMEOUT, as it is inside start().
      // A policy an alias not known to hold View All Data (a persona's, or one whose flag read failed) cannot read is unknown:
      // only a Login As needs it, and sf_login_as reads it again. A known admin's failed read fails the start.
      const policy = await lib.session.loginAsEnabled(entry.s, { signal: AbortSignal.timeout(lib.session.left(deadline)) }) // after Lightning loaded
        .catch((e) => { if (e.name === 'TimeoutError') throw lib.session.startTimeout(Object.assign(e, { read: true }), lib.session.START_MS); if (entry.s.viewAllData !== true && e instanceof lib.SfUiError) return { loginAs: null, unread: e.message }; throw e; });
      sw.mark('policy');
      // Another sf_start or sf_end on this id, or the idle close, ran during the launch: this browser has no owner.
      if (sessions.get(id) !== entry) throw new lib.SfUiError('SESSION_REPLACED', `another sf_start or sf_end on ${id} ran while this one started, so this browser was closed`, { session: id });
      // The caller gave up (a client timeout, an interrupt): nobody learns this id, so free it now.
      if (signal?.aborted) throw new lib.SfUiError('CANCELLED', `the caller cancelled sf_start, so ${id} was closed`, { session: id });
      const routes = routesAsked ?? !entry.s.production;
      const led = checks.ledger(ledgers, id);
      if (!sameUser) lib.improvements.endRun(id); // a gap recorded after the last run's sf_end is not this run's
      // Another org is a new run. The same org goes on with its open scenario; only a live restart keeps its access check.
      if (!sameUser) Object.assign(led, { verify: undefined, open: null, lifted: undefined, gen: led.gen + 1 });
      else if (!live) Object.assign(led, { verify: undefined, gen: led.gen + 1 });
      // Only a start that succeeded sets it; one that leaves it out keeps the session's on the same org, and another org is a new run.
      const ownCatalogue = catalogue ?? (sameUser ? led.catalogue : undefined);
      // The run's start, which a record's CreatedDate is read against; a restart on the same org is the same run.
      if (!sameUser || !led.started) led.started = Date.now() + (entry.s.serverSkewMs ?? 0);
      Object.assign(led, { catalogue: ownCatalogue, user, headed: show, budget: limit, routesAsked, saveRoutes: routes, explain: explaining, org, steps: [], lastEntry: undefined, app: app && (appLabel ?? app), noApp: false }); // a started session has a ledger, so a check never has to make one; app as asked (or its quoted label), for the route's entry
      return { session: id, headed: show, ...(entry.s.production && { production: true }), saveRoutes: routes, ...(!explaining && { explain: false }), userId: entry.s.tokenUserId, ...inApp, apiVersion: entry.s.apiVersion, loginAsEnabled: policy.loginAs, ...(policy.unread && { loginAsUnread: policy.unread }), serverSkewMs: entry.s.serverSkewMs, timings: sw.ms };
    } catch (e) {
      // A failed start says where its time went too: failed is the stage that threw, marked before the cleanup.
      sw.mark('failed');
      if (e instanceof lib.SfUiError) e.evidence = { ...e.evidence, timings: sw.ms };
      // A failed start frees its id and closes its browser; the id may already hold another start's entry.
      if (sessions.get(id) === entry) sessions.delete(id);
      if (entry.s) await lib.session.end(entry.s);
      if (ledgers.has(id)) ledgers.get(id).used = Date.now(); // the launch took time: the idle window starts at the failure
      throw e;
    }
  });

tool('sf_login_as', 'Become another user for this whole session (needs Login As enabled). It can disturb other sessions started from the same alias on their next call (a record page that never loads, or a reload): avoid it while other testers run; a sibling that fails right after it should restart with new. With app it then opens that Lightning app; without, it re-opens the session\'s app (appKept: true), so personas stay in one app. appLabel, with app only, is the app label a route sf_scenario end saves in place of app. Returns app, the app the page is in (with warning when app is a developer name that is also another app\'s label), and timings, the milliseconds each stage took. Throws APP_UNAVAILABLE, listing the apps this user can open, AMBIGUOUS for a label two apps share, and APP_NOT_OPENED when the app\'s page never loads.',
  { user: z.string().describe('User Id (005...), username or sf CLI alias'), app: z.string().min(1).optional().describe('the Lightning app to open, by label or developer name; leave out to keep the session\'s'), appLabel: appLabelInput },
  async ({ user, app, appLabel }) => {
    const s = need();
    const sw = stopwatch();
    try {
      const id = await lib.discover.userId(s, user);
      sw.mark('user');
      await lib.session.loginAs(s, id);
      sw.mark('login');
      const led = ledgers.get(state.id);
      if (led) Object.assign(led, { steps: [], lastEntry: undefined }); // what ran before the login ran as another user
      state.form = null;
      // Login As lands in the new user's last-used app, so the session's app is opened again.
      const want = app || s.app?.developerName;
      const userId = await lib.session.whoAmI(s);
      sw.mark('whoami');
      // The Login As has happened by now, so a failed app says the session runs as the new user.
      const timed = (out) => { sw.mark('app'); return { ...out, timings: sw.ms }; };
      if (!want) return timed({ userId, ...(await appNow(s)) });
      const inApp = await lib.session.openApp(s, want).catch((e) => {
        if (led) led.noApp = true; // no app is known for this user: a route saved now names none, until sf_start or an app that opens
        if (!(e instanceof lib.SfUiError)) throw e;
        throw new lib.SfUiError(e.code, `logged in as ${userId}, but ${e.message.replace(/^\w+: /, '')}; sf_start to return to the alias owner`, { ...e.evidence, userId, timings: (sw.mark('failed'), sw.ms) });
      });
      if (led) Object.assign(led, { noApp: false }, app && { app: appLabel ?? app }); // kept once it opened; a kept app keeps the label it was given
      const { warning, ...kept } = inApp; // the caller never typed a kept app's value, so it gets no warning
      return timed({ userId, app: app ? inApp : kept, ...(!app && { appKept: true }) });
    } catch (e) {
      // Any coded failure says how far the login got; the app open has added its own.
      if (e instanceof lib.SfUiError && !e.evidence?.timings) { sw.mark('failed'); e.evidence = { ...e.evidence, timings: sw.ms }; }
      throw e;
    }
  });

tool('sf_whoami', 'The user Id the page runs as, app (the Lightning app the page is in) and apps (the Lightning apps this user can open: label, developerName, console); app null and appReason when they cannot be read, and appReason beside app when it was read from the navigation bar because Lightning did not name it (after a Visualforce page).', {}, async () => {
  const s = need();
  const userId = await lib.session.whoAmI(s);
  const list = await lib.session.apps(s).catch((e) => e);
  if (list instanceof Error) return { userId, app: null, apps: null, appReason: String(list.message).slice(0, 300) };
  return { userId, ...(await appNow(s, list)), apps: list.map(({ id, ...a }) => a) };
});

tool('sf_open_record', 'Open a record page and wait until it has loaded. Returns highlights false when the page has no Highlights Panel (a template with none): the tools that use its actions cannot. Throws RECORD_UNAVAILABLE when the user cannot see it, UNSUPPORTED_LANGUAGE for a non-English user.',
  { recordId: z.string(), objectApiName: z.string().optional() },
  async ({ recordId, objectApiName }) => {
    const r = await lib.nav.openRecord(need(), recordId, { objectApiName });
    return { ...r, flexiPage: await lib.discover.renderedPage(state.s) };
  });

tool('sf_open_tab', 'Open a custom tab by its API name, its label, or its API name without a managed package\'s ns__ prefix (a Visualforce, Lightning component or web tab), as the App Launcher would. Returns the tab as { name, label }, plus warning when the value is an API name that is also another tab\'s label (the name wins), an API-name-shaped underscore value that is only a tab\'s label (opened by label), or a name with no prefix (the warning names the tab opened), the label being what the user sees (null, with labelReason, when the list could not be read or lacks the tab), and the main area snapshot. A Visualforce page sits in an iframe: measure inside it with sf_measure frame iframe[name^=vfFrameId]. Throws TAB_UNAVAILABLE with the tabs the user can open (tabsReason when the list could not be read), or AMBIGUOUS when two tabs share the label or the name after a prefix.',
  { tab: z.string().min(1).describe('tab API name (e.g. My_VF_Tab) or label') },
  async ({ tab }) => { const { main, tab: opened } = await lib.nav.openTab(need(), tab); return { tab: opened, url: state.s.page.url(), snapshot: await snapshot(main) }; });

tool('sf_open_list', 'Open an object\'s list view by its API name (DeveloperName), its label or its API name without the ns__ prefix, or the object home when listView is left out. Returns the main area snapshot (the split pane for a list shown as Split View, with warning when that pane does not render; an empty Split View list hides its pane, so it returns the main area with no warning), with warning naming the list view opened for a label or a name with no prefix. An object home that is a custom page (a Tab override) returns that page with warning: go on with sf_click and sf_fill. Throws LIST_UNAVAILABLE when no one list view or several match the name, with listViews (apiName, label; the 20 nearest the name), listViewCount, and matches for several; when a custom home shows its error card (Something went wrong); and when the list does not load and whether the home is a custom page could not be read, with overridesUnread.',
  { objectApiName: z.string(), listView: z.string().optional() },
  async ({ objectApiName, listView }) => { const main = await lib.nav.openList(need(), objectApiName, listView); return { url: state.s.page.url(), ...(main.warning && { warning: main.warning }), snapshot: await snapshot(main) }; });

tool('sf_open_related_list', 'Open a record\'s related list by relationship name (Contacts, Things__r). Returns the main area snapshot. Throws LIST_UNAVAILABLE.',
  { recordId: z.string(), relationship: z.string() },
  async ({ recordId, relationship }) => { const main = await lib.nav.openRelatedList(need(), recordId, relationship); return { url: state.s.page.url(), snapshot: await snapshot(main) }; });

// sf_list: one tool for the actions on an open list view (src/list.js), each confirmed by a second signal.
const list = require('./list');
tool('sf_list', 'Act on the list view sf_open_list opened, as a user does; each action is confirmed apart from its click, from the server where it can. sort: column (header label), direction ascending (default) or descending; the rows match the server\'s order (SORT_NOT_APPLIED, LIST_MISMATCH); the sort is kept for the user. search: text; the rows match the server\'s search and the box still holds it (SEARCH_NOT_APPLIED). select: rows, a text in each; the status line counts them (SELECTION_MISMATCH). delete: row; the server no longer returns it (NOT_DELETED) and its row leaves (ROW_STILL_SHOWN). edit: row, column, value, in a text, number or picklist cell (a picklist value is its option label; EDITOR_UNSUPPORTED otherwise, a lookup cell among them); refused at once when the record already holds the value (VALUE_ALREADY_SET); the server holds it (NOT_SAVED, with the errors this save raised, its draft then cancelled). massEdit: rows (two or more different rows, else BAD_ARGS), column, value: the same edit applied to every row (Update N selected items), refused when every row already holds it (VALUE_ALREADY_SET); each record holds it (NOT_SAVED lists each record with what the server holds, a deleted one as gone), refused as mass is (OTHER_ROWS_SELECTED). mass: rows and button (a list button or an item under Show more actions or Show N more actions); refused when rows not named are selected (OTHER_ROWS_SELECTED); returns the dialog or page it opens (ACTION_NOT_OPENED; a dialog the page hides from assistive tech comes as its text, with hiddenBy): finish it with sf_fill / sf_click inModal and check the records. changeOwner: rows, owner (the user\'s full name): Change Owner on those rows, the notification email unticked unless notify is true (NOTIFY_NOT_SET); the owner of each record on the server (OWNER_NOT_CHANGED lists each record, with the dialog\'s own text when it stays open); refused before Submit when every row already has that owner (OWNER_ALREADY_SET), and `already` names the rows that had it. It changes who owns and can see the records; the undo is a second changeOwner. A record that answers 404 to the session user after Save or Submit is read once by the alias owner: there it is confirmed and named in `unseen` (the user no longer sees it); a 404 there too is gone. A failure once the cell editor or the dialog is open closes it, a missing Save included. massEdit and changeOwner untick the rows they ticked, on a failure too; select keeps its rows, but Lightning clears every tick after changeOwner, so `select` rows do not survive it (`unticked` names them); and an edit on a row while other rows are ticked changes that row only. filter, removeFilter: field (label), operator (as the panel names it) and value; a filter is saved on the list view for every user, so a test that adds one removes it in the same test with removeFilter and the same three; confirmed in list-info (FILTER_NOT_SAVED) and the rows (LIST_MISMATCH); removeFilter is refused when the list view holds no such filter, after up to 5 s of list-info reads for one saved just now (FILTER_NOT_FOUND). display: Table, Kanban or Split View (some apps only) (DISPLAY_NOT_SHOWN; KANBAN_NOT_SET for a list with no Kanban grouping, its settings cancelled, unsaved). Split View is kept for the user across sessions and for every list of the object in that app, Kanban within the session: end with display Table. move: row (a card\'s full name), to (a Kanban column), shown as Kanban first; the server holds the value (NOT_MOVED). open: row in the split view\'s list, shown as Split View first; the record opens beside it (RECORD_NOT_SHOWN). The actions that read rows need the list as a Table (NOT_TABLE), with rows where they act on one (LIST_EMPTY). A row text must match one row (ROW_NOT_FOUND, AMBIGUOUS_ROW). A list that shows its error card in place of rows is LIST_UNAVAILABLE. Also NOT_ON_LIST, COLUMN_NOT_FOUND, BAD_ARGS.',
  {
    action: z.enum(Object.keys(list.ACTIONS)),
    column: z.string().min(1).optional().describe('sort: the column header label'),
    direction: z.enum(['ascending', 'descending']).optional(),
    text: z.string().min(1).optional().describe('search: the text to search the list for'),
    row: z.string().min(1).optional().describe('text in the one row to act on'),
    rows: z.array(z.string().min(1)).min(1).optional().describe('select, mass, massEdit, changeOwner: text in each row to select'),
    owner: z.string().min(1).optional().describe('changeOwner: the new owner\'s full name, as the user picker lists it'),
    notify: z.boolean().optional().describe('changeOwner: true keeps Send notification email ticked (default: unticked)'),
    value: z.union([z.string(), z.number()]).optional().describe('edit, massEdit: the value to type in a text or number cell, or the option label in a picklist cell ("" is --None--); filter, removeFilter: the filter value'),
    button: z.string().min(1).optional().describe('mass: the list button\'s label, e.g. Change Owner'),
    field: z.string().min(1).optional().describe('filter, removeFilter: the field\'s label'),
    display: z.enum(['Table', 'Kanban', 'Split View']).optional().describe('display: the view to show the list as'),
    to: z.string().min(1).optional().describe('move: the Kanban column to move the card to'),
    operator: z.string().min(1).optional().describe('filter, removeFilter: the operator as the panel names it (equals, contains...)'),
  },
  async ({ action, session, ...args }) => list.run(need(), action, args)); // session is the wrapper's, not the action's

tool('sf_search', 'Global search from the header box, as a user types it. Returns the results page snapshot once it shows a result row or its no-match text (SEARCH_FAILED when it shows neither within 60 s, the box takes no typing, or the results page never opens; ACTION_NOT_AVAILABLE when the header box does not open in about 20 s: a tool or page fault, never a missing permission, evidence.header 0 means the page has no #oneHeader, and evidence.lastClick names the two Search buttons the last such click met; when the box is not open yet, two Search buttons inside the header at two clicks a second apart end the call AMBIGUOUS: controls names each, or lastClick (each button matched, up to 10) when they counted fewer). The box keeps the first 100 characters of a longer term, and that is what is searched. A new record can take a minute to be searchable.',
  { text: z.string() },
  async ({ text }) => { const main = await lib.nav.search(need(), text); return { url: state.s.page.url(), snapshot: await snapshot(main) }; });

tool('sf_actions', 'Open the record page and list the actions it offers this user (Edit, Delete, quick actions): apiName, label, type. On a page with Dynamic Actions, the page\'s own list after its visibility rules; an action whose rule cannot be decided here carries shown: "unknown" and its visibilityRule.',
  { recordId: z.string() },
  async ({ recordId }) => ({ actions: await lib.discover.actions(need(), recordId) }));

tool('sf_launch_action', 'Open a record action by API name (from sf_actions), from its button or the "Show more actions" menu ("Show N more actions" on a Task); returns the dialog it opens (for sf_fill / sf_click with inModal; hiddenBy and text in place of its snapshot when the page hides it, as sf_modal), navigated when it opened a page or tab instead, or toasts when it opened neither and raised toasts (an action with no dialog: after its first toast, a dialog gets 2 s more; a toast from before the click never counts). Throws ACTION_NOT_AVAILABLE, TIMEOUT, and AMBIGUOUS when two actions share its label (actions: their API names), or two buttons carry it at a second look a second apart: controls names each, or lastClick (each button matched, up to 10) when a press met two twice and counted fewer.',
  { recordId: z.string(), apiName: z.string() },
  async ({ recordId, apiName }) => {
    const dialog = await lib.action.launch(need(), recordId, apiName);
    if (dialog?.toasts) return { toasts: dialog.toasts };
    return dialog ? lib.modal.read(dialog, snapshot) : { navigated: true, url: state.s.page.url() };
  });

tool('sf_form_model', 'The form this user gets for a record (it opens the record page, closing any open form): fields with label, type, editable, required, section; from the page on a Dynamic Forms page. For the New form, objectApiName with mode Create and no recordId (the Create layout, no page opened): with several record types it models the user\'s default one, while sf_create_record still needs recordType there.',
  { recordId: z.string().optional(), objectApiName: z.string().optional(), mode: z.enum(['Edit', 'View', 'Create']).optional() },
  async ({ recordId, objectApiName, mode }) => {
    if (!recordId) {
      if (mode !== 'Create' || !objectApiName) throw new lib.SfUiError('BAD_ARGS', 'give a recordId, or objectApiName with mode Create for the New form', { objectApiName, mode });
      return lib.discover.formModel(need(), null, { mode, objectApiName });
    }
    if (!lib.nav.isId(recordId)) throw new lib.SfUiError('BAD_ARGS', `"${recordId}" is not a record Id; for the New form pass objectApiName with mode Create`, { recordId });
    await lib.nav.openRecord(need(), recordId); // a Dynamic Forms page, not the layout, defines the form there
    return lib.discover.formModel(state.s, recordId, { mode, flexiPageApiName: await lib.discover.renderedPage(state.s) });
  });

tool('sf_object_context', 'The Salesforce facts a tester cannot see on the page, for one object: for each user named (a User Id, a username or an sf CLI alias), create, read, edit and delete on the object and read and edit on each field, profile and permission sets together (a required field follows the object); and what runs on save: active validation rules, Apex triggers and record-triggered flows. Admin reads through the sf_start alias\'s token, so no Login As; when that alias\'s user lacks View All Data, readAs names that user, the fields and access are what its own access reads, each part of onSave it may not read is "not read: <cause>", fieldList is "not read: <cause>" when it may not list every field, and an error\'s evidence carries readAs. Read it before planning scenarios; sf_form_model gives the form one user gets. Throws USER_NOT_FOUND for a user it cannot find, and NOT_FOUND naming each field the object does not have.',
  {
    objectApiName: z.string().min(1),
    users: z.array(z.string().min(1)).optional().describe('the personas: User Ids (005...) or usernames'),
    fields: z.array(z.string().min(1)).optional().describe('field API names; every field of the object when left out'),
  },
  async ({ objectApiName, users, fields }) => lib.discover.objectContext(need(), objectApiName, { users, fields }));

tool('sf_edit_record', 'Open the standard Edit dialog for a record as this user. Keeps the form open for sf_set_fields and sf_save.',
  { recordId: z.string(), source: z.enum(['pageLayout', 'dynamicForms']).optional().describe('the form model this route was checked on; another one throws SOURCE_MISMATCH') },
  async ({ recordId, source }) => {
    state.form = await lib.form.editRecord(need(), recordId, { source });
    const editable = state.form.model.fields.filter((f) => f.editable).map((f) => `${f.apiName} (${f.dataType}) "${f.label}"`);
    return { source: state.form.model.source, missing: state.form.missing, editable };
  });

tool('sf_create_record', 'Open the New dialog for an object as this user: New is pressed on the object home, as a user does: a button named New or New <object label>, or that item in the home\'s overflow menu (the Task home, a split view, has New Task under Show N more actions), an object home that is a custom page (a Tab override) throws CUSTOM_HOME with its snapshot and nothing pressed (open it with sf_open_list, then sf_click and sf_fill), a home with none throws ACTION_NOT_AVAILABLE, one with two (two New, or two New <object label> and no New) at a second look a second apart AMBIGUOUS, controls naming each, with nothing pressed: no tool opens the form from one of them (after a New pressed with sf_click, sf_set_fields and sf_save are NO_FORM), so end BLOCKED naming both; the form is never opened by its URL. A Task create stays on the Task home and its toast holds no id, so sf_save returns the one Task this user created with the typed Subject during the save (recordIdFrom says so); none or more than one such Task is CREATE_UNCONFIRMED (tasksMade: the count), as is a failed read of them (unread says why), and an empty Subject is outcome blocked (the dialog requires one). Once its id is known the new record is read back and checked as an edit is (each field set, a lookup picked by name by the id of the option picked): a saved create carries values when a field was set (none: nothing was compared), a field it does not hold, or a lookup set by id or cleared that was not compared, is CREATE_UNCONFIRMED with recordId and values, and a failed read with recordId and unread: the record exists, so do not create it again. Once the form\'s dialog has closed, sf_set_fields and sf_save on it throw FORM_CLOSED and never reach another dialog; while another dialog stays over it, FORM_COVERED names that dialog. On an object with several record types, pass recordType (its label): New is pressed and that type chosen in the picker; without it, RECORD_TYPE_REQUIRED lists them. Keeps the form open for sf_set_fields; sf_save then returns the new recordId.',
  { objectApiName: z.string(), recordType: z.string().optional().describe('record type label, e.g. Partner Account') },
  async ({ objectApiName, recordType }) => {
    state.form = await lib.form.createRecord(need(), objectApiName, { recordType });
    return { missing: state.form.missing, editable: state.form.model.fields.filter((f) => f.editable).map((f) => `${f.apiName} (${f.dataType}) "${f.label}"`) };
  });

tool('sf_edit_inline', 'Open inline edit from the pencil on one view field of a record page (the detail panel becomes a form with a footer Save). Keeps the form open for sf_set_fields and sf_save like sf_edit_record.',
  { recordId: z.string(), field: z.string().describe('API name of the field whose pencil to press'), source: z.enum(['pageLayout', 'dynamicForms']).optional().describe('the form model this route was checked on; another one throws SOURCE_MISMATCH') },
  async ({ recordId, field, source }) => {
    state.form = await lib.form.editInline(need(), recordId, field, { source });
    return { source: state.form.model.source, missing: state.form.missing, editable: state.form.model.fields.filter((f) => f.editable).map((f) => `${f.apiName} (${f.dataType}) "${f.label}"`) };
  });

// The form sf_edit_record, sf_edit_inline or sf_create_record opened in this session.
const openForm = () => {
  need();
  if (!state.form) throw new lib.SfUiError('NO_FORM', 'call sf_edit_record, sf_edit_inline or sf_create_record first');
  return state.form;
};

tool('sf_set_fields', 'Set fields on the open edit form by API name. Text, number, picklist, checkbox, lookup by record name or by 15- or 18-char record id (the option with that id is picked, for records that share a name, on a Task\'s Name and Related To by the id its option holds; on a lookup whose options carry no id, the one option with that record\'s name is picked, two are AMBIGUOUS, and sf_save checks the stored id; an id the API finds no record for is typed as a name, and a record this user cannot read is VALUE_NOT_FOUND, at once when the API answers 403 and in about 12 s when it answers 404 (then it is typed as a name); "" clears it, first waiting for a choice the record holds to show, or on a create up to 3 s for a prefilled one, and reads it back empty), date as ISO (2026-12-31), datetime as an ISO instant with a zone in whole minutes (typed as wall time in the user timezone; seconds are INVALID_VALUE, and an instant in the first pass of an hour the zone repeats when daylight saving ends is VALUE_NOT_SET naming the instant that wall time saves), multi-select as "A;B" (the whole chosen set), time as HH:mm (14:30), and dependent picklists in any order (controllers are set first). A picklist option that takes no click is tried once more (a closed dropdown is opened again), then TIMEOUT within about 20 s (visible: true when it stayed shown): that is not a missing value, which only an open list that never showed it proves, and an open list still loading its options (busy, or a spinner) is TIMEOUT too. Throws VALUE_NOT_FOUND with the options seen (on a lookup, clickFailed: true when the option was listed but no click on it took), and AMBIGUOUS, listing each option\'s lines and record id, when two lookup records share the name: pass that id instead. Any lookup error may have removed the old choice, so a save could leave it blank; cleared: true on the error confirms it did. Only the first page of lookup search results is read, so a record past it is VALUE_NOT_FOUND; a lookup to several objects (a Task\'s Name, Related To) is switched to a record id\'s object, or for a name to the object objects names ({ WhoId: "Lead" }); a name with no entry is searched in the object the switcher shows, an object the lookup does not look up is VALUE_NOT_FOUND listing those it does, and an id of another object than objects names is BAD_ARGS. A record another user made in the last minute may not be in this user\'s lookup search yet: by a record id this user can read it is searched again for up to 60 s, then NOT_SEARCHABLE_YET, while the dropdown lists no record, or a same-name record but not this one (other names only: VALUE_NOT_FOUND at once); by name, or an id this user cannot read, VALUE_NOT_FOUND names both causes (not searchable yet, or not visible to this user). FORM_COVERED, within about 5 s, while another dialog is over the form; FORM_CLOSED once the form is gone, a navigation during that check too. Each value is read back after typing: VALUE_NOT_SET, with what the box holds, when the box cut it (maxlength) or kept another value.',
  { values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])), objects: z.record(z.string(), z.string()).optional().describe('for a lookup set by name: the object to search (API name, e.g. { WhoId: "Lead" })') },
  async ({ values, objects }) => {
    await lib.form.setFields(openForm(), values, { objects });
    return { set: Object.keys(values) };
  });

tool('sf_save', 'Save the open form. Returns outcome saved (with recordId, the new one after a create, and toasts), blocked (with field and page errors: always at least one; errorDialogLeft when an error dialog stays over the form after its Close: drawn again, or not hidden within 5 s; an inline edit\'s within about 2 s; an Aura dialog that keeps its error banner with none listed gets the save\'s 30 s to close, then SAVE_UNCONFIRMED, or CREATE_UNCONFIRMED on a create: a create is read back as sf_create_record says), or conflict when another save changed the record since the form opened: snapshot is Salesforce\'s Choose values to keep dialog (each field\'s Your Value and Saved Value); choose with sf_click inModal (a radio, then Save), and nothing is written until then. A form that neither closes nor shows a block or a conflict within the save\'s 30 s (the page left onto another dialog) is FORM_CLOSED when it is gone, FORM_COVERED when a dialog still covers it after up to 5 s more, else SAVE_UNCONFIRMED, or CREATE_UNCONFIRMED on a create (url, toasts). An edit form that closed while the page left the record (a login page, a redirect) is saved when the record\'s SystemModstamp moved, its LastModifiedById is the user the form runs as, and it holds each value the form held at Save for the fields sf_set_fields or sf_fill set (compared by kind); values.checked lists the fields compared, values.notChecked, with why, those only the stamp and its writer confirm (rich text, a kind not compared, a value the record already held, a field not read back, a box gone from the form or showing another value or no number at Save, an sf_fill label that names no one field, or no field set at all). Otherwise it throws SAVE_UNCONFIRMED with what was read (modstamp: before, after, runsAs, and unread: why a read, bounded at 5 s, came back null; values.mismatched: each field\'s apiName, typed (the value the form held) and stored; by, when every field holds but another user wrote last), so nothing confirms the save. An edit with a lookup set by id but picked by name, or by id on a Task\'s Name or Related To (an Aura lookup), or cleared with "" (sf_set_fields), is read back after any save with the call\'s other fields, and SAVE_UNCONFIRMED when the record holds another id or value, or one of them was not compared; a lookup picked by name is compared by the id of the option picked. FORM_COVERED, within about 5 s, while another dialog (Choose values to keep, a lookup\'s New) is over the form: finish or close it first; FORM_CLOSED once the form is gone, a navigation during that check too. A Save that takes no click in 5 s per press is TIMEOUT (button, disabled), a form with no Save is ACTION_NOT_AVAILABLE, and a press that meets two Save buttons is tried again a second later, then two again is AMBIGUOUS: controls names each, or lastClick (each button matched, up to 10) when they counted fewer.', {},
  async () => {
    const f = openForm();
    const r = await lib.form.save(f);
    if (r.outcome === 'saved') state.form = null;
    // A block is kept for explain, which reads it only if its scenario ends FAIL: a negative scenario expects one.
    // A later save of the same form resolves its blocks.
    const led = ledgers.get(state.id);
    if (r.outcome === 'blocked' && led?.open) led.blocked.push({ object: f.model.objectApiName, fieldErrors: r.fieldErrors, pageErrors: r.pageErrors, form: f });
    if (r.outcome === 'saved' && led?.blocked) led.blocked = led.blocked.filter((b) => b.form !== f);
    return r;
  });

tool('sf_cancel', 'Cancel the open edit form; NO_FORM when none is open; FORM_COVERED, within about 5 s, naming the dialog over the form (finish or close it first); FORM_CLOSED when a navigation ends the form during that check, or, with dialogs, when the form is gone and another form is on screen (the New that Save & New opens); TIMEOUT (button, disabled) when its Cancel takes no click in 5 s per press, ACTION_NOT_AVAILABLE when the form shows none, and a press that meets two Cancel buttons is tried again a second later, then two again is AMBIGUOUS: controls names each, or lastClick (each button matched, up to 10) when they counted fewer.', {}, async () => {
  await lib.form.cancel(openForm());
  state.form = null;
});

tool('sf_lwc_read', 'Find a custom component on a record page from FlexiPage metadata (opening its tabs), or rendered inside another component there, and return its accessibility snapshot and foundBy. A component placed twice is the copy that shows (none showing, the first); AMBIGUOUS, with each place and its visibilityRule, when both show. An Aura component renders no host to scope by its name: BAD_ARGS within about 2 s (reason auraComponent), so aim at it by role and name on the page; when that check fails, NOT_ON_PAGE carries auraCheckFailed.',
  { recordId: z.string(), lwcApiName: z.string(), flexiPageApiName: z.string().optional() },
  async (at) => ({ snapshot: await snapshot(await scopeOf(need(), at)) }));

// Where a click or an upload looks: a component on a record page, the newest modal, or the whole page.
const where = {
  recordId: z.string().optional().describe('the record page to act on, opened unless it is the one showing; with lwcApiName, the component on it'),
  lwcApiName: z.string().optional(), flexiPageApiName: z.string().optional(), inModal: z.boolean().optional(),
  frame: z.string().optional().describe('CSS selector of the one visible iframe in that scope to work inside, e.g. iframe[title="Report Viewer"] or iframe[name^=vfFrameId]'),
};
const scopeOf = async (s, { recordId, lwcApiName, flexiPageApiName, inModal, frame }) => {
  let scope = s.page;
  if (inModal) scope = await lib.modal.find(s);
  else if (lwcApiName) {
    const { host, foundBy } = await lib.lwc.locate(s, recordId, lwcApiName, { flexiPageApiName });
    state.foundBy = foundBy;
    scope = host;
  } else if (recordId) {
    // A recordId alone is the record page: open it, never act on whichever record is open.
    if (!lib.nav.isId(recordId)) throw new lib.SfUiError('BAD_ARGS', `${recordId} is not a record id`, { recordId });
    await lib.lwc.onRecord(s, recordId);
  }
  if (!frame) return scope;
  // Inside an iframe (a report, a Visualforce page): the one visible match.
  return (await lib.layer.oneFrame(scope, frame, 20_000)).contentFrame().locator('body');
};

tool('sf_upload_file', 'Give files to the one file input in a component (recordId + lwcApiName), the newest modal (inModal), or the page, as the file picker would; presses Done on the Upload Files dialog, waiting for it however late once the uploader sends its request; at.fileSet and at.done say when. Throws NO_SINGLE_FILE_INPUT, and UPLOAD_FAILED when the dialog shows an alert or not every file uploaded (count, alerts; it closes the dialog once the page has finished opening it, so the page stays usable, and closed says whether it did; viewport says whether the page behind was seen hidden first).',
  { paths: z.array(z.string()).describe('absolute file paths'), ...where },
  async ({ paths, ...at }) => lib.files.upload(need(), await scopeOf(state.s, at), paths));

// Narrowing shared by the tools that aim at one element: the table row with some text, the cell under a header.
const aim = { row: z.string().optional().describe('text in the one table row to look in'), column: z.string().optional().describe('column header: look only in the cell under it'), nth: z.number().int().min(1).optional().describe('1-based, in page order: which of several same-named matches, when no row tells them apart; an nth past them is NOT_FOUND whose count is how many matched when it looked (a list still rendering shows fewer, so wait and retry), and a count of 0 means nothing matched where it looked, so check the name and any row or column') };

tool('sf_click', 'Click by role and accessible name (name "" for an unnamed icon button), or by exact text for an element with no role, in a component (recordId + lwcApiName, opens the record), the newest modal (inModal), or the current page; row and column narrow to one table cell, and row with a role and no name is the one element of that role in the row (the checkbox of a list view row, named by its position); at.clicked says when, at the latest (after a click that loads a new page, when that page committed). A click that expands a menu or a list returns opened, the snapshot of the popup it controls, which may render where no other snapshot reaches. Throws TARGET_MOVED with its before and after boxes when the element moved mid-click so no click reached it (a layout shift: report it). Throws CLICK_MISSED when it did not move but the release landed on something the press put over it, so no click reached it (report it too). Throws NOT_FOUND, AMBIGUOUS, ROW_NOT_FOUND, AMBIGUOUS_ROW with a snapshot to re-aim from (marked when cut; a component that shows twice is AMBIGUOUS with its places instead, as sf_lwc_read says); a miss adds near, what the asked words match and the components (host tags) each sits in.',
  { name: z.string().optional(), role: z.string().optional().describe('ARIA role, default button (menuitem, link, tab, checkbox...)'), text: z.string().optional().describe('exact text, in place of role and name, for an element the snapshot shows only as text'), download: z.boolean().optional().describe('the click starts a file download: save it and return download (name, path, bytes); NO_DOWNLOAD if none starts'), ...aim, ...where },
  async ({ name, role, text, row, column, nth, download, ...at }) => lib.act.click(await scopeOf(need(), at), { name, role, text, row, column, nth, download }));

tool('sf_fill', 'Type into a textbox by accessible name in a component, the newest modal (inModal) or the page, replacing its text (a native select, or a combobox that takes no text such as a button or a read-only box, takes value as an option label and picks it; VALUE_NOT_FOUND lists the options); row and column narrow to one table cell. A disabled or read-only box is FIELD_NOT_EDITABLE once it stays so for 0.5 s; a record picker that holds a choice is SELECTION_HELD, naming its clear button. For the standard record edit form use sf_set_fields. Each value is read back after typing: VALUE_NOT_SET, with what the box holds, when the box cut it (maxlength) or kept another value. A Lightning date, time or number box parses its text only once left, so it is then left (a blur): VALUE_NOT_SET, with its help text, when the component kept no value (a date or time not in the user\'s format, letters in a number).',
  { name: z.string(), value: z.string(), role: z.string().optional().describe('ARIA role, default textbox (searchbox, combobox...)'), ...aim, ...where },
  async ({ name, value, role, row, column, nth, ...at }) => {
    const out = await lib.act.fill(await scopeOf(need(), at), { name, value, role, row, column, nth });
    if (state.form) lib.form.filled(state.form, name, value); // a left save then checks it
    return out;
  });

tool('sf_press', 'Press a key on whatever has focus: Tab after sf_fill so a box that reads its value on change takes it (sf_fill already leaves a Lightning date, time or number box), Enter to confirm, Escape to close a dropdown or dialog, a chord like Shift+Tab. Throws BAD_ARGS on an unknown key name; at.pressed says when.',
  { key: z.string() },
  async ({ key }) => lib.act.press(need().page, { key }));

// expect on a layout reading: path is dotted keys into the result (box.y, visible, elements.0.rect.height). Take value from the
// requirement or design, or from a reading a person approved once; never from the run being checked.
const expectZ = z.object({
  path: z.string(), value: z.union([z.number(), z.string(), z.boolean(), z.null()]),
  tolerance: z.number().min(0).optional().describe('px a number at x, y, width, height, left, top, right or bottom may differ by, default 0; a count, a visible share, a boolean, a string and null compare exactly'),
}).optional().describe('fail with MEASURE_MISMATCH unless the value at path equals value (a px number within tolerance px; any other value exactly). Value comes from the requirement or design, or a reading a person approved; do not copy it from this run');

tool('sf_on_top', 'Stacking and clipping check on a target: an element by role and name (default button; name "" for an unnamed icon button) or by exact text, narrowed by row and column, in a component (recordId + lwcApiName), the newest modal (inModal) or the page, or with no name the component or modal itself. Returns onTop, the topmost element at its centre and inset corners (through shadow roots, with tag, label and host components), modalOpen, and visible: the share of its box inside the viewport and not cut off by an overflow ancestor (clippedBy). Reaches elements an open modal hides. visible and box are the page as it is; an element past the viewport edge is scrolled to the centre for the points only, as a user scrolls to it (scrolled gives the px it moved), and the page is scrolled back. With expect, throws MEASURE_MISMATCH when the value at expect.path (dotted keys into this result, e.g. onTop, visible, box.y) is not expect.value, a px number (x, y, width, height, left, top, right, bottom) within expect.tolerance px, any other value exactly.',
  { name: z.string().optional(), role: z.string().optional(), text: z.string().optional(), expect: expectZ, ...aim, ...where },
  async ({ name, role, text, expect, row, column, nth, ...at }) => {
    const out = await lib.layer.onTop(await scopeOf(need(), at), { name, role, text, row, column, nth });
    return expect ? checks.expectReading(out, expect) : out;
  });

tool('sf_hover', 'Put the mouse over an element aimed as sf_click aims (role and name, or exact text, narrowed by row and column, in a component, the newest modal or the page), so a tooltip opens or a hover style applies; focus: true also focuses it as the keyboard would (a focus ring, a tooltip that opens on focus) and throws NOT_FOCUSABLE when it cannot take focus. Read what changed with sf_wait (a tooltip text on the page) or sf_measure; a tooltip mounts outside the page main area that sf_page_snapshot reads. Holds until another tool moves the mouse or the focus; focus left by an earlier click stays, and SLDS styles a focused button as hovered. at.hovered says when.',
  { name: z.string().optional(), role: z.string().optional(), text: z.string().optional(), focus: z.boolean().optional(), ...aim, ...where },
  async ({ name, role, text, focus, row, column, nth, ...at }) => lib.act.hover(await scopeOf(need(), at), { name, role, text, focus, row, column, nth }));

tool('sf_viewport', 'Resize the page viewport in CSS px so the layout reflows (a breakpoint, a narrower window), and return viewport as the page reads it. A session starts at 1470x956, a 13-inch MacBook Air screen, and keeps a resize until sf_start restarts it.',
  { width: z.number().int().min(320).max(3840), height: z.number().int().min(320).max(2160).optional().describe('default: the current height') },
  async (size) => ({ viewport: await lib.session.resize(need(), size) }));

tool('sf_measure', 'Layout readings in CSS px of the viewport: for one element by role and name or exact text (aimed as sf_on_top aims), every match of a CSS selector (crosses shadow roots; the first 50 are measured), or with neither the component or modal itself. Each element gives tag, label, hosts, rect (x, y, width, height, right, bottom), visible (the share of its box inside the viewport and not cut off by an overflow ancestor, clippedBy), drawnOpacity (0 to 1: its opacity times that of every ancestor, not of what it holds, filter: opacity() included, once a fade with 1 s or less left ends; fading: true when one still runs), overflow (scroll minus client size, x and y; above 0 means content is cut off or scrolls) and the computed styles named; textBox adds textLines, where its drawn text sits, one box per line and per column (text more than 1 em from the rest of its line is a column of its own, so justified text or a spaced badge can count as extra lines), hidden and assistive text left out, clipped: true where an ancestor cuts it sideways (an ellipsis); in left-to-right text the right edge of the last line is where the last word ends. An input or textarea value is not text here. With frame (a selector for the one visible iframe, e.g. a Visualforce page; several visible is AMBIGUOUS) it measures inside that iframe, with rects in page px and visible also cut by where the iframe shows. The result gives viewport (innerWidth, innerHeight), count, rendered (matches with a non-zero box) and inView (matches with some of the box showing), so a sweep carries its denominator. NOT_FOUND with detached when an element leaves the page while it is read: measure again. With expect, throws MEASURE_MISMATCH when the value at expect.path (dotted keys into this result, e.g. elements.0.rect.height) is not expect.value, a px number (x, y, width, height, left, top, right, bottom) within expect.tolerance px, any other value exactly.',
  {
    expect: expectZ,
    name: z.string().optional(), role: z.string().optional(), text: z.string().optional(),
    selector: z.string().optional().describe('CSS selector, e.g. lightning-helptext or .slds-modal__container'),
    styles: z.array(z.string()).optional().describe('computed CSS properties to read, e.g. grid-template-columns, z-index'),
    textBox: z.boolean().optional().describe('also return textLines: the box of the text on each line'),
    ...aim, ...where,
    // After where: its frame (one scope's iframe) would otherwise replace this description, which measure means.
    frame: z.string().optional().describe('CSS selector of an iframe in the target (e.g. a Visualforce page): aim and selector then look inside it, rects in page px'),
  },
  async ({ name, role, text, selector, styles, textBox, frame, expect, row, column, nth, ...at }) => {
    const out = await lib.layer.measure(await scopeOf(need(), at), { name, role, text, selector, styles, textBox, frame, row, column, nth });
    return expect ? checks.expectReading(out, expect) : out;
  });

tool('sf_toasts', 'The toasts raised since the last action (sf_click, sf_save, sf_press, sf_upload_file, sf_launch_action), edit (sf_fill, sf_set_fields, sf_edit_inline) or page open (sf_open_record, sf_open_tab, sf_open_list, sf_open_related_list, sf_search, sf_create_record, sf_edit_record, and sf_form_model or sf_assert_field when they open the record) (type, title, message), even ones already gone or raised before a page load; a toast during a look (sf_api, sf_page_snapshot, sf_measure...) joins that window, and one from before the action, edit or page open never does. Waits up to 5 s for the first.', {},
  async () => ({ toasts: await lib.act.toasts(need().page) }));

tool('sf_wait','Wait until text shows (or, with gone, leaves) in a component, the newest modal or the page: a result, a status line, a spinner label; at.seen is when it did. With any in place of text, waits for the first of several conditions (texts, gone or not, and toasts raised since the last action or page open, as sf_toasts lists them, even ones already gone; never one from before that action) and returns matched (its index and the condition) and toasts (all recorded since that action), so one call tells success from error. Text that is in the DOM but covered by another layer does not count as shown (covered by a fixed or sticky layer or one outside its scrolling box, or off-screen where it sits, it is scrolled to the centre and read again, as a user would scroll to it, and the scroll is put back; a cover that scrolls with the text is not cleared by that): the wait throws TEXT_COVERED, naming what covers it, in place of TIMEOUT; when not every copy has its cover read by the deadline (a busy page, copies left unread included), the text counts as shown with coverUnchecked: true. Text a collapsed box cuts to nothing (a block ancestor, not an inline one, of height or width 0 that hides its overflow, as a closed accordion), or that a box the user cannot scroll (overflow hidden or clip) cuts off, as the off-stage slide of a carousel, is not shown, and a gone wait counts it gone; visually hidden text (slds-assistive-text, a 1x1 box) counts as shown. A text that runs across block elements, as the label and value of a field, counts as found as the snapshot prints it (one line, a space at each break). Gone holds on two polls in a row with no match, each read within one document (a read a navigation cut short is not one). A gone wait for a text no poll saw still passes, with neverSeen: true; polls are 100 ms apart, so a shorter flash can be missed. Throws TIMEOUT with a snapshot; with any, it names every condition and carries the toasts.',
  {
    text: z.string().optional(),
    gone: z.boolean().optional(),
    any: z.array(z.object({ text: z.string().optional(), gone: z.boolean().optional(), toast: z.string().optional().describe('text in a toast\'s title or message, any case') }))
      .optional().describe('conditions, each a text (with gone) or a toast; the first to hold wins, the lower index on a tie'),
    timeoutMs: z.number().optional().describe('default 30000; 0 checks once and does not wait (a gone condition twice, 100 ms apart)'),
    ...where,
  },
  async ({ text, gone, any, timeoutMs, ...at }) => lib.act.waitFor(await scopeOf(need(), at), { text, gone, any, timeout: timeoutMs }));

tool('sf_modal','Read the newest open modal (snapshot) or close it. With no dialog showing after timeoutMs (default 5000) it answers { open: false } instead of throwing, so it also checks that a dialog closed. A drawn dialog the page hides from assistive tech (an aria-hidden ancestor) has no snapshot: it answers hiddenBy, that ancestor, and text, the dialog\'s text, and inModal steps still reach inside it.',
  { action: z.enum(['snapshot', 'close']), timeoutMs: z.number().optional() },
  async ({ action, timeoutMs }) => {
    const m = await lib.modal.open(need(), { timeout: timeoutMs, body: action === 'snapshot' });
    if (!m) return { open: false };
    if (action === 'close') return lib.modal.close(m);
    return lib.modal.read(m, snapshot);
  });

tool('sf_apex', 'Record the Apex calls the page makes: start, read what was logged so far, or stop.',
  { action: z.enum(['start', 'read', 'stop']) },
  async ({ action }) => {
    const s = need();
    if (action === 'start') { if (state.rec) state.rec.stop(); state.rec = lib.apex.record(s); return; }
    if (!state.rec) throw new lib.SfUiError('NOT_RECORDING', 'call sf_apex start first');
    const calls = state.rec.calls.map(({ returnValue, ...c }) => ({ ...c, returnValue: JSON.stringify(returnValue ?? null).slice(0, 300) }));
    if (action === 'stop') { state.rec.stop(); state.rec = null; }
    return { calls };
  });

tool('sf_watch', 'Watch the page over time, for a progress bar, a spinner or a result event. start: every everyMs (default 250) read the first rendered match of a CSS selector, found in any shadow root under the scope, in a component, the newest modal or the page, and keep a sample each time it changes (present, count, rendered, text, width, height, the named attrs and styles); and keep the named events (e.g. ocrresult) as they fire, with their detail: on window, which hears only composed events, and on every match of on (a CSS selector for the component that fires them, e.g. c-travel-docs; default the sampled selector), listened to from the first tick that finds it. read: what was kept so far, with ISO times on the same clock as at, ticks and maxGapMs (the longest gap between ticks; far above everyMs means the page was throttled). stop: read and end it. Each selector must match within one shadow root (c-x .bar, with .bar inside c-x, is BAD_ARGS; name .bar alone). A page load ends a watch (NOT_WATCHING).',
  {
    action: z.enum(['start', 'read', 'stop']),
    selector: z.string().optional().describe('CSS selector to sample, e.g. [role=progressbar]'),
    on: z.string().optional().describe('CSS selector of the elements whose events to record, e.g. the host that fires them'),
    everyMs: z.number().int().min(50).max(10_000).optional(),
    attrs: z.array(z.string()).optional().describe('attributes to sample, e.g. aria-valuenow'),
    styles: z.array(z.string()).optional().describe('computed CSS properties to sample'),
    events: z.array(z.string()).optional().describe('event types to record, e.g. ocrresult'),
    ...where,
  },
  async ({ action, selector, on, everyMs, attrs, styles, events, ...at }) => {
    const s = need();
    if (action === 'start') return lib.watch.start(await scopeOf(s, at), { selector, on, everyMs, attrs, styles, events });
    return lib.watch.read(s.page, { stop: action === 'stop' });
  });

tool('sf_assert_field', 'Check a field value through the UI API, the record page, or both. A date, datetime or time is given as its ISO value on every side; via ui reads the stored value too, to match it to the page\'s text. A part of an Address (Billing City) is found inside the address the page shows, and via ui reads the stored part too, so a value that is only another part\'s text fails. A text of several lines matches with LF or CRLF line ends, and the page side reads a run of spaces or tabs as one space. A number or percent matches as the number, typed bare or as the page shows it (12,345 or 25%). A checkbox matches as true or false, typed bare or as the page shows it (True or False). Throws FIELD_VALUE_MISMATCH, and FIELD_NOT_SHOWN (with the page\'s tabs) when the record page shows the field on neither its landing tab nor Details, after up to 13 s; hidden: true means a copy is in the page but not visible (a collapsed section, another tab, or another console tab); a field the page hides within 1 s of showing it counts as hidden (the first load after the user collapses its section shows it open a moment). Both are failed checks, so a scenario ended PASS over either is FAIL.',
  { recordId: z.string(), field: z.string(), expected: z.union([z.string(), z.number(), z.boolean(), z.null()]), via: z.enum(['api', 'ui', 'both']).optional() },
  async ({ recordId, field, expected, via }) => lib.assert.fieldValue(need(), recordId, field, expected, { via }));

tool('sf_verify_live', 'Prove a component runs the deployed build by finding text only that build renders. The marker matches as a whole word, case included: V21 is found in "Build V21, deployed 12 Nov", not in V210, XV21, ÜV21 or v21. The word edge holds only where the marker begins or ends with a letter or digit (#21 is found in Build#21), and a space in it matches any whitespace, a source line wrap included. A leading or trailing space is trimmed. Throws STALE_BUILD. A marker with no non-space character is refused as an invalid argument before any page opens (BAD_ARGS in a route step).',
  { recordId: z.string(), lwcApiName: z.string(), marker: z.string().regex(/\S/, 'needs a non-space character') },
  async ({ recordId, lwcApiName, marker }) => ({ live: await lib.deploy.verifyLive(need(), recordId, lwcApiName, marker) }));

tool('sf_api', `Read through REST or UI API: ${lib.api.READ_ROOTS.map((r) => `/${r}`).join(', ')} only (PATH_REFUSED for any other). as=user runs in the page as the current user (UI API only); as=admin uses the token (queries, tooling). The q of /query, /queryAll, /tooling/query, /tooling/queryAll and /search is everything after ?q=, written raw or encoded: it is sent encoded, so % + & # in a literal stay as written (a + is a plus, not a space), while a raw literal that is also an escape (LIKE 'A%20B') decodes; a q with a lone surrogate is INVALID_VALUE. A record read of /ui-api/records or /ui-api/list-records answers text as stored: UI API's entity escapes (R&amp;D) are undone. An answer that is a list, a string, a number, a boolean, null, {} or has its own at key arrives as { result }. With expect, throws VALUE_MISMATCH unless the value at expect.path (dotted keys into that result, { result } included, as in {{stepN.path}}) equals expect.equals (polled up to expect.timeoutMs), so a route can fail on what only an API shows. A /query or /queryAll API_ERROR for a wrong name (INVALID_FIELD, INVALID_TYPE) carries in evidence realName when exactly one name ends in __<the name> (the name with its namespace prefix), matches when two or more do, or for a field nearest, up to 10 of its object's field names; a hint that cannot be read adds hintUnread with its message; the query is not sent again. as=admin is the sf_start alias's token: when that alias's user lacks View All Data (a persona's own alias), the answer, or an error's evidence, carries readAs naming that user, as it is the user's own access and not an admin's (an object or field it cannot see is missing, and a Tooling type it may not read is 400 INVALID_TYPE).`,
  {
    path: z.string().describe('path after /services/data/vXX.X, e.g. /ui-api/object-info/Account'),
    as: z.enum(['user', 'admin']).optional(),
    expect: z.object({
      path: z.string(), equals: z.union([z.string(), z.number(), z.boolean(), z.null()]),
      timeoutMs: z.number().min(0).max(120_000).optional().describe('ask again every 500 ms until it matches, for a value an async save writes; at most 120000'),
    }).optional(),
  },
  async ({ path, as, expect }, { signal } = {}) => {
    lib.api.assertRead(path); // here too, so a refusal comes before the session check
    for (const end = Date.now() + (expect?.timeoutMs || 0); ; await new Promise((r) => setTimeout(r, 500))) {
      if (signal?.aborted) throw new lib.SfUiError('CANCELLED', `the caller cancelled sf_api ${path}`, { path }); // stop polling
      const s = need();
      const readAs = as === 'admin' && lib.session.readAs(s); // a persona alias's token: the answer is that user's access
      const r = await lib.api.call(s, path, { as }).catch(async (e) => { await nameHint(s, path, e, signal); if (readAs && e instanceof lib.SfUiError) e.evidence = { ...e.evidence, readAs }; throw e; });
      const actual = expect && checks.at(wrap(r), expect.path);
      if (!expect || actual === expect.equals) return readAs ? { ...wrap(r), readAs } : r;
      if (Date.now() >= end) throw new lib.SfUiError('VALUE_MISMATCH', `${expect.path} is ${JSON.stringify(actual)}, not ${JSON.stringify(expect.equals)}`, { path: expect.path, expected: expect.equals, actual, ...(readAs && { readAs }) });
    }
  });

tool('sf_page_errors', 'Uncaught errors and console errors the page produced since the last call (a component can crash without showing anything); reading clears them.', {},
  async () => lib.session.pageErrors(need()));

tool('sf_page_snapshot', 'Accessibility snapshot of the current page main area: what a screen reader sees. No vision. On a record page recordId is the record shown, for a later route step ({{stepN.recordId}} after a Clone or a New that a click saved).', {},
  async () => { const url = need().page.url(); return { url, recordId: lib.nav.recordIdOf(url), snapshot: await snapshot(await lib.act.mainOf(state.s.page)) }; });

tool('sf_screenshot', 'A screenshot for a pixel question the CSS cannot answer, never for navigation; a layout or style check reads the CSS with sf_measure. With no path it comes back in this result and no file is written; give a path only when the brief asks to keep the image; a path where a file already exists is BAD_ARGS, never replaced.',
  { path: z.string().optional().describe('absolute .png path, to keep the file') },
  async ({ path }) => {
    if (path) { assertPng(path); await need().page.screenshot({ path }); return { path, kept: true }; }
    return { kept: false, [IMAGE]: (await need().page.screenshot()).toString('base64') };
  });

// A navigation map of the org under test, built for this session from its own metadata and dropped with it.
tool('sf_map_feature', 'Map a feature from this org\'s own metadata (Tooling API, read-only), kept for this session until sf_end or an sf_start that restarts it (map again after one): the components placed on the FlexiPages named, with the tab path to each, the components each renders, and the dialogs its buttons open (an inline dialog or a LightningModal). Returns rounds (components read and found per round), seconds, each page\'s places, each component\'s children and dialogs. Then sf_route gives the steps to a place.',
  { flexiPages: z.array(z.string()).optional().describe('FlexiPage API names, e.g. the record page'), lwcs: z.array(z.string()).optional().describe('component API names to map from as well') },
  async ({ flexiPages, lwcs }) => {
    const map = await lib.navmap.build(need(), { flexiPages, lwcs });
    state.map = map;
    return {
      seconds: map.seconds, rounds: map.rounds, items: lib.navmap.items(map),
      pages: Object.fromEntries(Object.entries(map.pages).map(([page, placed]) => [page, placed.map((p) => ({ component: p.component, tabs: p.tabs, ...(p.conditional && { conditional: true }) }))])),
      components: Object.fromEntries(Object.entries(map.components).map(([name, c]) => [name, { children: c.children, dialogs: c.dialogs.map((d) => `${d.label} (button ${d.button})`) }])),
    };
  });

tool('sf_route', 'The steps to a component (its API name) or a dialog (its label) from this session\'s sf_map_feature map, opening the record page first, in the shape sf_run_route takes, with via: each hop and how it is known (metadata from the page, code from a component\'s source). recordId is the record whose page holds it ({{recordId}} when left out). NO_MAP before sf_map_feature; NOT_FOUND lists the places and dialogs the map has.',
  { to: z.string(), recordId: z.string().optional() },
  async ({ to, recordId }) => {
    need();
    if (!state.map) throw new lib.SfUiError('NO_MAP', 'call sf_map_feature first');
    return lib.navmap.route(state.map, { to, recordId });
  });

// A known route as one call, so a tester spends one turn on it instead of one per step.
const { NOT_A_STEP } = require('./tool-limits');
// A value an earlier step returned, e.g. {{step2.recordId}}; the dot keeps combinations.fill from taking it.
const STEP_REF = /\{\{step(\d+)\.([\w.]+)\}\}/g;
// A route meets its steps' limits before its first step runs; a value only a run can fill is judged by the step itself.
function stepLimits(name, { path, recordId, objectApiName, ...rest }) {
  const plain = (v) => typeof v === 'string' && !v.includes('{{');
  if (name === 'sf_list') list.check(rest); // each action's own arguments
  if (name === 'sf_api' && plain(path)) lib.api.assertRead(path);
  if (name === 'sf_screenshot' && plain(path)) assertPng(path);
  if (name === 'sf_verify_checks') require('./access').check(rest); // the call's own rules
  // A step runs around the agent's guard hook, which judges the catalogue file of a call only.
  if (name === 'sf_combinations' && rest.catalogue !== undefined) throw new lib.SfUiError('BAD_ARGS', 'a route step reads the route session\'s catalogue: leave catalogue out', { catalogue: rest.catalogue });
  lib.nav.segment(...[recordId, objectApiName].filter(plain));
}
// Every step checked before any runs: a tool that may be a step, its arguments, its limits, no reference ahead of itself.
function planRoute(steps) {
  const shots = new Map(); // a screenshot path to the step that writes it: the file check cannot see a second step on it
  return steps.map(({ tool: name, args = {} }, i) => {
    const h = !NOT_A_STEP.includes(name) && (name === 'sf_verify_checks' ? verifyStep : handlers.get(name));
    if (!h) throw new lib.SfUiError('BAD_ARGS', `step ${i}: ${name} cannot be a route step`, { step: i, tool: name });
    const { session, ...own } = args;
    const parsed = h.schema.safeParse(own);
    if (!parsed.success) throw new lib.SfUiError('BAD_ARGS', `step ${i} ${name}: ${parsed.error.issues.map((x) => `${x.path.join('.') || 'args'} ${x.message}`).join('; ')}`, { step: i, tool: name });
    const ahead = [...JSON.stringify(own).matchAll(STEP_REF)].find((m) => Number(m[1]) >= i);
    if (ahead) throw new lib.SfUiError('BAD_ARGS', `step ${i} ${name}: ${ahead[0]} names a step not yet run`, { step: i, tool: name, ref: ahead[0] });
    try { stepLimits(name, parsed.data); } catch (e) { throw new lib.SfUiError(e.code, `step ${i} ${name}: ${e.message.replace(/^\w+: /, '')}`, { step: i, tool: name, ...e.evidence }); }
    // One file under two spellings (/a/./b.png, or another case where the file system ignores case) is one path.
    const shot = name === 'sf_screenshot' && parsed.data.path && ((p) => (process.platform === 'linux' ? p : p.toLowerCase()))(resolve(parsed.data.path));
    if (shot && shots.has(shot)) throw new lib.SfUiError('BAD_ARGS', `step ${i} ${name}: step ${shots.get(shot)} already writes ${shot}, and sf_screenshot never replaces a file`, { step: i, tool: name, path: shot });
    if (shot) shots.set(shot, i);
    return { name, run: h.run, args: parsed.data };
  });
}
const validityShape = lib.validity.shape;
// What a STALE_ROUTE refusal tells the caller to do next, by the scenario the route ran in.
const staleNext = ({ negative, open, id, remap }) => {
  if (negative && !id) return 'a negative scenario saves no Draft: pass the route\'s id so the remap can name it, and remap in a positive scenario';
  if (negative) return `a negative scenario saves no Draft: remap ${id} in a positive scenario planned with replaces: ${id}`;
  if (open && !id) return 'pass the route\'s id so the remap can name it';
  if (!remap) return 'plan the scenario with replaces naming the stale route';
  return id !== remap ? `this scenario's Draft names ${remap}, so ${id} needs a scenario of its own` : `this scenario's Draft will name ${remap}`;
};
tool('sf_run_route', 'Run a known route in one call: steps, each another sf-tester tool and its arguments (leave session out: the route\'s session applies), in order. Every step\'s arguments are checked before any step runs (BAD_ARGS, or PATH_REFUSED for a path sf_api refuses), and sf_start, sf_end, sf_run_route, sf_preflight (it names its own org), sf_improvements and the tools that keep a record of the run (sf_scenario, sf_save_route, sf_promote_route, sf_record_improvement, sf_fix_improvement) cannot be steps. An sf_verify_checks step leaves out org, as it runs on the route session\'s org, takes an absolute checksFile or project and meets the call\'s own argument rules (BAD_ARGS before any step otherwise; sf_combinations gives a saved route\'s paths absolute), counts against the session\'s budget as a direct call does, charged with the route before any step runs (BUDGET_SPENT, and no step runs, when they do not fit), and fails the route on any verdict but green (code VERIFY_NOT_GREEN for red, VERIFY_NOT_RUN for not run or nothing checked, verify\'s lines in evidence). A string argument can carry {{stepN.path}}, a value an earlier step returned: N counts from 0, path is dotted keys into that step\'s result ({{step2.recordId}} after a create\'s sf_save, {{step0.actions.0.apiName}}); one to a step not yet run, or to a value that is not there, is BAD_ARGS naming the step. Returns steps (each tool with its at moments), last, the final step\'s whole result, timings (the milliseconds of each stage, and stepMs, one time per step; in the evidence too when a step fails), and validity, the app and record page the route ended on, with the persona only when a login names one, or the persona read is the one the route\'s own validity names (any other is read to compare, not to save). A read that threw comes back as unread, so a red with no stale may be a page nobody read; a route with a saved validity that opened no page reads its app and persona only, and unread says the page was not read. The first step that fails stops the route with ROUTE_STEP_FAILED: failedAt, that step\'s code, error and evidence, and the steps done before it. Given the id a ROUTE_FIRST refusal names and that route\'s saved steps (a {{name}} placeholder a wildcard that must be filled: one sent as {{name}} is BAD_ARGS naming its step, arg and placeholder, before any step runs, and lifts nothing; a {{stepN.path}} as saved), any run of it, green, red or STALE_ROUTE, lifts that refusal for the requirement for the rest of the run; while one is due, a route with another id or none, or that id with other steps, is refused ROUTE_FIRST before any step runs when one of its steps opens, reads through or acts on the page, which the message names, with the first step that differs for that id. Given a saved route\'s validity, it is first checked against the org with no browser (app, FlexiPage, the persona\'s permission sets and its profile\'s own set): stale refuses the route with STALE_ROUTE, naming what changed, before any step runs, so you remap it (find the route again, and the passing scenario saves a new Draft with replaces; a negative scenario saves none, so remap in a positive one of its own); onStale run skips the check (the CLI replay checks first). The result carries check: valid, stale or unknown (nothing compared, or the check could not run: it runs, and unchecked says why), and what could not be checked before the run (the form, read where the route ends). A result or a failure also adds stale, what has changed on that page since the route was saved; a red with stale is still a red.',
  { steps: z.array(z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()).optional() })).min(1), id: z.string().min(1).optional().describe('the saved route\'s id, from sf_combinations: a stale refusal inside a positive scenario makes that scenario\'s Draft name it; a negative scenario saves no Draft, so remap in a positive one'), onStale: z.enum(['refuse', 'run']).optional().describe('refuse (the default): a route the pre-run check finds stale runs no step; run: no check, for the CLI replay (it checks first) and replay --baseline; a tester remaps a stale route instead'), validity: z.unknown().optional().describe('a saved route\'s validity, from sf_combinations, to check it and to report what changed since it was saved, or that it ran as another persona than the one it names; leave it out for a route that has none') },
  unwound(async ({ steps, id, validity, onStale = 'refuse' }, extra) => {
    const led = ledgers.get(state.id); // read before any await, so a verify step runs on the ledger the call started on
    const plan = planRoute(steps);
    // Running the route a scenario waits on lifts its refusal, whatever the replay's colour, stale included.
    if (id && led?.routeFirst && waitedOn(led.routeFirst, { id, steps })) {
      // A {{name}} sent as saved matches its own wildcard: refused, so route first stays due until it is filled.
      for (const [i, step] of steps.entries()) {
        const [arg, placeholder] = unfilled(step.args) ?? [];
        if (placeholder) throw new lib.SfUiError('BAD_ARGS', `step ${i} ${step.tool}: ${arg} still holds ${placeholder}; fill it with the value this run tests (route first stays due until a replay with its placeholders filled)`, { step: i, tool: step.tool, arg, placeholder });
      }
      (led.lifted ??= new Set()).add(led.routeFirst.requirement); delete led.routeFirst;
    }
    // A baseline only reports, so one a hand edit broke counts as none rather than refusing the route.
    const saved = validityShape.safeParse(validity).data;
    const sw = stopwatch();
    // A saved route is checked before its first step, by API alone; an unreadable validity or an org error leaves it to run as unknown.
    const check = validity === undefined || onStale === 'run' ? undefined : await lib.validity.guarded(need(), validity);
    sw.mark('check');
    // In a positive scenario, the stale route's id goes on its plan, so its passing run saves a Draft that names it.
    // The first route named stands, planned or refused: a second refusal in the scenario does not take its place.
    // A negative scenario never saves a Draft, so it takes no remap.
    const negative = led?.open && led.kinds.get(led.open) === 'negative';
    const remap = check?.state === 'stale' && id && led?.open && !negative && (led.plan?.[led.open]?.replaces ?? id);
    if (remap) led.plan = { ...led.plan, [led.open]: { ...led.plan?.[led.open], replaces: remap } };
    if (check?.state === 'stale') {
      // A Draft names one route, so another stale route (not the one named) waits for a scenario of its own.
      const next = staleNext({ negative, open: led?.open, id, remap });
      throw new lib.SfUiError('STALE_ROUTE', `changed since this route was saved: ${check.stale.join('; ')}. Remap it: find the route again (sf_map_feature, sf_route) and run that; ${next}`, { decision: 'remap', ...check, ...(remap && { replaces: remap }) });
    }
    // Read once, where the route ended or failed, so no step's timing changes.
    // A route that opened no page reads its app and persona but not the page: the session still shows the last route's.
    const ended = async (withPage = true) => {
      const { read, unread: threw } = await lib.validity.readParts(state.s, undefined, !!saved?.persona, withPage);
      const unread = withPage ? threw : ['page: the route opened no page', ...threw];
      const stale = lib.validity.changed(saved, read);
      if (saved?.persona && state.s?.loggedInAs === 'unknown') stale.push('persona: a login failed, so this run has no known user');
      // The alias user's persona is read to compare, not to keep: a save of this would make it a persona route.
      const { persona, ...own } = read || {};
      // Unless the route is that persona's: then its set hashes are kept, so --baseline can accept a changed set.
      const mine = persona && saved?.persona && lib.validity.personaKey(persona) === lib.validity.personaKey(saved.persona);
      const kept = state.s?.loggedInAs || mine ? read : Object.keys(own).length ? own : null;
      return { ...(kept && { validity: kept }), ...(stale.length && { stale }), ...(unread.length && { unread }) };
    };
    // A red gives no validity: the page it failed on is no baseline to save. With no baseline, it needs no read.
    // A page is opened by an entry step, any step that moved the URL (a link, a launched action), or a step given the
    // record the page shows, which reuses that page (sf_click on a component of the open record).
    const start = state.s?.page.url();
    let opened = false;
    const staleNow = async () => { const { stale, unread } = saved ? await ended(opened) : {}; return { ...(stale && { stale }), ...(unread && { unread }) }; };
    const done = [];
    const results = [];
    const stepMs = []; // one entry per step, in step order
    // A failure after a step ran: the steps so far, then end, the read of what changed on the page.
    const failure = async () => { sw.mark('steps'); const now = await staleNow(); sw.mark('end'); return { ...now, timings: { ...sw.ms, stepMs } }; };
    let last;
    for (const [i, { name, run, args: template }] of plan.entries()) {
      const began = performance.now();
      // Each {{stepN.path}} becomes the text of that value, as combinations.fill does for {{name}}.
      let gap;
      const args = JSON.parse(JSON.stringify(template).replace(STEP_REF, (ref, n, keys) => {
        const value = checks.at(results[n], keys);
        if (value == null || typeof value === 'object') { gap ??= { n, ref }; return ''; }
        return JSON.stringify(String(value)).slice(1, -1);
      }));
      // A page that changed can empty an earlier step's value, so this red says so too.
      if (gap) throw new lib.SfUiError('BAD_ARGS', `step ${i} ${name}: step ${gap.n} returned no value for ${gap.ref}`, { step: i, tool: name, ref: gap.ref, done, ...(await failure()) });
      // An entry step that reloads the start URL and throws opened a page: hear a load, not framenavigated (pushState too).
      // ponytail: a reload that throws before DOMContentLoaded reads as not opened (Dave, 2026-11-30); hear 'commit' if seen.
      const page = state.s?.page;
      let navigated = false;
      const heard = () => { navigated = true; };
      page?.on?.('domcontentloaded', heard);
      try {
        last = await run(args, name === 'sf_verify_checks' ? { ...extra, led } : extra);
      } catch (e) {
        const at = state.s?.page.url();
        if (at !== start || reuses(name, args, at) || (navigated && isEntry({ tool: name, args }))) opened = true; // a step that moved or reused the page before it threw
        const code = codeOf(e);
        const error = redact(String(e.message || e)).slice(0, ERROR_CHARS);
        stepMs.push(Math.round(performance.now() - began)); // the failed step's time is the last entry
        throw new lib.SfUiError('ROUTE_STEP_FAILED', `step ${i} ${name}: ${error.split('\n')[0]}`, { failedAt: i, tool: name, code, error, evidence: e.evidence, done, ...(await failure()) });
      } finally {
        page?.off?.('domcontentloaded', heard);
      }
      const url = state.s?.page.url();
      opened ||= isEntry({ tool: name, args }) || url !== start || reuses(name, args, url);
      done.push({ tool: name, ...(last?.[lib.AT] && { at: last[lib.AT] }) });
      last = wrap(last);
      results.push(last);
      stepMs.push(Math.round(performance.now() - began));
    }
    sw.mark('steps');
    const end = await ended(opened || !saved);
    sw.mark('end'); // the read of the app and page the route ended on
    return { steps: done, last, ...(check && { check }), ...end, timings: { ...sw.ms, stepMs } };
  }));

// planRoute is sf_run_route's own check, so a saved route is one it would run.
// ponytail: a {{placeholder}} in a number or boolean arg is refused here; fill it before checking if that bites.
tool('sf_save_route', 'Save a route sf_scenario end did not save (its reason says why), or a red route you recovered, to your own catalogue: the catalogue you pass, else the file your session\'s sf_start catalogue names, else SF_TESTER_COMBINATIONS, as a candidate that sf_combinations lists at once. With promote it goes straight into the tested routes that replays and CI run, under SF_TESTER_PROMOTE auto, the default; under manual, or any other value (with a warning), it stays a candidate a person promotes with sf_promote_route, and promoted says which. Use {{name}} placeholders for record ids and names, listed in needs. Pass the app you checked it in, so a replay runs it there, and the validity sf_run_route returned for this route, so a replay can say what changed behind a red (from a run as the user a replay will use: a persona\'s validity is saved as a persona route). A route saved after sf_login_as keeps that user\'s persona (profile and perm sets) in validity and on its id, and a replay logs in as a user who matches. An sf_verify_checks step leaves out org (it runs on the route session\'s org), and its checksFile or project, an absolute path, is stored relative to the catalogue\'s folder. Save an sf_open_tab step with the tab label the requirement quotes, and the app as the app label the brief quotes, so a replay fails on a rename; with no quoted label, as sf_open_tab and sf_start took it. Refuses NO_CATALOGUE when no catalogue is passed and neither the session\'s sf_start catalogue nor SF_TESTER_COMBINATIONS names a file, or the file named is not a route catalogue, DUPLICATE_ID for an id already there, and BAD_ARGS for a step sf_run_route would refuse, an sf_login_as step, a catalogue sf_start would refuse, or a record literal: a step arg holding a record Id, or the Name of a record created since this session started whose Id the route holds (read as admin), each named with its step, arg and the {{name}} placeholder or {{stepN.<path>}} to use (a record the run made whose Id no step held is not caught by its Name). The persona comes from the session that logged in, so, catalogue passed or not, it also refuses BAD_ARGS for no session while a named session is open, NO_SESSION for a session you name that has no open browser (never started, ended, closed), and VIEWER_UNKNOWN after a failed login. A route whose validity holds a persona needs no logged-in session, so it skips those three, but its catalogue comes from the call, else a known session ("default" names the default session\'s): with no catalogue passed it is refused BAD_ARGS for no session while an open named session keeps its own catalogue, and NO_SESSION for a session it cannot find. Pass your session if you logged in, so the route keeps its persona; after its sf_end, a persona route is saved with the catalogue itself, and any other route that names that session is refused. A persona route given promote is saved as a candidate with a note saying so: a person promotes it with sf_promote_route, and with no page read in its validity the note also says it has no baseline.',
  {
    id: z.string().min(1).describe('component@container, unique in the catalogue; a persona is added to it'),
    component: z.string().min(1).describe('the base component, e.g. lightning-combobox'),
    container: z.string().min(1).describe('where it sits: record page tab, sidebar, LightningModal, screen flow...'),
    interaction: z.string().min(1).describe('what the user does, e.g. choose an option'),
    task: z.string().min(1).describe('the check in user terms, with the {{name}} placeholders'),
    requirement: z.string().min(1).describe('the requirement the route proves, word for word from the brief, or for a scenario derived from a diff, its title: a replay reports it, so its pass is read against it, not against the run that saved it'),
    needs: z.array(z.string()).optional().describe('the placeholder names the route uses'),
    app: z.string().min(1).optional().describe('the Lightning app the route was checked in: the app label the brief quotes, else as sf_start took it'),
    route: z.array(z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()).optional() })).min(1).describe('the steps as sf_run_route takes them'),
    validity: validityShape.optional().describe('the validity sf_run_route returned when you replayed this route'),
    promote: z.boolean().optional().describe('you judge it sound: a replay of it with sf_run_route passed and its last steps check the requirement; never for a persona route, which a person promotes'),
    replaces: z.string().min(1).optional().describe('the id of the saved route sf_run_route refused as STALE_ROUTE, which this route was found again for; the stale route is left as it is until a person promotes a remap of it'),
    catalogue: catalogueInput,
  },
  async ({ promote, catalogue, ...entry }) => {
    const file = catalogueOf(catalogue); // a persona route needs no login, but its catalogue still comes from the call or a known session
    planRoute(entry.route);
    // A literal Id, or the Name of a record this run created, ties the route to that record: refused, naming what to use.
    lib.combinations.refuseLiterals((await literalsOf(ledgers.get(state.id), entry.route)).hits, entry.id);
    // A step's user is a username, which no other org has, and a green one leaves the next route on that user.
    if (entry.route.some((r) => r.tool === 'sf_login_as')) throw new lib.SfUiError('BAD_ARGS', 'a saved route has no sf_login_as step: log in first, and the route keeps that user\'s persona', { id: entry.id });
    if (!entry.validity?.persona) {
      // The persona comes from the session, so it must be the one that logged in. A route that holds its own needs none.
      if (state.scoped && !state.s) throw noSession(state.id);
      if (!state.scoped && openNamed().length) throw new lib.SfUiError('BAD_ARGS', `no session given and a named session is open, so the route could lose its persona; pass your session (open: ${openNamed().join(', ')})`, { open: openNamed() });
    }
    // Read here, so a route saved with no validity (a red replay) still replays as who checked it.
    const persona = entry.validity?.persona ? null : await lib.validity.personaOf(state.s);
    if (persona) {
      const { page, ...rest } = entry.validity || {}; // a page read before the login is another user's view
      entry.validity = { ...rest, persona };
    }
    // A persona's route is run as another user by a replay: a person judges that, never the tester, so promote saves a candidate.
    const held = !!promote && !!entry.validity?.persona;
    const { mode, warning } = promoteMode();
    const promoted = mode === 'auto' && !!promote && !held && !entry.replaces; // a remap waits for a person, who retires the stale route
    const note = [held && 'a persona route is not promoted by the tester: saved as a candidate, which a person promotes with sf_promote_route',
      entry.validity?.persona && !entry.validity.page && 'a persona route is saved with no baseline: replay --baseline reads one once it is tested and green'].filter(Boolean).join('; ');
    return { ...lib.combinations.save(entry, { file, promoted }), promoted, mode, ...(note && { note }), ...(warning && { warning }) };
  });

tool('sf_promote_route', 'Promote a candidate route in your own catalogue to tested, so replays and CI run it: a person\'s call; a remap (a candidate with replaces) also retires the stale route it names (retired), kept under replaced in the file, the way routes are promoted when SF_TESTER_PROMOTE is manual. Refuses NO_CATALOGUE when neither the session\'s sf_start catalogue nor SF_TESTER_COMBINATIONS names a file, or the file named is not a route catalogue, NO_SESSION for a session it cannot find when no catalogue is passed, NOT_FOUND, listing the candidates, for an id that is not one, DUPLICATE_ID for an id that appears more than once in the file, and ALREADY_REPLACED for a remap whose stale route another remap already retired (run the remap again against that route). BAD_ARGS for a route that holds a record Id, or the Name of a created record that sf_scenario end found (its literals), naming each with the {{name}} placeholder or {{stepN.<path>}} to use (a record the run made whose Id no step held is not caught by its Name), or for a catalogue sf_start would refuse, or for no session and no catalogue given while an open named session keeps its own catalogue. Pass the session whose sf_start named the catalogue, or, after its sf_end, the catalogue itself; needs no open browser.',
  { id: z.string().min(1).describe('the candidate\'s id, component@container'), catalogue: catalogueInput },
  async ({ id, catalogue }) => lib.combinations.promote(id, { file: catalogueOf(catalogue) }));

tool('sf_end', 'Close the browser session: the default one, or the one session names. Returns checks, the records made since the last sf_scenario start or end, with open naming a scenario still open, then drops them (no checks key when there are none and none is open). Also returns improvements: { recorded, errors }, the gaps this session recorded and its tool errors, newest 20, each with tool, code, message and at, for you to account for, and dropped, how many older ones the limit left out (no improvements key when both are empty). Also returns calls: { used, budget }, the tool calls this session made and its budget (0 for none). It accepts an id whose browser closed with any of these still to hand back, until the idle window passes; a session the idle or cap close reaped with none of them is gone, so sf_end on it answers NO_SESSION and its call count is lost.', {}, async ({ session }) => {
  if (session && !known(session)) throw noSession(session);
  const id = session || 'default';
  await close(id);
  const led = ledgers.get(id);
  const out = checks.drain(led); // after close, so a check that settled during it is kept; close keeps the ledger
  ledgers.delete(id);
  lib.improvements.endRun(id);
  return led?.budget === undefined ? out : { ...out, calls: { used: led.calls, budget: led.budget } };
});

// Exit at once when the client goes: Playwright's exit hook then kills each Chrome process group and deletes its profile.
// A Ctrl-C reaches a client's child too, so under a client (no terminal) SIGINT is the client's to act on: it closes stdin.
for (const [signal, code] of Object.entries({ SIGTERM: 143, SIGINT: 130, SIGHUP: 129 })) process.on(signal, () => (signal === 'SIGINT' && !process.stdin.isTTY) || process.exit(code));
process.stdin.on('end', () => process.exit(0));
server.connect(new StdioServerTransport());
