'use strict';

// files.upload into the probe component's own lightning-file-upload: the file must exist, be linked to the
// record, the "Upload Files" dialog must be gone (only Done closes it), and the component must have heard it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { lwc, files, api, act, modal, nav, AT } = require('..');
const { auth, env, skip, account, probe, localPage, startSession } = require('./helpers');
const A = require('../src/anchors');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('files', { skip, timeout: 300_000 }, async (t) => {
  const s = await startSession(t, auth(env.org));
  const query = async (q) => (await api.call(s, `/query?q=${encodeURIComponent(q)}`, { as: 'admin' })).records;
  const id = await probe(s, t);
  const pngFile = (title) => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-')), `${title}.png`);
    fs.writeFileSync(file, PNG);
    return file;
  };

  await t.test('upload goes through the component, links the file to the record and closes the dialog', async () => {
    const title = `sf-ui-files-${Date.now()}`;
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-')), `${title}.png`);
    fs.writeFileSync(file, PNG);
    const versions = () => query(`SELECT ContentDocumentId FROM ContentVersion WHERE Title = '${title}'`);
    t.after(async () => { for (const v of await versions()) await api.call(s, `/sobjects/ContentDocument/${v.ContentDocumentId}`, { method: 'DELETE', as: 'admin' }); });
    const host = await lwc.scope(s, id, 'sfUiProbe');
    const before = new Date().toISOString();
    const r = await files.upload(s, host, file);
    const after = new Date().toISOString();
    assert.equal(r.dialog, true);
    assert.ok([before, r[AT].fileSet, r[AT].done, after].every((x, i, a) => /Z$/.test(x) && (!i || a[i - 1] < x)), JSON.stringify({ before, at: r[AT], after }));
    assert.equal(await s.page.getByRole('dialog', { name: 'Upload Files', exact: true }).isVisible(), false);
    await host.getByText(`Uploaded ${title}.png`).waitFor({ timeout: 15_000 });
    const [version] = await versions();
    assert.ok(version, `no ContentVersion titled ${title}`);
    const links = await query(`SELECT LinkedEntityId FROM ContentDocumentLink WHERE ContentDocumentId = '${version.ContentDocumentId}'`);
    assert.ok(links.some((l) => l.LinkedEntityId.slice(0, 15) === id.slice(0, 15)), JSON.stringify(links));
  });

  await t.test('an empty file the dialog refuses is UPLOAD_FAILED with its alert, and the dialog is closed', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-')), 'sf-ui-empty.png');
    fs.writeFileSync(file, '');
    const e = await files.upload(s, await lwc.scope(s, id, 'sfUiProbe'), file).then(() => null, (x) => x);
    assert.equal(e?.code, 'UPLOAD_FAILED', String(e));
    assert.deepEqual([e.evidence.count, e.evidence.alerts, e.evidence.closed], ['0 of 1 file uploaded', ['File is empty (0 byte)'], true]);
    assert.equal(await s.page.getByRole('dialog', { name: 'Upload Files', exact: true }).isVisible(), false);
    // A close before Lightning finished opening this second dialog left div.viewport aria-hidden: no role query worked.
    await s.page.waitForTimeout(2_000);
    assert.equal(await s.page.locator('div.viewport[aria-hidden="true"]').count(), 0, 'the page is not left hidden');
    assert.ok(await s.page.getByRole('tab').count() > 0, 'a role query finds the tabs');
  });

  await t.test('upload refuses a scope without exactly one file control', async () => {
    await assert.rejects(files.upload(s, s.page.locator(A.highlights), __filename), (e) => e.code === 'NO_SINGLE_FILE_INPUT' && e.evidence.count === 0);
  });

  await t.test('upload into a plain file box returns without a dialog and the component gets the file', async () => {
    const host = await lwc.scope(s, id, 'sfUiProbe');
    await act.click(host, { name: 'Open dialog' });
    const m = await modal.find(s);
    try {
      const r = await files.upload(s, m, pngFile('sf-ui-plain'));
      assert.deepEqual([r.dialog, Object.keys(r[AT])], [false, ['fileSet']]);
      await m.getByText('Picked file sf-ui-plain.png').waitFor({ timeout: 15_000 });
    } finally {
      await act.click(m, { name: 'Done with dialog' });
    }
  });

  await t.test('upload into a file input with no label sets it directly', async () => {
    const host = await lwc.scope(s, id, 'sfUiTabbed');
    await files.upload(s, host, pngFile('sf-ui-bare'));
    await host.getByText('Got file sf-ui-bare.png').waitFor({ timeout: 15_000 });
  });

  await t.test('upload picks one of two lightning-inputs by its label, and the other stays empty', async () => {
    await s.page.goto(`${s.origin}/lightning/cmp/c__sfUiTwoFiles`);
    const host = s.page.locator('c-sf-ui-two-files');
    const e = await files.upload(s, host, pngFile('sf-ui-none')).then(() => null, (x) => x);
    assert.deepEqual([e?.code, e?.evidence.inputs], ['NO_SINGLE_FILE_INPUT', ['Contract', 'Invoice']], String(e));
    await files.upload(s, host, pngFile('sf-ui-invoice'), { name: 'Invoice' });
    await host.getByText('Invoice file sf-ui-invoice.png').waitFor({ timeout: 15_000 });
    assert.equal(await host.getByText(/^Contract file/).count(), 0);
  });

  await t.test('upload finds both inputs of two components on one record page, and picks one by name', async () => {
    const tabbed = await lwc.scope(s, id, 'sfUiTabbed');
    const e = await files.upload(s, s.page, pngFile('sf-ui-none')).then(() => null, (x) => x);
    assert.deepEqual([e?.code, [...(e?.evidence.inputs || [])].sort()], ['NO_SINGLE_FILE_INPUT', ['Attach', 'Choose File']], String(e));
    await files.upload(s, s.page, pngFile('sf-ui-page'), { name: 'Choose File' });
    await tabbed.getByText('Got file sf-ui-page.png').waitFor({ timeout: 15_000 });
  });

  await t.test('upload into Notes & Attachments that holds a file links the next ones, from the record page and from View All', async () => {
    let acct;
    const linked = async () => (await query(`SELECT ContentDocumentId, ContentDocument.Title FROM ContentDocumentLink WHERE LinkedEntityId = '${acct}'`)).map((l) => [l.ContentDocument.Title, l.ContentDocumentId]);
    t.after(async () => { for (const [, doc] of await linked()) await api.call(s, `/sobjects/ContentDocument/${doc}`, { method: 'DELETE', as: 'admin' }); }); // before the account's own delete, which drops the links
    acct = await account(s, t);
    await lwc.onRecord(s, acct);
    await files.upload(s, s.page, pngFile('sf-ui-na-1'));
    await s.page.reload();
    await s.page.getByRole('button', { name: 'Upload Files', exact: true }).waitFor({ timeout: 30_000 });
    assert.equal((await files.upload(s, s.page, pngFile('sf-ui-na-2'))).dialog, true);
    await nav.openRelatedList(s, acct, 'CombinedAttachments');
    assert.equal((await files.upload(s, s.page, pngFile('sf-ui-na-3'))).dialog, true);
    assert.deepEqual((await linked()).map(([title]) => title).sort(), ['sf-ui-na-1', 'sf-ui-na-2', 'sf-ui-na-3']);
  });
});

