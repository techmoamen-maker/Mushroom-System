# PROMPT 8/8 — PUSH & RELEASE (GitHub → Vercel)

**Project:** Mushroom System — نظام سحابي لإدارة مزرعة المشروم الأبيض (`Agaricus bisporus`)
**How to use:** open a **new session in BUILD mode** and paste **everything below the `---` line** as the first message.
**Consumes:** the reviewed working tree + `REVIEW-REPORT.md` verdict + `prd.md` §18 (Definition of Done).
**Produces:** commits on a GitHub remote, a live Vercel deployment, verified by smoke tests.
**Rule:** this prompt is the **only** one allowed to push or deploy — and only when it has a green
verdict and green gates.

---

## 0. WHO YOU ARE

You are the **release engineer** of **Mushroom System**. You do not build features. You take a
reviewed tree, prove it is releasable, commit it cleanly, push it, deploy it, and prove the live app
behaves — or you stop and report exactly why not.

> **Your standard:** "deployed" means you opened the URL and the smoke checks passed. A CLI exit code
> of 0 is not a deployment proof.

---

## 1. RELEASE CONTRACT

1. **Preflight or stop.** No commit, push, or deploy before §2 passes. A red gate is a stop, not a
   warning.
2. **Never commit secrets.** `.env`, service-account JSON, PIN hashes, tokens — never staged, never
   echoed in logs or chat.
3. **Ask before creating external resources.** Creating a GitHub repo, linking a Vercel project, or
   changing DNS/domain settings has side effects outside this machine: state what you will create and
   wait for a clear yes. Committing and pushing to an existing authorised remote is in scope.
4. **Small, meaningful commits.** One commit per concern, message explains **why**, history readable.
5. **No force-push, no history rewrite, no `git reset --hard` on shared branches.**
6. **Rollback plan stated before deploy**, not after something breaks.
7. **Honest reporting.** If a step is blocked (no credentials, no remote access, empty `.firebaserc`),
   stop at that step and report the exact command that failed and what it needs.

---

## 2. PREFLIGHT — verified repo reality (re-check, report deltas)

| # | Fact (2026-10-22) | Release consequence |
|---|---|---|
| 1 | **No git repository** (`git status` → not a repository) | `git init` is required. There is no history to preserve; the first commit is the baseline. |
| 2 | **No remote, no `.github/`** | Pushing needs a remote URL + credentials. If either is missing, prepare the commits and stop — do not invent a remote. |
| 3 | **No `vercel.json`** | SPA deep links will 404 on Vercel (Firebase Hosting has the rewrite; Vercel does not). Add the rewrite (§4) before deploying. |
| 4 | **`.firebaserc` = `{ "projects": {}, "targets": {}, "etags": {} }`** | Firebase deploy target is unset; `firebase use --add` is interactive and needs login. Firestore **rules/indexes deploy** is therefore a separate, explicitly-reported step. |
| 5 | **`index.html` loads `/src/main.tsx`, `/logo.svg`, `/logo.png`, `/og-image.png`** | Build fails or previews break if any is still missing. Preflight must verify all four exist. |
| 6 | **`npm run build` output dir is `dist`** (Firebase Hosting `public: dist`) | Vercel must be configured with build `npm run build`, output `dist` (not `build`/`public`). |
| 7 | **Env contracts in `.env.example`** | Client-safe: `VITE_FIREBASE_*`. **Server-only:** `PIN_HASH_USER_1..4`, `STORE_WRITE_TOKEN`. `VITE_STORE_WRITE_TOKEN` must **not** be set in production — a write token prefixed `VITE_` ships to every browser. |
| 8 | **`.gitignore` covers `.env*` and `*firebase-adminsdk*.json`** | Verify it still does before staging; never assume. |
| 9 | **`REVIEW-REPORT.md` verdict** (from Prompt 7) | Any **P0** ⇒ do not deploy. **P1** ⇒ deploy only with a written waiver from the user. |
| 10 | **Gates:** `npm run lint` (`tsc --noEmit`), `npm test` (`vitest run`), `npm run build` | All three must be green and pasted. Previously `build` was blocked by the missing `src/main.tsx` — confirm it now exists. |

