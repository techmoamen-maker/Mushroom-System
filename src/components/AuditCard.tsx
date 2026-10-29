import { COPY } from '@/src/lib/i18n'
import { formatDateTime } from '@/src/lib/format'
import { auditActionLabel, type AuditRow } from '@/src/lib/adminModel'
import { fetchAuditLog } from '@/src/hooks/api'
import { useCursorList, type CursorPage } from '@/src/hooks/useCursorList'
import type { ApiClient } from '@/src/lib/data/api-client'
import { Bdi } from '@/src/components/Bdi'
import { DataTable, type Column } from '@/src/components/primitives/DataTable'
import { Card, SectionTitle } from '@/src/components/primitives/Surface'

/**
 * §4.27 audit log: a read-only cursor table over `GET /audit-log` (`api/lib/resources.ts:726`,
 * gated `audit.read`). Pages append in the server's `at` order and nothing is counted or grouped
 * here (FE-5, FE-8) — the table is a ledger of what the server wrote, not a report.
 */
function loadPage(api: ApiClient, cursor: string | null): Promise<CursorPage<AuditRow>> {
  return fetchAuditLog(api, { cursor: cursor ?? undefined }).then((page) => ({
    data: page.rows,
    next_cursor: page.nextCursor,
  }))
}

export function AuditCard({ actorNames }: { actorNames: ReadonlyMap<string, string> }): React.JSX.Element {
  const audit = useCursorList<AuditRow>(loadPage, [])

  const columns: Column<AuditRow>[] = [
    { key: 'at', header: COPY.settings.when, cell: (row) => <Bdi>{formatDateTime(row.at)}</Bdi> },
    {
      key: 'actor',
      header: COPY.settings.actor,
      cell: (row) => {
        const name = actorNames.get(row.actor_user_id)
        return name === undefined ? <Bdi className="text-xs text-ink-3">{row.actor_user_id}</Bdi> : name
      },
    },
    { key: 'action', header: COPY.settings.action, cell: (row) => auditActionLabel(row.action) },
    { key: 'collection', header: COPY.settings.record, cell: (row) => <Bdi className="text-xs text-ink-3">{row.collection}</Bdi> },
    { key: 'doc', header: COPY.settings.docId, cell: (row) => <Bdi className="text-xs text-ink-3">{row.doc_id}</Bdi> },
  ]

  return (
    <Card as="section" className="flex flex-col gap-3">
      <SectionTitle id="audit-title">{COPY.settings.audit}</SectionTitle>
      <DataTable
        caption={COPY.settings.audit}
        columns={columns}
        rows={audit.rows}
        rowKey={(row) => row.id}
        loading={audit.loading}
        error={audit.error}
        onRetry={audit.reload}
        offline={audit.offline}
        hasNext={audit.hasNext}
        loadingMore={audit.loadingMore}
        onLoadMore={audit.loadMore}
        empty={<p className="p-4 text-center text-sm text-ink-3">{COPY.settings.auditEmpty}</p>}
      />
    </Card>
  )
}
