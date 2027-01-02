'use strict';

// The tested routes a change can reach, for replay --since: pure over a diff's file list and the catalogue at the
// merge base and now, so it tests without git. Each reason keeps what put it there, for the CLI's header.
const { refs } = require('./replay');
const { fold } = require('./session');
const { filesOf } = require('./combinations');

const FIXTURE = 'test/fixture/force-app/main/default/';
const ACCESS = ['permissionsets', 'profiles'];
// Every route runs in some app, so an app file takes the smoke slice beside the routes that open or name it.
const SMOKE_TOO = ['applications'];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SHAPE = ['fields', 'validationRules', 'recordTypes'];
// A metadata folder name in the case the rules use (PermissionSets/ is permissionsets/), as the sf CLI on macOS reads it.
const FOLDERS = ['objects', 'tabs', 'lwc', 'aura', ...ACCESS, ...SMOKE_TOO, ...SHAPE];
const folder = (name) => FOLDERS.find((x) => x.toLowerCase() === String(name).toLowerCase()) ?? name;

// A metadata file's names from its path under root, most specific first: a bundle's folder, else its file name less
// the suffix, then after its last dot (Obj.Bump, Bump), then its object or report folder.
function names(file, root = FIXTURE) {
  const parts = file.slice(root.length).split('/');
  const [type, ...rest] = parts;
  if (['lwc', 'aura'].includes(folder(type)) && rest.length) return [rest[0]];
  const own = parts.at(-1).replace(/-meta\.xml$/, '').replace(/\.[^.]*$/, '');
  // A file with no name of its own (.gitkeep) names nothing, so no route is selected by an empty name.
  return [...new Set([own, own.split('.').at(-1), ...(rest.length > 1 ? [rest[0]] : [])])].filter(Boolean);
}

// A package directory as a path prefix: a package at the top ('' or '.') holds every file.
const under = (d) => (d === '' || d === '.' ? '' : `${d}/`);
// A path starts with a prefix in any case, as macOS's disk and the sf CLI there match them.
const within = (f, prefix) => f.toLowerCase().startsWith(prefix.toLowerCase());

// The metadata root a file sits under: the fixture project's, else main/default/ or <folder>/main/default/ of a package directory, in any case.
const rootOf = (f, packages = []) => [FIXTURE, ...packages.map((d) => `${under(d)}main/default/`)].find((r) => within(f, r))
  ?? packages.map((d) => f.match(new RegExp(`^${esc(under(d))}[^/]+/main/default/`, 'i'))?.[0]).find(Boolean);

const tested = (cat) => (cat?.combinations || []).filter((e) => e.status === 'tested');
// A route as it runs: a refreshed baseline changes what a replay reports, not what it does. Its persona is who runs it.
const steps = ({ validity, ...e }) => JSON.stringify({ ...e, persona: validity?.persona });

// The placeholders whose recipe changed, and each name that reaches one through its templates or with.
function reaching(before = {}, after = {}) {
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  const reach = new Set(changed);
  for (let grew = true; grew;) {
    grew = false;
    for (const [k, spec] of Object.entries(after)) {
      if (!reach.has(k) && [...refs(spec), ...(spec.with || [])].some((r) => reach.has(r))) { reach.add(k); grew = true; }
    }
  }
  return { changed, reach };
}

