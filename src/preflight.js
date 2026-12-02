'use strict';

// sf_preflight: before any page opens, whether each named user can be logged in as and can open the app. Reads only:
// SOQL as the alias's user and the Login As policy (readMetadata), no browser and no write.
const api = require('./api');
const session = require('./session');
const { SET_FIELDS, PERM_SETS, permName } = require('./validity');
const { SfUiError } = require('./errors');

const sq = (v) => String(v).replace(/[\\']/g, '\\$&');
const inList = (xs) => [...new Set(xs)].map((x) => `'${sq(x)}'`).join(', ');
// SetupEntityAccess can give the 18 characters of an id another read gives as 15.
const id15 = (id) => String(id).slice(0, 15);
const fold = (x) => String(x).toLowerCase(); // a username matches in any case, as login does
const POLICY = 'tick "Administrators Can Log in as Any User" in Setup > Login Access Policies';

// Each user found, with the persona a check names (profile and assigned sets and groups by name) and the PermissionSet
// ids that grant it, the profile's own first. Inactive users too: a preflight says what to fix, not who is missing.
async function personas(query, usernames) {
  const users = await query(`SELECT Id, Username, IsActive, ProfileId, Profile.Name FROM User WHERE Username IN (${inList(usernames)})`);
  if (!users.length) return [];
  const ids = inList(users.map((u) => u.Id));
  const [logins, assigned, profileSets] = await Promise.all([
    query(`SELECT UserId, IsFrozen FROM UserLogin WHERE UserId IN (${ids})`),
    query(`SELECT AssigneeId, ${SET_FIELDS} FROM PermissionSetAssignment WHERE AssigneeId IN (${ids}) AND ${PERM_SETS}`),
    query(`SELECT Id, ProfileId FROM PermissionSet WHERE IsOwnedByProfile = true AND ProfileId IN (${inList(users.map((u) => u.ProfileId))})`),
  ]);
  return users.map((u) => {
    const mine = assigned.filter((a) => a.AssigneeId === u.Id);
    return {
      user: u,
      frozen: logins.some((l) => l.UserId === u.Id && l.IsFrozen),
      persona: { profile: u.Profile.Name, permissionSets: mine.map(permName).sort() },
      setIds: [...profileSets.filter((p) => p.ProfileId === u.ProfileId).map((p) => p.Id), ...mine.map((a) => a.PermissionSetId)],
    };
  });
}

// The app by developer name (ns__Name for a packaged one, an unprefixed name also a standard app's): its AppDefinition
// row (UiType, NavType), or why it is not one sf-tester opens.
async function appOf(query, app) {
  const [name, ns] = app.split('__').reverse();
  const where = ns ? `NamespacePrefix = '${sq(ns)}'` : "(NamespacePrefix = null OR NamespacePrefix = 'standard') ORDER BY NamespacePrefix NULLS FIRST";
  const [def] = await query(`SELECT DeveloperName, NamespacePrefix, UiType, NavType FROM AppDefinition WHERE DeveloperName = '${sq(name)}' AND ${where}`);
  if (!def) return { why: `there is no app ${app} in the org: deploy it` };
  if (def.UiType !== 'Lightning') return { why: `${app} is a ${def.UiType} app: sf-tester opens Lightning apps only` };
  return { def, console: def.NavType === 'Console' };
}

// The sets among setIds that grant the app: their TabSet rows, named through AppMenuItem by ApplicationId, as validity
// names them. AppMenuItem answers no row to a Name filter for a standard app (measured 2026-12-02, sfui-pool-3).
async function grantsOf(query, def, setIds) {
  const rows = await query(`SELECT ParentId, SetupEntityId FROM SetupEntityAccess WHERE SetupEntityType = 'TabSet' AND ParentId IN (${inList(setIds)})`);
  if (!rows.length) return new Set();
  const menus = await query(`SELECT ApplicationId, Name, NamespacePrefix FROM AppMenuItem WHERE ApplicationId IN (${inList(rows.map((r) => r.SetupEntityId))})`);
  const ids = new Set(menus.filter((m) => m.Name === def.DeveloperName && (m.NamespacePrefix ?? null) === (def.NamespacePrefix ?? null)).map((m) => id15(m.ApplicationId)));
  return new Set(rows.filter((r) => ids.has(id15(r.SetupEntityId))).map((r) => id15(r.ParentId)));
}

function loginItem(p, policy, owner) {
  const { Username: name, IsActive } = p.user;
  if (owner && fold(name) === fold(owner)) return { item: 'loginAs', status: 'ok', detail: 'the alias\'s own user: no Login As' };
  if (policy.error) return { item: 'loginAs', status: 'unknown', detail: `the Login As policy could not be read: ${policy.error}` };
  const setup = [...(IsActive ? [] : ['activate the user']), ...(p.frozen ? ['unfreeze the user (Setup > Users)'] : []), ...(policy.loginAs ? [] : [POLICY])];
  // With the org setting off, only a grant the user gave would let an admin in; it is not read.
  return { item: 'loginAs', status: setup.length ? 'missing' : 'ok', ...(!policy.loginAs && { grant: 'unknown' }), ...(setup.length && { setup }) };
}

// Predicted from the grants: it matched the user's own /ui-api/apps on every custom app of the fixture orgs, and
// over-predicted standard apps for Standard User (finding 2026-12-02 preflight reads).
function appItem(p, app, found, granted, consoles) {
  const out = { item: 'app', app, predicted: true };
  if (found.why) return { ...out, status: 'missing', setup: [found.why] };
  const setup = [];
  if (!p.setIds.some((id) => granted.has(id15(id)))) setup.push(`grant app ${app}: a permission set that grants it, or app visibility on profile ${p.persona.profile}`);
  if (found.console && !p.setIds.some((id) => consoles.has(id15(id)))) setup.push(`grant the Lightning Console User permission: ${app} is a console app`);
  return { ...out, status: setup.length ? 'missing' : 'ok', ...(setup.length && { setup }) };
}

// read: { query (SOQL as the alias's user, its rows), policy (the org's Login As setting), owner (the alias's username) }.
// Returns { users: [{ user, persona, items }], setup }: setup is every missing item, a line per fix, named by user.
async function preflight({ query, policy, owner }, { users, app }) {
  const [found, rules, ready] = await Promise.all([
    appOf(query, app),
    // A policy the alias cannot read is an unknown, not a failed preflight.
    policy().catch((e) => { if (!(e instanceof SfUiError) && e?.name !== 'TimeoutError') throw e; return { error: e.message }; }),
    personas(query, users),
  ]);
  const setIds = ready.flatMap((p) => p.setIds);
  const [grantedSet, consoleSet] = await Promise.all([
    found.def && setIds.length ? grantsOf(query, found.def, setIds) : new Set(),
    found.console && setIds.length ? query(`SELECT Id FROM PermissionSet WHERE PermissionsLightningConsoleAllowedForUser = true AND Id IN (${inList(setIds)})`).then((r) => new Set(r.map((x) => id15(x.Id)))) : new Set(),
  ]);
  const out = users.map((name) => {
    const p = ready.find((r) => fold(r.user.Username) === fold(name));
    if (!p) return { user: name, persona: null, items: [{ item: 'user', status: 'missing', setup: [`no user ${name} in the org: check the username, or create the user`] }] };
    return { user: name, persona: p.persona, items: [loginItem(p, rules, owner), appItem(p, app, found, grantedSet, consoleSet)] };
  });
  return { users: out, setup: out.flatMap((u) => u.items.flatMap((i) => (i.setup || []).map((s) => `${u.user}: ${s}`))) };
}

// The tool: the alias's token, then preflight with reads that stop on signal.
async function run({ org, users, app }, { signal } = {}) {
  const s = { ...(await session.fromAlias(org)), apiVersion: api.PINNED_VERSION };
  const query = async (soql) => (await api.call(s, `/query?q=${encodeURIComponent(soql)}`, { as: 'admin', signal })).records;
  return preflight({ query, policy: () => session.loginAsEnabled(s, { signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]) }), owner: s.username }, { users, app });
}

module.exports = { preflight, personas, run };
