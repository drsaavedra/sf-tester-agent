'use strict';

// Metadata reads that replace looking at the page. Record and layout reads run in the page, so they are the
// running user's view (the layout endpoint already drops fields that user cannot see); FlexiPage reads need admin.
const api = require('./api');
const { SfUiError } = require('./errors');
const A = require('./anchors');
const { isId } = require('./nav');

// One component's metadata over Tooling, or undefined; more narrows the query when two share a name.
// With a deadline, a blip is tried once more unless it passed; with none (a discover read) it is not, so a hung read
// is not waited on twice (undici's 300 s each). Required late: validity needs this file.
async function metadataOf(s, type, name, more = '', deadline) {
  const q = `SELECT Metadata FROM ${type} WHERE DeveloperName = '${name.replace(/'/g, '')}'${more} LIMIT 1`;
  const read = () => api.call(s, `/tooling/query?q=${encodeURIComponent(q)}`, { as: 'admin' });
  return (await (deadline == null ? read() : require('./validity').retryOnce(read, deadline))).records[0]?.Metadata;
}

// as admin, every object; as the user, the ones the user sees. Each is read once per session. signal: admin only.
async function objectOf(s, recordId, { as = 'user', signal } = {}) {
  const key = as === 'admin' ? 'adminKeyPrefixes' : 'keyPrefixes';
  if (!s[key]) {
    const { objects } = await api.call(s, '/ui-api/object-info', { as, signal });
    s[key] = Object.fromEntries(Object.values(objects).filter((o) => o.keyPrefix).map((o) => [o.keyPrefix, o.apiName]));
  }
  return s[key][recordId.slice(0, 3)];
}

// The record types a user can pick on New: available to them, the master excluded. One alone is taken with no picker.
const recordTypesOf = (info) => Object.values(info.recordTypeInfos || {}).filter((r) => r.available && !r.master);

// With State and Country picklists on, an address holds BillingStateCode beside BillingState: the box has the label of the
// second ("Billing State/Province"), not "Billing State/Province Code" (measured 2026-12-30).
const codeLabel = (info, apiName) => {
  const [f, named] = [info.fields[apiName], info.fields[apiName.replace(/Code$/, '')]];
  return f && named && f !== named && f.compoundFieldName && f.compoundFieldName === named.compoundFieldName ? named.label : undefined;
};

// The form this user gets for this record: fields in layout order, with label, type, editability.
// For a record not yet made (mode Create, recordId null), objectApiName names the object; the default record type
// applies, named when it is the user's only one or, of several, the one marked as the user's default. Given the record page's FlexiPage, a Dynamic Forms page defines the form.
async function formModel(s, recordId, { mode = 'Edit', objectApiName: given, recordTypeId: chosen, flexiPageApiName } = {}) {
  const objectApiName = recordId ? await objectOf(s, recordId) : given;
  // Object-info goes first only for a New form with no type chosen, to name the only one; else beside the layout.
  const early = !recordId && !chosen && (await api.call(s, `/ui-api/object-info/${objectApiName}`));
  const types = early ? recordTypesOf(early) : [];
  const { recordTypeId } = recordId ? await api.call(s, `/ui-api/records/${recordId}?fields=${objectApiName}.Id`)
    : { recordTypeId: chosen || (types.length === 1 ? types[0] : types.find((r) => r.defaultRecordTypeMapping))?.recordTypeId };
  const [layout, info] = await Promise.all([
    api.call(s, `/ui-api/layout/${objectApiName}?mode=${mode}${recordTypeId ? `&recordTypeId=${recordTypeId}` : ''}`),
    early || api.call(s, `/ui-api/object-info/${objectApiName}`),
  ]);
  const dynamic = flexiPageApiName && (await dynamicFields(s, flexiPageApiName, info, mode, layout));
  if (dynamic) return { objectApiName, recordTypeId, flexiPageApiName, source: 'dynamicForms', mode, fields: dynamic };
  const fields = layout.sections.flatMap((section) => section.layoutRows.flatMap((row) => row.layoutItems.flatMap((item) =>
    item.layoutComponents.filter((c) => c.componentType === 'Field').map((c) => ({
      apiName: c.apiName,
      // The form shows the layout item's label; a compound item (an address) labels each part instead.
      label: item.layoutComponents.length > 1 ? codeLabel(info, c.apiName) || c.label : item.label,
      itemLabel: item.label, // what the view's pencil is named after ("Edit Billing Address")
      dataType: info.fields[c.apiName] ? info.fields[c.apiName].dataType : undefined,
      scale: info.fields[c.apiName] ? info.fields[c.apiName].scale : undefined,
      controllerName: info.fields[c.apiName] ? info.fields[c.apiName].controllerName : undefined,
      editable: mode === 'Edit' ? item.editableForUpdate : mode === 'Create' ? item.editableForNew : false,
      required: item.required,
      section: section.heading,
    })))));
  return { objectApiName, recordTypeId, layoutId: layout.id, source: 'pageLayout', mode, fields };
}

