'use strict';

// session.start, assertIs, loginAsEnabled, loginAs against a real scratch org.
// Each guard has a positive test and one that must fail when its precondition is removed.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { session, act } = require('..');
const { auth, env, skip, localPage, startSession, endIfStarted } = require('./helpers');
// endIfStarted: a start the test expects to fail is still ended if it resolves, so a regression cannot leave Chrome running.

// A stub cookie jar: loginAs empties it before a Login As over another.
const JAR = { clearCookies: async () => {} };

test('a login marks the session once it has proved the user, and a failed one clears the last', { timeout: 30_000 }, async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, text: async () => '<enableAdminLoginAsAnyUser>true</enableAdminLoginAsAnyUser>' }));
  const page = { goto: async () => {}, waitForURL: async () => {}, waitForFunction: async () => {}, evaluate: async () => '005someoneelse' };
  const s = { instanceUrl: 'https://x', apiVersion: '60.0', orgId: '00D', loggedInAs: '005earlier', page, context: JAR };
  await assert.rejects(session.loginAs(s, '005new'), /WRONG_USER/);
  assert.equal(s.loggedInAs, 'unknown', 'not the alias user, and not the last one');
  page.evaluate = async () => '005new';
  await session.loginAs(s, '005new');
  assert.equal(s.loggedInAs, '005new');
});

test('a gone looks on after a login for a text that only the page before it showed', { timeout: 30_000 }, async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, text: async () => '<enableAdminLoginAsAnyUser>true</enableAdminLoginAsAnyUser>' }));
  const page = await localPage(t);
  await page.setContent('<main>Draft</main>');
  await act.armToasts(page);
  await page.evaluate(() => { document.querySelector('main').textContent = 'Home'; });
  const gone = async () => (await act.waitFor(page, { text: 'Draft', gone: true, timeout: 1_000 })).cutShort;
  assert.equal(await gone(), undefined, 'control: the last action took it');
  const own = { goto: async () => {}, waitForURL: async () => {}, waitForFunction: async () => {}, evaluate: async () => '005new' };
  await session.loginAs({ instanceUrl: 'https://x', apiVersion: '60.0', orgId: '00D', page: Object.assign(page, own), context: JAR }, '005new');
  for (const k of Object.keys(own)) delete page[k];
  assert.equal(await gone(), true);
});

test('a login reads the page it leaves, so a later gone of its text is not of a text never seen', { timeout: 30_000 }, async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, text: async () => '<enableAdminLoginAsAnyUser>true</enableAdminLoginAsAnyUser>' }));
  const page = await localPage(t);
  await page.setContent('<main>Discount</main>');
  const own = { goto: () => page.setContent('<main>Home</main>'), waitForURL: async () => {}, waitForFunction: async () => {}, evaluate: async () => '005new' };
  await session.loginAs({ instanceUrl: 'https://x', apiVersion: '60.0', orgId: '00D', page: Object.assign(page, own), context: JAR }, '005new');
  for (const k of Object.keys(own)) delete page[k];
  const mark = async (text) => (await act.waitFor(page, { text, gone: true, timeout: 0 })).neverSeen;
  assert.deepEqual([await mark('Discount'), await mark('Discuont')], [undefined, true]);
});

// No org: the key-prefix map discover reads record ids by is the last user's object list, so a new user gets none.
test('a login drops the last user\'s key-prefix map, whether or not it proves the user', { timeout: 30_000 }, async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, text: async () => '<enableAdminLoginAsAnyUser>true</enableAdminLoginAsAnyUser>' }));
  const page = { goto: async () => {}, waitForURL: async () => {}, waitForFunction: async () => {}, evaluate: async () => '005new' };
  const s = { instanceUrl: 'https://x', apiVersion: '60.0', orgId: '00D', page, context: JAR, keyPrefixes: { a01: 'Admin_Only__c' } };
  await session.loginAs(s, '005new');
  assert.equal(s.keyPrefixes, undefined);
  s.keyPrefixes = { a01: 'Admin_Only__c' };
  await assert.rejects(session.loginAs(s, '005other'), /WRONG_USER/);
  assert.equal(s.keyPrefixes, undefined);
  await session.loginAs(s, '005new'); // control: a session with no map yet logs in as before
  assert.equal(s.loggedInAs, '005new');
});

