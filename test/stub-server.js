'use strict';

// Preloaded into server.js (node -r) for tests that need no org or Chrome: a fake launch, and a locate whose
// component "slow" answers only after "fast" has been read, so the two calls overlap in a known order.
const EventEmitter = require('node:events');
const lib = require('..');

// The session's token, and a Playwright timeout whose call log carries it as frontdoor's sid=; alias "leak" starts so.
const TOKEN = '00Dstub!tok-secret';
const timeout = (url) => Object.assign(new Error(`page.goto: Timeout 30000ms exceeded.\nCall log:\n  - navigating to "${url}"`), { name: 'TimeoutError' });
const frontdoor = `https://x/secur/frontdoor.jsp?sid=${TOKEN}&retURL=%2F`;
if (process.env.STUB_START_MS) lib.session.START_MS = Number(process.env.STUB_START_MS); // a short start deadline
// stub-alias, closed-stub and shut-stub (a dead browser, as closed and shut) are aliases of the username stub; unresolvable and unresolvable-too are aliases whose file cannot be read.
lib.session.aliasUsername = async (alias) => { if (['unresolvable', 'unresolvable-too'].includes(alias)) throw new Error('stub: alias file unreadable'); return ['stub-alias', 'closed-stub', 'shut-stub'].includes(alias) ? 'stub' : alias; };
lib.session.fromAlias = async (alias) => ({ alias, ...(alias === 'bare' && { accessToken: TOKEN }) }); // bare: a start that fails with the bare token
let n = 0;
// alias toasts: a page with a toast list; sf_press arms as the real press does, and key Toast raises a "Saved" toast, key Late one 700 ms later (STUB_LATE: its keys). Its one text is Done (STUB_TEXT: another; STUB_LEAVES: gone so many ms after the first look).
let raiseToast = () => {};
const realPress = lib.act.press;
lib.act.press = async (page, opts) => {
  if (!page.toasts) return realPress(page, opts);
  await lib.act.armToasts(page);
  if (opts.key === 'Toast') raiseToast({ type: 'success', title: 'Saved' });
  if (opts.key === 'Late') setTimeout(raiseToast, 700, { type: 'success', title: 'Saved', ...JSON.parse(process.env.STUB_LATE || '{}') }); // a slow save
  return {};
};
lib.session.start = async ({ alias }, opts = {}) => {
  if (alias === 'leak') throw timeout(frontdoor);
  if (alias === 'slowstart') await new Promise((r) => setTimeout(r, 1_000)); // a browser still launching
  if (alias === 'bare') throw new Error(`stub: launch failed holding ${TOKEN}`);
  if (alias === 'toasts') {
    const context = { exposeFunction: async (n, fn) => { raiseToast = fn; }, addInitScript: async () => {} };
    await lib.act.recordToasts(context);
    const doc = { covered: [] }; // one document, whenever it is asked
    let looked;
    return { alias, browser: {}, tokenUserId: '005stubt', apiVersion: '60.0', accessToken: TOKEN, page: { toasts: true, on: () => {}, isClosed: () => false, url: () => frontdoor, context: () => context, ariaSnapshot: async () => 'page', evaluate: async () => doc,
      // What sf_wait asks: one read that marks the copies of its text, then their count and the cover of each.
      locator: () => { let n; const shown = { or: () => shown, locator: () => shown, count: async () => n, nth: () => ({ evaluate: async () => ({ checked: 1, covered: [] }) }) };
        return { count: async () => 1, locator: () => shown, evaluate: async (_, [find, whole]) => { looked ??= Date.now(); const ms = Date.now() - looked; n = Number(!(ms >= Number(process.env.STUB_LEAVES || Infinity) && ms < Number(process.env.STUB_BACK || Infinity)) && (process.env.STUB_TEXT || 'Done').search(whole || find) >= 0); return { copies: n, held: 0 }; } }; } } };
  }
  if (alias === 'launch') throw new lib.SfUiError('STUB_LAUNCH', 'stub', { headless: opts.headless }); // the launch options sf_start passed
  // persona: a persona's own alias, whose user lacks View All Data, as session.start reads it.
  return { alias, ...(['persona', 'nopolicy'].includes(alias) && { viewAllData: false, username: `${alias}@x` }), ...(['adminpolicy', 'policyreset'].includes(alias) && { viewAllData: true }), ...(alias === 'vadunread' && { viewAllData: null }), ...(alias === 'skewed' && { serverSkewMs: -3_600_000 }), noApp: alias === 'noapp', production: alias === 'prod', browser: alias.startsWith('closed') ? { isConnected: () => false } : alias === 'dies' ? { alive: true, isConnected() { return this.alive; } } : alias === 'noquit' ? { isConnected: () => false } : {}, tokenUserId: `005stub${(n += 1)}`, apiVersion: '60.0', accessToken: TOKEN, page: Object.assign(new EventEmitter(), { mainFrame: () => 'main', isClosed: () => alias.startsWith('shut'), url: () => frontdoor, screenshot: async ({ path: file } = {}) => { if (file) require('node:fs').writeFileSync(file, 'stub png'); return Buffer.from('stub png'); } }) };
};
// A session's context hears what its page does.
const started = lib.session.start;
lib.session.start = async (...args) => { const s = await started(...args); s.context ??= s.page; return s; };
lib.session.loginAsEnabled = async (s) => { if (s.alias === 'slowlogin') throw timeout(frontdoor); if (['nopolicy', 'adminpolicy', 'vadunread'].includes(s.alias)) throw new lib.SfUiError('API_ERROR', 'readMetadata SecuritySettings answered 500', { status: 500 }); if (s.alias === 'policyreset') throw new lib.SfUiError('API_ERROR', 'POST /services/Soap/m/60.0: fetch failed (ECONNRESET)', { cause: 'ECONNRESET' }); return { loginAs: true }; }; // slowlogin: the policy read runs past the deadline; nopolicy: the token owner cannot read it; vadunread: its View All Data read failed (null); adminpolicy, policyreset: known admins
let reads = 0;
let polls = 0;
// STUB_READ_PERSONA: a read names a logged-in user, as the real one does, and asking personaOf again is an error.
// reads counts the reads that include the page.
lib.validity.read = async (s, limit, alias, withPage = true) => {
  if (withPage) reads += 1;
  const named = process.env.STUB_READ_PERSONA && s.loggedInAs && { profile: 'Read Only', permissionSets: ['Probe_Read'] };
  // STUB_READ_FILE: a JSON file whose keys replace the read's, so a test changes what the page and persona read as between runs.
  const over = process.env.STUB_READ_FILE && require('node:fs').existsSync(process.env.STUB_READ_FILE) ? JSON.parse(require('node:fs').readFileSync(process.env.STUB_READ_FILE, 'utf8')) : {};
  return { ...(alias && { persona: { profile: 'Alias', permissionSets: [] } }), ...(named && { persona: named }), ...(withPage && { page: { object: 'Stub__c', formHash: 'now' } }), ...over };
};
// STUB_READ_UNREAD: a read whose part threw.
lib.validity.readParts = async (s, limit, alias, withPage) => ({ read: await lib.validity.read(s, limit, alias, withPage), unread: JSON.parse(process.env.STUB_READ_UNREAD || '[]') });
const readParts = lib.validity.readParts;
lib.validity.readParts = async (...a) => { const out = await readParts(...a); return { ...out, read: Object.keys(out.read || {}).length ? out.read : null }; }; // as the real read: null when empty
lib.session.end = async (s) => { if (s.alias === 'slowstart') await sleep(1_000); if (s.alias?.startsWith('noquit')) throw new Error(`stub: Chrome would not quit${s.alias === 'noquit-leak' ? `${'x'.repeat(266)}${TOKEN}${'y'.repeat(5000)}` : ''}`); if (s.browser?.alive) s.browser.alive = false; }; // alias dies: ending its browser disconnects it
// sf_verify_checks with no org: a check file named red.json is red, notrun.json not run, none.json nothing checked, and the line names the org and path it was given.
// slow.json answers after 1 s, so a test can end and restart the session meanwhile.
// held.json writes held.json.started, then answers once the test writes held.json.go.
// Inline checks: each gives one row with the status, evidence and line its stub key holds, as verify gives them.
require('../src/access').run = async ({ org, checksFile, project, checks }, { rows } = {}) => {
  if (checks?.[0]?.stub) {
    if (checks[0].stub.ms) await new Promise((r) => setTimeout(r, checks[0].stub.ms));
    rows?.(checks.map(({ stub, ...check }) => ({ check, ...stub })));
    const red = checks.some((c) => c.stub.status === 'fail');
    return { verdict: red ? 'red' : 'green', exit: Number(red), lines: checks.map((c) => c.stub.line) };
  }
  if (/slow\.json$/.test(checksFile ?? '')) await new Promise((r) => setTimeout(r, 1000));
  if (/held\.json$/.test(checksFile ?? '')) {
    const fs = require('node:fs');
    fs.writeFileSync(`${checksFile}.started`, '');
    while (!fs.existsSync(`${checksFile}.go`)) await new Promise((r) => setTimeout(r, 10));
  }
  if (/notrun\.json$/.test(checksFile ?? '')) return { verdict: 'not run', exit: 2, lines: [], problems: ['stub: git diffs past 60 s'] };
  if (/timed\.json$/.test(checksFile ?? '')) return { verdict: 'not run', exit: 2, lines: ['time: connect 1 ms, total 2 ms', 'changed 0, covered 0'], problems: ['no check ran'] };
  if (/none\.json$/.test(checksFile ?? '')) return { verdict: 'nothing checked', exit: 0, lines: [] };
  const red = /red\.json$/.test(checksFile ?? '');
  return { verdict: red ? 'red' : 'green', exit: Number(red), lines: [`${red ? 'FAIL' : 'PASS'} ${org} ${checksFile ?? project}`] };
};