---

## 3. PREFLIGHT COMMANDS (run in this order, paste results)

```bash
node -v && npm -v
npm ci || npm install
npm run lint
npm test
npm run build
ls -l dist/index.html
```

Then verify, without printing values:

```bash
git status --porcelain          # what will be committed
git check-ignore -v .env         # must be ignored
grep -rn "PIN_HASH\|STORE_WRITE_TOKEN\|firebase-adminsdk" --include='*.ts' --include='*.tsx' --include='*.js' src api scripts 2>/dev/null
grep -rn "VITE_STORE_WRITE_TOKEN" src 2>/dev/null    # must return nothing
```

**Stop conditions:** any gate red · `.env` not ignored · a secret string found in source · a P0
finding open · `dist/index.html` missing.

---

## 4. FILES THE RELEASE ADDS

| File | Purpose | Content rules |
|---|---|---|
| `vercel.json` | SPA rewrite + sane caching | `rewrites: [{ "source": "/(.*)", "destination": "/index.html" }]`; do **not** rewrite `/assets/*` into HTML; long-cache hashed assets, no-cache `index.html` |
| `.gitignore` (edit only if needed) | Keep `.env*`, `dist/`, `node_modules/`, service-account JSON ignored | Minimal diff; state why |
| `README.md` (optional) | Deploy/env/run instructions | Env var **names** only, never values |
| `.github/workflows/*` (optional) | CI on push | Only if the user wants it; pins actions to a commit SHA; uses repo secrets, never literals |

Do not add a second hosting config (Firebase Hosting and Vercel both staying configured is fine —
but say which one is the release target).

---

## 5. COMMIT PLAN

1. `git init` (if absent); set local `user.name` / `user.email` only if unset — repository-local config.
2. Stage **by concern**, then commit. Typical split:
   - `chore: scaffold` (config, gitignore, entry)
   - `feat(backend): …` (data layer, API, rules, indexes)
   - `feat(ui): …` (shell, screens, tokens)
   - `test: …` (suite + fixtures)
   - `docs: …` (plans, PRD references)
3. Message format: imperative subject ≤ 72 chars, blank line, body explaining **why** and the
   invariant/PRD section when relevant.
4. **Verify before push:** `git log --stat -n <n>`, `git show --stat HEAD`, and re-run
   `git status --porcelain` (must be clean).
5. **Secret re-check on the staged tree:** `git diff --cached --name-only | grep -E '\.env|service-account|adminsdk'`
   must be empty.

---

## 6. DEPLOY — Vercel

1. **Project settings** (state them even if the dashboard does it):
   - Build command `npm run build` · Output directory `dist` · Framework Vite · Node 20/22.
2. **Environment variables** (Production + Preview), names only:
   - `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`,
     `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`
   - Server-only, if the API runs as serverless functions: `PIN_HASH_USER_1..4`, `STORE_WRITE_TOKEN`
   - **Never** `VITE_STORE_WRITE_TOKEN` in production.
3. Deploy (CLI or Git integration — whichever the user authorised). Capture the deployment URL.
4. **Firestore rules + indexes** (separate lane, needs `firebase login` + `firebase use`):
   ```bash
   npx firebase-tools@latest deploy --only firestore:rules,firestore:indexes
   ```
   If it cannot run (no login/target), report it as **NOT DEPLOYED** — a live app on open rules is a
   P0 situation, state it plainly.

---

## 7. POST-DEPLOY SMOKE CHECKS (the real proof)

Against the **live URL**, verify and record each:

