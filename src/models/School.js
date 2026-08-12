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
