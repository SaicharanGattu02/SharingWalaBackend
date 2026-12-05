import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../../src/config/db.js';
import {
  acceptBooking,
  bookSlot,
  cancelBooking,
  rejectBooking,
} from '../../src/modules/parking/parking.service.js';

const HOUR_MS = 60 * 60 * 1000;

function makeSlot(overrides = {}) {
  return {
    id: 'slot_1',
    ownerId: 'owner_1',
    title: 'Hitech Garage',
    address: 'Madhapur, Hyderabad',
    latitude: 17.44,
    longitude: 78.38,
    vehicleTypes: ['car', 'bike'],
    pricePerHour: 50,
    allowWeekly: true,
    weeklyDiscountPercent: 15,
    allowMonthly: true,
    monthlyDiscountPercent: 25,
    images: [],
    description: '',
    isAvailable: true,
    createdAt: new Date(),
    owner: { id: 'owner_1', displayName: 'Host One', avatarUrl: null, phone: '' },
    ...overrides,
  };
}

function makePendingRow(overrides = {}) {
  const now = Date.now();
  const bookingDate = new Date(now + HOUR_MS);
  const endAt = new Date(now + 3 * HOUR_MS);
  return {
    id: 'bk_req_1',
    slotId: 'slot_1',
    userId: 'driver_1',
    vehicleType: 'car',
    bookingDate,
    durationHours: 2,
    planType: 'hourly',
    planCount: 2,
    discountPercent: 0,
    originalAmount: 100,
    pricePerHour: 50,
    totalAmount: 100,
    extensionAmount: 0,
    extendedHours: 0,
    endAt,
    status: 'PENDING',
    vacatedAt: null,
    vacatedBy: null,
    acceptedAt: null,
    rejectedAt: null,
    rejectedReason: null,
    createdAt: new Date(now),
    slot: makeSlot(),
    user: {
      id: 'driver_1',
      displayName: 'Driver One',
      avatarUrl: null,
      parkingKyc: { status: 'APPROVED' },
    },
    extensions: [],
    ...overrides,
  };
}

function mockTransaction(tx) {
  const prevDesc = Object.getOwnPropertyDescriptor(prisma, '$transaction');
  Object.defineProperty(prisma, '$transaction', {
    configurable: true,
    writable: true,
    value: async (fn) => fn(tx),
  });
  return () => {
    if (prevDesc) Object.defineProperty(prisma, '$transaction', prevDesc);
    else delete prisma.$transaction;
  };
}

test('bookSlot creates a PENDING request awaiting host acceptance', async () => {
  const now = Date.now();
  const slot = makeSlot();
  let createdData = null;

  const restore = mockTransaction({
    $queryRaw: async () => [{ id: slot.id }],
    user: {
      findUnique: async () => ({
        id: 'driver_1',
        phoneVerifiedAt: new Date(),
        parkingKyc: { status: 'APPROVED', rejectedReason: null },
      }),
    },
    parkingSlot: {
      findUnique: async () => slot,
    },
    parkingBooking: {
      findMany: async () => [],
      create: async ({ data }) => {
        createdData = data;
        return makePendingRow({ ...data, status: data.status });
      },
    },
  });

  try {
    const res = await bookSlot('driver_1', {
      slotId: slot.id,
      vehicleType: 'car',
      bookingDate: new Date(now + 2 * HOUR_MS).toISOString(),
      durationHours: 2,
    });
    assert.equal(createdData.status, 'PENDING');
    assert.equal(res.status, 'pending');
    assert.equal(res.phase, 'pending');
    assert.equal(res.canAccept, true);
    assert.equal(res.canReject, true);
    assert.equal(res.canCancel, true);
    assert.equal(res.canVacate, false);
  } finally {
    restore();
  }
});

test('acceptBooking moves PENDING request to CONFIRMED when owner approves', async () => {
  const row = makePendingRow();
  let updatedData = null;
  const restore = mockTransaction({
    $queryRaw: async () => [{ id: row.slotId }],
    parkingBooking: {
      findUnique: async () => row,
      findMany: async () => [],
      update: async ({ data }) => {
        updatedData = data;
        return { ...row, ...data };
      },
    },
  });

  try {
    const res = await acceptBooking('owner_1', row.id);
    assert.equal(updatedData.status, 'CONFIRMED');
    assert.ok(updatedData.acceptedAt instanceof Date);
    assert.equal(res.status, 'confirmed');
    assert.equal(res.canAccept, false);
    assert.equal(res.canReject, false);
  } finally {
    restore();
  }
});

test('acceptBooking rejects non-owner with 404 and overlapping bookings with 409', async () => {
  const row = makePendingRow();
  const restoreNonOwner = mockTransaction({
    $queryRaw: async () => [{ id: row.slotId }],
    parkingBooking: { findUnique: async () => row },
  });
  try {
    await assert.rejects(
      () => acceptBooking('stranger_1', row.id),
      (err) => err.statusCode === 404
    );
  } finally {
    restoreNonOwner();
  }

  const restoreOverlap = mockTransaction({
    $queryRaw: async () => [{ id: row.slotId }],
    parkingBooking: {
      findUnique: async () => row,
      findMany: async () => [
        {
          id: 'other_confirmed',
          bookingDate: row.bookingDate,
          endAt: row.endAt,
          durationHours: 2,
        },
      ],
    },
  });
  try {
    await assert.rejects(
      () => acceptBooking('owner_1', row.id),
      (err) => err.statusCode === 409
    );
  } finally {
    restoreOverlap();
  }
});

test('rejectBooking moves PENDING request to REJECTED with optional reason', async () => {
  const row = makePendingRow();
  let updatedData = null;
  const restore = mockTransaction({
    parkingBooking: {
      findUnique: async () => row,
      update: async ({ data }) => {
        updatedData = data;
        return { ...row, ...data };
      },
    },
  });

  try {
    const res = await rejectBooking('owner_1', row.id, { reason: 'Maintenance work' });
    assert.equal(updatedData.status, 'REJECTED');
    assert.equal(updatedData.rejectedReason, 'Maintenance work');
    assert.equal(res.status, 'rejected');
    assert.equal(res.rejectedReason, 'Maintenance work');
    assert.equal(res.canAccept, false);
  } finally {
    restore();
  }
});

test('cancelBooking lets driver withdraw an unapproved PENDING request even near/past start', async () => {
  const now = Date.now();
  const row = makePendingRow({ bookingDate: new Date(now - 5 * 60 * 1000) });
  const prevFind = prisma.parkingBooking.findUnique;
  const prevUpdate = prisma.parkingBooking.update;
  prisma.parkingBooking.findUnique = async () => row;
  prisma.parkingBooking.update = async ({ data }) => ({ ...row, ...data });

  try {
    const res = await cancelBooking('driver_1', row.id);
    assert.equal(res.status, 'cancelled');
  } finally {
    prisma.parkingBooking.findUnique = prevFind;
    prisma.parkingBooking.update = prevUpdate;
  }
});
