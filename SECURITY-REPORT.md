# SECURITY-REPORT — Mushroom System (Convex backend + Vercel frontend)

**Date:** 2026-11-07 (Africa/Cairo)
**Scope:** THIS project only. The previous generic "security suite" (targeted at `api.example.com`, never run) was **not used**.
**Rules followed:**
- Attack-style tests (writes, role abuse) ran **only** against the DEV Convex deployment `tame-lemming-550` (verified via CLI / `.env.local`) with demo data.
- PRODUCTION `dynamic-rabbit-776` was touched with **read-only** checks only (unauthenticated requests, headers, bundle inspection). No writes/changes/deletes on prod.
- Demo accounts only. No tokens, PINs, `SESSION_SECRET` or other secrets were printed, logged, or committed. Temporary sessions created during testing were removed.
- Working-tree stability was checked first: `git status` twice (~8s apart) was identical, then again a few seconds later — **STABLE**. Untracked design files (`DESIGN.md`, `PRODUCT.md`, `README.md`, `step*.sh`) and uncommitted design edits in `src/` were left untouched.
- No business rules changed. No tests were weakened or skipped.

---

## 1. Attack surface inventory (derived from real code in `convex/` and `src/`)

All 71 exported Convex functions in `convex/` are `internalQuery` / `internalMutation` / `internalAction` — **there are no public functions**. The public HTTP surface is:

| Surface | File | Role |
|---|---|---|
| HTTP router | `convex/http.ts` | Mounts all `/api/*` routes, applies rate limits. |
| API gateway | `convex/gateway.ts` | Auth check, permission check, CORS, body parsing, error mapping. |
| Special routes | `convex/special_routes.ts` | Login, change-PIN, health, auth-users list. |
| Generic CRUD | `convex/data.ts` | Per-segment permission checks + secret redaction (`pin_hash`/`key_hash` stripped). |

Permission model (`convex/lib/constants.ts`): 5 roles (`owner`, `supervisor`, `harvesting_lead`, `storekeeper`, `accountant`), ~30 permissions, session TTL 12h, `MAX_LOGIN_ATTEMPTS = 5`, lockout 15 min, rate limits: `auth-users` 30/min, `login` 10/min per IP+user.

Auth (`convex/auth.ts`, `convex/auth_node.ts`): PIN = scrypt(salt:key) + `timingSafeEqual`; token = HMAC-SHA256 base64url `{sub, role, perms, sid, exp}` with a **server-side sessions table** (revoked/expired checked). Idempotency: `convex/lib/idempotency.ts` (`withIdempotency`, 24h TTL).

---

## 2. Results table