// No org: a Login As over an active one hangs on servlet.su (L30), so an empty jar and frontdoor make the admin again.
test('loginAs ends the active Login As first, no org', { timeout: 30_000 }, async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, text: async () => '<enableAdminLoginAsAnyUser>true</enableAdminLoginAsAnyUser>' }));
  const [visited, bounds] = [[], []];
  let as = '005probe';
  const page = {
    goto: async (u, o) => { visited.push(u); bounds.push(o?.timeout); },
    waitForURL: async (u, o) => { bounds.push(o?.timeout); }, waitForFunction: async () => {},
    evaluate: async () => as,
  };
  const context = { clearCookies: async () => { visited.push('https://x/clear-cookies'); } };
  const s = { instanceUrl: 'https://x', accessToken: 'tok', apiVersion: '60.0', orgId: '00D', tokenUserId: '005admin', page, context };
  const paths = () => visited.map((u) => new URL(u).pathname);
  await session.loginAs(s, '005probe'); // control: a first Login As visits only servlet.su
  assert.deepEqual(paths(), ['/servlet/servlet.su']);
  visited.length = 0; as = '005other';
  await session.loginAs(s, '005other');
  assert.deepEqual(paths(), ['/clear-cookies', '/secur/frontdoor.jsp', '/servlet/servlet.su'], 'an empty jar, the token login, then the new Login As');
  assert.equal(new URL(visited[1]).searchParams.get('sid'), 'tok');
  visited.length = 0; as = '005admin';
  await session.loginAs(s, '005admin'); // back to the admin: the token login is the whole move
  assert.deepEqual(paths(), ['/clear-cookies', '/secur/frontdoor.jsp']);
  assert.equal(s.loggedInAs, '005admin');
  visited.length = 0; as = '005probe';
  await session.loginAs(s, '005probe'); // as the admin again, no Login As is active to end
  assert.deepEqual(paths(), ['/servlet/servlet.su'], 'the admin has nothing to end');
  visited.length = 0; as = '005someoneelse';
  await assert.rejects(session.loginAs(s, '005other'), /WRONG_USER/);
  visited.length = 0; as = '005other';
  await session.loginAs(s, '005other'); // after a failed login the page may be anyone, so it resets too
  assert.deepEqual(paths(), ['/clear-cookies', '/secur/frontdoor.jsp', '/servlet/servlet.su']);
  // A 3 s deadline bounds both gotos and both Lightning waits, not their own 60 s.
  bounds.length = 0; as = '005probe';
  await session.loginAs(s, '005probe', { deadline: Date.now() + 3_000 });
  assert.ok(bounds.length === 4 && bounds.every((x) => x > 0 && x <= 3_000), `bounded by the deadline: ${bounds}`);
});

const userId = async ({ instanceUrl, accessToken }) =>
  (await (await fetch(`${instanceUrl}/services/oauth2/userinfo`, { headers: { Authorization: `Bearer ${accessToken}` } })).json()).user_id;

test('session', { skip, timeout: 300_000 }, async (t) => {
  const admin = await auth(env.org);
  const adminId = await userId(admin);
  const targetId = await userId(await auth(env.user));
  const s = await startSession(t, admin);

  await t.test('start lands in Lightning as the token owner', async () => {
    assert.equal(await session.whoAmI(s), adminId);
  });

  await t.test('assertIs throws WRONG_USER for anyone else', async () => {
    await assert.rejects(session.assertIs(s, targetId), { code: 'WRONG_USER' });
  });

  await t.test('loginAsEnabled reads the Login Access Policy', async () => {
    const policy = await session.loginAsEnabled(s);
    assert.equal(policy.loginAs, true);
  });

  // A component that crashes may show nothing on screen; the session keeps what the page threw or logged as an error.
  await t.test('pageErrors returns uncaught errors and console errors once, then clears', async () => {
    await s.page.evaluate(() => {
      setTimeout(() => { throw new Error('sf-ui boom'); });
      console.error('sf-ui console error');
    });
    await s.page.waitForTimeout(500);
    const { errors: seen } = session.pageErrors(s);
    assert.ok(seen.some((e) => /Uncaught Error: sf-ui boom/.test(e.message)), JSON.stringify(seen));
    assert.ok(seen.some((e) => /sf-ui console error/.test(e.message)), JSON.stringify(seen));
    assert.equal(session.pageErrors(s).errors.filter((e) => /sf-ui/.test(e.message)).length, 0, 'read once, then cleared');
  });

  await t.test('pageErrors keeps the newest 50 and counts the ones it dropped', async () => {
    session.pageErrors(s);
    await s.page.evaluate(() => { for (let i = 0; i < 60; i += 1) console.error(`sf-ui flood ${i}`); });
    await s.page.waitForTimeout(500);
    const { errors, dropped } = session.pageErrors(s);
    assert.equal(errors.length, 50);
    assert.ok(dropped >= 10, `dropped ${dropped}`);
    assert.match(errors.at(-1).message, /sf-ui flood 59/);
  });

  // Lightning reroutes uncaught errors only in windows running Aura; an iframe's (Visualforce, a vendor widget) do not.
  await t.test('pageErrors keeps an uncaught error thrown inside an iframe', async () => {
    // The page's CSP blocks an inline script in the frame, so the throw is evaluated in the frame directly.
    const handle = await s.page.evaluateHandle(() => document.body.appendChild(document.createElement('iframe')));
    const frame = await handle.asElement().contentFrame();
    await frame.evaluate(() => setTimeout(() => { throw new Error('sf-ui frame boom'); }));
    await s.page.waitForTimeout(1000);
    assert.ok(session.pageErrors(s).errors.some((e) => /sf-ui frame boom/.test(e.message)));
  });

  // Measured 2026-10-15: a close 30 s after start never resolved once Chrome had woken its updater.
  // The updater it wakes holds Chrome's stdout and stderr; end lets them go, or this file's process waits minutes.
  await t.test('end returns within 10 s for a session left open 30 s, and holds none of its pipes', async (st) => {
    const pipes = () => process.getActiveResourcesInfo().filter((r) => r === 'PipeWrap').length;
    const before = pipes();
    const idle = await startSession(st, admin); // the explicit end below is what this test measures; the hook backs it up
    await new Promise((r) => setTimeout(r, 30_000));
    const outcome = await Promise.race([session.end(idle).then(() => 'ended'), new Promise((r) => setTimeout(r, 10_000, 'hung'))]);
    await new Promise(setImmediate);
    assert.deepEqual([outcome, pipes()], ['ended', before]);
  });

  await t.test('loginAs switches the whole session to the target user', async () => {
    await session.loginAs(s, targetId);
    assert.equal(s.loggedInAs, targetId, 'a route read after this says who it ran as');
    assert.equal(await session.whoAmI(s), targetId);
  });
});

