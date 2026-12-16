import { env } from '../../config/env.js';
import { prisma, withDbTimeout } from '../../config/db.js';
import { ApiError } from '../../utils/apiError.js';

const PLACES_AUTOCOMPLETE_URL = 'https://places.googleapis.com/v1/places:autocomplete';
const PLACES_DETAILS_BASE_URL = 'https://places.googleapis.com/v1/places';
const ROUTES_API_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const GEOCODE_API_URL = 'https://maps.googleapis.com/maps/api/geocode/json';

const TIMEOUT_MS = 8000;

// Bounded TTL caches for cost optimization
const routeCache = new Map();
const placeDetailsCache = new Map();
const geocodeCache = new Map();

const getCached = (cache, key) => {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.value;
};

const setCached = (cache, key, value, ttlMs, maxSize = 250) => {
  if (cache.size >= maxSize) {
    const firstKey = cache.keys().next().value;
    if (firstKey !== undefined) cache.delete(firstKey);
  }
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
};

const requireServerKey = () => {
  const key = env.googleMaps?.serverApiKey;
  if (!key) {
    throw new ApiError(
      503,
      'Google Maps service is not configured on the server (missing GOOGLE_MAPS_SERVER_API_KEY)'
    );
  }
  return key;
};

const assertNonZeroCoord = (lat, lng, label) => {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
    throw new ApiError(400, `Invalid ${label} coordinates`);
  }
};

export const autocompletePlaces = async ({
  input,
  sessionToken,
  latitude,
  longitude,
  radiusMeters = 50000,
}) => {
  const apiKey = requireServerKey();

  const body = {
    input,
    includedRegionCodes: ['in'],
    languageCode: 'en',
  };

  if (sessionToken) {
    body.sessionToken = sessionToken;
  }

  if (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    (latitude !== 0 || longitude !== 0)
  ) {
    body.locationBias = {
      circle: {
        center: { latitude, longitude },
        radius: Math.min(50000, Math.max(500, Number(radiusMeters) || 50000)),
      },
    };
  }

  let response;
  try {
    response = await fetch(PLACES_AUTOCOMPLETE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask':
          'suggestions.placePrediction.placeId,suggestions.placePrediction.text,suggestions.placePrediction.structuredFormat,suggestions.placePrediction.distanceMeters',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new ApiError(502, 'Unable to reach Google Places service');
  }

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    console.warn(`[MapsService] Places Autocomplete HTTP ${response.status}`);
    throw new ApiError(502, 'Places search failed', [{ detail: errBody.slice(0, 120) }]);
  }

  const data = await response.json();
  const suggestions = Array.isArray(data?.suggestions) ? data.suggestions : [];

  return suggestions
    .map((item) => item?.placePrediction)
    .filter(Boolean)
    .map((p) => {
      const mainText =
        p.structuredFormat?.mainText?.text ||
        p.text?.text ||
        '';
      const secondaryText =
        p.structuredFormat?.secondaryText?.text ||
        p.text?.text ||
        '';
      return {
        placeId: p.placeId || '',
        name: mainText,
        address: secondaryText,
        fullText: p.text?.text || mainText,
        distanceMeters:
          typeof p.distanceMeters === 'number' ? p.distanceMeters : null,
      };
    })
    .filter((s) => s.placeId && s.name);
};

