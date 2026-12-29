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
// Scrolled by the page at once: Playwright's own scroll waits for an element that stands still. One that is gone has no middle.
const show = async (h, page) => { await h.evaluate((e, block) => e.scrollIntoView({ block, inline: block, behavior: 'instant' }), (await middle(h, page)) ? 'nearest' : 'center'); return middle(h, page); };
// A lookup that found nothing; two matches or a closed page are errors of their own.
const none = (e) => { if (/NOT_FOUND$/.test(e.code) || e.name === 'TimeoutError') return null; throw e; };

function blocked(end, aim, reason, over) {
  const why = { covered: `it is covered by ${over}`, disabled: 'it is disabled', offPage: 'it is off the page', notShown: 'it does not show, or does not stay still' }[reason];
  throw new SfUiError('DRAG_BLOCKED', `the ${end} ${label(aim)} takes no drag: ${why}. Nothing was dragged`, { end, reason, ...aim, name: asText(aim.name), over });
}

// Playwright's own checks of a click, with no click: visible, still, enabled, and on top at the point the mouse goes to.
// Gives where that point is in its box, since they scroll an element clear of a fixed header.
async function ready(at, end, aim, timeout) {
  const page = at.page();
  // Once more when the page drew the element again during the checks, which leaves this handle with no box.
  for (const until = Date.now() + timeout; ;) {
    const h = await at.elementHandle({ timeout });
    const from = await show(h, page);
    const b = from && (await h.boundingBox());
    const edge = b && (await h.evaluate((e) => ({ x: e.clientLeft, y: e.clientTop })));
    await at.click({ trial: true, timeout, ...(b && { position: { x: from.x - b.x - edge.x, y: from.y - b.y - edge.y } }) }).catch((e) => {
      if (e.name !== 'TimeoutError') throw e;
      const over = e.message.match(/(<[^\n]*>)[^\n]* intercepts pointer events/)?.[1].slice(0, 200);
      blocked(end, aim, over ? 'covered' : /not enabled/.test(e.message) ? 'disabled' : /outside of the viewport/.test(e.message) ? 'offPage' : 'notShown', over);
    });
    if (b && (await h.boundingBox())) return { h, off: { x: from.x - b.x, y: from.y - b.y } };
    if (Date.now() >= until) blocked(end, aim, 'notShown');
  }
}

// A column divider is named on a hidden slider, and the handle beside it is what the mouse drags.
async function handleOf(target) {
  const handle = target.locator('xpath=following-sibling::*[contains(concat(" ", @class, " "), " slds-resizable__handle ")]');
  return (await handle.count()) === 1 ? handle : target;
}

