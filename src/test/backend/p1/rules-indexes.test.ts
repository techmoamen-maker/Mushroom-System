import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  EXPECTED_INDEXES,
  verifyIndexesManifest,
  verifyRulesText,
} from '../../../../scripts/verify-rules'
import { COLLECTION_NAMES } from '../../../../src/lib/data/schema'

describe('P1 firestore.rules — deny-all for every client', () => {
  const rules = readFileSync('firestore.rules', 'utf8')

  it('has an explicit deny-all clause for all 34 collections', () => {
    expect(COLLECTION_NAMES).toHaveLength(34)
    expect(verifyRulesText(rules)).toEqual([])
  })

  it('fails verification when a collection clause is missing or open', () => {
    expect(verifyRulesText('match /users/{docId} { allow read, write: if true; }')).not.toEqual([])
  })
})

describe('P1 firestore.indexes.json — the 33 composites from §2.4', () => {
  const manifest: unknown = JSON.parse(readFileSync('firestore.indexes.json', 'utf8'))

  it('matches the plan exactly, with field order and direction', () => {
    expect(EXPECTED_INDEXES).toHaveLength(33)
    expect(verifyIndexesManifest(manifest)).toEqual([])
  })

  it('rejects a manifest with an unexpected entry or a missing entry', () => {
    const mutated = JSON.parse(JSON.stringify(manifest)) as {
      indexes: Array<{ collectionGroup: string }>
    }
    mutated.indexes.pop()
    expect(verifyIndexesManifest(mutated).length).toBeGreaterThan(0)
    expect(
      verifyIndexesManifest({
        indexes: [{ collectionGroup: 'x', fields: [{ fieldPath: 'a', order: 'ASCENDING' }] }],
      }).length,
    ).toBeGreaterThan(0)
  })
})
