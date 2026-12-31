'use strict';

// Whether the form of a blocked save has the field: it showed the field's own error, or the form's model lists it.
const onForm = (blocked, { object, field }) => blocked.some((b) => b.object === object
  && ((b.fieldErrors ?? []).some((e) => e.apiName === field) || (b.form?.model?.fields ?? []).some((x) => x.apiName === field)));

// 1b, a save blocked for a required field: the pageRequired check of that field, as the persona, names where the
// requirement comes from (its layout or page, or the field) or that the persona's form does not show the field.
function requiredField({ required = [], blocked = [] }) {
  if (!required.length) return undefined;
  const causes = [];
  let searched = 0;
  for (const r of required) {
    if (r.unread) { causes.push(`NOT SEARCHED: required field: ${r.object}${r.field ? `.${r.field}` : ''}: ${r.unread}`); continue; }
    searched += 1;
    // A line is STATUS id field [error] (detail) [tag]; the detail can hold parentheses of its own.
    const [status, , , ...words] = r.line.split(' ');
    const rest = words.join(' ').replace(/ \[(predicted|verified)\]$/, '');
    const open = rest.indexOf('(');
    const [error, detail] = open < 0 ? [rest, ''] : [rest.slice(0, open).trim(), rest.slice(open + 1, rest.lastIndexOf(')'))];
    const seen = `observed: "${r.message}"`;
    if (status === 'PASS') causes.push(`${r.object}.${r.field} is required for profile ${r.profile} (${detail}); ${seen}`);
    // The form came from a Dynamic Forms page, so what the layout lacks is no cause.
    else if (status === 'FAIL' && error.startsWith('not on ') && blocked.some((b) => b.object === r.object && b.form?.model?.source === 'dynamicForms')) causes.push(`NOT SEARCHED: required field: ${r.object}.${r.field}: the form of the blocked save is a Dynamic Forms page, so the layout is not the cause: ${r.line}`);
    // The check without a page reads the layout only, and a Dynamic Forms page can hold a field that the layout does not.
    else if (status === 'FAIL' && error.startsWith('not on ') && onForm(blocked, r)) causes.push(`NOT SEARCHED: required field: ${r.object}.${r.field}: the form of the blocked save has this field, so the layout is not the cause: ${r.line}`);
    else if (status === 'FAIL' && error.startsWith('not on ')) causes.push(`${r.object}.${r.field} is required but ${error}, the form profile ${r.profile} gets (${detail}); ${seen}`);
    // Any other FAIL (cannot read, not required) is not a cause: explain never names access as one, so it says what verify said.
    else causes.push(`NOT SEARCHED: required field: ${r.object}.${r.field}: ${r.line}`);
  }
  return { causes, searched };
}

module.exports = { requiredField };
