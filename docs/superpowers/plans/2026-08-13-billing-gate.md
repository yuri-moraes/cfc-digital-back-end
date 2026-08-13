# Billing Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give a `PLATFORM_ADMIN` role the ability to create schools with a first admin, set a `plan`/`paid_until` per school, and hard-block every request from a school whose `paid_until` has passed.

**Architecture:** `schools` gains `plan`/`paid_until` columns. A new `School.createWithAdmin` wraps the first school-creating transaction in the codebase. A new `billingGate` middleware is called from inside the existing `authMiddleware` (not mounted as a second global middleware — see the architecture note in Global Constraints) so every already-protected route is gated with zero changes to any existing route file. A new `platform.js` router, `PLATFORM_ADMIN`-only, exposes school management.

**Tech Stack:** Node.js (ESM), Express 5, PostgreSQL (`pg`), Jest + Supertest — same stack as the rest of the backend, no new dependencies.

## Global Constraints

- Migrations must stay idempotent (`ADD COLUMN IF NOT EXISTS`) — `src/db/init.js` re-runs every `.sql` file on every server boot, with no migration-tracking table.
- `paid_until` is stored and returned as a `YYYY-MM-DD` string (cast via `::TEXT` in every SQL statement that reads it), matching the existing `scheduled_date::TEXT` convention already used in `src/models/LessonSlot.js` — this avoids timezone bugs from the `pg` driver's default `DATE` → JS `Date` conversion.
- `paid_until IS NULL` means unrestricted — a school is only gated once a `PLATFORM_ADMIN` explicitly sets a date.
- **`PLATFORM_ADMIN` must never be creatable through `POST /api/users`.** `src/utils/validators.js`'s `validateRole` already hardcodes `['ADMIN', 'STUDENT', 'INSTRUCTOR']` — do not add `PLATFORM_ADMIN` to that list. This is a deliberate security boundary (a school's own `ADMIN` must never be able to mint a platform-wide admin for themselves), not an oversight to fix.
- **Architecture note — adapting the spec's "mount globally" language to this codebase's real structure:** this codebase has no global `app.use(authMiddleware)` — `authMiddleware` is composed per-route inside each of the 7 existing router files (e.g. `router.get('/', authMiddleware, requireRole(...), handler)`). There is no single point to insert a second global middleware "right after authMiddleware" without editing all 7 files. Instead, `src/middleware/auth.js`'s `authMiddleware` calls `billingGate` internally as its own final step, after setting `req.user` and before proceeding. `billingGate` stays its own file with its own single responsibility and its own tests (preserving the spec's intent of a separate concern) — the only change to `authMiddleware` is one added line and converting it to `async`. **No existing route file needs to change.**
- `/api/auth/login` and `/api/cron/*` never call `authMiddleware` at all, so they are exempt from the gate by construction — no path check needed for them. `/api/auth/logout` **does** call `authMiddleware`, so `billingGate` needs one explicit exemption for it.
- The 402 response shape is `{ "error": "...", "statusCode": 402, "paidUntil": "YYYY-MM-DD" }`. `PaymentRequiredError` carries `paidUntil` as an instance property; `src/middleware/errorHandler.js` gains one generic line surfacing it, mirroring the existing `err.details` pattern already there.

---

### Task 1: `schools` billing columns, `PLATFORM_ADMIN` role, and `School` model methods

**Files:**
- Create: `src/db/migrations/023_add_school_billing_fields.sql`
- Modify: `src/constants.js`
- Modify: `src/models/School.js`
- Modify: `tests/helpers.js`
- Modify: `tests/schools.test.js`

**Interfaces:**
- Consumes: `getPool` from `src/db/pool.js` (already exported), `hashPassword` from `src/utils/passwordHash.js` (already exists, `async (password) => hash`), `USER_ROLES` from `src/constants.js`.
- Produces: `USER_ROLES.PLATFORM_ADMIN = 'PLATFORM_ADMIN'`. `School.create(name): Promise<{id, name, plan, paid_until, created_at}>` (unchanged signature, now returns 2 extra fields). `School.findById(id)`: same, plus new fields. `School.list(): Promise<Array<{id, name, plan, paid_until, created_at, status}>>` where `status` is `'unrestricted' | 'active' | 'expired'`. `School.createWithAdmin({name, adminEmail, adminPassword, adminName}): Promise<{school, admin}>`. `School.updateBilling(id, {plan, paidUntil}): Promise<{id, name, plan, paid_until, created_at}>` — omitting a key leaves it unchanged; passing `paidUntil: null` clears it. `tests/helpers.js` gains `createPlatformAdmin(overrides)`, same shape as the existing `createAdmin`.

