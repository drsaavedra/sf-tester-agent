'use strict';

// Act by role and accessible name inside a scope (component host, modal, page), optionally inside the one
// table row containing some text. A miss or a tie throws with what was there, so the agent can re-aim.
// ponytail: rows are ARIA rows (tables, grids); a list of cards with no row role is scoped by component instead.
const { SfUiError, coverOf, lost, AT } = require('./errors');
const { composed } = require('./composed');
const { within: inTime } = require('./wait');
const windows = require('./window');
const semantics = require('./semantics');

// A page is read from its one main landmark (the app shell's header and nav otherwise fill the snapshot first);
// an open modal hides main, so the body then shows the modal. ponytail: menus or toasts outside main are left out.
async function mainOf(page) {
  const main = page.getByRole('main');
  const n = await main.count();
  // A flow's own page has a main inside the main.
  return n === 1 || (n > 1 && await main.evaluateAll((els) => els.every((el) => els[0].contains(el)))) ? main.first() : page.locator('body');
}
// A cut snapshot says so: on a large page the target often sits past the cut.
const cut = (text, max) => (text.length > max ? `${text.slice(0, max)}\n[cut at ${max} of ${text.length} characters]` : text);
// The limit of modal.read and of a save conflict: one of Salesforce's own dialogs has no component to scope to past a cut.
const DIALOG_MAX = 20_000;
// A snapshot as a tester reads it: one space a level, not Playwright's two, so more of the page comes before the cut.
// A password box's value comes as SECRET, as its dots show a user: it holds something. '' stays ''.
const ariaOf = async (loc, opts) => (await loc.locator('sf-ui-masked=on').ariaSnapshot(opts)).replace(/^(?: {2})+/gm, (s) => ' '.repeat(s.length / 2));
const SECRET = '••••';
// The element itself, once Playwright's own reads of its document give SECRET. contentScript: the engine changes the value
// getter in Playwright's isolated world only, so the page and its scripts still read the real one.
const MASK = `({ queryAll(root) {
  const own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  if (!own.get.masks) {
    const get = function () { const v = own.get.call(this); return v && this.type === 'password' ? '${SECRET}' : v; };
    get.masks = true;
    Object.defineProperty(HTMLInputElement.prototype, 'value', { ...own, get });
  }
  return [root];
} })`;
// The page-side reader, loaded on first use. ponytail: lazy, layer.js requires this file.
const layerRead = () => require('./layer').read;
const setPicklist = (...a) => require('./form').setPicklist(...a); // form requires act, so loaded on first use
// Text the aria snapshot lists that another layer paints over, one line each, after the cut. A failure or a pass past
// 2 s adds a line saying the check did not run, so no covered line never reads as nothing covered.
async function marked(loc, text) {
  if (!text) return text; // no snapshot was read, so there is nothing a covered line could qualify
  // evaluate's own timeout bounds only finding loc, so the 2 s is a race; a pass that loses settles unobserved.
  // Only the page read is caught: a bug in reading its answer below surfaces, not as a page condition.
  let read;
  try {
    const pass = loc.evaluate(layerRead(), { covered: true });
    pass.catch(() => {});
    read = await Promise.race([pass, new Promise((_, no) => { setTimeout(no, 2_000, new Error('ran past 2 s')).unref(); })]);
  } catch (e) {
    return `${text}\n- covered check not run: ${String(e?.message || e).split('\n')[0].slice(0, 200)}`;
  }
  const { covered, stopped } = read;
  const lines = covered.slice(0, 10).map((c) => `- covered: "${c.text}" under ${c.top.tag}${c.top.label ? ` ${c.top.label}` : ''}`);
  if (covered.length > 10) lines.push(`- and ${covered.length - 10} more covered`);
  if (stopped) lines.push('- covered check stopped at 100 texts');
  return lines.length ? `${text}\n${lines.join('\n')}` : text;
}
const snapshot = async (loc, max = 3000) => {
  const at = loc.ariaSnapshot ? loc : await mainOf(loc);
  return marked(at, cut(await ariaOf(at, { timeout: 5_000 }).catch(() => ''), max));
};

// On a miss, what the asked words do match (all of them together, then the longest word first, five at most) and the custom components each sits
// in, so a wrong name or a cut snapshot still leads to the right name and lwcApiName.
let marks = 0;

async function near(asked, find) {
  // The whole of what was asked goes first: a name that holds it ("Step Three - Not Started") is the best match.
  const whole = `${asked ?? ''}`.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('\\s+');
  const words = [...new Set([whole.includes('\\s+') ? whole : '', ...`${asked ?? ''}`.toLowerCase().split(/\W+/).filter((w) => w.length > 2).sort((a, b) => b.length - a.length)])].filter(Boolean);
  const out = [];
  const call = `n${(marks += 1)}:`;
  const end = Date.now() + 3_000; // the whole search, however many stale matches it skips (one element's two 1 s reads may overrun it by up to about 2 s)
  try {
    for (const w of words) {
      for (const el of await find(new RegExp(w, 'i')).all()) {
        if (out.length >= 5 || Date.now() >= end) return out;
        // A match gone since the list (a re-render) is skipped in 1 s; the mark reads the name from the same node,
        // and a node this call already marked (another asked word matched it) is skipped.
        const id = `${call}${out.length}`;
        const read = await el.evaluate((n, [c, m]) => {
          if (n.getAttribute('data-sf-ui-near')?.startsWith(c)) return null;
          n.setAttribute('data-sf-ui-near', m);
          const tags = [];
          for (let r = n.getRootNode(); r.host && tags.length < 3; r = r.host.getRootNode()) if (!r.host.localName.startsWith('lightning-')) tags.push(r.host.localName);
          const label = n.getAttribute('aria-label') || n.getAttribute('title') || n.innerText || n.textContent || '';
          return { tags, label: label.replace(/\s+/g, ' ').trim().slice(0, 120) };
        }, [call, id], { timeout: 1_000 }).catch(() => null);
        if (!read) continue;
        // The snapshot leaves out an aria-hidden area (the page behind a modal), so its name is then the node's label.
        const name = (await ariaOf(el.page().locator(`[data-sf-ui-near="${id}"]`), { timeout: 1_000 }).catch(() => '')).split('\n')[0].replace(/^- /, '').slice(0, 120);
        out.push({ name: name || read.label, hosts: read.tags });
      }
    }
  } catch (e) {
    if (!lost(e)) throw e;
  }
  return out;
}

