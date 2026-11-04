# Mushroom System — Frontend Scaffold Merge Report

**Date:** 2026-10-25
**Workspace:** `New ( 1 ) Mushroom-System-main ` (trailing space is part of the real path)
**Inputs read:** `prd.md`, `PLAN-backend.md`, `BUILD-REPORT.md`, `prompts /03-frontend-plan.md`,
`prompts /04-frontend-build.md`, the scaffold at `../Mushroom-System-main/`
**Produced for:** `prompts /03-frontend-plan.md` (Frontend · Plan) → `04-frontend-build.md` (Frontend · Build)

> **Why this file exists.** Prompts 3 and 4 carried a `VERIFIED REPO STATE` table describing the
> **scaffold** directory (`../Mushroom-System-main/`, an AI Studio `react-example`), not the working
> copy where the backend was built. Following it as written would have had the frontend agent import
> `motion`, `lucide-react` and `recharts`, expect an `index.html` that was not there, and expect a
> Tailwind setup that was never installed. Both tables are corrected in place below.

---

## 0. Repo state (re-verified)

### 0.1 Commands actually run

| Command | Result |
|---|---|
| `find . -type f -not -path './node_modules/*'` | 78 project files; `api/` 41, `scripts/` 7, `src/` 30 |
| `for p in index.html '*.tsx' '*.jsx' '*.css' '*.vue' '*.svelte' components pages views; do find …` | **all zero** — no frontend UI artefact existed |
| `grep -rn "express\|firebase-admin\|zod\|api/lib" src/ --include=*.ts` | **none** — `src/` holds browser-only code |
| `tsc --noEmit` (before) | exit 0, 0 errors |
| `vitest run` (before) | 15 files, 111 tests, all pass |
| `npm run build` (before) | **exit 1** — `Could not resolve entry module "index.html"` |

### 0.2 Deltas against the scaffold prompt (one line each)

| Prompt fact | Claimed | Actual in the working copy |
|---|---|---|
| 1 | `src/` and `public/` do not exist | **False** — `src/` exists and is partly backend-owned; `public/` was absent |
| 2 | `index.html` exists, `lang="ar" dir="rtl"` | True in the scaffold, **absent** in the working copy |
| 3 | `/logo.svg`, `/logo.png`, `/og-image.png`, `/src/main.tsx` all missing | True — **all four were missing** |
| 4 | Tailwind 4 via `@tailwindcss/vite` | **False** — not installed |
| 6 | Two chart stacks installed | **False** — `chart.js`, `react-chartjs-2`, `recharts` all absent |
| 7 | `motion` + `lucide-react` installed | **False** — absent |
| 8 | `dexie` + `dexie-react-hooks` installed | Half false — `dexie` present, `dexie-react-hooks` absent |
| 9 | `vitest.config.ts` → single jsdom, setup file missing | **False** — two-project config (`api-node` + `client-jsdom`); setup file **exists** |
| 10 | `vite.config.ts` has `@` alias + `chunkSizeWarningLimit` | **False** — only `react()`, port 3000, `/api` proxy |
| 11 | no `vercel.json` | **False** — `vercel.json` exists |
| 10 (p4) | backend owns `src/db.ts`, `src/firebase-config.ts`, `src/firestore-service.ts` | **False** — those are scaffold names; the real offline layer is `src/lib/data/**` |

### 0.3 What this means for the build

The backend was a **greenfield** build — `PLAN-backend.md` §0 records that the workspace held only
`prd.md` and `prompts /`. The scaffold's `src/firebase-sync.ts`, `api/store.js` and `api/verify.js`
are **stale references to a template that was never migrated**; they must not be treated as a
contract. The real API surface is `PLAN-backend.md` §3.3/§3.4.

---

## 1. What was merged

| File | Action | Note |
|---|---|---|
| `index.html` | **copied** from scaffold | `lang="ar" dir="rtl"`, theme-color `#1d3f28`, OG/Twitter tags — kept verbatim |
| `public/og-image.png`, `public/logo.png` | **copied** from scaffold `image.png` | the real brand asset (golden mushroom, green leaves, 1254×1254) — not invented |
| `public/logo.svg` | **created (placeholder)** | minimal gold-cap + green-leaves mark; replace with the final vector logo |
| `src/styles/theme.css` | **created** | `@import "tailwindcss"` + `@theme`: brand, **7 chamber-status**, **3 grade**, 4 chart tokens, radii/shadow |
| `src/main.tsx` | **created** | mounts `App`, imports the stylesheet |
| `src/App.tsx` | **created** | F0 placeholder shell — proves RTL, tokens, money helper, bidi. **Not a product screen** |
| `src/test/ui/smoke.test.tsx` | **created** | 2 tests: RTL shell renders; money formats from piastres with `bdi` isolation |
| `tsconfig.json` | **merged** | added `baseUrl`/`paths @/*` + `allowImportingTsExtensions`; **every backend strict flag preserved** |
| `vite.config.ts` | **merged** | added `@` alias, `tailwindcss()` plugin, `chunkSizeWarningLimit: 2000`; kept port 3000 + `/api` proxy |
| `vitest.config.ts` | **extended** | added the `@` alias per project + `globals: true` on `client-jsdom`; **the node/jsdom split is untouched** |
| `prompts /03-frontend-plan.md` §2 | **corrected** | 13 facts re-verified; supersedes the 2026-10-22 table |
| `prompts /04-frontend-build.md` §2 | **corrected** | 12 facts re-verified; flags the stale scaffold names |
| `package.json` | **extended** | runtime: `react`, `react-dom`. dev: `@types/react(-dom)`, `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite`, `@testing-library/{react,dom,jest-dom,user-event}` |

