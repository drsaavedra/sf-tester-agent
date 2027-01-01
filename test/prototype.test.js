'use strict';

// prototype.read on local HTML files: what a file draws, as a list, and that the file reaches nothing outside it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const dgram = require('node:dgram');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { prototype } = require('..');
const { localPage } = require('./helpers');

const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-prototype-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  return (name, html) => { const file = path.join(dir, name); fs.writeFileSync(file, html); return file; };
};
// read(html, options) through one browser; look(html, label) gives the style of the element with that label.
async function reader(t) {
  const write = folder(t);
  const browser = (await localPage(t)).context().browser();
  let n = 0;
  const read = (html, options) => prototype.read(browser, { path: write(`${(n += 1)}.html`, html), ...options });
  return { browser, write, read, look: async (html, label = 'Here') => (await read(html)).elements.find((e) => e.label === label).style };
}
const SCREEN = `<title>Not drawn</title><div id="note"><h1>For the reader</h1><button>Empty list</button></div><main id="screen"></main><script>
  const draw = (rows) => { document.querySelector('#screen').innerHTML = '<h2 style="display:inline">Crew</h2> <span>Draft</span><div><label for="f">Find</label> <input id="f" required> <button>Add</button>'
    + '<button disabled>Send</button></div>' + (rows ? '<label><input type="checkbox" checked> Active</label><p>Two <b>new</b> people</p><button>Add</button>' : '<p>Nobody yet</p>'); };
  draw(true);
  document.querySelector('#note button').onclick = () => { draw(false); setTimeout(() => { document.querySelector('#screen').append('Loaded late'); }, 900); };
</script>`;
const ids = (r) => r.elements.map((e) => e.id);

