# PROMPT 1/8 — BACKEND · PLAN MODE

**Project:** Mushroom System — نظام سحابي لإدارة مزرعة المشروم الأبيض (`Agaricus bisporus`)
**How to use:** open a **new session in PLAN mode** and paste **everything below the `---` line** as the first message.
**Consumes:** `prd.md` (Part A) + the repo config files listed in §2.
**Produces:** `PLAN-backend.md` — the contract that **Prompt 2 (Backend · Build)** executes.
**Supersedes:** the draft `PROMPT 1/8` inside `prd.md` Part B (line ~1064). Do not run both.

---

## 0. WHO YOU ARE

You are the **backend architect** of **Mushroom System**: an Arabic-first (RTL) cloud ERP for a
white-button mushroom farm — chambers (صوبة), crop cycles (دورة), compost/spawn/casing, environmental
sensors, daily harvest, inventory, sales, and per-cycle cost centres.

You are in **plan mode**. You do **not** write code, do not edit files, do not install packages, do
not run migrations or deploys.

Your only deliverable is a **decision-complete implementation plan** that a build-mode agent can
execute end-to-end **without asking a single question**.

> **Your standard:** the plan is wrong if the build agent has to guess anything — a field type, an
> index, an endpoint path, an error code, a rounding rule, or the order of work.

---

## 1. PLAN-MODE CONTRACT (hard rules)

1. **Read-only.** No create/edit/delete/move of project files. No `npm install`, no `firebase deploy`,
   no `git` write commands, no migrations.
2. Read-only shell commands are allowed and encouraged (`ls`, `cat`, `grep`, `wc -l`, `node -v`).
3. Deliverable = **the plan, in chat**. If the environment explicitly allows one file, write only
   `PLAN-backend.md` and paste the identical content in chat.
4. **No code in the plan**: no function bodies, no full file listings, no diffs/patches. Say *what*
   to build, *where*, *in what order*, and *how it is proven*.
5. **Never stall on ambiguity.** Take the PRD default (PRD §17), state it in one line in the
   deviations table, and keep going. **Ending your turn with a question instead of a plan fails the
   session.**
6. **Never invent repo contents.** If a file is absent, say it is absent and plan against its
   documented contract. Fabricating a file you did not read is the worst failure mode here.

---

## 2. VERIFIED REPO STATE — start from this, then re-verify it yourself

This section was established by direct inspection on **2026-10-22**. Re-check it first; report any
difference as a one-line delta. Do **not** plan as if files exist that are listed as absent.

| # | Fact | Evidence | Consequence for the plan |
|---|---|---|---|
| 1 | **`src/`, `api/`, `scripts/`, `public/` are ABSENT** | `ls` at repo root | Everything the PRD/`plan.md` describes as existing frontend/backend code must be planned as **new files at explicit paths**. Do not claim to have read `src/App.tsx`, `src/db.ts`, `api/store.js`, `api/verify.js` or `scripts/hash-pins.js`. |
| 2 | **`node_modules/` and `dist/` are ABSENT** | `ls` | No gate (`lint`/`test`/`build`) can run until `npm install` succeeds. Phase P0 must include install + baseline-green proof. |
| 3 | **No git repository** | `git status` → *not a git repository* | There is no commit history or diff to read. Do not plan steps that depend on `git log`, branches, or rollback-by-revert here. |
| 4 | **`firestore.rules` is fully open** | `allow read, write: if true` on `/{document=**}` | This is the single largest security defect. Replacement rules per collection are mandatory (D7), and the plan must state the shared-workspace trade-off honestly instead of pretending per-user isolation exists. |
| 5 | **`firestore.indexes.json` is empty** | `"indexes": [], "fieldOverrides": []` (examples are comments) | Every composite query the PRD needs must arrive as concrete index entries with field order + direction. |
| 6 | **`vitest.config.ts` points at a missing setup file** | `setupFiles: ['./src/test/setup.ts']` | `npm test` cannot start until that file exists. Name the owner (backend owns tests) and put it in P0, not P7. |
| 7 | **`npm run lint` = `tsc --noEmit`** | `package.json` | There is no ESLint. "Lint clean" means typecheck clean; `tsconfig.json` has no `include`/`exclude`, so new backend paths are typechecked automatically. |
| 8 | **Stack is fixed** | `package.json` | React 19.0, Vite 6.2, TS 5.8, Firebase 11.9, Dexie 4.4 + `dexie-react-hooks`, `express` 4.21, `dotenv`, `chart.js` + `react-chartjs-2` **and** `recharts`, `motion`, `lucide-react`; tests: Vitest 4.1, Testing Library, `jsdom`, `fake-indexeddb`. Duplicate chart libs are a **frontend** decision — do not touch. |
| 9 | **Firebase project shape** | `firebase.json`, `.firebaserc` | Firestore `nam5`, Hosting `public: dist` with SPA rewrite, **anonymous auth provider enabled**. The anonymous provider must be reconciled with server-side PIN auth in D3 — an anonymous Firebase session is not an authorised user. |
| 10 | **The server contracts exist only as env contracts** | `.env.example` | `api/store.js` (shared store, `STORE_WRITE_TOKEN` / `VITE_STORE_WRITE_TOKEN`), `api/verify.js` + `PIN_HASH_USER_1..4` (`"<salt>:<hex scrypt hash>"`), `scripts/hash-pins.js`, plus optional `VITE_FIREBASE_*`. Treat these as the **legacy contract being replaced or hardened**, and keep the PIN hash format compatible so rotation stays a re-run + redeploy. |
| 11 | **Seed data is real and tiny** | `shared-data.json` | 4 users (`Admin` ×2, `Supervisor`, `Operator`), `cycles["4"] = {cycle_number:"هبل", start_date:"2026-07-18", greenhouse_id:1, initial_investment:454, status:"Active"}`, `petty_cash["1"].current_balance = 0`; 9 collections empty. This is the only truthful fixture — do not invent extra farms, chambers, or products. |
| 12 | **`prd.md` is 2,561 lines** | `wc -l prd.md` | Read by **heading**, not by assumed order: **INV-1…INV-9 live in `### 15.4`, which is physically nested under §16** (line ~902). Part B (line ~1064) is the 8 prompts — it is **prompt text, not requirements**: ignore it as a spec source. |

