'use strict';

// A prototype (an HTML file) as the list of what it draws: each control, heading and text, with its state, its neighbours and the look its own CSS sets.
// The file is someone else's page, so it is drawn with no way out: no cookies, no network, no local file.
const fs = require('node:fs');
const path = require('node:path');
const { SfUiError } = require('./errors');
const { composed } = require('./composed');
const { held, read: controlsOf } = require('./semantics');
const { newContext, resolve } = require('./act');
const { VIEWPORT, byDeadline } = require('./session');

const HOME = 'https://prototype.invalid/'; // a web address, since Chrome lets no web page load a file: URL
const READ_MS = 30_000;
const PRESS_MS = 5_000;
const [QUIET_MS, SETTLE_MS] = [300, 3_000];
const PRESSED = ['tab', 'link', 'checkbox', 'switch', 'radio', 'menuitem']; // what a press takes when no button has the name
// Chrome's own names for some: Date, DateTime, InputTime, ColorWell, and DisclosureTriangle for a summary.
const CONTROLS = ['button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton', 'tab', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'option', 'treeitem', 'Date', 'DateTime', 'InputTime', 'ColorWell', 'DisclosureTriangle'];

// Opens the file in a context of its own and runs run(page, blocked), blocked being the addresses it asked for.
async function inside(browser, file, viewport, run) {
  const body = fs.readFileSync(file);
  // Three locks, as each leaves a way open: the routes miss a WebSocket and a preconnect, which the dead proxy takes, and both miss WebRTC.
  const context = await newContext(browser, { viewport, proxy: { server: 'http://127.0.0.1:1' } });
  try {
    await context.addInitScript(() => { delete window.RTCPeerConnection; delete window.webkitRTCPeerConnection; });
    const blocked = new Set();
    await context.route(() => true, (route) => {
      const request = route.request();
      if (request.url() === HOME) return route.fulfill({ body, contentType: 'text/html; charset=utf-8' });
      blocked.add(request.url().replace(HOME, '').slice(0, 200));
      return request.isNavigationRequest() ? route.fulfill({ status: 204 }) : route.abort(); // 204: the page stays as it is
    });
    const page = await context.newPage();
    return await run(page, blocked);
  } finally { await context.close(); }
}

// Until nothing in the page has changed for a moment: each animation that ends is at its end, and one that does not end is left.
const settle = (page) => page.evaluate(([quiet, limit]) => new Promise((ok) => {
  const rest = () => { for (const a of document.getAnimations()) if (a.effect?.getComputedTiming().endTime !== Infinity) a.finish(); };
  let timer;
  const end = Date.now() + limit;
  const again = () => { clearTimeout(timer); timer = setTimeout(() => { rest(); watch.disconnect(); ok(); }, Math.min(quiet, Math.max(0, end - Date.now()))); };
  const watch = new MutationObserver(again);
  watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  rest();
  again();
}), [QUIET_MS, SETTLE_MS]);

// Every node under root in the order the page holds them (all), and the elements that can have a role of their own (maybe). behind: root is under an open dialog.
const collect = composed((root) => {
  const modal = [...document.querySelectorAll(':modal')].at(-1);
  if (modal && !chain(root).includes(modal)) { if (!chain(modal).includes(root)) return { behind: true, maybe: [] }; root = modal; }
  const [all, maybe] = [[], []];
  const walk = (n) => {
    all.push(n);
    if (n.nodeType !== 1) return;
    if (n.matches('a, button, input, select, textarea, summary, h1, h2, h3, h4, h5, h6, [role]')) maybe.push(n);
    const slotted = n.localName === 'slot' ? n.assignedNodes() : [];
    for (const c of slotted.length ? slotted : below(n)) walk(c);
  };
  walk(root);
  return { root, all, maybe };
});