// The rows where the text is a whole cell or cells side by side ("Todo 60"), or a line of a cell (a hidden "Edit Name"
// is its own line): "BK-1" is not BK-10. part: rows that only hold it, their texts as drawn in `held`. No wait; a page
// error is thrown, not "no row".
async function rowsOf(scope, row, { byRole = (at, r) => at.getByRole(r), part = false } = {}) {
  const m = `${(marks += 1)}`;
  const want = row.replace(/\s+/g, ' ').trim();
  const held = await byRole(scope, 'row').evaluateAll(composed((els, [t, k, any]) => {
    const flat = (x) => (x || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const linesOf = (x) => (x || '').split(/[\t\n]/).map(flat).filter(Boolean);
    const isWhole = (lines) => lines.some((_, i) => { let run = ''; return lines.slice(i).some((l) => (run += run ? ` ${l}` : l) === t); });
    const holds = (n) => textOf(n).replace(/\s/g, '').toLowerCase().includes(t.replace(/\s/g, ''));
    return els.flatMap((e) => {
      const cells = [...e.children].filter((c) => c.matches('td, th, [role=cell], [role=gridcell], [role=rowheader], [role=columnheader]'));
      const parts = cells.length ? cells : [e];
      if (!flat(e.innerText).includes(t) && !holds(e)) return [];
      // A cell that innerText reads as empty draws in a shadow root; one that holds both is read each way.
      const light = parts.map((c) => linesOf(c.innerText));
      const texts = parts.map((c) => textOf(c, true));
      const drawn = texts.map(linesOf);
      const lines = light.flatMap((l, i) => (l.length ? l : drawn[i]));
      const read = lines.join(' ').includes(t);
      if (any ? read : isWhole(lines) || drawn.some((l, i) => !light[i].join(' ').includes(t) && isWhole(l))) e.setAttribute('data-sf-ui-row', k);
      else if (!any) e.setAttribute('data-sf-ui-more', k); // on the row, so a cell drawn anew does not lose it
      return [texts.join(' ')];
    });
  }), [want.toLowerCase(), m, part])
    .catch((e) => { if (!lost(e)) throw e; return []; });
  const rows = byRole(scope, 'row');
  const marked = scope.locator(`[data-sf-ui-row="${m}"]`);
  if (part) return Object.assign(rows.filter({ hasText: row }).or(marked), { held });
  // A row drawn anew after the marks is still found, by an element that is the text.
  const page = typeof scope.page === 'function' ? scope.page() : scope; // a `has` locator is matched inside the row
  const text = new RegExp(`^\\s*${want.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/ /g, '\\s+')}\\s*$`, 'i');
  return rows.filter({ has: page.getByText(text) }).and(scope.locator(`:not([data-sf-ui-more="${m}"])`)).or(marked);
}

// getByRole that, with includeHidden, also reaches an aria-hidden area, whose hidden text joins a name: a required box
// is "*Aura Name" there (R4), so a leading "*" is forgiven. ponytail: a header's hidden sort label is not, nor
// "* Name" or "Name*", which no record form showed (D6: Aura template, Account and Contact New all join the star).
const rolesOf = (includeHidden) => (at, r, opts) => {
  if (!includeHidden) return at.getByRole(r, opts);
  const hidden = (o) => at.getByRole(r, { ...o, includeHidden }).locator('visible=true');
  const all = at.getByRole(r, opts).or(hidden(opts));
  return typeof opts?.name === 'string' && opts.name ? all.or(hidden({ ...opts, name: `*${opts.name}` })) : all;
};

// The one element with that role and name (or, for an element with no role, that exact text), in the row and the
// cell under the column header when named. includeHidden also reaches what an open modal hides, if it renders; it is
// the default in a dialog modal.find marked hiddenBy (an Aura template page hides its own dialogs, F-fixtures-26).
async function resolve(scope, aim) {
  // Finding presses nothing, so a look that missed, or whose element went between two reads of it, is made again until the
  // time is up, in the newer dialog once one replaced or covers this one. The scope keeps that one as now, for later steps.
  for (const end = Date.now() + aim.timeout; ;) {
    const at = scope.now || scope;
    const left = Math.max(1, end - Date.now());
    const found = await resolveIn(at, { ...aim, timeout: at.newer ? Math.min(left, 250) : left }).catch((e) => { if (e.name !== 'TimeoutError') throw e; return { miss: () => { throw e; } }; });
    if (!found.miss) return found;
    const next = await at.newer?.();
    if (next) scope.now = next;
    else if (Date.now() >= end) return found.miss();
  }
}

const READ = { timeout: 1_000 }; // a read of an element just found: one gone since then ends the look, not the call

// What a miss in a list must say when its status line ("50+ items") counts more rows than the page drew: a list view or a
// related list draws the rest as the user scrolls. With no row drawn it is no list of rows: a board's line counts cards.
async function undrawn(scope, byRole) {
  const lines = (await scope.getByRole('status').allInnerTexts().catch(() => [])).map(require('./list').counts).filter((c) => c.items !== null);
  const drew = await byRole(scope, 'row').filter({ hasNot: (scope.page?.() || scope).getByRole('columnheader') }).count();
  const { items, more } = lines.length === 1 ? lines[0] : {};
  return drew && (more || items > drew) ? `; the page drew ${drew} of ${items}${more ? '+' : ''} rows: sf_hover the last one to draw more` : '';
}

// One look: the element, or miss, which throws what was there. Two or more, or an nth past those there, is no wait.
async function resolveIn(scope, { name, role, others = [], text, row, partRow = false, column, nth, timeout, includeHidden = Boolean(scope.hiddenBy) }) {
  // In a row, a role alone is that row's one such element: a list view names its checkbox by position ("Select Item 2").
  if (name == null && text == null && !row) throw new SfUiError('BAD_ARGS', 'give a name ("" for an unnamed icon button), a text, or a row for a role alone');
  const byRole = rolesOf(includeHidden);
  let within = scope;
  if (row) {
    let rows;
    let count = 0;
    for (const end = Date.now() + timeout; ; await new Promise((r) => setTimeout(r, 100))) {
      rows = await rowsOf(scope, row, { byRole, part: partRow });
      if ((count = await rows.count()) || Date.now() >= end) break;
    }
    const miss = async () => {
      const held = count ? rows : await rowsOf(scope, row, { byRole, part: true });
      const texts = (count ? await held.allInnerTexts() : held.held).slice(0, count || 10).map((r) => r.replace(/\s+/g, ' ').trim().slice(0, 120));
      const of = await byRole(scope, 'row').count(); // 0 of 0 is no table yet, 0 of 40 a wrong text
      throw new SfUiError(count ? 'AMBIGUOUS_ROW' : 'ROW_NOT_FOUND', `${count} of ${of} rows contain "${row}"${texts.length && !count ? ` as a whole cell; ${await held.count()} hold it as part of one: give all of its text` : ''}${count || texts.length ? '' : await undrawn(scope, byRole)}`, { row, rows: texts,
        ...(!count && { near: await near(row, (re) => byRole(scope, 'row').filter({ hasText: re })), snapshot: await snapshot(scope) }) });
    };
    if (count > 1) await miss();
    if (!count) return { miss };
    within = rows;
  }
  if (column) {
    // With a row, the header is the one in that row's own table: two tables on a page can share a column label.
    let headers = scope;
    if (row) {
      const m = `${(marks += 1)}`;
      const table = await within.evaluate((el, k) => {
        const t = el.closest('table,[role=grid],[role=treegrid],[role=table]');
        t?.setAttribute('data-sf-ui-table', k);
        return !!t;
      }, m, READ);
      if (table) headers = scope.locator(`[data-sf-ui-table="${m}"]`);
    }
    const header = await resolveIn(headers, { name: column, role: 'columnheader', timeout, includeHidden });
    if (header.miss) return header;
    const at = await header.evaluate((th) => [...th.parentElement.children].indexOf(th) + 1, null, READ);
    within = (row ? within : byRole(scope, 'row')).locator(`:scope > :nth-child(${at})`);
  }
  // Under a column, the scoped cell can be the target itself (role cell, gridcell, rowheader), not only what it holds.
  const named = (r) => { const held = byRole(within, r, { name, exact: true }); return column ? held.or(within.and(byRole(scope, r, { name, exact: true }))) : held; };
  // others: roles taken when nothing has the first one. A box that already shows ends the wait.
  if (others.length) {
    const has = (r) => named(r).count();
    for (const end = Date.now() + timeout; !(await has(role)); await new Promise((r) => setTimeout(r, 100))) {
      const other = []; for (const r of others) if (await has(r)) other.push(r);
      if (other.length) role = other[0];
      if (other.length || Date.now() >= end) { timeout = 1; break; }
    }
  }
  let all = text ? within.getByText(text, { exact: true }).locator('visible=true') : named(role);
  await all.first().waitFor({ timeout }).catch((e) => { if (e.name !== 'TimeoutError') throw e; });
  let count = await all.count();
  if (text && !count) {
    // A label that holds a hidden child (a CSS hover card) has the child's text in its own: match the text it shows.
    const m = `${(marks += 1)}`;
    count = await within.getByText(text).locator('visible=true').evaluateAll((els, [t, k]) => els.filter((e) => e.innerText.replace(/\s+/g, ' ').trim() === t && !e.setAttribute('data-sf-ui-text', k)).length, [`${text}`.replace(/\s+/g, ' ').trim(), m]);
    if (count) all = within.locator(`[data-sf-ui-text="${m}"]`);
  }
  const miss = async () => {
    const what = text ? `elements with text "${text}"` : `${[role, ...(count ? [] : others)].join('s, ')}s${name == null ? '' : ` named "${name}"`}`;
    const where = `${row ? ` in the row with "${row}"` : ''}${column ? ` under "${column}"` : ''}`;
    const like = !count && (await near(text ?? name, (re) => (text ? within.getByText(re).locator('visible=true') : others.reduce((l, r) => l.or(byRole(within, r, { name: re })), byRole(within, role, { name: re })))));
    // A column with no row is one cell per row, which ariaSnapshot refuses, so the snapshot is then the scope's.
    // An nth past the matches is not there: NOT_FOUND, even when some match.
    throw new SfUiError(count && !nth ? 'AMBIGUOUS' : 'NOT_FOUND', `${count} ${what}${where}${count && nth ? `, so no number ${nth}` : ''}${!count && !row && (role === 'link' || text != null) ? await undrawn(scope, byRole) : ''}`, { role, name: name instanceof RegExp ? String(name) : name, text, row, column, nth, count, ...(like && { near: like }), snapshot: await snapshot(row ? within : scope) });
  };
  if (!count) return { miss };
  if (nth ? count < nth : count > 1) await miss();
  // nth (1-based, page order) picks one of several same-named elements that no table row tells apart.
  const target = nth ? all.nth(nth - 1) : all;
  // Visually hidden text (an icon's alternative text) stands for its composed parent, and a hidden input (an SLDS radio
  // or checkbox) for its label: each shows and takes clicks. xpath cannot cross a shadow root, so mark and find by CSS.
  const mark = `${(marks += 1)}`;
  const hidden = await target.evaluate((el, [m, byText]) => {
    if (el.getBoundingClientRect().width > 1) return false;
    const shown = byText ? el.parentElement || el.getRootNode().host : [...(el.labels || [])].find((l) => l.getBoundingClientRect().width > 1);
    shown?.setAttribute('data-sf-ui-for', m);
    return !!shown;
  }, [mark, !!text], READ);
  if (!hidden) return target;
  return inFrameOf(target, `[data-sf-ui-for="${mark}"]`);
}

// Found in the target's own frame: page.locator searches only the main one, so a mark in an iframe matched nothing.
async function inFrameOf(target, css) {
  const handle = await target.elementHandle(READ);
  const frame = await handle.ownerFrame();
  await handle.dispose();
  return frame.locator(css);
}

// Every document gets a force:showToast listener before Aura loads, sending each toast to a list in Node, so a reload
// cannot drop one. Arming clears it: each action and page open (server.js ARMS), and again here once a target is found.
const lists = new WeakMap(); // context -> its session's toasts
let engine; // MASK, registered once a process; a register that failed is tried again
// The one way to a session's context: one under way while the engine registers never knows it, and no snapshot reads its pages.
async function newContext(browser, options) {
  await (engine ??= require('playwright-core').selectors.register('sf-ui-masked', { content: MASK }, { contentScript: true }).catch((e) => { engine = undefined; throw e; }));
  return browser.newContext(options);
}
async function recordToasts(context) {
  lists.set(context, []);
  seen.set(context, { texts: new Map(), size: 0 });
  await context.exposeFunction('__sfUiToast', (t) => { remember(context, [t.title, t.message].filter(Boolean).join('\n')); return lists.get(context).push(t); });
  await context.addInitScript(() => {
    // A record page moves focus to body once after it draws, closing any popup opened before: nav.openRecord waits for it.
    window.addEventListener('focusin', (e) => { if (e.composedPath()[0] === document.body) window.__sfUiPageFocus = Date.now(); }, true);
    // A press can switch a password box to show its text, so each one is marked first: fill still keeps its value to itself.
    const roots = (n) => [n, ...[...n.querySelectorAll('*')].flatMap((e) => (e.shadowRoot ? roots(e.shadowRoot) : []))];
    const mark = () => { for (const r of roots(document)) for (const e of r.querySelectorAll('input[type=password]')) e.setAttribute('data-sf-ui-password', ''); };
    for (const type of ['pointerdown', 'keydown', 'input']) window.addEventListener(type, mark, true);
    // What was typed in a box, by fill or by keys, is kept on it: it proves no save while it is open (typedIn). A value that the page
    // sets counts as typed only when the page fires input for it too. Never what a password box holds.
    window.addEventListener('input', (e) => { const [box] = e.composedPath(); if (box?.matches?.('input:not([type=password], [data-sf-ui-password]), textarea')) box.sfUiTyped = box.value; }, true);
    const pending = new Set(); // LWC toasts no force:showToast has answered yet
    window.addEventListener('force:showToast', (e) => {
      const d = (e.getParams && e.getParams()) || (e.detail && (e.detail.data || e.detail)) || {};
      for (const p of pending) if (!p.label || p.label === d.title) { pending.delete(p); break; }
      const data = d.messageTemplateData || [];
      // A missing entry or label fills as nothing, as the page shows it (the favorites star's "{1}" has neither).
      const fill = (t) => (t || '').replace(/\{(\d+)\}/g, (_, i) => { const v = data[i]; return v == null ? '' : typeof v === 'object' ? (v.label ?? '') : v; }).trim();
      window.__sfUiToast({ type: d.type, title: d.title, message: d.messageTemplate ? fill(d.messageTemplate) : d.message });
    }, true);
    // An LWC toast with messageData, or one from lightning/toast, fires no force:showToast here, so the toast Lightning
    // renders for it is read off the page, for up to 5 s: Aura's .forceToastMessage, or a lightning-toast in its container.
    window.addEventListener('lightning__showtoast', (e) => {
      // The container sits in lightning-overlay-container's shadow in Lightning Experience.
      const inside = (hosts, sel) => [...hosts].flatMap((h) => [...(h.shadowRoot?.querySelectorAll(sel) || [])]);
      const shown = () => [...document.querySelectorAll('.forceToastMessage'),
        ...inside(inside(document.querySelectorAll('lightning-overlay-container'), 'lightning-toast-container'), 'lightning-toast')];
      const text = (el) => (el ? el.textContent : '').replace(/\s+/g, ' ').trim();
      const read = (el) => {
        if (el.localName !== 'lightning-toast') return { type: el.dataset.key, title: text(el.querySelector('.toastTitle')), message: text(el.querySelector('.toastMessage')) };
        const r = el.shadowRoot || el;
        const type = (r.querySelector('.slds-notify_toast')?.className.match(/slds-theme_(\w+)/) || [])[1];
        return { type, title: text(r.querySelector('.slds-notify__content h2')), message: text(r.querySelector('slot[name="message"]')) };
      };
      const p = { label: e.detail && e.detail.label, before: new Set(shown()), end: Date.now() + 5_000 };
      pending.add(p);
      const look = () => {
        if (!pending.has(p)) return;
        const el = shown().find((x) => !p.before.has(x) && (!p.label || read(x).title === p.label));
        if (!el) return Date.now() < p.end ? setTimeout(look, 100) : pending.delete(p);
        pending.delete(p);
        window.__sfUiToast(read(el));
      };
      setTimeout(look, 100);
    }, true);
  });
  return lists.get(context);
}
// What a session has read: each page's text just before an action or a page open, what its waits saw, and its toasts. A password is in none of them, nor what a box open to edits holds just as it was typed.
const SEEN_MAX = 2_000_000; // characters; the text read longest ago is dropped first
const seen = new WeakMap(); // context -> { texts: text -> when it was last read, size, since: the last read of what was dropped last, reading }
function remember(context, ...said) {
  const own = seen.get(context);
  for (const text of own ? said.filter(Boolean) : []) {
    if (!own.texts.delete(text)) own.size += text.length;
    own.texts.set(text, Date.now());
    for (const [old, at] of own.texts) {
      if (own.size <= SEEN_MAX) break;
      own.texts.delete(old);
      own.size -= old.length;
      own.since = at;
    }
  }
}
// The mark of a text that the session has not read, none for one that it has. After a drop only the time since then is known.
// unshown: how many copies the wait itself found in its part and judged not to show; the page's text has them too.
async function neverSeen(page, c, unshown) {
  const own = seen.get(page.context?.());
  await own?.reading;
  const words = saidAs(c);
  if (own && [...own.texts.keys()].some((text) => words.test(text))) return {};
  // The wait read only its part: the page can show the text outside it. A frame that does not answer in time has no body.
  const copies = (text) => text.split(words).length - 1;
  const holds = (await saidIn(page)).map((x) => x.body).filter((text) => text && copies(text));
  if (holds.reduce((n, text) => n + copies(text), 0) > unshown) { remember(page.context?.(), ...holds); return {}; }
  return own?.since ? { neverSeenSince: new Date(own.since).toISOString() } : { neverSeen: true };
}
const texts = new WeakMap(); // page -> what each of its frames said just before the last action (saidIn); a page open drops it
const showed = new WeakMap(); // page -> what its waits saw since the last action or page open: { text, scope, box: in a box, at: the part of the page }
const forgetTexts = (page) => { texts.delete(page); showed.delete(page); };
// Reads the page into what the session has read. A press sent after it need not wait for it: the page answers in turn. A page load
// can overtake it, so a call that opens a page waits, for ms at most.
const readPage = (page, ms) => {
  const said = saidIn(page);
  const own = seen.get(page.context?.());
  const before = own?.reading;
  if (own) own.reading = said.then((frames) => { remember(page.context(), ...frames.map((x) => x.body)); return before; });
  return ms ? inTime(said, ms) : said;
};
const armToasts = async (page) => {
  lists.get(page.context())?.splice(0);
  texts.set(page, readPage(page));
  showed.delete(page);
};
// In the page: the text it draws, as a wait reads it, and what each box holds (boxText) on a line of its own; of the whole of it (body)
// and of each part a call can read alone: the components by their tag, and the dialogs. typed: what the boxes hold just as it was typed.
const shownText = composed((platform) => {
  const { text, at, boxes } = document.body ? drawnOf(document.body) : { text: '', at: [], boxes: [] };
  const held = (a, b, typed) => boxes.slice(a, b).filter((x) => (x[2] === 'typed') === typed).map(([, holds]) => holds.replace(/\s+/g, ' '));
  const lines = (from, to, a, b) => [text.slice(from, to), ...held(a, b, false)].join('\n');
  const said = { body: lines(0), typed: { body: held(0, undefined, true).join('\n') } };
  for (const [n, own] of at) {
    const part = n.matches('dialog, [role=dialog], [role=alertdialog]') ? 'dialog' : n.localName.includes('-') && !new RegExp(platform).test(n.localName) && n.localName;
    if (!part) continue;
    said[part] = `${said[part] ?? ''}\n${lines(...own)}`;
    said.typed[part] = [said.typed[part], ...held(own[2], own[3], true)].join('\n');
  }
  return said;
});
const standard = () => `^${require('./lwc').PLATFORM}-`; // the tags of the components that have no entry of their own
// One entry a frame: { frame, body, dialog, and each component's tag }.
const saidIn = (page) => Promise.all((page.frames?.() ?? []).map(async (frame) => ({ frame, ...await inTime(frame.evaluate(shownText, standard()).catch(() => ({})), 2_000, {}) })));
const saidAs = ({ text, exact }) => wordsOf(text, { whole: exact && 'line' }); // a wait's text, as it is found in the text of a page
// The part of the page that a wait reads: by its kind, since one drawn anew is still that part. None is the whole page, which also
// tells for a part that left with its text.
async function partOf(page, scope) {
  const el = scope === page || scope.mark ? null : await scope.elementHandle({ timeout: 250 }).catch(() => null);
  const kind = scope.mark ? 'dialog' : await el?.evaluate((n) => (n.matches('dialog, [role=dialog], [role=alertdialog]') ? 'dialog' : /^body$|-/.test(n.localName) && n.localName)).catch(() => null);
  const part = kind && !new RegExp(standard()).test(kind) && kind; // a standard component has no entry: the whole page tells
  return { part, frame: part === 'body' && await el.ownerFrame() };
}
// Whether the last action, or what came since, took a copy of the text off the part that the wait reads.
async function wentSince(page, c, scope) {
  if (!texts.has(page) && !showed.has(page)) return false;
  const [words, { part, frame }] = [saidAs(c), await partOf(page, scope)];
  const sights = await Promise.all((showed.get(page) ?? []).filter((x) => words.test(x.text)).map(async (x) => ({ box: x.box, ...await x.at })));
  const copies = (said, typed) => said.filter((x) => !frame || x.frame === frame).map((x) => (typed ? x.typed : x)?.[part || 'body'] ?? '').join('\n').split(words).length - 1;
  const [before, now] = await Promise.all([texts.get(page) ?? [], saidIn(page)]);
  // A copy in a box typed in since is still there, though no longer read. What a wait saw in a box, while it was locked, can be that copy.
  const [drawn, typed] = [copies(now), copies(now, true)];
  return copies(before) > drawn + Math.max(0, typed - copies(before, true))
    || (!drawn && sights.some((x) => (!part || (x.part === part && x.frame === frame)) && !(x.box && typed)));
}
const raised = (page) => [...(lists.get(page.context()) || [])];

// Waits up to timeout for the toasts recorded since the last action or page open, and returns them.
async function toasts(page, { timeout = 5_000 } = {}) {
  const end = Date.now() + timeout;
  while (!raised(page).length && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  return raised(page);
}

// An object's home swaps its address for its list's 0.4 to 1.4 s after it opens, and Lightning drops the page that a press opened
// just before that (4 of 10 measured), so a press waits for the swap: once a visit on a home that is no list, which has none,
// and not on one that the session knows is a custom page.
const HOME_MS = 3_000;
const homes = new WeakMap(); // page -> the home address that did not change
const customHomes = new WeakMap(); // context -> the addresses of those custom pages
const knowCustomHome = (page) => customHomes.set(page.context(), (customHomes.get(page.context()) ?? new Set()).add(page.url()));
async function pastHome(page) {
  const at = page?.url() ?? ''; // a frame's own locator names no page
  if (!/\/lightning\/o\/\w+\/home$/.test(at)) return void (page && homes.delete(page));
  if (homes.get(page) !== at && !customHomes.get(page.context())?.has(at)) await page.waitForURL((u) => u.href !== at, { timeout: HOME_MS, waitUntil: 'commit' }).catch((e) => { if (e.name !== 'TimeoutError') throw e; homes.set(page, at); });
}

const BOX_MS = 3_000; // for a press on the box that Aura draws to show: a tick at 1.5 s is still one
async function click(scope, { name, role = 'button', text, row, partRow, column, nth, download = false, pressing, timeout = 10_000 } = {}) {
  await pastHome(scope.url ? scope : scope.page?.());
  const target = await resolve(scope, { name, role, text, row, partRow, column, nth, timeout });
  await armToasts(target.page());
  const popups = await popupsOf(target, target.page());
  const url = target.page().url();
  // A press the element took but a release it never saw fires no click on it: the page moved it mid-click.
  // The click scrolls the element into view first, so the box is read after that scroll, not before it. A re-render
  // (a Path after a save) can replace it while the scroll waits for it to stop moving: then it is found again, once.
  let el;
  for (let tries = 1; ; tries += 1) {
    el = await target.elementHandle({ timeout });
    const err = await el.scrollIntoViewIfNeeded({ timeout }).then(() => null, (e) => e);
    if (!err) break;
    if (tries > 1 || !/not attached/i.test(err.message)) throw err;
  }
  // An SLDS checkbox or radio wide enough to be its own target can still lie under the box its label or Aura draws, which is
  // what a user clicks: under says so, and the press goes there. Any other layer over it still refuses the click, so this
  // is the last read before the press.
  const { under, boxed, checked, ...before } = await el.evaluate((e) => {
    e.__sfUiClicked = false;
    e.__sfUiReleased = false; // a release the element saw: a handler that stops the click is no miss
    const box = e.nextElementSibling; // Aura draws the box beside a 1 px input, with no label over the two
    // A component can take the press on what it draws and pass none to the input.
    const drawn = [...(e.labels || []), ...(box && /(^|\s)slds-(checkbox|radio)(--|_)faux(\s|$)/.test(box.className) ? [box] : [])];
    for (const n of [e, ...drawn]) {
      n.addEventListener('click', () => { e.__sfUiClicked = true; }, { once: true, capture: true });
      n.addEventListener('mouseup', () => { e.__sfUiReleased = true; }, { once: true, capture: true });
    }
    const r = e.getBoundingClientRect();
    const hit = e.localName === 'input' && /^(checkbox|radio)$/.test(e.type) && !e.matches(':disabled, [aria-disabled=true]') && e.getRootNode().elementFromPoint?.(r.x + r.width / 2, r.y + r.height / 2);
    const under = !!hit && hit !== e && drawn.some((l) => l.contains(hit));
    // boxed: on Aura's box, which passes nothing on by itself as a label does. A radio chosen already does not change.
    return { x: r.x, y: r.y, width: r.width, height: r.height, under, boxed: under && !(e.type === 'radio' && e.checked) && ![...(e.labels || [])].some((l) => l.contains(hit)), checked: e.checked };
  });
  const sent = (e) => /performing click action/.test(e.message); // Playwright's log says whether the press was sent
  // force: at its centre, whatever takes the press there. Playwright waits for the control to be enabled.
  const tap = (opts) => target.click({ timeout, force: under, ...opts }).catch(async (e) => {
    if (e.name !== 'TimeoutError' || sent(e) || !(await target.isDisabled({ timeout: 1_000 }).catch(() => false))) throw e;
    throw new SfUiError('CONTROL_DISABLED', `"${name ?? text ?? role}" is disabled, and stayed so for ${timeout / 1000} s, so it was not pressed: a user cannot press it either until the page enables it`, { role, name: name instanceof RegExp ? String(name) : name, text, disabled: true });
  });
  if (pressing) { await tap({ trial: true }); pressing(); } // the wait to be clickable comes before the press
  // A click that closed its own window can end as an error.
  const go = () => tap().catch((e) => { if (!target.page().isClosed() || !sent(e)) throw e; });
  const saved = download ? await savedDownload(await windows.download(target.page(), go, timeout), { name, text, role, page: target.page() }) : await go();
  // A navigation or a re-render that replaced the element leaves nothing to judge, so it is no miss.
  const after = await el.evaluate(composed((e) => {
    if (!e.isConnected) return null;
    const r = e.getBoundingClientRect();
    // What sits on its centre now, if not itself: the layer to blame for a miss (through shadow hosts).
    let over = e.getRootNode().elementFromPoint?.(r.x + r.width / 2, r.y + r.height / 2);
    if (chain(over).includes(e)) over = null;
    return { clicked: e.__sfUiClicked, released: e.__sfUiReleased, disabled: e.disabled === true || e.getAttribute('aria-disabled') === 'true',
      over: over && { tag: over.localName, ...(over.id && { id: over.id }) }, box: { x: r.x, y: r.y, width: r.width, height: r.height } };
  })).catch(() => null);
  if (after && !after.clicked && (after.box.x !== before.x || after.box.y !== before.y)) {
    const dy = Math.round(after.box.y - before.y);
    throw new SfUiError('TARGET_MOVED', `"${name ?? text ?? role}" moved during the click (${Math.abs(dy)} px ${dy < 0 ? 'up' : 'down'}), so the release missed it and no click reached it: a layout shift, such as a validation line opening or closing when the click took focus from a field`, { role, name: name instanceof RegExp ? String(name) : name, text, before, after: after.box });
  }
  // It did not move, but the release missed it: the press disabled it, or opened a layer over it.
  if (after && !after.clicked && !after.released) {
    const why = after.disabled ? 'it was disabled by then (a handler the press ran, such as a blur, disabled it)' : after.over ? `a layer the press opened over it (${after.over.tag})` : 'nothing over it now names the cause';
    throw new SfUiError('CLICK_MISSED', `"${name ?? text ?? role}" took the press, but the release did not reach it, so no click did: ${why}`, { role, name: name instanceof RegExp ? String(name) : name, text, box: before, disabled: after.disabled, ...(after.over && { over: after.over }) });
  }
  const clicked = new Date().toISOString();
  // The page can tick it a moment after the press, or answer it otherwise: a dialog that asks first, a toast, another page.
  const page = target.page();
  const asWas = async () => page.url() === url && !raised(page).length && await el.evaluate((e, was) => e.isConnected && e.checked === was, checked)
    && !(await page.locator(`${LAYERS}:not([data-sf-ui-shown="${popups.mark}"])`).locator('visible=true').count());
  for (const end = Date.now() + BOX_MS; boxed && after && await asWas().catch(() => false); await new Promise((r) => { setTimeout(r, 50); })) {
    if (Date.now() >= end) throw new SfUiError('CLICK_MISSED', `"${name ?? text ?? role}" is still ${checked ? 'ticked' : 'unticked'} ${BOX_MS / 1000} s after the press on the box drawn beside it, and no dialog or toast came of it: read it again before another press, which would undo a change that comes late`, { role, name: name instanceof RegExp ? String(name) : name, text, box: before, checked });
  }
  const opened = after && (await openedBy(el, target.page(), popups).catch((e) => { if (!lost(e)) throw e; })); // the click may close its page
  return { ...(opened && { opened }), ...(saved && { download: saved }), [AT]: { clicked } };
}

// The file a click started downloading, saved under the system temp folder: its name, path and size.
async function savedDownload(d, { name, text, role, page }) {
  if (!d) throw new SfUiError('NO_DOWNLOAD', `"${name ?? text ?? role}" started no download`, { name: name instanceof RegExp ? String(name) : name, text });
  const fs = require('node:fs');
  const path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sf-ui-download-')), d.suggestedFilename());
  await d.saveAs(file);
  if (d.page() !== page && windows.blank(d.page())) await d.page().close().catch(() => {}); // the tab it came through
  return { name: d.suggestedFilename(), path: file, bytes: fs.statSync(file).size };
}

// The menus, lists and dialogs shown before a click, and the boxes that hold its control, marked, and whether the control
// says it opens a menu or a list (and is not open now).
// One compound selector each, as in modal.js: a list, an and() or an or() loses one behind an Aura component's parent jump.
const anyRole = (...roles) => `:not(${roles.map((r) => `:not([role=${r}])`).join('')})`;
const [POPUPS, DIALOGS, LAYERS] = [anyRole('menu', 'listbox'), anyRole('dialog', 'alertdialog'), anyRole('menu', 'listbox', 'dialog', 'alertdialog')];
async function popupsOf(target, page) {
  const mark = `p${(marks += 1)}`;
  await page.locator(LAYERS).locator('visible=true').evaluateAll((els, m) => els.forEach((e) => e.setAttribute('data-sf-ui-shown', m)), mark).catch((e) => { if (!lost(e)) throw e; });
  const says = await target.evaluate(composed((e, m) => {
    for (const n of chain(e)) n.__sfUiHolds = m;
    return !/^(false|dialog)?$/.test(e.getAttribute('aria-haspopup') || '') && e.getAttribute('aria-expanded') !== 'true';
  }), mark, READ).catch(() => false);
  return { mark, says };
}

// The popup an expanded control names in aria-controls (a menu, a listbox), which may render outside main and the
// dialog, so no snapshot shows it; its own snapshot, once it shows (up to 2 s). Aura menus and row menus name none: then
// the layer that was not shown before, once it holds an item (a row menu draws 0.6 s late, a tab's says Loading first).
async function openedBy(el, page, { mark: before, says }) {
  const mark = `o${(marks += 1)}`;
  const found = await el.evaluate((e, m) => {
    const id = e.getAttribute('aria-expanded') === 'true' && e.getAttribute('aria-controls');
    const pop = id && ((e.getRootNode().getElementById && e.getRootNode().getElementById(id)) || document.getElementById(id));
    pop?.setAttribute('data-sf-ui-opened', m);
    return !!pop;
  }, mark).catch(() => false);
  const fresh = (css) => page.locator(`${css}:not([data-sf-ui-shown="${before}"])`).locator('visible=true');
  const item = page.locator('[role^=menuitem], [role=option], [role=treeitem]').locator('visible=true');
  const layers = page.locator(`[data-sf-ui-opened="${mark}"]`).locator('visible=true');
  const pop = (found ? layers : layers.filter({ has: item })).last(); // no has in evaluateAll: synthetic shadow hides slotted items there
  for (const end = Date.now() + (found || says ? 2_000 : 0); ; await page.waitForTimeout(100)) {
    // A list is a popup when it, or a box over it that its dialog or the page around the control does not hold, is a layer:
    // one that is none (a dual listbox the click drew) is content.
    if (!found) {
      await fresh(POPUPS).evaluateAll(composed((els, [m, was]) => els.filter((e) => {
        const over = chain(e);
        const edge = over.findIndex((n, i) => n === document.body || n.__sfUiHolds === was || (i && n.nodeType === 1 && n.matches('[role=dialog], [role=alertdialog]')));
        return e.getAttribute('role') === 'menu' || over.slice(0, edge).some((n) => n.nodeType === 1 && /absolute|fixed/.test(getComputedStyle(n).position));
      }).forEach((e) => e.setAttribute('data-sf-ui-opened', m))), [mark, before]);
    }
    if (await pop.count()) return cut(await ariaOf(pop, { timeout: 2_000 }).catch(() => ''), 1500);
    // A dialog is what the control opened, unless it holds the menu or the control names one.
    if (Date.now() >= end || (!found && (await fresh(DIALOGS).count()) && !(await fresh(DIALOGS).locator(POPUPS).count()))) return undefined;
  }
}

// What lies over an element whose click or hover ran out of time: the dialog it is in, by its name, else its tag. A dialog
// that the element is in too does not cover it.
async function coverOver(target, e) {
  const tag = coverOf(e);
  const dialog = tag && await target.evaluate(composed((el) => {
    const r = el.getBoundingClientRect();
    const own = chain(el);
    const d = chain(hitAt(r.x + r.width / 2, r.y + r.height / 2)).find((n) => n.matches?.('[role=dialog], [role=alertdialog]') && !own.includes(n));
    return d && labelOf(d);
  }), null, READ).catch(() => null);
  return dialog ? `the dialog "${dialog}"` : tag;
}

// The one element a CSS selector matches, or the nth, counted as layer.measure lists them: a chart bar has no role and no text.
async function bySelector(scope, { selector, nth, timeout }) {
  const all = scope.locator(selector);
  await all.nth((nth || 1) - 1).waitFor({ state: 'attached', timeout }).catch((e) => { if (e.name !== 'TimeoutError') throw e; });
  const count = await all.count();
  if (nth ? count < nth : count !== 1) throw new SfUiError(count && !nth ? 'AMBIGUOUS' : 'NOT_FOUND', `${count} elements match ${selector}${!count ? '' : nth ? `, so no number ${nth}` : ': give nth, in the order sf_measure lists them'}`, { selector, nth, count });
  return all.nth((nth || 1) - 1);
}

// How the mouse gets to a chart's shape that another shape of its chart covers at its centre: through a clear one, whose tooltip
// opens there (force), else at a point of it that shows, as a user goes past a value label. covered: none was found.
async function pastOwnChart(target, timeout) {
  await target.scrollIntoViewIfNeeded({ timeout }).catch((e) => { if (e.name !== 'TimeoutError') throw e; });
  return target.evaluate(composed((el) => {
    const r = el.getBoundingClientRect();
    const svg = el.ownerSVGElement;
    // An svg draws in document order: what follows the shape lies over it.
    const above = (n) => svg.contains(n) && !!(el.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) && !el.contains(n);
    const unseen = (paint, opacity) => paint === 'none' || /^rgba.*, 0\)$/.test(paint) || opacity === '0';
    const clear = (n) => { const css = getComputedStyle(n); return !n.checkVisibility({ opacityProperty: true }) || (unseen(css.fill, css.fillOpacity) && (unseen(css.stroke, css.strokeOpacity) || !parseFloat(css.strokeWidth))); };
    // At a part of its width and height: itself, or a shape of its chart over its fill, and whether each one there is clear.
    const at = (w, h) => {
      const [x, y] = [r.x + r.width * w, r.y + r.height * h];
      const over = chain(hitAt(x, y));
      if (over.includes(el)) return { own: true };
      if (!svg || !over.includes(svg) || !el.isPointInFill?.(new DOMPoint(x, y).matrixTransform(el.getScreenCTM().inverse()))) return {};
      return { chart: true, force: el.getRootNode().elementsFromPoint(x, y).filter(above).every(clear) };
    };
    const centre = at(0.5, 0.5);
    if (!centre.chart || centre.force) return { force: !!centre.force };
    const parts = [0.5, 0.25, 0.75, 0.1, 0.9];
    for (const h of parts) for (const w of parts) { const { own, force } = at(w, h); if (own || force) return { force: !!force, position: { x: r.width * w, y: r.height * h } }; }
    return { force: false, covered: true };
  }), null, { timeout });
}

const MAX_MEASURED = 50; // the matches of a selector that layer.measure reads
// A route checks this before its first step too. who: the aim at fault. nth: whether it picks one match of the selector there.
function oneAim({ selector, ...by }, { who = 'the call', nth = true } = {}) {
  const beside = ['name', 'role', 'text', 'row', 'column'].filter((k) => by[k] != null);
  if (selector && beside.length) throw new SfUiError('BAD_ARGS', `${who} gives a selector and ${beside.join(', ')}, which a selector does not take: give the selector ${nth ? 'with nth for one match' : 'alone'}, or leave it out`, { selector, beside });
  if (selector && by.nth != null && !nth) throw new SfUiError('BAD_ARGS', `a selector reads every match, so nth picks none: ${by.nth > MAX_MEASURED ? `only the first ${MAX_MEASURED} are read, so narrow the selector to reach match ${by.nth}` : `read match ${by.nth} at elements.${by.nth - 1} in expect.path`}. nth picks one only with expect.relations`, { selector, nth: by.nth });
}

// Puts the mouse over the element, so a tooltip opens or a hover style applies, and with focus also focuses it (a
// focus ring). The state holds until another tool moves the mouse or the focus. Focus already elsewhere stays,
// as it would for a user; blurring it would fire blur handlers (an inline edit saving) a real hover never fires.
async function hover(scope, { name, role, text, selector, row, column, nth, focus = false, timeout = 10_000 } = {}) {
  oneAim({ selector, name, role, text, row, column });
  const target = selector ? await bySelector(scope, { selector, nth, timeout }) : await resolve(scope, { name, role: role ?? 'button', text, row, column, nth, timeout });
  const { covered, ...way } = selector ? await pastOwnChart(target, timeout) : {};
  await target.hover({ timeout, ...way }).catch(async (e) => {
    const over = await coverOver(target, e);
    throw over ? new SfUiError('TARGET_COVERED', `${selector || `"${name ?? text ?? role ?? 'button'}"`} is covered by ${over}, so the mouse does not reach it: ${covered ? 'none of the points tried on it shows, so what covers it takes the mouse of a user too' : 'close or wait out what covers it'}`, { selector, nth, role, name: name instanceof RegExp ? String(name) : name, text, over }) : e;
  });
  if (focus) {
    await target.focus({ timeout });
    // :focus-within reads the real tree, so it holds under synthetic shadow too. A label standing in for a hidden input
    // passes focus to its control, so the control is what must hold it.
    const landed = await target.evaluate(composed((el) => standsFor(el).matches(':focus-within') || (document.activeElement || document.body).localName));
    if (landed !== true) throw new SfUiError('NOT_FOCUSABLE', `the element took no focus (focus is on ${landed}); aim at the button or link that holds it`, { role, name: name instanceof RegExp ? String(name) : name, text, focusedTag: landed });
    await target.page().keyboard.press('Shift'); // keyboard modality, so a :focus-visible ring draws after a click
  }
  return { [AT]: { hovered: new Date().toISOString() } };
}

// Keys the browser takes: back and forward, reload, and its tabs. Sent to the page here they go nowhere (26 pressed on a scratch org).
const GO_KEY = /^((alt|meta)\+arrow|meta\+bracket)(left|right)$/;
const RELOAD_KEY = /^((shift\+|control\+)?f5|(meta|control)\+(shift\+)?r)$/;
const TAB_KEY = /^((meta|control)\+(shift\+)?[tnw]|control\+(shift\+)?tab)$/;
// On a Mac these edit a text box: a caret move by word or line, two letters swapped, a line down.
const TEXT_KEY = process.platform === 'darwin' ? /^((alt|meta)\+arrow(left|right)|control\+[tn])$/ : /^$/;
const keyOf = (key) => {
  const parts = key.toLowerCase().split('+').map((k) => ({ controlormeta: 'meta', '[': 'bracketleft', ']': 'bracketright' }[k] ?? k.replace(/^key(?=.$)/, '')));
  return [...parts.slice(0, -1).sort(), parts.at(-1)].join('+');
};
// No page hears these from a browser. edits: a text box takes the key; before a route runs, one that could is let by.
function refuseTabKey(key, edits = TEXT_KEY.test(keyOf(key))) {
  if (TAB_KEY.test(keyOf(key)) && !edits) throw new SfUiError('BAD_ARGS', `${key} opens, closes or changes a browser tab, which no page hears; a click that opens a window moves the session to it, and sf_go back leaves it`, { key });
}
// The element that has the focus in a frame, through shadow roots.
const active = (frame) => frame.evaluateHandle(() => {
  let at = document.activeElement;
  while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
  return at;
});
// The innermost frame that has the focus, the element there, and whether it is a text box.
async function focused(frame) {
  const at = await active(frame);
  const el = at.asElement();
  const inner = el && await el.contentFrame();
  return inner ? focused(inner) : { frame, at, typing: !!el && await el.evaluate((e) => e.isContentEditable
    || e.matches('textarea, input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=reset], [type=file], [type=range], [type=color], [type=image])')) };
}
// Whether it can be read that the page took a key: its event was stopped, or the focus or the address changed. The DOM is no
// sign, since a clock or a spinner changes it too.
async function took(page, { frame, at }, send) {
  const url = page.url();
  const seen = await frame.evaluateHandle(() => { const seen = {}; addEventListener('keydown', (e) => { seen.event = e; }, { capture: true, once: true }); return seen; });
  await send();
  await new Promise((r) => { setTimeout(r, 150); }); // a handler can wait a task before it acts
  const idle = async () => frame.evaluate(([a, b, x]) => a === b && !x.event?.defaultPrevented, [at, await active(frame), seen]);
  const still = await inTime(idle().catch(() => false), 2_000, true); // a document that is gone was left; a busy one says nothing
  return !still || page.isClosed?.() || page.url() !== url;
}

// A key (Tab, Enter, Escape, Shift+Tab) on whatever has focus: leaves a box that reads its value on change, confirms,
// or closes a dropdown. It starts a new toast window, as a click does, so a save by Enter reads only its own.
async function press(page, { key }) {
  const k = keyOf(key);
  const browsers = GO_KEY.test(k) || RELOAD_KEY.test(k);
  const focus = browsers || TAB_KEY.test(k) ? await focused(page) : {};
  const edits = focus.typing && TEXT_KEY.test(k);
  refuseTabKey(key, !!edits);
  await armToasts(page);
  const sent = !page.isClosed?.();
  const send = () => page.keyboard.press(key).catch((e) => {
    if (sent && page.isClosed?.()) return; // the key closed its own window
    throw /Unknown key/.test(e.message) ? new SfUiError('BAD_ARGS', `unknown key "${key}"; use names like Tab, Enter, Escape, ArrowDown, Shift+Tab`, { key }) : e;
  });
  const taken = !browsers || edits ? !(await send()) : await took(page, focus, send);
  const next = RELOAD_KEY.test(k) ? 'sf_go reload loads the page again' : /left$/.test(k) ? 'sf_go back goes back' : 'no tool goes forward: open the page again';
  return { ...(!taken && { warning: `this browser does not act on ${key} itself, and it cannot be read that the page took it: no handler stopped it, and the focus and the address are as before; ${next}` }), [AT]: { pressed: new Date().toISOString() } };
}

const MAX_TABS = 200;
const STUCK_TABS = 10; // presses on one stop: a date box takes a few, one for each of its parts
const TAB_MS = 200; // a frame of another site says a moment later that it took the focus or left it
const said = (c) => (c ? `${c.role}${c.named ? ` "${c.name}"` : ' with no name'}` : 'a control that left the page');

// Presses Tab (or Shift+Tab) until the aimed control, or what it holds, has the focus. One that it has already, by a script or
// a click, proves no reach: it must move there. Gives how many presses, the control as a screen reader gets it, and with shows whether its focus shows.
async function tabTo(page, scope, { key, to: { selector, nth, ...by }, shows, timeout = 10_000 }) {
  const find = async () => {
    const el = selector ? await bySelector(scope, { selector, nth, timeout }) : await resolve(scope, { ...by, role: by.role ?? 'button', nth, timeout });
    return el.evaluateHandle(composed((n, climb) => standsFor(n, climb)), by.text != null && 'focus', { timeout });
  };
  const top = page.mainFrame();
  const walk = `w${(marks += 1)}`;
  // Which stop of this walk has the focus: its number (-1 where it started), 0 for a new one, null for none (the page itself).
  const stopOf = ({ at }) => at.evaluate((e, w) => (!e || (e.localName === 'body' && !e.isContentEditable) || e.localName === 'iframe' ? null : e.__sfUiTab?.[0] === w ? e.__sfUiTab[1] : 0), walk);
  const visit = ({ at }, n) => at.evaluate((e, m) => { e.__sfUiTab = m; }, [walk, n]);
  // The key can load the page or the frame again: the stop went with it, and nothing has the focus there.
  const wentAway = (e) => { if (!lost(e)) throw e; return null; };
  let control = await find();
  let reached;
  const stops = [];
  let [last, stays, presses] = [-1, 0, 0]; // last: the stop that has the focus, by the press that made it
  await armToasts(page);
  let here = await focused(top);
  const from = await stopOf(here) !== null && here.at;
  if (from) { // only a focus that moves is a reach, and one that a trap sends back at once has moved
    await visit(here, last);
    await from.evaluate((e, w) => { e.__sfUiBlur = (b) => { if (b.relatedTarget) e.__sfUiLeft = w; }; e.addEventListener('blur', e.__sfUiBlur); }, walk);
  }
  const fail = async (why) => {
    const read = (el) => semantics.read([el]).then(([c]) => c, () => null);
    const names = [];
    for (const el of stops) names.push(said(await read(el)));
    const own = await read(control.asElement());
    const no = await control.evaluate((e) => (e.matches(':disabled') ? 'it is disabled' : e.tabIndex >= 0 ? '' : e.hasAttribute('tabindex') ? 'its tabindex is -1' : 'it is no control that takes the focus')).catch(() => '');
    const arrows = /^(tab|radio|option|menuitem.*|treeitem|gridcell)$/.test(own?.role) ? 'in a group of these Tab reaches one, and the arrow keys the others' : '';
    throw new SfUiError('NOT_REACHED', `${key} did not reach ${selector || `"${by.name ?? by.text ?? by.role}"`} in ${presses} presses: ${[why(names.at(-1) ?? said(await read(here.at.asElement()))), no, arrows].filter(Boolean).join('; ')}`, { presses, stops: names, ...(own && { control: own }) });
  };
  try {
    for (;;) {
      await page.keyboard.press(key);
      presses += 1;
      let n;
      for (const end = Date.now() + TAB_MS; ; await new Promise((r) => { setTimeout(r, 20); })) {
        n = await focused(top).then((at) => { here = at; return stopOf(at); }).catch(wentAway);
        if ((n !== null && n !== last) || Date.now() >= end) break;
      }
      // Drawn anew on the way, it is another element: found again.
      if (!await control.evaluate((e) => e.isConnected).catch(() => false)) control = await find();
      const mine = n !== null && (await control.asElement().ownerFrame()) === here.frame;
      const on = mine && await control.evaluate(composed((el, [at, whole]) => el === at || (!whole && chain(at).includes(el))), [here.at, by.text != null]).catch(wentAway); // a text's own holder, not what else it holds
      if (on === null) n = null;
      if (on && (n !== last || (n === -1 && await here.at.evaluate((e, w) => e.__sfUiLeft === w, walk)))) {
        reached = await semantics.read([here.at.asElement()]).then(([c]) => c, wentAway);
        if (reached) break;
        n = null;
      }
      if (n === null || n === last) {
        if (n === null) last = null; // it left that stop, so the same one again is a move
        stays += 1;
        if (stays >= STUCK_TABS) await fail((at) => (n === null ? `nothing took the focus in the last ${STUCK_TABS}` : `the focus stays on ${at}${on && n === -1 ? ', which had it already: a dialog that keeps the focus on its one control does that too' : ''}`));
      } else {
        stays = 0;
        stops.push(here.at);
        if (stops.length > 5) await stops.shift().dispose();
        if (n) await fail((at) => `the focus came round to ${at}`);
        last = presses;
        await visit(here, last).catch(wentAway);
      }
      if (presses >= MAX_TABS) await fail((at) => `the focus is on ${at}. If it comes later on the page, sf_click something nearer first`);
    }
  } finally {
    if (from) await from.evaluate((e) => e.removeEventListener('blur', e.__sfUiBlur)).catch(wentAway);
  }
  const pressed = new Date().toISOString();
  // Not unasked: it takes the focus away, and a page can save or complain then.
  return { presses, control: reached, ...(shows && await focusShows(page, here).catch((e) => wentAway(e) ?? { focusShows: null, unknown: 'the page loaded again when it lost the focus', focusLost: true })), [AT]: { pressed } };
}

// Whether the control with the focus is drawn otherwise than without it: pictures of its box, with the focus, without and with it
// again, so what only the first leave changed (an error under a required box) is no sign of focus. It has the focus again at the end, or the answer says focusLost.
const RING_PX = 8; // how far round the box a ring is looked for
const STILL_MS = 2_000;
// Selected text is no ring: Tab selects what a box holds.
const PICTURE = { animations: 'disabled', caret: 'hide', timeout: 10_000, style: '::selection { background: transparent !important; color: inherit !important }' };
// The cursor in a box a user types in is a sign of focus too (WCAG 2.4.7): read from the page, since it blinks out of a picture.
const hasCursor = (e) => {
  const typedIn = e.isContentEditable ? !e.parentElement?.isContentEditable : e.matches(':read-write') && !/^(date|datetime-local|month|time|week)$/.test(e.type); // a date box marks its part instead
  const clear = /^rgba\(.*, 0\)$|\/ 0\)$/.test(getComputedStyle(e).caretColor);
  return typedIn && !clear && e.getBoundingClientRect().width > 1 && e.checkVisibility({ opacityProperty: true });
};
async function focusShows(page, { frame, at }) {
  const has = async () => frame.evaluate(([a, b]) => a === b, [at, await active(frame)]);
  // The focus can go at any moment, by a timer too: read last, since a route keeps the press only when the control still has it.
  const cannot = async (unknown) => ({ focusShows: null, unknown, ...(!await has() && { focusLost: true }) });
  // SLDS hides a checkbox and draws its label; Aura draws a box beside it.
  const drawn = (await at.evaluateHandle((e) => [e, ...(e.labels || []), e.nextElementSibling].find((n) => n?.getBoundingClientRect().width > 1) || e)).asElement();
  const room = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  let why = 'the page keeps changing around it';
  // What shows there once two pictures in a row are the same; null when they never are, in five at least on a slow machine, or one fails.
  const picture = async (clip) => {
    for (let was, n = 1, end = Date.now() + STILL_MS; ; n += 1, await new Promise((r) => { setTimeout(r, 100); })) {
      const now = await page.screenshot({ ...PICTURE, clip }).catch((e) => { why = `no picture of it could be taken: ${e.message.split('\n')[0]}`; });
      if (!now) return null;
      if (was?.equals(now)) return now;
      if (n >= 5 && Date.now() >= end) return null;
      was = now;
    }
  };
  let boxed = true;
  const inside = (from, size, end) => from + size > 0 && from < end;
  const look = async () => {
    const b = await drawn.boundingBox();
    boxed = !!b;
    if (!b || !inside(b.x, b.width, room.width) || !inside(b.y, b.height, room.height)) return null; // the strip round it is no sight of it
    const [x, y] = [Math.max(0, Math.floor(b.x - RING_PX)), Math.max(0, Math.floor(b.y - RING_PX))];
    const clip = { x, y, width: Math.min(room.width, Math.ceil(b.x + b.width + RING_PX)) - x, height: Math.min(room.height, Math.ceil(b.y + b.height + RING_PX)) - y };
    return { clip, png: await picture(clip) };
  };
  const turn = async (on) => {
    await at.evaluate((e, go) => (go ? e.focus({ preventScroll: true }) : e.blur()), on);
    return has();
  };
  let on = await look();
  for (const end = Date.now() + STILL_MS; !on && Date.now() < end; on = await look()) await new Promise((r) => { setTimeout(r, 100); }); // a skip link can slide in
  // One that hides itself once it has the focus loses it, and no user sees it; one that the page took away can be there anew.
  const hid = async () => !await has() && at.evaluate((e) => e.isConnected && !e.checkVisibility({ visibilityProperty: true }));
  if ((!on && boxed) || await hid()) return { focusShows: false, offPage: true };
  if (!on) return cannot('it has no box of its own');
  for (let tries = 0; tries < 3; tries += 1) {
    if (!on.png) return cannot(why);
    if (await turn(false)) return cannot('the page gives the focus back to it, so it was not seen without');
    const off = await picture(on.clip);
    if (!await turn(true)) return cannot('it did not take the focus back after it lost it, so the focus is elsewhere now');
    const again = await look();
    if (!again) return cannot('it left the window when it lost the focus, and did not come back with it');
    if (!off || !again.png) return cannot(why);
    if (JSON.stringify(again.clip) === JSON.stringify(on.clip)) {
      if (again.png.equals(off)) return await at.evaluate(hasCursor) ? { focusShows: true, shownBy: 'text cursor' } : { focusShows: false };
      if (again.png.equals(on.png)) return { focusShows: true };
    }
    on = again;
  }
  return cannot(why);
}