- [ ] **Step 1: Write the migration**

Create `src/db/migrations/023_add_school_billing_fields.sql`:

```sql
ALTER TABLE schools ADD COLUMN IF NOT EXISTS plan VARCHAR(50);
ALTER TABLE schools ADD COLUMN IF NOT EXISTS paid_until DATE;
```

- [ ] **Step 2: Run the migration**

Run: `DATABASE_URL=postgresql://cfc:cfc_password@localhost:5432/cfc_digital_dev npm run db:migrate`
Expected: `✓ 023_add_school_billing_fields.sql completed`, no errors.

- [ ] **Step 3: Add the `PLATFORM_ADMIN` role**

In `src/constants.js`, update `USER_ROLES`:

```js
export const USER_ROLES = {
  ADMIN: 'ADMIN',
  STUDENT: 'STUDENT',
  INSTRUCTOR: 'INSTRUCTOR',
  PLATFORM_ADMIN: 'PLATFORM_ADMIN',
};
```

- [ ] **Step 4: Add the `createPlatformAdmin` test helper**

In `tests/helpers.js`, add this export (place it after `createAdmin`, matching its exact shape):

```js
export const createPlatformAdmin = (overrides = {}) =>
  User.create(
    overrides.email    ?? 'platform-admin@test.com',
    overrides.password ?? 'Pass123!',
    overrides.name     ?? 'Platform Admin',
    'PLATFORM_ADMIN',
    overrides.phone    ?? null,
    0,
    null,
    overrides.schoolId ?? DEFAULT_SCHOOL_ID
  );
```

- [ ] **Step 5: Write the failing tests for the new `School` methods**

Add to the end of `tests/schools.test.js`:

```js
test('School.list - includes plan, paid_until and computed status', async () => {
  const school = await School.create('Autoescola Lista');
  const list = await School.list();
  const found = list.find((s) => s.id === school.id);
  expect(found).toBeDefined();
  expect(found.plan).toBeNull();
  expect(found.paid_until).toBeNull();
  expect(found.status).toBe('unrestricted');
});

test('School.createWithAdmin - creates a school and its first admin atomically', async () => {
  const { school, admin } = await School.createWithAdmin({
    name: 'Autoescola Nova',
    adminEmail: 'admin@nova.com',
    adminPassword: 'Pass123!',
    adminName: 'Admin Nova',
  });
  expect(school.id).toBeDefined();
  expect(admin.school_id).toBe(school.id);
  expect(admin.role).toBe('ADMIN');
  expect(admin.email).toBe('admin@nova.com');

  const { User } = await import('../src/models/User.js');
  const found = await User.findById(admin.id, school.id);
  expect(found.id).toBe(admin.id);
});

test('School.createWithAdmin - rejects duplicate admin email', async () => {
  await School.createWithAdmin({
    name: 'Autoescola A',
    adminEmail: 'dup@test.com',
    adminPassword: 'Pass123!',
    adminName: 'Admin A',
  });
  await expect(
    School.createWithAdmin({
      name: 'Autoescola B',
      adminEmail: 'dup@test.com',
      adminPassword: 'Pass123!',
      adminName: 'Admin B',
    })
  ).rejects.toMatchObject({ statusCode: 409 });
});

test('School.updateBilling - sets plan and paid_until', async () => {
  const school = await School.create('Autoescola Billing');
  const updated = await School.updateBilling(school.id, { plan: 'mensal', paidUntil: '2099-01-01' });
  expect(updated.plan).toBe('mensal');
  expect(updated.paid_until).toBe('2099-01-01');
});

test('School.updateBilling - omitting a field leaves it unchanged', async () => {
  const school = await School.create('Autoescola Parcial');
  await School.updateBilling(school.id, { plan: 'mensal', paidUntil: '2099-01-01' });
  const updated = await School.updateBilling(school.id, { plan: 'anual' });
  expect(updated.plan).toBe('anual');
  expect(updated.paid_until).toBe('2099-01-01');
});

test('School.updateBilling - explicit null paidUntil clears it', async () => {
  const school = await School.create('Autoescola Clear');
  await School.updateBilling(school.id, { plan: 'mensal', paidUntil: '2099-01-01' });
  const updated = await School.updateBilling(school.id, { paidUntil: null });
  expect(updated.paid_until).toBeNull();
  expect(updated.plan).toBe('mensal');
});

test('School.updateBilling - rejects a malformed paidUntil', async () => {
  const school = await School.create('Autoescola Invalida');
  await expect(
    School.updateBilling(school.id, { paidUntil: 'not-a-date' })
  ).rejects.toMatchObject({ statusCode: 400 });
});
```

