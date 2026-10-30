## Mushroom System — Test Plan

### 0. Repo state (verified)

Prompt 5/8 · Testing · Plan mode · read-only: this document is the only artifact — no test file, no
config edit, no install. Everything below was verified on disk 2026-10-29.

> **Read §0.2 first.** The numbers in this section are the state on 2026-10-29 and the defect rows
> below it are predictions. The P0/P1 wave that followed fixed most of them and falsified the
> arithmetic of the flagship ones; §0.2 is the measured diff.

`npm test` → **Test Files 44 passed (44) · Tests 438 passed (438)** · `npm run lint` (`tsc --noEmit`) →
0 · `npm run build` → exit 0 · `npm run verify-rules` → exit 0. Executed split: **102 `api-node` +
336 `client-jsdom`**.

#### 0.1 Premise corrections

This plan was written against the repo, not against the prompt's §2 "verified repo state", which is
materially stale. It assumes **zero tests, no setup file, an open `firestore.rules`, and
`shared-data.json` as the fixture truth**. None of that is true today, and it changes the centre of
gravity: the remaining risk is almost entirely in **untested semantics of money and authorization**,
not in missing layers. Sections 2, 4, 5, 6 and 8 below therefore replace three of the prompt's five
build phases with **audits** and spend the new work on oracles that currently have no guard.

Corrections to the prompt's §2, all re-checked on disk:

| # | Prompt §2 claim | Verified fact |
|---|---|---|
| 1 | "Zero tests exist; `src/` may still be absent" | **FALSE.** 44 files / 131 describes / 438 executed tests, all green. |
| 2 | "`setupFiles: ['./src/test/setup.ts']` … if missing the suite fails to boot" | **EXISTS** (71 bytes: `@testing-library/jest-dom/vitest` + `fake-indexeddb/auto`). T0 blocker retired. |
| 3 | "`jsdom`, `css: false`" | `vitest.config.ts` has 2 projects (`api-node` node / `client-jsdom` jsdom, `globals: true`); **no `css` key in either** and no `pool`/`coverage`/`reporter`/`testTimeout`/`retry`/`bail` config. Never assert computed styles — unchanged. |
| 4 | Installed versions | Vitest declared `^4.1.10`, **installed 4.1.12**; RTL 16.3.3, jest-dom 7.0.1, user-event 14.6.8, jsdom 30.1.3, fake-indexeddb 6.2.6, Dexie 4.4.7, react-router 7.18.4, Tailwind 4.3.3. |
| 5 | "No Playwright/Cypress, no `.github/`" | **CONFIRMED**, and stronger: no workflow YAML of any kind, no `playwright.config.*`, no `cypress.config.*`, and **`@vitest/coverage-v8` is absent** → no coverage percentage is measurable, so none is claimed anywhere in this plan. |
| 6 | "`firestore.rules` is open (`allow read, write: if true`)" | **FALSE — deny-all**: 35 named `allow read, write: if false;` clauses + catch-all deny (`firestore.rules:17-88`). The `if true` text survives only as a description of the *legacy* app at `prd.md:1096`. No `firebase-tools`, no Java, `.firebaserc = {"projects":{}}`, `firebase.json` has **no `emulators` block**. |
| 7 | "`shared-data.json` (4 users; cycle `id 4` …) is the fixture truth" | **FILE IS NOT IN THIS REPO** (it lives in the sibling legacy repo, with roles `Admin/Supervisor/Operator` that are not in the current 5-role enum). Truth sources here: **`scripts/seed.ts`** (12 docs, pinned by `p1/seed.test.ts`) and **`src/test/ui/farm.tsx`** (≈40 typed builders). `scripts/import-legacy.ts:296` still defaults to the missing filename. |
| 8 | "`tsconfig.json` has no `include`/`exclude`" | No `include`; **`exclude: ["node_modules","dist","coverage"]`**. `strict` + `noUncheckedIndexedAccess`. `npm run lint` is typecheck-only — **there is no ESLint anywhere.** |
| 9 | "`.env.example` defines `TESTSPRITE_API_KEY`, `VERCEL_*`" | **FALSE.** Only `PORT, LOG_LEVEL, NODE_ENV, SESSION_SECRET, FIREBASE_*, PIN_HASH_USER_1..4, DEVICE_KEY_PEPPER`. |
| 10 | No git repo | **CONFIRMED** — not a git repository. Nothing can be pushed; no CI runner can attach. |

Structural facts the matrix depends on:

- The legacy blob is **retired at the edge**: `POST /api/store` → `410 LEGACY_STORE_RETIRED`
  (`api/index.ts:53-55`), and no `src/` code references it. Pagination is keyset-only with
  `DEFAULT_LIMIT 50 / MAX_LIMIT 200`, and `offset` is rejected `INVALID_CURSOR`
  (`api/lib/pagination.ts:5-6,29,44-47`). Money is integer piastres through `divRound`
  (`api/lib/div-round.ts:1-13`, half-up **away from zero**). `localStorage` is banned repo-wide by a
  passing gate (`p7/grep-gate.test.ts:40`).
- **Ownership split constrains where a test may live.** `src/test/**` is writable by Prompt 6 (§5 of
  that prompt carves out only `src/test/setup.ts`); `api/**`, `src/lib/data/**`, `src/lib/money.ts`,
  `src/lib/errors.ts`, `vitest.config.ts` are **not** — defects there are reported, never patched.
  `vitest.config.ts:33-38` routes every `src/**/*.test.ts*` (except `src/test/backend/**`) into
  `client-jsdom`, so a new test that imports a **pure** `api/lib` module runs in jsdom. Precedent for
  that import already exists: `src/test/ui/expense-model.test.ts:3` and
  `sales-model.test.ts:27` import `isIsoUtc` from `@/api/lib/validate`. A test that boots Express
  inside `src/test/backend/**` would need the backend owner's file tier; the plan marks those cases
  `[backend-tier]`.
- Load-bearing defects behind the ranking in §1, each verified by reading the source:

| Finding | Evidence | Consequence for the plan |
|---|---|---|
| Largest-remainder apportionment **overshoots the pool** when half-up rounding leaves a negative `leftover` | `api/lib/money.ts:53-54,67,71` — `order.slice(0, leftover)` with `leftover < 0` returns a non-empty prefix and **adds** piastres | `apportionLargestRemainder(100001,[1,1])` → `[50002,50001]` = 100003, `unallocated: -2`, against `PLAN-backend.md:900` "Σ share = pool". Both existing golden cases use even pools (`p0/money.test.ts:70-82`), so the branch is untested |
| The overhead pool ignores **approval status**, the dashboard KPI does not | `api/routes/reports.ts:240-245` (no `status` filter) vs `:325` (`status == 'approved'`) | two different expense totals for one farm → INV-9 |
| A **voided invoice still counts as revenue** | `api/routes/sales.ts:373-378` sets `status:'void'` and never touches the `transactions` rows; `api/lib/aggregate.ts:88-95` sums transactions filtered by `cycle_id` only | the owner's P&L and `cost_per_kg` survive a deliberate void |
| `gradeCostPerKgPiastres` has **zero assertions** anywhere in the repo | only the definition `api/lib/cost-engine.ts:54` and one call site `reports.ts:168` | field labelled "piastres per kg" returns attributed-piastres ÷ 1000 |
| `MAX_ATTEMPTS` appears exactly once in the repo — its own definition | `src/lib/data/outbox.ts:126` | a permanently failing write stays `pending` forever; INV-4's death path is unreachable and unguarded |
| `RATE_LIMITED` / 429 appears in **no test** | grep over `src/test` | the spec'd throttle (`PLAN-backend.md:513`) is unasserted; only `/auth/users` and `/auth/login` are limited at all |
| `api/routes/inventory.ts:70` is the only non-sync read passing `includeDeleted: true` | 22 call sites compared | soft-deleted movements still feed `qty_on_hand` and `weightedUnitCost` |
| `scripts/seed.ts:193-199` ships **five** approval limits; `p1/seed.test.ts:56-60` asserts three with `toMatchObject` | `toMatchObject` cannot notice a removed key | a dropped `storekeeper`/`accountant` key silently deletes that role's spend cap (`finance.ts:45,54`: `amount > undefined` is `false`) |

