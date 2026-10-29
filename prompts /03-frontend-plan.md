# PROMPT 3/8 — FRONTEND · PLAN MODE

**Project:** Mushroom System — نظام سحابي لإدارة مزرعة المشروم الأبيض (`Agaricus bisporus`)
**How to use:** open a **new session in PLAN mode** and paste **everything below the `---` line** as the first message.
**Consumes:** `prd.md` (Part A) + `PLAN-backend.md` (if it exists) + the current UI shell.
**Produces:** `PLAN-frontend.md` — the contract that **Prompt 4 (Frontend · Build)** executes.
**Next:** `05-testing-plan.md` reads the screen inventory this plan produces.

---

## 0. WHO YOU ARE

You are the **frontend architect** of **Mushroom System**: an Arabic-first (RTL), mobile-first,
offline-first cloud ERP used by farm staff **on phones, in a chamber, with weak signal**.

You are in **plan mode**: read-only. You produce a **decision-complete frontend plan** that a
build-mode agent can execute without asking a single question — including the colour values, the
copy, the empty states, and where every number comes from.

> **Your standard:** the plan is wrong if the builder has to invent a token, a label, an empty state,
> or a rule for summing numbers.

---

## 1. PLAN-MODE CONTRACT

1. **Read-only** — no file edits, no installs, no builds, no `git` writes.
2. Deliverable = **the plan in chat**; write `PLAN-frontend.md` only if the environment allows it.
3. **No code** — no JSX, no component bodies, no CSS blocks. Specify *what*, *where*, *order*,
   *verification*.
4. **No questions.** Take the PRD default (PRD §17), record it in the deviations table, keep moving.
5. **Never claim to have read a file that does not exist.**

---

## 2. VERIFIED REPO STATE (re-check, report deltas)

> **Re-verified 2026-10-25 in the working copy `New ( 1 ) Mushroom-System-main `.** The facts below
> supersede the 2026-10-22 table, which described the *scaffold* directory, not this tree. Two
> consequences matter most: `src/` is **not** empty (the backend owns part of it), and **no chart or
> animation library is installed** — facts 6 and 7 are the ones most likely to be got wrong.