// A Rich Text Area's group: one of that name that holds a toolbar. form's shownOf counts it, openRich opens it (R13).
function richGroup(scope, name) {
  const byRole = rolesOf(Boolean(scope.hiddenBy)); // as resolve finds the textbox after
  const page = typeof scope.page === 'function' ? scope.page() : scope; // a `has` locator is matched inside the group
  return byRole(scope, 'group', { name, exact: true }).filter({ has: byRole(page, 'toolbar') });
}

// Clicks the area under a rich text editor's toolbar, which mounts its textbox; false when no one such group is named.
async function openRich(scope, name, { timeout } = {}) {
  const group = richGroup(scope, name);
  const toolbar = rolesOf(Boolean(scope.hiddenBy))(group, 'toolbar').first();
  if ((await group.count()) !== 1) return false;
  await group.scrollIntoViewIfNeeded({ timeout });
  const [g, bar] = [await group.boundingBox(), await toolbar.boundingBox()];
  await group.click({ position: { x: 20, y: bar.y + bar.height - g.y + 15 }, timeout });
  return true;
}

// True once `check(msLeft)` holds, asked every 50 ms for up to `ms`: a box a component enables a moment late, as a
// dependent picklist does after its controller is set (form's setPicklist and fill both wait 0.5 s on it).
async function within(page, ms, check) {
  for (const end = Date.now() + ms; ; await page.waitForTimeout(50)) {
    if (await check(end - Date.now())) return true;
    if (Date.now() >= end) return false;
  }
}

