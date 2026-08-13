import express from 'express';
import request from 'supertest';
import { User } from '../src/models/User.js';
import { School } from '../src/models/School.js';
import { generateToken } from '../src/utils/jwt.js';
import { DEFAULT_SCHOOL_ID } from '../src/constants.js';
import authRouter from '../src/routes/auth.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

export const createTestApp = (...routers) => {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  for (const [path, router] of routers) {
    app.use(path, router);
  }
  app.use(errorHandler);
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
