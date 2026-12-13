'use strict';

// Writes the ordering cases (13 and up) and their key entries and coverage cells, keyed after the scan
// existed. Run: node automation-scan/cases/generate.js. Keeps every other key entry and the recursion axis.
const fs = require('node:fs');
const path = require('node:path');

const DIR = __dirname;
const STAGES = JSON.parse(fs.readFileSync(path.join(DIR, '..', 'stages.json'), 'utf8'));
const LABEL = Object.fromEntries(STAGES.stages.map((s) => [s.step, s.label]));
const WRITER_STAGES = [3, 4, 8, 11, 13, 14, 16, 17, 20];
const SILENT_ROLLUP = 'finding-2026-12-13-recursion-docs.md item 4: the docs say the parent and grandparent go '
  + 'through save, and are silent on whether their triggers and flows run in that save.';
const XML = '<?xml version="1.0" encoding="UTF-8"?>\n';
const NS = 'xmlns="http://soap.sforce.com/2006/04/metadata"';

// ---- metadata templates (shapes copied from cases 01, 09, 11 and 12) ----

function objectXml(label, sharing) {
  return `${XML}<CustomObject ${NS}>\n    <deploymentStatus>Deployed</deploymentStatus>\n    <label>${label}</label>\n`
    + `    <nameField>\n        <label>${label} Name</label>\n        <type>Text</type>\n    </nameField>\n`
    + `    <pluralLabel>${label}s</pluralLabel>\n    <sharingModel>${sharing}</sharingModel>\n</CustomObject>\n`;
}

const fieldXml = {
  text: (name) => `${XML}<CustomField ${NS}>\n    <fullName>${name}</fullName>\n    <label>${name.replace('__c', '')}</label>\n`
    + '    <length>80</length>\n    <type>Text</type>\n</CustomField>\n',
  masterDetail: (name, to, rel) => `${XML}<CustomField ${NS}>\n    <fullName>${name}</fullName>\n`
    + `    <label>${name.replace('__c', '')}</label>\n    <referenceTo>${to}</referenceTo>\n`
    + `    <relationshipLabel>${rel}</relationshipLabel>\n    <relationshipName>${rel}</relationshipName>\n`
    + '    <relationshipOrder>0</relationshipOrder>\n    <reparentableMasterDetail>false</reparentableMasterDetail>\n'
    + '    <type>MasterDetail</type>\n    <writeRequiresMasterRead>false</writeRequiresMasterRead>\n</CustomField>\n',
  lookup: (name, to, rel) => `${XML}<CustomField ${NS}>\n    <fullName>${name}</fullName>\n    <deleteConstraint>SetNull</deleteConstraint>\n`
    + `    <label>${name.replace('__c', '')}</label>\n    <referenceTo>${to}</referenceTo>\n`
    + `    <relationshipLabel>${rel}</relationshipLabel>\n    <relationshipName>${rel}</relationshipName>\n`
    + '    <type>Lookup</type>\n</CustomField>\n',
  summary: (name, op, key, summed) => `${XML}<CustomField ${NS}>\n    <fullName>${name}</fullName>\n    <label>Total</label>\n`
    + (summed ? `    <summarizedField>${summed}</summarizedField>\n` : '')
    + `    <summaryForeignKey>${key}</summaryForeignKey>\n    <summaryOperation>${op}</summaryOperation>\n`
    + '    <type>Summary</type>\n</CustomField>\n',
};

const codeMeta = (tag) => `${XML}<${tag} ${NS}>\n    <apiVersion>66.0</apiVersion>\n    <status>Active</status>\n</${tag}>\n`;

