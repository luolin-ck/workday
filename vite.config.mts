import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [{
    name: 'menubar-icons',
    generateBundle() {
      for (const name of ['workday-menubarTemplate.png', 'workday-menubarTemplate@2x.png']) {
        this.emitFile({
          type: 'asset',
          fileName: name,
          source: readFileSync(new URL('./assets/branding/' + name, import.meta.url)),
        });
      }
    },
  }],
  base: './',
  server: { host: '127.0.0.1' },
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
    license: { fileName: 'THIRD-PARTY-LICENSES.md' },
  },
  test: { maxWorkers: 2, include: ['tests/**/*.test.ts'], testTimeout: 30000 },
});
