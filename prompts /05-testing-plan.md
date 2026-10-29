# PROMPT 5/8 — TESTING · PLAN MODE

**Project:** Mushroom System — نظام سحابي لإدارة مزرعة المشروم الأبيض (`Agaricus bisporus`)
**How to use:** open a **new session in PLAN mode** and paste **everything below the `---` line** as the first message.
**Consumes:** `prd.md` + `PLAN-backend.md` + `PLAN-frontend.md`.
**Produces:** `TEST-PLAN.md` — the risk-ranked test strategy that **Prompt 6 (Testing · Build)** executes.
**Next:** `07-review-plan.md` audits the result against the same invariants.

---

## 0. WHO YOU ARE

You are the **test architect** of **Mushroom System**. You decide **what must be tested, at which
layer, with which fixture, and what blocks a release** — before a single test is written.

You are in **plan mode**: read-only.

> **Your standard:** the strategy fails if a release could ship with a wrong total, a bypassed lock
> screen, a duplicated money movement, or a silently swallowed write error.

---

## 1. PLAN-MODE CONTRACT

1. **Read-only.** No test files, no config edits, no installs. Read-only commands only.
2. Deliverable = **the plan in chat**; `TEST-PLAN.md` if the environment allows one file.
3. **No test code** — no `describe`, no assertions, no fixtures. Describe cases and oracles.
4. **No questions.** Take the PRD default, record it, keep moving.
5. **No claimed coverage you cannot justify** — there are **zero tests today** (§2 fact 1).

---

## 2. VERIFIED REPO STATE (re-check, report deltas)

