// End-to-end test: loads the real extension into Chrome/Brave, opens mock Teams and Google Meet
// meetings at their real URLs (served locally by request interception), and checks the saved files.
//
//   cd dev && npm install puppeteer-core@24 && BROWSER=/usr/bin/brave-browser node e2e.mjs
//
// Nothing is sent to Microsoft or Google: every request to those sites is answered locally.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEV = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(DEV, '..');
const BROWSER = process.env.BROWSER || '/usr/bin/google-chrome';
const HEADLESS = process.env.HEADFUL ? false : true;
const work = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mt-e2e-'));
const downloads = path.join(work, 'downloads');
const profile = path.join(work, 'profile');
fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
fs.mkdirSync(downloads);
fs.writeFileSync(
  path.join(profile, 'Default', 'Preferences'),
  JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } }),
);

const mockTeams = fs
  .readFileSync(path.join(DEV, 'mock-teams.html'), 'utf8')
  .replace(/<script src="fake-chrome\.js"><\/script>[\s\S]*?<script src="\.\.\/content\.js"><\/script>/, '')
  .replace(/window\.addEventListener\('fake-download'[\s\S]*?\}\);\n\s*setInterval\([^\n]*\n/, '');
const mockMeet = fs.readFileSync(path.join(DEV, 'mock-meet.html'), 'utf8');

let failures = 0;
const check = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForFile(dir, re, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => re.test(f) && !f.endsWith('.crdownload')) : [];
    if (files.length) return path.join(dir, files.sort().pop());
    await sleep(250);
  }
  return null;
}

async function mockPage(browser, url, html) {
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const u = req.url();
    if (/^https:\/\/(meet\.google\.com|teams\.microsoft\.com)\//.test(u) && req.resourceType() === 'document') {
      req.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
    } else if (u.startsWith('chrome-extension://') || u.startsWith('data:')) req.continue();
    else req.respond({ status: 204, body: '' }); // never reach the real sites
  });
  page.on('pageerror', (e) => console.log('  page error:', e.message));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  return page;
}

const browser = await puppeteer.launch({
  executablePath: BROWSER,
  headless: HEADLESS,
  userDataDir: profile,
  enableExtensions: [EXT],
  pipe: true,
  dumpio: !!process.env.DUMPIO,
  env: { ...process.env, TMPDIR: undefined }, // Chrome's socket path must stay short
  args: ['--no-first-run', '--no-default-browser-check', '--disable-features=DownloadBubble'],
});

