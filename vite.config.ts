import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// `@` maps to the repo root, so `@/src/...` resolves. FE-10: the 2000 kB
// chunkSizeWarningLimit is not to be raised.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('.', import.meta.url)),
    },
  },
  server: {
    port: 3000,
    host: '0.0.0.0',
    proxy: {
      '/api': 'http://localhost:8787',
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,  // sourcemap: false: sourcemaps not shipped to production
    chunkSizeWarningLimit: 2000,
  },
})
