// Integration tests for ride / chat / auth security and concurrency fixes.
//
// Runs against a RUNNING backend and its database. Both must be local, throwaway
// instances: the suite creates and deletes its own fixture rows (usernames start
// with "itest_") and refuses to run if TEST_DATABASE_URL is not on localhost.
//
//   TEST_API_URL=http://127.0.0.1:5055/api/v1 \
//   TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/sw_test \
//   TEST_JWT_SECRET=<the server's JWT_SECRET> \
//   npm run test:integration
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const jwt = require('jsonwebtoken');
const { PrismaClient } = require('@prisma/client');

const API = process.env.TEST_API_URL;
const DB = process.env.TEST_DATABASE_URL;
const SECRET = process.env.TEST_JWT_SECRET;
const enabled = Boolean(API && DB && SECRET);
if (enabled && !/@(127\.0\.0\.1|localhost)[:/]/.test(DB)) {
  throw new Error('Refusing to run: TEST_DATABASE_URL must point at a local throwaway database.');
}
const opts = { skip: enabled ? false : 'set TEST_API_URL, TEST_DATABASE_URL and TEST_JWT_SECRET' };

const prisma = enabled ? new PrismaClient({ datasources: { db: { url: DB } } }) : null;
const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 24);
const tag = uid().slice(0, 6);
const users = {};
const created = { users: [], rides: [], convs: [] };

const tokenFor = (u) => jwt.sign({ userId: u.id }, SECRET, { expiresIn: '10m' });
async function call(method, path, user, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (user) headers.Authorization = `Bearer ${tokenFor(user)}`;
  const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, body: json };
}

async function mkUser(name, gender = 'MALE') {
  const u = await prisma.user.create({
    data: {
      id: uid(), uuid: crypto.randomUUID(), username: `itest_${tag}_${name}`, displayName: `ITest ${name}`,
      phone: `+918${String(crypto.randomInt(0, 1e9)).padStart(9, '0')}`,
      passwordHash: 'x', gender, status: 'ACTIVE',
    },
  });
  created.users.push(u.id);
  return u;
}

async function mkDriver(name) {
  const u = await mkUser(name);
  const d = await prisma.driverProfile.create({
    data: { userId: u.id, licenseNumber: `TS${tag}${name}`.slice(0, 20), licenseExpiryDate: new Date('2031-01-01'), verificationStatus: 'APPROVED' },
  });
  const v = await prisma.vehicle.create({
    data: {
      uuid: crypto.randomUUID(), driverId: d.id, vehicleType: 'CAR', registrationNumber: `IT${tag}${name}`.slice(0, 20).toUpperCase(),
      make: 'Maruti', model: 'Swift', year: 2022, color: 'White', seatCapacity: 4, status: 'APPROVED',
    },
  });
  return { ...u, driverProfileId: d.id, vehicleId: v.id };
}

async function mkRide(driver, { seats = 1, womenOnly = false, status = 'PUBLISHED' } = {}) {
  const dep = new Date(Date.now() + 3 * 3600e3);
  const r = await prisma.ride.create({
    data: {
      uuid: crypto.randomUUID(), driverId: driver.driverProfileId, vehicleId: driver.vehicleId,
      departureAt: dep, estimatedArrivalAt: new Date(dep.getTime() + 45 * 60e3), totalSeats: seats, availableSeats: seats,
      startLocationName: 'Gachibowli', startLat: 17.44, startLng: 78.35, endLocationName: 'Ameerpet', endLat: 17.4375, endLng: 78.4482,
      status, womenOnly,
      stops: {
        create: [
          { stopType: 'START', name: 'Gachibowli', latitude: 17.44, longitude: 78.35, sequence: 0, estimatedArrivalAt: dep },
          { stopType: 'END', name: 'Ameerpet', latitude: 17.4375, longitude: 78.4482, sequence: 1, estimatedArrivalAt: dep },
        ],
      },
      pricing: { create: { pricingType: 'COST_SHARING', distanceKm: 18, totalCost: 320, costPerSeat: 80 } },
    },
  });
  created.rides.push(r.id);
  return r;
}

before(async () => {
  if (!enabled) return;
  users.driver = await mkDriver('drv');
  users.p1 = await mkUser('p1');
  users.p2 = await mkUser('p2');
  users.woman = await mkUser('w1', 'FEMALE');
  users.outsider = await mkUser('out');
});

