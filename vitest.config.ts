import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// The `@` alias must resolve in every project, or the frontend's `@/src/...`
// imports fail under Vitest even though they work under Vite. Vitest 4 does not
// inherit a root-level `resolve` into `test.projects`, so it is set per project.
// The backend's node/jsdom split is unchanged.
const rootDir = fileURLToPath(new URL('.', import.meta.url))

// Vitest autoloads `VITE_*` from `.env*` into `import.meta.env`, and this machine's `.env.local` points
// at a real Convex deployment. `src/hooks/runtime.ts` reads that variable to decide where the app's API
// is, so an unpinned test suite could send a test request to the deployment instead of to the mock or the
// local server it was given. Empty means "use the relative /api", which is what every test expects.
const testEnv = { VITE_CONVEX_SITE_URL: '' }

export default defineConfig({
  test: {
    watch: false,
    projects: [
      {
        resolve: {
          alias: {
            '@': rootDir,
          },
        },
        test: {
          name: 'api-node',
          environment: 'node',
          env: testEnv,
          include: ['api/**/*.test.ts', 'src/test/backend/**/*.test.ts', 'scripts/**/*.test.ts'],
        },
      },
      {
        resolve: {
          alias: {
            '@': rootDir,
          },
        },
        test: {
          name: 'client-jsdom',
          environment: 'jsdom',
          globals: true,
          env: testEnv,
          setupFiles: './src/test/setup.ts',
          include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
          exclude: ['src/test/backend/**', 'node_modules/**'],
        },
      },
    ],
  },
})
