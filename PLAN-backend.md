# Mushroom System — Backend Plan

**Prompt:** 1/8 — Backend · Plan mode
**Date:** 2026-10-22
**Inputs read:** `prd.md` (Part A §1–§18 + §15.4; Part B treated as prompt boilerplate), `prompts /01-backend-plan.md`, `prompts /02-backend-build.md`
**Produced for:** `prompts /02-backend-build.md` (Backend · Build), then `03-frontend-plan.md` / `05-testing-plan.md` / `08-push-release.md`
**Stack (fixed, re-opened nowhere):** React 19 + Vite 6 + TypeScript 5.8 + Firebase 11 (Firestore `nam5`) + Dexie 4 offline cache + Express 4.21 on Vercel serverless + Vitest 4.1.

> **Read this first — the repo is not what the prompt assumes.** §2 of Prompt 1/8 records a repo that
> has `src/`, `api/`, `firestore.rules`, `shared-data.json`, `.env.example`, and a `package.json`
> pinning the stack. **None of those exist in this workspace.** The folder contains exactly two things:
> `prd.md` and a directory literally named `prompts ` (trailing space). The plan below is therefore a
> **greenfield backend plan** with an explicit scaffold phase, not a migration of existing code. Every
> absence is stated in §0, and no file I did not read is described as if I read it.

---

## 0. Repo state (verified)

### 0.1 Commands actually run

| Command | Result |
|---|---|
| `ls -la` / `ls -1b` | `prd.md`, `prompts\ ` only. No hidden files. |
| `find . -type f` | 9 files: `prd.md` + 8 prompt files under `prompts /` |
| `git status` | `fatal: not a git repository` |
| `wc -l` | `prd.md` = **2561**, `01-backend-plan.md` = 316, `02-backend-build.md` = 209 |
| `ls .env .env.example shared-data.json plan.md prompt.md firestore.rules firestore.indexes.json package.json` | **all absent** |
| `node -v` / `npm -v` | **v26.12.0 / 12.2.1** (install can run here) |
| `grep '^#\{1,4\} ' prd.md` | §15.4 confirmed physically at line **902**, nested under §16; Part B starts line **1056** |
| `sed -n '896,906p' prd.md` | confirms the §16 → §15.4 nesting and the 71767 root-cause note |

### 0.2 Deltas against Prompt 1/8 §2 (one line each)

| §2 fact | Claimed | Actual here | Consequence |
|---|---|---|---|
| 1 | `src/ api/ scripts/ public/` absent | **True** — and every other code/config file is absent too | Plan creates the whole layout at explicit paths |
| 2 | `node_modules/`, `dist/` absent | **True** | P0 = install + baseline proof |
| 3 | No git repo | **True** | No diff/revert safety net; tests + idempotent scripts only |
| 4 | `firestore.rules` open (`if true`) | **File absent** — the open rule cannot be read, only inherited from the PRD's description | P0 creates the rules file; §8 specifies a deny-all replacement before anything else lands |
| 5 | `firestore.indexes.json` empty | **File absent** | P1 creates it with the full index list (§2.6) |
| 6 | `vitest.config.ts` → missing `src/test/setup.ts` | **Both absent** | P0 creates config **and** setup file together |
| 7 | `npm run lint` = `tsc --noEmit` | **`package.json` absent** | Scripts are defined in P0 exactly as recorded (`lint` = `tsc --noEmit`) |
| 8 | Stack fixed (React 19.0, Vite 6.2, TS 5.8, Firebase 11.9, Dexie 4.4, Express 4.21, Vitest 4.1, `fake-indexeddb`) | **`package.json` absent** | Stack is **adopted from the record** and pinned in P0; no new stack decisions |
| 9 | Firebase `nam5`, Hosting `dist`, SPA rewrite, **anonymous auth enabled** | **`firebase.json` / `.firebaserc` absent** | P0 creates them; anonymous auth is **removed** (§4.5) |
| 10 | `api/store.js`, `api/verify.js`, `scripts/hash-pins.js`, `PIN_HASH_USER_1..4`, `STORE_WRITE_TOKEN` exist only as env contract | **`.env.example` absent, `.env` absent** | Contract is reconstructed from the prompt record; the legacy blob endpoint is retired by design (§10.4) |
| 11 | Seed is real: 4 users, `cycles["4"]` = `{cycle_number:"هبل", start_date:"2026-07-18", greenhouse_id:1, initial_investment:454, status:"Active"}`, `petty_cash["1"].current_balance = 0`, 9 empty collections | **`shared-data.json` absent** | Fixture is reconstructed **only** from those documented values (PRD §3.1, §5.1, §5.2, §11) — nothing invented. See §10.1 |
| 12 | `prd.md` = 2,561 lines; §15.4 under §16; Part B is prompt text | **All true (confirmed)** | Plan cites §15.4 for invariants, treats Part B as non-normative |
| — | `plan.md`, `prompt.md` exist | **Both absent** | The lock-screen bypass detail comes from PRD §3.2 only; no `onSnapshot`/`firebase-sync.ts` claim is planned against |

**Not a spec source:** `prd.md` Part B (line 1056+) is 8 prompts. It contains a dead "Rust/Postgres"
comparison and a broken `§15.4 section 6` cross-reference. Ignored as requirements; stack not re-opened.

**Path quirk:** the prompt directory is `prompts ` **with a trailing space**. Every path in this plan
that touches prompt files uses that quoted name. The plan itself is at repo root.

### 0.3 What this means for the build

There is no legacy code to preserve and no live data to migrate. The risk profile shifts from
"don't break the running farm" to "don't build the 71767 failure mode into a greenfield system".
Every invariant is therefore enforced in the first code that ships, and §9's regression test is
written against the new API from day one rather than retrofitted.

---

## 1. Requirements matrix

Legend: **S** = stored fact, **D** = derived at read time (never persisted — INV-2/INV-3).

| PRD § | Requirement | Backend consequence | S/D |
|---|---|---|---|
| 1 | Single source of truth; dashboard number = same data | Every total comes from one aggregation read path (§7.6); no duplicated amounts | D |
| 2.1 | Farm = chambers + stores + labour + admin | `greenhouses` + `inventory_items` + `employees` + `settings/app` | S |
| 2.2 | Assets, maintenance schedule, depreciation | `assets`, `maintenance_logs`; depreciation + next-due derived | S/D |
| 2.3 | Automatic farm-overhead distribution over **operating** chambers only | Allocation engine over a pool, area-days basis (§7.4) | D |
| 2.4.1 | Chamber profile: areas, capacity, annual utilization | `greenhouses` fields; utilization derived from phase history | S/D |
| 2.4.2 | Chamber fixed cost (rent **or** construction depreciation), insulation efficiency | `rent_amount_piastres` + `rent_period`; owned chamber = `assets` row `chamber_structure`; `insulation_efficiency_bp` | S |
| 2.4.3 | One chamber status at a time, coloured, from a dropdown | Derived `status` from active cycle phase; `status_override` when idle (§4/§2.3) | S/D |
| 2.5 | Independent cycles per chamber, unique Batch ID, cost centre | `cycles` with `batch_id` + numeric-string doc id; all children keyed by `cycle_id` | S |
| 3.1–3.2 | PIN lock, server verification, role from server, audit | §4 (login, session token, `audit_log`) | S |
| 3.3–3.4 | 5 functional roles vs 3 code roles | Decided: 5 roles + permission set (§4.2, deviation 13.3) | S |
| 4.1 | The 12 collections | All 12 exist with names preserved | S |
| 4.2 | New functional modules (chamber profile, IoT, OPEX, stores, harvest, sales, reports) | 19 new collections (§2.1) | S |
| 4.3 | Out of scope: POS, couriers, full accounting/VAT, PDF/Excel exports | No endpoints, no tax model, no export service | — |
| 4.4 | Environmental monitoring is the biggest missing feature | `sensor_readings` + ingest + 24h chart query (§6) | S |
| 5.1 | `cycles` real fields (`cycle_number`, `initial_investment`, `status`) | Preserved verbatim; extended per §5.1 table | S |
| 5.1 | `batch_id`, `setup_mode`, `current_phase`, `phase_start_date`, compost/spawn/casing, `lot_number` | Added to `cycles` | S |
| 5.2 | `petty_cash.current_balance` | **Removed as stored truth**; derived from opening balance + movements (INV-2) | D |
| 5.3 | `users.id/name/role` | Preserved; role enum widened (§4.2) | S |
| 5.4 | Field shape for the 9 empty collections | Implemented per statement, with S/D corrections (§2.2) | S/D |
| 6.1 | Golden path: setup → daily ops → spend → harvest → sell → close | Endpoints `POST /cycles`, `/production/bulk`, `/inventory/issue`, `/expenses`, `/invoices`, `/cycles/:id/close` | S |
| 6.1 | Closed cycle is immutable | Server-side guard + `CYCLE_CLOSED`; amendment only by Owner with audit (§4.6) | S |
| 6.2 | Expense lifecycle + approval limits | `expenses.status`, `approved_by`, `settings/approval_limits` | S |
| 6.3 | Sales journey + credit limit + terms + returns | `customers`, `invoices`, `transactions`, `payments`; credit check inside the invoice transaction | S |
| 7.1 | 7 chamber states with colours | `chamber_status` enum (7 values) | S/D |
| 7.2 | Sensor set (compost multi-depth, air, RH, CO₂, airflow) | `sensor_readings` metric enum + `depth_cm` rows (§6.2) | S |
| 7.3 | 24h chart with allowed limits + manual override | `GET /chambers/:id/telemetry` bucketed at read; `is_manual_override` | S/D |
| 8.1.1 | Auto Batch ID `GH01-B2026-05` | Server-generated in a transaction (§3.4) | S |
| 8.1.2 | New vs migrated batch, manual current phase | `setup_mode`, `current_phase`, `phase_start_date` | S |
| 8.1.3 | Date override resyncs remaining schedule instantly | Derived calendar from `varieties.phase_template` + overrides | D |
| 8.1.4–8.1.6 | Supplier list, compost qty/type, lot number | `compost_supplier_id`, `compost_qty_g`, `compost_type`, `lot_number` | S |
| 8.2 | Auto workflow calendar + per-phase alerts + advance/delay button | `GET /cycles/:id/schedule`, `POST /cycles/:id/phase` | D/S |
| 9.1–9.5 | Five OPEX pools | `expenses` + `inventory_movements` + `labour_entries` + `payroll_entries` + `utility_readings` + depreciation | S |
| 9.3 | `cycle rent = (monthly rent ÷ 30) × operating days` | Exact formula in §7.3 | D |
| 9.6 | Source-of-money mapping | `expenses.allocated_from` enum + `petty_cash_id` | S |
| 10.1 | Quick issue → immediate stock deduction + OPEX on the cycle | `POST /inventory/issue` in one transaction | S |
| 10.2 | Safety stock + reorder alerts | `inventory_items.safety_stock_qty` + `GET /inventory/alerts` | S/D |
| 10.3 | Adjustment + waste with reasons | `inventory_movements.type='adjustment'|'waste'` + `waste_logs` | S |
| 11.1–11.3 | Grades A/B/C, gross/net weight, worker link | `production` fields; net weight is the only basis for BE/P&L (R13) | S |
| 12.1–12.3 | Customers, invoices, returns, HACCP waste | `customers`, `invoices`, `transactions.is_return`, waste report union | S/D |
| 13.1–13.2 | Dropdowns, QR deep links | Enum-validated inputs; `GET /chambers/by-code/:code` + `GET /cycles/by-batch/:batchId` for QR | S |
| 13.3 | AI disease diagnosis | **Deferred**, contract reserved (§13.18); no provider chosen | — |
| 13.4 | Smart alerts + 48h harvest forecast | `GET /alerts` (derived), `GET /ai/forecast/harvest` (deterministic) | D |
| 14.1 | Dashboard KPIs | `GET /dashboard/kpis` via aggregation queries | D |
| 14.2 | `BE % = net harvested ÷ dry compost × 100` | §7.2 | D |
| 14.3 | P&L, cost/kg per grade | §7.3, §7.5 | D |
| 14.4 | Chamber comparison, turnover | `GET /reports/chambers` | D |
| 14.5 | Waste analysis by cause | `GET /reports/waste` (returns ∪ stock waste ∪ culls) | D |
| 15.1 R1–R6 | Roles, PIN every launch, server verification, cycle→one chamber, shared workspace | §4 | S |
| 15.2 R7–R15 | Expense→cycle, immutable close, one chamber state, auto schedule + logged exceptions, manual overrides, stock issue cost, net weight, safety stock, computed-only numbers | Enforced per row (§12) | S/D |
| 15.3 Q1–Q6 + §17 Q1–Q22 | Open questions | All resolved with defaults (§13) | — |
| 16.1 | Offline, fast sync, RTL, mobile-first, big numbers, weak signal | Dexie outbox + delta feed + compact pages (§5) | S/D |
| 16.2 | IoT, AI, QR, printing, money accuracy, audit | §6, §13.18, §3, §7, §4.6 | S/D |
| 15.4 INV-1…INV-9 | Nine hard invariants | §12 maps each to its enforcing rule/endpoint | — |
| 17 | 22 open questions | Defaults + blast radius in §13 | — |
| 18 | Definition of Done | Acceptance bar restated per phase gate (§11) | — |

**Not a backend concern (explicit, not dropped):** RTL layout, chart rendering, colour-coded state
pills, camera permissions, label printing, QR image generation, duplicate chart libraries
(`chart.js` vs `recharts`), PWA install prompts, AI provider selection.

---

## 2. Data model (D1)

### 2.0 Conventions — binding on every collection