// Replaces the box's text the way typing would, firing the input and change events components listen to, and gives the
// tag of what it filled: an Aura picklist is a link. A password box gives SECRET, and no error on it holds its value.
// With no role given it is any box that one types in: a number box and a search box have roles of their own.
async function fill(scope, { name, value, role: asked, row, column, nth, timeout = 10_000 } = {}) {
  const role = asked ?? 'textbox';
  let box = await resolve(scope, { name, role, others: asked ? [] : ['spinbutton', 'searchbox'], row, column, nth, timeout }).catch(async (e) => {
    // lightning-input-rich-text renders its textbox only once the area under its toolbar is clicked. It ignores row and
    // column and adds one textbox, so only a plain miss opens it; with an nth past 1 something already matched.
    if (e.code !== 'NOT_FOUND' || role !== 'textbox' || row || column || (nth ?? 1) > 1 || !(await openRich(scope.now || scope, name, { timeout }))) throw e;
    return resolve(scope, { name, role, row, column, nth, timeout });
  });
  const asText = name instanceof RegExp ? String(name) : name; // JSON writes a RegExp as {}
  const page = typeof scope.page === 'function' ? scope.page() : scope;
  // Disabled as setPicklist reads it: Playwright's isDisabled, so a fieldset or aria-disabled ancestor counts too.
  const look = async (ms = timeout) => { const [b, off] = await Promise.all([box.evaluate((e, named) => {
    // A record picker holding a choice shows it read-only beside a "Clear/Remove ... Selection/Selected" button. Search
    // up to the box's own component (any custom element host: a tag with a -) or a container with a second control.
    const controls = 'input:not([type=hidden]), textarea, select, [role=combobox]';
    // A button is this box's when the nearest container that holds it and any control holds the box too.
    const mine = (b) => { let m = b.parentNode; while (m && !m.querySelector(controls)) m = m.parentNode; return m?.contains(e); };
    const label = (named || e.getAttribute('aria-label') || e.labels?.[0]?.textContent || '').trim().toLowerCase();
    // The name as a whole word, so a box named "Re" does not match "Remove Selected".
    const esc = label.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');
    const word = new RegExp(`(^|\\W)${esc}(\\W|$)`, 'i');
    // parentNode here, not the composed parent: a slotted box and its button share the light tree, not the slot they draw in.
    let clearBy;
    for (let n = e.parentNode; n && !clearBy; n = n.parentNode || n.host) {
      // Beside a second control, a bulk "Remove Selected" may be anyone's: the button must name the box.
      const many = n.querySelectorAll(controls).length > 1;
      clearBy = [...n.querySelectorAll('button')].find((b) => { const t = b.getAttribute('aria-label') || b.title || b.textContent;
        return /\b(clear|remove)\b.*\bselect(ion|ed)\b/i.test(t) && mine(b) && (!many || (label && word.test(t))); });
      if (n.localName?.includes('-') || many) break;
    }
    // A box with a value holds it; a button combobox holds the text it shows (its value attribute is usually empty).
    const holds = ['input', 'textarea', 'select'].includes(e.localName) ? e.value : (e.innerText || '').trim();
    return { kind: e.localName === 'select' ? 'select' : e.hasAttribute('data-sf-ui-password') ? 'password' : e.type, tag: e.localName, combo: e.getAttribute('role') === 'combobox',
      slider: e.type === 'range' || e.getAttribute('role') === 'slider', readOnly: e.readOnly === true, holds, clear: clearBy && (clearBy.getAttribute('aria-label') || clearBy.title || clearBy.textContent).trim() };
  }, typeof name === 'string' ? name : null, { timeout: ms }), box.isDisabled({ timeout: ms })]); return { ...b, off }; };
  let seen = await look();
  const shut = (b) => b.off || (b.readOnly && !b.combo);
  // A box that is disabled or read-only now may be enabled a moment later (its controller just set): 0.5 s, then coded.
  // A look that times out mid-poll (the box re-rendering) keeps the last read; any other error (a closed modal, a
  // navigation, two boxes) is the answer, not a false FIELD_NOT_EDITABLE.
  const kept = (e) => { if (e.name !== 'TimeoutError') throw e; return seen; };
  if (shut(seen)) await within(page, 500, async (left) => !shut(seen = await look(Math.max(100, left)).catch(kept)));
  const { kind, tag, combo, slider, off, readOnly, holds, clear } = seen;
  // A combobox that takes no text (a lightning-combobox button, an Aura picklist's link, a read-only input) opens and
  // picks an option.
  const dropdown = combo && (['button', 'a'].includes(tag) || (tag === 'input' && readOnly));
  const secret = kind === 'password';
  if (shut(seen)) throw new SfUiError('FIELD_NOT_EDITABLE', `${name ?? role} is ${off ? 'disabled' : 'read-only'}`, { name: asText, value: secret ? SECRET : value, ...(off ? { disabled: true } : { readOnly: true }) });
  if (slider) return setSlider(box, value, { label: name ?? role, timeout, name: asText, value });
  // An empty box holds nothing to clear, so a neighbour's "Remove Selected" bulk button is not its clear button.
  if (dropdown && clear && holds) {
    throw new SfUiError('SELECTION_HELD', `${name ?? role} holds "${holds}"; clear it first with its "${clear}" button, then fill`, { name: asText, value, holds, clear });
  }
  // A native select (an Aura dialog, a Visualforce page) takes an option by its label, not typing.
  if (kind === 'select') {
    // Read off the element: a locator query finds no option in a select a Lightning component renders (F-flow-3).
    // They can load after the select has drawn (Kanban Settings, measured): the wait is for the first ones, and 2 s more for a label.
    let options;
    let settled;
    await within(page, timeout, async () => (options = await box.evaluate((e) => [...e.options].map((o) => o.label), null, { timeout })).includes(String(value)) || (options.length > 0 && Date.now() >= (settled ??= Date.now() + 2_000)));
    if (!options.includes(String(value))) throw new SfUiError('VALUE_NOT_FOUND', `${name} offers no "${value}"`, { name: asText, value, options });
    await box.selectOption({ label: String(value) }, { timeout });
  } else if (dropdown) {
    if (tag === 'a') { // its name holds its value ("Kind Todo"), so it is held by a mark through the pick
      const mark = `${(marks += 1)}`;
      await box.evaluate((e, m) => e.setAttribute('data-sf-ui-fill', m), mark, { timeout });
      box = await inFrameOf(box, `[data-sf-ui-fill="${mark}"]`);
    }
    // setPicklist names the box apiName, as form does; every sf_fill error names it name.
    await setPicklist({ scope: scope.now || scope, s: { page } }, { apiName: asText, label: asText ?? role }, box, String(value), { timeout: Math.min(timeout, 5_000) })
      .catch((e) => { if (e instanceof SfUiError && 'apiName' in e.evidence) { const { apiName, ...rest } = e.evidence; e.evidence = { name: apiName, ...rest }; } throw e; });
    // A custom component may set the shown text a moment after the pick: wait up to 1 s for it before the read-back.
    await box.evaluate((e, want) => new Promise((done) => {
      const end = Date.now() + 1_000;
      (function look() { if ((['input', 'textarea'].includes(e.localName) ? e.value : e.innerText).trim() === want || Date.now() > end) done(); else setTimeout(look, 50); }());
    }), String(value).trim(), { timeout });
  } else {
    // A searchable combobox (record picker, lookup) lists its matches only once pressed, as a user does before typing.
    if (role === 'combobox') await box.click({ timeout });
    const typing = replaceText(box, String(value ?? ''), { timeout });
    // Playwright's call log quotes what it typed.
    await (secret ? typing.catch((e) => { e.message = e.message.split(`fill("${value}")`).join(`fill("${SECRET}")`); throw e; }) : typing);
    // It sends no key event, and a form can wait for one (a Chatter poll's Ask button): Shift is a key that types nothing.
    // Pressed on the page, not the box: a box that left the page as it was filled would be waited on.
    await page.keyboard.press('Shift');
  }
  if (secret) {
    const [[got], want] = [await boxValue(box), String(value ?? '')];
    if (got === want) return SECRET;
    throw new SfUiError('VALUE_NOT_SET', `${name ?? role} holds ${got.length} characters, not the ${want.length} typed${got.length === want.length ? ': other ones' : ''}`, { name: asText, want: SECRET, got: got && SECRET });
  }
  const [got, rich] = await boxValue(box);
  readBack(String(value ?? ''), got, { rich, label: name ?? role, name: asText, value });
  if (kind !== 'select' && String(value ?? '') !== '') await parsed(box, String(value), { label: name ?? role, name: asText, value, timeout });
  return tag;
}