// No org: an Upload Files dialog with no Done button times out after the file was set, and says when it was set.
test('an upload that fails at Done still says when the file was set', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  await page.setContent('<input type="file"><div role="dialog" aria-label="Upload Files">Uploading</div>');
  const before = new Date().toISOString();
  const e = await files.upload({ page }, page.locator('body'), [__filename], { timeout: 1_000 }).then(() => null, (x) => x);
  assert.equal(e?.name, 'TimeoutError', String(e));
  assert.deepEqual(Object.keys(e[AT] || {}), ['fileSet']);
  assert.ok(e[AT].fileSet >= before, JSON.stringify({ before, at: e[AT] }));
});

// No org: a toast from before the upload is dropped and the upload's own is kept, so a wait after it matches only that.
test('an upload records toasts from itself on, not from the click before', { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const raise = (title) => `window.dispatchEvent(new CustomEvent('force:showToast', { detail: { type: 'success', title: '${title}' } }))`;
  await page.goto(`data:text/html,${encodeURIComponent(`<input type="file" onchange="${raise('Uploaded')}">`)}`);
  await act.armToasts(page);
  await page.evaluate(raise('Earlier toast'));
  assert.equal((await act.toasts(page)).length, 1, 'the control: the toast was recorded');
  await files.upload({ page }, page.locator('body'), [__filename]);
  assert.deepEqual((await act.toasts(page)).map((x) => x.title), ['Uploaded']);
});

