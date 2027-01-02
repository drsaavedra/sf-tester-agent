'use strict';

// A prototype (an HTML file) as the list of what it draws: each control, heading and text, with its state, its neighbours and the look its own CSS sets,
// and that list held to a page (compare). The file is someone else's page, so it is drawn with no way out: no cookies, no network, no local file.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { SfUiError, lost } = require('./errors');
const { composed } = require('./composed');
const { gone, held, read: controlsOf } = require('./semantics');
const { newContext, resolve } = require('./act');
const { CANNOT_TELL, RELATIONS, RELATION_PX } = require('./checks');
const { READ_CHARS, size } = require('./fit');
const modal = require('./modal');
const { VIEWPORT, browserChannel, byDeadline, distance, end, keepChrome, left } = require('./session');
const { within } = require('./wait');

const HOME = 'https://prototype.invalid/'; // a web address, since Chrome lets no web page load a file: URL
const READ_MS = 30_000;
const PRESS_MS = 5_000;
const CLOSE_MS = 2_000; // past the deadline too, which a file that never stops has used up
const timedOut = (what, evidence) => (e) => { throw e.name === 'TimeoutError' ? new SfUiError('TIMEOUT', `${what}: ${e.message.split('\n')[0]}`, evidence) : e; };
const [QUIET_MS, SETTLE_MS] = [300, 3_000];
const PRESSED = ['tab', 'link', 'checkbox', 'switch', 'radio', 'menuitem']; // what a press takes when no button has the name
// Chrome's own names for some: Date, DateTime, InputTime, ColorWell, and DisclosureTriangle for a summary.
const CONTROLS = ['button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton', 'tab', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'option', 'treeitem', 'Date', 'DateTime', 'InputTime', 'ColorWell', 'DisclosureTriangle'];

// The browser that draws the files of a tester's browser, started once and ended with it. Its WebRTC goes by the proxy or not at all, since a sandboxed
// srcdoc frame runs no init script. The tester's own browser keeps its WebRTC: the page under test can need it.
const drawers = new WeakMap(); // of each, { launched, ready }: the second is ready once it holds a page
const NO_UDP = ['--webrtc-ip-handling-policy', '--force-webrtc-ip-handling-policy'].map((name) => `${name}=disable_non_proxied_udp`); // Chrome takes the first name, its headless shell the second
function drawerOf(browser, timeout) {
  const was = drawers.get(browser);
  if (was) return was;
  const launched = browser.browserType().launch({ channel: browserChannel(), timeout, args: NO_UDP, handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false }).then(keepChrome);
  const own = { launched, ready: launched.then(async (b) => { await b.newPage(); return b; }) }; // a page that stays: with none open between two reads, Chrome sometimes quits
  drawers.set(browser, own);
  const close = () => drop(browser, own);
  own.ready.then((b) => {
    b.on('disconnected', close);
    if (browser.isConnected()) browser.on('disconnected', close); else close();
  }, () => {}); // the read that meets this error lets it go
  return own;
}
// Lets go of it and closes it, now or once it has started. One that did not start has nothing to close, and its read told why.
function drop(browser, own) {
  if (drawers.get(browser) === own) drawers.delete(browser);
  own.launched.then((b) => end({ browser: b }).catch((e) => console.error(`the browser of the prototypes did not close: ${e.message}`)), () => {});
}

// Whether a <meta> gives the charset where Chrome looks for one: in the head, which ends at the first tag that cannot stand in one, and in the first 1,024
// bytes. What a comment, a script or the value of an attribute (srcdoc) holds is no tag.
const TOKEN = /<!--[^]*?(?:-->|$)|<(script|style|title)\b(?:"[^"]*"|'[^']*'|[^"'>])*>[^]*?<\/\1\s*>|<(\/?[a-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi;
function namesCharset(html) {
  let head = true;
  for (const { 2: tag, 3: attributes, index } of html.matchAll(TOKEN)) {
    if (!tag) continue; // a comment, or a script with what it holds
    head &&= /^(html|head|\/?(meta|link|base|noscript|object|script|style|title))$/i.test(tag);
    if (!head && index >= 1024) return false;
    if (/^meta$/i.test(tag) && /charset\s*=/i.test(attributes)) return true;
  }
  return false;
}

// Opens the file in a context of its own and runs run(page, blocked), blocked being the addresses it asked for, all by the deadline. A browser that
// quit can still look open, so one found closed is started again, once: a read changes nothing. One that gives no page, or does not close it, is let go.
async function inside(browser, file, viewport, deadline, run, again = true) {
  const by = (p) => byDeadline(p, deadline, 'the file');
  const body = fs.readFileSync(file);
  // A browser puts the charset of this header above the file's own, so it is given only for a file that names none where a browser looks.
  const contentType = namesCharset(body.toString('latin1')) ? 'text/html' : 'text/html; charset=utf-8';
  // The routes miss a WebSocket and a preconnect, which the dead proxy takes, and both miss WebRTC: NO_UDP, and no constructor for a browser that ignores it.
  const drawer = drawerOf(browser, left(deadline));
  let [context, page] = [];
  try {
    context = await by(newContext(await by(drawer.ready), { viewport, proxy: { server: 'http://127.0.0.1:1' } }));
    await by(context.addInitScript(() => { delete window.RTCPeerConnection; delete window.webkitRTCPeerConnection; }));
    const blocked = new Set();
    let given = false; // once: a form or a link that loads the file again would bring back its first state
    await by(context.route(() => true, (route) => {
      const request = route.request();
      if (request.url() === HOME && !given) { given = true; return route.fulfill({ body, contentType }); }
      blocked.add(request.url().replace(HOME, '').slice(0, 200) || 'the file itself, again');
      return request.isNavigationRequest() ? route.fulfill({ status: 204 }) : route.abort(); // 204: the page stays as it is
    }));
    page = await by(context.newPage());
    return await by(run(page, blocked));
  } catch (e) {
    const quit = /has been closed/.test(e.message);
    if (!page || quit) drop(browser, drawer);
    if (!again || !quit) throw e;
  } finally { // one that went with its browser is closed
    if (page && !await within(context.close().then(() => true, (e) => { if (!lost(e)) throw e; return true; }), CLOSE_MS, false)) drop(browser, drawer);
  }
  return inside(browser, file, viewport, deadline, run, false);
}

