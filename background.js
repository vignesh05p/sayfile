// Background service worker: keeps each meeting's transcript in chrome.storage.local
// (so nothing is lost if the browser crashes) and writes the .txt file into Downloads.
importScripts('lib/transcript.js');

const DEFAULT_SETTINGS = { autoStart: true, folder: 'meetings' };
const IDLE_FINALIZE_MS = 20 * 60 * 1000; // save a meeting that got no captions for 20 min
const KEEP_SAVED_MS = 14 * 24 * 60 * 60 * 1000; // keep saved copies 14 days for "save again"

// --- tiny lock so storage read-modify-write steps never interleave ---------------------
let chain = Promise.resolve();
function locked(fn) {
  const p = chain.then(fn);
  chain = p.catch((err) => console.error('[meeting-transcriber]', err));
  return p;
}

const store = {
  async get(key, fallback) {
    const r = await chrome.storage.local.get(key);
    return r[key] === undefined ? fallback : r[key];
  },
  set(key, value) {
    return chrome.storage.local.set({ [key]: value });
  },
  remove(key) {
    return chrome.storage.local.remove(key);
  },
};

const getSettings = async () => ({ ...DEFAULT_SETTINGS, ...(await store.get('settings', {})) });
const getTabs = () => store.get('tabs', {});
const sessionKey = (sid) => `session:${sid}`;

async function allSessions() {
  const all = await chrome.storage.local.get(null);
  return Object.keys(all)
    .filter((k) => k.startsWith('session:'))
    .map((k) => all[k]);
}

async function tabState(tabId) {
  const tabs = await getTabs();
  if (!tabs[tabId]) {
    const settings = await getSettings();
    tabs[tabId] = { sid: null, paused: !settings.autoStart, captionsAt: 0 };
    await store.set('tabs', tabs);
  }
  return tabs[tabId];
}

async function patchTab(tabId, patch) {
  const tabs = await getTabs();
  tabs[tabId] = { ...(tabs[tabId] || { sid: null, paused: false, captionsAt: 0 }), ...patch };
  await store.set('tabs', tabs);
  return tabs[tabId];
}

function setBadge(tabId, session, paused) {
  const n = session ? session.order.length : 0;
  chrome.action.setBadgeBackgroundColor({ tabId, color: paused ? '#888888' : '#d93025' }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: paused ? (n ? 'II' : '') : n ? String(n > 999 ? '999+' : n) : '' }).catch(() => {});
}

function tellTab(tabId, active) {
  chrome.tabs.sendMessage(tabId, { type: 'mt:state', active }, () => void chrome.runtime.lastError);
}

// --- writing the file -----------------------------------------------------------------
async function writeFile(session) {
  const text = MT.formatTranscript(session);
  const url = 'data:text/plain;charset=utf-8,' + encodeURIComponent(text);
  const downloadId = await chrome.downloads.download({
    url,
    filename: session.filename,
    conflictAction: 'overwrite',
    saveAs: false,
  });
  return downloadId;
}

async function addRecent(session) {
  const recent = await store.get('recent', []);
  const item = {
    sid: session.sid,
    title: MT.normalize(session.title).replace(/\s*[|\-–]\s*Microsoft Teams.*$/i, '') || 'Teams meeting',
    filename: session.filename,
    lines: session.order.length,
    savedAt: Date.now(),
  };
  await store.set('recent', [item, ...recent.filter((r) => r.sid !== session.sid)].slice(0, 10));
}

// Save the file and close the session (a new one starts if captions keep coming).
async function finalize(sid, reason) {
  const session = await store.get(sessionKey(sid), null);
  if (!session) return { ok: false, error: 'No meeting in progress' };
  const tabs = await getTabs();
  for (const [tabId, t] of Object.entries(tabs)) {
    if (t.sid === sid) tabs[tabId] = { ...t, sid: null };
  }
  await store.set('tabs', tabs);

  if (!session.order.length) {
    await store.remove(sessionKey(sid));
    return { ok: true, empty: true };
  }
  try {
    await writeFile(session);
  } catch (err) {
    session.error = String(err && err.message ? err.message : err);
    await store.set(sessionKey(sid), session); // keep it so it can be retried from the popup
    return { ok: false, error: session.error };
  }
  session.savedAt = Date.now();
  session.endReason = reason;
  delete session.error;
  await store.set(sessionKey(sid), session);
  await addRecent(session);
  if (session.tabId != null) setBadge(session.tabId, null, false);
  return { ok: true, filename: session.filename };
}