// No org: a start that fails before login (here recordToasts, through the context's exposeFunction) closes its browser.
test('a start that fails before login closes its browser', { timeout: 30_000 }, async (t) => {
  const { chromium } = require('playwright-core');
  const launch = chromium.launch;
  let browser;
  t.mock.method(chromium, 'launch', async (...a) => {
    browser = await launch.apply(chromium, a);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (o) => Object.assign(await newContext(o), { exposeFunction: async () => { throw new Error('stub recordToasts'); } });
    return browser;
  });
  t.after(() => browser?.close());
  await assert.rejects(endIfStarted(session.start({ instanceUrl: 'https://sf-ui.invalid', accessToken: 'x' })), /stub recordToasts/);
  assert.equal(browser.isConnected(), false);
});

// No org: Chrome starts a process that keeps its stdout and stderr, as the GoogleUpdater does, so close() never ends;
// end lets the pipes go once Chrome has exited, and leaves a browser process still running to show as a leak.
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
test('end releases the pipes of an exited Chrome that a process it started still holds', { skip: !fs.existsSync(CHROME) && `needs ${CHROME}`, timeout: 60_000 }, async (t) => {
  const { chromium } = require('playwright-core');
  const launch = chromium.launch;
  const pipes = () => process.getActiveResourcesInfo().filter((r) => r === 'PipeWrap').length;
  const run = async (script) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-'));
    fs.writeFileSync(path.join(dir, 'chrome.sh'), `#!/bin/sh\ncd '${dir}'\n${script.replace('CHROME', `'${CHROME}' "$@"`)}\n`, { mode: 0o755 });
    t.after(() => process.kill(Number(fs.readFileSync(path.join(dir, 'held'), 'utf8')), 'SIGKILL'));
    const mocked = t.mock.method(chromium, 'launch', (o) => launch.call(chromium, { ...o, executablePath: path.join(dir, 'chrome.sh') }));
    const before = pipes();
    const t0 = Date.now();
    await assert.rejects(endIfStarted(session.start({ instanceUrl: 'https://sf-ui.invalid', accessToken: 'x' })), /fetch failed/);
    mocked.mock.restore();
    await new Promise(setImmediate);
    return [pipes() - before, Date.now() - t0 < 15_000];
  };
  assert.deepEqual(await run('sleep 120 & echo $! > held; exec CHROME'), [0, true], 'Chrome exited, a process it started holds the pipes');
  assert.deepEqual((await run('echo $$ > held; CHROME; exec sleep 120'))[0] > 0, true, 'the browser process is still running');
});

test('isProduction is every org but a sandbox, a scratch org and a Developer Edition org', () => {
  assert.equal(session.isProduction({ IsSandbox: false, TrialExpirationDate: null, OrganizationType: 'Enterprise Edition' }), true);
  for (const org of [{ IsSandbox: false, TrialExpirationDate: '2026-11-20T00:00:00.000+0000' }, { IsSandbox: true, TrialExpirationDate: null }, { IsSandbox: false, TrialExpirationDate: null, OrganizationType: 'Developer Edition' }]) {
    assert.equal(session.isProduction(org), false, JSON.stringify(org));
  }
});

// No org: a stub fetch answers the REST calls and a local page plays Lightning, so start runs through to the end.
test('start logs in on a production org and keeps that it is one', { timeout: 60_000 }, async (t) => {
  const page = http.createServer((req, res) => res.setHeader('Content-Type', 'text/html').end("<script>window.$A = { get: () => '005stub' };</script>"));
  await new Promise((r) => page.listen(0, '127.0.0.1', r));
  t.after(() => page.close());
  t.mock.method(require('../src/wait'), 'lightning', async () => {});
  for (const [org, production] of [[{ IsSandbox: false, TrialExpirationDate: null, OrganizationType: 'Enterprise Edition' }, true], [{ IsSandbox: true, TrialExpirationDate: null }, false]]) {
    const stub = t.mock.method(globalThis, 'fetch', async (url) => {
      const body = url.endsWith('/userinfo') ? { organization_id: '00Dstub', user_id: '005stub' } : url.endsWith('/services/data/') ? [{ version: '60.0' }] : { records: [org] };
      return new Response(JSON.stringify(body), { headers: { date: new Date().toUTCString() } });
    });
    const s = await startSession(t, { instanceUrl: `http://127.0.0.1:${page.address().port}`, accessToken: 'x' });
    await session.end(s); // ended in the loop so each pass starts clean; startSession's hook backs it up
    stub.mock.restore(); // a second mock on top of a live one is not undone with the test, and the next test would read this fetch
    assert.equal(s.production, production);
  }
});

