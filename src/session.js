'use strict';

// Session lifecycle: log in from a token, prove who the page runs as, switch user with Login As.
const { SfUiError, fetchCoded } = require('./errors');
const api = require('./api');
const wait = require('./wait');
const windows = require('./window');
const { recordToasts, newContext, lost } = require('./act');
const { setTimeout: sleep } = require('node:timers/promises');

// The core throws at load on a Node it does not support (below 22.10: webidl.util.markAsUncloneable), so say which
// Node, and blame it below sf-tester's engines floor; above, the load error is the cause (a missing dependency).
const NODE_FLOOR = Number(/\d+/.exec(require('../package.json').engines.node)[0]);
function loadCore(dir) {
  try { return require(dir); } catch (e) {
    if (e.code === 'MODULE_NOT_FOUND' && /'@salesforce\/core'/.test(e.message)) throw e;
    const node = process.versions.node;
    const major = Number(node.split('.')[0]);
    const next = major < NODE_FLOOR ? `sf-tester needs Node ${NODE_FLOOR} or later; on it, reinstall the sf CLI if this persists` : 'reinstall the sf CLI (npm install -g @salesforce/cli): this Node is new enough';
    throw Object.assign(new SfUiError('SF_CORE_LOAD_FAILED', `the sf CLI's @salesforce/core did not load on Node v${node}: ${e.message}. ${next}`, { node: `v${node}`, cause: e.message }), { cause: e });
  }
}
// The sf CLI's own @salesforce/core, found on PATH with no shell, so it reads auth the way that CLI wrote it;
// an installed @salesforce/core is the fallback.
function sfCore(env = process.env) {
  const fs = require('node:fs');
  const path = require('node:path');
  for (const dir of (env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const name of ['sf', 'sf.cmd']) {
      const bin = path.join(dir, name);
      if (!fs.existsSync(bin)) continue;
      // ponytail: npm's bin link (macOS, Linux) and npm's Windows shim dir; the .pkg and .exe installers are unverified.
      const cores = [path.join(path.dirname(fs.realpathSync(bin)), '..'), path.join(dir, 'node_modules', '@salesforce', 'cli')].map((p) => path.join(p, 'node_modules', '@salesforce', 'core'));
      const core = cores.find((c) => fs.existsSync(c));
      if (core) return loadCore(core);
    }
  }
  try { return loadCore('@salesforce/core'); } catch (e) {
    if (e.code === 'SF_CORE_LOAD_FAILED') throw e;
    throw new SfUiError('NO_SF_CLI', 'no sf CLI found on PATH: install it (npm install -g @salesforce/cli) and log in to the org, or npm install @salesforce/core beside sf-tester', {});
  }
}

// The browser Playwright drives: installed Google Chrome by default; SF_TESTER_BROWSER=chromium for Playwright's own
// Chromium (npx playwright-core install chromium here, for the pinned build), or another channel such as msedge.
const browserChannel = (env = process.env) => (env.SF_TESTER_BROWSER === 'chromium' ? undefined : env.SF_TESTER_BROWSER || 'chrome');

// A live token for an sf CLI alias, taken from the CLI's own @salesforce/core and never printed.
async function fromAlias(alias) {
  const { Org, StateAggregator } = sfCore();
  // The library reads alias.json once per process; this server outlives that, so reread it like each sf command does.
  StateAggregator.clearInstance();
  const org = await Org.create({ aliasOrUsername: alias }).catch(async (e) => {
    if (e.name !== 'NamedOrgNotFoundError') throw e;
    // Core reports an auth file it could not read (keychain locked, EACCES) as not found too; tell the two apart.
    const state = await StateAggregator.getInstance();
    const username = state.aliases.resolveUsername(alias);
    if (await state.orgs.hasFile(username)) {
      throw new SfUiError('AUTH_UNREADABLE', `${alias} has auth, but it could not be read (keychain or file access); try sf org display -o ${alias}`, { alias, username, cause: e.message });
    }
    throw new SfUiError('NO_AUTH', `no sf CLI alias or username ${alias} has auth here; check sf alias list`, { alias, cause: e.message });
  });
  const conn = org.getConnection();
  await conn.refreshAuth();
  return { instanceUrl: conn.instanceUrl, accessToken: conn.accessToken, username: org.getUsername() };
}

