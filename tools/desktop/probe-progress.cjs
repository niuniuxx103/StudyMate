/**
 * 真机探测：抓取 B 站客户端窗口，跑控制栏时间读数 OCR。
 * 运行：npx electron tools/desktop/probe-progress.cjs
 */
const { app, desktopCapturer } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const { readPlayerTime } = require(path.join(__dirname, '..', '..', 'work', 'tmp', 'progress-ocr.cjs'));

function imageToBitmap(image) {
  const size = image.getSize();
  if (!size.width || !size.height) return null;
  const raw = image.getBitmap();
  if (raw.length < size.width * size.height * 4) return null;
  const data = Buffer.alloc(size.width * size.height * 4);
  for (let i = 0; i + 3 < raw.length; i += 4) {
    data[i] = raw[i + 2];
    data[i + 1] = raw[i + 1];
    data[i + 2] = raw[i];
    data[i + 3] = raw[i + 3];
  }
  return { width: size.width, height: size.height, data };
}

app.whenReady().then(async () => {
  try {
    const sources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 1600, height: 1000 },
      fetchWindowIcons: false
    });
    const poker = sources.filter((s) => /哔哩哔哩|bilibili/i.test(s.name));
    console.log('window sources:', poker.map((s) => `${s.id} :: ${s.name}`));
    const hit =
      poker.find((s) => s.name && !/^哔哩哔哩\s*[（(]/.test(s.name) && !s.name.includes('搜索')) || poker[0];
    if (!hit || hit.thumbnail.isEmpty()) {
      console.log('no-window');
      app.quit();
      return;
    }
    const bitmap = imageToBitmap(hit.thumbnail);
    const dir = path.join(__dirname, '..', '..', 'work', 'verify', 'desktop-progress');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'raw.log'), `${new Date().toISOString()}\t${hit.name}\t${bitmap?.width}x${bitmap?.height}\n`);
    const res = await readPlayerTime(bitmap);
    console.log('result:', JSON.stringify(res));
    if (res.ok) {
      fs.appendFileSync(
        path.join(dir, 'samples.jsonl'),
        `${JSON.stringify({ at: Date.now(), title: hit.name, text: res.text, elapsedMs: res.elapsedMs, totalMs: res.totalMs })}\n`
      );
    } else {
      fs.appendFileSync(path.join(dir, 'fail.log'), `${Date.now()}\t${hit.name}\t${res.reason}\t${res.text}\n`);
    }
  } catch (err) {
    console.error('probe error', err);
  } finally {
    app.quit();
  }
});
