# Design Spec: Billing Gate (Phase 2)

**Date:** 2026-08-13
**Status:** Approved

---

## Context

Phase 1 (multi-tenancy foundation, merged to `main`) gave every business table a `school_id` and made the whole app tenant-scoped. It deliberately left two things out of scope: there is no way to create a new school through the API (only via the dev `seed.js` script), and there is no billing/subscription concept at all — a school exists forever with no payment gate.

This is Phase 2 of the commercial-readiness roadmap (`docs/superpowers/specs/2026-08-11-commercial-readiness-gap-analysis-design.md`, Tier 0): "start with an admin-settable plan/paid-until date per school; defer a real payment gateway integration to a later pass." Without a way to both onboard a new school and gate it on payment, the platform cannot commercially onboard a second real customer.

---

## Goals

- Add a minimal billing state (`plan`, `paid_until`) to `schools`.
- Introduce a `PLATFORM_ADMIN` role — the only role that can see or manage schools other than its own.
- Give `PLATFORM_ADMIN` a way to create a new school with its first `ADMIN` user in one step, and to set/update a school's billing state.
- Hard-block every authenticated request from a school whose `paid_until` has passed, except login/logout (so the user can still see why they're blocked) and internal/cron routes.
- Do not implement a real payment gateway, invoicing, or self-service checkout — this is an admin-operated flag, not a billing system.

## Out of Scope

- Real payment gateway integration (Stripe or similar) — a later phase.
- Self-service signup (a school signing itself up without a `PLATFORM_ADMIN` in the loop).
- Grace periods, prorated billing, plan tiers with different feature sets, or invoicing/receipts.
- Any frontend work — this spec is backend-only, matching the pattern of the Phase 1 spec.

---

## Data Model

### `schools` table — two new columns

```sql
ALTER TABLE schools ADD COLUMN IF NOT EXISTS plan VARCHAR(50);
ALTER TABLE schools ADD COLUMN IF NOT EXISTS paid_until DATE;
```

- `plan` is free-form text (e.g. `"trial"`, `"mensal"`, `"anual"`) for the platform admin's own bookkeeping. No plans/pricing table — real tiers aren't decided yet, and this field carries no enforcement logic of its own.
- `paid_until` is nullable. **`NULL` means unrestricted** — no block applies. This is a deliberate default so the existing default school and the two Phase-1 demo schools continue working untouched; a `PLATFORM_ADMIN` opts a school into billing enforcement by setting a date.
- A school is **expired** when `paid_until IS NOT NULL AND paid_until < CURRENT_DATE`.

### `PLATFORM_ADMIN` role

Added to `USER_ROLES` in `src/constants.js`. A platform admin is a normal row in `users` (no parallel auth system — it reuses the existing login/JWT flow), which means it still needs a `school_id` to satisfy the `NOT NULL` FK from Phase 1's migration 022. It is pinned to `DEFAULT_SCHOOL_ID` as a **technical placeholder only** — every platform-management authorization decision is made on `role === 'PLATFORM_ADMIN'`, never on the value of that placeholder `school_id`. This is intentional, not an oversight, and is the one deliberate exception to Phase 1's "everything is scoped by `req.user.schoolId`" rule.

---

## API Surface

### `src/routes/platform.js`, mounted at `/api/platform`, `PLATFORM_ADMIN`-only

- `GET /api/platform/schools` — lists every school (the only legitimate cross-tenant read in the system), each with `id`, `name`, `plan`, `paid_until`, and a computed `status`: `"active"` (paid_until in the future), `"expired"` (paid_until in the past), or `"unrestricted"` (paid_until is null).
- `POST /api/platform/schools` — body `{ name, adminEmail, adminPassword, adminName }`. Creates the school row and its first `ADMIN` user in a single DB transaction (never leaves a school with zero admins, and never leaves an orphaned admin with no school). Returns the created school plus the admin's public fields (no password hash).
- `PUT /api/platform/schools/:id/billing` — body `{ plan, paidUntil }`. Updates the two billing columns on any school. `paidUntil` accepts `null` to lift a restriction.

### `src/models/School.js` — new methods

- `School.list()` — all schools with billing fields and computed status, no tenant filter.
- `School.createWithAdmin({ name, adminEmail, adminPassword, adminName })` — wraps `School.create` and `User.create` in a transaction (new: this is the first model in the codebase to need an explicit transaction, since every prior write was single-table; use the existing `pg` pool's `client.query('BEGIN'/'COMMIT'/'ROLLBACK')` pattern, no new dependency).
- `School.updateBilling(id, { plan, paidUntil })` — validates `paidUntil` is a valid date or `null`, updates the row, returns it. Throws `NotFoundError` if the school doesn't exist.

---

## Enforcement: `billingGate` middleware

New `src/middleware/billingGate.js`, mounted in `src/index.js` globally on `/api/*`, immediately after `authMiddleware` and before route mounting — the same position pattern already used for `apiLimiter`.

**Exempted from the gate** (checked in this order, first match wins):
1. `req.path` starts with `/api/auth/login` or `/api/auth/logout` — always reachable, so an expired school's users can still log in and see why they're blocked.
2. `req.path` starts with `/api/cron` — internal Vercel Cron job, not a per-tenant user request.
3. `req.user.role === 'PLATFORM_ADMIN'` — never gated; their placeholder `school_id` is not a real subscription.

**Everything else**, including `GET /api/auth/me`: load the school via `req.user.schoolId` (`School.findById`), and if `paid_until` is set and strictly before today's date, respond immediately with:

```json
{ "error": "School subscription expired", "statusCode": 402, "paidUntil": "2026-07-01" }
```

using a new `PaymentRequiredError` (402) in `src/utils/errors.js`, thrown by the middleware and caught by the existing global `errorHandler` — no new error-handling pattern, matches the existing `BadRequestError`/`ForbiddenError`/etc. convention exactly.

`GET /api/auth/me` is deliberately **not** exempted: the frontend's normal post-login flow (log in, then fetch `/me` and load data) is what surfaces the block to the user. Login itself always succeeds regardless of billing state.

This adds one `School.findById`-equivalent query per authenticated request. At this project's current scale that's an accepted tradeoff, not a problem to solve now (YAGNI) — worth revisiting only if traffic ever makes it measurable.

`/health` needs no explicit exemption — it is mounted before `authMiddleware`/`billingGate` entirely and never reaches either.

---

## Testing

- `tests/platform.test.js`: only `PLATFORM_ADMIN` can reach any `/api/platform/*` route (403 for `ADMIN`/`INSTRUCTOR`/`STUDENT`, 401 unauthenticated); `POST /api/platform/schools` creates a school and a working admin (verified end-to-end by logging in as that new admin and hitting an authenticated route); `PUT .../billing` sets and clears `paid_until`; `GET /api/platform/schools` returns schools from multiple tenants in one response with correct computed `status`.
- `tests/billingGate.test.js`: a school with `paid_until` in the future, or `null`, passes every route through unaffected; a school with `paid_until` in the past gets 402 on a normal authenticated route (e.g. `GET /api/vehicles`) while `POST /api/auth/login` and `POST /api/auth/logout` still succeed for its users; a `PLATFORM_ADMIN` request is never gated regardless of billing state on their placeholder school.

---

## Self-Review Notes

- **Placeholder scan:** none found.
- **Internal consistency:** the `PLATFORM_ADMIN`-uses-`DEFAULT_SCHOOL_ID`-as-placeholder wrinkle is stated once, clearly, and referenced consistently in both the Data Model and Enforcement sections rather than left implicit.
- **Scope check:** focused enough for one implementation plan — schema change, one new model file's worth of methods, one new route file, one new middleware, two new test files. School creation was deliberately pulled into this spec (not deferred) because a billing gate has nothing to test end-to-end without a way to create a second real school.
- **Ambiguity check:** "hard lock" is made concrete (402, which routes are exempted, `GET /api/auth/me` explicitly included in the gate, not just implied).
