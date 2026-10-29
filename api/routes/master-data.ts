import { Router } from 'express'
import type { ServerContext } from '../lib/context'
import { crudRouter } from '../lib/crud'
import {
  FINANCE_RESOURCES,
  INVENTORY_RESOURCES,
  MASTER_DATA_RESOURCES,
  OPERATIONS_RESOURCES,
  READ_ONLY_RESOURCES,
  SALES_READ_RESOURCES,
  cycleReadConfig,
} from '../lib/resources'

export function masterDataRoute(ctx: ServerContext): Router {
  const router = Router()
  for (const config of [
    ...MASTER_DATA_RESOURCES,
    cycleReadConfig,
    ...OPERATIONS_RESOURCES,
    ...INVENTORY_RESOURCES,
    ...FINANCE_RESOURCES,
    ...SALES_READ_RESOURCES,
    ...READ_ONLY_RESOURCES,
  ]) {
    router.use(crudRouter(ctx, config))
  }
  return router
}