export const getPlaceDetails = async ({ placeId, sessionToken }) => {
  const apiKey = requireServerKey();
  const cacheKey = placeId;
  const cached = getCached(placeDetailsCache, cacheKey);
  if (cached) return cached;

  const cleanId = encodeURIComponent(placeId.replace(/^places\//, ''));
  const url = new URL(`${PLACES_DETAILS_BASE_URL}/${cleanId}`);
  if (sessionToken) {
    url.searchParams.set('sessionToken', sessionToken);
  }

  let response;
  try {
    response = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'id,displayName,formattedAddress,location',
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (_) {
    throw new ApiError(502, 'Unable to reach Google Place Details service');
  }

  if (!response.ok) {
    console.warn(`[MapsService] Place Details HTTP ${response.status}`);
    throw new ApiError(502, 'Failed to fetch place details');
  }

  const data = await response.json();
  const lat = Number(data?.location?.latitude);
  const lng = Number(data?.location?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new ApiError(404, 'Place coordinates not available');
  }

  const result = {
    placeId: data.id || placeId,
    name: data.displayName?.text || data.formattedAddress || '',
    formattedAddress: data.formattedAddress || data.displayName?.text || '',
    latitude: lat,
    longitude: lng,
  };

  setCached(placeDetailsCache, cacheKey, result, 10 * 60 * 1000);
  return result;
};

const ROUTE_FIELDS =
  'routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.description';
const STEP_FIELDS = [
  'routes.legs.steps.distanceMeters',
  'routes.legs.steps.staticDuration',
  'routes.legs.steps.startLocation',
  'routes.legs.steps.endLocation',
  'routes.legs.steps.navigationInstruction',
].join(',');

const parseSeconds = (raw) => {
  const str = String(raw || '0s');
  return str.endsWith('s') ? Math.round(parseFloat(str.slice(0, -1)) || 0) : 0;
};

/**
 * Flattens the turn-by-turn steps of every leg for in-app navigation.
 * legIndex tells the app where one leg (stop to stop) ends and the next begins.
 */
const extractSteps = (route) => {
  const steps = [];
  const legs = Array.isArray(route?.legs) ? route.legs : [];
  legs.forEach((leg, legIndex) => {
    for (const step of Array.isArray(leg?.steps) ? leg.steps : []) {
      const start = step?.startLocation?.latLng;
      const end = step?.endLocation?.latLng;
      steps.push({
        legIndex,
        maneuver: step?.navigationInstruction?.maneuver || 'MANEUVER_UNSPECIFIED',
        instruction: step?.navigationInstruction?.instructions || '',
        distanceMeters: Number(step?.distanceMeters || 0),
        durationSeconds: parseSeconds(step?.staticDuration),
        startLat: Number(start?.latitude ?? 0),
        startLng: Number(start?.longitude ?? 0),
        endLat: Number(end?.latitude ?? 0),
        endLng: Number(end?.longitude ?? 0),
      });
    }
  });
  return steps;
};

const callRoutesApi = async ({
  apiKey,
  originLat,
  originLng,
  destLat,
  destLng,
  travelMode,
  intermediates,
  highQuality,
  withSteps = false,
}) => {
  const body = {
    origin: {
      location: { latLng: { latitude: originLat, longitude: originLng } },
    },
    destination: {
      location: { latLng: { latitude: destLat, longitude: destLng } },
    },
    travelMode,
    routingPreference: 'TRAFFIC_AWARE',
    computeAlternativeRoutes: false,
    ...(highQuality ? { polylineQuality: 'HIGH_QUALITY' } : {}),
    ...(Array.isArray(intermediates) && intermediates.length > 0
      ? {
          intermediates: intermediates.map((p) => ({
            location: { latLng: { latitude: p.lat, longitude: p.lng } },
          })),
        }
      : {}),
  };

  const response = await fetch(ROUTES_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': withSteps ? `${ROUTE_FIELDS},${STEP_FIELDS}` : ROUTE_FIELDS,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (!response.ok) {
    console.warn(`[MapsService] Routes API HTTP ${response.status}`);
    return null;
  }

  const data = await response.json();
  const firstRoute = Array.isArray(data?.routes) ? data.routes[0] : null;
  const encodedPolyline = firstRoute?.polyline?.encodedPolyline || '';
  if (!encodedPolyline) return null;

  const distanceMeters = Number(firstRoute.distanceMeters || 0);
  const durStr = String(firstRoute.duration || '0s');
  const durationSeconds = durStr.endsWith('s')
    ? parseInt(durStr.slice(0, -1), 10) || 0
    : 0;

  return {
    encodedPolyline,
    distanceMeters,
    durationSeconds,
    formattedDistance: `${(distanceMeters / 1000).toFixed(1)} km`,
    formattedDuration: `${Math.max(1, Math.ceil(durationSeconds / 60))} min`,
    routeDescription: firstRoute.description || '',
    travelMode,
    ...(withSteps ? { steps: extractSteps(firstRoute) } : {}),
  };
};

export const computeRoute = async ({
  originLat,
  originLng,
  destLat,
  destLng,
  isBike = true,
  highQuality = false,
  intermediates = [],
  withSteps = false,
}) => {
  assertNonZeroCoord(originLat, originLng, 'origin');
  assertNonZeroCoord(destLat, destLng, 'destination');
  const apiKey = requireServerKey();

  const round = (n) => Number(n).toFixed(4);
  const viaKey = (intermediates || []).map((p) => `${round(p.lat)},${round(p.lng)}`).join('|');
  const cacheKey = `${round(originLat)},${round(originLng)}->${round(destLat)},${round(destLng)}|${isBike ? 'B' : 'D'}|${highQuality ? 'HQ' : 'OV'}|${withSteps ? 'S' : ''}|${viaKey}`;
  const cached = getCached(routeCache, cacheKey);
  if (cached) return cached;

  const primaryMode = isBike ? 'TWO_WHEELER' : 'DRIVE';
  let route = await callRoutesApi({
    apiKey,
    originLat,
    originLng,
    destLat,
    destLng,
    travelMode: primaryMode,
    intermediates,
    highQuality,
    withSteps,
  });

  if (!route && isBike) {
    route = await callRoutesApi({
      apiKey,
      originLat,
      originLng,
      destLat,
      destLng,
      travelMode: 'DRIVE',
      intermediates,
      highQuality,
      withSteps,
    });
  }

  if (!route) {
    throw new ApiError(502, 'Could not calculate road route');
  }

  setCached(routeCache, cacheKey, route, 2 * 60 * 1000);
  return route;
};

const PLUS_CODE_RE = /^[A-Z0-9]{4,8}\+[A-Z0-9]{2,4},?\s*/i;

const stripPlusCode = (raw) => String(raw || '').trim().replace(PLUS_CODE_RE, '').trim();

const formatGoogleReverseResult = (results, lat, lng) => {
  const first = results[0] || {};
  const comps = Array.isArray(first.address_components) ? first.address_components : [];
  const pick = (...types) => {
    for (const t of types) {
      const match = comps.find((c) => Array.isArray(c.types) && c.types.includes(t));
      if (match?.long_name && !PLUS_CODE_RE.test(match.long_name)) {
        return String(match.long_name).trim();
      }
    }
    return '';
  };

  const rawFormatted = stripPlusCode(first.formatted_address);
  const parts = rawFormatted
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && !PLUS_CODE_RE.test(s) && s.toLowerCase() !== 'india');

  const locality =
    pick('sublocality_level_1', 'sublocality', 'neighborhood', 'locality', 'administrative_area_level_3') ||
    parts[0] ||
    '';
  const city =
    pick('locality', 'administrative_area_level_2', 'administrative_area_level_1') ||
    (parts.length > 1 ? parts[parts.length - 1] : '');

  const areaParts = [];
  if (locality) areaParts.push(locality);
  if (city && city.toLowerCase() !== locality.toLowerCase()) areaParts.push(city);
  const areaName = areaParts.join(', ') || parts.slice(0, 2).join(', ') || 'Current Location';

  const title = locality || parts[0] || 'Current Location';
  const subtitle = parts.slice(1).join(', ') || city || '';
  const formattedAddress = rawFormatted || areaName;

  return {
    title,
    subtitle,
    areaName,
    formattedAddress,
    latitude: Number(lat),
    longitude: Number(lng),
  };
};

const reverseGeocodeWithNominatim = async (lat, lng) => {
  try {
    const url = new URL('https://nominatim.openstreetmap.org/reverse');
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('lat', String(lat));
    url.searchParams.set('lon', String(lng));
    url.searchParams.set('zoom', '16');
    url.searchParams.set('accept-language', 'en');

    const response = await fetch(url.toString(), {
      headers: { 'User-Agent': 'SharingWalaBackend/1.0' },
      signal: AbortSignal.timeout(3500),
    });
    if (!response.ok) return null;
    const data = await response.json();
    const addr = data?.address || {};
    const locality =
      addr.suburb ||
      addr.neighbourhood ||
      addr.residential ||
      addr.quarter ||
      addr.village ||
      addr.town ||
      addr.road ||
      '';
    const city =
      addr.city ||
      addr.town ||
      addr.state_district ||
      addr.county ||
      addr.state ||
      '';
    const areaParts = [];
    if (locality) areaParts.push(locality);
    if (city && city.toLowerCase() !== locality.toLowerCase()) areaParts.push(city);
    const areaName = areaParts.join(', ').trim();
    if (!areaName) return null;
    return {
      title: locality || city,
      subtitle: city && city.toLowerCase() !== locality.toLowerCase() ? city : (addr.state || ''),
      areaName,
      formattedAddress: areaName,
      latitude: Number(lat),
      longitude: Number(lng),
    };
  } catch (_) {
    return null;
  }
};

export const reverseGeocode = async ({ lat, lng }) => {
  assertNonZeroCoord(lat, lng, 'location');

  const cacheKey = `rev:${Number(lat).toFixed(4)},${Number(lng).toFixed(4)}`;
  const cached = getCached(geocodeCache, cacheKey);
  if (cached) return cached;

  const apiKey = env.googleMaps?.serverApiKey;
  if (apiKey) {
    const url = new URL(GEOCODE_API_URL);
    url.searchParams.set('latlng', `${lat},${lng}`);
    url.searchParams.set('language', 'en');
    url.searchParams.set('key', apiKey);

    try {
      const response = await fetch(url.toString(), { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (response.ok) {
        const data = await response.json();
        if (data?.status === 'OK' && Array.isArray(data.results) && data.results.length > 0) {
          const result = formatGoogleReverseResult(data.results, lat, lng);
          setCached(geocodeCache, cacheKey, result, 5 * 60 * 1000);
          return result;
        }
      }
    } catch (_) {
      // Fall through to Nominatim fallback below
    }
  }

  const osmResult = await reverseGeocodeWithNominatim(lat, lng);
  if (osmResult) {
    setCached(geocodeCache, cacheKey, osmResult, 5 * 60 * 1000);
    return osmResult;
  }

  return {
    title: 'Current Location',
    subtitle: '',
    areaName: 'Current Location',
    formattedAddress: '',
    latitude: Number(lat),
    longitude: Number(lng),
  };
};

export const geocodeAddress = async ({ address, nearLat, nearLng }) => {
  const apiKey = requireServerKey();
  const cacheKey = `geo:${address.toLowerCase()}`;
  const cached = getCached(geocodeCache, cacheKey);
  if (cached) return cached;

  const url = new URL(GEOCODE_API_URL);
  url.searchParams.set('address', address);
  url.searchParams.set('components', 'country:in');
  url.searchParams.set('region', 'in');
  url.searchParams.set('key', apiKey);

  let response;
  try {
    response = await fetch(url.toString(), { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (_) {
    throw new ApiError(502, 'Unable to reach Google Geocoding service');
  }

  if (response.ok) {
    const data = await response.json();
    if (data?.status === 'OK' && Array.isArray(data.results) && data.results.length > 0) {
      const first = data.results[0];
      const loc = first?.geometry?.location;
      const lat = Number(loc?.lat);
      const lng = Number(loc?.lng);
      if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
        const result = {
          formattedAddress: first.formatted_address || address,
          latitude: lat,
          longitude: lng,
        };
        setCached(geocodeCache, cacheKey, result, 10 * 60 * 1000);
        return result;
      }
    }
  }

  // Fallback to Places Autocomplete (New) + Place Details for Indian POIs/landmarks
  const suggestions = await autocompletePlaces({
    input: address,
    latitude: nearLat,
    longitude: nearLng,
  });
  if (suggestions.length > 0) {
    const details = await getPlaceDetails({ placeId: suggestions[0].placeId });
    const result = {
      formattedAddress: details.formattedAddress || address,
      latitude: details.latitude,
      longitude: details.longitude,
    };
    setCached(geocodeCache, cacheKey, result, 10 * 60 * 1000);
    return result;
  }

  throw new ApiError(404, 'Could not resolve coordinates for this address');
};

const MAX_RECENT_SEARCHES_PER_USER = 10;

const serializeRecentSearch = (row) => ({
  id: row.id,
  name: row.name,
  subtitle: row.subtitle || '',
  placeId: row.placeId || '',
  latitude: row.latitude != null ? Number(row.latitude) : null,
  longitude: row.longitude != null ? Number(row.longitude) : null,
  targetField: row.targetField || null,
  searchCount: row.searchCount || 1,
  lastUsedAt: row.lastUsedAt?.toISOString() || '',
});

export const getRecentSearches = async (userId) => {
  return await withDbTimeout(async () => {
    const rows = await prisma.recentPlaceSearch.findMany({
      where: { userId },
      orderBy: { lastUsedAt: 'desc' },
      take: MAX_RECENT_SEARCHES_PER_USER,
    });
    return rows.map(serializeRecentSearch);
  });
};

export const saveRecentSearch = async (userId, data) => {
  const name = String(data.name || '').trim().slice(0, 255);
  if (!name || name.toLowerCase() === 'current location') {
    throw new ApiError(400, 'Valid place name is required');
  }
  const subtitle = String(data.subtitle || '').trim().slice(0, 500);
  const placeId = data.placeId ? String(data.placeId).trim().slice(0, 300) : null;
  const lat =
    data.latitude != null && Number.isFinite(Number(data.latitude))
      ? Number(data.latitude)
      : null;
  const lng =
    data.longitude != null && Number.isFinite(Number(data.longitude))
      ? Number(data.longitude)
      : null;
  const targetField = data.targetField || null;

  return await withDbTimeout(async () => {
    const existing = await prisma.recentPlaceSearch.findFirst({
      where: {
        userId,
        OR: [
          ...(placeId ? [{ placeId }] : []),
          { name },
        ],
      },
      orderBy: { lastUsedAt: 'desc' },
    });

    let saved;
    if (existing) {
      saved = await prisma.recentPlaceSearch.update({
        where: { id: existing.id },
        data: {
          name,
          subtitle: subtitle || existing.subtitle,
          placeId: placeId || existing.placeId,
          latitude: lat ?? existing.latitude,
          longitude: lng ?? existing.longitude,
          targetField: targetField || existing.targetField,
          searchCount: { increment: 1 },
          lastUsedAt: new Date(),
        },
      });
    } else {
      saved = await prisma.recentPlaceSearch.create({
        data: {
          userId,
          name,
          subtitle,
          placeId,
          latitude: lat,
          longitude: lng,
          targetField,
          searchCount: 1,
          lastUsedAt: new Date(),
        },
      });

      // Keep recent search history bounded per user
      const extraRows = await prisma.recentPlaceSearch.findMany({
        where: { userId },
        orderBy: { lastUsedAt: 'desc' },
        skip: MAX_RECENT_SEARCHES_PER_USER,
        select: { id: true },
      });
      if (extraRows.length > 0) {
        await prisma.recentPlaceSearch.deleteMany({
          where: { id: { in: extraRows.map((r) => r.id) } },
        });
      }
    }

    return serializeRecentSearch(saved);
  });
};

export const deleteRecentSearch = async (userId, id) => {
  return await withDbTimeout(async () => {
    const deleted = await prisma.recentPlaceSearch.deleteMany({
      where: { id, userId },
    });
    return { deleted: deleted.count > 0, id };
  });
};

export const clearRecentSearches = async (userId) => {
  return await withDbTimeout(async () => {
    const deleted = await prisma.recentPlaceSearch.deleteMany({
      where: { userId },
    });
    return { cleared: true, count: deleted.count };
  });
};
