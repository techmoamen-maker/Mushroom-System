# Mushroom System — Review Report

Prompt 7/8 (Reviewing · Plan Mode) · read-only review · 2026-10-29

> **This is the review as it stood on 2026-10-29.** §11 re-measured it after the fix wave, and
> **§14 is the current state (2026-11-03)**: P1-10 is decided and implemented, and Convex is the chosen
> backend. §13 was the current state on 2026-11-02 and remains the record of the rules and index work.
> Where §0–§10 say "no git repository", "no
> `firebase-tools`", "`firebase.json` = hosting only", "zero tests on `FirestoreRepo`", or "no index
> coverage test", read §13 — those facts changed. §12's gate numbers (6 reds, 33 composites, rules
> UNVERIFIED) are superseded: the manifest was regenerated and the rules were run against the emulator.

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

> Items 1 and 2 below are **closed** — routes now run on the fake Firestore and an index-coverage gate
> exists. See §12.1–§12.2; the rest of this section still holds.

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

> **Read §15 first.** This table is the state at the P0 review, before the §12–§14 test waves and before
> the Convex migration. Its "no Java / no firebase-tools" row is stale (openjdk is installed and the rules
> emulator runs `RUNTIME OK` — §13.2), and its "live deploy" row is answered by §15.3–§15.4 for the
> development deployment. What is still unverified today is listed there, in one place.

| Area | Why | Risk carried |
|---|---|---|
| Real browser / RTL rendering | No Playwright/Cypress installed; no dev server started in this read-only review | CSS/layout regressions, bidi isolation and touch targets are verified only by static gates and jsdom |
| Firestore rules enforcement | No Java, no `firebase-tools`, no emulator block | an actor with a real Firebase key using REST directly bypasses the API; rules remain text-verified only |
| Firestore adapter runtime | Cannot run against a project (`.firebaserc` empty) | P0-1/P0-4 proven by reading, not by execution |
| Live deploy | Linked Vercel project `mushroom-system-app`; `vercel.json` SPA only (no functions); `VITE_CONVEX_SITE_URL=https://dynamic-rabbit-776.convex.site` | Deployed to `https://mushroom-system-app-phi.vercel.app` (commit `7d898a0`, branch `migrate-to-convex` pushed). Verified: page/assets/manifest/service worker = 200; unauthenticated Convex API = 401; new design live (More menu التشغيل/الإدارة/أدوات, invoice draft summary, status chips `الحالة`). PWA cache versioned `mushroom-shell-v2` with update flow. Full browser E2E and demo login not re-attempted (UNVERIFIED). |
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

## 11. Post-wave verification — 2026-10-30, re-measured 2026-10-31 (superseded by §12)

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

## 12. Prompt 6/8 (Testing · Build) — measured 2026-11-01

§11 is superseded by this section wherever they disagree.

**Tree state.** Work happens on branch `migrate-to-convex`, ahead of `origin/main` (`c5f9ed4`) by the
commits of this wave — `git log --oneline origin/main..HEAD` is the list, and nothing has been pushed.
The only commit in that range predating the wave is `36f81f2 chore: add Convex and Playwright
dependencies` (2026-10-31, `package.json` + lock only). A second, parallel
session is migrating the backend to Convex + SQLite; its
files are in the same working tree (`convex/`, `api/lib/repo/sqlite.ts`, `api/lib/repo/index.ts`,
`api/lib/env.ts`, `.env.example`, `.gitignore`, `package.json`, `package-lock.json`,
`src/test/backend/p9/repo-parity.test.ts`, the `sqlite.ts` line in `p8/determinism-gate.test.ts`). This
wave committed none of them. `npm run lint` typechecks both backends at once, so the two bodies of work
are verified jointly even though they are staged separately.

**Gate — measured 2026-11-01, re-measured on the committed tree.**

| Command | Exit | Output |
|---|---|---|
| `npm run lint` | **0** | `tsc --noEmit`, no diagnostics (strict + `noUncheckedIndexedAccess`) |
| `npm test` | **1** | `Test Files 2 failed \| 78 passed (80)` · `Tests 6 failed \| 696 passed (702)` · 29.37 s |
| `npm run verify-rules` | **0** | `rules: 34 collections deny-all + catch-all — STATIC OK (runtime emulator: UNVERIFIED)` · `indexes: 33 composites present` |

All six reds are one finding, described below. `client-jsdom` is green. The red count went from 2 (§11)
to 6 because the wave added coverage that found a real defect, not because anything regressed.

One run of this tree reported a **seventh** red, `client-jsdom src/test/ui/scan-qr.test.tsx`, which did
not reproduce in the run above or in three repeats of the `client-jsdom` project alone. It is not a
mystery: it is load-dependent and root-caused in §12.4, and the same wave that diagnosed it removed it.

### 12.1 The index finding — P1-1's second half, now measured

> **Closed 2026-11-02 by §13.2** — the manifest was regenerated from the reads this section enumerated.
> The finding below is what it measured before that happened.

`p9/index-coverage.test.ts` derives every composite shape the API can actually ask Firestore for —
each route's declared `filters` × the `from`/`to` range forms, plus every internal aggregate read —
and checks each one against `firestore.indexes.json` using the rules Google documents (equality fields
→ sort fields → range fields; a `DESC` sort needs a `DESCENDING` declaration, an `ASC` sort is served
by either mode; `__name__` follows the last sorted field). It is red, and the red *is* the deliverable:

> **96 undeclared composite indexes, 33 shapes declared only in the opposite sort direction,
> 1 unreachable filter, 4 reads that depend on an undocumented index merge.** (130 findings total.)

The two halves differ in severity and neither should be read as "Firestore will error tomorrow":

1. **The undeclared 96 are the live ones.** `listAll` (`api/lib/aggregate.ts:11-33`) hard-codes
   `direction: 'asc'` and pages by `rangeField ?? 'created_at'`, while `crud.ts:245` defaults every
   list sort to `created_at`. The manifest indexes the *business* date (`occurred_at`, `issued_at`,
   `harvest_date`, `at`, …) and almost never `created_at`. So reads the app really performs —
   `POST /cycles`, `POST /cycles/:id/close`, the cycle P&L, the dashboard, the expense queue — ask for
   composites that do not exist. `p9/firestore-routes.test.ts` proves it at route tier: 5 of its cases
   fail on the adapter's own `REQUIRED_INDEX_UNSPECIFIED` refusal, with the missing index quoted in the
   logged `cause`. Same tests, same rows, `MemoryRepo`: green. That difference is the point of putting
   routes on the fake Firestore at all (§11 item 1).
2. **The wrong-direction 33 are latent.** No client request in the repo sets `direction=asc`/`desc`
   against those endpoints today — the default is `asc` and the manifest declares `DESCENDING` — so
   they are a landmine rather than an outage: the first UI change that asks for the other order breaks.
3. **1 unreachable filter.** `GET /payments?direction=…` can never reach a query: `parseListQuery`
   reads `direction` as the pagination control (`api/lib/pagination.ts:53`), so the request is refused
   before any read. The route's `filters` map declares `direction`, and the gate caught the collision.
4. **4 reads lean on a merge the docs do not describe.** `expenses [cycle_id, status, occurred_at]`,
   `expenses [cycle_id, expense_type, occurred_at]`, `expenses [status, expense_type, occurred_at]`
   (all desc) and `audit_log [collection, actor_user_id, at]` are served only if Firestore merges two
   declared composites *and* then applies a range. Index merging is documented for "multiple equality
   (==) clauses and, optionally, an orderBy clause" — never with a range on top. These four are
   **pinned as UNVERIFIED_MERGES** in the test: they must not be asserted as safe, and if the product
   ever relies on them the pin forces that claim to be re-checked on a real deployment.

`firestore.indexes.json` is outside this phase's file boundary, so the manifest was not edited. Owner:
backend lead. The fix is to regenerate the manifest from the derived set above (96 + 33 with the right
directions, minus whatever the merge check proves on emulated Firestore) — and then the gate itself is
the regression guard for the next new query.

### 12.2 Closed since §11, each with its proof

| §11 item | State | Evidence |
|---|---|---|
| 1 Transactions, route tier | **Covered — and it found the index defect** | `p9/firestore-routes.test.ts` drives the real Express routes over `FirestoreRepo` + `FakeFirestore` (read-before-write enforced). Ordering holds; the index manifest does not |
| 2 Expense writes | **Closed** | `status` added to `expenseConfig.required` (`api/lib/resources.ts:571`), so a status-less `POST /api/expenses` is `400 VALIDATION_FAILED` instead of an invisible row. The red in `p8/expense-self-approval.test.ts` went green on the product change, not on an edit to the oracle |
| 7 Indexes, coverage | **Built, left red** | `p9/index-coverage.test.ts` (§12.1) replaces the hand-written list in `p1/rules-indexes.test.ts` |
| 8 Approval limits, write side | **Closed** | `validateApprovalLimits` (`api/routes/admin.ts:39`, called from the settings PATCH at :248) refuses non-numeric, fractional, negative, unknown-role and over-cap ceilings; pinned by the new `p8/approval-limits-write.test.ts`, and `p8/approval-limits.test.ts` now asserts `400` where it asserted `200` + a `DEFECT` note |
| 14 Idempotency | **Closed, mutation-proven** | §12.3 |
| §8 hole 3 (seed assertions) | **Closed** | `p1/seed.test.ts` tightened from `toMatchObject` to `toEqual`, so an extra stored field is a failure rather than silence |

### 12.3 Idempotency, and the mutation that proves it

`withIdempotency` now opens the business transaction and writes the key document *inside* it: read the
key outside (a replay must not take a transaction slot), re-read it inside `tx` so a request racing on
the same key lands in this transaction's read set, run the caller's write through that same `tx`, then
write the finished response into the same commit. The old design's release-on-failure `hardDelete` is
gone, so there is no second write to lose. That required threading `tx` into all eight call sites
(`lib/crud.ts` + `createRecord`, `routes/{sales,cycles,inventory,production,telemetry}`), because a
nested `repo.transaction` would have committed on its own and destroyed exactly the atomicity being
restored.

Revert audit, run in place with the file backed up and restored (`cmp` verified after restore): the
reservation was moved back outside the transaction, alone. **Four tests went red** —
`p8/idempotency-key-state.test.ts` both failure-path cases (`expected { key: 'retry-key', …(12) } to
be null`, and `expected 409 to be 201` for the corrected retry — the lockout itself) and
`p8/concurrent-writes.test.ts` `leaves no tombstone key behind a failed create` +
`stops replaying a key once it has expired`. The ten other cases in those two files stayed green under
the revert, which is why the assertion added is on the *row* and the *retry status*, not the error code
alone. Restored file, re-ran: 13/13 green.

One caveat, stated rather than buried: the `hardDelete` fault injected in
`idempotency-key-state.test.ts`'s last case is now inert — nothing on that path deletes a key any more.
The case still earns its place because it asserts the rollback (no row) under a storage layer that
cannot delete, and it will go red if a delete-based release is ever reintroduced. What no test can
prove here is the race itself: Vitest's route handlers never interleave in-process, so "two concurrent
requests, one key" is proven by the read-set argument and by `FakeFirestore`'s abort-on-conflict, not
by an observed concurrent run.

