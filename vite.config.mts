import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(() => {
  const basePath = process.env.VITE_BASE_PATH || './';

  return {
    base: basePath,
    plugins: [react()],
    build: {
      outDir: 'dist',
      sourcemap: true,
      assetsInlineLimit: 0,
      chunkSizeWarningLimit: 900,
    },
    server: {
      port: 5173,
      strictPort: true,
    },
  };
});
