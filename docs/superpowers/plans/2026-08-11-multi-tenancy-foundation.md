# Multi-Tenancy Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `school_id` tenant boundary to every business table, scope every model query and route by the caller's school, and carry the tenant in the JWT — so two driving schools can safely share one deployment.

**Architecture:** A new `schools` table is the tenant root. Every existing business table (`users`, `vehicles`, `instructor_vehicles`, `instructor_availability`, `lesson_slots`, `exam_results`, `notifications`, `notification_preferences`) gets a required `school_id UUID REFERENCES schools(id)` column. Login resolves the user's `school_id` and embeds it in the JWT payload; `authMiddleware` rejects any token missing it. Every model method that reads/writes a tenant-owned row takes `schoolId` as a required parameter (no default) and filters/sets it explicitly — a forgotten call site throws immediately instead of silently leaking data. Routes always derive `schoolId` from `req.user.schoolId`, never from client input, so a malicious or buggy request body can never move a resource into another tenant.

**Tech Stack:** Node.js (ESM), Express 5, PostgreSQL (`pg`), Jest + Supertest, existing idempotent SQL-file migration runner (`src/db/init.js`, no migration-tracking table — every `.sql` file re-runs on every boot).

## Global Constraints

- All new/modified SQL must stay idempotent (`ADD COLUMN IF NOT EXISTS`, `IF NOT EXISTS` constraint checks) since migrations re-run on every server start (`src/db/init.js:8-29`).
- Every model method touching a tenant-owned table takes `schoolId` as a **required** parameter — never give it a default value in production model code. Test helpers may default it; models must not.
- Routes must always pass `req.user.schoolId`, never a client-supplied `school_id` from the request body, when creating or updating a resource.
- Cross-tenant access to a resource by ID returns 404 (`NotFoundError`), never 403 — do not confirm to a caller that a resource exists in another tenant.
- `users.email` stays globally unique across the whole platform (login takes only email+password, no school selector yet) — do not scope the email uniqueness check by `school_id`.
- `vehicles.plate` uniqueness becomes scoped per school (`UNIQUE(school_id, plate)`), replacing the current global unique constraint.
- Run tests with `npm test` (requires `TEST_DATABASE_URL` pointing at a Postgres instance on port 5433 per repo convention); tests run with `--runInBand` so no parallel-DB-access races to worry about.
- Test DB cleanup lives in `tests/setup.js`'s `afterEach` — any new table added to the tenant model must be added to that cleanup, in child-to-parent FK order.

---

### Task 1: Schools table, School model, and the default-school constant

**Files:**
- Create: `src/db/migrations/021_create_schools.sql`
- Create: `src/models/School.js`
- Modify: `src/constants.js`
- Create: `tests/schools.test.js`
- Modify: `tests/setup.js`

**Interfaces:**
- Produces: `School.create(name: string): Promise<{id, name, created_at}>`, `School.findById(id: string): Promise<{id, name, created_at}>` (throws `NotFoundError` if missing), `DEFAULT_SCHOOL_ID: string` constant (a fixed UUID that always exists after migrations run, used as the tenant for all pre-existing/dev data).

- [ ] **Step 1: Write the migration**

Create `src/db/migrations/021_create_schools.sql`:

```sql
CREATE TABLE IF NOT EXISTS schools (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       VARCHAR(255) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO schools (id, name)
VALUES ('00000000-0000-0000-0000-000000000001', 'Default School')
ON CONFLICT (id) DO NOTHING;
```

- [ ] **Step 2: Run the migration and verify**

Run: `npm run db:migrate`
Expected: `✓ 021_create_schools.sql completed` in the output, no errors.

- [ ] **Step 3: Add the `DEFAULT_SCHOOL_ID` constant**

In `src/constants.js`, add:

```js
export const DEFAULT_SCHOOL_ID = '00000000-0000-0000-0000-000000000001';
```

- [ ] **Step 4: Write the failing test for the School model**

Create `tests/schools.test.js`:

```js
import { School } from '../src/models/School.js';

test('School.create - creates a school', async () => {
  const school = await School.create('Autoescola Teste');
  expect(school.id).toBeDefined();
  expect(school.name).toBe('Autoescola Teste');
});

test('School.create - rejects empty name', async () => {
  await expect(School.create('')).rejects.toMatchObject({ statusCode: 400 });
});

test('School.findById - returns school', async () => {
  const created = await School.create('Autoescola X');
  const found = await School.findById(created.id);
  expect(found.name).toBe('Autoescola X');
});

test('School.findById - throws NotFoundError for unknown id', async () => {
  await expect(
    School.findById('00000000-0000-0000-0000-999999999999')
  ).rejects.toMatchObject({ statusCode: 404 });
});
```

- [ ] **Step 5: Run test to verify it fails**

Run: `npm test -- tests/schools.test.js`
Expected: FAIL — `Cannot find module '../src/models/School.js'`

- [ ] **Step 6: Implement the School model**

Create `src/models/School.js`:

```js
import { query } from '../db/pool.js';
import { BadRequestError, NotFoundError } from '../utils/errors.js';

export class School {
  static async create(name) {
    if (!name || !name.trim()) throw new BadRequestError('name is required');
    const result = await query(
      'INSERT INTO schools (name) VALUES ($1) RETURNING id, name, created_at',
      [name.trim()]
    );
    return result.rows[0];
  }

  static async findById(id) {
    const result = await query(
      'SELECT id, name, created_at FROM schools WHERE id = $1',
      [id]
    );
    if (result.rows.length === 0) throw new NotFoundError('School not found');
    return result.rows[0];
  }
}
```

- [ ] **Step 7: Run test to verify it passes**

Run: `npm test -- tests/schools.test.js`
Expected: PASS (4 tests)

- [ ] **Step 8: Keep the permanent default school out of test cleanup**

In `tests/setup.js`, import the constant and clean up any extra schools created during tests without touching the permanent default row:

```js
import { initPool, closePool, query } from '../src/db/pool.js';
import { runMigrations } from '../src/db/init.js';
import { DEFAULT_SCHOOL_ID } from '../src/constants.js';

beforeAll(async () => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgresql://localhost/cfc_digital_test';
  process.env.NODE_ENV = 'test';
  initPool();
  await runMigrations();
});

afterEach(async () => {
  try {
    await query('DELETE FROM notifications');
    await query('DELETE FROM notification_preferences');
    await query('DELETE FROM exam_results');
    await query('DELETE FROM lesson_slots');
    await query('DELETE FROM instructor_availability');
    await query('DELETE FROM instructor_vehicles');
    await query('DELETE FROM vehicles');
    await query('DELETE FROM users');
    await query('DELETE FROM schools WHERE id != $1', [DEFAULT_SCHOOL_ID]);
  } catch (error) {
    console.error('Error cleaning up test database:', error);
  }
});

afterAll(async () => {
  await closePool();
});
```

- [ ] **Step 9: Run full suite to confirm nothing else broke**

Run: `npm test`
Expected: PASS — same pass count as before this task (this task only adds new tables/model, nothing existing references `schools` yet).

- [ ] **Step 10: Commit**

```bash
git add src/db/migrations/021_create_schools.sql src/models/School.js src/constants.js tests/schools.test.js tests/setup.js
git commit -m "feat: add schools table and School model as tenant root"
```

---

### Task 2: Add `school_id` to every tenant table (migration only)

**Files:**
- Create: `src/db/migrations/022_add_school_id_to_tenant_tables.sql`

**Interfaces:**
- Consumes: `schools` table and the fixed default row from Task 1.
- Produces: a `school_id UUID NOT NULL REFERENCES schools(id)` column on `users`, `vehicles`, `instructor_vehicles`, `instructor_availability`, `lesson_slots`, `exam_results`, `notifications`, `notification_preferences`, all backfilled to the default school; `vehicles.plate` uniqueness becomes `UNIQUE(school_id, plate)` instead of globally unique. No application code changes yet — this task is schema-only and must not break any existing test (every column is backfilled before existing tests run).

- [ ] **Step 1: Write the migration**

Create `src/db/migrations/022_add_school_id_to_tenant_tables.sql`:

```sql
-- users
ALTER TABLE users ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE users SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE users ALTER COLUMN school_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_school ON users(school_id);

-- vehicles
ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE vehicles SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE vehicles ALTER COLUMN school_id SET NOT NULL;
ALTER TABLE vehicles DROP CONSTRAINT IF EXISTS vehicles_plate_key;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'vehicles_school_plate_unique'
  ) THEN
    ALTER TABLE vehicles ADD CONSTRAINT vehicles_school_plate_unique UNIQUE (school_id, plate);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_vehicles_school ON vehicles(school_id);

-- instructor_vehicles
ALTER TABLE instructor_vehicles ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE instructor_vehicles SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE instructor_vehicles ALTER COLUMN school_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_instructor_vehicles_school ON instructor_vehicles(school_id);

-- instructor_availability
ALTER TABLE instructor_availability ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE instructor_availability SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE instructor_availability ALTER COLUMN school_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_instructor_availability_school ON instructor_availability(school_id);

-- lesson_slots
ALTER TABLE lesson_slots ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE lesson_slots SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE lesson_slots ALTER COLUMN school_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_lesson_slots_school ON lesson_slots(school_id);

-- exam_results
ALTER TABLE exam_results ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE exam_results SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE exam_results ALTER COLUMN school_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_exam_results_school ON exam_results(school_id);

-- notifications
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE notifications SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE notifications ALTER COLUMN school_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_school ON notifications(school_id);

-- notification_preferences
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE notification_preferences SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE notification_preferences ALTER COLUMN school_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notification_preferences_school ON notification_preferences(school_id);
```

- [ ] **Step 2: Run the migration**

Run: `npm run db:migrate`
Expected: `✓ 022_add_school_id_to_tenant_tables.sql completed`, no errors.

- [ ] **Step 3: Run the full test suite to confirm nothing broke**

