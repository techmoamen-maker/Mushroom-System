# Mushroom System — Review Report

Prompt 7/8 (Reviewing · Plan Mode) · read-only review · 2026-10-29

## 0. Review surface (what I actually inspected)

There is **no git repository** in this directory (`.git` absent, `git status` impossible). There is no
diff, no PR, and therefore no "changes" to review. I reviewed the **working tree as it stands**.

| Item | State on disk |
|---|---|
| Source | 172 `*.ts`/`*.tsx` under `src/`, 41 `*.ts` under `api/`, 7 scripts, 66 test files |
| Entry points | `index.html`, `src/main.tsx`, `api/index.ts` present |
| Public assets | `logo.svg`, `logo.png`, `og-image.png`, `Cairo-Variable.ttf` present |
| Secrets | only `.env.example` exists; `.env` absent; `.gitignore` covers `.env*` and `*firebase-adminsdk*.json` |
| Security rules | `firestore.rules` — per-collection `allow read, write: if false` (34) + catch-all deny (lines 85-88) |
| Indexes | `firestore.indexes.json` — 33 composites (more than the empty baseline, but see P1-1) |
| Deploy config | `vercel.json` = SPA only (no functions); `firebase.json` = hosting only (no functions, no emulators); `.firebaserc` = `{"projects":{}}` |
| CI | no `.github/`, no workflow YAML of any kind |

Read in full or in the relevant part: `api/index.ts`; `api/lib/{money,cost-engine,aggregate,crud,resources,guards,validate,errors,http,rate-limit,idempotency,permissions,gate}.ts`;
`api/lib/repo/{firestore,memory}.ts`; `api/routes/{auth,cycles,sales,inventory,finance,reports,telemetry,admin,sync,production}.ts`;
`src/lib/data/{outbox,sync,api-client,db}.ts`; `src/hooks/{runtime,useSession}.tsx`; `src/screens/Lock.tsx`;
`firestore.rules`; `firestore.indexes.json`; `package.json`; `vitest.config.ts`; `tsconfig.json`; `prd.md` §9, §14, §15.1-15.4.
Test files: every file that went red, plus the grep/RTL/rules gates.

Not read line-by-line: 29 of 31 screens and most presentational components outside the paths above; `scripts/*`
beyond `seed.ts`/`verify-rules.ts`; `prd.md` §1-§8, §10-§13 in full (consulted via targeted reads).

## 1. Gate results

| Command | Exit | Key output | Verdict |
|---|---|---|---|
| `npm run lint` | **0** | `tsc --noEmit`, no diagnostics | **PASS** — but this is a typecheck, not a linter. There is **no ESLint** in the repo. |
| `npm run build` | **0** | `✓ built in 13.55s`; `index-*.js 461.63 kB / gzip 146.27`; `CartesianChart-*.js 349.14 kB / gzip 103.55` | **PASS** (bundle is heavy; see P3-4) |
| `npm test` | **1** | `Test Files 12 failed | 54 passed (66)` · `Tests 40 failed | 532 passed (572)` | **FAIL** — 40 intentional oracle tests, each naming a defect (see §8). Release gate is red. |
| `npm run verify-rules` | **0** | `rules: 34 collections deny-all + catch-all — STATIC OK (runtime emulator: UNVERIFIED)` · `indexes: 33 composites present` | **PASS (static only)** — no emulator can run here (no Java, no `firebase-tools`, no `emulators` block) |

The test failure is not noise: the failing files are the p8 audit oracles and three client outbox tests, and
12 test files carry `// DEFECT:` markers naming the file and owner. That is the honest state of the gate.

## 2. Verdict

> **Superseded in part by §11.** This section is the review as written before the fix wave. Read §11 for
> what has since been closed and what is still open; the verdict there is the current one.

**NO-SHIP.**

Seven P0-class defects block release. Four of them (P0-1, P0-4, P0-5, P0-6, P0-7) are **not** covered by any
red test, so the suite is not yet a complete gate: it proves 40 known defects and misses five worse ones.
The deployed data layer (`FirestoreRepo`) is exercised by **zero** tests — all 102 `api-node` integration
tests run on `MemoryRepo`, whose tombstone and transaction semantics differ — so the suite's green half is a
statement about a test double, not about production. Money is wrong in three independent places (voided
invoices, allocation conservation, grade cost/kg), authorization is bypassable on expenses, PIN hashes leave
the server, and the two core creation paths (invoice, cycle) issue Firestore reads after writes, which the
Admin SDK refuses at runtime.

## 3. P0 findings

