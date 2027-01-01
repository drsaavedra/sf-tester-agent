'use strict';

// Modals render at page level, outside the component that opened them (LightningModal goes into
// lightning-overlay-container), so always search from the page. `find` picks the dialog a user works in now, by the
// order that `newest` gives.

const { requireEnglish } = require('./session');
const { floored } = require('./wait');
const { cut, DIALOG_MAX, lost } = require('./act');
const { composed } = require('./composed');
const { SfUiError } = require('./errors');

// One compound selector, not a list or an or(): Playwright sorts the matches of those by parentElement, which jumps from
// an Aura component (composed.js), and loses a dialog in one.
const DIALOG = ':not(:not([role=dialog]):not([role=alertdialog]):not(dialog))';

// One deadline for both waits; 0 is one short look (Playwright reads a 0 timeout as none, so it would wait for ever).
// inModal: the call gave that argument, so its miss can say to leave it out.
async function find(s, { timeout = 30_000, body = false, inModal = false } = {}) {
  const until = Date.now() + timeout;
  // LightningAlert and LightningConfirm are role alertdialog (F-fixtures-4). By attribute, not getByRole: a stacked panel
  // on an Aura template page sets aria-hidden on div.viewport, which holds the drawn dialogs too (F-fixtures-26).
  const any = s.page.locator(DIALOG).locator('visible=true');
  let ready; // the mark of the dialog whose body has drawn
  for (;;) {
    await any.last().waitFor({ state: 'visible', timeout: floored(until) }).catch((e) => {
      if (e.name !== 'TimeoutError') throw e;
      throw new SfUiError('NO_DIALOG', `no dialog is open${timeout ? `, and none opened within ${timeout / 1000} s` : ''}: open it first${inModal ? ', or look on the page without inModal' : ''}`, { url: s.page.url() });
    });
    const now = await any.evaluateAll(newest, `d${Date.now()}${Math.random().toString(36).slice(2)}`).catch((e) => { if (!lost(e)) throw e; }); // a navigation took it
    if (!now) { // closed since the wait, or cut by a navigation: a look with no time left gets 1 s more to tell
      if (Date.now() < until + 1_000) continue;
      throw Object.assign(new Error(`a dialog shows, but it could not be read within ${timeout / 1000} s`), { name: 'TimeoutError' });
    }
    // Held by a mark on it: a locator of shown dialogs loses it when the page hides it a moment later (R9), and its place
    // among them shifts when an earlier one closes before the click.
    const dialog = s.page.locator(`[data-sf-ui-dialog="${now.mark}"]`);
    // body, for a caller that reads the dialog at once: its frame and footer (Submit, Next) show before its body, so wait
    // for the body to hold text or a field and no empty group, returning it either way. Steps inside wait on their own.
    // The newest is picked again on each pass, and once more after its body drew: another can replace it, or the page hide it.
    if (body && ready !== now.mark && Date.now() < until) {
      if (await dialog.evaluate(drawn, null, { timeout: 250 }).catch((e) => { if (e.name !== 'TimeoutError' && !lost(e)) throw e; })) ready = now.mark;
      else await new Promise((ok) => { setTimeout(ok, 100); });
      continue;
    }
    // Marks the dialog so act.resolve reaches inside it and read gives its text: its accessibility snapshot is empty.
    if (now.hiddenBy) dialog.hiddenBy = now.hiddenBy;
    // One dialog can replace or cover another while a step looks in it: act.js then asks for the newer one.
    dialog.mark = now.mark;
    dialog.over = now.over;
    dialog.newer = () => open(s, { timeout: 0 }).then((d) => (d && d.mark !== now.mark ? d : null));
    return dialog;
  }
}

