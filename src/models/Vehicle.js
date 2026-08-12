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
