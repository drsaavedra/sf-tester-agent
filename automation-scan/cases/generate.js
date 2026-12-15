'use strict';

// Writes the ordering cases (13 and up) and their key entries and coverage cells, keyed after the scan
// existed. Run: node automation-scan/cases/generate.js. Keeps every other key entry and the recursion axis.
const fs = require('node:fs');
const path = require('node:path');

const DIR = __dirname;
const STAGES = JSON.parse(fs.readFileSync(path.join(DIR, '..', 'stages.json'), 'utf8'));
const LABEL = Object.fromEntries(STAGES.stages.map((s) => [s.step, s.label]));
const WRITER_STAGES = [3, 4, 8, 11, 13, 14, 16, 17, 20];
const SILENT_ROLLUP = 'Salesforce docs: the docs say the parent and grandparent go '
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
  longText: (name) => `${XML}<CustomField ${NS}>\n    <fullName>${name}</fullName>\n    <label>${name.replace('__c', '')}</label>\n`
    + '    <length>32768</length>\n    <type>LongTextArea</type>\n    <visibleLines>3</visibleLines>\n</CustomField>\n',
  number: (name) => `${XML}<CustomField ${NS}>\n    <fullName>${name}</fullName>\n    <label>${name.replace('__c', '')}</label>\n`
    + '    <precision>18</precision>\n    <scale>0</scale>\n    <type>Number</type>\n</CustomField>\n',
  summary: (name, op, key, summed) => `${XML}<CustomField ${NS}>\n    <fullName>${name}</fullName>\n    <label>Total</label>\n`
    + (summed ? `    <summarizedField>${summed}</summarizedField>\n` : '')
    + `    <summaryForeignKey>${key}</summaryForeignKey>\n    <summaryOperation>${op}</summaryOperation>\n`
    + '    <type>Summary</type>\n</CustomField>\n',
};

const vrXml = (name, formula) => `${XML}<ValidationRule ${NS}>\n    <fullName>${name}</fullName>\n    <active>true</active>\n`
  + `    <errorConditionFormula>${formula}</errorConditionFormula>\n    <errorMessage>${name.replace(/_/g, ' ')}</errorMessage>\n</ValidationRule>\n`;

const codeMeta = (tag) => `${XML}<${tag} ${NS}>\n    <apiVersion>66.0</apiVersion>\n    <status>Active</status>\n</${tag}>\n`;

// A record-triggered flow that writes Last__c = value (or assign) on $Record or, given target, on the rows it filters.
// trace appends the flow's name to Trace__c; a formula assignment becomes a <formulas> element.
function flowXml({ name, object, triggerType, recordTriggerType, triggerOrder, entry, entryLogic = 'and', changedToMeet, target, value, assign, trace }) {
  const filters = (list) => list.map((f) => `        <filters>\n            <field>${f.field}</field>\n`
    + `            <operator>${f.operator}</operator>\n            <value>\n                ${f.value}\n`
    + '            </value>\n        </filters>\n').join('');
  const assignXml = (field, v) => `        <inputAssignments>\n            <field>${field}</field>\n            <value>\n                ${v}\n            </value>\n        </inputAssignments>\n`;
  const formulas = [];
  let assigns = '';
  for (const a of assign || [{ field: 'Last__c', value }]) {
    if (!a.formula) { assigns += assignXml(a.field, `<stringValue>${a.value}</stringValue>`); continue; }
    formulas.push([`${a.field.replace('__c', '')}Value`, a.formula]);
    assigns += assignXml(a.field, `<elementReference>${a.field.replace('__c', '')}Value</elementReference>`);
  }
  if (trace) {
    formulas.push(['TraceValue', `{!$Record.Trace__c} &amp; &quot;|${name}&quot;`]);
    assigns += assignXml('Trace__c', '<elementReference>TraceValue</elementReference>');
  }
  const update = target
    ? `        <filterLogic>and</filterLogic>\n${filters(target.filters)}${assigns}        <object>${target.object}</object>\n`
    : `${assigns}        <inputReference>$Record</inputReference>\n`;
  return `${XML}<Flow ${NS}>\n    <apiVersion>66.0</apiVersion>\n`
    + formulas.map(([n, e]) => `    <formulas>\n        <name>${n}</name>\n        <dataType>String</dataType>\n        <expression>${e}</expression>\n    </formulas>\n`).join('')
    + `    <interviewLabel>${name} {!$Flow.CurrentDateTime}</interviewLabel>\n    <label>${name.replace(/_/g, ' ')}</label>\n`
    + '    <processMetadataValues>\n        <name>BuilderType</name>\n        <value>\n            <stringValue>LightningFlowBuilder</stringValue>\n        </value>\n    </processMetadataValues>\n'
    + '    <processType>AutoLaunchedFlow</processType>\n    <recordUpdates>\n        <name>Write_Fields</name>\n        <label>Write Fields</label>\n'
    + `        <locationX>176</locationX>\n        <locationY>252</locationY>\n${update}    </recordUpdates>\n`
    + '    <start>\n        <locationX>50</locationX>\n        <locationY>0</locationY>\n'
    + '        <connector>\n            <targetReference>Write_Fields</targetReference>\n        </connector>\n'
    + (changedToMeet ? '        <doesRequireRecordChangedToMeetCriteria>true</doesRequireRecordChangedToMeetCriteria>\n' : '')
    + (entry ? `        <filterLogic>${entryLogic}</filterLogic>\n${filters(entry).replace(/^ {8}/gm, '        ')}` : '')
    + `        <object>${object}</object>\n        <recordTriggerType>${recordTriggerType}</recordTriggerType>\n`
    + `        <triggerType>${triggerType}</triggerType>\n    </start>\n    <status>Active</status>\n`
    + (triggerOrder ? `    <triggerOrder>${triggerOrder}</triggerOrder>\n` : '') + '</Flow>\n';
}

// A Process Builder process (processType Workflow) on create that updates the record that started it;
// given condition, it runs on create and edit when condition.field equals condition.value.
function processXml(name, object, condition) {
  const pmv = (n, v) => `    <processMetadataValues>\n        <name>${n}</name>\n        <value>\n            ${v}\n        </value>\n    </processMetadataValues>\n`;
  const variable = (n, out) => `    <variables>\n        <name>${n}</name>\n        <dataType>SObject</dataType>\n        <isCollection>false</isCollection>\n`
    + `        <isInput>true</isInput>\n        <isOutput>${out}</isOutput>\n        <objectType>${object}</objectType>\n    </variables>\n`;
  return `${XML}<Flow ${NS}>\n    <apiVersion>49.0</apiVersion>\n    <decisions>\n        <name>myDecision</name>\n        <label>myDecision</label>\n`
    + '        <locationX>50</locationX>\n        <locationY>0</locationY>\n        <defaultConnectorLabel>default</defaultConnectorLabel>\n'
    + '        <rules>\n            <name>myRule_1</name>\n            <conditionLogic>and</conditionLogic>\n            <conditions>\n'
    + `                <leftValueReference>myVariable_current.${condition ? condition.field : 'Id'}</leftValueReference>\n`
    + `                <operator>${condition ? 'EqualTo' : 'IsNull'}</operator>\n                <rightValue>\n`
    + `                    ${condition ? `<stringValue>${condition.value}</stringValue>` : '<booleanValue>false</booleanValue>'}\n                </rightValue>\n            </conditions>\n`
    + '            <connector>\n                <targetReference>myRule_1_A1</targetReference>\n            </connector>\n'
    + '            <label>Always</label>\n        </rules>\n    </decisions>\n'
    + `    <interviewLabel>${name}-1_InterviewLabel</interviewLabel>\n    <label>${name.replace(/_/g, ' ')}</label>\n`
    + pmv('ObjectType', `<stringValue>${object}</stringValue>`)
    + pmv('ObjectVariable', '<elementReference>myVariable_current</elementReference>')
    + pmv('OldObjectVariable', '<elementReference>myVariable_old</elementReference>')
    + pmv('TriggerType', `<stringValue>${condition ? 'onAllChanges' : 'onCreateOnly'}</stringValue>`)
    + '    <processType>Workflow</processType>\n    <recordUpdates>\n        <name>myRule_1_A1</name>\n        <label>Set Last</label>\n'
    + '        <locationX>100</locationX>\n        <locationY>200</locationY>\n        <filterLogic>and</filterLogic>\n'
    + '        <filters>\n            <field>Id</field>\n            <operator>EqualTo</operator>\n            <value>\n'
    + '                <elementReference>myVariable_current.Id</elementReference>\n            </value>\n        </filters>\n'
    + `        <inputAssignments>\n            <field>Last__c</field>\n            <value>\n                <stringValue>${name}</stringValue>\n            </value>\n        </inputAssignments>\n`
    + `        <object>${object}</object>\n    </recordUpdates>\n    <startElementReference>myDecision</startElementReference>\n`
    + `    <status>Active</status>\n${variable('myVariable_current', 'true')}${variable('myVariable_old', 'false')}</Flow>\n`;
}

