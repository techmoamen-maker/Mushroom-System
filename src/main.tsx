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
