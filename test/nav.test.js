'use strict';

// nav against a real scratch org: a record (loaded and missing), a list view, an object home, a related list, global search.

const test = require('node:test');
const assert = require('node:assert/strict');
const { session, nav, go, api } = require('..');
const { auth, env, skip, account, probe, record: own, stamp, localPage, startSession } = require('./helpers');

test('nav', { skip, timeout: 600_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const record = await account(s, t);

  await t.test('openRecord resolves the object from an id alone', async () => {
    const r = await nav.openRecord(s, record);
    assert.equal(r.objectApiName, 'Account');
    assert.equal(r.recordId, record);
  });

  await t.test('openRecord takes a 15-character id', async () => {
    const r = await nav.openRecord(s, record.slice(0, 15), { timeout: 20_000 });
    assert.equal(r.objectApiName, 'Account');
  });

  // A Task or Event page draws the Aura highlights panel, not records-highlights2.
  await t.test('openRecord opens a Task page and an Event page', async () => {
    const task = await own(s, t, 'Task', { Subject: `L11 nav task ${stamp()}` });
    const event = await own(s, t, 'Event', { Subject: `L11 nav event ${stamp()}`, StartDateTime: new Date(Date.now() + 86_400_000).toISOString(), DurationInMinutes: 30 });
    assert.equal((await nav.openRecord(s, task)).objectApiName, 'Task');
    assert.equal((await nav.openRecord(s, event)).objectApiName, 'Event');
  });

  // F-fixtures-25: SfUiC_Tpl_1__c's View override (test/fixture-components, every app) is a template with no Highlights Panel.
  await t.test('openRecord opens a record page with no Highlights Panel', async (st) => {
    if (await api.call(s, '/sobjects/SfUiC_Tpl_1__c/describe', { as: 'admin' }).then(() => false, () => true)) return st.skip('the org has no test/fixture-components object SfUiC_Tpl_1__c');
    const id = await own(s, t, 'SfUiC_Tpl_1__c', { Name: `BREAK fix tpl1 ${stamp()}` });
    const started = Date.now();
    const r = await nav.openRecord(s, id);
    assert.deepEqual([r.objectApiName, r.highlights], ['SfUiC_Tpl_1__c', false]);
    assert.ok(Date.now() - started < 20_000, `took ${Date.now() - started} ms`);
  });

  await t.test('openRecord throws RECORD_UNAVAILABLE for an id that does not exist', async () => {
    const missing = record.slice(0, 12) + 'ZZZAA0';
    await assert.rejects(nav.openRecord(s, missing, { objectApiName: 'Account' }), { code: 'RECORD_UNAVAILABLE' });
  });

  await t.test('openList opens a list view by API name and returns its main area', async () => {
    const name = `sfui list ${stamp()}`;
    await probe(s, t, { Name: name });
    const main = await nav.openList(s, 'SfUiProbe__c', 'All');
    await main.getByRole('link', { name, exact: true }).waitFor({ timeout: 15_000 });
  });

  await t.test('openList without a list view opens the object home', async () => {
    const main = await nav.openList(s, 'SfUiProbe__c');
    assert.match(s.page.url(), /\/lightning\/o\/SfUiProbe__c\/home/);
    assert.equal(await main.getByRole('grid', { name: 'Recently Viewed', exact: true }).count(), 1);
  });

  // SfUiHome__c's Tab override (test/fixture, Aura sfUiHomeTab) draws a custom page with no list.
  await t.test('openList without a list view on a custom home returns the page with a warning', async (st) => {
    if (await api.call(s, '/sobjects/SfUiHome__c/describe', { as: 'admin' }).then(() => false, () => true)) return st.skip('the org has no test/fixture object SfUiHome__c');
    const main = await nav.openList(s, 'SfUiHome__c', undefined, { timeout: 30_000 });
    assert.match(main.warning || '', /custom page/);
    assert.equal(await main.getByRole('button', { name: 'New SF UI Home', exact: true }).count(), 1);
  });

  // An empty list shows "Nothing to see here" and no grid; SF UI Typed has no record that is not deleted.
  await t.test('openList opens a list with no rows instead of waiting for a grid', async () => {
    const started = Date.now();
    const main = await nav.openList(s, 'SfUiTyped__c', undefined, { timeout: 20_000 });
    assert.equal(await main.getByRole('heading', { name: 'Nothing to see here' }).count(), 1);
    assert.ok(Date.now() - started < 15_000, `${Date.now() - started} ms`);
  });

  await t.test('openList refuses a list view that does not exist', async () => {
    await assert.rejects(nav.openList(s, 'SfUiProbe__c', 'NoSuchListView'), { code: 'LIST_UNAVAILABLE' });
  });

  await t.test('openRelatedList opens a record\'s related list, and refuses one that does not exist', async () => {
    const lastName = `sfuicontact${stamp()}`;
    await own(s, t, 'Contact', { LastName: lastName, AccountId: record });
    const main = await nav.openRelatedList(s, record, 'Contacts');
    await main.getByRole('link', { name: lastName, exact: true }).waitFor({ timeout: 15_000 });
    await assert.rejects(nav.openRelatedList(s, record, 'NoSuchRelation__r'), { code: 'LIST_UNAVAILABLE' });
  });

  // Global search reads the index, which takes a while to see a new record; SOSL reserves "-", so no hyphens.
  await t.test('search finds a record by name through the header search box', async () => {
    const name = `sfui search ${stamp()}`;
    await account(s, t, { Name: name });
    const q = `FIND {"${name}"} IN NAME FIELDS RETURNING Account(Id)`;
    for (const end = Date.now() + 120_000; ; await new Promise((r) => setTimeout(r, 3000))) {
      if ((await api.call(s, `/search/?q=${encodeURIComponent(q)}`, { as: 'admin' })).searchRecords.length) break;
      if (Date.now() > end) throw new Error(`${name} never reached the search index`);
    }
    await nav.openList(s, 'SfUiProbe__c'); // a page that cannot hold the account's name
    const started = Date.now();
    const main = await nav.search(s, name);
    assert.match(s.page.url(), /one\.app#/);
    assert.ok(Date.now() - started < 30_000, `took ${Date.now() - started} ms`);
    // F-flow-19: the main it returns already holds the row, with no wait of the caller's own.
    assert.ok(await main.getByRole('link', { name, exact: true }).count(), await main.ariaSnapshot());
  });

  await t.test('search with no match returns the settled no-results page', async () => {
    const name = `sfuinomatch${stamp()}${stamp()}`;
    await nav.openList(s, 'SfUiProbe__c');
    const main = await nav.search(s, name);
    assert.ok(await main.getByText(/didn.t find any matches/).count(), await main.ariaSnapshot());
  });

  // F-flow-20: on a results page the header button is "Search: <last term>", and a search redraws that page in place.
  await t.test('search again from a results page opens the new results page', async () => {
    const [first, second] = [`sfuinomatch${stamp()}a`, `sfuinomatch${stamp()}b`];
    await nav.openList(s, 'SfUiProbe__c');
    await nav.search(s, first);
    const main = await nav.search(s, second, { timeout: 30_000 });
    assert.ok(await main.getByText(`We searched for "${second}"`).count(), await main.ariaSnapshot());
    assert.ok(await main.getByText(/didn.t find any matches/).count(), await main.ariaSnapshot());
  });

  // Step 67: a natural-language term ("my accounts", the admin owns this file's account) gets a results page with
  // no "We searched for" line; searched from a results page it must still return that page.
  await t.test('search again for a natural-language term opens its results page', async () => {
    await nav.openList(s, 'SfUiProbe__c');
    await nav.search(s, `sfuinomatch${stamp()}c`);
    const main = await nav.search(s, 'my accounts', { timeout: 30_000 });
    assert.ok(await main.getByRole('rowheader').count(), await main.ariaSnapshot());
    assert.equal(await main.getByText('We searched for "my accounts"').count(), 0, 'the page this test needs prints no "We searched for"');
  });

  // Step 68: a natural-language term with no rows ("created last year": this file's account is new) draws only a
  // heading "No matching records"; the search returns that page, and a search from it returns the next results.
  await t.test('search a natural-language term with no rows returns its empty results page', async () => {
    await nav.openList(s, 'SfUiProbe__c');
    const main = await nav.search(s, 'accounts created last year', { timeout: 30_000 });
    assert.equal(await main.getByRole('heading', { name: 'No matching records' }).count(), 1, await main.ariaSnapshot());
    await nav.search(s, 'my accounts', { timeout: 30_000 });
    assert.ok(await main.getByRole('rowheader').count(), await main.ariaSnapshot());
  });
});

// F-flow-20, no org: a stub of the header and the results page. The button is "Search", then "Search: <last term>";
// a search from a results page keeps the url and redraws main, the old rows first, the new ones 300 ms later.
test('search twice in a row returns the second results page, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main>
    <script>
      const shows = (term) => '<p>We searched for "' + term + '".</p><table><tr><th role=rowheader>hit ' + term + '</th></tr></table>';
      q.onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        const term = q.value, main = document.querySelector('main');
        q.hidden = true;
        document.querySelector('header button').setAttribute('aria-label', 'Search: ' + term);
        if (location.hash) return setTimeout(() => { main.innerHTML = shows(term); }, 300);
        location.hash = btoa(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop', term }));
        main.innerHTML = shows(term);
      };
    </script></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  const main = await nav.search({ page }, 'BREAK flow clone', { timeout: 5_000 });
  assert.equal(await main.getByRole('rowheader').textContent(), 'hit BREAK flow clone');
  await nav.search({ page }, 'sf-ui probe 7805767', { timeout: 5_000 });
  assert.equal(await main.getByRole('rowheader').textContent(), 'hit sf-ui probe 7805767');
});

// R10, no org: the same term again from a results page. "We searched for" and the old rows already match, so the
// second search must wait for the redraw (500 ms after Enter) before it returns; each draw numbers its row.
test('search the same term again waits for the results page to redraw, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main>
    <script>
      let draws = 0;
      const draw = (term) => { document.querySelector('main').innerHTML = '<p>We searched for "' + term + '".</p><table><tr><th role=rowheader>hit ' + term + ' ' + (++draws) + '</th></tr></table>'; };
      q.onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        const term = q.value;
        q.hidden = true;
        document.querySelector('header button').setAttribute('aria-label', 'Search: ' + term);
        if (location.hash) return setTimeout(() => draw(term), 500);
        location.hash = btoa(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop', term }));
        draw(term);
      };
    </script></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  const main = await nav.search({ page }, 'BREAK same term', { timeout: 5_000 });
  assert.equal(await main.getByRole('rowheader').textContent(), 'hit BREAK same term 1');
  await nav.search({ page }, 'BREAK same term', { timeout: 5_000 });
  assert.equal(await main.getByRole('rowheader').textContent(), 'hit BREAK same term 2');
});

