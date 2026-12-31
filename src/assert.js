'use strict';

// Check a field's value through the UI API, the record page, or both; both catches display bugs.
const { SfUiError } = require('./errors');
const api = require('./api');
const nav = require('./nav');
const discover = require('./discover');
const A = require('./anchors');
const { instantOf } = require('./iso');
const { plainNumber, collapsed } = require('./act');
const layer = require('./layer');
const { composed } = require('./composed');
const { whereabouts } = require('./lwc');

// The fields among the items a label finds, in page order: an item inside another one is the same field. own: named so.
const fieldsOf = composed((els, name) => {
  const out = [];
  els.forEach((el, i) => {
    const above = chain(el);
    const own = el.getAttribute('data-target-selection-name') === name;
    const outer = out.find((o) => above.includes(o.el));
    if (outer) outer.own ||= own; else out.push({ el, i, own });
  });
  return out.map(({ i, own }) => ({ i, own }));
});

// The field App Builder names on an item, or on what it is in: Contact.Rating; null for none.
const NAMED = 'sfdc:RecordField.';
const nameOf = composed((el, pre) => chain(el).map((n) => n.getAttribute?.('data-target-selection-name')).find((v) => v?.startsWith(pre)) ?? null);
async function fieldOn(item) {
  const [inside] = await item.locator(`[data-target-selection-name^="${NAMED}"]`).evaluateAll((els) => els.map((el) => el.getAttribute('data-target-selection-name')));
  return (inside ?? await item.evaluate(nameOf, NAMED))?.slice(NAMED.length);
}

// Where a value itself is among the elements of its item: the innermost ones that hold words, less the label, help and Edit texts.
const valueIn = composed((els, { words, labels }) => {
  let out = [];
  els.forEach((el, i) => {
    const text = el.checkVisibility() ? textOf(el, true).replace(/\s+/g, ' ').trim() : '';
    if (!words.test(text)) return;
    const above = chain(el);
    out = [...out.filter((o) => !above.includes(o.el)), { el, i, label: labels.includes(text) }];
  });
  return out.filter((o) => !o.label).map((o) => o.i);
});

// The value an item shows, as text, with the element at it is in and the other texts of the item.
async function valueOf(item, label, itemLabel, lookup) {
  // A lookup's value is its link alone: the item can also hold a Change Owner button or a Created By date, and the
  // link carries a visually hidden "Preview" control that innerText still reads.
  const link = item.locator(`${A.lookup}, ${A.hoverableLink}`).first();
  const linked = (await link.count()) ? (await link.innerText()).split('\n').map((l) => l.trim()).filter((l) => l && l !== 'Preview') : [];
  if (linked.length && lookup) return { value: linked.join('\n'), at: link };
  // CreatedDate shares the "Created By" item with the user's link: its value is the text after it (", 11/26/2026, 12:32 AM").
  let lines = (await item.innerText()).split('\n').map((l) => l.trim());
  if (linked.length) lines = lines.filter((l) => l !== 'Preview' && !linked.includes(l)).map((l) => l.replace(/^,\s*/, ''));
  // A field with help text shows a help button whose assistive text ("Help <label>") innerText also reads.
  const help = (await item.locator(A.helptext).allInnerTexts()).map((t) => t.trim());
  const labels = [label, itemLabel, `Edit ${label}`, `Edit ${itemLabel}`];
  // A blank line inside a Text Area's value is kept; blank lines around it are not.
  return { value: lines.filter((l) => !labels.includes(l) && !(l && help.includes(l))).join('\n').replace(/^\n+|\n+$/g, ''),
    at: item, labels: [...labels, ...help].map((l) => String(l).replace(/\s+/g, ' ')) };
}