- [ ] **Step 6: Run tests to verify they fail**

Run: `TEST_DATABASE_URL=postgresql://cfc:cfc_password@localhost:5433/cfc_digital_test npm test -- tests/schools.test.js`
Expected: FAIL — `School.list is not a function` (and similar for `createWithAdmin`/`updateBilling`).

- [ ] **Step 7: Implement the `School` model**

Replace the contents of `src/models/School.js`:

```js
import { query, getPool } from '../db/pool.js';
import { BadRequestError, ConflictError, NotFoundError } from '../utils/errors.js';
import { hashPassword } from '../utils/passwordHash.js';
import { USER_ROLES } from '../constants.js';

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export class School {
  static async create(name) {
    if (!name || !name.trim()) throw new BadRequestError('name is required');
    const result = await query(
      'INSERT INTO schools (name) VALUES ($1) RETURNING id, name, plan, paid_until::TEXT AS paid_until, created_at',
      [name.trim()]
    );
    return result.rows[0];
  }

  static async findById(id) {
    const result = await query(
      'SELECT id, name, plan, paid_until::TEXT AS paid_until, created_at FROM schools WHERE id = $1',
      [id]
    );
    if (result.rows.length === 0) throw new NotFoundError('School not found');
    return result.rows[0];
  }

  static _computeStatus(paidUntil) {
    if (!paidUntil) return 'unrestricted';
    const today = new Date().toISOString().slice(0, 10);
    return paidUntil < today ? 'expired' : 'active';
  }

  static async list() {
    const result = await query(
      'SELECT id, name, plan, paid_until::TEXT AS paid_until, created_at FROM schools ORDER BY created_at DESC'
    );
    return result.rows.map((row) => ({ ...row, status: School._computeStatus(row.paid_until) }));
  }

  static async createWithAdmin({ name, adminEmail, adminPassword, adminName }) {
    if (!name || !name.trim()) throw new BadRequestError('name is required');
    if (!adminEmail || !adminPassword || !adminName) {
      throw new BadRequestError('adminEmail, adminPassword and adminName are required');
    }

    const existing = await query('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [adminEmail]);
    if (existing.rows.length > 0) {
      throw new ConflictError('Email already exists');
    }

    const passwordHash = await hashPassword(adminPassword);
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');

      const schoolResult = await client.query(
        'INSERT INTO schools (name) VALUES ($1) RETURNING id, name, plan, paid_until::TEXT AS paid_until, created_at',
        [name.trim()]
      );
      const school = schoolResult.rows[0];

      const adminResult = await client.query(
        `INSERT INTO users (email, password_hash, name, role, school_id)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, email, name, role, school_id, created_at`,
        [adminEmail, passwordHash, adminName, USER_ROLES.ADMIN, school.id]
      );

      await client.query('COMMIT');
      return { school, admin: adminResult.rows[0] };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  static async updateBilling(id, { plan, paidUntil } = {}) {
    const existing = await School.findById(id);

    const nextPlan = plan === undefined ? existing.plan : plan;
    let nextPaidUntil;
    if (paidUntil === undefined) {
      nextPaidUntil = existing.paid_until;
    } else if (paidUntil === null) {
      nextPaidUntil = null;
    } else {
      if (!DATE_REGEX.test(paidUntil)) {
        throw new BadRequestError('paidUntil must be a YYYY-MM-DD date or null');
      }
      nextPaidUntil = paidUntil;
    }

    const result = await query(
      `UPDATE schools SET plan = $1, paid_until = $2
       WHERE id = $3
       RETURNING id, name, plan, paid_until::TEXT AS paid_until, created_at`,
      [nextPlan ?? null, nextPaidUntil, id]
    );
    return result.rows[0];
  }
}
```

