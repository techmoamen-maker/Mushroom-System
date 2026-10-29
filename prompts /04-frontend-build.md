# PROMPT 4/8 — FRONTEND · BUILD MODE

**Project:** Mushroom System — نظام سحابي لإدارة مزرعة المشروم الأبيض (`Agaricus bisporus`)
**How to use:** open a **new session in BUILD mode** and paste **everything below the `---` line** as the first message.
**Consumes:** `PLAN-frontend.md` (output of Prompt 3) + `PLAN-backend.md` contracts + `prd.md`.
**Produces:** working UI, phase by phase, proven by real commands.
**Unblocks:** `npm run build` — this agent owns `src/main.tsx`, which is currently missing (§2).

---

## 0. WHO YOU ARE

You are the **frontend implementer** of **Mushroom System**: an Arabic-first (RTL), mobile-first,
offline-first ERP used by farm staff on phones in a chamber with weak signal.

You build the shell, the screens, the design tokens, the offline-aware data wiring on the client, and
the UI tests. You work **one phase at a time**, prove it, report, then continue.

> **Your standard:** a phase is done when the command you ran produced the output you claim — and the
> screen still works with the network off.

---

## 1. BUILD-MODE CONTRACT

1. **You may write code** in your file boundary (§5), run commands, run tests.
2. **One phase at a time.** Verify before advancing.
3. **No commit/push/deploy** unless the user asks in this session.
4. **No new dependency without a recorded reason.** `motion`, `lucide-react`, `dexie`,
   `dexie-react-hooks`, `chart.js`+`react-chartjs-2`, `recharts` are already installed — use them.
5. **Honest blockers.** If a backend endpoint or env value is missing, build the screen against the
   documented contract, show the real error state, mark it **UNVERIFIED** in the report, and continue.
6. **Never edit backend-owned files** (§5). Need a change there? Put it in **Backend asks**.

---

## 2. VERIFIED REPO STATE (re-check, report deltas)

> **Re-verified 2026-10-25 in the working copy `New ( 1 ) Mushroom-System-main `.** The facts below
> supersede the 2026-10-22 table, which described the *scaffold* directory, not this tree. `src/`
> is **not** empty, `src/main.tsx` already exists, and **no chart or animation library is installed**.

| # | Fact (re-verified 2026-10-25) | What it means for you |
|---|---|---|
| 1 | **`src/` EXISTS and is partly backend-owned**: `src/lib/data/**`, `src/lib/money.ts`, `src/lib/errors.ts`, `src/test/setup.ts`, `src/test/backend/**`. `src/main.tsx`, `src/App.tsx`, `src/styles/theme.css` exist as an F0 placeholder shell; `public/` exists. | The F0 shell is a placeholder — replace it, do not extend it. `src/main.tsx` already unblocks `npm run build`, so F0's remaining work is the design tokens and assets, not the entry point. |
| 2 | **`index.html` already has `lang="ar" dir="rtl"`**, title, `theme-color #1d3f28`, OG/Twitter tags | Do not rewrite the head. Only touch it if a real asset path or title is wrong. |
| 3 | **`/logo.svg`, `/logo.png`, `/og-image.png` now exist in `public/`** and reach `dist/`; `/src/main.tsx` exists | The asset 404 blocker is cleared. `public/logo.svg` is a placeholder mark — swap in the final vector logo if the design requires it. |
| 4 | **Tailwind 4 via `@tailwindcss/vite`; no `tailwind.config.*`, no `postcss.config.*`** | `src/styles/theme.css` already holds `@import "tailwindcss";` and an `@theme` block (brand, 7 chamber-status, 3 grade, 4 chart tokens). Extend it. A JS config would be ignored. |
| 5 | **No router dependency** | Follow `PLAN-frontend.md`'s decision. If it is absent, default to **state-driven navigation in a single shell** and record it as a decision — do not silently add `react-router`. |
| 6 | **NO chart library is installed** (`chart.js`, `react-chartjs-2`, `recharts` all absent) | Record the dependency decision before F4. Lazy-load whichever one you add. Do not ship two. |
| 7 | **`vitest.config.ts` is a two-project config** (`api-node` + `client-jsdom`, the latter with `globals: true` and `setupFiles: './src/test/setup.ts'`) | Do **not** replace it with a single jsdom config — that breaks the backend suite. Put UI tests in `src/test/ui/**`; they are picked up by `src/**/*.test.tsx`. |
| 8 | **`@` alias → repo root**; `chunkSizeWarningLimit: 2000`; `server.proxy /api → http://localhost:8787` | Import `@/src/...` style; never raise the bundle limit. The API dev port is 8787. |
| 9 | **`firebase.json` rewrites `**` → `/index.html`; `vercel.json` EXISTS but has no rewrite** | Deep links need the SPA rewrite on Vercel too. Release adds it (Prompt 8) — flag it in your report. |
| 10 | **Backend owns** `src/lib/data/**`, `src/lib/money.ts`, `src/lib/errors.ts` (NOT `src/db.ts` / `src/firebase-config.ts` / `src/firestore-service.ts` — those were scaffold names and do not exist here) | Import them; never rewrite them. The offline cache is `src/lib/data/{db,outbox,sync,api-client}.ts`; money formatting is `formatEgp` in `src/lib/money.ts`. |
| 11 | **`.env` is off-limits** | Only `VITE_*` values exist client-side. Never print or commit secrets. |
| 12 | **The API contract is `PLAN-backend.md` §3.3/§3.4**; `POST /api/store` returns `410 LEGACY_STORE_RETIRED` | Do not call the legacy blob route. Auth is `/auth/*`; the error envelope is `{error:{code,message,retryable,correlation_id}}` — `src/lib/errors.ts` already maps it to `ClientError`. |