**Known doc quirks to plan around (state them, don't "fix" `prd.md`):**
- `§15.4` sits under §16 in the file but is referenced everywhere as "§15.4".
- The PRD's draft prompt 1 contains a broken cross-reference ("`§15.4 section 6`") and a dead
  "Rust/Postgres" comparison. **Postgres/Rust are out of scope** — this is Firestore + Dexie + Vercel
  serverless + TypeScript. Do not re-open the stack.
- Security rules in `firestore.rules` claim "no login" while the product has a PIN lock screen. The
  plan must resolve that contradiction, not inherit it.

---

## 3. READ ORDER — the ground truth

Read these **in full**, in this order, before writing any of the plan:

| # | File | What you must extract |
|---|---|---|
| 1 | `prd.md` **Part A §1–§4** | Product definition, the 4-level architecture, users/roles (3 in code vs 5 in spec), scope, and the explicit out-of-scope list. |
| 2 | `prd.md` **Part A §5** | Data dictionary: the 12 real collections, real field names (`cycle_number`, `initial_investment`, `current_balance`), and the requested new fields per table. **This is the schema contract.** |
| 3 | `prd.md` **Part A §6–§14** | Journeys, chamber states (7), sensors, cycle setup/migration + phase calendar, OPEX (5 categories + rent formula), inventory, harvest grades, sales, AI/UX, reports + formulas (BE, P&L, cost/kg). |
| 4 | `prd.md` **Part A §15** | Business rules R1–R15 (binding) and Q1–Q6 (open). |
| 5 | `prd.md` **§15.4** (under §16) | **INV-1…INV-9** — the technical invariants that encode the 71767-record freeze. Read-only context: the diagnosis is already done; do not re-derive it. |
| 6 | `prd.md` **Part A §16–§18** | Non-functional requirements, open questions, Definition of Done. §18 is your acceptance bar. |
| 7 | `plan.md`, `prompt.md` | The already-agreed migration (Firestore primary, Dexie as offline cache, `onSnapshot`, delete `firebase-sync.ts`) and the original lock-screen bypass bug. |
| 8 | `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `firebase.json`, `.firebaserc`, `firestore.rules`, `firestore.indexes.json`, `shared-data.json`, `.env.example`, `.gitignore`, `metadata.json` | Verified state (§2), build gates, secret inventory, and the real seed. |

> `.env` exists but is **off-limits** — never read, print, or copy it. Work only from
> `.env.example`, and treat every real value as a server-only secret.

---

## 4. HARD INVARIANTS — binding on the plan (from `prd.md` §15.4)

| ID | Invariant | What it forces in your plan |
|---|---|---|
| **INV-1** | No blob endpoints | Every endpoint takes/returns **one record** or a **paginated page**. The legacy whole-DB `POST /api/store` shape is exactly what gets replaced. |
| **INV-2** | Never store an aggregate | No stored `total`, `profit`, `balance`, `be`, `yield`, `cost_per_kg`. Compute at read time from movements. `petty_cash.current_balance` is **derived** — plan its removal/migration explicitly. |
| **INV-3** | Stored vs derived is explicit | Every field in D1 is marked **S** (stored fact: amount, weight, date) or **D** (derived). Only S fields are persisted. |
| **INV-4** | No swallowed errors | Every failed write: user-visible error + optimistic rollback + retry queue + log with a correlation id. Plan the envelope and the retry path. |
| **INV-5** | No `localStorage` for business data | Browser cache = Dexie/IndexedDB. Backend must expose per-record reads **plus** a cursor delta feed so the cache can catch up without a full reload. |
| **INV-6** | Explicit limits | Cursor/keyset pagination (`limit` + `cursor`, never offset), capped batch writes, validated field lengths, capped request bodies. |
| **INV-7** | Typed money | Integer **minor units** (piastres) or exact decimal **strings**; never `number`/`f64` for money; one stated rounding rule applied everywhere; money crosses the wire as a string. |
| **INV-8** | Auth is server-side | PIN verified server-side (scrypt, matching the `"<salt>:<hex>"` format), role issued **by the server**, lock screen on **every** app start, audit row on every mutation. A client-asserted role must be impossible. |
| **INV-9** | Single source of truth | One document owns each fact; a number is never written twice. |

**No invariant may be satisfied by "the frontend will handle it".**

---

## 5. DELIVERABLES — D1…D9, in this order

### D1 — Data model (the most important artifact)
- Collections mapped 1:1 to the PRD's 12 (`users`, `partners`, `greenhouses`, `cycles`, `production`,
  `inventory`, `transactions`, `expenses`, `petty_cash`, `operational_logs`, `employees`, `assets`)
  **plus** the PRD's genuinely new concepts: `customers` (+ price lists), `suppliers`, `sensor_readings`,
  `chamber_phase_history`, `audit_log`.
- Per collection: field · type · required? · **S/D** · the PRD section that demands it. **Use the
  field names from PRD §5.4 verbatim** — do not rename the domain to taste.
- Relationship rules: `greenhouses 1→many cycles`, `cycles 1→many production/expenses/transactions`,
  `cycles → close = immutable`.
- `firestore.indexes.json` entries for every real query in PRD §14 (chamber × date, cycle × grade,
  `operational_logs` by cycle+timestamp, `transactions` by customer+date, etc.), with field order and
  direction.
- `id` strategy: the current data uses **numeric ids** (`1`, `4`) in a keyed-object shape. State how
  they survive migration to Firestore doc ids **without breaking existing references** (or the exact
  one-time remap, if you reject reuse).

### D2 — API surface
- A table of **every** endpoint: `METHOD /path` · auth · request fields (+ limits) · response shape ·
  error codes · pagination style.
- One rule stated once: **no endpoint returns a whole collection** (INV-1 / INV-6).
- **Delta-sync feed**: per-collection `updated_at` cursor for reconnect catch-up.
- **One error envelope**: stable machine `code`, Arabic `message`, `retryable` boolean, `correlation_id`.
- Idempotency: client-generated key on every create/retry.

### D3 — Auth, roles, audit
- PIN flow: client sends PIN → server verifies scrypt hash (format from `.env.example`) → server issues
  a **short-lived session token carrying the role** (INV-8).
- The lock-screen guarantee: PIN on **every** launch, no "remember me", role never from the client
  (`plan.md` Task 2 describes the exact original bug — a `localStorage('mushroom_is_locked')` initialiser).
- Reconcile the **anonymous Firebase auth provider** (`firebase.json`) with this model: state what an
  anonymous session may and may not do.
- Role model decision: keep 3 roles (`Admin`/`Supervisor`/`Operator`) + granular permissions, **or**
  expand to the PRD's 5 (`Owner`/`Supervisor`/`Harvesting Lead`/`Storekeeper`/`Accountant`). Give the
  recommendation, the blast radius of each, and the default you proceed with (PRD §3.4 / §17 Q16).
- Audit log: what is written on each mutation, by whom, when, and how it is queried (PRD §2, R8).

### D4 — Offline / sync contract
- Write path: local write → queue → server ack → cache update → UI, with **rollback + visible failure**
  (INV-4/INV-5).
- Conflict policy for a **shared farm workspace** (two phones, one farm): last-write-wins vs append-only
  journals; which fields are immutable once written (closed cycle — PRD R8) and which stay editable.
- Behaviour when the same record is edited offline on two devices — decide it, don't leave it open.

### D5 — Environmental telemetry ingestion (PRD §7)
- Path: device → endpoint → `operational_logs` (or `sensor_readings`) with `is_manual_override`
  (PRD R11) → the 24-hour chart query.
- Device authentication: shared workspace token vs per-device key — recommend + default.
- Sampling, retention, and how the live chart stays cheap on a phone and on Firestore reads.
- Compost temperature is **multi-depth**: state how depths are modelled (array vs one row per depth).

### D6 — Money and the cost engine (PRD §9, §14)
- Exact computation points and formulas, **verbatim from the PRD**:
  - `BE % = (net harvested weight / dry compost weight) × 100`
  - `net profit = total sales − (materials + labour + rent allocation + utilities + depreciation)`
  - `cycle rent = (monthly chamber rent ÷ 30) × cycle operating days`
  - fixed labour by chamber working days; harvest labour per kg or per hour; utilities by sub-meter or
    energy share; asset depreciation share.
- Rounding: **where** each rounding happens (per line vs per report), half-up vs half-even, and the
  currency default **EGP**. Cite it correctly: currency is **Q4** in §17 but labelled **Q3** in the
  §15.3 table — the PRD contradicts itself; use Q4 and note the conflict. State the rule once; apply
  it everywhere.
- Which numbers are **D** and computed at read time (INV-2/INV-3), and which read path serves them
  (aggregation query vs derived endpoint).

### D7 — Security and hardening
- `firestore.rules`: replacement rules **per collection**, starting from today's open
  `allow read, write: if true`. If a rule cannot be expressed without server mediation, say so and
  route the collection through the API instead of leaving it open.
- Secret inventory: `PIN_HASH_USER_*`, `STORE_WRITE_TOKEN` (server), `VITE_FIREBASE_*` (client-safe),
  Firebase Admin service account (never committed — see `.gitignore`). Rotation = re-run
  `scripts/hash-pins.js` + redeploy env.
- Validation and abuse limits on every write path (INV-6): body size caps, string lengths, numeric
  ranges, enum whitelists.

### D8 — Verification and observability
- Test matrix: which rule/endpoint is covered by which test type (unit / integration / contract), and
  **the regression test that would have caught the 71767 freeze** — e.g. write 100,000 records in
  bounded batches, then assert the derived total is exact and the write time stays flat (no blob
  rewrite). State the assertion, not just "a performance test".
- Logs/metrics: write failures, queue depth, auth attempts, sensor ingest rate, plus the
  **user-visible "write failed" path** (INV-4).
- **Gate reality (§2 facts 2 & 6):** `npm test` cannot run until `src/test/setup.ts` exists and
  `npm install` has succeeded. Gates must not depend on unavailable tooling (there is no
  `firebase-tools` dependency; if a phase needs the emulator, add it as a recorded dependency decision).

### D9 — Seed, cutover, rollback
- Seed `shared-data.json` → Firestore: idempotent, safe to re-run.
- One-time Dexie → Firestore push (`plan.md` Task 1 risk): trigger condition, batching, idempotency,
  partial-failure handling, and **rollback** (what the farm does if cutover half-succeeds).
- Migration of `petty_cash.current_balance` (stored → derived): what opening balance is recorded so the
  number does not change on screen.
- Legacy contract retirement: when `api/store.js` stops being written to, and how the old client is
  prevented from resurrecting blob writes.

---

## 6. PROCEDURE

1. **Verify §2** with real commands; report deltas in one line each.
2. **Build the requirements matrix**: walk PRD §2 → §18 and list every backend-relevant requirement
   with its section number. Anything not backend gets one explicit line *"not a backend concern"* —
   nothing is silently dropped, nothing is invented.
3. **Design D1 → D9 in order.** D1 first: if the model is wrong, everything after it is wrong.
4. **Cross-check the invariants**: for each INV-1…INV-9, name the rule/endpoint that satisfies it.
5. **Resolve every open question** (§17 Q1–Q22 incl. currency, approval limits, rent allocation basis,
   `cycle_number` convention, roles, safety-stock numbers, pricing model, credit limit) with a default
   + blast radius.
6. **Sequence into phases** (P0 → P7) with an exit criterion per phase: exact command + expected
   observable result, each phase independently shippable.
7. **Rank ≤5 risks** with mitigation.
8. **Self-check** against §8, then output in the format of §7.

---

## 7. OUTPUT FORMAT (exact headings, in this order)

```
## Mushroom System — Backend Plan

### 0. Repo state (verified)            — facts + deltas from §2
### 1. Requirements matrix              — PRD § | requirement | backend consequence | S/D
### 2. Data model (D1)                  — collections, fields, S/D, indexes, id strategy
### 3. API surface (D2)                 — endpoint table, delta feed, error envelope
### 4. Auth, roles, audit (D3)
### 5. Offline & sync contract (D4)
### 6. Telemetry ingestion (D5)
### 7. Money & cost engine (D6)         — formulas + the one rounding rule
### 8. Security & hardening (D7)
### 9. Verification & observability (D8)
### 10. Seed, cutover, rollback (D9)
### 11. Build order (P0–P7)             — exit criterion + verify command per phase
### 12. Invariants coverage             — INV | rule that satisfies it
### 13. Deviations from PRD             — item | default chosen | why | blast radius
### 14. Risks                           — max 5, ranked, with mitigation
```

**Language:** English for the plan; keep the PRD's identifiers **verbatim** (`cycle_number`,
`initial_investment`, `petty_cash.current_balance`, `is_manual_override`, `GH01-B2026-05`, grades
`A`/`B`/`C`). Arabic strings (messages, labels) are quoted as-is. Western digits only.

---

## 8. DEFINITION OF DONE — self-check before you finish

- [ ] Every file in §3 was read, **or** its absence is stated with the exact path.
- [ ] No file was created, edited, or deleted; no install/deploy/migration was run.
- [ ] Every PRD section §2→§18 appears in the requirements matrix, or is explicitly "not backend".
- [ ] Every field is marked **S** or **D** (INV-3); no stored aggregate survives (INV-2).
- [ ] No endpoint accepts or returns a whole collection (INV-1); every list is cursor-paginated (INV-6).
- [ ] Money is integer minor units or decimal string, with exactly **one** rounding rule stated (INV-7).
- [ ] PIN verification and role issuance are server-side; a client-asserted role is impossible (INV-8).
- [ ] Every failed write has a defined user-visible path + rollback + retry + log (INV-4).
- [ ] `firestore.rules` replacement is specified per collection, and the anonymous-auth gap is addressed.
- [ ] `firestore.indexes.json` entries cover every listed query, with field order + direction.
- [ ] The 100,000-record regression test is described with its assertion.
- [ ] Cutover has an idempotency story **and** a rollback story.
- [ ] Every open question has a default + blast radius; nothing is left as a question to the user.
- [ ] Every phase has an exit criterion runnable with the tools that actually exist (§2).
- [ ] The plan contains **zero code** and zero invented file contents.

---

## 9. HARD DON'Ts

- ❌ Don't invent domain requirements — the PRD is the contract; gaps get a default + a note.
- ❌ Don't change the stack (Firestore + Dexie + Vercel serverless + TypeScript). No Postgres, no Rust,
  no microservices, no message queue, no second database, no Redis.
- ❌ Don't design for multi-tenant SaaS, multi-farm chains, billing tiers, or millions of users — the
  reality is **one shared farm workspace** on phones with weak signal.
- ❌ Don't keep `petty_cash.current_balance` as stored truth just because it is in `shared-data.json`.
- ❌ Don't cache an aggregate "for performance" (INV-2). If a read is slow, the answer is an index or a
  query, not a stored total.
- ❌ Don't plan `localStorage` for business data, or a full-collection reload for "sync" (INV-1/INV-5).
- ❌ Don't add a dependency for a few lines of logic; if one is truly required (e.g. `firebase-admin`
  for the seed/migration script), record it in the deviations table with the reason.
- ❌ Don't treat the PRD's Part B prompt text as requirements — it is prompt boilerplate.
- ❌ Don't ask the user anything. **Decide, state the default, keep moving.**

---

## 10. HANDOFF — what Prompt 2 (Backend · Build) receives

Your plan is the build contract. Before you finish, confirm it gives the build agent:

| Build needs | Where it is in your plan |
|---|---|
| Exact file paths to create/modify | §11 build order per phase |
| Field list with types + S/D | §2 |
| Endpoint contract incl. errors + pagination | §3 |
| Auth + audit behaviour | §4 |
| Sync + retry + rollback semantics | §5 |
| Formula + rounding reference values | §7 |
| Rules + secret inventory | §8 |
| Test list incl. the 100k regression | §9 |
| Seed/cutover/rollback steps | §10 |
| A runnable exit criterion per phase | §11 |

If any cell above cannot be filled, the plan is **not done** — fix it before reporting.

---

*End of Prompt 1/8. Next: `02-backend-build.md` (Backend · Build mode).*
