const $ = (id) => document.getElementById(id);
const { PLATFORM_NAMES, icon, el, duration, whereSaved, toast, transcriptRow, markSvg } = MTUI;
const MEETING_RE = /^https:\/\/(teams\.(microsoft\.com|live\.com|cloud\.microsoft)|meet\.google\.com)\//;
const RECENT_COUNT = 4;
let tabId = null;
let settings = null;

const ask = (type, extra = {}) => MTUI.ask(type, { tabId, ...extra });

// "Saved to Downloads/Meeting Transcripts/x.txt" -> "Saved to Meeting Transcripts"
function savedToast(res) {
  if (!res.ok) return toast(res.error || "Couldn't save the file", true);
  if (res.empty) return toast('Nothing to save yet');
  const parts = String(res.path || res.filename || '').split(/[\\/]/);
  toast(parts.length > 1 ? `Saved to ${parts[parts.length - 2]}` : 'Saved');
}

let lastRecent = '';
function renderRecent(transcripts) {
  const list = (transcripts || []).slice(0, RECENT_COUNT);
  const key = JSON.stringify(list);
  if (key === lastRecent) return; // unchanged: keep an armed "Delete" as it is
  lastRecent = key;
  const ul = $('recent');
  ul.replaceChildren(...list.map((t) => transcriptRow(t, { onChange: refresh })));
  ul.hidden = !list.length;
  $('recentEmpty').hidden = list.length > 0;
  $('showAll').hidden = !(transcripts || []).length;
}

// One clear status line, and what to do when something is off.
function describe(s, session) {
  const app = s.platform === 'meet' ? 'Meet' : 'Teams';
  const ccHelp =
    s.platform === 'meet'
      ? 'Turn them on with the CC button in Meet, or press c.'
      : 'Turn them on in Teams: More (…) › Captions.';
  if (s.paused) return { status: 'Paused', hint: 'Nothing is written down until you resume.', tone: 'warn' };
  if (!s.contentScript) {
    return { status: 'Not connected', hint: `Reload this ${app} tab once. Sayfile starts on its own after that.`, tone: 'warn' };
  }
  if (session && s.captionsVisible) return { status: 'Recording', tone: 'rec' };
  switch (s.call) {
    case 'enabling':
      return { status: 'Turning captions on…' };
    case 'captions-on':
      return session ? { status: 'Recording', tone: 'rec' } : { status: 'Listening', hint: 'Captions are on. Lines appear here as people speak.' };
    case 'captions-off':
      return { status: 'Captions are off', hint: `Sayfile writes down the meeting's captions. ${ccHelp}`, button: true, tone: 'warn' };
    case 'enable-failed':
      return { status: "Couldn't turn captions on", hint: ccHelp, button: true, tone: 'warn' };
    case 'in-call':
      return { status: 'In a meeting' };
  }
  if (session) return { status: 'Waiting for captions', hint: 'If the meeting is over, choose End & save.' };
  return { status: 'Ready', hint: 'Join the meeting. Sayfile turns captions on and starts recording.' };
}

function renderLive(s) {
  const session = s.session;
  const d = describe(s, session);
  $('dot').className = 'dot' + (d.tone === 'rec' ? ' on' : d.tone === 'warn' ? ' warn' : '');
  $('status').textContent = d.status;
  $('hint').hidden = !d.hint;
  $('hint').textContent = d.hint || '';
  $('captionsBtn').hidden = !d.button;
  $('elapsed').textContent = session ? duration(Date.now() - session.startedAt) : '';
  $('meeting').replaceChildren(
    el('span', {}, session ? session.title : 'This meeting'),
    el('span', { class: 'chip' }, PLATFORM_NAMES[s.platform] || 'Meeting'),
  );

  const lines = session ? session.last : [];
  $('tail').hidden = !lines.length;
  $('tail').replaceChildren(...lines.map((e) => el('li', { title: `${e.speaker}: ${e.text}` }, el('b', {}, e.speaker), e.text)));
  $('counts').hidden = !session;
  if (session) {
    const n = session.speakers.length;
    $('counts').textContent = `${session.lines} ${session.lines === 1 ? 'line' : 'lines'} from ${n} ${n === 1 ? 'speaker' : 'speakers'}`;
    $('counts').title = session.speakers.join(', ');
    if (session.error) $('hint').hidden = false, ($('hint').textContent = `The last save failed: ${session.error}`);
  }
  $('pauseBtn').innerHTML = s.paused ? `${icon('play')}Resume` : `${icon('pause')}Pause`;
  $('pauseBtn').dataset.paused = s.paused ? '1' : '';
  $('saveBtn').disabled = !session;
  $('endBtn').disabled = !session;
}

function renderFolder(s) {
  $('where').textContent = whereSaved(s.settings);
  const bad = s.settings.saveTo === 'folder' && s.folderStatus && s.folderStatus !== 'ok';
  $('folderWarn').hidden = !bad;
  if (bad) {
    $('folderWarnText').textContent =
      s.folderStatus === 'needs-permission'
        ? `Allow access to “${s.settings.dirName}” again. Until then, files go to Downloads.`
        : `Can't write to “${s.settings.dirName}”. Files go to Downloads for now.`;
  }
}

async function refresh() {
  const s = await ask('mt:status');
  if (!s.settings) return;
  settings = s.settings;
  renderFolder(s);
  renderRecent(s.transcripts);
  if (tabId != null) renderLive(s);
}

async function init() {
  $('brand').innerHTML = `${markSvg(20)}<span class="brand-name">Sayfile</span>`;
  $('openOptions').innerHTML = icon('settings');
  $('idleIcon').innerHTML = icon('captions', 18);
  $('folderIcon').innerHTML = icon('folder');
  $('openIcon').innerHTML = icon('open', 14);
  $('lockIcon').innerHTML = icon('lock', 13);
  $('saveBtn').innerHTML = `${icon('save')}Save now`;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const onMeeting = !!tab && MEETING_RE.test(tab.url || '');
  $('idle').hidden = onMeeting;
  $('live').hidden = !onMeeting;
  tabId = onMeeting ? tab.id : null;

  const openOptions = () => chrome.runtime.openOptionsPage();
  $('openOptions').onclick = openOptions;
  $('showAll').onclick = openOptions;
  $('fixFolder').onclick = openOptions;
  $('openFolder').onclick = async () => {
    const res = await ask('mt:openFolder');
    if (!res.ok) openOptions();
  };

  $('pauseBtn').onclick = async () => {
    await ask($('pauseBtn').dataset.paused ? 'mt:resume' : 'mt:pause');
    refresh();
  };
  $('captionsBtn').onclick = async () => {
    const res = await ask('mt:captionsOn');
    toast(res.ok ? 'Captions are on' : "Couldn't turn captions on. Turn them on in the meeting.", !res.ok);
    refresh();
  };
  $('saveBtn').onclick = async () => {
    savedToast(await ask('mt:saveNow'));
    refresh();
  };
  $('endBtn').onclick = async () => {
    savedToast(await ask('mt:end'));
    refresh();
  };

  await refresh();
  setInterval(refresh, 2000);
}

init();