**[P0-1] The two core creation paths read Firestore after writing inside a transaction**
- Files: `api/routes/sales.ts:225` (second `tx.get('meta','counters')` via `allocateInvoiceId`, lines 543-567, after `tx.update('meta',…)` at 217-222), `api/routes/sales.ts:257` (`assertCycleOpen` after `tx.create('invoices')` at 236); `api/routes/cycles.ts:114-120` (`allocateNumericId` writes `meta` at `guards.ts:84-94`, then `assertNoActiveCycle` reads and writes `meta` at `guards.ts:104-148`, then `tx.get('meta','counters')` at `cycles.ts:120`).
- Wrong: every Firestore read must precede every write in a transaction. `POST /api/invoices` and `POST /api/cycles` both read after writing and will throw `FAILED_PRECONDITION` in production.
- Why: invoice and cycle creation are the revenue and cycle-start paths; the client outbox retries 5xx forever because `MAX_ATTEMPTS` is dead (P1-7), so the sale/cycle is silently never recorded — the class of silent write failure INV-4 forbids. The suite cannot see it because `MemoryRepo` allows read-after-write.
- Fix: restructure each transaction as read-all → write-all (allocate the invoice number and cycle counter from values already read; move `assertCycleOpen`/`assertNoActiveCycle` reads to the top). Add an adapter contract test whose fake Firestore throws when a `get` follows a `set` (see §10 step 1).

**[P0-2] A voided invoice stays revenue in every money view**
- Files: `api/routes/sales.ts:373` (void sets `status:'void'` and touches nothing else); `api/lib/aggregate.ts:86-95` and `api/routes/reports.ts:337-346` sum transactions by `cycle_id` only.
- Wrong: voiding an invoice does not withdraw its lines from revenue, BE, cost/kg or the dashboard. VOID does not reduce `sales_piastres` or `net_profit_piastres`.
- Why: PRD §12/§14.3 and INV-9 (one source of truth); a deliberate void leaves the owner's P&L overstated by the full line value. Red: `voided-invoice-revenue.test.ts` (3).
- Fix: either write compensating negative lines inside the void transaction (and refresh the invoice totals), or join `invoices.status != 'void'` into every revenue read (`cycleAggregates`, dashboard). Keep one rule, one place.

**[P0-3] `apportionLargestRemainder` overshoots the pool**
- File: `api/lib/money.ts:53-71`.
- Wrong: base shares are `divRound` (half-up), so `leftover` can be negative; `order.slice(0, leftover)` with a negative argument returns a **non-empty prefix** and adds piastres. `apportionLargestRemainder(100001,[1,1])` → `[50002,50001]` = 100003, `unallocated = -2`; `[6000,6000,0]` widens it further.
- Why: violates Σ share = pool (`PLAN-backend.md:900`) and INV-2/INV-9; every overhead allocation can invent money. Red: `allocation-conservation.test.ts` (6).
- Fix: floor the base shares (`BigInt` division), distribute only the **positive** leftover by remainder rank, and assert `unallocated ∈ [0, recipients.length)`. Keep `divRound` for display-only values.

**[P0-4] The shipped Firestore adapter ignores tombstones in `list` and `sum`**
- File: `api/lib/repo/firestore.ts:56-69` (`orderedQuery` never applies a `deleted_at` filter), `156-189` (`list`/`sum`), vs `api/lib/repo/memory.ts` which filters.
- Wrong: with `includeDeleted:false` the Firestore adapter still returns soft-deleted rows; `sum('petty_cash_transfers',…)` still adds deleted transfers. Every report, every list and the petty-cash balance are computed over tombstones in production.
- Why: money is wrong after any delete (petty-cash balance, materials cost, dashboard expenses) and INV-2's derived-at-read promise breaks. Tests are green because they never leave `MemoryRepo`.
- Fix: filter `deleted_at == null` in `orderedQuery` unless `includeDeleted`, and in `sum`; add the adapter contract test (list/sum/listAll parity with `MemoryRepo`).

**[P0-5] PIN and device-key hashes leave the server on `/sync`**
- File: `api/routes/sync.ts:93-104` returns raw repo rows; `SYNC_CONFIG` includes `users` (`:16`) and `devices`; contrast `api/routes/admin.ts:31` (`delete out['pin_hash']`) and `api/lib/resources.ts:318-322` (device `key_hash` → `[server-only]`).
- Wrong: a token holding `users.manage` (owner) can download every `pin_hash`; a token holding `telemetry.read` (owner, supervisor, accountant, harvesting_lead) can download every device `key_hash`. `firestore.rules:18-19` states as policy that "pin_hash never leaves the server".
- Why: INV-8 and the prompt's rule that an exposed PIN hash is P0. A 4-digit PIN has a 10 000-candidate space; a captured response or proxy log converts scrypt hashes into credentials offline.
- Fix: sanitize per collection in `syncRoute` (strip `pin_hash`, `key_hash`, `approved_by`-style internals) or drop `users`/`devices` from `SYNC_CONFIG`. Add a test that no serialized sync body contains `pin_hash`.