const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const slowFound = deferred();
const fastRead = deferred();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const none = async () => ({ covered: [] }); // a covered pass that ran and found nothing
lib.lwc.locate = async (s, recordId, lwcApiName, { nth } = {}) => {
  if (lwcApiName === 'copy') return { host: { locator() { return this; }, ariaSnapshot: async () => 'copy', evaluate: none }, foundBy: { via: 'copy', nth } }; // which copy the tool passed on
  if (lwcApiName === 'card') return { host: { ...s.page.locator(), page: () => s.page, ariaSnapshot: async () => 'card' }, foundBy: { via: 'card', nth } }; // a part of the page whose text comes and goes
  if (lwcApiName === 'long') return { host: { locator() { return this; }, ariaSnapshot: async () => 'x'.repeat(7000), evaluate: none }, foundBy: { via: 'long' } };
  if (lwcApiName === 'deep') return { host: { locator() { return this; }, ariaSnapshot: async () => '- region "A":\n  - group:\n    - text: x', evaluate: none }, foundBy: { via: 'deep' } };
  if (lwcApiName === 'late') { await sleep(1500); return { host: { locator() { return this; }, ariaSnapshot: async () => 'late', evaluate: none }, foundBy: { via: 'late' } }; }
  // A component whose covered pass finds the T1 overlay, and one whose covered pass never answers.
  if (lwcApiName === 'covered') return { host: { locator() { return this; }, ariaSnapshot: async () => 'covered', evaluate: async () => ({ covered: [{ text: 'Size chosen: Large', top: { tag: 'span', label: '' } }], checked: 1, stopped: false }) }, foundBy: { via: 'covered' } };
  if (lwcApiName === 'stuck') return { host: { locator() { return this; }, ariaSnapshot: async () => 'stuck', evaluate: () => new Promise(() => {}) }, foundBy: { via: 'stuck' } };
  if (lwcApiName === 'slow') {
    slowFound.resolve();
    return { host: { locator() { return this; }, ariaSnapshot: async () => { await fastRead.promise; return 'slow'; }, evaluate: none }, foundBy: { via: 'slow' } };
  }
  await slowFound.promise;
  await new Promise(setImmediate); // after the slow call has stored its foundBy
  return { host: { locator() { return this; }, ariaSnapshot: async () => { fastRead.resolve(); return 'fast'; }, evaluate: none }, foundBy: { via: 'fast' } };
};
let looked; // the arguments of the last look for a component
const locate = lib.lwc.locate;
lib.lwc.locate = (s, ...args) => { looked = args; return locate(s, ...args); };

