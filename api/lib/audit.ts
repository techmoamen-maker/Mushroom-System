import type { AuditAction } from '../../src/lib/data/schema/group-identity'

const REDACTED_KEY_RE = /pin|token|secret|password|hash|pepper/i

export interface Change {
  from: unknown
  to: unknown
}

export type Changes = Record<string, Change>

/** `pin_hash`, tokens and other secrets never reach the audit log. */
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
      changes[key] = { from, to }
    }
  }
  return redactChanges(changes)
}

export interface AppendSink {
  append(
    collection: string,
    input: { id?: string; data: Record<string, unknown>; actor: string },
  ): Promise<Record<string, unknown>>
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

export async function writeAudit(sink: AppendSink, input: AuditInput): Promise<void> {
  await sink.append('audit_log', {
    actor: input.actor,
    data: {
      at: input.at,
      actor_user_id: input.actor,
      action: input.action,
      collection: input.collection,
      doc_id: input.docId,
      changes: redactChanges(input.changes ?? {}),
      result: input.result ?? 'ok',
      correlation_id: input.correlationId,
      ip_hash: input.ipHash ?? null,
      session_id: input.sessionId ?? null,
    },
  })
}