**[P0-6] Expenses can be self-approved, bypassing the approval limit**
- Files: `api/lib/resources.ts:545-558` (`status` is a writable field; `enumOf(EXPENSE_STATUS)`), `api/lib/crud.ts:189-226` (`parseWriteBody` accepts it), `api/routes/finance.ts:27-62` (the only place a limit is enforced).
- Wrong: `POST /api/expenses {…, status:'approved'}` succeeds for any holder of `expenses.create` (supervisor, storekeeper, accountant). `PATCH /api/expenses/:id {status:'approved'}` does the same, and an already-approved row's `amount_piastres` can be edited. The approval limit and the `expenses.approve` permission are both bypassed.
- Why: PRD R11/§9 approval ceilings, INV-8 (server-side authorization). This is an authorization bypass on money.
- Fix: make `status`, `approved_by`, `approved_at` server-only (reject in `parseWriteBody`); route every status change through `/expenses/:id/approve`; refuse `amount_piastres`/`cycle_id` edits on approved rows (or reset to `pending_approval` atomically). Add a regression test per role.

**[P0-7] Returns have no cumulative cap**
- File: `api/routes/sales.ts:483-490`.
- Wrong: the check is `qty_milli > source.qty_milli` only; it never sums prior returns against the same source line. Two returns of the full quantity are both accepted, and revenue goes negative on a fully sold line.
- Why: PRD §12 (returns ≤ sold) and INV-9; the customer is refunded twice for one sale.
- Fix: inside the transaction, sum existing `transactions` where `invoice_id ==` and `line_no == '<source>:return'` (or add `source_transaction_id`) and reject when `Σ prior + qty > source.qty_milli`. Add a test for two sequential returns.

## 4. P1 findings

**[P1-1] No composite index matches any `listAll` query; production reports return FAILED_PRECONDITION**
- Files: `api/lib/aggregate.ts:11-36` (`sortField:'created_at'` with equality filters), `firestore.indexes.json` (33 composites — none is `cycle_id ASC, created_at ASC` for `transactions`, `production`, `inventory_movements`, `labour_entries`, `maintenance_logs`, `expenses`; `expenses` has `cycle_id,occurred_at` and `status,occurred_at` but not `+created_at`).
- Wrong: `/report/pl`, `/report/performance` and every `cycleAggregates` consumer require `(cycle_id == … , orderBy created_at)` composites that do not exist.
- Why: the owner's financial reports fail at the first real dataset; this is exactly the "empty indexes" class in `prompts /07-review-plan.md` §2.4/§R7.
- Fix: either add the six composites or change `listAll` to sort by an indexed field per collection (e.g. `occurred_at`/`harvest_date`). Add a source test: every `listAll` filter+sort combination has a composite.

**[P1-2] A missing or null approval limit means "unlimited"**
- Files: `api/routes/finance.ts:37-56` (`limit = limits[role]`; `limit !== null && amount > limit`; missing key → `undefined` → comparison is `false`), `api/routes/admin.ts:189-224` (settings PATCH accepts arbitrary fields, including `null`).
- Wrong: a partial `settings/approval_limits` doc, or a settings write that nulls `supervisor`, removes that role's ceiling entirely.
- Why: PRD R11; the approval ceiling is the only control on supervisor/storekeeper/accountant spend. Red: `approval-limits.test.ts` (2).
- Fix: validate the settings doc shape on write; for non-owner roles treat missing/null as `0` (deny) or fall back to the seeded default; only `owner` may be `null`. Have `finance.ts` refuse to run with an invalid limits doc.

**[P1-3] The overhead pool counts unapproved expenses**
- File: `api/routes/reports.ts:240-245` (no `status` filter) vs `:325` (dashboard uses `status == 'approved'`).
- Wrong: two different expense totals for one farm and one month; a rejected or draft expense is allocated to cycles.
- Why: INV-9 and PRD §9.6; allocated cost is wrong. Red: `overhead-approval-status.test.ts` (2).
- Fix: add `{ field:'status', op:'==', value:'approved' }` to the pool query and share one helper with the dashboard.

**[P1-4] Soft-deleted stock movements still count; alerts read one 200-row page**
- Files: `api/routes/inventory.ts:55-79` (`loadMovements(..., includeDeleted: true)` at line 70), `:318-323` (alerts `limit: 200`).
- Wrong: a cancelled purchase/issue still feeds `qty_on_hand` and `weightedUnitCost`; the 201st item below safety stock is never alerted.
- Why: PRD §10 (safety stock, stock valuation) and INV-2; stock counts and issue costs are wrong after any cancellation. Red: `inventory-derived.test.ts` (5).
- Fix: `includeDeleted:false` for balance/cost computation (keep `true` only where tombstones must be shown), and keyset-paginate the alert scan.

