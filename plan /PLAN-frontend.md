# PLAN-frontend.md — Mushroom System Frontend Plan

**Project:** Mushroom System — نظام سحابي لإدارة مزرعة المشروم الأبيض (*Agaricus bisporus*)
**Produced by:** Prompt 3/8 (Frontend · Plan), 2026-10-27. Repo state re-verified by an explorer pass over the working tree before writing.
**Consumes:** `prd.md` (Part A) · `PLAN-backend.md` (1326 lines) · current F0 shell.
**Feeds:** `04-frontend-build.md` (executes §9 order) · `05-testing-plan.md` (reads §1 screen inventory).
**Contract:** decision-complete. A builder must never invent a token, a label, an empty state, or a summing rule.

## Mushroom System — Frontend Plan

### 0. Repo state (verified)

All 13 facts of `prompts /03-frontend-plan.md` §2 re-checked on 2026-10-27 against this tree. **13/13 CONFIRMED**, with three deltas and two premise corrections that this plan resolves explicitly:

| # | Verified fact | Consequence adopted here |
|---|---|---|
| 1 | `src/` partly backend-owned (`src/lib/data/**`, `src/lib/money.ts`, `src/lib/errors.ts`, `src/test/setup.ts`, `src/test/backend/**`); F0 shell `src/main.tsx`, `src/App.tsx`, `src/styles/theme.css`, `public/` exist | Import backend files, never rewrite. F0 shell is replaced from F1 on. |
| 2 | `index.html` has `lang="ar" dir="rtl"`, theme-color `#1d3f28`, OG/Twitter tags | RTL kept; OG not re-planned. |
| 3 | `public/logo.svg`, `logo.png`, `og-image.png` exist | Assets usable now; `logo.svg` is a placeholder mark, swappable in F7 without code change. |
| 4 | Tailwind 4 via `@tailwindcss/vite`; **no** `tailwind.config.*` / `postcss.config.*`; `src/styles/theme.css` has brand/7-chamber/3-grade/4-chart `@theme` tokens | All new tokens are CSS `@theme` entries in the same file (D2). No JS config planned. |
| 4a | **DELTA:** theme chamber tokens are named `empty/prep/spawn-run/case/pinning/harvest/rest` but the code enum is `CHAMBER_STATES = idle, sanitation, incubation, casing, cropping, steam_out, maintenance` (`src/lib/data/schema/conventions.ts:34-42`) | Rename tokens to state names with a published mapping (§2.2). Recorded deviation D-3. |
| 5 | No router installed | **Decision: add `react-router-dom`** (§2.5 DEV-1) — QR deep links (§1.4) are a PRD requirement a URL-less shell can't meet. |
| 6 | No chart library installed | **Decision: add `recharts`** lazy-loaded (§5, DEV-2). |
| 7 | `motion` / `lucide-react` not installed | **Decision: add `lucide-react`; do NOT add `motion`** — CSS keyframes in `theme.css` only (DEV-3, DEV-4). |
| 8 | `dexie` 4 installed; `dexie-react-hooks` NOT | **Decision: add `dexie-react-hooks`** (same package family, `liveQuery` is the read path, §3) (DEV-5). |
| 9 | `vitest.config.ts` two-project (`api-node` + `client-jsdom`, `globals:true`, setup `src/test/setup.ts` with `fake-indexeddb/auto`) | Kept untouched. `src/test/ui/**` is the frontend test home (currently only `smoke.test.tsx`). |
| 10 | `vite.config.ts`: alias `@` → **repo root** (imports written `@/src/...`), `chunkSizeWarningLimit: 2000`, dev server :3000 proxy `/api` → `:8787` | Import style `@/src/...`. Bundle limit never raised (FE-10). |
| 11 | `firebase.json` rewrites `**` → `/index.html`; `vercel.json` exists (`framework: vite`, `outputDirectory: dist`) **without** a rewrite | Deep links work on Firebase today; Vercel rewrite flagged for Prompt 8 (DEV-11). |
| 12 | `metadata.json` absent; `POST /ai/diagnose` exists but always throws `AI_NOT_CONFIGURED` → **501** — *behind the `ai.diagnose` permission gate: unauthorized callers get 401/403 first* | AI UI has three honest states: unauthorized → never shown (role-gated); authorized → «غير متاح الآن» card on 501; offline → «لا يوجد اتصال» (D6). |
| 13 | Stale files absent (`src/firebase-sync.ts`, `api/store.js`, `api/verify.js`); `POST /api/store` → `410 LEGACY_STORE_RETIRED` | Never referenced. Real auth is `/auth/*`. |
| — | **PREMISE CORRECTION (roles):** implemented roles are 5 — `owner · supervisor · harvesting_lead · storekeeper · accountant` (`conventions.ts:15`); login returns `permissions[]`. Prompt §3's "Admin/Supervisor/Operator" is stale. | Nav filtered by `permissions[]` strings, not role-name button hiding (§1.3). |
| — | **PREMISE CORRECTION (money):** code treats money as **integer piastres** (`formatEgp`, `parseEgpToPiastres`, `lineValuePiastres`, `_piastres` fields). Prompt §3's "decimal string (INV-7)" mismatches code. | Code is authoritative: UI formats/stores integers via `src/lib/money.ts`, never `parseFloat`, never float math (FE-6). |

Backend contract in force: base path `/api`; envelope `{data}` / `{error:{code,message,retryable,correlation_id,details?}}`; writes carry `Idempotency-Key` (auto-UUID by `ApiClient`), updates/deletes carry `If-Match: "<rev>"` → `409 CONFLICT_VERSION`; lists cursor-paginated (`next_cursor`); sync cursor = **server time** (`SERVER_TIME_KEY` in Dexie `meta`), never device clock. Token is memory-only in `ApiClient` — every cold open lands on the lock screen (PRD §3.2 requirement, kept).

### 1. Screen inventory (D1)

#### 1.1 Routes

Route table: `route · purpose · entry points · reads (API) · writes (API, via outbox)`. Roles column = required permission strings from `permissions[]` (canonical list = `api/lib/permissions.ts`, mirrored at runtime; none invented). "Any staff" = holds any read permission for that collection.

