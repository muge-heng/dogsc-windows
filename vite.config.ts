import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: '127.0.0.1',
  },
  build: {
    target: ['es2022', 'chrome115', 'edge115'],
    minify: 'esbuild',
    sourcemap: false,
  },
  test: {
    environment: 'node',
  },
});