**Decisions taken before writing this plan.** Tests that pin a defect in a file the testing phase may
not edit (`api/**`, `src/lib/data/**`, `src/lib/money.ts`, `src/lib/errors.ts`) are written against the
**PRD/plan value**, go **red and stay red**, and are reported as a blocked gate with file + defect +
test named. `.skip`/`.todo`/retry-to-green remain banned (§9). Prompt 6/8 executes the build; nothing
in this document was written as code.

#### 0.2 Superseded on 2026-10-30 — re-verified after the P0/P1 fix wave

Sections 0.1, 1, 3 and 4 above were written on 2026-10-29 against the pre-wave `HEAD`.
`REVIEW-REPORT.md` (NO-SHIP: 7 P0, 10 P1, 15-step fix list) has since been executed. Everything below
was re-checked on disk today; the original text is left in place because *what was predicted* is the
record, and this table is the diff against it.

Gate today: `npm test` → **Test Files 3 failed | 73 passed (76) · Tests 10 failed | 631 passed (641)**
(split: `api-node` 40 files / 282 tests with all 10 failures, `client-jsdom` 36 files / 359 tests) ·
`npm run lint` → exit 0 · `npm run verify-rules` → 34 deny-all collections STATIC OK, 33 composite
indexes, **emulator still UNVERIFIED**. Duration 72.68 s. The 10 failures are the approved expected
reds; the gate is **BLOCKED by design**, not broken.

| Where | Claim made 2026-10-29 | Status now | Evidence on disk |
|---|---|---|---|
| §0.1 row 10 | "not a git repository … no CI runner can attach" | **SUPERSEDED** — it **is** a repo: branch `main`, 5 commits (`5230ad3` … `83f309c`) | `git log`; the §9 CI deferral must be reopened, and pushing stays a separate explicit decision |
| §0 defect table, apportionment row | `apportionLargestRemainder(100001,[1,1])` → `[50002,50001]` = 100003, `unallocated −2` | **FIXED — and the prediction was wrong twice.** The real answer for that pool is `[50001, 50000]`, Σ = pool, `unallocated 0`; §3's "expected" column (`50001/50001`-then-trim) was also wrong | `api/lib/money.ts:52-73` — `floorDivide` base + `order.slice(0, Math.max(0, leftover))`; pinned by `p8/allocation-conservation.test.ts` |
| §3 "Cost/kg per grade" row | code gives A 600 / B 400; `/report/pl` 716 vs `/report/performance` 580; **+168256 piastres of phantom cost** | **FIXED — and the route contradiction never existed.** Under pro-rata attribution every grade's rate equals the overall rate (800/800 on that fixture); both endpoints already agreed at 580 on the `p6` fixture | `api/lib/cost-engine.ts:51-65`; `p8/grade-cost-per-kg.test.ts` asserts both surfaces |
| §1 R1, §3 O-1/O-3/O-4 | three money semantics "no test touches" | **CLOSED** — all three are now pinned and were shown to die on revert | `p8/{allocation-conservation,overhead-approval-status,voided-invoice-revenue}.test.ts` |
| §1 R4≡R10, §4 INV-4 | `MAX_ATTEMPTS` dead, `OutboxFailed.tsx` untested, retry drops the key | **FIXED** | `src/lib/data/outbox.ts:206`, `src/hooks/runtime.ts:231`, `src/screens/OutboxFailed.tsx` covered by `client/outbox-death.test.ts` + `ui/outbox-failed.test.tsx` |
| §4 INV-6, §3 O-6 | "money cap 10^10 and weight cap 100000 kg/row are **not implemented**" | **PARTLY FIXED** — every `ResourceConfig` field now carries `MONEY_CAP_PIASTRES`/`WEIGHT_CAP_G` and the source gate passes, but the gate's reach is the rule's reach: the **hand-declared** surfaces are still uncapped | `api/lib/resources.ts:72-73,92,181,201,225,252-255,289,366,414-415,472,525,553,602,623,650,674,701` vs the still-open `api/routes/cycles.ts:35-41` and the `z.number().int()` schemas in `api/routes/{inventory,sales}.ts` — 7 red tests in `p8/magnitudes-outside-the-gate.test.ts`, two of which are **live 500s**, not just missing ceilings |
| §1 R12, §4 INV-8 | approval limits vanish | **PARTLY** — the read is safe now; the write is still unvalidated | `api/routes/finance.ts:49` denies on missing/non-numeric; `api/routes/admin.ts:189-215` still accepts any object at `PATCH /settings/approval_limits`, so `"1000"` stores and denies a legitimate approval |
| §1 R15 | device and alert lists read one 200-row page | **FIXED** | `api/lib/device-auth.ts:51-68` (keyed lookup), `api/routes/inventory.ts:319` (`listAll`) |
| §1 R8 | `manual_override_present` never emitted | **FIXED** | `api/routes/telemetry.ts:543` + the client union `src/hooks/api.ts:67` |
| §4 INV-9 | three duplications with no guard | (i) per-grade cost and (ii) the two overhead pools are **CLOSED**; (iii) the two *profit* definitions remains a product decision | `p8/{grade-cost-per-kg,overhead-approval-status}.test.ts` |
| §1 R11 | "Firestore adapter has zero tests" | **PARTLY CLOSED** — the adapter now has its own tests against a fake, but **no route test runs on it**; every p8 route test uses `MemoryRepo` | `p8/{firestore-adapter,fake-firestore,concurrent-writes}.test.ts`; the transaction-ordering claim (P0-1) is proven at the adapter tier only |
| §1 R13, R18 | mock-vs-route drift, two farms uncrossed | **PARTLY CLOSED** — the p8 tier boots real Express over `scripts/seed.ts`; `src/test/ui/farm.tsx` and the seed are still never compared | `p8/farm-harness.ts:74-76` (the fixture is `runSeed`, not a second hand-written farm) |

**Defects found while verifying, which this plan did not predict** (all red, all owned): expense
`status` is neither required nor guarded against a client downgrade (P0-6 residue),
`PATCH /expenses/:id {status:'draft'}` reopens a decided row for re-pricing, `POST /api/expenses`
without a `status` stores an expense no cost pool can see, and a lost idempotency-key release poisons
the key for its owner for the full 24 h TTL. See `p8/expense-self-approval.test.ts`,
`p8/idempotency-key-state.test.ts`.


---

### 1. Risk ranking (R1–R10)

Ranked on **residual** risk — what still gets through after the 438 passing tests below.

Ranking criterion: *P(this reaches a shipped build while the suite stays green)* — not intrinsic
severity. The prompt's IDs are kept so its §3 can be cross-referenced; R11–R18 are risks its
zero-test premise could not see.