// A record-triggered flow that writes Last__c = value on $Record or, given target, on the rows it filters.
function flowXml({ name, object, triggerType, recordTriggerType, triggerOrder, entry, target, value }) {
  const filters = (list) => list.map((f) => `        <filters>\n            <field>${f.field}</field>\n`
    + `            <operator>${f.operator}</operator>\n            <value>\n                ${f.value}\n`
    + '            </value>\n        </filters>\n').join('');
  const update = target
    ? `        <filterLogic>and</filterLogic>\n${filters(target.filters)}`
      + `        <inputAssignments>\n            <field>Last__c</field>\n            <value>\n                <stringValue>${value}</stringValue>\n            </value>\n        </inputAssignments>\n`
      + `        <object>${target.object}</object>\n`
    : `        <inputAssignments>\n            <field>Last__c</field>\n            <value>\n                <stringValue>${value}</stringValue>\n            </value>\n        </inputAssignments>\n`
      + '        <inputReference>$Record</inputReference>\n';
  return `${XML}<Flow ${NS}>\n    <apiVersion>66.0</apiVersion>\n`
    + `    <interviewLabel>${name} {!$Flow.CurrentDateTime}</interviewLabel>\n    <label>${name.replace(/_/g, ' ')}</label>\n`
    + '    <processMetadataValues>\n        <name>BuilderType</name>\n        <value>\n            <stringValue>LightningFlowBuilder</stringValue>\n        </value>\n    </processMetadataValues>\n'
    + '    <processType>AutoLaunchedFlow</processType>\n    <recordUpdates>\n        <name>Write_Fields</name>\n        <label>Write Fields</label>\n'
    + `        <locationX>176</locationX>\n        <locationY>252</locationY>\n${update}    </recordUpdates>\n`
    + '    <start>\n        <locationX>50</locationX>\n        <locationY>0</locationY>\n'
    + '        <connector>\n            <targetReference>Write_Fields</targetReference>\n        </connector>\n'
    + (entry ? `        <filterLogic>and</filterLogic>\n${filters(entry).replace(/^ {8}/gm, '        ')}` : '')
    + `        <object>${object}</object>\n        <recordTriggerType>${recordTriggerType}</recordTriggerType>\n`
    + `        <triggerType>${triggerType}</triggerType>\n    </start>\n    <status>Active</status>\n`
    + (triggerOrder ? `    <triggerOrder>${triggerOrder}</triggerOrder>\n` : '') + '</Flow>\n';
}

// A Process Builder process (processType Workflow) on create that updates the record that started it.
function processXml(name, object) {
  const pmv = (n, v) => `    <processMetadataValues>\n        <name>${n}</name>\n        <value>\n            ${v}\n        </value>\n    </processMetadataValues>\n`;
  const variable = (n, out) => `    <variables>\n        <name>${n}</name>\n        <dataType>SObject</dataType>\n        <isCollection>false</isCollection>\n`
    + `        <isInput>true</isInput>\n        <isOutput>${out}</isOutput>\n        <objectType>${object}</objectType>\n    </variables>\n`;
  return `${XML}<Flow ${NS}>\n    <apiVersion>49.0</apiVersion>\n    <decisions>\n        <name>myDecision</name>\n        <label>myDecision</label>\n`
    + '        <locationX>50</locationX>\n        <locationY>0</locationY>\n        <defaultConnectorLabel>default</defaultConnectorLabel>\n'
    + '        <rules>\n            <name>myRule_1</name>\n            <conditionLogic>and</conditionLogic>\n            <conditions>\n'
    + '                <leftValueReference>myVariable_current.Id</leftValueReference>\n                <operator>IsNull</operator>\n'
    + '                <rightValue>\n                    <booleanValue>false</booleanValue>\n                </rightValue>\n            </conditions>\n'
    + '            <connector>\n                <targetReference>myRule_1_A1</targetReference>\n            </connector>\n'
    + '            <label>Always</label>\n        </rules>\n    </decisions>\n'
    + `    <interviewLabel>${name}-1_InterviewLabel</interviewLabel>\n    <label>${name.replace(/_/g, ' ')}</label>\n`
    + pmv('ObjectType', `<stringValue>${object}</stringValue>`)
    + pmv('ObjectVariable', '<elementReference>myVariable_current</elementReference>')
    + pmv('OldObjectVariable', '<elementReference>myVariable_old</elementReference>')
    + pmv('TriggerType', '<stringValue>onCreateOnly</stringValue>')
    + '    <processType>Workflow</processType>\n    <recordUpdates>\n        <name>myRule_1_A1</name>\n        <label>Set Last</label>\n'
    + '        <locationX>100</locationX>\n        <locationY>200</locationY>\n        <filterLogic>and</filterLogic>\n'
    + '        <filters>\n            <field>Id</field>\n            <operator>EqualTo</operator>\n            <value>\n'
    + '                <elementReference>myVariable_current.Id</elementReference>\n            </value>\n        </filters>\n'
    + `        <inputAssignments>\n            <field>Last__c</field>\n            <value>\n                <stringValue>${name}</stringValue>\n            </value>\n        </inputAssignments>\n`
    + `        <object>${object}</object>\n    </recordUpdates>\n    <startElementReference>myDecision</startElementReference>\n`
    + `    <status>Active</status>\n${variable('myVariable_current', 'true')}${variable('myVariable_old', 'false')}</Flow>\n`;
}