// No org: a natural-language results page prints no "We searched for", only "try exact word matches"; a second search from it
// must still return the redrawn page (step 67, measured on sfui-pool-1). Each draw numbers its row.
test('search again from a natural-language results page returns the new results, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main>
    <script>
      let draws = 0;
      const draw = (term) => { document.querySelector('main').innerHTML = '<p>Not what you are looking for? Try exact word matches for "' + term + '".</p><table><tr><th role=rowheader>hit ' + term + ' ' + (++draws) + '</th></tr></table>'; };
      q.onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        const term = q.value;
        q.hidden = true;
        document.querySelector('header button').setAttribute('aria-label', 'Search: ' + term);
        if (location.hash) return setTimeout(() => draw(term), 300);
        location.hash = btoa(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop', term }));
        draw(term);
      };
    </script></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  const main = await nav.search({ page }, 'BREAK inexact one', { timeout: 3_000 });
  assert.equal(await main.getByRole('rowheader').textContent(), 'hit BREAK inexact one 1');
  await nav.search({ page }, 'BREAK inexact two', { timeout: 3_000 });
  assert.equal(await main.getByRole('rowheader').textContent(), 'hit BREAK inexact two 2');
  await nav.search({ page }, 'BREAK inexact two', { timeout: 3_000 });
  assert.equal(await main.getByRole('rowheader').textContent(), 'hit BREAK inexact two 3');
});

// Step 68, no org: a natural-language term with no rows draws only a heading "No matching records" (measured on
// sfui-pool-1); the search returns that page, and a second search from it returns the redrawn rows.
test('search a natural-language term with no rows returns its empty results page, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main>
    <script>
      const empty = '<h2>No matching records</h2><h2>Try searching instead:</h2><ul><li><button>accounts</button></li></ul>';
      const rows = (term) => '<table><tr><th role=rowheader>hit ' + term + '</th></tr></table>';
      q.onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        const term = q.value, main = document.querySelector('main');
        q.hidden = true;
        document.querySelector('header button').setAttribute('aria-label', 'Search: ' + term);
        if (location.hash) return setTimeout(() => { main.innerHTML = rows(term); }, 300);
        location.hash = btoa(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop', term }));
        main.innerHTML = empty;
      };
    </script></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  const main = await nav.search({ page }, 'accounts created last year', { timeout: 3_000 });
  assert.equal(await main.getByRole('heading', { name: 'No matching records' }).count(), 1);
  await nav.search({ page }, 'my accounts', { timeout: 3_000 });
  assert.equal(await main.getByRole('rowheader').textContent(), 'hit my accounts');
});

// Step 74 (D1, R10 a), no org: a results page that redraws in place, with a stub switch `stuck` that stops the redraw.
// In main, beside the results, an Aura error node `src/form.js` marked earlier keeps `data-sf-tester-old` for good.
const redrawPage = `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main><div data-sf-tester-old>Aura error</div><section></section></main>
    <script>
      window.stuck = false;
      const rows = (term) => '<table><tr><th role=rowheader>hit ' + term + '</th></tr></table>';
      q.onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        const term = q.value, main = document.querySelector('main section');
        q.hidden = true;
        document.querySelector('header button').setAttribute('aria-label', 'Search: ' + term);
        if (location.hash) return window.stuck || setTimeout(() => { main.innerHTML = rows(term); }, 300);
        location.hash = btoa(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop', term }));
        main.innerHTML = rows(term);
      };
    </script></body></html>`;

test('search again is not held by a form error mark, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: redrawPage }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  const main = await nav.search({ page }, 'BREAK mark one', { timeout: 3_000 });
  await nav.search({ page }, 'BREAK mark two', { timeout: 3_000 });
  assert.equal(await main.getByRole('rowheader').textContent(), 'hit BREAK mark two');
});

test('a search that fails from a results page leaves no search mark on it, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: redrawPage }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  await nav.search({ page }, 'BREAK stuck one', { timeout: 3_000 });
  await page.evaluate(() => { window.stuck = true; });
  await assert.rejects(nav.search({ page }, 'BREAK stuck two', { timeout: 1_000 }), { code: 'SEARCH_FAILED' });
  assert.equal(await page.locator('main section [data-sf-tester-old]').count(), 0, 'the failed call left its mark');
});

// Step 75 (D9), no org: the results page opens 800 ms after Enter and draws its row 800 ms later. Each wait alone is
// under the 2 s timeout; the call is not, so it ends SEARCH_FAILED at the timeout.
test('search keeps one deadline across its waits, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main>
    <script>
      q.onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        const term = q.value;
        setTimeout(() => {
          location.hash = btoa(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop', term }));
          setTimeout(() => { document.querySelector('main').innerHTML = '<table><tr><th role=rowheader>hit</th></tr></table>'; }, 800);
        }, 800);
      };
    </script></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  const start = Date.now();
  await assert.rejects(nav.search({ page }, 'BREAK slow', { timeout: 2_000 }), { code: 'SEARCH_FAILED' });
  assert.ok(Date.now() - start < 2_700, `took ${Date.now() - start} ms on a 2000 ms timeout`);
});

// DK9, no org: search's clock stands still, so its waits get the whole timeout until Enter. Then 1 ms is left and the
// results page opens 50 ms later: the floor lets the wait for it see it; without the floor it ends SEARCH_FAILED.
test('search gives a wait that starts near its deadline the 100 ms floor, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search">x</button></header><div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..."></div><main></main>
    <script>
      q.onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        const term = q.value;
        window.nearDeadline();
        setTimeout(() => {
          location.hash = btoa(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop', term }));
          document.querySelector('main').innerHTML = '<table><tr><th role=rowheader>hit</th></tr></table>';
        }, 50);
      };
    </script></body></html>` }));
  // waitForURL waits on navigation events, not on polls 20 and 50 ms apart, so it sees the page within the floor.
  await page.exposeFunction('nearDeadline', () => t.mock.timers.setTime(29_999));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  t.mock.timers.enable({ apis: ['Date'], now: 0 }); // Playwright times its own waits on performance.now
  page.once('framenavigated', () => t.mock.timers.setTime(0)); // only the wait for the results page runs on the floor
  const main = await nav.search({ page }, 'BREAK floor', { timeout: 30_000 });
  assert.equal(await main.getByRole('rowheader').textContent(), 'hit');
});

// E5, no org: the deadline passes between the box loop's check and its click timeout (PR 8): the check reads the
// deadline itself, the next read 1 ms past it. floored does not throw there, where left() threw SEARCH_FAILED.
test('search ends ACTION_NOT_AVAILABLE when its deadline passes inside the box loop, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search" onclick="window.arm()">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main></body></html>` }));
  let reads = null; // null: frozen at 0; then the deadline once, then 1 ms past it
  await page.exposeFunction('arm', () => { reads ??= [2_000]; });
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  t.mock.method(Date, 'now', () => (reads === null ? 0 : (reads.shift() ?? 2_001))); // Playwright waits on performance.now
  await assert.rejects(nav.search({ page }, 'BREAK box tick', { timeout: 2_000 }),
    (e) => e.code === 'ACTION_NOT_AVAILABLE' && /did not open/.test(e.message));
});

// DK8, no org: search's clock stands still until Enter, then jumps past the deadline. The results page opens and draws
// 80 ms later, inside a floor grant: the call must end at its next wait, not wait on through them on the floor.
test('search ends at its next wait once its deadline is spent, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search">x</button></header><div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..."></div><main></main>
    <script>
      q.onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        const term = q.value;
        window.spendDeadline();
        setTimeout(() => {
          location.hash = btoa(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop', term }));
          setTimeout(() => { document.querySelector('main').innerHTML = '<table><tr><th role=rowheader>hit</th></tr></table>'; }, 80);
        }, 80);
      };
    </script></body></html>` }));
  // The binding's call reaches Node before the navigation 80 ms later, so the wait for the results page or the one
  // after it sees the spent deadline.
  await page.exposeFunction('spendDeadline', () => t.mock.timers.setTime(1_001));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  t.mock.timers.enable({ apis: ['Date'], now: 0 }); // Playwright times its own waits on performance.now
  const start = performance.now();
  await assert.rejects(nav.search({ page }, 'BREAK spent', { timeout: 1_000 }),
    (e) => e.code === 'SEARCH_FAILED' && /ran past its 1000 ms deadline/.test(e.message));
  const took = Math.round(performance.now() - start);
  assert.ok(took < 5_000, `took ${took} ms`);
});

// No org: a results page whose old row refuses the mark. The call then waits as from an unmarked page, and its
// SEARCH_FAILED names the failed mark.
test('a search whose mark fails names that on its SEARCH_FAILED, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main><table><tr><th role=rowheader>old hit</th></tr></table></main>
    <script>
      document.querySelector('th').setAttribute = () => { throw new Error('mark refused'); };
    </script></body></html>` }));
  await page.goto(`https://x.lightning.force.com/one/one.app#${Buffer.from(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop' })).toString('base64')}`);
  await assert.rejects(nav.search({ page }, 'BREAK mark fails', { timeout: 2_500 }),
    (e) => e.code === 'SEARCH_FAILED' && /^the mark failed: .*mark refused/.test(e.evidence.notMarked));
});

// No org: a header Search button under a cover takes no click. Each try is bounded, so the call ends by its own deadline
// and not after Playwright's 30 s default for one click.
test('search gives up on a covered Search button by its deadline, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search">x</button></header><div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main>
    <div style="position:fixed;inset:0;z-index:9"></div></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  const started = Date.now();
  await assert.rejects(nav.search({ page }, 'BREAK covered', { timeout: 3_000 }), (e) => e.code === 'ACTION_NOT_AVAILABLE' && e.evidence.header === 1);
  assert.ok(Date.now() - started < 8_000, `took ${Date.now() - started} ms on a 3000 ms timeout`);
});

// The page with its #oneHeader Search button's methods replaced, to hold the header at one moment: `over` maps a
// method name to a function given the real method.
const headerButton = (page, over) => {
  const bind = (o, k) => (typeof o[k] === 'function' ? o[k].bind(o) : o[k]);
  const button = (l) => new Proxy(l, { get: (o, k) => (k in over ? over[k](bind(o, k)) : bind(o, k)) });
  const header = (l) => new Proxy(l, { get: (o, k) => (k === 'getByRole' ? (...a) => button(o.getByRole(...a)) : bind(o, k)) });
  return new Proxy(page, { get: (o, k) => (k === 'locator' ? (sel) => (sel === '#oneHeader' ? header(o.locator(sel)) : o.locator(sel)) : bind(o, k)) });
};

