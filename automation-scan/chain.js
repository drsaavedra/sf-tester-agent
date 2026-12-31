'use strict';

// chain: one save of read()'s graph, ordered by stages.json, with its cascaded saves; who writes a field last.
// A record state drops false criteria (UNKNOWN stays); a true root-save rule fails the whole DML (blockedBy, no writer).
const STAGES = require('./stages.json');
const { JOB } = require('./read');
const { flowEntry, changeOnly, formula, getter, UNKNOWN } = require('./criteria');

const STEP = Object.fromEntries(STAGES.stages.map((s) => [s.id, s.step]));
const RULE = Object.fromEntries(STAGES.rules.map((r) => [r.id, r]));
const SKIPPED_ON_RECURSION = new Set(RULE['recursive-save-skip'].stages);
const ONCE = RULE['static-once-per-transaction'].id;
// ponytail: a save budget, not a memo; a repo whose objects all update each other stops here and says so.
const MAX_SAVES = 500;
// The `async` of a flow's scheduled path. When it runs is not known here, so its write is possible, never sure.
const SCHEDULED = 'scheduled path';
// ponytail: upsert cascades as an update, merge as a delete; a per-record insert/update split needs the data.
const EVENT = { insert: 'insert', update: 'update', delete: 'delete', undelete: 'undelete', upsert: 'update', merge: 'delete' };
const same = (a, b) => a?.toLowerCase() === b?.toLowerCase();
const objOf = (f) => f.slice(6).split('.')[0];
const cmp = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { if (a[i] === b[i]) continue; if (a[i] === undefined) return -1; if (b[i] === undefined) return 1; return a[i] < b[i] ? -1 : 1; } return 0; };

// Flows of one stage: orders 1 to 1000, then none (one shared rank), then 1001 to 2000. Equal orders run by API name ("alphabetical", case and
// collation unsaid): a pair whose order flips without case or under locale collation ties.
const flowRank = (n) => (n.order == null ? [1, 0, ''] : [n.order <= 1000 ? 0 : 2, n.order, n.id]);
const caseFlips = (a, b) => { const s = Math.sign(cmp([a], [b])); return s !== Math.sign(cmp([a.toLowerCase()], [b.toLowerCase()])) || s !== Math.sign(a.localeCompare(b, 'en')); };