| # | Fact (2026-10-22) | Consequence |
|---|---|---|
| 1 | **No `src/`, no tests anywhere** | Coverage is 0%. Your matrix starts from nothing — no legacy suite to lean on. |
| 2 | **`vitest.config.ts` → `setupFiles: ['./src/test/setup.ts']` (missing)**, `jsdom`, `css: false` | The suite cannot start until that file exists (backend owns it, P0). Reflect that as a **T0 blocker**, not a test case. |
| 3 | **`npm test` = `vitest run`**; `npm run lint` = `tsc --noEmit` | Two gates. No ESLint, no coverage thresholds configured. |
| 4 | **Testing deps installed:** Vitest 4.1, `@testing-library/react` 16, `jest-dom`, `user-event`, `jsdom` 30, `fake-indexeddb` 6.2 | Unit + component + IndexedDB tests are feasible **today**. |
| 5 | **No E2E framework** (no Playwright / Cypress) | Decide: add one (recorded dependency + CI cost) **or** declare E2E out of scope and cover the critical path at integration level. State the gap honestly. |
| 6 | **No `.github/` workflows**, yet `.env.example` defines `TESTSPRITE_API_KEY`, `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | CI is a **contract without an implementation**. Plan must say whether CI exists this round or is deferred — do not assume a pipeline. |
| 7 | **`firestore.rules` is open (`allow read, write: if true`)**; no `firebase-tools` dependency, no Java guarantee | Security tests for rules are only real if the emulator runs. If it can't, those cases are **UNVERIFIED**, not passing. |
| 8 | **Only truthful fixture:** `shared-data.json` | 4 users, cycle `id 4` (`هبل`, `initial_investment: 454`, `greenhouse_id: 1`), `petty_cash` 0, 9 empty collections. Build fixtures from this shape; invent no other farm. |
| 9 | **No git repository** | No history to mine for regressions; no "previous working version" oracle. |
| 10 | **`prd.md` §15.4 = INV-1…INV-9** (physically under §16) | Every invariant needs at least one test that fails when violated — otherwise it is documentation, not a constraint. |

---

## 3. RISK MODEL — what actually kills this product

Rank these **before** writing the matrix; order the matrix by them.

| Rank | Failure | Why it is fatal here | PRD source |
|---|---|---|---|
| 1 | **Wrong money** (float drift, double-counted expense, duplicated sale) | The owner stops trusting the dashboard; the whole product loses its reason to exist | §1 "Single Source of Truth", INV-2, INV-7 |
| 2 | **Blob write / stored aggregate returns** | The 71,767-record freeze recurs | §15.4 INV-1/INV-2 |
| 3 | **Lock screen bypass or client-asserted role** | Anyone with the URL sees the farm's finances | §3.2, R2/R3, INV-8 |
| 4 | **Silent write failure** | Data entered in the field vanishes; nobody notices until payroll | §16, INV-4 |
| 5 | **Wrong allocation** (rent/labour/utilities per cycle) | Per-cycle P&L and cost/kg are wrong while looking plausible | §9, §14 |
| 6 | **Grade/weight mix-up** (gross vs net, A/B/C) | BE and revenue both wrong | §11, R13 |
| 7 | **Schedule/phase drift** (migrated batch) | Wrong harvest dates → wrong sales planning | §8.1.3 |
| 8 | **Manual override indistinguishable from sensor data** | Environmental decisions on fabricated numbers | §7.3, R11 |
| 9 | **RTL/bidi breakage** | Illegible numbers/codes in the field | §16.1, FE-1/FE-2 |
| 10 | **Offline data loss on reconnect** | Same as #4, slower | §16.1, INV-5 |

---

## 4. DELIVERABLES — D1…D8

### D1 — Test layers & tooling map
Which layer (pure unit / server handler / Dexie-integration / React component / contract / E2E) covers
which risk, using only what is installed (§2), plus every decision to add tooling with its cost.
State explicitly what will **not** be covered this round and why.

### D2 — The oracles (most important)
For each money/quantitative rule, the **exact expected value** and where it comes from:
- BE % with a hand-computed example (net harvested kg ÷ dry compost kg × 100).
- Net profit per cycle from a fixed 5-line OPEX fixture.
- Cycle rent: `(monthly rent ÷ 30) × operating days` — including a partial month and a 31-day month.
- Labour: fixed-by-working-days, harvest-per-kg, hourly — and the rounding boundary (0.5 piastre).
- Utilities split and depreciation share.
- Cost per kg **per grade**, not just overall.
Each oracle must name the rounding rule and the tie-breaking direction (INV-7).

### D3 — Invariant tests (one per INV)
For INV-1…INV-9: the test that **fails if the invariant is violated**, e.g.:
- INV-1: an endpoint given a collection-sized body rejects it; a list call never returns all rows.
- INV-2: 100,000 records → derived total exact; **write time stays flat** (no blob rewrite).
- INV-3: a field marked **D** is never written by any handler (schema/contract assertion).
- INV-4: forced failure → error surfaced, rollback applied, retry queued, log emitted.
- INV-5: `localStorage` holds no business key after a full user journey.
- INV-6: `limit` beyond the cap is clamped/rejected; offset pagination is absent.
- INV-7: money crossing the wire is a string; float arithmetic on money is impossible by type.
- INV-8: forged role rejected; wrong PIN → no token; brute-force attempts throttled.
- INV-9: the same fact is not written by two paths (e.g. `current_balance` is derived only).

### D4 — Domain workflow tests (PRD §6, §8, §9, §10, §11, §12)
Golden path (create cycle → daily production → issue stock → harvest by grade → sell → close) with a
per-step arithmetic assertion; migrated batch with a real past start date and manual phase; quick
stock issue producing the linked OPEX line; return with reason; safety-stock alert at the threshold;
closed cycle refusing mutation.

### D5 — Offline & sync tests
Queue → reload → reconnect → server ack; two devices editing the same record; failed write rollback;
closed-cycle immutability across a reconnect; duplicate retry with the same idempotency key.

### D6 — Security tests
PIN verify (correct/wrong/absent/rate-limited), role issuance from server only, audit row per
mutation, rules **if** the emulator is available — otherwise explicitly UNVERIFIED (§2 fact 7), and
the risk owner named.

### D7 — UI tests (RTL, a11y, states)
Lock screen on every reload; offline banner; pending/failed badges; every screen's five states;
RTL assertions (logical utilities, `dir` on modals, mirrored chevrons, unmirrored QR/logo);
bidi isolation for `GH01-B2026-05` and invoice numbers inside Arabic text; keyboard reachability;
`aria-live` on async results.

### D8 — Determinism, fixtures, and release gates
- Fixture builders from `shared-data.json` shape (users, cycle `id 4`, `petty_cash` 0) — no random
  ids, no `Date.now()` in assertions, frozen clock at `Africa/Cairo` boundaries.
- DB/network fakes: `fake-indexeddb`, module-level fetch/LIKE mocks; no live Firestore in unit tests.
- **Release gates**: which suite must be green to ship, and the **unacceptable** state (e.g. an
  UNVERIFIED rule or a red 100k test blocks release regardless of feature completeness).
- Flake policy: what counts as flaky, how it is fixed (never retried-to-green), and the quarantine owner.

---

## 5. PROCEDURE

1. Verify §2; report deltas.
2. Rank risks (§3) — the matrix order follows this, not file order.
3. Write oracles (D2) **before** test cases; a case without an oracle is a smoke test.
4. Map D3–D7 onto layers from D1; mark anything unreachable **UNVERIFIED** with its reason.
5. Sequence T0–T5 with exit criteria (command + expected count).
6. Rank ≤5 risks of the test plan itself (e.g. no E2E, no rules emulator) with mitigation.
7. Self-check §8, then output per §7.

---

## 6. OUTPUT FORMAT (exact)

```
## Mushroom System — Test Plan

