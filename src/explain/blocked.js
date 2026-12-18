'use strict';

// 1b, the save was blocked: a shown message that is exactly one active org validation rule's message names that rule.
// None or two names nothing. rules: each blocked object's rules as sf_object_context reads them, or a "not read" text.
function saveBlocked({ blocked = [], rules = {} }) {
  if (!blocked.length) return undefined;
  const causes = [];
  let searched = 0;
  for (const { object, fieldErrors = [], pageErrors = [] } of blocked) {
    const known = rules[object];
    if (!Array.isArray(known)) { causes.push(`NOT SEARCHED: save blocked: ${object} validation rules ${known ?? 'not read'}`); continue; }
    searched += known.length;
    for (const message of [...fieldErrors.map((e) => e.message), ...pageErrors]) {
      const hit = known.filter((r) => r.message?.trim() === message?.trim());
      if (hit.length === 1) causes.push(`[predicted] validation rule ${object}.${hit[0].name} blocks the save (org; shown on ${hit[0].field || 'the page'}); observed: "${message.trim()}"`);
    }
  }
  return { causes: [...new Set(causes)], searched }; // one message can show on its field and the page
}

module.exports = { saveBlocked };
