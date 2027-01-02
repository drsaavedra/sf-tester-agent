'use strict';

// What a screen reader gets for an element: Chrome's own accessibility tree, read over CDP, so no name or role is worked out here.
const { SfUiError, lost } = require('./errors');

const STATES = ['disabled', 'checked', 'expanded', 'selected', 'pressed', 'required', 'readonly'];
let reads = 0; // each read keeps its elements in the page under a name of its own, so two at once do not mix

// An iframe from another site runs in a process of its own, with its own CDP session; any other is part of its parent's.
async function sessionOf(frame) {
  for (let f = frame; ; f = f.parentFrame()) {
    try { return await frame.page().context().newCDPSession(f); } catch (e) { if (!f.parentFrame() || !/separate CDP session/.test(e.message)) throw e; }
  }
}

const gone = () => new SfUiError('NOT_FOUND', 'the element left the page while it was read: measure again', { detached: true });

// A name of only spaces, format characters or icon-font glyphs (private use) says nothing.
const says = (name) => /[^\s\p{Cf}\p{Co}]/u.test(name);

// ignored: why Chrome leaves the element out of the tree (ariaHiddenElement, notRendered, uninteresting for a plain span).
// disabled is always there, since Chrome names it only when true. Another state that is missing is not known to be false: Chrome leaves required out for a select or a date.
function controlOf({ ignored, ignoredReasons = [], role, name, properties = [] }) {
  if (ignored) return { role: 'none', name: '', named: false, ignored: ignoredReasons.map((r) => r.name).join(', ') || 'unknown' };
  const said = name?.value ?? '';
  const has = new Map(properties.map((p) => [p.name, p.value.value]));
  const state = (v) => (v === 'true' ? true : v === 'false' ? false : v); // a tristate comes as a string: true, false or mixed
  return { role: role.value, name: said, named: says(said), disabled: false, ...Object.fromEntries(STATES.filter((k) => has.has(k)).map((k) => [k, state(has.get(k))])) };
}

// Runs run(cdp, ids, context) on elements of one frame: ids are theirs over CDP, in the same order, and context is the page's world that holds them.
async function held(els, run) {
  const frame = await els[0].ownerFrame();
  const key = `__sfUiSemantics${reads++}`;
  const cdp = await sessionOf(frame);
  let failed = false;
  const fail = (e) => { failed = true; throw e; };
  // A clean-up that fails since the page went or closed has nothing left to clean; any other failure surfaces, but never in place of the reading's own.
  const clean = (job) => job.catch((e) => { if (!failed && !lost(e)) throw e; });
  try {
    const worlds = [];
    cdp.on('Runtime.executionContextCreated', ({ context }) => { worlds.push(context); });
    await cdp.send('Runtime.enable'); // tells every world there is before it answers
    await frame.evaluate(([k, list]) => { Object.defineProperty(globalThis, k, { value: list, configurable: true }); }, [key, els]);
    try {
      // One session holds the worlds of several frames: the elements are in one of them, and another can go at any time.
      let [list, world] = [];
      for (world of worlds) {
        const { result } = await cdp.send('Runtime.evaluate', { expression: `globalThis.${key}`, contextId: world.id }).catch(() => ({ result: {} }));
        if (result.objectId) { list = result.objectId; break; }
      }
      if (!list) throw gone();
      const ids = await Promise.all(els.map(async (_, i) => {
        const { result } = await cdp.send('Runtime.callFunctionOn', { objectId: list, functionDeclaration: 'function (i) { return this[i]; }', arguments: [{ value: i }] });
        return result.objectId;
      }));
      const out = await run(cdp, ids, world);
      // Read last: one that left before its turn reads as not rendered, which is no reading of it.
      if (!await frame.evaluate((all) => all.every((e) => e.isConnected), els)) throw gone();
      return out;
    } catch (e) { return fail(e); } finally { await clean(frame.evaluate((k) => { delete globalThis[k]; }, key)); }
  } catch (e) { return fail(e); } finally { await clean(cdp.detach()); }
}

// The role, name and states of each element (handles of one frame), in their order.
async function read(els) {
  if (!els.length) return [];
  return held(els, (cdp, ids) => Promise.all(ids.map(async (objectId) => {
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { objectId, fetchRelatives: false });
    return controlOf(nodes[0]);
  })));
}

module.exports = { read, held, gone };
