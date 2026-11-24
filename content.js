// Runs inside the Teams web page. Reads live captions and sends them to background.js.
(() => {
  'use strict';
  if (window.__meetingTranscriberLoaded) return;
  window.__meetingTranscriberLoaded = true;

  // Teams caption markup (new Teams web). If Teams changes its page, update these lists.
  const SELECTORS = {
    wrapper: [
      '[data-tid="closed-caption-renderer-wrapper"]',
      '[data-tid="closed-caption-v2-window-wrapper"]',
      '[data-tid="closed-captions-renderer"]',
    ],
    author: ['[data-tid="author"]', '.ui-chat__message__author'],
    text: ['[data-tid="closed-caption-text"]'],
    hangup: [
      '#hangup-button',
      '[data-tid="hangup-main-btn"]',
      '[data-tid="call-hangup"]',
      '[data-tid="hangup-button"]',
    ],
  };
  const AUTHOR_SEL = SELECTORS.author.join(',');
  const TEXT_SEL = SELECTORS.text.join(',');
  const BOTH_SEL = `${AUTHOR_SEL},${TEXT_SEL}`;

  const MT = globalThis.MT;
  const transcript = new MT.Transcript();
  const idFor = new WeakMap(); // caption element -> entry id
  const elementFor = new Map(); // entry id -> caption element
  const dirty = new Set();

  let active = false;
  let lastCaptionSeen = 0;
  let scanQueued = false;
  let observer = null;

  function send(msg) {
    try {
      chrome.runtime.sendMessage(msg, () => void chrome.runtime.lastError);
    } catch (_) {
      // Extension was reloaded; this old content script can no longer talk to it.
    }
  }

  function captionRoots() {
    const roots = [];
    for (const sel of SELECTORS.wrapper) document.querySelectorAll(sel).forEach((el) => roots.push(el));
    return roots.length ? roots : [document];
  }

  // Pair each caption text with the speaker name that comes before it in page order.
  // (Teams' host and guest views nest the rows differently, so order is the reliable link.)
  function captureFrom(root, now) {
    let speaker = '';
    let found = 0;
    const nodes = root.matches && root.matches(TEXT_SEL) ? [root] : root.querySelectorAll(BOTH_SEL);
    for (const el of nodes) {
      if (el.matches(AUTHOR_SEL)) {
        speaker = el.textContent;
        continue;
      }
      found++;
      if (!active) continue;
      const known = idFor.get(el) || null;
      const res = transcript.upsert(known, speaker, el.textContent, now, (id) => {
        const old = elementFor.get(id);
        return !old || !old.isConnected;
      });
      if (!res) continue;
      idFor.set(el, res.entry.id);
      elementFor.set(res.entry.id, el);
      if (res.changed) dirty.add(res.entry.id);
    }
    return found;
  }

  function scan() {
    scanQueued = false;
    const now = Date.now();
    let found = 0;
    for (const root of captionRoots()) found += captureFrom(root, now);
    if (found) lastCaptionSeen = now;
  }

  // A row can leave the page (Teams' list scrolls) before the next scan sees its last words.
  // Removed nodes still hold their final text, so read them here before they are gone.
  function onMutations(mutations) {
    if (active) {
      const now = Date.now();
      for (const m of mutations) {
        for (const node of m.removedNodes) {
          if (node.nodeType === 1 && (node.matches(TEXT_SEL) || node.querySelector(TEXT_SEL))) captureFrom(node, now);
        }
      }
    }
    queueScan();
  }

  function queueScan() {
    if (scanQueued) return;
    scanQueued = true;
    setTimeout(scan, 250);
  }

  function flush(extra) {
    const entries = [];
    for (const id of dirty) {
      const e = transcript.byId.get(id);
      if (e) entries.push({ ...e });
    }
    dirty.clear();
    // Forget elements that left the page long ago so the map does not grow forever.
    for (const [id, el] of elementFor) {
      if (!el.isConnected && Date.now() - (transcript.byId.get(id)?.u || 0) > 120000) elementFor.delete(id);
    }
    send({
      type: 'mt:update',
      title: document.title,
      entries,
      captionsVisible: Date.now() - lastCaptionSeen < 15000,
      ...extra,
    });
  }

  function onClick(ev) {
    const btn = ev.target && ev.target.closest && ev.target.closest('button, [role="button"], [role="menuitem"]');
    if (!btn) return;
    const label = `${btn.getAttribute('aria-label') || ''} ${btn.textContent || ''}`.trim();
    const isHangup =
      SELECTORS.hangup.some((s) => btn.matches(s)) ||
      /^(leave|end meeting|end call|hang up)\b/i.test(label) ||
      /\b(leave|hang up)\b.*\b(call|meeting)\b/i.test(label);
    if (!isHangup) return;
    // Catch the last captions, then tell the background to save the file.
    scan();
    flush();
    setTimeout(() => {
      scan();
      flush({ end: 'left-call' });
    }, 1500);
  }

  function start() {
    observer = new MutationObserver(onMutations);
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    document.addEventListener('click', onClick, true);
    window.addEventListener('pagehide', () => {
      scan();
      flush();
    });
    setInterval(() => {
      scan();
      if (dirty.size || active) flush();
    }, 2000);

    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === 'mt:state') {
        active = !!msg.active;
        if (active) queueScan();
      }
    });
    chrome.runtime.sendMessage({ type: 'mt:hello' }, (res) => {
      void chrome.runtime.lastError;
      active = !!(res && res.active);
      queueScan();
    });
  }

  start();
})();
