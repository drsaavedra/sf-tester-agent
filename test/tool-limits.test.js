'use strict';

// What a tester's tools may reach: the limits in docs/tool-guidelines.md, checked with no org.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const fs = require('node:fs');
const api = require('../src/api');
const verify = require('../src/verify');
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

test('a drag can save through the page, so it has the class and the tools line of a click', () => {
  for (const t of ['sf_click', 'sf_drag']) assert.deepEqual([CLASSES.uiWrite.includes(t), testerTools.includes(t), NOT_A_STEP.includes(t), LOOKS.includes(t)], [true, true, false, false], t);
});

test('a route step cannot reach a tool outside the tester\'s tools line, nor a tool that records the run', () => {
  assert.deepEqual(tools.filter((t) => !testerTools.includes(t) && !NOT_A_STEP.includes(t)), []);
  assert.deepEqual([...NOT_A_STEP].sort(), ['sf_end', 'sf_fix_improvement', 'sf_improvements', 'sf_preflight', 'sf_promote_route', 'sf_record_improvement', 'sf_run_route', 'sf_save_route', 'sf_scenario', 'sf_start']);
});

// The tester copies the query as it stands, so it is one line of full names. A name it does not have loads nothing.
test('the agent gives one query to copy for its first tools, without the ones that run or save a route', () => {
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8');
  const [, before, query, after] = agent.match(/^If your tools are deferred, ([\s\S]*?)\n\n`select:(.*)`\n\n([\s\S]*?)Load any other tool when a step needs it/m) || [];
  assert.ok(query, 'the query stands alone on one line');
  assert.match(before, /Copy it whole/);
  const names = query.split(',');
  assert.deepEqual(names.filter((n) => !/^mcp__sf-tester__sf_\w+$/.test(n)), [], 'each name is a full name');
  const first = names.map((n) => n.replace('mcp__sf-tester__', ''));
  const added = [...after.matchAll(/`(sf_\w+)`/g)].map((m) => m[1]);
  assert.ok(added.includes('sf_measure'), `read ${added.length} names to add`); // control: the second list was found
  assert.deepEqual([...first, ...added].filter((t, i, all) => !testerTools.includes(t) || all.indexOf(t) !== i || ['sf_run_route', 'sf_save_route'].includes(t)), []);
  // Without these at hand, a run can skip its access check or its typed proof.
  assert.deepEqual(['sf_preflight', 'sf_start', 'sf_verify_checks', 'sf_scenario', 'sf_api', 'sf_wait', 'sf_assert_field', 'sf_end'].filter((t) => !first.includes(t)), []);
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
  assert.equal((await plan({ tool: 'sf_api', args: { path: '/ui-api/records/{{step0.recordId}}' } })).evidence.code, 'NO_SESSION', 'control: the route starts');
  assert.equal((await plan({ tool: 'sf_api', args: { path: '{{step0.url}}' } })).evidence.code, 'NO_SESSION', 'a value only a run can fill is left to the step');
});

