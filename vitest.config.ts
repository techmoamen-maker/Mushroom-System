import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// The `@` alias must resolve in every project, or the frontend's `@/src/...`
// imports fail under Vitest even though they work under Vite. Vitest 4 does not
// inherit a root-level `resolve` into `test.projects`, so it is set per project.
// The backend's node/jsdom split is unchanged.
const rootDir = fileURLToPath(new URL('.', import.meta.url))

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
          setupFiles: './src/test/setup.ts',
          include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
          exclude: ['src/test/backend/**', 'node_modules/**'],
        },
      },
    ],
  },
})