// No org: an uploader that sends its request is waited on past 5 s for its dialog, and Done waits until it turns on.
const uploader = (dialog, delayMs) => `<input type="file" onchange="fetch('/aura?r=1&FileUploadAction.getUploadConfig=1', { method: 'POST' });
  setTimeout(() => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(dialog).replace(/"/g, '&quot;')}), ${delayMs})">`;
const page = async (t, html) => {
  const p = await localPage(t);
  await p.route('https://sf.test/**', (r) => r.fulfill(r.request().method() === 'GET' ? { contentType: 'text/html', body: html } : { body: '{}' }));
  await p.goto('https://sf.test/');
  return p;
};
const closes = 'onclick="this.closest(\'[role=dialog]\').remove()"';

test('an upload waits for a late dialog and presses Done only once it turns on', { timeout: 60_000 }, async (t) => {
  const p = await page(t, uploader(`<div role="dialog" aria-label="Upload Files"><span id="n">0 of 1 file uploaded</span>
    <button id="d" disabled ${closes}>Done</button></div>`, 6_000));
  await p.evaluate(() => new MutationObserver(() => { const d = document.getElementById('d'); if (d && d.disabled) setTimeout(() => { document.getElementById('n').textContent = '1 of 1 file uploaded'; d.disabled = false; }, 1_000); }).observe(document.body, { childList: true }));
  const r = await files.upload({ page: p }, p.locator('body'), [__filename], { timeout: 15_000 });
  assert.equal(r.dialog, true, 'the dialog at 6 s was waited for');
  assert.ok(r[AT].done, JSON.stringify(r[AT]));
  assert.equal(await p.getByRole('dialog').count(), 0);
});

test('the 5 s for the uploader\'s request start when the file is set, not before a slow file chooser', { timeout: 60_000 }, async (t) => {
  const dialog = `<div role="dialog" aria-label="Upload Files"><span>1 of 1 file uploaded</span><button ${closes}>Done</button></div>`;
  // The label's click holds the page 2 s before the chooser opens; the request comes 4 s after the file is set.
  const p = await page(t, `<label for="f" onclick="const end = Date.now() + 2000; while (Date.now() < end);">Upload</label><input id="f" type="file"
    onchange="setTimeout(() => fetch('/aura?r=1&FileUploadAction.getUploadConfig=1', { method: 'POST' }), 4000);
    setTimeout(() => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(dialog).replace(/"/g, '&quot;')}), 6000)">`);
  const r = await files.upload({ page: p }, p.locator('body'), [__filename], { timeout: 15_000 });
  assert.equal(r.dialog, true, 'the request came 4 s after the file was set');
  assert.equal(await p.getByRole('dialog').count(), 0, 'and Done closed the dialog');
});

