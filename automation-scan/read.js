'use strict';

// read: a metadata folder (a repo or a source-format retrieve) into graph nodes and edges; no org, node stdlib only.
// Flow, rule, workflow and trigger facts are `extracted`; Apex field writes found by regex are `inferred`.
const fs = require('node:fs');
const path = require('node:path');

const decode = (s) => s && s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
// An XML comment is not live metadata: dropped as a file is read. src/ uses this one too.
const uncomment = (xml) => xml.replace(/<!--[\s\S]*?-->/g, '');
const all = (xml, t) => [...(xml || '').matchAll(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`, 'g'))].map((m) => m[1]);
const one = (xml, t) => decode(all(xml, t)[0]?.trim());
// The first typed value inside an element: <value><stringValue>x</stringValue></value> gives { stringValue: 'x' }.
const valueOf = (xml) => { const m = (all(xml, 'value')[0] || '').match(/<(\w+)>([\s\S]*?)<\/\1>/); return m ? { [m[1]]: decode(m[2]) } : null; };
const none = () => ({ nodes: [], edges: [] });

// --- Flows -----------------------------------------------------------------------------------------------------------
// Workflow rules and Process Builder processes name their trigger type in the same words.
const WF_EVENTS = { onCreateOnly: ['insert'], onCreateOrTriggeringUpdate: ['insert', 'update'], onAllChanges: ['insert', 'update'] };
const FLOW_EVENTS = { Create: ['insert'], Update: ['update'], CreateAndUpdate: ['insert', 'update'], Delete: ['delete'] };
// A Process Builder process: its object and event sit in processMetadataValues; what it does is not read, only that it runs.
function processGraph(name, xml, source) {
  const meta = (n) => Object.values(valueOf(all(xml, 'processMetadataValues').find((m) => one(m, 'name') === n)) ?? {})[0];
  const object = one(all(xml, 'start')[0], 'object') ?? meta('ObjectType');
  if (!object) return none();
  // An event the metadata does not state, or states in an unknown word, reads as both: the process may run.
  const events = WF_EVENTS[meta('TriggerType')] ?? WF_EVENTS.onAllChanges;
  return { nodes: [{ id: `Flow:${name}`, type: 'Flow', object, timing: 'after', stage: 'process-builder', events, order: null, source, confidence: 'extracted', limits: ['process: not read'] }], edges: [] };
}
const refs = (x) => all(x, 'targetReference').map((r) => r.trim());
// A function from element names to every element their connectors reach, themselves included.
function reachIn(xml) {
  const kids = (x) => [...x.matchAll(/<(\w+)>([\s\S]*?)<\/\1>/g)];
  const next = new Map(kids(xml.replace(/^[\s\S]*?<Flow\b[^>]*>/, '')).map(([, , body]) => [kids(body).find(([, t]) => t === 'name')?.[2].trim(), refs(body)]));
  return (from) => { const seen = new Set(from); for (const n of seen) for (const r of next.get(n) ?? []) seen.add(r); return seen; };
}
// The elements a scheduled path of the start reaches: 'only' that path, or 'also' the immediate one. Any other element, one
// that no path reaches included, runs in the save.
function scheduledElements(reach, start) {
  const now = reach(refs(start.replace(/<scheduledPaths>[\s\S]*?<\/scheduledPaths>/g, '')));
  return new Map([...reach(all(start, 'scheduledPaths').flatMap(refs))].map((n) => [n, now.has(n) ? 'also' : 'only']));
}
// A record-triggered flow's start, entry conditions (raw, for criteria.js) and field writes. Draft and obsolete flows never run.
function flowGraph(name, xml, source) {
  if (one(xml, 'status') === 'Active' && one(xml, 'processType') === 'Workflow') return processGraph(name, xml, source);
  const start = all(xml, 'start')[0] || '';
  const object = one(start, 'object');
  const trigger = one(start, 'triggerType') || '';
  if (one(xml, 'status') !== 'Active' || !object || !/^Record(Before|After)(Save|Delete)$/.test(trigger)) return none();
  const id = `Flow:${name}`;
  const before = trigger.startsWith('RecordBefore');
  // triggerOrder is a child of the Flow root, not of <start>.
  const order = one(xml, 'triggerOrder');
  const node = {
    id, type: 'Flow', object, timing: before ? 'before' : 'after', stage: before ? 'before-save-flows' : 'after-save-flows',
    events: trigger.endsWith('Delete') ? ['delete'] : FLOW_EVENTS[one(start, 'recordTriggerType')] || [],
    order: order ? Number(order) : null,
    entry: {
      logic: one(start, 'filterLogic') ?? null,
      filters: all(start, 'filters').map((f) => ({ field: one(f, 'field'), operator: one(f, 'operator'), value: valueOf(f) })),
      formula: one(start, 'filterFormula') ?? null,
      onChangeOnly: one(start, 'doesRequireRecordChangedToMeetCriteria') === 'true',
    },
    source, confidence: 'extracted', limits: [],
  };
  const edges = [];
  const reach = reachIn(xml);
  const later = scheduledElements(reach, start);
  const onPath = (element) => (later.has(element) ? { scheduled: later.get(element) } : {});
  const write = (obj, field, element, via, extra = {}) => edges.push({ from: id, to: `Field:${obj}.${field}`, kind: 'writes', confidence: 'extracted', element, via, ...extra, ...onPath(element) });
  // An element that is not read may write any field.
  const unread = (element, reason) => edges.push({ from: id, to: 'Field:?.?', kind: 'unread', obj: null, field: null, reason, confidence: 'extracted', element, ...onPath(element) });
  // After the save an assignment to $Record is in memory only, until a later element on its path updates $Record. The docs do
  // not say if an update that sets its own fields saves the assigned ones too, so with no other kind the write is possible.
  const updates = new Map(all(xml, 'recordUpdates').filter((u) => one(u, 'inputReference') === '$Record').map((u) => [one(u, 'name'), !/<inputAssignments>/.test(u)]));
  for (const a of all(xml, 'assignments')) {
    const whole = before ? [true] : [...reach([one(a, 'name')])].filter((n) => updates.has(n)).map((n) => updates.get(n));
    if (!whole.length) continue;
    for (const item of all(a, 'assignmentItems')) {
      const m = (one(item, 'assignToReference') || '').match(/^\$Record\.(\w+)$/);
      if (m) write(object, m[1], one(a, 'name'), 'record', whole.includes(true) ? {} : { possible: true });
    }
  }
  for (const [tag, op] of [['recordUpdates', 'update'], ['recordCreates', 'insert'], ['recordDeletes', 'delete']]) {
    for (const u of all(xml, tag)) {
      const el = one(u, 'name');
      const ref = one(u, 'inputReference');
      const target = ref === '$Record' ? object : one(u, 'object');
      if (!target) { unread(el, `${el}: ${op} on ${ref ?? 'a variable'} the reader cannot type`); continue; }
      // A before-save flow's update of $Record is the in-memory fast field update, not a DML.
      const inMemory = before && ref === '$Record';
      if (!inMemory) edges.push({ from: id, to: `CustomObject:${target}`, kind: 'dml', op, confidence: 'extracted', element: el, ...onPath(el) });
      // A DML on $Record saves the triggering rows; filters or another reference may reach other records.
      for (const ia of all(u, 'inputAssignments')) write(target, one(ia, 'field'), el, inMemory ? 'record' : 'dml', ref === '$Record' ? { triggerRows: true } : {});
    }
  }
  if (/<scheduledPaths>/.test(start)) node.limits.push('scheduled path: runs later, in its own transaction');
  for (const c of all(xml, 'actionCalls')) {
    const reason = `action ${one(c, 'actionType')} ${one(c, 'actionName')}: not read`;
    // A message writes no field of the record, on a scheduled path either.
    if (/^(?:email(?:Alert|Simple)|customNotificationAction|chatterPost)$/.test(one(c, 'actionType'))) node.limits.push(reason);
    else unread(one(c, 'name'), reason);
  }
  for (const s of all(xml, 'subflows')) unread(one(s, 'name'), `subflow ${one(s, 'flowName')}: not read`);
  return { nodes: [node], edges };
}

// --- Validation rules, roll-ups, workflow ----------------------------------------------------------------------------
// Names a formula reads: no function names (followed by a paren), no literals, globals ($Permission, $User) kept apart.
const WORDS = /^(?:true|false|null)$/i;
function formulaReads(formula) {
  const f = (formula || '').replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const fields = new Set();
  const globals = new Set();
  for (const m of f.matchAll(/(?<![\w.$])(\$?[A-Za-z_][\w.]*)(?![\w.]|\s*\()/g)) {
    if (m[1].startsWith('$')) globals.add(m[1]);
    else if (!WORDS.test(m[1])) fields.add(m[1]);
  }
  return { fields: [...fields].sort(), globals: [...globals].sort() };
}

function ruleGraph(obj, name, xml, source) {
  if (one(xml, 'active') !== 'true') return none();
  const id = `ValidationRule:${obj}.${name}`;
  const formula = one(xml, 'errorConditionFormula') || '';
  const { fields, globals } = formulaReads(formula);
  const node = { id, type: 'ValidationRule', object: obj, stage: 'validation-rules', events: ['insert', 'update'], formula, globals, source, confidence: 'extracted' };
  return { nodes: [node], edges: fields.map((f) => ({ from: id, to: `Field:${obj}.${f}`, kind: 'reads', confidence: 'extracted' })) };
}

// A roll-up summary field: any save of the child object re-saves the parent (stages 16 and 17).
function fieldGraph(obj, name, xml) {
  if (one(xml, 'type') !== 'Summary') return none();
  const child = (one(xml, 'summaryForeignKey') || '').split('.')[0];
  if (!child) return none();
  return { nodes: [], edges: [{ from: `CustomObject:${child}`, to: `Field:${obj}.${name}`, kind: 'rollup_summary', confidence: 'extracted', operation: one(xml, 'summaryOperation'), summarized: one(xml, 'summarizedField') ?? null }] };
}

function workflowGraph(obj, xml, source) {
  const updates = new Map(all(xml, 'fieldUpdates').map((u) => [one(u, 'fullName'), u]));
  const out = none();
  for (const raw of all(xml, 'rules')) {
    if (one(raw, 'active') !== 'true') continue;
    const timed = all(raw, 'workflowTimeTriggers').length;
    const rule = raw.replace(/<workflowTimeTriggers>[\s\S]*?<\/workflowTimeTriggers>/g, '');
    const id = `WorkflowRule:${obj}.${one(rule, 'fullName')}`;
    const node = {
      id, type: 'WorkflowRule', object: obj, stage: 'workflow-rules', events: WF_EVENTS[one(rule, 'triggerType')] || [],
      criteria: { formula: one(rule, 'formula') ?? null, logic: one(rule, 'booleanFilter') ?? null, items: all(rule, 'criteriaItems').map((c) => ({ field: one(c, 'field'), operation: one(c, 'operation'), value: one(c, 'value') ?? null })) },
      source, confidence: 'extracted', limits: timed ? ['time-dependent actions: run later, not read'] : [],
    };
    out.nodes.push(node);
    for (const a of all(rule, 'actions')) {
      if (one(a, 'type') !== 'FieldUpdate') continue;
      const u = updates.get(one(a, 'name'));
      if (!u) node.limits.push(`field update ${one(a, 'name')}: not in this file`);
      else if (one(u, 'targetObject')) node.limits.push(`field update ${one(a, 'name')}: cross-object through ${one(u, 'targetObject')}, not read`);
      else out.edges.push({ from: id, to: `Field:${obj}.${one(u, 'field')}`, kind: 'writes', confidence: 'extracted', fieldUpdate: one(a, 'name'), reevaluate: one(u, 'reevaluateOnChange') === 'true' });
    }
  }
  return out;
}

// --- Apex --------------------------------------------------------------------------------------------------------------
// from src/cascade.js: stripCode, SKIP, DML (now keeps the verb), outerFrom, inner, PRIMITIVE and the declaration scan.
// The field name of a put('Field__c', x) stays: it is the one string that names a write.
const stripCode = (src) => src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|(\.\s*put\s*\(\s*'\w+')|'(?:\\.|[^'\\\n])*'/gi, (m, put) => put ?? (m[0] === "'" ? "''" : ' '));
const SKIP = new Set(['insert', 'update', 'upsert', 'delete', 'undelete', 'merge', 'return', 'new', 'else', 'throw', 'case', 'when', 'in', 'is']);
const DML = /\b(?<!\bFOR\s+)(insert|update(?!\s+(?:tracking|viewstat)\s*[\],])|upsert|delete|undelete|merge)\s+([^;]+);|\bDatabase\s*\.\s*(insert|update|upsert|delete|undelete|merge)(?:Async|Immediate)?\s*\(\s*([^;]+)/gi;
const outerFrom = (q) => { let s = q; for (let p; p !== s;) { p = s; s = s.replace(/\([^()]*\)/g, ' '); } return (s.match(/\bFROM\s+(\w+)/i) || [])[1]; };
const inner = (t) => (t.match(/[\w.]+/g) || []).pop();
const PRIMITIVE = /^(?:string|id|integer|long|decimal|double|boolean|date|datetime|time|blob|void|exception|object|sobject|http\w*)$/i;
const CALLOUT = /\bnew\s+Http\s*\(|\bHttpRequest\b|@future\s*\(\s*callout\s*=\s*true\s*\)|\bDatabase\s*\.\s*AllowsCallouts\b/i;

// Apex's own classes and namespaces: a call to one writes no field the scan must know of. Flow and Approval are not here,
// since a flow or an approval action can write. ponytail: a list; a name it lacks reads as a class outside the project.
const STANDARD = new Set(`system database schema trigger math string integer long decimal double boolean date datetime time blob id object sobject
  json jsonparser jsongenerator limits userinfo test type url pattern matcher crypto encodingutil label apexpages pagereference selectoption messaging
  eventbus featuremanagement assert search site network cache connectapi auth security sobjectaccessdecision accesslevel uuid http httprequest
  httpresponse httpcalloutmock dom xmlstreamreader xmlstreamwriter aggregateresult savepoint iterator iterable list set map exception callable
  comparable comparator collator formula metadata reports dataweave compression canvas request quiddity orglimits orglimit domain domainparser
  domaincreator timezone address location version installhandler stubprovider finalizer finalizercontext queueable queueablecontext batchable
  batchablecontext schedulable schedulablecontext asyncoptions asyncinfo businesshours continuation restcontext restrequest restresponse cookie
  queueableduplicatesignature describesobjectresult describefieldresult picklistentry recordtypeinfo childrelationship sobjectfield
  formulaeval quickaction kbmanagement territorymgmt userprovisioning answers ideas process support invocable abstract virtual
  logginglevel roundingmode displaytype soaptype triggeroperation statuscode jsontoken xmltag accesstype applicationreadwritemode sobjecttype fieldset
  fieldsetmember sobjectdescribeoptions fielddescribeoptions filteredlookupinfo describetabresult describetabsetresult describecolorresult
  describeiconresult datacategory cases emailmessages flexqueue resetpasswordresult sandboxcontext sandboxpostcopy installcontext uninstallcontext
  uninstallhandler staticresourcecalloutmock multistaticresourcecalloutmock webservicemock page component datacloud datasource applauncher isvpartners
  lxscheduler sfc slack txnsecurity visualeditor wave`.split(/\s+/));
// Words that stand before a name with no type meant: x instanceof Handler, and SELECT Id, inside a query.
const NOT_TYPES = /^(?:instanceof|select|from|where|and|or|not|like|by|as|asc|desc|nulls|limit|having|with|using|scope|typeof|then|end)$/i;
// Methods of a record, a collection or a value: on a name the class does not declare (an inherited field), no class is called.
const DATA_METHODS = new Set(`get put add addall addfield adderror clear clone deepclone contains containskey containsall equals equalsignorecase hashcode
  haserrors geterrors getsobject getsobjects putsobject getsobjecttype getdescribe getpopulatedfieldsasmap getoptions setoptions getclonesourceid isclone
  isset recalculateformulas getinstance getorgdefaults getvalues getall size isempty iterator keyset values remove removeall retainall sort indexof
  startswith endswith split replace replaceall trim tolowercase touppercase substring length left right format join name ordinal intvalue longvalue
  setscale round abs adddays addmonths addyears addhours addminutes daysbetween monthsbetween date datevalue time gettime year month day tostring
  getmessage gettypename hasnext next`.split(/\s+/));
const isColl = (t) => /^(?:list|set|map)\s*</i.test(t) || t.endsWith('[]');
// What one element of a collection type is: List<A__c>, A__c[] and Map<Id, A__c> give A__c; null for another type.
const elementOf = (t) => (t?.endsWith('[]') ? t.slice(0, -2) : t?.match(/^(?:list|set)\s*<([\s\S]*)>$/i)?.[1] ?? t?.match(/^map\s*<[^,]*,([\s\S]*)>$/i)?.[1])?.trim() ?? null;
// The expression before the "." at dot, as its parts from the left: m.get(k)[0] is [{ name: 'm' }, { name: 'get', subs: ['(k', '['...] }].
function receiverAt(code, dot) {
  const parts = [];
  let i = dot - 1;
  const space = () => { while (i >= 0 && /\s/.test(code[i])) i--; };
  for (;;) {
    const subs = [];
    for (space(); code[i] === ']' || code[i] === ')'; space()) {
      const end = i;
      for (let d = 0; i >= 0; i--) { if (code[i] === ']' || code[i] === ')') d++; else if ((code[i] === '[' || code[i] === '(') && --d === 0) break; }
      subs.unshift(code.slice(Math.max(i, 0), end));
      i--;
    }
    const end = i + 1;
    while (i >= 0 && /\w/.test(code[i])) i--;
    parts.unshift({ name: code.slice(i + 1, end), subs });
    const at = i + 1;
    space();
    if (code[i] !== '.' || !parts[0].name) return { parts, at };
    i--;
    if (code[i] === '?') i--;
  }
}

// The argument text of the call whose "(" is at open, up to its matching ")".
const argsAt = (code, open) => { let d = 0; for (let i = open; i < code.length; i++) { if (code[i] === '(') d++; else if (code[i] === ')' && --d === 0) return code.slice(open + 1, i); } return ''; };
// The text just before the unmatched "(" that encloses at, and which top-level argument at is in; ['', 0] when the statement starts first.
const enclosingCall = (code, at) => { let d = 0; let arg = 0; for (let i = at - 1; i >= 0; i--) { const c = code[i]; if (')]'.includes(c)) d++; else if ('(['.includes(c) && d-- === 0) return [code.slice(Math.max(0, i - 60), i), arg]; else if (!d && c === ',') arg++; else if (!d && ';{}'.includes(c)) return ['', 0]; } return ['', 0]; };
// 'queueable' or 'scheduled' when at is the job argument: the first of enqueueJob, executeBatch and scheduleBatch, the third of schedule.
const jobAt = (code, at) => { const [callee, arg] = enclosingCall(code, at); return arg === 0 && /\b(?:System\s*\.\s*enqueueJob|Database\s*\.\s*executeBatch)\s*$/i.test(callee) ? 'queueable' : arg === 2 && /\bSystem\s*\.\s*schedule\s*$/i.test(callee) || arg === 0 && /\bSystem\s*\.\s*scheduleBatch\s*$/i.test(callee) ? 'scheduled' : null; };
// Whether code gives another class what stands at [at, end): an argument itself, or a variable set to it that is one.
// Apex's own classes run no handler method. ponytail: one in a { list } or set in a field is not seen.
const argument = (code, at, end) => { const callee = enclosingCall(code, at)[0].match(/(?:(\w+)\s*\.\s*)?(\w+)\s*$/); return !!callee && /^\s*[,)]/.test(code.slice(end)) && !NOT_CALLS.has(callee[2].toLowerCase()) && !STANDARD.has(callee[1]?.toLowerCase()); };
const handedOver = (code, at, end) => {
  const v = code.slice(0, at).match(/(\w+)\s*=\s*(?:\(\s*[\w.]+\s*\)\s*)?$/)?.[1];
  return argument(code, at, end) || (!!v && [...code.slice(end).matchAll(new RegExp(`(?<![\\w.])${v}\\b`, 'gi'))].some((u) => argument(code, end + u.index, end + u.index + v.length)));
};
const JOB = ['execute', 'start', 'finish'];
// What code does with its objects of the class name: { calls: [{ method, at, from, over, typed }], open: [{ at, from }], jobs: [at] }.
// open: where an object goes to code that is not read here, so any of its methods may run. from: where the object comes from;
// over: the other values its variable gets before the call; typed: only the declared type says what the object is.
// returns: a method name to 'self' (it gives an object of the class), 'maybe' or undefined. self: code is the class itself, and
// these methods of it give one. start: where the method around a place starts, or undefined outside every method.
// returns takes a static field too, as '.inst'. ponytail: a variable is followed in the block that declares it, not by path.
function usesOf(code, name, returns, self = null, start = () => 0) {
  const calls = [];
  const open = [];
  const jobs = [];
  const seen = new Set();
  const look = (re, i) => { re.lastIndex = i; return re.exec(code); };
  const endOf = (paren) => paren + argsAt(code, paren).length + 2;
  // The block that declares v above at, from the declaration on; the whole text for a field of the class.
  const scopeOf = (v, at) => {
    const top = start(at) ?? at;
    for (const m of [...code.slice(top, at + 1).matchAll(new RegExp(`(?<![\\w.])([\\w.]+)(?:\\s*<[^;(){}]*>|\\[\\])?\\s+${v}\\s*(?=[=;,):])`, 'gi'))].reverse()) {
      if (SKIP.has(m[1].toLowerCase())) continue;
      let i = top + m.index;
      // A parameter and a for (H h : all) variable end with the block after the ")".
      for (let d = 0, p = 0; i < code.length; i++) {
        if (code[i] === '(') p++;
        else if (code[i] === ')' && !d && p-- === 0) { const b = look(/\s*\{/y, i + 1); i = b ? closeOf(code, i + b[0].length) : code.indexOf(';', i); break; }
        else if (code[i] === '{') d++;
        else if (code[i] === '}' && d-- === 0) break;
      }
      if (i >= at) return [top + m.index, i];
    }
    return [0, code.length];
  };
  const track = (v, o, at = o.from) => {
    const [a, b] = scopeOf(v, at);
    const key = `${v}|${o.from}|${a}`.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const text = code.slice(a, b);
    const sets = [...text.matchAll(new RegExp(`(?<![\\w.])(?:this\\s*\\.\\s*)?${v}\\s*=(?!=)`, 'gi'))].map((m) => ({ at: a + m.index, end: a + m.index + m[0].length }));
    // A variable of a typed kind that only ever holds a new object is followed from that object.
    if (o.typed && sets.some((x) => look(/\s*(?:\([^()]*\)\s*)?new\b/iy, x.end)) && sets.every((x) => look(/\s*(?:null\s*;|(?:\([^()]*\)\s*)?new\b)/iy, x.end))) return;
    const over = o.typed ? [] : sets.filter((x) => x.at > o.from && !look(/\s*null\s*;/iy, x.end)).map((x) => x.at);
    for (const m of text.matchAll(new RegExp(`(?<![\\w.]|\\bnew\\s+)(?:this\\s*\\.\\s*)?${v}\\b(?!\\s*(?:=(?!=)|\\(|>)|\\s+(?!instanceof\\b)\\w)`, 'gi'))) {
      const before = code.slice(Math.max(0, a + m.index - 40), a + m.index);
      const next = a + m.index + m[0].length;
      // Its declaration, and the class name itself: List<H>, (H) x.
      if (/<\s*$/.test(before) || (/[\w>\]]\s+$/.test(before) && !/\b(?:return|else|in|on|insert|update|when|case|throw)\s+$/i.test(before)) || (/(?<!\w\s*)\(\s*$/.test(before) && look(/\s*\)\s*[\w(['"]/y, next))) continue;
      follow(a + m.index, next, { ...o, over: over.filter((x) => x < a + m.index) });
    }
  };
  // The object is the value of the code at [at, end).
  function follow(at, end, o) {
    for (;;) {
      const m = look(/\s*\??\s*\.\s*(\w+)\s*(\()?/y, end);
      if (m && !m[2]) { calls.push({ ...o, method: `.${m[1].toLowerCase()}`, at }); return; }
      if (m) {
        const method = m[1].toLowerCase();
        calls.push({ ...o, method, at });
        end = endOf(end + m[0].length - 1);
        const r = returns(method);
        if (r === 'maybe' && !look(/\s*;/y, end)) open.push({ ...o, at });
        if (r !== 'self') return;
        continue;
      }
      const head = code.slice(Math.max(0, at - 200), at);
      // (Base) new H() is a cast; if (x) new H(); reads the same, and is a statement too.
      const cast = head.match(/\w*\s*\(\s*[\w.]+(?:\s*<[^()]*>)?\s*\)\s*$/);
      if (cast) { at -= cast[0].length; continue; }
      if (/(?<!\w\s*)\(\s*$/.test(head) && look(/\s*\)/y, end)) { at = at - head.length + head.lastIndexOf('('); end += look(/\s*\)/y, end)[0].length; continue; }
      if (/(?:[=!]=|\+|\breturn)\s*$/i.test(head) || look(/\s*(?:[=!]=|\+|instanceof\b)/iy, end)) return;
      const set = head.match(/(?<!\w|\.\s*)(?:this\s*\.\s*)?(\w+)\s*=\s*$/i);
      if (set) { track(set[1], { ...o, from: at }); return; }
      if (jobAt(code, at)) { jobs.push(at); return; }
      if (/[(,]\s*$/.test(head) && STANDARD.has(enclosingCall(code, at)[0].match(/(\w+)\s*\.\s*\w+\s*$/)?.[1].toLowerCase())) return;
      if (look(/\s*;/y, end) && /(?:^|[;{})]|\belse)\s*$/i.test(head)) return;
      open.push({ ...o, at });
      return;
    }
  }
  for (const m of code.matchAll(new RegExp(`\\bnew\\s+${name}\\s*\\(`, 'gi'))) follow(m.index, endOf(m.index + m[0].length - 1), { from: m.index });
  // H.make().go(), H.inst.go(), and in the class itself make().go() and this.
  for (const m of code.matchAll(new RegExp(`(?<![\\w.])${name}\\s*\\.\\s*(\\w+)\\s*(?:\\(|(?=\\??\\s*\\.))${self ? '|(?<![\\w.])this\\b(?!\\s*[.(])' : ''}${self?.length ? `|(?<![\\w.]|\\bnew\\s+)(?:this\\s*\\.\\s*)?(${self.join('|')})\\s*\\(` : ''}`, 'gi'))) {
    const called = m[1] ?? m[2];
    // A method's own header is no call of it.
    if (m[2] && /[\w>\]]\s+$/.test(code.slice(Math.max(0, m.index - 40), m.index)) && !/\b(?:return|else)\s+$/i.test(code.slice(Math.max(0, m.index - 40), m.index))) continue;
    const call = m[0].endsWith('(');
    const r = called ? returns(`${call ? '' : '.'}${called.toLowerCase()}`) : 'self';
    const end = call ? endOf(m.index + m[0].length - 1) : m.index + m[0].length;
    if (r === 'self') follow(m.index, end, { from: m.index });
    else if (r === 'maybe' && !look(/\s*;/y, end)) open.push({ at: m.index, from: m.index });
  }
  // A variable, and a cast, of the class's type: H h = (H) all[0]; h.go(); and ((H) all[0]).go().
  for (const m of code.matchAll(new RegExp(`(?<![\\w.])${name}\\s+(\\w+)\\s*[=;,):{]|(?<!\\w\\s*)\\((?=\\s*\\(\\s*${name}\\s*\\)\\s*[\\w(])`, 'gi'))) {
    if (m[1]) track(m[1], { from: m.index, typed: true }, m.index + m[0].length - 1);
    else follow(m.index, endOf(m.index), { from: m.index, typed: true });
  }
  return { calls, open, jobs };
}
// A callout on the path to at: an Http call earlier in its method (a trigger body is one method), in a method of this class
// it calls first, or before a call to it; a write in an @future(callout=true) method, or in an AllowsCallouts job's
// execute, start or finish closure. An @future callee runs later. ponytail: one class only, inner classes read as methods.
const HTTP = /\bnew\s+Http\s*\(|\bHttpRequest\b/i;
const NOT_CALLS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'new']);
const closeOf = (code, open) => { let end = open; for (let k = 0; end < code.length; end++) if (code[end] === '{') k++; else if (code[end] === '}' && --k === 0) break; return end; };
// Binary search: the first index of xs (ascending by key) whose key is at or after v.
const atOrAfter = (xs, v, key = (x) => x.open) => { let lo = 0; for (let hi = xs.length; lo < hi;) { const mid = (lo + hi) >> 1; if (key(xs[mid]) < v) lo = mid + 1; else hi = mid; } return lo; };
// The block of xs (disjoint, ascending by open) that holds at, if any.
const holder = (xs, at) => { const x = xs[atOrAfter(xs, at) - 1]; return x && at < x.close ? x : undefined; };
// Built once per body: { block(at): [open, close] of at's method block, before(at) }, the blocks at depth 0 and 1 from one pass.
function callouts(code, own, ms) {
  const blocks = [[], []];
  const stack = [];
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '{') { if (stack.length < 2) blocks[stack.length].push([i, code.length]); stack.push(i); }
    else if (code[i] === '}' && stack.length) { stack.pop(); if (stack.length < 2) blocks[stack.length].at(-1)[1] = i; }
  }
  const depth = own ? 1 : 0;
  const block = (at, d = depth) => { const bs = blocks[d]; let lo = 0; let hi = bs.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (bs[mid][0] < at) lo = mid + 1; else hi = mid; } const b = bs[lo - 1]; return b && b[1] >= at ? b : null; };
  const http = new Set(own ? ms.ranges.filter((r) => HTTP.test(code.slice(r.open, r.close))).map((r) => r.name) : []);
  const allows = !!own && /\bAllowsCallouts\b/i.test(code.slice(0, blocks[0][0]?.[0] ?? 0));
  const all = own ? ms.ranges.filter((r) => !r.future).map((r) => r.name) : [];
  const runs = (n) => (ms.loose.includes(n) ? all : [...ms.reach[n], ...ms.may[n]]);
  const job = new Set(JOB.filter((n) => n in (ms?.reach ?? {})).flatMap(runs));
  const callers = new Map();
  // Every own-class call site by lower-case name, from one pass.
  const sites = new Map();
  if (own) for (const m of code.matchAll(/(?<![\w.])(?:(\w+)\s*\.\s*)?(\w+)\s*\(/g)) if (!m[1] || ['this', own.toLowerCase()].includes(m[1].toLowerCase())) (sites.get(m[2].toLowerCase()) ?? sites.set(m[2].toLowerCase(), []).get(m[2].toLowerCase())).push(m.index);
  const before = (at) => {
    const o = block(at)?.[0] ?? 0;
    const run = code.slice(o, at);
    if (HTTP.test(run)) return true;
    if (!own) return false;
    const header = code.slice(Math.max(code.lastIndexOf('}', o - 1), code.lastIndexOf(';', o - 1), code.lastIndexOf('{', o - 1)) + 1, o);
    const name = (header.match(/(\w+)\s*\([^()]*\)\s*$/) || [])[1];
    // AllowsCallouts lets only the job's closure call out; a sync method a trigger calls cannot.
    if (allows && (!name || !ms.ranges.some((r) => r.open === o) || job.has(name.toLowerCase()))) return true;
    if (/@future\s*\(\s*callout\s*=\s*true\s*\)/i.test(header)) return true;
    // What a sync callee runs (methodsOf), or every sync method when it is loose: an Http call in it is before this write.
    for (const m of run.matchAll(/(?<![\w.])(?:(\w+)\s*\.\s*)?(\w+)\s*\(/g)) {
      const n = m[2].toLowerCase();
      if ((m[1] && !['this', own.toLowerCase()].includes(m[1].toLowerCase())) || !(n in ms.reach) || ms.fut.has(n)) continue;
      if (runs(n).some((x) => http.has(x))) return true;
    }
    // The method's callers in this class: a callout before the call is before this write too (once per method).
    if (!name) return false;
    if (!callers.has(o)) { callers.set(o, false); callers.set(o, (sites.get(name.toLowerCase()) ?? []).some((c) => (c < o - header.length || c > o) && before(c))); }
    return callers.get(o);
  };
  return { block, before };
}
const topLevel = (s) => { const parts = []; let d = 0; let from = 0; for (let i = 0; i < s.length; i++) { if ('([{'.includes(s[i])) d++; else if (')]}'.includes(s[i])) d--; else if (s[i] === ',' && !d) { parts.push(s.slice(from, i)); from = i + 1; } } return [...parts, s.slice(from)]; };

// Static once-guards of one body; guards(...)(at): an `if` (or an earlier `if (...) return;`) over at reading a static
// Boolean or number this code also sets (a flag or a counter); { id: 'ApexClass:<C>', once: 'ApexClass:<C>.<flag>' for a
// Boolean flag } or null. A keyed Set<Id> guard is not one. own: the class the code is.
// One pass builds the if-stack (a frame per `{`); each class is stripped and its static declarations read once; each name and scope is looked up once per body.
// ponytail: an `else` of a guard and a return inside braces are not read as guarded.
const SCALAR = '(?:Boolean|Integer|Long|Decimal|Double)';
const codeOf = (c) => (c.code ??= stripCode(c.src));
// A class's static scalar declarations by lower-case name, the first of each: [, type, declared name].
const declsOf = (c) => (c.decls ??= [...codeOf(c).matchAll(new RegExp(`\\bstatic\\s+(${SCALAR})\\s+(\\w+)`, 'gi'))].reduce((m, d) => (m.has(d[2].toLowerCase()) ? m : m.set(d[2].toLowerCase(), d)), new Map()));
function guards(code, classes, own) {
  const refs = new Map();
  const scopes = new Map();
  const lookup = (q, n) => {
    const k = classes.get((q ?? own ?? '').toLowerCase());
    // A plain name can be a static of a base class.
    const c = k && !q ? [k, ...basesOf(k, classes)].find((x) => declsOf(x).has(n.toLowerCase())) : k;
    if (!c) return null;
    const decl = declsOf(c).get(n.toLowerCase());
    if (!decl) return null;
    const name = `${q ? `${q}\\s*\\.\\s*` : '(?<![\\w.])'}${n}\\b`;
    return new RegExp(`(?<!\\b${SCALAR}\\s+)${name}\\s*(?:[-+*/]?=(?!=)|\\+\\+|--)|(?:\\+\\+|--)\\s*${name}`, 'i').test(code) ? { id: `ApexClass:${c.name}`, name, once: /^boolean$/i.test(decl[1]) && `ApexClass:${c.name}.${decl[2]}` } : null;
  };
  // Whether cond negates the flag (`!(F)`, `F == false`, `true != F`); null when it compares F with a non-literal.
  const negates = (cond, name) => {
    let c = cond;
    for (let p; p !== c;) { p = c; c = c.replace(new RegExp(`\\(\\s*(${name})\\s*\\)`, 'gi'), '$1'); }
    if (new RegExp(`!\\s*${name}|${name}\\s*(?:==\\s*false|!=\\s*true)\\b|\\b(?:false\\s*==|true\\s*!=)\\s*${name}`, 'i').test(c)) return true;
    return new RegExp(`${name}\\s*[!=]=(?!\\s*(?:true|false)\\b)|(?<!\\b(?:true|false)\\s*)[!=]=\\s*${name}|!\\s*\\([^()]*${name}`, 'i').test(c) ? null : false;
  };
  // closes: the flag value that shuts the guarded code out; `if (!F) {` and `if (F) return;` close on true; null: unread polarity.
  const ref = (cond, from, ret = false) => {
    for (const m of cond.matchAll(/(?<![\w.])(?:(\w+)\s*\.\s*)?(\w+)\b(?!\s*[.(])/g)) {
      const key = `${m[1] ?? ''}.${m[2]}`;
      if (!refs.has(key)) refs.set(key, lookup(m[1], m[2]));
      const hit = refs.get(key);
      if (hit) { const neg = negates(cond, hit.name); return { ...hit, from, closes: neg === null ? null : String(neg !== ret) }; }
    }
    return null;
  };
  // pos[i]: a `{`, `}` or `;`; frames[i]: the innermost frame after it ({ g, up, open }), so the stack at `at` is a lookup.
  const root = { g: null, up: null, open: -1 };
  const pos = [];
  const frames = [];
  const close = new Map();
  let top = root;
  let head = 0;
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '{') { const h = code.slice(head, i).trim().match(/^if\s*\(([\s\S]*)\)$/); top = { g: h ? ref(h[1], i) : null, up: top, open: i }; }
    else if (code[i] === '}') { if (top) { close.set(top.open, i); top = top.up; } }
    else if (code[i] === ';') { const r = code.slice(head, i).trim().match(/^if\s*\(([\s\S]*)\)\s*return\b/); const g = r && ref(r[1], i, true); if (g && top) top = { ...top, g }; }
    else continue;
    head = i + 1;
    pos.push(i);
    frames.push(top);
  }
  const frameAt = (at) => {
    let lo = 0;
    for (let hi = pos.length; lo < hi;) { const mid = (lo + hi) >> 1; if (pos[mid] < at) lo = mid + 1; else hi = mid; }
    return lo ? frames[lo - 1] : root;
  };
  const setsOf = (s, name) => [...s.matchAll(new RegExp(`${name}\\s*(?:=(?!=)\\s*([^;]+)|(\\+\\+|\\+=)|--|-=)|(\\+\\+)\\s*${name}|--\\s*${name}`, 'gi'))];
  const valueOf = (m) => m[1]?.trim().toLowerCase() ?? (m[2] || m[3] ? 'up' : 'down');
  // Whether v is the literal that opens a once guard (the opposite of what closes it).
  const opens = (g, v) => g.once && g.closes !== null && v === String(g.closes === 'false');
  // Whether a flag set to v keeps every later run out: a plain guard, an unread polarity, or v is the value that closes it.
  const shuts = (g, v) => !g.once || g.closes === null || v === g.closes;
  return (at) => {
    const stack = [];
    for (let f = frameAt(at); f; f = f.up) stack.push(f);
    stack.reverse();
    // Scope: the guarded block, or the method's rest after a return. Set back in scope (`running = false;`, `n--`, a flag
    // set only to its open value), or reset to it right before a block `if`: no guard, every run writes; set right after a
    // block `if`, in the `if`'s own block: as if inside; set only elsewhere (a bypass `off()`): a guard, never `once`.
    let outside = null;
    for (let k = stack.length - 1; k > 0; k--) {
      const g = stack[k].g;
      if (!g) continue;
      const end = close.get(stack[k].open) ?? code.length;
      const key = `${g.from}|${end}|${g.name}`;
      if (!scopes.has(key)) scopes.set(key, setsOf(code.slice(g.from, end), g.name));
      const found = scopes.get(key);
      const sets = found.map(valueOf);
      // A block `if`: its flag's sets in the same block as the `if`.
      const up = stack[k - 1];
      let all = null;
      if (g.from === stack[k].open) {
        const uk = `${up.open}|${g.name}`;
        if (!scopes.has(uk)) scopes.set(uk, setsOf(code.slice(up.open + 1, close.get(up.open) ?? code.length), g.name).map((m) => ({ at: up.open + 1 + m.index, v: valueOf(m) })));
        all = scopes.get(uk);
        // An unconditional reset to the open value right before the `if` lets every run in, whatever the block sets: no guard.
        if (opens(g, all.filter((m) => m.at < g.from && frameAt(m.at) === up).at(-1)?.v)) continue;
      }
      // setAt: where the flag is first set; a DML before it cascades while the flag is still unset.
      // A Boolean set only to the value that opens the guard (`if (!F) { F = false; ... }`): no guard, unless set after the block.
      if (sets.length) { if (sets[0] !== sets.at(-1)) continue; if (shuts(g, sets[0])) return { ...g, setAt: g.from + found[0].index }; }
      const reopens = sets.length > 0 && opens(g, sets[0]);
      // A block `if` whose flag is set right after the block, in the same block as the `if`: every run that ran it sets it.
      if (all) {
        const after = all.filter((m) => m.at > end && frameAt(m.at) === up);
        // Any other set in that block outside the guarded one (a conditional reset) re-opens the guard: not once; a set inside
        // the guarded block does not count. A return in the block or before the set lets a run skip the set: not once.
        const others = all.filter((m) => m.at < g.from || m.at > end);
        if (after.length && after.length === others.length && after[0].v === after.at(-1).v && shuts(g, after[0].v) && !/\breturn\b/.test(code.slice(g.from, after[0].at))) return { ...g, setAt: after[0].at };
      }
      if (reopens) continue;
      outside ??= { ...g, once: false };
    }
    return outside;
  };
}

// A class's methods (depth-1 blocks) as ranges by position, and by lower-case name what a call of each one runs in the class:
// reach surely, may possibly (loose: and any other method, since an object goes where the reader does not follow it).
// The name '' is the code that runs when an object is made, '.x' the property or the inner class x. returns: see usesOf.
// ponytail: an inner class is one block, so an object of it that is made runs all its methods.
function methodsOf(code, own) {
  const ranges = [];
  const inners = [];
  // The properties and the inner classes: they run when they are used, not when an object is made.
  const idle = [];
  let depth = 0;
  let head = 0;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === '{') {
      const h = code.slice(head, i);
      const n = depth === 1 && (h.match(/(\w+)\s*\([^()]*\)\s*$/) || [])[1];
      if (n && !NOT_CALLS.has(n.toLowerCase())) ranges.push({ name: n.toLowerCase(), head, open: i, close: closeOf(code, i), future: /@future\b/i.test(h) });
      else if (depth === 1 && !/^\s*(?:static\s*)?$|=\s*new\b[^=]*$/i.test(h)) {
        const type = h.match(/\b(?:class|interface|enum)\s+(\w+)/i);
        const b = { name: `.${(type ?? h.match(/(\w+)\s*$/))?.[1].toLowerCase()}`, up: h.match(/\bextends\s+(?:\w+\s*\.\s*)?(\w+)/i)?.[1], open: i, close: closeOf(code, i) };
        idle.push(b);
        if (type) inners.push(b);
      }
      depth++;
    } else if (c === '}') depth--;
    else if (c !== ';') continue;
    head = i + 1;
  }
  const names = new Set(ranges.map((r) => r.name));
  const fut = new Set(ranges.filter((r) => r.future).map((r) => r.name));
  // What each method gives back: an object of the class, by its type or since it only returns this, or one that may be it.
  const kin = new Set(['object', ...(code.match(/^[^{]*/)[0].toLowerCase().match(/\w+/g) ?? [])]);
  const fluent = new Set([...code.matchAll(/\breturn\s+this\s*;/gi)].map((m) => holder(ranges, m.index)));
  const gives = new Map();
  for (const r of ranges) {
    const type = code.slice(r.head, r.open).match(/([\w.]+(?:\s*<[^()]*>)?(?:\[\])?)\s+\w+\s*\([^()]*\)\s*$/)?.[1].toLowerCase();
    const g = type === own.toLowerCase() || (fluent.has(r) && !/\breturn\b(?!\s+this\s*;)/i.test(code.slice(r.open, r.close))) ? 'self' : kin.has(type) ? 'maybe' : null;
    gives.set(r.name, gives.has(r.name) && gives.get(r.name) !== g ? 'maybe' : g);
  }
  for (const m of code.matchAll(new RegExp(`\\bstatic\\s+(?:\\w+\\s+)*?${own}\\s+(\\w+)\\s*[=;{]`, 'gi'))) gives.set(`.${m[1].toLowerCase()}`, 'self');
  const returns = (n) => gives.get(n) ?? undefined;
  const parts = ['', ...names, ...idle.map((b) => b.name)];
  const [direct, loosely, queues] = [0, 1, 2].map(() => new Map(parts.map((n) => [n, new Set()])));
  const opaque = new Set();
  const headerAt = (at) => { const r = ranges[atOrAfter(ranges, at)]; return r && at >= r.head ? r : undefined; };
  const startOf = (at) => (headerAt(at) ?? holder(ranges, at))?.head;
  const partAt = (at) => (holder(ranges, at) ?? holder(idle, at))?.name ?? '';
  // What a property or an inner class calls is possible, also with a new object of the class: something may use it.
  const add = (at, n, sure = true) => {
    if (!direct.has(n)) return;
    const within = holder(idle, at);
    (sure && !within ? direct : loosely).get(partAt(at)).add(n);
    if (within && names.has(n)) loosely.get('').add(n);
  };
  const declares = new Map(inners.map((b) => [b, new Set([...code.slice(b.open, b.close).matchAll(/(\w+)\s*\([^()]*\)\s*\{/g)].map((m) => m[1].toLowerCase()))]));
  for (const m of code.matchAll(/(?<![\w.])(?:(\w+)\s*\.\s*)?(\w+)\s*\(/g)) {
    const [q, n] = [m[1]?.toLowerCase(), m[2].toLowerCase()];
    if (!names.has(n) || (q && q !== 'this' && q !== own.toLowerCase())) continue;
    if (headerAt(m.index)) continue;
    if (q !== own.toLowerCase() && declares.get(holder(inners, m.index))?.has(n)) continue;
    add(m.index, n);
  }
  const uses = usesOf(code, own, returns, [...gives].filter(([n, g]) => g && n[0] !== '.').map(([n]) => n), startOf);
  for (const c of uses.calls) add(c.at, c.method, !c.over?.length);
  for (const o of uses.open) for (const n of holder(idle, o.at) ? ['', partAt(o.at)] : [partAt(o.at)]) opaque.add(n);
  for (const at of uses.jobs) for (const n of JOB) if (names.has(n)) queues.get(partAt(at)).add(n);
  for (const b of idle) {
    const n = b.name.slice(1);
    if (inners.includes(b)) {
      if (direct.has(`.${b.up?.toLowerCase()}`)) direct.get(b.name).add(`.${b.up.toLowerCase()}`);
      for (const m of code.matchAll(new RegExp(`\\bnew\\s+${n}\\s*\\(`, 'gi'))) add(m.index, b.name);
      for (const c of usesOf(code, n, () => undefined, null, startOf).calls) if (c.method[0] !== '.') add(c.at, b.name, !c.over?.length);
      continue;
    }
    // A read of the property; one of a variable that the method declares by its name is none.
    for (const m of code.matchAll(new RegExp(`(?<![\\w.])((?:this|${own})\\s*\\.\\s*)?${n}\\b(?!\\s*(?:[({]|=(?!=)))`, 'gi'))) {
      const r = holder(ranges, m.index);
      const mine = !r || m[1] || ![...code.slice(r.head, r.close).matchAll(new RegExp(`([\\w>\\]]+)\\s+${n}\\s*[=;,):]`, 'gi'))].some((d) => !SKIP.has(d[1].toLowerCase()));
      if (mine) add(m.index, b.name);
    }
  }
  // A sync callee is in reach; an @future one and a queued job run after commit, so they are in futures.
  const reach = {};
  const may = {};
  const futures = {};
  const loose = [];
  for (const n of parts) {
    const s = new Set([n]);
    const f = new Set();
    for (const x of s) { for (const y of direct.get(x)) (fut.has(y) ? f : s).add(y); for (const y of queues.get(x)) f.add(y); }
    const p = new Set(s);
    for (const x of p) for (const y of [...direct.get(x), ...loosely.get(x)]) p.add(y);
    reach[n] = [...s].filter(Boolean);
    may[n] = [...p].filter((x) => x && !s.has(x));
    futures[n] = [...f];
    if ([...p].some((x) => opaque.has(x))) loose.push(n);
  }
  return { ranges, reach, may, futures, loose, fut, inners, returns, partAt };
}

// The class a class extends (not one its inner classes extend), and the project's classes above it, nearest first.
const baseOf = (c) => codeOf(c).match(/^[^{]*\bclass\s+\w+\s+extends\s+([\w.]+)/i)?.[1];
const basesOf = (c, classes) => { const up = []; for (let k = classes.get(baseOf(c)?.toLowerCase()); k && k !== c && !up.includes(k); k = classes.get(baseOf(k)?.toLowerCase())) up.push(k); return up; };
// The parameter types of a method header, one spelling for each: what an override shares with the method it replaces.
const signature = (header) => header.match(/\(([^()]*)\)\s*$/)[1].replace(/\bfinal\s+/gi, '').replace(/\s*([<>,[\]])\s*/g, '$1').trim().replace(/([>\]\s])\w+(?=,|$)/g, '$1').replace(/([\w.]+)\[\]/g, 'list<$1>').replace(/\s/g, '').toLowerCase();
const called = (s) => [...s.matchAll(/(\w+)\s*\(/g)].map((m) => m[1].toLowerCase());
// A class and its bases as one text: an overridden method gets a name only super.m( calls, a base's constructor the class's own.
// ponytail: an inner class's own base is not read; a private base method that a lower class names again reads as both.
function withBases(k, bases) {
  const levels = [k, ...bases].map((c) => {
    const code = codeOf(c);
    const ranges = methodsOf(code, c.name).ranges.map((r) => { const h = code.slice(r.head, r.open); return { ...r, at: r.head + h.search(/\w+\s*\([^()]*\)\s*$/), sig: signature(h), override: /\boverride\b/i.test(h) }; });
    return { name: c.name.toLowerCase(), code, ranges };
  });
  levels.forEach((l, j) => l.ranges.forEach((r) => {
    const replaced = levels.slice(0, j).some((x) => x.ranges.some((o) => o.override && o.name === r.name && o.sig === r.sig));
    r.as = j && r.name === l.name ? k.name : replaced ? `${r.name}__up${j}` : r.name;
  }));
  const named = (ls, n) => { const rs = ls.find((l) => l.ranges.some((r) => r.name === n))?.ranges.filter((r) => r.name === n); return rs && (rs.find((r) => r.as !== n) ?? rs[0]).as; };
  const parts = [];
  let code = '';
  levels.forEach((l, i) => {
    const edits = l.ranges.filter((r) => r.as !== r.name).map((r) => [r.at, r.name.length, r.as]);
    // super.m( is the nearest method above; Base.m( is a method of this one text.
    for (const m of l.code.matchAll(/(?<![\w.]|\bnew\s+)(\w+)\s*\.\s*(\w+)(?=\s*\()/g)) {
      const [q, n] = [m[1].toLowerCase(), m[2].toLowerCase()];
      const to = q === 'super' ? named(levels.slice(i + 1), n) : levels.slice(1).some((x) => x.name === q) && named(levels, n);
      if (to) edits.push([m.index, m[0].length, `this.${to}`]);
    }
    // What a base extends and implements (a job, AllowsCallouts), the class does.
    if (!i) edits.push([l.code.indexOf('{'), 0, bases.map((b) => ` ${codeOf(b).match(/^[^{]*?\bclass\s+\w+([^{]*)/i)?.[1] ?? ''}`).join('')]);
    let s = l.code;
    for (const [at, n, to] of edits.sort((a, b) => b[0] - a[0])) s = s.slice(0, at) + to + s.slice(at + n);
    s = s.slice(i ? s.indexOf('{') + 1 : 0, s.lastIndexOf('}'));
    parts.push([code.length, code.length + s.length]);
    code += `${s}\n`;
  });
  code += '}';
  const own = parts[0][1];
  const ranges = methodsOf(code, k.name).ranges.filter((r) => r.open >= own);
  // The methods another class can call on the object; an overridden one has its __up name here.
  const open = ranges.filter((r) => { const h = code.slice(r.head, r.open); return /\b(?:public|global)\b/i.test(h) && !/\bstatic\b/i.test(h) && !/__up\d+$/.test(r.name); }).map((r) => r.name);
  return { code, parts, open };
}

// The declarations in stripped Apex: [, type, name, the "{" of a property].
const declarations = (code) => [...code.matchAll(/\b([A-Za-z_][\w.]*(?:\s*<[^<>;(){}]*(?:<[^<>;(){}]*>[^<>;(){}]*)*>)?(?:\[\])?)\s+(\w+)\s*(?==|;|,|\)|:|(\{\s*(?:\w+\s+)?(?:get|set)\b))/g)].filter((m) => !SKIP.has(m[1]));
// The types a class of the project, or a base of it, declares the lower-case name with.
const typesIn = (c, name, classes) => [c, ...basesOf(c, classes)].flatMap((k) => (k.declared ??= declarations(codeOf(k))).filter((m) => m[2].toLowerCase() === name && !NOT_TYPES.test(m[1])).map((m) => m[1]));

// What one piece of stripped Apex writes, DMLs and calls; classes maps a lower-case class name to { name, src }.
// ponytail: regex, not a parser; a name keeps every type it has in the file, so a reused name gives `ambiguous` edges.
// object: the trigger's object, which Trigger.new and Trigger.newMap hold in its handlers too.
// unread: a write whose field or object the reader cannot name (null for either), so it may be of the field asked about.
// part: the [from, to] of one class in withBases' text. Only its facts count; a name it does not declare is its bases'.
function apexFacts(code, classes, own = null, object = null, part = null) {
  const guardOf = guards(code, classes, own);
  const guard = (at) => { const g = guardOf(at); return g ? { guard: g.id, ...(g.once ? { once: g.once, setAt: g.setAt } : {}) } : {}; };
  const types = new Map();
  const colls = new Set();
  const decls = new Map();
  // Each lower-case name's whole declared types, a property's too.
  const raws = new Map();
  const mine = new Set();
  for (const m of declarations(code)) {
    const n = m[2].toLowerCase();
    if (part && (m.index < part[0] || (m.index >= part[1] && mine.has(n)))) continue;
    if (part && m.index < part[1]) mine.add(n);
    if (!NOT_TYPES.test(m[1])) (raws.get(n) ?? raws.set(n, new Set()).get(n)).add(m[1]);
    if (m[3]) continue;
    (decls.get(m[2]) ?? decls.set(m[2], []).get(m[2])).push(m.index);
    (types.get(m[2]) ?? types.set(m[2], new Set()).get(m[2])).add(inner(m[1]));
    if (/^(?:list|set|map)\s*</i.test(m[1]) || m[1].endsWith('[]')) colls.add(m[2]);
  }
  const sobject = (t) => !PRIMITIVE.test(t) && !classes.has(t.toLowerCase());
  const inners = new Set([...code.matchAll(/\b(?:class|interface|enum)\s+(\w+)/gi)].map((m) => m[1].toLowerCase()));
  // The whole types an expression can have, or null when the reader cannot tell.
  const typesOf = ({ parts }) => {
    const [first, ...rest] = /^this$/i.test(parts[0].name) && parts.length > 1 ? parts.slice(1) : parts;
    let next = rest;
    let subs = first.subs;
    let ts;
    if (/^trigger$/i.test(first.name) && /^(?:new|newMap)$/i.test(rest[0]?.name)) {
      ts = object && [rest[0].name.toLowerCase() === 'new' ? `List<${object}>` : `Map<Id, ${object}>`];
      subs = rest[0].subs;
      next = rest.slice(1);
    } else if (!first.name) { ts = [subs[0]?.match(/^\(\s*\(\s*([\w.]+(?:\s*<[^()]*>)?(?:\[\])?)\s*\)/)?.[1]]; subs = subs.slice(1); }
    else ts = subs[0]?.[0] === '(' ? null : [...(raws.get(first.name.toLowerCase()) ?? (classes.has(first.name.toLowerCase()) ? [first.name] : []))];
    const into = (xs) => { for (const x of xs) ts = x[0] === '[' ? ts?.map(elementOf) : null; };
    into(subs);
    for (const p of next) {
      const called = p.subs[0]?.[0] === '(';
      if (called && /^get$/i.test(p.name)) ts = ts?.map(elementOf);
      else if (called && /^values$/i.test(p.name)) ts = ts?.map((t) => elementOf(t) && `List<${elementOf(t)}>`);
      else if (called) ts = null;
      else {
        const name = p.name.toLowerCase();
        const owners = ts?.map((t) => classes.get(t?.split('.')[0].toLowerCase())) ?? [];
        const declared = owners.map((c) => (c ? typesIn(c, name, classes) : []));
        // With no class of the project that declares the field, only a collection this file declares by that name is taken for it.
        ts = declared.length && declared.every((x) => x.length) ? declared.flat() : [...(raws.get(name) ?? [])].filter(isColl);
      }
      into(called ? p.subs.slice(1) : p.subs);
    }
    return ts?.length && ts.every(Boolean) ? ts.map((t) => t.replace(/^Schema\s*\.\s*/i, '')) : null;
  };
  const writes = [];
  const unread = [];
  const dml = [];
  const limits = [];
  const calls = [];
  const ms = own ? methodsOf(code, own) : null;
  // u = new X(...) before the write, in its own method or outside every method in the write's own class body (a field, a static block), not an inner class's.
  const innerOf = (at) => (ms ? holder(ms.inners, at) : undefined);
  const methodAt = (at) => (ms ? holder(ms.ranges, at) : undefined);
  // Indexed so a write looks up only its own name: each method's first u = new by name, and those outside every method.
  // An Id taken from a Trigger.new row saves the trigger's own rows; a loop name is a row only inside its loop.
  // ponytail: Trigger.newMap.keySet() and SOQL on those Ids read as other rows.
  const rowLoops = [...code.matchAll(/\bfor\s*\(\s*\w+\s+(\w+)\s*:\s*Trigger\s*\.\s*new(?:Map\s*\.\s*values\s*\(\s*\))?\s*\)/gi)].map((m) => {
    const s = m.index + m[0].length; const b = code.slice(s).match(/^\s*\{/);
    return { name: m[1], from: s, to: b ? closeOf(code, s + b[0].length - 1) : code.indexOf(';', s) };
  });
  const triggerRow = (v, at) => /^Trigger\s*\.\s*new\s*\[[^\]]*\]\s*\.\s*Id$/i.test(v) || rowLoops.some((l) => l.from < at && at < l.to && l.name === (v.match(/^(\w+)\s*\.\s*Id$/i) || [])[1]);
  const argsOf = (paren) => topLevel(argsAt(code, paren)).map((a) => a.match(/^\s*(\w+)\s*=(?!=)\s*([\s\S]*?)\s*$/)).filter(Boolean);
  const rowId = (paren, at) => argsOf(paren).some(([, f, v]) => f.toLowerCase() === 'id' && triggerRow(v, at));
  const newIn = new Map();
  const newOut = new Map();
  const rowNews = new Set();
  // The name's last plain assignment or declaration before at: u = <a query>, or a later for (A__c u : ...), rebinds u.
  // Apex names ignore case, so U = ... and for (A__c U : ...) rebind u too.
  const lastSet = (name, at) => {
    let p = -1;
    for (const a of code.slice(0, at).matchAll(new RegExp(`(?<![\\w.])${name}\\s*=(?![=>])`, 'gi'))) p = a.index;
    for (const [k, ds] of decls) if (k.toLowerCase() === name.toLowerCase()) for (const d of ds) if (d > p && d < at) p = d;
    return p;
  };
  for (const m of code.matchAll(/\b(\w+)\s*=\s*new\s+\w+\s*\(/g)) {
    const r = methodAt(m.index);
    const n = { at: m.index, c: innerOf(m.index), rows: rowId(m.index + m[0].length - 1, m.index) };
    if (n.rows) rowNews.add(m.index);
    if (r) { const k = newIn.get(r) ?? newIn.set(r, new Map()).get(r); if (!k.has(m[1])) k.set(m[1], n); }
    else (newOut.get(m[1]) ?? newOut.set(m[1], []).get(m[1])).push(n);
  }
  // r.Field__c = x (and +=), never == or !=; the record's object comes from the name's declared type.
  for (const m of code.matchAll(/(?<![\w.])(\w+)\s*\.\s*(\w+)\s*(?:[-+*/|&]?=(?![=>])|\+\+|--)/g)) {
    if (m[2].toLowerCase() === 'id' || colls.has(m[1])) continue;
    const ts = [...(types.get(m[1]) || [])].filter(sobject);
    // u.F = x where u = new Obj(...): a row saved by its DML, a Trigger.new row when built with that row's Id.
    const r = methodAt(m.index);
    // A field counts only when the write's method does not declare the name itself (a parameter, loop variable or local).
    const shadowed = () => { if (!r) return false; const ds = decls.get(m[1]) ?? []; return ds[atOrAfter(ds, r.head, (d) => d)] < m.index; };
    const ni = newIn.get(r)?.get(m[1]);
    const by = ni?.at < m.index ? [ni] : (newOut.get(m[1]) ?? []).filter((n) => n.at < m.index && n.c === innerOf(m.index) && !shadowed());
    // u = new Obj(Id = <a Trigger.new row>.Id); u.F = x saves the trigger's own rows, as the one-step form does.
    const built = by.length > 0;
    const rows = built && by.every((n) => n.rows) && rowNews.has(lastSet(m[1], m.index));
    for (const t of ts) writes.push({ obj: t, field: m[2], at: m.index, confidence: ts.length > 1 ? 'ambiguous' : 'inferred', ...(built ? { built } : {}), ...(rows ? { triggerRows: true } : {}), ...guard(m.index) });
  }
  // The same write on a longer expression (Trigger.new[0].F = x, m.get(id).F = x, ((Obj__c) s).F = x), and r.put(F, x).
  // One whose field, record or object is not in the text is unread; a write to a class or a collection is none.
  const note = (rec, field, reason) => {
    const ts = (typesOf(rec) ?? [null]).filter((t) => !t || (!isColl(t) && (/^sobject$/i.test(t) || (sobject(t) && !inners.has(t.toLowerCase())))));
    for (const t of ts) {
      const obj = t && !/^sobject$/i.test(t) ? t : field?.obj ?? null;
      if (obj && field) writes.push({ obj, field: field.name, at: rec.at, confidence: ts.length > 1 ? 'ambiguous' : 'inferred', ...guard(rec.at) });
      else unread.push({ obj, field: field?.name ?? null, reason, at: rec.at, ...guard(rec.at) });
    }
  };
  // A query's filter (WHERE Owner.Name = :x) is a read.
  const queries = [...code.matchAll(/\[\s*(?:SELECT|FIND)\b/gi)].map((m) => { let d = 0; let i = m.index; for (; i < code.length; i++) if (code[i] === '[') d++; else if (code[i] === ']' && --d === 0) break; return { open: m.index, close: i }; });
  for (const m of code.matchAll(/(?<=[\w\])]\s*)\.\s*(\w+)\s*(?:[-+*/|&]?=(?![=>])|\+\+|--)/g)) {
    if (m[1].toLowerCase() === 'id' || holder(queries, m.index)) continue;
    const rec = receiverAt(code, m.index);
    const [{ name, subs }, more] = rec.parts;
    // One plain name is read above; here only one with no type in this file (an inherited field), never a class or this.
    if (!more && !subs.length && (types.has(name) || raws.has(name.toLowerCase()) || classes.has(name.toLowerCase()) || inners.has(name.toLowerCase()) || /^(?:this|super)$/i.test(name))) continue;
    note(rec, { name: m[1] }, `writes ${m[1]} on a record the reader cannot type`);
  }
  for (const m of code.matchAll(/(?<=[\w\])]\s*)\.\s*put\s*\(/gi)) {
    const rec = receiverAt(code, m.index);
    const root = rec.parts[0].name.toLowerCase();
    if (!raws.has(root) && ((classes.has(root) && !typesOf(rec)) || inners.has(root) || (STANDARD.has(root) && root !== 'trigger'))) continue;
    const arg = (topLevel(argsAt(code, m.index + m[0].length - 1))[0] ?? '').trim();
    // 'F', or the token Obj.F: its object must look like one, since Consts.F is a value the reader does not know.
    const token = arg.match(/^(?:Schema\s*\.\s*)?(\w+)\s*\.\s*(\w+)$/i);
    const known = token && !raws.has(token[1].toLowerCase()) && !classes.has(token[1].toLowerCase()) && (/__\w$/.test(token[1]) || [object, ...(typesOf(rec) ?? [])].some((t) => t?.toLowerCase() === token[1].toLowerCase()));
    const field = arg.match(/^'(\w+)'$/)?.[1];
    note(rec, field ? { name: field } : known ? { obj: token[1], name: token[2] } : null, field || known ? 'put on a record the reader cannot type' : 'put with a field name the reader cannot read');
  }
  // new Obj__c(Id = i, Field__c = x): the name = value form is an SObject constructor.
  for (const m of code.matchAll(/\bnew\s+(\w+)\s*\(/g)) {
    if (!sobject(m[1])) continue;
    const args = argsOf(m.index + m[0].length - 1);
    const own = rowId(m.index + m[0].length - 1, m.index);
    for (const [, f] of args) if (f.toLowerCase() !== 'id') writes.push({ obj: m[1], field: f, at: m.index, confidence: 'inferred', built: true, ...(own ? { triggerRows: true } : {}), ...guard(m.index) });
  }
  const typeOf = (expr) => {
    const e = expr.trim().replace(/^\(\s*/, '');
    if (e.startsWith('[')) return [outerFrom(e)].filter(Boolean);
    const n = e.match(/^new\s+([\w.]+)\s*(<[^>]*>)?/);
    if (n) return [n[2] ? inner(n[2]) : n[1]];
    const v = e.match(/^(\w+)(\s*\.\s*\w+(\s*\()?)?/);
    return v && types.has(v[1]) && (!v[2] || (v[3] && colls.has(v[1]))) ? [...types.get(v[1])] : [];
  };
  for (const m of code.matchAll(DML)) {
    const op = (m[1] ?? m[3]).toLowerCase();
    const ts = typeOf(m[2] ?? m[4]).filter((t) => !PRIMITIVE.test(t));
    if (!ts.length) unread.push({ obj: null, field: null, reason: `${op} on a variable the reader cannot type`, at: m.index, ...guard(m.index) });
    for (const t of ts) dml.push({ obj: t, op, at: m.index, ...guard(m.index) });
    // A record built inside the statement (update new A__c(...)) is written at this DML.
    for (const w of writes) if (w.at > m.index && w.at < m.index + m[0].length && ts.some((t) => t.toLowerCase() === w.obj.toLowerCase())) w.at = m.index;
  }
  // A write after a callout on its path, up to the DML that saves it: if the callout fails it writes nothing.
  if (CALLOUT.test(code)) {
    // The saving DML is one in the write's own method; with none, the write's position.
    const co = callouts(code, own, ms);
    for (const w of writes) { const end = co.block(w.at)?.[1] ?? code.length; const d = dml.find((x) => x.at >= w.at && x.at < end && x.obj.toLowerCase() === w.obj.toLowerCase()); if (co.before(d?.at ?? w.at)) w.afterCallout = true; }
  }
  if (/\bDatabase\s*\.\s*(query|countQuery|getQueryLocator)\b|\bnewSObject\s*\(|\bSchema\s*\.\s*getGlobalDescribe\b/i.test(code)) limits.push('dynamic Apex');
  if (/\bType\s*\.\s*forName\s*\(/i.test(code)) limits.push('dynamic dispatch: Type.forName picks a class at run time');
  // X v = new X(...); then v passed as the job: the constructor is the job too.
  const jobOf = (m) => {
    const v = m[3] && (code.slice(Math.max(0, m.index - 60), m.index).match(/(\w+)\s*=\s*$/) || [])[1];
    return jobAt(code, m.index) || (v && [...code.slice(m.index).matchAll(new RegExp(`\\b${v}\\b`, 'gi'))].map((u) => jobAt(code, m.index + u.index)).find(Boolean)) || null;
  };
  // The class outside the project that a call or a constructor runs, or null: Apex's own, a record, a value and this file's types are not one.
  // ponytail: new X() alone can be a standard object, so it counts only by a call on it or as a job.
  const outside = [];
  const alien = (path) => { const root = path.split('.')[0].toLowerCase(); return !(STANDARD.has(root) || classes.has(root) || inners.has(root) || /__\w+$/.test(path) || /exception$/i.test(path)); };
  const outsideAt = (m) => {
    const lead = code.slice(Math.max(0, m.index - 200), m.index).match(/(?:\bnew\s+)?(?:\w+\s*\.\s*)*$/)[0];
    const isNew = !!m[3] || /^new\s/.test(lead);
    const path = `${lead.replace(/^new\s+/, '')}${m[3] ?? m[1]}${isNew && !m[3] ? `.${m[2]}` : ''}`.replace(/\s+/g, '');
    if (isNew) {
      const open = m.index + m[0].length - 1;
      const args = argsAt(code, open);
      const method = code.slice(open + args.length + 2).match(/^\s*\.\s*(\w+)\s*\(/)?.[1];
      const record = !path.includes('.') && topLevel(args).every((a) => !a.trim() || /^\s*\w+\s*=(?!=)/.test(a)) && (!method || DATA_METHODS.has(method.toLowerCase())) && !jobOf(m);
      return !record && alien(path) ? path : null;
    }
    // A call on the result of another call, or of an index: that expression was judged where it starts.
    if (/[)\]]\s*\??\s*\.\s*$/.test(code.slice(Math.max(0, m.index - lead.length - 60), m.index - lead.length))) return null;
    if (DATA_METHODS.has(m[2].toLowerCase()) || /^(?:this|super)\b/i.test(path) || /\.(?:sobjecttype|fields)\b/i.test(path)) return null;
    const declared = raws.get(path.split('.')[0].toLowerCase());
    if (!declared) return alien(path) ? path : null;
    return path.includes('.') ? null : [...declared].find((t) => /^[\w.]+$/.test(t) && alien(t)) ?? null;
  };
  for (const m of code.matchAll(/\b(\w+)\s*\.\s*(\w+)\s*\(|\bnew\s+(\w+)\s*\(/g)) {
    // In a trigger body h.go() is a call on the variable h, also when a class has that name.
    const c = !own && raws.has(m[1]?.toLowerCase()) ? null : classes.get((m[1] ?? m[3]).toLowerCase());
    if (!c) { const cls = outsideAt(m); if (cls) outside.push({ cls, at: m.index, async: jobOf(m) }); continue; }
    // new X(...).m( is a sync call to m, unless it is the argument of enqueueJob, executeBatch, schedule or scheduleBatch.
    // new H.In( makes the inner class '.In'.
    const method = (m[2] && /\bnew\s+$/i.test(code.slice(Math.max(0, m.index - 20), m.index)) ? `.${m[2]}` : m[2]) ?? (code.slice(m.index + m[0].length + argsAt(code, m.index + m[0].length - 1).length + 1).match(/^\s*\.\s*(\w+)\s*\(/) || [])[1] ?? null;
    const job = jobOf(m);
    const future = method && new RegExp(`@future\\b[^{;]*?\\bvoid\\s+${method}\\s*\\(`, 'i').test(codeOf(c));
    // A chained call (new X(...).m(, X.m(...).n() runs methods the call record cannot name: the whole class.
    const end = m.index + m[0].length;
    const chained = !!m[3] && !!method || /^\s*\.\s*\w+\s*\(/.test(code.slice(end + argsAt(code, end - 1).length + 1));
    calls.push({ cls: c.name, method, at: m.index, async: job || (future ? 'future' : null), ...(chained ? { chained } : {}), ...(m[3] ? { made: true } : {}) });
  }
  // Disp.run(X.class) and Disp.run(X.In.class): the dispatcher makes the object, so what it runs is possible.
  for (const m of code.matchAll(/(?<![\w.])(\w+)(?:\s*\.\s*(\w+))?\s*\.\s*class\b/gi)) {
    const c = classes.get(m[1].toLowerCase());
    if (c && handedOver(code, m.index, m.index + m[0].length)) calls.push({ cls: c.name, method: m[2] ? `.${m[2]}` : null, at: m.index, async: null, open: true });
  }
  // A class's write or DML belongs to the method, property or inner class it is in: a call carries only what it reaches.
  for (const x of [...writes, ...dml, ...unread]) { const n = ms?.partAt(x.at); if (n) x.in = n; }
  if (part) for (const xs of [writes, dml, unread, outside]) xs.splice(0, xs.length, ...xs.filter((x) => x.at >= part[0] && x.at < part[1]));
  return { writes, dml, unread, limits, calls, outside, callout: CALLOUT.test(code), ms };
}

// The trigger operations a point in the body runs under, from the if / else if / else and `when` blocks around it.
// ponytail: an `if` with no braces and a condition mixing && with || are read as "any operation", which over-reports.
function opsAt(body, at, ops) {
  const condOps = (cond) => {
    const c = cond.trim();
    const term = (t) => {
      const s = t.trim().replace(/^\((.*)\)$/, '$1').trim();
      let m = s.match(/^(!?)\s*Trigger\s*\.\s*is(Before|After|Insert|Update|Delete|Undelete)$/i);
      if (m) { const hit = ops.filter((o) => o.split(' ').includes(m[2].toLowerCase())); return m[1] ? ops.filter((o) => !hit.includes(o)) : hit; }
      m = s.match(/^Trigger\s*\.\s*operationType\s*==\s*(?:System\s*\.\s*)?TriggerOperation\s*\.\s*(\w+)$/i);
      return m ? ops.filter((o) => o.replace(' ', '_').toUpperCase() === m[1].toUpperCase()) : null;
    };
    if (c.includes('&&') && c.includes('||')) return { set: ops, exact: false };
    const terms = c.split(c.includes('||') ? '||' : '&&').map(term);
    if (c.includes('||')) return terms.every(Boolean) ? { set: ops.filter((o) => terms.some((t) => t.includes(o))), exact: true } : { set: ops, exact: false };
    return { set: ops.filter((o) => terms.every((t) => !t || t.includes(o))), exact: terms.every(Boolean) };
  };
  const stack = [];
  const closed = [];
  let head = 0;
  for (let i = 0; i < at; i++) {
    const c = body[i];
    if (c === '{') {
      const h = body.slice(head, i).trim();
      const prev = closed[stack.length];
      let block = { set: ops, chain: null };
      let m;
      if ((m = h.match(/^(else\s+)?if\s*\(([\s\S]*)\)$/))) {
        const cond = condOps(m[2]);
        const left = m[1] && prev?.exact ? ops.filter((o) => !prev.covered.includes(o)) : ops;
        const chain = m[1] && prev ? { covered: [...new Set([...prev.covered, ...cond.set])], exact: prev.exact && cond.exact } : { covered: cond.set, exact: cond.exact };
        block = { set: cond.set.filter((o) => left.includes(o)), chain };
      } else if (/^else$/.test(h)) {
        block = { set: prev?.exact ? ops.filter((o) => !prev.covered.includes(o)) : ops, chain: null };
      } else if ((m = h.match(/^when\s+([\w\s,]+)$/i)) && !/^else$/i.test(m[1].trim())) {
        const names = m[1].split(',').map((s) => s.trim().toUpperCase());
        block = { set: ops.filter((o) => names.includes(o.replace(' ', '_').toUpperCase())), chain: null };
      }
      stack.push(block);
      head = i + 1;
    } else if (c === '}') {
      closed[stack.length - 1] = stack.pop()?.chain ?? null;
      closed.length = stack.length + 1;
      head = i + 1;
    } else if (c === ';') head = i + 1;
  }
  return ops.filter((o) => stack.every((b) => b.set.includes(o)));
}

// A trigger, and the classes it calls (one level): their writes, DML and calls. Classes the handlers call are a limit.
function triggerGraph(name, src, meta, classes, source) {
  if (meta && !/<status>Active<\/status>/.test(meta)) return none();
  const code = stripCode(src);
  const h = code.match(/\btrigger\s+\w+\s+on\s+(\w+)\s*\(([^)]*)\)/i);
  if (!h) return none();
  const object = h[1];
  const ops = h[2].split(',').map((s) => s.trim().toLowerCase().replace(/\s+/g, ' '));
  const id = `ApexTrigger:${name}`;
  const body = code.slice(h.index + h[0].length);
  const f = apexFacts(body, classes, null, object);
  const node = { id, type: 'ApexTrigger', object, ops, events: [...new Set(ops.map((o) => o.split(' ')[1]))], source, confidence: 'extracted', limits: f.limits };
  if (f.callout) Object.assign(node, { blindSpot: true, blindSpotReason: 'callout: the response is not in the metadata' });
  const out = { nodes: [node], edges: [] };
  const ctx = (at) => opsAt(body, at, ops);
  // A write or DML under a static once-guard carries the guard class, which becomes a node of its own.
  const g = (x) => (x.guard ? { guard: x.guard, ...(x.once ? { once: x.once, setAt: x.setAt } : {}) } : {});
  const guards = new Set();
  for (const w of f.writes) out.edges.push({ from: id, to: `Field:${w.obj}.${w.field}`, kind: 'writes', confidence: w.confidence, ops: ctx(w.at), at: w.at, ...(w.built ? { built: true } : {}), ...(w.triggerRows ? { triggerRows: true } : {}), ...(w.afterCallout ? { afterCallout: true } : {}), ...g(w) });
  for (const d of f.dml) out.edges.push({ from: id, to: `CustomObject:${d.obj}`, kind: 'dml', op: d.op, confidence: 'inferred', ops: ctx(d.at), at: d.at, ...g(d) });
  const hidden = (from, u, extra) => out.edges.push({ from, to: `Field:${u.obj ?? '?'}.${u.field ?? '?'}`, kind: 'unread', obj: u.obj, field: u.field, reason: u.reason, confidence: 'inferred', ...extra, at: u.at, ...g(u) });
  for (const u of f.unread) hidden(id, u, { ops: ctx(u.at) });
  for (const x of [...f.writes, ...f.dml, ...f.unread]) if (x.guard) guards.add(x.guard);
  // A class outside the project is a node nobody can read: what it writes is not known.
  for (const c of f.outside) {
    const to = `ApexClass:${c.cls}`;
    out.edges.push({ from: id, to, kind: c.async ? 'async_boundary' : 'calls', async: c.async, method: null, confidence: 'inferred', ops: ctx(c.at) });
    if (!out.nodes.some((n) => n.id === to)) out.nodes.push({ id: to, type: 'ApexClass', outside: true, confidence: 'inferred', limits: ['not in the project: its writes are not read'] });
  }
  const built = new Map();
  const classNode = (k) => {
    const to = `ApexClass:${k.name}`;
    const kc = codeOf(k);
    const h = apexFacts(kc, classes, k.name, object);
    const bases = basesOf(k, classes);
    const whole = bases.length ? (k.whole ??= withBases(k, bases)) : null;
    let { ms } = h;
    let open = Object.keys(ms.reach);
    // The bases' writes and DML are the class's. Their limits are not: most handlers share one base, which would blind them all.
    if (whole) {
      const [low, ...up] = whole.parts.map((p) => apexFacts(whole.code, classes, k.name, object, p));
      for (const f of ['writes', 'dml', 'unread']) h[f] = [...low[f], ...up.flatMap((b) => b[f])];
      h.callout ||= h.writes.some((w) => w.afterCallout);
      h.outside = low.outside;
      ({ ms } = low);
      // A helper of a base that no method runs writes nothing, also when another class has the object.
      open = [...open, ...whole.open, ...JOB].filter((n) => ms.reach[n]).flatMap((n) => [n, ...ms.reach[n], ...ms.may[n]]);
    }
    const cls = { id: to, type: 'ApexClass', queueable: /\bimplements\b[^{]*\b(?:Queueable|Database\s*\.\s*Batchable)\b/i.test(whole?.code ?? kc), source: k.source, confidence: 'inferred', limits: h.limits, methods: ms.reach, may: ms.may, loose: ms.loose, open: [...new Set(open)].filter(Boolean), futures: ms.futures };
    if (h.callout) Object.assign(cls, { blindSpot: true, blindSpotReason: 'callout: the response is not in the metadata' });
    // Base.m( is read with the class; new Base( is another object.
    const read = (x) => x.method && !x.chained && bases.some((b) => b.name === x.cls);
    const deeper = [...new Set(h.calls.filter((x) => !read(x)).map((x) => x.cls).filter((x) => x !== k.name))];
    if (deeper.length) cls.limits.push(`calls ${deeper.join(', ')}: not read (one level)`);
    const alien = (b) => b && !classes.has(b.toLowerCase()) && !STANDARD.has(b.split('.')[0].toLowerCase()) && !/exception$/i.test(b);
    const away = [...new Set([...h.outside.map((x) => x.cls), ...[kc.match(/\bclass\s+\w+\s+extends\s+([\w.]+)/i)?.[1], ...bases.map(baseOf)].filter(alien)])];
    if (away.length) cls.limits.push(`runs ${away.join(', ')}: not in the project, not read`);
    out.nodes.push(cls);
    for (const u of h.unread) hidden(to, u, u.in ? { in: u.in } : {});
    for (const w of h.writes) out.edges.push({ from: to, to: `Field:${w.obj}.${w.field}`, kind: 'writes', confidence: w.confidence, at: w.at, ...(w.in ? { in: w.in } : {}), ...(w.built ? { built: true } : {}), ...(w.triggerRows ? { triggerRows: true } : {}), ...(w.afterCallout ? { afterCallout: true } : {}), ...g(w) });
    for (const d of h.dml) out.edges.push({ from: to, to: `CustomObject:${d.obj}`, kind: 'dml', op: d.op, confidence: 'inferred', at: d.at, ...(d.in ? { in: d.in } : {}), ...g(d) });
    for (const x of [...h.writes, ...h.dml, ...h.unread]) if (x.guard) guards.add(x.guard);
    return { ms, to };
  };
  const nodeOf = (k) => built.get(k.name) ?? built.set(k.name, classNode(k)).get(k.name);
  const call = (to, ops, c) => out.edges.push({ from: id, to, kind: c.async ? 'async_boundary' : 'calls', async: c.async ?? null, method: c.method ?? null, ...(c.made ? { made: true } : {}), ...(c.open ? { open: true } : {}), ...(c.possible ? { possible: true } : {}), confidence: 'inferred', ops });
  // A queued or a static call is its own; new H( runs the constructor, and usesOf says which methods run on the object.
  for (const c of f.calls) call(nodeOf(classes.get(c.cls.toLowerCase())).to, ctx(c.at), c.made && !c.async ? { made: true } : c);
  const typed = [...body.matchAll(/(?<![\w.])(\w+)\s+\w+\s*[=;,):]|\(\s*\(\s*(\w+)\s*\)|(?<![\w.])(\w+)\s*\.\s*\w+\s*\??\s*\.\s*\w+\s*\(/g)].map((m) => classes.get((m[1] ?? m[2] ?? m[3]).toLowerCase())?.name).filter(Boolean);
  for (const name of new Set([...f.calls.map((c) => c.cls), ...typed])) {
    const k = classes.get(name.toLowerCase());
    const header = codeOf(k).match(/^[^{]*/)[0];
    if (/\binterface\b/i.test(header)) continue;
    const ms = built.get(name)?.ms ?? methodsOf(codeOf(k), name);
    const uses = usesOf(body, name, ms.returns);
    // It runs where the object is there and is used. An object of a class that others extend may be one of those.
    const opsOf = (u) => { const from = ctx(u.from); return ctx(u.at).filter((o) => from.includes(o)); };
    const sub = /\b(?:virtual|abstract)\b/i.test(header);
    for (const u of uses.calls) {
      const { ms: all, to } = nodeOf(k);
      // equals( or toString( that the class does not have is Apex's own, and a field runs no code.
      if (!(u.method in all.reach) && (DATA_METHODS.has(u.method) || u.method[0] === '.')) continue;
      const ops = opsOf(u);
      call(to, ops, { method: u.method, possible: (u.typed && sub) || u.over?.some((x) => ctx(x).some((o) => ops.includes(o))) });
    }
    for (const u of uses.open) call(nodeOf(k).to, opsOf(u), { open: true });
  }
  for (const gid of guards) {
    const c = classes.get(gid.split(':')[1].toLowerCase());
    if (!out.nodes.some((n) => n.id === gid)) out.nodes.push({ id: gid, type: 'ApexClass', staticGuard: true, source: c.source, confidence: 'inferred' });
  }
  return out;
}

// --- Walk ------------------------------------------------------------------------------------------------------------
const NOT_WALKED = new Set(['.git', 'node_modules', '.sf', '.sfdx']);
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => { const p = path.join(d, e.name); return e.isDirectory() ? (NOT_WALKED.has(e.name) ? [] : walk(p)) : e.isFile() ? [p] : []; });

// Every flow, validation rule, roll-up field, workflow and trigger under dir, as one sorted { nodes, edges }.
function read(dir, files = walk(dir)) {
  const rel = (f) => path.relative(dir, f);
  const text = (f) => { const s = fs.readFileSync(f, 'utf8'); return f.endsWith('.xml') ? uncomment(s) : s; };
  const ends = (s) => files.filter((f) => f.endsWith(s));
  const parent = (f, n) => path.basename(path.dirname(f)) === n;
  const objOf = (f) => path.basename(path.dirname(path.dirname(f)));
  const classes = new Map(ends('.cls').map((f) => { const name = path.basename(f, '.cls'); return [name.toLowerCase(), { name, src: text(f), source: rel(f) }]; }));
  const graphs = [
    ...ends('.flow-meta.xml').map((f) => flowGraph(path.basename(f, '.flow-meta.xml'), text(f), rel(f))),
    ...ends('.validationRule-meta.xml').filter((f) => parent(f, 'validationRules')).map((f) => ruleGraph(objOf(f), path.basename(f, '.validationRule-meta.xml'), text(f), rel(f))),
    ...ends('.field-meta.xml').filter((f) => parent(f, 'fields')).map((f) => fieldGraph(objOf(f), path.basename(f, '.field-meta.xml'), text(f))),
    ...ends('.workflow-meta.xml').map((f) => workflowGraph(path.basename(f, '.workflow-meta.xml'), text(f), rel(f))),
    ...ends('.trigger').map((f) => triggerGraph(path.basename(f, '.trigger'), text(f), fs.existsSync(`${f}-meta.xml`) ? text(`${f}-meta.xml`) : null, classes, rel(f))),
  ];
  // A guard-only class node never replaces the full node of a class some trigger calls.
  const nodes = new Map();
  for (const n of graphs.flatMap((g) => g.nodes)) nodes.set(n.id, n.staticGuard ? { ...n, ...nodes.get(n.id) } : { ...nodes.get(n.id), ...n });
  // A write keeps its last body position (`at`); each DML position is its own edge, since each one saves and cascades.
  const edges = new Map();
  for (const e of graphs.flatMap((g) => g.edges)) {
    const { at, setAt, built, afterCallout, ...k } = e;
    const key = JSON.stringify(e.kind === 'dml' ? { ...k, at } : k);
    const o = edges.get(key);
    // A merged write is a new row (`built`), or after a callout, if either write was.
    const keep = !o || at > o.at ? e : o;
    const or = (f) => ((o?.[f] || e[f]) && !keep[f] ? { [f]: true } : {});
    edges.set(key, { ...keep, ...or('built'), ...or('afterCallout') });
  }
  const by = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    nodes: [...nodes.values()].sort((a, b) => by(a.id, b.id)),
    edges: [...edges.entries()].sort((a, b) => by(a[1].from, b[1].from) || by(a[1].kind, b[1].kind) || by(a[1].to, b[1].to) || by(a[0], b[0])).map((e) => e[1]),
  };
}

module.exports = { read, walk, uncomment, flowGraph, ruleGraph, fieldGraph, workflowGraph, triggerGraph, formulaReads, opsAt };