| # | Route | Purpose | Roles / gate | Reads | Writes | Entry points |
|---|---|---|---|---|---|---|
| 1 | `/lock` | PIN unlock every app open (server-verified) | none (public) | `GET /auth/users` (picker), `POST /auth/login` | — | Cold open, token expiry, 401 anywhere |
| 2 | `/` | Dashboard: 6 server KPIs + alerts + chamber strip | `dashboard.*` read (any) | `GET /dashboard/kpis`, `GET /alerts`, cached `chambers`,`cycles` | — | App launch, tab «الرئيسية» |
| 3 | `/chambers` | Chamber board: every chamber, status chip, active cycle | any | cached `chambers`,`cycles`,`greenhouses` | — | Tab «الصوبات», dashboard strip tap |
| 4 | `/chambers/:code` | Chamber profile: live env chart, current cycle card, phase control, manual readings | `chambers.read`, `telemetry.manual`, `cycles.phase` | `GET /chambers/by-code/:code`, `GET /chambers/:id/telemetry`, `GET /cycles/:id/schedule` | `POST /telemetry/manual`, `POST /cycles/:id/phase` | list tap, QR `/r/c/:code` |
| 5 | `/cycles` | Cycle list (active + closed), filter by chamber/phase | `cycles.read` | cached `cycles` | — | tab «الدورات» via More |
| 6 | `/cycles/new` | New cycle setup (spawn date, chamber, compost, variety) | `cycles.create` | cached `chambers`,`varieties` | `POST /cycles` | «+ دورة جديدة» on `/cycles` |
| 7 | `/cycles/:id` | Cycle profile: phase calendar (§8.2), actual vs planned, amendments | `cycles.read` | `GET /cycles/:id/schedule`, cached `production`,`operational-logs` | `POST /cycles/:id/close`, `POST /cycles/:id/amend` (owner) | list tap, QR `/r/b/:batchId` |
| 8 | `/cycles/:id/migrate` | Migrate existing batch into system (backfill setup fields) | `cycles.create` | `GET /cycles/by-batch/:batchId` | `PATCH /cycles/:id` | owner banner on `/cycles/:id` of legacy batch |
| 9 | `/harvest` | Daily harvest log: one-tap multi-row entry (≤50 rows) | `production.create` (owner, supervisor, harvesting_lead) | cached `chambers`,`cycles`,`employees` | `POST /production/bulk` | tab «القطف», chamber profile CTA |
| 10 | `/harvest/history` | Recent harvest rows + waste entries | `production.read` | cached `production`,`waste-logs` | `POST /waste-logs` (CRUD) | link on `/harvest` |
| 11 | `/inventory` | Items list with safety-stock state + reorder alerts | `inventory.read` | `GET /inventory/alerts`, cached `inventory-items` | — | tab «المخزن» via More |
| 12 | `/inventory/issue` | Quick stock issue (one item, one tap-to-pick) | `inventory.issue` | cached `inventory-items` | `POST /inventory/issue` | button per item row, More sheet |
| 13 | `/inventory/receive` | Stock receive | `inventory.receive` | cached `inventory-items`,`suppliers` | `POST /inventory/receive` | More sheet |
| 14 | `/inventory/item/:id` | Item profile: balance, movements, adjust/waste | `inventory.read` | cached `inventory-movements` | `POST /inventory/adjust`, `POST /inventory/waste` | row tap |
| 15 | `/sales` | Invoices list (cursor-paginated) + create | `sales.read` | cached `transactions` | — | tab «المبيعات» via More |
| 16 | `/sales/new` | Invoice builder: customer → lines → payment terms | `sales.create` | cached `customers`,`price-list-items` + live `GET /customers/:id` balance | `POST /invoices` | «+ فاتورة» on `/sales` |
| 17 | `/sales/invoices/:id` | Invoice detail: lines, payments, returns | `sales.read` | cached `transactions`,`payments` | `POST /invoices/:id/payments`, `POST /transactions/:id/return`, `PATCH/DELETE /invoices/:id` (draft/void) | row tap |
| 18 | `/sales/customers` | Customer directory + credit state | `sales.read` | cached `customers` | `POST /customers`, `PATCH /customers/:id` | More sheet, invoice screen |
| 19 | `/expenses` | OPEX list + entry (materials, labor, utilities, rent, maintenance) | `expenses.create` (any for entry; approval only `expenses.approve`) | cached `expenses`,`petty-cash` | `POST /expenses` (CRUD), `POST /expenses/:id/approve`, `GET /petty-cash/:id/balance` | More sheet |
| 20 | `/reports` | Reports hub: BE / P&L / cost per kg / chamber comparison / waste analysis | `reports.financial` (owner, accountant) | route into per-cycle endpoints | — | tab «التقارير» |
| 21 | `/reports/pl/:cycleId` | P&L per batch (§14.3) | `reports.financial` | `GET /cycles/:id/report/pl` | — | hub |
| 22 | `/reports/performance/:cycleId` | Batch performance + BE (§14.2, 14.1 center) | `reports.financial` | `GET /cycles/:id/report/performance` | — | hub |
| 23 | `/reports/chambers` | Chamber comparison (§14.4) | `reports.financial` | `GET /reports/chambers` | — | hub |
| 24 | `/reports/waste` | Waste & cause analysis (§14.5) | `reports.read` | `GET /reports/waste` | — | hub |
| 25 | `/ai/diagnose` | AI disease diagnosis: photo → result card | `ai.diagnose` | `POST /ai/diagnose` | — | More sheet, chamber profile CTA |
| 26 | `/users` | User management + PIN reset + roles | `users.*` (owner) | cached `users` | `POST/PATCH/DELETE /users/:id` | More sheet |
| 27 | `/settings` | Farm settings, variety schedules, my PIN, audit log (owner) | owner (`settings.*`) | `GET /settings`, `GET /audit-log` | `PATCH /settings/:key`, `POST /auth/pin` | More sheet |
| 28 | `/r/c/:code` | **QR deep link** chamber → redirect `/chambers/:code` | see §1.4 | — | — | Chamber-door QR |
| 29 | `/r/b/:batchId` | **QR deep link** batch → redirect `/harvest?batch=:batchId` prefilled | see §1.4 | `GET /cycles/by-batch/:batchId` | — | Cycle-card QR |

No other screens exist. Anything not listed (multi-farm, SaaS tiers, billing, chat) is out of scope (PRD §4.3, prompt §9).

#### 1.2 Navigation model

- **Phone (< `md`):** fixed bottom tab bar, 5 slots, each ≥ 44px target:
  «الرئيسية» `/` · «الصوبات» `/chambers` · «القطف» `/harvest` · «التقارير» `/reports` · «المزيد» (sheet).
  More sheet lists: المخزن · المبيعات · المصاريف · الدورات · المستخدمون · الإعدادات · تشخيص الأمراض — each row permission-filtered.
- **Tablet/desktop (≥ `md`):** right-side sidebar (RTL: sidebar is on the **right**), same 5 primary + all permission-visible extras as one list; content max-width 1200px.
- **Lock route overrides chrome:** `/lock` renders no tabs/sidebar.
- Sync pill (SyncBadge, §3.4) sits fixed bottom-start above tab bar on every screen except `/lock`.

#### 1.3 Role → tab matrix (filtered at the data level)

UI never renders a tab or CTA whose permission string is absent from `permissions[]` (returned by `POST /auth/login`, refreshed by `GET /auth/session`). This is data-level filtering — the route itself is also guarded: direct URL to a route without its permission renders the no-access state (§4.29), it does not "work with hidden buttons".

| Route | owner | supervisor | harvesting_lead | storekeeper | accountant |
|---|---|---|---|---|---|
| Dashboard | ✓ | ✓ | ✓ | ✓ | ✓ |
| Chambers (view) | ✓ | ✓ | ✓ | — | — |
| Chamber phase control / manual telemetry | ✓ | ✓ | ✓ | — | — |
| Harvest log | ✓ | ✓ | ✓ | — | — |
| Inventory (+issue/receive) | ✓ | ✓ | ✓ (view+issue) | ✓ | — |
| Sales (invoices/customers) | ✓ | ✓ | — | ✓ (view) | ✓ |
| Expenses entry | ✓ | ✓ | ✓ | ✓ | ✓ |
| Expense approval | ✓ | — | — | — | — |
| Reports financial (P&L/BE/chambers) | ✓ | ✓ | — | — | ✓ |
| Waste reports | ✓ | ✓ | ✓ | ✓ | ✓ |
| AI diagnose | ✓ | ✓ | ✓ | — | — |
| Users / Settings / Audit log | ✓ | — | — | — | — |

(`owner` maps to PRD "Owner"; PRD "Harvesting Lead" = `harvesting_lead`; `storekeeper`/`accountant` PRD §3.4 already aligned in backend.)

#### 1.4 Deep-link contract (QR, PRD §13.2)

- URL shapes: `https://mushroom-system-app.vercel.app/r/c/{chamberCode}` and `…/r/b/{batchId}`.
- Both routes first force `/lock` if token absent (memory-only token) → after successful PIN, return to the original deep link (router state `from`).
- `/r/c/:code`: resolves `GET /chambers/by-code/:code`, redirects to `/chambers/:code`.
- `/r/b/:batchId`: resolves `GET /cycles/by-batch/:batchId`, redirects to `/harvest?batch={batchId}` with **prefilled**: cycle, chamber, today's date, empty grade/weight rows.
- Missing role: after redirect, the guard renders «ما عندكش صلاحية لهذه الصفحة» (403-state, §4.29) with a «الرجوع للرئيسية» button — never a silent bounce to dashboard.
- Invalid/expired code: «الكود ده مش موجود أو منتهي» + chamber list CTA.

### 2. Design system (D2) — tokens before screens

#### 2.1 Decision: light theme only

v1 ships **light only** (chamber glare > dark-mode comfort; PRD §16). No `prefers-color-scheme` variant. Recorded deviation D-6.

#### 2.2 `@theme` tokens — file: `src/styles/theme.css` (extend existing; no JS config)

Existing tokens kept verbatim (brand, gold, grade, chart, font, radius, shadow). Additions/renames below are `@theme` CSS custom properties; names and values are the contract.

**Typography** (stack already declared: `'Segoe UI','Noto Kufi Arabic','Helvetica Neue',Arial,sans-serif` — keep; no webfont download, offline-first):

| Token | Value | Use |
|---|---|---|
| `--text-xs` | 12px / lh 16px | captions, axis labels |
| `--text-sm` | 14px / lh 20px | secondary text, table cells |
| `--text-base` | 16px / lh 24px | body, form labels |
| `--text-lg` | 20px / lh 28px | screen titles |
| `--text-xl` | 24px / lh 32px | KPI secondary |
| `--text-2xl` | 30px / lh 38px | KPI hero values |
| `--text-3xl` | 36px / lh 44px | dashboard total money |
| Weights | 400 body · 600 labels/titles · 700 KPI values | |
| Numerals | Western digits always (CSS never `font-feature-settings` Arabic-Indic) | |

**Spacing** (Tailwind default scale in use; named constants for primitives): card padding `16px`, section gap `12px`, screen gutter `16px` (`px-4`), stack gap `8px`, touch minimum `44px`, tab bar height `56px`, top bar height `56px`.

