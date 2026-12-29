'use strict';

// A drag as a user makes it: a press on the source, mouse moves, a release over a target or at an offset. The browser
// turns the moves into an HTML5 drag by itself (dragstart, dragover, drop) when the source is draggable.
// The page is read before and after, and what changed comes back in words: a page can take a drop and refuse it in text.
const { SfUiError, AT } = require('./errors');
const act = require('./act');

const STEPS = 10; // mouse moves: a drop zone needs a dragover before the drop, a resizer a frame to follow
const SETTLE_MS = 1_000;
const asText = (x) => (x instanceof RegExp ? String(x) : x);
const label = ({ name, role, text }) => `${name || text || role}`;
const px = (by) => `${by.x || 0}, ${by.y || 0} px`;

const middle = async (h) => { const b = await h.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };


// Playwright's own checks of a click, with no click: visible, still, enabled, and on top at its centre.
async function ready(at, end, aim, timeout) {
  await at.click({ trial: true, timeout }).catch((e) => {
    if (e.name !== 'TimeoutError') throw e;
    const over = e.message.match(/(<[^\n]*>)[^\n]* intercepts pointer events/)?.[1].slice(0, 200);
    const reason = over ? 'covered' : /not enabled/.test(e.message) ? 'disabled' : /outside of the viewport/.test(e.message) ? 'offPage' : 'notShown';
    const why = { covered: `it is covered by ${over}`, disabled: 'it is disabled', offPage: 'it is off the page', notShown: 'it does not show, or does not stay still' }[reason];
    throw new SfUiError('DRAG_BLOCKED', `the ${end} "${label(aim)}" takes no drag: ${why}. Nothing was dragged`, { end, reason, ...aim, name: asText(aim.name), over });
  });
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
    Object.assign(keep, { places, holder, path, count: holder && elements(holder).length, at: { source: index(places.source), target: index(places.target) }, parent: up(source), home: up(places.source) });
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
  // What the page itself sets to place the source or what carries it. Only its box moving is the layout around it.
  const own = [];
  for (let n = source; n && n !== keep.holder; n = up(n)) {
    if (n.nodeType === 1) { const c = getComputedStyle(n); own.push(['left', 'top', 'transform', 'translate', 'gridArea', 'order'].map((k) => c[k]).join()); }
  }
  if (!keep.first) Object.assign(keep, { first: list, own: own.join(';') });
  const saw = {};
  const cut = (all) => { const s = all.map((x) => x.t).join(' | '); return s.length > 150 ? `${s.slice(0, 150)}...` : s; };
  const [lost, gained] = [[], []];
  for (const zone of ['source', 'target', 'elsewhere']) {
    const left = list.filter((x) => x.zone === zone);
    const went = keep.first.filter((x) => { if (x.zone !== zone) return false; const i = left.findIndex((y) => y.t === x.t); if (i < 0) return true; left.splice(i, 1); return false; });
    if (went.length || left.length) saw[zone] = { ...(went.length && { lost: cut(went) }), ...(left.length && { gained: cut(left) }) };
    lost.push(...went);
    gained.push(...left);
  }
  // The same texts in another order (a sorted list): the texts from the first one that stands elsewhere.
  const [was, is] = [keep.first.filter((x) => !lost.includes(x)), list.filter((x) => !gained.includes(x))];
  const i = is.findIndex((x, k) => x.t !== was[k]?.t);
  if (i >= 0) saw.order = cut(is.slice(i));
  out.saw = Object.keys(saw).length ? saw : null;
  out.placed = !out.gone && (up(source) === keep.parent ? own.join(';') !== keep.own : !out.saw);
  return out;
}

// What the drag did, or null. By an offset, the element itself must move, resize or hold another value; onto a target, any change counts and is named.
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
  if (seen.started && !seen.dropped) return null;
  const placed = now.placed && (moved.x || moved.y) ? { moved } : null;
  return now.saw || placed ? { ...placed, ...now.saw } : null;
}

