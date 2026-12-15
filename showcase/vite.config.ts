import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  server: { host: '127.0.0.1', port: 5273, strictPort: true },
  preview: { host: '127.0.0.1', port: 5274 },
  build: { target: 'chrome120', assetsInlineLimit: 0, chunkSizeWarningLimit: 4000 },
  plugins: [react()]
});
