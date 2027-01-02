#!/usr/bin/env node
'use strict';

// MCP server over sf-tester: browser sessions that outlive a tool call, so a Login As, an open form or an armed
// recorder survives between calls. Results are compact JSON; coded errors come back as tool errors.
const { AsyncLocalStorage } = require('node:async_hooks');
const { dirname, isAbsolute, join, resolve } = require('node:path');
const { existsSync, statSync } = require('node:fs');
const { createHash, randomBytes } = require('node:crypto');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const lib = require('.');
const checks = require('./checks');
const { keyed } = checks;
const { explain } = require('./explain');
const { UNHELD, FORMS } = require('./explain/field');
const { gather } = require('./explain/gather');
const { CLASSES, NOT_CAPTURED, NO_PAGE, MOVES, opensPage, PAGE_OPENERS, LOOKS } = require('./tool-limits');

// Sessions by id, each with its browser (s), open form and Apex recorder. A call with no session input uses
// 'default', as before ids existed; sf_start with session "new" opens another, so testers can run in parallel.
const sessions = new Map();
// Checks, the open scenario and the run's errors by session id, apart from the browser entry. sf_end, or a last scenario's close, drops one; an idle or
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
// the field's own waits (15 s) and its API reads, so end answers within this or half of it plus that.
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
  if (!state.scoped && holders.length) throw unscoped(`no session given and a named session keeps its own catalogue, so this could read the wrong file; pass your session (open: ${holders.join(', ')}), or "default" for the default session's`, { open: holders });
  if (state.scoped && !known(state.id)) throw noSession(state.id); // a mistyped session would read the wrong file
  return ledgers.get(state.id)?.catalogue || lib.combinations.ownFile();
};
const PERSONA_MS = 10_000; // for the org to say who a scenario ran as
const openNamed = () => [...sessions].filter(([k, v]) => k !== 'default' && v.s).map(([k]) => k);
// A page call that forgot its session would act in the default browser, which can be another tester's org.
const refuseUnscoped = (name) => {
  const open = state.scoped || NO_PAGE.includes(name) ? [] : openNamed();
  if (open.length) throw unscoped(`no session given and a named session is open; pass your session (open: ${open.join(', ')}), or "default" for the default session`, { open });
};
// The caller may be another tester than the one on the default session, so its refusal is no error of that session.
const unscoped = (message, evidence) => Object.assign(new lib.SfUiError('BAD_ARGS', message, evidence), { unscoped: true });
const need = () => {
  if (!state.s) throw state.id === 'default' ? new lib.SfUiError('NO_SESSION', 'call sf_start first') : noSession(state.id);
  // A person closed the headed window, or Chrome died: the session is gone, not an unexpected error. macOS keeps a
  // headed Chrome running after its last window closes, so the page is closed while the browser stays connected.
  if (state.s.browser?.isConnected?.() === false || lib.window.front(state.s)?.isClosed?.()) {
    const id = state.id;
    // Only the entry this call started on: a restart on the same id must not lose its new browser to a stale call.
    if (sessions.get(id) === current.getStore().entry) close(id).catch((e) => console.error(`sf-tester: closing session ${id} failed: ${e?.message || e}`)); // the ledger stays for sf_end
    throw new lib.SfUiError('NO_SESSION', `the browser of session ${id} was closed (a person closing the window?); sf_start opens a new one`, { session: id });
  }
  return state.s;
};

