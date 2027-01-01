'use strict';

// The windows a page opens and the browser prompts it raises, kept on the session. A window becomes s.page only in
// settle, which the server runs around each tool call, and launch and mass once their dialog did not come.
const wait = require('./wait');
const { SfUiError } = require('./errors');

// How long a call waits for a window: until it shows its page (a cold Printable View took 3.8 s on a scratch org), until
// Playwright names it or its page answers a read, and until its opener fills an empty one.
const [LOAD_MS, OPEN_MS, BLANK_MS] = [30_000, 5_000, 2_000];
const tick = () => new Promise((r) => { setTimeout(r, 50); });
const blank = (page) => /^(about:blank)?$/.test(page.url());
const open = (s) => s.windows.filter((p) => !p.isClosed());
const same = (a, b) => a?.width === b?.width && a?.height === b?.height;
// Chrome made a window that Playwright has not named yet.
const naming = (s) => [...s.opening.values()].some((at) => Date.now() - at < OPEN_MS);
const rank = new WeakMap(); // page -> its place in the order the windows opened; the first has none

// The downloads of a context that no result has named yet; one through a tab Chrome closes itself is heard on its opener.
const lists = new WeakMap();
function downloads(context) {
  if (!lists.has(context)) {
    const list = [];
    const hear = (page) => page.on('download', (d) => list.push(d));
    lists.set(context, list);
    context.pages().forEach(hear);
    context.on('page', hear);
  }
  return lists.get(context);
}

// The download a click on page starts, taken off the list: through that page or a tab opened since, as a slow file of an
// earlier click comes through its own. undefined with none in time.
async function download(page, run, timeout) {
  const list = downloads(page.context());
  const [had, older] = [new Set(list), new Set(page.context().pages())];
  await run();
  const found = () => list.findIndex((d) => !had.has(d) && (d.page() === page || !older.has(d.page())));
  for (const end = Date.now() + timeout; found() < 0 && Date.now() < end;) await tick();
  return found() < 0 ? undefined : list.splice(found(), 1)[0];
}

async function track(s) {
  Object.assign(s, { windows: [s.page], arriving: [], opening: new Map(), prompts: [], opened: [], left: [], files: downloads(s.context), born: 0, named: 0, usual: s.page.viewportSize() });
  // Chrome names a new window before the click that opens it returns; Playwright's page event comes about 250 ms later.
  const cdp = await s.browser.newBrowserCDPSession();
  cdp.on('Target.targetDestroyed', ({ targetId }) => s.opening.delete(targetId));
  cdp.on('Target.targetCreated', ({ targetInfo: t }) => { if (t.type === 'page' && !t.subtype) { s.born += 1; s.opening.set(t.targetId, Date.now()); } });
  await cdp.send('Target.setDiscoverTargets', { discover: true });
  s.opening.clear(); // the targets there before
  s.context.on('page', (page) => {
    for (const [id, at] of s.opening) if (Date.now() - at > OPEN_MS) s.opening.delete(id); // never named: not of this context
    s.opening.delete([...s.opening.keys()][0]);
    const w = { page, at: Date.now(), n: (s.named += 1) };
    page.once('download', (d) => { w.download = d; });
    s.arriving.push(w);
  });
  s.context.on('dialog', (d) => answer(s, d));
}

// As a browser with nobody at it: OK on an alert, Leave on leave-the-page, Cancel on the rest, unless the click gave an
// answer. A text answers a prompt only: it must never press OK on a confirm.
async function answer(s, d) {
  const [type, given] = [d.type(), s.answer];
  const usual = given === undefined || (typeof given === 'string' && type !== 'prompt');
  const ok = type === 'alert' || (usual ? type === 'beforeunload' : given !== false);
  const text = type === 'prompt' && ok ? (typeof given === 'string' ? given : d.defaultValue()) : undefined;
  const [yes, no] = type === 'beforeunload' ? ['Leave', 'Stay'] : ['OK', 'Cancel'];
  const told = { type, message: d.message(), ...(type === 'prompt' && { default: d.defaultValue() }), answer: ok ? yes : no, ...(text !== undefined && { text }) };
  s.prompts.push(told);
  await (ok ? d.accept(text) : d.dismiss()).catch(() => { told.answer = 'none: its page closed first'; delete told.text; });
}

// Runs a click that says when it presses: the prompts from then until this returns get this answer. It waits for the first,
// then until none came for 300 ms, since one can follow another; prompted says whether any showed.
async function answering(s, given, run, { timeout = 10_000 } = {}) {
  let seen;
  try {
    const out = await run(() => { seen = s.prompts.length; s.answer = given; });
    const before = seen;
    for (let end = Date.now() + timeout; Date.now() < end; await tick()) if (s.prompts.length > seen) { seen = s.prompts.length; end = Date.now() + 300; }
    return { out, prompted: seen > before };
  } finally { delete s.answer; }
}

