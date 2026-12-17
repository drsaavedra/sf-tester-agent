#!/usr/bin/env node
// Org oracle for the seeded cases: runs each key's event on a scratch org by anonymous Apex and reads back what the org saved.
// Not scan code: node stdlib plus the sf CLI. Usage: node run-org.js --org <alias> --out <raw.json> [--only a,b] [--from n --to n] [--permset <dir>]
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const HERE = __dirname;
const MARK = 'SCANOBS:';
const CONTROL = new Set(['count', 'rows', 'change', 'levels']);

const same = (w, comp) => w === short(comp) || w === String(comp).replace(/^[A-Za-z]+:/, '');
const short = (id) => String(id).replace(/^[A-Za-z]+:/, '').replace(/^.*\./, '');
// A stamp is `Name`, `|A|B` (trace), `Name:<child>` (73), `Name:<method>` (94) or `A saw B` (78). The writer is the last
// name without its colon part; only a key's `traceExact` compares the method.
const writersOf = (values) => values.filter((v) => v !== 'null')
  .map((v) => (v.split('|').filter(Boolean).pop() || '').replace(/:.*/, '').split(' ').pop()).filter((w) => /[A-Za-z]/.test(w));
// A recursion key with a real closing edge. Text in its place, or text that starts "none", says there is no cycle.
const cyclic = (rec) => !!rec && typeof rec === 'object' && !/^none\b/.test(rec.closingEdge);
// Trace__c of every row a read-back holds, by record id; an object over 20 rows is kept as a count, so it gives none.
const tracesOf = (obs) => new Map(Object.values(obs || {}).flat().map((r) => [r.Id, r.Trace__c || '']));
const lit = (v) => (v === null || v === undefined ? 'null'
  : typeof v === 'number' || typeof v === 'boolean' ? String(v)
    : "'" + String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'");

// Fields of every object in a case folder, from its metadata (type and lookup target).
function caseMeta(dir) {
  const objDir = path.join(dir, 'force-app/main/default/objects');
  const objects = {};
  for (const o of fs.existsSync(objDir) ? fs.readdirSync(objDir) : []) {
    if (!o.endsWith('__c')) continue;
    const fDir = path.join(objDir, o, 'fields');
    objects[o] = {};
    for (const f of fs.existsSync(fDir) ? fs.readdirSync(fDir) : []) {
      const x = fs.readFileSync(path.join(fDir, f), 'utf8');
      objects[o][f.replace('.field-meta.xml', '')] = {
        type: (x.match(/<type>([^<]+)/) || [])[1],
        ref: (x.match(/<referenceTo>([^<]+)/) || [])[1],
      };
    }
  }
  return objects;
}

// Pulls the SCANOBS line out of an `sf apex run --json` envelope, on success or failure.
function parseApexRun(text) {
  let j;
  try { j = JSON.parse(text); } catch (e) { return { ok: false, fault: 'not JSON: ' + String(text).slice(0, 200) }; }
  const r = j.result || j.data || {};
  const out = { ok: r.success === true, compiled: r.compiled !== false };
  if (!out.compiled) out.fault = 'compile: ' + String(r.compileProblem || j.message).trim();
  if (r.exceptionMessage) out.exception = r.exceptionMessage;
  // The debug log escapes a pipe in a value as &#124;.
  const line = String(r.logs || '').split('\n').find((l) => l.includes('|DEBUG|' + MARK))?.replace(/&#124;/g, '|');
  if (line) {
    try { out.obs = JSON.parse(line.slice(line.indexOf(MARK) + MARK.length)); } catch (e) { out.fault = 'bad ' + MARK + ' JSON: ' + e.message; }
  }
  else if (!out.fault && !out.exception) out.fault = 'no ' + MARK + ' line: ' + String(j.message || '').slice(0, 200);
  return out;
}

// Plans setup (records the event needs) and the event, from the key's record state and the case metadata.
function plan(c, meta, tag) {
  const state = c.record || {};
  const entry = c.object;
  const creates = []; const deferred = []; const vars = {}; const busy = new Set();
  const fieldsOf = (type) => Object.entries(state[type] || {}).filter(([f]) => !CONTROL.has(f));
  function need(type) {
    if (vars[type]) return vars[type];
    const v = 'v' + Object.keys(vars).length; vars[type] = v; busy.add(type);
    const rec = { v, type, fields: {}, refs: {} };
    for (const [f, val] of fieldsOf(type)) {
      const m = (meta[type] || {})[f] || {};
      if (m.ref) {
        if (busy.has(m.ref) && vars[m.ref] !== v) deferred.push({ v, f, to: vars[m.ref] });
        else if (m.ref === type) continue;
        else rec.refs[f] = need(m.ref);
      } else if (val !== null && m.type !== 'Summary') rec.fields[f] = val;
    }
    // A master-detail parent the state leaves out is still required to insert.
    for (const [f, m] of Object.entries(meta[type] || {})) {
      if (m.type === 'MasterDetail' && !rec.refs[f] && !(state[type] || {})[f] && m.ref !== type) rec.refs[f] = need(m.ref);
    }
    busy.delete(type);
    creates.push(rec); // after its parents, so the Apex never names a list before it exists
    return v;
  }
  const ctl = Object.assign({}, state[entry] || {}, EVENT_CHANGE[c.id] ? { change: EVENT_CHANGE[c.id] } : {});
  if (c.event !== 'insert') need(entry);
  for (const t of Object.keys(state)) if (t !== entry || c.event !== 'insert') need(t);
  if (c.event === 'insert') for (const [f] of fieldsOf(entry)) { const m = (meta[entry] || {})[f] || {}; if (m.ref) need(m.ref); }
  return { entry, creates, deferred, vars, count: ctl.count || 1, rows: ctl.rows, change: ctl.change, levels: ctl.levels, tag };
}

function newRecord(p, rec, name) {
  const parts = ["Name=" + name];
  for (const [f, val] of Object.entries(rec.fields)) parts.push(f + '=' + lit(val));
  for (const [f, v] of Object.entries(rec.refs)) parts.push(f + '=' + v + '[0].Id');
  return 'new ' + rec.type + '(' + parts.join(', ') + ')';
}

function listFor(p, rec, varName) {
  const lines = ['List<' + rec.type + '> ' + varName + ' = new List<' + rec.type + '>();'];
  const isEntry = rec.type === p.entry;
  if (isEntry && p.rows) for (const r of p.rows) lines.push(varName + '.add(' + newRecord(p, rec, lit(r)) + ');'); // the key's exact name: a rule may test it (66)
  else {
    const n = isEntry ? p.count : 1;
    lines.push('for (Integer i = 0; i < ' + n + '; i++) ' + varName + '.add(' + newRecord(p, rec, lit(p.tag + '-' + rec.type + '-') + ' + String.valueOf(i).leftPad(4, \'0\')') + ');');
  }
  return lines;
}

// Reads every case object created since the run began; the key field's values are counted over all rows.
function readback(meta, c, startIso) {
  const [fObj, fField] = c.field.includes('.') ? c.field.split('.') : [c.object, c.field];
  const L = [];
  for (const [o, fields] of Object.entries(meta)) {
    const cols = ['Id', 'Name'].concat(Object.keys(fields)).join(', ');
    L.push('{ List<SObject> rs = Database.query(\'SELECT ' + cols + ' FROM ' + o + ' WHERE CreatedDate >= ' + startIso + ' ORDER BY Name\');');
    L.push('  o.put(\'' + o + '\', rs.size() > 20 ? (Object) new Map<String,Object>{ \'count\' => rs.size(), \'first\' => new List<SObject>{ rs[0] }, \'last\' => new List<SObject>{ rs[rs.size() - 1] } } : (Object) rs);');
    if (o === fObj && fields[fField]) {
      L.push('  Map<String,Integer> vc = new Map<String,Integer>(); for (SObject r : rs) { String k = r.get(\'' + fField + '\') == null ? \'null\' : String.valueOf(r.get(\'' + fField + '\')); vc.put(k, vc.containsKey(k) ? vc.get(k) + 1 : 1); } o.put(\'values\', vc); }');
    } else L.push('}');
  }
  L.push('System.debug(\'' + MARK + '\' + JSON.serialize(o));');
  return L.join('\n');
}

// The read-back window opens on the org's clock (t0), never the local one: a laptop ahead of the server misses rows.
function setupApex(p, meta, c) {
  const L = ['Map<String,Object> o = new Map<String,Object>();', 'Datetime t0 = System.now().addSeconds(-2);', 'o.put(\'start\', t0);'];
  for (const rec of p.creates) {
    if (rec.type === p.entry && p.levels) {
      L.push('List<' + rec.type + '> ' + rec.v + ' = new List<' + rec.type + '>();');
      L.push(rec.type + ' up = null; for (Integer i = 0; i < ' + p.levels + '; i++) { ' + rec.type + ' r = ' + newRecord(p, rec, lit(p.tag + '-L') + ' + i') + '; if (up != null) r.put(\'Parent__c\', up.Id); insert r; ' + rec.v + '.add(r); up = r; }');
      continue;
    }
    L.push(...listFor(p, rec, rec.v), 'insert ' + rec.v + ';');
  }
  for (const d of p.deferred) L.push(d.v + '[0].put(\'' + d.f + '\', ' + d.to + '[0].Id); update ' + d.v + '[0];');
  if (c.event === 'undelete') L.push('delete ' + p.vars[p.entry] + ';');
  const ids = p.creates.map((r) => '\'' + r.v + '\' => (Object) new Map<Id, SObject>(' + r.v + ').keySet()').join(', ');
  L.push('o.put(\'ids\', new Map<String,Object>{ ' + ids + ' });');
  return L.join('\n') + '\n' + readback(meta, c, ':t0');
}

function eventApex(p, meta, c, setupIds, startIso) {
  const T = p.entry;
  const L = ['Map<String,Object> o = new Map<String,Object>();', 'List<Object> errs = new List<Object>();'];
  for (const rec of p.creates) {
    const idList = (setupIds[rec.v] || []).map(lit).join(', ');
    L.push('List<' + rec.type + '> ' + rec.v + ' = [SELECT Id FROM ' + rec.type + ' WHERE Id IN (' + (idList || "''") + ') ALL ROWS];');
  }
  L.push('List<' + T + '> e;');
  if (c.event === 'insert') {
    const rec = { v: 'e', type: T, fields: {}, refs: {} };
    for (const [f, val] of Object.entries(c.record[T] || {})) {
      if (CONTROL.has(f)) continue;
      const m = (meta[T] || {})[f] || {};
      if (m.ref) rec.refs[f] = p.vars[m.ref]; else if (val !== null && m.type !== 'Summary') rec.fields[f] = val;
    }
    L.push(...listFor(p, rec, 'e').map((l) => l.replace('List<' + T + '> e = ', 'e = ')));
  } else {
    L.push('e = ' + p.vars[T] + ';');
    if (p.levels) L.push('e = new List<' + T + '>{ e[0] };');
    if (p.change) L.push('for (' + T + ' r : e) { ' + Object.entries(p.change).map(([f, v]) => 'r.put(\'' + f + '\', ' + lit(v) + ');').join(' ') + ' }');
  }
  const op = { insert: 'insert', update: 'update', delete: 'delete', undelete: 'undelete' }[c.event];
  L.push('try {');
  L.push('  List<Object> rs = (List<Object>) (' + (op === 'insert' ? 'Database.insert(e, ' : op === 'update' ? 'Database.update(e, ' : op === 'delete' ? 'Database.delete(e, ' : 'Database.undelete(e, ') + (p.rows ? 'false' : 'true') + '));');
  L.push('  for (Object x : rs) { String s = JSON.serialize(x); if (s.contains(\'"success":false\')) errs.add(x); }');
  L.push('} catch (Exception ex) { o.put(\'error\', ex.getTypeName() + \': \' + ex.getMessage()); }');
  L.push('o.put(\'rowErrors\', errs);');
  return L.join('\n') + '\n' + readback(meta, c, startIso);
}

const isAsync = (c) => JSON.stringify(c).includes('"step":20');
const caseNo = (id) => id.slice(0, 2);

const jobsOf = (id, startIso) => 'FROM AsyncApexJob WHERE CreatedDate >= ' + startIso + ' AND ApexClass.Name LIKE \'ScanCase' + caseNo(id) + '%\'';

// Every case deletes its records; only an async case has jobs to abort.
function cleanupApex(id, meta, startIso, async) {
  const L = async ? ['for (AsyncApexJob j : [SELECT Id ' + jobsOf(id, startIso) + ' AND Status IN (\'Queued\', \'Holding\', \'Preparing\')]) { System.abortJob(j.Id); }'] : [];
  for (const o of Object.keys(meta)) L.push('delete Database.query(\'SELECT Id FROM ' + o + ' WHERE CreatedDate >= ' + startIso + '\');');
  L.push('System.debug(\'' + MARK + '\' + JSON.serialize(new Map<String,Object>{ \'jobs\' => [SELECT ApexClass.Name, Status, ExtendedStatus FROM AsyncApexJob WHERE CreatedDate >= ' + startIso + ' AND ApexClass.Name LIKE \'ScanCase' + caseNo(id) + '%\' LIMIT 200] }));');
  return L.join('\n');
}

// What the org saved in the key's field: the value counts, or the rows when the field sits on another object.
function observedValues(obs) { return obs && obs.values ? obs.values : {}; }

// The last read-back of a run: the poll's for an async case, else the event's.
const lastRead = (run) => run.final || (run.event || {}).obs || {};
// Setup's record ids by variable. Apex serializes a set of ids as a list, or as a map with the ids as keys.
const setupIds = (run) => Object.fromEntries(Object.entries(((run.setup || {}).obs || {}).ids || {}).map(([v, s]) => [v, Array.isArray(s) ? s : Object.keys(s)]));

// The error that stopped the whole event, so that it stored nothing; errorOf also takes the rows that failed on their own.
const wholeError = ({ event: ev = {} }) => (ev.obs && ev.obs.error) || ev.exception || '';
const errorOf = (run) => wholeError(run) || (((run.event || {}).obs || {}).rowErrors || []).map((x) => JSON.stringify(x)).join(' ');

// The records the event is about: the rows setup created, or on an insert the rows the event named with the run's tag.
// A record that the case's own automation inserted has neither.
function checkedRows(c, run) {
  const made = Object.values(setupIds(run)).flat();
  const rows = lastRead(run)[c.object];
  return (Array.isArray(rows) ? rows : []).filter((r) => (c.event === 'insert' ? String(r.Name).startsWith(run.tag + '-') : made.includes(r.Id)));
}

// The value counts that judge() and score.js read. An event that failed as a whole stored nothing: a value still there is
// from setup. A key with an exact trace is about the checked records only.
function savedValues(c, run) {
  if (wholeError(run)) return {};
  if (!c.expected.traceExact) return observedValues(lastRead(run));
  const values = {};
  for (const r of checkedRows(c, run)) { const k = String(r[c.field] ?? null); values[k] = (values[k] || 0) + 1; }
  return values;
}

// Compares what the org did with the key. Never edits the key: the verdict is a new column.
// On update, delete and undelete the setup save runs the case's own automation first; say so when it moved the key field.
function preStateDiff(c, run) {
  if (SETUP_FLOW_OFF[c.id]) return wholeStateDiff(c, run);
  if (c.event === 'insert' || c.field.includes('.')) return null;
  const want = (c.record[c.object] || {})[c.field];
  const change = Object.assign({}, (c.record[c.object] || {}).change, EVENT_CHANGE[c.id]);
  if (want === undefined || c.field in change) return null;
  const rows = ((run.setup || {}).obs || {})[c.object];
  // Over 20 rows the read-back keeps a count, first and last only, so the state is unread, never a pass.
  if (rows && !Array.isArray(rows)) return { v: 'the setup read back more than 20 rows, so its record state is unread', why: 'count ' + rows.count };
  const got = Array.isArray(rows) ? rows.map((r) => (r[c.field] === undefined ? null : r[c.field])) : [];
  const bad = got.filter((g) => String(g) !== String(want));
  return bad.length ? { v: 'the setup save changed the record state', why: 'key state ' + c.field + ' = ' + JSON.stringify(want) + '; after setup ' + JSON.stringify(got) } : null;
}

// Each field of the key's state, read back before the event. A null Trace__c is the proof that no writer ran: each appends its name.
function wholeStateDiff(c, run) {
  const obs = (run.setup || {}).obs || {};
  const rowsOf = (type) => [].concat(obs[type] || []);
  const ids = Object.keys(c.record).flatMap(rowsOf).map((r) => r.Id);
  const bad = [];
  for (const [type, fields] of Object.entries(c.record)) {
    if (!rowsOf(type).length) bad.push(type + ': no row');
    for (const r of rowsOf(type)) for (const [f, want] of Object.entries(fields)) {
      const got = r[f] === undefined ? null : r[f];
      const linked = /^<.+ id>$/.test(want);
      if (linked ? got === r.Id || !ids.includes(got) : String(got) !== String(want)) bad.push(type + '.' + f + ' = ' + JSON.stringify(got) + ', key ' + JSON.stringify(want));
    }
  }
  return bad.length ? { v: "the setup did not reach the key's record state", why: bad.join('; ') } : null;
}

// A loop that outruns the poll: in every read one row's trace extends the read before, while the key field keeps one value.
// Returns that value and the stamps per read, or null: anything else that moves is a run still in flight.
function loopSeen(c, run) {
  const reads = run.reads || [];
  if (!cyclic(c.recursion) || reads.length < 2) return null;
  const values = reads.map((r) => Object.keys(observedValues(r)));
  const value = values[0][0];
  if (value === 'null' || !values.every((v) => v.length === 1 && v[0] === value)) return null;
  const rows = reads.map(tracesOf);
  for (const id of rows[0].keys()) {
    const t = rows.map((m) => m.get(id) || '');
    if (t.every((x, i) => !i || (x.length > t[i - 1].length && x.startsWith(t[i - 1])))) return { value, stamps: t.map((x) => x.split('|').filter(Boolean).length) };
  }
  return null;
}

function verdict(id, c, run) {
  const jobErrs = ((run.cleanup && run.cleanup.jobs) || []).filter((j) => j.Status === 'Failed').map((j) => (j.ApexClass || {}).Name + ': ' + j.ExtendedStatus);
  if (jobErrs.some((e) => /named credential/.test(e))) return { verdict: 'not observable: no named credential on the org, so no callout response', why: jobErrs.join('; ') };
  const v = judge(Object.assign({ id }, c), run);
  if (jobErrs.length) v.why += '; failed async jobs: ' + jobErrs.join('; ');
  return v;
}

function judge(c, run) {
  const ex = c.expected;
  const err = errorOf(run);
  const values = Object.keys(savedValues(c, run)).filter((v) => v !== 'null');
  const writers = writersOf(values);
  const named = (comp) => writers.some((w) => same(w, comp));
  const say = (v, why) => ({ verdict: v, why });
  if (run.fault) return say('not observable: runner fault', run.fault);
  // A failed cleanup read no job rows, so an async case's failed or running jobs are unknown.
  if (run.cleanupFault && isAsync(c)) return say("not observable: cleanup failed, so the case's async job state is unread", run.cleanupFault);
  const loop = loopSeen(c, run);
  if (run.notObservable && !loop) return say('not observable: ' + run.notObservable, '');
  const pre = preStateDiff(c, run);
  if (pre) return say('not observable: ' + pre.v, pre.why);
  if (loop) return say('loop observed', 'saved ' + loop.value + ' in every read; Trace__c stamps per read: ' + loop.stamps.join(', '));
  const want = c.check.match(/org saves '([^']+)'|sets the parent's \w+ to '([^']+)'|org saves (\d+)\.?$/);
  const rows = lastRead(run)[c.object] || [];
  const traces = (Array.isArray(rows) ? rows : []).map((r) => r.Trace__c || '');
  const reject = c.check.match(/rejects it with '([^']+)'/);
  if (reject) return err.includes(reject[1]) ? say('key confirmed', err) : say('key wrong', 'key: ' + reject[1] + '; org: ' + (err || JSON.stringify(values)));
  if (ex.fails || /fails with maximum trigger depth/.test(c.check)) return /maximum trigger depth/i.test(err) ? say('key confirmed', err) : say('key wrong', 'key: fails on trigger depth; org: ' + (err || 'saved ' + JSON.stringify(values) + (traces.some(Boolean) ? '; trace: ' + JSON.stringify(traces) : '')));
  if (err && String(ex.component).startsWith('ValidationRule:') && /fails/.test(c.check)) return err.includes('FIELD_CUSTOM_VALIDATION_EXCEPTION') ? say('key confirmed', err) : say('key wrong', 'key: ' + ex.component + ' blocks; org: ' + err);
  if (err && !ex.outcome) return say('key wrong', 'key: saves; org: ' + err);
  if (want) { const w = want[1] || want[2] || want[3]; return values.some((v) => v === w || (want[3] && +v === +w)) ? say('key confirmed', 'saved ' + w) : say('key wrong', 'key: ' + w + '; org: ' + JSON.stringify(values)); }
  if (ex.outcome) {
    const outside = writers.filter((w) => !(ex.candidates || []).some((a) => same(w, a)));
    if (outside.length) return say('key wrong', 'key candidates: ' + (ex.candidates || []).join(', ') + '; org: ' + JSON.stringify(values));
    return say('settled', (values.length ? 'saved ' + JSON.stringify(values) : 'field empty') + (err ? '; error: ' + err : ''));
  }
  if (ex.ambiguous) return writers.length && writers.every((w) => ex.ambiguous.some((a) => same(w, a))) ? say('key confirmed', 'one of the tied writers: ' + writers.join(', ') + ' (one run cannot show the order varies)') : say('key wrong', 'key: one of ' + ex.ambiguous.join(', ') + '; org: ' + JSON.stringify(values));
  if (ex.traceExact) {
    const last = ex.traceExact.split('|').pop();
    const checked = checkedRows(c, run).map((r) => [r[c.field] ?? null, r.Trace__c ?? null]);
    if (!Array.isArray(rows)) return say('not observable: the read-back holds more than 20 rows, so the checked record is unread', 'count ' + rows.count);
    if (!checked.length) return say('not observable: the checked record is not in the read-back', JSON.stringify(rows));
    return checked.every(([v, t]) => v === last && t === ex.traceExact) ? say('key confirmed', 'saved ' + last) : say('key wrong', 'key: ' + last + ', trace ' + ex.traceExact + '; org: ' + JSON.stringify(checked));
  }
  if (ex.component) {
    if (ex.trace) {
      const [tok, once] = ex.trace.split(' ');
      const ok = traces.length && traces.every((t) => (once === 'once' ? t.split(tok).length - 1 === 1 : t.includes(tok)));
      if (!ok) return say('key wrong', 'key trace: ' + ex.trace + '; org: ' + JSON.stringify(traces));
    }
    return named(ex.component) ? say('key confirmed', 'saved ' + short(ex.component)) : say('key wrong', 'key: ' + ex.component + '; org: ' + JSON.stringify(values));
  }
  return say('not observable: the key names no value to compare', JSON.stringify(values));
}