// A rule's optional field, criteria, triggerType and time (a 1 hour time trigger) default to the ordering cases' values.
function workflowXml(rules) {
  const action = (r, pad) => `${pad}<actions>\n${pad}    <name>${r.rule}_Update</name>\n${pad}    <type>FieldUpdate</type>\n${pad}</actions>\n`;
  return `${XML}<Workflow ${NS}>\n` + rules.map((r) => `    <fieldUpdates>\n        <fullName>${r.rule}_Update</fullName>\n`
    + `        <field>${r.field || 'Last__c'}</field>\n        <formula>&quot;${r.value}&quot;</formula>\n        <name>${r.rule} Update</name>\n`
    + '        <notifyAssignee>false</notifyAssignee>\n        <operation>Formula</operation>\n        <protected>false</protected>\n'
    + '        <reevaluateOnChange>false</reevaluateOnChange>\n'
    + (r.targetObject ? `        <targetObject>${r.targetObject}</targetObject>\n` : '') + '    </fieldUpdates>\n').join('')
    + rules.map((r) => `    <rules>\n        <fullName>${r.rule}</fullName>\n${r.time ? '' : action(r, '        ')}`
    + `        <active>true</active>\n        <formula>${r.criteria || 'true'}</formula>\n`
    + `        <triggerType>${r.triggerType || 'onCreateOnly'}</triggerType>\n`
    + (r.time ? `        <workflowTimeTriggers>\n${action(r, '            ')}            <timeLength>1</timeLength>\n`
      + '            <workflowTimeTriggerUnit>Hours</workflowTimeTriggerUnit>\n        </workflowTimeTriggers>\n' : '')
    + '    </rules>\n').join('') + '</Workflow>\n';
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
      this.add(`objects/${obj}/${obj}.object-meta.xml`, o.xml || objectXml(o.label, o.sharing));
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
const cells = { pairs: {}, rules: {}, events: {}, recursion: {} };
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
      silent: 'Salesforce docs: a recursive save skips steps 9 to 17; the docs are silent on which saves count as recursive.',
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
      silent: 'The order of execution quoted from the Salesforce order of execution page is the save sequence; neither docs page quotes the delete sequence.',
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
      silent: 'Neither docs page quotes the undelete sequence.',
      structure: `${trig} updates the undeleted record; in that update save, ${flowName} (before-save, update) writes after the new values load (steps 2 and 3, [1:20], [1:37]).` },
    record: { [c.O]: { Last__c: 'deleted with this value' } } });
  cells.events.undelete = c.id;
}

// (d) recursion cases. Every writer writes its name into Last__c and appends it to Trace__c,
// so the org run reads the last writer and the sequence. Each key entry carries recursion: entry, path, closingEdge.
const SILENT_RECURSIVE = 'Salesforce docs: a recursive save skips steps 9 to 17; the docs are silent on which saves count as recursive.';
const SILENT_REENTRY = 'Salesforce docs: the docs are silent on whether an after-save flow runs again on a second update of the same record in one transaction.';
const DEPTH = 'The save fails on the stack depth limit of 16 for triggers fired recursively by insert, update or delete (Salesforce docs); the error text is on neither docs page.';
const unverified = (silent, candidates, structure, extra = {}) => ({ outcome: 'unverified until org', silent, candidates, structure, ...extra });
const traceOf = (v, name) => `(${v}.Trace__c == null ? '' : ${v}.Trace__c) + '|${name}'`;
const indent = (s) => s.replace(/^(?=.)/gm, '    ');

function rnext(slug) {
  const c = next(slug);
  c.objects[c.O].fields['Trace__c'] = fieldXml.longText('Trace__c');
  return c;
}
function rkey(c, cell, fields) {
  key[c.id] = c.entry(fields);
  cells.recursion[cell] = fields.outOfScope ? `not covered: ${fields.outOfScope}` : c.id;
}
// An Apex trigger body that updates each record it fires for with its own name.
const selfUpdate = (c, name) => `    List<${c.O}> rows = new List<${c.O}>();\n    for (${c.O} r : Trigger.new) {\n`
  + `        rows.add(new ${c.O}(Id = r.Id, Last__c = '${name}', Trace__c = ${traceOf('r', name)}));\n    }\n    update rows;\n`;
// Apex that queries the records of ids and updates each one with the given stamp.
const stampRows = (c, stamp, ids) => `    List<${c.O}> rows = [SELECT Id, Trace__c FROM ${c.O} WHERE Id IN :${ids}];\n    for (${c.O} r : rows) {\n`
  + `        r.Last__c = '${stamp}';\n        r.Trace__c = ${traceOf('r', stamp)};\n    }\n    update rows;\n`;
// A before trigger body that sets each record's fields in place.
const setInPlace = (c, name, extra = '') => `    for (${c.O} r : Trigger.new) {\n${extra}        r.Last__c = '${name}';\n        r.Trace__c = ${traceOf('r', name)};\n    }\n`;
function guardClass(c, name, decl) {
  c.add(`classes/${name}.cls`, `public with sharing class ${name} {\n    ${decl}\n}\n`);
  c.add(`classes/${name}.cls-meta.xml`, codeMeta('ApexClass'));
  return `ApexClass:${name}`;
}
// A child object B with a lookup Parent__c to the case object, for the two-object cycles.
function childObject(c) {
  const b = `${c.P}B__c`;
  c.objects[b] = { label: `Scan Case ${c.P.slice(8)} B`, sharing: 'ReadWrite', fields: { 'Last__c': fieldXml.text('Last__c'), 'Trace__c': fieldXml.longText('Trace__c'),
    'Parent__c': fieldXml.lookup('Parent__c', c.O, `${c.P}Bs`) } };
  return b;
}
const toChildren = (c, b) => ({ object: b, filters: [{ field: 'Parent__c', operator: 'EqualTo', value: '<elementReference>$Record.Id</elementReference>' }] });
const toParent = (c) => ({ object: c.O, filters: [{ field: 'Id', operator: 'EqualTo', value: '<elementReference>$Record.Parent__c</elementReference>' }] });
function flow(c, name, object, triggerType, recordTriggerType, opts = {}) {
  c.add(`flows/${name}.flow-meta.xml`, flowXml({ name, object, triggerType, recordTriggerType, value: name, trace: true, ...opts }));
  return `Flow:${name}`;
}
function parentTriggerToChildren(c, b, name) {
  c.trigger(name, 'after update', `    List<${b}> rows = [SELECT Id, Trace__c FROM ${b} WHERE Parent__c IN :Trigger.newMap.keySet()];\n`
    + `    for (${b} r : rows) {\n        r.Last__c = '${name}';\n        r.Trace__c = ${traceOf('r', name)};\n    }\n    update rows;\n`);
  return `ApexTrigger:${name}`;
}
const cycleRecord = (c, b) => ({ [c.O]: { Last__c: 'start', Trace__c: null }, [b]: { Parent__c: `the updated ${c.O}` } });

