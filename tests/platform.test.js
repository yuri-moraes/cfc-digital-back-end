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

test('GET /api/platform/schools - platform admin is never gated even on an expired placeholder school', async () => {
  const { createSchool } = await import('./helpers.js');
  const { School } = await import('../src/models/School.js');
  const school = await createSchool();
  await School.updateBilling(school.id, { plan: 'mensal', paidUntil: '2020-01-01' });
  const { createPlatformAdmin: createOtherPlatformAdmin, tokenFor: tokenForOther } = await import('./helpers.js');
  const otherPlatformAdmin = await createOtherPlatformAdmin({ email: 'expired-platform@test.com', schoolId: school.id });
  const token = tokenForOther(otherPlatformAdmin);
  const res = await request(app)
    .get('/api/platform/schools')
    .set('Authorization', `Bearer ${token}`);
  expect(res.status).toBe(200);
});
