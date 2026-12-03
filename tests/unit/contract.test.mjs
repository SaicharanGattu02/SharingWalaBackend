// Unit tests (no database, no server): response contract, validation, redaction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { ApiResponse } from '../../src/utils/apiResponse.js';
import { ApiError } from '../../src/utils/apiError.js';
import { errorHandler } from '../../src/middlewares/error.middleware.js';
import { validate } from '../../src/middlewares/validate.middleware.js';
import { searchRidesQuerySchema, requestSeatSchema, submitFeedbackSchema } from '../../src/modules/user/user.validation.js';

const fakeRes = () => {
  const r = { code: 0, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};
const req = { method: 'GET', baseUrl: '/api/v1', path: '/x' };
const run = (err) => { const res = fakeRes(); errorHandler(err, req, res, () => {}); return res; };

test('ApiResponse keeps the legacy fields; meta only when given', () => {
  const a = new ApiResponse(200, { x: 1 }, 'ok');
  assert.deepEqual(Object.keys(a).sort(), ['data', 'message', 'statusCode', 'success']);
  const b = new ApiResponse(200, [], 'ok', { page: 1 });
  assert.deepEqual(b.meta, { page: 1 });
  assert.equal(new ApiResponse(404, null).success, false);
});

test('ApiError -> legacy fields + error.code', () => {
  const res = run(new ApiError(409, 'Seat taken', [], '', 'SEATS_UNAVAILABLE'));
  assert.equal(res.code, 409);
  assert.equal(res.body.success, false);
  assert.equal(res.body.statusCode, 409);
  assert.equal(res.body.message, 'Seat taken');
  assert.equal(res.body.code, 'SEATS_UNAVAILABLE');
  assert.deepEqual(res.body.error, { code: 'SEATS_UNAVAILABLE' });
});

test('default codes by status', () => {
  assert.equal(run(new ApiError(404, 'nope')).body.error.code, 'NOT_FOUND');
  assert.equal(run(new ApiError(401, 'nope')).body.error.code, 'UNAUTHORIZED');
});

test('ZodError -> 400 VALIDATION_ERROR with field details', () => {
  let err;
  try { z.object({ lat: z.number().max(90) }).parse({ lat: 200 }); } catch (e) { err = e; }
  const res = run(err);
  assert.equal(res.code, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  assert.equal(res.body.error.details[0].field, 'lat');
});

test('Prisma write conflict -> retryable 409', () => {
  const res = run(Object.assign(new Error('deadlock'), { code: 'P2034' }));
  assert.equal(res.code, 409);
  assert.equal(res.body.error.code, 'CONCURRENT_UPDATE');
});

test('non-string error codes do not crash the handler', () => {
  const res = run(Object.assign(new Error('boom'), { code: 1234 }));
  assert.equal(res.code, 500);
});

test('validate middleware forwards ZodError to the error handler', () => {
  let forwarded;
  validate(requestSeatSchema)({ body: { seats: 50 } }, {}, (e) => { forwarded = e; });
  assert.equal(forwarded?.name, 'ZodError');
});

test('search: coordinates and seats are range-checked', () => {
  assert.throws(() => searchRidesQuerySchema.parse({ originLat: '95' }));
  assert.throws(() => searchRidesQuerySchema.parse({ originLng: '-181' }));
  assert.throws(() => searchRidesQuerySchema.parse({ seatsNeeded: '20' }));
  assert.throws(() => searchRidesQuerySchema.parse({ origin: 'x'.repeat(201) }));
  const ok = searchRidesQuerySchema.parse({ originLat: '17.44', originLng: '78.35' });
  assert.equal(ok.originLat, 17.44);
});

test('feedback: bounded tags', () => {
  assert.throws(() => submitFeedbackSchema.body.parse({ rating: 5, tags: Array(11).fill('a') }));
  assert.ok(submitFeedbackSchema.body.parse({ rating: 5, tags: ['clean car'] }));
});