{
  const c = rnext('after-trigger-self-update-no-guard');
  const t = `${c.P}AfterSelf`;
  c.trigger(t, 'after insert, after update', selfUpdate(c, t));
  const w = c.writer(`ApexTrigger:${t}`, 8);
  rkey(c, 'after-trigger-self-update-no-guard', { check: 'The insert fails; Trace__c, if a debug log shows it, counts the runs.', writers: [w],
    recursion: { entry: `insert of one ${c.O}`, path: [w.component, w.component], closingEdge: { from: w.component, to: w.component, by: 'update of its own record in after update' } },
    expected: { component: w.component, stage: w.stage, fails: DEPTH, why: 'Each after update run updates the same record again, which fires the trigger again; nothing stops it.' } });
}
for (const [slug, records] of [['after-trigger-self-update-static-guard', 1], ['static-guard-past-200-records', 201]]) {
  const c = rnext(slug);
  const g = `${c.P}Guard`;
  const guard = guardClass(c, g, 'public static Boolean ran = false;');
  const t = `${c.P}AfterSelf`;
  c.trigger(t, 'after insert, after update', `    if (!${g}.ran) {\n        ${g}.ran = true;\n${indent(selfUpdate(c, t))}    }\n`);
  const w = c.writer(`ApexTrigger:${t}`, 8, { guard });
  const recursion = { entry: `insert of ${records} ${c.O} record${records > 1 ? 's in one DML statement' : ''}`, path: [w.component, w.component],
    closingEdge: { from: w.component, to: w.component, by: 'update of its own record; the static guard stops the second run' } };
  const expected = records === 1
    ? { component: w.component, stage: w.stage, guard, trace: `|${t} once`,
      why: 'The nested update fires the trigger again, which finds the guard set and writes nothing. Statics hold for the whole transaction ([1:99] states it for a partial-success re-fire).' }
    : { blindSpot: guard, ...unverified('Neither docs page states how many records one trigger run receives; a public report of this bug reports runs of 200 with the guard set by the first.',
      [w.component], `The guard is set in the first trigger run. If the platform splits 201 records into runs of 200 and 1, record 201 is not updated: its Last__c stays empty.`) };
  rkey(c, slug, { check: records === 1 ? `Last__c is ${t} and Trace__c holds it once.` : 'Record 201 holds Last__c or not.', writers: [w], recursion, expected,
    record: { [c.O]: { Last__c: null, Trace__c: null, count: records } } });
}
{
  const c = rnext('after-save-flow-self-update');
  const f = flow(c, `${c.P}_After_Flow`, c.O, 'RecordAfterSave', 'CreateAndUpdate');
  const t = `${c.P}BeforeUpdate`;
  c.trigger(t, 'before update', setInPlace(c, t));
  const wf = c.writer(f, 14);
  const wt = c.writer(`ApexTrigger:${t}`, 4, { in: 'the save of the flow update' });
  rkey(c, 'after-save-flow-self-update', { check: 'Last__c and Trace__c show whether the flow ran again in the save its own update started.', writers: [wf, wt],
    recursion: { entry: `insert of one ${c.O}`, path: [f, wt.component, f], closingEdge: { from: f, to: f, by: 'update of $Record' } },
    expected: unverified(`${SILENT_RECURSIVE} ${SILENT_REENTRY}`, [wt.component, f],
      `On insert, ${f} (step 14) updates its own record; in that save ${wt.component} (step 4) writes Last__c. If the save is recursive, steps 9 to 17 are skipped ([1:15]) and the trigger is last; if the flow runs again, it loops.`,
      { rule: 'recursive-save-skip' }) });
}
{
  const c = rnext('workflow-refire-trigger-and-flow');
  const f = flow(c, `${c.P}_Before_Flow`, c.O, 'RecordBeforeSave', 'CreateAndUpdate');
  const ww = c.w11();
  const t = `${c.P}BeforeUpdate`;
  c.trigger(t, 'before update', setInPlace(c, t));
  const wt = c.writer(`ApexTrigger:${t}`, 11, { rerunBy: ww.component });
  rkey(c, 'workflow-refire-trigger-and-flow', { check: `Last__c is ${t}; Trace__c is |${f.slice(5)}|${t}.`, writers: [c.writer(f, 3), ww, wt],
    recursion: { entry: `insert of one ${c.O}`, path: [ww.component, wt.component], closingEdge: { from: ww.component, to: wt.component, by: 'the workflow field update reruns before update triggers once ([1:61])' } },
    expected: { component: wt.component, stage: wt.stage, overwrites: ww.component, notWriter: f,
      why: 'The field update reruns the before update trigger one more time ([1:61]); flows are not run again ([1:60]), so the before-save flow on create and update writes only at step 3.' } });
}
for (const [slug, kinds] of [['two-object-cycle-trigger-to-flow', ['trigger', 'flow']], ['two-object-cycle-flow-to-flow', ['flow', 'flow']],
  ['two-object-cycle-trigger-to-trigger', ['trigger', 'trigger']], ['cycle-stopped-by-entry-criteria', ['flow', 'flow']]]) {
  const c = rnext(slug);
  const b = childObject(c);
  const stopped = slug === 'cycle-stopped-by-entry-criteria';
  const bName = kinds[1] === 'flow' ? `${c.P}B_After_Flow` : `${c.P}BAfter`;
  const a = kinds[0] === 'trigger' ? parentTriggerToChildren(c, b, `${c.P}After`)
    : flow(c, `${c.P}_After_Flow`, c.O, 'RecordAfterSave', 'Update', { target: toChildren(c, b),
      ...(stopped ? { entry: [{ field: 'Last__c', operator: 'NotEqualTo', value: `<stringValue>${bName}</stringValue>` }] } : {}) });
  let back;
  if (kinds[1] === 'flow') back = flow(c, bName, b, 'RecordAfterSave', 'Update', { target: toParent(c) });
  else {
    c.trigger(bName, 'after update', `    List<${c.O}> rows = new List<${c.O}>();\n    for (${b} r : Trigger.new) {\n`
      + `        rows.add(new ${c.O}(Id = r.Parent__c, Last__c = '${bName}', Trace__c = ${traceOf('r', bName)}));\n    }\n    update rows;\n`, b);
    back = `ApexTrigger:${bName}`;
  }
  const step = (id) => (id.startsWith('Flow:') ? 14 : 8);
  const wa = c.writer(a, step(a), { on: c.O, writes: `${b}.Last__c` });
  const wb = c.writer(back, step(back), { on: b });
  const recursion = { entry: `update of one ${c.O} with one ${b} child`, path: [a, back, a],
    closingEdge: stopped ? { from: back, to: a, by: `update of the parent ${c.O}`, stoppedBy: `entry criteria of ${a.slice(5)}: Last__c not equal to ${bName}` }
      : { from: back, to: a, by: `update of the parent ${c.O}` } };
  let expected;
  if (stopped) expected = { component: back, stage: wb.stage, on: b,
    why: `${a.slice(5)} updates the child; ${bName} updates the parent with Last__c ${bName}, so ${a.slice(5)}'s entry criteria are false and the cycle stops. Nothing else writes the parent's Last__c.` };
  else if (kinds.every((k) => k === 'trigger')) expected = { component: back, stage: wb.stage, on: b, fails: DEPTH,
    why: `${a.slice(12)} updates the child, ${bName} updates the parent, which fires ${a.slice(12)} again; nothing stops it.` };
  else expected = unverified(`${SILENT_REENTRY} The docs state a trigger depth of 16 ([2:28]) and no flow depth.`, [back, a],
    `The cycle: ${a} updates the child, ${back} updates the parent, which fires ${a} again. Whether the flow runs again in the nested save, and which limit ends the cycle, the org run settles.`);
  rkey(c, slug, { event: 'update', check: stopped ? `The parent Last__c is ${bName} and its Trace__c is |${a.slice(5)}|${bName}.` : 'The update fails, or Trace__c shows each pass of the cycle.',
    writers: [wa, wb], recursion, expected, record: cycleRecord(c, b) });
}
{
  const c = rnext('partial-success-refire-static-not-reset');
  const g = `${c.P}Guard`;
  const guard = guardClass(c, g, 'public static Boolean ran = false;');
  const t = `${c.P}BeforeInsert`;
  c.trigger(t, 'before insert', `    if (!${g}.ran) {\n        ${g}.ran = true;\n${indent(setInPlace(c, t))}    }\n`);
  const vr = `${c.O}.Block_Fail_Name`;
  c.add(`objects/${c.O}/validationRules/Block_Fail_Name.validationRule-meta.xml`, vrXml('Block_Fail_Name', 'Name = &quot;FAIL&quot;'));
  const w = c.writer(`ApexTrigger:${t}`, 4, { guard });
  rkey(c, 'partial-success-refire-static-not-reset', { check: 'The saved row holds Last__c or not.', writers: [w],
    recursion: { entry: `Database.insert of two ${c.O} rows with allOrNone false, one named FAIL`, path: [w.component, `ValidationRule:${vr}`, w.component],
      closingEdge: { from: `ValidationRule:${vr}`, to: w.component, by: 'a partial-success DML fires triggers again on the retry ([1:99])' } },
    expected: unverified('[1:99] says triggers fire again on the retry and statics are not reset; the docs are silent on whether a field set in the first attempt survives into the retry.',
      [w.component], `The first attempt sets the guard and Last__c on both rows; the rule fails the FAIL row; the retry finds the guard set and writes nothing.`, { guard }),
    record: { [c.O]: { rows: ['OK', 'FAIL'], Last__c: null } } });
}
{
  const c = rnext('depth-past-16');
  const g = `${c.P}Counter`;
  const guard = guardClass(c, g, 'public static Integer level = 0;');
  const t = `${c.P}AfterSelf`;
  c.trigger(t, 'after insert, after update', `    ${g}.level++;\n    if (${g}.level <= 20) {\n${indent(selfUpdate(c, t))}    }\n`);
  const w = c.writer(`ApexTrigger:${t}`, 8, { guard });
  rkey(c, 'depth-past-16', { check: 'The insert fails before the counter reaches 20.', writers: [w],
    recursion: { entry: `insert of one ${c.O}`, path: [w.component, w.component], closingEdge: { from: w.component, to: w.component, by: 'update of its own record while the counter is 20 or less' } },
    expected: { component: w.component, stage: w.stage, guard, fails: DEPTH, why: 'The counter allows 20 levels, more than the limit of 16.' } });
}

