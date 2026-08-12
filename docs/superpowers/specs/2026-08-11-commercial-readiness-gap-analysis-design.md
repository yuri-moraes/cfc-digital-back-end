# Design Spec: Commercial Readiness Gap Analysis

**Date:** 2026-08-11
**Status:** Approved

---

## Context

CFC Digital (backend at `cfc-digital-backend` / `/home/yurin/cfc/backend`, frontend at `cfc-digital` / `/home/yurin/cfc/frontend`) has a working lesson-slot booking system: JWT auth with RBAC, vehicle fleet, instructor availability, lesson booking/check-in/no-show/absence lifecycle, exam results, and cron-driven WhatsApp/in-app reminders. 144 backend tests pass; the frontend has screens for all core flows.

The product has not been sold yet — there are no paying customers. The intended sales model is **multi-tenant SaaS**: a single deployment serving multiple driving schools (autoescolas), each seeing only its own data. Implementation is solo (one developer working with Claude Code).

This spec is not a feature design — it is a structured gap analysis answering: *what is missing for this to become a sellable, complete product for driving schools, and in what order should a solo developer close those gaps?*

---

## Methodology

Findings were gathered via two full-repository audits (backend business logic/API completeness, frontend UX/error-handling) covering: existing models/routes/migrations, `package.json` dependencies, test coverage, and direct code inspection of error-handling and empty/loading states.

Every finding is scored along three axes to assign it to a tier:

- **Impact on sale** — would a driving-school owner refuse to buy, or churn, without this?
- **Effort** — rough solo-developer sizing (S / M / L).
- **Risk if skipped** — does omitting it risk data leakage, financial loss, or silent failures (vs. just being less polished)?

---

## Goals

- Produce a single prioritized list of gaps spanning backend and frontend, tiered by commercial urgency.
- Give a concrete phase sequence a solo developer can execute one spec/plan at a time.
- Preserve enough detail (file:line references) that each future phase's `writing-plans` pass can start from this document instead of re-auditing the codebase.

## Out of Scope

- Detailed technical design of any individual phase (schema for multi-tenancy, billing provider choice, etc.) — each becomes its own spec via `writing-plans` when its phase starts.
- Marketing/pricing strategy.
- Any actual code changes — this document is analysis only.

---

## Tier 0 — Blockers before onboarding a 2nd real customer

Nothing here blocks a single pilot school, but both items must exist before a second school can safely share the same deployment.

| Item | Why it blocks | Effort |
|---|---|---|
| **Multi-tenancy**: `school_id`/`tenant_id` on every table, scoped queries in every model, tenant claim in the JWT | Every table today is global (`users`, `vehicles`, `lesson_slots`, `instructor_availability`, `exam_results`, `notifications`). Two schools on one deployment would see each other's students, instructors, and vehicles. Confirmed via `grep -rn "tenant\|school_id" src` returning nothing. | L |
| **Billing / subscription gate**: at minimum an admin-settable "plan / paid-until" flag per school; a real payment gateway can follow later | No Stripe/payment SDK in `package.json`, no `payment`/`invoice`/`subscription` concept anywhere. `users.purchased_lessons` (migration 020) is a bare int with nothing debiting/crediting it consistently — it is not a substitute for school-level billing. | M–L |

---

## Tier 1 — Features that justify the purchase price

The things an autoescola owner would point to as "why I pay for this."

| Item | Why it sells | Reference |
|---|---|---|
| Reports with server-side date-range filtering + CSV/PDF export | `AdminReports.jsx:38` fetches `limit: 500` lesson slots and filters client-side; won't scale past a few hundred records and has no export | `frontend/.../AdminReports.jsx` |
| Document management (CNH/license upload, contracts) | `multer` and `@vercel/blob` are already installed in `package.json` but have zero call sites in `src/` — a half-built feature never finished | `backend/package.json` |
| Audit log (who changed what, when) | Explicitly listed as a known limitation in `backend/CLAUDE.md`; admin/instructor actions have no trail beyond a couple of FK columns (`validated_by`, `cancelled_by`) | `backend/CLAUDE.md` "Known Limitations" |
| Lesson-credit ledger tied to purchases | `purchased_lessons` has no transaction history — a school cannot reconcile "student paid for 20, used 12" reliably over time | `migrations/020` |
| Complete notification channels (email, not just WhatsApp) | `notification_preferences` has email/SMS toggles that do nothing today — only WhatsApp (fire-and-forget, no-ops silently if `ZAPI_INSTANCE_ID` is unset) and in-app actually work | `backend/src/utils/whatsapp.js` |

---

## Tier 2 — UX / trust polish

