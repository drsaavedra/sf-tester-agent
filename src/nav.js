'use strict';

// Navigation by URL; each function returns only once the page shows its loaded or its error state.
const { SfUiError } = require('./errors');
const { requireEnglish, nameWins, fold, distinct, distance, controlsOf, lastClickOf } = require('./session');
const api = require('./api');
const A = require('./anchors');
const { unxml } = require('./xml');
const { ID } = require('../automation-scan/criteria');
const { floored } = require('./wait');
const windows = require('./window');
const { knowCustomHome } = require('./act');

// A tool argument that goes into a page URL is one path segment: a slash or a ? would open another page.
const segment = (...values) => { for (const v of values) if (v !== undefined && !/^\w+$/.test(v)) throw new SfUiError('BAD_ARGS', `not an id or an API name: ${v}`, { value: v }); };

// Report or Dashboard, for the id of one.
const reportOf = (id) => ({ '00O': 'Report', '01Z': 'Dashboard' }[String(id).slice(0, 3)]);

// A report or a dashboard has no record page, so a tool that works on one names what does.
const recordOnly = (id) => { if (reportOf(id)) throw new SfUiError('BAD_ARGS', `${id} is a ${reportOf(id)}, which has no record page: open it with sf_open_record, then pass the frame that returns in place of recordId`, { recordId: id }); };