// (d) the recursion shapes that public reports of these bugs name, one block each.
{ // a workflow field update reruns the trigger and a change check against Trigger.old passes twice
  const c = rnext('wfu-refire-stale-trigger-old-duplicate');
  c.objects[c.O].fields['Status__c'] = fieldXml.text('Status__c');
  c.objects[c.O].fields['Count__c'] = fieldXml.number('Count__c');
  c.workflow.push({ rule: 'Set_Last', value: `${c.O}.Set_Last`, triggerType: 'onAllChanges' });
  const ww = c.writer(`WorkflowRule:${c.O}.Set_Last`, 11);
  const t = `${c.P}BeforeUpdate`;
  c.trigger(t, 'before update', `    for (${c.O} r : Trigger.new) {\n        if (r.Status__c != Trigger.oldMap.get(r.Id).Status__c) {\n`
    + `            r.Count__c = (r.Count__c == null ? 0 : r.Count__c) + 1;\n            r.Last__c = '${t}';\n            r.Trace__c = ${traceOf('r', t)};\n        }\n    }\n`);
  const wt = c.writer(`ApexTrigger:${t}`, 4);
  rkey(c, 'wfu-refire-stale-trigger-old-duplicate', { event: 'update', field: 'Count__c', check: 'Count__c is 1 or 2 after one Status__c change.', writers: [wt, ww],
    recursion: { entry: `update of Status__c on one ${c.O}`, path: [wt.component, ww.component, wt.component],
      closingEdge: { from: ww.component, to: wt.component, by: 'the workflow field update reruns before update triggers once ([1:61])' } },
    expected: unverified(`[1:61] says the update triggers run once more; neither docs page says what Trigger.old holds in that run (a public report of this bug).`, [wt.component],
      `The trigger counts a Status__c change against Trigger.old. The field update reruns it; if Trigger.old still holds the value before the save, it counts twice and Last__c is the trigger's, not the rule's.`),
    record: { [c.O]: { Status__c: 'Old', Count__c: 0, Last__c: null, change: { Status__c: 'New' } } } });
}
cells.recursion['process-builder-evaluate-multiple-times'] = `not covered: the shape in a public report of this bug needs the Process Builder setting "evaluate a record multiple times", whose metadata shape no source read for these cases gives; keying it from memory would key a guess, and new processes may not deploy (README).`;
{ // several after-save flows each update the triggering record, with no trigger order
  const c = rnext('after-save-flows-each-update-record');
  const fa = flow(c, `${c.P}_A_After_Flow`, c.O, 'RecordAfterSave', 'CreateAndUpdate');
  const fb = flow(c, `${c.P}_B_After_Flow`, c.O, 'RecordAfterSave', 'CreateAndUpdate');
  rkey(c, 'after-save-flows-each-update-record', { check: 'Last__c is either flow\'s name; Trace__c shows how many times each ran.', writers: [c.writer(fa, 14), c.writer(fb, 14)],
    recursion: { entry: `insert of one ${c.O}`, path: [fa, fb], closingEdge: { from: fa, to: fa, by: 'update of $Record; whether either flow runs again is silent' } },
    expected: { ambiguous: [fa, fb], rule: 'flows-without-trigger-order', silent: SILENT_REENTRY,
      why: 'Neither flow has a trigger order, so they run by activation date, which is not in metadata ([2:29]). Naming one as the cause is a red.' } });
}
{ // "only when updated to meet" with an OR whose one branch was already true
  const c = rnext('entry-criteria-updated-to-meet-or');
  c.objects[c.O].fields['One__c'] = fieldXml.text('One__c');
  c.objects[c.O].fields['Two__c'] = fieldXml.text('Two__c');
  const f = flow(c, `${c.P}_After_Flow`, c.O, 'RecordAfterSave', 'Update', { entryLogic: 'or', changedToMeet: true,
    entry: ['One__c', 'Two__c'].map((field) => ({ field, operator: 'IsNull', value: '<booleanValue>false</booleanValue>' })) });
  rkey(c, 'entry-criteria-updated-to-meet-or', { event: 'update', check: 'Last__c holds the flow\'s name only if it ran.', writers: [c.writer(f, 14)],
    recursion: { entry: `update that sets Two__c on one ${c.O} whose One__c is already set`, path: [f], closingEdge: 'none: no cycle; the entry criteria decide whether the flow runs' },
    expected: unverified(`Neither docs page states how "only when a record is updated to meet the condition requirements" treats an OR whose one branch was already true (a public report of this bug).`,
      [f], 'One__c was already set, so the OR was already true before the update. If the flow requires the record to change to meet it, the flow does not run and Last__c stays empty.',
      { criteria: 'unverified until org' }),
    record: { [c.O]: { One__c: 'set', Two__c: null, Last__c: null, change: { Two__c: 'set' } } } });
}
{ // a framework guard set only after the handler's update
  const c = rnext('framework-guard-set-after-actions');
  const h = `${c.P}Handler`;
  c.add(`classes/${h}.cls`, `public with sharing class ${h} {\n    public static Set<Id> processed = new Set<Id>();\n`
    + `    public static void run(List<${c.O}> records) {\n        List<${c.O}> rows = new List<${c.O}>();\n        for (${c.O} r : records) {\n`
    + `            if (!processed.contains(r.Id)) {\n                rows.add(new ${c.O}(Id = r.Id, Last__c = '${h}', Trace__c = ${traceOf('r', h)}));\n            }\n        }\n`
    + `        update rows;\n        for (${c.O} r : records) {\n            processed.add(r.Id);\n        }\n    }\n}\n`);
  c.add(`classes/${h}.cls-meta.xml`, codeMeta('ApexClass'));
  const t = `${c.P}After`;
  c.trigger(t, 'after insert, after update', `    ${h}.run(Trigger.new);\n`);
  const w = c.writer(`ApexClass:${h}`, 8, { via: `ApexTrigger:${t}` });
  rkey(c, 'framework-guard-set-after-actions', { check: 'The insert fails on the depth limit though the handler has a guard.', writers: [w],
    recursion: { entry: `insert of one ${c.O}`, path: [`ApexTrigger:${t}`, w.component, `ApexTrigger:${t}`],
      closingEdge: { from: w.component, to: `ApexTrigger:${t}`, by: 'update of its own record before the guard set holds the id' } },
    expected: { component: w.component, stage: w.stage, guard: w.component, fails: DEPTH,
      why: `The handler adds the ids to its guard set only after its update, so each nested after update run finds the set empty and updates again (a public report of this bug).` } });
}
{ // a static counter keeps counting across Bulk API batches
  const c = rnext('static-counter-across-bulk-batches');
  const g = `${c.P}Counter`;
  const guard = guardClass(c, g, 'public static Integer runs = 0;');
  const t = `${c.P}BeforeInsert`;
  c.trigger(t, 'before insert', `    ${g}.runs++;\n    if (${g}.runs <= 5) {\n${indent(setInPlace(c, t))}    }\n`);
  const w = c.writer(`ApexTrigger:${t}`, 4, { guard });
  rkey(c, 'static-counter-across-bulk-batches', { check: 'Rows of the later batches hold Last__c or not.', writers: [w],
    recursion: { entry: `Bulk API load of 2,000 ${c.O} rows in batches of 200`, path: [w.component], closingEdge: 'none: no cycle; the counter is the guard a later batch trips' },
    expected: { blindSpot: guard, ...unverified(`Neither docs page states whether static variables reset between Bulk API batches (a public report of this bug says they do not).`,
      [w.component], 'If the counter is not reset per batch, trigger runs after the fifth write nothing, and those rows keep an empty Last__c.') },
    record: { [c.O]: { count: 2000, Last__c: null } } });
}
{ // bulk flow interviews write one parent; the last interview wins
  const c = rnext('bulk-interviews-last-wins-on-parent');
  const p = `${c.P}P__c`;
  c.objects[p] = { label: `Scan Case ${c.P.slice(8)} Parent`, sharing: 'ReadWrite', fields: { 'Last__c': fieldXml.text('Last__c'), 'Trace__c': fieldXml.longText('Trace__c') } };
  c.objects[c.O].fields['Parent__c'] = fieldXml.lookup('Parent__c', p, `${c.P}Children`);
  const name = `${c.P}_After_Flow`;
  const f = flow(c, name, c.O, 'RecordAfterSave', 'Create', { target: { object: p, filters: [{ field: 'Id', operator: 'EqualTo', value: '<elementReference>$Record.Parent__c</elementReference>' }] },
    assign: [{ field: 'Last__c', formula: `&quot;${name}:&quot; &amp; {!$Record.Name}` }] });
  rkey(c, 'bulk-interviews-last-wins-on-parent', { field: `${p}.Last__c`, check: 'The parent Last__c names the flow and one of the two children.', writers: [c.writer(f, 14, { on: c.O })],
    recursion: { entry: `insert of two ${c.O} rows of one parent in one DML statement`, path: [f, f], closingEdge: 'none: no cycle; two interviews of one flow write one parent' },
    expected: { component: f, stage: { step: 14, label: LABEL[14] }, interview: `unverified until org: which child's interview writes last (a public report of this bug).` },
    record: { [c.O]: { rows: ['Child A', 'Child B'], Parent__c: `one existing ${p}` }, [p]: { Last__c: null } } });
}
{ // a before-save flow reads a field the before trigger sets
  const c = rnext('before-save-flow-reads-before-trigger-field');
  c.objects[c.O].fields['Code__c'] = fieldXml.text('Code__c');
  const t = `${c.P}BeforeInsert`;
  c.trigger(t, 'before insert', setInPlace(c, t, `        r.Code__c = '${t}';\n`));
  const f = flow(c, `${c.P}_Before_Flow`, c.O, 'RecordBeforeSave', 'Create', { entry: [{ field: 'Code__c', operator: 'EqualTo', value: `<stringValue>${t}</stringValue>` }] });
  rkey(c, 'before-save-flow-reads-before-trigger-field', { check: `Last__c is ${t}; Trace__c is |${t}.`, writers: [c.writer(`ApexTrigger:${t}`, 4)],
    recursion: { entry: `insert of one ${c.O} with Code__c empty`, path: [f, `ApexTrigger:${t}`], closingEdge: 'none: no cycle; the flow reads a field before the trigger writes it' },
    expected: { component: `ApexTrigger:${t}`, stage: { step: 4, label: LABEL[4] }, notWriter: f,
      why: 'Step 3 runs before step 4 ([1:37], [1:39]), so the flow\'s entry criteria read Code__c before the trigger sets it, and are false.' },
    record: { [c.O]: { Code__c: null, Last__c: null } } });
}
{ // an after-save flow makes a process's condition true after the process ran
  const c = rnext('after-save-flow-makes-process-condition-true');
  c.objects[c.O].fields['Code__c'] = fieldXml.text('Code__c');
  const name = `${c.P}_After_Flow`;
  const f = flow(c, name, c.O, 'RecordAfterSave', 'Create', { assign: [{ field: 'Code__c', value: name }, { field: 'Last__c', value: name }] });
  const pr = `${c.P}_Process`;
  c.add(`flows/${pr}.flow-meta.xml`, processXml(pr, c.O, { field: 'Code__c', value: name }));
  rkey(c, 'after-save-flow-makes-process-condition-true', { check: 'Last__c shows whether the process ran after the flow set Code__c.', writers: [c.writer(f, 14), c.writer(`Flow:${pr}`, 13)],
    recursion: { entry: `insert of one ${c.O}`, path: [`Flow:${pr}`, f, `Flow:${pr}`], closingEdge: { from: f, to: `Flow:${pr}`, by: 'update of $Record that makes the process condition true' } },
    expected: unverified(`${SILENT_RECURSIVE} Processes are not run again after a workflow field update ([1:60]); the docs are silent on a flow update.`, [f, `Flow:${pr}`],
      'The process (step 13) runs before the flow (step 14) and finds Code__c empty. The flow then updates the record ([1:74]); the process writes only if that save runs step 13, which a recursive save skips ([1:15]).') });
}
{ // time-based workflow actions and a static guard
  const c = rnext('time-based-workflow-static-guard');
  c.objects[c.O].fields['Status__c'] = fieldXml.text('Status__c');
  c.workflow.push({ rule: 'Mark_Due', field: 'Status__c', value: 'Due', time: true });
  const g = `${c.P}Guard`;
  const guard = guardClass(c, g, 'public static Boolean ran = false;');
  const t = `${c.P}BeforeUpdate`;
  c.trigger(t, 'before update', `    if (!${g}.ran) {\n        ${g}.ran = true;\n${indent(setInPlace(c, t))}    }\n`);
  const w = c.writer(`ApexTrigger:${t}`, 4, { guard, startedBy: `WorkflowRule:${c.O}.Mark_Due` });
  rkey(c, 'time-based-workflow-static-guard', { event: 'update', check: 'Every record the time trigger updates holds Last__c, or only the first.', writers: [w],
    recursion: { entry: `insert of 50 ${c.O} rows; one hour later the time trigger sets Status__c`, path: [`WorkflowRule:${c.O}.Mark_Due`, w.component],
      closingEdge: 'none: no cycle; the guard set by the first record may block the rest of one time-trigger run' },
    expected: { blindSpot: guard, ...unverified(`Neither docs page states whether time-based actions update records in one batch or one by one in a transaction (a public report of this bug).`,
      [w.component], 'If the time trigger updates the records one DML at a time in one transaction, the guard set by the first blocks the rest.') },
    record: { [c.O]: { count: 50, Status__c: null, Last__c: null } } });
}
{ // a flow update reruns custom validation rules, where a workflow field update does not
  const c = rnext('flow-update-reruns-validation-rules');
  const f = flow(c, `${c.P}_After_Flow`, c.O, 'RecordAfterSave', 'Create');
  c.add(`objects/${c.O}/validationRules/Block_Flow_Value.validationRule-meta.xml`, vrXml('Block_Flow_Value', `Last__c = &quot;${f.slice(5)}&quot;`));
  const vr = `ValidationRule:${c.O}.Block_Flow_Value`;
  rkey(c, 'flow-update-reruns-validation-rules', { check: 'The insert fails with the Block Flow Value error.', writers: [c.writer(f, 14)],
    recursion: { entry: `insert of one ${c.O}`, path: [f, vr], closingEdge: { from: f, to: vr, by: 'update of $Record sends the record through save again ([1:74])' } },
    expected: { component: vr, stage: { step: 5, label: LABEL[5] }, triggeredBy: f,
      why: 'The flow\'s update sends the record through the save again ([1:74]); step 5 runs custom validation rules ([1:41]) and a recursive save skips only steps 9 to 17 ([1:15]), so the rule sees the flow\'s value and blocks the save. After a workflow field update it would not run again ([1:60]).' } });
}
{ // a before-save flow runs in the save an after-save flow's update starts; a later after-save flow reads the record
  const c = rnext('before-save-flow-rerun-in-after-save-resave');
  c.objects[c.O].fields['Seen__c'] = fieldXml.text('Seen__c');
  const n1 = `${c.P}_1_After_Flow`;
  const f1 = flow(c, n1, c.O, 'RecordAfterSave', 'Create', { triggerOrder: 1 });
  const f2 = flow(c, `${c.P}_2_Before_Flow`, c.O, 'RecordBeforeSave', 'Update', { entry: [{ field: 'Last__c', operator: 'EqualTo', value: `<stringValue>${n1}</stringValue>` }] });
  const n3 = `${c.P}_3_After_Flow`;
  const f3 = flow(c, n3, c.O, 'RecordAfterSave', 'Create', { triggerOrder: 2, assign: [{ field: 'Seen__c', formula: `&quot;${n3} saw &quot; &amp; {!$Record.Last__c}` }] });
  rkey(c, 'before-save-flow-rerun-in-after-save-resave', { field: 'Seen__c', check: `Seen__c names the Last__c value ${n3} read.`,
    outOfScope: `the check asks which value ${n3} read, not which component wrote Seen__c: that flow is its only writer, and the scan names writers, not values read.`,
    writers: [c.writer(f1, 14), c.writer(f2, 3, { in: 'the save of the first flow update' }), c.writer(f3, 14)],
    recursion: { entry: `insert of one ${c.O}`, path: [f1, f2, f3], closingEdge: { from: f1, to: f2, by: 'update of $Record starts a save in which the before-save update flow runs' } },
    expected: unverified(`${SILENT_REENTRY} Neither docs page says which record values a later after-save flow reads after an earlier one updated the record (a public report of this bug).`,
      [f2, f1], `If ${n3} reads the record as the nested save left it, Seen__c names ${f2.slice(5)}; if it reads the first save's values, ${n1}.`) });
}