test('what a file draws: controls, headings and the texts that none of them holds, no org', { timeout: 90_000 }, async (t) => {
  const { browser, write, read } = await reader(t);

  await t.test('a page that a script builds, each element with its state and its neighbours', async () => {
    assert.deepEqual(await read(SCREEN, { root: '#screen' }), { elements: [
      { id: 'heading:Crew', kind: 'heading', label: 'Crew' },
      { id: 'text:Draft', kind: 'text', label: 'Draft', rightOf: 'heading:Crew' },
      { id: 'text:Find', kind: 'text', label: 'Find', below: 'heading:Crew' },
      { id: 'textbox:Find', kind: 'control', role: 'textbox', label: 'Find', state: { disabled: false, required: true, readonly: false }, rightOf: 'text:Find', below: 'heading:Crew' },
      { id: 'button:Add', kind: 'control', role: 'button', label: 'Add', state: { disabled: false }, rightOf: 'textbox:Find', below: 'text:Draft' },
      { id: 'button:Send', kind: 'control', role: 'button', label: 'Send', state: { disabled: true }, rightOf: 'button:Add', below: 'text:Draft' },
      { id: 'checkbox:Active', kind: 'control', role: 'checkbox', label: 'Active', state: { disabled: false, checked: true }, below: 'text:Find' },
      { id: 'text:Active', kind: 'text', label: 'Active', rightOf: 'checkbox:Active', below: 'textbox:Find' },
      { id: 'text:Two new people', kind: 'text', label: 'Two new people', below: 'text:Active' },
      { id: 'button:Add #2', kind: 'control', role: 'button', label: 'Add', state: { disabled: false }, below: 'text:Two new people' },
    ] });
  });

  await t.test('root is the part that is read, and one that matches none or two is refused', async () => {
    assert.deepEqual(ids(await read(SCREEN)).slice(0, 3), ['heading:For the reader', 'button:Empty list', 'heading:Crew'], 'control: without it the note is read too');
    await assert.rejects(read(SCREEN, { root: '#none' }), { code: 'NOT_FOUND', evidence: { root: '#none', count: 0 } });
    await assert.rejects(read(SCREEN, { root: 'div' }), { code: 'AMBIGUOUS' });
    await assert.rejects(read('<main></main><p>Out</p><img src="logo.png">', { root: 'main' }), (e) => e.code === 'NOT_FOUND' && /draws no control/.test(e.message) && e.evidence.blocked[0] === 'logo.png');
  });

  await t.test('two boxes that meet within a browser\'s rounding are still beside each other', async () => {
    const r = await read('<style>button{position:absolute;top:0;width:50.6px;height:20px}</style><button style="left:0">A</button><button style="left:50px">B</button><button style="left:90px">C</button>');
    assert.deepEqual(r.elements.map((e) => e.rightOf), [undefined, 'button:A', 'button:A'], 'C lies over B, so it is beside A');
  });

  await t.test('a line end or a control parts two texts, and one of no letters or signs is none', async () => {
    assert.deepEqual(ids(await read('<p>Show <a href="#">ten</a> rows<br>a page</p><p>&#xE001; </p>')), ['text:Show', 'link:ten', 'text:rows', 'text:a page']);
  });

  await t.test('what is not drawn is left out, and a hidden checkbox is where its label draws the box', async () => {
    const r = await read(`<style>body{overflow:hidden;height:5px} .sr{position:absolute;width:1px;height:1px;overflow:hidden} .shut{height:0;overflow:hidden} .box{display:inline-block;width:16px;height:16px;border:1px solid red} #c{opacity:0;position:absolute;width:0}</style>
      <p hidden>Hidden</p><p style="visibility:hidden">Unseen</p><p style="opacity:0">Clear</p><p class="sr">Only heard</p><div class="shut"><p>Shut</p><button>In shut</button></div><p style="position:absolute;left:-999px">Away</p>
      <div style="height:20px;overflow:auto"><p>Row 1</p><p>Row 2</p></div><div class="shut"><p style="position:fixed;top:400px">Fixed</p><p style="position:absolute;top:440px">Floats</p></div><div style="display:contents;overflow:hidden"><p>Boxless</p></div>
      <div><span>First</span> <input type="checkbox" id="c"><label for="c"><span class="box"></span> Agree</label></div><label><input type="checkbox" style="opacity:0;position:absolute">Plain</label><button style="opacity:0">Ghost</button><svg width="9" height="9"></svg><button>Icon<svg width="9" height="9"></svg></button>`);
    assert.deepEqual(ids(r), ['text:Row 1', 'text:Row 2', 'text:Fixed', 'text:Floats', 'text:Boxless', 'text:First', 'checkbox:Agree', 'text:Agree', 'checkbox:Plain', 'text:Plain', 'button:Icon']);
    assert.deepEqual(r.elements.filter((e) => e.label === 'Agree').map((e) => [e.rightOf, e.style]), [['text:First', undefined], ['checkbox:Agree', undefined]]);
    assert.deepEqual(r.pictures, { svg: 1 }, 'a picture is no element, and the read says it was there');
  });

  await t.test('in shadow roots and slots', async () => {
    const r = await read('<x-card><b>Slotted</b> bare</x-card><script>document.querySelector("x-card").attachShadow({ mode: "open" }).innerHTML = "<style>button{color:#010203}</style><button>Inner</button><slot></slot>";</script>');
    assert.deepEqual(r.elements.map((e) => [e.id, e.style]), [['button:Inner', { color: 'rgb(1, 2, 3)' }], ['text:Slotted bare', undefined]]);
  });

  await t.test('a path that is no HTML file is refused', async () => {
    const relative = path.relative(process.cwd(), write('there.html', '<p>Here</p>'));
    for (const file of [relative, '/nowhere/x.html', os.tmpdir(), __filename, undefined]) await assert.rejects(prototype.read(browser, { path: file }), { code: 'BAD_ARGS' }, String(file));
  });
});

test('a state behind a press, no org', { timeout: 90_000 }, async (t) => {
  const { browser, read } = await reader(t);

  await t.test('press brings the state behind a click, and text one that comes later', async () => {
    const pressed = ids(await read(SCREEN, { root: '#screen', press: ['Empty list'] }));
    assert.deepEqual([pressed.includes('text:Nobody yet'), pressed.includes('checkbox:Active'), pressed.includes('text:Loaded late')], [true, false, false]);
    assert.ok(ids(await read(SCREEN, { root: '#screen', press: ['Empty list'], text: 'Loaded late' })).includes('text:Loaded late'));
    assert.ok(ids(await read('<div role="tab" onclick="this.after(\'Second part\')">Two</div>', { press: ['Two'] })).includes('text:Second part'), 'a tab too');
    await assert.rejects(read(SCREEN, { press: ['Empty'], timeout: 3_000 }), { code: 'NOT_FOUND' });
    await assert.rejects(read(SCREEN, { text: 'Never there', timeout: 3_000 }), { code: 'TIMEOUT' });
    const late = await read('<button onclick="setTimeout(() => this.after(\'First\'), 200); setTimeout(() => this.after(\'Then\'), 400)">Go</button>', { press: ['Go'] });
    assert.ok(ids(late).some((id) => /Then/.test(id)), 'the page is read once it is still');
    assert.deepEqual(ids(await read('<p>Here</p><script>setInterval(() => { document.body.dataset.n = Date.now(); }, 50);</script>')), ['text:Here'], 'and one that never is, all the same');
  });

  await t.test('an open dialog is the screen, and root behind it is refused', async () => {
    const html = '<main><p>Behind</p><button onclick="document.querySelector(\'dialog\').showModal()">New</button></main><dialog><h2>New crew</h2><button>Save</button></dialog>';
    assert.deepEqual(ids(await read(html)), ['text:Behind', 'button:New']);
    assert.deepEqual(ids(await read(html, { press: ['New'] })), ['heading:New crew', 'button:Save']);
    await assert.rejects(read(html, { press: ['New'], root: 'main' }), { code: 'NOT_FOUND' });
  });

  await t.test('a file that never stops is a TIMEOUT, and its page closes', async () => {
    const open = browser.contexts().length;
    await assert.rejects(read('<p>Here</p><script>for (;;);</script>', { timeout: 2_000 }), { code: 'TIMEOUT' });
    assert.equal(browser.contexts().length, open);
  });
});