function sfExec(args, timeoutMs) {
  try { return execFileSync('sf', args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { if (e.code === 'ENOENT') throw e; if (e.stdout) return e.stdout; return JSON.stringify({ message: 'sf did not finish: ' + (e.code || e.signal || e.message) }); }
}

function apex(exec, org, code, tmp) {
  const f = path.join(tmp, 'run.apex');
  fs.writeFileSync(f, code);
  return parseApexRun(exec(['apex', 'run', '-o', org, '--file', f, '--json'], 120000));
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// A compile error, a bad SCANOBS line or an Apex exception repeats; any other failed read (a timeout, a network error) gets one retry.
const transient = (run) => !run.exception && !(run.fault || '').startsWith('compile: ') && !(run.fault || '').startsWith('bad ' + MARK + ' JSON');

// Settles on two equal reads with no case job still waiting or running; a failed read is a fault, after one retry if transient.
function poll(read, { tries = 6, delayMs = 5000, wait = sleep } = {}) {
  const reads = []; let prev;
  for (let i = 0; i < tries; i++) {
    wait(delayMs);
    let run = read(), twice = false;
    if (!run.obs && transient(run)) { wait(delayMs); run = read(); twice = true; }
    if (!run.obs) return { settled: false, fault: 'read ' + (i + 1) + ' of ' + tries + ' failed' + (twice ? ' twice' : '') + ': ' + (run.fault || run.exception), reads };
    const r = run.obs;
    reads.push(r);
    const s = JSON.stringify(r);
    if (!r.pending && prev !== undefined && s === prev) return { settled: true, reads };
    prev = s;
  }
  return { settled: false, reads };
}

// The key's check changes a field the record state gives no `change` for.
const EVENT_CHANGE = { '04-cycle-two-objects': { Counter__c: 2 } };

// Two lookups that point at each other need an update to set the second one, and that update starts the loop the case is
// about. So this flow is off while setup runs, and on again before the event.
const SETUP_FLOW_OFF = { '04-cycle-two-objects': 'ScanCase04B_After_Flow' };

function flowState(exec, org, name) {
  const text = exec(['data', 'query', '--use-tooling-api', '-o', org, '--json', '-q',
    'SELECT Id, ActiveVersion.VersionNumber, LatestVersion.VersionNumber FROM FlowDefinition WHERE DeveloperName = \'' + name + '\''], 60000);
  let r;
  try { r = JSON.parse(text).result.records[0]; } catch (e) { /* the fault below quotes the output */ }
  if (!r) return { fault: 'flow ' + name + ' not read: ' + String(text).slice(0, 200) };
  return { id: r.Id, active: (r.ActiveVersion || {}).VersionNumber || 0, latest: (r.LatestVersion || {}).VersionNumber };
}

// Version 0 is no active version. Returns a fault unless the org reads back the version asked for.
function activate(exec, org, name, id, version) {
  const said = exec(['api', 'request', 'rest', '/services/data/v66.0/tooling/sobjects/FlowDefinition/' + id, '--method', 'PATCH',
    '--body', JSON.stringify({ Metadata: { activeVersionNumber: version } }), '-o', org], 60000);
  const now = flowState(exec, org, name);
  return now.active === version ? '' : 'flow ' + name + ' is not at version ' + version + ': ' + (now.fault || 'active version ' + now.active + '; ' + String(said).slice(0, 200));
}

// Runs fn with the flow off, and always puts the flow back. An earlier run that died with the flow off leaves none active: then the latest.
function withFlowOff(name, exec, org, fn) {
  if (!name) return { value: fn() };
  const was = flowState(exec, org, name);
  if (was.fault) return was;
  const faults = [activate(exec, org, name, was.id, 0)];
  let value;
  try { if (!faults[0]) value = fn(); } finally { faults.push(activate(exec, org, name, was.id, was.active || was.latest)); }
  return { value, fault: faults.filter(Boolean).join('; ') };
}

const NOT_OBSERVABLE = {
  '08-persona-bypass': 'one running user: the admin holds no second persona (the sales rep the key needs)',
  '76-time-based-workflow-static-guard': 'the time-based workflow action runs after the bound of this run',
};

function runCase(id, c, { exec, org, tmp, wait }) {
  const meta = caseMeta(path.join(HERE, id));
  const tag = 'obs' + Date.now().toString(36);
  const p = plan(Object.assign({ id }, c), meta, tag);
  const out = { id, tag };
  const s = withFlowOff(SETUP_FLOW_OFF[id], exec, org, () => apex(exec, org, setupApex(p, meta, c), tmp));
  out.setup = s.value;
  if (!s.value || !s.value.obs) { out.fault = 'setup: ' + [s.fault, s.value && (s.value.fault || s.value.exception)].filter(Boolean).join('; '); return out; }
  const ids = setupIds(out);
  const start = String(out.setup.obs.start || '').replace(/\.\d+Z$/, 'Z');
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(start)) {
    // No read-back window to clean up by, so delete what setup made by id (allOrNone false: one gone row never stops the rest).
    const all = Object.values(ids).flat();
    const del = all.length && apex(exec, org, 'Integer d = 0, f = 0;\nfor (Database.DeleteResult r : Database.delete(new List<Id>{ ' + all.map(lit).join(', ') + ' }, false)) { if (r.isSuccess()) d++; else f++; }\nSystem.debug(\'' + MARK + '\' + JSON.serialize(new Map<String,Integer>{ \'deleted\' => d, \'failed\' => f }));', tmp);
    out.fault = 'setup: ' + (s.fault ? s.fault + '; ' : '') + 'no org start time: ' + JSON.stringify(out.setup.obs.start) + '; ' + (del && !del.obs ? 'setup records not deleted: ' + (del.fault || del.exception) : (del ? del.obs.deleted : 0) + ' of ' + all.length + ' setup records deleted by id')
      + "; records the setup's automation made and its queued jobs were not cleaned up";
    return out;
  }
  out.start = start;
  if (s.fault) out.fault = 'setup: ' + s.fault; // the flow is not back on: no event, but the cleanup below still runs
  else out.event = apex(exec, org, eventApex(p, meta, c, ids, start), tmp);
  if (out.event && !out.event.obs && out.event.fault) out.fault = 'event: ' + out.event.fault;
  // The first fault stays: an event that failed is never polled.
  if (isAsync(c) && !out.fault) {
    const rb = 'Map<String,Object> o = new Map<String,Object>();\no.put(\'pending\', [SELECT COUNT() ' + jobsOf(id, start) + ' AND Status IN (\'Queued\', \'Holding\', \'Preparing\', \'Processing\')]);\n' + readback(meta, c, start);
    const pr = poll(() => apex(exec, org, rb, tmp), { wait });
    out.poll = { settled: pr.settled, reads: pr.reads.length };
    if (pr.fault) out.fault = 'poll: ' + pr.fault;
    out.final = pr.reads[pr.reads.length - 1];
    out.reads = pr.reads;
    // An unsettled last read is mid-flight: never judge from it alone (loopSeen compares all the reads).
    if (!pr.fault && !pr.settled) out.notObservable = ((out.final || {}).pending > 0 ? 'async jobs still pending' : 'reads did not settle') + ' after ' + pr.reads.length + ' reads';
  }
  const cl = apex(exec, org, cleanupApex(id, meta, start, isAsync(c)), tmp);
  out.cleanup = cl.obs;
  // A failed cleanup leaves records and jobs in the org: say so beside the verdict.
  if (!cl.obs) out.cleanupFault = 'cleanup: ' + (cl.fault || cl.exception);
  if (NOT_OBSERVABLE[id]) out.notObservable = NOT_OBSERVABLE[id];
  return out;
}

function permset(dir) {
  const objs = {};
  for (const id of fs.readdirSync(HERE).filter((d) => /^\d\d-/.test(d))) Object.assign(objs, caseMeta(path.join(HERE, id)));
  const x = ['<?xml version="1.0" encoding="UTF-8"?>', '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">', '    <label>ScanCaseObserver</label>'];
  for (const [o, fields] of Object.entries(objs)) for (const [f, m] of Object.entries(fields)) {
    if (m.type === 'MasterDetail') continue;
    x.push('    <fieldPermissions><editable>' + (m.type !== 'Summary') + '</editable><field>' + o + '.' + f + '</field><readable>true</readable></fieldPermissions>');
  }
  for (const o of Object.keys(objs)) x.push('    <objectPermissions><allowCreate>true</allowCreate><allowDelete>true</allowDelete><allowEdit>true</allowEdit><allowRead>true</allowRead><modifyAllRecords>true</modifyAllRecords><object>' + o + '</object><viewAllRecords>true</viewAllRecords></objectPermissions>');
  x.push('</PermissionSet>');
  fs.mkdirSync(path.join(dir, 'permissionsets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'permissionsets', 'ScanCaseObserver.permissionset-meta.xml'), x.join('\n') + '\n');
  return Object.keys(objs).length;
}

function main(argv) {
  const a = {}; for (let i = 0; i < argv.length; i += 2) a[argv[i].replace(/^--/, '')] = argv[i + 1];
  if (a.permset) { console.log('objects', permset(a.permset)); return; }
  if (!a.org || !a.out) { console.error('usage: run-org.js --org <alias> --out <raw.json> [--only a,b] [--from n --to n]'); process.exit(2); }
  const key = JSON.parse(fs.readFileSync(path.join(HERE, 'answer-key.json'), 'utf8')).cases;
  let ids = Object.keys(key);
  if (a.only) ids = a.only.split(',');
  if (a.from) ids = ids.filter((id) => +caseNo(id) >= +a.from && +caseNo(id) <= +(a.to || 99));
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'scan-run-'));
  const raw = fs.existsSync(a.out) ? JSON.parse(fs.readFileSync(a.out, 'utf8')) : {};
  for (const id of ids) {
    const run = runCase(id, key[id], { exec: sfExec, org: a.org, tmp });
    run.result = verdict(id, key[id], run);
    raw[id] = run;
    fs.writeFileSync(a.out, JSON.stringify(raw, null, 1));
    console.log(report(id, run));
  }
}

const report = (id, run) => [id, run.result.verdict, String(run.result.why).slice(0, 160)].concat(run.cleanupFault ? [run.cleanupFault] : []).join(' | ');

module.exports = { parseApexRun, plan, setupApex, eventApex, verdict, poll, caseMeta, runCase, sfExec, writersOf, same, cyclic, tracesOf, savedValues, lastRead, wholeError, errorOf, report };
if (require.main === module) main(process.argv.slice(2));
