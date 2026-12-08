// Minimal stand-in for the chrome.* APIs so content.js + background.js can run together on
// dev/mock-teams.html (no extension install needed). Dev/testing only.
(function () {
  const mem = {};
  const listeners = { bg: [], content: [] };
  const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  window.__downloads = [];
  window.__badge = '';

  function deliver(list, msg, sender, cb) {
    let responded = false;
    const respond = (r) => {
      if (!responded) {
        responded = true;
        cb && cb(clone(r));
      }
    };
    for (const fn of list) {
      const keep = fn(clone(msg), sender, respond);
      if (keep === true) return;
    }
    respond(undefined);
  }

  const ev = (arr) => ({ addListener: (fn) => arr.push(fn) });

  window.chrome = {
    runtime: {
      lastError: undefined,
      id: 'fake',
      getManifest: () => ({ version: 'dev' }),
      onMessage: { addListener: (fn) => listeners[window.__ctx || 'content'].push(fn) },
      onInstalled: ev([]),
      onStartup: ev([]),
      sendMessage: (msg, cb) => setTimeout(() => deliver(listeners.bg, msg, { tab: { id: 1 } }, cb), 0),
    },
    tabs: {
      sendMessage: (tabId, msg, cb) => setTimeout(() => deliver(listeners.content, msg, {}, cb), 0),
      onRemoved: ev([]),
      onUpdated: ev([]),
    },
    storage: {
      local: {
        get: async (key) => {
          if (key === null) return clone(mem);
          return { [key]: clone(mem[key]) };
        },
        set: async (obj) => Object.assign(mem, clone(obj)),
        remove: async (key) => void delete mem[key],
      },
    },
    downloads: {
      download: async (opts) => {
        const text = decodeURIComponent(opts.url.replace(/^data:text\/plain;charset=utf-8,/, ''));
        window.__downloads.push({ filename: opts.filename, conflictAction: opts.conflictAction, text });
        window.dispatchEvent(new CustomEvent('fake-download'));
        return window.__downloads.length;
      },
      search: async ({ id }) => {
        const d = window.__downloads[id - 1];
        return d ? [{ id, state: 'complete', filename: `~/Downloads/${d.filename}` }] : [];
      },
      onChanged: { addListener: () => {}, removeListener: () => {} },
    },
    alarms: { create: () => {}, onAlarm: ev([]) },
    action: {
      setBadgeText: async ({ text }) => {
        window.__badge = text;
      },
      setBadgeBackgroundColor: async () => {},
    },
  };
  window.importScripts = () => {}; // lib/transcript.js is loaded with a <script> tag instead
  window.__mem = mem;
})();
