// Hidden page that writes transcript files into the folder the user chose. The background
// service worker can't use folder handles itself, so it sends the text here.
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!msg || msg.target !== 'offscreen') return false;
  handle(msg).then(reply, (err) => reply({ ok: false, error: String((err && err.message) || err) }));
  return true;
});

async function handle(msg) {
  const dir = await MTFolder.get();
  if (!dir) return { ok: false, needsPermission: true, error: 'No folder chosen' };
  if ((await dir.queryPermission({ mode: 'readwrite' })) !== 'granted') {
    return { ok: false, needsPermission: true, error: `Access to "${dir.name}" needs to be allowed again` };
  }
  if (msg.type === 'fs-check') return { ok: true, name: dir.name };
  if (msg.type !== 'fs-write') return { ok: false, error: 'Unknown request' };

  const file = await dir.getFileHandle(msg.name, { create: true });
  const out = await file.createWritable(); // replaces the file's old content on close
  await out.write(new Blob([msg.text], { type: 'text/plain;charset=utf-8' }));
  await out.close();
  return { ok: true, dirName: dir.name };
}
