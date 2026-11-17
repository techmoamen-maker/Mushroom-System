import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { Activity, AlertTriangle, BarChart3, Boxes, Home, LogOut, MoreHorizontal, ReceiptText, Recycle, ScanLine, Scissors, Settings, Stethoscope, UserRound, Wallet, Warehouse, X } from 'lucide-react'
import { COPY } from '@/src/lib/i18n'
import { ALERTS_POLL_MS } from '@/src/lib/alerts'
import { fetchEnvAlerts, type SessionUser } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import type { SessionValue } from '@/src/hooks/useSession'
import { useSession } from '@/src/hooks/useSession'
import { Bdi } from '@/src/components/Bdi'
import { Button, IconButton } from '@/src/components/primitives/Button'
import { SyncBadge } from '@/src/components/primitives/SyncBadge'
import { ToastHost } from '@/src/components/primitives/Toast'

/**
 * PLAN §1.2. Phone: 5-slot bottom bar (< `md`). Tablet/desktop: right-side
 * sidebar (`dir=rtl` puts inline-start on the right), content capped by
 * `--size-content`.
 *
 * Every entry declares the permission strings it needs; an empty list means "any
 * signed-in user". A tab appears only once its screen exists — a link to a route
 * nobody built yet is a broken promise — so later phases append to PRIMARY/MORE
 * in the same commit that lands the screen (F1: home + failed writes; F2 adds
 * chambers + cycles; F4 adds harvest + inventory; F5 puts sales on the bar and
 * expenses in the sheet; F6 moves sales to the sheet so reports can take its bar
 * slot, and adds the two owner entries (users, settings) to the sheet; F7 adds the
 * sticker surfaces (scan, diagnose) at the head of the sheet — the code a farmer
 * holds in their hand outranks the paperwork below it).
 */
interface NavEntry {
  to: string
  label: string
  icon: ReactNode
  permissions: readonly string[]
  end?: boolean
  /** §6.4: the entry that owns the deviation feed may carry the tab dot. */
  deviations?: boolean
}

function isAllowed(entry: NavEntry, session: SessionValue): boolean {
  return entry.permissions.length === 0 || session.canAny(entry.permissions)
}

const PRIMARY: NavEntry[] = [
  { to: '/', label: COPY.nav.home, icon: <Home size={20} aria-hidden="true" />, permissions: ['reports.read'], end: true },
  {
    to: '/chambers',
    label: COPY.nav.chambers,
    icon: <Warehouse size={20} aria-hidden="true" />,
    permissions: ['cycles.read'],
    deviations: true,
  },
  {
    to: '/harvest',
    label: COPY.nav.harvest,
    icon: <Scissors size={20} aria-hidden="true" />,
    permissions: ['production.create', 'production.read'],
  },
  {
    to: '/reports',
    label: COPY.nav.reports,
    icon: <BarChart3 size={20} aria-hidden="true" />,
    permissions: ['reports.read', 'reports.financial'],
  },
]

const MORE_GROUPS: Array<{ label: string; entries: NavEntry[] }> = [
  {
    label: COPY.nav.groupOps,
    entries: [
      {
        to: '/environment',
        label: COPY.nav.environment,
        icon: <Activity size={18} aria-hidden="true" />,
        permissions: ['telemetry.read'],
      },
      {
        to: '/scan',
        label: COPY.nav.scan,
        icon: <ScanLine size={18} aria-hidden="true" />,
        permissions: ['cycles.read'],
      },
      {
        to: '/sales',
        label: COPY.nav.sales,
        icon: <ReceiptText size={18} aria-hidden="true" />,
        permissions: ['sales.read', 'sales.create'],
      },
      {
        to: '/cycles',
        label: COPY.nav.cycles,
        icon: <Recycle size={18} aria-hidden="true" />,
        permissions: ['cycles.read'],
      },
      {
        to: '/inventory',
        label: COPY.nav.inventory,
        icon: <Boxes size={18} aria-hidden="true" />,
        permissions: ['inventory.read'],
      },
      {
        to: '/expenses',
        label: COPY.nav.expenses,
        icon: <Wallet size={18} aria-hidden="true" />,
        permissions: ['expenses.read', 'expenses.create'],
      },
    ],
  },
  {
    label: COPY.nav.groupAdmin,
    entries: [
      {
        to: '/greenhouses',
        label: COPY.nav.greenhousesManage,
        icon: <Warehouse size={18} aria-hidden="true" />,
        permissions: ['masterdata.write'],
      },
      {
        to: '/users',
        label: COPY.nav.users,
        icon: <UserRound size={18} aria-hidden="true" />,
        permissions: ['users.manage'],
      },
      {
        to: '/settings',
        label: COPY.nav.settings,
        icon: <Settings size={18} aria-hidden="true" />,
        permissions: ['users.manage'],
      },
      {
        to: '/outbox-failed',
        label: COPY.nav.failedWrites,
        icon: <AlertTriangle size={18} aria-hidden="true" />,
        permissions: [],
      },
    ],
  },
  {
    label: COPY.nav.groupTools,
    entries: [
      {
        to: '/ai/diagnose',
        label: COPY.nav.ai,
        icon: <Stethoscope size={18} aria-hidden="true" />,
        permissions: ['ai.diagnose'],
      },
    ],
  },
]

