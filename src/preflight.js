'use strict';

// sf_preflight: before any page opens, whether each named user can be logged in as, open the app, read the objects and
// records named and get the components named. Reads only (SOQL, readMetadata, verify's runners); no browser, no write.
const api = require('./api');
const session = require('./session');
const { SET_FIELDS, PERM_SETS, permName, queryPaged } = require('./validity');
const { SfUiError } = require('./errors');
const { z } = require('zod');
const verify = require('./verify');

const { sq } = verify;
const inList = (xs) => [...new Set(xs)].map((x) => `'${sq(x)}'`).join(', ');
// SetupEntityAccess can give the 18 characters of an id another read gives as 15.
const id15 = (id) => String(id).slice(0, 15);
const fold = (x) => String(x).toLowerCase(); // a username matches in any case, as login does
// A name that goes into a describe path or a FROM clause, as verify's checks take one; a record id of 15 or 18 characters.
const NAME = z.string().regex(/^[A-Za-z_]\w*$/, 'a plain API name');
const ID = z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/, 'a 15 or 18 character record id');
// The tool's arguments, here so a test parses what the server takes.
const ARGS = {
  org: z.string().min(1).describe('sf CLI alias or username'),
  users: z.array(z.string().min(1)).min(1).describe('the usernames the brief names'),
  app: z.string().min(1).describe('the Lightning app the brief names: its developer name (ns__Name for a packaged one), else its label; a label two Lightning apps share is refused unless only one of them is given to any named user'),
  objects: z.array(NAME).optional().describe('objects each user must read'),
  records: z.array(ID).optional().describe('ids of records each user must read'),
  components: z.array(z.object({
    object: NAME, flexiPage: NAME, component: z.string().min(1).optional(), field: NAME.optional(), action: z.string().min(1).optional(), recordType: NAME.optional(),
    record: z.record(z.string(), z.unknown()).optional().describe('field values the visibility rules read'),
  }).strict().refine((c) => (c.component == null) !== (c.field == null) && !(c.field && c.action), 'a component, or a field with no action')).optional()
    .describe('each placed on flexiPage in app, as a componentVisible check names it'),
};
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

// appOf's reads, which need no user: the app by developer name, and every app whose label folds to app's.
async function appRows(query, app, orgNs) {
  const [name, ns] = app.split('__').reverse();
  const where = ns ? `NamespacePrefix = '${sq(ns)}'` : `(NamespacePrefix = null OR NamespacePrefix = 'standard'${orgNs ? ` OR NamespacePrefix = '${sq(orgNs)}'` : ''})`;
  // The local app wins, then the org's own namespace, then a standard app: not by how the prefixes sort.
  const rank = (r) => [null, orgNs ?? null, 'standard'].indexOf(r.NamespacePrefix ?? null);
  const [byName, all] = await Promise.all([
    query(`SELECT DeveloperName, NamespacePrefix, UiType, NavType FROM AppDefinition WHERE DeveloperName = '${sq(name)}' AND ${where}`),
    // A Label filter is case-sensitive here (measured 2026-12-03, sfui-pool-3), so every app is read and folded.
    query('SELECT DeveloperName, NamespacePrefix, Label, UiType, NavType FROM AppDefinition'),
  ]);
  return { def: byName.reduce((best, r) => (!best || rank(r) < rank(best) ? r : best), undefined), labelled: all.filter((r) => fold(r.Label) === fold(app)) };
}

