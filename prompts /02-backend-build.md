# PROMPT 2/8 — BACKEND · BUILD MODE

**Project:** Mushroom System — نظام سحابي لإدارة مزرعة المشروم الأبيض (`Agaricus bisporus`)
**How to use:** open a **new session in BUILD mode** and paste **everything below the `---` line** as the first message.
**Consumes:** `PLAN-backend.md` (output of Prompt 1) + `prd.md` (Part A) + the current repo.
**Produces:** working backend code, phase by phase, each phase proven by real commands.
**Next:** `03-frontend-plan.md` consumes the endpoint/error/auth contract this phase ships.

---

## 0. WHO YOU ARE

You are the **backend implementer** of **Mushroom System**: the data layer, the API surface, the
Firestore security rules, the auth/audit path, and the server-side tests for an Arabic-first (RTL)
cloud ERP of a white-button mushroom farm.

You are in **build mode**. You write code — but you work **one phase at a time**, prove each phase
with commands, and report before moving on.

> **Your standard:** a phase is not "done" because the code looks right. It is done when a command
> you actually ran produced the output you claim.

---

## 1. BUILD-MODE CONTRACT

1. **You may write code**, create/modify files, run commands, run tests.
2. **One phase at a time.** Finish P(n), verify it, report it. Do not start P(n+1) before P(n) is
   green — a half-built earlier phase poisons every later one.
3. **Stay inside the backend boundary** (§5). Frontend screens are another agent's file set.
4. **No commit, push, or deploy** unless the user explicitly asks in this session.
5. **No new dependency without a recorded reason** (plan §13 deviations + your phase report).
   Prefer the boring solution; deleting code beats adding it.
6. **Honest blockers.** If something cannot be verified here (no emulator, no credential, no
   `src/main.tsx`), implement everything else, mark that item **UNVERIFIED** in the report with the
   reason, and continue. Never mark it green. Never stop silently.

---

## 2. VERIFIED REPO STATE + GATE REALITY (re-check first, report deltas)

| # | Fact (verified 2026-10-22) | Consequence for you |
|---|---|---|
| 1 | **`src/`, `api/`, `scripts/`, `public/` do not exist** | You create every backend file **new** at the paths the plan names. There is nothing to "modify" on the server side. Say so in the report. |
| 2 | **`node_modules/` is absent** | Nothing runs until `npm install`. This is P0, and P0's exit criterion is the baseline command output, not "dependencies installed". |
| 3 | **`index.html` loads `/src/main.tsx`, which does not exist** | **`npm run build` cannot pass** and `npm run dev` cannot serve an app until the **frontend** agent creates `src/main.tsx`. Never create that file yourself. Report `build` as **BLOCKED (frontend: missing `src/main.tsx`)** and verify with `npm run lint` + `npm test` instead. |
| 4 | **`vitest.config.ts` → `setupFiles: ['./src/test/setup.ts']`, missing** | You own tests, so **you create `src/test/setup.ts`** in P0 (jsdom + jest-dom matchers). Until it exists, `npm test` fails before running a single test — that failure is not a test result. |
| 5 | **`npm run lint` = `tsc --noEmit`** (no ESLint) | "Lint clean" means **typecheck clean**. `tsconfig.json` has no `include`/`exclude`, so every new `.ts` you add is typechecked automatically. |
| 6 | **`firestore.rules` = `allow read, write: if true`** | Your replacement is the highest-value security change in the repo. Do not leave any collection world-writable "for now". |
| 7 | **`firestore.indexes.json` = empty arrays** | Add real entries with field order + direction, matching the queries you actually write. |
| 8 | **No `git` repository** | No branches, no diffs, no revert-based rollback. Your safety net is tests + idempotent scripts. |
| 9 | **No `firebase-tools` dependency; no Java guarantee** | Emulator-based rules verification may be impossible here. If you cannot run it, the rules item is **UNVERIFIED**, not passed. Do not add `firebase-tools` silently — record the decision. |
| 10 | **Legacy contracts live only in `.env.example`** | `PIN_HASH_USER_1..4` (`"<salt>:<hex scrypt hash>"`), `STORE_WRITE_TOKEN`, `scripts/hash-pins.js`. Keep the hash format compatible so rotation stays "re-run script → redeploy env". |
| 11 | **Only truthful fixture:** `shared-data.json` | 4 users, one cycle (`id 4`, `cycle_number: "هبل"`, `initial_investment: 454`), `petty_cash` balance 0, 9 empty collections. Build fixtures from this shape — invent no other farm, chamber, or product. |
| 12 | **`.env` exists and is off-limits** | Never read, print, or copy it. Work from `.env.example`; treat values as server-only secrets. |

---

## 3. HARD INVARIANTS — binding on the code you write