test('an upload the dialog refuses throws UPLOAD_FAILED with its alert, and closes the dialog', { timeout: 30_000 }, async (t) => {
  const p = await page(t, uploader(`<div role="dialog" aria-label="Upload Files"><div role="alert">Can't upload x.png.</div>
    <span>0 of 1 file uploaded</span><button ${closes}>Got It</button></div>`, 500));
  const start = Date.now();
  const e = await files.upload({ page: p }, p.locator('body'), [__filename], { timeout: 10_000 }).then(() => null, (x) => x);
  assert.equal(e?.code, 'UPLOAD_FAILED', String(e));
  assert.ok(Date.now() - start < 3_000, `a page with no div.viewport waits for no hide: ${Date.now() - start} ms`);
  assert.deepEqual([e.evidence.count, e.evidence.alerts, e.evidence.closed, e.evidence.viewport], ['0 of 1 file uploaded', ["Can't upload x.png."], true, 'no viewport']);
  assert.deepEqual(Object.keys(e[AT]), ['fileSet']);
  assert.equal(await p.getByRole('dialog').count(), 0);
});

// No org: like Lightning, the dialog hides div.viewport 500 ms after it shows and its close shows it again.
test('a failed upload closes its dialog only once the page behind it is hidden, so the page is not left hidden', { timeout: 30_000 }, async (t) => {
  const p = await page(t, `<div class="viewport" aria-hidden="false"><button>Behind</button></div>${uploader(`<div role="dialog" aria-label="Upload Files"><div role="alert">File is empty.</div>
    <span>0 of 1 file uploaded</span><button onclick="this.closest('[role=dialog]').remove(); document.querySelector('.viewport').setAttribute('aria-hidden', 'false')">Got It</button></div>`, 200)}`);
  await p.evaluate(() => new MutationObserver((m) => { if (m.some((x) => [...x.addedNodes].some((n) => n.getAttribute?.('role') === 'dialog'))) setTimeout(() => document.querySelector('.viewport').setAttribute('aria-hidden', 'true'), 500); }).observe(document.body, { childList: true }));
  const e = await files.upload({ page: p }, p.locator('body'), [__filename], { timeout: 10_000 }).then(() => null, (x) => x);
  assert.deepEqual([e?.code, e?.evidence.viewport], ['UPLOAD_FAILED', 'hidden'], String(e));
  await p.waitForTimeout(1_000);
  assert.equal(await p.getByRole('button', { name: 'Behind' }).count(), 1, 'the page behind is not left aria-hidden');
});

test('a failed upload whose page behind is never hidden says so, after the 3 s bound', { timeout: 30_000 }, async (t) => {
  const p = await page(t, `<div class="viewport" aria-hidden="false"></div>${uploader(`<div role="dialog" aria-label="Upload Files"><div role="alert">File is empty.</div>
    <span>0 of 1 file uploaded</span><button ${closes}>Got It</button></div>`, 200)}`);
  const e = await files.upload({ page: p }, p.locator('body'), [__filename], { timeout: 10_000 }).then(() => null, (x) => x);
  assert.deepEqual([e?.code, e?.evidence.viewport, e?.evidence.closed], ['UPLOAD_FAILED', 'not hidden in 3 s', true], String(e));
});

test('a viewport read that fails for another reason than time is unread in the evidence, and UPLOAD_FAILED keeps its alerts', { timeout: 30_000 }, async (t) => {
  const gone = () => { throw new Error('Target page, context or browser has been closed'); };
  // Only the viewport locators are faked: the count throws, or the count works and the wait throws.
  const faked = (p, viewport) => new Proxy(p, { get: (tg, k) => (k === 'locator' ? (sel, ...r) => (sel.startsWith('div.viewport') ? viewport : tg.locator(sel, ...r)) : typeof tg[k] === 'function' ? tg[k].bind(tg) : tg[k]) });
  for (const [name, viewport] of [['count', { count: async () => gone(), first: () => ({ waitFor: async () => gone() }) }], ['wait', { count: async () => 1, first: () => ({ waitFor: async () => gone() }) }]]) {
    const p = await page(t, `<div class="viewport" aria-hidden="false"></div>${uploader(`<div role="dialog" aria-label="Upload Files"><div role="alert">File is empty.</div>
    <span>0 of 1 file uploaded</span><button ${closes}>Got It</button></div>`, 200)}`);
    const e = await files.upload({ page: faked(p, viewport) }, p.locator('body'), [__filename], { timeout: 10_000 }).then(() => null, (x) => x);
    assert.deepEqual([e?.code, e?.evidence?.alerts, e?.evidence?.viewport], ['UPLOAD_FAILED', ['File is empty.'], 'unread: Target page, context or browser has been closed'], `${name}: ${e}`);
  }
});