// True once a window shows a document, false when it never will (closed, or only the tab a download came through),
// undefined until then. One that loads for LOAD_MS or does not answer for OPEN_MS counts as shown; an empty one never does.
async function shows(w, ms) {
  const { page, download, at } = w;
  if (page.isClosed() || (download && blank(page))) return false;
  const lightning = /\.lightning\.force\.com\/lightning\//.test(page.url());
  const said = await wait.ask(page, lightning ? wait.userId : blank(page) ? () => document.body?.childNodes.length > 0 : () => document.readyState !== 'loading', ms);
  w.mute = said === 'busy'; // with no URL yet, its server has not answered
  if (said && said !== 'busy') return true;
  return (!blank(page) && Date.now() - at > (w.mute ? OPEN_MS : LOAD_MS)) || undefined;
}

// Resizes the page in front and each one that has the first page's size: a window that opened with its own keeps it.
const ownSize = new WeakSet(); // the windows with a size of their own that a resize was made in
const sized = (page, size) => wait.within(page.setViewportSize(size).catch(() => {}), 1_000);
async function resize(s, { width, height }) {
  const now = base(s).viewportSize();
  if (!same(s.page.viewportSize(), now)) ownSize.add(s.page);
  await Promise.all(open(s).filter((p) => p === s.page || same(p.viewportSize(), now)).map((p) => sized(p, { width, height: height ?? p.viewportSize().height })));
}

// The empty tab a file came through goes once the file is here.
const drop = (w) => { w.download.path().catch(() => {}).finally(() => w.page.close().catch(() => {})); };

// Puts the session on the window in front: the newest that opened, else the one under a window that closed. A window that
// shows nothing in its time stays in arriving, so a later call finds what it shows then.
async function settle(s, { timeout = LOAD_MS } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    let due = naming(s);
    for (const w of [...s.arriving]) {
      const seen = await shows(w, w.late ? 100 : Math.max(100, Math.min(1_000, end - Date.now())));
      if (!s.arriving.includes(w)) continue; // a call beside this one took it
      if (seen === undefined) {
        w.late = Date.now() - w.at > (!blank(w.page) ? LOAD_MS : w.mute ? OPEN_MS : BLANK_MS);
        if (w.late) continue;
        due = true;
        break; // in the order they opened
      }
      s.arriving.splice(s.arriving.indexOf(w), 1);
      if (seen) {
        rank.set(w.page, w.n);
        s.windows.push(w.page);
        s.windows.sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0)); // a slow one goes in under a newer one
        const now = base(s).viewportSize();
        if (same(w.page.viewportSize(), s.usual) && !same(now, s.usual)) await sized(w.page, now);
        s.opened.push(w.page);
      } else if (w.download) drop(w);
      else if (!blank(w.page)) s.left.push(w.page.url());
    }
    if (!due || Date.now() >= end) break;
    await tick();
  }
  // window.close() takes a moment: the page says closed before Playwright hears it, a javascript: link a task later.
  const top = s.windows.at(-1);
  if (s.windows.length > 1 && !top.isClosed() && (await wait.ask(top, () => new Promise((r) => { setTimeout(() => r(window.closed), 20); }), 300)) === true) await top.waitForEvent('close', { timeout: 5_000 }).catch(() => {});
  front(s);
}

// Taken before a press, says whether a window opened since: one an earlier click opened does not count.
const opens = (s) => { const had = s.born; return () => s.born > had; };

// Drops the windows that closed; the last one left is the session's page. With none left the page stays dead, for need().
function front(s) {
  if (!s.windows) return s.page;
  s.left.push(...s.windows.filter((p) => p.isClosed()).map((p) => p.url()));
  s.windows = open(s);
  s.page = s.windows.at(-1) ?? s.page;
  return s.page;
}

// What happened beside the page since the last take, for the result of the call that sees it. windowPending: one that opened
// shows nothing yet; said once for each.
async function take(s) {
  const pending = naming(s) || s.arriving.some((w) => !w.told);
  for (const w of s.arriving) w.told = true;
  const [opened, left, files, prompts] = [s.opened.splice(0), s.left.splice(0), s.files.splice(0), s.prompts.splice(0)];
  const pages = await Promise.all(s.windows.filter((p) => opened.includes(p)).map(async (page) => ({ url: page.url(), title: await wait.within(page.title().catch(() => ''), 1_000, '') })));
  const front = opened.includes(s.page) && pages.pop();
  return { ...(front && { window: front }), ...(pages.length && { windowsUnder: pages }), ...(pending && { windowPending: true }), ...(files.length && { downloaded: files.map((d) => d.suggestedFilename()) }),
    ...(left.length && { windowClosed: left, ...(!s.page.isClosed() && { front: s.page.url() }) }), ...(prompts.length && { prompts }) };
}

