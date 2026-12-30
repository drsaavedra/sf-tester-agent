'use strict';

// replayed-rows.js <replay.xml>: which rows of manifest.md the replay just covered, by the route that each note names.
// The replay's own exit code is the verdict on the routes; this only says how much of the manifest they reach.
const fs = require('node:fs');
const path = require('node:path');
const { unxml } = require('../../src/xml');
const { rows } = require('./list-components');

function report(manifest, xml) {
  const ran = new Map([...xml.matchAll(/<testcase [^>]*?\bname="([^"]*)"[^>]*>(.*?)<\/testcase>/gs)]
    .map(([, name, body]) => [unxml(name), /^<(failure|error)/.test(body) ? 'failed' : body.startsWith('<skipped') ? 'not run' : 'passed']));
  const driven = rows(manifest).filter((r) => r.tested === 'driven');
  const named = driven.map((r) => ({ ...r, route: r.note.match(/handled by route: ([^\s;]+)/)?.[1] }));
  const at = (state) => named.filter((r) => r.route && (ran.get(r.route) ?? 'not run') === state);
  const show = (r) => `  ${r.id} ${r.row} (${r.route})`;
  return [
    `Rows covered, and the route passed: ${at('passed').length}`, ...at('passed').map(show),
    `Rows whose route FAILED: ${at('failed').length}`, ...at('failed').map(show),
    `Rows whose route did not run here: ${at('not run').length}`, ...at('not run').map(show),
    `Not driven again: ${named.filter((r) => !r.route).length} of ${driven.length} driven rows have no saved route, so this run says nothing about them`,
  ];
}

module.exports = { report };

if (require.main === module) {
  const [file] = process.argv.slice(2);
  if (!file || !fs.existsSync(file)) { console.error(`No replay report at ${file}: no row was driven again`); process.exit(1); }
  console.log(report(fs.readFileSync(path.join(__dirname, 'manifest.md'), 'utf8'), fs.readFileSync(file, 'utf8')).join('\n'));
}
