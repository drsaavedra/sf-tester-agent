'use strict';

// A function that runs in the page closes over nothing, so what several of them share is sent as text before each.
// up: the composed parent. Synthetic shadow's parentNode jumps from an Aura component on a record page past its tab and
// region; a TreeWalker's does not. Only a shadow root's host is a node: a link's is a string.
// chain: n and all above it. hitAt: what takes the mouse at a point, through shadow roots.
// labelOf: what a user calls a dialog, '' for none: its label, else its heading, else the start of its text. querySelector:
// synthetic shadow throws on a shadow root's getElementById.
// textOf: the text through shadow roots, slots and SVG, which innerText does not read. drawn: only what shows, with a box of
// its own (a block, a badge, a button, a cell) on its own line; without it all text, to find what is worth the style reads.
const SHARED = `
  const tree = document.createTreeWalker(document);
  const up = (n) => { tree.currentNode = n; return n.assignedSlot || tree.parentNode() || (n.nodeType === 11 ? n.host : null); };
  const chain = (n) => { const out = []; for (; n; n = up(n)) out.push(n); return out; };
  const hitAt = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    for (let in_; hit?.shadowRoot && (in_ = hit.shadowRoot.elementFromPoint(x, y)) && in_ !== hit;) hit = in_;
    return hit;
  };
  const labelOf = (d) => (d.getAttribute('aria-label')
    || (d.getAttribute('aria-labelledby') || '').split(' ').map((id) => id && d.getRootNode().querySelector('[id="' + id + '"]')?.textContent.trim()).filter(Boolean).join(' ')
    || d.querySelector('h1, h2')?.textContent.trim() || d.innerText).replace(/\\s+/g, ' ').trim().slice(0, 80);
  const textOf = (n, drawn) => {
    if (n.nodeType !== 1) return n.nodeType === 3 ? n.data : '';
    const css = drawn && getComputedStyle(n);
    if (css && css.display === 'none') return '';
    const slotted = n.localName === 'slot' ? n.assignedNodes() : [];
    const text = [...(slotted.length ? slotted : (n.shadowRoot || n).childNodes)].map((c) => {
      if (!css || c.nodeType !== 3) return textOf(c, drawn);
      return css.visibility === 'visible' ? c.data.replace(css.whiteSpace.startsWith('pre') ? /[^\\S\\n]+/g : /\\s+/g, ' ') : '';
    }).join('');
    return css && (!/^(inline|contents)$/.test(css.display) || n.matches('button, br, svg *, [role=button], [role=cell], [role=gridcell], [role=rowheader]')) ? \`\\n\${text}\\n\` : text;
  };`;

// fn as a page function (el, arg) or (arg) that can call them.
const composed = (fn) => new Function('el', 'arg', `${SHARED}\nreturn (${fn})(el, arg);`);

module.exports = { composed };
