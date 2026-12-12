import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: {
    // 打包版不带 node_modules，主进程依赖必须全部打进 out/main：
    // ws 用于连接本地服务，@cc/* 是 workspace 包
    build: {
      rollupOptions: {
        external: ['bufferutil', 'utf-8-validate']
      }
    },
    plugins: [externalizeDepsPlugin({ exclude: ['@cc/shared', '@cc/capture', 'ws'] })]
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          splash: resolve(__dirname, 'src/renderer/splash.html'),
          overlay: resolve(__dirname, 'src/renderer/overlay.html'),
          'float-note': resolve(__dirname, 'src/renderer/float-note.html'),
          'float-ai': resolve(__dirname, 'src/renderer/float-ai.html'),
          consent: resolve(__dirname, 'src/renderer/consent.html'),
          bubble: resolve(__dirname, 'src/renderer/bubble.html'),
          asr: resolve(__dirname, 'src/renderer/asr.html'),
          capture: resolve(__dirname, 'src/renderer/capture.html'),
          molab: resolve(__dirname, 'src/renderer/molab.html')
        }
      }
    },
    plugins: [react()]
  }
});
