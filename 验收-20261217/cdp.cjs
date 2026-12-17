// Minimal CDP driver for acceptance (read/interact with StudyMate renderers without touching the mouse)
// usage: node cdp.cjs <overlay|index> <js-file-or-expression> [--shot out.png]
const fs = require('node:fs');
const path = require('node:path');
const WebSocket = require('D:/伴学/node_modules/ws');

async function main() {
  const [which, exprArg, ...rest] = process.argv.slice(2);
  const shotIdx = rest.indexOf('--shot');
  const shotFile = shotIdx >= 0 ? rest[shotIdx + 1] : null;
  const targets = await (await fetch('http://127.0.0.1:9222/json')).json();
  const pages = targets.filter((t) => t.type === 'page');
  const target = pages.find((t) => (which === 'overlay' ? t.url.includes('overlay.html') : t.url.includes('index.html')));
  if (!target) { console.error('target not found. pages=' + pages.map((p) => p.url).join(' | ')); process.exit(2); }
  const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
  let id = 0; const pending = new Map();
  ws.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  let expr = exprArg;
  if (fs.existsSync(exprArg)) expr = fs.readFileSync(exprArg, 'utf8');
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
  const out = r.result && r.result.result ? r.result.result.value : undefined;
  if (r.result && r.result.exceptionDetails) console.log('EXCEPTION:', JSON.stringify(r.result.exceptionDetails).slice(0, 600));
  else console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 1));
  if (shotFile) {
    const s = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.resolve(shotFile), Buffer.from(s.result.data, 'base64'));
    console.log('[shot] ' + shotFile + ' ' + fs.statSync(path.resolve(shotFile)).size + ' bytes');
  }
  ws.close();
}
main().catch((e) => { console.error('ERR', e); process.exit(1); });