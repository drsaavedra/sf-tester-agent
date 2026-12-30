'use strict';

// The component list against the manifest, on trimmed answers recorded from the documentation sites and an org.

const test = require('node:test');
const assert = require('node:assert/strict');
const { check, rows, LEAST } = require('./fixture-components/list-components');

const GUIDE = 'https://developer.salesforce.com/docs/platform/lightning-component-reference/guide';
const ARTICLE = 'https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_screencmp';
const INDEX = `# Lightning Base Components
- [API Modules](${GUIDE}/api.md)
- [Alert](${GUIDE}/aura-alert.md)
- [Button Group](${GUIDE}/aura-button-group.md)
- [Alert](${GUIDE}/lightning-alert.md)
- [Button](${GUIDE}/lightning-button.md)
- [Toast Container](${GUIDE}/lightning-toast-container.md)
`;
const map = (...ids) => `<?xml version="1.0" encoding="UTF-8"?><urlset>${ids.map((id) => `<url><loc>https://help.salesforce.com/s/articleView?id=${id}.htm&#38;type=5</loc></url>`).join('')}</urlset>`;
const PAGE = (n) => `https://help.salesforce.com/apex/Help_SiteMapExternal?page=${n}&producttype=platform`;
const ANSWERS = {
  'https://developer.salesforce.com/docs/llms-lightning-base-components.txt': INDEX,
  'https://help.salesforce.com/apex/Help_SiteMapIndexExternal?producttype=platform': `<sitemapindex><sitemap><loc>${PAGE(1).replace('&', '&#38;')}</loc></sitemap><sitemap><loc>${PAGE(2).replace('&', '&#38;')}</loc></sitemap></sitemapindex>`,
  [PAGE(1)]: map('platform.lightning_page_types', 'platform.flow_ref_elements_screencmp', 'platform.flow_ref_elements_screencmp_address'),
  [PAGE(2)]: map('platform.flow_ref_elements_screencmp_lookup_comparison', 'platform.automate_flow_ref_elements_screencmp_kanban_board'),
};
const TYPES = { FlexiPage: ['AppPage', 'OmniSupervisorPage'], QuickActionDefinition: ['Create', 'Flow'] };

// The columns are not in the manifest's order, and one is new: the script reads them by name.
const ROWS = {
  button: `| lightning-button | sf_click | A6-001 | base: actions and menus | ${GUIDE}/lightning-button | | driven |`,
  alert: '| lightning/alert | sf_modal | A6-076 | overlay | (no Help page found) | | driven |',
  toast: '| lightning/toast with lightning/toastContainer | sf_toasts | A6-080 | overlay | (no Help page found) | | driven |',
  auraAlert: `| lightning:alert | | A7-001 | aura: lightning components | ${GUIDE}/aura-alert | | driven |`,
  auraGroup: '| lightning:buttonGroup | | A7-011 | aura: lightning components | no doc page found | | driven |',
  address: `| Flow: Address | | A6-084 | flow screen components | ${ARTICLE}_address.htm&type=5 | | driven |`,
  kanban: '| Flow: Kanban Board (Beta) | | A6-122 | flow screen components | https://help.salesforce.com/s/articleView?id=platform.automate_flow_ref_elements_screencmp_kanban_board.htm&type=5 | | driven |',
  app: '| App Page (AppPage) | | A1-057 | page type | x | | driven |',
  omni: '| Omni Supervisor Page (OmniSupervisorPageType; needs: Enhanced Omni-Channel) | | A1-064 | page type | x | | no |',
  create: '| Create a Record, global (type Create) | | A4-002 | quick action type | x | | driven |',
  flow: '| Flow quick action (type Flow, screen flow) | | A4-015 | quick action type | x | | driven |',
  palette: '| Milestones | | A1-292 | lightning ui: App Builder component | App Builder palette, API 68.0 | | driven |',
  pair: '| sf_fill on lightning-badge | | P-001 | pair: form tools | src | | driven |',
};
const manifest = ({ without = [] } = {}) => `# M\n\n| row | tool | id | group | doc URL | note | tested |\n|---|---|---|---|---|---|---|\n${Object.entries(ROWS).filter(([k]) => !without.includes(k)).map(([, r]) => r).join('\n')}\n`;

async function run(text = manifest(), { answers = {}, types = {}, least = [3, 2, 2, 2, 2] } = {}) {
  const lines = [];
  const all = { ...ANSWERS, ...answers };
  const failed = await check(text, {
    read: async (url) => all[url] ?? assert.fail(`${url} answered 404`),
    describe: async (s) => ({ fields: [{ name: 'Type', picklistValues: ({ ...TYPES, ...types })[s].map((value) => ({ value, active: true })) }] }),
  }, (l) => lines.push(l), least);
  return { failed, lines, out: lines.join('\n') };
}