// View mode shows "<label>\n<value>\nEdit <label>" inside the layout item that carries field-label, or on a
// Dynamic Forms page inside the field element App Builder names sfdc:RecordField.<object>.<field>.
// The page can label an item otherwise than object-info does ("Created By" for "Created By ID"): both are looked for.
async function uiValue(s, recordId, label, objectApiName, apiName, itemLabel = label, lookup = true, timeout = undefined) {
  await nav.openRecord(s, recordId, { timeout });
  const named = `${NAMED}${objectApiName}.${apiName}`;
  const any = s.page.locator(`${A.layoutItem}[field-label="${label}"], ${A.layoutItem}[field-label="${itemLabel}"], [data-target-selection-name="${named}"]`);
  const shown = any.locator('visible=true');
  const item = shown.first();
  // The panel can still be rendering after the highlights: a short wait, then Details only when the page has one.
  // A field on neither is FIELD_NOT_SHOWN with the page's tabs. ponytail: a custom tab other than Details is not opened.
  const notShown = async () => {
    const tabs = (await s.page.getByRole('tab').allInnerTexts()).map((t) => t.trim()).filter(Boolean);
    const hidden = (await any.count()) > 0; // in the DOM, not visible: this page's or a background console tab's
    return new SfUiError('FIELD_NOT_SHOWN', hidden ? `${label} is in the page but hidden (a collapsed section, a tab other than Details, or another console tab)`
      : `${label} is on this user's layout but the record page shows it on neither the landing tab nor Details`, { apiName, label, tabs, hidden });
  };
  // innerText holds a text with nothing drawn (font-size 0, off the page, a collapsed box): the value's own text in at is
  // read, scrolled to as a user would, or the item's first line, its label, when it is blank.
  const seen = async (copies) => {
    let want;
    for (const { value, at, labels = [] } of copies) {
      want = value.trim() || (await at.innerText()).trim().split('\n')[0];
      const words = new RegExp(want.split(/\s+/).map(discover.escRe).join('\\s*'), 'iu'); // innerText alone applies a text-transform
      const all = at.locator('*');
      const own = value ? (await all.evaluateAll(valueIn, { words, labels })).map((i) => all.nth(i)) : [];
      for (const el of own.length ? own : [at]) {
        if (!want || !collapsed(await el.evaluate(layer.read, { covered: true, scroll: true, want: words }))) return value;
      }
    }
    throw new SfUiError('FIELD_NOT_SHOWN', `${label} is in the page but its text ${JSON.stringify(want)} is not drawn`, { apiName, label, hidden: true });
  };
  if (!(await item.waitFor({ state: 'visible', timeout: 3_000 }).then(() => true, () => false))) {
    const details = s.page.getByRole('tab', { name: 'Details', exact: true });
    if ((await details.count()) === 1) await details.click(); // a click that fails is its own error, not a missing field
    // With no Details tab the landing panel is still the only place, so it gets the same 10 s as Details.
    if (!(await item.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false))) throw await notShown();
  }
  // The first load after the user collapses a section shows it open, then closes it (~200 ms on sfui-s4-cascade).
  // ponytail: a fixed 1 s settle on every read; a page that closes the section later than that still passes.
  if (await item.waitFor({ state: 'hidden', timeout: 1_000 }).then(() => true, () => false)) throw await notShown();
  // Another record's panel can show the label too: the item named as this field is read, else none is. A redraw can
  // show two for a moment, so they are read again a second later, once.
  for (let last = false; ; last = true) {
    const fields = await shown.evaluateAll(fieldsOf, named);
    const own = fields.filter((f) => f.own);
    // The page can hold the field twice (key fields, then the details): copies with one value are read as one.
    const read = [];
    const lone = !own.length && fields.length === 1 && await fieldOn(shown.nth(fields[0].i));
    // Fields of one record can share an item under another label (Created Date in "Created By"); no other name is this field.
    const other = lone && !(itemLabel && itemLabel !== label && lone.startsWith(`${objectApiName}.`)) && lone;
    if (last && other) {
      throw new SfUiError('FIELD_NOT_SHOWN', `${label} of ${objectApiName}.${apiName} does not show: the one field with this label on the page is ${other}. Open the tab that holds the field first`, { apiName, label, shows: other, hidden: (await s.page.locator(`[data-target-selection-name="${named}"]`).count()) > 0 });
    }
    if (!other) for (const f of own.length || fields.length !== 1 ? own : fields) read.push(await valueOf(shown.nth(f.i), label, itemLabel, lookup));
    if (read.length && read.every((c) => c.value === read[0].value)) return seen(read);
    if (last && fields.length) {
      const copies = (await shown.evaluateAll(whereabouts, true)).filter((_, i) => fields.some((f) => f.i === i)).slice(0, 10);
      throw new SfUiError('AMBIGUOUS', `${fields.length} fields labelled ${label} show on the page, and ${own.length || 'none'} ${own.length ? 'are' : 'is'} named as ${objectApiName}.${apiName}, so the page value would be a guess: check the stored value with via api, and what the page shows with sf_wait`, { apiName, label, count: fields.length, copies });
    }
    if (last) throw await notShown();
    await s.page.waitForTimeout(1_000);
  }
}