// (d) cross-object and async recursion, and the shapes of it that public reports name.
const ASYNC = 'Neither docs page gives a limit on a chain of async jobs or on records updated by a callout; each pass is its own transaction.';
// An after update trigger on `on` that updates the `to` rows whose `link` holds one of its ids.
function cascadeTrigger(c, name, on, to, link, events = 'after update') {
  c.trigger(name, events, `    List<${to}> rows = [SELECT Id, Trace__c FROM ${to} WHERE ${link} IN :Trigger.newMap.keySet()];\n`
    + `    for (${to} r : rows) {\n        r.Last__c = '${name}';\n        r.Trace__c = ${traceOf('r', name)};\n    }\n    update rows;\n`, on);
  return `ApexTrigger:${name}`;
}
const tracked = (label, extra = {}) => ({ label, sharing: 'ReadWrite', fields: { 'Last__c': fieldXml.text('Last__c'), 'Trace__c': fieldXml.longText('Trace__c'), ...extra } });
{
  const c = rnext('three-object-cycle');
  const b = childObject(c);
  const x = `${c.P}C__c`;
  c.objects[x] = tracked(`Scan Case ${c.P.slice(8)} C`, { 'Parent__c': fieldXml.lookup('Parent__c', b, `${c.P}Cs`), 'Root__c': fieldXml.lookup('Root__c', c.O, `${c.P}Roots`) });
  const ta = cascadeTrigger(c, `${c.P}After`, c.O, b, 'Parent__c');
  const tb = cascadeTrigger(c, `${c.P}BAfter`, b, x, 'Parent__c');
  const n = `${c.P}CAfter`;
  c.trigger(n, 'after update', `    List<${c.O}> rows = new List<${c.O}>();\n    for (${x} r : Trigger.new) {\n`
    + `        rows.add(new ${c.O}(Id = r.Root__c, Last__c = '${n}', Trace__c = ${traceOf('r', n)}));\n    }\n    update rows;\n`, x);
  const tc = `ApexTrigger:${n}`;
  rkey(c, 'three-object-cycle', { event: 'update', check: 'The update fails, or Trace__c shows each pass of the cycle.',
    writers: [c.writer(ta, 8, { on: c.O, writes: `${b}.Last__c` }), c.writer(tb, 8, { on: b, writes: `${x}.Last__c` }), c.writer(tc, 8, { on: x })],
    recursion: { entry: `update of one ${c.O} with one ${b} child and one ${x} grandchild whose Root__c is that ${c.O}`, path: [ta, tb, tc, ta],
      closingEdge: { from: tc, to: ta, by: `update of the root ${c.O}` } },
    expected: { component: tc, stage: { step: 8, label: LABEL[8] }, on: x, fails: DEPTH, why: 'Three after update triggers update the next object; the third updates the first again; nothing stops it.' },
    record: { [c.O]: { Last__c: 'start', Trace__c: null }, [b]: { Parent__c: `the updated ${c.O}` }, [x]: { Parent__c: `that ${b}`, Root__c: `the updated ${c.O}` } } });
}
{
  const c = rnext('cycle-through-rollup');
  const p = c.parent();
  c.objects[c.O].fields['Amount__c'] = fieldXml.number('Amount__c');
  c.objects[p].fields['Total__c'] = fieldXml.summary('Total__c', 'sum', `${c.O}.Parent__c`, `${c.O}.Amount__c`);
  Object.assign(c.objects[p].fields, { 'Last__c': fieldXml.text('Last__c'), 'Trace__c': fieldXml.longText('Trace__c') });
  const f = flow(c, `${c.P}_After_Flow`, c.O, 'RecordAfterSave', 'CreateAndUpdate', { target: { object: p, filters: toParent(c).filters } });
  const n = `${c.P}PAfter`;
  c.trigger(n, 'after update', `    List<${c.O}> rows = [SELECT Id, Amount__c, Trace__c FROM ${c.O} WHERE Parent__c IN :Trigger.newMap.keySet()];\n`
    + `    for (${c.O} r : rows) {\n        r.Amount__c = (r.Amount__c == null ? 0 : r.Amount__c) + 1;\n        r.Last__c = '${n}';\n`
    + `        r.Trace__c = ${traceOf('r', n)};\n    }\n    update rows;\n`, p);
  const tp = `ApexTrigger:${n}`;
  rkey(c, 'cycle-through-rollup', { check: 'The insert fails, or the child Trace__c shows each pass of the cycle.',
    writers: [c.writer(f, 14, { writes: `${p}.Last__c` }), c.writer(tp, 16, { on: p, writes: `${c.O}.Amount__c` })],
    recursion: { entry: `insert of one ${c.O} under an existing ${p}`, path: [f, `Field:${p}.Total__c`, tp, f],
      closingEdge: { from: tp, to: f, by: `update of the children's Amount__c, which also changes the roll-up ${p}.Total__c ([1:80])` } },
    expected: unverified(`${SILENT_ROLLUP} ${SILENT_REENTRY}`, [tp],
      `The child flow updates the parent, and the roll-up re-saves it ([1:80]); the parent trigger raises each child's Amount__c, which changes the roll-up again. Whether the nested saves run the flow and the roll-up (a recursive save skips steps 9 to 17, [1:15]) the org run settles.`) });
}
{
  const c = rnext('grandparent-rollup-chain');
  const p = c.parent();
  const g = `${c.P}G__c`;
  c.objects[g] = tracked(`Scan Case ${c.P.slice(8)} Grandparent`, { 'Total__c': fieldXml.summary('Total__c', 'sum', `${p}.Grand__c`, `${p}.Total__c`) });
  c.objects[p].sharing = 'ControlledByParent';
  c.objects[p].fields['Grand__c'] = fieldXml.masterDetail('Grand__c', g, `${c.P}Parents`);
  const n = `${c.P}GBeforeUpdate`;
  c.trigger(n, 'before update', `    for (${g} r : Trigger.new) {\n        if (r.Total__c != Trigger.oldMap.get(r.Id).Total__c) {\n`
    + `            r.Last__c = '${n}';\n            r.Trace__c = ${traceOf('r', n)};\n        }\n    }\n`, g);
  const t = `ApexTrigger:${n}`;
  rkey(c, 'grandparent-rollup-chain', { field: `${g}.Last__c`, check: `The grandparent's Last__c is ${n} or empty.`, writers: [c.writer(t, 17, { on: g })],
    recursion: { entry: `insert of one ${c.O} under a ${p} under a ${g}`, path: [`Field:${p}.Total__c`, `Field:${g}.Total__c`, t],
      closingEdge: 'none: no cycle; a chain from the child to the grandparent through two roll-ups ([1:80], [1:82])' },
    expected: unverified(SILENT_ROLLUP, [t], `The insert changes ${p}.Total__c (step 16), whose save changes ${g}.Total__c (step 17, [1:82]); if the grandparent's triggers run in that save, ${n} writes Last__c.`),
    record: { [c.O]: { Last__c: null, Parent__c: `an existing ${p}` }, [p]: { Grand__c: `an existing ${g}` }, [g]: { Last__c: null } } });
}
{
  const c = rnext('cross-object-workflow-on-md-parent');
  const p = c.parent();
  Object.assign(c.objects[p].fields, { 'Last__c': fieldXml.text('Last__c'), 'Trace__c': fieldXml.longText('Trace__c') });
  c.workflow.push({ rule: 'Set_Parent_Last', value: `${c.O}.Set_Parent_Last`, targetObject: 'Parent__c' });
  const ww = c.writer(`WorkflowRule:${c.O}.Set_Parent_Last`, 11, { writes: `${p}.Last__c` });
  const n = `${c.P}PBeforeUpdate`;
  c.trigger(n, 'before update', setInPlace({ O: p }, n), p);
  const t = `ApexTrigger:${n}`;
  rkey(c, 'cross-object-workflow-on-md-parent', { field: `${p}.Last__c`, check: `The parent's Last__c is ${n} or ${c.O}.Set_Parent_Last.`, writers: [ww, c.writer(t, 16, { on: p })],
    recursion: { entry: `insert of one ${c.O} under an existing ${p}`, path: [ww.component, t], closingEdge: 'none: no cycle; a cross-object field update saves the master-detail parent once ([1:80])' },
    expected: unverified(SILENT_ROLLUP, [t, ww.component],
      `The child's workflow rule sets the parent's Last__c through the master-detail field; the parent goes through save ([1:80], "part of a cross-object workflow"). If its before update trigger runs in that save, ${n} is last; if not, the rule is.`),
    record: { [c.O]: { Last__c: null, Parent__c: `an existing ${p}` }, [p]: { Last__c: null, Trace__c: null } } });
}
// A Queueable that sets Last__c and Trace__c on the rows of ids.
function job(c, name, obj = c.O, after = '') {
  c.add(`classes/${name}.cls`, `public with sharing class ${name} implements Queueable {\n    private final Set<Id> ids;\n`
    + `    public ${name}(Set<Id> ids) {\n        this.ids = ids;\n    }\n    public void execute(QueueableContext ctx) {\n`
    + `        List<${obj}> rows = [SELECT Id, Trace__c FROM ${obj} WHERE Id IN :ids];\n        for (${obj} r : rows) {\n`
    + `            r.Last__c = '${name}';\n            r.Trace__c = ${traceOf('r', name)};\n        }\n        update rows;\n${after}    }\n}\n`);
  c.add(`classes/${name}.cls-meta.xml`, codeMeta('ApexClass'));
  return `ApexClass:${name}`;
}
{
  const c = rnext('queueable-re-enqueue-self-update');
  const j = job(c, `${c.P}Job`);
  const n = `${c.P}Enqueue`;
  c.trigger(n, 'after insert, after update', `    System.enqueueJob(new ${c.P}Job(Trigger.newMap.keySet()));\n`);
  const t = `ApexTrigger:${n}`;
  rkey(c, 'queueable-re-enqueue-self-update', { check: 'Trace__c shows how many jobs ran before the chain stopped, or that it did not stop.',
    writers: [c.writer(j, 20, { enqueuedBy: t })],
    recursion: { entry: `insert of one ${c.O}`, path: [t, j, t, j], closingEdge: { from: j, to: t, by: 'update of the record that enqueued it, in a new transaction' } },
    expected: unverified(ASYNC, [j], `Each job updates the record, whose after update trigger enqueues the next job; a static guard cannot stop it, since each job is a new transaction.`) });
}
{
  const c = rnext('platform-event-subscriber-update');
  const e = `${c.P}E__e`;
  c.objects[e] = { xml: `${XML}<CustomObject ${NS}>\n    <deploymentStatus>Deployed</deploymentStatus>\n    <eventType>HighVolume</eventType>\n`
    + `    <label>Scan Case ${c.P.slice(8)} Event</label>\n    <pluralLabel>Scan Case ${c.P.slice(8)} Events</pluralLabel>\n`
    + '    <publishBehavior>PublishAfterCommit</publishBehavior>\n</CustomObject>\n', fields: { 'Record_Id__c': fieldXml.text('Record_Id__c') } };
  const pub = `${c.P}Publish`;
  c.trigger(pub, 'after insert, after update', `    List<${e}> events = new List<${e}>();\n    for (${c.O} r : Trigger.new) {\n`
    + `        events.add(new ${e}(Record_Id__c = r.Id));\n    }\n    EventBus.publish(events);\n`);
  const sub = `${c.P}Subscriber`;
  c.trigger(sub, 'after insert', `    Set<Id> ids = new Set<Id>();\n    for (${e} ev : Trigger.new) {\n        ids.add((Id) ev.Record_Id__c);\n    }\n`
    + `    List<${c.O}> rows = [SELECT Id, Trace__c FROM ${c.O} WHERE Id IN :ids];\n    for (${c.O} r : rows) {\n`
    + `        r.Last__c = '${sub}';\n        r.Trace__c = ${traceOf('r', sub)};\n    }\n    update rows;\n`, e);
  const [tp, ts] = [`ApexTrigger:${pub}`, `ApexTrigger:${sub}`];
  rkey(c, 'platform-event-subscriber-update', { check: 'Trace__c shows how many times the subscriber ran.', writers: [c.writer(ts, 20, { on: e, publishedBy: tp })],
    recursion: { entry: `insert of one ${c.O}`, path: [tp, ts, tp], closingEdge: { from: ts, to: tp, by: `update of the publishing record, which publishes ${e} again` } },
    expected: unverified(`${ASYNC} Neither docs page covers platform event delivery.`, [ts],
      `The trigger publishes an event after commit; the subscriber, in its own transaction, updates the record, whose trigger publishes again.`) });
}
{ // two triggers each enqueue a Queueable that updates the record, so each wakes the other
  const c = rnext('two-trigger-queueable-ping-pong');
  c.objects[c.O].fields['Status__c'] = fieldXml.text('Status__c');
  const ja = job(c, `${c.P}AJob`);
  const jb = job(c, `${c.P}BJob`);
  const ta = `${c.P}AEnqueue`;
  const tb = `${c.P}BEnqueue`;
  c.trigger(ta, 'after update', `    System.enqueueJob(new ${c.P}AJob(Trigger.newMap.keySet()));\n`);
  c.trigger(tb, 'after update', `    System.enqueueJob(new ${c.P}BJob(Trigger.newMap.keySet()));\n`);
  rkey(c, 'two-trigger-queueable-ping-pong', { event: 'update', check: 'Trace__c shows the jobs alternating, and whether the chain stopped.',
    writers: [c.writer(ja, 20, { enqueuedBy: `ApexTrigger:${ta}` }), c.writer(jb, 20, { enqueuedBy: `ApexTrigger:${tb}` })],
    recursion: { entry: `update of Status__c on one ${c.O}`, path: [`ApexTrigger:${ta}`, ja, `ApexTrigger:${tb}`, jb],
      closingEdge: { from: jb, to: `ApexTrigger:${ta}`, by: 'update of the record in a new transaction' } },
    expected: { ambiguous: [ja, jb], ...unverified(`${ASYNC} A public report of this bug says it runs forever.`, [ja, jb],
      'Two after update triggers each enqueue a job that updates the record; each update enqueues two more. Both triggers on one event have no guaranteed order ([1:100]).') },
    record: { [c.O]: { Status__c: 'Old', Last__c: null, change: { Status__c: 'New' } } } });
}
cells.recursion['managed-package-trigger-refires-flow'] = `not covered: in a public report of this bug the writer is a managed package trigger, whose code is in no metadata folder a case can seed; to the scan it is an update with no visible writer, the blind spot case 10 keys.`;
{ // a parent after insert trigger inserts a child whose trigger updates the parent, so the parent's after update runs first
  const c = rnext('nested-after-update-before-after-insert');
  const b = childObject(c);
  const ins = `${c.P}AfterInsert`;
  c.trigger(ins, 'after insert', `    List<${b}> kids = new List<${b}>();\n    for (${c.O} r : Trigger.new) {\n        kids.add(new ${b}(Parent__c = r.Id));\n    }\n    insert kids;\n`
    + `    List<${c.O}> rows = [SELECT Id, Trace__c FROM ${c.O} WHERE Id IN :Trigger.newMap.keySet()];\n`
    + `    for (${c.O} r : rows) {\n        r.Last__c = '${ins}';\n        r.Trace__c = ${traceOf('r', ins)};\n    }\n    update rows;\n`);
  const bn = `${c.P}BAfterInsert`;
  c.trigger(bn, 'after insert', `    List<${c.O}> rows = new List<${c.O}>();\n    for (${b} r : Trigger.new) {\n`
    + `        rows.add(new ${c.O}(Id = r.Parent__c, Last__c = '${bn}'));\n    }\n    update rows;\n`, b);
  const up = `${c.P}AfterUpdate`;
  c.trigger(up, 'after update', `    if (!${c.P}Guard.ran) {\n        ${c.P}Guard.ran = true;\n${indent(selfUpdate(c, up))}    }\n`);
  const guard = guardClass(c, `${c.P}Guard`, 'public static Boolean ran = false;');
  const [ti, tbi, tu] = [`ApexTrigger:${ins}`, `ApexTrigger:${bn}`, `ApexTrigger:${up}`];
  rkey(c, 'nested-after-update-before-after-insert', { check: `Trace__c is |${up}|${ins}: the after update ran inside the after insert, before it finished.`,
    writers: [c.writer(ti, 8), c.writer(tbi, 8, { on: b }), c.writer(tu, 8, { guard })],
    recursion: { entry: `insert of one ${c.O}`, path: [ti, tbi, tu, ti], closingEdge: { from: tbi, to: tu, by: `update of the parent ${c.O} while its after insert trigger is still running` } },
    expected: { component: ti, stage: { step: 8, label: LABEL[8] }, guard,
      why: `${ins} inserts the child before it writes; ${bn} updates the parent, which runs ${up} (nested, guard set); then ${ins} resumes and writes last. Its query reads Trace__c after the nested update.` } });
  cells.rules['static-once-per-transaction'] = c.id;
}
{ // a trigger's future callout updates the same record through the REST API, so each update starts the next
  const c = rnext('async-callout-into-own-org-loop');
  const cls = `${c.P}Sync`;
  c.add(`classes/${cls}.cls`, `public with sharing class ${cls} {\n    @future(callout=true)\n    public static void push(Set<Id> ids) {\n`
    + `        for (Id i : ids) {\n            HttpRequest req = new HttpRequest();\n            req.setMethod('PATCH');\n`
    + `            req.setEndpoint('callout:${c.P}_Self/services/data/v66.0/sobjects/${c.O}/' + i);\n`
    + `            req.setHeader('Content-Type', 'application/json');\n            req.setBody('{"Last__c":"${cls}"}');\n            new Http().send(req);\n        }\n    }\n}\n`);
  c.add(`classes/${cls}.cls-meta.xml`, codeMeta('ApexClass'));
  const n = `${c.P}AfterUpdate`;
  c.trigger(n, 'after insert, after update', `    if (!System.isFuture()) {\n        ${cls}.push(Trigger.newMap.keySet());\n    }\n`);
  const [t, k] = [`ApexTrigger:${n}`, `ApexClass:${cls}`];
  rkey(c, 'async-callout-into-own-org-loop', { check: 'Last__c is the callout\'s value, and the debug logs show how many API updates ran.',
    writers: [c.writer(k, 20, { enqueuedBy: t, via: 'callout' })],
    recursion: { entry: `insert of one ${c.O}`, path: [t, k, t], closingEdge: { from: k, to: t, by: 'REST API PATCH of the same record, a new transaction in which System.isFuture() is false' } },
    expected: { blindSpot: k, ...unverified(`${ASYNC} The scan cannot see where the callout's endpoint writes (case 07).`, [k],
      `The future method's PATCH comes back as an API update; isFuture() is false there, so the trigger calls out again. Needs a named credential ${c.P}_Self that is not in the folder.`) } });
}
cells.recursion['two-org-sync-loop'] = `not covered: in a public report of this bug the loop closes in a second org's trigger, whose source is not in this org's metadata; from this org it is the callout blind spot of case 87.`;
{ // a flow on the object updates its child records of the same object, which run the same flow
  const c = rnext('same-object-hierarchy-cascade');
  c.objects[c.O].fields['Parent__c'] = fieldXml.lookup('Parent__c', c.O, `${c.P}Children`);
  const f = flow(c, `${c.P}_After_Flow`, c.O, 'RecordAfterSave', 'Update', { target: { object: c.O, filters: toChildren(c, c.O).filters } });
  rkey(c, 'same-object-hierarchy-cascade', { event: 'update', check: 'The grandchild\'s Trace__c names the flow, or is empty.', writers: [c.writer(f, 14)],
    recursion: { entry: `update of one ${c.O} with a child and a grandchild of the same object`, path: [f, f, f],
      closingEdge: { from: f, to: f, by: 'update of the child records, which run the same flow for the next level' } },
    expected: unverified(`${SILENT_RECURSIVE} ${SILENT_REENTRY}`, [f],
      `The flow updates the children ([1:74]: they go through save); if their save runs after-save flows (step 14, inside the 9 to 17 a recursive save skips), the grandchild is updated too.`),
    record: { [c.O]: { Last__c: null, Trace__c: null, levels: 3 } } });
}

