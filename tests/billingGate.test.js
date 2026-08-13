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
