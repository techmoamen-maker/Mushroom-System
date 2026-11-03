import { v } from 'convex/values'
import { internalMutation } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import { completeDoc, findByAppId, genericDb } from './lib/db'
import type { CollectionName } from '../src/lib/data/schema'

const STAMP = '2026-07-18T00:00:00.000Z'

const PHASE_TEMPLATE = [
  { phase: 'incubation', min_days: 12, max_days: 14, default_days: 13 },
  { phase: 'casing', min_days: 7, max_days: 9, default_days: 8 },
  { phase: 'pinning', min_days: 3, max_days: 5, default_days: 4 },
  { phase: 'harvesting', min_days: 3, max_days: 5, default_days: 4 },
  { phase: 'rest', min_days: 3, max_days: 7, default_days: 5 },
  { phase: 'steam_out', min_days: 1, max_days: 2, default_days: 2 },
]

interface SeedDocInput {
  collection: CollectionName
  id: string
  data: Record<string, unknown>
}

function stored(collection: CollectionName, data: Record<string, unknown>): Record<string, unknown> {
  return {
    ...completeDoc(collection, data),
    created_at: STAMP,
    created_by: 'seed',
    updated_at: STAMP,
    updated_by: 'seed',
    rev: 1,
    deleted_at: null,
  }
}

function seedDocs(pins: Array<{ id: string; pinHash: string }>): SeedDocInput[] {
  const pinById = new Map(pins.map((pin) => [pin.id, pin.pinHash]))
  const users = [
    { id: '1', name: 'الإدارة العامة (مؤمن)', role: 'owner', color: '8B5CF6' },
    { id: '2', name: 'الإدارة العامة (محمود)', role: 'owner', color: '2563EB' },
    { id: '3', name: 'المشرف المناوب', role: 'supervisor', color: '059669' },
    { id: '4', name: 'المشغل الفني', role: 'harvesting_lead', color: 'D97706' },
  ]
  return [
    ...users.map((user) => ({
      collection: 'users' as const,
      id: user.id,
      data: {
        name: user.name,
        role: user.role,
        pin_hash: pinById.get(user.id) ?? null,
        is_active: true,
        last_login_at: null,
        failed_attempts: 0,
        locked_until: null,
        color: user.color,
      },
    })),
    {
      collection: 'greenhouses',
      id: '1',
      data: {
        code: 'GH01',
        name: 'صوبة 1',
        total_area_cm2: null,
        shelf_area_cm2: null,
        shelf_count: null,
        capacity_qty: null,
        capacity_unit: null,
        rent_amount_piastres: null,
        rent_period: null,
        is_owned: true,
        insulation_efficiency_bp: null,
        status_override: null,
      },
    },
    {
      collection: 'varieties',
      id: '1',
      data: {
        name: 'هبل',
        code: null,
        phase_template: PHASE_TEMPLATE,
        casing_g_per_m2: null,
        expected_be_bp: null,
        notes: null,
      },
    },
    {
      collection: 'cycles',
      id: '4',
      data: {
        batch_id: null,
        cycle_number: 'هبل',
        variety_id: '1',
        greenhouse_id: '1',
        start_date: '2026-07-18',
        setup_mode: 'migrated',
        current_phase: 'harvesting',
        phase_start_date: '2026-07-18',
        active_flush: 1,
        compost_supplier_id: null,
        compost_qty_g: null,
        compost_dry_weight_g: null,
        compost_type: null,
        lot_number: null,
        spawn_qty_g: null,
        casing_qty_g: null,
        initial_investment_piastres: 45400,
        status: 'active',
        closed_at: null,
        closed_by: null,
        close_note: null,
        amended_after_close: false,
      },
    },
    {
      collection: 'petty_cash',
      id: '1',
      data: {
        name: 'الخزنة الرئيسية',
        opening_balance_piastres: 0,
        opened_at: '2026-07-18',
        is_active: true,
      },
    },
    {
      collection: 'settings',
      id: 'app',
      data: {
        currency: 'EGP',
        timezone: 'Africa/Cairo',
        credit_enforcement: true,
        production_edit_window_hours: 24,
        write_mode: 'api',
        schema_version: 1,
      },
    },
    {
      collection: 'settings',
      id: 'approval_limits',
      data: {
        owner: null,
        supervisor: 200000,
        harvesting_lead: 50000,
        storekeeper: 200000,
        accountant: 1000000,
      },
    },
    {
      collection: 'settings',
      id: 'thresholds',
      data: {
        thresholds: {
          incubation: {
            air_temp_min_milli: 24000,
            air_temp_max_milli: 25000,
            humidity_min_milli: 95000,
            humidity_max_milli: 95000,
            co2_max_milli: null,
          },
          pinning: {
            air_temp_min_milli: 16000,
            air_temp_max_milli: 18000,
            humidity_min_milli: null,
            humidity_max_milli: null,
            co2_max_milli: null,
          },
        },
      },
    },
    {
      collection: 'settings',
      id: 'allocation',
      data: {
        overhead_basis: 'area_days',
        labour_basis: 'chamber_days',
        depreciation_basis: 'chamber_days',
      },
    },
  ]
}

async function insertIfMissing(
  ctx: MutationCtx,
  collection: CollectionName,
  id: string,
  doc: Record<string, unknown>,
): Promise<boolean> {
  const db = genericDb(ctx)
  const existing = await findByAppId(db, collection, id)
  if (existing !== null) {
    return false
  }
  await db.insert(collection, { id, ...doc })
  return true
}

/** Dev-only fixture seed; mirrors scripts/seed.ts and never overwrites existing rows. */
export const seedDev = internalMutation({
  args: {
    pins: v.array(v.object({ id: v.string(), pinHash: v.string() })),
  },
  returns: v.object({ written: v.number(), skipped: v.number() }),
  handler: async (ctx, args) => {
    let written = 0
    let skipped = 0
    for (const doc of seedDocs(args.pins)) {
      const inserted = await insertIfMissing(
        ctx,
        doc.collection,
        doc.id,
        stored(doc.collection, doc.data),
      )
      if (inserted) {
        written += 1
      } else {
        skipped += 1
      }
    }
    const counters = { users: 4, cycles: 5, greenhouses: 2 }
    if (
      (await insertIfMissing(ctx, 'meta', 'counters', {
        id: 'counters',
        counters,
        updated_at: STAMP,
        rev: 1,
      })) === true
    ) {
      written += 1
    } else {
      skipped += 1
    }
    if (
      (await insertIfMissing(ctx, 'meta', 'active_cycles', {
        id: 'active_cycles',
        by_greenhouse: { '1': '4' },
        updated_at: STAMP,
        rev: 1,
      })) === true
    ) {
      written += 1
    } else {
      skipped += 1
    }
    return { written, skipped }
  },
})