| Concern | Rule |
|---|---|
| **Doc id** | String. Legacy numeric ids survive as their string form (`cycles/4`, `greenhouses/1`, `users/1`). New human-referenced domain records get a **sequential string id** from `meta/counters` inside a transaction. High-volume collections (`sensor_readings`, `audit_log`, `auth_attempts`) use Firestore auto-ids (no hotspot). |
| **Timestamps** | `*_at` = ISO-8601 UTC string (`2026-10-22T14:03:11.412Z`), always server-set. `*_date` = farm-local calendar date `YYYY-MM-DD` (`Africa/Cairo`) — stored only where the fact *is* a calendar day (harvest, expense, start date). Never a local timestamp. |
| **Money** | Integer **piastres**, field suffix `_piastres` (1 EGP = 100). Crosses the wire as a decimal **string** (`"45400"` → displayed `454.00`). No `number` for money in TS types, no `parseFloat`, no float division (INV-7). |
| **Quantities** | Integer `qty_milli` = thousandths of the item's `base_unit`. Mushroom weights use `*_g` (integer grams); because the canonical weight unit is kg, **1 g = 1000 qty_milli of kg**, so the numbers are identical. |
| **Areas** | Integer square centimetres (`*_cm2`); 100 m² = 1,000,000 cm². Display converts to m². |
| **Ratios** | Integer basis points (`*_bp`), 10000 = 100%. |
| **Enums** | Lowercase snake_case strings, validated against a closed whitelist at the boundary. |
| **Text** | `name` ≤ 120 chars, `note`/`notes` ≤ 2000, `reason` ≤ 500, enum strings ≤ 40. Trimmed, NFC-normalised, no control chars. |
| **Standard fields (STD)** | Every mutable document carries `created_at`, `created_by` (user id), `updated_at`, `updated_by`, `rev` (integer, starts 1, `+1` per write). Soft delete adds `deleted_at` (null). `rev` is the optimistic-concurrency token (`If-Match`). |
| **Immutability** | `sensor_readings`, `inventory_movements`, `payments`, `labour_entries`, `audit_log`, `chamber_phase_history`, `idempotency_keys` are **append-only** (no PATCH/DELETE). Corrections are opposing rows. |
| **S vs D** | Every field below is marked. A `D` field must never be written by a client or persisted by the server. |

### 2.1 Collection map (34 collections)

| Group | Collections |
|---|---|
| Identity & governance | `users`, `sessions`, `auth_attempts`, `audit_log`, `settings`, `meta`, `idempotency_keys`, `devices` |
| Farm master data | `greenhouses`, `varieties`, `partners`, `suppliers`, `customers`, `price_list_items`, `employees` |
| Cycles | `cycles`, `chamber_phase_history`, `operational_logs` |
| Production | `production`, `waste_logs` |
| Inventory | `inventory_items`, `inventory_movements` |
| Sales | `invoices`, `transactions`, `payments` |
| Finance | `expenses`, `petty_cash`, `petty_cash_transfers`, `labour_entries`, `payroll_entries`, `utility_readings` |
| Assets | `assets`, `maintenance_logs` |
| Telemetry | `sensor_readings` |

All 12 PRD §4.1 collections exist. Two are re-shaped: `inventory` becomes an item master
(`inventory_items`) plus a movement ledger (`inventory_movements`), and `petty_cash` becomes a cash
account with a derived balance (§2.2.7). 21 collections are new; each is justified in §13.8.

### 2.2 Fields

#### 2.2.1 `users`

| Field | Type | S/D | Notes |
|---|---|---|---|
| `name` | string | S | PRD §5.3 — e.g. `"الإدارة العامة (مؤمن)"` |
| `role` | enum | S | `owner` \| `supervisor` \| `harvesting_lead` \| `storekeeper` \| `accountant` |
| `pin_hash` | string | S | `"<salt>:<hex scrypt>"` — **server-only**, never returned by any endpoint |
| `is_active` | bool | S | false = cannot log in, history preserved |
| `last_login_at` | ISO string? | S |  |
| `failed_attempts` | int | S | reset on success; drives lockout |
| `locked_until` | ISO string? | S |  |
| `color` | string | S | 6-hex, for the lock-screen avatar |
| STD | — | S |  |

#### 2.2.2 `sessions` (revocation)

`user_id`(S), `issued_at`(S), `expires_at`(S), `revoked_at`(S|null), `ip_hash`(S), `ua_hash`(S),
`last_seen_at`(S). One read per authenticated request (cached 60 s in the function instance).

#### 2.2.3 `settings` — one doc per key

| Doc | Fields (all S) |
|---|---|
| `settings/app` | `currency:"EGP"`, `timezone:"Africa/Cairo"`, `credit_enforcement:true`, `production_edit_window_hours:24`, `write_mode:"api"`, `schema_version:1` |
| `settings/approval_limits` | `owner:null` (unlimited), `supervisor:200000`, `harvesting_lead:50000`, `storekeeper:200000`, `accountant:1000000` (piastres) |
| `settings/thresholds` | keyed by phase → `{air_temp_min_milli, air_temp_max_milli, humidity_min_milli, humidity_max_milli, co2_max_milli}` — seeded **only** with the PRD's documented values (§6.5) |
| `settings/allocation` | `overhead_basis:"area_days"`, `labour_basis:"chamber_days"`, `depreciation_basis:"chamber_days"` |

#### 2.2.4 `greenhouses`

| Field | Type | S/D | Notes |
|---|---|---|---|
| `code` | string | S | `GH01` — used in `batch_id`; unique |
| `name` | string | S | Arabic display name |
| `total_area_cm2` | int | S | PRD `total_area` |
| `shelf_area_cm2` | int | S | PRD `shelf_area` — the allocation basis |
| `shelf_count` | int | S |  |
| `capacity_qty` | int | S | PRD `capacity_qty` |
| `capacity_unit` | enum | S | `ton` \| `bag` \| `tray` |
| `rent_amount_piastres` | int | S | PRD `monthly_rent`/`annual_rent` collapsed (deviation 13.11) |
| `rent_period` | enum | S | `monthly` \| `annual` |
| `is_owned` | bool | S | true → rent fields null, `assets` row carries depreciation |
| `insulation_efficiency_bp` | int | S | PRD `insulation_efficiency` |
| `status_override` | enum? | S | one of the 7 states; used only when no active cycle |
| `status` | enum | **D** | active cycle phase mapped to the 7 states, else `status_override ?? "idle"` |
| `annual_rent_piastres` | int | **D** | normalised from `rent_amount` + `rent_period` |
| `utilization_rate_bp` | int | **D** | occupied days ÷ 365 from `chamber_phase_history` |
| `current_phase` | enum | **D** | from the active cycle |
| STD | — | S |  |

#### 2.2.5 `varieties`

`name`(S, `"هبل"`), `code`(S), `phase_template`(S, array of
`{phase, min_days, max_days, default_days}` — §8.2 defaults: incubation 12–14, casing 7–9,
pinning 3–5, harvest 3–5, rest 3–7, steam_out 1–2), `casing_g_per_m2`(S, nullable until known),
`expected_be_bp`(S, nullable), `notes`(S), STD.

#### 2.2.6 `cycles` — the cost centre

| Field | Type | S/D | Notes |
|---|---|---|---|
| `batch_id` | string | S | `GH01-B2026-05`, unique, server-generated |
| `cycle_number` | string | S | PRD §5.1 verbatim — variety label (`"هبل"`), **not** a sequence (Q6 default) |
| `variety_id` | string | S | FK → `varieties` |
| `greenhouse_id` | string | S | FK → `greenhouses` (numeric-string `"1"`) |
| `start_date` | date | S | PRD — `"2026-07-18"` |
| `setup_mode` | enum | S | `new` \| `migrated` |
| `current_phase` | enum | S | `incubation` \| `casing` \| `pinning` \| `harvesting` \| `rest` \| `steam_out` \| `closed` |
| `phase_start_date` | date | S | set on migration; else derived from history |
| `active_flush` | int? | S | 1 \| 2 \| 3 |
| `compost_supplier_id` | string? | S | FK → `suppliers` |
| `compost_qty_g` | int | S | as received |
| `compost_dry_weight_g` | int? | S | **required for BE**; null → BE returns `null` + reason |
| `compost_type` | enum | S | `phase2` \| `phase3` |
| `lot_number` | string? | S | traceability §8.1.6 |
| `spawn_qty_g` | int | S |  |
| `casing_qty_g` | int | S |  |
| `initial_investment_piastres` | int | S | PRD `initial_investment` = `454` → `45400` |
| `status` | enum | S | `draft` \| `active` \| `closed` \| `abandoned` |
| `closed_at` / `closed_by` | ISO / string | S | set once |
| `close_note` | string? | S |  |
| `amended_after_close` | bool | S | true only via Owner amendment (§4.6) |
| `elapsed_days` | int | **D** |  |
| `schedule` | array | **D** | generated phase calendar (§2.2.8) |
| `total_harvest_g` | int | **D** | Σ `production.net_weight_g` |
| `be_bp` | int? | **D** |  |
| `net_profit_piastres` | int | **D** |  |
| `cost_per_kg_piastres` | int | **D** |  |
| STD | — | S |  |

**Relationship rules:** `greenhouses 1→many cycles`; **at most one `active` cycle per greenhouse**
(enforced in the create/activate transaction — R9/R4); `cycles 1→many` production / expenses /
transactions / labour_entries / inventory_movements / waste_logs / chamber_phase_history;
`cycle.status = closed` ⇒ all children become read-only (R8).

#### 2.2.7 `petty_cash` + `petty_cash_transfers`

| `petty_cash` field | Type | S/D |
|---|---|---|
| `name` | string | S |
| `opening_balance_piastres` | int | S |
| `opened_at` | date | S |
| `is_active` | bool | S |
| `current_balance_piastres` | int | **D** — opening + transfers in − transfers out + cash receipts − cash expenses |
| STD | — | S |

`petty_cash_transfers`: `from_account`(`bank`|box id, S), `to_account`(S), `amount_piastres`(S),
`occurred_at`(S), `reason`(S), `created_by`(S). Append-only.
**`shared-data.json`'s `current_balance` is never imported as a field**; it becomes the opening
balance (`0` → `opening_balance_piastres: 0`), so the on-screen number does not change (§10.3).

#### 2.2.8 `chamber_phase_history` (append-only)

`chamber_id`(S), `cycle_id`(S), `from_phase`(S), `to_phase`(S), `effective_at`(ISO, S),
`is_manual_override`(S), `reason`(S, required when override), `created_by`(S).
Every phase advance/delay writes one row → satisfies R10 ("any advance/delay is a logged exception").

#### 2.2.9 `operational_logs`

`cycle_id`(S), `chamber_id`(S), `log_date`(S), `shift`(S: `morning`|`evening`|`night`),
`phase`(S), `tasks`(S, enum array: `watering`|`spraying`|`fan_adjust`|`sanitation`|`inspection`|`other`),
`notes`(S), `created_by`(S). Unique per `(cycle_id, log_date, shift)` — one log per shift, not per task
(Q11 default). **Deviation:** the PRD's `air_temp/compost_temp/humidity/co2/fan_speed` columns move to
`sensor_readings` so a reading exists exactly once (INV-9) — §13.6.

#### 2.2.10 `production` (append-only within 24 h; corrections by offset rows)

`cycle_id`(S), `grade`(S: `A`|`B`|`C`), `flush_no`(S: 1–3), `harvest_date`(S), `gross_weight_g`(S),
`net_weight_g`(S), `worker_id`(S), `qty_unit`(S: `kg`), `note`(S?), `created_by`(S), `created_at`(S).
No `chamber_id` — derived through the cycle (INV-9). `net_weight_g ≤ gross_weight_g` validated.
Editable up to `production_edit_window_hours` (24) by the author/lead; later only by Owner with audit.

#### 2.2.11 `waste_logs`

`cycle_id`(S?), `chamber_id`(S), `category`(S: `disease`|`mold`|`environmental`|`transport`|`storage`|`other`),
`qty_g`(S), `occurred_at`(S), `source`(S: `harvest`|`storage`|`trial`), `note`(S), `created_by`(S).

#### 2.2.12 `inventory_items`

`name`(S), `category`(S: `compost`|`spawn`|`casing`|`packaging`|`chemical`|`fuel`|`spare_part`|`other`),
`base_unit`(S: `kg`|`L`|`piece`), `pack_size_milli`(S?), `safety_stock_qty`(S, integer `qty_milli`),
`default_unit_cost_piastres`(S), `supplier_id`(S?), `is_active`(S),
`qty_on_hand`(**D**), `below_safety`(**D**), STD.

#### 2.2.13 `inventory_movements` (append-only — the stock truth)

`item_id`(S), `type`(S: `opening`|`purchase`|`issue`|`return`|`adjustment`|`waste`),
`qty_milli`(S, always ≥ 0), `cycle_id`(S?, **required for `issue`/`waste`** — R12),
`chamber_id`(S?), `supplier_id`(S?), `unit_cost_piastres`(S, **frozen valuation at movement time**),
`occurred_at`(S), `reason`(S?), `waste_category`(S?), `ref_doc_id`(S?), `created_by`(S).

Value of a movement is `qty_milli × unit_cost_piastres ÷ 1000` — computed, never stored.
Weighted-average cost is computed from prior `purchase` rows at **write** time, then frozen into the
issue row (an input fact, not a total). Corrections are opposite movements, never edits.

#### 2.2.14 `customers` / `suppliers` / `price_list_items` / `partners`

| Collection | Fields |
|---|---|
| `customers` | `name`(S), `type`(S: `wholesale`\|`supermarket`\|`restaurant`\|`factory`), `phone`(S?), `credit_limit_piastres`(S, 0 = cash only), `payment_terms_days`(S), `is_active`(S), `notes`(S?), `outstanding_piastres`(**D**), `credit_available_piastres`(**D**), STD |
| `suppliers` | `name`(S), `type`(S: `compost`\|`spawn`\|`casing`\|`packaging`\|`services`\|`other`), `phone`(S?), `payment_terms_days`(S), `is_active`(S), `notes`(S?), STD |
| `price_list_items` | `customer_id`(S), `grade`(S), `price_piastres`(S), `valid_from`(S), `is_active`(S), STD — unique `(customer_id, grade, valid_from)` |
| `partners` | `name`(S), `share_bp`(S), `payout_terms_days`(S), `is_active`(S), `notes`(S?), `profit_share_piastres`(**D**), STD |

#### 2.2.15 `invoices` / `transactions` / `payments`