// An sf CLI alias's username; anything that is not an alias comes back as given.
async function aliasUsername(alias) {
  const { StateAggregator } = sfCore();
  StateAggregator.clearInstance();
  return (await StateAggregator.getInstance()).aliases.resolveUsername(alias);
}

// Org clock minus this one: the Date header counts whole seconds, so take its mid-second; good to about 1 s.
function skewFrom(res, sent, got) {
  const date = Date.parse(res.headers.get('date'));
  return date ? date + 500 - Math.round((sent + got) / 2) : undefined;
}

async function bearer(s, path, signal) {
  const sent = Date.now();
  const res = await fetchCoded(s.instanceUrl + path, { headers: { Authorization: `Bearer ${s.accessToken}` }, signal });
  s.serverSkewMs = skewFrom(res, sent, Date.now()) ?? s.serverSkewMs;
  if (!res.ok) throw new SfUiError('API_ERROR', `${path} answered ${res.status}`, { status: res.status });
  // An empty body or an HTML page (a proxy, a login interstitial) is not JSON: a coded error, as api.call gives. The signal's own
  // abort is not, and a body read that failed (a reset) keeps its own coded error.
  try { return await res.json(); } catch (e) { if (e instanceof SfUiError || ['TimeoutError', 'AbortError'].includes(e?.name)) throw e; throw new SfUiError('API_ERROR', `${path} answered ${res.status}, not JSON`, { status: res.status }); }
}

// The org's latest API version: the last entry /services/data/ lists.
async function latestVersion(s, signal) {
  const list = await bearer(s, '/services/data/', signal);
  const version = Array.isArray(list) ? list.at(-1)?.version : undefined;
  if (!version) throw new SfUiError('API_ERROR', '/services/data/ listed no API version', { body: (JSON.stringify(list) ?? '').slice(0, 200) });
  return version;
}

// Each browser's Chrome process, read at launch: once Chrome has gone, Playwright no longer hands it out.
const chromes = new WeakMap();
// ponytail: in-process internals, as Playwright's Electron client reads them; launchServer().process() is public.
function keepChrome(browser) {
  try { chromes.set(browser, browser._connection?.toImpl?.(browser)?.options?.browserProcess?.process); } catch { /* no handle: plain bounded close */ }
  return browser;
}

// The default screen of a 13-inch MacBook Air (13.6", 2560x1664 at its default scaling), in CSS px.
const VIEWPORT = { width: 1470, height: 956 };

// Not a sandbox, no trial expiry (a scratch org has one) and not a Developer Edition org is production. It runs like any
// other org, and sf_start says so: the developer chose it, and what a tester may do there is the agent file's rule.
const ORG_QUERY = 'SELECT IsSandbox, TrialExpirationDate, OrganizationType FROM Organization';
const VIEW_ALL_DATA_QUERY = 'SELECT PermissionsViewAllData FROM UserPermissionAccess';
// A token read's owner when that user lacks View All Data: its answers are the user's own access, not an admin's.
const readAs = (s) => (s?.viewAllData === false ? `${s.username ?? "the sf_start alias's user"}'s own access, through the sf_start alias's token: that user lacks View All Data, so this is not an admin's read` : null);
const isProduction = (org) => !org.IsSandbox && !org.TrialExpirationDate && org.OrganizationType !== 'Developer Edition';

// One deadline for sf_start's launch, login and app open, under CI replay's 180 s sf_start ceiling.
const START_MS = 150_000;

// A read that takes no timeout of its own ends at the deadline, as a TimeoutError naming what was not read.
const byDeadline = (p, deadline, what) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(Object.assign(new Error(`${what} was not read by the deadline`), { name: 'TimeoutError', read: true })), wait.left(deadline)); })]).finally(() => clearTimeout(t)); };

// A late read (byDeadline, or an error marked read, as sf_start's policy read) comes after Lightning loaded, so it is
// not called a page that never got there.
const startTimeout = (e, ms) => new SfUiError('START_TIMEOUT', `${e.read ? 'sf_start ran out of time after Lightning loaded' : 'the browser did not reach Lightning in time'}: ${e.message.split('\n')[0]}`, { ...e.evidence, deadlineMs: ms }); // a coded cut keeps its evidence (the app, the url it landed on)

