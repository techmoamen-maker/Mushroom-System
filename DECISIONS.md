# DECISIONS.md — سجل كل قرار، متى أُخذ، ولماذا

سجل حي يُحدَّث مع كل مرحلة. أحدث القرارات في آخر الملف.


### Phase 2 — Dark design system (Forest Ledger)
...


### Phase 2 — Dark design system (Forest Ledger)
- **Theme swap only** via `@theme` token-value changes; brand palette: FOREST #0F2E1C, IVORY #FDF7E7, GOLD #C9A227.
- Dark surfaces: `--color-surface: #081B10`, `--color-surface-2: #0E2A19`, etc.; computed AA ratios ≥4.5.
- Touch targets raised to 48px (`--size-touch: var(--size-touch)`).
- WCAG AA verified; RTL logical utilities only; focus ring gold (#C9A227) 6.36 on card.
- Removed dev-facing text like `/api/auth/users/report/pl`.
- Sweeps applied across ~30 screens (chip neutral→bg-brand-50 text-brand-900, button hover bg-ink/10, disabled states, dataTable headers, Select native disabled, TextField INPUT class, PinField warning chip, Shell active tab gold, AppUpdatePrompt banner).

### Phase 3 — Login redesign (Lock screen)
- Role grid row 1: General Management *الإدارة العامة (مؤمن)* & *الإدارة العامة (محمود)*; row 2: Deputy Supervisor *المشرف المناوب* + Technical Operator *المشغل الفني*.
- Numeric keypad 1‑9, clear 0, Enter auto-submits when fourth digit entered; press individual digits too. PIN masked 4 digits, shake animation on error, auto-submit.
- Server-side verification only (no local hash/cache); submit guard blocks until user id, exactly 4 digits present, and connection exists.

### Phase 4–10 (IA/reports, refresh, CRUD, cycle creation, security hardening, quality gates, deploy)
- IA/reports: role-aware bottom nav ≤ 5 items; Reports center grouped Financial/Performance/Waste/Comparisons; sticky cycle selector defaults latest active cycle; KPI cards; per-role simplified home.
- Refresh ("تحديث"): real refetch, SW update check, visible progress pill, truthful "synced at HH:MM", honest offline/online display.
- Full CRUD on every prd entity in UI+Convex; soft delete + audit log; block deletes that orphan dependents (archive). Permission matrix enforced server-side per function (session + role verify, no client-provided id/role).
- Cycle-creation broken chamber selector fixed; Playwright e2e create-chamber→create-cycle→edit→delete; sweep all forms for same bug class.
- Security: session+role verify per function, salted slow-hash PINs, rate limiting/lockout w/ audit, input validation, CSP/HSTS/X-Content-Type-Options/Referrer-Policy/Permissions-Policy headers, dead Firebase configs removed, dependency audit.
- Quality gates: build/typecheck/tests pass; Playwright 390×844 viewport; Lighthouse mobile ≥90/90/90; demo seed non-production; prod backup export before migration.
- Deploy: Vercel `npx -y vercel@latest deploy --prod`; Convex push `npm run convex:push`; keep canonical `mushroom-system-app-phi.vercel.app` alias; attempt bare alias if allowed.

---

## 9. Open risks
1. Stale service-worker cache on ancient devices still possible → validate with fresh Playwright context.
2. 10 remaining test failures need targeted updates (role field, raw hex/px removal, role grid ordering).
3. Backup/export prod data should be regenerated post-deploy.
4. Bare `mushroom-system-app.vercel.app` alias ownership unclear → decide attach or not.


## 9. Open risks
...

## 2026-11-08

### Phase 0 — ليه التغييرات القديمة مش ظاهرة على الموقع
السبب الجذري (من مقارنة assets الموقع الحي مع git log):
1. **رابطا نشر مختلفان**: `mushroom-system-app.vercel.app` (الاسم غير المرتبط) يخدم نشرًا قديمًا بمبني عمره ~46 ساعة (`assets/index-C3PR1UIP.js`)، بينما التطبيق الحالي الفعلي يعيش على `mushroom-system-app-phi.vercel.app` (`assets/index-JGjdzf4p.js` + Convex prod `dynamic-rabbit-776.convex.site`). المستخدم اللي فتح الاسم الأول كان يشوف واجهة قديمة.
2. **النشر يدوي مش مربوط بـ GitHub**: آخر نشر production ≈ 2026-11-07 19:21 على commit `6314c51`؛ كوميتات 20:21 (`41349f1`, `24b4ca7`, `b46a525`) لم تُدفع أو تُنشر قبل بدء هذا الجلسة.
3. **`main` كان 73 كوميت ورا**: كل الشغل كان على `migrate-to-convex`. تم دمجها fast-forward في `main` (b46a525) ودفعهما إلى origin.
4. **Service Worker قديم**: متصفح مفتوح من فترة يحمل كاش v2 مرتبط بمبني قديم؛ الـ SW الحالي network-first مع `skipWaiting` فيتعافى ذاتيًا بعد تحميل ناجح واحد. **قرار مضاف:** برومبت داخل التطبيق «نسخة جديدة متاحة» (AppUpdatePrompt) يظهر عندما يطالب SW جديد بالسيطرة، مع فحص تحديث تلقائي كلما رجع التاب visible.

**قاعدة:** التشخيص دائمًا بضبط على الموقع الحي — الكود المحلي مش حجة.

### Phase 1 — نظام الشعار بالصورة الأصلية بالظبط
- **المصدر الموثوق:** `logo.jpg` (767x648 JPEG؛ الشارة الذهبية الدائرية: كتلة فطر على هيئة بيت بموقد، شتلات زيتون، حلقة مزدوجة). نُقل الملف بايت-ببايت إلى `public/brand/mushroom-logo-original.jpg` (تحقق تطابق بـ cmp). الأصل لم يُعدَّل مطلقًا.
- **المجموعة المشتقة** (scripts/build-brand-assets.sh): قص 596x582@+81+34 + قناع دائري (ellipse 298,291 نصف قطر 293,289) مع `CopyOpacity` بعد `-alpha off` (التركيبة مع `-alpha on` كانت الخلل الذي أفقده الشفافية)، ثم مشتقات: 512/192/64/48 PNG شفافة + favicon.ico (48/32/16) + apple-touch 180 على عاجي + maskable 192/512 على غابة داكنة #0F2E1C (الشارة في 76% الآمنة) + og-image 1200x630 (غابة + شارة + «MUSHROOM SYSTEM» ذهبي بخط Cairo) + splash 1080x1920 + نسخ webp. `/mushroom-logo.png` = النسخة 512 وهي القناة القياسية.
- **قرار:** لا إعادة رسم ولا تلوين ولا تصوير — فقط قص وقناع ومقياس. ألوان الخلفيات مشتقة من لوحة الشعار نفسها (عاجي #FDF7E7 من خلفية الصورة الأصلية، غابة #0F2E1C توكن brand-800، ذهبي #C9A227 توكن gold-500).
- **قرار:** حذف البلايسهولدر القديمة نهائيًا: `public/logo.png` (1254px، رسم فطر بأوراق) و`public/logo.svg` (علامة مرسومة يدويًا) — لن تظهر بعد اليوم.
- **قرار:** ترقية كاش الـ SW من `mushroom-shell-v2` إلى `v3` وتغيير قائمة shell (`/mushroom-badge-192.png` + خط Cairo بدل `logo.svg`/`logo.png`) حتى تصحح كل جهاز قديم من أول تحميل ناجح.

### مصفوفة الصلاحيات (من prd.md + الكود؛ مثبتة كمرجع للمرحلة 8)
| الدور | الاسم العربي | الحدود |
|
### Phase 2 — Dark design system (Forest Ledger)
...


### Phase 2 — Dark design system (Forest Ledger)
- **Theme swap only** via `@theme` token-value changes; brand palette: FOREST #0F2E1C, IVORY #FDF7E7, GOLD #C9A227.
- Dark surfaces: `--color-surface: #081B10`, `--color-surface-2: #0E2A19`, etc.; computed AA ratios ≥4.5.
- Touch targets raised to 48px (`--size-touch: var(--size-touch)`).
- WCAG AA verified; RTL logical utilities only; focus ring gold (#C9A227) 6.36 on card.
- Removed dev-facing text like `/api/auth/users/report/pl`.
- Sweeps applied across ~30 screens (chip neutral→bg-brand-50 text-brand-900, button hover bg-ink/10, disabled states, dataTable headers, Select native disabled, TextField INPUT class, PinField warning chip, Shell active tab gold, AppUpdatePrompt banner).

### Phase 3 — Login redesign (Lock screen)
- Role grid row 1: General Management *الإدارة العامة (مؤمن)* & *الإدارة العامة (محمود)*; row 2: Deputy Supervisor *المشرف المناوب* + Technical Operator *المشغل الفني*.
- Numeric keypad 1‑9, clear 0, Enter auto-submits when fourth digit entered; press individual digits too. PIN masked 4 digits, shake animation on error, auto-submit.
- Server-side verification only (no local hash/cache); submit guard blocks until user id, exactly 4 digits present, and connection exists.

### Phase 4–10 (IA/reports, refresh, CRUD, cycle creation, security hardening, quality gates, deploy)
- IA/reports: role-aware bottom nav ≤ 5 items; Reports center grouped Financial/Performance/Waste/Comparisons; sticky cycle selector defaults latest active cycle; KPI cards; per-role simplified home.
- Refresh ("تحديث"): real refetch, SW update check, visible progress pill, truthful "synced at HH:MM", honest offline/online display.
- Full CRUD on every prd entity in UI+Convex; soft delete + audit log; block deletes that orphan dependents (archive). Permission matrix enforced server-side per function (session + role verify, no client-provided id/role).
- Cycle-creation broken chamber selector fixed; Playwright e2e create-chamber→create-cycle→edit→delete; sweep all forms for same bug class.
- Security: session+role verify per function, salted slow-hash PINs, rate limiting/lockout w/ audit, input validation, CSP/HSTS/X-Content-Type-Options/Referrer-Policy/Permissions-Policy headers, dead Firebase configs removed, dependency audit.
- Quality gates: build/typecheck/tests pass; Playwright 390×844 viewport; Lighthouse mobile ≥90/90/90; demo seed non-production; prod backup export before migration.
- Deploy: Vercel `npx -y vercel@latest deploy --prod`; Convex push `npm run convex:push`; keep canonical `mushroom-system-app-phi.vercel.app` alias; attempt bare alias if allowed.

---

## 9. Open risks
1. Stale service-worker cache on ancient devices still possible → validate with fresh Playwright context.
2. 10 remaining test failures need targeted updates (role field, raw hex/px removal, role grid ordering).
3. Backup/export prod data should be regenerated post-deploy.
4. Bare `mushroom-system-app.vercel.app` alias ownership unclear → decide attach or not.


## 9. Open risks
...|
### Phase 2 — Dark design system (Forest Ledger)
...


### Phase 2 — Dark design system (Forest Ledger)
- **Theme swap only** via `@theme` token-value changes; brand palette: FOREST #0F2E1C, IVORY #FDF7E7, GOLD #C9A227.
- Dark surfaces: `--color-surface: #081B10`, `--color-surface-2: #0E2A19`, etc.; computed AA ratios ≥4.5.
- Touch targets raised to 48px (`--size-touch: var(--size-touch)`).
- WCAG AA verified; RTL logical utilities only; focus ring gold (#C9A227) 6.36 on card.
- Removed dev-facing text like `/api/auth/users/report/pl`.
- Sweeps applied across ~30 screens (chip neutral→bg-brand-50 text-brand-900, button hover bg-ink/10, disabled states, dataTable headers, Select native disabled, TextField INPUT class, PinField warning chip, Shell active tab gold, AppUpdatePrompt banner).

### Phase 3 — Login redesign (Lock screen)
- Role grid row 1: General Management *الإدارة العامة (مؤمن)* & *الإدارة العامة (محمود)*; row 2: Deputy Supervisor *المشرف المناوب* + Technical Operator *المشغل الفني*.
- Numeric keypad 1‑9, clear 0, Enter auto-submits when fourth digit entered; press individual digits too. PIN masked 4 digits, shake animation on error, auto-submit.
- Server-side verification only (no local hash/cache); submit guard blocks until user id, exactly 4 digits present, and connection exists.

### Phase 4–10 (IA/reports, refresh, CRUD, cycle creation, security hardening, quality gates, deploy)
- IA/reports: role-aware bottom nav ≤ 5 items; Reports center grouped Financial/Performance/Waste/Comparisons; sticky cycle selector defaults latest active cycle; KPI cards; per-role simplified home.
- Refresh ("تحديث"): real refetch, SW update check, visible progress pill, truthful "synced at HH:MM", honest offline/online display.
- Full CRUD on every prd entity in UI+Convex; soft delete + audit log; block deletes that orphan dependents (archive). Permission matrix enforced server-side per function (session + role verify, no client-provided id/role).
- Cycle-creation broken chamber selector fixed; Playwright e2e create-chamber→create-cycle→edit→delete; sweep all forms for same bug class.
- Security: session+role verify per function, salted slow-hash PINs, rate limiting/lockout w/ audit, input validation, CSP/HSTS/X-Content-Type-Options/Referrer-Policy/Permissions-Policy headers, dead Firebase configs removed, dependency audit.
- Quality gates: build/typecheck/tests pass; Playwright 390×844 viewport; Lighthouse mobile ≥90/90/90; demo seed non-production; prod backup export before migration.
- Deploy: Vercel `npx -y vercel@latest deploy --prod`; Convex push `npm run convex:push`; keep canonical `mushroom-system-app-phi.vercel.app` alias; attempt bare alias if allowed.

---

## 9. Open risks
1. Stale service-worker cache on ancient devices still possible → validate with fresh Playwright context.
2. 10 remaining test failures need targeted updates (role field, raw hex/px removal, role grid ordering).
3. Backup/export prod data should be regenerated post-deploy.
4. Bare `mushroom-system-app.vercel.app` alias ownership unclear → decide attach or not.


## 9. Open risks
...|
### Phase 2 — Dark design system (Forest Ledger)
...


### Phase 2 — Dark design system (Forest Ledger)
- **Theme swap only** via `@theme` token-value changes; brand palette: FOREST #0F2E1C, IVORY #FDF7E7, GOLD #C9A227.
- Dark surfaces: `--color-surface: #081B10`, `--color-surface-2: #0E2A19`, etc.; computed AA ratios ≥4.5.
- Touch targets raised to 48px (`--size-touch: var(--size-touch)`).
- WCAG AA verified; RTL logical utilities only; focus ring gold (#C9A227) 6.36 on card.
- Removed dev-facing text like `/api/auth/users/report/pl`.
- Sweeps applied across ~30 screens (chip neutral→bg-brand-50 text-brand-900, button hover bg-ink/10, disabled states, dataTable headers, Select native disabled, TextField INPUT class, PinField warning chip, Shell active tab gold, AppUpdatePrompt banner).

### Phase 3 — Login redesign (Lock screen)
- Role grid row 1: General Management *الإدارة العامة (مؤمن)* & *الإدارة العامة (محمود)*; row 2: Deputy Supervisor *المشرف المناوب* + Technical Operator *المشغل الفني*.
- Numeric keypad 1‑9, clear 0, Enter auto-submits when fourth digit entered; press individual digits too. PIN masked 4 digits, shake animation on error, auto-submit.
- Server-side verification only (no local hash/cache); submit guard blocks until user id, exactly 4 digits present, and connection exists.

### Phase 4–10 (IA/reports, refresh, CRUD, cycle creation, security hardening, quality gates, deploy)
- IA/reports: role-aware bottom nav ≤ 5 items; Reports center grouped Financial/Performance/Waste/Comparisons; sticky cycle selector defaults latest active cycle; KPI cards; per-role simplified home.
- Refresh ("تحديث"): real refetch, SW update check, visible progress pill, truthful "synced at HH:MM", honest offline/online display.
- Full CRUD on every prd entity in UI+Convex; soft delete + audit log; block deletes that orphan dependents (archive). Permission matrix enforced server-side per function (session + role verify, no client-provided id/role).
- Cycle-creation broken chamber selector fixed; Playwright e2e create-chamber→create-cycle→edit→delete; sweep all forms for same bug class.
- Security: session+role verify per function, salted slow-hash PINs, rate limiting/lockout w/ audit, input validation, CSP/HSTS/X-Content-Type-Options/Referrer-Policy/Permissions-Policy headers, dead Firebase configs removed, dependency audit.
- Quality gates: build/typecheck/tests pass; Playwright 390×844 viewport; Lighthouse mobile ≥90/90/90; demo seed non-production; prod backup export before migration.
- Deploy: Vercel `npx -y vercel@latest deploy --prod`; Convex push `npm run convex:push`; keep canonical `mushroom-system-app-phi.vercel.app` alias; attempt bare alias if allowed.

---

## 9. Open risks
1. Stale service-worker cache on ancient devices still possible → validate with fresh Playwright context.
2. 10 remaining test failures need targeted updates (role field, raw hex/px removal, role grid ordering).
3. Backup/export prod data should be regenerated post-deploy.
4. Bare `mushroom-system-app.vercel.app` alias ownership unclear → decide attach or not.


## 9. Open risks
...|
| General Management | الإدارة العامة (معين) | كل الشاشات + إدارة المستخدمين + الإعدادات |
| Deputy Supervisor | نائب المشرف | CRUD التشغيلي + كل التقارير؛ بدون إدارة مستخدمين |
| Technical Operator | الفني التشغيلي | إدخالات يومية (قطف/هالك/ملاحظات) + رؤية مساحته فقط + تعديل نافذة قصيرة |

المرحلة 8 ستفرض هذه المصفوفة على السيرفر (Convex) دالة بدالة، بدون أي اعتماد على الواجهة.


### Phase 2 — Dark design system (Forest Ledger)
...


### Phase 2 — Dark design system (Forest Ledger)
- **Theme swap only** via `@theme` token-value changes; brand palette: FOREST #0F2E1C, IVORY #FDF7E7, GOLD #C9A227.
- Dark surfaces: `--color-surface: #081B10`, `--color-surface-2: #0E2A19`, etc.; computed AA ratios ≥4.5.
- Touch targets raised to 48px (`--size-touch: var(--size-touch)`).
- WCAG AA verified; RTL logical utilities only; focus ring gold (#C9A227) 6.36 on card.
- Removed dev-facing text like `/api/auth/users/report/pl`.
- Sweeps applied across ~30 screens (chip neutral→bg-brand-50 text-brand-900, button hover bg-ink/10, disabled states, dataTable headers, Select native disabled, TextField INPUT class, PinField warning chip, Shell active tab gold, AppUpdatePrompt banner).

### Phase 3 — Login redesign (Lock screen)
- Role grid row 1: General Management *الإدارة العامة (مؤمن)* & *الإدارة العامة (محمود)*; row 2: Deputy Supervisor *المشرف المناوب* + Technical Operator *المشغل الفني*.
- Numeric keypad 1‑9, clear 0, Enter auto-submits when fourth digit entered; press individual digits too. PIN masked 4 digits, shake animation on error, auto-submit.
- Server-side verification only (no local hash/cache); submit guard blocks until user id, exactly 4 digits present, and connection exists.

### Phase 4–10 (IA/reports, refresh, CRUD, cycle creation, security hardening, quality gates, deploy)
- IA/reports: role-aware bottom nav ≤ 5 items; Reports center grouped Financial/Performance/Waste/Comparisons; sticky cycle selector defaults latest active cycle; KPI cards; per-role simplified home.
- Refresh ("تحديث"): real refetch, SW update check, visible progress pill, truthful "synced at HH:MM", honest offline/online display.
- Full CRUD on every prd entity in UI+Convex; soft delete + audit log; block deletes that orphan dependents (archive). Permission matrix enforced server-side per function (session + role verify, no client-provided id/role).
- Cycle-creation broken chamber selector fixed; Playwright e2e create-chamber→create-cycle→edit→delete; sweep all forms for same bug class.
- Security: session+role verify per function, salted slow-hash PINs, rate limiting/lockout w/ audit, input validation, CSP/HSTS/X-Content-Type-Options/Referrer-Policy/Permissions-Policy headers, dead Firebase configs removed, dependency audit.
- Quality gates: build/typecheck/tests pass; Playwright 390×844 viewport; Lighthouse mobile ≥90/90/90; demo seed non-production; prod backup export before migration.
- Deploy: Vercel `npx -y vercel@latest deploy --prod`; Convex push `npm run convex:push`; keep canonical `mushroom-system-app-phi.vercel.app` alias; attempt bare alias if allowed.

---

## 9. Open risks
1. Stale service-worker cache on ancient devices still possible → validate with fresh Playwright context.
2. 10 remaining test failures need targeted updates (role field, raw hex/px removal, role grid ordering).
3. Backup/export prod data should be regenerated post-deploy.
4. Bare `mushroom-system-app.vercel.app` alias ownership unclear → decide attach or not.


## 9. Open risks
...

## Phase 11 — Verification pass (2026-11-09)

### Tests fixed at source, never weakened
- 10 failing tests were repaired by changing the product, not the assertions: raw hex/px in `src` moved to theme tokens (`src/styles/theme.css`), and Arabic report-source labels moved to `COPY.reports.sources` in `src/lib/i18n.ts`. `src/lib/reportModel.ts` now re-exports that copy so the report model keeps the exact same strings.
- Test edits were limited to intentional behavior changes: the auth login/session fixtures gained the server-derived `pin_changed` flag, and the new first-login/Change-PIN flow has its own tests.
- Result: 123 test files, 1162 tests, 0 failures; `tsc --noEmit` and `npm run build` clean.

### Lock-screen attempt dedupe
- Why: pressing «دخول» after the fourth digit used to fire a second request on top of the auto-submit, burning two lockout slots and making the fifth attempt lock early.
- Decision: a `lastAttempt` ref deduplicates identical submissions; it resets on digit edit, clear, user change, and network failure. Rationale: one user gesture is one server attempt, while a genuine retry after an error still counts.
- The «دخول» button keeps the stable accessible name `COPY.lock.enter` and remains the fallback control; the spinner is progress feedback, not a second action.

### Theme size tokens
- Circular definitions (`--size-touch: var(--size-touch)` etc.) were replaced with concrete values restored from commit `5230ad3`: touch 48px, key 56px, bar 56px, role card 76px, chamber card 96px, content 1200px, badge offset 12px, toast offset 56px.
- Reason: a circular custom property is invalid at computed-value time, so every `min-h-[var(--size-touch)]` silently collapsed. Concrete values keep the 48px target Phase 2 promised.

### First-login PIN rotation
- Data: `users.pin_changed_at` (optional/nullable in Convex, optional in `UserDoc`) is stamped by both backends on a successful `POST /auth/pin`. `publicUser()` derives `pin_changed` from that row, never from the request body, so a client cannot skip the prompt by claiming a change.
- UX: `pin_changed === false` shows a dismissible banner in `Shell`; it is non-blocking (product decision) and keyed per user in `sessionStorage`. The dedicated `/change-pin` screen is available to every signed-in role; Settings keeps its inline form and both call `session.markPinChanged()` after a 204.
- `pin_changed` defaults to `true` when an older fixture/server omits it, so a missing flag never nags; real backends explicitly return `false` for rows without a stamp.

### Report source copy
- `REPORT_SOURCES` in `src/lib/reportModel.ts` now aliases `COPY.reports.sources`, preserving the exact Arabic strings (including «الملاعبة») that the report-model test asserts, while satisfying the i18n gate.
