'use strict';

const { spawnSync } = require('node:child_process');
const { session, api, act } = require('..');

const auth = (alias) => session.fromAlias(alias);

// Integration tests need a scratch org with test/fixture deployed and its platform user created (both defs are
// in test/fixture/config); without one they skip rather than fail.
const env = {
  org: process.env.SF_TESTER_ORG,
  user: process.env.SF_TESTER_USER,
};
const skip = !(env.org && env.user) && 'set SF_TESTER_ORG and SF_TESTER_USER to a scratch org with test/fixture deployed';
// The org tests write as the admin (a user's permission sets and language), so they stop before any test on production.
if (!skip) {
  const sf = spawnSync('sf', ['data', 'query', '--query', session.ORG_QUERY, '--target-org', env.org, '--json'], { encoding: 'utf8', timeout: 60_000 });
  const row = JSON.parse(sf.stdout || '{}').result?.records?.[0];
  if (!row) throw new Error(`could not read the org behind ${env.org}: ${sf.stdout || sf.error}`);
  if (session.isProduction(row)) throw new Error(`${env.org} is a production org: the org tests run only on a scratch org with test/fixture deployed`);
}

// A record the test file owns: created through the API as the admin, deleted when the file ends.
async function record(s, t, sobject, body) {
  const { id } = await api.call(s, `/sobjects/${sobject}`, { method: 'POST', as: 'admin', body });
  // A parent's delete can take a child with it (an Account its Contacts), so already gone is fine.
  t.after(() => api.call(s, `/sobjects/${sobject}/${id}`, { method: 'DELETE', as: 'admin' }).catch((e) => { if (!e.evidence || e.evidence.status !== 404) throw e; }));
  return id;
}

const stamp = () => `${Date.now()}`.slice(-7);

// A local Chrome page with no org, for DOM shapes the fixture org cannot show (native shadow, a namespace).
// Its context records toasts as session.start's does (goto a data: URL: setContent drops the listener);
// pass browser for another page with a list of its own.
async function localPage(t, browser) {
  if (!browser) {
    // Close is registered before the launch resolves: a test that times out mid-launch never registers a later hook.
    // A failed launch has no browser to close; log its cause, since a test that already timed out never reports it.
    const launched = require('playwright-core').chromium.launch({ channel: session.browserChannel(), headless: true });
    t.after(async () => (await launched.catch((e) => console.error('localPage launch failed: ' + e.message)))?.close());
    browser = await launched;
  }
  const context = await browser.newContext();
  await act.recordToasts(context);
  return context.newPage();
}
// Ends the session a start promise resolves to, if any; resolves to that session.
const endIfStarted = (p) => p.then((s) => s && session.end(s).then(() => s));
// Ends the session when t ends, registered before the start resolves; creds may be a promise.
// A failed creds or start is logged, since a timed-out test never reports it.
function startSession(t, creds, opts) {
  const started = Promise.resolve(creds).then((c) => session.start(c, opts));
  t.after(() => endIfStarted(started.catch((e) => console.error('startSession creds or start failed: ' + e.message))));
  return started;
}
// Connects an MCP client with its close registered first, so a test that times out mid-connect still stops the server.
// With end, the hook calls sf_end only after a connect resolved, and a failed sf_end fails the test after the close.
async function connectClient(t, client, transport, { end } = {}) {
  let connected = false;
  t.after(async () => {
    let failed; // an sf_end that throws or resolves isError; kept over a close error
    try {
      const ended = end && connected && (await client.callTool({ name: 'sf_end', arguments: {} }));
      if (ended?.isError) failed = new Error('sf_end failed: ' + (ended.content?.[0]?.text ?? JSON.stringify(ended)));
    } catch (e) { failed = e; }
    if (!failed) return client.close();
    await client.close().catch((c) => console.error('client close failed: ' + c.message));
    throw failed;
  });
  await client.connect(transport);
  connected = true;
  return client;
}
// A live verify test's timeout: each validate may wait VALIDATE.minutes, plus 2 min for its copy, connect and report.
const liveTimeout = (validates) => validates * (require('../src/cascade-log').VALIDATE.minutes + 2) * 60_000;
const account = (s, t, fields = {}) => record(s, t, 'Account', { Name: `sf-ui account ${stamp()}`, Rating: 'Warm', ...fields });
const probe = (s, t, fields = {}) => record(s, t, 'SfUiProbe__c', { Name: `sf-ui probe ${stamp()}`, Tags__c: 'Alpha', ...fields });

module.exports = { auth, env, skip, record, account, probe, stamp, localPage, startSession, endIfStarted, connectClient, liveTimeout };
