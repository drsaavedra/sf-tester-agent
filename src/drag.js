'use strict';

// A drag as a user makes it: a press on the source, mouse moves, a release over a target or at an offset. The browser
// turns the moves into an HTML5 drag by itself (dragstart, dragover, drop) when the source is draggable.
// The page is read before and after: a drag that left it as it was throws, whatever it highlighted on the way.
const { SfUiError, AT } = require('./errors');
const act = require('./act');

const STEPS = 10; // mouse moves: a drop zone needs a dragover before the drop, a resizer a frame to follow
const SETTLE_MS = 1_000;
const asText = (x) => (x instanceof RegExp ? String(x) : x);
const label = ({ name, role, text }) => `${name || text || role}`;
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

// In the page: what shows now. keep holds what the first look found, for the next ones; no target is a drag by an offset.
function look(source, { target, keep }) {
  const tree = document.createTreeWalker(document);
  const up = (n) => { tree.currentNode = n; return n.assignedSlot || tree.parentNode() || (n.nodeType === 11 ? n.host : null); };
  const kids = (n) => { const s = n.localName === 'slot' ? n.assignedNodes() : []; return s.length ? s : [...(n.shadowRoot || n).childNodes]; };
  const textOf = (n) => {
    if (n.nodeType === 3) return n.data;
    if (n.nodeType !== 1 || /^(script|style|template)$/.test(n.localName) || (n.localName !== 'slot' && !n.checkVisibility() && getComputedStyle(n).display !== 'contents')) return '';
    return kids(n).map(textOf).join(' ');
  };
  const flat = (n) => textOf(n).replace(/\s+/g, ' ').trim();
  const box = (n) => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
  const out = { gone: !source.isConnected, source: box(source), page: flat(document.body) };
  if (!target) {
    // Where it sits with every scroll undone, so a scrolled table is no move.
    for (let n = source; n; n = up(n)) if (n.nodeType === 1) { out.source.x += n.scrollLeft; out.source.y += n.scrollTop; }
    return out;
  }
  out.gone = out.gone || !target.isConnected;
  out.target = box(target);
  // The nearest element that holds both; its two children that hold the source and the target are what a drop changes.
  if (!keep.holder) {
    const line = [];
    for (let n = source; n; n = up(n)) line.push(n);
    let branch = null;
    for (let n = target; n; branch = n, n = up(n)) {
      const i = line.indexOf(n);
      if (i >= 0) { keep.holder = n; keep.pair = i && branch ? [line[i - 1], branch] : null; break; }
    }
  }
  const all = kids(keep.holder).filter((n) => n.nodeType === 1);
  out.parts = all.map(flat).filter(Boolean);
  if (!keep.first) keep.first = keep.pair ? all.filter((n) => keep.pair.includes(n)).map(flat).filter(Boolean) : out.parts;
  out.first = keep.first;
  return out;
}

// What the drag changed, or null. Parts that still hold the first ones in order are the same content: a message added
// beside them is no drop. After an HTML5 drag with no drop, a moved box is only the layout around it, so it does not count.
function effectOf(before, now, by, seen) {
  const d = (k, a = now.source, b = before.source) => Math.round(a[k] - b[k]);
  const size = d('width') || d('height') ? { resized: { width: d('width'), height: d('height') } } : null;
  if (by) {
    if (now.gone) return null;
    const moved = { x: d('x'), y: d('y') };
    // Only along the drag: a line of text that opens above moves everything down.
    return (by.x && (moved.x || d('width'))) || (by.y && (moved.y || d('height'))) ? { moved, ...size } : null;
  }
  let same = 0;
  for (const p of now.parts) if (p === before.first[same]) same += 1;
  if (same < before.first.length) return { changed: 'content' };
  if (!now.gone && (seen.dropped || !seen.started)) {
    const moved = { x: d('x') - d('x', now.target, before.target), y: d('y') - d('y', now.target, before.target) };
    if (moved.x || moved.y || size) return { moved, ...size };
  }
  return seen.dropped && now.page !== before.page ? { changed: 'page' } : null;
}

async function drag(scope, { source: from, to, toScope = scope, by, timeout = 10_000 }) {
  if (!to === !by) throw new SfUiError('BAD_ARGS', 'give to (the element to drop on) or by (an offset in px), one of them', { to, by });
  if (by && !by.x && !by.y) throw new SfUiError('BAD_ARGS', 'by moves nothing: give x or y in px', { by });
  const aimed = async (at, { role = 'button', ...aim }) => handleOf(await act.resolve(at, { role, ...aim, timeout }));
  const source = await aimed(scope, from);
  const target = to && (await aimed(toScope, to));
  await ready(source, 'source', from, timeout);
  if (target) await ready(target, 'target', to, timeout);
  const page = source.page();
  const { mouse } = page;
  const src = await source.elementHandle({ timeout });
  const dst = target && (await target.elementHandle({ timeout }));
  if (dst && (await src.ownerFrame()) !== (await dst.ownerFrame())) throw new SfUiError('BAD_ARGS', 'the source and the target are in different frames', { to });
  // The mouse waits where it will release, so a hover style is in both readings.
  if (dst) { const at = await middle(dst); await mouse.move(at.x, at.y); await page.waitForTimeout(200); }
  const keep = await src.evaluateHandle(() => ({}));
  const read = () => src.evaluate(look, { target: dst, keep });
  const before = await read();
  const events = await src.evaluateHandle(() => {
    const seen = { started: false, dropped: false };
    window.addEventListener('dragstart', () => { seen.started = true; }, { capture: true, once: true });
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
    throw new SfUiError('DRAG_BLOCKED', `a drag by ${by.x || 0}, ${by.y || 0} px ends off the page: "${label(from)}" is at ${Math.round(start.x)}, ${Math.round(start.y)} in a ${room.width}x${room.height} viewport. Nothing was dragged; give a smaller offset, or a larger viewport`, { end: 'release', reason: 'offPage', by, from: start, viewport: room });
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
  try {
    for (const until = Date.now() + 5_000; Date.now() < until && !effect;) {
      await page.waitForTimeout(200);
      seen = await events.jsonValue();
      effect = effectOf(before, now = await read(), by, seen);
      if (!effect) continue;
      // A page can put back what its server refused: the effect must still be there a moment later.
      await page.waitForTimeout(SETTLE_MS);
      effect = effectOf(before, now = await read(), by, seen);
    }
  } catch (e) {
    if (!act.lost(e)) throw e;
    effect = { changed: 'url' }; // the drop opened another page
  }
  if (effect) return { ...effect, ...(seen.started && { dropped: seen.dropped }), [AT]: { released } };
  const why = by ? `it did not move or change size along ${by.x || 0}, ${by.y || 0} px`
    : seen.dropped ? 'the page took the drop event, but nothing on it changed'
      : seen.started ? 'the drag began, but the target did not accept the drop (no drop event)'
        : 'no HTML5 drag began, and the source and the target are as they were: aim at the part that is draggable';
  throw new SfUiError('DRAG_NO_EFFECT', `"${label(from)}" was dragged and nothing came of it within 5 s: ${why}`, { ...from, name: asText(from.name), to, by, ...seen, toasts: act.raised(page), before: before.source, after: now.source });
}

module.exports = { drag };