| Rank | ID | Residual failure | Why it is still open |
|---|---|---|---|
| 1 | **R1** | Wrong money: pool conservation overshoot (O-1), void still revenue (O-4), overhead pool status-blind (O-3) | money *arithmetic* is heavily pinned (`p0/money.test.ts`, `p6/*`); the residue is three **semantics** no test touches |
| 2 | **R11** | The **Firestore adapter has zero tests** — all 102 `api-node` tests run on `MemoryRepo` (`api/lib/repo/index.ts:6-8`), whose deletion/cursor/clock semantics differ | a new green test cannot prove production behaviour [T0 audit: confirm each divergence before writing, do not inherit this row] |
| 3 | **R12** | An approval limit silently vanishes when `settings/approval_limits` lacks a role key | `finance.ts:45,54` + `admin.ts:189-224` never validates the doc **shape**; `api/routes/finance.ts` has no real-Express test |
| 4 | **R13** | Mock-vs-route drift: `admin.ts`, `finance.ts`, `sales.ts`, `/production/bulk`, cycles phase/close/amend are covered only by hand-written mocks in `farm.tsx` | those routes can 500 and the suite stays green |
| 5 | **R4 ≡ R10** | Silent write failure: `MAX_ATTEMPTS` is dead, so a permanent failure never surfaces, and `OutboxFailed.tsx` (the only failure UI) has **zero tests** | the legacy's actual root cause #2, still unguarded |
| 6 | **R14** | Duplicated money: idempotency key is read before / stored after the create tx (`api/lib/idempotency.ts:48-90`) and `MemoryRepo.transaction` has no isolation | the only replay test is sequential (`p3/core-api.test.ts:298-307`) |
| 7 | **R5** | Allocation: the **arithmetic is pinned**, the *definition* is contested — two "overhead" pools, `labour_basis`/`overhead_basis`/`depreciation_basis` stored and never read by any calculator | `46154/46154/7692` already asserted; residual is spec, not number |
| 8 | **R6** | Grade/weight mix-up: per-grade `cost_per_kg_piastres` untested **and** dimensionally wrong while the same field name is correct elsewhere | O-2: one cycle, two numbers (716 vs 580) |
| 9 | **R15** | Derived-state divergence: `inventory.ts:70` counts soft-deleted movements; alert/device lists read one 200-row page; `sales.ts:428,498` mint `Date.now()` ids | wrong stock counts and lost rows are user-visible and invisible to tests [T0 audit] |
| 10 | **R3** | Lock bypass / client-asserted role — **best-guarded area in the repo** (`p2/auth.test.ts` 11 `it`: forged re-signed token, tampered sig, expiry, revocation, 5-attempt lockout incl. correct-PIN-still-423, body role ignored) | residual is only: no test that a *new* route cannot be public (`gate.ts:58-65` defaults to public for unknown prefixes), and 429 unreachable-in-test |
| 11 | **R16** | Permission-matrix drift: `ROLE_PERMISSIONS` (`api/lib/permissions.ts:109-115`) is asserted by **nothing**; `src/test/ui/render.tsx:64-68` hand-copies it and already carries a wrong line reference and wrong prose | correct today, one copy-paste from wrong, and the drift is visible in the comments |
| 12 | **R17** | Money-on-the-wire contract: `sendData` ships JSON **numbers** while `PLAN-backend.md:890` mandates a decimal string, and the float-money gate (`rtl-gate.test.ts:42-44`) walks only `src`, excluding `api/**` | `isMoneyString`/`toMoneyString` (`api/lib/money.ts:3-9`) are dead outside their own unit test. Integers are exact → low numeric risk, so it ranks below behaviour |
| 13 | **R2** | Blob write / stored aggregate return | **lowest behavioural risk today**: exact sums + flat write cost asserted (`p7/load-100k.test.ts`), `/api/store` → 410, derived fields refused `409 FIELD_DERIVED`, and read paths assert `writes === 0` (`p6/reports.test.ts:221-236` Proxy counter). The prompt ranks this #2 on a zero-test assumption |
| 14 | **R7** | Schedule/phase drift: `/cycles/:id/schedule` has no route test; `steam_out` is unreachable by legal transitions (`cycles.ts:66-74`) | ten lines of date maths, no money |
| 15 | **R8** | Manual override: provenance is stored, bucketed and tested (`p5/telemetry.test.ts`); the spec'd `manual_override_present` **notice** (`PLAN-backend.md:875`) is never emitted | a missing notice, not a misattributed number [T0 audit] |
| 16 | **R9** | RTL/bidi | 7 repo-wide static gates + 336 jsdom tests. Lowest residual |
| 17 | **R18** | **Two farms, no cross-check**: `scripts/seed.ts` (server truth) and `src/test/ui/farm.tsx` (mock truth) describe different data, and nothing compares them | the substrate of R13. E.g. `farm.tsx`'s `pettyCashRow` balance must be checked against `finance.ts:122-123` rather than assumed |

---

### 2. Test layers & tooling map (D1)

| Layer | Covers | Tool | Status | Decision |
|---|---|---|---|---|
| Pure unit — money, ratios, weights | R1, R5, R6 | `divRound`, `apportionLargestRemainder`, `cost-engine` | **Done, deep** | **Audit only.** New work is O-1/O-2 semantics, not new formulas |
| Server integration — real `createApp` on `listen(0)`, `MemoryRepo`, injected frozen `ctx.now` | R1, R3, R14 | `node:http` + global `fetch` (**no supertest in deps**; precedent `p6/reports.test.ts:239-242`) | health/auth/crud/sync/telemetry/reports/dashboard | **Extend** to `finance.ts`, `sales.ts`, `admin.ts`, cycles phase/close/amend (R13) |
| Adapter contract — both `RepoBackend` implementations | R11 | fake `Firestore` via the injected `db` option | **Absent entirely** | Build once, as `[backend-tier]` or a recorded `[G]` gap. **Do not add the emulator** |
| IndexedDB / Dexie / outbox | R4, R10 | `fake-indexeddb` (`src/test/setup.ts:2`) | Done (`client/offline.test.ts` 9 `it`) | Add O-9 only (dead-letter + key reuse) |
| React component / screen (jsdom + RTL) | R9, R3-UX, five states | RTL 16, user-event, jest-dom | **Saturated** (336 tests) | **Audit only — add nothing** except the vertical slices |
| **Vertical slice** — React + Router + Dexie + real Express, no fetch mocks | R13, R18, R4, INV-5 | jsdom + `createApp(ctx)` + `fake-indexeddb` | **Absent — the one combination nobody has run** | **This is the E2E substitute.** 3 cases, §10 T5 |
| Static source gates | R2, R9, R17 | `readFileSync` scans | 5 grep rules + 7 RTL gates + rules/indexes text scan **with a mutation check that already proves it fails** (`p1/rules-indexes.test.ts`) | Keep; extend the money ban toward `api/**` as a **ratchet** |
| Real browser E2E | — | Playwright / Cypress | **not installed** | **OUT OF SCOPE this round.** Cost of adding: 2 deps + ~300 MB browser download + a CI runner, in a repo with **no git, no CI, and no deploy target for the API** (`vercel.json` is SPA-only). Gap named in §11 |
| Firestore rules emulator | R3 | needs `firebase-tools` + Java | **impossible here** | **UNVERIFIED — do not chase it** (§7, §11) |