// Most sliders take a number as an input and a change event. One that shows another number after them (aria-valuenow: a
// column divider has no such listener), or is no input at all, is moved by its arrow keys. A refusal says what the slider
// then holds: its first value, or how far the way back came in BACK_MS.
const MAX_PRESSES = 1_000;
const BACK_MS = 3_000;
async function setSlider(box, value, { label, timeout, ...evidence }) {
  const page = box.page();
  const want = Number(value);
  const same = (a, b) => Math.abs(a - b) < 1e-6; // a component that adds its steps up shows 0.7999999999999999
  // holds: what a range input makes of the number (cut to its ends, set to a step), asked of a copy.
  const read = () => box.evaluate((e, v) => {
    const [input, text] = [e.localName === 'input', e.getAttribute('aria-valuenow')];
    const said = Boolean(text?.trim()) && Number.isFinite(Number(text));
    const copy = input ? e.cloneNode() : {}; // its step counts from its value attribute when it has no min
    const takes = (n) => { copy.value = n; return Number(copy.value); };
    const near = [-1, 0, 1].map((i) => takes(Number(v) + i * (Number(e.step) || 1)));
    return { input, text, now: said ? Number(text) : input ? Number(e.value) : NaN, said, old: e.value, holds: takes(v), step: e.step,
      near: [Math.max(...near.filter((n) => n < v)), Math.min(...near.filter((n) => n > v))].filter(Number.isFinite),
      min: Number(e.min || e.getAttribute('aria-valuemin') || 0), max: Number(e.max || e.getAttribute('aria-valuemax') || 100) };
  }, String(want), { timeout });
  const start = await read();
  const refuse = async (why, typed) => {
    const held = (r) => (typed ? Number(r.old) : r.now);
    const was = held(start);
    let got;
    await within(page, 1_000, async () => same(got = held(await read()), was)); // a component can write its number late
    throw new SfUiError('VALUE_NOT_SET', `${label} ${why}. It holds ${got} now${same(got, was) ? '' : `, not the ${was} it held before`}`, { ...evidence, want: String(value), got, min: start.min, max: start.max });
  };
  if (Number.isNaN(start.now)) throw new SfUiError('VALUE_NOT_SET', `${label} shows no number to move from (aria-valuenow: ${JSON.stringify(start.text)}), so no key was pressed: drag it with sf_drag`, { ...evidence, want: String(value), got: start.text });
  if (`${value ?? ''}`.trim() === '' || Number.isNaN(want) || want < start.min || want > start.max) await refuse(`takes a number from ${start.min} to ${start.max}, not "${value}"`);
  if (!same(start.holds, want)) await refuse(`takes no "${value}": the nearest it takes ${start.near.length > 1 ? 'are' : 'is'} ${start.near.join(' and ')}`);
  let got = start.now;
  const shows = (n, ms) => within(page, ms, async () => same(got = (await read()).now, n));
  const type = (n) => box.fill(String(n), { timeout });
  if (start.input) {
    await type(want);
    if (await shows(want, 500)) return;
    if (!start.said || !same(got, start.now)) {
      const held = got;
      await type(start.old);
      await refuse(`held ${held} when given ${want}`);
    }
    await box.evaluate((e, old) => { e.value = old; }, start.old, { timeout }); // the number it never showed
  } else if (same(got, want)) return;
  // Focused by the page's own focus(): LWC takes Playwright's, from its isolated world, for a Tab and skips a tabindex -1 box.
  const held = await box.evaluate((e) => { e.focus(); return e.matches(':focus'); }, null, { timeout });
  if (!held) await refuse('takes no focus, so no key reaches it');
  const end = Date.now() + timeout;
  const from = got;
  // The first key goes to the side with more room, so it moves a whole step; the other one, when a right-to-left page is at its end.
  let [key, back] = start.max - from >= from - start.min ? ['ArrowRight', 'ArrowLeft'] : ['ArrowLeft', 'ArrowRight'];
  const moves = async (k) => { await page.keyboard.press(k); return within(page, 1_000, async () => Math.abs((got = (await read()).now) - from) >= 1e-6); };
  if (!(await moves(key))) {
    [key, back] = [back, key];
    if (!(await moves(key))) {
      // The page wrote its number once and never again, so an input's own value is the one it holds.
      if (start.input) {
        await type(want);
        const held = Number((await read()).old);
        if (same(held, want)) return;
        await type(start.old);
        await refuse(`held ${held} when given ${want}`, true);
      }
      await refuse('takes neither a typed value nor its arrow keys');
    }
    // The second key's answer can be the first one's, come late: then the second one's is still to come.
    const seen = got;
    await page.waitForTimeout(1_500);
    if (!same((await read()).now, seen)) await refuse('answers its arrow keys more than 1 s late');
  }
  const step = got - from;
  const count = (want - got) / step;
  const whole = same(count, Math.round(count));
  const presses = whole ? Math.abs(Math.round(count)) : Math.ceil(Math.abs(count)); // the last one to an end can be short
  const on = count >= 0 ? key : back;
  let done = 0;
  // Back towards the first value, read after each key: until it shows it, passes it, stops, or the time is over.
  const reset = async () => {
    const until = Date.now() + BACK_MS;
    for (let last = NaN; Date.now() < until && !same(got, from) && !same(got, last) && !((last - from) * (got - from) < 0);) {
      last = got;
      await page.keyboard.press((from > got) === (step > 0) ? key : back);
      await within(page, 1_000, async () => !same(got = (await read()).now, last));
    }
  };
  if (!whole && !same(want, start.min) && !same(want, start.max)) {
    await reset();
    const near = [Math.floor, Math.ceil].map((f) => Number((from + f((want - from) / Math.abs(step)) * Math.abs(step)).toFixed(6))).filter((n) => n >= start.min && n <= start.max);
    await refuse(`moves by ${Number(Math.abs(step).toFixed(6))} a key from ${from}, so it cannot hold ${want}: give ${near.join(' or ')}, or drag it with sf_drag`);
  }
  if (presses > MAX_PRESSES) { await reset(); await refuse(`needs ${presses} arrow keys to reach ${want}, more than ${MAX_PRESSES}: drag it with sf_drag`); }
  while (done < presses && Date.now() < end) { await page.keyboard.press(on); done += 1; }
  if (await shows(want, 1_000)) return;
  const why = done < presses ? `ran out of time after ${done} of ${presses} arrow keys to ${want}` : `held ${got} after its arrow keys, not ${want}`;
  await reset();
  await refuse(why);
}