| Collection | Fields |
|---|---|
| `invoices` | `invoice_no`(S, `INV-2026-0001`, unique), `customer_id`(S), `issued_at`(S), `due_date`(S), `payment_terms_days`(S), `status`(S: `draft`\|`issued`\|`partially_paid`\|`paid`\|`void`), `dispatch_note_no`(S?), `notes`(S?), `total_piastres`(**D**), `paid_piastres`(**D**), `outstanding_piastres`(**D**), STD |
| `transactions` | `invoice_id`(S), `customer_id`(S), `cycle_id`(S), `grade`(S), `qty_milli`(S, ≥0), `unit_price_piastres`(S), `is_return`(S), `return_reason`(S?), `waste_category`(S?), `line_total_piastres`(**D** = signed qty × price), `created_by`(S) |
| `payments` | `direction`(S: `in`\|`out`), `party_type`(S), `party_id`(S), `invoice_id`(S?), `expense_id`(S?), `amount_piastres`(S), `method`(S: `cash`\|`bank`\|`cheque`\|`wallet`), `petty_cash_id`(S?), `occurred_at`(S), `reference`(S?), `created_by`(S) — append-only |

Returns are **negative in every derivation** via one helper `signedQty(tx)`; the stored `qty_milli`
stays positive so a single fact has a single representation.

#### 2.2.16 `expenses`

`cycle_id`(S, **required** — R7), `expense_type`(S: `materials`|`labour`|`rent`|`utilities`|`maintenance`|`general`|`other`),
`allocated_from`(S: `direct`|`farm_overhead`|`rent`|`depreciation`|`utilities`), `amount_piastres`(S),
`occurred_at`(S), `payment_method`(S: `cash`|`bank`|`cheque`), `petty_cash_id`(S?),
`supplier_id`(S?), `status`(S: `draft`|`pending_approval`|`approved`|`rejected`), `approved_by`(S?),
`approved_at`(S?), `note`(S?), `receipt_url`(S?), STD.
**No expense row is created for stock issues** — the issue movement carries the cost (§13.14).

#### 2.2.17 `employees` / `labour_entries` / `payroll_entries` / `utility_readings`

| Collection | Fields |
|---|---|
| `employees` | `name`(S), `role_type`(S: `fixed`\|`harvest`\|`supervisor`), `wage_type`(S: `monthly`\|`hourly`\|`piece`), `rate_piastres`(S, monthly salary / hourly / per kg), `chamber_id`(S?), `phone`(S?), `is_active`(S), STD |
| `labour_entries` | `employee_id`(S), `cycle_id`(S?), `chamber_id`(S), `kind`(S: `hourly`\|`piece`\|`daily`), `hours_milli`(S?), `qty_milli`(S?), `amount_piastres`(S, frozen at entry), `work_date`(S), `note`(S?) — append-only |
| `payroll_entries` | `employee_id`(S), `period`(S, `"2026-10"`), `amount_piastres`(S), `status`(S: `due`\|`paid`), `paid_at`(S?), `petty_cash_id`(S?) |
| `utility_readings` | `chamber_id`(S), `utility`(S: `electricity`\|`water`\|`diesel`), `period`(S, `"2026-10"`), `qty_milli`(S), `unit`(S), `amount_piastres`(S), `meter_id`(S?) — unique `(chamber_id, utility, period)` |

#### 2.2.18 `assets` / `maintenance_logs`

| Collection | Fields |
|---|---|
| `assets` | `asset_type`(S: `ac`\|`generator`\|`filter`\|`cooling_unit`\|`shelving`\|`chamber_structure`\|`other`), `name`(S), `chamber_id`(S?), `purchase_value_piastres`(S), `salvage_value_piastres`(S), `purchase_date`(S), `useful_life_months`(S), `depreciation_method`(S: `straight_line`\|`none`), `maintenance_interval_days`(S?), `is_active`(S), `monthly_depreciation_piastres`(**D**), `book_value_piastres`(**D**), `next_maintenance_date`(**D**), STD |
| `maintenance_logs` | `asset_id`(S), `performed_at`(S), `cost_piastres`(S), `type`(S: `preventive`\|`corrective`), `cycle_id`(S?), `vendor`(S?), `note`(S?) |

#### 2.2.19 `sensor_readings` (append-only)

`chamber_id`(S), `cycle_id`(S?), `metric`(S: `compost_temp`|`air_temp`|`humidity`|`co2`|`fan_speed`),
`depth_cm`(S?, **integer, required for `compost_temp`, null otherwise**), `value_milli`(S, value × 1000
for every metric), `unit`(S, derived label `°C`|`%`|`ppm`|`rpm`), `source`(S: `device`|`manual`),
`is_manual_override`(S, bool — PRD name), `device_id`(S?), `recorded_at`(S), `received_at`(S),
`quality`(S: `ok`|`suspect`|`out_of_range`), `ingest_batch_id`(S), `created_by`(S?).

#### 2.2.20 `devices`

`chamber_id`(S), `name`(S), `key_hash`(S — server-only), `is_active`(S), `last_seen_at`(S),
`firmware`(S?), STD.

#### 2.2.21 `audit_log` (append-only)

| Field | Type | Notes |
|---|---|---|
| `at` | ISO | server clock |
| `actor_user_id` | string |  |
| `action` | enum | `create`\|`update`\|`delete`\|`login`\|`login_failed`\|`logout`\|`issue_stock`\|`close_cycle`\|`amend_closed`\|`phase_change`\|`approve`\|`void_invoice`\|`device_ingest` |
| `collection` | string |  |
| `doc_id` | string |  |
| `changes` | object | field → `{from, to}` for scalars, ≤ 20 keys, values truncated to 200 chars; no `pin_hash`, no token |
| `result` | enum | `ok`\|`denied`\|`failed` |
| `correlation_id` | string | ties to the log line |
| `ip_hash`, `session_id` | string | hashed IP (SHA-256 + pepper) |

#### 2.2.22 `meta`

`meta/counters` → `{cycles:5, greenhouses:2, invoices:1, ...}` (S, transaction-incremented).
`meta/schema` → `{version:1, applied_at}`.

### 2.3 Derived-only fields (never persisted)

`greenhouses.status`, `greenhouses.annual_rent_piastres`, `greenhouses.utilization_rate_bp`,
`cycles.elapsed_days`, `cycles.schedule`, `cycles.total_harvest_g`, `cycles.be_bp`,
`cycles.net_profit_piastres`, `cycles.cost_per_kg_piastres`, `petty_cash.current_balance_piastres`,
`inventory_items.qty_on_hand`, `inventory_items.below_safety`, `invoices.total/paid/outstanding`,
`transactions.line_total_piastres`, `customers.outstanding/credit_available`,
`partners.profit_share_piastres`, `assets.monthly_depreciation/book_value/next_maintenance_date`,
plus every report number. A write to any of them is rejected `FIELD_DERIVED`.

### 2.4 Index strategy (`firestore.indexes.json`)

Every entry below has field order + direction. Single-field auto-indexes are not listed.
Arrays (`phase_template`, `tasks`) are not queried.

| # | Collection | Fields (order · direction) | Serves |
|---|---|---|---|
| 1 | `cycles` | `greenhouse_id` ASC, `status` ASC | active cycle per chamber |
| 2 | `cycles` | `status` ASC, `start_date` ASC | open-cycle list |
| 3 | `cycles` | `batch_id` ASC | QR lookup (`limit 1`) |
| 4 | `production` | `cycle_id` ASC, `harvest_date` DESC | cycle harvest page |
| 5 | `production` | `cycle_id` ASC, `grade` ASC | grade aggregation |
| 6 | `production` | `harvest_date` DESC | daily harvest log |
| 7 | `production` | `worker_id` ASC, `harvest_date` DESC | worker productivity |
| 8 | `sensor_readings` | `chamber_id` ASC, `metric` ASC, `recorded_at` DESC | 24 h chart |
| 9 | `sensor_readings` | `chamber_id` ASC, `recorded_at` DESC | chamber feed |
| 10 | `sensor_readings` | `device_id` ASC, `recorded_at` DESC | device audit |
| 11 | `transactions` | `invoice_id` ASC | invoice lines |
| 12 | `transactions` | `cycle_id` ASC, `grade` ASC | P&L by grade |
| 13 | `transactions` | `customer_id` ASC, `created_at` DESC | customer ledger |
| 14 | `invoices` | `customer_id` ASC, `issued_at` DESC | customer invoices |
| 15 | `invoices` | `status` ASC, `due_date` ASC | receivables aging |
| 16 | `inventory_movements` | `item_id` ASC, `occurred_at` DESC | stock ledger |
| 17 | `inventory_movements` | `cycle_id` ASC, `type` ASC | cycle material cost |
| 18 | `inventory_movements` | `occurred_at` DESC | store activity |
| 19 | `expenses` | `cycle_id` ASC, `occurred_at` DESC | cycle OPEX |
| 20 | `expenses` | `status` ASC, `occurred_at` DESC | approval queue |
| 21 | `expenses` | `expense_type` ASC, `occurred_at` DESC | OPEX breakdown |
| 22 | `labour_entries` | `cycle_id` ASC, `work_date` DESC | cycle labour |
| 23 | `labour_entries` | `employee_id` ASC, `work_date` DESC | payroll support |
| 24 | `operational_logs` | `cycle_id` ASC, `log_date` DESC | cycle log |
| 25 | `operational_logs` | `chamber_id` ASC, `log_date` DESC | chamber log |
| 26 | `chamber_phase_history` | `chamber_id` ASC, `effective_at` DESC | utilization |
| 27 | `chamber_phase_history` | `cycle_id` ASC, `effective_at` ASC | schedule replay |
| 28 | `payments` | `party_id` ASC, `occurred_at` DESC | customer/supplier ledger |
| 29 | `payments` | `invoice_id` ASC | invoice paid total |
| 30 | `price_list_items` | `customer_id` ASC, `grade` ASC | auto price |
| 31 | `maintenance_logs` | `asset_id` ASC, `performed_at` DESC | next-due |
| 32 | `audit_log` | `collection` ASC, `at` DESC | doc history |
| 33 | `audit_log` | `actor_user_id` ASC, `at` DESC | user history |
| 34 | `auth_attempts` | `user_id` ASC, `at` DESC | lockout check |
| 35 | `devices` | `chamber_id` ASC, `is_active` ASC | device list |
| 36 | `waste_logs` | `chamber_id` ASC, `occurred_at` DESC | waste report |
| 37 | `utility_readings` | `chamber_id` ASC, `period` ASC | utilities |
| 38 | `payroll_entries` | `period` ASC, `employee_id` ASC | payroll run |

**Single-field rows:** #3, #6, #11, #18 and #29 are single-field. Firestore creates single-field
indexes automatically (both directions) and the CLI rejects 1-field entries in the `indexes` array, so
they are **intentionally absent** from `firestore.indexes.json`; the other 33 composites are emitted
verbatim.

**Delta feed:** every collection with `updated_at` orders by `(updated_at ASC, __name__ ASC)`; the
`__name__` tiebreak uses the automatic document index, so it needs no composite entry. Append-only
collections without `updated_at` (`sensor_readings`, `inventory_movements`, `payments`,
`labour_entries`, `audit_log`, `chamber_phase_history`) expose a **`created_at`-based** cursor instead,
documented per collection in §3.5.

### 2.5 ID strategy (decision)

1. **Legacy ids are preserved verbatim as strings.** `cycles/4`, `greenhouses/1`, `users/1`,
   `petty_cash/1`. `greenhouse_id: 1` in the old shape becomes `"1"`. No remap, no broken reference.
2. **New human-referenced records** (`cycles`, `greenhouses`, `invoices`, `inventory_items`,
   `customers`, `suppliers`, `employees`, `assets`, `varieties`, `partners`) get the next integer from
   `meta/counters` inside a `runTransaction` — readable ids, no hot spot at this volume.
3. **High-volume rows** (`sensor_readings`, `audit_log`, `auth_attempts`, `production`, `payments`,
   `inventory_movements`, `labour_entries`) use Firestore auto-ids. Sequential ids on an append-only
   firehose would serialise writes and reintroduce a 71767-style bottleneck.
4. **`batch_id` is a display code, never a key**: `GH{code}-B{year}-{seq2}`, uniqueness enforced by
   reading `meta/counters.cycle_seq_{greenhouse}_{year}` in the same transaction that allocates the id.
5. `invoice_no` = `INV-{year}-{seq4}`, allocated the moment status leaves `draft`.

---

## 3. API surface (D2)

### 3.1 Global rules (stated once, binding on every endpoint)

- **No endpoint accepts or returns a whole collection** (INV-1). A list returns at most `limit`
  records (default 50, hard max 200) plus `next_cursor`.
- **Cursor/keyset pagination only** (INV-6): `limit` + `cursor`; `offset` is rejected `INVALID_CURSOR`.
  Cursor = base64url of `{v:1,k:<sortValue>,id:<docId>}`; tampered/garbled → `INVALID_CURSOR`.
- **One error envelope** everywhere: `{ "error": { "code", "message", "retryable", "correlation_id", "details"? } }`.
- **Idempotency:** `Idempotency-Key: <uuid>` **required** on every `POST` that creates a record.
  Same key + same request hash → stored response replayed (`200`, header `Idempotent-Replay: true`).
  Same key + different hash → `409 IDEMPOTENCY_MISMATCH`. TTL 24 h (`idempotency_keys`).
- **Optimistic concurrency:** every mutable record exposes `rev`; `PATCH` requires
  `If-Match: "<rev>"`; mismatch → `409 CONFLICT_VERSION` with the current record in `details`.
- **Body caps:** 64 KB default, 256 KB for `/production/bulk`, `/telemetry/ingest`,
  `/invoices` (≤ 50 lines). Over the cap → `413 PAYLOAD_TOO_LARGE` (rejected, never truncated).
- **Auth:** `Authorization: Bearer <token>` on everything except `/auth/login`, `/auth/users`,
  `/health`, `/telemetry/ingest` (device key instead).