**Radii / elevation / borders:** `--radius-card 0.75rem` (existing, cards + sheets), buttons/inputs `0.5rem`, chips `999px`; `--shadow-card` (existing); modal elevation `0 8px 24px 0 rgb(15 36 23 / .16)` token `--shadow-modal`; borders `1px solid #d6ecdc` token `--color-line` (brand-100).
**Focus ring:** `2px solid #2f8a52`, offset `2px`, always visible on keyboard focus (`:focus-visible` only).

**Semantic colours (new `@theme` entries):**

| Token | Value | Meaning |
|---|---|---|
| `--color-success` / `-soft` | `#16a34a` / `#dcfce7` | saved, synced, grade-safe |
| `--color-warning` / `-soft` | `#f59e0b` / `#fef3c7` | pending sync, approaching limit, safety-stock near |
| `--color-danger` / `-soft` | `#dc2626` / `#fee2e2` | failed write, blocked action, offline queue errors |
| `--color-info` / `-soft` | `#0ea5e9` / `#e0f2fe` | notices, alerts |
| `--color-ink` / `--color-ink-2` / `--color-ink-3` | `#0f2417` / `#3d5a48` / `#64748b` | text hierarchy |
| `--color-surface` / `--color-surface-2` | `#f4f9f5` / `#ffffff` | page / card bg |

**Chamber-status tokens — rename + mapping (delta 4a).** Old names retired in the same commit as the new ones; every consumer uses the map below. Arabic label is the **only** status word shown to users.

| Code state (`CHAMBER_STATES`) | New token | Value (carried from old token) | Arabic label | Old name |
|---|---|---|---|---|
| `idle` | `--color-chamber-idle` | `#94a3b8` | «فارغة» | `empty` |
| `sanitation` | `--color-chamber-sanitation` | `#38bdf8` | «تعقيم وتجهيز» | `prep` |
| `incubation` | `--color-chamber-incubation` | `#a78bfa` | «تحضير/نمو خضري» | `spawn-run` |
| `casing` | `--color-chamber-casing` | `#f59e0b` | «تغطية» | `case` |
| `cropping` | `--color-chamber-cropping` | `#22c55e` | «إثمار وقطف» | `harvest` |
| `steam_out` | `--color-chamber-steam-out` | `#fb923c` | «تفريغ وبخار» | `pinning` |
| `maintenance` | `--color-chamber-maintenance` | `#64748b` | «صيانة وتوقف» | `rest` |

Chip style: 15% alpha bg of the colour + full-saturation text on white (`#ffffff` text on `#94a3b8`/`#64748b` chips to hold contrast ≥4.5:1; the two grays darken text to `#1e293b` — decision: white text, contrast-checked at size 14px semibold ≥4.5 is met for all seven).

**Grade tokens (existing, with copy):** A `--color-grade-a #16a34a` «أحجام كبيرة ومغلقة» · B `--color-grade-b #ca8a04` «أحجام متوسطة/مفتوحة جزئياً» · C `--color-grade-c #dc2626` «للمصانع والتقطيع».
**Chart palette (existing):** `--color-chart-1 #2f8a52` (temperature), `-2 #c9a227` (compost), `-3 #0ea5e9` (humidity), `-4 #a855f7` (CO₂); band fill `#7fc094` at 18% alpha; manual-override marker `#f59e0b`.

#### 2.3 Primitive components — new vs extended

All in `src/ui/primitives/` (new directory; frontend-owned).

| Primitive | Status | Contract (what it must do) |
|---|---|---|
| `DataTable` | new | cursor-paginated list; states loading (skeleton rows ×5) / empty / error / offline (cached rows + banner) / end-of-list «وصلت لآخر النتائج»; no client total (FE-5); sticky header; rows ≥44px; server-sorted only |
| `StatCard` | new | title + value + delta; value formatter injected (money/piastres/weight-kg/count); never computes |
| `Select` | new | native-backed dropdown, search filter when options >8, all options one-tap (FE-7), ≥44px trigger, `aria-haspopup` |
| `DatePicker` | new | day/month/year selects prefilling today (`Africa/Cairo`), quick chips «امبارح» «النهارده», Western digits |
| `NumberField` | new | two modes: `money` (integer piastres, input formatted EGP 2-dec via `parseEgpToPiastres`) and `weight` (kg, 1 decimal, qtyMilli ×1000 for API); `inputmode="decimal"`, rejects non-numeric, never `parseFloat` outside money.ts |
| `EmptyState` | new | icon + Arabic headline + helper + one CTA |
| `ErrorState` | new | Arabic message from `ClientError` + «إعادة المحاولة» + correlation id in `<bdi dir="ltr">` |
| `SyncBadge` | new | states §3.4; `aria-live="polite"` |
| `ConfirmDialog` | new | portal with `dir="rtl"`, primary/secondary ≥44px, focus trap, Esc closes, destructive variant danger-coloured |
| `Toast` | new | bottom stack above tab bar, `aria-live="polite"`, 4s success / sticky error with dismiss |
| `ChartCard` | new | wraps lazy chart (§5), owns 5 states + window/bucket selector |
| `QRScanner` | new | camera + `BarcodeDetector` when available, manual code input fallback `NumberField`-style text (§6.2) |
| `RoleGate` | new | props: `permission` (string or string[]) vs session `permissions[]`; renders nothing when absent; route guard variant renders §4.29 |

#### 2.4 Direction rules (what mirrors, what never)

- **Mirror with RTL:** back chevrons (`ArrowLeft` lucide renders mirrored via `rtl:rotate-180` class rule — decision: icons that denote direction are `rotate-180`-ed under `[dir=rtl]`: `arrow-left/right`, `chevron-left/right`); progress fill direction; "next" affordances; sheet slide origin.
- **Never mirror:** logo, QR marks, numerals, clock icons, `camera`, `scan-line`, charts *content* (see §7 chart axis rule), `bdi` runs.
- **Utilities:** logical only — `ps-/pe-/ms-/me-/start-/end-/text-start/text-end`. `ml-/mr-/pl-/pr-/left-/right-` are banned (test asserts, §8).
- **Portals/modals/sheets:** mounted inside the root `[dir="rtl"]` subtree or explicitly `dir="rtl"` on the portal element.

#### 2.5 Dependency decisions (recorded, prompt facts 5–8)

| ID | Decision | Alternative rejected | Justification | Blast radius |
|---|---|---|---|---|
| DEV-1 | **Add `react-router-dom` ^7** (dep, ~20kB gz) | state-driven nav | QR deep links `/r/c/:code`, `/r/b/:batchId` are PRD §13.2 hard requirements; URL = restore-after-PIN, shareable report links | `App.tsx` shell, 29 routes, lazy chunks; firebase rewrite already works; vercel rewrite flagged D-11 |
| DEV-2 | **Add `recharts` ^2.15** — lazy-loaded, single shared chunk `charts.js` | hand-rolled SVG; chart.js | declarative bands (`ReferenceArea`), `connectNulls={false}` gaps, React-19-compatible; ~90kB gz accepted in the lazy chunk only | only `ChartCard` imports it; never loaded off chamber/report screens |
| DEV-3 | **Add `lucide-react` ^0.4xx** | hand-rolled icons | 200+ tree-shaken icons; guaranteed stroke consistency for a11y | icon imports only; tree-shaken |
| DEV-4 | **Do NOT add `motion`/framer-motion** | motion | all needed motion = 150–200ms transitions + skeleton shimmer + sheet slide: CSS `@keyframes` in `theme.css` | none; smaller bundle |
| DEV-5 | **Add `dexie-react-hooks` ^4.0** (matches dexie ^4.4.7) | hand-rolled liveQuery emitter | `useLiveQuery` over the backend-owned `docs`/`outbox` tables is the read path (§3.2); same package family, zero drift risk | hooks only; backend files untouched |
| DEV-6 | Light theme only | dark | §2.1 | none |

### 3. Data & state flow (D3)

#### 3.1 Topology

**There is no Firestore client SDK on the frontend** — every read/write goes through `ApiClient` → `/api/*` (backend owns Firestore). "Firestore listener vs useLiveQuery" resolves as: the *server* listens to Firestore via sync endpoints; the client listens to *Dexie* via `useLiveQuery`. No direct-API-for-lists, per INV-5.

