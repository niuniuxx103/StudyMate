/**
 * dist 本地预览：零依赖静态服务器。
 * 支持 /app/（Web 工作台）与其 HashRouter 内部路径、干净 URL 与正确的 MIME。
 *
 *   node tools/serve-site.mjs [--port 5188] [--host 0.0.0.0]
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const port = Number(getArg('--port', process.env.PORT || 5189));
const host = getArg('--host', '0.0.0.0');
const dist = path.join(root, 'dist');

if (!fs.existsSync(path.join(dist, 'index.html'))) {
  console.error('[serve] 没有 dist/index.html，请先运行：npm run build -w @cc/web');
  process.exit(1);
}

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

const send = (res, status, file, cache = 'no-cache') => {
  const stat = fs.statSync(file);
  res.writeHead(status, {
    'Content-Type': mime[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': cache,
    'X-Content-Type-Options': 'nosniff'
  });
  fs.createReadStream(file).pipe(res);
};

const server = http.createServer((req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end('Bad Request');
    return;
  }

  if (pathname === '/app') {
    res.writeHead(301, { Location: '/app/' }).end();
    return;
  }

  const safe = path.resolve(dist, `.${pathname}`);
  if (!safe.startsWith(dist)) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  const candidates = [];
  if (pathname.endsWith('/')) {
    candidates.push(path.join(safe, 'index.html'));
  } else {
    candidates.push(safe);
    candidates.push(`${safe}.html`);
  }

  const file = candidates.find((item) => {
    try {
      return fs.statSync(item).isFile();
    } catch {
      return false;
    }
  });

  if (file) {
    send(res, 200, file, pathname.startsWith('/app/assets/') ? 'public, max-age=3600' : 'no-cache');
    return;
  }

  // /app/ 内部的深链接回落到工作台入口（HashRouter 不会真的请求这些路径，兜底用）
  if (pathname.startsWith('/app/')) {
    send(res, 200, path.join(dist, 'app', 'index.html'));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not Found');
});

server.listen(port, host, () => {
  console.log(`[serve] http://localhost:${port}/`);
  console.log(`[serve] http://localhost:${port}/app/  (Web 工作台只读预览)`);
});
