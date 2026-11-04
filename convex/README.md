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
npm run convex:dev     # npx convex dev — link the project, push schema + functions, then watch
npm run convex:push    # npx convex dev --once — push once and exit
npm run convex:seed    # npx convex run seed_node:run '{}' — dev fixtures
npm run convex:test    # npx vitest run src/test/backend/p10 — behavior tests, in memory, no deployment
```

Every command above targets the **development** deployment; `npx convex dev` and `npx convex run` do so by
default and none of these scripts passes `--prod`. `npx convex deploy` is the production push and is a
separate, deliberately unscripted step.

`SESSION_SECRET` (≥32 chars) must be set on the deployment or the API refuses to mint tokens:
`npx convex env set SESSION_SECRET <value>`. No secret belongs in this directory or in git.

Seeding runs over the CLI: `seed_node:run` is an internal **action** (`npx convex run` reaches internal
functions), `'use node'` so `node:crypto`'s scrypt can hash the four documented dev PINs the same way
`scripts/seed.ts` does, and it calls the `seedDev` mutation in `seed.ts` that writes the rows. It is
idempotent — `seedDev` answers `{written, skipped}` and leaves rows that already exist alone.
`scripts/seed.ts` remains the Firestore side.

The app finds this backend through one build variable: `VITE_CONVEX_SITE_URL`
(`https://<slug>.convex.site`). `src/hooks/runtime.ts:apiBaseUrl()` turns it into
`<site>/api`, which is where `http.ts` serves the same routes Express serves locally. Unset, the client
stays on the relative `/api` and the Vite proxy keeps the Express server reachable — that is the rollback
path, and it is also what every test runs against (`vitest.config.ts` pins the variable empty so no test
can reach a deployment).

## Two rules this backend exists to keep

- **A cost enters the P&L once.** The maintenance pool sums only approved `expenses` rows of type
  `maintenance`; `maintenance_logs` is the schedule the PRD asks for and contributes no money
  (`lib/aggregate.ts`, decided 2026-11-03, `PLAN-backend.md` §13.28).
- **Only the P&L is called profit.** The report window answers `margin_piastres`; `net_profit_piastres`
  belongs to `lib/cost_engine.ts` alone (`reports_ops.ts`, §13.29).

Offline-first is `src/lib/data/`'s job (Dexie cache + outbox), not this directory's: Convex keeps
nothing on the device. `src/test/backend/p10/offline-outbox-convex.test.ts` drives that client against the
HTTP surface here — queued while disconnected, replayed on reconnect, pulled back through `/sync`.
