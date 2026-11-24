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

async function refresh() {
  const s = await ask('mt:status');
  const session = s.session;
  const recording = !s.paused;

  $('dot').className = 'dot' + (recording && session ? ' rec' : '');
  if (s.paused) $('status').textContent = 'Paused';
  else if (session) $('status').textContent = 'Capturing captions';
  else $('status').textContent = s.captionsVisible ? 'Captions found — waiting for speech' : 'Waiting for captions…';
  $('hint').hidden = !!s.captionsVisible || !!session || s.paused;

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
    $('autoStart').checked = s.settings.autoStart;
    $('folder').value = s.settings.folder;
  }
  renderRecent(s.recent);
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
      settings: { autoStart: $('autoStart').checked, folder: $('folder').value },
    });
    $('folder').value = res.settings.folder;
    say('Settings saved (folder applies to the next meeting).');
  };

  if (onTeams) {
    await refresh();
    setInterval(refresh, 2000);
  } else {
    const s = await ask('mt:status');
    if (s.settings) {
      $('autoStart').checked = s.settings.autoStart;
      $('folder').value = s.settings.folder;
      renderRecent(s.recent);
    }
  }
}

init();
