# SECURITY-REPORT.md — Mushroom System (Convex backend + Vercel frontend)

**Scope:** `convex/` + `src/` + Vercel site. DEV Convex `tame-lemming-550` used for attack-style
tests against demo data only. Production `dynamic-rabbit-776` read-only checks only
(unauthenticated requests, headers, bundle inspection). No production data written, changed, or
deleted. Generic security-suite template moved to `~/mushroom-archive/security-template/`.

**Method:** inventory of every public query/mutation/action/HTTP route derived from real code in
`convex/` and `src/`; unauthenticated access sweep; role-escalation sweep; IDOR/BOLA; mass
assignment; login PIN lockout/rate-limit/bypass; session expiry & logout invalidation; user
enumeration; data exposure (`pin_hash`, `key_hash`, secrets); money & inventory integrity
(idempotency, double-submit, negative/huge numbers, void rules); input validation & size limits;
Vercel security headers/CORS/cookie flags; `npm audit --production`; secrets scan of repo + git
history.

| # | What was tested | Result | Severity | Evidence | Fix |
|---|----------------|--------|----------|----------|-----|
| 1 | Unauthenticated access to every route (115 routes swept) | PASS | — | `GET/POST/PATCH/DELETE /api/expenses`, `/api/cycles`, `/api/auth/session`, `/api/auth/logout`, `/api/auth/pin`, `/api/sync/*`, `/api/users` → `401 AUTH_REQUIRED`, no `data` key. Verified on DEV `tame-lemming-550` and prod `dynamic-rabbit-776`. | None needed |
| 2 | Public routes reachable without token (`/health`, `/auth/users`, `/auth/login`, `/telemetry/ingest`, `/store`) | PASS | — | `/health` → 200; `/auth/users` → 200 tiles `{id,name,color}`; `/auth/login` wrong pin → `401 AUTH_INVALID_PIN`; `/telemetry/ingest` no pepper → `500 INTERNAL` (fail-closed), with pepper → `401 DEVICE_UNAUTHORIZED`; `/store` → `410 LEGACY_STORE_RETIRED`. | None needed |
| 3 | User enumeration via `/auth/auth/users` (public) | PASS (by design) | Medium | `GET /api/auth/users` returns all active users `{id, name, color}` without auth — used by the lock-screen tile list. Tiles contain only `id, name, color` (no role, no hash, no counter). | Documented intended public surface; no code change |
| 4 | User enumeration via `/auth/login` (unknown vs known user, wrong pin, inactive, locked) | PASS | Low | `user_id=999` → `AUTH_INVALID_PIN`; `user_id=1` wrong pin → `AUTH_INVALID_PIN` (identical); inactive user → `AUTH_USER_INACTIVE`; locked user → `AUTH_LOCKED` | Errors intentionally generic; inactive/locked distinguishable by design |
| 5 | Role escalation: worker/supervisor calling owner-only functions | PASS | — | Supervisor (user 3) on DEV: `POST /users` → `403 FORBIDDEN users.manage`; `POST /cycles/4/close` → `403 FORBIDDEN cycles.close`; `GET /users` → `403`. Owner-only legs (`users.manage`, `cycles.close`, `cycles.amend_closed`) enforced by `requireOwner`/`requirePermission`. | None needed |
| 6 | IDOR/BOLA — accessing other users' records by id | PASS | — | Generic `GET /api/<segment>/:id` requires `If-Match` + auth + permission; no row-level owner bypass. Special routes gated by permission. | None needed |
| 7 | Mass assignment (extra fields in create/patch) | PASS | — | `POST /customers` with extra `pin_hash`, `key_hash` → `400 VALIDATION_FAILED unknown field`. `parseWriteBody` rejects unknown fields and derived fields. | None needed |
| 8 | Login PIN rate limiting & lockout (10,000 combos) | PASS | — | 11 rapid wrong PINs on DEV → `429 RATE_LIMITED`; 5 failures → `423 AUTH_LOCKED`; lock counted from in-mutation read (concurrent-bypass fix verified by `security-accountability.test.ts`); wrong current PIN at `/auth/pin` counts toward lockout. | None needed |
| 9 | Session expiry & logout invalidation | PASS | — | `POST /auth/logout` → `204`; same bearer token on `GET /auth/session` → `401 AUTH_REVOKED`; session row revoked; TTL 12h absolute. | None needed |
| 10 | Data exposure: `pin_hash`/`key_hash` in responses | PASS | — | `/sync/users` strips `pin_hash`; `/sync/devices` strips `key_hash` (`sanitizeSyncRow`, `SERVER_ONLY_FIELDS`). Stored row not mutated (owner still logs in after sync). Errors return only `code`+`details`; `INTERNAL` → `{code:'INTERNAL'}`. | None needed |
| 11 | Sourcemaps / secrets in deployed bundle | FIXED | Medium | Before fix: `dist/assets/*.map` existed (publicly downloadable). After fix: `sourcemap: false` in `vite.config.ts`; `npm run build` emits no `.map` files. Secret scan of bundle: no `SESSION_SECRET`, `DEVICE_KEY_PEPPER`, `pin_hash`. | `vite.config.ts` `build.sourcemap = false` + regression test `sourcemap-config.test.ts` |
| 12 | IndexedDB cache not wiped on logout | FIXED | Medium | `clearSession()` previously only cleared the memory token, leaving Dexie cache for the next user on a shared device. | `clearSession()` now clears all Dexie tables + regression test `clear-session.test.tsx` |
| 13 | Money & inventory integrity: idempotency keys | PASS | — | Idempotency rows scoped `endpoint:userId:key`; same key+body replays; different body → `IDEMPOTENCY_MISMATCH`; cross-user same key → separate invoices. Verified by `security-accountability.test.ts`. | None needed |
| 14 | Money & inventory integrity: double submit / negative / huge numbers | PASS | — | `amount_piastres` validated `int(1, MONEY_CAP)`; negative → `400 VALIDATION_FAILED`; `production` `net<=gross`; `WEIGHT_CAP_G`; `MONEY_CAP_PIASTRES=1e10`. | None needed |
| 15 | Append-only / void rules cannot be bypassed | PASS | — | `payments`, `inventory_movements`, etc. append-only (no `update` leg). Invoice void via `DELETE /invoices/:id` requires `If-Match` + `sales.create`; void → status `void`, not deletion. Expense `guardUpdate` blocks changing decided expenses. | None needed |
| 16 | Input validation & size limits on every argument validator | PASS | — | `parseWriteBody` validates every field spec (text length, int min/max/safe-integer, enum, id, iso, phaseTemplate ≤12 entries, enumArray ≤20); `bodyCapFor` 64KB/256KB streaming cap; `readJsonBody` counts bytes as they arrive. | None needed |
| 17 | Vercel security headers (production frontend) | FAIL | High | Production `mushroom-system-app.vercel.app` root `/` returns **no** `Content-Security-Policy`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy` headers (only `Cache-Control` + `status 200`). vercel.json defines them but they are not applied to the SPA root / fallback route. | Fix vercel.json header routing so the catch-all rewrite route also emits security headers |
| 18 | CORS only for our origin | FAIL | High | Deployed DEV `tame-lemming-550` returns `Access-Control-Allow-Origin: *` for **every** origin (evil.example.com, localhost, any vercel.app). `corsOrigin()` reflects `*.vercel.app` via `VERCEL_ORIGIN_RE`. No `access-control-allow-credentials`. | Remove `VERCEL_ORIGIN_RE` wildcard; reflect only `ALLOWED_APP_ORIGINS` + localhost |
| 19 | Cookie flags | PASS | — | No session cookies used; token is bearer in `Authorization` header, held in memory only (not localStorage/cookies). | None needed |
| 20 | npm audit (production dependencies) | UNVERIFIED | Low | `npm audit --production` reports 8 moderate vulnerabilities in `uuid` (via `firebase-admin` → `google-gax` → `gaxios` → `uuid`; missing buffer bounds check). Fix available via `npm audit fix --force` but installs `firebase-admin@14.5.0` (breaking change). | Evaluate breaking-change upgrade; not applied in this sprint |
| 21 | Secrets scan of repo + git history (57 commits) | PASS | — | `git log --all -p` and working tree scanned for `SESSION_SECRET`, `DEVICE_KEY_PEPPER`, `PIN_HASH`, `private_key`, `sk-`, `live_`, Firebase/Convex keys: zero results. `.env.local` and `.env.*` ignored by `.gitignore` and untracked. | None needed |

**Unverified items:** #21 (npm audit — breaking change, not applied); production CSP headers (the production frontend returns no CSP — treated as FAIL #17 but header application needs Vercel config investigation).

## Fixes applied in this sprint

1. `vite.config.ts`: `build.sourcemap = false` — production bundle no longer emits `.map` files. Regression test: `src/test/client/sourcemap-config.test.ts`.
2. `src/hooks/runtime.ts`: `clearSession()` now clears all Dexie tables on logout so the next user on a shared device cannot read the previous user's cache. Regression test: `src/test/ui/clear-session.test.tsx`.

## Verification

- `npm run lint` — PASS (tsc --noEmit clean)
- `npm test` — PASS: 122 files, 1156 tests
- `npm run convex:test` — PASS: 35 files, 428 tests
- `npm run build` — PASS: no sourcemaps emitted
