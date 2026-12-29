'use strict';

// Where a user goes other than by a tab, a list, a record or a search: back, a reload, and the documented Lightning
// pages that no other tool opens. Each returns once the page has drawn.
const { SfUiError } = require('./errors');
const wait = require('./wait');
const nav = require('./nav');
const windows = require('./window');
const { MOVES } = require('./tool-limits');
const { requireEnglish, LOGIN_PAGE } = require('./session');

// The documented URL of each place. A state key takes the namespace of its component, and flow__ for a flow's input.
const PLACES = {
  home: () => '/lightning/page/home',
  chatter: () => '/lightning/page/chatter',
  flow: (name, id) => `/lightning/flow/${name}${id ? `?flow__recordId=${id}` : ''}`,
  component: (name, id) => { const [, ns, own] = name.match(/^(\w+?)__(\w+)$/) || [null, 'c', name]; return `/lightning/cmp/${ns}__${own}${id ? `?${ns}__recordId=${id}` : ''}`; },
};
const NAMED = ['flow', 'component'];
const NONE = /is not found or doesn't have an active version|^This page isn't available in Salesforce Lightning Experience/;

// How long a page has to draw, and how long the text of the page being left is not taken for the new page's.
const [DRAW_MS, SAME_MS] = [60_000, 8_000];
const deadline = () => Date.now() + DRAW_MS;

// What the main that shows says, shadow roots included, or null with nothing to read yet: no such main on a Lightning
// page (a Classic or Visualforce window has none), or Loading and no input, image or frame.
const read = (root, end) => wait.within(root.evaluate((el) => {
  const shows = (n) => n.getBoundingClientRect().height > 0;
  const main = [...el.querySelectorAll('main, [role=main]')].find(shows) || (!location.pathname.startsWith('/lightning/') && el);
  if (!main) return null;
  const roots = (n) => [...n.querySelectorAll('*')].filter((c) => c.shadowRoot).flatMap((c) => [c.shadowRoot, ...roots(c.shadowRoot)]);
  const all = [main, ...roots(main)];
  const own = main.innerText; // a synthetic root's text is in it already
  const text = [own, ...all.slice(1).flatMap((r) => [...r.children].filter(shows)).map((n) => n.innerText ?? '').filter((t) => !own.includes(t))].join(' ').replace(/\s+/g, ' ').trim();
  const has = (sel) => all.some((n) => [...n.querySelectorAll(sel)].some(shows));
  return /^(Loading)?$/.test(text) && !has('input, img, svg, canvas, iframe') ? null : { text, busy: has('.slds-spinner') };
}), wait.left(end), null);

// The page has drawn: its text is the same for 1 s, or for 5 s beside a spinner (a report keeps one), since a page inside
// Lightning fires no load. was is the text of the page left: the same text counts only after SAME_MS, and same says so.
async function drawn(root, { end, what, was, code = 'PLACE_UNAVAILABLE' }) {
  const start = Date.now();
  let [last, since, seen] = [null, 0, 0];
  while (Date.now() < end) {
    const now = await read(root, end);
    if (now) seen ||= Date.now();
    if (!now || now.text !== last) since = Date.now();
    last = now?.text ?? null;
    const same = !!now && now.text === was;
    // Text that never rests (a clock, a counter) is drawn all the same.
    if (now && !(same && Date.now() - start < SAME_MS) && (Date.now() - since >= (now.busy ? 5_000 : 1_000) || Date.now() - seen > 15_000)) return { text: now.text, same };
    await new Promise((r) => { setTimeout(r, 200); });
  }
  throw new SfUiError(code, `${what} drew nothing within ${DRAW_MS / 1000} s`, { what });
}
const body = (s) => s.page.locator('body');

// The arguments a call or a route step can give.
function check({ to, name, recordId }) {
  if (NAMED.includes(to) !== !!name) throw new SfUiError('BAD_ARGS', NAMED.includes(to) ? `${to} needs name, its API name` : `${to} takes no name`, { to, name });
  if (recordId && !NAMED.includes(to)) throw new SfUiError('BAD_ARGS', `${to} takes no recordId; sf_open_record opens a record`, { to, recordId });
}

async function place(s, to, name, recordId) {
  nav.segment(name, recordId);
  const what = [to, name].filter(Boolean).join(' ');
  const end = deadline();
  await windows.home(s);
  await s.page.goto(s.origin + PLACES[to](name, recordId), { timeout: DRAW_MS });
  const { text } = await drawn(body(s), { end, what });
  await requireEnglish(s); // NONE knows English only
  if (NONE.test(text)) throw new SfUiError('PLACE_UNAVAILABLE', `${what} did not open: ${text.slice(0, 200)}${to === 'component' ? ' Its lightning__UrlAddressable target is what gives a component a URL, and its name is case-sensitive.' : ''}`, { to, name, url: s.page.url() });
  return {};
}

