'use strict';

// Reach a custom component from FlexiPage metadata instead of looking: which page rendered, which tabs hold
// the component, then its live host, waited for when it paints late (no-org test in test/lwc.test.js).
const { SfUiError } = require('./errors');
const nav = require('./nav');
const discover = require('./discover');
const api = require('./api');
const { requireEnglish, settledCount } = require('./session');
const { composed } = require('./composed');
const windows = require('./window');
const { floored } = require('./wait');

// The live host and how it was found: placed on the FlexiPage, or rendered inside another component (foundBy).
// nth (1-based) is the place on a page that has several, else the copy that shows, in page order.
async function locate(s, recordId, lwcApiName, { flexiPageApiName, nth, timeout = 30_000 } = {}) {
  // Not an id ('.'), it would match any record URL in showsRecord and skip the open.
  if (!nav.isId(recordId)) throw new SfUiError('BAD_ARGS', `${lwcApiName} needs the recordId of the page it is on${recordId ? `; ${recordId} is not a record id` : ''}`, { lwcApiName, recordId });
  await onRecord(s, recordId);
  const page = flexiPageApiName || (await discover.renderedPage(s));
  if (!page) throw new SfUiError('NOT_ON_PAGE', `no FlexiPage was detected on ${s.page.url()}, so ${lwcApiName} cannot be placed`, { reason: 'noFlexiPage', url: s.page.url(), lwcApiName });
  const place = await discover.lwcOnPage(s, page, lwcApiName, { nth });
  if (!place) return nested(s, page, lwcApiName, { nth, timeout: Math.min(timeout, 10_000) }); // a mistyped name fails in 10 s
  await openTabs(s, place, { timeout });
  const end = Date.now() + timeout; // one budget for all the waits and the Tooling call between them
  // The nth place is found by its wrapper; a page that draws none leaves only the copies to count.
  const own = nth && place.places && place.identifier && `[data-component-id="${place.identifier}"]`;
  const wrapped = own && await s.page.locator(own).first().waitFor({ state: 'attached', timeout: Math.min(timeout, 5_000) }).then(() => true, (e) => { if (e.name !== 'TimeoutError') throw e; return false; });
  const host = s.page.locator(wrapped ? `${own} ${place.tag}` : place.tag).locator('visible=true').first();
  // Ask Tooling only for a host that has not painted in 2 s: most paint by then. A Tooling error goes in the evidence, not the throw.
  const shown = await host.waitFor({ state: 'visible', timeout: Math.min(timeout, 2_000) }).then(() => true, (e) => { if (e.name !== 'TimeoutError') throw e; return false; });
  const aura = shown ? false : await isAura(s, place.componentName, AbortSignal.timeout(floored(end))).catch((e) => e);
  // A component of Salesforce's own often draws no tag of its name (detailPanel, activityPanel), and Tooling lists none of them.
  const standard = new RegExp(`^${PLATFORM}-`).test(place.tag);
  if (aura === true) {
    throw new SfUiError('BAD_ARGS', `${lwcApiName} is an Aura component: it renders no host to scope by its name, so aim at it without lwcApiName (role and name on the page)`, { reason: 'auraComponent', page, place });
  }
  await host.waitFor({ state: 'visible', timeout: standard ? Math.min(floored(end), 8_000) : floored(end) }).catch((e) => {
    if (e.name !== 'TimeoutError') throw e; // a closed page is not a hidden component
    if (standard) throw new SfUiError('NOT_ON_PAGE', `${lwcApiName} is on ${page} but shows no element ${place.tag}: a standard component often draws none, so aim at what it shows without lwcApiName, or read sf_page_snapshot${ruleHint(place.visibilityRule)}`, { ...why('noHost', place.visibilityRule), page, place });
    throw new SfUiError('NOT_ON_PAGE', `${lwcApiName} is on ${page} but did not render${ruleHint(place.visibilityRule)}`, { ...why('notRendered', place.visibilityRule), page, place, ...(aura instanceof Error && { auraCheckFailed: aura.message }) });
  });
  return { host: wrapped ? host : await copyOf(s, place.tag, lwcApiName, { page, nth, end, place }), foundBy: { via: 'flexiPage', page, tabs: place.tabs, ...(nth && { nth }) } };
}

