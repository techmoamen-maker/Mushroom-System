import { Router } from 'express'
import type { ServerContext } from '../lib/context'
import { ApiError } from '../lib/errors'
import { asyncRoute } from '../lib/http'
import { MAX_LIMIT } from '../lib/pagination'
import { hasPermission, type Permission } from '../lib/permissions'
import type { WhereFilter } from '../lib/repo/repo'
import { SYNC_UNSUPPORTED, type CollectionName } from '../../src/lib/data/schema'
import { APPEND_ONLY_COLLECTIONS } from '../../src/lib/data/schema'

interface SyncConfig {
  permission: Permission
}

const SYNC_CONFIG: Record<string, SyncConfig> = {
  users: { permission: 'users.manage' },
  settings: { permission: 'masterdata.read' },
  devices: { permission: 'telemetry.read' },
  greenhouses: { permission: 'masterdata.read' },
  varieties: { permission: 'masterdata.read' },
  partners: { permission: 'masterdata.read' },
  suppliers: { permission: 'masterdata.read' },
  customers: { permission: 'masterdata.read' },
  price_list_items: { permission: 'masterdata.read' },
  employees: { permission: 'masterdata.read' },
  assets: { permission: 'masterdata.read' },
  maintenance_logs: { permission: 'masterdata.read' },
  cycles: { permission: 'cycles.read' },
  chamber_phase_history: { permission: 'cycles.read' },
  operational_logs: { permission: 'cycles.read' },
  production: { permission: 'production.read' },
  waste_logs: { permission: 'production.read' },
  inventory_items: { permission: 'inventory.read' },
  inventory_movements: { permission: 'inventory.read' },
  invoices: { permission: 'sales.read' },
  transactions: { permission: 'sales.read' },
  payments: { permission: 'sales.read' },
  expenses: { permission: 'expenses.read' },
  petty_cash: { permission: 'expenses.read' },
  petty_cash_transfers: { permission: 'expenses.read' },
  payroll_entries: { permission: 'expenses.read' },
  utility_readings: { permission: 'expenses.read' },
  labour_entries: { permission: 'production.read' },
  sensor_readings: { permission: 'telemetry.read' },
  audit_log: { permission: 'audit.read' },
}

const APPEND_ONLY = new Set<string>(APPEND_ONLY_COLLECTIONS)

/**
 * Credentials never leave the server (firestore.rules:18-19, INV-8). `/sync` ships raw
 * repo rows, and a 4-digit PIN hash is crackable offline, so the fields are dropped —
 * not masked — before serialisation.
 */
const SERVER_ONLY_FIELDS: Record<string, readonly string[]> = {
  users: ['pin_hash'],
  devices: ['key_hash'],
}

function sanitizeSyncRow(name: string, row: Record<string, unknown>): Record<string, unknown> {
  const hidden = SERVER_ONLY_FIELDS[name]
  if (hidden === undefined) {
    return row
  }
  const out = { ...row }
  for (const field of hidden) {
    delete out[field]
  }
  return out
}

function isSupported(name: string): name is CollectionName {
  return SYNC_CONFIG[name] !== undefined
}

export function syncRoute(ctx: ServerContext): Router {
  const router = Router()

  router.get(
    '/sync/:collection',
    asyncRoute(async (req, res) => {
      const name = req.params['collection'] as string
      if (
        !isSupported(name) ||
        (SYNC_UNSUPPORTED as readonly string[]).includes(name) ||
        name === 'sessions'
      ) {
        throw ApiError.make('SYNC_NOT_SUPPORTED', { collection: name })
      }
      const auth = req.auth
      if (auth === undefined) {
        throw ApiError.make('AUTH_REQUIRED')
      }
      const permission = SYNC_CONFIG[name]!.permission
      if (!hasPermission(auth.user.role, permission)) {
        throw ApiError.make('FORBIDDEN', { collection: name, permission })
      }

      const limitRaw = req.query['limit']
      const limit = limitRaw === undefined ? 200 : Number(limitRaw)
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'limit', max: MAX_LIMIT })
      }
      const sortField = APPEND_ONLY.has(name) ? 'created_at' : 'updated_at'
      const sinceRaw = req.query['since'] ?? '1970-01-01T00:00:00.000Z'
      if (typeof sinceRaw !== 'string' || Number.isNaN(Date.parse(sinceRaw))) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'since' })
      }
      const cursorRaw = req.query['cursor']
      if (cursorRaw !== undefined && typeof cursorRaw !== 'string') {
        throw ApiError.make('INVALID_CURSOR')
      }

      const filters: WhereFilter[] = [{ field: sortField, op: '>', value: sinceRaw }]
      const page = await ctx.repo.list(name, {
        limit,
        cursor: typeof cursorRaw === 'string' ? cursorRaw : null,
        sortField,
        direction: 'asc',
        filters,
        // Tombstones (soft-deleted rows) must propagate to every device.
        includeDeleted: true,
      })
      res.json({
        data: page.data.map((row) => sanitizeSyncRow(name, row as Record<string, unknown>)),
        next_cursor: page.next_cursor,
        server_time: ctx.now().toISOString(),
      })
    }),
  )

  return router
}
