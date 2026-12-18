'use strict';

// 3, a failed Apex call: each Apex action the page made during the scenario that came back in an ERROR state, named by
// its class file on the branch and the LWC bundles that import that class.
const fs = require('node:fs');
const path = require('node:path');
const { rootOf } = require('./field');

function apexFailed({ apex = [], verify }) {
  if (!apex.length) return undefined;
  const root = rootOf(verify);
  if (!root) return { causes: ['NOT SEARCHED: failed apex: no project (no sf_verify_checks ran with one)'], searched: 0 };
  const v = require('../verify'); // late: verify requires replay, which requires explain
  const proj = v.loadProject(path.join(root, 'sfdx-project.json'));
  const bundles = [...new Set(v.resolveCI(proj, 'lwc', true).flatMap((d) => fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)))];
  // ponytail: a namespaced class's imports read ns__Class, which a bare Aura classname does not match.
  const causes = apex.map((c) => {
    const file = v.classFile(proj, c.classname, '.cls');
    const from = bundles.filter((b) => v.apexImports(proj, `lwc/${b}`).some((x) => x.toLowerCase() === String(c.classname).toLowerCase()));
    const message = String(c.error?.[0]?.message ?? JSON.stringify(c.error ?? null)).split('\n')[0];
    return `${c.classname}.${c.method} failed: ${message} (branch file ${file ? path.relative(root, file) : 'not in the project'}${from.length ? `; called from lwc ${from.join(', ')}` : ''}); observed: ${JSON.stringify(c.error ?? null).slice(0, 300)}`;
  });
  return { causes: [...new Set(causes)], searched: apex.length };
}

module.exports = { apexFailed };
