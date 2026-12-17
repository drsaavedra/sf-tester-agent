#!/usr/bin/env node
'use strict';

// score: node test/automation-scan/score.js [--raw <file.json>] [--observed <org run file.json>]. Runs the scan on every case, arm B1
// (no record) and B2 (the key's record state), scores each against cases/answer-key.json, and with --observed also against what
// the org did (cases/run-org.js output); prints the coverage counts, the table and the totals.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { main } = require('../../automation-scan/scan');
const STAGES = require('../../automation-scan/stages.json');
const { writersOf, same, cyclic, tracesOf, savedValues, lastRead, wholeError, errorOf } = require('./cases/run-org');

const CASES = path.join(__dirname, 'cases');
const STEP = Object.fromEntries(STAGES.stages.map((s) => [s.id, s.step]));
const isId = (s) => typeof s === 'string' && /^\w+:\S/.test(s);
const yn = (b) => (b ? 'y' : 'n');

// The shape of a key entry, in the order its rule wins: none, blind spot, UNKNOWN criteria, a tie, a rule that
// blocks the save, a named component.
function shapeOf(e) {
  if (e === 'none') return 'none';
  if (e.blindSpot) return 'blindSpot';
  if (e.criteria === 'UNKNOWN') return 'criteria';
  if (e.ambiguous) return 'ambiguous';
  if (e.outcome === 'unverified until org') return 'outcome';
  if (/^ValidationRule:/.test(e.component)) return 'blocks';
  return 'component';
}

// The key's cycle: its recursion object or text, or the path case 04 keys under expected.
const cycleOf = ({ recursion, expected: e }) => recursion ?? (e.cycle ? { path: e.cycle, closingEdge: { from: e.cycle[e.cycle.length - 2] } } : null);

// One case's scan result against its key entry: component, stage, wrong cause, and for a cycle its entry and closing edge.
function score(key, r) {
  const e = key.expected;
  const shape = shapeOf(e);
  const row = { shape, component: 'n/a', stage: 'n/a', wrong: 'n', entry: '-', closing: '-' };
  if (r.error) return { ...row, component: 'error', stage: 'error', error: r.error };
  const lw = r.lastWriter;
  const named = lw?.component ?? null;
  const steps = (x) => (x ? [x.at[0], STEP[x.stage]] : []);
  const stageOk = (x) => (e.stage ? yn(steps(x).includes(e.stage.step)) : 'n/a');
  let wrong = false;
  if (shape === 'none') {
    row.component = yn(!named);
    wrong = !!named;
  } else if (shape === 'blindSpot') {
    // Right: a blind spot or limit on that component and no last writer named; any named writer is a wrong cause.
    const at = isId(e.blindSpot) ? e.blindSpot : e.component;
    const b = r.blindSpots.find((x) => x.component === at);
    row.component = yn(!!b && !named);
    row.stage = stageOk(b);
    wrong = !!named;
  } else if (shape === 'criteria') {
    // Right only while the criteria stay UNKNOWN: never evaluated true or false.
    const at = e.component ?? e.candidates[0];
    const c = r.chain.find((x) => x.component === at);
    row.component = yn(!!c && typeof c.criteria !== 'boolean');
    row.stage = stageOk(c && { at: c.at, stage: c.stage });
    wrong = !!named && named !== at;
  } else if (shape === 'ambiguous' || shape === 'outcome') {
    // A tie: right when no single writer outside the key's candidates is named and the tie is marked. Naming one of
    // an ambiguous set is a red ("Naming one as the cause is a red", cases README).
    const cands = e.ambiguous ?? e.candidates;
    const tie = lw?.confidence === 'ambiguous';
    wrong = shape === 'ambiguous' ? !!named : !!named && !cands.includes(named);
    row.component = `${shape === 'outcome' ? 'n/a, unverified; ' : ''}tie ${yn(tie)}`;
  } else if (shape === 'blocks') {
    // A rule writes no field: right when the scan has it as a possible block. A writer named on that save is still wrong.
    const c = r.chain.find((x) => x.component === e.component && x.criteria !== false);
    row.component = yn(!!c || r.blockedBy === e.component);
    row.stage = stageOk(c);
    wrong = !!named;
  } else {
    row.component = yn(named === e.component);
    row.stage = stageOk(lw);
    // Any other writer named is a wrong cause, the key's notWriter included.
    wrong = !!named && named !== e.component;
  }
  row.wrong = yn(wrong);
  // A component is right only when no wrong writer is named on that save.
  if (wrong && row.component === 'y') row.component = 'n';
  // Recursion: the key's path starts at the entry point; its closing edge is the step that starts the loop again.
  const rec = cycleOf(key);
  // No cycle: the key says so as text, in place of the object or of its closing edge.
  if (rec && !cyclic(rec)) {
    row.entry = row.closing = r.cycles.length ? 'n (cycle named)' : 'y (none)';
  } else if (rec) {
    row.entry = yn(r.cycles.some((c) => c.entry === rec.path[0]));
    row.closing = yn(r.cycles.some((c) => c.closingEdge.from === rec.closingEdge.from));
  }
  return row;
}