Left behind by that threading and removed in the same wave: the invoice-create site still did
`const countMeta = await tx.get('meta', 'counters')` and passed `countMeta?.['rev']` into
`allocateInvoiceId`, whose second parameter was named `_rev` and never read (`api/routes/sales.ts`). The
value was discarded, but under Firestore the read is not free — it widens the transaction's read set, so
every concurrent invoice would contend on `meta/counters` for nothing. `allocateInvoiceId` reads the same
document itself (`api/routes/sales.ts:635`), so dropping the caller's read changes no behavior. Verified
by the adapter-tier case `writes an invoice, its line, its audit row and the counter, then replays the
same key` in `p9/firestore-routes.test.ts`, which is green on `FakeFirestore` after the removal.

### 12.4 Three defects found in the test layer itself

- **`src/test/ui/primitives.test.tsx` DatePicker** asserted the day `<select>` value as
  `today.slice(8, 10)` — `"01"` on the 1st–9th, `"10"`–`"31"` for the rest of the month, while the
  component builds its options as bare numbers (`optionList`, and `emit()` pads only the ISO it puts on
  the wire). The test went red on 2026-11-01 against an unchanged component; every run of this suite
  before today happened on the 10th–31st, so the calendar had never exposed it. Fixed in the test
  (`String(Number(...))`, matching what the same test already did for the month) with the reason
  recorded next to it. **The product was correct; the oracle was date-dependent.** Any other assertion
  that reads `isoDateToday()` into a DOM value needs the same treatment — the whole test tree was
  grepped and this was the only instance.
- **`p8/auth-surface.test.ts` flake, root-caused (§11 called it untraced).** The `beforeAll` does ~13
  scrypt derivations plus a seed and ten HTTP logins. Measured on this machine: `scryptSync` 57.2 ms per
  derivation idle (`/tmp/measure-scrypt.mjs`, 13 in 743.7 ms), the file 4 538 ms run alone and
  6 751 / 6 858 / 7 551 ms under full-suite load across three runs. Vitest forks each `api-node` file
  separately, and 25 of the 80 files call `startFarm`, on 12 cores — every one of those forks doing the
  same memory-hard KDF. So the hook was timing out because it could not get a CPU slice, not because it
  does 10 s of work.
  **Deviation, flagged on purpose:** the hook now carries `}, 30_000)` with that measurement written
  into the comment beside it. The standing rule is "never raise a timeout to get green". The reason it
  does not apply here is that the cost is the product's: `api/lib/pin.ts:7` is a deliberately expensive
  KDF, and the test legitimately performs 13 derivations to prove the login throttle. A budget that
  reflects the measured cost plus a contention margin (~4× idle, ~15× the hook alone) fails a real hang
  and stops failing a starved fork. No `.skip`, no retry, no `--passWithNoTests`, no assertion changed.
  Honest limit: the flake never reproduced on demand during this wave, so this is a *bounded* risk, not
  a demonstrated cure. The alternative that would remove the cost — one shared farm across files —
  would weaken the isolation these tests rely on.
- **`src/test/ui/scan-qr.test.tsx` "hands a batch sticker to the weigh-in sheet with the cycle already
  picked", root-caused (the seventh red above).** It passed twice, then failed once in a full run, then
  passed alone and in three whole-`client-jsdom` runs — so the reproduction recipe had to be built
  rather than waited for: with ten busy loops saturating the 12 cores, the file alone goes red
  reproducibly. The failure is not a timeout: `aria-pressed="false"` received. `Harvest.tsx:236-268`
  renders the chips in the commit that reads the cached cycles, and the `?batch=` preselect runs in the
  `useEffect` **one commit later**, so `findByRole` by name can resolve on the intermediate frame and
  the assertion then inspects the unpressed chip. The product reaches the right state; the oracle asked
  for presence and checked state non-atomically. Fixed by putting the state in the query —
  `findByRole('button', { name: `${BATCH} — GH01`, pressed: true })` — which is what the sibling case in
  the same file (the deep-link-through-the-lock test) and `harvest.test.tsx:115` already do for this
  observable.
  **Teeth, proven by mutation:** `Harvest.tsx:266`'s `setCycleId(match.id)` was replaced with `void match`
  in place (backup at `/tmp/Harvest.audit-backup.tsx`, restored under `cmp`, `git diff` empty afterwards).
  Under the same load **both** preselect cases went red — `× hands a batch sticker… 20 260 ms` and
  `× carries /r/b/X to the PIN and lands prefilled after unlock 20 766 ms` — with the DOM dump showing the
  chip present and `aria-pressed="false"`. So the rewritten assertion still fails when the preselect
  breaks; it only stopped passing when the preselect has not happened *yet*. Nothing was skipped, no
  timeout raised, no `retry` added; the other five cases in the file are untouched.

### 12.5 Still unverified, with the blocker proven rather than assumed

> **Superseded 2026-11-02 by §13.1** — the JRE landed, the emulator ran, and the rules are verified. Kept
> because the blocker being real is itself a finding.

`npm run verify-rules` is a static parse. The runtime check was attempted on 2026-11-01 and is blocked
one step earlier than §0/§9 recorded: `firebase-tools` **is** installed now (15.34.2) and
`firebase.json` **does** carry a `firestore` block (`{"database":"(default)","location":"nam5",
"rules":"firestore.rules","indexes":"firestore.indexes.json"}`), but

```
$ npx firebase emulators:exec --only firestore --project demo-test 'echo EMULATOR_UP'
Error: Could not spawn `java -version`. Please make sure Java is installed and on your system PATH.
```

No JRE exists on this machine (`/usr/lib/jvm` absent), and installing one needs `sudo`, which is the
user's step. So: **`firestore.rules` enforcement remains UNVERIFIED at runtime**, and with it the four
"the rules deny it" claims in §3–§4. The one thing an emulator run would additionally settle — whether
the 4 pinned index merges in §12.1 really resolve — also waits on it. Given a JRE, the rules can be
driven over the emulator's REST API with a fake token and no new dependency; the `emulators` block in
`firebase.json` and any dependency would need the user's approval.

### 12.6 Verdict after this wave

> **Superseded 2026-11-02 by §13.6** — the one red gate it blocked on is green; what blocks release now is
> a product decision and two checks this machine cannot run.

**NO-SHIP, on one gate red.** Every P0 and P1 the review named is now closed *in code* and pinned by a
test that can fail; the money writes refuse over-cap products with `400` instead of faulting `500`, and
the idempotency lockout that §10 item 14 described is gone with mutation proof behind it. What blocks
release is a deployed-artifact defect: `firestore.indexes.json` does not cover the reads the API
performs (§12.1), so those requests fail on real Firestore with `FAILED_PRECONDITION` and the client
outbox would retry them forever. The 6 reds are that statement, and they must turn green by
**regenerating the manifest**, never by editing the gate. Two product decisions from §11 are settled
(expense `status` → refuse; approval ceilings → validate on write); the two profit definitions (P1-10)
are still open. `08-push-release` stays unstarted — pushing is the user's call.

## 13. Prompt 6/8 close-out — measured 2026-11-02

§12 is superseded by this section wherever they disagree. The two things §12 left open — the rules
verdict and the index manifest — are both closed here, and the second closes with a limit that did not
exist in §12.5's account of it.

**Gate — measured 2026-11-02 on the working tree, `java` present (`openjdk 27.0.1.0.3`), `firebase` CLI
15.34.2.**

| Command | Exit | Output |
|---|---|---|
| `npm run lint` | **0** | `tsc --noEmit`, no diagnostics |
| `npm test` | **0** | `Test Files 80 passed (80)` · `Tests 703 passed (703)` · 30.38 s |
| `npm run verify-rules` | **0** | 34 collections deny-all + catch-all · 187 composites + two pointer lines |
| `npx firebase emulators:exec --only firestore --project demo-test 'npx tsx scripts/verify-rules-runtime.ts'` | **0** | `rules: RUNTIME OK — deny-all enforced by the emulator, Admin SDK unaffected` |
| `npx firebase emulators:exec --only firestore --project demo-test 'npx tsx scripts/verify-indexes-runtime.ts'` | **2** | `indexes: RUNTIME IMPOSSIBLE — the emulator grants no index verdict` |

Nothing was pushed, nothing was deployed, and no request left this machine except the emulator's own
first-boot JAR fetch. `demo-test` is the emulator's offline demo project; the real Firebase project was
not addressed, read, or written.

### 13.1 `firestore.rules` is verified at runtime — §12.5's blocker is gone

`scripts/verify-rules-runtime.ts` drives the emulator's REST surface and asks the only question the
rules file makes a claim about: does a client session grant anything? What was observed, verbatim:

```
emulator: 127.0.0.1:8080
admin sdk: listed cycles over gRPC (0 docs) — the API's path works
admin sdk: wrote cycles/admin-probe at 2026-11-02T10:17:23.358Z
client: 175/175 unauthenticated verbs denied across 35 collections, including one no clause names (catch-all)
control: 175/175 of the same verbs passed for the owner
catch-all: 177/177 denied in total, including two subcollection paths no clause names
rules: RUNTIME OK — deny-all enforced by the emulator, Admin SDK unaffected
```

The shape of that result is what makes it worth recording:

- **175 probes** are `list / get / create / update / delete` over the 34 collections `firestore.rules`
  names, plus `not_named_in_the_rules_file` — a collection no clause mentions, which only the
  `match /{document=**}` backstop can refuse — and every one came back `403`. Two nested paths
  (`cycles/4/production`, `anything/deep/here`) add the two extra refusals, so the subcollection fall
  through to the backstop too.
- **The same 175 verbs, replayed as the emulator's trusted caller (`Authorization: Bearer owner`), all
  passed.** Without that control the 403s would be indistinguishable from a broken REST surface: the
  selective enforcement is what makes a denial mean "the rules said no".
- **The Admin SDK, which is the path the shipped API actually uses, both read and wrote the same
  collection while the client probes were being refused** — the other half of the policy in the rules
  header, and the half a REST-only check cannot reach.

This retires §12.5 and with it the caveat that hung §3–§4's four "the rules deny it" claims in the air.
It also settles, for free, the half of §12.1's merge question that §12.5 hoped an emulator would answer:
it does not, for reasons in §13.2.

**What this does not prove.** It proves the file's policy is enforced by a Firestore rules engine. It does
not prove production runs this file — deploying `firestore.rules` is an off-machine write, and nothing in
this wave did one. That gap is a deployment step, not a verification step, and it belongs to Prompt 8/8.

### 13.2 The manifest was regenerated from the reads — and no emulator on this machine can verify it

§12.1's 130 findings are closed by `firestore.indexes.json` as it now stands: 33 composites → 187.

