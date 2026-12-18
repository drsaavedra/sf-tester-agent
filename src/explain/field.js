'use strict';

// 1a, the field did not hold the value the test set or expected: the static automation scan names what writes that field
// last on the save. Only a sure last writer is a cause; a tie, a hidden writer or none names nothing.
const { read } = require('../../automation-scan/read');
const { chain } = require('../../automation-scan/chain');

const UNHELD = ['SAVE_UNCONFIRMED', 'CREATE_UNCONFIRMED'];

// The record held the expected value, so only the page differed (an api/ui split): no writer is the cause.
// assert's own api verdict decides; a record without one (older evidence) falls back to a plain comparison.
const held = (c, got = { ...c.actual, apiOk: c.apiOk }) => got.apiOk ?? require('../assert').sameValue(c.expected === null ? '' : String(c.expected).replace(/\r\n/g, '\n'), got.api, got.apiDisplay);

// Each field that missed: an sf_assert_field api value, or a save whose record does not hold what the form held.
function misses(failed) {
  return failed.flatMap((c) => {
    if (c.tool === 'sf_assert_field' && c.object && c.actual && 'api' in c.actual && !held(c)) return [{ object: c.object, field: c.target.field, expected: c.expected, got: c.actual.api }];
    if (UNHELD.includes(c.code) && c.evidence?.object) return (c.evidence.values?.mismatched || []).map((m) => ({ object: c.evidence.object, field: m.apiName, expected: m.typed, got: m.stored }));
    return [];
  });
}

// The save the red follows: the last form the steps opened, a create or an edit.
function eventOf(steps = []) {
  const form = steps.findLast((t) => ['sf_create_record', 'sf_edit_record', 'sf_edit_inline'].includes(t));
  return form && (form === 'sf_create_record' ? 'insert' : 'update');
}

// The project the session's own sf_verify_checks named, as its project or the folder that holds its check file.
function rootOf(verify) {
  if (verify?.project) return verify.project;
  if (verify?.checksFile) return require('../verify').loadProject(verify.checksFile).root; // late: verify requires replay, which requires explain
  return undefined;
}

function fieldWriter({ failed = [], steps, verify }) {
  const missed = misses(failed);
  if (!missed.length) return undefined;
  const root = rootOf(verify);
  if (!root) return { causes: ['NOT SEARCHED: field writer: no project (no sf_verify_checks ran with one)'], searched: 0 };
  const event = eventOf(steps);
  if (!event) return { causes: ['NOT SEARCHED: field writer: no create or edit in the steps, so the save is not known'], searched: 0 };
  // ponytail: reads the whole project once per red; cache by root if a run has many reds.
  const graph = read(root);
  const causes = [];
  let searched = 0;
  for (const m of missed) {
    const r = chain(graph, { object: m.object, event, field: m.field });
    const lw = r.lastWriter;
    searched += lw ? Math.max(lw.candidates?.length ?? 0, 1) : 0;
    if (!lw?.component || lw.confidence === 'ambiguous') continue;
    const source = graph.nodes.find((n) => n.id === lw.component)?.source;
    causes.push(`${lw.component} writes ${m.object}.${m.field} last on ${event} (${lw.stage}; branch file ${source ?? 'unknown'}); observed: ${m.field} held ${JSON.stringify(m.got)}, expected ${JSON.stringify(m.expected)}`);
  }
  return { causes, searched };
}

module.exports = { fieldWriter, misses, eventOf, rootOf, held, UNHELD };
