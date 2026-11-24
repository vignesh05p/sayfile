// Background service worker: keeps each meeting's transcript in chrome.storage.local
// (so nothing is lost if the browser crashes) and writes the .txt file into Downloads.
importScripts('lib/transcript.js');

const DEFAULT_SETTINGS = { autoStart: true, autoCaptions: true, notify: true, folder: MT.DEFAULT_FOLDER };
const TEAMS_URLS = ['https://teams.microsoft.com/*', 'https://teams.live.com/*', 'https://teams.cloud.microsoft/*'];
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

function tellTab(tabId, active, autoCaptions) {
  chrome.tabs.sendMessage(tabId, { type: 'mt:state', active, autoCaptions }, () => void chrome.runtime.lastError);
}

function notifySaved(session, path) {
  getSettings().then((s) => {
    if (!s.notify) return;
    chrome.notifications.create(`saved:${session.sid}`, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: 'Meeting transcript saved',
      message: `${session.order.length} lines → ${path || 'Downloads/' + session.filename}`,
    }, () => void chrome.runtime.lastError);
  });
}

// Teams tabs that were open before the extension was installed or reloaded don't have the
// content script yet. Add it, so capture works without refreshing Teams.
async function injectIntoOpenTeamsTabs() {
  const tabs = await chrome.tabs.query({ url: TEAMS_URLS });
  for (const tab of tabs) {
    chrome.scripting
      .executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['lib/transcript.js', 'content.js'] })
      .catch(() => {});
  }
}

// --- writing the file -----------------------------------------------------------------
// downloads.download() resolves as soon as the download *starts*. Wait until it is really
// on disk, so a failure (folder not writable, disk full...) is reported instead of hidden.
function waitForDownload(id, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    let timer = null;
    const done = (fn, v) => {
      chrome.downloads.onChanged.removeListener(onChanged);
      clearTimeout(timer);
      fn(v);
    };
    const check = (item) => {
      if (!item) return;
      if (item.state === 'complete') done(resolve, item.filename);
      else if (item.state === 'interrupted') done(reject, new Error(`Download failed: ${item.error || 'interrupted'}`));
    };
    const onChanged = (delta) => {
      if (delta.id !== id || !delta.state) return;
      if (delta.state.current === 'complete' || delta.state.current === 'interrupted') {
        chrome.downloads.search({ id }).then(([item]) => check(item), () => done(resolve, null));
      }
    };
    chrome.downloads.onChanged.addListener(onChanged);
    timer = setTimeout(() => done(resolve, null), timeoutMs); // still running (e.g. a Save dialog is open)
    chrome.downloads.search({ id }).then(([item]) => check(item), () => {});
  });
}

async function writeFile(session) {
  const text = MT.formatTranscript(session);
  const url = 'data:text/plain;charset=utf-8,' + encodeURIComponent(text);
  const downloadId = await chrome.downloads.download({
    url,
    filename: session.filename,
    conflictAction: 'overwrite',
    saveAs: false,
  });
  if (downloadId === undefined) throw new Error(chrome.runtime.lastError?.message || 'Download was blocked');
  const fullPath = await waitForDownload(downloadId);
  return fullPath;
}

// Pick a file name no other recent meeting uses (two meetings may start in the same minute).
async function uniqueFilename(folder, title, startedAt) {
  const taken = new Set((await allSessions()).map((s) => s.filename));
  for (const r of await store.get('recent', [])) taken.add(r.filename);
  let n = 1;
  let name = MT.buildFilename(folder, title, startedAt, n);
  while (taken.has(name)) name = MT.buildFilename(folder, title, startedAt, ++n);
  return name;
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
    session.savedPath = (await writeFile(session)) || session.savedPath || null;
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
  notifySaved(session, session.savedPath);
  return { ok: true, filename: session.filename, path: session.savedPath };
}