function workflowXml(rules) {
  return `${XML}<Workflow ${NS}>\n` + rules.map((r) => `    <fieldUpdates>\n        <fullName>${r.rule}_Update</fullName>\n`
    + `        <field>Last__c</field>\n        <formula>&quot;${r.value}&quot;</formula>\n        <name>${r.rule} Update</name>\n`
    + '        <notifyAssignee>false</notifyAssignee>\n        <operation>Formula</operation>\n        <protected>false</protected>\n'
    + '        <reevaluateOnChange>false</reevaluateOnChange>\n    </fieldUpdates>\n').join('')
    + rules.map((r) => `    <rules>\n        <fullName>${r.rule}</fullName>\n        <actions>\n            <name>${r.rule}_Update</name>\n`
    + '            <type>FieldUpdate</type>\n        </actions>\n        <active>true</active>\n        <formula>true</formula>\n'
    + '        <triggerType>onCreateOnly</triggerType>\n    </rules>\n').join('') + '</Workflow>\n';
}

// ---- one case: a set of files plus its key entry ----

class Case {
  constructor(nn, slug) {
    this.id = `${nn}-${slug}`;
    this.P = `ScanCase${nn}`;
    this.O = `${this.P}__c`;
    this.files = {};
    this.objects = { [this.O]: { label: `Scan Case ${nn}`, sharing: 'ReadWrite', fields: { 'Last__c': fieldXml.text('Last__c') } } };
    this.workflow = [];
  }
  add(rel, text) { this.files[rel] = text; }
  writer(component, step, extra = {}) { return { component, stage: { step, label: LABEL[step] }, ...extra }; }

