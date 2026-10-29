import { COPY } from '@/src/lib/i18n'
import { milliValue } from '@/src/lib/format'
import { SENSOR_UNIT_BY_METRIC } from '@/src/lib/data/schema/conventions'
import type { EnvAlert } from '@/src/hooks/api'

/**
 * Alert wording in one place, so the dashboard feed and the chamber banner say the
 * same thing. `GET /alerts` sends `value_milli` newest-first and the phase limits in
 * the same scale; the numbers stay server-side, this only formats them.
 */

export interface AlertText {
  kind: string
  metric: string | null
  reading: string | null
  bound: string | null
  detail: string | null
}

/** §6.4: one cadence for every alert read in the app — a minute, and only while visible. */
export const ALERTS_POLL_MS = 60_000

export function alertText(alert: EnvAlert): AlertText {
  if (alert.type === 'stock_low') {
    return {
      kind: COPY.dash.alertStock,
      metric: null,
      reading: null,
      bound: null,
      detail: `${COPY.dash.stockLeft} ${alert.qty_on_hand} / ${COPY.dash.stockSafety} ${alert.safety_stock_qty}`,
    }
  }
  if (alert.type === 'manual_override_present') {
    const unit = SENSOR_UNIT_BY_METRIC[alert.metric]
    return {
      kind: COPY.dash.alertManual,
      metric: COPY.metrics[alert.metric],
      reading: `${milliValue(alert.value_milli)}${unit}`,
      bound: null,
      detail: null,
    }
  }
  const unit = SENSOR_UNIT_BY_METRIC[alert.metric]
  const latest = alert.values[0]
  const below = alert.limits.min !== null && latest < alert.limits.min
  const boundValue = below ? alert.limits.min : alert.limits.max
  return {
    kind: COPY.dash.alertEnv,
    metric: COPY.metrics[alert.metric],
    reading: `${milliValue(latest)}${unit}`,
    bound: boundValue === null ? null : `${below ? COPY.dash.limitMin : COPY.dash.limitMax} ${milliValue(boundValue)}${unit}`,
    detail: null,
  }
}