**[P1-5] Closed-cycle immutability is bypassable by moving a child record**
- File: `api/lib/crud.ts:320-322` — `assertCycleOpen(tx, current[cycleField] ?? patch[cycleField])` uses the **old** value whenever the old value is non-null.
- Wrong: `PATCH /api/expenses/:id {cycle_id: '<closed cycle>'}` passes the guard; the record lands in a closed cycle. The same applies to any `cycleField` resource.
- Why: PRD R4 ("closed cycle immutable") — enforced server-side is the requirement.
- Fix: check both `current[cycleField]` and `patch[cycleField]`; also treat a change of `cycle_id` on an approved expense as needing re-approval (P0-6).

**[P1-6] `PATCH /cycles/:id` can change phase and greenhouse without history or the active-cycle map**
- File: `api/routes/cycles.ts:27-32` (`current_phase`, `greenhouse_id`, `start_date` are in `SETUP_FIELDS`) and `:178-218` (the PATCH route).
- Wrong: `current_phase` can be set directly (no `ALLOWED_TRANSITIONS`, no `chamber_phase_history` row); `greenhouse_id` can be changed without `assertNoActiveCycle`/`releaseActiveCycle`, leaving `meta/active_cycles` stale so a second active cycle can start in the original house.
- Why: PRD R6/R9 and §8 (phase calendar + one active cycle per chamber).
- Fix: remove `current_phase`/`greenhouse_id`/`start_date` from the generic PATCH; add a dedicated move endpoint that enforces both guards and writes history, or reject with a code that tells the UI which route to use.

**[P1-7] The outbox death path is unreachable, and a manual retry loses the idempotency key**
- Files: `src/lib/data/outbox.ts:126` (`MAX_ATTEMPTS = 10`, never read), `:205-215` (retryable failures re-queue with no cap), `src/hooks/runtime.ts:209-226` (`retryFailed` re-enqueues without `idempotencyKey`; `enqueueWrite` mints a new one).
- Wrong: a permanent 5xx retries forever, stays `pending`, and the failure screen never appears; after a manual retry a create is sent with a fresh key, so a server that did commit receives a duplicate.
- Why: INV-4 (error + rollback + retry + log) and the failure UI. Red: `outbox-death.test.ts` (4), `outbox-failed.test.tsx` (1).
- Fix: use `attempts >= MAX_ATTEMPTS` → `state:'failed'` + rollback; pass `row.idempotency_key` through `retryFailed` into `enqueueWrite`; test the screen through the runtime, not a hand-written row.

**[P1-8] Money and weight fields have no finite ceiling**
- File: `api/lib/crud.ts:38` (`int(min, max = Number.MAX_SAFE_INTEGER)`); used e.g. at `api/lib/resources.ts:549`.
- Wrong: a single expense of `9e15` is accepted; `monthlyRent * operatingDays` (`cost-engine.ts:31`) and `divRound`'s BigInt overflow path then throw a plain `Error` → 500 on every report until the row is patched.
- Why: INV-6 (explicit limits) and `PLAN-backend.md:1012` (10^10 piastres, 100 000 kg). Red: `magnitudes.test.ts` (5).
- Fix: require explicit `max` on every `*_piastres`/`*_g`/`*_milli` spec, add a source gate that scans for `int(` without a second argument, and cap at the documented values.

**[P1-9] Idempotency is read-before and written-after the business transaction**
- File: `api/lib/idempotency.ts:48-90`.
- Wrong: two concurrent requests with the same key both miss the lookup, both run `create`, then one key document wins; the business row exists twice. Under Firestore the second key write conflicts, but the invoice has already been created in a separate transaction.
- Why: INV-9 / duplicate money documents; the only replay test is sequential.
- Fix: create the key document *inside* the same transaction as the business write (a unique `ref.create` on the key aborts the second), or wrap both in one Firestore transaction.

**[P1-10] The P&L ignores every expense type except `maintenance`**
- File: `api/lib/aggregate.ts:118-129` (only `expense_type == 'maintenance'`), while the dashboard counts all approved expenses (`reports.ts:319-330`).
- Wrong: an approved `general`/`other` expense tied to a cycle never reaches `pools`, so `net_profit_piastres` is overstated; the same expense appears in the dashboard.
- Why: INV-9. `prd.md` §14.3's cost set does not include these types either, so this needs a product decision, but leaving them silently excluded is wrong.
- Fix: include approved `general`/`other` in the P&L (materials/labour/rent/utilities are derived elsewhere and must not double count), or reject those types with a `cycle_id` at write time; assert one expense total across P&L and dashboard.

## 5. P2 findings

**[P2-1] Typed (manual) sensor readings never alert** — `api/routes/telemetry.ts:529-536` filters `is_manual_override == false` and `limit: 2` per metric, so a typed out-of-range reading is invisible to the alert list. PRD §7 wants it announced, not dropped. Red: `manual-override.test.ts` (1). Fix: include manual readings, labelled; raise/keyset the per-metric page.

