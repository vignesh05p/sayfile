// Google Meet adapter: where the captions are, how to turn them on, how a call ends.
//
// Meet's class names are generated and change every few months, so every lookup has a
// fallback that relies on structure or accessible labels instead:
//   captions region   [role="region"] labelled "Captions" (present even while captions are off)
//   one caption block = speaker name element followed by the text element
//   buttons           icon ligatures ("call_end", "closed_caption_off") or aria-labels
// If Meet changes its page, update KNOWN below (right-click a caption > Inspect).
(function (root) {
  'use strict';
  const MT = root.MT;
  const { visible, byLabel, iconButton, iconOf, labelOf, waitFor } = root.MTDom;

  const KNOWN = {
    region: ['[role="region"][aria-label*="caption" i]', 'div[role="region"][tabindex="0"]', '.a4cQT', '[jsname="dsyhDe"]'],
    block: '.nMcdL, .TBMuR, .CNusmb',
    name: '.NWpY1d, .KcIKyf, .zs7s8d, .jxFHg',
    text: '.ygicle, .bh44bd, .iTTPOb, [jsname="tgaKEf"]',
    title: '.u6vdEc, [data-meeting-title]',
  };
  const ANY_KNOWN = `${KNOWN.block}, ${KNOWN.text}`;

  const norm = MT.normalize;

  function regions() {
    for (const sel of KNOWN.region) {
      const found = [...document.querySelectorAll(sel)].filter((r) => !r.closest('[role="dialog"]'));
      if (found.length) return found;
    }
    return [];
  }
  const inRegion = (el) => !!el && regions().some((r) => r.contains(el));

  // Structural fallback when none of the known classes match: a text element whose previous
  // sibling is a short speaker name, inside a small block, with no buttons around.
  function guessTextElements(rootEl) {
    const out = [];
    for (const el of rootEl.querySelectorAll('div, span')) {
      const prev = el.previousElementSibling;
      if (!prev || !el.parentElement || el.parentElement.childElementCount > 3) continue;
      const name = norm(prev.textContent);
      if (!name || name.length > 80 || !norm(el.textContent)) continue;
      if (el.querySelector('button, [role="button"], div div') || prev.querySelector('button, [role="button"]')) continue;
      if (out.some((o) => o.contains(el))) continue;
      out.push(el);
    }
    return out;
  }

  function speakerFor(textEl) {
    const block = textEl.closest(KNOWN.block) || textEl.parentElement;
    const nameEl = (block && block.querySelector(KNOWN.name)) || textEl.previousElementSibling;
    return nameEl && nameEl !== textEl && !nameEl.contains(textEl) ? norm(nameEl.textContent) : '';
  }

  function itemsIn(rootEl) {
    let texts = [];
    if (rootEl.matches && rootEl.matches(KNOWN.text)) texts = [rootEl];
    else texts = [...rootEl.querySelectorAll(KNOWN.text)];
    if (!texts.length) texts = guessTextElements(rootEl);
    const out = [];
    let last = '';
    for (const el of texts) {
      const speaker = speakerFor(el) || last; // a follow-on block may omit the name
      last = speaker;
      out.push({ el, speaker, text: el.textContent });
    }
    return out;
  }

  function items(rootEl) {
    if (rootEl) return itemsIn(rootEl);
    return regions().flatMap(itemsIn);
  }

  // --- captions button ------------------------------------------------------------------
  const CC_ICONS = ['closed_caption_off', 'closed_caption', 'translate_cc', 'subtitles', 'subtitles_off'];
  function captionsButton() {
    const visibleBtn =
      iconButton(CC_ICONS) ||
      byLabel('button', /^turn (on|off) captions\b/i) ||
      [...document.querySelectorAll('button[jsname="r8qRAd"]')].find(visible);
    if (visibleBtn) return visibleBtn;
    // Hidden in the overflow menu on narrow windows: still readable, not clickable.
    for (const icon of document.querySelectorAll('.google-symbols, .google-material-icons, .material-icons-extended')) {
      if (CC_ICONS.includes(norm(icon.textContent))) return icon.closest('button') || null;
    }
    return document.querySelector('button[jsname="r8qRAd"]');
  }

  // 'on' | 'off' | null (unknown)
  function captionsState() {
    const btn = captionsButton();
    if (!btn) return null;
    const pressed = btn.getAttribute('aria-pressed');
    if (pressed === 'true') return 'on';
    if (pressed === 'false') return 'off';
    const label = labelOf(btn);
    if (/^turn off captions/i.test(label)) return 'on';
    if (/^turn on captions/i.test(label)) return 'off';
    return null;
  }

  function captionsShowing() {
    const state = captionsState();
    if (state) return state === 'on';
    return items().some((i) => norm(i.text));
  }

  // Meet's own keyboard shortcut for captions is "c".
  function pressC() {
    const opts = { key: 'c', code: 'KeyC', keyCode: 67, which: 67, bubbles: true, cancelable: true };
    document.dispatchEvent(new KeyboardEvent('keydown', opts));
    document.dispatchEvent(new KeyboardEvent('keyup', opts));
  }

  // Returns true when captions are on afterwards. Never toggles when the state is unknown,
  // because the button and the shortcut both toggle (they could turn captions off).
  async function enableCaptions() {
    if (captionsState() === 'on') return true;
    let btn = captionsButton();
    if (!btn || captionsState() !== 'off') return captionsShowing();
    if (visible(btn)) {
      btn.click();
      if (await waitFor(() => captionsState() === 'on', 2500)) return true;
    }
    if (captionsState() === 'off') {
      pressC();
      if (await waitFor(() => captionsState() === 'on', 2500)) return true;
    }
    return captionsState() === 'on';
  }

  // --- call state -------------------------------------------------------------------------
  const inCall = () =>
    !!iconButton(['call_end']) ||
    !!byLabel('button', /^leave call\b/i) ||
    [...document.querySelectorAll('button[jsname="CQylAd"]')].some(visible);

  function isHangup(btn) {
    const label = labelOf(btn);
    return (
      iconOf(btn) === 'call_end' ||
      btn.matches('[jsname="CQylAd"]') ||
      /^leave call\b/i.test(label) ||
      /^end (the )?call for everyone\b/i.test(label)
    );
  }

  function title() {
    for (const el of document.querySelectorAll(KNOWN.title)) {
      const t = norm(el.getAttribute('data-meeting-title') || el.textContent);
      if (t) return t;
    }
    const code = (location.pathname.match(/^\/([a-z]{3,4}-[a-z]{3,4}-[a-z]{3,4})/) || [])[1];
    return MT.cleanTitle(document.title) || code || '';
  }

  function probe() {
    const icons = new Set();
    document.querySelectorAll('.google-symbols, .google-material-icons, .material-icons-extended').forEach((i) => {
      if (icons.size < 60) icons.add(norm(i.textContent));
    });
    return {
      counts: {
        regions: regions().length,
        block: document.querySelectorAll(KNOWN.block).length,
        name: document.querySelectorAll(KNOWN.name).length,
        text: document.querySelectorAll(KNOWN.text).length,
        items: items().length,
      },
      captionsState: captionsState(),
      regionLabels: [...document.querySelectorAll('[role="region"]')].map((r) => r.getAttribute('aria-label') || '').slice(0, 10),
      icons: [...icons],
    };
  }

  root.MTPlatform = {
    id: 'meet',
    rolling: true,
    // After Leave, Meet shows "You left the meeting" in the same tab: treat a call UI that has
    // been gone for a few seconds as the end of the meeting.
    endWhenCallGone: true,
    title,
    inCall,
    captionsShowing,
    enableCaptions,
    items,
    textElement: (node) => (node && node.parentElement ? node.parentElement.closest(KNOWN.text) : null),
    isTextElement: (el) => el.matches(KNOWN.text),
    hasCaptions: (node, parent) =>
      (node.matches && node.matches(ANY_KNOWN)) || !!node.querySelector(ANY_KNOWN) || inRegion(parent),
    isHangup,
    probe,
    visible,
  };
})(globalThis);
