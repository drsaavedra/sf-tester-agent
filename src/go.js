'use strict';

// Where a user goes other than by a tab, a list, a record or a search: back, a reload, and the documented Lightning
// pages that no other tool opens. Each returns once the page has drawn.
const { SfUiError } = require('./errors');
const wait = require('./wait');
const nav = require('./nav');
const windows = require('./window');
const { forgetTexts } = require('./act');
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
const NONE = /is not found or doesn't have an active version|^You do not have the level of access necessary|^This page isn't available in Salesforce Lightning Experience/;

// How long a page has to draw, and how long back waits for the content of the page it left to go.
const [DRAW_MS, LEFT_MS] = [60_000, 8_000];
const NAME_MS = 10_000; // how long a dashboard that drew no name has to get one

// What the main that shows says, shadow roots included, or null with nothing to read yet: no such main on a Lightning
// page (a Classic or Visualforce window has none), or Loading and no input, image or frame. left: at least half
// of the innermost elements that show had the mark put on them before the page was left, which Lightning keeps in the DOM, hidden.
const read = (root, end, { mark, put } = {}) => wait.within(root.evaluate((el, [mark, put]) => {
  // By its content too: a display: contents element has no box of its own.
  const shows = (n) => { const r = document.createRange(); r.selectNodeContents(n); return [n, r].some((x) => x.getBoundingClientRect().height > 0); };
  const main = [...el.querySelectorAll('main, [role=main]')].find(shows) || (!/^\/(lightning\/|one\/one\.app)/.test(location.pathname) && el);
  if (!main) return null;
  const inner = mark ? [main, ...main.querySelectorAll('*')].filter((n) => shows(n) && ![...n.children].some(shows)) : [];
  if (put) for (const n of inner) n.sfUiLeft = mark;
  const left = inner.length > 0 && inner.filter((n) => n.sfUiLeft === mark).length >= inner.length / 2;
  const roots = (n) => [...n.querySelectorAll('*')].filter((c) => c.shadowRoot).flatMap((c) => [c.shadowRoot, ...roots(c.shadowRoot)]);
  const all = [main, ...roots(main)];
  const own = main.innerText; // a synthetic root's text is in it already
  const text = [own, ...all.slice(1).flatMap((r) => [...r.children].filter(shows)).map((n) => n.innerText ?? '').filter((t) => !own.includes(t))].join(' ').replace(/\s+/g, ' ').trim();
  const has = (sel) => all.some((n) => [...n.querySelectorAll(sel)].some(shows));
  return /^(Loading)?$/.test(text) && !has('input, img, svg, canvas, iframe') ? null : { text, left, busy: has('.slds-spinner') };
}, [mark, put]).catch(() => null), wait.left(end), null);