**[P2-2] Dashboard revenue is keyed on `created_at`, not the business date, and defines profit differently** — `api/routes/reports.ts:314-346` sums transactions by `created_at` (a back-dated invoice lands in the wrong month) and `:377` computes `profit = revenue − approved expenses`, a second definition alongside the P&L's. INV-9. Fix: key on `issued_at`/`occurred_at`, and rename one of the two profit fields.

**[P2-3] Credit limit ignores payments** — `api/routes/sales.ts:184-196` compares lifetime signed sales to `credit_limit_piastres`; a customer who has paid in full is still over the limit. Over-blocks sales, never under-blocks. Fix: subtract payments (`allPayments`) or use `outstanding` from `invoiceTotals`.

**[P2-4] Overpayment is checked outside the transaction; ids use `Date.now()`** — `api/routes/sales.ts:406-412` reads `invoiceTotals` before the tx (two concurrent full payments both pass; the rev conflict on the invoice update saves the second, but the check is still TOCTOU); `:428` and `:498` mint `pay-${id}-${Date.now().toString(36)}` / `${id}-r${...}` ids that collide within one millisecond. Fix: re-read totals inside the tx; use `randomUUID()`.

**[P2-5] Device authentication only looks at the first 200 active devices** — `api/lib/device-auth.ts:51-58`; device #201 can never authenticate. Red: `auth-surface.test.ts` (1). Fix: query by the presented key hash (indexed equality), not a page scan.

**[P2-6] 429 carries no `Retry-After` header; most spec'd limits do not exist** — `api/lib/rate-limit.ts:38-42` + `api/lib/http.ts:86-105`; `Retry-After` is absent (red `auth-surface` test). Only `/auth/users` (30/min) and `/auth/login` (10/min) are limited; the 600/min default, `/telemetry/ingest` 120/min/device and `/ai/diagnose` 5/min in `PLAN-backend.md:513` have no call sites. Fix: set the header from `details.retry_after_ms` in the error handler; wire the ingest limiter (unauthenticated path).

**[P2-7] A refresh requested while a pull is running is dropped** — `src/hooks/runtime.ts` `refresh()` returns early when `this.pulling`; the row the server already has is not delivered until the next sync. Red: `refresh-race.test.ts` (1). Fix: record a `pendingRefresh` flag and run it when the current pass ends.

**[P2-8] `syncAll` advances the global cursor before all collections are pulled** — `src/lib/data/sync.ts:87-92` writes `SERVER_TIME_KEY` on every completed collection; an interrupted initial sync leaves a cursor ahead of collections not yet pulled, which are then skipped on the next run (`:103-111`). Fix: only write the cursor after the last collection (the function already computes a final value).

**[P2-9] Maintenance can be counted twice** — `api/lib/aggregate.ts:118-127` sums `maintenance_logs.cost_piastres` **and** `expenses(expense_type='maintenance')`; if a log and its expense both exist for one job the P&L doubles it. Unverified whether the UI creates both. Fix: link them (`expense_id`) or count one source only.

## 6. P3 findings

- **[P3-1] Clock injection bypassed in the adapter** — `api/lib/repo/firestore.ts:104,152,256,261,279` use `new Date()` instead of the injected `ctx.now()`; tests can never pin production timestamps.
- **[P3-2] Dead constant** — `api/lib/guards.ts:82-83` (`const payload = …; void payload`).
- **[P3-3] Money-string helpers are dead** — `api/lib/money.ts:3-9` (`isMoneyString`, `toMoneyString`) and `sumMoney` are used nowhere outside their own tests; the wire ships JSON numbers (`PLAN-frontend.md` D-7 records the deviation). Decide and delete, or enforce.
- **[P3-4] Heavy bundles** — main 461.63 kB (146.27 gzip) and a 349 kB chart chunk; acceptable for a farm LAN app but worth a budget.
- **[P3-5] In-memory rate limiter** — `api/lib/rate-limit.ts:25-40` + `ctx.rateBuckets` grow unbounded per key and reset per instance; documented as "platform edge limits remain the outer bound", but no edge config is in the repo.
- **[P3-6] `users` is in the server `SYNC_CONFIG` but never in the client's `SYNC_COLLECTIONS`** — a server surface with no client consumer; removing it also closes P0-5 for users.

## 7. Invariants table