// The steps whose handler calls each tool module: its tools, a tool with one argument (sf_press.to) or without one (sf_open_list!listView), with a leading dot the scopeOf argument (a drag's to and a layout
// expect's have their own) that reaches it, or expect.to, a layout check with a second element.
// ponytail: not a file that requires it, a call under every step (nav.isId, layer.read) or a bare recordId (lwc.onRecord): the full replay at the end of a round finds those.
const TOOLS = {
  'src/access.js': ['sf_verify_checks'],
  'src/action.js': ['sf_launch_action'],
  'src/api.js': ['sf_api'],
  'src/apex.js': ['sf_apex'],
  'src/assert.js': ['sf_assert_field'],
  'src/cascade.js': ['sf_verify_checks'],
  'src/contrast.js': ['sf_measure'],
  'src/discover.js': ['sf_open_record', 'sf_actions', 'sf_form_model', 'sf_object_context'],
  'src/files.js': ['sf_upload_file'],
  'src/form.js': ['sf_edit_record', 'sf_create_record', 'sf_edit_inline', 'sf_set_fields', 'sf_save', 'sf_cancel'],
  'src/drag.js': ['sf_drag', 'expect.to'], // check holds the to of both: a layout expect without one never meets it
  'src/gate.js': ['sf_verify_checks'],
  'src/go.js': ['sf_go', 'sf_open_record'],
  'src/improvements.js': ['sf_improvements', 'sf_fix_improvement', 'sf_record_improvement'],
  'src/layer.js': ['sf_on_top', 'sf_measure', '.frame'],
  'src/list.js': ['sf_list'],
  'src/lwc.js': ['sf_lwc_read', '.lwcApiName'],
  'src/modal.js': ['sf_modal', 'sf_launch_action', 'sf_prototype', '.inModal'],
  'src/nav.js': ['sf_open_record', 'sf_open_tab', 'sf_open_list', 'sf_open_related_list', 'sf_search', 'sf_form_model', 'sf_page_snapshot'],
  'src/navmap.js': ['sf_map_feature'],
  'src/preflight.js': ['sf_preflight'],
  'src/prototype.js': ['sf_prototype'],
  'src/semantics.js': ['sf_measure', 'sf_press.to', 'sf_prototype'],
  'src/verify.js': ['sf_verify_checks', 'sf_create_record', 'sf_open_list!listView'], // an object's home reads its describe; every replay connects with it
  'src/watch.js': ['sf_watch'],
};
// Of those, the files that no other tool calls: the routes of their tools alone, without the smoke slice.
const ALONE = ['access', 'cascade', 'contrast', 'drag', 'files', 'gate', 'go', 'improvements', 'navmap', 'preflight', 'verify', 'watch'].map((m) => `src/${m}.js`);
// No route that passes runs a line of these: a replay explains a red alone, and this file picks the routes.
const IN_NONE = /^src\/(explain\/|select\.js$)/;
// Under every route, or under many tools (act.js is sf_click and sf_wait): the smoke slice alone.
const WIDE = ['act', 'anchors', 'cascade-log', 'checks', 'cli', 'combinations', 'composed', 'errors', 'fit', 'index', 'iso', 'page',
  'replay', 'rule', 'server', 'session', 'tool-limits', 'validity', 'wait', 'window', 'xml'].map((m) => `src/${m}.js`);

// The first tested route of each container, in catalogue order: one route through every kind of page.
function smoke(entries) {
  const first = new Map();
  // One without sideEffects where the container has one, since a replay skips those.
  for (const e of entries) if (!first.has(e.container) || (first.get(e.container).sideEffects && !e.sideEffects)) first.set(e.container, e);
  return [...first.values()].map((e) => e.id);
}

// A route's steps and the cleanup steps a replay runs after its red: both run tools and name fixture metadata.
const stepsOf = (e) => [...e.route, ...(e.cleanup || [])];
// A tab or app is opened by its API name or its label, in any case, as sf_open_tab and sf_start match them.
const OPENS = { tabs: (e) => stepsOf(e).filter((s) => s.tool === 'sf_open_tab').map((s) => s.args?.tab), applications: (e) => [e.app] };

