/**
 * Polyline encoding/decoding (Google Encoded Polyline Algorithm Format)
 * and geographic distance helpers for ride routes & active trip tracking.
 */

/**
 * Encode an array of { latitude, longitude } points into a Google encoded polyline string.
 * @param {Array<{latitude: number, longitude: number}>} points
 * @returns {string}
 */
export const encodePolyline = (points = []) => {
  if (!Array.isArray(points) || points.length === 0) return '';

  let prevLat = 0;
  let prevLng = 0;
  let result = '';

  const encodeValue = (value) => {
    let v = value < 0 ? ~(value << 1) : value << 1;
    let encoded = '';
    while (v >= 0x20) {
      encoded += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    encoded += String.fromCharCode(v + 63);
    return encoded;
  };

  for (const pt of points) {
    const lat = Number(pt?.latitude ?? pt?.lat);
    const lng = Number(pt?.longitude ?? pt?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    const latE5 = Math.round(lat * 1e5);
    const lngE5 = Math.round(lng * 1e5);

    result += encodeValue(latE5 - prevLat);
    result += encodeValue(lngE5 - prevLng);

    prevLat = latE5;
    prevLng = lngE5;
  }

  return result;
};

/**
 * Decode a Google encoded polyline string into an array of { latitude, longitude } points.
 * @param {string} encoded
 * @returns {Array<{latitude: number, longitude: number}>}
 */
export const decodePolyline = (encoded = '') => {
  if (!encoded || typeof encoded !== 'string') return [];

  const points = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let b;
    do {
      if (index >= encoded.length) return points;
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += (result & 1) !== 0 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      if (index >= encoded.length) return points;
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lng += (result & 1) !== 0 ? ~(result >> 1) : result >> 1;

    points.push({
      latitude: lat / 1e5,
      longitude: lng / 1e5,
    });
  }

  return points;
};

/**
 * Calculate Haversine distance in kilometers between two coordinates.
 */
export const haversineDistanceKm = (lat1, lng1, lat2, lng2) => {
  const aLat = Number(lat1);
  const aLng = Number(lng1);
  const bLat = Number(lat2);
  const bLng = Number(lng2);
  if (![aLat, aLng, bLat, bLng].every(Number.isFinite)) return 0;

  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

/**
 * The stops a live trip should route through, START first and END last.
 *
 * PICKUP / DROPOFF stops are created per booking and stay in ride_stops after
 * the booking is rejected or cancelled; sending them made the captain's route
 * detour to passengers who are no longer on the ride. Only stops used by an
 * active booking (accepted, onboard or completed) are kept.
 *
 * @param {Array} stops ride.stops (any order)
 * @param {Array} activeBookings bookings that are on the ride, with pickupStopId / dropoffStopId
 */
export const selectLiveTripStops = (stops = [], activeBookings = []) => {
  const usedStopIds = new Set();
  for (const b of activeBookings) {
    if (b?.pickupStopId) usedStopIds.add(b.pickupStopId);
    if (b?.dropoffStopId) usedStopIds.add(b.dropoffStopId);
  }
  const rank = (s) => (s.stopType === 'START' ? 0 : s.stopType === 'END' ? 2 : 1);
  return (Array.isArray(stops) ? stops : [])
    .filter((s) => (s.stopType !== 'PICKUP' && s.stopType !== 'DROPOFF') || usedStopIds.has(s.id))
    .sort((a, b) => rank(a) - rank(b) || Number(a.sequence) - Number(b.sequence));
};

/**
 * Route polyline & points for a ride, from its stored RideRoute (the road
 * route the captain's app computed when the ride was offered).
 *
 * With no stored route, routePoints and encodedPolyline are empty: straight
 * lines between the stops are not a road, and sending them made apps draw a
 * route that cut across buildings. Clients then compute the road route
 * themselves. distanceKm / durationMinutes still carry a straight-line
 * estimate in that case, and `hasRoadRoute` says which one the client got.
 */
export const resolveRideRouteData = (ride) => {
  const storedPolyline = ride?.route?.encodedPolyline || '';
  const storedWaypoints = Array.isArray(ride?.route?.waypoints)
    ? ride.route.waypoints.map((w) => ({
        latitude: Number(w.latitude),
        longitude: Number(w.longitude),
      }))
    : [];

  const routePoints = storedWaypoints.length > 0
    ? storedWaypoints
    : storedPolyline
    ? decodePolyline(storedPolyline)
    : [];
  const hasRoadRoute = routePoints.length >= 3;

  // Straight-line points, used only to estimate distance when no road route is stored.
  let estimatePoints = routePoints;
  if (!hasRoadRoute) {
    const fallbackPoints = [];
    const sLat = Number(ride?.startLat);
    const sLng = Number(ride?.startLng);
    const eLat = Number(ride?.endLat);
    const eLng = Number(ride?.endLng);

    if (Number.isFinite(sLat) && Number.isFinite(sLng) && (sLat !== 0 || sLng !== 0)) {
      fallbackPoints.push({ latitude: sLat, longitude: sLng });
    }

    if (Array.isArray(ride?.stops)) {
      for (const stop of ride.stops) {
        const lat = Number(stop.latitude);
        const lng = Number(stop.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) continue;
        const prev = fallbackPoints[fallbackPoints.length - 1];
        if (!prev || prev.latitude !== lat || prev.longitude !== lng) {
          fallbackPoints.push({ latitude: lat, longitude: lng });
        }
      }
    }

    if (Number.isFinite(eLat) && Number.isFinite(eLng) && (eLat !== 0 || eLng !== 0)) {
      const prev = fallbackPoints[fallbackPoints.length - 1];
      if (!prev || prev.latitude !== eLat || prev.longitude !== eLng) {
        fallbackPoints.push({ latitude: eLat, longitude: eLng });
      }
    }

    estimatePoints = fallbackPoints;
  }

  const encodedPolyline = hasRoadRoute
    ? storedPolyline || encodePolyline(routePoints)
    : '';

  let distanceKm = ride?.route?.distanceKm !== undefined ? Number(ride.route.distanceKm) : 0;
  if (!distanceKm && estimatePoints.length >= 2) {
    for (let i = 1; i < estimatePoints.length; i++) {
      distanceKm += haversineDistanceKm(
        estimatePoints[i - 1].latitude,
        estimatePoints[i - 1].longitude,
        estimatePoints[i].latitude,
        estimatePoints[i].longitude
      );
    }
    distanceKm = Number(distanceKm.toFixed(2));
  }

  const durationMinutes =
    ride?.route?.durationMinutes !== undefined
      ? Number(ride.route.durationMinutes)
      : distanceKm > 0
      ? Math.max(5, Math.round((distanceKm / 30) * 60))
      : 0;

  return {
    encodedPolyline,
    polyline: encodedPolyline,
    routePoints,
    waypoints: routePoints,
    hasRoadRoute,
    distanceKm,
    durationMinutes,
  };
};

const geocodeCache = new Map();

/**
 * Lightweight, cached geocoder (OpenStreetMap Nominatim) with a short timeout.
 * Used only when a ride or stop was created with 0,0 coordinates.
 */
export const geocodePlaceName = async (placeName, { countryHint = 'India' } = {}) => {
  const raw = String(placeName || '').trim();
  if (!raw || raw.length < 2) return null;

  const cacheKey = raw.toLowerCase();
  if (geocodeCache.has(cacheKey)) {
    return geocodeCache.get(cacheKey);
  }

  const queries = raw.toLowerCase().includes(countryHint.toLowerCase())
    ? [raw]
    : [raw, `${raw}, ${countryHint}`];

  for (const q of queries) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`;
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'SharingWala-Backend/1.0' },
      });
      clearTimeout(timer);

      if (!res.ok) continue;
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        const lat = Number(data[0].lat);
        const lng = Number(data[0].lon);
        if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
          const coords = { latitude: lat, longitude: lng };
          geocodeCache.set(cacheKey, coords);
          return coords;
        }
      }
    } catch (_) {
      // Ignore network/timeout errors and fall through
    }
  }

  geocodeCache.set(cacheKey, null);
  return null;
};

/**
 * Resolves a ride's road route; if the ride has no stored road polyline yet
 * (e.g. published without one or edited), fetches it via OSRM and persists it
 * to `ride_routes` so active-trip tracking always receives a real road polyline.
 */
export const ensureRideRoadRoute = async (prisma, ride) => {
  const base = resolveRideRouteData(ride);
  if (base.hasRoadRoute || !ride?.id) return base;

  const sLat = Number(ride.startLat);
  const sLng = Number(ride.startLng);
  const eLat = Number(ride.endLat);
  const eLng = Number(ride.endLng);
  if (
    !Number.isFinite(sLat) || !Number.isFinite(sLng) ||
    !Number.isFinite(eLat) || !Number.isFinite(eLng) ||
    (sLat === 0 && sLng === 0) || (eLat === 0 && eLng === 0)
  ) {
    return base;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const url =
      `https://router.project-osrm.org/route/v1/driving/${sLng},${sLat};${eLng},${eLat}` +
      '?overview=full&geometries=polyline';
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'SharingWala-Backend/1.0' },
    });
    clearTimeout(timer);
    if (!res.ok) return base;

    const json = await res.json();
    const route = Array.isArray(json?.routes) ? json.routes[0] : null;
    const encoded = typeof route?.geometry === 'string' ? route.geometry.trim() : '';
    if (!encoded) return base;

    const pts = decodePolyline(encoded);
    if (pts.length < 3) return base;

    const distanceKm = Number.isFinite(Number(route?.distance))
      ? Number((Number(route.distance) / 1000).toFixed(2))
      : base.distanceKm;
    const durationMinutes = Number.isFinite(Number(route?.duration))
      ? Math.max(1, Math.round(Number(route.duration) / 60))
      : base.durationMinutes;

    prisma.rideRoute
      .upsert({
        where: { rideId: ride.id },
        create: {
          rideId: ride.id,
          distanceKm,
          durationMinutes,
          encodedPolyline: encoded,
          waypoints: {
            create: pts.map((pt, idx) => ({
              sequence: idx + 1,
              latitude: pt.latitude,
              longitude: pt.longitude,
            })),
          },
        },
        update: {
          distanceKm,
          durationMinutes,
          encodedPolyline: encoded,
          waypoints: {
            deleteMany: {},
            create: pts.map((pt, idx) => ({
              sequence: idx + 1,
              latitude: pt.latitude,
              longitude: pt.longitude,
            })),
          },
        },
      })
      .catch(() => {});

    return {
      encodedPolyline: encoded,
      polyline: encoded,
      routePoints: pts,
      waypoints: pts,
      hasRoadRoute: true,
      distanceKm,
      durationMinutes,
    };
  } catch (_) {
    return base;
  }
};