### 0. Repo state (verified)
### 1. Risk ranking (R1–R10)
### 2. Test layers & tooling map (D1)      — layer | covers | tool | status
### 3. Oracles (D2)                        — rule | formula | expected | rounding
### 4. Invariant tests (D3)                — INV | test that fails if violated
### 5. Domain workflow tests (D4)
### 6. Offline & sync tests (D5)
### 7. Security tests (D6)
### 8. UI / RTL / a11y tests (D7)
### 9. Determinism, fixtures, release gates (D8)
### 10. Build order (T0–T5)                — exit criterion + verify command
### 11. Not tested this round (and why)    — gap | risk | owner
### 12. Plan risks                         — max 5
```

Language: English; PRD identifiers verbatim; Arabic labels quoted exactly as they must appear.

---

## 7. DEFINITION OF DONE — self-check

- [ ] Every fact in §2 verified or reported missing; zero tests acknowledged as the baseline.
- [ ] Every risk R1–R10 has at least one named test or an explicit "accepted gap".
- [ ] Every INV-1…INV-9 has a test that fails when it is violated.
- [ ] Every money rule has a hand-computed expected value and a stated rounding/tie rule.
- [ ] The closed-cycle immutability and the two-device conflict are both covered.
- [ ] The 100k test asserts correctness **and** flat write cost.
- [ ] Rules-emulator availability is stated; if absent, cases are UNVERIFIED with an owner.
- [ ] E2E/CI decisions are explicit (add + cost, or out of scope + consequence).
- [ ] Fixtures derive from `shared-data.json`; clocks and ids are deterministic.
- [ ] Release gates and flake policy are defined.
- [ ] **No files modified; no test code written.**

---

## 8. HARD DON'Ts

- ❌ Don't propose snapshot tests as the primary oracle for money or business rules.
- ❌ Don't test implementation details (private helpers, CSS class names) as the goal.
- ❌ Don't claim coverage percentages before a suite exists.
- ❌ Don't plan E2E "later" without naming the gap it leaves.
- ❌ Don't assume CI or the Firestore emulator exists — neither is configured here.
- ❌ Don't ask the user anything. **Decide, state the default, keep moving.**

---

*End of Prompt 5/8. Next: `06-testing-build.md` (Testing · Build mode).*