// The pages a login goes through.
const LOGIN_PAGE = /\/(secur\/frontdoor\.jsp|servlet\/servlet\.su)/;
// The token's own login to the Lightning home. server.js redacts sid= from every result, so a goto error is safe.
const frontdoor = ({ instanceUrl, accessToken }) => `${instanceUrl}/secur/frontdoor.jsp?sid=${encodeURIComponent(accessToken)}&retURL=${encodeURIComponent('/lightning/page/home')}`;

// Errors in every window, newest 50, for pageErrors: a crash may show nothing on screen. Aura logs an uncaught one as
// console "Uncaught Error: ..."; an iframe without Aura (Visualforce, a widget) raises it.
function hear(s) {
  const keep = (message) => {
    s.errors.push({ message: String(message).slice(0, 500), at: new Date().toISOString() });
    if (s.errors.length > 50) { s.errors.shift(); s.dropped += 1; }
  };
  s.context.on('console', (m) => { if (m.type() === 'error') keep(m.text()); });
  s.context.on('weberror', (w) => { const e = w.error(); keep(`Uncaught ${e.name}: ${e.message}`); });
}

async function start({ instanceUrl, accessToken, username }, { headless = true, channel = browserChannel(), deadline = Date.now() + START_MS } = {}) {
  const budget = deadline - Date.now(); // what this start was given, for START_TIMEOUT's evidence
  const { chromium } = require('playwright-core');
  // The server's own exit kills Chrome; Playwright's signal handlers would wait on the updater's pipe instead.
  const browser = await chromium.launch({ channel, headless, timeout: wait.left(deadline), handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false }).catch((e) => {
    // Playwright's text for a headed launch on a host with no display (Linux: no XServer or $DISPLAY).
    if (!headless && /without having a XServer|Missing X server|\$DISPLAY|cannot open display/i.test(e.message)) throw new SfUiError('NO_DISPLAY', 'headed: true needs a display, and this host has none; start without headed, or run where a window can open', { headed: true });
    throw e.name === 'TimeoutError' ? startTimeout(e, budget) : e; // a launch that outlasts the deadline
  });
  try {
    keepChrome(browser);
    const context = await newContext(browser, { viewport: VIEWPORT });
    // Lightning's load event can pass Playwright's 30 s default with several browsers starting; 60 s matches its wait.
    context.setDefaultNavigationTimeout(60_000);
    const toasts = await recordToasts(context); // on from the first document, so every path's toasts are heard
    const page = await context.newPage();
    const s = { browser, context, page, instanceUrl, accessToken, username, toasts, errors: [], dropped: 0 };
    hear(s);
    await windows.track(s);
    const signal = AbortSignal.timeout(wait.left(deadline)); // a hung org answer ends the start at the deadline, as a TimeoutError
    const me = await bearer(s, '/services/oauth2/userinfo', signal);
    s.orgId = me.organization_id;
    s.tokenUserId = me.user_id;
    s.apiVersion = await latestVersion(s, signal);
    // The token owner's own View All Data, as verify reads it: false labels the token's reads (readAs); a failed read is null.
    const [[org], viewAllData] = await Promise.all([
      bearer(s, `/services/data/v${s.apiVersion}/query?q=${encodeURIComponent(ORG_QUERY)}`, signal).then((r) => r.records),
      bearer(s, `/services/data/v${s.apiVersion}/query?q=${encodeURIComponent(VIEW_ALL_DATA_QUERY)}`, signal).then((r) => r?.records?.[0]?.PermissionsViewAllData ?? null, () => null),
    ]);
    s.viewAllData = viewAllData;
    s.production = isProduction(org);
    await page.goto(frontdoor(s), { timeout: wait.left(deadline, 60_000) });
    await wait.lightning(page, { timeout: wait.left(deadline, 60_000) });
    s.origin = new URL(page.url()).origin;
    await byDeadline(assertIs(s, s.tokenUserId), deadline, "the page's user");
    return s;
  } catch (e) {
    await end({ browser }); // any failure after the launch closes it; past the updater's wake, within 5 s
    if (e.name === 'TimeoutError') throw startTimeout(e, budget);
    throw e;
  }
}