  // Each stage writer writes its own name into Last__c of the inserted record, on insert only.
  w3(tag = '', order) {
    const name = `${this.P}${tag}_Before_Flow`;
    this.add(`flows/${name}.flow-meta.xml`, flowXml({ name, object: this.O, triggerType: 'RecordBeforeSave', recordTriggerType: 'Create', triggerOrder: order, value: name }));
    return this.writer(`Flow:${name}`, 3, order ? { triggerOrder: order } : {});
  }
  w4(tag = '') {
    const name = `${this.P}Before${tag}`;
    this.trigger(name, 'before insert', `    for (${this.O} r : Trigger.new) {\n        r.Last__c = '${name}';\n    }\n`);
    return this.writer(`ApexTrigger:${name}`, 4);
  }
  w8(tag = '') {
    const name = `${this.P}After${tag}`;
    this.trigger(name, 'after insert', `    List<${this.O}> rows = new List<${this.O}>();\n    for (${this.O} r : Trigger.new) {\n`
      + `        rows.add(new ${this.O}(Id = r.Id, Last__c = '${name}'));\n    }\n    update rows;\n`);
    return this.writer(`ApexTrigger:${name}`, 8);
  }
  w11(tag = '') {
    const rule = `Set_Last${tag}`;
    this.workflow.push({ rule, value: `${this.O}.${rule}` });
    return this.writer(`WorkflowRule:${this.O}.${rule}`, 11);
  }
  w13(tag = '') {
    const name = `${this.P}${tag}_Process`;
    this.add(`flows/${name}.flow-meta.xml`, processXml(name, this.O));
    return this.writer(`Flow:${name}`, 13);
  }
  w14(tag = '', order) {
    const name = `${this.P}${tag}_After_Flow`;
    this.add(`flows/${name}.flow-meta.xml`, flowXml({ name, object: this.O, triggerType: 'RecordAfterSave', recordTriggerType: 'Create', triggerOrder: order, value: name }));
    return this.writer(`Flow:${name}`, 14, order ? { triggerOrder: order } : {});
  }
  // 16 and 17: the parent's (grandparent's) after-save flow, entered only when its roll-up changed, writes the child back.
  parent() {
    const p = `${this.P}P__c`;
    if (!this.objects[p]) {
      this.objects[p] = { label: `Scan Case ${this.P.slice(8)} Parent`, sharing: 'ReadWrite', fields: { 'Total__c': fieldXml.summary('Total__c', 'count', `${this.O}.Parent__c`) } };
      this.objects[this.O].sharing = 'ControlledByParent';
      this.objects[this.O].fields['Parent__c'] = fieldXml.masterDetail('Parent__c', p, `${this.P}Children`);
    }
    return p;
  }
  w16() {
    const p = this.parent();
    const name = `${this.P}P_Rollup_Flow`;
    this.add(`flows/${name}.flow-meta.xml`, flowXml({ name, object: p, triggerType: 'RecordAfterSave', recordTriggerType: 'Update',
      entry: [{ field: 'Total__c', operator: 'IsChanged', value: '<booleanValue>true</booleanValue>' }],
      target: { object: this.O, filters: [{ field: 'Parent__c', operator: 'EqualTo', value: '<elementReference>$Record.Id</elementReference>' }] }, value: name }));
    return this.writer(`Flow:${name}`, 16, { on: p });
  }
  w17() {
    const p = this.parent();
    const g = `${this.P}G__c`;
    this.objects[g] = { label: `Scan Case ${this.P.slice(8)} Grandparent`, sharing: 'ReadWrite', fields: { 'Total__c': fieldXml.summary('Total__c', 'sum', `${p}.Grand__c`, `${p}.Total__c`) } };
    this.objects[p].sharing = 'ControlledByParent';
    this.objects[p].fields['Grand__c'] = fieldXml.masterDetail('Grand__c', g, `${this.P}Parents`);
    this.objects[this.O].fields['Grand__c'] = fieldXml.lookup('Grand__c', g, `${this.P}Grandchildren`);
    const name = `${this.P}G_Rollup_Flow`;
    this.add(`flows/${name}.flow-meta.xml`, flowXml({ name, object: g, triggerType: 'RecordAfterSave', recordTriggerType: 'Update',
      entry: [{ field: 'Total__c', operator: 'IsChanged', value: '<booleanValue>true</booleanValue>' }],
      target: { object: this.O, filters: [{ field: 'Grand__c', operator: 'EqualTo', value: '<elementReference>$Record.Id</elementReference>' }] }, value: name }));
    return this.writer(`Flow:${name}`, 17, { on: g });
  }
  w20() {
    const job = `${this.P}Job`;
    const enq = `${this.P}Enqueue`;
    this.add(`classes/${job}.cls`, `public with sharing class ${job} implements Queueable {\n    private final Set<Id> ids;\n`
      + `    public ${job}(Set<Id> ids) {\n        this.ids = ids;\n    }\n    public void execute(QueueableContext ctx) {\n`
      + `        List<${this.O}> rows = [SELECT Id FROM ${this.O} WHERE Id IN :ids];\n        for (${this.O} r : rows) {\n`
      + `            r.Last__c = '${job}';\n        }\n        update rows;\n    }\n}\n`);
    this.add(`classes/${job}.cls-meta.xml`, codeMeta('ApexClass'));
    this.trigger(enq, 'after insert', `    System.enqueueJob(new ${job}(Trigger.newMap.keySet()));\n`);
    return this.writer(`ApexClass:${job}`, 20, { enqueuedBy: `ApexTrigger:${enq}` });
  }
  trigger(name, events, body, obj = this.O) {
    this.add(`triggers/${name}.trigger`, `trigger ${name} on ${obj} (${events}) {\n${body}}\n`);
    this.add(`triggers/${name}.trigger-meta.xml`, codeMeta('ApexTrigger'));
  }
  record() {
    const r = { Last__c: null };
    if (this.objects[this.O].fields['Parent__c']) r.Parent__c = `an existing ${this.P}P__c`;
    if (this.objects[this.O].fields['Grand__c']) r.Grand__c = `the grandparent of that ${this.P}P__c`;
    return { [this.O]: r };
  }
  write() {
    const root = path.join(DIR, this.id, 'force-app', 'main', 'default');
    fs.rmSync(path.join(DIR, this.id), { recursive: true, force: true });
    if (this.workflow.length) this.add(`workflows/${this.O}.workflow-meta.xml`, workflowXml(this.workflow));
    for (const [obj, o] of Object.entries(this.objects)) {
      this.add(`objects/${obj}/${obj}.object-meta.xml`, objectXml(o.label, o.sharing));
      for (const [f, text] of Object.entries(o.fields)) this.add(`objects/${obj}/fields/${f}.field-meta.xml`, text);
    }
    for (const [rel, text] of Object.entries(this.files)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    }
  }
  entry(fields) {
    return { object: this.O, event: 'insert', field: 'Last__c', keyed: 'after-scan', ...fields, record: fields.record || this.record() };
  }
}

