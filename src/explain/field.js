'use strict';

// 1a, the field did not hold the value the test set or expected: the static automation scan names what writes that field
// last on the save. Only a sure last writer is a cause; a tie, a hidden writer or none names nothing.
const fs = require('node:fs');
const { read, walk } = require('../../automation-scan/read');
const { chain } = require('../../automation-scan/chain');
const nav = require('../nav');

const UNHELD = ['SAVE_UNCONFIRMED', 'CREATE_UNCONFIRMED'];
const FORMS = { sf_create_record: 'insert', sf_edit_record: 'update', sf_edit_inline: 'update' };

// The record held the expected value, so only the page differed (an api/ui split): no writer is the cause.
// assert's own api verdict decides; a record without one (older evidence) falls back to a plain comparison.
const held = (c, got = { ...c.actual, apiOk: c.apiOk }) => got.apiOk ?? require('../assert').sameValue(c.expected === null ? '' : String(c.expected).replace(/\r\n/g, '\n'), got.api, got.apiDisplay);

// Each field that missed: an sf_assert_field api value, or a save whose record does not hold what the form held.
// Such a save says its own object and event, so no later form is taken for it.
function misses(failed) {
  return failed.flatMap((c) => {
    if (c.tool === 'sf_assert_field' && c.object && c.actual && 'api' in c.actual && !held(c)) return [{ object: c.object, recordId: c.target.recordId, field: c.target.field, expected: c.expected, got: c.actual.api }];
    if (UNHELD.includes(c.code) && c.evidence?.object) return (c.evidence.values?.mismatched || []).map((m) => ({ object: c.evidence.object, event: c.code === 'CREATE_UNCONFIRMED' ? 'insert' : 'update', field: m.apiName, expected: m.typed, got: m.stored }));
    return [];
  });
}

// A click or a key that can press a form's Save: every one but a click on a tab, and the Tab and Escape keys.
const canSave = (x) => (x.tool === 'sf_click' && x.args?.role !== 'tab') || (x.tool === 'sf_press' && !/(^|\+)(Tab|Escape)$/.test(x.args?.key));

// The save the red follows: the last form that can have saved, its event, and each name its record goes by.
// A replay's steps hold no result: a check there names the saved record by a reference to its sf_save step.
function saveOf(steps = []) {
  // A save that changed nothing ended its form; any other refused one wrote nothing and left the form open.
  const ends = (x) => FORMS[x.tool] || x.tool === 'sf_cancel' || (x.tool === 'sf_save' && (!x.refused || x.refused === 'changed nothing'));
  // The steps in a form, and the tool that ended it: none when the steps end first.
  const formAt = (i) => { const n = steps.findIndex((x, j) => j > i && ends(x)); return { did: steps.slice(i + 1, n < 0 ? undefined : n), end: steps[n]?.tool }; };
  // It can have saved unless it was cancelled or its save was refused: also then when a save threw after its press (tried).
  const saved = (i) => {
    const { did, end } = formAt(i);
    return steps[i].tried || did.some(canSave) || (end !== 'sf_cancel' && (end === 'sf_save' || !did.some((x) => x.refused)));
  };
  const at = steps.findLastIndex((x, i) => FORMS[x.tool] && saved(i));
  if (at < 0) return undefined;
  if (formAt(at).end === 'sf_cancel') return { unsure: true };
  const { tool, args = {} } = steps[at];
  const ids = steps.flatMap((x, j) => (j > at && x.tool === 'sf_save' ? [x.recordId ?? `{{step${j}.recordId}}`] : []));
  return { event: FORMS[tool], object: args.objectApiName, ids: [args.recordId, ...ids].filter(Boolean) };
}

// Why a missed field is not one of the record that save was on, or undefined when it is.
// ponytail: a create that threw leaves no sf_save step, so only its object is compared.
function notSaved(save, { object, recordId }) {
  if (save.unsure) return 'a form was cancelled after a try to save it, so the last save is not known';
  if (save.object && save.object.toLowerCase() !== object.toLowerCase()) return `the save was on ${save.object}, not ${object}`;
  const id = (v) => (nav.isId(v) ? String(v).slice(0, 15) : v);
  return save.ids.length && !save.ids.some((x) => id(x) === id(recordId)) ? `the save was not on ${object} ${recordId}` : undefined;
}

// The project the session's own sf_verify_checks named, as its project or the folder that holds its check file.
function rootOf(verify) {
  if (verify?.project) return verify.project;
  if (verify?.checksFile) return require('../verify').loadProject(verify.checksFile).root; // late: verify requires replay, which requires explain
  return undefined;
}

// One graph per project root, read again when a file is added, removed or edited (a long session sees the developer edit).
// ponytail: still walks and stats the tree per red; an edit that keeps a file's path and time is missed.
const graphs = new Map();
// A file gone between the walk and its stat is left out, as the walk would have.
const mtimeOf = (f) => { try { return fs.statSync(f).mtimeMs; } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
function graphOf(root) {
  const stamped = walk(root).map((f) => [f, mtimeOf(f)]).filter(([, m]) => m != null);
  const files = stamped.map(([f]) => f);
  const stamp = stamped.map(([f, m]) => `${f}:${m}`).sort().join('\n');
  const hit = graphs.get(root);
  if (hit?.stamp === stamp) return hit.graph;
  const graph = read(root, files);
  graphs.set(root, { stamp, graph });
  return graph;
}

function fieldWriter({ failed = [], steps, verify }) {
  const missed = misses(failed);
  if (!missed.length) return undefined;
  const root = rootOf(verify);
  if (!root) return { causes: ['NOT SEARCHED: field writer: no project (no sf_verify_checks ran with one)'], searched: 0 };
  const save = saveOf(steps);
  const causes = [];
  let searched = 0;
  let graph;
  for (const m of missed) {
    const event = m.event ?? save?.event;
    const other = m.event ? undefined : save ? notSaved(save, m) : 'no create or edit in the steps, so the save is not known';
    if (other) { causes.push(`NOT SEARCHED: field writer: ${other}`); continue; }
    graph ??= graphOf(root);
    const r = chain(graph, { object: m.object, event, field: m.field });
    const lw = r.lastWriter;
    searched += lw ? Math.max(lw.candidates?.length ?? 0, 1) : 0;
    if (!lw?.component || lw.confidence === 'ambiguous') continue;
    const source = graph.nodes.find((n) => n.id === lw.component)?.source;
    causes.push(`${lw.component} writes ${m.object}.${m.field} last on ${event} (${lw.stage}; branch file ${source ?? 'unknown'}); observed: ${m.field} held ${JSON.stringify(m.got)}, expected ${JSON.stringify(m.expected)}`);
  }
  return { causes, searched };
}

module.exports = { fieldWriter, misses, rootOf, held, UNHELD, FORMS };