- **Silent failures shown as false empty states**: `AdminDashboard.jsx:33-36` and `ProfileScreen.jsx:35` swallow fetch errors (`.catch(() => {})`) and render "nothing here" instead of an error.
- **Dead forgot-password link**: `LoginScreen.jsx:47-49` — no flow exists behind it.
- **No user deactivation/deletion in the UI**: `api.deleteUser` is defined in `client.js:43` but never invoked from any screen.
- **No client-side form validation** on create/edit modals (vehicles, users, exam results) — everything relies on raw backend 400 responses surfacing as a toast.
- **No search/pagination** on user and vehicle list screens — renders the full unfiltered list.
- **Inconsistent backend error handling**: `routes/users.js` and `routes/auth.js` hand-roll try/catch and bypass the central `errorHandler` (so these errors never reach structured logging/Sentry); other routes (`lessonSlots.js`, `vehicles.js`, `instructors.js`, `examResults.js`, `slots.js`) rely entirely on it. Pick one pattern.
- **Cron reminder bug**: `cron.js:14-15,29` gates reminder sending on `in_app_enabled` even when checking whether to send via WhatsApp — a user with WhatsApp-only enabled and in-app disabled gets no reminder at all.
- **Stale documentation**: `API.md` documents dead Phase-1 endpoints (`/classes`, `/schedules`, `/enrollments`) and omits the real current ones (`/lesson-slots`, `/vehicles`, `/instructors`, etc.); the frontend `CLAUDE.md` still describes a mock-data-only architecture.

---

## Tier 3 — Later / nice-to-have

- White-label branding (per-school logo, name, color) — app name, title, and theme color are currently hardcoded (`layout.js`, `manifest.js`, `MainLayout.jsx`).
- DETRAN (traffic-authority) integration for exam results — currently pure internal record-keeping.
- Refresh tokens / server-side session revocation — currently 24h JWT only, logout is client-side-only.
- Accessibility hardening — `Modal.jsx` has no focus trap, no `aria-modal`, no Escape-to-close; only 2 `aria-label`s exist in the entire frontend; native `<select>`s have no visible `<label>`.
- Cleanup of remaining legacy migration tables not already dropped by migration 014.

---

## Recommended Sequencing

Multi-tenancy touches every table and every query. The longer it's deferred, the more code accumulates that would need retrofitting — so it comes first, even though it produces no visible demo feature.

1. **Phase 1 — Multi-tenancy foundation** (Tier 0). `school_id` column + migration, scope every model query, add tenant claim to the JWT.
2. **Phase 2 — Billing gate** (Tier 0). Start with an admin-settable plan/paid-until flag per school; defer a real payment gateway integration to a later pass.
3. **Phase 3 — Quick-win trust fixes** (cheap Tier 2 items). Silent-failure fixes, forgot-password flow, cron reminder bug, unify backend error handling, refresh stale docs. Low effort, immediate quality signal; interleave while Phase 1/2 context is fresh.
4. **Phase 4 — Purchase-justifying features** (Tier 1), one at a time: lesson-credit ledger → reports/export → document management → audit log → email notifications. Each gets its own spec.
5. **Phase 5 — Remaining UX polish** (Tier 2). Form validation, search/pagination — tackled alongside the Phase 4 screens as they're touched anyway.
6. **Phase 6 — Later** (Tier 3). White-label, DETRAN, refresh tokens, accessibility — after the first real sale.

Each phase above is scoped to become its own `writing-plans` implementation plan when it starts, beginning with Phase 1.

---

## Appendix — Raw Findings Reference

### Backend — what exists and works

- Full lesson-slot lifecycle: book, batch-create recurring slots, reschedule, check-in with plate capture, no-show, student-declared absence, admin cancellation with reason (`src/models/LessonSlot.js`, `src/routes/lessonSlots.js`).
- JWT auth, 3 roles (admin/instructor/student), `requireRole` middleware, bcrypt hashing.
- Vehicle fleet, instructor↔vehicle qualification, instructor weekly availability, computed available slots.
- Exam result tracking with attribution.
- In-app notification log + preferences + Vercel-cron reminder job with optional WhatsApp via Z-API.
- Rate limiting, structured logging (Pino), optional Sentry wiring, pagination helper, 144 tests across 13-15 suites.

### Frontend — what exists and works

- Toast system with auto-dismiss; many screens surface real backend error messages rather than generic strings.
- Consistent loading spinners before first render; empty states present on most list screens.
- Genuine mobile responsiveness (breakpoints, slide-in drawer, touch-target sizing).
- Notification center with type-colored badges, unread state, mark-read actions.
- Per-action loading/disabled states preventing some double-submits.

### Additional technical debt noted (not tiered above, low priority)

- Legacy tables from Phase 1/2A/2C still migrate on every server boot even though the routes/models using them were removed — schema clutter.
- No dedicated tests for `errorHandler.js`, `requestLogger.js`, or `AvailableSlot.js`'s slot-computation logic; no test for batch-create concurrency/double-booking edge cases.
