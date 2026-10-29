# Mushroom System — Backend Build Report (P0–P7)

Build order and exit criteria from `PLAN-backend.md` §11. Every gate below was run in this
environment on 2026-10-24.

## Gate results

| Gate | Command | Result |
|---|---|---|
| Typecheck | `npm run lint` (`tsc --noEmit`) | **PASS** (0 errors) |
| Tests | `npm test` (`vitest run`) | **PASS** — 15 files, **111 tests** |
| Build | `npm run build` (`tsc -b && vite build`) | **BLOCKED** — `Could not resolve entry module "index.html"` (frontend not created; expected) |
| Seed idempotence | `npx tsx scripts/seed.ts` | run 1: `12 written, 0 unchanged`; run 2: `0 written, 12 unchanged (counters unchanged)` |
| Rules (static) | `npm run verify-rules` | 34 collections explicitly deny-all + catch-all; 33 composite indexes present |
| Rules (emulator) | `firebase emulators:exec` | **UNVERIFIED** — no Firestore emulator/Java in this environment |
| 100k regression | `npm run load-100k` | **PASS** on the memory adapter, 9.3 s total; Firestore-emulator variant **UNVERIFIED** |

## Phase status

| Phase | Delivered |
|---|---|
| **P0** | Configs, error envelope, structured logs, money/rounding, health, PIN hashing, legacy `/api/store` → 410. |
| **P1** | 34-collection schema with S/D fields, Firestore + memory repo adapters, deny-all rules, 33 composite indexes, idempotent `seed.ts`, `import-legacy.ts`, `verify-rules.ts`, P1 tests. |
| **P2** | PIN login (scrypt), lockout after 5 failures, 12 h HMAC session token carrying server role, revocation, one audit row per login, auth contract tests. |
| **P3** | Generic CRUD for the documented resources, cursor pagination (max 200, no `offset`), required `Idempotency-Key` + replay/mismatch, `If-Match` optimistic concurrency, derived-field rejection, one-active-cycle and closed-cycle guards, inventory/stock guards, invoices/payments/returns/expense approval, users/settings, audit log. |
| **P4** | Dexie `docs`/`outbox`/`meta` schema, token-in-memory `ApiClient`, outbox with rollback on 4xx, exponential backoff on 5xx/network, idempotent retries, delta sync on server-issued `server_time`, pending-write protection, `/sync/:collection` tombstones. |
| **P5** | Per-device base32 keys (hash + pepper), 200-reading ingest with per-row rejects and duplicate skip, manual override flag, readiness buckets capped at 288, 24 h range cap, 90-day prune script, env-deviation alerts, device CRUD. |
| **P6** | Pure cost engine (rent, BE, cost/kg, P&L, depreciation), largest-remainder allocation, cycle P&L/performance, overhead allocation report, dashboard KPIs, chamber/waste reports; the six §7.5 golden cases pass exactly and the report path performs zero writes. |
| **P7** | 100k regression harness (100,000 rows in 250×400 batches; exact sums; flat batch p95; 71,767th write; only per-cycle indexed reads), grep gate (no `@ts-ignore`, `any`, empty catch, skipped tests, `localStorage`), full gate run. |

## Observed 100k run

```
ok: true
totalRows: 100000, batches: 250
expectedNetG = reportedNetG = 12450000
expectedMaterials = reportedMaterials = 400 piastres
first-20 batch p95 ≈ 6.4 ms, last-20 p95 ≈ 3.8 ms
row 71,767 ≈ 0.035 ms vs row 1 ≈ 0.093 ms
list calls: 505, unindexed reads: 0
```

## Known gaps and honest limitations

1. **Firestore emulator / real Firestore**: all integration tests use `MemoryRepo`; no Firebase
   credentials were available. `FirestoreRepo` typechecks and mirrors the memory contract, but the
   emulator rule test and the emulator 100k run remain **UNVERIFIED**.
2. **Build**: blocked by the absent frontend (`index.html`, `src/main.tsx`), exactly as P0 recorded.
3. **BE formula ambiguity**: §7.2 prints `divRound(net × 1,000,000, dry)` but the §7.5 golden value
   `2469 bp` for `1234567 / 5000000` requires ×10,000 (basis-point semantics). The code follows the
   golden values (`2469`), since they are the stated acceptance numbers.
4. **Bulk row cap**: §3.4 caps `/production/bulk` at 50 rows; §9.2 describes 400-row API batches.
   The API enforces 50; the regression harness uses 400-row repository batches and labels itself a
   derivation-level run.
5. **Rate limiting**: implemented for `/auth/users` (30/min) and `/auth/login` (10/min per IP+user).
   The global 600 req/min and per-device 120/min limits from §3.1 are not wired.
6. **Credit check** compares cumulative invoiced sales against `credit_limit_piastres`; it does not
   yet subtract payments received.
7. **Cycle close** blocks draft/pending expenses but not draft invoices (`CYCLE_HAS_DRAFT_DOCS`
   partially covered).
8. **Alerts** implement environment deviation only; schedule due, low stock, credit and forecast
   notices are not included in `/alerts`.
9. **AI endpoints**: `/ai/diagnose` returns 501 `AI_NOT_CONFIGURED`; `/ai/forecast/harvest` returns
   `INSUFFICIENT_HISTORY` nulls until enough rows exist.
10. **Sync scope**: `sessions` is deliberately not syncable (besides the three documented exclusions)
    so session rows never leave the server.
11. **Denied-write audit rows** (closed cycle, role failure) are logged for login failures only;
    business denial rows are not yet written for every guard.
12. **Settings PATCH** is owner-only but validates only the document key, not each field's type.

## Files of interest

- API: `api/index.ts`, `api/routes/{auth,admin,master-data,production,cycles,inventory,sales,finance,telemetry,reports,sync}.ts`
- Core: `api/lib/{crud,guards,idempotency,auth,permissions,audit,cost-engine,allocation,aggregate,device-auth,gate}.ts`
- Client: `src/lib/data/{db,outbox,sync,api-client}.ts`, `src/lib/{money,errors}.ts`
- Scripts: `scripts/{seed,import-legacy,verify-rules,hash-pins,prune-telemetry,load-100k}.ts`
- Tests: `src/test/backend/p0…p7/**`, `src/test/client/offline.test.ts`
