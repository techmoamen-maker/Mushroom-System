import { randomUUID } from 'node:crypto'
import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express'
import { ApiError, buildErrorBody, isApiError, sendError } from './errors'
import { logger } from './logger'

declare module 'express-serve-static-core' {
  interface Request {
    correlationId: string
  }
}

export function requestContext(): RequestHandler {
  return (req, res, next) => {
    const correlationId = randomUUID()
    req.correlationId = correlationId
    res.setHeader('x-correlation-id', correlationId)
    next()
  }
}

/**
 * A browser that keeps an `/api` answer can hand it back with no network, and Firefox does exactly that
 * when a response carries no freshness information. An offline screen showing a balance from that replay
 * would show a number the server never confirmed, so every API answer says it must not be stored.
 */
export function noStore(): RequestHandler {
  return (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store')
    next()
  }
}

export function requestLogger(): RequestHandler {
  return logger_middleware
}

function logger_middleware(req: Request, res: Response, next: NextFunction): void {
  const startedAt = process.hrtime.bigint()
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000
    logger.info('request', {
      correlation_id: req.correlationId,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      duration_ms: Math.round(durationMs * 100) / 100,
    })
  })
  next()
}

const LARGE_BODY_PATHS = ['/production/bulk', '/telemetry/ingest', '/invoices']
const DEFAULT_BODY_CAP = 64 * 1024
const LARGE_BODY_CAP = 256 * 1024

/** Body caps are explicit (INV-6): 64 KB default, 256 KB on the three bulk routes. */
export function bodyCap(): RequestHandler {
  return (req, _res, next) => {
    if (req.body === undefined) {
      next()
      return
    }
    const bytes = Buffer.byteLength(JSON.stringify(req.body), 'utf8')
    const cap = LARGE_BODY_PATHS.some((path) => req.path.startsWith(path))
      ? LARGE_BODY_CAP
      : DEFAULT_BODY_CAP
    if (bytes > cap) {
      next(ApiError.make('PAYLOAD_TOO_LARGE', { bytes, cap }))
      return
    }
    next()
  }
}

export function asyncRoute(
  fn: (req: Request, res: Response) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    fn(req, res).catch(next)
  }
}

export const jsonFine: ErrorRequestHandler = (err, req, res, next) => {
  if (err !== undefined && err !== null && typeof err === 'object') {
    const e = err as { type?: string; stack?: string }
    if (e.type === 'entity.too.large') {
      sendError(res, ApiError.make('PAYLOAD_TOO_LARGE'), req.correlationId)
      return undefined
    }
    if (e.type === 'entity.parse.failed') {
      sendError(res, ApiError.make('VALIDATION_FAILED'), req.correlationId)
      return undefined
    }
  }
  next(err)
}

export function errorHandler(): ErrorRequestHandler {
  return (err, req, res, _next) => {
    if (isApiError(err)) {
      logger.warn('api error', {
        correlation_id: req.correlationId,
        code: err.code,
        path: req.path,
      })
      if (err.code === 'RATE_LIMITED') {
        const retryAfterMs = err.details?.['retry_after_ms']
        if (typeof retryAfterMs === 'number' && retryAfterMs > 0) {
          res.setHeader('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1000))))
        }
      }
      res.status(err.http).json(buildErrorBody(err, req.correlationId))
      return
    }
    const cause = err instanceof Error ? err.message : 'unknown non-Error thrown value'
    logger.error('unhandled error', {
      correlation_id: req.correlationId,
      path: req.path,
      cause,
    })
    sendError(res, ApiError.make('INTERNAL'), req.correlationId)
  }
}

export function notFoundHandler(): RequestHandler {
  return (req, res) => {
    sendError(res, ApiError.make('NOT_FOUND'), req.correlationId)
  }
}
