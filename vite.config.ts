import { defineConfig } from 'vite';

export default defineConfig({
  root: 'apps/web',
  envDir: process.cwd(),
  base: process.env.VITE_BASE_PATH || './',
  server: {
    host: '0.0.0.0', port: 5173, allowedHosts: true,
    proxy: {
      '/room-api': {
        target: 'http://127.0.0.1:8787',
        ws: true, changeOrigin: true,
        // Only the local preview proxy sends requests to the local Worker.
        headers: {Origin:'http://localhost:5173'},
        rewrite: path => path.replace(/^\/room-api/, '')
      }
    }
  }
});