// A click answers with its moment only, a fill with nothing.
let moves = 0;
// A click on the text "navigate" moves the page to a new URL, as a link does.
lib.act.click = async (page, args) => { if (args?.name === 'Nowhere') throw new lib.SfUiError('NOT_FOUND', 'stub: no such target'); if (args?.text === 'navigate') { const to = `https://x/lightning/r/Stub__c/001STUB0000000A/view?n=${(moves += 1)}`; page.url = () => to; } return { [lib.AT]: { clicked: new Date().toISOString() } }; };
// A drag answers with what it was given, the frame that its target's scope is in and the last look for a component.
lib.layer.oneFrame = async (scope, frame) => ({ contentFrame: () => ({ locator: () => ({ frame }) }) });
lib.drag.drag = async (page, { source, to, toScope, by }) => ({ dragged: { source, to, by, ...(toScope?.frame && { frame: toScope.frame }), ...(toScope && toScope !== page && { looked }) }, [lib.AT]: { released: new Date().toISOString() } });
lib.act.fill = async (_, { name }) => (/pass/i.test(name) ? lib.act.SECRET : undefined); // what a password box answers
// STUB_APEX: the calls sf_apex reads, each [sent, got] in characters; sent below 0 puts the token after that many.
// STUB_APEX_STOPS: a file that gets a line for each stop.
lib.apex.record = () => ({ stop: () => { if (process.env.STUB_APEX_STOPS) require('node:fs').appendFileSync(process.env.STUB_APEX_STOPS, 'stop\n'); }, calls: JSON.parse(process.env.STUB_APEX || '[]').map(([sent, got], i) => ({ classname: 'Stub', method: `m${i}`, params: { id: i, body: sent < 0 ? `${'p'.repeat(-sent)}${TOKEN}${'p'.repeat(9000)}` : 'p'.repeat(sent) }, state: 'SUCCESS', returnValue: 'r'.repeat(got), ms: 1 })) });
// STUB_NS: the object has a namespace, as stackng__Squawk__c has; a 005 id is a User.
const STUB_OBJECT = process.env.STUB_NS ? 'ns__Stub__c' : 'Stub__c';
// A Name read's object, with no describe: found only when read as admin under a deadline; STUB_OBJECT=bug is a code bug.
const signals = new Set(); // the deadlines the Name check's object reads were given, read back at /signals
lib.discover.objectOf = async (s, id, opts) => { if (process.env.STUB_OBJECT === 'bug') throw new TypeError('stub bug'); if (opts?.signal) signals.add(opts.signal); return process.env.STUB_RECORDS && opts?.as === 'admin' && opts.signal ? (id.startsWith('005') ? 'User' : STUB_OBJECT) : undefined; };

