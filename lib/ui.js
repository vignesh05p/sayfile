// Helpers shared by the popup, the settings page and the transcript viewer.
(function (root) {
  'use strict';

  function ask(type, extra = {}) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type, ...extra }, (res) => {
        void chrome.runtime.lastError;
        resolve(res || {});
      });
    });
  }

  const PLATFORM_NAMES = { teams: 'Teams', meet: 'Google Meet' };
  const PLATFORM_SHORT = { teams: 'Teams', meet: 'Meet' };

  // 16 px line icons (1.75 stroke), drawn for this extension.
  const PATHS = {
    copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8"/>',
    download: '<path d="M12 4v11"/><path d="m7 10.5 5 5 5-5"/><path d="M5 20h14"/>',
    trash: '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    folder: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.5h7.5A2.5 2.5 0 0 1 21 10v7.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    pause: '<rect x="7" y="5" width="3.5" height="14" rx="1"/><rect x="13.5" y="5" width="3.5" height="14" rx="1"/>',
    play: '<path d="M8 5.5v13a1 1 0 0 0 1.5.9l10-6.5a1 1 0 0 0 0-1.8l-10-6.5A1 1 0 0 0 8 5.5z"/>',
    save: '<path d="M5 4h11l3 3v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1z"/><path d="M8 4v5h7V4"/><path d="M8 20v-6h8v6"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    captions: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 10.5a2 2 0 1 0 0 3M17 10.5a2 2 0 1 0 0 3"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>',
    open: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4"/>',
    shield: '<path d="M12 3 5 6v5.5c0 4.4 2.9 8.2 7 9.5 4.1-1.3 7-5.1 7-9.5V6z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    left: '<path d="m14.5 6-6 6 6 6"/>',
    right: '<path d="m9.5 6 6 6-6 6"/>',
  };
  function icon(name, size = 16) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`;
  }

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'html') node.innerHTML = v;
      else if (k === 'class') node.className = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c != null && c !== false) node.append(c);
    return node;
  }

  function iconButton(name, label, onclick, cls = 'ghost icon') {
    return el('button', { class: cls, title: label, 'aria-label': label, html: icon(name), onclick });
  }

  // "Today 16:44", "Yesterday 09:10", "2 Dec 19:00", "2 Dec 2025"
  function fmtDate(ms) {
    const d = new Date(ms);
    const now = new Date();
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const dayDiff = Math.round((new Date(now.toDateString()) - new Date(d.toDateString())) / 86400000);
    if (dayDiff === 0) return `Today ${time}`;
    if (dayDiff === 1) return `Yesterday ${time}`;
    const sameYear = d.getFullYear() === now.getFullYear();
    return `${d.toLocaleDateString([], { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' })} ${sameYear ? time : ''}`.trim();
  }

  // "4 min", "1 h 05 min"
  function duration(ms) {
    const min = Math.max(0, Math.round(ms / 60000));
    if (min < 60) return `${min} min`;
    return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
  }

  function whereSaved(settings) {
    if (settings.saveTo === 'folder') return settings.dirName ? settings.dirName : 'a folder you choose';
    return `Downloads › ${settings.folder}`;
  }

  let toastTimer = null;
  function toast(text, isError) {
    if (!text) return;
    let t = document.getElementById('mt-toast');
    if (!t) {
      t = el('div', { id: 'mt-toast', class: 'toast', role: 'status', 'aria-live': 'polite' });
      document.body.append(t);
    }
    t.textContent = text;
    t.classList.toggle('error', !!isError);
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }

  async function copyTranscript(sid) {
    const res = await ask('mt:text', { sid });
    if (!res.ok) return toast(res.error || "Couldn't copy the transcript", true), false;
    await navigator.clipboard.writeText(res.text);
    toast('Transcript copied');
    return true;
  }

  async function downloadTranscript(sid) {
    const res = await ask('mt:download', { sid });
    if (!res.ok) toast(res.error || "Couldn't download the transcript", true);
    return !!res.ok;
  }

  function openViewer(sid) {
    chrome.tabs.create({ url: chrome.runtime.getURL(`viewer/viewer.html?sid=${encodeURIComponent(sid)}`) });
  }

  // Delete asks twice: the trash icon turns into a red "Delete" button for 3 seconds.
  function deleteButton(sid, onDeleted) {
    const btn = iconButton('trash', 'Delete from Sayfile (the file on disk stays)');
    let timer = null;
    const disarm = () => {
      clearTimeout(timer);
      timer = null;
      btn.className = 'ghost icon';
      btn.innerHTML = icon('trash');
      btn.setAttribute('aria-label', 'Delete from Sayfile (the file on disk stays)');
    };
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!timer) {
        btn.className = 'danger-armed';
        btn.textContent = 'Delete';
        btn.setAttribute('aria-label', 'Click again to delete');
        timer = setTimeout(disarm, 3000);
        return;
      }
      disarm();
      const res = await ask('mt:delete', { sid });
      if (res.ok) {
        toast('Transcript deleted');
        onDeleted && onDeleted();
      } else toast(res.error || "Couldn't delete it", true);
    });
    btn.addEventListener('keydown', (e) => e.key === 'Escape' && disarm());
    btn.addEventListener('blur', () => timer && setTimeout(() => document.activeElement !== btn && disarm(), 150));
    return btn;
  }

  // One transcript in a list. Click the row to read it; icons copy, download or delete.
  function transcriptRow(t, { onChange, showPath } = {}) {
    const meta = el('span', { class: 'row-meta' },
      el('span', { class: 'num' }, fmtDate(t.startedAt)),
      el('span', { class: 'chip' }, PLATFORM_SHORT[t.platform] || 'Meeting'),
      el('span', { class: 'num' }, `${t.lines} ${t.lines === 1 ? 'line' : 'lines'}`),
      t.error ? el('span', { class: 'chip bad' }, 'Not saved') : null,
    );
    const live = !t.savedAt && !t.error;
    const open = el('button', { class: 'row-open', title: live ? 'Recording now. Open the transcript so far' : 'Open transcript', onclick: () => openViewer(t.sid) },
      el('span', { class: 'row-title' }, live ? el('span', { class: 'dot on', 'aria-label': 'Recording' }) : null, t.title),
      meta,
      showPath ? el('span', { class: 'row-path faint' }, t.savedPath || t.filename) : null,
    );
    const copyBtn = iconButton('copy', 'Copy text', async (e) => {
      e.stopPropagation();
      if (await copyTranscript(t.sid)) {
        copyBtn.innerHTML = icon('check');
        setTimeout(() => (copyBtn.innerHTML = icon('copy')), 1400);
      }
    });
    const actions = el('span', { class: 'row-actions' },
      copyBtn,
      iconButton('download', 'Download .txt', (e) => (e.stopPropagation(), downloadTranscript(t.sid))),
      deleteButton(t.sid, onChange),
    );
    return el('li', { class: 'row' }, open, actions);
  }

  // The logo mark (same drawing as brand/logo.svg): an S made of three lines of text.
  let markCount = 0;
  function markSvg(size) {
    const id = `sf-tile-${++markCount}`;
    return `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 96 96" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3D7DFF"/><stop offset="1" stop-color="#1B4FD8"/></linearGradient></defs><rect width="96" height="96" rx="22" fill="url(#${id})"/><path d="M64 27H41A11.5 11.5 0 0 0 41 50H55A11.5 11.5 0 0 1 55 73H31" fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/><circle cx="75" cy="27" r="5.5" fill="#FF5D52"/></svg>`;
  }

  root.MTUI = {
    ask,
    PLATFORM_NAMES,
    PLATFORM_SHORT,
    icon,
    el,
    iconButton,
    fmtDate,
    duration,
    whereSaved,
    toast,
    copyTranscript,
    downloadTranscript,
    openViewer,
    deleteButton,
    transcriptRow,
    markSvg,
  };
})(globalThis);
