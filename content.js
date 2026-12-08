// Runs inside the meeting page (Teams or Google Meet). Reads the live captions through the
// platform adapter (platforms/*.js) and sends them to background.js.
(() => {
  'use strict';
  // Skip if a working copy already runs here. After the extension is reloaded the old copy
  // is dead (it can't reach the extension any more), so a fresh one takes over.
  if (window.__meetingTranscriberAlive && window.__meetingTranscriberAlive()) return;
  if (window.__meetingTranscriberStop) window.__meetingTranscriberStop();
  const alive = () => {
    try {
      return !!(chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  };
  window.__meetingTranscriberAlive = alive;

  const MT = globalThis.MT;
  const P = globalThis.MTPlatform;
  if (!MT || !P) return;

  const transcript = new MT.Transcript(null, { rolling: P.rolling });
  const idFor = new WeakMap(); // caption element -> entry id
  const elementFor = new Map(); // entry id -> caption element
  const dirty = new Set();

  let active = false;
  let lastCaptionSeen = 0;
  let scanQueued = false;
  let observer = null;
  let ended = false; // this call's file was already requested (Leave clicked / call UI gone)

  let timers = [];
  function stop() {
    if (observer) observer.disconnect();
    timers.forEach(clearInterval);
    timers = [];
    document.removeEventListener('click', onClick, true);
  }
  window.__meetingTranscriberStop = stop;

  function send(msg) {
    if (!alive()) return stop(); // extension was reloaded; the new copy takes over
    try {
      chrome.runtime.sendMessage(msg, () => void chrome.runtime.lastError);
    } catch (_) {
      stop();
    }
  }

  // --- meeting detection and turning captions on automatically ----------------------------
  // Per call: try a few times until captions appear, then leave them alone (so turning them
  // off by hand mid-meeting is respected).
  const call = { on: false, captionsSeen: false, tries: 0, lastTry: 0, busy: false, state: 'idle', goneSince: 0 };
  let autoCaptions = true;

  function callEnded() {
    Object.assign(call, { on: false, captionsSeen: false, tries: 0, lastTry: 0, state: 'idle', goneSince: 0 });
    if (P.endWhenCallGone && !ended && transcript.entries.length) endCall('left-call');
  }

  async function watchCall() {
    const now = Date.now();
    if (!P.inCall()) {
      if (!call.on) return;
      // The call UI can flicker while the page re-renders: wait a few seconds before deciding.
      if (!call.goneSince) call.goneSince = now;
      if (now - call.goneSince > 4000) callEnded();
      return;
    }
    call.goneSince = 0;
    if (!call.on) {
      Object.assign(call, { on: true, since: now, state: 'in-call' });
      ended = false;
    }
    if (P.captionsShowing()) {
      call.captionsSeen = true;
      call.state = 'captions-on';
      return;
    }
    if (call.captionsSeen) {
      call.state = 'captions-off';
      return;
    }
    if (!active || !autoCaptions || call.busy) return;
    if (call.tries >= 6) {
      call.state = 'enable-failed';
      return;
    }
    if (now - call.lastTry < 5000) return; // a failed try (UI still loading) is retried after 5 s
    call.busy = true;
    call.tries++;
    call.lastTry = now;
    call.state = 'enabling';
    try {
      if (await P.enableCaptions()) {
        call.captionsSeen = true;
        call.state = 'captions-on';
        queueScan();
      }
    } catch (err) {
      console.warn('[sayfile] could not turn on captions', err);
    } finally {
      call.busy = false;
    }
  }

  // --- reading captions ---------------------------------------------------------------------
  const canReuse = (id) => {
    const old = elementFor.get(id);
    return !old || !old.isConnected;
  };

  function capture(list, now) {
    let found = 0;
    for (const { el, speaker, text } of list) {
      found++;
      if (!active) continue;
      const res = transcript.upsert(idFor.get(el) || null, speaker, text, now, canReuse);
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
    if (capture(P.items(), now)) lastCaptionSeen = now;
  }

  // The page can change a caption's text (or reuse its element for the next speaker) before
  // the next scan runs. The mutation records still hold the previous text: store that first,
  // so the last words of a line are never lost.
  function captureOldText(m, now) {
    let el = null;
    let old = null;
    if (m.type === 'characterData') {
      el = P.textElement(m.target);
      if (el && el.childNodes.length === 1) old = m.oldValue;
    } else if (m.type === 'childList' && m.target.nodeType === 1 && m.removedNodes.length) {
      el = P.isTextElement(m.target) ? m.target : null;
      if (el) old = [...m.removedNodes].map((n) => n.textContent).join('');
    }
    const id = el && idFor.get(el);
    const entry = id && transcript.byId.get(id);
    if (!entry || !old || !MT.sameCaption(entry.text, old)) return;
    // Speaker '' = keep the stored speaker (the name element may already show the next one).
    const res = transcript.upsert(id, '', old, now);
    if (res && res.entry.id === id && res.changed) dirty.add(id);
  }

  // A row can leave the page (the caption list scrolls) before the next scan sees its last
  // words. Removed nodes still hold their final text, so read them before they are gone.
  function onMutations(mutations) {
    if (active) {
      const now = Date.now();
      for (const m of mutations) captureOldText(m, now);
      for (const m of mutations) {
        for (const node of m.removedNodes) {
          if (node.nodeType === 1 && P.hasCaptions(node, m.target)) capture(P.items(node), now);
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

  // Diagnostic snapshot of how the meeting page is built (kept in local storage only, never
  // sent anywhere), so the selectors can be fixed when the platform changes its page.
  let lastProbe = 0;
  function probe() {
    const buttons = [...document.querySelectorAll('button,[role="button"]')]
      .filter(P.visible)
      .slice(0, 60)
      .map((b) => `${b.id ? '#' + b.id + ' ' : ''}${b.getAttribute('data-tid') ? '[' + b.getAttribute('data-tid') + '] ' : ''}${MT.normalize(b.getAttribute('aria-label') || b.textContent).slice(0, 40)}`);
    return {
      platform: P.id,
      url: location.origin + location.pathname,
      top: window === window.top,
      at: Date.now(),
      v: chrome.runtime.getManifest().version,
      inCall: P.inCall(),
      captionsShowing: P.captionsShowing(),
      buttons,
      ...P.probe(),
    };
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
      platform: P.id,
      title: P.title(),
      entries,
      captionsVisible: Date.now() - lastCaptionSeen < 15000,
      call: call.on ? call.state : null,
      ...(Date.now() - lastProbe > 15000 ? ((lastProbe = Date.now()), { probe: probe() }) : {}),
      ...extra,
    });
  }

  // Catch the last captions, then tell the background to save the file.
  function endCall(reason) {
    ended = true;
    scan();
    flush();
    setTimeout(() => {
      scan();
      flush({ end: reason });
    }, 1500);
  }

  function onClick(ev) {
    const btn = ev.target && ev.target.closest && ev.target.closest('button, [role="button"], [role="menuitem"]');
    if (!btn || call.busy || ended) return; // ignore our own clicks while turning captions on
    if (P.isHangup(btn)) endCall('left-call');
  }

  function start() {
    observer = new MutationObserver(onMutations);
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, characterDataOldValue: true });
    document.addEventListener('click', onClick, true);
    window.addEventListener('pagehide', () => {
      scan();
      flush();
    });
    timers.push(
      setInterval(() => {
        scan();
        flush();
      }, 2000),
      setInterval(watchCall, 1000),
    );

    chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
      if (msg && msg.type === 'mt:state') {
        active = !!msg.active;
        if (msg.autoCaptions !== undefined) autoCaptions = !!msg.autoCaptions;
        if (active) queueScan();
      } else if (msg && msg.type === 'mt:captionsOn' && P.inCall()) {
        // "Turn captions on" from the popup: try again now, even after earlier failures.
        Object.assign(call, { tries: 0, lastTry: 0, captionsSeen: false });
        watchCall().then(() => reply({ ok: P.captionsShowing(), state: call.state }));
        return true;
      }
    });
    chrome.runtime.sendMessage({ type: 'mt:hello', platform: P.id }, (res) => {
      void chrome.runtime.lastError;
      active = !!(res && res.active);
      if (res && res.autoCaptions !== undefined) autoCaptions = !!res.autoCaptions;
      queueScan();
      watchCall();
    });
  }

  start();
})();
