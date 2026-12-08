// Background service worker: keeps each meeting's transcript in chrome.storage.local (so
// nothing is lost if the browser crashes) and writes the .txt file, either into a folder
// inside Downloads or into a folder the user picked (File System Access, where supported).
importScripts('lib/transcript.js');

const PLATFORMS = {
  teams: {
    urls: ['https://teams.microsoft.com/*', 'https://teams.live.com/*', 'https://teams.cloud.microsoft/*'],
    files: ['lib/transcript.js', 'lib/dom.js', 'platforms/teams.js', 'content.js'],
    allFrames: true,
  },
  meet: {
    urls: ['https://meet.google.com/*'],
    files: ['lib/transcript.js', 'lib/dom.js', 'platforms/meet.js', 'content.js'],
    allFrames: false,
  },
};
const MEETING_URL_RE = /^https:\/\/(teams\.(microsoft\.com|live\.com|cloud\.microsoft)|meet\.google\.com)\//;

const DEFAULT_SETTINGS = {
  autoStart: true,
  autoCaptions: true,
  notify: true,
  saveTo: 'downloads', // 'downloads' | 'folder'
  folder: MT.DEFAULT_FOLDER, // sub-folder of Downloads
  dirName: '', // name of the folder picked with "Choose folder" (saveTo === 'folder')
  selfName: '', // written instead of "You" (Google Meet's label for your own captions)
  setupDone: false,
};
const IDLE_FINALIZE_MS = 20 * 60 * 1000; // save a meeting that got no captions for 20 min
const KEEP_SAVED_MS = 60 * 24 * 60 * 60 * 1000; // keep transcripts in the extension for 60 days

// --- tiny lock so storage read-modify-write steps never interleave ---------------------
let chain = Promise.resolve();
function locked(fn) {
  const p = chain.then(fn);
  chain = p.catch((err) => console.error('[sayfile]', err));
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

function notifySaved(session, where) {
  getSettings().then((s) => {
    if (!s.notify || !chrome.notifications) return;
    chrome.notifications.create(`saved:${session.sid}`, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: 'Transcript saved',
      message: `${session.order.length} lines → ${where}`,
    }, () => void chrome.runtime.lastError);
  });
}

// Meeting tabs that were open before the extension was installed or reloaded don't have the
// content script yet. Add it, so capture works without refreshing the meeting.
async function injectIntoOpenMeetingTabs() {
  for (const p of Object.values(PLATFORMS)) {
    const tabs = await chrome.tabs.query({ url: p.urls }).catch(() => []);
    for (const tab of tabs) {
      chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: p.allFrames }, files: p.files }).catch(() => {});
    }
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

async function download(text, filename, saveAs) {
  const url = 'data:text/plain;charset=utf-8,' + encodeURIComponent(text);
  const downloadId = await chrome.downloads.download({ url, filename, conflictAction: saveAs ? 'uniquify' : 'overwrite', saveAs });
  if (downloadId === undefined) throw new Error(chrome.runtime.lastError?.message || 'Download was blocked');
  if (saveAs) return null;
  const path = await waitForDownload(downloadId);
  await store.set('lastDownloadId', downloadId); // "Open folder" shows this file in its folder
  return path;
}

// Opens the folder that holds the transcripts, with the latest file selected when possible.
async function openFolder() {
  const settings = await getSettings();
  if (settings.saveTo === 'folder') return { ok: false, error: 'The browser cannot open a folder you chose' };
  const id = await store.get('lastDownloadId', null);
  if (id != null) {
    const [item] = await chrome.downloads.search({ id }).catch(() => []);
    if (item && item.exists !== false && item.state === 'complete') {
      chrome.downloads.show(id);
      return { ok: true };
    }
  }
  chrome.downloads.showDefaultFolder();
  return { ok: true };
}

