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

  // "Weekly sync | Microsoft Teams" -> "weekly-sync"
  function slugify(title) {
    let t = normalize(title)
      .replace(/^\(\d+\)\s*/, '') // unread counter "(3) ..."
      .replace(/\s*[|\-–]\s*Microsoft Teams.*$/i, '')
      .replace(/^Microsoft Teams$/i, '');
    t = t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    return t || 'meeting';
  }

  function cleanFolder(folder) {
    const parts = String(folder || 'meetings')
      .split(/[\\/]+/)
      .map((p) => p.trim().replace(/[<>:"|?*\x00-\x1f]/g, '').replace(/^\.+$/, ''))
      .filter(Boolean);
    return parts.length ? parts.join('/') : 'meetings';
  }

  // meetings/2026-11-24/weekly-sync_10-30.txt  (relative to the Downloads folder)
  function buildFilename(folder, title, startedAt) {
    const d = new Date(startedAt);
    const hhmm = `${pad(d.getHours())}-${pad(d.getMinutes())}`;
    return `${cleanFolder(folder)}/${dateStr(d)}/${slugify(title)}_${hhmm}.txt`;
  }

  // True when b looks like the same caption as a (Teams revises text while someone speaks).
  function sameUtterance(a, b) {
    a = normalize(a).toLowerCase();
    b = normalize(b).toLowerCase();
    if (!a || !b) return false;
    return a === b || a.startsWith(b) || b.startsWith(a);
  }

  // In-page list of caption entries. Each caption element on the page maps to one entry;
  // when Teams edits the element's text we update the entry instead of adding a new line.
  class Transcript {
    constructor(prefix) {
      this.prefix = prefix || Math.random().toString(36).slice(2, 8);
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
      if (!e && canReuse) {
        const start = Math.max(0, this.entries.length - 12);
        for (let i = this.entries.length - 1; i >= start; i--) {
          const c = this.entries[i];
          if (c.speaker === speaker && sameUtterance(c.text, text) && canReuse(c.id)) {
            e = c;
            break;
          }
        }
      }
      if (e) {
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

  // session: {title, startedAt, order:[ids], entries:{id:{speaker,text,t,u}}}
  function formatTranscript(session) {
    const list = (session.order || [])
      .map((id) => session.entries[id])
      .filter((e) => e && normalize(e.text));
    const start = new Date(session.startedAt || (list[0] && list[0].t) || Date.now());
    const end = new Date(list.length ? Math.max(...list.map((e) => e.u || e.t)) : start);
    const speakers = [];
    for (const e of list) if (!speakers.includes(e.speaker)) speakers.push(e.speaker);

    const title = normalize(session.title).replace(/\s*[|\-–]\s*Microsoft Teams.*$/i, '') || 'Teams meeting';
    const lines = [
      title,
      `Date: ${dateStr(start)}   Time: ${timeStr(start).slice(0, 5)}–${timeStr(end).slice(0, 5)}`,
      `Speakers: ${speakers.join(', ') || '(none)'}`,
      `Lines: ${list.length}`,
      '',
      '-'.repeat(60),
      '',
    ];
    for (const e of list) {
      lines.push(`[${timeStr(new Date(e.t))}] ${e.speaker}: ${e.text}`);
    }
    lines.push('');
    return lines.join('\n');
  }

  const api = { normalize, slugify, cleanFolder, buildFilename, sameUtterance, formatTranscript, dateStr, timeStr, Transcript };
  root.MT = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
