'use strict';

// verify: a verdict on a metadata change from project checks, no browser, no model. Exit 0 green, 1 red, 2 bad usage; nothing ran is never green, bar --since with no checkable change or only NOT RUN items.
// Without --since, record checks test the org as it is, not the branch; --since puts the changed rules, fields and classes in the validate.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { junit, unxml } = require('./replay');
const { SfUiError, Usage } = require('./errors');
const { dateOk, instantOf } = require('./iso');
const { block, components, rulesFor, overrides, resolvePage, ownName } = require('./page');
const rule = require('./rule');
const { samePersona, keyed } = require('./checks');
const { scanGates } = require('./gate');
const { cascade, onSaveScan, crossCheck, mcdRows, stripCode, rootsOf, folders, under: filesUnder, readIn, keyList } = require('./cascade');
const ranlog = require('./cascade-log');
const { esc } = require('./xml');
const { under, within } = require('./select');

const SUITE = 'sf-tester verify';
const USAGE = 'usage: sf-tester verify --org <alias> --checks <file> [--since <git-ref> | --items <file>] [--only <regex>] [--plan | --matrix] [--cascade] [--junit <out.xml>]';
// The item types a check can cover: rules and fields are tried by saving records, layouts and pages are read.
const SUPPORTED = new Set(['validationRules', 'fields', 'layouts', 'flexipages', 'classes', 'permissionsets', 'lwc', 'customPermissions', 'flows', 'sharingRules', 'objects', 'permissionsetgroups', 'mutingpermissionsets', 'profiles', 'restrictionRules', 'recordTypes']);
// What a persona is made of: each kind that reads a persona's grants can cover these.
const PERSONA = ['permissionsets', 'permissionsetgroups', 'mutingpermissionsets', 'profiles'];
// The types each kind can test: a check covering a type it cannot test would make that change's gap look covered.
const COVERS = { record: ['fields', 'validationRules'], pageRequired: ['layouts', 'flexipages', 'fields', 'recordTypes', ...PERSONA], classAccess: ['classes', ...PERSONA, 'lwc'], apex: ['classes'], flow: ['flows', 'classes'], componentVisible: ['flexipages', 'recordTypes', ...PERSONA], grants: [...PERSONA, 'fields', 'customPermissions'], recordAccess: ['sharingRules', 'objects', 'restrictionRules'], flowAccess: ['flows', ...PERSONA, 'fields'] };
const KINDS_OF = Object.keys(COVERS);
// An act asserts nothing and starts no test: the code writes the asserts from expect.
// Judged on the act with its comments and string literals gone, so a string 'test.key' or a field wrapper.test is fine.
// Any Test method call, in any case: a local named test is refused too, as a regex cannot follow the scope that shadows the class.
// One exception: getStandardPricebookId(), the only way an act reaches the standard price book for a PricebookEntry.
const ACT_BANNED = /\bSystem\s*\.\s*assert|\bAssert\s*\./i;
const ALLOW = String.raw`(?!getStandardPricebookId\s*\()`;
const SYS_TEST = new RegExp(String.raw`\bSystem\s*\.\s*Test\s*\.\s*${ALLOW}\w+\s*\(`, 'i');
const BARE_TEST = new RegExp(String.raw`(?<!\.\s*)\bTest\s*\.\s*${ALLOW}\w+\s*\(`, 'i');
const callsTest = (code) => SYS_TEST.test(code) || BARE_TEST.test(code);
// A per-check catch rethrows bad usage (readIn met the bench key), so the run exits 2, not with an ERROR line.
const notUsage = (e) => { if (e instanceof Usage) throw e; };

// A package path as git prints it: forward slashes, no ./ and no trailing slash, or no changed file would match it.
const pkgDir = (p) => path.posix.normalize(p.replace(/\\/g, '/')).replace(/^\.\//, '').replace(/\/+$/, '');

// One sfdx-project.json's namespace, API version and package directories; bad JSON, or JSON of the wrong shape, is bad usage.
function readProject(file) {
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Usage(`${file} is not JSON: ${e.message}`); }
  const dirs = j?.packageDirectories ?? [];
  if (typeof j !== 'object' || j === null || Array.isArray(j) || !Array.isArray(dirs) || dirs.some((d) => typeof d?.path !== 'string')) throw new Usage(`${file} has no valid packageDirectories`);
  return { namespace: j.namespace || null, apiVersion: j.sourceApiVersion, dirs: dirs.map((d) => pkgDir(d.path)) };
}

// The entry of folder at named seg in any case, an exact name first (macOS and Linux CI differ); none when at is no folder.
// nameOf reads an entry's name before it is compared.
const entryCI = (at, seg, nameOf = (n) => n) => {
  const names = fs.existsSync(at) && fs.statSync(at).isDirectory() ? fs.readdirSync(at) : [];
  return names.find((n) => nameOf(n) === seg) ?? names.find((n) => nameOf(n).toLowerCase() === seg.toLowerCase());
};
// A package directory as the folder on disk spells it, so every lookup joined to it finds the folder on Linux CI too;
// a folder not on disk keeps the json's spelling.
const onDisk = (root, d) => d.split('/').reduce((out, seg) => [...out, ['', '.', '..'].includes(seg) ? seg : entryCI(path.join(root, ...out), seg) ?? seg], []).join('/');

// The project at a root, its package directories as the disk spells them: a check file's (loadProject) or sf_verify_checks' project.
const projectAt = (root) => { const p = readProject(path.join(root, 'sfdx-project.json')); return { root, ...p, dirs: p.dirs.map((d) => onDisk(root, d)) }; };

// The project holding the check file: the nearest folder at or above it with an sfdx-project.json.
function loadProject(checkFile) {
  for (let dir = path.dirname(path.resolve(checkFile)); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'sfdx-project.json'))) return projectAt(dir);
    if (dir === path.dirname(dir)) throw new Usage(`no sfdx-project.json at or above ${checkFile}`);
  }
}