after(async () => {
  if (!enabled) return;
  const ids = created.users;
  const rides = created.rides;
  const steps = [
    () => prisma.rating.deleteMany({ where: { OR: [{ fromUserId: { in: ids } }, { toUserId: { in: ids } }] } }),
    () => prisma.chatMessage.deleteMany({ where: { OR: [{ senderId: { in: ids } }, { conversationId: { in: created.convs } }] } }),
    () => prisma.conversationParticipant.deleteMany({ where: { userId: { in: ids } } }),
    () => prisma.conversation.deleteMany({ where: { id: { in: created.convs } } }),
    () => prisma.booking.deleteMany({ where: { OR: [{ rideId: { in: rides } }, { passengerId: { in: ids } }] } }),
    () => prisma.rideStop.deleteMany({ where: { rideId: { in: rides } } }),
    () => prisma.ridePricing.deleteMany({ where: { rideId: { in: rides } } }),
    () => prisma.ride.deleteMany({ where: { id: { in: rides } } }),
    () => prisma.vehicle.deleteMany({ where: { driver: { userId: { in: ids } } } }),
    () => prisma.driverProfile.deleteMany({ where: { userId: { in: ids } } }),
    () => prisma.notification.deleteMany({ where: { userId: { in: ids } } }),
    () => prisma.userDevice.deleteMany({ where: { userId: { in: ids } } }),
    () => prisma.user.deleteMany({ where: { id: { in: ids } } }),
  ];
  for (const s of steps) await s().catch((e) => console.warn('cleanup:', e.message));
  await prisma.$disconnect();
});

// ---------------------------------------------------------------- contract
test('success responses keep the legacy envelope', opts, async () => {
  const r = await call('GET', '/user/profile', users.p1);
  assert.equal(r.status, 200);
  for (const k of ['statusCode', 'data', 'message', 'success']) assert.ok(k in r.body, `missing ${k}`);
});

test('errors keep legacy fields and add error.code', opts, async () => {
  const r = await call('GET', '/user/profile', null);
  assert.equal(r.status, 401);
  assert.equal(r.body.success, false);
  assert.equal(r.body.statusCode, 401);
  assert.equal(typeof r.body.message, 'string');
  assert.equal(r.body.error?.code, r.body.code);
  assert.ok(!('stack' in r.body), 'no stack trace outside development');
});

test('out-of-range coordinates are rejected with VALIDATION_ERROR', opts, async () => {
  const r = await call('GET', '/user/rides/search?originLat=123&originLng=78', users.p1);
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, 'VALIDATION_ERROR');
  assert.ok(Array.isArray(r.body.error.details));
});

// ---------------------------------------------------------------- ride ownership (IDOR)
test('a non-driver cannot start, complete or list passengers of a ride', opts, async () => {
  const ride = await mkRide(users.driver, { seats: 2 });
  for (const [m, p] of [['POST', `/rider/rides/${ride.id}/start`], ['POST', `/rider/rides/${ride.id}/complete`], ['GET', `/rider/rides/${ride.id}/passengers`]]) {
    const r = await call(m, p, users.outsider);
    assert.equal(r.status, 404, `${m} ${p} -> ${r.status}`);
  }
  const fresh = await prisma.ride.findUnique({ where: { id: ride.id } });
  assert.equal(fresh.status, 'PUBLISHED', 'ride untouched');
});

test('ownership errors are 404, never 403 (released apps treat 403 as "account inactive")', opts, async () => {
  const ride = await mkRide(users.driver, { seats: 2 });
  const req = await call('POST', `/user/rides/${ride.id}/request-seat`, users.p1, { seats: 1 });
  const respond = await call('POST', `/rider/requests/${req.body.data.bookingId}/respond`, users.outsider, { action: 'ACCEPT' });
  assert.equal(respond.status, 404);
  const cancel = await call('POST', `/rider/rides/${ride.id}/cancel`, users.outsider);
  assert.equal(cancel.status, 404);
  const del = await call('DELETE', `/rider/rides/${ride.id}`, users.outsider);
  assert.equal(del.status, 404);
  const fresh = await prisma.ride.findUnique({ where: { id: ride.id } });
  assert.equal(fresh.status, 'PUBLISHED', 'ride untouched');
  assert.equal(await prisma.booking.count({ where: { rideId: ride.id, status: 'PENDING' } }), 1, 'request untouched');
});

test('unknown ride id returns 404 instead of a fake success', opts, async () => {
  const r = await call('POST', '/rider/rides/does_not_exist_123/start', users.driver);
  assert.equal(r.status, 404);
});

test('status endpoint rejects invented statuses', opts, async () => {
  const ride = await mkRide(users.driver);
  const r = await call('PATCH', `/rider/rides/${ride.id}/status`, users.driver, { status: 'HACKED' });
  assert.equal(r.status, 400);
});

