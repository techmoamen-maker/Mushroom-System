import { v } from 'convex/values'
import { ApiError, fail, serializeError, type Result } from './errors'

export const serializedErrorValidator = v.object({
  code: v.string(),
  details: v.optional(v.any()),
})

export function resultValidator<T>(value: T) {
  return v.union(
    v.object({ ok: v.literal(true), value: value as any }),
    v.object({ ok: v.literal(false), error: serializedErrorValidator }),
  )
}

export async function guard<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() }
  } catch (err) {
    if (!(err instanceof ApiError)) {
      console.error('convex data error', err)
    }
    const serialized = serializeError(err)
    return fail(serialized.code, serialized.details)
  }
}