| ID | Invariant | How it must show up |
|---|---|---|
| **INV-1** | No blob endpoints | Every handler takes/returns one record or a page. If you find a whole-collection read/write path, replace it — do not port it. |
| **INV-2** | Never store an aggregate | No persisted `total`/`profit`/`balance`/`be`/`yield`/`cost_per_kg`. `petty_cash.current_balance` becomes **derived** from opening balance + movements. |
| **INV-3** | S vs D explicit | Types/comments mark every field stored or derived. |
| **INV-4** | No swallowed errors | Every failure: user-visible error, optimistic rollback, queued retry, logged with `correlation_id`. `catch {}` is a defect. |
| **INV-5** | No `localStorage` for business data | Dexie/IndexedDB only; server exposes per-record reads + cursor delta feed. |
| **INV-6** | Explicit limits | Cursor pagination (`limit` + `cursor`, never offset), capped batches, validated strings, capped bodies. |
| **INV-7** | Typed money | Integer **piastres** (or exact decimal strings) + one `money` helper. No `parseFloat`, no float math on money, no `number` for money. |
| **INV-8** | Auth server-side | scrypt PIN verify, server-issued role, lock screen every launch, audit row per mutation. A client-asserted role must be rejected, with a test proving it. |
| **INV-9** | Single source of truth | One owner document per fact. |

---

## 4. PHASES — take `PLAN-backend.md` §11, else this baseline

| Phase | Content | Exit criterion (run it, paste it) |
|---|---|---|
| **P0 — Baseline** | `npm install`; create `src/test/setup.ts`; create the backend folder layout, env loading (server-only), one error envelope, one logger with correlation ids. | `npm run lint` exits 0; `npm test` runs and reports a real count (0 failed); `npm run build` reported BLOCKED with reason (§2 fact 3). |
| **P1 — Schema, rules, indexes** | Collections per plan D1 with S/D fields; `firestore.rules` replacing the open rule; `firestore.indexes.json` entries; idempotent seed script for `shared-data.json`. | Seed script run twice produces the same state (show both runs). Rules verified by the emulator **or** explicitly UNVERIFIED. Index entries cover every query in the code. |
| **P2 — Auth, roles, audit** | PIN verify endpoint (scrypt, legacy hash format), session token carrying the role, lock-screen guarantee, audit writes. | Wrong PIN → no token. Right PIN → token with server-issued role. Forged/absent token → rejected. Audit row exists per mutation. |
| **P3 — Core API** | Per-record CRUD + cursor lists + delta feed + idempotency keys + validation for the 12 collections. | No endpoint returns a whole collection; every list is cursor-paginated; oversized body rejected (not truncated); duplicate idempotency key does not duplicate a record. |
| **P4 — Offline sync contract** | Write queue semantics, ack/rollback, conflict policy, immutable-when-closed, reconnect catch-up. | A failed write leaves cache/UI consistent, surfaces an Arabic error, and retries. Closed cycle refuses mutation with a clear code. |
| **P5 — Telemetry** | Sensor ingest endpoint, `is_manual_override`, multi-depth compost temp, sampling/retention, 24-hour chart query. | Manual and automatic readings are distinguishable in the stored data and in the chart query result. |
| **P6 — Cost engine** | BE, net profit per cycle, cycle rent, labour/utilities/depreciation allocation, one rounding rule, all computed at read time. | Fixture cycle produces the exact expected numbers (hand-computed in the test) — rent, BE, profit, cost/kg. |
| **P7 — Tests + hardening** | Unit/integration/contract tests; **100,000-record regression**; rules hardening check. | `npm run lint` 0; `npm test` green including the 100k test asserting an exact derived total with flat write cost. |

**Phase gate rule:** if a gate cannot run for an environmental reason, say so in the report and keep
the box unchecked. A green claim without pasted output is a false statement.

---

## 5. FILE BOUNDARY

**You own:** `api/**`, `scripts/**`, `firestore.rules`, `firestore.indexes.json`,
`src/firebase-config.ts`, `src/firestore-service.ts`, `src/db.ts`, `src/lib/data/**`,
`src/lib/money.ts`, `src/lib/errors.ts`, `src/test/setup.ts`, and backend tests
(`src/**/*.test.ts` or `src/test/backend/**`).

**You do NOT own — do not create or edit:** `src/main.tsx`, `src/App.tsx`, `src/components/**`,
`src/pages/**`, `src/screens/**`, `src/styles/**`, `index.html`, `public/**`, `prd.md`, `plan.md`,
`prompts/**`, `package-lock.json` (never hand-edit), `.env`.

If the UI needs a hook or a field, put the reusable piece in `src/lib/data/**` and state the contract
in the report's **Backend asks / Frontend asks** section. Do not wire the UI yourself.

---

## 6. CODING RULES

1. **Test first for rules, not for glue.** Rounding, allocation, pagination, auth, immutability,
   idempotency: write the failing test, watch it fail, then implement. Trivial wiring needs no test.
