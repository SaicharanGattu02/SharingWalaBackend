import { prisma } from '../../config/db.js';
import { ApiError } from '../../utils/apiError.js';
import { toAbsoluteUrl } from '../../utils/urlHelper.js';
import { createNotification } from '../notification/notification.service.js';
import { getParkingKycStatus } from '../parking/parking.service.js';

/**
 * HomelyStay: people list a room or their home, travellers request a stay,
 * the host accepts, and the guest pays the host directly at the stay.
 *
 * Booking lifecycle:
 *   PENDING -> CONFIRMED -> CHECKED_IN -> COMPLETED
 *   PENDING -> REJECTED (host, or auto when another request is confirmed / check-in passes)
 *   PENDING | CONFIRMED -> CANCELLED (guest or host, before check-in)
 *
 * Dates are calendar dates ("YYYY-MM-DD"), stored as @db.Date (UTC midnight).
 * A booking occupies the nights [checkIn, checkOut).
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
export const MAX_NIGHTS = 30;
export const MAX_ADVANCE_DAYS = 365;
/** Guests can hold at most this many open requests at once, to stop spam. */
const MAX_OPEN_REQUESTS = 5;
const ACTIVE_STATUSES = ['CONFIRMED', 'CHECKED_IN'];
const OPEN_STATUSES = ['PENDING', 'CONFIRMED', 'CHECKED_IN'];

const KYC_REQUIRED_CODE = 'HOMESTAY_KYC_REQUIRED';

// ------------------------------------------------------------------------------
// Date helpers
// ------------------------------------------------------------------------------

const parseDay = (value, label = 'Date') => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!match) throw new ApiError(400, `${label} must be in YYYY-MM-DD format.`);
  const [, y, m, d] = match.map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    throw new ApiError(400, `${label} is not a valid date.`);
  }
  return date;
};

const dayString = (date) => new Date(date).toISOString().slice(0, 10);

/** Today's calendar date in India, as UTC midnight. */
const todayIst = () => {
  const now = new Date(Date.now() + IST_OFFSET_MS);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
};

const nightsBetween = (checkIn, checkOut) => Math.round((checkOut - checkIn) / DAY_MS);

const nightsOf = (checkIn, checkOut) => {
  const out = [];
  for (let t = checkIn.getTime(); t < checkOut.getTime(); t += DAY_MS) {
    out.push(dayString(new Date(t)));
  }
  return out;
};

/** Validates a requested date range and returns parsed dates + night count. */
const parseRange = (checkInRaw, checkOutRaw) => {
  const checkIn = parseDay(checkInRaw, 'Check-in date');
  const checkOut = parseDay(checkOutRaw, 'Check-out date');
  const today = todayIst();
  if (checkIn < today) throw new ApiError(400, 'Check-in date cannot be in the past.');
  if (checkOut <= checkIn) throw new ApiError(400, 'Check-out must be at least one day after check-in.');
  const nights = nightsBetween(checkIn, checkOut);
  if (nights > MAX_NIGHTS) throw new ApiError(400, `You can book up to ${MAX_NIGHTS} nights at a time.`);
  if (checkIn > new Date(today.getTime() + MAX_ADVANCE_DAYS * DAY_MS)) {
    throw new ApiError(400, 'Bookings can be made up to one year in advance.');
  }
  return { checkIn, checkOut, nights };
};

// ------------------------------------------------------------------------------
// Formatting
// ------------------------------------------------------------------------------