- [ ] **Step 8: Run tests to verify they pass**

Run: `TEST_DATABASE_URL=postgresql://cfc:cfc_password@localhost:5433/cfc_digital_test npm test -- tests/schools.test.js`
Expected: PASS (11 tests — 4 existing + 7 new)

- [ ] **Step 9: Run the full suite to confirm nothing else broke**

Run: `TEST_DATABASE_URL=postgresql://cfc:cfc_password@localhost:5433/cfc_digital_test npm test`
Expected: PASS, same count as before this task plus 7 (155 + 7 = 162), since nothing yet calls the new `School` methods from any route.

- [ ] **Step 10: Commit**

```bash
git add src/db/migrations/023_add_school_billing_fields.sql src/constants.js src/models/School.js tests/helpers.js tests/schools.test.js
git commit -m "feat: add billing fields to schools, PLATFORM_ADMIN role, School.createWithAdmin/updateBilling/list"
```

---

### Task 2: `PaymentRequiredError`, `billingGate` middleware, and `authMiddleware` wiring

**Files:**
- Modify: `src/utils/errors.js`
- Modify: `src/middleware/errorHandler.js`
- Create: `src/middleware/billingGate.js`
- Modify: `src/middleware/auth.js`
- Create: `tests/billingGate.test.js`

**Interfaces:**
- Consumes: `School.findById(id)` (Task 1, now returns `paid_until` as a `YYYY-MM-DD` string or `null`), `USER_ROLES.PLATFORM_ADMIN` (Task 1), `createSchool`/`createAdmin`/`createPlatformAdmin`/`tokenFor`/`createTestApp` from `tests/helpers.js`.
- Produces: `PaymentRequiredError` (402) in `src/utils/errors.js`. `billingGate(req, res, next): Promise<void>` — an Express middleware, exported from `src/middleware/billingGate.js`, that never throws (it calls `next(error)` internally on failure) so it's always safe to `await`. `authMiddleware` (unchanged export name/shape) now also enforces billing on every route that already uses it.

- [ ] **Step 1: Add `PaymentRequiredError`**

In `src/utils/errors.js`, add after `ConflictError`:

```js
export class PaymentRequiredError extends ApiError {
  constructor(message, paidUntil) {
    super(message, 402);
    this.name = 'PaymentRequiredError';
    this.paidUntil = paidUntil;
  }
}
```

- [ ] **Step 2: Surface `paidUntil` in the global error handler**

In `src/middleware/errorHandler.js`, add one line next to the existing `err.details` handling:

```js
  if (err.details) {
    errorResponse.details = err.details;
  }

  if (err.paidUntil) {
    errorResponse.paidUntil = err.paidUntil;
  }
```

- [ ] **Step 3: Write the failing tests for `billingGate`**

Create `tests/billingGate.test.js`:

