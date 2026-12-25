'use strict';

// What a tester's tools may reach: the limits in docs/tool-guidelines.md, checked with no org.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const fs = require('node:fs');
const api = require('../src/api');
const { CLASSES, NOT_A_STEP, LOOKS } = require('../src/tool-limits');
const { combinations } = require('../src/combinations.json');

let client;
test.before(async () => {
  client = new Client({ name: 'limits', version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(__dirname, '..', 'src', 'server.js')], stderr: 'ignore' }));
}, { timeout: 30_000 }); // a hook has no timeout by default, so a server that never answers would hang the file
test.after(() => client.close()); // registered at load, so it closes a connect that timed out too
const answer = async (name, args) => { const r = await client.callTool({ name, arguments: args }); return JSON.parse(r.content[0].text); };

test('sf_api refuses a path that is not a read, however it is spelled', () => {
  for (const p of ['/tooling/executeAnonymous?anonymousBody=x', '/tooling/runTestsAsynchronous', '/Tooling/executeAnonymous', '/actions/custom',
    '/ui-api/../tooling/executeAnonymous?anonymousBody=x', '/sobjects/..%2ftooling/x', '/ui-api/%2e%2e/tooling/executeAnonymous', '/ui-api\\..\\tooling\\executeAnonymous',
    '/query/../tooling/executeAnonymous', '/../../apexrest/x', '/../x/query', '/../v/query', '/../../v/sobjects/x', '/ui-api/..;/tooling/executeAnonymous',
    '/ui-api/.\t./tooling/executeAnonymous', '/ui-api/%252e%252e/tooling/x', '/ui-api/..%3b/tooling/x', '/ui-api/..%00/tooling/x', '/ui-api/%c0%ae%c0%ae/tooling/x', '/ui-api/.%09./tooling/x',
    '/ui-api/%u002e%u002e/tooling/x', '/ui-api/%2e%2e/%2e%2e/x', 'query']) {
    assert.throws(() => api.assertRead(p), { code: 'PATH_REFUSED' }, p);
  }
});

test('every sf_api path the catalogue and the agent use stays open', () => {
  const used = combinations.flatMap((c) => (c.route || []).filter((s) => s.tool === 'sf_api').map((s) => s.args.path.replace(/\{\{[^}]*\}\}/g, 'a01'))); // a route fills its placeholders before the step runs
  assert.ok(used.length >= 23, `the catalogue's sf_api steps: ${used.length}`);
  for (const p of [...used, '/query?q=SELECT+Id+FROM+Account', '/tooling/query?q=SELECT+Id+FROM+Flow', '/recent', '/ui-api/object-info/Account', '/sobjects/Account/quickActions',
    '/sobjects', '/query/01g000000000001-2000', '/queryAll?q=x', '/tooling/sobjects/Flow/301', '/limits', '/sobjects/Contact/Ext__c/a b', '/sobjects/Contact/Ext__c/caf%C3%A9', '/sobjects/Contact/Ext__c/A%2FB', '/search/?q=FIND+x']) api.assertRead(p);
});

test('every GET through api.call meets the read limit, so a tool argument cannot reach a write', { timeout: 30_000 }, async () => {
  const s = { apiVersion: '68.0', instanceUrl: 'http://127.0.0.1:9', accessToken: 't' };
  for (const obj of ['../../tooling/executeAnonymous?anonymousBody=x', '..\\..\\tooling\\executeAnonymous']) {
    await assert.rejects(api.call(s, `/ui-api/object-info/${obj}`, { as: 'admin' }), { code: 'PATH_REFUSED' }, obj);
  }
  await assert.rejects(api.call(s, '/ui-api/object-info/Account', { as: 'admin' }), (e) => e.code !== 'PATH_REFUSED', 'control: a read reaches the network');
  await assert.rejects(api.call(s, '/tooling/x', { method: 'POST', as: 'admin' }), (e) => e.code !== 'PATH_REFUSED', 'the replay\'s own POST is not a GET');
});

test('a page URL takes one segment from a tool argument', { timeout: 30_000 }, async () => {
  const nav = require('../src/nav');
  const s = { page: { goto: async () => { throw new Error('reached the page'); } }, origin: 'http://x' };
  for (const id of ['../../services/data/v68.0/tooling/executeAnonymous?anonymousBody=x', '001/edit', 'a?b']) await assert.rejects(nav.openRecord(s, id), { code: 'BAD_ARGS' }, id);
  await assert.rejects(nav.openRecord(s, '001x', { objectApiName: '../x' }), { code: 'BAD_ARGS' });
  await assert.rejects(nav.openList(s, '../setup'), { code: 'BAD_ARGS' });
  await assert.rejects(nav.openTab(s, '..'), { code: 'BAD_ARGS' });
  await assert.rejects(require('../src/form').createRecord(s, 'Account/../Contact'), { code: 'BAD_ARGS' });
  await assert.rejects(nav.openRecord(s, '001000000000001'), /reached the page/, 'control: an id opens');
});

