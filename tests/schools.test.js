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