test('the look that the file\'s own CSS sets on the element itself, no org', { timeout: 90_000 }, async (t) => {
  const { read, look } = await reader(t);
  const RED = { color: 'rgb(255, 0, 0)' };

  await t.test('set by a class, inline, by a variable, in a media query that holds', async () => {
    assert.deepEqual(await look('<style>.s{background:#fff3d6;color:#5c3b00;font-size:12px;border:1px solid #00f;border-radius:4px;width:5em;height:30px;box-sizing:border-box;display:inline-block}</style><span class="s">Here</span>'), {
      color: 'rgb(92, 59, 0)', fontSize: 12, backgroundColor: 'rgb(255, 243, 214)', borderColor: 'rgb(0, 0, 255)', borderRadius: 4, width: 60, height: 30 });
    assert.deepEqual(await look('<button style="color:red;border-bottom:2px solid blue">Here</button>'), { ...RED, borderBottomColor: 'rgb(0, 0, 255)' });
    assert.deepEqual(await look('<style>:root{--a:var(--b);--b:red;--w:50%;--h:40px} p{background:var(--a) none;color:var(--none, rgb(1, 2, 3));width:var(--w);height:var(--h);border-radius:var(--gone)}</style><p>Here</p>'), { color: 'rgb(1, 2, 3)', backgroundColor: 'rgb(255, 0, 0)', height: 40 });
    assert.deepEqual(await look('<style>@media (min-width:600px){p{color:red}} @media (min-width:6000px){p{font-size:40px}}</style><p>Here</p>'), RED);
  });

  await t.test('not one that is inherited, comes from *, or is no colour or length of its own', async () => {
    for (const css of ['div{color:red;font-size:30px}', '*{color:red;font-size:30px}', 'div *{color:red}', 'p{color:inherit;background:none;border:1px solid}', 'p{background:transparent;border:0 solid red}',
      'p{width:50%;height:calc(10vh + 2px);font-size:120%;border-radius:50%}', 'p{width:auto;font-size:large}', 'p{colour:red;/*color:red;*/}', 'p::before{color:red}']) {
      assert.equal(await look(`<style>${css}</style><div><p>Here</p></div>`), undefined, css);
    }
    assert.equal(await look('<style>span{width:50px}</style><span>Here</span>'), undefined, 'an inline box takes no width');
  });

  await t.test('the rule that wins is the one that tells', async () => {
    assert.equal(await look('<style>p{color:red;font-size:12px} *{color:blue!important} #p{font-size:2vw}</style><p id="p">Here</p>'), undefined);
    assert.deepEqual(await look('<style>p{color:red!important} #p{color:inherit}</style><p id="p">Here</p>'), RED);
  });

  await t.test('a text that shares its box tells its letters only, and one in several elements what holds them all', async () => {
    const shared = '<style>div{color:red;background:#eee;width:300px}</style><div>Here <button>Go</button></div>';
    assert.deepEqual(await look(shared), RED);
    assert.deepEqual(await look(shared.replace('<button>Go</button>', '')), { ...RED, backgroundColor: 'rgb(238, 238, 238)', width: 300 }, 'control: alone it tells the box too');
    assert.deepEqual(await look('<style>p{color:red} b{color:blue}</style><p>Are <b>we</b></p>', 'Are we'), RED);
    assert.deepEqual(await look('<style>b{color:red;border-radius:4px}</style><p><a href="#">Link</a> <b>Here</b> <i hidden>x</i></p>'), { ...RED, borderRadius: 4 }, 'the blank before it is not part of it');
    assert.deepEqual(ids(await read('<p><b>Two</b> <i>parts</i></p>')), ['text:Two parts']);
  });

  await t.test('at rest: no hover or focus of the button pressed last, and past a transition', async () => {
    const html = '<style>button{color:red;background:#fff;transition:background 2s} button:hover{color:blue} button:focus{color:green} .on{background:#000} p{color:red;animation:blink 1s infinite} @keyframes blink{to{opacity:.5}}</style><button onclick="this.className=\'on\'">Here</button><p>Blinks</p>';
    const r = await read(html, { press: ['Here'] });
    assert.deepEqual(r.elements.map((e) => e.style), [{ backgroundColor: 'rgb(0, 0, 0)' }, RED]);
    assert.deepEqual((await read(html.replace('button:focus{color:green}', ''), { press: ['Here'] })).elements[0].style.color, 'rgb(255, 0, 0)');
  });
});

