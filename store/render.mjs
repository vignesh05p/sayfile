// Renders the Chrome Web Store images from store/canvas.html:
//   store/screenshot-{1..5}.png (1280x800), store/promo-440x280.png and store/marquee-1400x560.png
//   cd dev && npm install puppeteer-core@24 && cd .. && node store/render.mjs
import puppeteer from '../dev/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const browser = await puppeteer.launch({
  executablePath: process.env.BROWSER || '/usr/bin/google-chrome',
  headless: true,
  env: { ...process.env, TMPDIR: undefined },
  args: ['--allow-file-access-from-files'],
});
const jobs = [
  ['s1', 'screenshot-1.png', 1280, 800],
  ['s2', 'screenshot-2.png', 1280, 800],
  ['s3', 'screenshot-3.png', 1280, 800],
  ['s4', 'screenshot-4.png', 1280, 800],
  ['s5', 'screenshot-5.png', 1280, 800],
  ['promo', 'promo-440x280.png', 440, 280],
  ['marquee', 'marquee-1400x560.png', 1400, 560],
];
for (const [show, file, width, height] of jobs) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log(file, 'error:', e.message));
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await page.goto(`file://${DIR}/canvas.html?show=${show}`);
  await new Promise((r) => setTimeout(r, 3000)); // iframes fill their fake data
  await page.screenshot({ path: path.join(DIR, file), clip: { x: 0, y: 0, width, height } });
  console.log(`store/${file}`);
}
await browser.close();