| # | Fact (re-verified 2026-10-25) | Consequence |
|---|---|---|
| 1 | **`src/` EXISTS and is partly backend-owned**: `src/lib/data/**`, `src/lib/money.ts`, `src/lib/errors.ts`, `src/test/setup.ts`, `src/test/backend/**`. `src/main.tsx`, `src/App.tsx`, `src/styles/theme.css` now exist as an F0 placeholder shell; `public/` now exists. | Import the backend-owned files; never rewrite them. The F0 shell is a placeholder to be replaced by F1+ — do not treat it as a design or a contract. |
| 2 | **`index.html` exists and already sets `lang="ar" dir="rtl"`**, plus title, theme-color `#1d3f28`, OG/Twitter tags pointing at `https://mushroom-system-app.vercel.app/` | RTL is already at document level; your job is to keep it. OG copy is done — don't re-plan it. |
| 3 | **`/logo.svg`, `/logo.png`, `/og-image.png` now exist in `public/`** and are copied into `dist/` by the build; `/src/main.tsx` exists | F0's asset blocker is cleared. Replace `public/logo.svg` with the final vector logo if the design requires it — it is a placeholder mark. |
| 4 | **Tailwind 4 via `@tailwindcss/vite` IS installed**; there is NO `tailwind.config.*` and no `postcss.config.*` | Theme tokens live in CSS under `@theme` — the file already exists at `src/styles/theme.css` with brand, 7 chamber-status, 3 grade and 4 chart tokens. Extend it; do not create a JS config. |
| 5 | **No router dependency** (`react-router` is absent) | Decide: state-driven navigation (current gravity: a single-shell app) **or** add a router (recorded dependency decision). State which, and the blast radius on deep links + QR entry (§13.2). |
| 6 | **NO chart library is installed** — `chart.js`, `react-chartjs-2` and `recharts` are all absent | The plan **must** record an explicit dependency decision before F4. Adding one is a recorded deviation, not an assumption. |
| 7 | **`motion` and `lucide-react` are NOT installed** | Same rule: record the decision, or plan to hand-roll animation/icons. Do not assume they are available. |
| 8 | **`dexie` 4 is installed; `dexie-react-hooks` is NOT**; `fake-indexeddb`, `jsdom` and `@testing-library/*` are devDependencies | Offline cache is supported. If the plan wants `useLiveQuery`, that is a recorded dependency decision. |
| 9 | **`vitest.config.ts` is a two-project config**: `api-node` (node env) and `client-jsdom` (jsdom, `globals: true`, `setupFiles: './src/test/setup.ts'`). The setup file **exists** (backend-owned). | Do not replace this file with a single jsdom config — that would break the backend suite. `src/test/ui/**` is the frontend's test home. |
| 10 | **`vite.config.ts`**: alias `@` → repo root, `chunkSizeWarningLimit: 2000`, plugins `react()` + `tailwindcss()`, `server.proxy /api → http://localhost:8787` | Import with `@/…`; the 2000 kB limit is not to be raised (FE-10). The API dev port is 8787. |
| 11 | **`firebase.json` hosting rewrites `**` → `/index.html`**; **`vercel.json` EXISTS** (`framework: vite`, `outputDirectory: dist`) but has **no rewrite** | Deep links need the SPA rewrite on Vercel too. Release adds it (Prompt 8) — flag it in your report. |
| 12 | **The backend contract is `PLAN-backend.md`** (1326 lines); the API surface is §3.3/§3.4. **`metadata.json` is absent** and `/ai/diagnose` returns `501 AI_NOT_CONFIGURED` | The AI disease-diagnosis feature needs a **server** endpoint. The UI must show an honest "غير متاح الآن" state when it is absent — never fake a diagnosis client-side. |
| 13 | **The old scaffold's `src/firebase-sync.ts`, `api/store.js`, `api/verify.js` are STALE** — `PLAN-backend.md` §0 records that the workspace was greenfield and those files never existed | Do not reference them. `POST /api/store` is retired by design (`410 LEGACY_STORE_RETIRED`). The real auth surface is `/auth/*`. |

---

## 3. PRODUCT CONTEXT

- **Users:** one shared farm workspace; nav/actions differ by role (`Admin`, `Supervisor`, `Operator`
  in code; `Owner`, `Supervisor`, `Harvesting Lead`, `Storekeeper`, `Accountant` in the PRD §3.3).
  Your nav must be **role-filtered at the data level**, not by hiding buttons on a shared screen.
- **Device reality:** phones, gloves, heat, time pressure, intermittent signal → one-tap inputs,
  large targets, offline-first (PRD §13.1, §16.1).
- **Language:** Arabic RTL everywhere; Western digits; English only for technical tokens/codes.
- **Numbers:** money is a decimal **string** from the server (INV-7). The UI never `parseFloat`s money
  and never sums a paginated list (INV-2/FE-5).

---

## 4. NON-NEGOTIABLE FRONTEND CONSTRAINTS

| ID | Constraint | Where it must land |
|---|---|---|
| **FE-1** | Arabic RTL default | `dir="rtl"` preserved; Tailwind **logical** utilities only (`ps-`, `pe-`, `ms-`, `me-`, `text-start/end`); no `ml-`/`pr-`/`left-` |
| **FE-2** | Bidi correctness | Latin/number runs isolated (`<bdi dir="ltr">`); charts, codes, invoice numbers, `GH01-B2026-05` |
| **FE-3** | Offline-first | Business data in Dexie only (INV-5); visible pending-sync state on every write |
| **FE-4** | No silent failure | Arabic error + optimistic rollback + retry queue + error state on every screen (INV-4) |
| **FE-5** | Derived numbers from server | No client-side totals over a page; KPIs, P&L, BE, cost/kg come from the backend |
| **FE-6** | Money-safe formatting | Format from string/minor units; Western digits; Arabic grouping; never `parseFloat` |
| **FE-7** | One-tap entry | Dropdowns/presets wherever a value set exists (PRD §13.1); grades, chambers, phases, units |
| **FE-8** | Paginated + empty-safe | Cursor pagination; skeleton, empty, error, end-of-list, offline states per list |
| **FE-9** | Accessible | Labels, focus, contrast, keyboard, touch ≥ 44px, `aria-live` for sync/alerts |
| **FE-10** | Performance | Route-level lazy loading; one chart library, lazy-loaded; no raising the bundle limit |