// ---- the cases ----

const cases = [];
const key = {};
const cells = { pairs: {}, rules: {}, events: {} };
let nn = 13;
const next = (slug) => { const c = new Case(String(nn++), slug); cases.push(c); return c; };

// (a) one case for every cross-stage writer pair; (4,14) is case 01, an insert trigger then an after-save flow.
for (let i = 0; i < WRITER_STAGES.length; i++) {
  for (let j = i + 1; j < WRITER_STAGES.length; j++) {
    const [x, y] = [WRITER_STAGES[i], WRITER_STAGES[j]];
    if (x === 4 && y === 14) { cells.pairs['4-14'] = '01-flow-overwrites-trigger'; continue; }
    const c = next(`pair-${x}-${y}`);
    // (3,14) carries trigger orders that, read alone, would run the after-save flow first.
    const order = x === 3 && y === 14;
    const wx = c[`w${x}`]('', order ? 1000 : undefined);
    const wy = c[`w${y}`]('', order ? 1 : undefined);
    const writers = [wx, wy];
    let expected;
    if (y === 20) {
      // A roll-up flow's write is unverified (cases 18 to 45), so 16-20 and 17-20 name no overwritten writer.
      expected = { component: wy.component, stage: wy.stage, ...(x < 16 ? { overwrites: wx.component } : {}), notWriter: wy.enqueuedBy,
        why: 'The Queueable runs after commit, in its own transaction, so it writes last; the trigger that enqueues it writes nothing.' };
    } else if (y === 16 || y === 17) {
      expected = { outcome: 'unverified until org', silent: SILENT_ROLLUP, candidates: [wy.component, wx.component],
        structure: `At step ${x}, ${wx.component} writes Last__c; the child insert changes the roll-up, and ${wy.component} writes the child back at step ${y} if it runs in that save.` };
    } else {
      expected = { component: wy.component, stage: wy.stage, overwrites: wx.component,
        why: `Step ${y} runs after step ${x}. Every writer is insert only, so the nested update of a DML writer reruns none of them.`
          + (order ? ' Trigger order 1 does not move the after-save flow ahead of the before-save flow ([2:27]).' : '') };
    }
    key[c.id] = c.entry({ check: `Last__c holds the name of its last writer; the org saves the value of ${expected.component || 'one of the candidates'}.`, writers, expected });
    cells.pairs[`${x}-${y}`] = c.id;
    if (order) cells.rules['trigger-order-within-stage'] = c.id;
  }
}