Run: `npm test`
Expected: PASS — same pass count as end of Task 1. No model or route yet reads/writes `school_id`, so existing INSERTs still work (Postgres only requires `NOT NULL` columns to be filled by INSERTs made *after* the migration ran — but since the migration ran once via `beforeAll`'s `runMigrations()` before any test INSERT executes, and every existing INSERT statement omits `school_id`, this **will fail** because `school_id` has no `DEFAULT` and is `NOT NULL`. Confirm this is exactly the failure you see (INSERT statements erroring with `null value in column "school_id" violates not-null constraint`) — that failure is expected and is resolved starting in Task 3. Do not attempt to fix it in this task; this task's job is only to prove the migration itself runs cleanly. Note in the commit message that tests are red on purpose.

- [ ] **Step 4: Commit**

```bash
git add src/db/migrations/022_add_school_id_to_tenant_tables.sql
git commit -m "feat: add required school_id column to every tenant table

Test suite is intentionally red after this commit (INSERTs omit
school_id) until Task 3 updates User/auth to supply it."
```

---

### Task 3: JWT tenant claim, User model scoping, auth enforcement, and test infrastructure

**Files:**
- Modify: `src/models/User.js`
- Modify: `src/routes/auth.js`
- Modify: `src/middleware/auth.js`
- Modify: `tests/helpers.js`
- Modify: `tests/auth.test.js`
- Modify: `tests/users.test.js`

**Interfaces:**
- Consumes: `DEFAULT_SCHOOL_ID` from `src/constants.js` (Task 1).
- Produces: `User.create(email, password, name, role, phoneNumber, purchasedLessons, category, schoolId)` (schoolId required), `User.findById(id, schoolId)`, `User.update(id, updates, schoolId)`, `User.delete(id, schoolId)`, `User.list({limit, offset, schoolId})` — all required `schoolId`. `User.findByEmail`/`User.authenticate` stay unscoped (global email lookup for login) but now return a row that includes `school_id`. JWT payload gains `schoolId`. `tests/helpers.js` exports `createSchool(overrides)` and every `createAdmin`/`createInstructor`/`createStudent`/`tokenFor` now supports/uses `schoolId` (defaulting to `DEFAULT_SCHOOL_ID` when not overridden — this default lives in the test helper, not in the model).

- [ ] **Step 1: Update the User model**

Replace the contents of `src/models/User.js`:

```js
// src/models/User.js
import { query } from '../db/pool.js';
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
} from '../utils/errors.js';
import { hashPassword, verifyPassword } from '../utils/passwordHash.js';
import { USER_ROLES } from '../constants.js';

export class User {
  static async create(email, password, name, role, phoneNumber = null, purchasedLessons = 0, category = null, schoolId) {
    if (!schoolId) throw new BadRequestError('schoolId is required');

    const validRoles = Object.values(USER_ROLES);
    if (!validRoles.includes(role)) {
      throw new BadRequestError(`Invalid role. Must be one of: ${validRoles.join(', ')}`);
    }

    const existingUser = await query(
      'SELECT id FROM users WHERE LOWER(email) = LOWER($1)',
      [email]
    );

    if (existingUser.rows.length > 0) {
      throw new ConflictError('Email already exists');
    }

    const passwordHash = await hashPassword(password);

    const result = await query(
      `INSERT INTO users (email, password_hash, name, role, phone_number, purchased_lessons, category, school_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, email, name, role, phone_number, purchased_lessons, category, school_id, created_at, updated_at`,
      [email, passwordHash, name, role, phoneNumber, purchasedLessons, category, schoolId]
    );

    return result.rows[0];
  }

  static async findById(id, schoolId) {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      throw new NotFoundError('User not found');
    }

    const result = await query(
      'SELECT id, email, name, role, phone_number, purchased_lessons, category, school_id, created_at, updated_at FROM users WHERE id = $1 AND school_id = $2',
      [id, schoolId]
    );

    if (result.rows.length === 0) {
      throw new NotFoundError('User not found');
    }

    return result.rows[0];
  }

  static async findByEmail(email) {
    const result = await query(
      'SELECT * FROM users WHERE LOWER(email) = LOWER($1)',
      [email]
    );

    if (result.rows.length === 0) {
      return null;
    }

    return result.rows[0];
  }

  static async authenticate(email, password) {
    const user = await this.findByEmail(email);

    if (!user) {
      throw new BadRequestError('Invalid email or password');
    }

    const isValidPassword = await verifyPassword(password, user.password_hash);

    if (!isValidPassword) {
      throw new BadRequestError('Invalid email or password');
    }

    const { password_hash, ...userWithoutPassword } = user;
    return userWithoutPassword;
  }

  static async update(id, updates, schoolId) {
    const allowedFields = ['name', 'email', 'phone_number', 'purchased_lessons', 'category'];
    const updateFields = Object.keys(updates).filter((key) =>
      allowedFields.includes(key)
    );

    if (updateFields.length === 0) {
      throw new BadRequestError('No valid fields to update');
    }

    if (updates.category !== undefined && updates.category !== null) {
      const validCategories = [null, 'A', 'B', 'AB', 'C', 'D', 'E'];
      if (!validCategories.includes(updates.category)) {
        throw new BadRequestError(`Invalid category. Must be one of: ${validCategories.filter(c => c !== null).join(', ')}, or null`);
      }
    }

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      throw new NotFoundError('User not found');
    }

    const existingUser = await query('SELECT id FROM users WHERE id = $1 AND school_id = $2', [id, schoolId]);
    if (existingUser.rows.length === 0) {
      throw new NotFoundError('User not found');
    }

    const setClauses = updateFields
      .map((field, index) => `${field} = $${index + 1}`)
      .join(', ');

    const values = [
      ...updateFields.map((field) => updates[field]),
      id,
      schoolId,
    ];

    const result = await query(
      `UPDATE users SET ${setClauses}, updated_at = CURRENT_TIMESTAMP
       WHERE id = $${updateFields.length + 1} AND school_id = $${updateFields.length + 2}
       RETURNING id, email, name, role, phone_number, purchased_lessons, category, school_id, created_at, updated_at`,
      values
    );

    return result.rows[0];
  }

  static async delete(id, schoolId) {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      throw new NotFoundError('User not found');
    }

    const result = await query('DELETE FROM users WHERE id = $1 AND school_id = $2', [id, schoolId]);

    if (result.rowCount === 0) {
      throw new NotFoundError('User not found');
    }
  }

  static async list({ limit = 20, offset = 0, schoolId } = {}) {
    if (!schoolId) throw new BadRequestError('schoolId is required');

    const [dataResult, countResult] = await Promise.all([
      query(
        'SELECT id, email, name, role, phone_number, purchased_lessons, category, school_id, created_at, updated_at FROM users WHERE school_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3',
        [schoolId, limit, offset]
      ),
      query('SELECT COUNT(*) FROM users WHERE school_id = $1', [schoolId]),
    ]);
    return { rows: dataResult.rows, total: parseInt(countResult.rows[0].count, 10) };
  }
}
```

- [ ] **Step 2: Update the login/me routes to carry the tenant claim**

In `src/routes/auth.js`, update the `/login` and `/me` handlers:

```js
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    validateRequired(email, 'email');
    validateRequired(password, 'password');
    validateEmail(email);
    validatePassword(password);

    const user = await User.authenticate(email, password);

    const token = generateToken({
      userId: user.id,
      email: user.email,
      role: user.role,
      schoolId: user.school_id,
    });

    res.status(200).json({
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
    });
  } catch (error) {
    const statusCode = error.statusCode || 500;
    res.status(statusCode).json({
      error: error.message,
      statusCode,
    });
  }
});
```

```js
router.get('/me', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.user.userId, req.user.schoolId);
    res.status(200).json(user);
  } catch (error) {
    const statusCode = error.statusCode || 500;
    res.status(statusCode).json({
      error: error.message,
      statusCode,
    });
  }
});
```

(Leave `POST /logout` untouched.)

- [ ] **Step 3: Enforce the tenant claim in `authMiddleware`**

In `src/middleware/auth.js`, update `authMiddleware`:

```js
export const authMiddleware = (req, res, next) => {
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
    next();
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
```

(Leave `optionalAuthMiddleware` untouched — it is not mounted on any route.)

- [ ] **Step 4: Update `tests/helpers.js` to default new users to the shared test school**

Replace the contents of `tests/helpers.js`:

```js
import express from 'express';
import request from 'supertest';
import { User } from '../src/models/User.js';
import { School } from '../src/models/School.js';
import { generateToken } from '../src/utils/jwt.js';
import { DEFAULT_SCHOOL_ID } from '../src/constants.js';
import authRouter from '../src/routes/auth.js';

export const createTestApp = (...routers) => {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  for (const [path, router] of routers) {
    app.use(path, router);
  }
  return app;
};

export const createSchool = (overrides = {}) =>
  School.create(overrides.name ?? 'Test School');

export const createAdmin = (overrides = {}) =>
  User.create(
    overrides.email    ?? 'admin@test.com',
    overrides.password ?? 'Pass123!',
    overrides.name     ?? 'Admin',
    'ADMIN',
    overrides.phone    ?? null,
    0,
    null,
    overrides.schoolId ?? DEFAULT_SCHOOL_ID
  );

export const createInstructor = (overrides = {}) =>
  User.create(
    overrides.email    ?? 'instructor@test.com',
    overrides.password ?? 'Pass123!',
    overrides.name     ?? 'Instructor',
    'INSTRUCTOR',
    overrides.phone    ?? null,
    0,
    null,
    overrides.schoolId ?? DEFAULT_SCHOOL_ID
  );

export const createStudent = (overrides = {}) =>
  User.create(
    overrides.email             ?? 'student@test.com',
    overrides.password          ?? 'Pass123!',
    overrides.name              ?? 'Student',
    'STUDENT',
    overrides.phone             ?? null,
    overrides.purchasedLessons  ?? 10,
    overrides.category          ?? 'B',
    overrides.schoolId          ?? DEFAULT_SCHOOL_ID
  );

export const createVehicle = async (overrides = {}) => {
  const { Vehicle } = await import('../src/models/Vehicle.js');
  return Vehicle.create(
    overrides.plate ?? 'ABC1234',
    overrides.model ?? 'Gol',
    overrides.year  ?? 2022,
    overrides.schoolId ?? DEFAULT_SCHOOL_ID
  );
};

export const linkVehicle = async (instructorId, vehicleId, schoolId = DEFAULT_SCHOOL_ID) => {
  const { InstructorVehicle } = await import('../src/models/InstructorVehicle.js');
  return InstructorVehicle.link(instructorId, vehicleId, schoolId);
};

export const addAvailability = async (instructorId, vehicleId, overrides = {}) => {
  const { InstructorAvailability } = await import('../src/models/InstructorAvailability.js');
  return InstructorAvailability.create(
    instructorId,
    vehicleId,
    overrides.dayOfWeek  ?? 1,
    overrides.startTime  ?? '08:00',
    overrides.endTime    ?? '20:00',
    overrides.schoolId   ?? DEFAULT_SCHOOL_ID
  );
};

export const tokenFor = (user) =>
  generateToken({ userId: user.id, email: user.email, role: user.role, schoolId: user.school_id });

export const requestWithAuth = (app, method, path, token) => {
  const req = request(app)[method.toLowerCase()](path);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req;
};
```

- [ ] **Step 5: Update `tests/auth.test.js`'s local helpers (it does not use `tests/helpers.js`)**

In `tests/auth.test.js`, update the two local helper functions to supply the tenant:

```js
import express from 'express';
import request from 'supertest';
import { User } from '../src/models/User.js';
import { generateToken } from '../src/utils/jwt.js';
import { DEFAULT_SCHOOL_ID } from '../src/constants.js';
import authRouter from '../src/routes/auth.js';

const createTestApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  return app;
};

const createTestUser = (email, password, name, role) =>
  User.create(email, password, name, role, null, 0, null, DEFAULT_SCHOOL_ID);

const getAuthToken = (userId, email, role) =>
  generateToken({ userId, email, role, schoolId: DEFAULT_SCHOOL_ID });

const requestWithAuth = (app, method, path, token) => {
  const req = request(app)[method.toLowerCase()](path);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req;
};
```

Leave every `describe`/`it` block in that file unchanged — only the four helper definitions above change.

- [ ] **Step 6: Run the auth and users test files**

Run: `npm test -- tests/auth.test.js tests/users.test.js`
Expected: PASS — all existing tests green again now that every `User.create` call site supplies a `schoolId`.

- [ ] **Step 7: Add a cross-tenant isolation test to `tests/users.test.js`**

Add this new `describe` block at the end of `tests/users.test.js`, before the closing of the outer `describe('User CRUD Routes', ...)`:

```js
  describe('tenant isolation', () => {
    test('admin cannot see or fetch a user from another school', async () => {
      const { createSchool, createAdmin: createAdminHelper, createStudent: createStudentHelper, tokenFor: tokenForHelper } = await import('./helpers.js');
      const otherSchool = await createSchool();
      const otherStudent = await createStudentHelper({ email: 'other-school-student@example.com', schoolId: otherSchool.id });

      const listRes = await request(app)
        .get('/api/users')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(listRes.body.data.find((u) => u.id === otherStudent.id)).toBeUndefined();

      const getRes = await request(app)
        .get(`/api/users/${otherStudent.id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(getRes.status).toBe(404);

      const otherAdmin = await createAdminHelper({ email: 'other-school-admin@example.com', schoolId: otherSchool.id });
      const otherAdminToken = tokenForHelper(otherAdmin);
      const otherListRes = await request(app)
        .get('/api/users')
        .set('Authorization', `Bearer ${otherAdminToken}`);
      expect(otherListRes.body.data.length).toBe(1);
      expect(otherListRes.body.data[0].id).toBe(otherStudent.id);
    });
  });
```

- [ ] **Step 8: Run test to verify it passes**

Run: `npm test -- tests/users.test.js`
Expected: PASS (all tests including the new isolation test)

- [ ] **Step 9: Run full suite**

Run: `npm test`
Expected: Every other test file (vehicles, instructors, lesson-slots, slots, exam-results, notifications, cron) still fails at this point with "school_id" not-null violations wherever those files call `Vehicle.create`/`InstructorVehicle.link`/etc. through `tests/helpers.js` — that's expected and resolved in Tasks 4-8. Confirm `tests/auth.test.js`, `tests/users.test.js`, and `tests/schools.test.js` are green.

- [ ] **Step 10: Commit**

```bash
git add src/models/User.js src/routes/auth.js src/middleware/auth.js tests/helpers.js tests/auth.test.js tests/users.test.js
git commit -m "feat: carry school_id in JWT, scope User model by tenant"
```

---

### Task 4: Vehicle model tenant scoping

**Files:**
- Modify: `src/models/Vehicle.js`
- Modify: `src/routes/vehicles.js`
- Modify: `tests/vehicles.test.js`

**Interfaces:**
- Consumes: `req.user.schoolId` (Task 3).
- Produces: `Vehicle.create(plate, model, year, schoolId)`, `Vehicle.findById(id, schoolId)`, `Vehicle.list({limit, offset, schoolId})`, `Vehicle.update(id, {plate, model, year}, schoolId)`, `Vehicle.delete(id, schoolId)` — all `schoolId` required. Plate-duplicate checks now scoped per school.

- [ ] **Step 1: Update the Vehicle model**

Replace the contents of `src/models/Vehicle.js`:

```js
import { query } from '../db/pool.js';
import { BadRequestError, ConflictError, NotFoundError } from '../utils/errors.js';

export class Vehicle {
  static async create(plate, model, year, schoolId) {
    if (!plate || !model || !year) {
      throw new BadRequestError('plate, model and year are required');
    }
    if (!schoolId) throw new BadRequestError('schoolId is required');

    const dup = await query(
      'SELECT id FROM vehicles WHERE LOWER(plate) = LOWER($1) AND school_id = $2',
      [plate, schoolId]
    );
    if (dup.rows.length > 0) {
      throw new ConflictError('Plate already registered');
    }

    const result = await query(
      `INSERT INTO vehicles (plate, model, year, school_id) VALUES ($1, $2, $3, $4)
       RETURNING id, plate, model, year, school_id, created_at`,
      [plate.toUpperCase(), model, year, schoolId]
    );

    return result.rows[0];
  }

  static async findById(id, schoolId) {
    const result = await query(
      'SELECT id, plate, model, year, school_id, created_at FROM vehicles WHERE id = $1 AND school_id = $2',
      [id, schoolId]
    );

    if (result.rows.length === 0) {
      throw new NotFoundError('Vehicle not found');
    }

    return result.rows[0];
  }

  static async list({ limit = 50, offset = 0, schoolId } = {}) {
    const [data, count] = await Promise.all([
      query(
        'SELECT id, plate, model, year, school_id, created_at FROM vehicles WHERE school_id = $1 ORDER BY plate LIMIT $2 OFFSET $3',
        [schoolId, limit, offset]
      ),
      query('SELECT COUNT(*) FROM vehicles WHERE school_id = $1', [schoolId]),
    ]);

    return {
      data: data.rows,
      meta: { total: parseInt(count.rows[0].count, 10), limit, offset },
    };
  }

  static async update(id, { plate, model, year }, schoolId) {
    await Vehicle.findById(id, schoolId);

    if (plate) {
      const dup = await query(
        'SELECT id FROM vehicles WHERE LOWER(plate) = LOWER($1) AND school_id = $2 AND id != $3',
        [plate, schoolId, id]
      );
      if (dup.rows.length > 0) {
        throw new ConflictError('Plate already registered');
      }
    }

    const result = await query(
      `UPDATE vehicles SET
         plate = COALESCE($1, plate),
         model = COALESCE($2, model),
         year  = COALESCE($3, year)
       WHERE id = $4 AND school_id = $5
       RETURNING id, plate, model, year, school_id, created_at`,
      [plate ? plate.toUpperCase() : null, model ?? null, year ?? null, id, schoolId]
    );

    return result.rows[0];
  }

  static async delete(id, schoolId) {
    const result = await query('DELETE FROM vehicles WHERE id = $1 AND school_id = $2', [id, schoolId]);

    if (result.rowCount === 0) {
      throw new NotFoundError('Vehicle not found');
    }
  }
}
```

- [ ] **Step 2: Update the vehicles route**

Replace the contents of `src/routes/vehicles.js`:

```js
import express from 'express';
import { Vehicle } from '../models/Vehicle.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireRole } from '../middleware/roleCheck.js';
import { USER_ROLES } from '../constants.js';
import { paginate, paginatedResponse } from '../utils/paginate.js';