- **Timestamps:** server sets `created_at/updated_at`; client-supplied `harvest_date` may be at most
  7 days in the past and 0 days in the future; `occurred_at` on expenses/payments ±30 days; sensor
  `recorded_at` ±10 min else `quality:"suspect"`.
- **Correlation:** every request gets `correlation_id` (UUID v4), returned in the envelope and in
  every log line and audit row.
- **Rate limits** (per hashed IP + per user): default 600 req/min; `/auth/login` 10/min;
  `/telemetry/ingest` 120/min per device; `/ai/diagnose` 5/min. Exceeded → `429 RATE_LIMITED`,
  `retryable:true`, `Retry-After` header.

### 3.2 Auth endpoints

| Method + path | Auth | Request | Response | Errors |
|---|---|---|---|---|
| `GET /auth/users` | none (rate-limited) | — | `{data:[{id,name,color}], refresh_hint_ms}` — **no roles, no hashes** | `429` |
| `POST /auth/login` | none | `{user_id, pin}` (`pin` = 4 digits) | `{token, expires_at, user:{id,name,role,permissions[]}}` | `AUTH_INVALID_PIN` 401, `AUTH_LOCKED` 423, `AUTH_USER_INACTIVE` 403, `VALIDATION_FAILED` 400, `RATE_LIMITED` 429 |
| `GET /auth/session` | bearer | — | `{user, expires_at}` | `AUTH_REQUIRED` 401, `AUTH_EXPIRED` 401, `AUTH_REVOKED` 401 |
| `POST /auth/logout` | bearer | — | `204` | `AUTH_REQUIRED` |
| `POST /auth/pin` | bearer (self) | `{current_pin, new_pin}` | `204` | `AUTH_INVALID_PIN` 401, `VALIDATION_FAILED` 400 |

### 3.3 Resource CRUD matrix

`R` = read, `C` = create, `U` = update, `D` = soft delete. Roles: O=owner, S=supervisor,
H=harvesting lead, K=storekeeper, A=accountant. `—` = not exposed.

| Resource (path) | GET filters | Writable fields | C | U | D |
|---|---|---|---|---|---|
| `/greenhouses` | `status`, `is_owned` | profile + rent + override | O | O | O |
| `/varieties` | — | template + casing rate | O,S | O,S | O |
| `/cycles` | `greenhouse_id`, `status`, `variety_id`, `from`,`to` | setup fields; `status` via `/close` only | O,S | O,S | O (draft only) |
| `/chamber-phase-history` | `chamber_id`, `cycle_id` | append-only | O,S | — | — |
| `/operational-logs` | `cycle_id`, `chamber_id`, `log_date` | shift log | O,S,H | author ≤24 h | O |
| `/production` | `cycle_id`, `grade`, `worker_id`, `harvest_date` | harvest rows | O,S,H | author ≤24 h | O |
| `/production/bulk` | — | ≤ 50 rows, one transaction | O,S,H | — | — |
| `/waste-logs` | `chamber_id`, `category`, `from`,`to` | waste events | O,S,H | author ≤24 h | O |
| `/inventory-items` | `category`, `is_active`, `below_safety` | item master | O,K | O,K | O |
| `/inventory-movements` | `item_id`, `cycle_id`, `type`, `from`,`to` | append-only (via `/inventory/*`) | — | — | — |
| `/customers` | `type`, `is_active`, `q` | master + credit | O,A | O,A | O |
| `/suppliers` | `type`, `q` | master | O,A,K | O,A,K | O |
| `/price-list-items` | `customer_id`, `grade` | prices | O,A | O,A | O,A |
| `/invoices` | `customer_id`, `status`, `from`,`to` | header; lines via `/invoices` only | O,A | draft only | O (void) |
| `/transactions` | `invoice_id`, `cycle_id`, `grade`, `customer_id` | lines (draft invoice only) | O,A | draft only | draft only |
| `/payments` | `party_id`, `invoice_id`, `direction`, `from`,`to` | append-only | O,A | — | — |
| `/expenses` | `cycle_id`, `status`, `expense_type`, `from`,`to` | amount/type/cycle | O,S,K,A | draft only | draft only |
| `/petty-cash` | `is_active` | account | O,A | O,A | O |
| `/petty-cash/transfers` | `from`,`to` | append-only | O,A | — | — |
| `/employees` | `role_type`, `is_active` | master | O,S | O,S | O |
| `/labour-entries` | `cycle_id`, `employee_id`, `work_date` | append-only | O,S,H | — | — |
| `/payroll-entries` | `period`, `employee_id`, `status` | run payroll | O,A | mark paid | O |
| `/utility-readings` | `chamber_id`, `period` | monthly reads | O,A | O,A | O |
| `/assets` | `asset_type`, `chamber_id` | master | O | O | O |
| `/maintenance-logs` | `asset_id`, `from`,`to` | maintenance | O,S | — | O |
| `/partners` | `is_active` | master | O | O | O |
| `/devices` | `chamber_id` | register/rotate key | O | O | O |
| `/sensor-readings` | `chamber_id`, `metric`, `from`,`to` | **read-only** (writes via telemetry) | — | — | — |
| `/audit-log` | `collection`, `doc_id`, `actor_user_id`, `from`,`to` | read-only | — | — | — |
| `/users` | `role`, `is_active` | `name`,`role`,`is_active`,`color` (never `pin_hash`) | O | O | O |
| `/settings` | key list | the four config docs | O | O | — |

**Deliberately absent:** a generic `/store` or `/collection/:name` blob route. Any legacy client
calling `POST /api/store` receives `410 LEGACY_STORE_RETIRED`.

### 3.4 Domain endpoints (non-CRUD)

| Method + path | Auth / perm | Request (limits) | Response | Errors |
|---|---|---|---|---|
| `POST /cycles` | `cycles.create` | `{greenhouse_id, variety_id, cycle_number, start_date, setup_mode, current_phase?, phase_start_date?, compost…, initial_investment_piastres}` | created cycle incl. `batch_id`, `id` | `CYCLE_ALREADY_ACTIVE` 409, `GREENHOUSE_NOT_FOUND` 404, `VALIDATION_FAILED` 400 |
| `PATCH /cycles/:id` | `cycles.update` | setup fields only | updated cycle | `CYCLE_CLOSED` 409, `CONFLICT_VERSION` 409 |
| `POST /cycles/:id/phase` | `cycles.phase` | `{to_phase, effective_at?, is_manual_override, reason?}` | cycle + history row | `INVALID_PHASE_TRANSITION` 409, `CYCLE_CLOSED` 409, `REASON_REQUIRED` 400 |
| `GET /cycles/:id/schedule` | `cycles.read` | — | `{phases:[{phase,start_date,end_date,source}], next_alert_at}` | `NOT_FOUND` 404 |
| `POST /cycles/:id/close` | `cycles.close` | `{close_note?, flush3_decision?}` | closed cycle | `CYCLE_HAS_DRAFT_DOCS` 409, `CYCLE_ALREADY_CLOSED` 409 |
| `POST /cycles/:id/amend` | `cycles.amend_closed` (owner) | `{reason, changes[]}` | amended cycle + audit | `REASON_REQUIRED` 400, `NOT_CLOSED` 409 |
| `GET /cycles/:id/report/pl` | `reports.financial` | — | cost pools, revenue, profit, per-grade | `NOT_FOUND` |
| `GET /cycles/:id/report/performance` | `reports.read` | — | BE, yield, cost/kg, flushes | `BE_INPUT_MISSING` in `details` (200, `be:null`) |
| `POST /inventory/issue` | `inventory.issue` | `{item_id, cycle_id, qty_milli, occurred_at}` | movement + derived cost | `STOCK_INSUFFICIENT` 409, `SAFETY_STOCK_BLOCKED` 409, `CYCLE_CLOSED` 409 |
| `POST /inventory/receive` | `inventory.receive` | `{item_id, qty_milli, unit_cost_piastres, occurred_at, ref_doc_id?}` | movement + new weighted avg | `VALIDATION_FAILED` |
| `POST /inventory/adjust` | `inventory.adjust` | `{item_id, qty_milli, reason, direction}` | movement | `REASON_REQUIRED` 400 |
| `POST /inventory/waste` | `inventory.adjust` | `{item_id, qty_milli, waste_category, reason}` | movement | `VALIDATION_FAILED` |
| `GET /inventory/alerts` | `inventory.read` | — | items with `qty_on_hand < safety_stock` + reorder qty | — |
| `POST /invoices` | `sales.create` | `{customer_id, lines:[{cycle_id,grade,qty_milli,unit_price_piastres?}], issued_at, terms?}` ≤ 50 lines | invoice + lines + `invoice_no` | `CREDIT_LIMIT_EXCEEDED` 409, `PRICE_REQUIRED` 400, `CYCLE_CLOSED` 409 |
| `POST /invoices/:id/payments` | `payments.create` | `{amount_piastres, method, occurred_at, reference?}` | payment + invoice status | `OVERPAYMENT` 409, `INVOICE_VOID` 409 |
| `POST /transactions/:id/return` | `sales.return` | `{qty_milli, return_reason, waste_category}` | return line | `RETURN_EXCEEDS_SOLD` 409 |
| `POST /expenses/:id/approve` | `expenses.approve` | `{decision:"approve"\|"reject", note?}` | expense + audit | `APPROVAL_LIMIT_EXCEEDED` 403, `ALREADY_DECIDED` 409 |
| `POST /telemetry/ingest` | device key | `{readings:[{metric,depth_cm?,value_milli,recorded_at}]}` ≤ 200 | `{accepted, rejected:[{index,code}]}` | `DEVICE_UNAUTHORIZED` 401, `PAYLOAD_TOO_LARGE` 413 |
| `POST /telemetry/manual` | `telemetry.manual` | one reading, `is_manual_override` forced true | reading | `VALIDATION_FAILED` |
| `GET /chambers/:id/telemetry` | `telemetry.read` | `metric` (req), `from`, `to` (≤ 24 h), `bucket=5m\|15m\|1h`, `include_manual` | `{buckets:[{t,min,max,avg,count,manual_count}], limits}` | `RANGE_TOO_LARGE` 400 (> 24 h without `bucket`) |
| `GET /chambers/by-code/:code` | `cycles.read` | — | chamber + active cycle (QR entry) | `NOT_FOUND` |
| `GET /cycles/by-batch/:batchId` | `cycles.read` | — | cycle + quick-entry links | `NOT_FOUND` |
| `GET /dashboard/kpis` | `reports.read` | `from`, `to` | revenue, expenses, margin, yield, per-cycle margin, break-even — `profit` here was renamed `margin_piastres` on 2026-11-03 (§13.29) | `RANGE_TOO_LARGE` |
| `GET /reports/chambers` | `reports.read` | `from`, `to` | comparison + utilization + energy/keeper | — |
| `GET /reports/waste` | `reports.read` | `from`, `to`, `category` | waste by cause (returns ∪ stock ∪ culls) | — |
| `GET /reports/overhead-allocation` | `reports.financial` | `period` | pool, weights, per-chamber share | `PERIOD_INVALID` |
| `GET /alerts` | `alerts.read` | `chamber_id?` | env deviation, schedule due, low stock, credit, forecast | — |
| `GET /ai/forecast/harvest` | `reports.read` | `chamber_id` | `{kg_24h, kg_48h, basis_days, confidence:"low"\|"medium"}` | `INSUFFICIENT_HISTORY` 200 with nulls |
| `POST /ai/diagnose` | `ai.diagnose` | reserved (image) | **501 AI_NOT_CONFIGURED** until a provider is chosen | `501` |
| `GET /health` | none | — | `{ok, version, time, write_mode}` | — |
| `GET /sync/:collection` | per collection read perm | `since`, `limit` | `{data, next_cursor, server_time}` | `INVALID_CURSOR`, `SYNC_NOT_SUPPORTED` |
| `POST /api/store` (legacy) | — | — | `410 LEGACY_STORE_RETIRED` | always |

### 3.5 Delta feed

`GET /sync/:collection?since=<ISO>&limit=<≤200>` returns records with `updated_at > since`
(append-only collections: `created_at > since`), ordered ascending, cursor-tied. Every response
includes `server_time`; the client stores that as the next `since` (never the device clock).
Tombstones are soft-deleted rows (`deleted_at` set, `rev` incremented) so deletions propagate too.
Supported collections: all except `auth_attempts`, `idempotency_keys`, `meta` (`SYNC_NOT_SUPPORTED`).

### 3.6 Error envelope and codes

Shape: `{error:{code, message, retryable, correlation_id, details?}}`; `message` is Arabic, digits
Western; logs are English.