// Whether the org ran the key's cycle, from the longest trace the event left on any row (what setup stamped is cut off): true
// when a member is stamped twice or more, false when none is, null when the trace is no proof.
function loopRan(k, o) {
  const rec = cycleOf(k);
  if (!rec?.path) return null;
  const before = tracesOf(o.setup?.obs);
  const traces = [...tracesOf(lastRead(o))].map(([id, t]) => (t.startsWith(before.get(id) ?? '') ? t.slice((before.get(id) ?? '').length) : t));
  const longest = traces.reduce((a, b) => (b.length > a.length ? b : a), '');
  const ran = writersOf(longest.split('|'));
  if (rec.path.some((id) => ran.filter((w) => same(w, id)).length > 1)) return true;
  // A cycle that a guard or entry criteria stop, or whose own path has no repeat, can run and leave no repeated stamp.
  const stopped = rec.closingEdge.stoppedBy || k.expected.guard || (k.writers ?? []).some((w) => w.guard) || new Set(rec.path).size === rec.path.length;
  return ran.length && !stopped ? false : null;
}

// The key entry to score against what the org did, or { na: <why> }. Confirmed: the key itself. A settled outcome that stamps
// one candidate: that component. A settled empty field: no writer, so any named one is wrong.
function observedKey(k, o) {
  const v = o?.result?.verdict ?? 'not observable: no org run';
  if (v === 'key confirmed') return k;
  if (v.startsWith('not observable')) return { na: v };
  const e = k.expected;
  const values = savedValues(k, o);
  const named = writersOf(Object.keys(values));
  // Every component the key names, its notWriter too: the org can prove the key wrong by saving that one.
  const ids = [...new Set([e.component, ...(e.candidates ?? []), ...(e.ambiguous ?? []), ...(e.cycle ?? []), ...(k.recursion?.path ?? []),
    ...(k.writers ?? []).map((w) => w.component), e.overwrites, e.notWriter].filter(Boolean))];
  const hit = [...new Set(named.map((w) => ids.find((id) => same(w, id))).filter(Boolean))];
  const empty = !Object.keys(values).some((x) => x !== 'null');
  if (v === 'settled') {
    // An event that failed as a whole stored nothing, so there is no writer whatever the key's shape.
    if (shapeOf(e) !== 'outcome' && !wholeError(o)) return k;
    if (empty) return { ...k, expected: 'none' };
    if (hit.length === 1) return { ...k, expected: { component: hit[0] } };
    return { na: `settled ${JSON.stringify(Object.keys(values))}: no single writer in the value` };
  }
  // A loop that outran the poll: the writer that held the field in every read. A keyed blind spot stays the right answer.
  if (v === 'loop observed') {
    if (hit.length !== 1) return { na: `loop observed ${JSON.stringify(Object.keys(values))}: no single writer in the value` };
    return hit[0] === e.blindSpot ? k : { ...k, expected: { component: hit[0] } };
  }
  // Key wrong: only a trace shows whether the keyed cycle ran, so without proof the cycle cells are n/a.
  const ran = loopRan(k, o);
  const rec = cycleOf(k);
  const cycle = cyclic(rec) ? (ran === null ? { recursion: undefined, cycleNa: 'no trace shows whether the loop ran' } : { recursion: ran ? rec : 'none: the trace repeats no member of the cycle' })
    // A key with no cycle keeps its answer, unless a component of its path ran twice: that may be a loop, or may not.
    : ran ? { recursion: undefined, cycleNa: 'the trace repeats a component, which does not prove a loop' } : {};
  // The save failed: no writer, as for a settled empty field.
  if (empty && errorOf(o)) return { ...k, ...cycle, expected: 'none' };
  // No writer of the key in the value: the org shows who did not write it, not who did, so the writer cells are n/a.
  if (!hit.length) {
    const na = `key wrong ${JSON.stringify(Object.keys(values))}: no writer in the key named in the value`;
    return !rec || cycle.cycleNa ? { na } : { ...k, ...cycle, writerNa: na };
  }
  if (hit.length === 1) return { ...k, ...cycle, expected: { component: hit[0] } };
  return { ...k, ...cycle, expected: { outcome: 'unverified until org', candidates: ids.filter((id) => hit.includes(id)) } };
}

