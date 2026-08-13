import { School } from '../models/School.js';
import { PaymentRequiredError } from '../utils/errors.js';
import { USER_ROLES } from '../constants.js';

const EXEMPT_PREFIXES = ['/api/auth/logout'];

export const billingGate = async (req, res, next) => {
  try {
    if (EXEMPT_PREFIXES.some((prefix) => req.originalUrl.startsWith(prefix))) {
      return next();
    }
    if (req.user.role === USER_ROLES.PLATFORM_ADMIN) {
      return next();
    }

    const school = await School.findById(req.user.schoolId);
    if (school.paid_until) {
      const today = new Date().toISOString().slice(0, 10);
      if (school.paid_until < today) {
        throw new PaymentRequiredError('School subscription expired', school.paid_until);
      }
    }

    next();
  } catch (error) {
    next(error);
  }
};