// The elements, from what collect found and the kind of each maybe (control, heading or null): { kind, i, label, box, el }, where i is its place in maybe
// and el the element whose look counts: none for a control drawn by another element. pictures: what is drawn and is none of them.
const list = composed((found, kinds) => {
  const order = new Map(found.all.map((n, k) => [n, k]));
  const clips = (css) => [css.overflowX, css.overflowY].some((o) => /hidden|clip/.test(o));
  // What a user can see of a box: null when its ancestors cut it off. A box that scrolls cuts nothing, since a user scrolls it.
  // ponytail: a transform, which also holds a fixed or an absolute box, is not looked for.
  const seen = (r, n, position) => {
    let [left, top, right, bottom] = [r.left, r.top, r.right, r.bottom];
    for (const a of chain(up(n))) {
      if (a.nodeType !== 1 || a === document.body || a === document.documentElement) continue;
      if (position === 'fixed') break;
      const css = getComputedStyle(a);
      if ((position === 'absolute' && css.position === 'static') || css.display === 'contents') continue;
      if (clips(css)) { const b = a.getBoundingClientRect(); [left, top, right, bottom] = [Math.max(left, b.left), Math.max(top, b.top), Math.min(right, b.right), Math.min(bottom, b.bottom)]; }
      position = css.position;
    }
    if (right - left <= 1 || bottom - top <= 1 || right + scrollX <= 0 || bottom + scrollY <= 0) return null;
    return { x: r.left + scrollX, y: r.top + scrollY, right: r.right + scrollX, bottom: r.bottom + scrollY, width: r.width, height: r.height };
  };
  const shows = (n) => n.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const boxOf = (n) => (shows(n) ? seen(n.getBoundingClientRect(), n, getComputedStyle(n).position) : null);
  const textBox = (t) => {
    if (t.nodeType === 1) return boxOf(t);
    let el = up(t);
    while (el && (el.nodeType !== 1 || getComputedStyle(el).display === 'contents')) el = up(el);
    if (!el || !shows(el)) return null;
    const range = document.createRange();
    range.selectNodeContents(t);
    return seen(range.getBoundingClientRect(), t, 'static');
  };
  const out = [];
  const own = new Map(); // each control and heading
  for (const [i, n] of found.maybe.entries()) {
    if (!kinds[i]) continue;
    own.set(n, true);
    const box = boxOf(n);
    if (box) { out.push({ kind: kinds[i], i, box, el: n, at: order.get(n) }); continue; }
    // A checkbox hidden under the box its label draws is where that box is, or its label.
    const label = [...(n.labels ?? [])].find(boxOf);
    const mark = label && [...label.querySelectorAll('*')].find((c) => !/\S/.test(c.textContent) && boxOf(c));
    if (label) out.push({ kind: kinds[i], i, box: boxOf(mark ?? label), el: null, at: order.get(n) });
  }
  const holder = (n) => chain(n).find((a) => own.has(a));
  const { text, nodes } = drawnOf(found.root);
  let group = null; // the nodes of one text: no line end and no control parts them
  const groups = [];
  for (const [k, [t, from]] of nodes.entries()) {
    if (holder(t)) { group = null; continue; }
    if (text[from - 1] === '\n') group = null;
    const said = text.slice(from, nodes[k + 1]?.[1] ?? text.length);
    if (!/\S/.test(said)) { if (group) group.said += said; continue; } // a blank is between two elements as often as in one
    const box = textBox(t);
    if (!box) continue;
    if (!group) groups.push(group = { said: '', boxes: [], nodes: [] });
    group.said += said;
    group.boxes.push(box);
    group.nodes.push(t);
  }
  for (const { said, boxes, nodes: its } of groups) {
    const label = said.replace(/\s+/g, ' ').trim();
    if (!/[^\s\p{Cf}\p{Co}]/u.test(label)) continue;
    const [x, y, right, bottom] = [Math.min(...boxes.map((b) => b.x)), Math.min(...boxes.map((b) => b.y)), Math.max(...boxes.map((b) => b.right)), Math.max(...boxes.map((b) => b.bottom))];
    const el = chain(its[0]).find((a) => a.nodeType === 1 && its.every((t) => chain(t).includes(a)));
    // An element that holds more than this text has a box of its own, which is not the text's.
    const more = nodes.some(([t]) => !its.includes(t) && /\S/.test(t.data ?? t.value) && chain(t).includes(el)) || [...own.keys()].some((n) => chain(n).includes(el));
    out.push({ kind: 'text', label, box: { x, y, right, bottom, width: right - x, height: bottom - y }, el, more, at: order.get(its[0]) });
  }
  const pictures = {};
  for (const n of found.all) {
    if (n.nodeType !== 1 || !n.matches('img, svg, canvas, video, iframe, object, embed') || holder(n) || !boxOf(n)) continue;
    pictures[n.localName] = (pictures[n.localName] ?? 0) + 1;
  }
  return { elements: out.sort((a, b) => a.at - b.at), pictures };
});

