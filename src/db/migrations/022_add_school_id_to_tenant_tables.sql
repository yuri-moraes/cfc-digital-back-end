-- users
ALTER TABLE users ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE users SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE users ALTER COLUMN school_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_school ON users(school_id);

-- vehicles
ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE vehicles SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE vehicles ALTER COLUMN school_id SET NOT NULL;
ALTER TABLE vehicles DROP CONSTRAINT IF EXISTS vehicles_plate_key;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'vehicles_school_plate_unique'
  ) THEN
    ALTER TABLE vehicles ADD CONSTRAINT vehicles_school_plate_unique UNIQUE (school_id, plate);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_vehicles_school ON vehicles(school_id);

-- instructor_vehicles
ALTER TABLE instructor_vehicles ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE instructor_vehicles SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE instructor_vehicles ALTER COLUMN school_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_instructor_vehicles_school ON instructor_vehicles(school_id);

-- instructor_availability
ALTER TABLE instructor_availability ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE instructor_availability SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE instructor_availability ALTER COLUMN school_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_instructor_availability_school ON instructor_availability(school_id);

-- lesson_slots
ALTER TABLE lesson_slots ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE lesson_slots SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE lesson_slots ALTER COLUMN school_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_lesson_slots_school ON lesson_slots(school_id);

-- exam_results
ALTER TABLE exam_results ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE exam_results SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE exam_results ALTER COLUMN school_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_exam_results_school ON exam_results(school_id);

-- notifications
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE notifications SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE notifications ALTER COLUMN school_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_school ON notifications(school_id);

-- notification_preferences
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS school_id UUID REFERENCES schools(id);
UPDATE notification_preferences SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
ALTER TABLE notification_preferences ALTER COLUMN school_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notification_preferences_school ON notification_preferences(school_id);
