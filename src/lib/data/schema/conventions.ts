export interface StoredFields {
  created_at: string
  created_by: string
  updated_at: string
  updated_by: string
  rev: number
  deleted_at: string | null
}

export interface AppendOnlyFields {
  created_at: string
  created_by: string | null
}

export type UserRole = 'owner' | 'supervisor' | 'harvesting_lead' | 'storekeeper' | 'accountant'

export const USER_ROLES: readonly UserRole[] = [
  'owner',
  'supervisor',
  'harvesting_lead',
  'storekeeper',
  'accountant',
]

export type ChamberState =
  | 'idle'
  | 'sanitation'
  | 'incubation'
  | 'casing'
  | 'cropping'
  | 'steam_out'
  | 'maintenance'

export const CHAMBER_STATES: readonly ChamberState[] = [
  'idle',
  'sanitation',
  'incubation',
  'casing',
  'cropping',
  'steam_out',
  'maintenance',
]

export type CyclePhase = 'incubation' | 'casing' | 'pinning' | 'harvesting' | 'rest' | 'steam_out' | 'closed'

export const CYCLE_PHASES: readonly CyclePhase[] = [
  'incubation',
  'casing',
  'pinning',
  'harvesting',
  'rest',
  'steam_out',
  'closed',
]

export const PHASE_TO_CHAMBER_STATE: Record<CyclePhase, ChamberState> = {
  incubation: 'incubation',
  casing: 'casing',
  pinning: 'cropping',
  harvesting: 'cropping',
  rest: 'cropping',
  steam_out: 'steam_out',
  closed: 'idle',
}

export type Grade = 'A' | 'B' | 'C'

export const GRADES: readonly Grade[] = ['A', 'B', 'C']

export type CapacityUnit = 'ton' | 'bag' | 'tray'

export interface PhaseTemplateItem {
  phase: CyclePhase
  min_days: number
  max_days: number
  default_days: number
}

export type SensorMetric = 'compost_temp' | 'air_temp' | 'humidity' | 'co2' | 'fan_speed'

export const SENSOR_METRICS: readonly SensorMetric[] = [
  'compost_temp',
  'air_temp',
  'humidity',
  'co2',
  'fan_speed',
]

export const SENSOR_UNIT_BY_METRIC: Record<SensorMetric, string> = {
  compost_temp: '°C',
  air_temp: '°C',
  humidity: '%',
  co2: 'ppm',
  fan_speed: 'rpm',
}

export type PartyType = 'customer' | 'supplier'
