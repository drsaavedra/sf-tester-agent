'use strict';

// Where a user goes other than by a tab, a list, a record or a search: back, a reload, and the documented Lightning
// pages that no other tool opens. Each returns once the page has drawn.
const { SfUiError } = require('./errors');
const { left } = require('./wait');
const nav = require('./nav');
const windows = require('./window');

// The documented URL of each place. A state key takes the namespace of its component, and flow__ for a flow's input.
const PLACES = {
  home: () => '/lightning/page/home',
  chatter: () => '/lightning/page/chatter',
  flow: (name, id) => `/lightning/flow/${name}${id ? `?flow__recordId=${id}` : ''}`,
  component: (name, id) => { const [, ns, own] = name.match(/^(\w+?)__(\w+)$/) || [null, 'c', name]; return `/lightning/cmp/${ns}__${own}${id ? `?${ns}__recordId=${id}` : ''}`; },
};
const NAMED = ['flow', 'component'];
const MOVES = ['back', 'reload'];
const NONE = /is not found or doesn't have an active version|^This page isn't available in Salesforce Lightning Experience/;

// The page has drawn: its first main (a Classic or Visualforce window has none) shows something other than Loading, the
// same for 1 s, or for 5 s beside a spinner (a report keeps one): a page inside Lightning fires no load, and shows the
// last one's content at first.
async function drawn(root, { timeout = 60_000, what }) {
  const end = Date.now() + timeout;
  let [last, since, seen] = [null, 0, 0];
  while (Date.now() < end) {
    const now = await root.evaluate((el) => {
      const main = el.querySelector('main, [role=main]') || el;
      const shows = (n) => n.getBoundingClientRect().height > 0;
      const deep = (n, sel) => [...n.querySelectorAll('*')].some((c) => (c.matches(sel) && shows(c)) || (c.shadowRoot && deep(c.shadowRoot, sel)));
      const text = main.innerText.replace(/\s+/g, ' ').trim();
      if (/^(Loading)?$/.test(text) && !deep(main, 'input, img, svg, canvas, iframe')) return null;
      return { text, busy: deep(main, '.slds-spinner') };
    }).catch(() => null); // between two documents
    if (now) seen ||= Date.now();
    if (!now || now.text !== last) since = Date.now();
    last = now?.text ?? null;
    // Text that never rests (a clock, a counter) is drawn all the same.
    if (now && (Date.now() - since >= (now.busy ? 5_000 : 1_000) || Date.now() - seen > 15_000)) return now.text;
    await new Promise((r) => { setTimeout(r, 200); });
  }
  throw new SfUiError('PLACE_UNAVAILABLE', `${what} drew nothing within ${timeout / 1000} s`, { what });
}
const body = (s) => s.page.locator('body');

async function place(s, to, { name, recordId, timeout = 60_000 }) {
  if (NAMED.includes(to) !== !!name) throw new SfUiError('BAD_ARGS', NAMED.includes(to) ? `${to} needs name, its API name` : `${to} takes no name`, { to, name });
  if (recordId && !NAMED.includes(to)) throw new SfUiError('BAD_ARGS', `${to} takes no recordId; sf_open_record opens a record`, { to, recordId });
  nav.segment(name, recordId);
  const what = [to, name].filter(Boolean).join(' ');
  const end = Date.now() + timeout;
  await windows.home(s);
  await s.page.goto(s.origin + PLACES[to](name, recordId), { timeout });
  const text = await drawn(body(s), { timeout: left(end), what });
  if (NONE.test(text)) throw new SfUiError('PLACE_UNAVAILABLE', `${what} did not open: ${text.slice(0, 200)}${to === 'component' ? ' Its lightning__UrlAddressable target is what gives a component a URL, and its name is case-sensitive.' : ''}`, { to, name, url: s.page.url() });
}

// Goes back one entry; false with none before this one, or only the login's own pages, which no user came from. The
// entry is what is waited for: a link inside an iframe (a dashboard's report) makes one, and the page fires nothing.
async function goBack(s, end) {
  const cdp = await s.context.newCDPSession(s.page);
  const history = () => cdp.send('Page.getNavigationHistory');
  try {
    const { currentIndex, entries } = await history();
    const url = entries[currentIndex - 1]?.url;
    if (!url || !/^https?:/.test(url) || /\/(secur\/frontdoor\.jsp|servlet\/servlet\.su)/.test(url)) return false;
    await s.page.evaluate(() => { window.history.back(); });
    while ((await history()).currentIndex === currentIndex) {
      if (Date.now() > end) throw new SfUiError('PLACE_UNAVAILABLE', 'the page did not go back in time', { url: s.page.url() });
      await new Promise((r) => { setTimeout(r, 100); });
    }
    return true;
  } finally { await cdp.detach().catch(() => {}); }
}

async function move(s, to, { timeout = 60_000 }) {
  const end = Date.now() + timeout;
  // A window a click opened is left as a user leaves it: closed, with the page under it as it was.
  if (to === 'back' && s.windows?.length > 1) { await s.page.close(); windows.front(s); return; }
  if (to === 'reload') await s.page.reload({ timeout });
  else if (!(await goBack(s, end))) throw new SfUiError('NOTHING_BACK', 'this page is the first the session opened, so there is no page to go back to', { url: s.page.url() });
  await drawn(body(s), { timeout: left(end), what: `the page after ${to}` });
}

// A report or a dashboard by its id: Lightning draws it in an iframe, on a page of its own and not a record page.
async function openReport(s, recordId, { timeout = 60_000 } = {}) {
  nav.segment(recordId);
  const what = nav.reportOf(recordId);
  const end = Date.now() + timeout;
  await windows.home(s);
  await s.page.goto(`${s.origin}/lightning/r/${what}/${recordId}/view`, { timeout });
  const iframe = s.page.locator('iframe').locator('visible=true').first();
  const title = iframe.contentFrame().getByRole('heading', { level: 1 }).first();
  await title.waitFor({ timeout: left(end) }).catch((e) => { throw e.name === 'TimeoutError' ? new SfUiError('RECORD_UNAVAILABLE', `${what} ${recordId} drew nothing within ${timeout / 1000} s`, { recordId, url: s.page.url() }) : e; });
  const root = iframe.contentFrame().locator('body');
  const text = await drawn(root, { timeout: left(end), what: `${what} ${recordId}` });
  if (/^Looks like something went wrong/.test((await title.innerText()).trim())) throw new SfUiError('RECORD_UNAVAILABLE', `${what} ${recordId} did not load`, { recordId, text: text.slice(0, 300) });
  return { recordId, objectApiName: what, url: s.page.url(), frame: `iframe[title="${await iframe.getAttribute('title')}"]`, root };
}

const go = (s, { to, name, recordId, ...opts }) => {
  if (!MOVES.includes(to)) return place(s, to, { name, recordId, ...opts });
  if (name || recordId) throw new SfUiError('BAD_ARGS', `${to} takes no name or recordId`, { to, name, recordId });
  return move(s, to, opts);
};

module.exports = { TO: [...MOVES, ...Object.keys(PLACES)], MOVES, go, openReport };