test('a file reaches no network and no local file, no org', { timeout: 90_000 }, async (t) => {
  const { browser, write } = await reader(t);
  const reached = { tcp: 0, udp: 0 };
  const tcp = net.createServer((c) => { reached.tcp += 1; c.on('error', () => {}); c.end('HTTP/1.1 200 OK\r\ncontent-length: 0\r\naccess-control-allow-origin: *\r\n\r\n'); });
  const udp = dgram.createSocket('udp4', () => { reached.udp += 1; });
  await new Promise((ok) => { tcp.listen(0, '127.0.0.1', ok); });
  await new Promise((ok) => { udp.bind(0, '127.0.0.1', ok); });
  t.after(() => { tcp.close(); udp.close(); });
  const [at, far] = [`127.0.0.1:${tcp.address().port}`, `http://127.0.0.1:${tcp.address().port}`];
  const secret = write('secret.js', 'document.querySelector("#out").textContent = "Secret read";');
  const file = write('asks.html', `<link rel="preconnect" href="${far}"><link rel="stylesheet" href="${far}/a.css"><link rel="stylesheet" href="b.css"><p id="out">Nothing read</p><img src="${far}/a.png"><iframe src="${far}/frame"></iframe>
    <iframe src="${pathToFileURL(secret)}"></iframe><script src="${pathToFileURL(secret)}"></script><script>
    const said = (e) => document.body.append(Object.assign(document.createElement('p'), { textContent: e }));
    const call = (w) => { const c = new w.RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udp.address().port}' }] }); c.createDataChannel('x'); c.createOffer().then((o) => c.setLocalDescription(o)); };
    const go = (run) => { try { run(); } catch (e) { /* the lock */ } };
    go(() => call(window));
    go(() => { const f = document.createElement('iframe'); document.body.append(f); call(f.contentWindow); });
    go(() => new WebSocket('ws://${at}/socket'));
    go(() => navigator.sendBeacon('${far}/beacon', document.cookie));
    go(() => window.open('${far}/window'));
    go(() => new Worker(URL.createObjectURL(new Blob(['fetch("${far}/worker"); new WebSocket("ws://${at}/worker-socket")']))));
    fetch('${far}/data').catch(() => said('No data'));
    fetch('${pathToFileURL(secret)}').then(() => said('Fetched'), () => said('No file'));
    setTimeout(() => { location.href = '${far}/away'; }, 100);
  </script>`);

  await t.test('control: in a page with no locks the same file reaches all three', async () => {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(file).href, { waitUntil: 'commit' });
    await page.getByText('Secret read').waitFor({ timeout: 5_000 });
    for (const end = Date.now() + 5_000; !(reached.tcp && reached.udp) && Date.now() < end;) await page.waitForTimeout(50);
    assert.ok(reached.tcp > 0 && reached.udp > 0, JSON.stringify(reached));
    await page.context().close();
  });

  await t.test('read from the tester, it reaches none, draws what it holds and names what it asked for', async () => {
    await new Promise((ok) => { setTimeout(ok, 500); });
    Object.assign(reached, { tcp: 0, udp: 0 });
    const r = await prototype.read(browser, { path: file });
    assert.deepEqual(reached, { tcp: 0, udp: 0 });
    assert.deepEqual(r.elements.map((e) => e.label).sort(), ['No data', 'No file', 'Nothing read'], 'the page that asked to leave stayed');
    for (const x of ['b.css', `${far}/a.css`, `${far}/a.png`, `${far}/data`, `${far}/away`]) assert.ok(r.blocked.includes(x), `${x} of ${r.blocked}`);
  });

  await t.test('it starts with no cookie of another page', async () => {
    const page = await browser.newPage();
    await page.context().addCookies([{ name: 'sid', value: 'x', domain: 'prototype.invalid', path: '/' }]);
    const r = await prototype.read(browser, { path: write('cookie.html', '<p id="c"></p><script>document.querySelector("#c").textContent = `Cookies: ${document.cookie || "none"}`;</script>') });
    assert.equal(r.elements[0].label, 'Cookies: none');
    await page.context().close();
  });
});
