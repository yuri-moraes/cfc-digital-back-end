import express from 'express';
import { School } from '../models/School.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireRole } from '../middleware/roleCheck.js';
import { USER_ROLES } from '../constants.js';
import { validateRequired, validateEmail, validatePassword } from '../utils/validators.js';

const router = express.Router();

router.get('/schools', authMiddleware, requireRole(USER_ROLES.PLATFORM_ADMIN), async (req, res) => {
  const schools = await School.list();
  res.json(schools);
});

router.post('/schools', authMiddleware, requireRole(USER_ROLES.PLATFORM_ADMIN), async (req, res) => {
  const { name, adminEmail, adminPassword, adminName } = req.body;

  validateRequired(name, 'name');
  validateRequired(adminEmail, 'adminEmail');
  validateRequired(adminPassword, 'adminPassword');
  validateRequired(adminName, 'adminName');
  validateEmail(adminEmail);
  validatePassword(adminPassword);

  const result = await School.createWithAdmin({ name, adminEmail, adminPassword, adminName });
  res.status(201).json(result);
});

router.put('/schools/:id/billing', authMiddleware, requireRole(USER_ROLES.PLATFORM_ADMIN), async (req, res) => {
  const { plan, paidUntil } = req.body;
  const school = await School.updateBilling(req.params.id, { plan, paidUntil });
  res.json(school);
});

export default router;
