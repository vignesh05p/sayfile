// Renders brand/logo*.svg into icons/icon{16,32,48,128}.png with headless Chrome.
//   cd dev && npm install puppeteer-core@24 && node render-icons.mjs
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const big = fs.readFileSync(path.join(ROOT, 'brand/logo.svg'), 'utf8');
const small = fs.readFileSync(path.join(ROOT, 'brand/logo-small.svg'), 'utf8');
// size -> [svg, artwork size]. Chrome's 128 icon keeps 16 px of transparent padding.
const SIZES = { 16: [small, 16], 32: [small, 32], 48: [big, 46], 128: [big, 96], 512: [big, 512] };

const browser = await puppeteer.launch({
  executablePath: process.env.BROWSER || '/usr/bin/google-chrome',
  headless: true,
  env: { ...process.env, TMPDIR: undefined },
});
const page = await browser.newPage();
for (const [size, [svg, art]] of Object.entries(SIZES)) {
  const s = Number(size);
  await page.setViewport({ width: s, height: s, deviceScaleFactor: 1 });
  const sized = svg.replace(/width="\d+" height="\d+"/, `width="${art}" height="${art}"`);
  await page.setContent(
    `<html><body style="margin:0;background:transparent;display:grid;place-items:center;width:${s}px;height:${s}px">${sized}</body></html>`,
  );
  const out = s === 512 ? 'brand/logo-512.png' : `icons/icon${s}.png`;
  await page.screenshot({ path: path.join(ROOT, out), omitBackground: true });
  console.log(out);
}
await browser.close();