**Rules-emulator substitution (the honest argument).** The Admin SDK bypasses security rules, and the
browser bundle contains no Firebase **client** SDK (only `firebase-admin`, server-side) — so a
client-side Firestore read is *structurally impossible* in this app, which is exactly what the rules
would have protected. Enforcement therefore lives in the API, and the API's deny-all posture is already
verified by a text scan that is itself mutation-tested. Three cheap deterministic gates replace the
emulator: (1) the existing per-collection deny-all + catch-all scan; (2) `package.json` must contain no
`firebase` client dependency; (3) `.firebaserc.projects` must stay `{}` so no accidental deploy target
exists. **Residual, unverified:** an actor holding a real Firebase admin/anon key using the REST API
directly. Owner: **backend lead**. Release-blocking per §9.

---

### 3. Oracles (D2)

Rounding rule for every row: `divRound(num, den) = sign × floor((|num| + den/2) / den)` —
**half-up = away from zero**, applied at the single point a derived figure is produced
(`api/lib/div-round.ts:1-13`, `PLAN-backend.md:881-892`). Largest-remainder tie order: remainder DESC,
then **lower index first** (`api/lib/money.ts:58-65`).

`pinned` = a passing test already asserts this literal. `NEW` = no test asserts it. `ABSENT` = no
implementation exists to test — recorded as a gap, never simulated.