// --- messages from the Teams page -----------------------------------------------------
async function onUpdate(tabId, msg) {
  const t = await tabState(tabId);
  const now = Date.now();
  if (msg.probe) await store.set(`probe:${tabId}:${msg.probe.url}${msg.probe.top ? '' : ':frame'}`, msg.probe);
  const patch = {};
  if (now - (t.seenAt || 0) > 5000) patch.seenAt = now;
  if (msg.captionsVisible && now - (t.captionsAt || 0) > 5000) patch.captionsAt = now;
  // Only the frame that holds the call reports it; other Teams frames send call: null.
  if (msg.call && (msg.call !== t.call || now - (t.callAt || 0) > 5000)) Object.assign(patch, { call: msg.call, callAt: now });
  // A new meeting in this tab: a Pause from an earlier meeting doesn't carry over.
  if (msg.call && now - (t.callAt || 0) > 60000 && t.paused) {
    const settings = await getSettings();
    if (settings.autoStart) {
      patch.paused = false;
      t.paused = false;
      tellTab(tabId, true, settings.autoCaptions);
    }
  }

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
        filename: await uniqueFilename(settings.folder, msg.title, startedAt),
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
      if (!session.title && msg.title) session.title = msg.title;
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
  // The popup names the Teams tab it is showing; content scripts are identified by their tab.
  const tabId = msg && msg.tabId != null ? msg.tabId : sender.tab ? sender.tab.id : null;
  const run = (fn) => {
    locked(fn).then(sendResponse, (err) => sendResponse({ ok: false, error: String(err) }));
    return true; // async response
  };

  switch (msg && msg.type) {
    case 'mt:hello':
      return run(async () => ({ active: !(await tabState(tabId)).paused, autoCaptions: (await getSettings()).autoCaptions }));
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
          captionsVisible: Date.now() - (t.captionsAt || 0) < 25000,
          call: Date.now() - (t.callAt || 0) < 15000 ? t.call : null,
          contentScript: Date.now() - Math.max(t.callAt || 0, t.seenAt || 0) < 15000,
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
        tellTab(tabId, !paused, (await getSettings()).autoCaptions);
        setBadge(tabId, t.sid ? await store.get(sessionKey(t.sid), null) : null, paused);
        return { ok: true };
      });
    case 'mt:saveNow':
      return run(async () => {
        const t = await tabState(tabId);
        const session = t.sid ? await store.get(sessionKey(t.sid), null) : null;
        if (!session || !session.order.length) return { ok: false, error: 'Nothing captured yet' };
        const path = await writeFile(session);
        return { ok: true, filename: session.filename, path };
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
        const path = await writeFile(session);
        return { ok: true, filename: session.filename, path };
      });
    case 'mt:settings':
      return run(async () => {
        const settings = { ...(await getSettings()), ...msg.settings };
        settings.folder = MT.cleanFolder(settings.folder);
        await store.set('settings', settings);
        const tabs = await getTabs();
        for (const [id, t] of Object.entries(tabs)) tellTab(Number(id), !t.paused, settings.autoCaptions);
        return { ok: true, settings };
      });
    case 'mt:captionsOn':
      return run(async () => {
        await injectIntoOpenTeamsTabs(); // in case this tab has no content script yet
        await new Promise((r) => setTimeout(r, 300));
        return new Promise((resolve) => {
          chrome.tabs.sendMessage(tabId, { type: 'mt:captionsOn' }, (res) => {
            void chrome.runtime.lastError;
            resolve(res || { ok: false, state: 'no-call' });
          });
        });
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
chrome.runtime.onInstalled.addListener(() => {
  // Older versions saved into "meetings/"; move that default over to "transcripts/".
  locked(async () => {
    const saved = await store.get('settings', null);
    if (saved && saved.folder === 'meetings') await store.set('settings', { ...saved, folder: MT.DEFAULT_FOLDER });
  });
  setup();
  injectIntoOpenTeamsTabs();
});
chrome.runtime.onStartup.addListener(async () => {
  // Tab ids change after a browser restart; drop the old mapping.
  await locked(() => store.set('tabs', {}));
  setup();
  injectIntoOpenTeamsTabs();
});
