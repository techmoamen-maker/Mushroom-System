import { useState } from 'react'
import { Link } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { cssColor, formatDateTime } from '@/src/lib/format'
import {
  ASSIGNABLE_ROLES,
  USER_COLORS,
  newUserBody,
  roleLabel,
  userPatchBody,
  type UserDraft,
  type UserFieldError,
  type UserRow,
} from '@/src/lib/adminModel'
import { deleteUser, fetchUsers, patchUser, postUser } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import { useAction } from '@/src/hooks/useWrites'
import { useSession } from '@/src/hooks/useSession'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { ConfirmDialog } from '@/src/components/primitives/ConfirmDialog'
import { DataTable, type Column } from '@/src/components/primitives/DataTable'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { ErrorState } from '@/src/components/primitives/ErrorState'
import { PinField } from '@/src/components/primitives/PinField'
import { Select } from '@/src/components/primitives/Select'
import { TextField } from '@/src/components/primitives/TextField'
import { Card, Chip, ScreenTitle, SectionTitle, Skeleton } from '@/src/components/primitives/Surface'

/**
 * `/users` — PLAN §4.26. `users` is not a sync collection (`src/lib/data/sync.ts:20`), so this
 * is a direct read of `GET /users` and the write path is `useAction`, never the outbox:
 * `enqueueWrite` would keep the new PIN in the Dexie payload at rest (FE-3 boundary, deviation
 * + Backend ask reported with F6). Offline the form says what it needs instead of faking a save.
 */

const EMPTY_DRAFT: UserDraft = { name: '', role: '', pin: '', color: USER_COLORS[0] ?? '', isActive: true }

const ACTIVE_OPTIONS = [
  { value: 'true', label: COPY.users.active },
  { value: 'false', label: COPY.users.inactive },
]

