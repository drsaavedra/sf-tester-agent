'use strict';

// Files go in the way the OS file picker hands them over: set on one file input inside a scope (a component
// host, a modal, a related list), hidden or not, so the component's own upload handling runs.
// ponytail: drop-only zones with no file input (an ondrop handler alone) are not reached.
const { SfUiError, AT } = require('./errors');
const { requireEnglish } = require('./session');
const { armToasts, coverOver } = require('./act');

const UPLOAD_REQUEST = /FileUploadAction|\/chatter\/handlers\/file\/body/;

// Each place a file goes in, with its name as its label shows it: lightning-input names its own label first, then the drop
// zone's text; with no label the browser's own button text. LWC refuses getElementById on a shadow root.
const reader = (el) => {
  // list: in the action bar that Lightning gives a related list, whose upload always opens the dialog.
  if (el.localName !== 'input') return { input: false, shown: true, name: el.textContent.trim(), list: !!el.closest('.forceActionsContainer') };
  const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => id && el.getRootNode().querySelector(`[id="${CSS.escape(id)}"]`)?.textContent);
  const name = [...by, el.getAttribute('aria-label'), el.labels?.[0]?.textContent].map((x) => (x || '').replace(/\s+/g, ' ').trim()).find(Boolean) || 'Choose File';
  return { input: true, shown: !el.labels?.[0] || el.labels[0].getClientRects().length > 0, name };
};
// One by one: evaluateAll on an or() of locators gives nothing in a page where LWC patches the DOM. One that cannot be read
// (the page redraws, or is busy) starts the read again; left out, it would move the nth to another input.
async function read(all, until = 0) {
  for (const end = Math.max(until, Date.now() + 5_000); ;) {
    const got = await Promise.all((await all.all()).map((at) => at.evaluate(reader, null, { timeout: 2_000 }).then((x) => ({ ...x, at }), (error) => ({ error }))));
    const failed = got.find((x) => x.error)?.error;
    if (!failed) return got;
    if (failed.name !== 'TimeoutError' || Date.now() >= end) throw failed;
  }
}

// Where the call means: the one file input, the one with that label or accessible name, or the nth. A related list that holds
// a file hides its drop zone, and its View All page has none: there it is the Upload Files button, which opens the picker too.
async function pick(s, scope, { name, nth }) {
  const end = Date.now() + 10_000;
  const inputs = scope.locator('input[type=file]');
  const add = scope.getByRole('button', { name: 'Add Files', exact: true });
  const all = inputs.or(scope.getByRole('button', { name: 'Upload Files', exact: true }));
  // Playwright gives a file input the role button.
  const named = name == null ? all : all.and(scope.getByRole('button', { name, exact: true, includeHidden: true }).or(scope.getByLabel(name, { exact: true })));
  // Lists render late. On a whole page an input can come after a list's button, so there only an input ends the wait.
  const whole = scope === s.page && !/\/related\/\w+\/view/.test(s.page.url());
  await (name != null ? named : whole ? inputs : all.or(add)).first().waitFor({ state: 'attached', timeout: 10_000 }).catch(() => {});
  let found, shown;
  // Inputs can render one after another, and a label can show late, so the nth and a hidden one are waited for.
  for (;;) {
    found = await read(named, end);
    shown = found.filter((x) => x.shown);
    if (shown.length >= (nth || 1) || (!nth && !found.length) || Date.now() >= end) break;
    await s.page.waitForTimeout(200);
  }
  const only = found.filter((x) => x.input);
  if (name == null && !nth && only.length === 1 && only[0].shown) return { input: inputs };
  if (nth ? shown.length >= nth : shown.length === 1) { const x = shown[(nth || 1) - 1]; return x.input ? { input: x.at } : { button: x.at, list: x.list }; }
  const here = (await read(all)).filter((x) => x.shown).map((x) => x.name);
  const count = shown.length;
  const list = here.map((x) => `"${x}"`).join(', ');
  const hidden = found.filter((x) => !x.shown).map((x) => `"${x.name}"`);
  const way = hidden.length ? `; ${hidden.join(', ')} is there, but its label is hidden`
    : !here.length && (await add.count()) ? '; this Files list takes one through its dialog: sf_click "Add Files", then sf_upload_file with inModal' : '';
  if (name == null && !nth) throw new SfUiError('NO_SINGLE_FILE_INPUT', `expected one file input in the scope, found ${count}${count ? `: ${list}; give name or nth` : ''}${way}`, { count, inputs: here });
  throw new SfUiError(count && !nth ? 'AMBIGUOUS' : 'NOT_FOUND', `${count} file inputs${name == null ? '' : ` named "${name}"`}${count && nth ? `, so no number ${nth}` : ''}; in the scope: ${list || 'none'}${way}`, { name, nth, count, inputs: here });
}

