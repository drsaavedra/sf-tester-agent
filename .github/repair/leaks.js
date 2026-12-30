'use strict';

// leaks.js <note> <patch>: before either leaves the job that holds the logins. A secret or an org value in the note is
// blanked; one in the patch, which cannot be blanked and still apply, fails. So does a binary file, whose text is encoded.
// The values come from login-org.sh and $SECRETS.
// ponytail: it finds values as they are, not encoded ones; the inputs of the agent are this repository's own.
const fs = require('node:fs');
const path = require('node:path');

const SHAPES = [/force:\/\/[^\s"'`]+/g, /\b00D[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?![A-Za-z0-9._]+/g, /\bsk-ant-[\w-]+/g];

function blank(text, values) {
  // In any case: a host name is the same in capitals.
  const out = values.reduce((t, v) => t.replace(new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '***'), text);
  return SHAPES.reduce((t, re) => t.replace(re, '***'), out);
}

if (require.main === module) {
  const [note, patch] = process.argv.slice(2);
  const identity = fs.readFileSync(path.join(process.env.RUNNER_TEMP, 'org-identity'), 'utf8');
  const values = `${identity}\n${process.env.SECRETS ?? ''}`.split('\n').map((v) => v.trim()).filter((v) => v.length > 3).sort((a, b) => b.length - a.length);
  if (!values.length) throw new Error('no value to look for');
  if (fs.existsSync(note)) fs.writeFileSync(note, blank(fs.readFileSync(note, 'utf8'), values));
  const text = fs.readFileSync(patch, 'latin1');
  if (blank(text, values) !== text || /^GIT binary patch$/m.test(text)) {
    fs.rmSync(patch);
    console.log('The patch holds a secret, a value of the org or a binary file, so it was deleted');
    process.exitCode = 1;
  }
}

module.exports = { blank };