| Rule | Formula (source) | Hand-computed expected | Verdict |
|---|---|---|---|
| Cycle rent | `divRound(monthlyRent × operatingDays, 30)` (`cost-engine.ts:31`, divisor is PRD §9.3 verbatim: «(الإيجار الشهري ÷ 30) × أيام تشغيل الدورة») | 125000 × **17 d** → 2125000/30 = 70833.33 → **70833** | pinned (`p0`, `p6`) |
| Rent — partial month | same | 125000 × **1 d** → 4166.67 → **4167** | NEW |
| Rent — 28-day month | same, ÷30 unconditional | 125000 × **28 d** → 116666.67 → **116667** | NEW |
| Rent — 31-day month | same | 125000 × **31 d** → 129166.67 → **129167** — **exceeds the actual 125000 monthly rent by 4167** | NEW + spec note (ambiguity A4: ÷30 is unconditional in PRD §9.3; the over-charge *is* the spec) |
| Rent — half-piastre tie | tie direction at the boundary | 15 × 1 d → 15/30 = exactly 0.5 → **1** ; a credit −15/30 → **−1** (not 0) | NEW (O: INV-7 tie) |
| Operating days | `Math.floor(Δ/86_400_000) + 1` — **inclusive**, open cycle runs to `now` (`cost-engine.ts:115-123`; `+1` is stated in **no** spec) | 2026-10-01 → 2026-10-17 = **17** | pinned (route-level, `p6/reports.test.ts:273`) |
| Annual → monthly rent | `divRound(rent, 12)`, normalised **exactly once** (`cost-engine.ts:19-21`) | 1500000 annual → **125000**; monthly unchanged; `null` stays `null` | pinned |
| BE | `divRound(netWeightG × 10_000, compostDryWeightG)` (`cost-engine.ts:42`) — PRD §14.2 «(وزن المشروم المقطوف الصافي ÷ وزن الكومبوست الجاف) × 100»; numerator is **net**, never gross (R13) | 1234567 / 5000000 → **2469 bp = 24.69 %**; `null`/0 dry → `null` with `be_reason: 'BE_INPUT_MISSING'`, **no wet→dry factor invented** | pinned. ⚠️ `PLAN-backend.md:897` prints `× 1,000,000`, which contradicts its own worked value at `:938`. **§7.5's 2469 is the oracle, not §7.2's formula line** |
| Cost/kg (overall) | `divRound(totalCost × 1000, netWeightG)` (`cost-engine.ts:50`) | 1000000 / 1250000 g → **800 piastres/kg = 8.00 EGP/kg**; `netWeightG ≤ 0` → **returns 0, not null** | pinned (the 0-not-null case is NEW) |
| **Cost/kg per grade** | `divRound(totalCost × gradeNetG, totalNetG × 1000)` (`cost-engine.ts:62`, literal copy of `PLAN-backend.md:919`) | A(750000 g)/B(500000 g) of 1250000 g, cost 1000000 → code gives **A 600, B 400**; truth: A's attributed cost = 600000 pi over 750 kg = **800 pi/kg**, B = 400000 over 500 kg = **800 pi/kg** | **NEW + spec correction.** The function returns *attributed piastres ÷ 1000* under a per-kg label. Because pro-rata attribution makes every grade's true rate equal the overall rate, **a correct implementation returns a constant** — the field is mislabelled or vacuous. Route-level contradiction on the `p6` fixture (pools 70833+400000+200000+28333+16528 = **715694**, grade A = all 1234567 g): `/report/pl` `by_grade[A].cost_per_kg_piastres` = **716** vs `/report/performance` `cost_per_kg_piastres` = **580** for the *same cycle*; reconstructing cost from 716 yields 883950 → **+168256 piastres (1682.58 EGP) of phantom cost** |
| P&L | `Σ pools`, `profit = sales − totalCost` (`cost-engine.ts:94-103`) | sales 2000000; 400000+200000+70833+50000+29167 = **750000**; profit **1250000** | pinned |
| Overhead exact split | `divRound` then largest remainder | pool 100000, weights 6000/6000/1000 → **46154 / 46154 / 7692**, `unallocated 0` | pinned |
| Overhead remainder | same | pool 100000, weights 1/1/1 → **33334 / 33333 / 33333**, never 99999 | pinned |
| **Overhead conservation** | `Σ share == pool`, `0 ≤ unallocated < recipients.length` (`PLAN-backend.md:900`) | pool **100001**, weights `[1,1]` → expected `[50001, 50000]`/`[50001,50001]`-then-trim so **Σ = 100001**; **actual `[50002, 50001]` = 100003, `unallocated −2`**. Generalise: every pool 100000..100010 × `[1,1] [1,1,1] [6000,6000] [1,2,3] [6000,6000,0]` must satisfy `Σ ≤ pool`. Second case: weights `[6000,6000,0]`, pool 100001 → **`[50002, 50002, 0]`, `unallocated −3`** (a zero-weight recipient widens the negative `slice`) | **NEW — flagship red test (O-1)** |
| Overhead zero weight | `totalWeight === 0` → shares 0, `unallocated = pool` (`money.ts:47-49`) | pool 100000, weights `[0,0,0]` → **100000 unallocated**, never divided by zero | pinned |
| Labour — fixed by working days | **spec'd** `monthly × (cycle days ÷ chamber operating days)` + largest remainder across that chamber's cycles (`PLAN-backend.md:907`, and `labour_basis:'chamber_days'` is stored in `group-identity.ts:92`) vs **coded** `divRound(payslip × overlapDays, 30)` (`reports.ts:115` → `cost-engine.ts:130`) | payslip 125000, overlap 17 d → coded **70833**. Spec'd with chamber operating days **20** and two cycles (17 d + 3 d) → **106250** to this cycle | **NEW — divergence oracle**, plus: no test feeds real `payroll_entries` rows through any endpoint (the pool appears only pre-baked in `p6/reports.test.ts`) |
| Labour — harvest per kg | PRD §9.2 «حساب بالـ كجم المقطوف لكل عامل» + §11.3 «لحساب أجره بالإنتاجية فوراً» | none | **ABSENT.** `labour_entries.amount_piastres` is a **client-supplied stored integer** (`resources.ts:612-627`), only summed (`aggregate.ts:117`); `Harvest.tsx:159-162` *displays* `rate × kg` and nothing multiplies. Gap §11 |
| Labour — hourly | `rate × hours` | none | **ABSENT** — `hours_milli` stored, never used in arithmetic. Gap §11 |
| Utilities split | `chamber-month amount × (cycle days ÷ 30)`, "largest remainder" (`PLAN-backend.md:910`) — remainder **not implemented** | reading 50000, overlap 17 d → 850000/30 = 28333.33 → **28333** | pinned at route level (`p6/reports.test.ts:277`); the two-concurrent-cycle remainder case is **NEW** |
| Depreciation | `divRound(divRound(purchase − salvage, life), × days ÷ 30)` — **two** roundings (`cost-engine.ts:143` then `reports.ts:93` which re-types the literal `30` instead of `DAYS_PER_MONTH`) | 350000/0/12 → monthly **29167**; × 17 d ÷ 30 → **16528** | pinned. ⚠️ contradicts §7.1 "no intermediate rounding" (ambiguity A3). Single-stage oracle that separates the two readings: purchase **100001**, life 12, days 17 → stage-wise **4723**, single-stage **4722** → **NEW** |
| Weighted average unit cost | `Σ(qty_milli × unit_cost)` over `purchase`/`opening` then `divRound(value, qty)` (`inventory.ts:96-99`) | — | pinned indirectly; the deleted-movement contamination case (O-15) is **NEW** |
| Petty-cash balance | `opening + transfers in − transfers out + cash receipts − cash expenses(approved)` (`finance.ts:122-123`; PRD §5.2's own parenthetical is sign-inverted — ambiguity A6, plan text wins) | `current_balance_piastres` must be **D**, never stored | pinned at route level; **NEW:** one assertion that no write path can set it (`FIELD_DERIVED`) + a fixture-truth check that `farm.tsx`'s mocked balance is reproducible from its own inputs (R18) |
| Invoice line value | `divRound(signedQty × unit_price, 1000)` (`sales.ts:275`) and the **client twin** `src/lib/money.ts:34` | 1500 × 1250 → **1875** | pinned both sides — and that is the risk: **one rule, two independent BigInt expressions** (INV-9). NEW: a table that drives the same 8 inputs through both and asserts equality |
| Money across the wire | INV-7 «وحدات صغرى صحيحة أو نص عشري — لا `float` ولا `number`» vs `PLAN-frontend.md:32` "PREMISE CORRECTION: integer piastres" | integer piastres, no `parseFloat` | **Coded as JSON numbers.** `PLAN-frontend.md:482` (D-7) records the deviation; the Arabic invariant still reads `لا number`. → R17, §11 |

---

### 4. Invariant tests (D3)

"Would it **actually** fail if violated?" is answered adversarially. `NEW` names the single
highest-value missing test.

| INV (Arabic, `prd.md:910-918`) | Guard today | Fails if violated? | Highest-value missing test |
|---|---|---|---|
| **INV-1** «مفيش endpoint بياخد أو بيرجّع الداتا كلها» | `pagination.ts:5-6`; body cap `http.ts:40-61`; `p3/core-api.test.ts` asserts `limit=201` → 400 and `?offset` → `INVALID_CURSOR` | **Partly.** Fails for `limit`; it does **not** fail for the *reverse* violation — server-side unbounded scans (`aggregate.ts:18-35`, `reports.ts:247`, `sync.ts:93`, `telemetry.ts:507`, `inventory.ts:313`) [T0 audit] | `[backend-tier]` gate: every `list(`/`listAll(` in `api/**` either paginates a **client** request or appears in a frozen allow-list of bounded server-side scans + one 201-row alert case |
| **INV-2** «الأرقام المجمّعة ما تتحفظش» | `p7/load-100k.test.ts` (exact sums, flat write cost); `/api/store` → 410; `writes === 0` Proxy (`p6/reports.test.ts:221-236`) | **Yes on the memory adapter; unproven in production** (R11) | O-13 below |
| **INV-3** «كل حقل: مخزَّن (S) أم مشتقّ (D)» | `schema/index.ts:50-67` + `guards.ts:38-48` + one probed collection in `p3` | **Yes — for one collection.** `rejectDerivedFields` is called from `crud.ts:198` **only**; `sales.ts:316` uses a different allow-list; cycles/inventory/telemetry never consult `DERIVED_FIELDS` | **O-13 (NEW):** for each of the 12 `DERIVED_FIELDS` collections, `POST`/`PATCH` its derived key **through the endpoint that owns that collection** → expect `409 FIELD_DERIVED`. Unpinned today: `invoices.total_piastres`, `inventory_items.qty_on_hand`, `petty_cash.current_balance_piastres`, `customers.outstanding_piastres` — i.e. the stored-aggregate return is exactly one uncovered handler away |
| **INV-4** «مفيش خطأ متبلّع» (error + rollback + retry + log) | `client/offline.test.ts` 9 `it` (rollback, backoff, exactly-once, conflict, ordering) | **No.** `MAX_ATTEMPTS` is dead → permanent failure stays `pending`; `Runtime` has no direct test; `OutboxFailed.tsx` has none | **O-9 (NEW), the most important test in this plan:** 10 consecutive retryable 500s must end `state 'failed'`, `attempts 10`, and the 11th flush must issue **zero** requests; plus `retryFailed` must **reuse the stored idempotency key** (assert the captured header) |
| **INV-5** «مفيش `localStorage` للداتا التجارية» | `grep-gate.test.ts:40` token ban across `api`,`src`,`scripts` | **Yes for presence** — but it is a token scan; `window.localStorage`, an aliased import, or `sessionStorage` slip past | a vertical slice: full journey → reload → **lands on `/lock`**, queue still in Dexie. No mock can substitute for this |
| **INV-6** «حدود صريحة» | pagination + `validate.ts` + `p3` 413 test | **No for magnitudes.** `crud.ts:38` defaults `max` to `Number.MAX_SAFE_INTEGER`; `PLAN-backend.md:1012`'s money cap 10^10 piastres and weight cap 100000 kg/row are **not implemented**; the client caps harvest at 2000 kg (`harvestRules.ts:23`) instead | **O-6 (NEW):** `POST /api/expenses {amount_piastres: 9007199254740991}` → expect **400 VALIDATION_FAILED**; actual 201, after which `costPerKgPiastres` overflows 2^53 and `div-round.ts:7-9` throws a plain `Error` → **500 on every report route**, with the row removable only by knowing its `If-Match` rev [T0 audit the cascade before writing] + a source gate that every `*_piastres`/`*_g`/`*_milli` `int(...)` spec carries a finite `max` |
| **INV-7** «الفلوس بمنطق صارم» | `div-round.ts` BigInt; `rtl-gate.test.ts:87,113-116` | **Yes in the front end only** — `FLOAT_MONEY` walks `src` and excludes `api/**`, `src/lib/data`, `src/lib/money.ts` (`:15,42-44`), and `grep-gate` bans other things but **not float money**. So nothing guards money arithmetic in the API. `expect(count).toBe(0)` is **not achievable** this round (R17) | **O-11 (NEW) as a ratchet:** scan `api/routes/*.ts`, assert money-field count `≤ KNOWN_COUNT` (constant written down, allowed only to fall); plus the two assertions that are free today — no `parseFloat`/`.toFixed`/`Intl.NumberFormat`/`toLocaleString` touching any identifier matching `/_piastres\|/_g\b\|/_milli\|/_bp/` in `api/**` |
| **INV-8** «المصادقة على السيرفر» (scrypt PIN + server role + audit per mutation) | `p2/auth.test.ts` 11 `it` incl. re-signed forged-owner token → `AUTH_REQUIRED`, tampered sig, expiry, revocation, lockout; `pin.ts` scrypt; `guards.ts:17` re-reads the **DB** role on every request. Only 3 `INV-*` tokens exist in the whole test tree and all three are `INV-8` (admin tests) | **Yes — strongest in the repo.** Residuals: `RATE_LIMITED` asserted nowhere; `gate.ts:58-65` defaults to **public** for an unknown prefix and its list omits `/devices`; audit redaction (`audit.ts:3`) is key-**name**-only | **O-14 (NEW):** 11 logins inside one frozen minute ⇒ 11th = **429 `RATE_LIMITED`** with `details.retry_after_ms > 0`; a router-table walk asserting **every** mounted path except the documented public set (`/health`, `/auth/*`, `/telemetry/ingest`, `/api/store`) returns **401 without a token**, `/devices` included; and an audit row for `/auth/pin` must contain no bare 4-digit sequence anywhere in serialised `changes` |
| **INV-9** «مصدر واحد للحقيقة» | partly `cost-engine.pnl` (one P&L formula) | **No.** Three concrete duplications with no guard: (i) `cost_per_kg_piastres` = **580** in `/report/performance`, **716** in `/report/pl`, same cycle (O-2); (ii) "overhead pool" is approved-only at `reports.ts:325` and status-blind at `:240-244` (O-3); (iii) "profit" is `sales − all cost` at `:163` and `revenue − approved expenses` at `:377` — and `p6/reports.test.ts:342` (`profit === 2000000`) **enshrines** the narrow one. Plus one rule × two BigInt implementations for the invoice line, and `dayCountInclusive` in three copies (`cost-engine.ts:122`, `aggregate.ts:181`, `src/lib/cycleRules.ts:295`) | **O-2 + O-3**; plus one test that the two profit definitions carry **distinct field names** on the same payload — otherwise §11 records it as an accepted ambiguity owned by the backend lead |

---

### 5. Domain workflow tests (D4)

The golden path (create cycle → daily production → issue stock → harvest by grade → sell → close)
already has per-step coverage at the **model** and **screen** tier; what it never does is assert
**money after the close**. New cases only:

- **Close, then re-read the numbers.** Close cycle 4, then `GET /cycles/4/report/pl` twice: identical
  bytes, and `PATCH`/`POST` any child of that cycle → `409 CYCLE_CLOSED` (server half exists in `p3`;
  the *post-close stability* assertion does not).
- **Amend-after-close** (`POST /cycles/:id/amend`, `cycles.amend_closed`) has **no real-Express
  route test**: reason required, `amended_after_close` set, one `audit_log` row, and the report shows
  `amended: true`.
- **Migrated batch with a real past start date** (§8.1.3): a July spawn read in October must produce
  the schedule the template dictates and `operatingDays` must follow it. `/cycles/:id/schedule`
  (`cycles.ts:396-427`) has **no route test** at all → for a template `[incubation 14, casing 7,
  pinning 5]` from `2026-10-01`: incubation **10-01…10-14**, casing **10-15…10-21**, pinning
  **10-22…10-26**, `next_alert_at` **2026-10-26**. Also pin the phase graph itself: `steam_out`
  (`cycles.ts:66-74`) has **no inbound edge** without `is_manual_override: true` → record which
  reading is intended (§11).
- **Quick stock issue → linked OPEX line** (R12): issue 4000 `qty_milli` at 100000 → `value_piastres`
  **400000**, frozen; then soft-delete the movement and re-read materials (O-15) — expected **0**.
- **Safety stock at the exact threshold** and one **201st** below-safety item (the alert route reads a
  single 200-row page, `inventory.ts:313-340` [T0 audit]).
- **Return with reason**: `POST /transactions/:id/return` — qty above source → refused; a reason the
  server can audit is required; signed qty flows into revenue with the **same** half-up rule.
- **Voided invoice** (O-4, red expected): void → `sales_piastres` must become **0**, `net_profit`
  drops by the full line value, and `be_bp`/`cost_per_kg` must reflect the withdrawn weight. Actual
  today: unchanged at 2000000.
- **Grade arithmetic**: gross recorded, **net** feeds BE and P&L (R13) — one fixture where gross ≠ net
  and both reports are checked against the net figure.

---

### 6. Offline & sync tests (D5)

`client/offline.test.ts` already covers queue → flush → rollback → backoff → exactly-once → conflict →
ordering → cursor, and the UI tier covers per-screen offline refusal. New work:

- **O-9** (dead-letter + key reuse — see §4 INV-4). This is the phase's exit requirement.
- **Two devices, same record.** Device A holds rev 3, B patches to rev 4; A's queued write must return
  `409 CONFLICT_VERSION`, stay visible as `blocked`, and **never silently merge** — asserted on the
  *route*, not the mock, because `CONFLICT_VERSION` is `retryable: false` (`errors.ts:22`) and the
  client's `deriveState` treats it as a dead end.
- **Closed cycle across a reconnect.** Queue a child write, close the cycle server-side, flush →
  permanent `CYCLE_CLOSED` → rollback + `state 'failed'` (ties to O-9).
- **Duplicate retry with the same key** after the response was lost (not after a 4xx): one record.
- **Idempotency under concurrency** (R14): `Promise.all` of two `POST /api/invoices` sharing one
  `Idempotency-Key` → expect exactly **1** row, one `201`, one `200 + idempotent-replay: true`.
  [T0 audit] `idempotency.ts:48-90` reads the key before and stores it after the create tx, so the
  memory adapter may yield 2 rows — the assertion must be **on the row count**, which fails under
  either adapter, and the plan must state the expected behaviour rather than bless the adapter.
  Same file: two concurrent payments each equal to the outstanding → exactly one `200` + one `409
  OVERPAYMENT`; today both are read outside the transaction (`sales.ts:407-408`).

---

### 7. Security tests (D6)

Negative-first, and honest about what cannot be run:

| Case | Today | Verdict |
|---|---|---|
| Wrong PIN → no token, `AUTH_INVALID_PIN` + `auth_attempts` row | `p2` | covered |
| 5th wrong PIN → `423 AUTH_LOCKED`; a **subsequently correct** PIN still 423 | `p2` | covered |
| Body-supplied role ignored; re-signed forged-owner token rejected | `p2` | covered |
| Tampered signature / expired / revoked / inactive user | `p2` | covered |
| No token → `AUTH_REQUIRED` on **every** resource prefix; unknown path → 404 (no path-existence oracle) | `p3` | covered — but the prefix list is hand-maintained; the **table walk** that forces a future route to be enumerated is NEW (O-14) |
| `RATE_LIMITED` 429 on `/auth/login` (10/min) | **absent** | NEW (O-14). `/auth/users` 30/min also unasserted |
| Spec'd limits that **do not exist**: 600 req/min default, `/telemetry/ingest` 120/min/device, `/ai/diagnose` 5/min (`PLAN-backend.md:513`) | no call sites; `api/lib/rate-limit.ts` is referenced by nothing but `auth.ts:65,91` | **ABSENT → §11 gap, owner backend lead.** Do not write a passing test that implies a limiter exists |
| `/telemetry/ingest` device-key path (unauthenticated by bearer design) | `p5` asserts one bad key | NEW: `device-auth.ts:51-58` matches only the **first 200 active devices**, so device #201 can never authenticate — a 201-device fixture, expected `200`, actual `DEVICE_UNAUTHORIZED` [T0 audit] |
| Approval limit (O-5) | no route test | NEW: supervisor at 200000 → **200** (inclusive boundary); 200001 → `403 APPROVAL_LIMIT_EXCEEDED` with `details.limit_piastres`; **a partial `approval_limits` doc must not remove a cap** → supervisor still 403; harvesting_lead → `403 FORBIDDEN` (no `expenses.approve`); accountant 1000000/1000001. Red expected on the partial-doc case |
| `PIN_HASH_USER_*` / `pin_hash` never on the wire, never in audit, never in a fixture | `p2`, `ui/admin.test.tsx`, `p1/seed.test.ts` | covered. Keep `scripts/hash-pins.ts` in §11 (untested tool) |
| Firestore rules **enforcement** | text-verified + mutation-tested only; emulator impossible (§2) | **UNVERIFIED — owner backend lead — release-blocking.** Residual is an actor holding a real Firebase key using REST directly |
| `ctx.rateBuckets` unbounded growth | none | §11 gap [T0 audit] |

---

### 8. UI / RTL / a11y tests (D7)

**Stated plainly: this tier is finished — 336 jsdom tests, 7 repo-wide static gates, 29/31 screens
imported. Nothing new is planned here except two items.** Adding more screen assertions would be
Prompt-4 work counted twice.

- **`src/screens/OutboxFailed.tsx` — the only failure UI in the product and it has zero tests.** It is
  the user-visible half of INV-4, so it belongs in §6's exit criterion, not in this tier's audit.
- **RTL/bidi**: `rtl-gate.test.ts` already asserts `lang="ar"` + `dir="rtl"`, logical-only spacing, no
  raw hex/px, Arabic copy confined to `i18n.ts`, ≥3 lazy routes, no escape hatches, no skipped tests.
  Its blind spot is scope (`src` only) → R17, handled as a gate, not a screen test.
- Bidi isolation (`<bdi dir="ltr">` for `GH01-B2026-05` / `INV-2026-0142` inside Arabic prose), the
  five states per screen, `aria-live`, the lock-on-reload guarantee, 44 px targets and the 56 px
  keypad are all asserted today. **Never** assert computed styles (`css` is unset in both projects) or
  pixels.
- `PinField.tsx` has no direct test (behaviour covered through `lock.test.tsx`, `smoke.test.tsx`,
  `admin.test.tsx`). Recorded as an accepted gap — a keypad's integer-only contract is already asserted
  twice at the model tier.

---

### 9. Determinism, fixtures, release gates (D8)

**Fixtures.** The prompt's instruction to derive from `shared-data.json` is **retired** — the file is
not in this repo. Authority is `scripts/seed.ts` (12 docs; `cycles/4` «هبل» `start_date 2026-07-18`,
`greenhouse_id 1`, `initial_investment_piastres 45400`; `petty_cash/1` opening **0**; `greenhouses/1`
`GH01 / صوبة 1`; 4 users; 4 settings docs incl. `approval_limits` at `:193-199`), plus
`src/test/ui/farm.tsx` for screen-level builders. New tests **must not invent a third farm**. One audit
case compares `seed.ts` output against the `farm.tsx` literals for cycle 4, petty cash 0, and the four
users (R18) — no test currently cross-checks them.

**Determinism.** Frozen clocks are already the house pattern via injection
(`MemoryRepo({now})`, `clockMs++`, `new Date('2026-10-24T08:00:00.000Z')`); `vi.useFakeTimers()` is used
correctly in exactly one file (`ui/dashboard.test.tsx`) and must be installed **before mount** or an
interval is unreachable. Violations that a passing suite currently tolerates [T0 audit each, then pin
with a ratchet rather than a claim]: `sales.ts:428` and `:498` mint `Date.now()` ids;
`api/lib/repo/firestore.ts:104,152` stamp `new Date()` instead of `ctx.now()`;
`src/lib/data/outbox.ts:104,157` stamp `new Date()`. No `process.env.TZ` pinning exists — Cairo
correctness rests on explicit `timeZone` in `src/lib/format.ts:11-25`, which is right but fragile.
`installRuntime` uses `Math.random()` for the Dexie name (isolation only, never in an assertion) —
acceptable under T-4.

**Release gates — three commands, and the honest sentence that nothing enforces them:**

```
npm test              → Tests 438 passed (438), 0 failed   # grows per §10
npm run lint          → exit 0                            # tsc --noEmit; there is NO ESLint
npm run verify-rules  → exit 0 + the "34 collections deny-all" / "33 composites" lines
```

**Unacceptable regardless of feature completeness:** any §11 row without a named owner · a red
`p7/load-100k` **correctness** half (exact sums) · `Σ share ≠ pool` or `unallocated < 0` in any
allocation case (O-1) · an over-limit expense returning 200 (O-5) · a new money field without a finite
ceiling (O-6) · a rules-emulator claim without an emulator.

**Expected-red policy (approved).** O-1, O-2, O-3, O-4, O-5(partial-doc), O-6, O-9 and O-13 may be
red — they assert the PRD/plan value, not the code's value. Each carries a `// DEFECT:` line naming file
+ defect + owner, and T1/T2/T3 report the gate as **BLOCKED** with the red count, never as green.
`.skip`, `.todo`, `--passWithNoTests`, `it.fails` as a blanket, and retry-to-green remain prohibited.
**CI is deferred, not planned**: no `.git` ⇒ nothing to push, no runner, no secrets store. Until a
repository exists these three gates are honoured only by the humans running them — owner **Prompt 8/8
(Release)**. Adding a `verify` aggregator to `package.json` is a recorded **request**, not an edit
(`package.json` sits in nobody's owned list).

**Flake policy.** One real flake source: `p7/load-100k.test.ts:18-23` asserts **wall-clock ratios**
(`lastBatchP95 ≤ max(firstP95×3, +25 ms)`, `incidentRowMs ≤ max(firstRowMs×2, +5 ms)`) inside a ~27 s
suite on shared hardware — a genuine coin-flip that can break the "0 failed" gate for reasons that are
the runner's. Fix is structural, never a retry: move the **timing** half to `npm run load-100k` (the
script already exists) and keep the **exact-sum + no-unindexed-read** half in `npm test`. Quarantine
owner: **backend lead** (the file is backend-owned; a testing session may only report it). Anything
else that fails once is a bug to root-cause (time, order, shared state), not a flake to re-run.

---

### 10. Build order (T0–T5)

The prompt's T0 ("boot the suite") is already delivered, its T1 (pure logic), T2 (contract) and T5
(UI/regression) are **Prompt 2's 102 api-node tests and Prompt 4's 336 jsdom tests**. Re-planning
"write a money test" or "write screen tests" would re-do finished work, so those become audits. The
real new work is T1′–T5′ below.

| Phase | Nature | Content | Command | Exit |
|---|---|---|---|---|
| **T0** | **audit** | Re-measure the baseline; confirm no setup blocker; diff `seed.ts` vs `farm.tsx` (R18); **run every `[T0 audit]` item in §0–§9 and mark it confirmed or rejected before a test is written for it**; record the load-100k timing half as a flake candidate | `npm test`; `npx vitest list`; `npm run verify-rules` | `44 files / 438 tests` green; `vitest list` = 102 api-node + 336 client-jsdom; audit table complete |
| **T1′** | build | **Pin backend money defects from writable files**: O-1 (6 cases incl. the `[6000,6000,0]` variant), O-2 (4: unit + the 716-vs-580 route contradiction), O-3 (2), O-4 (2) | `npm test -- --reporter=verbose` | **Red first, then red-and-stay-red.** ~13 new tests, expected **11 red** with `// DEFECT:` markers. Gate reported **BLOCKED: 11 failed (all expected, all named)** |
| **T2′** | build | O-6 ceilings (3, one `[backend-tier]` source gate), O-13 all 12 `DERIVED_FIELDS` × their own endpoint (3 groups), O-12 `isIsoUtc` traps (2) | `npm test` | +8 tests; red count reported (O-6 and part of O-13 expected red). New passing total stated separately from red total, never merged |
| **T3′** | build | Authorization & concurrency: O-5 (5), O-8 (4, row-count assertion), O-10 permission matrix (5, **all expected green** — verified `permissions.ts` matches `PLAN-backend.md:685-712` today; its value is preventive and it retires `render.tsx`'s hand copy) | `npm test` | +14; `p1/seed.test.ts:56-60` `toMatchObject` → `toEqual` is a **backend ask** (it is the mechanism that lets a dropped limit key pass) |
| **T4′** | build | Silent-failure death path: **O-9 (4)**, O-15 inventory/alerts derived state (4), O-17 `manual_override_present` (2) | `npm test` | +10; exit additionally requires `OutboxFailed.tsx` to have ≥1 test (screens 29/31 → **30/31**) |
| **T5′** | build | Gates + slices: O-11 ratchet (2), O-14 (4), O-16 (3), **3 vertical slices** (golden path with money asserted *after close*; offline → reload → reconnect → lands on `/lock`; wrong-PIN → lock stays) | `npm test && npm run lint && npm run verify-rules` | ~505 tests total (438 + ~67, minus whatever is red); lint 0; `verify-rules` exit 0; **§11 complete with one named owner per row** |
| *(deferred)* | `[backend-tier]` | O-7 Firestore adapter parity (6 paired oracles: `deleted_at` filtering, `sum` tombstones, `next_cursor` on the last page, unknown cursor, `new Date()` vs `ctx.now()`, `includeDeleted:true` on `/sync`) | — | Either built in the backend tier or §11 states verbatim: *"the deployed data layer has zero tests; all 102 api-node integration tests run on an in-memory adapter with different deletion, summation, cursor and clock semantics."* |

Total expected-red after all phases: **~15–20**, each individually named in the report. That is the
deliverable of this strategy, not a failure of it.

---

### 11. Not tested this round (and why)

| Gap | Risk | Owner |
|---|---|---|
| **Firestore rules enforcement** — emulator cannot run (no Java, no `firebase-tools`, no `emulators` block, no linked project). Verified by text + mutation only | a wrong rules clause ships | **backend lead** · release-blocking |
| **`api/lib/repo/firestore.ts` + `firebase-admin.ts` + `repo/index.ts` — zero tests.** The adapter that ships is never exercised | every green backend test is a statement about `MemoryRepo` | backend lead (O-7 deferred) |
| **Real-browser E2E** — out of scope, deliberately: 2 deps + ~300 MB browsers + a CI runner in a repo with no git and no API deploy target | no CSS/layout regression, no real IndexedDB, no iOS Safari, no IME, no camera QR | frontend lead; revisit when a git repo + CI exist |
| **CI** — none, none planned (no `.git`) | the three gates are human-enforced | Prompt 8/8 |
| **Labour by kg and by hour** (PRD §9.2, §11.3) — no implementation; `amount_piastres` is stored, never derived | payroll is what the farmer entered | backend lead + product owner |
| **Farm overhead → per-cycle landing** (`reports.ts:226-290` stops at chambers; no `farm_overhead` line ever reaches `pools.*`) — PRD §2.3/R7/§9.6 half-implemented | per-cycle P&L understates cost by the whole farm overhead | backend lead |
| **Spec'd rate limits** (600/min default, ingest 120/min/device, `/ai/diagnose` 5/min) — absent | no throttle on the unauthenticated ingest path | backend lead |
| **Money/weight magnitudes** (`10^10` piastres, 100000 kg/row) — absent; client uses 2000 kg | O-6 | backend lead |
| `allocation_basis` settings never read by any calculator; `insulation_efficiency_bp` stored and unused; `is_owned` construction depreciation absent; `manual_override_present` notice never emitted | settings that lie to the farmer | backend lead + product owner |
| **Two "profit" definitions and two `be_bp` scopes on one server** (R1/R9/R15 above) | the owner reads one number and means another | product owner (needs a naming decision, not a test) |
| `api/routes/*` — 12 modules, zero direct tests; **28 of 30 `ResourceConfig` collections have no per-resource create/update/delete HTTP test**; `labour_entries`, `payroll_entries`, `utility_readings`, `assets`, `maintenance_logs`, `petty_cash_transfers`, `partners` never appear as a request path | contract drift invisible | backend lead (T3′/T5′ partial) |
| `/ai/diagnose` — always 501 (`reports.ts:476-482`); harvest "forecast" sums past weigh-ins, it predicts nothing | UI honesty is covered; the feature is absent | product owner |
| `scripts/hash-pins.ts`; 5 declared-but-empty `api/**` + `scripts/**` vitest include globs (match 0 files) | silent config drift | backend lead |
| **Coverage percentage** — unmeasurable, `@vitest/coverage-v8` not installed | none claimed anywhere in this plan | — |

---

### 12. Plan risks

1. **I cannot prove production behaviour.** All 102 api-node tests run on `MemoryRepo`
   (`repo/index.ts:6-8`), and O-7's fake-`Firestore` construction may prove too large to build here.
   *Mitigation:* land it as an explicit §11 row in those words; every oracle in §3 that depends on a
   read path carries "[T0 audit]"; no test is written for an unconfirmed claim.
2. **The flagship tests are red in files I may not fix.** *Mitigation:* the approved expected-red
   policy (§9); `// DEFECT:` markers; each phase reports red and green totals **separately**; the
   `[backend-tier]` boundary is respected so no testing session quietly changes money behaviour.
3. **O-2 requires contradicting `PLAN-backend.md:919-920`,** which prescribes the very formula the code
   transcribes. If a reviewer treats the plan text as authoritative, the test looks wrong.
   *Mitigation:* record it as a **spec correction with both numbers visible** (600 vs 800), anchored on
   §7.5's worked golden value 800 — the only *actual* expected value in the document.
4. **Concurrency tests can only disprove the test adapter.** `MemoryRepo.transaction` has no isolation,
   so O-8's result describes `MemoryRepo`, and Firestore would fail differently (`ref.create` conflict on
   the key doc → a visible 409). *Mitigation:* assert the **route contract** ("exactly 1 row") rather
   than adapter behaviour, and file the request to move the idempotency read/write inside the
   transaction.
5. **A 438-test green baseline is itself an unverified premise for every "already covered" verdict in
   §4.** Reading a test's name is not proof it fails when violated. *Mitigation:* T0 is an audit whose
   deliverable is a mutation check on the four invariants this plan calls strong (`INV-2`, `INV-5`,
   `INV-6`, `INV-8`) — break each deliberately, confirm a named test goes red, then delete the break.
   Any invariant that survives its mutation moves from "covered" to "UNVERIFIED" in §11.
