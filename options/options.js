const $ = (id) => document.getElementById(id);
const { ask, icon, whereSaved, toast, transcriptRow, markSvg } = MTUI;

const ROW_HEIGHT = 58; // must match .list-box .row in options.css
let settings = null;
let allTranscripts = [];
let page = 0;

async function save(patch, message) {
  const res = await ask('mt:settings', { settings: { ...patch, setupDone: true } });
  if (res.settings) settings = res.settings;
  renderSettings();
  if (message) toast(message);
  return res;
}

// --- save location -----------------------------------------------------------------
async function renderFolderState() {
  const supported = MTFolder.supported();
  const usingFolder = settings.saveTo === 'folder';
  $('folderPane').hidden = !usingFolder;
  $('downloadsPane').hidden = usingFolder;
  $('folderUnsupported').hidden = supported;
  $('folderChoice').querySelector('input').disabled = !supported && !usingFolder;

  let handle = null;
  let perm = 'none';
  if (supported) {
    handle = await MTFolder.get().catch(() => null);
    perm = handle ? await MTFolder.permission(handle).catch(() => 'prompt') : 'none';
  }
  $('dirName').textContent = handle ? handle.name : 'No folder chosen';
  $('pickFolder').textContent = handle ? 'Change…' : 'Choose folder…';
  $('pickFolder').disabled = !supported;

  const problem = usingFolder && (!supported || perm !== 'granted');
  $('folderWarn').hidden = !problem;
  $('regrant').hidden = !supported || !handle;
  if (problem) {
    $('folderWarnText').textContent = !supported
      ? "This browser can't write to the chosen folder. Files go to Downloads."
      : !handle
        ? 'Choose a folder. Until then, files go to Downloads.'
        : `Allow saving to “${handle.name}” again. Until then, files go to Downloads.`;
  }
  if (usingFolder && supported && perm === 'granted') ask('mt:folderStatus', { status: 'ok' });
  $('openFolder').innerHTML = `${icon('folder')}Open folder`;
  $('openFolder').title = usingFolder ? 'Opens only the Downloads folder' : `Open ${whereSaved(settings)}`;
}

function renderSettings() {
  for (const r of document.querySelectorAll('input[name="saveTo"]')) r.checked = r.value === settings.saveTo;
  if (document.activeElement !== $('folder')) $('folder').value = settings.folder;
  if (document.activeElement !== $('selfName')) $('selfName').value = settings.selfName || '';
  $('autoStart').checked = settings.autoStart;
  $('autoCaptions').checked = settings.autoCaptions;
  $('notify').checked = settings.notify;
  renderFolderState();
}

// --- transcripts: filtered, then cut into pages that fit the panel -------------------
function pageSize() {
  const h = $('listBox').clientHeight;
  return Math.max(3, Math.floor(h / ROW_HEIGHT));
}

let lastKey = '';
function renderList(transcripts) {
  if (transcripts) allTranscripts = transcripts;
  const q = $('filter').value.trim().toLowerCase();
  const platform = document.querySelector('input[name="platform"]:checked').value;
  const shown = allTranscripts.filter(
    (t) => (!platform || t.platform === platform) && (!q || t.title.toLowerCase().includes(q)),
  );
  const size = pageSize();
  const pages = Math.max(1, Math.ceil(shown.length / size));
  page = Math.min(page, pages - 1);
  const slice = shown.slice(page * size, page * size + size);

  const key = JSON.stringify([slice, page, pages, shown.length, allTranscripts.length]);
  if (key === lastKey) return; // unchanged: keep an armed "Delete" as it is
  lastKey = key;

  $('count').textContent = allTranscripts.length ? String(allTranscripts.length) : '';
  $('list').replaceChildren(...slice.map((t) => transcriptRow(t, { onChange: refresh })));
  $('list').hidden = !slice.length;
  $('welcome').hidden = allTranscripts.length > 0;
  const filtered = allTranscripts.length > 0 && !shown.length;
  $('noMatch').hidden = !filtered;
  if (filtered) $('noMatch').textContent = q ? `No meeting matches “${$('filter').value.trim()}”.` : 'No transcripts from this app yet.';

  $('range').textContent = shown.length
    ? `${page * size + 1}–${Math.min(shown.length, (page + 1) * size)} of ${shown.length}`
    : '';
  $('prevPage').disabled = page === 0;
  $('nextPage').disabled = page >= pages - 1;
  document.querySelector('.pager').hidden = pages <= 1;
}