const router = express.Router();

router.get('/', authMiddleware, requireRole(USER_ROLES.ADMIN, USER_ROLES.INSTRUCTOR), async (req, res) => {
  const { page, limit, offset } = paginate(req);
  const { data, meta } = await Vehicle.list({ limit, offset, schoolId: req.user.schoolId });
  res.json(paginatedResponse(data, meta.total, { page, limit }));
});

router.post('/', authMiddleware, requireRole(USER_ROLES.ADMIN), async (req, res) => {
  const { plate, model, year } = req.body;
  const vehicle = await Vehicle.create(plate, model, Number(year), req.user.schoolId);
  res.status(201).json(vehicle);
});

router.put('/:id', authMiddleware, requireRole(USER_ROLES.ADMIN), async (req, res) => {
  const { plate, model, year } = req.body;
  const vehicle = await Vehicle.update(req.params.id, {
    plate,
    model,
    year: year ? Number(year) : undefined,
  }, req.user.schoolId);
  res.json(vehicle);
});

router.delete('/:id', authMiddleware, requireRole(USER_ROLES.ADMIN), async (req, res) => {
  await Vehicle.delete(req.params.id, req.user.schoolId);
  res.json({ message: 'Vehicle deleted' });
});

export default router;
```

- [ ] **Step 3: Run existing vehicle tests**

Run: `npm test -- tests/vehicles.test.js`
Expected: PASS — `tests/helpers.js`'s `createVehicle` already supplies `DEFAULT_SCHOOL_ID` from Task 3, and every existing test in this file goes through `tokenFor`/routes, so no per-test changes are needed yet.

- [ ] **Step 4: Add a cross-tenant isolation test**

Add to the end of `tests/vehicles.test.js`:

```js
test('tenant isolation - admin cannot see, update, or delete another school\'s vehicle', async () => {
  const { createSchool, createAdmin: createOtherAdmin, createVehicle: createOtherVehicle, tokenFor: tokenForOther } = await import('./helpers.js');
  const otherSchool = await createSchool();
  const otherVehicle = await createOtherVehicle({ plate: 'OTH0001', schoolId: otherSchool.id });

  const listRes = await request(app)
    .get('/api/vehicles')
    .set('Authorization', `Bearer ${adminToken}`);
  expect(listRes.body.data.find((v) => v.id === otherVehicle.id)).toBeUndefined();

  const updateRes = await request(app)
    .put(`/api/vehicles/${otherVehicle.id}`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ model: 'Hacked' });
  expect(updateRes.status).toBe(404);

  const deleteRes = await request(app)
    .delete(`/api/vehicles/${otherVehicle.id}`)
    .set('Authorization', `Bearer ${adminToken}`);
  expect(deleteRes.status).toBe(404);
});

test('tenant isolation - same plate is allowed across two different schools', async () => {
  const { createSchool } = await import('./helpers.js');
  const otherSchool = await createSchool();

  await request(app)
    .post('/api/vehicles')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ plate: 'SHARED01', model: 'Gol', year: 2022 });

  const { createAdmin: createOtherAdmin, tokenFor: tokenForOther } = await import('./helpers.js');
  const otherAdmin = await createOtherAdmin({ email: 'other-admin@test.com', schoolId: otherSchool.id });
  const otherAdminToken = tokenForOther(otherAdmin);

  const res = await request(app)
    .post('/api/vehicles')
    .set('Authorization', `Bearer ${otherAdminToken}`)
    .send({ plate: 'SHARED01', model: 'Uno', year: 2020 });
  expect(res.status).toBe(201);
});
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npm test -- tests/vehicles.test.js`
Expected: PASS (all tests including the two new isolation tests)

- [ ] **Step 6: Commit**

```bash
git add src/models/Vehicle.js src/routes/vehicles.js tests/vehicles.test.js
git commit -m "feat: scope Vehicle model and routes by school_id"
```

---

### Task 5: InstructorVehicle and InstructorAvailability tenant scoping

**Files:**
- Modify: `src/models/InstructorVehicle.js`
- Modify: `src/models/InstructorAvailability.js`
- Modify: `src/routes/instructors.js`
- Modify: `tests/instructor-vehicles.test.js`
- Modify: `tests/instructor-availability.test.js`

**Interfaces:**
- Consumes: `User.findById(id, schoolId)` and `Vehicle.findById(id, schoolId)` (Tasks 3-4), used here as the ownership guard so a cross-tenant `instructor_id`/`vehicle_id` cannot be linked.
- Produces: `InstructorVehicle.link(instructorId, vehicleId, schoolId)`, `.unlink(instructorId, vehicleId, schoolId)`, `.listByInstructor(instructorId, schoolId)`, `.isAuthorized(instructorId, vehicleId, schoolId)`; `InstructorAvailability.create(instructorId, vehicleId, dayOfWeek, startTime, endTime, schoolId)`, `.listByInstructor(instructorId, schoolId)`, `.delete(id, instructorId, schoolId)` — all `schoolId` required.

- [ ] **Step 1: Update InstructorVehicle with an ownership guard**

Replace the contents of `src/models/InstructorVehicle.js`:

```js
import { query } from '../db/pool.js';
import { ConflictError, NotFoundError } from '../utils/errors.js';
import { User } from './User.js';
import { Vehicle } from './Vehicle.js';

export class InstructorVehicle {
  static async link(instructorId, vehicleId, schoolId) {
    await User.findById(instructorId, schoolId);
    await Vehicle.findById(vehicleId, schoolId);

    const dup = await query(
      'SELECT id FROM instructor_vehicles WHERE instructor_id = $1 AND vehicle_id = $2 AND school_id = $3',
      [instructorId, vehicleId, schoolId]
    );
    if (dup.rows.length > 0) throw new ConflictError('Vehicle already linked to instructor');
    const result = await query(
      `INSERT INTO instructor_vehicles (instructor_id, vehicle_id, school_id)
       VALUES ($1, $2, $3)
       RETURNING id, instructor_id, vehicle_id, school_id, created_at`,
      [instructorId, vehicleId, schoolId]
    );
    return result.rows[0];
  }

  static async unlink(instructorId, vehicleId, schoolId) {
    await query(
      'DELETE FROM instructor_availability WHERE instructor_id = $1 AND vehicle_id = $2 AND school_id = $3',
      [instructorId, vehicleId, schoolId]
    );
    const result = await query(
      'DELETE FROM instructor_vehicles WHERE instructor_id = $1 AND vehicle_id = $2 AND school_id = $3',
      [instructorId, vehicleId, schoolId]
    );
    if (result.rowCount === 0) throw new NotFoundError('Link not found');
  }

  static async listByInstructor(instructorId, schoolId) {
    const result = await query(
      `SELECT iv.id, iv.vehicle_id, iv.created_at, v.plate, v.model, v.year
       FROM instructor_vehicles iv
       JOIN vehicles v ON v.id = iv.vehicle_id
       WHERE iv.instructor_id = $1 AND iv.school_id = $2
       ORDER BY v.plate`,
      [instructorId, schoolId]
    );
    return result.rows;
  }

  static async isAuthorized(instructorId, vehicleId, schoolId) {
    const result = await query(
      'SELECT 1 FROM instructor_vehicles WHERE instructor_id = $1 AND vehicle_id = $2 AND school_id = $3',
      [instructorId, vehicleId, schoolId]
    );
    return result.rows.length > 0;
  }
}
```

- [ ] **Step 2: Update InstructorAvailability**

Replace the contents of `src/models/InstructorAvailability.js`:

```js
import { query } from '../db/pool.js';
import { BadRequestError, NotFoundError } from '../utils/errors.js';
import { InstructorVehicle } from './InstructorVehicle.js';

export class InstructorAvailability {
  static async create(instructorId, vehicleId, dayOfWeek, startTime, endTime, schoolId) {
    if (dayOfWeek < 0 || dayOfWeek > 6) throw new BadRequestError('day_of_week must be 0–6');
    if (startTime >= endTime) throw new BadRequestError('start_time must be before end_time');
    const authorized = await InstructorVehicle.isAuthorized(instructorId, vehicleId, schoolId);
    if (!authorized) throw new BadRequestError('Instructor is not authorized for this vehicle');
    const result = await query(
      `INSERT INTO instructor_availability (instructor_id, vehicle_id, day_of_week, start_time, end_time, school_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, instructor_id, vehicle_id, day_of_week, start_time, end_time, school_id, created_at`,
      [instructorId, vehicleId, dayOfWeek, startTime, endTime, schoolId]
    );
    return result.rows[0];
  }

  static async listByInstructor(instructorId, schoolId) {
    const result = await query(
      `SELECT ia.id, ia.vehicle_id, ia.day_of_week, ia.start_time, ia.end_time, ia.created_at,
              v.plate, v.model
       FROM instructor_availability ia
       JOIN vehicles v ON v.id = ia.vehicle_id
       WHERE ia.instructor_id = $1 AND ia.school_id = $2
       ORDER BY ia.day_of_week, ia.start_time`,
      [instructorId, schoolId]
    );
    return result.rows;
  }

  static async delete(id, instructorId, schoolId) {
    const result = await query(
      'DELETE FROM instructor_availability WHERE id = $1 AND instructor_id = $2 AND school_id = $3',
      [id, instructorId, schoolId]
    );
    if (result.rowCount === 0) throw new NotFoundError('Availability window not found');
  }
}
```

- [ ] **Step 3: Update the instructors route**

Replace the contents of `src/routes/instructors.js`:

```js
import express from 'express';
import { InstructorVehicle } from '../models/InstructorVehicle.js';
import { InstructorAvailability } from '../models/InstructorAvailability.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireRole } from '../middleware/roleCheck.js';
import { USER_ROLES } from '../constants.js';

const router = express.Router({ mergeParams: true });
const { ADMIN, INSTRUCTOR } = USER_ROLES;

router.get('/:id/vehicles', authMiddleware, requireRole(ADMIN, INSTRUCTOR), async (req, res) => {
  const { id } = req.params;
  if (req.user.role === INSTRUCTOR && req.user.userId !== id) {
    return res.status(403).json({ error: 'Forbidden', statusCode: 403 });
  }
  const vehicles = await InstructorVehicle.listByInstructor(id, req.user.schoolId);
  res.json(vehicles);
});

router.post('/:id/vehicles', authMiddleware, requireRole(ADMIN), async (req, res) => {
  const link = await InstructorVehicle.link(req.params.id, req.body.vehicle_id, req.user.schoolId);
  res.status(201).json(link);
});

router.delete('/:id/vehicles/:vid', authMiddleware, requireRole(ADMIN), async (req, res) => {
  await InstructorVehicle.unlink(req.params.id, req.params.vid, req.user.schoolId);
  res.json({ message: 'Vehicle unlinked' });
});

router.get('/:id/availability', authMiddleware, requireRole(ADMIN, INSTRUCTOR), async (req, res) => {
  const { id } = req.params;
  if (req.user.role === INSTRUCTOR && req.user.userId !== id) {
    return res.status(403).json({ error: 'Forbidden', statusCode: 403 });
  }
  const windows = await InstructorAvailability.listByInstructor(id, req.user.schoolId);
  res.json(windows);
});

router.post('/:id/availability', authMiddleware, requireRole(ADMIN), async (req, res) => {
  const { vehicle_id, day_of_week, start_time, end_time } = req.body;
  const window = await InstructorAvailability.create(
    req.params.id, vehicle_id, Number(day_of_week), start_time, end_time, req.user.schoolId
  );
  res.status(201).json(window);
});

router.delete('/:id/availability/:aid', authMiddleware, requireRole(ADMIN), async (req, res) => {
  await InstructorAvailability.delete(req.params.aid, req.params.id, req.user.schoolId);
  res.json({ message: 'Availability window removed' });
});

export default router;
```

- [ ] **Step 4: Run the instructor test files**

Run: `npm test -- tests/instructor-vehicles.test.js tests/instructor-availability.test.js`
Expected: PASS — `tests/helpers.js`'s `linkVehicle`/`addAvailability` already default to `DEFAULT_SCHOOL_ID` from Task 3, so no per-test edits are required.

- [ ] **Step 5: Add a cross-tenant isolation test**

Add to the end of `tests/instructor-vehicles.test.js`:

```js
test('tenant isolation - admin cannot link an instructor from another school', async () => {
  const { createSchool, createInstructor: createOtherInstructor } = await import('./helpers.js');
  const otherSchool = await createSchool();
  const otherInstructor = await createOtherInstructor({ email: 'other-instructor@test.com', schoolId: otherSchool.id });

  const res = await request(app)
    .post(`/api/instructors/${otherInstructor.id}/vehicles`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ vehicle_id: vehicle.id });
  expect(res.status).toBe(404);
});
```

- [ ] **Step 6: Run test to verify it passes**

Run: `npm test -- tests/instructor-vehicles.test.js tests/instructor-availability.test.js`
Expected: PASS (all tests including the new isolation test)

- [ ] **Step 7: Commit**

```bash
git add src/models/InstructorVehicle.js src/models/InstructorAvailability.js src/routes/instructors.js tests/instructor-vehicles.test.js tests/instructor-availability.test.js
git commit -m "feat: scope InstructorVehicle and InstructorAvailability by school_id"
```

---

### Task 6: LessonSlot tenant scoping

**Files:**
- Modify: `src/models/LessonSlot.js`
- Modify: `src/routes/lessonSlots.js`
- Modify: `tests/lesson-slots.test.js`

**Interfaces:**
- Consumes: `InstructorVehicle.isAuthorized(instructorId, vehicleId, schoolId)` (Task 5) as the cross-tenant guard for instructor/vehicle pairs; the `users` table's own `school_id` filter as the guard for `studentId`.
- Produces: every `LessonSlot` method takes `schoolId` as a required parameter (appended after existing positional args, before any trailing options object): `getRemainingBalance(studentId, schoolId)`, `createSingle(studentId, instructorId, vehicleId, scheduledDate, startTime, schoolId, {checkBalance}={})`, `createBatch(studentId, instructorId, vehicleId, daysOfWeek, startTime, startDate, quantity, schoolId)`, `findById(id, schoolId)`, `list({..., schoolId})`, `reschedule(id, {...}, schoolId)`, `checkin(id, instructorId, plateAtCheckin, schoolId)`, `noShow(id, instructorId, schoolId)`, `declareAbsence(id, studentId, schoolId)`, `cancel(id, cancelledBy, reason, schoolId)`.

- [ ] **Step 1: Update the LessonSlot model**

Replace the contents of `src/models/LessonSlot.js`:

```js
import { query } from '../db/pool.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../utils/errors.js';
import { InstructorVehicle } from './InstructorVehicle.js';

