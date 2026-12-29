'use strict';

// Preloaded into server.js (node -r) for the window and prompt tests: a real Chrome on a site served from here, no org.
const lib = require('..');

const FIRST = `<main><h1>First</h1><a href="/second" target="_blank">Open second</a><a href="/file" target="_blank">Open file</a>
  <button onclick="setTimeout(() => window.open('/second'), 1500)">Open late</button>
  <button onclick="window.open('/second'); window.open('/third')">Open two</button>
  <button onclick="const f = window.open(''); setTimeout(() => { f.location = '/file'; }, 100)">Blank file</button>
  <button onclick="const w = window.open(''); w.document.write('<main><h1>Written</h1></main>')">Write one</button>
  <button onclick="say('confirm ' + confirm('Delete it?'))">Ask confirm</button>
  <button onclick="say('prompt ' + prompt('Name it', 'Draft'))">Ask prompt</button>
  <button onclick="setTimeout(() => say('late ' + confirm('Still there?')), 800)">Ask late</button>
  <button onclick="window.addEventListener('beforeunload', (e) => e.preventDefault()); say('guarded')">Guard</button><a href="/third">Go third</a>
  <button onclick="alert('Noted'); say('noted')">Ask alert</button><p id="out"></p></main><script>const say = (t) => { document.getElementById('out').textContent = t; };</script>`;
const PAGES = {
  '/lightning/n/First': FIRST,
  '/second': '<title>Second title</title><main><h1>Second</h1><button onclick="window.close()">Close me</button><button onclick="setTimeout(() => window.close(), 500)">Close soon</button><button onclick="console.error(\'from second\')">Fail</button><button onclick="window.dispatchEvent(new CustomEvent(\'force:showToast\', { detail: { type: \'success\', title: \'Raised\' } }))">Toast</button></main>',
  '/third': '<title>Third title</title><main><h1>Third</h1></main>',
};
lib.session.fromAlias = async () => ({});
lib.session.loginAsEnabled = async () => ({ loginAs: true });
lib.form.editRecord = async (s) => ({ page: s.page, missing: [], model: { source: 'pageLayout', fields: [] } });
lib.form.cancel = async () => {};
lib.session.start = async () => {
  const browser = await require('playwright-core').chromium.launch({ channel: lib.session.browserChannel(), headless: true });
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  await context.route('**/*', async (r) => {
    const { pathname } = new URL(r.request().url());
    if (pathname === '/second') await new Promise((ok) => { setTimeout(ok, 400); }); // a server's round trip, before which Playwright names no page
    if (pathname === '/file') return r.fulfill({ body: 'x', headers: { 'content-disposition': 'attachment; filename="a.txt"' } });
    return r.fulfill(PAGES[pathname] ? { contentType: 'text/html', body: PAGES[pathname] } : { status: 404, body: '' });
  });
  const toasts = await lib.act.recordToasts(context);
  const s = { browser, context, page: await context.newPage(), toasts, origin: 'http://org.test', instanceUrl: 'http://org.test', apiVersion: '60.0', tokenUserId: '005', errors: [], dropped: 0 };
  lib.session.hear(s);
  await lib.window.track(s);
  return s;
};
