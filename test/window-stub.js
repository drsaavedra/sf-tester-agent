'use strict';

// Preloaded into server.js (node -r) for the window and prompt tests: a real Chrome on a site served from here, no org.
const lib = require('..');

const FIRST = `<main><h1>First</h1><input aria-label="Note"><input type="checkbox" aria-label="Tick">
  <button onkeydown="if (event.altKey) event.preventDefault()">Stops keys</button><button onkeydown="if (event.altKey && event.key === 'ArrowLeft') this.className = 'moved'">Marks keys</button><button onkeydown="if (event.altKey) this.previousSibling.focus()">Moves focus</button><button onkeydown="if (event.altKey) history.replaceState({}, '', '?moved')">Moves on</button><iframe title="inner" srcdoc="<button>Inner</button>"></iframe><a href="/second" target="_blank">Open second</a><a href="/file" target="_blank">Open file</a>
  <button onclick="setTimeout(() => window.open('/second'), 1500)">Open late</button>
  <button onclick="setTimeout(() => window.open('/second'), 600); setTimeout(() => say('Export done'), 2500)">Export</button>
  <button onclick="window.open('/second'); window.open('/third')">Open two</button><button onclick="window.open('/second', '', 'width=500,height=400')">Open sized</button><button onclick="setTimeout(() => console.log('close me'), 500)">Close all</button>
  <button onclick="window.open('/busy')">Open busy</button><button onclick="window.open('/hang', '', 'noopener')">Open hang</button><button onkeydown="if (event.key === 'F5') setTimeout(() => { const end = Date.now() + 6000; while (Date.now() < end); }, 50)">Hangs on a key</button><a href="/stuck" target="_blank">Open stuck</a><button onclick="window.open('/slow')">Open slow</button><button onclick="setTimeout(() => window.open('/slow'), 300)">Open slow late</button>
  <button onclick="const e = window.open(''); setTimeout(() => { e.location = '/third'; }, 5000)">Open empty</button>
  <button onclick="window.open('/file'); window.open('/file2')">Two files</button><button onclick="window.open('/slowfile2')">Slow export</button><button onclick="setTimeout(() => window.open('/file'), 3000)">Own export</button><button onclick="setTimeout(() => window.open('/file2'), 600)">File late</button>
  <button onclick="const f = window.open(''); setTimeout(() => { f.location = '/file'; }, 100)">Blank file</button>
  <button onclick="const w = window.open(''); w.document.write('<main><h1>Written</h1></main>')">Write one</button>
  <button onclick="say('confirm ' + confirm('Delete it?'))">Ask confirm</button>
  <button onclick="say('prompt ' + prompt('Name it', 'Draft'))">Ask prompt</button>
  <button onclick="setTimeout(() => say('late ' + confirm('Still there?')), 800)">Ask late</button>
  <button onclick="window.addEventListener('beforeunload', (e) => e.preventDefault()); say('guarded')">Guard</button><a href="/third">Go third</a>
  <button onclick="setTimeout(() => say('old ' + confirm('Old question?')), 900)">Ask old</button>
  <button class="soon" disabled>Quiet soon</button><button class="soon" disabled onclick="say(document.getElementById('out').textContent + ', new ' + confirm('Delete all?'))">Delete soon</button>
  <button onclick="const set = (off) => document.querySelectorAll('.soon').forEach((b) => { b.disabled = off; }); set(true); setTimeout(set, 2000, false)">Enable</button>
  <button onclick="setTimeout(() => { confirm('One?'); setTimeout(() => confirm('Two?'), 150); }, 300)">Ask twice</button>
  <button onclick="alert('Noted'); say('noted')">Ask alert</button>
  <button onclick="setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<div role=dialog aria-label=Late><button>Go late</button></div>'), 2500)">Late dialog</button>
  <span style="position:relative"><input type="checkbox" id="agree" style="width:16px;height:16px;margin:0" onclick="say('agree ' + confirm('Agree?'))"><label for="agree"><span style="position:absolute;left:0;top:0;width:16px;height:16px;background:#ccc"></span>Agree</label></span><p id="out"></p></main><script>const say = (t) => { document.getElementById('out').textContent = t; };</script>`;