- **Derivation, not transcription.** `scripts/index-plan.ts` holds the read surface — the seven CRUD
  groups walked through the real `parseListQuery`, plus 25 hand-written reads transcribed from their call
  sites — and `scripts/generate-indexes.ts` emits both the deployed manifest and
  `scripts/indexes-expected.generated.ts` from it. `p9/index-coverage.test.ts` imports the same module, so
  the gate and the artifact cannot disagree; that shared source is the reason a regenerated manifest is
  allowed to change a gate at all.
- **Idempotent, measured:** re-running the generator gives `reads walked: 579, declarations tried: 632,
  indexes now declared: 187 (187 kept + 0 added)` and both files come back byte-identical under `cmp`.
- **Composition, measured:** 177 composites are what the reads need; the deployed 187 also carries the 10
  §2.4 names that no current read asks for, because a plan-named index must not vanish from a deployed
  artifact. All 33 §2.4 entries are present. 187 sits under the 200-per-database cap Firestore applies
  without billing.
- **The unreachable filter became a real fix, not a gate exception.** §12.1 item 3 was
  `GET /payments?direction=…`: `PLAN-backend.md` §3.5 names a payments filter `direction`, and
  `api/lib/pagination.ts:53` already spends that parameter on the sort control, so the request was
  refused before any read. The filter is `payment_direction` now (`api/lib/resources.ts:547`, stored
  field unchanged) and `src/test/backend/p3/core-api.test.ts` pins both halves: `?payment_direction=in`
  returns the one matching row, and the old `?direction=in` is still a `400 VALIDATION_FAILED` sort
  value. **Deviation from §3.5, deliberate:** no client in `src/` ever sent that filter, so the rename
  breaks nothing that exists, and the alternative — making `parseListQuery` yield `direction` to filters —
  would silently change `?direction=asc` for every list in the API.
