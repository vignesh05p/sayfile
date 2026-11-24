// Runs inside the Teams web page. Reads live captions and sends them to background.js.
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
      '[data-tid="hangup-leave-button"]',
      '[data-tid="hangup-end-meeting-button"]',
      '[data-tid="anon-hangup-button"]',
      '[data-tid="call-hangup"]',
      '[data-tid="hangup-button"]',
    ],
    // Turning captions on. 2026 Teams: one "Captions" toggle (toolbar or More menu) whose
    // data-tid ends in -on / -off. Older Teams: More > Language and speech > Turn on live captions.
    more: ['#callingButtons-showMoreBtn', 'button[data-tid="more-button"]', 'button[data-tid="callingButtons-showMoreBtn"]'],
    captionsToggle: ['[id="closed-captions-button"]', '[data-tid^="closed-captions-button"]'],
    languageSpeech: ['#LanguageSpeechMenuControl-id', '[data-tid="LanguageSpeechMenuControl-id"]'],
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
  const visible = (el) => !!el && el.isConnected && !el.closest('[hidden],[aria-hidden="true"]') && el.getClientRects().length > 0;
  const findFirst = (list) => {
    for (const sel of list) {
      for (const el of document.querySelectorAll(sel)) if (visible(el)) return el;
    }
    return null;
  };
  const labelOf = (el) => MT.normalize(el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent);
  const byLabel = (selector, re) => [...document.querySelectorAll(selector)].find((el) => visible(el) && re.test(labelOf(el))) || null;
  const MENU_ITEMS = '[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="option"]';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Poll until fn() returns something truthy (Teams menus render a moment after a click).
  async function waitFor(fn, timeoutMs) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const v = fn();
      if (v || Date.now() > end) return v;
      await sleep(100);
    }
  }

  const inCall = () => !!findFirst(SELECTORS.hangup) || !!byLabel('button', /^(leave|hang up)(\s*\(.*\))?$/i);
  const captionsShowing = () => SELECTORS.wrapper.some((sel) => document.querySelector(sel)) || !!document.querySelector(TEXT_SEL);

  function toggleIsOn(t) {
    return (
      t.getAttribute('data-tid') === 'closed-captions-button-on' ||
      t.getAttribute('aria-checked') === 'true' ||
      t.getAttribute('aria-pressed') === 'true' ||
      /^(turn off|hide)\b/i.test(labelOf(t))
    );
  }
  function findCaptionsToggle() {
    return findFirst(SELECTORS.captionsToggle) || byLabel(`button,${MENU_ITEMS}`, /^(captions|live captions|turn on live captions|show live captions)$/i);
  }
  function moreButton() {
    return findFirst(SELECTORS.more) || byLabel('button', /^more( actions| options)?$/i);
  }
  function closeMenu() {
    const more = moreButton();
    if (more && more.getAttribute('aria-expanded') === 'true') more.click();
  }

  // Returns true when captions are on afterwards.
  async function enableCaptions() {
    if (captionsShowing()) return true;
    let toggle = findCaptionsToggle();
    if (toggle && !/^menuitem/.test(toggle.getAttribute('role') || '')) {
      if (!toggleIsOn(toggle)) toggle.click(); // Captions pinned to the toolbar
    } else {
      const more = moreButton();
      if (!more) return false;
      if (more.getAttribute('aria-expanded') !== 'true') more.click();
      const findLang = () => findFirst(SELECTORS.languageSpeech) || byLabel(MENU_ITEMS, /^language and speech$/i);
      // New Teams has Captions right in the More menu; older Teams has it under Language and speech.
      await waitFor(() => findCaptionsToggle() || findLang(), 2000);
      toggle = findCaptionsToggle();
      if (!toggle) {
        const lang = findLang();
        if (!lang) return closeMenu(), false;
        lang.click();
        toggle = await waitFor(findCaptionsToggle, 2000);
      }
      if (toggle && !toggleIsOn(toggle)) toggle.click();
      await waitFor(captionsShowing, 1000);
      closeMenu();
    }
    return !!(await waitFor(captionsShowing, 3000));
  }

  // Per call: try a few times until captions appear, then leave them alone (so turning them
  // off by hand mid-meeting is respected).
  const call = { on: false, captionsSeen: false, tries: 0, lastTry: 0, busy: false, state: 'idle' };
  let autoCaptions = true;
  async function watchCall() {
    const now = Date.now();
    if (!inCall()) {
      if (call.on) Object.assign(call, { on: false, captionsSeen: false, tries: 0, lastTry: 0, state: 'idle' });
      return;
    }
    if (!call.on) Object.assign(call, { on: true, since: now, state: 'in-call' });
    if (captionsShowing()) {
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
      if (await enableCaptions()) {
        call.captionsSeen = true;
        call.state = 'captions-on';
        queueScan();
      }
    } catch (err) {
      console.warn('[meeting-transcriber] could not turn on captions', err);
    } finally {
      call.busy = false;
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

  // Teams can change a caption's text (or reuse its element for the next speaker) before the
  // next scan runs. The mutation records still hold the previous text: store that first, so
  // the last words of a line are never lost.
  function captureOldText(m, now) {
    let el = null;
    let old = null;
    if (m.type === 'characterData') {
      el = m.target.parentElement && m.target.parentElement.closest(TEXT_SEL);
      if (el && el.childNodes.length === 1) old = m.oldValue;
    } else if (m.type === 'childList' && m.target.nodeType === 1 && m.removedNodes.length) {
      el = m.target.matches(TEXT_SEL) ? m.target : null;
      if (el) old = [...m.removedNodes].map((n) => n.textContent).join('');
    }
    const id = el && idFor.get(el);
    const entry = id && transcript.byId.get(id);
    if (!entry || !old || !MT.sameCaption(entry.text, old)) return;
    // Speaker '' = keep the stored speaker (the name element may already show the next one).
    const res = transcript.upsert(id, '', old, now);
    if (res && res.entry.id === id && res.changed) dirty.add(id);
  }

  // A row can leave the page (Teams' list scrolls) before the next scan sees its last words.
  // Removed nodes still hold their final text, so read them here before they are gone.
  function onMutations(mutations) {
    if (active) {
      const now = Date.now();
      for (const m of mutations) captureOldText(m, now);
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

  // Diagnostic snapshot of how this Teams page is built (stored locally only), so the
  // selectors can be fixed when Microsoft changes Teams.
  let lastProbe = 0;
  function probe() {
    const tids = new Map();
    document.querySelectorAll('[data-tid]').forEach((el) => {
      const t = el.getAttribute('data-tid');
      if (/capt|cc|hangup|leave|more|author|transcript|subtitle/i.test(t)) tids.set(t, (tids.get(t) || 0) + 1);
    });
    const buttons = [...document.querySelectorAll('button,[role="button"]')]
      .filter(visible)
      .slice(0, 60)
      .map((b) => `${b.id ? '#' + b.id + ' ' : ''}${b.getAttribute('data-tid') ? '[' + b.getAttribute('data-tid') + '] ' : ''}${labelOf(b).slice(0, 40)}`);
    // Where does visible caption-like text live? Look for the speaker-name + text pattern.
    const sample = [];
    for (const el of document.querySelectorAll('[data-tid*="caption" i],[class*="caption" i],[id*="caption" i],[aria-live]')) {
      if (sample.length >= 8) break;
      sample.push(`${el.tagName.toLowerCase()} tid=${el.getAttribute('data-tid') || ''} id=${el.id || ''} cls=${String(el.className || '').slice(0, 60)} live=${el.getAttribute('aria-live') || ''} role=${el.getAttribute('role') || ''} text=${MT.normalize(el.textContent).slice(0, 80)}`);
    }
    const iframes = [...document.querySelectorAll('iframe')].map((f) => (f.src || '(no src)').slice(0, 80));
    return {
      url: location.origin + location.pathname,
      top: window === window.top,
      at: Date.now(),
      v: chrome.runtime.getManifest().version,
      inCall: inCall(),
      captionsShowing: captionsShowing(),
      counts: { wrapper: SELECTORS.wrapper.map((s) => document.querySelectorAll(s).length), text: document.querySelectorAll(TEXT_SEL).length, author: document.querySelectorAll(AUTHOR_SEL).length },
      tids: [...tids].slice(0, 60),
      buttons,
      sample,
      iframes,
      shadowHosts: [...document.querySelectorAll('*')].filter((e) => e.shadowRoot).length,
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
      title: document.title,
      entries,
      captionsVisible: Date.now() - lastCaptionSeen < 15000,
      call: call.on ? call.state : null,
      ...(Date.now() - lastProbe > 15000 ? ((lastProbe = Date.now()), { probe: probe() }) : {}),
      ...extra,
    });
  }

  function onClick(ev) {
    const btn = ev.target && ev.target.closest && ev.target.closest('button, [role="button"], [role="menuitem"]');
    if (!btn || call.busy) return; // ignore our own clicks while turning captions on
    // Only the call's Leave / End / Hang up buttons, not "Leave chat", "Leave team" etc.
    const labels = [btn.getAttribute('aria-label'), btn.textContent].map(MT.normalize).filter(Boolean);
    const isHangupLabel = (l) =>
      /^(leave|hang up|end)(\s*\(.*\))?$/i.test(l) || // "Leave", "Leave (Ctrl+Shift+H)"
      /^(leave|end) (the )?(meeting|call)\b/i.test(l) ||
      /^end meeting for (all|everyone)\b/i.test(l) ||
      /^hang up\b/i.test(l);
    const isHangup = SELECTORS.hangup.some((s) => btn.matches(s)) || labels.some(isHangupLabel);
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
      } else if (msg && msg.type === 'mt:captionsOn' && inCall()) {
        // "Turn captions on" from the popup: try again now, even after earlier failures.
        Object.assign(call, { tries: 0, lastTry: 0, captionsSeen: false });
        call.since = 0;
        watchCall().then(() => reply({ ok: captionsShowing(), state: call.state }));
        return true;
      }
    });
    chrome.runtime.sendMessage({ type: 'mt:hello' }, (res) => {
      void chrome.runtime.lastError;
      active = !!(res && res.active);
      if (res && res.autoCaptions !== undefined) autoCaptions = !!res.autoCaptions;
      queueScan();
      watchCall();
    });
  }

  start();
})();