// No result carries an access token: a frontdoor sid= (Playwright's call log has it), any session id by its shape
// (org Id, !, secret), or the session's own token. Run before any cut, so a cut cannot leave a prefix of one.
const SESSION_ID = /00D[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?(?:!|%(?:25)*21)[\w.]+/g; // the ! can be URL-encoded, more than once
// Nor a password a page wrote as its box's value attribute, which Playwright's errors quote: <input type="password" value="...
// A box that shows its text now has the mark that act gave it.
// It ends where the next attribute or the tag does, as it can hold a quote; the quotes are escaped in JSON.
// A bare > and then a < before any quote is source text, where the next value is another element's.
const INPUT_TAG = /<input\b(?:(?!<input\b).)*?(?:"|…| [\w:-]+)\/>/g;
const VALUE = /^((?:(?!"(?: [\w:-]+)*>[^"]*<).)*? value=\\*")(.*?)(?=\\*"(?: [\w:-]+)*(?: [\w:-]+=\\*"|\/>)|…\/>)/;
const unvalued = (tag) => (/ (?:type=\\*"password\\*"|data-sf-ui-password=)/i.test(tag) ? tag.replace(VALUE, (_, at, v) => at + (v && lib.act.SECRET)) : tag);
const redact = (text) => {
  const out = text.replace(/sid=[^&"\s\\]+/g, 'sid=<redacted>').replace(SESSION_ID, '<redacted>').replace(INPUT_TAG, unvalued);
  return [state.s?.accessToken, state.token].filter(Boolean).reduce((o, tok) => o.split(tok).join('<redacted>'), out);
};

const sessionInput = z.string().min(1).optional().describe('the id sf_start returned; leave out for the default session, only while no other is open');
const appLabelInput = z.string().min(1).optional().describe('with app as a developer name, the app label the brief quotes: a saved route names it, so its replay fails on a rename');
const catalogueInput = z.string().min(1).optional().describe('absolute path of a route catalogue (.json) to use instead of the session\'s, such as a ticket\'s own after sf_end');

// Each tool's handler and argument schema by name, so sf_run_route can run tools as steps of one call.
const handlers = new Map();

// A result's image rides beside its JSON as MCP image content, so nothing is written to disk for it.
const IMAGE = Symbol('image');
const SECRET = Symbol('secret'); // on the result of a fill in a password box
const SALT = randomBytes(16); // two passwords of a run are told apart by a hash that no other run can compare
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
// A value named in a message, on its one line: the evidence carries more of it.
const short = (text) => { const all = redact(text); const kept = lib.fit.head(all, 300); return kept.length < all.length ? `${kept}…` : all; };
// Holds a click timeout's call log with one blocker (1,625 characters). It keeps the head, so a log whose blocker keeps
// changing can still lose its last line.
const ERROR_CHARS = 2000;
// A raw Playwright TimeoutError (a locator, goto or waitForFunction that ran out) is not sf_wait's own coded TIMEOUT.
const codeOf = (e) => e instanceof lib.SfUiError ? e.code : e.name === 'TimeoutError' ? 'LOCATOR_TIMEOUT' : 'UNEXPECTED';
// A step that succeeded joins its session's steps, so a scenario that passes can be saved as a route. A call the client
// cancelled, one that outlived its scenario's reset, or one on a session with no plan (a CLI replay) adds nothing.
const isEntry = (x) => opensPage(x) || (PAGE_OPENERS.includes(x.tool) && !!x.args.recordId && x.args.via !== 'api');
// A step given the record the page shows reuses that page; a look (sf_whoami) or an API-only assert never does.
const reuses = (name, args, url) => !!url && lib.nav.isId(args.recordId) && args.via !== 'api' && !LOOKS.includes(name) && lib.nav.showsRecord(url, args.recordId);
// The username an alias or username names, lower case as Salesforce compares them; undefined when the alias cannot be read.
const usernameOf = async (org) => (await lib.session.aliasUsername(org).catch(() => undefined))?.toLowerCase();
// Whether org names the org a start resolved to user; an alias that cannot be read never does.
const sameOrg = async (org, user) => !!user && (await usernameOf(org)) === user;
// A step's args as a route stores them: no session, and a verify without org, since a route runs it on the route session's.
const stored = (name, { session, ...own }) => (name === 'sf_verify_checks' ? (({ org, ...rest }) => rest)(own) : own);
// One call of sf_apex by its place: a second look at a list, and a replay's calls can finish in another number and order.
const byPlace = (name, args) => name === 'sf_apex' && args?.call !== undefined;
// A wait that ran out and then passed when sent again gave the page both waits, and the time between. The saved step waits as
// long, up to WAIT_MAX_MS, and ends as soon as the text shows. An act on the page in between starts the count again.
const WAIT_MAX_MS = 120_000;
const waitKey = ({ timeoutMs, session, ...own }) => JSON.stringify(Object.entries(own).sort());
// The same check with stays, once its text left: no longer wait puts that right. A pass with lwcNth also answers for a try with none (null).
const leftKey = (args, lwcNth = args.lwcNth) => `left ${JSON.stringify([checks.waited(args), lwcNth])}`;
const LIST_EDITS = ['edit', 'massEdit', 'changeOwner', 'move']; // the sf_list actions that save a change to a record
const captured = (name, run) => async (args, extra = {}) => {
  const led = ledgers.get(state.id);
  if (led && arms(name, args)) led.waits.clear();
  // Who the step runs as, for the scenario's end; a tool that drives no page runs as nobody.
  if (led && state.s && !NO_PAGE.includes(name)) led.ranAs.add(state.s.loggedInAs ?? state.s.tokenUserId);
  const began = Date.now();
  const steps = led?.kinds.size && led.steps;
  const user = led?.user;
  const gen = led?.gen; // a scenario end, or a start that drops the check, moves it while the call runs
  let out, untold;
  // A step that acts on the page and fails may have moved it: the page left is not known until an entry.
  try { out = await run(args, extra); } catch (e) {
    const key = led && name === 'sf_wait' && args.timeoutMs !== 0 && ['TIMEOUT', 'TEXT_COVERED', 'NO_DIALOG'].includes(e.code) && waitKey(args); // 0 checks once: no wait
    if (key && !led.waits.has(key)) led.waits.set(key, began);
    if (led && name === 'sf_wait' && e.code === 'TEXT_LEFT') led.waits.set(leftKey(args), began);
    if (name === 'sf_press' && e.code === checks.CANNOT_TELL && !e.evidence.focusLost) untold = e; // the control has the focus, and takes the next key: still a step
    else {
      if (led && arms(name, args)) Object.assign(led, { lastEntry: undefined, lost: true });
      throw e;
    }
  }
  if (led && out?.[SECRET]) (led.boxes ??= new Set()).add(args.name); // in a scenario or not: sf_save_route reads it
  // The project a red's explain scans: the one this session's last verify read.
  if (led && name === 'sf_verify_checks') led.verifyAt = { project: args.project, checksFile: args.checksFile };
  // A verify verdict that is not green is an answer, not a step: a route replaying it would fail every time. A call with
  // since checked only what a moving git diff picked, so a replay of the whole file is not what went green: not kept.
  const green = name === 'sf_verify_checks' && out?.verdict === 'green' && args.since === undefined;
  // The last green whole-file verify made outside any scenario leads every route the session saves, plan or none, until
  // the session closes or an sf_start that is not a live restart on the same org drops it.
  if (green && led && args.only === undefined && !extra.signal?.aborted && await sameOrg(args.org, user) && led.gen === gen && !led.open) led.verify = { tool: name, args: stored(name, args) };
  const recorded = steps && led.steps === steps && !extra.signal?.aborted && (name !== 'sf_verify_checks' || green) && !byPlace(name, args)
    && !(readsRecords(name, args) && !args.expect) // step 8's list of the run's records, read before the last scenario ends, is no step of it
    && !(name === 'sf_prototype' && args.action === 'read'); // it touches no page, and a compare draws the file when this run has not
  // A new page: a look at the last one is not one an expect copies. One not recorded (cancelled, or past its scenario) is not a known page.
  if (led && isEntry({ tool: name, args })) Object.assign(led, { readings: [], names: new Set() }, recorded ? { lost: false } : { lastEntry: undefined, lost: true });
  // Back to a page no entry of this run may name, unless it closed a window: the page under it is as it was.
  const back = name === 'sf_go' && args.to === 'back';
  if (led && name === 'sf_go' && MOVES.includes(args.to)) Object.assign(led, { readings: [], names: new Set() }, back && !out.closed && { lastEntry: undefined, lost: true });
  if (recorded) {
    const own = stored(name, args);
    if (untold) delete own.focusShows; // a replay could not tell it either
    const since = name === 'sf_wait' ? led.waits.get(waitKey(args)) : undefined;
    if (since !== undefined) { const ms = args.timeoutMs ?? lib.act.WAIT_MS; own.timeoutMs = Math.max(ms, Math.min(WAIT_MAX_MS, began - since + ms)); led.waits.delete(waitKey(args)); }
    // A wait for the first of several keeps the one condition that held, with its toast's type: "success or error" must not replay green on the error.
    if (name === 'sf_wait' && out?.matched) { const { index, type, ...cond } = out.matched; own.any = [{ ...cond, ...(lib.act.TOAST_TYPES.includes(type) && { type }) }]; }
    // An error, or one of several results, may not be the right one: the end save leaves that route to a person. Not a success toast: its type is kept above.
    // Nor may a text that left before it stayed: a replay runs only the wait that passed, and can meet that moment.
    const met = name === 'sf_wait' && out?.matched;
    const doubt = met && (met.type === 'error' ? 'matched an error toast' : args.any.length > 1 && met.type !== 'success' && `waited for any of ${args.any.length} conditions and matched no success toast`)
      || (name === 'sf_wait' && [leftKey(args), leftKey(args, null)].some((k) => led.waits.has(k)) && 'with stays passed only after its text left on an earlier try');
    // The records a list edit saved, which the end save compares with the ones the route made.
    const edited = name === 'sf_list' && LIST_EDITS.includes(args.action) && (out?.recordIds ?? [out?.recordId]);
    // A save that sf_run_route would fail (assertSaved): the end save leaves it out or keeps the route for a person.
    const refused = name === 'sf_save' && (out?.unchanged ? 'changed nothing' : { blocked: 'was blocked', conflict: 'met a conflict', duplicate: DUPLICATE }[out?.outcome]);
    // A later step that uses the id is saved as a reference into the result as sf_run_route sees it: an answer with its own at is boxed.
    const shown = wrap(out);
    const [idAt, recordId] = name === 'sf_go' ? [] // it shows a record and makes none
      : typeof shown.recordId === 'string' ? ['recordId', shown.recordId]
      : typeof shown.result?.recordId === 'string' ? ['result.recordId', shown.result.recordId] : [];
    // A layout check, or an sf_press with to, depends on the size live now, so the step keeps it for the route to set before the check.
    const viewport = checks.sized(name, args) && state.s ? { ...lib.session.viewportOf(state.s) } : undefined;
    // needs: the page back goes to, or the window it closes, which the route must have opened.
    // What it typed in a password box is never kept: the saved step has a placeholder with no value.
    const secret = out?.[SECRET] && `password_${own.name.replace(/\W+/g, '_')}`;
    if (secret) own.value = `{{${secret}}}`;
    led.steps.push({ tool: name, args: own, ...(secret && { secret, box: own.name, typed: createHash('sha256').update(SALT).update(args.value).digest('hex') }), url: state.s?.page?.url?.(), ...(back && { needs: out.closed ?? out.url }), ...(idAt && { recordId, idAt }), ...(viewport && { viewport }), ...(led.copies.has(args) && { weak: true }), ...(doubt && { doubt }), ...(edited && { edited }), ...(refused && { refused }) });
  }
  if (untold) throw untold;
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
// The one read a spent session may still make: the run's records, which step 8 of the agent reads before the session closes.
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
// A tested route is owned by the title its task equals. The other positive titles of a requirement in this run: of the
// newest plan, and started. One planned earlier and never started is no scenario of the run.
const otherTitles = (led, title, want) => new Set([...(led.planned ?? []), ...(led.begun ?? [])]
  .filter((t) => led.kinds.get(t) !== 'negative' && checks.words(led.plan?.[t]?.requirement) === want)
  .map((t) => checks.words(t)).filter((t) => t !== checks.words(title)));
// A replay, or a route saved promoted, frees the scenario's title and its requirement for the rest of the run.
function lift(led, title, requirement) {
  led.lifted ??= { titles: new Set(), requirements: new Set() };
  led.lifted.titles.add(checks.words(title));
  led.lifted.requirements.add(checks.words(requirement));
}
function routesFor(led, title) {
  const want = checks.words(led.plan?.[title]?.requirement);
  // Positive scenarios only (an unplanned one is judged positive).
  if (!want || led.kinds.get(title) === 'negative') return undefined;
  let entries;
  try { entries = lib.combinations.list({ file: catalogueOf() }); } catch { return undefined; } // no readable catalogue: nothing to replay
  // No catalogue of its own (the bundled routes only): no saved values to show.
  const saved = (() => { try { return lib.combinations.own(catalogueOf()).placeholders ?? {}; } catch (e) { if (e?.code !== 'NO_CATALOGUE') throw e; return {}; } })();
  const apps = [led.app, state.s?.app?.developerName];
  const found = entries.filter((c) => c.status !== 'candidate' && checks.words(c.requirement) === want && (!c.app || led.noApp || apps.includes(c.app)));
  const own = found.filter((c) => checks.words(c.task) === checks.words(title));
  const others = otherTitles(led, title, want);
  // Its own routes until its title is lifted; with none, those no other title owns until the requirement is.
  const free = own.length ? led.lifted?.titles.has(checks.words(title)) : led.lifted?.requirements.has(want);
  const routes = (free ? [] : own.length ? own : found.filter((c) => !others.has(checks.words(c.task))))
    .map(({ id, task, route, validity }) => {
      const placeholders = [...new Set([...JSON.stringify(route).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))];
      // The value each placeholder was saved with (Dave, 2026-12-06: it defaults to the saved record), so the tester can fill it.
      const values = Object.fromEntries(placeholders.filter((n) => saved[n]?.value !== undefined).map((n) => [n, saved[n].value]));
      return { id, task, placeholders, ...(Object.keys(values).length && { values }), call: { tool: 'sf_run_route', args: { id, steps: route, ...(validity && { validity }) } } };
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
// What a retried start still waits on: the routes due, less those another title of the run owns.
function stillDue(led) {
  const due = led.routeFirst;
  const others = due && otherTitles(led, due.scenario, due.requirement);
  const routes = due?.routes.filter((r) => !others.has(checks.words(r.task))) ?? [];
  return routes.length ? { ...due, routes } : undefined;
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
// The results whose size the org, the page or the catalogue decides, cut as the model is shown them, after a redact: a cut
// must not leave a prefix of a token. A route's last result is shown as its last step's tool shows it.
const redacted = (v) => JSON.parse(redact(JSON.stringify(v)));
const SHOWN = {
  sf_api: lib.fit.answer,
  sf_apex: (out, { call } = {}) => (out.calls ? lib.fit.calls(out, call !== undefined) : out),
  sf_combinations: (out, { component } = {}) => (out.combinations ? lib.combinations.afford(out, component) : out),
  sf_scenario: lib.fit.checked,
  sf_end: lib.fit.checked,
};
const shown = (name, args, out) => (name === 'sf_run_route' ? { ...out, last: shown(args.steps.at(-1).tool, args.steps.at(-1).args, out.last) } : SHOWN[name] ? SHOWN[name](redacted(out), args) : out);
// A failed expect on a large value carries that value: cut the same way, in a route's failed step too.
const shownEvidence = (name, ev) => (name === 'sf_run_route' && ev?.evidence ? { ...ev, evidence: shownEvidence(ev.tool, ev.evidence) } : name === 'sf_api' && ev ? lib.fit.evidence(redacted(ev)) : ev);
const DENSITY_MS = 1_000;
const densityFrom = (s, opens) => lib.session.densityFrom(s, (page) => lib.wait.within(lib.session.density(page), DENSITY_MS, 'busy'), opens);
// Who a check runs as, the size of the page it read, and a promise of the density it was drawn at. A wait that ran out on the first page and passed
// in a popup is one check, so it has the first page's size, unless sf_viewport resized that popup: popup then keeps it apart at any size.
const ranAs = (name) => (args) => {
  const { s } = state;
  if (!s) return undefined;
  const user = name === 'sf_api' && args.as === 'admin' ? s.tokenUserId : s.loggedInAs ?? s.tokenUserId; // an admin read is the alias owner's
  const reads = name !== 'sf_api' && args.via !== 'api';
  const drawn = reads && !checks.LAYOUT.includes(name) && densityFrom(s, isEntry({ tool: name, args })); // a layout reading names its own (atDensity)
  return () => {
    const popup = name === 'sf_wait' && lib.window.ownSize.has(s.page);
    return { ...(user && { user: lib.validity.id15(user) }), ...(reads && { viewport: { ...lib.session.viewportOf(s, { front: popup || name !== 'sf_wait' }), ...(popup && { popup }) } }), ...(drawn && { density: drawn() }) };
  };
};
const [GONE, STAYS] = [lib.act.GONE_MS, lib.act.STAYS_MS].map((ms) => `${ms / 1_000} s`); // as the tool texts say them
function tool(name, description, shape, handler) {
  const run = async (args, extra) => {
    if (state.s) lib.window.front(state.s); // sf_scenario end reads the page too
    const beside = ![...NO_PAGE, 'sf_end'].includes(name) && state.s?.windows ? state.s : null;
    // The waits for a window count inside a timeoutMs the call gives.
    const end = Date.now() + (args.timeoutMs ?? Infinity);
    const settle = () => lib.window.settle(beside, { timeout: Math.min(end - Date.now(), lib.window.LOAD_MS) });
    // A window that opened since the last call; sf_wait is about the page as it was, and looks in the window too.
    if (beside && name !== 'sf_wait') await settle();
    if (beside && name !== 'sf_wait' && args.timeoutMs) args = { ...args, timeoutMs: Math.max(0, end - Date.now()) };
    if (arms(name, args) && state.s?.page?.context) await lib.act.armToasts(state.s.page);
    if (!beside) return handler(args, extra);
    const seen = async () => { await settle(); return lib.window.take(beside); };
    const { page } = beside;
    try {
      const out = await handler(args, extra).catch(async (e) => {
        if (e.code === 'NOT_FOUND' && !args.recordId) await settle();
        if (beside.page === page || page.isClosed() || e.code !== 'NOT_FOUND') throw e;
        return handler(args, extra); // the target was in a window that opened during the call
      });
      const more = await seen();
      return Object.keys(more).length ? { ...wrap(out), ...more } : out;
    } catch (err) {
      // Closed under the tool: one that a tool closed itself is off the list already. A click or a key that was sent throws no such error.
      const gone = page.isClosed() && beside.windows.includes(page) && /has been closed/.test(err.message) && !(err instanceof lib.SfUiError);
      const more = await seen();
      const next = ARMS.includes(name) && !['sf_click', 'sf_press'].includes(name) ? 'look at what it did before you do it again' : 'do it again if it must be done';
      const e = gone && !beside.page.isClosed() ? new lib.SfUiError('WINDOW_CLOSED', `the window closed before ${name} was done in it: ${next}`, { ...err.evidence, url: page.url() }) : err;
      if (Object.keys(more).length) e.evidence = { ...e.evidence, ...more };
      throw e;
    }
  };
  // The checking tools (checks.FAIL) are recorded here, once, so the MCP call and a route step both leave their check.
  const checking = name in checks.FAIL ? checks.recorded(ledgers, () => state.id, name, run, ranAs(name)) : run;
  const recording = NOT_CAPTURED.includes(name) ? checking : captured(name, checking);
  handlers.set(name, { run: recording, schema: z.object(shape).strict() });
  // Strict, as a route step is: an argument the tool does not have (a role on sf_wait) would be dropped, and a weaker check would pass.
  server.registerTool(name, { description, inputSchema: z.object({ session: sessionInput, ...shape }).strict() }, (args = {}, extra = {}) => {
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
        refuseUnscoped(name); // first, so a refused call is not charged to the default session
        routeFirst(led, name, args);
        charge(led, name, args);
        const out = wrap(await recording(args, extra));
        // A tool that reached a component says how: from the FlexiPage, or inside another component.
        const text = { type: 'text', text: redact(JSON.stringify({ ...shown(name, args, out), ...(state.foundBy && { foundBy: state.foundBy }), at: at(out[lib.AT]) })) };
        return { content: out[IMAGE] ? [text, { type: 'image', data: out[IMAGE], mimeType: 'image/png' }] : [text] };
      } catch (e) {
        // A Playwright wait that ran out is still a LOCATOR_TIMEOUT the agent can act on, so it gets the code and the page.
        const message = redact(String(e.message || e)).slice(0, ERROR_CHARS);
        // A save that did not hold is no check, so explain keeps it apart; a route's failed step is the one it threw.
        const failed = e.code === 'ROUTE_STEP_FAILED' ? e.evidence : e;
        if (led?.open && UNHELD.includes(failed?.code) && failed.evidence?.values) led.missed?.push({ tool: 'sf_save', code: failed.code, evidence: failed.evidence });
        if (led && !extra.signal?.aborted && !e.unscoped && !['BUDGET_SPENT', 'ROUTE_FIRST'].includes(e.code)) checks.noteError(led, { tool: name, code: e.code === 'ROUTE_STEP_FAILED' ? e.evidence.code : codeOf(e), message: message.slice(0, 200) });
        const body = e instanceof lib.SfUiError ? { code: e.code, message: e.message, evidence: shownEvidence(name, e.evidence) }
          : { code: codeOf(e), message, ...(e.name === 'TimeoutError' && { evidence: { url: state.s ? state.s.page.url() : undefined, ...e.evidence } }), ...(e.name !== 'TimeoutError' && e.evidence && { evidence: e.evidence }) };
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
  ({ reason, ...app }) => (app.id ? { app, ...(reason && { appReason: reason }) } : { app: null, appReason: reason || 'the page shows no Lightning app' }),
  (e) => ({ app: null, appReason: String(e.message || e).slice(0, 300) }));

// A dialog that opens with the page hides its main from assistive tech, so main finds nothing: read then as sf_page_snapshot reads.
const pageSnapshot = async (main) => snapshot((await main.count()) ? main : await lib.act.mainOf(state.s.page));
const snapshot = async (locator, max = 6000) => lib.act.marked(locator, lib.act.cut(await lib.act.ariaOf(locator), max));

tool('sf_improvements', 'For maintainers: known gaps and workarounds in the sf-tester tools, most seen first, from earlier testing; optionally one area. Fixed ones only with all; skipped counts log lines that did not parse, when any. Needs no session.',
  { area: z.string().optional(), all: z.boolean().optional().describe('include entries already marked fixed') },
  async ({ area, all }) => { const l = lib.improvements.list({ area, all }); return { improvements: l, ...(l.skipped && { skipped: l.skipped }) }; });

tool('sf_combinations', 'Checked routes for UI combinations (a base component in a container: record page tab, sidebar, LightningModal, screen flow...), from the catalogue your session\'s sf_start names, else SF_TESTER_COMBINATIONS, else the sf-tester fixture org\'s. With no filter it gives an index: each component with what its route does and the containers it is tested in, and candidates, which nobody has promoted to tested yet. An id is component@container (slider@record-tab): pass it as component for its route. Fill the route\'s {{name}} placeholders and run it with sf_run_route, with its id and its validity if it has one; when that names a persona, first log in as a user who matches. An sf_verify_checks step\'s checksFile or project, stored relative to the catalogue\'s folder, comes absolute. Needs no open browser.',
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
  checks: z.array(z.object({}).passthrough()).min(1).optional().describe('the checks themselves; needs project'),
  project: z.string().min(1).optional().describe('with checks: absolute path of the folder that holds sfdx-project.json'),
  since: z.string().min(1).optional().describe('a git ref: run only the checks that cover what changed since it, and validate the changed rules, fields and classes. An object grants check of a persona with no permission set covers profiles/P. A check that covers a changed profile, restriction rule or, for grants, muting set is an ERROR until it is deployed'),
  only: z.array(z.string().min(1)).min(1).optional().describe('ids of the checks to run'),
  items: z.array(z.string().min(1)).min(1).optional().describe('sf_map_feature\'s items, with no since: one no check covers comes back UNCOVERED'),
};
tool('sf_verify_checks', 'Check a persona\'s access before the UI, with no browser: what it can read, edit, save, run or see. Give checksFile, or checks you write with project. A check is { id (no slash), kind, requirement, persona: { profile, permissionSets: [] }, covers?: [items] } plus, beside these, the keys of its kind:\n- grants, can it read, create, edit or delete an object or field, or does it hold a permission: { object, field?, expect: { read?, create?, edit?, delete? } } (a field asks read or edit), or { permission, expect: { held } } (a custom or user permission)\n- recordAccess, can it reach one record: { object, match: { field: value } finding exactly one record, expect: { read?, edit?, delete?, transfer?, share? }, timeoutMs? (to 120000, for sharing an async job writes; an expected false takes all of it) }, read for a real user with exactly the persona\'s profile and sets\n- record, does a save go through: { object, cases: [{ name, fields: {}, expect: { saves, error } }] }, one that saves and one that does not, with its error text\n- apex, what a call returns: { act: Apex ending in return, which reads a case\'s input as the map input, cases: [{ name, input?: {}, expect: { returns } or { throws } }] }, one of each\n- flow, what a flow does: { flow, object when a case uses record, cases: two or more [{ name, input?: {}, record?: {}, expect: { returns?, record? } or { throws } }] }, or no cases for a flow in the project that verify hands off (screen, scheduled, platform event, update or delete only, or with a scheduled or asynchronous path or a Wait)\n- flowAccess, can it run a screen flow, with the grants the flow\'s data elements need: { flow, expect: { run } }\n- classAccess, can it call an Apex class: { class, or covers naming an lwc bundle, expect: { access } }\n- pageRequired, is a field required on the layout or page: { object, field, recordType?, app?, flexiPage? with app, expect: { required } }\n- componentVisible, does it see a component, action or field on a page: { object, flexiPage, app, component or field, action?, recordType?, cases: [{ name, record?, user?, customPermissions?, expect: { visible } }] }, one shown, and one hidden when a visibility rule applies\ncomponentVisible, and pageRequired with flexiPage, need recordType when the object has active record types; pageRequired on a layout takes one only when the profile\'s layouts are assigned by record type, so leave it out there until an ERROR asks for it. covers names the project items a check answers for. record needs one, the field or rule it tests (objects/Account/fields/X__c, objects/Account/validationRules/R), and so do apex (classes/C) and a classAccess with no class (lwc/b). With since, items or a check file every kind does: grants permissionsets/S, its field or customPermissions/P; recordAccess sharingRules/Account, objects/Account/Account or restrictionRules/R; pageRequired and componentVisible objects/Account/recordTypes/T; each kind that takes permissionsets/S (grants, classAccess, flowAccess, pageRequired, componentVisible) also the persona\'s permissionsetgroups/G, mutingpermissionsets/M or profiles/P, by its file name; flow and flowAccess flows/F; pageRequired layouts/Account-Account Layout; componentVisible flexipages/P.\nReturns verdict, lines and problems; note when no scenario counts the answer, as in a call without your session. green: at least one PASS, and no FAIL, ERROR or UNCOVERED; a NEEDS BROWSER, NOT RUN or not checkable yet: line in a green is still unanswered. nothing checked (no check passed or failed) and not run (the checks could not start, and problems says why) are no pass. A line is PASS, FAIL, ERROR (no answer; it says what to fix), NEEDS BROWSER (only the page decides; it says why, and for recordAccess what to check first), NOT RUN (a covered item whose checks did not run), not checkable yet: (changed items left unchecked, such as a trigger) or UNCOVERED (a changed item no check covers). A PASS or FAIL ends [verified], the platform answered, or [predicted], worked out from a branch file or metadata: report that PASS as predicted, never as verified. After not checked: a PASS line lists what it does not show; a grants PASS is no proof that a save succeeds.\nrecord, apex, flow and object or field grants checks run in a check-only validate, so nothing stays in the org. A grants one uses the project\'s file of each permission set its persona names, not the org\'s (with since, only a changed one). recordAccess reads the org, and only since or items compares a sharing rule or sharing model that a check covers with it. Needs no session.',
  { org: z.string().min(1).describe('sf CLI alias or username of an admin; a route step leaves it out'), ...verifyShape },
  async (args, extra) => {
    // A call with no session beside a named one is no scenario's: its own session is not known.
    const led = state.scoped || !openNamed().length ? ledgers.get(state.id) : undefined;
    const user = led?.user;
    let rows = [];
    const out = await require('./access').run(args, { signal: extra.signal, rows: (r) => { rows = r; } });
    // Nothing to keep: no answer (an ERROR is none), half a run the caller stopped, or no fail now or before.
    if (!rows.some((r) => ['pass', 'fail', 'handoff'].includes(r.status)) || extra.signal?.aborted || (user && !led.access?.length && !rows.some((r) => r.status === 'fail'))) return out;
    if (!user || !await sameOrg(args.org, user) || led.user !== user) return { ...out, note: 'no scenario counts this answer: call again with your session, after sf_start, and the org alias it was started with' };
    checks.noteAccess(led, rows);
    return out;
  });

tool('sf_preflight', 'Before sf_start, whether each user the brief names is ready, with no browser. Returns { users: [{ user, persona, items }], setup }: persona is the user\'s profile and assigned permission sets and groups; each item is ok, missing (with its setup step) or unknown (not answered: detail says why); setup is every missing item, one line each for a developer.\nItems: loginAs, that the alias\'s owner can become the user (the org setting, and the user active and not frozen; grant: unknown means that the user\'s own login-access grant was not read); app; each of objects, that the user can read it; each of records, by a recordAccess check; each of components, by a componentVisible check with one shown case. An app or component answer is predicted from metadata (the user\'s own app list can differ for a standard app), not seen on the page.\nReads only, through the API as the alias\'s user, which must be an admin. Needs no session.',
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

tool('sf_record_improvement', 'Record something the sf-tester tools could not do, or did only by a workaround, so the tools improve. A repeat counts up. A new entry returns sameArea, the area\'s other open gaps (dropped: how many more): if one matches, repeat the call with sameAs to fold. Needs no session; pass yours so sf_end counts it.',
  {
    area: z.string().describe('the tool area or page part: form, lookup, navigation, modal, upload, actions, flow, search, a component name'),
    kind: z.enum(['missing', 'broken', 'workaround', 'flaky']),
    what: z.string().describe('one sentence: what a user can do that the tools could not'),
    sameAs: z.string().optional().describe('matching sameArea line; keep what as is'),
    tried: z.string().optional().describe('the tool calls tried'),
    evidence: z.string().optional().describe('error code, message, snapshot excerpt'),
    suggestion: z.string().optional().describe('the tool or option that would have done it'),
  },
  async (entry) => {
    const led = ledgers.get(state.id);
    const out = lib.improvements.record(entry, { session: led }); // with no ledger, the one session such calls share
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
// base, or base with the route's hash, and then a number, until it fits.
const freeName = (base, hash, fits) => { let name = base; for (let k = 1; !fits(name); k += 1) name = k === 1 ? `${base}_${hash}` : `${base}_${hash}_${k}`; return name; };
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
    const name = freeName(base, hash, fits);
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
// A blocked save that a later save of the same form put right is no step of the route, since a replay fails on it: that save
// says so (curedBlock). Only when a value was set between them, over steps that need no block on the page.
const SETS = ['sf_set_fields', 'sf_fill'];
const withoutBlocked = (steps) => steps.reduceRight((out, x) => {
  const at = out.findIndex((y) => ![...SETS, ...LOOKS].includes(y.tool));
  const next = out[at];
  if (x.refused !== 'was blocked' || next?.tool !== 'sf_save' || (next.refused && !savedPast(out, at)) || !out.slice(0, at).some((y) => SETS.includes(y.tool))) return [x, ...out];
  return out.with(at, { ...next, curedBlock: true });
}, []);
// A duplicate alert that the next step saves past, as a user does: no refusal, and a replay takes it (assertSaved).
const DUPLICATE = 'met a duplicate alert';
const savedPast = (steps, i) => steps[i].refused === DUPLICATE && steps[i + 1]?.tool === 'sf_save';
// The last click on a density before the first Refresh Now that saves one; -1 with none. An earlier one can be a page's own button,
// and a later switch is the put-back. A {{placeholder}} in a label can hold a density, so it counts as one.
const densitySwitch = (steps) => {
  const label = (x) => (x.tool === 'sf_click' && (x.args?.text || x.args?.name)) || ''; // sf_click reads text first
  const density = (x) => Object.values(lib.session.DENSITY).includes(label(x)) || label(x).includes('{{');
  const saved = steps.findIndex((x, i) => label(x) === checks.SAVES_DENSITY && steps.slice(0, i).some(density));
  return steps.slice(0, Math.max(saved, 0)).findLastIndex(density);
};
const SWITCHES = 'switches the display density, a setting saved on the user: a replay that stops before the route puts it back leaves it switched, and the next replay cannot click the density that is already on';
const MAY_FAIL = 'kept a candidate, as a replay may fail or prove nothing: ';
// Why a replay of a passing route may fail or prove nothing, one reason a step: the end save keeps such a route for a person.
// ponytail: only sf_create_record makes a record here; one a button or a flow made reads as not made, which keeps a draft.
function doubtsOf(steps) {
  const made = new Set();
  let form;
  const switched = densitySwitch(steps);
  return steps.flatMap(({ tool, recordId, doubt, edited, refused, curedBlock, secret }, i) => {
    if (i === switched) return [`step ${i} ${tool} ${SWITCHES}`];
    if (['sf_create_record', 'sf_edit_record', 'sf_edit_inline'].includes(tool)) form = tool;
    if (doubt) return [`step ${i} ${tool} ${doubt}`];
    if (secret) return [`step ${i} ${tool} typed a password, which is not kept: a replay needs a value for {{${secret}}}`];
    if (refused && !savedPast(steps, i)) return [`step ${i} ${tool} ${refused}, and a replay fails on such a save`];
    // The block can be what the scenario proves, so a person decides if the route still tests its requirement.
    const cured = curedBlock ? [`step ${i} ${tool} put right a blocked save that is left out, so the route does not test that block`] : [];
    if (tool === 'sf_save' && recordId && form === 'sf_create_record') { made.add(recordId.slice(0, 15)); return cured; }
    const ids = edited || (tool === 'sf_save' && recordId ? [recordId] : []);
    return ids.every((id) => made.has(String(id).slice(0, 15))) ? cured : [...cured, `step ${i} ${tool} edits a record that no sf_create_record of the route made, so a replay may find the new value already there: read the route, and unless it makes that record itself, give it one of its own (create and perRoute) before you promote it`];
  });
}
async function saveRun(led, title, steps, weak, from) {
  const no = (reason, more) => ({ saved: false, reason, ...more });
  // replay runs only tested routes: a route kept as a candidate runs once it is promoted.
  const sq = (text) => `'${text.replace(/'/g, `'\\''`)}'`; // single-quoted for a shell, an apostrophe closed and escaped
  const replay = (id, file) => `node ${sq(join(__dirname, 'cli.js'))} replay --catalogue ${sq(file)} --org ${sq(led.org)} --only '^${id}$'`;
  try {
    if (led.saveRoutes === false) return no('SAVE_ROUTES_OFF'); // sf_start's saveRoutes, off by default on production
    const checked = (list) => list.some((x) => checks.checking(x.tool, x.args) && checks.proves(x.tool, x.tool === 'sf_wait' ? x.args.any?.[0] ?? x.args : x.args.expect, x.weak));
    // A negative scenario's step that fails on purpose is never captured, so its route would pass what it should refuse.
    if (led.kinds.get(title) === 'negative') return no('NEGATIVE');
    if (!steps.length) return no('NO_STEPS');
    steps = withoutBlocked(steps);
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
    const moves = (x) => isEntry(x) && (opensPage(x) || String(x.args.recordId).slice(0, 15) !== kept);
    if (from && rest[0] && !isEntry(rest[0]) && !rest.some(moves)) rest.unshift({ ...from, weak: true });
    if (rest.some((x, i) => x.needs && !rest.slice(0, i).some((y) => y.url && lib.nav.samePage(y.url, x.needs)))) return no('NO_ENTRY', { message: 'sf_go back went to a page, or closed a window, that no step before it in this scenario opened: open that page in the scenario first' });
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
      return keyed(args);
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
    // A layout check, or an sf_press with to, depends on the page size: unless a step of the route sets the viewport before it, the route sets the size the first check ran at
    // (no browser is read at save time) after its page opens.
    const gauge = rest.findIndex((x) => checks.sized(x.tool, x.args));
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
    // One name for each password of each box, and none the catalogue holds: a value given for one is never typed in another.
    const passwords = new Map(); // name -> its box and password
    steps = steps.map((x, j) => {
      if (!x.secret) return x;
      const mine = JSON.stringify([x.box, x.typed]);
      const secret = freeName(x.secret, hash, (n) => !(n in taken) && (passwords.get(n) ?? mine) === mine);
      passwords.set(secret, mine);
      route[j].args.value = `{{${secret}}}`;
      return { ...x, secret };
    });
    const { route: swappedRoute, entries, swapped, left: literals, needs } = swapLiterals(route, hits, taken, hash);
    for (const { secret, box } of steps) {
      if (!secret || needs.includes(secret)) continue;
      needs.push(secret);
      entries[secret] = { about: `what to type in the password box "${box}"; its value is not kept` };
    }
    // A route with no literal left is promoted as sf_save_route promotes; a persona route, a remap or a doubtful one waits for a person.
    const doubts = doubtsOf(steps);
    const { mode, warning } = promoteMode();
    const promoted = mode === 'auto' && !literals.length && !unread && !validity?.persona && !replaces && !doubts.length;
    const { saved, file } = lib.combinations.save({
      id: `${slug}@scenario`, component: slug, container: 'scenario', interaction: 'as the scenario ran', task: title,
      requirement: led.plan?.[title]?.requirement ?? title, ...(replaces && { replaces }), needs, ...(!led.noApp && { app: led.app ?? state.s?.app?.developerName }), route: swappedRoute, validity, literals,
    }, { file: into, promoted, placeholders: entries });
    // A route promoted now just passed in this run, so it lifts what a replay of it lifts.
    if (promoted) lift(led, title, led.plan?.[title]?.requirement);
    const notes = [literals.length ? `kept a candidate that sf_promote_route refuses: ${lib.combinations.literalMessage(literals)}`
      : unread && 'kept a candidate: a record\'s Name could not be read, so a created Name may be left in a step; check the steps before sf_promote_route',
    doubts.length && `${MAY_FAIL}${doubts.join('; ')}`].filter(Boolean);
    return { saved: true, id: saved.id, file, replay: replay(saved.id, file), promoted, ...(warning && { warning }), ...(swapped.length && { placeholders: swapped }), ...(literals.length ? { literals } : unread && { unread }), ...(notes.length && { note: notes.join('. ') }) };
  } catch (e) {
    const code = e.code ?? 'UNEXPECTED';
    // Only a bug in saving is not an SfUiError: sf_end lists it with the run's tool errors.
    if (!(e instanceof lib.SfUiError)) checks.noteError(led, { tool: 'sf_scenario', code, message: e.message });
    return no(code, { message: e.message, ...(code === 'DUPLICATE_ID' && { id: e.evidence.id, replay: replay(e.evidence.id, e.evidence.file) }) });
  }
}

// What a session's end hands back: sf_end, and the end of a last scenario that closes the session.
async function endOf(id) {
  const { s } = sessions.get(id) ?? {};
  if (s?.windows) await lib.window.settle(s, { timeout: 0 });
  const held = s?.windows ? await lib.window.take(s) : {}; // what no result told yet
  if (sessions.get(id)?.s === s) await close(id); // not the browser of a start that came meanwhile
  if (sessions.has(id)) return held; // started again while the browser quit: the ledger is that run's now
  const led = ledgers.get(id);
  const out = checks.drain(led); // after close, so a check that settled during it is kept; close keeps the ledger
  ledgers.delete(id);
  return { ...out, ...(led?.budget !== undefined && { calls: { used: led.calls, budget: led.budget } }), ...held };
}
// Why a scenario that just ended needs its session still, as what to do next: look again, try again, or save its route by hand.
// Any other reason, an org read that failed too, can pass by hand; a catalogue file that cannot be read or written fails there again.
const UNSAVED_FOR_GOOD = ['NEGATIVE', 'SAVE_ROUTES_OFF', 'NO_CATALOGUE', 'DUPLICATE_ID', 'EISDIR', 'ENOTDIR', 'ENOENT', 'EACCES', 'EPERM', 'EROFS', 'ENOSPC'];
const needsMore = ({ access, overruled, weak, route }, pageFailed) => (overruled ? [pageFailed && 'a failed check overruled the result: the FAIL stands, unless that check was aimed at the wrong thing, then run the scenario again',
  access && 'a failed access check overruled the result: the FAIL stands, unless the check was at fault, then correct it, run it and run the scenario again'].filter(Boolean).join('; ')
  : weak ? 'no check proves the PASS: run the scenario again with a check of what the requirement says'
    : route?.saved === false && !UNSAVED_FOR_GOOD.includes(route.reason) ? `the route was not saved (${route.reason}): save it with sf_save_route after one replay, unless the brief says not to save` : undefined);
tool('sf_scenario', 'Plan, start and end the scenarios that test the requirements: each gets a verdict by code, and a passing one is saved as a route. Send plan before the first step, then start each scenario and end it with result, on the session your checks run on. One call can end one scenario and start the next; the same title as start and end is a FAIL you did not try.\nend returns:\n- verdict, the result to report: on a positive scenario a check whose last record failed makes it FAIL, whatever result says (overruled: true); a negative keeps result, unless access. A retry replaces a record only as the same user and, on the page, at the same viewport and display density, and a weak pass never replaces a fail. unplanned: true means no plan on this session named it, so it was judged as positive\n- checks, what sf_wait, sf_assert_field, sf_list (not its display or mass), sf_prototype compare, and sf_api, sf_measure and sf_on_top with expect, and sf_press with to, compared since start, each with its user and viewport, with the neverSeen, neverSeenSince, coverUnchecked, inBox or maybeUnsaved of an sf_wait. density is the display density of the page it read, when the page says it. weak: true on a PASS means that no check proves it: each is missing, or reads only density, or is marked weak because its expect copied a px number, a style value, a name or a ratio from a reading in this run, or because it could not tell (pass: null, which fails nothing either), or because an sf_wait was met only by an error toast and named no type, or only by a box whose value is possibly not saved, or because timeoutMs cut the look of a gone sf_wait short, or because an sf_prototype gave notCompared\n- access, the [verified] FAIL lines of sf_verify_checks on this scenario\'s requirement for a persona it ran as: they make a PASS a FAIL, a negative scenario\'s too, until the same check (id, kind, requirement, persona, expect) gives a [verified] PASS there. accessWarning, its FAIL lines that decide nothing: [predicted], another persona\'s, or of a check since corrected. personaUnread, why the org did not say who it ran as: every [verified] line then counted\n- explain, on a FAIL that access alone did not make, read after the verdict and never changing it: CAUSE is a likely cause, NOT SEARCHED a source that was not read, NO CAUSE that none was found in the rest. STALE or NOT STALE says if a reload showed the value the record holds\n- route, on a PASS: { saved: true, id, file, replay, promoted, placeholders } or { saved: false, reason }. replay is the command that runs it again: at once when promoted is true, and for a candidate only after sf_promote_route. Each record Id, and the Name of a record made in the run, is swapped for a {{name}} placeholder with its saved value, which a replay on another org must be given; literals lists one that could not be swapped, and unread says that a Name could not be read. Either keeps the route a candidate, as do a persona, a remap and an SF_TESTER_PROMOTE that is not auto. So does a doubt that note names: an edit saved to a record that no sf_create_record of the route made, or a switch of the display density, or an sf_wait met by an error toast, or given several conditions and met by no success toast, or an sf_wait with stays that passed only after a TEXT_LEFT, or an sf_save that was blocked, in conflict or unchanged. A green sf_verify_checks with no since is kept where it ran; the session\'s last one outside a scenario, with no only, leads each route until the session closes or a start that is not a live restart\nReasons: NO_STEPS, no plan was sent before the steps; NEGATIVE, a negative scenario saves none; NO_ENTRY, no step opened the page, or another step came before the one that did (only sf_whoami, sf_object_context, sf_toasts, sf_page_errors, sf_page_snapshot, sf_api and sf_verify_checks may), or sf_go back went to a page that no step opened (message says so); NO_CHECK, only weak checks or checks of density or its switch, or none, came after the page opened; SAVE_ROUTES_OFF, sf_start\'s saveRoutes is off; NO_CATALOGUE, DUPLICATE_ID, BAD_ARGS or another error\'s code, with its message.\nstart may return routeFirst, the tested routes saved under this title, else those of its requirement not saved under another title of this run, each with its sf_run_route call and saved values: replay one, each placeholder filled and no step changed, before any tool that opens or acts on the page (ROUTE_FIRST until then).\nChanges nothing in the org.',
  {
    plan: z.array(z.object({
      title: z.string().min(1).describe('its saved route is found by it: keep it the same from run to run'),
      kind: z.enum(['positive', 'negative']).describe('fixed while the scenario is open'),
      requirement: z.string().min(1).optional().describe('the requirement, word for word from the brief; title is its short label'),
      source: z.enum(['requirement', 'brief', 'org rule']).optional(),
      technique: z.string().min(1).optional().describe('invalid partition, boundary, decision table, state transition, access, or the state a design draws (empty, loading, error)'),
      persona: z.string().min(1).optional().describe('the user it runs as'),
      replaces: z.string().min(1).optional().describe('the id of a route refused as STALE_ROUTE that this scenario finds again, so its Draft names it'),
    })).min(1).optional(),
    start: z.string().min(1).optional().describe('title of the scenario to begin'),
    end: z.string().min(1).optional().describe('title of the scenario to finish'),
    result: z.enum(['PASS', 'FAIL']).optional().describe('with end'),
    reason: z.string().optional().describe('on a FAIL: what the page did instead'),
    close: z.boolean().optional().describe('with end, on the run\'s last scenario: close the session too and return what sf_end does, under closed. closed: false comes with stillOpen, which says why and what is left: do that, then sf_end'),
  },
  async ({ session, close: closing, ...mark }, { signal } = {}) => { // session only leaves mark: the wrapper already made it state.id
    const id = state.id;
    const mine = sessions.get(id);
    if (!known(id)) throw noSession(id);
    if (!mark.plan && !mark.start && !mark.end) throw new lib.SfUiError('BAD_ARGS', 'give plan, start or end', {});
    if (!mark.end !== !mark.result) throw new lib.SfUiError('BAD_ARGS', 'end and result go together', { end: mark.end, result: mark.result });
    if (closing && (!mark.end || (mark.start && mark.start !== mark.end) || mark.plan?.some((p) => p.title !== mark.end))) throw new lib.SfUiError('BAD_ARGS', 'close goes with the end of the last scenario, and plans or starts no other', { end: mark.end, start: mark.start });
    // A one-call start and end ran no steps, so it can only be a FAIL without trying, never a PASS.
    // The refusal applies nothing, so a plan sent with it must be sent again.
    if (mark.end && mark.end === mark.start && mark.result === 'PASS') throw new lib.SfUiError('BAD_ARGS', `a PASS needs its own steps: start the scenario, run them, then end it${mark.plan ? '; the plan in this call was not applied: send it again with the start' : ''}`, { start: mark.start, end: mark.end });
    // A call (or a route) naming no session lands on the default ledger; a named session's checks would miss it.
    if (!state.scoped && (mark.plan || mark.start || mark.end)) {
      const open = openNamed();
      if (open.length) throw unscoped(`no session given and a named session is open; pass the session your checks run on (open: ${open.join(', ')}), or "default" for a plan or scenario for it; in a route, pass it to sf_run_route`, { open });
    }
    const seen = new Set();
    const dup = mark.plan?.find((p) => seen.has(p.title) || (seen.add(p.title), false));
    if (dup) throw new lib.SfUiError('BAD_ARGS', `plan has two scenarios titled "${dup.title}": a title names one scenario`, { title: dup.title });
    // The kind decides whether a failed check counts, so it is fixed from the start; with no plan it is judged as positive.
    const open = ledgers.get(id)?.open;
    const kind = ledgers.get(id)?.kinds.get(open) ?? 'positive';
    if (mark.plan?.some((p) => p.title === open && p.kind !== kind)) throw new lib.SfUiError('BAD_ARGS', `scenario "${open}" is open as ${kind}, and a plan cannot change that: end it, then plan it as the other kind and start it again; nothing in this call was applied`, { open, kind });
    // The titles only: the caller has the plan, the result and the reason it just sent, and verdict says what counts.
    const out = { ok: true, ...(mark.start && { start: mark.start }), ...(mark.end && { end: mark.end }) };
    // The plan's kinds ride on the session's ledger, kept even when the plan comes before sf_start, so end can judge a positive scenario by its checks.
    const led = (mark.plan || mark.start || mark.end) && checks.ledger(ledgers, id);
    for (const p of mark.plan || []) led.kinds.set(p.title, p.kind);
    if (mark.end && mark.end === mark.start) checks.begin(led, mark.start); // one call does both: a FAIL without trying
    // The plan keeps each title's requirement; a re-plan that leaves it out keeps the earlier one.
    if (mark.plan) {
      led.plan = { ...led.plan };
      led.planned = mark.plan.map((p) => p.title);
      for (const { title, requirement, replaces } of mark.plan) if (requirement || replaces) led.plan[title] = { ...led.plan[title], ...(requirement && { requirement }), ...(replaces && { replaces }) };
    }
    let pageFailed;
    if (mark.end) {
      // Who its steps ran as is asked only when an access check of its requirement failed; with no step it ran as nobody.
      const users = checks.accessOf(led, mark.end).length && (!led.open || led.open === mark.end) ? [...led.ranAs] : [];
      let personas, personaUnread;
      if (users.length) {
        const read = async () => Promise.all(users.map((u) => lib.validity.actsAs(state.s, u)));
        personas = await lib.wait.within(read(), PERSONA_MS).catch((e) => { personaUnread = redact(String(e.message || e)).slice(0, 200); });
        if (!personas) personaUnread ??= `no answer in ${PERSONA_MS / 1000} s`;
      }
      const kind = led.kinds.get(mark.end);
      await led.reading; // the density of a check that ran beside this call
      Object.assign(out, checks.finish(led, mark.end, mark.result, personas), personaUnread && { personaUnread });
      pageFailed = checks.decide(out.checks, kind, mark.result) === 'FAIL';
      const denied = out.access && !pageFailed; // the access lines alone made it a FAIL
      const steps = led.steps;
      // Read after the verdict, so a cause never decides one.
      // sf_start's explain: false leaves a run's reds unexplained, as a bench arm without explain needs.
      if (out.verdict === 'FAIL' && !denied && led.explain !== false) {
        const failed = [...checks.latest(out.checks).filter((c) => c.pass === false), ...(led.missed || [])];
        // A copy: an Apex call failing during gather's reload came after the verdict.
        out.explain = explain({ failed, steps, verify: led.verifyAt, blocked: led.blocked, apex: [...(led.apexFailed ?? [])], ...(await gather(state.s, led.blocked, { org: led.org, verify: led.verifyAt, failed, form: !!state.form, ms: EXPLAIN_READ_MS })) });
      }
      led.steps = [];
      // The page this scenario started on, then the one it leaves.
      const from = led.lastEntry;
      // A create or edit leaves a form, not a page a replay can reopen, and a flow starts again and can save: neither is kept.
      const last = steps.findLast(isEntry);
      // A page opener (an assert, a form read) is kept as its record page, so the next route never replays its check.
      const page = (x) => (PAGE_OPENERS.includes(x.tool) ? { tool: 'sf_open_record', args: { recordId: x.args.recordId }, url: x.url } : x);
      // An id a step of this scenario returned is a reference in its own route, never a literal another route can open;
      // a step whose own args held the id it returned (an open, an assert) only echoed it.
      const has = (x, id) => strings(x.args).some((v) => new RegExp(idPattern(id).source).test(v));
      const made = (x) => steps.slice(0, steps.lastIndexOf(x)).some((y) => y.recordId && !has(y, y.recordId) && has(x, y.recordId));
      const kept = led.lost ? undefined : !last ? from : ['sf_create_record', 'sf_edit_record'].includes(last.tool) || last.args.to === 'flow' || made(last) ? undefined : page(last);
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
      led.routeFirst = routesFor(led, mark.start) ?? (retried ? stillDue(led) : undefined);
      if (led.routeFirst) out.routeFirst = led.routeFirst.routes;
    }
    // The end can wait a while: a call the client gave up on closes nothing, and nobody reads its answer.
    if (closing && !signal?.aborted) {
      // A session that is gone or another by now can save no route, so that is said before what the scenario needs.
      const now = sessions.get(id);
      const stillOpen = now === mine ? needsMore(out, pageFailed) : now ? 'the session was started again during this call: go on in it, and call sf_end when done'
        : ledgers.get(id) === led ? 'the browser closed during this call: if you started the session again go on in it, else only sf_end is left' : 'the session was ended during this call: nothing is left to close';
      // The verdict stands whatever the close does, so an error in it is told beside the verdict, never in its place.
      Object.assign(out, stillOpen ? { closed: false, stillOpen } : await endOf(id).then((x) => ({ closed: x ?? {} }), (e) => {
        const why = redact(String(e.message || e)).slice(0, 300);
        checks.noteError(led, { tool: 'sf_scenario', code: codeOf(e), message: why.slice(0, 200) }); // for sf_end, which still answers
        return { closed: false, stillOpen: `closing the browser failed (${why}) and this session has none now: only sf_end is left` };
      }));
    }
    return out;
  });

const MIN_APP_MS = 5_000; // the least time worth giving openApp
tool('sf_start', 'Start a browser session logged into Lightning as the owner of an sf CLI alias; one open on the same id ends first. Returns session, the id to pass on every later call; app, the app the page is in (null, with appReason, when it cannot be read); production: true on a production org, where you edit or delete only test records and ones the brief names; loginAsEnabled, whether sf_login_as can work (null: an alias not known to hold View All Data, such as a persona\'s own, could not read the policy, as loginAsUnread says: go on, sf_login_as reads it again); and serverSkewMs, the org clock minus the clock of every at, to about 1 s.\nA restart on the same org keeps the open scenario, and the headed, budget, saveRoutes, explain and catalogue it leaves out, but not app: give that again. Only a restart of a live browser also keeps the access check that leads saved routes, the last green whole-file sf_verify_checks. On another org a restart keeps only headed and budget.',
  {
    org: z.string().min(1).describe('sf CLI alias or username'),
    session: z.string().min(1).optional().describe('"new" opens a browser of your own beside the others; an id sf_start returned restarts it; leave out for the default session, or give "default" to replace one of another user or org'),
    app: z.string().min(1).optional().describe('the Lightning app to test in, by developer name or label (any case), which a later sf_login_as re-opens; pages and components can differ by app. Without it, the user\'s last-used app'),
    appLabel: appLabelInput,
    headed: z.boolean().optional().describe('true opens a visible browser window, for a person who wants to watch; headless by default'),
    budget: z.number().int().min(0).optional().describe('tool calls this session may make before BUDGET_SPENT; no limit by default, or with 0. sf_verify_checks is counted, and a route is one call, plus one for each sf_verify_checks step'),
    saveRoutes: z.boolean().optional().describe('whether sf_scenario end saves a passing scenario\'s route; by default off on a production org, on elsewhere'),
    explain: z.boolean().optional().describe('false: sf_scenario end does not explain a FAIL, for a comparison without it'),
    catalogue: z.string().min(1).optional().describe('absolute path of your own route catalogue (.json, made at the first save), e.g. <ticket task folder>/assets/routes.json: the route tools and sf_scenario end given this session use it instead of SF_TESTER_COMBINATIONS'),
  },
  async ({ org, session: asked, app, appLabel, headed, budget, saveRoutes, catalogue, explain: explainOn }, { signal }) => {
    if (catalogue !== undefined) assertCatalogue(catalogue); // before the browser opens
    const deadline = Date.now() + lib.session.START_MS; // one deadline for the launch, the login and the app open
    const sw = stopwatch();
    const session = asked ?? 'default';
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
    const held = sessions.get(id);
    const was = held?.s;
    const live = !!was && was.browser?.isConnected?.() !== false && !lib.window.front(was)?.isClosed?.();
    // A start that names no session can come from another tester, so it never closes a browser of another user or org, live or still starting.
    if (!asked && held && (live || !was) && (user && held.user ? user !== held.user : org !== held.org)) throw unscoped(`no session given and the default session is open on ${held.org}; pass "new" for a browser of your own, or "default" to replace it`, { org: held.org });
    const entry = { id, org, user, s: null, form: null, rec: null, used: Date.now() };
    const others = () => [...sessions.values()].filter((e) => e !== entry);
    const closed = close(id);
    if (held) sessions.set(id, entry); // the old browser can take long to close, and no other start may take the id meanwhile
    const replaced = () => new lib.SfUiError('SESSION_REPLACED', `another sf_start or sf_end on ${id} ran while this one started, so this browser was closed`, { session: id });
    try {
      await closed;
      const idle = [...sessions.values()].filter((e) => e.id !== 'default' && Date.now() - e.used > IDLE_MS);
      await Promise.all(idle.map((e) => reap(e.id)));
      checks.sweep(ledgers, sessions, IDLE_MS, id); // not the id being started: its browser is between close and launch
      // At the cap, the session idle longest past CAP_IDLE_MS (a tester that ended without sf_end) gives way first.
      if (others().length >= MAX_SESSIONS) {
        const stale = [...sessions.values()].filter((e) => e.id !== 'default' && e.s && !e.busy && Date.now() - e.used > CAP_IDLE_MS).sort((x, y) => x.used - y.used)[0];
        if (stale) await reap(stale.id);
      }
      if (others().length >= MAX_SESSIONS) {
        const open = others().map((e) => ({ session: e.id, ...(e.busy ? { busy: true } : { idleS: Math.round((Date.now() - e.used) / 1000) }) })); // used is a busy call's start
        throw new lib.SfUiError('TOO_MANY_SESSIONS', `${MAX_SESSIONS} sessions are open (${open.map((o) => o.session).join(', ')}); sf_end one, or raise SF_TESTER_MAX_SESSIONS`, { max: MAX_SESSIONS, open });
      }
      if (sessions.get(id) !== (held ? entry : undefined)) throw replaced(); // another call took or ended the id while browsers closed: no launch
      sessions.set(id, entry); // held while the browser starts, so parallel starts count against the cap
      sw.mark('close'); // ending this id's last session and any idle ones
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
      if (sessions.get(id) !== entry) throw replaced();
      // The caller gave up (a client timeout, an interrupt): nobody learns this id, so free it now.
      if (signal?.aborted) throw new lib.SfUiError('CANCELLED', `the caller cancelled sf_start, so ${id} was closed`, { session: id });
      const routes = routesAsked ?? !entry.s.production;
      const led = checks.ledger(ledgers, id);
      // Another org is a new run. The same org goes on with its open scenario; only a live restart keeps its access check.
      if (!sameUser) Object.assign(led, { verify: undefined, access: undefined, drawn: undefined, prototypes: undefined, open: null, lifted: undefined, begun: undefined, gen: led.gen + 1 });
      else if (!live) Object.assign(led, { verify: undefined, gen: led.gen + 1 });
      // The default session can be another tester's next run, so its old fails go, and the answer lists them. A named id is one run's.
      const accessDropped = sameUser && !live && id === 'default' ? (led.access ?? []).map((f) => f.line) : [];
      if (accessDropped.length) led.access = undefined;
      // What it compared to a prototype goes too, or the next run's noCheck would leave out what only the last one checked.
      const prototypesDropped = sameUser && !live && id === 'default' ? [...new Set((led.prototypes ?? []).map((p) => p.path))] : [];
      if (prototypesDropped.length) Object.assign(led, { drawn: undefined, prototypes: undefined });
      // Only a start that succeeded sets it; one that leaves it out keeps the session's on the same org, and another org is a new run.
      const ownCatalogue = catalogue ?? (sameUser ? led.catalogue : undefined);
      // The run's start, which a record's CreatedDate is read against; a restart on the same org is the same run.
      if (!sameUser || !led.started) led.started = Date.now() + (entry.s.serverSkewMs ?? 0);
      Object.assign(led, { catalogue: ownCatalogue, user, headed: show, budget: limit, routesAsked, saveRoutes: routes, explain: explaining, org, steps: [], lastEntry: undefined, app: app && (appLabel ?? app), noApp: false }); // a started session has a ledger, so a check never has to make one; app as asked (or its quoted label), for the route's entry
      return { session: id, ...(accessDropped.length && { accessDropped }), ...(prototypesDropped.length && { prototypesDropped }), headed: show, ...(entry.s.production && { production: true }), saveRoutes: routes, ...(!explaining && { explain: false }), userId: entry.s.tokenUserId, ...inApp, apiVersion: entry.s.apiVersion, loginAsEnabled: policy.loginAs, ...(policy.unread && { loginAsUnread: policy.unread }), serverSkewMs: entry.s.serverSkewMs, timings: sw.ms };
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

tool('sf_login_as', 'Become another user for this whole session, until sf_start returns it to the alias owner. With app it then opens that Lightning app; without, it re-opens the session\'s app (appKept: true), so personas stay in one app. Returns userId and app, the app the page is in. It can disturb other sessions started from the same alias on their next call (a record page that never loads, or a reload): avoid it while other testers run; a sibling that fails right after it should restart with new.',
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

tool('sf_whoami', 'The user Id the page runs as, app (the Lightning app the page is in) and apps (the Lightning apps this user can open: label, developerName, console); app null and appReason when they cannot be read, and appReason beside app when it was read from the navigation bar because Lightning did not name it (after a Visualforce page). density is the display density of the session\'s first page, as sf_measure gives it.', {}, async () => {
  const s = need();
  const userId = await lib.session.whoAmI(s);
  const list = await lib.session.apps(s).catch((e) => e);
  const inApp = list instanceof Error ? { app: null, apps: null, appReason: String(list.message).slice(0, 300) } : { ...(await appNow(s, list)), apps: list.map(({ id, ...a }) => a) };
  // Last: the app lookup waits for a page that still loads, which names no density yet. When the apps could not be read,
  // nothing waited, so a page still loading gives null here: a later call, once the page has loaded, reads it.
  return { userId, density: await lib.session.density(lib.window.base(s)), ...inApp };
});

tool('sf_open_record', 'Open a record page, a report (00O) or a dashboard (01Z) and wait until it has loaded. A report or dashboard sits in an iframe: it returns frame, to pass to the tools that take one, and the snapshot inside it. Returns highlights false when the page has no Highlights Panel (a template with none): the tools that use its actions cannot. Throws RECORD_UNAVAILABLE when the user cannot see it, UNSUPPORTED_LANGUAGE for a non-English user.',
  { recordId: z.string(), objectApiName: z.string().optional() },
  async ({ recordId, objectApiName }) => {
    if (lib.nav.reportOf(recordId)) {
      const { root, ...r } = await lib.go.openReport(need(), recordId);
      return { ...r, snapshot: await snapshot(root) };
    }
    const r = await lib.nav.openRecord(need(), recordId, { objectApiName });
    return { ...r, flexiPage: await lib.discover.renderedPage(state.s) };
  });

tool('sf_open_tab', 'Open a custom tab by its API name, its label, or its API name without a managed package\'s ns__ prefix (a Visualforce, Lightning component or web tab), as the App Launcher would. Returns the tab as { name, label }, plus warning when the value is an API name that is also another tab\'s label (the name wins), an API-name-shaped underscore value that is only a tab\'s label (opened by label), or a name with no prefix (the warning names the tab opened), the label being what the user sees (null, with labelReason, when the list could not be read or lacks the tab), and the main area snapshot. A Visualforce page sits in an iframe: measure inside it with sf_measure frame iframe[name^=vfFrameId]. Throws TAB_UNAVAILABLE with the tabs the user can open (tabsReason when the list could not be read), or AMBIGUOUS when two tabs share the label or the name after a prefix.',
  { tab: z.string().min(1).describe('tab API name (e.g. My_VF_Tab) or label') },
  async ({ tab }) => { const { main, tab: opened } = await lib.nav.openTab(need(), tab); return { tab: opened, url: state.s.page.url(), snapshot: await pageSnapshot(main) }; });

tool('sf_open_list', 'Open an object\'s list view by its API name (DeveloperName), its label or its API name without the ns__ prefix, or the object home when listView is left out. Returns the main area snapshot (the split pane for a list shown as Split View, with warning when that pane does not render; an empty Split View list hides its pane, so it returns the main area with no warning), with warning naming the list view opened for a label or a name with no prefix. A console app can show the list in its side panel, beside another tab: the snapshot is the panel, url is that of the other tab, and warning says so. An object home that is a custom page (a Tab override) returns that page with warning: go on with sf_click and sf_fill. reloaded, on an error too: a blank console page needed a second load. Throws LIST_UNAVAILABLE when no one list view or several match the name, with listViews (apiName, label; the 20 nearest the name), listViewCount, and matches for several; when a custom home shows its error card (Something went wrong); and when the list does not load and whether the home is a custom page could not be read, with overridesUnread.',
  { objectApiName: z.string(), listView: z.string().optional() },
  async ({ objectApiName, listView }) => { const main = await lib.nav.openList(need(), objectApiName, listView); return { url: state.s.page.url(), ...(main.warning && { warning: main.warning }), ...(main.reloaded && { reloaded: true }), snapshot: await pageSnapshot(main) }; });

tool('sf_open_related_list', 'Open a record\'s related list by relationship name (Contacts, Things__r). Returns the main area snapshot. Throws LIST_UNAVAILABLE.',
  { recordId: z.string(), relationship: z.string() },
  async ({ recordId, relationship }) => { const main = await lib.nav.openRelatedList(need(), recordId, relationship); return { url: state.s.page.url(), snapshot: await pageSnapshot(main) }; });

tool('sf_go', 'Go where no other tool goes. back: the page before, as the browser\'s Back does, in a window too; one with no page before closes (closed); NOTHING_BACK on the session\'s first page. reload: load the page again. Or a page: home, chatter, flow (a screen flow run on its own page, name its API name, recordId its recordId input) or component (one with its own URL, name its API name; recordId arrives as the state c__recordId, or ns__recordId in a namespace). Returns url and snapshot once drawn, with frame for a report or dashboard; PLACE_UNAVAILABLE with the page\'s own words when it does not open.',
  { to: z.enum(lib.go.TO), name: z.string().min(1).optional().describe('flow or component: its API name'), recordId: z.string().optional().describe('flow or component: the record to give it') },
  async ({ to, name, recordId }) => {
    const r = await lib.go.go(need(), { to, name, recordId });
    const url = state.s.page.url();
    const shown = lib.nav.recordIdOf(url);
    const { root = await lib.act.mainOf(state.s.page), ...more } = r;
    return { url, ...(shown && { recordId: shown }), ...more, snapshot: await snapshot(root) };
  });

// sf_list: one tool for the actions on an open list view (src/list.js), each confirmed by a second signal.
const list = require('./list');
tool('sf_list', 'Act on the list view sf_open_list opened, as a user does; each action is confirmed apart from its click, from the server where it can. Results: rows = drawn rows checked (max 50); serverRows = the server\'s first page, when more; countHidden = total not checked. sort: column (header label), direction ascending (default) or descending; the rows match the server\'s order (SORT_NOT_APPLIED, LIST_MISMATCH); the sort is kept for the user. search: text; the rows match the server\'s search and the box still holds it (SEARCH_NOT_APPLIED); no row fails (RECORD_NOT_SHOWN), or with noRow a row does (ROW_STILL_SHOWN). select: rows; the status line counts them (SELECTION_MISMATCH). delete: row; the server no longer returns it (NOT_DELETED) and its row leaves (ROW_STILL_SHOWN). edit: row, column, value, in a text, number or picklist cell (a picklist value is its option label; EDITOR_UNSUPPORTED otherwise, a lookup cell among them); refused at once when the record already holds the value (VALUE_ALREADY_SET); the server holds it (NOT_SAVED, with the errors this save raised, its draft then cancelled). massEdit: rows (two or more different rows, else BAD_ARGS), column, value: the same edit applied to every row (Update N selected items), refused when every row already holds it (VALUE_ALREADY_SET); each record holds it (NOT_SAVED lists each record with what the server holds, a deleted one as gone), refused as mass is (OTHER_ROWS_SELECTED). mass: rows and button (a list button or an item under Show more actions or Show N more actions); refused when rows not named are selected (OTHER_ROWS_SELECTED); returns the dialog or page it opens (ACTION_NOT_OPENED; a dialog the page hides from assistive tech comes as its text, with hiddenBy): finish it with sf_fill / sf_click inModal and check the records. changeOwner: rows, owner (the user\'s full name): Change Owner on those rows, the notification email unticked unless notify is true (NOTIFY_NOT_SET); the owner of each record on the server (OWNER_NOT_CHANGED lists each record, with the dialog\'s own text when it stays open); refused before Submit when every row already has that owner (OWNER_ALREADY_SET), and `already` names the rows that had it. It changes who owns and can see the records; the undo is a second changeOwner. A record that answers 404 to the session user after Save or Submit is read once by the alias owner: there it is confirmed and named in `unseen` (the user no longer sees it); a 404 there too is gone. A failure once the cell editor or the dialog is open closes it, a missing Save included. massEdit and changeOwner untick the rows they ticked, on a failure too; select keeps its rows, but Lightning clears every tick after changeOwner, so `select` rows do not survive it (`unticked` names them); and an edit on a row while other rows are ticked changes that row only. filter, removeFilter: field (label), operator (as the panel names it) and value; a filter is saved on the list view for every user, so a test that adds one removes it in the same test with removeFilter and the same three; confirmed in list-info (FILTER_NOT_SAVED) and the rows (LIST_MISMATCH); removeFilter is refused when the list view holds no such filter, after up to 5 s of list-info reads for one saved just now (FILTER_NOT_FOUND). display: Table, Kanban or Split View (some apps only) (DISPLAY_NOT_SHOWN; KANBAN_NOT_SET for a list with no Kanban grouping, its settings cancelled, unsaved). Split View is kept for the user across sessions and for every list of the object in that app, Kanban within the session: end with display Table. move: row (a card\'s full name), to (a Kanban column), shown as Kanban first; the server holds the value (NOT_MOVED). open: row in the split view\'s list, shown as Split View first, or in a console\'s side panel, where every other action is LIST_IN_PANEL; the record opens beside it (RECORD_NOT_SHOWN). The actions that read rows need the list as a Table (NOT_TABLE), with rows where they act on one (LIST_EMPTY). A row is the full record name or the record Id (open: a text in the row; move: the card\'s full name only), and must be one of the drawn rows (ROW_NOT_FOUND, AMBIGUOUS_ROW, each with the candidates; one of the same name further down is not seen: give the Id). A list that shows its error card in place of rows is LIST_UNAVAILABLE. Also NOT_ON_LIST, COLUMN_NOT_FOUND, BAD_ARGS.',
  {
    action: z.enum(Object.keys(list.ACTIONS)),
    column: z.string().min(1).optional().describe('sort: the column header label'),
    direction: z.enum(['ascending', 'descending']).optional(),
    text: z.string().min(1).optional().describe('search: the text to search the list for'),
    noRow: z.boolean().optional().describe('search: true when the requirement says that no row shows'),
    row: z.string().min(1).optional().describe('the full record name or the record Id of the row to act on; open: a text in it; move: the card\'s full name, no Id'),
    rows: z.array(z.string().min(1)).min(1).optional().describe('select, mass, massEdit, changeOwner: the full record name or the record Id of each row'),
    owner: z.string().min(1).optional().describe('changeOwner: the new owner\'s full name, as the user picker lists it'),
    notify: z.boolean().optional().describe('changeOwner: true keeps Send notification email ticked (default: unticked)'),
    value: z.union([z.string(), z.number()]).optional().describe('edit, massEdit: the value to type in a text or number cell, or the option label in a picklist cell ("" is --None--); filter, removeFilter: the filter value, in a picklist one option label'),
    button: z.string().min(1).optional().describe('mass: the list button\'s label, e.g. Change Owner'),
    field: z.string().min(1).optional().describe('filter, removeFilter: the field\'s label'),
    display: z.enum(['Table', 'Kanban', 'Split View']).optional().describe('display: the view to show the list as'),
    to: z.string().min(1).optional().describe('move: the Kanban column to move the card to'),
    operator: z.string().min(1).optional().describe('filter, removeFilter: the operator as the panel names it (equals, contains...)'),
  },
  async ({ action, session, ...args }) => list.run(need(), action, args)); // session is the wrapper's, not the action's

tool('sf_search', 'Global search from the header box, as a user types it. Returns the results page snapshot once it shows a result row or its no-match text (SEARCH_FAILED when it shows neither within 60 s, the box takes no typing, or the results page never opens; ACTION_NOT_AVAILABLE when the header box does not open in about 20 s: a tool or page fault, never a missing permission, evidence.header 0 means the page has no #oneHeader, and evidence.lastClick names the two Search buttons the last such click met; when the box is not open yet, two Search buttons inside the header at two clicks a second apart end the call AMBIGUOUS: controls names each, or lastClick (each button matched, up to 10) when they counted fewer). The box keeps the first 100 characters of a longer term, and that is what is searched. A new record can take a minute to be searchable.',
  { text: z.string() },
  async ({ text }) => { const main = await lib.nav.search(need(), text); return { url: state.s.page.url(), snapshot: await pageSnapshot(main) }; });

tool('sf_actions', 'Open the record page and list the actions it offers this user (Edit, Delete, quick actions): apiName, label, type. On a page with Dynamic Actions, the page\'s own list after its visibility rules; an action whose rule cannot be decided here carries shown: "unknown" and its visibilityRule.',
  { recordId: z.string() },
  async ({ recordId }) => ({ actions: await lib.discover.actions(need(), recordId) }));

tool('sf_launch_action', 'Open a record action by API name (from sf_actions), from its button or the "Show more actions" menu ("Show N more actions" on a Task); returns the dialog it opens (for sf_fill / sf_click with inModal; hiddenBy and text in place of its snapshot when the page hides it, as sf_modal), navigated when it opened a page or tab instead, or toasts when it opened neither and raised toasts (an action with no dialog: after its first toast or window, a dialog gets 2 s more; a toast from before the click never counts); with none of these, downloaded or windowPending says what came. Throws ACTION_NOT_AVAILABLE, TIMEOUT, and AMBIGUOUS when two actions share its label (actions: their API names), or two buttons carry it at a second look a second apart: controls names each, or lastClick (each button matched, up to 10) when a press met two twice and counted fewer.',
  { recordId: z.string(), apiName: z.string() },
  async ({ recordId, apiName }) => {
    const dialog = await lib.action.launch(need(), recordId, apiName);
    if (dialog?.toasts) return dialog.toasts.length ? { toasts: dialog.toasts } : undefined;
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

tool('sf_object_context', 'The Salesforce facts a tester cannot see on the page, for one object: for each user named (a User Id, a username or an sf CLI alias), create, read, edit and delete on the object and read and edit on each field, profile and permission sets together (a required field follows the object; "not decided" when no permission set has a row for the object, as for Task; noFieldRow names the fields no permission set has a row for, which the page or a grants check decides; notCounted names session-based sets, which grant only once activated); and what runs on save: active validation rules, Apex triggers and record-triggered flows. Admin reads through the sf_start alias\'s token, so no Login As; when that alias\'s user lacks View All Data, readAs names that user, the fields and access are what its own access reads, each part of onSave it may not read is "not read: <cause>", fieldList is "not read: <cause>" when it may not list every field, and an error\'s evidence carries readAs. Read it before planning scenarios; sf_form_model gives the form one user gets. Throws USER_NOT_FOUND for a user it cannot find, and NOT_FOUND naming each field the object does not have.',
  {
    objectApiName: z.string().min(1),
    users: z.array(z.string().min(1)).optional().describe('the personas: User Ids (005...) or usernames'),
    fields: z.array(z.string().min(1)).optional().describe('field API names; every field of the object when left out'),
  },
  async ({ objectApiName, users, fields }) => lib.discover.objectContext(need(), objectApiName, { users, fields }));

// Keeps the form a tool opened; a component that opened in its place is no form, and leaves none.
const keepForm = (f) => (state.form = f.customForm ? null : f);
tool('sf_edit_record', 'Open the standard Edit dialog for a record as this user. Keeps the form open for sf_set_fields and sf_save. A component that overrides Edit returns customForm, as sf_create_record does.',
  { recordId: z.string(), source: z.enum(['pageLayout', 'dynamicForms']).optional().describe('the form model this route was checked on; another one throws SOURCE_MISMATCH') },
  async ({ recordId, source }) => {
    const f = await lib.form.editRecord(need(), recordId, { source });
    if (!keepForm(f)) return f;
    const editable = state.form.model.fields.filter((f) => f.editable).map((f) => `${f.apiName} (${f.dataType}) "${f.label}"`);
    return { source: state.form.model.source, missing: state.form.missing, editable };
  });

tool('sf_create_record', 'Open the New form for an object as this user: New is pressed on the object home, as a user does: a button named New or New <object label>, or that item in the home\'s overflow menu (the Task home, a split view, has New Task under Show N more actions), an object home that is a custom page (a Tab override) throws CUSTOM_HOME with its snapshot and nothing pressed (open it with sf_open_list, then sf_click and sf_fill), a New that a custom component overrides returns customForm with that component open and its snapshot (go on with sf_fill and sf_click), a home with none throws ACTION_NOT_AVAILABLE, one with two (two New, or two New <object label> and no New) at a second look a second apart AMBIGUOUS, controls naming each, with nothing pressed: no tool opens the form from one of them (after a New pressed with sf_click, sf_set_fields and sf_save are NO_FORM), so end BLOCKED naming both; the form is never opened by its URL. A Task create stays on the Task home and its toast holds no id, so sf_save returns the one Task this user created with the typed Subject during the save (recordIdFrom says so); none or more than one such Task is CREATE_UNCONFIRMED (tasksMade: the count), as is a failed read of them (unread says why), and an empty Subject is outcome blocked (the dialog requires one). Once its id is known the new record is read back and checked as an edit is (each field set, a lookup picked by name by the id of the option picked): a saved create carries values when a field was set (none: nothing was compared), a field it does not hold, or a lookup set by id or cleared that was not compared, is CREATE_UNCONFIRMED with recordId and values, and a failed read with recordId and unread: the record exists, so do not create it again. Once the form has closed, sf_set_fields and sf_save on it throw FORM_CLOSED and never reach another dialog; while another dialog stays over it, FORM_COVERED names that dialog. On an object with several record types, pass recordType (its label): New is pressed and that type chosen in the picker; without it, RECORD_TYPE_REQUIRED lists them. Keeps the form open for sf_set_fields; sf_save then returns the new recordId. reloaded: as in sf_open_list.',
  { objectApiName: z.string(), recordType: z.string().optional().describe('record type label, e.g. Partner Account') },
  async ({ objectApiName, recordType }) => {
    const f = await lib.form.createRecord(need(), objectApiName, { recordType });
    if (!keepForm(f)) return f;
    return { ...(f.reloaded && { reloaded: true }), missing: state.form.missing, editable: state.form.model.fields.filter((f) => f.editable).map((f) => `${f.apiName} (${f.dataType}) "${f.label}"`) };
  });

tool('sf_edit_inline', 'Open inline edit from the pencil on one view field of a record page (the detail panel becomes a form with a footer Save). Keeps the form open for sf_set_fields and sf_save like sf_edit_record.',
  { recordId: z.string(), field: z.string().describe('API name of the field whose pencil to press'), source: z.enum(['pageLayout', 'dynamicForms']).optional().describe('the form model this route was checked on; another one throws SOURCE_MISMATCH') },
  async ({ recordId, field, source }) => {
    state.form = await lib.form.editInline(need(), recordId, field, { source });
    return { source: state.form.model.source, missing: state.form.missing, editable: state.form.model.fields.filter((f) => f.editable).map((f) => `${f.apiName} (${f.dataType}) "${f.label}"`) };
  });

// The form sf_edit_record, sf_edit_inline or sf_create_record opened in this session.
// A window that a click opened covers the form, and nothing done in the window touches it.
const formHere = () => !!state.form && state.form.page === state.s.page;
const openForm = () => {
  need();
  if (!state.form) throw new lib.SfUiError('NO_FORM', 'call sf_edit_record, sf_edit_inline or sf_create_record first; a custom component that opened in place of a form (customForm) takes sf_fill and sf_click');
  if (!formHere()) throw new lib.SfUiError('NO_FORM', 'the open form is on the page under this window: close the window to get back to it', { url: state.s.page.url(), formUrl: state.form.page.url() });
  return state.form;
};

tool('sf_set_fields', 'Set fields on the open edit form by API name; sf_save then stores them. Text, checkbox, picklist by its label; number as 1500.5, typed in the user\'s format; multi-select as "A;B", the whole chosen set; dependent picklists in any order; date as 2026-12-31; datetime as an ISO instant with a zone, in whole minutes; time as 14:30. A lookup takes the record\'s name, or its id when records share the name; "" clears it. Each value is read back: VALUE_NOT_SET says what the box holds instead.\nAny lookup error may have removed the old choice, so a save could leave it blank: cleared: true on the error confirms that it did.\nVALUE_NOT_FOUND gives the options seen. On a lookup it is no proof that the record is missing: only the first page of results is read, and a record another user made in the last minute may not be searchable yet (by id it is searched for up to 60 s, then NOT_SEARCHABLE_YET). TIMEOUT is no proof either: the option took no click, or the list was still loading.',
  { values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])), objects: z.record(z.string(), z.string()).optional().describe('for a lookup to several objects set by name: the object to search (API name, e.g. { WhoId: "Lead" }), else the one its switcher shows') },
  async ({ values, objects }) => {
    await lib.form.setFields(openForm(), values, { objects });
    return { set: Object.keys(values) };
  });

tool('sf_save', 'Save the open form. outcome is:\n- saved, with recordId (the new one after a create), toasts and, in pageErrors, an alert that showed over the new record, closed unless errorDialogLeft. With no values in the result, nothing was compared with the record: read the field back. values.notChecked lists, with why, what was not compared. unchanged names the fields set when the record already held every value: the save changed nothing\n- blocked, with the field and page errors, at least one; errorDialogLeft: an error dialog still covers the form\n- conflict: another save changed the record since the form opened, and nothing is written yet. snapshot is Salesforce\'s Choose values to keep dialog: choose with sf_click inModal (a radio, then Save)\n- duplicate: a duplicate rule that allows the save showed its alert (pageErrors), now closed unless errorDialogLeft, and nothing is written yet: sf_save again saves it\nSAVE_UNCONFIRMED, or CREATE_UNCONFIRMED on a create, means that nothing proves the save, not that it failed: read the record before you save again, and with a recordId never create it again. values.mismatched gives each field\'s value in the form (typed) and in the record (stored); by names another user who wrote last.\nFORM_COVERED: another dialog (Choose values to keep, a lookup\'s New) is over the form, so finish or close it first.', {},
  async () => {
    const f = openForm();
    // A save that throws leaves no step, so the step that opened the form says for explain that one was tried.
    const opened = ledgers.get(state.id)?.steps.findLast((x) => FORMS[x.tool]);
    const r = await lib.form.save(f).catch((e) => { if (opened && !e.unpressed) opened.tried = true; throw e; });
    if (r.outcome === 'saved') state.form = null;
    // A block is kept for explain, which reads it only if its scenario ends FAIL: a negative scenario expects one.
    // A later save of the same form resolves its blocks.
    const led = ledgers.get(state.id);
    if (r.outcome === 'blocked' && led?.open) led.blocked.push({ object: f.model.objectApiName, fieldErrors: r.fieldErrors, pageErrors: r.pageErrors, form: f });
    if (r.outcome === 'saved' && led?.blocked) led.blocked = led.blocked.filter((b) => b.form !== f);
    return r;
  });

tool('sf_cancel', 'Cancel the open edit form; NO_FORM when none is open; FORM_COVERED, within about 5 s, naming the dialog over the form (finish or close it first); FORM_CLOSED when a navigation ends the form during that check, or when the form is gone and another form is on screen (the New that Save & New opens: a dialog, with dialogs, or a console tab); FORM_BEHIND, from sf_set_fields and sf_save too, when it is in another console tab (tab): press that one first; TIMEOUT (button, disabled) when its Cancel takes no click in 5 s per press, ACTION_NOT_AVAILABLE when the form shows none, and a press that meets two Cancel buttons is tried again a second later, then two again is AMBIGUOUS: controls names each, or lastClick (each button matched, up to 10) when they counted fewer.', {}, async () => {
  await lib.form.cancel(openForm());
  state.form = null;
});

const lwcNth = z.number().int().min(1).optional().describe('1-based: which copy of the component. Placed more than once on the page: its place, in the order of places (its tab is opened), never a copy that another component draws. Else the copies that show, in page order');
tool('sf_lwc_read', 'Find a custom component on a record page from FlexiPage metadata (opening its tabs), or rendered inside another component there, and return its accessibility snapshot and foundBy. A component placed twice is the copy that shows (none showing, the first). One that shows more than once is AMBIGUOUS, with each copy or place: give lwcNth. An Aura component renders no host to scope by its name: BAD_ARGS within about 2 s (reason auraComponent), so aim at it by role and name on the page; when that check fails, NOT_ON_PAGE carries auraCheckFailed.',
  { recordId: z.string(), lwcApiName: z.string(), lwcNth, flexiPageApiName: z.string().optional() },
  async (at) => ({ snapshot: await snapshot(await scopeOf(need(), at)) }));

// Where a click or an upload looks: a component on a record page, the newest modal, or the whole page.
const where = {
  recordId: z.string().optional().describe('the record page to act on, opened unless it shows; with lwcApiName, the component on it'),
  lwcApiName: z.string().optional(), lwcNth, flexiPageApiName: z.string().optional(), inModal: z.boolean().optional(),
  frame: z.string().optional().describe('CSS selector of the one visible iframe to work inside, e.g. iframe[title="Report Viewer"] or iframe[name^=vfFrameId]'),
};
// timeout: how long a dialog has to open, a wait's own.
const refuseLoneNth = ({ lwcNth, lwcApiName }) => { if (lwcNth && !lwcApiName) throw new lib.SfUiError('BAD_ARGS', 'lwcNth is a copy of a component: give lwcApiName with it, or nth for an element', { lwcNth }); };
const scopeOf = async (s, { recordId, lwcApiName, lwcNth: nth, flexiPageApiName, inModal, frame }, timeout) => {
  refuseLoneNth({ lwcNth: nth, lwcApiName });
  let scope = s.page;
  if (inModal) scope = await lib.modal.find(s, { timeout, inModal });
  else if (lwcApiName) {
    const { host, foundBy } = await lib.lwc.locate(s, recordId, lwcApiName, { flexiPageApiName, nth });
    state.foundBy = foundBy;
    scope = host;
  } else if (recordId) {
    // A recordId alone is the record page: open it, never act on whichever record is open.
    if (!lib.nav.isId(recordId)) throw new lib.SfUiError('BAD_ARGS', `${recordId} is not a record id`, { recordId });
    await lib.lwc.onRecord(s, recordId);
    scope = s.page; // not a window it closed
  }
  if (!frame) return scope;
  // Inside an iframe (a report, a Visualforce page): the one visible match.
  return (await lib.layer.oneFrame(scope, frame, 20_000)).contentFrame().locator('body');
};

// Where the other element of a call is looked for: in the place its aim names, else where the call's own is. foundBy stays that of the call's own.
// enter: go inside its frame too; without it the frame is the caller's to open.
const otherEnd = async (scope, recordId, { frame, lwcApiName, lwcNth: nth, flexiPageApiName, inModal, ...target }, { enter = true } = {}) => {
  if (!(lwcApiName || inModal || frame)) return { toScope: scope, target };
  const { foundBy } = state;
  const toScope = await scopeOf(need(), { recordId, lwcApiName, lwcNth: nth, flexiPageApiName, inModal, frame: enter ? frame : undefined });
  state.foundBy = foundBy;
  return { toScope, target, placed: true };
};

tool('sf_upload_file', 'Give files to the one file input in a component (recordId + lwcApiName), the newest modal (inModal), or the page, as the file picker would, or to the one name or nth picks (the Upload Files button of a related list counts as one); presses Done on the Upload Files dialog, waiting for it however late once the uploader sends its request; at.fileSet and at.done say when. unconfirmed: no dialog and no request of Lightning\'s uploader was seen, so read the page. Throws NO_SINGLE_FILE_INPUT (inputs lists their names), and UPLOAD_FAILED when the dialog shows an alert, not every file uploaded, or a related list\'s button opened none (count, alerts; it closes the dialog once the page has finished opening it, so the page stays usable, and closed says whether it did; viewport says whether the page behind was seen hidden first).',
  { paths: z.array(z.string()).describe('absolute file paths'), name: z.string().optional().describe('the input\'s label or accessible name'), nth: z.number().int().min(1).optional().describe('1-based, in page order: which of several inputs, or of several with that name'), ...where },
  async ({ paths, name, nth, ...at }) => lib.files.upload(need(), await scopeOf(state.s, at), paths, { name, nth }));

// Narrowing shared by the tools that aim at one element: the table row with some text, the cell under a header.
const aim = { row: z.string().optional().describe('the whole text of a cell, or of cells side by side, in the one table row to look in'), column: z.string().optional().describe('column header: look only in the cell under it'), nth: z.number().int().min(1).optional().describe('1-based, in page order: which of several same-named matches, when no row tells them apart (a list still rendering holds fewer: wait and retry)') };

tool('sf_click', 'Click an element in a component (recordId + lwcApiName, opens the record), the newest modal (inModal) or the current page: by role and accessible name (name "" for an unnamed icon button), or by exact text when it has no role. row and column narrow to one table cell; row with a role and no name is the one element of that role in the row, such as a list view row\'s checkbox. A click that opens a menu or a list over the page returns opened, the snapshot of that popup, which no other snapshot may reach. at.clicked says when, at the latest.\nA window it opens becomes the page every tool works on: any result can carry window (url, title) for one that just opened, late ones too, windowsUnder it, windowPending (one opened and shows nothing yet: sf_wait looks in it), or windowClosed and the url now in front; a tool that opens a page closes it, one that names the record under it goes back to it. downloaded names each file that came down. prompts lists each browser prompt (alert, confirm, prompt, leave the page) with its text and the answer it got: Cancel, or Leave, when answer gives none.\nTARGET_MOVED (it moved mid-click, a layout shift) and CLICK_MISSED (the release landed on something the press put over it) mean that no click reached it: report either. A miss gives a snapshot and near to re-aim from: near is what your words do match, with the components (host tags) each sits in (c-order-line is lwcApiName orderLine).',
  { answer: z.union([z.boolean(), z.string()]).optional().describe('for the browser prompts from this press until this call returns: true OK or Leave, false Cancel or Stay, a text to type in a prompt() before OK; NO_PROMPT when none shows'), name: z.string().optional(), role: z.string().optional().describe('ARIA role, default button (menuitem, link, tab, checkbox...)'), text: z.string().optional().describe('exact text, in place of role and name, for an element the snapshot shows only as text'), download: z.boolean().optional().describe('the click starts a file download: save it and return its name, path and bytes'), ...aim, ...where },
  async ({ name, role, text, row, column, nth, download, answer, ...at }) => {
    const scope = await scopeOf(need(), at);
    if (formHere()) state.form.touched = true; // it can change a box the form does not track
    const click = (pressing) => lib.act.click(scope, { name, role, text, row, column, nth, download, pressing });
    if (answer === undefined) return click();
    const { out, prompted } = await lib.window.answering(state.s, answer, click);
    if (!prompted) throw new lib.SfUiError('NO_PROMPT', `the click ran, but no browser prompt showed within 10 s to answer; a dialog drawn in the page is read with sf_modal`, { name, text, answer });
    return out;
  });

tool('sf_fill', 'Type into a textbox by accessible name in a component, the newest modal (inModal) or the page, replacing its text; a native select, or a combobox that takes no text, takes value as an option label; a slider takes a number, by its arrow keys when it listens for nothing else (a column divider). row and column narrow to one table cell. For the standard record edit form use sf_set_fields. Each value is read back: VALUE_NOT_SET says what the box holds instead. A Lightning date, time or number box parses its text once left, so it is left first; type a date, time or number in the user\'s format.',
  { name: z.string(), value: z.string(), role: z.string().optional().describe('ARIA role; left out, a textbox, else a number box or a searchbox (else combobox, slider...)'), ...aim, ...where },
  async ({ name, value, role, row, column, nth, ...at }) => {
    const tag = await lib.act.fill(await scopeOf(need(), at), { name, value, role, row, column, nth });
    if (tag === lib.act.SECRET) {
      if (formHere()) state.form.touched = true; // its value is not kept, so the save cannot check it
      return { [SECRET]: true };
    }
    if (formHere()) lib.form.filled(state.form, name, value, tag); // a left save then checks it
  });

// The one other element of a call, aimed with the keys of its own aim and place.
const otherZ = (...more) => z.object(Object.fromEntries(['name', 'role', 'text', 'row', 'column', 'lwcApiName', 'flexiPageApiName', 'frame'].map((k) => [k, z.string().optional()]).concat([['nth', aim.nth.describe('')], ['lwcNth', lwcNth.describe('')], ['inModal', z.boolean().optional()], ...more]))).strict().optional();

tool('sf_press', 'Press a key on whatever has focus: Tab after sf_fill so a box that is read once left is taken (a list view\'s Filter Logic shows its Save only then; sf_fill already leaves a Lightning date, time or number box), Enter to confirm, Escape to close a dropdown or dialog, a chord like Shift+Tab. Throws BAD_ARGS on an unknown key name, or a browser tab key; a back or reload key gives a warning when it cannot be read that the page took it; at.pressed says when.\nWith to, a keyboard check: presses Tab (or Shift+Tab) from where the focus is, at least once, until that control has it, and returns presses and control as sf_measure gives it. Throws NOT_REACHED, with the last stops, when the focus comes round, stays in one place or after 200 presses. Then press Enter or Space with no to.',
  {
    key: z.string(),
    // No component key: to find one opens its page, and the walk starts where the focus is now.
    to: otherZ(['selector', z.string().optional()]).unwrap().omit({ lwcApiName: true, lwcNth: true, flexiPageApiName: true }).optional().describe('the control to reach, aimed as sf_hover aims, on the page that is open; no recordId and no component'),
    focusShows: z.literal(true).optional().describe('with to: also takes the focus off the control and back, by script, and throws FOCUS_NOT_SHOWN unless it is drawn otherwise with the focus or, by shownBy, has a text cursor; CANNOT_TELL (neither a pass nor a fail) when the page keeps changing'),
  },
  async ({ key, to, focusShows }) => {
    checks.checkPress({ key, to, focusShows });
    const { page } = need();
    if (formHere() && !/(^|\+)Tab$/.test(key)) state.form.touched = true; // as a click; Tab only moves the focus
    if (!to) return lib.act.press(page, { key });
    const { inModal, frame, ...control } = to;
    const scope = await scopeOf(need(), { inModal, frame });
    const out = await lib.act.tabTo(need().page, scope, { key, to: control, shows: focusShows });
    return focusShows ? checks.expectFocus(out) : out;
  });

// expect on a layout reading: path is dotted keys into the result (box.y, visible, elements.0.rect.height). Take value from the
// requirement or design, or from a reading a person approved once; never from the run being checked.
const expectZ = z.object({
  path: z.string(), value: z.union([z.number(), z.string(), z.boolean(), z.null()]),
  tolerance: z.number().min(0).optional().describe('px that a number at x, y, width, height, left, top, right or bottom may differ by, default 0; any other value compares exactly'),
}).optional().describe('take value from the requirement, the design or a reading a person approved, never from this run: a copied one makes the check weak');

// A layout reading with the display density it ran at, on a mismatch too: the record of its check names it.
const atDensity = async (measure, judge) => {
  const drawn = densityFrom(state.s);
  const out = await measure();
  const read = { ...out, density: await drawn() };
  try { return judge ? judge(read) : read; } catch (e) { if (e.evidence) e.evidence.density = read.density; throw e; }
};
tool('sf_on_top', 'Stacking and clipping check on a target: an element by role and name (default button; name "" for an unnamed icon button) or by exact text, narrowed by row and column, in a component (recordId + lwcApiName), the newest modal (inModal) or the page, or with no name the component or modal itself. Returns onTop, the topmost element at its centre and inset corners (through shadow roots, with tag, label and host components), modalOpen, and visible: the share of its box inside the viewport and not cut off by an overflow ancestor (clippedBy), 0 when CSS hides it. Reaches elements an open modal hides. visible and box are the page as it is; an element past the viewport edge is scrolled to the centre for the points only, as a user scrolls to it (scrolled gives the px it moved), and the page is scrolled back, except around an iframe from another domain (a Visualforce page), after sf_wait too: open the page again before you read visible there. density is as sf_measure gives it. With expect, throws MEASURE_MISMATCH unless the value at expect.path (dotted keys into this result, e.g. onTop, visible, box.y) is expect.value.',
  { name: z.string().optional(), role: z.string().optional(), text: z.string().optional(), expect: expectZ, ...aim, ...where },
  async ({ name, role, text, expect, row, column, nth, ...at }) => {
    const scope = await scopeOf(need(), at);
    return atDensity(() => lib.layer.onTop(scope, { name, role, text, row, column, nth }), expect && ((read) => checks.expectReading(read, expect)));
  });

tool('sf_hover', 'Put the mouse over an element aimed as sf_click aims (role and name, or exact text, narrowed by row and column, in a component, the newest modal or the page) or by selector, so a tooltip opens or a hover style applies; focus: true also focuses it as the keyboard would (a focus ring, a tooltip that opens on focus) and throws NOT_FOCUSABLE when it cannot take focus. Read what changed with sf_wait (a tooltip text on the page) or sf_measure; a tooltip mounts outside the page main area that sf_page_snapshot reads. Holds until another tool moves the mouse or the focus; focus left by an earlier click stays, and SLDS styles a focused button as hovered. at.hovered says when.',
  { name: z.string().optional(), role: z.string().optional(), text: z.string().optional(), selector: z.string().min(1).optional().describe('CSS selector, for a shape with no role or text (a chart bar: rect); nth counts as sf_measure lists them'), focus: z.boolean().optional(), ...aim, ...where },
  async ({ name, role, text, selector, focus, row, column, nth, ...at }) => lib.act.hover(await scopeOf(need(), at), { name, role, text, selector, focus, row, column, nth }));

tool('sf_drag', 'Drag an element, aimed as sf_click aims, with the mouse: to another element (to), or by an offset in px (by: a column divider, aimed as the slider "<column> column width"). Returns facts to judge, not a verdict: dropped (false: the page took no drop, but the order changed), moved (px; with to, as seen from the target, so a message that opens between them counts too), resized, order, url, and what the source\'s place, the target\'s place and elsewhere lost and gained (texts, values, [images]): a page can refuse a drop in words. It reads the page, not the server: check a saved value with sf_assert_field. DRAG_NO_EFFECT: nothing came of it at either end; saw has text that changed. DRAG_BLOCKED: an end is covered, disabled or off the page, and nothing was dragged. DRAG_STOPPED: the mouse was pressed, then the target left or another page opened: read the page before a retry. To move a Kanban card, sf_list move also confirms the save.',
  {
    name: z.string().optional(), role: z.string().optional(), text: z.string().optional(), ...aim, ...where,
    to: otherZ().describe('the element to drop on, aimed with the same keys; looked for where the source is unless it names a place of its own'),
    by: z.object({ x: z.number().optional(), y: z.number().optional() }).strict().optional().describe('px right (x) and down (y)'),
  },
  async ({ name, role, text, row, column, nth, to, by, ...at }) => {
    lib.drag.check({ to, by });
    const scope = await scopeOf(need(), at);
    const { toScope, target } = to ? await otherEnd(scope, at.recordId, to) : {};
    if (formHere()) state.form.touched = true; // as a click
    return lib.drag.drag(scope, { source: { name, role, text, row, column, nth }, to: target, toScope, by });
  });

tool('sf_viewport', 'Resize the page viewport in CSS px so the layout reflows (a breakpoint, a narrower window), and return viewport as the page reads it. A session starts at 1470x956, a 13-inch MacBook Air screen, and keeps a resize until sf_start restarts it; a window that opens with a size of its own keeps that until you resize in it.',
  { width: z.number().int().min(320).max(3840), height: z.number().int().min(320).max(2160).optional().describe('default: the current height') },
  async (size) => ({ viewport: await lib.session.resize(need(), size) }));

// Its two forms in one object, since a union's refusal names no key; checks.checkExpect tells them apart.
const measureExpectZ = z.object({
  path: z.string().optional(), value: expectZ.unwrap().shape.value.optional(),
  relations: z.array(z.enum(Object.keys(checks.RELATIONS))).min(1).optional().describe('in place of path and value: every match must hold them all to the one element at to. sameRow: at least half the shorter one\'s height is shared. Centred in a box: the box as to'),
  to: otherZ(['selector', z.string().optional()]).describe('aimed with the same keys; looked for where the element is unless it names a place of its own; a place alone is that component or modal, and an iframe itself is a selector. No key names the page around the call\'s own place: for an element there, swap the aims and the relation. A component as to needs the call\'s recordId, so one opened with no record cannot be to'),
  tolerance: expectZ.unwrap().shape.tolerance.describe('px that a number at x, y, width, height, left, top, right or bottom may differ by, default 0; any other value compares exactly. For relations but sameRow, default 1'),
}).optional().describe(expectZ.description);
const limitMeasure = (args) => { checks.checkExpect(args); if (args.expect?.to) lib.drag.check({ to: args.expect.to }); };

tool('sf_measure', 'Layout readings in CSS px of the viewport, for one element by role and name or exact text (aimed as sf_on_top aims), every match of a CSS selector (through shadow roots; the first 50), or, with neither, the component or modal itself. Each element gives rect (x, y, width, height, right, bottom); visible, the share of its box that is inside the viewport and not cut off by an overflow ancestor (clippedBy), 0 when CSS hides it (visibility, content-visibility); drawnOpacity, 0 to 1, its own opacity times that of every ancestor, not of what it holds (fading: true while a fade still runs); overflow, x and y, above 0 when content is cut off or scrolls; and the styles named. textBox adds textLines, where the drawn text sits, a box for each line, with clipped: true where an ancestor cuts it sideways (an ellipsis); text more than 1 em from the rest of its line counts as a line of its own. An input\'s value is not text here.\nviewport, count, rendered (matches with a box) and inView (matches that show) give a sweep its denominator. density is the display density the page was drawn at, Comfy or Compact, or null when the page does not say.\nWith expect, throws MEASURE_MISMATCH unless the value at expect.path (dotted keys into this result, e.g. elements.0.rect.height) is expect.value, or expect.relations hold to another element, expect.to. An expect.path in control or contrast (elements.0.contrast.ok) reads it too, and throws CANNOT_TELL when the contrast is unknown: not measured, neither a pass nor a fail.',
  {
    expect: measureExpectZ,
    name: z.string().optional(), role: z.string().optional(), text: z.string().optional(),
    selector: z.string().optional().describe('CSS selector, e.g. lightning-helptext or .slds-modal__container; nth picks one match only with expect.relations, else read elements.<n-1>'),
    styles: z.array(z.string()).optional().describe('computed CSS properties to read, e.g. grid-template-columns, z-index'),
    textBox: z.boolean().optional().describe('also return textLines: the box of the text on each line'),
    control: z.boolean().optional().describe('also return control, what a screen reader gets: role, name, named (false when the name says nothing) and its states (disabled, checked, expanded, selected, pressed, required, readonly), one it does not give left out'),
    contrast: z.boolean().optional().describe('also return contrast, WCAG AA, of its text with the lowest margin: ratio, needs (4.5, or 3 for large text), ok and text; exempt when disabled; unknown, the reason, when it cannot be told (a gradient, an image). It can scroll the page, and puts it back'),
    ...aim, ...where,
    // After where: its frame (one scope's iframe) would otherwise replace this description, which measure means.
    frame: z.string().optional().describe('CSS selector of an iframe in the target (e.g. a Visualforce page): aim and selector then look inside it, rects in page px'),
  },
  async ({ name, role, text, selector, styles, textBox, control, contrast, frame, expect, row, column, nth, ...at }) => {
    const told = checks.told(expect?.path);
    const own = { name, role, text, selector, styles, textBox, control: control || told === 'control', contrast: contrast || told === 'contrast', frame, row, column, nth };
    limitMeasure({ expect, ...own, ...at });
    const scope = await scopeOf(need(), at);
    if (expect?.relations) {
      const { toScope, target, placed } = await otherEnd(scope, at.recordId, expect.to, { enter: false }); // measure opens the frame, for rects in page px
      return atDensity(() => lib.layer.relate(scope, own, toScope, { ...target, frame: placed ? expect.to.frame : frame }), (read) => checks.expectRelations(read, expect));
    }
    return atDensity(() => lib.layer.measure(scope, own), expect && ((read) => checks.expectReading(read, expect)));
  });

tool('sf_prototype', 'Hold the built page to its prototype, an .html file, element by element. read draws the file at the page\'s size, with no network, and lists its controls, headings and texts: id, the states that are on, the neighbour it is rightOf and the one it is below, and the colours and sizes (px) its own CSS sets; rows counts a long list, of which only the first row is listed. compare checks that the component, the modal or the page shows each element now, with that label, state, place and style: wait for the page first. PROTOTYPE_MISMATCH lists each element that differs in failed. unread could not be compared, and neither are pictures: report both as not checked. notCompared counts elements that the focus or a hidden dialog kept out, so the check is weak, and CANNOT_TELL means that all were: do what unread says, then compare again. told is a difference that is no failure. sf_end lists the elements with no check.',
  {
    action: z.enum(['read', 'compare']),
    path: z.string().describe('absolute path of the .html file'),
    root: z.string().min(1).optional().describe('CSS selector of the one part of the file that is the screen, when it also holds notes'),
    press: z.array(z.string().min(1)).optional().describe('names of the prototype\'s buttons to press first, in order, for a state behind a click'),
    text: z.string().min(1).optional().describe('a text of the prototype to wait for after press'),
    ignore: z.array(z.object({ ids: z.array(z.string()).optional(), selector: z.string().min(1).optional().describe('of the prototype: every element in it'), reason: z.string() }).strict()).optional().describe('what is not the design (sample rows, a note), by ids or selector'),
    only: z.array(z.string()).min(1).optional().describe('ids to check now, when the page shows the others in another state or dialog'),
    ...where,
  },
  async ({ session, action, path, root, press, text, ignore, only, ...at }) => {
    lib.prototype.check({ action, path, ignore, only, ...at });
    const s = need();
    const led = ledgers.get(state.id);
    const run = (led.drawn ??= new Map());
    const of = { path, root, press, text, viewport: lib.session.viewportOf(s, { front: true }) };
    try {
      if (action === 'read') return await lib.prototype.show(run, s.browser, of);
      const scope = await scopeOf(s, at);
      return await lib.prototype.hold(run, s.browser, scope === s.page ? s.page.locator('body') : scope, { ...of, ignore, only });
    } finally { if (run.size) led.prototypes = lib.prototype.report(run); }
  });

tool('sf_toasts', 'The toasts raised since the last action (sf_click, sf_drag, sf_save, sf_press, sf_upload_file, sf_launch_action), edit (sf_fill, sf_set_fields, sf_edit_inline) or page open (sf_open_record, sf_open_tab, sf_open_list, sf_open_related_list, sf_search, sf_go, sf_create_record, sf_edit_record, and sf_form_model or sf_assert_field when they open the record) (type, title, message), even ones already gone or raised before a page load; a toast during a look (sf_api, sf_page_snapshot, sf_measure...) joins that window, and one from before the action, edit or page open never does. Waits up to 5 s for the first.', {},
  async () => ({ toasts: await lib.act.toasts(need().page) }));

tool('sf_wait','Wait until text shows (or, with gone, leaves) in a component, the newest modal or the page: a result, a status line, a spinner. A wait on the page also looks in a window that opens; on is then the url that met it. any, in place of text, waits for the first of several texts or toasts, and returns matched (with the toast\'s type) and toasts, so one call tells success from error; the toasts are those raised since the last action or page open, even ones already gone. A saved route keeps only the matched condition. Give a toast its type: a check that only an error toast met, with no type named, is weak. at.seen is when it held.\nShown means in the page, not covered and not cut off. It does not read opacity: a faded text, or one at opacity 0, counts as shown, so gone waits for it too. When a person must see the text, also expect elements.0.drawnOpacity 1 with sf_measure on it, unless it is disabled or meant to be faded. Covered text throws TEXT_COVERED, naming the cover; text off-screen or under a fixed layer is first scrolled to the centre and read again. Text cut off by its box (a closed accordion, an off-stage slide), or with nothing drawn (font size 0, off the page where no scroll reaches), is not shown, and counts as gone; visually hidden text (slds-assistive-text) counts as shown. A text that runs across elements, such as a label and its value, matches as the snapshot prints it: one line, a space at each break. Text matches whole words, in any case: Active is not found in Inactive, but Approved is found in Not Approved: read found, the text of the element that matched, or send exact. A toast\'s text matches inside a word too. What an input or a textarea holds is text too, never a password, nor a box that this session typed in while it can still be edited: the TIMEOUT then says so, and only a gone counts what the page wrote in it since. inBox: true means that only a box showed it. With maybeUnsaved: true, this session typed in that box or it can still be edited, and nothing better showed in ' + GONE + ', or in timeoutMs when that is shorter: it proves no save and the check is weak, so read the saved value with sf_api or sf_assert_field.\ncoverUnchecked: true on a pass means that not every copy\'s cover was read in time, so the text may be covered: wait again, or report it as unproved. gone passes at once for a text that was there and left. For one that was not there it looks until ' + GONE + ' after it began, as a late card or message can still come; cutShort: true means that timeoutMs ended that look, so the check is weak. neverSeen: true on a gone pass means that this session never read it: no wait saw it, no toast said it, no page had it just before an action, a page open or a login, and no part of this page shows it now. Check its spelling, and if it should show first, wait for that before the gone. neverSeenSince, in its place in a long session, means not since that time: what was read before is no longer kept. Polls are 100 ms apart, so a shorter flash can be missed.\nThrows TIMEOUT with a snapshot.',
  {
    text: z.string().optional(),
    gone: z.boolean().optional(),
    exact: z.boolean().optional().describe('text is the whole text of one element, in the letter case given; white space is folded'),
    stays: z.boolean().optional().describe('for "still here" after an action, with text only: once the text showed within timeoutMs, it must stay shown for ' + STAYS + ' more, on this page, else TEXT_LEFT says when it left, what covered it, or where the page moved to'),
    any: z.array(z.object({ text: z.string().optional(), gone: z.boolean().optional(), exact: z.boolean().optional(), toast: z.string().optional().describe('text in a toast\'s title or message, any case'), type: z.enum(lib.act.TOAST_TYPES).optional().describe('the toast\'s type') }).strict())
      .optional().describe('conditions, each a text (with gone, exact) or a toast; the first to hold wins'),
    timeoutMs: z.number().optional().describe('default 30000; 0 checks once and does not wait'),
    ...where,
  },
  async ({ text, gone, exact, stays, any, timeoutMs, ...at }) => {
    const s = need();
    const end = Date.now() + (timeoutMs ?? lib.act.WAIT_MS);
    const wait = (scope, more) => lib.act.waitFor(scope, { text, gone, exact, stays, any, timeout: timeoutMs, ...more });
    // In a window that opens meanwhile every text of this page is gone, so a wait for that, or for one that stays, stays here.
    if (at.recordId || at.lwcApiName || at.lwcNth || at.inModal || at.frame || gone || stays || any?.some((c) => c.gone)) {
      const scope = await scopeOf(s, at, timeoutMs);
      return wait(scope, at.inModal && { timeout: Math.max(0, end - Date.now()) });
    }
    return lib.window.watching(s, (page, stop) => wait(page, { stop, ...(page !== s.page && { timeout: Math.max(0, end - Date.now()) }) }));
  });

tool('sf_modal','Read the newest open modal (snapshot) or close it. With no dialog showing after timeoutMs (default 5000) it answers { open: false } instead of throwing, so it also checks that a dialog closed. close answers behind, naming it, when another dialog waits behind it. A drawn dialog the page hides from assistive tech (an aria-hidden ancestor) has no snapshot: it answers hiddenBy, that ancestor, and text, the dialog\'s text, and inModal steps still reach inside it.',
  { action: z.enum(['snapshot', 'close']), timeoutMs: z.number().optional() },
  async ({ action, timeoutMs }) => {
    const m = await lib.modal.open(need(), { timeout: timeoutMs, body: action === 'snapshot' });
    if (!m) return { open: false };
    if (action === 'close') return lib.modal.close(m);
    return lib.modal.read(m, snapshot);
  });

tool('sf_apex', 'Record the Apex calls the page makes: start, read what was logged so far, or stop.',
  { action: z.enum(['start', 'read', 'stop']), call: z.number().int().min(0).optional().describe('one call only, by its place in the list from 0, when the whole list came back cut') },
  async ({ action, call }) => {
    const s = need();
    if (action === 'start') { if (state.rec) state.rec.stop(); state.rec = lib.apex.record(s); return; }
    // After a stop only one call by its place can be read: a whole list would look like what the page did since.
    const ended = state.rec?.ended && !(action === 'read' && call !== undefined);
    if (!state.rec || ended) throw new lib.SfUiError('NOT_RECORDING', ended ? 'the recording ended at sf_apex stop: call start for a new one, or read one call of it with call' : 'call sf_apex start first');
    const calls = state.rec.calls.map(({ returnValue, ...c }) => ({ ...c, returnValue: JSON.stringify(returnValue ?? null) }));
    if (call !== undefined && !calls[call]) throw new lib.SfUiError('BAD_ARGS', `no call ${call}: ${calls.length} recorded so far`, { call, recorded: calls.length });
    if (action === 'stop') { state.rec.stop(); state.rec.ended = true; } // kept until the next start, so a call the list shows in part can still be read
    return { calls: call === undefined ? calls : [calls[call]] };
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
    if (action === 'start') { const scope = await scopeOf(s, at); await lib.watch.start(scope, { selector, on, everyMs, attrs, styles, events }); s.watched = s.page; return; }
    return lib.watch.read(s.watched?.isClosed?.() === false ? s.watched : s.page, { stop: action === 'stop' }); // the page it started on, a window over it or not
  });

tool('sf_assert_field', 'Check a field value through the UI API, the record page, or both. A date, datetime or time is given as its ISO value on every side; via ui reads the stored value too, to match it to the page\'s text. A part of an Address (Billing City; a country or state picklist by its code, CA) is found inside the address the page shows, and via ui reads the stored part too, so a value that is only another part\'s text fails. A text of several lines matches with LF or CRLF line ends, and the page side reads a run of spaces or tabs as one space. A number or percent matches as the number, typed bare or as the page shows it (12,345 or 25%). A checkbox matches as true or false, typed bare or as the page shows it (True or False). Throws FIELD_VALUE_MISMATCH, and FIELD_NOT_SHOWN after up to 15 s, when neither the landing tab nor Details shows the field (tabs lists the page\'s), or only another field has its label (shows names it); hidden: true means a copy is in the page but not visible (a collapsed section, another tab or console tab) or not drawn; a field the page hides within 1 s of showing it counts as hidden (a collapsed section can open a moment on load). Both are failed checks, so a scenario ended PASS over either is FAIL. AMBIGUOUS, which is no check, when more than one field on the page has the label and none is named as this field, or those named so show different values.',
  { recordId: z.string(), field: z.string(), expected: z.union([z.string(), z.number(), z.boolean(), z.null()]), via: z.enum(['api', 'ui', 'both']).optional() },
  async ({ recordId, field, expected, via }) => lib.assert.fieldValue(need(), recordId, field, expected, { via }));

tool('sf_api', `Read through REST or UI API: ${lib.api.READ_ROOTS.map((r) => `/${r}`).join(', ')} only. as=user, the default, runs in the page as the current user (UI API only). as=admin uses the sf_start alias's token (queries, tooling); readAs in its answer names an alias user who is no admin, so what that user cannot see is missing. Write the q of a query after ?q=, raw or encoded: % + & # in a literal stay as written (a + is a plus), but a raw literal that is also an escape (LIKE 'A%20B') decodes. An answer that is a list, a string, a number, a boolean, null, {} or has its own at key arrives as { result }.\nWith expect, throws VALUE_MISMATCH unless the value at expect.path (dotted keys into that answer, { result } included) equals expect.equals, so a route can fail on what only an API shows. A wrong field or object name in a query gives realName, matches or nearest in evidence.`,
  {
    path: z.string().describe('path after /services/data/vXX.X, e.g. /ui-api/object-info/Account'),
    as: z.enum(['user', 'admin']).optional(),
    expect: z.object({
      path: z.string(), equals: z.union([z.string(), z.number(), z.boolean(), z.null()]),
      timeoutMs: z.number().min(0).max(120_000).optional().describe('ask again until it matches, for a value an async save writes; at most 120000'),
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
      if (Date.now() >= end) throw new lib.SfUiError('VALUE_MISMATCH', `${expect.path} is ${short(JSON.stringify(actual) ?? 'undefined')}, not ${JSON.stringify(expect.equals)}`, { path: expect.path, expected: expect.equals, actual, ...(readAs && { readAs }) });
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
tool('sf_map_feature', 'Map a feature from this org\'s own metadata (Tooling API, read-only), kept for this session until it closes or an sf_start that restarts it (map again after one): the components placed on the FlexiPages named, with the tab path to each, the components each renders, and the dialogs its buttons open (an inline dialog or a LightningModal). Returns rounds (components read and found per round), seconds, each page\'s places, each component\'s children and dialogs. With to it also returns route: the steps to that place, opening the record page first, in the shape sf_run_route takes, with via: each hop and how it is known (metadata from the page, code from a component\'s source). For another place on the same map send to with no flexiPages or lwcs: only the route comes back. NO_MAP when the session has none; NOT_FOUND lists the places and dialogs the map has.',
  {
    flexiPages: z.array(z.string()).optional().describe('FlexiPage API names, e.g. the record page'), lwcs: z.array(z.string()).optional().describe('component API names to map from as well'),
    to: z.string().optional().describe('a component (its API name) or a dialog (its label)'),
    recordId: z.string().optional().describe('with to: the record whose page holds it; {{recordId}} when left out'),
  },
  async ({ flexiPages, lwcs, to, recordId }) => {
    const s = need();
    const kept = to !== undefined && !flexiPages?.length && !lwcs?.length;
    if (kept && !state.map) throw new lib.SfUiError('NO_MAP', 'this session has no map: name flexiPages or lwcs beside to');
    const map = kept ? state.map : await lib.navmap.build(s, { flexiPages, lwcs });
    state.map = map; // before the route, so a NOT_FOUND still leaves the map for another to
    const route = to !== undefined && { route: lib.navmap.route(map, { to, recordId }) };
    if (kept) return route;
    return {
      seconds: map.seconds, rounds: map.rounds, items: lib.navmap.items(map),
      pages: Object.fromEntries(Object.entries(map.pages).map(([page, placed]) => [page, placed.map((p) => ({ component: p.component, tabs: p.tabs, ...(p.conditional && { conditional: true }) }))])),
      components: Object.fromEntries(Object.entries(map.components).map(([name, c]) => [name, { children: c.children, dialogs: c.dialogs.map((d) => `${d.label} (button ${d.button})`) }])),
      ...route,
    };
  });

// A known route as one call, so a tester spends one turn on it instead of one per step.
const { NOT_A_STEP } = require('./tool-limits');
// A value an earlier step returned, e.g. {{step2.recordId}}; the dot keeps combinations.fill from taking it.
const STEP_REF = /\{\{step(\d+)\.([\w.]+)\}\}/g;
// A route meets its steps' limits before its first step runs; a value only a run can fill is judged by the step itself.
function stepLimits(name, { path, recordId, objectApiName, ...rest }) {
  const plain = (v) => typeof v === 'string' && !v.includes('{{');
  refuseLoneNth(rest);
  if (name === 'sf_list') list.check(rest); // each action's own arguments
  if (name === 'sf_api' && plain(path)) lib.api.assertRead(path);
  if (name === 'sf_screenshot' && plain(path)) assertPng(path);
  if (name === 'sf_wait') lib.act.conditions(rest);
  if (name === 'sf_drag') lib.drag.check(rest);
  if (name === 'sf_hover') lib.act.oneAim(rest);
  if (name === 'sf_measure') limitMeasure({ ...rest, recordId });
  if (name === 'sf_press') { checks.checkPress(rest); if (plain(rest.key)) lib.act.refuseTabKey(rest.key); }
  if (name === 'sf_prototype') lib.prototype.check({ ...rest, path, recordId });
  if (name === 'sf_go') { lib.go.check({ ...rest, recordId }); lib.nav.segment(...[rest.name].filter(plain)); }
  else if (name !== 'sf_open_record' && !LOOKS.includes(name) && rest.via !== 'api' && !rest.inModal && plain(recordId)) lib.nav.recordOnly(recordId);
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
    if (!h) throw new lib.SfUiError('BAD_ARGS', `step ${i}: ${name} ${handlers.has(name) ? 'cannot be a route step' : 'is not an sf-tester tool: correct the name, or find a saved route again'}`, { step: i, tool: name });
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
// A direct sf_save answers with a block, a conflict, a duplicate alert or unchanged; in a route nobody reads it, and a later check can pass on the old value.
// again: the next step is an sf_save too, which is how a user saves past a duplicate alert, and that save is judged itself.
function assertSaved(r, again) {
  if (r.unchanged) throw new lib.SfUiError('SAVE_UNCHANGED', `the record already held every value set (${r.unchanged.join(', ')}), so this save proves nothing`, r);
  if (r.outcome === 'saved' || (r.outcome === 'duplicate' && again)) return;
  const said = [...r.fieldErrors.map((e) => `${e.label}: ${e.message}`), ...r.pageErrors].join('; ').replace(/\s+/g, ' ');
  if (r.outcome === 'conflict') throw new lib.SfUiError('SAVE_CONFLICT', 'another save changed the record since the form opened, so nothing was saved', r);
  throw new lib.SfUiError('SAVE_BLOCKED', `nothing was saved: ${r.outcome === 'duplicate' ? 'a duplicate alert showed and the next step is no sf_save, which would save past it: ' : ''}${said}`, r);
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
tool('sf_run_route', 'Run a known route in one call: steps, each another sf-tester tool and its arguments, in order, on one session (session goes on the route, not on a step). Every step is checked before any runs. sf_start, sf_end, sf_preflight and the tools that keep the run\'s records cannot be steps.\nA string argument can carry {{stepN.path}}, a value that an earlier step returned: N counts from 0, path is dotted keys into that step\'s result ({{step2.recordId}} after a create\'s sf_save, {{step0.actions.0.apiName}}).\nAn sf_verify_checks step leaves out org and since, takes an absolute checksFile or project, and fails the route on any verdict but green (VERIFY_NOT_GREEN for red, VERIFY_NOT_RUN for not run or nothing checked). An sf_save step that does not end saved, or changes no value, fails it too, bar a duplicate that the next step saves again, which is skipped when the first one saved (SAVE_BLOCKED, SAVE_CONFLICT or SAVE_UNCHANGED).\nThe first step that fails stops the route with ROUTE_STEP_FAILED: failedAt, that step\'s code, error and evidence, and the steps done before it. A route that passes returns last, the final step\'s result as its own tool shows it, and validity, the app and page it ended on, to save with it.\nWith a saved route\'s id and validity, the org is first compared with what was saved: a change is STALE_ROUTE, which names it and what to do next, and no step runs. check.state unknown means that nothing was compared, so the route ran unchecked: report that, with why from check.unchecked. stale, on a result or a failure, names what differs from the saved route where this one ended: a failure with stale is still a failure, and another record type or org can differ with no change to the page. No stale is no proof that the page is unchanged: only what both reads hold is compared, and unread names what was not read.',
  { steps: z.array(z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()).optional() })).min(1), id: z.string().min(1).optional().describe('a saved route\'s id, from sf_combinations'), onStale: z.enum(['refuse', 'run']).optional().describe('refuse is the default; run skips the compare, for the CLI replay only: a tester finds a stale route again instead'), validity: z.unknown().optional().describe('a saved route\'s validity, from sf_combinations; leave it out for a route that has none') },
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
      lift(led, led.routeFirst.scenario, led.routeFirst.requirement); delete led.routeFirst;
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
      throw new lib.SfUiError('STALE_ROUTE', `changed since this route was saved: ${check.stale.join('; ')}. Remap it: find the route again (sf_map_feature with to) and run that; ${next}`, { decision: 'remap', ...check, ...(remap && { replaces: remap }) });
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
      // The second save of a pair is there to save past a duplicate alert: with none, the first one saved and took the form.
      if (name === 'sf_save' && plan[i - 1]?.name === 'sf_save' && last.outcome === 'saved') {
        done.push({ tool: name, skipped: 'the save before it met no duplicate alert, so it saved' });
        results.push(last);
        stepMs.push(0);
        continue;
      }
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
        if (name === 'sf_save') assertSaved(last, plan[i + 1]?.name === 'sf_save');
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
      done.push({ tool: name, ...(last?.[lib.AT] && { at: last[lib.AT] }), ...lib.window.facts(last) });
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
tool('sf_save_route', 'Save a route by hand to your own route catalogue: one that sf_scenario end did not save (its reason says why), or a failed route you recovered. Run it once with sf_run_route first, and pass the validity that run returned, so a replay can say what changed behind a failure. It is saved as a candidate, which sf_combinations lists at once. With promote it joins the tested routes that replays and CI run, except that a persona route, a route with replaces, one that switches the display density, and any route while SF_TESTER_PROMOTE is set to something other than auto stay candidates for a person to promote; promoted in the result says which.\nUse a {{name}} placeholder, listed in needs, for each record id and name, or {{stepN.path}} for one that a step returns. A record Id, or the Name of a record the run made, is refused, naming what to use; a record the run made whose Id no step held is not caught by its Name.\nA route saved after sf_login_as is a persona route: it keeps that user\'s profile and permission sets, also on its id, and a replay logs in as a user who matches. Pass the session that logged in, before its sf_end, and leave sf_login_as out of the steps. An sf_verify_checks step leaves out org and since.',
  {
    id: z.string().min(1).describe('component@container, unique in the catalogue; a persona is added to it'),
    component: z.string().min(1).describe('the base component, e.g. lightning-combobox'),
    container: z.string().min(1).describe('where it sits: record page tab, sidebar, LightningModal, screen flow...'),
    interaction: z.string().min(1).describe('what the user does, e.g. choose an option'),
    task: z.string().min(1).describe('for a planned scenario, its title; else the check in user terms, with the {{name}} placeholders'),
    requirement: z.string().min(1).describe('the requirement the route proves, word for word from the brief, or for a scenario derived from a diff its title; a replay reports it'),
    needs: z.array(z.string()).optional().describe('the placeholder names the route uses'),
    app: z.string().min(1).optional().describe('the Lightning app the route was checked in: the app label the brief quotes, else as sf_start took it'),
    route: z.array(z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()).optional() })).min(1).describe('the steps as sf_run_route takes them; an sf_open_tab step has the tab label the requirement quotes, so a replay fails on a rename'),
    validity: validityShape.optional().describe('what sf_run_route returned when you replayed this route'),
    promote: z.boolean().optional().describe('true when a replay of it with sf_run_route passed and its last steps check the requirement; never for a persona route, which a person promotes'),
    replaces: z.string().min(1).optional().describe('the id of the route refused as STALE_ROUTE that this one was found for; the stale route stays until a person promotes this one'),
    catalogue: catalogueInput,
  },
  async ({ promote, catalogue, ...entry }) => {
    const file = catalogueOf(catalogue); // a persona route needs no login, but its catalogue still comes from the call or a known session
    planRoute(entry.route);
    const placed = entry.route.findIndex((r) => byPlace(r.tool, r.args));
    if (placed >= 0) throw new lib.SfUiError('BAD_ARGS', `step ${placed} sf_apex: call is a place in this run's list, which a replay can fill in another order; read the whole list, or leave the step out`, { step: placed });
    // What the route types in a box this session masked would be stored in clear, unless it is all placeholders; "" only clears it.
    const boxes = ledgers.get(state.id)?.boxes;
    const typed = entry.route.findIndex((r) => r.tool === 'sf_fill' && boxes?.has(r.args?.name) && String(r.args.value).replace(PLACEHOLDER, '').replace(STEP_REF, '') !== '');
    if (typed >= 0) throw new lib.SfUiError('BAD_ARGS', `step ${typed} sf_fill: "${entry.route[typed].args.name}" is a password box, and a route keeps no password: make its value a {{name}} placeholder, listed in needs`, { step: typed });
    // A literal Id, or the Name of a record this run created, ties the route to that record: refused, naming what to use.
    lib.combinations.refuseLiterals((await literalsOf(ledgers.get(state.id), entry.route)).hits, entry.id);
    // A step's user is a username, which no other org has, and a green one leaves the next route on that user.
    if (entry.route.some((r) => r.tool === 'sf_login_as')) throw new lib.SfUiError('BAD_ARGS', 'a saved route has no sf_login_as step: log in first, and the route keeps that user\'s persona', { id: entry.id });
    if (!entry.validity?.persona) {
      // The persona comes from the session, so it must be the one that logged in. A route that holds its own needs none.
      if (state.scoped && !state.s) throw noSession(state.id);
      if (!state.scoped && openNamed().length) throw unscoped(`no session given and a named session is open, so the route could lose its persona; pass your session (open: ${openNamed().join(', ')})`, { open: openNamed() });
    }
    // Read here, so a route saved with no validity (a red replay) still replays as who checked it.
    const persona = entry.validity?.persona ? null : await lib.validity.personaOf(state.s);
    if (persona) {
      const { page, ...rest } = entry.validity || {}; // a page read before the login is another user's view
      entry.validity = { ...rest, persona };
    }
    // A persona's route is run as another user by a replay: a person judges that, never the tester, so promote saves a candidate.
    const held = !!promote && !!entry.validity?.persona;
    const switched = promote ? densitySwitch(entry.route) : -1;
    const { mode, warning } = promoteMode();
    const promoted = mode === 'auto' && !!promote && !held && switched < 0 && !entry.replaces; // a remap waits for a person, who retires the stale route
    const note = [held && 'a persona route is not promoted by the tester: saved as a candidate, which a person promotes with sf_promote_route',
      switched >= 0 && `${MAY_FAIL}step ${switched} ${entry.route[switched].tool} ${SWITCHES}`,
      entry.validity?.persona && !entry.validity.page && 'a persona route is saved with no baseline: replay --baseline reads one once it is tested and green'].filter(Boolean).join('; ');
    return { ...lib.combinations.save(entry, { file, promoted }), promoted, mode, ...(note && { note }), ...(warning && { warning }) };
  });

tool('sf_promote_route', 'Promote a candidate route in your own catalogue to tested, so replays and CI run it: a person\'s call; a remap (a candidate with replaces) also retires the stale route it names (retired), kept under replaced in the file, the way routes are promoted when SF_TESTER_PROMOTE is manual. Refuses NO_CATALOGUE when neither the session\'s sf_start catalogue nor SF_TESTER_COMBINATIONS names a file, or the file named is not a route catalogue, NO_SESSION for a session it cannot find when no catalogue is passed, NOT_FOUND, listing the candidates, for an id that is not one, DUPLICATE_ID for an id that appears more than once in the file, and ALREADY_REPLACED for a remap whose stale route another remap already retired (run the remap again against that route). BAD_ARGS for a route that holds a record Id, or the Name of a created record that sf_scenario end found (its literals), naming each with the {{name}} placeholder or {{stepN.<path>}} to use (a record the run made whose Id no step held is not caught by its Name), or for a catalogue sf_start would refuse, or for no session and no catalogue given while an open named session keeps its own catalogue. Pass the session whose sf_start named the catalogue, or, after its sf_end, the catalogue itself; needs no open browser.',
  { id: z.string().min(1).describe('the candidate\'s id, component@container'), catalogue: catalogueInput },
  async ({ id, catalogue }) => lib.combinations.promote(id, { file: catalogueOf(catalogue) }));

tool('sf_end', 'Close the browser session: the default one, or the one session names. Returns checks, the records made since the last sf_scenario start or end, with open naming a scenario still open, then drops them (no checks key when there are none and none is open). Also returns access, the FAIL lines of sf_verify_checks on a requirement no ended scenario had. Also returns prototypes, for each file, state and page size sf_prototype drew: elements, how many a compare checked (compared) or an ignore named (ignored), and noCheck, the ids with no check. Also returns improvements: { recorded, errors }, the gaps this session recorded and its tool errors, newest 20, each with tool, code, message and at, for you to account for, and dropped, how many older ones the limit left out (no improvements key when both are empty). Also returns the window, download and prompt keys of sf_click that no result had told. Also returns calls: { used, budget }, the tool calls this session made and its budget (0 for none). It accepts an id whose browser closed with any of these still to hand back, until the idle window passes; a session the idle or cap close reaped with none of them is gone, so sf_end on it answers NO_SESSION and its call count is lost.', {}, async ({ session }) => {
  if (session && !known(session)) throw noSession(session);
  return endOf(session || 'default');
});

// Exit at once when the client goes: Playwright's exit hook then kills each Chrome process group and deletes its profile.
// A Ctrl-C reaches a client's child too, so under a client (no terminal) SIGINT is the client's to act on: it closes stdin.
for (const [signal, code] of Object.entries({ SIGTERM: 143, SIGINT: 130, SIGHUP: 129 })) process.on(signal, () => (signal === 'SIGINT' && !process.stdin.isTTY) || process.exit(code));
process.stdin.on('end', () => process.exit(0));
server.connect(new StdioServerTransport());