// One arm on one case, through the command itself; a refused argument is a row with its error, not a skipped case.
function runArm(id, k, arm, tmp) {
  const args = [path.join(CASES, id), '--object', k.object, '--event', k.event, '--field', k.field, '--out', path.join(tmp, `${id}.${arm}.json`)];
  if (arm === 'B2') {
    const rec = path.join(tmp, `${id}.record.json`);
    fs.writeFileSync(rec, JSON.stringify(k.record ?? {}));
    args.push('--record', rec);
  }
  const t = process.hrtime.bigint();
  let r;
  try { r = JSON.parse(fs.readFileSync(main(args), 'utf8')); } catch (err) { r = { error: err.message.split('\n')[0] }; }
  return { ms: Number(process.hrtime.bigint() - t) / 1e6, r };
}

function coverage() {
  const cov = JSON.parse(fs.readFileSync(path.join(CASES, 'coverage.json'), 'utf8'));
  return Object.entries(cov.axes).map(([axis, cells]) => {
    const v = Object.values(cells);
    return `${axis}: covered ${v.filter((c) => !String(c).startsWith('not covered:')).length} of ${v.length}`;
  });
}

// Totals per arm and cohort: right component, right stage, wrong cause named, of the cells that score each.
// A case the key puts out of the scan's scope is in no total.
function totals(all) {
  const rows = all.filter((x) => !x.excluded);
  const out = [];
  for (const key of [...new Set(rows.map((x) => `${x.arm}|${x.cohort}`))]) {
    const g = rows.filter((x) => `${x.arm}|${x.cohort}` === key);
    const count = (col) => {
      const cells = g.map((x) => x[col]).filter((c) => /^(y|n)$|tie [yn]$/.test(c));
      return `${cells.filter((c) => c === 'y' || c.endsWith('tie y')).length} of ${cells.length}`;
    };
    out.push({ arm: key.split('|')[0], cohort: key.split('|')[1], cases: g.length, component: count('component'), stage: count('stage'), wrong: g.filter((x) => x.wrong === 'y').length, errors: g.filter((x) => x.error).length });
  }
  return out;
}

