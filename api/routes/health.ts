import { Router } from 'express'
import type { ServerContext } from '../lib/context'
import { APP_VERSION } from '../lib/env'
import { asyncRoute } from '../lib/http'
import { sendData } from '../lib/errors'

export function healthRoute(ctx: ServerContext): Router {
  const router = Router()
  router.get(
    '/health',
    asyncRoute(async (_req, res) => {
      const settings = await ctx.repo.get('settings', 'app')
      sendData(res, {
        ok: true,
        version: APP_VERSION,
        time: ctx.now().toISOString(),
        write_mode: (settings?.['write_mode'] as string | undefined) ?? 'api',
      })
    }),
  )
  return router
}