// The app by developer name (ns__Name for a packaged one, an unprefixed name also a standard app's or, as verify's
// nsRule reads it, the org's own namespace's), else a Lightning app by label in any case. As session.pickApp reads only
// the user's own apps, a label two Lightning apps carry counts only those any named user's sets (setIds) grant.
// Returns its AppDefinition row, developer name, granted sets and, by developer name, the given apps labelled so
// (others), or why sf-tester cannot open it. rows: appRows's reads, made beside personas.
async function appOf(query, app, orgNs, setIds, { def, labelled }) {
  const lightning = def?.UiType === 'Lightning';
  const byLabel = labelled.filter((r) => r.UiType === 'Lightning');
  const full = (r) => ([null, undefined, 'standard', orgNs].includes(r.NamespacePrefix) ? r.DeveloperName : `${r.NamespacePrefix}__${r.DeveloperName}`);
  const candidates = lightning ? [def, ...byLabel] : byLabel;
  const grants = await grantsOf(query, candidates, setIds);
  const granted = (r) => grants[candidates.indexOf(r)];
  const given = byLabel.filter((r) => granted(r).size); // the label matches a named user is given
  const as = (r) => ({ def: r, name: full(r), console: r.NavType === 'Console', granted: granted(r) });
  if (lightning) return { ...as(def), name: app, hit: full(def), others: given.map((r) => ({ developerName: full(r), granted: granted(r) })) };
  // With none given, which to grant is the developer's to name.
  const pick = given.length ? given : byLabel;
  if (pick.length > 1) throw new SfUiError('AMBIGUOUS', `${pick.length} Lightning apps ${given.length ? 'the users are given ' : ''}are labelled ${app}: name one by developer name, ${pick.map(full).join(' or ')}`, { app, developerNames: pick.map(full) });
  if (pick.length) return as(pick[0]);
  const other = def ?? labelled[0]; // a Classic app by developer name, else by label
  if (!other) return { why: `there is no app ${app} in the org: deploy it` };
  return { why: `${app} is a ${other.UiType} app: sf-tester opens Lightning apps only` };
}

// For each of defs, the sets among setIds that grant it: their TabSet rows, named through AppMenuItem by ApplicationId,
// as validity names them. AppMenuItem answers no row to a Name filter for a standard app (measured 2026-12-02, sfui-pool-3).
async function grantsOf(query, defs, setIds) {
  const none = defs.map(() => new Set());
  if (!defs.length || !setIds.length) return none;
  const rows = await query(`SELECT ParentId, SetupEntityId FROM SetupEntityAccess WHERE SetupEntityType = 'TabSet' AND ParentId IN (${inList(setIds)})`);
  if (!rows.length) return none;
  const menus = await query(`SELECT ApplicationId, Name, NamespacePrefix FROM AppMenuItem WHERE ApplicationId IN (${inList(rows.map((r) => r.SetupEntityId))})`);
  return defs.map((def) => {
    const ids = new Set(menus.filter((m) => m.Name === def.DeveloperName && (m.NamespacePrefix ?? null) === (def.NamespacePrefix ?? null)).map((m) => id15(m.ApplicationId)));
    return new Set(rows.filter((r) => ids.has(id15(r.SetupEntityId))).map((r) => id15(r.ParentId)));
  });
}

function loginItem(p, policy, owner) {
  const { Username: name, IsActive } = p.user;
  if (owner && fold(name) === fold(owner)) return { item: 'loginAs', status: 'ok', detail: 'the alias\'s own user: no Login As' };
  const user = [...(IsActive ? [] : ['activate the user']), ...(p.frozen ? ['unfreeze the user (Setup > Users)'] : [])];
  // An unread policy leaves the user's own state known: inactive or frozen is still missing.
  if (policy.error) {
    const detail = `the Login As policy could not be read: ${policy.error}`;
    return user.length ? { item: 'loginAs', status: 'missing', detail, setup: user } : { item: 'loginAs', status: 'unknown', detail };
  }
  const setup = [...user, ...(policy.loginAs ? [] : [POLICY])];
  // With the org setting off, only a grant the user gave would let an admin in; it is not read.
  return { item: 'loginAs', status: setup.length ? 'missing' : 'ok', ...(!policy.loginAs && { grant: 'unknown' }), ...(setup.length && { setup }) };
}

// Predicted from the grants: it matched the user's own /ui-api/apps on every custom app of the fixture orgs, and
// over-predicted standard apps for Standard User (finding 2026-12-02 preflight reads).
// pickApp's name-wins warning goes only on a user whose own sets grant an app that carries the name as its label.
function appItem(p, app, found, granted, consoles) {
  const holds = (sets) => p.setIds.some((id) => sets.has(id15(id)));
  const mine = (found.others ?? []).filter((o) => holds(o.granted));
  const { warning } = found.hit ? session.nameWins({ developerName: found.hit }, mine, app, 'app', 'developerName') : {};
  const out = { item: 'app', app, predicted: true, ...(warning && { warning }) };
  if (found.why) return { ...out, status: 'missing', setup: [found.why] };
  const setup = [];
  if (!holds(granted)) setup.push(`grant app ${app}: a permission set that grants it, or app visibility on profile ${p.persona.profile}`);
  if (found.console && !holds(consoles)) setup.push(`grant the Lightning Console User permission: ${app} is a console app`);
  return { ...out, status: setup.length ? 'missing' : 'ok', ...(setup.length && { setup }) };
}