function whoAmI(s) {
  return windows.base(s).evaluate(() => $A.get('$SObjectType.CurrentUser.Id'));
}

async function assertIs(s, userId) {
  const actual = await whoAmI(s);
  if (actual.slice(0, 15) !== userId.slice(0, 15)) {
    throw new SfUiError('WRONG_USER', `page runs as ${actual}, expected ${userId}`, { actual, expected: userId });
  }
  return true;
}

// Login Access Policies, read from SecuritySettings with the token owner's session.
async function loginAsEnabled(s, { signal } = {}) {
  const xml = `<?xml version="1.0" encoding="utf-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:met="http://soap.sforce.com/2006/04/metadata"><soapenv:Header><met:SessionHeader><met:sessionId>${s.accessToken}</met:sessionId></met:SessionHeader></soapenv:Header><soapenv:Body><met:readMetadata><met:type>SecuritySettings</met:type><met:fullNames>Security</met:fullNames></met:readMetadata></soapenv:Body></soapenv:Envelope>`;
  const res = await fetchCoded(`${s.instanceUrl}/services/Soap/m/${s.apiVersion}`, { method: 'POST', headers: { 'Content-Type': 'text/xml', SOAPAction: '""' }, body: xml, signal });
  const body = await res.text();
  if (!res.ok) throw new SfUiError('API_ERROR', `readMetadata SecuritySettings answered ${res.status}`, { status: res.status });
  const flag = (name) => new RegExp(`<${name}>true</${name}>`).test(body);
  return { loginAs: flag('enableAdminLoginAsAnyUser'), forceRelogin: flag('forceRelogin') };
}

// Admin session becomes the target user for the whole browser context, then proves it.
// Browsers from one alias share one Salesforce session, so the others may fail their next record open.
// deadline bounds the policy read, which has no timeout of its own (undici waits 300 s).
async function loginAs(s, userId, { deadline = Date.now() + 60_000 } = {}) {
  // A policy read cut at the deadline is coded, so sf_login_as does not call it a locator timeout.
  const policy = await loginAsEnabled(s, { signal: AbortSignal.timeout(wait.left(deadline)) }).catch((e) => {
    if (e.name === 'TimeoutError') throw new SfUiError('API_ERROR', 'the Login As policy read (readMetadata SecuritySettings) did not answer by the deadline', { phase: 'policy' });
    // An alias not known to hold View All Data (a persona's, or its flag read failed) may not read it, as sf_start judges:
    // Login As needs an admin alias. A known admin's fault surfaces as is.
    if (s.viewAllData !== true && e instanceof SfUiError && e.code === 'API_ERROR') throw new SfUiError('API_ERROR', `${e.message.replace(/^API_ERROR: /, '')}: the session's user cannot read the Login As policy, so it cannot log in as another user; start the session with an admin's alias`, { ...e.evidence, phase: 'policy' });
    throw e;
  });
  if (!policy.loginAs) {
    throw new SfUiError('LOGIN_AS_DISABLED', 'tick "Administrators Can Log in as Any User" in Setup > Login Access Policies');
  }
  const back = encodeURIComponent('/lightning/page/home');
  const owner = (id) => String(id).slice(0, 15) === String(s.tokenUserId).slice(0, 15);
  // A Login As over an active one hangs on servlet.su, and "Log out as" ends the token's session too (L30): an empty
  // cookie jar plus frontdoor makes the page the token owner again, as sf_start does (20 of 20 on an org; no clear: 11 of 12).
  const reset = s.loggedInAs && !owner(s.loggedInAs);
  await windows.afresh(s);
  s.loggedInAs = 'unknown'; // a login that fails can leave the page on anyone
  delete s.keyPrefixes; // the objects the last user could see (discover.objectOf), not this one's
  if (reset) {
    await s.context.clearCookies();
    await s.page.goto(frontdoor(s), { timeout: wait.left(deadline) });
    await wait.lightning(s.page, { timeout: wait.left(deadline) });
  }
  if (!(reset && owner(userId))) {
    await s.page.goto(`${s.instanceUrl}/servlet/servlet.su?oid=${s.orgId}&suorgadminid=${userId}&retURL=${back}&targetURL=${back}`, { timeout: wait.left(deadline) });
    await wait.lightning(s.page, { timeout: wait.left(deadline) });
  }
  await assertIs(s, userId);
  s.loggedInAs = userId; // sf_start makes a new session, so this ends with it
  return s;
}

