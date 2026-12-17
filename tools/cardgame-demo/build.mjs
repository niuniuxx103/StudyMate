import * as esbuild from 'esbuild';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const outdir = path.join(root, 'docs/review-cardgame/demo');

// 每次重建先清空，避免换掉背景图后旧 hash 资源还留在产物里。
rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });

/**
 * 评审演示用 esbuild 直接打包，避免额外引入 Vite/Rollup 依赖。
 * 产物：docs/review-cardgame/demo/index.html + assets/main.js|css + 工作台图片。
 */
await esbuild.build({
  entryPoints: [path.join(here, 'main.tsx')],
  bundle: true,
  outdir,
  entryNames: 'assets/[name]',
  assetNames: 'assets/[name]-[hash]',
  publicPath: './',
  jsx: 'automatic',
  target: ['chrome120'],
  minify: true,
  sourcemap: false,
  legalComments: 'none',
  loader: { '.webp': 'file', '.png': 'file', '.jpg': 'file' },
  alias: {
    '@renderer': path.join(root, 'apps/desktop/src/renderer/src'),
    '@cc/ui': path.join(root, 'packages/ui')
  },
  define: { 'process.env.NODE_ENV': '"production"' }
});

writeFileSync(
  path.join(outdir, 'index.html'),
  `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="icon" href="data:," />
    <title>卡牌工坊 · 评审演示</title>
    <link rel="stylesheet" href="./assets/main.css" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./assets/main.js"></script>
  </body>
</html>
`
);

console.log(`演示页构建完成：${path.relative(root, outdir)}`);
