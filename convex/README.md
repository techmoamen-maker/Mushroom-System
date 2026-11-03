# `convex/` — the backend

This directory is the farm's system of record: schema, functions, the HTTP surface the app calls, and
the seed. It reimplements the Express API in `api/` over Convex, route for route, with the same
business rules (integer piastres, `divRound` half-up, approval before money counts, seven cost pools).

Read this first, then `convex/schema.ts`.

## Layout

| File | What lives there |
|---|---|
| `schema.ts` | 35 tables. `storedFields` = mutable documents, `appendOnlyFields` = written once and never changed. `syncIndexes()` adds the three indexes every offline-pulled table needs. |
| `lib/resources.ts` | The field-level validator surface: one config per collection (segments, permissions, filters, caps). Mirrors `api/lib/resources.ts`. |
| `lib/db.ts` | Scans, keyset pagination, cursors, and the `/sync` page. |
| `lib/crud.ts`, `lib/guards.ts`, `lib/fields.ts` | Create/update/soft-delete, permission and ownership checks, body validation. |
| `lib/cost_engine.ts`, `lib/aggregate.ts`, `lib/allocation.ts`, `lib/money.ts` | The P&L, the per-cycle sums behind every report, overhead allocation, piastres arithmetic. |
| `http.ts` + `gateway.ts` | The `/api/*` HTTP router: verbs, auth, CORS, body caps, error shape. |
| `special_routes.ts` → `*_ops.ts` | The named endpoints (`/cycles/:id/close`, `/inventory/issue`, `/reports/*`, …). |
| `auth.ts`, `auth_node.ts`, `lib/token.ts`, `lib/device_auth.ts` | User-id + 4-digit PIN over an HMAC bearer token, lockout, rate limits, and the `x-device-key` lane for sensors. |
| `data.ts` | Generic CRUD, `/sync/:collection`, `/health`. |
| `seed.ts`, `seed_node.ts` | Dev fixtures — the same farm `scripts/seed.ts` builds for Firestore. |
| `_test_modules.ts` | The module glob `convex-test` loads; used only by the tests. |

## Running it

```bash
npx convex dev                          # link the project, push schema, watch functions (development)
npx vitest run src/test/backend/p10     # behavior tests against this backend, in memory
```

`SESSION_SECRET` (≥32 chars) must be set on the deployment or the API refuses to mint tokens. No secret
belongs in this directory or in git.

Seeding is **not wired up yet**: `seed.ts` (a dev-only fixture mutation) and `seed_node.ts` (the action
that hashes the documented PINs and calls it) exist, but nothing invokes them and both are internal
functions, which the CLI cannot call directly. `scripts/seed.ts` is still the Firestore side. See
`REVIEW-REPORT.md`.

## Two rules this backend exists to keep

- **A cost enters the P&L once.** The maintenance pool sums only approved `expenses` rows of type
  `maintenance`; `maintenance_logs` is the schedule the PRD asks for and contributes no money
  (`lib/aggregate.ts`, decided 2026-11-03, `PLAN-backend.md` §13.28).
- **Only the P&L is called profit.** The report window answers `margin_piastres`; `net_profit_piastres`
  belongs to `lib/cost_engine.ts` alone (`reports_ops.ts`, §13.29).

Offline-first is `src/lib/data/`'s job (Dexie cache + outbox), not this directory's: Convex keeps
nothing on the device.
