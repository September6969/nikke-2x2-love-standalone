import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    outDir: 'out',
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5179,
    strictPort: true,
  },
});