// Loaded = the highlights panel renders, or the record home draws and no panel follows within PANEL_MS (a template
// with none: highlights false); failed = the flexipage error card, which comes with the record home.
const PANEL_MS = 5_000; // the panel came 0 to 0.3 s after the record home, cold page included (measured on sfui-pool-2)
// The page moves focus to body 0.5 to 1.5 s after the panel (measured, DevHub2); a popup opened before that closes.
const FOCUS_MS = 3_000;
async function openRecord(s, recordId, { objectApiName, timeout = 60_000 } = {}) {
  segment(recordId, objectApiName);
  recordOnly(recordId);
  const path = `/lightning/r/${objectApiName ? `${objectApiName}/` : ''}${recordId}/view`;
  await windows.visit(s, s.origin + path, { timeout });
  const loaded = s.page.locator(`${A.highlights}, ${A.pageError}`).first();
  const home = s.page.locator(`${A.recordHome} > *`).locator('visible=true').first();
  await loaded.or(home).first().waitFor({ state: 'visible', timeout }).catch((e) => {
    if (e.name !== 'TimeoutError') throw e;
    throw new SfUiError('NO_HIGHLIGHTS', `${recordId}'s page drew no record page and no error card within ${timeout} ms: a slow page, or an object the user cannot read`, { recordId, url: s.page.url() });
  });
  const highlights = await loaded.waitFor({ state: 'visible', timeout: PANEL_MS }).then(() => true, (e) => { if (e.name !== 'TimeoutError') throw e; return false; });
  if (await s.page.locator(A.pageError).first().isVisible()) {
    const text = (await s.page.locator(A.pageError).first().innerText()).slice(0, 200);
    throw new SfUiError('RECORD_UNAVAILABLE', `${recordId} did not load`, { recordId, text });
  }
  // act.recordToasts' init script sets the flag; a page that never moves focus goes on after FOCUS_MS.
  await s.page.waitForFunction(() => window.__sfUiPageFocus, null, { timeout: FOCUS_MS }).catch((e) => { if (e.name !== 'TimeoutError') throw e; });
  // Lightning shows a 15-character id as its 18-character form.
  await s.page.waitForURL(new RegExp(`/lightning/r/[^/]+/${recordId}\\w{0,3}/view`), { timeout });
  await requireEnglish(s); // every record-page tool comes through here
  const [, object] = new URL(s.page.url()).pathname.match(/\/lightning\/r\/([^/]+)\//);
  return { recordId, objectApiName: object, url: s.page.url(), ...(!highlights && { highlights: false }) };
}

const SPLIT = 'Select an item from this list to open it.'; // the split view's list pane: in main (Sales), not (SF UI App)
const splitPane = (page, { includeHidden } = {}) => page.getByRole('grid', { name: SPLIT, exact: true, includeHidden });
// Main's own list is never read through a console's side panel: this is the one place that keeps them apart.
const mainPane = (page, opts) => splitPane(page, opts).and(page.locator(`:not(${A.consoleBeside} *)`));
// What a list shows in each display, with rows or none: its grid, a Kanban column "Fruit (1)", or the split pane.
function displays(page, gridName) {
  const main = page.getByRole('main');
  // An Event list's <table> grid has no name (measured on sfui-s4-map): main's title "Events My Upcoming Events" names
  // it, by a part of the title that is the label whole (not "Upcoming Events" inside "My Upcoming Events").
  const titled = typeof gridName === 'string' && main.filter({ has: page.getByRole('heading', { level: 1 }).getByText(gridName, { exact: true }) }).locator('table[role=grid]:not([aria-label])');
  const grid = main.getByRole('grid', gridName ? { name: gridName, exact: true } : {});
  return {
    Table: (titled ? grid.or(titled) : grid).filter({ visible: true }).or(main.getByRole('heading', { name: 'Nothing to see here' })).first(),
    Kanban: main.getByRole('heading', { level: 2, name: /\(\d+\+?\)$/ }).or(main.getByText(/^You don't have any /)).first(),
    // An empty split view hides its pane and says so: Recently Viewed (sfui-s4-flow), a named list (sfui-s4-map).
    'Split View': mainPane(page).filter({ visible: true }).or(main.getByRole('heading', { name: 'No record selected' }))
      .or(emptySplit(main)).first(),
  };
}
// "No items to display." also shows under an empty Event table: it is the split view's only beside its hidden pane,
// in main or, in the SF UI App, outside it with the pane (measured). A switch keeps the other display's text hidden,
// and a hidden pane beside a shown table (measured): the shown text, with no table shown in main.
const emptySplit = (main) => main.getByText(/^You haven't viewed any .+ recently\.$/)
  .or(main.page().locator('body').filter({ has: mainPane(main.page(), { includeHidden: true }) })
    .filter({ hasNot: main.locator('table').filter({ visible: true }) }).getByText('No items to display.', { exact: true }).filter({ visible: true })).first();
// The display a list page shows now, or undefined while none has rendered.
async function displayOf(page, gridName) {
  for (const [name, at] of Object.entries(displays(page, gridName))) if (await at.isVisible()) return name;
  return undefined;
}

// The list in any display, or the list's own error card, which ends the wait as LIST_UNAVAILABLE. That card stands in
// place of the list: inside main on the org, or a page with no main; one elsewhere or beside a rendered list is not it.
async function listShown(s, what, timeout, gridName) {
  const end = Date.now() + timeout;
  const main = s.page.getByRole('main');
  const inMain = main.getByRole('heading', { name: 'Something went wrong' }).first();
  const failed = inMain.or(s.page.locator('body:not(:has(main, [role=main]))').getByRole('heading', { name: 'Something went wrong' })).first();
  const shown = Object.values(displays(s.page, gridName)).reduce((a, b) => a.or(b)).first();
  await shown.or(failed).first().waitFor({ timeout });
  // A card on a page with no main counts once the page has finished loading: no main 3 s on (Lightning mounts it late).
  if (!(await shown.or(inMain).first().isVisible()) && (await main.first().waitFor({ timeout: Math.max(1, Math.min(3_000, end - Date.now())) }).then(() => true, () => false))) {
    await shown.or(inMain).first().waitFor({ timeout: Math.max(1, end - Date.now()) });
  }
  if ((await failed.isVisible()) && !(await shown.isVisible())) throw new SfUiError('LIST_UNAVAILABLE', `${what} did not load`, { what, url: s.page.url() });
}

// A list page has loaded when it shows the list in any display; Lightning's error card means it never will. Kanban and
// Split View do not carry the list's label, so for them the URL must name the list (listViews: the names it may take).
async function listLoaded(s, what, timeout, gridName, listViews, home) {
  const end = Date.now() + timeout; // one deadline: the custom home read may use most of it
  const main = s.page.getByRole('main');
  const failed = s.page.getByRole('heading', { name: 'Something went wrong' });
  await main.or(failed).first().waitFor({ timeout }); // the error card has no main
  await requireEnglish(s); // Aura is up once either renders
  // home: the custom home read of an object home. Custom: the page as it is, whatever it shows (a card "Items (3)").
  const custom = home && await home.answer;
  if (custom === true) {
    if (!(await main.first().isVisible())) throw new SfUiError('LIST_UNAVAILABLE', `${what} did not load`, { what, url: s.page.url() }); // the error card
    await main.getByRole('heading').or(main.getByRole('button')).first().waitFor({ timeout: Math.max(1, Math.min(CUSTOM_MS, end - Date.now())) }).catch((e) => { if (e.name !== 'TimeoutError') throw e; });
    if (await main.getByRole('heading', { name: 'Something went wrong' }).first().isVisible()) throw new SfUiError('LIST_UNAVAILABLE', `${what} did not load`, { what, url: s.page.url() }); // the card in main
    knowCustomHome(s.page);
    return Object.assign(main, { customHome: true, warning: `the home of ${home.object} is a custom page and not a list: the snapshot is that page; go on with sf_click and sf_fill` });
  }
  await listShown(s, what, Math.max(1, end - Date.now()), gridName).catch((e) => {
    const unread = home && e.name === 'TimeoutError' && homeUnread(s, home, custom);
    throw unread ? new SfUiError('LIST_UNAVAILABLE', `${what} did not load in ${timeout} ms, and whether its home is a custom page could not be read`, { what, url: s.page.url(), ...unread }) : e;
  });
  const shown = await displayOf(s.page, gridName);
  if (shown === 'Table') return main;
  const at = new URL(s.page.url()).searchParams.get('filterName');
  if (listViews && !listViews.includes(at)) throw new SfUiError('LIST_UNAVAILABLE', `${what} did not load: the page shows ${at} as ${shown}`, { what, display: shown, url: s.page.url() });
  if (shown !== 'Split View' || await emptySplit(main).isVisible()) return main;
  // "No record selected" renders before the pane, or an empty list's text (SF UI App, measured): wait for either, else
  // the caller's snapshot holds no rows (main as before).
  const pane = mainPane(s.page).filter({ visible: true }).first();
  return pane.or(emptySplit(main)).filter({ visible: true }).first().waitFor({ timeout: Math.min(timeout, 10_000) }).then(async () => ((await pane.isVisible()) ? pane : main),
    () => Object.assign(main, { warning: 'the list shows as Split View but its list pane did not render: the snapshot is the main area, not rows' }));
}

// A list view's list-info, its labels as the page shows them: list-info escapes the list's and its columns' (Today&#39;s
// Agenda, Start Date &amp; Time, sfui-s4-map).
async function listInfo(s, objectApiName, listViewApiName) {
  const info = await api.call(s, `/ui-api/list-info/${objectApiName}/${encodeURIComponent(listViewApiName)}`);
  return { ...info, label: info.label && unxml(info.label), ...(info.displayColumns && { displayColumns: info.displayColumns.map((c) => ({ ...c, label: c.label && unxml(c.label) })) }) };
}

const CUSTOM_MS = 5_000; // a custom home's first heading or button in main
// A custom home: the describe's desktop Tab override (readMetadata shows a namespaced org's own as Default, PD-2208).
// Read once per session and object as true or false; a failed read answers its Error and is not kept.
function customHome(s, objectApiName, timeout) {
  const m = (s.customHomes ??= new Map());
  if (!m.has(objectApiName)) {
    m.set(objectApiName, require('./verify').describeOf({ s, api, signal: AbortSignal.timeout(Math.max(1, timeout)) }, objectApiName)
      .then((d) => (d?.actionOverrides ?? []).some((o) => fold(o.name) === 'tab' && fold(o.formFactor) === 'large'))
      .catch((e) => { m.delete(objectApiName); return e; }));
  }
  return { object: objectApiName, answer: m.get(objectApiName) };
}
// What a home that did not show says of that read: its failure. A "not custom" is dropped, as a Tab override can have been
// deployed since, so the next open reads again.
function homeUnread(s, home, custom) {
  if (custom === false) s.customHomes.delete(home.object);
  return custom instanceof Error ? { overridesUnread: custom.message } : null;
}

// A console app lists an object of its navigation bar in a panel beside the open tab, outside main, and the URL stays
// that tab's (measured); any other object opens as a tab of its own.
const consolePanel = (page) => page.locator(A.consolePanel).filter({ visible: true }).first();
// The list opened last in a console while main does not show it: { objectApiName, view (its label), title, panel }. sf_list is
// held to it until the page has left, which a reload has not: the same tabs come back. A window over the page has none.
const pageNow = (s) => s.page.evaluate(() => ({ born: performance.timeOrigin, reload: performance.getEntriesByType('navigation')[0]?.type === 'reload' }));
const watched = new WeakSet(); // pages whose loads are read
async function hold(s, opened) {
  s.panelList = Object.assign(opened, { page: s.page, born: (await pageNow(s)).born });
  if (watched.has(s.page)) return;
  watched.add(s.page);
  // Each page is read as it loads: once a reload follows, nothing on it tells that another page stood between.
  s.page.on('domcontentloaded', () => { held(s).catch(() => {}); });
}
async function held(s) {
  if (s.panelList?.page !== s.page) return null;
  const { born, reload } = await pageNow(s);
  if (born !== s.panelList?.born && !reload) s.panelList = null; // ?.: a read beside this one let it go
  return s.panelList;
}
// A side panel's title, and the panel for as long as it shows that list.
async function titled(s, panel) {
  const title = (await panel.getByRole('heading', { level: 1 }).innerText()).replace(/\s+/g, ' ').trim();
  return { title, panel: panel.filter({ has: s.page.getByRole('heading', { level: 1, name: title, exact: true }) }) };
}
const PANEL_WAY = 'there sf_list takes only open. For its other actions, hide the panel with sf_click "Split view mode", then open the list again';
// A console whose blank page was loaded a second time says so with whatever the call ends in, its error too.
async function tellReload(s, call) {
  s.reloaded = false;
  try {
    const got = await call();
    return s.reloaded ? Object.assign(got, { reloaded: true }) : got;
  } catch (e) { throw s.reloaded ? Object.assign(e, { evidence: { ...e.evidence, reloaded: true } }) : e; }
}
const TABS_MS = 5_000; // a console brings back its tabs up to 2 s after its panel drew (measured), and has none after that
const BLANK_MS = 8_000; // a console drew its panel or a tab 1 to 3 s after its page loaded
// A console's side panel when it shows the asked list, or null when main does (or no console is open). Main can hold
// another list beside the panel, so it counts only while the URL names the one asked for (listViews: its names).
async function inConsolePanel(s, objectApiName, label, timeout, home, listViews) {
  const end = Date.now() + timeout;
  let custom;
  if (home) home.answer.then((v) => { custom = v; });
  const main = s.page.getByRole('main');
  const failed = s.page.getByRole('heading', { name: 'Something went wrong' });
  const tabs = s.page.locator(A.consoleTabs);
  // Attached: a console with no open tab has an empty main, and a collapsed panel does not show.
  await main.or(failed).filter({ visible: true }).or(tabs).first().waitFor({ state: 'attached', timeout });
  if (!(await tabs.count())) return null;
  const at = { objectApiName, view: label, title: `${objectApiName} ${label || 'home'}` };
  await hold(s, at); // before a read or a wait below can fail
  // An object the UI API does not serve answers 400 (Dashboard) and has no label to match a panel by: main decides.
  const { labelPlural: plural } = await api.call(s, `/ui-api/object-info/${objectApiName}`).catch((e) => { if (e.evidence?.status !== 400) throw e; return {}; });
  const ofObject = consolePanel(s.page).filter({ has: s.page.getByRole('button', { name: `Select a List View: ${plural}`, exact: true }) });
  const panel = ofObject.filter({ has: s.page.getByRole('heading', { level: 1, name: label && `${plural} ${label}`, exact: true }) });
  const drawn = splitPane(panel).getByRole('row').or(panel.getByText(/^(No items to display\.|You haven't viewed any .+ recently\.)$/)).filter({ visible: true }).first();
  const own = Object.values(displays(s.page, label)).reduce((a, b) => a.or(b)).or(failed).first();
  // A console can stay blank, with no tab and an empty panel, however long one waits; a reload draws it (measured).
  let blankAt = Date.now() + BLANK_MS;
  let bareAt;
  for (; Date.now() < end; await s.page.waitForTimeout(250)) {
    await requireEnglish(s); // the panel is found by its English label
    const blank = !(await tabs.getByRole('tab').or(tabs.locator('.navexSplitViewWrapper').getByRole('heading')).or(main.getByRole('heading')).count());
    if (custom === true && !blank) return null;
    if (blank && Date.now() > blankAt) {
      await windows.load(s, (left) => s.page.reload({ timeout: left }), Math.max(1, end - Date.now()));
      blankAt = Infinity; // once
      s.reloaded = true;
    }
    const [ownShown, panelShown] = [await own.isVisible(), await drawn.isVisible()];
    // The page's own location, read after the list: page.url() can lag it, and name the object asked for a moment longer.
    const [path, view] = await s.page.evaluate(() => [window.location.pathname, new URLSearchParams(window.location.search).get('filterName')]);
    // A home's URL names no view or any: it is main's unless the panel lists the object. With no open tab the list is drawn
    // in the full panel: one outside it is what the page showed last (measured), and a pane in it is still the side panel's.
    if (ownShown && path.startsWith(`/lightning/o/${objectApiName}/`) && ((await s.page.locator(A.consoleTab).count()) || (await own.and(s.page.locator(`${A.inFullPanel}:not([aria-label="${SPLIT}"])`)).count()))
      && (listViews ? listViews.includes(view) : !(await ofObject.isVisible()))) return null;
    if (panelShown) bareAt ??= Date.now() + TABS_MS;
    // Until its tabs are restored, first at /lightning, a press in the panel can open behind them (measured).
    if (panelShown && ((await tabs.getByRole('tab').count()) ? path !== '/lightning' && !(await tabs.getByRole('tab', { name: 'Loading...', selected: true }).count()) : Date.now() > bareAt)) {
      Object.assign(at, await titled(s, panel));
      at.view = at.title.slice(plural.length + 1);
      return at.panel;
    }
  }
  throw new SfUiError('LIST_UNAVAILABLE', `the console showed ${objectApiName} ${label || 'home'} neither in a tab nor in its side panel within ${timeout} ms`, { objectApiName, url: s.page.url(), ...(home && homeUnread(s, home, custom)) });
}

// An object's list view by its API name (DeveloperName), or the object's home page when none is given.
// A list-info 404 falls back to the one view that pickName finds (name any case, label, name after ns__).
const openList = (s, ...args) => tellReload(s, () => goToList(s, ...args));
async function goToList(s, objectApiName, listViewApiName, { timeout = 60_000 } = {}) {
  segment(objectApiName);
  const typed = listViewApiName;
  let info, warning;
  if (typed) {
    const unavailable = (e, more) => new SfUiError('LIST_UNAVAILABLE', `${objectApiName} has no list view ${typed} for this user`, { objectApiName, listViewApiName: typed, status: e.evidence && e.evidence.status, ...more });
    info = await listInfo(s, objectApiName, typed).catch((e) => ({ missing: e }));
    if (info.missing) {
      if (info.missing.evidence?.status !== 404) throw unavailable(info.missing);
      // On the 404 only: the one list view whose full name, else label, else name after ns__ is the typed name.
      const views = await listViews(s, objectApiName).catch((r) => r);
      if (!Array.isArray(views)) throw unavailable(info.missing, { listViewsUnread: views.message });
      const { hit, matches } = pickName(views, typed, 'apiName', 'list view');
      if (!hit) throw unavailable(info.missing, { listViews: nearest(views, typed), listViewCount: views.length, ...(matches && { matches: matches.map((v) => v.apiName) }) });
      listViewApiName = hit.apiName;
      info = await listInfo(s, objectApiName, listViewApiName).catch((e) => { throw unavailable(e); });
      warning = `${typed} is not a list view API name; opened ${listViewApiName} (${hit.label})${hit.warning ? `; ${hit.warning}` : ''}`;
    }
  }
  const home = !listViewApiName && customHome(s, objectApiName, timeout); // read beside the navigation
  await windows.visit(s, `${s.origin}/lightning/o/${objectApiName}/${listViewApiName ? `list?filterName=${encodeURIComponent(listViewApiName)}` : 'home'}`);
  const end = Date.now() + timeout;
  const views = info && [listViewApiName, info.listReference?.listViewApiName, info.listReference?.id];
  const panel = await inConsolePanel(s, objectApiName, info && info.label, timeout, home, views);
  const main = panel || await listLoaded(s, `${objectApiName} ${listViewApiName || 'home'}`, Math.max(1, end - Date.now()), info && info.label, views, home);
  if (panel) Object.assign(main, { consolePanel: true, warning: `the list shows in the console's side panel, beside the open tab, whose url this is: ${PANEL_WAY}` });
  else s.panelList = null;
  if (warning) main.warning = main.warning ? `${warning}; ${main.warning}` : warning;
  return main;
}

// The 20 list views nearest the typed value by name or label, in the list's own order.
function nearest(views, typed) {
  const far = (v) => Math.min(distance(v.apiName, typed), distance(v.label, typed));
  return views.length <= 20 ? views : views.map((v, i) => [far(v), i]).sort((a, b) => a[0] - b[0]).slice(0, 20).sort((a, b) => a[1] - b[1]).map(([, i]) => views[i]);
}

// An object's list views this user can see, API name and label, read once on a list-info 404.
async function listViews(s, objectApiName) {
  const { lists = [] } = await api.call(s, `/ui-api/list-ui/${objectApiName}?pageSize=2000`);
  return lists.map((l) => ({ apiName: l.apiName, label: l.label && unxml(l.label) }));
}

// A record's related list by relationship name (Contacts, Opportunities, Things__r); the record page names the object.
async function openRelatedList(s, recordId, relationshipApiName, { timeout = 60_000 } = {}) {
  const { objectApiName } = await openRecord(s, recordId, { timeout });
  // An unknown relationship can render an empty page rather than the error card, so it is checked first.
  const { childRelationships = [] } = await api.call(s, `/ui-api/object-info/${objectApiName}`);
  if (!childRelationships.some((r) => r.relationshipName === relationshipApiName)) {
    throw new SfUiError('LIST_UNAVAILABLE', `${objectApiName} has no related list ${relationshipApiName}`, { objectApiName, relationshipApiName, url: s.page.url() });
  }
  await windows.visit(s, `${s.origin}/lightning/r/${objectApiName}/${recordId}/related/${encodeURIComponent(relationshipApiName)}/view`);
  return listLoaded(s, `${relationshipApiName} of ${recordId}`, timeout);
}

// The pages a nav-items list opens at /lightning/n/<name> as { name, label } (an sObject tab opens elsewhere): every one
// a name or label can pick, and the custom ones a miss lists.
const navPages = (items) => items.filter((i) => i.pageReference?.type === 'standard__navItemPage' && i.pageReference.attributes?.apiName);
const asTab = (i) => ({ name: i.pageReference.attributes.apiName, label: i.label ?? '' });
const pagesOf = (items) => navPages(items).map(asTab);
const tabsOf = (items) => navPages(items).filter((i) => i.custom === true).map(asTab);

// Every nav item this user can open, read as the user, 100 per page: nextPageUrl is a full /services/data/vXX.X path, and
// api.call adds that prefix itself. The whole read gives up after within ms, since openTab waits on it before every open.
async function navItems(s, { within = 5_000 } = {}) {
  let over = false; // a read that lost the race asks for no further page
  const read = async () => {
    const items = [];
    for (let path = '/ui-api/nav-items?formFactor=Large&pageSize=100'; path && !over;) {
      const page = await api.call(s, path);
      items.push(...page.navItems);
      path = page.nextPageUrl && page.nextPageUrl.replace(/^\/services\/data\/v[\d.]+/, '');
    }
    return items;
  };
  let timer;
  try {
    return await Promise.race([read(), new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error(`the nav-items list did not answer in ${within / 1000} s`), { slow: true })), within); })]);
  } finally {
    clearTimeout(timer);
    over = true;
  }
}

const API_NAME = /^[A-Za-z][\w-]*$/; // a value that can be a tab's API name, standard-ActionHub included
const NS = /^[A-Za-z]\w*?__(?=.)/; // a managed package's namespace prefix on a name, to its first __ (Apttus_Config2__)
// One entry of list by a typed value, any case: its full name (key), else its label, else its name after ns__.
// { hit, by } with nameWins' warning on a name hit, { matches, by } when two tie at the first level that has any, or {}.
function pickName(list, typed, key, kind) {
  const byLabel = distinct(list.filter((x) => fold(x.label) === fold(typed)), key);
  const full = list.find((x) => fold(x[key]) === fold(typed));
  if (full) return { hit: nameWins(full, byLabel, typed, kind, key), by: 'name' };
  if (byLabel.length) return byLabel.length > 1 ? { matches: byLabel, by: 'label' } : { hit: byLabel[0], by: 'label' };
  const bare = distinct(list.filter((x) => NS.test(x[key]) && fold(x[key].replace(NS, '')) === fold(typed)), key);
  if (!bare.length) return {};
  return bare.length > 1 ? { matches: bare, by: 'prefix' } : { hit: bare[0], by: 'prefix' };
}
// A tab by pickName: two at one level are AMBIGUOUS, none is TAB_UNAVAILABLE with the tabs to pick from.
function pickTab(items, tab) {
  const { hit, matches, by } = pickName(pagesOf(items), tab, 'name', 'tab');
  if (hit) return by === 'prefix' ? { ...hit, warning: `${tab} has no namespace prefix; opened the tab named ${hit.name}` } : hit;
  if (matches) {
    const why = by === 'label' ? `labelled ${tab}: name one by its API name` : `named ${tab} after a namespace prefix: name one with its prefix`;
    throw new SfUiError('AMBIGUOUS', `${matches.length} tabs are ${why}`, { tab, names: matches.map((t) => t.name) });
  }
  // The label of an sObject tab: not a custom tab, but the object's list opens through sf_open_list.
  const object = items.find((i) => i.pageReference?.type === 'standard__objectPage' && fold(i.label) === fold(tab))?.pageReference.attributes?.objectApiName;
  throw new SfUiError('TAB_UNAVAILABLE', `${tab} is not a tab this user can open${object ? `; it is the ${object} object tab: open it with sf_open_list` : ''}`, { tab, tabs: tabsOf(items), ...(object && { objectTab: object }) });
}

// A custom tab by its API name or label, read from the list first: one navigation, or two when the first list read fails.
// Returns main and { name, label } (label null, with labelReason, when the list fails or lacks it); a VF tab is an iframe.
async function openTab(s, tab, { timeout = 60_000 } = {}) {
  if (/^\.+$/.test(tab)) throw new SfUiError('BAD_ARGS', `not a tab: ${tab}`, { tab }); // the URL parser would read it as a step up
  const go = async (name) => {
    await windows.visit(s, `${s.origin}/lightning/n/${encodeURIComponent(name)}`);
    const main = s.page.getByRole('main');
    const missing = s.page.getByRole('heading', { name: "Page doesn't exist" });
    await main.or(missing).first().waitFor({ timeout });
    await requireEnglish(s);
    // A missing tab also shows a main first, and its error heading about 0.3 s later. ponytail: a fixed 3 s settle;
    // a per-kind loaded signal (the VF iframe, the component) would end it sooner.
    await missing.waitFor({ timeout: 3_000 }).catch(() => {});
    if (await missing.isVisible()) throw new SfUiError('TAB_UNAVAILABLE', `${name} is not a tab this user can open`, { tab: name, url: s.page.url() });
    return main;
  };
  const read = () => navItems(s).then((items) => ({ items }), (e) => ({ reason: e.message, slow: e.slow })); // a list that cannot be read costs the label, not the open
  const fromList = async (items, tried) => { // tried: the TAB_UNAVAILABLE of the typed value's own navigation, when it was made
    let hit;
    try { hit = pickTab(items, tab); } catch (miss) {
      // A miss may still open by URL, but only a value that can be an API name and was not already tried; an ambiguous label never does.
      if (tried) miss.evidence = { ...tried.evidence, ...miss.evidence };
      if (miss.code !== 'TAB_UNAVAILABLE' || !API_NAME.test(tab) || tried) throw miss;
      const main = await go(tab).catch((e) => { throw e.code === 'TAB_UNAVAILABLE' ? Object.assign(miss, { evidence: { ...e.evidence, ...miss.evidence } }) : e; });
      return { main, tab: unlisted("the tab is not in this user's nav items") };
    }
    // A listed tab whose page does not open.
    const listed = (x) => new SfUiError('TAB_UNAVAILABLE', `${hit.name} is in this user's tabs, but its page did not open`, { ...x.evidence, tabs: tabsOf(items) });
    if (tried && hit.name === tab) throw listed(tried); // the same URL already failed, and the URL is case-sensitive
    const main = await go(hit.name).catch((x) => { throw x.code === 'TAB_UNAVAILABLE' ? listed(x) : x; });
    return { main, tab: shape(hit) };
  };
  const unlisted = (labelReason) => ({ name: tab, label: null, labelReason }); // opened by URL, with no label to give
  const shape = (hit) => {
    const { name, label } = hit;
    // A value with an underscore looks like an API name, not a word: opened by label, the pick says so.
    const warning = hit.warning || (fold(name) !== fold(tab) && API_NAME.test(tab) && tab.includes('_') ? `${tab} is not a tab name in this user's nav items; opened the tab labelled ${tab} (${name})` : undefined);
    return { name, label: label || null, ...(warning && { warning }), ...(!label && { labelReason: 'the nav items give the tab no label' }) };
  };
  const first = await read();
  if (first.items) return fromList(first.items);
  // No list: the page may not have been Lightning yet. Open the typed value; a miss there is on Lightning, so read once more.
  let main;
  try { main = await go(tab); } catch (e) {
    if (e.code !== 'TAB_UNAVAILABLE') throw e;
    const again = first.slow && API_NAME.test(tab) ? first : await read(); // a timed-out read stands for a name; a label needs the list
    if (again.items) return fromList(again.items, e);
    throw Object.assign(e, { evidence: { ...e.evidence, tabsReason: again.reason } });
  }
  if (first.slow) return { main, tab: unlisted(first.reason) }; // a read that timed out is not read again
  // The page is Lightning now: read the list again for the real label, with no second navigation.
  const again = await read();
  if (!again.items) return { main, tab: unlisted(again.reason) };
  let hit;
  try { hit = pickTab(again.items, tab); } catch { hit = null; } // any pick error costs the label, never the open
  return { main, tab: hit && fold(hit.name) === fold(tab) ? shape(hit) : unlisted("the tab is not in this user's nav items") };
}

// Global search from the header box, as a user types it; returns the results page's main area.
// The header's Search button opens the box only once the header has loaded, so it is pressed until the box shows.
// On a results page that button is named "Search: <last term>" (F-flow-20).
// One deadline for the whole call (D9): MCP SDK clients give up at 60 s, Claude Code's stdio default is 1e8 ms.
async function search(s, text, { timeout = 60_000 } = {}) {
  const end = Date.now() + timeout;
  let notMarked; // set below, once the page is read; failed() puts it on every SEARCH_FAILED
  const failed = (message) => new SfUiError('SEARCH_FAILED', message, { text, url: s.page.url(), ...(notMarked && { notMarked }) });
  // The 100 ms floor of wait.floored; a spent deadline ends the call, so its waits after the box opens overrun by one floor at most (DK8).
  const left = () => { if (end - Date.now() < 0) throw failed(`searching for "${text}" ran past its ${timeout} ms deadline`); return floored(end); };
  await windows.home(s);
  await requireEnglish(s);
  // The open box sits in the search dialog, not #oneHeader: scoped there so a page's own "Search..." input is never typed in.
  const box = s.page.locator('.forceSearchAssistantDialog').locator('input[placeholder="Search..."]').locator('visible=true');
  // Scoped to the header (D4): a page's own button named "Search" made two matches, a strict-mode error.
  const header = s.page.locator('#oneHeader');
  const button = header.getByRole('button', { name: /^Search(: .*)?$/ });
  let twoBefore = false; // the last click met two Search buttons: a second in a row, a second later, is AMBIGUOUS
  let lastClick; // the last click in the loop that met two, so a box that never opens still names them
  for (const boxEnd = Math.min(Date.now() + 20_000, end); !(await box.count()); await s.page.waitForTimeout(1_000)) {
    // header: how many #oneHeader the page has, so a 0 names the D4 scope as the cause.
    if (Date.now() > boxEnd) throw new SfUiError('ACTION_NOT_AVAILABLE', 'the header search box did not open', { url: s.page.url(), header: await header.count(), ...(lastClick && { lastClick }) });
    // A button not there yet, or covered, times out and the loop tries again; any other error but two buttons is
    // rethrown. floored, not left: a spent deadline ends above.
    await button.click({ timeout: Math.min(1_000, floored(end)) }).then(() => { twoBefore = false; }, async (e) => {
      if (e.name === 'TimeoutError') { twoBefore = false; return; }
      if (!/strict mode violation/.test(e.message)) throw e;
      lastClick = lastClickOf(e);
      // A redraw can show two for a moment, so two end AMBIGUOUS only at the second click in a row, a second apart,
      // naming each as a form's two do: controls when they still count two, else the click's lastClick.
      if (!twoBefore) { twoBefore = true; return; }
      const n = await button.count();
      throw new SfUiError('AMBIGUOUS', `the header showed more than one Search button at two clicks a second apart, so the press would be a guess`,
        { url: s.page.url(), ...(n > 1 ? { controls: await controlsOf(button) } : { lastClick: lastClickOf(e) }) });
    });
  }
  // Results open at /one/one.app#<base64 of {"componentDef":"forceSearch:searchPageDesktop",...}>.
  const isSearch = (u) => Buffer.from(u.hash.slice(1), 'base64').toString().includes('forceSearch');
  const before = s.page.url();
  const main = s.page.getByRole('main');
  // main shows before its results: wait for a result row or the no-match text (F-flow-19).
  // A natural-language term with no rows prints only the heading "No matching records" (step 68).
  const ready = (noMatch) => main.getByRole('rowheader').or(main.getByText(noMatch))
    .or(main.getByRole('heading', { name: 'No matching records', exact: true })).first();
  const again = isSearch(new URL(before));
  // On a results page the old rows already match ready: mark them, and wait for the redraw to drop them (R10).
  // The old no-match line names the old term, so any no-match line marks. The mark's value is this call's own (D1).
  const shown = ready(/didn.t find any matches for /);
  const id = `search-${crypto.randomUUID()}`;
  const marked = main.locator(`[data-sf-tester-old="${id}"]`);
  // Why a results page went unmarked goes on a SEARCH_FAILED, since the call then waits as from another page (D10).
  notMarked = again && !(await shown.count()) && 'no result row or no-match text before Enter';
  const old = again && !notMarked && await shown.evaluate((e, v) => e.setAttribute('data-sf-tester-old', v), id)
    .then(() => true, (e) => { notMarked = `the mark failed: ${e.message.split('\n')[0]}`; return false; });
  // A wait that runs out of time is a failed search (DK7); any other error, a closed page say, is rethrown as is.
  const timedOut = (message) => (e) => { if (e.name !== 'TimeoutError') throw e; throw failed(message(e)); };
  const typed = timedOut((e) => `the header search box did not take "${text}": ${e.message.split('\n')[0]}`);
  let held; // what the box holds: an org's box keeps 100 characters (maxlength), and the page echoes that
  try {
    const max = Number(await box.first().getAttribute('maxlength', { timeout: left() }).catch(typed));
    held = max > 0 ? String(text).slice(0, max) : String(text);
    await box.first().fill(String(text), { timeout: left() }).catch(typed);
    await box.first().press('Enter', { timeout: left() }).catch(typed);
    // A search from a results page redraws it in place (F-flow-20): the marked old results leaving is the redraw (R10).
    // Measured on new terms sharing a record, standard and console app: the mark left 35-208 ms after it was set (D2).
    if (old) await marked.waitFor({ state: 'detached', timeout: left() })
      .catch(timedOut(() => `the results page for "${text}" was not redrawn: the old results are still on it`));
  } finally {
    // A throw leaves the old results on the page: unmark them. A failed unmark means the page, and the mark, are gone.
    if (old) await marked.evaluateAll((els) => els.forEach((e) => e.removeAttribute('data-sf-tester-old'))).catch(() => {});
  }
  // Only unmarked does it wait for "We searched for", which a natural-language results page never prints.
  if (!old) await (again
    ? main.getByText(`We searched for "${held}"`).first().waitFor({ timeout: left() })
    : s.page.waitForURL((u) => u.href !== before && isSearch(u), { timeout: left() })
  ).catch(timedOut(() => `searching for "${text}" did not open the results page`));
  // The no-match line names the term, trimmed and between quote marks (DC4); quotes and apostrophe straight or curly.
  const term = held.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const q = '["\'\u2018\u2019\u201c\u201d]';
  const settled = ready(new RegExp(`didn.t find any matches for ${q}${term}${q}`));
  await settled.waitFor({ timeout: left() })
    .catch(timedOut(() => `the results page for "${text}" never showed a result row or "no matches"`));
  return main;
}

// A 15- or 18-character record id's shape; a name of that shape passes too.
const isId = (v) => /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(String(v));

// An id is on its own when no id character, and no %XX code for one (%30 is 0), comes before or after it.
const NON_ID_CODE = '%(?:[0-2][0-9A-Fa-f]|3[A-Fa-f]|40|5[B-Fb-f]|60|7[B-Fb-f]|[89A-Fa-f][0-9A-Fa-f])';
const ID_CODE = '%(?:3[0-9]|4[1-9A-Fa-f]|5[0-9Aa]|6[1-9A-Fa-f]|7[0-9Aa])';
const ID_TOKEN = new RegExp(`(?:(?<![A-Za-z0-9])|(?<=${NON_ID_CODE}))[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?(?![A-Za-z0-9]|${ID_CODE})`, 'g');
// The record ids a text holds: an id-shaped word with the scan's 4 digits, so a field name such as ConvertedAccountId is not one.
// ponytail: a 15-letter word with 4 digits reads as an id; 0 of the bundled routes' words do (2 digits at most).
const idsIn = (text) => (String(text).match(ID_TOKEN) || []).filter((w) => ID.test(w));

// Whether a Lightning URL is that record's page (first 15 characters of the id).
const showsRecord = (url, recordId) => new RegExp(`/lightning/r/[^/]+/${String(recordId).slice(0, 15)}\\w*/view`).test(url);

// The record a Lightning URL shows, or undefined off a record page.
// tail: what may follow the id; a record's edit dialog ends in edit.
const recordIdOf = (url, tail = 'view') => (new RegExp(`/lightning/r/(?:\\w+/)?(\\w{18})/${tail}`).exec(url) || [])[1];

// Whether two addresses are one page, which Lightning can write in more ways: one record (its edit and clone dialogs too), one object (its
// home, list and New dialog), else one path; under a dialog, the page it names. Two list views are two pages, but a view's name can become its Id.
const pageOf = (url) => {
  const { pathname, search, searchParams } = new URL(url);
  const [path, query] = (searchParams.get('backgroundContext') || pathname + search).split('?');
  const [, record, object] = /^\/lightning\/(?:r\/(?:\w+\/)?(\w{15})\w{0,3}(?:\/(?:view|edit|clone))?|(?:o\/|n\/standard-)(\w+)(?:\/(?:home|list|new))?)$/.exec(path) || [];
  const view = object && new URLSearchParams(query).get('filterName');
  const viewId = /^00B\w{12}/.exec(view)?.[0];
  return { at: record ?? object ?? path, view: viewId ?? view, byId: !!viewId };
};
const samePage = (...urls) => {
  const [a, b] = urls.map(pageOf);
  return a.at === b.at && (!a.view || !b.view || a.byId !== b.byId || a.view === b.view);
};

module.exports = { samePage, SPLIT, splitPane, mainPane, consolePanel, titled, hold, held, tellReload, PANEL_WAY, listInfo, displays, displayOf, listShown, segment, reportOf, recordOnly, openRecord, openList, openRelatedList, openTab, pickTab, navItems, search, recordIdOf, isId, idsIn, NON_ID_CODE, ID_CODE, showsRecord };
