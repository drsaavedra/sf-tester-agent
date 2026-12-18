'use strict';

// The likely cause of a red, read only after the verdict and never changing it. evidence.failed is the failed checks of
// a scenario, or the failed step of a route. Each family returns { causes: [line], searched: n } or nothing.
const FAMILIES = [require('./field').fieldWriter, require('./blocked').saveBlocked, require('./required').requiredField];

function explain(evidence, families = FAMILIES) {
  const lines = [];
  let searched = 0;
  for (const family of families) {
    // A family that throws loses its cause, never the red it explains.
    try {
      const found = family(evidence);
      if (!found) continue;
      // A cause reads like a verify line: status word first, tag last. Every cause is predicted: explain reads metadata.
      lines.push(...found.causes.map((c) => (c.startsWith('NOT SEARCHED') ? c : `CAUSE ${c} [predicted]`)));
      searched += found.searched;
    } catch (e) {
      lines.push(`NOT SEARCHED: ${family.name || 'a family'}: ${e.message}`);
    }
  }
  return lines.some((l) => !l.startsWith('NOT SEARCHED')) ? lines : [`NO CAUSE: searched ${searched}`, ...lines];
}

module.exports = { explain, FAMILIES };
