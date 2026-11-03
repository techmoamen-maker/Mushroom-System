import type { MutationCtx } from '../_generated/server'
import { newId } from './crypto'

const REDACTED_KEY_RE = /pin|token|secret|password|hash|pepper/i

export const AUDIT_ACTIONS = [
  'create',
  'update',
  'delete',
  'login',
  'login_failed',
  'logout',
  'issue_stock',
  'close_cycle',
  'amend_closed',
  'phase_change',
  'move',
  'approve',
  'void_invoice',
  'device_ingest',
] as const

export type AuditAction = (typeof AUDIT_ACTIONS)[number]

export interface Change {
  from?: unknown
  to: unknown
}

export type Changes = Record<string, Change>

export function redactChanges(changes: Changes): Changes {
  const out: Changes = {}
  for (const [key, value] of Object.entries(changes)) {
    if (!REDACTED_KEY_RE.test(key)) {
      out[key] = value
    }
  }
  return out
}

export function diffChanges(
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
  fields?: readonly string[],
): Changes {
  const keys = fields ?? Object.keys(after)
  const changes: Changes = {}
  for (const key of keys) {
    const from = before === null ? undefined : before[key]
    const to = after[key]
    if (JSON.stringify(from) !== JSON.stringify(to)) {
      changes[key] = from === undefined ? { to } : { from, to }
    }
  }
  return redactChanges(changes)
}

export interface AuditInput {
  at: string
  actor: string
  action: AuditAction
  collection: string
  docId: string
  changes?: Changes
  result?: 'ok' | 'denied' | 'failed'
  correlationId: string
  ipHash?: string | null
  sessionId?: string | null
}

export async function writeAudit(ctx: MutationCtx, input: AuditInput): Promise<void> {
  const changes = redactChanges(input.changes ?? {})
  await ctx.db.insert('audit_log', {
    id: newId(),
    created_at: input.at,
    created_by: input.actor,
    at: input.at,
    actor_user_id: input.actor,
    action: input.action,
    collection: input.collection,
    doc_id: input.docId,
    changes: Object.fromEntries(
      Object.entries(changes).map(([key, value]) => [
        key,
        value.from === undefined ? { to: value.to } : { from: value.from, to: value.to },
      ]),
    ),
    result: input.result ?? 'ok',
    correlation_id: input.correlationId,
    ip_hash: input.ipHash ?? null,
    session_id: input.sessionId ?? null,
  })
}
