/// <reference types="vite/client" />

/**
 * The only build-time variable the browser bundle reads. `src/hooks/runtime.ts` turns it into the API
 * base URL: set it to a Convex deployment's HTTP address (`https://<slug>.convex.site`) and the app talks
 * to Convex; leave it unset and requests stay on the relative `/api`, which `vite.config.ts` proxies to
 * the Express server on this machine.
 */
interface ImportMetaEnv {
  readonly VITE_CONVEX_SITE_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