// Each host's tag and the components it sits in; with text, the start of what it shows too.
const whereabouts = composed((els, text) => els.map((el) => {
  const inside = [];
  for (let r = el.getRootNode(); r.host && inside.length < 3; r = r.host.getRootNode()) inside.push(r.host.localName);
  return { tag: el.localName, inside, ...(text && { text: drawnOf(el).text.replace(/\s+/g, ' ').trim().slice(0, 80) }) };
}));

// The one copy that shows, or the nth: two or more with no nth are AMBIGUOUS, since the first would be a guess.
async function copyOf(s, tags, lwcApiName, { page, nth, end, place: { places, tabs, visibilityRule } = {} }) {
  const all = s.page.locator(tags).locator('visible=true');
  // The nth place with no wrapper is counted among the places that its open tabs show, when all of those show.
  const beside = nth && places?.filter((p) => p.tabs.every((title, i) => title === tabs[i]));
  // A number means more than one copy, and an earlier one can paint last: the one asked for, and a second, are waited for,
  // 5 s at most, then the count must hold for 1 s.
  let count;
  if (nth) {
    await all.nth((beside ? beside.length : Math.max(nth, 2)) - 1).waitFor({ timeout: Math.min(floored(end), 5_000) }).catch((e) => { if (e.name !== 'TimeoutError') throw e; });
    count = await all.count();
    for (let was; count !== was && Date.now() < end;) {
      was = count;
      await s.page.waitForTimeout(1_000);
      count = await all.count();
    }
  } else count = await settledCount(s.page, all);
  if (beside ? count === beside.length : nth ? count >= nth : count < 2) return all.nth(beside ? beside.indexOf(places[nth - 1]) : (nth || 1) - 1);
  const copies = (await all.evaluateAll(whereabouts, true)).slice(0, 10);
  const some = `${lwcApiName} shows ${count} time${count === 1 ? '' : 's'} on ${page}`;
  if (beside) throw new SfUiError('NOT_ON_PAGE', `${some}, not once for each of its ${beside.length} places there, and nothing on the page names place ${nth}${ruleHint(visibilityRule)}`, { ...why('notRendered', visibilityRule), lwcApiName, page, count, lwcNth: nth, places, copies });
  if (nth) throw new SfUiError('NOT_FOUND', `${some}, so no number ${nth} in page order; a copy on a closed tab is not counted`, { lwcApiName, page, count, lwcNth: nth, copies });
  throw new SfUiError('AMBIGUOUS', `${some}: say which with lwcNth (1-based, in the order of ${places ? 'places' : 'copies'}), or inModal for the one in a dialog`, { lwcApiName, page, count, ...(places && { places }), copies });
}