| Code | HTTP | Arabic message | Retryable |
|---|---|---|---|
| `VALIDATION_FAILED` | 400 | «البيانات المدخلة غير صحيحة» | no |
| `INVALID_CURSOR` | 400 | «مرجع الصفحة غير صالح» | no |
| `REASON_REQUIRED` | 400 | «السبب مطلوب لهذه العملية» | no |
| `AUTH_REQUIRED` | 401 | «لازم تسجيل الدخول» | no |
| `AUTH_INVALID_PIN` | 401 | «الرقم السري غلط» | no |
| `AUTH_EXPIRED` | 401 | «انتهت الجلسة، أدخل الرقم السري تاني» | no |
| `AUTH_REVOKED` | 401 | «الجلسة اتقفلت» | no |
| `DEVICE_UNAUTHORIZED` | 401 | «جهاز الحساس غير معروف» | no |
| `FORBIDDEN` | 403 | «مالكش صلاحية للعملية دي» | no |
| `APPROVAL_LIMIT_EXCEEDED` | 403 | «المبلغ أكبر من حد الاعتماد بتاعك» | no |
| `AUTH_USER_INACTIVE` | 403 | «المستخدم موقوف» | no |
| `NOT_FOUND` | 404 | «السجل غير موجود» | no |
| `AUTH_LOCKED` | 423 | «تم قفل الحساب مؤقتاً بعد محاولات خاطئة» | no |
| `CONFLICT_VERSION` | 409 | «البيانات اتعدلت على جهاز تاني» | no |
| `IDEMPOTENCY_MISMATCH` | 409 | «نفس الطلب اتكرر ببيانات مختلفة» | no |
| `CYCLE_CLOSED` | 409 | «الدورة مقفولة ومينفعش تتعدل» | no |
| `CYCLE_ALREADY_ACTIVE` | 409 | «في دورة نشطة بالفعل في الصوبة دي» | no |
| `CYCLE_ALREADY_CLOSED` | 409 | «الدورة مقفولة بالفعل» | no |
| `CYCLE_HAS_DRAFT_DOCS` | 409 | «في فواتير أو مصاريف مسودة لازم تتقفل الأول» | no |
| `INVALID_PHASE_TRANSITION` | 409 | «المرحلة دي مش مسموحة بعد المرحلة الحالية» | no |
| `STOCK_INSUFFICIENT` | 409 | «الكمية المتاحة في المخزن أقل من المطلوب» | no |
| `SAFETY_STOCK_BLOCKED` | 409 | «الصرف هيوصل تحت حد الأمان» | no |
| `CREDIT_LIMIT_EXCEEDED` | 409 | «حد الائتمان للعميل اتعدى» | no |
| `OVERPAYMENT` | 409 | «المبلغ المدفوع أكبر من المتبقي» | no |
| `RETURN_EXCEEDS_SOLD` | 409 | «المرتجع أكبر من الكمية المبيعة» | no |
| `FIELD_DERIVED` | 409 | «الحقل ده محسوب ومينفعش يتخزن» | no |
| `PAYLOAD_TOO_LARGE` | 413 | «حجم البيانات أكبر من المسموح» | no |
| `RATE_LIMITED` | 429 | «محاولات كتير، حاول بعد شوية» | yes |
| `INTERNAL` | 500 | «حصل خطأ غير متوقع، جرّب تاني» | yes |
| `UPSTREAM_UNAVAILABLE` | 503 | «الخدمة مش متاحة دلوقتي» | yes |
| `LEGACY_STORE_RETIRED` | 410 | «طريقة الحفظ القديمة اتلغت» | no |
| `AI_NOT_CONFIGURED` | 501 | «خدمة التشخيص مش مفعّلة» | no |

### 3.7 Request lifecycle (one order everywhere)

authenticate → authorize (`permissions[]`) → validate shape/ranges → enforce body cap →
idempotency check → load with `If-Match` check → business guards (closed cycle, one active cycle,
safety stock, credit) → Firestore transaction → audit row → response.
Any throw after step 1 is mapped to the envelope; nothing is swallowed (INV-4).

---

## 4. Auth, roles, audit (D3)

### 4.1 PIN flow

1. `GET /auth/users` → id/name/colour only (lock screen tiles).
2. Client posts `{user_id, pin}`; PIN never leaves the request body and is never logged.
3. Server loads `users/:id`, verifies `scrypt(pin, salt) == hash` (format `"<salt>:<hex>"`, identical
   to the `PIN_HASH_USER_*` contract; `scripts/hash-pins.ts` writes that same format).
   Comparison is constant-time.
4. Wrong PIN → `failed_attempts+1`, `auth_attempts` row, `AUTH_INVALID_PIN`. 5 failures in 15 min →
   `locked_until = now + 15 min`, `AUTH_LOCKED` (423). Successful login resets both.
5. Success → server issues a session token **carrying the role and permissions**, writes a `sessions`
   row and an `audit_log` row `action:"login"`, returns the token. The client cannot choose a role:
   any `role` in the request body is ignored, and a token whose `role` differs from `users.role` is
   rejected at request time.

### 4.2 Roles and permissions (decision: 5 roles)

**Recommendation:** expand to the 5 PRD roles. The 3 legacy roles cannot express "may approve
expenses up to 2,000 EGP but may not issue stock" without per-user overrides, which would become a
second, unauditable permission system. Blast radius of expanding: seed data, the permission matrix,
rules (deny-all, so unchanged), and frontend menus. Blast radius of staying at 3: every one of those
permissions becomes an exception in code. **Proceed with 5**, with a legacy mapping used by the seed
script: `Admin→owner`, `Supervisor→supervisor`, `Operator→harvesting_lead`.

| Permission | owner | supervisor | harvesting_lead | storekeeper | accountant |
|---|---|---|---|---|---|
| `cycles.read` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `cycles.create` / `.update` | ✓ | ✓ | — | — | — |
| `cycles.phase` | ✓ | ✓ | — | — | — |
| `cycles.close` | ✓ | — | — | — | — |
| `cycles.amend_closed` | ✓ | — | — | — | — |
| `production.read` | ✓ | ✓ | ✓ | — | ✓ |
| `production.create` | ✓ | ✓ | ✓ | — | — |
| `expenses.read` | ✓ | ✓ | — | ✓ | ✓ |
| `expenses.create` | ✓ | ✓ | — | ✓ | ✓ |
| `expenses.approve` | ✓ | ≤ limit | — | ≤ limit | ≤ limit |
| `inventory.read` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `inventory.issue` | ✓ | ✓ | — | ✓ | — |
| `inventory.receive` / `.adjust` | ✓ | — | — | ✓ | — |
| `sales.read` | ✓ | ✓ | — | — | ✓ |
| `sales.create` / `.return` | ✓ | — | — | — | ✓ |
| `payments.create` | ✓ | — | — | — | ✓ |
| `telemetry.read` | ✓ | ✓ | ✓ | — | — |
| `telemetry.manual` | ✓ | ✓ | — | — | — |
| `reports.read` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `reports.financial` | ✓ | — | — | — | ✓ |
| `masterdata.read` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `masterdata.write` | ✓ | — | — | ✓ | ✓ |
| `users.manage` | ✓ | — | — | — | — |
| `audit.read` | ✓ | — | — | — | ✓ |
| `alerts.read` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `ai.diagnose` | ✓ | ✓ | — | — | — |

The matrix lives in one server module; the token carries the computed `permissions[]` so the client
can hide menus, and the server re-checks per request (client array is advisory only).

### 4.3 Session token

- Compact signed token: `base64url(payload) + "." + base64url(HMAC-SHA256(payload, SESSION_SECRET))`,
  built with Node `crypto` (no JWT dependency).
- Payload: `{v:1, sub, role, perms, sid, iat, exp}`. TTL **12 h**, absolute (no silent renewal; the
  UI re-locks). Every request: verify signature → check `exp` → look up `sessions/:sid` for
  `revoked_at` (single read, 60 s in-process cache) → compare `role` with `users.role`.
- Stored **in memory only** on the client. No `localStorage`, no cookie, no persistence → a reload
  always lands on the lock screen (R2), which is exactly the reported bypass bug's fix.

### 4.4 Lock-screen guarantee

- No endpoint issues a token without a PIN; there is no "remember me", no device binding, no refresh
  token, no offline token cache.
- Every app start = PIN. The first API call of a cold start is `/auth/login`; every other route
  returns `AUTH_REQUIRED`.
- Test (P2): no token → 401 on every resource; token minted for `harvesting_lead` claiming `owner` in
  the body → 403/401, never honoured; expired token → `AUTH_EXPIRED`; revoked token → `AUTH_REVOKED`.

### 4.5 Anonymous Firebase auth — reconciliation

The recorded `firebase.json` had the anonymous provider enabled while the product has a PIN lock.
**Decision:** the client never talks to Firestore. All reads/writes go through the API, which uses
the Admin SDK with a service account. Therefore the anonymous provider is **removed** from
`firebase.json`, and `firestore.rules` denies all client access (§8.1). Consequences, stated honestly:

- No `onSnapshot` realtime. Realtime is replaced by a 20 s delta poll while the screen is visible,
  an immediate poll on `visibilitychange`, and optimistic local writes from the Dexie outbox.
- An anonymous Firebase session grants nothing, because no client SDK path is authorised at all.
- Trade-off accepted: the farm gets one authoritative write path, server validation, audit, and
  idempotency, at the cost of ~20 s propagation instead of sub-second push.

### 4.6 Audit log

- **Every mutation** (create/update/delete/approve/issue/close/phase/login/logout/void/device ingest)
  writes exactly one `audit_log` row in the same transaction as the change. Field-level `changes`
  for updates; redacted fields (`pin_hash`, tokens) are never recorded.
- Denied attempts (`result:"denied"`) are logged for: role failures, closed-cycle writes, credit
  refusals, PIN failures (as `login_failed`).
- Query paths: `GET /audit-log?collection=&doc_id=` (record history), `?actor_user_id=` (user
  history), `?from=&to=` (owner review). Owner + accountant only.
- **Closed-cycle amendment** (`POST /cycles/:id/amend`): the only way to touch a closed cycle. Owner
  only, requires `reason`, writes one audit row per changed field, sets `amended_after_close:true`,
  and every report that reads that cycle exposes `amended: true` so the number is never silently
  different. R8 is thus honoured in spirit (immutable by default) with an auditable, visible
  exception instead of an unenforceable absolute.

---

## 5. Offline and sync contract (D4)

### 5.1 Dexie schema (client, `src/lib/data/**`)

One table per synced collection plus `outbox` and `sync_state`:

`{ docId, ...record, sync_state: "synced"|"pending"|"failed", local_rev, server_rev, server_updated_at }`

`outbox`: `{ id, method, path, body, idempotency_key, attempts, next_attempt_at, last_error_code,
last_error_message, created_at }`. **No business data in `localStorage`** (INV-5); the only
`localStorage` use permitted is a UI preference key (`theme`), never a record or a number.

### 5.2 Write path

1. Validate locally with the same schema module the server uses (`src/lib/data/schemas`).
2. Optimistic Dexie put (`sync_state:"pending"`, `local_rev+1`) → UI updates immediately.
3. Append to `outbox` with a client-generated `Idempotency-Key` (UUID v4) — generated once, reused on
   every retry of that write.
4. Flush: on `2xx` → replace the row with the server record (`synced`), drop the outbox item.
5. On `4xx` (non-retryable): **rollback** the optimistic row to its prior snapshot, mark
   `sync_state:"failed"`, surface the Arabic `error.message` in a persistent banner with the
   `correlation_id`, and keep the item in a "failed writes" list the user can inspect and discard.
   A 4xx is never retried automatically.
6. On network error / `5xx` / `429`: leave `pending`, exponential backoff 1 s → 2 s → 4 s → … capped
   at 5 min, max 10 attempts, then `failed` with the last message.
7. After any ack, refresh the affected lists via the delta feed rather than a full reload.

### 5.3 Conflict policy (shared farm workspace, two phones)

- Every mutable record has `rev`; `PATCH` sends `If-Match`. Server increments `rev` on success.
- Mismatch → `409 CONFLICT_VERSION` with the server record. The client keeps the user's local draft,
  shows «البيانات اتعدلت على جهاز تاني» with both versions, and offers two explicit actions:
  *use mine* (resend with the new `rev` after re-validation) or *use theirs* (discard local).
  **No silent last-write-wins, no silent merge.**
- Server-side last-writer-wins exists only for append-only rows, which cannot conflict by construction.
- **Same record edited offline on two devices**: the first flush wins; the second gets `409` and the
  explicit choice above. This is decided, not left open.

### 5.4 Immutability matrix

| Record | Rule |
|---|---|
| Closed cycle + all children (production, expenses, transactions, labour, movements, waste) | Read-only forever (`CYCLE_CLOSED`); Owner amendment via `/cycles/:id/amend` only |
| `sensor_readings`, `inventory_movements`, `payments`, `labour_entries`, `audit_log`, `chamber_phase_history` | Append-only; corrections are opposite rows |
| Issued invoice header | Only `status` advances (payment/void); lines frozen |
| `production` | Editable ≤ 24 h by author/lead; later Owner + audit |
| `cycles` setup fields | Editable while `status != closed`; `batch_id` and `start_date` freeze once a harvest exists |

### 5.5 Reconnect / catch-up

On `online` or app foreground: flush `outbox` in `next_attempt_at` order (serialised, one in flight),
then for each visible collection call `/sync/:collection?since=<stored server_time>` until
`has_more=false`. If `since` is older than 30 days, the client performs a bounded re-page (limit 200)
instead of a full collection pull, and shows «جاري تحديث البيانات». `server_time` from the last
response is the only clock used for `since`.

---

## 6. Telemetry ingestion (D5)

### 6.1 Device authentication (decision: per-device key)

`POST /telemetry/ingest` requires `X-Device-Key: <opaque 32-byte base32>`; the server stores only
`devices.key_hash` (SHA-256 + `DEVICE_KEY_PEPPER`), compares in constant time, and enforces
`is_active` + `chamber_id` match. The key is generated once by `POST /devices` and returned **once**.
A shared workspace token (`TELEMETRY_INGEST_TOKEN`) is supported only as a fallback for a single
gateway device and is recorded as legacy. Chosen because a leaked shared token would let any farm
write any chamber's readings, and rotation would require re-flashing every sensor.

### 6.2 Multi-depth compost temperature (decision: one row per depth)

`compost_temp` requires `depth_cm` (integer: 5 / 15 / 30 typically); each depth is a separate
`sensor_readings` row. Rows (not an array field) because: the 24 h chart queries one depth at a time,
pagination and retention apply per row, and Firestore array updates would rewrite the whole document.

### 6.3 Ingest contract

- Batch ≤ 200 readings, body ≤ 256 KB, one `ingest_batch_id`.
- Validation per reading: metric in whitelist; `depth_cm` required iff `compost_temp`; `value_milli`
  within a hard physical band (temp −20…60 °C, humidity 0…100 %, CO₂ 0…10,000 ppm, fan 0…3,000 rpm) —
  outside the band → `quality:"out_of_range"` and counted, not stored as `ok`; `recorded_at` skew
  > 10 min → `quality:"suspect"`.
- Response `{accepted, rejected:[{index,code}]}`; a partial batch is `200` with rejects listed, an
  auth failure is `401`, a shape failure is `400`. Every accepted reading is written with
  `source:"device"`, `is_manual_override:false`, `received_at` = server time.
- Idempotency: `(device_id, metric, depth_cm, recorded_at)` uniqueness is checked by a
  `where`-lookup inside the write transaction; a duplicate is skipped and reported as
  `rejected[{code:"DUPLICATE"}]`. Device retries therefore cannot double-count.