const TAB_BASE = 'flex min-h-[var(--size-bar)] flex-1 flex-col items-center justify-center gap-1 text-xs font-semibold'
const ROW_BASE = 'flex min-h-[var(--size-touch)] w-full items-center gap-3 rounded-[var(--radius-field)] px-3 text-sm font-semibold'

/**
 * §6.4 tab dot. It is decoration in the WCAG sense — the same fact is written out in
 * the dashboard feed and in the chamber banner — so it stays `aria-hidden` and never
 * rewrites the tab's accessible name.
 */
function AlertDot({ className }: { className: string }): React.JSX.Element {
  return <span data-alert-dot="true" aria-hidden="true" className={`size-2 shrink-0 rounded-full bg-warning ${className}`} />
}

function tabClasses(isActive: boolean): string {
  return `${TAB_BASE} ${isActive ? 'text-gold-400' : 'text-ink-3'}`
}

function LogoutButton({ className }: { className: string }): React.JSX.Element {
  const session = useSession()
  const navigate = useNavigate()
  return (
    <button
      type="button"
      onClick={() => {
        void session.logout().then(() => navigate('/lock', { replace: true }))
      }}
      className={className}
    >
      <LogOut size={18} aria-hidden="true" />
      {COPY.nav.logout}
    </button>
  )
}

