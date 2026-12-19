import test from 'node:test';
import assert from 'node:assert/strict';
import { scheduleDetails, findSchedule } from '../src/modules/user/recurringSchedule.js';

const row = {
  id: 'schedule-1', driver: { userId: 'driver', user: { displayName: 'Test' } },
  vehicle: { vehicleType: 'CAR', registrationNumber: 'PRIVATE' },
  startLocationName: 'Start', endLocationName: 'End', departureTime: '08:00',
  daysOfWeek: '["Mon","Thu"]', totalSeats: 2,
};

test('search and details use the same public schedule', async () => {
  const details = await findSchedule({ recurringRide: { findFirst: async ({ where }) => {
    assert.equal(where.id, row.id);
    assert.equal(where.isActive, true);
    assert.ok(where.endDate.gte instanceof Date);
    return row;
  } } }, row.id);
  assert.deepEqual(details, scheduleDetails(row));
  assert.equal(details.date, 'Recurring (Mon, Thu)');
  assert.equal(details.scheduleOnly, true);
  assert.notEqual(details.status, 'available');
  assert.ok(!JSON.stringify(details).includes('PRIVATE'));
});

test('missing schedules do not replace other kinds of rides', async () => {
  assert.equal(await findSchedule({ recurringRide: { findFirst: async () => null } }, 'missing'), null);
  assert.equal(scheduleDetails({ ...row, daysOfWeek: 'invalid' }).date, 'Recurring schedule');
});