### 6.4 Manual override

`POST /telemetry/manual` (supervisor+) writes one reading with `source:"manual"`,
`is_manual_override:true`, `created_by`. It is never silently mixed: the chart response counts
`manual_count` per bucket, manual points carry a distinct marker in `data`, and alerts evaluate
automatic and manual readings separately (§6.5).

### 6.5 Retention, cost, and the 24 h chart

- Raw retention: 90 days (`sensor_readings` TTL via a scheduled `scripts/prune-telemetry.ts`; no
  Firestore TTL policy dependency). Nothing is downsampled or stored as an aggregate (INV-2).
- Chart: `GET /chambers/:id/telemetry?metric=&from=&to=&bucket=` — max range 24 h, buckets
  `5m|15m|1h`, at most 288 buckets. The server runs one indexed range query
  (`chamber_id ASC, metric ASC, recorded_at DESC`), computes `min/max/avg/count/manual_count` per
  bucket **at read time**, and returns at most 288 objects. Phone payload stays < 40 KB.
- `limits` in the response come from `settings/thresholds` for the chamber's current phase. Seeded
  values are **only** the PRD's documented ones: incubation compost 24–25 °C and 95 % RH; pinning
  compost 16–18 °C. Unset thresholds return `null` and produce no alert — no invented ranges.
- Alerts: `GET /alerts` compares the latest automatic reading per metric with the phase thresholds;
  a value outside the band for 2 consecutive readings → `env_deviation`. Manual readings never
  trigger `env_deviation` (R11) and instead produce a `manual_override_present` notice.

---

## 7. Money and the cost engine (D6)

### 7.1 One rounding rule (stated once, applied everywhere)

> **Money is an integer number of piastres. A division is performed exactly, then rounded
> half-up (away from zero) to the nearest piastre, `divRound(num, den) = sign × floor((|num| + den/2)
> / den)`, at the single point where a derived money figure is produced. When one fixed pool is
> split across several recipients, the pool is apportioned by largest remainder on top of `divRound`
> so the parts sum exactly to the pool.**

Nothing else rounds: no per-line rounding, no intermediate rounding, no `toFixed` in business logic.
Money leaves the API as a decimal string in piastres, formatted by the UI to 2 decimals. Ratios are
basis points, rounded half-up on the final step. Currency default **EGP** (PRD §17 Q4; note §15.3
mislabels it Q3 — Q4 is authoritative, conflict recorded in §13.10).

### 7.2 Biological efficiency

`BE % = (Σ production.net_weight_g ÷ cycles.compost_dry_weight_g) × 100`
→ `be_bp = divRound(net_weight_g × 1,000,000, compost_dry_weight_g)`.
If `compost_dry_weight_g` is null → `be: null` with `reason:"BE_INPUT_MISSING"`; **no wet-to-dry
factor is invented** (§13.17).

### 7.3 Cost pools and the P&L

| Pool | Source of the fact | Per-cycle derivation |
|---|---|---|
| Materials | `inventory_movements` where `cycle_id` and `type in (issue, waste)` | `Σ divRound(qty_milli × unit_cost_piastres, 1000)` |
| Labour — harvest | `labour_entries` for the cycle | `Σ amount_piastres` |
| Labour — fixed | `payroll_entries` (monthly) | monthly amount × (cycle days in month ÷ chamber operating days in month), apportioned by largest remainder across that chamber's cycles |
| Rent | `greenhouses.rent_amount_piastres` + `rent_period` | `divRound(monthly_rent × cycle_operating_days, 30)` — PRD §9.3 verbatim, where `monthly_rent` = `rent_amount` if period is monthly else `divRound(rent_amount, 12)` |
| Utilities | `utility_readings` per chamber+period | chamber month amount × (cycle days ÷ 30), largest remainder |
| Depreciation | `assets` straight line, chamber-scoped | `monthly_depreciation × cycle_days ÷ 30`; farm-level assets pooled by area-days |
| Maintenance | `expenses` type `maintenance` **only** — `maintenance_logs.cost_piastres` is display, not money (**superseded 2026-11-03, §13.28**; the row originally read "`expenses` type `maintenance` + `maintenance_logs.cost_piastres`") | the approved ledger sum |

`net profit = total sales − (materials + labour + rent allocation + utilities + depreciation + maintenance)`
— PRD §14.3 verbatim. `total sales` = `Σ signedQty × unit_price` over non-return lines minus returns.
`initial_investment_piastres` is **capital injected, not a cost** and is excluded from the P&L (it is
reported separately, with a reconciliation line). PRD §6.1's
`(initial_investment + expenses) − revenue` double-counts the same money; §13.4 records that.

`cost per kg (per grade) = divRound(total cycle cost × grade_net_g, total_net_g × 1000)` in piastres
per kg. Overall `cost/kg = divRound(total_cost_piastres × 1000, total_net_g)`.

### 7.4 Allocation engine (overhead, fixed labour, depreciation)

1. Determine the **pool** (integer piastres) and the eligible recipients.
2. **Eligible chambers = chambers that had an active cycle for ≥ 1 day in the period.** A chamber in
   `maintenance` or `idle` all period receives nothing (PRD §2.3: overhead only on operating chambers).
3. Weight = `shelf_area_cm2 × operating_days` (`overhead_basis:"area_days"`); fixed labour and
   chamber depreciation use `operating_days` only.
4. Share = `divRound(pool × weight_i, Σweights)`, then apply largest remainder so `Σ share = pool`.
5. Zero total weight → the pool stays unallocated and the report shows it as `unallocated_piastres`
   (never divided by zero, never silently dropped).

### 7.5 Worked reference values (build these as tests in P6)

| Case | Input | Expected |
|---|---|---|
| Cycle rent | monthly rent `125000`, operating days `17` | `divRound(125000×17, 30) = 70833` piastres = 708.33 EGP |
| BE | net `1234567` g, dry compost `5000000` g | `2469` bp = 24.69 % |
| Cost/kg | total cost `1000000` piastres, net `1250000` g | `800` piastres/kg = 8.00 EGP/kg |
| P&L | sales `2000000`; materials `400000`, labour `200000`, rent `70833`, utilities `50000`, depreciation `29167` | costs `750000`; **profit `1250000`** piastres |
| Overhead (exact split) | pool `100000`, weights `6000/6000/1000` | `46154 / 46154 / 7692` = `100000` |
| Overhead (remainder) | pool `100000`, weights `1/1/1` | `33334 / 33333 / 33333` = `100000` (not `99999`) |

### 7.6 Read paths (no stored aggregates — INV-2)

| Number | Served by |
|---|---|
| Cycle revenue / materials / labour | Firestore **aggregation queries** (`sum`) over indexed ranges, plus `count` for rows |
| Cycle cost pools | aggregation per pool, then integer addition in the handler |
| `petty_cash.current_balance` | `opening + Σin − Σout` via `sum` over `petty_cash_transfers`, `payments`, `expenses` |
| `inventory_items.qty_on_hand` | `sum(qty_milli)` per `item_id` with a direction sign per `type` |
| Invoice totals / customer outstanding | `sum` over `transactions` and `payments` per `invoice_id` |
| Dashboard KPIs | one handler, one `from/to`, aggregation per collection, integer maths |
| BE, yield, cost/kg | formula on top of the above |

Every aggregation result is an integer in piastres or milli-units; the handler is the only place a
ratio or per-kg figure is produced. If a query would need an unindexed combination, the fix is an
index entry (§2.4), never a cached total.

---

## 8. Security and hardening (D7)

### 8.1 `firestore.rules` — replacement per collection

Because the client never talks to Firestore (§4.5), the replacement is a deny-all, with one explicit
clause per collection so a future change cannot silently re-open something. Shapes below are policy,
not code.

| Collection | Client read | Client write | Enforced instead by |
|---|---|---|---|
| `users` | deny | deny | API: PIN + `users.manage`; `pin_hash` never leaves the server |
| `sessions`, `auth_attempts` | deny | deny | API only |
| `settings`, `meta` | deny | deny | API; owner-only writes |
| `greenhouses`, `varieties`, `partners` | deny | deny | API + `masterdata.*` |
| `cycles`, `chamber_phase_history`, `operational_logs` | deny | deny | API + cycle guards |
| `production`, `waste_logs` | deny | deny | API + 24 h window + RBAC |
| `inventory_items`, `inventory_movements` | deny | deny | API + stock/safety guards |
| `customers`, `suppliers`, `price_list_items` | deny | deny | API + `masterdata.*` |
| `invoices`, `transactions`, `payments` | deny | deny | API + credit/return guards |
| `expenses`, `petty_cash`, `petty_cash_transfers` | deny | deny | API + approval limits |
| `employees`, `labour_entries`, `payroll_entries`, `utility_readings` | deny | deny | API + RBAC |
| `assets`, `maintenance_logs` | deny | deny | API + owner |
| `sensor_readings`, `devices` | deny | deny | API + device key |
| `audit_log`, `idempotency_keys` | deny | deny | API; append-only |

A catch-all deny sits above the list as a backstop. The anonymous provider is removed from
`firebase.json`. **Honest trade-off:** there is no per-user isolation and none is claimed (PRD R5/R6 —
one shared workspace); every authenticated farm user can read every record their role permits, and
all enforcement is server-side.

### 8.2 Secret inventory

| Name | Where | Purpose | Rotation |
|---|---|---|---|
| `SESSION_SECRET` | server env | signs session tokens | rotate → all sessions invalid (acceptable: PIN re-entry) |
| `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` | server env | Admin SDK | new service-account key, redeploy |
| `PIN_HASH_USER_1..4` | server env (seed only) | initial PIN hashes, `"<salt>:<hex scrypt>"` | re-run `scripts/hash-pins.ts` → redeploy |
| `DEVICE_KEY_PEPPER` | server env | device key hashing | rotate requires re-issuing device keys |
| `TELEMETRY_INGEST_TOKEN` | server env (legacy fallback) | single gateway | rotate + redeploy |
| `STORE_WRITE_TOKEN`, `VITE_STORE_WRITE_TOKEN` | **retired** | legacy blob writes | deleted from env |
| `VITE_API_BASE_URL` | client (public) | API base | n/a |
| service-account JSON | never committed (`.gitignore`) | local scripts only | n/a |

`.env.example` is created in P0 with **names + purpose only, no values**. `.env` is never read,
printed, or copied (it does not exist here); if it appears later it stays off-limits.

### 8.3 Validation and abuse limits (INV-6)

Body cap 64 KB / 256 KB (bulk) / 413 on overflow; `limit` ≤ 200 on every list; batch caps (production
50 rows, telemetry 200, invoice lines 50); string lengths per §2.0; enum whitelists everywhere;
numeric ranges (weights ≥ 0 and ≤ 100,000 kg/row, money ≥ 0 and ≤ 10^10 piastres, days 0…400,
bp 0…10000); referential existence checks inside the transaction; `Idempotency-Key` required on
creates; rate limits per §3.1; PIN lockout; device-key lockout after 20 consecutive 401s (flag
`is_active:false` + alert). No endpoint accepts an arbitrary field map — unknown keys are rejected
`VALIDATION_FAILED` (mass-assignment guard).

---

## 9. Verification and observability (D8)

### 9.1 Test matrix

| Area | Type | Assertion |
|---|---|---|
| `money` helper | unit | `divRound` half-up incl. negatives; piastre string round-trip; no float |
| Allocation engine | unit | the six worked cases in §7.5, incl. `Σ parts = pool` |
| Cycle rent / BE / cost-kg / P&L | unit | formula outputs exactly the §7.5 numbers |
| Validators | unit | unknown key rejected; enum/range/length failures produce codes |
| Pagination | unit + integration | cursor round-trip, tampered cursor → `INVALID_CURSOR`, never more than `limit` |
| Idempotency | integration | same key twice → one record, second is a replay; different body → `409` |
| Auth | integration | wrong PIN → no token; right PIN → token with server role; body role ignored; expired/revoked rejected; lockout after 5 |
| Audit | integration | exactly one row per mutation; denial rows for closed-cycle writes |
| Immutability | integration | every child write on a closed cycle → `CYCLE_CLOSED` |
| Stock | integration | issue beyond stock → `STOCK_INSUFFICIENT`; below safety → `SAFETY_STOCK_BLOCKED`; weighted-average frozen |
| Sales | integration | credit limit blocks invoice; return > sold blocked; invoice total = Σ lines |
| Telemetry | integration | 200-row batch accepted, bad rows reported; duplicate `(device,metric,depth,recorded_at)` skipped; manual flag preserved through the chart |
| Rules | emulator (`firebase emulators:exec`) | unauthenticated read/write on every collection denied — **UNVERIFIED if no Java/emulator** |
| Contract shape | integration | no response exceeds 200 records or 256 KB; list without `limit` still paginates |
| **100k regression** | integration | see §9.2 |

### 9.2 The 71767 regression test (assertion stated, not "a performance test")

Seed **100,000 `production` rows** for one cycle in 250 bounded batches of 400 (the only write shape
the API allows), then assert:

1. **Correctness:** `GET /cycles/:id/report/performance` and `/report/pl` return `total_harvest_g`
   and material cost **exactly equal** to sums the test computes independently from the seeded rows
   (integer equality, no tolerance).
2. **Flat write cost:** the p95 latency of the last 20 batch calls is **≤ 3×** the p95 of the first
   20, and total wall time < 10 min. A blob rewrite grows linearly with total records and fails this.
3. **Bounded shape:** every request body ≤ 256 KB and every response ≤ 200 records; the write
   response for row #100,000 is the same single-record envelope (< 2 KB) as row #1.
4. **No whole-collection read:** instrument the repository adapter and assert the report path issues
   only indexed range/aggregation calls — never a read of the parent collection.
5. **The 71,767th record specifically:** insert record #71,767 and assert its write latency is within
   2× of record #1 (the incident's exact failure point).

Runs against the Firestore emulator; if the emulator cannot start here, the test is reported
**UNVERIFIED** with the reason, and the unit-level derivation tests still run.

### 9.3 Logs and metrics