function renderGlance() {
  const list = allTranscripts;
  $('glance').hidden = !list.length;
  if (!list.length) return;
  const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
  const week = list.filter((t) => t.startedAt >= weekAgo).length;
  const lines = list.reduce((n, t) => n + (t.lines || 0), 0);
  const last = list.find((t) => t.savedAt);
  $('gWeek').textContent = `${week} ${week === 1 ? 'meeting' : 'meetings'}`;
  $('gAll').textContent = `${list.length} (${lines.toLocaleString()} lines)`;
  $('gLast').textContent = last ? `${MTUI.fmtDate(last.savedAt)}, ${last.title}` : 'Not yet';
  $('gLast').title = last ? last.title : '';
}

async function refresh() {
  const s = await ask('mt:status');
  if (!s.settings) return;
  if (!settings) {
    settings = s.settings;
    renderSettings();
  }
  renderList(s.transcripts || []);
  renderGlance();
}

// --- folder picker -------------------------------------------------------------------
async function pickFolder() {
  try {
    const handle = await window.showDirectoryPicker({ id: 'sayfile-transcripts', mode: 'readwrite' });
    if ((await handle.requestPermission({ mode: 'readwrite' })) !== 'granted') {
      return toast('The browser did not allow saving to that folder', true);
    }
    await MTFolder.set(handle);
    await save({ saveTo: 'folder', dirName: handle.name }, `Transcripts will be saved to “${handle.name}”`);
    await ask('mt:folderStatus', { status: 'ok' });
  } catch (err) {
    if (err && err.name === 'AbortError') return renderSettings(); // closed the dialog
    toast(`Couldn't use that folder: ${err.message || err}`, true);
  }
}

async function regrant() {
  const handle = await MTFolder.get();
  if (!handle) return pickFolder();
  const perm = await handle.requestPermission({ mode: 'readwrite' }).catch(() => 'denied');
  if (perm === 'granted') {
    await ask('mt:folderStatus', { status: 'ok' });
    toast('Access allowed');
  } else toast('Access was not allowed', true);
  renderFolderState();
}

function init() {
  $('brand').innerHTML = `${markSvg(28)}<span class="brand-name">Sayfile</span>`;
  $('searchIcon').innerHTML = icon('search', 15);
  $('privacyIcon').innerHTML = icon('shield', 20);
  for (const li of $('checks').children) li.insertAdjacentHTML('afterbegin', icon('check', 15));
  $('prevPage').innerHTML = icon('left');
  $('nextPage').innerHTML = icon('right');

  for (const r of document.querySelectorAll('input[name="saveTo"]')) {
    r.onchange = async () => {
      if (r.value === 'folder' && !(await MTFolder.get().catch(() => null))) {
        renderSettings(); // stay on the current choice until a folder is picked
        return pickFolder();
      }
      await save({ saveTo: r.value }, `New transcripts go to ${whereSaved({ ...settings, saveTo: r.value })}`);
    };
  }
  $('folder').onchange = () =>
    save({ folder: $('folder').value, saveTo: 'downloads' }).then(() => toast(`New transcripts go to ${whereSaved(settings)}`));
  $('pickFolder').onclick = (e) => {
    e.preventDefault();
    pickFolder();
  };
  $('regrant').onclick = regrant;
  $('selfName').onchange = () => save({ selfName: $('selfName').value.trim() }, 'Name saved');
  const labels = { autoStart: 'Record every meeting', autoCaptions: 'Automatic captions', notify: 'Notifications' };
  for (const id of Object.keys(labels)) {
    $(id).onchange = () => save({ [id]: $(id).checked }, `${labels[id]} ${$(id).checked ? 'on' : 'off'}`);
  }

  $('filter').oninput = () => ((page = 0), renderList());
  for (const r of document.querySelectorAll('input[name="platform"]')) r.onchange = () => ((page = 0), renderList());
  $('prevPage').onclick = () => ((page = Math.max(0, page - 1)), renderList());
  $('nextPage').onclick = () => ((page += 1), renderList());
  $('openFolder').onclick = async () => {
    const res = await ask('mt:openFolder');
    if (!res.ok) toast(res.error || "Couldn't open the folder", true);
  };
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => renderList(), 120);
  });

  refresh();
  setInterval(refresh, 4000);
  window.addEventListener('focus', () => settings && renderFolderState());
}

init();
