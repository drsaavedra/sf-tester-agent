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
const { floored } = require('../wait');
const { rootOf, held } = require('./field');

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
  // The layout decides only where every blocked form of the object came from it; a page's form is told apart by its source.
  const form = (o) => (blocked.every((b) => b.object !== o || b.form?.model?.source === 'pageLayout') ? 'pageLayout' : 'page');
  const checks = asked.map((f, i) => ({ id: `explain${i}`, kind: 'pageRequired', persona: { profile, permissionSets }, object: f.object, field: f.field, expect: { required: true }, covers: [`fields/${f.object}.${f.field}`] }));
  const out = await access.run({ org, checks, project }, { forms: Object.fromEntries(asked.map((f) => [f.object, form(f.object)])) });
  // A check with no line did not run, so it was not searched. A NEEDS BROWSER status is two words.
  return [...fields.filter((f) => f.unread), ...asked.map((f, i) => { const line = out.lines.find((l) => l.replace(/^NEEDS BROWSER/, 'NEEDS').split(' ')[1] === `explain${i}`); return line ? { ...f, profile, line } : { ...f, unread: `not run: ${out.problems?.join('; ') || out.verdict}` }; })];
}

// Each failed sf_assert_field whose record held the expected value but the page another, reloaded from that record's page
// with no form or dialog open. No reload starts past until; each takes the time left as its timeout.
async function splitsOf(s, failed = [], { form, until = Infinity, ms } = {}) {
  const splits = failed.filter((c) => c.tool === 'sf_assert_field' && c.actual?.ui != null && 'api' in c.actual && held(c));
  const out = [];
  for (const c of splits) { // one page, so one read at a time
    const x = { object: c.object, field: c.target.field, ui: c.actual.ui, api: c.actual.api };
    if (Date.now() >= until) { out.push({ ...x, unread: `no time left to reload it within ${ms} ms` }); continue; }
    try {
      const why = !s ? 'no session' : form ? 'a form is open' : !nav.showsRecord(s.page.url(), c.target.recordId) ? `the page no longer shows ${c.target.recordId}`
        : (await modal.open(s, { timeout: 0 })) ? 'a dialog is open' : null;
      if (why) { out.push({ ...x, unread: why }); continue; }
      const now = await assert.fieldValue(s, c.target.recordId, c.target.field, c.expected, { timeout: Number.isFinite(until) ? floored(until) : undefined }).then((r) => ({ ...r, apiOk: true })).catch((e) => { if (e.code !== 'FIELD_VALUE_MISMATCH' || !('ui' in e.evidence)) throw e; return { ...e.evidence, still: true }; });
      out.push(!held(c, now) ? { ...x, unread: `the record now holds ${JSON.stringify(now.api)}` } : { ...x, after: now.ui, ...(now.still && { still: true }) });
    } catch (e) { out.push({ ...x, unread: e.message }); }
  }
  return out;
}

// A part past its deadline answers with what it missed; it may still finish later, but it reads the org, never the page.
// No deadline is no timer: Node clamps a delay past 2147483647 ms (Infinity too) to 1 ms.
const timed = (p, until, missed) => {
  if (!Number.isFinite(until)) return p;
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r(missed()), Math.max(0, until - Date.now())); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
};

// ms bounds the read: the page reloads first and in turn within half of it, then each org read part races the time left.
async function gather(s, blocked = [], { org, verify, failed, form, ms = Infinity } = {}) {
  const until = Date.now() + ms;
  const splits = await splitsOf(s, failed, { form, until: Date.now() + ms / 2, ms });
  if (!blocked.length) return { splits };
  const late = `no answer within ${ms} ms`;
  const objects = [...new Set(blocked.map((b) => b.object))];
  // Required fields are asked only for a block with a required-field message.
  const asks = [...new Set(blocked.filter((b) => (b.fieldErrors ?? []).some((e) => REQ_FIELD.test(e.message?.trim())) || (b.pageErrors ?? []).some((m) => REQ_PAGE.test(m.trim()))).map((b) => b.object))];
  const missed = [() => Object.fromEntries(objects.map((o) => [o, `not read: ${late}`])), () => asks.map((object) => ({ object, unread: `required fields not read: ${late}` }))];
  // The reloads used the budget up: no org read starts, since one that answers late still runs on.
  if (Date.now() >= until) return { rules: missed[0](), required: missed[1](), splits };
  const [rules, required] = await Promise.all([
    timed(rulesOf(s, blocked), until, missed[0]),
    timed(requiredChecks(s, blocked, { org, verify }).catch((e) => asks.map((object) => ({ object, unread: `required fields not read: ${e.message}` }))), until, missed[1]),
  ]);
  return { rules, required, splits };
}

module.exports = { gather, requiredOf, splitsOf };
