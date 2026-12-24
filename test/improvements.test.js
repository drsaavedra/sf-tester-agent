'use strict';

// The improvements log the tester agent keeps: entries persist, a repeat counts up instead of duplicating, and a
// bad entry is refused; a fix hides an entry until it is recorded again. Plain files only, so this runs without a scratch org.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { improvements } = require('..');

test('improvements', { timeout: 30_000 }, async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-')), 'improvements.jsonl');
  const entry = { area: 'lookup', kind: 'broken', what: 'Lookup search shows no results for a name with an apostrophe', tried: 'sf_set_fields', evidence: 'VALUE_NOT_FOUND options []' };

  await t.test('record keeps an entry that list returns', () => {
    const saved = improvements.record(entry, { file });
    assert.equal(saved.seen, 1);
    assert.deepEqual(improvements.list({ file }).map((e) => e.what), [entry.what]);
  });

  await t.test('the same area and what counts up instead of adding a second entry', () => {
    const saved = improvements.record({ ...entry, what: entry.what.toUpperCase(), evidence: 'seen again' }, { file });
    assert.equal(saved.seen, 2);
    const all = improvements.list({ file });
    assert.equal(all.length, 1);
    assert.equal(all[0].evidence, 'seen again', 'the latest evidence is kept');
  });

  await t.test('a reworded repeat counts up when sameAs names the listed entry, and an unknown sameAs is refused', () => {
    const saved = improvements.record({ area: 'lookup', kind: 'broken', what: 'Apostrophe names find nothing in a lookup (again)', sameAs: entry.what }, { file });
    assert.equal(saved.seen, 3);
    assert.equal(saved.what, entry.what, 'the first wording is kept');
    assert.equal(improvements.list({ file, area: 'lookup' }).length, 1);
    assert.throws(() => improvements.record({ area: 'lookup', kind: 'broken', what: 'x', sameAs: 'no such entry' }, { file }), { code: 'NOT_FOUND' });
    assert.equal(improvements.list({ file, area: 'lookup' }).length, 1, 'a refused sameAs adds nothing');
  });

  await t.test('a new entry lists what else its area holds open, and sameAs folds it into the one named', () => {
    const f = path.join(path.dirname(file), 'fold.jsonl');
    const add = (what, more) => improvements.record({ area: 'modal', kind: 'broken', what, ...more }, { file: f });
    assert.equal('sameArea' in add('alone'), false, 'no key when the area holds no other');
    improvements.record({ area: 'list', kind: 'broken', what: 'another area' }, { file: f });
    add('closed'); add('often'); add('often');
    improvements.fix({ area: 'modal', what: 'closed', fixedBy: 'abc1234' }, { file: f });
    const twin = add('often, reworded', { tried: 'sf_press Escape' });
    assert.deepEqual([twin.seen, twin.sameArea], [1, ['often', 'alone']]);
    assert.equal('sameArea' in add('often'), false, 'a repeat has nothing left to match');
    add('often, reworded'); // met again before the fold: both sightings count
    const saved = add('often, reworded', { sameAs: 'often' });
    assert.deepEqual([saved.what, saved.seen, saved.tried, saved.folded], ['often', 5, 'sf_press Escape', true]);
    assert.deepEqual(improvements.list({ file: f, area: 'modal' }).map((e) => [e.what, e.seen, e.folded, e.sameArea]), [['often', 5, undefined, undefined], ['alone', 1, undefined, undefined]]);
  });

  await t.test('sameAs folds only what its own session added, in that file', () => {
    const seed = (name) => {
      const f = path.join(path.dirname(file), name);
      fs.writeFileSync(f, ['one', 'older'].map((what) => `${JSON.stringify({ area: 'tabs', kind: 'broken', what, seen: 1 })}\n`).join(''));
      return f;
    };
    const [a, b, c] = [{}, {}, {}];
    const [f, other] = [seed('older.jsonl'), seed('other.jsonl')];
    const add = (what, sameAs, session, to = f, area = 'tabs') => improvements.record({ area, kind: 'broken', what, sameAs }, { file: to, session });
    assert.equal(add('older', 'one', a).folded, undefined, 'an entry an earlier run added');
    add('new', undefined, a);
    add('new', undefined, a, f, 'list');
    assert.equal(add('new', 'one', b).folded, undefined, 'another session\'s');
    add('new', undefined, c, other); // the same words in the other file, by a session with nothing new in this one
    assert.equal(add('new', 'one', c).folded, undefined, 'another file\'s');
    assert.deepEqual(improvements.list({ file: f, area: 'tabs' }).map((e) => [e.what, e.seen]), [['one', 4], ['older', 1], ['new', 1]]);
    assert.equal(add('new', 'one', a).folded, true, 'control: its own');
    assert.deepEqual(improvements.list({ file: f }).map((e) => [e.area, e.what]), [['tabs', 'one'], ['tabs', 'older'], ['list', 'new']], 'the other area keeps its entry');
    add('new', undefined, b);
    add('other words', 'one', a); // so the next call is no retry
    assert.equal(add('new', 'one', a).folded, undefined, 'an entry it folded once and another session added since');
  });

  await t.test('sameAs naming the entry just added is a repeat of it', () => {
    const f = path.join(path.dirname(file), 'self.jsonl');
    const add = (sameAs) => improvements.record({ area: 'tabs', kind: 'broken', what: 'X', sameAs }, { file: f });
    add(); add();
    const saved = add('X');
    assert.deepEqual([saved.seen, saved.folded], [3, undefined]);
    assert.deepEqual(improvements.list({ file: f }).map((e) => [e.what, e.seen]), [['X', 3]]);
  });

  await t.test('sameAs on another what is a repeat of the entry it names, and the session\'s new entry stays whole', () => {
    const f = path.join(path.dirname(file), 'distinct.jsonl');
    const add = (what, sameAs, tried) => improvements.record({ area: 'tabs', kind: 'broken', what, sameAs, tried }, { file: f });
    add('K');
    const added = add('N', undefined, 'how N was met');
    for (const [what, seen] of [['K', 2], ['K, reworded', 3]]) assert.deepEqual([add(what, 'K').folded, improvements.list({ file: f })[0].seen], [undefined, seen], what);
    assert.deepEqual(improvements.list({ file: f }).map((e) => [e.what, e.seen, e.tried]), [['K', 3, undefined], ['N', 1, added.tried]]);
    assert.equal(add('N', 'K').seen, 4, 'control: N named by its what still folds');
  });

  await t.test('sameAs folds any entry the session added, not only the last one', () => {
    const f = path.join(path.dirname(file), 'any.jsonl');
    const add = (what, sameAs) => improvements.record({ area: 'tabs', kind: 'broken', what, sameAs }, { file: f });
    add('K'); add('A'); add('B');
    assert.equal(add('A', 'K').folded, true);
    assert.deepEqual(improvements.list({ file: f }).map((e) => [e.what, e.seen]), [['K', 2], ['B', 1]]);
  });

  await t.test('a fold called again at once is a retry and counts nothing, and after another call it is a repeat', () => {
    const f = path.join(path.dirname(file), 'retry.jsonl');
    const add = (what, sameAs) => improvements.record({ area: 'tabs', kind: 'broken', what, sameAs }, { file: f });
    add('one'); add('reworded');
    const first = add('reworded', 'one');
    assert.deepEqual([first.seen, first.folded], [2, true]);
    assert.deepEqual(add('reworded', 'one'), first);
    assert.equal(improvements.list({ file: f })[0].seen, 2, 'nothing counted');
    add('another');
    assert.equal(add('reworded', 'one').folded, undefined, 'met again later');
    assert.deepEqual(improvements.list({ file: f }).map((e) => [e.what, e.seen]), [['one', 3], ['another', 1]]);
  });

  await t.test('the area list stops at 1,500 characters, holds each line whole and counts the rest', () => {
    const f = path.join(path.dirname(file), 'long.jsonl');
    const line = (n) => `${n} ${'x'.repeat(398)}`;
    const add = (what) => improvements.record({ area: 'long', kind: 'broken', what }, { file: f });
    const saved = [1, 2, 3, 4, 5].map((n) => add(line(n)));
    assert.equal('dropped' in saved[3], false, 'control: three lines fit');
    const last = add('new');
    assert.deepEqual([last.sameArea, last.dropped], [[1, 2, 3].map(line), 2]);
  });

  await t.test('list filters by area and puts the most seen first', () => {
    improvements.record({ area: 'navigation', kind: 'missing', what: 'No tool opens an app from the App Launcher' }, { file });
    assert.deepEqual(improvements.list({ file, area: 'navigation' }).map((e) => e.area), ['navigation']);
    assert.equal(improvements.list({ file })[0].area, 'lookup');
  });

  await t.test('an entry without an area, a known kind or what happened is refused', () => {
    assert.throws(() => improvements.record({ kind: 'broken', what: 'x' }, { file }), { code: 'BAD_ARGS' });
    assert.throws(() => improvements.record({ area: 'x', kind: 'nice-to-have', what: 'x' }, { file }), { code: 'BAD_ARGS' });
    assert.throws(() => improvements.record({ area: 'x', kind: 'broken' }, { file }), { code: 'BAD_ARGS' });
  });

  await t.test('a fixed entry leaves the default list, stays in all, and reopens when recorded again', () => {
    const nav = { area: 'navigation', what: 'No tool opens an app from the App Launcher' };
    const fixed = improvements.fix({ ...nav, fixedBy: 'abc1234' }, { file });
    assert.equal(fixed.fixed.by, 'abc1234');
    assert.deepEqual(improvements.list({ file, area: 'navigation' }), []);
    assert.equal(improvements.list({ file, area: 'navigation', all: true })[0].fixed.by, 'abc1234');
    const again = improvements.record({ ...nav, kind: 'broken' }, { file });
    assert.equal(again.fixed, undefined);
    assert.equal(again.reopened.by, 'abc1234', 'a regression keeps the fix it undid');
    assert.equal(improvements.list({ file, area: 'navigation' }).length, 1);
  });

  await t.test('fixing an entry that is not in the log, or without a commit, is refused', () => {
    assert.throws(() => improvements.fix({ area: 'lookup', what: 'nothing like this', fixedBy: 'abc1234' }, { file }), { code: 'NOT_FOUND' });
    assert.throws(() => improvements.fix({ area: 'lookup', what: entry.what }, { file }), { code: 'BAD_ARGS' });
  });

  await t.test('an area matches in any case or spacing, in list and in the known and open lists of a refusal', () => {
    const f = path.join(path.dirname(file), 'case.jsonl');
    improvements.record({ area: 'Form', kind: 'broken', what: 'a' }, { file: f });
    assert.deepEqual(improvements.list({ file: f, area: ' form ' }).map((e) => e.what), ['a']);
    assert.deepEqual(improvements.list({ file: f, area: 'lookup' }), [], 'control: another area matches nothing');
    assert.throws(() => improvements.record({ area: 'FORM', kind: 'broken', what: 'b', sameAs: 'x' }, { file: f }), (e) => e.code === 'NOT_FOUND' && e.evidence.known.join() === 'a');
    assert.throws(() => improvements.fix({ area: 'form', what: 'x', fixedBy: 'abc1234' }, { file: f }), (e) => e.code === 'NOT_FOUND' && e.evidence.open.join() === 'a');
    for (const what of ['b', 'b', 'closed']) improvements.record({ area: 'form', kind: 'broken', what }, { file: f });
    improvements.fix({ area: 'form', what: 'closed', fixedBy: 'abc1234' }, { file: f });
    assert.throws(() => improvements.fix({ area: 'form', what: 'x', fixedBy: 'abc1234' }, { file: f }), (e) => { assert.deepEqual(e.evidence.open, ['b', 'a'], 'open ones, most seen first'); return true; });
  });

  await t.test('a line that does not parse is skipped and counted, and a write keeps it', () => {
    const bad = path.join(path.dirname(file), 'bad.jsonl');
    const cut = '{"area":"form","kind":"bro';
    fs.writeFileSync(bad, `${JSON.stringify({ area: 'form', kind: 'broken', what: 'a', seen: 1 })}\n${cut}\nnull\n`);
    const listed = improvements.list({ file: bad });
    assert.deepEqual([listed.map((e) => e.what), listed.skipped], [['a'], 2]);
    assert.equal(improvements.record({ area: 'form', kind: 'broken', what: 'b' }, { file: bad }).seen, 1);
    improvements.fix({ area: 'form', what: 'a', fixedBy: 'abc1234' }, { file: bad });
    const lines = fs.readFileSync(bad, 'utf8').split('\n');
    assert.ok(lines.includes(cut) && lines.includes('null'), 'the bad lines survive both writes');
    assert.deepEqual(improvements.list({ file: bad, all: true }).map((e) => e.what).sort(), ['a', 'b']);
  });

  await t.test('list on a log that does not exist yet is empty', () => {
    assert.deepEqual(improvements.list({ file: path.join(path.dirname(file), 'none.jsonl') }), []);
  });
});