**Not installed on purpose:** `chart.js`, `react-chartjs-2`, `recharts`, `motion`, `lucide-react`,
`dexie-react-hooks`, `react-router`, `firebase`. Each is a **recorded dependency decision** the
frontend plan must make before it needs it (prompt 4 §1.4). None is required by F0–F3.

---

## 2. Gate results after the merge

| Gate | Command | Result |
|---|---|---|
| Typecheck | `tsc --noEmit` | **PASS** — exit 0, 0 errors (was 0 before; still 0 with the frontend added) |
| Tests | `vitest run` | **PASS** — **16 files, 113 tests** (111 backend + 2 new UI) |
| Rules | `npm run verify-rules` | **PASS** — 34 collections deny-all + catch-all; 33 composite indexes |
| Build | `npm run build` | **PASS** — exit 0, 30 modules, `dist/` written. **Previously BLOCKED.** |
| Bundle | `dist/assets/index-*.js` | **224.88 kB** gzip 70.02 kB — under the 2000 kB limit (FE-10) |

`dist/` contents: `index.html`, `assets/index-*.js`, `assets/index-*.css`, `logo.png`, `logo.svg`,
`og-image.png`.

Served `dist/` over HTTP and confirmed: `/` → 200, `/assets/*.js` → 200 `text/javascript`,
`/assets/*.css` → 200 `text/css`, `/logo.svg` → 200 `image/svg+xml`, `/logo.png` and `/og-image.png`
→ 200 `image/png`. **No 404 for any referenced asset.** The served HTML carries
`<html lang="ar" dir="rtl">` and the Arabic copy is present in the bundle.

---

## 3. Backend integrity — proven, not asserted

A full backup was taken first (`api/`, `scripts/`, `src/`, `firestore.*`, `firebase.json`,
`vercel.json`, `.env.example`, `package*.json`, `tsconfig*`, `vite.config.ts`, `vitest.config.ts`,
`prd.md`, `PLAN-backend.md`, `prompts /`). After the merge, every backend file was diffed against it:

| Set | Result |
|---|---|
| `api/**` | **byte-identical** |
| `scripts/**` | **byte-identical** |
| `src/lib/**`, `src/test/**` (backend-owned) | **byte-identical** |
| `firestore.rules`, `firestore.indexes.json`, `firebase.json`, `.env.example` | **byte-identical** |

The backend's own gates still pass unchanged (111 of the 111 pre-existing tests; rules gate exit 0).
The P7 grep gate — which walks `api`, `src` and `scripts` for `@ts-ignore`, `any`, empty `catch`,
skipped tests and `localStorage` — still passes with the new frontend files present, so the frontend
shell respects the same discipline.

**One shared file was touched:** `vitest.config.ts` is not in either agent's owned list (prompt 2 §5
/ prompt 4 §5). It was extended, not replaced — the backend's `api-node` project is untouched, and
the `client-jsdom` project gained only `globals: true` and the `@` alias. Without those, every
frontend test would fail to resolve `@/src/...` and Testing Library's auto-cleanup would never
register.

---

## 4. Known gaps and honest limitations

1. **No chart or animation library.** F4 (environment charts) and any motion work need a recorded
   dependency decision first. The plan currently assumes two chart stacks exist; they do not.
2. **`public/logo.svg` is a placeholder.** It is a hand-written mark matching the brand colours, not
   the final vector logo.
3. **`src/App.tsx` is a placeholder.** It proves the build, RTL, tokens, money helper and bidi. It
   implements no screen and must be replaced by F1+.
4. **`dexie-react-hooks` is absent.** If the plan wants `useLiveQuery`, that is a dependency decision.
5. **`vercel.json` has no SPA rewrite.** `firebase.json` rewrites `**` → `/index.html`; Vercel needs
   the equivalent or deep links/QR entry will 404. Release (Prompt 8) owns this — flagged.
6. **The backend's own gaps are unchanged and still open** — see `BUILD-REPORT.md` §Known gaps: the
   Firestore emulator run is **UNVERIFIED** (every integration test uses `MemoryRepo`), and rate
   limiting is partial (only `/auth/users` and `/auth/login`).
7. **`tsconfig.json` now sets `allowImportingTsExtensions`.** The backend tree imports extensionless
   (`../errors`) and the frontend imports `@/src/...tsx` with an explicit extension; both resolve.

---

## 5. Definition of done (this merge)

- [x] `src/main.tsx` exists and `npm run build` succeeds; `/logo.svg`, `/logo.png`, `/og-image.png` resolve.
- [x] `index.html` keeps `lang="ar" dir="rtl"`; the head is untouched.
- [x] `@theme` tokens exist in CSS (no `tailwind.config.*`).
- [x] `@` alias resolves under **both** Vite and Vitest.
- [x] UI tests run in the existing `client-jsdom` project without breaking `api-node`.
- [x] Every backend file byte-identical to the pre-merge backup.
- [x] `tsc --noEmit` 0, `vitest run` 113/113, `verify-rules` OK, `npm run build` green.
- [x] Prompts 3 and 4 no longer describe a directory that does not exist.
- [ ] **Not done here:** any product screen, router decision, chart library, or backend change.

---

*End of merge report. Next: `prompts /03-frontend-plan.md` (Frontend · Plan mode) against this tree.*