// No org: start keeps the token owner's own View All Data, which labels a persona alias's reads; a failed read is null.
test("start keeps the alias user's View All Data, and a failed read of it is null", { timeout: 60_000 }, async (t) => {
  const page = http.createServer((req, res) => res.setHeader('Content-Type', 'text/html').end("<script>window.$A = { get: () => '005stub' };</script>"));
  await new Promise((r) => page.listen(0, '127.0.0.1', r));
  t.after(() => page.close());
  t.mock.method(require('../src/wait'), 'lightning', async () => {});
  for (const [vad, want] of [[false, false], [true, true], ['refused', null]]) {
    const stub = t.mock.method(globalThis, 'fetch', async (url) => {
      if (url.includes('UserPermissionAccess')) return vad === 'refused' ? new Response('[{"errorCode":"INVALID_TYPE"}]', { status: 400 }) : new Response(JSON.stringify({ records: [{ PermissionsViewAllData: vad }] }));
      const body = url.endsWith('/userinfo') ? { organization_id: '00Dstub', user_id: '005stub' } : url.endsWith('/services/data/') ? [{ version: '60.0' }] : { records: [{ IsSandbox: true }] };
      return new Response(JSON.stringify(body), { headers: { date: new Date().toUTCString() } });
    });
    const s = await startSession(t, { instanceUrl: `http://127.0.0.1:${page.address().port}`, accessToken: 'x', username: 'p@x' });
    await session.end(s); // ended in the loop so each pass starts clean; startSession's hook backs it up
    stub.mock.restore();
    assert.equal(s.viewAllData, want, String(vad));
    assert.equal(Boolean(session.readAs(s)?.startsWith("p@x's own access")), want === false, String(vad));
  }
});

// No org: a stand-in sf answers the Organization query, so the helpers decide on its row alone.
test('the org tests stop on a production org before any test runs', { timeout: 30_000 }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-sf-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const load = (row) => {
    fs.writeFileSync(path.join(dir, 'sf'), `#!/bin/sh\necho '${JSON.stringify({ result: { records: [row] } })}'\n`, { mode: 0o755 });
    return spawnSync(process.execPath, ['-e', 'require("./test/helpers")'], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, SF_TESTER_ORG: 'x', SF_TESTER_USER: 'y' } });
  };
  const stopped = load({ IsSandbox: false, TrialExpirationDate: null, OrganizationType: 'Enterprise Edition' });
  assert.deepEqual([stopped.status, /x is a production org/.test(stopped.stderr)], [1, true], stopped.stderr);
  assert.equal(load({ IsSandbox: true, TrialExpirationDate: null }).status, 0, 'control: a sandbox loads');
  fs.writeFileSync(path.join(dir, 'sf'), `#!/bin/sh\necho '{"message":"no auth"}'\nexit 1\n`, { mode: 0o755 });
  const noAuth = spawnSync(process.execPath, ['-e', 'require("./test/helpers")'], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, SF_TESTER_ORG: 'x', SF_TESTER_USER: 'y' } });
  assert.deepEqual([noAuth.status, /could not read the org behind x: .*no auth/.test(noAuth.stderr)], [1, true], noAuth.stderr);
});

// A local page with no Aura (a Classic or Visualforce page): no app, read at once instead of after 15 s.
test('currentApp never gives an app the user cannot open, though the page still names it, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent(`<script>window.$A = { get: () => '06mBEFORE' }</script>`);
  const none = await session.currentApp({ page }, []);
  assert.deepEqual([none.id, none.reason], ['USER_HAS_NO_APPS', 'this user can open no Lightning app']);
  const other = await session.currentApp({ page }, [{ id: '06mOWN', label: 'Own', developerName: 'Own' }]);
  assert.deepEqual([other.id, other.reason], [undefined, "the page names the app 06mBEFORE, which is not in this user's list of Lightning apps: a Classic app, or the app of the user before a login"]);
});

test('currentApp gives USER_HAS_NO_APPS as Lightning says it, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent("<script>window.$A = { get: () => 'USER_HAS_NO_APPS' }</script>");
  const app = await session.currentApp({ page }, []);
  assert.deepEqual([app.id, app.reason], ['USER_HAS_NO_APPS', 'this user can open no Lightning app']);
});

test('currentApp answers no app at once on a page without Aura', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.goto('data:text/html,<p>no aura</p>');
  const t0 = Date.now();
  const app = await session.currentApp({ page }, []);
  assert.deepEqual(app, { label: undefined, developerName: undefined, id: '' });
  assert.ok(Date.now() - t0 < 3_000, `took ${Date.now() - t0} ms`);
});

