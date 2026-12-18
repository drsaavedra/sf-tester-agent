'use strict';

// 1b, a save blocked for a required field: the pageRequired check of that field, as the persona, names where the
// requirement comes from (its layout or page, or the field) or that the persona's form does not show the field.
function requiredField({ required = [] }) {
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
    else if (status === 'FAIL' && error.startsWith('not on ')) causes.push(`${r.object}.${r.field} is required but ${error}, the form profile ${r.profile} gets (${detail}); ${seen}`);
    // Any other FAIL (cannot read, not required) is not a cause: explain never names access as one, so it says what verify said.
    else causes.push(`NOT SEARCHED: required field: ${r.object}.${r.field}: ${r.line}`);
  }
  return { causes, searched };
}

module.exports = { requiredField };