// ---- cases for how the scan reads a trigger body: where a flag is set, where a write lands, a repeated DML ----
// `traceExact` is the whole Trace__c of the checked record, and its last stamp is what the key field holds.

{ // the flag is set after the guarded block, not in it: the first run still spends it
  const c = rnext('once-flag-set-outside-its-block');
  const g = `${c.P}Guard`;
  const guard = guardClass(c, g, 'public static Boolean done = false;');
  const once = `${c.P}BeforeOnce`;
  c.trigger(once, 'before insert, before update', `    if (!${g}.done) {\n${indent(setInPlace(c, once))}    }\n    ${g}.done = true;\n`);
  const ins = `${c.P}AfterInsert`;
  c.trigger(ins, 'after insert', selfUpdate(c, ins));
  const [wo, wi] = [c.writer(`ApexTrigger:${once}`, 4, { guard }), c.writer(`ApexTrigger:${ins}`, 8)];
  key[c.id] = c.entry({ check: `Last__c is ${ins} and Trace__c is |${once}|${ins}.`, writers: [wo, wi],
    expected: { component: wi.component, stage: wi.stage, overwrites: wo.component, guard, traceExact: `|${once}|${ins}`,
      why: `${once} writes at step 4 and then sets the flag. ${ins} updates the record at step 8; the before update run of ${once} in that save finds the flag set, since a static holds for the whole transaction ([3:44]), and writes nothing.` },
    record: { [c.O]: { Last__c: null, Trace__c: null, count: 1 } } });
}
{ // the inline update saves its write at that statement; a later update of the same object does not carry it
  const c = rnext('inline-dml-write-then-another-writer');
  c.objects[c.O].fields['Status__c'] = fieldXml.text('Status__c');
  const g = `${c.P}Guard`;
  const guard = guardClass(c, g, 'public static Boolean ran = false;');
  const inl = `${c.P}AfterInline`;
  c.trigger(inl, 'after insert', `    for (${c.O} r : Trigger.new) {\n        update new ${c.O}(Id = r.Id, Last__c = '${inl}', Trace__c = ${traceOf('r', inl)});\n`
    + `        update new ${c.O}(Id = r.Id, Status__c = 'Done');\n    }\n`);
  const up = `${c.P}BeforeUpdate`;
  c.trigger(up, 'before update', `    if (!${g}.ran) {\n        ${g}.ran = true;\n${indent(setInPlace(c, up))}    }\n`);
  const [wi, wu] = [c.writer(`ApexTrigger:${inl}`, 8), c.writer(`ApexTrigger:${up}`, 4, { guard, in: 'the save of the inline update' })];
  key[c.id] = c.entry({ check: `Last__c is ${up} and Trace__c is |${inl}|${up}.`, writers: [wi, wu],
    expected: { component: wu.component, stage: wu.stage, overwrites: wi.component, guard, traceExact: `|${inl}|${up}`,
      why: `The first inline update saves ${inl}'s value; in that save ${up} runs at step 4, after the new values load (step 2), and writes over it. The second inline update sets Status__c only, and the flag stops ${up} there ([3:44]), so nothing writes Last__c again.` },
    record: { [c.O]: { Last__c: null, Trace__c: null, Status__c: null, count: 1 } } });
}
// A parent object with a lookup Parent__c to it on the case object, and an after update trigger that writes its children.
function parentWithTrigger(c) {
  const p = `${c.P}P__c`;
  c.objects[p] = { label: `Scan Case ${c.P.slice(8)} Parent`, sharing: 'ReadWrite', fields: {} };
  c.objects[c.O].fields['Parent__c'] = fieldXml.lookup('Parent__c', p, `${c.P}Children`);
  return { p, back: cascadeTrigger(c, `${c.P}PAfter`, p, c.O, 'Parent__c'), record: { [c.O]: { Last__c: null, Trace__c: null, Parent__c: `an existing ${p}` } } };
}
const parentRows = (c, p, rows) => `    Set<Id> parentIds = new Set<Id>();\n    for (${c.O} r : ${rows}) {\n        parentIds.add(r.Parent__c);\n    }\n`
  + `    List<${p}> parents = [SELECT Id FROM ${p} WHERE Id IN :parentIds];\n`;
{ // both runs of the repeated DML start a save, and the second one writes last
  const c = rnext('same-dml-twice-with-a-dml-between');
  const { p, back, record } = parentWithTrigger(c);
  const n = `${c.P}AfterInsert`;
  c.trigger(n, 'after insert', `${parentRows(c, p, 'Trigger.new')}    update parents;\n`
    + `    List<${c.O}> rows = [SELECT Id, Trace__c FROM ${c.O} WHERE Id IN :Trigger.newMap.keySet()];\n`
    + `    for (${c.O} r : rows) {\n        r.Last__c = '${n}';\n        r.Trace__c = ${traceOf('r', n)};\n    }\n    update rows;\n    update parents;\n`);
  const [wi, wb] = [c.writer(`ApexTrigger:${n}`, 8), c.writer(back, 8, { on: p })];
  const b = back.slice(12);
  key[c.id] = c.entry({ check: `Last__c is ${b} and Trace__c is |${b}|${n}|${b}.`, writers: [wi, wb],
    expected: { component: back, stage: wb.stage, on: p, overwrites: wi.component, traceExact: `|${b}|${n}|${b}`,
      why: `${n} updates the parent, then its own record, then the same parent again. Each parent update is a save of its own, whose step 8 runs ${b}, which writes the children; the second one runs after ${n}'s own write.` }, record });
}
{ // the handler's DML runs before the new record is saved, so a trigger that looks the record up finds no row
  const c = rnext('before-handler-sets-new-rows-and-runs-dml');
  const { p, back, record } = parentWithTrigger(c);
  const h = `${c.P}Handler`;
  c.add(`classes/${h}.cls`, `public with sharing class ${h} {\n    public static void run(List<${c.O}> records) {\n`
    + indent(`${setInPlace(c, h).replace('Trigger.new', 'records')}${parentRows(c, p, 'records')}    update parents;\n`) + '    }\n}\n');
  c.add(`classes/${h}.cls-meta.xml`, codeMeta('ApexClass'));
  const t = `${c.P}BeforeInsert`;
  c.trigger(t, 'before insert', `    ${h}.run(Trigger.new);\n`);
  const [wh, wb] = [c.writer(`ApexClass:${h}`, 4, { via: `ApexTrigger:${t}` }), c.writer(back, 8, { on: p })];
  key[c.id] = c.entry({ check: `Last__c is ${h} and Trace__c is |${h}.`, writers: [wh, wb],
    expected: { component: wh.component, stage: wh.stage, notWriter: back, traceExact: `|${h}`,
      why: `${h} sets the new rows at step 4 ([1:39]) and then updates their parent. ${back.slice(12)} looks for the parent's children, but the new record is saved only at step 7 ([1:45]), so its query does not return it, and the value set at step 4 is the one saved.` }, record });
}