// In the page: marks the dialog a user works in now and answers its mark, whether a true modal shows (over) and, when an ancestor hides it from assistive
// tech, that ancestor as an opening tag. A true modal (aria-modal) while one shows: an open utility panel or docked
// composer is a dialog too, and may sit after it in the page. DOM order is not stacking order: a modal the page hid when
// a newer one opened over it loses to that one (R7), and to a panel painted over it (the Quick Text panel, a duplicate
// alert over a New form, measured), but not to a utility panel beside it (D8, F-fixtures-26). A native modal goes before all that is outside it.
const newest = composed((els, mark) => {
  // The middle of d lies in the box of form and, through shadow roots, takes the mouse there.
  const over = (d, form) => {
    const [r, f] = [d.getBoundingClientRect(), form.getBoundingClientRect()];
    const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
    if (x < f.left || x > f.right || y < f.top || y > f.bottom) return false;
    return chain(hitAt(x, y)).includes(d);
  };
  // Page order through shadow roots: the selector gives the matches one root at a time.
  const order = (a, b) => {
    const [x, y] = [chain(a).reverse(), chain(b).reverse()];
    const i = x.findIndex((n, k) => n !== y[k]);
    if (i < 0) return -1; // a holds b
    for (tree.currentNode = x[i]; tree.nextSibling();) if (tree.currentNode === y[i]) return -1;
    return 1;
  };
  const native = topModal();
  const inside = els.filter((d) => native && chain(d).includes(native));
  const all = (inside.length ? inside : els).sort(order).map((d) => ({ d, modal: d.getAttribute('aria-modal') === 'true', by: hiderOf(d) }));
  const form = all.findLast((x) => x.modal);
  const top = all.findLast((x) => x.modal && !x.by) || all.findLast((x) => !x.by && (!form || over(x.d, form.d))) || form || all.at(-1);
  if (!top) return null;
  if (!top.d.hasAttribute('data-sf-ui-dialog')) top.d.setAttribute('data-sf-ui-dialog', mark);
  return { mark: top.d.getAttribute('data-sf-ui-dialog'), over: Boolean(form) || top.d.matches(':modal'), hiddenBy: top.by && tagOf(top.by) };
});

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
  return find(s, { timeout, body }).catch((e) => { if (e.code !== 'NO_DIALOG') throw e; return null; });
}

// The dialog a user works in now, as it stands to el (a handle). covers: it is a true modal and el is on the page itself, not in it; one that holds the dialog,
// as a component with its own in its template does, is not covered, but body is, since it holds every dialog. hiddenBy: that of a dialog that el holds.
async function standing(page, el) {
  if (await el.ownerFrame() !== page.mainFrame()) return {};
  const dialog = await open({ page }, { timeout: 0 });
  const at = await dialog?.evaluate(composed((d, el) => { const holds = chain(d).includes(el); return { holds, covers: !chain(el).includes(d) && (el === document.body || !holds) }; }), el, { timeout: 1_000 })
    .catch((e) => { if (e.name !== 'TimeoutError' && !lost(e)) throw e; }); // it closed
  return { covers: !!at?.covers && dialog.over, hiddenBy: at?.holds ? dialog.hiddenBy : undefined };
}

// The dialog's name (composed.js labelOf), or NO_NAME, as for one that went.
const NO_NAME = 'a dialog with no name';
const nameOf = (dialog) => dialog.evaluate(composed((d) => labelOf(d)), null, { timeout: 1_000 })
  .catch((e) => { if (e.name !== 'TimeoutError' && !lost(e)) throw e; }).then((n) => n || NO_NAME);

// The button that closes an error popover of Salesforce's own; form.js closes a save's with it too.
const CLOSE_ERROR = 'Close error dialog';

// In the page: the dialog that takes the mouse in the page's middle, whatever its attributes; a panel beside it does not.
const inMiddle = composed(() => chain(hitAt(innerWidth / 2, innerHeight / 2)).find((n) => n.nodeType === 1 && n.matches('[role=dialog], [role=alertdialog]')));

// Closes the dialog and answers behind, the name of one that still covers the page: a page can stack several (ten file
// previews, measured).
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
  await button.first().click({ timeout });
  // A page that navigates as it closes takes the dialog with it.
  await handle.waitForElementState('hidden', { timeout }).catch((e) => { if (!lost(e) && !/not attached/i.test(e.message)) throw e; });
  const behind = () => page.evaluateHandle(inMiddle).then((h) => h.asElement(), (e) => { if (!lost(e)) throw e; });
  let next;
  for (const end = Date.now() + 1_000; (next = await behind()) && Date.now() < end;) await page.waitForTimeout(100); // a layer of its own may fade a moment longer
  return next ? { behind: await nameOf(next) } : undefined;
}

module.exports = { find, open, standing, close, read, nameOf, NO_NAME, CLOSE_ERROR };