const REPORT = (h1) => `<main><iframe title="Analytics" srcdoc="<body><div id=b></div><script>setTimeout(() => { b.innerHTML = '<h1>${h1}</h1><p>Total Records 3</p><a href=/third>Drill in</a><a href=/second target=_blank>Own window</a>'; }, 600)</script></body>"></iframe></main>`;
const PAGES = {
  '/lightning/page/home': `<main><h1>Home</h1><button onclick="history.pushState({}, '', '/lightning/r/X/001'); document.querySelector('main').innerHTML = '<h1>Record</h1>'">Go inside</button></main>
    <script>addEventListener('popstate', () => setTimeout(() => { document.querySelector('main').innerHTML = '<h1>Home again</h1>'; }, 2_500));</script>`,
  '/lightning/page/ticks': `<main><h1>Left</h1><p id="clock">Updated a minute ago</p><button onclick="history.pushState({}, '', '/lightning/r/X/002'); this.remove()">On</button></main><p>Header</p>
    <script>addEventListener('popstate', () => { setTimeout(() => { clock.innerHTML = '<b>Updated just now</b>'; }, 300); setTimeout(() => { document.querySelector('main').innerHTML = '<h1>Came back</h1>'; }, 3_000); });</script>`,
  '/lightning/o/X/list': `<main><h1>List</h1><button onclick="history.pushState({}, '', '/lightning/r/Report/00O000000000005/view'); document.querySelector('main').innerHTML = '<iframe title=Analytics></iframe>'; document.querySelector('iframe').srcdoc = '<h1>Report: In app</h1><p>Total Records 5</p>'">To report</button></main>
    <script>addEventListener('popstate', () => setTimeout(() => { document.querySelector('main').innerHTML = '<h1>List again</h1>'; }, 2_500));</script>`,
  '/one/one.app': '<p>Header</p><script>setTimeout(() => { document.body.insertAdjacentHTML("beforeend", "<main><h1>Results</h1></main>"); }, 2_500)</script>',
  '/lightning/cmp/c__contents': '<main style="display:contents"><div id="h"></div></main><script>h.attachShadow({ mode: "open" }).innerHTML = "<div style=display:contents><p>Inside contents</p></div>";</script>',
  '/hang': `<title>Hang</title><main><h1>Hang</h1></main><script>addEventListener('beforeunload', (e) => e.preventDefault()); setTimeout(() => { const end = Date.now() + 30000; while (Date.now() < end); }, 900)</script>`,
  '/lightning/page/chatter': `<main><h1>Chatter</h1><button onclick="history.pushState({}, '', '/lightning/page/chatter?post=1')">Stay</button></main>`,
  '/lightning/flow/Hidden_First': '<main style="display:none">Old tab</main><main id="f">Loading</main><script>setTimeout(() => { f.innerHTML = "<h1>Step</h1>"; }, 2_500)</script>',
  '/lightning/flow/Late_Main': '<p>Header</p><script>setTimeout(() => { document.body.insertAdjacentHTML("beforeend", "<main>Flow \\"x\\" is not found or doesn\'t have an active version</main>"); }, 2_500)</script>',
  '/lightning/flow/French': '<main>Flux introuvable</main><script>window.$A = { get: () => "fr" };</script>',
  '/lightning/cmp/c__shadowCard': '<main><div id="h"></div></main><script>h.attachShadow({ mode: "open" }).innerHTML = "<style>h1 { color: red }</style><h1>Native</h1>";</script>',
  '/lightning/flow/Good_Flow': '<div role="main"><article role="main" id="f">Loading</article></div><p>Header</p><script>setTimeout(() => { f.innerHTML = "<h1>Step</h1><p>one</p>"; }, 2_500)</script>',
  '/lightning/flow/No_Flow': '<main>Flow "No_Flow" is not found or doesn\'t have an active version. Contact your admin for more information.</main>',
  '/lightning/cmp/c__myCard': '<main><h1>Card</h1></main>',
  '/lightning/r/Report/00O000000000001/view': REPORT('Report: Sales'),
  '/lightning/r/Report/00O000000000009/view': '<main><h1>No frame here</h1></main>',
  '/lightning/r/Report/00O000000000002/view': REPORT('Report: Plain').replace('title="Analytics"', 'name="rep:1"'),
  '/lightning/r/Report/00O000000000003/view': REPORT('Report: Quoted').replace('title="Analytics"', "title='The &quot;big&quot; one'"),
  '/lightning/r/Report/00O000000000004/view': REPORT('Report: Bare').replace('title="Analytics"', ''),
  '/lightning/r/Dashboard/01Z000000000001/view': REPORT('Looks like something went wrong.'),
  '/lightning/r/Dashboard/01Z000000000002/view': REPORT('<span>Dashboard</span> -'),
  '/lightning/r/Dashboard/01Z000000000003/view': REPORT('<span>Dashboard</span> -').replace('}, 600)', "; setTimeout(() => { b.querySelector('h1').textContent = 'Dashboard Sales'; }, 3000) }, 600)"),
  '/lightning/flow/No_Access': '<main><div role="status">You do not have the level of access necessary to perform the operation you requested. Please contact the owner of the record or your administrator if access is necessary.</div></main>',
  '/lightning/n/First': FIRST,
  '/lightning/n/Signs': '<main><h1>Signs</h1><input aria-label="User"><input type="password" aria-label="Pass">'
    + ['value="hun" type="password" aria-label="Short"', `type="password" aria-label="Quoted" value='hunter2" and more'`, 'aria-label="Plain" value="hunter2"'].map((box) => `<div style="position:relative"><input ${box}><b style="position:absolute;inset:0;background:#ccc">Cover</b></div>`).join('')
    + `<button onclick="for (const b of document.querySelectorAll('[type=password]')) b.type = 'text'">Show</button><p>Write &lt;input type="password"> &lt;apex:outputText value="Hello"/></p></main>`,
  '/lightning/n/Greets': `<main id="m"><h1>Under</h1></main><script>setTimeout(() => { m.setAttribute('aria-hidden', 'true'); document.body.insertAdjacentHTML('beforeend', '<div role=dialog aria-label="New Order"><button>Save</button></div>'); }, 500)</script>`,
  '/lightning/r/Account/001000000000002/view': FIRST,
  '/lightning/n/Crew': require('node:fs').readFileSync(require('node:path').join(__dirname, 'prototype', 'crew.html'), 'utf8'),
  '/second': '<title>Second title</title><main><h1>Second</h1><a href="/third">On to third</a><button onclick="window.addEventListener(\'beforeunload\', (e) => e.preventDefault())">Hold</button><button onclick="window.close()">Close me</button><button onclick="setTimeout(() => window.close(), 500)">Close soon</button><button onclick="setTimeout(() => window.close(), 1500)">Close later</button><button disabled>Submit order</button><input aria-label="Box" oninput="window.close()"><button onclick="console.error(\'from second\')">Fail</button><button onclick="window.dispatchEvent(new CustomEvent(\'force:showToast\', { detail: { type: \'success\', title: \'Raised\' } }))">Toast</button></main>',
  '/busy': '<title>Busy title</title><main><h1>Busy</h1></main><script>setTimeout(() => { const end = Date.now() + 9000; while (Date.now() < end); }, 500)</script>',
  '/stuck': '<title>Stuck</title><main><h1>Stuck</h1></main><script>const end = Date.now() + 15000; while (Date.now() < end);</script>',
  '/slow': '<title>Slow title</title><main><h1>Slow page</h1></main>',
  '/third': '<title>Third title</title><main><h1>Third</h1></main>',
};
lib.session.fromAlias = async () => ({});
lib.session.loginAsEnabled = async () => ({ loginAs: true });
lib.form.editRecord = async (s) => ({ page: s.page, missing: [], model: { source: 'pageLayout', fields: [] } });
lib.form.cancel = async (f) => { await f.page.evaluate(() => { document.getElementById('out').textContent = 'cancelled'; }); };
lib.form.save = async (f) => ({ outcome: 'saved', touched: !!f.touched });
lib.discover.renderedPage = async () => 'Order_Record_Page';
lib.discover.lwcOnPage = async () => null;
const DIALOG = "setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<div role=dialog aria-label=Quick><button>Go</button></div>'), 1000)";
const ACTIONS = { Print: "window.open('/second')", Slow: "window.open('/slow')", Both: `window.open('/second'); ${DIALOG}`, Export: "window.open('/file')", Quick: DIALOG };
lib.discover.actions = async (s, id) => {
  const { page } = s;
  if (id === 'closes it') { await lib.window.home(s); await page.title(); } // still on the window it closed
  if (id === 'has a bug') { await page.close(); throw new TypeError('a bug'); }
  await lib.nav.openRecord(s, id); await new Promise((ok) => { setTimeout(ok, 700); }); return Object.keys(ACTIONS).map((apiName) => ({ apiName, label: apiName }));
};
lib.nav.openRecord = async (s, id) => { await lib.window.home(s); await s.page.goto(s.origin + (id.startsWith('/') ? id : `/lightning/r/Account/${id}/view`)); return { objectApiName: 'Account' }; };
PAGES['/lightning/r/Account/001000000000001/view'] = `${FIRST}<records-highlights2>${Object.entries(ACTIONS).map(([name, run]) => `<button onclick="${run}">${name}</button>`).join('')}</records-highlights2>`;
lib.session.start = async () => {
  const browser = await require('playwright-core').chromium.launch({ channel: lib.session.browserChannel(), headless: true });
  const context = await lib.act.newContext(browser, { viewport: { width: 1000, height: 700 } });
  await context.route('**/*', async (r) => {
    const { pathname } = new URL(r.request().url());
    if (pathname === '/second') await new Promise((ok) => { setTimeout(ok, 400); }); // a server's round trip, before which Playwright names no page
    if (pathname === '/slow') await new Promise((ok) => { setTimeout(ok, 7_000); });
    if (pathname === '/slowfile2') await new Promise((ok) => { setTimeout(ok, 6_500); });
    if (/^\/(slow)?file/.test(pathname)) return r.fulfill({ body: 'x', headers: { 'content-disposition': `attachment; filename="${pathname === '/file' ? 'a' : 'b'}.txt"` } });
    return r.fulfill(PAGES[pathname] ? { contentType: 'text/html', body: PAGES[pathname] } : { status: 404, body: '' });
  });
  context.on('console', (m) => { if (m.text() === 'close me') m.page().close(); }); // as a person closes the only window
  const toasts = await lib.act.recordToasts(context);
  const s = { browser, context, page: await context.newPage(), toasts, origin: 'http://org.test', instanceUrl: 'http://org.test', apiVersion: '60.0', tokenUserId: '005', errors: [], dropped: 0 };
  lib.session.hear(s);
  await lib.window.track(s);
  return s;
};