// ---------------------------------------------------------------- privacy
test('ride details hide passenger requests from non-hosts and ignore ?userId', opts, async () => {
  const ride = await mkRide(users.driver, { seats: 3 });
  const req = await call('POST', `/user/rides/${ride.id}/request-seat`, users.p1, { seats: 1 });
  assert.equal(req.status, 201);

  const anon = await call('GET', `/user/rides/${ride.id}?userId=${users.p1.id}`, null);
  assert.equal(anon.status, 200);
  assert.deepEqual(anon.body.data.passengerRequests, []);
  assert.equal(anon.body.data.userBooking, null, 'query userId must not impersonate');
  assert.ok(!JSON.stringify(anon.body).includes(users.p1.phone), 'no passenger phone in public payload');

  const host = await call('GET', `/user/rides/${ride.id}`, users.driver);
  assert.equal(host.body.data.passengerRequests.length, 1);

  const search = await call('GET', '/user/rides/search?origin=Gachibowli&destination=Ameerpet', users.outsider);
  assert.equal(search.status, 200);
  assert.ok(!JSON.stringify(search.body).includes(users.p1.phone), 'no passenger phone in search');
  assert.ok(!JSON.stringify(search.body).includes('passwordHash'));
});

test('live tracking is only visible to ride members', opts, async () => {
  const ride = await mkRide(users.driver, { seats: 2 });
  const r = await call('GET', `/user/rides/${ride.id}/active`, users.outsider);
  assert.equal(r.status, 404);
  const d = await call('GET', `/user/rides/${ride.id}/active`, users.driver);
  assert.equal(d.status, 200);
});

// ---------------------------------------------------------------- booking rules + concurrency
test('women-only rides reject male passengers, accept female ones', opts, async () => {
  const ride = await mkRide(users.driver, { seats: 2, womenOnly: true });
  const m = await call('POST', `/user/rides/${ride.id}/request-seat`, users.p2, { seats: 1 });
  assert.equal(m.status, 400);
  assert.equal(m.body.code, 'WOMEN_ONLY_RIDE');
  const w = await call('POST', `/user/rides/${ride.id}/request-seat`, users.woman, { seats: 1 });
  assert.equal(w.status, 201);
});

test('cannot request a seat on a cancelled ride', opts, async () => {
  const ride = await mkRide(users.driver, { status: 'CANCELLED' });
  const r = await call('POST', `/user/rides/${ride.id}/request-seat`, users.p1, { seats: 1 });
  assert.equal(r.status, 400);
});

test('duplicate concurrent seat requests create one booking', opts, async () => {
  const ride = await mkRide(users.driver, { seats: 3 });
  const rs = await Promise.all(Array.from({ length: 5 }, () => call('POST', `/user/rides/${ride.id}/request-seat`, users.p2, { seats: 1 })));
  assert.ok(rs.every((r) => r.status === 201), rs.map((r) => r.status).join(','));
  const n = await prisma.booking.count({ where: { rideId: ride.id, passengerId: users.p2.id, status: { in: ['PENDING', 'ACCEPTED'] } } });
  assert.equal(n, 1);
});

test('two concurrent accepts for the last seat: exactly one wins, no overbooking', opts, async () => {
  const ride = await mkRide(users.driver, { seats: 1 });
  const a = await call('POST', `/user/rides/${ride.id}/request-seat`, users.p1, { seats: 1 });
  const b = await call('POST', `/user/rides/${ride.id}/request-seat`, users.p2, { seats: 1 });
  const [ra, rb] = await Promise.all([
    call('POST', `/rider/requests/${a.body.data.bookingId}/respond`, users.driver, { action: 'ACCEPT' }),
    call('POST', `/rider/requests/${b.body.data.bookingId}/respond`, users.driver, { action: 'ACCEPT' }),
  ]);
  const codes = [ra.status, rb.status].sort();
  assert.deepEqual(codes, [200, 409], `got ${codes}`);
  const fresh = await prisma.ride.findUnique({ where: { id: ride.id } });
  assert.equal(fresh.availableSeats, 0);
  assert.equal(fresh.status, 'FULL');
  assert.equal(await prisma.booking.count({ where: { rideId: ride.id, status: 'ACCEPTED' } }), 1);
});

test('double-tapping accept on one booking takes the seat once', opts, async () => {
  const ride = await mkRide(users.driver, { seats: 3 });
  const a = await call('POST', `/user/rides/${ride.id}/request-seat`, users.p1, { seats: 1 });
  const rs = await Promise.all(Array.from({ length: 4 }, () =>
    call('POST', `/rider/requests/${a.body.data.bookingId}/respond`, users.driver, { action: 'ACCEPT' })));
  assert.equal(rs.filter((r) => r.status === 200).length >= 1, true);
  const fresh = await prisma.ride.findUnique({ where: { id: ride.id } });
  assert.equal(fresh.availableSeats, 2, 'decremented exactly once');
});

