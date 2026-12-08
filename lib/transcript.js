// Shared helpers used by the content script, the background worker and the tests.
// Plain script (no modules) so it can be loaded as a content script and via importScripts.
(function (root) {
  'use strict';

  function normalize(s) {
    return (s || '').replace(/\s+/g, ' ').trim();
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function dateStr(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function timeStr(d, sep = ':') {
    return [pad(d.getHours()), pad(d.getMinutes()), pad(d.getSeconds())].join(sep);
  }

  const PLATFORMS = {
    teams: 'Microsoft Teams',
    meet: 'Google Meet',
  };

  // "(3) Chat | Maya Chen | Microsoft Teams" -> "Maya Chen";  "Meet - abc-defg-hij" -> "abc-defg-hij"
  function cleanTitle(title) {
    return normalize(title)
      .replace(/^\(\d+\)\s*/, '') // unread counter "(3) ..."
      .replace(/\s*[|\-–—]\s*Microsoft Teams.*$/i, '')
      .replace(/^Microsoft Teams$/i, '')
      .replace(/^(Chat|Calendar|Meet|Activity|Teams|Communities|Calls?)\s*\|\s*/i, '')
      .replace(/^(Google )?Meet\s*[-–—:|]\s*/i, '')
      .replace(/\s*[-–—|]\s*Google Meet$/i, '')
      .replace(/^(Google )?Meet$/i, '')
      .trim();
  }

  // "Weekly sync | Microsoft Teams" -> "weekly-sync"
  function slugify(title) {
    let t = cleanTitle(title);
    t = t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    return t || 'meeting';
  }

  const DEFAULT_FOLDER = 'Meeting Transcripts';

  function cleanFolder(folder) {
    const parts = String(folder || DEFAULT_FOLDER)
      .split(/[\\/]+/)
      .map((p) => p.trim().replace(/[<>:"|?*\x00-\x1f]/g, '').replace(/^\.+$/, ''))
      .filter(Boolean);
    return parts.length ? parts.join('/') : DEFAULT_FOLDER;
  }

  // 2026-11-24_weekly-sync_10-30.txt
  // `n` > 1 adds a suffix so two meetings that start in the same minute don't overwrite.
  function buildBasename(title, startedAt, n) {
    const d = new Date(startedAt);
    const hhmm = `${pad(d.getHours())}-${pad(d.getMinutes())}`;
    const suffix = n > 1 ? `_${n}` : '';
    return `${dateStr(d)}_${slugify(title)}_${hhmm}${suffix}.txt`;
  }

  // Meeting Transcripts/2026-11-24_weekly-sync_10-30.txt  (relative to the Downloads folder).
  function buildFilename(folder, title, startedAt, n) {
    return `${cleanFolder(folder)}/${buildBasename(title, startedAt, n)}`;
  }

  // "transcripts/2026-11-24_x_10-30.txt" -> "2026-11-24_x_10-30.txt"
  function basename(path) {
    return String(path || '').split(/[\\/]/).pop();
  }

  // True when b looks like the same caption as a (Teams revises text while someone speaks).
  function sameUtterance(a, b) {
    a = normalize(a).toLowerCase();
    b = normalize(b).toLowerCase();
    if (!a || !b) return false;
    return a === b || a.startsWith(b) || b.startsWith(a);
  }

  const words = (s) => normalize(s).toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, '').split(' ').filter(Boolean);

  // True when b is still the same caption as a after Teams edited it: it grew, or a few words
  // were corrected ("I will sent" -> "I will send it today"). False when Teams recycled the
  // element for a different caption.
  function sameCaption(a, b) {
    if (sameUtterance(a, b)) return true;
    const wa = words(a);
    const wb = new Set(words(b));
    if (!wa.length || !wb.size) return false;
    let shared = 0;
    for (const w of new Set(wa)) if (wb.has(w)) shared++;
    return shared / Math.min(new Set(wa).size, wb.size) >= 0.5;
  }

  const REUSE_WINDOW_MS = 60000; // a re-rendered caption comes back within seconds

  // Google Meet keeps one growing caption block per speaker turn and, in long monologues,
  // drops the oldest words from the start of the block. When the new text starts somewhere
  // inside the old text, keep the words that scrolled away and take the rest from the new text
  // (which also carries Meet's late corrections).
  function mergeRolling(oldText, newText) {
    oldText = normalize(oldText);
    newText = normalize(newText);
    if (!oldText || sameUtterance(oldText, newText)) return newText;
    const ow = oldText.split(' ');
    const nw = newText.split(' ');
    const key = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
    const k = Math.min(4, nw.length);
    if (k < 3) return newText;
    const anchor = nw.slice(0, k).map(key);
    for (let i = 1; i + k <= ow.length; i++) {
      let ok = true;
      for (let j = 0; j < k && ok; j++) ok = key(ow[i + j]) === anchor[j];
      if (ok) return [...ow.slice(0, i), ...nw].join(' ');
    }
    return newText;
  }

  // In-page list of caption entries. Each caption element on the page maps to one entry;
  // when Teams edits the element's text we update the entry instead of adding a new line.
  class Transcript {
    // opts.rolling: the platform trims old words from the start of a long caption (Meet).
    constructor(prefix, opts) {
      this.prefix = prefix || Math.random().toString(36).slice(2, 8);
      this.rolling = !!(opts && opts.rolling);
      this.counter = 0;
      this.entries = []; // {id, speaker, text, t, u}
      this.byId = new Map();
    }

    // id: existing entry id for this element (or null when the element is new).
    // canReuse(entryId): true when that entry's element is gone from the page, i.e. this new
    // element may be Teams re-rendering the same caption.
    upsert(id, speaker, text, now, canReuse) {
      text = normalize(text);
      speaker = normalize(speaker);
      if (!text) return null;

      let e = id ? this.byId.get(id) : null;
      // Teams' virtual list can reuse a caption element for the next caption. Then the
      // speaker or the words change completely: start a new line instead of overwriting.
      if (e && ((speaker && e.speaker !== speaker && e.speaker !== 'Unknown') || !sameCaption(e.text, text))) e = null;
      if (!e && canReuse) {
        const start = Math.max(0, this.entries.length - 12);
        for (let i = this.entries.length - 1; i >= start; i--) {
          const c = this.entries[i];
          if (now - c.u > REUSE_WINDOW_MS) continue;
          if (c.speaker === (speaker || 'Unknown') && sameUtterance(c.text, text) && canReuse(c.id)) {
            e = c;
            break;
          }
        }
      }
      if (e) {
        if (this.rolling) text = mergeRolling(e.text, text);
        const changed = e.text !== text || (speaker && e.speaker !== speaker);
        if (!changed) return { entry: e, changed: false };
        e.text = text;
        if (speaker) e.speaker = speaker;
        e.u = now;
        return { entry: e, changed: true };
      }
      e = { id: `${this.prefix}-${++this.counter}`, speaker: speaker || 'Unknown', text, t: now, u: now };
      this.entries.push(e);
      this.byId.set(e.id, e);
      return { entry: e, changed: true };
    }
  }

  const TURN_GAP_MS = 20000; // same speaker, next caption within 20 s: same turn
  const TURN_MAX_MS = 120000; // start a new timestamped paragraph every 2 minutes
  const SILENCE_MS = 5 * 60000; // mark gaps of 5 minutes or more
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  // Joins two caption pieces of one speaker. Caption engines sometimes repeat the end of the
  // previous caption at the start of the next one: drop that repeat (4 words or more).
  function joinPieces(a, b) {
    if (!a) return b;
    const aw = a.split(' ');
    const bw = b.split(' ');
    const key = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
    for (let k = Math.min(aw.length, bw.length, 12); k >= 4; k--) {
      let same = true;
      for (let j = 0; j < k && same; j++) same = key(aw[aw.length - k + j]) === key(bw[j]);
      if (same) return [...aw, ...bw.slice(k)].join(' ').trim();
    }
    return `${a} ${/[.?!]["')\]]?$/.test(a) ? capitalize(b) : b}`;
  }

  // "so the first thing" -> "So the first thing" (not "iPhone" -> "IPhone").
  function capitalize(s) {
    return s.replace(/^(\p{Ll})(?!\p{Lu})/u, (c) => c.toUpperCase());
  }

  // Groups captions into speaker turns: [{speaker, t, u, text}] and silence markers {gap}.
  function turnsOf(list, rename) {
    const turns = [];
    let cur = null;
    let lastU = 0;
    for (const e of list) {
      const speaker = rename(e.speaker);
      const text = normalize(e.text);
      if (lastU && e.t - lastU >= SILENCE_MS) {
        turns.push({ gap: e.t - lastU, t: lastU });
        cur = null;
      }
      if (cur && cur.speaker === speaker && e.t - cur.u < TURN_GAP_MS && e.t - cur.t < TURN_MAX_MS) {
        cur.text = joinPieces(cur.text, text);
        cur.u = Math.max(cur.u, e.u || e.t);
      } else {
        cur = { speaker, t: e.t, u: e.u || e.t, text };
        turns.push(cur);
      }
      lastU = Math.max(lastU, e.u || e.t);
    }
    for (const t of turns) if (t.text) t.text = capitalize(t.text);
    return turns;
  }

  function minutesText(ms) {
    const min = Math.max(1, Math.round(ms / 60000));
    if (min < 60) return `${min} min`;
    return `${Math.floor(min / 60)} h ${pad(min % 60)} min`;
  }

  // session: {title, platform, startedAt, order:[ids], entries:{id:{speaker,text,t,u}}}
  // opts.selfName: written instead of "You" (Google Meet's label for your own captions).
  function formatTranscript(session, opts = {}) {
    const selfName = normalize(opts.selfName);
    const rename = (sp) => (selfName && /^you$/i.test(sp) ? selfName : sp || 'Unknown');
    const list = (session.order || [])
      .map((id) => session.entries[id])
      .filter((e) => e && normalize(e.text))
      .sort((a, b) => a.t - b.t);
    const start = new Date(session.startedAt || (list[0] && list[0].t) || Date.now());
    const end = new Date(list.length ? Math.max(...list.map((e) => e.u || e.t)) : start);
    const turns = turnsOf(list, rename);
    const speakers = [];
    for (const t of turns) if (t.speaker && !speakers.includes(t.speaker)) speakers.push(t.speaker);

    const platform = PLATFORMS[session.platform] || PLATFORMS.teams;
    const title = displayTitle(session.title, session.platform);
    const lines = [
      title,
      `Platform: ${platform}`,
      `Date: ${dateStr(start)} (${WEEKDAYS[start.getDay()]})`,
      `Time: ${timeStr(start).slice(0, 5)}–${timeStr(end).slice(0, 5)} (${minutesText(end - start)})`,
      `Speakers: ${speakers.join(', ') || '(none)'}`,
      `Source: the meeting's live captions, saved by Sayfile. Captions can mishear words.`,
      '',
      '-'.repeat(60),
    ];
    for (const t of turns) {
      lines.push('');
      if (t.gap) lines.push(`[${timeStr(new Date(t.t))}] (no captions for ${minutesText(t.gap)})`);
      else lines.push(`[${timeStr(new Date(t.t))}] ${t.speaker}: ${t.text}`);
    }
    lines.push('');
    return lines.join('\n');
  }

  const MEET_CODE_RE = /^[a-z]{3,4}-[a-z]{3,4}-[a-z]{3,4}$/;

  // Title shown in lists and in the file: "Weekly Sync"; a bare Meet room code
  // ("cjt-prkr-njm") becomes "Google Meet call (cjt-prkr-njm)".
  function displayTitle(title, platform) {
    const t = cleanTitle(title);
    const name = PLATFORMS[platform] || PLATFORMS.teams;
    if (!t) return `${name} meeting`;
    if (MEET_CODE_RE.test(t)) return `${name} call (${t})`;
    return t;
  }

  const api = {
    PLATFORMS,
    DEFAULT_FOLDER,
    normalize,
    cleanTitle,
    displayTitle,
    slugify,
    cleanFolder,
    buildBasename,
    buildFilename,
    basename,
    sameUtterance,
    sameCaption,
    mergeRolling,
    formatTranscript,
    turnsOf,
    joinPieces,
    dateStr,
    timeStr,
    Transcript,
  };
  root.MT = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