// The stored value is the wanted one: equal, the same record by a 15-char id (id), or a display name (name).
// A UI save stores a Text Area's line ends as CRLF, so the stored text reads as LF before it is compared.
const sameValue = (want, value, display, { id, name } = {}) => String(value ?? '').replace(/\r\n/g, '\n') === want
  || (!!id && want.length === 15 && nav.isId(want) && /^[a-zA-Z0-9]{18}$/.test(String(value ?? '')) && String(value).slice(0, 15) === want)
  || (!!name && display === want);
// A datetime or time stored as ...00.000Z is the same value typed as ...00Z, ...+0000 (as SOQL prints it) or 14:30. Only
// an ISO value with a zone counts for a datetime, so the test machine's own time zone never decides a match.
const ISO = { DateTime: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/, Time: /^\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z?$/ };
const instant = (type, v) => instantOf(type === 'Time' ? `1970-01-01T${v.replace(/Z$/, '')}Z` : v);
const sameInstant = (type, stored, want) => !!ISO[type] && typeof stored === 'string' && ISO[type].test(want) && ISO[type].test(stored)
  && instant(type, stored) === instant(type, want);
// The page groups a number's digits (12,345) and adds a Percent's sign (25%); the UI API gives neither a display value.
// ponytail: en-style separators only; a comma-decimal locale's page text reads as no number and stays red.
// A multi-select value in one order: its ;-separated items trimmed and sorted, so picklist order does not count.
const multiSet = (v) => [...new Set(String(v ?? '').split(';').map((x) => x.trim()).filter(Boolean))].sort().join(';');
const NUMERIC = ['Double', 'Int', 'Long', 'Percent'];
const num = (type, v) => (NUMERIC.includes(type) && !(type === 'Percent' ? /\p{Sc}/u : /[%\p{Sc}]/u).test(v) ? Number(plainNumber(v) ?? NaN) : NaN);

