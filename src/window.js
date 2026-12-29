'use strict';

// The windows a page opens and the browser prompts it raises, kept on the session. A window becomes s.page only in
// settle, which the server runs around each tool call: a swap in the middle of one would act on two pages.
const wait = require('./wait');

const LOAD_MS = 30_000; // a cold Printable View took 3.8 s from its window to its load (measured on a scratch org)
const tick = () => new Promise((r) => { setTimeout(r, 50); });
const blank = (page) => /^(about:blank)?$/.test(page.url());
const open = (s) => s.windows.filter((p) => !p.isClosed());

async function track(s) {
  Object.assign(s, { windows: [s.page], arriving: [], opening: new Set(), prompts: [], opened: [], left: [], files: [] });
  // A download through a tab Chrome closes itself is heard on the page that opened the tab.
  const files = (page) => page.on('download', (d) => s.files.push(d.suggestedFilename()));
  files(s.page);
  // Chrome names a new window before the click that opens it returns; Playwright's page event comes about 250 ms later.
  const cdp = await s.browser.newBrowserCDPSession();
  cdp.on('Target.targetDestroyed', ({ targetId }) => s.opening.delete(targetId));
  cdp.on('Target.targetCreated', ({ targetInfo: t }) => { if (t.type === 'page' && !t.subtype) s.opening.add(t.targetId); });
  await cdp.send('Target.setDiscoverTargets', { discover: true });
  s.opening.clear(); // the targets there before
  s.context.on('page', (page) => {
    s.opening.delete([...s.opening][0]);
    const w = { page };
    files(page);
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
  s.prompts.push({ type, message: d.message(), ...(type === 'prompt' && { default: d.defaultValue() }), answer: ok ? yes : no, ...(text !== undefined && { text }) });
  await (ok ? d.accept(text) : d.dismiss()).catch(() => {}); // its page closed first
}

// Runs a click whose prompts get this answer, and waits for the first; prompted says whether one showed.
async function answering(s, given, run, { timeout = 10_000 } = {}) {
  const before = s.prompts.length;
  s.answer = given;
  try {
    const out = await run();
    for (const end = Date.now() + timeout; s.prompts.length === before && Date.now() < end;) await tick();
    return { out, prompted: s.prompts.length > before };
  } finally { delete s.answer; }
}

// True once a window shows a document; false when it closed, or was only the tab a download came through.
async function shows(w, end) {
  const { page } = w;
  while (!page.isClosed() && !w.download && blank(page) && Date.now() < end) {
    if (await page.evaluate(() => document.body?.childNodes.length > 0).catch(() => false)) break; // written by its opener
    await tick();
  }
  if (page.isClosed() || (w.download && blank(page))) return false;
  await page.waitForLoadState('domcontentloaded', { timeout: wait.left(end) }).catch(() => {});
  if (/\/lightning\//.test(page.url())) await wait.lightning(page, { timeout: wait.left(end) }).catch(() => {});
  return !page.isClosed();
}

// Puts the session on the window in front: the newest that opened, else the one under a window that closed.
async function settle(s) {
  if (!s.windows) return;
  for (const end = Date.now() + 5_000; s.opening.size && Date.now() < end;) await tick();
  s.opening.clear();
  while (s.arriving.length) {
    const w = s.arriving.shift();
    if (await shows(w, Date.now() + LOAD_MS)) {
      s.windows.push(w.page);
      if (s.size) await w.page.setViewportSize(s.size).catch(() => {}); // sf_viewport holds for the session
      s.opened.push(w.page);
    } else if (w.download) {
      w.download.path().catch(() => {}).finally(() => w.page.close().catch(() => {}));
    } else if (!blank(w.page)) s.left.push(w.page.url());
  }
  // window.close() takes a moment: the page says closed before Playwright hears it, a javascript: link a task later.
  const top = s.windows.at(-1);
  if (s.windows.length > 1 && !top.isClosed() && await top.evaluate(() => new Promise((r) => { setTimeout(() => r(window.closed), 20); })).catch(() => top.isClosed())) await top.waitForEvent('close', { timeout: 5_000 }).catch(() => {});
  front(s);
}

// Drops the windows that closed; the last one left is the session's page. With none left the page stays dead, for need().
function front(s) {
  if (!s.windows) return s.page;
  s.left.push(...s.windows.filter((p) => p.isClosed()).map((p) => p.url()));
  s.windows = open(s);
  s.page = s.windows.at(-1) ?? s.page;
  return s.page;
}

// What happened beside the page since the last take, for the result of the call that sees it.
async function take(s) {
  if (!s.windows) return {};
  const [opened, left, files, prompts] = [s.opened.splice(0), s.left.splice(0), s.files.splice(0), s.prompts.splice(0)];
  const pages = await Promise.all(opened.filter((p) => s.windows.includes(p)).map(async (page) => ({ url: page.url(), title: await page.title().catch(() => '') })));
  return { ...(pages.length && { window: pages.at(-1) }), ...(pages.length > 1 && { windowsUnder: pages.slice(0, -1) }), ...(files.length && { downloaded: files }),
    ...(left.length && { windowClosed: left, page: s.page.url() }), ...(prompts.length && { prompts }) };
}

// The first window, which has Lightning when a later one is a Classic page.
const base = (s) => (s.windows && open(s)[0]) || s.page;

// Back to the first window, the others closed: a tool that opens a page opens it there.
async function home(s) {
  if (!s.windows || s.windows.length < 2) return;
  await Promise.all(open(s).slice(1).map((p) => p.close()));
  front(s);
}

// A wait on the page goes on in a window that opens over it meanwhile.
async function follow(s, run) {
  if (!s.windows) return run();
  let done = false;
  const came = (async () => { while (!done) { if (s.opening.size || s.arriving.length) return true; await tick(); } return false; })();
  const waiting = run();
  const first = await Promise.race([waiting.then(() => false, () => false), came]);
  done = true;
  if (!first) return waiting;
  waiting.catch(() => {}); // left on the page under the window
  const page = s.page;
  await settle(s);
  return s.page === page ? waiting : follow(s, run);
}

module.exports = { track, settle, take, front, base, home, follow, answering };
