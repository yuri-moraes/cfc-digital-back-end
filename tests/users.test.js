// tests/users.test.js
import express from 'express';
import request from 'supertest';
import { User } from '../src/models/User.js';
import { createAdmin, createInstructor, createStudent, tokenFor } from './helpers.js';
import usersRouter from '../src/routes/users.js';
import { USER_ROLES, DEFAULT_SCHOOL_ID } from '../src/constants.js';

/**
 * Create a test app with users routes mounted
 */
const createTestApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/users', usersRouter);
  return app;
};

describe('User CRUD Routes', () => {
  let app;
  let adminUser;
  let studentUser;
  let instructorUser;
  let adminToken;
  let studentToken;

  beforeEach(async () => {
    app = createTestApp();

    adminUser = await createAdmin({ email: 'admin@example.com', password: 'password123', name: 'Admin User' });
    studentUser = await createStudent({ email: 'student@example.com', password: 'password123', name: 'Student User' });
    instructorUser = await createInstructor({ email: 'instructor@example.com', password: 'password123', name: 'Instructor User' });

    adminToken = tokenFor(adminUser);
    studentToken = tokenFor(studentUser);
  });

  describe('GET /api/users', () => {
    test('Should list all users as admin', async () => {
      const response = await request(app)
        .get('/api/users')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(200);
      expect(Array.isArray(response.body.data)).toBe(true);
      expect(response.body.data.length).toBe(3);

      response.body.data.forEach((user) => {
        expect(user.password_hash).toBeUndefined();
      });
    });

    test('returns paginated shape', async () => {
      const response = await request(app)
        .get('/api/users')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('data');
      expect(response.body).toHaveProperty('meta');
      expect(Array.isArray(response.body.data)).toBe(true);
      expect(response.body.meta).toMatchObject({
        page: 1,
        limit: 20,
        total: 3,
        totalPages: 1,
      });
    });

    test('respects page and limit params', async () => {
      const response = await request(app)
        .get('/api/users?page=1&limit=2')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(200);
      expect(response.body.data.length).toBe(2);
      expect(response.body.meta.limit).toBe(2);
      expect(response.body.meta.total).toBe(3);
      expect(response.body.meta.totalPages).toBe(2);
    });

    test('Should reject list by non-admin', async () => {
      const response = await request(app)
        .get('/api/users')
        .set('Authorization', `Bearer ${studentToken}`);

      expect(response.status).toBe(403);
      expect(response.body.error).toBe('Forbidden');
    });

    test('Should reject list without authentication', async () => {
      const response = await request(app)
        .get('/api/users');

      expect(response.status).toBe(401);
      expect(response.body.error).toBeDefined();
    });
  });

  describe('GET /api/users/:id', () => {
    test('Should get own profile as user', async () => {
      const response = await request(app)
        .get(`/api/users/${studentUser.id}`)
        .set('Authorization', `Bearer ${studentToken}`);

      expect(response.status).toBe(200);
      expect(response.body.id).toBe(studentUser.id);
      expect(response.body.email).toBe(studentUser.email);
      expect(response.body.name).toBe(studentUser.name);
      expect(response.body.role).toBe(USER_ROLES.STUDENT);
      expect(response.body.password_hash).toBeUndefined();
    });

    test('Should reject getting other user profile as student', async () => {
      const response = await request(app)
        .get(`/api/users/${adminUser.id}`)
        .set('Authorization', `Bearer ${studentToken}`);

      expect(response.status).toBe(403);
      expect(response.body.error).toBe('Forbidden');
    });

    test('Should allow admin to get any profile', async () => {
      const response = await request(app)
        .get(`/api/users/${studentUser.id}`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(200);
      expect(response.body.id).toBe(studentUser.id);
      expect(response.body.email).toBe(studentUser.email);
    });

    test('Should return 404 for non-existent user', async () => {
      const response = await request(app)
        .get('/api/users/invalid-id')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(404);
      expect(response.body.error).toBe('User not found');
    });

    test('Should reject without authentication', async () => {
      const response = await request(app)
        .get(`/api/users/${studentUser.id}`);

      expect(response.status).toBe(401);
      expect(response.body.error).toBeDefined();
    });
  });

  describe('POST /api/users', () => {
    test('Should create user as admin', async () => {
      const response = await request(app)
        .post('/api/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'newuser@example.com',
          password: 'password123',
          name: 'New User',
          role: USER_ROLES.STUDENT,
        });

      expect(response.status).toBe(201);
      expect(response.body.id).toBeDefined();
      expect(response.body.email).toBe('newuser@example.com');
      expect(response.body.name).toBe('New User');
      expect(response.body.role).toBe(USER_ROLES.STUDENT);
      expect(response.body.password_hash).toBeUndefined();

      // Verify user was created in database
      const user = await User.findById(response.body.id, DEFAULT_SCHOOL_ID);
      expect(user.email).toBe('newuser@example.com');
    });

    test('Should reject create by non-admin', async () => {
      const response = await request(app)
        .post('/api/users')
        .set('Authorization', `Bearer ${studentToken}`)
        .send({
          email: 'newuser@example.com',
          password: 'password123',
          name: 'New User',
          role: USER_ROLES.STUDENT,
        });

      expect(response.status).toBe(403);
      expect(response.body.error).toBe('Forbidden');
    });

    test('Should reject duplicate email', async () => {
      const response = await request(app)
        .post('/api/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'student@example.com', // Already exists
          password: 'password123',
          name: 'Another User',
          role: USER_ROLES.STUDENT,
        });

      expect(response.status).toBe(409);
      expect(response.body.error).toBe('Email already exists');
    });

    test('Should reject invalid email', async () => {
      const response = await request(app)
        .post('/api/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'invalid-email',
          password: 'password123',
          name: 'New User',
          role: USER_ROLES.STUDENT,
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toContain('Invalid email format');
    });

    test('Should reject invalid role', async () => {
      const response = await request(app)
        .post('/api/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'newuser@example.com',
          password: 'password123',
          name: 'New User',
          role: 'INVALID_ROLE',
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toContain('Role must be one of');
    });

    test('Should reject missing email', async () => {
      const response = await request(app)
        .post('/api/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          password: 'password123',
          name: 'New User',
          role: USER_ROLES.STUDENT,
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toContain('email is required');
    });

    test('Should reject missing password', async () => {
      const response = await request(app)
        .post('/api/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'newuser@example.com',
          name: 'New User',
          role: USER_ROLES.STUDENT,
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toContain('password is required');
    });

    test('Should reject password too short', async () => {
      const response = await request(app)
        .post('/api/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'newuser@example.com',
          password: 'short',
          name: 'New User',
          role: USER_ROLES.STUDENT,
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toContain('Password must be at least 6 characters');
    });

    test('Should reject without authentication', async () => {
      const response = await request(app)
        .post('/api/users')
        .send({
          email: 'newuser@example.com',
          password: 'password123',
          name: 'New User',
          role: USER_ROLES.STUDENT,
        });

      expect(response.status).toBe(401);
      expect(response.body.error).toBeDefined();
    });
  });

  describe('PUT /api/users/:id', () => {
    test('Should update own profile as user', async () => {
      const response = await request(app)
        .put(`/api/users/${studentUser.id}`)
        .set('Authorization', `Bearer ${studentToken}`)
        .send({
          name: 'Updated Student Name',
        });

      expect(response.status).toBe(200);
      expect(response.body.id).toBe(studentUser.id);
      expect(response.body.name).toBe('Updated Student Name');
      expect(response.body.email).toBe(studentUser.email);

      // Verify update persisted
      const updated = await User.findById(studentUser.id, DEFAULT_SCHOOL_ID);
      expect(updated.name).toBe('Updated Student Name');
    });

    test('Should reject update of other user by student', async () => {
      const response = await request(app)
        .put(`/api/users/${adminUser.id}`)
        .set('Authorization', `Bearer ${studentToken}`)
        .send({
          name: 'Hacked Admin Name',
        });

      expect(response.status).toBe(403);
      expect(response.body.error).toBe('Forbidden');
    });

    test('Should allow admin to update any user', async () => {
      const response = await request(app)
        .put(`/api/users/${studentUser.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Admin Updated Name',
        });

      expect(response.status).toBe(200);
      expect(response.body.name).toBe('Admin Updated Name');

      // Verify update persisted
      const updated = await User.findById(studentUser.id, DEFAULT_SCHOOL_ID);
      expect(updated.name).toBe('Admin Updated Name');
    });

    test('Should allow updating email', async () => {
      const response = await request(app)
        .put(`/api/users/${studentUser.id}`)
        .set('Authorization', `Bearer ${studentToken}`)
        .send({
          email: 'newemail@example.com',
        });

      expect(response.status).toBe(200);
      expect(response.body.email).toBe('newemail@example.com');
    });

    test('Should reject invalid email format', async () => {
      const response = await request(app)
        .put(`/api/users/${studentUser.id}`)
        .set('Authorization', `Bearer ${studentToken}`)
        .send({
          email: 'invalid-email',
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toContain('Invalid email format');
    });

    test('Should return 404 for non-existent user', async () => {
      const response = await request(app)
        .put('/api/users/invalid-id')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Updated Name',
        });

      expect(response.status).toBe(404);
      expect(response.body.error).toBe('User not found');
    });

    test('Should reject without authentication', async () => {
      const response = await request(app)
        .put(`/api/users/${studentUser.id}`)
        .send({
          name: 'Updated Name',
        });

      expect(response.status).toBe(401);
      expect(response.body.error).toBeDefined();
    });
  });

  describe('DELETE /api/users/:id', () => {
    test('Should delete user as admin', async () => {
      const response = await request(app)
        .delete(`/api/users/${studentUser.id}`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(200);
      expect(response.body.message).toBe('User deleted successfully');

      // Verify user was deleted
      try {
        await User.findById(studentUser.id);
        // If we get here, the user still exists - test should fail
        expect(true).toBe(false);
      } catch (error) {
        // Expected - user should not be found
        expect(error.message).toBe('User not found');
      }
    });

    test('Should reject delete by non-admin', async () => {
      const response = await request(app)
        .delete(`/api/users/${adminUser.id}`)
        .set('Authorization', `Bearer ${studentToken}`);

      expect(response.status).toBe(403);
      expect(response.body.error).toBe('Forbidden');
    });

    test('Should return 404 for non-existent user', async () => {
      const response = await request(app)
        .delete('/api/users/invalid-id')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(404);
      expect(response.body.error).toBe('User not found');
    });

    test('Should reject without authentication', async () => {
      const response = await request(app)
        .delete(`/api/users/${studentUser.id}`);

      expect(response.status).toBe(401);
      expect(response.body.error).toBeDefined();
    });
  });

  describe('phone_number', () => {
    test('admin creates user with phone_number and it is returned', async () => {
      const response = await request(app)
        .post('/api/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ email: 'phone@example.com', password: 'Password1!', name: 'Phone User', role: USER_ROLES.STUDENT, phone_number: '+5511999998888' });

      expect(response.status).toBe(201);
      expect(response.body.phone_number).toBe('+5511999998888');
    });

    test('admin creates user without phone_number and it is null', async () => {
      const response = await request(app)
        .post('/api/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ email: 'nophone@example.com', password: 'Password1!', name: 'No Phone', role: USER_ROLES.STUDENT });

      expect(response.status).toBe(201);
      expect(response.body.phone_number).toBeNull();
    });

    test('admin updates phone_number via PUT', async () => {
      const response = await request(app)
        .put(`/api/users/${studentUser.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ phone_number: '+5511777776666' });

      expect(response.status).toBe(200);
      expect(response.body.phone_number).toBe('+5511777776666');
    });
  });

  describe('purchased_lessons and category', () => {
    test('POST /api/users - admin can create student with purchased_lessons and category', async () => {
      const res = await request(app)
        .post('/api/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ email: 'newstudent@test.com', password: 'Pass123!', name: 'New', role: USER_ROLES.STUDENT, purchased_lessons: 5, category: 'B' });
      expect(res.status).toBe(201);
      expect(res.body.purchased_lessons).toBe(5);
      expect(res.body.category).toBe('B');
    });

    test('PUT /api/users/:id - update category validates allowed values', async () => {
      const res = await request(app)
        .put(`/api/users/${studentUser.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ category: 'X' });
      expect(res.status).toBe(400);
    });

    test('PUT /api/users/:id - admin can update purchased_lessons', async () => {
      const res = await request(app)
        .put(`/api/users/${studentUser.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ purchased_lessons: 20 });
      expect(res.status).toBe(200);
      expect(res.body.purchased_lessons).toBe(20);
    });
  });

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
      expect(otherListRes.body.data.length).toBe(2);
      expect(otherListRes.body.data.map((u) => u.id)).toContain(otherStudent.id);
    });
  });
});
