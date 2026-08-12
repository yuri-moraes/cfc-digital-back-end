import { initPool, query } from './pool.js';
import { hashPassword } from '../utils/passwordHash.js';
import { USER_ROLES, DEFAULT_SCHOOL_ID } from '../constants.js';
import { School } from '../models/School.js';

const DEMO_USERS = [
  { email: 'admin@cfc.com', password: '123456', name: 'Admin', role: USER_ROLES.ADMIN, schoolId: DEFAULT_SCHOOL_ID },
  { email: 'instrutor@cfc.com', password: '123456', name: 'Instrutor', role: USER_ROLES.INSTRUCTOR, schoolId: DEFAULT_SCHOOL_ID },
  { email: 'aluno@cfc.com', password: '123456', name: 'Aluno', role: USER_ROLES.STUDENT, schoolId: DEFAULT_SCHOOL_ID },
];

const seed = async () => {
  initPool();

  let secondSchoolId;
  const existingSchool = await query('SELECT id FROM schools WHERE name = $1', ['Autoescola Exemplo 2']);
  if (existingSchool.rows.length > 0) {
    secondSchoolId = existingSchool.rows[0].id;
    console.log('✓ Autoescola Exemplo 2 already exists, skipping creation');
  } else {
    const secondSchool = await School.create('Autoescola Exemplo 2');
    secondSchoolId = secondSchool.id;
    console.log(`✓ Created second school: ${secondSchool.name}`);
  }

  const allDemoUsers = [
    ...DEMO_USERS,
    { email: 'admin2@cfc.com', password: '123456', name: 'Admin 2', role: USER_ROLES.ADMIN, schoolId: secondSchoolId },
    { email: 'instrutor2@cfc.com', password: '123456', name: 'Instrutor 2', role: USER_ROLES.INSTRUCTOR, schoolId: secondSchoolId },
    { email: 'aluno2@cfc.com', password: '123456', name: 'Aluno 2', role: USER_ROLES.STUDENT, schoolId: secondSchoolId },
  ];

  for (const { email, password, name, role, schoolId } of allDemoUsers) {
    const existing = await query('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [email]);
    if (existing.rows.length > 0) {
      console.log(`✓ ${email} already exists, skipping`);
      continue;
    }

    const passwordHash = await hashPassword(password);
    await query(
      'INSERT INTO users (email, password_hash, name, role, school_id) VALUES ($1, $2, $3, $4, $5)',
      [email, passwordHash, name, role, schoolId]
    );
    console.log(`✓ Created ${role} user: ${email} (school ${schoolId})`);
  }

  console.log('Seed complete');
};

seed().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1) });