- **Read path:** UI → `useLiveQuery(() => listRecords(col))` → Dexie `docs` → *cold start*: `syncAll()` pulls all 27 `SYNC_COLLECTIONS` with `since = meta.server_time`; *warm*: pull re-runs on app foreground, after every settled outbox flush, and every 60s (`pullCollection` skips any doc with a pending local write).
- **Write path (optimistic, never silent):** form submit → `enqueueWrite` (1 Dexie txn: optimistic doc upsert + `outbox` row `pending`) → screen shows data + SyncBadge «في انتظار الرفع» → `flushOutbox` (seq order; `pathFor()` → `ApiClient` POST/PATCH/DELETE with auto `idempotency-key`/`if-match`) → success: row drops, doc re-syncs on next pull · retryable 5xx/network: backoff 1s→60s ×10, badge «هينفع بعد ما النت يرجع» · permanent 4xx: rollback to `base_doc`, row `failed`, `Toast` with server Arabic message + `details.local`, screen shows «مرفوض — رجعنا القيمة» (INV-4).
- **Direct-API exceptions (never cached):** telemetry windows (`GET /chambers/:id/telemetry` — time-bounded, huge, bucketed server-side), reports/KPIs/P&L/BE (derived server-side, FE-5 — fetched per screen visit), `GET /inventory/alerts`, `GET /alerts` (60s poll), `GET /auth/*`, `GET /ai/forecast/harvest`.

#### 3.2 Per-data-type table

| Data | Mechanism | Why |
|---|---|---|
| cycles, chambers, greenhouses, inventory-items, customers, transactions, production, waste-logs, expenses, users, varieties, settings… | Dexie cache + `useLiveQuery` + sync pull | offline-first (FE-3), list UIs |
| telemetry windows | direct API, per view | server bucketing, TTL-bound |
| dashboard KPIs / P&L / BE / chamber compare / waste totals / petty balance / customer balances | direct API, per visit | **FE-5: server-derived only** |
| alerts feed | direct API, 60s poll | server-side deviation logic |
| pending writes | Dexie `outbox` via `useLiveQuery` | drives SyncBadge globally |

#### 3.3 Derived-numbers rule (FE-5)

Rule: any total, average, P&L, BE, cost/kg, yield shown on screen is **read from a server field** — never summed by the client. Wrong-sum sites (each must pull the server number instead):
1. every paginated `DataTable` footer (invoices, movements, harvest history, expenses) → server list responses + `GET /petty-cash/:id/balance`;
2. dashboard KPIs → `GET /dashboard/kpis` only;
3. harvest session "today total" → `GET /cycles/:id/report/performance` fields or dashboard; if a quick session echo is wanted, label it «مجموع اللي ادخلته النهارده (مش تقرير)» and never style it as a total;
4. P&L / cost-per-kg / waste % → report endpoints;
5. safety-stock reorder qty → `GET /inventory/alerts`.
The only permitted client math is per-row *echo* (`lineValuePiastres`, `signedQty`) already owned by `money.ts`, used for input preview, explicitly marked non-authoritative.

#### 3.4 Pending/failed/offline state model (what the user sees)

`SyncBadge` (global, `aria-live="polite"`): `idle` «متزامن» (success dot) · `pending` «بعت… مستني الرد» (warning) · `offline` «لا يوجد اتصال — الكتابة محفوظة» (info) · `failed` «سطر مرفوض — راجعه» (danger, tappable → `/outbox-failed` list of failed rows with «حذف» = `discardFailed` / «إعادة المحاولة» = re-enqueue) · `blocked` «سطر قديم محتاج تحديث — حد غيّرته» (409 CONFLICT_VERSION → offer «اعملها من جديد»).
Every write row also carries a 12px state dot + `title`. `NETWORK_ERROR_MESSAGE` «مفيش اتصال بالسيرفر، جرّب تاني» is the global offline banner text (`src/lib/errors.ts`, reuse verbatim).

#### 3.5 State management choice

**React state + hooks over the backend-owned Dexie layer — no external store.** Justification: `db/outbox/sync/api-client` already *is* the store (single source of truth); `useLiveQuery` subscribes to it; adding Zustand/Redux would duplicate the cache and split truth. Session state = one `useSession()` context (token, `permissions[]`, current user) — context is UI plumbing, not data state.

### 4. Screen specs (D4)

Shared vocabulary: *money* = integer piastres rendered via `formatEgp` inside `<bdi dir="ltr">` (e.g. `454.00 EGP`); *dates* = `dd/mm/yyyy` `Africa/Cairo`, Western digits; *offline state* everywhere = the last cached content stays visible + global offline banner + writes still enqueue — screens below state their own offline copy because what is cached differs. No screen shows a locally-computed total (FE-5). Every form input has a visible `<label>`; every CTA ≥ 44px (FE-9). Route guard (no permission) = §4.29 everywhere.

#### 4.1 Lock screen — `/lock`
- **Purpose:** PIN unlock on every cold open (PRD §3.2; server-verified only). **Roles:** none. **Reads:** `GET /auth/users`. **Writes:** `POST /auth/login`.
- **Components:** user picker (`Select` as horizontal avatar row, one tap), PIN keypads digits `0-9` + «مسح» + «دخول», logo `/logo.svg` centered, farm name «مزرعة المشروم — نظام سحابي».
- **Validation:** PIN exactly 4 digits, digits-only (numeric `inputmode`), submit disabled until user + 4 digits.
- **States:** loading (check icon spinner) «بنتحقق من الـ PIN…» · empty (no users returned) «مش قادر نجيب المستخدمين — اتأكد من الاتصال» + «تحديث» · error «الـ PIN غلط، جرّب تاني» (field shake, `aria-live="assertive"`, digits kept) / rate-limited `429` «حاولت كتير، استنى دقيقة» · offline «لا يوجد الاتصال — لازم نتصل بالسيرفر عشان التحقق» (submit disabled; no local PIN check ever) · success → session set, navigate to `from` (deep link) or `/`.
- **a11y:** keypad buttons 56×56, focus stays in keypad, error announced, `autocomplete="off"`.

#### 4.2 Dashboard — `/`
- **Purpose:** 6 server KPIs + alert feed + chamber strip. **Roles:** any. **Reads:** `GET /dashboard/kpis`, `GET /alerts`, `GET /ai/forecast/harvest`, cached `chambers`/`cycles`. **Writes:** none.
- **Components:** 6 `StatCard` — «إجمالي الإيرادات» · «إجمالي المصروفات» · «صافي الربح» · «معدل التحويل (Yield)» (unit `كجم/م²`) · «ربح لكل دورة» · «مركز الملاءمة (Break-even)» (unit `يوم`) ; chamber strip = horizontal scroll of chamber chips (status colour dot + Arabic status + code `<bdi>`); alerts card list (§6.4); forecast card «توقع القطف خلال 48 ساعة: X كجم» + confidence tag «توقع مبدئي» when `confidence: low|medium`.
- **Derived-numbers:** all six values come only from `/dashboard/kpis`; `break_even` null → card shows «—» + helper «مركز الملاءمة محتاج بيانات لسه». Yield ≠ Biological Efficiency — card subtitle «الإنتاج ÷ المساحة» (never label it BE).
- **States:** loading 6 skeleton cards + strip shimmer · empty (fresh farm) «الفرمة لسه فاضية — ابدأ بأول دورة» CTA «+ دورة جديدة» · error «مش قادر نجيب الأرقام» + «إعادة المحاولة» (correlation id `<bdi>`) · offline «دي أرقام من آخر مزامنة: <time>» banner-info + last cached KPI values dimmed to `--color-ink-2` · success values `formatEgp`, red `--color-danger` only when صافي الربح negative (server value unchanged).
- **a11y:** KPI section `aria-labelledby`, alert list items link-labeled «تنبيه: انحراف بيئي — صوبة GH01-C3، افتح الصوبة».

#### 4.3 Chambers board — `/chambers`
- **Purpose:** all chambers grouped by greenhouse, status at a glance. **Reads:** cached `chambers`/`cycles`/`greenhouses`. **Writes:** none.
- **Components:** section per greenhouse (name + م²), chamber cards: Arabic status chip (§2.2), `code` `<bdi>` (e.g. `GH01-C3`), active cycle `batch_id` `<bdi>` or «من غير دورة», last known temp «آخر حرارة: 18.4°C» from cached telemetry summary.
- **States:** loading skeletons ×6 · empty «لسه مفيش صوبات — المدير يضيفها من الإعدادات» (owner CTA «الإعدادات») · error + retry · offline «بتعرض آخر بيانات محفوظة» + cached cards · success grid; tapping card → `/chambers/:code`.
- **a11y:** card = one `Link` (whole-card hit area ≥ 96px), status conveyed by text not colour-only.

