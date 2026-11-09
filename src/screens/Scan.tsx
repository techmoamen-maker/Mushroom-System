import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { deepLinkPath, classifyScan, recentCodes, rememberCode } from '@/src/lib/qrModel'
import { getRuntime } from '@/src/hooks/runtime'
import { Bdi } from '@/src/components/Bdi'
import { QRScanner } from '@/src/components/primitives/QRScanner'
import { Card, ScreenTitle } from '@/src/components/primitives/Surface'

/**
 * The scan entry (PLAN §6.2). A scanned or typed code is only ever *classified* here:
 * the route it produces resolves against the server in `QrRoutes`, so a stale sticker,
 * a deleted cycle and a misread camera all land in the one honest state instead of a
 * client-side guess. The recent-code chips are the glove-friendly path — the last five
 * codes this device opened, newest first, kept in Dexie.
 */
const RECENT_LIMIT_SHOWN = 5

export function ScanScreen(): React.JSX.Element {
  const runtime = getRuntime()
  const navigate = useNavigate()
  const [recent, setRecent] = useState<string[]>([])
  const [rejected, setRejected] = useState<string | null>(null)

  useEffect(() => {
    void recentCodes(runtime.db)
      .then(setRecent)
      .catch(() => {
        // The chip list is a convenience; the typed field below always works.
      })
  }, [runtime])

  const openCode = async (raw: string): Promise<void> => {
    const target = classifyScan(raw)
    if (target === null) {
      setRejected(raw)
      return
    }
    setRejected(null)
    try {
      await rememberCode(runtime.db, target)
      setRecent((current) => [
        target.kind === 'chamber' ? target.code : target.batchId,
        ...current.filter((item) => item !== (target.kind === 'chamber' ? target.code : target.batchId)),
      ].slice(0, RECENT_LIMIT_SHOWN))
    } catch {
      // Remembering is optional; opening the code the farmer just scanned is not.
    }
    navigate(deepLinkPath(target))
  }

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={COPY.qr.scan}>{COPY.nav.scan}</ScreenTitle>

      <Card as="section" className="flex flex-col gap-3">
        <QRScanner onCode={(code) => void openCode(code)} />

        <div aria-live="polite">
          {rejected === null ? null : (
            <p role="alert" className="rounded-[var(--radius-field)] bg-danger-soft px-3 py-2 text-sm font-semibold text-danger-strong">
              {COPY.qr.badCode} — <Bdi>{rejected}</Bdi>
            </p>
          )}
        </div>

        {recent.length === 0 ? null : (
          <div className="flex flex-col gap-2">
            <span id="qr-recent-label" className="text-sm font-semibold text-ink">
              {COPY.qr.recent}
            </span>
            <div role="group" aria-labelledby="qr-recent-label" className="flex flex-wrap gap-2">
              {recent.map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => void openCode(code)}
                  className="min-h-[var(--size-touch)] rounded-[var(--radius-chip)] bg-brand-50 px-3 text-sm font-semibold text-brand-900"
                >
                  <Bdi>{code}</Bdi>
                </button>
              ))}
            </div>
          </div>
        )}
      </Card>
    </div>
  )
}
