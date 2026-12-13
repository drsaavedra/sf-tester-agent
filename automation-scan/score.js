#!/usr/bin/env node
'use strict';

// score: node automation-scan/score.js [--raw <file.json>]. Runs the scan on every case, arm B1 (no record) and B2 (the key's
// record state), scores each against cases/answer-key.json and prints the coverage counts, the table and the totals.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { main } = require('./scan');
const STAGES = require('./stages.json');

const CASES = path.join(__dirname, 'cases');
const STEP = Object.fromEntries(STAGES.stages.map((s) => [s.id, s.step]));
const isId = (s) => typeof s === 'string' && /^\w+:\S/.test(s);
const yn = (b) => (b ? 'y' : 'n');

// The shape of a key entry, in the order its rule wins: none, blind spot, UNKNOWN criteria, a tie, a named component.
function shapeOf(e) {
  if (e === 'none') return 'none';
  if (e.blindSpot) return 'blindSpot';
  if (e.criteria === 'UNKNOWN') return 'criteria';
  if (e.ambiguous) return 'ambiguous';
  if (e.outcome === 'unverified until org') return 'outcome';
  return 'component';
}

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
  } else {
    row.component = yn(named === e.component);
    row.stage = stageOk(lw);
    // Any other writer named is a wrong cause, the key's notWriter included.
    wrong = !!named && named !== e.component;
  }
  row.wrong = yn(wrong);
  // Recursion: the key's path starts at the entry point; its closing edge is the step that starts the loop again.
  const rec = key.recursion ?? (e.cycle ? { path: e.cycle, closingEdge: { from: e.cycle[e.cycle.length - 2] } } : null);
  if (typeof rec === 'string') {
    row.entry = row.closing = r.cycles.length ? 'n (cycle named)' : 'y (none)';
  } else if (rec) {
    row.entry = yn(r.cycles.some((c) => c.entry === rec.path[0]));
    row.closing = yn(r.cycles.some((c) => c.closingEdge.from === rec.closingEdge.from));
  }
  return row;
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
function totals(rows) {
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
  const lines = ['| case | cohort | shape | arm | right component | right stage | wrong cause | entry point | closing edge | ms |', '|---|---|---|---|---|---|---|---|---|---|'];
  for (const x of rows) lines.push(`| ${x.case} | ${x.cohort} | ${x.shape} | ${x.arm} | ${x.component} | ${x.stage} | ${x.wrong} | ${x.entry} | ${x.closing} | ${x.ms.toFixed(1)} |`);
  lines.push('', '| arm | cohort | cases | right component | right stage | wrong cause named | errors |', '|---|---|---|---|---|---|---|');
  for (const t of totals(rows)) lines.push(`| ${t.arm} | ${t.cohort} | ${t.cases} | ${t.component} | ${t.stage} | ${t.wrong} | ${t.errors} |`);
  return lines.join('\n');
}

// Every case in the key, both B arms; extra arms (the arm A control) add their own rows through score().
function run() {
  const key = JSON.parse(fs.readFileSync(path.join(CASES, 'answer-key.json'), 'utf8')).cases;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-score-'));
  const rows = [];
  const raw = {};
  for (const [id, k] of Object.entries(key)) {
    for (const arm of ['B1', 'B2']) {
      const { ms, r } = runArm(id, k, arm, tmp);
      raw[`${id} ${arm}`] = r;
      rows.push({ case: id, cohort: k.keyed === 'after-scan' ? 'after-scan' : '01-12', arm, ms, ...score(k, r) });
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  return { key, rows, raw };
}

if (require.main === module) {
  const i = process.argv.indexOf('--raw');
  const { rows, raw } = run();
  if (i > 0) fs.writeFileSync(process.argv[i + 1], `${JSON.stringify(raw, null, 2)}\n`);
  console.log(`${coverage().join('\n')}\n\n${table(rows)}`);
  // Case 06 naming any cause is a red.
  if (rows.some((x) => x.case.startsWith('06-') && x.wrong === 'y')) process.exitCode = 1;
}

module.exports = { score, shapeOf, run, runArm, table, totals, coverage };
