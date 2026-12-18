'use strict';

// What explain reads from the org, only after a FAIL verdict: each blocked object's active validation rules, for a
// required-field message a pageRequired check as the session's persona, and an api/ui split's page after a reload.
const api = require('../api');
const access = require('../access');
const discover = require('../discover');
const validity = require('../validity');
const assert = require('../assert');
const modal = require('../modal');
const nav = require('../nav');
const { rootOf } = require('./field');

const REQ_FIELD = /^Complete this field\.?$/;
const REQ_PAGE = /^These required fields must be completed: (.+)$/;

async function rulesOf(s, blocked) {
  const objects = [...new Set(blocked.map((b) => b.object))];
  return Object.fromEntries(await Promise.all(objects.map(async (o) => {
    if (!s) return [o, 'not read: no session'];
    try { return [o, (await discover.objectContext(s, o)).onSave.validationRules]; } catch (e) { return [o, `not read: ${e.message}`]; }
  })));
}

// Each required field a block names: one the form shows by its apiName, one only the page names by its label.
// ponytail: a label that holds ", " splits wrong and so names no field.
async function requiredOf(s, { object, fieldErrors = [], pageErrors = [] }) {
  const out = fieldErrors.filter((e) => e.apiName && REQ_FIELD.test(e.message?.trim())).map((e) => ({ object, field: e.apiName, message: e.message.trim() }));
  const labels = pageErrors.flatMap((m) => { const hit = REQ_PAGE.exec(m.trim()); return hit ? hit[1].split(', ').map((label) => ({ label, message: m.trim() })) : []; });
  if (!labels.length) return out;
  const { fields } = await api.call(s, `/ui-api/object-info/${object}`);
  for (const { label, message } of labels) {
    const named = Object.values(fields).filter((f) => f.label === label);
    if (named.length === 1 && !out.some((x) => x.field === named[0].apiName)) out.push({ object, field: named[0].apiName, message }); // two fields with one label name none
  }
  return out;
}

async function requiredChecks(s, blocked, { org, verify }) {
  const fields = (await Promise.all(blocked.map((b) => requiredOf(s, b).catch((e) => [{ object: b.object, unread: `fields not read: ${e.message}` }])))).flat();
  if (!fields.length) return [];
  let project;
  try { project = rootOf(verify); } catch (e) { return fields.map((f) => ({ ...f, unread: `no project: ${e.message}` })); }
  if (!project) return fields.map((f) => ({ ...f, unread: 'no project (no sf_verify_checks ran with one)' }));
  const asked = fields.filter((f) => !f.unread);
  if (!asked.length) return fields;
  const { profile, permissionSets } = await validity.personaOf(s, true);
  const checks = asked.map((f, i) => ({ id: `explain${i}`, kind: 'pageRequired', persona: { profile, permissionSets }, object: f.object, field: f.field, expect: { required: true }, covers: [`fields/${f.object}.${f.field}`] }));
  const out = await access.run({ org, checks, project });
  return [...fields.filter((f) => f.unread), ...asked.map((f, i) => ({ ...f, profile, line: out.lines.find((l) => l.split(' ')[1] === `explain${i}`) ?? `not run: ${out.problems?.join('; ') || out.verdict}` }))];
}

// Each failed sf_assert_field whose record held the expected value while the page showed another, read again as
// sf_assert_field reads it (a fresh page load), only from that record's page with no form or dialog open.
async function splitsOf(s, failed = [], { form } = {}) {
  const typed = (v) => (v === null ? '' : String(v).replace(/\r\n/g, '\n'));
  const holds = (c, got) => assert.sameValue(typed(c.expected), got.api, got.apiDisplay);
  const splits = failed.filter((c) => c.tool === 'sf_assert_field' && c.actual?.ui != null && 'api' in c.actual && holds(c, c.actual));
  const out = [];
  for (const c of splits) { // one page, so one read at a time
    const x = { object: c.object, field: c.target.field, ui: c.actual.ui, api: c.actual.api };
    try {
      const why = !s ? 'no session' : form ? 'a form is open' : !nav.showsRecord(s.page.url(), c.target.recordId) ? `the page no longer shows ${c.target.recordId}`
        : (await modal.open(s, { timeout: 0 })) ? 'a dialog is open' : null;
      if (why) { out.push({ ...x, unread: why }); continue; }
      const now = await assert.fieldValue(s, c.target.recordId, c.target.field, c.expected).catch((e) => { if (e.code !== 'FIELD_VALUE_MISMATCH' || !('ui' in e.evidence)) throw e; return { ...e.evidence, still: true }; });
      out.push(!holds(c, now) ? { ...x, unread: `the record now holds ${JSON.stringify(now.api)}` } : { ...x, after: now.ui, ...(now.still && { still: true }) });
    } catch (e) { out.push({ ...x, unread: e.message }); }
  }
  return out;
}

async function gather(s, blocked = [], { org, verify, failed, form } = {}) {
  const splits = await splitsOf(s, failed, { form });
  if (!blocked.length) return { splits };
  const [rules, required] = await Promise.all([rulesOf(s, blocked), requiredChecks(s, blocked, { org, verify }).catch((e) => [{ object: blocked[0].object, unread: e.message }])]);
  return { rules, required, splits };
}

module.exports = { gather, requiredOf, splitsOf };
