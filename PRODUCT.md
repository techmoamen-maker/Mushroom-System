# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

A white-button mushroom farm (Agaricus bisporus), run by the owner plus a small staff:
general-management admins (owner role), a shift supervisor (supervisor), and a
technical/harvesting lead operator (harvesting_lead). Login is by selecting a user and
entering a 4-digit PIN (token kept in memory only; refresh returns to the Lock screen —
intentional protection). The owner is non-technical and is the primary accountability
audience; staff enter most of the daily data.

## Product Purpose

A cloud ERP for a mushroom farm: chambers (GH01…), full production cycles through their
phases (empty→idle, prep→sanitation, spawn-run→incubation, case→casing,
harvest→cropping, pinning→steam_out, rest→maintenance), environmental monitoring with
sensors and allowed-limits charts, OPEX expenses, inventory receive/issue,
daily harvest by grade (A/B/C), sales, customers and invoices, and reports
(P&L, chamber performance, waste) plus AI diagnosis. Success means the owner can trust
the numbers and the staff can run the day's work from one place.

## Positioning

Aspiration wording exists in metadata ("الأول لمزارع الفطر" — the first fully-Arabic
integrated ERP for mushroom farms) but the user confirmed it is **not a binding market
claim**. The meaningful mechanism: an Arabic-first, RTL, cycle-specialized farm ERP with
money-tracked operations. Marketing claims must not be fabricated; use what is true.

## Operating Context

- Egyptian market: money is EGP stored as integer piastres, formatted only via
  `src/lib/money.ts` (`formatEgp`). Western digits (0-9) everywhere, no Arabic-Indic.
- UI is fully Arabic, document-level RTL (`lang="ar" dir="rtl"`); the project name stays
  English: "Mushroom System". English technical terms appear in parentheses inside Arabic copy
  so code search works.
- Usage is **both equally**: phones carried inside farm halls and a desktop in the office.
  Farm conditions assumed: bright greenhouse light, gloved/dirty hands, one-handed phone use.
  Connectivity can be weak; there is a floating sync pill (pending writes → outbox).
- Deployment: frontend on Vercel (`mushroom-system-app-phi.vercel.app`; the bare
  `mushroom-system-app.vercel.app` name is held by an unrelated older deployment), backend
  Convex `dynamic-rabbit-776` (dev deployment: `tame-lemming-550`). Production currently
  holds demo data stamped `created_by: "seed"`; seed PINs are public in the repo and must
  be rotated before real data.
- Installable PWA: manifest, service worker (`public/sw.js`), icons in `public/`.

## Capabilities and Constraints

- Confirmed surfaces: Lock, Dashboard, Chambers, ChamberProfile, Cycles, CycleNew,
  CycleProfile, CycleMigrate, Harvest, HarvestHistory, Inventory (+Receive/Issue/ItemProfile),
  Sales, Customers, InvoiceNew/Detail, Expenses, Reports (Perf/Pl/Chambers/Waste), AiDiagnose,
  Scan, QrRoutes, Settings, Users, OutboxFailed, NotFound.
- Roles gate actions (`RoleGate`); agent actions recorded in audit data; telemetry pruned.
- Chamber status colors are mapped to code enums, not scaffold names; harvest grades
  A/B/C use fixed colors; chart palette is fixed to one library (recharts).
- Auth tokens never persist across refresh (by design — do not "fix" this).

## Brand Commitments

- Name: "Mushroom System" stays English; Arabic title line "نظام مزارع الفطر".
- Typography: Cairo variable font (self-hosted), used for Arabic UI text.
- Assets: `public/logo.svg`, `public/logo.png`, `public/og-image.png` (large file —
  optimization candidates, not visual constraints).

## Evidence on Hand

- `prd.md` — merged technical & functional specification (Arabic-sourced, version 2.0).
- `HANDOVER-ar.md` — owner-facing handover with live URLs, demo-data state, role logins.
- `BUILD-REPORT.md`, `REVIEW-REPORT.md` — build and review records.
- No testimonials, case studies, or press exist. None may be invented.

## Product Principles

1. Operational truth first: numbers staff act on (money, weights, sensor readings) must be
   unambiguous and trusted; decoration never competes with them.
2. Farm-light-readable: any status readable in bright greenhouse light, with enough contrast
   and never relying on color alone (icons/labels accompany status color).
3. Glove-sized interaction: ≥44px touch targets, one-handed phone workflows that match
   desktop depth.
4. Arabic-first with English research handles: Arabic copy, Western digits, logical RTL
   utilities only.

## Accessibility & Inclusion

No WCAG-level standard or specific disability requirement was confirmed, but design for
farm conditions (user-confirmed): large touch targets usable with gloved or dirty hands,
high contrast readable in bright greenhouse light, large readable Arabic text, and status
colors that never rely on color alone (add icons or labels too).