// --- the folder the user picked (written from an offscreen page: it has window APIs) ------
let offscreenReady = null;
async function ensureOffscreen() {
  if (!chrome.offscreen) throw new Error('This browser cannot write to a chosen folder');
  const has = chrome.runtime.getContexts
    ? (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length > 0
    : false;
  if (has) return;
  if (!offscreenReady) {
    offscreenReady = chrome.offscreen
      .createDocument({
        url: 'offscreen/offscreen.html',
        reasons: ['BLOBS'],
        justification: 'Write meeting transcript text files into the folder the user chose.',
      })
      .finally(() => (offscreenReady = null));
  }
  await offscreenReady;
}

async function folderCall(msg) {
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({ target: 'offscreen', ...msg });
  return res || { ok: false, error: 'No answer from the folder writer' };
}

async function setFolderStatus(status) {
  if ((await store.get('folderStatus', 'ok')) !== status) await store.set('folderStatus', status);
}

// Writes the session's file. Returns a human-readable "where it is" string.
async function writeFile(session) {
  const settings = await getSettings();
  const text = MT.formatTranscript(session, settings);
  const name = MT.basename(session.filename);
  if (settings.saveTo === 'folder') {
    try {
      const res = await folderCall({ type: 'fs-write', name, text });
      if (res.ok) {
        await setFolderStatus('ok');
        return `${res.dirName || settings.dirName}/${name}`;
      }
      await setFolderStatus(res.needsPermission ? 'needs-permission' : 'error');
      console.warn('[sayfile] folder write failed, using Downloads', res.error);
    } catch (err) {
      await setFolderStatus('error');
      console.warn('[sayfile] folder write failed, using Downloads', err);
    }
  }
  // Downloads/<folder>/<name> — also the fallback when the chosen folder can't be used.
  const path = await download(text, `${MT.cleanFolder(settings.folder)}/${name}`, false);
  return path || `Downloads/${MT.cleanFolder(settings.folder)}/${name}`;
}

// Pick a file name no other meeting uses (two meetings may start in the same minute).
async function uniqueName(title, startedAt) {
  const taken = new Set((await allSessions()).map((s) => MT.basename(s.filename)));
  let n = 1;
  let name = MT.buildBasename(title, startedAt, n);
  while (taken.has(name)) name = MT.buildBasename(title, startedAt, ++n);
  return name;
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
  if (session.tabId != null) setBadge(session.tabId, null, false);

  if (!session.order.length) {
    await store.remove(sessionKey(sid));
    return { ok: true, empty: true };
  }
  session.endedAt = session.endedAt || Date.now();
  session.endReason = reason;
  try {
    session.savedPath = await writeFile(session);
  } catch (err) {
    session.error = String(err && err.message ? err.message : err);
    await store.set(sessionKey(sid), session); // kept: can be retried from the popup
    return { ok: false, error: session.error };
  }
  session.savedAt = Date.now();
  delete session.error;
  await store.set(sessionKey(sid), session);
  notifySaved(session, session.savedPath);
  return { ok: true, filename: session.filename, path: session.savedPath };
}

// --- messages from the meeting page -----------------------------------------------------
async function onUpdate(tabId, msg) {
  const t = await tabState(tabId);
  const now = Date.now();
  if (msg.probe) await store.set(`probe:${tabId}:${msg.probe.url}${msg.probe.top ? '' : ':frame'}`, msg.probe);
  const patch = {};
  if (now - (t.seenAt || 0) > 5000) patch.seenAt = now;
  if (msg.platform && t.platform !== msg.platform) patch.platform = msg.platform;
  if (msg.captionsVisible && now - (t.captionsAt || 0) > 5000) patch.captionsAt = now;
  // Only the frame that holds the call reports it; other frames send call: null.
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
      const startedAt = Math.min(...msg.entries.map((e) => e.t));
      const sid = `${startedAt}-${tabId}`;
      session = {
        sid,
        tabId,
        platform: msg.platform || 'teams',
        title: msg.title || '',
        startedAt,
        filename: await uniqueName(msg.title, startedAt),
        entries: {},
        order: [],
        updatedAt: Date.now(),
        savedAt: null,
      };
      patch.sid = sid;
      checkFolderSoon();
    }
    for (const e of msg.entries) {
      if (!session.entries[e.id]) session.order.push(e.id);
      session.entries[e.id] = { speaker: e.speaker, text: e.text, t: e.t, u: e.u };
    }
    if (msg.title && MT.cleanTitle(msg.title) && !MT.cleanTitle(session.title)) session.title = msg.title;
    session.order.sort((a, b) => session.entries[a].t - session.entries[b].t);
    session.updatedAt = Date.now();
    await store.set(sessionKey(session.sid), session);
  }
  if (Object.keys(patch).length) await patchTab(tabId, patch);
  setBadge(tabId, session, t.paused);

  if (msg.end && session) await finalize(session.sid, msg.end);
}