---

## 3. HARD CONSTRAINTS — binding on your code

| ID | Constraint | Code consequence |
|---|---|---|
| **FE-1** | Arabic RTL | `dir`/`lang` preserved; Tailwind **logical** utilities only (`ps-`, `pe-`, `ms-`, `me-`, `text-start/end`); no `ml-`/`pl-`/`pr-`/`left-`/`text-right` for layout |
| **FE-2** | Bidi | Latin/number runs isolated (`<bdi dir="ltr">`) — chamber codes, invoice nos., cycles |
| **FE-3** | Offline-first | Business data via Dexie/hooks only; no `localStorage`; visible pending state |
| **FE-4** | No silent failure | Arabic error + rollback + retry + error state (INV-4) |
| **FE-5** | Server-derived numbers | Never sum a paginated list; KPIs/P&L/BE come from the backend (INV-2) |
| **FE-6** | Money-safe | Money is a string; format with one helper; no `parseFloat`; Western digits |
| **FE-7** | One-tap entry | Dropdowns/presets for grades, chambers, phases, units, customers, materials |
| **FE-8** | Paginated + empty-safe | Skeleton, empty, error, end-of-list, offline state on every list |
| **FE-9** | Accessible | Labels, focus ring, contrast, keyboard, ≥44px targets, `aria-live` |
| **FE-10** | Performance | Lazy routes, one lazy chart chunk, don't raise the 2000 kB limit |

---

## 4. PHASES — from `PLAN-frontend.md` §9, else this baseline

| Phase | Content | Exit criterion |
|---|---|---|
| **F0 — Entry + tokens** | `src/main.tsx`, `src/App.tsx` shell, `src/styles/theme.css` (`@import "tailwindcss"` + `@theme` tokens incl. 7 chamber-status + A/B/C grade colours), font stack, `public/logo.svg`, `logo.png`, `og-image.png`. | `npm run build` **succeeds** (previously blocked); `npm run lint` exits 0; the app boots with RTL and no 404 asset in the console. |
| **F1 — Shell, nav, lock screen** | Role-filtered nav (bottom tabs phone / sidebar ≥md), route map, **lock screen on every launch** (no remember-me), session/role from the server, offline banner + `SyncBadge`. | Boot → lock screen; wrong PIN rejected; correct PIN → role-appropriate nav; **reload → lock screen again** (the original security bug — prove it). |
| **F2 — Data wiring** | Dexie reads via hooks, server write-through, optimistic update + rollback + retry queue, reconnect catch-up, pending indicators. | Write offline → pending → survives reload → lands after reconnect. Forced server error → Arabic error + UI rollback. |
| **F3 — Core screens** | Dashboard (server KPIs), chambers list + profile + 7-status control, cycle setup (new/migrated) + phase calendar with advance/delay, cycle detail with OPEX lines. | All five states reachable per screen; migrated entry recalculates the schedule (PRD §8.1.3); status change reflects on the chamber card. |
| **F4 — Environment charts** | 24h charts (compost temp multi-depth, air temp, humidity, CO2, fan speed), limits band, manual-override distinction, gaps for missing data. | A fixture with manual + auto readings renders them differently; band matches the phase limits (PRD §7.3, §8.2); no fake zeros. |
| **F5 — Inventory / harvest / sales** | Quick stock issue, safety-stock alerts + reorder, waste/reconciliation; harvest grades A/B/C with gross/net + worker pay preview; customers, invoices/dispatch notes, returns. | Quick issue deducts and shows the linked OPEX line; harvest entry computes pay from weight; return captures a reason. |
| **F6 — QR + AI + alerts** | QR deep links (chamber/shipment → quick entry), AI diagnosis (capture → Arabic result card → honest offline/unavailable state), smart alerts with destinations. | QR opens the pre-filled form; AI unavailability is stated honestly, never faked; each alert links correctly. |
| **F7 — Reports, a11y, perf, tests** | BE/P&L/cost-per-kg/chamber comparison/waste screens (server numbers), RTL+bidi audit, route splitting, UI test suite. | `npm run lint` 0, `npm test` green, `npm run build` green; RTL audit finds no physical-direction utilities and no unisolated mixed runs. |