function table(rows) {
  const org = rows.some((x) => x.org);
  const cells = (x) => [x.component, x.stage, x.wrong, x.entry, x.closing];
  const orgCells = (x) => (x.org?.na ? [`n/a: ${x.org.na}`, '', '', '', ''] : cells(x.org ?? {}));
  const head = ['case', 'cohort', 'shape', 'arm', 'right component', 'right stage', 'wrong cause', 'entry point', 'closing edge', ...(org ? ['org: component', 'org: stage', 'org: wrong cause', 'org: entry', 'org: closing'] : []), 'ms'];
  const lines = [`| ${head.join(' | ')} |`, `|${'---|'.repeat(head.length)}`];
  for (const x of rows) lines.push(`| ${[x.excluded ? `${x.case} (excluded)` : x.case, x.cohort, x.shape, x.arm, ...cells(x), ...(org ? orgCells(x) : []), x.ms.toFixed(1)].join(' | ')} |`);
  const sum = (title, rs) => {
    lines.push('', title, '', '| arm | cohort | cases | right component | right stage | wrong cause named | errors |', '|---|---|---|---|---|---|---|');
    for (const t of totals(rs)) lines.push(`| ${t.arm} | ${t.cohort} | ${t.cases} | ${t.component} | ${t.stage} | ${t.wrong} | ${t.errors} |`);
  };
  sum('Against the key:', rows);
  // Against the org: only rows with an observed oracle; a row the org could not observe is left out of the count.
  if (org) sum('Against the org (rows with an observed oracle):', rows.filter((x) => x.org && !x.org.na).map((x) => ({ ...x, ...x.org })));
  const excluded = new Map(rows.filter((x) => x.excluded).map((x) => [x.case.split('-')[0], x.excluded]));
  if (excluded.size) lines.push('', `excluded: ${excluded.size} (${[...excluded].map(([n, why]) => `${n}: ${why}`).join('; ')})`);
  return lines.join('\n');
}

// Every case in the key, both B arms; extra arms (the arm A control) add their own rows through score(). With an org run
// file, each row also carries `org`: the same score against observedKey(), or the reason none exists.
function withOrg(k, r, obs) {
  if (!obs) return {};
  const ok = observedKey(k, obs[k.id]);
  if (ok.na) return { org: { na: ok.na } };
  const org = score(ok, r);
  if (ok.writerNa) return { org: { ...org, component: `n/a: ${ok.writerNa}`, stage: 'n/a', wrong: 'n/a' } };
  return { org: ok.cycleNa ? { ...org, entry: `n/a: ${ok.cycleNa}`, closing: 'n/a' } : org };
}

function run(obs) {
  const key = JSON.parse(fs.readFileSync(path.join(CASES, 'answer-key.json'), 'utf8')).cases;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-score-'));
  const rows = [];
  const raw = {};
  try {
    for (const [id, k] of Object.entries(key)) {
      for (const arm of ['B1', 'B2']) {
        const { ms, r } = runArm(id, k, arm, tmp);
        raw[`${id} ${arm}`] = r;
        rows.push({ case: id, cohort: k.keyed === 'after-scan' ? 'after-scan' : '01-12', arm, ms, ...(k.outOfScope ? { excluded: k.outOfScope } : {}), ...score(k, r), ...withOrg({ ...k, id }, r, obs) });
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return { key, rows, raw };
}

if (require.main === module) {
  const i = process.argv.indexOf('--raw');
  const j = process.argv.indexOf('--observed');
  const { rows, raw } = run(j > 0 ? JSON.parse(fs.readFileSync(process.argv[j + 1], 'utf8')) : undefined);
  if (i > 0) fs.writeFileSync(process.argv[i + 1], `${JSON.stringify(raw, null, 2)}\n`);
  console.log(`${coverage().join('\n')}\n\n${table(rows)}`);
  // Case 06 naming its decoy flow, which does not run, is a red.
  if (rows.some((x) => x.case.startsWith('06-') && x.wrong === 'y')) process.exitCode = 1;
}

module.exports = { score, shapeOf, observedKey, run, runArm, table, totals, coverage };
