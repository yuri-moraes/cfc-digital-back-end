import authRouter from './auth.js';
import userRouter from './users.js';
import vehiclesRouter from './vehicles.js';
import notificationsRouter from './notifications.js';
import cronRouter from './cron.js';
import instructorsRouter from './instructors.js';
import slotsRouter from './slots.js';
import lessonSlotsRouter from './lessonSlots.js';
import examResultsRouter from './examResults.js';
import platformRouter from './platform.js';

export const mountRoutes = (app) => {
  app.use('/api/auth', authRouter);
  app.use('/api/users', userRouter);
  app.use('/api/vehicles', vehiclesRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/cron', cronRouter);
  app.use('/api/instructors', instructorsRouter);
  app.use('/api/slots', slotsRouter);
  app.use('/api/lesson-slots', lessonSlotsRouter);
  app.use('/api/exam-results', examResultsRouter);
  app.use('/api/platform', platformRouter);
};