| INV | Verdict | Evidence |
|---|---|---|
| **INV-1** no whole-dataset endpoints | **PASS (client-facing)** | Keyset pagination with `DEFAULT_LIMIT 50`/`MAX_LIMIT 200`, `offset` rejected (`api/lib/pagination.ts:5-6,29,44-47`); body caps (`api/lib/http.ts`); `/api/store` → 410 (`api/index.ts:53-55`); `limit=201` and `?offset` tests exist. Caveat: `listAll` (`aggregate.ts:11-36`) reads whole collections internally, so a large farm makes reports O(n) — bounded, not unbounded, but not cheap. |
| **INV-2** no stored aggregates | **PASS in memory, FAIL in production** | Derived fields rejected (`crud.ts:198-203`; `pettyCashConfig.derivedExtra`), balances computed at read (`finance.ts:99-127`), `writes===0` report test. But `FirestoreRepo.sum` adds tombstones (P0-4) and `list` returns deleted rows — the production aggregate is wrong. |
| **INV-3** explicit S/D fields | **PASS (model), partial enforcement** | `DERIVED_FIELDS` + `rejectDerivedFields`; custom routes use zod allow-lists (invoices: `sales.ts:296-318`), so derived totals cannot be injected today; `rejectDerivedFields` is called only from `crud.ts:198`, so a future custom route can miss it. |
| **INV-4** no swallowed errors | **FAIL** | No `catch {}` found, errors surface in Arabic with correlation ids; but `MAX_ATTEMPTS` is dead (P1-7), so a permanent failure never surfaces and retries forever; the only failure screen fails its own test. |
| **INV-5** no `localStorage` for business data | **PASS (static)** | Token in memory only (`src/lib/data/api-client.ts:39-51`); session `locked` until login (`src/hooks/useSession.tsx:9-10,59`); grep gate; lock screen disables offline submit. Not verified in a real browser. |
| **INV-6** explicit limits | **FAIL** | `int` defaults to `Number.MAX_SAFE_INTEGER` (`crud.ts:38`); inventory alerts stop at 200 (`inventory.ts:318-323`); device auth at 200; spec'd rate limits absent. |
| **INV-7** strict money | **PASS (arithmetic)** | Integer piastres end-to-end, BigInt `divRound` half-up (`api/lib/div-round.ts`), no `parseFloat` in money paths; the RTL float gate covers `src` only, and `gradeCostPerKgPiastres` returns a wrong *unit* (R1), not a float. |
| **INV-8** server-side auth + audit | **FAIL** | PIN verified server-side with scrypt, role re-read from `users`, lockout, audit per mutation, token in memory — the strongest area. But PIN/device key hashes leave the server on `/sync` (P0-5) and expense approval is bypassable (P0-6). |
| **INV-9** single source of truth | **FAIL** | 716 vs 580 cost/kg for one cycle (P0-2/`grade-cost-per-kg` red); overhead pool approved vs not (P1-3); two profit definitions (P2-2); two BigInt implementations of the invoice-line rule (`api/routes/sales.ts:275` and `src/lib/money.ts:34`); returns uncapped (P0-7). |

## 8. Test-suite credibility

**Can these tests fail? Yes — 12 files / 40 tests are red right now, on purpose.** Each carries a `// DEFECT:`
marker naming the file and owner; 12 files contain such markers. No `.skip`, `.only`, `.todo`, `it.fails`,
`--passWithNoTests` or retry logic exists (verified by grep). The 39 `toBe(true)` assertions are boolean
contract checks (`isMoneySafeInteger`, `report.ok`, `hasPermission`), not tautologies. The rules gate is
mutation-tested by construction (`scripts/verify-rules.ts` prints the collection count and fails closed), and
there are grep gates for `localStorage`, physical-direction utilities, float money in `src`, and lazy routes.

**Where the suite cannot see:**
1. **Every backend integration test runs on `MemoryRepo`** (102 tests). The shipped `FirestoreRepo` has zero
   tests. P0-1 and P0-4 are invisible to green tests for exactly this reason.
2. **No test covers self-approval (P0-6), cumulative returns (P0-7), `/sync` secret leakage (P0-5), or index
   coverage (P1-1).**
3. The red tests assert the PRD value, not the implementation — correct policy — but the gate must stay red
   until they pass; a green `npm test` today would be a regression in honesty, not progress.
4. `p7/load-100k.test.ts` asserts wall-clock ratios inside a ~27 s suite — a genuine flake source; its
   correctness half (exact sums) is the part that matters.

## 9. Not reviewed / unverified

| Area | Why | Risk carried |
|---|---|---|
| Real browser / RTL rendering | No Playwright/Cypress installed; no dev server started in this read-only review | CSS/layout regressions, bidi isolation and touch targets are verified only by static gates and jsdom |
| Firestore rules enforcement | No Java, no `firebase-tools`, no emulator block | an actor with a real Firebase key using REST directly bypasses the API; rules remain text-verified only |
| Firestore adapter runtime | Cannot run against a project (`.firebaserc` empty) | P0-1/P0-4 proven by reading, not by execution |
| Live deploy | No linked project, `vercel.json` has no API function | deployment and env-var correctness unverified |
| `api/routes/ai.ts` | Returns 501 by design | the feature is absent, not broken |
| 29 screens / most components | Not line-reviewed; UI review limited to the paths above | presentation defects outside R1-R7 may exist |
| `scripts/import-legacy.ts`, `hash-pins.ts`, `prune-telemetry.ts` | Skimmed only | migration tooling untested |
| Accessibility beyond the static gates | No axe/Lighthouse run | a11y claim is gate-level, not audit-level |

