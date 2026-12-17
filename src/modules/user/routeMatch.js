// Route matching for ride search.
//
// For each ride we answer: "does this ride pass near the rider's pickup, then
// near the rider's drop, in that order?" and turn it into a 0-100 match %.
//
//  - Path: the ride's stored road route (polyline) if any, else
//    start -> stops -> end as straight segments.
//  - Pickup / drop (coordinates): distance from the point to the closest spot
//    on the path. <= 0.5 km = full marks, fading to 0 at the search radius.
//  - Pickup / drop (text only): start/end name match = full, stop match = 80%.
//  - Direction: the pickup must come BEFORE the drop along the path. A ride
//    going the opposite way keeps only 30% of its score.
import { decodePolyline, haversineDistanceKm } from '../../utils/polyline.js';

const SIDE_MAX = 50;
const FULL_MARKS_KM = 0.5;

const validPt = (lat, lng) => {
  const a = Number(lat);
  const b = Number(lng);
  return Number.isFinite(a) && Number.isFinite(b) && (a !== 0 || b !== 0) ? { lat: a, lng: b } : null;
};

/** Ordered points of the ride's route. */
export const buildRidePath = (ride) => {
  const poly = ride?.route?.encodedPolyline;
  if (poly) {
    const pts = decodePolyline(poly).map((p) => validPt(p.latitude, p.longitude)).filter(Boolean);
    if (pts.length >= 2) return pts;
  }
  return [
    validPt(ride?.startLat, ride?.startLng),
    ...(ride?.stops || []).map((s) => validPt(s.latitude, s.longitude)),
    validPt(ride?.endLat, ride?.endLng),
  ].filter(Boolean);
};

/** Closest spot on the path: distance in km, and position along it (segment index + fraction). */
const nearestOnPath = (pt, path) => {
  if (path.length === 1) return { distKm: haversineDistanceKm(pt.lat, pt.lng, path[0].lat, path[0].lng), pos: 0 };
  let best = { distKm: Infinity, pos: 0 };
  const cos = Math.cos((pt.lat * Math.PI) / 180);
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i];
    const b = path[i + 1];
    // Project onto the segment in a local flat plane (fine at city scale).
    const ax = (a.lng - pt.lng) * cos, ay = a.lat - pt.lat;
    const bx = (b.lng - pt.lng) * cos, by = b.lat - pt.lat;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const qLat = a.lat + (b.lat - a.lat) * t;
    const qLng = a.lng + (b.lng - a.lng) * t;
    const d = haversineDistanceKm(pt.lat, pt.lng, qLat, qLng);
    if (d < best.distKm) best = { distKm: d, pos: i + t };
  }
  return best;
};

const distanceScore = (km, radiusKm) => {
  if (km <= FULL_MARKS_KM) return SIDE_MAX;
  if (km >= radiusKm) return 0;
  return SIDE_MAX * (1 - (km - FULL_MARKS_KM) / (radiusKm - FULL_MARKS_KM));
};

const firstPart = (s) => (String(s || '').split(',')[0] || '').trim().toLowerCase();
const textHas = (target, term) => {
  const t = String(target || '').toLowerCase();
  const full = String(term || '').trim().toLowerCase();
  const head = firstPart(term);
  return Boolean((head && t.includes(head)) || (full && t.includes(full)));
};

/**
 * @returns {{ percent: number|null, pickupKm?: number, dropKm?: number, reverse: boolean }}
 *   percent is null when the search had no pickup and no drop (nothing to match).
 */
export const scoreRouteMatch = (ride, { origin, destination, pickup, drop, radiusKm }) => {
  const path = buildRidePath(ride);
  const startName = ride?.startLocationName;
  const endName = ride?.endLocationName;
  const stops = (ride?.stops || []).map((s) => s.name);

  let total = 0;
  let sides = 0;
  let pickupPos = null;
  let dropPos = null;
  const out = { reverse: false };

  // Text-only side: also tells us direction (0 = start, 0.5 = a stop, 1 = end).
  const textSide = (term, isPickup) => {
    const own = isPickup ? startName : endName;
    const other = isPickup ? endName : startName;
    if (textHas(own, term)) return { score: SIDE_MAX, pos: isPickup ? 0 : 1 };
    if (stops.some((n) => textHas(n, term))) return { score: SIDE_MAX * 0.8, pos: 0.5 };
    if (textHas(other, term)) return { score: SIDE_MAX * 0.6, pos: isPickup ? 1 : 0 };
    return { score: 0, pos: null };
  };

  if (pickup || origin) {
    sides++;
    if (pickup && path.length) {
      const n = nearestOnPath(pickup, path);
      total += distanceScore(n.distKm, radiusKm);
      pickupPos = n.pos / Math.max(1, path.length - 1);
      out.pickupKm = Number(n.distKm.toFixed(2));
    } else {
      const t = textSide(origin, true);
      total += t.score;
      pickupPos = t.pos;
    }
  }
  if (drop || destination) {
    sides++;
    if (drop && path.length) {
      const n = nearestOnPath(drop, path);
      total += distanceScore(n.distKm, radiusKm);
      dropPos = n.pos / Math.max(1, path.length - 1);
      out.dropKm = Number(n.distKm.toFixed(2));
    } else {
      const t = textSide(destination, false);
      total += t.score;
      dropPos = t.pos;
    }
  }

  if (sides === 0) return { ...out, percent: null };

  let percent = (total / (SIDE_MAX * sides)) * 100;
  if (pickupPos != null && dropPos != null && pickupPos >= dropPos) {
    out.reverse = true;
    percent *= 0.3;
  }
  return { ...out, percent: Math.round(Math.max(0, Math.min(100, percent))) };
};
