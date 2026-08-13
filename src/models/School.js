import { query, getPool } from '../db/pool.js';
import { BadRequestError, ConflictError, NotFoundError } from '../utils/errors.js';
import { hashPassword } from '../utils/passwordHash.js';
import { USER_ROLES } from '../constants.js';
import { today } from '../utils/dates.js';

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export class School {
  static async create(name) {
    if (!name || !name.trim()) throw new BadRequestError('name is required');
    const result = await query(
      'INSERT INTO schools (name) VALUES ($1) RETURNING id, name, plan, paid_until::TEXT AS paid_until, created_at',
      [name.trim()]
    );
    return result.rows[0];
  }

  static async findById(id) {
    const result = await query(
      'SELECT id, name, plan, paid_until::TEXT AS paid_until, created_at FROM schools WHERE id = $1',
      [id]
    );
    if (result.rows.length === 0) throw new NotFoundError('School not found');
    return result.rows[0];
  }

  static _computeStatus(paidUntil) {
    if (!paidUntil) return 'unrestricted';
    return paidUntil < today() ? 'expired' : 'active';
  }

  static async list() {
    const result = await query(
      'SELECT id, name, plan, paid_until::TEXT AS paid_until, created_at FROM schools ORDER BY created_at DESC'
    );
    return result.rows.map((row) => ({ ...row, status: School._computeStatus(row.paid_until) }));
  }

  static async createWithAdmin({ name, adminEmail, adminPassword, adminName }) {
    if (!name || !name.trim()) throw new BadRequestError('name is required');
    if (!adminEmail || !adminPassword || !adminName) {
      throw new BadRequestError('adminEmail, adminPassword and adminName are required');
    }

    const existing = await query('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [adminEmail]);
    if (existing.rows.length > 0) {
      throw new ConflictError('Email already exists');
    }

    const passwordHash = await hashPassword(adminPassword);
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');

      const schoolResult = await client.query(
        'INSERT INTO schools (name) VALUES ($1) RETURNING id, name, plan, paid_until::TEXT AS paid_until, created_at',
        [name.trim()]
      );
      const school = schoolResult.rows[0];

      const adminResult = await client.query(
        `INSERT INTO users (email, password_hash, name, role, school_id)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, email, name, role, school_id, created_at`,
        [adminEmail, passwordHash, adminName, USER_ROLES.ADMIN, school.id]
      );

      await client.query('COMMIT');
      return { school, admin: adminResult.rows[0] };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  static async updateBilling(id, { plan, paidUntil } = {}) {
    const existing = await School.findById(id);

    const nextPlan = plan === undefined ? existing.plan : plan;
    let nextPaidUntil;
    if (paidUntil === undefined) {
      nextPaidUntil = existing.paid_until;
    } else if (paidUntil === null) {
      nextPaidUntil = null;
    } else {
      if (!DATE_REGEX.test(paidUntil)) {
        throw new BadRequestError('paidUntil must be a YYYY-MM-DD date or null');
      }
      const [year, month, day] = paidUntil.split('-').map(Number);
      const parsed = new Date(Date.UTC(year, month - 1, day));
      if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
        throw new BadRequestError('paidUntil must be a valid calendar date');
      }
      nextPaidUntil = paidUntil;
    }

    if (plan !== undefined && plan !== null && (typeof plan !== 'string' || plan.length > 50)) {
      throw new BadRequestError('plan must be a string of at most 50 characters');
    }

    const result = await query(
      `UPDATE schools SET plan = $1, paid_until = $2
       WHERE id = $3
       RETURNING id, name, plan, paid_until::TEXT AS paid_until, created_at`,
      [nextPlan ?? null, nextPaidUntil, id]
    );
    return result.rows[0];
  }
}