// A changed file's item key: its path inside its package directory, less main/default/ (or <folder>/main/default/) and the -meta.xml suffix.
// The package directory is found in any case on every platform (within(), and projectAt's onDisk); main/default
// in lower case only, as rootsOf joins it.
// ponytail: a folder of metadata with no main/default above it, deeper than the package directory itself, is no item; a file outside one is none.
function itemOf(file, proj) {
  // A package at the top ('' or '.') is an empty prefix (under()); the longest prefix that matches wins.
  const pre = proj.dirs.map(under).filter((p) => within(file, p)).sort((a, b) => b.length - a.length)[0];
  if (pre === undefined) return null;
  const rel = file.slice(pre.length).replace(/^([^/]+\/)?main\/default\//, '');
  // A class's source and its meta file are one item, and a file in an LWC bundle is the bundle.
  let key = rel.replace(/\.[^./]+-meta\.xml$/, '').replace(/^(classes\/.+)\.cls$/, '$1').replace(/^(triggers\/.+)\.trigger$/, '$1');
  if (key.startsWith('lwc/')) key = key.split('/').slice(0, 2).join('/');
  // A flow or trigger in a subfolder is still one by its name, as the cascade keys it (API names are unique).
  if (/^(flows|triggers)\/.+\//.test(key)) key = `${key.split('/')[0]}/${key.split('/').pop()}`;
  // A loose file under lwc/ (jsconfig.json) is not a bundle.
  if (key.startsWith('lwc/') && rel.split('/').length < 3) return { key, file, type: 'lwcFile', rel };
  return { key, file, type: keyType(key), rel };
}
// An item key's type: its first folder, or a rule, field or record type under objects/.
// Two names are one with the project namespace stripped and the case ignored; a missing name matches nothing.
const sameName = (ns, a, b, o) => (a == null || b == null ? false : ownName(ns, a, o).toLowerCase() === ownName(ns, b, o).toLowerCase());
const keyType = (key) => { const [type, , sub] = key.split('/'); return type === 'objects' ? (['validationRules', 'fields', 'recordTypes'].includes(sub) ? sub : 'objects') : type; };

// A whole number past 2^53 is rounded by JSON.parse before Apex sees it.
const unsafeInt = (v) => (typeof v === 'number' ? Number.isInteger(v) && !Number.isSafeInteger(v) : v && typeof v === 'object' && Object.values(v).some(unsafeInt));
const FIELD = /^[A-Za-z_]\w*$/;
// The class name a classes/ cover key ends in; a trailing slash leaves it empty, which FIELD rejects.
const classOf = (k) => k.slice(k.lastIndexOf('/') + 1);
// A date or datetime must be on the calendar, and a whole number a safe integer, or it is rounded before Apex sees it.
const valueOk = (v) => v === null || ['boolean', 'string'].includes(typeof v) || (typeof v === 'number' && Number.isFinite(v) && (!Number.isInteger(v) || Number.isSafeInteger(v)))
  || (v && typeof v === 'object' && Object.keys(v).length === 1 && (dateOk(v.date) || !Number.isNaN(instantOf(v.datetime))));

// What the apex and flow kinds share in a case: a name and an expect object, names that differ, a throws that is text, input of plain values.
// A flow's keys are variable or field names, so its caller passes keyOk (FIELD); an apex input's keys are free.
const caseShape = (cases, min, what) => {
  if (!Array.isArray(cases) || cases.length < min || cases.some((k) => !k || typeof k.name !== 'string' || !k.name || !k.expect || typeof k.expect !== 'object')) return what;
  return new Set(cases.map((k) => k.name)).size !== cases.length ? 'two cases have the same name' : null;
};
const badThrows = (k) => 'throws' in k.expect && (typeof k.expect.throws !== 'string' || !k.expect.throws);
// Nested lists and objects are left out of input: a date, a datetime or a plain value only.
const plainOf = (o, keyOk = () => true) => !!o && typeof o === 'object' && !Array.isArray(o) && Object.entries(o).every(([n, v]) => keyOk(n) && valueOk(v));

// The kinds whose run reads covers: a record check's rule note, an apex check's class access, a bundle's classes.
// For any other, covers only says which change or page item the check answers for.
const runsOnCovers = (c) => ['record', 'apex'].includes(c.kind) || (c.kind === 'classAccess' && c.class == null);

// The check file's problems, each naming its check. A record check needs a saving and a failing case, so each one
// carries its own control arm. mapped: covers is asked of every kind, not only of those whose run reads it.
function badChecks(file, proj = null, mapped = true) {
  const bad = [];
  if (!file || !Array.isArray(file.checks)) return ['the check file must hold { "checks": [...] }'];
  const seen = new Set();
  file.checks.forEach((c, i) => {
    const fail = (why) => bad.push(`${typeof c?.id === 'string' && c.id ? c.id : `check #${i}`}: ${why}`);
    if (!c || typeof c !== 'object') return fail('not an object');
    if (typeof c.id !== 'string' || !c.id) return fail('no id');
    // A result id is check/case or check/item, and a generated check is id/classAccess: a slash in either part could collide.
    if (c.id.includes('/')) return fail('an id cannot hold a slash, which is reserved for generated and result ids');
    // The rows verify adds of its own, a carried test's and the cascade's, take these ids.
    if (['carried', 'cascade'].includes(c.id)) return fail(`the id ${c.id} is reserved for verify's own rows`);
    const slash = Array.isArray(c.cases) && c.cases.find((k) => typeof k?.name === 'string' && k.name.includes('/'));
    if (slash) return fail(`case "${slash.name}": a case name cannot hold a slash`);
    if (seen.has(c.id)) return fail('duplicate id');
    seen.add(c.id);
    if (!KINDS_OF.includes(c.kind)) return fail(`unknown kind ${JSON.stringify(c.kind)}`);
    if (!c.persona || typeof c.persona.profile !== 'string' || !c.persona.profile) return fail('no persona.profile');
    const sets = c.persona.permissionSets ?? [];
    if (!Array.isArray(sets) || sets.some((p) => typeof p !== 'string' || !p)) return fail('persona.permissionSets must be a list of names');
    // A classAccess or apex check names no object; a flow check names one only when a case uses record, checked in its own branch.
    // A grants check on a permission names no object either.
    if (c.kind !== 'classAccess' && c.kind !== 'apex' && c.kind !== 'flow' && c.kind !== 'flowAccess' && !(c.kind === 'grants' && c.permission != null) && (typeof c.object !== 'string' || !FIELD.test(c.object))) return fail('no object');
    if (!Array.isArray(c.covers) || (!c.covers.length && (mapped || runsOnCovers(c))) || c.covers.some((x) => typeof x !== 'string')) return fail('no covers');
    // The class name reaches a RegExp and a file lookup.
    const odd = c.covers.find((k) => k.startsWith('classes/') && !FIELD.test(classOf(k)));
    if (odd) return fail(`${odd}: a class in covers must end in a plain API name`);
    const off = c.covers.filter((k) => !COVERS[c.kind].includes(keyType(k)));
    if (off.length) return fail(`a ${c.kind} check cannot cover ${off.join(', ')}; it covers ${COVERS[c.kind].join(', ')}`);
    // A key with an empty part, or that stops at its type folder, names no item, so it would cover nothing.
    // An object's own file, objects/<Object>/<Object>, is three parts; only recordAccess covers one.
    const unnamed = c.covers.find((k) => { const s = k.split('/'); return !s.every(Boolean) || s.length < (s[0] === 'objects' ? (keyType(k) === 'objects' ? 3 : 4) : 2); });
    if (unnamed != null) return fail(`${unnamed}: a cover key must end in the name of an item`);
    if (c.kind === 'recordAccess') {
      // The sharing model is in the object's own file; any other file under objects/ is not sharing.
      const odd = c.covers.find((k) => keyType(k) === 'objects' && !/^objects\/([^/]+)\/\1$/.test(k));
      if (odd) return fail(`${odd}: a recordAccess check covers an object by its own file, objects/<Object>/<Object>`);
      // match reaches SOQL: plain field names, and values a WHERE can compare without a date literal.
      const m = c.match;
      if (!m || typeof m !== 'object' || Array.isArray(m) || !Object.keys(m).length || !Object.keys(m).every((f) => FIELD.test(f))) return fail('match must be an object of one or more plain field names to values');
      const mv = Object.keys(m).find((f) => !(typeof m[f] === 'string' || typeof m[f] === 'boolean' || (typeof m[f] === 'number' && Number.isFinite(m[f]))));
      if (mv) return fail(`match.${mv} must be text, a number, or true or false`);
      const e = c.expect;
      if (!e || typeof e !== 'object' || Array.isArray(e) || !Object.keys(e).length) return fail('expect needs one or more of read, edit, delete, transfer, share');
      const verb = Object.keys(e).find((v) => !Object.hasOwn(ACCESS, v));
      if (verb) return fail(`expect.${verb}: a recordAccess check asks read, edit, delete, transfer or share`);
      const nb = Object.keys(e).find((v) => typeof e[v] !== 'boolean');
      if (nb) return fail(`expect.${nb} must be true or false`);
      if (c.timeoutMs != null && !(Number.isInteger(c.timeoutMs) && c.timeoutMs > 0 && c.timeoutMs <= 120000)) return fail('timeoutMs must be a whole number of milliseconds, 1 to 120000');
      return;
    }
    if (c.kind === 'classAccess') {
      if (c.class != null && (typeof c.class !== 'string' || !FIELD.test(c.class))) return fail('class must be a plain API name');
      if (typeof c.expect?.access !== 'boolean') return fail('expect.access must be true or false');
      // Shape only: without a class, the classes come from a covered bundle, which the branch may have changed since.
      if (c.class == null && !c.covers.some((k) => k.startsWith('lwc/'))) return fail('no class, and covers names no lwc bundle');
      return;
    }
    if (c.kind === 'apex') {
      if (typeof c.act !== 'string' || !c.act.trim()) return fail('no act');
      const code = stripCode(c.act);
      if (ACT_BANNED.test(code)) return fail('act must not assert or call Test: the asserts come from expect');
      if (callsTest(code)) return fail('act must not assert or call Test: the asserts come from expect; a call on a local named test counts too, as verify cannot tell it from the Test class: rename the local');
      if (!/\breturn\b[^;]*;\s*$/.test(code)) return fail('act must end in a return statement');
      const shape = caseShape(c.cases, 1, 'each case needs a name and expect');
      if (shape) return fail(shape);
      for (const k of c.cases) {
        const keys = Object.keys(k.expect);
        if (keys.length !== 1 || !['returns', 'throws'].includes(keys[0])) return fail(`case "${k.name}": expect needs exactly one of returns or throws`);
        if (keys[0] === 'returns' && unsafeInt(k.expect.returns)) return fail(`case "${k.name}": expect.returns holds an integer past the safe range`);
        if (badThrows(k)) return fail(`case "${k.name}": expect.throws must be non-empty text`);
        if (k.input != null && !plainOf(k.input)) return fail(`case "${k.name}": input must be an object of plain values`);
      }
      // Each check carries its own control arm: a case that returns and a case that throws.
      if (!c.cases.some((k) => 'returns' in k.expect) || !c.cases.some((k) => 'throws' in k.expect)) return fail('needs a case that returns and a case that throws');
      return;
    }
    if (c.kind === 'flow') {
      if (typeof c.flow !== 'string' || !FIELD.test(c.flow)) return fail('flow must be a plain API name');
      if (c.flow.includes('__')) return fail('flow must be the API name without a namespace: the project sets it');
      // Matched to what the check runs: a check that names a flow but does not cover it would leave that flow's change UNCOVERED.
      if (c.covers.length && !c.covers.includes(`flows/${c.flow}`)) return fail(`covers must include flows/${c.flow}`);
      // A flow verify hands off (a screen flow) runs no case, so its check needs none, left out or []; cases it gives are still checked.
      if ((c.cases == null || (Array.isArray(c.cases) && !c.cases.length)) && proj && ((x) => x != null && flowPlan(x).hand)(flowXml(proj, c.flow))) return;
      const shape = caseShape(c.cases, 2, 'needs two or more cases, each with a name and expect');
      if (shape) return fail(shape);
      // Unlike apex, a flow's input keys are variable or field names, and __ is the generator's.
      const plain = (o) => plainOf(o, (n) => FIELD.test(n) && !n.startsWith('__'));
      const named = (o) => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length && Object.keys(o).every((n) => FIELD.test(n) && !n.startsWith('__'));
      for (const k of c.cases) {
        const keys = Object.keys(k.expect);
        // returns names what is read back: an output variable of an autolaunched flow, a field of the record a record-triggered flow saves. record names fields of the record the case gave the flow.
        if (!keys.length || keys.some((x) => !['returns', 'record', 'throws'].includes(x)) || (keys.includes('throws') && keys.length > 1)) return fail(`case "${k.name}": expect needs returns and/or record, or throws alone`);
        if ('returns' in k.expect && !named(k.expect.returns)) return fail(`case "${k.name}": expect.returns must be an object of output variable or field names to values`);
        if ('record' in k.expect && !named(k.expect.record)) return fail(`case "${k.name}": expect.record must be an object of field names to values`);
        if (unsafeInt(k.expect.returns) || unsafeInt(k.expect.record)) return fail(`case "${k.name}": expect holds an integer past the safe range`);
        if (badThrows(k)) return fail(`case "${k.name}": expect.throws must be non-empty text`);
        // Input is the flow's input variables, or the fields the record is saved with; __ is the generator's.
        if (k.input != null && !plain(k.input)) return fail(`case "${k.name}": input must be an object of plain values under plain names, none starting with __`);
        // record: a record made in system mode before the flow starts, its id passed as the input recordId; the check's object says which.
        if (k.record != null && !plain(k.record)) return fail(`case "${k.name}": record must be an object of plain field values`);
        if ((k.record != null || 'record' in k.expect) && (k.record == null || typeof c.object !== 'string' || !FIELD.test(c.object))) return fail(`case "${k.name}": record and expect.record go together, and the check names the object`);
      }
      // A record-triggered flow makes its own record from input, so a case cannot hand it one; with the project, that shows at load time and in --plan.
      const xml = proj && c.cases.some((k) => k.record != null) ? flowXml(proj, c.flow) : null;
      if (xml != null && flowPlan(xml).shape === 'record') return fail(`flows/${c.flow} saves its own record: give input and expect.returns, not record`);
      // The control arm: cases that expect different things, one a throws or a non-null value. It cannot tell a flow that never fires from an echoed input or a field default.
      if (new Set(c.cases.map((k) => keyed(k.expect))).size < 2) return fail('needs cases that expect different things');
      if (!c.cases.some((k) => 'throws' in k.expect || [k.expect.returns, k.expect.record].some((o) => o && Object.values(o).some((v) => v !== null)))) return fail('needs a case that expects a throws or a value that is not null, or a flow that never fires passes every case');
      return;
    }
    if (c.kind === 'flowAccess') {
      if (typeof c.flow !== 'string' || !FIELD.test(c.flow)) return fail('flow must be a plain API name');
      if (c.flow.includes('__')) return fail('flow must be the API name without a namespace: the project sets it');
      if (c.covers.length && !c.covers.includes(`flows/${c.flow}`)) return fail(`covers must include flows/${c.flow}`);
      if (typeof c.expect?.run !== 'boolean') return fail('expect.run must be true or false');
      return;
    }
    if (c.kind === 'componentVisible') {
      if (typeof c.flexiPage !== 'string' || !FIELD.test(c.flexiPage)) return fail('flexiPage must be a plain API name');
      // The target is a component, one of a component's dynamic actions, or a field placed on the page.
      // The app decides the persona's record page, which must be the named flexiPage, so it is required.
      if (typeof c.app !== 'string' || !FIELD.test(c.app)) return fail('app must be a plain API name');
      if (c.recordType != null && (typeof c.recordType !== 'string' || !FIELD.test(c.recordType))) return fail('recordType must be a plain API name');
      if (c.field != null) {
        if (typeof c.field !== 'string' || !FIELD.test(c.field)) return fail('field must be a plain API name');
        if (c.component != null || c.action != null) return fail('a field check names no component or action');
      } else {
        if (typeof c.component !== 'string' || !c.component) return fail('no component: name its componentName or identifier');
        if (c.action != null && (typeof c.action !== 'string' || !c.action)) return fail('action must be an action name');
      }
      // Text for the NEEDS BROWSER line: the check's, or a case's own.
      if (c.handoff != null && (typeof c.handoff !== 'string' || !c.handoff)) return fail('handoff must be text naming the route or test that owns it');
      const ks = c.cases;
      if (!Array.isArray(ks) || ks.some((k) => !k || typeof k.name !== 'string' || !k.name || typeof k.expect?.visible !== 'boolean')) return fail('each case needs a name and expect.visible');
      if (new Set(ks.map((k) => k.name)).size !== ks.length) return fail('two cases have the same name');
      if (ks.some((k) => k.handoff != null && (typeof k.handoff !== 'string' || !k.handoff))) return fail('a case handoff must be text naming the route or test that owns it');
      // A shown case always; the hidden arm is required at run time, and only when the target has a rule (a field with none hides only by access).
      if (!ks.some((k) => k.expect.visible)) return fail('needs a case where it shows');
      if (ks.some((k) => ['record', 'user', 'customPermissions', 'standardPermissions'].some((f) => k[f] != null && (typeof k[f] !== 'object' || Array.isArray(k[f]))))) return fail('record, user, customPermissions and standardPermissions must be objects');
      return;
    }
    if (c.kind === 'grants') {
      const e = c.expect;
      // A key the author set is never ignored: field access is now the runAs Apex's answer.
      if (c.controls != null) return fail('controls is no longer read: runAs answers field access');
      // A custom or user permission name reaches a file path and SOQL; it asks held only, and an object beside it would be ignored.
      if (c.permission != null) {
        if (typeof c.permission !== 'string' || !FIELD.test(c.permission)) return fail('permission must be a plain API name');
        if (c.object != null || c.field != null) return fail('a grants check on a permission names no object or field');
        if (!e || typeof e !== 'object' || Object.keys(e).join() !== 'held' || typeof e.held !== 'boolean') return fail('expect.held must be true or false, and alone');
        return;
      }
      // The field reaches a file path and SOQL; a field has only read and edit.
      if (c.field != null && (typeof c.field !== 'string' || !FIELD.test(c.field))) return fail('field must be a plain API name');
      const on = c.field != null;
      if (!e || typeof e !== 'object' || Array.isArray(e) || !Object.keys(e).length) return fail(on ? 'expect needs read, edit or both' : 'expect needs one or more of read, create, edit, delete');
      const odd = Object.keys(e).find((v) => !Object.hasOwn(VERBS, v) || (on && !['read', 'edit'].includes(v)));
      if (odd) return fail(on ? `expect.${odd}: a grants check on a field asks read or edit` : `expect.${odd}: a grants check asks read, create, edit or delete`);
      const nb = Object.keys(e).find((v) => typeof e[v] !== 'boolean');
      if (nb) return fail(`expect.${nb} must be true or false`);
      return;
    }
    // recordType and flexiPage reach a file path and SOQL, so they are plain API names.
    for (const k of ['recordType', 'flexiPage']) if (c[k] != null && (typeof c[k] !== 'string' || !FIELD.test(c[k]))) return fail(`${k} must be a plain API name`);
    if (c.kind === 'pageRequired') {
      // The field reaches a file path and SOQL, so it is a plain API name like recordType and flexiPage.
      if (typeof c.field !== 'string' || !FIELD.test(c.field)) return fail('field must be a plain API name');
      // The app decides which record page the persona gets, which must be the named flexiPage.
      if (c.flexiPage != null && (typeof c.app !== 'string' || !FIELD.test(c.app))) return fail('a check that names a flexiPage needs app, a plain API name: the app decides the persona\'s page');
      if (c.app != null && (typeof c.app !== 'string' || !FIELD.test(c.app))) return fail('app must be a plain API name');
      if (typeof c.expect?.required !== 'boolean') return fail('expect.required must be true or false');
      if ('form' in c) return fail('form is no key of a check');
      return;
    }
    const cases = c.cases;
    if (!Array.isArray(cases) || cases.some((k) => !k || typeof k.name !== 'string' || !k.fields || typeof k.fields !== 'object' || typeof k.expect?.saves !== 'boolean')) return fail('each case needs a name, fields and expect.saves');
    if (new Set(cases.map((k) => k.name)).size !== cases.length) return fail('two cases have the same name');
    if (!cases.some((k) => k.expect.saves) || !cases.some((k) => !k.expect.saves)) return fail('needs a case that saves and a case that does not');
    for (const k of cases) {
      for (const [f, v] of Object.entries(k.fields)) if (!FIELD.test(f) || !valueOk(v)) return fail(`case "${k.name}": bad field ${f}`);
      // Any rejection would pass otherwise, and a required-field error can mask a weakened rule.
      if (k.expect.error != null && typeof k.expect.error !== 'string') return fail(`case "${k.name}": expect.error must be a string`);
      if (!k.expect.saves && !k.expect.error) return fail(`case "${k.name}": a case that does not save needs expect.error`);
    }
  });
  return bad;
}

// What a persona holds that only the org can say, by cover type.
const UNKNOWN_IN_PLAN = { permissionsets: 'a member of a permission set group the persona names', mutingpermissionsets: 'a muting set of a group the persona names', profiles: 'the file name of a standard profile' };
// The changed items a check covers but answers from the org's copy of, as no run reads or carries their branch file.
// A muting set is one only under runAs, where its group and member sets are carried and it is not.
const fromOrg = (c, items) => (c.keys ?? []).filter((k) => items.has(k) && (['sharingRules', 'objects', 'profiles', 'restrictionRules'].includes(keyType(k)) || (keyType(k) === 'mutingpermissionsets' && runnerFor(c) === RUNNERS.record)));

// What the diff changed: item keys of the supported types, the rest by type, and the files behind each key.
function changes(files, proj, covers = new Set()) {
  const items = new Map();
  const other = new Set();
  // The changed classes the branch holds now, checked or not: one gone by the time a validate starts would run the org's copy.
  const live = new Set();
  for (const f of files) {
    const it = itemOf(f, proj);
    if (!it) continue;
    if (it.type === 'classes' && classFile(proj, classOf(it.key), '.cls')) live.add(classOf(it.key));
    // A file the diff deletes is gone from the branch, whatever the org still holds.
    it.deleted = !fs.existsSync(path.join(proj.root, f));
    if (SUPPORTED.has(it.type)) items.set(it.key, [...(items.get(it.key) || []), it]); else other.add(it.key);
  }
  // A gone bundle or class is an item only if a check covers it.
  for (const [key, v] of items) {
    // A custom permission is an item only where a check's gate scan reaches it.
    if (key.startsWith('customPermissions/') && !covers.has(key)) { items.delete(key); other.add(key); continue; }
    // A sharing rule or object file (a list view too) is an item only where a recordAccess check reads it.
    if (['sharingRules', 'objects'].includes(keyType(key)) && !covers.has(key)) { items.delete(key); other.add(key); continue; }
    if (!key.startsWith('lwc/') && !key.startsWith('classes/')) continue;
    // Gone: a bundle no package directory holds with a .js, .ts or .html file, a class with no .cls of its name anywhere (a move into a subfolder is not a deletion).
    const gone = key.startsWith('lwc/') ? !liveBundle(proj, key) : !classFile(proj, classOf(key), '.cls');
    for (const x of v) x.deleted = gone;
    // Only an item no check covers is demoted: a live bundle with no Apex call or a live class with no @AuraEnabled would go UNCOVERED.
    const unchecked = key.startsWith('lwc/') ? !apexImports(proj, key).length : !auraMethod(branchFile(proj, `${key}.cls`) ?? '');
    if (!covers.has(key) && (gone || unchecked)) { items.delete(key); other.add(key); }
  }
  // A component moved between package directories has one path deleted and one added: gone only if every path is.
  const gone = new Set([...items].filter(([, v]) => v.every((x) => x.deleted)).map(([k]) => k));
  return { items, other: [...other], gone, live };
}

// The cover keys a check reads: a field only where pageRequired names it, a permission set only where the persona holds it.
// A classAccess that names its class reads that class, and a bundle whose Apex imports are all that class.
const reads = (c, k, proj) => {
  const same = (a, b, o) => sameName(proj.namespace, a, b, o);
  const [, obj, , fld] = k.split('/');
  const type = keyType(k);
  // A restriction rule is read by its object, which only its file names: one the branch deletes stays covered and fails as deleted.
  if (type === 'restrictionRules') { const on = targetOf(branchFile(proj, ruleFile(obj))); return on == null || same(on, c.object, { object: true }); }
  // A recordAccess check reads its own object's sharing rules and object file only.
  if (c.kind === 'recordAccess') return same(obj, c.object, { object: true });
  // A grants check reads its own field (an object check none) and its own custom permission: the grant only, not what the field does.
  if (type === 'fields' && ['pageRequired', 'grants'].includes(c.kind)) return same(obj, c.object, { object: true }) && same(fld, c.field, { object: true });
  if (type === 'customPermissions') return same(obj, c.permission);
  // A flowAccess check reads its own flow only, and a field only where a user-context flow's data element on its object names it.
  if (type === 'flows' && c.kind === 'flowAccess') return same(obj, c.flow);
  if (type === 'fields' && c.kind === 'flowAccess') {
    if (c.expect?.run === false) return false; // a persona that must not run the flow reads none of its data
    const xml = flowXml(proj, c.flow) ?? '';
    if (!USER_MODES.includes(firstOf(xml, 'runInMode') ?? 'DefaultMode')) return false;
    if (firstOf(xml, 'status') !== 'Active') return false; // a non-Active flow reads no data (no status deploys as Draft)
    return dataElements(xml).some(([, b]) => same(firstOf(b, 'object') ?? '', obj, { object: true }) && Object.values(elementFields(b)).flat().some((x) => same(x, fld, { object: true })));
  }
  if (type === 'recordTypes') return same(obj, c.object, { object: true }) && same(fld, c.recordType);
  // The persona's own profile by its file name, which is its label or (c.profileName) the org's name for a standard one.
  if (type === 'profiles') return [c.persona.profile, c.profileName].some((n) => n != null && fileNamed(obj, n));
  if (type === 'permissionsetgroups') return c.persona.permissionSets.some((n) => same(obj, n));
  if (type === 'mutingpermissionsets') return (c.mutes ?? []).some((n) => same(obj, n));
  // A member of a group the persona names counts too: personaGrants reads its branch file.
  if (type === 'permissionsets') return [...c.persona.permissionSets, ...(c.members ?? [])].some((n) => same(obj, n));
  // A page check reads its own FlexiPage only, and a pageRequired check with one reads no layout.
  if (type === 'flexipages') return c.flexiPage != null && same(obj, c.flexiPage);
  if (type === 'layouts' && c.kind === 'pageRequired') return c.flexiPage == null;
  if (c.kind === 'classAccess' && c.class != null && k.startsWith('classes/')) return same(classOf(k), c.class);
  // A classless one reads the classes its covered bundles import.
  if (c.kind === 'classAccess' && k.startsWith('classes/')) return c.covers.some((b) => b.startsWith('lwc/') && apexImports(proj, b).some((x) => same(x, classOf(k))));
  // A deleted bundle has no imports left to match, so it stays covered and fails as deleted.
  if (c.kind === 'classAccess' && c.class != null && k.startsWith('lwc/')) { const n = apexImports(proj, k); return !liveBundle(proj, k) || (n.length > 0 && n.every((x) => same(x, c.class))); }
  return true;
};

// An @AuraEnabled method: the annotation, other annotations, then declaration words up to static; comments go in one pass. A property is not one.
// ponytail: a string holding /* or // is read as a comment start.
const auraMethod = (src) => /@AuraEnabled(\s*\([^)]*\))?(\s*@\w+(\s*\([^)]*\))?)*[^;{(@]*\bstatic\b/i.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ''));

// The bundle folder holding code (.js, .ts or .html) in the first package directory that has one: a leftover code-less folder in an earlier one is skipped.
const liveBundle = (proj, key) => {
  for (const d of proj.dirs) {
    const dir = resolveCI({ ...proj, dirs: [d] }, key);
    if (dir && fs.statSync(dir).isDirectory() && fs.readdirSync(dir).some((f) => /\.(js|ts|html)$/.test(f))) return dir;
  }
  return null;
};

// The Apex classes an LWC bundle imports on the branch: Class.method is Class, ns.Class.method is ns__Class.
// Read once per bundle per project load: a run asks many times and its files do not change.
const importsSeen = new WeakMap();
function apexImports(proj, bundle) {
  const seen = importsSeen.get(proj) ?? importsSeen.set(proj, new Map()).get(proj);
  if (!seen.has(bundle)) seen.set(bundle, readImports(proj, bundle));
  return seen.get(bundle);
}
function readImports(proj, bundle) {
  const dir = liveBundle(proj, bundle);
  if (!dir) return [];
  // A line comment is skipped; a block comment is not.
  const code = (f) => readIn(path.join(dir, f), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  const found = fs.readdirSync(dir).filter((f) => /\.[jt]s$/.test(f)).flatMap((f) => [...code(f).matchAll(/@salesforce\/apex(?:Continuation)?\/([\w.]+)\.\w+['"]/g)].map((m) => m[1].replace('.', '__')));
  return [...new Set(found)];
}

// Why a ref is refused, else null: git reads a leading - as an option, and --output writes a file.
const refRefused = (ref) => (ref.startsWith('-') ? `since must be a git ref, not an option: ${ref}` : null);
// What --since counts as changed, for verify and replay: commits from the merge base, uncommitted edits, and untracked
// files git does not ignore, relative to root. A rename gives both paths, and -z keeps a path git would quote as it is.
function changedFiles(ref, root, git) {
  if (refRefused(ref)) throw new Usage(`--${refRefused(ref)}`);
  const paths = (...args) => git(['-C', root, ...args]).split('\0').filter(Boolean);
  const diff = (range) => paths('diff', '-z', '--name-only', '--no-renames', '--relative', range);
  return [...new Set([...diff(`${ref}...HEAD`), ...diff('HEAD'), ...paths('ls-files', '-z', '--others', '--exclude-standard')])];
}

// Passed, failed, errored: one word per result, the line a reader scans; a PASS or FAIL ends its detail with its evidence tag.
const fmt = (r) => [r.status === 'handoff' ? 'NEEDS BROWSER' : r.status.toUpperCase(), r.check, r.name, r.error, r.detail && `(${r.detail})`, r.evidence && `[${r.evidence}]`, r.status !== 'pass' && r.requirement && `(requirement: ${r.requirement})`].filter(Boolean).join(' ');
// verified: the platform answered (runAs, or a grant read from the org); predicted: a branch file or metadata worked it out.
// Only a PASS or FAIL answers, so an ERROR or a NEEDS BROWSER line carries no tag.
const tagged = (r, evidence) => (['pass', 'fail'].includes(r.status) ? { ...r, evidence } : r);
const sourced = (branch) => (branch ? 'predicted' : 'verified');

// Apex string literal: backslash, single quote and newlines escaped.
const aq = (v) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;
const apexValue = (v) => {
  if (v === null) return 'null';
  // put() takes an Integer for an Integer field and refuses a Decimal there (measured), so an integer stays one.
  // The real int32 range, -2^31 included: its Long form is refused for an Integer field. The minimum goes through valueOf, as -2147483648 alone parses as a Long.
  if (typeof v === 'number') return Number.isInteger(v) && v >= -2147483648 && v <= 2147483647 ? (v === -2147483648 ? `Integer.valueOf('${v}')` : String(v)) : Number.isSafeInteger(v) ? `${v}L` : `Decimal.valueOf(${aq(v)})`;
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'string') return aq(v);
  if (v.date) return `Date.valueOf(${aq(v.date)})`;
  return `(Datetime) JSON.deserialize(${aq(`"${v.datetime}"`)}, Datetime.class)`;
};

// What verify can do with a flow, read from the branch's file: an Apex-started autolaunched flow, a record-triggered flow fired by an insert, or a hand-off with its reason.
function flowPlan(xml) {
  const one = (src, tag) => block(src, tag)[0]?.trim() || undefined;
  const type = one(xml, 'processType');
  const start = block(xml, 'start')[0] ?? '';
  const trigger = one(start, 'triggerType');
  const when = one(start, 'recordTriggerType');
  const object = one(start, 'object');
  const status = one(xml, 'status');
  if (type === 'Flow') return { status, hand: 'a screen flow: Flow.Interview.start() refuses it ("Start can\'t be called on a flow with the process type Screen Flow."), so the browser layer owns it' };
  // An asynchronous or scheduled path, or a Pause, runs after the act's transaction, and badChecks refuses an act that calls Test.stopTest() to flush it, in any case and through a local named test.
  const later = /<scheduledPaths>/.test(xml) ? 'an asynchronous or scheduled path' : /<waits>/.test(xml) ? 'a Wait element' : null;
  // carry: its immediate path still runs on the insert a record check makes, so the validate must hold it though no flow check runs it.
  const carry = ['RecordBeforeSave', 'RecordAfterSave'].includes(trigger) && ['Create', 'CreateAndUpdate'].includes(when);
  if (later) return { status, carry, hand: `a flow with ${later}: its work runs after the transaction that verify's cases end in, so the browser layer or a flow test owns it` };
  if (type === 'AutoLaunchedFlow' && !trigger) return { status, shape: 'auto' };
  const record = ['RecordBeforeSave', 'RecordAfterSave'].includes(trigger) && object;
  // The object goes into generated Apex and SOQL, so it is a plain API name like the check's own object.
  if (record && !FIELD.test(object)) return { status, error: `the flow's trigger object ${JSON.stringify(object)} is not a plain API name, so verify cannot put it in generated Apex` };
  if (record && ['Create', 'CreateAndUpdate'].includes(when)) return { status, shape: 'record', object };
  if (record) return { status, hand: `a record-triggered flow on ${when ?? 'an unknown event'} only: verify saves a new record, which does not fire it` };
  const kind = [type, trigger].filter(Boolean).join(' ');
  return { status, hand: `${kind ? `a ${kind} flow` : 'a flow with no process type and no trigger'}: verify runs autolaunched and record-triggered flows only` };
}

// A branch flow's status for a message; a file with no status deploys as Draft (Metadata API, Flow type).
const statusLabel = (status) => (status ? `status ${status}` : 'no status (it deploys as Draft)');

// A flow check as the apex check that runs it, or why it cannot run. The act is generated; the asserts still come from expect.
// Measured on a scratch org (finding-2026-11-10-flow-probe): Apex runs a flow with system access, so the persona limits the DML, not the flow;
// and a validate tests a changed flow only when the branch says Active.
function flowCheck(c, proj, items) {
  const xml = flowXml(proj, c.flow);
  if (xml == null) return { status: 'error', error: `no flows/${c.flow}.flow-meta.xml in the project, so verify cannot tell what kind of flow it is` };
  const p = flowPlan(xml);
  if (p.error) return { status: 'error', error: p.error };
  if (p.hand) return { status: 'handoff', error: p.hand };
  // badChecks refuses this only when it was given the project; here the flow is always read.
  if (p.shape === 'record' && c.cases.some((k) => k.record != null)) return { status: 'error', error: `flows/${c.flow} saves its own record: give input and expect.returns, not record` };
  if (items.has(`flows/${c.flow}`) && p.status !== 'Active') return { status: 'error', error: `flows/${c.flow} has ${statusLabel(p.status)} on the branch, so this check is stale: a validate tests an Active flow only, and the persona would run the org's version. Update or remove the check if the branch turns the flow off on purpose` };
  const reads = 'String.valueOf(input.get(\'__reads\'))';
  // A managed flow is found by the namespace overload, createInterview(namespace, name, inputs): the project's namespace, as a flow's API name holds no __.
  const ns = proj.namespace;
  const bare = c.flow;
  // A put fails on the check's own field name or value, never for lack of access (measured), so it is SETUP.
  const puts = (put) => `try { for (String k : input.keySet()) { ${put} } } ${SETUP}`;
  const act = p.shape === 'auto'
    ? ["Map<String,Object> ins = new Map<String,Object>();", "for (String k : input.keySet()) { if (!k.startsWith('__')) ins.put(k, input.get(k)); }",
      'SObject rec = null;',
      // The record is set up in system mode, as the persona is not what is being checked there; its id is the flow's recordId.
      "if (input.get('__object') != null) { rec = Schema.getGlobalDescribe().get((String) input.get('__object')).newSObject(); " + puts("if (k.startsWith('__f.')) rec.put(k.substring(4), input.get(k));") + " insert as system rec; ins.put('recordId', rec.Id); }",
      `Flow.Interview i = Flow.Interview.createInterview(${ns ? `${aq(ns)}, ` : ''}${aq(bare)}, ins);`, 'i.start();', 'Map<String,Object> got = new Map<String,Object>();',
      `for (String o : ${reads}.split(',')) { if (o != '') got.put(o, i.getVariableValue(o)); }`,
      "String rf = String.valueOf(input.get('__rf'));",
      "if (rec != null && rf != '') { Id rid = rec.Id; SObject back = Database.query('SELECT ' + rf + ' FROM ' + input.get('__object') + ' WHERE Id = :rid', AccessLevel.SYSTEM_MODE); for (String o : rf.split(',')) got.put('record.' + o, back.get(o)); }",
      'return got;'].join('\n')
    : [`SObject r = Schema.getGlobalDescribe().get('${p.object}').newSObject();`, puts("if (!k.startsWith('__')) r.put(k, input.get(k));"),
      'insert r;', 'Id rid = r.Id;', 'Map<String,Object> got = new Map<String,Object>();', `String q = ${reads};`,
      `if (q != '') { SObject back = Database.query('SELECT ' + q + ' FROM ${p.object} WHERE Id = :rid', AccessLevel.SYSTEM_MODE); for (String o : q.split(',')) got.put(o, back.get(o)); }`, 'return got;'].join('\n');
  // The act reads what each case names back into one map, and expect.returns of the apex check is that map.
  const cases = c.cases.map((k) => {
    const rec = k.record == null ? {} : { __object: c.object, ...Object.fromEntries(Object.entries(k.record).map(([f, v]) => [`__f.${f}`, v])), __rf: Object.keys(k.expect.record ?? {}).join(',') };
    const want = { ...k.expect.returns, ...Object.fromEntries(Object.entries(k.expect.record ?? {}).map(([f, v]) => [`record.${f}`, v])) };
    return { name: k.name, input: { ...k.input, __reads: Object.keys(k.expect.returns ?? {}).join(','), ...rec }, expect: 'throws' in k.expect ? k.expect : { returns: want } };
  });
  return { apex: { ...c, kind: 'apex', act, cases }, note: p.shape === 'auto' ? 'the flow ran with system access, not the persona\'s' : null };
}

// What a fault of the check itself ends in, for each persona: an ERROR, not an answer.
const SETUP = "catch (Exception e) { System.assert(false, 'SETUP: ' + e.getMessage()); }";
// The one test class a run deploys: a method per case, each building its persona and saving as it, or calling the act, under runAs.
// A permission set name is a PermissionSet first, else a PermissionSetGroup; a name found in neither fails, named.
// A group's own set shares its name and is not assignable: skipped by PermissionSetGroupId, as Type Session is also a plain set's.
function generate(checks, namespace = null) {
  const methods = new Map();
  const body = [];
  const spans = [];
  // A grants check's cases are its verbs.
  const casesOf = (c) => (c.kind === 'grants' ? Object.entries(c.expect).map(([verb, want]) => ({ name: `${verb} ${c.field ? `${c.object}.${c.field}` : c.object}`, verb, want })) : c.cases);
  checks.forEach((c, i) => casesOf(c).forEach((k, j) => {
    const m = `c${i}_${j}`;
    methods.set(m, { check: c.id, name: k.name });
    if (c.kind === 'grants') {
      const what = `${k.verb} ${c.field ? `${c.object}.${c.field}` : c.object}`;
      const fail = k.want ? `${whoOf(c)} cannot ${what}` : `${whoOf(c)} can ${what}, the requirement says not`;
      body.push(`    @IsTest static void ${m}() {
        User u = persona(${aq(c.persona.profile)}, new List<String>{${c.persona.permissionSets.map(aq).join(', ')}});
        String no = denied(u, ${aq(c.object)}, ${c.field ? aq(c.field) : 'null'}, ${aq(k.verb)});
        if ((no == null) != ${k.want}) System.assert(false, ${aq(fail)}${k.want ? ' + no' : ''});
    }`);
      return;
    }
    if (c.kind === 'apex') {
      // The act is code, inserted as written; the asserts are the generator's, from expect.
      if (j === 0) {
        // Where the act sits in the body, in lines before it: the range is fixed here, not searched for later.
        spans.push({ check: c.id, before: body.length ? body.join('\n').split('\n').length : 0, size: c.act.split('\n').length + 2 });
        body.push(`    static Object act_c${i}(Map<String,Object> input) {\n${c.act}\n    }`);
      }
      const input = Object.entries(k.input || {}).map(([f, v]) => `${aq(f)} => ${apexValue(v)}`).join(', ');
      // Contains, not equals, for a throw: platform messages carry prefixes.
      const want = 'returns' in k.expect
        ? ["        System.assert(threw == null, 'expected a return, but it threw ' + threw);",
          '        Object have;',
          "        try { have = JSON.deserializeUntyped(JSON.serialize(got)); } catch (Exception ex) { System.assert(false, 'SETUP: returned a value JSON cannot serialize: ' + ex.getMessage()); }",
          `        Object want = JSON.deserializeUntyped(${aq(JSON.stringify(k.expect.returns))});`,
          "        if (!same(have, want)) System.assert(false, 'expected ' + JSON.serialize(want) + ', got ' + JSON.serialize(have));"].join('\n')
        : [`        if (threw == null) System.assert(false, 'expected a throw, but it returned ' + String.valueOf(got));`,
          `        if (!threw.contains(${aq(k.expect.throws)})) System.assert(false, 'expected an error containing ' + ${aq(k.expect.throws)} + ', got: ' + threw);`].join('\n');
      body.push(`    @IsTest static void ${m}() {
        User u = persona(${aq(c.persona.profile)}, new List<String>{${c.persona.permissionSets.map(aq).join(', ')}});
        Map<String,Object> input = new Map<String,Object>{${input}};
        Object got;
        String threw = null;
        System.runAs(u) {
            try { got = act_c${i}(input); } catch (Exception e) { threw = e.getTypeName() + ': ' + e.getMessage(); }
        }
${want}
    }`);
      return;
    }
    const puts = Object.entries(k.fields).map(([f, v]) => `            rec.put(${aq(f)}, ${apexValue(v)});`);
    const want = k.expect.saves
      ? "        System.assert(res.isSuccess(), 'expected a save, got: ' + msgs);"
      : ["        System.assert(!res.isSuccess(), 'expected a rejection, but it saved');",
        `        Boolean hit = false;\n        for (Database.Error e : res.getErrors()) { if (e.getMessage().equals(${aq(k.expect.error)})) hit = true; }`,
        `        System.assert(hit, 'expected the error "' + ${aq(k.expect.error)} + '", got: ' + msgs);`].join('\n');
    body.push(`    @IsTest static void ${m}() {
        User u = persona(${aq(c.persona.profile)}, new List<String>{${c.persona.permissionSets.map(aq).join(', ')}});
        Schema.SObjectType t = Schema.getGlobalDescribe().get(${aq(c.object)});
        System.assertNotEquals(null, t, 'SETUP: object not found: ' + ${aq(c.object)});
        SObject rec = t.newSObject();
        try {
${puts.join('\n')}
        } ${SETUP}
        Database.SaveResult res;
        // USER_MODE stays explicit, so the check holds whatever API version the class deploys at.
        System.runAs(u) { res = Database.insert(rec, false, AccessLevel.USER_MODE); }
        List<String> errs = new List<String>();
        for (Database.Error e : res.getErrors()) {
            String f = e.getFields().isEmpty() ? '' : '[' + String.join(e.getFields(), ', ') + ']';
            errs.add('"' + e.getMessage() + '" (' + String.valueOf(e.getStatusCode()) + (f == '' || e.getMessage().contains(f) ? '' : ' ' + f) + ')');
        }
        String msgs = String.join(errs, ' | ');
${want}
    }`);
  }));
  // Compares an untyped tree by value: numbers as Decimals, maps by key set, lists in order, the rest by equals.
  const same = checks.some((c) => c.kind === 'apex') ? `    static Decimal dec(Object n) { return n instanceof Double ? Decimal.valueOf((Double) n) : Decimal.valueOf(String.valueOf(n)); }
    static Boolean isNum(Object n) { return n instanceof Integer || n instanceof Long || n instanceof Decimal || n instanceof Double; }
    static Boolean same(Object a, Object b) {
        if (a == null || b == null) return a == b;
        if (isNum(a) && isNum(b)) return dec(a) - dec(b) == 0;
        if (a instanceof Map<String,Object> && b instanceof Map<String,Object>) {
            Map<String,Object> x = (Map<String,Object>) a;
            Map<String,Object> y = (Map<String,Object>) b;
            if (!x.keySet().equals(y.keySet())) return false;
            for (String k : x.keySet()) { if (!same(x.get(k), y.get(k))) return false; }
            return true;
        }
        if (a instanceof List<Object> && b instanceof List<Object>) {
            List<Object> x = (List<Object>) a;
            List<Object> y = (List<Object>) b;
            if (x.size() != y.size()) return false;
            for (Integer i = 0; i < x.size(); i++) { if (!same(x[i], y[i])) return false; }
            return true;
        }
        return a.equals(b);
    }
` : '';
  // Existence is read outside runAs (the field map lists a field whatever its FLS, measured); the verbs as the persona,
  // whose describe may lack an object it cannot see. Null when granted, else what follows the FAIL's verb.
  const denied = checks.some((c) => c.kind === 'grants') ? `    static String denied(User u, String obj, String fld, String verb) {
        System.assertNotEquals(null, Schema.getGlobalDescribe().get(obj), 'SETUP: object not found: ' + obj);
        System.assert(fld == null || Schema.getGlobalDescribe().get(obj).getDescribe().fields.getMap().containsKey(fld), 'SETUP: field not found: ' + obj + '.' + fld);
        Boolean o = false;
        Boolean fl = true;
        System.runAs(u) {
            Schema.SObjectType t = Schema.getGlobalDescribe().get(obj);
            if (t != null) {
                Schema.DescribeSObjectResult d = t.getDescribe();
                o = verb == 'create' ? d.isCreateable() : verb == 'delete' ? d.isDeletable() : verb == 'edit' ? d.isUpdateable() : d.isAccessible();
                Schema.SObjectField f = fld == null ? null : d.fields.getMap().get(fld);
                if (fld != null) { Schema.DescribeFieldResult x = f?.getDescribe(); fl = x != null && (verb == 'edit' ? x.isUpdateable() : x.isAccessible()); }
            }
        }
        return !fl ? '' : !o && fld != null ? ': it cannot ' + verb + ' ' + obj : !o ? '' : null;
    }
` : '';
  const head = `@IsTest
private class SfTesterVerifyTest {
    static User persona(String profileName, List<String> names) {
        String projNs = ${namespace ? aq(namespace) : 'null'};
        List<Profile> profiles = [SELECT Id FROM Profile WHERE Name = :profileName WITH SYSTEM_MODE];
        System.assertEquals(1, profiles.size(), 'SETUP: profile not found: ' + profileName);
        String un = 'vp' + Crypto.getRandomInteger() + '@verify.probe';
        User usr = new User(ProfileId = profiles[0].Id, Username = un, Email = un, LastName = 'Probe', Alias = 'vprobe',
            TimeZoneSidKey = 'GMT', LocaleSidKey = 'en_US', EmailEncodingKey = 'UTF-8', LanguageLocaleKey = 'en_US');
        // Setup runs in system mode: from API 67.0 the default would need the deploying user's setup permissions.
        System.runAs(new User(Id = UserInfo.getUserId())) {
            try { insert as system usr; } catch (DmlException e) { System.assert(false, 'SETUP: ' + e.getMessage()); }
            List<PermissionSetAssignment> a = new List<PermissionSetAssignment>();
            List<String> psgs = new List<String>();
            for (String full : names) {
                String ns = null;
                String nm = full;
                Integer i = full.indexOf('__');
                if (i > 0) { ns = full.substring(0, i); nm = full.substring(i + 2); }
                String nsFilter = ns != null ? ' AND NamespacePrefix = :ns' : projNs == null ? ' AND NamespacePrefix = null' : ' AND (NamespacePrefix = null OR NamespacePrefix = :projNs)';
                List<PermissionSet> sets = Database.query('SELECT Id FROM PermissionSet WHERE Name = :nm' + nsFilter + ' AND IsOwnedByProfile = false AND PermissionSetGroupId = null ORDER BY NamespacePrefix NULLS FIRST LIMIT 1', AccessLevel.SYSTEM_MODE);
                if (!sets.isEmpty()) { a.add(new PermissionSetAssignment(AssigneeId = usr.Id, PermissionSetId = sets[0].Id)); continue; }
                List<PermissionSetGroup> groups = Database.query('SELECT Id FROM PermissionSetGroup WHERE DeveloperName = :nm' + nsFilter + ' ORDER BY NamespacePrefix NULLS FIRST LIMIT 1', AccessLevel.SYSTEM_MODE);
                // An unprefixed name stays exact; a managed set or group of that name is only named back, once.
                // A muting set is never a persona's set: say so rather than not found.
                if (groups.isEmpty()) System.assert([SELECT Id FROM MutingPermissionSet WHERE DeveloperName = :nm WITH SYSTEM_MODE LIMIT 1].isEmpty(), 'SETUP: permission set or group not found: ' + full + '; it is a muting set, name its group');
                if (ns == null && groups.isEmpty()) {
                    Set<String> named = new Set<String>();
                    for (PermissionSet m : [SELECT NamespacePrefix FROM PermissionSet WHERE Name = :nm AND NamespacePrefix != null AND IsOwnedByProfile = false WITH SYSTEM_MODE]) named.add(m.NamespacePrefix + '__' + nm);
                    for (PermissionSetGroup m : [SELECT NamespacePrefix FROM PermissionSetGroup WHERE DeveloperName = :nm AND NamespacePrefix != null WITH SYSTEM_MODE]) named.add(m.NamespacePrefix + '__' + nm);
                    System.assert(named.isEmpty(), 'SETUP: permission set or group not found: ' + full + '; did you mean ' + String.join(new List<String>(named), ' or ') + '?');
                }
                System.assert(!groups.isEmpty(), 'SETUP: permission set or group not found: ' + full);
                a.add(new PermissionSetAssignment(AssigneeId = usr.Id, PermissionSetGroupId = groups[0].Id));
                psgs.add(groups[0].Id);
            }
            // A group's aggregate is recalculated here, so it holds the members the payload carries.
            if (!psgs.isEmpty()) Test.calculatePermissionSetGroup(psgs);
            try { insert as system a; } catch (DmlException e) { System.assert(false, 'SETUP: ' + e.getMessage()); }
        }
        return usr;
    }
${same}${denied}`;
  const apex = `${head}${body.join('\n')}\n}\n`;
  // Each act's line range in the class, so a compile error maps back to its check.
  const base = head.split('\n').length - 1;
  const acts = spans.map((x) => ({ check: x.check, from: base + x.before + 1, to: base + x.before + x.size }));
  return { apex, methods, acts };
}

// The payload: its own sfdx project holding the generated class and every changed rule, field and class, so
// the validate tests the branch, not the org.
function payload(dir, proj, apex, files) {
  const base = path.join(dir, 'force-app', 'main', 'default');
  fs.mkdirSync(path.join(base, 'classes'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: proj.apiVersion }));
  fs.writeFileSync(path.join(base, 'classes', 'SfTesterVerifyTest.cls'), apex);
  fs.writeFileSync(path.join(base, 'classes', 'SfTesterVerifyTest.cls-meta.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>${proj.apiVersion}</apiVersion><status>Active</status></ApexClass>\n`);
  for (const f of files) {
    const from = path.join(proj.root, f.file);
    const to = path.join(base, f.rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, readIn(from));
  }
}

// The CLI can print an update warning before the JSON.
const parse = (out) => JSON.parse(out.slice(out.indexOf('{')));
const list = (x) => [].concat(x || []);
// The signal stops the validate on Ctrl-C, so the temp folder's finally still runs.
// ponytail: the org's check-only deploy keeps running after the local sf dies; cancelling needs --async and a job id.
const execSf = (args, { cwd, signal }) => new Promise((resolve, reject) => {
  // sf waits for its log file's writer before it exits (measured: 0.35 s a call), so the log is off unless SF_DISABLE_LOG_FILE says otherwise.
  execFile('sf', args, { cwd, signal, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, SF_DISABLE_LOG_FILE: process.env.SF_DISABLE_LOG_FILE || 'true' } }, (e, out) => (e && !out ? reject(e) : resolve(out)));
});

// A stop or a bug in this code keeps its own message, also as the cause of a cancelled validate's: only the org or the CLI failing is "did not answer".
const bug = (e) => e instanceof TypeError || e instanceof ReferenceError;
const noAnswer = (e, signal, label = 'validate did not answer') => (signal?.aborted || bug(e) || bug(e?.cause) ? e : new Error(`${label}: ${String(e.message).slice(0, 300)}`));
// The sf route: a check-only validate of the payload folder, and its report when the validate failed. Its test level and time limit are
// ranlog.VALIDATE, the ones ranlog.validate sends over SOAP for --cascade.
async function sfReport(sf, { org, dir, signal, tests }) {
  let env;
  try { env = parse(await sf(['project', 'deploy', 'validate', '--source-dir', 'force-app', '--test-level', ranlog.VALIDATE.testLevel, ...tests.flatMap((n) => ['--tests', n]), '-o', org, '--wait', String(ranlog.VALIDATE.minutes), '--json'], { cwd: dir, signal })); } catch (e) { throw noAnswer(e, signal); }
  const id = env.result?.id || env.data?.deployId;
  if (!id) throw new Error(`${env.name || 'validate'}: ${env.message}`);
  // A validate that succeeded prints the whole deploy result, the one report reads again; a failed one prints only its id.
  const got = env.result;
  if (env.status === 0 && got?.done === true && got.status === 'Succeeded' && got.details?.runTestResult) return { ...got, id };
  try { return { ...parse(await sf(['project', 'deploy', 'report', '--job-id', id, '-o', org, '--json'], { cwd: dir, signal })).result, id }; } catch (e) { throw noAnswer(e, signal, `report ${id} did not answer`); }
}

// The --cascade route: the payload converted to metadata format and sent as one check-only validate over SOAP,
// whose answer carries the tests' debug log. A failed convert is the payload's fault, never the org's.
async function soapReport(sf, { s, dir, signal, tests, cas }) {
  let out;
  try { out = parse(await sf(['project', 'convert', 'source', '--source-dir', 'force-app', '--output-dir', 'mdapi', '--json'], { cwd: dir, signal })); } catch (e) { throw signal?.aborted ? e : new Error(`convert failed: ${String(e.message).slice(0, 300)}`); }
  if (out.status !== 0) throw new Error(`convert failed: ${`${out.name || ''} ${out.message || ''}`.trim()}`);
  const md = path.join(dir, 'mdapi');
  const files = Object.fromEntries(filesUnder(md).map((f) => [path.relative(md, f).split(path.sep).join('/'), readIn(f)]));
  try { return await ranlog.validate({ s, files, tests, signal, post: cas.post, sleep: cas.sleep }); } catch (e) { throw noAnswer(e, signal); }
}

// Each method's verdict from a check-only validate's report, or from the error that stopped it: { methodName: { status, error } }.
function validate(methods, { rep, err, acts = [] }) {
  const all = (error) => new Map([...methods.keys()].map((m) => [m, { status: 'error', error }]));
  if (err) return all(err);
  const id = rep.id;
  const broken = list(rep?.details?.componentFailures);
  if (broken.length) {
    const text = (b) => `${b.fullName || b.fileName || b.componentType}: ${b.problem ?? ''}`;
    // The line of a compile error, from the failure or the (line:col) the problem ends in.
    const lineOf = (b) => Number(b.lineNumber ?? String(b.problem).match(/\((\d+):\d+\)\s*$/)?.[1]);
    const mapped = broken.flatMap((b) => { const a = (/^(\w+__)?SfTesterVerifyTest$/.test(b.fullName ?? '') || /(^|[\\/])SfTesterVerifyTest\.cls$/.test(b.fileName ?? '')) && acts.find((x) => lineOf(b) >= x.from && lineOf(b) <= x.to); return a ? [[a.check, text(b)]] : []; });
    // Every failure must map; two in one act join under that check.
    if (!mapped.length || mapped.length < broken.length) return all(broken.map(text).join('; '));
    const culprit = new Map();
    for (const [check, msg] of mapped) culprit.set(check, culprit.has(check) ? `${culprit.get(check)}; ${msg}` : msg);
    return new Map([...methods].map(([m, { check }]) => [m, { status: 'error', error: culprit.get(check) ?? `the generated class did not compile because of check ${[...culprit.keys()].join(', ')}` }]));
  }
  const ran = rep?.details?.runTestResult;
  if (!ran) return all(`validate ${id} ended ${rep?.status} with no test result`);
  // A failure row is the generated class's by its name, or by one of its methods when the row has no name; any other is a carried test's.
  const ours = (x) => (x.name ? /^(\w+__)?SfTesterVerifyTest$/.test(x.name) : methods.has(x.methodName));
  const carried = list(ran.failures).filter((x) => !ours(x));
  const warns = list(ran.codeCoverageWarnings).map((w) => w.message);
  // A deploy that failed with no test failing (a coverage failure) is no verdict, whatever its methods did.
  if (rep.status !== 'Succeeded' && !list(ran.failures).length) return all(`validate ${id} ended ${rep.status}${warns.length ? `: ${warns.join('; ')}` : ''}`);
  const out = new Map();
  for (const m of methods.keys()) {
    // Only a row of ours: a carried RepoTest.c0_0 is never our c0_0.
    const ok = list(ran.successes).find((x) => ours(x) && x.methodName === m);
    const bad = list(ran.failures).find((x) => ours(x) && x.methodName === m);
    // A SETUP: failure is the persona or object not being buildable, not the requirement failing.
    const why = bad && String(bad.message ?? '').replace(/^System\.AssertException: Assertion Failed: /, '');
    out.set(m, bad ? { status: why.startsWith('SETUP: ') ? 'error' : 'fail', error: why } : ok ? { status: 'pass' } : { status: 'error', error: `no result for ${m} in ${id}` });
  }
  // Each carried failure is a row of its own beside the case rows, so it is never silent; a Failed validate's coverage warnings too.
  out.extra = [...carried.map((x) => ({ name: [x.name ?? 'a test with no name', x.methodName].filter(Boolean).join('.'), error: `carried test failed: ${x.message}` })),
    ...(rep.status !== 'Succeeded' && warns.length ? [{ name: 'coverage', error: `validate ${id} ended ${rep.status}: ${warns.join('; ')}` }] : [])];
  return out;
}

// The org's own clock for a validate, from the deploy result: queue wait, deploy and test run. Null with a date missing.
function deployTimes(rep) {
  const [made, began, ended] = ['createdDate', 'startDate', 'completedDate'].map((k) => Date.parse(rep?.[k]));
  if ([made, began, ended].some(Number.isNaN)) return null;
  const tests = Number(rep.details?.runTestResult?.totalTime) || 0;
  return { queue: began - made, deploy: Math.max(0, ended - began - tests), tests };
}
const timeLine = (t, total) => `time: ${[...['connect', 'diff', 'generate', 'validate', 'report'].filter((k) => t[k] != null)
  .map((k) => `${k} ${t[k]} ms${k === 'validate' && t.queue != null ? ` (queue ${t.queue} ms, deploy ${t.deploy} ms, tests ${t.tests} ms)` : ''}`), `total ${total} ms`].join(', ')}`;

// What a runAs PASS of each kind does not show: a test user of the profile and named sets, in a test that sees no org data.
const REAL = "real records and their sharing, a real user's role and groups";
const NOT_CHECKED = { grants: "a save, Apex class access, the page layer, record sharing, a real user's role and groups", record: `Apex class access, the page layer, ${REAL}`,
  apex: `Apex class access (runAs ignores it: pair a classAccess check), the page layer, ${REAL}`, flow: `flow access, Apex class access, the page layer, ${REAL}` };
// Every selected record and apex check's cases in one validate: one deploy, one report.
async function runRecords(checks, { s, api, proj, sf, org, since, items, live = new Set(), files = [], signal, cascade: cas, time = {} }) {
  // A flow check becomes an apex check, or a result of its own when verify cannot run that flow.
  const early = [];
  const notes = new Map();
  const run = checks.flatMap((c) => {
    // A record check only inserts, so a rule whose formula reads ISNEW, ISCHANGED or PRIORVALUE is tried on one branch only: an update would try the other.
    // Only a record check's covers is read here, so record is in runsOnCovers.
    const upd = c.kind === 'record' && c.covers.filter((k) => keyType(k) === 'validationRules').map((k) => /\b(ISNEW|ISCHANGED|PRIORVALUE)\s*\(/i.exec(block(branchFile(proj, `${k}.validationRule-meta.xml`) ?? '', 'errorConditionFormula').join('\n'))?.[1]).find(Boolean);
    if (upd) notes.set(c.id, `insert only: the rule reads ${upd.toUpperCase()}, which an update would exercise and this check does not`);
    if (c.kind === 'grants') notes.set(c.id, "the persona's describe under runAs");
    if (c.kind !== 'flow') return [c];
    const p = flowCheck(c, proj, items);
    if (!p.apex) { early.push({ check: c.id, name: c.flow, status: p.status, error: p.error }); return []; }
    if (p.note) notes.set(c.id, p.note);
    return [p.apex];
  });
  if (!run.length) return early;
  // A note on a PASS or FAIL, and on a PASS what its kind did not check (the check's own kind: a flow runs as apex).
  const kindOf = new Map(checks.map((c) => [c.id, c.kind]));
  const detailOf = (check, status) => {
    const d = [['pass', 'fail'].includes(status) && notes.get(check), status === 'pass' && `not checked: ${NOT_CHECKED[kindOf.get(check)]}`].filter(Boolean).join('; ');
    return d ? { detail: d } : {};
  };
  const t0 = performance.now();
  const { apex, methods, acts } = generate(run, proj.namespace);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tester-verify-'));
  try {
    // Every changed rule and field goes in, covered or not, and the sets grants personas name, so runAs answers with the
    // branch's grants; so does a flow verify can run or one that fires on create. Layouts, pages and other flows could fail it.
    // The org's latest API version: from 67.0 Apex runs in user context, so runAs enforces the persona's CRUD and FLS.
    const apiVersion = s.orgApiVersion;
    // Every changed class goes in with the branch's tests that name one, so the repo's own tests supply the coverage.
    const carry = carriedClasses(proj, files);
    const sent = [...items.values()].flat().filter((x) => !x.deleted && ['fields', 'validationRules', 'flows'].includes(x.type));
    // Gone from its place since the run read the diff: the org's old copy would answer for it, so no check here has a verdict.
    const left = [...[...live].filter((n) => !carry.live.includes(n)).map((n) => `classes/${n}`), ...sent.filter((x) => !fs.existsSync(path.join(proj.root, x.file))).map((x) => x.key)];
    if (left.length) {
      const all = validate(methods, { err: `${left.join(', ')} moved or was deleted while verify ran, so the org's copy would answer: run verify again` });
      return [...early, ...[...methods].map(([m, { check, name }]) => ({ check, name, ...all.get(m) }))];
    }
    const classes = [...carry.live, ...carry.tests].flatMap((n) => ['.cls', '.cls-meta.xml']
      .map((ext) => [classFile(proj, n, ext), ext]).filter(([f]) => f).map(([f, ext]) => ({ file: path.relative(proj.root, f), rel: `classes/${n}${ext}` })));
    // Under since, only a changed set or group file goes in.
    const sets = await personaSets(run, proj, { since, changed: new Set(files.map((x) => itemOf(x, proj)?.key)) }, queryOf(s, api, signal));
    for (const c of checks) {
      const lost = c.kind === 'grants' ? c.persona.permissionSets.filter((n) => sets.missed.has(n)) : [];
      for (const n of lost) notes.set(c.id, `${notes.get(c.id)}; ${n}'s group members could not be read (${sets.missed.get(n)}), so runAs used the org's copy of them`);
    }
    payload(dir, { ...proj, apiVersion }, apex, [...sent.filter((x) => x.type !== 'flows' || ((p) => p.shape || p.carry)(flowPlan(readIn(path.join(proj.root, x.file), 'utf8')))), ...sets.files, ...classes]);
    const tests = ['SfTesterVerifyTest', ...carry.tests];
    const report = cas ? () => soapReport(sf, { s, dir, signal, tests, cas }) : () => sfReport(sf, { org, dir, signal, tests });
    let rep;
    let err;
    const t1 = performance.now();
    time.generate = Math.round(t1 - t0); // the run's times, which its last-but-one line prints
    try { rep = await report(); } catch (e) { err = e.message; }
    // A carried set that fails the deploy (it names a field, tab or class the org lacks): once more without the sets,
    // so the other checks keep a verdict. rep and err are the second run's; only the failed sets' personas lose theirs.
    const carried = new Map(sets.files.map((f) => [f.name.toLowerCase(), f]));
    const nameOf = (b) => String(b.fullName ?? path.basename(String(b.fileName ?? '')).replace(/\..*$/, '')).toLowerCase();
    // A set's or group's failure only: a flow or class can share a set's name.
    const setFails = list(rep?.details?.componentFailures).filter((b) => (!b.componentType || /^PermissionSet(Group)?$/.test(b.componentType)) && carried.has(nameOf(b)));
    const lostSets = new Map();
    if (setFails.length) {
      const whyOf = new Map(setFails.map((b) => [nameOf(b), `${b.fullName ?? b.fileName}: ${b.problem ?? ''}`]));
      const dropped = new Set();
      for (const f of sets.files) {
        fs.rmSync(path.join(dir, 'force-app', 'main', 'default', f.rel), { force: true });
        for (const by of f.from) if (whyOf.has(f.name.toLowerCase())) lostSets.set(by, whyOf.get(f.name.toLowerCase())); else dropped.add(by);
      }
      // A valid set dropped with them: its persona keeps a verdict, on the org's copy, and says so.
      const failedNames = setFails.map((b) => b.fullName ?? b.fileName).join(', ');
      for (const c of checks.filter((x) => x.kind === 'grants')) {
        for (const n of c.persona.permissionSets.filter((x) => dropped.has(x) && !lostSets.has(x))) notes.set(c.id, `${notes.get(c.id)}; ${n} was not carried (${failedNames} failed the validate), so runAs used the org's copy of it`);
      }
      fs.rmSync(path.join(dir, 'mdapi'), { recursive: true, force: true });
      rep = undefined;
      err = undefined;
      try { rep = await report(); } catch (e) { err = e.message; }
    }
    time.validate = Math.round(performance.now() - t1);
    Object.assign(time, deployTimes(rep));
    const got = validate(methods, { rep, err, acts });
    const text = rep?.debugLog;
    const seen = text ? ranlog.parseLog(text, 'SfTesterVerifyTest', proj.namespace ?? s.orgNamespace ?? null) : null;
    // Tests ran per the report itself: a SETUP failure or a coverage failure ran them, yet every verdict is an error.
    // A log naming no case is no log, unless tests ran and it was cut: then the carried tests may have filled it.
    const ranTests = Number(rep?.details?.runTestResult?.numTestsRun) > 0;
    const logged = !!seen && (Object.keys(seen.tests).length > 0 || (seen.truncated && ranTests));
    const noLog = cas && !logged && ranTests;
    const rows = [...methods].map(([m, { check, name }]) => {
      const t = seen?.tests[`SfTesterVerifyTest.${m}`];
      return tagged({ check, name, ...got.get(m), ...detailOf(check, got.get(m).status), ...(t ? { t, cascade: ranlog.line(t) } : logged ? { logCut: seen.truncated, cascade: `NO LOG for this method${seen.truncated ? `: the log was cut before it${carry.tests.length ? ` (the carried tests ${carry.tests.join(', ')} share its 1 MiB)` : ''}` : ''}` } : {}) }, 'verified');
    });
    // aside: a row of the cascade itself, not a case of any check.
    if (noLog) rows.push({ check: 'cascade', name: 'run', status: 'error', error: 'the validate ran the tests and returned no debug log of them', aside: true });
    for (const x of got.extra ?? []) rows.push({ check: 'carried', ...x, status: 'error', aside: true });
    const lostOf = new Map(checks.filter((c) => c.kind === 'grants').map((c) => [c.id, c.persona.permissionSets.filter((n) => lostSets.has(n))]));
    const kept = rows.map((r) => (!lostOf.get(r.check)?.length ? r : { check: r.check, name: r.name, status: 'error',
      error: `the branch's sets of ${lostOf.get(r.check).join(', ')} failed the validate, so runAs ran without them and gives no answer: ${lostSets.get(lostOf.get(r.check)[0])}` }));
    return [...early, ...await sessionHandoffs(kept, run, { s, api, proj: { ...proj, root: dir, dirs: ['force-app'] }, branch: proj })];
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// A test cannot activate a session-based set (measured). For a persona that names one, a no on an expected grants yes goes to
// the page; so does each PASS and FAIL of a record, apex or flow case, as the test ran without the set.
// ctx.proj is the project as the validate carried it (branch: the whole one), so any other set is read from the org, as runAs did.
async function sessionHandoffs(rows, checks, ctx) {
  const { sessionBased } = require('./validity'); // at call time: validity loads the browser helpers
  const { s, api, proj } = ctx;
  const byId = new Map(checks.map((c) => [c.id, c]));
  const memo = new Map();
  const sessionOf = (c) => {
    const k = c.persona.permissionSets.join('|');
    if (!memo.has(k)) {
      memo.set(k, (async () => {
        const out = [];
        for (const full of c.persona.permissionSets) {
          const xml = ownFile(proj, setFile, full) ?? ownFile(proj, groupFile, full);
          const [row] = xml ? [] : await queryOf(s, api)(setQuery(full, proj));
          if (!xml && !row) throw new Error(`the org has no permission set or group ${full}`);
          if (xml ? sessionFile(xml) : sessionBased(row)) out.push(full);
        }
        return out;
      })());
    }
    return memo.get(k);
  };
  return Promise.all(rows.map(async (r) => {
    const c = byId.get(r.check);
    if (!c) return r;
    const verb = c.kind === 'grants' && r.name.split(' ')[0];
    if (verb ? r.status !== 'fail' || c.expect[verb] !== true : !['pass', 'fail'].includes(r.status)) return r;
    const got = r.error ?? 'the case went as expected';
    const as = (status, error) => ({ ...r, evidence: undefined, detail: verb ? undefined : r.detail, status, error }); // what ran under it stays
    let sets;
    try { sets = await sessionOf(c); } catch (e) { notUsage(e); return as('error', `${got}; whether a set is session-based could not be read: ${e.message}`); }
    if (!sets.length) return r;
    if (!verb) return as('handoff', `${got}; the test ran without the session-based ${sets.join(', ')}, which it cannot activate, so this is not the persona's answer; ${noFlow(sets)}`);
    // Only a session-based set that grants this verb can be why runAs said no; one that grants something else leaves the FAIL.
    try { sets = await sessionGrant(c, verb, ctx); } catch (e) { notUsage(e); return as('error', `${got}; whether a session-based set grants it could not be read: ${e.message}`); }
    return sets?.length ? as('handoff', `runAs cannot activate the session-based ${sets.join(', ')}, so it cannot show a grant that rests on ${sets.length > 1 ? 'them' : 'it'}; ${noFlow(sets)}`) : r;
  }));
}

// Fields and how each is held, from the XML a branch holds. Small regexes over the blocks, no XML dependency.
const layoutXml = (xml) => Object.fromEntries(block(xml, 'layoutItems').flatMap((b) => { const f = b.match(/<field>([^<]*)<\/field>/); return f ? [[unxml(f[1]), b.match(/<behavior>(\w+)<\/behavior>/)?.[1] ?? 'Edit']] : []; }));
// The same map from the org's Tooling JSON.
const layoutJson = (md) => Object.fromEntries(md.layoutSections.flatMap((x) => x.layoutColumns.flatMap((c) => c.layoutItems || [])).filter((i) => i.field).map((i) => [i.field, i.behavior ?? 'Edit']));

// The one path resolver for the branch: a path inside a package directory, under main/default or not, matched in any case
// at every segment (macOS and Linux CI differ). An exact name wins over a differently cased one. With all, every layout
// that holds it comes back as an array, not just the first.
function resolveCI(proj, rel, all = false) {
  const hits = [];
  for (const d of proj.dirs) for (const pre of rootsOf(proj, d)) {
    let at = path.join(proj.root, pre);
    for (const seg of rel.split('/')) {
      const hit = entryCI(at, seg);
      at = hit ? path.join(at, hit) : null;
      if (!at) break;
    }
    if (at) { if (!all) return at; hits.push(at); }
  }
  return all ? hits : null;
}
const branchFile = (proj, rel) => { const f = resolveCI(proj, rel); return f ? readIn(f, 'utf8') : null; };
const branchField = (proj, object, field) => branchFile(proj, `objects/${object}/fields/${field}.field-meta.xml`);
// A package folder's files (classes, flows), kept until a path in it is gone, a miss is looked up after a wait, or the carry
// scan starts: a run loads its own proj, so the index hangs on it.
const nested = new WeakMap();
const MISS_MS = 2000; // a miss sooner than this after the last walk is believed: a map names many classes no project holds
function nestedFiles(proj, folder) {
  const kept = nested.get(proj) ?? {};
  if (kept[folder]) return kept[folder];
  nested.set(proj, kept);
  let walked, bases, at;
  const again = () => { walked = new Map(); bases = folders(proj, folder); at = performance.now(); };
  again();
  const index = (base) => {
    if (!walked.has(base)) {
      const all = filesUnder(base).map((f) => [path.basename(f), f]).reverse(); // a Map keeps the last of a key
      walked.set(base, { exact: new Map(all), folded: new Map(all.map(([b, f]) => [b.toLowerCase(), f])) });
      at = performance.now();
    }
    return walked.get(base);
  };
  // The first folder that has it, where the exact name wins over a differently cased one and the first in the walk over a later one.
  const look = (b) => { for (const base of bases) { const { exact, folded } = index(base); const f = exact.get(b) ?? folded.get(b.toLowerCase()); if (f) return f; } return null; };
  // A run waits minutes on the org, so a file can move or come under it: one gone from its path is looked for again.
  const find = (b) => { const f = look(b); if (f ? fs.existsSync(f) : performance.now() - at < MISS_MS) return f; again(); return look(b); };
  return kept[folder] = { find, names: () => new Set(bases.flatMap((base) => [...index(base).exact.keys()])) };
}
const nestedFile = (proj, folder, name, ext) => nestedFiles(proj, folder).find(`${name}${ext}`);
const classFile = (proj, name, ext) => nestedFile(proj, 'classes', name, ext);
// A flow's XML by name in flows/ or a subfolder of it, as the cascade scan finds it.
const flowXml = (proj, name) => { const f = nestedFile(proj, 'flows', name, '.flow-meta.xml'); return f ? readIn(f, 'utf8') : null; };
const branchDir = (proj, rel) => resolveCI(proj, rel) !== null;
// The branch's changed classes, and the @IsTest classes whose source names one.
// With no class left to name, no class is read.
function carriedClasses(proj, files) {
  delete nested.get(proj)?.classes; // walked again here, so what the run carries is the branch as it is now
  const changed = [...new Set(files.map((f) => itemOf(f, proj)).filter((x) => x?.type === 'classes').map((x) => classOf(x.key)))];
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  const { find, names } = nestedFiles(proj, 'classes');
  // A class the branch deletes is not carried, and pulls in no test.
  const live = changed.filter((n) => find(`${n}.cls`));
  if (!live.length) return { live, tests: [] };
  const named = live.map((c) => new RegExp(`\\b${c}\\b`, 'i'));
  const key = keyList();
  const tests = [...names()].filter((b) => b.endsWith('.cls')).filter((b) => {
    const f = find(b);
    if (!f) return false; // deleted since the walk
    const src = strip(readIn(f, 'utf8', key));
    return /@IsTest\b/i.test(src) && named.some((re) => re.test(src));
  }).map((b) => path.basename(b, '.cls')).sort();
  return { live, tests };
}
// A field file that makes the field required: required true, or a master-detail, as the org's describe says.
const REQUIRED_FILE = /<required>true<\/required>|<type>MasterDetail<\/type>/;
// ns__Name as [ns, Name], or [null, Name]. nsAnd filters on a prefix and on nothing without one; nsRule is the rule for a name without one.
const splitNs = (full) => { const i = full.indexOf('__'); return i > 0 ? [full.slice(0, i), full.slice(i + 2)] : [null, full]; };
const nsAnd = (col, ns) => (ns ? ` AND ${col} = '${sq(ns)}'` : '');
// No prefix in the name means no prefix, or the project's own when it has one: an unrelated managed pkg__Foo never answers for Foo.
const nsRule = (col, ns, proj) => (ns ? nsAnd(col, ns) : proj.namespace ? ` AND (${col} = null OR ${col} = '${sq(proj.namespace)}')` : ` AND ${col} = null`);
// A branch file by its full name, else, in the project's own namespace, by the name without its ns__ prefix; rel builds the path from a name.
// The branch path for a name, else for its unprefixed own name in the project's namespace; ownFile reads it.
const ownPath = (proj, rel, full, opt) => {
  const own = ownName(proj.namespace, full, opt);
  return resolveCI(proj, rel(full)) ?? (own !== full ? resolveCI(proj, rel(own)) : null);
};
const ownFile = (proj, rel, full, opt) => { const f = ownPath(proj, rel, full, opt); return f ? readIn(f, 'utf8') : null; };
// The Ids of a user's active sets, as a subquery; more is a further AND.
const activeSets = (user, more = '') => `(SELECT PermissionSetId FROM PermissionSetAssignment WHERE AssigneeId = '${sq(user)}' AND IsActive = true${more})`;
// The profile, the app and each page a check reads, once a run.
const pageReads = new WeakMap();
const flexiPageOf = (c, proj, q) => perRun(pageReads, proj, `page ${c.flexiPage.toLowerCase()}`, () => readFlexiPage(c, proj, q));
// The check's FlexiPage: the branch file (its own prefix dropped), else the org's Metadata by DeveloperName and prefix.
async function readFlexiPage(c, proj, q) {
  const xml = ownFile(proj, (n) => `flexipages/${n}.flexipage-meta.xml`, c.flexiPage);
  if (xml) return { xml, md: null };
  const [ns, name] = splitNs(c.flexiPage);
  return { xml: null, md: (await q(`SELECT Metadata FROM FlexiPage WHERE DeveloperName = '${sq(name)}'${nsRule('NamespacePrefix', ns, proj)} ORDER BY NamespacePrefix NULLS FIRST LIMIT 1`))[0]?.Metadata };
}
// The path of an object's file from its name, for ownFile.
const objectFile = (n) => `objects/${n}/${n}.object-meta.xml`;
const setFile = (n) => `permissionsets/${n}.permissionset-meta.xml`;
const muteFile = (n) => `mutingpermissionsets/${n}.mutingpermissionset-meta.xml`;
const groupFile = (n) => `permissionsetgroups/${n}.permissionsetgroup-meta.xml`;
const ruleFile = (n) => `restrictionRules/${n}.rule-meta.xml`;
const profileFile = (n) => `profiles/${n}.profile-meta.xml`;
const targetOf = (xml) => (xml == null ? null : unxml(xml.match(/<targetEntity>([^<]*)<\/targetEntity>/)?.[1] ?? '').trim());
// A file name with the characters Salesforce escapes in it (%28) read back; one that does not decode stays as it is.
const plainName = (n) => { try { return decodeURIComponent(n); } catch { return n; } };
// A file name and a metadata name are one in any case, escaped or not.
const fileNamed = (a, b) => plainName(a).toLowerCase() === plainName(b).toLowerCase();
// A layout's XML by the name the org gives it, which can hold a character the file name escapes, a slash included.
const layoutFile = (proj, name) => {
  for (const dir of resolveCI(proj, 'layouts', true)) {
    const hit = entryCI(dir, `${name}.layout-meta.xml`, plainName);
    if (hit) return readIn(path.join(dir, hit), 'utf8');
  }
  return null;
};
// A set or group file that needs session activation; a session group's own org set says so too (Type Session, measured).
const sessionFile = (xml) => /<hasActivationRequired>true<\/hasActivationRequired>/.test(xml);
// A group component's PermissionSet as ns__Name, or Name.
const memberName = (ps) => (ps.NamespacePrefix ? `${ps.NamespacePrefix}__${ps.Name}` : ps.Name);
const sq = (v) => String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const inList = (xs) => xs.map((x) => `'${sq(x)}'`).join(',');
// A permission set by name under nsRule's name rule, a plain set (no group name) before a group's own (as runAs), then the
// unprefixed one: two groups found by one name share it, but not an id. A muting set is never one.
const setQuery = (full, proj) => { const [p, n] = splitNs(full); return `SELECT Id, Type, HasActivationRequired, PermissionSetGroup.Status FROM PermissionSet WHERE Name = '${sq(n)}'${nsRule('NamespacePrefix', p, proj)} AND IsOwnedByProfile = false ORDER BY PermissionSetGroup.DeveloperName NULLS FIRST, NamespacePrefix NULLS FIRST LIMIT 1`; };

// An unprefixed name stays exact; a managed set or group of that name is only named back, never taken.
async function didYouMean(rest, name) {
  const [sets, groups] = await Promise.all([
    rest(`SELECT NamespacePrefix FROM PermissionSet WHERE Name = '${sq(name)}' AND NamespacePrefix != null AND IsOwnedByProfile = false`),
    rest(`SELECT NamespacePrefix FROM PermissionSetGroup WHERE DeveloperName = '${sq(name)}' AND NamespacePrefix != null`)]);
  const names = [...new Set([...sets, ...groups].map((r) => `${r.NamespacePrefix}__${name}`))];
  return names.length ? `; did you mean ${names.join(' or ')}?` : '';
}

// A query as the admin at the session's version, every page, a blip tried once more: validity.queryPaged through the
// run's api. validity at call time: it loads the browser helpers. signal, if given, stops the call.
const queryOf = (s, api, signal) => require('./validity').queryPaged(s, undefined, s.apiVersion, '/query', signal, api);
const toolingOf = (s, api, signal) => require('./validity').queryPaged(s, undefined, s.apiVersion, '/tooling/query', signal, api);

// What only the org can say a persona holds, asked for a changed cover key no persona name matches: c.members and c.mutes of
// its groups (a name with a branch set file is no group), and c.profileName, the org's name for its profile (Admin).
async function personaParts(checks, proj, changed, rest, tooling) {
  const covers = (c, type) => c.covers.some((k) => keyType(k) === type && changed.has(k) && !reads(c, k, proj));
  const [inGroups, muted, profiled] = ['permissionsets', 'mutingpermissionsets', 'profiles'].map((type) => checks.filter((c) => covers(c, type)));
  const names = (c) => c.persona.permissionSets.filter((n) => !ownFile(proj, setFile, n));
  const grouped = [...new Set([...inGroups, ...muted])];
  await componentRows([...new Set(grouped.flatMap(names).filter((n) => ownFile(proj, groupFile, n) == null))], proj, rest);
  const inAll = async (c, of) => (await Promise.all(names(c).map(async (n) => { const g = await groupNames(n, proj, rest); return g ? of(g) : []; }))).flat().map((m) => m.name);
  for (const c of inGroups) c.members = await inAll(c, (g) => g.members);
  for (const c of muted) c.mutes = await inAll(c, (g) => g.mutes ?? orgMutes(g.muteIds, rest));
  const asked = new Map();
  for (const c of profiled) {
    const label = c.persona.profile;
    if (!asked.has(label)) asked.set(label, (await tooling(`SELECT FullName FROM Profile WHERE Name = '${sq(label)}' LIMIT 1`))[0]?.FullName);
    c.profileName = asked.get(label);
  }
  return [...new Set([...grouped, ...profiled])];
}

// Each group name's PermissionSetGroupComponent rows, under nsRule's name rule with the unprefixed group first: one query for
// every name not yet asked this run, shared by coverage and readGroup; a failed query is not kept.
const rowsSeen = new WeakMap();
async function componentRows(names, proj, rest) {
  const seen = rowsSeen.get(proj) ?? rowsSeen.set(proj, new Map()).get(proj);
  const lc = (v) => String(v ?? '').toLowerCase();
  const ask = names.filter((n) => !seen.has(lc(n)));
  if (ask.length) {
    const all = rest(`SELECT PermissionSetGroup.DeveloperName, PermissionSetGroup.NamespacePrefix, PermissionSetId, PermissionSet.Name, PermissionSet.NamespacePrefix FROM PermissionSetGroupComponent WHERE PermissionSetGroup.DeveloperName IN (${[...new Set(ask.map((n) => `'${sq(splitNs(n)[1])}'`))].join(',')})`);
    for (const full of ask) {
      const [p, n] = splitNs(full);
      const mine = (rows) => rows.filter((r) => lc(r.PermissionSetGroup?.DeveloperName) === lc(n) && (p ? lc(r.PermissionSetGroup.NamespacePrefix) === lc(p) : !r.PermissionSetGroup.NamespacePrefix || lc(r.PermissionSetGroup.NamespacePrefix) === lc(proj.namespace)));
      const one = (rows) => { const ns = rows.some((r) => !r.PermissionSetGroup.NamespacePrefix) ? '' : lc(rows[0]?.PermissionSetGroup.NamespacePrefix); return rows.filter((r) => lc(r.PermissionSetGroup.NamespacePrefix) === ns); };
      seen.set(lc(full), all.then((rows) => one(mine(rows))).catch((e) => { seen.delete(lc(full)); throw e; }));
    }
  }
  return new Map(await Promise.all(names.map(async (n) => [lc(n), await seen.get(lc(n))])));
}

// One promise per key and run, in cache (a WeakMap on proj): make() runs once per key; a failed one is not kept.
function perRun(cache, proj, key, make) {
  const seen = cache.get(proj) ?? cache.set(proj, new Map()).get(proj);
  if (!seen.has(key)) seen.set(key, make().catch((e) => { seen.delete(key); throw e; }));
  return seen.get(key);
}

// A group's members and muting sets, each { name, id, xml }: from the branch's group file, else the org's components, else null.
// One read per group and run, shared by coverage and personaGrants, under nsRule's name rule with the unprefixed group first.
const groupsSeen = new WeakMap();
const groupOf = (full, proj, rest) => perRun(groupsSeen, proj, full.toLowerCase(), () => readGroup(full, proj, rest));
// A group's member names (with the org's id) and its muting names or ids, from the branch group file else the org's
// components, else null: the one reading of a group's members, which coverage takes alone, with no id lookup.
async function groupNames(full, proj, rest) {
  const xml = ownFile(proj, groupFile, full);
  if (xml != null) {
    const names = (tag) => block(xml, tag).map((n) => ({ name: unxml(n.trim()), id: null }));
    return { file: true, members: names('permissionSets'), mutes: names('mutingPermissionSets') };
  }
  const rows = (await componentRows([full], proj, rest)).get(full.toLowerCase());
  if (!rows.length) return null;
  // A muting component's id is its MutingPermissionSet's (0QM) and its PermissionSet is null, measured 2026-11-12.
  const muteIds = rows.map((r) => r.PermissionSetId).filter((x) => x.startsWith('0QM'));
  return { file: false, muteIds, members: rows.filter((r) => !muteIds.includes(r.PermissionSetId)).map((r) => ({ name: memberName(r.PermissionSet), id: r.PermissionSetId })) };
}
// The org's muting sets by id, with their names.
const orgMutes = async (ids, rest) => (ids.length ? (await rest(`SELECT Id, DeveloperName FROM MutingPermissionSet WHERE Id IN (${inList(ids)})`)).map((m) => ({ name: m.DeveloperName, id: m.Id })) : []);
async function readGroup(full, proj, rest) {
  const g = await groupNames(full, proj, rest);
  if (!g) return null;
  if (g.file) {
    // A name the group file lists is read from its branch file, else found in the org by name; one in neither has no id.
    const one = async ({ name: n }, file, soql) => {
      const f = ownFile(proj, file, n);
      return f != null ? { name: n, id: null, xml: f } : { name: n, id: (await rest(soql(n)))[0]?.Id ?? null, xml: null };
    };
    return { file: true,
      members: await Promise.all(g.members.map((m) => one(m, setFile, (x) => setQuery(x, proj)))),
      mutes: await Promise.all(g.mutes.map((m) => one(m, muteFile, (x) => `SELECT Id FROM MutingPermissionSet WHERE DeveloperName = '${sq(x)}' LIMIT 1`))) };
  }
  const mutes = (await orgMutes(g.muteIds, rest)).map((m) => ({ ...m, xml: ownFile(proj, muteFile, m.name) }));
  return { file: false, mutes, members: g.members.map((m) => ({ ...m, xml: ownFile(proj, setFile, m.name) })) };
}

// What a grants hook gave as a list of reasons: false, true, a reason text, or a list of them.
const why = (v) => [].concat(v || []).filter(Boolean);
// A group's grant from its members, less what its muting sets mute, reason by reason: a muted class grant leaves Author Apex.
// Each member or muting set is read from its branch file, else from the org by id; orgGrants is told when the ids are muting sets.
async function groupGrant(members, mutes, fileGrants, orgGrants) {
  const of = async (xs, muting) => {
    const org = xs.filter((r) => !r.xml).map((r) => r.id);
    return [...xs.filter((r) => r.xml).flatMap((r) => why(fileGrants(r.xml, muting)).map((w) => [w, r.name])), ...(org.length ? why(await orgGrants(org, muting)).map((w) => [w, null]) : [])];
  };
  const muted = (await of(mutes, true)).map(([w]) => w);
  const left = (await of(members, false)).find(([w]) => !muted.includes(w));
  return left && { why: left[0], file: left[1] };
}

// A profile's own PermissionSet rows: one query per profile and run, shared by every check.
const profilesSeen = new WeakMap();
const profileRows = (name, proj, rest) => perRun(profilesSeen, proj, name.toLowerCase(), () => rest(`SELECT Id, PermissionsViewAllData, PermissionsModifyAllData FROM PermissionSet WHERE Profile.Name = '${sq(name)}'`));

// Whether the persona holds a grant, and from where: a branch set file decides for itself, else the org's profile, set and group grants.
// fileGrants(xml, muting) reads a branch file, orgGrants(ids, muting) asks the org; muting is true for a group's muting sets.
async function personaGrants(c, { rest, proj, fileGrants: readFile, orgGrants }) {
  // branch: a branch set, group or muting file decided a yes, or took part in a no; an org yes through sets the branch
  // does not hold is the org's answer.
  let branch = false;
  const { sessionBased } = require('./validity'); // at call time: validity loads the browser helpers
  const fileGrants = (...a) => { branch = true; return readFile(...a); };
  const ids = [];
  const orgSets = [];
  let allData = false;
  // A grant is kept, not returned, until every name resolves: a misspelt set must not pass behind it.
  let granted = null;
  // Session-based sources grant only in the session that activates them (spec limit 5): asked after the rest, named in session.
  const sessionIds = [];
  const session = [];
  let sessionGranted = null;
  const keep = (hit, name, sess) => { if (!sess) granted ??= hit; else { sessionGranted ??= hit; session.push(name); } };
  // The profile first: a misspelt one must not pass behind a branch set's grant.
  const profileSets = await profileRows(c.persona.profile, proj, rest);
  ids.push(...profileSets.map((r) => r.Id));
  allData = profileSets.some((r) => r.PermissionsViewAllData || r.PermissionsModifyAllData);
  if (!ids.length) throw new Error(`no profile ${c.persona.profile} in the org`);
  for (const full of c.persona.permissionSets) {
    const [p, name] = splitNs(full);
    // The unprefixed file stands for ns__Name only in the project's own namespace, not for an unrelated local set.
    const xml = ownFile(proj, setFile, full);
    if (xml) {
      // The branch's set decides for itself: a grant it drops is dropped, whatever the org's copy says. A string grant names its reason.
      const g = why(fileGrants(xml))[0];
      if (g) keep({ ok: true, from: `branch permission set ${full}${g === true ? '' : `, ${g}`}` }, full, sessionFile(xml));
      continue;
    }
    orgSets.push([full, p, name]);
  }
  for (const [full, p, name] of orgSets) {
    // A group file on the branch decides the group's members and muting; else the PermissionSetGroup of its own org set says it is one.
    const filed = ownFile(proj, groupFile, full) != null;
    branch ||= filed;
    const set = filed ? [] : await rest(setQuery(full, proj));
    if (filed || set[0]?.PermissionSetGroup) {
      // A session group makes its members session-based; a regular one lifts a member's activation (spec limit 5).
      const sess = filed ? sessionFile(ownFile(proj, groupFile, full)) : sessionBased(set[0]);
      const parts = await groupOf(full, proj, rest);
      // An org group with no branch file in it: its own set holds the org's grants less its muting.
      if (!filed && !(parts && [...parts.members, ...parts.mutes].some((r) => r.xml))) {
        // Only a recalculated group's set is its grants less its muting: any other status gives no answer.
        const status = set[0].PermissionSetGroup.Status;
        if (status !== 'Updated') throw new Error(`group ${full} has Status ${status ?? 'unknown'}, not Updated: its own set is not recalculated, so it gives no answer`);
        if (sess) { sessionIds.push(set[0].Id); session.push(full); } else ids.push(set[0].Id);
        continue;
      }
      const lost = [...parts.members, ...parts.mutes].find((r) => !r.xml && !r.id);
      if (lost) throw new Error(`group ${full} on the branch holds ${lost.name}, which is neither on the branch nor in the org`);
      const g = await groupGrant(parts.members, parts.mutes, fileGrants, orgGrants);
      if (g) keep({ ok: true, from: `${g.file ? `branch permission set ${g.file} in group` : filed ? 'org member of branch group' : 'org group'} ${full}${g.why === true ? '' : `, ${g.why}`}` }, full, sess);
      continue;
    }
    if (sessionBased(set[0])) { sessionIds.push(set[0].Id); session.push(full); continue; }
    if (set.length) { ids.push(set[0].Id); continue; }
    // Every org group has its own set, of Type Group or, session-based, Session (measured), so a name with no set is neither.
    // A muting set is never a persona's set: say so, else name managed sets back for an unprefixed name.
    const hint = await rest(`SELECT Id FROM MutingPermissionSet WHERE DeveloperName = '${sq(name)}' LIMIT 1`)
      .then((m) => (m.length ? '; it is a muting set, name its group' : p ? '' : didYouMean(rest, name)))
      .catch((e) => `; the hint lookup failed: ${e.message}`);
    throw new Error(`permission set or group not found: ${full}${hint}`);
  }
  if (granted) return { ...granted, branch };
  // first: only the first reason is read here, so a hook may skip asking for the others.
  const g = why(await orgGrants(ids, false, true))[0];
  const no = { ok: Boolean(g), from: g && g !== true ? `org, ${g}` : 'org', allData, branch: branch && !g };
  // A yes only a session-based source gives holds only in a session that activates it: session names every such source.
  if (g || sessionGranted) return g ? no : { ...sessionGranted, branch, session };
  const sg = sessionIds.length ? why(await orgGrants(sessionIds, false, true))[0] : null;
  return sg ? { ok: true, from: sg !== true ? `org, ${sg}` : 'org', allData, branch: false, session } : no;
}

// A set file's fieldPermissions rows for the check's field; with none, its compound's rows (BillingAddress for BillingCity).
const fieldRows = (xml, c, proj, compound) => {
  const own = (full) => ownName(proj.namespace, full, { object: true }).toLowerCase();
  const named = (n) => block(xml, 'fieldPermissions').filter((b) => unxml(b.match(/<field>([^<]*)<\/field>/)?.[1] ?? '').split('.').map(own).join('.') === n);
  const rows = named(`${own(c.object)}.${own(c.field)}`);
  return rows.length || !compound ? rows : named(`${own(c.object)}.${own(compound)}`);
};
// A set file's field row grants the verb: edit needs editable, read either.
const fieldGranted = (xml, c, proj, compound, verb) => fieldRows(xml, c, proj, compound).some((b) => new RegExp(`<${verb === 'edit' ? 'editable' : '(readable|editable)'}>true<`).test(b));

// Whether the persona can read (or edit) the field, and which source said so. ponytail: record type visibility is not read.
// names.compound: a compound field's part (BillingCity) has no row of its own; its compound's row (BillingAddress) decides.
async function canRead(c, { s, api, proj, names, verb = 'read' }) {
  const rest = queryOf(s, api);
  const field = names.compound ?? names.field;
  // inFile: a persona's branch set (not a muting one) holds a row for the field, so the branch decides it.
  let inFile = false;
  const got = await personaGrants(c, {
    rest, proj,
    // A muting row takes Read only when it mutes readable and editable: readable alone stores no row (measured 2026-12-01).
    // ponytail: a mute of editable alone is unmeasured; it is read as taking Edit only.
    fileGrants: (xml, muting) => {
      if (!muting) { inFile ||= fieldRows(xml, c, proj, names.compound).length > 0; return fieldGranted(xml, c, proj, names.compound, verb); }
      const on = (tag) => (b) => new RegExp(`<${tag}>true<`).test(b);
      return fieldRows(xml, c, proj, names.compound).some(verb === 'edit' ? on('editable') : (b) => on('readable')(b) && on('editable')(b));
    },
    orgGrants: async (ids) => (await rest(`SELECT Id FROM FieldPermissions WHERE SobjectType = '${sq(names.object)}' AND Field = '${sq(`${names.object}.${field}`)}' AND Permissions${verb === 'edit' ? 'Edit' : 'Read'} = true AND ParentId IN (${ids.map((x) => `'${x}'`).join(',')}) LIMIT 1`)).length > 0,
  });
  return { ...got, inFile };
}

// The object's record types, one query per run and object; a failed query is not kept.
function recordTypes(ctx, on) {
  const types = ctx.recordTypes ?? (ctx.recordTypes = new Map());
  if (!types.has(on)) types.set(on, queryOf(ctx.s, ctx.api)(`SELECT Id, DeveloperName, NamespacePrefix, IsActive FROM RecordType WHERE SobjectType = '${sq(on)}'`).catch((e) => { types.delete(on); throw e; }));
  return types.get(on);
}
// The check's named record type row, null for none or for Master (no row, always valid); a missing or inactive one throws.
// Its branch file says first, as a type the branch adds is not in the org yet: then the row is { branch: true }.
function namedType(c, rts, proj) {
  if (!c.recordType || c.recordType.toLowerCase() === 'master') return null;
  const [rns, rname] = splitNs(c.recordType);
  const lc = (v) => String(v ?? '').toLowerCase();
  // The active row first, then the local one over the own namespace's.
  const rank = (r) => (r.IsActive ? 0 : 2) + (r.NamespacePrefix ? 1 : 0);
  const found = rts.filter((r) => lc(r.DeveloperName) === lc(rname) && (rns ? lc(r.NamespacePrefix) === lc(rns) : !r.NamespacePrefix || lc(r.NamespacePrefix) === lc(proj.namespace))).sort((a, b) => rank(a) - rank(b))[0];
  const xml = ownFile(proj, (o) => `objects/${o}/recordTypes/${ownName(proj.namespace, c.recordType)}.recordType-meta.xml`, c.object, { object: true });
  if (xml != null && /<active>true<\/active>/.test(xml)) return found ?? { DeveloperName: rname, NamespacePrefix: rns, IsActive: true, branch: true };
  if (!found && xml == null) throw new Error(`no record type ${c.recordType} on ${c.object}`);
  if (xml != null || !found.IsActive) throw new Error(`no active record type ${c.recordType} on ${c.object}`);
  return found;
}

// The persona as its profile and sets, for a result's message.
const whoOf = (c) => [c.persona.profile, ...c.persona.permissionSets].join(' + ');
// A set file's objectPermissions rows for the check's object.
const objectRows = (xml, c, proj) => block(xml, 'objectPermissions').filter((b) => sameName(proj.namespace, unxml(b.match(/<object>([^<]*)<\/object>/)?.[1] ?? ''), c.object, { object: true }));
// The describe's field by name: an exact match first, else the field in a namespace (ns__Amount__c for Amount__c).
const describeField = (d, name) => { const want = name.toLowerCase(); return d?.fields.find((x) => x.name.toLowerCase() === want) ?? d?.fields.find((x) => x.name.toLowerCase().endsWith(`__${want}`)); };
// Whether the branch's field file speaks for the field: a custom field's file, or any file for a field the org lacks.
const fieldFromFile = (c, f, fieldXml) => fieldXml && (c.field.toLowerCase().endsWith('__c') || !f);
// A field nobody can set permissions on (Name, OwnerId, a required or master-detail field) has no row and is always granted.
// A custom field's file says first, since it may change required; a standard field's file never carries required, so the describe says.
const unpermissionable = (c, f, fieldXml) => (fieldFromFile(c, f, fieldXml) ? REQUIRED_FILE.test(fieldXml) : f.permissionable === false);
// A grants result: pass when the grant is as the requirement says, else a fail that says what the persona can or cannot do.
// by: grantedBy's text for a missing grant; branch: a branch file took part in the answer.
const grantResult = (c, name, { from, branch, session }, ok, want, [can, cannot], by, proves = 'a save') => {
  const base = { check: c.id, name, detail: `${from}; a grant read: it proves the grant, not that ${proves} succeeds`, evidence: sourced(branch) };
  // An expected yes resting on a session-based set or group is the page's, read in that session (choice 2); an unexpected yes stays a FAIL.
  if (ok && want && session?.length) return { ...base, status: 'handoff', error: onlyInSession(c, can, session) };
  return ok === want ? { ...base, status: 'pass' } : { ...base, status: 'fail', error: ok ? `${whoOf(c)} ${can}, the requirement says not${by ? `; ${by}` : ''}` : `${whoOf(c)} ${cannot}${by ? `; ${by}` : ''}` };
};
// The cheaper read before the page (spec choice 15): sf_api as=user on a UI API path, in a Login As session.
const asUser = (path) => `read ${path} with sf_api as=user after sf_login_as, and open the page only if that read cannot answer`;
// Login As runs no login flow (spec limit 46), so it may lack the session a session-based set needs; miss: what it then shows.
const noFlow = (sets, miss = 'a no read') => `sf_login_as runs no login flow, so its session may not activate ${sets.join(', ')}: ${miss} there is not a FAIL`;
const inSession = (sets) => `only in a session that activates ${sets.join(', ')}`;
// Why an expected yes that only session-based sources give is handed off; can: what the persona can do there.
const onlyInSession = (c, can, session, miss) => `session-based source: valid only in the session that activates it: ${whoOf(c)} ${can} ${inSession(session)}; ${noFlow(session, miss)}`;
// The session-based sources a held grant rests on, or none; other() reads a grant that implies it, which may hold outside the session.
async function restsOn(got, other) {
  if (!got.ok || !got.session) return [];
  const o = await other?.();
  return o && !o.session ? [] : got.session;
}
// The sets that would grant what a persona lacks: branch set files, else up to five custom-first org sets from `from` (an
// SObject and WHERE; p the path to its PermissionSet). No `from`: only the branch is searched, and `none` says why.
async function grantedBy(ctx, granted, from, p = '', none) {
  const { proj } = ctx;
  // The branch's set files as [name, xml], read once per run.
  const key = ctx.branchSets ? undefined : keyList();
  ctx.branchSets ??= resolveCI(proj, 'permissionsets', true).flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith('.permissionset-meta.xml')).map((f) => [f.slice(0, -'.permissionset-meta.xml'.length), readIn(path.join(d, f), 'utf8', key)]));
  const mine = ctx.branchSets.filter(([, xml]) => granted(xml)).map(([n]) => n);
  if (mine.length) return `granted by: ${mine.join(', ')} (branch)`;
  if (!from) return none;
  let rows;
  try { rows = await queryOf(ctx.s, ctx.api)(`SELECT ${p}Name, ${p}NamespacePrefix FROM ${from} AND ${p}IsOwnedByProfile = false AND ${p}PermissionSetGroupId = null ORDER BY ${p}IsCustom DESC, ${p}Name LIMIT 5`); } catch (e) { notUsage(e); return `granted by: the org lookup failed: ${e.message}`; }
  // A set the branch holds decides for itself, and its file does not grant: the org's copy is not named.
  const org = rows.map((r) => memberName(p ? r.Parent : r)).filter((n) => ownFile(proj, setFile, n) == null);
  return org.length ? `granted by: ${org.join(', ')} (org)` : 'no set in the branch or the org grants it';
}

// The project's record pages of an object that place fields (Dynamic Forms), by name; the files are read once a run.
function fieldPages(object, ctx) {
  const { proj } = ctx;
  const key = ctx.fieldPages ? undefined : keyList();
  ctx.fieldPages ??= folders(proj, 'flexipages').flatMap(filesUnder).filter((f) => f.endsWith('.flexipage-meta.xml')).map((f) => [path.basename(f, '.flexipage-meta.xml'), readIn(f, 'utf8', key)])
    .filter(([, xml]) => /<fieldInstance>/.test(xml) && /<type>\s*RecordPage\s*</.test(xml));
  return [...new Set(ctx.fieldPages.filter(([, xml]) => sameName(proj.namespace, xml.match(/<sobjectType>([^<]*)</)?.[1].trim(), object, { object: true })).map(([n]) => n))];
}
// Each page the persona gets in a layout check's app, and whether it places fields: with no recordType, one for each type.
async function appPages(c, ctx, objectName) {
  const types = c.recordType ? [] : (await recordTypes(ctx, objectName)).filter((r) => r.IsActive).map((r) => memberName({ ...r, Name: r.DeveloperName }));
  const out = [];
  for (const recordType of types.length ? ['Master', ...types] : [c.recordType]) {
    const { page } = await personaPage({ ...c, recordType }, ctx);
    const { xml, md } = page ? await flexiPageOf({ flexiPage: page }, ctx.proj, toolingOf(ctx.s, ctx.api)) : {};
    if (page && !xml && !md) throw new Error(`no FlexiPage ${page} on the branch or in the org`);
    out.push({ page, type: types.length ? recordType : null, places: !!page && components(xml ?? md).some((x) => x.field) });
  }
  return out;
}
const DIFFERS = 'which can hold the field differently from the layout';
// A layout-required field is enforced only by the UI, so this reads metadata: which form the persona gets, whether the
// field is on it and required there or on the field itself, each fact from the branch's file else the org.
async function pageCheck(c, ctx) {
  const rests = new Set();
  const r = await formCheck(c, ctx, rests);
  if (!rests.size || !['pass', 'handoff'].includes(r.status)) return r;
  // As grantResult: a PASS on a field or an app only a session-based source gives is the page's; a FAIL stays.
  const miss = `no ${c.field}`;
  return { ...r, status: 'handoff', error: r.error ? `${r.error}; ${noFlow([...rests], miss)}` : onlyInSession(c, `gets ${c.field} on the form`, [...rests], miss) };
}
// rests: filled with the session-based sources the persona's read of the field and its app rest on.
async function formCheck(c, ctx, rests) {
  const { s, api, proj } = ctx;
  const openApp = async () => {
    const { refused, session } = await appAccess(c, ctx);
    if (refused) throw new Error(refused);
    session.forEach((n) => rests.add(n));
  };
  const q = toolingOf(s, api);
  // What explain's session saw on the page: a layout is then in no doubt, and its reader can give no page or app.
  const form = ctx.forms?.[c.object];
  let on, label, from;
  // The field on the org's describe, else the branch's file: a field the branch adds is not in the org yet.
  const fieldXml = branchField(proj, c.object, c.field);
  let f;
  // In a namespaced org the describe holds the prefixed names, which FieldPermissions and RecordType queries need.
  let objectName = c.object;
  const d = await describeOf(ctx, c.object);
  if (d) {
    objectName = d.name ?? c.object;
    f = describeField(d, c.field);
  // An object the org lacks: only a FlexiPage check carries on from the branch; else the name is wrong.
  } else if (!branchDir(proj, `objects/${c.object}`)) throw new Error(`no object ${c.object}: check the name`);
  if (!f && !fieldXml) throw new Error(`no field ${c.field} on ${c.object}`);
  // The persona must get this page in the app (its record type checked too) and open the app: each an ERROR, never a verdict,
  // and the page first, as for componentVisible, so an app the org lacks says so.
  const lands = c.flexiPage && (await personaLands(c, ctx));
  if (c.flexiPage) await openApp();
  const fromFile = fieldFromFile(c, f, fieldXml);
  const exempt = unpermissionable(c, f, fieldXml);
  let security = '';
  if (!exempt) {
    const read = await canRead(c, { s, api, proj, names: { object: objectName, field: f?.name ?? c.field, compound: f?.compoundFieldName } });
    // A field the org lacks has no org grants, and a profile file's name does not map from its label: not checkable.
    if (!read.ok && !f) throw new Error(`read access to ${c.field} is not checkable: the org lacks the field and no permission set on the branch grants it`);
    if (!read.ok) return { check: c.id, name: c.field, status: 'fail', error: `${whoOf(c)} cannot read ${c.field}`, detail: `field-level security from ${read.from}` };
    (await restsOn(read, () => viewAllFields(c, ctx))).forEach((n) => rests.add(n));
    security = `; readable from ${read.from}`;
  }
  let landed = '', unread = '', pages = [];
  // on(name): every copy of a field on the form, each { behavior, rules }: a page may place one field more than once.
  // API names are case-insensitive: a form may spell the field differently from the check.
  const same = (a, b) => a?.toLowerCase() === b?.toLowerCase();
  if (c.flexiPage) {
    landed = `; the persona gets it from ${lands.level}`;
    label = `page ${c.flexiPage}`;
    const { xml, md } = await flexiPageOf(c, proj, q);
    from = xml ? 'branch file' : 'org';
    if (!xml && !md) throw new Error(`no FlexiPage ${c.flexiPage} on the branch or in the org`);
    const all = components(xml ?? md);
    on = (name) => all.filter((x) => same(x.field, name)).map((x) => ({ behavior: x.behavior, rules: rulesFor(all, x) }));
  } else {
    // A namespaced object ns__Obj__c is its DeveloperName Obj and its NamespacePrefix ns.
    const [ns, devName] = c.object.endsWith('__c') ? splitNs(c.object.slice(0, -3)) : [null, null];
    const tableId = devName ? (await q(`SELECT Id FROM CustomObject WHERE DeveloperName = '${sq(devName)}'${nsRule('NamespacePrefix', ns, proj)} ORDER BY NamespacePrefix NULLS FIRST LIMIT 1`))[0]?.Id : c.object;
    if (!tableId) throw new Error(`no custom object ${c.object} in the org: a layout check needs the object deployed`);
    const rt = c.recordType ? namedType(c, await recordTypes(ctx, objectName), proj) : null;
    if (rt?.branch) throw new Error(`${c.recordType} is on the branch only; the layout assignment is read from the org's profile`);
    const rows = await q(`SELECT LayoutId, Layout.Name, RecordTypeId FROM ProfileLayout WHERE TableEnumOrId = '${sq(tableId)}' AND Profile.Name = '${sq(c.persona.profile)}'`);
    // A named record type needs its own row, and an object with active record types needs one named: no silent master row.
    if (!c.recordType && rows.some((r) => r.RecordTypeId) && (await recordTypes(ctx, objectName)).some((r) => r.IsActive)) throw new Error(`name a recordType: ${c.object} has record types`);
    const row = rt ? rows.find((r) => r.RecordTypeId?.slice(0, 15) === rt.Id.slice(0, 15)) : rows.find((r) => !r.RecordTypeId);
    if (!row && c.recordType) throw new Error(`no layout row for record type ${c.recordType} on ${c.object}`);
    if (!row) throw new Error(`no layout assigned to ${c.persona.profile} for ${c.object}`);
    label = `layout ${row.Layout.Name}`;
    const xml = layoutFile(proj, `${c.object}-${row.Layout.Name}`);
    from = xml ? 'branch file' : 'org';
    const md = xml ? null : (await q(`SELECT Metadata FROM Layout WHERE Id = '${sq(row.LayoutId)}'`))[0]?.Metadata;
    if (!xml && !md) throw new Error(`no layout ${row.Layout.Name} on the branch or in the org`);
    const items = Object.entries(xml ? layoutXml(xml) : layoutJson(md));
    on = (name) => items.filter(([n]) => same(n, name)).map(([, behavior]) => ({ behavior, rules: [] }));
    if (form !== 'pageLayout') pages = fieldPages(c.object, ctx);
    unread = `; not checked: the Lightning page, only the layout was read (${pages.length ? `the Dynamic Forms page ${pages.join(', ')} can differ${form ? '' : ': give flexiPage and app for a persona who gets that page'}` : 'a Dynamic Forms page can differ'})`;
  }
  const base = { check: c.id, name: c.field };
  // A form lists a compound field (Name, MailingAddress), not its parts, so a part it does not list is read by its compound.
  const compound = same(f?.compoundFieldName, c.field) ? undefined : f?.compoundFieldName;
  let copies = on(c.field);
  const whole = copies.length ? undefined : compound;
  if (whole) copies = on(whole);
  // Required on the field counts on every form: the branch's field file first, else the org describe.
  const fieldReq = fromFile ? REQUIRED_FILE.test(fieldXml) : !f.nillable && f.createable && !f.defaultedOnCreate;
  const byField = `field required ${fieldReq} from ${fromFile ? 'branch file' : 'org'}`;
  // The session saw a Dynamic Forms page, so the layout says nothing: only the field's own definition does.
  if (form === 'page' && !fieldReq) return { ...base, status: 'handoff', error: `the form was a Dynamic Forms page of ${c.object}, not the layout: only the rendered page answers`, detail: `${label} from ${from}; ${byField}${unread}` };
  if (form === 'page' && !copies.length) return { ...base, status: 'pass', detail: byField };
  // The app says which page the persona gets, so it answers before the layout does; only the field's own definition stands without it.
  if (c.app && !c.flexiPage && (!fieldReq || !copies.length)) {
    const got = await appPages(c, ctx, objectName);
    await openApp();
    const dyn = got.find((x) => x.places);
    if (dyn) return { ...base, status: 'handoff', error: `the persona gets the Dynamic Forms page ${dyn.page}${dyn.type ? ` for record type ${dyn.type}` : ''} in ${c.app}, ${DIFFERS}: give flexiPage ${dyn.page}${dyn.type ? ` and recordType ${dyn.type}` : ''} too`, detail: `${label} from ${from}${unread}` };
    unread = `; the persona gets ${[...new Set(got.map((x) => x.page ?? "Lightning's own page"))].join(', ')} in ${c.app}, which places no fields`;
  }
  if (!copies.length) return { ...base, status: 'fail', error: `not on ${label}`, detail: `${label} from ${from}${whole ? `; its compound field ${whole} is not on it either` : ''}${landed}${unread}` };
  // Required on Name holds for LastName alone; on any other compound the form does not say for which part.
  const ofName = same(whole, 'Name');
  const notLast = ofName && !same(c.field, 'LastName');
  const required = notLast ? [] : copies.filter((x) => x.behavior.toLowerCase() === 'required');
  const unsaid = whole && !ofName && required.length > 0;
  const ruled = required.flatMap((x) => x.rules);
  const held = copies.map((x) => x.behavior).join(' | ');
  // The form alone makes it required only when every copy says so and none of them can be hidden.
  const onForm = required.length === copies.length && !ruled.length && !unsaid;
  const via = whole ? `, read from its compound field ${whole}${notLast ? ', whose Required holds for LastName only' : ''}` : '';
  let detail = `${label} from ${from}: ${held}${via}${security}${landed}`;
  // ponytail: the record type's IsPersonType would tell the two apart; every Account goes to the page instead.
  if (ofName && same(c.object, 'Account')) return { ...base, status: 'handoff', error: "Name on an Account is a person's name only on a person account: only the rendered page answers", detail: detail + unread };
  const actual = onForm || fieldReq;
  if (!onForm || (fieldReq && pages.length)) detail += `; ${byField}`;
  detail += unread;
  if (!actual && required.length) {
    const why = [
      unsaid && `${whole} is required, which does not say whether its part ${c.field} is`,
      ruled.length && `required only while a visibility rule shows it (${ruled.map((r) => `${r.by ?? c.field}: ${ruleLine(r.rule)}`).join('; ')})`,
      required.length < copies.length && `the page's ${copies.length} copies of the field differ in required`,
    ].filter(Boolean).join('; ');
    return { ...base, status: 'handoff', error: `${why}: only the rendered page answers`, detail };
  }
  if (actual !== c.expect.required) return { ...base, status: 'fail', error: `required is ${actual}, the requirement says ${c.expect.required}`, detail };
  // A PASS of the layout alone stands only for a persona whose page places no fields.
  if (pages.length && !c.app && !fieldReq) return { ...base, status: 'handoff', error: `the project holds the Dynamic Forms page ${pages.join(', ')} of ${c.object}, ${DIFFERS}: give app, or flexiPage and app for a persona who gets that page`, detail };
  return { ...base, status: 'pass', detail };
}

// Whether the persona holds each permission a rule names: a custom one through SetupEntityAccess, a standard one through the
// set's Permissions column (a muting set's own columns), each from a branch set file else the org.
async function personaHold(c, kind, name, { s, api, proj }) {
  const rest = queryOf(s, api);
  const mine = name.toLowerCase();
  if (kind === 'CustomPermission') {
    const [ns, bare] = splitNs(name);
    // Looked up only when the org is asked: a permission the branch adds has no row yet, and a branch set decides first.
    let cp;
    let added = false;
    const access = async (xs) => {
      cp ??= (await rest(`SELECT Id FROM CustomPermission WHERE DeveloperName = '${sq(bare)}'${nsRule('NamespacePrefix', ns, proj)} ORDER BY NamespacePrefix NULLS FIRST LIMIT 1`))[0];
      // Added on the branch and not deployed: no org set can hold it yet, so the answer is the branch's.
      if (!cp && ownFile(proj, (n) => `customPermissions/${n}.customPermission-meta.xml`, name)) { added = true; return false; }
      if (!cp) throw new Error(`no custom permission ${name} in the org`);
      return (await rest(`SELECT Id FROM SetupEntityAccess WHERE SetupEntityId = '${cp.Id}' AND ParentId IN (${inList(xs)}) LIMIT 1`)).length > 0;
    };
    const got = await personaGrants(c, {
      rest, proj,
      fileGrants: (xml) => block(xml, 'customPermissions').some((b) => sameName(proj.namespace, unxml(b.match(/<name>([^<]*)<\/name>/)?.[1] ?? ''), name) && /<enabled>true</.test(b)),
      orgGrants: access,
    });
    return { ...got, branch: got.branch || added };
  }
  if (!/^[A-Za-z]+$/.test(name)) throw new Error(`${name} is not a standard permission name`);
  return (await personaGrants(c, {
    rest, proj,
    fileGrants: (xml) => block(xml, 'userPermissions').some((b) => (b.match(/<name>([^<]*)<\/name>/)?.[1] ?? '').toLowerCase() === mine && /<enabled>true</.test(b)),
    // A muting set's standard permissions are columns of MutingPermissionSet.
    orgGrants: (xs, muting) => rest(`SELECT Id FROM ${muting ? 'MutingPermissionSet' : 'PermissionSet'} WHERE Id IN (${inList(xs)}) AND Permissions${name} = true LIMIT 1`).then((r) => r.length > 0),
  }));
}

const target = (c) => c.field ?? c.component;

// The bundle a componentVisible check names, scanned for custom-permission gates; null for an action, a field, a name with no
// componentName colon, or a bundle not on the branch. ponytail: a bundle the page places under another name is not found.
function bundleGates(c, proj) {
  const [ns, bundle] = c.action || c.field ? [] : c.component.split(':');
  // Only the project's own components have a bundle here: c:x, or x of its namespace. force:x or another package's x is not one.
  if (ns !== 'c' && ns !== proj.namespace) return null;
  const js = bundle && branchFile(proj, `lwc/${bundle}/${bundle}.js`);
  return js ? { bundle, gates: scanGates(js, branchFile(proj, `lwc/${bundle}/${bundle}.html`) ?? '') } : null;
}
// What else a componentVisible check answers for: its bundle and the custom permissions the bundle imports, so --since selects it.
const gateCovers = (c, proj) => {
  const b = bundleGates(c, proj);
  // The item key of an own-namespace permission has no ns__ prefix, as its file name has none.
  const key = (full) => `customPermissions/${ownName(proj.namespace, full)}`;
  return b ? [`lwc/${b.bundle}`, ...b.gates.map((g) => key(g.permission))] : [];
};
// A what-if replaces the persona's own value for a permission of the same name in any case: API names are case-insensitive.
const overlay = (base, over) => {
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) { for (const b of Object.keys(out)) if (b.toLowerCase() === k.toLowerCase()) delete out[b]; out[k] = v; }
  return out;
};
const ruleLine = ({ criteria, booleanFilter }) => criteria.map((k, i) => `${booleanFilter ? `${i + 1}: ` : ''}${k.leftValue} ${k.operator} ${k.rightValue ?? ''}`.trim()).join(booleanFilter ? ', ' : ' AND ') + (booleanFilter ? ` (${booleanFilter})` : '');

// An org object's actionOverrides from Metadata API readMetadata: Tooling's CustomObject has no Metadata column (400 at v60).
// Records come back in the order of names, a missing one self-closed (null), so the first found wins (measured on sfui-pool-3).
// Once per run, as describeOf: a whole object is a large read; a failed one is not kept.
function orgObject(names, ctx) {
  const m = (ctx.orgObjects ??= new Map());
  const key = names.join(' ');
  if (!m.has(key)) m.set(key, readObject(names, ctx).catch((e) => { m.delete(key); throw e; }));
  return m.get(key);
}
async function readObject(names, ctx) {
  const rec = await orgCopy('CustomObject', names, ctx);
  return rec && { actionOverrides: [].concat(rec.actionOverrides ?? []) };
}
// The org's copy of one item, by the first of its names the org holds.
async function orgCopy(type, names, { s, signal, soap = ranlog.soapPost }) {
  const text = await soap(s, `<met:readMetadata><met:type>${type}</met:type>${names.map((n) => `<met:fullNames>${esc(n)}</met:fullNames>`).join('')}</met:readMetadata>`, { signal });
  return [].concat(ranlog.xmlObj(text).Envelope?.Body?.readMetadataResponse?.result?.records ?? []).find((r) => r && typeof r === 'object');
}

// The record page the persona gets in the check's app: its Profile as the org names it (Admin for System Administrator),
// the app's and the object's page assignments from the branch file, else the org. ponytail: View and the large form factor only.
async function personaPage(c, ctx) {
  const { s, api, proj } = ctx;
  const q = toolingOf(s, api);
  const profile = await perRun(pageReads, proj, `profile ${c.persona.profile.toLowerCase()}`, async () => (await q(`SELECT FullName FROM Profile WHERE Name = '${sq(c.persona.profile)}' LIMIT 1`))[0]?.FullName);
  if (!profile) throw new Error(`no profile ${c.persona.profile} in the org`);
  // The describe's name is the prefixed one in a namespaced org, and an assignment row may spell either.
  const d = await describeOf(ctx, c.object);
  const names = [...new Set([c.object, d?.name].filter(Boolean))];
  // One query per object answers both guards: an object with active record types needs one named, and a named one must be active.
  // Master has no row and is always valid.
  const on = d?.name ?? c.object;
  const rts = await recordTypes(ctx, on);
  if (!c.recordType && rts.some((r) => r.IsActive)) throw new Error(`name a recordType: ${c.object} has record types`);
  const rt = namedType(c, rts, proj);
  const [ans, bareApp] = splitNs(c.app);
  const appMd = async (rule) => (await q(`SELECT Metadata FROM CustomApplication WHERE DeveloperName = '${sq(bareApp)}'${rule} ORDER BY NamespacePrefix NULLS FIRST LIMIT 1`))[0]?.Metadata;
  // A bare name that is no local app may be a standard one, which Tooling keeps under NamespacePrefix 'standard'.
  const app = await perRun(pageReads, proj, `app ${c.app.toLowerCase()}`, async () => ownFile(proj, (n) => `applications/${n}.app-meta.xml`, c.app) ?? (await appMd(nsRule('NamespacePrefix', ans, proj))) ?? (ans ? undefined : await appMd(" AND NamespacePrefix = 'standard'")));
  if (!app) throw new Error(`no app ${c.app} on the branch or in the org`);
  const key = { object: names, profile, recordType: rt ? c.recordType : null, namespace: proj.namespace };
  const levels = (objectOverrides) => resolvePage({ app: { actionOverrides: overrides(app, 'actionOverrides'), profileActionOverrides: overrides(app, 'profileActionOverrides') }, objectOverrides }, key);
  let got = levels([]);
  // Only when the app's rows miss does the object's own default decide, so only then is its file needed.
  if (got.level === 'none') {
    const [ons, bareObject] = c.object.endsWith('__c') ? splitNs(c.object.slice(0, -3)) : [null, null];
    // Unprefixed first, then the project's namespace, as the org resolves a bare name. A standard object (Account) is read by its own name.
    const fullNames = ons || !bareObject ? [c.object] : [`${bareObject}__c`, ...(proj.namespace ? [`${proj.namespace}__${bareObject}__c`] : [])];
    const object = ownFile(proj, objectFile, c.object, { object: true }) ?? (await orgObject(fullNames, ctx));
    if (!object) throw new Error(`the page assignment of ${c.object} is not readable: no object file on the branch, and none in the org`);
    got = levels(overrides(object, 'actionOverrides'));
  }
  return { profile, describe: d, ...got };
}

// The page the persona is given in the check's app must be the one the check reads, else an ERROR naming both.
async function personaLands(c, ctx) {
  const got = await personaPage(c, ctx);
  if (!sameName(ctx.proj.namespace, got.page ?? '', c.flexiPage)) throw new Error(`${whoOf(c)} (profile ${got.profile}) gets ${got.page ?? "Lightning's own page"} (${got.level}) for ${c.object}${c.recordType ? ` ${c.recordType}` : ''} in ${c.app}, not ${c.flexiPage}`);
  return got;
}

// Which kind of rule a rule is: an action's own, the target's own, or the kind of container it sits on (its componentName). The org counts a
// field the persona cannot read as null in each kind below (test/visible-org.test.js scores them against the rendered page); any other is UNKNOWN on such a field.
const ruleKind = (c, r) => (r.action ? 'action' : r.own ? (c.field ? 'field' : 'component') : r.kind);
const CALIBRATED = ['action', 'field', 'component', 'flexipage:tab'];

// What the persona can read: the object, and each field the target or its rules name, as 'read', 'none' or 'unknown'.
// A field the org's describe lacks and no branch set grants, or a path across objects, is 'unknown', never a guess.
async function readAccess(c, rules, ctx, describe) {
  const { s, api, proj } = ctx;
  const rest = queryOf(s, api);
  const read = [...new Set(JSON.stringify(rules.map((r) => r.rule)).match(/\{!\s*Record\.[\w.]+/g)?.map((t) => t.replace(/^\{!\s*Record\./, '')) ?? [])];
  const fields = {};
  let defs;
  // In a namespaced org the describe holds the prefixed name, which ObjectPermissions and FieldPermissions queries need.
  const sobject = describe?.name ?? c.object;
  // A branch set row for an object the branch defines decides it, even when the org holds none: the object is new.
  let inFile = false;
  const got = await personaGrants(c, {
    rest, proj,
    // A muting set's View All or Modify All mutes only that: only its allowRead takes Read away, and its row says nothing of inFile.
    fileGrants: (xml, muting) => {
      const mine = objectRows(xml, c, proj);
      if (muting) return mine.some((b) => /<allowRead>true</.test(b));
      inFile ||= mine.length > 0;
      return mine.some((b) => /<(allowRead|viewAllRecords|modifyAllRecords)>true</.test(b));
    },
    orgGrants: async (ids) => (await rest(`SELECT Id FROM ObjectPermissions WHERE SobjectType = '${sq(sobject)}' AND PermissionsRead = true AND ParentId IN (${inList(ids)}) LIMIT 1`)).length > 0,
  });
  const object = got.ok;
  // session: the session-based sources the reads rest on; base: the same reads in a session that activates none of them.
  const asleep = await restsOn(got, () => allData(c, ctx, 'read'));
  const session = new Set(asleep);
  const base = { object: !asleep.length, fields: {} };
  if (!object) {
    // An object no set holds a row for (Task, Event, User) has no object permission to read: not decided, never hidden.
    // A branch-defined object's set row decides it, unless the profile reads every object (View or Modify All Data).
    const inBranch = inFile && [c.object, ownName(proj.namespace, c.object, { object: true })].some((n) => resolveCI(proj, objectFile(n)));
    if (inBranch ? got.allData : !(await rest(`SELECT Id FROM ObjectPermissions WHERE SobjectType = '${sq(sobject)}' LIMIT 1`)).length) return { object: 'unknown', fields, none: [], session };
    return { object, fields, none: [], session };
  }
  for (const name of [...new Set([c.field, ...read].filter(Boolean))]) {
    const key = name.toLowerCase();
    if (name.includes('.')) { fields[key] = 'unknown'; continue; }
    const f = describeField(describe, name);
    // Name, Id and the like carry no field-level security.
    if (f?.permissionable === false) { fields[key] = 'read'; continue; }
    // The describe and FieldDefinition leave out a field the connecting admin cannot read; Tooling lists custom fields all the same.
    // ponytail: a standard field the admin cannot read is not found this way, and gives UNKNOWN.
    defs ??= (await toolingOf(s, api)(`SELECT DeveloperName, NamespacePrefix FROM CustomField WHERE EntityDefinition.QualifiedApiName = '${sq(sobject)}'`)).map((r) => `${r.NamespacePrefix ? `${r.NamespacePrefix}__` : ''}${r.DeveloperName}__c`);
    const real = f?.name ?? describeField({ fields: defs.map((n) => ({ name: n })) }, name)?.name;
    const got = await canRead({ ...c, field: name }, { s, api, proj, names: { object: sobject, field: real ?? name, compound: f?.compoundFieldName } });
    fields[key] = got.ok ? 'read' : real ? 'none' : 'unknown';
    const sets = await restsOn(got, () => viewAllFields(c, ctx));
    if (sets.length) base.fields[key] = 'none';
    sets.forEach((n) => session.add(n));
  }
  return { object, fields, none: Object.keys(fields).filter((k) => fields[k] === 'none'), session, base: { ...base, fields: { ...fields, ...base.fields } } };
}

// What the persona sees of a component in each of the check's cases, by evaluating its rule and its containers' rules.
// The persona's permissions are read; its user fields, the record state and the form factor come from the case.
// arms: a check that must carry a hidden case when the target has a rule on every placement (matrix cases need none).
async function visibleVerdicts(c, ctx, arms = false) {
  const { s, api, proj } = ctx;
  const got = await personaLands(c, ctx);
  const landed = `page ${got.page} from ${got.level}; `;
  const { xml, md } = await flexiPageOf(c, proj, toolingOf(s, api));
  if (!xml && !md) throw new Error(`no FlexiPage ${c.flexiPage} on the branch or in the org`);
  const all = components(xml ?? md);
  const what = target(c);
  const hit = c.field ? all.filter((x) => x.field?.toLowerCase() === c.field.toLowerCase()) : all.filter((x) => x.componentName === c.component || x.identifier === c.component);
  if (!hit.length) throw new Error(`${what} ${NOT_PLACED} ${c.flexiPage}`);
  if (hit.length > 1 && !c.field) throw new Error(`${what} is placed ${hit.length} times on ${c.flexiPage}: name its identifier`);
  // A field check names no identifier: a field placed more than once shows where any one placement's rules all hold.
  const groups = hit.map((h) => rulesFor(all, h));
  let rules = groups[0];
  if (c.action) {
    // An action the component's list lacks is not offered at all; one with no rule is offered whenever the component shows.
    const act = hit[0].actions.find((a) => a.name === c.action);
    if (!act) throw new Error(`${c.action} is not one of the dynamic actions of ${c.component} on ${c.flexiPage}`);
    if (act.rule) groups[0] = rules = [{ by: `action ${act.name}`, rule: act.rule, action: true }, ...rules];
  }
  if (groups.length > 1) rules = groups.flat();
  const says = (rs) => rs.map((r) => `${r.by}: ${ruleLine(r.rule)}`).join('; ');
  // A placement with no rule shows whenever the persona can read it, so only a target ruled on every placement needs a hidden case.
  if (arms && groups.every((g) => g.length) && !c.cases.some((k) => !k.expect.visible)) throw new Error(`${c.action ? `${c.action} on ${c.component}` : what} has a visibility rule (${says(rules)}): add a case where it does not show`);
  const text = JSON.stringify(rules.map((r) => r.rule));
  const need = (kind) => [...new Set([...text.matchAll(new RegExp(`\\{!\\$Permission\\.${kind}\\.([\\w]+)\\}`, 'g'))].map((m) => m[1]))];
  const held = async (kind) => Promise.all(need(kind).map(async (n) => [n, await personaHold(c, kind, n, ctx)]));
  const perms = [await held('CustomPermission'), await held('StandardPermission')];
  const access = await readAccess(c, rules, ctx, got.describe);
  // Every session-based source a permission or a read rests on; an answer that changes without them holds only in their session.
  const session = [...new Set([...access.session, ...perms.flat().flatMap(([, h]) => h.session ?? [])])];
  const noRead = !access.object ? `cannot read ${c.object}` : access.none.length ? `cannot read ${access.none.join(', ')}` : '';
  // The bundle's gates hide blocks inside the component, not the component: they are listed here, and --matrix tells who holds each.
  const lwc = bundleGates(c, proj)?.gates.map((g) => `${g.permission} ${g.status === 'STATIC' ? 'static' : 'NOT_STATIC'}`).join(', ');
  // A field placed twice: each placement's own rules apart, joined by |, and a container rule every placement shares once.
  const shared = groups.length > 1 ? groups[0].filter((r) => groups.every((g) => g.some((x) => x.rule === r.rule))) : [];
  const placed = groups.length > 1 ? `placed ${groups.length} times, shown where any placement is: ${groups.map((g) => says(g.filter((r) => !shared.some((x) => x.rule === r.rule))) || 'no rule of its own').join(' | ')}${shared.length ? `; on every placement: ${says(shared)}` : ''}` : '';
  // One case's answer for these reads and the permissions has() says are held.
  const answer = (k, { object, fields }, has) => {
    const own = c.field ? fields[c.field.toLowerCase()] : 'read';
    // No object access, or no FLS on the field itself: nothing of it shows. A field whose access is not decided is UNKNOWN.
    if (object === 'unknown') return rule.UNKNOWN;
    if (!object || own === 'none') return false;
    if (own === 'unknown') return rule.UNKNOWN;
    const [custom, standard] = perms.map((list) => Object.fromEntries(list.map(([n, h]) => [n, has(h)])));
    const state = { record: k.record ?? {}, user: k.user ?? {}, customPermissions: overlay(custom, k.customPermissions), standardPermissions: overlay(standard, k.standardPermissions), formFactor: k.formFactor, access: fields };
    return groups.map((g) => g.map((r) => rule.evaluate(r.rule, { ...state, unreadable: CALIBRATED.includes(ruleKind(c, r)) ? 'null' : 'unknown' })).reduce(rule.and, true)).reduce(rule.or);
  };
  const from = `${landed}${xml ? 'branch file' : 'org'}; ${placed || (rules.length ? says(rules) : 'no rule')}${noRead ? `; persona ${noRead}` : ''}${lwc ? `; lwc gates: ${lwc}` : ''}`;
  return {
    from,
    rows: c.cases.map((k) => {
      const verdict = answer(k, access, (h) => h.ok);
      const base = session.length ? answer(k, access.base ?? access, (h) => h.ok && !h.session) : verdict;
      return { k, got: verdict, base, session: base === verdict ? [] : session };
    }),
  };
}

// The words of a component-not-placed ERROR, which sf_preflight reports as a setup step.
const NOT_PLACED = 'is not placed on';

// Whether the persona can open the check's app: refused says why not, session names the session-based sources a yes rests on.
// Read from branch applicationVisibilities, else org TabSet rows via AppMenuItem, and Lightning Console User for a console app (branch app file, else org). ponytail: no profile file; TabSet over-predicts standard apps.
// One read per persona and app in a run; a failed read is not kept.
function appAccess(c, ctx) {
  const seen = ctx.appAccess ?? (ctx.appAccess = new Map());
  const key = JSON.stringify([c.persona.profile, ...c.persona.permissionSets, c.app]).toLowerCase();
  if (!seen.has(key)) seen.set(key, readAppAccess(c, ctx).catch((e) => { seen.delete(key); throw e; }));
  return seen.get(key);
}
async function readAppAccess(c, ctx) {
  const { s, api, proj } = ctx;
  const rest = queryOf(s, api);
  // A standard app may be named bare or standard__X, the spelling the page lookup's CustomApplication row needs.
  const named = (ns, n) => sameName(proj.namespace, ns ? `${ns}__${n}` : n, c.app) || (ns === 'standard' && sameName(proj.namespace, n, c.app));
  const visible = await personaGrants(c, {
    rest, proj,
    fileGrants: (xml) => block(xml, 'applicationVisibilities').some((b) => named(...splitNs(unxml(b.match(/<application>([^<]*)<\/application>/)?.[1] ?? ''))) &&/<visible>true</.test(b)),
    // AppMenuItem answers no row to a Name filter for a standard app, so the rows are named by ApplicationId.
    orgGrants: async (ids) => {
      const rows = await rest(`SELECT SetupEntityId FROM SetupEntityAccess WHERE SetupEntityType = 'TabSet' AND ParentId IN (${inList(ids)})`);
      if (!rows.length) return false;
      const apps = await rest(`SELECT Name, NamespacePrefix FROM AppMenuItem WHERE ApplicationId IN (${inList([...new Set(rows.map((r) => r.SetupEntityId))])})`);
      return apps.some((a) => named(a.NamespacePrefix, a.Name));
    },
  });
  if (!visible.ok) return { refused: `${whoOf(c)} cannot open app ${c.app}: its profile and permission sets give no visibility of it` };
  // A branch app file's navType decides (none is standard, but a standard__ file with none asks the org), else the org's
  // console apps: one list per run, a failed read not kept. A standard app named bare is written standard__X on the branch.
  const own = ownFile(proj, (n) => `applications/${n}.app-meta.xml`, c.app);
  const std = own == null && !c.app.includes('__') ? branchFile(proj, `applications/standard__${c.app}.app-meta.xml`) : null;
  const nav = (own ?? std)?.match(/<navType>\s*([^<\s]+)\s*<\/navType>/)?.[1];
  const isConsole = nav != null || (own != null && !/^standard__/i.test(c.app)) ? nav === 'Console'
    : (await (ctx.consoles ??= rest("SELECT DeveloperName, NamespacePrefix FROM AppDefinition WHERE NavType = 'Console'").catch((e) => { delete ctx.consoles; throw e; }))).some((a) => named(a.NamespacePrefix, a.DeveloperName));
  const lcu = isConsole ? await personaHold(c, 'StandardPermission', 'LightningConsoleAllowedForUser', ctx) : { ok: true };
  if (!lcu.ok) return { refused: `${whoOf(c)} cannot open console app ${c.app}: its profile and permission sets give no Lightning Console User` };
  return { session: [...new Set([...await restsOn(visible), ...await restsOn(lcu)])] };
}

// A componentVisible answer is the evaluator's, not the rendered page's: its measured match goes on every PASS and FAIL.
const EVALUATED = 'its evaluator matched the rendered page at the tested release (checked 270, matched 270)';
const shownAs = (c) => (c.action ? `${c.action} on ${c.component}` : target(c));
// The session-based sources one verdict rests on, and the answer without them: an app only they open shows nothing without them.
function sessionOnly({ got, base, session }, app) {
  const without = app.session.length ? false : base;
  return { without, sets: without === got ? [] : [...new Set([...session, ...app.session])] };
}
async function visibleCheck(c, ctx) {
  const { from, rows } = await visibleVerdicts(c, ctx, ctx.arms !== false); // sf_preflight sets arms false: one shown case
  // A persona that cannot open the app gets no page: each case is an ERROR, never a verdict (Dave, 2026-12-03).
  const app = await appAccess(c, ctx);
  if (app.refused) return rows.map(({ k }) => ({ check: c.id, name: k.name, status: 'error', error: app.refused }));
  return rows.map((row) => {
    const { k, got } = row;
    const base = { check: c.id, name: k.name, detail: from };
    const { sets, without } = sessionOnly(row, app);
    // What a session that activates none of them shows; when that is not settled, the other answer.
    const miss = (without === rule.UNKNOWN ? !got : without) ? 'shown' : 'hidden';
    // A rule it cannot settle is a hand-off to the browser layer, not a failure; it is never a pass.
    if (got === rule.UNKNOWN) return { ...base, status: 'handoff', error: `UNKNOWN: the rule reads an input the case does not give, or a comparison not measured${k.handoff ?? c.handoff ? `; owner: ${k.handoff ?? c.handoff}` : ''}${sets.length ? `; ${noFlow(sets, miss)}` : ''}` };
    // As grantResult: a PASS that does not hold without the session-based sources is the page's; a FAIL stays.
    if (got === k.expect.visible && sets.length) return { ...base, status: 'handoff', error: onlyInSession(c, `has ${shownAs(c)} ${got ? 'shown' : 'hidden'}`, sets, miss) };
    const answered = { ...base, detail: `${from}; ${EVALUATED}`, evidence: 'predicted' };
    if (got === k.expect.visible) return { ...answered, status: 'pass' };
    return { ...answered, status: 'fail', error: `${shownAs(c)} is ${got ? 'shown' : 'hidden'}, the requirement says ${k.expect.visible ? 'shown' : 'hidden'}` };
  });
}

// Who sees a component: every persona of the componentVisible checks that name it against every state of theirs, whatever
// each expects, plus the bundle's static gates; NOT_STATIC ones are left to Jest or a browser. Returns the cells for --junit.
async function matrix(checks, ctx, log) {
  const groups = new Map();
  for (const c of checks) { const k = `${c.app} ${c.recordType ?? ''} ${c.flexiPage} ${c.action ? `${c.component} ${c.action}` : target(c)}`.replace(/ +/g, ' '); groups.set(k, [...(groups.get(k) ?? []), c]); }
  const cells = [];
  const errors = [];
  const word = (g) => (g === rule.UNKNOWN ? 'UNKNOWN' : g ? 'shown' : 'hidden');
  const only = (sets) => (sets?.length ? ` ${inSession(sets)}` : '');
  const who = (p) => [p.profile, ...p.permissionSets].join(' + ');
  let stopped = false;
  for (const [key, cs] of groups) {
    if (ctx.signal?.aborted) { stopped = true; break; }
    const personas = new Map(cs.map((c) => [JSON.stringify(c.persona), c.persona]));
    const states = new Map();
    // The first name a state was given stays; a state is its content, not its name. A state with a taken name is numbered until the name is free, so its cell id is its own.
    const used = new Set();
    for (const k of cs.flatMap((c) => c.cases)) {
      const id = JSON.stringify([k.record, k.user, k.customPermissions, k.standardPermissions, k.formFactor]);
      if (states.has(id)) continue;
      let name = k.name;
      for (let n = 2; used.has(name); n++) name = `${k.name} (${n})`;
      used.add(name);
      states.set(id, name === k.name ? k : { ...k, name });
    }
    const cases = [...states.values()];
    log(`matrix ${key}: ${cases.map((k) => k.name).join(' | ')}`);
    for (const persona of personas.values()) {
      if (ctx.signal?.aborted) { stopped = true; break; }
      let rows, app;
      try {
        const c = { ...cs[0], persona, cases };
        ({ rows } = await visibleVerdicts(c, ctx));
        app = await appAccess(c, ctx);
        if (app.refused) throw new Error(app.refused);
      } catch (e) {
        notUsage(e);
        errors.push({ name: `matrix/${key}/${who(persona)}`, message: e.message });
        log(`${who(persona)}: ERROR ${e.message}`);
        continue;
      }
      cells.push(...rows.map((r) => ({ id: `matrix/${key}/${who(persona)}/${r.k.name}`, got: r.got })));
      log(`${who(persona)}: ${rows.map((r) => word(r.got) + (r.got === rule.UNKNOWN ? '' : only(sessionOnly(r, app).sets))).join(' | ')}`);
    }
    const scan = bundleGates(cs[0], ctx.proj);
    if (!cs[0].field && !cs[0].action && !cs[0].component.includes(':')) log(`lwc gate scan skipped: ${cs[0].component} is named by identifier, name its componentName to scan the bundle`);
    for (const g of scan?.gates ?? []) {
      if (g.status === 'NOT_STATIC') { log(`NOT_STATIC lwc gate ${g.permission}: ${g.reason}`); continue; }
      const held = [];
      try { for (const persona of personas.values()) held.push(await personaHold({ ...cs[0], persona }, 'CustomPermission', g.permission, ctx)); } catch (e) {
        notUsage(e);
        errors.push({ name: `matrix/${key}/lwc gate ${g.permission}`, message: e.message });
        log(`lwc gate ${g.permission}: ERROR ${e.message}`);
        continue;
      }
      // Blocks read the permission both ways: one line per polarity, so none is hidden behind the first.
      const polarities = [...new Set(g.gates.map((x) => x.shownWhenHeld))];
      for (const shownWhenHeld of polarities) log(`lwc gate ${g.permission}${polarities.length > 1 ? ` (blocks shown when ${shownWhenHeld ? 'held' : 'not held'})` : ''}: ${[...personas.values()].map((p, i) => `${who(p)} ${held[i].ok === shownWhenHeld ? 'shown' : 'hidden'}${only(held[i].session)}`).join(' | ')}`);
    }
  }
  const unknown = cells.filter((x) => x.got === rule.UNKNOWN).length;
  log(`matrix ${groups.size} component(s), ${cells.length} cells, ${unknown} UNKNOWN${errors.length ? `, ${errors.length} ERROR` : ''}${stopped ? ', stopped by a signal' : ''}`);
  return { cells, errors, stopped };
}

async function runVisible(checks, ctx) {
  const out = [];
  for (const c of checks) {
    if (ctx.signal?.aborted) break;
    try { out.push(...await visibleCheck(c, ctx)); } catch (e) { notUsage(e); out.push({ check: c.id, name: c.id, status: 'error', error: e.message }); }
  }
  return out;
}

async function runPages(checks, ctx) {
  const out = [];
  for (const c of checks) {
    if (ctx.signal?.aborted) break;
    try { out.push(tagged(await pageCheck(c, ctx), 'predicted')); } catch (e) { notUsage(e); out.push({ check: c.id, name: c.field, status: 'error', error: e.message }); }
  }
  return out;
}

// The SetupEntityAccess rows for one setup entity (a class, a flow), its type filter optional: a FROM and WHERE to extend.
const setupAccess = (id, type) => `SetupEntityAccess WHERE ${type ? `SetupEntityType = '${type}' AND ` : ''}SetupEntityId = '${sq(id)}'`;

// Whether the persona can call the class: grants come from the profile's own set and the named sets, a branch file else the org.
// Under System.runAs Apex ignores class access, so a record check cannot see a missing grant.
async function classCheck(c, name, ctx) {
  const { s, api, proj } = ctx;
  const rest = queryOf(s, api);
  const [ns, bare] = splitNs(name);
  const org = (await rest(`SELECT Id, ApiVersion FROM ApexClass WHERE Name = '${sq(bare)}'${nsRule('NamespacePrefix', ns, proj)} ORDER BY NamespacePrefix NULLS FIRST LIMIT 1`))[0];
  // The unprefixed file stands for ns__Name only in the project's own namespace.
  const own = ownName(proj.namespace, name);
  const onBranch = [...new Set([name, own])].map((n) => ({ cls: classFile(proj, n, '.cls'), meta: classFile(proj, n, '.cls-meta.xml') })).find((x) => x.cls || x.meta);
  if (!org && !onBranch) throw new Error(`no Apex class ${name} in the org or on the branch`);
  const ver = onBranch?.meta && readIn(onBranch.meta, 'utf8').match(/<apiVersion>([\d.]+)<\/apiVersion>/)?.[1];
  const apiNote = ver ? `class API ${ver} from branch` : org ? `class API ${Number(org.ApiVersion).toFixed(1)} from org` : 'class API unknown';
  const mine = new Set([name, own].filter(Boolean).map((n) => n.toLowerCase()));
  const access = (ids) => (org ? rest(`SELECT Id FROM ${setupAccess(org.Id)} AND ParentId IN (${ids.map((x) => `'${sq(x)}'`).join(',')}) LIMIT 1`).then((r) => r.length > 0) : false);
  // Author Apex reaches every class whatever its access settings (Help, "How Does Apex Class Security Work?").
  const AUTHOR = 'Author Apex';
  // The answer does not depend on the class, so a check's classes share one query per set of ids.
  const seen = ctx.authorApex ?? (ctx.authorApex = new Map());
  const author = (ids, muting) => {
    const key = [...ids].sort().join();
    if (!seen.has(key)) seen.set(key, rest(`SELECT Id FROM ${muting ? 'MutingPermissionSet' : 'PermissionSet'} WHERE Id IN (${ids.map((x) => `'${sq(x)}'`).join(',')}) AND PermissionsAuthorApex = true LIMIT 1`).then((r) => r.length > 0)
      // A failed query is not kept: the next class asks again.
      .catch((e) => { seen.delete(key); throw e; }));
    return seen.get(key);
  };
  const read = await personaGrants(c, {
    rest, proj,
    // Both reasons, so a group's muting can take away one and leave the other; Author Apex is not asked when access grants and one reason will do.
    orgGrants: async (ids, muting, first) => { const a = await access(ids); return a && first ? [a] : [a, (await author(ids, muting)) && AUTHOR]; },
    fileGrants: (xml) => [block(xml, 'classAccesses').some((b) => mine.has(unxml(b.match(/<apexClass>([^<]*)<\/apexClass>/)?.[1] ?? '').toLowerCase()) && /<enabled>true</.test(b)),
      block(xml, 'userPermissions').some((b) => /<name>AuthorApex<\/name>/.test(b) && /<enabled>true</.test(b)) && AUTHOR],
  });
  const detail = `${read.from}; ${apiNote}`;
  // A class only the branch holds has no org grants yet: whatever the org says of it is the branch's answer.
  const base = { check: c.id, name, detail, evidence: sourced(read.branch || !org) };
  // As grantResult: an expected yes only a session-based source gives is the page's; an unexpected one stays a FAIL.
  if (c.expect.access && read.session) return { ...base, status: 'handoff', error: onlyInSession(c, `can call ${name}`, read.session) };
  if (read.ok === c.expect.access) return { ...base, status: 'pass' };
  return { ...base, status: 'fail', error: read.ok ? `${whoOf(c)} can call ${name}, the requirement says not` : `${whoOf(c)} cannot call ${name}` };
}

// A grants verb: its ObjectPermissions column and the branch file tags that grant it; View or Modify All on the object implies the lesser.
const VERBS = { read: ['Read', 'allowRead|viewAllRecords|modifyAllRecords'], create: ['Create', 'allowCreate'], edit: ['Edit', 'allowEdit|modifyAllRecords'], delete: ['Delete', 'allowDelete|modifyAllRecords'] };
// A grants permission check. Object and field checks run as runAs Apex (runnerFor), so one here is a bug, never a read.
async function grantsCheck(c, ctx) {
  if (!c.permission) throw new Error(`bug: grants check ${c.id} has no permission, and object and field checks run under runAs, not here`);
  return [await permissionGrant(c, ctx, queryOf(ctx.s, ctx.api))];
}

// One verb on one object: the persona's branch set row decides it, else the org's rows, then Modify or View All Data.
// An object no org set holds a row for (Task, Event) has none to read: an ERROR. memo keeps that row query across verbs.
async function objectGrant(c, ctx, sobject, verb, memo) {
  const { proj } = ctx;
  const rest = queryOf(ctx.s, ctx.api);
  const [col, tags] = VERBS[verb];
  let inFile = false;
  const got = await personaGrants(c, {
    rest, proj,
    // A muting set mutes only the permission it names, and its row decides nothing.
    fileGrants: (xml, muting) => { const m = objectRows(xml, c, proj); if (!muting) inFile ||= m.length > 0; return m.some((b) => new RegExp(muting ? `<allow${col}>true<` : `<(${tags})>true<`).test(b)); },
    // userObjectRead's grantedBy asks the same WHERE for a fail, so both build it with objectFrom.
    orgGrants: async (ids) => (await rest(`SELECT Id FROM ${objectFrom(sobject, verb)} AND ParentId IN (${inList(ids)}) LIMIT 1`)).length > 0,
  });
  // A session-based yes still asks the All Data flags, which may give it outside the session; pick: the flag that decides.
  const all = got.ok && !got.session ? null : await allData(c, ctx, verb);
  const pick = all && (!got.ok || !all.session) ? all : null;
  const ok = got.ok || Boolean(all);
  // The flag of whichever answered: the rows, else Modify or View All Data. memo.rows holds the query, so verbs run together share it.
  if (!ok && !inFile && !(await (memo.rows ??= rest(`SELECT Id FROM ObjectPermissions WHERE SobjectType = '${sq(sobject)}' LIMIT 1`).then((r) => r.length > 0)))) {
    throw Object.assign(new Error(`no permission set in the org holds a row for ${c.object}, so permission rows do not decide its access: no answer`), { code: 'NO_ROWS' });
  }
  return { ok, from: pick?.from ?? got.from, branch: pick ? pick.branch : got.branch, session: pick ? pick.session : got.session };
}

// The session-based sets a grants object or field check's verb rests on, from objectGrant or fieldLevel; none when another source grants it or nothing does.
// Rows that cannot answer (NO_ROWS: Task, Event, a field only the branch holds) are no session grant, so the FAIL stays; any other error throws.
async function sessionGrant(c, verb, ctx) {
  const d = await describeOf(ctx, c.object);
  const sobject = d?.name ?? c.object;
  try {
    if (!c.field) { const g = await objectGrant(c, ctx, sobject, verb, {}); return g.ok ? g.session : undefined; }
    // A field verb also needs the object verb under runAs: either side resting on a session-based set can be why it said no.
    const o = await objectGrant(c, ctx, sobject, verb, {});
    const g = await fieldLevel(c, ctx, describeField(d, c.field), branchField(ctx.branch, c.object, c.field), sobject, verb);
    return o.ok && g.fls ? [...new Set([...(o.session ?? []), ...(g.session ?? [])])] : undefined;
  } catch (e) {
    if (e.code !== 'NO_ROWS') throw e;
    return undefined;
  }
}

// The sets that grant one verb on the object, for a fail.
const objectFrom = (sobject, verb) => `ObjectPermissions WHERE SobjectType = '${sq(sobject)}' AND Permissions${VERBS[verb][0]} = true`;

// The user permissions that give a verb on every object: Modify All Data gives each one, View All Data read alone.
const allDataFor = (verb) => ['ModifyAllData', ...(verb === 'read' ? ['ViewAllData'] : [])];
// They have no rows (the org's are 000 Ids), so they are read as user permissions, sets, groups and muting counted.
// Returns their source and whether a branch file decided, or null.
async function allData(c, ctx, verb) {
  for (const p of allDataFor(verb)) {
    const h = labelled(await personaHold(c, 'UserPermission', p, ctx), p.replace(/\B[A-Z]/g, ' $&'));
    if (h) return h;
  }
  return null;
}
// A held grant's source with the grant's label added, else null.
const labelled = (g, label) => (g.ok ? { from: `${g.from}, ${label}`, branch: g.branch, session: g.session } : null);
// View All Fields on the object grants read of its fields: a branch set file's viewAllFields. The org writes a read row per
// permissionable field (3 org sets, 2026-12-01) but a compound's part, which canRead reads by its compound's row; API 63.0.
async function viewAllFields(c, ctx) {
  const { proj } = ctx;
  return labelled(await personaGrants(c, {
    rest: queryOf(ctx.s, ctx.api), proj,
    fileGrants: (xml) => objectRows(xml, c, proj).some((b) => /<viewAllFields>true</.test(b)),
    orgGrants: async () => false,
  }), 'View All Fields');
}

// One field verb's FLS (canRead, or View All Fields for read); an exempt field is granted, but edit needs a writable flag.
// writable: the flags a write needs (a flow passes its element's); resolved: the persona is resolved, so exempt reads no grant.
async function fieldLevel(c, ctx, f, fieldXml, sobject, verb, writable = (x) => x.updateable || x.createable, resolved = false) {
  const exempt = unpermissionable(c, f, fieldXml);
  const fromFile = fieldFromFile(c, f, fieldXml);
  // A describe exemption lifts FLS only: edit still needs a writable field (createable keeps a non-reparentable master-detail).
  const locked = exempt && verb === 'edit' && !fromFile && !writable(f);
  const got = exempt && resolved ? {} : await canRead(c, { ...ctx, verb, names: { object: sobject, field: f?.name ?? c.field, compound: f?.compoundFieldName } });
  // View or Modify All Data do not override field-level security (Help, users_profiles_view_all_mod_all): only View All Fields does.
  // A session-based read still asks View All Fields, which may give it outside the session.
  const all = exempt || (got.ok && !got.session) || verb !== 'read' ? null : await viewAllFields(c, ctx);
  const fls = !locked && (exempt || got.ok || Boolean(all));
  // The session-based sources the field side rests on: none when exempt or when View All Fields holds without one.
  const session = exempt || (all && !all.session) ? undefined : got.ok ? got.session : all?.session;
  // A field the org lacks has no org rows: only a branch set's row for it decides, as pageCheck says.
  if (!fls && !f && !got.inFile) throw Object.assign(new Error(`${verb} access to ${c.object}.${c.field} is not checkable: the org lacks the field and no permission set on the branch holds a row for it`), { code: 'NO_ROWS' });
  return { exempt, fromFile, locked, got, all, fls, session };
}

// Whether the persona holds a custom permission (a branch file or an org row by that name) or else a user permission.
async function permissionGrant(c, ctx, rest) {
  const { proj } = ctx;
  const [ns, bare] = splitNs(c.permission);
  const custom = ownFile(proj, (n) => `customPermissions/${n}.customPermission-meta.xml`, c.permission) != null
    || (await rest(`SELECT Id FROM CustomPermission WHERE DeveloperName = '${sq(bare)}'${nsRule('NamespacePrefix', ns, proj)} LIMIT 1`)).length > 0;
  // A misspelt name must be an ERROR, never a held: false pass: a user permission is a column of PermissionSet.
  if (!custom && !(await describeSet(ctx)).has(`permissions${c.permission.toLowerCase()}`)) throw new Error(`no custom permission or user permission ${c.permission} in the org or on the branch`);
  const got = await personaHold(c, custom ? 'CustomPermission' : 'UserPermission', c.permission, ctx);
  const mine = c.permission.toLowerCase();
  const by = !c.expect.held || got.ok ? null : custom
    ? await grantedBy(ctx, (xml) => block(xml, 'customPermissions').some((b) => sameName(proj.namespace, unxml(b.match(/<name>([^<]*)<\/name>/)?.[1] ?? ''), c.permission) && /<enabled>true</.test(b)),
      `SetupEntityAccess WHERE SetupEntityId IN (SELECT Id FROM CustomPermission WHERE DeveloperName = '${sq(bare)}'${nsRule('NamespacePrefix', ns, proj)})`, 'Parent.')
    : await grantedBy(ctx, (xml) => block(xml, 'userPermissions').some((b) => (b.match(/<name>([^<]*)<\/name>/)?.[1] ?? '').toLowerCase() === mine && /<enabled>true</.test(b)),
      `PermissionSet WHERE Permissions${c.permission} = true`);
  return grantResult(c, `held ${c.permission}`, got, got.ok, c.expect.held, [`holds ${c.permission}`, `does not hold ${c.permission}`], by, 'an action');
}
// The PermissionSet describe's field names in lower case, once per run; a failed describe is not kept.
const describeSet = (ctx) => (ctx.setFields ??= ctx.api.call(ctx.s, '/sobjects/PermissionSet/describe', { as: 'admin' }).then((d) => new Set(d.fields.map((f) => f.name.toLowerCase()))).catch((e) => { ctx.setFields = undefined; throw e; }));

async function runGrants(checks, ctx) {
  const out = [];
  for (const c of checks) {
    if (ctx.signal?.aborted) break;
    // A read the stop cut short is no answer: the run lists the check STOPPED.
    try { out.push(...await grantsCheck(c, ctx)); } catch (e) { if (ctx.signal?.aborted) break; notUsage(e); out.push({ check: c.id, name: c.permission ?? (c.field ? `${c.object}.${c.field}` : c.object), status: 'error', error: e.message }); }
  }
  return out;
}

// sf_preflight's object read for its real user (ctx.self): the platform's UserEntityAccess row, through the data API
// (Tooling gave three columns wrong). A false row is no access; no row is no answer, so an ERROR, never a FAIL.
async function userObjectRead(checks, ctx) {
  const rest = queryOf(ctx.s, ctx.api);
  return Promise.all(checks.map(async (c) => {
    const row = { check: c.id, name: c.object };
    try {
      const d = await describeOf(ctx, c.object);
      if (!d) return { ...row, status: 'error', error: `no object ${c.object} in the org` };
      const [entity] = await rest(`SELECT DurableId FROM EntityDefinition WHERE QualifiedApiName = '${sq(d.name)}'`);
      const [uea] = entity?.DurableId ? await rest(`SELECT IsReadable FROM UserEntityAccess WHERE UserId = '${sq(ctx.self)}' AND EntityDefinitionId = '${sq(entity.DurableId)}'`) : [];
      if (!uea) return { ...row, status: 'error', error: `UserEntityAccess has no row for ${ctx.self} on ${c.object}, so it gives no answer` };
      if (uea.IsReadable) return { ...row, status: 'pass', evidence: 'verified', detail: "the user's UserEntityAccess row" };
      // The row leaves out a session-based set until a session activates it: one assigned that grants read makes a false row no answer.
      const { PARENT_FIELDS, parentName, sessionBased } = require('./validity');
      const sess = (await rest(`SELECT ${PARENT_FIELDS} FROM ${objectFrom(d.name, 'read')} AND ParentId IN ${activeSets(ctx.self)}`)).filter((r) => sessionBased(r.Parent)).map(parentName);
      if (sess.length) return { ...row, status: 'handoff', error: `UserEntityAccess says ${ctx.self} cannot read ${c.object}, but it holds the session-based ${sess.join(', ')}, which grants read only in a session that activates it; ${noFlow(sess)}` };
      return { ...row, status: 'fail', evidence: 'verified', error: `${whoOf(c)} cannot read ${c.object}; ${await grantedBy(ctx, () => false, objectFrom(d.name, 'read'), 'Parent.')}` };
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      notUsage(e);
      return { ...row, status: 'error', error: e.message };
    }
  }));
}

// flowAccess: the run line's context sentence by runInMode (absent is DefaultMode); only the two user modes get data lines.
const RUN_MODES = {
  DefaultMode: 'runs in user context when launched from the UI (measured: a quick action): object, field and sharing limits apply, restriction rules too; a system-context caller runs it in system context',
  UserMode: 'runs in user context and enforces user permissions, even under a system-context caller',
  SystemModeWithSharing: 'runs in system context with sharing: the persona\'s object and field limits do not apply; sharing does',
  SystemModeWithoutSharing: 'runs in system context without sharing: the persona\'s object, field and sharing limits do not apply',
};
const USER_MODES = ['DefaultMode', 'UserMode'];
// A data element's tag and the object verb it needs.
const FLOW_VERBS = { recordLookups: 'read', recordCreates: 'create', recordUpdates: 'edit', recordDeletes: 'delete' };
const firstOf = (src, tag) => block(src, tag)[0]?.trim() || undefined;
// A flow's data elements as [tag, element], each without its processMetadataValues, which hold a <name> of their own.
const dataElements = (xml) => Object.keys(FLOW_VERBS).flatMap((tag) => block(xml, tag).map((x) => [tag, x.replace(/<processMetadataValues>[\s\S]*?<\/processMetadataValues>/g, '')]));
// The fields a data element names: those a Get reads out (queried too), those it sets, and its filter and sort fields.
const elementFields = (b) => {
  const fieldsIn = (tag) => block(b, tag).map((a) => firstOf(a, 'field')).filter(Boolean);
  const queried = block(b, 'queriedFields').map((x) => x.trim());
  return { outputs: [...fieldsIn('outputAssignments'), ...queried], queried, inputs: fieldsIn('inputAssignments'), filters: [...fieldsIn('filters'), ...block(b, 'sortField').map((x) => x.trim())] };
};
const INACTIVE = 'The flow must be active. If you later deactivate the flow, the action doesn\'t appear at runtime.';

// Whether the persona can run a screen flow from the branch, the context it runs in, and in user context the grants its data elements need.
async function flowAccessCheck(c, ctx) {
  const { proj } = ctx;
  const rest = queryOf(ctx.s, ctx.api, ctx.signal);
  const xml = flowXml(proj, c.flow);
  if (xml == null) throw new Error(`flowAccess reads the flow from the branch: no flows/${c.flow}.flow-meta.xml`);
  const type = firstOf(xml, 'processType');
  if (type !== 'Flow') throw new Error(`${c.flow} is not a screen flow (processType ${type})`);
  const want = c.expect.run;
  // grant: the branch set test and the org's FROM and path for grantedBy, set where grants decide the run.
  let got, grant, def;
  // Looked up once, when the org is asked; a flow only the branch holds has no row, so no org set enables it.
  const flowDef = async () => { if (def === undefined) def = (await rest(`SELECT DurableId, ActiveVersionId FROM FlowDefinitionView WHERE ApiName = '${sq(c.flow)}'${nsRule('NamespacePrefix', null, proj)} ORDER BY NamespacePrefix NULLS FIRST LIMIT 1`))[0] ?? null; return def; };
  const restricted = firstOf(xml, 'isAdditionalPermissionRequiredToRun') === 'true';
  const status = firstOf(xml, 'status');
  // A non-Active flow (no status deploys as Draft) runs for no one unless the org keeps an active version, which still runs (measured).
  if (status !== 'Active') {
    const said = statusLabel(status);
    if ((await flowDef())?.ActiveVersionId) throw new Error(`flows/${c.flow} has ${said} on the branch, but the org's active version keeps running (measured: a Draft or Obsolete deploy adds an inactive version), so the branch file does not say what the persona runs. Update or remove the check if the branch turns the flow off on purpose`);
    got = { ok: false, from: `${said} on the branch: no one can run it (Help, flow_distribute_internal_action: "${INACTIVE}")`, branch: true };
  } else if (restricted) {
    // A restricted flow runs for a persona a set or the profile enables it for; Run Flows is not needed (measured).
    const enables = (x) => block(x, 'flowAccesses').some((b) => sameName(proj.namespace, unxml(b.match(/<flow>([^<]*)<\/flow>/)?.[1] ?? ''), c.flow) && /<enabled>true</.test(b));
    got = await personaGrants(c, { rest, proj, fileGrants: enables, orgGrants: async (ids) => { const d = await flowDef(); return d ? (await rest(`SELECT Id FROM ${setupAccess(d.DurableId, 'FlowDefinition')} AND ParentId IN (${inList(ids)}) LIMIT 1`)).length > 0 : false; } });
    // A flow the org lacks has no org row to grant it: only the branch sets can be named.
    if (want && !got.ok) grant = [enables, (await flowDef()) ? setupAccess(def.DurableId, 'FlowDefinition') : null, 'Parent.', 'no set in the branch grants it, and the org does not hold the flow'];
  } else {
    // Run Flows, else Manage Flow (Help: "Run Flow or Manage Flow"), the PermissionsManageInteraction column.
    const run = await personaHold(c, 'UserPermission', 'RunFlow', ctx);
    // A session-based Run Flows still asks Manage Flow, which may let the persona run it outside the session.
    const manage = run.ok && !(want && run.session) ? null : await personaHold(c, 'UserPermission', 'ManageInteraction', ctx);
    got = manage?.ok && !(run.ok && manage.session) ? { ok: true, ...labelled(manage, 'Manage Flow') } : run;
    grant = [(x) => block(x, 'userPermissions').some((b) => /<name>(RunFlow|ManageInteraction)<\/name>/.test(b) && /<enabled>true</.test(b)), 'PermissionSet WHERE (PermissionsRunFlow = true OR PermissionsManageInteraction = true)'];
  }
  const by = want && !got.ok && grant ? await grantedBy(ctx, ...grant) : null;
  const mode = firstOf(xml, 'runInMode') ?? 'DefaultMode';
  const context = Object.hasOwn(RUN_MODES, mode) ? RUN_MODES[mode] : `runInMode ${mode} not known: limits not read`;
  // A persona that cannot run the flow never reaches its data elements.
  const user = USER_MODES.includes(mode);
  const note = user && !got.ok ? '; data not read: the persona cannot run the flow' : '';
  // An org answer is verified only when the org's active version agrees with the branch on the two inputs read above.
  let version = '', agrees = false;
  if (!got.branch) {
    const v = (await flowDef())?.ActiveVersionId;
    const m = v ? (await toolingOf(ctx.s, ctx.api, ctx.signal)(`SELECT Metadata FROM Flow WHERE Id = '${sq(v)}'`))[0]?.Metadata : null;
    const differ = m ? [['restricted', m.isAdditionalPermissionRequiredToRun === true, restricted], ['runInMode', m.runInMode ?? 'DefaultMode', mode]].filter(([, o, b]) => o !== b).map(([k, o, b]) => `${k} ${o} vs ${b}`) : [];
    agrees = !!m && !differ.length;
    version = `; ${!m ? `the org has no active version of ${c.flow}` : agrees ? 'the org\'s active version matches the branch flow' : `the org's active version differs: ${differ.join(', ')}`}`;
  }
  const out = [grantResult(c, `${c.flow} run`, { from: `${got.from}; ${context}${note}${version}`, branch: got.branch || !agrees, session: got.session }, got.ok, want, [`can run ${c.flow}`, `cannot run ${c.flow}`], by, 'a run')];
  // Data lines answer the requirement only for a persona that should run the flow and can.
  if (user && got.ok && want) out.push(...await flowData(c, ctx, xml));
  // The screens are worth a browser only where the persona should reach them and can.
  if (got.ok && want) out.push({ check: c.id, name: `${c.flow} screens`, status: 'handoff', error: 'what the screens show and save needs a browser' });
  return out;
}

// One field verb for a flow element, read through fieldLevel; need is the describe flag a Create or Update needs to set it.
async function flowField(c, ctx, o, field, verb, need) {
  // On an object only the branch holds, a standard field (Id, Name, OwnerId) has no field-level security to read;
  // whether it can be set is a describe flag the org cannot give, so edit is not read. unread: the hand-off's reason.
  if (verb === 'read' && field.toLowerCase() === 'id') return { fls: true };
  if (!o.d && /__s$/i.test(field)) return { fls: false, unread: 'a compound part on an object the org lacks: not read' };
  if (!o.d && !/__c$/i.test(field)) return verb === 'read' ? { fls: true } : { fls: false, unread: `edit of ${c.object}.${field} not read: the org lacks the object, so its describe flags are not read` };
  const f = describeField(o.d, field);
  const fieldXml = branchField(ctx.proj, c.object, field);
  if (!f && !fieldXml) throw new Error(`no field ${field} on ${c.object} in the org or on the branch`);
  return fieldLevel({ ...c, field }, ctx, f, fieldXml, o.sobject, verb, need && ((x) => x[need]), true);
}

// The data lines: per Get, Create, Update and Delete element, its object verb and the fields it names; one pass line when nothing is found.
async function flowData(c, ctx, xml) {
  const out = [];
  // Per object: its describe, once per run, and objectGrant's memo for this check, whose row query is the object's own.
  const objects = new Map();
  const objectOf = (o) => objects.get(o) ?? objects.set(o, describeOf(ctx, o).then((d) => ({ d, sobject: d?.name ?? o, memo: {} }))).get(o);
  const elements = dataElements(xml);
  for (const [tag, b] of elements) {
    // A grant read carries no signal, so a stop during it is caught at the next element or after the last; the run lists the check STOPPED.
    ctx.signal?.throwIfAborted();
    const verb = FLOW_VERBS[tag];
    // An element-level line is named by the element; a field's line adds the field (and filter), so each result id is its own.
    // An element named as a check-level line (run, screens) adds " element", so its id cannot equal that line's.
    const el = firstOf(b, 'name');
    const own = ['run', 'screens'].includes(el) ? `${el} element` : el;
    const line = (status, error, field) => out.push(tagged({ check: c.id, name: `${c.flow} ${own}${field ? ` ${field}` : ''}`, status, error }, 'predicted'));
    const object = firstOf(b, 'object');
    if (!object) { line('handoff', 'object from a variable: not read'); continue; }
    // The name reaches a describe path and SOQL.
    if (!FIELD.test(object)) { line('error', `object ${object} is not a plain API name`); continue; }
    const co = { ...c, object };
    try {
      const o = await objectOf(object);
      if (!o.d && !branchDir(ctx.proj, `objects/${object}`)) throw new Error(`no object ${object} in the org or on the branch`);
      const grant = await objectGrant(co, ctx, o.sobject, verb, o.memo);
      if (!grant.ok) {
        line('fail', `cannot ${verb} ${object}; the flow ends with an error (Help: flow_distribute_context)`);
        continue;
      }
      // What only a session-based source gives this element, and those sources: objectGrant and fieldLevel name none when another source gives it.
      const only = new Set(), sets = new Set();
      const rests = ({ session = [] }, what) => session.forEach((n) => { only.add(what); sets.add(n); });
      rests(grant, `${verb} ${object}`);
      const { outputs, queried, inputs, filters } = elementFields(b);
      const getFields = new Set(verb === 'read' ? outputs : []);
      if (verb === 'read') {
        if (firstOf(b, 'storeOutputAutomatically') === 'true' && !queried.length) line('handoff', 'stores all fields: not measured', 'all fields');
        for (const field of getFields) {
          const r = await flowField(co, ctx, o, field, 'read');
          if (r.unread) line('handoff', r.unread, `${object}.${field}`);
          else if (!r.fls) line('fail', `cannot read ${object}.${field}; the flow ends with an error (measured)`, `${object}.${field}`);
          rests(r, `read ${object}.${field}`);
        }
      } else if (verb !== 'delete') {
        const need = verb === 'create' ? 'createable' : 'updateable';
        for (const field of new Set(inputs)) {
          const r = await flowField(co, ctx, o, field, 'edit', need);
          if (r.unread) line('handoff', r.unread, `${object}.${field}`);
          else if (!r.fls) line('handoff', `cannot edit ${object}.${field}: ${r.locked ? `not permissionable, and the describe says the field is not ${need}` : 'not measured (Help: the field is inaccessible to the flow)'}`, `${object}.${field}`);
          rests(r, `edit ${object}.${field}`);
        }
      }
      // Filter and sort fields are read too, unmeasured; a field the Get already reads has its own line.
      for (const field of new Set(filters)) {
        const r = getFields.has(field) ? { fls: true } : await flowField(co, ctx, o, field, 'read');
        if (!r.fls) line('handoff', r.unread ?? `filters or sorts on ${object}.${field} it cannot read: not measured`, `${object}.${field} filter`);
        rests(r, `read ${object}.${field}`);
      }
      // As grantResult: access that only a session gives is the page's, so no data PASS follows; a FAIL above stays.
      if (sets.size) line('handoff', onlyInSession(c, `can ${[...only].join(', ')}`, [...sets], `an error or a missing value at ${el}`));
    } catch (e) { if (ctx.signal?.aborted) throw e; notUsage(e); line('error', e.message); }
  }
  ctx.signal?.throwIfAborted();
  // A flow with no data element claims no grant: its subflows and actions are not read.
  const detail = elements.length ? 'every object and field its Get, Create, Update and Delete elements name is granted, filters and sorts included; a Get Records still leaves out records the persona cannot see (restriction rules included, measured)'
    : 'no Get, Create, Update or Delete element, so no object or field grant was read; subflows and actions are not read';
  if (!out.length) out.push(tagged({ check: c.id, name: `${c.flow} data`, status: 'pass', detail }, 'predicted'));
  return out;
}

// An object's describe, undefined for a 404, once per run; a blip is read again once, and a failed one is not kept.
// A namespaced org answers a bare custom name with 404 (measured, PD-2208), so it is tried again as <ns>__<name>.
function describeOf(ctx, o) {
  const m = (ctx.describes ??= new Map());
  const one = (n) => require('./validity').retryOnce(() => ctx.api.call(ctx.s, `/sobjects/${n}/describe`, { as: 'admin', signal: ctx.signal }), undefined, ctx.signal).catch((e) => { if (e.evidence?.status !== 404) throw e; });
  const ns = ctx.proj?.namespace;
  const bare = ns && o.split('__').length === 2;
  if (!m.has(o)) m.set(o, one(o).then((d) => d ?? (bare ? one(`${ns}__${o}`) : undefined)).catch((e) => { m.delete(o); throw e; }));
  return m.get(o);
}

async function runFlowAccess(checks, ctx) {
  const out = [];
  for (const c of checks) {
    if (ctx.signal?.aborted) break;
    // A read the stop cut short is no answer: the run lists the check STOPPED.
    try { out.push(...await flowAccessCheck(c, ctx)); } catch (e) { if (ctx.signal?.aborted) break; notUsage(e); out.push({ check: c.id, name: c.flow, status: 'error', error: e.message }); }
  }
  return out;
}

// A recordAccess verb and its UserRecordAccess column; share is full access.
const ACCESS = { read: 'HasReadAccess', edit: 'HasEditAccess', delete: 'HasDeleteAccess', transfer: 'HasTransferAccess', share: 'HasAllAccess' };
// The record page's own action that shows each verb the UI API read does not answer.
const ACTION = { edit: 'Edit', delete: 'Delete', transfer: 'Change Owner', share: 'Sharing' };
const soqlValue = (v) => (typeof v === 'string' ? `'${sq(v)}'` : String(v));
const nap = (ms) => new Promise((r) => { setTimeout(r, ms); });
// An object's sharing model tags and their EntityDefinition columns, which hold the same values (measured on sfui-pool-1).
const MODELS = [['sharingModel', 'InternalSharingModel'], ['externalSharingModel', 'ExternalSharingModel']];
// A value as text, its keys sorted; nil, empty and whitespace are all "".
const canon = (v) => (v && typeof v === 'object' ? (Array.isArray(v) ? `[${v.map(canon)}]` : `{${Object.keys(v).sort().map((k) => `${k}:${canon(v[k])}`)}}`) : JSON.stringify(String(v ?? '').trim()));
// A SharingRules body's rules by kind and name; xmlObj gives one rule as an object, more as an array.
// A body or rule with only whitespace inside reads as text, not an element, so it holds no rules.
const rulesOf = (o) => new Map(Object.entries(o && typeof o === 'object' ? o : {}).filter(([k]) => k !== 'fullName').flatMap(([kind, v]) => [].concat(v ?? []).filter((r) => r && typeof r === 'object').map((r) => [`${kind} ${r.fullName}`, r])));
// Each branch rule is in the org (or off: it grants nothing), and each key it sets, but UNSEEN, has its value in the org's rule.
// An empty or nil key sets nothing, so it decides on neither side; a key only the org sets (a newer API's) is no difference.
const UNSEEN = ['label', 'description', 'masterLabel', 'fullName', 'version'];
const inOrg = (org, branch, off = () => false) => [...branch].every(([n, r]) => (org.has(n) ? Object.keys(r).every((k) => UNSEEN.includes(k) || canon(r[k]) === '""' || canon(org.get(n)[k]) === canon(r[k])) : off(r)));
const differs = (key, what = 'sharing change') => `${key} on the branch differs from the org: deploy the ${what}, then run again`;
// A value with its names as one project spells them: case, runs of space, its own ns__ and the order of a list are no
// difference. A quoted text of a rule's filter stays as it is.
const plainly = (v, ns) => (Array.isArray(v) ? v.map((x) => plainly(x, ns)).sort((a, b) => (canon(a) < canon(b) ? -1 : 1))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plainly(x, ns)]))
    : String(v ?? '').split(/('[^']*'|"[^"]*")/).map((x, i) => (i % 2 ? x : x.toLowerCase().replace(/\s+/g, ' ').replace(/\w+/g, (w) => ownName(ns, w, { object: true })))).join('').trim());
// An entry's switches (what it grants) against the rest of it, which says what it is about. An entry with every switch off
// has no row in the org (measured on a scratch org: objects and user permissions).
const isSwitch = ([k, v]) => k === 'visibility' || ['true', 'false', ''].includes(v);
const allOff = (r) => { const on = Object.entries(r).filter(isSwitch).map(([, v]) => v); return on.length > 0 && on.every((v) => ['false', 'hidden', ''].includes(v)); };
// The types compared entry by entry: the Metadata API type, its file, and its entries of a body. A mute of readable alone
// stores no row (measured), so it is no entry.
const entriesOf = (o) => new Map(Object.entries(o).flatMap(([kind, v]) => [].concat(v).filter((r) => r && typeof r === 'object').map((r) => [`${kind} ${canon(Object.fromEntries(Object.entries(r).filter((e) => !isSwitch(e) && !UNSEEN.includes(e[0]))))}`, r])));
const COPIES = {
  profiles: ['Profile', profileFile, entriesOf],
  restrictionRules: ['RestrictionRule', ruleFile, (o) => new Map(Object.keys(o).length ? [['rule', o]] : [])],
  mutingpermissionsets: ['MutingPermissionSet', muteFile, (o) => new Map([...entriesOf(o)].filter(([k, r]) => !k.startsWith('fieldPermissions ') || r.editable === 'true'))],
};
// Why the org's copy of a profile, restriction rule or muting set differs from the branch file, else null. A profile file can
// be partial, so what it leaves out is no difference; a muting set's file is the whole set.
async function copyDiffers(key, ctx) {
  const { proj } = ctx;
  const [type, file, entries] = COPIES[keyType(key)];
  const name = key.split('/')[1];
  const read = (o) => entries(plainly(o && typeof o === 'object' ? o : {}, proj.namespace));
  const want = read(ranlog.xmlObj(branchFile(proj, file(name)) ?? '')[type]);
  if (!want.size && type !== 'MutingPermissionSet') return null;
  const have = read(await orgCopy(type, [name, ...(proj.namespace ? [`${proj.namespace}__${name}`] : [])], ctx));
  const dropped = type === 'MutingPermissionSet' && [...have].some(([n, r]) => !want.has(n) && !allOff(r));
  return dropped || !inOrg(have, want, type === 'RestrictionRule' ? undefined : allOff) ? differs(key, 'change') : null;
}
// Why the org's copy differs from the branch file behind a sharingRules/<O>, objects/<O>/<O> or COPIES key, else null.
// An object file decides only by the sharing models it sets; a rule by its name and the keys the branch sets.
async function sharingDiffers(key, ctx) {
  if (COPIES[keyType(key)]) return copyDiffers(key, ctx);
  const { s, api, proj, signal } = ctx;
  const name = key.split('/')[1];
  if (keyType(key) === 'objects') {
    const xml = branchFile(proj, objectFile(name)) ?? '';
    const want = MODELS.map(([tag, col]) => [col, unxml(xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1] ?? '').trim()]).filter(([, v]) => v);
    if (!want.length) return null;
    // In a namespaced org the describe holds the prefixed name, which EntityDefinition is keyed by.
    const d = await describeOf(ctx, name);
    if (!d) throw new Error(`no object ${name} in the org, so its sharing models cannot be compared: deploy it, then run again`);
    const qualified = d.name ?? name;
    const [row] = (await api.call(s, `/query?q=${encodeURIComponent(`SELECT InternalSharingModel, ExternalSharingModel FROM EntityDefinition WHERE QualifiedApiName = '${sq(qualified)}'`)}`, { as: 'admin', signal })).records;
    if (!row) throw new Error(`EntityDefinition has no row for ${qualified}, so its sharing models cannot be compared`);
    return want.some(([col, v]) => row[col] !== v) ? differs(key) : null;
  }
  const org = await orgCopy('SharingRules', [name], ctx);
  const branch = ranlog.xmlObj(branchFile(proj, copyFile(key)) ?? '').SharingRules;
  const [have, want] = [rulesOf(org), rulesOf(branch)];
  // A deploy adds and changes rules but never removes one, so a rule only the org holds is named apart.
  const extra = [...have].filter(([n]) => !want.has(n)).map(([, r]) => r.fullName);
  const why = [inOrg(have, want) ? null : differs(key), extra.length ? `${key}: the org holds ${extra.join(', ')}, which the branch file lacks: a destructive deploy removes ${extra.length > 1 ? 'them' : 'it'}, then run again` : null].filter(Boolean);
  return why.length ? why.join('; ') : null;
}
// A key's compare, once per run for every check covering it; a failed read is not kept.
const comparesSeen = new WeakMap();
const compareOf = (key, ctx) => perRun(comparesSeen, ctx.proj, key, () => sharingDiffers(key, ctx));
// The file of a key that fromOrg gives.
const copyFile = (key) => { const [type, name] = [keyType(key), key.split('/')[1]]; return COPIES[type] ? COPIES[type][1](name) : type === 'objects' ? objectFile(name) : `sharingRules/${name}.sharingRules-meta.xml`; };
// The ERROR of a check that would answer from an org copy the change is not in yet, else null (Dave 2026-12-02 for sharing).
// An item given with no since is no change: one with no file is not compared, and the text does not say which side is behind.
async function notDeployed(c, ctx) {
  try {
    const differ = [];
    for (const k of fromOrg(c, ctx.items)) {
      if (ctx.since) differ.push(await compareOf(k, ctx));
      else if (branchFile(ctx.proj, copyFile(k)) != null && (await compareOf(k, ctx))) differ.push(`${k}: the project and the org differ: retrieve or deploy, then run again`);
    }
    return differ.filter(Boolean).join('; ') || null;
  } catch (e) { notUsage(e); return e.message; }
}
// Whether the persona's real user can read, edit, delete, transfer or share the one record match finds, from UserRecordAccess.
async function recordAccessCheck(c, ctx) {
  const { s, api, sleep = nap, now = () => performance.now() } = ctx;
  const rest = queryOf(s, api);
  // A namespaced org's SOQL knows only the prefixed names the describe gives; an object neither form finds fails the query as before.
  const d = await describeOf(ctx, c.object);
  const sobject = d?.name ?? c.object;
  // A bare field is the exact name, else the project's own ns__ one (sameName); another package's field is not it.
  const own = (f) => (d?.fields.find((x) => x.name.toLowerCase() === f.toLowerCase()) ?? d?.fields.find((x) => sameName(ctx.proj?.namespace, x.name, f)))?.name ?? f;
  const where = Object.entries(c.match).map(([f, v]) => `${own(f)} = ${soqlValue(v)}`).join(' AND ');
  const found = await rest(`SELECT Id FROM ${sobject} WHERE ${where} LIMIT 2`);
  if (found.length !== 1) throw new Error(`match finds ${found.length ? '2 or more' : 'no'} ${c.object} records; it must find exactly 1`);
  const validity = require('./validity'); // at call time: validity loads the browser helpers
  // A set the persona names matches its assignment with the project namespace and case aside, as other verify lookups do.
  // ctx.self: the user a caller names (sf_preflight), read when it has the persona; verify names none.
  const same = (a, b) => sameName(ctx.proj.namespace, a, b);
  const user = await validity.userFor(rest, c.persona, ctx.self, same, true);
  // userFor falls back to another match (one page, or a set name paired otherwise): never answer for the named user with it.
  if (ctx.self && user !== ctx.self) throw new Error(`the named user ${ctx.self} is not among the users read for this persona, so another user's access would answer`);
  const [who] = await rest(`SELECT Username FROM User WHERE Id = '${sq(user)}'`);
  // Object permissions are folded in; restriction rules are not (the object page says it ignores them).
  const q = `SELECT RecordId, HasReadAccess, HasEditAccess, HasDeleteAccess, HasTransferAccess, HasAllAccess FROM UserRecordAccess WHERE UserId = '${sq(user)}' AND RecordId = '${sq(found[0].Id)}'`;
  const asked = Object.keys(c.expect);
  // With timeoutMs, read again every 500 ms until the answer matches, for sharing an async job writes. An expected no is
  // read until the naps or the clock reach timeoutMs, as a share can still arrive: the last read decides.
  let got;
  const end = now() + (c.timeoutMs ?? 0);
  for (let left = c.timeoutMs ?? 0; ; left -= 500) {
    [got] = await rest(q);
    if (!got) throw new Error(`UserRecordAccess has no row for ${who?.Username ?? user} on ${found[0].Id}`);
    if (asked.every((v) => c.expect[v] && got[ACCESS[v]]) || left <= 0 || now() >= end) break;
    // A stop mid-wait leaves the answer unknown: no result, so the run lists the check STOPPED.
    if (ctx.signal?.aborted) return null;
    await sleep(500);
  }
  const name = who?.Username ?? user;
  const yes = asked.filter((v) => got[ACCESS[v]] === true);
  const open = await ruleOpen(c, ctx, { rest, sobject, user, yes });
  // URA ignored a session set not activated (n = 1, 11f); one activated in a session is not measured, so an expected yes
  // for a user holding any session-based source is the page's (choice 2, interim). An unexpected yes stays a FAIL.
  const wants = asked.filter((v) => c.expect[v] === true);
  const held = wants.length ? await validity.setsOf(rest, user) : { session: [] };
  const wanted = held.session.length ? wants.filter((v) => yes.includes(v)) : [];
  // An expected yes that reads no is the page's too, when the persona names such a source, or for a user asked about itself.
  // A name that the user also holds as a regular set or group is that one.
  const named = ctx.self ? held.session : held.session.filter((n) => c.persona.permissionSets.some((p) => same(p, n) && !held.permissionSets.some((x) => same(p, x))));
  const closed = named.length ? wants.filter((v) => !yes.includes(v)) : [];
  const sources = wanted.length ? held.session : closed.length ? named : [];
  const hand = [...new Set([...open.verbs, ...wanted, ...closed])];
  const detail = `read from UserRecordAccess for ${name}; ${open.note}${sources.length ? `; session-based ${sources.join(', ')}` : ''}`;
  const base = { check: c.id, name: `${c.object} ${found[0].Id}`, detail, evidence: 'verified' };
  const off = asked.filter((v) => got[ACCESS[v]] !== c.expect[v] && !hand.includes(v));
  // Any other "no" stays final; a "yes" a rule or a session can take away is the browser's, read as the user (choices 15, 2).
  const why = [open.verbs.length && `${open.verbs.join(', ')} true in UserRecordAccess, which ignores restriction rules`,
    wanted.length && `session-based source: valid only in the session that activates it: ${name} holds ${sources.join(', ')}, so ${wanted.join(', ')} true may need that session`,
    closed.length && `${closed.join(', ')} false in UserRecordAccess, which does not count the session-based ${named.join(', ')} until a session activates ${named.length > 1 ? 'them' : 'it'}`].filter(Boolean);
  // A rule that can remove read hides the whole record, so a 403 settles each verb, unless a session-based source may be what is missing.
  const acts = hand.filter((v) => v !== 'read');
  const look = [(hand.includes('read') || open.hides) && `${asUser(`/ui-api/records/${found[0].Id}?layoutTypes=Full&modes=View`)} (403: no access${sources.length ? ' in that session' : open.hides && acts.length ? ' at all' : ''}${open.hides && acts.length ? '; a record it shows answers read only' : ''})`,
    acts.length && `for ${acts.join(', ')}, open the record page after sf_login_as and look for its own ${acts.map((v) => ACTION[v]).join(', ')} action, which a layout can leave out, so a missing one alone is no answer`].filter(Boolean);
  if (!off.length && hand.length) return { check: c.id, name: base.name, detail, status: 'handoff', error: `${why.join('; ')}: as ${name}, ${look.join('; ')}${sources.length ? `; ${noFlow(sources)}` : ''}` };
  if (!off.length) return { ...base, status: 'pass' };
  return { ...base, status: 'fail', error: off.map((v) => `${v} is ${got[ACCESS[v]]}, the requirement says ${c.expect[v]}`).join('; ') };
}
// The active restriction and scoping rules (Tooling, spec limit 54), once a run. A refused read (400 INVALID_TYPE, 11d) is kept
// as its cause; any other, after its one retry (queryPaged), is the ERROR of each check that waited for it, and is not kept.
const activeRules = (ctx) => (ctx.restrictionRules ??= toolingOf(ctx.s, ctx.api, ctx.signal)('SELECT DeveloperName, TargetEntity, EnforcementType FROM RestrictionRule WHERE IsActive = true').catch((e) => {
  if (!ctx.signal?.aborted && require('./validity').refused(e)) return { unread: e.message };
  ctx.restrictionRules = undefined;
  throw e;
}));
// The verbs of yes a rule on the object can take away: none when no rule targets it or the user holds the bypass,
// View All for read and Modify All for the rest, from the user's own sets and profile. No user-criteria evaluator.
// hides: whether it can take read, and so the whole record, from this user.
async function ruleOpen(c, ctx, { rest, sobject, user, yes }) {
  if (!yes.length) return { verbs: [], note: 'restriction rules not read, as no access asked is true' };
  const rules = await activeRules(ctx);
  const on = rules.unread ? null : rules.filter((r) => String(r.TargetEntity).toLowerCase() === sobject.toLowerCase());
  if (on && !on.length) return { verbs: [], note: `no active restriction or scoping rule on ${sobject}` };
  // A scoping rule sets default views and takes no access away (Dave, finding C): named, never a hand-off.
  const scoping = on ? on.filter((r) => r.EnforcementType === 'Scoping').map((r) => `scoping rule ${r.DeveloperName}`) : [];
  const restrict = on?.filter((r) => r.EnforcementType !== 'Scoping');
  if (restrict && !restrict.length) return { verbs: [], note: `${scoping.join(', ')}, which scopes default views and restricts no access` };
  const which = restrict ? [...restrict.map((r) => `restriction rule ${r.DeveloperName}`), ...scoping].join(', ') : `restriction rules not read (${rules.unread}): can apply`;
  // A session-based set or group not activated grants nothing; its own set says so (measured, sfui-pool-2).
  const sets = activeSets(user, ` AND ${require('./validity').NOT_SESSION}`);
  const [sys, obj] = await Promise.all([rest(`SELECT PermissionsViewAllData, PermissionsModifyAllData FROM PermissionSet WHERE Id IN ${sets}`),
    rest(`SELECT PermissionsViewAllRecords, PermissionsModifyAllRecords FROM ObjectPermissions WHERE SobjectType = '${sq(sobject)}' AND ParentId IN ${sets}`)]);
  const all = (verb) => allDataFor(verb).some((p) => sys.some((r) => r[`Permissions${p}`]));
  const modify = all('edit') || obj.some((r) => r.PermissionsModifyAllRecords);
  const view = modify || all('read') || obj.some((r) => r.PermissionsViewAllRecords);
  const verbs = yes.filter((v) => !(v === 'read' ? view : modify));
  return { verbs, hides: !view, note: `${which}${verbs.length < yes.length ? `; the user bypasses it for ${yes.filter((v) => !verbs.includes(v)).join(', ')} (${modify ? 'Modify All' : 'View All'})` : ''}` };
}
async function runRecordAccess(checks, ctx) {
  // A read the stop cut short is no answer: the run lists the check STOPPED.
  const one = async (c) => {
    if (ctx.signal?.aborted) return null;
    try { return await recordAccessCheck(c, ctx); } catch (e) { if (ctx.signal?.aborted) return null; notUsage(e); return { check: c.id, name: c.object, status: 'error', error: e.message }; }
  };
  // The checks that wait for sharing wait together: one after another, ten of them could take 20 minutes.
  const waited = new Map(await Promise.all(checks.filter((c) => c.timeoutMs).map(async (c) => [c, await one(c)])));
  const out = [];
  for (const c of checks) out.push(waited.has(c) ? waited.get(c) : await one(c));
  return out.filter(Boolean);
}

// One result per class: the check's own, else the entry classes its covered bundles import.
async function runClasses(checks, ctx) {
  const out = [];
  for (const c of checks) {
    // After a stop a later check is not visited: no import read, no ERROR; main reports it as stopped.
    if (ctx.signal?.aborted) break;
    // This run reads covers, so its kind is in runsOnCovers.
    const names = c.class ? [c.class] : [...new Set(c.covers.filter((k) => k.startsWith('lwc/')).flatMap((k) => apexImports(ctx.proj, k)))];
    if (!names.length) out.push({ check: c.id, name: c.id, status: 'error', error: 'no class, and no covered lwc bundle imports Apex' });
    for (const name of names) {
      // After a stop, the classes with no result are reported as skipped; a check with none at all is reported whole.
      if (ctx.signal?.aborted) { if (out.some((r) => r.check === c.id)) ctx.unrun.push({ check: c.id, name }); continue; }
      try { out.push(await classCheck(c, name, ctx)); } catch (e) { notUsage(e); out.push({ check: c.id, name, status: 'error', error: e.message }); }
    }
  }
  return out;
}

// runAs skips class access, so each class an apex check covers and a persona may call gets a generated classAccess check.
// Only a covered class the act names, with an @AuraEnabled method on the branch, that no running classAccess check asks of this persona.
function accessChecks(c, proj, all = []) {
  if (c.kind !== 'apex') return [];
  const act = stripCode(c.act);
  // A class is compared without its ns__ prefix.
  const bare = (n) => n.replace(/^\w+?__/, '').toLowerCase();
  // The classes a classAccess check asks about: its own, else those its covered bundles import.
  const named = (x) => (x.class ? [x.class] : x.covers.filter((k) => k.startsWith('lwc/')).flatMap((k) => apexImports(proj, k))).map(bare);
  // This run reads covers, so its kind is in runsOnCovers.
  return c.covers.filter((k) => k.startsWith('classes/')).map(classOf).filter((name) => {
    // The act names the class, and no check that runs already asks the same of this persona; the class is found at any depth.
    if (!new RegExp(`\\b${name}\\b`, 'i').test(act)) return false;
    if (all.some((x) => x.kind === 'classAccess' && x.expect.access === true && samePersona(x.persona, c.persona, proj.namespace) && named(x).includes(bare(name)))) return false;
    const f = classFile(proj, name, '.cls');
    return f && auraMethod(readIn(f, 'utf8'));
  }).map((name) => ({ id: `${c.id}/classAccess`, kind: 'classAccess', requirement: c.requirement, covers: c.covers, persona: c.persona, class: name, expect: { access: true } }));
}

// The branch set and group files the grants object or field personas name (under since, changed ones only): a group, its file
// and its members' (branch, else org components); a failed lookup carries none and lands in missed. runRecords retries a failed one.
async function personaSets(checks, proj, { since, changed }, rest) {
  const names = new Set(checks.filter((c) => c.kind === 'grants' && c.permission == null).flatMap((c) => c.persona.permissionSets));
  const missed = new Map();
  // [file kind, set or group name, the persona name that brings it in]
  const parts = (await Promise.all([...names].map(async (full) => {
    if (ownPath(proj, setFile, full)) return [[setFile, full, full]];
    const own = ownPath(proj, groupFile, full) ? [[groupFile, full, full]] : [];
    try { return [...own, ...((await groupNames(full, proj, rest))?.members ?? []).map((m) => [setFile, m.name, full])]; } catch (e) { notUsage(e); if (bug(e)) throw e; missed.set(full, e.message); return own; }
  }))).flat();
  const seen = new Map();
  for (const [kind, n, by] of parts) {
    const f = ownPath(proj, kind, n);
    if (!f) continue;
    const rel = `${kind('x').split('/')[0]}/${path.basename(f)}`;
    const key = rel.replace(/\.[a-z]+-meta\.xml$/, '');
    if (since && !changed.has(key)) continue;
    if (!seen.has(rel)) seen.set(rel, { file: path.relative(proj.root, f), rel, name: path.basename(key), from: [] });
    seen.get(rel).from.push(by);
  }
  return { files: [...seen.values()], missed };
}

// One runner per kind: apex rides in the record kind's validate, one class, one deploy. grants is the permission read: runnerFor routes.
const RUNNERS = { record: runRecords, apex: runRecords, flow: runRecords, pageRequired: runPages, classAccess: runClasses, componentVisible: runVisible, grants: runGrants, recordAccess: runRecordAccess, flowAccess: runFlowAccess };
// --items: sf_map_feature's answer as saved, or its items alone (a tool caller passes the list); never beside --since.
function itemsOf(given, since) {
  if (since) throw new Usage('--items and --since are two sources of items: give one');
  let got = given;
  if (typeof given === 'string') {
    // readIn: a file that resolves into the bench key is refused, as every other read of verify's.
    try { got = JSON.parse(readIn(given, 'utf8')); } catch (e) { throw e instanceof Usage ? e : new Usage(`--items ${given} is not a readable JSON file: ${e.message}`); }
  }
  const keys = Array.isArray(got) ? got : got?.items;
  if (!Array.isArray(keys) || keys.some((k) => typeof k !== 'string' || !k)) throw new Usage('--items needs a list of item keys, or sf_map_feature\'s answer with its items');
  return [...new Set(keys)];
}
// The only route from a check to its runner: a grants object or field check runs in the record validate under runAs; a permission check reads.
const runnerFor = (c) => (c.kind !== 'grants' ? RUNNERS[c.kind] : c.permission == null ? RUNNERS.record : RUNNERS.grants);
// A kind that runs in the record kind's check-only validate (the replay's ceiling counts its time).
const validates = (c) => runnerFor(c ?? {}) === RUNNERS.record;

async function defaultConnect(org, api, signal) {
  const session = require('./session');
  const s = { ...(await session.fromAlias(org)), apiVersion: api.PINNED_VERSION };
  // The org's namespace, for a project that sets none: its own test class logs as ns.SfTesterVerifyTest. A failed read is null.
  const nsRead = api.call(s, `/query?q=${encodeURIComponent('SELECT NamespacePrefix FROM Organization')}`, { as: 'admin', signal }).then((r) => r?.records?.[0]?.NamespacePrefix || null, () => null);
  // The alias's user's own View All Data (notAdmin); a failed read or no row is null, which stops nothing.
  const allRead = api.call(s, `/query?q=${encodeURIComponent(session.VIEW_ALL_DATA_QUERY)}`, { as: 'admin', signal }).then((r) => r?.records?.[0]?.PermissionsViewAllData ?? null, () => null);
  const [version, res, orgNs, viewAllData] = await Promise.all([session.latestVersion(s, signal), api.call(s, `/query?q=${encodeURIComponent(session.ORG_QUERY)}`, { as: 'admin', signal }), nsRead, allRead]);
  const o = res?.records?.[0];
  if (!o) throw new SfUiError('API_ERROR', 'the Organization query returned no row', { body: res });
  s.orgApiVersion = version;
  s.orgNamespace = orgNs;
  s.viewAllData = viewAllData;
  s.production = session.isProduction(o);
  return s;
}

// verify and sf_preflight read the org as an admin: a persona alias's reads are filtered by its own access, so a missing
// object or app would be a wrong cause. Interim gate on View All Data only (one of the columns that differ, n = 1 persona).
const notAdmin = (s, org) => (s.viewAllData === false ? `${org} connects as ${s.username ?? 'its user'}, who lacks View All Data: these reads need an admin, as a user's own access hides objects and apps from them; give an admin's alias` : null);

// A read that meets the bench key mid-run is bad usage too (readIn), so it exits 2 like a bad flag.
async function main(a, o = {}) {
  try { return await run(a, o); } catch (e) {
    if (!(e instanceof Usage)) throw e;
    (o.warn ?? console.error)(`${e.message}\n${USAGE}`);
    return 2;
  }
}
// counts gets the last line's numbers, and each result with the check that asked it, so a caller parses no line.
async function run(a, { log = console.log, warn = console.error, git, sf, api = require('./api'), connect, signal, soap, sleep, now, counts, forms } = {}) {
  const time = {};
  const began = performance.now(); // not Date.now: a clock correction mid-run would bend a stage
  let proj;
  let file;
  let only;
  let mappedKeys = null;
  try {
    const checks = a.checks || process.env.SF_TESTER_CHECKS;
    if (!checks) throw new Usage('name the check file with --checks or SF_TESTER_CHECKS');
    if (a.plan && a.matrix) throw new Usage('--plan and --matrix are mutually exclusive');
    if (a.cascade && (a.plan || a.matrix)) throw new Usage('--cascade runs the checks, so it cannot go with --plan or --matrix');
    if (!a.plan && !a.org) throw new Usage('verify needs --org, except with --plan');
    // Parsed checks come with their project root (sf_verify_checks); a copy, as the run writes persona, keys and selects onto each.
    if (a.project) {
      proj = projectAt(a.project);
      file = JSON.parse(JSON.stringify({ checks }));
    } else {
      if (!fs.existsSync(checks)) throw new Usage(`no check file at ${checks}`);
      proj = loadProject(checks);
      try { file = JSON.parse(fs.readFileSync(checks, 'utf8')); } catch (e) { throw new Usage(`${checks} is not JSON: ${e.message}`); }
    }
    // Checks written in a call with no since and no items meet no change, so covers is dropped where no run reads it.
    // A flow kind keeps one it was given: naming another flow there is a slip that its PASS would hide.
    const mapped = !a.project || a.since != null || a.items != null;
    if (!mapped) for (const c of file.checks) if (c && !runsOnCovers(c)) c.covers = ['flow', 'flowAccess'].includes(c.kind) ? c.covers ?? [] : [];
    const bad = badChecks(file, proj, mapped);
    if (bad.length) throw new Usage(bad.map((b) => `BAD_CHECK ${b}`).join('\n'));
    try { only = a.only && new RegExp(a.only); } catch { throw new Usage(`--only ${a.only} is not a regular expression`); }
    // A pattern that names no check in the file is a typo; one that names checks no change reaches is a NOT RUN.
    if (only && !file.checks.some((c) => only.test(c.id))) throw new Usage(`--only ${a.only} matches no check`);
    if (a.items != null) mappedKeys = itemsOf(a.items, a.since);
  } catch (e) {
    if (!(e instanceof Usage)) throw e;
    warn(`${e.message}\n${USAGE}`);
    return 2;
  }
  for (const c of file.checks) c.persona = { profile: c.persona.profile, permissionSets: [...new Set(c.persona.permissionSets ?? [])].sort() };
  // selects: what else changes the verdict of a check, so --since runs it; unlike covers, it does not cover a gap.
  for (const c of file.checks) c.selects = c.kind === 'componentVisible' ? gateCovers(c, proj) : [];
  let s;
  const tConnect = performance.now();
  if (!a.plan) {
    try {
      s = await (connect || ((org) => defaultConnect(org, api)))(a.org);
      time.connect = Math.round(performance.now() - tConnect);
    } catch (e) {
      if (!['NO_AUTH', 'AUTH_UNREADABLE', 'API_ERROR'].includes(e.code)) throw e;
      // An API_ERROR is the org's answer, not the command line's, so it gets no usage line.
      warn(e.code === 'API_ERROR' ? `${a.org} could not be read: ${e.message}` : `${e.message}\n${USAGE}`);
      return 2;
    }
    if (s.production) { warn(`${a.org} is a production org: verify runs on a scratch org, a sandbox, a trial or a Developer Edition org\n${USAGE}`); return 2; }
    const persona = notAdmin(s, a.org);
    if (persona) { warn(`NOT_ADMIN_ALIAS ${persona}`); return 2; }
  }
  // The cover keys each check reads; a group member is read below, as only a changed key needs it.
  const keysOf = (cs) => { for (const c of cs) c.keys = c.covers.filter((k) => reads(c, k, proj)); };
  keysOf(file.checks);
  // A bundle that imports Apex has a class-access gap only a classAccess check covers, so selecting is not covering there.
  const selectOnly = (key) => !(key.startsWith('lwc/') && apexImports(proj, key).length);
  const covering = (key) => file.checks.filter((c) => c.keys.includes(key) || (c.selects.includes(key) && selectOnly(key)));
  // Why a key no check covers is UNCOVERED: the checks that name it in covers but do not read it, if any.
  const dropped = (key) => { const ids = file.checks.filter((c) => c.covers.includes(key) && !c.keys.includes(key)).map((c) => c.id); return ids.length ? `: ${ids.join(', ')} cover it but do not read it` : ''; };
  // Which checks the change reaches: all of them with no --since, else those that cover a changed item.
  let items = new Map();
  let other = [];
  let gone = new Set();
  let live = new Set();
  let files = [];
  // The item keys the static map named, and its flows' labels, for the --cascade diff.
  let mapped = null;
  let labels;
  const tDiff = performance.now();
  if (a.since) {
    try { files = changedFiles(a.since, proj.root, git); } catch (e) {
      if (e.stderr == null) throw e;
      warn(`${String(e.stderr).trim() || e.message}\n${USAGE}`);
      return 2;
    }
    // The org is asked what a persona holds only for a check covering such a change, so an unrelated check's group costs nothing.
    if (s) {
      const changedKeys = new Set(files.map((f) => itemOf(f, proj)?.key).filter(Boolean));
      try { keysOf(await personaParts(file.checks, proj, changedKeys, queryOf(s, api), toolingOf(s, api))); } catch (e) {
        if (e.code !== 'API_ERROR') throw e;
        warn(`${a.org} could not be read: ${e.message}`);
        return 2;
      }
    }
    ({ items, other, gone, live } = changes(files, proj, new Set(file.checks.flatMap((c) => [...c.keys, ...c.selects]))));
    log(`since ${a.since}, ${files.length} files changed`);
    if (other.length) log(`not checkable yet: ${other.join(', ')}`);
    if (files.some((f) => /(^|\/)profiles\//.test(f))) log('note: the layout a profile gets and its class access are read from the org, so a check that does not cover the profile answers a changed layoutAssignments or classAccesses from the old one');
    // The map of what a changed bundle or class could set off; a gap is a note and never changes the verdict.
    const starts = [...new Set(files.map((f) => itemOf(f, proj)).filter((x) => x && (x.type === 'lwc' || x.type === 'classes')).map((x) => x.key))]
      .filter((k) => (k.startsWith('lwc/') ? liveBundle(proj, k) : classFile(proj, classOf(k), '.cls')));
    // Under --only the map starts only where a selected check reads, so it names nothing the excluded checks alone exercise.
    const left = only ? starts.filter((k) => !covering(k).some((c) => only.test(c.id))) : [];
    if (left.length) log(`NOTE cascade --only leaves out what no selected check covers: ${left.join(', ')}`);
    const map = cascade(proj, starts.filter((k) => !left.includes(k)), { apexImports, classFile, resolveCI }, (k) => file.checks.filter((c) => c.covers.includes(k)).map((c) => c.id));
    for (const l of map.lines) log(l);
    mapped = [...new Set(map.lines.map((l) => /^cascade .* > ((?:flows|triggers|objects)\/[^ :]+): /.exec(l)?.[1]).filter(Boolean))];
    labels = new Map(map.edges.filter((e) => e[0] === 'Flow').map((e) => [`flows/${e[4]}`, e[1]]));
    // Every active flow a save can run, a subflow too, so a flow off the map that shares a label is seen.
    if (a.cascade) for (const fl of onSaveScan(proj).labels) if (!labels.has(fl.key)) labels.set(fl.key, fl.label);
    // With an org, the dependency table is read once and compared; a failed read is a note, not a failure.
    if (s && map.edges.length) {
      try {
        const { rows, cut } = await mcdRows(toolingOf(s, api), map.edges);
        for (const l of crossCheck(map.edges, rows, cut)) log(l);
      } catch (e) { log(`NOTE cascade MetadataComponentDependency could not be read: ${e.message}`); }
    }
    if (!items.size && !a.plan) {
      // The git diff and the org reads took time though no check ran; before the line that stays last.
      log(timeLine({ ...time, diff: Math.round(performance.now() - tDiff) }, Math.round(performance.now() - began)));
      log(`no checkable change since ${a.since}`);
      if (a.junit) fs.writeFileSync(a.junit, junit([], [], SUITE));
      return 0;
    }
    time.diff = Math.round(performance.now() - tDiff);
  }
  // The items given, with no ref: the checks all run, and what none covers is UNCOVERED, as a diff's would be.
  if (mappedKeys) items = new Map(mappedKeys.map((k) => [k, []]));
  const uncovered = [...items.keys()].filter((k) => !covering(k).length);
  const wanted = (c) => (!a.since || [...items.keys()].some((k) => c.keys.includes(k) || c.selects.includes(k))) && (!only || only.test(c.id));
  const selected = file.checks.filter(wanted);
  const covered = items.size - uncovered.length;
  // A deleted key counts whether the check covers it or only selects it.
  const goneKeys = (c) => [...new Set([...c.keys, ...c.selects])].filter((k) => gone.has(k));
  const runnable = selected.filter((c) => !goneKeys(c).length);
  if (a.plan) {
    for (const k of items.keys()) log(`${k} ${covering(k).length ? covering(k).map((c) => c.id).join(', ') : 'UNCOVERED'}`);
    // A cover key the check does not read is dropped: named here, as the author meant it to count.
    for (const c of file.checks.filter((x) => !only || only.test(x.id))) for (const k of c.covers.filter((x) => !c.keys.includes(x))) log(`NOTE ${c.id}: covers ${k}, which it does not read, so it covers nothing${UNKNOWN_IN_PLAN[keyType(k)] ? ` (--plan reads no org, so ${UNKNOWN_IN_PLAN[keyType(k)]} is not known)` : ''}`);
    // A classless check whose bundles import no Apex is an ERROR at run time, unless it covers a deleted item and FAILs as that; the plan says so, exit 0.
    for (const c of selected) if (c.kind === 'classAccess' && c.class == null && !c.covers.some((k) => gone.has(k)) && !c.covers.some((k) => k.startsWith('lwc/') && apexImports(proj, k).length)) log(`NOTE ${c.id}: no covered lwc bundle imports Apex on the branch, so it will be an ERROR at run time`);
    const ran = [...selected.map((c) => c.id), ...runnable.flatMap((c) => accessChecks(c, proj, runnable)).map((g) => `${g.id} ${g.class}`)];
    log(`would run: ${ran.join(', ') || 'nothing'}`);
    // The run carries classes only in the record validate, and not a class the branch deletes.
    if (runnable.some((c) => validates(c))) {
      const carry = carriedClasses(proj, files);
      if (carry.live.length) log(`would carry: ${[...carry.live, ...carry.tests].join(', ')}`);
    }
    return 0;
  }
  // A flow check counts only when it deploys Apex: a hand-off or an ERROR needs no API 67.0.
  const apexRuns = runnable.some((c) => c.kind === 'apex' || (c.kind === 'flow' && flowCheck(c, proj, items).apex));
  const belowApex = !(parseFloat(s.orgApiVersion) >= 67);
  if (a.matrix) {
    const vis = runnable.filter((c) => c.kind === 'componentVisible');
    if (!vis.length) { warn(`no componentVisible check to build a matrix from\n${USAGE}`); return 2; }
    // A matrix runs no apex check, so the API 67.0 gate for apex does not apply to it.
    if (apexRuns && belowApex) log(`note: apex checks are left out of a matrix (they need API 67.0, ${a.org} reports ${s.orgApiVersion})`);
    let m;
    try { m = await matrix(vis, { s, api, proj, signal }, log); } catch (e) { notUsage(e); warn(`matrix: ${e.message}`); return 1; }
    // A cell is a report, not a verdict: shown or hidden is a pass, UNKNOWN is skipped, an ERROR is a failure.
    if (a.junit) fs.writeFileSync(a.junit, junit(m.cells.map((x) => (x.got === rule.UNKNOWN ? { id: x.id, status: 'skip', ms: 0, reason: 'UNKNOWN' } : { id: x.id, status: 'pass', ms: 0 })), m.errors, SUITE));
    return m.errors.length || m.stopped ? 1 : 0;
  }
  // Below 67.0 runAs does not enforce CRUD or FLS, so an apex act could pass what the persona cannot do.
  if (apexRuns && belowApex) { warn(`${a.org} reports API ${s.orgApiVersion}: apex checks need 67.0 or later, where runAs enforces object and field permissions\n${USAGE}`); return 2; }
  const results = [];
  const unrun = [];
  for (const k of uncovered) log(`UNCOVERED ${k}${dropped(k)}`);
  // A covered item the branch deletes fails every check covering it, whatever --only says, and they do not run.
  // The org still has the item, so the FAIL is the branch's own fact: predicted.
  const deleted = file.checks.flatMap((c) => goneKeys(c).map((k) => ({ check: c.id, name: k, status: 'fail', error: `deleted on the branch: ${k}`, requirement: c.requirement, evidence: 'predicted' })));
  for (const r of deleted) { r.id = `${r.check}/${r.name}`; results.push(r); log(fmt(r)); }
  // Covered, but nothing ran for it: --only filtered its checks out, or its checks cover or select a deleted item. Not red.
  const notRun = new Map();
  for (const k of items.keys()) {
    if (gone.has(k) || !covering(k).length) continue;
    if (only && covering(k).every((c) => !only.test(c.id))) notRun.set(k, '--only');
    else if (!covering(k).some((c) => runnable.includes(c))) notRun.set(k, 'a covering check covers or selects a deleted item');
  }
  for (const [k, why] of notRun) log(`NOT RUN ${k} (${why})`);
  const generated = runnable.flatMap((c) => accessChecks(c, proj, runnable));
  for (const runner of new Set(Object.values(RUNNERS))) {
    // After Ctrl-C the next kind does not start.
    if (signal?.aborted) break;
    const group = [...runnable, ...generated].filter((c) => runnerFor(c) === runner);
    if (!group.length) continue;
    const ctx = { s, api, proj, sf: sf || execSf, org: a.org, since: a.since, items, live, files, signal, unrun, time, sleep, now, soap, forms, cascade: a.cascade ? { post: soap, sleep } : undefined };
    const held = [];
    for (const c of items.size ? group : []) { const error = await notDeployed(c, ctx); if (error) held.push({ check: c.id, name: c.object ?? c.class ?? c.flow ?? c.permission ?? c.covers[0], status: 'error', error }); }
    if (signal?.aborted) break;
    const ready = group.filter((c) => !held.some((r) => r.check === c.id));
    for (const r of [...held, ...(ready.length ? await runner(ready, ctx) : [])]) {
      r.id = `${r.check}/${r.name}`;
      const asker = r.aside ? null : group.find((c) => c.id === r.check);
      // A result no check asked for is a runner bug: this throws.
      if (!r.aside) r.requirement = asker.requirement;
      // No check reads which picklist values a record type offers.
      const types = a.since && !r.aside && r.status !== 'error' ? (asker.keys ?? []).filter((k) => items.has(k) && keyType(k) === 'recordTypes') : [];
      if (types.length) r.detail = [r.detail, `not checked: the picklist values of ${types.join(', ')}`].filter(Boolean).join('; ');
      results.push(r);
      log(fmt(r));
      if (r.cascade) log(`  RAN ${r.cascade}`);
    }
  }
  const tReport = performance.now();
  // What the map said could run against what did, over every case that ran.
  if (a.cascade) {
    const ran = results.filter((r) => r.t).map((r) => r.t);
    if (!mapped) log('cascade diff: needs --since, which builds the static map');
    else if (ran.length) {
      const d = ranlog.diff(mapped, ran, labels);
      // A cut log hides what ran after the cut, so "could run, did not" is then a list to check, not a finding.
      const cut = ran.some((t) => t.partial) || results.some((r) => r.logCut) ? ' (a log was cut, so what it lost may have run)' : '';
      log(`cascade diff: the map named ${mapped.length}; could run, did not: ${d.didNot.join(', ') || 'none'}${d.didNot.length ? cut : ''}${d.ambiguous.length ? `; ran, the log cannot say which (one label): ${d.ambiguous.map((g) => g.join(' or ')).join(', ')}` : ''}; ran, not on the map: ${d.unmapped.join(', ') || 'none'}`);
    } else log(`cascade diff: not run, no case has a log to compare with the map's ${mapped.length}`);
  }
  const n = (st) => results.filter((r) => r.status === st).length;
  // After a stop, a runnable check with no result, and a class with none, did not run: each is printed and counted.
  const stopped = signal?.aborted ? runnable.filter((c) => !results.some((r) => r.check === c.id)) : [];
  // A generated check shares its apex check's id, so it is told apart by class.
  if (signal?.aborted) unrun.push(...generated.filter((g) => !results.some((r) => r.check === g.id && r.name === g.class) && !unrun.some((u) => u.check === g.id && u.name === g.class)).map((g) => ({ check: g.id, name: g.class })));
  for (const c of stopped) log(`STOPPED ${c.id} (stopped by a signal)`);
  for (const u of unrun) log(`STOPPED ${u.check} ${u.name} (stopped by a signal)`);
  const nStopped = stopped.length + unrun.length;
  // The time and the counts print whatever the junit write does: a path that cannot be written must not hide the run.
  try {
    if (a.junit) {
      const asCase = (r) => (r.status === 'handoff' ? { id: r.id, status: 'skip', ms: 0, reason: r.error } : { id: r.id, status: r.status === 'pass' ? 'pass' : 'fail', ms: 0, error: r.error });
      fs.writeFileSync(a.junit, junit([...stopped.map((c) => ({ id: `stopped/${c.id}`, status: 'skip', ms: 0, reason: 'stopped by a signal' })), ...unrun.map((u) => ({ id: `stopped/${u.check}/${u.name}`, status: 'skip', ms: 0, reason: 'stopped by a signal' })), ...[...notRun].map(([k, why]) => ({ id: `notrun/${k}`, status: 'skip', ms: 0, reason: why })), ...uncovered.map((k) => ({ id: `uncovered/${k}`, status: 'fail', ms: 0, error: `UNCOVERED${dropped(k)}` })), ...results.filter((r) => r.status !== 'error').map(asCase)],
        results.filter((r) => r.status === 'error').map((r) => ({ name: r.id, message: r.error })), SUITE));
    }
  } finally {
    // Where the run's time went, before the counts so the counts stay the last line. total also holds what no stage names.
    time.report = Math.round(performance.now() - tReport);
    log(timeLine(time, Math.round(performance.now() - began)));
    // A generated check shares its id with others of its apex check, so its class tells it apart.
    const askedBy = (r) => generated.find((g) => g.id === r.check && g.class === r.name) ?? file.checks.find((c) => c.id === r.check);
    counts?.({ ran: results.filter((r) => !r.aside).length, passed: n('pass'), rows: results.filter((r) => !r.aside).map((r) => ({ name: r.name, status: r.status, evidence: r.evidence, line: fmt(r), check: askedBy(r), namespace: proj.namespace })) });
    log(`${mappedKeys ? 'mapped' : 'changed'} ${items.size}, covered ${covered}, uncovered ${uncovered.length}, ran ${results.filter((r) => !r.aside).length}, passed ${n('pass')}, failed ${n('fail')}${n('error') ? `, errors ${n('error')}` : ''}${n('handoff') ? `, needs browser ${n('handoff')}` : ''}${notRun.size ? `, not run ${notRun.size}` : ''}${nStopped ? `, stopped ${nStopped}` : ''}`);
  }
  // Nothing ran is never green, unless --only or a deletion left a covered item with nothing to run, which was printed.
  if (!results.length && !uncovered.length && !notRun.size) { warn('no check ran: check --checks, --since and --only'); return 2; }
  return uncovered.length || n('fail') || n('error') ? 1 : 0;
}

module.exports = { changedFiles, refRefused, allDataFor, activeSets, describeOf, describeField, NOT_PLACED, sq, sharingDiffers, visibleVerdicts, execSf, pkgDir, main, defaultConnect, notAdmin, generate, flowPlan, flowCheck, layoutXml, itemOf, sameName, badChecks, changes, loadProject, readProject, Usage, apexImports, classFile, resolveCI, RUNNERS, validates, userObjectRead, USAGE };