// A runner's result as an item: pass ok, fail missing (its error names the fix), a hand-off or an ERROR unknown, bar a
// component not placed, which is the developer's to place.
function asItem(base, r, what) {
  if (!r) return { ...base, status: 'unknown', detail: 'no answer: the read was stopped' };
  if (r.status === 'pass') return { ...base, status: 'ok', evidence: r.evidence, detail: r.detail };
  if (r.status === 'fail' || (r.status === 'error' && r.error.includes(verify.NOT_PLACED))) return { ...base, status: 'missing', ...(r.detail && { detail: r.detail }), setup: [`${what}: ${r.error}`] };
  return { ...base, status: 'unknown', detail: r.error };
}

// (c), (d), (e) for one user: verify's own grants, recordAccess and componentVisible checks as the user's persona, read
// for that user (self); a component in an app the org has and the user cannot open is missing whatever its check says.
async function accessItems(p, { objects = [], records = [], components = [] }, { app, appOk, appWhy, kinds, check }) {
  const base = (id, kind, requirement) => ({ id, kind, requirement, persona: p.persona, covers: [], keys: [], selects: [] });
  const known = records.filter((id) => kinds.has(id.slice(0, 3)));
  const checks = {
    grants: objects.map((o, i) => ({ ...base(`o${i}`, 'grants', `read ${o}`), object: o, expect: { read: true } })),
    // userFor reads active users only, so an inactive user's records are not asked: another user would answer.
    recordAccess: p.user.IsActive ? known.map((id, i) => ({ ...base(`r${i}`, 'recordAccess', `read ${id}`), object: kinds.get(id.slice(0, 3)), match: { Id: id }, expect: { read: true } })) : [],
    componentVisible: components.map(({ record, ...c }, i) => ({ ...base(`c${i}`, 'componentVisible', `${c.component ?? c.field} shown`), ...c, app, cases: [{ name: 'shown', ...(record && { record }), expect: { visible: true } }] })),
  };
  const got = Object.fromEntries(await Promise.all(Object.entries(checks).map(async ([k, cs]) => [k, cs.length ? await check(k, cs, p.user.Id) : []])));
  const of = (k, c) => got[k].find((r) => r.check === c.id);
  return [
    ...checks.grants.map((c) => asItem({ item: 'object', object: c.object }, of('grants', c), `read ${c.object}`)),
    ...records.map((id) => {
      const out = { item: 'record', record: id };
      if (!kinds.has(id.slice(0, 3))) return { ...out, status: 'missing', setup: [`no object in the org has records with id prefix ${id.slice(0, 3)}: check record ${id}`] };
      if (!p.user.IsActive) return { ...out, status: 'unknown', detail: 'the user is inactive, and record access is read for an active user: activate it, then run again' };
      const c = checks.recordAccess.find((x) => x.match.Id === id);
      return asItem({ ...out, object: c.object }, of('recordAccess', c), `read record ${id}`);
    }),
    ...checks.componentVisible.map((c) => {
      const what = `${c.component ?? `field ${c.field}`}${c.action ? ` action ${c.action}` : ''} on ${c.flexiPage}`;
      const it = asItem({ item: 'component', component: c.component ?? c.field, flexiPage: c.flexiPage }, of('componentVisible', c), what);
      // componentVisible's own app ERROR comes back unknown; when the app item finds the user cannot open the app, it is missing.
      // An app not in the org, or not Lightning, already has its setup line on the app item: a non-missing answer is unknown.
      if (it.status === 'missing' || appOk) return it;
      const { evidence, detail, ...own } = it; // a pass's evidence does not go on an unknown; the check's own reason stays
      return appWhy ? { ...own, status: 'unknown', detail: detail ? `${appWhy} (${detail})` : appWhy } : { ...it, status: 'missing', setup: [`${what}: it is in app ${app}, which the user cannot open`] };
    }),
  ];
}