// sf_api answers that would collide with the wrapper's at (one with its own at, ones that are not objects),
// and a failure that carries the moments a tool reached before it threw.
const answers = { '/created': { recordId: '001STUB' }, '/created-at': { at: 'x', recordId: '001ATBOX' }, '/created-mixed': { recordId: 5, result: { recordId: '001MIX' } }, '/own-at': { at: 'x', n: 1 }, '/string': 'abc', '/number': 0, '/list': [1, 2], '/null': null, '/empty': {}, '/slow': { n: 1 }, '/made': { recordId: 'a0X5g000002MaDeEAF' }, '/made-typed': { recordId: 'a0X5g000003TyPeEAF' } };
lib.api.assertRead = () => {}; // the paths below are fake answers, not org paths
lib.api.call = async (s, path, opts) => {
  if (opts?.signal && /^\/(ui-api\/object-info\/|query\?q=)/.test(path)) signals.add(opts.signal); // the Name check's other reads
  if (path === '/reads') return { reads };
  if (path === '/signals') return { distinct: signals.size };
  if (path === '/polls') return { polls: (polls += 1) }; // counts each poll
  if (path === '/polled') return { polls };
  if (path.startsWith('/echo/')) return { echo: path }; // a path that carries a record id, to assert on
  if (path.startsWith('/chain/')) return { recordId: '001CHAIN' }; // a read that takes one id and answers another
  if (path === '/fails') throw Object.assign(new lib.SfUiError('API_ERROR', 'stub'), { [lib.AT]: { fileSet: '2000-01-01T00:00:00.000Z' } });
  if (path === '/slow') await sleep(2000);
  if (path === '/slow-fails') { await sleep(1000); throw new lib.SfUiError('API_ERROR', 'stub late'); }
  // The user's tabs in two pages with the custom tabs on page 2, so openTab below must follow nextPageUrl to label one.
  if (path.startsWith('/ui-api/nav-items')) {
    const items = require('./nav-items.json').navItems;
    return path.includes('page=1') ? { navItems: items.slice(0, 2), nextPageUrl: null } : { navItems: items.slice(2), nextPageUrl: '/services/data/v60.0/ui-api/nav-items?formFactor=Large&page=1&pageSize=100' };
  }
  // The token in a timeout, in evidence, in an answer, and at the end of a message long enough to be cut.
  if (path === '/leak-timeout') throw timeout(frontdoor);
  if (path === '/coded-timeout') throw new lib.SfUiError('TIMEOUT', 'stub');
  if (path === '/leak-bearer') throw new lib.SfUiError('API_ERROR', 'stub', { cause: `Bearer ${TOKEN}` });
  if (path === '/leak-ok') return { seen: `Bearer ${TOKEN}` };
  // An answer past what a tester is shown: a query of n records.
  if (path.startsWith('/rows/')) return { totalSize: Number(path.slice(6)), done: true, records: Array.from({ length: Number(path.slice(6)) }, (_, i) => ({ Id: `001ROW${String(i).padStart(9, '0')}`, Note__c: 'n'.repeat(100) })) };
  if (path.startsWith('/typed/')) return { totalSize: Number(path.slice(7)), done: true, records: Array.from({ length: Number(path.slice(7)) }, (_, i) => ({ attributes: { type: 'Account', url: `/services/data/v60.0/sobjects/Account/001T${i}` }, Id: `001T${i}` })) };
  // The token across the cut of a text, at each place one can be: the 300th character of a message, the last of an answer.
  if (path.startsWith('/leak-at/')) return { body: `${'x'.repeat(Number(path.slice(9)))}${TOKEN}${'y'.repeat(9000)}` };
  // A session id that is not this session's token, as a page's own link carries it: 15 and 18 character org Ids, then encoded once and twice.
  if (path === '/leak-other') return { links: ['sessionId=00D000000000001!AQ.fake_secret&x=1', 'sessionId=00D000000000001AAA!AQ.fake_secret&x=1', 'u%3FsessionId%3D00D000000000001%21AQ.fake_secret%26x', '00D000000000001%2521AQ.fake_secret'], org: '00D000000000001AAA', prose: 'in 00D000000000001! Done' };
  if (path.startsWith('/cut/')) throw new Error(`${'x'.repeat(Number(path.slice(5)))} ${TOKEN}`);
  // STUB_NAME_FIELD: the name field, listed after FirstName as a Contact lists its own; STUB_NAME_TYPE its dataType.
  if (path === `/ui-api/object-info/${STUB_OBJECT}` && process.env.STUB_NAME_FIELD) { const f = process.env.STUB_NAME_FIELD; return { nameFields: ['FirstName', f], fields: { FirstName: { dataType: 'String', nameField: false }, [f]: { dataType: process.env.STUB_NAME_TYPE || 'String', nameField: true } } }; }
  // STUB_AUTO_FIELD: an autonumber beside Name and a formula, as a squawk's SquawkID__c is; UI API flags neither as such.
  if (path === `/ui-api/object-info/${STUB_OBJECT}` && process.env.STUB_AUTO_FIELD) { const ro = { dataType: 'String', createable: false, updateable: false, calculated: false }; return { nameFields: ['Name'], fields: { Id: ro, Name: { dataType: 'String', nameField: true, createable: true, updateable: true, calculated: false }, [process.env.STUB_AUTO_FIELD]: ro, Formula__c: { ...ro, calculated: true } } }; }
  // STUB_RECORDS: the records a Name read finds, made before the session started or after it (now).
  if (path.startsWith('/query?q=') && process.env.STUB_QUERY_FAILS) throw new lib.SfUiError('API_ERROR', 'stub: the Name query failed'); // as an unselectable field would
  if (path.startsWith('/query?q=') && process.env.STUB_RECORDS) {
    const asked = decodeURIComponent(path).match(/'[A-Za-z0-9]+'/g)?.map((x) => x.slice(1, 16)) ?? [];
    // A path is a file read at each query, so a test can give a CreatedDate it learns after the start; org time is skewed as s is.
    const list = JSON.parse(process.env.STUB_RECORDS.startsWith('/') ? require('node:fs').readFileSync(process.env.STUB_RECORDS, 'utf8') : process.env.STUB_RECORDS);
    const at = (made) => (made === 'before' ? '2000-01-01T00:00:00.000+0000' : made === 'after' ? new Date(Date.now() + (s.serverSkewMs ?? 0)).toISOString() : made);
    return { records: list.filter((r) => asked.includes(r.Id.slice(0, 15))).map(({ made, ...r }) => ({ ...r, CreatedDate: at(made) })) };
  }
  return answers[path];
};

