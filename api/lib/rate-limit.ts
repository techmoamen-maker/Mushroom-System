import type { ServerContext } from './context'
import { ApiError } from './errors'

export interface RateLimitResult {
  limit: number
  remaining: number
  retryAfterMs: number
}

/**
 * Sliding-window limiter, per hashed IP + user/device key. Per function instance;
 * the platform's own edge limits remain the outer bound.
 */
export function checkRateLimit(
  ctx: ServerContext,
  key: string,
  limit: number,
  windowMs: number,
): RateLimitResult {
  const now = ctx.now().getTime()
  const cutoff = now - windowMs
  const hits = (ctx.rateBuckets.get(key) ?? []).filter((at) => at > cutoff)
  ctx.rateBuckets.set(key, hits)
  if (hits.length >= limit) {
    const oldest = hits[0] ?? now
    return { limit, remaining: 0, retryAfterMs: Math.max(0, oldest + windowMs - now) }
  }
  hits.push(now)
  return { limit, remaining: limit - hits.length, retryAfterMs: 0 }
}

export function enforceRateLimit(
  ctx: ServerContext,
  key: string,
  limit: number,
  windowMs: number,
): void {
  const result = checkRateLimit(ctx, key, limit, windowMs)
  if (result.remaining === 0 && result.retryAfterMs > 0) {
    throw ApiError.make('RATE_LIMITED', { retry_after_ms: result.retryAfterMs })
  }
}