// The page has drawn: its text is the same for 1 s, or for 5 s beside a spinner (a report keeps one), since a page inside
// Lightning fires no load. Content with the mark of the page left counts only after LEFT_MS, and left says so.
async function drawn(root, { end, what, mark, code = 'PLACE_UNAVAILABLE' }) {
  const start = Date.now();
  let [last, since, seen] = [null, 0, 0];
  while (Date.now() < end) {
    const now = await read(root, end, { mark });
    if (now) seen ||= Date.now();
    if (!now || now.text !== last) since = Date.now();
    last = now?.text ?? null;
    // Text that never rests (a clock, a counter) is drawn all the same.
    if (now && !(now.left && Date.now() - start < LEFT_MS) && (Date.now() - since >= (now.busy ? 5_000 : 1_000) || Date.now() - seen > 15_000)) return now;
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

async function place(s, to, name, recordId, end) {
  nav.segment(name, recordId);
  const what = [to, name].filter(Boolean).join(' ');
  await windows.visit(s, s.origin + PLACES[to](name, recordId), { timeout: DRAW_MS });
  const { text } = await drawn(body(s), { end, what });
  await requireEnglish(s); // NONE knows English only
  if (NONE.test(text)) throw new SfUiError('PLACE_UNAVAILABLE', `${what} did not open: ${text.slice(0, 200)}${to === 'component' ? ' Its lightning__UrlAddressable target is what gives a component a URL, and its name is case-sensitive.' : ''}`, { to, name, url: s.page.url() });
  return {};
}

// Goes back one entry and gives its URL, which the page can show later; undefined with none before this one, or only the
// login's own pages, which no user came from. The entry is what is waited for: a link inside an iframe (a dashboard's
// report) makes one, and the page fires nothing.
async function goBack(s, end, mark) {
  const cdp = await s.context.newCDPSession(s.page);
  const history = () => cdp.send('Page.getNavigationHistory');
  try {
    const { currentIndex, entries } = await history();
    const url = entries[currentIndex - 1]?.url;
    if (!url || !/^https?:/.test(url) || LOGIN_PAGE.test(url)) return undefined;
    const inFrame = shownReport(s.page.url()) && (await wait.within(iframeOf(s).count().catch(() => 0), wait.left(end), 0)); // a read of no frame waits for one
    for (const root of [body(s), ...(inFrame ? [iframeOf(s).contentFrame().locator('body')] : [])]) await read(root, end, { mark, put: true });
    await wait.within(s.page.evaluate(() => { window.history.back(); }), wait.left(end));
    while ((await history()).currentIndex === currentIndex) {
      if (Date.now() > end) throw new SfUiError('PLACE_UNAVAILABLE', 'the page did not go back in time', { url: s.page.url() });
      await new Promise((r) => { setTimeout(r, 100); });
    }
    forgetTexts(s.page);
    return url;
  } finally { await cdp.detach().catch(() => {}); } // the page closed
}

// closed is the URL of the window that back closed: one with no page before this one, as a user leaves it.
async function move(s, to, end) {
  const mark = Date.now(); // a page shown again can hold an older one
  const what = `the page after ${to}`;
  if (to === 'reload') await windows.load(s, (timeout) => s.page.reload({ timeout }), DRAW_MS);
  const url = to === 'reload' ? s.page.url() : await goBack(s, end, mark);
  if (!url) {
    if (!(s.windows?.length > 1)) throw new SfUiError('NOTHING_BACK', 'this page is the first the session opened, so there is no page to go back to', { url: s.page.url() });
    const closed = s.page.url();
    await windows.leave(s, s.page);
    windows.front(s);
    return { closed, ...(shownReport(s.page.url()) && framed(await report(s, { end, what }))) };
  }
  const r = shownReport(url) ? await report(s, { end, what, mark }) : await drawn(body(s), { end, what, mark });
  return { ...framed(r), ...(r.left && { warning: `after ${LEFT_MS / 1000} s the page still shows what it showed before back, so this can be the page it left` }) };
}

// Lightning draws a report or a dashboard in an iframe, on a page of its own and not a record page.
const shownReport = (url) => /\/lightning\/r\/(Report|Dashboard)\//.test(url);
const iframeOf = (s) => s.page.locator('iframe').locator('visible=true').first();
const framed = ({ frame, root }) => (frame ? { frame, root } : {});

async function report(s, { end, what, mark }) {
  const iframe = iframeOf(s);
  const title = iframe.contentFrame().getByRole('heading', { level: 1 }).first();
  await title.waitFor({ timeout: wait.left(end) }).catch((e) => { throw e.name === 'TimeoutError' ? new SfUiError('RECORD_UNAVAILABLE', `${what} drew nothing within ${DRAW_MS / 1000} s`, { url: s.page.url() }) : e; });
  const root = iframe.contentFrame().locator('body');
  const { text, left } = await drawn(root, { end, what, mark, code: 'RECORD_UNAVAILABLE' });
  await requireEnglish(s);
  if (/^Looks like something went wrong/.test((await title.innerText()).trim())) throw new SfUiError('RECORD_UNAVAILABLE', `${what} did not load`, { url: s.page.url(), text: text.slice(0, 300) });
  // A dashboard the user cannot see draws its frame with no name and no component; a slow one gets its name late.
  const unnamed = async () => /^Dashboard[\s-]*$/.test((await title.innerText()).trim());
  for (const until = Math.min(end, Date.now() + NAME_MS); await unnamed(); await s.page.waitForTimeout(250)) {
    if (Date.now() > until) throw new SfUiError('RECORD_UNAVAILABLE', `${what} shows no name and nothing in it, as for a user who cannot see it`, { url: s.page.url(), text: text.slice(0, 300) });
  }
  const by = async (name) => { const v = await iframe.getAttribute(name); return v && `iframe[${name}=${JSON.stringify(v)}]`; };
  return { frame: (await by('title')) || (await by('name')) || 'iframe', root, left };
}

async function openReport(s, recordId) {
  nav.segment(recordId);
  const objectApiName = nav.reportOf(recordId);
  const end = Date.now() + DRAW_MS;
  await windows.visit(s, `${s.origin}/lightning/r/${objectApiName}/${recordId}/view`, { timeout: DRAW_MS });
  const { frame, root } = await report(s, { end, what: `${objectApiName} ${recordId}` });
  return { recordId, objectApiName, url: s.page.url(), frame, root };
}

async function go(s, { to, name, recordId }, { timeout = DRAW_MS } = {}) {
  check({ to, name, recordId });
  const end = Date.now() + timeout;
  return MOVES.includes(to) ? move(s, to, end) : place(s, to, name, recordId, end);
}

module.exports = { TO: [...MOVES, ...Object.keys(PLACES)], check, drawn, go, openReport };