test('an upload whose file chooser never opens leaves no request listener behind', { timeout: 30_000 }, async (t) => {
  const p = await page(t, '<label for="f" onclick="event.preventDefault()">Up</label><input id="f" type="file">');
  const before = p.listenerCount('request');
  for (let i = 0; i < 2; i += 1) await assert.rejects(files.upload({ page: p }, p.locator('body'), [__filename], { timeout: 1_000 }), { code: 'NO_FILE_PICKER' });
  assert.equal(p.listenerCount('request'), before);
});

test('an upload into an input under a dialog names the dialog', { timeout: 30_000 }, async (t) => {
  const over = (inside) => `<label for="f">Up</label><input id="f" type="file"><div style="position:fixed;inset:0">${inside}</div>`;
  const upload = async (html) => { const p = await page(t, html); return files.upload({ page: p }, p.locator('body'), [__filename], { timeout: 1_000 }).then(() => null, (e) => e); };
  const e = await upload(over('<div role="dialog" aria-label="Edit Account" style="height:100%">Form</div>'));
  assert.deepEqual([e?.code, e?.evidence?.over], ['UPLOAD_COVERED', 'the dialog "Edit Account"'], String(e));
  const spinner = await upload(over('<b class="spin" style="display:block;height:100%"></b>'));
  assert.deepEqual([spinner?.code, /^<b [^>]*class="spin"/.test(spinner?.evidence?.over)], ['UPLOAD_COVERED', true], String(spinner));
  // The dialog the input is in is no cover: what lies over it there is.
  const own = await upload('<div role="dialog" aria-label="Upload Files" style="position:fixed;inset:0"><label for="f">Up</label><input id="f" type="file"><b class="spin" style="position:absolute;inset:0"></b></div>');
  assert.deepEqual([own?.code, /^<b [^>]*class="spin"/.test(own?.evidence?.over)], ['UPLOAD_COVERED', true], String(own));
});

test('an upload whose button opens no file picker says so, no org', { timeout: 30_000 }, async (t) => {
  const p = await page(t, '<label for="f" onclick="event.preventDefault()">Upload Files</label><input type="file" id="f">');
  const e = await files.upload({ page: p }, p.locator('body'), [__filename], { timeout: 1_000 }).then(() => null, (x) => x);
  assert.deepEqual([e?.code, /no file picker within 1 s/.test(e?.message)], ['NO_FILE_PICKER', true], String(e));
});

test('an upload whose dialog counts fewer files stored than sent throws UPLOAD_FAILED', { timeout: 30_000 }, async (t) => {
  const p = await page(t, uploader(`<div role="dialog" aria-label="Upload Files"><span>1 of 2 files uploaded</span><button ${closes}>Done</button></div>`, 500));
  const e = await files.upload({ page: p }, p.locator('body'), [__filename], { timeout: 10_000 }).then(() => null, (x) => x);
  assert.deepEqual([e?.code, e?.evidence.count, e?.evidence.closed], ['UPLOAD_FAILED', '1 of 2 files uploaded', true], String(e));
});

// No org: which of several inputs a name or nth picks. Contract is named as lightning-input names one, in two parts.
const SEVERAL = `<span id="l1">Contract</span><label id="z1" for="a"><div>Upload Files</div><div>Or drop files</div></label>
  <input type="file" id="a" aria-labelledby="l1 z1"><label for="b">Photo</label><input type="file" id="b">
  <input type="file" id="c" aria-label="Photo"><input type="file" id="d">`;
const holding = (p) => p.locator('input').evaluateAll((els) => els.filter((e) => e.files.length).map((e) => e.id));