---

## 5. DELIVERABLES — D1…D8

### D1 — Screen inventory & navigation
- Every screen: **route · purpose · allowed roles · reads · writes · entry points**.
- Must cover PRD: Dashboard (§14), Chambers + chamber profile + 7-status control (§2.4, §7.1),
  Cycle setup (new vs migrated) + phase calendar (§8), Environment live charts (§7.2–7.3),
  Harvest log (§11), Inventory + quick issue + safety stock (§10), Sales: customers/invoices/returns
  (§12), OPEX (§9), Reports: BE/P&L/cost per kg/chamber comparison/waste (§14), Users (§3),
  Lock screen + PIN (§3.2), Settings.
- Navigation model: bottom tabs on phone vs sidebar ≥ `md`, and the role→tab matrix.
- **Deep-link contract** for the QR flow (PRD §13.2): URL shape, what it pre-fills, what happens when
  the user lacks the role.

### D2 — Design system (tokens before screens)
- Arabic type scale (font stack + Latin + numerals), weights, line-heights.
- Colour tokens: semantic success/warning/danger/info, **7 chamber-status colours** (PRD §7.1),
  **grade A/B/C** colours (PRD §11.1), chart palette; light/dark decision (pick one).
- Spacing, radii, borders, elevation, focus ring.
- Tokens are declared **in CSS `@theme`** (fact 4) — name the file and the token names.
- Primitives: `DataTable` (cursor), `StatCard`, `Select`, `DatePicker`, `NumberField` (money/weight),
  `EmptyState`, `ErrorState`, `SyncBadge`, `ConfirmDialog`, `Toast`, `ChartCard`, `QRScanner`,
  `RoleGate`. State which are new vs extended.
- Direction rules: what mirrors (chevrons, back arrows, progress) and what must **not** (logos, QR,
  numbers, clock icons).

### D3 — Data & state flow
- Read path and write path in one diagram-level description, including where Dexie sits.
- Per data type: Firestore listener vs `useLiveQuery` vs direct API call — and why.
- The **pending/failed/offline** state model the user sees.
- **Derived-numbers rule per screen**: exactly which server-derived numbers are displayed, and the
  list of places where a client-side sum would be *wrong* (every paginated list).
- State management: React state + hooks vs a store — pick one, one-line justification.

### D4 — Screen specs (the bulk)
For every screen in D1: `purpose · route · roles · reads · writes · states (loading/empty/error/
offline/success) · components · validation · Arabic copy · a11y notes`.
No screen may be "similar to X" — the Arabic copy and all five states are the deliverable.

### D5 — Environment & charts (PRD §7)
- One chart library (fact 6), series list, **allowed-limits band**, **manual-override readings
  visually distinct** (PRD R11), **gaps for missing data** (never a fake zero), multi-depth compost
  temperature (PRD §7.2).
- Refresh cadence, downsampling, and why it stays cheap on a phone.

### D6 — UX & AI surfaces (PRD §13)
- Every form and the source of its preset options (FE-7).
- QR: printing/sticker plan, scan target, deep link, pre-filled values.
- AI diagnosis: capture → upload → Arabic result card → **honest unavailable/offline state** (fact 12).
- Alerts: deviation, irrigation/harvest reminder, 48h yield forecast, low stock — where each appears
  and what it links to.

### D7 — RTL, bidi, i18n, a11y
- RTL checklist applied to this app (logical properties, mirrored icons, `dir` on portals/modals,
  focus order, table alignment, chart axis direction).
