import { describe, expect, it } from 'vitest'
import { MemoryRepo } from '../../../../api/lib/repo/memory'
import { runLoadRegression, BATCH_SIZE, TOTAL_ROWS } from '../../../../scripts/load-100k'

describe('P7 — the 71,767 regression (§9.2)', () => {
  it(
    'writes 100k rows in bounded batches, sums them exactly and reads only indexed pages',
    async () => {
      const report = await runLoadRegression(new MemoryRepo())
      expect(report.failures).toEqual([])
      expect(report.ok).toBe(true)
      expect(report.totalRows).toBe(TOTAL_ROWS)
      expect(report.batches).toBe(TOTAL_ROWS / BATCH_SIZE)
      expect(report.reportedNetG).toBe(report.expectedNetG)
      expect(report.reportedMaterialsPiastres).toBe(report.expectedMaterialsPiastres)
      expect(report.unindexedReads).toEqual([])
      expect(report.listCalls).toBeGreaterThan(0)
      expect(report.timingFailures).toBeInstanceOf(Array)
      expect(report.emulator).toBe('UNVERIFIED')
    },
    120_000,
  )
})