export function UsersScreen(): React.JSX.Element {
  const session = useSession()
  const users = useApiResource((api) => fetchUsers(api), [], { isEmpty: (rows) => rows.length === 0 })
  const action = useAction()

  const [showForm, setShowForm] = useState(false)
  const [draft, setDraft] = useState<UserDraft>(EMPTY_DRAFT)
  const [errors, setErrors] = useState<Partial<Record<UserFieldError, string>>>({})
  const [editing, setEditing] = useState<UserRow | null>(null)
  const [editRole, setEditRole] = useState('')
  const [deleting, setDeleting] = useState<UserRow | null>(null)

  const rows = users.data ?? []
  const names = rows.map((row) => row.name)

  const closeForm = (): void => {
    setShowForm(false)
    // The PIN never stays in memory once the form closes, and it was never written to Dexie.
    setDraft(EMPTY_DRAFT)
    setErrors({})
  }

  const submit = async (): Promise<void> => {
    const built = newUserBody(draft, names)
    const body = built.body
    setErrors(built.errors)
    if (body === null) {
      return
    }
    const created = await action.run((api) => postUser(api, body), {
      success: COPY.users.saved,
      needsConnection: COPY.users.createNeedsConnection,
    })
    if (created === null) {
      return
    }
    closeForm()
    users.reload()
  }

  const startEdit = (row: UserRow): void => {
    setEditing(row)
    setEditRole(row.role)
  }

  const submitEdit = async (): Promise<void> => {
    if (editing === null) {
      return
    }
    const body = userPatchBody({ role: editRole === '' ? undefined : (editRole as UserRow['role']) })
    if (body === null) {
      setEditing(null)
      return
    }
    const patched = await action.run((api) => patchUser(api, editing.id, body, editing.rev), {
      success: COPY.users.updated,
    })
    if (patched !== null) {
      setEditing(null)
      users.reload()
    }
  }

  const toggleActive = async (row: UserRow): Promise<void> => {
    const body = userPatchBody({ isActive: !row.is_active })
    if (body === null) {
      return
    }
    const patched = await action.run((api) => patchUser(api, row.id, body, row.rev), { success: COPY.users.updated })
    if (patched !== null) {
      users.reload()
    }
  }

  const confirmDelete = async (): Promise<void> => {
    if (deleting === null) {
      return
    }
    const removed = await action.run(
      async (api) => {
        await deleteUser(api, deleting.id, deleting.rev)
        return true
      },
      { success: COPY.users.deleted },
    )
    setDeleting(null)
    if (removed === true) {
      users.reload()
    }
  }

  const columns: Column<UserRow>[] = [
    {
      key: 'name',
      header: COPY.users.name,
      cell: (row) => (
        <span className="flex items-center gap-2">
          <span aria-hidden="true" className="size-3 shrink-0 rounded-full border border-line" style={{ backgroundColor: cssColor(row.color) }} />
          <span className="font-semibold">{row.name}</span>
          {row.id === session.user?.id ? <Chip tone="info">{COPY.users.me}</Chip> : null}
        </span>
      ),
    },
    { key: 'role', header: COPY.users.role, cell: (row) => roleLabel(row.role) },
    {
      key: 'active',
      header: COPY.users.active,
      cell: (row) => (row.is_active ? <Chip tone="success">{COPY.users.active}</Chip> : <Chip tone="warning">{COPY.users.inactive}</Chip>),
    },
    {
      key: 'lastLogin',
      header: COPY.users.lastLogin,
      cell: (row) => (row.last_login_at === null ? <span className="text-ink-3">{COPY.common.notAvailable}</span> : <Bdi>{formatDateTime(row.last_login_at)}</Bdi>),
    },
    {
      key: 'locked',
      header: COPY.users.locked,
      cell: (row) => (row.locked_until === null ? <span className="text-ink-3">{COPY.common.notAvailable}</span> : <Bdi>{formatDateTime(row.locked_until)}</Bdi>),
    },
    {
      key: 'actions',
      header: COPY.users.edit,
      cell: (row) => (
        <span className="flex flex-wrap gap-2">
          <Button variant="ghost" onClick={() => startEdit(row)}>
            {COPY.users.edit}
          </Button>
          {row.id === session.user?.id ? null : (
            <Button variant="secondary" loading={action.busy} onClick={() => void toggleActive(row)}>
              {row.is_active ? COPY.users.deactivate : COPY.users.active}
            </Button>
          )}
          {row.id === session.user?.id ? null : (
            <Button variant="danger" onClick={() => setDeleting(row)}>
              {COPY.common.delete}
            </Button>
          )}
        </span>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <ScreenTitle subtitle={COPY.users.pinNote}>{COPY.users.title}</ScreenTitle>
        <div className="flex flex-wrap gap-2">
          <Link to="/settings">
            <Button variant="secondary">{COPY.settings.audit}</Button>
          </Link>
          <Button variant="primary" aria-expanded={showForm} onClick={() => setShowForm((current) => !current)}>
            {COPY.users.add}
          </Button>
        </div>
      </div>

      {showForm ? (
        <Card as="section" className="flex flex-col gap-3">
          <SectionTitle id="user-form">{COPY.users.add}</SectionTitle>
          <p role="status" className="text-xs text-ink-3">
            {COPY.users.createNeedsConnection}
          </p>
          <TextField
            id="user-name"
            label={COPY.users.name}
            required
            value={draft.name}
            error={errors.name ?? null}
            onValueChange={(value) => setDraft((current) => ({ ...current, name: value }))}
          />
          <Select
            id="user-role"
            label={COPY.users.role}
            required
            value={draft.role}
            options={ASSIGNABLE_ROLES.map((role) => ({ value: role, label: roleLabel(role) }))}
            placeholder={COPY.users.errRole}
            error={errors.role ?? null}
            onChange={(value) => setDraft((current) => ({ ...current, role: value as UserDraft['role'] }))}
          />
          <PinField
            id="user-pin"
            label={COPY.users.pin}
            value={draft.pin}
            error={errors.pin ?? null}
            onValueChange={(value) => setDraft((current) => ({ ...current, pin: value }))}
          />
          <div className="flex flex-col gap-1">
            <span className="text-sm font-semibold text-ink">{COPY.users.color}</span>
            <div role="group" aria-label={COPY.users.color} className="flex flex-wrap gap-2">
              {USER_COLORS.map((color, index) => (
                <button
                  key={color}
                  type="button"
                  aria-label={`${COPY.users.color} ${index + 1}`}
                  aria-pressed={draft.color === color}
                  onClick={() => setDraft((current) => ({ ...current, color }))}
                  className={`size-[var(--size-touch)] rounded-[var(--radius-field)] border-2 ${
                    draft.color === color ? 'border-brand-600' : 'border-line'
                  }`}
                  style={{ backgroundColor: cssColor(color) }}
                />
              ))}
            </div>
            {errors.color === undefined ? null : (
              <p role="alert" className="text-xs font-semibold text-danger-strong">
                {errors.color}
              </p>
            )}
          </div>
          <Select
            id="user-active"
            label={COPY.users.active}
            value={draft.isActive ? 'true' : 'false'}
            options={ACTIVE_OPTIONS}
            onChange={(value) => setDraft((current) => ({ ...current, isActive: value === 'true' }))}
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" block loading={action.busy} onClick={() => void submit()}>
              {COPY.common.save}
            </Button>
            <Button variant="secondary" disabled={action.busy} onClick={closeForm}>
              {COPY.common.cancel}
            </Button>
          </div>
        </Card>
      ) : null}

      {editing === null ? null : (
        <Card as="section" className="flex flex-col gap-3">
          <SectionTitle id="user-edit">{`${COPY.users.edit} — ${editing.name}`}</SectionTitle>
          <Select
            id="edit-role"
            label={COPY.users.role}
            value={editRole}
            options={ASSIGNABLE_ROLES.map((role) => ({ value: role, label: roleLabel(role) }))}
            onChange={setEditRole}
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" loading={action.busy} onClick={() => void submitEdit()}>
              {COPY.common.save}
            </Button>
            <Button variant="secondary" disabled={action.busy} onClick={() => setEditing(null)}>
              {COPY.common.cancel}
            </Button>
          </div>
        </Card>
      )}

      {users.status === 'loading' ? (
        <div className="flex flex-col gap-2" role="status" aria-label={COPY.common.loading}>
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-16 w-full" />
          ))}
        </div>
      ) : users.status === 'error' || users.status === 'offline' ? (
        <div role="status" aria-live="polite">
          <ErrorState error={users.error} onRetry={users.reload} />
        </div>
      ) : (
        <DataTable
          caption={COPY.users.title}
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          onRetry={users.reload}
          empty={<EmptyState title={COPY.users.empty} />}
        />
      )}

      <ConfirmDialog
        open={deleting !== null}
        title={COPY.users.deleteConfirm}
        body={deleting === null ? null : `${deleting.name} — ${COPY.users.deleteHelp}`}
        confirmLabel={COPY.common.delete}
        destructive
        busy={action.busy}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      />
    </div>
  )
}
