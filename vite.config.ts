import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 纯静态站点：base 用相对路径，dist/ 可交由任意静态服务器或 nginx 托管
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'esnext',
    sourcemap: false,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
});