// --- messages from the Teams page -----------------------------------------------------
async function onUpdate(tabId, msg) {
  const t = await tabState(tabId);
  const patch = {};
  if (msg.captionsVisible) patch.captionsAt = Date.now();

  let session = t.sid ? await store.get(sessionKey(t.sid), null) : null;
  if (!t.paused && msg.entries && msg.entries.length) {
    if (!session) {
      const settings = await getSettings();
      const startedAt = Math.min(...msg.entries.map((e) => e.t));
      const sid = `${startedAt}-${tabId}`;
      session = {
        sid,
        tabId,
        title: msg.title || '',
        startedAt,
        filename: MT.buildFilename(settings.folder, msg.title, startedAt),
        entries: {},
        order: [],
        updatedAt: Date.now(),
        savedAt: null,
      };
      patch.sid = sid;
    }
    for (const e of msg.entries) {
      if (!session.entries[e.id]) session.order.push(e.id);
      session.entries[e.id] = { speaker: e.speaker, text: e.text, t: e.t, u: e.u };
    }
    session.order.sort((a, b) => session.entries[a].t - session.entries[b].t);
    session.updatedAt = Date.now();
    await store.set(sessionKey(session.sid), session);
  }
  if (Object.keys(patch).length) await patchTab(tabId, patch);
  setBadge(tabId, session, t.paused);

  if (msg.end && session) await finalize(session.sid, msg.end);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab ? sender.tab.id : msg.tabId;
  const run = (fn) => {
    locked(fn).then(sendResponse, (err) => sendResponse({ ok: false, error: String(err) }));
    return true; // async response
  };

  switch (msg && msg.type) {
    case 'mt:hello':
      return run(async () => ({ active: !(await tabState(tabId)).paused }));
    case 'mt:update':
      return run(() => onUpdate(tabId, msg));

    // --- from the popup ---
    case 'mt:status':
      return run(async () => {
        if (tabId == null) return { settings: await getSettings(), recent: await store.get('recent', []) };
        const t = await tabState(tabId);
        const session = t.sid ? await store.get(sessionKey(t.sid), null) : null;
        const speakers = session ? [...new Set(session.order.map((id) => session.entries[id].speaker))] : [];
        return {
          paused: t.paused,
          captionsVisible: Date.now() - (t.captionsAt || 0) < 20000,
          session: session && {
            sid: session.sid,
            title: session.title,
            filename: session.filename,
            startedAt: session.startedAt,
            lines: session.order.length,
            speakers,
            error: session.error || null,
            last: session.order.slice(-3).map((id) => session.entries[id]),
          },
          settings: await getSettings(),
          recent: await store.get('recent', []),
        };
      });
    case 'mt:pause':
    case 'mt:resume':
      return run(async () => {
        const paused = msg.type === 'mt:pause';
        const t = await patchTab(tabId, { paused });
        tellTab(tabId, !paused);
        setBadge(tabId, t.sid ? await store.get(sessionKey(t.sid), null) : null, paused);
        return { ok: true };
      });
    case 'mt:saveNow':
      return run(async () => {
        const t = await tabState(tabId);
        const session = t.sid ? await store.get(sessionKey(t.sid), null) : null;
        if (!session || !session.order.length) return { ok: false, error: 'Nothing captured yet' };
        await writeFile(session);
        return { ok: true, filename: session.filename };
      });
    case 'mt:end':
      return run(async () => {
        const t = await tabState(tabId);
        if (!t.sid) return { ok: false, error: 'Nothing captured yet' };
        return finalize(t.sid, 'manual');
      });
    case 'mt:redownload':
      return run(async () => {
        const session = await store.get(sessionKey(msg.sid), null);
        if (!session) return { ok: false, error: 'That copy has expired' };
        await writeFile(session);
        return { ok: true, filename: session.filename };
      });
    case 'mt:settings':
      return run(async () => {
        const settings = { ...(await getSettings()), ...msg.settings };
        settings.folder = MT.cleanFolder(settings.folder);
        await store.set('settings', settings);
        return { ok: true, settings };
      });
  }
  return false;
});

// --- end of meeting safety nets ---------------------------------------------------------
chrome.tabs.onRemoved.addListener((tabId) => {
  locked(async () => {
    const tabs = await getTabs();
    const t = tabs[tabId];
    delete tabs[tabId];
    await store.set('tabs', tabs);
    if (t && t.sid) await finalize(t.sid, 'tab-closed');
  });
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (!info.url || /^https:\/\/teams\.(microsoft\.com|live\.com|cloud\.microsoft)\//.test(info.url)) return;
  locked(async () => {
    const tabs = await getTabs();
    const t = tabs[tabId];
    if (t && t.sid) await finalize(t.sid, 'left-teams');
  });
});

// Every 5 minutes: save meetings that went quiet (e.g. browser crashed mid-call) and
// clean up old saved copies.
async function sweep() {
  const now = Date.now();
  for (const s of await allSessions()) {
    if (!s.savedAt && now - (s.updatedAt || 0) > IDLE_FINALIZE_MS) await finalize(s.sid, 'idle');
    else if (s.savedAt && now - s.savedAt > KEEP_SAVED_MS) await store.remove(sessionKey(s.sid));
  }
}

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'sweep') locked(sweep);
});

function setup() {
  chrome.alarms.create('sweep', { periodInMinutes: 5 });
  locked(sweep);
}
chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(async () => {
  // Tab ids change after a browser restart; drop the old mapping.
  await locked(() => store.set('tabs', {}));
  setup();
});