// No org: two Search buttons at two clicks a second apart end AMBIGUOUS naming each, as a form's two do, not in the
// box loop's "did not open" or Playwright's raw error. Two clicks, counted, not a wall clock a loaded runner can fail.
test('search ends AMBIGUOUS on two Search buttons at a second look, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search">x</button><button aria-label="Search: BREAK old">y</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  let clicks = 0;
  const counted = headerButton(page, { click: (click) => (...a) => { clicks += 1; return click(...a); } });
  await assert.rejects(nav.search({ page: counted }, 'BREAK two buttons', { timeout: 30_000 }), (e) => e.code === 'AMBIGUOUS'
    && e.evidence.controls.map((c) => c.label).join('|') === 'Search|Search: BREAK old');
  assert.equal(clicks, 2);
});

// No org: a header redraw that shows two Search buttons for a moment (the Fable review measured 400 ms ending AMBIGUOUS
// in 25 ms) is looked at again a second later, finds one, and searches. The redraw ends in search's own wait, not on
// a page timer a loaded runner can outrun, so a retry without the wait meets two again.
test('search looks again when a redraw shows two Search buttons for a moment, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button><button aria-label="Search: BREAK old">y</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main>
    <script>
      q.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        document.querySelector('main').innerHTML = '<p>We searched for "' + q.value + '".</p><table><tr><th role=rowheader>hit</th></tr></table>';
        location.hash = btoa(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop', term: q.value }));
      });
    </script></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  let clicks = 0;
  const counted = headerButton(page, { click: (click) => (...a) => { clicks += 1; return click(...a); } });
  const redraw = new Proxy(counted, { get: (o, k) => (k === 'waitForTimeout'
    ? async (ms) => { if (clicks) await page.evaluate(() => document.querySelector('[aria-label="Search: BREAK old"]')?.remove()); return o.waitForTimeout(ms); }
    : o[k]) });
  const main = await nav.search({ page: redraw }, 'BREAK redraw', { timeout: 8_000 });
  assert.equal(await main.getByRole('rowheader').textContent(), 'hit');
  assert.equal(clicks, 2);
});

// No org: two Search buttons at both clicks that count one end AMBIGUOUS with the click's lastClick naming each,
// since controls would name the one left. The count is held where the header settles.
test('search names two clicks that each met two Search buttons, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search">x</button><button aria-label="Search: BREAK old">y</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  await assert.rejects(nav.search({ page: headerButton(page, { count: () => async () => 1 }) }, 'BREAK flicker', { timeout: 8_000 }),
    (e) => e.code === 'AMBIGUOUS' && !e.evidence.controls && /Search: BREAK old/.test(e.evidence.lastClick));
});

// No org: clicks that alternate two Search buttons and a timeout never reach a second two in a row, so the box loop
// ends ACTION_NOT_AVAILABLE; its lastClick still names the two the last such click met. Alternation by count.
test('search names two Search buttons on a box that never opens, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search">x</button><button aria-label="Search: BREAK old">y</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  let clicks = 0;
  const timeout = Object.assign(new Error('locator.click: Timeout exceeded'), { name: 'TimeoutError' });
  const alternate = headerButton(page, { click: (click) => (...a) => ((clicks += 1) % 2 ? click(...a) : Promise.reject(timeout)) });
  await assert.rejects(nav.search({ page: alternate }, 'BREAK alternate', { timeout: 4_000 }),
    (e) => e.code === 'ACTION_NOT_AVAILABLE' && /Search: BREAK old/.test(e.evidence.lastClick));
  assert.ok(clicks >= 3, `${clicks} clicks`);
});

// No org: Lightning buttons carry long SLDS class lists, so lastClick names each clashing button by its short
// locator, not by its HTML under a length cap that cut the third (measured: 3 SLDS buttons left one unnamed).
test('lastClick names each of three long-attribute buttons, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const slds = (label) => `<button class="slds-button slds-button_neutral slds-button_stretch forceActionButton uiButton--default uiButton" part="button" data-aura-rendered-by="1234:0" data-aura-class="uiButton forceActionButton" type="button" aria-label="${label}">Cancel</button>`;
  await page.setContent(`<div id="footer">${slds('Cancel one')}${slds('Cancel two')}${slds('Cancel three')}</div>`);
  const e = await page.locator('#footer').getByRole('button', { name: /^Cancel/ }).click({ timeout: 500 }).catch((x) => x);
  const named = session.lastClickOf(e);
  assert.match(named, /strict mode violation/);
  for (const label of ['Cancel one', 'Cancel two', 'Cancel three']) assert.ok(named.includes(label), `${label} not in ${named}`);
  assert.doesNotMatch(named, /Call log/);
});

// No org: a footer press matches by exact name, so its buttons share a name and Playwright's locator tells them apart
// by position alone. Each keeps the start of its HTML; past 10 matches Playwright stops, and lastClick ends "...".
test('lastClick tells same-name buttons apart and marks more than 10, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const same = (n) => Array.from({ length: n }, (_, i) => `<button part="button" type="button" data-aura-rendered-by="${i + 1}:0" class="slds-button slds-button_neutral">Cancel</button>`).join('');
  const clash = async (n) => {
    await page.setContent(`<div id="footer">${same(n)}</div>`);
    return session.lastClickOf(await page.locator('#footer').getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 500 }).catch((x) => x));
  };
  const three = await clash(3);
  for (const id of ['1:0', '2:0', '3:0']) assert.ok(three.includes(`data-aura-rendered-by="${id}"`), `${id} not in ${three}`);
  await page.setContent('<div id="footer"><button>Go aka 0</button><button>Go aka 0</button></div>'); // " aka " in a name
  const aka = session.lastClickOf(await page.locator('#footer').getByRole('button').click({ timeout: 500 }).catch((x) => x));
  assert.doesNotMatch(aka, /<\/button> aka/, aka);
  const twelve = await clash(12);
  assert.equal((twelve.match(/ \d+\) /g) || []).length, 10, twelve);
  assert.match(twelve, / \.\.\.$/);
  // Past six, Playwright names them by a CSS :nth-child locator: still a position, so still with their HTML.
  for (let i = 1; i <= 10; i += 1) assert.ok(twelve.includes(`data-aura-rendered-by="${i}:0"`), `${i}:0 not in ${twelve}`);
  // An attribute that holds " aka getBy..." is HTML, not the locator: the locator follows the tag's ">".
  await page.setContent('<div id="footer"><button aria-label="Save aka getByRole(x)">a</button><button aria-label="Save aka getByRole(x)">a</button></div>');
  const inAttr = session.lastClickOf(await page.locator('#footer').getByRole('button').click({ timeout: 500 }).catch((x) => x));
  assert.doesNotMatch(inAttr, /1\) getByRole\(x\)/, inAttr);
});

// No org: a click error that is neither a timeout nor two buttons is the caller's, rethrown as it is, not tried again
// until the box loop ends ACTION_NOT_AVAILABLE.
test('search rethrows any other click error on the Search button, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  const failing = headerButton(page, { click: () => async () => { throw new Error('BREAK click failed'); } });
  await assert.rejects(nav.search({ page: failing }, 'BREAK other error', { timeout: 3_000 }), (e) => e.message === 'BREAK click failed');
});

// D4, no org: a page's own button named exactly "Search" sits outside #oneHeader. The header button alone is pressed,
// so the search opens the box and returns its results, not a strict-mode error.
test('search ignores a Search button outside the header, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main><button>Search</button></main>
    <script>
      q.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        document.querySelector('main').innerHTML = '<p>We searched for "' + q.value + '".</p><table><tr><th role=rowheader>hit</th></tr></table>';
        location.hash = btoa(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop', term: q.value }));
      });
    </script></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  const main = await nav.search({ page }, 'BREAK body button', { timeout: 5_000 });
  assert.equal(await main.getByRole('rowheader').textContent(), 'hit');
});

// D4, no org: with no #oneHeader the scoped button matches nothing, so the box never opens. The evidence says the
// header was not found, which tells a renamed header apart from a slow or covered button.
test('search with no #oneHeader says the header was not found, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header><button aria-label="Search" onclick="q.hidden = false">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  await assert.rejects(nav.search({ page }, 'BREAK no header', { timeout: 2_000 }),
    (e) => e.code === 'ACTION_NOT_AVAILABLE' && e.evidence.header === 0);
});

// No org: a page's own visible "Search..." input sits outside the search dialog. The header button is still pressed
// and the dialog's box typed in, so the page input stays empty and the results page opens.
test('search ignores a Search... input outside the search dialog, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div>
    <main><input id="own" placeholder="Search..."></main>
    <script>
      q.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        document.querySelector('main').innerHTML = '<p>We searched for "' + q.value + '".</p><table><tr><th role=rowheader>hit</th></tr></table>';
        location.hash = btoa(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop', term: q.value }));
      });
    </script></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  const main = await nav.search({ page }, 'BREAK page input', { timeout: 5_000 });
  assert.equal(await main.getByRole('rowheader').textContent(), 'hit');
});

// DK7, no org: a fill or press that runs out of time is a failed search, not a bare LOCATOR_TIMEOUT. A readonly box
// times out the fill; a box that hides on input leaves the press nothing to press in.
const typingPage = (box) => `<!doctype html><html><body><header id="oneHeader"><button aria-label="Search">x</button></header><div class="forceSearchAssistantDialog">${box}</div><main></main></body></html>`;
for (const [name, box] of [
  ['search ends SEARCH_FAILED when the box takes no typing, no org', '<input placeholder="Search..." readonly>'],
  ['search ends SEARCH_FAILED when Enter cannot be pressed in the box, no org', '<input placeholder="Search..." oninput="this.hidden = true">'],
]) {
  test(name, { timeout: 30_000 }, async (t) => {
    const page = await localPage(t);
    await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: typingPage(box) }));
    await page.goto('https://x.lightning.force.com/lightning/page/home');
    await assert.rejects(nav.search({ page }, 'BREAK no typing', { timeout: 1_000 }),
      (e) => e.code === 'SEARCH_FAILED' && /did not take "BREAK no typing"/.test(e.message));
  });
}

test('search rethrows a typing error that is not a timeout, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: typingPage('<input type="checkbox" placeholder="Search...">') }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  await assert.rejects(nav.search({ page }, 'BREAK checkbox', { timeout: 5_000 }), (e) => !e.code && e.name !== 'TimeoutError');
});