// Field instances of a Dynamic Forms page, labelled as the dialog labels them. A compound instance (an address,
// a location) becomes its parts, as on a layout; a location part's "Loc (Latitude)" shows as "Latitude".
// Null when the page places no field (not Dynamic Forms); [] when it places only fields this user cannot read.
// ponytail: metadata order, not visual order; a field with a visibility rule is marked conditional, not evaluated.
const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
async function dynamicFields(s, flexiPageApiName, info, mode, layout) {
  // The form labels a field as the layout does ("Account Name"), not as object-info ("Account ID").
  // ponytail: a field the layout does not carry keeps the object-info label.
  const items = layout.sections.flatMap((x) => x.layoutRows.flatMap((r) => r.layoutItems));
  const shown = new Map(items.filter((i) => i.layoutComponents.length === 1).map((i) => [i.layoutComponents[0].apiName, i.label]));
  // A compound item is labelled, and its pencil named, as the layout does ("Name"), not as object-info ("Full Name").
  for (const i of items.filter((x) => x.layoutComponents.length > 1)) {
    const parent = info.fields[i.layoutComponents[0].apiName]?.compoundFieldName;
    if (parent && !shown.has(parent)) shown.set(parent, i.label);
  }
  const page = await metadataOf(s, 'FlexiPage', flexiPageApiName);
  const placed = page ? page.flexiPageRegions.flatMap((r) => (r.itemInstances || []).filter((i) => i.fieldInstance)) : [];
  if (!placed.length) return null;
  return placed.flatMap(({ fieldInstance: fi }) => {
    const apiName = fi.fieldItem.replace(/^Record\./, '');
    const field = info.fields[apiName];
    if (!field) return [];
    const behavior = (fi.fieldInstanceProperties || []).find((p) => p.name === 'uiBehavior');
    const ui = behavior ? behavior.value : 'none';
    // An address form shows no box for its coordinates, as a layout lists none (measured on a custom Address).
    // Nor one for BillingState beside BillingStateCode: a layout lists the code alone.
    const parts = Object.values(info.fields).filter((p) => p.compoundFieldName === apiName && info.fields[`${p.apiName}Code`]?.compoundFieldName !== apiName
      && !(field.dataType === 'Address' && /(Latitude|Longitude|GeocodeAccuracy)(__s)?$/.test(p.apiName)));
    return (parts.length ? parts : [field]).map((p) => {
      // An address's boxes keep "Site (City)"; only a location's show as "Latitude".
      const inner = field.dataType === 'Location' && new RegExp(`^${escRe(field.label)} \\((.*)\\)$`).exec(p.label);
      return {
        apiName: p.apiName,
        label: inner ? inner[1] : codeLabel(info, p.apiName) || shown.get(p.apiName) || p.label,
        itemLabel: shown.get(apiName) || field.label,
        dataType: p.dataType,
        scale: p.scale,
        role: field.dataType === 'Location' ? 'textbox' : undefined, // a location's numbers are typed as text
        controllerName: p.controllerName,
        editable: ui !== 'readonly' && (mode === 'Edit' ? !!p.updateable : mode === 'Create' ? !!p.createable : false),
        required: ui === 'required' || p.required === true,
        conditional: !!fi.visibilityRule,
        section: null,
      };
    });
  });
}

