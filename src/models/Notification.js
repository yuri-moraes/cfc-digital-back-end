import { query } from '../db/pool.js';
import { NotFoundError, ForbiddenError } from '../utils/errors.js';

export class Notification {
  static async create(userId, type, title, body, lessonSlotId = null, schoolId) {
    const result = await query(
      `INSERT INTO notifications (user_id, type, title, body, lesson_slot_id, school_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, user_id, type, title, body, lesson_slot_id, school_id, read_at, created_at`,
      [userId, type, title, body, lessonSlotId, schoolId]
    );
    return result.rows[0];
  }

  static async findByUser(userId, { page = 1, limit = 20 } = {}, schoolId) {
    const offset = (page - 1) * limit;
    const [dataResult, countResult] = await Promise.all([
      query(
        `SELECT id, user_id, type, title, body, lesson_slot_id, school_id, read_at, created_at
         FROM notifications
         WHERE user_id = $1 AND school_id = $2
         ORDER BY created_at DESC
         LIMIT $3 OFFSET $4`,
        [userId, schoolId, limit, offset]
      ),
      query('SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND school_id = $2', [userId, schoolId]),
    ]);
    return { rows: dataResult.rows, total: parseInt(countResult.rows[0].count, 10) };
  }

  static async markRead(id, userId, schoolId) {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      throw new NotFoundError('Notification not found');
    }

    const existing = await query(
      'SELECT id, user_id FROM notifications WHERE id = $1 AND school_id = $2',
      [id, schoolId]
    );

    if (existing.rows.length === 0) throw new NotFoundError('Notification not found');
    if (existing.rows[0].user_id !== userId) throw new ForbiddenError('Forbidden');

    const result = await query(
      `UPDATE notifications SET read_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND school_id = $2
       RETURNING id, user_id, type, title, body, lesson_slot_id, school_id, read_at, created_at`,
      [id, schoolId]
    );
    return result.rows[0];
  }

  static async markAllRead(userId, schoolId) {
    await query(
      'UPDATE notifications SET read_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND school_id = $2 AND read_at IS NULL',
      [userId, schoolId]
    );
  }

  static async countUnread(userId, schoolId) {
    const result = await query(
      'SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND school_id = $2 AND read_at IS NULL',
      [userId, schoolId]
    );
    return parseInt(result.rows[0].count, 10);
  }

  static async dedupeExists(userId, lessonSlotId, type, schoolId) {
    const result = await query(
      'SELECT 1 FROM notifications WHERE user_id = $1 AND lesson_slot_id = $2 AND type = $3 AND school_id = $4',
      [userId, lessonSlotId, type, schoolId]
    );
    return result.rows.length > 0;
  }
}