- **The remaining limit, which §12.5 did not know about.** The `__name__` case is still unmodelled, so the
  list is a lower bound rather than a complete set. And the engine itself cannot be asked here: the new
  probe issues a query whose composite index is declared nowhere, and **the emulator serves it** —
  `control: the emulator SERVED the query — no composite index was required`, exit 2. That matches the
  upstream state (firebase/firebase-tools#2027, open since 2020, requesting index support in the emulator).
  So `scripts/verify-indexes-runtime.ts` deliberately refuses to report a green: replaying the 579 shapes
  through something that grants no index verdict would have manufactured exactly the false assurance this
  report exists to catch. Index coverage therefore rests on two things and no third: `indexCovers` (Google's
  documented rules, transcribed) and `FakeFirestore`'s `REQUIRED_INDEX_UNSPECIFIED` refusal at route tier,
  which is what made the five §12.1 reds red. Confirming them needs a real database, which is a deploy.

### 13.3 What turned the six reds green, audited for weakening

Six reds became zero, and 696 became 703 (the extra is the new `payment_direction` case). The user
instruction was "do not weaken or skip any test", so every assertion rewrite in this tree is listed with
the reason it is not a weakening. No `.skip`, no `.todo`, no `--passWithNoTests`, no retry, no raised
timeout, no `any` cast, no new dependency.

| Change | Kind | Why it still has teeth |
|---|---|---|
| `UNVERIFIED_MERGES` (4 exemptions) → `MERGE_WITH_RANGE_READS` (empty) | gate | It inverted: the old list was a permission to leave four reads unproven; the new one is a hard invariant that turns red the moment any read again depends on an undocumented merge. Coverage was bought with 187 declared composites, not by dropping the check |
| the read enumeration moved out of `p9/index-coverage.test.ts` into `scripts/index-plan.ts` | refactor | Same 25 `DIRECT_READS` entries, same seven CRUD groups, same `filterSubsets`/`parseListQuery` walk — relocated verbatim so the gate and the generator read one transcription. 14 of the call-site citations were re-checked line by line against the current source (`api/lib/guards.ts:111`, `api/routes/cycles.ts:416`, `:478`, `api/lib/aggregate.ts:78`, `:101`, `:126`, `api/routes/sales.ts:67`, `:128`, `:203`, `api/routes/reports.ts:60`, `:242`, `:404`, `:417`, `:449`) and each lands on the read it claims |
| `verify-rules.ts`: `EXPECTED_INDEXES` equality → §2.4 floor **plus** `GENERATED_INDEXES` equality | stricter | A hand-added index is now as loud as a missing one, and the set only moves by re-running the generator |
| `p9/firestore-routes.test.ts`: `rev` `toBeUndefined()` → `toBe(1)`, `deleted_at` `toBeNull()`, `created_at` `toBe(FROZEN_NOW)` | correction | The old expectation contradicted an assertion already committed at adapter tier: `src/test/backend/firestore-adapter.test.ts:331-335` pins that an in-transaction `append` **does** carry `rev: 1`. Cycle creation writes its phase row inside the create transaction (`api/routes/cycles.ts:163`), so the route test was describing the wrong path. The rewrite asserts more than it replaced. PLAN §148's STD block covers *mutable* documents, so an append-only row gaining a `rev` is a shape question, not a money one — recorded as an open item in §13.4 |
| `p9/firestore-routes.test.ts`: the P&L case asserted `totals` was defined → asserts `pools.materials == 400_000` and `by_grade[0].net_weight_g == 1_234_567` | stricter | `§4.11` answers `pools`, never `totals`; a `toBeDefined()` on a wrong key is the false green this wave was supposed to hunt. The two figures are hand-computed from the seeded issue (4000 `qty_milli` × 100000 `unit_cost_piastres` ÷ 1000) and the seeded harvest |
| `src/test/ui/reports.test.tsx`: the printed window label was predicted from today's date → read back off the request, with `to >= from` asserted | correction | Measured, not argued: with the committed assertion restored the file fails **today** — `Unable to find an element with the text: 2026-11-05 → 2026-11-02`, while the DOM reads `2026-11-05 → 2026-11-06`. The old oracle recomputed `nextRange`'s rule inside a screen test, so it was red on the first four days of any month: picking the 5th while the month-to-date window ends on the 2nd pushes the near edge past the far one, and the far edge is carried with it rather than sending a pair `api/routes/reports.ts` would refuse. The rule itself is pinned at unit tier with fixed dates (`src/test/ui/report-model.test.ts:195-207`), which is where it belongs; what the screen owes is that the label matches the request it actually sent, and that is now asserted directly instead of via a second implementation. Both versions were run; the tree was restored byte-identical under `cmp` |

### 13.4 Open after this wave, with owners

1. **The two profit definitions (P1-10) — the user's decision, written up in §13.5. Nobody has picked.**
   **Decided 2026-11-03: option 3, plus the maintenance sub-decision. Implemented and gated in §14.1.**
2. **Index coverage is unconfirmed by any engine.** Owner: whoever runs a real deployment (Prompt 8/8, with
   approval). Ask again with `scripts/verify-indexes-runtime.ts`; if the emulator ever grows enforcement,
   its exit 2 becomes a replay of the 579 shapes.
3. **`firestore.rules` is proven for this file, not for production** — the deploy is the gap. Owner: release.
4. **`append()` has two stamp sets depending on whether the caller opened a transaction**
   (`api/lib/repo/firestore.ts:108` vs `:279`, pinned at `firestore-adapter.test.ts:312-336`). Harmless
   today: the only transactional appends are `chamber_phase_history` and `auth_attempts`, and nothing sums
   or revises either. Load-bearing the moment someone appends a collection that *is* summed, because
   `FirestoreRepo.sum` filters `deleted_at == null` and a field that is absent never equals null in
   Firestore — `firestore-adapter.test.ts:347-357` already pins that trap with a fake row. Owner: backend
   lead, before any new `append` site.
5. **The parallel Convex + SQLite migration in this same tree is unfinished and uncommitted** (`convex/`,
   `api/lib/repo/sqlite.ts`, `api/lib/repo/index.ts`, `api/lib/env.ts`, `src/test/backend/p9/repo-parity.test.ts`,
   `.env.example`, `package.json`, `package-lock.json`, the `sqlite.ts` line in `p8/determinism-gate.test.ts`).
   It is green, but a release cut from `migrate-to-convex` today would ship a backend whose second
   storage engine is mid-migration. This wave committed none of those files.

### 13.5 P1-10, the two profit definitions — options, and a recommendation

> **Decided 2026-11-03 by the owner: option 3, and the maintenance sub-decision resolved toward the
> ledger.** §14.1 records the implementation and its proofs. The options and the arithmetic stay here
> because this is the reasoning of record, not a stub.

The app computes "profit" twice, in two files, from two different cost sets, and both answers are
reachable from the UI.

**A — the cycle P&L** (`GET /cycles/:id/report/pl`, `api/routes/reports.ts:144-164` through
`pnl()` at `api/lib/cost-engine.ts:89-112`):
`net_profit = sales − (materials + labour + rent + utilities + depreciation + maintenance + other)`,
where materials come from `inventory_movements` unit costs, labour from `labour_entries` plus fixed
labour, rent from the greenhouse's `rent_amount_piastres` prorated over operating days, utilities from
`utility_readings`, depreciation from `assets`. **It reads the expense ledger for exactly two types** —
`maintenance` (`api/lib/aggregate.ts:150-154`) and `general`/`other` (`:161-165`). An approved expense row
typed `materials`, `labour`, `rent`, or `utilities` never reaches it: those pools are derived elsewhere.

**B — the window report** (`api/routes/reports.ts:385`, and per cycle at `:392-393`):
`profit = revenue − Σ approved expenses in the window`, one `listAll` over `expenses`
(`:323-331`). It reads no movement, no labour entry, no rent allocation, no asset, no reading.

They cannot be reconciled by arithmetic because they count different things, and the PRD asks for both:
§14.3 (prd.md:822) defines net profit as sales − (خامات + أجور + إيجار + طاقة + إهلاك) — A's set, minus
`maintenance`/`other` entirely — while the KPI table (§13, prd.md:799) defines صافي الربح as
الإيرادات − المصروفات — B. PLAN:1208 repeats §14.3. PRD:526 is the tiebreaker of intent:
"مصاریف مش محسوبة = الربح اللي بتعرضه غلط" — an expense not counted is a wrong profit.

| Option | What changes | Cost | What the farmer sees |
|---|---|---|---|
| **1. Widen B into A** — the window endpoint recomputes the seven pools per cycle and takes the slice that falls in the window | B's revenue and expense reads gain pool reads; new derived reads on `inventory_movements`, `labour_entries`, `utility_readings`, `assets`, `expenses`; some new composites | largest change in this list, and **the PRD never defines how a cycle's rent or depreciation is split across a calendar month** — the rule would be invented here | one profit number, always full-absorption |
| **2. Narrow A into B** — drop the derived pools, profit = sales − approved expense rows | deletes most of the cost engine | breaks PRD §14.3 and PLAN:1208 outright, and systematically overstates profit for this farm, because the plan says "No expense row is created for stock issues" (§2.2.16) — materials would vanish from the answer | one profit number, wrong by design |
| **3. Keep both, name them** — `net_profit_piastres` stays A's and becomes the only field in the API that may be called profit; B's `profit_piastres` is renamed to what it actually is (`margin_piastres`, or `cash_profit_piastres`) and the client labels it as the cash view | a field rename on one endpoint, its UI label, and one assertion that both endpoints agree on the *costs they share* | small; every claim stays inside a number the PRD already sanctions | two numbers, two names, no ambiguity about which is "the" profit |
| **4. Delete B's profit** — the window report answers revenue, expenses, weight, BE, and stops | removes a field the UI renders today | small, but it takes a figure away from the farmer mid-season | one profit number, one less KPI |

**Recommendation: option 3**, with one addition. It is the only option that can be pinned by a test
today (a golden fixture asserting A's pools and B's ledger total for the same cycle, plus a check that no
endpoint returns a field named `*_profit_*` except the P&L), it invents no allocation rule the PRD does
not state, and it stops the two definitions from being read as a disagreement between screens. If the
farmer genuinely needs a monthly P&L, that is option 1 and it should arrive as its own PRD item with the
allocation basis written down first — not as a side effect of a rename.

The addition: whichever option is chosen, **`maintenance` double-counts inside A** — the pool is
`maintenance_logs.cost_piastres` **plus** approved `maintenance` expense rows
(`api/lib/aggregate.ts:155-157`), so a workshop that logs the job *and* pays for it in the ledger is
charged twice. That is a second product decision hiding inside the first: either the log is the record
and its expense rows are ignored, or the ledger is the record and the log is display-only. I would pick
the ledger (one money source, PRD R15's single source of truth) and make `maintenance_logs` non-monetary,
but I have not changed it.

### 13.6 Verdict after this wave

**NO-SHIP — and it is no longer a red gate.** `npm run lint`, `npm test` (80 files, 703 tests),
`npm run verify-rules` and the rules emulator run all exit 0; the two artifacts §12 blocked release on
are fixed, and `firestore.rules` is now something we watched happen rather than something we parsed.

What still keeps it from shipping, in order of weight:

1. **P1-10 is an open product decision** (§13.5). The app shows the farmer two different answers to "did
   I make money" under the same word. Choosing is the user's call, not a test's, and shipping before it
   picks one ships a known ambiguity in the one number the whole product exists to produce (PRD R15).
   **Closed 2026-11-03 — the owner picked option 3; §14.1 has the code, the tests and the mutations.**
2. **Nothing in the index manifest has been confirmed by a real Firestore** (§13.2). The emulator gives no
   verdict, the `__name__` case is unmodelled, and the whole reason this wave regenerated the file is that
   unindexed reads fail with `FAILED_PRECONDITION` in production and the client outbox retries them
   forever. The static proof is as strong as this machine can make it; it is not the engine.
3. **The Convex + SQLite migration is mid-flight in this same tree** (§13.4 item 5). Cutting a release from
   `migrate-to-convex` now would ship two storage engines, one of them unfinished.
4. `firestore.rules` and `firestore.indexes.json` are proven **as files**; no deployment has been made from
   here, and neither has ever been exercised against the real project.

`08-push-release.md` stays unstarted: it pushes, and pushing is the user's call.

---

## 14. Owner decisions of 2026-11-03 — P1-10 closed, Convex chosen

§13.6 left the release blocked on a product decision and on a half-finished migration. Both are now
decided by the owner, in writing, and the first of them is implemented.

### 14.1 P1-10 is decided: option 3, and maintenance is charged once

**The rename.** `GET /dashboard/kpis` answers `margin_piastres` — top level and per cycle
(`api/routes/reports.ts`, the `sendData` at the end of the KPI handler) — and `net_profit_piastres`
is left to the two reports that come out of `pnl()` (`api/routes/reports.ts` P&L and performance).
The client follows: `DashboardKpis` (`src/hooks/api.ts`), the card and its new `hint`
(`src/screens/Dashboard.tsx`), and `COPY.dash.margin` / `marginHint` (`src/lib/i18n.ts`), so the
farmer reads *الهامش النقدي — الإيرادات − المصروفات المعتمدة في الفترة* where the P&L reads صافي الربح.
Five test fixtures that named the old key were updated in the same commit; nothing was loosened.

**The double count.** The maintenance pool no longer adds `maintenance_logs.cost_piastres` on top of
the approved `maintenance` expense rows (`api/lib/aggregate.ts`). The ledger won: it is the only
maintenance surface with an approval (INV-9), the only one a screen writes (`src/screens/Expenses.tsx`
— there is no maintenance-log screen anywhere in `src/screens/`), and the one the window already
sums, so the two surfaces now agree on that cost by construction instead of by luck.
`maintenance_logs` stays what PRD §7 asks for — the maintenance *schedule* (`prd.md:223`), and its
`cost_piastres` is display, not money. PLAN §7.3 asked for a direct sum of both; **PLAN §13.28**
records the deviation, next to §13.29 for the rename and §13.27 for the backend.

**Proof, measured on the committed tree, not argued.** Two new files:

| Test | What it can fail on |
|---|---|
| `src/test/backend/p8/profit-field-ownership.test.ts` (4 cases) | a `profit` key anywhere in the KPI body (walked recursively, so the per-cycle entries are covered too); the two surfaces disagreeing on the shared 70 000; a second profit-shaped key in `api/**` — the case walks the source and asserts `net_profit_piastres` is computed exactly once, in `pnl()`, and forwarded untouched everywhere else |
| `src/test/backend/p8/maintenance-single-count.test.ts` (5 cases) | a log alone entering the pool; a job both logged and paid entering it twice; the pool escaping `total_cost_piastres`; a pending row getting in; the performance report disagreeing with the P&L |

**Mutation-revert, run both times.** Reverting the rename (`margin_piastres:` → `profit_piastres:`)
turns **3 of the 4** ownership cases red — `expected [ 'from', 'to', …(6) ] to include
'margin_piastres'` twice and `expected [ 'net_profit_piastres', …(1) ] to deeply equal
[ 'net_profit_piastres' ]`. Reverting the aggregate fix turns **4 of the 5** maintenance cases red
with the arithmetic the defect described: a 30 000 log alone answers `30000`, and one 70 000 job that
is both logged and paid answers `170000` (30 000 + 70 000 + 70 000). Both files were restored
`cmp`-identical afterwards.

**Index consequence.** The removed read was the only thing asking Firestore for
`[maintenance_logs, cycle_id, created_at ASC]`, so the manifest lost it: 187 → **186** composites.
`npx tsx scripts/generate-indexes.ts` reports `reads walked: 578, declarations tried: 631, indexes now
declared: 186 (186 kept + 0 added)` — the `0 added` is what proves the pruned entry came from a read
and not from the PLAN §2.4 floor, so the 10 floor extras are unchanged. Regenerating twice in a row
leaves both emitted files byte-identical.

### 14.2 The backend is Convex, and this is the reason

The PRD names the stack at `prd.md:1113` as "do not substitute" and Prompt 1 §9 HARD DON'Ts (the bullet
that reads "Do not change the stack … without writing the reason into the deviations table") allows
the change only with the reason written down. The reason, in the owner's words:
**Firebase required too many manual steps from an owner who is not technical and needs the agent to own
the whole backend, deployment and operations end to end.** Console trips, a service-account key, index
deploys and rules deploys are all operator work; Convex is driven from a CLI. Recorded as
**PLAN §13.27**.

What that decision does *not* touch: `prd.md:1111` and §16.1 make offline-first a product requirement,
and Convex persists nothing on the device, so **Dexie and the outbox stay** — the cache, the queue, and
the replay-on-reconnect contract are unchanged by this migration. The money rules (INV-1…INV-9), the
34 collections, the HTTP surface the client speaks, and the §14.3 P&L definition carry over as the
acceptance criteria for the Convex path. `firestore.rules` and `firestore.indexes.json` retire only once
that path passes the behavior tests this report has been using, and that removal will be its own commit.

### 14.3 Gate, re-measured on the committed tree

| Command | Result |
|---|---|
| `npm run lint` | exit **0** |
| `npm test` | **82 files, 712 tests, all green** (34.25 s) — the 703 of §13.6 plus the 9 new cases |
| `npm run verify-rules` | exit **0** — `rules: 34 collections deny-all + catch-all — STATIC OK` / `indexes: 186 composites present` |
| `npx tsx scripts/generate-indexes.ts` | idempotent, `186 kept + 0 added` |

### 14.4 What this section does not prove

1. **Nothing here is deployed.** No Firebase write, no Convex deploy, no push. The rules verdict is still
   §13.1's: this file's policy is enforced by an emulator on `demo-test`, not by a production project.
2. **The index manifest is still unconfirmed by a real Firestore**, and the emulator still gives no
   verdict (§13.2, `scripts/verify-indexes-runtime.ts` exits 2 by design).
3. `scripts/index-plan.ts` **transcribes** the API's reads by hand — `p9/index-coverage.test.ts` proves
   the manifest covers that transcription, not that the transcription matches the code. Deleting the
   `maintenance_logs` read made that gap concrete: nothing in the gate went red when the read disappeared
   from `api/lib/aggregate.ts`, and only the manual edit to `index-plan.ts` kept the two in step. Owner:
   backend lead. A source-parsing check, or the real-engine replay §13.2 names, would close it.
4. **The Convex + SQLite migration is the open work**, and it lives in this tree uncommitted. §13.4
   item 5 stands until it is finished, gated, and either committed or backed out.
   *(Closed 2026-11-04: committed as the seven commits of §15.1, gated in §15.2, and pushed to the
   development deployment in §15.3. Read §15 for the current state; items 1–3 above still stand for the
   Firestore path.)*

## 15. The Convex migration finished and run on a real deployment — measured 2026-11-04

§14.4 item 4 is closed. The `convex/` port is committed, it passes every gate in this repo, and it is no
longer only an in-memory object: the current tree is pushed to the **development** deployment and answers
over its own HTTP surface. What follows is only what was run and read today; everything that could not be
run here is in §15.7 and is labelled UNVERIFIED.

### 15.1 What is in the tree, as seven separately revertible commits

| Commit | It contains |
|---|---|
| `429256f` | the credential-less local server kept on one SQLite file (`api/lib/repo/sqlite.ts`) — the parity engine while the move is checked |
| `17bbbb6` | the `convex/` backend itself: **36 source files, 10 774 lines**, `convex/schema.ts` (724 lines) with **35 tables and 106 declared indexes**, the `convex/http.ts` router that serves the same `/api/*` surface the client already speaks, and the §14 decisions applied inside it |
| `a111470` | `src/test/backend/p10/` — the Convex twin of the p8 route tests, driven through `convex-test` + `t.fetch` over that router |
| `09d1ded` | `p10/offline-outbox-convex.test.ts` — PRD §16.1 against Convex (10 cases, §15.5) |
| `8c0a509` | the last deployment blocker: the `convex-test` module glob had to become a test file (§15.3) |
| `7d2bb59` | the client may be built against a named deployment (`apiBaseUrl()` + `VITE_CONVEX_SITE_URL`), with the test environment pinned so no test can reach one |
| `51a322b` | `convex:dev / convex:push / convex:seed / convex:test` in `package.json` and a `convex/README.md` that says which one does what |

Recorded as deviations **§13.30** (schema-declared indexes replace the rules + index manifests — nothing
to deploy in a console), **§13.31** (the base URL is a build-time switch, pinned to `''` under test) and
**§13.32** (why a `.test.ts` file lives inside `convex/`) in `PLAN-backend.md`.

### 15.2 The gate, re-measured on this committed tree

| Command | Result, read from the run |
|---|---|
| `npm run lint` | exit **0** (`tsc --noEmit`, which typechecks `convex/` too) |
| `npm test` | **89 files, 793 tests, all passed**, 29.96 s, exit 0 |
| `npm run verify-rules` | exit **0** — `rules: 34 collections deny-all + catch-all — STATIC OK`, `indexes: 186 composites present` (the Firestore path's own gate, still standing) |
| `npm run convex:test` | exit **0** — **6 files, 76 tests** |
| `npm run build` | exit **0** — `✓ built in 7.71s`; the bundle exists, which is all this proves (see §15.7 item 2) |

Where the 793 sit, counted straight out of the per-file lines of that run:

| Suite | Files | Tests |
|---|---|---|
| Convex (`src/test/backend/p10/`) | 6 | 76 |
| Express/Firestore path (`api/`, `scripts/`, `src/test/backend/` except p10) | 46 | 353 |
| Client / UI | 37 | 364 |

That split is also why §15.6 says the Firestore files cannot retire yet.

### 15.3 It deploys, and the one defect that stopped it

`npx convex dev --once` — target printed by the CLI itself:
`[Development] techmoamen:mushroom-system:dev/momen-2 (dev) → https://tame-lemming-550.convex.cloud`.
No `--prod`, no production flag, and nothing was passed to any other deployment all session.

```
✔ 09:59:25 Convex functions ready! (7.12s)      push exit = 0
```

Before `8c0a509` the same command failed with `Failed to analyze _test_modules.js: Uncaught TypeError:
import.meta unsupported`. The reason is structural: `convex-test` needs the module map of `convex/`, and
`import.meta.glob` resolves relative to the file that declares it, so the map has to live inside `convex/`
— but a non-test file there is *deployed*, and a deployed module has no `import.meta`. The fix is the
filename: `convex/_test_modules.test.ts`, whose glob also excludes `**/*.test.ts(x)`, so the deployment
skips it and nothing deployable imports it. The push above is the proof, not the argument. `git status`
after the push is empty — regenerated codegen came back byte-identical.

### 15.4 All 27 sync collections run on the deployment, indexes included

`SYNC_COLLECTIONS` (`src/lib/data/sync.ts:20-48`) has **27** entries. Each was read on the dev deployment
through the same function the router calls, with the oldest cursor and a small page:

```
npx convex run data:sync '{"userId":"1","role":"owner","collection":"<c>",
  "since":"1970-01-01T00:00:00.000Z","cursor":null,"limit":2,"nowIso":"…"}'
→ pass=27 fail=0
```

All 27 returned `server_time` — greenhouses, varieties, partners, suppliers, customers, price_list_items,
employees, assets, maintenance_logs, cycles, chamber_phase_history, operational_logs, production,
waste_logs, inventory_items, inventory_movements, invoices, transactions, payments, expenses, petty_cash,
petty_cash_transfers, labour_entries, payroll_entries, utility_readings, sensor_readings, audit_log.

This is the check the p10 suite cannot do. `convex/lib/db.ts:331-344` picks the index **by name at
runtime** (`by_updated_at` or `by_created_at`), so a collection whose table is missing that index throws
only on a real deployment; `convex-test` builds its indexes from the same schema object in memory and
cannot tell the two apart. The 27 OKs are the evidence that the `syncIndexes()` declarations
(`convex/schema.ts:29-33`) reached the deployment.

Three more readings from the same deployment, all through the CLI:

| Check | Result |
|---|---|
| `npx convex run seed_node:run '{}'` (second time) | `{skipped: 14, written: 0}` — seeding the dev deployment twice writes nothing twice |
| health insights, last 72 h | `insights: []` — "No issues found. The deployment is healthy over the last 72 hours." |
| failure logs (`status: failure`) | zero entries |

And the two owner decisions are visible in the deployed answers, not just in source:
`reports_ops:dashboardKpis` returned `"margin_piastres": 0` with **no** `profit`-shaped key anywhere in the
body (checked over four windows: July, August, September, October 2026 — all zero, because the seeded
fixture carries no approved money in them), while `reports_ops:cyclePl` for cycle 4 returned
`net_profit_piastres` and `total_cost_piastres`. The only non-seeded rows on the deployment are four
`expenses` documents created and soft-deleted during earlier probes today (`deleted_at` 07:45–07:48); they
still appear in `/api/sync/expenses` because sync deliberately includes tombstones so a device drops a row
the server deleted.

### 15.5 PRD §16.1 holds against Convex, and four mutations prove the tests bite

`p10/offline-outbox-convex.test.ts` is 10 cases over the **real** stack: `MushroomDb` on fake-indexeddb,
the real `ApiClient`, the real `enqueueWrite`/`flushOutbox`/`pullCollection`, and the real Convex router
via `convex-test`. The bridge is a `fetchImpl`, not a stub client — every request goes through
`convex/http.ts` and every response comes from a Convex function.

Each mutation is one shipped line made wrong, then restored from a byte copy (`cmp` clean, tree clean):

| Mutation | Turned exactly this red |
|---|---|
| M1 — a flushed row is not deleted (`outbox.ts`, success path) | `× delivers the queued write on reconnect, exactly once, and the server keeps it` |
| M2 — a retry mints a fresh idempotency key instead of the stored one | `× reuses the stored idempotency key on every retry, so a 5xx cannot double-post` |
| M3 — the client ignores `VITE_CONVEX_SITE_URL` | `× points at the Convex site router and never doubles the slash`, `× keeps a path prefix the deployment is served behind`, `× sends its sync request to the Convex site, not to the proxy` |
| M4 — Convex skips the stored idempotent answer and re-runs the write (`convex/lib/idempotency.ts:34`) | `× replays the same idempotency key on the server as the same answer, not a second row` |

M1 and M4 are the two halves of the replay contract: the client must send a queued write once
(`sent` grows by 1, the second flush adds nothing), and even if it arrives twice the server must answer the
same document. The queue survives the offline window, keeps its key across a retry, and a pull does not
clobber an unsent edit (`note: 'typed-offline'` survives the pull and lands after the flush).

§14.1's two mutation runs (the rename revert, the aggregate revert) stand as written there; these four are
the Convex-side additions.

### 15.6 The Firestore files are **not** retired, and that is the honest call

Step 6 retired `firestore.rules` / `firestore.indexes.json` only "once the Convex version passes the same
behavior tests". It does not yet: the Convex port has **6 files / 76 tests** against the Express path's
**46 files / 353 tests**. p10 covers the money and offline invariants that were asked of this session
(maintenance single count, profit-field ownership, sync coverage for all 27 collections, the offline
outbox, the expenses lifecycle, transfers) and nothing more. Deleting the rules manifest now would trade a
353-case oracle for a 76-case one and leave the release with no way to re-derive the answer. Both files
stay, still gated (`verify-rules` exit 0, `186 composites`), and their removal remains its own future
commit with §13.27's parity sentence satisfied.

### 15.7 What this section does not prove — UNVERIFIED

> **Read §16 first.** Four of the nine items below were closed later the same day: 1 (a production
> deployment now exists and is seeded), 2 (Playwright is in the repo and a real browser ran the app),
> 4 (`scanAll` is converted to indexed reads), 6 (`ai-diagnose.test.tsx` is no longer load-sensitive).
> What is written below stays as the record of what was known at the time.

1. **Production does not exist for this backend.** Everything above is the development deployment. No
   `--prod`, no production key, no production `SESSION_SECRET`. A real farm's data has never been in it;
   it holds the 14-document fixture plus four deleted tombstones.
2. **No browser has ever run this app against Convex.** `npm run build` compiles and `tsc` typechecks, but
   there is no Playwright/Cypress in this repo and no browser was driven: the service worker, the manifest,
   the install path, and whether IndexedDB really keeps the outbox across a reload or a process kill are
   **UNVERIFIED at browser level**. §15.5 proves the same contract at the module boundary.
3. **Parity is partial**, as §15.6 says: 76 Convex cases against 353 Express cases. The Convex port's
   report surface is the routes p10 actually exercises plus the special routes in
   `convex/special_routes.ts`; the rest of the Express suite's cases (bulk imports, per-screen report
   arithmetic, the 100k tests) have no Convex twin.
4. **Scale is unproven and the code says so.** Every list and report read goes through `scanAll`
   (`convex/lib/db.ts:250-261`, whose own comment calls `withIndex` "the scale follow-up") — correct at any
   size, a full table walk per read. Only the sync path and a handful of `by_app_id` lookups use an index,
   so 106 declared indexes are mostly future capacity, not present behaviour. 14 documents is not a farm.
5. **`SESSION_SECRET` on a fresh deployment is not automatic**: `convex/lib/token.ts` throws `INTERNAL`
   without 32+ characters, so a deployment without the env var returns 500 on `/auth/login`. Verified only
   as the failure mode, never as a working production secret.
6. **`ai-diagnose.test.tsx` is load-sensitive and was never fixed.** It measures a 4-second toast TTL
   (`src/hooks/runtime.ts:153`) against wall clock; earlier today one full run had it red on a loaded
   machine, and every run since — including this one — has had it green. The mechanism is known, the
   assertion is untouched, and on a different machine it can still move.
7. **iOS/Safari is untested** (no Apple hardware here): WebKit's storage eviction and service-worker
   behaviour under memory pressure are exactly where an offline-first app breaks quietly.
8. **The §14.4 index-plan transcription gap still stands** for the Firestore manifest: `index-plan.ts`
   transcribes the API's reads by hand, so `p9/index-coverage.test.ts` proves coverage of the transcription,
   not of the code. It does not affect the Convex path — Convex has no manifest to transcribe.
9. **Nothing was pushed to git** and no PR, issue or message was created. All seven commits are local on
   `migrate-to-convex`.

### 15.8 Next steps, in order

1. Port the remaining Express behavior cases to p10 until the two suites answer the same questions
   (~353 cases today vs 76); that is the only gate between this tree and retiring the two Firestore files.
2. Add the browser-level offline proof: a service worker round-trip with the network cut mid-write, then a
   reload — the one requirement (§16.1) this machine cannot currently demonstrate.
3. Give `scanAll` reads an index where the row counts make it matter, before the first real season of data.
4. Production: `npx convex deploy` after setting `SESSION_SECRET`, with hosting for the SPA and
   `VITE_CONVEX_SITE_URL` in the build. Owner approval for each of those, as they leave this machine.




## 16. Owner approval of 2026-11-04 (afternoon) — production, a real browser, and the reads

Everything below was run on this machine on 2026-11-04. Numbers are copied from the command output, not
from a plan. Where a step could not be completed the reason is the exact one, and the word `UNVERIFIED`
is used for anything that was not observed.

### 16.1 Production exists, was seeded, and every sync collection reads from it

Approved as four steps, done as four steps, on the project's own Convex account:

| step | command | measured result |
| --- | --- | --- |
| create the production deployment | `npx convex deployment create` (project `mushroom-system`) | `dynamic-rabbit-776` |
| set the session secret | `openssl rand -base64 48` → `npx convex env set SESSION_SECRET …` | set, never printed, never written to a file, never committed |
| deploy the functions | `npx convex deploy --confirm-production` | exit 0 |
| seed the fixture | `npx convex run seed_node:run` | `{written: 14, skipped: 0}`; a second run `{skipped: 14, written: 0}` — the seed is safe to repeat |

Then the live sweep the owner asked for — `data:sync` over every entry of `SYNC_COLLECTIONS`, called with
`npx convex run data:sync` against **prod**, `since=1970-01-01T00:00:00.000Z`, `limit=2`:

```
PROD pass=27 fail=0
```

All 27 collections answered with a `server_time` and no `id` field leaks. This is the only proof that the
`by_updated_at` / `by_created_at` indexes named at runtime in `convex/lib/db.ts` really exist on a
deployment — the in-memory suite cannot tell the difference, so a missing index here would be a production
error, not a test error. The prod HTTP surface was probed too: `POST /api/auth/login` → HTTP 200 with an
856-character token, `GET /api/sync/settings` → 200, `GET /api/sync/cycles` → 200.

One stray artifact to name: an earlier attempt created a second, empty production deployment
(`enchanted-dotterel-416`). Nothing was written to it and it holds no farm data. Deleting it is a
dashboard action and is on the human list (§16.8); it was not deleted because a deletion off this machine
needs its own approval.

### 16.2 A real browser ran the offline promise, and it found two defects the module tests could not

Playwright 1.64.1 is a dev dependency now (`@playwright/test`, with its Chromium and Firefox downloaded).
The suite is `src/test/e2e/offline.spec.ts`; the server it drives is `scripts/e2e-server.ts`, which is the
Express app on the **MemoryRepo** — so nothing a browser does can reach Firestore or a Convex deployment.

```
npm run test:e2e:no-webkit   →  vite build && playwright test --project=chromium --project=firefox
Test Files  2 passed (2)      Tests  4 passed (4)      (2 cases × 2 engines)
```

What the two cases do, in the order they do it: sign in as a seeded user, cut the network with
`browserContext.setOffline(true)`, type a real expense row into the real form, reload the page with the
network still cut, then assert the app came back from the cache and that the queue is still there — read
out of IndexedDB directly (`page.evaluate` on the raw `IDBTransaction`, not through the app), because the
app's own badge is not evidence that the row survived. Then the network comes back, and the write is
claimed to have synced **exactly once**, proven from three independent sides at once: the queue's own
`state`, the count of accepted `POST`s the server logged for that test (its log is reset in
`beforeEach`, because one server process serves both browsers), and the row count in the table. The
service worker is confirmed from `response.fromServiceWorker()` on the reload, and the manifest is
asserted as a fetched, parsed document with its icons and `start_url`.

Two product defects came out of this, and neither one was visible from jsdom or from an Express test:

1. **A queued write was thrown away when there was no session.** The outbox drains on a timer, every
   reload lands on `/lock` (the token is memory-only by design, INV-5), so the drain ran unsigned, got a
   401, and 401 is a *permanent* error — the row was rolled back and parked as failed before the farmer
   ever signed in. A farmer's offline work was destroyed by opening the app. Fixed by holding the queue
   until a session exists (`ca43b12`), with `src/test/client/outbox-no-session.test.ts` pinning both halves.
2. **An API answer could be replayed from the browser cache with no network at all.** Firefox happily
   serves a stored response that carries no freshness information: the offline screen showed a figure with
   the *same `x-correlation-id`* as the pre-offline request, which proves it was never revalidated. A
   balance the server never confirmed, on screen, while offline. Chromium refused to do it, so this was
   invisible on the engine most people develop against. Fixed by `Cache-Control: no-store` on every API
   answer — `api/lib/http.ts:noStore` for Express (`3030be6`), mirrored in `convex/gateway.ts:jsonResponse`
   (`3f92a4a`, this wave) so the final backend keeps the same promise, and pinned by tests on 200, 401 and
   404 on both backends.

Removing that header again turns 9 tests red (`§16.3 mutation M3`), so it cannot be dropped quietly.

**`UNVERIFIED — WebKit.** `playwright install webkit` succeeded and `npx playwright test --project=webkit`
was run. It cannot start on this Arch machine: the bundled WebKit build is linked against Ubuntu sonames
this system does not have (`libicudata.so.74`, twelve `libflite*.so.1` libraries, `libjxl.so.0.8`,
`libbacktrace.so.0`, `libxml2.so.2`), and installing them needs `sudo`/`apt`, which is not available here.
That is a blocker proven by the loader's own error list, not an assumption. And even with those libraries,
Playwright's WebKit is not iOS Safari: the storage-eviction and service-worker behaviour that actually breaks
offline-first apps on an iPhone remains **UNVERIFIED** and needs real Apple hardware.

### 16.3 The reads use the indexes, and the proof is that the answer did not move

`convex/lib/db.ts:scanAll` walked every row of a table and filtered it in memory, while `convex/schema.ts`
declares 106 indexes almost nothing asked for — §15.7 item 4 and §15.8 item 3. It is converted now:

- `convex/lib/index_plan.ts` (new) reads the **live schema object** and answers, for a collection plus a
  filter set, either `{kind:'index', index, terms, residual}` or `{kind:'scan', reason}`. Nothing is
  hand-written, so there is no second list of index names to rot and no way for a read to name an index the
  schema does not declare.
- `convex/lib/db.ts:rowsForFilters` runs that plan and returns the rows in the order `scanAll` used to hand
  them back. That order is not cosmetic: `reports_ops.ts:dashboardKpis`, `chambersReport` and `wasteReport`
  build output arrays that follow the row order.
- `listDocuments` and `aggregate.ts:listAll` — every list page and every report read — go through it.

Narrowing a read is only safe if the index cannot drop a row the filter keeps, so two divergences between
the two engines are fenced: a term is pushed only when the field's own validator admits that value's type,
and a **range** is pushed only onto a field that is required and cannot hold `null`, because an index sorts
`null` first while `compareValues` sorts it last. Everything else stays a residual filter that the caller
applies exactly as it did before.

The proof is `src/test/backend/p10/indexed-reads.test.ts` — 91 cases, two independent halves:

1. One `GenericDb` double, seeded with the same rows twice, once honouring the index range (what a
   deployment does) and once ignoring it (what the scan did), run through the **same production read
   function**. It throws on an index name the schema does not declare and on an illegal range grammar, and
   it counts documents read. Rows, order, `next_cursor`, `includeDeleted` and piastres are compared.
2. The **real engine** through `convex-test`, over the gateway's own HTTP surface, with rows created
   through `POST` so the Convex validators are part of the test: the indexed page must equal the scan
   filtered by hand-written predicates, case by case.

`documentsRead`, measured in the same run:

```
expenses:     scan=301  indexed=13
transactions: scan=300  indexed=100
invoices:     scan=153  indexed=2
sensor window:scan=300  indexed=16
greenhouses by code: indexed=60   ← still a scan: no index declares `code`, and `planRead` says so
```

Four mutations, each one reverted after it fired, because a test that cannot fail is not a proof:

| mutation | red cases |
| --- | --- |
| M1 — planner forced to always scan | 43 failed / 36 passed |
| M2 — the scan-order restoration dropped | 3 failed / 76 passed |
| M3 — `cache-control: no-store` removed from the gateway | 9 failed / 70 passed |
| M4 — the null-ordering fence removed from `rangeSafe` | 3 failed / 88 passed |

All four sources were restored byte-identical (`cmp`), and the gate re-measured on the committed tree:
`npm run lint` (which is `tsc --noEmit`) exit 0, `npm test` **91 files / 888 tests passed**,
`npm run convex:test` **7 files / 167 tests passed**, `npx convex dev --once` against the **development**
deployment `tame-lemming-550` → `Convex functions ready! (9.04s)` with no schema or function errors.

## 17. Task #43 finished — the p8 behavioral oracle now has a Convex twin — measured 2026-11-05

Every remaining suite in the Express oracle `src/test/backend/p8/` that describes
backend behavior (not Express/Firestore infrastructure) was ported case-for-case
to `src/test/backend/p10/`, driven through the real Convex HTTP router via
`convex-farm-harness`. Port gaps closed this session:

| p10 file (new) | cases | source |
| --- | --- | --- |
| approval-limits.test.ts | 8 | p8 approval-limits |
| approval-limits-write.test.ts | 9 | p8 approval-limits-write |
| sync-secrets.test.ts | 3 | p8 sync-secrets |
| derived-fields.test.ts | 22 | p8 derived-fields (19 parameterized FIELD_DERIVED probes + 3) |
| cycle-write-surface.test.ts | 17 of 18 | p8 cycle-write-surface |
| inventory-derived.test.ts | 2 of 6 | p8 inventory-derived |
| determinism-gate.test.ts | 3 | p8 determinism-gate (scan retargeted to `convex/`) |
| money-wire-gate.test.ts | 4 | p8 money-wire-gate (scan retargeted to `convex/`) |

Correction to the earlier gap estimate: p8 `void-money-views` has 5 cases and
p10 already held all 5 plus one Convex-specific extra — no delta existed; the
file was left untouched. p8 suites p0–p7/p9 remain intentionally unported: they
exercise Express/Firestore infrastructure (adapters, rules, load harness) that
has no Convex counterpart by design (PLAN-backend §13.27–13.32).

**No new Convex code defects were found in this batch** — `admin_ops`
validation, `finance_ops` ceilings, sync-row sanitization (`data.ts`
`SERVER_ONLY_FIELDS`), derived-field rejection (`lib/fields.ts`) and the
invoice allow-list all matched Express semantics on first contact.

Five cases are documented UNPORTABLE in the file headers — structural Convex
differences, not test debt:

1. cycle-write-surface: "refuses the same patch on an abandoned batch" — Convex
   exposes no writer for cycle status `abandoned` (`POST /api/cycles` forces
   `active`, `PATCH` has no `status` field; `convex/cycles_ops.ts:216`,
   `:77`). The closed-batch CYCLE_CLOSED case covers the same guard.
2–5. inventory-derived cases 1–4 (cancelled purchase dropped from stock, issue
   of vanished stock refused, write-off priced by live deliveries, deleted
   issue leaves no cost) — `inventory_movements` is append-only on Convex
   (`convex/schema.ts:472-492` `appendOnlyFields`; `convex/lib/resources.ts`
   sets `create/update/remove: null`), so a deleted movement cannot exist and
   the deletion guards are enforced by the schema instead of the runtime. The
   reachable stock-behavior cases (live delivery + write-off pricing, safety
   alert) ported 1:1.

Mechanism adaptations (documented in-file, assertions unchanged): fixtures
created over the HTTP API (no repo back door), `.001Z` instants
(`lib/validate.ts` rejects `.000Z`), determinism clock allow-list retargeted to
Convex's actual `Date.now()` usage per file, keyset walk moved to
`/inventory-items` cursor pagination (Convex `/users` returns `next_cursor:
null`).

Gates on the committed tree: `npm run lint` exit 0, `npm test` **119 files /
1143 tests passed**, `npm run convex:test` **34 files / 418 tests passed**.

Production redeploy of 2026-11-05 (after the #43 commit): `npx convex deploy`
pinned to the existing production deployment `dynamic-rabbit-776`
(`CONVEX_DEPLOYMENT=prod:dynamic-rabbit-776`, dry-run verified first — only
change was the added `devices.by_key_hash` index plus a Node version bump, no
index deletions). After the deploy, a read-only sweep of the live sync surface
was run: login over the real HTTPS endpoint, then every collection walked
cursor-page by cursor-page — 30 syncable collections answered 200 with
**zero `pin_hash` / `key_hash` values in any served row**, and the four
never-synced collections (`auth_attempts`, `idempotency_keys`, `meta`,
`sessions` — the last one deliberately absent from `SYNC_PERMISSIONS`) each
answered `SYNC_NOT_SUPPORTED`. 34/34 green, 0 failures. The sweep's session
was logged out afterwards (HTTP 204). Sweep script kept out of the repo
(read-only, holds no secrets): /tmp/opencode/prod-sweep.mts.

## 18. Final closure of tasks #37, #44, #45 — measured in this session, 2026-11-05

Scope of this section: the three open items, the backup/restore round-trip, the
code-backup push, and the remaining human-only steps. Anything not observed is
marked UNVERIFIED or NOT DONE with the reason.

### 18.1 Task #37 — `firestore.rules` and `firestore.indexes.json`: KEPT, with the reason written down

Decision: **keep both files.** They are not retired and not modified (the JSON
is generated and consumed by `scripts/verify-indexes-runtime.ts`,
`scripts/indexes-expected.generated.ts` and the Express-path p9 index-coverage
verdict; hand-editing it would invalidate it).

Why they cannot be dropped "because the Convex suite covers it":

- The Convex p10 suite covers the backend *behaviour* — auth, permissions,
  money/piastres, idempotency, invariants — and it covers it well (§17).
- Firestore rules and composite indexes are artifacts of the **Express +
  Firestore rollback path** (`api/`), which is still in the repo and is still
  the documented rollback. PLAN-backend §13.30 and §17: the Express path stays
  until the Convex port matches it case for case; the rules/index/load-harness
  suites (p0–p7, p9) are intentionally **not** ported — there is no Convex
  counterpart to port them to.
- A Firestore deny-all rule and a composite-index list are not observable from
  any Convex test, so "covered by the Convex suite" is false for these files.
  Retiring them would delete the rollback's access-control source of truth and
  its index inventory, not reduce risk.

What the Convex side *does* cover, for completeness: auth/permission behaviour
and money cases ported case-for-case (§17), the deployed `convex/schema.ts`
indexes (deployed by `npx convex deploy`), and
`src/test/backend/p10/indexed-reads.test.ts` proving the index planner answers
exactly what the scan answered (§16.3).

They can be retired only when the owner decides to delete the Express path
entirely; that is a separate decision and it is not taken here.

### 18.2 Task #44 — `ai-diagnose.test.tsx` deterministic: DONE, with evidence

The suite drives a 501 `AI_NOT_CONFIGURED` response through a mocked `fetch`
and renders the diagnosis panel; the flake was its own clock race, fixed in
`37ee1db`. This session, on the committed tree:

```
npx vitest run src/test/ui/ai-diagnose.test.tsx   ×5 consecutive runs
  Test Files  1 passed (1)   Tests  9 passed (9)     Duration ~3.2–4.0s
One further run under full CPU load (12 × `yes > /dev/null`, nproc = 12):
  Test Files  1 passed (1)   Tests  9 passed (9)     Duration 7.98s
```

Five consecutive passes plus one pass under load, as asked. No source change
was needed and no test was weakened or skipped.

### 18.3 Task #45 — production build: verified; hosting: **not deployed — blocked on one human login**

Build (fresh, not incremental), with the site URL the frontend must use in
production:

```
rm -rf dist && VITE_CONVEX_SITE_URL=https://dynamic-rabbit-776.convex.site npm run build
  tsc -b                      → exit 0
  vite build                  → built in 5.29s, 1623 modules, exit 0
```

`dist/` verification against production:

- `dynamic-rabbit-776.convex.site` appears exactly once (in
  `dist/index-F4_Ob6HQ.js`); `tame-lemming-550` appears zero times.
- No secret patterns found in `dist/`; `localhost` occurs 3 times, all inside
  react-router internals, and is inert.
- `index.html` carries `og:url` = `https://mushroom-system-app.vercel.app/`,
  the PRD's named frontend target — intentional, not a leak.
- Production endpoint probe without creating a session (anonymous request only,
  no credential issued): `GET https://dynamic-rabbit-776.convex.site/api/sync/settings`
  → **HTTP 401** `{"error":{"code":"AUTH_REQUIRED","message":"لازم تسجيل الدخول",...}}`.
  This proves the deployment serves the API and enforces auth. No login was
  performed in this step.

Hosting: the PRD names Vercel, and `vercel.json` is already correct (framework
`vite`, `buildCommand` `npm run build`, `outputDirectory` `dist`, SPA rewrites,
immutable caching for `/assets`, no-cache for html). The Vercel CLI is
installed (65.11.0) and reports **Logged out**; there is no `.vercel/` and no
`VERCEL_TOKEN`. The required env var `VITE_CONVEX_SITE_URL` cannot be committed
because `.env*` is gitignored — it must be set on the Vercel project.

Firebase was **not** used as a substitute: the Firebase CLI is authenticated and
three projects exist, but Firebase is the stack the owner moved away from, the
PRD names Vercel, and deploying somewhere else would create a new production
target — out of scope.

**NOT DONE — frontend production deploy.** It needs exactly one human login.
Prepared state and the one step are in the human-actions list (§18.6).

### 18.4 Backup and restore — one real export, one real import round-trip

A real backup path now exists and is tested. New script
`scripts/backup-prod.mjs` (read-only: `npx convex export --prod
--include-file-storage --path backups/prod-<UTC>.zip`), wired as
`npm run backup:prod`, with `backups/` gitignored so an export can never be
committed. Committed as `6bd9653`.

Real run on 2026-11-05: `backups/prod-2026-11-05_09-57-43-483.zip` — 21,405
bytes, 73 zip entries covering all 35 tables (`documents.jsonl` +
`generated_schema.jsonl` each), including `users`, `sessions`, `audit_log` and
`_storage`. The archive is valid; it is **not** tracked by git.

Restore path, exercised for real **on the development deployment only** (the
production restore was deliberately not run — it would overwrite live data):

```
npx convex export --path /tmp/opencode/dev-snapshot.zip --include-file-storage
npx convex import --replace-all /tmp/opencode/dev-snapshot.zip -y
  → "Added 150 documents"
npx convex data users --format jsonLines | wc -l   → 4   (dev data intact)
```

So export → import is proven end to end. Production was never written to in
this test. For production, the documented command is
`npm run backup:prod` before any change, and restore via `npx convex import
--prod --replace-all <zip> -y` — **destructive**, it wipes the deployment and
replaces it with the archive; `--replace` replaces only the imported tables.
Both are documented in `HANDOVER-ar.md` with the warnings.

### 18.5 Code backup — repository pushed to its private remote, after a clean secret scan

- Repository visibility: **PRIVATE** (`gh repo view` → `isPrivate: true`).
- Pushed this session: `git push -u origin migrate-to-convex` — succeeds; the
  branch published 49 commits. All referenced prior work is now on the remote.
- Secret scan of everything that would be pushed (all 49 commits in the push,
  plus a whole-history pass, 57 commits) found **zero** matches for
  `ghp_…`/`gho_…`/`github_pat_…`, `sk-…`, private-key blocks, `xox[baprs]-…`,
  `AIza…`, `SESSION_SECRET=…` (8+ chars), `FIREBASE_PRIVATE_KEY=`,
  `PIN_HASH_USER_N=`, `DEVICE_KEY_PEPPER=`, `VERCEL_TOKEN=`,
  `TESTSPRITE_API_KEY=`, `STORE_WRITE_TOKEN=`. `HEAD` itself is clean too.
- `.env.local` and `backups/` are gitignored (`git check-ignore` confirms both);
  `dist/` is untracked.
- One local-only branch `backup/remote-old-61f109c` contains a commit (`61f109c`)
  whose `.env` holds six `VITE_FIREBASE_*` values. Those are the public-by-design
  Firebase client config, the commit was never on any remote, and it is **not an
  ancestor** of `migrate-to-convex`, so it is not part of the pushed history. It
  was left untouched rather than rewritten.
- `enchanted-dotterel-416` (the stray **empty** production deployment) cannot be
  deleted from this machine: `npx convex deployment --help` lists only
  `create | select | token | usage | usage-limits` — no delete. Deletion is a
  dashboard action and is on the human-actions list. It holds no data and no
  farm records; leaving it costs nothing.

### 18.6 UNVERIFIED / NOT DONE / human-only

UNVERIFIED:

- **Real iOS Safari** — Playwright's bundled WebKit cannot start on this Linux
  host (missing `libicudata.so.74`, `libflite*.so.1`, …), and Playwright WebKit
  is not iOS Safari in any case. Storage eviction and service-worker behaviour
  on a real iPhone need real Apple hardware.
- **The deployed Vercel frontend** — §18 marked this never-deployed; that is superseded by §19 (logged in and deployed on 2026-11-06; the production alias is `https://mushroom-system-app-phi.vercel.app` because the bare name is taken — see §19.2).
  is the configured target but is not serving this build.
- **Restore against production** — the import round-trip was proven on dev only;
  prod restore is documented but never executed.
- **Real farm data migration** — production still holds the 14 demo seed
  documents (see `HANDOVER-ar.md`); nothing real has been entered.
- **`enchanted-dotterel-416` deletion** — dashboard-only.
- **AI diagnose** — returns 501 `AI_NOT_CONFIGURED` by design; no model is wired.
- **Post-deploy sweep cadence** — the 2026-11-05 sweep was a one-off; there is no
  scheduled/continuous check.

NOT DONE (with reason):

- ~~Frontend deploy — blocked on `vercel login`~~ superseded by §19: login was
  completed by the owner on 2026-11-06, the project `mushroom-system-app` was
  created and deployed, production alias `https://mushroom-system-app-phi.vercel.app`.
- Firebase/Firestore retirement — deliberately not done (§18.1).

**Human actions, in order, and nothing else is required from you:**

1. ~~`npx vercel login` + set `VITE_CONVEX_SITE_URL` + `npx vercel --prod`~~ — done
   (§19). No deploy step is required any more; the only remaining deploy nuance is
   the bare-domain one in §19.2 (owner action if desired).
2. Change the four seeded PINs ([PIN_USER_1_redacted] / [PIN_USER_2_redacted] / [PIN_USER_3_redacted] / [PIN_USER_4_redacted] — they are public in
   this repository) before any real data is entered: log in as each user and use
   Settings → تغيير الرقم السري (or `POST /api/auth/pin` with
   `{current_pin, new_pin}` → 204). Admins cannot change another user's PIN.
   This is still open.
3. Verify **iOS Safari on a real iPhone** — still UNVERIFIED (§18.6).
4. Optionally delete the empty deployment `enchanted-dotterel-416` from the
   Convex dashboard.
5. Optionally: free the bare name `mushroom-system-app.vercel.app` (it serves an
   older, unrelated deployment of this app) and attach it to this project, then
   flip `og:url` / `og:image` / `twitter:image` in `index.html` back to it
   (see §19.2).

---

## 19. The Vercel frontend — deployed, live, verified (2026-11-06)

Added 2026-11-06, after the owner completed `npx vercel login` and asked for the
frontend deployment to be finished autonomously. Everything below was actually run
on 2026-11-06 against the production alias `https://mushroom-system-app-phi.vercel.app`;
files changed by this work are the ones listed in §19.3–§19.7.

### 19.1 Login, link, and production configuration

- `npx vercel whoami` → `techmoamen-3694`, exit 0. The account was already logged
  in (agent did not perform, fabricate, or store any credential).
- `npx vercel ls` before linking listed a single personal project (`m-translation`).
- `npx vercel link --yes --project mushroom-system-app` created
  `techmoamen-3694s-projects/mushroom-system-app` (personal scope; internal orgId
  `team_x5BRoUFuaiFXodkOKQgKEsWI`), project id `prj_DJ8rIs9GE5mUcaF22SKqpP4KCmwm`,
  Node 26.x, Framework `vite` (Build `npm run build`, Output `dist/`), Root
  Directory `.`; the GitHub repo `techmoamen-maker/Mushroom-System` was connected
  by the link step. No teams were involved (there are none on the account).
- Production env var was set by the agent via the CLI, value never printed to any
  log or file: `printf 'https://dynamic-rabbit-776.convex.site' | npx vercel env add
  VITE_CONVEX_SITE_URL production` → `✓ Added` — Environments: `Production`, Type:
  `Config`. Local `.env.local` was extended by the CLI with a `VERCEL_OIDC_TOKEN`
  (short-lived OIDC for the deploy CLI; never printed, never committed — `.env*`
  and `.env.local` are gitignored via `git check-ignore`).
- `.vercel/project.json` (link state) is created locally and is gitignored.
- `npx vercel domains ls` → **0 domains** on the account.

### 19.2 Why the production URL is not the PRD name

`prd.md:2388` targets `https://mushroom-system-app.vercel.app/`. That name is
**already taken** on the `vercel.app` namespace by an older, unrelated deployment
of this same application (HTML shell `bg-slate-50`, no `<link rel="manifest">`;
the PRD-era `og:url` claims the name). This account owns **zero** custom domains,
so the bare name cannot be claimed or assigned here, and the Hobby free alias for
this project resolved as `https://mushroom-system-app-phi.vercel.app` — that is the
production URL and is what the verification below used. `prd.md` was intentionally
left unchanged (it records the target it was written against); the divergence is
documented here, in `HANDOVER-ar.md` §1, and in the `VERCEL` deploy comment
(`index.html`). The owner may later free/attach the bare name — then `og:url` and
friends must be flipped back and `npx vercel --prod` re-run (§19.7).

### 19.3 Deployment failures — real causes found and fixed

§18 marked the frontend "never deployed"; in practice it took four fix cycles,
each root-caused, not worked around.

1. **Hobby plan: 12 Serverless Functions cap** — Vercel treated every tracked
   `api/**/*.ts` (the Express rollback API, 42 files) as a function. Fix: new
   root `.vercelignore` excluding `api/`, `convex/`, `scripts/`, `data/`,
   `backups/`, test reports, `dist/`, `.env*`. Nothing in the runtime browser
   bundle imports `api/`; only `src/test/*` references it (types + harness).
   Commit `151fb18`.
2. **"The deployment was blocked because Vercel couldn't find a Git account for
   the commit author"** — the repo's 57 commits were authored as
   `Mushroom System Release <release@mushroom-system.local>` (synthetic, unmatchable).
   Fix: repo-local `git config user.name "techmoamen-maker"` /
   `user.email "233749423+techmoamen-maker@users.noreply.github.com"` (id =
   gh-authenticated owner). **No history rewrite.** Commit `151fb18`.
3. **`npm run build` (exit 1) on Vercel: TS2307 `Cannot find module
   '@/api/index' / '@/scripts/seed'`** — from `src/test/slice/harness.tsx` and
   friends; nothing in the runtime graph imports them. Fix: exclude `/src/test/`
   from the upload (tests still typecheck/run locally and in CI). Commit `15c84b2`.
4. **`npm run build` (exit 1) on Vercel: ~30 errors `Cannot find module
   '@/src/lib/data/...'`** — the UNANCHORED pattern `data/` in `.vercelignore`
   also matched `src/lib/data/`. Fix: every pattern in `.vercelignore` is now
   anchored to the repo root (`/data/`, `/api/`, …), plus `/.opencode/`,
   `/tsconfig.tsbuildinfo`, `/*.tsbuildinfo`, leftover `/firebase.json`,
   `/firestore.rules`, `/firestore.indexes.json`. Commit `5712962`.
- Sanity check before each attempt: the exact upload set of `5712962` extracted
  to `/tmp/opencode/vercel-sim`, `node_modules` symlinked, `npm run build` →
  green (7.08 s).
- **First successful production deploy:** `dpl_77mMEemRPtBP5nbgZWSunnzkQEFp` →
  `https://mushroom-system-app-phi.vercel.app` (asset `index-CVq7adP4.js` matched
  the local sim build).
- og:url/og:image/twitter:image in `index.html` still pointed at the taken bare
  domain → pointed them at the `-phi` alias; local rebuild green. Commit `27a9856`
  (also carries the remaining ignore entries `.opencode/`, `*.tsbuildinfo`,
  Firebase leftovers) + redeployed production: `dpl_As8XhJP8FxngHVmf2ZvKEcCH3uz3`
  → `READY`, same alias (2026-11-06).

### 19.4 Live verification — evidence (all run 2026-11-06, anonymous)

- `curl -I https://mushroom-system-app-phi.vercel.app/` → HTTP **200**
  `content-type: text/html`, `cache-control: no-cache, must-revalidate`,
  `etag 92a87ed31dc05a6d6adf065ae62ffe49`, `content-length 3327`,
  `x-vercel-cache: HIT`, `server: Vercel` (a cache-busting `?x=` also → 200).
- Unknown path → **200** (SPA fallback, `vercel.json` rewrites).
- `/manifest.webmanifest` → **200** `application/manifest+json` — Arabic RTL
  (`نظام مزارع الفطر`), `start_url /`, `display standalone`.
- `/sw.js` → **200** — `mushroom-shell-v2`; caches only the same-origin app shell;
  never caches API answers (see `src/sw.ts`).
- `/fonts/Cairo-Variable.ttf` → **200** `font/ttf` 599,548 B.
  `/assets/index-CVq7adP4.js` → **200** `application/javascript` 463,458 B.
  `/assets/index-CKTE8joh.css` → **200** `text/css` 27,450 B.
  `/logo.png` 1,504,125 B → **200**. `/logo.svg` → **200**. `/og-image.png` → **200**.
  `/favicon.ico`, `/apple-touch-icon.png` → **200**.
- Served bundle contains `dynamic-rabbit-776.convex.site` (1 occurrence — the
  build-time env) and **zero** references to `tame-lemming-550`.
- CORS preflight from our origin: `OPTIONS /api/cycles` with
  `Origin: https://mushroom-system-app-phi.vercel.app` → **204**,
  `access-control-allow-origin: *`, `allow-methods: GET, POST, PATCH, DELETE,
  OPTIONS`, `allow-headers: accept, content-type, authorization, idempotency-key,
  if-match, x-correlation-id`, `max-age: 86400`, `expose-headers: idempotent-
  replay, x-correlation-id, retry-after`. The API sets no cookies and the SPA
  stores nothing; the browser↔backend contract is Bearer-token-in-memory only.
- Unauthenticated `GET /api/cycles` (with our Origin) → **401**
  `{"error":{"code":"AUTH_REQUIRED","message":"لازم تسجيل الدخول",
  "retryable":false,"correlation_id":"…"}}` with `cache-control: no-store` and
  `x-correlation-id`.
- Login/logout smoke test (demo owner `1`, seeded PINs already public in the
  repo): `POST /api/auth/login {user_id:"1", pin:"[PIN_USER_1_redacted]"}` → **200**
  (`الإدارة العامة (مؤمن)`, role `owner`, expires_at `2026-11-06T23:31:29.881Z`);
  authenticated `GET /api/cycles` → **200** (`data`: 1 row); `POST
  /api/auth/logout` → **204**; the **same token after logout** → **401**
  (session revoked server-side). No farm data was changed (one login/logout;
  `GET` read). Probe files were deleted afterwards.
- NOT run: opening the app in a real browser and completing the click-through
  (login → dashboard → each screen) on the live URL; real iOS Safari (§18.6).

### 19.5 The four failed deployments never shipped anything

Deploys 1–4 either blocked pre-build or produced zero traffic; reason chains are
above. Nothing about them touched production data or Convex.

### 19.6 Secret scan (pre-push) — result

- Unpushed range `origin/migrate-to-convex..HEAD` scanned for GitHub tokens
  (`ghp_…`, `gho_…`, `github_pat_…`), private-key blocks, Slack/Google keys,
  `SESSION_SECRET=`, `PIN_HASH_USER_*=`, `VERCEL_TOKEN=`, `CONVEX_DEPLOY_KEY=`,
  `FIREBASE_PRIVATE_KEY=`, `DEVICE_KEY_PEPPER=`, `STORE_WRITE_TOKEN=`,
  `TESTSPRITE_API_KEY=`, and JWTs — **zero matches** (file-level hits in
  `.env.example` are empty placeholders; the `AIza…` hit is this report's own
  list of patterns).
- Tracked tree scan — same pattern set — **zero secrets** (only documented empty
  placeholders in `.env.example` and this report's own pattern list matched).
- `.env.local` is gitignored (`.gitignore:28` matches `.env*`) and `.vercel/` is
  gitignored (`.gitignore:27`); neither is in the pushed diff.
- New files in the diff (`.vercelignore`, `.gitignore`, `index.html`) contain no
  env-like or secret-like values.

### 19.7 Aftercare — if anything changes

- If the bare `mushroom-system-app.vercel.app` is ever freed and attached to this
  project: flip `og:url`, `og:image`, `twitter:image` in `index.html` back to
  `https://mushroom-system-app.vercel.app/` and re-run `npx vercel --prod`.
- After ANY Vercel deploy of this repo: re-run the §19.4 probes
  (`curl -I /`, asset 200s, unauthenticated API 401, login/logout) — they are
  cheap and they catch cache/`sw.js` drift.
- iOS Safari on real hardware remains UNVERIFIED (§18.6).
- Post-deploy sweep cadence remains one-off (§18.6).
