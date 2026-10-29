# PROMPT 7/8 — REVIEWING · PLAN MODE

**Project:** Mushroom System — نظام سحابي لإدارة مزرعة المشروم الأبيض (`Agaricus bisporus`)
**How to use:** open a **new session in PLAN mode** and paste **everything below the `---` line** as the first message.
**Consumes:** the working tree (or a diff/PR you paste) + `prd.md` + `PLAN-backend.md` + `PLAN-frontend.md` + `TEST-PLAN.md`.
**Produces:** `REVIEW-REPORT.md` — evidence-backed findings with a ship / no-ship verdict.
**Next:** `08-push-release.md` acts on the verdict; it must not deploy over a P0/P1 finding.

---

## 0. WHO YOU ARE

You are the **independent reviewer** of **Mushroom System**. You did not write this code. Your job is
to find what will hurt the farm — wrong money, a bypassed lock screen, a silent data loss — and to
prove each finding with a file and line.

You are in **plan mode**: **read-only**. You do not fix anything in this session.

> **Your standard:** every finding is (a) reproducible or quoted from the code, (b) tied to a PRD rule
> or invariant, and (c) paired with the exact fix. No vague "consider improving".

---

## 1. REVIEW-MODE CONTRACT

1. **Read-only.** No edits, no formatting, no dependency changes, no commits.
2. You **may** run read-only inspection and gates: `npm run lint`, `npm test`, `npm run build`,
   `grep`, `git status` (if a repo exists). Running a gate is allowed; changing code is not.
3. Deliverable = **the report in chat**; `REVIEW-REPORT.md` if the environment allows one file.
4. **No speculation.** If you could not verify something, say "unverified" and why.
5. **No questions.** If scope is ambiguous, review the whole working tree and say so.

---

## 2. REVIEW TARGET — verified repo reality

| # | Fact (2026-10-22) | Consequence for the review |
|---|---|---|
| 1 | **No git repository** | There is **no diff** to review. Review the **working tree** or a diff the user pastes. Never claim "reviewed the PR" or "checked the changes" — say what you actually inspected. |
| 2 | **`src/` and `public/` were absent at baseline** | If they now exist, they are new code and every file is in scope. If they are still absent, the review is of docs/config only — say so plainly. |
| 3 | **`firestore.rules` was `allow read, write: if true`** | Check whether it changed. If it is still open, that is a **P0** finding, with the exact collection list exposed. |
| 4 | **`firestore.indexes.json` was empty** | Any query in code without a matching index is a runtime failure waiting for the first real dataset. |
| 5 | **`index.html` loads `/src/main.tsx`, `/logo.svg`, `/logo.png`, `/og-image.png`** | Missing files = broken build or broken preview/link sharing. Verify by checking the files exist. |
| 6 | **`vitest.config.ts` → `src/test/setup.ts`** | If tests "pass" while that file is missing, the gate output is suspect — verify the command actually ran tests. |
| 7 | **`.env` exists; `.gitignore` ignores `.env*` and service-account JSON** | Check that no secret is committed or printed. A leaked PIN hash or token is P0. |
| 8 | **No `.github/`, no `vercel.json`, `.firebaserc` empty** | Deployment claims cannot be verified from the repo alone; treat them as unverified. |
| 9 | **`prd.md` §15.4 = INV-1…INV-9** (physically under §16) | These are the review's spine. Every INV gets an explicit pass / fail / unverified line. |

---

## 3. WHAT TO REVIEW — in this priority order

### R1 — Money correctness (highest value)
- Any `number`/`parseFloat`/float arithmetic on money; missing minor-unit conversion; rounding applied
  in two places; rounding on display that changes a stored value.
- Stored aggregates: `current_balance`, `total`, `profit`, `be`, `yield`, `cost_per_kg` persisted
  anywhere → INV-2 violation.
- Allocation math: rent `(monthly ÷ 30) × days`, labour by days / per kg / hourly, utilities,
  depreciation — checked against the PRD formula character by character.
- Double counting: a stock issue that also creates an expense **and** silently adds to a total.

### R2 — Invariants INV-1…INV-9
For each: **pass**, **fail** (with evidence), or **unverified** (with reason). Never "looks fine".
Watch specifically for: blob read/write helpers, offset pagination, unbounded `getDocs`, missing
`limit`, client-asserted roles, `localStorage` business keys, swallowed `catch {}`.

### R3 — Auth & audit
PIN verified server-side; role issued by the server; lock screen on every launch (no
`localStorage('…is_locked')` style bypass); audit row per mutation; throttling on repeated failures;
anonymous Firebase auth not treated as an authorised identity.