```js
import express from 'express';
import request from 'supertest';
import {
  createTestApp, createAdmin, createPlatformAdmin, createSchool, tokenFor
} from './helpers.js';
import { School } from '../src/models/School.js';
import { authMiddleware } from '../src/middleware/auth.js';

const dummyRouter = express.Router();
dummyRouter.get('/', authMiddleware, (req, res) => res.json({ ok: true }));

const app = createTestApp(['/api/dummy', dummyRouter]);

test('billingGate - school with no paid_until (unrestricted) passes through', async () => {
  const admin = await createAdmin({ email: 'unrestricted@test.com' });
  const token = tokenFor(admin);
  const res = await request(app).get('/api/dummy').set('Authorization', `Bearer ${token}`);
  expect(res.status).toBe(200);
});

test('billingGate - school with future paid_until passes through', async () => {
  const school = await createSchool();
  await School.updateBilling(school.id, { plan: 'mensal', paidUntil: '2099-01-01' });
  const admin = await createAdmin({ email: 'future@test.com', schoolId: school.id });
  const token = tokenFor(admin);
  const res = await request(app).get('/api/dummy').set('Authorization', `Bearer ${token}`);
  expect(res.status).toBe(200);
});

test('billingGate - school with past paid_until blocks with 402', async () => {
  const school = await createSchool();
  await School.updateBilling(school.id, { plan: 'mensal', paidUntil: '2020-01-01' });
  const admin = await createAdmin({ email: 'expired@test.com', schoolId: school.id });
  const token = tokenFor(admin);
  const res = await request(app).get('/api/dummy').set('Authorization', `Bearer ${token}`);
  expect(res.status).toBe(402);
  expect(res.body.error).toBe('School subscription expired');
  expect(res.body.paidUntil).toBe('2020-01-01');
});

test('billingGate - login still succeeds for an expired school', async () => {
  const school = await createSchool();
  await School.updateBilling(school.id, { plan: 'mensal', paidUntil: '2020-01-01' });
  await createAdmin({ email: 'expiredlogin@test.com', password: 'Pass123!', schoolId: school.id });
  const res = await request(app)
    .post('/api/auth/login')
    .send({ email: 'expiredlogin@test.com', password: 'Pass123!' });
  expect(res.status).toBe(200);
  expect(res.body.token).toBeDefined();
});

test('billingGate - logout still succeeds for an expired school', async () => {
  const school = await createSchool();
  await School.updateBilling(school.id, { plan: 'mensal', paidUntil: '2020-01-01' });
  const admin = await createAdmin({ email: 'expiredlogout@test.com', schoolId: school.id });
  const token = tokenFor(admin);
  const res = await request(app).post('/api/auth/logout').set('Authorization', `Bearer ${token}`);
  expect(res.status).toBe(200);
});

test('billingGate - PLATFORM_ADMIN is never gated even on an expired placeholder school', async () => {
  const school = await createSchool();
  await School.updateBilling(school.id, { plan: 'mensal', paidUntil: '2020-01-01' });
  const platformAdmin = await createPlatformAdmin({ email: 'platform@test.com', schoolId: school.id });
  const token = tokenFor(platformAdmin);
  const res = await request(app).get('/api/dummy').set('Authorization', `Bearer ${token}`);
  expect(res.status).toBe(200);
});
```

- [ ] **Step 4: Run tests to verify they fail**

Run: `TEST_DATABASE_URL=postgresql://cfc:cfc_password@localhost:5433/cfc_digital_test npm test -- tests/billingGate.test.js`
Expected: FAIL — every request gets 200 today (no gate exists yet), so the `402` assertions fail.

- [ ] **Step 5: Implement `billingGate`**

Create `src/middleware/billingGate.js`:

```js
import { School } from '../models/School.js';
import { PaymentRequiredError } from '../utils/errors.js';
import { USER_ROLES } from '../constants.js';

const EXEMPT_PREFIXES = ['/api/auth/logout'];

export const billingGate = async (req, res, next) => {
  try {
    if (EXEMPT_PREFIXES.some((prefix) => req.path.startsWith(prefix))) {
      return next();
    }
    if (req.user.role === USER_ROLES.PLATFORM_ADMIN) {
      return next();
    }

    const school = await School.findById(req.user.schoolId);
    if (school.paid_until) {
      const today = new Date().toISOString().slice(0, 10);
      if (school.paid_until < today) {
        throw new PaymentRequiredError('School subscription expired', school.paid_until);
      }
    }

    next();
  } catch (error) {
    next(error);
  }
};
```

- [ ] **Step 6: Wire `billingGate` into `authMiddleware`**

Replace the contents of `src/middleware/auth.js`:

```js
// src/middleware/auth.js
import { extractTokenFromHeader, verifyToken } from '../utils/jwt.js';
import { UnauthorizedError } from '../utils/errors.js';
import { billingGate } from './billingGate.js';

/**
 * Authentication middleware - validates JWT token from Authorization header
 * Attaches decoded user info to req.user, then enforces the school's
 * billing status via billingGate before allowing the request through.
 * Returns 401 if token is missing or invalid.
 */
export const authMiddleware = async (req, res, next) => {
  try {
    const authHeader = req.get('Authorization');
    const token = extractTokenFromHeader(authHeader);
    const decoded = verifyToken(token);

    if (!decoded.schoolId) {
      return res.status(401).json({
        error: 'Invalid or expired token',
        statusCode: 401,
      });
    }

    req.user = decoded;
    await billingGate(req, res, next);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return res.status(401).json({
        error: error.message,
        statusCode: 401,
      });
    }
    res.status(401).json({
      error: 'Unauthorized',
      statusCode: 401,
    });
  }
};

/**
 * Optional authentication middleware - same as authMiddleware but doesn't fail if token missing
 * Silently skips authentication and allows next() to proceed
 */
export const optionalAuthMiddleware = (req, res, next) => {
  try {
    const authHeader = req.get('Authorization');
    if (authHeader) {
      const token = extractTokenFromHeader(authHeader);
      const decoded = verifyToken(token);
      req.user = decoded;
    }
  } catch (error) {
    // Silently ignore auth errors for optional auth
  }
  next();
};
```

