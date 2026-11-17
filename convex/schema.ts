import { defineSchema, defineTable } from 'convex/server'
import { v, type Validator } from 'convex/values'

const nullable = (validator: Validator<any, any, any>): Validator<any, any, any> =>
  v.union(validator, v.null())

const enumOf = (...values: readonly string[]): Validator<any, any, any> =>
  v.union(...values.map((value) => v.literal(value)))

const storedFields = {
  created_at: v.string(),
  created_by: v.string(),
  updated_at: v.string(),
  updated_by: v.string(),
  rev: v.number(),
  deleted_at: nullable(v.string()),
}

const appendOnlyFields = {
  created_at: v.string(),
  created_by: nullable(v.string()),
}

const identity = {
  id: v.string(),
}

/** Every synced row carries `updated_at`; the client pulls by this field. */
const syncIndexes = (table: ReturnType<typeof defineTable>) =>
  table
    .index('by_app_id', ['id'])
    .index('by_updated_at', ['updated_at', 'id'])
    .index('by_created_at', ['created_at'])

export default defineSchema({
  users: defineTable({
    ...identity,
    ...storedFields,
    name: v.string(),
    role: enumOf('owner', 'supervisor', 'harvesting_lead', 'storekeeper', 'accountant'),
    pin_hash: nullable(v.string()),
    // When the user last chose a PIN. `null` on an existing row is the first-login
    // prompt trigger: the PIN may predate the update, and nothing forces a rotation
    // until the user accepts the prompt (non-blocking by product decision).
    // Optional so rows that predate the prompt remain valid; `null`/absent both
    // mean "not changed yet". New writes always set it on rotation.
    pin_changed_at: v.optional(nullable(v.string())),
    // When true, the server requires a PIN change on next login before any
    // other action. Set by admin or by seed; cleared server-side after a
    // successful change-pin. Enforced in `login` (returns `must_change_pin`)
    // and in `changePin` (clears the flag, validates new PIN).
    must_change_pin: v.optional(v.boolean()),
    is_active: v.boolean(),
    last_login_at: nullable(v.string()),
    failed_attempts: v.number(),
    locked_until: nullable(v.string()),
    color: v.string(),
  })
    .index('by_app_id', ['id'])
    .index('by_updated_at', ['updated_at', 'id'])
    .index('by_is_active', ['is_active', 'created_at']),

  sessions: defineTable({
    ...identity,
    ...storedFields,
    user_id: v.string(),
    issued_at: v.string(),
    expires_at: v.string(),
    revoked_at: nullable(v.string()),
    ip_hash: v.string(),
    ua_hash: v.string(),
    last_seen_at: v.string(),
  })
    .index('by_app_id', ['id'])
    .index('by_user', ['user_id', 'issued_at'])
    .index('by_expires', ['expires_at']),

  auth_attempts: defineTable({
    ...identity,
    ...appendOnlyFields,
    user_id: v.string(),
    at: v.string(),
    result: enumOf('success', 'invalid_pin', 'locked', 'inactive', 'rate_limited'),
    ip_hash: v.string(),
    ua_hash: v.string(),
    correlation_id: v.string(),
  })
    .index('by_app_id', ['id'])
    .index('by_user', ['user_id', 'at'])
    .index('by_at', ['at']),

  audit_log: defineTable({
    ...identity,
    ...appendOnlyFields,
    at: v.string(),
    actor_user_id: v.string(),
    action: enumOf(
      'create',
      'update',
      'delete',
      'login',
      'login_failed',
      'logout',
      'issue_stock',
      'close_cycle',
      'amend_closed',
      'phase_change',
      'move',
      'approve',
      'void_invoice',
      'device_ingest',
    ),
    collection: v.string(),
    doc_id: v.string(),
    changes: v.record(
      v.string(),
      v.object({
        from: v.optional(v.any()),
        to: v.any(),
      }),
    ),
    result: enumOf('ok', 'denied', 'failed'),
    correlation_id: v.string(),
    ip_hash: nullable(v.string()),
    session_id: nullable(v.string()),
  })
    .index('by_app_id', ['id'])
    .index('by_at', ['at'])
    .index('by_collection', ['collection', 'at'])
    .index('by_doc', ['doc_id', 'at'])
    .index('by_actor', ['actor_user_id', 'at'])
    .index('by_created_at', ['created_at']),

  settings: syncIndexes(
    defineTable({
      ...identity,
      currency: v.optional(v.literal('EGP')),
      timezone: v.optional(v.literal('Africa/Cairo')),
      credit_enforcement: v.optional(v.boolean()),
      production_edit_window_hours: v.optional(v.number()),
      write_mode: v.optional(enumOf('api', 'frozen')),
      schema_version: v.optional(v.number()),
      owner: v.optional(nullable(v.number())),
      supervisor: v.optional(v.number()),
      harvesting_lead: v.optional(v.number()),
      storekeeper: v.optional(v.number()),
      accountant: v.optional(v.number()),
      thresholds: v.optional(
        v.record(
          v.string(),
          v.object({
            air_temp_min_milli: nullable(v.number()),
            air_temp_max_milli: nullable(v.number()),
            humidity_min_milli: nullable(v.number()),
            humidity_max_milli: nullable(v.number()),
            co2_max_milli: nullable(v.number()),
          }),
        ),
      ),
      overhead_basis: v.optional(v.literal('area_days')),
      labour_basis: v.optional(v.literal('chamber_days')),
      depreciation_basis: v.optional(v.literal('chamber_days')),
      ...storedFields,
    }),
  ),

  rate_limits: defineTable({
    ...identity,
    hits: v.array(v.number()),
    updated_at: v.string(),
  }).index('by_app_id', ['id']),

  meta: defineTable({
    ...identity,
    counters: v.optional(v.record(v.string(), v.number())),
    version: v.optional(v.number()),
    applied_at: v.optional(v.string()),
    by_greenhouse: v.optional(v.record(v.string(), v.string())),
    updated_at: v.optional(v.string()),
    rev: v.optional(v.number()),
  }).index('by_app_id', ['id']),

  idempotency_keys: defineTable({
    ...identity,
    key: v.string(),
    request_hash: v.string(),
    status: enumOf('pending', 'done'),
    response_status: nullable(v.number()),
    response_body: v.any(),
    correlation_id: v.string(),
    created_at: v.string(),
    expires_at: v.string(),
  })
    .index('by_app_id', ['id'])
    .index('by_key', ['key'])
    .index('by_expires', ['expires_at']),

  devices: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      chamber_id: v.string(),
      name: v.string(),
      // The readable id the firmware prints in its payload (`room_1`). The opaque `id` stays the
      // internal key; `device_code` is what a human labels the node with, and what the sensor
      // endpoint checks the packet's `deviceId` against.
      device_code: v.optional(nullable(v.string())),
      key_hash: nullable(v.string()),
      is_active: v.boolean(),
      last_seen_at: nullable(v.string()),
      firmware: nullable(v.string()),
    }),
  )
    .index('by_chamber', ['chamber_id', 'created_at'])
    .index('by_is_active', ['is_active', 'created_at'])
    // `lib/device_auth.ts` looks a probe up by its hashed key on every ingest; without this the read is
    // a whole-table walk whose size is the number of sensors the farm owns.
    .index('by_key_hash', ['key_hash'])
    .index('by_device_code', ['device_code']),

  greenhouses: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      code: v.string(),
      name: v.string(),
      total_area_cm2: nullable(v.number()),
      shelf_area_cm2: nullable(v.number()),
      shelf_count: nullable(v.number()),
      capacity_qty: nullable(v.number()),
      capacity_unit: nullable(enumOf('ton', 'bag', 'tray')),
      rent_amount_piastres: nullable(v.number()),
      rent_period: nullable(enumOf('monthly', 'annual')),
      is_owned: v.boolean(),
      insulation_efficiency_bp: nullable(v.number()),
      status_override: nullable(v.string()),
    }),
  )
    .index('by_is_owned', ['is_owned', 'created_at'])
    .index('by_status_override', ['status_override', 'created_at']),

  varieties: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      name: v.string(),
      code: nullable(v.string()),
      phase_template: v.array(
        v.object({
          phase: v.string(),
          min_days: v.number(),
          max_days: v.number(),
          default_days: v.number(),
        }),
      ),
      casing_g_per_m2: nullable(v.number()),
      expected_be_bp: nullable(v.number()),
      notes: nullable(v.string()),
    }),
  ),

  partners: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      name: v.string(),
      share_bp: v.number(),
      payout_terms_days: v.number(),
      is_active: v.boolean(),
      notes: nullable(v.string()),
    }),
  ).index('by_is_active', ['is_active', 'created_at']),

  suppliers: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      name: v.string(),
      type: enumOf('compost', 'spawn', 'casing', 'packaging', 'services', 'other'),
      phone: nullable(v.string()),
      payment_terms_days: v.number(),
      is_active: v.boolean(),
      notes: nullable(v.string()),
    }),
  )
    .index('by_type', ['type', 'created_at'])
    .index('by_is_active', ['is_active', 'created_at']),

  customers: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      name: v.string(),
      type: enumOf('wholesale', 'supermarket', 'restaurant', 'factory'),
      phone: nullable(v.string()),
      credit_limit_piastres: v.number(),
      payment_terms_days: v.number(),
      is_active: v.boolean(),
      notes: nullable(v.string()),
    }),
  )
    .index('by_type', ['type', 'created_at'])
    .index('by_is_active', ['is_active', 'created_at']),

  price_list_items: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      customer_id: v.string(),
      grade: enumOf('A', 'B', 'C'),
      price_piastres: v.number(),
      valid_from: v.string(),
      is_active: v.boolean(),
    }),
  )
    .index('by_customer', ['customer_id', 'created_at'])
    .index('by_grade', ['grade', 'created_at']),

  employees: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      name: v.string(),
      role_type: enumOf('fixed', 'harvest', 'supervisor'),
      wage_type: enumOf('monthly', 'hourly', 'piece'),
      rate_piastres: v.number(),
      chamber_id: nullable(v.string()),
      phone: nullable(v.string()),
      is_active: v.boolean(),
    }),
  )
    .index('by_role_type', ['role_type', 'created_at'])
    .index('by_is_active', ['is_active', 'created_at'])
    .index('by_chamber', ['chamber_id', 'created_at']),

  cycles: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      batch_id: nullable(v.string()),
      cycle_number: v.string(),
      variety_id: v.string(),
      greenhouse_id: v.string(),
      start_date: v.string(),
      setup_mode: enumOf('new', 'migrated'),
      current_phase: enumOf(
        'incubation',
        'casing',
        'pinning',
        'harvesting',
        'rest',
        'steam_out',
        'closed',
      ),
      phase_start_date: nullable(v.string()),
      active_flush: nullable(v.number()),
      compost_supplier_id: nullable(v.string()),
      compost_qty_g: nullable(v.number()),
      compost_dry_weight_g: nullable(v.number()),
      compost_type: nullable(enumOf('phase2', 'phase3')),
      lot_number: nullable(v.string()),
      spawn_qty_g: nullable(v.number()),
      casing_qty_g: nullable(v.number()),
      initial_investment_piastres: nullable(v.number()),
      status: enumOf('draft', 'active', 'closed', 'abandoned'),
      closed_at: nullable(v.string()),
      closed_by: nullable(v.string()),
      close_note: nullable(v.string()),
      amended_after_close: v.boolean(),
    }),
  )
    .index('by_greenhouse', ['greenhouse_id', 'start_date'])
    .index('by_status', ['status', 'start_date'])
    .index('by_variety', ['variety_id', 'start_date'])
    .index('by_start_date', ['start_date'])
    .index('by_greenhouse_status', ['greenhouse_id', 'status', 'start_date']),

  chamber_phase_history: defineTable({
    ...identity,
    ...appendOnlyFields,
    chamber_id: v.string(),
    cycle_id: v.string(),
    from_phase: nullable(
      enumOf('incubation', 'casing', 'pinning', 'harvesting', 'rest', 'steam_out', 'closed'),
    ),
    to_phase: enumOf('incubation', 'casing', 'pinning', 'harvesting', 'rest', 'steam_out', 'closed'),
    effective_at: v.string(),
    is_manual_override: v.boolean(),
    reason: nullable(v.string()),
  })
    .index('by_app_id', ['id'])
    .index('by_chamber', ['chamber_id', 'effective_at'])
    .index('by_cycle', ['cycle_id', 'effective_at'])
    .index('by_effective_at', ['effective_at'])
    .index('by_created_at', ['created_at']),

  operational_logs: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      cycle_id: v.string(),
      chamber_id: v.string(),
      log_date: v.string(),
      shift: enumOf('morning', 'evening', 'night'),
      phase: enumOf(
        'incubation',
        'casing',
        'pinning',
        'harvesting',
        'rest',
        'steam_out',
        'closed',
      ),
      tasks: v.array(
        enumOf('watering', 'spraying', 'fan_adjust', 'sanitation', 'inspection', 'other'),
      ),
      notes: nullable(v.string()),
    }),
  )
    .index('by_cycle', ['cycle_id', 'log_date'])
    .index('by_chamber', ['chamber_id', 'log_date'])
    .index('by_log_date', ['log_date']),

  production: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      cycle_id: v.string(),
      grade: enumOf('A', 'B', 'C'),
      flush_no: v.number(),
      harvest_date: v.string(),
      gross_weight_g: v.number(),
      net_weight_g: v.number(),
      worker_id: v.string(),
      qty_unit: v.literal('kg'),
      note: nullable(v.string()),
    }),
  )
    .index('by_cycle', ['cycle_id', 'harvest_date'])
    .index('by_grade', ['grade', 'harvest_date'])
    .index('by_worker', ['worker_id', 'harvest_date'])
    .index('by_harvest_date', ['harvest_date']),

  waste_logs: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      cycle_id: nullable(v.string()),
      chamber_id: v.string(),
      category: enumOf('disease', 'mold', 'environmental', 'transport', 'storage', 'other'),
      qty_g: v.number(),
      occurred_at: v.string(),
      source: enumOf('harvest', 'storage', 'trial', 'return'),
      note: nullable(v.string()),
    }),
  )
    .index('by_chamber', ['chamber_id', 'occurred_at'])
    .index('by_cycle', ['cycle_id', 'occurred_at'])
    .index('by_category', ['category', 'occurred_at'])
    .index('by_occurred_at', ['occurred_at']),

  inventory_items: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      name: v.string(),
      category: enumOf(
        'compost',
        'spawn',
        'casing',
        'packaging',
        'chemical',
        'fuel',
        'spare_part',
        'other',
      ),
      base_unit: enumOf('kg', 'L', 'piece'),
      pack_size_milli: nullable(v.number()),
      safety_stock_qty: v.number(),
      default_unit_cost_piastres: v.number(),
      supplier_id: nullable(v.string()),
      is_active: v.boolean(),
    }),
  )
    .index('by_category', ['category', 'created_at'])
    .index('by_is_active', ['is_active', 'created_at']),

  inventory_movements: defineTable({
    ...identity,
    ...appendOnlyFields,
    item_id: v.string(),
    type: enumOf('opening', 'purchase', 'issue', 'return', 'adjustment', 'waste'),
    qty_milli: v.number(),
    cycle_id: nullable(v.string()),
    chamber_id: nullable(v.string()),
    supplier_id: nullable(v.string()),
    unit_cost_piastres: v.number(),
    occurred_at: v.string(),
    reason: nullable(v.string()),
    waste_category: nullable(v.string()),
    ref_doc_id: nullable(v.string()),
  })
    .index('by_app_id', ['id'])
    .index('by_item', ['item_id', 'occurred_at'])
    .index('by_cycle', ['cycle_id', 'occurred_at'])
    .index('by_type', ['type', 'occurred_at'])
    .index('by_occurred_at', ['occurred_at'])
    .index('by_created_at', ['created_at']),

  invoices: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      invoice_no: nullable(v.string()),
      customer_id: v.string(),
      issued_at: v.string(),
      due_date: v.string(),
      payment_terms_days: v.number(),
      status: enumOf('draft', 'issued', 'partially_paid', 'paid', 'void'),
      dispatch_note_no: nullable(v.string()),
      notes: nullable(v.string()),
    }),
  )
    .index('by_customer', ['customer_id', 'issued_at'])
    .index('by_status', ['status', 'issued_at'])
    .index('by_issued_at', ['issued_at']),

  transactions: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      invoice_id: v.string(),
      customer_id: v.string(),
      cycle_id: v.string(),
      grade: enumOf('A', 'B', 'C'),
      qty_milli: v.number(),
      unit_price_piastres: v.number(),
      is_return: v.boolean(),
      return_reason: nullable(v.string()),
      waste_category: nullable(v.string()),
      line_no: v.optional(v.union(v.string(), v.number())),
    }),
  )
    .index('by_invoice', ['invoice_id', 'created_at'])
    .index('by_cycle', ['cycle_id', 'created_at'])
    .index('by_grade', ['grade', 'created_at'])
    .index('by_customer', ['customer_id', 'created_at']),

  payments: defineTable({
    ...identity,
    ...appendOnlyFields,
    direction: enumOf('in', 'out'),
    party_type: enumOf('customer', 'supplier'),
    party_id: v.string(),
    invoice_id: nullable(v.string()),
    expense_id: nullable(v.string()),
    amount_piastres: v.number(),
    method: enumOf('cash', 'bank', 'cheque', 'wallet'),
    petty_cash_id: nullable(v.string()),
    occurred_at: v.string(),
    reference: nullable(v.string()),
  })
    .index('by_app_id', ['id'])
    .index('by_party', ['party_id', 'occurred_at'])
    .index('by_invoice', ['invoice_id', 'occurred_at'])
    .index('by_direction', ['direction', 'occurred_at'])
    .index('by_occurred_at', ['occurred_at'])
    .index('by_created_at', ['created_at']),

  expenses: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      cycle_id: nullable(v.string()),
      expense_type: enumOf(
        'materials',
        'labour',
        'rent',
        'utilities',
        'maintenance',
        'general',
        'other',
      ),
      allocated_from: enumOf('direct', 'farm_overhead', 'rent', 'depreciation', 'utilities'),
      amount_piastres: v.number(),
      occurred_at: v.string(),
      payment_method: enumOf('cash', 'bank', 'cheque'),
      petty_cash_id: nullable(v.string()),
      supplier_id: nullable(v.string()),
      status: enumOf('draft', 'pending_approval', 'approved', 'rejected'),
      approved_by: nullable(v.string()),
      approved_at: nullable(v.string()),
      note: nullable(v.string()),
      receipt_url: nullable(v.string()),
    }),
  )
    .index('by_cycle', ['cycle_id', 'occurred_at'])
    .index('by_status', ['status', 'occurred_at'])
    .index('by_expense_type', ['expense_type', 'occurred_at'])
    .index('by_occurred_at', ['occurred_at']),

  petty_cash: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      name: v.string(),
      opening_balance_piastres: v.number(),
      opened_at: v.string(),
      is_active: v.boolean(),
    }),
  ).index('by_is_active', ['is_active', 'created_at']),

  petty_cash_transfers: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      from_account: v.string(),
      to_account: v.string(),
      amount_piastres: v.number(),
      occurred_at: v.string(),
      reason: v.string(),
    }),
  ).index('by_occurred_at', ['occurred_at']),

  labour_entries: defineTable({
    ...identity,
    ...appendOnlyFields,
    employee_id: v.string(),
    cycle_id: nullable(v.string()),
    chamber_id: v.string(),
    kind: enumOf('hourly', 'piece', 'daily'),
    hours_milli: nullable(v.number()),
    qty_milli: nullable(v.number()),
    amount_piastres: v.number(),
    work_date: v.string(),
    note: nullable(v.string()),
  })
    .index('by_app_id', ['id'])
    .index('by_cycle', ['cycle_id', 'work_date'])
    .index('by_employee', ['employee_id', 'work_date'])
    .index('by_work_date', ['work_date'])
    .index('by_created_at', ['created_at']),

  payroll_entries: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      employee_id: v.string(),
      period: v.string(),
      amount_piastres: v.number(),
      status: enumOf('due', 'paid'),
      paid_at: nullable(v.string()),
      petty_cash_id: nullable(v.string()),
    }),
  )
    .index('by_period', ['period'])
    .index('by_employee', ['employee_id', 'period'])
    .index('by_status', ['status', 'period']),

  utility_readings: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      chamber_id: v.string(),
      utility: enumOf('electricity', 'water', 'diesel'),
      period: v.string(),
      qty_milli: v.number(),
      unit: v.string(),
      amount_piastres: v.number(),
      meter_id: nullable(v.string()),
    }),
  )
    .index('by_chamber', ['chamber_id', 'period'])
    .index('by_period', ['period']),

  assets: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      asset_type: enumOf(
        'ac',
        'generator',
        'filter',
        'cooling_unit',
        'shelving',
        'chamber_structure',
        'other',
      ),
      name: v.string(),
      chamber_id: nullable(v.string()),
      purchase_value_piastres: v.number(),
      salvage_value_piastres: v.number(),
      purchase_date: v.string(),
      useful_life_months: v.number(),
      depreciation_method: enumOf('straight_line', 'none'),
      maintenance_interval_days: nullable(v.number()),
      is_active: v.boolean(),
    }),
  )
    .index('by_asset_type', ['asset_type', 'created_at'])
    .index('by_chamber', ['chamber_id', 'created_at'])
    .index('by_is_active', ['is_active', 'created_at']),

  maintenance_logs: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      asset_id: v.string(),
      performed_at: v.string(),
      cost_piastres: v.number(),
      type: enumOf('preventive', 'corrective'),
      cycle_id: nullable(v.string()),
      vendor: nullable(v.string()),
      note: nullable(v.string()),
    }),
  )
    .index('by_asset', ['asset_id', 'performed_at'])
    .index('by_performed_at', ['performed_at']),

  sensor_readings: defineTable({
    ...identity,
    ...appendOnlyFields,
    chamber_id: v.string(),
    cycle_id: nullable(v.string()),
    metric: enumOf('compost_temp', 'air_temp', 'humidity', 'co2', 'fan_speed'),
    depth_cm: nullable(v.number()),
    value_milli: v.number(),
    unit: v.string(),
    source: enumOf('device', 'manual'),
    is_manual_override: v.boolean(),
    device_id: nullable(v.string()),
    recorded_at: v.string(),
    received_at: v.string(),
    quality: enumOf('ok', 'suspect', 'out_of_range'),
    ingest_batch_id: v.string(),
  })
    .index('by_app_id', ['id'])
    .index('by_chamber', ['chamber_id', 'recorded_at'])
    .index('by_metric', ['metric', 'recorded_at'])
    .index('by_recorded_at', ['recorded_at'])
    .index('by_ingest_batch', ['ingest_batch_id'])
    .index('by_device', ['device_id', 'recorded_at'])
    .index('by_created_at', ['created_at']),

  /**
   * Per-room safe ranges, one row per (room, growth stage). A room can therefore have a
   * different band while it spawns, cases, pins and crops without rewriting the shared
   * `settings.thresholds` that the P&L-side alerting still reads.
   */
  room_thresholds: syncIndexes(
    defineTable({
      ...identity,
      ...storedFields,
      chamber_id: v.string(),
      stage: enumOf('spawn_run', 'casing', 'pinning', 'cropping'),
      temp_min_milli: nullable(v.number()),
      temp_max_milli: nullable(v.number()),
      humidity_min_milli: nullable(v.number()),
      humidity_max_milli: nullable(v.number()),
      co2_min_milli: nullable(v.number()),
      co2_max_milli: nullable(v.number()),
    }),
  )
    .index('by_chamber_stage', ['chamber_id', 'stage'])
    .index('by_chamber', ['chamber_id', 'created_at']),
})
