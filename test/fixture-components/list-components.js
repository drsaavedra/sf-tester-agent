'use strict';

// list-components.js --org <alias>: the components that the documentation and the org offer, against manifest.md.
// Exits 1 and names each one with no row. A surface that no source lists prints as NOT CHECKED, never as passed.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { unxml } = require('../../src/xml');

const MANIFEST = path.join(__dirname, 'manifest.md');
const REFERENCE = 'https://developer.salesforce.com/docs/llms-lightning-base-components.txt';
const HELP = 'https://help.salesforce.com/apex/Help_SiteMapIndexExternal?producttype=platform';

// Pages of the component reference that introduce a group. A new one fails as a component until it is named here.
const OVERVIEW = new Set(`api components events get-started get-started-release-notes interfaces legacy utilities
  base-components-reference aura-components aura-events aura-namespace aura-ui aura-lightning aura-force
  aura-forceChatter-namespace aura-forceCommunity-namespace aura-lightningcommunity-namespace aura-ltng-namespace
  aura-wave-namespace clients-interfaces flexipage-interfaces force-events force-interfaces forceChatter-events
  forceCommunity-events forceCommunity-interfaces lightningcommunity-events lightningcommunity-interfaces ltng-events
  ltng-interfaces ui-events wave-events`.split(/\s+/));
// Help articles about how to use a screen component, not about one more component.
const HOW_TO = new Set(['lookup_comparison', 'loop_through_user_input_in_the_repeater_screen_component']);
// Help articles that name screen components in their id and are not the page of one.
const NOT_ONE = new Set(`platform.automate_flow_build_choose_screen_component platform.automate_flow_build_example_message_screencmp
  platform.automate_flow_build_example_screen_comp_repeater platform.automate_flow_build_using_choice_resources_with_flow_screen_components
  platform.automate_flow_considerations_applying_style_properties_to_screen_components platform.flow_ref_elements_screencmp
  platform.ls_flow_screen_comp_attributes`.split(/\s+/));
// The org's value, then the Metadata API guide's spelling of it, which the manifest has.
const SPELLED = { OmniSupervisorPage: 'OmniSupervisorPageType', CommOrderConfirmationPage: 'CommOrderComfirmationPage' };

const NOT_CHECKED = [
  ['App Builder palette and page templates', /App Builder component|page template/, 'no API lists them; read the palette in Lightning App Builder'],
  ['Flow screen components with no Platform Help article (Flow Builder palette, industry clouds)', /^flow: screen component/, 'no API lists them; read the palette in Flow Builder'],
  ['Every other shape (fields, lists, navigation, actions, overlays, LWC targets)', null, 'no source lists them'],
];

function rows(text) {
  const [head, , ...body] = text.split('\n').filter((l) => l.startsWith('|')).map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  for (const c of ['id', 'group', 'row', 'doc URL', 'note', 'tested']) if (!head?.includes(c)) throw new Error(`the manifest has no column "${c}"`);
  return body.map((cells) => Object.fromEntries(head.map((c, i) => [c, cells[i] ?? ''])));
}

const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

async function read(url) {
  // Node's default user agent gets 403 from these sites on a cloud runner, so this one has a name.
  const r = await fetch(url, { headers: { 'user-agent': 'sf-tester component list' }, signal: AbortSignal.timeout(60_000) });
  if (r.status !== 200) throw new Error(`${url} answered ${r.status}`);
  return r.text();
}

// The CLI can print an update warning before the JSON.
function describe(org, sobject) {
  const parse = (out) => JSON.parse(out.slice(out.indexOf('{')));
  try {
    return parse(execFileSync('sf', ['sobject', 'describe', '--use-tooling-api', '-s', sobject, '-o', org, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 })).result;
  } catch (e) { throw e.stdout ? new Error(parse(e.stdout).message) : e; }
}

// A line or an id of a shape that is not known fails its surface, or a new component in it would be missed.
const reference = (lwc) => async ({ read }) => (await read(REFERENCE)).split('\n').filter((l) => l.includes('](')).map((l) => {
  const [, title, from, slug] = l.match(/^- \[(.+?)\]\((\S+\/lightning-component-reference\/guide\/([\w-]+)\.md)\)/) ?? [];
  if (!slug) throw new Error(`the index has a line of another shape: ${l.trim()}`);
  return { name: `${title} (${slug})`, slug, from };
}).filter((c) => !OVERVIEW.has(c.slug) && c.slug.startsWith('lightning-') === lwc);

// A page's slug joins the name's words with dashes, and aura- stands for the lightning or the aura namespace.
function hasPage(r, { slug }) {
  if (r['doc URL'].match(/\/lightning-component-reference\/guide\/([\w-]+)/)?.[1] === slug) return true;
  const lwc = slug.startsWith('lightning-');
  const want = [slug, slug.replace(/^aura-/, 'lightning-')].map(plain);
  return (r.row.match(lwc ? /\blightning[-/][\w-]+/g : /\b\w+:\w+/g) || []).some((n) => want.includes(plain(n)));
}