// The record page the user actually got: Lightning tags the rendered page with its FlexiPage name, lowercased
// (forcegenerated-flexipage_my_record_page_ns__thing__c__view_js...), so no assignment rules to resolve.
// Given create (an object), the page the open New dialog follows (..._thing__c__create_js...).
async function renderedPage(s, { create } = {}) {
  // The shown one: Lightning keeps the last record's page in the DOM, hidden, after an in-app navigation.
  const host = s.page.locator(`${create ? A.recordAction : A.recordHome} > *`).locator('visible=true').first();
  // An open New dialog has drawn its page host, if it has one, by the time its Save shows: no wait.
  const found = create ? (await host.count()) > 0
    : await host.waitFor({ state: 'attached', timeout: 3_000 }).then(() => true, (e) => { if (e.name !== 'TimeoutError') throw e; return false; });
  if (!found) return null; // not a record FlexiPage
  const tag = await host.evaluate((e) => e.tagName.toLowerCase());
  if (!tag.startsWith(A.generatedPagePrefix)) return null; // not a generated page: no FlexiPage name to query
  const object = (create || new URL(s.page.url()).pathname.split('/')[3]).toLowerCase();
  const lower = tag.slice(A.generatedPagePrefix.length).split(`_${object}__${create ? 'create' : 'view'}_js`)[0];
  const q = `SELECT DeveloperName FROM FlexiPage WHERE DeveloperName = '${lower.replace(/'/g, '')}'`;
  const { records } = await api.call(s, `/tooling/query?q=${encodeURIComponent(q)}`, { as: 'admin' });
  return records.length ? records[0].DeveloperName : null;
}

const STANDARD_TABS = { 'Standard.Tab.detail': 'Details', 'Standard.Tab.relatedLists': 'Related', 'Standard.Tab.activity': 'Activity', 'Standard.Tab.collaborate': 'Chatter', 'Standard.Tab.news': 'News' };
const kebab = (name) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
// Standard components that render under another tag than their placed name spells (measured on the fixture org).
const RENDERED_AS = { 'flowruntime:interview': 'flowruntime-flow' };

// Every component placed on a FlexiPage, each with its region, its DOM tag and the tab titles to open (outer first);
// null when the page is not in the org.
async function placements(s, flexiPageApiName) {
  const page = await metadataOf(s, 'FlexiPage', flexiPageApiName);
  if (!page) return null;
  const items = page.flexiPageRegions.flatMap((r) => (r.itemInstances || [])
    .filter((i) => i.componentInstance)
    .map((i) => ({ region: r.name, c: i.componentInstance, props: Object.fromEntries((i.componentInstance.componentInstanceProperties || []).map((p) => [p.name, p.value])) })));
  return items.map((hit) => {
    // tabsets[i] is the identifier of the tabset holding tabs[i]; the page renders it as data-component-id.
    const tabs = [];
    const tabsets = [];
    for (let region = hit.region; ;) {
      const tab = items.find((i) => i.c.componentName === 'flexipage:tab' && i.props.body === region);
      if (!tab) break;
      const tabset = items.find((i) => i.c.componentName === 'flexipage:tabset' && i.props.tabs === tab.region);
      tabs.unshift(STANDARD_TABS[tab.props.title] || tab.props.title);
      tabsets.unshift(tabset ? tabset.c.identifier : null);
      if (!tabset) break;
      region = tabset.region;
    }
    const [ns, name] = hit.c.componentName.split(':');
    return { componentName: hit.c.componentName, tag: RENDERED_AS[hit.c.componentName] || `${ns}-${kebab(name)}`, identifier: hit.c.identifier, region: hit.region, tabs, tabsets, visibilityRule: hit.c.visibilityRule || null };
  });
}