test('sf_api refuses before it needs a session, so the check cannot be skipped', { timeout: 30_000 }, async () => {
  assert.equal((await answer('sf_api', { path: '/tooling/executeAnonymous?anonymousBody=x', as: 'admin' })).code, 'PATH_REFUSED');
  assert.equal((await answer('sf_api', { path: '/query?q=x', as: 'admin' })).code, 'NO_SESSION', 'control: a read reaches the session check');
});

test('sf_verify_live refuses a blank marker before it needs a session', { timeout: 30_000 }, async () => {
  const r = await client.callTool({ name: 'sf_verify_live', arguments: { recordId: '001x', lwcApiName: 'p', marker: ' ' } });
  assert.doesNotMatch(r.content[0].text, /NO_SESSION/);
  assert.match(r.content[0].text, /marker/);
  assert.equal((await answer('sf_verify_live', { recordId: '001x', lwcApiName: 'p', marker: 'V21' })).code, 'NO_SESSION', 'control: a marker with a word reaches the session check');
});

test('sf_verify_checks takes an absolute check file and a ref that is no git option, before it reads the org', { timeout: 30_000 }, async () => {
  assert.equal((await answer('sf_verify_checks', { org: 'no-such-alias', checksFile: 'verify-checks.json' })).code, 'BAD_ARGS');
  assert.equal((await answer('sf_verify_checks', { org: 'no-such-alias', checksFile: '/nowhere/verify-checks.json', since: '--output=/tmp/x' })).code, 'BAD_ARGS');
  // verify itself answers a missing file as bad usage: the tool reached it.
  const r = await answer('sf_verify_checks', { org: 'no-such-alias', checksFile: '/nowhere/verify-checks.json' });
  assert.deepEqual([r.verdict, r.exit], ['not run', 2], 'control: an absolute path reaches verify');
  assert.match(r.problems[0], /no check file/);
  // Inline checks keep every key through the tool schema: verify accepts them, then refuses an only that names none of
  // them, which it checks after BAD_CHECK and before it needs the sf CLI or the org.
  const fixture = path.join(__dirname, 'fixture');
  const checks = JSON.parse(fs.readFileSync(path.join(fixture, 'verify-checks.json'), 'utf8')).checks.filter((c) => c.id === 'probe-count-rule');
  const inline = await answer('sf_verify_checks', { org: 'no-such-alias', checks, project: fixture, only: ['no-such-check'] });
  assert.deepEqual([inline.verdict, inline.problems], ['not run', ['only ["no-such-check"] matches no check']], JSON.stringify(inline));
});

