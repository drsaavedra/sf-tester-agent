'use strict';

// Modals render at page level, outside the component that opened them (LightningModal goes into
// lightning-overlay-container), so always search from the page. `find` prefers an aria-modal dialog, then a
// dialog the page did not hide, then the newest visible one.

const { requireEnglish } = require('./session');
const { floored } = require('./wait');
const { cut, DIALOG_MAX, lost } = require('./act');
const { SfUiError } = require('./errors');

// One deadline for both waits; 0 is one short look (Playwright reads a 0 timeout as none, so it would wait for ever).
async function find(s, { timeout = 30_000, body = false } = {}) {
  const until = Date.now() + timeout;
  // LightningAlert and LightningConfirm are role alertdialog (F-fixtures-4). includeHidden: a stacked panel on an Aura
  // template page sets aria-hidden on div.viewport, which holds the drawn dialogs too (F-fixtures-26).
  const any = s.page.getByRole('dialog', { includeHidden: true }).or(s.page.getByRole('alertdialog', { includeHidden: true })).locator('visible=true');
  for (;;) {
    await any.last().waitFor({ state: 'visible', timeout: floored(until) });
    const mark = (await any.evaluateAll(newest, `d${Date.now()}${Math.random().toString(36).slice(2)}`))?.mark;
    if (!mark) continue; // closed since the wait
    // Held by a mark on it: a locator of shown dialogs loses it when the page hides it a moment later (R9), and its place
    // among them shifts when an earlier one closes before the click.
    const dialog = s.page.locator(`[data-sf-ui-dialog="${mark}"]`);
    // body, for a caller that reads the dialog at once: its frame and footer (Submit, Next) show before its body, so wait
    // for the body to hold text or a field and no empty group, returning it either way. Steps inside wait on their own.
    while (body && !(await dialog.evaluate(drawn, null, { timeout: floored(until) }).catch((e) => { if (/has been closed/.test(e.message)) throw e; return false; })) && Date.now() < until) {
      await new Promise((ok) => { setTimeout(ok, 100); });
    }
    const now = await dialog.evaluateAll(newest, mark);
    if (!now) continue; // closed while its body drew
    // Marks the dialog so act.resolve reaches inside it and read gives its text: its accessibility snapshot is empty.
    if (now.hiddenBy) dialog.hiddenBy = now.hiddenBy;
    // One dialog can replace or cover another while a step looks in it: act.js then asks for the newer one. A navigation
    // during that look is none.
    dialog.mark = mark;
    dialog.newer = () => open(s, { timeout: 0 }).then((d) => (d && d.mark !== mark ? d : null), (e) => { if (s.page.isClosed() || !lost(e)) throw e; return null; });
    return dialog;
  }
}

// In the page: marks the dialog a user works in now and answers its mark and, when an ancestor hides it from assistive
// tech, that ancestor as an opening tag. A true modal (aria-modal) while one shows: an open utility panel or docked
// composer is a dialog too, and may sit after it in the page. DOM order is not stacking order: a modal the page hid when
// a newer one opened over it loses to that one (R7), and to a panel painted over it (the Quick Text panel, a duplicate
// alert over a New form, measured), but not to a utility panel beside it (D8, F-fixtures-26).
function newest(els, mark) {
  // The composed parent, as in layer.js: parentElement jumps from an Aura component.
  const tree = document.createTreeWalker(document);
  const up = (n) => { tree.currentNode = n; return n.assignedSlot || tree.parentNode() || (n.nodeType === 11 ? n.host : null); };
  const chain = (n) => { const out = []; for (; n; n = up(n)) out.push(n); return out; };
  // The middle of d lies in the box of form and, through shadow roots, takes the mouse there.
  const over = (d, form) => {
    const [r, f] = [d.getBoundingClientRect(), form.getBoundingClientRect()];
    const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
    if (x < f.left || x > f.right || y < f.top || y > f.bottom) return false;
    let at = document.elementFromPoint(x, y);
    for (let in_; at?.shadowRoot && (in_ = at.shadowRoot.elementFromPoint(x, y)) && in_ !== at;) at = in_;
    return chain(at).includes(d);
  };
  const all = els.map((d) => ({ d, modal: d.getAttribute('aria-modal') === 'true', by: chain(d).find((e) => e.nodeType === 1 && e.getAttribute('aria-hidden') === 'true') }));
  const form = all.findLast((x) => x.modal);
  const top = all.findLast((x) => x.modal && !x.by) || all.findLast((x) => !x.by && (!form || over(x.d, form.d))) || form || all.at(-1);
  if (!top) return null;
  if (!top.d.hasAttribute('data-sf-ui-dialog')) top.d.setAttribute('data-sf-ui-dialog', mark);
  return { mark: top.d.getAttribute('data-sf-ui-dialog'), hiddenBy: top.by && `<${top.by.tagName.toLowerCase()}${top.by.className ? ` class="${String(top.by.className).slice(0, 60)}"` : ''}>` };
}