// Each page is its own list of answers, one for each read.
test('the density of a call is the one of the page it read, and none when it changed or is not known, no org', async () => {
  const at = async (pages, { opens, to } = {}) => {
    const s = { page: pages[0] };
    const after = session.densityFrom(s, async (page) => { const a = page.shift(); if (a instanceof Error) throw a; return a; }, opens);
    if (to) s.page = pages[1];
    return after();
  };
  for (const [what, got, expected] of [
    ['no change', at([['Comfy', 'Comfy']]), 'Comfy'], ['loaded again at another', at([['Comfy', 'Compact']]), null], ['still loading first', at([[null, 'Compact']]), 'Compact'], ['gone at the end', at([['Comfy', null]]), null],
    ['too busy first', at([['busy', 'Compact']]), null], ['too busy at the end', at([['Comfy', 'busy']]), null], ['too busy at both', at([['busy', 'busy']]), null], ['too busy after a load', at([[null, 'busy']]), null],
    ['a call that opens its page', at([['Compact']], { opens: true }), 'Compact'], ['one that ends in another window', at([['Comfy'], ['Compact']], { to: true }), 'Compact'],
  ]) assert.equal(await got, expected, what);
  await assert.rejects(at([[new Error('a fault in the read'), 'Comfy']]), /a fault in the read/);
  const early = session.densityFrom({ page: 'p' }, async () => { throw new Error('a fault in the read'); });
  await new Promise((done) => { setImmediate(done); }); // the call still runs: nobody waits for the first read yet
  await assert.rejects(early(), /a fault in the read/);
  const s = { page: ['Comfy'], windows: [{ isClosed: () => true, url: () => 'popup' }], left: [] };
  const first = { isClosed: () => false, url: () => 'first' };
  s.windows.unshift(first);
  const asked = [];
  await session.densityFrom(s, async (page) => { asked.push(page === first); return 'Comfy'; })();
  assert.deepEqual(asked, [true, true], 'the window in front once a popup closed');
});

// Lightning keeps the config under a minified key of $A, and answers an empty text when it has set no density.
test('density is the one the page was drawn at, and null when the page does not say, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const read = async (config, global) => {
    await page.evaluate(([c, g]) => { window.$A = { get: (k) => (k === '$Global.density' ? g : undefined), a: null, zz: { other: 1 }, ...(c !== undefined && { si: { oneConfig: { densitySetting: c } } }) }; }, [config, global]);
    return session.density(page);
  };
  assert.equal(await session.density(page), null, 'a page with no Lightning');
  assert.deepEqual([await read('VIEW_ONE', ''), await read('VIEW_TWO', '')], ['Comfy', 'Compact'], 'the config, while $Global is empty');
  assert.deepEqual([await read(undefined, 'VIEW_ONE'), await read('', 'VIEW_TWO')], ['Comfy', 'Compact'], '$Global, with no config');
  assert.equal(await read(undefined, ''), null, 'neither says');
  assert.equal(await read('VIEW_NEW', ''), null, 'a view with no known name is no guess');
  await page.evaluate(() => { window.$A = { get: () => { throw new Error('no context yet'); } }; });
  assert.equal(await session.density(page), null, 'a page whose Aura is still starting');
  // A fault of any other kind is not a page that does not say.
  await page.evaluate(() => { window.$A = { get bad() { throw new Error('a fault in the read'); } }; });
  await assert.rejects(session.density(page), /a fault in the read/);
  const went = { evaluate: async () => { throw new Error('page.evaluate: Execution context was destroyed, most likely because of a navigation'); } };
  assert.equal(await session.density(went), null, 'a page that went');
  await page.close();
  assert.equal(await session.density(page), null, 'a page that closed');
});

