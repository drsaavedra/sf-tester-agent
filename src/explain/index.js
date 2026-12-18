'use strict';

// The likely cause of a red, read only after the verdict and never changing it. evidence.failed is the failed checks of
// a scenario, or the failed step of a route. Each family returns { causes: [line], searched: n } or nothing.
const FAMILIES = [require('./field').fieldWriter, require('./blocked').saveBlocked, require('./required').requiredField, require('./split').apiUiSplit, require('./apex').apexFailed];
// Lines a family gives as they are: a source it could not read, and what a reload observed. Only a CAUSE is a cause.
const AS_IS = /^(NOT SEARCHED|NOT STALE|STALE)\b/;

function explain(evidence, families = FAMILIES) {
  const lines = [];
  let searched = 0;
  for (const family of families) {
    // A family that throws loses its cause, never the red it explains.
    try {
      const found = family(evidence);
      if (!found) continue;
      // A cause reads like a verify line: status word first, tag last. Every cause is predicted: explain reads metadata.
      lines.push(...found.causes.map((c) => (AS_IS.test(c) ? c : `CAUSE ${c} [predicted]`)));
      searched += found.searched;
    } catch (e) {
      lines.push(`NOT SEARCHED: ${family.name || 'a family'}: ${e.message}`);
    }
  }
  // A field checked twice that missed twice is one cause, not two.
  const once = [...new Set(lines)];
  return once.some((l) => l.startsWith('CAUSE ')) ? once : [`NO CAUSE: searched ${searched}`, ...once];
}

module.exports = { explain, FAMILIES };
