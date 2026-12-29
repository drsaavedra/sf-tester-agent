'use strict';

// scrub-report.js <file>: takes the org values that login-org.sh saved out of a report, as its XML escapes them.
const fs = require('node:fs');
const path = require('node:path');
const { esc } = require('../src/xml');

const [file] = process.argv.slice(2);
if (!file) throw new Error('usage: scrub-report.js <file>');
if (fs.existsSync(file)) {
  const values = fs.readFileSync(path.join(process.env.RUNNER_TEMP, 'org-identity'), 'utf8').split('\n').filter(Boolean);
  if (!values.length) throw new Error('org-identity is empty');
  fs.writeFileSync(file, values.map(esc).reduce((text, v) => text.split(v).join('***'), fs.readFileSync(file, 'utf8')));
}