test('each source is matched with the manifest by API name or page, and the surfaces no source lists say so', async () => {
  const r = await run();
  assert.equal(r.failed, 0, r.out);
  assert.deepEqual(r.lines.filter((l) => l.startsWith('PASS')).map((l) => l.match(/checked \d+/)[0]), ['checked 3', 'checked 2', 'checked 2', 'checked 2', 'checked 2']);
  assert.match(r.out, /^NOT CHECKED App Builder palette and page templates: 1 rows, no API lists them/m);
  assert.equal(r.lines.filter((l) => l.startsWith('NOT CHECKED')).length, 3);
  assert.match(r.out, /3 surfaces are not checked, so a new component there does not show here/);
});

test('a component with no row fails, with its name, its surface and its source', async () => {
  const cases = {
    button: ['LWC base components and modules', `Button (lightning-button), read from ${GUIDE}/lightning-button.md`],
    toast: ['LWC base components and modules', `Toast Container (lightning-toast-container), read from ${GUIDE}/lightning-toast-container.md`],
    auraAlert: ['Aura components, events and interfaces', `Alert (aura-alert), read from ${GUIDE}/aura-alert.md`],
    alert: ['LWC base components and modules', `Alert (lightning-alert), read from ${GUIDE}/lightning-alert.md`],
    kanban: ['Flow screen components', 'kanban_board, read from https://help.salesforce.com/s/articleView?id=platform.automate_flow_ref_elements_screencmp_kanban_board.htm&type=5'],
    omni: ['Lightning page types', "OmniSupervisorPage, read from the org's Tooling API describe of FlexiPage.Type"],
    flow: ['Quick action types', "Flow, read from the org's Tooling API describe of QuickActionDefinition.Type"],
  };
  for (const [row, [surface, line]] of Object.entries(cases)) {
    const r = await run(manifest({ without: [row] }));
    assert.equal(r.failed, 1, row);
    const at = r.lines.findIndex((l) => l.startsWith(`FAIL ${surface}: `));
    assert.equal(r.lines[at + 1], `  NO ROW: ${line}`, row);
  }
});

test('a row for a pair of tools is not a row for the component it names', async () => {
  const badge = { [Object.keys(ANSWERS)[0]]: `${INDEX}- [Badge](${GUIDE}/lightning-badge.md)\n` };
  assert.match((await run(undefined, { answers: badge })).out, /NO ROW: Badge \(lightning-badge\)/);
});

test('a surface with an empty or a failed answer fails', async () => {
  const [index, help] = Object.keys(ANSWERS);
  const empty = await run(undefined, { answers: { [index]: '<html></html>' }, types: { FlexiPage: [] } });
  assert.equal(empty.failed, 3, empty.out);
  for (const s of ['LWC base components and modules', 'Aura components, events and interfaces', 'Lightning page types']) assert.ok(empty.lines.includes(`FAIL ${s}: checked 0, the source listed no component`), empty.out);
  for (const [answers, why] of [[{ [help]: '' }, 'the source listed no component'], [{ [PAGE(2)]: '<urlset></urlset>' }, `${PAGE(2)} lists no article`], [{ [PAGE(1)]: undefined }, `${PAGE(1)} answered 404`]]) {
    const r = await run(undefined, { answers });
    assert.equal(r.failed, 1, why);
    assert.ok(r.lines.includes(`FAIL Flow screen components: checked 0, ${why}`), r.out);
  }
});

test('a source that was cut short fails, though each component in it has a row', async () => {
  const r = await run(undefined, { least: LEAST });
  assert.equal(r.failed, 5, r.out);
  assert.match(r.out, /^FAIL Flow screen components: checked 2, 0 with no row; a whole answer holds at least 62$/m);
});

test('a line or an article of another shape fails its surface and is named', async () => {
  const [index] = Object.keys(ANSWERS);
  for (const l of [`- [New](${GUIDE}/lightning-new.html)`, `- [New](${GUIDE}/lightning-new.md#x)`, `* [New](${GUIDE}/lightning-new.md)`, `  - [New](${GUIDE}/lightning-new.md)`]) {
    const r = await run(undefined, { answers: { [index]: `${INDEX}${l}\n` } });
    assert.equal(r.failed, 2, l);
    assert.ok(r.lines.includes(`FAIL LWC base components and modules: checked 0, the index has a line of another shape: ${l.trim()}`), r.out);
  }
  for (const id of ['platform.flow_ref_elements_screen_component_new', 'platform.flow_ref_elements_screencmp-new', 'platform.flow_ref_elements_screen_cmp_new']) {
    const r = await run(undefined, { answers: { [PAGE(2)]: map(id) } });
    assert.ok(r.lines.includes(`FAIL Flow screen components: checked 0, Help has an article of another shape: ${id}`), r.out);
  }
});

test('a new type is not taken for an old one by a word in a row', async () => {
  for (const [s, names] of [['FlexiPage', ['Page', 'App', 'Enhanced']], ['QuickActionDefinition', ['Record', 'quick', 'screen']]]) {
    for (const name of names) assert.match((await run(undefined, { types: { [s]: [...TYPES[s], name] } })).out, new RegExp(`NO ROW: ${name},`), name);
  }
});

test('a manifest that lost a column it needs stops the check', () => {
  assert.throws(() => rows('| id | row |\n|---|---|\n| A6-001 | x |\n'), /no column "group"/);
});