// What sf_modal snapshot answers: the snapshot, or for a dialog the page hides from assistive tech, its text and the hider.
async function read(dialog, snapshot) {
  if (!dialog.hiddenBy) return { snapshot: await snapshot(dialog, DIALOG_MAX) };
  return { hiddenBy: dialog.hiddenBy, text: cut(await dialog.innerText(), DIALOG_MAX) };
}

// In the page: a field or a button besides close or Cancel, as before, and every body (a quick action nests one) holds
// text or a field and no empty group: Change Owner draws an empty body, Change Record Type no radio (F-flow-28).
function drawn(d) {
  const seen = (e) => e.getClientRects().length > 0;
  const FIELD = 'input, textarea, select, [role="combobox"], [role="radio"], [role="checkbox"], iframe, button';
  const live = (e) => seen(e) && !(e.tagName === 'BUTTON' && /^\s*(Close|Cancel and close|Cancel)\s*$/.test(e.title || e.textContent));
  const filled = (b) => (Boolean(b.innerText.trim()) || [...b.querySelectorAll(FIELD)].some(seen))
    && ![...b.querySelectorAll('fieldset, [role="group"], [role="radiogroup"]')].some((g) => seen(g) && !g.querySelector(FIELD));
  return [...d.querySelectorAll(FIELD)].some(live) && [...d.querySelectorAll('.slds-modal__content')].filter(seen).every(filled);
}

// The newest dialog, or null when none shows within the wait: "is a dialog still open" answered without a TIMEOUT.
async function open(s, { timeout = 5_000, body = false } = {}) {
  return find(s, { timeout, body }).catch((e) => { if (e.name !== 'TimeoutError') throw e; return null; });
}

// What a user calls a dialog: its label, else its heading, else the start of its text. querySelector: synthetic shadow
// throws on a shadow root's getElementById.
const nameOf = (dialog) => dialog.evaluate((d) => (d.getAttribute('aria-label')
  || (d.getAttribute('aria-labelledby') || '').split(' ').map((id) => id && d.getRootNode().querySelector(`[id="${id}"]`)?.textContent.trim()).filter(Boolean).join(' ')
  || d.querySelector('h1, h2')?.textContent.trim() || d.innerText).replace(/\s+/g, ' ').trim().slice(0, 80), null, { timeout: 1_000 })
  .catch((e) => { if (e.name !== 'TimeoutError' && !lost(e)) throw e; }).then((n) => n || 'a dialog with no name');

// The button that closes an error popover of Salesforce's own; form.js closes a save's with it too.
const CLOSE_ERROR = 'Close error dialog';

// Closes the dialog and answers behind, the name of one that then takes the user's input: a page can stack several (ten
// file previews, measured). A panel that is not modal and showed beside the dialog before is none.
async function close(dialog, { timeout = 30_000 } = {}) {
  const page = dialog.page();
  await requireEnglish({ page });
  const handle = await dialog.elementHandle();
  const buttons = (name) => dialog.getByRole('button', { name, includeHidden: Boolean(dialog.hiddenBy) }).locator('visible=true');
  let button = buttons(new RegExp(`^(Close|Cancel and close|Cancel|${CLOSE_ERROR})$`));
  await button.or(buttons(/^OK$/)).first().waitFor({ timeout: Math.min(timeout, 5_000) }).catch((e) => { if (e.name !== 'TimeoutError') throw e; });
  if (!(await button.count())) {
    // A notice (LightningAlert, an Aura showNotice) has one button, OK, which only closes it.
    const all = await buttons(/(?:)/).evaluateAll((els) => els.map((e) => (e.getAttribute('aria-label') || e.innerText || e.title).trim()));
    if (all.join('|') !== 'OK') {
      throw new SfUiError('ACTION_NOT_AVAILABLE', `the dialog shows no Close or Cancel button${all.length ? ': press one of its buttons with sf_click inModal' : ' and no other; a page that stacks dialogs can leave such an empty one: open the page again'}`, { dialog: await nameOf(dialog), buttons: all });
    }
    button = buttons(/^OK$/);
  }
  await page.getByRole('dialog', { includeHidden: true }).evaluateAll((els, m) => els.forEach((e) => { if (e.getAttribute('aria-modal') !== 'true') e.setAttribute('data-sf-ui-beside', m); }), dialog.mark);
  await button.first().click({ timeout });
  await handle.waitForElementState('hidden', { timeout });
  const behind = async () => { const d = await dialog.newer(); return d && !(await d.and(page.locator(`[data-sf-ui-beside="${dialog.mark}"]`)).count()) ? d : null; };
  let next;
  for (const end = Date.now() + 1_000; (next = await behind()) && Date.now() < end;) await page.waitForTimeout(100); // a layer of its own may fade a moment longer
  return next ? { behind: await nameOf(next) } : undefined;
}

module.exports = { find, open, close, read, nameOf, CLOSE_ERROR };