// Goes back one entry; false with none before this one, or only the login's own pages, which no user came from. The
// entry is what is waited for: a link inside an iframe (a dashboard's report) makes one, and the page fires nothing.
async function goBack(s, end) {
  const cdp = await s.context.newCDPSession(s.page);
  const history = () => cdp.send('Page.getNavigationHistory');
  try {
    const { currentIndex, entries } = await history();
    const url = entries[currentIndex - 1]?.url;
    if (!url || !/^https?:/.test(url) || LOGIN_PAGE.test(url)) return false;
    await s.page.evaluate(() => { window.history.back(); });
    while ((await history()).currentIndex === currentIndex) {
      if (Date.now() > end) throw new SfUiError('PLACE_UNAVAILABLE', 'the page did not go back in time', { url: s.page.url() });
      await new Promise((r) => { setTimeout(r, 100); });
    }
    return true;
  } finally { await cdp.detach().catch(() => {}); } // the page closed
}

// closed is the URL of the window that back closed: one with no page before this one, as a user leaves it.
async function move(s, to) {
  const end = deadline();
  const was = to === 'back' ? (await read(await content(s), Date.now() + 5_000))?.text : undefined; // a reload is a new document
  if (to === 'reload') await s.page.reload({ timeout: DRAW_MS });
  else if (!(await goBack(s, end))) {
    if (!(s.windows?.length > 1)) throw new SfUiError('NOTHING_BACK', 'this page is the first the session opened, so there is no page to go back to', { url: s.page.url() });
    const closed = s.page.url();
    await windows.leave(s.page);
    windows.front(s);
    return { closed };
  }
  const what = `the page after ${to}`;
  const { same, ...r } = shownReport(s) ? await report(s, { end, what, was }) : await drawn(body(s), { end, what, was });
  return { ...(r.frame && r), ...(same && { warning: `after ${SAME_MS / 1000} s the page still shows the text it had before back, so this can be the page it left` }) };
}

// Lightning draws a report or a dashboard in an iframe, on a page of its own and not a record page.
const shownReport = (s) => /\/lightning\/r\/(Report|Dashboard)\//.test(s.page.url());
const iframeOf = (s) => s.page.locator('iframe').locator('visible=true').first();
const content = async (s) => (shownReport(s) && await iframeOf(s).count() ? iframeOf(s).contentFrame().locator('body') : body(s));

async function report(s, { end, what, was }) {
  const iframe = iframeOf(s);
  const title = iframe.contentFrame().getByRole('heading', { level: 1 }).first();
  await title.waitFor({ timeout: wait.left(end) }).catch((e) => { throw e.name === 'TimeoutError' ? new SfUiError('RECORD_UNAVAILABLE', `${what} drew nothing within ${DRAW_MS / 1000} s`, { url: s.page.url() }) : e; });
  const root = iframe.contentFrame().locator('body');
  const { text, same } = await drawn(root, { end, what, was, code: 'RECORD_UNAVAILABLE' });
  await requireEnglish(s);
  if (/^Looks like something went wrong/.test((await title.innerText()).trim())) throw new SfUiError('RECORD_UNAVAILABLE', `${what} did not load`, { url: s.page.url(), text: text.slice(0, 300) });
  const by = async (name) => { const v = await iframe.getAttribute(name); return v && `iframe[${name}=${JSON.stringify(v)}]`; };
  return { frame: (await by('title')) || (await by('name')) || 'iframe', root, same };
}

async function openReport(s, recordId) {
  nav.segment(recordId);
  const objectApiName = nav.reportOf(recordId);
  const end = deadline();
  await windows.home(s);
  await s.page.goto(`${s.origin}/lightning/r/${objectApiName}/${recordId}/view`, { timeout: DRAW_MS });
  const { frame, root } = await report(s, { end, what: `${objectApiName} ${recordId}` });
  return { recordId, objectApiName, url: s.page.url(), frame, root };
}

const go = async (s, { to, name, recordId }) => { check({ to, name, recordId }); return MOVES.includes(to) ? move(s, to) : place(s, to, name, recordId); };

module.exports = { TO: [...MOVES, ...Object.keys(PLACES)], check, drawn, go, openReport };