async function drag(scope, { source: from, to, toScope = scope, by, timeout = 10_000 }) {
  if (!to === !by) throw new SfUiError('BAD_ARGS', 'give to (the element to drop on) or by (an offset in px), one of them', { to, by });
  if (by && !by.x && !by.y) throw new SfUiError('BAD_ARGS', 'by moves nothing: give x or y in px', { by });
  const aimed = async (at, { role = 'button', ...aim }) => handleOf(await act.resolve(at, { role, ...aim, timeout }));
  const source = await aimed(scope, from);
  const target = to && (await aimed(toScope, to));
  const page = source.page();
  const { mouse } = page;
  await ready(source, 'source', from, timeout);
  if (target) await ready(target, 'target', to, timeout);
  let src = await source.elementHandle({ timeout });
  const dst = target && (await target.elementHandle({ timeout }));
  if (dst && (await src.ownerFrame()) !== (await dst.ownerFrame())) throw new SfUiError('BAD_ARGS', 'the source and the target are in different frames', { to });
  // The mouse waits where it will release, so a hover style is in both readings.
  if (dst) { const at = await middle(dst); await mouse.move(at.x, at.y); await page.waitForTimeout(200); }
  const keep = await src.evaluateHandle(() => ({}));
  const see = () => src.evaluate(look, { target: dst, keep });
  const before = await see();
  const url = page.url();
  // A dragstart that the page cancels begins no HTML5 drag: the page then follows the mouse itself.
  const events = await src.evaluateHandle(() => {
    const seen = {};
    window.addEventListener('dragstart', (e) => { seen.start = e; }, { capture: true, once: true });
    window.addEventListener('drop', () => { seen.dropped = true; }, { capture: true, once: true });
    return seen;
  });
  await act.armToasts(page);
  await src.scrollIntoViewIfNeeded({ timeout });
  const start = await middle(src);
  const offset = by && { x: start.x + (by.x || 0), y: start.y + (by.y || 0) };
  // Past the window's edge the page stops hearing the mouse, so the drag would end part way.
  const room = page.viewportSize();
  if (offset && (offset.x < 0 || offset.y < 0 || offset.x >= room.width || offset.y >= room.height)) {
    throw new SfUiError('DRAG_BLOCKED', `a drag by ${px(by)} ends off the page: "${label(from)}" is at ${Math.round(start.x)}, ${Math.round(start.y)} in a ${room.width}x${room.height} viewport. Nothing was dragged; give a smaller offset, or a larger viewport`, { end: 'release', reason: 'offPage', by, from: start, viewport: room });
  }
  await mouse.move(start.x, start.y);
  await mouse.down();
  let released;
  try {
    await mouse.move(start.x + (by ? Math.sign(by.x || 0) : 1) * 5, start.y + (by ? Math.sign(by.y || 0) : 1) * 5, { steps: 2 });
    if (dst) await dst.scrollIntoViewIfNeeded({ timeout }); // past the edge, the page scrolls under the drag
    const end = dst ? await middle(dst) : offset;
    await mouse.move(end.x, end.y, { steps: STEPS });
    await page.waitForTimeout(100); // a page that follows the mouse once a frame catches up
    if (dst) await mouse.move(end.x, end.y); // a target the drag drew anew gets its own dragover
  } finally {
    await mouse.up();
    released = new Date().toISOString();
  }
  let [now, effect, seen] = [before, null, {}];
  const again = async () => {
    seen = await events.evaluate((s) => ({ started: Boolean(s.start && !s.start.defaultPrevented), dropped: Boolean(s.dropped) }));
    now = await see();
    if (by && now.gone) { // drawn again: measured where its aim finds it now
      const h = await act.resolve(scope, { role: 'button', ...from, timeout: 500 }).then(handleOf).then((at) => at.elementHandle({ timeout: 500 })).catch((e) => { if (act.lost(e)) throw e; return null; });
      if (h) { src = h; now = await see(); }
    }
    effect = effectOf(before, now, by, seen);
    if (page.url() !== url) effect = { ...effect, url: page.url() };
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
    // The drop opened another page, or the page is gone.
    if (!act.lost(e) || page.isClosed()) throw e;
    await page.waitForLoadState('domcontentloaded', { timeout }).catch(() => {});
    if (page.isClosed() || page.url() === url) throw e;
    effect = { url: page.url() };
  }
  if (effect) return { ...(seen.dropped && { dropped: true }), ...effect, [AT]: { released } };
  const why = by ? (now.gone ? 'the page drew it again, and nothing there has that aim now' : `it did not move or change size along ${px(by)}`)
    : seen.dropped ? 'the page took the drop event, but nothing on it changed'
      : seen.started ? 'the drag began, but the target did not accept the drop (no drop event)'
        : 'no HTML5 drag began, and nothing on the page changed: aim at the part that is draggable';
  throw new SfUiError('DRAG_NO_EFFECT', `"${label(from)}" was dragged and nothing came of it within 5 s: ${why}`, { ...from, name: asText(from.name), to, by, ...seen, ...(now.saw && { saw: now.saw }), toasts: act.raised(page), before: before.box, after: now.box });
}

module.exports = { drag };