const REACH = 'a number is a place, so none reaches a copy that another component draws';
// Where one component sits on a FlexiPage, or null. Placed more than once, it has places, in metadata order, and is the nth
// of them, else the one that shows, else the first. numbered: the caller's tool takes lwcNth, so the error can advise it.
async function lwcOnPage(s, flexiPageApiName, lwcApiName, { nth, numbered = true } = {}) {
  const hits = ((await placements(s, flexiPageApiName)) || []).filter((p) => p.componentName.split(':')[1] === lwcApiName);
  if (hits.length < 2) return hits[0] || null;
  const places = hits.map(({ identifier, region, tabs, visibilityRule }) => ({ identifier, region, tabs, visibilityRule }));
  const placed = `${lwcApiName} is placed ${hits.length} times on ${flexiPageApiName}`;
  if (nth > hits.length) throw new SfUiError('NOT_FOUND', `${placed}, so no number ${nth}: ${REACH}`, { lwcApiName, page: flexiPageApiName, lwcNth: nth, places });
  if (nth) return { ...hits[nth - 1], places };
  const showing = async () => {
    const out = [];
    for (const p of hits) if (await s.page.locator(`[data-component-id="${p.identifier}"]`).locator('visible=true').count()) out.push(p);
    return out;
  };
  let shown = await showing();
  if (shown.length > 1) { await s.page.waitForTimeout(1_000); shown = await showing(); } // a redraw can show both for a moment
  if (shown.length > 1) throw new SfUiError('AMBIGUOUS', `${placed} and ${shown.length} show, so its name cannot say which${numbered ? `: give lwcNth (1-based, in the order of places; ${REACH})` : ''}`, { lwcApiName, page: flexiPageApiName, places });
  return { ...(shown[0] || hits[0]), places };
}

// The record page actions this user is offered (the highlights panel's), from the UI API, with the record opened. A Dynamic
// Actions panel lists its own, each behind its visibility rule; an undecided rule is kept, marked shown: 'unknown'.
async function actions(s, recordId) {
  const panel = await dynamicActions(s, recordId);
  const r = await api.call(s, `/ui-api/actions/record/${recordId}${panel ? '?retrievalMode=All' : ''}`); // All: off the layout too
  const [entry] = Object.values(r.actions); // keyed by the 18-character id, whichever form was passed
  // A Dynamic Actions panel also draws an activity action (Log a Call), whose section is ActivityComposer.
  const offered = entry.actions.filter((a) => panel || a.section === 'Page').map(({ apiName, label, type }) => ({ apiName, label, type }));
  if (!panel) return offered;
  const rule = require('./rule');
  const fields = [...new Set(panel.flatMap((a) => (a.rule?.criteria || []).flatMap((c) => [c.leftValue, c.rightValue]))
    .map((v) => /^\{!Record\.(\w+)\}$/.exec(v || '')?.[1]).filter(Boolean))];
  const read = fields.length && await api.call(s, `/ui-api/records/${recordId}?optionalFields=${fields.map((f) => `${panel.object}.${f}`).join(',')}`);
  const ctx = { record: Object.fromEntries(Object.entries(read?.fields || {}).map(([k, v]) => [k, v.value])), formFactor: 'Large' };
  return panel.flatMap(({ name, rule: vr }) => {
    const found = offered.find((a) => a.apiName === name); // not offered: this user cannot run it, so the page hides it
    const shown = found && rule.evaluate(vr, ctx);
    if (!shown) return [];
    return [shown === rule.UNKNOWN ? { ...found, shown: 'unknown', visibilityRule: vr } : found];
  });
}

// Opens the record; its page's highlights panel actions when it has Dynamic Actions, with rules and the object; else null.
async function dynamicActions(s, recordId) {
  await require('./nav').openRecord(s, recordId); // late: nav loads this file's dependencies
  const name = await renderedPage(s);
  const page = name && await metadataOf(s, 'FlexiPage', name);
  const panel = page && require('./page').components(page).find((c) => c.componentName === 'force:highlightsPanel');
  if (panel?.props.enableActionsConfiguration !== 'true') return null;
  return Object.assign(panel.actions, { object: new URL(s.page.url()).pathname.split('/')[3] });
}