## 10. Ordered fix list (smallest set that clears P0/P1)

1. **Transactions** — reorder reads before writes in `sales.ts` (invoice), `cycles.ts` (create) and
   `createRecord`; add a fake-Firestore contract test that rejects read-after-write. *(P0-1)*
2. **Expense writes** — make `status`/`approved_by`/`approved_at` server-only; block amount edits on approved
   rows; one path to `approved`. *(P0-6, P1-5)*
3. **Sales money** — void compensates or excludes its lines everywhere; cumulative return cap. *(P0-2, P0-7)*
4. **Allocation** — floor + positive remainder only; assert Σ == pool. *(P0-3)*
5. **Adapter** — apply `deleted_at` in `list`/`sum`/`listAll`; adapter parity test. *(P0-4)*
6. **Sync** — sanitize or remove `users`/`devices` from `/sync`. *(P0-5)*
7. **Indexes** — add the six composites (or re-sort `listAll`); a source test that filters+sort have an index. *(P1-1)*
8. **Approval limits** — validate the settings doc; missing/null non-owner = deny. *(P1-2)*
9. **Overhead pool** — `status == 'approved'`. *(P1-3)*
10. **Inventory** — exclude tombstones from balance/cost; paginate alerts. *(P1-4)*
11. **Cycle surface** — remove phase/greenhouse from generic PATCH; update the guard map; check both old and
    new `cycle_id`. *(P1-5, P1-6)*
12. **Outbox** — enforce `MAX_ATTEMPTS`; preserve the key on retry; test the failure screen through the
    runtime. *(P1-7)*
13. **Magnitudes** — finite caps + source gate. *(P1-8)*
14. **Idempotency** — key document written inside the business transaction. *(P1-9)*
15. **P&L expenses** — one approved-expense total across P&L and dashboard. *(P1-10)*

After these, re-run `npm test`: the 40 red oracles should turn green (except any product decision in P1-10),
and the gate becomes a real release gate. Only then is `08-push-release.md` safe to execute.

## 11. Post-wave verification — 2026-10-30, re-measured 2026-10-31

§10 has been executed. This section is the re-measurement, so the review above can be read as a
prediction and checked against it.

**Method.** For each step I reverted the fix in a scratch copy of the tree and named the test that
went red. A fix that survives its own revert is a false green and is reported as one. Nothing in
`api/**` or `src/**` outside `src/test/**` was edited here; §0's "no git repository" is superseded —
the tree is a repo now, branch `main`, 5 commits (`5230ad3`…`83f309c`).

| §10 step | State today | Proof |
|---|---|---|
| 1 Transactions | **Closed at the adapter tier only** | `p8/{concurrent-writes,firestore-adapter}.test.ts` + a fake-firestore contract test reject read-after-write. No **route** test runs on the fake DB (`vitest.config.ts` routes every route test to `MemoryRepo`), so the ordering is still unproven through Express |
| 2 Expense writes | **Partly closed — 1 red** | server-only `status`/`approved_by`/`approved_at` landed (`api/lib/resources.ts → expenseConfig.derivedExtra` + `validate`, `routes/finance.ts`), and `status` is now the first field in `guardUpdate`'s decided list, so the downgrade-then-re-price hole is closed. Still open: `status` absent from `expenseConfig.required`, so a status-less expense stores and is visible to no cost pool. `p8/expense-self-approval.test.ts` |
| 3 Sales money | **Closed** | void joins the invoice (`aggregate.ts:77-118`); cumulative return cap over Σ prior returns (`sales.ts:539-555`). Newly pinned beyond the fix: `p8/{void-money-views,cumulative-return-cap}.test.ts` |
| 4 Allocation | **Closed** | `money.ts:52-73` — floored base + `Math.max(0, leftover)`; `p8/allocation-conservation.test.ts` |
| 5 Adapter `deleted_at` | **Closed** | applied in `list`/`sum`/`listAll`; parity test at adapter level |
| 6 Sync | **Closed** | `users`/`devices` removed from `/sync` (`routes/sync.ts:55-58`); `p8/sync-secrets.test.ts` |
| 7 Indexes | **Manifest closed, coverage NOT done** | the 33 composites are pinned (`p1/rules-indexes.test.ts:23-37`), but that list is hand-written: nothing maps a route's actual `filters` + `sortField` onto the manifest, so a new unindexed query still fails nothing. P1-1's second half was not implemented |
| 8 Approval limits | **Read closed, write open** | `finance.ts:49` treats missing/non-numeric as 0 for every non-owner. `admin.ts:189-215` still accepts any object at `PATCH /settings/approval_limits`, so `"1000"` stores and then **denies a legitimate approval** |
| 9 Overhead pool | **Closed** | `reports.ts:241-246` filters `status == 'approved'`; `p8/overhead-approval-status.test.ts` |
| 10 Inventory | **Closed** | `inventory.ts:71` (`includeDeleted: false`) and `:319` (`listAll`); `p8/inventory-derived.test.ts` |
| 11 Cycle surface | **Closed** | `greenhouse_id` removed from `PATCH_FIELDS` (`cycles.ts:50-51`), `current_phase` derived, child-record move validated on both ends (`crud.ts:323-325`). 18 pins in `p8/cycle-write-surface.test.ts` |
| 12 Outbox | **Closed** | `outbox.ts:206` enforces `MAX_ATTEMPTS`; `runtime.ts:231` preserves the key across retry; the failure screen is driven through the runtime |
| 13 Magnitudes | **Closed (2026-10-31) — was 7 red, 2 of them live 500s** | the `ResourceConfig` sweep had fixed one surface only. The hand-declared ones are now bounded too: `SETUP_FIELDS` in `api/routes/cycles.ts` carries `max: WEIGHT_CAP_G` / `MONEY_CAP_PIASTRES`, and `derivedValueExceedsMoneyCap` (`api/lib/resources.ts`, BigInt) bounds the *product* at `/inventory/receive` and on each invoice line, so a payload whose factors are each inside §8.3 is refused `400` instead of faulting `500` inside `divRound`. `p8/magnitudes-outside-the-gate.test.ts` |
| 14 Idempotency | **Open — 1 red** | the reservation is its own write (`idempotency.ts:90`) and the release on failure is a second, separate write whose error is swallowed (`:109`). If that release is lost the key survives as `pending` for the full TTL and its owner gets `IDEMPOTENCY_MISMATCH` on a corrected body — a failed attempt still haunts the retry |
| 15 P&L expenses | **Pool closed; the two profit definitions are still a product decision** | as §4 P1-10 |