// The Lightning apps the page's user can open (UI API as that user); console from AppDefinition, which UI API lacks.
// ponytail: Lightning apps only; a Classic app is not offered.
async function apps(s) {
  const list = (await api.call(s, '/ui-api/apps?formFactor=Large')).apps.filter((a) => a.appId && a.type === 'Lightning');
  const consoles = (await api.call(s, `/query?q=${encodeURIComponent("SELECT DurableId FROM AppDefinition WHERE NavType = 'Console'")}`, { as: 'admin' })).records.map((r) => r.DurableId);
  return list.map((a) => ({ label: a.label, developerName: a.developerName, id: a.appId, console: consoles.includes(a.appId) }));
}

const fold = (x) => String(x ?? '').toLowerCase();
const distinct = (list, key) => list.filter((x, i) => list.findIndex((y) => fold(y[key]) === fold(x[key])) === i); // a repeated entry once, its first
// Edit distance of two names, case ignored, for the nearest real names to a wrong one.
function distance(a, b) {
  [a, b] = [fold(a), fold(b)];
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
// Each match's label and the components (host tags) it sits in, for an AMBIGUOUS that names the controls.
const controlsOf = (loc) => loc.evaluateAll((els) => els.map((n) => {
  const hosts = [];
  for (let r = n.getRootNode(); r.host && hosts.length < 3; r = r.host.getRootNode()) hosts.push(r.host.localName);
  return { label: (n.getAttribute('aria-label') || n.getAttribute('title') || n.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120), hosts };
}));
// A strict-mode click error as its first line and each element it matched, by Playwright's short "aka" locator (an
// SLDS button's HTML runs to hundreds of characters), for lastClick evidence. Playwright lists 10, then "...".
const lastClickOf = (e) => {
  const [head, ...rest] = String(e.message).split('\n');
  // The locator starts at the first " aka " after the tag's end that a getBy/locator call follows: a name, or any
  // attribute, can hold " aka getBy..." itself.
  const items = rest.map((l) => l.match(/^\s*(\d+)\) (.*?[>…]) aka ((?:getBy|locator\(|frameLocator|internal:).*)$/)).filter(Boolean)
    // A locator that is a position only (same-name buttons: .first(), .nth(1), past six a CSS :nth-child) keeps the
    // start of the button's HTML too.
    .map(([, i, html, aka]) => `${i}) ${aka.slice(0, 200)}${/\.(first|last)\(\)$|\.nth\(\d+\)$|:nth-(child|of-type)\(/.test(aka) ? ` ${html.slice(0, 120)}` : ''}`);
  return [head.trim(), ...items, ...(rest.some((l) => l.trim() === '...') ? ['...'] : [])].join(' ');
};

// A redraw can show two of one control for a moment, so two or more are counted again a second later, once.
const settledCount = async (page, loc) => { const n = await loc.count(); if (n < 2) return n; await page.waitForTimeout(1_000); return loc.count(); };

// The name-wins warning: hit, plus the other entries (by name, not reference, each once) whose label is the typed value.
function nameWins(hit, byLabel, typed, kind, key) {
  const others = byLabel.filter((x) => fold(x[key]) !== fold(hit[key]));
  if (!others.length) return hit;
  const names = distinct(others, key).map((x) => x[key]);
  return { ...hit, warning: `${typed} is also the label of ${kind}${names.length > 1 ? 's' : ''} ${names.join(', ')}; opened the ${kind} named ${hit[key]}. Pass ${names.join(' or ')} to open that one` };
}

// An app by developer name, else by label, any case: labels are not unique, so two label matches are AMBIGUOUS.
// APP_UNAVAILABLE lists the apps this user can open.
function pickApp(list, name) {
  const byName = list.find((a) => fold(a.developerName) === fold(name));
  const byLabel = distinct(list.filter((a) => fold(a.label) === fold(name)), 'id');
  if (byName) return nameWins(byName, byLabel, name, 'app', 'developerName');
  if (byLabel.length > 1) throw new SfUiError('AMBIGUOUS', `${byLabel.length} apps are labelled ${name}: name one by developerName`, { app: name, developerNames: byLabel.map((a) => a.developerName) });
  if (!byLabel.length) throw new SfUiError('APP_UNAVAILABLE', `${name} is not a Lightning app this user can open`, { app: name, apps: list.map(({ id, ...a }) => a) });
  return byLabel[0];
}

// The app the page is in: Lightning keeps it per browser as $Global.appContextId. /ui-api/apps/selected is the
// user's last-used app, which only the App Launcher saves, so it does not follow an app opened by URL.
async function currentApp(s, list) {
  // Empty for a few seconds after a page load: waited for up to 15 s, but not on a page with no Aura (no app there).
  const page = windows.base(s); // a Classic page in a window of its own names no app
  await page.waitForFunction(() => !window.$A || $A.get('$Global.appContextId'), null, { timeout: 15_000 }).catch(() => {}); // then read what is there
  const id = await page.evaluate(() => (window.$A ? $A.get('$Global.appContextId') : ''));
  list ||= await apps(s);
  const found = list.find((a) => a.id === id);
  if (found) return { label: found.label, developerName: found.developerName, id };
  // Lightning's own word for a user with no app; just after a Login As the page can still name the app of the user before.
  if (id && !list.length) return { label: undefined, developerName: undefined, id: 'USER_HAS_NO_APPS', reason: 'this user can open no Lightning app' };
  // After a Visualforce page Lightning can leave appContextId empty while its navigation bar still names the app
  // (F-flow-29): take the app by that label, the session's own first when two apps share it.
  const bar = (await page.locator('one-appnav .appName, .slds-context-bar__app-name').first().innerText({ timeout: 1_000 }).catch(() => '')).trim();
  const named = bar ? list.filter((a) => a.label === bar) : [];
  const app = named.find((a) => a.id === s.app?.id) || (named.length === 1 && named[0]);
  // After a Login As the page can still name the app of the user before; and a Classic app that shows in Lightning is on no list.
  if (!app) return { label: undefined, developerName: undefined, ...(id ? { id: undefined, reason: `the page names the app ${id}, which is not in this user's list of Lightning apps: a Classic app, or the app of the user before a login` } : { id }) };
  return { label: app.label, developerName: app.developerName, id: app.id, reason: 'Lightning does not name the app on this page: read from its navigation bar' };
}

// Opens an app in this browser by its URL, leaving the user's last-used app in the org as it was; kept as s.app.
async function openApp(s, name, { timeout = 60_000 } = {}) {
  const end = Date.now() + timeout; // the app list, goto and the wait share the caller's timeout
  const list = await byDeadline(apps(s), end, 'the app list').catch((e) => {
    throw e.name === 'TimeoutError' ? new SfUiError('APP_NOT_OPENED', `${name} did not open in ${timeout / 1000} s: ${e.message}`, { app: name }) : e;
  });
  const { id, warning } = pickApp(list, name);
  const notOpened = async () => {
    const seen = await s.page.evaluate(() => (window.$A ? $A.get('$Global.appContextId') : null)).catch(() => null);
    return new SfUiError('APP_NOT_OPENED', `${name} did not open in ${timeout / 1000} s: the page shows app ${seen || 'none'} at ${s.page.url()}`, { app: name, id, appContextId: seen, url: s.page.url() });
  };
  await windows.visit(s, `${s.origin}/lightning/app/${id}`, { timeout: wait.left(end) }).catch(async (e) => { throw e.name === 'TimeoutError' ? await notOpened() : e; });
  // Loaded once the URL has left /lightning/app/ for the app's first page and Lightning names the app; a console
  // app stays on /lightning with no slash after it, which wait.lightning's URL test never matches.
  const loaded = (want) => !location.pathname.startsWith('/lightning/app/') && window.$A && $A.get && $A.get('$SObjectType.CurrentUser.Id') && $A.get('$Global.appContextId') === want;
  await s.page.waitForFunction(loaded, id, { timeout: wait.left(end) }).catch(async (e) => {
    if (e.name !== 'TimeoutError') throw e;
    throw await notOpened();
  });
  s.app = await currentApp(s, list);
  return warning ? { ...s.app, warning } : s.app;
}

// sf-tester finds Lightning's own controls by their English names (Edit, Save, Upload Files, Done, Close...).
// ponytail: English UI only; another language throws here instead of a misleading NOT_FOUND further on.
async function requireEnglish(s) {
  const lang = await s.page.evaluate(() => (window.$A ? $A.get('$Locale.langLocale') : null));
  if (lang && !/^en/.test(lang)) throw new SfUiError('UNSUPPORTED_LANGUAGE', `the user's language is ${lang}; sf-tester finds Lightning's own controls by their English names`, { lang });
}

// The errors kept since the last call, oldest first, and how many older ones the cap dropped; reading clears both.
function pageErrors(s) {
  const out = { errors: s.errors.splice(0), dropped: s.dropped };
  s.dropped = 0;
  return out;
}

// A real resize: the page reflows to it, so a breakpoint or a narrower window can be measured. Height defaults to now.
async function resize(s, size) {
  await windows.resize(s, size);
  return s.page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
}

// The size a saved route sets on its first page; a popup opens with its own again. front: the page in front, a popup too.
const viewportOf = (s, { front = false } = {}) => (front ? s.page : windows.base(s)).viewportSize();

// The display density a page was drawn at; null when it does not say (a page with no Lightning has no $A), or went or closed.
// The config that Lightning starts a page with comes first: $Global.density is empty on most loads, and can go empty again.
const DENSITY = { VIEW_ONE: 'Comfy', VIEW_TWO: 'Compact' };
async function density(page) {
  const view = await page.evaluate(() => {
    if (!window.$A) return null;
    const config = Object.values(window.$A).find((v) => v?.oneConfig?.densitySetting);
    if (config) return config.oneConfig.densitySetting;
    try { return window.$A.get?.('$Global.density'); } catch { return null; } // Aura's own read, which a page still starting can refuse
  }).catch((e) => { if (!lost(e)) throw e; return null; });
  return DENSITY[view] ?? null;
}
// The density of the page that a call reads: call it before, and what it gives after. null when the page loaded again at another one between the
// two, or is too busy to say. A page still loading first says null, and then the later read stands, as it does when the call opens its page or
// ends in another window. The first read runs beside the call, so it holds nothing up.
function densityFrom(s, read, opens = false) {
  const page = windows.front(s);
  const before = opens ? null : read(page);
  before?.catch(() => {}); // told by the read after it
  return async () => {
    const [first, last] = await Promise.all([s.page === page ? before : null, read(s.page)]);
    return last === 'busy' || (first && first !== last) ? null : last;
  };
}

// Chrome exits, but the GoogleUpdater it woke (its own process group) holds Chrome's stdout and stderr, so close()
// waits until the updater quits, minutes later, and keeps this process alive. Give it 5 s first.
async function end(s) {
  const closed = s.browser.close();
  if (await Promise.race([closed.then(() => true), sleep(5_000)])) return;
  // Then release the pipes of a Chrome that has exited, so Playwright's cleanup runs; a live Chrome is left to show.
  const proc = chromes.get(s.browser);
  if (!proc || (proc.exitCode === null && proc.signalCode === null)) return;
  for (const pipe of proc.stdio || []) pipe?.destroy();
  await Promise.race([closed, sleep(5_000)]);
}

module.exports = { LOGIN_PAGE, START_MS, startTimeout, byDeadline, left: wait.left, sfCore, browserChannel, fromAlias, aliasUsername, latestVersion, ORG_QUERY, VIEW_ALL_DATA_QUERY, readAs, isProduction, hear, start, whoAmI, assertIs, loginAsEnabled, loginAs, apps, pickApp, nameWins, fold, distinct, distance, controlsOf, lastClickOf, settledCount, currentApp, openApp, requireEnglish, pageErrors, resize, viewportOf, DENSITY, density, densityFrom, keepChrome, end, skewFrom, VIEWPORT };