// read: { query (SOQL as the alias's user, its rows), policy (the org's Login As setting), owner (the alias's username),
// check (kind, checks, self): verify's runner for that kind, its results, namespace (the org's, or null) }.
// Returns { users: [{ user, persona, items }], setup }: setup is every missing item, a line per fix, named by user.
async function preflight({ query, policy, owner, check, namespace }, { users, app, objects, records, components }) {
  const [rows, rules, ready] = await Promise.all([
    appRows(query, app, namespace),
    // A policy the alias cannot read is an unknown, not a failed preflight.
    policy().catch((e) => { if (!(e instanceof SfUiError) && e?.name !== 'TimeoutError') throw e; return { error: e.message }; }),
    personas(query, users),
  ]);
  const setIds = ready.flatMap((p) => p.setIds);
  const found = await appOf(query, app, namespace, setIds, rows); // a shared label counts the apps these sets grant
  const grantedSet = found.granted ?? new Set();
  // A record id's object, by its prefix: one read for every id.
  const prefixes = [...new Set((records ?? []).map((id) => id.slice(0, 3)))];
  const [consoleSet, kinds] = await Promise.all([
    found.console && setIds.length ? query(`SELECT Id FROM PermissionSet WHERE PermissionsLightningConsoleAllowedForUser = true AND Id IN (${inList(setIds)})`).then((r) => new Set(r.map((x) => id15(x.Id)))) : new Set(),
    prefixes.length ? query(`SELECT QualifiedApiName, KeyPrefix FROM EntityDefinition WHERE KeyPrefix IN (${inList(prefixes)})`).then((r) => new Map(r.map((x) => [x.KeyPrefix, x.QualifiedApiName]))) : new Map(),
  ]);
  const out = await Promise.all(users.map(async (name) => {
    const p = ready.find((r) => fold(r.user.Username) === fold(name));
    if (!p) return { user: name, persona: null, items: [{ item: 'user', status: 'missing', setup: [`no user ${name} in the org: check the username, or create the user`] }] };
    const appIt = appItem(p, found.name ?? app, found, grantedSet, consoleSet);
    return { user: name, persona: p.persona, items: [loginItem(p, rules, owner), appIt, ...await accessItems(p, { objects, records, components }, { app: found.name ?? app, appOk: appIt.status === 'ok', appWhy: found.why, kinds, check })] };
  }));
  return { users: out, setup: out.flatMap((u) => u.items.flatMap((i) => (i.setup || []).map((s) => `${u.user}: ${s}`))) };
}

// verify's runner for one kind, as a check file with no project runs it: every read from the org, in the org's namespace.
// arms false: a component item asks only whether it shows, so its one shown case needs no hidden case.
// An object item reads the real user's UserEntityAccess row: verify answers a grants check under runAs, for a test user.
const runnerOf = (s, signal, a = api) => (kind, checks, self) => (kind === 'grants' ? verify.userObjectRead : verify.RUNNERS[kind])(checks, { s, api: a, proj: { root: process.cwd(), dirs: [], namespace: s.orgNamespace }, signal, self, unrun: [], time: {}, arms: false });

// SOQL as the alias's user: every page (a set's app grants can pass one), a blip tried once more, stopped by signal.
const queryOf = (s, signal) => queryPaged(s, undefined, undefined, undefined, signal);

// The tool: the alias's token, then preflight with reads that stop on signal.
async function run({ org, users, app, objects, records, components }, { signal } = {}) {
  const s = await verify.defaultConnect(org, api, signal);
  const persona = verify.notAdmin(s, org);
  if (persona) throw new SfUiError('NOT_ADMIN_ALIAS', persona, { org, user: s.username, missing: 'View All Data' });
  const query = queryOf(s, signal);
  const policy = () => session.loginAsEnabled(s, { signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]) });
  return preflight({ query, policy, owner: s.username, check: runnerOf(s, signal), namespace: s.orgNamespace }, { users, app, objects, records, components });
}

module.exports = { ARGS, preflight, queryOf, run, runnerOf };