const REPO = path.join(__dirname, '..');
const server = fs.readFileSync(path.join(REPO, 'src', 'server.js'), 'utf8');
const tools = [...server.matchAll(/^tool\('(sf_\w+)'/gm)].map((m) => m[1]);
const testerTools = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').match(/^tools:(.*)$/m)[1].split(',').map((t) => t.trim().replace('mcp__sf-tester__', ''));

test('every tool has exactly one class: a new tool is classed in src/tool-limits.js, per docs/tool-guidelines.md', () => {
  assert.ok(tools.length >= 49, `tools found: ${tools.length}`);
  const classed = Object.values(CLASSES).flat();
  assert.deepEqual([...classed].sort(), [...tools].sort());
});

test('a route step cannot reach a tool outside the tester\'s tools line, nor a tool that records the run', () => {
  assert.deepEqual(tools.filter((t) => !testerTools.includes(t) && !NOT_A_STEP.includes(t)), []);
  assert.deepEqual([...NOT_A_STEP].sort(), ['sf_end', 'sf_fix_improvement', 'sf_improvements', 'sf_preflight', 'sf_promote_route', 'sf_record_improvement', 'sf_run_route', 'sf_save_route', 'sf_scenario', 'sf_start']);
});

// A name the tester does not have loads nothing, and the two route tools are long and seldom needed at the start.
test('the agent loads first only tools it has, without the ones that run or save a route', () => {
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  const first = [...agent.match(/Your tools are deferred\.(.*?)Load any other tool when a step needs it\./)[1].matchAll(/`(sf_\w+)`/g)].map((m) => m[1]);
  assert.ok(first.length >= 18, `read ${first.length} names`); // control: the paragraph was found
  assert.deepEqual(first.filter((t) => !testerTools.includes(t) || ['sf_run_route', 'sf_save_route'].includes(t)), []);
});

test('sf_run_route refuses those steps before anything runs, and lets a step through otherwise', { timeout: 30_000 }, async () => {
  for (const tool of ['sf_promote_route', 'sf_fix_improvement', 'sf_record_improvement', 'sf_save_route', 'sf_preflight']) {
    const r = await answer('sf_run_route', { steps: [{ tool, args: {} }] });
    assert.equal(r.code, 'BAD_ARGS', tool);
    assert.match(r.message, /cannot be a route step/, tool);
  }
  assert.equal((await answer('sf_run_route', { steps: [{ tool: 'sf_page_snapshot' }] })).evidence.code, 'NO_SESSION', 'control: a plain step reaches the tool');
  assert.equal((await answer('sf_run_route', { steps: [{ tool: 'sf_verify_checks', args: { checksFile: '/abs/checks.json' } }] })).evidence.code, 'NO_SESSION', 'a verify step with no org reaches the tool');
  assert.equal((await answer('sf_run_route', { steps: [{ tool: 'sf_verify_checks', args: { checksFile: 'checks.json' } }] })).code, 'BAD_ARGS', 'a relative verify path is refused before the run');
  // A limit is met before step 0 runs, whichever step breaks it, and a value a run fills reads as an id.
  const plan = (step) => answer('sf_run_route', { steps: [{ tool: 'sf_page_snapshot' }, step] });
  const refused = await plan({ tool: 'sf_api', args: { path: '/tooling/executeAnonymous?anonymousBody=x' } });
  assert.equal(refused.code, 'PATH_REFUSED');
  assert.deepEqual([refused.evidence.step, refused.evidence.tool], [1, 'sf_api'], 'a refusal names its step');
  assert.equal((await plan({ tool: 'sf_open_record', args: { recordId: '001/edit' } })).code, 'BAD_ARGS');
  assert.equal((await plan({ tool: 'sf_create_record', args: { objectApiName: '../x' } })).code, 'BAD_ARGS');
  assert.equal((await plan({ tool: 'sf_screenshot', args: { path: '/tmp/a.txt' } })).code, 'BAD_ARGS');
  assert.equal((await plan({ tool: 'sf_verify_live', args: { recordId: '001x', lwcApiName: 'p', marker: ' \n ' } })).code, 'BAD_ARGS', 'a blank marker');
  assert.equal((await plan({ tool: 'sf_verify_live', args: { recordId: '001x', lwcApiName: 'p', marker: ' V21 ' } })).evidence.code, 'NO_SESSION', 'control: a marker with a word starts');
  assert.equal((await plan({ tool: 'sf_api', args: { path: '/ui-api/records/{{step0.recordId}}' } })).evidence.code, 'NO_SESSION', 'control: the route starts');
  assert.equal((await plan({ tool: 'sf_api', args: { path: '{{step0.url}}' } })).evidence.code, 'NO_SESSION', 'a value only a run can fill is left to the step');
});

test('no tool takes an HTTP method or a body, and only the replay writes through the API', { timeout: 30_000 }, async () => {
  const { tools: listed } = await client.listTools();
  assert.equal(listed.length, tools.length);
  assert.deepEqual(listed.filter((t) => ['method', 'body'].some((k) => k in (t.inputSchema.properties || {}))).map((t) => t.name), []);
  const writers = fs.readdirSync(path.join(REPO, 'src')).filter((f) => f.endsWith('.js') && /\bmethod\s*:\s*['"`]?(POST|PATCH|PUT|DELETE)\b/i.test(fs.readFileSync(path.join(REPO, 'src', f), 'utf8')));
  assert.deepEqual(writers.sort(), ['cascade-log.js', 'replay.js', 'session.js'], 'replay seeds its own records; session reads SecuritySettings over SOAP; cascade-log (verify --cascade, CLI only) sends a check-only validate over SOAP');
});

test('a tool that takes file paths runs behind the guard', { timeout: 30_000 }, async () => {
  const { tools: listed } = await client.listTools();
  const matcher = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').match(/matcher: "([^"]*)"/)[1].split('|');
  const takesFiles = listed.filter((t) => Object.keys(t.inputSchema.properties || {}).some((k) => /path|file/i.test(k))).map((t) => t.name).sort();
  // sf_api's path is an API path, and sf_screenshot writes a file with a checked path.
  const known = ['sf_api', 'sf_screenshot'];
  assert.deepEqual(takesFiles.filter((t) => !known.includes(t) && !matcher.includes(`mcp__sf-tester__${t}`)), []);
  for (const t of ['sf_upload_file', 'sf_run_route', 'sf_save_route', 'sf_start']) assert.ok(matcher.includes(`mcp__sf-tester__${t}`), t);
});

// A ticket's routes live in its task folder: the caller briefs a Catalogue: line and the tester starts with it.
test('the agent passes a brief\'s Catalogue line to sf_start', () => {
  const text = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8');
  assert.match(text.match(/^description:(.*)$/m)[1], /add the line `Catalogue: <absolute path>`.*passes it to `sf_start`/);
  const agent = text.replace(/\s+/g, ' ');
  assert.match(agent, /Pass it as `catalogue` on every `sf_start` of the run, a new id included, and make that `sf_start` before `sf_combinations`/);
  assert.match(agent, /Then `sf_start` with the org alias, the `app`, `session: "new"` and the brief's `Catalogue:` path as `catalogue`/);
});

// A PASS with no typed check saves no route (NO_CHECK), so the agent text asks for one and a redo on weak: true.
test('the agent asks a PASS for one typed check', () => {
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(agent, /A PASS needs one typed check after its page opens: read a saved value back with `sf_api` and `expect`, a shown text with `sf_wait`, a record field with `sf_assert_field`, a size with `sf_measure` and `expect`/);
  assert.match(agent, /`sf_lwc_read`, `sf_toasts`, `sf_modal`, `sf_form_model` and a screenshot are evidence, not a check/);
  assert.match(agent, /On `weak: true`, `start` the scenario again in the same session, run all its steps again with the check added and `end` it again before you report it/);
  assert.doesNotMatch(agent, /report that pass as weak/);
});

// sf_start and sf_login_as empty the session's steps (src/server.js), so a scenario open across one saves no route.
test('the agent ends a scenario before sf_start or sf_login_as', () => {
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(agent, /`end` the scenario before `sf_start` or `sf_login_as`, since both clear its steps/);
});

// Every literal no('X') reason end gives is named in sf_scenario's description; a no(code) from an error is not scanned.
test('sf_scenario names every route reason end can give', { timeout: 30_000 }, async () => {
  const { tools: listed } = await client.listTools();
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/server.js'), 'utf8');
  const reasons = [...new Set([...src.matchAll(/\bno\('([A-Z_]+)'/g)].map((m) => m[1]))];
  assert.ok(reasons.length >= 6, `read ${reasons.length} reasons`); // control: the scan found them
  assert.deepEqual(reasons.filter((r) => !listed.find((t) => t.name === 'sf_scenario').description.includes(r)), []);
});

test('the route tools\' descriptions carry the validity and persona rules', { timeout: 30_000 }, async () => {
  const { tools: listed } = await client.listTools();
  const said = (name) => listed.find((t) => t.name === name).description;
  assert.match(said('sf_combinations'), /validity/);
  assert.match(said('sf_save_route'), /persona route given promote is saved as a candidate/);
  assert.match(listed.find((t) => t.name === 'sf_save_route').inputSchema.properties.promote.description, /never for a persona route/);
  assert.match(said('sf_run_route'), /unread/);
  assert.match(said('sf_run_route'), /An sf_verify_checks step leaves out org/);
  assert.match(said('sf_run_route'), /VERIFY_NOT_RUN for not run or nothing checked/);
  assert.match(said('sf_run_route'), /counts against the session's budget as a direct call does/);
  assert.match(said('sf_start'), /a route is one call, plus one for each sf_verify_checks step/);
  assert.match(said('sf_start'), /keeps the access check that leads saved routes \(the last green whole-file sf_verify_checks\) only when it restarts a live browser; a start on another org drops both: after a start that was not a live restart, run sf_verify_checks again/);
  assert.match(said('sf_verify_checks'), /takes no since \(a call with since is not captured\)/);
  assert.match(said('sf_verify_checks'), /a grants check for a persona with no permission set runs only when the field or custom permission it names and covers changed/);
  assert.match(said('sf_scenario'), /a green verdict and no since is kept where it ran/);
  assert.match(said('sf_scenario'), /the session's last such call on its own org, outside a scenario and with no only, before the plan too, leads every route end saves until sf_end, or an sf_start that is not a restart of the live session on the same org, unless the route holds the same call/);
  assert.match(said('sf_run_route'), /takes an absolute checksFile or project and meets the call's own argument rules \(BAD_ARGS before any step otherwise/);
  assert.match(said('sf_combinations'), /An sf_verify_checks step's checksFile or project, stored relative to the catalogue's folder, comes absolute/);
  assert.match(said('sf_scenario'), /an sf_verify_checks call with a green verdict and no since is kept where it ran, before the page opens too \(there, a call repeated with the same arguments once, the last\)/);
  assert.match(said('sf_save_route'), /An sf_verify_checks step leaves out org/);
  assert.match(said('sf_save_route'), /its checksFile or project, an absolute path, is stored relative to the catalogue's folder/);
  assert.match(said('sf_verify_checks'), /a verdict other than green fails the step; called by itself, it returns the verdict/);
  // The non-admin alias is one of the "not run" causes (verify.js returns 2 on NOT_ADMIN_ALIAS).
  assert.match(said('sf_verify_checks'), /or not run: [^)]*an org alias whose user lacks View All Data \(problem NOT_ADMIN_ALIAS naming that user/);
  assert.match(said('sf_run_route'), /only when a login names one, or the persona read is the one the route's own validity names/);
});

// The agent and the tool both route a pure access requirement to grants and a save to runAs, and say what a grants green proves.
test('a pure access requirement goes to grants and a save to runAs', { timeout: 30_000 }, async () => {
  const { tools: listed } = await client.listTools();
  const said = listed.find((t) => t.name === 'sf_verify_checks').description;
  assert.match(said, /grants \{ object, field\?, expect: \{ read\?, create\?, edit\?, delete\? \}.*or permission .* with expect: \{ held \} \}/);
  assert.match(said, /only asks whether the persona can read, create, edit or delete an object or field, or holds a permission, is a grants check; one about what a save, a call or a flow does is a record, apex or flow check, run under runAs/);
  assert.match(said, /a grants green proves the grant, not that a save succeeds/);
  // A session-based source grants only in a session that activates it: both kinds say so, the agent too.
  assert.match(said, /an expected yes only a session-based set or group gives \(hasActivationRequired\) is NEEDS BROWSER: it holds only in a session that activates it, a test has no session, so a runAs no on an expected yes for a persona naming one goes there too, and sf_login_as runs no login flow, so a no read in its session is not a FAIL/);
  // Object and field grants run under runAs: no computed split, and controls is a BAD_CHECK.
  assert.match(said, /an object or field check runs as Apex under runAs in the record validate .*\(controls is a BAD_CHECK\)/);
  assert.doesNotMatch(said, /UserFieldAccess|declared and computed split/);
  assert.match(said, /and so is an expected true answer for a user who holds a session-based set or group: read \/ui-api\/records\/<id> with sf_api as=user before the page; a false stays final/);
  assert.match(fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' '), /An expected true answer for a user who holds a session-based set or group is NEEDS BROWSER too, as is an expected `grants` yes that only such a source gives: it holds only in a session that activates it, and `sf_login_as` runs no login flow, so its session may not activate the set: a "no" read as the user there is not a FAIL/);
  assert.match(fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' '), /a `runAs` no on an expected `grants` yes, for a persona that names a session-based set, is NEEDS BROWSER for the same reason, and the line names the set\. Never give `controls` on a `grants` check/);
  assert.doesNotMatch(fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8'), /declared yes, computed no|no persona control/);
  assert.match(fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' '), /Modify All \(the rest\): read `\/ui-api\/records\/<id>\?layoutTypes=Full&modes=View` with `sf_api` `as=user` after `sf_login_as` as that user \(a 403 is no access\), and open the record page only if that read cannot answer/);
  assert.match(said, /recordAccess \{ object, match: \{ field: value \} finding exactly one record, expect: \{ read\?, edit\?, delete\?, transfer\?, share\? \}, timeoutMs\?/);
  assert.match(said, /A requirement about one record \(can she see this Case, can he edit an Opportunity he does not own\) is a recordAccess check, read from UserRecordAccess for a real user with exactly the persona's profile and sets; it folds in object permissions, not restriction rules, so a true answer on an object with an active one \(or when the rules cannot be read\) is NEEDS BROWSER/);
  assert.match(said, /Each PASS or FAIL line ends \[verified\] when the platform answered .* or \[predicted\] when a branch file or metadata worked it out .*; report a \[predicted\] PASS as predicted, never as verified/);
  // The budget counts every call (charge in src/server.js), so no description may say a validate is why.
  assert.match(said, /a session's budget counts every call, one whose checks run no validate too/);
  assert.doesNotMatch(listed.find((t) => t.name === 'sf_start').description, /sf_verify_checks, which runs a validate/);
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(agent, /holds a custom or user permission, is a `grants` check \(on an object or field it runs as Apex under `runAs` in the check-only validate; on a permission it reads the org\); what a save, an Apex call or a flow does is a `record`, `apex` or `flow` check, run under `runAs`/);
  assert.match(agent, /A `grants` PASS proves the grant, not that a save succeeds/);
  assert.match(agent.replace(/\s+/g, ' '), /A requirement about one record \("can she see this Case", "can he edit an Opportunity he does not own"\) is a `recordAccess` check, read for a real user with exactly the persona's profile and sets; `UserRecordAccess` does not see restriction rules, so a true answer on an object with an active one is NEEDS BROWSER unless the user holds View All/);
  assert.match(agent, /Each `PASS` or `FAIL` line ends `\[verified\]` \(the org or `runAs` answered\) or `\[predicted\]` .*; report a `\[predicted\]` PASS as predicted, never as verified/);
});

// The agent reads each named user's readiness before the browser, and a gap ends the run with a setup list, not BLOCKED.
test('the agent runs sf_preflight before sf_start and stops on a missing item with the setup list', () => {
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  const step0 = agent.slice(agent.indexOf('0. Access first'), agent.indexOf('1. Read `sf_combinations`'));
  assert.ok(step0.indexOf('call `sf_preflight` before `sf_start`') > -1 && step0.indexOf('`sf_preflight`') < step0.indexOf('Then `sf_start` (step 1)'), step0.slice(0, 300));
  assert.match(step0, /On any `missing` item, open no browser and end the run with the setup list \(Report\); it is not BLOCKED\. An `unknown` item does not stop the run/);
  assert.match(step0, /only what every user in the call is expected to reach/);
  assert.match(step0, /When `sf_preflight` itself fails, report its error, say the preflight did not run and why, and go on to `sf_start`, as for `unknown`/);
  assert.match(step0, /When two calls' app items carry different `app` values, treat that as an `AMBIGUOUS` from each, listing them, as one call with every user would answer\. On `AMBIGUOUS`, call/);
  assert.match(step0, /On `AMBIGUOUS`, call `sf_preflight` once more with the developer name it lists \(`ns__Name` when packaged\) whose part after any `ns__` is the `<Api>` of the `applications\/<Api>\.app-meta\.xml` in the project this step picks \(below, by its order\) that has the quoted label; with none or several there, treat it as a failed preflight and go on to `sf_start`\./);
  assert.match(step0, /When `sf_preflight` returned an app item and you did not treat it as failed, after that retry or not, pass that item's `app` \(the developer name\) as the `app` to `sf_start` and every `sf_login_as`, with the quoted label as `appLabel`, else the quoted label as `app`; either way a saved route carries the quoted label \(step 1\)\./);
  assert.match(step0, /Any `AMBIGUOUS` from `sf_start` or `sf_login_as` on the app ends BLOCKED naming the developer names it lists and asking which app\./);
  // The alias owner may lack the persona's app: sf_start drops it, sf_login_as keeps it.
  assert.match(step0, /When `sf_start` answers `APP_UNAVAILABLE` on the developer name from `sf_preflight`, call `sf_start` again with no `app` and pass the name, with the quoted label as `appLabel`, to every `sf_login_as` only \(a later `sf_start` goes without it too\), since no requirement runs as the alias owner\./);
  assert.match(agent, /When you end BLOCKED \(no app, no users, an app label `sf_start` or `sf_login_as` finds `AMBIGUOUS`,/);
  assert.match(agent, /make the very last line `SETUP NEEDED: <the setup lines, joined with "; ">`/);
});

// 0 access steps in 82 client runs: testers skipped with "no check file or project path" while the brief gave a repo path.
test('agent step 0 takes the brief repo path as the project and skips only on production or when told', () => {
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(agent, /With none, write `checks` yourself: for every persona the brief names, a `grants` check for each requirement about an object, field or permission, and a `recordAccess` check for each requirement about one record/);
  // The project is picked in a fixed order, a tie of several with none at a root ends BLOCKED, and the report names it.
  // A repo path in the brief is the caller's choice: the start folder is never a fall back, yet a repo path that is the
  // start folder still picks its own project.
  // A repo path given in the answer to the BLOCKED replaces the brief's, so a subfolder answer is not BLOCKED again.
  assert.match(agent, /with a repo path in the answer to the BLOCKED below, else one in the brief, the one at its root, else the only one Glob finds under it, and never fall back to the folder you were started in \(when it is the repo path, its project is the repo path's\); with none in either, the one at the root of the folder you were started in, else the only one Glob finds under that folder\. Glob outside `node_modules`/);
  assert.doesNotMatch(agent, /the one at the root of the repo path the brief gives, else the one at the root of the folder you were started in/);
  assert.doesNotMatch(agent, /never one in the folder you were started in/);
  assert.match(agent, /Say in the report which project you used/);
  assert.match(agent, /When that order picks none \(none found, or several and none at a root, whose folders the report then lists above the BLOCKED line, so the answer can be the folder that holds the one to use\), open nothing and end BLOCKED/);
  assert.match(agent, /Then the app tested in, as `sf_start` returned it, the project the access check ran in \(the `project` or `checksFile` path you passed\)/);
  assert.match(agent, /A missing check file is never a reason to skip this step/);
  assert.match(agent, /name a custom object bare \(`Object__c`\) or with its prefix \(`<ns>__Object__c`\): both find it/);
  // Record and flow checks' generated Apex looks the object up by its name as written, not through describeOf.
  assert.match(agent, /both find it, except in a `record` check or a `flow` check's `object`, which verify does not resolve: their Apex looks the object up by the name as written, not measured in a namespaced org/);
  assert.match(agent, /Skip this step only on a production org, when the brief says to, or when resumed with `no repo: skip the access check` \(below\), and say in the report that access was not checked first and why/);
  assert.match(agent, /end BLOCKED: `BLOCKED: no Salesforce project for the access check\. What is the repo path\?`/);
  assert.doesNotMatch(agent, /With no project to find, skip this step/);
  // A ruled componentVisible target with no hidden case is a run ERROR, not a BAD_CHECK, and names its own fix.
  assert.match(agent, /A `BAD_CHECK` problem names what to fix: fix the check and call again, as for an ERROR that asks for a case \(`add a case where it does not show`\) on a check you wrote/);
  // The caller's contract (the description) and the BLOCKED list name this stop too.
  assert.match(fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').match(/^description: .*$/m)[0], /checks access first in the Salesforce project under a repo path the brief gives, never in another, or with no repo path in the one it starts in, and ends `BLOCKED: no Salesforce project for the access check\. What is the repo path\?` when it cannot pick one, and names the project it used in its report/);
  assert.match(agent, /When you end BLOCKED \([^)]*no Salesforce project for the access check[^)]*\)/);
  // The same BLOCKED line offers a no-repo answer, and a tester resumed with it skips step 0 and says so.
  assert.match(agent, /What is the repo path\?` with ` Or answer: no repo: skip the access check\.` after it on the same line\. Resumed with `no repo: skip the access check`, skip this step and say in the report that access was not checked first because the developer gave no repo/);
  assert.match(fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').match(/^description: .*$/m)[0], /answer with the repo path and resume it, or answer `no repo: skip the access check` and it skips the access check and says so in its report/);
});

// The label lookup reads the project step 0 picks: a brief's or BLOCKED answer's repo path only, never the start folder's fixture.
test('agent looks a quoted label up in step 0 repo only', () => {
  const raw = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8');
  const agent = raw.replace(/\s+/g, ' ');
  const description = raw.match(/^description: .*$/m)[0];
  // A repo path given in the answer to step 0's BLOCKED counts as the brief's, and `no repo` leaves no project to read.
  assert.match(agent, /look up the label the source sets yourself, with Grep and Glob over the project step 0 picks by its order, from a repo path in the brief or in the answer to its BLOCKED, else from the folder you were started in, and no other folder/);
  assert.match(agent, /Only when that project does not hold it \(no project, resumed with `no repo: skip the access check`, or a standard label\), write the report so far and end BLOCKED/);
  assert.doesNotMatch(agent, /over the repo step 0 reads: with a repo path in the brief, only that repo/);
  assert.doesNotMatch(agent, /the Salesforce project you were started in, or the repo path the brief gives/);
  assert.match(description, /It looks up a quoted label the org shows under another name in the project the access check picks, from a repo path the brief gives or you answer its BLOCKED with, only there, or with neither in the repo it starts in, and ends `BLOCKED: \.\.\. What label does the source set\?` only when that project does not hold it or you answered `no repo: skip the access check`;/);
  assert.doesNotMatch(description, /in the repo path the brief gives, only there, or with none in the repo it starts in/);
  assert.doesNotMatch(description, /your folder, or a repo path the brief gives/);
});

// A page check ERRORs "name a recordType" on an object with active record types, so the text says when it is required.
test('sf_verify_checks says when a page check needs a recordType', { timeout: 30_000 }, async () => {
  const { tools: listed } = await client.listTools();
  const said = listed.find((t) => t.name === 'sf_verify_checks').description;
  assert.match(said, /pageRequired \{ object, field, recordType\? \(required when the object has active record types; without flexiPage, only when the profile's layouts are assigned by record type\), flexiPage\?/);
  // A persona that cannot open the app gets an ERROR, never a verdict.
  assert.match(said, /flexiPage\? with app \(the persona must get that page in the app; an ERROR when the persona cannot open it\), expect: \{ required \}/);
  assert.match(said, /componentVisible \{ object, flexiPage, app \(an ERROR when the persona cannot open it\), component or field, action\?, recordType\? \(required when the object has active record types\), cases/);
  // The hidden arm is required only when every placement is ruled, as visibleVerdicts checks.
  assert.match(said, /one shown, and one hidden when every placement of the target has a visibility rule \(its own, its action's or a container's\)/);
});

test('sf_screenshot writes only an absolute .png path', { timeout: 30_000 }, async () => {
  for (const p of ['/tmp/a.txt', 'a.png', '/tmp/a.png.sh']) assert.equal((await answer('sf_screenshot', { path: p })).code, 'BAD_ARGS', p);
  assert.equal((await answer('sf_screenshot', { path: '/tmp/a.png' })).code, 'NO_SESSION', 'control: a .png reaches the session check');
});

test('sf_screenshot refuses a path where a file exists, as a call and as a route step', { timeout: 30_000 }, async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sf-ui-shot-')), 'old.png');
  fs.writeFileSync(file, 'old');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true }));
  const refused = await answer('sf_screenshot', { path: file });
  assert.equal(refused.code, 'BAD_ARGS', JSON.stringify(refused));
  assert.match(refused.message, /already exists/);
  assert.match((await answer('sf_run_route', { steps: [{ tool: 'sf_screenshot', args: { path: file } }] })).message, /step 0 sf_screenshot: a file already exists/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'old', 'the old file is untouched');
  // Two steps on one new path: the second would meet the first's file mid-route, so the plan refuses it.
  const twice = [`${file}.a.png`, path.join(path.dirname(file), '.', 'x', '..', `${path.basename(file)}.a.png`).replace(`${path.sep}old`, `${path.sep}.${path.sep}old`)].map((p) => ({ tool: 'sf_screenshot', args: { path: p } }));
  assert.match((await answer('sf_run_route', { steps: twice })).message, /step 1 sf_screenshot: step 0 already writes/);
  assert.equal((await answer('sf_screenshot', { path: `${file}.png` })).code, 'NO_SESSION', 'control: a new path reaches the session check');
});

test('a look is a tool classed read or apiRead, and none of the state steps a route never drops', () => {
  for (const tool of LOOKS) assert.ok([...CLASSES.read, ...CLASSES.apiRead].includes(tool), tool);
  for (const tool of ['sf_apex', 'sf_viewport', 'sf_modal', 'sf_cancel', 'sf_set_fields']) assert.equal(LOOKS.includes(tool), false, tool);
});

// Dave, 2026-12-03: a debug log only as the last step, offered for the developer to run, never set by the tester.
// Third and fourth rulings: a BUDGET_SPENT stop carries no offer; on production the offer names a sandbox or scratch org.
test('agent offers verify --cascade only as the last step, in two cases', () => {
  const raw = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8');
  const agent = raw.replace(/\s+/g, ' ');
  assert.match(agent, /You never set, start or read a debug log yourself, and no tool of yours does\. Only after every rule above is used, offer one, in two cases only\./);
  assert.match(agent, /Case 1: a FAIL whose cause you still cannot name\./);
  assert.match(agent, /Case 2: the run repeats: the same step failed two times with the same error code \(inside `sf_run_route` the step's own code in `evidence\.code` counts, not `ROUTE_STEP_FAILED`\)\./);
  assert.match(agent, /A `BUDGET_SPENT` stop carries no offer: it is a limit of the run, and the report says what was not tested\./);
  assert.doesNotMatch(agent, /ended `BUDGET_SPENT` with a scenario that has no verdict/);
  assert.match(agent, /The same step failing two times with the same code is a repeat: the report's `Next step:` line covers it/);
  assert.doesNotMatch(agent, /A `BUDGET_SPENT` that leaves a scenario with no verdict/);
  assert.match(agent, /A run that passes, or whose every FAIL names its cause, carries no offer\./);
  assert.match(agent, /stays last: `Next step: run node path\/to\/sf-tester\/src\/cli\.js verify --cascade --org <alias> --checks <the step 0 check file, or the checks you wrote there saved to one> to see the stack of back-end actions \(the flows, triggers, validation rules and classes that ran\) as <the failed scenario's persona>\.` The developer or the user runs it; you do not\./);
  assert.match(agent, /On a production org the offer line names a sandbox or scratch org that has the same change, in place of the production alias, since `verify` does not run on production\./);
  assert.doesNotMatch(agent, /There is no offer on a production org/);
  assert.doesNotMatch(raw, /trace ?flag|DebugLevel/i);
});

// sf_start fails on an unreadable Login As policy only for an alias known to hold View All Data (server.js policy catch).
test('sf_start says which aliases start without the Login As policy', { timeout: 30_000 }, async () => {
  const { tools: listed } = await client.listTools();
  const said = listed.find((t) => t.name === 'sf_start').description;
  assert.match(said, /not known to hold View All Data \(a persona's own alias, or one whose View All Data read failed\), a failed policy read gives loginAsEnabled null/);
  assert.match(said, /On an alias known to hold View All Data a failed policy read fails the start\./);
  assert.match(fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' '), /means the policy read failed on an alias not known to hold View All Data/);
});