// No org: a page that closes during one of the waits after Enter is a closed page, not a failed search, as for a fill.
const resultsHash = `#${Buffer.from(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop' })).toString('base64')}`;
for (const [wait, start, onEnter] of [
  ['the results page', 'lightning/page/home', ''],
  ['a result row', 'lightning/page/home', `location.hash = '${resultsHash}x';`],
  ['the redraw', `one/one.app${resultsHash}`, ''],
]) {
  test(`search rethrows a page closed during its wait for ${wait}, no org`, { timeout: 30_000 }, async (t) => {
    const page = await localPage(t);
    await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
      <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button></header>
      <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main><table><tr><th role=rowheader>old hit</th></tr></table></main>
      <script>q.onkeydown = (e) => { if (e.key === 'Enter') { ${onEnter} window.closeMe(); } };</script></body></html>` }));
    await page.exposeFunction('closeMe', () => { setTimeout(() => page.close(), 300); });
    await page.goto(`https://x.lightning.force.com/${start}`);
    if (start.includes('home')) await page.evaluate(() => document.querySelector('main').replaceChildren());
    await assert.rejects(nav.search({ page }, 'BREAK closed', { timeout: 5_000 }), (e) => !e.code && /closed/i.test(e.message));
  });
}

// No org: only the exact heading "No matching records" settles an empty page. A longer heading that holds the words
// (one section of a page whose rows come 500 ms later) does not, so the rows are waited for.
test('search does not settle on a heading that only holds "No matching records", no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main>
    <script>
      q.onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        const main = document.querySelector('main');
        location.hash = btoa(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop' }));
        main.innerHTML = '<h2>No matching records in Contacts</h2>';
        setTimeout(() => { main.innerHTML += '<table><tr><th role=rowheader>hit</th></tr></table>'; }, 500);
      };
    </script></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  const main = await nav.search({ page }, 'BREAK sections', { timeout: 5_000 });
  assert.equal(await main.getByRole('rowheader').count(), 1, 'returned before the rows drew');
});

// DC4, no org: only `didn't find any matches for "<term>"` (trimmed, quotes curly or straight) settles a no-match page;
// a section text holding the words (rows 500 ms later) does not, nor the line for "Acme Corp" when the term is Acme.
test('search settles only on the find any matches line for its own term, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main>
    <script>
      q.onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        const main = document.querySelector('main');
        location.hash = btoa(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop' }));
        if (q.value.includes('none')) { main.innerHTML = '<p>We didn\\u2019t find any matches for \\u201c' + q.value.trim() + '\\u201d.</p>'; return; }
        main.innerHTML = q.value.trim() === 'Acme' ? '<p>We didn\\u2019t find any matches for \\u201cAcme Corp\\u201d.</p>'
          : '<p>We didn\\'t find any matches in Contacts</p>';
        setTimeout(() => { main.innerHTML += '<table><tr><th role=rowheader>hit</th></tr></table>'; }, 500);
      };
    </script></body></html>` }));
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  const main = await nav.search({ page }, 'BREAK sections', { timeout: 5_000 });
  assert.equal(await main.getByRole('rowheader').count(), 1, 'returned before the rows drew');
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  const none = await nav.search({ page }, '  BREAK (none)  ', { timeout: 5_000 });
  assert.equal(await none.getByRole('rowheader').count(), 0, 'control: the no-match line for the term settles');
  await page.goto('https://x.lightning.force.com/lightning/page/home');
  const near = await nav.search({ page }, 'Acme', { timeout: 5_000 });
  assert.equal(await near.getByRole('rowheader').count(), 1, 'settled on the line for "Acme Corp"');
});

// No org: a box with a maxlength keeps the start of a long term, and the page echoes what the box holds
// (an org's box keeps 100 characters, probe 2026-11-29), from home and from an unmarked results page.
for (const [name, start] of [
  ['search settles on the no-match line for the part of a long term the box holds, no org', 'lightning/page/home'],
  ['search waits for "We searched for" the part of a long term the box holds, no org',
    `one/one.app#${Buffer.from(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop' })).toString('base64')}`],
]) {
  test(name, { timeout: 30_000 }, async (t) => {
    const page = await localPage(t);
    await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
      <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button></header>
      <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." maxlength="12" hidden></div><main></main>
      <script>
        q.onkeydown = (e) => {
          if (e.key !== 'Enter') return;
          location.hash = btoa(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop', term: q.value }));
          document.querySelector('main').innerHTML = '<p>We searched for "' + q.value + '".</p>'
            + '<p>We didn\\'t find any matches for "' + q.value.trim() + '".</p>';
        };
      </script></body></html>` }));
    await page.goto(`https://x.lightning.force.com/${start}`);
    const main = await nav.search({ page }, 'BREAK long, longer than the box', { timeout: 3_000 });
    assert.equal(await main.getByText('find any matches for "BREAK long,"').count(), 1);
  });
}

// DC4, no org: the find any matches line of an earlier term still marks the old page, so a natural-language redraw,
// which prints no "We searched for", is waited for by the mark leaving.
test('a search from a find any matches page for another term marks it, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main><p>We didn't find any matches for "old".</p></main>
    <script>
      q.onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        const main = document.querySelector('main');
        setTimeout(() => { main.innerHTML = '<table><tr><th role=rowheader>hit</th></tr></table>'; }, 100);
      };
    </script></body></html>` }));
  await page.goto(`https://x.lightning.force.com/one/one.app#${Buffer.from(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop' })).toString('base64')}`);
  const main = await nav.search({ page }, 'my accounts', { timeout: 3_000 });
  assert.equal(await main.getByRole('rowheader').count(), 1);
});

// Step 75 (D10, R10 b), no org: a results page with nothing on it before Enter cannot be marked; the SEARCH_FAILED says why.
test('a search from an unmarked results page names why on its SEARCH_FAILED, no org', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body>
    <header id="oneHeader"><button aria-label="Search" onclick="q.hidden = false">x</button></header>
    <div class="forceSearchAssistantDialog"><input id="q" placeholder="Search..." hidden></div><main></main>
    <script>
      q.onkeydown = (e) => {
        if (e.key === 'Enter') document.querySelector('main').innerHTML = '<table><tr><th role=rowheader>hit</th></tr></table>';
      };
    </script></body></html>` }));
  await page.goto(`https://x.lightning.force.com/one/one.app#${Buffer.from(JSON.stringify({ componentDef: 'forceSearch:searchPageDesktop' })).toString('base64')}`);
  await assert.rejects(nav.search({ page }, 'BREAK unmarked', { timeout: 2_500 }),
    (e) => e.code === 'SEARCH_FAILED' && e.evidence.notMarked === 'no result row or no-match text before Enter');
});

// No org: the tab list as UI API serves it (test/nav-items.json), in two pages with the custom tabs on page 2, so a
// missing nextPageUrl loop goes red. The page is a stub that knows which tab names exist.
const items = require('./nav-items.json').navItems;
const pages = { first: [items[2], items[3], items[4]], second: [items[0], items[1]] };

test('pickTab matches a name or a label in any case, standard pages too, leaves out sObject tabs, and lists the custom tabs', () => {
  assert.deepEqual(nav.pickTab(items, 'sf ui inputs app'), { name: 'SfUi_Inputs_App', label: 'SF UI Inputs App' });
  // A name in any case is the tab, and it wins over another tab labelled with those letters.
  assert.deepEqual(nav.pickTab(items, 'sfui_vf'), { name: 'SfUi_Vf', label: 'SF UI VF' });
  const named = [...items, { ...items[1], label: 'sfui_vf', pageReference: { ...items[1].pageReference, attributes: { apiName: 'Other_Tab' } } }];
  assert.deepEqual(nav.pickTab(named, 'SFUI_VF'), { name: 'SfUi_Vf', label: 'SF UI VF', warning: 'SFUI_VF is also the label of tab Other_Tab; opened the tab named SfUi_Vf. Pass Other_Tab to open that one' });
  const two = [...named, { ...named.at(-1), pageReference: { ...named.at(-1).pageReference, attributes: { apiName: 'Third_Tab' } } }];
  assert.match(nav.pickTab(two, 'sfui_vf').warning, /label of tabs Other_Tab, Third_Tab; .* Pass Other_Tab or Third_Tab to/, 'every other tab labelled so is named');
  assert.match(nav.pickTab([...named, named.at(-1)], 'sfui_vf').warning, /label of tab Other_Tab; /, 'a tab listed twice is named once');
  assert.deepEqual(nav.pickTab([...items, items[1]], 'sf ui vf'), { name: 'SfUi_Vf', label: 'SF UI VF' }, 'a tab listed twice opens by its label');
  const lower = { ...items[1], pageReference: { ...items[1].pageReference, attributes: { apiName: 'sfui_vf' } } };
  assert.equal(nav.pickTab([...items, lower], 'sf ui vf').name, 'SfUi_Vf', 'of a repeated entry the first is kept, as list.find would');
  const same = { ...items[1], label: 'SfUi_Vf' };
  assert.equal(nav.pickTab([same, same], 'sfui_vf').warning, undefined, 'a tab that is its own label, listed twice, is no other tab');
  assert.equal(nav.pickTab(named, 'Other_Tab').warning, undefined, 'control: no other tab is labelled so');
  // A standard page opens by its label as by its name; a miss lists the custom tabs only.
  assert.deepEqual(nav.pickTab(items, 'action hub'), { name: 'standard-ActionHub', label: 'Action Hub' });
  assert.throws(() => nav.pickTab(items, 'Nothing here'), (e) => e.code === 'TAB_UNAVAILABLE'
    && JSON.stringify(e.evidence) === JSON.stringify({ tab: 'Nothing here', tabs: [{ name: 'SfUi_Inputs_App', label: 'SF UI Inputs App' }, { name: 'SfUi_Vf', label: 'SF UI VF' }] }));
  // An sObject tab is no custom tab, and what it is and where it opens comes with the refusal.
  assert.throws(() => nav.pickTab(items, 'sf ui probes'), (e) => e.code === 'TAB_UNAVAILABLE' && e.evidence.objectTab === 'SfUiProbe__c' && /; it is the SfUiProbe__c object tab: open it with sf_open_list$/.test(e.message));
  const twin = [...items, { ...items[1], developerName: 'SfUi_Vf2', pageReference: { ...items[1].pageReference, attributes: { apiName: 'SfUi_Vf2' } } }];
  assert.throws(() => nav.pickTab(twin, 'sf ui vf'), (e) => e.code === 'AMBIGUOUS' && JSON.stringify(e.evidence.names) === '["SfUi_Vf","SfUi_Vf2"]');
});