// Until nothing in the page has changed for a moment: each animation that ends is at its end. One that does not end is left, and so is one that waits for its
// start, unless its end is what shows a hidden element: a message that fades out later is still there, and one that fades in later is in.
const settle = (page) => page.evaluate(([quiet, limit]) => new Promise((ok) => {
  const shows = (el) => el?.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const rest = () => {
    for (const a of document.getAnimations()) {
      const [time, el, was] = [a.effect?.getComputedTiming(), a.effect?.target, a.currentTime];
      const waits = time && time.localTime < time.delay && !/^(backwards|both)$/.test(time.fill);
      if (!time || time.endTime === Infinity || (waits && shows(el))) continue;
      a.finish();
      if (waits && !shows(el)) a.currentTime = was; // the page can still show it
    }
  };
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
  const modal = topModal();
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

// The elements, from what collect found and the kind of each maybe: { kind, i, label, box, unit, el, more, ports }. i is the place in maybe of it, or of the
// control a text labels; unit the box of both; el what its look is read from, if any. selectors, for a prototype, adds within (those that hold it), row and spot (where the file holds it).
const list = composed((found, { kinds, selectors }) => {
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
  // What scrolls n inside root, each as its place in all and its box.
  const ports = (n) => chain(up(n)).flatMap((a) => {
    if (a.nodeType !== 1 || !order.has(a) || a === document.body || a === document.documentElement) return [];
    const css = getComputedStyle(a);
    if (!/auto|scroll/.test(css.overflowX + css.overflowY) || (a.scrollHeight <= a.clientHeight && a.scrollWidth <= a.clientWidth)) return [];
    const r = a.getBoundingClientRect();
    return [[order.get(a), { x: r.left + scrollX, y: r.top + scrollY, right: r.right + scrollX, bottom: r.bottom + scrollY }]];
  });
  const union = (boxes) => {
    const [x, y, right, bottom] = [Math.min(...boxes.map((b) => b.x)), Math.min(...boxes.map((b) => b.y)), Math.max(...boxes.map((b) => b.right)), Math.max(...boxes.map((b) => b.bottom))];
    return { x, y, right, bottom, width: right - x, height: bottom - y };
  };
  const out = [];
  const own = new Map(); // each control and heading
  const labels = new Map(); // each label of a control, with the place of the control in maybe
  for (const [i, n] of found.maybe.entries()) {
    if (!kinds[i]) continue;
    own.set(n, true);
    for (const l of n.labels ?? []) labels.set(l, i);
    const box = boxOf(n);
    if (box) { out.push({ kind: kinds[i], i, box, el: n, ports: ports(n), at: order.get(n) }); continue; }
    // A checkbox hidden under the box its label draws is where that box is, or its label.
    const label = [...(n.labels ?? [])].find(boxOf);
    const mark = label && [...label.querySelectorAll('*')].find((c) => !/\S/.test(c.textContent) && boxOf(c));
    if (label) out.push({ kind: kinds[i], i, box: boxOf(mark ?? label), el: null, ports: ports(mark ?? label), at: order.get(n) });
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
  const solid = (t) => /\S/.test(t.data ?? t.value);
  const holds = new Map(); // how many text nodes, controls and headings each element holds
  for (const n of [...nodes.map(([t]) => t).filter(solid), ...own.keys()]) for (const a of chain(n)) holds.set(a, (holds.get(a) ?? 0) + 1);
  for (const { said, boxes, nodes: its } of groups) {
    const label = said.replace(/\s+/g, ' ').trim();
    if (!/[^\s\p{Cf}\p{Co}]/u.test(label)) continue;
    const el = chain(its[0]).find((a) => a.nodeType === 1 && its.every((t) => chain(t).includes(a)));
    // An element that holds more than this text has a box of its own, which is not the text's.
    const more = holds.get(el) > its.filter(solid).length;
    out.push({ kind: 'text', label, box: union(boxes), el, more, ports: ports(its[0]), i: chain(its[0]).map((a) => labels.get(a)).find((i) => i !== undefined), at: order.get(its[0]) });
  }
  for (const all of Map.groupBy(out, (e) => e.i ?? e).values()) for (const e of all) e.unit = union(all.map((o) => o.box));
  const pathOf = (n) => {
    if (n.id && document.querySelectorAll(`#${CSS.escape(n.id)}`).length === 1) return `#${CSS.escape(n.id)}`;
    return n.parentElement ? `${pathOf(n.parentElement)} > ${n.localName}:nth-child(${[...n.parentElement.children].indexOf(n) + 1})` : n.localName;
  };
  const spotOf = (n) => { const p = parentOf(n); return p ? `${spotOf(p)}/${[...p.childNodes].indexOf(n)}` : ''; };
  for (const e of selectors ? out : []) {
    e.spot = spotOf(found.all[e.at]);
    const above = chain(found.all[e.at]).filter((a) => a.nodeType === 1);
    e.within = selectors.filter((s) => above.some((a) => a.matches(s)));
    const row = above.findLast((a) => order.has(a) && order.has(a.parentElement) && a.matches('tr, li, [role=row], [role=listitem], [role=treeitem]'));
    if (row) e.row = { at: order.get(row), list: order.get(row.parentElement), ...(row.getRootNode() === document && { selector: pathOf(row.parentElement) }) };
  }
  const pictures = {};
  for (const n of found.all) {
    if (n.nodeType !== 1 || !n.matches('img, svg, canvas, video, iframe, object, embed') || holder(n) || !boxOf(n)) continue;
    pictures[n.localName] = (pictures[n.localName] ?? 0) + 1;
  }
  return { elements: out.sort((a, b) => a.at - b.at), pictures };
});

// What the page's CSS says of each element, in the order of the cascade: { said: [[property, value, important]], counts }. counts is false where
// the rule names any element (*), or needs a state that a press leaves (hover, focus), on the element or in a rule that it is nested in.
const rulesOf = (els) => matched(els, ({ matchedCSSRules, inlineStyle }) => {
  const rules = matchedCSSRules.filter(({ rule }) => rule.origin === 'regular').map(({ rule, matchingSelectors }) => ({
    said: said(rule.style), counts: matchingSelectors.map((k) => rule.selectorList.selectors[k].text).some((s) => !/(^|[\s>+~])\*$/.test(s) && stateless(s)) && (rule.nestingSelectors ?? []).every((s) => listOf(s).some(stateless)),
  }));
  return inlineStyle ? [...rules, { said: said(inlineStyle), counts: true }] : rules;
});
// Whether a selector needs no such state: one in :not() asks for the page at rest. listOf: the selectors of a list, parted by the commas outside brackets.
const stateless = (selector) => !/:(hover|focus|active)/i.test(selector.replace(/:not\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/gi, ''));
const listOf = (selectors) => { let depth = 0; return [...selectors].map((c) => { depth += (c === '(') - (c === ')'); return c === ',' && !depth ? '\n' : c; }).join('').split('\n'); };
const said = (style) => style.cssProperties.filter((p) => !p.disabled).map((p) => [p.name, p.value.replace(/\s*!important$/i, ''), !!p.important]);
// pick of what Chrome's own styles pane reads for each element.
async function matched(els, pick) {
  if (!els.length) return [];
  return held(els, async (cdp, ids) => {
    await cdp.send('DOM.enable');
    await cdp.send('DOM.getDocument', { depth: 0 }); // no node has an id before it
    await cdp.send('CSS.enable');
    return Promise.all(ids.map(async (objectId) => {
      const { nodeId } = await cdp.send('DOM.requestNode', { objectId });
      return pick(await cdp.send('CSS.getMatchedStylesForNode', { nodeId }));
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

const PLACE = Symbol('place'); // where an element stands, hidden from every answer: { box, ports, unit, of }, and within, row and spot of list

// The boxes of two places, each cut to what scrolls it and not the other: a row far down a list stands in the list. One scrolled out has no height.
// part: box, or unit: a control and its label as one box.
function boxesOf(a, b, part = 'box') {
  const cut = (box, [, w]) => {
    const [x, y, right, bottom] = [[box.x, 'x', 'right'], [box.y, 'y', 'bottom'], [box.right, 'x', 'right'], [box.bottom, 'y', 'bottom']].map(([v, low, high]) => Math.min(Math.max(v, w[low]), w[high]));
    return { x, y, right, bottom, width: right - x, height: bottom - y };
  };
  return [[a, b], [b, a]].map(([p, q]) => p.ports.filter(([key]) => !q.ports.some(([other]) => other === key)).reduce(cut, p[part]));
}
const inRow = (boxes) => boxes.every((b) => b.height > 0);
// Whether a stands to b in the relation, rightOf (in one row) or below: one rule for the prototype and the page.
function holds(relation, a, b, part) {
  const boxes = boxesOf(a, b, part);
  return RELATIONS[relation](...boxes) <= RELATION_PX && (relation === 'below' || (inRow(boxes) && RELATIONS.sameRow(...boxes) <= 0));
}
// The nearest element to the left in the row of e, and the nearest one above it: [[relation, element]].
function neighbours(e, all) {
  return ['rightOf', 'below'].flatMap((relation) => {
    let [best, least] = [null, Infinity];
    for (const other of all) {
      if (other === e || !holds(relation, e[PLACE], other[PLACE])) continue;
      const [a, b] = boxesOf(e[PLACE], other[PLACE]);
      const aside = Math.max(0, b.x - a.right, a.x - b.right);
      const far = relation === 'below' ? Math.hypot(aside, a.y - b.bottom) : aside;
      if (far < least) [best, least] = [other, far];
    }
    return best ? [[relation, best]] : [];
  });
}

// What root (a handle) draws: elements, each { id, kind, role, label, state } with its PLACE, and for each the element whose look counts (els, null for
// none) and whether that one holds more than the element (more). behind: what to do when root is under an open dialog. keep: as holding gives it. selectors: as list takes them.
async function elementsOf(root, behind, keep, selectors) {
  const found = keep(await root.evaluateHandle(collect));
  if (await found.evaluate((f) => f.behind)) throw new SfUiError('NOT_FOUND', behind);
  const array = async (handle) => [...(await keep(handle).getProperties()).values()].map((h) => keep(h).asElement());
  const controls = await controlsOf(await array(await found.getProperty('maybe')));
  const kinds = controls.map(({ role }) => (CONTROLS.includes(role) ? 'control' : role === 'heading' ? 'heading' : null));
  const listed = keep(await found.evaluateHandle(list, { kinds, selectors }));
  const { raw, pictures } = await listed.evaluate((l) => ({ pictures: l.pictures, raw: l.elements.map(({ el, at, ...e }) => e) }));
  const els = await array(await listed.evaluateHandle((l) => l.elements.map((e) => e.el)));
  const ids = new Set();
  const elements = raw.map((e) => {
    const { role, name, named, ignored, ...state } = e.kind === 'text' ? {} : controls[e.i];
    const label = e.label ?? name.replace(/\s+/g, ' ').trim();
    const base = `${e.kind === 'control' ? role : e.kind}:${label.slice(0, 60)}`;
    let id = base;
    for (let n = 2; ids.has(id); n += 1) id = `${base} #${n}`;
    ids.add(id);
    return Object.defineProperty({ id, kind: e.kind, ...(e.kind === 'control' && { role }), label, ...(e.kind === 'control' && { state }) }, PLACE, { value: { box: e.box, ports: e.ports, unit: e.unit, of: e.i, within: e.within, row: e.row, spot: e.spot } });
  });
  // Whether all that was read is still on the page: one that left reads as not shown, or with no look.
  const stays = () => found.evaluate((f, all) => [f.root, ...f.maybe, ...all].every((n) => !n || n.isConnected), els);
  return { elements, els, more: raw.map((e) => !!e.more), pictures, stays };
}

// Runs run(keep) and lets go of each handle it kept: the page under test cannot free what one still holds.
async function holding(run) {
  const kept = [];
  try { return await run((handle) => { kept.push(handle); return handle; }); } finally { await Promise.all(kept.map((h) => h.dispose())); }
}

// The elements of a prototype under root, each with its neighbours (rightOf, below: their ids) and its style.
async function drawnBy(root, selectors) {
  const { elements, els, more, pictures } = await elementsOf(root, 'root is behind a dialog that is open: leave root out to read the dialog', (handle) => handle, selectors); // its page closes after the read
  const rules = await rulesOf(els.filter(Boolean));
  for (const [k, e] of elements.entries()) {
    const style = els[k] ? await els[k].evaluate(look, { rules: rules.shift(), more: more[k] }) : {};
    for (const [relation, other] of neighbours(e, elements)) e[relation] = other.id;
    if (Object.keys(style).length) e.style = style;
  }
  return { elements, pictures };
}

function checkFile(file) {
  const at = path.isAbsolute(file ?? '') && /\.html?$/i.test(file) && fs.statSync(file, { throwIfNoEntry: false });
  if (!at || !at.isFile()) throw new SfUiError('BAD_ARGS', `path must be the absolute path of an .html file that exists, not ${file}`, { path: file });
}

// Draws the file and reads it: { elements, blocked, pictures }. root: the part that is the screen. press: names of buttons to press first, in their order.
// text: one that must show before the read, for a state that comes some time after a press. selectors: ones that an ignore of hold names elements by.
async function read(browser, { path: file, root = 'body', press = [], text, selectors = [], viewport = VIEWPORT, timeout = READ_MS }) {
  checkFile(file);
  const wait = { timeout: Math.min(PRESS_MS, timeout / 4) };
  return inside(browser, file, viewport, Date.now() + timeout, async (page, blocked) => {
    await page.goto(HOME, { timeout });
    await settle(page);
    for (const name of press) {
      await (await resolve(page, { name, role: 'button', others: PRESSED, ...wait })).click(wait);
      await settle(page);
    }
    if (text) { await page.getByText(text).locator('visible=true').first().waitFor(wait); await settle(page); }
    await page.mouse.move(-10, -10); // off the page, so the button pressed last is not read as hovered
    const bad = await page.evaluate((all) => all.find((s) => { try { document.body.matches(s); return false; } catch { return true; } }), [root, ...selectors]);
    if (bad !== undefined) throw new SfUiError('BAD_ARGS', `${bad} is no CSS selector`, { selector: bad });
    const scope = page.locator(`css=${root}`);
    const count = await scope.count();
    if (count !== 1) throw new SfUiError(count ? 'AMBIGUOUS' : 'NOT_FOUND', `${count} elements of the prototype match root ${root}: give a selector that matches one`, { root, count });
    const { elements, pictures } = await drawnBy(await scope.elementHandle(), selectors);
    const asked = blocked.size ? { blocked: [...blocked] } : {};
    if (!elements.length) throw new SfUiError('NOT_FOUND', `the prototype draws no control, heading or text in ${root}${blocked.size ? `; it asked for ${blocked.size} files that it does not hold (blocked), and it gets none: save it as one file` : ''}`, { root, ...first('blocked', [...blocked], NOTES) });
    return { elements, ...asked, ...(Object.keys(pictures).length && { pictures }) };
  }).catch(timedOut('the prototype was not read', { path: file }));
}

// What the page draws for each part of a style (want): { differs: { part: [expected, page] }, unread: { part: why }, during, shows, focus }, the last of el, its
// box or the control it stands in. more: el holds other texts too. The box of a text is the nearest element round it that paints one and holds nothing else.
const lookAgainst = composed((el, { want, kind, more, px }) => {
  const text = kind === 'text';
  const pen = new OffscreenCanvas(1, 1).getContext('2d');
  const rgba = (colour) => { // in any notation Chrome gives, as four numbers of 0 to 255
    pen.fillStyle = '#000';
    pen.fillStyle = `color(from ${colour} srgb r g b / alpha)`;
    return pen.fillStyle.match(/^color\(srgb (\S+) (\S+) ([^\s)]+)(?: \/ ([^\s)]+))?\)$/)?.slice(1).map((v) => Math.round(Math.min(1, Math.max(0, Number(v ?? 1) || 0)) * 255));
  };
  const SIDES = ['Top', 'Right', 'Bottom', 'Left'];
  const CORNERS = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'];
  const paints = (n) => { const c = getComputedStyle(n); return c.backgroundImage !== 'none' || rgba(c.backgroundColor)?.[3] !== 0 || SIDES.some((p) => parseFloat(c[`border${p}Width`]) > 0); };
  let holder = el;
  if (text && !more && !paints(el)) {
    const said = (n) => textOf(n, true).replace(/\s+/g, ' ').trim();
    for (const a of chain(up(el))) {
      if (a.nodeType !== 1) continue;
      if (a === document.body || said(a) !== said(el) || a.querySelector('input, select, textarea, button')) break;
      if (paints(a)) { holder = a; break; }
    }
  }
  const [css, own, box] = [getComputedStyle(holder), getComputedStyle(el), holder.getBoundingClientRect()];
  const half = Math.min(box.width, box.height) / 2; // no corner is drawn rounder than this
  const border = (p) => (parseFloat(css[`border${p}Width`]) > 0 ? css[`border${p}Color`] : 'none');
  const radius = (p) => { const v = css[`border${p}Radius`]; return Math.min(half, parseFloat(v) * (/^[\d.]+%/.test(v) ? box.width / 100 : 1)); };
  const [differs, unread] = [{}, {}];
  for (const [part, expected] of Object.entries(want)) {
    const side = part.match(/^border(Top|Right|Bottom|Left)?Color$/);
    const corner = part.match(/^border(\w*)Radius$/);
    if (more && !/^(color|fontSize|backgroundColor)$/.test(part)) { unread[part] = 'its text shares its box with more'; continue; }
    if (part === 'backgroundColor' && css.backgroundImage !== 'none') { unread[part] = 'the page paints an image or a gradient there'; continue; }
    if (typeof expected === 'string') {
      const colours = side ? (side[1] ? [side[1]] : SIDES).map(border) : [part === 'color' ? own.color : rgba(css.backgroundColor)?.[3] === 0 ? 'none' : css.backgroundColor];
      const read = [expected, ...colours].map((c) => (c === 'none' ? c : rgba(c)?.join()));
      if (read.includes(undefined)) unread[part] = `a colour that cannot be read (${[expected, ...colours][read.indexOf(undefined)]})`;
      else if (read.some((c) => c !== read[0])) differs[part] = [expected, [...new Set(colours)].join(' ')];
      continue;
    }
    const sizes = corner ? (corner[1] ? [corner[1]] : CORNERS).map(radius) : [part === 'fontSize' ? parseFloat(own.fontSize) : box[part]];
    const meant = corner ? Math.min(half, expected) : expected;
    const off = part === 'fontSize' ? 0.1 : px; // no pixel grid rounds a font size
    if (sizes.some((v) => Math.abs(v - meant) > off)) differs[part] = [expected, sizes.length > 1 && new Set(sizes).size > 1 ? sizes.map((v) => Math.round(v * 10) / 10).join(' ') : Math.round(sizes[0] * 10) / 10];
  }
  const moving = [el, holder].some((n) => n.getAnimations().some((a) => a.playState === 'running' && a.effect.getComputedTiming().endTime !== Infinity));
  const boxed = chain(el).find((n) => n.nodeType === 1 && getComputedStyle(n).display !== 'contents');
  return { differs, unread, during: moving ? 'an animation' : undefined, shows: el.isConnected && boxed.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
    focus: [el, holder, standsFor(el, 'control')].some((n) => n.matches(':focus')) };
});

// The innermost element under root that the mouse is on and that has a box, if any. :is(): a page with no doctype takes :hover alone for links only.
const underMouse = composed((root) => {
  let on = null;
  for (let n = root; n; n = (n.localName === 'slot' && n.assignedNodes().length ? n.assignedNodes() : below(n)).find((c) => c.nodeType === 1 && c.matches(':is(:hover)'))) {
    if (!n.matches(':is(:hover)')) return null;
    if (n.getClientRects().length) on = n;
  }
  return on;
});
// Reads each look again with the mouse off the page when it was on what is compared, then puts it back: a look that only the mouse gives is not the
// page's. One that does not show without the mouse keeps its first look.
async function atRest(page, root, looks, keep) {
  const on = looks.length && keep(await root.evaluateHandle(underMouse)).asElement();
  const box = on && await on.boundingBox();
  if (!box) return;
  const [x, y] = await on.evaluate((n) => { // the middle of its part in the window, from its corner
    const r = n.getBoundingClientRect();
    return [(Math.max(r.left, 0) + Math.min(r.right, innerWidth)) / 2 - r.left, (Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2 - r.top];
  });
  try {
    await page.mouse.move(-10, -10);
    await root.evaluate(composed(async (_, els) => {
      const all = [...new Set(els.flatMap(chain))].filter((n) => n.nodeType === 1);
      const moves = (n) => n.getAnimations().some((a) => a instanceof CSSTransition && a.playState === 'running');
      for (const end = Date.now() + 1_000; all.some(moves) && Date.now() < end;) await new Promise((ok) => { setTimeout(ok, 50); });
    }), looks.map((l) => l.el));
    for (const l of looks) { const seen = await l.el.evaluate(lookAgainst, l.args); if (seen.shows) l.seen = seen; }
  } finally { await page.mouse.move(box.x + x, box.y + y).catch((e) => { if (!lost(e)) throw e; }); }
}

// Each element of the prototype (mine) with the page's (theirs) of its role and label, as a Map: several pair up in order or, when the page has more or fewer,
// where they stand as drawn. Last, any other of that label, but no text for a control. What is not asked now gets only what the asked ones leave.
function pairUp(mine, theirs, ignored, asked) {
  const key = (e) => `${e.role ?? e.kind}\n${e.label}`;
  const [groups, others] = [Map.groupBy(mine, key), Map.groupBy(theirs, key)];
  const pairs = new Map();
  for (const [k, some] of groups) if (others.get(k)?.length === some.length) some.forEach((p, n) => pairs.set(p, others.get(k)[n]));
  const sure = [...pairs].filter(([p]) => !ignored.has(p.id));
  // How e stands to each of refs, one bit for a relation in one direction, so that a pair costs no more than a look at the bits both have.
  const stands = (e, refs) => Uint8Array.from(refs, (a) => ['rightOf', 'below'].reduce((bits, r) => (bits << 2) | (holds(r, e[PLACE], a[PLACE]) << 1) | holds(r, a[PLACE], e[PLACE]), 0));
  const COUNT = Array.from({ length: 16 }, (_, n) => [1, 2, 4, 8].filter((bit) => n & bit).length);
  const fit = (its, those) => its.reduce((sum, bits, n) => sum + COUNT[bits & those[n]], 0);
  for (const [k, some] of groups) {
    const those = others.get(k) ?? [];
    if (!those.length || pairs.has(some[0])) continue;
    // best[i][j]: the most that some from i and those from j can fit, in their order. One left over takes what is free below.
    // Where two fit alike, the one asked goes first: all of those together count less than one fit.
    const built = those.map((q) => stands(q, sure.map(([, b]) => b)));
    const score = some.map((p) => {
      const meant = ignored.has(p.id) ? null : stands(p, sure.map(([a]) => a));
      return built.map((its) => (meant ? fit(meant, its) * (some.length + 1) : 0) + (asked.has(p) ? 1 : 0));
    });
    const best = Array.from({ length: some.length + 1 }, () => Array(those.length + 1).fill(0));
    for (let i = some.length - 1; i >= 0; i -= 1) for (let j = those.length - 1; j >= 0; j -= 1) best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], best[i + 1][j + 1] + score[i][j]);
    for (let [i, j] = [0, 0]; i < some.length && j < those.length;) {
      if (best[i][j] === best[i + 1][j + 1] + score[i][j]) { pairs.set(some[i], those[j]); i += 1; j += 1; } else if (best[i][j] === best[i][j + 1]) j += 1; else i += 1;
    }
  }
  const free = new Set(theirs);
  for (const q of pairs.values()) free.delete(q);
  for (const p of mine) {
    if (pairs.has(p) || !p.label) continue;
    const suits = (e) => e?.label === p.label && (p.kind !== 'control' || e.kind === 'control');
    const q = [...free].find(suits);
    const from = !q && asked.has(p) && mine.find((o) => !asked.has(o) && suits(pairs.get(o)));
    if (from) { pairs.set(p, pairs.get(from)); pairs.delete(from); } else if (q) { pairs.set(p, q); free.delete(q); }
  }
  return pairs;
}

// What the page has in the place of each element it does not show, as a Map: one of the same role, in no pair, beside, above or below the same
// elements, then with the label most alike. One with none of its neighbours has none. Nothing is placed by what is ignored.
function inPlaceOf(mine, theirs, pairs, ignored) {
  const roleOf = (e) => e.role ?? e.kind;
  const sides = (all, known) => { // what stands next to each, of those that are known: a Map of each to its id in the prototype
    const out = new Map(all.map((e) => [e, new Set()]));
    for (const e of all) {
      for (const [r, other] of neighbours(e, all)) {
        if (known.has(other)) out.get(e).add(`${r} ${known.get(other)}`);
        if (known.has(e)) out.get(other).add(`${known.get(e)} ${r}`);
      }
    }
    return out;
  };
  const counted = mine.filter((p) => !ignored.has(p.id));
  const missing = counted.filter((p) => !pairs.has(p));
  if (!missing.length) return new Map();
  const taken = new Set(pairs.values());
  const known = counted.filter((p) => pairs.has(p));
  const left = new Set(mine.filter((p) => ignored.has(p.id)).map((p) => pairs.get(p)));
  const [meant, built] = [sides(counted, new Map(known.map((p) => [p, p.id]))), sides(theirs.filter((q) => !left.has(q)), new Map(known.map((p) => [pairs.get(p), p.id])))];
  const near = missing.flatMap((p) => theirs.filter((q) => !taken.has(q) && roleOf(q) === roleOf(p)).flatMap((q) => {
    const shared = [...meant.get(p)].filter((side) => built.get(q).has(side)).length;
    return shared ? [{ p, q, shared, far: distance(p.label, q.label) }] : [];
  })).sort((a, b) => b.shared - a.shared || a.far - b.far);
  const out = new Map();
  for (const { p, q } of near) if (!out.has(p) && !taken.has(q)) { out.set(p, q); taken.add(q); }
  return out;
}

// The elements that stand elsewhere on the page, as a Map of each to what the prototype says and the page does not. pairs: the elements that count, each
// with its own of the page. asked: those that can fail. told and unread take what is no failure.
function moved(pairs, asked, told, unread) {
  const at = (e) => pairs.get(e)[PLACE];
  // A control and its label are one box where the prototype holds the relation so, since the platform puts its labels where it wants.
  const broken = (r, a, b) => { const part = holds(r, a[PLACE], b[PLACE], 'unit') ? 'unit' : 'box'; return !holds(r, at(a), at(b), part); };
  const all = [...pairs.keys()];
  const sameUnit = (a, b) => a[PLACE].of !== undefined && a[PLACE].of === b[PLACE].of;
  let edges = [];
  for (const a of all) {
    for (const [r, b] of neighbours(a, all)) {
      if (!asked.has(a) && !asked.has(b)) continue;
      if (sameUnit(a, b)) {
        const side = [['rightOf', a, b, 'rightOf'], ['rightOf', b, a, 'leftOf'], ['below', a, b, 'below'], ['below', b, a, 'above']].find(([s, x, y]) => holds(s, at(x), at(y)));
        if (side?.[3] !== r) told(a, 'position', `${side?.[3] ?? 'over'} ${b.id}, its label or control, not ${r}`);
      } else if (r === 'rightOf' && !inRow(boxesOf(at(a), at(b)))) unread(asked.has(a) ? a : b, 'position', `${r} ${b.id}: one of the two is scrolled out of view`);
      else if (broken(r, a, b)) edges.push([r, a, b]);
    }
  }
  // A relation has two ends, and one of them moved: the one with the most broken relations, to any element.
  const wide = (e) => all.filter((o) => o !== e && !sameUnit(e, o) && [[e, o], [o, e]].some(([a, b]) => ['rightOf', 'below'].some((r) => holds(r, a[PLACE], b[PLACE]) && broken(r, a, b)))).length;
  const ends = () => [...new Set(edges.flatMap(([, a, b]) => [a, b]))].filter((e) => asked.has(e));
  const counts = new Map(ends().map((e) => [e, wide(e)]));
  const out = new Map();
  while (edges.length) {
    const e = ends().reduce((x, y) => (counts.get(y) > counts.get(x) ? y : x));
    out.set(e, edges.filter((x) => x.includes(e)).map(([r, a, b]) => (a === e ? `${r} ${b.id}` : `${r === 'below' ? 'above' : 'leftOf'} ${a.id}`)));
    edges = edges.filter((x) => !x.includes(e));
  }
  return out;
}

// Holds what read returned (elements) to what scope draws, or throws PROTOTYPE_MISMATCH: docs/reference.md has the shape of both answers. ignore: [{ ids, reason }].
// Lightning can draw a component anew in the middle of a read: all of it is then read again, with nothing kept, until the deadline.
function compare(scope, elements, { timeout = READ_MS, ...options } = {}) {
  const until = Date.now() + timeout;
  let [at, left] = [scope]; // left: the error of the last read that an element left
  const again = async () => {
    for (;;) {
      try { return await holding((keep) => against(at, elements, options, keep, left)); } catch (e) {
        if (!e.evidence?.detached || e === left) throw e;
        left = new SfUiError(e.code, 'an element left the page while it was read: compare again', e.evidence);
        if (Date.now() >= until) throw left;
        at = await at.newer?.() ?? at; // a dialog drawn anew is another one to its scope
      }
    }
  };
  return byDeadline(again(), until, 'the page').catch((e) => { throw left && e.name === 'TimeoutError' ? left : e; })
    .catch(timedOut('nothing was compared (wait until the page answers, or compare one component of it)'));
}
// left: the error to give when this is a second read and scope is not there any more.
async function against(scope, elements, { ignore = [], only }, keep, left) {
  const ids = new Set(elements.map((e) => e.id));
  const ignored = new Map(ignore.flatMap((x) => x.ids.map((id) => [id, x.reason])));
  const unknown = [...ignored.keys(), ...(only ?? [])].filter((id) => !ids.has(id));
  if (unknown.length) throw new SfUiError('BAD_ARGS', `the prototype has no element ${unknown.join(', ')}: give ids as the read gave them`, { unknown });
  if ([...ignored.values()].some((reason) => !/\S/.test(reason ?? ''))) throw new SfUiError('BAD_ARGS', 'give each ignore a reason: why it is not the design');
  const both = (only ?? []).filter((id) => ignored.has(id));
  if (both.length) throw new SfUiError('BAD_ARGS', `only names what ignore leaves out: ${both.join(', ')}`, { both });
  const asked = new Set(elements.filter((e) => !ignored.has(e.id) && (!only || only.includes(e.id))));
  if (!asked.size) throw new SfUiError('BAD_ARGS', 'no element is left to compare', { elements: elements.length, ignored: ignored.size });

  const root = keep(await scope.elementHandle(left && { timeout: 1_000 }).catch((e) => { throw left && e.name === 'TimeoutError' ? left : e; }));
  const behind = 'what is compared is behind a dialog that is open: compare the dialog (inModal), or close it first';
  const dialog = await modal.standing(scope.page(), root);
  if (dialog.covers) throw new SfUiError('NOT_FOUND', behind);
  const { elements: theirs, els, more, stays } = await elementsOf(root, behind, keep);
  const pairs = pairUp(elements, theirs, ignored, asked);
  const instead = inPlaceOf(elements, theirs, pairs, ignored);
  const [failures, notes, gaps] = [new Map(), {}, {}];
  const fail = (e, what, expected, page, extra) => { failures.set(e, { ...failures.get(e), [what]: { expected, page, ...extra } }); };
  const told = (e, what, said) => { (notes[e.id] ??= {})[what] = said; };
  const unread = (e, what, why) => { (gaps[e.id] ??= {})[what] = why; };
  const hider = await root.evaluate(composed((n) => { const by = hiderOf(n); return by && tagOf(by); })) ?? dialog.hiddenBy;
  const hides = hider && `${hider} hides this part of the page, or the dialog in it, from assistive tech, so no control or heading of it can be read: check it with sf_wait`;
  const [looks, open] = [[], new Set()]; // looks: each element with a style to compare. open: those not compared
  for (const e of asked) {
    const q = pairs.get(e);
    if (!q && hides && e.kind !== 'text') { unread(e, 'presence', hides); open.add(e); continue; }
    if (!q) {
      const other = instead.get(e);
      if (other) fail(e, 'label', e.label, other.label); else fail(e, 'presence', 'shown', 'not shown');
      continue;
    }
    const [role, its] = [e, q].map((x) => x.role ?? x.kind);
    if (role !== its) { if (hides) unread(e, 'role', hides); else told(e, 'role', its); }
    const count = (all) => all.filter((x) => (x.role ?? x.kind) === role && x.label === e.label).length;
    if (count(theirs) > count(elements)) told(e, 'count', count(theirs));
    // What is chosen in a list is what the field holds, not the design.
    const states = Object.keys(e.state ?? {}).filter((k) => !(role === 'option' && /^(selected|checked)$/.test(k)));
    const known = states.filter((k) => q.state && k in q.state);
    if (known.length < states.length) unread(e, 'state', states.filter((k) => !known.includes(k)).join(', '));
    const wrong = known.filter((k) => e.state[k] !== q.state[k]);
    if (wrong.length) fail(e, 'state', ...[e, q].map((x) => Object.fromEntries(wrong.map((k) => [k, x.state[k]]))));
    if (!e.style) continue;
    const k = theirs.indexOf(q);
    if (!els[k]) { unread(e, 'style', 'the page draws it with another element'); continue; }
    const args = { want: e.style, kind: q.kind, more: more[k], px: RELATION_PX };
    looks.push({ e, el: els[k], args, seen: await els[k].evaluate(lookAgainst, args) });
  }
  if (!await stays()) throw gone(); // before the mouse moves, which can take a panel away
  await atRest(scope.page(), root, looks, keep);
  for (const { e, seen: { differs, unread: gap, during, focus } } of looks) {
    const parts = Object.entries(differs);
    // The focus stays where it is, so what it may have changed is no failure, and no pass.
    if (focus && parts.length) { for (const [part, v] of parts) gap[part] = `${v[1]} now, but it has the focus: sf_press Tab to move the focus, then compare again`; open.add(e); }
    else if (parts.length) fail(e, 'style', ...[0, 1].map((i) => Object.fromEntries(parts.map(([part, v]) => [part, v[i]]))), during && { during });
    if (Object.keys(gap).length) unread(e, 'style', gap);
  }
  const counted = new Map([...pairs].filter(([p]) => !ignored.has(p.id)));
  const mineOf = new Map([...counted].map(([p, q]) => [q, p]));
  for (const [e, expected] of moved(counted, asked, told, unread)) fail(e, 'position', expected, neighbours(counted.get(e), [...mineOf.keys()]).map(([r, q]) => `${r} ${mineOf.get(q).id}`));

  if ([...asked].every((e) => gaps[e.id]?.presence)) throw new SfUiError('NOT_FOUND', `nothing was compared: ${hides}`, first('unread', gaps, NOTES));
  const notCompared = [...open].filter((e) => !failures.has(e)).length;
  const answer = { passed: [...asked].filter((e) => !failures.has(e) && !open.has(e)).map((e) => e.id), ...(notCompared && { notCompared }), ...(ignored.size && { ignored: Object.fromEntries(ignored) }), ...(Object.keys(notes).length && { told: notes }), ...(Object.keys(gaps).length && { unread: gaps }) };
  if (notCompared === asked.size) throw new SfUiError(CANNOT_TELL, 'nothing was compared: do what unread says, then compare again. This is no pass and no fail: report it as not checked', { unknown: 'nothing was compared, as unread says', ...answer });
  if (!failures.size) return answer;
  const failed = [...asked].filter((e) => failures.has(e)).map((e) => ({ id: e.id, ...failures.get(e) }));
  const said = failed.slice(0, 5).map(({ id, ...what }) => `${id} (${Object.entries(what).map(([k, v]) => (k === 'presence' ? 'not shown' : `${k} ${JSON.stringify(v.page)}, not ${JSON.stringify(v.expected)}`)).join('; ')})`);
  throw new SfUiError('PROTOTYPE_MISMATCH', `${failed.length} of ${asked.size - notCompared} elements differ from the prototype: ${said.join(', ')}${failed.length > 5 ? ` and ${failed.length - 5} more` : ''}`, { failed, ...answer });
}

// sf_prototype over read and compare. run: the prototypes of one test run, a Map of each file in one state at one page size to
// { of, hash, selectors, elements, blocked, pictures, compared, ignored }, the last two as the keys and the spots of elements.
const keyOf = (e) => JSON.stringify(e); // all that is drawn of it, so one that another state draws in another way is another to check
const stateOf = ({ path: file, press, text }) => JSON.stringify([file, press, text]);
const ROWS = 8; // a longer list is data, and its first row stands for it
const [IDS, FAILS, NOTES] = [200, 20, 10]; // the most of each that an answer lists

// The rules of a call, which a route meets before its first step.
function check({ action, path: file, root, press, text, ignore, only, ...at }) {
  if (!file?.includes('{{')) checkFile(file);
  const late = Object.entries({ ignore, only, ...at }).filter(([, v]) => v !== undefined).map(([k]) => k);
  if (action === 'read' && late.length) throw new SfUiError('BAD_ARGS', `${late.join(', ')} goes with compare: read draws the prototype only`, { given: late });
  const none = (ignore ?? []).find((x) => (!x.ids?.length && !x.selector) || !/\S/.test(x.reason));
  if (none) throw new SfUiError('BAD_ARGS', 'give each ignore ids or a selector, and the reason why it is not the design', { ignore: none });
}

// The prototype of a call, from the run while its file is the same, else read now.
async function drawn(run, browser, { path: file, root, press, text, viewport, selectors = [] }) {
  checkFile(file);
  const of = { path: file, ...(root && { root }), ...(press?.length && { press }), ...(text && { text }), viewport: `${viewport.width}x${viewport.height}` };
  const key = JSON.stringify(of);
  const hash = createHash('sha1').update(fs.readFileSync(file)).digest('hex');
  const was = run.get(key)?.hash === hash ? run.get(key) : undefined;
  if (was && selectors.every((s) => was.selectors.includes(s))) return was;
  const all = [...new Set([...(was?.selectors ?? []), ...selectors])];
  const now = { of, hash, selectors: all, compared: was?.compared ?? new Set(), ignored: was?.ignored ?? new Set(), ...await read(browser, { path: file, root, press, text, viewport, selectors: all }) };
  // What was read of an older version of the file goes, and a look that no compare used gives way to the same one at the size the page has now.
  for (const [k, e] of run) if (k !== key && e.of.path === file && (e.hash !== hash || (!e.compared.size && stateOf(e.of) === stateOf(of) && e.of.root === root))) run.delete(k);
  run.set(key, now);
  return now;
}

// The elements to print, and each long list of rows, of which only the first row is among them, as { selector, rows, elements }.
function briefly(elements) {
  const rowOf = (e) => e[PLACE].row ?? {};
  const counted = [...Map.groupBy(elements.filter((e) => e[PLACE].row), (e) => rowOf(e).list).values()].map((all) => ({ all, rows: new Set(all.map((e) => rowOf(e).at)).size })).filter((x) => x.rows > ROWS);
  const left = new Set(counted.flatMap(({ all }) => all.filter((e) => rowOf(e).at !== rowOf(all[0]).at)));
  return { shown: elements.filter((e) => !left.has(e)), rows: counted.map(({ all, rows }) => ({ ...(rowOf(all[0]).selector && { selector: rowOf(all[0]).selector }), rows, elements: all.length })) };
}
// The ids of elements and their long lists, as many as fit in room characters, and how many more there are. The lists take half of it at most.
function idsOf(elements, room = READ_CHARS) {
  const { shown, rows } = briefly(elements);
  const fits = (all, most, chars) => { let n = 0; for (let used = 0; n < Math.min(all.length, most) && (used += size(all[n]) + 1) <= chars;) n += 1; return n; };
  const lists = first('rows', rows, fits(rows, NOTES, room / 2));
  const n = fits(shown.map((e) => e.id), IDS, room - size(lists));
  return { ids: shown.slice(0, n).map((e) => e.id), ...(shown.length > n && { more: shown.length - n }), ...lists };
}

// What the prototype draws, short: the id holds the kind and the label, and a state that is off is left out.
async function show(run, browser, args) {
  const { elements, blocked, pictures, of } = await drawn(run, browser, args);
  const { shown, rows } = briefly(elements);
  const full = shown.map(({ id, label, kind, role, state, ...e }) => {
    const on = Object.entries(state ?? {}).filter(([, v]) => v !== false);
    return { id, ...(!id.includes(label) && { label }), ...(on.length && { state: Object.fromEntries(on) }), ...e };
  });
  const more = { ...(pictures && { pictures }), ...first('blocked', blocked, NOTES) };
  const lists = first('rows', rows, NOTES);
  if (size(full) + size(lists) <= READ_CHARS) return { viewport: of.viewport, count: elements.length, elements: full, ...lists, ...more };
  return { viewport: of.viewport, count: elements.length, ...idsOf(elements), cut: 'ids only: too much to print whole, so give root one part of the screen for the rest', ...more };
}

// The first n of a list, or of an object's entries, under key, and how many more there are.
const first = (key, all, n) => {
  const list = Array.isArray(all) ? all : Object.entries(all ?? {});
  if (!list.length) return {};
  return { [key]: Array.isArray(all) ? list.slice(0, n) : Object.fromEntries(list.slice(0, n)), ...(list.length > n && { [`more${key[0].toUpperCase()}${key.slice(1)}`]: list.length - n }) };
};

// Holds scope to the prototype, as compare does, with a short answer, and keeps what was compared on the run.
async function hold(run, browser, scope, { ignore = [], only, ...args }) {
  const now = await drawn(run, browser, { ...args, selectors: ignore.flatMap((x) => x.selector ?? []) });
  const ignored = ignore.map(({ ids = [], selector, reason }) => {
    const held = selector ? now.elements.filter((e) => e[PLACE].within.includes(selector)).map((e) => e.id) : [];
    if (selector && !held.length) throw new SfUiError('NOT_FOUND', `ignore: ${selector} holds no element that the prototype draws`, { selector });
    return { ids: [...new Set([...ids, ...held])], reason };
  });
  const brief = ({ passed, failed = [], told, unread, notCompared }) => ({
    compared: passed.length + failed.length, passed: passed.length, ...(notCompared && { notCompared }), ...first('failed', failed, FAILS), ...first('told', told, NOTES), ...first('unread', unread, NOTES),
    ...(ignored.length && { ignored: ignored.map(({ ids, reason }) => ({ reason, count: ids.length, ...first('ids', ids, 5) })) }), ...(now.pictures && { pictures: now.pictures }),
  });
  const keep = ({ passed, failed = [] }) => {
    const [asked, out] = [new Set([...passed, ...failed.map((x) => x.id)]), new Set(ignored.flatMap((x) => x.ids))];
    for (const e of now.elements) for (const [set, its] of [[now.compared, asked], [now.ignored, out]]) if (its.has(e.id)) set.add(keyOf(e)).add(e[PLACE].spot);
  };
  try {
    const out = await compare(scope, now.elements, { ignore: ignored, only });
    keep(out);
    return brief(out);
  } catch (e) {
    if (!['PROTOTYPE_MISMATCH', CANNOT_TELL].includes(e.code)) throw e;
    keep(e.evidence);
    e.evidence = { ...(e.evidence.unknown && { unknown: e.evidence.unknown }), ...brief(e.evidence) };
    throw e;
  }
}

// What the run held to each prototype, with the elements no compare reached and no ignore named (noCheck). At a page size, one of a state is told by its
// spot in the file, whatever root it was read under, and one that two states draw alike needs one check.
function report(run) {
  const entries = [...run.values()].map(({ of, elements, pictures }) => {
    const beside = [...run.values()].filter((e) => e.of.path === of.path && e.of.viewport === of.viewport);
    const inAny = (set) => (e) => beside.some((b) => b[set].has(stateOf(b.of) === stateOf(of) ? e[PLACE].spot : keyOf(e)));
    const rest = elements.filter((e) => !inAny('compared')(e));
    const left = rest.filter((e) => !inAny('ignored')(e));
    return { left, entry: { ...of, elements: elements.length, compared: elements.length - rest.length, ignored: rest.length - left.length, ...(pictures && { pictures }) } };
  });
  const room = Math.floor(READ_CHARS / entries.filter((x) => x.left.length).length); // the entries share what one answer can hold
  return entries.map(({ left, entry }) => ({ ...entry, ...(left.length && { noCheck: idsOf(left, room) }) }));
}

module.exports = { read, compare, check, show, hold, report };
