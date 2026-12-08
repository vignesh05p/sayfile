// Small DOM helpers shared by the platform adapters (platforms/*.js) and content.js.
(function (root) {
  'use strict';
  const MT = root.MT;

  const visible = (el) =>
    !!el && el.isConnected && !el.closest('[hidden],[aria-hidden="true"]') && el.getClientRects().length > 0;

  // First visible element matching any selector in the list (in list order).
  function findFirst(list) {
    for (const sel of list) {
      for (const el of document.querySelectorAll(sel)) if (visible(el)) return el;
    }
    return null;
  }

  const labelOf = (el) =>
    MT.normalize(el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent);

  const byLabel = (selector, re) =>
    [...document.querySelectorAll(selector)].find((el) => visible(el) && re.test(labelOf(el))) || null;

  // Google's icon fonts render a ligature name as text ("call_end", "closed_caption_off").
  const ICON_SEL = '.google-symbols, .google-material-icons, .material-icons-extended, .material-symbols-outlined, i[aria-hidden="true"]';
  function iconButton(names) {
    for (const icon of document.querySelectorAll(ICON_SEL)) {
      if (!names.includes(MT.normalize(icon.textContent))) continue;
      const btn = icon.closest('button, [role="button"]');
      if (btn && visible(btn)) return btn;
    }
    return null;
  }
  const iconOf = (btn) => {
    const icon = btn && btn.querySelector(ICON_SEL);
    return icon ? MT.normalize(icon.textContent) : '';
  };

  const MENU_ITEMS = '[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="option"]';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Poll until fn() returns something truthy (menus render a moment after a click).
  async function waitFor(fn, timeoutMs) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const v = fn();
      if (v || Date.now() > end) return v;
      await sleep(100);
    }
  }

  root.MTDom = { visible, findFirst, labelOf, byLabel, iconButton, iconOf, MENU_ITEMS, sleep, waitFor };
})(globalThis);