try {
  const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'), { timeout: 15000 });
  const extId = new URL(swTarget.url()).host;
  console.log(`extension ${extId} in ${BROWSER}`);

  await sleep(1500);
  const pages = await browser.pages();
  check(pages.some((p) => p.url().includes(`${extId}/options/options.html?welcome=1`)), 'welcome page opens on install');

  const folder = path.join(downloads, 'Meeting Transcripts');

  // --- Teams -------------------------------------------------------------------------
  {
    const page = await mockPage(browser, 'https://teams.microsoft.com/v2/', mockTeams);
    await sleep(1500);
    await page.evaluate(() => document.getElementById('run').click());
    const file = await waitForFile(folder, /_weekly-sync_.*\.txt$/, 30000);
    check(!!file, 'Teams: file saved to Downloads/Meeting Transcripts/');
    if (file) {
      const txt = fs.readFileSync(file, 'utf8');
      check(/^Weekly Sync\nPlatform: Microsoft Teams\nDate: /.test(txt), 'Teams: header', txt.slice(0, 120));
      check(/\] Suma: Good morning everyone, let's start with the KB Port update\./.test(txt), 'Teams: first line complete');
      check(/\] Priya: I will share the session type checklists by Wednesday evening\./.test(txt), 'Teams: corrected line');
      check(/\] Arun: Yes\. Yes\.\n/.test(txt), 'Teams: both "Yes." replies kept in one turn', txt);
    }
    await page.close();
  }

  // --- Google Meet: known class names, Leave button ------------------------------------
  async function meetRun(label, opts, re) {
    const page = await mockPage(browser, 'https://meet.google.com/abc-defg-hij', mockMeet);
    await sleep(1000);
    const r = await page.evaluate((o) => window.runMeeting(o).catch((e) => String(e)), opts);
    check(r === 'done', `${label}: extension turned captions on`, r);
    const file = await waitForFile(folder, re, 20000);
    check(!!file, `${label}: file saved`);
    if (file) {
      const txt = fs.readFileSync(file, 'utf8');
      check(/^Design review\nPlatform: Google Meet\n/.test(txt), `${label}: header`, txt.slice(0, 120));
      check(/Speakers: Suma, You, Ranjan, Priya, Arun/.test(txt), `${label}: speakers`, txt.split('\n')[3]);
      check(/\] Suma: Good morning everyone, let's start with the release plan\./.test(txt), `${label}: first line`);
      check(/\] You: We finished the API draft and I will send it today\./.test(txt), `${label}: late correction kept`, txt);
      check(/\] Priya: So the first thing we need to do is check the build pipeline and then fix the flaky tests before Friday\./.test(txt), `${label}: trimmed words kept`, txt);
      check(/\] Arun: Yes\./.test(txt), `${label}: last line before leaving`);
      check(txt.split('\n').filter((l) => /^\[/.test(l)).length === 5, `${label}: exactly 5 turns, no duplicates`, txt);
      fs.renameSync(file, file + '.checked');
    }
    await page.close();
  }
  await meetRun('Meet (Leave button)', { endBy: 'leave' }, /_design-review_.*\.txt$/);
  await meetRun('Meet (new class names, call ended)', { obfuscated: true, endBy: 'vanish' }, /_design-review_.*\.txt$/);

  // --- "A folder I choose": the folder picker can't be automated, so use the browser's
  // private file system (same handle type, already granted) and check the offscreen writer.
  {
    const opt = await browser.newPage();
    await opt.goto(`chrome-extension://${extId}/options/options.html`);
    const canTest = await opt.evaluate(async () => {
      const d = await navigator.storage.getDirectory();
      if (typeof d.queryPermission !== 'function') return false;
      await MTFolder.set(d);
      await MTUI.ask('mt:settings', { settings: { saveTo: 'folder', dirName: 'test-folder' } });
      return true;
    });
    if (!canTest) console.log('SKIP  chosen folder (this browser has no File System Access)');
    else {
      const page = await mockPage(browser, 'https://meet.google.com/xyz-abcd-efg', mockMeet.replace('Design review', 'Folder test'));
      await sleep(1000);
      await page.evaluate(() => window.runMeeting({}));
      let txt = null;
      for (let i = 0; i < 40 && !txt; i++) {
        await sleep(250);
        txt = await opt.evaluate(async () => {
          const d = await navigator.storage.getDirectory();
          for await (const [name, h] of d.entries()) if (/folder-test/.test(name)) return (await h.getFile()).text();
          return null;
        });
      }
      check(!!txt && /^Folder test\nPlatform: Google Meet\n/.test(txt), 'chosen folder: file written by the offscreen writer', String(txt).slice(0, 80));
      const st = await opt.evaluate(() => MTUI.ask('mt:status'));
      const t = st.transcripts.find((x) => x.title === 'Folder test');
      check(t && /^test-folder\//.test(t.savedPath) ? true : false, 'chosen folder: path reported', JSON.stringify(t));
      await page.close();
      await opt.evaluate(() => MTUI.ask('mt:settings', { settings: { saveTo: 'downloads' } }));
    }
    await opt.close();
  }

  // --- popup and options pages render the transcripts ----------------------------------
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 900, height: 900 });
    await page.goto(`chrome-extension://${extId}/options/options.html`);
    await sleep(800);
    const rows = await page.$$eval('#list li', (lis) => lis.map((t) => t.innerText));
    check(rows.length >= 3, 'options page lists the transcripts', JSON.stringify(rows));
    await page.screenshot({ path: path.join(work, 'options.png'), fullPage: true });
    await page.goto(`chrome-extension://${extId}/popup/popup.html`);
    await page.setViewport({ width: 340, height: 600 });
    await sleep(800);
    const items = await page.$$eval('#recent li', (lis) => lis.length);
    check(items >= 3, 'popup lists the transcripts');
    const buttons = await page.$$eval('#recent li:first-child .row-actions button', (bs) => bs.map((b) => b.getAttribute('aria-label')));
    check(buttons.length === 3 && /Copy/.test(buttons[0]) && /Download/.test(buttons[1]) && /Delete/.test(buttons[2]), 'each transcript has Copy, Download and Delete', JSON.stringify(buttons));
    const viewerTarget = browser.waitForTarget((t) => t.url().includes('/viewer/viewer.html?sid='), { timeout: 5000 }).catch(() => null);
    await page.click('#recent li:first-child .row-open');
    const vt = await viewerTarget;
    check(!!vt, 'clicking a transcript opens the viewer');
    if (vt) {
      const vp = await vt.page();
      await vp.waitForSelector('.turn', { timeout: 5000 }).catch(() => {});
      const turns = await vp.$$eval('.turn', (t) => t.length);
      check(turns >= 5, 'viewer shows the conversation', String(turns));
      await vp.screenshot({ path: path.join(work, 'viewer.png') });
      await vp.close();
    }
    await page.screenshot({ path: path.join(work, 'popup.png'), fullPage: true });
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(`\n${failures ? `${failures} FAILED` : 'ALL PASSED'}   (files and screenshots in ${work})`);
process.exit(failures ? 1 : 0);