#### 4.4 Chamber profile — `/chambers/:code`
- **Purpose:** live environment + current cycle + phase control + manual readings. **Roles:** `chambers.read`; control needs `cycles.phase`; manual log needs `telemetry.manual`. **Reads:** `GET /chambers/by-code/:code`, `GET /chambers/:id/telemetry?window=6h&bucket=5m`, `GET /cycles/:id/schedule`. **Writes:** `POST /telemetry/manual`, `POST /cycles/:id/phase`.
- **Components:** header (code `<bdi>`, status chip, greenhouse); `ChartCard` (§5) default window 6h/5m here (24h/15m in §5 default for full view — tabs); tab strip «الرسم البياني» «الدورة» «تسجيل يدوي»; phase control = horizontal chips of 7 Arabic states — only the *next legal* phase from `schedule` is tappable, others disabled with reason; manual-reading form: metric `Select` (temperature/humidity/co2/compost-depth-1/2/3), `NumberField` weight-free decimal with unit suffix («°C» «%» «ppm»), note field, «سجّل» — POST forced `is_manual_override` server-side; cycle card: batch `<bdi>`, phase, day N «يوم 12 من 63».
- **Validation:** metric required, value numeric within sane hard limits (temperature −5..60, humidity 0..100, CO₂ 0..10000, compost −5..70) — client rejects with «القيمة خارج المعقول» and does not enqueue.
- **States:** loading chart shimmer + «بنجيب القراءات…» · empty (no telemetry) «مفيش قراءات للفترة دي» + suggestion «سجّل قراءة يدوية» · error «مش قادر نجيب القراءات» + retry · offline chart freezes with «آخر قراءة <time> — التسجيل اليدوي بيتحفظ لحد النت ما يرجع» (manual POST still enqueues) · phase conflict 409 «غير حد حالة الصوبة — حدّث» · success phase chip flips + Toast «تم تغيير حالة الصوبة».
- **a11y:** chart has text summary alt «حرارة النهارده بين 16.8 و 19.2 درجة»; tab keyboard arrow-nav; disabled legal-phase rule announced in label, not colour-only.

#### 4.5 Cycle list — `/cycles`
- **Purpose:** active + closed cycles, cursor-paginated. **Reads:** cached `cycles`. **Writes:** none.
- **Components:** `DataTable` columns: «الدورة» `batch_id` `<bdi>` · «الصوبة» code `<bdi>` · «الحالة» phase chip · «البداية» date · «اليوم» server-computed day count (from schedule field, never client-dated) — if absent column omitted; filter chips «نشطة» «مقفولة» «الكل».
- **States:** loading 5 skeleton rows · empty «مفيش دورات — ابدأ أول دورة» CTA «+ دورة جديدة» · error retry · offline «قائمة من آخر مزامنة» · success; row → `/cycles/:id`.
- **a11y:** row link labels «افتح دورة GH01-B2026-05».

#### 4.6 New cycle — `/cycles/new`
- **Roles:** `cycles.create`. **Reads:** cached `chambers`/`varieties`. **Writes:** `POST /cycles` (server generates `batch_id`).
- **Components/fields:** chamber `Select` (only chambers with state `idle` or «فارغة»/«تحضير» allowed — others disabled «الصوبة مش فاضية») · variety `Select` (from `varieties`, default from settings) · spawn date `DatePicker` (default today, no future) · compost weight `NumberField` كجم · area م² (prefilled from chamber) · notes optional.
- **Validation:** chamber required + free; compost > 0; area > 0; date required. Messages: «اختار الصوبة» «لازم وزن الكومبوست يكون أكبر من صفر» …
- **States:** loading (submit spinner, button locked) · empty n/a (creation) — missing chambers ⇒ «ضيف صوبة الأول» CTA `/settings` · error: 409/400 toast with server Arabic, form kept · offline «الدورة هتتسجل أول ما النت يرجع» — enqueue with SyncBadge pending, screen navigates to optimistic `/cycles/:tempId` · success → Toast «تم إنشاء الدورة <bdi>GH01-B2026-05</bdi>» + go to profile.
- **a11y:** required labels «(مطلوب)», errors `aria-describedby`.

#### 4.7 Cycle profile — `/cycles/:id`
- **Reads:** `GET /cycles/:id/schedule`, cached `production`/`operational-logs`, `GET /cycles/:id/report/performance` (only if `reports.financial`). **Writes:** `POST /cycles/:id/phase`, `POST /cycles/:id/close`, `POST /cycles/:id/amend` (owner).
- **Components:** header batch `<bdi>` + chamber + phase chip · phase calendar (§8.2 PRD): vertical timeline per phase with planned days (12–14 / 7–9 / 3–5 defaults, §17) vs actual «المخطط 13 يوم — الفعلي 11» · action cards: «نقل للمرحلة التالية» (next legal phase chip), «قفل الدورة» `ConfirmDialog` «تقفل الدورة دي؟ مش هتقدر تعدّل بعد القفل» + reason · owner «تعديل بعد القفل» requires reason field · harvest summary link → `/harvest?batch=`.
- **States:** loading timeline shimmer · empty schedule «مفيش جدول للمرحلة دي» · error retry · offline «جدول من آخر مزامنة» + phase change enqueues · conflict 409 «حصل تغيير — اتحدث» · success Toast «اتنقلت المرحلة لـ <arabic phase>».
- **a11y:** timeline is `ol`, current step `aria-current="step"`.

#### 4.8 Migrate existing batch — `/cycles/:id/migrate`
- **Roles:** `cycles.create`. **Reads:** `GET /cycles/by-batch/:batchId`. **Writes:** `PATCH /cycles/:id` (setup fields backfill).
- Purpose: adopt a running legacy batch (PRD §8.1 «مهاجرة»): prefill current phase, spawn date, compost, actual readings so far; same field validation as §4.6; states: loading prefill spinner · error «مش لاقي الدورة دي» · offline «هيتسجل أول ما النت يرجع» · success «تم تسجيل الدورة الحالية».
- a11y: banner text «الدورة دي شغالة بقالها — هنفترض بداية من تاريخك اللي تدخله».

#### 4.9 Harvest log — `/harvest`
- **Roles:** `production.create`. **Reads:** cached `cycles`/`chambers`/`employees`, query `?batch=`. **Writes:** `POST /production/bulk` (≤50 rows).
- **Components:** cycle picker (prefilled from deep link, one tap) · repeatable row: grade chips `A/B/C` (default **A** — §17 default) + weight `NumberField` كجم (1 decimal) + worker `Select` (§11.3 piece-rate link) + optional waste toggle → «سبب الهالك» chips (عفن/حشرات/جفاف/آخرون) · «+ صف» big 44px dashed button · echo preview line «اللي كتبته: 3 صفوف» explicitly *not* a report total (§3.3 rule 3) · submit «سجّل القطف».
- **Validation:** ≥1 row; each row weight > 0 and ≤ 2000; worker required; rows ≤ 50 («الحد 50 صفة في الرسالة»).
- **States:** loading submit locked · empty no active cropping chamber «مفيش صوبة في مرحلة إثمار — اختار صوبة تانية أو غيّر المرحلة» · error per-row highlight with «الصف 2: الوزن لازم يكون رقم» · offline «القطف بيتحفظ على الجهاز وهيترفع» — enqueue whole bulk, SyncBadge pending, rows stay · success Toast «تم تسجيل القطف — هيترفع للسيرفر» + rows cleared keeping cycle.
- **a11y:** rows `role="group"` labelled «صف قطف 1», add button announced with remaining count.

#### 4.10 Harvest history — `/harvest/history`
- `DataTable` over cached `production` + `waste-logs`: date · batch `<bdi>` · grade chip · weight · worker name. Cursor pagination, no footer sum (§3.3). States: standard 5 with copy «لسه ما قطفناش النهارده» (empty), «تاريخ من آخر مزامنة» (offline). a11y: table caption «سجل القطف».

#### 4.11 Inventory — `/inventory`
- **Reads:** `GET /inventory/alerts`, cached `inventory-items`. Header alert «<n> صنف تحت حد الأمان» (danger chip, tap filters) · item rows: name · qty `NumberField`-read-only value + unit (كجم/وحدة/لتر) · safety chip (ok `--color-success` / low `--color-warning` / blocked-out `--color-danger`) · per-row button «صرف سريع» → `/inventory/issue?item=`.
- States: loading skeleton · empty «مفيش أصناف — المدير يضيفها» · error retry · offline cached list + «تنبيهات المخزون محتاجة اتصال» (alerts endpoint not cached) · success list.

#### 4.12 Quick issue — `/inventory/issue`
- **Writes:** `POST /inventory/issue`. Fields: item `Select` (prefill from query) · qty `NumberField` + unit · destination chips «صوبة» `Select` or «مصاريف» toggle → expense category · note.
- Guards surfaced (Arabic, from server, on `failed` + Toast, value rolls back): `STOCK_INSUFFICIENT` «الكمية دي مش موجودة في المخزن» · `SAFETY_STOCK_BLOCKED` «الكمية هتنزل تحت حد الأمان — قلّل الكمية أو اطلب موافقة».
- States: loading lock · offline «صرف هيترفع أول ما النت يرجع» enqueue · success «تم الصرف» + go back to item.

