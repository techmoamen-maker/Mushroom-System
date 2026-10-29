import type { NextFunction, Request, Response } from 'express'
import { authenticationMiddleware } from './auth'
import type { ServerContext } from './context'
import {
  FINANCE_RESOURCES,
  INVENTORY_RESOURCES,
  MASTER_DATA_RESOURCES,
  OPERATIONS_RESOURCES,
  READ_ONLY_RESOURCES,
  SALES_READ_RESOURCES,
} from './resources'

const DOMAIN_PREFIXES = [
  '/cycles',
  '/production',
  '/inventory',
  '/invoices',
  '/transactions',
  '/users',
  '/settings',
  '/petty-cash',
  '/telemetry',
  '/sync',
  '/chambers',
  '/dashboard',
  '/reports',
  '/alerts',
  '/ai',
]

const RESOURCE_PREFIXES: readonly string[] = (() => {
  const prefixes = new Set(DOMAIN_PREFIXES)
  for (const config of [
    ...MASTER_DATA_RESOURCES,
    ...OPERATIONS_RESOURCES,
    ...INVENTORY_RESOURCES,
    ...FINANCE_RESOURCES,
    ...SALES_READ_RESOURCES,
    ...READ_ONLY_RESOURCES,
  ]) {
    prefixes.add(`/${config.segment}`)
  }
  return [...prefixes]
})()

/** Every known resource path requires a valid bearer token (INV-8). */
export function apiAuthGate(
  ctx: ServerContext,
): (req: Request, res: Response, next: NextFunction) => void {
  const auth = authenticationMiddleware(ctx)
  return (req, res, next) => {
    const path = req.path
    if (path === '/telemetry/ingest') {
      // Devices authenticate with X-Device-Key inside the route, not a bearer token.
      next()
      return
    }
    const known = RESOURCE_PREFIXES.some(
      (prefix) => path === prefix || path.startsWith(`${prefix}/`),
    )
    if (!known) {
      // Public (/health, /auth/*, /api/store) and unknown paths keep their own handling.
      next()
      return
    }
    auth(req, res, next)
  }
}
