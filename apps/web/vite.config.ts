import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';

const renderer = path.resolve(__dirname, '../desktop/src/renderer/src');

/**
 * 桌面端的 LaserCollection / matrix-field 是「隔离 HTML + iframe」实现的，
 * 原始示例页从 cdnjs 引 GSAP 做文字入场。桌面端不影响主流程（画布才是背景），
 * 但 Web 版要求零 CDN、零控制台报错：这里把外链脚本换成等价的空实现，
 * 只保留画布渲染，不改桌面端源码、也不改它的构建产物。
 */
const GSAP_SHIM = [
  '<script>(function(){',
  'function chain(){var t={};',
  "['to','fromTo','from','set','add','call','play','pause','resume','kill','reverse','progress','scrollTrigger'].forEach(function(k){t[k]=function(){return t};});",
  'return t;}',
  'window.gsap={registerPlugin:function(){return this;},to:function(){return chain();},fromTo:function(){return chain();},from:function(){return chain();},set:function(){return chain();},timeline:function(){return chain();},utils:{toArray:function(){return [];}}};',
  'window.ScrollTrigger={update:function(){},refresh:function(){}};',
  '})();</script>'
].join('');

function isolatedSources() {
  return {
    name: 'studymate-isolated-sources',
    enforce: 'pre' as const,
    load(id: string) {
      const [file, query] = id.split('?');
      if (query !== 'raw' || !file.endsWith('.html')) return null;
      let code = fs.readFileSync(file, 'utf8');
      if (!/https?:\/\/cdnjs|https?:\/\//.test(code)) return null;
      let injected = false;
      code = code.replace(/<script[^>]+src="https?:\/\/[^"]+"[^>]*><\/script>/gi, () => {
        if (injected) return '';
        injected = true;
        return GSAP_SHIM;
      });
      code = code.replace(/<link[^>]+href="https?:\/\/[^"]+"[^>]*>/gi, '');
      return `export default ${JSON.stringify(code)};`;
    }
  };
}

/**
 * 品牌图内联：这张几 KB 的 PNG 同时用于左上角标志与桌宠台占位。
 * 静态托管的首屏里它偶尔还没解码完（左上角出现空框），内联成 data URI 后随 JS 立即生效。
 */
function inlineBrandMark() {
  return {
    name: 'studymate-inline-brand',
    enforce: 'pre' as const,
    load(id: string) {
      const file = id.split('?')[0];
      if (!file.replace(/\\/g, '/').endsWith('resources/brand/capture-light-256.png')) return null;
      const data = fs.readFileSync(file).toString('base64');
      return `export default "data:image/png;base64,${data}";`;
    }
  };
}

/**
 * Web 构建入口：直接复用桌面端 renderer 的组件、样式与资源（不复制、不改动桌面端）。
 * - @renderer 指向 apps/desktop/src/renderer/src
 * - shared/brand 被替换成 Web 品牌（StudyMate），桌面端源码保持「墨墨」不变
 * - base 用相对路径，配合 HashRouter，可在任意静态路径下刷新不 404
 */
export default defineConfig({
  root: __dirname,
  base: './',
  plugins: [
    react(),
    isolatedSources(),
    inlineBrandMark(),
    {
      // 品牌替换：只改 Web 构建里 shared/brand 的解析结果，桌面端源码不动。
      name: 'studymate-brand',
      enforce: 'pre',
      resolveId(source) {
        if (/shared\/brand$/.test(source)) return path.resolve(__dirname, 'src/brand.ts');
        return null;
      }
    }
  ],
  resolve: {
    alias: [
      { find: /^@renderer$/, replacement: renderer },
      { find: /^@renderer\//, replacement: `${renderer}/` },
      { find: /^@resources\//, replacement: `${path.resolve(__dirname, '../desktop/resources')}/` }
    ]
  },
  build: {
    outDir: 'dist/app',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 4096,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'three';
          return undefined;
        }
      }
    }
  },
  server: { port: 5188, host: '127.0.0.1' },
  preview: { port: 5189, host: '127.0.0.1' }
});