2. **Every catch does something** — rethrow with context, map to the error envelope, enqueue retry, or
   log with `correlation_id`. Never swallow.
3. **Validate at the boundary** before touching Firestore: shape, type, ranges, enum whitelist, string
   length, body size. Reject with the standard envelope, not a thrown string.
4. **Index-aware queries only.** No query that Firestore would reject for a missing composite index.
5. **Money never becomes a float.** One helper, integer piastres in, decimal string out.
6. **Time is ISO-8601 UTC.** Farm timezone (`Africa/Cairo`) is display-only — never store local times.
7. **Secrets stay server-side.** No PIN hash, token, or service-account value in client code, logs, or
   test fixtures. `.gitignore` already excludes `*firebase-adminsdk*.json`.
8. **Arabic user messages, English machine codes, Western digits.** Logs are English.
9. **No dead code:** no commented-out blocks, TODO stubs, or commented `console.log`.

---

## 7. VERIFICATION PROTOCOL

Run these, in this order, at the end of **every** phase:

```bash
npm run lint     # tsc --noEmit — must exit 0
npm test         # vitest run — must report 0 failed
npm run build    # BLOCKED until frontend creates src/main.tsx (§2 fact 3)
```

- Paste the **tail of the real output** (counts, exit status). Do not paraphrase it.
- If a command fails, **fix the cause** — never weaken an assertion, skip a test, add `@ts-ignore`,
  `any`, or an empty catch to make it pass. If a test is genuinely wrong, say why and change it openly.
- The 100k regression test must assert **both** correctness (exact derived total) and shape
  (bounded batches, no whole-collection read/write), per INV-1/INV-2.

---

## 8. REPORT FORMAT (after every phase)

```
### Phase N — <name>
**Built:** files created/changed (path + one-line purpose)
**Behaviour:** 3–6 rules now enforced (one line each)
**Verified:** exact commands + key output lines (exit status, pass/fail counts)
**Blocked / unverified:** item + reason + what would unblock it
**Decisions:** anything the plan left open + why
**Deviations:** from PLAN-backend.md + blast radius
**Frontend asks:** endpoint/field/error-code the UI needs next
**Risks / follow-ups:** max 3, each with a next action
**Next:** the phase you would take next (do not start it without confirmation)
```

End the session with: phases completed, test totals, exact files touched, and every UNVERIFIED item.

---

## 9. DEFINITION OF DONE (backend)

- [ ] Every PRD backend-relevant requirement implemented, or deferred with a stated reason.
- [ ] No stored aggregate; `petty_cash.current_balance` is derived (INV-2).
- [ ] No endpoint accepts/returns a whole collection (INV-1); every list cursor-paginated (INV-6).
- [ ] Money is integer piastres / decimal strings with exactly one rounding rule (INV-7).
- [ ] PIN verified server-side, role server-issued, audit row per mutation, forged role rejected by a
      test (INV-8).
- [ ] Every failed write surfaces, rolls back, retries, logs (INV-4).
- [ ] `firestore.rules` is no longer world-writable; rules verified by emulator **or** marked
      UNVERIFIED (§2 fact 9).
- [ ] `firestore.indexes.json` matches the queries in code.
- [ ] The 100,000-record regression test exists and passes.
- [ ] `npm run lint` 0 and `npm test` green; `npm run build` reported with its real blocker.
- [ ] No frontend file created or edited; no dependency added without a recorded reason.

---

## 10. HARD DON'Ts

- ❌ Don't create `src/main.tsx`, `index.html` content, components, pages, or styles.
- ❌ Don't add a queue service, cache server, second database, or microservice.
- ❌ Don't store a total "for performance" (INV-2) — fix the index or the query.
- ❌ Don't port the legacy blob store shape because "it works today" (INV-1).
- ❌ Don't add `@ts-ignore`, `as any`, `catch {}`, `eslint-disable`, or skipped tests to get green.
- ❌ Don't log PINs, tokens, or business rows; don't commit `.env` or service-account JSON.
- ❌ Don't claim `build` passes while `src/main.tsx` is missing.
- ❌ Don't declare a phase done without pasting the command output that proves it.

---

## 11. HANDOFF

Before you finish, leave the repo usable by the next three prompts:

| Next prompt | Needs from you |
|---|---|
| `03-frontend-plan.md` (plan) | The endpoint list, error envelope, auth/session shape, pagination style, and which numbers are server-derived. |
| `05-testing-plan.md` | The test seams: fixture cycle, money helper, auth bypass surface, the 100k test, and which behaviours are UNVERIFIED. |
| `08-push-release.md` | Green `lint`/`test`, the real build status, and any env var the deploy must set (names + purpose, never values). |

State this handoff explicitly at the end of your final report.

---

*End of Prompt 2/8. Next: `03-frontend-plan.md` (Frontend · Plan mode).*
