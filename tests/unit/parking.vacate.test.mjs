import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../../src/config/db.js';
import { vacateBooking, cancelBooking } from '../../src/modules/parking/parking.service.js';

const HOUR_MS = 60 * 60 * 1000;

function makeBooking(overrides = {}) {
  const now = Date.now();
  const bookingDate = new Date(now - HOUR_MS);
  const endAt = new Date(now + 2 * HOUR_MS);
  return {
    id: 'bk_1',
    slotId: 'slot_1',
    userId: 'driver_1',
    vehicleType: 'car',
    bookingDate,
    durationHours: 3,
    planType: 'hourly',
    planCount: 3,
    discountPercent: 0,
    originalAmount: 150,
    pricePerHour: 50,
    totalAmount: 150,
    extensionAmount: 0,
    extendedHours: 0,
    endAt,
    status: 'CONFIRMED',
    vacatedAt: null,
    vacatedBy: null,
    createdAt: bookingDate,
    slot: {
      id: 'slot_1',
      ownerId: 'owner_1',
      title: 'Hitech Garage',
      address: 'Madhapur, Hyderabad',
      latitude: 17.44,
      longitude: 78.38,
      images: [],
      owner: { id: 'owner_1', displayName: 'Host One', phone: '' },
    },
    user: { id: 'driver_1', displayName: 'Driver One' },
    extensions: [],
    ...overrides,
  };
}

function mockTxWith(bookingRow) {
  let updatedArgs = null;
  const tx = {
    $queryRaw: async () => [{ id: bookingRow?.slotId ?? 'slot_1' }],
    parkingBooking: {
      findUnique: async () => bookingRow,
      update: async (args) => {
        updatedArgs = args;
        return {
          ...bookingRow,
          ...args.data,
        };
      },
    },
  };
  const prevDesc = Object.getOwnPropertyDescriptor(prisma, '$transaction');
  Object.defineProperty(prisma, '$transaction', {
    configurable: true,
    writable: true,
    value: async (fn) => fn(tx),
  });
  return {
    restore: {
      mock: {
        restore: () => {
          if (prevDesc) {
            Object.defineProperty(prisma, '$transaction', prevDesc);
          } else {
            delete prisma.$transaction;
          }
        },
      },
    },
    getUpdatedArgs: () => updatedArgs,
  };
}

test('vacateBooking allows driver to vacate active booking early', async () => {
  const row = makeBooking();
  const { restore, getUpdatedArgs } = mockTxWith(row);
  try {
    const res = await vacateBooking('driver_1', 'bk_1');
    const args = getUpdatedArgs();
    assert.equal(args.data.status, 'COMPLETED');
    assert.equal(args.data.vacatedBy, 'driver');
    assert.ok(args.data.vacatedAt instanceof Date);

    assert.equal(res.status, 'completed');
    assert.equal(res.phase, 'vacated');
    assert.equal(res.isVacated, true);
    assert.equal(res.vacatedEarly, true);
    assert.equal(res.vacatedBy, 'driver');
    assert.equal(res.canVacate, false);
    assert.equal(res.canCancel, false);
  } finally {
    restore.mock.restore();
  }
});

test('vacateBooking allows slot owner to mark overdue booking vacated', async () => {
  const now = Date.now();
  const row = makeBooking({
    bookingDate: new Date(now - 3 * HOUR_MS),
    endAt: new Date(now - 30 * 60 * 1000),
  });
  const { restore, getUpdatedArgs } = mockTxWith(row);
  try {
    const res = await vacateBooking('owner_1', 'bk_1');
    const args = getUpdatedArgs();
    assert.equal(args.data.status, 'COMPLETED');
    assert.equal(args.data.vacatedBy, 'owner');
    assert.equal(res.isVacated, true);
    assert.equal(res.vacatedEarly, false);
    assert.equal(res.vacatedBy, 'owner');
  } finally {
    restore.mock.restore();
  }
});

test('vacateBooking rejects unrelated user with 404', async () => {
  const row = makeBooking();
  const { restore } = mockTxWith(row);
  try {
    await assert.rejects(
      () => vacateBooking('stranger_99', 'bk_1'),
      (err) => err.statusCode === 404
    );
  } finally {
    restore.mock.restore();
  }
});

test('vacateBooking rejects upcoming booking before start time unless manual', async () => {
  const now = Date.now();
  const row = makeBooking({
    bookingDate: new Date(now + HOUR_MS),
    endAt: new Date(now + 3 * HOUR_MS),
  });
  const { restore } = mockTxWith(row);
  try {
    await assert.rejects(
      () => vacateBooking('driver_1', 'bk_1'),
      (err) => err.statusCode === 400 && /not started yet/i.test(err.message)
    );
  } finally {
    restore.mock.restore();
  }
});

test('vacateBooking allows driver and owner manual emergency vacate on upcoming bookings', async () => {
  const now = Date.now();
  const row = makeBooking({
    bookingDate: new Date(now + HOUR_MS),
    endAt: new Date(now + 3 * HOUR_MS),
  });
  const driverMock = mockTxWith(row);
  try {
    const res = await vacateBooking('driver_1', 'bk_1', { manual: true });
    assert.equal(res.status, 'completed');
    assert.equal(res.isVacated, true);
    assert.equal(res.vacatedBy, 'driver');
  } finally {
    driverMock.restore.mock.restore();
  }

  const ownerMock = mockTxWith(row);
  try {
    const res = await vacateBooking('owner_1', 'bk_1', { manual: true });
    assert.equal(res.status, 'completed');
    assert.equal(res.isVacated, true);
    assert.equal(res.vacatedBy, 'owner');
  } finally {
    ownerMock.restore.mock.restore();
  }
});

test('vacateBooking rejects already vacated booking', async () => {
  const row = makeBooking({
    status: 'COMPLETED',
    vacatedAt: new Date(Date.now() - 5 * 60 * 1000),
    vacatedBy: 'driver',
  });
  const { restore } = mockTxWith(row);
  try {
    await assert.rejects(
      () => vacateBooking('driver_1', 'bk_1'),
      (err) => err.statusCode === 400 && /already been vacated/i.test(err.message)
    );
  } finally {
    restore.mock.restore();
  }
});

test('cancelBooking rejects already-started booking and directs to vacate', async () => {
  const row = makeBooking();
  const prevFindUnique = prisma.parkingBooking.findUnique;
  prisma.parkingBooking.findUnique = async () => row;
  try {
    await assert.rejects(
      () => cancelBooking('driver_1', 'bk_1'),
      (err) => err.statusCode === 400 && /vacate/i.test(err.message)
    );
  } finally {
    prisma.parkingBooking.findUnique = prevFindUnique;
  }
});
