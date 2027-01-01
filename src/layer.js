'use strict';

// Stacking and clipping without vision: what paints on top at a target's centre and inset corners (hit tests
// descend through shadow roots), and how much of its box survives the viewport and overflow-clipping ancestors.
const { SfUiError } = require('./errors');
const { resolve, bySelector, oneAim, MAX_MEASURED } = require('./act');
const { composed } = require('./composed');
const semantics = require('./semantics');
const contrasts = require('./contrast');

// Runs in the page. ponytail: hit tests skip pointer-events:none layers.
// hit: false skips the hit tests and adds the rect at 0.1 px, overflow and the named computed styles; textBox adds
// where the element's text draws, one box per line, so a word's edge is readable where the element box is wider.
// settle waits for a fade that is running, so the reading is of the page at rest.
// centre reads nothing: it scrolls el to the centre when it is past the viewport edge, for onTop, and answers the way back.
const read = composed(function read(el, { centre = false, hit = true, styles = [], textBox = false, withBox = false, settle = true, covered = false, scroll = false, budget = 1000, want = null, field = null } = {}) {
  // Alpha from rgba(r, g, b, a) or a CSS Color 4 form (oklch(l c h / a), where "/ none" is 0); none given is opaque.
  const fill = (c) => {
    const a = c.backgroundColor.match(/^rgba\((?:[^,]+,){3}\s*([\d.]+)\)$|\/\s*([\d.]+|none)%?\s*\)$/);
    const alpha = !a ? 1 : a[2] === 'none' ? 0 : Number(a[1] ?? a[2]);
    return alpha > 0 || c.backgroundImage !== 'none';
  };
  // A ::before or ::after paints for its element when it is an absolute or fixed fill over its whole box (a pseudo
  // overlay); a nubbin, a divider or a hidden one does not.
  const pseudo = (n) => ['::before', '::after'].some((p) => {
    const c = getComputedStyle(n, p);
    if (['none', 'normal'].includes(c.content) || c.display === 'none' || c.visibility === 'hidden' || parseFloat(c.opacity) === 0 || !['absolute', 'fixed'].includes(c.position) || !fill(c)) return false;
    // inset: 0 fills the padding box, not the border box
    return parseFloat(c.width) >= (n.clientWidth || n.getBoundingClientRect().width) - 1 && parseFloat(c.height) >= (n.clientHeight || n.getBoundingClientRect().height) - 1;
  });
  const paints = (n, c = getComputedStyle(n)) => n.checkVisibility({ opacityProperty: true }) && (fill(c) || pseudo(n));
  const ownText = (n) => [...n.childNodes].some((k) => k.nodeType === 3 && /\S/.test(k.nodeValue));
  // A hit that is absolute or fixed, paints and has no text of its own covers the target (the T1 span, an SLDS spinner).
  // ponytail: in measure only the hit is tested, so an overlay's unpainted child reads as the target, and an overlay with
  // text is not told from a host's own absolute popover or backdrop; walk the nodes from hit to target if either bites.
  const occluder = (n, target = el, c = getComputedStyle(n)) => {
    if (n === target || !['absolute', 'fixed'].includes(c.position)) return false; // most hits stop here, before the walks
    return paints(n, c) && !ownText(n);
  };
  // The layers at x, y top down, each shadow tree's own layers before its host, read only past the hit.
  function* layersAt(x, y, root = document, depth = 0) {
    for (const n of root.elementsFromPoint(x, y)) {
      if (root !== document && n.getRootNode() !== root) continue; // an outer layer: the outer call yields it
      if (n.shadowRoot?.elementsFromPoint && depth < 50) yield* layersAt(x, y, n.shadowRoot, depth + 1); // a root without it is weighed as its host
      yield n;
    }
  }
  // covered mode: text in parent is covered by a layer that paints before the walk meets parent, an ancestor or a
  // descendant (a transparent SLDS modal over its backdrop). ponytail: an ancestor's pseudo over its child is missed.
  const covering = (hit, parent, x, y) => {
    // Text that takes no hits (pointer-events: none) is missing from the layers, so the hit and its ancestors are weighed, and
    // only an overlay (occluder) counts: the layer under a label is not its cover.
    const blind = getComputedStyle(parent).pointerEvents === 'none';
    if (blind) {
      const own = new Set();
      for (let k = parent; k; k = up(k)) own.add(k);
      // An overlay counts only if it paints over the text: at the fork below their common ancestor the higher level wins, a tie goes to the later node.
      // ponytail: positioned or not and z-index only, no other stacking contexts (opacity, transform).
      const level = (n) => { if (n.nodeType !== 1) return 0; const c = getComputedStyle(n); return c.position === 'static' ? -1 : Number.isNaN(parseInt(c.zIndex, 10)) ? 0 : parseInt(c.zIndex, 10); };
      const stacks = (n) => { if (n.nodeType !== 1) return false; const c = getComputedStyle(n); return ['fixed', 'sticky'].includes(c.position) || (c.position !== 'static' && !Number.isNaN(parseInt(c.zIndex, 10))); };
      // A branch paints at the level of its outermost stacking-context node below the fork, else the fork node's.
      const branch = (n, fork) => { let top = fork; for (let m = n; m; m = up(m)) { if (stacks(m)) top = m; if (m === fork) break; } return level(top); };
      const over = (k) => {
        let a = k;
        while (a && !own.has(up(a))) a = up(a);
        if (!a) return true;
        let t = parent;
        while (t && up(t) !== up(a)) t = up(t);
        if (!t || a === t) return true;
        const [la, lt] = [branch(k, a), branch(parent, t)];
        return la !== lt ? la > lt : !!(t.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING);
      };
      for (let k = hit; k && !own.has(k); k = up(k)) if (k.nodeType === 1 && occluder(k, parent) && over(k)) return { by: k }; // a static child of a fixed modal
      return false; // a blind label's hit is whatever lies under it (an input it floats over), which proves nothing
    }
    for (const n of (function* () { yield hit; yield* layersAt(x, y); })()) {
      for (let k = parent; k; k = up(k)) if (k === n) return false;
      const c = getComputedStyle(n);
      if (occluder(n, parent, c)) return { by: n }; // the T1 span is inside the text's element
      for (let k = n; k; k = up(k)) if (k === parent) return false;
      // An invisible layer (opacity 0, a drop zone's file input) still takes hits, but draws nothing.
      if (n.checkVisibility({ opacityProperty: true }) && (fill(c) || pseudo(n) || ownText(n) || n.matches('img, svg, canvas, video, iframe, input, textarea, select'))) return { by: n };
    }
    return false;
  };
  // A layer that stays put while the page scrolls: it, or an ancestor, is fixed or sticky.
  const pinnedOf = (n) => { for (; n; n = up(n)) if (n.nodeType === 1 && ['fixed', 'sticky'].includes(getComputedStyle(n).position)) return true; return false; };
  const scrolls = (o) => ['auto', 'scroll'].includes(o); // a user can scroll it
  const cutOff = (o) => ['hidden', 'clip'].includes(o); // only a script can, or nothing
  // The nearest box that scrolls under el; a layer outside it stays put while it scrolls.
  const scrollerOf = (n) => { for (n = up(n); n; n = up(n)) if (n.nodeType === 1 && scrolls(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight) return n; return null; };
  // The viewport scrolls by html's overflow, or by body's when html has none: that element is no box of its own, nor is html.
  const { documentElement: html, body } = document;
  const viewportBy = () => {
    const [h, d] = [html, body || html].map((n) => getComputedStyle(n));
    return h.overflowX === 'visible' && h.overflowY === 'visible' && h.contain === 'none' && d.contain === 'none' ? body || html : html;
  };
  const isBox = (n) => n !== html && n !== viewportBy();
  const outside = (n, box) => { for (; n; n = up(n)) if (n === box) return false; return !!box; };
  // The children of e, then those of its open shadow root.
  const kids = (e) => [...e.childNodes, ...(e.shadowRoot ? e.shadowRoot.childNodes : [])].values();
  // The element a text's cover is weighed from: a <slot> has no box of its own, and one directly in a shadow root climbs
  // to the root, whose box is its host. A host's own text stays with the host, so a label under its own transparent input
  // is not covered; what cuts or hides it is read from its slot (unhidden, clipFrom).
  const boxOf = (t) => {
    let n = t.parentElement || t.parentNode?.host;
    while (n && getComputedStyle(n).display === 'contents') { n = up(n); if (n?.nodeType === 11) n = n.host; }
    return n;
  };
  // content-visibility: hidden hides nothing on an inline box of text, but it hides an inline image or frame.
  const skips = (n, c = getComputedStyle(n)) => c.contentVisibility === 'hidden' && (c.display !== 'inline' || n.matches('img, svg, iframe, video, canvas, embed, object'));
  // The nearest element with a box that a text draws in.
  const boxAt = (t) => { let n = up(t); while (n && (n.nodeType !== 1 || getComputedStyle(n).display === 'contents')) n = up(n); return n; };
  // A host's own text draws in its slot, so the boxes in the shadow root hide it too; the slot, which has no box, can show it again.
  const unhidden = (t) => {
    let n = up(t);
    if (n?.nodeType === 11) n = n.host;
    const box = boxAt(t);
    // A closed details hides its own text, and that of a child with no box, where checkVisibility answers for the details.
    for (let c = t; c && c !== box; c = up(c)) if (shuts(up(c), c)) return false;
    return !!n && getComputedStyle(n).visibility === 'visible' && !!box?.checkVisibility() && !skips(box);
  };
  // The hit and every ancestor up to the target are weighed: an overlay wrapping the hit covers the target too. An
  // ancestor with drawn text anywhere inside (shadow roots too, hidden text not) is a styled control (a badge in a wrapper), not an overlay.
  const isTarget = (n, target = el) => {
    const hit = n;
    for (; n; n = up(n)) {
      if (n === target) return true;
      if (n.nodeType === 1 && occluder(n, target) && (n === hit || drawnTexts(n).next().done)) return false;
    }
    return false;
  };
  const hosts = (n) => { const out = []; for (let r = n.getRootNode(); r.host && out.length < 3; r = r.host.getRootNode()) out.push(r.host.localName); return out; };
  // The text in n, each part that CSS draws as dots as the word password.
  const wordsIn = (n) => {
    const walker = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
    const parts = [];
    for (let t = walker.nextNode(); t; t = walker.nextNode()) parts.push(/\S/.test(t.data) && secret(t.parentElement) ? 'password' : t.data);
    return parts.includes('password') ? parts.join('') : n.textContent || '';
  };
  const text = (n) => (n.getAttribute('aria-label') || n.getAttribute('title') || wordsIn(n)).replace(/\s+/g, ' ').trim().slice(0, 60);
  const describe = (n) => ({ tag: n.localName, label: text(n), hosts: hosts(n) });
  const area = (b) => Math.max(0, b.right - b.left) * Math.max(0, b.bottom - b.top);
  // The boxes from n up that el moves with, each with its style, and the position left with no containing block: an absolute
  // or fixed box (out, el's own position) is not held below its containing block.
  // ponytail: transform, filter, backdrop-filter, perspective, contain, content-visibility auto and will-change make a
  // fixed box's containing block, not other rules (container-type is left out: unmeasured).
  const holders = (n, out = null) => {
    const list = [];
    for (; n; n = up(n)) {
      if (n.nodeType !== 1) continue;
      const c = getComputedStyle(n);
      if (c.display === 'contents') continue; // no box, so it cuts and places nothing
      const holds = c.transform !== 'none' || c.perspective !== 'none' || c.filter !== 'none' || c.backdropFilter !== 'none' || c.contentVisibility === 'auto' || /paint|layout|strict|content/.test(c.contain) || /transform|perspective|filter/.test(c.willChange);
      if (holds || (out === 'absolute' && c.position !== 'static')) out = null; // n is the containing block, so it clips
      if (out) continue; // a fixed calendar over a scrolling modal's edge (F-flow-16)
      if (['absolute', 'fixed'].includes(c.position)) out = c.position;
      list.push([n, c]);
    }
    return [list, out];
  };
  const placed = (n) => { const { position } = getComputedStyle(n); return ['absolute', 'fixed'].includes(position) ? position : null; };
  // b cut to the clipping ancestors from n up (not body or html), the first that cut it, and shut when a collapsed one
  // clips it (a closed accordion). empty: that box has no size of its own, so it shows no part of its text.
  const clipFrom = (n, b, out = null) => {
    let [by, shut, empty] = [null, false, false];
    for (const [m, c] of holders(n, out)[0]) {
      if (m === document.body || m === document.documentElement) continue;
      const [cx, cy] = [c.overflowX !== 'visible', c.overflowY !== 'visible'];
      if ((!cx && !cy) || c.display === 'inline') continue; // overflow has no effect on an inline box
      const p = m.getBoundingClientRect();
      const [left, top] = [p.left + m.clientLeft, p.top + m.clientTop];
      const next = {
        left: cx ? Math.max(b.left, left) : b.left, right: cx ? Math.min(b.right, left + m.clientWidth) : b.right,
        top: cy ? Math.max(b.top, top) : b.top, bottom: cy ? Math.min(b.bottom, top + m.clientHeight) : b.bottom,
      };
      if (!by && area(next) < area(b) - 0.5) by = describe(m);
      empty ||= (cx && m.clientWidth === 0) || (cy && m.clientHeight === 0);
      // Cut to nothing by a box the user cannot scroll (a carousel stage): shut too. A 1x1 assistive box is no stage:
      // it does not shut its own text (whose line can start below its 1 px), and what it leaves has nothing to cut.
      shut ||= m.clientWidth > 1 && m.clientHeight > 1
        && ((cutOff(c.overflowX) && b.right - b.left > 1 && next.right - next.left <= 0.5) || (cutOff(c.overflowY) && b.bottom - b.top > 1 && next.bottom - next.top <= 0.5));
      b = next;
    }
    return { box: b, by, shut: shut || empty, empty };
  };
  // A text in a 1x1 box is there for a screen reader (slds-assistive-text), wherever the box sits.
  const assistive = (t) => holders(t)[0].some(([n, c]) => c.overflowX !== 'visible' && n.clientWidth === 1 && n.clientHeight === 1);
  // Whether no scroll brings b, a rect of text t, into view: left of or above the page or its scroller, or fixed past the window.
  // ponytail: a locked page (overflow: hidden) counts as one that scrolls, since a modal locks it only while it is open.
  const offPage = (t, b) => {
    // Content moves on by what is scrolled so far, back by the rest; a right-to-left or reversed box by all of it, either way.
    const out = (from, to, lo, hi, at, max, turned) => to + (turned ? max : at) <= lo + 1 || from - (turned ? max : max - at) >= hi - 1;
    const turnedOf = (c) => c.direction === 'rtl' || /reverse/.test(c.flexDirection);
    const [held, loose] = holders(t);
    if (held.some(([, c]) => c.contentVisibility === 'auto')) return false; // drawn once scrolled to, and out of the page's scroll size until then
    let { left, right, top, bottom } = b;
    for (const [n, c] of held) {
      if (c.display === 'inline' || !isBox(n)) continue;
      const [p, turned] = [n.getBoundingClientRect(), turnedOf(c)];
      if (scrolls(c.overflowX)) { if (out(left, right, p.left, p.right, n.scrollLeft, n.scrollWidth - n.clientWidth, turned)) return true; [left, right] = [p.left, p.right]; }
      if (scrolls(c.overflowY)) { if (out(top, bottom, p.top, p.bottom, n.scrollTop, n.scrollHeight - n.clientHeight, turned)) return true; [top, bottom] = [p.top, p.bottom]; }
    }
    const page = document.scrollingElement || document.documentElement;
    const [x, y] = loose === 'fixed' ? [0, 0] : [page.scrollWidth - page.clientWidth, page.scrollHeight - page.clientHeight];
    const turned = [document.documentElement, document.body || page].some((n) => turnedOf(getComputedStyle(n)));
    return out(left, right, 0, innerWidth, x && scrollX, x, turned) || out(top, bottom, 0, innerHeight, y && scrollY, y, turned);
  };
  // Each drawn text node under n, light children (slotted text) and shadow root, with its box parent and start offset.
  // skipAria leaves aria-hidden subtrees out; unshown is told each text node that CSS hides, not fades.
  function* drawnTexts(n, { skipAria = false, unshown = () => {} } = {}) {
    const stack = [kids(n)];
    while (stack.length) {
      const { value: c, done } = stack[stack.length - 1].next();
      if (done) { stack.pop(); continue; }
      if (c.nodeType === 1) { if (!(skipAria && c.getAttribute('aria-hidden') === 'true')) stack.push(kids(c)); continue; }
      const v = c.nodeType === 3 ? c.nodeValue : '';
      const start = v.search(/\S/);
      if (start < 0) continue;
      const parent = boxOf(c);
      if (!parent) continue;
      if (!unhidden(c)) { unshown(c); continue; }
      if (!boxAt(c).checkVisibility({ opacityProperty: true })) continue;
      yield { c, v, start, parent };
    }
  }
  // Drawn text cut by its overflow ancestors, one box per line.
  // Rects join a line when their vertical centres meet and less than 1 em apart, so columns stay separate lines.
  const textLines = (root) => {
    const lines = [];
    for (const { c, v, start, parent } of drawnTexts(root)) {
      const em = parseFloat(getComputedStyle(parent).fontSize) || 16;
      const range = document.createRange();
      range.setStart(c, start);
      range.setEnd(c, v.trimEnd().length);
      for (const rect of range.getClientRects()) {
        const { box: b } = clipFrom(c, { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
        const by = b.left - rect.left > 0.5 || rect.right - b.right > 0.5; // cut sideways; a line box is taller than its glyphs
        if (b.right - b.left <= 1 || b.bottom - b.top <= 1) continue; // cut away, or a 1px assistive box
        const cy = (b.top + b.bottom) / 2;
        const line = lines.find((l) => cy >= l.top && cy < l.bottom && b.left - l.right < em && l.left - b.right < em);
        if (line) Object.assign(line, { left: Math.min(line.left, b.left), right: Math.max(line.right, b.right), top: Math.min(line.top, b.top), bottom: Math.max(line.bottom, b.bottom), clipped: line.clipped || !!by });
        else lines.push({ ...b, clipped: !!by });
      }
    }
    return lines.sort((a, b) => a.top - b.top || a.left - b.left);
  };

  // Moved at once, whatever its CSS scroll-behavior, by the browser's scrollTo: a component can have one of its own.
  const put = ([n, left, top]) => (n.nodeType ? Element.prototype.scrollTo : n.scrollTo).call(n, { left, top, behavior: 'instant' });
  // Scrolls el to the centre, as a user scrolls to it. back() leaves the page where it was: every ancestor (one can start
  // to overflow only as the scroll lays it out) and the window go back, and so does the page around an iframe el sits in.
  const centred = () => {
    const [saved, windows] = [[], [[window, scrollX, scrollY]]];
    const keep = (from) => { for (let n = from; n; n = up(n)) if (n.nodeType === 1) saved.push([n, n.scrollLeft, n.scrollTop]); };
    keep(el);
    const own = [...saved]; // the boxes in el's own document
    const back = () => [...saved, ...windows].forEach(put);
    // ponytail: frameElement is null for a cross-origin parent, so what the scroll moved there stays moved.
    for (let w = window; w.frameElement; w = w.parent) { keep(w.frameElement); windows.push([w.parent, w.parent.scrollX, w.parent.scrollY]); }
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); // a smooth-scrolling page would read mid-way
    // Only what a user can scroll stays scrolled: an overflow:hidden box (a carousel stage) goes back before the read, on
    // the axis it cuts, and so does a locked page.
    const root = getComputedStyle(viewportBy());
    const mid = (b) => [(b.left + b.right) / 2, (b.top + b.bottom) / 2];
    const rect = (n) => { const { left, right, top, bottom } = n.getBoundingClientRect(); return { left, right, top, bottom }; };
    const was = new Map(own.map(([n]) => [n, rect(n)]));
    for (const [n, left, top] of own.filter(([k]) => isBox(k))) { const c = getComputedStyle(n); put([n, scrolls(c.overflowX) ? n.scrollLeft : left, scrolls(c.overflowY) ? n.scrollTop : top]); }
    const [[, left, top]] = windows;
    put([window, cutOff(root.overflowX) ? left : scrollX, cutOff(root.overflowY) ? top : scrollY]);
    let b = rect(el);
    const at = was.get(el);
    // That can move el. Each box a user can scroll, then the window, brings what shows of it back to aim.
    const bring = (n, x, y, aim) => {
      const now = () => (n === window ? [scrollX, scrollY] : [n.scrollLeft, n.scrollTop]);
      const [[p, q], [l, t]] = [mid(b), now()];
      put([n, l + (x ? p - aim[0] : 0), t + (y ? q - aim[1] : 0)]);
      const [dx, dy] = [now()[0] - l, now()[1] - t];
      b = { left: b.left - dx, right: b.right - dx, top: b.top - dy, bottom: b.bottom - dy };
    };
    const cutTo = (a, to, x, y) => ({ left: x ? Math.max(a.left, to.left) : a.left, right: x ? Math.min(a.right, to.right) : a.right, top: y ? Math.max(a.top, to.top) : a.top, bottom: y ? Math.min(a.bottom, to.bottom) : a.bottom });
    const [held, loose] = holders(up(el), placed(el));
    const [stuckX, stuckY] = [root.overflowX, root.overflowY].map((o) => cutOff(o) || loose === 'fixed'); // no scroll of the window moves it
    const view = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (const [k, [n, c]] of held.entries()) {
      if (!isBox(n) || c.display === 'inline') continue;
      const [to, from] = [rect(n), was.get(n)];
      if (scrolls(c.overflowX) || scrolls(c.overflowY)) {
        // Where the browser put el in n, or the middle of the part of n that shows when an overflow:hidden box further out, or a window that stays, cuts it.
        const part = held.slice(k + 1).filter(([m]) => isBox(m)).reduce((a, [m, o]) => cutTo(a, rect(m), cutOff(o.overflowX), cutOff(o.overflowY)), cutTo(to, view, stuckX, stuckY));
        const aim = (x, lo, hi) => (part[lo] < part[hi] && (part[lo] > to[lo] || part[hi] < to[hi]) ? mid(part)[x] : mid(at)[x] - from[lo] + to[lo]);
        bring(n, scrolls(c.overflowX), scrolls(c.overflowY), [aim(0, 'left', 'right'), aim(1, 'top', 'bottom')]);
      }
      b = cutTo(b, to, c.overflowX !== 'visible', c.overflowY !== 'visible');
    }
    bring(window, !stuckX, !stuckY, mid(at));
    return { back };
  };
  if (centre) {
    const r = el.getBoundingClientRect();
    if (r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth) return null;
    const { back } = centred();
    const n = el.getBoundingClientRect();
    return { scrolled: { x: Math.round(r.left - n.left), y: Math.round(r.top - n.top) }, back };
  }

  // covered: every drawn text under el (open shadow roots, aria-hidden subtrees skipped), hit-tested at the centre of its
  // first drawn rect; covered by the first painting layer covering() finds. ponytail: centre point only, and 100 texts.
  // Reads on one page take turns: one that lost its race in Node still scrolls and restores here, and must finish
  // before the next one saves the scroll it will put back. A read waits for the one before it for budget ms at most, then
  // looks without scrolling (late), since the one before may still be mid-scroll.
  const inTurn = (run) => {
    const prior = window.sfCoverRead;
    let timer;
    const mine = prior ? Promise.race([Promise.resolve(prior).then(() => false, () => false), new Promise((ok) => { timer = setTimeout(ok, budget, true); })]).finally(() => clearTimeout(timer)).then(run) : run(false);
    window.sfCoverRead = Promise.resolve(mine).catch(() => {});
    return mine;
  };
  if (covered) return inTurn((late) => {
    let [pinned, unseen] = [false, false]; // unseen: a drawn text lies off-screen, so no hit test reached it
    const scroller = scrollerOf(el);
    const pass = () => {
      const out = [];
      let [checked, drawn, stopped, clipped] = [0, false, false, false]; // clipped: drawn text a collapsed box cut to nothing
      const undrawn = new Set(); // texts with nothing drawn: hidden, no box at all (font-size 0), or off the page
      const held = want && boxText(el); // a box holds its text itself: no text node, but the whole box
      const isBoxed = typeof held === 'string';
      if (held === null && el.matches('textarea, input:not([type=submit], [type=button])')) return { covered: [], checked: 0, hidden: true }; // typed in, or a password's, since it was found
      const [cutAway, past] = [new Set(), new Set()]; // texts that a collapsed box cut to nothing; past: by the end of a box that has a size
      for (const { c, v, start, parent } of isBoxed ? [{ c: el, v: held, start: 0, parent: el }] : drawnTexts(el, { skipAria: !field, unshown: (x) => undrawn.add(x) })) {
        const range = document.createRange();
        if (!isBoxed) { range.setStart(c, start); range.setEnd(c, v.trimEnd().length); }
        const rects = [...(isBoxed ? el : range).getClientRects()].filter((q) => q.width > 1 && q.height > 1 && !(isBoxed && assistive(el)));
        // A text box and a list show their text from a copy of their own, so its node has no box.
        if (!rects.length) { if (isBoxed || (!c.parentElement?.closest('textarea, select') && !assistive(c))) undrawn.add(c); continue; }
        const isOff = () => rects.every((q) => offPage(c, q)) && !assistive(c);
        const cuts = rects.map((q) => clipFrom(c, { left: q.left, right: q.right, top: q.top, bottom: q.bottom }));
        const b = cuts.map((k) => k.box).find((k) => k.right - k.left > 1 && k.bottom - k.top > 1);
        // A 1x1 assistive box (slds-assistive-text) or a scroller's hidden part is not collapsed, so not clipped.
        if (!b) {
          const shut = cuts.some((k) => k.shut);
          const off = !shut && isOff();
          if (shut || off) (shut ? cutAway : undrawn).add(c);
          if (shut && !cuts.some((k) => k.empty)) past.add(c);
          if (!off) [drawn, clipped] = [true, clipped || shut];
          continue;
        }
        if (checked >= 100) { stopped = true; break; }
        const [x, y] = [(b.left + b.right) / 2, (b.top + b.bottom) / 2];
        const top = hitAt(x, y);
        if (!top && isOff()) { undrawn.add(c); continue; }
        drawn = true;
        if (!top) { unseen = true; continue; }
        checked++;
        const cover = covering(top, parent, x, y);
        if (cover) pinned ||= pinnedOf(cover.by) || outside(cover.by, scroller);
        if (cover) out.push({ text: v.trim().replace(/\s+/g, ' ').slice(0, 60), top: describe(cover.by) });
      }
      // field: el is a field's item, with the value as innerText reads it, and its labels. The value is hidden unless what el draws less
      // the labels holds all of it, or its start when the end of a box cuts the rest. One that el words in another way needs any text, and none of it hidden.
      if (field) {
        const flat = (x) => x.replace(/[\s\p{Cf}]+/gu, '').toLowerCase();
        const line = (x) => x.replace(/\s+/g, ' ').trim();
        const [value, first, labels] = [flat(field.value), flat(field.value.split(/\s+/)[0]), field.labels.map(line)];
        const { text, at, nodes } = drawnOf(el, null, true);
        const named = [...at.values()].filter(([from, to]) => labels.includes(line(text.slice(from, to))));
        const label = nodes.filter(([, start]) => named.some(([from, to]) => start >= from && start < to)).map(([c]) => c);
        const less = (without, bare) => flat(drawnOf(el, new Set([...label, ...without.flatMap((x) => [...x])]), bare).text);
        const shows = less([undrawn, cutAway]);
        const held = less([undrawn, [...cutAway].filter((c) => !past.has(c))]).includes(value);
        return { covered: out, checked, drawn, hidden: !shows || (held ? !value.startsWith(shows) && !shows.includes(first) : less([], true).includes(value)) };
      }
      // A box that holds want no more, since it was found, is as good as hidden.
      if (isBoxed) return { covered: out, checked, drawn, stopped, clipped, box: true, ...((el.sfUiTyped !== undefined || !locked(el)) && { maybeUnsaved: true }), ...(want.test(held) && !undrawn.size ? { said: held } : { hidden: true }), ...(!el.isConnected && { detached: true }) };
      // said: what el draws, when that holds want. hidden: only with the texts that are not drawn does el hold it; cut: with those cut away.
      const holds = (...without) => { const text = drawnOf(el, new Set(without.flatMap((x) => [...x]))).text; return want.test(text) && text; };
      const said = want && holds(undrawn, cutAway);
      const cut = want && !said && cutAway.size > 0 && holds(undrawn) !== false;
      const hidden = want && !said && !cut && (holds() !== false || want.test([...undrawn].map((c) => c.data).join(' ')));
      return { covered: out, checked, drawn, stopped, clipped, ...(hidden && { hidden }), ...(cut && { cut }), ...(said && { said }), ...(!el.isConnected && { detached: true }) }; // detached: removed before this read
    };
    const r = pass();
    // scroll: drawn text all covered by a fixed or sticky layer or one outside its scroller, or off-screen where it sits, is centred and read again, as a
    // user scrolls to read it, so a fixed bar it sits under is not its cover; shown text keeps the first read and the page where it is.
    if (late || !scroll || !r.drawn || r.covered.length < r.checked || (r.covered.length && !pinned && !unseen)) return r; // a cover that scrolls with the text is not cleared by scrolling
    const { back } = centred();
    // One frame on, so a script that docks or undocks a header on scroll has run; the timer is for a hidden page.
    return new Promise((done, fail) => {
      let ran = false;
      const go = () => {
        if (ran) return;
        ran = true;
        try { done(pass()); } catch (e) { fail(e); } finally { back(); } // a throw rejects now, and the page goes back either way
      };
      requestAnimationFrame(go);
      setTimeout(go, 100);
    });
  });

  // What can fade el, from its own text (a host's text can sit in a faded slot) up. An element with no box fades nothing,
  // and no ancestor fades a modal dialog or popover. ponytail: not colour alpha, mask, blend mode or an SVG filter.
  const faders = [];
  let fades = [];
  if (!hit) {
    if (!el.isConnected) return { detached: true }; // removed before the read or during the wait below: no reading
    for (let n = [...el.childNodes].find((k) => k.nodeType === 3 && /\S/.test(k.nodeValue)) || el; n; n = up(n)) {
      if (n.nodeType !== 1 || getComputedStyle(n).display === 'contents') continue;
      faders.push(n);
      if (n.matches(':modal, :popover-open')) break;
    }
    fades = faders.flatMap((n) => n.getAnimations()).filter((a) => a.playState === 'running' && a.effect.getKeyframes().some((k) => 'opacity' in k || 'filter' in k));
    // A fade with over 1 s left, or one that repeats, is not waited for: the reading is mid-fade and says fading.
    const ending = fades.filter((a) => ((a.playbackRate < 0 ? 0 : a.effect.getComputedTiming().endTime) - a.currentTime) / a.playbackRate <= 1000);
    if (settle && ending.length) return Promise.race([Promise.allSettled(ending.map((a) => a.finished)), new Promise((ok) => { setTimeout(ok, 1000); })]).then(() => read(el, { hit, styles, textBox, withBox, settle: false }));
  }
  const drawn = (n, c = getComputedStyle(n)) => [...c.filter.matchAll(/opacity\(([^)]+)\)/g)].reduce((o, m) => o * m[1], Number(c.opacity));

  const r = el.getBoundingClientRect();
  const box0 = { left: Math.max(r.left, 0), top: Math.max(r.top, 0), right: Math.min(r.right, innerWidth), bottom: Math.min(r.bottom, innerHeight) };
  const { box: cut, by: clippedBy } = clipFrom(up(el), box0, placed(el));
  // CSS hides el by visibility, or by content-visibility on it or above it: its box stays, but none shows.
  const c = getComputedStyle(el);
  const hides = c.visibility !== 'visible' || !el.checkVisibility() || skips(el, c);
  const box = hides ? { left: 0, top: 0, right: 0, bottom: 0 } : cut;

  const at = [['centre', 0.5, 0.5], ['topLeft', 0.2, 0.2], ['topRight', 0.8, 0.2], ['bottomLeft', 0.2, 0.8], ['bottomRight', 0.8, 0.8]];
  const points = !hit ? null : at.map(([name, fx, fy]) => {
    const [x, y] = [r.left + r.width * fx, r.top + r.height * fy];
    const hit = hitAt(x, y);
    const onTarget = !!hit && isTarget(hit);
    return { at: name, x: Math.round(x), y: Math.round(y), onTarget, ...(onTarget ? {} : { top: hit ? describe(hit) : null }) };
  });
  const size = r.width * r.height;
  const visible = size ? Math.round((area(box) / size) * 100) / 100 : 0;
  if (!hit) {
    const px = (v) => Math.round(v * 10) / 10;
    return {
      ...describe(el),
      rect: { x: px(r.left), y: px(r.top), width: px(r.width), height: px(r.height), right: px(r.right), bottom: px(r.bottom) },
      visible, clippedBy,
      drawnOpacity: faders.reduce((o, n) => o * drawn(n), 1),
      ...(fades.length && { fading: true }),
      overflow: { x: el.scrollWidth - el.clientWidth, y: el.scrollHeight - el.clientHeight },
      styles: Object.fromEntries(styles.map((p) => [p, c.getPropertyValue(p.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`))])),
      ...(withBox && { shown: box, hides }),
      ...(textBox && { textLines: textLines(el).map((b) => ({ x: px(b.left), y: px(b.top), width: px(b.right - b.left), height: px(b.bottom - b.top), right: px(b.right), bottom: px(b.bottom), ...(b.clipped && { clipped: true }) })) }),
    };
  }
  return {
    box: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
    visible,
    clippedBy,
    points,
  };
});

// The target is the element with that role and name (or text) in the scope, or the scope itself (a component
// host, a modal). An empty name is a name: it picks an unnamed icon button.
async function onTop(scope, { name, role = 'button', text, row, column, nth, timeout = 10_000 } = {}) {
  const named = name != null || text != null;
  if (!named && !scope.ariaSnapshot) throw new SfUiError('BAD_ARGS', 'name an element, or give a component or modal as the target');
  const target = named ? await resolve(scope, { name, role, text, row, column, nth, timeout, includeHidden: true }) : scope;
  // visible and box are the page as the user sees it now; only the hit test runs at the scrolled position.
  const now = await target.evaluate(read);
  // An element past the viewport edge is scrolled to the centre for the hit test, as a user scrolls to it, then put back.
  const moved = await target.evaluateHandle(read, { centre: true });
  let scrolled;
  let out = now;
  try {
    scrolled = await moved.evaluate((m) => m && m.scrolled);
    if (scrolled) out = await target.evaluate(read);
  } finally {
    await moved.evaluate((m) => m && m.back()).finally(() => moved.dispose());
  }
  const modalOpen = (await target.page().getByRole('dialog').locator('visible=true').count()) > 0;
  return { onTop: out.points.every((p) => p.onTarget), modalOpen, ...now, points: out.points, ...(scrolled && { scrolled }) };
}

// The one visible iframe a selector matches in the scope, waited for as the page loads it; also what the scoped tools use.
async function oneFrame(scope, frame, timeout) {
  const frames = scope.locator(frame).locator('visible=true');
  await frames.first().waitFor({ timeout }).catch(() => {});
  const n = await frames.count();
  if (n !== 1) {
    const matches = await frames.evaluateAll((fs) => fs.slice(0, 5).map((f) => {
      const r = f.getBoundingClientRect();
      return { title: f.title, name: f.name, x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
    }));
    throw new SfUiError(n ? 'AMBIGUOUS' : 'NOT_FOUND', `${n} visible iframes match ${frame}; one off-screen still counts, so narrow by title`, { frame, count: n, matches });
  }
  const { tag, holds } = await frames.first().evaluate((f) => ({ tag: f.localName, holds: f.matches('embed, object') }));
  if (holds) throw new SfUiError('BAD_ARGS', `${frame} is an <${tag}>, which the browser draws itself (a PDF, in its own viewer), so no tool reads or clicks inside it: only sf_screenshot shows it`, { frame, tag });
  if (!/^i?frame$/.test(tag)) throw new SfUiError('BAD_ARGS', `${frame} is a <${tag}>, not an iframe: leave frame out, or select the iframe itself`, { frame, tag });
  return frames.first();
}

const live = (r) => { if (r.detached) throw new SfUiError('NOT_FOUND', 'the element left the page while it was read: measure again', { detached: true }); return r; };

// Layout readings in CSS px: one element aimed as onTop aims, every match of a CSS selector (Playwright's CSS
// crosses open shadow roots), or the scope itself. count, rendered and inView make every sweep carry its denominator.
// frame: a CSS selector for the one visible iframe in the scope (a Visualforce page); the aim and selector then work
// inside it, and rects are mapped to page px through its position, border, padding and scale. visible and inView are
// also cut by where the iframe shows on the page. ponytail: one frame deep, that cut uses the iframe's border box,
// and a rotated or skewed iframe reads as scaled (its bounding box is not its shape).
async function measure(scope, { frame, ...opts } = {}) {
  if (!frame) return measureIn(scope, opts);
  const iframe = await oneFrame(scope, frame, opts.timeout ?? 10_000);
  const own = live(await iframe.evaluate(read, { hit: false, withBox: true })); // first, since it waits for the iframe's own fade
  const map = await iframe.evaluate(composed((f) => {
    const r = f.getBoundingClientRect();
    const c = getComputedStyle(f);
    const [sx, sy] = [r.width / f.offsetWidth || 1, r.height / f.offsetHeight || 1]; // a CSS transform on it or above
    const mixed = mixers(f).length > 0; // it, or what holds it, is faded or mixed with the page, which nothing inside it can read
    return { x: r.left + (f.clientLeft + parseFloat(c.paddingLeft)) * sx, y: r.top + (f.clientTop + parseFloat(c.paddingTop)) * sy, sx, sy, mixed };
  }));
  const out = await measureIn(iframe.contentFrame().locator('body'), opts, own);
  const px = (v) => Math.round(v * 10) / 10;
  const [X, Y] = [(v) => map.x + v * map.sx, (v) => map.y + v * map.sy];
  const shift = (b) => ({ ...b, x: px(X(b.x)), y: px(Y(b.y)), width: px(b.width * map.sx), height: px(b.height * map.sy), right: px(X(b.right)), bottom: px(Y(b.bottom)) });
  const S = own.shown;
  for (const e of out.elements) {
    const rect = shift(e.rect);
    const area = rect.width * rect.height;
    // What shows inside the frame, in page px, then cut by where the iframe shows.
    const k = e.shown;
    const inside = Math.max(0, Math.min(X(k.right), S.right) - Math.max(X(k.left), S.left)) * Math.max(0, Math.min(Y(k.bottom), S.bottom) - Math.max(Y(k.top), S.top));
    const share = area ? Math.round((inside / area) * 100) / 100 : 0;
    delete e.shown;
    // A line past the iframe's on-screen box is cut to it and marked clipped, as an overflow ancestor would.
    const cut = (l) => {
      const c = { ...l, x: Math.max(l.x, px(S.left)), right: Math.min(l.right, px(S.right)), y: Math.max(l.y, px(S.top)), bottom: Math.min(l.bottom, px(S.bottom)) };
      if (c.right <= c.x || c.bottom <= c.y) return null;
      const sideways = c.x > l.x + 0.5 || c.right < l.right - 0.5;
      return { ...c, width: px(c.right - c.x), height: px(c.bottom - c.y), ...((l.clipped || sideways) && { clipped: true }) };
    };
    if (e.contrast?.needs && map.mixed) e.contrast = { unknown: 'its frame is faded or mixed with the page', text: e.contrast.text };
    Object.assign(e, { rect }, e.textLines && { textLines: e.textLines.map(shift).map(cut).filter(Boolean) });
    if (share < e.visible) Object.assign(e, { visible: share, clippedBy: e.clippedBy || own.clippedBy || { tag: 'iframe', label: own.label, hosts: own.hosts } });
  }
  out.inView = out.elements.filter((e) => e.visible > 0).length;
  return { ...out, frame: { selector: frame, x: px(map.x), y: px(map.y), ...(map.sx !== 1 && { scale: px(map.sx) }) } };
}

// What an aim names, as locators or, for every match of a selector, the nodes themselves. one: the selector's one match, or its nth.
async function find(scope, { name, role, text, row, column, nth, selector, one, who = 'the call', timeout = 10_000 }) {
  // For a caller of the library: the server checks before this.
  oneAim({ selector, name, role, text, row, column, nth }, { who, nth: !!one });
  if (selector === '') throw new SfUiError('BAD_ARGS', `${who} gives an empty selector: give one, or leave it out`, { selector });
  const named = name != null || text != null;
  if (!named && !selector && !scope.ariaSnapshot) throw new SfUiError('BAD_ARGS', 'name an element, give a selector, or give a component or modal as the target');
  if (selector && one) return [await bySelector(scope, { selector, nth, timeout })];
  if (!selector) return [named ? await resolve(scope, { name, role: role ?? 'button', text, row, column, nth, timeout, includeHidden: true }) : scope];
  const all = scope.locator(selector);
  await all.first().waitFor({ state: 'attached', timeout }).catch(() => {}); // none after the wait is a count of 0
  return all.elementHandles(); // the nodes themselves: one that goes is told, and shifts no other
}

const handlesOf = (els, timeout = 10_000) => Promise.all(els.map((el) => (el.elementHandle ? el.elementHandle({ timeout }) : el)));

// A label stands for the control it is for: an aim at a checkbox SLDS hides ends on its label, which has no name or state of its own.
// byText: so does a text for the control that holds it.
async function controls(els, byText) {
  const own = await Promise.all(els.map((el) => el.evaluateHandle(composed((e, climb) => standsFor(e, climb)), byText && 'control')));
  try { return await semantics.read(own); } finally { await Promise.all(own.map((el) => el.dispose())); }
}

// iframe: the reading of the one the scope is in, whose fade reaches what it holds. hidden: say which elements CSS hides.
// control and contrast are read only when asked, since they take a CDP session, and contrast up to a second more while a colour changes.
async function measureIn(scope, { styles = [], textBox = false, hidden = false, control = false, contrast = false, ...aim } = {}, iframe) {
  const asked = control || contrast;
  const found = await find(scope, aim);
  const els = asked ? await handlesOf(found, aim.timeout) : found;
  const count = els.length;
  const elements = [];
  try {
    for (const el of els.slice(0, MAX_MEASURED)) {
      const { hides, ...e } = live(await el.evaluate(read, { hit: false, styles, textBox, withBox: !!iframe || hidden }));
      if (!iframe) delete e.shown;
      elements.push(Object.assign(e, { drawnOpacity: Math.round(e.drawnOpacity * (iframe?.drawnOpacity ?? 1) * 100) / 100 }, iframe?.fading && { fading: true }, hidden && (hides || iframe?.hides) && { hidden: true }));
    }
    for (const [key, on, tell] of [['control', control, (some) => controls(some, aim.text != null)], ['contrast', contrast, contrasts.read]]) {
      if (on) (await tell(els.slice(0, MAX_MEASURED))).forEach((told, i) => { elements[i][key] = told; });
    }
  } finally { if (asked || (aim.selector && !aim.one)) await Promise.all(els.map((el) => el.dispose())); }
  const page = scope.page ? scope.page() : scope;
  return {
    viewport: await page.evaluate(() => ({ width: innerWidth, height: innerHeight })),
    count,
    rendered: elements.filter((e) => e.rect.width > 0 && e.rect.height > 0).length,
    inView: elements.filter((e) => e.visible > 0).length,
    ...(count > elements.length && { measured: elements.length }),
    elements,
  };
}

// The nodes an aim of measure names, so that two aims can be told to be one element.
async function nodes(scope, { frame, timeout = 10_000, ...aim }) {
  const at = frame ? (await oneFrame(scope, frame, timeout)).contentFrame().locator('body') : scope;
  return handlesOf(await find(at, { ...aim, timeout }), timeout);
}

// What measure reads of an aim, with to, the reading of the one other element: both boxes in one state of the page, since
// both are read again STILL_GAP_MS later, and a move of either in between reads them once more.
const STILL_MS = 5_000;
const STILL_GAP_MS = 100; // over some frames: inside one, an element that slides has one box
async function relate(scope, { control, contrast, ...aim }, toScope, toAim) {
  const [from, other] = [{ ...aim, one: !!aim.nth, hidden: true }, { ...toAim, one: true, hidden: true, who: 'expect.to' }];
  const both = async (more) => { const out = await measure(scope, { ...from, ...more }); return { ...out, to: (await measure(toScope, other)).elements[0] }; };
  const boxes = (r) => JSON.stringify([...r.elements, r.to].map((e) => [e.rect, e.hidden]));
  let out = await both(); // it can wait for either element, so the time to stand still starts after it
  for (const end = Date.now() + STILL_MS; out.count; ) {
    await new Promise((r) => setTimeout(r, STILL_GAP_MS));
    const was = boxes(out);
    out = await both({ control, contrast });
    if (boxes(out) === was) {
      const held = await nodes(scope, from);
      try {
        const mine = [...held];
        const [its] = await nodes(toScope, other);
        held.push(its);
        const apart = (await mine[0]?.ownerFrame()) !== (await its.ownerFrame()); // a node is comparable in its own frame only
        if (!apart && await its.evaluate((el, all) => all.includes(el), mine)) throw new SfUiError('BAD_ARGS', 'expect.to is the element itself, or one of those the selector matches: aim it, or the selector, at another', { to: toAim });
      } finally { await Promise.all(held.map((h) => h.dispose())); }
      break;
    }
    if (out.count && Date.now() >= end) throw new SfUiError('TARGET_MOVED', `one of the two elements still moved after ${STILL_MS / 1_000} s, so the two boxes were never read together: wait for it to stop, then measure again`, { boxes: out.elements.map((e) => e.rect), to: out.to.rect });
  }
  return out;
}

module.exports = { onTop, measure, relate, oneFrame, read };