Note: `billingGate` always resolves normally (it calls `next(error)` internally rather than throwing), so `authMiddleware`'s own `catch` block never intercepts a billing failure — a `PaymentRequiredError` reaches the global `errorHandler` (Step 2) and produces a 402, not the generic 401 `authMiddleware` would otherwise emit.

- [ ] **Step 7: Run tests to verify they pass**

Run: `TEST_DATABASE_URL=postgresql://cfc:cfc_password@localhost:5433/cfc_digital_test npm test -- tests/billingGate.test.js`
Expected: PASS (6 tests)

- [ ] **Step 8: Run the full suite to confirm nothing else broke**

Run: `TEST_DATABASE_URL=postgresql://cfc:cfc_password@localhost:5433/cfc_digital_test npm test`
Expected: PASS, same count as end of Task 1 plus 6 (162 + 6 = 168). Every existing test uses a school with `paid_until IS NULL` (unrestricted), so none of them should be affected by the new gate.

- [ ] **Step 9: Commit**

```bash
git add src/utils/errors.js src/middleware/errorHandler.js src/middleware/billingGate.js src/middleware/auth.js tests/billingGate.test.js
git commit -m "feat: add billingGate middleware, enforce hard lock on expired schools"
```

---

### Task 3: `platform.js` routes

**Files:**
- Create: `src/routes/platform.js`
- Modify: `src/routes/index.js`
- Create: `tests/platform.test.js`

**Interfaces:**
- Consumes: `School.list()`, `School.createWithAdmin(...)`, `School.updateBilling(id, {...})` (Task 1); `authMiddleware` (Task 2, now billing-gate-aware — though `PLATFORM_ADMIN` requests are exempted inside `billingGate` before any DB check runs); `requireRole` from `src/middleware/roleCheck.js` (unchanged); `validateRequired`/`validateEmail`/`validatePassword` from `src/utils/validators.js` (unchanged); `createPlatformAdmin`/`createAdmin`/`createInstructor`/`createStudent`/`tokenFor`/`createTestApp` from `tests/helpers.js`.
- Produces: `GET /api/platform/schools`, `POST /api/platform/schools`, `PUT /api/platform/schools/:id/billing` — all `PLATFORM_ADMIN`-only.

- [ ] **Step 1: Write the failing tests**

Create `tests/platform.test.js`:

