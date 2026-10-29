/** Structural comparison used by the idempotent seed/import scripts. */
export function valueEquals(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => valueEquals(value, b[index]))
  }
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const ao = a as Record<string, unknown>
    const bo = b as Record<string, unknown>
    const aKeys = Object.keys(ao).sort()
    const bKeys = Object.keys(bo).sort()
    return (
      aKeys.length === bKeys.length &&
      aKeys.every((key, index) => key === bKeys[index] && valueEquals(ao[key], bo[key]))
    )
  }
  return false
}

/** True when every expected field is already stored with the same value. */
export function documentMatches(
  current: Record<string, unknown>,
  expected: Record<string, unknown>,
): boolean {
  for (const [key, value] of Object.entries(expected)) {
    if (!valueEquals(current[key], value)) {
      return false
    }
  }
  return true
}