// The keys take gives, as a result or an error carries them.
const facts = (out) => Object.fromEntries(['window', 'windowsUnder', 'windowPending', 'downloaded', 'windowClosed', 'front', 'prompts'].filter((k) => out?.[k]).map((k) => [k, out[k]]));

// The first window, which has Lightning when a later one is a Classic page.
const base = (s) => (s.windows && open(s)[0]) || s.page;

// Closes a window as a user does, so its leave-the-page prompt shows. One still open after 2 s is closed over CDP:
// Playwright's own close sends nothing once it has asked, and waits for good.
async function leave(s, page) {
  const closing = (ms) => page.waitForEvent('close', { timeout: ms }).catch(() => {});
  const asked = closing(2_000);
  await wait.within(page.close({ runBeforeUnload: true }).catch(() => {}), 2_000);
  await asked;
  if (page.isClosed()) return;
  const forced = closing(5_000);
  const cdp = await s.context.newCDPSession(page);
  const { targetInfo: { targetId } } = await cdp.send('Target.getTargetInfo');
  await cdp.send('Target.closeTarget', { targetId }).catch(() => {}); // its session can end before it answers
  await forced;
}

// Back to the first window, the others closed: a tool that opens a page opens it there. Each is read first, as a look arms nothing.
async function home(s) {
  await Promise.all((s.windows ? open(s) : [s.page]).map((p) => require('./act').readPage(p, 500)));
  if (!s.windows) return;
  const [files, empty] = [[], []]; // still to show something: not over the page this tool opens
  for (const w of s.arriving.splice(0)) (w.download && blank(w.page) ? files : empty).push(w);
  files.forEach(drop);
  await Promise.all([...open(s).slice(1), ...empty.map((w) => w.page)].map((p) => leave(s, p)));
  front(s);
  s.left.push(...empty.map(({ page }) => (blank(page) ? 'a window that had not loaded yet' : page.url())));
}

// home, for a call that then loads another page there: what the page before said is no evidence on that one.
async function afresh(s) {
  await home(s);
  require('./act').forgetTexts(s.page);
}

// Loads a page, and again when one that was on its way cancelled it (a click that reloads the page): three times at most,
// since an address that gives no page fails the same way.
async function load(s, go, timeout = 60_000) {
  const end = Date.now() + timeout;
  for (let tries = 1; ; tries += 1) {
    const e = await go(wait.left(end)).then(() => null, (err) => err);
    if (!e) return;
    if (!/net::ERR_ABORTED|interrupted by another navigation/.test(e.message)) throw e;
    if (tries === 3) throw new SfUiError('PAGE_NOT_OPENED', 'the browser dropped this page load three times: another page load was on its way, or the address gives no page, as a download does. See what the page shows with sf_page_snapshot, then open it again', { url: s.page.url() });
    await s.page.waitForLoadState('domcontentloaded', { timeout: wait.left(end, 10_000) }).catch(() => {});
  }
}
// Opens an address in the first window: every tool that opens a page goes through here.
async function visit(s, url, { timeout } = {}) {
  await afresh(s);
  await load(s, (left) => s.page.goto(url, { timeout: left }), timeout);
}

// Runs a wait on the session's page and on each window that opens meanwhile, until one holds: on names its page then.
async function watching(s, run) {
  const [asked, waits, seen] = [s.page, [], new Set()];
  let [won, failed] = [null, null];
  const watch = (page) => {
    seen.add(page);
    waits.push(run(page, () => !!won).then((out) => { won ??= { out, page }; }, (e) => { if (page === asked) failed = e; }));
  };
  watch(asked);
  for (;;) {
    for (const w of s.arriving ?? []) if (!seen.has(w.page) && await shows(w, 100)) watch(w.page);
    if (won || failed) break;
    await tick();
  }
  if (!won) await wait.within(Promise.all(waits), 1_000); // a window's last look can end just after; one that hangs holds nothing
  if (!won) throw failed;
  return seen.size > 1 ? { ok: true, ...won.out, on: won.page.url() } : won.out;
}

module.exports = { LOAD_MS, blank, download, track, settle, take, facts, opens, front, base, leave, home, afresh, load, visit, resize, ownSize, watching, answering };
