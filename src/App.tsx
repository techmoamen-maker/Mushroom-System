import { lazy, Suspense, useEffect, type ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { getRuntime } from '@/src/hooks/runtime'
import { SessionProvider, useSession } from '@/src/hooks/useSession'
const Shell = lazy(() => import('@/src/components/Shell').then((m) => ({ default: m.Shell })))
import { AppUpdatePrompt } from '@/src/components/AppUpdatePrompt'
import { RequirePermission } from '@/src/components/primitives/RoleGate'
import { Skeleton } from '@/src/components/primitives/Surface'

/**
 * Router shell (PLAN §2.5, FE-10). Every route is lazily imported, so the first
 * paint carries only the lock screen; `/lock` renders no chrome, and any protected
 * URL without a token redirects there with the original path in router state so a
 * QR deep link survives the PIN.
 */
const LockScreen = lazy(() => import('@/src/screens/Lock').then((m) => ({ default: m.LockScreen })))
const DashboardScreen = lazy(() => import('@/src/screens/Dashboard').then((m) => ({ default: m.DashboardScreen })))
const OutboxFailedScreen = lazy(() =>
  import('@/src/screens/OutboxFailed').then((m) => ({ default: m.OutboxFailedScreen })),
)
const ChambersScreen = lazy(() => import('@/src/screens/Chambers').then((m) => ({ default: m.ChambersScreen })))
const ChamberProfileScreen = lazy(() =>
  import('@/src/screens/ChamberProfile').then((m) => ({ default: m.ChamberProfileScreen })),
)
const EnvironmentScreen = lazy(() =>
  import('@/src/screens/Environment').then((m) => ({ default: m.EnvironmentScreen })),
)
const CyclesScreen = lazy(() => import('@/src/screens/Cycles').then((m) => ({ default: m.CyclesScreen })))
const CycleNewScreen = lazy(() => import('@/src/screens/CycleNew').then((m) => ({ default: m.CycleNewScreen })))
const CycleProfileScreen = lazy(() =>
  import('@/src/screens/CycleProfile').then((m) => ({ default: m.CycleProfileScreen })),
)
const CycleMigrateScreen = lazy(() =>
  import('@/src/screens/CycleMigrate').then((m) => ({ default: m.CycleMigrateScreen })),
)
const HarvestScreen = lazy(() => import('@/src/screens/Harvest').then((m) => ({ default: m.HarvestScreen })))
const HarvestHistoryScreen = lazy(() =>
  import('@/src/screens/HarvestHistory').then((m) => ({ default: m.HarvestHistoryScreen })),
)
const InventoryScreen = lazy(() => import('@/src/screens/Inventory').then((m) => ({ default: m.InventoryScreen })))
const InventoryIssueScreen = lazy(() =>
  import('@/src/screens/InventoryIssue').then((m) => ({ default: m.InventoryIssueScreen })),
)
const InventoryReceiveScreen = lazy(() =>
  import('@/src/screens/InventoryReceive').then((m) => ({ default: m.InventoryReceiveScreen })),
)
const ItemProfileScreen = lazy(() =>
  import('@/src/screens/ItemProfile').then((m) => ({ default: m.ItemProfileScreen })),
)
const SalesScreen = lazy(() => import('@/src/screens/Sales').then((m) => ({ default: m.SalesScreen })))
const InvoiceNewScreen = lazy(() =>
  import('@/src/screens/InvoiceNew').then((m) => ({ default: m.InvoiceNewScreen })),
)
const InvoiceDetailScreen = lazy(() =>
  import('@/src/screens/InvoiceDetail').then((m) => ({ default: m.InvoiceDetailScreen })),
)
const CustomersScreen = lazy(() => import('@/src/screens/Customers').then((m) => ({ default: m.CustomersScreen })))
const GreenhousesScreen = lazy(() => import('@/src/screens/Greenhouses').then((m) => ({ default: m.GreenhousesScreen })))
const ExpensesScreen = lazy(() => import('@/src/screens/Expenses').then((m) => ({ default: m.ExpensesScreen })))
const ReportsScreen = lazy(() => import('@/src/screens/Reports').then((m) => ({ default: m.ReportsScreen })))
const ReportPlScreen = lazy(() => import('@/src/screens/ReportPl').then((m) => ({ default: m.ReportPlScreen })))
const ReportPerformanceScreen = lazy(() =>
  import('@/src/screens/ReportPerformance').then((m) => ({ default: m.ReportPerformanceScreen })),
)
const ReportChambersScreen = lazy(() =>
  import('@/src/screens/ReportChambers').then((m) => ({ default: m.ReportChambersScreen })),
)
const ReportWasteScreen = lazy(() => import('@/src/screens/ReportWaste').then((m) => ({ default: m.ReportWasteScreen })))
const UsersScreen = lazy(() => import('@/src/screens/Users').then((m) => ({ default: m.UsersScreen })))
const SettingsScreen = lazy(() => import('@/src/screens/Settings').then((m) => ({ default: m.SettingsScreen })))
const ChangePinScreen = lazy(() => import('@/src/screens/ChangePin').then((m) => ({ default: m.ChangePinScreen })))
const AiDiagnoseScreen = lazy(() => import('@/src/screens/AiDiagnose').then((m) => ({ default: m.AiDiagnoseScreen })))
const ScanScreen = lazy(() => import('@/src/screens/Scan').then((m) => ({ default: m.ScanScreen })))
// One chunk for both sticker shells: they are the same promise about a code.
const ChamberDeepLinkScreen = lazy(() =>
  import('@/src/screens/QrRoutes').then((m) => ({ default: m.ChamberDeepLinkScreen })),
)
const CycleDeepLinkScreen = lazy(() =>
  import('@/src/screens/QrRoutes').then((m) => ({ default: m.CycleDeepLinkScreen })),
)
const NotFoundScreen = lazy(() => import('@/src/screens/NotFound').then((m) => ({ default: m.NotFoundScreen })))

function PageFallback(): React.JSX.Element {
  return (
    <div className="flex flex-col gap-3 p-4" role="status" aria-label={COPY.common.loading}>
      <Skeleton className="h-8 w-40" />
      <Skeleton className="h-28 w-full" />
      <Skeleton className="h-28 w-full" />
    </div>
  )
}

/** No token, no app: the memory-only token means a reload always lands on `/lock`. */
function Protected({ children }: { children: ReactNode }): React.JSX.Element {
  const session = useSession()
  const location = useLocation()
  const navigate = useNavigate()
  if (session.status === 'locked') {
    return <Navigate to="/lock" replace state={{ from: `${location.pathname}${location.search}` }} />
  }
  const user = session.user
  if (user !== null && user.mustChangePin && location.pathname !== '/change-pin') {
    navigate('/change-pin', { replace: true })
    return <></>
  }
  return <>{children}</>
}

/** Every route is permission-guarded first, then code-split: the chunk loads only for a user who may see it. */
function Guarded({ permission, children }: { permission: string | readonly string[]; children: ReactNode }): React.JSX.Element {
  return (
    <RequirePermission permission={permission}>
      <Suspense fallback={<PageFallback />}>{children}</Suspense>
    </RequirePermission>
  )
}

function RuntimeLifecycle(): null {
  const runtime = getRuntime()
  useEffect(() => runtime.start(), [runtime])
  return null
}

export function App(): React.JSX.Element {
  return (
    <SessionProvider>
      <BrowserRouter>
        <RuntimeLifecycle />
        <AppUpdatePrompt />
        <Routes>
          <Route
            path="/lock"
            element={
              <Suspense fallback={<PageFallback />}>
                <LockScreen />
              </Suspense>
            }
          />
          <Route
            element={
              <Protected>
                <Suspense fallback={<PageFallback />}>
                  <Shell />
                </Suspense>
              </Protected>
            }
          >
            <Route
              index
              element={
                <Guarded permission="reports.read">
                  <DashboardScreen />
                </Guarded>
              }
            />
            <Route
              path="/chambers"
              element={
                <Guarded permission="cycles.read">
                  <ChambersScreen />
                </Guarded>
              }
            />
            <Route
              path="/chambers/:code"
              element={
                <Guarded permission="cycles.read">
                  <ChamberProfileScreen />
                </Guarded>
              }
            />
            <Route
              path="/environment"
              element={
                <Guarded permission="telemetry.read">
                  <EnvironmentScreen />
                </Guarded>
              }
            />
            <Route
              path="/cycles"
              element={
                <Guarded permission="cycles.read">
                  <CyclesScreen />
                </Guarded>
              }
            />
            <Route
              path="/cycles/new"
              element={
                <Guarded permission="cycles.create">
                  <CycleNewScreen />
                </Guarded>
              }
            />
            <Route
              path="/cycles/:id"
              element={
                <Guarded permission="cycles.read">
                  <CycleProfileScreen />
                </Guarded>
              }
            />
            <Route
              path="/cycles/:id/migrate"
              element={
                <Guarded permission="cycles.update">
                  <CycleMigrateScreen />
                </Guarded>
              }
            />
            <Route
              path="/harvest"
              element={
                <Guarded permission="production.create">
                  <HarvestScreen />
                </Guarded>
              }
            />
            <Route
              path="/harvest/history"
              element={
                <Guarded permission="production.read">
                  <HarvestHistoryScreen />
                </Guarded>
              }
            />
            <Route
              path="/inventory"
              element={
                <Guarded permission="inventory.read">
                  <InventoryScreen />
                </Guarded>
              }
            />
            <Route
              path="/inventory/issue"
              element={
                <Guarded permission="inventory.issue">
                  <InventoryIssueScreen />
                </Guarded>
              }
            />
            <Route
              path="/inventory/receive"
              element={
                <Guarded permission="inventory.receive">
                  <InventoryReceiveScreen />
                </Guarded>
              }
            />
            <Route
              path="/inventory/item/:id"
              element={
                <Guarded permission="inventory.read">
                  <ItemProfileScreen />
                </Guarded>
              }
            />
            <Route
              path="/sales"
              element={
                <Guarded permission={['sales.read', 'sales.create']}>
                  <SalesScreen />
                </Guarded>
              }
            />
            <Route
              path="/sales/new"
              element={
                <Guarded permission="sales.create">
                  <InvoiceNewScreen />
                </Guarded>
              }
            />
            <Route
              path="/sales/customers"
              element={
                <Guarded permission={['masterdata.read', 'masterdata.write']}>
                  <CustomersScreen />
                </Guarded>
              }
            />
            <Route
              path="/greenhouses"
              element={
                <Guarded permission={['masterdata.read', 'masterdata.write']}>
                  <GreenhousesScreen />
                </Guarded>
              }
            />
            <Route
              path="/sales/invoices/:id"
              element={
                <Guarded permission={['sales.read', 'sales.create']}>
                  <InvoiceDetailScreen />
                </Guarded>
              }
            />
            <Route
              path="/expenses"
              element={
                <Guarded permission={['expenses.read', 'expenses.create']}>
                  <ExpensesScreen />
                </Guarded>
              }
            />
            <Route
              path="/reports"
              element={
                <Guarded permission={['reports.read', 'reports.financial']}>
                  <ReportsScreen />
                </Guarded>
              }
            />
            <Route
              path="/reports/pl/:cycleId"
              element={
                <Guarded permission="reports.financial">
                  <ReportPlScreen />
                </Guarded>
              }
            />
            <Route
              path="/reports/performance/:cycleId"
              element={
                <Guarded permission="reports.read">
                  <ReportPerformanceScreen />
                </Guarded>
              }
            />
            <Route
              path="/reports/chambers"
              element={
                <Guarded permission="reports.read">
                  <ReportChambersScreen />
                </Guarded>
              }
            />
            <Route
              path="/reports/waste"
              element={
                <Guarded permission="reports.read">
                  <ReportWasteScreen />
                </Guarded>
              }
            />
            <Route
              path="/users"
              element={
                <Guarded permission="users.manage">
                  <UsersScreen />
                </Guarded>
              }
            />
            <Route
              path="/change-pin"
              element={
                <Suspense fallback={<PageFallback />}>
                  <ChangePinScreen />
                </Suspense>
              }
            />
            <Route
              path="/settings"
              element={
                <Guarded permission="users.manage">
                  <SettingsScreen />
                </Guarded>
              }
            />
            <Route
              path="/ai/diagnose"
              element={
                <Guarded permission="ai.diagnose">
                  <AiDiagnoseScreen />
                </Guarded>
              }
            />
            <Route
              path="/scan"
              element={
                <Guarded permission="cycles.read">
                  <ScanScreen />
                </Guarded>
              }
            />
            {/* Sticker URLs (§4.28): guarded by the permission the destination screen needs. */}
            <Route
              path="/r/c/:code"
              element={
                <Guarded permission="cycles.read">
                  <ChamberDeepLinkScreen />
                </Guarded>
              }
            />
            <Route
              path="/r/b/:batchId"
              element={
                <Guarded permission="production.create">
                  <CycleDeepLinkScreen />
                </Guarded>
              }
            />
            <Route
              path="/outbox-failed"
              element={
                <Suspense fallback={<PageFallback />}>
                  <OutboxFailedScreen />
                </Suspense>
              }
            />
            <Route
              path="*"
              element={
                <Suspense fallback={<PageFallback />}>
                  <NotFoundScreen />
                </Suspense>
              }
            />
          </Route>
        </Routes>
      </BrowserRouter>
    </SessionProvider>
  )
}