// A Lightning date, time or number box parses its text only once focus leaves it, then may drop it with the text
// still shown: such a box is left (a blur), and a component that then holds no value is VALUE_NOT_SET.
async function parsed(box, want, { label, timeout, ...evidence }) {
  const out = await box.evaluate(async (e) => {
    let host;
    for (let n = e; n && !host; n = n.parentNode || n.host) {
      if (['lightning-datepicker', 'lightning-timepicker'].includes(n.localName) || (n.localName === 'lightning-input' && n.type === 'number')) host = n;
    }
    if (!host) return null;
    e.blur();
    for (const end = Date.now() + 1_000; (host.value ?? '') === '' && Date.now() < end;) await new Promise((r) => setTimeout(r, 50));
    const root = e.getRootNode();
    const help = (e.getAttribute('aria-describedby') || '').split(/\s+/).map((id) => id && root.querySelector(`#${CSS.escape(id)}`)?.innerText?.trim()).filter(Boolean).join(' ');
    return { kept: host.value ?? '', got: e.value, help };
  }, null, { timeout });
  if (out && out.kept === '') {
    throw new SfUiError('VALUE_NOT_SET', `${label} holds no value once left: the component did not take "${want}"${out.help ? ` (${out.help})` : ''}`, { ...evidence, want, got: out.got, help: out.help || undefined });
  }
}

// Select what the box holds, then fill: a box that rewrites on focus ("10%" to "10") is selected after the rewrite, and
// the old value stays until the typed one replaces it (no empty value, which a slider or colour box refuses).
async function replaceText(box, value, { timeout } = {}) {
  await box.selectText({ timeout });
  await box.fill(value, { timeout });
}

// What a box holds now: a select's chosen label, an input's value, or a rich text editor's text (rich).
const boxValue = (box) => box.evaluate((e) => (e.localName === 'select' ? [e.selectedOptions[0]?.label ?? '', false]
  : ['input', 'textarea'].includes(e.localName) ? [e.value, false] : [e.innerText, true]));

// Read back before a blur formats it: a cut (maxlength) or refused value is VALUE_NOT_SET. A rich text editor's
// paragraphs read as blank lines, so its whitespace is compared as one space; CRLF is LF everywhere.
function readBack(want, got, { rich = false, label, ...evidence } = {}) {
  const as = (x) => (rich ? x.replace(/\s+/g, ' ').trim() : x.replace(/\r\n?/g, '\n'));
  if (as(got) !== as(want)) throw new SfUiError('VALUE_NOT_SET', `${label} holds "${got}", not "${want}"`, { ...evidence, want, got });
}

// Kinds whose box holds a number, typed by typeNumber.
const NUMBER = ['Double', 'Int', 'Long', 'Currency', 'Percent'];
// The number a box's lightning-input host holds, as text ('' when its text is no number); null: the box has no such host.
const hostNumber = (box, opts) => box.evaluate((e) => { for (let n = e; n; n = n.parentNode || n.host) if (n.localName === 'lightning-input') return String(n.value ?? ''); return null; }, null, opts);