#### 4.13 Receive — `/inventory/receive` — **Writes:** `POST /inventory/receive`: item, qty, supplier `Select`, unit cost `NumberField` (money). Same guard/state pattern; success «تم الاستلام».
#### 4.14 Item profile — `/inventory/item/:id` — cached `inventory-movements` `DataTable` (date/type/qty signed via `signedQty`/actor); actions adjust (reason required «سبب التسوية») and waste (`POST /inventory/waste`); empty «مفيش حركة للصنف ده».

#### 4.15 Invoices — `/sales`
- `DataTable` cached `transactions` (invoice rows): `invoice_no` `<bdi>` · customer · date · «المستحق» server field money. Status chips draft/paid/partial (from server fields). Filter chips + «+ فاتورة». States standard; offline «الفواتير من آخر مزامنة».

#### 4.16 New invoice — `/sales/new`
- **Writes:** `POST /invoices` (≤50 lines, server `invoice_no`). Customer `Select` with balance echo «الرصيد المستحق: <server field>» (from cached customers record, not summed); line rows: product `Select` from `price-list-items` (unit price auto) · qty `NumberField` كجم · line preview `lineValuePiastres` (echo, non-authoritative); note; submit «تسجيل الفاتورة».
- Server guard surfaced + rollback: credit limit «العميل فوق الحد الائتماني — قلّل المرتجعات أو اعتمد مدير».
- Offline: enqueues, SyncBadge pending, toast «الفاتورة اتحفظت — هترفع»; success «تم — <bdi>INV-2026-0142</bdi>».

#### 4.17 Invoice detail — `/sales/invoices/:id`
- Lines + server totals (money fields from doc, never recomputed); payments list; actions: «دفعة» `POST /invoices/:id/payments` — guard `OVERPAYMENT` «الدفعة أكبر من المستحق»; «مرتجع» `POST /transactions/:id/return` — guard `RETURN_EXCEEDS_SOLD` «المرتجع أكبر من المبيع»; draft edit/void (`PATCH/DELETE`, `ConfirmDialog` «تلغي الفاتورة؟»).

#### 4.18 Customers — `/sales/customers` — cached `customers` rows (name, phone `<bdi dir="ltr">` inside RTL block, balance server field); «+ عميل»: name, phone, credit-limit money field; duplicate name warn «الاسم ده موجود قبل كده» (non-blocking).

#### 4.19 Expenses — `/expenses`
- Rows: date · category chip (مواد خام/عمالة/إيجار/مرافق/صيانة/طوارئ) · amount · status (pending/approved/rejected). Entry form: category chips, amount `NumberField` money, source (petty cash `Select` + balance server field), note; POST `/expenses`. Owner sees approve/reject chips → `POST /expenses/:id/approve`; guard `APPROVAL_LIMIT_EXCEEDED` «المبلغ أكبر من حد الموافقة عندك». Empty «مفيش مصاريف النهارده».

#### 4.20 Reports hub — `/reports`
- Cards → `/reports/pl/:cycleId` «قائمة الدخل لكل دورة» · `/reports/performance/:cycleId` «كفاءة الدورة ومركز الملاءمة» · `/reports/chambers` «مقارنة أداء الصوب» · `/reports/waste` «تحليل الهالك». Card subtitle names the server source endpoint. Gate: `reports.financial` hides first two for `storekeeper`… etc per §1.3.
#### 4.21 P&L — server table: الإيرادات · التكاليف المباشرة · العمالة · المنصرفات المخصصة · صافي الربح — every number a field from `GET /cycles/:id/report/pl`; `BE_INPUT_MISSING` in details → inline info «مفيش بيانات كافية لمركز الملاءمة» while P&L still renders (HTTP 200).
#### 4.22 Performance — BE «مركز الملاءمة = <days> يوم», Biological Efficiency «الكفاءة الحيوية = الإنتاج ÷ وزن الكومبوست الجاف» distinct label from Yield (§14.1 note), cost/kg «تكلفة الكيلو», `ChartCard` per-flush yield bars (server series).
#### 4.23 Chamber comparison — `ChartCard` bar (server `/reports/chambers`), table below.
#### 4.24 Waste analysis — `/reports/waste` cause breakdown bars + table; empty «مفيش هالك مسجل».

