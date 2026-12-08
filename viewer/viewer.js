// Reads one transcript in a clean layout. While the meeting is still recording, it refreshes.
const $ = (id) => document.getElementById(id);
const { ask, icon, el, toast, fmtDate, PLATFORM_NAMES, copyTranscript, downloadTranscript, markSvg } = MTUI;
const sid = new URLSearchParams(location.search).get('sid');

// "[10:31:05] Maya: text" or "[10:40:12] (no captions for 6 min)"
function parse(text) {
  const [head, body = ''] = text.split(/\n-{20,}\n/);
  const fields = {};
  for (const line of head.split('\n').slice(1)) {
    const m = line.match(/^([A-Za-z]+): (.*)$/);
    if (m) fields[m[1].toLowerCase()] = m[2];
  }
  const turns = [];
  for (const line of body.split('\n')) {
    const gap = line.match(/^\[(\d\d:\d\d:\d\d)\] \((.+)\)$/);
    if (gap) {
      turns.push({ time: gap[1], gap: gap[2] });
      continue;
    }
    const m = line.match(/^\[(\d\d:\d\d:\d\d)\] ([^:]+): (.*)$/);
    if (m) turns.push({ time: m[1], who: m[2], text: m[3] });
  }
  return { fields, turns };
}

let lastText = '';
async function load() {
  const res = await ask('mt:text', { sid });
  if (!res.ok) {
    $('head').hidden = true;
    $('turns').hidden = true;
    $('missing').hidden = false;
    document.querySelector('.bar-actions').hidden = true;
    return null;
  }
  if (res.text === lastText) return res;
  const atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 40;
  lastText = res.text;
  const t = res.summary;
  const { fields, turns } = parse(res.text);
  document.title = `${t.title} · Sayfile`;
  $('title').textContent = t.title;
  const live = !t.savedAt && !t.error;
  $('meta').replaceChildren(
    ...[
      live ? el('span', { class: 'chip live' }, 'Recording') : null,
      el('span', { class: 'num' }, fmtDate(t.startedAt)),
      fields.time ? el('span', { class: 'num' }, fields.time.replace(/^.*\((.+)\)$/, '$1')) : null,
      el('span', { class: 'chip' }, PLATFORM_NAMES[t.platform] || 'Meeting'),
      el('span', { class: 'num' }, `${t.lines} lines`),
    ].filter(Boolean),
  );
  const speakers = (fields.speakers || '').split(', ').filter((s) => s && s !== '(none)');
  $('speakers').replaceChildren(...speakers.map((s) => el('span', { class: 'chip' }, s)));
  $('turns').replaceChildren(
    ...turns.map((x, i) =>
      el('li', { class: `turn${x.gap ? ' gap' : ''}`, id: `t${i + 1}` },
        el('time', {}, x.time),
        el('div', {}, x.gap ? null : el('span', { class: 'who' }, x.who), el('p', {}, x.gap ? x.gap.replace(/^./, (c) => c.toUpperCase()) : x.text)),
      ),
    ),
  );
  if (live && atBottom) window.scrollTo(0, document.body.scrollHeight);
  return res;
}

async function init() {
  $('brand').innerHTML = `${markSvg(20)}<span class="brand-name">Sayfile</span>`;
  $('copyBtn').innerHTML = `${icon('copy')}Copy text`;
  $('downloadBtn').innerHTML = `${icon('download')}Download .txt`;
  $('copyBtn').onclick = () => copyTranscript(sid);
  $('downloadBtn').onclick = () => downloadTranscript(sid);
  const res = await load();
  if (res && !res.summary.savedAt) {
    const timer = setInterval(async () => {
      const r = await load();
      if (!r || r.summary.savedAt) clearInterval(timer);
    }, 3000);
  }
}

if (!sid) toast('No transcript selected', true);
else init();
