#!/usr/bin/env node
'use strict';

// scan: node automation-scan/scan.js <metadata dir> --object <Obj> --event <insert|update|delete|undelete> --field <Field> [--record <state.json>] --out <file.json>
// Reads the folder with no org connection and writes one JSON file: { chain, lastWriter, ambiguous, cycles, blindSpots },
// plus { dropped, blockedBy, ignoredState } with --record. In state.json the root object's `count` (records in the DML)
// or `rows` (one entry per record) gives the run count; with neither, a write under a static guard is not named.
const fs = require('node:fs');
const { read } = require('./read');
const { chain } = require('./chain');

const USAGE = 'usage: node automation-scan/scan.js <metadata dir> --object <Obj> --event <insert|update|delete|undelete> --field <Field> [--record <state.json>] --out <file.json>';

function parse(argv) {
  const opts = { dir: null };
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--(object|event|field|record|out)$/);
    if (m && argv[i + 1] && !argv[i + 1].startsWith('--')) opts[m[1]] = argv[++i];
    else if (!argv[i].startsWith('--') && !opts.dir) opts.dir = argv[i];
    else throw new Error(`unknown or incomplete argument ${argv[i]}\n${USAGE}`);
  }
  for (const k of ['dir', 'object', 'event', 'field', 'out']) if (!opts[k]) throw new Error(`missing ${k === 'dir' ? '<metadata dir>' : `--${k}`}\n${USAGE}`);
  if (!['insert', 'update', 'delete', 'undelete'].includes(opts.event)) throw new Error(`--event must be insert, update, delete or undelete\n${USAGE}`);
  if (!fs.statSync(opts.dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`not a folder: ${opts.dir}`);
  return opts;
}

function main(argv) {
  const o = parse(argv);
  // state.json: { "<Object>": { "<Field>": value } }, the record state the check starts from.
  const record = o.record ? JSON.parse(fs.readFileSync(o.record, 'utf8')) : undefined;
  for (const [obj, st] of Object.entries(record ?? {})) {
    if (st?.count !== undefined && !(Number.isInteger(st.count) && st.count > 0)) throw new Error(`${o.record}: ${obj}.count must be a positive integer\n${USAGE}`);
    if (st?.rows !== undefined && !(Array.isArray(st.rows) && st.rows.length)) throw new Error(`${o.record}: ${obj}.rows must be a non-empty list\n${USAGE}`);
    if (st?.count !== undefined && st?.rows !== undefined && st.count !== st.rows.length) throw new Error(`${o.record}: ${obj}.count and ${obj}.rows.length differ\n${USAGE}`);
  }
  const result = chain(read(o.dir), { ...o, record });
  fs.writeFileSync(o.out, `${JSON.stringify({ dir: o.dir, ...result }, null, 2)}\n`);
  return o.out;
}

if (require.main === module) {
  try { console.log(main(process.argv.slice(2))); } catch (e) { console.error(e.message); process.exit(2); }
}

module.exports = { main, parse };
