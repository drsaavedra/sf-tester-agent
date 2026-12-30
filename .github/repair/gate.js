#!/usr/bin/env node
'use strict';

// gate.js <base> <head> [--pr <n>]: fails when a repair changes what a check expects, naming each line.
// Run the base branch's copy, never the repair's own. Exit 0 pass, 1 refused, 2 it could not judge.
//
// What a repair may change is a short list (FREE, plus new tests and new routes); anything else needs a person.
// A person approves with a review of the exact commit, read from the API. A label, a comment or a word in the text
// would not do: the job that opens the pull request could write those. It cannot review as a user: GITHUB_TOKEN is a Bot.
const { execFileSync } = require('node:child_process');
const { isDeepStrictEqual } = require('node:util');
const { FAIL } = require('../../src/checks');

const ROUTES = 'src/combinations.json';
const TESTS = /^test\/[^/]+\.test\.js$/;
const NEW_TEST_FILE = /^test\/[^/]+\.js$/;
const FREE = [/^src\/.+\.js$/, /^docs\/(?!coverage\/).+/];
// Why a path is held, first match; the src ones come before FREE.
const HELD = [
  [/^src\/tool-limits\.js$/, 'what each tool may do'],
  [/^src\/(checks|replay|cli)\.js$/, 'what decides that a check or a route failed'],
  [/^\.github\//, 'the gate, the must-fail routes and the workflows'],
  [/^package(-lock)?\.json$/, 'the scripts and packages that CI runs'],
  [/^test\/fixture-components\/manifest\.md$/, 'the glossary: its tested column says what was driven'],
  [/^test\/fixture\//, 'the fixture org, which the routes are true of'],
  [/^test\//, 'an existing test, or what one reads'],
];
const heldBy = (file) => HELD.find(([re]) => re.test(file))?.[1];

const gitIn = (dir) => (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
const lines = (text) => text.split('\n').slice(0, text.endsWith('\n') ? -1 : undefined);

// Each changed file: its status letter and its mode at the head. --no-renames: a moved file is a deleted one and a new one.
function changed(git, base, head) {
  const raw = git('diff', '--raw', '-z', '--no-renames', '--no-ext-diff', base, head).split('\0');
  const out = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [, mode, , , status] = raw[i].split(' ');
    out.push({ file: raw[i + 1], status: status[0], mode });
  }
  return out;
}

// The hunks of one file, with no context: where the removed and the added lines start, and the lines.
// --text and --no-textconv: an attribute can never hide a file's lines.
function hunks(git, base, head, file) {
  const out = [];
  for (const l of lines(git('diff', '-U0', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '--text', base, head, '--', `:(literal)${file}`))) {
    const at = l.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,\d+)? @@/);
    if (at) out.push({ from: Number(at[1]), to: Number(at[3]), empty: at[2] === '0', removed: [], added: [] });
    else if (out.length && l[0] === '-') out.at(-1).removed.push(l.slice(1));
    else if (out.length && l[0] === '+') out.at(-1).added.push(l.slice(1));
  }
  return out;
}
const eachLine = (file, h, why) => [
  ...h.removed.map((text, i) => ({ file, line: h.from + i, side: '-', text, why })),
  ...h.added.map((text, i) => ({ file, line: h.to + i, side: '+', text, why })),
];

// Whether added lines stand between top-level statements of the base, so they are inside no existing test. Git can
// show one insertion at several places, so each place that gives the same file is tried.
function betweenTests(base, from, added) {
  const outside = (at) => { const next = base.slice(at).find((l) => l.trim()); return next === undefined || /^[^\s})\]]/.test(next); };
  let [at, block] = [from, [...added]];
  while (at > 0 && base[at - 1] === block.at(-1)) { block = [block.at(-1), ...block.slice(0, -1)]; at -= 1; }
  for (;;) {
    if (outside(at)) return true;
    if (at >= base.length || base[at] !== block[0]) return false;
    block = [...block.slice(1), block[0]];
    at += 1;
  }
}
// An added line that stops tests, or a comment or template left open over the tests after it. ponytail: text only; the
// workflow also runs the base's copy of the tests on the repair, so a trick this misses still weakens nothing.
const STOPS = /\.(skip|only|todo)\(|\bskip\b\s*[:}]|\bprocess\.(exit|exitCode|abort|kill)\b/;
const odd = (added) => { const n = (re) => (added.join('\n').match(re) || []).length; return n(/\/\*/g) !== n(/\*\//g) || n(/`/g) % 2 === 1; };

function testFile(git, base, head, file) {
  const before = lines(git('show', `${base}:${file}`));
  return hunks(git, base, head, file).flatMap((h) => {
    if (h.removed.length) return eachLine(file, h, 'an existing test: a line changed or removed').filter((x) => x.side === '-');
    if (!betweenTests(before, h.from, h.added)) return eachLine(file, h, 'an existing test: a line added inside it');
    if (odd(h.added)) return eachLine(file, h, 'an existing test: a comment or a template is left open over it');
    return eachLine(file, h, 'an existing test file: this stops or skips tests').filter((x) => STOPS.test(x.text));
  });
}

const isCheck = (step) => step?.tool in FAIL || step?.tool === 'sf_verify_checks';
const brief = (x) => { const s = JSON.stringify(x) ?? 'nothing'; return s.length > 160 ? `${s.slice(0, 160)}...` : s; };

// The catalogue by what it holds, not by its text: a route or a placeholder that was there stays as it was.
function catalogue(git, base, head) {
  const [was, now] = [base, head].map((at) => { try { return git('show', `${at}:${ROUTES}`); } catch { return ''; } });
  const lineOf = (text, key) => { const i = lines(text).findIndex((l) => l.includes(key)); return i < 0 ? 1 : i + 1; };
  const bad = (key, text, why) => ({ file: ROUTES, line: lineOf(was, key), side: '-', text, why });
  let next;
  try { next = JSON.parse(now); } catch (e) { return [bad('{', e.message, 'the catalogue is gone or is not JSON')]; }
  const old = JSON.parse(was);
  const out = [];
  for (const [k, v] of Object.entries(old.placeholders)) if (!isDeepStrictEqual(v, next.placeholders?.[k])) out.push(bad(`"${k}": `, `${brief(v)} -> ${brief(next.placeholders?.[k])}`, `placeholder ${k}: a value the routes check against`));
  for (const list of ['combinations', 'candidates']) {
    const all = Array.isArray(next[list]) ? next[list] : [];
    for (const e of old[list] ?? []) {
      const key = `"id": ${JSON.stringify(e.id)}`;
      const same = all.filter((x) => x?.id === e.id);
      if (same.length !== 1) { out.push(bad(key, key, same.length ? `route ${e.id} is there ${same.length} times` : `route ${e.id} was removed`)); continue; }
      for (const k of new Set([...Object.keys(e), ...Object.keys(same[0])])) {
        if (isDeepStrictEqual(e[k], same[0][k])) continue;
        if (k !== 'route' || !Array.isArray(same[0].route)) { out.push(bad(key, `${k}: ${brief(e[k])} -> ${brief(same[0][k])}`, `route ${e.id} changed`)); continue; }
        for (let i = 0; i < Math.max(e.route.length, same[0].route.length); i++) {
          const [a, b] = [e.route[i], same[0].route[i]];
          if (!isDeepStrictEqual(a, b)) out.push(bad(key, `${brief(a)} -> ${brief(b)}`, `route ${e.id} step ${i}${isCheck(a) || isCheck(b) ? ', a step that checks,' : ''} changed`));
        }
      }
    }
  }
  return out;
}

// Every line of base..head that a repair may not write by itself.
function refusals(base, head, dir = process.cwd()) {
  const git = gitIn(dir);
  return changed(git, base, head).flatMap(({ file, status, mode }) => {
    if (['120000', '160000'].includes(mode)) return [{ file, line: 1, side: '+', text: `mode ${mode}`, why: 'a link or a submodule' }];
    if (file === ROUTES) return catalogue(git, base, head);
    if (status === 'A' && NEW_TEST_FILE.test(file)) return [];
    if (status === 'M' && TESTS.test(file)) return testFile(git, base, head, file);
    const why = heldBy(file) ?? (FREE.some((re) => re.test(file)) ? undefined : 'outside what a repair may change (src, docs, new tests, new routes)');
    if (!why) return [];
    const found = hunks(git, base, head, file).flatMap((h) => eachLine(file, h, why));
    return found.length ? found : [{ file, line: 1, side: status === 'D' ? '-' : '+', text: `status ${status}, mode ${mode}`, why }];
  });
}

// The person who approved this exact commit, or undefined: a User (never a Bot), not the author, who can write to the
// repository, and whose last approving, refusing or dismissed review is this approval.
async function approver({ reviews, author, head, canWrite }) {
  const last = new Map();
  for (const r of reviews) if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) last.set(r.user?.login, r);
  for (const [login, r] of last) {
    if (r.state === 'APPROVED' && r.commit_id === head && r.user?.type === 'User' && login !== author && await canWrite(login)) return login;
  }
}

async function approvalOf(pr, head, { repo = process.env.GITHUB_REPOSITORY, token = process.env.GITHUB_TOKEN, get = fetch } = {}) {
  const api = async (at) => {
    const r = await get(`https://api.github.com/repos/${repo}/${at}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error(`GitHub answered ${r.status} for ${at}`);
    return r.json();
  };
  const { user } = await api(`pulls/${pr}`);
  const reviews = [];
  for (let page = 1; ; page++) {
    const some = await api(`pulls/${pr}/reviews?per_page=100&page=${page}`);
    reviews.push(...some);
    if (some.length < 100) break;
  }
  // permission is admin, write, read or none; maintain reads as write.
  const canWrite = async (login) => ['admin', 'write'].includes((await api(`collaborators/${encodeURIComponent(login)}/permission`)).permission);
  return approver({ reviews, author: user.login, head, canWrite });
}

async function main([base, head, flag, pr], { log = console.log, dir, ...inject } = {}) {
  if (!base || !head || (flag && !(flag === '--pr' && /^\d+$/.test(pr ?? '')))) { log('usage: gate.js <base> <head> [--pr <number>]'); return 2; }
  const git = gitIn(dir ?? process.cwd());
  const [from, to] = [git('merge-base', base, head).trim(), git('rev-parse', '--verify', `${head}^{commit}`).trim()];
  const files = changed(git, from, to).length;
  if (!files) { log('The repair changes nothing'); return 2; }
  const found = refusals(from, to, dir);
  // The text is the repair's own, so no control character of it reaches the log, where a line can be a command.
  for (const x of found) log(`REFUSED ${x.file}:${x.line} ${x.why}: ${x.side}${x.text}`.replace(/[\p{Cc}\u2028\u2029]+/gu, ' '));
  log(`checked ${files} files from ${from.slice(0, 7)} to ${to.slice(0, 7)}, refused ${found.length} lines`);
  if (!found.length) return 0;
  const by = pr && await approvalOf(pr, to, inject);
  if (by) { log(`approved by ${by}, for this commit`); return 0; }
  log(pr ? 'A person who can write to the repository must approve this commit in a review, then run the gate again.' : 'A repair may not change these. Fix the tool, or leave a note.');
  return 1;
}

if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.stderr || e.message); process.exitCode = 2; });

module.exports = { refusals, approver, approvalOf, betweenTests, main };