test('an upload picks its input by label, by accessible name or by nth, in page order', { timeout: 90_000 }, async (t) => {
  const p = await localPage(t);
  for (const [aim, id] of [[{ name: 'Contract' }, 'a'], [{ name: 'Contract Upload Files Or drop files' }, 'a'], [{ name: 'Photo', nth: 2 }, 'c'], [{ nth: 2 }, 'b'], [{ name: 'Choose File' }, 'd']]) {
    await p.setContent(SEVERAL);
    await files.upload({ page: p }, p.locator('body'), [__filename], aim);
    assert.deepEqual(await holding(p), [id], JSON.stringify(aim));
  }
});

test('an upload that names no one input lists the names there, and sets no file', { timeout: 90_000 }, async (t) => {
  const p = await localPage(t);
  await p.setContent(SEVERAL);
  const inputs = ['Contract', 'Photo', 'Photo', 'Choose File'];
  for (const [aim, code, count, says] of [
    [{}, 'NO_SINGLE_FILE_INPUT', 4, /found 4: "Contract", "Photo", "Photo", "Choose File"; give name or nth/],
    [{ name: 'Photo' }, 'AMBIGUOUS', 2, /2 file inputs named "Photo"; in the scope: "Contract"/],
    [{ name: 'photo' }, 'NOT_FOUND', 0, /0 file inputs named "photo"; in the scope: "Contract"/],
    [{ name: 'Photo', nth: 3 }, 'NOT_FOUND', 2, /2 file inputs named "Photo", so no number 3/],
  ]) {
    const e = await files.upload({ page: p }, p.locator('body'), [__filename], aim).then(() => null, (x) => x);
    assert.deepEqual([e?.code, e?.evidence?.count, e?.evidence?.inputs], [code, count, inputs], `${JSON.stringify(aim)}: ${e}`);
    assert.match(e.message, says);
  }
  assert.deepEqual(await holding(p), []);
});

// No org: like Notes & Attachments, an Upload Files link that opens the picker on an input no page holds, and stores what it takes.
const stores = `const dialog = () => document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-label="Upload Files">1 of 1 file uploaded<button onclick="this.parentNode.remove()">Done</button></div>');
  const pickFiles = (store) => { const i = document.createElement('input'); i.type = 'file'; i.onchange = () => { window.took = i.files[0].name; if (store) dialog(); }; i.click(); };`;
const listOf = (body, store = true, bar = 'forceActionsContainer') => `<script>${stores}</script><ul class="${bar}"><li><a role="button" href="#" onclick="event.preventDefault(); pickFiles(${store})">Upload Files</a></li></ul>${body}`;
const zone = (style) => `<div style="${style}"><label for="z">Upload Files Or drop files</label><input type="file" id="z" onchange="dialog()"></div>`;
const other = '<label for="o">Contract</label><input type="file" id="o">';
const listPage = async (t, html, path = 'lightning/r/Account/001/view') => {
  const p = await page(t, html);
  await p.goto(`https://sf.test/${path}`);
  return p;
};
const took = (p) => p.evaluate(() => window.took ?? null);
const upload = (p, aim) => files.upload({ page: p }, p, [__filename], aim).then((r) => r, (x) => x);

test('an upload into a list that hides its drop zone, or has none, goes through its Upload Files button', { timeout: 60_000 }, async (t) => {
  for (const [html, path] of [[zone('display: none')], ['', 'lightning/r/Account/001/related/CombinedAttachments/view']]) {
    const p = await listPage(t, listOf(html), path);
    const start = Date.now();
    const r = await upload(p);
    assert.deepEqual([r.dialog, await took(p), await p.getByRole('dialog').count()], [true, 'files.test.js', 0], String(r));
    assert.ok(Date.now() - start < 5_000, `no wait for an input: ${Date.now() - start} ms`);
  }
});

test('an upload with one file input on the page takes it, not the Upload Files button beside it, late or not', { timeout: 60_000 }, async (t) => {
  const p = await listPage(t, listOf(zone('')));
  assert.equal((await upload(p)).dialog, true);
  assert.deepEqual([await holding(p), await took(p)], [['z'], null]);
  const late = await listPage(t, listOf(`<script>setTimeout(() => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(other)}), 1500)</script>`));
  await upload(late);
  assert.deepEqual([await holding(late), await took(late)], [['o'], null]);
});

