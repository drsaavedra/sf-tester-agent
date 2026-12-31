'use strict';

// A function that runs in the page closes over nothing, so what several of them share is sent as text before each.
// up: the composed parent. Synthetic shadow's parentNode jumps from an Aura component on a record page past its tab and
// region; a TreeWalker's does not. Only a shadow root's host is a node: a link's is a string.
// chain: n and all above it. hitAt: what takes the mouse at a point, through shadow roots.
// labelOf: what a user calls a dialog, '' for none: its label, else its heading, else the start of its text. querySelector:
// synthetic shadow throws on a shadow root's getElementById.
// parentOf: the parent in the document, a shadow root's host for a node at its top.
// drawnOf: the text under root as the page draws it, read in the order of the page, with a line break where two texts beside each other are
// apart: a box of its own, another line, or a gap (over a fifth of an em). at: each element's part of it; nodes: each text and its start.
// textOf: the text through shadow roots, slots and SVG, which innerText does not read. drawn: only what shows, with a box of
// its own (a block, a badge, a button, a cell) on its own line; without it all text, to find what is worth the style reads.
const SHARED = `
  const tree = document.createTreeWalker(document);
  const up = (n) => { tree.currentNode = n; return n.assignedSlot || tree.parentNode() || (n.nodeType === 11 ? n.host : null); };
  const parentOf = (n) => { tree.currentNode = n; return tree.parentNode() || (n.nodeType === 11 ? n.host : null); };
  const chain = (n) => { const out = []; for (; n; n = up(n)) out.push(n); return out; };
  const hitAt = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    for (let in_; hit?.shadowRoot && (in_ = hit.shadowRoot.elementFromPoint(x, y)) && in_ !== hit;) hit = in_;
    return hit;
  };
  const labelOf = (d) => (d.getAttribute('aria-label')
    || (d.getAttribute('aria-labelledby') || '').split(' ').map((id) => id && d.getRootNode().querySelector('[id="' + id + '"]')?.textContent.trim()).filter(Boolean).join(' ')
    || d.querySelector('h1, h2')?.textContent.trim() || d.innerText).replace(/\\s+/g, ' ').trim().slice(0, 80);
  const ownLine = (n, css) => !/^(inline|contents)$/.test(css.display) || n.matches('button, br, svg *, [role=button], [role=cell], [role=gridcell], [role=rowheader]');
  const below = (n) => {
    const out = [];
    tree.currentNode = n.shadowRoot?.nodeType === 11 && !n.shadowRoot.synthetic ? n.shadowRoot : n;
    for (let c = tree.firstChild(); c; c = tree.nextSibling()) out.push(c);
    return out;
  };
  const drawnOf = (root, skip) => {
    const [at, nodes] = [new Map(), []];
    let [text, tail, last, apart] = ['', ' ', null, false]; // tail: what the text ends in, drawn by last
    const rects = (t) => { const r = document.createRange(); r.selectNodeContents(t); return [...r.getClientRects()].filter((q) => q.width > 1 && q.height > 1); };
    const add = (t, said, css) => {
      const solid = /\\S/.test(said);
      if (!said || (apart && !solid) || css.visibility !== 'visible' || skip?.has(t)) return;
      if (!apart && /^\\S/.test(said) && /\\S/.test(tail)) {
        const [b] = rects(t);
        if (!b) return; // nothing drawn, so it parts nothing and is part of no word
        const a = rects(last).at(-1);
        apart = !a || Math.abs(a.top + a.bottom - b.top - b.bottom) > Math.max(a.height, b.height) || Math.max(b.left - a.right, a.left - b.right) > parseFloat(css.fontSize) / 5;
      }
      if (apart && text) [text, tail] = [text + '\\n', ' '];
      apart = false;
      nodes.push([t, text.length]);
      const [as, before] = [css.textTransform, tail];
      text += as === 'none' ? said : as === 'uppercase' ? said.toUpperCase() : as === 'lowercase' ? said.toLowerCase()
        : as === 'capitalize' ? said.replace(/[\\p{L}\\p{N}\\p{M}'’]+/gu, (w, k) => (!k && /[\\p{L}\\p{N}\\p{M}]/u.test(before) ? w : w.replace(/^./u, (ch) => ch.toUpperCase()))) : said;
      [last, tail] = [t, said.at(-1)];
    };
    const walk = (n, css) => {
      if (n.nodeType === 3) add(n, n.data.replace(/^(pre|break)/.test(css.whiteSpace) ? /[ \\t\\r\\f]+/g : /[ \\t\\n\\r\\f]+/g, ' '), css);
      if (n.nodeType !== 1) return;
      const own = getComputedStyle(n);
      if (own.display === 'none') return;
      const [from, line] = [text.length, ownLine(n, own)];
      apart ||= line;
      if (n.localName === 'input' && /^(submit|button)$/.test(n.type)) add(n, n.value, own);
      const slotted = n.localName === 'slot' ? n.assignedNodes() : [];
      for (const c of slotted.length ? slotted : below(n)) walk(c, own);
      apart ||= line;
      at.set(n, [from, text.length]);
    };
    walk(root);
    return { text, at, nodes };
  };
  const textOf = (n, drawn) => {
    if (n.nodeType !== 1) return n.nodeType === 3 ? n.data : '';
    const css = drawn && getComputedStyle(n);
    if (css && css.display === 'none') return '';
    const slotted = n.localName === 'slot' ? n.assignedNodes() : [];
    const text = [...(slotted.length ? slotted : (n.shadowRoot || n).childNodes)].map((c) => {
      if (!css || c.nodeType !== 3) return textOf(c, drawn);
      return css.visibility === 'visible' ? c.data.replace(css.whiteSpace.startsWith('pre') ? /[^\\S\\n]+/g : /\\s+/g, ' ') : '';
    }).join('');
    return css && ownLine(n, css) ? \`\\n\${text}\\n\` : text;
  };`;

// fn as a page function (el, arg) or (arg) that can call them.
const composed = (fn) => new Function('el', 'arg', `${SHARED}\nreturn (${fn})(el, arg);`);

module.exports = { composed };