// A local server as the org: app A names itself at once and reaches its first page 800 ms later; app B's page
// stays in another app. The UI API and the admin query answer from the same server.
test('openApp returns once the app\'s first page has loaded, and an app that never opens is APP_NOT_OPENED', { timeout: 30_000 }, async (t) => {
  const page = (ctx, delay) => `<script>window.$A = { get: (k) => ({ '$Global.appContextId': '${ctx}', '$SObjectType.CurrentUser.Id': '005x' })[k] };
    setTimeout(() => history.replaceState(null, '', '/lightning/page/home'), ${delay});</script>`;
  const http = require('node:http');
  const srv = http.createServer((req, res) => {
    const json = (body) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
    if (req.url.startsWith('/services/data/v60.0/ui-api/apps')) return json({ apps: ['A', 'B', 'C', 'D'].map((n) => ({ appId: `06m${n}`, type: 'Lightning', label: n === 'C' ? 'A' : n, developerName: n })) }); // C is labelled A
    if (req.url.startsWith('/services/data/v60.0/query')) return json({ records: [] });
    if (req.url === '/hang') return; // never answers: the app page's load event never fires
    res.setHeader('Content-Type', 'text/html');
    if (req.url === '/lightning/app/06mD') return res.end('<img src="/hang">');
    res.end(req.url === '/lightning/app/06mA' ? page('06mA', 800) : req.url === '/lightning/app/06mB' ? page('06mOTHER', 0) : '<p>org</p>');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const origin = `http://127.0.0.1:${srv.address().port}`;
  const s = { page: await localPage(t), origin, instanceUrl: origin, apiVersion: '60.0', accessToken: 'x' };
  await s.page.goto(origin);
  assert.deepEqual(await session.openApp(s, 'a'), { label: 'A', developerName: 'A', id: '06mA', warning: 'a is also the label of app C; opened the app named A. Pass C to open that one' });
  assert.equal(new URL(s.page.url()).pathname, '/lightning/page/home', 'returned before the first page loaded');
  await assert.rejects(session.openApp(s, 'B', { timeout: 1_000 }), (e) => e.code === 'APP_NOT_OPENED' && e.evidence.appContextId === '06mOTHER');
  const t0 = Date.now();
  await assert.rejects(session.openApp(s, 'D', { timeout: 1_000 }), (e) => e.code === 'APP_NOT_OPENED');
  assert.ok(Date.now() - t0 < 3_000, `a page that never loads ended APP_NOT_OPENED in the caller's timeout, took ${Date.now() - t0} ms`);
});

// The UI API answers the app list 6 s late: openApp ends APP_NOT_OPENED in its 1 s timeout, not after the list.
test('openApp counts the app list read in its timeout, no org', { timeout: 20_000 }, async (t) => {
  const http = require('node:http');
  const srv = http.createServer((req, res) => {
    const json = (body) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
    if (req.url.startsWith('/services/data/v60.0/ui-api/apps')) return setTimeout(() => json({ apps: [{ appId: '06mA', type: 'Lightning', label: 'A', developerName: 'A' }] }), 6_000).unref();
    if (req.url.startsWith('/services/data/v60.0/query')) return json({ records: [] });
    res.setHeader('Content-Type', 'text/html');
    res.end('<p>org</p>');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const origin = `http://127.0.0.1:${srv.address().port}`;
  const s = { page: await localPage(t), origin, instanceUrl: origin, apiVersion: '60.0', accessToken: 'x' };
  await s.page.goto(origin);
  const t0 = Date.now();
  await assert.rejects(session.openApp(s, 'A', { timeout: 1_000 }), (e) => e.code === 'APP_NOT_OPENED' && /the app list was not read by the deadline/.test(e.message));
  assert.ok(Date.now() - t0 < 5_000, `ended in the caller's timeout, took ${Date.now() - t0} ms`);
});

test('pickApp matches a label or a developer name in any case, and an unknown one lists what the user can open', () => {
  const list = [{ label: 'SF UI App', developerName: 'SfUi_App', id: '06m1', console: false }, { label: 'Service Console', developerName: 'LightningService', id: '06m2', console: true }];
  assert.equal(session.pickApp(list, 'sf ui app').id, '06m1');
  assert.equal(session.pickApp(list, 'LIGHTNINGSERVICE').id, '06m2');
  assert.throws(() => session.pickApp(list, 'Service'), (e) => e.code === 'APP_UNAVAILABLE'
    && JSON.stringify(e.evidence) === JSON.stringify({ app: 'Service', apps: [{ label: 'SF UI App', developerName: 'SfUi_App', console: false }, { label: 'Service Console', developerName: 'LightningService', console: true }] }));
});

test('pickApp takes a developer name before an earlier label, and refuses a label two apps share', () => {
  const list = [{ label: 'Sales', developerName: 'LightningSales', id: '06m1' }, { label: 'Sales (Custom)', developerName: 'Sales', id: '06m2' }, { label: 'Ops', developerName: 'OpsA', id: '06m3' }, { label: 'ops', developerName: 'OpsB', id: '06m4' }];
  assert.equal(session.pickApp(list, 'sales').id, '06m2', 'the developer name Sales, not the label of the app listed first');
  assert.equal(session.pickApp(list, 'sales').warning, 'sales is also the label of app LightningSales; opened the app named Sales. Pass LightningSales to open that one');
  assert.equal(session.pickApp(list, 'Sales (Custom)').warning, undefined, 'control: a label pick warns of nothing');
  assert.equal(session.pickApp([...list, list[1]], 'Sales').warning?.startsWith('Sales is also the label of app LightningSales;'), true, 'a repeated entry is no other app');
  assert.match(session.pickApp([...list, list[0]], 'sales').warning, /label of app LightningSales; /, 'an app listed twice is named once');
  assert.equal(session.pickApp([list[2], { ...list[2] }], 'OPS').id, '06m3', 'an app listed twice opens by its label');
  assert.equal(session.pickApp([{ label: null, developerName: 'Nolabel', id: '06m9' }, list[0]], 'sales').id, '06m1', 'an app with no label does not break the pick');
  const pkg = [{ label: 'Pkg', developerName: 'Same', id: '06mA' }, { label: 'Pkg', developerName: 'Same', id: '06mB' }];
  assert.throws(() => session.pickApp(pkg, 'pkg'), (e) => e.code === 'AMBIGUOUS', 'two packages shipping one developerName stay ambiguous');
  const own = { label: 'Own', developerName: 'Own', id: '06m5' };
  assert.equal(session.pickApp([own, { ...own }], 'own').warning, undefined, 'an app that is its own label, listed twice, is no other app');
  assert.equal(session.pickApp(list, 'Sales (Custom)').id, '06m2', 'control: a label still picks');
  assert.throws(() => session.pickApp(list, 'Ops'), (e) => e.code === 'AMBIGUOUS' && JSON.stringify(e.evidence.developerNames) === '["OpsA","OpsB"]');
  assert.equal(session.pickApp(list, 'OpsB').id, '06m4', 'control: its developer name picks it');
});

// A local server as the org: it answers the bearer reads, and the frontdoor page never finishes loading.
test('start has one deadline: a page that never loads ends START_TIMEOUT within it', { timeout: 30_000 }, async (t) => {
  const http = require('node:http');
  const srv = http.createServer((req, res) => {
    if (req.url === '/hang') return;
    const json = (body) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
    if (req.url.startsWith('/services/oauth2/userinfo')) return json({ organization_id: '00D', user_id: '005' });
    if (req.url === '/services/data/') return json([{ version: '60.0' }]);
    if (req.url.startsWith('/services/data/v60.0/query')) return json({ records: [{ IsSandbox: true }] });
    res.setHeader('Content-Type', 'text/html');
    res.end('<img src="/hang">');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const origin = `http://127.0.0.1:${srv.address().port}`;
  const t0 = Date.now();
  await assert.rejects(endIfStarted(session.start({ instanceUrl: origin, accessToken: 'x' }, { deadline: Date.now() + 2_000 })), (e) => e.code === 'START_TIMEOUT' && /did not reach Lightning/.test(e.message) && e.evidence.deadlineMs > 1_500 && e.evidence.deadlineMs <= 2_000);
  assert.ok(Date.now() - t0 < 15_000, `took ${Date.now() - t0} ms`);
});

// No org: a stub fetch answers the REST calls and a local page plays Lightning whose user read answers after 50 s.
// The 25 s deadline is wide so a launch on a loaded machine (8 s seen) never reaches it before the user read.
test('a hung identity read in start ends START_TIMEOUT at the deadline, no org', { timeout: 120_000 }, async (t) => {
  const user = "new Promise((ok) => setTimeout(ok, 50000, '005stub'))";
  const page = http.createServer((req, res) => res.setHeader('Content-Type', 'text/html').end(`<script>window.$A = { get: () => ${user} };</script>`));
  await new Promise((r) => page.listen(0, '127.0.0.1', r));
  t.after(() => page.close());
  t.mock.method(require('../src/wait'), 'lightning', async () => {});
  t.mock.method(globalThis, 'fetch', async (url) => {
    const body = url.endsWith('/userinfo') ? { organization_id: '00Dstub', user_id: '005stub' } : url.endsWith('/services/data/') ? [{ version: '60.0' }] : { records: [{ IsSandbox: true }] };
    return new Response(JSON.stringify(body), { headers: { date: new Date().toUTCString() } });
  });
  const got = await session.start({ instanceUrl: `http://127.0.0.1:${page.address().port}`, accessToken: 'x' }, { deadline: Date.now() + 25_000 })
    .then((s) => session.end(s).then(() => 'started after the deadline'), (e) => e);
  assert.deepEqual([got.code, /the page's user was not read/.test(got.message), /did not reach Lightning/.test(got.message)], ['START_TIMEOUT', true, false], String(got.message ?? got));
});

// No org: Playwright's headed launch error on a host with no display is NO_DISPLAY; a headless one is not retyped.
test('a headed launch with no display is NO_DISPLAY', { timeout: 30_000 }, async (t) => {
  const { chromium } = require('playwright-core');
  const raw = new Error('browserType.launch: Looks like you launched a headed browser without having a XServer running.\nSet either \'headless: true\' or use \'xvfb-run <your-playwright-app>\' before running Playwright.');
  t.mock.method(chromium, 'launch', async () => { throw raw; });
  await assert.rejects(endIfStarted(session.start({ instanceUrl: 'https://sf-ui.invalid', accessToken: 'x' }, { headless: false })), { code: 'NO_DISPLAY' });
  await assert.rejects(endIfStarted(session.start({ instanceUrl: 'https://sf-ui.invalid', accessToken: 'x' })), (e) => e === raw, 'headless keeps the raw error');
});

// No org: the launch gets the time left, and its own timeout is START_TIMEOUT, not Playwright's 180 s default or a raw error.
test('a launch that outlasts the deadline is START_TIMEOUT', { timeout: 30_000 }, async (t) => {
  const { chromium } = require('playwright-core');
  let given;
  t.mock.method(chromium, 'launch', async (o) => { given = o; throw Object.assign(new Error('browserType.launch: Timeout 2000ms exceeded.'), { name: 'TimeoutError' }); });
  await assert.rejects(endIfStarted(session.start({ instanceUrl: 'https://sf-ui.invalid', accessToken: 'x' }, { deadline: Date.now() + 2_000 })), (e) => e.code === 'START_TIMEOUT' && e.evidence.deadlineMs <= 2_000);
  assert.ok(given.timeout > 0 && given.timeout <= 2_000, `launch timeout ${given.timeout}`);
});

// A local server as the org whose userinfo never answers: the bearer reads carry the deadline too.
test('start ends START_TIMEOUT at its deadline when the org never answers a bearer read', { timeout: 20_000 }, async (t) => { // 8 s: the launch fits, then the hung read is cut at the deadline
  const http = require('node:http');
  const srv = http.createServer(() => {}); // answers nothing
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const t0 = Date.now();
  await assert.rejects(endIfStarted(session.start({ instanceUrl: `http://127.0.0.1:${srv.address().port}`, accessToken: 'x' }, { deadline: Date.now() + 8_000 })), { code: 'START_TIMEOUT' });
  assert.ok(Date.now() - t0 < 15_000, `took ${Date.now() - t0} ms`);
});

// A local server that sends the headers and stalls the body: the signal's TimeoutError is not "not JSON".
test('a bearer read whose body stalls past the signal ends as a TimeoutError, not API_ERROR', { timeout: 20_000 }, async (t) => {
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('['); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const s = { instanceUrl: `http://127.0.0.1:${srv.address().port}`, accessToken: 'x' };
  await assert.rejects(session.latestVersion(s, AbortSignal.timeout(500)), (e) => e.name === 'TimeoutError', 'the stalled body is the deadline');
});

// A local server that sends half a body and resets: the coded body-read error (the reset) is kept, not "not JSON".
test('a bearer read whose body is reset keeps the coded reset, not "not JSON"', { timeout: 20_000 }, async (t) => {
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100' }); res.write('['); setTimeout(() => req.socket.destroy(), 50); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const s = { instanceUrl: `http://127.0.0.1:${srv.address().port}`, accessToken: 'x' };
  await assert.rejects(session.latestVersion(s), (e) => e.code === 'API_ERROR' && !/not JSON/.test(e.message) && !!e.evidence.cause, 'the reset is the error');
});

// A local server whose Metadata API never answers: loginAsEnabled stops at the signal it is given.
test('loginAsEnabled ends at the signal it is given', { timeout: 20_000 }, async (t) => {
  const http = require('node:http');
  const srv = http.createServer(() => {});
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const s = { instanceUrl: `http://127.0.0.1:${srv.address().port}`, accessToken: 'x', apiVersion: '60.0' };
  await assert.rejects(session.loginAsEnabled(s, { signal: AbortSignal.timeout(500) }), { name: 'TimeoutError' });
});

// A Metadata API that refuses the read (a persona's own token, 500): loginAs says the session needs an admin alias.
test('loginAs on a policy the user cannot read says to start as an admin, no org', { timeout: 20_000 }, async (t) => {
  const srv = http.createServer((req, res) => { res.writeHead(500); res.end('<soapenv:Fault/>'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  for (const viewAllData of [false, null]) {
    const s = { instanceUrl: `http://127.0.0.1:${srv.address().port}`, accessToken: 'x', apiVersion: '60.0', viewAllData };
    await assert.rejects(session.loginAs(s, '005x'), (e) => e.code === 'API_ERROR' && /answered 500: .*start the session with an admin's alias/.test(e.message) && e.evidence.phase === 'policy', `the reason and what to do, View All Data ${viewAllData}`);
  }
});

// An admin's policy read that fails (a 500, a reset socket) is that fault, never "cannot read the policy".
test('loginAs on an admin alias keeps a failed policy read as is, no org', { timeout: 20_000 }, async (t) => {
  const srv = http.createServer((req, res) => { if (req.url.endsWith('reset')) return req.socket.destroy(); res.writeHead(500); res.end('<soapenv:Fault/>'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  for (const [tail, said] of [['', /^API_ERROR: readMetadata SecuritySettings answered 500$/], ['/reset', /ECONNRESET|socket hang up|fetch failed/]]) {
    const s = { instanceUrl: `http://127.0.0.1:${srv.address().port}`, accessToken: 'x', apiVersion: `60.0${tail}`, viewAllData: true };
    await assert.rejects(session.loginAs(s, '005x'), (e) => e.code === 'API_ERROR' && said.test(e.message) && !/admin's alias/.test(e.message), `admin${tail}`);
  }
});

// The same never-answering Metadata API: loginAs hands its deadline to the policy read, so it ends there.
test('loginAs passes its deadline to the policy read, no org', { timeout: 20_000 }, async (t) => {
  const srv = http.createServer(() => {});
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const s = { instanceUrl: `http://127.0.0.1:${srv.address().port}`, accessToken: 'x', apiVersion: '60.0' };
  const t0 = Date.now();
  await assert.rejects(session.loginAs(s, '005000000000001AAA', { deadline: Date.now() + 500 }), (e) => e.code === 'API_ERROR' && /Login As policy read/.test(e.message));
  assert.ok(Date.now() - t0 < 5_000, `took ${Date.now() - t0} ms`);
});