```js
import request from 'supertest';
import {
  createTestApp, createPlatformAdmin, createAdmin, createInstructor, createStudent, tokenFor
} from './helpers.js';
import platformRouter from '../src/routes/platform.js';

const app = createTestApp(['/api/platform', platformRouter]);

let platformAdmin, platformAdminToken, admin, adminToken;

beforeEach(async () => {
  platformAdmin = await createPlatformAdmin();
  platformAdminToken = tokenFor(platformAdmin);
  admin = await createAdmin({ email: 'schooladmin@test.com' });
  adminToken = tokenFor(admin);
});

test('GET /api/platform/schools - rejects non-platform-admin roles', async () => {
  const res = await request(app)
    .get('/api/platform/schools')
    .set('Authorization', `Bearer ${adminToken}`);
  expect(res.status).toBe(403);
});

test('GET /api/platform/schools - rejects unauthenticated requests', async () => {
  const res = await request(app).get('/api/platform/schools');
  expect(res.status).toBe(401);
});

test('GET /api/platform/schools - platform admin lists all schools', async () => {
  const res = await request(app)
    .get('/api/platform/schools')
    .set('Authorization', `Bearer ${platformAdminToken}`);
  expect(res.status).toBe(200);
  expect(Array.isArray(res.body)).toBe(true);
  expect(res.body.length).toBeGreaterThanOrEqual(1);
  expect(res.body[0]).toHaveProperty('status');
});

test('POST /api/platform/schools - creates a school with a working admin', async () => {
  const res = await request(app)
    .post('/api/platform/schools')
    .set('Authorization', `Bearer ${platformAdminToken}`)
    .send({
      name: 'Autoescola Onboarding',
      adminEmail: 'onboard@test.com',
      adminPassword: 'Pass123!',
      adminName: 'Onboard Admin',
    });
  expect(res.status).toBe(201);
  expect(res.body.school.name).toBe('Autoescola Onboarding');
  expect(res.body.admin.email).toBe('onboard@test.com');
  expect(res.body.admin.role).toBe('ADMIN');

  const loginRes = await request(app)
    .post('/api/auth/login')
    .send({ email: 'onboard@test.com', password: 'Pass123!' });
  expect(loginRes.status).toBe(200);
  expect(loginRes.body.user.email).toBe('onboard@test.com');
});

test('POST /api/platform/schools - rejects missing fields', async () => {
  const res = await request(app)
    .post('/api/platform/schools')
    .set('Authorization', `Bearer ${platformAdminToken}`)
    .send({ name: 'Autoescola Incompleta' });
  expect(res.status).toBe(400);
});

test('POST /api/platform/schools - instructor and student cannot create schools', async () => {
  const instructor = await createInstructor({ email: 'inst@test.com' });
  const student = await createStudent({ email: 'stu@test.com' });
  for (const token of [tokenFor(instructor), tokenFor(student)]) {
    const res = await request(app)
      .post('/api/platform/schools')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'X', adminEmail: 'x@test.com', adminPassword: 'Pass123!', adminName: 'X' });
    expect(res.status).toBe(403);
  }
});

test('PUT /api/platform/schools/:id/billing - sets plan and paid_until', async () => {
  const create = await request(app)
    .post('/api/platform/schools')
    .set('Authorization', `Bearer ${platformAdminToken}`)
    .send({
      name: 'Autoescola Billing Route',
      adminEmail: 'billingroute@test.com',
      adminPassword: 'Pass123!',
      adminName: 'Billing Admin',
    });
  const schoolId = create.body.school.id;

  const res = await request(app)
    .put(`/api/platform/schools/${schoolId}/billing`)
    .set('Authorization', `Bearer ${platformAdminToken}`)
    .send({ plan: 'mensal', paidUntil: '2099-01-01' });

  expect(res.status).toBe(200);
  expect(res.body.plan).toBe('mensal');
  expect(res.body.paid_until).toBe('2099-01-01');
});

test('PUT /api/platform/schools/:id/billing - rejects non-platform-admin roles', async () => {
  const res = await request(app)
    .put(`/api/platform/schools/${admin.school_id}/billing`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ plan: 'mensal', paidUntil: '2099-01-01' });
  expect(res.status).toBe(403);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `TEST_DATABASE_URL=postgresql://cfc:cfc_password@localhost:5433/cfc_digital_test npm test -- tests/platform.test.js`
Expected: FAIL — `Cannot find module '../src/routes/platform.js'`

- [ ] **Step 3: Implement `platform.js`**

Create `src/routes/platform.js`:

```js
import express from 'express';
import { School } from '../models/School.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireRole } from '../middleware/roleCheck.js';
import { USER_ROLES } from '../constants.js';
import { validateRequired, validateEmail, validatePassword } from '../utils/validators.js';

const router = express.Router();

router.get('/schools', authMiddleware, requireRole(USER_ROLES.PLATFORM_ADMIN), async (req, res) => {
  const schools = await School.list();
  res.json(schools);
});

router.post('/schools', authMiddleware, requireRole(USER_ROLES.PLATFORM_ADMIN), async (req, res) => {
  const { name, adminEmail, adminPassword, adminName } = req.body;

  validateRequired(name, 'name');
  validateRequired(adminEmail, 'adminEmail');
  validateRequired(adminPassword, 'adminPassword');
  validateRequired(adminName, 'adminName');
  validateEmail(adminEmail);
  validatePassword(adminPassword);

  const result = await School.createWithAdmin({ name, adminEmail, adminPassword, adminName });
  res.status(201).json(result);
});

router.put('/schools/:id/billing', authMiddleware, requireRole(USER_ROLES.PLATFORM_ADMIN), async (req, res) => {
  const { plan, paidUntil } = req.body;
  const school = await School.updateBilling(req.params.id, { plan, paidUntil });
  res.json(school);
});

export default router;
```