// A page where only SfUi_Vf and SfUi_Inputs_App exist as tabs (less any refused, plus any also); opened lists the names it was sent to.
const stub = (refused = [], also = []) => {
  const opened = [];
  let at;
  const page = {
    url: () => at, evaluate: async () => null, goto: async (u) => { at = u; opened.push(decodeURIComponent(u.split('/lightning/n/')[1])); },
    getByRole: (role) => (role === 'main' ? { or: () => ({ first: () => ({ waitFor: async () => {} }) }) } : { waitFor: async () => {}, isVisible: async () => ![...['SfUi_Vf', 'SfUi_Inputs_App'].filter((x) => !refused.includes(x)), ...also].includes(opened.at(-1)) }),
  };
  return { s: { origin: '', page }, opened };
};

// A managed package's tab, typed by its API name with no namespace prefix: the one tab after <ns>__, never a guess.
const nsTab = (name, label) => ({ ...items[1], developerName: name, label, pageReference: { ...items[1].pageReference, attributes: { apiName: name } } });
test('pickTab finds a namespaced tab by its name without the prefix, and two namespaces are AMBIGUOUS', { timeout: 30_000 }, async (t) => {
  const acme = nsTab('acme__Hand_Book', 'Handbook');
  assert.deepEqual(nav.pickTab([...items, acme], 'hand_book'), { name: 'acme__Hand_Book', label: 'Handbook', warning: 'hand_book has no namespace prefix; opened the tab named acme__Hand_Book' });
  assert.deepEqual(nav.pickTab([...items, acme, acme], 'Hand_Book').name, 'acme__Hand_Book', 'a tab listed twice is one tab');
  assert.throws(() => nav.pickTab([...items, acme, nsTab('beta__Hand_Book', 'Book')], 'Hand_Book'),
    (e) => e.code === 'AMBIGUOUS' && JSON.stringify(e.evidence.names) === '["acme__Hand_Book","beta__Hand_Book"]');
  // The full name and the label keep their order: each wins over a tab that has the typed value after a prefix.
  assert.deepEqual(nav.pickTab([...items, acme, nsTab('Hand_Book', 'Local')], 'hand_book'), { name: 'Hand_Book', label: 'Local' });
  assert.deepEqual(nav.pickTab([...items, acme], 'acme__hand_book'), { name: 'acme__Hand_Book', label: 'Handbook' });
  assert.deepEqual(nav.pickTab([...items, acme, nsTab('Other_Tab', 'Hand_Book')], 'Hand_Book'), { name: 'Other_Tab', label: 'Hand_Book' });
  assert.equal(nav.pickTab([...items, nsTab('Acme_Pkg__Hand_Book', 'x')], 'Hand_Book').name, 'Acme_Pkg__Hand_Book', 'a namespace may hold one underscore');
  assert.throws(() => nav.pickTab([...items, nsTab('acme_Hand_Book', 'x')], 'Hand_Book'), (e) => e.code === 'TAB_UNAVAILABLE', 'one underscore is no prefix');
  // openTab sends the browser to the full name, and says why it differs from the typed one.
  const real = api.call;
  t.after(() => { api.call = real; });
  api.call = async () => ({ navItems: [...items, acme], nextPageUrl: null });
  const { s, opened } = stub([], ['acme__Hand_Book']);
  assert.deepEqual((await nav.openTab(s, 'Hand_Book')).tab, { name: 'acme__Hand_Book', label: 'Handbook', warning: 'Hand_Book has no namespace prefix; opened the tab named acme__Hand_Book' });
  assert.deepEqual(opened, ['acme__Hand_Book']);
});

// An item with no apiName is no tab, and a null label is an empty one: neither throws on the open or in the pick.
test('a nav item with no apiName or no label does not break openTab or pickTab, no org', { timeout: 30_000 }, async (t) => {
  const real = api.call;
  t.after(() => { api.call = real; });
  const odd = [{ custom: true, label: 'Nameless', pageReference: { type: 'standard__navItemPage', attributes: {} } },
    { custom: true, label: null, pageReference: { type: 'standard__navItemPage', attributes: { apiName: 'SfUi_NoLabel' } } }];
  api.call = async () => ({ navItems: [...odd, ...items], nextPageUrl: null });
  assert.deepEqual((await nav.openTab(stub().s, 'SfUi_Vf')).tab, { name: 'SfUi_Vf', label: 'SF UI VF' });
  assert.deepEqual((await nav.openTab(stub([], ['SfUi_NoLabel']).s, 'SfUi_NoLabel')).tab, { name: 'SfUi_NoLabel', label: null, labelReason: 'the nav items give the tab no label' });
  assert.deepEqual(nav.pickTab([...odd, ...items], 'sf ui vf'), { name: 'SfUi_Vf', label: 'SF UI VF' });
  assert.throws(() => nav.pickTab([...odd, ...items], 'Nothing'), (e) => e.code === 'TAB_UNAVAILABLE' && e.evidence.tabs.map((x) => x.name).join() === 'SfUi_NoLabel,SfUi_Inputs_App,SfUi_Vf' && e.evidence.tabs[0].label === '');
});