export class LessonSlot {
  static async getRemainingBalance(studentId, schoolId) {
    const result = await query(
      `SELECT u.purchased_lessons,
         COALESCE((
           SELECT COUNT(*) FROM lesson_slots
           WHERE student_id = $1 AND school_id = $2
             AND status IN ('scheduled','completed','no_show','absent_charged')
         ), 0)::INT AS used
       FROM users u WHERE u.id = $1 AND u.school_id = $2`,
      [studentId, schoolId]
    );
    if (result.rows.length === 0) throw new NotFoundError('Student not found');
    const { purchased_lessons, used } = result.rows[0];
    return purchased_lessons - used;
  }

  static async _checkConflict(instructorId, vehicleId, scheduledDate, startTime, schoolId) {
    const result = await query(
      `SELECT id FROM lesson_slots
       WHERE instructor_id = $1 AND vehicle_id = $2 AND school_id = $3
         AND scheduled_date = $4 AND start_time = $5
         AND status IN ('scheduled', 'completed')`,
      [instructorId, vehicleId, schoolId, scheduledDate, startTime]
    );
    return result.rows.length > 0;
  }

  static async createSingle(studentId, instructorId, vehicleId, scheduledDate, startTime, schoolId, { checkBalance = true } = {}) {
    const authorized = await InstructorVehicle.isAuthorized(instructorId, vehicleId, schoolId);
    if (!authorized) throw new BadRequestError('Instructor is not authorized for this vehicle');

    if (checkBalance) {
      const balance = await LessonSlot.getRemainingBalance(studentId, schoolId);
      if (balance <= 0) throw new BadRequestError('No remaining lesson balance');
    }

    const conflict = await LessonSlot._checkConflict(instructorId, vehicleId, scheduledDate, startTime, schoolId);
    if (conflict) throw new BadRequestError('Time slot already occupied');

    const result = await query(
      `INSERT INTO lesson_slots (student_id, instructor_id, vehicle_id, scheduled_date, start_time, school_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *, scheduled_date::TEXT AS scheduled_date`,
      [studentId, instructorId, vehicleId, scheduledDate, startTime, schoolId]
    );
    return result.rows[0];
  }

  static async createBatch(studentId, instructorId, vehicleId, daysOfWeek, startTime, startDate, quantity, schoolId) {
    const authorized = await InstructorVehicle.isAuthorized(instructorId, vehicleId, schoolId);
    if (!authorized) throw new BadRequestError('Instructor is not authorized for this vehicle');

    const balance = await LessonSlot.getRemainingBalance(studentId, schoolId);
    if (quantity > balance) {
      throw new BadRequestError(`Quantity (${quantity}) exceeds remaining balance (${balance})`);
    }

    const dates = [];
    const d = new Date(`${startDate}T12:00:00`);
    const limit = new Date(d);
    limit.setFullYear(limit.getFullYear() + 2);

    while (dates.length < quantity) {
      if (d > limit) throw new BadRequestError('Could not find enough available slots within 2 years');
      if (daysOfWeek.includes(d.getDay())) {
        const dateStr = d.toISOString().slice(0, 10);
        const conflict = await LessonSlot._checkConflict(instructorId, vehicleId, dateStr, startTime, schoolId);
        if (conflict) throw new BadRequestError(`Slot conflict on ${dateStr} at ${startTime}`);
        dates.push(dateStr);
      }
      d.setDate(d.getDate() + 1);
    }

    const created = [];
    for (const dateStr of dates) {
      const result = await query(
        `INSERT INTO lesson_slots (student_id, instructor_id, vehicle_id, scheduled_date, start_time, school_id)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *, scheduled_date::TEXT AS scheduled_date`,
        [studentId, instructorId, vehicleId, dateStr, startTime, schoolId]
      );
      created.push(result.rows[0]);
    }
    return created;
  }

  static async findById(id, schoolId) {
    const result = await query(
      `SELECT ls.*, ls.scheduled_date::TEXT AS scheduled_date,
              s.name AS student_name, i.name AS instructor_name,
              v.plate, v.model
       FROM lesson_slots ls
       JOIN users s    ON s.id = ls.student_id
       JOIN users i    ON i.id = ls.instructor_id
       JOIN vehicles v ON v.id = ls.vehicle_id
       WHERE ls.id = $1 AND ls.school_id = $2`,
      [id, schoolId]
    );
    if (result.rows.length === 0) throw new NotFoundError('Lesson slot not found');
    return result.rows[0];
  }

  static async list({ studentId, instructorId, date, status, limit = 50, offset = 0, schoolId } = {}) {
    const conds = ['ls.school_id = $1'];
    const params = [schoolId];
    let i = 2;
    if (studentId)    { conds.push(`ls.student_id = $${i++}`);    params.push(studentId); }
    if (instructorId) { conds.push(`ls.instructor_id = $${i++}`); params.push(instructorId); }
    if (date)         { conds.push(`ls.scheduled_date = $${i++}`); params.push(date); }
    if (status)       { conds.push(`ls.status = $${i++}`);        params.push(status); }
    const where = `WHERE ${conds.join(' AND ')}`;

    const [data, count] = await Promise.all([
      query(
        `SELECT ls.id, ls.student_id, ls.instructor_id, ls.vehicle_id,
                ls.scheduled_date::TEXT AS scheduled_date, ls.start_time, ls.status,
                ls.plate_at_checkin, ls.validated_by, ls.validated_at,
                ls.absence_declared_at, ls.cancellation_reason,
                ls.cancelled_by, ls.cancelled_at, ls.created_at,
                s.name AS student_name, i.name AS instructor_name,
                v.plate, v.model
         FROM lesson_slots ls
         JOIN users s    ON s.id = ls.student_id
         JOIN users i    ON i.id = ls.instructor_id
         JOIN vehicles v ON v.id = ls.vehicle_id
         ${where}
         ORDER BY ls.scheduled_date, ls.start_time
         LIMIT $${i++} OFFSET $${i}`,
        [...params, limit, offset]
      ),
      query(`SELECT COUNT(*) FROM lesson_slots ls ${where}`, params),
    ]);
    return { data: data.rows, meta: { total: parseInt(count.rows[0].count, 10), limit, offset } };
  }

  static async reschedule(id, { instructorId, vehicleId, scheduledDate, startTime }, schoolId) {
    const slot = await LessonSlot.findById(id, schoolId);
    if (!['scheduled', 'absent_valid'].includes(slot.status)) {
      throw new BadRequestError('Only scheduled or absent_valid lessons can be rescheduled');
    }
    const authorized = await InstructorVehicle.isAuthorized(instructorId, vehicleId, schoolId);
    if (!authorized) throw new BadRequestError('Instructor is not authorized for this vehicle');
    const conflict = await LessonSlot._checkConflict(instructorId, vehicleId, scheduledDate, startTime, schoolId);
    if (conflict) throw new BadRequestError('Target slot is already occupied');

    const result = await query(
      `UPDATE lesson_slots
       SET instructor_id = $1, vehicle_id = $2, scheduled_date = $3,
           start_time = $4, status = 'scheduled'
       WHERE id = $5 AND school_id = $6 RETURNING *, scheduled_date::TEXT AS scheduled_date`,
      [instructorId, vehicleId, scheduledDate, startTime, id, schoolId]
    );
    return result.rows[0];
  }

  static async checkin(id, instructorId, plateAtCheckin, schoolId) {
    const slot = await LessonSlot.findById(id, schoolId);
    if (slot.status !== 'scheduled') throw new BadRequestError('Only scheduled lessons can be checked in');
    if (slot.instructor_id !== instructorId) throw new ForbiddenError('Not your lesson');
    if (!plateAtCheckin) throw new BadRequestError('plate_at_checkin is required');

    const result = await query(
      `UPDATE lesson_slots
       SET status = 'completed', plate_at_checkin = $1, validated_by = $2, validated_at = NOW()
       WHERE id = $3 AND school_id = $4 RETURNING *, scheduled_date::TEXT AS scheduled_date`,
      [plateAtCheckin, instructorId, id, schoolId]
    );
    return result.rows[0];
  }

  static async noShow(id, instructorId, schoolId) {
    const slot = await LessonSlot.findById(id, schoolId);
    if (slot.status !== 'scheduled') throw new BadRequestError('Only scheduled lessons can be marked no-show');
    if (slot.instructor_id !== instructorId) throw new ForbiddenError('Not your lesson');
    if (slot.absence_declared_at) throw new BadRequestError('Student already declared absence');

    const result = await query(
      `UPDATE lesson_slots SET status = 'no_show' WHERE id = $1 AND school_id = $2 RETURNING *, scheduled_date::TEXT AS scheduled_date`,
      [id, schoolId]
    );
    return result.rows[0];
  }

  static async declareAbsence(id, studentId, schoolId) {
    const slot = await LessonSlot.findById(id, schoolId);
    if (slot.status !== 'scheduled') throw new BadRequestError('Only scheduled lessons can have absence declared');
    if (slot.student_id !== studentId) throw new ForbiddenError('Not your lesson');

    const now = Date.now();
    const slotDateTime = new Date(`${slot.scheduled_date}T${slot.start_time.slice(0, 5)}`).getTime();
    const diffMinutes = (slotDateTime - now) / 60000;
    const newStatus = diffMinutes >= 60 ? 'absent_valid' : 'absent_charged';

    const result = await query(
      `UPDATE lesson_slots SET status = $1, absence_declared_at = NOW()
       WHERE id = $2 AND school_id = $3 RETURNING *, scheduled_date::TEXT AS scheduled_date`,
      [newStatus, id, schoolId]
    );
    return result.rows[0];
  }

  static async cancel(id, cancelledBy, reason, schoolId) {
    const slot = await LessonSlot.findById(id, schoolId);
    if (!['scheduled', 'absent_valid'].includes(slot.status)) {
      throw new BadRequestError('Only scheduled or absent_valid lessons can be cancelled');
    }
    const result = await query(
      `UPDATE lesson_slots
       SET status = 'cancelled', cancellation_reason = $1, cancelled_by = $2, cancelled_at = NOW()
       WHERE id = $3 AND school_id = $4 RETURNING *, scheduled_date::TEXT AS scheduled_date`,
      [reason || null, cancelledBy, id, schoolId]
    );
    return result.rows[0];
  }
}
```

- [ ] **Step 2: Update the lesson-slots route**

Replace the contents of `src/routes/lessonSlots.js`:

```js
import express from 'express';
import { LessonSlot } from '../models/LessonSlot.js';
import { Notification } from '../models/Notification.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireRole } from '../middleware/roleCheck.js';
import { USER_ROLES } from '../constants.js';

const router = express.Router();
const { ADMIN, INSTRUCTOR, STUDENT } = USER_ROLES;

router.post('/batch', authMiddleware, requireRole(ADMIN), async (req, res) => {
  const { student_id, instructor_id, vehicle_id, days_of_week, start_time, start_date, quantity } = req.body;
  const slots = await LessonSlot.createBatch(
    student_id, instructor_id, vehicle_id,
    days_of_week, start_time, start_date, Number(quantity), req.user.schoolId
  );
  res.status(201).json(slots);
});

router.post('/', authMiddleware, requireRole(ADMIN, STUDENT), async (req, res) => {
  const { student_id, instructor_id, vehicle_id, scheduled_date, start_time } = req.body;
  const effectiveStudentId = req.user.role === STUDENT ? req.user.userId : student_id;
  const slot = await LessonSlot.createSingle(
    effectiveStudentId, instructor_id, vehicle_id, scheduled_date, start_time, req.user.schoolId
  );
  res.status(201).json(slot);
});

router.get('/', authMiddleware, async (req, res) => {
  const filters = { schoolId: req.user.schoolId };
  const { date, status, limit = 50, page = 1 } = req.query;
  const offset = (page - 1) * limit;
  if (req.user.role === INSTRUCTOR) filters.instructorId = req.user.userId;
  if (req.user.role === STUDENT)     filters.studentId    = req.user.userId;
  if (date)   filters.date   = date;
  if (status) filters.status = status;
  const result = await LessonSlot.list({ ...filters, limit: Number(limit), offset: Number(offset) });
  res.json(result);
});

router.get('/:id', authMiddleware, async (req, res) => {
  const slot = await LessonSlot.findById(req.params.id, req.user.schoolId);
  if (req.user.role === INSTRUCTOR && slot.instructor_id !== req.user.userId) {
    return res.status(403).json({ error: 'Forbidden', statusCode: 403 });
  }
  if (req.user.role === STUDENT && slot.student_id !== req.user.userId) {
    return res.status(403).json({ error: 'Forbidden', statusCode: 403 });
  }
  res.json(slot);
});

router.put('/:id/reschedule', authMiddleware, requireRole(ADMIN, STUDENT), async (req, res) => {
  const { instructor_id, vehicle_id, scheduled_date, start_time } = req.body;
  const slot = await LessonSlot.reschedule(req.params.id, {
    instructorId: instructor_id, vehicleId: vehicle_id,
    scheduledDate: scheduled_date, startTime: start_time
  }, req.user.schoolId);
  if (req.user.role === ADMIN) {
    await Notification.create(
      slot.student_id, 'class_rescheduled',
      'Aula remarcada',
      `Sua aula foi remarcada para ${scheduled_date} às ${start_time}.`,
      slot.id, req.user.schoolId
    );
  }
  res.json(slot);
});