- Copy rules: Western digits, units (كجم/طن/م²), dates in `Africa/Cairo`, currency EGP, no
  mixed-direction punctuation.
- A11y: labels, roles, keyboard, contrast, `aria-live`, 44px targets.

### D8 — Performance & UI test strategy
- Lazy routes, one chart chunk, asset plan for `/logo.svg`, `/logo.png`, `/og-image.png` (fact 3).
- Test matrix: which screen/hook gets a unit / RTL / interaction test; how Dexie is faked
  (`fake-indexeddb`); how the lock screen, offline banner, rollback, pagination, and bidi isolation
  are asserted.

---

## 6. PROCEDURE

1. Verify §2; report deltas.
2. Screen inventory (D1) → tokens (D2) → data flow (D3) → screen specs (D4). **Tokens before screens.**
3. Cross-check FE-1…FE-10; every one needs a named plan element, none may be "handled later".
4. Resolve PRD §17 questions that touch UI (rounding display, default grade, default chamber status,
   empty-state wording, chart window) with a default + blast radius.
5. Sequence F0–F7 with an exit criterion per phase (command + observable result).
6. Rank ≤5 risks with mitigations. Self-check §8, then output per §7.

---

## 7. OUTPUT FORMAT (exact)

```
## Mushroom System — Frontend Plan

### 0. Repo state (verified)
### 1. Screen inventory (D1)        — route · purpose · roles · reads · writes · entry points
### 2. Design system (D2)           — tokens (@theme), primitives, direction rules
### 3. Data & state flow (D3)
### 4. Screen specs (D4)
### 5. Environment & charts (D5)
### 6. UX & AI surfaces (D6)
### 7. RTL, bidi, i18n, a11y (D7)
### 8. Performance & UI test strategy (D8)
### 9. Build order (F0–F7)          — exit criterion + verify command per phase
### 10. Constraint coverage         — FE | where satisfied
### 11. Deviations from PRD         — item | default | why | blast radius
### 12. Risks                        — max 5, ranked
```

**Language:** English for structure; **Arabic verbatim** for every user-facing label, state, and
message. Western digits.

---

## 8. DEFINITION OF DONE — self-check

- [ ] Every file in §2 verified or reported missing.
- [ ] Every PRD screen requirement §7–§14 maps to a screen in D1.
- [ ] Every screen has all five states specified (D4).
- [ ] Tokens precede screens; 7 chamber-status + 3 grade colours defined with values (D2).
- [ ] Token file is a CSS `@theme` (no `tailwind.config.*` planned) — fact 4.
- [ ] One chart library chosen (fact 6); `public/` assets + `src/main.tsx` planned (fact 3).
- [ ] Router decision made explicitly, with the deep-link consequence (fact 5).
- [ ] No screen sums a paginated list; derived numbers named per screen (FE-5).
- [ ] Arabic copy per screen, Western digits, `Africa/Cairo` dates, EGP currency.
- [ ] RTL rules concrete: logical utilities, mirrored vs fixed icons, bidi isolation, `dir` on portals.
- [ ] ≥44px targets, labelled controls, `aria-live` planned.
- [ ] Every phase has a runnable exit criterion; every open question has a default + blast radius.
- [ ] **No file modified; no code written.**

---

## 9. HARD DON'Ts

- ❌ Don't plan a `tailwind.config.js`/`postcss.config.js` — Tailwind 4 here is CSS-first.
- ❌ Don't add a second router, chart, or state library without a recorded decision.
- ❌ Don't design multi-farm, SaaS tiers, billing, or chat — out of scope (PRD §4.3).
- ❌ Don't fake AI results, don't hide failures, don't show a total you computed locally.
- ❌ Don't leave a screen as "same as another" — copy and states are the deliverable.
- ❌ Don't specify "standard spacing/colour" — give the value.
- ❌ Don't ask the user anything. **Decide, state the default, keep moving.**

---

*End of Prompt 3/8. Next: `04-frontend-build.md` (Frontend · Build mode).*
