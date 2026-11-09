import { useEffect, useState } from 'react'
import { COPY } from '@/src/lib/i18n'

/**
 * In-app "new version available" prompt. main.tsx dispatches `mushroom:app-update`
 * when a freshly installed service worker claims the tab; tapping the button reloads
 * into the new build. It never reloads on its own — an interrupted data entry is
 * worse than one extra tap. The dark panel reads well in both themes.
 */
const APP_UPDATE_EVENT = 'mushroom:app-update'

export function AppUpdatePrompt(): React.JSX.Element | null {
  const [available, setAvailable] = useState(false)

  useEffect(() => {
    const onUpdate = (): void => setAvailable(true)
    window.addEventListener(APP_UPDATE_EVENT, onUpdate)
    return () => window.removeEventListener(APP_UPDATE_EVENT, onUpdate)
  }, [])

  if (!available) {
    return null
  }

  return (
    <div
      role="status"
      className="fixed inset-x-3 top-3 z-50 flex items-center justify-between gap-3 rounded-2xl bg-surface-2 border border-gold-500/40 px-4 py-2 text-sm text-ink shadow-lg backdrop-blur"
    >
      <span className="leading-snug">{COPY.app.updateAvailable}</span>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="min-h-12 shrink-0 rounded-xl bg-gold-500 px-4 font-bold text-brand-900 transition active:scale-95"
      >
        {COPY.app.reloadNow}
      </button>
    </div>
  )
}