// Apps: a page lands in Sales; openApp picks as the real one does and keeps the app on the session.
// Login As lands the new user's page in Sales again, as a user whose last-used app is Sales.
const APPS = [{ label: 'SF UI App', developerName: 'SfUi_App', id: '06m1', console: false }, { label: 'SF UI Console', developerName: 'SfUi_Console', id: '06m2', console: true }];
// Alias noapp: the app lookup fails, as a UI API error would.
lib.session.apps = async (s) => { if (s.noApp) throw new Error('UI API down'); return APPS; };
lib.session.currentApp = async (s) => {
  if (process.env.STUB_APP_LOADS) densities.splice(0, densities.length - 1); // the wait for the app outlasts the load, so the last density stands
  if (s.noApp) throw new Error('UI API down');
  if (s.alias === 'hungapp') return new Promise((ok) => { setTimeout(ok, 15_000, { label: 'Late', developerName: 'Late', id: '06mL' }).unref(); }); // an app read that answers after any test deadline
  if (s.alias === 'otherapp') return { id: undefined, reason: 'the page names the app 06mX' }; // one that is on no list of the user's
  return s.pageApp || { label: 'Sales', developerName: 'LightningSales', id: '06m0' };
};
lib.session.openApp = async (s, name) => {
  if (name === 'crash') throw new Error('stub: not an SfUiError');
  if (name === 'Unloaded') throw new lib.SfUiError('APP_NOT_OPENED', `${name} did not open: the app list was not read by the deadline`, { app: name }); // a cut, as at openApp's timeout
  const { console: _, ...app } = lib.session.pickApp(s.user === '005noapps' ? [] : APPS, name);
  s.app = s.pageApp = app;
  return app.developerName === 'SfUi_Console' ? { ...app, warning: 'stub warning' } : app; // as openApp returns a name that is also a label
};
// Tabs: openTab runs for real against a page where only SfUi_Vf exists; the page's url shows which name it navigated to.
// Places: each one a URL, and back returns to the one before, with a parameter that Lightning adds; component Popup is a window, which back closes.
const trail = [];
lib.go.go = async (s, { to, name }) => {
  const left = s.page.url();
  if (to === 'reload') return {};
  if (to !== 'back') trail.push(left);
  const url = to === 'back' ? `${trail.pop()}?ws=1` : name === 'Record' ? 'https://x/lightning/r/Stub__c/a0X5g00000NeWrEcAF/view' : `https://x/lightning/${to}/${name ?? ''}`;
  s.page.url = () => url;
  return to === 'back' && /Popup$/.test(left) ? { closed: left } : {};
};
const realOpenTab = lib.nav.openTab;
lib.nav.openTab = (s, tab, opts) => {
  if (process.env.STUB_PUSHSTATE) s.page.emit?.('framenavigated', s.page.mainFrame?.()); // Lightning rewrites the URL in place: no page load
  const main = { or: () => ({ first: () => ({ waitFor: async () => {} }) }), locator() { return this; }, count: async () => 1, ariaSnapshot: async () => 'tab main' };
  let at;
  const page = {
    url: () => at,
    evaluate: async () => null,
    goto: async (u) => { at = u; s.page.url = () => u; s.page.emit?.('framenavigated', s.page.mainFrame?.()); s.page.emit?.('domcontentloaded', s.page); }, // a reload of the same URL is heard too
    getByRole: (role) => (role === 'main' ? main : { waitFor: async () => {}, isVisible: async () => !at.endsWith('/lightning/n/SfUi_Vf') }),
  };
  return realOpenTab({ ...s, origin: 'https://x', page }, tab, opts);
};
// An object home that a custom page replaces: openList returns main with its warning, as nav does (any other object as before).
const realOpenList = lib.nav.openList;
lib.nav.openList = async (s, objectApiName, ...rest) => (objectApiName === 'CustomHome__c'
  ? { customHome: true, reloaded: true, warning: 'the home of CustomHome__c is a custom page and not a list', locator() { return this; }, count: async () => 1, ariaSnapshot: async () => 'custom home' }
  : realOpenList(s, objectApiName, ...rest));
