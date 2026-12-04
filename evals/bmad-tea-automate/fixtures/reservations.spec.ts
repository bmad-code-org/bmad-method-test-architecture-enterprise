import { expect, test } from '@playwright/test';

test('AC-1 reserves an available locker', async ({ request }) => {
  const response = await request.post('/reservations', {
    data: { locker: 'A12', member: 'M24' },
  });
  expect(response.status()).toBe(201);
});

test("AC-2 AC-9 records the member's communication choice", async ({ request }) => {
  const response = await request.post('/reservations', {
    data: { locker: 'A13', member: 'M24', channel: 'email' },
  });
  expect((await response.json()).channel).toBe('email');
});
