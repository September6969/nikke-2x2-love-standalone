import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    outDir: 'out',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        // 将图形引擎拆分为独立长缓存 chunk，避免更新 UI 时重复下载引擎代码
        manualChunks(id) {
          if (id.includes('@pixi-spine')) return 'vendor-spine';
          if (id.includes('node_modules/pixi.js') || id.includes('node_modules/@pixi/')) return 'vendor-pixi';
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5179,
    strictPort: true,
  },
});