Structured JSON logs (one line per request): `correlation_id`, `route`, `method`, `status`, `code`,
`duration_ms`, `user_id` (never the PIN/token), `record_count`, `bytes_in/out`. Counters to watch:
write failures by code, outbox depth reported by clients (`POST /health/client-report` optional, or
client-side only), auth failures/lockouts, telemetry accept/reject rate, aggregation duration,
`409 CONFLICT_VERSION` rate. No business row values in logs.

### 9.4 Gate reality here

`npm run lint` (`tsc --noEmit`) and `npm test` (Vitest) are runnable once P0 installs. `npm run build`
**cannot pass** until the frontend creates `index.html` + `src/main.tsx` (neither exists); it is
reported BLOCKED with that reason every phase. `firebase-tools` is added as a **devDependency**
(recorded in §13.20) purely for the emulator; if it cannot run, rules verification is UNVERIFIED.

---

## 10. Seed, cutover, rollback (D9)

### 10.1 Seed (`scripts/seed.ts`) — idempotent

Deterministic document ids, `set(..., {merge:false})` only when the content hash differs (so a
second run writes nothing and `rev` does not move):

| Doc | Values (documented only) |
|---|---|
| `users/1..4` | `1` إدارة عامة (مؤمن) `owner`, `2` إدارة عامة (محمود) `owner`, `3` المشرف المناوب `supervisor`, `4` المشغل الفني `harvesting_lead` (PRD §3.1 + legacy mapping) |
| `users/1..4` PINs | `[PIN_USER_1_redacted]`, `[PIN_USER_2_redacted]`, `[PIN_USER_3_redacted]`, `[PIN_USER_4_redacted]` — hashed from `PIN_HASH_USER_*` if present; otherwise seeded **locked** (`pin_hash:null`) and the script prints «عيّن أرقام سرية قبل التشغيل». Dev/test only may use the documented defaults behind `--with-documented-pins` |
| `greenhouses/1` | name «صوبة 1», `code:"GH01"`, areas/capacity `null` **pending real values** — no invented m², rent, or capacity |
| `cycles/4` | `cycle_number:"هبل"`, `start_date:"2026-07-18"`, `greenhouse_id:"1"`, `initial_investment_piastres:45400`, `status:"active"` |
| `petty_cash/1` | `opening_balance_piastres:0`, `opened_at:"2026-07-18"` (so the derived balance shows `0`, matching the old `current_balance:0`) |
| `varieties/1` | «هبل», phase template = the §8.2 default durations |
| `settings/*` | the four config docs (§2.2.3) |
| `meta/counters` | `cycles:5`, `greenhouses:2` … = max existing id + 1 |

Absent PRD values (areas, rent, capacity, insulation, safety stock) are seeded `null`, **not guessed**;
the UI must show «غير محدد» and the reports must degrade (no alert, `BE:null`) rather than invent.

### 10.2 Legacy import (`scripts/import-legacy.ts`)

If a `shared-data.json` appears later: read-only, maps the keyed-object shape (`{ "4": {...} }`) into
documents with the same string ids, converts EGP numbers to piastres once (`×100`, integer-checked),
converts `greenhouse_id`/`cycle_id` to strings, and **drops** `petty_cash.current_balance` into
`opening_balance_piastres` after reconciling it against any movements (if a movement is imported, the
opening balance is `current_balance − Σmovements` so the displayed number is unchanged). Idempotent by
doc id + content hash; every imported doc gets `audit_log action:"create"` with `actor:"import"`.

### 10.3 `petty_cash.current_balance` migration

Stored `0` → `opening_balance_piastres: 0`; no movement rows exist, so the derived balance is `0`.
The value on screen does not change. If movements are imported later, §10.2's reconciliation keeps the
screen value identical. The field name disappears from the API response and is replaced by
`current_balance_piastres` (derived) — one contract change, stated in §3.

### 10.4 Cutover and legacy retirement

- **First deploy** (no live farm yet): seed → verify counts → flip `settings/app.write_mode:"api"`.
- **Dexie → Firestore push** (`scripts/push-dexie.ts`): accepts a Dexie export JSON, groups by
  collection, pushes in batches of 400 with `Idempotency-Key` derived from
  `hash(collection + docId + rev)` so a re-run cannot duplicate, records a per-collection cursor, and
  writes a `meta/cutover` doc with counts. Partial failure: the script stops, leaves `write_mode`
  untouched, and prints the failed ids; the farm keeps working on the old client until a clean run.
- **Old client cannot resurrect blob writes:** `POST /api/store` returns `410 LEGACY_STORE_RETIRED`
  before reading the body; `STORE_WRITE_TOKEN` removed from env; rules deny client Firestore writes,
  so even a cached old bundle cannot write directly.
- **Rollback:** `scripts/backup.ts` exports every collection to `backups/<ts>/<collection>.json`
  before cutover; `scripts/restore.ts` re-imports by doc id with `merge:false` and the same
  idempotency scheme. `settings/app.write_mode:"frozen"` makes every write endpoint return
  `503 UPSTREAM_UNAVAILABLE` (read-only mode) without a deploy — the farm can read while a bad cutover
  is undone. No git ⇒ the backup file is the rollback artefact.

---

## 11. Build order (P0–P7)

Each phase is independently shippable and has a runnable exit criterion. Commands are exact.

### P0 — Repo bootstrap, baseline, envelope

**Files:** `package.json`, `package-lock.json` (generated), `tsconfig.json`, `vite.config.ts`,
`vitest.config.ts`, `firebase.json`, `.firebaserc`, `.env.example`, `.gitignore`, `vercel.json`,
`firestore.rules` (deny-all placeholder), `firestore.indexes.json` (`{indexes:[],fieldOverrides:[]}`),
`src/test/setup.ts`, `api/index.ts`, `api/lib/{env,logger,errors,money,validate,http,pagination,idempotency,firebase-admin,auth}.ts`,
`api/routes/health.ts`, `scripts/hash-pins.ts`.
Scripts: `dev`, `build` (`tsc -b && vite build`), `lint` (`tsc --noEmit`), `test` (`vitest run`).
Deps pinned to the recorded stack + `firebase-admin`, `zod`; dev `firebase-tools`,
`@firebase/rules-unit-testing`, `fake-indexeddb`, `jsdom`.
**Exit:** `npm install` exits 0 → `npm run lint` exits 0 → `npm test` runs and reports `1 passed, 0 failed`
(health handler + `divRound` table) → `npm run build` reported **BLOCKED (frontend: missing
index.html/src/main.tsx)**. No backend file may claim a green build.

### P1 — Schema, rules, indexes, seed

**Files:** `src/lib/data/schema/*.ts` (collection types + S/D markers), `api/lib/repo/*`
(`firestore.ts` + `memory.ts` test adapter), `firestore.rules`, `firestore.indexes.json`,
`scripts/seed.ts`, `scripts/import-legacy.ts`, `scripts/verify-rules.ts`, tests.
**Exit:** `npx tsx scripts/seed.ts` twice → second run prints `0 written, 12 unchanged`, and
`users/1..4`, `cycles/4`, `greenhouses/1`, `petty_cash/1` exist with the documented values; every
index in §2.4 present in the JSON; rules test via emulator or **UNVERIFIED**.

### P2 — Auth, roles, audit

**Files:** `api/routes/auth.ts`, `api/lib/auth.ts`, `api/lib/permissions.ts`, `api/lib/audit.ts`.
**Exit:** tests prove: wrong PIN → 401 + attempt row; 5th failure → 423; correct PIN → token whose
`role` equals `users.role`; body-supplied role ignored; tampered signature → 401; expired → `AUTH_EXPIRED`;
revoked → `AUTH_REVOKED`; one audit row per login.

### P3 — Core API

**Files:** `api/routes/{master-data,cycles,production,inventory,sales,finance,sync,audit}.ts`,
`api/lib/{guards,aggregate}.ts`.
**Exit:** contract tests: every list route honours `limit`/`cursor`; no response > 200 records or
256 KB; `Idempotency-Key` replay produces one record; oversized body → 413; unknown field → 400;
`rev`/`If-Match` mismatch → 409; second active cycle in one chamber → `CYCLE_ALREADY_ACTIVE`;
closed cycle child write → `CYCLE_CLOSED`.

### P4 — Offline/sync contract

**Files:** `src/lib/data/{db,outbox,sync,api-client}.ts`, `src/lib/{money,errors}.ts`; server side
finishes `/sync` + conflict codes.
**Exit:** `fake-indexeddb` tests: failed 4xx rolls back and surfaces the Arabic message; 5xx retries
with backoff and succeeds; duplicate flush does not duplicate a record; `409` presents both versions;
reconnect drains the outbox in order and advances `server_time`.

### P5 — Telemetry

**Files:** `api/routes/telemetry.ts`, `api/lib/device-auth.ts`, `scripts/prune-telemetry.ts`.
**Exit:** 200-reading batch accepted with rejects reported; manual and automatic readings
distinguishable in storage **and** in the chart buckets; duplicate reading skipped; 24 h chart ≤ 288
buckets; range > 24 h → `RANGE_TOO_LARGE`.

### P6 — Cost engine

**Files:** `api/lib/cost-engine.ts`, `api/routes/reports.ts`, `api/lib/allocation.ts`.
**Exit:** the six §7.5 cases pass exactly; aggregate reads only (asserted via the repo adapter);
`BE:null` when dry weight is missing; overhead pools conserve to the piastre.

### P7 — Tests, 100k regression, hardening

**Files:** `src/test/backend/**`, `scripts/load-100k.ts`, dependency/security review notes.
**Exit:** `npm run lint` 0; `npm test` green including the §9.2 assertions; no `@ts-ignore`, `any`,
empty `catch`, or skipped test (grep gate); rules verified or UNVERIFIED; `npm run build` BLOCKED
with reason.

### 11.8 Handoff map (Prompt 2 §10)

| Build needs | Where |
|---|---|
| Exact file paths per phase | §11 phases + §5.1 file lists |
| Field list with types + S/D | §2.2 (every collection) |
| Endpoint contract, errors, pagination | §3.1–§3.7 |
| Auth + audit behaviour | §4 |
| Sync/retry/rollback semantics | §5 |
| Formula + rounding reference values | §7.2–§7.5 |
| Rules + secrets | §8.1–§8.2 |
| Test list incl. 100k | §9.1–§9.2 |
| Seed/cutover/rollback | §10 |
| Runnable exit criterion per phase | §11 |

For `03-frontend-plan.md`: the endpoint table (§3.3–§3.4), the envelope (§3.6), the token shape (§4.3),
and the list of derived numbers (§2.3) are the contract. For `05-testing-plan.md`: §9 is the seam map.
For `08-push-release.md`: env **names** are §8.2; the build blocker is §9.4.

---

## 12. Invariants coverage (INV → enforcing rule)

| INV | Enforced by |
|---|---|
| **INV-1** no blob | §3.1 single-record/page rule; `POST /api/store` → 410; 100k test assertion 3–4 |
| **INV-2** no stored aggregate | §2.3 derived-only list; `FIELD_DERIVED` rejection; `petty_cash.current_balance` and `inventory.qty_on_hand` removed as stored fields; §7.6 aggregation reads |
| **INV-3** S/D explicit | §2.2 marks every field; schema types split `Stored*`/`Derived*`; a write to a `D` field fails |
| **INV-4** no swallowed errors | §3.7 lifecycle; §5.2 rollback + visible Arabic error + retry queue; `catch` gate in P7; `correlation_id` everywhere |
| **INV-5** no localStorage | §5.1 Dexie only; token in memory; delta feed `/sync/:collection` |
| **INV-6** explicit limits | §3.1 caps + cursor pagination; §8.3 validation table |
| **INV-7** typed money | §7.1 integer piastres + one `divRound`; money as string on the wire; no float in the helper |
| **INV-8** server auth | §4.1–§4.4 scrypt verify, server-issued role, session revocation, audit row per mutation, forged-role test |
| **INV-9** single source of truth | §2.2.13 movements own stock, §2.2.10 production owns weight, §4.5 one write path, §13.6 removes duplicated readings |

---

## 13. Deviations from PRD (default chosen · why · blast radius)

### 13.0 Open questions — every one resolved

PRD §17 numbers Q1–Q22 and PRD §15.3 re-numbers a subset as Q1–Q6; both are resolved here. Nothing
is left as a question to the user.

