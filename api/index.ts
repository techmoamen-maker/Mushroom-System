import express from 'express'
import { pathToFileURL } from 'node:url'
import { ApiError, sendError } from './lib/errors'
import { env } from './lib/env'
import { logger } from './lib/logger'
import {
  bodyCap,
  errorHandler,
  jsonFine,
  noStore,
  notFoundHandler,
  requestContext,
  requestLogger,
} from './lib/http'
import { healthRoute } from './routes/health'
import { createServerContext, type ServerContext } from './lib/context'
import { authRoute } from './routes/auth'
import { masterDataRoute } from './routes/master-data'
import { productionRoute } from './routes/production'
import { cyclesRoute } from './routes/cycles'
import { inventoryRoute } from './routes/inventory'
import { salesRoute } from './routes/sales'
import { financeRoute } from './routes/finance'
import { adminRoute } from './routes/admin'
import { apiAuthGate } from './lib/gate'
import { syncRoute } from './routes/sync'
import { telemetryRoute } from './routes/telemetry'
import { reportsRoute } from './routes/reports'

export function createApp(ctx: ServerContext = createServerContext()): express.Express {
  const app = express()
  app.disable('x-powered-by')
  app.set('etag', false)
  app.use(requestContext())
  app.use('/api', noStore())
  app.use(express.json({ limit: '256kb' }))
  app.use(jsonFine)
  app.use(bodyCap())
  app.use(requestLogger())

  app.use('/api', healthRoute(ctx))
  app.use('/api', authRoute(ctx))
  app.use('/api', apiAuthGate(ctx))
  app.use('/api', telemetryRoute(ctx))
  app.use('/api', adminRoute(ctx))
  app.use('/api', masterDataRoute(ctx))
  app.use('/api', productionRoute(ctx))
  app.use('/api', cyclesRoute(ctx))
  app.use('/api', inventoryRoute(ctx))
  app.use('/api', salesRoute(ctx))
  app.use('/api', financeRoute(ctx))
  app.use('/api', reportsRoute(ctx))
  app.use('/api', syncRoute(ctx))

  app.post('/api/store', (req, res) => {
    sendError(res, ApiError.make('LEGACY_STORE_RETIRED'), req.correlationId)
  })

  app.use(notFoundHandler())
  app.use(errorHandler())
  return app
}

const isDirectRun =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href

const app = createApp()

export default app

if (isDirectRun) {
  app.listen(env.PORT, () => {
    logger.info('api server listening', { port: env.PORT })
  })
}