// What the page's CSS says of each element, in the order of the cascade: { said: [[property, value, important]], counts }. counts is false where
// the rule names any element (*), or a state that a press leaves (hover, focus).
async function rulesOf(els) {
  if (!els.length) return [];
  return held(els, async (cdp, ids) => {
    await cdp.send('DOM.enable');
    await cdp.send('DOM.getDocument', { depth: 0 }); // no node has an id before it
    await cdp.send('CSS.enable');
    const said = (style) => style.cssProperties.filter((p) => !p.disabled).map((p) => [p.name, p.value.replace(/\s*!important$/i, ''), !!p.important]);
    return Promise.all(ids.map(async (objectId) => {
      const { nodeId } = await cdp.send('DOM.requestNode', { objectId });
      const { matchedCSSRules, inlineStyle } = await cdp.send('CSS.getMatchedStylesForNode', { nodeId });
      const rules = matchedCSSRules.filter(({ rule }) => rule.origin === 'regular').map(({ rule, matchingSelectors }) => ({
        said: said(rule.style), counts: matchingSelectors.some((k) => !/(^|[\s>+~])\*$|:(hover|focus|active)/.test(rule.selectorList.selectors[k].text)),
      }));
      return inlineStyle ? [...rules, { said: said(inlineStyle), counts: true }] : rules;
    }));
  });
}

// The look of an element that its rules set: a colour as the page computes it, a size in px. more: its box is not its text's alone.
// ponytail: a logical property (inline-size), a layer's !important and an elliptical corner are not followed.
const look = (el, { rules, more }) => {
  const css = getComputedStyle(el);
  const [asked, given] = [document.createElement('i').style, document.createElement('i').style];
  // Chrome gives a var() as it is written, and a shorthand that holds one has no longhands until it is filled in.
  const fill = (value) => {
    for (let k = 0; k < 20 && /var\(/i.test(value); k += 1) value = value.replace(/var\(\s*(--[^\s,()]+)\s*(?:,((?:[^()]|\([^()]*\))*))?\)/gi, (_, name, other = '') => css.getPropertyValue(name).trim() || other);
    return value;
  };
  const won = {};
  for (const { said, counts } of rules) {
    for (const [name, value, important] of said) {
      asked.cssText = given.cssText = '';
      asked.setProperty(name, value);
      given.setProperty(name, fill(value));
      for (const long of asked) if (important || !won[long]?.important) won[long] = { value: counts ? given.getPropertyValue(long) : '', important };
    }
  }
  const has = (name, test) => !!won[name]?.value && test(won[name].value);
  const colour = (name) => has(name, (v) => !/^(inherit|initial|unset|revert|revert-layer|currentcolor)$/i.test(v)) && !/^transparent$|^rgba\(.*, 0\)$|\/ 0\)$/.test(css.getPropertyValue(name));
  // A length, and not one that follows the window or what holds the element.
  const length = (name) => has(name, (v) => /^0$|\d(px|r?em|r?ex|r?ch|r?cap|r?ic|r?lh|cm|mm|q|in|pc|pt)\b/i.test(v) && !/%|\d([sld]?v(w|h|i|b|min|max)|cq(w|h|i|b|min|max))\b/i.test(v));
  const px = (v) => Math.round(parseFloat(v) * 10) / 10;
  const box = el.getBoundingClientRect();
  const out = {};
  if (colour('color')) out.color = css.color;
  if (length('font-size')) out.fontSize = px(css.fontSize);
  if (more) return out;
  if (colour('background-color')) out.backgroundColor = css.backgroundColor;
  // One value for the four sides or corners when they agree, else each that is set.
  const four = (parts, read, [whole, each]) => {
    const got = parts.map(read);
    if (got.every((v) => v !== undefined && v === got[0])) out[whole] = got[0];
    else parts.forEach((p, k) => { if (got[k] !== undefined) out[each(p)] = got[k]; });
  };
  four(['Top', 'Right', 'Bottom', 'Left'], (p) => (colour(`border-${p.toLowerCase()}-color`) && parseFloat(css[`border${p}Width`]) > 0 ? css[`border${p}Color`] : undefined), ['borderColor', (p) => `border${p}Color`]);
  four(['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'], (p) => (length(`border-${p.replace(/\B[A-Z]/, '-$&').toLowerCase()}-radius`) ? px(css[`border${p}Radius`]) : undefined), ['borderRadius', (p) => `border${p}Radius`]);
  for (const side of ['width', 'height']) if (length(side) && css.display !== 'inline') out[side] = px(box[side]);
  return out;
};

const NEAR_PX = 1; // a browser rounds
const sameRow = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) >= Math.min(a.height, b.height) / 2;
// The nearest element to the left in the row of a, and the nearest one above it.
function neighbours(a, all) {
  const nearest = (some, far) => some.reduce((best, b) => (!best || far(b) < far(best) ? b : best), undefined);
  const aside = (b) => Math.max(0, b.box.x - a.box.right, a.box.x - b.box.right);
  const left = nearest(all.filter((b) => b !== a && b.box.right <= a.box.x + NEAR_PX && sameRow(a.box, b.box)), aside);
  const over = nearest(all.filter((b) => b !== a && b.box.bottom <= a.box.y + NEAR_PX), (b) => Math.hypot(aside(b), a.box.y - b.box.bottom));
  return { ...(left && { rightOf: left.id }), ...(over && { below: over.id }) };
}