async function upload(s, scope, paths, { name, nth, timeout = 60_000 } = {}) {
  await requireEnglish(s);
  const { input, button, list } = await pick(s, scope, { name, nth });
  await armToasts(s.page); // the toasts an upload raises, not the last click's, so a wait after it sees only these
  // The uploader asks for its config, then posts the file: either says a dialog is coming, however late (16 s seen on a busy org).
  // Heard from the click on, and counted up to 5 s after the file is set, however long the chooser took.
  let sent = false;
  const heard = (r) => { if (UPLOAD_REQUEST.test(r.url())) sent = true; };
  s.page.on('request', heard);
  // lightning-file-upload and the Files lists store the file, then wait in an "Upload Files" dialog for Done.
  const dialog = s.page.getByRole('dialog', { name: 'Upload Files', exact: true });
  let at, shown;
  try {
    // Setting the input directly left the file unlinked to the record in 3 of 6 runs; a click on its label
    // and the file chooser linked 8 of 8. ponytail: an input with no label falls back to the direct set.
    const label = button || (await input.evaluateHandle((el) => (el.labels && el.labels[0]) || null)).asElement();
    if (label) {
      const [chooser] = await Promise.all([s.page.waitForEvent('filechooser', { timeout }).catch((e) => {
        throw e.name === 'TimeoutError' ? new SfUiError('NO_FILE_PICKER', `the press on the uploader opened no file picker within ${timeout / 1000} s, so it took no file`, { timeout }) : e;
      }), label.click({ timeout: Math.min(timeout / 2, 30_000) }).catch(async (e) => {
        const over = await coverOver(label, e);
        throw over ? new SfUiError('UPLOAD_COVERED', `the uploader is covered by ${over}, so it took no file: close or wait out what covers it, then upload again`, { over }) : e;
      })]);
      await chooser.setFiles(paths);
    } else {
      await input.setInputFiles(paths);
    }
    at = { fileSet: new Date().toISOString() };
    // ponytail: a refused file (empty) sends no request, so its dialog counts only if it shows within 5 s.
    shown = await dialog.waitFor({ timeout: 5_000 }).then(() => true, () => false);
  } finally {
    s.page.off('request', heard); // also when the chooser never opened
  }
  if (!shown && !sent) {
    // An input holds its file, and a component's own button answers on the page; a related list's says it in the dialog alone.
    if (list) throw Object.assign(new SfUiError('UPLOAD_FAILED', 'Upload Files took the file, but no Upload Files dialog opened, so nothing shows it was stored', { count: null, alerts: [], closed: false }), { [AT]: at });
    return { dialog: false, unconfirmed: 'no Upload Files dialog and no request of Lightning\'s own uploader was seen; a file sent any other way (Apex) is not heard: read on the page whether it took the file', [AT]: at };
  }
  try {
    // Done turns on once every file is stored; a failed file shows an alert and a Got It button instead.
    const done = dialog.getByRole('button', { name: 'Done', exact: true, disabled: false });
    await done.or(dialog.getByRole('alert')).first().waitFor({ timeout });
    const alerts = await dialog.getByRole('alert').allInnerTexts();
    const [count, uploaded, of] = (await dialog.innerText()).match(/(\d+) of (\d+) files? uploaded/) || [];
    if (alerts.length || !count || uploaded !== of) {
      // Lightning hides div.viewport about 0.5 s after the dialog shows; a close before that leaves the page hidden for good.
      const viewport = await s.page.locator('div.viewport').count().then((n) => (!n ? 'no viewport' : s.page.locator('div.viewport[aria-hidden="true"]').first()
        .waitFor({ state: 'attached', timeout: 3_000 }).then(() => 'hidden'))).catch((e) => (e.name === 'TimeoutError' ? 'not hidden in 3 s' : `unread: ${e.message}`));
      const close = dialog.getByRole('button', { name: /^(Done|Got It)$/, disabled: false }).first();
      const closed = await close.click({ timeout: 5_000 }).then(() => dialog.waitFor({ state: 'hidden', timeout: 5_000 })).then(() => true, () => false);
      throw new SfUiError('UPLOAD_FAILED', `the Upload Files dialog says ${count || 'no count'}${alerts.length ? `: ${alerts.join('; ')}` : ''}`, { count: count || null, alerts, closed, viewport });
    }
    await done.click({ timeout });
    at.done = new Date().toISOString();
    await dialog.waitFor({ state: 'hidden', timeout });
  } catch (e) {
    e[AT] = at; // the file was set, so a failed Done still says when
    throw e;
  }
  return { dialog: true, [AT]: at };
}

module.exports = { upload };
