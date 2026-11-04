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
    navigator.serviceWorker.register('/sw.js').catch((error: unknown) => {
      console.warn('service worker registration failed', error)
    })
  })
}
