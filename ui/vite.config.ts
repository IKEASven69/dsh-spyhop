import { defineConfig } from 'vite';

// 静态产物供两处共用：独立版 Tauri 的 frontendDist、dsh 插件 host 半挂出的静态目录（PLAN D3）。
// base 用相对路径，产物在 /dsh-spyhop/app/ 子路径、tauri:// 与 file 协议下都能加载（2026-11-13 改名同步注释；base 值为相对路径不随前缀变）。
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist/web',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
  },
  server: { host: '127.0.0.1' },
});
