import puppeteer from 'puppeteer-core';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const dir = 'D:/伴学/design/course-page';
const out = path.join(dir, 'shots');
fs.mkdirSync(out, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  args: ['--hide-scrollbars', '--disable-lcd-text', '--font-render-hinting=none']
});

const jobs = [
  ['01-cockpit.html', '01-cockpit.png'],
  ['01-cockpit.html#dark', '01-cockpit-dark.png'],
  ['02-guided.html', '02-guided.png'],
  ['03-console.html', '03-console.png']
];

for (const [file, name] of jobs) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 720, deviceScaleFactor: 2 });
  const url = pathToFileURL(path.join(dir, file)).href;
  await page.goto(url, { waitUntil: 'networkidle0' });
  await page.evaluate(() => document.fonts.ready);
  await new Promise((r) => setTimeout(r, 350));
  const metrics = await page.evaluate(() => ({
    scrollH: document.documentElement.scrollHeight,
    contentH: document.querySelector('.content')?.scrollHeight,
    contentW: document.querySelector('.content')?.scrollWidth,
    bodyW: document.body.scrollWidth
  }));
  console.log(name, JSON.stringify(metrics));
  await page.screenshot({ path: path.join(out, name) });
  await page.close();
}

await browser.close();
console.log('done');