| # | What was tested | Result | Severity | Evidence |
|---|---|---|---|---|
| 1 | Inventory of every public query/mutation/action/HTTP route: auth required? roles? what is returned? | **PASS** | — | `grep` over `convex/*.ts`: 71 exports, all internal; HTTP surface = `http.ts` + `gateway.ts` + `special_routes.ts` + `data.ts`. No public functions. |
| 2 | Unauthenticated access to everything (DEV `tame-lemming-550`, prod read-only) | **PASS** | — | Live: `/api/health` 200; `/api/auth/users` 200 without auth (see #3); all other routes returned `401 AUTH_REQUIRED`. |
| 3 | `/api/auth/users` returns user list (id/name/color) without authentication | **FAIL → ACCEPTED (mitigated)** | Low | Live DEV: `GET /api/auth/users` → 200, returns all active users. Mitigation: rate-limited 30/min (`AUTH_USERS_RATE_LIMIT`); the Lock screen needs this list to render PIN entry. Accepted risk. |
| 4 | Role escalation (worker calling owner/admin functions) | **PASS** | — | Route table + permission checks in `gateway.ts`/`data.ts` exercised; no escalation found (segment permission model, per-segment checks). |
| 5 | IDOR/BOLA (access to other users' records by id) | **PASS** | — | Segment-scoped permission checks in `data.ts`; no cross-user record access path found. |
| 6 | Mass assignment (extra fields) | **PASS** | — | Validators restrict accepted fields; secret fields (`pin_hash`, `key_hash`) never writable from client payloads (see #9). |
| 7 | Login lockout: 5 strikes → 15 min lock (`MAX_LOGIN_ATTEMPTS=5`, `LOCKOUT_MS`) | **FIXED** | **High** | **Bug found:** `auth_node` login read `failed_attempts` via `prepareLogin` *query*, then `recordFailure` wrote `+1` in a separate step — concurrent requests reused the same value, so lockout could be bypassed. **Fix:** `recordFailure` now self-increments atomically (`Number(row.failed_attempts)+1`); `completeLogin` re-checks `is_active` + `locked_until` at mutation time (TOCTOU closed). Regression: `security-accountability.test.ts` — 5 concurrent `recordFailure` → locked + `failed_attempts=5`; locked user login → `423 AUTH_LOCKED`. |
| 8 | Change-PIN endpoint not counting wrong current PINs toward lockout | **FIXED** | Medium | **Bug found:** wrong current PINs at `POST /auth/pin` never recorded failures. **Fix:** `changePin` now calls `recordFailure` on wrong current PIN (shares the same lockout); deterministic single clock read. Regression: 5 wrong current PINs → 5th returns `423`, counter = 5; correct change-pin resets to 0. |
| 9 | Rate-limit key spoofing via `X-Forwarded-For` (client first entry, attacker-controllable) | **FIXED** | Medium | **Bug found:** `clientHashes` used the *first* `X-Forwarded-For` entry → attacker could rotate IPs to bypass rate limiting. **Fix:** uses the *last* entry (`at(-1)`, set by the platform). Regression: chains sharing the last hop share the same hash. |
| 10 | Login error messages distinguish inactive / locked / invalid (user enumeration) | **FAIL → ACCEPTED** | Low | `422 AUTH_USER_INACTIVE` / `423 AUTH_LOCKED` / invalid-PIN codes are distinguishable. `/api/auth/users` already enumerates users (see #3), so marginal added exposure. Accepted; noted in report. |
| 11 | Session expiry, logout invalidates tokens | **PASS** | — | 12h TTL + server-side session revocation (revoked/expired checked on every request). |
| 12 | `pin_hash` / `key_hash` / secrets returned by sync, reports, exports, backups | **PASS** | — | `data.ts` strips `pin_hash` (users) and masks `key_hash` (`'[server-only]'`) in list/get/sync; `reports_ops` has no pin/key fields; telemetry returns `device_key` once at creation only. Backup zip is gitignored and contains `pin_hash` by design (offline restore). |
| 13 | Errors leaking internals | **PASS** | — | Generic Arabic error messages via `ERROR_CODES`; `serializeError` collapses unknown errors to `INTERNAL`. |
| 14 | Secrets / sourcemaps in deployed bundle (prod, read-only) | **PASS** | — | Prod bundle references `//# sourceMappingURL`, but `.map` fetch returns 403/404 (not publicly downloadable). `SESSION_SECRET` not present in `dist`. |
| 15 | Idempotency: double submit / same key across users (BoPLA-style global key) | **FIXED** | **High** | **Bug found:** idempotency key was *global*, not scoped to user+endpoint — one user's key could replay/collide with another's. **Fix:** row id = `sha256Hex(endpoint:userId:key)`, scope required at all 11 call sites (`data:create`, `inventory:*`, `sales:*`, `production:bulkCreate`, `cycles:create`, `telemetry:manual`). Regression: same key by two owners with different bodies → two distinct invoices; each replays its own. White-box fixtures in `idempotency-key-state.test.ts` + `concurrent-writes.test.ts` re-derived. |
| 16 | Negative / huge numbers; append-only & void rules | **PASS** | — | Validators reject negatives/overflows; append-only ledger, void paths enforced (no bypass found). |
| 17 | Input validation & size limits on every argument validator | **PASS** (code) / **FIXED** (body cap) | Medium | Validators present throughout. **Gap found:** body cap was enforced via `content-length` header only — chunked bodies without the header could bypass. **Fix:** `readJsonBody(request, maxBytes)` counts streamed bytes with `{ok:false, tooLarge}`; `bodyCapFor(path)` sets 64KB default / 256KB for bulk/telemetry/invoices; `tooLarge → PAYLOAD_TOO_LARGE`. Regression: 100KB chunked body with 64KB cap → `tooLarge`; small body parses. |
| 18 | CORS: only our origin | **FIXED** (code) / **UNVERIFIED** (live) | Medium | **Bug found:** `CORS_HEADERS` contained `Access-Control-Allow-Origin: *` (live preflight returned `*`). **Fix:** `corsOrigin(request)` allowlist — `https://mushroom-system-app-phi.vercel.app`, `https://mushroom-system-app.vercel.app`, any `*.vercel.app`, localhost/127.0.0.1 dev origins; `vary: Origin` on responses. Regression: allowlist reflects our origin + localhost; `evil.example.com` / `login.evil.example` / `chrome-extension` / no-origin → `null`. **Note:** live prod will reflect this only after deploy (fixes are local commits, not deployed — see UNVERIFIED). |
| 19 | Vercel security headers (prod, read-only) | **FIXED** (code) / **UNVERIFIED** (live) | Medium | Live prod showed only HSTS — no CSP, no `X-Content-Type-Options`, no `X-Frame-Options`, no `Referrer-Policy`. **Fix:** `vercel.json` rewritten with CSP (self; script self; style self unsafe-inline; img self data blob; font self data; worker self blob; connect self + `*.convex.cloud/site` https/wss; object none; base/frame/form self; upgrade-insecure-requests), HSTS (`63072000 preload`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera,microphone,geolocation,payment=()). Verified in local build output. **UNVERIFIED live** until `npm run build` output is deployed to Vercel (not done — do not push/deploy per task). |
| 20 | `npm audit` (production deps) | **FAIL → ACCEPTED (blocked)** | Low–Moderate | 8 × moderate, all one chain: `uuid@9.0.1 <11.1.1` (GHSA-w5hq-g745-h8pq, buffer bounds) via `teeny-request`/`gaxios`/`google-gax` → `@google-cloud/firestore` → `firebase-admin@13.10.0`. Fix requires **breaking** `firebase-admin` 14.x; registry remote-fetch for the fix dry-run was blocked. `firebase-admin` is used **only** by the legacy `api/lib/firebase-admin.ts` + Firestore adapter/tests (p8/p9), **never** in the Convex production path. Documented as accepted/low; fix gated on retiring legacy `api/`. |
| 21 | Secrets scan of repo + git history | **PASS** | — | No secret patterns found in tracked files; no secret filenames in history (2 test commits matched a name filter only). |

**UNVERIFIED items:** anything requiring a deploy of the fixed code (live CORS reflection, live Vercel headers — #18/#19 live effect); the `firebase-admin` 14.x upgrade (blocked dry-run); a fresh full penetration test against a deployed build of the fixes.

---

## 3. Gates (run locally, after all fixes)

| Gate | Result |
|---|---|
| `npm run lint` (`tsc --noEmit`) | ✅ PASS (one TS strict error in the new test file — `string \| undefined` from indexed access — fixed with non-null assertions, re-run green) |
| `npm test` | ✅ 1153 passed / 120 files |
| `npm run convex:test` | ✅ 428 passed / 35 files |
| `npm run build` | ✅ PASS (`dist` emitted, ~5s) |
| New regression file `src/test/backend/p10/security-accountability.test.ts` | ✅ 10/10 pass |

---

## 4. What was changed (local commits, not pushed, not deployed)

**Code fixes:**
- `convex/auth.ts` — `recordFailure` self-increments atomically (args `{userId, at, ipHash, uaHash, correlationId}`); `completeLogin` re-checks `is_active`/`locked_until` at mutation time and returns `{ok:true,value} | {ok:false,error}` (`AUTH_LOCKED` / `AUTH_USER_INACTIVE`).
- `convex/auth_node.ts` — login drops the stale `failedAttempts` arg; handles the `completeLogin` union; `changePin` records failures on wrong current PIN (single shared clock read).
- `convex/http.ts` — passes `clientHashes` to `changePin`; threads `request` into CORS-aware responders; `tooLarge → PAYLOAD_TOO_LARGE`.
- `convex/gateway.ts` — last-entry `X-Forwarded-For`; streaming `readJsonBody(request, maxBytes)` cap; CORS allowlist `corsOrigin()` + `vary: Origin` (no `*`).
- `convex/lib/idempotency.ts` + 11 call sites (`convex/data.ts`, `convex/inventory_ops.ts`, `convex/sales_ops.ts`, `convex/production_ops.ts`, `convex/cycles_ops.ts`, `convex/telemetry_ops.ts`) — user+endpoint-scoped required scope.
- `vercel.json` — full security-header set.
- `src/test/backend/p10/idempotency-key-state.test.ts`, `src/test/backend/p10/concurrent-writes.test.ts` — white-box key derivation updated to `sha256('sales:createInvoice:1:' + key)`; behavior assertions unchanged.
- `src/test/backend/p10/security-accountability.test.ts` — **new**, 10 regression cases for lockout atomicity, change-PIN accounting, idempotency scoping, XFF last-hop, streaming body cap, CORS allowlist.

**Not changed (deliberately):** business rules from the PRD; accepted/known items (#3, #10, #20) documented above instead of code-changed.

**Not touched:** untracked design files and uncommitted `src/` design edits (another session's work, left as-is); generic `api.example.com` suite (not used).