async function screens({ read }) {
  const maps = [...(await read(HELP)).matchAll(/<loc>([^<]+)/g)].map((m) => unxml(m[1]));
  const found = new Map();
  for (let i = 0; i < maps.length; i += 5) {
    for (const [n, xml] of (await Promise.all(maps.slice(i, i + 5).map(read))).entries()) {
      const ids = [...xml.matchAll(/<loc>[^<]*?[?&;]id=([\w.-]+)\.htm/g)].map((m) => m[1]);
      if (!ids.length) throw new Error(`${maps[i + n]} lists no article`);
      for (const id of ids) {
        const name = id.match(/flow_?(?:ref_)?(?:elements_)?screencmp_(\w+)$/)?.[1];
        if (!name && /screen[_-]?(comp|cmp)/i.test(id) && !NOT_ONE.has(id)) throw new Error(`Help has an article of another shape: ${id}`);
        if (name && !HOW_TO.has(name)) found.set(id, { name, id, from: `https://help.salesforce.com/s/articleView?id=${id}.htm&type=5` });
      }
    }
  }
  return [...found.values()];
}

const picklist = (sobject) => async ({ describe }) => {
  const values = (await describe(sobject)).fields.find((f) => f.name === 'Type')?.picklistValues ?? [];
  return values.filter((v) => v.active).map((v) => ({ name: v.value, from: `the org's Tooling API describe of ${sobject}.Type` }));
};
// A row gives its type at the start, in brackets or after "page type:". The same word elsewhere in a row is not a type.
const hasType = (group) => (r, { name }) => group.test(r.group) && new RegExp(`(^|\\((type )?|page type: )${SPELLED[name] ?? name}(?=$| \\(|[;,)])`).test(r.row);

const SURFACES = [
  { name: 'LWC base components and modules', list: reference(true), has: hasPage },
  { name: 'Aura components, events and interfaces', list: reference(false), has: hasPage },
  { name: 'Flow screen components', list: screens, has: (r, c) => r['doc URL'].includes(`id=${c.id}.htm`) },
  { name: 'Lightning page types', list: picklist('FlexiPage'), has: hasType(/page type/) },
  { name: 'Quick action types', list: picklist('QuickActionDefinition'), has: hasType(/quick action type/) },
];

// The fewest that a whole answer holds: a little under the counts of 2026-12-30 (140, 270, 68, 45, 15). Fewer is an
// answer that was cut, or a release that removed some: then lower the number.
const LEAST = [130, 255, 62, 42, 13];

// Prints a line for each surface, and returns how many failed: no answer, a short answer, or a component with no row.
async function check(text, sources, log = console.log, least = LEAST) {
  const all = rows(text).filter((r) => !r.id.startsWith('P-')); // a P row is a pair of tools, not a component
  let failed = 0;
  const reached = new Set();
  for (const [i, s] of SURFACES.entries()) {
    let found = [], why = 'the source listed no component';
    try { found = await s.list(sources); } catch (e) { why = String(e.message).replace(/\s+/g, ' '); }
    if (!found.length) { failed++; log(`FAIL ${s.name}: checked 0, ${why}`); continue; }
    const short = found.length < least[i];
    const missing = found.filter((c) => {
      const have = all.filter((r) => s.has(r, c));
      have.forEach((r) => reached.add(r));
      return !have.length;
    });
    log(`${missing.length || short ? 'FAIL' : 'PASS'} ${s.name}: checked ${found.length}, ${missing.length} with no row${short ? `; a whole answer holds at least ${least[i]}` : ''}`);
    for (const c of missing) log(`  NO ROW: ${c.name}, read from ${c.from}`);
    if (missing.length || short) failed++;
  }
  const rest = all.filter((r) => !reached.has(r));
  for (const [name, group, why] of NOT_CHECKED) {
    const own = rest.filter((r) => (group ? group.test(r.group) : !NOT_CHECKED.some(([, g]) => g?.test(r.group))));
    log(`NOT CHECKED ${name}: ${own.length} rows, ${why}`);
  }
  log(`${SURFACES.length - failed} of ${SURFACES.length} checked surfaces pass; ${NOT_CHECKED.length} surfaces are not checked, so a new component there does not show here`);
  log('The first three surfaces come from the published documentation, which can be behind the release of the org');
  return failed;
}

module.exports = { rows, check, LEAST };

if (require.main === module) {
  const { values: { org } } = parseArgs({ options: { org: { type: 'string' } } });
  if (!org) { console.error('usage: list-components.js --org <alias>'); process.exit(2); }
  check(fs.readFileSync(MANIFEST, 'utf8'), { read, describe: (sobject) => describe(org, sobject) }).then((failed) => { process.exitCode = failed ? 1 : 0; });
}
