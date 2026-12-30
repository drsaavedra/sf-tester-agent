#!/usr/bin/env node
'use strict';

// gate.js <base> <head> [--pr <n>]: fails when a repair changes what a check expects, naming each line.
// Run the base branch's copy, never the repair's own. Exit 0 pass, 1 refused, 2 it could not judge.
//
// What a repair may change is a short list (MAY); anything else needs a person. A person approves with a review of the
// exact commit, read from the API. A label, a comment or a word in the text would not do: the job that opens the pull
// request could write those. It cannot review as a user: GITHUB_TOKEN is a Bot.
const { execFileSync } = require('node:child_process');

// By status letter. Lower case and one folder deep, so no file here can stand in for a held one: Checks.js replaces
// checks.js on a Mac, and src/node_modules or docs/CODEOWNERS is none of these.
const MAY = [[/^src\/[a-z0-9-]+\.js$/, 'AMD'], [/^docs\/[a-z0-9-]+\.md$/, 'AMD'], [/^test\/[a-z0-9-]+\.test\.js$/, 'A']];
const HELD = /^src\/(checks|cli|combinations|replay|select|server|tool-limits|validity|xml)\.js$/;
const why = (file, status, mode) => {
  if (['120000', '160000'].includes(mode)) return 'a link or a submodule';
  if (HELD.test(file)) return 'what selects, runs or judges a route';
  return MAY.some(([re, on]) => re.test(file) && on.includes(status)) ? undefined : 'outside what a repair may change (a tool in src, docs/*.md, a new test file)';
};
// A character with nothing to see: one NUL makes git and GitHub show no line of the file, others hide or reorder text, a
// Hangul filler is a blank name in JavaScript, and a variation selector carries data. A space other than the usual one too.
const UNSEEN = /[^\P{C}\t]|[\u2028\u2029\u2800]|\p{DI}|[^\P{Zs} ]/u;
// GitHub shows no more than this of one file until someone asks for it (400 lines or 20 KB), and past 20,000 lines nothing.
const [MOST_LINES, MOST_BYTES] = [400, 20_000];

const gitIn = (dir) => (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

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

// The removed and the added lines of one file. --text and --no-textconv: an attribute can never hide them.
function changedLines(git, base, head, file) {
  const out = [];
  let at;
  for (const l of git('diff', '-U0', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '--text', base, head, '--', `:(literal)${file}`).split('\n')) {
    const hunk = l.match(/^@@ -(\d+)\S* \+(\d+)/);
    if (hunk) at = { '-': Number(hunk[1]), '+': Number(hunk[2]) };
    else if (at && l[0] in at) { out.push({ file, line: at[l[0]], side: l[0], text: l.slice(1) }); at[l[0]] += 1; }
  }
  return out;
}

// Every line of base..head that a repair may not write by itself.
function refusals(base, head, dir = process.cwd()) {
  const git = gitIn(dir);
  return changed(git, base, head).flatMap(({ file, status, mode }) => {
    const held = why(file, status, mode);
    const all = changedLines(git, base, head, file);
    const bytes = all.reduce((n, x) => n + Buffer.byteLength(x.text) + 1, 0);
    if (!held && (all.length > MOST_LINES || bytes > MOST_BYTES)) return [{ file, line: all[0].line, side: all[0].side, text: all[0].text, why: `${all.length} changed lines, ${bytes} bytes: more than a reviewer is shown` }];
    if (!held) return all.filter((x) => x.side === '+' && UNSEEN.test(x.text)).map((x) => ({ ...x, why: 'a character that a reviewer does not see' }));
    return (all.length ? all : [{ file, line: 1, side: status === 'D' ? '-' : '+', text: `status ${status}, mode ${mode}` }]).map((x) => ({ ...x, why: held }));
  });
}

// The person who approved this exact commit: a User (never a Bot) who can write to the repository. Nobody, while the last
// review of one who can write asks for changes.
async function approver({ reviews, head, canWrite }) {
  const last = new Map();
  for (const r of reviews) if (r.user?.type === 'User' && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) last.set(r.user.login, r);
  let by;
  for (const [login, r] of last) {
    const asks = r.state === 'CHANGES_REQUESTED';
    if (!(asks || (r.state === 'APPROVED' && r.commit_id === head)) || !await canWrite(login)) continue;
    if (asks) return undefined;
    by ??= login;
  }
  return by;
}

async function approvalOf(pr, head, { repo = process.env.GITHUB_REPOSITORY, token = process.env.GITHUB_TOKEN, get = fetch } = {}) {
  const api = async (at) => {
    const r = await get(`https://api.github.com/repos/${repo}/${at}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error(`GitHub answered ${r.status} for ${at}`);
    return r.json();
  };
  const reviews = [];
  for (let page = 1; ; page++) {
    const some = await api(`pulls/${pr}/reviews?per_page=100&page=${page}`);
    reviews.push(...some);
    if (some.length < 100) break;
  }
  // permission is admin, write, read or none; maintain reads as write.
  const canWrite = async (login) => ['admin', 'write'].includes((await api(`collaborators/${encodeURIComponent(login)}/permission`)).permission);
  return approver({ reviews, head, canWrite });
}

async function main([base, head, flag, pr], { log = console.log, dir, ...inject } = {}) {
  if (!base || !head || (flag && !(flag === '--pr' && /^\d+$/.test(pr ?? '')))) { log('usage: gate.js <base> <head> [--pr <number>]'); return 2; }
  const git = gitIn(dir ?? process.cwd());
  const [from, to] = [git('merge-base', base, head).trim(), git('rev-parse', '--verify', `${head}^{commit}`).trim()];
  const files = changed(git, from, to).length;
  if (!files) { log('The repair changes nothing'); return 2; }
  const found = refusals(from, to, dir);
  // The text is the repair's own: no control character of it reaches the log, where a line can be a command, and it is cut.
  for (const x of found) log(`REFUSED ${x.file}:${x.line} ${x.why}: ${x.side}${x.text.slice(0, 200)}`.replace(/[\p{C}\u2028\u2029]+/gu, ' '));
  log(`checked ${files} files from ${from.slice(0, 7)} to ${to.slice(0, 7)}, refused ${found.length} lines`);
  if (!found.length) return 0;
  const by = pr && await approvalOf(pr, to, inject);
  if (by) { log(`approved by ${by}, for this commit`); return 0; }
  log(pr ? 'A person who can write to the repository must approve this commit in a review, then run the gate again.' : 'A repair may not change these. Fix the tool, or leave a note.');
  return 1;
}

if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.stderr || e.message); process.exitCode = 2; });

module.exports = { refusals, approver, approvalOf, main };