// When a meeting starts, check that the chosen folder can still be written, so the popup can
// ask for access again before the meeting ends (the file would otherwise go to Downloads).
function checkFolderSoon() {
  getSettings().then(async (s) => {
    if (s.saveTo !== 'folder') return;
    try {
      const res = await folderCall({ type: 'fs-check' });
      await setFolderStatus(res.ok ? 'ok' : res.needsPermission ? 'needs-permission' : 'error');
    } catch (_) {
      await setFolderStatus('error');
    }
  });
}

function summary(s) {
  return {
    sid: s.sid,
    platform: s.platform || 'teams',
    title: MT.displayTitle(s.title, s.platform),
    filename: MT.basename(s.filename),
    startedAt: s.startedAt,
    lines: s.order.length,
    savedAt: s.savedAt || null,
    savedPath: s.savedPath || null,
    error: s.error || null,
  };
}

async function listTranscripts() {
  return (await allSessions())
    .filter((s) => s.order && s.order.length)
    .sort((a, b) => b.startedAt - a.startedAt)
    .map(summary);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.target === 'offscreen') return false; // for the offscreen page, not us
  // The popup names the meeting tab it is showing; content scripts are identified by their tab.
  const tabId = msg && msg.tabId != null ? msg.tabId : sender.tab ? sender.tab.id : null;
  const run = (fn) => {
    locked(fn).then(sendResponse, (err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
    return true; // async response
  };

  switch (msg && msg.type) {
    case 'mt:hello':
      return run(async () => ({ active: !(await tabState(tabId)).paused, autoCaptions: (await getSettings()).autoCaptions }));
    case 'mt:update':
      return run(() => onUpdate(tabId, msg));

    // --- from the popup / options page ---
    case 'mt:status':
      return run(async () => {
        const base = {
          settings: await getSettings(),
          folderStatus: await store.get('folderStatus', 'ok'),
          transcripts: await listTranscripts(),
        };
        if (tabId == null) return base;
        const t = await tabState(tabId);
        const session = t.sid ? await store.get(sessionKey(t.sid), null) : null;
        const { selfName } = base.settings;
        const rename = (sp) => (selfName && /^you$/i.test(sp) ? selfName : sp);
        const speakers = session ? [...new Set(session.order.map((id) => rename(session.entries[id].speaker)))] : [];
        return {
          ...base,
          paused: t.paused,
          platform: t.platform || null,
          captionsVisible: Date.now() - (t.captionsAt || 0) < 25000,
          call: Date.now() - (t.callAt || 0) < 15000 ? t.call : null,
          contentScript: Date.now() - Math.max(t.callAt || 0, t.seenAt || 0) < 15000,
          session: session && {
            ...summary(session),
            speakers,
            last: session.order.slice(-3).map((id) => ({ ...session.entries[id], speaker: rename(session.entries[id].speaker) })),
          },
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
        session.savedPath = path;
        await store.set(sessionKey(session.sid), session);
        return { ok: true, filename: session.filename, path };
      });
    case 'mt:end':
      return run(async () => {
        const t = await tabState(tabId);
        if (!t.sid) return { ok: false, error: 'Nothing captured yet' };
        return finalize(t.sid, 'manual');
      });
    case 'mt:resave': // write the file to the save folder again
      return run(async () => {
        const session = await store.get(sessionKey(msg.sid), null);
        if (!session) return { ok: false, error: 'That transcript was deleted' };
        if (!session.savedAt) return finalize(session.sid, session.endReason || 'manual');
        session.savedPath = await writeFile(session);
        await store.set(sessionKey(session.sid), session);
        return { ok: true, filename: session.filename, path: session.savedPath };
      });
    case 'mt:download': // "Download" in the popup: the browser asks where to save it
      return run(async () => {
        const session = await store.get(sessionKey(msg.sid), null);
        if (!session) return { ok: false, error: 'That transcript was deleted' };
        await download(MT.formatTranscript(session, await getSettings()), MT.basename(session.filename), true);
        return { ok: true };
      });
    case 'mt:text':
      return run(async () => {
        const session = await store.get(sessionKey(msg.sid), null);
        if (!session) return { ok: false, error: 'That transcript was deleted' };
        return {
          ok: true,
          text: MT.formatTranscript(session, await getSettings()),
          filename: MT.basename(session.filename),
          summary: summary(session),
        };
      });
    case 'mt:openFolder':
      return run(openFolder);
    case 'mt:delete':
      return run(async () => {
        const tabs = await getTabs();
        if (Object.values(tabs).some((t) => t.sid === msg.sid)) return { ok: false, error: 'This meeting is still being recorded' };
        await store.remove(sessionKey(msg.sid));
        return { ok: true };
      });
    case 'mt:settings':
      return run(async () => {
        const settings = { ...(await getSettings()), ...msg.settings };
        settings.folder = MT.cleanFolder(settings.folder);
        if (settings.saveTo !== 'folder') settings.saveTo = 'downloads';
        await store.set('settings', settings);
        settings.selfName = MT.normalize(settings.selfName).slice(0, 80);
        if (msg.settings && 'saveTo' in msg.settings) await setFolderStatus('ok');
        const tabs = await getTabs();
        for (const [id, t] of Object.entries(tabs)) tellTab(Number(id), !t.paused, settings.autoCaptions);
        return { ok: true, settings };
      });
    case 'mt:folderStatus':
      return run(async () => {
        await setFolderStatus(msg.status);
        return { ok: true };
      });
    case 'mt:captionsOn':
      return run(async () => {
        await injectIntoOpenMeetingTabs(); // in case this tab has no content script yet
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

// The tab went to another website. Without the "tabs" permission the URL of a non-meeting
// page is hidden from us (tab.url is empty), which is itself the signal.
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (!info.url && info.status !== 'loading') return;
  const url = info.url || (tab && (tab.pendingUrl || tab.url)) || '';
  if (MEETING_URL_RE.test(url)) return;
  locked(async () => {
    const tabs = await getTabs();
    const t = tabs[tabId];
    if (t && t.sid) await finalize(t.sid, 'left-meeting-site');
  });
});

// Every 5 minutes: save meetings that went quiet (e.g. browser crashed mid-call) and
// delete transcripts older than 60 days from the extension (the .txt files stay on disk).
async function sweep() {
  const now = Date.now();
  const all = await chrome.storage.local.get(null);
  const oldProbes = Object.keys(all).filter((k) => k.startsWith('probe:') && now - (all[k].at || 0) > 24 * 3600 * 1000);
  if (oldProbes.length) await chrome.storage.local.remove(oldProbes);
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

chrome.runtime.onInstalled.addListener((details) => {
  locked(async () => {
    const saved = await store.get('settings', null);
    await store.remove('recent'); // old list format; transcripts are listed from storage now
    if (saved) {
      // Updating an existing install: keep its folder, don't show the welcome page again.
      const migrated = { ...saved, setupDone: true };
      if (saved.folder === 'meetings') migrated.folder = 'transcripts';
      await store.set('settings', migrated);
    } else if (details.reason === 'install') {
      chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html?welcome=1') });
    }
  });
  setup();
  injectIntoOpenMeetingTabs();
});

chrome.runtime.onStartup.addListener(async () => {
  // Tab ids change after a browser restart; drop the old mapping.
  await locked(() => store.set('tabs', {}));
  setup();
  injectIntoOpenMeetingTabs();
});