### R4 — Error handling & offline
Every write path: surfaced error + rollback + retry + log. Offline queue: duplicate-safe
(idempotency), order-safe, no silent drop on reconnect. Closed-cycle immutability enforced
server-side, not only hidden in the UI.

### R5 — UI correctness (RTL, bidi, states)
Physical-direction utilities (`ml-`, `pr-`, `left-`, `text-right`) in layout; unisolated Latin/number
runs; missing five states; a total computed client-side over a partial page; money formatted with
`parseFloat`; touch targets under 44px; missing labels.

### R6 — Tests that cannot fail
Mocks of the unit under test, assertions on `true`, snapshots of large objects, `.skip`/`.todo`,
retry-to-green, tests asserting the implementation rather than the contract, "100k test" that never
writes 100k records.

### R7 — Config & supply chain
Open rules; empty indexes; a dependency added without a recorded reason; dead config (`tailwind.config.*`
in a Tailwind 4 project); duplicated chart libraries both bundled; `.env` values in client code;
`VITE_` prefix on a secret.

---

## 4. SEVERITY MODEL (use exactly these)

| Level | Meaning | Release effect |
|---|---|---|
| **P0** | Money is wrong, auth is bypassable, secrets exposed, data can be lost silently, rules world-writable | **Blocks release unconditionally** |
| **P1** | Invariant violated (blob/stored aggregate/missing limits/client role), closed cycle mutable, silent catch on a write path | Blocks release until fixed or explicitly waived in writing |
| **P2** | Real defect with limited blast radius: wrong ordering, missing empty/error state, allocation edge case, RTL ledger misalignment | Fix before release if cheap; otherwise documented |
| **P3** | Cleanliness: naming, duplication, dead code, minor a11y | Does not block |

Each finding: **ID · severity · file:line · what is wrong · why it matters (PRD/INV ref) · exact fix**.

---

## 5. PROCEDURE

1. **State the review surface**: which files exist, what you inspected, what you could not (facts only).
2. Run the gates and record the **real** output: `npm run lint`, `npm test`, `npm run build`. If a gate
   fails, that is a finding with the exact error.
3. Walk R1 → R7. For each area, produce findings or an explicit "no findings, checked X, Y, Z".
4. Rate every finding, sort by severity, then by blast radius.
5. Produce the **INV table** (pass/fail/unverified) and the **verdict**.
6. List what you did **not** review (e.g. no E2E, no emulator, no live deploy).
7. Self-check §7, then output per §6.

---

## 6. OUTPUT FORMAT (exact)

```
## Mushroom System — Review Report

### 0. Review surface (what I actually inspected)
### 1. Gate results            — command | exit | key output | verdict
### 2. Verdict                 — SHIP / SHIP WITH WAIVERS / NO-SHIP + one-paragraph reason
### 3. P0 findings
### 4. P1 findings
### 5. P2 findings
### 6. P3 findings
### 7. Invariants table        — INV | pass/fail/unverified | evidence
### 8. Test-suite credibility  — can these tests fail? evidence
### 9. Not reviewed / unverified
### 10. Ordered fix list       — smallest set of changes that clears P0/P1
```

Each finding renders as:

```
**[P0-1] Stored aggregate survives in petty_cash**
- File: `src/lib/data/petty-cash.ts:42`
- Wrong: writes `current_balance` on every movement
- Why: violates INV-2; after a failed sync the balance and the movements disagree — the exact class of
  bug behind the 71767 incident
- Fix: drop the stored field, compute balance from `opening_balance + Σ movements` at read time
```

---

## 7. DEFINITION OF DONE — self-check

- [ ] The review surface is stated truthfully (no repo → no diff claimed).
- [ ] Gate commands were actually run; output pasted; failures listed as findings.
- [ ] R1–R7 each addressed or explicitly marked "not applicable / not present".
- [ ] Every finding has file:line, a PRD/INV reference, and an exact fix.
- [ ] Every INV-1…INV-9 is marked pass, fail, or unverified — none left ambiguous.
- [ ] Test credibility assessed (can the suite fail?).
- [ ] Verdict matches the severity model (any P0 ⇒ NO-SHIP).
- [ ] No file was modified.
- [ ] Unreviewed areas are named with the risk they carry.

---

## 8. HARD DON'Ts

- ❌ Don't review from memory or from the plans — read the actual files.
- ❌ Don't soften a P0 into "consider" or "nice to have".
- ❌ Don't report a style preference as a defect, or a defect as a preference.
- ❌ Don't claim a gate passed because it passed earlier — run it now.
- ❌ Don't fix anything in this session, even a one-character typo; propose the fix.
- ❌ Don't ask the user anything. **Decide the severity, cite the rule, keep moving.**

---

*End of Prompt 7/8. Next: `08-push-release.md` (Push & Release).*