// The New form opens, on a page loaded twice; Custom__c's New is overridden by a component, and so is every Edit.
lib.form.createRecord = async (s, objectApiName) => (objectApiName === 'Custom__c' ? { customForm: true, snapshot: 'stub' }
  : objectApiName === 'Slow__c' ? Promise.reject(Object.assign(new Error('Timeout 1 ms exceeded'), { name: 'TimeoutError', evidence: { reloaded: true } })) : { page: s.page, reloaded: true, missing: [], model: { fields: [] } });
lib.form.editRecord = async () => ({ customForm: true, snapshot: 'stub' });
// STUB_SAVES: the form tools and the list edits save, with no page. A create makes a0X5g00000NeWrEcAF; a list row is its record's Id. A Name of block, conflict, duplicate or held gives the next save that outcome (held: unchanged).
if (process.env.STUB_SAVES) {
  const form = (s, recordId) => ({ page: s.page, recordId, missing: [], model: { source: 'pageLayout', objectApiName: 'Stub__c', fields: [] } });
  lib.form.createRecord = async (s) => form(s);
  lib.form.editRecord = lib.form.editInline = async (s, recordId) => form(s, recordId);
  lib.form.setFields = async (f, values) => { f.next = values.Name; };
  lib.form.save = async (f) => {
    const { next } = f;
    f.next = undefined;
    if (['block', 'conflict', 'duplicate'].includes(next)) return { outcome: next === 'block' ? 'blocked' : next, toasts: [], fieldErrors: [], pageErrors: ['stub'] };
    return { outcome: 'saved', recordId: f.recordId ?? 'a0X5g00000NeWrEcAF', ...(next === 'held' && { unchanged: ['Name'] }), toasts: [], fieldErrors: [], pageErrors: [] };
  };
  require('../src/list').run = async (s, action, { row, rows }) => ({ action, ...(rows ? { recordIds: rows } : { recordId: row }) });
}
lib.session.pageErrors = async () => ({ errors: [] }); // sf_page_errors finds none
lib.discover.actions = async () => []; // the real one opens the record page; the stub opens none
lib.assert.fieldValue = async () => ({}); // sf_assert_field passes
lib.discover.formModel = async () => ({ fields: [] }); // the New form: the layout, no page
// sf_form_model with a recordId, or a scoped tool given only one, opens the record page: an id moves the page to it.
// 001SLOW00000000 opens after 1 s, so a test can cancel the call while it runs.
lib.nav.openRecord = async (s, recordId) => { if (recordId === '001SLOW00000000') await sleep(1000); if (lib.nav.isId(recordId)) { const to = `https://x/lightning/r/Stub__c/${recordId}/view`; s.page.url = () => to; return { recordId, objectApiName: 'Stub__c', url: to }; } }; // nav.openRecord's own shape
lib.discover.renderedPage = async () => undefined;
lib.session.resize = async (s, { width, height = 956 }) => (s.size = { width, height });
// STUB_DENSITY: what each read gives, in order, with commas between them, and the last one from then on; an empty one is null, hang never answers, and late answers Comfy after 700 ms.
const densities = (process.env.STUB_DENSITY ?? '').split(',');
lib.session.density = async () => { const said = densities.length > 1 ? densities.shift() : densities[0]; return said === 'hang' ? new Promise(() => {}) : said === 'late' ? sleep(700).then(() => 'Comfy') : said || null; };
lib.session.viewportOf = (s) => s.size ?? { width: 1470, height: 956 }; // sf_viewport reflows nothing
// sf_measure and sf_on_top read a fixed layout: a 200 px tall box, half in view.
const STUB_STYLES = { 'background-color': 'rgb(6, 106, 254)', position: 'sticky' };
// The contrast of .gradient cannot be told, and .pale fails it.
const STUB_CONTRAST = { '.gradient': { unknown: 'a gradient', text: 'Words' }, '.pale': { ratio: 1.6, needs: 4.5, ok: false, text: 'Words' } };
lib.layer.measure = async (scope, { styles = [], selector, control, contrast } = {}) => ({ count: 1, elements: [{ tag: 'h2', rect: { y: 40, height: 200 }, visible: 0.5, drawnOpacity: 1,
  ...(control && { control: { role: 'button', name: 'Save', named: true, disabled: false } }), ...(contrast && { contrast: STUB_CONTRAST[selector] ?? { ratio: 9.15, needs: 4.5, ok: true, text: 'Words' } }),
  ...(styles.length ? { styles: Object.fromEntries(styles.map((s) => [s, STUB_STYLES[s] ?? ''])) } : {}) }] });