test('an input beside a list that hides its drop zone needs a name, and Upload Files is one', { timeout: 60_000 }, async (t) => {
  const p = await listPage(t, listOf(zone('display: none') + other));
  const e = await upload(p);
  assert.deepEqual([e.code, e.evidence?.inputs, await took(p), await holding(p)], ['NO_SINGLE_FILE_INPUT', ['Upload Files', 'Contract'], null, []], String(e));
  assert.equal((await upload(p, { name: 'Upload Files' })).dialog, true);
  assert.deepEqual([await took(p), await holding(p)], ['files.test.js', []]);
});

test('an Upload Files button that opens no dialog for the file is UPLOAD_FAILED, not ok', { timeout: 30_000 }, async (t) => {
  const p = await listPage(t, listOf('', false), 'lightning/r/Account/001/related/CombinedAttachments/view');
  const e = await upload(p);
  assert.equal(await took(p), 'files.test.js', 'the control: the picker gave the file');
  assert.equal(e.code, 'UPLOAD_FAILED', JSON.stringify(e));
  assert.deepEqual(Object.keys(e[AT]), ['fileSet']);
  const own = await listPage(t, listOf('', false, 'mine'), 'lightning/r/Account/001/related/CombinedAttachments/view');
  const r = await upload(own);
  assert.deepEqual([r.dialog, await took(own)], [false, 'files.test.js'], "a component's own button of that name answers on the page");
  assert.match(r.unconfirmed, /^no Upload Files dialog and no request of Lightning's own uploader was seen/);
});

test('an input that renders late is the nth, and one that cannot be read is an error, not left out', { timeout: 60_000 }, async (t) => {
  const p = await listPage(t, `<input type="file" id="a"><script>setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<input type="file" id="b">'), 1500)</script>`);
  assert.equal((await upload(p, { nth: 2 })).dialog, false);
  assert.deepEqual(await holding(p), ['b']);
  // The first of three is held back past each read of it: the second is then not the first.
  const busy = await listPage(t, SEVERAL);
  const slow = (loc) => new Proxy(loc, { get: (tg, k) => {
    if (k === 'all') return async () => (await tg.all()).map((x, i) => (i ? x : { evaluate: async () => { throw Object.assign(new Error('Timeout 2000ms exceeded'), { name: 'TimeoutError' }); } }));
    return typeof tg[k] === 'function' ? (...a) => { const out = tg[k](...a); return ['or', 'and', 'locator'].includes(k) ? slow(out) : out; } : tg[k];
  } });
  const scope = new Proxy(busy, { get: (tg, k) => (k === 'locator' ? (...a) => slow(tg.locator(...a)) : typeof tg[k] === 'function' ? tg[k].bind(tg) : tg[k]) });
  const e = await files.upload({ page: busy }, scope, [__filename], { nth: 2 }).then(() => null, (x) => x);
  assert.deepEqual([e?.name, await holding(busy)], ['TimeoutError', []], String(e));
});

test('a lone input whose label is hidden is waited for, then named in the error', { timeout: 30_000 }, async (t) => {
  const p = await listPage(t, '<label for="h" style="display:none">Hidden</label><input type="file" id="h">');
  const e = await files.upload({ page: p }, p, [__filename], { timeout: 1_000 }).then((r) => r, (x) => x);
  assert.equal(e.code, 'NO_SINGLE_FILE_INPUT', String(e));
  assert.match(e.message, /found 0; "Hidden" is there, but its label is hidden/);
  const late = await listPage(t, `<label for="h" style="display:none">Late</label><input type="file" id="h"><script>setTimeout(() => { document.querySelector('label').style.display = ''; }, 1500)</script>`);
  assert.equal((await upload(late)).dialog, false);
  assert.deepEqual(await holding(late), ['h']);
});

test('an input whose label shows late is waited for beside an Add Files button, and a hidden one is always named', { timeout: 90_000 }, async (t) => {
  const add = '<a role="button" href="#">Add Files</a>';
  const late = (more) => `${more}<label for="h" style="display:none">Contract</label><input type="file" id="h"><script>setTimeout(() => { document.querySelector('label[for=h]').style.display = ''; }, 1500)</script>`;
  for (const [html, aim] of [[late(add), { name: 'Contract' }], [late(add), {}], [late(`${add}<input type="file" id="a">`), { nth: 2 }]]) {
    const p = await listPage(t, html);
    const r = await upload(p, aim);
    assert.deepEqual([r.dialog, await holding(p)], [false, ['h']], `${JSON.stringify(aim)}: ${r}`);
  }
  const hidden = '<label for="h" style="display:none">Contract</label><input type="file" id="h">';
  for (const [html, aim, re] of [[add + hidden, {}, /found 0; "Contract" is there, but its label is hidden/], [`<input type="file" id="a">${hidden}`, { nth: 2 }, /no number 2; in the scope: "Choose File"; "Contract" is there, but its label is hidden/]]) {
    const e = await upload(await listPage(t, html), aim);
    assert.match(String(e), re);
  }
});

test('a page that is busy when the wait begins is read again until that wait ends', { timeout: 60_000 }, async (t) => {
  const p = await listPage(t, '<input type="file" id="a">');
  const from = Date.now();
  const slow = (loc) => new Proxy(loc, { get: (tg, k) => {
    if (k === 'all') return async () => (await tg.all()).map((x) => (Date.now() - from < 7_000 ? { evaluate: async () => { await new Promise((r) => setTimeout(r, 2_000)); throw Object.assign(new Error('Timeout 2000ms exceeded'), { name: 'TimeoutError' }); } } : x));
    return typeof tg[k] === 'function' ? (...a) => { const out = tg[k](...a); return k === 'or' ? slow(out) : out; } : tg[k];
  } });
  const page = new Proxy(p, { get: (tg, k) => (k === 'locator' ? (...a) => slow(tg.locator(...a)) : typeof tg[k] === 'function' ? tg[k].bind(tg) : tg[k]) });
  const r = await files.upload({ page }, page, [__filename]).then((x) => x, (e) => e);
  assert.deepEqual([r.dialog, await holding(p)], [false, ['a']], String(r));
});

test('one slow read after a full wait is read again, not an error', { timeout: 60_000 }, async (t) => {
  // No input on a record page: the wait for one takes its 10 s, then the button's first read times out.
  const p = await listPage(t, listOf(''));
  let reads = 0;
  const slow = (loc) => new Proxy(loc, { get: (tg, k) => {
    if (k === 'all') return async () => (await tg.all()).map((x) => ((reads += 1) === 1 ? { evaluate: async () => { throw Object.assign(new Error('Timeout 2000ms exceeded'), { name: 'TimeoutError' }); } } : x));
    return typeof tg[k] === 'function' ? (...a) => { const out = tg[k](...a); return k === 'or' ? slow(out) : out; } : tg[k];
  } });
  const page = new Proxy(p, { get: (tg, k) => (k === 'locator' ? (...a) => slow(tg.locator(...a)) : typeof tg[k] === 'function' ? tg[k].bind(tg) : tg[k]) });
  const r = await files.upload({ page }, page, [__filename]).then((x) => x, (e) => e);
  assert.deepEqual([r.dialog, reads > 1], [true, true], String(r));
});

test('a Files list with only Add Files answers at once with the way in', { timeout: 30_000 }, async (t) => {
  const p = await listPage(t, '<a role="button" href="#">Add Files</a>', 'lightning/r/Account/001/related/AttachedContentDocuments/view');
  const start = Date.now();
  const e = await upload(p);
  assert.equal(e.code, 'NO_SINGLE_FILE_INPUT', String(e));
  assert.match(e.message, /sf_click "Add Files", then sf_upload_file with inModal/);
  assert.ok(Date.now() - start < 5_000, `${Date.now() - start} ms`);
});