// timeout bounds the record page load (navigation and first draw); the field's own waits add up to 15 s.
async function fieldValue(s, recordId, apiName, expected, { via = 'both', timeout } = {}) {
  const model = await discover.formModel(s, recordId, { mode: 'View' });
  const onLayout = model.fields.find((f) => f.apiName === apiName);
  // A field only a Dynamic Forms page places is not in the layout's View model: object-info gives its label and type.
  // An item of several fields (Billing Address) may be a compound, whose part object-info names.
  const infos = (!onLayout || (via !== 'ui' && onLayout.dataType === 'Reference') || (via !== 'api' && !!onLayout.itemLabel && onLayout.itemLabel !== onLayout.label))
    && (await api.call(s, `/ui-api/object-info/${model.objectApiName}`)).fields;
  const info = infos && infos[apiName];
  // A compound off the View model (a Name whose parts the layout lists) takes the label its parts' item has.
  const part = !onLayout && model.fields.find((f) => infos[f.apiName]?.compoundFieldName === apiName);
  const field = onLayout || (info && part ? { ...info, itemLabel: part.itemLabel } : info);
  // A compound's part (Billing City) shows only inside the compound's one item, so the page read is that item's.
  const whole = via !== 'api' && info && info.compoundFieldName && infos[info.compoundFieldName];
  const result = {};
  // A lookup stores an Id; its relationship field's display value is the record name a route sets it by.
  const rel = via !== 'ui' && field && field.dataType === 'Reference' && info && info.relationshipName;
  // An all-day Event's page shows Start and End as the day (6/1/2027), as ActivityDate and EndDate display it.
  const dayField = model.objectApiName === 'Event' && { StartDateTime: 'ActivityDate', EndDateTime: 'EndDate' }[apiName];
  let dayDisplay = null;
  // Via ui, a date or time given as ISO still needs the stored value and its display value to reach the page's text.
  const temporal = !!field && ['Date', 'DateTime', 'Time'].includes(field.dataType);
  let stored = null;
  if (via !== 'ui' || temporal || whole) {
    // A polymorphic lookup (a custom object's Owner) has a display value only when its Name is asked for.
    const optional = rel ? `${model.objectApiName}.${rel}.Id,${model.objectApiName}.${rel}.Name` : dayField ? `Event.IsAllDayEvent,Event.${dayField}` : '';
    const { fields } = await api.call(s, `/ui-api/records/${recordId}?fields=${model.objectApiName}.${apiName}${optional ? `&optionalFields=${optional}` : ''}`);
    stored = { value: fields[apiName].value, display: rel ? (fields[rel] ? fields[rel].displayValue : null) : fields[apiName].displayValue };
    if (via !== 'ui') Object.assign(result, { api: stored.value, apiDisplay: stored.display });
    if (dayField && fields.IsAllDayEvent?.value === true) dayDisplay = fields[dayField]?.displayValue ?? null;
  }
  if (via !== 'api') {
    if (!field) throw new SfUiError('FIELD_NOT_ON_FORM', `${apiName} is not a field of ${model.objectApiName} this user can see`, { apiName });
    result.ui = await uiValue(s, recordId, field.label, model.objectApiName, whole ? whole.apiName : apiName, field.itemLabel || (whole && whole.label),
      !field.dataType || field.dataType === 'Reference', timeout);
  }
  const typed = expected === null ? '' : String(expected).replace(/\r\n/g, '\n');
  // A checkbox is true or false in the API and "True" or "False" on the page: either spelling names the value.
  const want = field && field.dataType === 'Boolean' ? typed.toLowerCase() : typed;
  // A multi-select is stored and shown in picklist order, so it matches as a set (as sf_save's read-back does).
  const sameSet = (v) => !!field && field.dataType === 'MultiPicklist' && v != null && multiSet(want) === multiSet(v);
  // A field off the View model (Dynamic Forms) has no known type, so a 15-char id may name its stored 18-char one.
  const storedOk = !!stored && (sameValue(want, stored.value, stored.display, { id: rel || !field, name: rel })
    || sameSet(stored.value) || sameSet(stored.display)
    || sameInstant(field && field.dataType, stored.value, want)
    || num(field && field.dataType, want) === stored.value);
  const apiOk = !('api' in result) || storedOk;
  // A checkbox reads "True" or "False" on the page, with no API display value to bridge it to true or false.
  const shown = field && field.dataType === 'Boolean' && result.ui != null ? result.ui.toLowerCase() : result.ui;
  // A time field's page shows the seconds (2:30:00 PM) that its API display value leaves out (2:30 PM).
  const page = field && field.dataType === 'Time' && result.ui != null ? result.ui.replace(/(\d:\d{2}):00\b/, '$1') : result.ui;
  // The page renders a run of spaces or tabs as one space.
  const spaced = (v) => v.replace(/[ \t]+/g, ' ');
  // A part is found inside its compound's text ("Suite 9, Oakland\n94607 CA"), between line breaks, commas or spaces.
  // A country or state picklist stores a code (CA) that the page shows as its name (Canada): either is looked for.
  const inWhole = () => [want, stored.display].some((v) => v && new RegExp(`(^|[\\s,])${discover.escRe(spaced(v))}(?=$|[\\s,])`).test(spaced(result.ui)));
  // Any part's text can hold the value (City "Portland" in "1 Portland Ave"), so a part also needs its stored value.
  // An empty part leaves no text to find, so it rests on the stored value alone.
  const uiOk = !('ui' in result) || (whole ? storedOk && (want === '' || inWhole()) : spaced(shown) === spaced(want)) || num(field.dataType, result.ui) === num(field.dataType, want)
    || sameSet(result.ui)
    || (storedOk && ((stored.display != null && page === stored.display) || (dayDisplay != null && page === dayDisplay)));
  if (!apiOk || !uiOk) throw new SfUiError('FIELD_VALUE_MISMATCH', `${apiName} expected ${JSON.stringify(expected)}`, { expected, ...result, object: model.objectApiName, apiOk });
  return result;
}

module.exports = { fieldValue, sameValue, multiSet };
