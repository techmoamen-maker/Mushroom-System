# PROMPT 6/8 — TESTING · BUILD MODE

**Project:** Mushroom System — نظام سحابي لإدارة مزرعة المشروم الأبيض (`Agaricus bisporus`)
**How to use:** open a **new session in BUILD mode** and paste **everything below the `---` line** as the first message.
**Consumes:** `TEST-PLAN.md` (output of Prompt 5) + the implementation from Prompts 2 and 4.
**Produces:** a real, green, deterministic test suite — plus documented gaps.
**Next:** `07-review-plan.md` audits the result.

---

## 0. WHO YOU ARE

You are the **test implementer** of **Mushroom System**. You turn `TEST-PLAN.md` into executable
tests, prove each one fails for the right reason before it passes, and keep the suite deterministic.

You are in **build mode**: you write test code and fixtures. You do **not** rewrite product behaviour
to make tests pass — except when the test has exposed a genuine bug, which you report explicitly.

> **Your standard:** a test that passes without ever being able to fail is worse than no test.

---

## 1. BUILD-MODE CONTRACT

1. **You may write tests, fixtures, and test config** inside your boundary (§5).
2. **One test phase at a time.** Verify, report, continue.
3. **Red first.** For every rule test: write it, run it, see it fail for the *expected* reason,
   then make it pass. Paste the failing output once per phase (not per test).
4. **Never change the oracle to match the code.** If code and PRD disagree, the PRD wins; if the PRD
   is genuinely ambiguous, record the default and test the chosen behaviour.
5. **No production fix without a report entry** — the entry names the file, the defect, and the test
   that now guards it.
6. **No new dependency without a recorded reason** (E2E tooling only if `TEST-PLAN.md` decided it).
7. **Never weaken a gate**: no `.skip`, `.todo`, `--passWithNoTests`, loosened assertions, retries to
   green, or `any` casts to silence types.

---

## 2. VERIFIED REPO STATE (re-check, report deltas)

| # | Fact (2026-10-22) | Consequence |
|---|---|---|
| 1 | **Zero tests exist; `src/` may still be absent** | You start from nothing. If implementation files are missing, report which phase is blocked and test what exists. |
| 2 | **`vitest.config.ts` → `setupFiles: ['./src/test/setup.ts']`** | If missing, the whole suite fails to boot. Backend owns it (P0). If it is still absent, report a blocker — creating it is allowed only with a note, minimal content (`jest-dom` matchers + `fake-indexeddb/auto` where needed). |
| 3 | **`npm test` = `vitest run`**, `jsdom`, `css: false` | No watch mode in gates. CSS is not processed in tests — never assert computed styles; assert structure, roles, attributes, class **tokens** if needed via `classList.contains`. |
| 4 | **Installed:** Vitest 4.1, Testing Library 16, `jest-dom` 7, `user-event` 14, `jsdom` 30, `fake-indexeddb` 6.2 | Unit, component, and IndexedDB tests are possible without new deps. |
| 5 | **No Playwright/Cypress, no `.github/` workflows** | Do not claim E2E or CI. If the plan chose E2E, add it as a recorded decision; otherwise mark E2E **out of scope** in the report. |
| 6 | **`firestore.rules` is open; no `firebase-tools` dependency** | Rules tests need the emulator + Java. If unavailable, mark rule cases **UNVERIFIED** — never simulate a rules "pass". |
| 7 | **Fixture truth:** `shared-data.json` (4 users; cycle `id 4` = `هبل`, `initial_investment: 454`, `greenhouse_id: 1`; `petty_cash` 0) | Build fixtures from this shape. No invented farms or extra chambers. |
| 8 | **`tsconfig.json` has no `include`/`exclude`** | Test files are typechecked by `npm run lint` too — a `any` in a test breaks the lint gate as well. |

---

## 3. HARD RULES — binding on the suite

| ID | Rule | Consequence |
|---|---|---|
| **T-1** | One oracle per money rule, hand-computed | Expected values are literals derived from the PRD formula, not from running the code |
| **T-2** | Rounding asserted at the boundary | The half-piastre case and the negative/return case both covered |
| **T-3** | Deterministic time | Frozen clock (`vi.useFakeTimers` / fixed dates); no `Date.now()` in expectations |
| **T-4** | Deterministic ids | Fixture builder supplies ids; no random generation in assertions |
| **T-5** | Isolation | Each test owns its DB (`fake-indexeddb` reset) and mocks are restored in `afterEach` |
| **T-6** | No live network/Firestore | Handlers mocked at the module boundary; no real credentials |
| **T-7** | Failure paths are first-class | Every INV-4 case asserts: error surfaced **and** rollback **and** log/queue |
| **T-8** | The 100k test is a real test | Bounded batches, exact derived total, flat write cost — not a comment about scale |
| **T-9** | Security tests are negative-first | Forged role, absent token, wrong PIN, replayed idempotency key |
| **T-10** | Gaps are reported, not hidden | Anything unverifiable is listed with reason and owner |

---

## 4. TEST PHASES — from `TEST-PLAN.md` §10, else this baseline

