// Microsoft Teams (web) adapter: where the captions are, how to turn them on, how a call ends.
// If Teams changes its page, update SELECTORS below.
(function (root) {
  'use strict';
  const MT = root.MT;
  const { visible, findFirst, labelOf, byLabel, MENU_ITEMS, waitFor } = root.MTDom;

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

  const inCall = () => !!findFirst(SELECTORS.hangup) || !!byLabel('button', /^(leave|hang up)(\s*\(.*\))?$/i);
  const captionsShowing = () =>
    SELECTORS.wrapper.some((sel) => document.querySelector(sel)) || !!document.querySelector(TEXT_SEL);

  function toggleIsOn(t) {
    return (
      t.getAttribute('data-tid') === 'closed-captions-button-on' ||
      t.getAttribute('aria-checked') === 'true' ||
      t.getAttribute('aria-pressed') === 'true' ||
      /^(turn off|hide)\b/i.test(labelOf(t))
    );
  }
  function findCaptionsToggle() {
    return (
      findFirst(SELECTORS.captionsToggle) ||
      byLabel(`button,${MENU_ITEMS}`, /^(captions|live captions|turn on live captions|show live captions)$/i)
    );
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

  // Pair each caption text with the speaker name that comes before it in page order.
  // (Teams' host and guest views nest the rows differently, so order is the reliable link.)
  function itemsIn(rootEl) {
    const out = [];
    let speaker = '';
    const nodes = rootEl.matches && rootEl.matches(TEXT_SEL) ? [rootEl] : rootEl.querySelectorAll(BOTH_SEL);
    for (const el of nodes) {
      if (el.matches(AUTHOR_SEL)) {
        speaker = el.textContent;
        continue;
      }
      out.push({ el, speaker, text: el.textContent });
    }
    return out;
  }

  function items(rootEl) {
    if (rootEl) return itemsIn(rootEl);
    const roots = [];
    for (const sel of SELECTORS.wrapper) document.querySelectorAll(sel).forEach((el) => roots.push(el));
    return (roots.length ? roots : [document]).flatMap(itemsIn);
  }

  // Only the call's Leave / End / Hang up buttons, not "Leave chat", "Leave team" etc.
  function isHangup(btn) {
    const labels = [btn.getAttribute('aria-label'), btn.textContent].map(MT.normalize).filter(Boolean);
    const isHangupLabel = (l) =>
      /^(leave|hang up|end)(\s*\(.*\))?$/i.test(l) || // "Leave", "Leave (Ctrl+Shift+H)"
      /^(leave|end) (the )?(meeting|call)\b/i.test(l) ||
      /^end meeting for (all|everyone)\b/i.test(l) ||
      /^hang up\b/i.test(l);
    return SELECTORS.hangup.some((s) => btn.matches(s)) || labels.some(isHangupLabel);
  }

  function probe() {
    const tids = new Map();
    document.querySelectorAll('[data-tid]').forEach((el) => {
      const t = el.getAttribute('data-tid');
      if (/capt|cc|hangup|leave|more|author|transcript|subtitle/i.test(t)) tids.set(t, (tids.get(t) || 0) + 1);
    });
    return {
      counts: {
        wrapper: SELECTORS.wrapper.map((s) => document.querySelectorAll(s).length),
        text: document.querySelectorAll(TEXT_SEL).length,
        author: document.querySelectorAll(AUTHOR_SEL).length,
      },
      tids: [...tids].slice(0, 60),
    };
  }

  root.MTPlatform = {
    id: 'teams',
    rolling: false,
    // Teams shrinks the call into a small window when you open Chat etc., so a missing call UI
    // does not mean the meeting is over. The file is saved on Leave / tab close instead.
    endWhenCallGone: false,
    title: () => document.title,
    inCall,
    captionsShowing,
    enableCaptions,
    items,
    textElement: (node) => (node && node.parentElement ? node.parentElement.closest(TEXT_SEL) : null),
    isTextElement: (el) => el.matches(TEXT_SEL),
    hasCaptions: (node) => node.matches(TEXT_SEL) || !!node.querySelector(TEXT_SEL),
    isHangup,
    probe,
    visible,
  };
})(globalThis);