router.put('/:id/checkin', authMiddleware, requireRole(ADMIN, INSTRUCTOR), async (req, res) => {
  const instructorId = req.user.role === INSTRUCTOR ? req.user.userId : req.body.instructor_id;
  const slot = await LessonSlot.checkin(req.params.id, instructorId, req.body.plate_at_checkin, req.user.schoolId);
  res.json(slot);
});

router.put('/:id/no-show', authMiddleware, requireRole(ADMIN, INSTRUCTOR), async (req, res) => {
  const instructorId = req.user.role === INSTRUCTOR ? req.user.userId : req.body.instructor_id;
  const slot = await LessonSlot.noShow(req.params.id, instructorId, req.user.schoolId);
  res.json(slot);
});

router.post('/:id/absence', authMiddleware, requireRole(STUDENT), async (req, res) => {
  const slot = await LessonSlot.declareAbsence(req.params.id, req.user.userId, req.user.schoolId);
  res.json(slot);
});

router.delete('/:id', authMiddleware, requireRole(ADMIN), async (req, res) => {
  const slot = await LessonSlot.cancel(req.params.id, req.user.userId, req.body?.reason, req.user.schoolId);
  await Notification.create(
    slot.student_id, 'class_cancelled',
    'Aula cancelada',
    `Sua aula do dia ${slot.scheduled_date} às ${slot.start_time} foi cancelada.`,
    slot.id, req.user.schoolId
  );
  res.json(slot);
});

export default router;
```

- [ ] **Step 3: Update every direct `LessonSlot.*` call in the test file**

`tests/lesson-slots.test.js` calls the model directly (not just through HTTP), so every call site needs `DEFAULT_SCHOOL_ID` appended. Replace the contents of `tests/lesson-slots.test.js`:

```js
import request from 'supertest';
import {
  createTestApp, createAdmin, createInstructor, createStudent,
  createVehicle, linkVehicle, addAvailability, tokenFor
} from './helpers.js';
import { LessonSlot } from '../src/models/LessonSlot.js';
import { query } from '../src/db/pool.js';
import { DEFAULT_SCHOOL_ID } from '../src/constants.js';
import lessonSlotsRouter from '../src/routes/lessonSlots.js';

const app2 = createTestApp(['/api/lesson-slots', lessonSlotsRouter]);

let admin, instructor, student, vehicle;
const NEXT_MONDAY = (() => {
  const d = new Date();
  d.setDate(d.getDate() + ((1 + 7 - d.getDay()) % 7 || 7));
  return d.toISOString().slice(0, 10);
})();

beforeEach(async () => {
  admin      = await createAdmin();
  instructor = await createInstructor();
  student    = await createStudent({ purchasedLessons: 5 });
  await query('UPDATE users SET purchased_lessons = 5 WHERE id = $1', [student.id]);
  vehicle    = await createVehicle();
  await linkVehicle(instructor.id, vehicle.id);
  await addAvailability(instructor.id, vehicle.id);
});

// --- createSingle ---
test('createSingle - creates a lesson slot', async () => {
  const slot = await LessonSlot.createSingle(
    student.id, instructor.id, vehicle.id, NEXT_MONDAY, '08:00', DEFAULT_SCHOOL_ID
  );
  expect(slot.status).toBe('scheduled');
  expect(slot.student_id).toBe(student.id);
});

test('createSingle - rejects if instructor not authorized for vehicle', async () => {
  const other = await createVehicle({ plate: 'OTH1111', model: 'Celta', year: 2018 });
  await expect(
    LessonSlot.createSingle(student.id, instructor.id, other.id, NEXT_MONDAY, '08:00', DEFAULT_SCHOOL_ID)
  ).rejects.toMatchObject({ statusCode: 400 });
});

test('createSingle - rejects if no balance', async () => {
  const broke = await createStudent({ email: 'broke@test.com', purchasedLessons: 0 });
  await query('UPDATE users SET purchased_lessons = 0 WHERE id = $1', [broke.id]);
  await expect(
    LessonSlot.createSingle(broke.id, instructor.id, vehicle.id, NEXT_MONDAY, '08:00', DEFAULT_SCHOOL_ID)
  ).rejects.toMatchObject({ statusCode: 400 });
});

test('createSingle - rejects slot conflict', async () => {
  await LessonSlot.createSingle(student.id, instructor.id, vehicle.id, NEXT_MONDAY, '08:00', DEFAULT_SCHOOL_ID);
  const s2 = await createStudent({ email: 's2@test.com', purchasedLessons: 5 });
  await query('UPDATE users SET purchased_lessons = 5 WHERE id = $1', [s2.id]);
  await expect(
    LessonSlot.createSingle(s2.id, instructor.id, vehicle.id, NEXT_MONDAY, '08:00', DEFAULT_SCHOOL_ID)
  ).rejects.toMatchObject({ statusCode: 400 });
});

// --- createBatch ---
test('createBatch - creates N slots on selected days', async () => {
  await addAvailability(instructor.id, vehicle.id, { dayOfWeek: 3, startTime: '08:00', endTime: '20:00' });
  const slots = await LessonSlot.createBatch(
    student.id, instructor.id, vehicle.id,
    [1, 3], '08:00', NEXT_MONDAY, 4, DEFAULT_SCHOOL_ID
  );
  expect(slots.length).toBe(4);
  const days = slots.map(s => new Date(`${s.scheduled_date}T12:00:00Z`).getDay());
  expect(days.filter(d => d === 1).length).toBe(2);
  expect(days.filter(d => d === 3).length).toBe(2);
});

test('createBatch - rejects if quantity > balance', async () => {
  await expect(
    LessonSlot.createBatch(student.id, instructor.id, vehicle.id, [1], '08:00', NEXT_MONDAY, 10, DEFAULT_SCHOOL_ID)
  ).rejects.toMatchObject({ statusCode: 400 });
});

// --- balance calculation ---
test('balance decreases with scheduled/completed/no_show/absent_charged but not cancelled/absent_valid', async () => {
  const s = await createStudent({ email: 'bal@test.com', purchasedLessons: 3 });
  await query('UPDATE users SET purchased_lessons = 3 WHERE id = $1', [s.id]);
  const slot = await LessonSlot.createSingle(s.id, instructor.id, vehicle.id, NEXT_MONDAY, '08:00', DEFAULT_SCHOOL_ID);
  let balance = await LessonSlot.getRemainingBalance(s.id, DEFAULT_SCHOOL_ID);
  expect(balance).toBe(2);

  await LessonSlot.cancel(slot.id, admin.id, 'test', DEFAULT_SCHOOL_ID);
  balance = await LessonSlot.getRemainingBalance(s.id, DEFAULT_SCHOOL_ID);
  expect(balance).toBe(3);
});

// --- reschedule ---
test('reschedule - moves slot to new date/time', async () => {
  const slot = await LessonSlot.createSingle(
    student.id, instructor.id, vehicle.id, NEXT_MONDAY, '08:00', DEFAULT_SCHOOL_ID
  );
  const nextTuesday = (() => {
    const d = new Date();
    d.setDate(d.getDate() + ((2 + 7 - d.getDay()) % 7 || 7));
    return d.toISOString().slice(0, 10);
  })();
  await addAvailability(instructor.id, vehicle.id, { dayOfWeek: 2, startTime: '08:00', endTime: '20:00' });
  const updated = await LessonSlot.reschedule(slot.id, {
    instructorId: instructor.id, vehicleId: vehicle.id,
    scheduledDate: nextTuesday, startTime: '08:00'
  }, DEFAULT_SCHOOL_ID);
  expect(updated.scheduled_date.toISOString?.().slice(0, 10) ?? updated.scheduled_date).toBe(nextTuesday);
  expect(updated.status).toBe('scheduled');
});

// --- checkin ---
test('checkin - marks completed with plate', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const slot = await LessonSlot.createSingle(
    student.id, instructor.id, vehicle.id, today, '00:00', DEFAULT_SCHOOL_ID, { checkBalance: false }
  );
  const updated = await LessonSlot.checkin(slot.id, instructor.id, 'ABC1234', DEFAULT_SCHOOL_ID);
  expect(updated.status).toBe('completed');
  expect(updated.plate_at_checkin).toBe('ABC1234');
});

// --- no-show ---
test('noShow - marks no_show', async () => {
  const slot = await LessonSlot.createSingle(
    student.id, instructor.id, vehicle.id, NEXT_MONDAY, '09:00', DEFAULT_SCHOOL_ID, { checkBalance: false }
  );
  const updated = await LessonSlot.noShow(slot.id, instructor.id, DEFAULT_SCHOOL_ID);
  expect(updated.status).toBe('no_show');
});

test('noShow - rejects if absence already declared', async () => {
  const slot = await LessonSlot.createSingle(
    student.id, instructor.id, vehicle.id, NEXT_MONDAY, '09:00', DEFAULT_SCHOOL_ID, { checkBalance: false }
  );
  await LessonSlot.declareAbsence(slot.id, student.id, DEFAULT_SCHOOL_ID);
  await expect(LessonSlot.noShow(slot.id, instructor.id, DEFAULT_SCHOOL_ID)).rejects.toMatchObject({ statusCode: 400 });
});

// --- absence ---
test('declareAbsence - absent_valid when >= 1h before', async () => {
  const future = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const pad = n => String(n).padStart(2, '0');
  const dateStr = `${future.getFullYear()}-${pad(future.getMonth() + 1)}-${pad(future.getDate())}`;
  const timeStr = `${pad(future.getHours())}:${pad(future.getMinutes())}`;
  const slot = await LessonSlot.createSingle(
    student.id, instructor.id, vehicle.id, dateStr, timeStr, DEFAULT_SCHOOL_ID, { checkBalance: false }
  );
  const updated = await LessonSlot.declareAbsence(slot.id, student.id, DEFAULT_SCHOOL_ID);
  expect(updated.status).toBe('absent_valid');
});

test('declareAbsence - absent_charged when < 1h before', async () => {
  const soon = new Date(Date.now() + 30 * 60 * 1000);
  const pad = n => String(n).padStart(2, '0');
  const dateStr = `${soon.getFullYear()}-${pad(soon.getMonth() + 1)}-${pad(soon.getDate())}`;
  const timeStr = `${pad(soon.getHours())}:${pad(soon.getMinutes())}`;
  const slot = await LessonSlot.createSingle(
    student.id, instructor.id, vehicle.id, dateStr, timeStr, DEFAULT_SCHOOL_ID, { checkBalance: false }
  );
  const updated = await LessonSlot.declareAbsence(slot.id, student.id, DEFAULT_SCHOOL_ID);
  expect(updated.status).toBe('absent_charged');
});

test('POST /api/lesson-slots - admin creates single slot', async () => {
  const adminToken = tokenFor(admin);
  const res = await request(app2)
    .post('/api/lesson-slots')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({
      student_id: student.id, instructor_id: instructor.id,
      vehicle_id: vehicle.id, scheduled_date: NEXT_MONDAY, start_time: '08:00'
    });
  expect(res.status).toBe(201);
  expect(res.body.status).toBe('scheduled');
});

test('POST /api/lesson-slots/batch - admin creates batch', async () => {
  const adminToken = tokenFor(admin);
  const res = await request(app2)
    .post('/api/lesson-slots/batch')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({
      student_id: student.id, instructor_id: instructor.id,
      vehicle_id: vehicle.id, days_of_week: [1], start_time: '08:00',
      start_date: NEXT_MONDAY, quantity: 2
    });
  expect(res.status).toBe(201);
  expect(res.body.length).toBe(2);
});

test('GET /api/lesson-slots - instructor sees only own', async () => {
  const instructorToken = tokenFor(instructor);
  await LessonSlot.createSingle(student.id, instructor.id, vehicle.id, NEXT_MONDAY, '08:00', DEFAULT_SCHOOL_ID);
  const res = await request(app2)
    .get('/api/lesson-slots')
    .set('Authorization', `Bearer ${instructorToken}`);
  expect(res.status).toBe(200);
  expect(res.body.data.length).toBe(1);
});

test('GET /api/lesson-slots - student sees only own', async () => {
  const studentToken = tokenFor(student);
  await LessonSlot.createSingle(student.id, instructor.id, vehicle.id, NEXT_MONDAY, '08:00', DEFAULT_SCHOOL_ID, { checkBalance: false });
  const s2 = await createStudent({ email: 's3@test.com' });
  await query('UPDATE users SET purchased_lessons = 5 WHERE id = $1', [s2.id]);
  await LessonSlot.createSingle(s2.id, instructor.id, vehicle.id, NEXT_MONDAY, '08:50', DEFAULT_SCHOOL_ID, { checkBalance: false });
  const res = await request(app2)
    .get('/api/lesson-slots')
    .set('Authorization', `Bearer ${studentToken}`);
  expect(res.body.data.length).toBe(1);
});

test('PUT /api/lesson-slots/:id/checkin - instructor checks in', async () => {
  const instructorToken = tokenFor(instructor);
  const slot = await LessonSlot.createSingle(
    student.id, instructor.id, vehicle.id,
    new Date().toISOString().slice(0, 10), '00:00', DEFAULT_SCHOOL_ID, { checkBalance: false }
  );
  const res = await request(app2)
    .put(`/api/lesson-slots/${slot.id}/checkin`)
    .set('Authorization', `Bearer ${instructorToken}`)
    .send({ plate_at_checkin: 'ABC1234' });
  expect(res.status).toBe(200);
  expect(res.body.status).toBe('completed');
});

test('PUT /api/lesson-slots/:id/no-show - instructor marks no-show', async () => {
  const instructorToken = tokenFor(instructor);
  const slot = await LessonSlot.createSingle(
    student.id, instructor.id, vehicle.id, NEXT_MONDAY, '09:00', DEFAULT_SCHOOL_ID, { checkBalance: false }
  );
  const res = await request(app2)
    .put(`/api/lesson-slots/${slot.id}/no-show`)
    .set('Authorization', `Bearer ${instructorToken}`);
  expect(res.status).toBe(200);
  expect(res.body.status).toBe('no_show');
});