// Tab never gets to "Out"; the focus on "Bare" does not show, and on "Ticking" and "Leaving" it cannot be told: the last one loses the focus.
lib.act.tabTo = async (page, scope, { key, to, shows: asked }) => {
  const control = { role: 'button', name: to.name ?? 'Save', named: true, disabled: false };
  if (to.name === 'Out' || to.selector === '#out') throw new lib.SfUiError('NOT_REACHED', 'stub', { presses: 9, stops: ['link "Home"'], control });
  const shows = { Bare: { focusShows: false }, Ticking: { focusShows: null, unknown: 'the page keeps changing around it' }, Leaving: { focusShows: null, unknown: 'the focus is elsewhere now', focusLost: true } }[to.name] ?? { focusShows: true };
  return { presses: 3, control, ...(asked && shows), given: { key, to } };
};
// Two boxes side by side, the first 40 px high and named as it was aimed; "Low" sits under the other. given: what the tool passed on.
lib.layer.relate = async (scope, aim, toScope, to) => {
  const box = (x, y) => ({ x, y, width: 100, height: 40, right: x + 100, bottom: y + 40 });
  return { count: 1, elements: [{ tag: 'button', label: aim.name, rect: box(0, aim.name === 'Low' ? 50 : 0) }], to: { tag: 'button', label: to.name, rect: box(110, 0) }, given: { to, placed: toScope !== scope, ...(toScope !== scope && { looked }) } };
};
lib.layer.onTop = async () => ({ onTop: true, visible: 0.5, box: { y: 40 } });
// sf_map_feature maps one page with one card and the help it renders; seconds counts the builds.
let builds = 0;
lib.navmap.build = async () => ({ seconds: builds += 1, rounds: [], pages: { Stub_Page: [{ component: 'card', componentName: 'c:card', tabs: ['Details'], tabsets: [] }] },
  components: { card: { children: ['help'], buttons: [], dialogs: [] }, help: { children: [], buttons: [], dialogs: [] } } });
