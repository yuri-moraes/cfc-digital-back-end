import { School } from '../src/models/School.js';

test('School.create - creates a school', async () => {
  const school = await School.create('Autoescola Teste');
  expect(school.id).toBeDefined();
  expect(school.name).toBe('Autoescola Teste');
});

test('School.create - rejects empty name', async () => {
  await expect(School.create('')).rejects.toMatchObject({ statusCode: 400 });
});

test('School.findById - returns school', async () => {
  const created = await School.create('Autoescola X');
  const found = await School.findById(created.id);
  expect(found.name).toBe('Autoescola X');
});

test('School.findById - throws NotFoundError for unknown id', async () => {
  await expect(
    School.findById('00000000-0000-0000-0000-999999999999')
  ).rejects.toMatchObject({ statusCode: 404 });
});

test('School.list - includes plan, paid_until and computed status', async () => {
  const school = await School.create('Autoescola Lista');
  const list = await School.list();
  const found = list.find((s) => s.id === school.id);
  expect(found).toBeDefined();
  expect(found.plan).toBeNull();
  expect(found.paid_until).toBeNull();
  expect(found.status).toBe('unrestricted');
});

test('School.createWithAdmin - creates a school and its first admin atomically', async () => {
  const { school, admin } = await School.createWithAdmin({
    name: 'Autoescola Nova',
    adminEmail: 'admin@nova.com',
    adminPassword: 'Pass123!',
    adminName: 'Admin Nova',
  });
  expect(school.id).toBeDefined();
  expect(admin.school_id).toBe(school.id);
  expect(admin.role).toBe('ADMIN');
  expect(admin.email).toBe('admin@nova.com');

  const { User } = await import('../src/models/User.js');
  const found = await User.findById(admin.id, school.id);
  expect(found.id).toBe(admin.id);
});

test('School.createWithAdmin - rejects duplicate admin email', async () => {
  await School.createWithAdmin({
    name: 'Autoescola A',
    adminEmail: 'dup@test.com',
    adminPassword: 'Pass123!',
    adminName: 'Admin A',
  });
  await expect(
    School.createWithAdmin({
      name: 'Autoescola B',
      adminEmail: 'dup@test.com',
      adminPassword: 'Pass123!',
      adminName: 'Admin B',
    })
  ).rejects.toMatchObject({ statusCode: 409 });
});

test('School.updateBilling - sets plan and paid_until', async () => {
  const school = await School.create('Autoescola Billing');
  const updated = await School.updateBilling(school.id, { plan: 'mensal', paidUntil: '2099-01-01' });
  expect(updated.plan).toBe('mensal');
  expect(updated.paid_until).toBe('2099-01-01');
});

test('School.updateBilling - omitting a field leaves it unchanged', async () => {
  const school = await School.create('Autoescola Parcial');
  await School.updateBilling(school.id, { plan: 'mensal', paidUntil: '2099-01-01' });
  const updated = await School.updateBilling(school.id, { plan: 'anual' });
  expect(updated.plan).toBe('anual');
  expect(updated.paid_until).toBe('2099-01-01');
});

test('School.updateBilling - explicit null paidUntil clears it', async () => {
  const school = await School.create('Autoescola Clear');
  await School.updateBilling(school.id, { plan: 'mensal', paidUntil: '2099-01-01' });
  const updated = await School.updateBilling(school.id, { paidUntil: null });
  expect(updated.paid_until).toBeNull();
  expect(updated.plan).toBe('mensal');
});

test('School.updateBilling - rejects a malformed paidUntil', async () => {
  const school = await School.create('Autoescola Invalida');
  await expect(
    School.updateBilling(school.id, { paidUntil: 'not-a-date' })
  ).rejects.toMatchObject({ statusCode: 400 });
});

test('School.updateBilling - rejects a paidUntil that is not a real calendar date', async () => {
  const school = await School.create('Autoescola Data Invalida');
  await expect(
    School.updateBilling(school.id, { paidUntil: '2026-02-30' })
  ).rejects.toMatchObject({ statusCode: 400 });
});

test('School.updateBilling - rejects a plan longer than 50 characters', async () => {
  const school = await School.create('Autoescola Plano Longo');
  await expect(
    School.updateBilling(school.id, { plan: 'a'.repeat(51) })
  ).rejects.toMatchObject({ statusCode: 400 });
});

test('School.updateBilling - accepts a valid plan and paidUntil', async () => {
  const school = await School.create('Autoescola Plano Valido');
  const updated = await School.updateBilling(school.id, { plan: 'anual', paidUntil: '2099-12-31' });
  expect(updated.plan).toBe('anual');
  expect(updated.paid_until).toBe('2099-12-31');
});