#### 4.25 AI diagnose — `/ai/diagnose` (see §6.3) — gate `ai.diagnose`; camera capture button 56px; result card Arabic disease name + «خطة العلاج الفورية» list when server returns data (currently never); **honest states:** 501 → «خدمة التشخيص مش مفعّلة حاليًا — سجل الأعراض يدويًا في دفتر التشغيل» (no fake results ever, prompt §9); offline → «التشخيص محتاج اتصال»; photo still saves locally «الصورة اتحفظت على الجهاز» (Dexie `docs` under `local-media` collection, device-only, never outbox).
#### 4.26 Users — `/users` — cached `users`; add: name, role `Select` (5 real roles), PIN set 4-digit `NumberField` style keypad, `PATCH/DELETE` with `ConfirmDialog` «تحذف المستخدم؟»; audit link → settings.
#### 4.27 Settings — `/settings` — `GET/PATCH /settings/:key` (farm name, default variety, phase durations, safety defaults); my PIN change (`POST /auth/pin`, keypad, requires old PIN); devices admin rows (`/devices`, rotate-key `ConfirmDialog`, key shown once `<bdi>`); audit-log table (owner, cursor `DataTable` — read-only, no sums).
#### 4.28 QR deep links — `/r/c/:code`, `/r/b/:batchId` — minimal shells: loading «بنفتح الصوبة…» / «بنفتح الدورة…»; error «الكود ده مش موجود أو منتهي» + CTA «قائمة الصوبات» / «سجل القطف»; role-insufficient → §4.29; success → `Navigate` (§1.4).
#### 4.29 No-access state (shared guard view, per-route copy variant)
- Headline «ما عندكش صلاحية لهذه الصفحة» · sub «لو لازم تدخلها، كلم المدير» · button «الرجوع للرئيسية». Shown by `RoleGate` route wrapper. `aria-live="polite"`, no link list (don't enumerate permissions).

### 5. Environment & charts (D5)

**One chart library: `recharts`** (DEV-2), imported only inside `ChartCard` via `React.lazy`/dynamic import → single `charts` chunk, lazy-loaded (FE-10). No chart library on any screen except chamber profile, performance, chamber comparison, waste.

- **Series per chamber chart:** temperature (line `--color-chart-1`), humidity (line `--color-chart-3`), CO₂ (line `--color-chart-4`), compost core temperature multi-depth (PRD §7.2): 3 lines `compost_d1/d2/d3` all `--color-chart-2` with dashes 0/`4 2`/`2 2` + legend depth «عمق 1/2/3».
- **Allowed-limits band:** `ReferenceArea` y-band from the `limits` in `GET /chambers/:id/telemetry` response, fill `#7fc094` 18% alpha, boundary strokes `--color-warning`; band shown per active metric (switches with metric selector).
- **Manual-override readings (PRD R11):** buckets carry `manual_count`; any bucket with `manual_count > 0` renders a dot marker `#f59e0b` (diamond, radius 4) on the line + tooltip line «قراءة يدوية (<n>)». Manual points are visually distinct and never hidden.
- **Gaps:** data points absent from a bucket ⇒ `null` values, `connectNulls={false}` — the line **breaks**. Never interpolate, never fake zero. Legend note «الفواصل = مفيش قراءات».
- **Windowing:** default **24h / bucket 15m** (~96 points — decision for §17 chart window); quick chips «6 ساعات» (5m) / «يوم» (15m) / «أسبوع» (1h, only if backend allows ≤24h guard → hide chip; server rejects >24h so week chip is **out** in v1, deviation D-12).
- **Refresh cadence:** chart open → immediate fetch; live tail = refetch 60s with `bucket` params (server-side downsampling keeps payload ≤ ~10 KB); `isAnimationActive={false}` on updates (gloves + cheap); pause refetch on `document.hidden`; chart never the source of any number shown elsewhere.
- **Why cheap on phone:** server buckets (never raw client aggregation → no CPU spikes, FE-5 aligned), one lazy chunk, ≤96 points, no animations, canvas-free SVG.

### 6. UX & AI surfaces (D6)

#### 6.1 Every form + preset sources (FE-7, one-tap rule)

| Form | Preset-driven fields → source |
|---|---|
| New/migrate cycle | chamber → cached `chambers` · variety → cached `varieties` (default from settings) · date chips «امبارح/النهارده» |
| Harvest row | grade A/B/C static (§11.1) · worker → cached `employees` · waste cause chips static (عفن/حشرات/جفاف/آخرون) |
| Inventory issue | item → cached `inventory-items` · destination → cached `chambers`+`cycles` chips |
| Receive | supplier → cached `suppliers` · unit → item's unit field |
| Invoice line | product → cached `price-list-items` (auto unit price) · unit كجم |
| Expense | category chips static (§9.1–9.5) · source → cached `petty-cash` |
| Manual telemetry | metric chips static (§4.4) |
| Payment | amount prefilled = server «المستحق» field (one tap to accept) |

Keyboard-typed free text only for: names, notes, reasons, phone.

#### 6.2 QR plan
- **Stickers:** chamber-door sticker = URL `…/r/c/{code}`; cycle card at spawn = `…/r/b/{batch_id}`. Rendered on chamber profile & cycle profile «اطبع الكود» using `qrcode` **generation** decision: v1 prints from `/settings` sheet via `window.print()` of an SVG QR — recorded DEV-7: add `qrcode` (tiny) to render matrices client-side. Scanning ≠ generation; if builder judges printing out of scope, record it and ship the scan-entry only.
- **Scanner:** `QRScanner` — camera + `BarcodeDetector` when available; **always** manual fallback: code `NumberField` (text mode) + quick-pick of recent codes from cache. Result routes to `/r/c|/r/b` handling.
- **Pre-fill:** batch deep link prefills cycle+chamber+today (§1.4).

#### 6.3 AI surfaces
- `/ai/diagnose` flow: capture/choose photo → `POST /ai/diagnose` (multipart) → success card would show «التشخيص: <arabic name>» + «خطة العلاج الفورية» bullets — **but endpoint returns 501**, so shipped behavior = the honest card (§4.25) plus a one-tap alternative «سجلها في دفتر التشغيل» prefilling `POST /operational-logs` with the photo caption. The AI forecast (`GET /ai/forecast/harvest`) *is* live (deterministic) → dashboard forecast card (confidence tag «توقع مبدئي»). Never fabricate diagnosis client-side.

#### 6.4 Alerts — placement + destination links (PRD §13.4, all via `GET /alerts` + forecast)

| Alert | Where shown | Tapping goes to |
|---|---|---|
| «انحراف بيئي» | dashboard card + chamber profile banner + tab dot | `/chambers/:code` |
| «مواعيد تشغيلية» (ري/قطف) | dashboard card + cycle timeline badge | `/cycles/:id` |
| «تنبؤ إنتاج 48س» | dashboard forecast card | `/harvest?batch=` |
| «نقص مخزون» | dashboard card + inventory header | `/inventory` |

Poll 60s while app visible; `aria-live="polite"` on the feed; no OS push in v1 (§17 scope read; deviation D-9).

### 7. RTL, bidi, i18n, a11y (D7)

**RTL checklist (concrete for this app):**
- Document `dir="rtl"` stays in `index.html`; no component ever sets `dir="rtl"` except portals (already inside RTL subtree — verify `ConfirmDialog`/`Toast`/`Select` portals mount under `<html>`, which is RTL — done).
- Only logical Tailwind utilities (`ps-/pe-/ms-/me-/text-start-/text-end-/start-/end-/rounded-s-/rounded-e-`); a test greps the banned set `ml-|mr-|pl-|pr-|left-|right-|border-l-|border-r-` in `src/ui/**` and `src/features/**` (backend dirs exempt) — extends the existing grep-gate pattern from `src/test/backend/p7/grep-gate.test.ts`.
- Mirrored: direction chevrons/arrows (§2.4), sheet slide side, progress fill, tab indicator glide. Fixed: logo, QR, camera icon, clock icon, digits, charts content.
- Tables: header/labels `text-start` (visual right); numeric/money columns `text-start` too (read after their Arabic label); status chips stay inline.
- Chart internals: `ChartCard` body wrapped `dir="ltr"` (time axis ascends left→right, y-axis labels on the right), **but** title/legend/tooltip strings are Arabic and rendered inside an RTL wrapper outside the SVG. Recorded decision D-11.

**Bidi isolation sites (every one, always `<bdi dir="ltr">`):** `batch_id` (`GH01-B2026-05`) · `chamber code` (`GH01-C3`) · `invoice_no` (`INV-2026-0142`) · device keys/codes · correlation_id · money runs (`454.00 EGP`) · phone numbers · metric units with Latin (`18.4°C`, `950ppm` — unit token inside the bdi) · URLs/QR strings.

**Copy rules:** Western digits only; units «كجم» «طن» «م²» «لتر» «وحدة» + Latin `°C/ppm` in bdi; dates `dd/mm/yyyy` `Africa/Cairo` (`Intl.DateTimeFormat('ar-EG-u-nu-latn-ca-gregory', …)` — the app's single date helper); currency via `formatEgp` only (suffix ` EGP`, 2 decimals, Western grouping); Arabic punctuation `، ؟` only; never mix Latin parentheses around Arabic; technical tokens stay English (codes, `ppm`, metric names in tooltips as `°C`).

**A11y (FE-9):** every control labelled (no placeholder-as-label) · focus-visible ring (§2.2) · `ConfirmDialog`/sheets focus-trapped, Esc closes, return-focus to trigger · SyncBadge + Toast in `aria-live="polite"`, PIN errors `assertive` · contrast: text on chips verified ≥ 4.5:1 (§2.2) · touch ≥ 44px everywhere (keypads 56px) · charts carry text summaries · reduced-motion respected: `prefers-reduced-motion` disables shimmer/slide CSS animations.

### 8. Performance & UI test strategy (D8)

**Performance:** every route `React.lazy` (router-level code split) · `recharts` in its own `charts` chunk loaded only by `ChartCard` · `qrcode` chunk only on print sheets · no new fonts · images: `logo.svg` inline in lock/OG use, `logo.png`/`og-image.png` untouched (facts 3) · sync pulls capped pages (`limit`) + only `server_time` deltas · telemetry ≤96 points server-bucketed · bundle: `npm run build` must pass **without** Vite size warnings — `chunkSizeWarningLimit 2000` never raised (FE-10); budgets: main ≤ 300 kB gz, charts chunk ≤ 130 kB gz (asserted by a report check script, not CI-blocking).

**UI test matrix (home: `src/test/ui/**`, jsdom project, `fake-indexeddb` via existing `src/test/setup.ts`):**

| Target | Kind | Assertion |
|---|---|---|
| `formatEgp`/`parseEgpToPiastres` render | unit | `45400` → `454.00 EGP` inside `<bdi dir="ltr">`; no `parseFloat` in any money render (grep gate) |
| RTL logical-utility ban | static/grep | no `ml-/pr-/left-` in frontend sources |
| Lock screen | interaction | 4 wrong-digit submit → «الـ PIN غلط، جرّب تاني», no session; success → `permissions[]` in context |
| Offline write flow | interaction | `enqueueWrite` w/o network → SyncBadge pending → fake 2xx flush → badge idle; fake 4xx → rollback to `base_doc` + failed row + Arabic Toast |
| Outbox ordering/blocking | unit | second-row failure blocks later flush; `discardFailed` empties |
| `DataTable` | interaction | skeleton→rows→`next_cursor` fetch on scroll→end «وصلت لآخر النتائج»→error retry; **no sum in footer** (assert absence) |
| Bidi isolation | unit | render `GH01-B2026-05` → wrapper `dir="ltr"` inside RTL parent |
| `RoleGate` | unit | storekeeper never sees Users; direct route → «ما عندكش صلاحية…» |
| Charts `ChartCard` | unit (jsdom) | null bucket → break (no zero fill); manual bucket → marker present; band renders from `limits` |
| Harvest bulk row validation | interaction | weight `abc` → per-row message, no enqueue; >50 rows → block |
| Deep link return | unit | `/r/b/X` w/o session → `/lock?from=…` → post-login lands prefilled |
| Sync pill live | unit | `aria-live` region text flips pending→idle |

### 9. Build order (F0–F7)

Each phase's exit = **runnable command + observable result**. All commands from repo root. `npm run test` runs both vitest projects; frontend-only: `npx vitest run --project client-jsdom`. Dev loop: `npm run dev:api` (8787) + `npm run dev` (3000, proxy `/api`).

| Phase | Scope | Exit criterion (command → observable) |
|---|---|---|
| **F0** *(done)* | placeholder shell, assets, configs | `npm run lint && npx vitest run --project client-jsdom` green; card shows «نظام المشروم» — this plan replaces it |
| **F1 — Foundation** | DEV-1/3/5 deps installed; `theme.css` token extension + chamber rename map (§2.2); all §2.3 primitives + `src/ui/primitives`; router + shell (tabs/sidebar) + `useSession` + `RoleGate` + `/lock` (§4.1) + failed-outbox screen (§3.4) | `npx vitest run --project client-jsdom` includes: lock flow test, primitives render, RTL grep gate green; `npm run dev` → cold open lands on `/lock`, login with seeded user → empty dashboard shell with SyncBadge |
| **F2 — Core ops** | §4.2 dashboard, §4.3/4.4 chamber views (chart slot stubbed), §4.5–4.8 cycles (list/new/profile/migrate) | dashboard KPI cards render numbers from running API; create cycle offline → SyncBadge pending → online flush → idle; cycle profile shows schedule |
| **F3 — Environment** | DEV-2 `recharts`; `ChartCard` (§5) wired into chamber profile; manual readings (§4.4) incl. R11 markers + bands + gaps | chart test set in §8 matrix passes; live chamber shows band + a manual point after submitting §4.4 form; >24h window rejected client-side |
| **F4 — Harvest & inventory** | §4.9–4.14 | 3-row harvest with one invalid weight: row error, no enqueue; valid bulk offline → queued → server rows appear after flush; `STOCK_INSUFFICIENT` toast + rollback observable |
| **F5 — Sales & expenses** | §4.15–4.19 | invoice draft offline → pending → `invoice_no` appears post-flush in `<bdi>`; credit-guard server message surfaced verbatim; expense approve visible to owner only |
| **F6 — Reports & admin** | §4.20–4.24, §4.26, §4.27 | each report screen shows server numbers only (assert no client sums); `BE_INPUT_MISSING` inline notice observable with seeded incomplete cycle; owner-only routes hidden for others |
| **F7 — AI/QR/alerts & hardening** | §4.25, §4.28, §6.2/6.4; `QRScanner` + deep links; a11y pass; §8 test matrix completion; print sheets (DEV-7) | scan/manual `/r/b/X` → prefilled harvest; 501 state shows «غير متاح الآن» card, no fabricated result; `npm run build` → no size warning, `charts` chunk separate, `npm run test` fully green incl. backend suite untouched |

Prompt 4 (build) executes F1→F7 in exactly this order; do not parallelize F3 into F2 (chart stub boundary must stay).

### 10. Constraint coverage

| FE | Where satisfied |
|---|---|
| FE-1 Arabic RTL | §0 fact 2 (document dir kept), §2.4 + §7 logical-utility rule + grep gate §8 |
| FE-2 Bidi | §7 bdi isolation site list; smoke test pattern already in `src/test/ui/smoke.test.tsx` extended per §8 |
| FE-3 Offline-first | §3.1 write/read paths through Dexie-only cache (INV-5), SyncBadge pending state on every write §3.4, per-screen offline copy §4 |
| FE-4 No silent failure | §3.1 rollback+queue+`failed` surfaced with server Arabic (INV-4), §3.4 blocked/failed states, every screen has an error state §4 |
| FE-5 Derived from server | §3.3 rule + wrong-sum site list; §4 screen notes; report endpoints only (§4.21–4.24) |
| FE-6 Money-safe | §0 premise correction (integer piastres), `NumberField` money mode §2.3, `formatEgp` only §7, grep gate forbids `parseFloat` in UI money path §8 |
| FE-7 One-tap | §2.3 `Select`, §6.1 preset-source table per form, grade/status chips §4.4/4.9 |
| FE-8 Paginated + empty-safe | `DataTable` contract §2.3, five states per screen §4, no footer sums §3.3 |
| FE-9 Accessible | §2.3 primitive a11y props, §7 a11y list, §4 per-screen notes, ≥44px/56px values given |
| FE-10 Performance | §8: lazy routes, single lazy charts chunk, server bucketing §5, limit never raised |

### 11. Deviations from PRD / prompt

| ID | Item | Default taken | Why | Blast radius |
|---|---|---|---|---|
| D-1 | Router absent (fact 5) | add `react-router-dom` ^7 | QR deep links + restore-after-PIN + shareable reports | shell + all routes; firebase ok, see D-13 |
| D-2 | Chart lib absent (fact 6) | add `recharts`, lazy single chunk | bands/gaps/manual markers declarative | `ChartCard` only |
| D-3 | theme chamber token names ≠ code states | rename tokens to `chamber-{state}` keeping hexes (§2.2 map) | one vocabulary across schema/UI | one CSS commit + grep consumers |
| D-4 | motion lib absent | CSS keyframes only | needs = transitions/slide/shimmer | none |
| D-5 | `dexie-react-hooks` absent | add it | `useLiveQuery` read path, same family | hooks only |
| D-6 | Dark mode unspecified | light-only v1 | chamber glare, PRD §16 | none later: tokens ready |
| D-7 | money "decimal string" (prompt §3) vs code integer piastres | code authoritative (`money.ts`) | avoid two truth shapes | all money UI via `formatEgp` |
| D-8 | prompt §3 roles "Admin/Supervisor/Operator" | 5 implemented roles + `permissions[]` gating | code + PLAN-backend deviation 13.3 | nav matrix §1.3 only |
| D-9 | OS push notifications | in-app alert feed only | PRD §13.4 needs no push; v1 scope | alerts UX §6.4 |
| D-10 | `ai/diagnose` 501 (fact 12; 403/401 precedence) | honest unavailable card, never fake | prompt §9 hard don't | one screen state |
| D-11 | chart internals direction | `dir="ltr"` axis, Arabic labels outside | data-viz convention, bdi-safe | `ChartCard` wrapper |
| D-12 | week chart window | out of v1 (server ≤24h guard) | endpoint contract | window chips §5 |
| D-13 | Vercel SPA rewrite | deferred to Prompt 8 (flag: add `{"source":"/(.*)","destination":"/index.html"}` to `vercel.json`) | release-phase change | deep links on Vercel only until then |
| D-14 | QR sticker printing | v1 = settings print sheet w/ `qrcode` dep (DEV-7) | needed for §13.2 loop | print view only; scan unaffected |
| Q-1…6 | PRD §17 UI defaults | display rounding 2 dec · default grade **A** · default chamber status = derived from active cycle else «فارغة» · empty-state wording = the §4 strings · chart window 24h/15m · harvest unit **كجم** (boxes = كجم conversion label «صندوق ≈ 12 كجم» display-only) | §17 unanswered → defaults recorded | copy/format layer only |

### 12. Risks (ranked)

1. **Outbox UX under heat/gloves — double-submit & ordering.** `enqueueWrite` + `Idempotency-Key` (auto in `ApiClient`) is the safety net, but rapid duplicate taps create *distinct* keys. Mitigation: submit button locks while `pending` for that row (§4 pattern), `hasPendingWrite` guard on duplicate identical payloads, 429/409 conflict copy defined up front.
2. **recharts × React 19 compatibility & chunk size.** Mitigation: pin `recharts@^2.15` (React-19-capable line), lazy chunk + §8 size budgets, F3 is the first phase where it lands so the blast radius stays inside `ChartCard`.
3. **`BarcodeDetector` unavailability (iOS Safari).** Mitigation: `QRScanner` manual-code fallback is contractual (§6.2), never camera-only flows; deep-link text entry tested in §8.
4. **409 `CONFLICT_VERSION` on shared mutable rows (invoices draft, phases, settings).** Mitigation: dedicated `blocked` SyncBadge state (§3.4) with «اعملها من جديد» guidance; `If-Match` retry-after-refetch once silently, then surface — no silent data loss.
5. **AI expectations vs 501 reality.** Staff may expect diagnosis. Mitigation: copy frames it as «قريبًا» honestly (§4.25), operational-logs fallback keeps the clinical workflow moving, and the deterministic 48h forecast (§6.3) ships as the AI win.

---

## Definition-of-done self-check (§8 of the prompt)

- [x] Every file in prompt §2 verified (explorer pass) or reported missing — §0.
- [x] Every PRD screen requirement §7–§14 maps to a screen — §1.1 table covers §14, §7.1/7.2/7.3, §8, §11, §10, §12, §9, §3.2/3.3, settings.
- [x] Every screen has loading/empty/error/offline/success — §4 (29 route entries incl. guard view).
- [x] Tokens precede screens; 7 chamber-status + 3 grade colours named with hex values — §2.2.
- [x] Token file is CSS `@theme` in `src/styles/theme.css` — no `tailwind.config.*` planned anywhere.
- [x] One chart library chosen; `public/` assets + `src/main.tsx` handled — §0/§5/§8.
- [x] Router decision explicit with deep-link consequence — DEV-1 + §1.4.
- [x] No screen sums a paginated list; derived numbers named per screen — §3.3 + §4 notes.
- [x] Arabic copy per screen, Western digits, `Africa/Cairo`, EGP — §4/§7.
- [x] RTL concrete: logical utilities, mirrored vs fixed, bidi sites, portal `dir` — §2.4/§7.
- [x] ≥44px targets, labelled controls, `aria-live` planned — §2.2/§7/§4.
- [x] Every phase has a runnable exit criterion; every open question has a default + blast radius — §9/§11.
- [x] No code written; plan is the deliverable.

*End of PLAN-frontend.md. Next: `04-frontend-build.md` (F0 done → execute F1–F7).*