// In the page: where the ends are, and what shows that did not at the first look, or no longer does. keep holds the first look.
function look(source, { target, keep }) {
  const tree = document.createTreeWalker(document);
  const up = (n) => { tree.currentNode = n; return n.assignedSlot || tree.parentNode() || (n.nodeType === 11 ? n.host : null); };
  const kids = (n) => { const s = n.localName === 'slot' ? n.assignedNodes() : []; return s.length ? s : [...(n.shadowRoot || n).childNodes]; };
  const elements = (n) => kids(n).filter((k) => k.nodeType === 1);
  // Its box with every scroll undone, so a scrolled table is no move; null for one that is gone or hidden.
  const boxOf = (n) => {
    const { x, y, width, height } = n?.getBoundingClientRect() ?? {};
    if (!width && !height) return null;
    const box = { x, y, width, height };
    for (let p = n; p && !(p.nodeType === 1 && getComputedStyle(p).position === 'fixed');) { p = up(p); box.x += p?.scrollLeft || 0; box.y += p?.scrollTop || 0; }
    return box;
  };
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
    Object.assign(keep, { places, holder, path, count: holder && elements(holder).length, at: { source: index(places.source), target: index(places.target) }, home: up(places.source) });
  }
  // A holder that the page drew again is found by its path, and a place in it by its index, when there are as many as before.
  const holder = keep.holder?.isConnected ? keep.holder : keep.holder && keep.path.reduce((p, i) => p && elements(p)[i], document.body);
  const place = (end) => {
    if (!keep.holder) return end === 'source' ? source : null;
    const n = keep.places[end];
    if (n.isConnected) return end === 'source' && up(n) !== keep.home ? null : n; // a source that left leaves no place
    const all = holder ? elements(holder) : [];
    return all.length === keep.count ? all[keep.at[end]] : null;
  };
  const [from, to] = [place('source'), place('target')];
  const list = [];
  let own = null; // how many texts stand before the source
  const add = (text, zone, inside) => { const t = `${text ?? ''}`.replace(/\s+/g, ' ').trim(); if (t) list.push({ t, zone, inside }); };
  const fields = { select: (n) => [...n.selectedOptions].map((o) => o.label).join(', '), textarea: (n) => n.value,
    input: (n) => (['checkbox', 'radio'].includes(n.type) ? (n.checked ? 'checked' : 'not checked') : ['hidden', 'password'].includes(n.type) ? '' : n.value) };
  const image = (n) => n.getAttribute('aria-label') || n.getAttribute('alt') || n.getAttribute('title') || n.querySelector('title')?.textContent
    || n.getAttribute('data-key') || (/^data:/.test(n.currentSrc || '') ? '' : (n.currentSrc || '').split(/[?#]/)[0].split('/').pop()) || 'image';
  (function walk(n, zone, inside) {
    if (n.nodeType === 3) add(n.data, zone, inside);
    if (n.nodeType !== 1 || /^(script|style|template)$/.test(n.localName) || (n.localName !== 'slot' && !n.checkVisibility() && getComputedStyle(n).display !== 'contents')) return;
    if (n === source) own = list.length;
    const here = n === from ? 'source' : n === to ? 'target' : zone;
    const within = inside || n === holder;
    if (fields[n.localName]) { add(fields[n.localName](n), here, within); return; }
    if (/^(img|svg)$/.test(n.localName) || n.getAttribute('role') === 'img') add(`[${image(n)}]`, here, within);
    kids(n).forEach((k) => walk(k, here, within));
  }(document.body, 'elsewhere', false));
  if (!keep.first) Object.assign(keep, { first: list, own });
  // The texts of a that are also in b, and the others; one that is there twice counts twice.
  const split = (a, b) => {
    const left = b.map((x) => x.t);
    const out = { both: [], only: [] };
    for (const x of a) { const i = left.indexOf(x.t); if (i >= 0) left.splice(i, 1); out[i < 0 ? 'only' : 'both'].push(x); }
    return out;
  };
  // At most 400 characters, 200 of one text, taken from both ends of the list: a page says what it refused first or last.
  const cut = (all) => {
    const left = all.map(({ t }) => (t.length > 200 ? `${t.slice(0, 197)}...` : t));
    const [head, tail] = [[], []];
    for (let room = 400, last = false; left.length && (room -= left.at(last ? -1 : 0).length) >= 0; last = !last) if (last) tail.unshift(left.pop()); else head.push(left.shift());
    return [...head, ...(left.length ? [`and ${left.length} more`] : []), ...tail].join(' | ');
  };
  const saw = {};
  for (const zone of ['source', 'target', 'elsewhere']) {
    const [was, is] = [keep.first, list].map((all) => all.filter((x) => x.zone === zone));
    const [lost, gained] = [split(was, is).only, split(is, was).only];
    if (lost.length || gained.length) saw[zone] = { ...(lost.length && { lost: cut(lost) }), ...(gained.length && { gained: cut(gained) }) };
  }
  const facts = { ...saw };
  // The source stands elsewhere when a text of what holds both ends went from one side of it to the other.
  const sides = (all, i) => [all.slice(0, i), all.slice(i)].map((side) => side.filter((x) => x.inside));
  const [[a0, z0], [a1, z1]] = [sides(keep.first, keep.own), sides(list, own)];
  const crossed = (from0, from1, to0, to1) => split(split(from0, from1).only, split(to1, to0).only).both.length;
  if (own != null && (crossed(a0, a1, z0, z1) || crossed(z0, z1, a0, a1))) {
    const [was, is] = [[a0.concat(z0), a1.concat(z1)], [a1.concat(z1), a0.concat(z0)]].map(([a, b]) => split(a, b).both);
    // From the first text that stands elsewhere to the last one.
    for (const [end, drop] of [[0, 'shift'], [-1, 'pop']]) while (is.length > 1 && is.at(end).t === was.at(end).t) { is[drop](); was[drop](); }
    facts.order = cut(is);
  }
  // The px onto a target are as seen from the target, so what carries both ends moves and sizes neither.
  const boxes = [source, target].map(boxOf);
  keep.boxes ??= boxes;
  if (boxes[0] && keep.boxes[0] && (!target || (boxes[1] && keep.boxes[1]))) {
    const [d, seen] = [0, 1].map((i) => (k) => (boxes[i] ? boxes[i][k] - keep.boxes[i][k] : 0));
    const [x, y] = ['x', 'y'].map((k) => Math.round(d(k) - seen(k)));
    const [width, height] = ['width', 'height'].map((k) => (Math.round(d(k) - seen(k)) ? Math.round(d(k)) : 0));
    if (x || y) facts.moved = { x, y };
    if (width || height) facts.resized = { width, height };
  }
  return { gone: { source: !source.isConnected, target: target?.isConnected === false }, box: boxes[0], facts, saw: Object.keys(saw).length ? saw : null };
}

// What the drag did, or null when the page has no fact that counts.
function effectOf({ elsewhere, ...own }, by, { started, dropped }) {
  // By an offset only what lies along it: a line of text that opens above moves everything down.
  const along = (k, size) => by[k] && (own.moved?.[k] || own.resized?.[size]);
  if (by) return along('x', 'width') || along('y', 'height') || own.source ? own : null;
  const any = Object.keys(own).length > 0;
  // An HTML5 drag with no drop event did something only when the source stands elsewhere: a list that sorts under the mouse.
  return (started ? own.order || (dropped && (any || elsewhere)) : any) ? { ...own, ...(elsewhere && { elsewhere }) } : null;
}

async function drag(scope, { source: from, to, toScope = scope, by, timeout = 10_000 }) {
  check({ to, by });
  const aimed = async (at, { role = 'button', ...aim }, ms = timeout) => handleOf(await act.resolve(at, { role, ...aim, timeout: ms }));
  const found = async (at, aim, ms) => (await aimed(at, aim, ms)).elementHandle({ timeout: ms });
  const source = await aimed(scope, from);
  const target = to && (await aimed(toScope, to));
  const page = source.page();
  const { mouse } = page;
  // The source last, so that the way to the target leaves it neither off the page nor under a fixed header.
  let dst = target && (await ready(target, 'target', to, timeout)).h;
  const { h: held, off } = await ready(source, 'source', from, timeout);
  let src = held;
  const frame = await src.ownerFrame();
  if (dst && frame !== (await dst.ownerFrame())) throw new SfUiError('BAD_ARGS', 'the source and the target are in different frames', { to });
  // Where to press. The page can draw the source again when the mouse comes over the target, or over the source itself.
  const press = async () => {
    const b = (await src.boundingBox()) ?? (await (src = await found(scope, from, timeout)).boundingBox());
    return b ? { x: b.x + off.x, y: b.y + off.y } : blocked('source', from, 'notShown');
  };
  let start = await press();
  const offset = () => ({ x: start.x + (by.x || 0), y: start.y + (by.y || 0) });
  // The mouse waits where it will release, so a hover style is in both readings.
  const rest = dst ? await middle(dst, page) : offset();
  if (rest) { await mouse.move(rest.x, rest.y); await page.waitForTimeout(200); }
  start = await press();
  const keep = await src.evaluateHandle(() => ({}));
  const see = () => src.evaluate(look, { target: dst, keep });
  const { box: before } = await see();
  const was = [frame, page].map((x) => x.url());
  const went = () => [frame, page].map((x) => x.url()).find((x, i) => x !== was[i]); // the frame's own address, or the page's
  // A dragstart that the page cancels begins no HTML5 drag: the page then follows the mouse itself.
  const events = await src.evaluateHandle(() => {
    const seen = {};
    window.addEventListener('dragstart', (e) => { seen.start = e; }, { capture: true, once: true });
    window.addEventListener('drop', () => { seen.dropped = true; }, { capture: true, once: true });
    return seen;
  });
  let seen = {};
  const hear = async () => { seen = await events.evaluate((s) => ({ started: Boolean(s.start && !s.start.defaultPrevented), dropped: Boolean(s.dropped) })); };
  await act.armToasts(page);
  // A hint that closes when the mouse leaves the target moves the source once more.
  await mouse.move(start.x, start.y);
  await page.waitForTimeout(100);
  start = await press();
  await mouse.move(start.x, start.y);
  // Past the window's edge the page stops hearing the mouse, so the drag would end part way.
  const [end, room] = [by && offset(), page.viewportSize()];
  if (end && (end.x < 0 || end.y < 0 || end.x >= room.width || end.y >= room.height)) {
    throw new SfUiError('DRAG_BLOCKED', `a drag by ${px(by)} ends off the page: ${label(from)} is at ${Math.round(start.x)}, ${Math.round(start.y)} in a ${room.width}x${room.height} viewport. Nothing was dragged; give a smaller offset, or a larger viewport`, { end: 'release', reason: 'offPage', by, from: start, viewport: room });
  }
  // The target as it is now: a page can draw its drop zones again once a drag begins, and past the edge it scrolls under the drag.
  const over = async () => {
    let at = await show(dst, page);
    if (!at) {
      dst = await found(toScope, to, timeout).catch(none);
      at = dst && (await show(dst, page));
    }
    if (!at) throw Object.assign(new Error(`the target ${label(to)} left the page`), { code: 'LEFT' });
    return at;
  };
  let last = start; // where the mouse is
  const move = async (at, steps) => { await mouse.move(at.x, at.y, { steps }); last = at; };
  await mouse.down();
  let released, stopped;
  try {
    await move({ x: start.x + (by ? Math.sign(by.x || 0) : 1) * 5, y: start.y + (by ? Math.sign(by.y || 0) : 1) * 5 }, 2);
    await hear();
    await move(dst ? await over() : end, STEPS);
    await page.waitForTimeout(100); // a page that follows the mouse once a frame catches up
    if (dst) await move(await over()); // drawn again or scrolled on the way, it gets its own dragover
    await hear(); // fails when the page opened another one on the way
  } catch (e) {
    // Playwright starts its messages with the call; any other error with no code is a fault of this tool.
    if (!e.code && !/^\w+\.\w+: /.test(e.message)) throw e;
    stopped = e;
    // So the release drops nothing. Only an HTML5 drag takes the Escape; else the key is the page's, and can close a modal.
    await (seen.started ? page.keyboard.press('Escape') : move(start, STEPS)).catch(() => {});
  } finally {
    await mouse.up();
    released = new Date().toISOString();
  }
  // The page can be another one by now, or be gone.
  const lost = async (e) => { if (!act.lost(e)) throw e; await frame.waitForLoadState('domcontentloaded', { timeout }).catch(() => {}); return {}; };
  if (stopped) {
    await page.waitForTimeout(SETTLE_MS);
    const { saw } = await see().catch(lost);
    const url = went();
    throw Object.assign(new SfUiError('DRAG_STOPPED', `${label(from)} was pressed, then the drag stopped: ${url ? `the page opened ${url}` : stopped.message.split('\n')[0]}. ${seen.started ? 'Escape was pressed and the mouse' : 'The mouse went back to its start and was'} released at ${Math.round(last.x)}, ${Math.round(last.y)}${url ? '' : `: ${saw ? 'read saw for what changed' : 'nothing on the page changed'}`}`, { ...from, name: asText(from.name), to, at: last, url, ...(saw && { saw }) }), { [AT]: { released } });
  }
  let now, effect, unsettled;
  const again = async () => {
    await hear();
    now = await see();
    // Drawn again: measured where its aim finds it. None or two of them is a page that has not settled yet.
    const find = (at, aim) => found(at, aim, 500).catch((e) => { if (!/NOT_FOUND$|^AMBIGUOUS/.test(e.code) && e.name !== 'TimeoutError') throw e; unsettled = e; });
    const [s, t] = [now.gone.source && (await find(scope, from)), now.gone.target && (await find(toScope, to))];
    if (s || t) { src = s || src; dst = t || dst; now = await see(); }
    effect = by && now.gone.source ? null : effectOf(now.facts, by, seen);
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
    await lost(e);
    if (!went()) throw e;
    effect = { url: went() };
  }
  if (effect) return { ...(seen.started && { dropped: seen.dropped }), ...effect, [AT]: { released } };
  const why = by ? (now.gone.source ? `the page drew it again, and its aim now gives ${unsettled?.message ?? 'an element that does not stay'}` : `it did not move or change size along ${px(by)}`)
    : seen.dropped ? 'the page took the drop event, but nothing on it changed'
      : seen.started ? 'the drag began, but the target did not accept the drop (no drop event)'
        : 'no HTML5 drag began, and nothing at the source or the target changed: aim at the part that is draggable';
  throw Object.assign(new SfUiError('DRAG_NO_EFFECT', `${label(from)} was dragged and nothing came of it: ${why}`, { ...from, name: asText(from.name), to, by, ...seen, ...(now.saw && { saw: now.saw }), toasts: act.raised(page), before, after: now.box }), { [AT]: { released } });
}

module.exports = { drag, check };
