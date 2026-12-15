/**
 * 官网构建：把 site/ 静态页与 Web 工作台（apps/web）打进同一个 dist。
 *
 *   dist/index.html        官网
 *   dist/styles|assets     官网资源
 *   dist/app/index.html    Web 工作台（只读预览，HashRouter）
 *
 * 工作台仍用 apps/web/vite.config.ts 构建（base './'），只是输出到 dist/app，
 * 这样线上 /app/ 与官网共用一次发布，不必分别部署。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const site = path.join(root, 'site');

if (!fs.existsSync(path.join(site, 'index.html'))) {
  throw new Error(`缺少官网源码：${path.join(site, 'index.html')}`);
}

console.log('[site] 清理 dist');
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

console.log('[site] 构建 Web 工作台 → dist/app');
const viteBin = [
  path.join(root, 'node_modules/vite/bin/vite.js'),
  path.resolve(root, '../../node_modules/vite/bin/vite.js')
].find((item) => fs.existsSync(item));
if (!viteBin) throw new Error('找不到 vite，请先在仓库根目录执行 npm install');
execFileSync(process.execPath, [viteBin, 'build', '--outDir', 'dist/app'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: 'production' }
});

console.log('[site] 复制官网静态页 → dist');
fs.cpSync(site, dist, { recursive: true });

const must = [
  'index.html',
  'styles/base.css',
  'styles/hero.css',
  'styles/sections.css',
  'styles/responsive.css',
  'assets/site.js',
  'assets/mark.svg',
  'app/index.html'
];

const missing = must.filter((item) => !fs.existsSync(path.join(dist, item)));
if (missing.length) {
  throw new Error(`构建产物不完整，缺少：${missing.join(', ')}`);
}

const size = (dir) => {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const target = path.join(dir, entry.name);
    total += entry.isDirectory() ? size(target) : fs.statSync(target).size;
  }
  return total;
};

console.log(`[site] 完成：dist（${(size(dist) / 1024).toFixed(1)} KB）`);
console.log('[site] 入口：/（官网） · /app/（Web 工作台只读预览）');