const toRadians = (deg) => (deg * Math.PI) / 180;
const haversineKm = (lat1, lon1, lat2, lon2) => {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const money = (n) => Number(Number(n || 0).toFixed(2));
const asArray = (v) => (Array.isArray(v) ? v : []);

const hostSelect = {
  select: {
    id: true,
    displayName: true,
    avatarUrl: true,
    phone: true,
    createdAt: true,
  },
};

const guestSelect = {
  select: { id: true, displayName: true, avatarUrl: true, phone: true },
};

const formatPerson = (user, { withPhone = false } = {}) =>
  user
    ? {
        id: user.id,
        displayName: user.displayName || 'SharingWala user',
        avatarUrl: user.avatarUrl ? toAbsoluteUrl(user.avatarUrl) : null,
        ...(withPhone ? { phone: user.phone || null } : {}),
        ...(user.createdAt ? { memberSince: user.createdAt } : {}),
      }
    : null;

/**
 * @param revealPrivate full address, exact pin and host phone: only for the host
 *        themself or a guest holding a confirmed booking.
 */
const formatStay = (stay, { userLat = null, userLng = null, revealPrivate = false, viewerId = null } = {}) => {
  const lat = Number(stay.latitude);
  const lng = Number(stay.longitude);
  const distanceKm =
    Number.isFinite(userLat) && Number.isFinite(userLng)
      ? Number(haversineKm(userLat, userLng, lat, lng).toFixed(1))
      : null;
  const images = asArray(stay.images).map((u) => toAbsoluteUrl(u)).filter(Boolean);

  return {
    id: stay.id,
    title: stay.title,
    description: stay.description || '',
    stayType: stay.stayType,
    area: stay.area || '',
    city: stay.city,
    locationLabel: [stay.area, stay.city].filter(Boolean).join(', '),
    // Approximate pin (~1 km) until the booking is confirmed, so a home is never exposed publicly.
    latitude: revealPrivate ? lat : Number(lat.toFixed(2)),
    longitude: revealPrivate ? lng : Number(lng.toFixed(2)),
    isExactLocation: revealPrivate,
    address: revealPrivate ? stay.address : null,
    distanceKm,
    pricePerNight: money(stay.pricePerNight),
    maxGuests: stay.maxGuests,
    bedrooms: stay.bedrooms,
    beds: stay.beds,
    bathrooms: stay.bathrooms,
    amenities: asArray(stay.amenities),
    houseRules: stay.houseRules || '',
    checkInTime: stay.checkInTime,
    checkOutTime: stay.checkOutTime,
    images,
    coverImage: images[0] || null,
    rating: stay.ratingCount > 0 ? Number(Number(stay.ratingAvg).toFixed(1)) : null,
    ratingCount: stay.ratingCount,
    isNew: stay.ratingCount === 0,
    isActive: stay.isActive,
    isSuspended: stay.isSuspended,
    paymentMode: 'PAY_AT_STAY',
    paymentNote: 'Pay the host directly at check-in (cash or UPI).',
    host: stay.host ? formatPerson(stay.host, { withPhone: revealPrivate }) : null,
    isOwnStay: Boolean(viewerId && stay.hostId === viewerId),
    createdAt: stay.createdAt,
    updatedAt: stay.updatedAt,
  };
};

const STATUS_LABELS = {
  PENDING: 'Waiting for host',
  CONFIRMED: 'Confirmed',
  CHECKED_IN: 'Checked in',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  REJECTED: 'Declined',
};

const formatBooking = (booking, viewerId) => {
  const isHost = booking.stay?.hostId === viewerId;
  const isGuest = booking.guestId === viewerId;
  const today = todayIst();
  const checkIn = new Date(booking.checkIn);
  const checkOut = new Date(booking.checkOut);
  const revealPrivate = isHost || (isGuest && ACTIVE_STATUSES.includes(booking.status));
  const beforeCheckIn = today < checkIn;

  return {
    id: booking.id,
    status: booking.status,
    statusLabel: STATUS_LABELS[booking.status] || booking.status,
    role: isHost ? 'host' : 'guest',
    checkIn: dayString(checkIn),
    checkOut: dayString(checkOut),
    nights: booking.nights,
    guests: booking.guests,
    pricePerNight: money(booking.pricePerNight),
    totalAmount: money(booking.totalAmount),
    paymentMode: booking.paymentMode,
    paymentNote: `Pay ₹${money(booking.totalAmount)} directly to the host at check-in.`,
    messageToHost: booking.messageToHost || '',
    rejectedReason: booking.rejectedReason || null,
    cancelReason: booking.cancelReason || null,
    cancelledBy: booking.cancelledBy || null,
    createdAt: booking.createdAt,
    acceptedAt: booking.acceptedAt,
    checkedInAt: booking.checkedInAt,
    completedAt: booking.completedAt,
    stay: booking.stay ? formatStay(booking.stay, { revealPrivate, viewerId }) : null,
    guest: formatPerson(booking.guest, { withPhone: isHost && booking.status !== 'REJECTED' }),
    review: booking.review
      ? { rating: booking.review.rating, comment: booking.review.comment || '', createdAt: booking.review.createdAt }
      : null,
    // What the app should offer on this card. Keeps the UI dumb and consistent.
    actions: {
      canAccept: isHost && booking.status === 'PENDING',
      canReject: isHost && booking.status === 'PENDING',
      canCancel:
        (isGuest && ['PENDING', 'CONFIRMED'].includes(booking.status) && beforeCheckIn) ||
        (isHost && booking.status === 'CONFIRMED' && beforeCheckIn),
      canCheckIn: isHost && booking.status === 'CONFIRMED' && today >= checkIn && today <= checkOut,
      canComplete: isHost && booking.status === 'CHECKED_IN',
      canReview: isGuest && booking.status === 'COMPLETED' && !booking.review,
      canChat: ['PENDING', 'CONFIRMED', 'CHECKED_IN'].includes(booking.status),
      canCall: revealPrivate && ACTIVE_STATUSES.includes(booking.status),
    },
  };
};

const bookingInclude = {
  stay: { include: { host: hostSelect } },
  guest: guestSelect,
  review: true,
};

/** App screen a notification opens (GoRouter path; the app reads the query). */
const routeFor = ({ screen, bookingId, stayId }) => {
  if (bookingId && ['homestay_trip', 'homestay_host_booking', 'homestay_review'].includes(screen)) {
    return `/homestay/booking?id=${bookingId}`;
  }
  if (stayId && screen === 'homestay_stay') return `/homestay/stay?id=${stayId}`;
  if (screen === 'homestay_my_stays') return '/homestay/hosting?tab=2';
  return '/homestay';
};

const notify = async (userId, title, message, data = {}) => {
  try {
    await createNotification({
      userId,
      type: 'HOMESTAY_UPDATE',
      title,
      message,
      data: { module: 'homestay', route: routeFor(data), ...data },
    });
  } catch (err) {
    console.error('[HomelyStay] notification failed:', err.message);
  }
};

// ------------------------------------------------------------------------------
// Verification (reuses the existing Parking KYC: Aadhaar + selfie + verified phone)
// ------------------------------------------------------------------------------

const ensureVerified = async (userId, action) => {
  const kyc = await getParkingKycStatus(userId);
  if (!kyc?.isApproved) {
    const pending = kyc?.verificationStatus === 'PENDING';
    throw new ApiError(
      403,
      pending
        ? `Your ID verification is under review. You can ${action} once it is approved.`
        : `Please verify your identity to ${action}. It keeps hosts and guests safe.`,
      [],
      '',
      KYC_REQUIRED_CODE,
      { verificationStatus: kyc?.verificationStatus || 'NOT_SUBMITTED' }
    );
  }
};

// ------------------------------------------------------------------------------
// Housekeeping: settle stays whose dates have passed (runs lazily on reads)
// ------------------------------------------------------------------------------

const settleExpired = async (where = {}) => {
  const today = todayIst();
  try {
    await prisma.$transaction([
      // Host never answered before check-in day ended.
      prisma.homeStayBooking.updateMany({
        where: { ...where, status: 'PENDING', checkIn: { lt: today } },
        data: {
          status: 'REJECTED',
          rejectedAt: new Date(),
          rejectedReason: 'The host did not respond before the check-in date.',
        },
      }),
      // Check-out date has passed: the stay is done.
      prisma.homeStayBooking.updateMany({
        where: { ...where, status: { in: ACTIVE_STATUSES }, checkOut: { lt: today } },
        data: { status: 'COMPLETED', completedAt: new Date() },
      }),
    ]);
  } catch (err) {
    console.error('[HomelyStay] settleExpired failed:', err.message);
  }
};

const lockStay = (tx, stayId) => tx.$queryRaw`SELECT id FROM home_stays WHERE id = ${stayId} FOR UPDATE`;

const findConflicts = (db, stayId, checkIn, checkOut, excludeId = null) =>
  db.homeStayBooking.findMany({
    where: {
      stayId,
      status: { in: ACTIVE_STATUSES },
      checkIn: { lt: checkOut },
      checkOut: { gt: checkIn },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true, checkIn: true, checkOut: true },
  });

const blockedNightsIn = (stay, checkIn, checkOut) => {
  const blocked = new Set(asArray(stay.blockedDates));
  return nightsOf(checkIn, checkOut).filter((d) => blocked.has(d));
};

const liveStayWhere = { deletedAt: null, isActive: true, isSuspended: false };

const getLiveStay = async (db, stayId) => {
  const stay = await db.homeStay.findFirst({
    where: { id: stayId, deletedAt: null },
    include: { host: hostSelect },
  });
  if (!stay) throw new ApiError(404, 'This stay is no longer available.');
  return stay;
};

const getOwnedStay = async (hostId, stayId) => {
  const stay = await prisma.homeStay.findFirst({
    where: { id: stayId, deletedAt: null },
    include: { host: hostSelect },
  });
  if (!stay || stay.hostId !== hostId) throw new ApiError(404, 'Stay not found in your listings.');
  return stay;
};

// ------------------------------------------------------------------------------
// Profile section summary
// ------------------------------------------------------------------------------

/** One call that powers the "HomelyStay" card in the profile screen. */
export const getProfileSummary = async (userId) => {
  await settleExpired({ OR: [{ guestId: userId }, { stay: { hostId: userId } }] });
  const today = todayIst();

  const [kyc, listings, activeListings, pendingRequests, upcomingHosting, upcomingTrips, reviewsDue] =
    await Promise.all([
      getParkingKycStatus(userId).catch(() => null),
      prisma.homeStay.count({ where: { hostId: userId, deletedAt: null } }),
      prisma.homeStay.count({ where: { hostId: userId, ...liveStayWhere } }),
      prisma.homeStayBooking.count({ where: { stay: { hostId: userId }, status: 'PENDING' } }),
      prisma.homeStayBooking.count({
        where: { stay: { hostId: userId }, status: { in: ACTIVE_STATUSES }, checkOut: { gte: today } },
      }),
      prisma.homeStayBooking.count({
        where: { guestId: userId, status: { in: OPEN_STATUSES }, checkOut: { gte: today } },
      }),
      prisma.homeStayBooking.count({ where: { guestId: userId, status: 'COMPLETED', review: { is: null } } }),
    ]);

  return {
    verification: {
      isVerified: Boolean(kyc?.isApproved),
      status: kyc?.verificationStatus || 'NOT_SUBMITTED',
    },
    isHost: listings > 0,
    host: {
      listings,
      activeListings,
      pendingRequests,
      upcomingBookings: upcomingHosting,
    },
    guest: {
      upcomingTrips,
      reviewsDue,
    },
    badgeCount: pendingRequests + reviewsDue,
  };
};

// ------------------------------------------------------------------------------
// Host: listings
// ------------------------------------------------------------------------------

export const createStay = async (hostId, payload) => {
  await ensureVerified(hostId, 'list your home');

  const count = await prisma.homeStay.count({ where: { hostId, deletedAt: null } });
  if (count >= 10) throw new ApiError(400, 'You can have up to 10 stays listed.');

  const stay = await prisma.homeStay.create({
    data: {
      hostId,
      title: payload.title,
      description: payload.description || '',
      stayType: payload.stayType,
      address: payload.address,
      area: payload.area || null,
      city: payload.city,
      latitude: payload.latitude,
      longitude: payload.longitude,
      pricePerNight: payload.pricePerNight,
      maxGuests: payload.maxGuests,
      bedrooms: payload.bedrooms,
      beds: payload.beds,
      bathrooms: payload.bathrooms,
      amenities: payload.amenities || [],
      houseRules: payload.houseRules || '',
      checkInTime: payload.checkInTime || '12:00',
      checkOutTime: payload.checkOutTime || '11:00',
      images: payload.images,
      blockedDates: [],
      isActive: payload.isActive ?? true,
    },
    include: { host: hostSelect },
  });
  return formatStay(stay, { revealPrivate: true, viewerId: hostId });
};

export const updateStay = async (hostId, stayId, payload) => {
  await getOwnedStay(hostId, stayId);
  if (Object.keys(payload).length === 0) throw new ApiError(400, 'Nothing to update.');
  const data = { ...payload };
  if ('area' in data) data.area = data.area || null;

  const stay = await prisma.homeStay.update({
    where: { id: stayId },
    data,
    include: { host: hostSelect },
  });
  return formatStay(stay, { revealPrivate: true, viewerId: hostId });
};

export const setStayActive = async (hostId, stayId, isActive) => {
  const existing = await getOwnedStay(hostId, stayId);
  if (isActive && existing.isSuspended) {
    throw new ApiError(
      403,
      `This stay was paused by SharingWala${existing.suspendedReason ? `: ${existing.suspendedReason}` : ''}. Contact support to restore it.`
    );
  }
  const stay = await prisma.homeStay.update({
    where: { id: stayId },
    data: { isActive },
    include: { host: hostSelect },
  });
  return formatStay(stay, { revealPrivate: true, viewerId: hostId });
};

export const setBlockedDates = async (hostId, stayId, dates) => {
  await getOwnedStay(hostId, stayId);
  const today = dayString(todayIst());
  const unique = [...new Set(dates.map((d) => dayString(parseDay(d))))].filter((d) => d >= today).sort();

  if (unique.length > 0) {
    const confirmed = await prisma.homeStayBooking.findMany({
      where: { stayId, status: { in: ACTIVE_STATUSES }, checkOut: { gt: parseDay(unique[0]) } },
      select: { checkIn: true, checkOut: true },
    });
    const booked = new Set(confirmed.flatMap((b) => nightsOf(new Date(b.checkIn), new Date(b.checkOut))));
    const clash = unique.filter((d) => booked.has(d));
    if (clash.length > 0) {
      throw new ApiError(409, `These dates already have a confirmed guest: ${clash.join(', ')}`);
    }
  }

  await prisma.homeStay.update({ where: { id: stayId }, data: { blockedDates: unique } });
  return { stayId, blockedDates: unique };
};

export const deleteStay = async (hostId, stayId) => {
  await getOwnedStay(hostId, stayId);
  const today = todayIst();
  const upcoming = await prisma.homeStayBooking.count({
    where: { stayId, status: { in: ACTIVE_STATUSES }, checkOut: { gte: today } },
  });
  if (upcoming > 0) {
    throw new ApiError(
      409,
      'You have confirmed guests for this stay. Cancel or complete those bookings before removing it, or pause the listing instead.'
    );
  }

  const pending = await prisma.homeStayBooking.findMany({
    where: { stayId, status: 'PENDING' },
    select: { id: true, guestId: true },
  });

  await prisma.$transaction([
    prisma.homeStayBooking.updateMany({
      where: { stayId, status: 'PENDING' },
      data: { status: 'REJECTED', rejectedAt: new Date(), rejectedReason: 'The host removed this listing.' },
    }),
    prisma.homeStay.update({ where: { id: stayId }, data: { deletedAt: new Date(), isActive: false } }),
  ]);

  await Promise.all(
    pending.map((b) =>
      notify(b.guestId, 'Stay request closed', 'The host removed this listing. Find another homely stay nearby.', {
        bookingId: b.id,
        stayId,
      })
    )
  );
  return { id: stayId, deleted: true };
};

export const getMyStays = async (hostId) => {
  await settleExpired({ stay: { hostId } });
  const today = todayIst();
  const stays = await prisma.homeStay.findMany({
    where: { hostId, deletedAt: null },
    include: {
      host: hostSelect,
      bookings: {
        where: { OR: [{ status: 'PENDING' }, { status: { in: ACTIVE_STATUSES }, checkOut: { gte: today } }] },
        select: { status: true },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  return stays.map((stay) => ({
    ...formatStay(stay, { revealPrivate: true, viewerId: hostId }),
    blockedDates: asArray(stay.blockedDates),
    suspendedReason: stay.isSuspended ? stay.suspendedReason || null : null,
    pendingRequests: stay.bookings.filter((b) => b.status === 'PENDING').length,
    upcomingBookings: stay.bookings.filter((b) => b.status !== 'PENDING').length,
  }));
};

// ------------------------------------------------------------------------------
// Guest: discovery
// ------------------------------------------------------------------------------

export const searchStays = async (viewerId, q) => {
  const userLat = Number.isFinite(q.lat) ? q.lat : null;
  const userLng = Number.isFinite(q.lng) ? q.lng : null;
  const hasGeo = userLat !== null && userLng !== null;

  let range = null;
  if (q.checkIn || q.checkOut) {
    if (!q.checkIn || !q.checkOut) throw new ApiError(400, 'Pick both check-in and check-out dates.');
    range = parseRange(q.checkIn, q.checkOut);
  }

  const where = { ...liveStayWhere, host: { deletedAt: null } };
  if (q.guests) where.maxGuests = { gte: q.guests };
  if (q.stayType) where.stayType = q.stayType;
  if (q.minPrice !== undefined || q.maxPrice !== undefined) {
    where.pricePerNight = {
      ...(q.minPrice !== undefined ? { gte: q.minPrice } : {}),
      ...(q.maxPrice !== undefined ? { lte: q.maxPrice } : {}),
    };
  }
  if (q.city) where.city = { contains: q.city };
  if (q.query) {
    where.OR = [
      { title: { contains: q.query } },
      { area: { contains: q.query } },
      { city: { contains: q.query } },
      { description: { contains: q.query } },
    ];
  }
  if (hasGeo && q.radiusKm) {
    // Cheap bounding box in SQL; exact distance is checked below.
    const dLat = q.radiusKm / 111;
    const dLng = q.radiusKm / (111 * Math.max(Math.cos(toRadians(userLat)), 0.01));
    where.latitude = { gte: userLat - dLat, lte: userLat + dLat };
    where.longitude = { gte: userLng - dLng, lte: userLng + dLng };
  }

  const stays = await prisma.homeStay.findMany({
    where,
    include: { host: hostSelect },
    take: 500,
    orderBy: { createdAt: 'desc' },
  });

  let unavailable = new Set();
  if (range && stays.length > 0) {
    const conflicts = await prisma.homeStayBooking.findMany({
      where: {
        stayId: { in: stays.map((s) => s.id) },
        status: { in: ACTIVE_STATUSES },
        checkIn: { lt: range.checkOut },
        checkOut: { gt: range.checkIn },
      },
      select: { stayId: true },
    });
    unavailable = new Set(conflicts.map((c) => c.stayId));
    stays.forEach((s) => {
      if (blockedNightsIn(s, range.checkIn, range.checkOut).length > 0) unavailable.add(s.id);
    });
  }

  let results = stays
    .filter((s) => !unavailable.has(s.id))
    .map((s) => {
      const card = formatStay(s, { userLat, userLng, viewerId });
      return range
        ? { ...card, nights: range.nights, totalAmount: money(card.pricePerNight * range.nights) }
        : card;
    })
    .filter((s) => !(hasGeo && q.radiusKm && s.distanceKm !== null && s.distanceKm > q.radiusKm));

  const sort = q.sort || (hasGeo ? 'distance' : 'recommended');
  const byRating = (a, b) => (b.rating ?? 0) - (a.rating ?? 0) || b.ratingCount - a.ratingCount;
  const sorters = {
    distance: (a, b) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9),
    price_low: (a, b) => a.pricePerNight - b.pricePerNight,
    price_high: (a, b) => b.pricePerNight - a.pricePerNight,
    rating: byRating,
    recommended: (a, b) =>
      // rated & close first, gently
      (b.rating ?? 3.5) - (a.rating ?? 3.5) + ((a.distanceKm ?? 0) - (b.distanceKm ?? 0)) / 20,
  };
  results.sort(sorters[sort] || sorters.recommended);

  const total = results.length;
  const start = (q.page - 1) * q.limit;
  results = results.slice(start, start + q.limit);

  return {
    stays: results,
    pagination: { page: q.page, limit: q.limit, total, hasMore: start + q.limit < total },
  };
};

export const getStayDetails = async (viewerId, stayId) => {
  const stay = await getLiveStay(prisma, stayId);
  const isHost = Boolean(viewerId) && stay.hostId === viewerId;
  const isLive = stay.isActive && !stay.isSuspended;
  if (!isLive && !isHost) throw new ApiError(404, 'This stay is not taking bookings right now.');

  const today = todayIst();
  const [booked, reviews, confirmedForViewer, hostStats] = await Promise.all([
    prisma.homeStayBooking.findMany({
      where: { stayId, status: { in: ACTIVE_STATUSES }, checkOut: { gt: today } },
      select: { checkIn: true, checkOut: true },
      orderBy: { checkIn: 'asc' },
    }),
    prisma.homeStayReview.findMany({
      where: { stayId },
      include: { reviewer: guestSelect },
      orderBy: { createdAt: 'desc' },
      take: 5,
    }),
    viewerId
      ? prisma.homeStayBooking.findFirst({
          where: { stayId, guestId: viewerId, status: { in: ACTIVE_STATUSES } },
          select: { id: true },
        })
      : null,
    prisma.homeStayBooking.count({ where: { stay: { hostId: stay.hostId }, status: 'COMPLETED' } }),
  ]);

  return {
    ...formatStay(stay, { revealPrivate: isHost || Boolean(confirmedForViewer), viewerId }),
    // The calendar greys these nights out.
    unavailableDates: [
      ...new Set([
        ...booked.flatMap((b) => nightsOf(new Date(b.checkIn), new Date(b.checkOut))),
        ...asArray(stay.blockedDates),
      ]),
    ]
      .filter((d) => d >= dayString(today))
      .sort(),
    hostStaysCompleted: hostStats,
    recentReviews: reviews.map((r) => ({
      id: r.id,
      rating: r.rating,
      comment: r.comment || '',
      createdAt: r.createdAt,
      reviewer: formatPerson(r.reviewer),
    })),
    limits: { maxNights: MAX_NIGHTS, maxAdvanceDays: MAX_ADVANCE_DAYS },
  };
};

export const getStayReviews = async (stayId, { page = 1, limit = 20 } = {}) => {
  const p = Math.max(1, Number(page) || 1);
  const l = Math.min(50, Math.max(1, Number(limit) || 20));
  const [total, reviews] = await Promise.all([
    prisma.homeStayReview.count({ where: { stayId } }),
    prisma.homeStayReview.findMany({
      where: { stayId },
      include: { reviewer: guestSelect },
      orderBy: { createdAt: 'desc' },
      skip: (p - 1) * l,
      take: l,
    }),
  ]);
  return {
    reviews: reviews.map((r) => ({
      id: r.id,
      rating: r.rating,
      comment: r.comment || '',
      createdAt: r.createdAt,
      reviewer: formatPerson(r.reviewer),
    })),
    pagination: { page: p, limit: l, total, hasMore: p * l < total },
  };
};

/** Price + availability check shown before the guest taps "Request to book". */
export const getQuote = async (viewerId, stayId, { checkIn, checkOut, guests }) => {
  const stay = await getLiveStay(prisma, stayId);
  const range = parseRange(checkIn, checkOut);
  const problems = [];

  if (!stay.isActive || stay.isSuspended) problems.push('This stay is not taking bookings right now.');
  if (stay.hostId === viewerId) problems.push('This is your own stay.');
  if (guests > stay.maxGuests) problems.push(`This stay fits up to ${stay.maxGuests} guests.`);
  const blocked = blockedNightsIn(stay, range.checkIn, range.checkOut);
  if (blocked.length) problems.push(`The host is unavailable on ${blocked.join(', ')}.`);
  const conflicts = await findConflicts(prisma, stayId, range.checkIn, range.checkOut);
  if (conflicts.length) problems.push('Some of these nights are already booked.');

  const pricePerNight = money(stay.pricePerNight);
  return {
    stayId,
    checkIn: dayString(range.checkIn),
    checkOut: dayString(range.checkOut),
    nights: range.nights,
    guests,
    pricePerNight,
    totalAmount: money(pricePerNight * range.nights),
    paymentMode: 'PAY_AT_STAY',
    paymentNote: 'No online payment. Pay the host directly at check-in.',
    available: problems.length === 0,
    message: problems[0] || 'Your dates are available.',
  };
};

// ------------------------------------------------------------------------------
// Bookings
// ------------------------------------------------------------------------------

export const createBooking = async (guestId, payload) => {
  await ensureVerified(guestId, 'book a stay');
  const range = parseRange(payload.checkIn, payload.checkOut);

  const openCount = await prisma.homeStayBooking.count({ where: { guestId, status: 'PENDING' } });
  if (openCount >= MAX_OPEN_REQUESTS) {
    throw new ApiError(
      429,
      `You already have ${MAX_OPEN_REQUESTS} requests waiting for hosts. Cancel one or wait for a reply.`
    );
  }

  const booking = await prisma.$transaction(async (tx) => {
    const stay = await getLiveStay(tx, payload.stayId);
    if (!stay.isActive || stay.isSuspended) throw new ApiError(400, 'This stay is not taking bookings right now.');
    if (stay.hostId === guestId) throw new ApiError(400, 'You cannot book your own stay.');
    if (payload.guests > stay.maxGuests) {
      throw new ApiError(400, `This stay fits up to ${stay.maxGuests} guests.`);
    }

    await lockStay(tx, stay.id);

    const blocked = blockedNightsIn(stay, range.checkIn, range.checkOut);
    if (blocked.length) throw new ApiError(409, `The host is unavailable on ${blocked.join(', ')}.`);
    const conflicts = await findConflicts(tx, stay.id, range.checkIn, range.checkOut);
    if (conflicts.length) throw new ApiError(409, 'Some of these nights were just booked. Please pick other dates.');

    const duplicate = await tx.homeStayBooking.findFirst({
      where: {
        stayId: stay.id,
        guestId,
        status: { in: OPEN_STATUSES },
        checkIn: { lt: range.checkOut },
        checkOut: { gt: range.checkIn },
      },
      select: { id: true },
    });
    if (duplicate) throw new ApiError(409, 'You already have a request for these dates at this stay.');

    const pricePerNight = money(stay.pricePerNight);
    return tx.homeStayBooking.create({
      data: {
        stayId: stay.id,
        guestId,
        checkIn: range.checkIn,
        checkOut: range.checkOut,
        nights: range.nights,
        guests: payload.guests,
        pricePerNight,
        totalAmount: money(pricePerNight * range.nights),
        messageToHost: payload.messageToHost || null,
      },
      include: bookingInclude,
    });
  });

  await notify(
    booking.stay.hostId,
    'New stay request 🏡',
    `${booking.guest?.displayName || 'A guest'} wants to stay ${booking.nights} night${booking.nights > 1 ? 's' : ''} from ${dayString(booking.checkIn)}. Tap to respond.`,
    { bookingId: booking.id, stayId: booking.stayId, screen: 'homestay_host_booking' }
  );

  return formatBooking(booking, guestId);
};

const loadBookingFor = async (db, bookingId, userId) => {
  const booking = await db.homeStayBooking.findUnique({ where: { id: bookingId }, include: bookingInclude });
  if (!booking || (booking.guestId !== userId && booking.stay?.hostId !== userId)) {
    throw new ApiError(404, 'Booking not found.');
  }
  return booking;
};

export const getBooking = async (userId, bookingId) => {
  await settleExpired({ id: bookingId });
  return formatBooking(await loadBookingFor(prisma, bookingId, userId), userId);
};

const listBookings = async (userId, where, { status, page, limit }) => {
  const today = todayIst();
  const filter = { ...where };
  if (status === 'UPCOMING') {
    filter.status = { in: OPEN_STATUSES };
    filter.checkOut = { gte: today };
  } else if (status === 'PAST') {
    filter.status = { in: ['COMPLETED', 'CANCELLED', 'REJECTED'] };
  } else if (status) {
    filter.status = status;
  }

  const [total, rows] = await Promise.all([
    prisma.homeStayBooking.count({ where: filter }),
    prisma.homeStayBooking.findMany({
      where: filter,
      include: bookingInclude,
      orderBy: status === 'UPCOMING' ? { checkIn: 'asc' } : { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  return {
    bookings: rows.map((b) => formatBooking(b, userId)),
    pagination: { page, limit, total, hasMore: page * limit < total },
  };
};

export const getMyTrips = async (guestId, query) => {
  await settleExpired({ guestId });
  return listBookings(guestId, { guestId }, query);
};

export const getHostBookings = async (hostId, query, stayId = null) => {
  if (stayId) await getOwnedStay(hostId, stayId);
  await settleExpired({ stay: { hostId } });
  return listBookings(hostId, stayId ? { stayId } : { stay: { hostId } }, query);
};

export const acceptBooking = async (hostId, bookingId) => {
  const { booking, autoRejected } = await prisma.$transaction(async (tx) => {
    const existing = await loadBookingFor(tx, bookingId, hostId);
    if (existing.stay.hostId !== hostId) throw new ApiError(403, 'Only the host can accept this request.');
    await lockStay(tx, existing.stayId);

    const current = await tx.homeStayBooking.findUnique({ where: { id: bookingId }, include: bookingInclude });
    if (current.status === 'CONFIRMED') return { booking: current, autoRejected: [] };
    if (current.status !== 'PENDING') {
      throw new ApiError(400, `This request is already ${STATUS_LABELS[current.status].toLowerCase()}.`);
    }
    if (new Date(current.checkIn) < todayIst()) throw new ApiError(400, 'The check-in date for this request has passed.');

    const conflicts = await findConflicts(tx, current.stayId, current.checkIn, current.checkOut, current.id);
    if (conflicts.length) throw new ApiError(409, 'You already confirmed another guest for some of these nights.');

    const saved = await tx.homeStayBooking.update({
      where: { id: bookingId },
      data: { status: 'CONFIRMED', acceptedAt: new Date() },
      include: bookingInclude,
    });

    // Other requests for overlapping nights can no longer be honoured.
    const overlapping = await tx.homeStayBooking.findMany({
      where: {
        stayId: current.stayId,
        status: 'PENDING',
        id: { not: current.id },
        checkIn: { lt: current.checkOut },
        checkOut: { gt: current.checkIn },
      },
      select: { id: true, guestId: true },
    });
    if (overlapping.length) {
      await tx.homeStayBooking.updateMany({
        where: { id: { in: overlapping.map((o) => o.id) } },
        data: {
          status: 'REJECTED',
          rejectedAt: new Date(),
          rejectedReason: 'These dates were booked by another guest.',
        },
      });
    }
    return { booking: saved, autoRejected: overlapping };
  });

  await notify(
    booking.guestId,
    'Your stay is confirmed 🎉',
    `${booking.stay.title} on ${dayString(booking.checkIn)}. Pay ₹${money(booking.totalAmount)} to the host at check-in.`,
    { bookingId: booking.id, stayId: booking.stayId, screen: 'homestay_trip' }
  );
  await Promise.all(
    autoRejected.map((o) =>
      notify(o.guestId, 'Stay request declined', 'Those dates were booked by another guest. Try nearby stays.', {
        bookingId: o.id,
        stayId: booking.stayId,
        screen: 'homestay_trip',
      })
    )
  );
  return formatBooking(booking, hostId);
};

export const rejectBooking = async (hostId, bookingId, reason) => {
  const existing = await loadBookingFor(prisma, bookingId, hostId);
  if (existing.stay.hostId !== hostId) throw new ApiError(403, 'Only the host can decline this request.');
  if (existing.status !== 'PENDING') {
    throw new ApiError(400, `This request is already ${STATUS_LABELS[existing.status].toLowerCase()}.`);
  }
  const booking = await prisma.homeStayBooking.update({
    where: { id: bookingId },
    data: { status: 'REJECTED', rejectedAt: new Date(), rejectedReason: reason || null },
    include: bookingInclude,
  });
  await notify(
    booking.guestId,
    'Stay request declined',
    `The host couldn't host you at ${booking.stay.title}${reason ? `: ${reason}` : ''}. Try other stays nearby.`,
    { bookingId, stayId: booking.stayId, screen: 'homestay_trip' }
  );
  return formatBooking(booking, hostId);
};

export const cancelBooking = async (userId, bookingId, reason) => {
  const existing = await loadBookingFor(prisma, bookingId, userId);
  const isHost = existing.stay.hostId === userId;
  const beforeCheckIn = todayIst() < new Date(existing.checkIn);

  if (isHost) {
    if (existing.status === 'PENDING') throw new ApiError(400, 'Decline the request instead of cancelling it.');
    if (existing.status !== 'CONFIRMED') throw new ApiError(400, 'Only confirmed bookings can be cancelled.');
    if (!reason) throw new ApiError(400, 'Please tell the guest why you are cancelling.');
  } else if (!['PENDING', 'CONFIRMED'].includes(existing.status)) {
    throw new ApiError(400, `This booking is already ${STATUS_LABELS[existing.status].toLowerCase()}.`);
  }
  if (existing.status === 'CONFIRMED' && !beforeCheckIn) {
    throw new ApiError(400, 'A booking can only be cancelled before the check-in date. Contact the other person via chat.');
  }

  const booking = await prisma.homeStayBooking.update({
    where: { id: bookingId },
    data: {
      status: 'CANCELLED',
      cancelledAt: new Date(),
      cancelledBy: isHost ? 'host' : 'guest',
      cancelReason: reason || null,
    },
    include: bookingInclude,
  });

  const otherId = isHost ? booking.guestId : booking.stay.hostId;
  await notify(
    otherId,
    isHost ? 'Host cancelled your stay' : 'Guest cancelled their stay',
    isHost
      ? `${booking.stay.title} on ${dayString(booking.checkIn)} was cancelled${reason ? `: ${reason}` : ''}.`
      : `${booking.guest?.displayName || 'The guest'} cancelled ${dayString(booking.checkIn)} – ${dayString(booking.checkOut)}. Those dates are open again.`,
    { bookingId, stayId: booking.stayId, screen: isHost ? 'homestay_trip' : 'homestay_host_booking' }
  );
  return formatBooking(booking, userId);
};

export const checkInBooking = async (hostId, bookingId) => {
  const existing = await loadBookingFor(prisma, bookingId, hostId);
  if (existing.stay.hostId !== hostId) throw new ApiError(403, 'Only the host can mark check-in.');
  if (existing.status !== 'CONFIRMED') throw new ApiError(400, 'Only confirmed bookings can be checked in.');
  const today = todayIst();
  if (today < new Date(existing.checkIn)) {
    throw new ApiError(400, `Check-in opens on ${dayString(existing.checkIn)}.`);
  }
  const booking = await prisma.homeStayBooking.update({
    where: { id: bookingId },
    data: { status: 'CHECKED_IN', checkedInAt: new Date() },
    include: bookingInclude,
  });
  await notify(booking.guestId, 'Welcome! 🏡', `Enjoy your stay at ${booking.stay.title}. Use SOS anytime if you feel unsafe.`, {
    bookingId,
    stayId: booking.stayId,
    screen: 'homestay_trip',
  });
  return formatBooking(booking, hostId);
};

export const completeBooking = async (hostId, bookingId) => {
  const existing = await loadBookingFor(prisma, bookingId, hostId);
  if (existing.stay.hostId !== hostId) throw new ApiError(403, 'Only the host can complete this stay.');
  if (existing.status !== 'CHECKED_IN') throw new ApiError(400, 'Only checked-in stays can be completed.');
  const booking = await prisma.homeStayBooking.update({
    where: { id: bookingId },
    data: { status: 'COMPLETED', completedAt: new Date() },
    include: bookingInclude,
  });
  await notify(booking.guestId, 'How was your stay? ⭐', `Rate ${booking.stay.title} to help other travellers.`, {
    bookingId,
    stayId: booking.stayId,
    screen: 'homestay_review',
  });
  return formatBooking(booking, hostId);
};

export const reviewBooking = async (guestId, bookingId, { rating, comment }) => {
  await settleExpired({ id: bookingId });
  const existing = await loadBookingFor(prisma, bookingId, guestId);
  if (existing.guestId !== guestId) throw new ApiError(403, 'Only the guest can review this stay.');
  if (existing.status !== 'COMPLETED') throw new ApiError(400, 'You can review a stay once it is completed.');
  if (existing.review) throw new ApiError(409, 'You already reviewed this stay.');

  await prisma.$transaction(async (tx) => {
    await tx.homeStayReview.create({
      data: { stayId: existing.stayId, bookingId, reviewerId: guestId, rating, comment: comment || null },
    });
    const agg = await tx.homeStayReview.aggregate({
      where: { stayId: existing.stayId },
      _avg: { rating: true },
      _count: { _all: true },
    });
    await tx.homeStay.update({
      where: { id: existing.stayId },
      data: { ratingAvg: Number((agg._avg.rating || 0).toFixed(2)), ratingCount: agg._count._all },
    });
  });

  await notify(existing.stay.hostId, `New ${rating}★ review`, `${existing.guest?.displayName || 'A guest'} reviewed ${existing.stay.title}.`, {
    bookingId,
    stayId: existing.stayId,
    screen: 'homestay_stay',
  });
  return formatBooking(await loadBookingFor(prisma, bookingId, guestId), guestId);
};

// ------------------------------------------------------------------------------
// Admin moderation
// ------------------------------------------------------------------------------

export const adminListStays = async ({ search, status, page, limit }) => {
  const where = { deletedAt: null };
  if (status === 'active') Object.assign(where, { isActive: true, isSuspended: false });
  if (status === 'inactive') Object.assign(where, { isActive: false, isSuspended: false });
  if (status === 'suspended') where.isSuspended = true;
  if (search) {
    where.OR = [
      { title: { contains: search } },
      { city: { contains: search } },
      { area: { contains: search } },
      { host: { displayName: { contains: search } } },
      { host: { phone: { contains: search } } },
    ];
  }
  const [total, rows] = await Promise.all([
    prisma.homeStay.count({ where }),
    prisma.homeStay.findMany({
      where,
      include: { host: hostSelect, _count: { select: { bookings: true } } },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  return {
    stays: rows.map((s) => ({
      ...formatStay(s, { revealPrivate: true }),
      suspendedReason: s.suspendedReason || null,
      totalBookings: s._count.bookings,
    })),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
};

export const adminSetSuspended = async (stayId, { isSuspended, reason }) => {
  const stay = await prisma.homeStay.findFirst({ where: { id: stayId, deletedAt: null } });
  if (!stay) throw new ApiError(404, 'Stay not found');
  const updated = await prisma.homeStay.update({
    where: { id: stayId },
    data: { isSuspended, suspendedReason: isSuspended ? reason || null : null },
    include: { host: hostSelect },
  });
  await notify(
    stay.hostId,
    isSuspended ? 'Your stay was paused' : 'Your stay is live again',
    isSuspended
      ? `${stay.title} is hidden from guests${reason ? `: ${reason}` : ''}. Contact support for help.`
      : `${stay.title} is visible to guests again.`,
    { stayId, screen: 'homestay_my_stays' }
  );
  return formatStay(updated, { revealPrivate: true });
};

export const adminListBookings = async ({ status, search, stayId, page, limit }) => {
  const where = {};
  if (status === 'UPCOMING') {
    Object.assign(where, { status: { in: OPEN_STATUSES }, checkOut: { gte: todayIst() } });
  } else if (status === 'PAST') {
    where.status = { in: ['COMPLETED', 'CANCELLED', 'REJECTED'] };
  } else if (status) {
    where.status = status;
  }
  if (stayId) where.stayId = stayId;
  if (search) {
    where.OR = [
      { id: { contains: search } },
      { stay: { title: { contains: search } } },
      { stay: { city: { contains: search } } },
      { guest: { displayName: { contains: search } } },
      { guest: { phone: { contains: search } } },
      { stay: { host: { displayName: { contains: search } } } },
      { stay: { host: { phone: { contains: search } } } },
    ];
  }
  const [total, rows] = await Promise.all([
    prisma.homeStayBooking.count({ where }),
    prisma.homeStayBooking.findMany({
      where,
      include: bookingInclude,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  return {
    bookings: rows.map((b) => ({
      ...formatBooking(b, b.stay.hostId),
      host: formatPerson(b.stay.host, { withPhone: true }),
      guest: formatPerson(b.guest, { withPhone: true }),
    })),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
};

/** Numbers for the admin HomelyStay dashboard cards. */
export const adminStats = async () => {
  await settleExpired();
  const today = todayIst();
  const live = { deletedAt: null };
  const [
    totalStays,
    liveStays,
    suspendedStays,
    totalBookings,
    pendingRequests,
    upcoming,
    completed,
    closed,
    completedValue,
    rating,
    hosts,
  ] = await Promise.all([
    prisma.homeStay.count({ where: live }),
    prisma.homeStay.count({ where: { ...live, isActive: true, isSuspended: false } }),
    prisma.homeStay.count({ where: { ...live, isSuspended: true } }),
    prisma.homeStayBooking.count(),
    prisma.homeStayBooking.count({ where: { status: 'PENDING' } }),
    prisma.homeStayBooking.count({ where: { status: { in: ACTIVE_STATUSES }, checkOut: { gte: today } } }),
    prisma.homeStayBooking.count({ where: { status: 'COMPLETED' } }),
    prisma.homeStayBooking.count({ where: { status: { in: ['CANCELLED', 'REJECTED'] } } }),
    prisma.homeStayBooking.aggregate({ where: { status: 'COMPLETED' }, _sum: { totalAmount: true } }),
    prisma.homeStayReview.aggregate({ _avg: { rating: true }, _count: { _all: true } }),
    prisma.homeStay.groupBy({ by: ['hostId'], where: live }),
  ]);
  return {
    totalStays,
    liveStays,
    pausedStays: totalStays - liveStays - suspendedStays,
    suspendedStays,
    totalHosts: hosts.length,
    totalBookings,
    pendingRequests,
    upcomingStays: upcoming,
    completedStays: completed,
    cancelledOrRejected: closed,
    /** Paid host-to-guest directly; SharingWala collects none of it. */
    completedStayValue: money(completedValue._sum.totalAmount || 0),
    averageRating: rating._count._all ? Number((rating._avg.rating || 0).toFixed(2)) : null,
    totalReviews: rating._count._all,
  };
};

/** Safety/moderation: admin cancels a booking and both sides are told why. */
export const adminCancelBooking = async (bookingId, reason) => {
  const existing = await prisma.homeStayBooking.findUnique({ where: { id: bookingId }, include: bookingInclude });
  if (!existing) throw new ApiError(404, 'Booking not found');
  if (!OPEN_STATUSES.includes(existing.status)) {
    throw new ApiError(400, `This booking is already ${STATUS_LABELS[existing.status].toLowerCase()}.`);
  }
  const booking = await prisma.homeStayBooking.update({
    where: { id: bookingId },
    data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledBy: 'admin', cancelReason: reason },
    include: bookingInclude,
  });
  const msg = `SharingWala cancelled the stay at ${booking.stay.title} (${dayString(booking.checkIn)}): ${reason}`;
  await Promise.all([
    notify(booking.guestId, 'Stay cancelled by SharingWala', msg, { bookingId, stayId: booking.stayId, screen: 'homestay_trip' }),
    notify(booking.stay.hostId, 'Booking cancelled by SharingWala', msg, {
      bookingId,
      stayId: booking.stayId,
      screen: 'homestay_host_booking',
    }),
  ]);
  return formatBooking(booking, booking.stay.hostId);
};
