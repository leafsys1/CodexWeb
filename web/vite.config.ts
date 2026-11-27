import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [
    react(),
    {
      name: 'pdfjs-local-resources',
      writeBundle(options) {
        if (!options.dir) return;
        const pkg = fileURLToPath(new URL('../node_modules/pdfjs-dist/', import.meta.url));
        const version = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')).version;
        const dest = path.join(options.dir, 'assets', 'pdfjs-' + version);
        for (const folder of ['cmaps', 'standard_fonts'])
          fs.cpSync(path.join(pkg, folder), path.join(dest, folder), { recursive: true });
      },
    },
  ],
  build: {
    outDir: fileURLToPath(new URL('../dist/web', import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    // Keep everything as external files so the strict CSP (script-src 'self') holds.
    assetsInlineLimit: 0,
  },
});
