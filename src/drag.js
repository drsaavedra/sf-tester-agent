'use strict';

// A drag as a user makes it: a press on the source, mouse moves, a release over a target or at an offset. The browser
// turns the moves into an HTML5 drag by itself (dragstart, dragover, drop) when the source is draggable.
// The page is read before and after, and what changed comes back in words: a page can take a drop and refuse it in text.
const { SfUiError, AT } = require('./errors');
const act = require('./act');
const { read } = require('./layer');

const STEPS = 10; // mouse moves: a drop zone needs a dragover before the drop, a resizer a frame to follow
const SETTLE_MS = 1_000;
const asText = (x) => (x instanceof RegExp ? String(x) : x);
const label = ({ name, role, text, row }) => (name || text ? `"${name || text}"` : `${role ?? 'button'} with no name${row ? ` in the row with "${row}"` : ''}`);
const px = (by) => `${by.x || 0}, ${by.y || 0} px`;

// The rules a route meets before its first step.
function check({ to, by }) {
  if (!to === !by) throw new SfUiError('BAD_ARGS', 'give to (the element to drop on) or by (an offset in px), one of them', { to, by });
  if (by && !by.x && !by.y) throw new SfUiError('BAD_ARGS', 'by moves nothing: give x or y in px', { by });
  if (to?.flexiPageApiName && !to.lwcApiName) throw new SfUiError('BAD_ARGS', 'to.flexiPageApiName is the page of a component: give to.lwcApiName with it', { to });
}

// The middle of the part that shows, cut to its scrollers, its frame and the window; null when none of it shows.
async function middle(h, page) {
  const b = await h.boundingBox();
  const { rect, shown } = b ? await h.evaluate(read, { hit: false, withBox: true, settle: false }) : {};
  if (!shown) return null;
  const { width, height } = page.viewportSize();
  const mid = (from, to, shift, room) => { const [a, z] = [Math.max(from + shift, 0), Math.min(to + shift, room)]; return z > a ? (a + z) / 2 : null; };
  const [x, y] = [mid(shown.left, shown.right, b.x - rect.x, width), mid(shown.top, shown.bottom, b.y - rect.y, height)];
  return x == null || y == null ? null : { x, y };
}
// One that is gone or hidden does not scroll, and has no middle. Playwright's scroll jumps, also on a page that scrolls smoothly.
const show = async (h, page) => { await h.scrollIntoViewIfNeeded({ timeout: 1_000 }).catch(() => {}); return middle(h, page); };
// A lookup that found nothing; two matches or a closed page are errors of their own.
const gone = (e) => { if (/NOT_FOUND$/.test(e.code) || e.name === 'TimeoutError') return null; throw e; };

// Playwright's own checks of a click, with no click: visible, still, enabled, and on top at the point the mouse goes to.
// Gives that point, read again after them, since they scroll an element clear of a fixed header.
async function ready(at, end, aim, timeout) {
  const page = at.page();
  const blocked = (reason, over) => {
    const why = { covered: `it is covered by ${over}`, disabled: 'it is disabled', offPage: 'it is off the page', notShown: 'it does not show, or does not stay still' }[reason];
    throw new SfUiError('DRAG_BLOCKED', `the ${end} ${label(aim)} takes no drag: ${why}. Nothing was dragged`, { end, reason, ...aim, name: asText(aim.name), over });
  };
  // Once more when the page drew the element again during the checks, which leaves this handle with no box.
  for (const until = Date.now() + timeout; ;) {
    const h = await at.elementHandle({ timeout });
    const from = await show(h, page);
    const b = from && (await h.boundingBox());
    const edge = b && (await h.evaluate((e) => ({ x: e.clientLeft, y: e.clientTop })));
    await at.click({ trial: true, timeout, ...(b && { position: { x: from.x - b.x - edge.x, y: from.y - b.y - edge.y } }) }).catch((e) => {
      if (e.name !== 'TimeoutError') throw e;
      const over = e.message.match(/(<[^\n]*>)[^\n]* intercepts pointer events/)?.[1].slice(0, 200);
      blocked(over ? 'covered' : /not enabled/.test(e.message) ? 'disabled' : /outside of the viewport/.test(e.message) ? 'offPage' : 'notShown', over);
    });
    const now = b && (await h.boundingBox());
    if (now) return { h, point: { x: now.x + from.x - b.x, y: now.y + from.y - b.y } };
    if (Date.now() >= until) blocked('notShown');
  }
}

// A column divider is named on a hidden slider, and the handle beside it is what the mouse drags.
async function handleOf(target) {
  const handle = target.locator('xpath=following-sibling::*[contains(concat(" ", @class, " "), " slds-resizable__handle ")]');
  return (await handle.count()) === 1 ? handle : target;
}

