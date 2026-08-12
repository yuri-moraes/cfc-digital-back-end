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