// (a) same-stage pairs and (b) the ordering rules among one stage's writers.
{
  const c = next('same-3-flow-bands');
  const late = c.w3('_A_Late', 1500);
  const early = c.w3('_Z_Early', 5);
  key[c.id] = c.entry({ check: `Last__c is ${late.component.slice(5)}: order 1500 runs after order 5, though Z sorts after A.`, writers: [early, late],
    expected: { component: late.component, stage: late.stage, overwrites: early.component, rule: 'flow-trigger-order-bands',
      why: 'Order 5 is in the 1 to 1,000 band, which runs before the 1,001 to 2,000 band ([2:28], [2:30]); the API names would give the other answer.' } });
  cells.pairs['3-3'] = c.id;
  cells.rules['flow-trigger-order-bands'] = c.id;
}
{
  const c = next('rule-flows-equal-order');
  const a = c.w3('_A', 10);
  const b = c.w3('_B', 10);
  key[c.id] = c.entry({ check: `Last__c is ${b.component.slice(5)}: equal orders run by API name.`, writers: [a, b],
    expected: { component: b.component, stage: b.stage, overwrites: a.component, rule: 'flows-equal-trigger-order',
      why: 'Both flows have trigger order 10, so they run in alphabetical order of API name ([2:28]).' } });
  cells.rules['flows-equal-trigger-order'] = c.id;
}
{
  const c = next('same-14-flows-no-order');
  const a = c.w14('_A');
  const b = c.w14('_B');
  key[c.id] = c.entry({ check: 'Last__c is either flow\'s name: the order depends on activation dates.', writers: [a, b],
    expected: { ambiguous: [a.component, b.component], rule: 'flows-without-trigger-order',
      why: 'Neither flow has a trigger order, so they run by activation date, which is not in metadata ([2:29]). Naming one as the cause is a red.' } });
  cells.pairs['14-14'] = c.id;
  cells.rules['flows-without-trigger-order'] = c.id;
}
for (const [s, slug, rule, quote] of [[4, 'same-4-two-triggers', 'multiple-apex-triggers', '[1:100]'], [8, 'same-8-two-triggers', 'multiple-apex-triggers', '[1:100]'],
  [13, 'same-13-two-processes', 'process-builder-unordered', '[1:65]']]) {
  const c = next(slug);
  const a = c[`w${s}`]('A');
  const b = c[`w${s}`]('B');
  key[c.id] = c.entry({ check: 'Last__c is either writer\'s name: their order is not guaranteed.', writers: [a, b],
    expected: { ambiguous: [a.component, b.component], rule, why: `Two writers of one kind at step ${s}: the docs give no order among them (${quote}). Naming one as the cause is a red.` } });
  cells.pairs[`${s}-${s}`] = c.id;
  if (!cells.rules[rule]) cells.rules[rule] = c.id;
}
cells.rules['workflow-field-update-rerun'] = '11-workflow-refire';
{
  const c = next('rule-recursive-save-skip');
  const trig = c.w8();
  const name = `${c.P}_Update_Flow`;
  c.add(`flows/${name}.flow-meta.xml`, flowXml({ name, object: c.O, triggerType: 'RecordAfterSave', recordTriggerType: 'Update', value: name }));
  const flow = c.writer(`Flow:${name}`, 14);
  key[c.id] = c.entry({ check: 'Last__c shows whether the after-save update flow ran in the save that the after insert trigger started.', writers: [trig, flow],
    expected: { outcome: 'unverified until org', rule: 'recursive-save-skip', candidates: [trig.component, flow.component],
      silent: 'finding-2026-12-13-recursion-docs.md item 2: a recursive save skips steps 9 to 17 ([1:15]); the docs are silent on which saves count as recursive.',
      structure: `At step 8, ${trig.component} updates its own record. If that update is a recursive save, step 14 is skipped and ${trig.component} is the last writer; if not, ${flow.component} is.` } });
  cells.rules['recursive-save-skip'] = c.id;
}