/** More sheet (§1.2): the phone overflow, permission-filtered like every tab. */
function MoreSheet({ onClose }: { onClose: () => void }): React.JSX.Element {
  const session = useSession()
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    panelRef.current?.focus()
    return () => {
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  const visibleGroups = MORE_GROUPS.map((group) => ({
    label: group.label,
    entries: group.entries.filter((entry) => isAllowed(entry, session)),
  })).filter((group) => group.entries.length > 0)

  return (
    <div dir="rtl" lang="ar" className="fixed inset-0 z-50 flex items-end bg-ink/40" onClick={onClose}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={COPY.nav.moreLabel}
        tabIndex={-1}
        className="animate-sheet-in w-full rounded-t-[var(--radius-card)] border-t border-line bg-surface-2 p-4 pb-24 shadow-[var(--shadow-modal)] sm:max-w-md"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-base font-semibold text-ink">{COPY.nav.more}</h2>
          <IconButton label={COPY.common.close} icon={<X size={18} aria-hidden="true" />} onClick={onClose} />
        </div>
        <div className="flex flex-col gap-2">
          {visibleGroups.map((group) => (
            <section key={group.label} className="flex flex-col gap-1">
              <p className="ps-3 text-xs font-semibold text-ink-3">{group.label}</p>
              <ul className="flex flex-col gap-1">
                {group.entries.map((entry) => (
                  <li key={entry.to}>
                    <NavLink
                      to={entry.to}
                      onClick={onClose}
                      className={({ isActive }) => `${ROW_BASE} ${isActive ? 'bg-brand-50 text-brand-900' : 'text-ink'}`}
                    >
                      {entry.icon}
                      {entry.label}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <LogoutButton className={`${ROW_BASE} mt-3 text-ink-2 hover:bg-danger-soft`} />
      </div>
    </div>
  )
}

function NavRow({ entry, dot = false }: { entry: NavEntry; dot?: boolean }): React.JSX.Element | null {
  const session = useSession()
  if (!isAllowed(entry, session)) {
    return null
  }
  return (
    <NavLink
      to={entry.to}
      end={entry.end}
      className={({ isActive }) => `${ROW_BASE} ${isActive ? 'bg-brand-100 text-brand-900' : 'text-ink-2 hover:bg-ink/10'}`}
    >
      {entry.icon}
      {entry.label}
      {dot ? <AlertDot className="ms-auto" /> : null}
    </NavLink>
  )
}

function PinChangePrompt({ user }: { user: SessionUser }): React.JSX.Element | null {
  const navigate = useNavigate()
  const [dismissed, setDismissed] = useState(
    () => sessionStorage.getItem(`pin-prompt-dismissed:${user.id}`) === '1',
  )
  if (user.pinChanged || dismissed) {
    return null
  }
  const dismiss = (): void => {
    // Non-blocking by product decision: a dismissal lasts for this signed-in session,
    // keyed by user so the next person on the phone still sees their own prompt.
    sessionStorage.setItem(`pin-prompt-dismissed:${user.id}`, '1')
    setDismissed(true)
  }
  return (
    <div
      role="status"
      className="mb-4 flex flex-col gap-3 rounded-[var(--radius-card)] border border-warning bg-warning-soft p-3 sm:flex-row sm:items-center"
    >
      <div className="flex-1">
        <p className="text-sm font-semibold text-ink">{COPY.pinPrompt.title}</p>
        <p className="text-xs text-ink-2">{COPY.pinPrompt.body}</p>
      </div>
      <div className="flex gap-2">
        <Button variant="primary" onClick={() => navigate('/change-pin')}>
          {COPY.pinPrompt.action}
        </Button>
        <Button variant="ghost" onClick={dismiss}>
          {COPY.pinPrompt.later}
        </Button>
      </div>
    </div>
  )
}

export function Shell(): React.JSX.Element {
  const [sheetOpen, setSheetOpen] = useState(false)
  const session = useSession()
  // §6.4: the bar carries a deviation dot, so a chamber that is off shows from any
  // screen. `alerts.read` is every v1 role's permission, so this read never refuses.
  const deviations = useApiResource(fetchEnvAlerts, [], {
    isEmpty: (rows) => rows.length === 0,
    pollMs: ALERTS_POLL_MS,
  })
  const hasDeviation = deviations.data !== null && deviations.data.length > 0
  const dotFor = (entry: NavEntry): boolean => entry.deviations === true && hasDeviation

  return (
    <div dir="rtl" lang="ar" className="min-h-screen bg-surface">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:start-2 focus:z-[70] focus:rounded-[var(--radius-field)] focus:bg-surface-2 focus:px-3 focus:py-2 focus:text-sm focus:font-semibold"
      >
        {COPY.common.skipToContent}
      </a>

      <div className="md:flex">
        {/* Sidebar — RTL puts the first flex child on the right (PLAN §1.2). */}
        <aside
          aria-label={COPY.nav.barLabel}
          className="hidden w-72 shrink-0 flex-col gap-1 border-e border-line bg-surface-2 p-4 md:flex"
        >
          <div className="mb-4 flex items-center gap-2">
            <img src="/mushroom-badge-64.png" alt={COPY.app.name} width={32} height={32} className="size-8" />
            <Bdi className="text-sm font-semibold text-gold-400">{COPY.app.name}</Bdi>
          </div>
          {PRIMARY.map((entry) => (
            <NavRow key={entry.to} entry={entry} dot={dotFor(entry)} />
          ))}
          {MORE_GROUPS.map((group) => {
            const visibleEntries = group.entries.filter((entry) => isAllowed(entry, session))
            if (visibleEntries.length === 0) {
              return null
            }
            return (
              <div key={group.label} className="mt-2 flex flex-col gap-1">
                <p className="ps-3 text-xs font-semibold text-ink-3">{group.label}</p>
                {visibleEntries.map((entry) => (
                  <NavRow key={entry.to} entry={entry} dot={dotFor(entry)} />
                ))}
              </div>
            )
          })}
          <LogoutButton className={`${ROW_BASE} mt-4 text-ink-2 hover:bg-danger-soft`} />
        </aside>

        <main id="main-content" className="min-w-0 flex-1 px-4 pb-28 pt-4 md:pb-10">
          <div className="mx-auto w-full max-w-[var(--size-content)]">
            {session.user === null ? null : <PinChangePrompt user={session.user} />}
            <Outlet />
          </div>
        </main>
      </div>

      {/* Phone tab bar — More opens the permission-filtered sheet. */}
      <nav
        aria-label={COPY.nav.barLabel}
        className="fixed inset-x-0 bottom-0 z-40 flex h-[calc(var(--size-bar)+var(--safe-inset-bottom))] pb-[var(--safe-inset-bottom)] border-t border-line bg-surface-2 md:hidden"
      >
        {PRIMARY.filter((entry) => isAllowed(entry, session)).map((entry) => (
          <NavLink key={entry.to} to={entry.to} end={entry.end} className={({ isActive }) => tabClasses(isActive)}>
            <span className="relative inline-flex">
              {entry.icon}
              {dotFor(entry) ? <AlertDot className="absolute -end-1 -top-1" /> : null}
            </span>
            {entry.label}
          </NavLink>
        ))}
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          className={tabClasses(sheetOpen)}
        >
          <MoreHorizontal size={20} aria-hidden="true" />
          {COPY.nav.more}
        </button>
      </nav>

      {sheetOpen ? <MoreSheet onClose={() => setSheetOpen(false)} /> : null}
      <SyncBadge />
      <ToastHost />
    </div>
  )
}
