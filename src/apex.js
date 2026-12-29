'use strict';

// Log every @AuraEnabled call the page makes, from the network layer, so it survives reloads and needs no
// in-page patching. Aura reports Apex errors as HTTP 200, so read each action's state, never the status.
// Each Apex action a finished Aura request carried, with its outcome, handed to onCall; returns the stop.
function listen(s, onCall) {
  const listener = async (request) => {
    if (!/\/aura\?.*ApexAction\.execute/.test(request.url())) return;
    let actions = [];
    try {
      // Inside the try: a browser closed after the request rejects here, and a listener has no caller to catch it.
      const response = await request.response();
      const message = new URLSearchParams(request.postData() || '').get('message');
      actions = JSON.parse(message).actions;
      const body = JSON.parse((await response.text()).replace(/^while\(1\);\s*/, ''));
      for (const a of actions) {
        const out = (body.actions || []).find((x) => x.id === a.id) || {};
        onCall({
          classname: a.params.classname, method: a.params.method, params: a.params.params,
          state: out.state, returnValue: out.returnValue, error: out.error, ms: Math.round(request.timing().responseEnd),
        });
      }
    } catch (e) {
      onCall({ classname: '?', method: '?', state: 'UNPARSED', error: String(e).slice(0, 200) });
    }
  };
  const from = s.context ?? s.page; // the context hears a window the page opened too
  from.on('requestfinished', listener);
  return () => from.off('requestfinished', listener);
}

function record(s) {
  const calls = [];
  return { calls, stop: listen(s, (c) => calls.push(c)) };
}

// Each Apex action that comes back in an ERROR state, for explain: sf_start keeps it on for the whole session.
const failures = (s, onError) => listen(s, (c) => { if (c.state === 'ERROR') onError(c); });

module.exports = { record, failures };