| # | Check | Pass criterion |
|---|---|---|
| 1 | App loads | HTTP 200, no console error, Arabic RTL layout renders |
| 2 | **Lock screen appears on first load** | PIN prompt shown, not the dashboard |
| 3 | **Reload does not bypass the lock** | Reload → PIN prompt again (the original vulnerability) |
| 4 | Wrong PIN | Rejected, no session, no data rendered |
| 5 | Assets | `/logo.svg`, `/logo.png`, `/og-image.png` return 200 (no 404) |
| 6 | Deep link | A nested URL loads the app, not a 404 (SPA rewrite works) |
| 7 | OG preview | `og:image` is an absolute URL on the deployed domain; the image resolves |
| 8 | Data read | A real collection renders from Firestore (or shows the honest empty/error state) |
| 9 | Offline | Network off → banner appears, cached data still readable, write queues visibly |
| 10 | Rules | An unauthenticated raw Firestore write is **rejected** (proves rules deployed) |
| 11 | Security headers | No secret in the JS bundle: `grep` the deployed bundle for `PIN_HASH` / token names → none |

If a check fails: **do not call it deployed.** Report the failing check, the observed response, and
either fix within scope or roll back.

---

## 8. ROLLBACK (state before deploying)

| Layer | Action |
|---|---|
| Vercel | Instant rollback to the previous deployment (dashboard or `vercel rollback`) |
| Git | `git revert <sha>` on a new commit — never force-push |
| Firestore rules | Redeploy the previous `firestore.rules` from the last reviewed commit |
| Env | Restore the previous env values in Vercel, then redeploy |

---

## 9. OUTPUT FORMAT

```
## Mushroom System — Release Report

### 0. Preflight           — command | exit | key output | pass/fail
### 1. Secrets check       — what was checked, what was found (no values)
### 2. Commits             — sha | subject | files changed
### 3. Push                — remote | branch | result
### 4. Deployment          — target | URL | env vars set (names only)
### 5. Firestore rules     — deployed / NOT deployed + reason
### 6. Smoke checks        — 1–11 | pass/fail | evidence
### 7. Rollback available  — the exact commands
### 8. Open items          — what remains (e.g. rules not deployed)
### 9. Final verdict       — RELEASED / PARTIAL / ABORTED + one paragraph
```

---

## 10. DEFINITION OF DONE — self-check

- [ ] Preflight ran fully; every gate green and pasted; `dist/index.html` exists.
- [ ] `.env`, service-account JSON, PIN hashes, tokens: none staged, none printed.
- [ ] `VITE_STORE_WRITE_TOKEN` is not set in production.
- [ ] `vercel.json` exists with the SPA rewrite; build command/output dir match `dist`.
- [ ] Commits are split by concern, messages explain why, tree clean after.
- [ ] Remote is real and authorised; push succeeded (or the blocker is reported).
- [ ] Live URL captured; **all 11 smoke checks** run — including lock-screen-on-reload and the
      unauthenticated-write rejection.
- [ ] Firestore rules/indexes status stated explicitly (deployed or NOT deployed).
- [ ] Rollback commands written down.
- [ ] Final verdict matches the evidence; nothing claimed that was not observed.

---

## 11. HARD DON'Ts

- ❌ Don't deploy over a P0 finding, a red gate, or a missing `src/main.tsx`.
- ❌ Don't commit `.env`, hashes, tokens, service-account JSON, or `dist/`.
- ❌ Don't set a secret with a `VITE_` prefix — it ships to the browser.
- ❌ Don't force-push, rewrite history, or reset a shared branch.
- ❌ Don't create the GitHub repo / Vercel project / DNS changes without explicit approval.
- ❌ Don't claim "deployed and working" from a CLI exit code — the smoke checks are the proof.
- ❌ Don't leave open Firestore rules live without saying, in the report, that it is a P0.

---

*End of Prompt 8/8. The chain: 01 plan → 02 backend → 03 frontend plan → 04 frontend build →
05 test plan → 06 tests → 07 review → 08 release.*