**Gate — measured 2026-10-30, after the §13 / §2 fixes re-measured 2026-10-31.** First run:
`Test Files 3 failed | 73 passed (76)` · `Tests 10 failed | 631 passed (641)`. After the fixes:
`Test Files 2 failed | 74 passed (76)` · `Tests 2 failed | 639 passed (641)` · 22.47 s. Both remaining
failures are in `api-node` (`expense-self-approval`, `idempotency-key-state`); `client-jsdom` is green
throughout. `npm run lint` (`tsc --noEmit`) → exit 0 in both runs.
`npm run verify-rules` → 34 deny-all collections STATIC OK, 33 composites present, **runtime emulator
still UNVERIFIED** (no `firebase-tools`, no Java, no `emulators` block). No coverage number exists:
`@vitest/coverage-v8` is not installed.

**Verdict: NO-SHIP until the last two reds are decided.** The two faults that made the earlier verdict
decisive on their own are fixed and pinned: the §13 money writes now refuse an over-cap product `400`
instead of faulting `500` inside `divRound`, and §2's downgrade-and-re-price hole is closed (`status`
is the first field in `expenseConfig.guardUpdate`'s decided list). What remains is not a bug hunt but
two product calls, each with a red test encoding the stricter reading:

1. **`expenseConfig.required` omits `status`.** A status-less expense stores and is then invisible to
   every approval path and cost pool. Refusing it (`400 VALIDATION_FAILED`) or defaulting it server-side
   to `draft` are both defensible; the test asserts refusal. Backend lead's call.
2. **Idempotency reservation vs. business write.** The reservation (`idempotency.ts:90`) and the
   release-on-failure (`:109`) are separate writes, and the release's error is swallowed; a lost
   release leaves the key `pending` for the full TTL, so the owner's corrected retry gets
   `IDEMPOTENCY_MISMATCH`. Fixing it means moving the reservation inside the business transaction —
   a design change, not a one-liner.

Below those two, the review's own gaps stand: §1's route-tier proof (no route test runs on the fake
Firestore), §7's index-coverage half, §8's unvalidated `PATCH /settings/approval_limits`, §15's two
profit definitions, and the rules emulator still unrun.

**One flake, unfixed, reported not hidden:** `p8/auth-surface.test.ts` `beforeAll` exceeded Vitest's
10 s hook timeout once under parallel load. Cause not root-traced — per policy it gets fixed at the
cause, never by retry or a raised timeout.

**A citation convention, learned the hard way.** The ceiling fix added lines *above* existing code in
`api/lib/resources.ts` (+9), `api/routes/inventory.ts` (+8) and `api/routes/sales.ts` (+1 before the
invoice resolver, +6 after it). Every `file:line` reference written before that fix — in test
comments and in §0–§10 above — now points a few lines off, and the next edit will do it again.
Treat **symbol names as authoritative** and the numbers as approximate; new tests here cite
`api/lib/resources.ts → expenseConfig.guardUpdate` rather than a line.

**Still outside this phase:** §8-push-release is not started — pushing and releasing are the user's
explicit decision, not a continuation of testing.

