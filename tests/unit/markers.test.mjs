import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markerUpdate, markerQuery } from '../../src/modules/vehicleMarkers/marker.validation.js';
import { deflateSync, crc32 } from 'node:zlib';

function chunk(name, data) {
  const result = Buffer.alloc(12 + data.length);
  result.writeUInt32BE(data.length);
  result.write(name, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

test('accepts a square PNG and rejects wrong dimensions or oversized data', () => {
  const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.from('00000040000000400806000000', 'hex')),
    chunk('IDAT', deflateSync(Buffer.alloc(64 * 257))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  const accepts = value => markerUpdate.body.safeParse({ kind: 'bike', png: value }).success;
  assert.ok(accepts(png.toString('base64')));
  png.writeUInt32BE(65, 16);
  assert.ok(!accepts(png.toString('base64')));
  assert.ok(!accepts('a'.repeat(350001)));
  assert.ok(!accepts('bad'));
});

test('only car and bike are available and reset requires explicit null', () => {
  assert.ok(markerQuery.query.safeParse({kind:'bike'}).success);
  assert.ok(!markerQuery.query.safeParse({kind:'truck'}).success);
  assert.ok(markerUpdate.body.safeParse({kind:'car', png:null}).success);
  assert.ok(!markerUpdate.body.safeParse({kind:'car'}).success);
});