// Who a user is for an access fail: the alias owner, a rep with a session-based set, anyone else, and one nobody can read.
lib.validity.actsAs = async (s, id) => {
  if (id === '005unread') throw new Error('stub: unread');
  const sets = { permissionSets: [], session: [] };
  return id.startsWith('005stub') ? { profile: 'Alias', ...sets } : id === '005rep' ? { profile: 'Rep', permissionSets: ['A'], session: ['S'] } : { profile: 'Other', ...sets };
};
// The pre-run check: a saved FlexiPage named Stale_Page has changed in the org, any other saved part has not.
const realCheck = lib.validity.check;
lib.validity.check = async (s, saved) => {
  if (saved?.page?.flexiPage === 'Api_Error_Page') throw new lib.SfUiError('API_ERROR', 'stub: the org refused the check');
  if (saved?.page?.flexiPage === 'Bug_Page') throw new TypeError('stub: a bug in the check');
  return checked(s, saved);
};
const checked = async (s, saved) => (saved?.page?.flexiPage === 'Stale_Page' ? { state: 'stale', stale: ['FlexiPage Stale_Page'] }
  : saved?.page || saved?.app || saved?.persona ? { state: 'valid' } : realCheck(s, saved));
// STUB_SNAP_ID: sf_page_snapshot reads a record page with this id, as a page left open by an earlier scenario would.
lib.act.mainOf = async () => ({ locator() { return this; }, ariaSnapshot: async () => 'main', evaluate: async () => ({ covered: [] }) });
const realRecordIdOf = lib.nav.recordIdOf;
lib.nav.recordIdOf = (url, tail) => process.env.STUB_SNAP_ID || realRecordIdOf(url, tail);
lib.discover.userId = async (s, user) => user;
lib.session.loginAs = async (s, userId) => {
  if (userId === '005fail') { s.loggedInAs = 'unknown'; throw new lib.SfUiError('WRONG_USER', 'stub: the page runs as someone else'); }
  s.user = userId; s.pageApp = undefined; s.loggedInAs = userId;
};
lib.validity.personaOf = async (s) => process.env.STUB_READ_PERSONA ? Promise.reject(new Error('personaOf asked again')) : s?.loggedInAs && { profile: 'Read Only', permissionSets: ['Probe_Read'] };
lib.session.whoAmI = async (s) => s.user || s.tokenUserId;
// Action Toast_Only opens no dialog and raises a toast, as a headless quick action does.
lib.action.launch = async (s, recordId, apiName) => (apiName === 'Toast_Only' ? { toasts: [{ type: 'success', title: 'Bumped' }] } : null);
// STUB_SAVE_MS: a scenario end that saves its route waits this long, so a test can cancel it or start the session again. STUB_SAVE_FAILS: its org read fails.
if (process.env.STUB_SAVE_FAILS) lib.validity.personaOf = async () => { throw new lib.SfUiError('API_ERROR', 'stub: 503'); };
// STUB_QUIT_MS: the browser takes this long to quit.
if (process.env.STUB_QUIT_MS) { const quit = lib.session.end; lib.session.end = async (s) => { await sleep(Number(process.env.STUB_QUIT_MS)); return quit(s); }; }
if (process.env.STUB_SAVE_MS) { const { personaOf } = lib.validity; lib.validity.personaOf = async (...a) => { await sleep(Number(process.env.STUB_SAVE_MS)); return personaOf(...a); }; }
