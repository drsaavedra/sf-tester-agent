'use strict';

// The contrast of the text an element draws (WCAG 1.4.3), worked out from every layer that paints under it. What cannot be worked out is unknown, never a pass.
const { composed } = require('./composed');
const { held } = require('./semantics');

// Runs in a world of its own, where LWC's synthetic shadow has not changed the page's reads.
// ponytail: not seen: another element's own text or outer shadow under the text, a pseudo element in the flow, a closed shadow root.
async function contrastOf(els) {
  const MAX_LINES = 300;
  const [STEP, MAX_ACROSS] = [8, 200]; // px between two points of a line, and the most points along it
  const COVERED = 'a layer over it';
  const unsure = (why) => { throw Object.assign(new Error(why), { unsure: true }); };
  const kids = (n) => (n.shadowRoot ? [...n.shadowRoot.childNodes] : n.localName === 'slot' && n.assignedNodes().length ? n.assignedNodes() : [...n.childNodes]);
  const drawnIn = (n) => [n, ...kids(n).filter((k) => k.nodeType === 1).flatMap(drawnIn)]; // through shadow roots and slots
  const html = document.documentElement;
  const { body } = document;

  // Any colour Chrome gives (rgb, color(), oklch, lab ...) as sRGB with alpha, each 0 to 1, cut to what the screen can show.
  const pen = new OffscreenCanvas(1, 1).getContext('2d');
  const rgba = (colour) => {
    pen.fillStyle = '#000';
    pen.fillStyle = `color(from ${colour} srgb r g b / alpha)`;
    const m = pen.fillStyle.match(/^color\(srgb (\S+) (\S+) ([^\s)]+)(?: \/ ([^\s)]+))?\)$/);
    if (!m) unsure(`a colour that cannot be read (${colour})`);
    return [m[1], m[2], m[3], m[4] ?? '1'].map((v) => (v === 'none' ? 0 : Math.min(1, Math.max(0, Number(v)))));
  };
  const light = (px) => { const [r, g, b] = px.map((v) => Math.round(v * 255) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratioOf = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

  // One element, on a page whose roots, open dialogs and inert parts are known.
  const pass = (el, { modals, inert }) => {
    const memo = (fn) => { const seen = new Map(); return (n) => { if (!seen.has(n)) seen.set(n, fn(n)); return seen.get(n); }; };
    const moving = new Set(); // running changes of what was read
    const css = memo((n) => getComputedStyle(n));
    const effect = memo((n) => {
      for (const a of n.getAnimations()) if (a.playState === 'running' && a.effect.getKeyframes().some((k) => Object.keys(k).some((p) => /color|opacity|filter|background|fill/i.test(p)))) moving.add(a);
      return effectOf(n, css(n));
    });
    const over = memo((n) => mixers(n, effect).reverse()); // the outermost first
    const shown = (n) => over(n).every((a) => effect(a).fade > 0);
    // What n itself paints behind its content: a colour, or the reason it is none.
    const fillOf = memo((n) => {
      const c = css(n);
      const colour = rgba(c.backgroundColor);
      const image = c.backgroundImage !== 'none';
      const why = n.matches('img, video, canvas, iframe, embed, object, svg, svg *') ? 'an image'
        : c.backdropFilter !== 'none' ? 'a filter'
          : (image || colour[3] > 0) && c.backgroundClip.includes('text') ? 'a background cut to the letters'
            : image ? (c.backgroundImage.includes('url(') ? 'an image' : 'a gradient') : null;
      return { colour, why, paints: shown(n) && (!!why || colour[3] > 0) };
    });
    const canvasOf = fillOf(html).paints || !body ? html : body; // its background is the page's own
    let near; // whether the point's answer hangs on its exact place, and not only on its layers
    const holds = (b, x, y) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;

    // The painting ::before and ::after of n that have a place of their own, by style, which holds for the whole read.
    const drawnPseudos = memo((n) => ['::before', '::after'].map((name) => [name, getComputedStyle(n, name)]).filter(([, c]) => !['none', 'normal'].includes(c.content) && c.display !== 'none'
      && c.visibility === 'visible' && Number(c.opacity) !== 0 && ['absolute', 'fixed'].includes(c.position) && shown(n)
      && (rgba(c.backgroundColor)[3] || c.backgroundImage !== 'none' || c.content.includes('url('))));
    // Each with its box, which a scroll moves, or null when that is not known.
    const pseudosOf = (n) => {
      const out = [];
      for (const [name, c] of drawnPseudos(n)) {
        const px = (...names) => names.reduce((sum, k) => sum + (parseFloat(c[k]) || 0), 0);
        const r = n.getBoundingClientRect();
        const left = r.left + n.clientLeft - n.scrollLeft + px('left', 'marginLeft');
        const top = r.top + n.clientTop - n.scrollTop + px('top', 'marginTop');
        const outer = c.boxSizing !== 'border-box';
        const right = left + px('width') + (outer ? px('paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth') : 0);
        const bottom = top + px('height') + (outer ? px('paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth') : 0);
        const placed = c.position === 'absolute' && css(n).position !== 'static' && css(n).display !== 'inline' && [c.transform, c.translate, c.rotate, c.scale].every((v) => v === 'none');
        out.push({ name, box: placed ? { left, right, top, bottom } : null });
      }
      return out;
    };
    // One that is over the point: whether the text is over it is not known. A strip along an edge (a tab's line) is not at the text.
    const pseudoAt = (n, x, y) => {
      for (const { name, box } of pseudosOf(n)) {
        near = true;
        if (!box || holds(box, x, y)) unsure(`a ${name}`);
      }
    };
    // An inset shadow paints over its element's background, from the edge as far as it reaches.
    const shadowAt = (n, box, x, y) => {
      for (const s of css(n).boxShadow.split(/,(?![^(]*\))/).filter((v) => v.includes('inset'))) {
        near = true;
        const [dx, dy, blur, spread] = [...s.matchAll(/(-?[\d.]+)px/g)].map((m) => Number(m[1]));
        if (Math.min(x - box.left, box.right - x, y - box.top, box.bottom - y) < Math.max(Math.abs(dx), Math.abs(dy)) + blur + spread) unsure('an inset shadow');
      }
    };
    const paintsAt = (n, x, y) => {
      pseudoAt(n, x, y);
      const box = [...n.getClientRects()].find((b) => holds(b, x, y));
      if (!box) near = true; // a hit can be part of a px past the edge
      if (!box || !shown(n)) return false;
      shadowAt(n, box, x, y);
      return fillOf(n).paints;
    };

    // Every element at a point, the top one first. A host stands for what its shadow root draws, once for each run of it.
    const layersAt = (x, y) => {
      const runs = new Map();
      const open = (n) => {
        if (!n.shadowRoot) return [n];
        if (!runs.has(n)) {
          const list = [];
          let own = false;
          for (const m of n.shadowRoot.elementsFromPoint(x, y)) {
            const was = own;
            own = m === n || m.getRootNode() === n.shadowRoot;
            if (own && !was) list.push([]);
            if (own) list.at(-1).push(m);
          }
          runs.set(n, list);
        }
        return (runs.get(n).shift() ?? [n]).flatMap((m) => (m === n ? [n] : open(m)));
      };
      // Chrome names no row or row group at a point, and they paint under their cell.
      const rows = (n) => { const out = [n]; if (css(n).display === 'table-cell') for (let p = holderOf(n); p && /^table-(row|header|footer)/.test(css(p).display); p = holderOf(p)) out.push(p); return out; };
      return document.elementsFromPoint(x, y).flatMap(open).flatMap(rows);
    };
    // Whether n's background is over q, which is listed after it: a box in the flow can be listed where its text is, and q paint between the two.
    // A positioned box, and all in it, is painted in one go, and an element is always over what holds it.
    const isOver = (n, q) => {
      const own = new Set(holders(q));
      for (let m = n; m && !own.has(m); m = holderOf(m)) if (css(m).position !== 'static') return true;
      return own.has(n) ? false : holders(n).includes(q);
    };

    // Each layer over the one before it. A faded element is painted on its own first, then at its opacity over what is under it.
    const paint = (layers) => {
      let page = [1, 1, 1, 1];
      const open = [];
      const put = (px) => {
        const on = (d) => px.map((v, i) => v + d[i] * (1 - px[3]));
        if (open.length) open.at(-1).px = on(open.at(-1).px); else page = on(page);
      };
      const close = () => { const g = open.pop(); put(g.px.map((v) => v * effect(g.n).fade)); };
      for (const { colour: [r, g, b, a], groups } of layers) {
        while (open.length && !groups.includes(open.at(-1).n)) close();
        for (const n of groups) if (!open.some((o) => o.n === n)) open.push({ n, px: [0, 0, 0, 0] });
        put([r * a, g * a, b * a, a]);
      }
      while (open.length) close();
      return page;
    };
    const groupsOf = (n) => { const list = over(n); const why = list.map((a) => effect(a).why).find(Boolean); if (why) unsure(why); return list; };

    // The contrast of a colour drawn by box at a point; null where the page does not draw box there (an overflow cuts it). asleep: the inert elements there.
    const at = (box, colour, x, y, layers, asleep) => {
      const k = layers.indexOf(box);
      const modal = holders(box).find((n) => n.matches(':modal'));
      // Behind an open dialog nothing takes a hit, and the dialog is not there.
      if (k < 0) { if (css(box).interactivity === 'inert' || (modals.length && !layers.includes(modal))) unsure('a part of the page that is inert'); return null; }
      const groups = groupsOf(box);
      // An element listed twice is there for what it draws over others first, and for its background last.
      for (const [i, n] of layers.slice(0, k).entries()) if (layers.lastIndexOf(n) > i) pseudoAt(n, x, y); else if (paintsAt(n, x, y)) unsure(COVERED);
      const under = [];
      let solid = null;
      const below = layers.slice(k).filter((n, i, a) => a.lastIndexOf(n) === i);
      for (const [i, n] of below.entries()) {
        if (n === canvasOf) { pseudoAt(n, x, y); continue; }
        if (n.localName === 'table' && [...n.querySelectorAll('col, colgroup')].some((c) => fillOf(c).paints)) unsure('a coloured table column');
        if (!paintsAt(n, x, y)) continue;
        const { colour: fill, why } = fillOf(n);
        if (why) unsure(why);
        for (const q of below.slice(i + 1)) if (q !== canvasOf && !isOver(n, q) && paintsAt(q, x, y)) unsure('layers whose order is not known');
        under.unshift({ colour: fill, groups: groupsOf(n) });
        if (fill[3] === 1 && !over(n).length) { solid = n; break; }
      }
      if (modal && !(solid && holders(solid).includes(modal))) unsure('the page behind its dialog');
      if (asleep.some((n) => (!solid || holders(n).includes(solid)) && paintsAt(n, x, y))) unsure('a part of the page that is inert');
      if (!solid) {
        const { colour: fill, why } = fillOf(canvasOf);
        if (why) unsure(why);
        if (fill[3] < 1 && window.top !== window) unsure('the page around its frame');
        const scheme = css(html).colorScheme;
        if (fill[3] < 1 && /dark/.test(scheme) && (!/light/.test(scheme) || matchMedia('(prefers-color-scheme: dark)').matches)) unsure("the browser's own dark page");
        under.unshift({ colour: fill, groups: [] });
      }
      return ratioOf(paint(under), paint([...under, { colour, groups }]));
    };

    // Each line of text under n: box (the element it draws in), css (its style), rect (where it is now), text; or why, when it cannot be read.
    function* linesOf(n) {
      if (n.nodeType === 3) {
        const start = n.data.search(/\S/);
        const own = holderOf(n);
        let box = own;
        while (box && css(box).display === 'contents') box = holderOf(box);
        if (start < 0 || !box || css(own).visibility !== 'visible' || !box.checkVisibility()) return;
        const range = document.createRange();
        range.setStart(n, start);
        range.setEnd(n, n.data.trimEnd().length);
        const count = range.getClientRects().length;
        for (let i = 0; i < count; i++) yield { box, css: css(own), rect: () => range.getClientRects()[i], text: secret(own, css(own)) ? 'password' : n.data, ...(own.matches('svg *') && !own.closest('foreignObject') && { why: 'text in an svg' }) };
        return;
      }
      if (n.nodeType !== 1 || css(n).display === 'none') return;
      const seen = css(n).visibility === 'visible' && n.checkVisibility();
      if (seen) for (const p of ['::before', '::after']) {
        const c = getComputedStyle(n, p);
        if (/"[^"]*[\p{L}\p{N}]|counters?\(/u.test(c.content) && c.display !== 'none' && c.visibility === 'visible' && Number(c.opacity) > 0) yield { box: n, css: c, rect: () => n.getBoundingClientRect(), text: secret(n, c) ? 'password' : c.content, why: `the text of a ${p}` };
      }
      if (n.matches('iframe, object, embed') && seen) yield { box: n, css: css(n), rect: () => n.getBoundingClientRect(), text: '', why: 'the page in a frame' };
      if (!n.matches('input, textarea, select')) { for (const c of kids(n)) yield* linesOf(c); return; }
      if (!seen || /^(hidden|checkbox|radio|range|color|image)$/.test(n.type)) return;
      const empty = n.matches(':placeholder-shown');
      // A date box draws its format, and a submit with no value its own word; an empty value draws nothing.
      const bare = /^(text|search|tel|url|email|number|textarea|button)$/.test(n.type) || (/^(submit|reset)$/.test(n.type) && n.hasAttribute('value'));
      const list = n.localName === 'select';
      const own = list ? n.selectedOptions[0]?.label : n.value;
      const words = empty ? n.placeholder : secret(n, css(n)) ? own && 'password' : own || (bare || list ? '' : n.type);
      if (!words) return;
      const c = empty ? getComputedStyle(n, '::placeholder') : css(n);
      // Where the text is: inside the padding, and in a textarea its first line.
      const rect = () => {
        const [r, s] = [n.getBoundingClientRect(), css(n)];
        const px = (...names) => names.reduce((sum, k) => sum + (parseFloat(s[k]) || 0), 0);
        const [left, right, top] = [r.left + px('borderLeftWidth', 'paddingLeft'), r.right - px('borderRightWidth', 'paddingRight'), r.top + px('borderTopWidth', 'paddingTop')];
        return { left, right, top, bottom: n.localName === 'textarea' ? top + px('fontSize') : r.bottom - px('borderBottomWidth', 'paddingBottom'), width: right - left, height: r.height };
      };
      yield { box: n, css: c, rect, text: words, fade: empty ? Number(c.opacity) : 1, ...((n.type === 'file' || n.multiple || n.size > 1 && n.localName === 'select') && { why: n.localName === 'select' ? 'a list box' : 'a file box' }) };
    }

    // An inactive control has no minimum, and neither has its label.
    const OFF = ':disabled:not(fieldset), [aria-disabled="true"]';
    const inactive = (n) => holders(n).some((a) => a.matches(OFF) || (a.localName === 'label' && a.control?.matches(OFF)));

    // The inert elements that can be at a line, which no hit names: each with its boxes, or null for everywhere (a ::before can be out of them).
    const asleepAt = (r) => inert.flatMap((n) => {
      const [boxes, own] = [[...n.getClientRects()], pseudosOf(n).map((p) => p.box)];
      const meets = [...boxes, ...own].some((b) => !b || (b.left <= r.right && b.right >= r.left && b.top <= r.bottom && b.bottom >= r.top));
      return meets ? [{ n, boxes: own.length ? null : boxes }] : [];
    });
    const same = (a, b) => a.length === b.length && a.every((n, k) => n === b[k]);

    // The lowest contrast along a line, where the page is now. off: some of it is outside the window.
    const along = (line) => {
      const r = line.rect();
      const out = { ratio: null, why: null, off: false };
      let last = null; // the point before, whose answer is also that of a point with the same layers and inert elements
      if (!r || r.width <= 1 || r.height <= 1) return out;
      try {
        if (line.why) unsure(line.why);
        const c = line.css;
        if (c.textShadow !== 'none') unsure('a text shadow');
        if (parseFloat(c.webkitTextStrokeWidth) > 0) unsure('a text stroke');
        const [red, green, blue, a] = rgba(c.webkitTextFillColor);
        const count = Math.min(MAX_ACROSS, Math.ceil(r.width / STEP));
        const reach = Math.min(r.bottom - r.top, parseFloat(c.fontSize)) / 4; // the letters are at the middle of a box, however high it is
        const rows = Math.max(1, Math.ceil(reach / STEP));
        const beside = asleepAt(r);
        for (let i = 0; i < count * (2 * rows + 1); i++) {
          const x = r.left + (r.width * ((i % count) + 0.5)) / count;
          const y = (r.top + r.bottom) / 2 + reach * (Math.floor(i / count) / rows - 1);
          if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) { out.off = true; continue; }
          const layers = layersAt(x, y);
          const asleep = beside.filter(({ boxes }) => !boxes || boxes.some((b) => holds(b, x, y))).map(({ n }) => n);
          if (last && !near && same(layers, last.layers) && same(asleep, last.asleep)) continue;
          near = false;
          last = { layers, asleep };
          try {
            const ratio = at(line.box, [red, green, blue, a * (line.fade ?? 1)], x, y, layers, asleep);
            if (ratio !== null) out.ratio = Math.min(out.ratio ?? Infinity, ratio);
          } catch (e) { if (!e.unsure) throw e; out.why ??= e.message; }
        }
      } catch (e) { if (!e.unsure) throw e; out.why = e.message; }
      return out;
    };
    // A line the window or a scroller hides, or one under a bar, is read where a user scrolls it to; then the page goes back.
    const scrolledTo = (line, before) => {
      const way = [];
      const move = (n, box, left, top) => {
        const r = line.rect();
        if (before.why !== COVERED && r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom) return;
        way.unshift([n, left, top]);
        n.scrollTo({ left: left + (r.left + r.right - box.left - box.right) / 2, top: top + (r.top + r.bottom - box.top - box.bottom) / 2, behavior: 'instant' });
      };
      try {
        for (const n of holders(line.box.matches('input, textarea, select') ? holderOf(line.box) : line.box)) {
          const c = css(n);
          if (n !== html && n !== body && [c.overflowX, c.overflowY].some((o) => /auto|scroll/.test(o))) move(n, n.getBoundingClientRect(), n.scrollLeft, n.scrollTop);
        }
        move(window, { left: 0, top: 0, right: innerWidth, bottom: innerHeight }, scrollX, scrollY);
        if (!way.length) return before;
        const got = along(line);
        const r = line.rect();
        // Left of or above the page, where no scroll goes, nothing is drawn. A line wider than the window is not read to its ends.
        if (!got.why && got.off && r.right > 0 && r.bottom > 0) got.why = 'off the screen';
        return got;
      } finally { for (const [n, left, top] of way) n.scrollTo({ left, top, behavior: 'instant' }); }
    };

    const judge = () => {
      let [worst, doubt, exempt, count] = [null, null, null, 0];
      for (const line of linesOf(el)) {
        const text = line.text.replace(/\s+/g, ' ').trim().slice(0, 60);
        if (++count > MAX_LINES) { doubt ??= { unknown: `more than ${MAX_LINES} lines of text`, text }; break; }
        if (!shown(line.box)) continue;
        let got = along(line);
        if (got.off || got.why === COVERED || (got.ratio === null && !got.why)) got = scrolledTo(line, got);
        if (got.ratio === null && !got.why) continue; // not drawn
        const [size, bold] = [parseFloat(line.css.fontSize), Number(line.css.fontWeight) >= 700];
        const needs = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
        const ratio = got.ratio && Math.floor(got.ratio * 100) / 100; // never rounded up to a pass
        if (inactive(line.box)) { exempt ??= { ...(ratio && !got.why && { ratio }), ok: true, exempt: 'disabled', text }; continue; }
        if (got.why && !(got.ratio < needs && got.ratio !== null)) { doubt ??= { unknown: got.why, text }; continue; }
        if (!worst || got.ratio / needs < worst.margin) worst = { margin: got.ratio / needs, found: { ratio, needs, ok: got.ratio >= needs, text } };
      }
      // A text that fails is a fail whatever else is unknown; a pass needs every text read.
      return worst && !worst.found.ok ? worst.found : doubt ?? worst?.found ?? exempt ?? { unknown: 'no text drawn' };
    };

    return { found: judge(), moving };
  };

  const passes = (list) => {
    const roots = [document];
    for (const r of roots) for (const n of r.querySelectorAll('*')) if (n.shadowRoot) roots.push(n.shadowRoot);
    const all = (selector) => roots.flatMap((r) => [...r.querySelectorAll(selector)]);
    const page = { modals: all(':modal'), inert: [...new Set(all('[inert]').flatMap(drawnIn))].filter((n) => getComputedStyle(n).visibility === 'visible' && n.checkVisibility()) };
    // A layer that takes no clicks still paints, so for the read, which is over before the page runs again, every layer takes them.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('@layer { *, ::before, ::after { pointer-events: auto !important } }');
    const sheets = roots.map((r) => [r, [...r.adoptedStyleSheets]]);
    try {
      for (const [r, was] of sheets) r.adoptedStyleSheets = [...was, sheet];
      return list.map((el) => pass(el, page));
    } finally { for (const [r, was] of sheets) r.adoptedStyleSheets = was; }
  };

  const first = passes(els);
  const moves = first.filter((f) => f.moving.size);
  if (!moves.length) return first.map((f) => f.found);
  // A colour on its way is read once it is there: a second at most, for all the elements together.
  await Promise.race([Promise.allSettled(moves.flatMap((f) => [...f.moving]).map((a) => a.finished)), new Promise((ok) => { setTimeout(ok, 1000); })]);
  const again = passes(els.filter((_, i) => first[i].moving.size));
  return first.map((f) => {
    const { moving, found } = f.moving.size ? again.shift() : f;
    return moving.size ? { unknown: 'its colours are changing', ...(found.text && { text: found.text }) } : found;
  });
}

// The contrast of each element (handles of one frame), in their order: { ratio, needs, ok, text } of its text with the lowest margin,
// { ok, exempt, text } for a disabled control, or { unknown, text } with the reason.
async function read(els) {
  if (!els.length) return [];
  return held(els, async (cdp, ids, world) => {
    const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: world.auxData.frameId, worldName: 'sfUi' });
    const args = await Promise.all(ids.map(async (objectId) => {
      const { node } = await cdp.send('DOM.describeNode', { objectId });
      return { objectId: (await cdp.send('DOM.resolveNode', { backendNodeId: node.backendNodeId, executionContextId })).object.objectId };
    }));
    const { result, exceptionDetails } = await cdp.send('Runtime.callFunctionOn', { executionContextId, arguments: args, functionDeclaration: `function (...els) { return (${composed(contrastOf)})(els); }`, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(`the contrast read failed: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value;
  });
}

module.exports = { read };