// An Aura bundle renders no tag of its name (and no class without CSS of its own), so a wait for its host never ends.
// c is the org's own: no namespace, or its own one; an installed package's bundle of the same name is not it.
const OWN = " AND (NamespacePrefix = null OR ManageableState NOT IN ('installed', 'installedEditable', 'deprecated', 'deprecatedEditable'))";
async function isAura(s, componentName, signal) {
  const [ns, name] = componentName.split(':').map((v) => v.replace(/'/g, ''));
  const q = `SELECT Id FROM AuraDefinitionBundle WHERE DeveloperName = '${name}'${ns === 'c' ? OWN : ` AND NamespacePrefix = '${ns}'`} LIMIT 1`;
  return (await api.call(s, `/tooling/query?q=${encodeURIComponent(q)}`, { as: 'admin', signal })).records.length > 0;
}

// Open recordId unless the page shows it: reopening reloads it and loses what earlier clicks opened there (an expanded panel, a row's editor).
async function onRecord(s, recordId) {
  nav.recordOnly(recordId);
  const under = !nav.showsRecord(s.page.url(), recordId);
  if (under && !nav.showsRecord(windows.base(s).url(), recordId)) return void await nav.openRecord(s, recordId);
  if (under) await windows.home(s); // the first page shows it, under a window
  await requireEnglish(s); // the open page skipped openRecord's check, and a refused open stays on the record
}

const scope = async (...args) => (await locate(...args)).host;

// The host tag of a component in any namespace: c-file-scan, or acme-file-scan in a packaged org; never a platform one
// (lightning-card for card). ponytail: a fixed list of platform namespaces, the last eight seen on a scratch org's pages;
// a customer package with one of these namespaces reads as platform, so its components are not found.
const PLATFORM = '(?:lightning|force|ui|aura|one|records|flexipage|forcegenerated|runtime_[a-z0-9_]*|lst|laf|record_flexipage|navex|sales_yukon|sales_pathways|sentos_common|devops_center)';
const tagPattern = (lwcApiName) => `^(?!${PLATFORM}-)[a-z0-9_]+-${discover.escRe(discover.kebab(lwcApiName))}$`;

// A component rendered by another component is not on the FlexiPage: walk the shadow roots for a showing host
// of any namespace. ponytail: tabs are not opened for it; open its parent first (sf_lwc_read) if it sits in one.
async function nested(s, page, lwcApiName, { nth, timeout }) {
  const end = Date.now() + timeout;
  const tags = await s.page.waitForFunction((pattern) => {
    const match = new RegExp(pattern);
    const out = new Set(); // two namespaces can each have a component of the name
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (match.test(el.localName) && el.getClientRects().length) out.add(el.localName);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    return out.size && [...out];
  }, tagPattern(lwcApiName), { timeout, polling: 500 }).then((h) => h.jsonValue(), () => null);
  if (!tags) throw new SfUiError('NOT_ON_PAGE', `${lwcApiName} is not placed on ${page} and no component showing now renders it; a parent on a closed tab is not searched, so open the parent first (sf_lwc_read it)`, { reason: 'notOnFlexiPage', page, lwcApiName });
  const host = await copyOf(s, tags.join(', '), lwcApiName, { page, nth, end });
  const [copy] = await host.evaluateAll(whereabouts);
  return { host, foundBy: { via: 'shadowRoots', page, tag: tags[0], ...copy, ...(nth && { nth }) } };
}

// A FlexiPage visibility rule as Tooling metadata gives it ({ criteria, booleanFilter }), in one readable line;
// a boolean filter names criteria by number, so they are numbered then.
const ruleText = ({ criteria, booleanFilter } = {}) => [].concat(criteria ?? [])
  .map((c, i) => (booleanFilter ? `${i + 1}: ` : '') + [c.leftValue, c.operator, c.rightValue === '' ? '""' : c.rightValue].filter((v) => v != null).join(' '))
  .join(booleanFilter ? ', ' : ' AND ') + (booleanFilter ? ` (${booleanFilter})` : '');
// reason is what was seen; a rule with text is a suspected cause, not a proved one.
const why = (reason, rule) => ({ reason, ...((rule && ruleText(rule)) && { likelyCause: 'visibilityRule' }) });
const ruleHint = (rule) => { const text = rule && ruleText(rule); return text ? `; its visibility rule may hide it: ${text}` : ''; };

// Opens the tab path lwcOnPage gives (outer first). Each tab is looked up in its own tabset's first tablist:
// another tabset may carry a tab with the same title.
async function openTabs(s, { tabs, tabsets = [], visibilityRule }, { timeout = 30_000 } = {}) {
  for (const [i, title] of tabs.entries()) {
    const wrapper = tabsets[i] && s.page.locator(`[data-component-id="${tabsets[i]}"]`);
    const rendered = wrapper && (await wrapper.first().waitFor({ state: 'attached', timeout: 5_000 }).then(() => true, () => false));
    const tabset = rendered ? wrapper.first().getByRole('tablist').first() : s.page; // never rendered: page-wide, as before
    const tab = tabset.getByRole('tab', { name: title, exact: true });
    // Pressing a tab already selected takes focus and closes what the component had open (a menu, a dropdown).
    // A tab Lightning never rendered is NOT_ON_PAGE, its component's rule named as a likely cause, not a proved one.
    const selected = await tab.getAttribute('aria-selected', { timeout }).catch((e) => {
      if (e.name !== 'TimeoutError') throw e;
      throw new SfUiError('NOT_ON_PAGE', `tab "${title}" is not on the page${ruleHint(visibilityRule)}`, { ...why('tabNotRendered', visibilityRule), tab: title, tabs, visibilityRule });
    });
    if (selected === 'true') continue;
    await tab.click({ timeout });
    await s.page.waitForFunction((el) => el.getAttribute('aria-selected') === 'true', await tab.elementHandle(), { timeout });
  }
}

module.exports = { PLATFORM, scope, locate, onRecord, openTabs, tagPattern, nested, why, whereabouts };