function chain(graph, { object, event, field, record }) {
  const [fObj, fName] = field.includes('.') ? field.split('.') : [object, field];
  const target = `Field:${fObj}.${fName}`;
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = (id, kind) => graph.edges.filter((e) => e.from === id && (!kind || e.kind === kind));
  // What a component writes, and each unread write: of the field asked about, or with a record of one a criterion can read.
  const mayBe = (e) => (!e.obj || same(e.obj, fObj)) && (!e.field || same(e.field, fName));
  const written = (id) => graph.edges.filter((e) => e.from === id && (e.kind === 'writes' || (e.kind === 'unread' && (record || mayBe(e)))));
  const entries = [];
  const cycles = new Map();
  const deferred = [];
  const dropped = [];
  const stale = new Set();
  // Field ('?' is any object or name) to the step from which no root criterion reads it from the state. A nested save's write
  // counts from step 7 only: until then the root save holds its record in memory.
  const unread = new Map();
  // An inserted root record is saved at step 7: a save started before then cannot query it, so its root-object writes miss it.
  const unborn = (save, f) => event === 'insert' && save.depth > 0 && save.at[0] < STEP.save && same(objOf(f), object);
  const wrote = (f, save) => { const k = f.toLowerCase(); if (!save.depth) unread.set(k, 0); else if (!unread.has(k)) unread.set(k, STEP.save); };
  const ran = new Set();
  const resumedOf = new Map();
  const head = (x) => resumedOf.get(x) ?? x;
  let blockedBy = null;
  let saves = 0;

  // One entry for a component in one save; writes and dml are the edges that apply to it there. A write that comes
  // after one of the component's own DMLs (body position `at`) lands after that DML's cascade: a resumed entry.
  function entry(save, node, stage, rank, { writes, dml, via = [], pass = 1, extra = {}, split = true }) {
    // A before trigger's assignment on its own object is on Trigger.new: the triggering save saves it, never a later DML.
    // ponytail: an assigned row of the object queried in the trigger reads the same; only `new Obj(...)` rows tell apart.
    const held = (w) => (stage === 'before-triggers' || extra.rerunOf === 'before-triggers') && !w.built && same(objOf(w.to), save.object);
    // A cascaded insert of the root object saves new rows: only a write it carries to an update of other rows (not Trigger.new's) reaches the checked record.
    // A flow's write lands at its own element's DML; a flow update not of $Record may miss the checked record: possible.
    const inserted = (w) => save.depth > 0 && save.event === 'insert' && same(save.object, object) && same(objOf(w.to), object);
    const newRows = (w) => inserted(w) && (EVENT[carrier(w)?.op] !== 'update' || !!w.triggerRows);
    const possible = (w) => !!w.possible || !!save.possible || !!carrier(w)?.possible || (inserted(w) && !!w.element && !newRows(w));
    // Queued work runs after the commit, when the inserted record exists, whenever its save started.
    const misses = (w) => (stage !== 'post-commit' && unborn(save, w.to) ? 'started before the new record is saved (step 7)' : newRows(w) ? 'writes the rows this insert creates, not the checked record' : null);
    const make = (all) => {
      const ws = all.filter((w) => w.kind !== 'unread');
      const unread = all.filter((w) => w.kind === 'unread' && mayBe(w) && !misses(w));
      // The target write that reaches the record decides; the entry misses it only when every target write does.
      const tws = ws.filter((w) => same(w.to, target));
      const tw = tws.find((w) => !misses(w) && !possible(w)) ?? tws.find((w) => !misses(w)) ?? tws[0];
      const miss = tw && misses(tw);
      const e = {
        component: node.id, type: node.type, object: save.object, event: save.event, save: save.n, depth: save.depth,
        stage, step: STEP[stage], at: [...save.at, STEP[stage]], via, writes: ws.map((w) => w.to),
        writesField: !miss && !!tw, confidence: (!miss && tw?.confidence) || null,
        cascades: dml.map((d) => `${d.to.replace(/^CustomObject:/, '')} ${d.op}`), limits: [...new Set([...(node.limits || []), ...unread.map((u) => u.reason)])], ...extra,
        reaches: all.filter((w) => !misses(w)).map((w) => w.to),
      };
      if (miss) e.missesRecord = miss;
      if (unread.length || node.outside) e.unread = true;
      if (node.blindSpot) e.blindSpot = node.blindSpotReason;
      // The field write is guarded, or every DML that carries it to the target's object is (rows built outside, saved inside).
      const own = dml.filter((d) => same(d.to, `CustomObject:${fObj}`));
      const g = e.writesField && (tw.guard ? tw : !held(tw) && own.length && own.every((d) => d.guard) ? own[0] : null);
      if (g) Object.assign(e, { guard: g.guard }, g.once ? { once: g.once } : {});
      if (tw?.afterCallout) e.afterCallout = true;
      if (e.writesField && (extra.async === SCHEDULED || possible(tw))) Object.assign(e, { confidence: 'ambiguous', possible: true });
      if (changeOnly(node.entry, save.event)) e.changeOnly = true;
      e.sort = [STEP[stage], pass, ...(extra.rerunOf ? [STEP[extra.rerunOf]] : []), ...rank];
      return e;
    };
    // Own DMLs cascade in body order. A write lands at the first DML at or after it on its object, else where it is.
    // ponytail: the methods one call reaches are one text, so a write in one after a DML in another reads as late.
    dml = [...dml].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    const carrier = (w) => (held(w) ? undefined : w.element ? dml.find((d) => d.element === w.element) : dml.find((d) => d.at >= w.at && same(d.to, `CustomObject:${objOf(w.to)}`)));
    const lands = (w) => carrier(w)?.at ?? w.at;
    const after = (w) => (split ? dml.filter((d) => d.at < lands(w)).at(-1) : undefined);
    const late = Map.groupBy(writes.filter(after), after);
    const resumed = new Map([...late].map(([d, ws]) => [d, { ...make(ws), cascades: [], resumedAfter: `${d.to.replace(/^CustomObject:/, '')} ${d.op}` }]));
    const again = (keep) => entry(save, node, stage, rank, { writes: writes.filter(keep), dml: dml.filter(keep), via, pass, extra, split });
    return { e: make(writes.filter((w) => !after(w))), writes, dml, resumed, again };
  }

  // Trigger entries for one timing (before or after) of an operation, with the classes it calls.
  function triggerEntries(save, timing, op, stage, pass, extra = {}) {
    const items = [];
    for (const t of graph.nodes.filter((n) => n.type === 'ApexTrigger' && same(n.object, save.object) && n.ops.includes(`${timing} ${op}`))) {
      const on = (e) => !e.ops || e.ops.includes(`${timing} ${op}`);
      items.push(entry(save, t, stage, [0], { writes: written(t.id).filter(on), dml: out(t.id, 'dml').filter(on), pass, extra: { ...extra, trigger: t.id } }));
      // Calls to one class in one trigger pass are one writer, not a tie: one entry per class and timing.
      const groups = new Map();
      const lent = new Map();
      for (const c of [...out(t.id, 'calls'), ...out(t.id, 'async_boundary')].filter(on)) {
        const k = nodes.get(c.to);
        if (!k) continue;
        // A Queueable or Batchable constructor is work queued through a variable (X q = new X(); System.enqueueJob(q);).
        const async = c.async || (!c.method && !c.made && !c.open && k.queueable ? 'async class' : null);
        const grp = (a) => groups.get(`${k.id}|${a}`) ?? groups.set(`${k.id}|${a}`, { k, async: a, in: new Set(), may: new Set() }).get(`${k.id}|${a}`);
        // What the called methods run in the class: surely, or possibly. One that is not found may run any method.
        const into = (g, names, sure = true) => {
          const found = names.filter((n) => k.methods?.[n]);
          for (const n of found) { for (const x of k.methods[n]) g[sure ? 'in' : 'may'].add(x); for (const x of k.may?.[n] ?? []) g.may.add(x); }
          if (!found.length || found.some((n) => k.loose?.includes(n))) for (const x of k.open ?? []) g.may.add(x);
        };
        const queued = async && async !== 'future';
        const ctor = k.id.slice(10).toLowerCase();
        const method = c.method?.toLowerCase();
        // new H.In() and H.In.class run that inner class only.
        const inner = method?.[0] === ':' ? [method] : null;
        const made = inner ? [] : ['', ctor].filter((n) => k.methods?.[n]?.length || k.may?.[n]?.length || (k.methods?.[n] && k.loose.includes(n)));
        const g = grp(async);
        // An item outside every method goes to the call's main group only; it is sure when the trigger makes the object or calls the class.
        // One in a property or an inner class is possible, when no call here reaches it.
        g.main = true;
        g.sure ||= !c.open && !c.possible;
        for (const n of Object.keys(k.methods ?? {})) if (/^[.:]/.test(n)) g.may.add(n);
        if (queued) into(g, inner ?? JOB);
        else if (c.open) { into(g, inner ?? [], false); if (k.queueable) lent.set(k, () => into(grp('async class'), inner ?? JOB, false)); }
        else if (c.made) { if (made.length) into(g, made); }
        else into(g, [method], !c.possible);
        if (queued && made.length) into(grp(null), made);
        const fs = (queued ? [...(inner ?? JOB), ...made] : c.made ? made : [method]).flatMap((n) => k.futures?.[n] ?? []);
        if (fs.length) into(grp('future'), fs, !c.possible);
      }
      // The code that has the object can queue it, when the trigger does not.
      for (const [k, queue] of lent) if (![...groups.values()].some((g) => g.k === k && g.async && g.async !== 'future')) queue();
      for (const { k, async, in: ms, may, main, sure: whole } of groups.values()) {
        // A sync group leaves the @future callees its class's future group holds to that group.
        const later = async === 'future' ? null : groups.get(`${k.id}|future`)?.in;
        const fut = new Set(Object.values(k.futures ?? {}).flat().filter((n) => later?.has(n)));
        const sure = (e) => (e.in ? ms.has(e.in) : whole);
        const mine = (e) => (e.in ? ms.has(e.in) || (may.has(e.in) && !fut.has(e.in)) : !!main);
        const own = (xs) => xs.filter(mine).map((e) => (sure(e) ? e : { ...e, possible: true }));
        const it = entry(save, k, async ? 'post-commit' : stage, [0], { writes: own(written(k.id)), dml: own(out(k.id, 'dml')), via: [t.id], pass, split: !async, extra: { ...extra, trigger: t.id, ...(async ? { async } : {}) } });
        if (async) deferred.push({ ...it, save }); else items.push(it);
      }
    }
    return items;
  }

  // One save: its entries in stage order, each followed by the saves its DML or roll-up starts.
  function run(save, stack) {
    const recursive = same(save.parent, save.object);
    const skip = (stage) => recursive && SKIPPED_ON_RECURSION.has(stage);
    const mine = (n, ev = save.event) => same(n.object, save.object) && (n.events || []).includes(ev);
    const items = [];
    for (const f of graph.nodes.filter((n) => n.type === 'Flow' && mine(n) && !skip(n.stage))) {
      const [writes, dml] = [written(f.id), out(f.id, 'dml')];
      const it = entry(save, f, f.stage, flowRank(f), { writes: writes.filter((x) => x.scheduled !== 'only'), dml: dml.filter((x) => x.scheduled !== 'only') });
      const [w, d] = [writes.filter((x) => x.scheduled), dml.filter((x) => x.scheduled)];
      if (w.length || d.length) it.scheduled = entry(save, { ...f, limits: [] }, 'post-commit', flowRank(f), { writes: w, dml: d, split: false, extra: { async: SCHEDULED } });
      items.push(it);
    }
    for (const timing of ['before', 'after']) items.push(...triggerEntries(save, timing, save.event, `${timing}-triggers`, 1));
    for (const v of graph.nodes.filter((n) => n.type === 'ValidationRule' && mine(n))) {
      items.push(entry(save, v, 'validation-rules', [0, v.id], { writes: [], dml: [], extra: { reads: out(v.id, 'reads').map((r) => r.to), globals: v.globals } }));
    }
    if (!skip('workflow-rules')) {
      let rerun = false;
      for (const w of graph.nodes.filter((n) => n.type === 'WorkflowRule' && mine(n))) {
        const writes = out(w.id, 'writes');
        items.push(entry(save, w, 'workflow-rules', [0, w.id], { writes, dml: [] }));
        rerun ||= writes.some((x) => same(x.to.split('.')[0], `Field:${save.object}`));
      }
      // A same-object field update reruns the before and after update triggers once, in the workflow step.
      for (const timing of rerun ? ['before', 'after'] : []) items.push(...triggerEntries(save, timing, 'update', 'workflow-rules', 2, { rule: 'workflow-field-update-rerun', rerunOf: `${timing}-triggers` }));
    }
    if (!skip('parent-rollup')) {
      // One parent save per parent object: only its last roll-up field in sort order carries the update.
      const rollups = graph.edges.filter((e) => e.kind === 'rollup_summary' && same(e.from, `CustomObject:${save.object}`)).sort((a, b) => cmp([a.to], [b.to]));
      rollups.forEach((r, i) => {
        const parent = objOf(r.to);
        const last = !rollups.slice(i + 1).some((x) => same(objOf(x.to), parent));
        const w = { to: r.to, confidence: 'extracted' };
        items.push(entry(save, { id: r.to, type: 'RollupSummary' }, 'parent-rollup', [0, r.to], { writes: [w], dml: last ? [{ from: r.to, to: `CustomObject:${parent}`, op: 'update' }] : [] }));
      });
    }
    items.sort((a, b) => cmp(a.e.sort, b.e.sort));
    const start = entries.length;
    const cascade = (e, d, cycleOnly) => {
      const key = `${d.from}|${d.to}|${d.op}`;
      const seen = stack.findIndex((s) => s.key === key);
      if (seen >= 0) {
        const path = stack.slice(seen).map((s) => s.from);
        const last = stack[stack.length - 1];
        const c = { entry: path[0], path: [...path, d.from], closingEdge: { from: last.from, to: last.to, op: last.op } };
        cycles.set(JSON.stringify(c), c);
        return;
      }
      if (cycleOnly) return;
      if (saves >= MAX_SAVES) { e.limits = [...e.limits, `cascade to ${d.to} not followed: more than ${MAX_SAVES} saves`]; return; }
      const ev = EVENT[d.op];
      if (ev) run({ object: d.to.replace(/^CustomObject:/, ''), event: ev, parent: save.object, depth: save.depth + 1, at: e.at, n: ++saves, from: e.component, possible: save.possible || d.possible }, [...stack, { key, from: d.from, to: d.to, op: d.op }]);
    };
    for (const item of items) {
      // Statics hold for the transaction: a later entry skips its writes and DML under a flag that an earlier run set. Not for counters.
      const spent = (x) => x.once && ran.has(`${item.e.component}|${x.once}`);
      const skipped = item.dml.filter(spent);
      const set = [...item.writes, ...skipped].find(spent)?.guard;
      const { e, dml, resumed } = set ? item.again((x) => !spent(x)) : item;
      if (set) e.guardSet = { guard: set, rule: ONCE };
      if (record && (e.type === 'Flow' || e.type === 'ValidationRule')) {
        // The state is the root record's; a cascaded save's record is not known, so it reads UNKNOWN.
        const state = save.depth ? undefined : record[Object.keys(record).find((k) => same(k, save.object))];
        const get = getter(state, (f) => [save.object, '?'].some((o) => [f, '?'].some((n) => e.step >= unread.get(`field:${o}.${n}`.toLowerCase()))));
        const n = nodes.get(e.component);
        e.criteria = e.stage === 'process-builder' ? UNKNOWN : e.type === 'Flow' ? flowEntry(n.entry, get, save.event) : formula(n.formula, get);
        // A cascaded rule that is true throws into the parent's DML, whose try/catch the scan does not read.
        if (save.depth && e.type === 'ValidationRule' && e.criteria === true) e.criteria = UNKNOWN;
        if (e.criteria === false) { dropped.push({ component: e.component, object: e.object, event: e.event, save: e.save, reason: 'criteria false' }); continue; }
        // False by the state as given, which a write before it may have changed: the flow may not run, as a change-only one.
        if (e.type === 'Flow' && e.criteria === UNKNOWN && flowEntry(n.entry, getter(state), save.event) === false) stale.add(e);
      }
      if (e.changeOnly) e.criteria = UNKNOWN;
      entries.push(e);
      if (item.scheduled) {
        if ('criteria' in e) item.scheduled.e.criteria = e.criteria;
        deferred.push(item.scheduled);
      }
      // Only a root rule is true here: the DML fails, so nothing after it runs and nothing written before it sticks.
      if (e.type === 'ValidationRule' && e.criteria === true) { blockedBy = e.component; break; }
      for (const w of e.reaches) wrote(w, save);
      // A process may have written any field. It runs after step 7, so from there no criterion is read from the state.
      if (e.stage === 'process-builder') unread.set('field:?.?', STEP.save);
      // A flag is spent from where the block sets it: a DML before that cascades with it unset, so a nested run re-enters.
      const mark = (pos) => { for (const x of [...item.writes, ...item.dml]) if (x.once && !(x.setAt > pos)) ran.add(`${e.component}|${x.once}`); };
      for (const d of skipped) cascade(e, d, true);
      // A DML repeating the one before it (from, object, op) with no write, other DML or newly spent flag between saves
      // nothing new: skip it, but not a sure one after a possible one. ponytail: only a write that lands at this DML re-cascades it.
      const key = (d) => `${d.from}|${d.to}|${d.op}`.toLowerCase();
      let prev = null;
      let spentBefore = ran.size;
      for (const d of dml) {
        mark(d.at);
        const now = ran.size;
        if (!prev || key(prev) !== key(d) || resumed.has(prev) || now > spentBefore || (prev.possible && !d.possible)) cascade(e, d);
        spentBefore = now;
        prev = d;
        const r = resumed.get(d);
        if (r) { entries.push(r); resumedOf.set(r, e); for (const w of r.reaches) wrote(w, save); }
      }
      mark(Infinity);
    }
    // A case-flip tie counts only flows still in the chain after criteria: a dropped flow cannot tie its peers.
    const kept = entries.slice(start).filter((e) => e.save === save.n && e.type === 'Flow' && nodes.get(e.component).order != null);
    const order = (e) => nodes.get(e.component).order;
    for (const e of kept) {
      const peers = kept.filter((p) => p.stage === e.stage && order(p) === order(e));
      if (peers.some((a) => peers.some((b) => caseFlips(a.component, b.component)))) e.sort[e.sort.length - 1] = '';
    }
  }

  run({ object, event, parent: null, depth: 0, at: [], n: 0 }, []);
  // ponytail: async work after the root commit runs in the order it was queued; its own saves are not followed.
  if (!blockedBy) for (const { e } of deferred) entries.push({ ...e, at: [STEP['post-commit']] });

  // Ambiguous: ties in the same save, stage and pass the docs leave unordered.
  const ambiguous = [];
  for (const g of Map.groupBy(entries, (e) => JSON.stringify([e.save, e.sort, e.async ? 'async' : ''])).values()) {
    if (g.length < 2) continue;
    const triggers = new Set(g.map((e) => e.trigger).filter(Boolean));
    const rule = g[0].stage === 'process-builder' ? 'process-builder-unordered' : g.every((e) => e.type === 'Flow') ? (nodes.get(g[0].component).order != null ? 'flows-equal-trigger-order' : 'flows-without-trigger-order') : triggers.size > 1 ? 'multiple-apex-triggers' : 'one-trigger-body-order';
    // The edges do not keep the order of the writes in one trigger: a tie only for two writers, one of which can be unread.
    if (rule === 'one-trigger-body-order' && new Set(g.filter((e) => e.writesField || e.unread).map(head)).size < 2) continue;
    const id = ambiguous.length;
    for (const e of g) e.ambiguous = id;
    ambiguous.push({ id, rule, object: g[0].object, event: g[0].event, stage: g[0].stage, at: g[0].at, members: g.filter((e) => !resumedOf.has(e)).map((e) => e.component), writesField: g.some((e) => e.writesField) });
  }

  // The last writer of the field; an unordered tie or an opaque component after it leaves the component unnamed.
  const index = new Map(entries.map((e, i) => [e, i]));
  const writers = blockedBy ? [] : entries.filter((e) => e.writesField);
  // A scheduled path hides the last writer of the rest when that is another component; it never unnames its own flow.
  const later = writers.filter((e) => e.async === SCHEDULED);
  const known = later.length < writers.length ? writers.filter((e) => e.async !== SCHEDULED) : later;
  const last = known[known.length - 1];
  const opaque = (e) => e.limits.length > 0;
  const blindSpots = entries.filter((e) => (!resumedOf.has(e) || e.unread) && (opaque(e) || e.blindSpot)).map((e) => ({
    component: e.component, at: e.at, stage: e.stage, reasons: [...(e.blindSpot ? [e.blindSpot] : []), ...e.limits],
    afterLastWriter: !!last && opaque(e) && (e.async === SCHEDULED ? e.component !== last.component : index.get(e) > index.get(last) || (e.ambiguous != null && e.ambiguous === last.ambiguous)),
  }));
  // A static once-guard writes in the first run only, and the docs do not say which records it holds: unsure unless the state says one.
  // ponytail: a guard first run in a cascaded save is read as one run. Queued work is in its own transaction, with fresh statics.
  const st = record?.[Object.keys(record).find((k) => same(k, object))];
  const runs = st?.count ?? st?.rows?.length ?? null;
  // A sync writer is unsure under a root guard of its class, unless both are flags (`once`) and the flags differ.
  const roots = runs === 1 ? [] : entries.filter((e) => e.guard && !e.depth && !e.async);
  const unsure = (w) => !w.async && roots.some((r) => r.guard === w.guard && (!r.once || !w.once || r.once === w.once));
  for (const g of new Set(roots.map((e) => e.guard))) {
    const e = entries.find((x) => x.guard === g);
    blindSpots.push({ component: g, at: e.at, stage: e.stage, reasons: ['static guard: which records the first run holds is not in the docs'], afterLastWriter: false });
  }
  let lastWriter = null;
  if (last) {
    // A flow that may not run leaves the writers before it, with their ties, as candidates too, back to one that surely writes.
    const mayNotRun = (e) => e.changeOnly || stale.has(head(e));
    const ties = (e) => (e.ambiguous != null ? writers.filter((w) => w.ambiguous === e.ambiguous) : [e]);
    const from = known.findLastIndex((e) => ties(e).some((w) => !mayNotRun(w) && (e === last || !(w.possible || w.afterCallout || unsure(w)))));
    const tied = [...new Set(known.slice(Math.max(from, 0)).flatMap(ties).map(head))];
    // A writer with a callout on the write's path is itself unsure: if the callout fails it writes nothing. So is a possible one.
    const hiddenBy = [...new Set([...(last.afterCallout || last.possible ? [last.component] : []), ...(unsure(last) ? [last.guard] : []), ...later.filter((e) => e.component !== last.component).map((e) => e.component), ...blindSpots.filter((b) => b.afterLastWriter).map((b) => b.component)])];
    const sure = tied.length === 1 && !mayNotRun(last) && !hiddenBy.length;
    lastWriter = {
      component: sure ? last.component : null, candidates: [...new Set(tied.map((w) => w.component))], stage: last.stage, at: last.at, via: last.via,
      confidence: sure ? last.confidence : 'ambiguous', ...(hiddenBy.length ? { hiddenBy } : {}),
    };
  }
  for (const e of entries) { delete e.sort; delete e.reaches; delete e.unread; }
  // The state applies to the root save only: say which objects of it went unused.
  const ignoredState = record ? Object.keys(record).filter((k) => !same(k, object)) : [];
  return { object, event, field: target, chain: entries, lastWriter, ambiguous, cycles: [...cycles.values()], blindSpots, ...(record ? { dropped, blockedBy, ignoredState } : {}) };
}

module.exports = { chain };
