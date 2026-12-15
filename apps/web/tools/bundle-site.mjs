/**
 * 把静态站点和工作台产物拼成一份可部署目录：
 *   dist/            ← 用户设计的官网（同域名入口，index.html + assets）
 *   dist/app/        ← 工作台（复用桌面端渲染层，hash 路由）
 * 官网里的「打开 Web 工作台」指向 ./app/，工作台里的「官网首页」指向 ../。
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
const site = path.join(root, 'site');

if (!fs.existsSync(path.join(dist, 'app', 'index.html'))) {
  console.error('工作台产物缺失：先跑 vite build');
  process.exit(1);
}

for (const name of fs.readdirSync(dist)) {
  if (name === 'app') continue;
  fs.rmSync(path.join(dist, name), { recursive: true, force: true });
}

for (const name of fs.readdirSync(site)) {
  if (name === 'README.md') continue;
  fs.cpSync(path.join(site, name), path.join(dist, name), { recursive: true });
}

const count = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => {
  const full = path.join(dir, entry.name);
  return sum + (entry.isDirectory() ? count(full) : 1);
}, 0);

console.log(`dist 就绪：${count(dist)} 个文件（官网 ${count(dist) - count(path.join(dist, 'app'))} 个 + 工作台 ${count(path.join(dist, 'app'))}）`);