// ---- cases for which method of a class a write belongs to, and for which row it sets ----

{ // the class holds a callout, but in a method that nothing in this save calls
  const c = rnext('callout-off-the-write-path');
  const h = `${c.P}Handler`;
  c.add(`classes/${h}.cls`, `public with sharing class ${h} {\n    public static Integer ping() {\n        HttpRequest req = new HttpRequest();\n`
    + `        req.setEndpoint('callout:${c.P}_Service/ping');\n        req.setMethod('GET');\n        return new Http().send(req).getStatusCode();\n    }\n`
    + `    public static void stamp(Set<Id> ids) {\n${indent(stampRows(c, h, 'ids'))}    }\n}\n`);
  c.add(`classes/${h}.cls-meta.xml`, codeMeta('ApexClass'));
  const t = `${c.P}AfterInsert`;
  c.trigger(t, 'after insert', `    ${h}.stamp(Trigger.newMap.keySet());\n`);
  const w = c.writer(`ApexClass:${h}`, 8, { via: `ApexTrigger:${t}` });
  key[c.id] = c.entry({ check: `Last__c is ${h} and Trace__c is |${h}.`, writers: [w],
    expected: { component: w.component, stage: w.stage, traceExact: `|${h}`,
      why: `${t} calls ${h}.stamp at step 8, which updates the record. The class also has ping, which sends a callout, but no code in the folder calls it, so no HTTP response decides the value.` },
    record: { [c.O]: { Last__c: null, Trace__c: null, count: 1 } } });
}
{ // the constructor runs where the trigger says new, the execute method after commit; the trigger writes between them
  const c = rnext('queueable-constructor-and-execute-write');
  const j = `${c.P}Job`;
  c.add(`classes/${j}.cls`, `public with sharing class ${j} implements Queueable {\n    private final Set<Id> ids;\n    public ${j}(Set<Id> ids) {\n        this.ids = ids;\n`
    + `${indent(stampRows(c, `${j}:constructor`, 'ids'))}    }\n    public void execute(QueueableContext ctx) {\n${indent(stampRows(c, `${j}:execute`, 'ids'))}    }\n}\n`);
  c.add(`classes/${j}.cls-meta.xml`, codeMeta('ApexClass'));
  const n = `${c.P}Enqueue`;
  c.trigger(n, 'after insert', `    System.enqueueJob(new ${j}(Trigger.newMap.keySet()));\n${stampRows(c, n, 'Trigger.newMap.keySet()')}`);
  const t = `ApexTrigger:${n}`;
  const [wc, wt, we] = [c.writer(`ApexClass:${j}`, 8, { in: 'its constructor', via: t }), c.writer(t, 8), c.writer(`ApexClass:${j}`, 20, { in: 'execute', enqueuedBy: t })];
  key[c.id] = c.entry({ check: `Last__c is ${j}:execute. Trace__c is |${j}:constructor|${n}|${j}:execute if the constructor runs in the save.`, writers: [wc, wt, we],
    expected: { component: we.component, stage: we.stage, overwrites: wt.component, traceExact: `|${j}:constructor|${n}|${j}:execute`,
      silent: 'Salesforce docs: the Queueable Apex page does not say when the constructor runs. Its place in the trace is unverified until org; the last writer does not depend on it.',
      why: `${n} builds the job at step 8, so the constructor's update is part of the save, and then updates the record itself. The execute method runs after commit (step 20, [1:88]) and writes last.` },
    record: { [c.O]: { Last__c: null, Trace__c: null, count: 1 } } });
}
{ // the job writes nothing itself: its execute calls the @future method that does
  const c = rnext('future-called-from-queueable');
  const b = `${c.P}BeforeInsert`;
  c.trigger(b, 'before insert', setInPlace(c, b));
  const j = `${c.P}Job`;
  c.add(`classes/${j}.cls`, `public with sharing class ${j} implements Queueable {\n    private final Set<Id> ids;\n    public ${j}(Set<Id> ids) {\n        this.ids = ids;\n    }\n`
    + `    public void execute(QueueableContext ctx) {\n        stampLater(ids);\n    }\n    @future\n    public static void stampLater(Set<Id> ids) {\n${indent(stampRows(c, j, 'ids'))}    }\n}\n`);
  c.add(`classes/${j}.cls-meta.xml`, codeMeta('ApexClass'));
  const n = `${c.P}Enqueue`;
  c.trigger(n, 'after insert', `    System.enqueueJob(new ${j}(Trigger.newMap.keySet()));\n`);
  const [wb, wj] = [c.writer(`ApexTrigger:${b}`, 4), c.writer(`ApexClass:${j}`, 20, { in: 'stampLater, an @future method that execute calls', enqueuedBy: `ApexTrigger:${n}` })];
  key[c.id] = c.entry({ check: `Last__c is ${j} and Trace__c is |${b}|${j}.`, writers: [wb, wj],
    expected: { component: wj.component, stage: wj.stage, overwrites: wb.component, notWriter: wj.enqueuedBy, traceExact: `|${b}|${j}`,
      why: `${b} writes at step 4. The job runs after commit (step 20, [1:88]) and its execute calls stampLater, an @future method, which a queueable job may do (Salesforce docs, Execution Governors and Limits: "50 in queueable context"). stampLater updates the saved record in its own transaction, last.` },
    record: { [c.O]: { Last__c: null, Trace__c: null, count: 1 } } });
}
{ // the insert of another record of the same object runs a trigger that writes that record only
  const c = rnext('handler-sets-own-row-and-inserts-another');
  c.objects[c.O].fields['Status__c'] = fieldXml.text('Status__c');
  const b = `${c.P}BeforeInsert`;
  c.trigger(b, 'before insert', setInPlace(c, b));
  const h = `${c.P}Handler`;
  c.add(`classes/${h}.cls`, `public with sharing class ${h} {\n    public static void run(List<${c.O}> records) {\n        List<${c.O}> copies = new List<${c.O}>();\n`
    + `        for (${c.O} r : records) {\n            r.Last__c = '${h}';\n            r.Trace__c = ${traceOf('r', h)};\n`
    + `            ${c.O} copy = new ${c.O}();\n            copy.Last__c = '${h}';\n            copy.Trace__c = '|${h}';\n            copies.add(copy);\n        }\n        insert copies;\n    }\n}\n`);
  c.add(`classes/${h}.cls-meta.xml`, codeMeta('ApexClass'));
  const t = `${c.P}BeforeUpdate`;
  c.trigger(t, 'before update', `    ${h}.run(Trigger.new);\n`);
  const [wh, wb] = [c.writer(`ApexClass:${h}`, 4, { via: `ApexTrigger:${t}` }), c.writer(`ApexTrigger:${b}`, 4, { in: 'the save of the inserted record' })];
  key[c.id] = c.entry({ event: 'update', check: `On the updated record Last__c is ${h} and Trace__c is |${b}|${h}; on the inserted one they are ${b} and |${h}|${b}.`, writers: [wh, wb],
    expected: { component: wh.component, stage: wh.stage, notWriter: wb.component, traceExact: `|${b}|${h}`,
      why: `${h} sets the updated record in place at step 4 ([1:39]), and step 7 saves it. It also inserts a second record, whose save runs ${b} at step 4; that trigger writes the second record only, and the check is about the first.` },
    record: { [c.O]: { Status__c: 'Old', Last__c: b, count: 1, change: { Status__c: 'New' } } } });
}

// ---- write ----

for (const c of cases) c.write();
const keyFile = path.join(DIR, 'answer-key.json');
const answer = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
Object.assign(answer.cases, key);
fs.writeFileSync(keyFile, `${JSON.stringify(answer, null, 2)}\n`);
const covFile = path.join(DIR, 'coverage.json');
const cov = JSON.parse(fs.readFileSync(covFile, 'utf8'));
for (const axis of Object.keys(cells)) cov.axes[axis] = axis === 'recursion' ? { ...cov.axes.recursion, ...cells.recursion } : Object.fromEntries(Object.entries(cells[axis]).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })));
fs.writeFileSync(covFile, `${JSON.stringify(cov, null, 2)}\n`);
console.log(`wrote ${cases.length} cases (${cases[0].id} to ${cases[cases.length - 1].id})`);