test('POST /api/lesson-slots/:id/absence - student declares absence', async () => {
  const studentToken = tokenFor(student);
  const future = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const year = future.getFullYear();
  const month = String(future.getMonth() + 1).padStart(2, '0');
  const day = String(future.getDate()).padStart(2, '0');
  const dateStr = `${year}-${month}-${day}`;
  const timeStr = `${String(future.getHours()).padStart(2,'0')}:${String(future.getMinutes()).padStart(2,'0')}`;
  const slot = await LessonSlot.createSingle(
    student.id, instructor.id, vehicle.id, dateStr, timeStr, DEFAULT_SCHOOL_ID, { checkBalance: false }
  );
  const res = await request(app2)
    .post(`/api/lesson-slots/${slot.id}/absence`)
    .set('Authorization', `Bearer ${studentToken}`);
  expect(res.status).toBe(200);
  expect(res.body.status).toBe('absent_valid');
});

test('DELETE /api/lesson-slots/:id - admin cancels', async () => {
  const adminToken = tokenFor(admin);
  const slot = await LessonSlot.createSingle(
    student.id, instructor.id, vehicle.id, NEXT_MONDAY, '08:00', DEFAULT_SCHOOL_ID, { checkBalance: false }
  );
  const res = await request(app2)
    .delete(`/api/lesson-slots/${slot.id}`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ reason: 'Holiday' });
  expect(res.status).toBe(200);
  expect(res.body.status).toBe('cancelled');
});

test('tenant isolation - GET /api/lesson-slots never returns another school\'s slot', async () => {
  const { createSchool, createAdmin: createOtherAdmin, createInstructor: createOtherInstructor, createStudent: createOtherStudent, createVehicle: createOtherVehicle, linkVehicle: linkOtherVehicle, addAvailability: addOtherAvailability } = await import('./helpers.js');
  const otherSchool = await createSchool();
  const otherInstructor = await createOtherInstructor({ email: 'other-i@test.com', schoolId: otherSchool.id });
  const otherStudent = await createOtherStudent({ email: 'other-s@test.com', purchasedLessons: 5, schoolId: otherSchool.id });
  const otherVehicle = await createOtherVehicle({ plate: 'OTH2222', schoolId: otherSchool.id });
  await linkOtherVehicle(otherInstructor.id, otherVehicle.id, otherSchool.id);
  await addOtherAvailability(otherInstructor.id, otherVehicle.id, { schoolId: otherSchool.id });
  await LessonSlot.createSingle(otherStudent.id, otherInstructor.id, otherVehicle.id, NEXT_MONDAY, '08:00', otherSchool.id);

  const adminToken = tokenFor(admin);
  const res = await request(app2)
    .get('/api/lesson-slots')
    .set('Authorization', `Bearer ${adminToken}`);
  expect(res.body.data.length).toBe(0);
});
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/lesson-slots.test.js`
Expected: PASS (all tests including the new isolation test)

- [ ] **Step 5: Commit**

```bash
git add src/models/LessonSlot.js src/routes/lessonSlots.js tests/lesson-slots.test.js
git commit -m "feat: scope LessonSlot model and routes by school_id"
```

---

### Task 7: AvailableSlot tenant scoping

**Files:**
- Modify: `src/models/AvailableSlot.js`
- Modify: `src/routes/slots.js`
- Modify: `tests/slots.test.js`

**Interfaces:**
- Produces: `AvailableSlot.list({dateFrom, dateTo, instructorId, schoolId})` — `schoolId` required, filters both the availability-window query and the occupied-slots query.

- [ ] **Step 1: Update the AvailableSlot model**

Replace the contents of `src/models/AvailableSlot.js`:

```js
import { query } from '../db/pool.js';
import { BadRequestError } from '../utils/errors.js';

const SLOT_MINUTES = 50;

export class AvailableSlot {
  static async list({ dateFrom, dateTo, instructorId = null, schoolId }) {
    if (!dateFrom || !dateTo) throw new BadRequestError('date_from and date_to are required');
    if (!schoolId) throw new BadRequestError('schoolId is required');

    const availParams = instructorId ? [schoolId, instructorId] : [schoolId];
    const availSQL = `
      SELECT ia.instructor_id, ia.vehicle_id, ia.day_of_week,
             ia.start_time, ia.end_time,
             u.name AS instructor_name, v.plate, v.model
      FROM instructor_availability ia
      JOIN users u    ON u.id = ia.instructor_id
      JOIN vehicles v ON v.id = ia.vehicle_id
      WHERE ia.school_id = $1
      ${instructorId ? 'AND ia.instructor_id = $2' : ''}
    `;
    const availability = await query(availSQL, availParams);

    const occupiedParams = instructorId
      ? [schoolId, dateFrom, dateTo, instructorId]
      : [schoolId, dateFrom, dateTo];
    const occupiedSQL = `
      SELECT instructor_id, vehicle_id,
             scheduled_date::TEXT AS scheduled_date,
             start_time::TEXT AS start_time
      FROM lesson_slots
      WHERE school_id = $1
        AND scheduled_date BETWEEN $2 AND $3
        AND status IN ('scheduled', 'completed')
        ${instructorId ? 'AND instructor_id = $4' : ''}
    `;
    const occupied = await query(occupiedSQL, occupiedParams);

    const occupiedSet = new Set(
      occupied.rows.map(r =>
        `${r.instructor_id}|${r.vehicle_id}|${r.scheduled_date}|${r.start_time.slice(0, 5)}`
      )
    );

    const slots = [];
    const start = new Date(`${dateFrom}T00:00:00Z`);
    const end   = new Date(`${dateTo}T23:59:59Z`);

    for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const dayOfWeek = d.getUTCDay();
      const year = d.getUTCFullYear();
      const month = String(d.getUTCMonth() + 1).padStart(2, '0');
      const dayNum = String(d.getUTCDate()).padStart(2, '0');
      const dateStr = `${year}-${month}-${dayNum}`;

      for (const w of availability.rows) {
        if (w.day_of_week !== dayOfWeek) continue;
        const [sh, sm] = w.start_time.slice(0, 5).split(':').map(Number);
        const [eh, em] = w.end_time.slice(0, 5).split(':').map(Number);
        const windowEnd = eh * 60 + em;
        let cur = sh * 60 + sm;

        while (cur + SLOT_MINUTES <= windowEnd) {
          const hh  = String(Math.floor(cur / 60)).padStart(2, '0');
          const mm  = String(cur % 60).padStart(2, '0');
          const key = `${w.instructor_id}|${w.vehicle_id}|${dateStr}|${hh}:${mm}`;

          if (!occupiedSet.has(key)) {
            slots.push({
              instructor_id:   w.instructor_id,
              instructor_name: w.instructor_name,
              vehicle_id:      w.vehicle_id,
              plate:           w.plate,
              model:           w.model,
              date:            dateStr,
              start_time:      `${hh}:${mm}`,
            });
          }
          cur += SLOT_MINUTES;
        }
      }
    }

    return slots.sort((a, b) =>
      a.date.localeCompare(b.date) || a.start_time.localeCompare(b.start_time)
    );
  }
}
```

- [ ] **Step 2: Update the slots route**

Replace the contents of `src/routes/slots.js`:

```js
import express from 'express';
import { AvailableSlot } from '../models/AvailableSlot.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireRole } from '../middleware/roleCheck.js';
import { USER_ROLES } from '../constants.js';

const router = express.Router();
const { ADMIN, STUDENT } = USER_ROLES;

router.get('/available', authMiddleware, requireRole(ADMIN, STUDENT), async (req, res) => {
  const { date_from, date_to, instructor_id } = req.query;
  const slots = await AvailableSlot.list({
    dateFrom:     date_from,
    dateTo:       date_to,
    instructorId: instructor_id || null,
    schoolId:     req.user.schoolId,
  });
  res.json(slots);
});

