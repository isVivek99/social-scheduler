import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The Worker serves ./public as static assets, so the UI builds straight into it.
export default defineConfig({
  root: 'ui',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'ui/src') } },
  build: { outDir: '../public', emptyOutDir: true },
  // `pnpm dev` (wrangler) on 8787; the Worker rejects writes whose Origin is not its own.
  server: {
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', headers: { origin: 'http://127.0.0.1:8787' } },
    },
  },
});