// The elements under root (a handle) as { id, kind, role, label, state, rightOf, below, style }, ids in them being those of the neighbours.
async function elementsOf(root) {
  const found = await root.evaluateHandle(collect);
  if (await found.evaluate((f) => f.behind)) throw new SfUiError('NOT_FOUND', 'root is behind a dialog that is open: leave root out to read the dialog');
  const array = async (handle) => [...(await handle.getProperties()).values()].map((h) => h.asElement());
  const controls = await controlsOf(await array(await found.getProperty('maybe')));
  const kinds = controls.map(({ role }) => (CONTROLS.includes(role) ? 'control' : role === 'heading' ? 'heading' : null));
  const listed = await found.evaluateHandle(list, kinds);
  const { elements, pictures } = await listed.evaluate((l) => ({ pictures: l.pictures, elements: l.elements.map(({ el, at, ...e }) => ({ ...e, drawn: !!el })) }));
  const els = await array(await listed.evaluateHandle((l) => l.elements.map((e) => e.el).filter(Boolean)));
  const rules = await rulesOf(els);
  const styles = await Promise.all(els.map((el, k) => el.evaluate(look, { rules: rules[k], more: !!elements.filter((e) => e.drawn)[k].more })));
  const ids = new Set();
  for (const e of elements) {
    const { role, name, named, ignored, ...state } = controls[e.i] ?? {};
    e.label ??= name.replace(/\s+/g, ' ').trim();
    const base = `${e.kind === 'control' ? role : e.kind}:${e.label.slice(0, 60)}`;
    e.id = base;
    for (let n = 2; ids.has(e.id); n += 1) e.id = `${base} #${n}`;
    ids.add(e.id);
    if (e.kind === 'control') Object.assign(e, { role, state });
    e.style = e.drawn ? styles.shift() : {};
  }
  return { pictures, elements: elements.map((e) => ({ id: e.id, kind: e.kind, ...(e.role && { role: e.role }), label: e.label, ...(e.state && { state: e.state }), ...neighbours(e, elements), ...(Object.keys(e.style).length && { style: e.style }) })) };
}

// Draws the file and reads it: { elements, blocked, pictures }. root: the part that is the screen. press: names of buttons to press first, in their order.
// text: one that must show before the read, for a state that comes some time after a press.
async function read(browser, { path: file, root = 'body', press = [], text, viewport = VIEWPORT, timeout = READ_MS }) {
  const at = path.isAbsolute(file ?? '') && /\.html?$/i.test(file) && fs.statSync(file, { throwIfNoEntry: false });
  if (!at || !at.isFile()) throw new SfUiError('BAD_ARGS', `path must be the absolute path of an .html file that exists, not ${file}`, { path: file });
  const wait = { timeout: Math.min(PRESS_MS, timeout / 4) };
  const late = (e) => { throw e.name === 'TimeoutError' ? new SfUiError('TIMEOUT', `the prototype was not read: ${e.message.split('\n')[0]}`, { path: file }) : e; };
  return inside(browser, file, viewport, (page, blocked) => byDeadline((async () => {
    await page.goto(HOME, { timeout });
    await settle(page);
    for (const name of press) {
      await (await resolve(page, { name, role: 'button', others: PRESSED, ...wait })).click(wait);
      await settle(page);
    }
    if (text) { await page.getByText(text).locator('visible=true').first().waitFor(wait); await settle(page); }
    await page.mouse.move(-10, -10); // off the page, so the button pressed last is not read as hovered
    const scope = page.locator(`css=${root}`);
    const count = await scope.count();
    if (count !== 1) throw new SfUiError(count ? 'AMBIGUOUS' : 'NOT_FOUND', `${count} elements of the prototype match root ${root}: give a selector that matches one`, { root, count });
    const { elements, pictures } = await elementsOf(await scope.elementHandle());
    const asked = blocked.size ? { blocked: [...blocked] } : {};
    if (!elements.length) throw new SfUiError('NOT_FOUND', `the prototype draws no control, heading or text in ${root}${blocked.size ? `; it asked for ${blocked.size} files that it does not hold (blocked), and it gets none: save it as one file` : ''}`, { root, ...asked });
    return { elements, ...asked, ...(Object.keys(pictures).length && { pictures }) };
  })(), Date.now() + timeout, 'the file')).catch(late);
}

module.exports = { read };
