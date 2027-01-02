'use strict';

// A function that runs in the page closes over nothing, so what several of them share is sent as text before each.
// up: the composed parent. Synthetic shadow's parentNode jumps from an Aura component on a record page past its tab and
// region; a TreeWalker's does not. Only a shadow root's host is a node: a link's is a string.
// chain: n and all above it. hitAt: what takes the mouse at a point, through shadow roots.
// labelOf: what a user calls a dialog, '' for none: its label, else its heading, else the start of its text. querySelector:
// synthetic shadow throws on a shadow root's getElementById.
const SHARED = `
  const tree = document.createTreeWalker(document);
  const up = (n) => { tree.currentNode = n; return n.assignedSlot || tree.parentNode() || (n.nodeType === 11 ? n.host : null); };
  const parentOf = (n) => { tree.currentNode = n; return tree.parentNode() || (n.nodeType === 11 ? n.host : null); };
  const chain = (n) => { const out = []; for (; n; n = up(n)) out.push(n); return out; };
  const holderOf = (n) => { do n = up(n); while (n && n.nodeType !== 1); return n; }; // the parent as drawn
  // holders: the elements that hold n, itself first. effectOf: what n does to all that is drawn in it: its opacity (fade), or why its
  // colours cannot be worked out. An element with no box does neither. mixers: the holders that do, but none outside a modal dialog or a popover.
  const holders = (n) => chain(n).filter((e) => e.nodeType === 1);
  const effectOf = (n, css = getComputedStyle(n)) => (css.display === 'contents' ? { fade: 1, why: null } : { fade: Number(css.opacity),
    why: css.mixBlendMode !== 'normal' ? 'a blend mode' : css.filter !== 'none' ? 'a filter' : css.maskImage !== 'none' ? 'a mask' : null });
  const mixers = (n, effect = effectOf) => {
    const all = holders(n);
    const top = all.findIndex((e) => e.matches(':modal, :popover-open'));
    return (top < 0 ? all : all.slice(0, top + 1)).filter((e) => effect(e).fade < 1 || effect(e).why);
  };
  // hiderOf: what hides n from assistive tech, itself or an element that holds it. tagOf: an element as its opening tag.
  const hiderOf = (n) => chain(n).find((e) => e.nodeType === 1 && e.getAttribute('aria-hidden') === 'true');
  const tagOf = (e) => '<' + e.localName + (e.className ? ' class="' + String(e.className).slice(0, 60) + '"' : '') + '>';
  const hitAt = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    for (let in_; hit?.shadowRoot && (in_ = hit.shadowRoot.elementFromPoint(x, y)) && in_ !== hit;) hit = in_;
    return hit;
  };
  // The native modal on top, if one is open: opened last, wherever the page holds it, and its backdrop takes the mouse in the middle too.
  const topModal = () => chain(hitAt(innerWidth / 2, innerHeight / 2)).find((n) => n.nodeType === 1 && n.matches(':modal')) ?? [...document.querySelectorAll(':modal')].at(-1);
  const labelOf = (d) => (d.getAttribute('aria-label')
    || (d.getAttribute('aria-labelledby') || '').split(' ').map((id) => id && d.getRootNode().querySelector('[id="' + id + '"]')?.textContent.trim()).filter(Boolean).join(' ')
    || d.querySelector('h1, h2')?.textContent.trim() || d.innerText).replace(/\\s+/g, ' ').trim().slice(0, 80);
  const ownLine = (n, css) => !/^(inline|contents)$/.test(css.display) || n.matches('button, br, svg *, [role=button], [role=cell], [role=gridcell], [role=rowheader]');
  // The control an element stands for: a label's own. climb: first up from a text to what holds it: 'control', the nearest that is a
  // label or has the tag or role of a control, or 'focus', also one that only takes the focus (not by tabindex -1, which a dialog has).
  const standsFor = (n, climb) => {
    const holds = 'a, button, input, select, textarea, label, summary, [contenteditable]:not([contenteditable=false]), ' + 'button link tab menuitem menuitemcheckbox menuitemradio option treeitem checkbox switch radio combobox textbox searchbox spinbutton slider'.split(' ').map((r) => '[role=' + r + ']');
    const own = (climb && chain(n).find((e) => e.nodeType === 1 && ((climb === 'focus' && e.tabIndex >= 0) || e.matches(holds)))) || n;
    return (own.localName === 'label' && own.control) || own;
  };
  const below = (n) => {
    const out = [];
    tree.currentNode = n.shadowRoot?.nodeType === 11 && !n.shadowRoot.synthetic ? n.shadowRoot : n;
    for (let c = tree.firstChild(); c; c = tree.nextSibling()) out.push(c);
    return out;
  };
  // A closed details shows only its first summary, so none of its other children.
  const shuts = (n, child) => n?.localName === 'details' && !n.open && child !== below(n).find((c) => c.localName === 'summary');
  const turned = (t, css) => !css.writingMode.startsWith('horizontal')
    || chain(t).some((n) => n.nodeType === 1 && (getComputedStyle(n).rotate !== 'none' || /^matrix\\([^,]+, (?!0,)/.test(getComputedStyle(n).transform)));
  // locked: no user can edit the box now; a read-only combobox still takes a pick. typedIn: the session typed in it, and it can
  // still be edited, as before a save and after one that failed: typed, just what was typed, or changed, what the page wrote since.
  const locked = (n) => n.matches(':disabled') || (n.readOnly && n.getAttribute('role') !== 'combobox');
  const typedIn = (n) => n.sfUiTyped !== undefined && !locked(n) && (n.sfUiTyped === n.value ? 'typed' : 'changed');
  // A text in the letters that CSS draws (as: its text-transform). before: the character before it.
  const cased = (said, as, before = ' ') => (as === 'none' ? said : as === 'uppercase' ? said.toUpperCase() : as === 'lowercase' ? said.toLowerCase()
    : as === 'capitalize' ? said.replace(/[\\p{L}\\p{N}\\p{M}'’·_]+/gu, (w, k) => (!k && /[\\p{L}\\p{N}\\p{M}]/u.test(before) ? w : w.replace(/[\\p{L}\\p{N}]/u, (ch) => ch.toUpperCase()))) : said);
  // Whether n draws its text as dots, so that no tool tells it. A password is marked, as act.js does at a press: one that the page
  // then switches to show is still one.
  const secret = (n, css = getComputedStyle(n)) => {
    if (n.type === 'password') n.setAttribute('data-sf-ui-password', '');
    return n.hasAttribute('data-sf-ui-password') || !/^(none)?$/.test(css.webkitTextSecurity ?? '');
  };
  // The text in n, each part that CSS draws as dots as the word password. A text right in an LWC template has no parentElement.
  const wordsIn = (n) => {
    const texts = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
    const parts = [];
    for (let t = texts.nextNode(); t; t = texts.nextNode()) parts.push(/\\S/.test(t.data) && secret(holderOf(t)) ? 'password' : t.data);
    return parts.includes('password') ? parts.join('') : n.textContent || '';
  };
  // The text a user reads in a box (an input or a textarea), null for any other element or a secret. boxText: not one just as typed.
  const heldIn = (n, css = getComputedStyle(n)) => (n.matches('textarea, input') && !secret(n, css)
    && /^(textarea|text|search|tel|url|email|number)$/.test(n.type) && css.visibility === 'visible' ? cased(n.value, css.textTransform) : null);
  const boxText = (n) => { const held = heldIn(n); return held !== null && typedIn(n) === 'typed' ? null : held; };
  // The text under root as the page draws it, a new line after a box, a line end or a gap (parted), without skip; bare: with text nodes of no box.
  // at: each element's part of it and of boxes (each box, what it holds, typedIn: in no line of the text). nodes: each text node's start.
  const drawnOf = (root, skip, bare) => {
    const [at, nodes, edges, boxes] = [new Map(), [], [], []]; // edges: the inline boxes that open or close after the last text
    let [text, tail, last, apart] = ['', ' ', null, false]; // tail: what the text ends in, drawn by last
    const rects = (t) => { const r = document.createRange(); r.selectNodeContents(t); return [...r.getClientRects()].filter((q) => q.width > 1 && q.height > 1); };
    // A gap between two texts: a margin of 1 px, over a fifth of an em of anything else (a highlight has a small padding), or one moved
    // out of the line. A soft wrap is none; there, and in a box on its side, a ::before or ::after between them is looked for.
    const parted = (t, b, css) => {
      const a = rects(last).at(-1);
      if (!a) return true;
      const fifth = parseFloat(css.fontSize) / 5;
      const sum = (...names) => edges.flatMap(([, own, side]) => (own.display === 'contents' ? [] : names).map((x) => parseFloat(own.getPropertyValue(x.replace('*', side))) || 0)).reduce((x, y) => x + y, 0);
      const margin = sum('margin-inline-*');
      if (margin >= 1 || margin + sum('padding-inline-*', 'border-inline-*-width') > fifth) return true;
      const gap = Math.max(b.left - a.right, a.left - b.right) > fifth;
      const onLine = Math.abs(a.top + a.bottom - b.top - b.bottom) <= Math.max(a.height, b.height) && !(gap && turned(t, css));
      if (onLine) return gap;
      // The next line is below, and starts before the end of this one.
      const wraps = b.top + b.bottom > a.top + a.bottom && (css.direction === 'rtl' ? b.right > a.left + 1 : b.left < a.right - 1);
      return (!wraps && !turned(t, css)) || edges.some(([n, , side]) => !/^(none|normal|"")$/.test(getComputedStyle(n, side === 'start' ? '::before' : '::after').content));
    };
    const add = (t, said, css) => {
      const solid = /\\S/.test(said);
      if (!said || (apart && !solid) || css.visibility !== 'visible' || skip?.has(t)) return;
      if (!apart && /^\\S/.test(said) && /\\S/.test(tail)) {
        const [b] = rects(t);
        if (!b && !bare) return; // nothing drawn, so it parts nothing and is part of no word
        apart = !!b && parted(t, b, css);
      }
      edges.length = 0;
      if (apart && text) [text, tail] = [text + '\\n', ' '];
      apart = false;
      nodes.push([t, text.length]);
      text += cased(said, css.textTransform, tail);
      [last, tail] = [t, said.at(-1)];
    };
    const walk = (n, css) => {
      if (n.nodeType === 3) add(n, n.data.replace(/^(pre|break)/.test(css.whiteSpace) ? /[ \\t\\r\\f]+/g : /[ \\t\\n\\r\\f]+/g, ' '), css);
      if (n.nodeType !== 1) return;
      const own = getComputedStyle(n);
      if (own.display === 'none') return;
      const [from, line] = [text.length, ownLine(n, own) || (/^(img|svg|canvas|video|iframe|object|embed)$/.test(n.localName) && n.getBoundingClientRect().width > 1)];
      apart ||= line;
      edges.push([n, own, 'start']);
      if (n.localName === 'input' && /^(submit|button)$/.test(n.type)) add(n, n.value, own);
      const boxed = boxes.length;
      const holds = heldIn(n, own);
      if (holds) boxes.push([n, holds, typedIn(n)]);
      const slotted = n.localName === 'slot' ? n.assignedNodes() : [];
      const stale = n.localName === 'textarea' && (holds || typedIn(n) || n.value !== n.defaultValue); // its text node: in boxes already, or what it held first
      for (const c of stale ? [] : slotted.length ? slotted : below(n)) if (!shuts(n, c)) walk(c, own);
      apart ||= line;
      edges.push([n, own, 'end']);
      at.set(n, [from, text.length, boxed, boxes.length]);
    };
    walk(root);
    return { text, at, nodes, boxes };
  };
  // The text through shadow roots, slots and SVG. drawn: only what shows, with a box of its own (a badge, a cell) on its own
  // line; without it all text, to find what is worth the style reads.
  const textOf = (n, drawn) => {
    if (n.nodeType !== 1) return n.nodeType === 3 ? n.data : '';
    const css = drawn && getComputedStyle(n);
    if (css && css.display === 'none') return '';
    const slotted = n.localName === 'slot' ? n.assignedNodes() : [];
    const text = [...(slotted.length ? slotted : (n.shadowRoot || n).childNodes)].map((c) => {
      if (css && shuts(n, c)) return '';
      if (!css || c.nodeType !== 3) return textOf(c, drawn);
      return css.visibility === 'visible' ? c.data.replace(css.whiteSpace.startsWith('pre') ? /[^\\S\\n]+/g : /\\s+/g, ' ') : '';
    }).join('');
    return css && ownLine(n, css) ? \`\\n\${text}\\n\` : text;
  };`;

// fn as a page function (el, arg) or (arg) that can call them.
const composed = (fn) => new Function('el', 'arg', `${SHARED}\nreturn (${fn})(el, arg);`);

module.exports = { composed };
