/**
 * 合成画面验证：在离屏窗口底部渲染 “00:12 / 10:30”，走真实 OCR + 裁剪链路。
 * 运行：npx electron tools/desktop/probe-progress-synthetic.cjs
 */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const { readPlayerTime } = require(path.join(__dirname, '..', '..', 'work', 'tmp', 'progress-ocr.cjs'));

function imageToBitmap(image) {
  const size = image.getSize();
  const raw = image.getBitmap();
  const data = Buffer.alloc(size.width * size.height * 4);
  for (let i = 0; i + 3 < raw.length; i += 4) {
    data[i] = raw[i + 2];
    data[i + 1] = raw[i + 1];
    data[i + 2] = raw[i];
    data[i + 3] = raw[i + 3];
  }
  return { width: size.width, height: size.height, data };
}

function page(fontSize) {
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
  <html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:1280px;height:720px;overflow:hidden;background:#141414;}
    .video{position:absolute;inset:0 0 42px 0;background:linear-gradient(135deg,#233,#455);}
    .bar{position:absolute;left:0;right:0;bottom:0;height:42px;background:#1b1b1b;display:flex;align-items:center;padding:0 22px;}
    .dot{width:9px;height:9px;border-radius:50%;background:#00aeec;margin-right:14px;}
    .time{margin-left:auto;color:#eee;font:${fontSize}px "Segoe UI",Arial,sans-serif;letter-spacing:.5px;}
  </style></head>
  <body><div class="video"></div><div class="bar"><span class="dot"></span><span class="time">00:12 / 10:30</span></div></body></html>`)}`;
}

app.whenReady().then(async () => {
  const dir = path.join(__dirname, '..', '..', 'work', 'verify', 'desktop-progress');
  fs.mkdirSync(dir, { recursive: true });
  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    show: false,
    frame: false,
    webPreferences: { offscreen: true }
  });
  for (const fontSize of [12, 14, 16, 18, 22]) {
    try {
      await win.loadURL(page(fontSize));
      await new Promise((r) => setTimeout(r, 350));
      const image = await win.webContents.capturePage();
      const bitmap = imageToBitmap(image);
      fs.writeFileSync(path.join(dir, `synthetic-${fontSize}.png`), image.toPNG());
      const res = await readPlayerTime(bitmap);
      console.log(`font=${fontSize}`, JSON.stringify(res));
      fs.appendFileSync(
        path.join(dir, 'synthetic.jsonl'),
        `${JSON.stringify({ at: Date.now(), fontSize, ...res })}\n`
      );
    } catch (err) {
      console.log(`font=${fontSize} load-failed ${String(err).slice(0, 80)}`);
    }
  }
  win.destroy();
  app.quit();
});