// files: from verify.changedFiles, repo-relative. before, after: the catalogue at the merge base and now. labels: a tab or app
// file's <label> then and now, as routes open them by it. packages: every sfdx-project.json's package directories. at: the repo-relative path, or paths, of a file that a step names.
function select(files, before, after, labels = {}, packages = [], at = (p) => p) {
  const now = tested(after);
  const was = new Map([...(before?.combinations || []), ...(before?.candidates || [])].map((e) => [e.id, steps(e)]));
  const { changed, reach } = reaching(before?.placeholders, after?.placeholders);
  const edited = now.filter((e) => was.get(e.id) !== steps(e)).map((e) => e.id);
  const needing = new Set(now.filter((e) => (e.needs || []).some((n) => reach.has(n))).map((e) => e.id));
  // A prototype or a check file is part of the route that names it: what it expects changed.
  const named = new Map(files.map((f) => [f, now.filter((e) => filesOf(stepsOf(e)).some((p) => [at(p)].flat().some((x) => x.toLowerCase() === f.toLowerCase()))).map((e) => e.id)]).filter(([, ids]) => ids.length));
  const holding = new Set([...named.values()].flat());
  const catalogue = { reason: 'catalogue', ids: now.filter((e) => edited.includes(e.id) || needing.has(e.id) || holding.has(e.id)).map((e) => e.id), from: [...edited, ...changed.map((k) => `placeholder ${k}`), ...named.keys()] };
  const fixture = { reason: 'fixture', ids: [], from: [] };
  const wide = { reason: 'smoke', ids: [], from: [] };
  const tools = { reason: 'tools', ids: [], from: [] };
  const stepping = new Set();
  const text = new Map(now.map((e) => [e.id, `${e.task} ${JSON.stringify(stepsOf(e))}`]));
  const hits = new Set();
  for (const f of files) {
    const root = rootOf(f, packages);
    // A user's file a route names takes the smoke slice too: its name is often a generic word (Account, All).
    const alsoSmoke = () => root !== FIXTURE && wide.from.push(`${f} (metadata)`);
    if (root) {
      const [type, , kind] = f.slice(root.length).split('/').map(folder);
      if (ACCESS.includes(type)) { wide.from.push(`${f} (access)`); continue; }
      if (SMOKE_TOO.includes(type)) wide.from.push(`${f} (app)`);
      // A field, validation rule or record type can break making a record in a route that never names it: smoke too.
      const shape = type === 'objects' && SHAPE.includes(kind);
      if (shape) wide.from.push(`${f} (data shape)`);
      const routesNaming = (n) => {
        const re = new RegExp(`(?<!\\w)${esc(n)}(?!\\w)`);
        return now.filter((e) => re.test(text.get(e.id))).map((e) => e.id);
      };
      // A tab or app selects every route that opens it or names it by any of its names, in any case and as the route
      // JSON escapes it, in one scan, not the first name with a hit.
      if (OPENS[type]) {
        const all = [...names(f, root), ...(labels[f] || [])];
        const want = new Set(all.map(fold));
        const opening = now.filter((e) => OPENS[type](e).some((v) => v != null && want.has(fold(v)))).map((e) => e.id);
        const forms = [...new Set(all.flatMap((n) => [n, JSON.stringify(n).slice(1, -1)]))];
        const re = new RegExp(`(?<!\\w)(?:${forms.map(esc).join('|')})(?!\\w)`, 'i');
        const reached = new Set(all.length ? [...opening, ...now.filter((e) => re.test(text.get(e.id))).map((e) => e.id)] : []);
        if (!reached.size) { if (!SMOKE_TOO.includes(type)) wide.from.push(`${f} (no route names ${all.join(' or ')})`); continue; }
        reached.forEach((id) => hits.add(id));
        if (!SMOKE_TOO.includes(type)) alsoSmoke();
        if (!fixture.from.includes(names(f, root)[0])) fixture.from.push(names(f, root)[0]);
        continue;
      }
      // The most specific name any route carries as a whole word wins (a list view before its object); a file no
      // route names (flows, flexipages, classes) takes the smoke slice rather than replaying nothing.
      const named = shape ? names(f, root).slice(0, 1) : names(f, root);
      const n = named.find((x) => routesNaming(x).length);
      if (!n) { if (!shape) wide.from.push(`${f} (no route names ${named.join(' or ')})`); continue; }
      routesNaming(n).forEach((id) => hits.add(id));
      if (!shape) alsoSmoke();
      if (!fixture.from.includes(n)) fixture.from.push(n);
    } else if ((f.startsWith('src/') && f !== 'src/combinations.json') || f === 'package.json' || f === 'package-lock.json'
      || /^automation-scan\/.*\.(js|json)$/.test(f) || f.startsWith('.github/workflows/') || f.startsWith('test/fixture/')) {
      // src/ requires the scan's code, so a change there reaches what a change of src/ does.
      // The CI steps and the fixture project (sfdx-project.json, config) run before any route.
      if (IN_NONE.test(f)) continue;
      if (!ALONE.includes(f)) wide.from.push(f);
      if (TOOLS[f]) { TOOLS[f].forEach((t) => stepping.add(t)); tools.from.push(f); }
    } else if (/(^|\/)(sfdx-project\.json|\.forceignore)$/.test(f)) {
      // A project file decides what deploys (a package added or removed, a path ignored): smoke, as the fixture's do.
      wide.from.push(`${f} (project)`);
    } else if (packages.some((d) => within(f, under(d)))) {
      // Metadata no rule above maps (a user's own source): replay the smoke slice rather than nothing.
      wide.from.push(`${f} (metadata)`);
    }
  }
  fixture.ids = now.filter((e) => hits.has(e.id)).map((e) => e.id);
  if (wide.from.length) wide.ids = smoke(now);
  const without = [...stepping].filter((t) => t.includes('!')).map((t) => t.split('!'));
  tools.ids = now.filter((e) => stepsOf(e).some((s) => stepping.has(s.tool) || without.some(([t, k]) => s.tool === t && !s.args?.[k]) || (s.args?.expect?.to && stepping.has('expect.to')) || [s.args, s.args?.to, s.args?.expect?.to].some((a) => Object.entries(a || {}).some(([k, v]) => v && (stepping.has(`.${k}`) || stepping.has(`${s.tool}.${k}`)))))).map((e) => e.id);
  const all = new Set([catalogue, fixture, wide, tools].flatMap((r) => r.ids));
  return { reasons: [catalogue, fixture, wide, tools], ids: now.filter((e) => all.has(e.id)).map((e) => e.id) };
}

module.exports = { select, names, rootOf, under, within, smoke, FIXTURE, TOOLS, WIDE, ALONE };
