import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'

/**
 * Sourcemaps expose client source (and any credential-hash comments inline in the bundle) to anyone who
 * can guess a `.js.map` URL. The production build must not generate them.
 */
describe('production build does not ship sourcemaps', () => {
  it('sets build.sourcemap to false in vite.config.ts', async () => {
    const config = await readFile('vite.config.ts', 'utf-8')
    expect(config).toContain('sourcemap: false')
  })
})
