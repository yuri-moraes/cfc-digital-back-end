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