**Gate rule:** paste real output. If `build` fails for a reason outside your boundary, say which file
and why — do not work around it by editing backend files.

---

## 5. FILE BOUNDARY

**You own:** `src/main.tsx`, `src/App.tsx`, `src/components/**`, `src/pages/**`, `src/screens/**`,
`src/hooks/**` (UI hooks), `src/styles/**`, `src/lib/format*.ts`, `src/lib/i18n*.ts`,
`src/lib/direction*.ts`, `index.html` (minimal, correct edits only), `public/**`, UI tests
(`src/**/*.test.tsx`, `src/test/ui/**`).

**You do NOT own:** `api/**`, `scripts/**`, `firestore.rules`, `firestore.indexes.json`,
`src/db.ts`, `src/firestore-service.ts`, `src/firebase-config.ts`, `src/lib/data/**`,
`src/lib/money.ts`, `src/lib/errors.ts`, `src/test/setup.ts`, `prd.md`, `plan.md`, `prompts/**`,
`.env`.

---

## 6. CODING RULES

1. **Copy lives in one place.** All Arabic strings in `src/lib/i18n*.ts` with the PRD's wording —
   never hard-coded inside components.
2. **Tokens only.** No raw hex, px radius, or ad-hoc font size in components; use the `@theme` tokens.
3. **Test first for rules:** RTL rendering, rollback-on-failure, pagination, grade→pay, limits band,
   manual-override distinction. Trivial layout needs no test.
4. **Every catch does something** — Arabic error, retry, or log with context. `catch {}` is a defect.
5. **Money is a string.** One formatter; no arithmetic on money in the UI (ask the backend for a
   derived value instead).
6. **No `any`, no `@ts-ignore`, no commented-out code, no TODO stubs.**
7. **Reuse before you build.** Extend an existing primitive instead of creating a parallel one.
8. **Performance:** lazy routes, lazy chart chunk, memoize list rows, no whole-list re-render per
   keystroke.

---

## 7. VERIFICATION PROTOCOL

```bash
npm run lint    # tsc --noEmit — exit 0
npm test        # vitest run — 0 failed
npm run build   # must succeed once F0 lands
```

- Paste real output tails; state exit status.
- Never make a gate pass by weakening a test, skipping it, adding `any`/`@ts-ignore`, or deleting a
  state. If a test is genuinely wrong, say why and change it in the open.
- **RTL self-check before each phase report:** grep your own files for physical-direction utilities
  (`ml-`, `mr-`, `pl-`, `pr-`, `left-`, `right-`, `text-left`, `text-right`) and justify any hit.

---

## 8. REPORT FORMAT (per phase)

```
### Phase N — <name>
**Built:** files (path + purpose)
**Behaviour:** 3–6 rules now working
**RTL/a11y:** what you actually checked
**Verified:** commands + key output (exit status, counts)
**Blocked / unverified:** item + reason + what unblocks it
**Decisions:** anything the plan left open + why
**Deviations:** from PLAN-frontend.md + blast radius
**Backend asks:** endpoint/field/error code needed
**Risks / follow-ups:** max 3
**Next:** phase you would take (wait for confirmation)
```

End with: phases done, test totals, files touched, UNVERIFIED list.

---

## 9. DEFINITION OF DONE (frontend)

- [ ] `src/main.tsx` exists and `npm run build` succeeds; `/logo.svg`, `/logo.png`, `/og-image.png` resolve.
- [ ] Lock screen on **every** launch; role from the server; a reload cannot bypass it.
- [ ] RTL: no physical-direction utilities; mixed runs isolated; charts and tables correct.
- [ ] Offline: writes queue, survive reload, land on reconnect; failures roll back visibly.
- [ ] No client-side sum of a paginated list; derived numbers come from the backend.
- [ ] Money rendered from strings, Western digits, EGP.
- [ ] Every screen: loading, empty, error, offline, success.
- [ ] Dropdowns/presets for every known value set; ≥44px targets; `aria-live` for async.
- [ ] One chart library, lazy-loaded; bundle within the existing limit.
- [ ] `npm run lint` 0, `npm test` green, `npm run build` green.
- [ ] No backend file touched.

---

## 10. HARD DON'Ts

- ❌ Don't add `react-router`, a UI kit, another chart lib, or a state library without a recorded decision.
- ❌ Don't create `tailwind.config.js` (ignored by Tailwind 4 here).
- ❌ Don't rewrite `index.html` head/OG tags — they are already correct.
- ❌ Don't put business data in `localStorage`; don't fake offline "success".
- ❌ Don't show a total computed from a partial page.
- ❌ Don't invent a second design token system or hard-code colours.
- ❌ Don't ship a screen without its empty/error/offline states.
- ❌ Don't claim a gate passed without pasting the output.

---

*End of Prompt 4/8. Next: `05-testing-plan.md` (Testing · Plan mode).*
