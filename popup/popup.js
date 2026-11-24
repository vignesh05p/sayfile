const $ = (id) => document.getElementById(id);
const TEAMS_RE = /^https:\/\/teams\.(microsoft\.com|live\.com|cloud\.microsoft)\//;
let tabId = null;

function ask(type, extra = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type, tabId, ...extra }, (res) => {
      void chrome.runtime.lastError;
      resolve(res || {});
    });
  });
}

function fmtTime(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function say(text) {
  $('msg').textContent = text || '';
}

// Where the file ended up (full path when the browser reports it).
function savedMsg(res) {
  if (!res.ok) return res.error || 'Could not save';
  if (res.empty) return 'Nothing to save.';
  return `Saved: ${res.path || `Downloads/${res.filename}`}`;
}

function renderRecent(recent) {
  const ul = $('recent');
  ul.innerHTML = '';
  if (!recent || !recent.length) {
    ul.innerHTML = '<li><small>No transcripts saved yet.</small></li>';
    return;
  }
  for (const r of recent) {
    const li = document.createElement('li');
    const info = document.createElement('div');
    info.innerHTML = '<b></b><small></small>';
    info.querySelector('b').textContent = r.title;
    info.querySelector('small').textContent = `${r.filename} · ${r.lines} lines`;
    const btn = document.createElement('button');
    btn.textContent = 'Save again';
    btn.onclick = async () => {
      const res = await ask('mt:redownload', { sid: r.sid });
      say(savedMsg(res));
    };
    li.append(info, btn);
    ul.append(li);
  }
}

// One clear line about what is happening, plus what to do when something is off.
function describe(s, session) {
  if (s.paused) return { status: 'Paused — not recording' };
  if (!s.contentScript) {
    return { status: 'Not connected to this tab', hint: 'Reload this Teams tab (F5) once. After that, recording starts by itself.' };
  }
  if (session && s.captionsVisible) return { status: '● Recording this meeting' };
  switch (s.call) {
    case 'enabling':
      return { status: 'In a meeting — turning captions on…' };
    case 'captions-on':
      return { status: session ? '● Recording this meeting' : 'Captions on — waiting for someone to speak' };
    case 'captions-off':
      return { status: 'Captions were turned off', hint: 'Nothing is recorded while Teams captions are off.', button: true };
    case 'enable-failed':
    case 'in-call':
      return {
        status: s.call === 'in-call' ? 'In a meeting' : 'Could not turn captions on',
        hint: s.call === 'in-call' ? '' : 'In Teams: More (…) → Captions (or Language and speech → Turn on live captions).',
        button: s.call !== 'in-call',
      };
  }
  if (session) return { status: 'Recording (meeting ended?)' };
  return { status: 'Ready — join a meeting and it records automatically' };
}

async function refresh() {
  const s = await ask('mt:status');
  const session = s.session;
  const recording = !s.paused;

  $('dot').className = 'dot' + (recording && session ? ' rec' : '');
  const { status, hint, button } = describe(s, session);
  $('status').textContent = status;
  $('hint').hidden = !hint;
  $('hint').textContent = hint || '';
  $('captionsBtn').hidden = !button;

  $('sessionBox').hidden = !session;
  if (session) {
    $('lines').textContent = session.lines;
    $('speakers').textContent = session.speakers.join(', ') || '–';
    $('speakers').title = session.speakers.join(', ');
    $('started').textContent = fmtTime(session.startedAt);
    $('filename').textContent = `Downloads/${session.filename}`;
    const last = $('last');
    last.innerHTML = '';
    for (const e of session.last) {
      const div = document.createElement('div');
      div.textContent = `${e.speaker}: ${e.text}`;
      last.append(div);
    }
    if (session.error) say(`Last save failed: ${session.error}`);
  }

  $('pauseBtn').textContent = s.paused ? 'Resume' : 'Pause';
  $('saveBtn').disabled = !session;
  $('endBtn').disabled = !session;

  if (!document.activeElement || document.activeElement.tagName !== 'INPUT') {
    showSettings(s.settings);
  }
  renderRecent(s.recent);
}

function showSettings(st) {
  $('autoStart').checked = st.autoStart;
  $('autoCaptions').checked = st.autoCaptions;
  $('notify').checked = st.notify;
  $('folder').value = st.folder;
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const onTeams = tab && TEAMS_RE.test(tab.url || '');
  $('notTeams').hidden = onTeams;
  $('main').hidden = !onTeams;
  tabId = onTeams ? tab.id : null;

  $('pauseBtn').onclick = async () => {
    await ask($('pauseBtn').textContent === 'Pause' ? 'mt:pause' : 'mt:resume');
    refresh();
  };
  $('captionsBtn').onclick = async () => {
    say('Turning captions on…');
    const res = await ask('mt:captionsOn');
    say(res.ok ? 'Captions are on.' : 'Could not do it automatically. In Teams: More (…) → Captions.');
    refresh();
  };
  $('saveBtn').onclick = async () => {
    say('Saving…');
    const res = await ask('mt:saveNow');
    say(savedMsg(res));
  };
  $('endBtn').onclick = async () => {
    say('Saving…');
    const res = await ask('mt:end');
    say(savedMsg(res));
    refresh();
  };
  $('saveSettings').onclick = async () => {
    const res = await ask('mt:settings', {
      settings: {
        autoStart: $('autoStart').checked,
        autoCaptions: $('autoCaptions').checked,
        notify: $('notify').checked,
        folder: $('folder').value,
      },
    });
    if (res.settings) showSettings(res.settings);
    say('Settings saved (folder applies to the next meeting).');
  };

  if (onTeams) {
    await refresh();
    setInterval(refresh, 2000);
  } else {
    const s = await ask('mt:status');
    if (s.settings) {
      showSettings(s.settings);
      renderRecent(s.recent);
    }
  }
}

init();
