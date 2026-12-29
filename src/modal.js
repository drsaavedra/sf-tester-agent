'use strict';

// Modals render at page level, outside the component that opened them (LightningModal goes into
// lightning-overlay-container), so always search from the page. `find` prefers an aria-modal dialog, then a
// dialog the page did not hide, then the newest visible one.

const { requireEnglish } = require('./session');
const { floored } = require('./wait');
const { cut, DIALOG_MAX } = require('./act');
const { SfUiError } = require('./errors');

// A true modal (aria-modal) while one shows: an open utility panel or docked composer is a dialog too, and may sit
// after it in the page.
// One deadline for both waits; 0 is one short look (Playwright reads a 0 timeout as none, so it would wait for ever).
async function find(s, { timeout = 30_000, body = false } = {}) {
  const until = Date.now() + timeout;
  const left = () => floored(until);
  // LightningAlert and LightningConfirm are role alertdialog (F-fixtures-4). includeHidden: a stacked panel on an Aura
  // template page sets aria-hidden on div.viewport, which holds the drawn dialogs too (F-fixtures-26).
  const role = (includeHidden = true) => s.page.getByRole('dialog', { includeHidden }).or(s.page.getByRole('alertdialog', { includeHidden }));
  const any = role().locator('visible=true');
  await any.last().waitFor({ state: 'visible', timeout: left() });
  // A shown dialog before one the page hid when a newer one opened over it: DOM order is not stacking order (R7).
  // A shown non-modal dialog beside a hidden aria-modal one is a utility panel and loses (D8, F-fixtures-26); one that
  // takes the mouse over it (the Quick Text panel, a duplicate alert over a New form, measured) is the newest layer.
  const modal = (hidden) => s.page.locator('[aria-modal="true"]').and(role(hidden)).locator('visible=true');
  let dialog;
  const shown = role(false).locator('visible=true');
  for (const l of [modal(false), shown, modal(true), shown]) {
    if (!(await l.count())) continue;
    if (l === shown && (await modal(true).count()) && !(await l.last().evaluate(over, await modal(true).last().elementHandle({ timeout: left() }), { timeout: left() }))) continue;
    dialog = l.last();
    break;
  }
  // Held by a mark on it: a locator of shown dialogs loses it when the page hides it a moment later (R9), and its place
  // among them shifts when an earlier one closes before the click.
  const held = await (dialog || any.last()).evaluate((e, m) => { if (!e.hasAttribute('data-sf-ui-dialog')) e.setAttribute('data-sf-ui-dialog', m); return e.getAttribute('data-sf-ui-dialog'); }, `d${Date.now()}${Math.random().toString(36).slice(2)}`, { timeout: left() });
  dialog = s.page.locator(`[data-sf-ui-dialog="${held}"]`);
  // body, for a caller that reads the dialog at once: its frame and footer (Submit, Next) show before its body, so wait
  // for the body to hold text or a field and no empty group, returning it either way. Steps inside wait on their own.
  while (body && !(await dialog.evaluate(drawn, null, { timeout: left() }).catch((e) => { if (/has been closed/.test(e.message)) throw e; return false; })) && Date.now() < until) {
    await new Promise((ok) => { setTimeout(ok, 100); });
  }
  // Marks the dialog so act.resolve reaches inside it and read gives its text: its accessibility snapshot is empty.
  const by = await dialog.evaluate(hider, null, { timeout: left() });
  if (by) dialog.hiddenBy = by;
  // One dialog can replace or cover another while a step looks in it: act.js then asks for the newest again.
  dialog.newest = () => open(s, { timeout: 0 });
  return dialog;
}

// In the page: true when the middle of d lies in the box of form and, through shadow roots, takes the mouse there.
function over(d, form) {
  const [r, f] = [d.getBoundingClientRect(), form.getBoundingClientRect()];
  const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
  if (x < f.left || x > f.right || y < f.top || y > f.bottom) return false;
  let at = document.elementFromPoint(x, y);
  for (let in_; at?.shadowRoot && (in_ = at.shadowRoot.elementFromPoint(x, y)) && in_ !== at;) at = in_;
  // The composed parent, as in hider.
  const tree = document.createTreeWalker(document);
  const up = (n) => { tree.currentNode = n; return n.assignedSlot || tree.parentNode() || (n.nodeType === 11 ? n.host : null); };
  for (let n = at; n; n = up(n)) if (n === d) return true;
  return false;
}

// In the page: the nearest ancestor, across shadow roots, that hides d from assistive tech, as an opening tag.
function hider(d) {
  // The composed parent, as in layer.js: parentElement jumps from an Aura component.
  const tree = document.createTreeWalker(document);
  const up = (n) => { tree.currentNode = n; return n.assignedSlot || tree.parentNode() || (n.nodeType === 11 ? n.host : null); };
  for (let e = d; e; e = up(e)) {
    if (e.nodeType === 1 && e.getAttribute('aria-hidden') === 'true') return `<${e.tagName.toLowerCase()}${e.className ? ` class="${String(e.className).slice(0, 60)}"` : ''}>`;
  }
  return null;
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

// What a user calls a dialog: its label, else its heading, else the start of its text.
const nameOf = (dialog) => dialog.evaluate((d) => (d.getAttribute('aria-label')
  || (d.getAttribute('aria-labelledby') || '').split(' ').map((id) => d.getRootNode().getElementById?.(id)?.textContent.trim()).filter(Boolean).join(' ')
  || d.querySelector('h1, h2')?.textContent.trim() || d.innerText).replace(/\s+/g, ' ').trim().slice(0, 80), null, { timeout: 1_000 }).catch(() => '').then((n) => n || 'a dialog with no name');

// Closes the dialog and answers behind, the name of one still showing: a page can stack several (ten file previews, measured).
async function close(dialog, { timeout = 30_000 } = {}) {
  const page = dialog.page();
  await requireEnglish({ page });
  const handle = await dialog.elementHandle();
  const buttons = (name) => dialog.getByRole('button', { name, includeHidden: Boolean(dialog.hiddenBy) }).locator('visible=true');
  let button = buttons(/^(Close|Cancel and close|Cancel|Close error dialog)$/);
  await button.or(buttons(/^OK$/)).first().waitFor({ timeout: Math.min(timeout, 5_000) }).catch((e) => { if (e.name !== 'TimeoutError') throw e; });
  if (!(await button.count())) {
    // A notice (LightningAlert, an Aura showNotice) has one button, OK, which only closes it.
    const all = await buttons(/(?:)/).evaluateAll((els) => els.map((e) => (e.getAttribute('aria-label') || e.innerText || e.title).trim()));
    if (all.join('|') !== 'OK') {
      throw new SfUiError('ACTION_NOT_AVAILABLE', `the dialog shows no Close or Cancel button${all.length ? ': press one of its buttons with sf_click inModal' : ' and no other; a page that stacks dialogs can leave such an empty one: open the page again'}`, { dialog: await nameOf(dialog), buttons: all });
    }
    button = buttons(/^OK$/);
  }
  await button.first().click({ timeout });
  await handle.waitForElementState('hidden', { timeout });
  let next;
  for (const end = Date.now() + 1_000; (next = await open({ page }, { timeout: 0 })) && Date.now() < end;) await page.waitForTimeout(100); // its own frame may fade a moment longer
  return next ? { behind: await nameOf(next) } : undefined;
}

module.exports = { find, open, close, read };
