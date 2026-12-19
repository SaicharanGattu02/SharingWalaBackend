import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBookingSchema,
  createStaySchema,
  reviewSchema,
  searchStaysSchema,
  updateStaySchema,
} from '../../src/modules/homestay/homestay.validation.js';
import homestayRouter from '../../src/modules/homestay/homestay.routes.js';

const validStay = {
  title: 'Cosy room near Charminar',
  stayType: 'PRIVATE_ROOM',
  address: '12-3-45, Main Road, Hyderabad',
  city: 'Hyderabad',
  latitude: 17.36,
  longitude: 78.47,
  pricePerNight: 900,
  maxGuests: 2,
  bedrooms: 1,
  beds: 1,
  bathrooms: 1,
  images: ['/uploads/stay1.jpg'],
};

test('homestay: create needs a photo and a sane price', () => {
  assert.ok(createStaySchema.body.safeParse(validStay).success);
  assert.equal(createStaySchema.body.safeParse({ ...validStay, images: [] }).success, false);
  assert.equal(createStaySchema.body.safeParse({ ...validStay, pricePerNight: 10 }).success, false);
  assert.equal(createStaySchema.body.safeParse({ ...validStay, amenities: ['jacuzzi_on_moon'] }).success, false);
});

test('homestay: partial update keeps untouched fields out', () => {
  const parsed = updateStaySchema.body.parse({ pricePerNight: 1200 });
  assert.deepEqual(parsed, { pricePerNight: 1200 });
});

test('homestay: booking dates must be YYYY-MM-DD', () => {
  const ok = { stayId: 'x', checkIn: '2027-01-10', checkOut: '2027-01-12', guests: 2 };
  assert.ok(createBookingSchema.body.safeParse(ok).success);
  assert.equal(createBookingSchema.body.safeParse({ ...ok, checkIn: '10/01/2027' }).success, false);
  assert.equal(createBookingSchema.body.safeParse({ ...ok, guests: 0 }).success, false);
});

test('homestay: search coerces query strings, review is 1-5', () => {
  const q = searchStaysSchema.query.parse({ lat: '17.4', lng: '78.5', guests: '3' });
  assert.equal(q.lat, 17.4);
  assert.equal(q.guests, 3);
  assert.equal(q.page, 1);
  assert.equal(reviewSchema.body.safeParse({ rating: 6 }).success, false);
  assert.ok(reviewSchema.body.safeParse({ rating: '5' }).success);
});

test('homestay: router exposes the profile summary and booking actions', () => {
  const paths = homestayRouter.stack
    .filter((l) => l.route)
    .map((l) => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`);
  for (const expected of [
    'GET /summary',
    'GET /stays',
    'POST /stays',
    'POST /bookings',
    'POST /bookings/:id/accept',
    'POST /bookings/:id/check-in',
    'POST /bookings/:id/review',
    'GET /my-trips',
  ]) {
    assert.ok(paths.includes(expected), `missing route ${expected}`);
  }
});