test('openTab returns the label from a paged list and opens a label by its name, no org', { timeout: 30_000 }, async (t) => {
  const real = api.call;
  t.after(() => { api.call = real; });
  const served = (fail) => async (s, path) => {
    if (fail) throw new Error('list down');
    assert.match(path, /^\/ui-api\/nav-items\?formFactor=Large&(page=1&)?pageSize=100/, 'the list is read as the user, a page at a time');
    return path.includes('page=1') ? { navItems: pages.second, nextPageUrl: null } : { navItems: pages.first, nextPageUrl: '/services/data/v68.0/ui-api/nav-items?formFactor=Large&page=1&pageSize=100' };
  };
  api.call = served();
  let { s, opened } = stub();
  assert.deepEqual((await nav.openTab(s, 'SfUi_Vf')).tab, { name: 'SfUi_Vf', label: 'SF UI VF' }); // on page 2 only
  assert.deepEqual(opened, ['SfUi_Vf'], 'a name that opens is not navigated twice');

  ({ s, opened } = stub());
  assert.deepEqual((await nav.openTab(s, 'sf ui vf')).tab, { name: 'SfUi_Vf', label: 'SF UI VF' });
  assert.deepEqual(opened, ['SfUi_Vf'], 'a label is opened by the name it matches, in one navigation');

  ({ s } = stub());
  await assert.rejects(nav.openTab(s, 'Nothing'), (e) => e.code === 'TAB_UNAVAILABLE' && e.evidence.tabs.length === 2 && e.evidence.tab === 'Nothing' && !!e.evidence.url);
  // A standard page the list holds gives its label; a page the list lacks still opens, saying why it has none.
  assert.deepEqual((await nav.openTab(stub([], ['standard-ActionHub']).s, 'standard-ActionHub')).tab, { name: 'standard-ActionHub', label: 'Action Hub' });
  assert.deepEqual((await nav.openTab(stub([], ['Unlisted_Tab']).s, 'Unlisted_Tab')).tab, { name: 'Unlisted_Tab', label: null, labelReason: "the tab is not in this user's nav items" });
  assert.equal((await nav.openTab(stub([], ['standard-Unlisted']).s, 'standard-Unlisted')).tab.name, 'standard-Unlisted', 'a hyphenated standard page name is API-shaped');
  ({ s, opened } = stub(['SfUi_Vf'])); // a listed tab whose page will not open: one navigation, and the list
  await assert.rejects(nav.openTab(s, 'SfUi_Vf'), (e) => e.code === 'TAB_UNAVAILABLE' && e.evidence.tabs.length === 2 && /is in this user's tabs, but its page did not open/.test(e.message));
  assert.deepEqual(opened, ['SfUi_Vf']);
  ({ s, opened } = stub(['SfUi_Vf'])); // typed in another case and refused: still listed, with the list
  await assert.rejects(nav.openTab(s, 'sfui_vf'), (e) => e.code === 'TAB_UNAVAILABLE' && e.evidence.tabs.length === 2 && /SfUi_Vf is in this user's tabs/.test(e.message));
  assert.deepEqual(opened, ['SfUi_Vf']);
  ({ s, opened } = stub()); // a name typed in another case opens by the listed spelling
  assert.deepEqual((await nav.openTab(s, 'sfui_vf')).tab, { name: 'SfUi_Vf', label: 'SF UI VF' });
  assert.deepEqual(opened, ['SfUi_Vf'], 'the list is read first, so the typed spelling is never navigated');
  ({ s, opened } = stub()); // an sObject tab label and an ambiguous label are refused from the list, with no navigation
  await assert.rejects(nav.openTab(s, 'SF UI Probes'), (e) => e.code === 'TAB_UNAVAILABLE' && e.evidence.objectTab === 'SfUiProbe__c' && /open it with sf_open_list/.test(e.message));
  assert.deepEqual(opened, []);
  await assert.rejects(nav.openTab(s, 'Nothing here'), (e) => e.code === 'TAB_UNAVAILABLE' && e.evidence.tabs.length === 2);
  assert.deepEqual(opened, [], 'a value that cannot be an API name is never navigated by URL');
  // An object tab labelled like an API name does not stop an unlisted custom tab of that name from opening.
  const objTab = { ...items.find((i) => i.pageReference.type === 'standard__objectPage'), label: 'Unlisted_Tab' };
  api.call = async () => ({ navItems: [...items, objTab], nextPageUrl: null });
  ({ s, opened } = stub([], ['Unlisted_Tab']));
  assert.equal((await nav.openTab(s, 'Unlisted_Tab')).tab.name, 'Unlisted_Tab');
  ({ s, opened } = stub());
  await assert.rejects(nav.openTab(s, 'Unlisted_Tab'), (e) => e.code === 'TAB_UNAVAILABLE' && e.evidence.objectTab === 'SfUiProbe__c' && /open it with sf_open_list/.test(e.message) && e.evidence.tabs.length === 2);
  assert.deepEqual(opened, ['Unlisted_Tab'], 'tried once by URL, then refused with the object-tab advice');
  ({ s, opened } = stub());
  const twin = { ...items[1], developerName: 'SfUi_Vf2', pageReference: { ...items[1].pageReference, attributes: { apiName: 'SfUi_Vf2' } } };
  api.call = async () => ({ navItems: [...items, twin], nextPageUrl: null });
  await assert.rejects(nav.openTab(s, 'sf ui vf'), { code: 'AMBIGUOUS' });
  assert.deepEqual(opened, [], 'AMBIGUOUS navigates nowhere');
  const plain = { ...items[1], label: 'Hand_Book', pageReference: { ...items[1].pageReference, attributes: { apiName: 'Hb_Tab' } } };
  api.call = async () => ({ navItems: [...items, plain], nextPageUrl: null });
  ({ s, opened } = stub([], ['Hb_Tab']));
  const byLabel = await nav.openTab(s, 'Hand_Book'); // looks like an API name, but is only a label
  assert.deepEqual(opened, ['Hb_Tab'], 'one navigation, to the labelled tab');
  assert.equal(byLabel.tab.warning, "Hand_Book is not a tab name in this user's nav items; opened the tab labelled Hand_Book (Hb_Tab)");
  api.call = async () => ({ navItems: [...items, { ...plain, label: 'Handbook' }], nextPageUrl: null });
  ({ s, opened } = stub([], ['Hb_Tab']));
  const word = await nav.openTab(s, 'Handbook');
  assert.deepEqual([opened, word.tab], [['Hb_Tab'], { name: 'Hb_Tab', label: 'Handbook' }], 'control: an ordinary one-word label opens with no warning');
  api.call = async () => ({ navItems: [...items, { ...plain, label: 'Hand book' }], nextPageUrl: null });
  ({ s, opened } = stub([], ['Hb_Tab']));
  assert.equal((await nav.openTab(s, 'hand book')).tab.warning, undefined, 'control: a spaced label cannot be taken for a name');
  api.call = async () => ({ navItems: [...items, { ...plain, label: 'Hand_ book' }], nextPageUrl: null });
  ({ s, opened } = stub([], ['Hb_Tab']));
  assert.equal((await nav.openTab(s, 'hand_ book')).tab.warning, undefined, 'control: a spaced label with an underscore is no API name either');
  ({ s, opened } = stub());
  const clash = { ...items[1], label: 'sfui_vf', pageReference: { ...items[1].pageReference, attributes: { apiName: 'Other_Tab' } } };
  api.call = async () => ({ navItems: [...items, clash], nextPageUrl: null });
  const won = await nav.openTab(s, 'SfUi_Vf');
  assert.match(won.tab.warning, /SfUi_Vf is also the label of tab Other_Tab/);
  assert.deepEqual(opened, ['SfUi_Vf'], 'the name that won is the one navigated to');

  // A first read that fails on a page that was not Lightning: the typed value is opened, and the list is read again on the page it lands on.
  let calls = 0;
  api.call = async () => { if (!calls++) throw new Error('chrome-error page'); return { navItems: items, nextPageUrl: null }; };
  ({ s, opened } = stub());
  const retried = await nav.openTab(s, 'sf ui vf');
  assert.deepEqual(retried.tab, { name: 'SfUi_Vf', label: 'SF UI VF' });
  assert.deepEqual(opened, ['sf ui vf', 'SfUi_Vf'], 'the label is resolved from the second read');
  assert.equal(calls, 2);
  calls = 0; // the typed value opens: the list is read again, so the label is real and no second navigation is made
  ({ s, opened } = stub());
  assert.deepEqual((await nav.openTab(s, 'SfUi_Vf')).tab, { name: 'SfUi_Vf', label: 'SF UI VF' });
  assert.deepEqual([opened, calls], [['SfUi_Vf'], 2]);
  calls = 0;
  const rival = { ...items[1], label: 'sfui_vf', pageReference: { ...items[1].pageReference, attributes: { apiName: 'Other_Tab' } } };
  api.call = async () => { if (!calls++) throw new Error('chrome-error page'); return { navItems: [...items, rival], nextPageUrl: null }; };
  ({ s, opened } = stub());
  assert.match((await nav.openTab(s, 'SfUi_Vf')).tab.warning, /SfUi_Vf is also the label of tab Other_Tab/);
  api.call = async () => { if (!calls++) throw new Error('chrome-error page'); return { navItems: items, nextPageUrl: null }; };
  calls = 0; // the retry reads the list, finds the value unlisted, and does not try the same URL again
  ({ s, opened } = stub());
  await assert.rejects(nav.openTab(s, 'Unlisted_Tab'), (e) => e.code === 'TAB_UNAVAILABLE' && e.evidence.tabs.length === 2 && e.evidence.tab === 'Unlisted_Tab' && !!e.evidence.url);
  assert.deepEqual(opened, ['Unlisted_Tab'], 'exactly one goto');
  calls = 0; // an ambiguous label on the second read is ignored, since the typed name opened, and so is any other error
  const dup = (n) => ({ ...items[1], label: 'Unlisted_Tab', pageReference: { ...items[1].pageReference, attributes: { apiName: n } } });
  api.call = async () => { if (!calls++) throw new Error('chrome-error page'); return { navItems: [...items, dup('Twin_A'), dup('Twin_B')], nextPageUrl: null }; };
  ({ s, opened } = stub([], ['Unlisted_Tab']));
  assert.deepEqual((await nav.openTab(s, 'Unlisted_Tab')).tab, { name: 'Unlisted_Tab', label: null, labelReason: "the tab is not in this user's nav items" });
  calls = 0;
  api.call = async () => { if (!calls++) throw new Error('chrome-error page'); return { navItems: [null], nextPageUrl: null }; };
  ({ s, opened } = stub([], ['Unlisted_Tab']));
  assert.deepEqual((await nav.openTab(s, 'Unlisted_Tab')).tab.label, null, 'any error from the pick costs the label, never the open');
  api.call = async () => { if (!calls++) throw new Error('chrome-error page'); return { navItems: items, nextPageUrl: null }; };
  calls = 0; // /lightning/n/ matches the name exactly, so a failed lower-case value is still opened by the listed spelling
  ({ s, opened } = stub());
  assert.equal((await nav.openTab(s, 'sfui_vf')).tab.name, 'SfUi_Vf');
  assert.deepEqual(opened, ['sfui_vf', 'SfUi_Vf']);
  calls = 0; // a listed name equal to the value already tried is not opened again either
  ({ s, opened } = stub(['SfUi_Vf']));
  await assert.rejects(nav.openTab(s, 'SfUi_Vf'), (e) => e.code === 'TAB_UNAVAILABLE' && /is in this user's tabs, but its page did not open/.test(e.message));
  assert.deepEqual(opened, ['SfUi_Vf'], 'exactly one goto');

  api.call = served(true); // a list that cannot be read: the open still works, with no label and the reason; a miss says why it has no tabs
  ({ s } = stub());
  assert.deepEqual((await nav.openTab(s, 'SfUi_Vf')).tab, { name: 'SfUi_Vf', label: null, labelReason: 'list down' });
  ({ s } = stub());
  await assert.rejects(nav.openTab(s, 'sf ui vf'), (e) => e.code === 'TAB_UNAVAILABLE' && !('tabs' in e.evidence) && e.evidence.tabsReason === 'list down' && e.evidence.tab === 'sf ui vf');
});

// A list whose first page lands after the race asks for no second page.
test('a nav-items read that lost the race stops paging, no org', { timeout: 30_000 }, async (t) => {
  const real = api.call;
  t.after(() => { api.call = real; });
  const paths = [];
  api.call = async (s, path) => { paths.push(path); await new Promise((r) => setTimeout(r, 300)); return { navItems: [], nextPageUrl: '/services/data/v68.0/ui-api/nav-items?formFactor=Large&page=1&pageSize=100' }; };
  await assert.rejects(nav.navItems(stub().s, { within: 100 }), /did not answer in 0.1 s/);
  await new Promise((r) => setTimeout(r, 500)); // the first page has landed by now
  assert.equal(paths.length, 1, paths.join());
});

// A list that never answers costs the label after 5 s, not the open.
test('openTab does not wait on a nav-items read that never answers, no org', { timeout: 20_000 }, async (t) => {
  const real = api.call;
  t.after(() => { api.call = real; });
  api.call = () => new Promise(() => {});
  const { s } = stub();
  const start = Date.now();
  const late = new Promise((_, no) => { setTimeout(() => no(new Error('still waiting after 10 s')), 10_000).unref(); });
  const opened = await Promise.race([nav.openTab(s, 'SfUi_Vf'), late]);
  assert.deepEqual(opened.tab, { name: 'SfUi_Vf', label: null, labelReason: 'the nav-items list did not answer in 5 s' });
  assert.ok(Date.now() - start < 6_500, `took ${Date.now() - start} ms`);
});

// A read that timed out is not repeated on a miss either: the first result stands.
test('openTab reads a list that never answers once, on a miss too, no org', { timeout: 20_000 }, async (t) => {
  const real = api.call;
  t.after(() => { api.call = real; });
  let calls = 0;
  api.call = () => { calls += 1; return new Promise(() => {}); };
  const start = Date.now();
  await assert.rejects(nav.openTab(stub().s, 'Nothing'), (e) => e.code === 'TAB_UNAVAILABLE' && /did not answer in 5 s/.test(e.evidence.tabsReason));
  assert.equal(calls, 1, 'one read');
  assert.ok(Date.now() - start < 6_500, `took ${Date.now() - start} ms`);
});

// A label after a read that timed out is resolved by the second read: the page is Lightning by then.
test('openTab resolves a label from a second read after the first timed out, no org', { timeout: 20_000 }, async (t) => {
  const real = api.call;
  t.after(() => { api.call = real; });
  let calls = 0;
  api.call = () => (calls++ ? Promise.resolve({ navItems: items, nextPageUrl: null }) : new Promise(() => {}));
  const { s, opened } = stub();
  assert.deepEqual((await nav.openTab(s, 'sf ui vf')).tab, { name: 'SfUi_Vf', label: 'SF UI VF' });
  assert.deepEqual(opened, ['sf ui vf', 'SfUi_Vf']);
});

// No org: the id shape setLookup and sf_form_model share: 15 or 18 letters and digits, nothing else.
test('isId takes 15 or 18 letters and digits only, no org', () => {
  assert.deepEqual(['001C100000XZ8PW', '001C100000XZ8PWIA1', '001C100000XZ8P', '001C100000XZ8PWI', '001C100000XZ8PW-'].map(nav.isId), [true, true, false, false, false]);
});

// No org: the Task and Event pages' header is the Aura highlights panel (measured on sfui-s4-flow, 2026-11-12).
test('openRecord takes the Aura highlights panel as loaded, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<header data-aura-class="forceHighlightsPanel"><h1>Task L11</h1></header>' }));
  const r = await nav.openRecord({ page, origin: 'https://x.lightning.force.com' }, '00T000000000001AAA', { objectApiName: 'Task', timeout: 3_000 });
  assert.equal(r.objectApiName, 'Task');
});

