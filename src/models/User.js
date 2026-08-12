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