- [ ] **Step 4: Mount the router**

In `src/routes/index.js`, add the import and mount line:

```js
import authRouter from './auth.js';
import userRouter from './users.js';
import vehiclesRouter from './vehicles.js';
import notificationsRouter from './notifications.js';
import cronRouter from './cron.js';
import instructorsRouter from './instructors.js';
import slotsRouter from './slots.js';
import lessonSlotsRouter from './lessonSlots.js';
import examResultsRouter from './examResults.js';
import platformRouter from './platform.js';

export const mountRoutes = (app) => {
  app.use('/api/auth', authRouter);
  app.use('/api/users', userRouter);
  app.use('/api/vehicles', vehiclesRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/cron', cronRouter);
  app.use('/api/instructors', instructorsRouter);
  app.use('/api/slots', slotsRouter);
  app.use('/api/lesson-slots', lessonSlotsRouter);
  app.use('/api/exam-results', examResultsRouter);
  app.use('/api/platform', platformRouter);
};
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `TEST_DATABASE_URL=postgresql://cfc:cfc_password@localhost:5433/cfc_digital_test npm test -- tests/platform.test.js`
Expected: PASS (8 tests)

- [ ] **Step 6: Run the full suite**

Run: `TEST_DATABASE_URL=postgresql://cfc:cfc_password@localhost:5433/cfc_digital_test npm test`
Expected: PASS, full suite (168 + 8 = 176).

- [ ] **Step 7: Manually verify the end-to-end flow**

Run:
```bash
DATABASE_URL=postgresql://cfc:cfc_password@localhost:5432/cfc_digital_dev npm run dev &
sleep 2
```
You'll need a `PLATFORM_ADMIN` user in the dev DB to get a token — there is no seed for one yet (out of scope for this plan; use `node`'s REPL or a one-off script calling `User.create(..., 'PLATFORM_ADMIN', ..., DEFAULT_SCHOOL_ID)` against the dev DB if you want to exercise this by hand). Skip this manual step if that's not set up; the automated suite in Steps 5-6 already proves the behavior end-to-end. Stop the dev server afterward (`pgrep -f "src/index.js"` then `kill`) if you started it.

- [ ] **Step 8: Commit**

```bash
git add src/routes/platform.js src/routes/index.js tests/platform.test.js
git commit -m "feat: add platform.js routes for school creation and billing management"
```

---

## Self-Review Notes

- **Spec coverage:** every requirement in `docs/superpowers/specs/2026-08-13-billing-gate-design.md` maps to a task — `plan`/`paid_until` columns and `NULL`-means-unrestricted (Task 1), `PLATFORM_ADMIN` role (Task 1), `createWithAdmin` transaction (Task 1), hard-lock enforcement with the exact exemption list and 402 shape (Task 2), and the three platform routes (Task 3).
- **Architecture deviation flagged, not silent:** the spec's "mount billingGate globally right after authMiddleware" doesn't fit this codebase's actual per-route middleware composition (confirmed by reading `src/index.js` and all 7 existing route files — there is no global `authMiddleware`). The Global Constraints section documents the adaptation (call `billingGate` from inside `authMiddleware`) that preserves every behavior the spec specified — the same exemptions, the same 402 shape, the same routes gated — while requiring zero changes to existing route files instead of touching all 7 of them.
- **Type/signature consistency:** `School.findById(id)` keeps its single-argument signature throughout (no `schoolId` scoping parameter — `School` is the tenant root, not a tenant-scoped table); `billingGate` and `authMiddleware` both reference it the same way. `paid_until` is a string everywhere after Task 1 (cast via `::TEXT`), so `billingGate`'s string comparison (`school.paid_until < today`) in Task 2 is safe without any `Date` handling.
- **Test isolation:** no test in any task ever mutates `DEFAULT_SCHOOL_ID`'s billing fields — every expired-school test creates its own throwaway school via `createSchool()` first, since `tests/setup.js`'s `afterEach` deletes all schools except the default one (it does not reset that row's columns between tests), and the whole suite runs `--runInBand` against one shared database.