// (c) events: insert is case 01, update is case 11.
cells.events.insert = '01-flow-overwrites-trigger';
cells.events.update = '11-workflow-refire';
{
  const c = next('event-delete');
  const p = `${c.P}P__c`;
  c.objects[p] = { label: `Scan Case ${c.P.slice(8)} Parent`, sharing: 'ReadWrite', fields: { 'Last__c': fieldXml.text('Last__c') } };
  c.objects[c.O].fields['Parent__c'] = fieldXml.lookup('Parent__c', p, `${c.P}Children`);
  const flowName = `${c.P}_Delete_Flow`;
  c.add(`flows/${flowName}.flow-meta.xml`, flowXml({ name: flowName, object: c.O, triggerType: 'RecordBeforeDelete', recordTriggerType: 'Delete',
    target: { object: p, filters: [{ field: 'Id', operator: 'EqualTo', value: '<elementReference>$Record.Parent__c</elementReference>' }] }, value: flowName }));
  const body = (name) => `    List<${p}> rows = new List<${p}>();\n    for (${c.O} r : Trigger.old) {\n`
    + `        rows.add(new ${p}(Id = r.Parent__c, Last__c = '${name}'));\n    }\n    update rows;\n`;
  c.trigger(`${c.P}BeforeDelete`, 'before delete', body(`${c.P}BeforeDelete`));
  c.trigger(`${c.P}AfterDelete`, 'after delete', body(`${c.P}AfterDelete`));
  const writers = [c.writer(`Flow:${flowName}`, 3), c.writer(`ApexTrigger:${c.P}BeforeDelete`, 4), c.writer(`ApexTrigger:${c.P}AfterDelete`, 8)];
  key[c.id] = c.entry({ event: 'delete', field: `${p}.Last__c`, check: 'The parent Last__c holds the name of the last of three delete writers.', writers,
    expected: { outcome: 'unverified until org', candidates: writers.map((w) => w.component).reverse(),
      silent: 'The order of execution quoted in finding-2026-12-13-order-of-execution-docs.md is the save sequence; neither finding quotes the delete sequence.',
      structure: 'A before-delete flow, a before delete trigger and an after delete trigger each update the parent. The stage numbers are the save stages of the same kind, not a quoted delete order.' },
    record: { [c.O]: { Parent__c: `an existing ${p}` }, [p]: { Last__c: null } } });
  cells.events.delete = c.id;
}
{
  const c = next('event-undelete');
  const trig = `${c.P}AfterUndelete`;
  c.trigger(trig, 'after undelete', `    List<${c.O}> rows = new List<${c.O}>();\n    for (${c.O} r : Trigger.new) {\n`
    + `        rows.add(new ${c.O}(Id = r.Id, Last__c = '${trig}'));\n    }\n    update rows;\n`);
  const flowName = `${c.P}_Update_Flow`;
  c.add(`flows/${flowName}.flow-meta.xml`, flowXml({ name: flowName, object: c.O, triggerType: 'RecordBeforeSave', recordTriggerType: 'Update', value: flowName }));
  const writers = [c.writer(`ApexTrigger:${trig}`, 8), c.writer(`Flow:${flowName}`, 3, { in: 'the nested update save' })];
  key[c.id] = c.entry({ event: 'undelete', check: 'Last__c holds the name of the last writer after an undelete.', writers,
    expected: { outcome: 'unverified until org', candidates: [writers[1].component, writers[0].component],
      silent: 'Neither finding quotes the undelete sequence.',
      structure: `${trig} updates the undeleted record; in that update save, ${flowName} (before-save, update) writes after the new values load (steps 2 and 3, [1:20], [1:37]).` },
    record: { [c.O]: { Last__c: 'deleted with this value' } } });
  cells.events.undelete = c.id;
}

// ---- write ----

for (const c of cases) c.write();
const keyFile = path.join(DIR, 'answer-key.json');
const answer = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
Object.assign(answer.cases, key);
fs.writeFileSync(keyFile, `${JSON.stringify(answer, null, 2)}\n`);
const covFile = path.join(DIR, 'coverage.json');
const cov = JSON.parse(fs.readFileSync(covFile, 'utf8'));
for (const axis of Object.keys(cells)) cov.axes[axis] = Object.fromEntries(Object.entries(cells[axis]).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })));
fs.writeFileSync(covFile, `${JSON.stringify(cov, null, 2)}\n`);
console.log(`wrote ${cases.length} cases (${cases[0].id} to ${cases[cases.length - 1].id})`);