test('the list a console holds is let go once a tool opens another page, though a reload follows; a reload alone keeps it, no org', { timeout: 60_000 }, async (t) => {
  const page = await localPage(t);
  const origin = 'https://x.lightning.force.com';
  await page.route(`${origin}/**`, (r) => r.fulfill({ contentType: 'text/html', body: '<main><header data-aura-class="forceHighlightsPanel"><h1>Task</h1></header></main>' }));
  const s = { page, context: page.context(), origin };
  await page.goto(`${origin}/lightning/o/Account/list?filterName=All`);
  await nav.hold(s, { title: 'Accounts All' });
  await go.go(s, { to: 'reload' });
  assert.equal((await nav.held(s))?.title, 'Accounts All', 'a reload brings the same tabs back');
  await nav.openRecord(s, '00T000000000001AAA', { objectApiName: 'Task', timeout: 10_000 });
  await go.go(s, { to: 'reload' });
  assert.equal((await nav.held(s))?.title, undefined, 'the record page was between'); // the title: a failure would print the whole page
});

// The read of a new page as it loads and a tool's own read can be under way together.
test('two reads of a held list on a new page both let it go, no org', async () => {
  let born = 1;
  const s = { page: { on: () => {}, evaluate: async () => ({ born, reload: false }) } };
  await nav.hold(s, { title: 'Accounts All' });
  born = 2;
  assert.deepEqual(await Promise.all([nav.held(s), nav.held(s)]), [null, null]);
});

test('a console page is listened to once however many lists it holds, and a read that its next page cuts off is no error, no org', async () => {
  const heard = [];
  let read = async () => ({ born: 1, reload: false });
  const s = { page: { on: (name, run) => heard.push(run), evaluate: () => read() } };
  await nav.hold(s, { title: 'Accounts All' });
  await nav.hold(s, { title: 'Things All' });
  assert.equal(heard.length, 1);
  read = async () => { throw new Error('Execution context was destroyed'); };
  heard[0]();
  await new Promise((r) => { setImmediate(r); }); // a rejection nobody took fails the test here
  assert.equal(s.panelList.title, 'Things All');
});

// No org: an empty split view (the Task home's Recently Viewed, measured on sfui-s4-flow) keeps its grid hidden.
test('openList takes an empty split view as loaded, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<main><h1>Tasks Recently Viewed</h1>
    <ul role="grid" aria-label="Select an item from this list to open it." style="height:0;overflow:hidden"></ul>
    <p>You haven't viewed any Tasks recently.</p><p>Try switching list views.</p></main>` }));
  const main = await nav.openList({ page, origin: 'https://x.lightning.force.com' }, 'Task', undefined, { timeout: 3_000 });
  assert.equal(await main.count(), 1);
});

// No org: an Event list view's grid is a <table> with no name (measured on sfui-s4-map, P1); main's title names the
// list, so the list counts as loaded under its own title and not under another list's.
test('openList takes an Event list\'s unnamed table under the list\'s title, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  let title = 'My Upcoming Events';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<main><h1><span>Events</span> <span>${title}</span></h1>
    <table role="grid"><tr><td>Call</td></tr></table></main>` }));
  t.mock.method(api, 'call', async () => ({ label: 'My Upcoming Events', listReference: { listViewApiName: 'MyUpcomingEvents' } }));
  const main = await nav.openList({ page, origin: 'https://x.lightning.force.com' }, 'Event', 'MyUpcomingEvents', { timeout: 3_000 });
  assert.equal(await main.count(), 1);
  title = 'Recently Viewed'; // control: a table under another list's title is not this list
  await assert.rejects(nav.openList({ page, origin: 'https://x.lightning.force.com' }, 'Event', 'MyUpcomingEvents', { timeout: 3_000 }));
});

// No org: the title must name the list whole, so "Upcoming Events" does not take the table of "My Upcoming Events".
test('openList does not take an unnamed table under a title that only ends with the list\'s label, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  let title = 'My Upcoming Events';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<main><h1><span>Events</span> <span>${title}</span></h1>
    <table role="grid"><tr><td>Call</td></tr></table></main>` }));
  t.mock.method(api, 'call', async () => ({ label: 'Upcoming Events', listReference: { listViewApiName: 'UpcomingEvents' } }));
  await assert.rejects(nav.openList({ page, origin: 'https://x.lightning.force.com' }, 'Event', 'UpcomingEvents', { timeout: 2_000 }));
  title = 'upcoming events'; // a title in other case is another list's too
  await assert.rejects(nav.openList({ page, origin: 'https://x.lightning.force.com' }, 'Event', 'UpcomingEvents', { timeout: 2_000 }));
  title = 'Upcoming Events'; // control: its own title
  assert.equal(await (await nav.openList({ page, origin: 'https://x.lightning.force.com' }, 'Event', 'UpcomingEvents', { timeout: 2_000 })).count(), 1);
});