// In the page: where the source is, and what shows that did not at the first look, or no longer does. keep holds the first look.
function look(source, { target, keep }) {
  const tree = document.createTreeWalker(document);
  const up = (n) => { tree.currentNode = n; return n.assignedSlot || tree.parentNode() || (n.nodeType === 11 ? n.host : null); };
  const kids = (n) => { const s = n.localName === 'slot' ? n.assignedNodes() : []; return s.length ? s : [...(n.shadowRoot || n).childNodes]; };
  const elements = (n) => kids(n).filter((k) => k.nodeType === 1);
  const r = source.getBoundingClientRect();
  const out = { gone: !source.isConnected, box: { x: r.x, y: r.y, width: r.width, height: r.height } };
  // Where it sits with every scroll undone, so a scrolled table is no move.
  for (let n = source; n; n = up(n)) if (n.nodeType === 1) { out.box.x += n.scrollLeft; out.box.y += n.scrollTop; }
  // The nearest element that holds both ends; its two children that hold them are the source's and the target's place.
  if (!keep.first) {
    const line = [];
    for (let n = source; n; n = up(n)) line.push(n);
    const places = { source, target };
    let holder = target;
    for (; holder && !line.includes(holder); holder = up(holder)) places.target = holder;
    if (holder && holder !== source) places.source = line[line.indexOf(holder) - 1];
    const index = (n) => (holder && holder !== n ? elements(holder).indexOf(n) : -1);
    const path = [];
    for (let n = holder; n && n !== document.body; n = up(n)) if (n.nodeType === 1) { let p = up(n); if (p?.nodeType === 11) p = up(p); path.unshift(p ? elements(p).indexOf(n) : -1); }
    Object.assign(keep, { places, holder, path, count: holder && elements(holder).length, at: { source: index(places.source), target: index(places.target) }, parent: up(source), home: up(places.source), boxes: new Map() });
  }
  // A place that the page drew again is the child at its index, when its holder (found by its path when it is new too) has as
  // many as before. A source that left its holder leaves no place.
  const place = (end) => {
    if (!target) return end === 'source' ? source : null;
    const n = keep.places[end];
    if (n.isConnected) return end === 'source' && up(n) !== keep.home ? null : n;
    const holder = keep.holder?.isConnected ? keep.holder : keep.path.reduce((p, i) => p && elements(p)[i], document.body);
    const all = holder ? elements(holder) : [];
    return all.length === keep.count ? all[keep.at[end]] : null;
  };
  const [from, to] = [place('source'), place('target')];
  const list = [];
  const add = (text, zone) => { const t = `${text ?? ''}`.replace(/\s+/g, ' ').trim(); if (t) list.push({ t, zone }); };
  const fields = { select: (n) => [...n.selectedOptions].map((o) => o.label).join(', '), textarea: (n) => n.value,
    input: (n) => (['checkbox', 'radio'].includes(n.type) ? (n.checked ? 'checked' : 'not checked') : ['hidden', 'password'].includes(n.type) ? '' : n.value) };
  const image = (n) => n.getAttribute('aria-label') || n.getAttribute('alt') || n.getAttribute('title') || n.querySelector('title')?.textContent
    || n.getAttribute('data-key') || (/^data:/.test(n.currentSrc || '') ? '' : (n.currentSrc || '').split(/[?#]/)[0].split('/').pop()) || 'image';
  (function walk(n, zone) {
    if (n.nodeType === 3) add(n.data, zone);
    if (n.nodeType !== 1 || /^(script|style|template)$/.test(n.localName) || (n.localName !== 'slot' && !n.checkVisibility() && getComputedStyle(n).display !== 'contents')) return;
    const here = n === from ? 'source' : n === to ? 'target' : zone;
    if (fields[n.localName]) { add(fields[n.localName](n), here); return; }
    if (/^(img|svg)$/.test(n.localName) || n.getAttribute('role') === 'img') add(`[${image(n)}]`, here);
    kids(n).forEach((k) => walk(k, here));
  }(document.body, 'elsewhere'));
  // The source, what carries it, and their siblings, by their boxes. One that shifted alone was placed by the page; one that
  // shifted as a sibling or an ancestor did was pushed by the layout or carried.
  const line = [];
  for (let n = source; n && n !== document.body; n = up(n)) if (n.nodeType === 1) line.push([n, elements(up(n) || n).filter((x) => x !== n)]);
  const boxOf = (n) => { const b = n.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(Math.round); };
  if (!keep.first) { for (const x of line.flat(2)) keep.boxes.set(x, boxOf(x)); Object.assign(keep, { first: list, sibs: elements(up(source)) }); }
  const shift = (n, [i, k]) => { const [a, b] = [keep.boxes.get(n), boxOf(n)]; return a && (a[2] || a[3]) && (b[2] || b[3]) ? `${b[i] - a[i]},${b[k] - a[k]}` : null; };
  const alone = (n, near, at) => { const d = shift(n, at); return d != null && d !== '0,0' && !near.some((x) => shift(x, at) === d); };
  // The source left its parent, or stands elsewhere among the siblings that are still there.
  const still = (all) => { const both = all.filter((n) => keep.sibs.includes(n) && up(n) === keep.parent); return both.indexOf(source); };
  out.sorted = !out.gone && (up(source) !== keep.parent || still(keep.sibs) !== still(elements(keep.parent)));
  out.placed = !out.gone && line.some(([n, near], j) => alone(n, near.concat(line.slice(j + 1).map(([x]) => x)), [0, 1]));
  out.resized = !out.gone && alone(source, line[0][1], [2, 3]);
  const saw = {};
  const cut = (all) => all.slice(0, 20).map(({ t }) => (t.length > 80 ? `${t.slice(0, 80)}...` : t)).join(' | ') + (all.length > 20 ? ` | and ${all.length - 20} more` : '');
  const [lost, gained] = [[], []];
  for (const zone of ['source', 'target', 'elsewhere']) {
    const left = list.filter((x) => x.zone === zone);
    const went = keep.first.filter((x) => { if (x.zone !== zone) return false; const i = left.findIndex((y) => y.t === x.t); if (i < 0) return true; left.splice(i, 1); return false; });
    if (went.length || left.length) saw[zone] = { ...(went.length && { lost: cut(went) }), ...(left.length && { gained: cut(left) }) };
    lost.push(...went);
    gained.push(...left);
  }
  // The same texts in another order (a sorted list): the texts from the first one that stands elsewhere.
  const i = lost.length || gained.length ? -1 : list.findIndex((x, k) => x.t !== keep.first[k].t);
  if (i >= 0) saw.order = cut(list.slice(i));
  out.saw = Object.keys(saw).length ? saw : null;
  return out;
}

// What the drag did, or null. By an offset, the element itself must move, resize or hold another value; onto a target, what changed is named.
function effectOf(before, now, by, seen) {
  const d = (k) => Math.round(now.box[k] - before.box[k]);
  const moved = { x: d('x'), y: d('y') };
  const size = d('width') || d('height') ? { resized: { width: d('width'), height: d('height') } } : null;
  if (by) {
    if (now.gone) return null;
    // Only along the drag: a line of text that opens above moves everything down.
    const along = (by.x && (moved.x || d('width'))) || (by.y && (moved.y || d('height')));
    return along || now.saw?.source ? { ...(along && { moved, ...size }), ...(now.saw?.source && { source: now.saw.source }) } : null;
  }
  // With no drop event, only a change of the source or at an end counts, and an HTML5 drag must have left the source in another place.
  const own = now.sorted || now.placed || now.resized || now.saw?.source || now.saw?.target;
  if (!(seen.dropped ? own || now.saw : seen.started ? now.sorted : own)) return null;
  const px = !now.sorted || !now.saw; // one that changed place says it in words
  return { ...(px && (now.sorted || now.placed) && { moved }), ...(px && now.resized && size), ...now.saw };
}

async function drag(scope, { source: from, to, toScope = scope, by, timeout = 10_000 }) {
  check({ to, by });
  const aimed = async (at, { role = 'button', ...aim }, ms = timeout) => handleOf(await act.resolve(at, { role, ...aim, timeout: ms }));
  const source = await aimed(scope, from);
  const target = to && (await aimed(toScope, to));
  const page = source.page();
  const { mouse } = page;
  // The source last, so that the way to the target leaves it neither off the page nor under a fixed header.
  let dst = target && (await ready(target, 'target', to, timeout)).h;
  const { h: held, point: start } = await ready(source, 'source', from, timeout);
  let src = held;
  const frame = await src.ownerFrame();
  if (dst && frame !== (await dst.ownerFrame())) throw new SfUiError('BAD_ARGS', 'the source and the target are in different frames', { to });
  // The mouse waits where it will release, so a hover style is in both readings.
  const rest = dst && (await middle(dst, page));
  if (rest) { await mouse.move(rest.x, rest.y); await page.waitForTimeout(200); }
  const keep = await src.evaluateHandle(() => ({}));
  const see = () => src.evaluate(look, { target: dst, keep });
  const before = await see();
  const was = [frame, page].map((x) => x.url());
  const went = () => [frame, page].map((x) => x.url()).find((x, i) => x !== was[i]); // the frame's own address, or the page's
  // A dragstart that the page cancels begins no HTML5 drag: the page then follows the mouse itself.
  const events = await src.evaluateHandle(() => {
    const seen = {};
    window.addEventListener('dragstart', (e) => { seen.start = e; }, { capture: true, once: true });
    window.addEventListener('drop', () => { seen.dropped = true; }, { capture: true, once: true });
    return seen;
  });
  await act.armToasts(page);
  const offset = by && { x: start.x + (by.x || 0), y: start.y + (by.y || 0) };
  // Past the window's edge the page stops hearing the mouse, so the drag would end part way.
  const room = page.viewportSize();
  if (offset && (offset.x < 0 || offset.y < 0 || offset.x >= room.width || offset.y >= room.height)) {
    throw new SfUiError('DRAG_BLOCKED', `a drag by ${px(by)} ends off the page: ${label(from)} is at ${Math.round(start.x)}, ${Math.round(start.y)} in a ${room.width}x${room.height} viewport. Nothing was dragged; give a smaller offset, or a larger viewport`, { end: 'release', reason: 'offPage', by, from: start, viewport: room });
  }
  // The target as it is now: a page can draw its drop zones again once a drag begins, and past the edge it scrolls under the drag.
  const over = async () => {
    let at = await show(dst, page);
    if (!at) {
      dst = await aimed(toScope, to).then((found) => found.elementHandle({ timeout })).catch(gone);
      at = dst && (await show(dst, page));
    }
    if (!at) throw new Error(`the target ${label(to)} left the page`);
    return at;
  };
  let last = start; // where the mouse is
  const move = async (at, steps) => { await mouse.move(at.x, at.y, { steps }); last = at; };
  await mouse.move(start.x, start.y);
  await mouse.down();
  let released, stopped;
  try {
    await move({ x: start.x + (by ? Math.sign(by.x || 0) : 1) * 5, y: start.y + (by ? Math.sign(by.y || 0) : 1) * 5 }, 2);
    await move(dst ? await over() : offset, STEPS);
    await page.waitForTimeout(100); // a page that follows the mouse once a frame catches up
    if (dst) await move(await over()); // drawn again or scrolled on the way, it gets its own dragover
  } catch (e) {
    stopped = e;
    await page.keyboard.press('Escape').catch(() => {}); // so the release drops nothing
  } finally {
    await mouse.up();
    released = new Date().toISOString();
  }
  if (stopped) {
    await page.waitForTimeout(SETTLE_MS);
    const { saw } = await see();
    throw Object.assign(new SfUiError('DRAG_STOPPED', `${label(from)} was pressed, then the drag stopped: ${stopped.message.split('\n')[0]}. Escape was pressed and the mouse released at ${Math.round(last.x)}, ${Math.round(last.y)}: ${saw ? 'read saw for what changed' : 'nothing on the page changed'}`, { ...from, name: asText(from.name), to, at: last, ...(saw && { saw }) }), { [AT]: { released } });
  }
  let [now, effect, seen] = [before, null, {}];
  const again = async () => {
    seen = await events.evaluate((s) => ({ started: Boolean(s.start && !s.start.defaultPrevented), dropped: Boolean(s.dropped) }));
    now = await see();
    if (by && now.gone) { // drawn again: measured where its aim finds it now
      const h = await aimed(scope, from, 500).then((at) => at.elementHandle({ timeout: 500 })).catch(gone);
      if (h) { src = h; now = await see(); }
    }
    effect = effectOf(before, now, by, seen);
    if (went()) effect = { ...effect, url: went() };
  };
  try {
    for (const until = Date.now() + 5_000; Date.now() < until && !effect;) {
      await page.waitForTimeout(200);
      await again();
      // A page can put back what its server refused: the effect must still be there a moment later. No drop has none to wait for.
      const refused = to && seen.started && !seen.dropped;
      if (effect || refused) { await page.waitForTimeout(SETTLE_MS); await again(); }
      if (refused) break;
    }
  } catch (e) {
    // The drop opened another page. One that closed or loaded itself again keeps its address, and is an error.
    if (!act.lost(e)) throw e;
    await frame.waitForLoadState('domcontentloaded', { timeout }).catch(() => {});
    if (!went()) throw e;
    effect = { url: went() };
  }
  if (effect) return { ...(seen.started && { dropped: seen.dropped }), ...effect, [AT]: { released } };
  const why = by ? (now.gone ? 'the page drew it again, and nothing there has that aim now' : `it did not move or change size along ${px(by)}`)
    : seen.dropped ? 'the page took the drop event, but nothing on it changed'
      : seen.started ? 'the drag began, but the target did not accept the drop (no drop event)'
        : 'no HTML5 drag began, and nothing at the source or the target changed: aim at the part that is draggable';
  throw new SfUiError('DRAG_NO_EFFECT', `${label(from)} was dragged and nothing came of it: ${why}`, { ...from, name: asText(from.name), to, by, ...seen, ...(now.saw && { saw: now.saw }), toasts: act.raised(page), before: before.box, after: now.box });
}

module.exports = { drag, check };