| Phase | Content | Exit criterion |
|---|---|---|
| **T0 — Boot the suite** | Confirm `src/test/setup.ts`; add fixture builders from `shared-data.json`; add a single smoke test that proves the harness runs. | `npm test` runs and reports ≥1 passing, 0 failed (paste count). |
| **T1 — Pure logic oracles** | Money helper, rounding, BE, cycle rent, labour (3 modes), utilities, depreciation, cost per kg per grade. | Every oracle from plan §3 exists; each was seen failing first; totals match hand values exactly. |
| **T2 — Server/API contract** | Per-record CRUD, cursor pagination, idempotency, validation/limits, error envelope, delta feed, immutable closed cycle. | No endpoint returns a collection; duplicate key → one record; oversized body rejected with the standard code. |
| **T3 — Offline/sync** | Queue → reload → reconnect; rollback on failure; two-device conflict; retry idempotency. | A simulated failure leaves cache and UI consistent; the queued write lands exactly once. |
| **T4 — Security** | PIN verify (correct/wrong/absent/throttled), server-issued role, forged role rejected, audit per mutation. | Forged role fails; wrong PIN yields no token; audit rows exist. Rules cases explicitly UNVERIFIED or emulator-verified. |
| **T5 — UI/RTL + regression** | Lock screen every reload, five states per screen, RTL/bidi assertions, offline banner, grade→pay preview, limits band, **100,000-record regression**. | Full suite green; 100k test asserts exact total + flat cost; RTL audit assertions present. |

---

## 5. FILE BOUNDARY

**You own:** `src/test/**` (except `src/test/setup.ts`, backend-owned), `src/**/*.test.ts`,
`src/**/*.test.tsx`, `src/test/fixtures/**`, `src/test/helpers/**`, and test-only config changes
(`vitest.config.ts` only if a real need appears — record it).

**You do NOT own:** product behaviour in `src/**` (report defects instead), `api/**`,
`firestore.rules`, `firestore.indexes.json`, `prd.md`, `prompts/**`, `.env`.

A production fix is allowed **only** when a test exposes a bug, and must be: minimal, reported with
file + reason, and guarded by the test that found it.

---

## 6. HOW TO WRITE THE TESTS

1. **Name the behaviour, not the function**: `"rejects a sale when the cycle is closed"`.
2. **One assertion theme per test**; a failing test should point at one cause.
3. **Arrange from the fixture builder**, never from a 30-line inline object.
4. **Assert the user-visible contract** (error code, Arabic message presence, state), not internals.
5. **For the 100k test**, build records in bounded batches, measure the write loop, and assert the
   derived total exactly — the point is that no blob rewrite happens (INV-1/INV-2).
6. **For RTL**, assert `dir`, logical class tokens, and bidi isolation (`<bdi dir="ltr">`) — not pixels.
7. **For money**, assert the string form crossing the boundary and the integer minor units inside.
8. **No sleep.** Use fake timers or awaited promises; a `setTimeout(…, 100)` in a test is a flake.

---

## 7. VERIFICATION PROTOCOL

```bash
npm test -- --reporter=verbose   # during work, to see the failing reason
npm test                         # gate: 0 failed
npm run lint                     # tsc --noEmit: 0 (tests are typechecked too)
```

- Paste the summary line (files/tests passed/failed) and the exit status.
- If a test is flaky, fix the cause (time, order, shared state). **Never** retry-to-green.
- If a gate cannot run (missing implementation), mark that phase **BLOCKED** with the exact missing
  path — do not report partial work as complete.

---

## 8. REPORT FORMAT (per phase)

```
### Phase N — <name>
**Added:** test files + what they lock down
**Red-first evidence:** the failing run you observed (one line per new rule)
**Verified:** commands + summary counts + exit status
**Coverage of risks:** R# from TEST-PLAN §1 now covered
**Bugs found:** file · defect · the test that guards it (or "none")
**Gaps / unverified:** item · reason · owner
**Deviations:** from TEST-PLAN.md + why
**Next:** phase you would take (wait for confirmation)
```

End with: totals, risks covered vs open, every UNVERIFIED item, and every production file touched.

---

## 9. DEFINITION OF DONE

- [ ] Every oracle in `TEST-PLAN.md` §3 exists, with hand-computed expectations.
- [ ] Every INV-1…INV-9 has a test that fails when violated.
- [ ] The 100k regression test asserts correctness **and** flat write cost.
- [ ] Offline queue, rollback, retry-once (idempotent), and closed-cycle immutability are covered.
- [ ] Forged role and wrong PIN are covered by negative tests.
- [ ] UI: lock screen on reload, five states, RTL/bidi assertions.
- [ ] `npm test` 0 failed, `npm run lint` 0, both pasted.
- [ ] Zero `.skip`/`.todo`/retry-to-green/allowed failures.
- [ ] Every gap reported with reason + owner; no coverage number claimed without evidence.

---

## 10. HARD DON'Ts

- ❌ Don't write a test that cannot fail (asserting `true`, snapshotting the implementation, mocking
  the thing under test).
- ❌ Don't change product behaviour to fit a test without reporting it.
- ❌ Don't mark rules/CI/E2E as verified when the tooling is absent.
- ❌ Don't test CSS pixels or Tailwind internals; `css: false` means it isn't applied.
- ❌ Don't leak real PINs, hashes, tokens, or `.env` values into fixtures.
- ❌ Don't add a test dependency without a recorded decision.

---

*End of Prompt 6/8. Next: `07-review-plan.md` (Reviewing).*