// A User Id from an Id, a username or an sf CLI alias (session is required late, so a test can stub it).
async function userId(s, user) {
  if (isId(user) && /^005/.test(user)) return user; // id-shaped only: it goes into SOQL and the Login As URL
  const username = (await require('./session').aliasUsername(user)).replace(/'/g, '');
  const [row] = (await api.call(s, `/query?q=${encodeURIComponent(`SELECT Id FROM User WHERE Username = '${username}' LIMIT 1`)}`, { as: 'admin' })).records;
  if (!row) throw new SfUiError('USER_NOT_FOUND', `no user ${user}; give a User Id (005...), a username or an sf alias`, { user });
  return row.Id;
}

// What a tester cannot see on the page: who may read or edit each field (profile and permission sets
// together, any grant wins), and what runs on save. Admin reads, so it needs no session as the persona.
// ponytail: muting permission sets and permission set group limits are not applied; add them when an org uses them.
async function objectContext(s, objectApiName, opts) {
  // A persona alias's token: a failed read (a 403 on its object-info) is that user's access, not an admin's.
  return contextOf(s, objectApiName, opts).catch((e) => { const readAs = require('./session').readAs(s); if (readAs && e instanceof SfUiError) e.evidence = { ...e.evidence, readAs }; throw e; });
}
async function contextOf(s, objectApiName, { users = [], fields } = {}) {
  const obj = objectApiName.replace(/'/g, '');
  // Every page (a field's grants can sit past the first 2,000 rows), a blip retried once; required late: validity needs this file.
  const q = require('./validity').queryPaged(s);
  const tooling = require('./validity').queryPaged(s, undefined, undefined, '/tooling/query');
  const info = await api.call(s, `/ui-api/object-info/${obj}`, { as: 'admin' });
  // Name, system fields and required fields take no field permission: each follows the object (edit only if updateable).
  // Tooling: object-info and the data API's EntityParticle leave out a field the token's user has no permission on.
  // A persona alias's token may not read a part (Tooling 400 INVALID_TYPE): that part is "not read", the rest still answers.
  const readAs = require('./session').readAs(s);
  // Only a 400 is the token's refusal; a 5xx or a network fault fails as for an admin.
  const refused = (e) => readAs && require('./validity').refused(e);
  const particles = (read) => read(`SELECT QualifiedApiName FROM EntityParticle WHERE EntityDefinition.QualifiedApiName = '${obj}' AND IsPermissionable = true`).then((rows) => rows.map((r) => r.QualifiedApiName));
  let fieldList; // refused: the data API's set, which keeps each field's own grants but leaves out what this user cannot read
  const own = new Set(users.length || fields ? await particles(tooling).catch((e) => { if (!refused(e)) throw e; fieldList = `not read: ${e.message}; the fields are object-info's, without those this user cannot read`; return particles(q); }) : []);
  const names = fields || [...new Set([...Object.keys(info.fields), ...own])];
  const unknown = names.filter((n) => !info.fields[n] && !own.has(n)); // a typo would otherwise follow the object's access
  if (unknown.length) throw new SfUiError('NOT_FOUND', `${obj} has no field ${unknown.join(', ')}${fieldList ? ` (all fields ${fieldList})` : ''}`, { objectApiName: obj, fields: unknown });
  const access = {};
  // The field whose row decides: a compound's part (BillingCity) is permissionable but the row is on its compound (BillingAddress).
  const rowOf = (name) => info.fields[name]?.compoundFieldName || name;
  const takesRow = (name) => own.has(name) || own.has(rowOf(name));
  const rowsHeld = new Set();
  // Task and Event have no object row in any set: a user with none there is not decided. Asked once, and only when a user has none.
  let ruled;
  const anyRow = () => (ruled ??= q(`SELECT Id FROM ObjectPermissions WHERE SobjectType = '${obj}' LIMIT 1`).then((rows) => rows.length > 0));
  // The set each row is from, and whether a session must activate it (its assignment is active before that).
  const { PARENT_FIELDS, parentName, sessionBased } = require('./validity');
  const { allDataFor, activeSets } = require('./verify');
  const bySession = (r) => sessionBased(r.Parent);
  for (const user of users) {
    const id = await userId(s, user);
    const assigned = `IN ${activeSets(id)}`;
    const [allFieldRows, allObjectRows, system] = await Promise.all([
      q(`SELECT Field, PermissionsRead, PermissionsEdit, ${PARENT_FIELDS} FROM FieldPermissions WHERE SobjectType = '${obj}' AND ParentId ${assigned}`),
      q(`SELECT PermissionsCreate, PermissionsRead, PermissionsEdit, PermissionsDelete, ${PARENT_FIELDS} FROM ObjectPermissions WHERE SobjectType = '${obj}' AND ParentId ${assigned}`),
      // Its own query: a user with View All Data can have no object row that would carry it.
      q(`SELECT PermissionsViewAllData, PermissionsModifyAllData, ${PARENT_FIELDS.replaceAll('Parent.', '')} FROM PermissionSet WHERE (PermissionsViewAllData = true OR PermissionsModifyAllData = true) AND Id ${assigned}`),
    ]);
    // View All Data and Modify All Data as object rows with the verbs they give, by verify's own rule.
    const systemRows = system.map((r) => ({ Parent: r, ...Object.fromEntries(['Create', 'Read', 'Edit', 'Delete'].map((v) => [`Permissions${v}`, allDataFor(v.toLowerCase()).some((p) => r[`Permissions${p}`])])) }));
    const [fieldRows, objectRows] = [allFieldRows, [...allObjectRows, ...systemRows]].map((rows) => rows.filter((r) => !bySession(r)));
    const session = [...new Set([...allObjectRows, ...systemRows, ...allFieldRows].filter(bySession).map(parentName))];
    allFieldRows.forEach((r) => rowsHeld.add(r.Field));
    const any = (rows, key) => rows.some((r) => r[key]);
    const decided = allObjectRows.length > 0 || await anyRow();
    const may = (verb) => any(objectRows, `Permissions${verb}`) || (decided ? false : 'not decided');
    const follow = { create: may('Create'), read: may('Read'), edit: may('Edit'), delete: may('Delete') };
    access[user] = { object: decided || objectRows.length ? follow : `not decided: no permission set in the org has a row for ${obj}`, fields: Object.fromEntries(names.map((name) => {
      const f = info.fields[name] || {};
      if (!takesRow(name)) return [name, { read: follow.read, edit: f.updateable !== false && follow.edit, ...(f.required && f.updateable !== false && { required: true }) }];
      const rows = fieldRows.filter((r) => r.Field === `${obj}.${rowOf(name)}`);
      return [name, { read: any(rows, 'PermissionsRead'), edit: any(rows, 'PermissionsEdit') }];
    })), ...(session.length && { notCounted: `${session.join(', ')}: session-based, so each grants only in a session that activates it` }) };
  }
  // A field with no row in any set reads false for all, though users read some (Event.Location). GROUP BY names another object's field
  // of that name (Lead.Rating for Account.Rating; 122 objects of a scratch org), so only the name after the dot is compared.
  const inNone = async (missing) => {
    const rows = new Set(missing.length ? (await q(`SELECT Field FROM FieldPermissions WHERE SobjectType = '${obj}' GROUP BY Field`)).map((r) => r.Field.split('.').pop()) : []);
    return missing.filter((n) => !rows.has(rowOf(n)));
  };
  const noRow = users.length ? await inNone(names.filter((n) => takesRow(n) && !rowsHeld.has(`${obj}.${rowOf(n)}`))) : [];
  const part = (read, shape) => read.then((rows) => rows.map(shape), (e) => { if (refused(e)) return `not read: ${e.message}`; throw e; });
  const [validationRules, triggers, flows] = await Promise.all([
    part(tooling(`SELECT ValidationName, ErrorDisplayField, ErrorMessage FROM ValidationRule WHERE Active = true AND EntityDefinition.QualifiedApiName = '${obj}'`), (r) => ({ name: r.ValidationName, field: r.ErrorDisplayField, message: r.ErrorMessage })),
    part(tooling(`SELECT Name, Status FROM ApexTrigger WHERE TableEnumOrId = '${obj}'`), (r) => ({ name: r.Name, status: r.Status })),
    // A custom object's TriggerObjectOrEventId is its Id, so the flow filter names it through the relationship.
    part(q(`SELECT ApiName, Label, TriggerType, RecordTriggerType FROM FlowDefinitionView WHERE IsActive = true AND TriggerObjectOrEvent.QualifiedApiName = '${obj}'`), (r) => ({ name: r.ApiName, label: r.Label, when: r.TriggerType, on: r.RecordTriggerType })),
  ]);
  return {
    objectApiName: obj,
    label: info.label,
    ...(readAs && { readAs }),
    ...(fieldList && { fieldList }),
    ...(users.length && { access }),
    ...(noRow.length && { noFieldRow: `${noRow.join(', ')}: no permission set in the org has a row for these fields, so read and edit are not decided here: the page or a grants check decides` }),
    onSave: { validationRules, triggers, flows },
  };
}

module.exports = { userId, objectOf, metadataOf, recordTypesOf, formModel, objectContext, renderedPage, placements, lwcOnPage, REACH, actions, kebab, escRe };