// A value as a plain number text, its currency or percent sign and thousands groups dropped ($1,500.5 and 1 500.5 are
// 1500.5); null when it is none. No group starts with a zero: 0,500 is a half with a decimal comma, not 500.
const plainNumber = (value) => {
  const bare = String(value).replace(/[%\p{Sc}]/gu, '').trim().replace(/(?<=\d)[\s'’](?=\d{3}(?!\d))/g, '');
  const plain = bare.replace(/^([+-]?[1-9]\d{0,2})((?:,\d{3})+)(?=\.|$)/, (_, a, b) => a + b.replace(/,/g, ''));
  return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(plain) ? plain : null;
};

// Types a number in the running user's own format (1500.5 is 1500,5 for de_DE, which reads "1500.5" as 15005); the box
// must then hold the number asked for. It parses as it is typed in, so it is not left: that closes a list's cell editor.
// A text that is no number is typed as given, but not one with a digit beside a comma or a point (1500,5 or 1.5k): an
// en_US box reads 1500,5 as 15005, and a route must mean one number for every user.
async function typeNumber(box, value, { label, timeout, ...evidence } = {}) {
  const page = box.page();
  const want = plainNumber(value);
  if (want === null && /\d[.,]|[.,]\d/.test(String(value))) throw new SfUiError('VALUE_NOT_SET', `${label}: "${value}" can be read as two numbers; give it in digits with a decimal point, as 1500.5`, { ...evidence, value });
  const typed = want === null ? String(value) : want.replace('.', await page.evaluate(() => (window.$A && $A.get('$Locale.decimal')) || '.'));
  await replaceText(box, typed, { timeout });
  readBack(typed, (await boxValue(box))[0], { label, ...evidence, value });
  if (want === null) return;
  let got;
  const kept = await within(page, 1_000, async () => (got = await hostNumber(box, { timeout })) === null || (got !== '' && Number(got) === Number(want)));
  if (!kept) throw new SfUiError('VALUE_NOT_SET', `${label} read "${typed}" as ${got === '' ? 'no number' : `the number ${got}`}, not ${want}`, { ...evidence, value, typed, want, got });
}

// Waits for text to show (or, with gone, to leave) inside the scope: a spinner's label, a status line, a result.
// With any, for the first of several (a text, or a toast raised since the last action or page open), and says which.
const WAIT_MS = 30_000;
const GONE_MS = 3_000; // how long a gone looks for a text that was not there, which can still come late
const STAYS_MS = 3_000; // how long a text with stays must show on once it showed
const STAYS_MAX_MS = 2 * STAYS_MS; // the longest look for that, on a page slow to answer
const TOAST_TYPES = ['success', 'error', 'warning', 'info']; // what a toast condition can name; a toast can have another, such as other
const norm = (x) => (x || '').replace(/\s+/g, ' ').trim().toLowerCase();
// A page text as a wait matches it: any case, any white space, and a word edge on each side where the text has a letter or
// digit, so "Active" is not in "Inactive". A soft hyphen or zero-width space is skipped.
const LETTER = '[\\p{L}\\p{N}\\p{M}_]';
const UNSEEN = '[\\u200b\\u00ad]*';
// No space parts the words of these scripts, so their letters make no edge. The kana sound marks, as in ユーザー, belong to no script.
// Korean writes spaces but joins a particle to the end of a word: its letters make an edge before a word (승인 is not in 미승인), none after.
const UNSPACED = ['Han', 'Hiragana', 'Katakana', 'Thai', 'Lao', 'Khmer', 'Myanmar'].map((x) => `\\p{sc=${x}}`).join('') + '\\u3099\\u309a\\u30fc\\uff70\\uff9e\\uff9f';
const BEFORE = `(?![${UNSPACED}])${LETTER}`;
const AFTER = `(?![${UNSPACED}\\p{sc=Hangul}])${LETTER}`;
// A number is one word with its minus and its separators, so 5 is not in -5 or 2.5; of 100.00 the 100 is the same amount.
// Three zeros after a separator are a group (1,000); a minus stands after no letter or digit, unlike the one in 3-5.
const DIGIT = '\\p{Nd}';
const GROUP = `['\\u2019\\u00a0\\u202f](?=${DIGIT}{3}(?!${DIGIT}))`;
const MINUS = `(?<!${LETTER})[-\\u2212]\\p{Sc}?`;
// The start of a number up to here: only a run that is one number to its end, so not a date (31.12.2026), a version or a list
// (1,2,3). Groups of three, or as in 1,00,000, then one decimal part; 10,20 is one too, since a comma can be the decimal mark.
const GROUPED = [[',', '\\.'], ['\\.', ','], ["['\\u2019]", '[.,]'], ['[\\u00a0\\u202f]', '[.,]']].map(([by, point]) => `${DIGIT}{1,3}(?:${by}${DIGIT}{3})+(?:${point}${DIGIT}+)?`).join('|');
const WHOLE = `(?:${GROUPED}|${DIGIT}{1,2}(?:,${DIGIT}{2})+,${DIGIT}{3}(?:\\.${DIGIT}+)?|${DIGIT}+(?:[.,]${DIGIT}+)?)`;
const IN_NUMBER = `(?<!${DIGIT}(?:[.,]|${GROUP})?)(?=${WHOLE}(?!${DIGIT}|[.,]${DIGIT}|${GROUP}))(?:${DIGIT}|[.,](?=${DIGIT})|${GROUP})+`;
const ZEROS = `(?:0{1,2}|0{4,})(?!${DIGIT}|[.,]${DIGIT})`;
// whole: the text of an element from end to end, in the case given. 'line' finds it in the text of a page: a line.
const GAP = '[\\s\\u200b\\u00ad]*';
function wordsOf(text, { edges = true, whole = false } = {}) {
  const chars = [...`${text}`.replace(/[\u200b\u00ad]/g, '').replace(/\s+/g, ' ').trim()];
  const is = (kind, ch) => new RegExp(kind, 'u').test(ch);
  // Any other character goes in by its code: some, as ( and ?, have a meaning in a pattern, and an escape of the others is an error in one.
  const body = chars.map((ch) => (ch === ' ' ? `(?:${UNSEEN}\\s)+` : is(LETTER, ch) ? ch : `\\u{${ch.codePointAt(0).toString(16)}}`)).join(UNSEEN);
  if (whole) return new RegExp(whole === 'line' ? `(?<![^\\n\\t])${GAP}${body}${GAP}(?![^\\n\\t])` : `^${GAP}${body}${GAP}$`, 'u');
  if (!edges) return new RegExp(body, 'iu');
  const amount = chars.join('').match(/^[-\u2212]?\p{Sc}?\p{Nd}/u)?.[0]; // it starts with a number
  const before = `${is(BEFORE, chars[0]) ? `(?<!${BEFORE}${UNSEEN})` : ''}${amount ? (/^[-\u2212]/.test(amount) ? `(?<!${LETTER})` : `(?<!${MINUS}|${IN_NUMBER})`) : ''}`;
  const after = `${is(AFTER, chars.at(-1)) ? `(?!${UNSEEN}${AFTER})` : ''}${is(DIGIT, chars.at(-1)) ? `(?!(?<=${IN_NUMBER})(?:[.,](?!${ZEROS})${DIGIT}|${GROUP}))` : ''}`;
  return new RegExp(`${before}${body}${after}`, 'iu');
}
// The text of the element that matched, one line of FOUND_MAX characters at most round the match. A cut starts at a space
// or a letter of an unspaced script, so no token loses the start that redact knows it by.
const FOUND_MAX = 200;
function foundIn(said, re) {
  const text = said.replace(/\s+/g, ' ').trim();
  if (text.length <= FOUND_MAX) return text;
  const at = text.search(re);
  const start = at > 60 ? text.slice(at - 60, at).search(new RegExp(`(?<= )|[${UNSPACED}]`, 'u')) : -1;
  const from = at <= 60 ? 0 : start < 0 ? at : at - 60 + start;
  return `${from ? '…' : ''}${text.slice(from, from + FOUND_MAX)}${from + FOUND_MAX < text.length ? '…' : ''}`;
}
// The conditions a wait names, checked; a route checks them before its first step too.
function conditions({ text, gone = false, exact = false, stays = false, any }) {
  if (stays && (any || gone)) throw new SfUiError('BAD_ARGS', 'stays is for one text that shows: it does not go with gone or any', { text, gone, stays, any });
  const conds = any || [{ text, gone, exact }];
  if ((any && (text != null || gone || exact)) || !conds.length || conds.some((c) => (c.text == null) === (c.toast == null))) {
    throw new SfUiError('BAD_ARGS', 'give text or any (gone and exact go inside each any condition), and each condition a text or a toast, not both', { text, gone, exact, any });
  }
  if (conds.some((c) => c.toast != null && c.gone)) throw new SfUiError('BAD_ARGS', 'gone is for text, not a toast', { any });
  if (conds.some((c) => c.toast != null && c.exact)) throw new SfUiError('BAD_ARGS', 'exact is for text, not a toast', { any });
  if (conds.some((c) => c.toast == null && c.type)) throw new SfUiError('BAD_ARGS', 'type is for a toast, not text', { any });
  if (conds.some((c) => !norm(c.text ?? c.toast))) throw new SfUiError('BAD_ARGS', 'an empty text or toast matches everything: give the words to wait for', { text, any });
  return conds;
}
// The toasts raised since the last action or page open that hold a condition.
const toastsFor = (page, c) => raised(page).filter((t) => (!c.type || norm(t.type) === c.type) && [t.title, t.message].some((x) => norm(x).includes(norm(c.toast))));
// A covered read of a text that no user sees: hidden by the box around its slot, with nothing drawn, or cut to nothing, or in part, by a collapsed box.
const unseen = (r) => !!r && (!!r.hidden || !!r.cut || (!r.checked && r.clipped));
// stop ends it early with nothing: another page met the condition first.
async function waitFor(scope, { text, gone = false, exact = false, stays = false, any, timeout = WAIT_MS, stop = () => false } = {}) {
  const conds = conditions({ text, gone, exact, stays, any });
  const patterns = conds.map((c) => (c.text == null ? {} : { words: wordsOf(c.text, { whole: !!c.exact }), find: new RegExp(wordsOf(c.text, { edges: !c.exact }), 'giu'), exact: c.exact, gone: c.gone }));
  const page = typeof scope.page === 'function' ? scope.page() : scope;
  // gone = no visible match left, not just the first. Polled 100 ms apart; a count mid-navigation reads 0, a closed page throws.
  // A text in the DOM but covered does not hold; covers keeps what covered it as of the last poll.
  const covers = new Map(); // condition index -> covered list, empty when every copy was hidden
  const seenOnce = new Set(); // gone conditions with an uncollapsed visible match on some poll: a gone without one can still come
  const unread = new Set(); // text conditions in the DOM whose cover no read reached on the last poll, none seen before
  const t0 = Date.now();
  let end = t0 + timeout; // before holds, which reads it for the time left; stay moves it
  const leftOf = () => Math.max(250, end - Date.now());
  // What a read of the page answers in the time left, null when a blocked page gives none.
  const answer = (reading) => inTime(reading, leftOf(), null);
  // One copy's cover read; null when it was late or a navigation took it.
  const readCopy = (shown, i, scroll, want) => {
    const left = leftOf();
    // The in-page wait for an earlier read is half the race, so the read itself still runs inside it.
    return answer(shown.nth(i).evaluate(layerRead(), { covered: true, scroll, want, budget: Math.min(1_000, left) / 2 }, { timeout: Math.min(1_000, left) }))
      .catch((e) => { if (e?.name !== 'TimeoutError' && !lost(e)) throw e; return null; });
  };
  // The document a count ran in, read before and after it: a 0 read while a navigation swapped it is not a 0.
  const docOf = () => answer(page.evaluate(() => (window.__sfUiDoc ??= Math.random()))).catch(() => null);
  const rootOf = () => (typeof scope.page === 'function' ? scope : scope.locator('body'));
  // The snapshot of an error, '' while the page is still blocked; a count that fails tells nothing of that.
  // After a text that left with its dialog or component, the page: the scope draws nothing more.
  const shot = async () => { const n = await answer((async () => rootOf().count())()).catch(() => 0); return n === null ? '' : snapshot(staying && !n ? page : scope); };
  // The copies of a text, marked in one read: the deepest elements that draw it (for exact, all of their text), and the boxes that hold it, but one
  // typed in (typed) only for a gone, once the page wrote in it. ponytail: read on every poll; measured 6 ms on a 7k-node page. Throttle if a page costs more.
  const copies = async ({ find, words, exact: whole, gone: leaves }) => {
    const m = `${(marks += 1)}`;
    const root = rootOf();
    const mark = composed((r, [re, all, k, leaves]) => {
      const { text, at, nodes, boxes } = drawnOf(r);
      let [copies, held, typed] = [0, 0, false]; // held: those in a box
      for (const { index: from, 0: { length } } of text.matchAll(re)) {
        const holds = (e) => e.nodeType === 1 && e.localName !== 'slot' && at.get(e)?.[0] <= from && at.get(e)[1] >= from + length;
        let [e] = nodes.findLast(([, start]) => start <= from);
        while (e && !holds(e)) e = parentOf(e);
        e ||= r;
        if (!all || all.test(text.slice(...at.get(e)))) { e.setAttribute('data-sf-ui-text', k); copies += 1; }
      }
      for (const [e, holds, own] of boxes) {
        const n = all ? Number(all.test(holds)) : [...holds.matchAll(re)].length;
        if (n && own && !(leaves && own === 'changed')) typed = true;
        else if (n) { e.setAttribute('data-sf-ui-text', k); held += n; }
      }
      return { copies: copies + held, held, typed };
    });
    // Not evaluateAll, which looks for the scope in the page's own world, where synthetic shadow hides some elements.
    let read = null;
    while (!read) { // a scope that leaves between the count and the read is counted again
      const there = await answer(root.count());
      if (!there) return [null, there];
      read = await answer(root.evaluate(mark, [find, whole && words, m, leaves], { timeout: 1_000 }).catch((e) => { if (e.name === 'TimeoutError') return null; if (!lost(e) || /closed/i.test(e.message)) throw e; return 'lost'; }));
      if (read === 'lost') return [null, 0]; // a navigation took the page
      if (!read && Date.now() >= end) return [null, null]; // a busy page answered no read in time
    }
    // The mark can be on the scope itself, which locator() does not look at.
    const shown = root.locator(`[data-sf-ui-text="${m}"]`).or(root.locator(`xpath=self::*[@data-sf-ui-text="${m}"]`)).locator('visible=true');
    return [shown, await answer(shown.count()), read];
  };
  const began = scope; // a gone is asked of the dialog the wait began in
  const unshown = new Map(); // text condition's index -> its copies in the part on the last poll, those of them in a box, and if a typed box holds it too; a gone that holds judged none to show
  const saw = (c, r) => { // a later gone in this session is not of a text never seen, and before the next action it is of one that was there
    const text = r?.said || c.text;
    remember(page.context?.(), text);
    if (!showed.has(page)) showed.set(page, []);
    const box = !!r?.box;
    if (!showed.get(page).some((x) => x.text === text && x.scope === began && x.box === box)) showed.get(page).push({ text, scope: began, box, at: partOf(page, began).catch(() => ({})) });
  };
  let blocked = false; // a read used up the time: the texts after it are not read
  let staying = false; // the text showed, and stay looks on: in the same dialog, and at which document each count ran in
  let swapped = false; // the last 0 of a gone or a stay was counted while the document was replaced
  // What it gives is true or, for a text that shows, what met it: the text of that element, and if only a box did.
  const holds = async (c, index) => {
    const { words } = patterns[index];
    if (c.toast != null) return toastsFor(page, c).length > 0;
    if (blocked) return false;
    if (began.newer && !staying) scope = c.gone ? began : (await answer(began.newer())) || began;
    const doc = (c.gone || staying) && (await docOf());
    const [shown, n, inPart = { copies: 0, held: 0 }] = await copies(patterns[index]);
    blocked = n === null;
    if (blocked) return false; // says neither shown nor gone, so what the polls before it saw stands
    unshown.set(index, inPart);
    unread.delete(index);
    if (n === 0) { covers.delete(index); swapped = doc === null || (doc !== false && doc !== (await docOf())); return !!c.gone && !swapped; }
    if (c.gone) { // gone once every copy is collapsed, as shown reads them; a lost read or an 11th copy is still there
      covers.delete(index);
      let [i, r] = [0, null];
      while (i < Math.min(n, 10) && unseen((r = await readCopy(shown, i, false, words)))) i++;
      if (i < Math.min(n, 10) && r && !r.detached) { seenOnce.add(index); saw(c, r); } // a stop at an uncollapsed copy; a lost read, a copy removed mid-read or an unread 11th is none
      return i >= n;
    }
    // Up to 10 copies, stopping at the first painted (ponytail: an 11th behind ten covered ones reads covered). A copy past the
    // time left, or one whose read came back empty (gone, lost, timed out), cuts the poll: it keeps the last covers, or is unread.
    let list = [];
    let cut = false; // copies left unread (the deadline, or a read that timed out): the covers so far do not speak for them
    let clipped = false;
    let boxed = null; // the read of the first box that shows it, for when no other copy does
    const met = (r) => { covers.delete(index); return { ...(r.said && { found: foundIn(r.said, words) }), ...(r.box && { inBox: true, ...(r.maybeUnsaved && { maybeUnsaved: true }) }) }; };
    for (let i = 0; i < Math.min(n, 10); i++) {
      if (i && !boxed && Date.now() >= end) { cut = true; break; } // the first copy is always read; past the deadline a later one only to look past a box
      const r = await readCopy(shown, i, true, words);
      if (!r || r.detached) { cut = true; continue; } // lost, timed out or removed before the read: unread, as past the deadline
      if (unseen(r)) { clipped = true; continue; } // not shown
      saw(c, r); // covered or not
      if (r.covered.length < r.checked || !r.checked) { if (!r.box) return met(r); if (!boxed || (boxed.maybeUnsaved && !r.maybeUnsaved)) boxed = r; continue; }
      list = list.concat(r.covered);
    }
    if (boxed) return met(boxed);
    // An earlier complete poll's covers stand; its hidden copies only beside one that this poll read as hidden, and none as covered.
    if (cut) { if (!covers.has(index) || (!covers.get(index).length && (!clipped || list.length))) unread.add(index); }
    else if (list.length) covers.set(index, list);
    else if (clipped) covers.set(index, []);
    else if (!covers.has(index)) unread.add(index);
    return false;
  };
  // A document swap reads as gone for a moment, so gone holds only on two polls in a row, seen at the first.
  // Every condition is checked each poll; the first to hold wins, and on the same poll the lower index.
  const first = new Map(); // condition's index -> { seen, poll } of a gone's first zero, or of the first sight of a box that waits for GONE_MS
  // The type of the toast that met the condition: error only when no other toast met it.
  const typeOf = (c) => { const types = c.toast == null ? [] : toastsFor(page, c).map((t) => norm(t.type)); return types.find((x) => x !== 'error') ?? types[0]; };
  const wents = new Map(); // gone condition's index -> whether the last action took its text away, read once
  const went = async (c, index) => { if (!wents.has(index)) wents.set(index, await inTime(wentSince(page, c, began), 2_500, false)); return wents.get(index); };
  const done = async (h) => ({ ...(any ? { matched: { index: h.index, ...h.c, ...(typeOf(h.c) && { type: typeOf(h.c) }) }, toasts: raised(page) } : {}), ...h.proof, ...(h.c.gone && !seenOnce.has(h.index) && !(await went(h.c, h.index)) && await neverSeen(page, h.c, unshown.get(h.index).copies)), [AT]: { seen: h.seen } });
  // Looks on at a text that showed, past the time limit too, until a poll begun STAYS_MS later tells. One poll without it is no
  // leaving, two in a row are; one that the page did not answer, or that a document swap crossed, says neither. Gives the last proof.
  const stay = async ({ c, index, seen, proof }) => {
    const [from, over, was] = [Date.parse(seen), Date.parse(seen) + STAYS_MS, page.url()];
    [staying, blocked, end] = [true, false, from + STAYS_MAX_MS];
    let left = null; // the first of the polls in a row without it
    let asked = from;
    while (!blocked && Date.now() < end) {
      const rest = asked < over ? Math.max(0, over - Date.now()) : 100;
      await new Promise((r) => setTimeout(r, Math.min(100, rest)));
      covers.clear();
      unread.clear();
      swapped = false;
      asked = Date.now();
      const at = page.url();
      const movedTo = !require('./nav').samePage(at, was) && at;
      const still = !movedTo && await holds(c, index);
      if (still) { proof = still; if (asked >= over) return proof; left = null; continue; }
      if (unread.size) left = null; // it is in the page
      if (!movedTo && (blocked || swapped || unread.size)) continue;
      const again = !!left;
      left ??= { at: Math.min(asked, over), cover: covers.get(index)?.[0] };
      if (!again && !movedTo) continue;
      const [ms, by] = [left.at - from, left.cover?.top];
      throw new SfUiError('TEXT_LEFT', `"${text}"${exact ? ' (exact)' : ''} showed, but ${movedTo ? `the page moved to ${movedTo}` : by ? `${by.tag}${by.label ? ` (${by.label})` : ''} covered it` : 'left'} after ${ms} ms: with stays it must still show there after ${STAYS_MS} ms`,
        { text, ...(exact && { exact }), seen, left: new Date(left.at).toISOString(), afterMs: ms, ...(movedTo ? { movedTo } : by && { coveredBy: by }), snapshot: await shot() });
    }
    if (unread.size) return { ...proof, coverUnchecked: true };
    throw new SfUiError('TIMEOUT', `"${text}"${exact ? ' (exact)' : ''} showed, but the page did not answer in time to say if it stayed for ${STAYS_MS} ms`, { text, stays, ...(exact && { exact }), seen, timeout, snapshot: await shot() });
  };
  let held = null; // the winner of the last poll, kept one poll while a lower-index gone on that poll confirms
  let late = false;
  let looking = []; // what held on the last poll that read it, but waits for more until GONE_MS: a gone whose text never came, a box that may be unsaved
  for (let poll = 0; ; poll++) {
    if (stop()) return undefined;
    const before = looking;
    looking = [];
    const hits = held ? [held] : [];
    let pendingBelow = Infinity; // lowest index of a gone whose first zero is this poll
    const asked = Date.now(); // one for the poll, so that the looks of a gone and of a box end on the same one
    for (const [index, c] of conds.entries()) {
      const proof = await holds(c, index);
      if (!proof) { first.delete(index); if (blocked) looking.push(...before.filter((h) => h.index === index)); continue; }
      const now = new Date().toISOString();
      if (c.gone && !first.has(index)) { first.set(index, { seen: now, poll }); pendingBelow = Math.min(pendingBelow, index); continue; }
      const doubted = !stays && proof.maybeUnsaved; // with stays, stay looks on by itself
      if (doubted && !first.has(index)) first.set(index, { seen: now, poll });
      const hit = { index, c, proof, ...((c.gone || doubted) ? first.get(index) : { seen: now, poll }) };
      // Gone at once only for a text that was there; any other can still come, so its absence holds from GONE_MS on. So does a
      // box that may be unsaved: until then the page can draw the text, lock the box, or open a refused form again.
      if (asked < t0 + GONE_MS && (c.gone ? !seenOnce.has(index) && !(await went(c, index)) : doubted)) looking.push(hit);
      else hits.push(hit);
    }
    const best = hits.sort((x, y) => x.poll - y.poll || x.index - y.index)[0];
    if (best && (best.poll < poll || pendingBelow > best.index)) return done(stays ? { ...best, proof: await stay(best) } : best);
    held = best || null;
    // One poll past the deadline at most: a gone seen once gets its second poll, but alternating gones cannot extend it.
    if (Date.now() >= end) { if (late || !conds.some((c, i) => c.gone && first.has(i))) break; late = true; }
    await new Promise((r) => setTimeout(r, 100));
  }
  if (held) return done(held); // a hold on the extra deadline poll still held in time
  if (looking.length) return { ...await done(looking[0]), ...(looking[0].c.gone && { cutShort: true }) };
  // A busy page can lose every read of a text's cover: the text in the DOM is shown, as before the check, and says so.
  const blind = Math.min(...unread);
  if (unread.size) {
    const { copies: all, held } = unshown.get(blind);
    const box = held > 0 && held === all;
    saw(conds[blind], { box });
    const hit = { index: blind, c: conds[blind], seen: new Date().toISOString(), proof: { coverUnchecked: true, ...(box && { inBox: true, maybeUnsaved: true }) } }; // no read of the box says that it is saved
    return done(stays ? { ...hit, proof: await stay(hit) } : hit);
  }
  const covered = [...covers].filter(([, c]) => c.length);
  if (covered.length) {
    const list = covered.map(([i, c]) => ({ index: i, text: conds[i].text, top: c[0].top }));
    const by = (t) => `${t.tag}${t.label ? ` (${t.label})` : ''}`;
    throw new SfUiError('TEXT_COVERED', list.map((c) => `"${c.text}" is on the page but covered by ${by(c.top)}`).join('; '), { reason: 'covered', covered: list, ...(any && { conditions: conds, toasts: raised(page) }), snapshot: await shot() });
  }
  const typed = conds.filter((c, i) => !c.gone && unshown.get(i)?.typed && !unshown.get(i).copies).map((c) => `"${c.text}"`);
  const note = typed.length ? `: only a box that this session typed in holds ${typed.join(', ')}, which proves no save: read the value with sf_api or sf_assert_field` : '';
  if (!any) throw new SfUiError('TIMEOUT', `"${text}"${exact ? ' (exact)' : ''} did not ${gone ? 'go' : 'show'} within ${timeout} ms${note}`, { text, gone, ...(exact && { exact }), timeout, snapshot: await shot() });
  const what = conds.map((c) => (c.toast != null ? `a toast with "${c.toast}"${c.type ? ` of type ${c.type}` : ''}` : `"${c.text}"${c.exact ? ' (exact)' : ''} to ${c.gone ? 'go' : 'show'}`));
  throw new SfUiError('TIMEOUT', `none of ${what.join(', ')} within ${timeout} ms${note}`, { conditions: conds, timeout, toasts: raised(page), snapshot: await shot() });
}

module.exports = { SECRET, lost, near, coverOver, click, hover, oneAim, MAX_MEASURED, bySelector, knowCustomHome, press, tabTo, refuseTabKey, fill, within, openRich, richGroup, replaceText, boxValue, readBack, NUMBER, hostNumber, plainNumber, typeNumber, WAIT_MS, GONE_MS, STAYS_MS, STAYS_MAX_MS, TOAST_TYPES, conditions, waitFor, toasts, armToasts, readPage, forgetTexts, recordToasts, raised, mainOf, ariaOf, snapshot, marked, cut, DIALOG_MAX, resolve, rowsOf, newContext };
