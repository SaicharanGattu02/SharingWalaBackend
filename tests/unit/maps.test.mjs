import test from 'node:test';
import assert from 'node:assert/strict';
import {
  autocompleteSchema,
  placeDetailsSchema,
  reverseGeocodeSchema,
  geocodeSchema,
  computeRouteSchema,
  saveRecentSearchSchema,
  deleteRecentSearchSchema,
} from '../../src/modules/maps/maps.validation.js';
import { reverseGeocode } from '../../src/modules/maps/maps.service.js';

test('maps autocomplete validation enforces input and coordinate bounds', () => {
  assert.throws(() => autocompleteSchema.body.parse({ input: '' }));
  assert.throws(() => autocompleteSchema.body.parse({ input: 'hyd', latitude: 95, longitude: 78 }));
  assert.throws(() => autocompleteSchema.body.parse({ input: 'hyd', latitude: 17, longitude: -181 }));

  const valid = autocompleteSchema.body.parse({
    input: 'Hitech City',
    sessionToken: '550e8400-e29b-41d4-a716-446655440000',
    latitude: 17.4504,
    longitude: 78.3809,
  });
  assert.equal(valid.input, 'Hitech City');
  assert.equal(valid.radiusMeters, 50000);
});

test('maps place details and geocode validation check required fields', () => {
  assert.throws(() => placeDetailsSchema.query.parse({ placeId: 'ab' }));
  assert.ok(placeDetailsSchema.query.parse({ placeId: 'ChIJx9Lr6tqZyzsR' }));

  assert.throws(() => reverseGeocodeSchema.query.parse({ lat: '91', lng: '78' }));
  const rev = reverseGeocodeSchema.query.parse({ lat: '17.385', lng: '78.4867' });
  assert.equal(rev.lat, 17.385);

  assert.throws(() => geocodeSchema.query.parse({ address: 'a' }));
  assert.ok(geocodeSchema.query.parse({ address: 'Gachibowli, Hyderabad' }));
});

test('maps computeRoute validation checks origin, destination, and intermediates', () => {
  assert.throws(() =>
    computeRouteSchema.body.parse({
      originLat: 100,
      originLng: 78.38,
      destLat: 17.44,
      destLng: 78.34,
    })
  );

  const ok = computeRouteSchema.body.parse({
    originLat: 17.4504,
    originLng: 78.3809,
    destLat: 17.4198,
    destLng: 78.3444,
    isBike: true,
    highQuality: true,
    intermediates: [{ lat: 17.4401, lng: 78.3489 }],
  });
  assert.equal(ok.isBike, true);
  assert.equal(ok.intermediates.length, 1);
});

test('maps recent searches validation checks name, coordinates, targetField and id', () => {
  assert.throws(() => saveRecentSearchSchema.body.parse({ name: '   ' }));
  assert.throws(() =>
    saveRecentSearchSchema.body.parse({ name: 'Cyber Towers', latitude: 95, longitude: 78 })
  );
  assert.throws(() =>
    saveRecentSearchSchema.body.parse({ name: 'Cyber Towers', targetField: 'invalid' })
  );

  const valid = saveRecentSearchSchema.body.parse({
    name: 'Madhapur Metro Station',
    subtitle: 'Near Durgam Cheruvu, Hyderabad',
    placeId: 'ChIJ123456',
    latitude: 17.4375,
    longitude: 78.3984,
    targetField: 'origin',
  });
  assert.equal(valid.name, 'Madhapur Metro Station');
  assert.equal(valid.targetField, 'origin');

  assert.throws(() => deleteRecentSearchSchema.params.parse({ id: '' }));
  assert.ok(deleteRecentSearchSchema.params.parse({ id: 'cm123abc' }));
});

test('reverseGeocode falls back to readable Nominatim address and never returns raw lat/lng', async () => {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const str = String(url);
    if (str.includes('nominatim.openstreetmap.org')) {
      return {
        ok: true,
        json: async () => ({
          address: {
            suburb: 'Kukatpally',
            city: 'Hyderabad',
            state: 'Telangana',
          },
        }),
      };
    }
    return { ok: false, json: async () => ({ status: 'REQUEST_DENIED' }) };
  };

  try {
    const res = await reverseGeocode({ lat: 17.481, lng: 78.4868 });
    assert.equal(res.areaName, 'Kukatpally, Hyderabad');
    assert.equal(res.formattedAddress, 'Kukatpally, Hyderabad');
    assert.ok(!/\d+\.\d{3,}/.test(res.formattedAddress));
  } finally {
    globalThis.fetch = prevFetch;
  }
});