// No org: an empty named split-view list (Task Delegated Tasks, measured on sfui-s4-map) hides its pane and says
// "No items to display."; it opens at once. Control: that text outside main is not the list.
test('openList takes an empty named split-view list as loaded, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  let body = `<main><h1>Tasks Delegated Tasks</h1>
    <ul role="grid" aria-label="Select an item from this list to open it." style="height:0;overflow:hidden"></ul>
    <p>No items to display.</p></main>`;
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body }));
  t.mock.method(api, 'call', async () => ({ label: 'Delegated Tasks', listReference: { listViewApiName: 'DelegatedTasks' } }));
  const started = Date.now();
  const main = await nav.openList({ page, origin: 'https://x.lightning.force.com' }, 'Task', 'DelegatedTasks', { timeout: 3_000 });
  assert.equal(await main.count(), 1);
  assert.equal(main.warning, undefined);
  assert.ok(Date.now() - started < 2_500, `took ${Date.now() - started} ms`);
  body = '<main><h1>Tasks Delegated Tasks</h1></main><aside><p>No items to display.</p></aside>';
  await assert.rejects(nav.openList({ page, origin: 'https://x.lightning.force.com' }, 'Task', 'DelegatedTasks', { timeout: 3_000 }));
});

// No org, the delta's row 7: list-info escapes column labels as it does the list's ("Start Date &amp; Time" on every
// Event list, sfui-s4-map), so a column is found by the label the page shows.
test('listInfo gives column labels as the page shows them, no org', { timeout: 30_000 }, async (t) => {
  t.mock.method(api, 'call', async () => ({ label: 'Today&#39;s Agenda', displayColumns: [{ fieldApiName: 'StartDateTime', label: 'Start Date &amp; Time' }, { fieldApiName: 'Subject', label: 'Subject' }] }));
  const info = await nav.listInfo({}, 'Event', 'TodaysAgenda');
  assert.deepEqual([info.label, info.displayColumns.map((c) => c.label), info.displayColumns[0].fieldApiName], ["Today's Agenda", ['Start Date & Time', 'Subject'], 'StartDateTime']);
});

// No org: a list view typed by its label or by its DeveloperName without ns__ (client runs, finding 7.3) 404s in
// list-info; the object's list views are read once and the one match opens. A name that resolves makes no extra call.
test('openList finds a list view by its label or its name without the prefix, no org', { timeout: 60_000 }, async (t) => {
  const { SfUiError } = require('../src/errors');
  const page = await localPage(t);
  const origin = 'https://x.lightning.force.com';
  let title = 'Open Things';
  await page.route(`${origin}/**`, (r) => r.fulfill({ contentType: 'text/html', body: `<main><h1><span>Things</span> <span>${title}</span></h1><table role="grid"><tr><td>A</td></tr></table></main>` }));
  let views = [{ apiName: 'ns__Open_Things', label: 'Open Things' }, { apiName: 'ns__All', label: 'All' }];
  const calls = [];
  t.mock.method(api, 'call', async (s, path) => {
    calls.push(path);
    if (path.startsWith('/ui-api/list-ui/')) return { lists: views };
    const name = decodeURIComponent(path.split('/').pop());
    const v = views.find((x) => x.apiName === name);
    if (!v) throw new SfUiError('API_ERROR', `GET ${path} as user answered 404`, { status: 404 });
    return { label: v.label, listReference: { listViewApiName: v.apiName } };
  });
  const s = { page, origin };
  for (const typed of ['Open Things', 'Open_Things']) {
    calls.length = 0;
    const main = await nav.openList(s, 'ns__Thing__c', typed, { timeout: 3_000 });
    assert.equal(await main.count(), 1);
    assert.match(main.warning, /opened ns__Open_Things \(Open Things\)/, typed);
    assert.equal(new URL(page.url()).searchParams.get('filterName'), 'ns__Open_Things', typed);
    assert.equal(calls.filter((p) => p.startsWith('/ui-api/list-ui/')).length, 1, typed);
  }
  calls.length = 0; // control: the API name opens at once, with no list view read and no warning
  const direct = await nav.openList(s, 'ns__Thing__c', 'ns__Open_Things', { timeout: 3_000 });
  assert.deepEqual([calls.length, direct.warning], [1, undefined]);
  title = 'All'; // a view whose label is its own name
  assert.match((await nav.openList(s, 'ns__Thing__c', 'All', { timeout: 3_000 })).warning, /opened ns__All \(All\)/);
  title = 'Open Things';
  await assert.rejects(nav.openList(s, 'ns__Thing__c', 'Closed', { timeout: 3_000 }), (e) => e.code === 'LIST_UNAVAILABLE'
    && e.evidence.status === 404 && e.evidence.listViews.length === 2 && e.evidence.listViews[1].label === 'All' && !e.evidence.matches);
  views = [...views, { apiName: 'other__Open_Things', label: 'Open' }];
  await assert.rejects(nav.openList(s, 'ns__Thing__c', 'Open_Things', { timeout: 3_000 }), (e) => e.code === 'LIST_UNAVAILABLE'
    && e.evidence.listViews.length === 3 && e.evidence.matches.join() === 'ns__Open_Things,other__Open_Things');
  const answer = api.call; // a list view read that fails keeps LIST_UNAVAILABLE, saying why
  t.mock.method(api, 'call', async (s2, path) => { if (path.startsWith('/ui-api/list-ui/')) throw new SfUiError('API_ERROR', 'GET list-ui as user answered 500', { status: 500 }); return answer(s2, path); });
  await assert.rejects(nav.openList(s, 'ns__Thing__c', 'Open Things', { timeout: 3_000 }), (e) => e.code === 'LIST_UNAVAILABLE' && e.evidence.status === 404 && /500/.test(e.evidence.listViewsUnread));
  calls.length = 0; // another failure than a 404 reads no list views
  t.mock.method(api, 'call', async (_, path) => { calls.push(path); throw new SfUiError('API_ERROR', 'GET as user answered 403', { status: 403 }); });
  await assert.rejects(nav.openList(s, 'ns__Thing__c', 'Open Things', { timeout: 3_000 }), (e) => e.code === 'LIST_UNAVAILABLE' && e.evidence.status === 403);
  assert.equal(calls.length, 1);
});

// No org: the list view fallback picks as pickTab does (full name any case, then label, then name after ns__), and a
// miss lists at most the 20 views nearest the typed name, with a count (review checklist#6, #10).
test('openList picks a list view as pickTab picks a tab, and a miss lists the 20 nearest, no org', { timeout: 60_000 }, async (t) => {
  const { SfUiError } = require('../src/errors');
  const page = await localPage(t);
  const origin = 'https://x.lightning.force.com';
  let title;
  await page.route(`${origin}/**`, (r) => r.fulfill({ contentType: 'text/html', body: `<main><h1><span>Things</span> <span>${title}</span></h1><table role="grid"><tr><td>A</td></tr></table></main>` }));
  let views;
  t.mock.method(api, 'call', async (s, path) => {
    if (path.startsWith('/ui-api/list-ui/')) return { lists: views };
    const v = views.find((x) => x.apiName === decodeURIComponent(path.split('/').pop()));
    if (!v) throw new SfUiError('API_ERROR', `GET ${path} as user answered 404`, { status: 404 });
    return { label: v.label, listReference: { listViewApiName: v.apiName } };
  });
  const s = { page, origin };
  const filter = () => new URL(page.url()).searchParams.get('filterName');
  // The full name in any case wins over another view labelled with those letters, and the warning names that one.
  views = [{ apiName: 'ns__Open_Things', label: 'Open Things' }, { apiName: 'ns__Other', label: 'ns__open_things' }];
  title = 'Open Things';
  const main = await nav.openList(s, 'ns__Thing__c', 'ns__open_things', { timeout: 3_000 });
  assert.equal(filter(), 'ns__Open_Things');
  assert.match(main.warning, /opened ns__Open_Things \(Open Things\); .*also the label of list view ns__Other/);
  // A label wins over a name after a prefix, as in pickTab.
  views = [{ apiName: 'ns__Open', label: 'Open Things' }, { apiName: 'ns__Shut', label: 'Open' }];
  title = 'Open';
  await nav.openList(s, 'ns__Thing__c', 'open', { timeout: 3_000 });
  assert.equal(filter(), 'ns__Shut');
  // Two views with one label are no pick.
  views = [{ apiName: 'ns__A', label: 'Mine' }, { apiName: 'ns__B', label: 'Mine' }];
  await assert.rejects(nav.openList(s, 'ns__Thing__c', 'Mine', { timeout: 3_000 }), (e) => e.code === 'LIST_UNAVAILABLE' && e.evidence.matches.join() === 'ns__A,ns__B');
  // 25 views: the 20 nearest, the near one listed last included, and the count.
  views = [...Array.from({ length: 24 }, (_, i) => ({ apiName: `Far_View_Number_${i}`, label: `Far view number ${i}` })), { apiName: 'Closd', label: 'Closd' }];
  await assert.rejects(nav.openList(s, 'ns__Thing__c', 'Closed', { timeout: 3_000 }), (e) => e.code === 'LIST_UNAVAILABLE'
    && e.evidence.listViews.length === 20 && e.evidence.listViewCount === 25 && e.evidence.listViews.at(-1).apiName === 'Closd' && !e.evidence.matches);
});

// No org, the delta's row 2: in the SF UI App an empty split list's hidden pane and its "No items to display." sit
// outside main, which holds only "No record selected", drawn first (measured on sfui-s4-map, SfUiProbe__c Kanban_Probes).
test('openList takes an empty split list whose pane is outside main as loaded, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<div><h1>SF UI Probes Kanban Probes</h1>
    <ul role="grid" aria-label="Select an item from this list to open it." style="display:block;width:374px;height:0;overflow:hidden"></ul><p id="empty"></p></div>
    <main><h2>No record selected</h2><p>Open a record from the list to get started.</p></main>
    <script>setTimeout(() => { empty.textContent = 'No items to display.'; }, 1_000)</script>` }));
  t.mock.method(api, 'call', async () => ({ label: 'Kanban Probes', listReference: { listViewApiName: 'Kanban_Probes' } }));
  const started = Date.now();
  const main = await nav.openList({ page, origin: 'https://x.lightning.force.com' }, 'SfUiProbe__c', 'Kanban_Probes', { timeout: 15_000 });
  assert.deepEqual([main.warning, await nav.displayOf(page, 'Kanban Probes')], [undefined, 'Split View']);
  assert.ok(Date.now() - started < 5_000, `took ${Date.now() - started} ms`);
});

// No org, the delta's row 4 (measured on sfui-s4-map, Delegated Tasks, admin): a switch keeps the other display's
// "No items to display." hidden in main. Just after Table to Split View it is first and the pane is 400 x 0; just
// after Split View to Table the pane stays 0 x 0 beside a shown table. Only the first is an empty Split View.
test('an empty list just switched reads as the display it shows, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const pane = (w) => `<ul role="grid" aria-label="Select an item from this list to open it." style="display:block;width:${w}px;height:0;overflow:hidden"></ul>`;
  const hidden = '<p style="display:none">No items to display.</p>';
  await page.setContent(`<main><h1>Tasks Delegated Tasks</h1>${hidden}<table style="display:none"><tr><td>x</td></tr></table>${pane(400)}<p>No items to display.</p></main>`);
  assert.equal(await nav.displayOf(page, 'Delegated Tasks'), 'Split View', 'just switched to Split View');
  await page.setContent(`<main><h1><span>Tasks</span> <span>Delegated Tasks</span></h1>${pane(0)}${hidden}<table role="grid"><tr><th>Subject</th></tr></table><p>No items to display.</p></main>`);
  assert.deepEqual([await nav.displayOf(page, 'Delegated Tasks'), await nav.displays(page, 'Delegated Tasks')['Split View'].isVisible()], ['Table', false], 'just switched to Table');
});

// No org, the delta's row 1: a split list with rows whose records answer 5 s late shows no pane and no "No items to
// display." while it loads (measured on sfui-s4-map, Task Open Tasks, 3 of 3), so it is never read as empty.
test('a split list still loading is not read as an empty one, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  const loading = '<h1>Tasks Open Tasks</h1>';
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<main>${loading}</main>
    <script>setTimeout(() => { document.querySelector('main').innerHTML = '<h1>Tasks Open Tasks</h1><span>2 items</span><ul role="grid" aria-label="Select an item from this list to open it."><li role="row">Call A</li><li role="row">Call B</li></ul><h2>No record selected</h2>'; }, 1_500)</script>` }));
  t.mock.method(api, 'call', async () => ({ label: 'Open Tasks', listReference: { listViewApiName: 'OpenTasks' } }));
  const list = await nav.openList({ page, origin: 'https://x.lightning.force.com' }, 'Task', 'OpenTasks', { timeout: 10_000 });
  assert.deepEqual([await list.getByRole('row').count(), list.warning], [2, undefined]);
});

// No org: an empty Event list's table also says "No items to display." (measured on sfui-s4-map, platform user); it is
// a Table, not an empty Split View, so a switch to Split View is not read as done before its click.
test('an empty Table that says "No items to display." is not an empty Split View, no org', { timeout: 30_000 }, async (t) => {
  const { localPage } = require('./helpers');
  const page = await localPage(t);
  await page.route('https://x.lightning.force.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<main><h1><span>Events</span> <span>Today's Agenda</span></h1>
    <table role="grid"><tr><th>Subject</th></tr></table><span>No items to display.</span></main>` }));
  await page.goto('https://x.lightning.force.com/lightning/o/Event/list?filterName=TodaysAgenda');
  assert.equal(await nav.displays(page, "Today's Agenda")['Split View'].isVisible(), false);
  assert.equal(await nav.displayOf(page, "Today's Agenda"), 'Table');
});

test('two addresses are one page: of one record, of one object, or of one path', () => {
  const same = (...pair) => nav.samePage(...pair.map((path) => `https://x.lightning.force.com${path}`));
  const [one, two] = ['001000000000001AAA', '001000000000002AAA'];
  const list = (view) => `/lightning/o/Case/list?filterName=${view}`;
  const over = (path, back) => `${path}?count=1&backgroundContext=${encodeURIComponent(back)}`;
  for (const [a, b, want] of [
    [`/lightning/r/${one}/view`, `/lightning/r/Account/${one}/view?ws=%2Flightning%2Fpage%2Fhome`, true],
    [`/lightning/r/Account/${one}/edit`, `/lightning/r/Account/${one.slice(0, 15)}`, true],
    [`/lightning/r/Account/${one}/clone?count=1`, `/lightning/r/Account/${one}/view`, true],
    [`/lightning/r/Account/${one}/view`, `/lightning/r/Account/${two}/view`, false],
    [`/lightning/r/Account/${one}/view`, `/lightning/r/Account/${one}/related/Cases/view`, false],
    [`/lightning/r/Account/${one}/related/Contacts/view`, `/lightning/r/Account/${one}/related/Cases/view`, false],
    [`/lightning/r/Account/${one}/related/Cases/view`, `/lightning/r/Account/${one}/related/Cases/view?x=1`, true],
    ['/lightning/o/Case/home', list('__Recent'), true],
    ['/lightning/o/Case/new', '/lightning/o/Case/list', true],
    ['/lightning/n/standard-Case', '/lightning/o/Case/home', true],
    ['/lightning/o/Case/home', '/lightning/o/Contact/home', false],
    [`${list('All')}&0.source=x`, list('All'), true],
    [list('All'), list('Mine'), false],
    [list('AllOpenAccounts'), list('Mine'), false], // a name of 15 letters is no Id
    [list('00B000000000001AAA'), list('00B000000000002AAA'), false],
    [list('00B000000000001AAA'), list('00B000000000001'), true],
    [list('All'), list('00B000000000001AAA'), true],
    [over('/lightning/o/Contact/new', `/lightning/r/Account/${one}/view`), `/lightning/r/Account/${one}/view`, true],
    [over('/lightning/o/Contact/new', list('All')), list('All'), true],
    [over('/lightning/o/Contact/new', list('All')), list('Mine'), false],
    ['/lightning/n/First?c__x=1', '/lightning/n/First', true],
    ['/lightning/n/First', '/lightning/n/Second', false],
  ]) assert.deepEqual([same(a, b), same(b, a)], [want, want], `${a} and ${b}`);
});