export default router;
```

- [ ] **Step 3: Update the raw INSERT in the test file to include `school_id`**

In `tests/slots.test.js`, add the `DEFAULT_SCHOOL_ID` import and update the raw insert:

```js
import request from 'supertest';
import {
  createTestApp, createAdmin, createInstructor, createStudent,
  createVehicle, linkVehicle, addAvailability, tokenFor
} from './helpers.js';
import { DEFAULT_SCHOOL_ID } from '../src/constants.js';
import slotsRouter from '../src/routes/slots.js';
```

And update the `'GET /api/slots/available - excludes occupied slot'` test's raw insert:

```js
  await dbQuery(
    `INSERT INTO lesson_slots (student_id, instructor_id, vehicle_id, scheduled_date, start_time, school_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [student.id, instructor.id, vehicle.id, monday, '08:00', DEFAULT_SCHOOL_ID]
  );
```

Leave the rest of the file unchanged.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/slots.test.js`
Expected: PASS (all 4 existing tests)

- [ ] **Step 5: Commit**

```bash
git add src/models/AvailableSlot.js src/routes/slots.js tests/slots.test.js
git commit -m "feat: scope AvailableSlot model and route by school_id"
```

---

### Task 8: ExamResult tenant scoping

**Files:**
- Modify: `src/models/ExamResult.js`
- Modify: `src/routes/examResults.js`

**Interfaces:**
- Consumes: `User.findById(id, schoolId)` and `Vehicle.findById(id, schoolId)` as ownership guards (this model had no cross-entity validation at all before; adding it here closes the same tenant-leak class of bug fixed in Task 5 for `InstructorVehicle.link`).
- Produces: `ExamResult.create(studentId, instructorId, vehicleId, examDate, result, notes, schoolId)`, `.findById(id, schoolId)`, `.list({studentId, instructorId, limit, offset, schoolId})`, `.update(id, {...}, requestorId, requestorRole, schoolId)`, `.delete(id, schoolId)` — all `schoolId` required. No test file changes needed — `tests/exam-results.test.js` only exercises the model through HTTP routes.

- [ ] **Step 1: Update the ExamResult model**

Replace the contents of `src/models/ExamResult.js`:

```js
import { query } from '../db/pool.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../utils/errors.js';
import { User } from './User.js';
import { Vehicle } from './Vehicle.js';

export class ExamResult {
  static async create(studentId, instructorId, vehicleId, examDate, result, notes, schoolId) {
    if (!['passed', 'failed'].includes(result)) {
      throw new BadRequestError('result must be "passed" or "failed"');
    }
    await User.findById(studentId, schoolId);
    await User.findById(instructorId, schoolId);
    await Vehicle.findById(vehicleId, schoolId);

    const res = await query(
      `INSERT INTO exam_results (student_id, instructor_id, vehicle_id, exam_date, result, notes, school_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [studentId, instructorId, vehicleId, examDate, result, notes || null, schoolId]
    );
    return res.rows[0];
  }

  static async findById(id, schoolId) {
    const res = await query('SELECT * FROM exam_results WHERE id = $1 AND school_id = $2', [id, schoolId]);
    if (res.rows.length === 0) throw new NotFoundError('Exam result not found');
    return res.rows[0];
  }

  static async list({ studentId, instructorId, limit = 50, offset = 0, schoolId } = {}) {
    const conds = ['school_id = $1'];
    const params = [schoolId];
    let i = 2;
    if (studentId)    { conds.push(`student_id = $${i++}`);    params.push(studentId); }
    if (instructorId) { conds.push(`instructor_id = $${i++}`); params.push(instructorId); }
    const where = `WHERE ${conds.join(' AND ')}`;
    const [data, count] = await Promise.all([
      query(`SELECT * FROM exam_results ${where} ORDER BY exam_date DESC LIMIT $${i++} OFFSET $${i}`,
            [...params, limit, offset]),
      query(`SELECT COUNT(*) FROM exam_results ${where}`, params),
    ]);
    return { data: data.rows, meta: { total: parseInt(count.rows[0].count, 10), limit, offset } };
  }

  static async update(id, { result, notes, examDate, vehicleId }, requestorId, requestorRole, schoolId) {
    const existing = await ExamResult.findById(id, schoolId);
    if (requestorRole !== 'ADMIN' && existing.instructor_id !== requestorId) {
      throw new ForbiddenError('Cannot edit another instructor\'s exam result');
    }
    if (result && !['passed', 'failed'].includes(result)) {
      throw new BadRequestError('result must be "passed" or "failed"');
    }
    const res = await query(
      `UPDATE exam_results
       SET result     = COALESCE($1, result),
           notes      = COALESCE($2, notes),
           exam_date  = COALESCE($3, exam_date),
           vehicle_id = COALESCE($4, vehicle_id)
       WHERE id = $5 AND school_id = $6 RETURNING *`,
      [result ?? null, notes ?? null, examDate ?? null, vehicleId ?? null, id, schoolId]
    );
    return res.rows[0];
  }

  static async delete(id, schoolId) {
    const result = await query('DELETE FROM exam_results WHERE id = $1 AND school_id = $2', [id, schoolId]);
    if (result.rowCount === 0) throw new NotFoundError('Exam result not found');
  }
}
```

- [ ] **Step 2: Update the exam-results route**

Replace the contents of `src/routes/examResults.js`:

```js
import express from 'express';
import { ExamResult } from '../models/ExamResult.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireRole } from '../middleware/roleCheck.js';
import { USER_ROLES } from '../constants.js';
import { paginate, paginatedResponse } from '../utils/paginate.js';

const router = express.Router();
const { ADMIN, INSTRUCTOR, STUDENT } = USER_ROLES;

router.get('/', authMiddleware, async (req, res) => {
  const { student_id } = req.query;
  const { page, limit, offset } = paginate(req);
  const schoolId = req.user.schoolId;

  if (req.user.role === STUDENT) {
    if (student_id && student_id !== req.user.userId) {
      return res.status(403).json({ error: 'Forbidden', statusCode: 403 });
    }
    const filters = { studentId: req.user.userId, limit, offset, schoolId };
    const result = await ExamResult.list(filters);
    return res.json(paginatedResponse(result.data, result.meta.total, { page, limit }));
  }

  const filters = { limit, offset, schoolId };
  if (student_id) filters.studentId = student_id;
  if (req.user.role === INSTRUCTOR) filters.instructorId = req.user.userId;
  const result = await ExamResult.list(filters);
  res.json(paginatedResponse(result.data, result.meta.total, { page, limit }));
});

router.post('/', authMiddleware, requireRole(ADMIN, INSTRUCTOR), async (req, res) => {
  const { student_id, vehicle_id, exam_date, result, notes } = req.body;
  const instructorId = req.user.role === INSTRUCTOR ? req.user.userId : req.body.instructor_id;
  const exam = await ExamResult.create(student_id, instructorId, vehicle_id, exam_date, result, notes, req.user.schoolId);
  res.status(201).json(exam);
});

router.put('/:id', authMiddleware, requireRole(ADMIN, INSTRUCTOR), async (req, res) => {
  const { result, notes, exam_date, vehicle_id } = req.body;
  const exam = await ExamResult.update(
    req.params.id,
    { result, notes, examDate: exam_date, vehicleId: vehicle_id },
    req.user.userId,
    req.user.role,
    req.user.schoolId
  );
  res.json(exam);
});

router.delete('/:id', authMiddleware, requireRole(ADMIN), async (req, res) => {
  await ExamResult.delete(req.params.id, req.user.schoolId);
  res.json({ message: 'Exam result deleted' });
});

export default router;
```

- [ ] **Step 3: Run test to verify it passes**

Run: `npm test -- tests/exam-results.test.js`
Expected: PASS (all existing tests, unchanged)

- [ ] **Step 4: Commit**

```bash
git add src/models/ExamResult.js src/routes/examResults.js
git commit -m "feat: scope ExamResult model and routes by school_id"
```

---

### Task 9: Notification, NotificationPreference, and cron tenant scoping

**Files:**
- Modify: `src/models/Notification.js`
- Modify: `src/models/NotificationPreference.js`
- Modify: `src/routes/notifications.js`
- Modify: `src/routes/cron.js`
- Modify: `tests/notifications.test.js`
- Modify: `tests/cron.test.js`

**Interfaces:**
- Produces: `Notification.create(userId, type, title, body, lessonSlotId, schoolId)`, `.findByUser(userId, {page, limit}, schoolId)`, `.markRead(id, userId, schoolId)`, `.markAllRead(userId, schoolId)`, `.countUnread(userId, schoolId)`, `.dedupeExists(userId, lessonSlotId, type, schoolId)`; `NotificationPreference.findOrCreate(userId, schoolId)`, `.update(userId, {...}, schoolId)` — all `schoolId` required. `cron.js` selects `ls.school_id` directly from `lesson_slots` (a background job spans all tenants by design, so it stays unauthenticated by tenant — it derives each row's own school from the joined `lesson_slots` row).

- [ ] **Step 1: Update the Notification model**

Replace the contents of `src/models/Notification.js`:

```js
import { query } from '../db/pool.js';
import { NotFoundError, ForbiddenError } from '../utils/errors.js';

export class Notification {
  static async create(userId, type, title, body, lessonSlotId = null, schoolId) {
    const result = await query(
      `INSERT INTO notifications (user_id, type, title, body, lesson_slot_id, school_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, user_id, type, title, body, lesson_slot_id, school_id, read_at, created_at`,
      [userId, type, title, body, lessonSlotId, schoolId]
    );
    return result.rows[0];
  }

  static async findByUser(userId, { page = 1, limit = 20 } = {}, schoolId) {
    const offset = (page - 1) * limit;
    const [dataResult, countResult] = await Promise.all([
      query(
        `SELECT id, user_id, type, title, body, lesson_slot_id, school_id, read_at, created_at
         FROM notifications
         WHERE user_id = $1 AND school_id = $2
         ORDER BY created_at DESC
         LIMIT $3 OFFSET $4`,
        [userId, schoolId, limit, offset]
      ),
      query('SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND school_id = $2', [userId, schoolId]),
    ]);
    return { rows: dataResult.rows, total: parseInt(countResult.rows[0].count, 10) };
  }

  static async markRead(id, userId, schoolId) {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      throw new NotFoundError('Notification not found');
    }

    const existing = await query(
      'SELECT id, user_id FROM notifications WHERE id = $1 AND school_id = $2',
      [id, schoolId]
    );

    if (existing.rows.length === 0) throw new NotFoundError('Notification not found');
    if (existing.rows[0].user_id !== userId) throw new ForbiddenError('Forbidden');

    const result = await query(
      `UPDATE notifications SET read_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND school_id = $2
       RETURNING id, user_id, type, title, body, lesson_slot_id, school_id, read_at, created_at`,
      [id, schoolId]
    );
    return result.rows[0];
  }

  static async markAllRead(userId, schoolId) {
    await query(
      'UPDATE notifications SET read_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND school_id = $2 AND read_at IS NULL',
      [userId, schoolId]
    );
  }

  static async countUnread(userId, schoolId) {
    const result = await query(
      'SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND school_id = $2 AND read_at IS NULL',
      [userId, schoolId]
    );
    return parseInt(result.rows[0].count, 10);
  }

  static async dedupeExists(userId, lessonSlotId, type, schoolId) {
    const result = await query(
      'SELECT 1 FROM notifications WHERE user_id = $1 AND lesson_slot_id = $2 AND type = $3 AND school_id = $4',
      [userId, lessonSlotId, type, schoolId]
    );
    return result.rows.length > 0;
  }
}
```

- [ ] **Step 2: Update the NotificationPreference model**

Replace the contents of `src/models/NotificationPreference.js`:

```js
import { query } from '../db/pool.js';
import { BadRequestError } from '../utils/errors.js';

export class NotificationPreference {
  static async findOrCreate(userId, schoolId) {
    const result = await query(
      `INSERT INTO notification_preferences (user_id, school_id)
       VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET updated_at = CURRENT_TIMESTAMP
       RETURNING id, user_id, school_id, minutes_before, whatsapp_enabled, in_app_enabled, created_at, updated_at`,
      [userId, schoolId]
    );

    return result.rows[0];
  }

  static async update(userId, { minutes_before, whatsapp_enabled, in_app_enabled }, schoolId) {
    if (minutes_before !== undefined && (typeof minutes_before !== 'number' || !Number.isInteger(minutes_before) || minutes_before < 1 || minutes_before > 120)) {
      throw new BadRequestError('minutes_before must be an integer between 1 and 120');
    }

    if (whatsapp_enabled !== undefined && typeof whatsapp_enabled !== 'boolean') {
      throw new BadRequestError('whatsapp_enabled must be a boolean');
    }

    if (in_app_enabled !== undefined && typeof in_app_enabled !== 'boolean') {
      throw new BadRequestError('in_app_enabled must be a boolean');
    }

    await NotificationPreference.findOrCreate(userId, schoolId);

    const fields = [];
    const values = [];
    let idx = 1;

    if (minutes_before !== undefined) { fields.push(`minutes_before = $${idx++}`); values.push(minutes_before); }
    if (whatsapp_enabled !== undefined) { fields.push(`whatsapp_enabled = $${idx++}`); values.push(whatsapp_enabled); }
    if (in_app_enabled !== undefined) { fields.push(`in_app_enabled = $${idx++}`); values.push(in_app_enabled); }

    if (fields.length === 0) throw new BadRequestError('No valid fields to update');

    values.push(userId, schoolId);
    const result = await query(
      `UPDATE notification_preferences SET ${fields.join(', ')}, updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $${idx} AND school_id = $${idx + 1}
       RETURNING id, user_id, school_id, minutes_before, whatsapp_enabled, in_app_enabled, created_at, updated_at`,
      values
    );

    return result.rows[0];
  }
}
```

- [ ] **Step 3: Update the notifications route**

Replace the contents of `src/routes/notifications.js`:

```js
import express from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { NotificationPreference } from '../models/NotificationPreference.js';
import { Notification } from '../models/Notification.js';
import { paginate, paginatedResponse } from '../utils/paginate.js';

const router = express.Router();

router.get('/preferences', authMiddleware, async (req, res) => {
  try {
    const prefs = await NotificationPreference.findOrCreate(req.user.userId, req.user.schoolId);
    res.status(200).json(prefs);
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message, statusCode: error.statusCode || 500 });
  }
});

router.put('/preferences', authMiddleware, async (req, res) => {
  try {
    const { minutes_before, whatsapp_enabled, in_app_enabled } = req.body;
    const prefs = await NotificationPreference.update(req.user.userId, { minutes_before, whatsapp_enabled, in_app_enabled }, req.user.schoolId);
    res.status(200).json(prefs);
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message, statusCode: error.statusCode || 500 });
  }
});

router.get('/unread-count', authMiddleware, async (req, res) => {
  try {
    const count = await Notification.countUnread(req.user.userId, req.user.schoolId);
    res.status(200).json({ count });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message, statusCode: error.statusCode || 500 });
  }
});

router.get('/', authMiddleware, async (req, res) => {
  try {
    const { page, limit } = paginate(req);
    const { rows, total } = await Notification.findByUser(req.user.userId, { page, limit }, req.user.schoolId);
    res.status(200).json(paginatedResponse(rows, total, { page, limit }));
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message, statusCode: error.statusCode || 500 });
  }
});

router.put('/read-all', authMiddleware, async (req, res) => {
  try {
    await Notification.markAllRead(req.user.userId, req.user.schoolId);
    res.status(200).json({ success: true });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message, statusCode: error.statusCode || 500 });
  }
});

router.put('/:id/read', authMiddleware, async (req, res) => {
  try {
    const updated = await Notification.markRead(req.params.id, req.user.userId, req.user.schoolId);
    res.status(200).json(updated);
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message, statusCode: error.statusCode || 500 });
  }
});

export default router;
```

- [ ] **Step 4: Update the cron route**

Replace the contents of `src/routes/cron.js`:

```js
import express from 'express';
import { query } from '../db/pool.js';
import { Notification } from '../models/Notification.js';
import { sendWhatsApp } from '../utils/whatsapp.js';

const router = express.Router();

router.post('/send-reminders', async (req, res) => {
  if (req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: 'Unauthorized', statusCode: 401 });
  }

  const result = await query(`
    SELECT
      ls.id AS lesson_slot_id,
      ls.school_id,
      ls.scheduled_date,
      ls.start_time,
      s.id AS user_id,
      s.name AS user_name,
      s.phone_number,
      np.minutes_before,
      np.whatsapp_enabled
    FROM lesson_slots ls
    JOIN users s ON s.id = ls.student_id
    JOIN notification_preferences np ON np.user_id = s.id
    WHERE ls.status = 'scheduled'
      AND np.in_app_enabled = true
      AND (ls.scheduled_date + ls.start_time) BETWEEN NOW() AND NOW() + (np.minutes_before || ' minutes')::interval

    UNION ALL

    SELECT
      ls.id AS lesson_slot_id,
      ls.school_id,
      ls.scheduled_date,
      ls.start_time,
      i.id AS user_id,
      i.name AS user_name,
      i.phone_number,
      np.minutes_before,
      np.whatsapp_enabled
    FROM lesson_slots ls
    JOIN users i ON i.id = ls.instructor_id
    JOIN notification_preferences np ON np.user_id = i.id
    WHERE ls.status = 'scheduled'
      AND np.in_app_enabled = true
      AND (ls.scheduled_date + ls.start_time) BETWEEN NOW() AND NOW() + (np.minutes_before || ' minutes')::interval
  `);

  let sent = 0;

  for (const row of result.rows) {
    const already = await Notification.dedupeExists(row.user_id, row.lesson_slot_id, 'class_reminder', row.school_id);
    if (already) continue;

    const startStr = String(row.start_time).slice(0, 5);
    const title = 'Lembrete de Aula';
    const body = `Sua aula começa em ${row.minutes_before} minutos (${startStr}).`;

    await Notification.create(row.user_id, 'class_reminder', title, body, row.lesson_slot_id, row.school_id);
    sent++;

    if (row.whatsapp_enabled && row.phone_number) {
      sendWhatsApp(row.phone_number, body);
    }
  }

  res.status(200).json({ sent });
});

export default router;
```

- [ ] **Step 5: Update direct `Notification.*` and preference-insert calls in the test files**

`tests/notifications.test.js` calls `Notification.create` directly. Add the import and append `DEFAULT_SCHOOL_ID` to every call site. Replace the contents of `tests/notifications.test.js`:

```js
import express from 'express';
import request from 'supertest';
import { createStudent, tokenFor } from './helpers.js';
import { DEFAULT_SCHOOL_ID } from '../src/constants.js';
import notificationsRouter from '../src/routes/notifications.js';

const createTestApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/notifications', notificationsRouter);
  return app;
};

describe('Notification Preferences', () => {
  let app;
  let student;
  let studentToken;

  beforeEach(async () => {
    app = createTestApp();
    student = await createStudent({ email: 'student@example.com', password: 'password123', name: 'Student' });
    studentToken = tokenFor(student);
  });

  test('GET /preferences creates defaults if absent', async () => {
    const res = await request(app)
      .get('/api/notifications/preferences')
      .set('Authorization', `Bearer ${studentToken}`);

    expect(res.status).toBe(200);
    expect(res.body.minutes_before).toBe(15);
    expect(res.body.whatsapp_enabled).toBe(false);
    expect(res.body.in_app_enabled).toBe(true);
    expect(res.body.user_id).toBe(student.id);
  });

  test('GET /preferences returns existing prefs on second call', async () => {
    await request(app)
      .get('/api/notifications/preferences')
      .set('Authorization', `Bearer ${studentToken}`);

    const res = await request(app)
      .get('/api/notifications/preferences')
      .set('Authorization', `Bearer ${studentToken}`);

    expect(res.status).toBe(200);
    expect(res.body.minutes_before).toBe(15);
  });

  test('PUT /preferences updates minutesBefore and whatsappEnabled', async () => {
    const res = await request(app)
      .put('/api/notifications/preferences')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ minutes_before: 30, whatsapp_enabled: true });

    expect(res.status).toBe(200);
    expect(res.body.minutes_before).toBe(30);
    expect(res.body.whatsapp_enabled).toBe(true);
    expect(res.body.in_app_enabled).toBe(true);
  });

  test('PUT /preferences rejects minutes_before outside 1-120 range', async () => {
    const res = await request(app)
      .put('/api/notifications/preferences')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ minutes_before: 200 });

    expect(res.status).toBe(400);
  });

  test('PUT /preferences rejects minutes_before of 0', async () => {
    const res = await request(app)
      .put('/api/notifications/preferences')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ minutes_before: 0 });

    expect(res.status).toBe(400);
  });

  test('requires authentication', async () => {
    const res = await request(app).get('/api/notifications/preferences');
    expect(res.status).toBe(401);
  });
});

describe('Notification List and Read', () => {
  let app;
  let student;
  let otherStudent;
  let studentToken;
  let otherToken;

  beforeEach(async () => {
    app = createTestApp();
    student = await createStudent({ email: 'ns@example.com', password: 'password123', name: 'NS Student' });
    otherStudent = await createStudent({ email: 'other@example.com', password: 'password123', name: 'Other' });
    studentToken = tokenFor(student);
    otherToken = tokenFor(otherStudent);
  });

  test('GET /notifications returns empty list when no notifications', async () => {
    const res = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${studentToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('data');
    expect(res.body.data).toEqual([]);
    expect(res.body.meta.total).toBe(0);
  });

  test('GET /notifications returns own notifications paginated', async () => {
    const { Notification } = await import('../src/models/Notification.js');
    await Notification.create(student.id, 'class_reminder', 'Lembrete', 'Sua aula começa em 15 min', null, DEFAULT_SCHOOL_ID);
    await Notification.create(student.id, 'class_cancelled', 'Cancelada', 'Aula cancelada', null, DEFAULT_SCHOOL_ID);

    const res = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${studentToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(2);
    expect(res.body.meta.total).toBe(2);
  });

  test('GET /notifications does not return other users notifications', async () => {
    const { Notification } = await import('../src/models/Notification.js');
    await Notification.create(otherStudent.id, 'class_reminder', 'Lembrete', 'Não é seu', null, DEFAULT_SCHOOL_ID);

    const res = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${studentToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(0);
  });

  test('GET /notifications/unread-count returns correct count', async () => {
    const { Notification } = await import('../src/models/Notification.js');
    await Notification.create(student.id, 'class_reminder', 'T1', 'B1', null, DEFAULT_SCHOOL_ID);
    await Notification.create(student.id, 'class_reminder', 'T2', 'B2', null, DEFAULT_SCHOOL_ID);

    const res = await request(app)
      .get('/api/notifications/unread-count')
      .set('Authorization', `Bearer ${studentToken}`);

    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
  });

  test('PUT /notifications/:id/read marks notification as read', async () => {
    const { Notification } = await import('../src/models/Notification.js');
    const notif = await Notification.create(student.id, 'class_reminder', 'T', 'B', null, DEFAULT_SCHOOL_ID);

    const res = await request(app)
      .put(`/api/notifications/${notif.id}/read`)
      .set('Authorization', `Bearer ${studentToken}`);

    expect(res.status).toBe(200);
    expect(res.body.read_at).not.toBeNull();

    const countRes = await request(app)
      .get('/api/notifications/unread-count')
      .set('Authorization', `Bearer ${studentToken}`);
    expect(countRes.body.count).toBe(0);
  });

  test('PUT /notifications/:id/read returns 403 for other users notification', async () => {
    const { Notification } = await import('../src/models/Notification.js');
    const notif = await Notification.create(otherStudent.id, 'class_reminder', 'T', 'B', null, DEFAULT_SCHOOL_ID);

    const res = await request(app)
      .put(`/api/notifications/${notif.id}/read`)
      .set('Authorization', `Bearer ${studentToken}`);

    expect(res.status).toBe(403);
  });

  test('PUT /notifications/read-all marks all as read', async () => {
    const { Notification } = await import('../src/models/Notification.js');
    await Notification.create(student.id, 'class_reminder', 'T1', 'B1', null, DEFAULT_SCHOOL_ID);
    await Notification.create(student.id, 'class_cancelled', 'T2', 'B2', null, DEFAULT_SCHOOL_ID);

    await request(app)
      .put('/api/notifications/read-all')
      .set('Authorization', `Bearer ${studentToken}`);

    const res = await request(app)
      .get('/api/notifications/unread-count')
      .set('Authorization', `Bearer ${studentToken}`);
    expect(res.body.count).toBe(0);
  });
});
```

- [ ] **Step 6: Run test to verify it passes**

Run: `npm test -- tests/notifications.test.js`
Expected: PASS (all tests)

- [ ] **Step 7: Update `tests/cron.test.js`'s raw insert and direct `Notification.countUnread` calls**

Replace the contents of `tests/cron.test.js`:

```js
import request from 'supertest';
import {
  createTestApp, createInstructor, createStudent,
  createVehicle, linkVehicle,
} from './helpers.js';
import { query } from '../src/db/pool.js';
import { Notification } from '../src/models/Notification.js';
import { DEFAULT_SCHOOL_ID } from '../src/constants.js';
import cronRouter from '../src/routes/cron.js';

const CRON_SECRET = 'test-cron-secret';
process.env.CRON_SECRET = CRON_SECRET;

const app = createTestApp(['/api/cron', cronRouter]);

const insertSlotDueInMinutes = async (studentId, instructorId, vehicleId, minutesFromNow) => {
  const dt = new Date(Date.now() + minutesFromNow * 60 * 1000);
  const date = dt.toISOString().split('T')[0];
  const hours = String(dt.getUTCHours()).padStart(2, '0');
  const mins = String(dt.getUTCMinutes()).padStart(2, '0');
  const time = `${hours}:${mins}`;
  const res = await query(
    `INSERT INTO lesson_slots (student_id, instructor_id, vehicle_id, scheduled_date, start_time, status, school_id)
     VALUES ($1, $2, $3, $4, $5, 'scheduled', $6) RETURNING id`,
    [studentId, instructorId, vehicleId, date, time, DEFAULT_SCHOOL_ID]
  );
  return res.rows[0].id;
};

const setPreferences = (userId, minutesBefore = 60) =>
  query(
    `INSERT INTO notification_preferences (user_id, school_id, in_app_enabled, minutes_before, whatsapp_enabled)
     VALUES ($1, $2, true, $3, false)
     ON CONFLICT (user_id) DO UPDATE SET in_app_enabled = true, minutes_before = $3`,
    [userId, DEFAULT_SCHOOL_ID, minutesBefore]
  );

describe('Cron: send-reminders', () => {
  test('rejects without CRON_SECRET', async () => {
    const res = await request(app).post('/api/cron/send-reminders');
    expect(res.status).toBe(401);
  });

  test('rejects with wrong secret', async () => {
    const res = await request(app)
      .post('/api/cron/send-reminders')
      .set('Authorization', 'Bearer wrong-secret');
    expect(res.status).toBe(401);
  });

  test('sends reminder to student within window', async () => {
    const instructor = await createInstructor({ email: 'inst1@test.com' });
    const student = await createStudent({ email: 'stu1@test.com' });
    const vehicle = await createVehicle({ plate: 'CRN0001' });
    await linkVehicle(instructor.id, vehicle.id);

    const slotId = await insertSlotDueInMinutes(student.id, instructor.id, vehicle.id, 30);
    await setPreferences(student.id, 60);

    const res = await request(app)
      .post('/api/cron/send-reminders')
      .set('Authorization', `Bearer ${CRON_SECRET}`);

    expect(res.status).toBe(200);
    expect(res.body.sent).toBeGreaterThanOrEqual(1);

    const count = await Notification.countUnread(student.id, DEFAULT_SCHOOL_ID);
    expect(count).toBe(1);
  });

  test('does not send duplicate on second call', async () => {
    const instructor = await createInstructor({ email: 'inst2@test.com' });
    const student = await createStudent({ email: 'stu2@test.com' });
    const vehicle = await createVehicle({ plate: 'CRN0002' });
    await linkVehicle(instructor.id, vehicle.id);

    await insertSlotDueInMinutes(student.id, instructor.id, vehicle.id, 30);
    await setPreferences(student.id, 60);

    await request(app)
      .post('/api/cron/send-reminders')
      .set('Authorization', `Bearer ${CRON_SECRET}`);

    await request(app)
      .post('/api/cron/send-reminders')
      .set('Authorization', `Bearer ${CRON_SECRET}`);

    const count = await Notification.countUnread(student.id, DEFAULT_SCHOOL_ID);
    expect(count).toBe(1);
  });

  test('does not send when slot is outside window', async () => {
    const instructor = await createInstructor({ email: 'inst3@test.com' });
    const student = await createStudent({ email: 'stu3@test.com' });
    const vehicle = await createVehicle({ plate: 'CRN0003' });
    await linkVehicle(instructor.id, vehicle.id);

    await insertSlotDueInMinutes(student.id, instructor.id, vehicle.id, 120);
    await setPreferences(student.id, 30);

    const res = await request(app)
      .post('/api/cron/send-reminders')
      .set('Authorization', `Bearer ${CRON_SECRET}`);

    expect(res.status).toBe(200);
    expect(res.body.sent).toBe(0);
  });
});
```

- [ ] **Step 8: Run test to verify it passes**

Run: `npm test -- tests/cron.test.js`
Expected: PASS (all tests)

- [ ] **Step 9: Commit**

```bash
git add src/models/Notification.js src/models/NotificationPreference.js src/routes/notifications.js src/routes/cron.js tests/notifications.test.js tests/cron.test.js
git commit -m "feat: scope Notification, NotificationPreference, and cron by school_id"
```

---

### Task 10: Demo seed data and full regression pass

**Files:**
- Modify: `src/db/seed.js`

**Interfaces:**
- Consumes: `School.create`, `DEFAULT_SCHOOL_ID` (Task 1), `User.create(..., schoolId)` (Task 3).
- Produces: a second demo school with its own admin/instructor/student, so manual local testing can exercise cross-tenant isolation without writing a one-off script.

- [ ] **Step 1: Update the seed script**

Replace the contents of `src/db/seed.js`:

```js
import { initPool, query } from './pool.js';
import { hashPassword } from '../utils/passwordHash.js';
import { USER_ROLES, DEFAULT_SCHOOL_ID } from '../constants.js';
import { School } from '../models/School.js';

const DEMO_USERS = [
  { email: 'admin@cfc.com', password: '123456', name: 'Admin', role: USER_ROLES.ADMIN, schoolId: DEFAULT_SCHOOL_ID },
  { email: 'instrutor@cfc.com', password: '123456', name: 'Instrutor', role: USER_ROLES.INSTRUCTOR, schoolId: DEFAULT_SCHOOL_ID },
  { email: 'aluno@cfc.com', password: '123456', name: 'Aluno', role: USER_ROLES.STUDENT, schoolId: DEFAULT_SCHOOL_ID },
];

const seed = async () => {
  initPool();

  let secondSchoolId;
  const existingSchool = await query('SELECT id FROM schools WHERE name = $1', ['Autoescola Exemplo 2']);
  if (existingSchool.rows.length > 0) {
    secondSchoolId = existingSchool.rows[0].id;
    console.log('✓ Autoescola Exemplo 2 already exists, skipping creation');
  } else {
    const secondSchool = await School.create('Autoescola Exemplo 2');
    secondSchoolId = secondSchool.id;
    console.log(`✓ Created second school: ${secondSchool.name}`);
  }

  const allDemoUsers = [
    ...DEMO_USERS,
    { email: 'admin2@cfc.com', password: '123456', name: 'Admin 2', role: USER_ROLES.ADMIN, schoolId: secondSchoolId },
    { email: 'instrutor2@cfc.com', password: '123456', name: 'Instrutor 2', role: USER_ROLES.INSTRUCTOR, schoolId: secondSchoolId },
    { email: 'aluno2@cfc.com', password: '123456', name: 'Aluno 2', role: USER_ROLES.STUDENT, schoolId: secondSchoolId },
  ];

  for (const { email, password, name, role, schoolId } of allDemoUsers) {
    const existing = await query('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [email]);
    if (existing.rows.length > 0) {
      console.log(`✓ ${email} already exists, skipping`);
      continue;
    }

    const passwordHash = await hashPassword(password);
    await query(
      'INSERT INTO users (email, password_hash, name, role, school_id) VALUES ($1, $2, $3, $4, $5)',
      [email, passwordHash, name, role, schoolId]
    );
    console.log(`✓ Created ${role} user: ${email} (school ${schoolId})`);
  }

  console.log('Seed complete');
};

seed().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1) });
```

- [ ] **Step 2: Run the seed script against the dev database**

Run: `npm run db:seed`
Expected: Output lists the second school and 6 demo users created (or "already exists, skipping" on a re-run).

- [ ] **Step 3: Run the full test suite**

Run: `npm test`
Expected: PASS — every test file green (this confirms Tasks 1-9 compose correctly end to end).

- [ ] **Step 4: Manually verify tenant isolation via the API**

Run:
```bash
npm run dev &
sleep 2
curl -s -X POST http://localhost:3001/api/auth/login -H 'Content-Type: application/json' -d '{"email":"admin@cfc.com","password":"123456"}' | grep -o '"token":"[^"]*"'
```
Log in as `admin@cfc.com` (school 1) and `admin2@cfc.com` (school 2) separately, and confirm `GET /api/users` with each token returns only that school's 3 users, never all 6.

- [ ] **Step 5: Commit**

```bash
git add src/db/seed.js
git commit -m "feat: seed a second demo school for manual tenant-isolation testing"
```

---

## Self-Review Notes

- **Spec coverage:** every table named in the brainstorming spec's Phase 1 scope (`users`, `vehicles`, `instructor_vehicles`, `instructor_availability`, `lesson_slots`, `exam_results`, `notifications`, `notification_preferences`) gets a `school_id` column, model-level scoping, and route-level enforcement across Tasks 1-9. The JWT tenant claim and `authMiddleware` enforcement are covered in Task 3.
- **Type/signature consistency:** every model method that gained a `schoolId` parameter is used consistently at every call site across its route file and test file within the same task — cross-checked model-by-model above (e.g. `LessonSlot.createSingle`'s 6th positional argument is `schoolId` everywhere it's called in Task 6, matching its Step 1 definition).
- **Deferred to a later phase (do not attempt here):** self-service "create a new school" HTTP endpoint/UI, billing/subscription gating, and fixing the pre-existing cron bug where WhatsApp sends are gated on `in_app_enabled` (`src/routes/cron.js` — unchanged in this plan beyond adding `school_id`) — all out of scope per the parent spec's Tier 0/Tier 2 split.
