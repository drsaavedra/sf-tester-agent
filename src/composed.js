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
  const chain = (n) => { const out = []; for (; n; n = up(n)) out.push(n); return out; };
  const hitAt = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    for (let in_; hit?.shadowRoot && (in_ = hit.shadowRoot.elementFromPoint(x, y)) && in_ !== hit;) hit = in_;
    return hit;
  };
  const labelOf = (d) => (d.getAttribute('aria-label')
    || (d.getAttribute('aria-labelledby') || '').split(' ').map((id) => id && d.getRootNode().querySelector('[id="' + id + '"]')?.textContent.trim()).filter(Boolean).join(' ')
    || d.querySelector('h1, h2')?.textContent.trim() || d.innerText).replace(/\\s+/g, ' ').trim().slice(0, 80);`;

// fn as a page function (el, arg) or (arg) that can call them.
const composed = (fn) => new Function('el', 'arg', `${SHARED}\nreturn (${fn})(el, arg);`);

module.exports = { composed };