test('concurrent completes count the ride once', opts, async () => {
  const ride = await mkRide(users.driver, { seats: 2 });
  const before = await prisma.driverProfile.findUnique({ where: { id: users.driver.driverProfileId } });
  const rs = await Promise.all(Array.from({ length: 3 }, () => call('POST', `/rider/rides/${ride.id}/complete`, users.driver)));
  assert.ok(rs.some((r) => r.status === 200), rs.map((r) => r.status).join(','));
  const afterP = await prisma.driverProfile.findUnique({ where: { id: users.driver.driverProfileId } });
  assert.equal(afterP.totalRidesOffered, before.totalRidesOffered + 1);
});

// ---------------------------------------------------------------- ratings
test('only completed ride members can rate', opts, async () => {
  const ride = await mkRide(users.driver, { seats: 2 });
  const out = await call('POST', `/user/rides/${ride.id}/feedback`, users.outsider, { rating: 1 });
  assert.equal(out.status, 400);
  assert.equal(out.body.code, 'NOT_RIDE_MEMBER');

  const a = await call('POST', `/user/rides/${ride.id}/request-seat`, users.p1, { seats: 1 });
  await call('POST', `/rider/requests/${a.body.data.bookingId}/respond`, users.driver, { action: 'ACCEPT' });
  const early = await call('POST', `/user/rides/${ride.id}/feedback`, users.p1, { rating: 5 });
  assert.equal(early.status, 400);
  assert.equal(early.body.code, 'TRIP_NOT_COMPLETED');

  await call('POST', `/rider/rides/${ride.id}/complete`, users.driver);
  const ok = await call('POST', `/user/rides/${ride.id}/feedback`, users.p1, { rating: 5 });
  assert.ok([200, 201].includes(ok.status), `feedback ${ok.status} ${ok.body.message}`);
  assert.equal(ok.body.data.toUserId, users.driver.id);
});

// ---------------------------------------------------------------- KYC
test('adding a vehicle does not make an unverified user a driver', opts, async () => {
  const u = await mkUser('kyc');
  const v = await call('POST', '/rider/vehicles', u, { type: 'Car', name: 'Hyundai i20', numberPlate: `KY${tag}01`, color: 'Red', capacity: 4 });
  assert.ok([200, 201].includes(v.status), `vehicle ${v.status} ${v.body.message}`);
  const st = await call('GET', '/rider/status', u);
  assert.equal(st.body.data.verificationStatus, 'NOT_APPLIED');
  const p = await prisma.driverProfile.findUnique({ where: { userId: u.id } });
  assert.notEqual(p.verificationStatus, 'APPROVED');
});

// ---------------------------------------------------------------- chat
test("another user cannot read or move a private chat's messages", opts, async () => {
  const [a, b] = [users.p1.id, users.p2.id].sort();
  const convId = `direct_${a}_${b}`;
  created.convs.push(convId);
  await prisma.conversation.create({
    data: { id: convId, uuid: crypto.randomUUID(), type: 'DIRECT', participants: { create: [{ userId: a }, { userId: b }] } },
  });
  await prisma.chatMessage.create({ data: { conversationId: convId, senderId: a, content: 'private hello' } });

  const r = await call('GET', `/chat/conversations/${convId}/messages`, users.outsider);
  assert.equal(r.status, 404);
  assert.ok(!JSON.stringify(r.body).includes('private hello'));
  assert.equal(await prisma.chatMessage.count({ where: { conversationId: convId } }), 1, 'messages stay put');

  const own = await call('GET', `/chat/conversations/${convId}/messages`, users.p1);
  assert.equal(own.status, 200);
});

test('non-members cannot join a ride group chat', opts, async () => {
  const ride = await mkRide(users.driver, { seats: 2 });
  created.convs.push(`ride_group_${ride.id}`);
  const r = await call('GET', `/chat/conversations/ride_group_${ride.id}/messages`, users.outsider);
  assert.equal(r.status, 404);
  const d = await call('GET', `/chat/conversations/ride_group_${ride.id}/messages`, users.driver);
  assert.equal(d.status, 200);
});

// ---------------------------------------------------------------- admin / tokens
test('admin 2FA temp token is not an admin session', opts, async () => {
  const temp = jwt.sign({ adminId: 'any', email: 'a@b.c', action: 'ADMIN_OTP_2FA' }, SECRET, { expiresIn: '5m' });
  const res = await fetch(API + '/admin/dashboard/stats', { headers: { Authorization: `Bearer ${temp}` } });
  assert.equal(res.status, 403);
});

test('admin-style tokens are rejected on user routes with 401, not 500', opts, async () => {
  const t = jwt.sign({ adminId: 'x', isAdmin: true }, SECRET, { expiresIn: '5m' });
  const res = await fetch(API + '/user/profile', { headers: { Authorization: `Bearer ${t}` } });
  assert.equal(res.status, 401);
});