// A role on sf_wait was dropped without a word, so a wait for a heading passed on any text (2026-12-30).
test('a tool refuses an argument that it does not have, and names it', { timeout: 30_000 }, async () => {
  const ask = async (args) => (await client.callTool({ name: 'sf_wait', arguments: args })).content[0].text;
  assert.match(await ask({ text: 'x', role: 'heading' }), /Unrecognized key: "role"/);
  assert.match(await ask({ text: 'x' }), /^\{"code":"NO_SESSION"/, 'control: the same call without it reaches the tool');
  assert.match(await ask({ any: [{ text: 'x', stays: true }] }), /Unrecognized key: "stays"/, 'inside a condition of any too');
  assert.match(await ask({ any: [{ text: 'x', exact: true }] }), /^\{"code":"NO_SESSION"/, 'control: one that a condition has');
  const { tools: listed } = await client.listTools();
  assert.deepEqual(listed.filter((x) => x.inputSchema.additionalProperties !== false).map((x) => x.name), []);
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

// Access is not the page, so only a requirement about the API itself may end at its checks, and only where they prove it.
test('the agent ends only a requirement about the user\'s own API call at its checks, and makes the call where they do not answer', () => {
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(agent, /A requirement about the user's own API call \(what the API gives or refuses that user, no page named\) gets no scenario and no page, also with the verdict `nothing checked`: its checks' lines are its row, with the access of each persona it leaves out, read with `sf_object_context`\./);
  assert.match(agent, /A `\[verified\]` line settles it, PASS or FAIL, also from a check you wrote, but neither a held grant nor a `recordAccess` yes settles a save, which a rule or a trigger can still refuse: use a `record` check\. A missing grant does settle it: the API refuses\./);
  assert.match(agent, /With a `\[predicted\]`, `NEEDS BROWSER` or `ERROR` line, or none, make the call as that user \(`sf_login_as`, then `sf_api` `as=user`\) when that tool can: it only reads, and only `\/ui-api`\. Its answer is the result, in place of a predicted one, but a refusal is "not answered", never a FAIL, when the line names a session-based source\. When it cannot, a predicted PASS or FAIL stays the result, with the word predicted, and anything else is "not answered"\./);
  assert.match(agent, /Every other requirement runs in the browser as below, also with a `PASS` or the verdict `nothing checked` or `not run`: access is not the page\./);
  assert.match(agent, /5\. Turn each requirement that runs in the browser into scenarios before the first step/);
});

// verify's user lookup leaves out an assignment that expired, so a persona with that set matches no user.
test('the agent reads a persona from active assignments only', () => {
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(agent, /of `PermissionSetAssignment` for `PermissionSet\.Name`, `PermissionSetGroupId` where `IsActive = true AND PermissionSet\.IsOwnedByProfile = false`/);
});

// The extra scenario carries no requirement: with one, the access lines of its user would fail it (accessOf in src/checks.js).
test('the agent also runs a requirement that names users as the least-access user it leaves out, and a block there is no FAIL', () => {
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(agent, /Expect a persona to be blocked only when the brief or its prototype says so, or in an extra scenario \(How to work, step 5\)\. A requirement that names no persona runs as every persona the brief names\./);
  const step5 = agent.slice(agent.indexOf('5. Turn each requirement'), agent.indexOf('6. A colour'));
  assert.match(step5, /When a requirement that runs in the browser lets the users it names see or do something, plan one extra scenario: its steps as another user the brief names and you can log in as \(one no requirement covers, or one only another requirement does\), the one with the least access to the objects, fields and app it touches \(equal, or not read: the first the brief names\), never the alias owner or an admin\./);
  // Equal access runs too: it shows a change that gives access to too many, or a gate that the access read cannot see.
  assert.doesNotMatch(step5, /less access than/);
  assert.match(step5, /Take the access from step 0, else from `sf_object_context`\./);
  assert.match(step5, /It is `negative`, with `technique: "access"`, a title that starts `Extra:` and no `requirement`, so that user's access lines do not fail it\./);
  assert.match(step5, /Run the extras last, one user after the other, so that a spent budget cuts them first\./);
  assert.match(step5, /A step that writes runs on a record the run made for it, in the state the requirement starts from; when none may be made, leave the extra out and say so\./);
  assert.match(step5, /A block carries neither from an extra to another scenario nor the other way\./);
  assert.match(step5, /Make no record that no scenario of the brief and no extra one needs, and none when the brief says not to create records/);
  // A hidden button gives NOT_FOUND with no word on access, so what a user of the requirement got is the proof of the gate.
  assert.match(step5, /Judge an extra by this alone, here and in steps 0, 2 and 7: - Blocked: PASS\. The app is not open to them \(`start` the extra, then `end` it in a second call\), an error or a read of their access says that access is missing, or a control, tab or component is not there for them that a user of the requirement got on the same page and record in this run\./);
  assert.match(step5, /The row says what blocks them: the gate when you can read it, the record's owner when it is sharing\. Not in what to fix, and no rerun on `weak: true`, even when `stillOpen` asks\./);
  assert.match(step5, /- Nothing blocked them: PASS, on a line of its own in the report; FAIL when the requirement says that only its users may\./);
  assert.match(step5, /- A wrong value, or an error or a page that fails for another cause: FAIL\./);
  assert.match(step5, /- Nobody left to log in as: not tested, with the setup line\./);
  // The rule that a step which cannot run is a FAIL, the preflight stop and production each leave it room.
  assert.match(step5, /FAILs that scenario \(an extra one: as above\) with that cause, whatever its source/);
  assert.match(agent, /report the code and its evidence as the finding \(in an extra scenario, step 5 says what it is\)\./);
  assert.match(agent, /A persona the brief or its prototype \(Read its source\) expects to be blocked from one of them, or whom no requirement about it covers, goes in a call without it, and your check for one expected to be blocked expects that\./);
  assert.match(agent, /it is not BLOCKED\. But nothing about a user no requirement covers ends the run, an `AMBIGUOUS` app included: list what they lack in the report, with its setup line, also when no extra runs as them\./);
  assert.match(agent, /`APP_UNAVAILABLE` there means that persona cannot open the app, a finding for the requirement \(an extra scenario: step 5\);/);
  assert.match(agent, /Add no checks of your own and no extra scenario from step 5\./);
  // The caller reads only the description: it must not take an extra row's missing access for a FAIL or a gap to set up.
  assert.match(agent, /for the developer to fix and rerun, except missing access in an `Extra:` row, which runs a requirement as a user it does not name\./);
  assert.match(agent, /on a gap, except one of a user no requirement covers, ends with a `SETUP NEEDED:` list instead of a run\./);
  assert.match(agent, /with the app missing it tests in the one app every user a requirement covers can open, or ends BLOCKED listing the ones each user a requirement covers can open\./);
  assert.match(agent, /for each persona a requirement covers `sf_login_as` then `sf_whoami`\. When exactly one app is open to all of those, test in it, and say in the report that you chose it and why; otherwise end BLOCKED with the candidates, saying which each persona a requirement covers can open\./);
  assert.match(agent, /What `sf_preflight` finds missing before the browser opens \(How to work, step 0\) ends the run with the setup list instead, except for a user no requirement covers\./);
});

// A second copy of the rule drifts from the first, and a tester follows the copy it read last: the other steps point to step 5.
test('the agent says how to judge an extra scenario in step 5 only', () => {
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8');
  const steps = agent.slice(agent.indexOf('## How to work'), agent.indexOf('## Improvements')).split(/^(?=\d\. )/m).slice(1).map((s) => s.replace(/\s+/g, ' '));
  assert.deepEqual(steps.map((s) => s[0]).join(''), '0123456789', 'each step is read');
  const holding = (text) => steps.filter((s) => s.includes(text)).map((s) => s[0]);
  assert.deepEqual(holding('Judge an extra by this alone'), ['5']);
  assert.deepEqual(holding('missing access').filter((n) => n !== '5'), []);
});

// sf_start and sf_login_as empty the session's steps (src/server.js), so a scenario open across one saves no route.
test('the agent ends a scenario before sf_start or sf_login_as', () => {
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(agent, /`end` the scenario before `sf_start` or `sf_login_as`, since both clear its steps/);
});

// Density is the user's own saved setting, so it is switched and put back inside the scenario. Held by a check, a saved route fails at another.
test('the agent tests a display density only when asked, one scenario each, and puts the user\'s own back', () => {
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(agent, /Only when the requirement, the brief or its prototype names a display density \(Comfy or Compact\), plan one scenario for each, named in the row\./);
  assert.match(agent, /`sf_whoami` gives the user's own as `density`; read again on null\. To test the other, unless it stays null or the brief says another run uses that user \(report it not tested\): /);
  assert.match(agent.match(/^--- .*? --- /)[0], / Say when another run uses the same user\. /); // the one place that tells a caller
  // In this order: a click before the page is ready opens no menu, and a density read at once is the old one.
  assert.match(agent, /: open the page, wait for it, `sf_click` `View profile` \(no menu: `end` it FAIL, `start` it again\), the density, `Refresh Now`, then `sf_wait` for that `gone: true`\./);
  // No plain look first: it would make the layout check on the same element weak, as copied.
  assert.match(agent, /In each, before any look, `sf_measure` an element with `expect: \{ path: "density", value: "Compact" \}`, again on null\. Still null: `end` FAIL, reason `not tested: \.\.\.`\./);
  // Eleven calls: the page, its wait and a menu that did not open, those three again, the density, Refresh Now, its wait, a reading, end.
  assert.match(agent, /Put the user's own back the same way before `end`, also on a FAIL or early stop, with 11 calls left; no menu then: open the page, wait, click once more, never `end`\. Not back: report the user and their own density\./);
});

// The tools check accessibility only when told to, so the agent holds when to ask, which key acts on what, and that "cannot tell" is no pass.
test('the agent checks accessibility only when asked, and reports what cannot be told as not measured', () => {
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(agent, /Only when the requirement, the brief or its prototype asks for accessibility \(keyboard, focus, screen reader, contrast\), check the part it asks for\./);
  assert.match(agent, /`sf_press` `Tab` with `to`, and `focusShows: true` when the focus must show; then, with no `to`, `Enter` on a button or link, `Space` on a checkbox or toggle, and a check of what that did \(`sf_wait`, or `elements\.0\.control\.checked`\)\./);
  // Tab reaches one tab of a set only, and the picture without the focus can set off a page that acts on blur.
  // A sign of focus more than 8 px away, or drawn late, is not in the pictures.
  assert.match(agent, /On `FOCUS_NOT_SHOWN`, look at it with `sf_screenshot` before you report it: a sign far from the control is missed\./);
  assert.match(agent, /For a tab of a tab set, aim `to` at the selected tab and go on with the arrow keys\./);
  assert.match(agent, /`focusShows` takes the focus away and gives it back by script, so what a page does on blur or focus there can come from the tool\./);
  assert.match(agent, /The rest is `sf_measure` with `expect`: `elements\.0\.control\.name` for a stated name, else `elements\.0\.control\.named` true; `elements\.0\.contrast\.ok` true\./);
  assert.match(agent, /Report `CANNOT_TELL` as not measured, with its reason, never as a pass, and do not rerun for its `weak`\./);
});

// Nothing else tells a tester when to draw the prototype, what it may leave out, or that the list at the end is not a pass.
test('the agent holds the page to a prototype the brief names, and reports what no check read', () => {
  const raw = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8');
  const agent = raw.replace(/\s+/g, ' ');
  assert.match(raw.match(/^description: .*$/m)[0], /add the line `Prototype: <absolute path>` to its `\.html` file \(save an artifact link to a file first\)/);
  assert.match(agent, /a `Prototype: <path>` line: the absolute path of an `\.html` file that draws the screen\. What it draws is a requirement/);
  assert.match(agent, /`sf_prototype` when it has a `Prototype:` line/);
  assert.match(agent, /`read` it with `sf_prototype` after `sf_start` and before the plan \(step 5\): `press` for a state behind a click, `root` for one drawn beside others\./);
  assert.match(agent, /In each, bring the page to that state, wait for it \(`sf_wait`\), then `compare`; for a component opened with `sf_go`, give no place\./);
  // An ignore is the way to hide a fault, so its use is bounded, and a control a user must not see still gets a check.
  assert.match(agent, /Leave out notes and sample data with `root` or `ignore`, each `ignore` with its reason, never because an element differs\./);
  assert.match(agent, /What the brief or a note says a user does not see is an `ignore` too, proved with `sf_wait` `gone: true`\./);
  // A tester that read the file's CSS made a check of text-align from it, which failed a good page.
  assert.match(agent, /The file's source can show which states there are, and its notes who sees what, but take no other check from it, only from `sf_prototype`: a style or a structure in it is not the page's\./);
  assert.match(agent, /a prototype's `unread`, `pictures` and `noCheck` \(`prototypes` in what `sf_end` or `closed` returns\) as not checked/);
});

// A state is tested because the design draws it: one left out is reported, and one nobody draws is not added.
test('the agent plans a scenario for each state the design draws, and no other', () => {
  const raw = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8');
  const agent = raw.replace(/\s+/g, ' ');
  const five = agent.match(/ 5\. Turn each requirement .*? 6\. A colour/)[0];
  // Positive, so that a failed compare overrules a PASS: an error state reads as a negative, which keeps its result.
  assert.match(five, /Plan one `positive` scenario for each state that the requirement, the brief or its prototype draws or names \(empty, loading, error, long text, many rows, what a user with less access sees\) and each user it is for, with that state as its `technique`/);
  // The ban is on state scenarios: the checks that try to break the change still run.
  assert.match(five, /, and no state scenario for one nobody draws\./);
  assert.match(five, /Then, drawn or not, try to break the change:/);
  assert.match(five, /In the rule on records below, each is a scenario of the brief; for many rows with no number given, use a list already there; with none there, not tested\./);
  // What the tester cannot cause is no fault of the page; a state the page should come to and does not is one.
  assert.match(five, /A state you have no means to cause \(a server error\) stays out of the plan; one already started ends FAIL with a reason that starts `not tested:`\./);
  assert.match(five, /Report each drawn state you did not run or could not cause as not tested, with why, not under what to fix\./);
  assert.match(five, /One that does not show after you did what leads to it is a FAIL, bar a short one \(step 6\)\./);
  // The states of a screen share a requirement, so the server tells their routes apart by title.
  assert.match(five, /Its route is found by its title: keep that simple and the same from run to run \(requirement, state, and the user by role as the brief names it, never a username\)\./);
  assert.match(agent, /Expect a persona to be blocked only when the brief or its prototype says so, or in an extra scenario/);
  assert.match(agent, /A persona the brief or its prototype \(Read its source\) expects to be blocked from one of them, or whom no requirement about it covers, goes in a call without it, and your check for one expected to be blocked expects that\./);
  // A drawing of a part leaves controls out, "New" is found in "New Case", and a text wait never sees an icon.
  assert.match(agent, /Prove the same way, with `exact` and in the place you `compare`, each control that the normal state draws and this one does not, only inside the area both drawings cover; report the others as not checked\./);
  assert.match(agent, /A control with no drawn text \(an icon\) takes `sf_measure` in place of `sf_wait`, by role and its `label` in `read`: `selector: 'role=button\[name="Delete"\]'`, `expect` `rendered` 0\./);
  // A wrong name, a role that only Chrome has and an aria-hidden area all count 0 as well, so the selector proves itself first.
  assert.match(agent, /The same selector must first read `rendered` 1 or more in the normal state: on 0 there, add `\[include-hidden\]` or use a CSS selector, and when none reads it there, report the control as not checked\./);
  // A spinner can be shorter than the gap of a watch, and a page load ends one: neither is a fault of the page.
  assert.match(agent, /For a state that is gone before `compare` reads it \(loading\), `end` the scenario FAIL with the reason `not tested: gone before compare`, open its page again and `start` the same title: `sf_watch` `start` with `everyMs` 50, the click, `sf_wait` for what replaces it, `sf_watch` `stop`\. The samples decide, and you report only this second run\./);
  assert.match(agent, /With no sample of it, it is a FAIL when the load took more than 1 s \(the click's `clicked` to the wait's `seen`\), else not tested; one that shows only while the page opens is not tested\./);
  assert.match(agent, /Report its other elements as not checked and, on each replay too, that the saved route does not check that state\./);
  assert.match(raw.match(/^description: .*$/m)[0], /Name each state of the design that it does not draw \(empty, error\), and what a user with less access lacks\./);
});

test('sf_scenario takes the state a design draws as a technique', { timeout: 30_000 }, async () => {
  const { tools: listed } = await client.listTools();
  const { plan } = listed.find((t) => t.name === 'sf_scenario').inputSchema.properties;
  assert.match(plan.items.properties.technique.description, /, or the state a design draws \(empty, loading, error\)$/);
});

// The title a route was saved under is what gives it back to its scenario, so each place that writes or reads one says so.
test('the tools and the agent say that a route is found by the title it was saved under', { timeout: 30_000 }, async () => {
  const { tools: listed } = await client.listTools();
  const of = (name) => listed.find((t) => t.name === name);
  assert.match(of('sf_scenario').description, /start may return routeFirst, the tested routes saved under this title, else those of its requirement not saved under another title of this run, each with its sf_run_route call/);
  assert.match(of('sf_scenario').inputSchema.properties.plan.items.properties.title.description, /^its saved route is found by it: keep it the same from run to run$/);
  assert.match(of('sf_save_route').inputSchema.properties.task.description, /^for a planned scenario, its title; else the check in user terms/);
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(agent, /save that route with `sf_save_route`, the scenario's title as its `task`, after one replay with `sf_run_route`\./);
});

// Every literal no('X') reason end gives is named in sf_scenario's description; a no(code) from an error is not scanned.
test('sf_scenario names every route reason end can give', { timeout: 30_000 }, async () => {
  const { tools: listed } = await client.listTools();
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/server.js'), 'utf8');
  const reasons = [...new Set([...src.matchAll(/\bno\('([A-Z_]+)'/g)].map((m) => m[1]))];
  assert.ok(reasons.length >= 6, `read ${reasons.length} reasons`); // control: the scan found them
  assert.deepEqual(reasons.filter((r) => !listed.find((t) => t.name === 'sf_scenario').description.includes(r)), []);
});

// The one list of the steps that may come before a scenario's page is in sf_scenario's text, from the code's own list.
test('sf_scenario names every step that may come before the page, and the agent does not repeat them', { timeout: 30_000 }, async () => {
  const { tools: listed } = await client.listTools();
  const may = listed.find((t) => t.name === 'sf_scenario').description.match(/NO_ENTRY, no step opened the page, or another step came before the one that did \(only (.*?) may\)/)[1].match(/sf_\w+/g);
  assert.deepEqual([...may].sort(), [...LOOKS, 'sf_verify_checks'].sort());
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').match(/^---\n[\s\S]*?\n---\n([\s\S]*)$/)[1].replace(/\s+/g, ' ');
  assert.doesNotMatch(agent, /NO_ENTRY/);
  // The tools to load first hold three of them; a sentence that names more is the list again.
  const named = agent.split(/[.;:] /).map((x) => LOOKS.filter((l) => x.includes(l)).length);
  assert.ok(named.length > 100, `read ${named.length} sentences`); // control: the prose was found
  assert.ok(Math.max(...named) <= 3, `one sentence names ${Math.max(...named)} of the looks`);
});

// The docs say that each row is the start of the tool's own description, so a changed text leaves no row stale.
test('each row of the tool table in docs/reference.md is the start of that tool\'s description', { timeout: 30_000 }, async () => {
  const { tools: listed } = await client.listTools();
  const rows = [...fs.readFileSync(path.join(REPO, 'docs', 'reference.md'), 'utf8').matchAll(/^\| `(sf_\w+)` \| `\w+` \| (.*) \|$/gm)];
  assert.deepEqual(rows.map((m) => m[1]).sort(), [...tools].sort());
  const flat = (x) => x.replace(/\s+/g, ' ').trim();
  // A row ends in " ..." where it cuts the text, else at the end of a sentence.
  const agrees = ([, name, row]) => { const said = flat(listed.find((t) => t.name === name).description); return row.endsWith(' ...') ? said.startsWith(row.slice(0, -4)) : /[.!?]$/.test(row) && `${said} `.startsWith(`${row} `); };
  assert.deepEqual(rows.filter((m) => !agrees(m)).map((m) => m[1]), []);
});

test('the route tools\' descriptions carry the validity and persona rules', { timeout: 30_000 }, async () => {
  const { tools: listed } = await client.listTools();
  const said = (name) => listed.find((t) => t.name === name).description;
  assert.match(said('sf_combinations'), /validity/);
  assert.match(said('sf_save_route'), /With promote it joins the tested routes that replays and CI run, except that a persona route, a route with replaces, one that switches the display density, and any route while SF_TESTER_PROMOTE is set to something other than auto stay candidates for a person to promote/);
  assert.match(listed.find((t) => t.name === 'sf_save_route').inputSchema.properties.promote.description, /never for a persona route/);
  assert.match(said('sf_run_route'), /unread/);
  assert.match(said('sf_run_route'), /An sf_verify_checks step leaves out org/);
  assert.match(said('sf_run_route'), /VERIFY_NOT_RUN for not run or nothing checked/);
  assert.match(listed.find((t) => t.name === 'sf_start').inputSchema.properties.budget.description, /sf_verify_checks is counted, and a route is one call, plus one for each sf_verify_checks step/);
  assert.match(said('sf_start'), /A restart on the same org keeps the open scenario, and the headed, budget, saveRoutes, explain and catalogue it leaves out, but not app: give that again\. Only a restart of a live browser also keeps the access check that leads saved routes, the last green whole-file sf_verify_checks\. On another org a restart keeps only headed and budget/);
  assert.match(fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' '), /A start that was not a restart of a live session drops the kept access check: run `sf_verify_checks` again, without `since`, before the next scenario/);
  assert.match(said('sf_run_route'), /An sf_verify_checks step leaves out org and since/);
  assert.match(listed.find((t) => t.name === 'sf_verify_checks').inputSchema.properties.since.description, /An object grants check of a persona with no permission set covers profiles\/P\. A check that covers a changed profile, restriction rule or, for grants, muting set is an ERROR until it is deployed/);
  // The agent makes that call after any verdict: a check that since did not select is in no line.
  assert.match(fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' '), /Two kinds of check `since` can leave out, so with either one make that second call after any verdict: a check that does not cover the changed profile of its persona \(when it fails in the second call, that is inside the change\), and an object `grants` check of a persona with no permission set \(it covers only `profiles\/<name>`, so `since` runs it only when that profile changed\)/);
  assert.match(said('sf_scenario'), /A green sf_verify_checks with no since is kept where it ran/);
  assert.match(said('sf_scenario'), /the session's last one outside a scenario, with no only, leads each route until the session closes or a start that is not a live restart/);
  assert.match(said('sf_run_route'), /Every step is checked before any runs\..*An sf_verify_checks step leaves out org and since, takes an absolute checksFile or project/s);
  assert.match(said('sf_combinations'), /An sf_verify_checks step's checksFile or project, stored relative to the catalogue's folder, comes absolute/);
  assert.match(said('sf_scenario'), /weak: true on a PASS means that no check proves it/);
  assert.match(said('sf_scenario'), /literals lists one that could not be swapped, and unread says that a Name could not be read\. Either keeps the route a candidate, as do a persona, a remap and an SF_TESTER_PROMOTE that is not auto\. So does a doubt that note names: an edit saved to a record that no sf_create_record of the route made, or a switch of the display density, or an sf_wait met by an error toast, or given several conditions and met by no success toast, or an sf_wait with stays that passed only after a TEXT_LEFT, or an sf_save that was blocked, in conflict or unchanged/);
  assert.match(said('sf_verify_checks'), /or no cases for a flow in the project that verify hands off \(screen, scheduled, platform event, update or delete only, or with a scheduled or asynchronous path or a Wait\)/);
  assert.match(said('sf_save_route'), /An sf_verify_checks step leaves out org/);
  assert.match(said('sf_run_route'), /fails the route on any verdict but green/);
  assert.match(said('sf_verify_checks'), /green: at least one PASS, and no FAIL, ERROR or UNCOVERED; a NEEDS BROWSER, NOT RUN or not checkable yet: line in a green is still unanswered\. nothing checked \(no check passed or failed\) and not run \(the checks could not start, and problems says why\) are no pass\./);
  // A non-admin alias is a "not run" (verify.js returns 2 on NOT_ADMIN_ALIAS): the problem names the user and the fix.
  assert.match(verify.notAdmin({ viewAllData: false, username: 'p@x.y' }, 'org'), /org connects as p@x\.y, who lacks View All Data: .*give an admin's alias/);
  assert.match(said('sf_run_route'), /check\.state unknown means that nothing was compared, so the route ran unchecked/);
  assert.match(said('sf_run_route'), /a failure with stale is still a failure/);
  assert.match(said('sf_run_route'), /No stale is no proof that the page is unchanged/);
  assert.match(listed.find((t) => t.name === 'sf_run_route').inputSchema.properties.onStale.description, /for the CLI replay only: a tester finds a stale route again instead/);
});

// A result that looks like a pass and is not one has no error after it, so the text is the only place that says so.
test('sf_wait and sf_save say which passes prove less than they seem to', { timeout: 30_000 }, async () => {
  const { tools: listed } = await client.listTools();
  const said = (name) => listed.find((t) => t.name === name).description;
  assert.match(said('sf_wait'), /It does not read opacity: a faded text, or one at opacity 0, counts as shown, so gone waits for it too\. When a person must see the text, also expect elements\.0\.drawnOpacity 1 with sf_measure on it, unless it is disabled or meant to be faded/);
  assert.match(said('sf_wait'), /Active is not found in Inactive, but Approved is found in Not Approved: read found, the text of the element that matched, or send exact\./);
  assert.match(fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' '), /is proved with `sf_wait` on that text, with `exact` for a status or a picklist value\./);
  assert.match(said('sf_wait'), /coverUnchecked: true on a pass means that not every copy's cover was read in time/);
  assert.match(said('sf_wait'), /For one that was not there it looks until 3 s after it began, as a late card or message can still come; cutShort: true means that timeoutMs ended that look, so the check is weak/);
  assert.match(said('sf_wait'), /neverSeen: true on a gone pass means that this session never read it: .* and no part of this page shows it now\. .* neverSeenSince, in its place in a long session, means not since that time/);
  assert.match(said('sf_scenario'), /compared since start, each with its user and viewport, with the neverSeen, neverSeenSince, coverUnchecked, inBox or maybeUnsaved of an sf_wait\. .* or only by a box whose value is possibly not saved, or because timeoutMs cut the look of a gone sf_wait short, or because an sf_prototype gave notCompared/);
  assert.match(said('sf_prototype'), /notCompared counts elements that .* kept out, so the check is weak, and CANNOT_TELL means that all were: do what unread says, then compare again\./);
  assert.match(said('sf_wait'), /What an input or a textarea holds is text too, never a password, nor a box that this session typed in while it can still be edited: the TIMEOUT then says so, and only a gone counts what the page wrote in it since\. inBox: true means that only a box showed it\. With maybeUnsaved: true, .* and nothing better showed in 3 s, or in timeoutMs when that is shorter: it proves no save and the check is weak, so read the saved value with sf_api or sf_assert_field\./);
  assert.match(said('sf_wait'), /no page had it just before an action, a page open or a login, and no part of this page shows it now\./);
  assert.match(said('sf_save'), /With no values in the result, nothing was compared with the record: read the field back/);
});

// The tool lists each check kind by the question it answers and says what a PASS proves; the agent picks the kind from that list.
test('a pure access requirement goes to grants and a save to runAs', { timeout: 30_000 }, async () => {
  const { tools: listed } = await client.listTools();
  const said = listed.find((t) => t.name === 'sf_verify_checks').description;
  assert.match(said, /- grants, can it read, create, edit or delete an object or field, or does it hold a permission: \{ object, field\?, expect: \{ read\?, create\?, edit\?, delete\? \} \} \(a field asks read or edit\), or \{ permission, expect: \{ held \} \} \(a custom or user permission\)\n/);
  assert.match(said, /- record, does a save go through: .*\n- apex, what a call returns: .*\n- flow, what a flow does: .*\n- flowAccess, can it run a screen flow, /);
  assert.match(said, /- recordAccess, can it reach one record: \{ object, match: \{ field: value \} finding exactly one record, expect: \{ read\?, edit\?, delete\?, transfer\?, share\? \}, timeoutMs\? .*\}, read for a real user with exactly the persona's profile and sets\n/);
  assert.match(said, /a grants PASS is no proof that a save succeeds/);
  assert.match(said, /After not checked: a PASS line lists what it does not show/);
  assert.match(said, /record, apex, flow and object or field grants checks run in a check-only validate, so nothing stays in the org\. A grants one uses the project's file of each permission set its persona names, not the org's/);
  assert.match(said, /recordAccess reads the org, and only since or items compares a sharing rule or sharing model that a check covers with it/);
  assert.match(said, /A PASS or FAIL ends \[verified\], the platform answered, or \[predicted\], worked out from a branch file or metadata: report that PASS as predicted, never as verified/);
  assert.match(said, /NEEDS BROWSER \(only the page decides; it says why, and for recordAccess what to check first\)/);
  assert.doesNotMatch(said, /UserFieldAccess|declared and computed split/);
  // A record check with no covers is refused with "no covers" alone, so the text says which items each kind takes.
  assert.match(said, /record needs one, the field or rule it tests \(objects\/Account\/fields\/X__c, objects\/Account\/validationRules\/R\), and so do apex \(classes\/C\) and a classAccess with no class \(lwc\/b\)\. With since, items or a check file every kind does: /);
  // With since (or in a check file) covers is asked of every kind, and a persona with no set has its profile for an object check.
  const bare = { id: 'b', kind: 'grants', persona: { profile: 'P' }, object: 'Account', covers: [], expect: { read: true } };
  assert.deepEqual(verify.badChecks({ checks: [bare] }, null, true), ['b: no covers']);
  assert.deepEqual(verify.badChecks({ checks: [{ ...bare, covers: ['profiles/P'] }] }, null, true), [], 'its profile is a key it can give');
  assert.deepEqual(verify.badChecks({ checks: [bare] }, null, false), [], 'control: a call with no since takes it');
  // Object and field grants run under runAs: controls is refused, and the problem says why.
  const grants = { id: 'a', kind: 'grants', persona: { profile: 'P' }, object: 'Account', covers: ['permissionsets/S'], expect: { read: true } };
  assert.deepEqual(verify.badChecks({ checks: [grants] }), [], 'control: without controls it is a good check');
  assert.match(verify.badChecks({ checks: [{ ...grants, controls: {} }] }).join(), /controls is no longer read: runAs answers field access/);
  // The budget counts every call (charge in src/server.js), so no description may say a validate is why.
  const start = JSON.stringify(listed.find((t) => t.name === 'sf_start'));
  assert.match(start, /sf_verify_checks is counted/);
  assert.doesNotMatch(start, /sf_verify_checks, which runs a validate/);
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(agent, /a `recordAccess` check when it is about one record \(any other requirement: the kind whose question it asks\), in the shape the tool's text gives/);
  assert.match(agent, /A `NEEDS BROWSER` line is yours to answer when its requirement runs in the browser: make the read it names first, if it names one, then test on the page what is still open\. Start a screen flow from its quick action or page, as no tool opens a `\/flow\/` URL/);
  assert.doesNotMatch(agent, /declared yes, computed no|no persona control/);
});

// The agent reads each named user's readiness before the browser, and a gap ends the run with a setup list, not BLOCKED.
test('the agent runs sf_preflight before sf_start and stops on a missing item with the setup list', () => {
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  const step0 = agent.slice(agent.indexOf('0. Access first'), agent.indexOf('1. Read `sf_combinations`'));
  assert.ok(step0.indexOf('call `sf_preflight` before `sf_start`') > -1 && step0.indexOf('`sf_preflight`') < step0.indexOf('Then `sf_start` (step 1)'), step0.slice(0, 300));
  assert.match(step0, /On any `missing` item, open no browser and end the run with the setup list \(Report\); it is not BLOCKED\./);
  assert.match(step0, /An `unknown` item does not stop the run/);
  assert.match(step0, /only what every user in the call is expected to reach/);
  assert.match(step0, /When `sf_preflight` itself fails, report its error, say the preflight did not run and why, and go on to `sf_start`, as for `unknown`/);
  assert.match(step0, /When two calls' app items carry different `app` values, treat that as an `AMBIGUOUS` from each, listing them, as one call with every user would answer\. On `AMBIGUOUS`, call/);
  assert.match(step0, /On `AMBIGUOUS`, call `sf_preflight` once more with the developer name it lists \(`ns__Name` when packaged\) whose part after any `ns__` is the `<Api>` of the `applications\/<Api>\.app-meta\.xml` in the project this step picks \(below, by its order\) that has the quoted label; with none or several there, treat it as a failed preflight and go on to `sf_start`\./);
  assert.match(step0, /When `sf_preflight` returned an app item and you did not treat it as failed, after that retry or not, pass that item's `app` \(the developer name\) as the `app` to `sf_start` and every `sf_login_as`, with the quoted label as `appLabel`, else the quoted label as `app`; either way a saved route carries the quoted label \(step 1\)\./);
  assert.match(step0, /Any `AMBIGUOUS` from `sf_start` or `sf_login_as` on the app ends BLOCKED naming the developer names it lists and asking which app\./);
  // The alias owner may lack the persona's app: sf_start drops it, sf_login_as keeps it.
  assert.match(step0, /When `sf_start` answers `APP_UNAVAILABLE` on the developer name from `sf_preflight`, call `sf_start` again with no `app` and pass the name, with the quoted label as `appLabel`, to every `sf_login_as` only \(a later `sf_start` goes without it too\), since no requirement runs as the alias owner\./);
  assert.match(agent, /When you end BLOCKED \(no app, no users, an app label `sf_start` or `sf_login_as` finds `AMBIGUOUS`,/);
  assert.match(agent, /then the `setup` list without the lines of a user no requirement covers, then the requirements not run; make the very last line `SETUP NEEDED: <those setup lines, joined with "; ">`/);
});

// 0 access steps in 82 client runs: testers skipped with "no check file or project path" while the brief gave a repo path.
test('agent step 0 takes the brief repo path as the project and skips only on production or when told', () => {
  const agent = fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(agent, /With none, write `checks` yourself: for every persona a requirement covers \(one it leaves out gets no check\), a `grants` check when it is about an object, field or permission, and a `recordAccess` check when it is about one record/);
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
  assert.match(said, /- pageRequired, is a field required on the layout or page: \{ object, field, recordType\?, app\?, flexiPage\? with app, expect: \{ required \} \}\n/);
  assert.match(said, /- componentVisible, does it see a component, action or field on a page: \{ object, flexiPage, app, component or field, action\?, recordType\?, cases: /);
  // Only these two kinds read it: a record check with a recordType saves with the persona's default one and does not say so.
  // On a layout, a type with no row of its own is an ERROR too (verify.js, "no layout row for record type").
  assert.match(said, /\ncomponentVisible, and pageRequired with flexiPage, need recordType when the object has active record types; pageRequired on a layout takes one only when the profile's layouts are assigned by record type, so leave it out there until an ERROR asks for it/);
  // The hidden arm is required only when every placement is ruled, as visibleVerdicts checks; test/verify.test.js runs the ERROR that asks for it.
  assert.match(said, /one shown, and one hidden when a visibility rule applies/);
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
  assert.match(said, /loginAsEnabled, whether sf_login_as can work \(null: an alias not known to hold View All Data, such as a persona's own, could not read the policy, as loginAsUnread says: go on, sf_login_as reads it again\)/);
  assert.match(fs.readFileSync(path.join(REPO, 'agents', 'sf-tester.md'), 'utf8').replace(/\s+/g, ' '), /If a requirement needs another persona and `loginAsEnabled` is false, stop and report/);
});

test('sf_prototype draws only a local .html file, and a call or a route step that cannot work is refused before it starts', { timeout: 30_000 }, async () => {
  const file = path.join(__dirname, 'prototype', 'crew.html');
  for (const [args, said] of [[{ path: 'crew.html' }, /absolute path/], [{ path: __filename }, /\.html file/], [{ path: '/none/crew.html' }, /that exists/], [{ path: 'https://x.invalid/a.html' }, /absolute path/],
    [{ path: file, action: 'read', only: ['text:A'], lwcApiName: 'crew' }, /only, lwcApiName goes with compare/], [{ path: file, ignore: [{ reason: 'a note' }] }, /ids or a selector/], [{ path: file, ignore: [{ ids: ['text:A'], reason: ' ' }] }, /the reason/]]) {
    const given = { action: 'compare', ...args };
    for (const r of [await answer('sf_prototype', given), await answer('sf_run_route', { steps: [{ tool: 'sf_page_snapshot' }, { tool: 'sf_prototype', args: given }] })]) {
      assert.deepEqual([r.code, said.test(r.message)], ['BAD_ARGS', true], JSON.stringify(r));
    }
  }
  assert.equal((await answer('sf_prototype', { action: 'read', path: file })).code, 'NO_SESSION', 'control: one that can work reaches the session');
});