| Q | Question | Default chosen | Blast radius |
|---|---|---|---|
| Q1 | Fields of the 9 empty tables | Implemented in §2.2 from §5.4, with S/D corrections | Schema is the contract; no UI exists yet to break |
| Q2 | `cycle_number` convention | Variety label; `batch_id` is the unique code (13.7) | Reports group by `batch_id` |
| Q3 | How harvest is measured | Kilograms, integer grams; Grade C for industry | One unit field; boxes not modelled |
| Q4 | Currency | **EGP** (13.10) | One config value |
| Q5 | Petty-cash operations | Opening balance + `petty_cash_transfers` + cash receipts/expenses | Accountants get an explicit top-up flow |
| Q6 | Partners' profit share | `share_bp` stored; `profit_share_piastres` derived from cycle profit | Payouts stay manual; report-only |
| Q7 | Round or decimals for money | Integer piastres, one half-up rule (§7.1) | All payloads are integers |
| Q8 | Approval limits per role | `settings/approval_limits` (13.15) | Config-only change |
| Q9 | Rent contracts + farm-rent split basis | Rent per chamber stored; overhead split by **area-days** (13.16) | One config switch recomputes shares |
| Q10 | Senses: sensors or manual | Both — device ingest + `is_manual_override` (§6) | None; manual is a first-class path |
| Q11 | `operational_logs` daily or per task | One row per `(cycle, date, shift)` (13.23) | Unique constraint; UI logs a shift |
| Q12 | Employees linked to a cycle | Both: `employees.chamber_id` for fixed staff, `production.worker_id` + `labour_entries.cycle_id` for harvest | No schema change; two entry paths |
| Q13 | Reference schedule per variety | `varieties.phase_template`, seeded with the §8.2 default durations | Calendar is editable per variety |
| Q14 | Flush-3 viability test | Derived marginal revenue (avg grade price × template yield) vs marginal cost (labour/kg + packaging); threshold in `settings` | A recommendation, never a hard block |
| Q15 | Casing quantity standard | `varieties.casing_g_per_m2`, nullable | Unset ⇒ no target shown |
| Q16 | 5 roles or 3 + permissions | **5 roles** (13.3) | Seed + matrix + menus |
| Q17 | Actual safety-stock numbers | Per-item input, seeded `null` (13.24) | Alerts stay silent until set |
| Q18 | Customer pricing model | Per customer **per grade** (`price_list_items`), manual override allowed per invoice line | Price entry per customer/grade |
| Q19 | Credit limit derived or entered | Entered (`credit_limit_piastres`); outstanding/available derived | Accountant sets it |
| Q20 | Rebuild order (data / lock screen / UI) | Schema → auth/audit → core API → sync → telemetry → cost engine (P0–P7) | Frontend follows; backend order is fixed |
| Q21 | Budget and timeline | **Not a backend decision**; no schema or API impact | None |
| Q22 | Sensors first or sales first | Both after the core API: telemetry P5, sales is already in P3, reports P6 | If sales must ship first, swap P4/P5 order — no dependency |
| §15.3 Q1 | Who edits a closed cycle | Owner only, with reason + audit (13.22) | Reports expose `amended:true` |
| §15.3 Q2 | Approval limits per role | Same as Q8 (13.15) | Config-only |
| §15.3 Q3 | Currency | Same as Q4 — EGP, and §15.3's "Q3" label is the typo | None |
| §15.3 Q4 | Inventory ↔ production relation | Inventory = **consumed inputs**; production = **output**; both link through `cycle_id` | Reports read materials from movements, output from production |
| §15.3 Q5 | Partners take a profit share | Yes, by `share_bp`, report-only (Q6) | Payout is a manual expense |
| §15.3 Q6 | `cycle_number` convention | Same as Q2 (13.7) | None |

### 13.1–13.32 Deviations

| # | Item | Default chosen | Why | Blast radius |
|---|---|---|---|---|
| 13.1 | Prompt §2 claims existing code/config | Treat repo as **greenfield**; P0 scaffolds `package.json`/tsconfig/vite/vitest/firebase/rules/indexes | Those files do not exist here (§0) | Build starts one phase earlier; no legacy code is "ported" |
| 13.2 | Direct Firestore client + anonymous auth + `onSnapshot` | **API-only** access, anonymous provider removed, 20 s delta poll | Rules cannot express per-role validation/audit; PIN auth + Admin SDK gives one auditable path (INV-8, INV-4) | No realtime push (~20 s propagation); Dexie outbox handles offline |
| 13.3 | 3 roles vs 5 (Q16) | **5 roles** + permission matrix (§4.2), legacy mapped in seed | 3 roles cannot express approval/issue/close separately without per-user exceptions | Seed, matrix, menus; rules unchanged (deny-all) |
| 13.4 | P&L = `(initial_investment + expenses) − revenue` (§6.1) | `initial_investment` is **capital**, excluded from cost; reported separately | Counting it as cost double-counts the same money | Reports show one extra reconciliation line |
| 13.5 | `petty_cash.current_balance` stored | **Derived**; opening balance stored; new `petty_cash_transfers` | INV-2 | Old field name gone from API; screen value unchanged (`0`) |
| 13.6 | `operational_logs` carries `air_temp/compost_temp/humidity/co2/fan_speed` | Numeric readings live **only** in `sensor_readings` (`is_manual_override`) | One reading must exist once (INV-9); the 24 h chart already reads there | Frontend reads readings from one endpoint instead of two classes of log |
| 13.7 | `cycle_number` as batch number (Q6) | Stays the **variety label** (`"هبل"`); `batch_id` is the unique code | Preserves the real seed value and the PRD §5.1 warning | Reports group by `batch_id`, not `cycle_number` |
| 13.8 | 12 collections only | **+21** new collections and 34 in total (customers, suppliers, invoices, payments, price lists, movements, labour/payroll, utility reads, maintenance, varieties, devices, sessions, auth attempts, audit, idempotency, telemetry, phase history, waste logs, transfers, meta, settings) | Each PRD section names a concept with no home; INV-2 needs movement rows | More schema/tests; each maps to a named PRD section (§1) |
| 13.9 | Money as `number` | Integer **piastres**, string on the wire | INV-7 | All write payloads/tests use integers; UI formats |
| 13.10 | Currency (Q4 / mislabelled Q3) | **EGP**, `settings/app.currency` | PRD §17 Q4 | One config value; §15.3's Q3 label treated as a typo |
| 13.11 | `monthly_rent` + `annual_rent` both stored | `rent_amount_piastres` + `rent_period`; the other is derived | Storing both allows drift (INV-9) | Field names differ from §5.4; documented in §2.2.4 |
| 13.12 | `construction_depreciation` on `greenhouses` | Owned chamber = `assets` row `chamber_structure` | Depreciation belongs with assets (§2.2) and must be auditable | One extra asset row per owned chamber |
| 13.13 | Areas as m² decimals | Integer **cm²** | Deterministic arithmetic; no float areas | UI converts |
| 13.14 | Stock issue creates an expense row (R12) | Issue creates an **`inventory_movements`** row carrying the cycle cost; no expense row | Two rows for one fact would break INV-9 and double-count in the P&L | Reports read materials from movements, not expenses |
| 13.15 | Approval limits (Q2/Q8) | owner ∞, supervisor 2,000 EGP, lead 500, storekeeper 2,000, accountant 10,000 — `settings/approval_limits` | Sensible starting numbers, one config doc | Config-only change |
| 13.16 | Overhead basis (Q9) | **area-days** (`shelf_area_cm2 × operating_days`) | PRD says "بالنسبة والتناسب" with no formula | One config switch; all shares recomputed |
| 13.17 | BE input | Requires `compost_dry_weight_g`; no wet→dry factor invented | The PRD's BE uses dry weight, and no dry-matter % is documented | BE is `null` until entered — honest rather than wrong |
| 13.18 | AI diagnosis (§13.3) | `POST /ai/diagnose` exists and returns **501 AI_NOT_CONFIGURED**; no provider, no image storage chosen | No provider/Storage decision in the PRD; inventing one adds cost and a secret | Feature visibly deferred, contract stable |
| 13.19 | 48 h harvest forecast (§13.4) | Deterministic trend over the last 7 harvest days for the same chamber+flush, `confidence` reported | No model/data source is specified; a stated heuristic beats a fake ML call | Forecast is labelled `low/medium` confidence |
| 13.20 | Dependencies | Add `firebase-admin`, `zod` (runtime), `firebase-tools`, `@firebase/rules-unit-testing`, `fake-indexeddb`, `jsdom` (dev) | Admin SDK is required for the API/seed; zod prevents hand-written validation drift; the rest are the documented test stack | Install time + lockfile |
| 13.21 | "7 sensors" (§4.4/§18.2) vs 5 rows (§7.2) | 5 metric families; compost temp = N depth probes (one row per depth) | The two PRD statements conflict; §7.2 is the detailed table | Chart shows one line per depth; device count is data, not schema |
| 13.22 | Closed cycle "immutable" (R8) | Immutable by default; Owner-only `amend` with reason, audit, and `amended_after_close` surfaced in reports | Absolute immutability plus "who edited a closed cycle" (Q1) cannot both hold; an audited exception is honest | Reports can show `amended:true` |
| 13.23 | `operational_logs` cadence (Q11) | One row per `(cycle, date, shift)` | Matches farm shifts; prevents duplicate logs | Unique constraint enforced |
| 13.24 | Safety stock numbers (Q17) | Per-item input, seeded `null`; alerts only when set | No real numbers documented | No false alerts; operator must set them |
| 13.25 | `src/firestore-service.ts` in Prompt 2's file list | **Not created** (API-only client) | A Firestore client service would contradict §4.5 | Frontend uses `src/lib/data/api-client.ts` |
| 13.26 | Prompt directory name | Referenced as `"prompts "` (trailing space) | That is the real name | Anyone scripting paths must quote it |
| 13.27 | **Backend is Convex**, not Firestore + Vercel serverless — the stack Prompt 1 §2 names "do not substitute", and Prompt 1 §9 HARD DON'Ts (`prd.md`, "Do not change the stack … without writing the reason into the deviations table") allows the change only on these terms | Convex functions on a Convex deployment; `api/lib/repo/sqlite.ts` is the local parity engine during the move | Owner decision 2026-11-03: the owner is not a technical operator, and Firebase made them do the steps by hand — console, service-account key, index deploys, rules deploys. The brief is that the agent owns backend, deployment and operations end to end, and Convex is the backend that can be driven from a CLI with no console open. The PRD weighed features, never operator cost. **Dexie stays** — Prompt 1 §2 "Device reality" and PRD §16.1 make offline-first a product requirement and Convex has no durable device cache | The transport under every route. The HTTP surface, the money engine, the 34 collections and the §14.3 P&L do not change. `firestore.rules` and `firestore.indexes.json` retire only once the Convex path passes the same behavior tests |
| 13.28 | Maintenance pool source (§7.3 "direct sum" of `expenses` **plus** `maintenance_logs.cost_piastres`) | Approved `expenses` rows of type `maintenance` only; the log's `cost_piastres` is display, not money | Two sources with no key between them charge one workshop job twice — once when the farmer logs it, once when they pay for it. The log has no approval step (INV-9), no screen writes it, and the dashboard window already reads only the ledger, so one source also makes the two surfaces agree | `pools.maintenance` and `total_cost_piastres` drop by the log sum wherever a farm both logged and paid. Pinned by `src/test/backend/p8/maintenance-single-count.test.ts`; the manifest loses the one composite that served the removed read (187 → 186) |
| 13.29 | Two answers to "profit" (PRD §14.3's P&L vs §14.1's KPI table) | Both kept, named apart: `net_profit_piastres` belongs to the P&L family alone, `/dashboard/kpis` answers `margin_piastres` | Owner decision 2026-11-03, option 3 of REVIEW-REPORT §13.5. The PRD defines both and they cannot be reconciled by arithmetic — the window subtracts only the approved ledger, the P&L absorbs rent, depreciation, utilities, labour and stock issues | One field rename plus the dashboard label and its hint. `src/test/backend/p8/profit-field-ownership.test.ts` refuses a second profit-shaped key anywhere in `api/` |
| 13.30 | Two deploy artifacts — `firestore.rules` and `firestore.indexes.json` — pushed by `firebase deploy` (§2.6, §10) | One `convex/schema.ts`: 35 tables, 106 declared indexes, created by the push itself; the deny-all rules become per-function authorization inside every `convex/*_ops.ts` | Convex has no rule language and no index manifest to deploy — an index that is declared in the schema exists on the deployment the moment the functions are pushed, and a public function that forgets `requirePermission` is the only way data can leak. Nothing is left for an operator to remember in a console (the §13.27 reason) | The rules/index gates move from `firebase deploy` + emulator to `npx convex dev` + `npm run convex:test`. `p9/index-coverage.test.ts` and the Firestore emulator keep their old verdict for the Express path, which stays until the Convex port matches it case for case |
| 13.31 | The client talks to `/api` on its own origin (§4.5) | `/api` **by default**, or `<VITE_CONVEX_SITE_URL>/api` when a build names a deployment (`apiBaseUrl()`, `src/hooks/runtime.ts:76`) | A Convex HTTP router lives on another origin (`…convex.site`), so same-origin is only right behind a proxy. The switch is a build-time public string, not a secret, and unset means the old behaviour. `vitest.config.ts` pins it to `''` for both test projects: `.env.local` on a developer's machine can point at a real deployment, and no test may send a request to it | `src/test/client/convex-base-url.test.ts` (5 cases) owns both sides of the switch, and `src/test/slice/harness.tsx` passes an explicit `baseUrl` so a component slice can never reach the network |
| 13.32 | Every file in `convex/` is a deployable module | `convex/_test_modules.test.ts` — a test-suffixed file inside the backend directory, holding the `import.meta.glob` map `convex-test` needs | `convex-test` resolves its module map relative to the declaring file, so the map has to live in `convex/`; `import.meta` does not exist in a deployed module, and as a non-test filename it broke `npx convex dev --once` with `Failed to analyze _test_modules.js`. Test files are skipped by the deployment and excluded from the glob itself, so nothing deployable imports it | Measured: the push before the rename failed, the push after it reached `Convex functions ready!`. Only `src/test/backend/p10/convex-farm-harness.ts` imports it |

---

## 14. Risks (ranked, max 5)

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| 1 | **No Firebase project or credentials in this environment** — integration, rules, and 100k tests cannot run | "Green" could mean "untested" | Emulator-first; every unprovable item reported **UNVERIFIED** with the exact reason; unit tests cover money/auth/validation without a network; `08-push-release.md` gets the env **names** it must set |
| 2 | **Derived reports over 100k rows** could become slow/expensive | Dashboard latency and Firestore cost | Aggregation queries (`sum`/`count`) instead of reading rows; the index list is designed per query; measured in the 100k test (assertion 2/5); no cached total as a shortcut (INV-2) |
| 3 | **API-only + polling** on weak farm signal | Stale screens, extra requests | Optimistic Dexie writes, outbox retry, 20 s poll only while visible, delta pages ≤ 200; P4 tests the offline path with `fake-indexeddb` |
| 4 | **Scope size** (34 collections, ~40 routes) for one build loop | Phases slip; half-built layers poison later ones | Strict P0→P7 gates; master data first, derived reports last; each phase independently shippable; nothing starts before the previous exit criterion passes |
| 5 | **Missing real farm values** (areas, rent, capacity, dry weight, safety stock) | Reports degrade or look "empty" | Seed `null`, never invent; `BE:null` with `BE_INPUT_MISSING`; UI shows «غير محدد»; the data-entry screens are the frontend's first task, and §10.1 lists exactly which fields are unknown |

---

*End of PLAN-backend.md. Next: `prompts /02-backend-build.md` (Backend · Build), starting at P0.*
