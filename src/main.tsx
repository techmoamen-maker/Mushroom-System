import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@/src/styles/theme.css'
import { App } from '@/src/App'

const container = document.getElementById('root')
if (container === null) {
  throw new Error('Mushroom System: #root container not found in index.html')
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

/**
 * The offline app shell. Production builds only: in dev the module graph is served from Vite's own
 * in-memory pipeline, and a service worker holding on to those URLs would hot-reload against a stale copy.
 */
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then((registration) => {
        // Re-check for a newly deployed build whenever the tab becomes visible
        // again: an app-switched tablet should pick up the update on its own.
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') void registration.update()
        })
      })
      .catch((error: unknown) => {
        console.warn('service worker registration failed', error)
      })

    // A fresh worker installs with skipWaiting, so it claims the tab mid-session.
    // A page that loaded without a controller is seeing its own first install;
    // ignore that one claim. A page that loaded under an older worker must treat
    // any claim as a new build and offer the update (AppUpdatePrompt listens).
    let ownInstallPending = navigator.serviceWorker.controller === null
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (ownInstallPending) {
        ownInstallPending = false
        return
      }
      window.dispatchEvent(new CustomEvent('mushroom:app-update'))
    })
  })
}
