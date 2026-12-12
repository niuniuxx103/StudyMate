/**
 * 微基准：只重复调用 desktopCapturer.getSources(thumbnailSize 1600x1000)，
 * 不跑截帧流水线、不做 OCR，观察主进程 RSS 是否仍线性上涨。
 * 用法：electron.exe tools/mem/probe-sources.cjs [秒数]
 */
const { app, desktopCapturer } = require('electron');

const seconds = Number(process.argv[2]) || 60;
const [thumbW, thumbH] = String(process.env.CC_THUMB || '1600x1000')
  .split('x')
  .map((n) => Number(n) || 0);
const started = Date.now();
let seq = 0;

app.whenReady().then(() => {
  const timer = setInterval(async () => {
    const t = Date.now();
    try {
      const sources = await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width: thumbW, height: thumbH },
        fetchWindowIcons: false
      });
      const info = sources.map((s) => ({ name: s.name, size: s.thumbnail.getSize() }));
      const mem = process.memoryUsage();
      console.log(
        JSON.stringify({
          sec: Math.round((t - started) / 1000),
          rssMb: Math.round(mem.rss / 1048576),
          externalMb: Math.round(mem.external / 1048576),
          arrayBuffersMb: Math.round(mem.arrayBuffers / 1048576),
          sources: info.length,
          bytes: info.map((x) => x.size.width * x.size.height * 4)
        })
      );
      if (process.env.CC_GC === '1' && typeof global.gc === 'function') global.gc();
      if ((t - started) / 1000 >= seconds) {
        clearInterval(timer);
        app.quit();
      }
    } catch (err) {
      console.log(JSON.stringify({ error: String(err) }));
    }
    seq += 1;
  }, 1000);
});
