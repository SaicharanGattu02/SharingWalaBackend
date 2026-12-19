import fs from 'fs';
import path from 'path';
import { prisma } from '../../config/db.js';
import { ApiError } from '../../utils/apiError.js';
import { createNotification } from '../notification/notification.service.js';
import { getIO } from '../../config/socket.js';
import { toAbsoluteUrl } from '../../utils/urlHelper.js';
import { normalizePhone, sendMsg91Otp, verifyMsg91Otp } from '../../config/msg91.js';

const HOUR_MS = 60 * 60 * 1000;
const WEEK_HOURS = 7 * 24;
const MONTH_HOURS = 30 * 24;
/** Longest stay one booking can reach (up to 3 months = 2160 hrs). */
export const MAX_BOOKING_HOURS = 2160;
/** Most hours one extension can add. */
export const MAX_EXTEND_HOURS = 12;
/** Bookings may start a little in the past to absorb clock skew between phone and server. */
const START_SKEW_MS = 5 * 60 * 1000;

const ownerSelect = { select: { id: true, displayName: true, avatarUrl: true, phone: true } };
const customerSelect = {
  select: {
    id: true,
    displayName: true,
    avatarUrl: true,
    parkingKyc: { select: { status: true } },
    driverProfile: { select: { verificationStatus: true, licenseNumber: true } },
  },
};

const hasSubmittedDrivingLicense = (driver) =>
  Boolean(driver && driver.licenseNumber && !String(driver.licenseNumber).startsWith('DL_'));

const hasReusableDrivingLicense = (driver) =>
  hasSubmittedDrivingLicense(driver) &&
  (driver.verificationStatus === 'APPROVED' || driver.verificationStatus === 'PENDING');

const saveParkingKycImage = (rawInput, prefix, userId) => {
  if (!rawInput || typeof rawInput !== 'string') return rawInput;
  const trimmed = rawInput.trim();
  if (trimmed.startsWith('/') || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  try {
    let ext = 'jpg';
    let rawBase64 = trimmed;
    if (trimmed.startsWith('data:')) {
      const comma = trimmed.indexOf(',');
      if (comma !== -1) {
        const header = trimmed.slice(0, comma).toLowerCase();
        if (header.includes('png')) ext = 'png';
        else if (header.includes('webp')) ext = 'webp';
        rawBase64 = trimmed.slice(comma + 1);
      }
    }
    const clean = rawBase64.replace(/[\r\n\s]+/g, '');
    if (clean.length > 0) {
      const buf = Buffer.from(clean, 'base64');
      const dir = path.join(process.cwd(), 'public', 'uploads', 'parking_kyc');
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const fileName = `${prefix}_${userId}_${Date.now()}.${ext}`;
      fs.writeFileSync(path.join(dir, fileName), buf);
      return `/uploads/parking_kyc/${fileName}`;
    }
  } catch (err) {
    console.error(`[ParkingKYC] Failed saving ${prefix}:`, err.message);
  }
  throw new ApiError(400, `Could not process ${prefix} image. Please upload it again.`);
};

const maskAadhaar = (aadhaar) => {
  const digits = String(aadhaar || '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length < 4) return 'XXXX';
  return `XXXX XXXX ${digits.slice(-4)}`;
};

const formatParkingKyc = (user, kyc, driverProfile = user?.driverProfile) => {
  const phoneVerified = Boolean(user?.phoneVerifiedAt) || Boolean(kyc?.phoneVerified);
  const dlSubmitted = hasSubmittedDrivingLicense(driverProfile);
  const dlStatus = dlSubmitted ? driverProfile.verificationStatus : null;
  const aadhaarOptional = hasReusableDrivingLicense(driverProfile);
  const maskedAadhaar = kyc?.aadhaarNumber ? maskAadhaar(kyc.aadhaarNumber) : null;
  const last4 = kyc?.aadhaarNumber ? String(kyc.aadhaarNumber).replace(/\D/g, '').slice(-4) : '';

  if (kyc?.status === 'APPROVED') {
    return {
      id: kyc.id,
      verificationStatus: 'APPROVED',
      isApproved: true,
      verificationSource: 'PARKING_KYC',
      hasDrivingLicense: dlSubmitted,
      drivingLicenseStatus: dlStatus,
      drivingLicenseNumber: dlSubmitted ? driverProfile.licenseNumber : null,
      aadhaarOptional: true,
      phone: kyc.phone || user?.phone || '',
      phoneVerified: Boolean(user?.phoneVerifiedAt) && kyc.phoneVerified,
      aadhaarNumber: maskedAadhaar,
      aadhaarLast4: last4 || null,
      aadhaarPhotoUrl: kyc.aadhaarPhotoUrl ? toAbsoluteUrl(kyc.aadhaarPhotoUrl) : null,
      selfieUrl: kyc.selfieUrl ? toAbsoluteUrl(kyc.selfieUrl) : null,
      rejectedReason: kyc.rejectedReason || null,
      verifiedAt: kyc.verifiedAt || null,
      submittedAt: kyc.updatedAt || kyc.createdAt || null,
    };
  }

  if (dlSubmitted && dlStatus === 'APPROVED') {
    return {
      id: kyc?.id || null,
      verificationStatus: 'APPROVED',
      isApproved: true,
      verificationSource: 'DRIVING_LICENSE',
      hasDrivingLicense: true,
      drivingLicenseStatus: 'APPROVED',
      drivingLicenseNumber: driverProfile.licenseNumber,
      aadhaarOptional: true,
      phone: kyc?.phone || user?.phone || '',
      phoneVerified,
      aadhaarNumber: maskedAadhaar,
      aadhaarLast4: last4 || null,
      aadhaarPhotoUrl: kyc?.aadhaarPhotoUrl ? toAbsoluteUrl(kyc.aadhaarPhotoUrl) : null,
      selfieUrl: kyc?.selfieUrl ? toAbsoluteUrl(kyc.selfieUrl) : null,
      rejectedReason: null,
      verifiedAt: driverProfile.verifiedAt || null,
      submittedAt: driverProfile.updatedAt || driverProfile.createdAt || null,
    };
  }

  if (kyc) {
    return {
      id: kyc.id,
      verificationStatus: kyc.status,
      isApproved: false,
      verificationSource: 'PARKING_KYC',
      hasDrivingLicense: dlSubmitted,
      drivingLicenseStatus: dlStatus,
      drivingLicenseNumber: dlSubmitted ? driverProfile.licenseNumber : null,
      aadhaarOptional,
      phone: kyc.phone || user?.phone || '',
      phoneVerified: Boolean(user?.phoneVerifiedAt) && kyc.phoneVerified,
      aadhaarNumber: maskedAadhaar,
      aadhaarLast4: last4 || null,
      aadhaarPhotoUrl: kyc.aadhaarPhotoUrl ? toAbsoluteUrl(kyc.aadhaarPhotoUrl) : null,
      selfieUrl: kyc.selfieUrl ? toAbsoluteUrl(kyc.selfieUrl) : null,
      rejectedReason: kyc.rejectedReason || null,
      verifiedAt: kyc.verifiedAt || null,
      submittedAt: kyc.updatedAt || kyc.createdAt || null,
    };
  }

  if (dlSubmitted && (dlStatus === 'PENDING' || dlStatus === 'REJECTED' || dlStatus === 'SUSPENDED')) {
    return {
      verificationStatus: dlStatus,
      isApproved: false,
      verificationSource: 'DRIVING_LICENSE',
      hasDrivingLicense: true,
      drivingLicenseStatus: dlStatus,
      drivingLicenseNumber: driverProfile.licenseNumber,
      aadhaarOptional: dlStatus === 'PENDING',
      phone: user?.phone || '',
      phoneVerified,
      aadhaarNumber: null,
      aadhaarLast4: null,
      aadhaarPhotoUrl: null,
      selfieUrl: null,
      rejectedReason: driverProfile.rejectedReason || null,
      verifiedAt: null,
      submittedAt: driverProfile.updatedAt || driverProfile.createdAt || null,
    };
  }

  return {
    verificationStatus: 'NOT_APPLIED',
    isApproved: false,
    verificationSource: null,
    hasDrivingLicense: dlSubmitted,
    drivingLicenseStatus: dlStatus,
    drivingLicenseNumber: dlSubmitted ? driverProfile.licenseNumber : null,
    aadhaarOptional: false,
    phone: user?.phone || '',
    phoneVerified,
    aadhaarNumber: null,
    aadhaarLast4: null,
    aadhaarPhotoUrl: null,
    selfieUrl: null,
    rejectedReason: null,
    verifiedAt: null,
    submittedAt: null,
  };
};

export const getParkingKycStatus = async (userId) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      phone: true,
      avatarUrl: true,
      phoneVerifiedAt: true,
      parkingKyc: true,
      driverProfile: {
        select: {
          licenseNumber: true,
          verificationStatus: true,
          verifiedAt: true,
          rejectedReason: true,
          createdAt: true,
          updatedAt: true,
        },
      },
    },
  });
  if (!user) throw new ApiError(404, 'User not found');
  return formatParkingKyc(user, user.parkingKyc, user.driverProfile);
};

export const sendParkingKycPhoneOtp = async (userId, { phone }) => {
  const normalizedPhone = normalizePhone(phone);
  await sendMsg91Otp({ phone: normalizedPhone });
  return { phone: normalizedPhone, message: 'Verification OTP sent to your mobile number.' };
};

export const verifyParkingKycPhoneOtp = async (userId, { phone, otp, reqId }) => {
  const normalizedPhone = normalizePhone(phone);
  await verifyMsg91Otp({ phone: normalizedPhone, otp, reqId });

  const conflict = await prisma.user.findFirst({
    where: { phone: normalizedPhone, id: { not: userId }, deletedAt: null },
    select: { id: true },
  });
  if (conflict) {
    throw new ApiError(409, 'This mobile number is already linked to another account.');
  }

  const updated = await prisma.user.update({
    where: { id: userId },
    data: { phone: normalizedPhone, phoneVerifiedAt: new Date() },
    select: { phone: true, phoneVerifiedAt: true },
  });
  return {
    phone: updated.phone,
    phoneVerified: Boolean(updated.phoneVerifiedAt),
    message: 'Mobile number verified successfully.',
  };
};

export const submitParkingKyc = async (userId, payload) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      phone: true,
      avatarUrl: true,
      phoneVerifiedAt: true,
      parkingKyc: true,
      driverProfile: {
        select: {
          licenseNumber: true,
          verificationStatus: true,
          verifiedAt: true,
          rejectedReason: true,
          createdAt: true,
          updatedAt: true,
        },
      },
    },
  });
  if (!user) throw new ApiError(404, 'User not found');

  if (!user.phoneVerifiedAt) {
    throw new ApiError(
      400,
      'Please verify your mobile number with OTP before submitting Parking KYC.',
      [],
      '',
      'PHONE_VERIFICATION_REQUIRED'
    );
  }

  const dlSubmitted = hasSubmittedDrivingLicense(user.driverProfile);
  if (user.parkingKyc?.status === 'APPROVED') {
    return {
      ...formatParkingKyc(user, user.parkingKyc, user.driverProfile),
      message: 'Your Parking KYC is already verified and active.',
    };
  }
  if (dlSubmitted && user.driverProfile.verificationStatus === 'APPROVED') {
    return {
      ...formatParkingKyc(user, user.parkingKyc, user.driverProfile),
      message: 'Your identity is already verified via your approved Driving License.',
    };
  }

  const aadhaarOptional = hasReusableDrivingLicense(user.driverProfile);
  const aadhaarNumber = String(payload.aadhaarNumber || '').replace(/\D/g, '');
  const rawAadhaarPhoto = String(payload.aadhaarPhotoUrl || '').trim();

  if (!aadhaarOptional) {
    if (!/^\d{12}$/.test(aadhaarNumber)) {
      throw new ApiError(400, 'Enter a valid 12-digit Aadhaar number');
    }
    if (!rawAadhaarPhoto) {
      throw new ApiError(400, 'Aadhaar photo is required');
    }
  } else if (aadhaarNumber.length > 0 && !/^\d{12}$/.test(aadhaarNumber)) {
    throw new ApiError(400, 'Enter a valid 12-digit Aadhaar number');
  }

  const aadhaarPhotoUrl = rawAadhaarPhoto
    ? saveParkingKycImage(rawAadhaarPhoto, 'aadhaar', userId)
    : '';
  const selfieUrl = saveParkingKycImage(payload.selfieUrl, 'selfie', userId);

  const saved = await prisma.parkingKyc.upsert({
    where: { userId },
    update: {
      aadhaarNumber,
      aadhaarPhotoUrl,
      selfieUrl,
      phone: user.phone,
      phoneVerified: true,
      status: 'PENDING',
      rejectedReason: null,
      verifiedAt: null,
      reviewedBy: null,
    },
    create: {
      userId,
      aadhaarNumber,
      aadhaarPhotoUrl,
      selfieUrl,
      phone: user.phone,
      phoneVerified: true,
      status: 'PENDING',
    },
  });

  if (selfieUrl && (!user.avatarUrl || !String(user.avatarUrl).trim())) {
    await prisma.user.update({
      where: { id: userId },
      data: { avatarUrl: selfieUrl },
    });
  }

  try {
    getIO().to('admin').emit('admin:kyc_submitted', {
      type: 'PARKING_KYC',
      kycId: saved.id,
      userId,
      userName: user.displayName || 'User',
      phone: user.phone || '',
      createdAt: new Date().toISOString(),
    });
  } catch (_) {}

  return {
    ...formatParkingKyc(user, saved, user.driverProfile),
    message: rawAadhaarPhoto
      ? 'Aadhaar photo and selfie submitted! Your Parking KYC is under admin review.'
      : 'Profile selfie submitted! Your Parking KYC is under admin review (Driving License already on file).',
  };
};

/**
 * Ensures the driver has an approved Parking KYC (Aadhaar, live selfie, and
 * verified phone) OR an already-approved Rider Driving License before booking.
 */
export const ensureParkingKycApproved = async (db, userId) => {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      phoneVerifiedAt: true,
      parkingKyc: {
        select: { status: true, rejectedReason: true, phoneVerified: true },
      },
      driverProfile: {
        select: {
          licenseNumber: true,
          verificationStatus: true,
          rejectedReason: true,
        },
      },
    },
  });

  const kyc = user?.parkingKyc;
  const dl = user?.driverProfile;
  const dlSubmitted = hasSubmittedDrivingLicense(dl);

  if (!user?.phoneVerifiedAt) {
    throw new ApiError(
      400,
      'Please verify your mobile number and complete Parking KYC before booking a space.',
      [],
      '',
      'PARKING_KYC_REQUIRED'
    );
  }

  if (kyc?.status === 'APPROVED' || (dlSubmitted && dl.verificationStatus === 'APPROVED')) {
    return;
  }

  if (kyc?.status === 'SUSPENDED' || (dlSubmitted && dl.verificationStatus === 'SUSPENDED')) {
    const reason = kyc?.rejectedReason || dl?.rejectedReason;
    throw new ApiError(
      400,
      reason ? `Your Parking KYC is suspended: ${reason}` : 'Your Parking KYC is currently suspended.',
      [],
      '',
      'PARKING_KYC_SUSPENDED'
    );
  }

  if (kyc?.status === 'PENDING') {
    throw new ApiError(
      400,
      'Your Parking KYC is currently under admin review. You can park once approved.',
      [],
      '',
      'PARKING_KYC_PENDING'
    );
  }

  if (!kyc && dlSubmitted && dl.verificationStatus === 'PENDING') {
    throw new ApiError(
      400,
      'Your Driving License KYC is currently under admin review. You can park once approved — no need to upload Aadhaar separately.',
      [],
      '',
      'PARKING_KYC_PENDING'
    );
  }

  if (kyc?.status === 'REJECTED' || (!kyc && dlSubmitted && dl.verificationStatus === 'REJECTED')) {
    const reason = kyc?.rejectedReason || dl?.rejectedReason;
    throw new ApiError(
      400,
      reason
        ? `Your Parking KYC was rejected: ${reason}`
        : 'Your Parking KYC was rejected. Please re-submit your documents.',
      [],
      '',
      'PARKING_KYC_REJECTED'
    );
  }

  throw new ApiError(
    400,
    'Please complete Parking KYC (Driving License or Aadhaar + live selfie, and verified mobile number) before booking a space.',
    [],
    '',
    'PARKING_KYC_REQUIRED'
  );
};

const toRadians = (deg) => (deg * Math.PI) / 180;

const haversineKm = (lat1, lon1, lat2, lon2) => {
  const R = 6371;
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const money = (n) => `₹${Number(n).toFixed(Number.isInteger(Number(n)) ? 0 : 2)}`;
const hoursLabel = (h) => `${h} hr${h === 1 ? '' : 's'}`;
const planSummaryLabel = (planType, planCount, hours, discountPercent) => {
  if (planType === 'weekly') {
    const w = `${planCount} week${planCount === 1 ? '' : 's'}`;
    return discountPercent > 0 ? `${w} (${discountPercent}% off)` : w;
  }
  if (planType === 'monthly') {
    const m = `${planCount} month${planCount === 1 ? '' : 's'}`;
    return discountPercent > 0 ? `${m} (${discountPercent}% off)` : m;
  }
  return hoursLabel(hours);
};

/** When a booking ends. endAt is stored; older rows fall back to start + duration. */
export const bookingEnd = (b) =>
  b.endAt
    ? new Date(b.endAt)
    : new Date(new Date(b.bookingDate).getTime() + Number(b.durationHours || 1) * HOUR_MS);

/** Sends a notification without letting a delivery failure break the request. */
const notify = (payload) => {
  createNotification(payload).catch((err) =>
    console.warn('[Parking] Notification failed:', err.message)
  );
};

/**
 * Confirmed bookings on a slot that overlap [start, end), optionally ignoring one.
 * The look-back covers the longest possible booking: the old 24-hour window
 * missed multi-day bookings and allowed double-booking over them.
 */
const findOverlapping = async (db, slotId, start, end, excludeId = null) => {
  const rows = await db.parkingBooking.findMany({
    where: {
      slotId,
      status: 'CONFIRMED',
      bookingDate: { lt: end, gte: new Date(start.getTime() - MAX_BOOKING_HOURS * HOUR_MS) },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true, bookingDate: true, durationHours: true, endAt: true, vehicleType: true },
    orderBy: { bookingDate: 'asc' },
  });
  return rows.filter((b) => new Date(b.bookingDate) < end && bookingEnd(b) > start);
};

/**
 * Locks the slot row for the rest of the transaction, so two requests for the
 * same hours can't both pass the overlap check and double-book the space.
 */
const lockSlot = (tx, slotId) =>
  tx.$queryRaw`SELECT id FROM parking_slots WHERE id = ${slotId} FOR UPDATE`;

/**
 * How many hours a booking can still be extended by: up to the next booking
 * on the same slot, MAX_EXTEND_HOURS per extension and MAX_BOOKING_HOURS overall.
 */
export const maxExtensionHours = async (db, booking) => {
  const end = bookingEnd(booking);
  const cap = Math.min(MAX_EXTEND_HOURS, MAX_BOOKING_HOURS - Number(booking.durationHours || 0));
  if (cap <= 0) return { maxHours: 0, nextBookingAt: null };
  const next = await findOverlapping(
    db,
    booking.slotId,
    end,
    new Date(end.getTime() + cap * HOUR_MS),
    booking.id
  );
  if (next.length === 0) return { maxHours: cap, nextBookingAt: null };
  const nextStart = new Date(next[0].bookingDate);
  const gap = Math.floor((nextStart.getTime() - end.getTime()) / HOUR_MS);
  return { maxHours: Math.max(0, Math.min(cap, gap)), nextBookingAt: nextStart };
};

const formatSlot = (slot, userLat = null, userLng = null) => {
  const lat = Number(slot.latitude);
  const lng = Number(slot.longitude);
  const distanceKm =
    Number.isFinite(userLat) && Number.isFinite(userLng)
      ? Number(haversineKm(userLat, userLng, lat, lng).toFixed(2))
      : null;

  const pricePerHour = Number(slot.pricePerHour);
  const allowWeekly = slot.allowWeekly !== false;
  const weeklyDiscountPercent = Number(slot.weeklyDiscountPercent ?? 15);
  const allowMonthly = slot.allowMonthly !== false;
  const monthlyDiscountPercent = Number(slot.monthlyDiscountPercent ?? 25);
  const weeklyPrice = Number(
    (pricePerHour * WEEK_HOURS * (1 - weeklyDiscountPercent / 100)).toFixed(2)
  );
  const monthlyPrice = Number(
    (pricePerHour * MONTH_HOURS * (1 - monthlyDiscountPercent / 100)).toFixed(2)
  );

  return {
    id: slot.id,
    ownerId: slot.ownerId,
    ownerName: slot.owner?.displayName || 'Parking Host',
    ownerPhone: '',
    title: slot.title,
    address: slot.address,
    latitude: lat,
    longitude: lng,
    vehicleTypes: Array.isArray(slot.vehicleTypes) ? slot.vehicleTypes : ['car'],
    pricePerHour,
    allowWeekly,
    weeklyDiscountPercent,
    weeklyPrice,
    allowMonthly,
    monthlyDiscountPercent,
    monthlyPrice,
    images: Array.isArray(slot.images) ? slot.images : [],
    description: slot.description || '',
    isAvailable: Boolean(slot.isAvailable),
    distanceKm,
    createdAt: slot.createdAt,
  };
};

const formatBooking = (booking, now = new Date()) => {
  const slot = booking.slot;
  const images = Array.isArray(slot?.images) ? slot.images : [];
  const start = new Date(booking.bookingDate);
  const end = bookingEnd(booking);
  const vacatedAt = booking.vacatedAt ? new Date(booking.vacatedAt) : null;
  const totalAmount = Number(booking.totalAmount);
  const extensionAmount = Number(booking.extensionAmount || 0);
  const isPending = booking.status === 'PENDING';
  const isConfirmed = booking.status === 'CONFIRMED';
  const phase = isPending
    ? 'pending'
    : !isConfirmed
    ? vacatedAt
      ? 'vacated'
      : booking.status.toLowerCase()
    : now >= end
    ? 'ended'
    : now >= start
    ? 'active'
    : 'upcoming';

  return {
    id: booking.id,
    slotId: booking.slotId,
    slotTitle: slot?.title || slot?.address || 'Parking Slot',
    slotAddress: slot?.address || '',
    slotImage: images.length > 0 ? images[0] : null,
    ownerId: slot?.ownerId || slot?.owner?.id || '',
    ownerName: slot?.owner?.displayName || 'Parking Host',
    ownerAvatar: slot?.owner?.avatarUrl ? toAbsoluteUrl(slot.owner.avatarUrl) : null,
    ownerPhone: '',
    customerId: booking.userId || booking.user?.id || null,
    customerName: booking.user?.displayName || null,
    customerAvatar: booking.user?.avatarUrl ? toAbsoluteUrl(booking.user.avatarUrl) : null,
    customerKycVerified:
      booking.user?.parkingKyc?.status === 'APPROVED' ||
      (hasSubmittedDrivingLicense(booking.user?.driverProfile) &&
        booking.user?.driverProfile?.verificationStatus === 'APPROVED'),
    latitude: slot ? Number(slot.latitude) : 0,
    longitude: slot ? Number(slot.longitude) : 0,
    vehicleType: booking.vehicleType,
    bookingDate: booking.bookingDate,
    endAt: end.toISOString(),
    vacatedAt: vacatedAt ? vacatedAt.toISOString() : null,
    vacatedBy: booking.vacatedBy || null,
    isVacated: Boolean(vacatedAt),
    vacatedEarly: Boolean(vacatedAt && vacatedAt < end),
    acceptedAt: booking.acceptedAt ? new Date(booking.acceptedAt).toISOString() : null,
    rejectedAt: booking.rejectedAt ? new Date(booking.rejectedAt).toISOString() : null,
    rejectedReason: booking.rejectedReason || null,
    durationHours: booking.durationHours,
    planType: booking.planType || 'hourly',
    planCount: Number(booking.planCount || booking.durationHours || 1),
    discountPercent: Number(booking.discountPercent || 0),
    originalAmount:
      booking.originalAmount != null
        ? Number(booking.originalAmount)
        : Number((totalAmount - extensionAmount).toFixed(2)),
    extendedHours: Number(booking.extendedHours || 0),
    pricePerHour: Number(booking.pricePerHour),
    baseAmount: Number((totalAmount - extensionAmount).toFixed(2)),
    extensionAmount,
    totalAmount,
    status: booking.status.toLowerCase(),
    phase,
    canAccept: isPending,
    canReject: isPending,
    canExtend: isConfirmed && now < end,
    canVacate: isConfirmed && now >= start,
    canManualVacate: isConfirmed,
    canCancel: isPending || (isConfirmed && now < start),
    extensions: Array.isArray(booking.extensions)
      ? booking.extensions.map((e) => ({
          id: e.id,
          hours: e.hours,
          pricePerHour: Number(e.pricePerHour),
          amount: Number(e.amount),
          previousEndAt: e.previousEndAt,
          newEndAt: e.newEndAt,
          createdAt: e.createdAt,
        }))
      : [],
    createdAt: booking.createdAt,
  };
};

const bookingInclude = {
  slot: { include: { owner: ownerSelect } },
  user: customerSelect,
  extensions: { orderBy: { createdAt: 'asc' } },
};

export const listNearbySlots = async ({ lat, lng, query, vehicleType }) => {
  const userLat = lat !== undefined && lat !== '' ? Number(lat) : null;
  const userLng = lng !== undefined && lng !== '' ? Number(lng) : null;
  const q = String(query || '').trim().toLowerCase();
  const vt = String(vehicleType || '').trim().toLowerCase();
  const now = new Date();

  const slots = await prisma.parkingSlot.findMany({
    include: {
      owner: ownerSelect,
      bookings: {
        where: {
          status: 'CONFIRMED',
          bookingDate: { lte: now },
        },
        select: { bookingDate: true, durationHours: true, endAt: true },
      },
    },
    orderBy: [{ isAvailable: 'desc' }, { createdAt: 'desc' }],
  });

  const filtered = slots
    .filter((slot) => {
      const types = Array.isArray(slot.vehicleTypes)
        ? slot.vehicleTypes.map((t) => String(t).toLowerCase())
        : [];
      if (vt && !types.includes(vt)) return false;
      if (q) {
        const hay = `${slot.title} ${slot.address} ${slot.description || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .map((slot) => {
      const activeBookings = (slot.bookings || []).filter((b) => bookingEnd(b) > now);
      const latestEnd = activeBookings.reduce((max, b) => {
        const end = bookingEnd(b);
        return !max || end > max ? end : max;
      }, null);
      return {
        ...formatSlot(slot, userLat, userLng),
        occupiedNow: Boolean(latestEnd),
        occupiedUntil: latestEnd ? latestEnd.toISOString() : null,
      };
    });

  if (Number.isFinite(userLat) && Number.isFinite(userLng)) {
    filtered.sort((a, b) => {
      if (a.isAvailable !== b.isAvailable) return a.isAvailable ? -1 : 1;
      return (a.distanceKm ?? 9999) - (b.distanceKm ?? 9999);
    });
  }

  return filtered;
};

/** One slot for its public page (owner phone is never exposed). */
export const getSlot = async (slotId, { lat, lng } = {}) => {
  const now = new Date();
  const slot = await prisma.parkingSlot.findUnique({
    where: { id: String(slotId) },
    include: {
      owner: ownerSelect,
      bookings: {
        where: { status: 'CONFIRMED', bookingDate: { lte: now } },
        select: { bookingDate: true, durationHours: true, endAt: true },
      },
    },
  });
  if (!slot) throw new ApiError(404, 'Parking slot not found');
  const userLat = lat !== undefined && lat !== '' ? Number(lat) : null;
  const userLng = lng !== undefined && lng !== '' ? Number(lng) : null;
  const latestEnd = (slot.bookings || [])
    .map((b) => bookingEnd(b))
    .filter((end) => end > now)
    .reduce((max, end) => (!max || end > max ? end : max), null);
  return {
    ...formatSlot(slot, userLat, userLng),
    occupiedNow: Boolean(latestEnd),
    occupiedUntil: latestEnd ? latestEnd.toISOString() : null,
  };
};

export const getMySlots = async (userId) => {
  const now = new Date();
  const slots = await prisma.parkingSlot.findMany({
    where: { ownerId: userId },
    include: {
      owner: ownerSelect,
      bookings: {
        where: { status: { in: ['CONFIRMED', 'PENDING'] } },
        select: { status: true, bookingDate: true, durationHours: true, endAt: true },
      },
    },
    orderBy: { createdAt: 'desc' },
  });
  return slots.map((s) => {
    const confirmedLive = s.bookings.filter(
      (b) => b.status === 'CONFIRMED' && bookingEnd(b) > now
    );
    const pendingLive = s.bookings.filter(
      (b) => b.status === 'PENDING' && bookingEnd(b) > now
    );
    return {
      ...formatSlot(s),
      // Bookings waiting for host review, parked right now, or upcoming.
      pendingBookingCount: pendingLive.length,
      activeBookingCount: confirmedLive.filter((b) => new Date(b.bookingDate) <= now).length,
      upcomingBookingCount: confirmedLive.filter((b) => new Date(b.bookingDate) > now).length,
    };
  });
};

export const createSlot = async (userId, payload) => {
  const created = await prisma.parkingSlot.create({
    data: {
      ownerId: userId,
      title: payload.title || payload.address,
      address: payload.address,
      latitude: payload.latitude,
      longitude: payload.longitude,
      vehicleTypes: payload.vehicleTypes.map((t) => String(t).toLowerCase()),
      pricePerHour: payload.pricePerHour,
      allowWeekly: payload.allowWeekly ?? true,
      weeklyDiscountPercent: payload.weeklyDiscountPercent ?? 15,
      allowMonthly: payload.allowMonthly ?? true,
      monthlyDiscountPercent: payload.monthlyDiscountPercent ?? 25,
      images: payload.images || [],
      description: payload.description || '',
      isAvailable: payload.isAvailable ?? true,
    },
    include: {
      owner: ownerSelect,
    },
  });
  return formatSlot(created);
};

export const updateSlot = async (userId, slotId, payload) => {
  const existing = await prisma.parkingSlot.findUnique({ where: { id: slotId } });
  if (!existing) throw new ApiError(404, 'Parking slot not found');
  if (existing.ownerId !== userId) {
    throw new ApiError(404, 'Parking slot not found, or it is not yours.');
  }

  const updated = await prisma.parkingSlot.update({
    where: { id: slotId },
    data: {
      ...(payload.title !== undefined ? { title: payload.title } : {}),
      ...(payload.address !== undefined ? { address: payload.address } : {}),
      ...(payload.latitude !== undefined ? { latitude: payload.latitude } : {}),
      ...(payload.longitude !== undefined ? { longitude: payload.longitude } : {}),
      ...(payload.vehicleTypes !== undefined
        ? { vehicleTypes: payload.vehicleTypes.map((t) => String(t).toLowerCase()) }
        : {}),
      ...(payload.pricePerHour !== undefined ? { pricePerHour: payload.pricePerHour } : {}),
      ...(payload.allowWeekly !== undefined ? { allowWeekly: payload.allowWeekly } : {}),
      ...(payload.weeklyDiscountPercent !== undefined
        ? { weeklyDiscountPercent: payload.weeklyDiscountPercent }
        : {}),
      ...(payload.allowMonthly !== undefined ? { allowMonthly: payload.allowMonthly } : {}),
      ...(payload.monthlyDiscountPercent !== undefined
        ? { monthlyDiscountPercent: payload.monthlyDiscountPercent }
        : {}),
      ...(payload.images !== undefined ? { images: payload.images } : {}),
      ...(payload.description !== undefined ? { description: payload.description } : {}),
      ...(payload.isAvailable !== undefined ? { isAvailable: payload.isAvailable } : {}),
    },
    include: {
      owner: ownerSelect,
    },
  });
  return formatSlot(updated);
};

export const deleteSlot = async (userId, slotId) => {
  const existing = await prisma.parkingSlot.findUnique({ where: { id: slotId } });
  if (!existing) throw new ApiError(404, 'Parking slot not found');
  if (existing.ownerId !== userId) {
    throw new ApiError(404, 'Parking slot not found, or it is not yours.');
  }
  // Deleting cascades to bookings: drivers with a current or upcoming booking
  // would silently lose it. The owner can pause the space instead.
  const live = await findOverlapping(
    prisma,
    slotId,
    new Date(),
    new Date(Date.now() + 10 * 365 * 24 * HOUR_MS)
  );
  if (live.length > 0) {
    throw new ApiError(
      400,
      `This space has ${live.length} active or upcoming booking${live.length === 1 ? '' : 's'}. ` +
        'Pause it to stop new bookings, and delete it once those are over.'
    );
  }
  await prisma.parkingSlot.delete({ where: { id: slotId } });
  return { id: slotId };
};

export const getMyBookings = async (userId) => {
  const bookings = await prisma.parkingBooking.findMany({
    where: { userId },
    include: bookingInclude,
    orderBy: { createdAt: 'desc' },
  });
  const now = new Date();
  return bookings.map((b) => formatBooking(b, now));
};

/** Bookings on one of the owner's slots with dynamic `type` filtering & pagination. */
export const getSlotBookings = async (userId, slotId, query = {}) => {
  const slot = await prisma.parkingSlot.findUnique({ where: { id: slotId } });
  if (!slot) throw new ApiError(404, 'Parking slot not found');
  if (slot.ownerId !== userId) {
    throw new ApiError(404, 'Parking slot not found, or it is not yours.');
  }

  const rawType = String(query?.type || 'all').trim().toLowerCase();
  const type = ['all', 'requests', 'active', 'past', 'cancelled'].includes(rawType)
    ? rawType
    : rawType === 'pending'
    ? 'requests'
    : rawType === 'live'
    ? 'active'
    : rawType === 'completed'
    ? 'past'
    : rawType === 'rejected'
    ? 'cancelled'
    : 'all';

  const page = Math.max(1, Number.parseInt(query?.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(query?.limit, 10) || 15));
  const skip = (page - 1) * limit;

  const typeWhere =
    type === 'requests'
      ? { status: 'PENDING' }
      : type === 'active'
      ? { status: 'CONFIRMED' }
      : type === 'past'
      ? { status: 'COMPLETED' }
      : type === 'cancelled'
      ? { status: { in: ['CANCELLED', 'REJECTED'] } }
      : {};

  const where = { slotId, ...typeWhere };

  const [total, bookings, allCount, requestsCount, activeCount, pastCount, cancelledCount] =
    await Promise.all([
      prisma.parkingBooking.count({ where }),
      prisma.parkingBooking.findMany({
        where,
        include: bookingInclude,
        orderBy: { bookingDate: 'desc' },
        skip,
        take: limit,
      }),
      prisma.parkingBooking.count({ where: { slotId } }),
      prisma.parkingBooking.count({ where: { slotId, status: 'PENDING' } }),
      prisma.parkingBooking.count({ where: { slotId, status: 'CONFIRMED' } }),
      prisma.parkingBooking.count({ where: { slotId, status: 'COMPLETED' } }),
      prisma.parkingBooking.count({
        where: { slotId, status: { in: ['CANCELLED', 'REJECTED'] } },
      }),
    ]);

  const now = new Date();
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return {
    bookings: bookings.map((b) => formatBooking(b, now)),
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasMore: page < totalPages,
    },
    counts: {
      all: allCount,
      requests: requestsCount,
      active: activeCount,
      past: pastCount,
      cancelled: cancelledCount,
    },
  };
};

/**
 * Booked hours of one day on a slot.
 *
 * `tzOffset` is the phone's UTC offset in minutes (IST = 330). With it the
 * day and hour numbers are the user's own; without it the server's timezone
 * is used, as before.
 */
export const getSlotAvailability = async (
  slotId,
  dateStr,
  tzOffsetRaw,
  startIsoRaw,
  durationHoursRaw
) => {
  const slot = await prisma.parkingSlot.findUnique({ where: { id: slotId } });
  if (!slot) throw new ApiError(404, 'Parking slot not found');

  let rangeAvailable = null;
  let conflict = null;
  if (startIsoRaw && durationHoursRaw) {
    const rStart = new Date(startIsoRaw);
    const rHours = Math.min(MAX_BOOKING_HOURS, Math.max(1, Number(durationHoursRaw) || 1));
    if (!Number.isNaN(rStart.getTime())) {
      const rEnd = new Date(rStart.getTime() + rHours * HOUR_MS);
      const overlapping = await findOverlapping(prisma, slotId, rStart, rEnd);
      rangeAvailable = overlapping.length === 0;
      if (overlapping.length > 0) {
        conflict = {
          startIso: new Date(overlapping[0].bookingDate).toISOString(),
          endIso: bookingEnd(overlapping[0]).toISOString(),
        };
      }
    }
  }

  const tzOffset = Number(tzOffsetRaw);
  const hasTz =
    tzOffsetRaw !== undefined && tzOffsetRaw !== '' && Number.isFinite(tzOffset) && Math.abs(tzOffset) <= 14 * 60;
  const dayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));

  let dayStart;
  if (hasTz && dayMatch) {
    const [, y, m, d] = dayMatch.map(Number);
    dayStart = new Date(Date.UTC(y, m - 1, d) - tzOffset * 60 * 1000);
  } else {
    const target = dateStr ? new Date(dateStr) : new Date();
    if (Number.isNaN(target.getTime())) {
      throw new ApiError(400, 'Invalid date');
    }
    dayStart = new Date(target.getFullYear(), target.getMonth(), target.getDate(), 0, 0, 0, 0);
  }
  const dayEnd = new Date(dayStart.getTime() + 24 * HOUR_MS);

  const bookings = await findOverlapping(prisma, slotId, dayStart, dayEnd);

  const bookedHoursSet = new Set();
  const bookedRanges = [];

  for (const b of bookings) {
    const start = new Date(b.bookingDate);
    const end = bookingEnd(b);
    const clampedStart = start < dayStart ? dayStart : start;
    const clampedEnd = end > dayEnd ? dayEnd : end;
    const startHour = Math.floor((clampedStart.getTime() - dayStart.getTime()) / HOUR_MS);
    const endHour = Math.min(24, Math.ceil((clampedEnd.getTime() - dayStart.getTime()) / HOUR_MS));

    for (let h = startHour; h < endHour; h++) {
      bookedHoursSet.add(h);
    }

    bookedRanges.push({
      startIso: start.toISOString(),
      endIso: end.toISOString(),
      startHour,
      endHour,
      durationHours: b.durationHours,
      vehicleType: b.vehicleType,
    });
  }

  return {
    slotId,
    date: dayMatch ? dayMatch[0] : dayStart.toISOString().slice(0, 10),
    isAvailable: Boolean(slot.isAvailable),
    bookedHours: Array.from(bookedHoursSet).sort((a, b) => a - b),
    bookedRanges,
    ...(rangeAvailable !== null ? { rangeAvailable, conflict } : {}),
  };
};

export const bookSlot = async (
  userId,
  { slotId, vehicleType, bookingDate, durationHours, planType = 'hourly', planCount }
) => {
  const reqStart = new Date(bookingDate);
  if (Number.isNaN(reqStart.getTime())) {
    throw new ApiError(400, 'Invalid booking date');
  }
  if (reqStart.getTime() < Date.now() - START_SKEW_MS) {
    throw new ApiError(400, 'That start time has already passed. Please pick a later time.');
  }
  const normalizedPlan = ['hourly', 'weekly', 'monthly'].includes(String(planType).toLowerCase())
    ? String(planType).toLowerCase()
    : 'hourly';
  const vt = String(vehicleType).toLowerCase();

  let bookedHours = 1;
  let bookedPlanCount = 1;
  let appliedDiscount = 0;

  const booking = await prisma.$transaction(async (tx) => {
    await ensureParkingKycApproved(tx, userId);
    await lockSlot(tx, slotId);
    const slot = await tx.parkingSlot.findUnique({
      where: { id: slotId },
      include: { owner: ownerSelect },
    });
    if (!slot) throw new ApiError(404, 'Parking slot not found');
    if (slot.ownerId === userId) {
      throw new ApiError(400, "You can't book your own parking space");
    }
    if (!slot.isAvailable) {
      throw new ApiError(400, 'This parking slot is currently unavailable');
    }
    const types = Array.isArray(slot.vehicleTypes)
      ? slot.vehicleTypes.map((t) => String(t).toLowerCase())
      : [];
    if (types.length > 0 && !types.includes(vt)) {
      throw new ApiError(400, `This space doesn't take a ${vt}. It accepts: ${types.join(', ')}.`);
    }

    if (normalizedPlan === 'weekly') {
      if (slot.allowWeekly === false) {
        throw new ApiError(400, 'Weekly plan is not enabled for this parking space');
      }
      bookedPlanCount = Math.min(
        4,
        Math.max(1, Number(planCount) || Math.round((Number(durationHours) || WEEK_HOURS) / WEEK_HOURS))
      );
      bookedHours = bookedPlanCount * WEEK_HOURS;
      appliedDiscount = Number(slot.weeklyDiscountPercent ?? 15);
    } else if (normalizedPlan === 'monthly') {
      if (slot.allowMonthly === false) {
        throw new ApiError(400, 'Monthly plan is not enabled for this parking space');
      }
      bookedPlanCount = Math.min(
        3,
        Math.max(1, Number(planCount) || Math.round((Number(durationHours) || MONTH_HOURS) / MONTH_HOURS))
      );
      bookedHours = bookedPlanCount * MONTH_HOURS;
      appliedDiscount = Number(slot.monthlyDiscountPercent ?? 25);
    } else {
      bookedHours = Math.min(168, Math.max(1, Number(durationHours) || 1));
      bookedPlanCount = bookedHours;
      appliedDiscount = 0;
    }

    const reqEnd = new Date(reqStart.getTime() + bookedHours * HOUR_MS);
    const conflicts = await findOverlapping(tx, slot.id, reqStart, reqEnd);
    if (conflicts.length > 0) {
      throw new ApiError(
        409,
        'This parking slot is already booked for the selected dates. Please choose another start date or time.'
      );
    }

    const pricePerHour = Number(slot.pricePerHour);
    const originalAmount = Number((pricePerHour * bookedHours).toFixed(2));
    const totalAmount = Number((originalAmount * (1 - appliedDiscount / 100)).toFixed(2));

    return tx.parkingBooking.create({
      data: {
        slotId: slot.id,
        userId,
        vehicleType: vt,
        bookingDate: reqStart,
        durationHours: bookedHours,
        planType: normalizedPlan,
        planCount: bookedPlanCount,
        discountPercent: appliedDiscount,
        originalAmount,
        endAt: reqEnd,
        pricePerHour,
        totalAmount,
        status: 'PENDING',
      },
      include: bookingInclude,
    });
  });

  notify({
    userId: booking.slot.ownerId,
    type: 'PARKING_UPDATE',
    title: 'New parking request',
    message: `${booking.user?.displayName || 'A driver'} requested ${booking.slot.title} for ${planSummaryLabel(normalizedPlan, bookedPlanCount, bookedHours, appliedDiscount)} (${money(booking.totalAmount)}). Tap to accept or decline.`,
    data: { route: '/parking/my', bookingId: booking.id, slotId: booking.slotId, tab: 'spaces', action: 'request' },
  });

  return formatBooking(booking);
};

/** Extension choices for a booking: 1..maxHours, each with its price and new end. */
export const getExtensionOptions = async (userId, bookingId) => {
  const booking = await prisma.parkingBooking.findUnique({ where: { id: bookingId } });
  if (!booking) throw new ApiError(404, 'Parking booking not found');
  if (booking.userId !== userId) {
    throw new ApiError(404, 'Booking not found, or it is not yours.');
  }
  const end = bookingEnd(booking);
  const pricePerHour = Number(booking.pricePerHour);
  const open = booking.status === 'CONFIRMED' && end > new Date();
  const { maxHours, nextBookingAt } = open
    ? await maxExtensionHours(prisma, booking)
    : { maxHours: 0, nextBookingAt: null };

  return {
    bookingId,
    canExtend: open && maxHours > 0,
    reason: !open
      ? 'This parking session has already ended.'
      : maxHours === 0
      ? 'The space is booked right after your time, so it cannot be extended.'
      : null,
    currentEndAt: end.toISOString(),
    pricePerHour,
    maxHours,
    nextBookingAt: nextBookingAt ? nextBookingAt.toISOString() : null,
    options: Array.from({ length: maxHours }, (_, i) => {
      const hours = i + 1;
      return {
        hours,
        amount: Number((pricePerHour * hours).toFixed(2)),
        newEndAt: new Date(end.getTime() + hours * HOUR_MS).toISOString(),
      };
    }),
  };
};

/**
 * Adds hours to a confirmed booking at the booking's hourly rate. The extra
 * amount is added to the booking total and recorded as an extension. The
 * reminder is re-armed for the new end time.
 */
export const extendBooking = async (userId, bookingId, { hours }) => {
  const addHours = Number(hours);
  if (!Number.isInteger(addHours) || addHours < 1 || addHours > MAX_EXTEND_HOURS) {
    throw new ApiError(400, `Choose between 1 and ${MAX_EXTEND_HOURS} hours`);
  }

  const { updated, extension } = await prisma.$transaction(async (tx) => {
    const existing = await tx.parkingBooking.findUnique({ where: { id: bookingId } });
    if (!existing) throw new ApiError(404, 'Parking booking not found');
    if (existing.userId !== userId) {
      throw new ApiError(404, 'Booking not found, or it is not yours.');
    }
    await lockSlot(tx, existing.slotId);
    // Re-read under the lock: the reminder job or another request may have changed it.
    const booking = await tx.parkingBooking.findUnique({ where: { id: bookingId } });
    const end = bookingEnd(booking);
    if (booking.status !== 'CONFIRMED' || end <= new Date()) {
      throw new ApiError(400, 'This parking session has already ended and can no longer be extended.');
    }

    const { maxHours, nextBookingAt } = await maxExtensionHours(tx, booking);
    if (addHours > maxHours) {
      if (maxHours === 0) {
        throw new ApiError(
          409,
          nextBookingAt
            ? 'The space is booked right after your time, so it cannot be extended.'
            : `This booking has reached the ${MAX_BOOKING_HOURS}-hour limit.`
        );
      }
      throw new ApiError(
        409,
        `You can extend by up to ${hoursLabel(maxHours)}${nextBookingAt ? ': the space is booked after that' : ''}.`
      );
    }

    const pricePerHour = Number(booking.pricePerHour);
    const amount = Number((pricePerHour * addHours).toFixed(2));
    const newEnd = new Date(end.getTime() + addHours * HOUR_MS);

    const extension = await tx.parkingBookingExtension.create({
      data: {
        bookingId,
        hours: addHours,
        pricePerHour,
        amount,
        previousEndAt: end,
        newEndAt: newEnd,
      },
    });
    const updated = await tx.parkingBooking.update({
      where: { id: bookingId },
      data: {
        durationHours: { increment: addHours },
        extendedHours: { increment: addHours },
        extensionAmount: { increment: amount },
        totalAmount: { increment: amount },
        endAt: newEnd,
        reminderSentAt: null,
      },
      include: bookingInclude,
    });
    return { updated, extension };
  });

  notify({
    userId: updated.slot.ownerId,
    type: 'PARKING_UPDATE',
    title: 'Parking extended',
    message: `${updated.user?.displayName || 'The driver'} extended their parking at ${updated.slot.title} by ${hoursLabel(extension.hours)} (+${money(extension.amount)}).`,
    data: { route: '/parking/my', bookingId: updated.id, slotId: updated.slotId, tab: 'spaces' },
  });

  return formatBooking(updated);
};

export const acceptBooking = async (userId, bookingId) => {
  const now = new Date();
  const autoDeclineReason = 'This time slot was confirmed for another booking.';
  const { updated, autoDeclined } = await prisma.$transaction(async (tx) => {
    const existing = await tx.parkingBooking.findUnique({
      where: { id: bookingId },
      include: bookingInclude,
    });
    if (!existing) throw new ApiError(404, 'Parking booking not found');
    if (existing.slot?.ownerId !== userId) {
      throw new ApiError(404, 'Booking not found, or it does not belong to your space.');
    }
    if (existing.status === 'CONFIRMED') return { updated: existing, autoDeclined: [] };
    if (existing.status !== 'PENDING') {
      throw new ApiError(400, `This request has already been ${existing.status.toLowerCase()}.`);
    }

    await lockSlot(tx, existing.slotId);
    const booking = await tx.parkingBooking.findUnique({
      where: { id: bookingId },
      include: bookingInclude,
    });
    if (!booking) throw new ApiError(404, 'Parking booking not found');
    if (booking.status === 'CONFIRMED') return { updated: booking, autoDeclined: [] };
    if (booking.status !== 'PENDING') {
      throw new ApiError(400, `This request has already been ${booking.status.toLowerCase()}.`);
    }

    const start = new Date(booking.bookingDate);
    const end = bookingEnd(booking);
    if (end <= now) {
      throw new ApiError(400, 'This parking request time has already passed.');
    }

    const conflicts = await findOverlapping(tx, booking.slotId, start, end, booking.id);
    if (conflicts.length > 0) {
      throw new ApiError(
        409,
        'Another confirmed booking already overlaps these hours.'
      );
    }

    const saved = await tx.parkingBooking.update({
      where: { id: bookingId },
      data: {
        status: 'CONFIRMED',
        acceptedAt: now,
      },
      include: bookingInclude,
    });

    // Once accepted, that time window is unavailable to other users: decline
    // any competing pending requests whose hours overlap this confirmed booking.
    const competingCandidates = await tx.parkingBooking.findMany({
      where: {
        slotId: booking.slotId,
        id: { not: bookingId },
        status: 'PENDING',
        bookingDate: { lt: end, gte: new Date(start.getTime() - MAX_BOOKING_HOURS * HOUR_MS) },
      },
      select: { id: true, userId: true, bookingDate: true, durationHours: true, endAt: true },
    });
    const overlappingPending = competingCandidates.filter(
      (b) => new Date(b.bookingDate) < end && bookingEnd(b) > start
    );
    if (overlappingPending.length > 0 && tx.parkingBooking.updateMany) {
      await tx.parkingBooking.updateMany({
        where: { id: { in: overlappingPending.map((b) => b.id) }, status: 'PENDING' },
        data: {
          status: 'REJECTED',
          rejectedAt: now,
          rejectedReason: autoDeclineReason,
        },
      });
    }

    return { updated: saved, autoDeclined: overlappingPending };
  });

  notify({
    userId: updated.userId,
    type: 'PARKING_UPDATE',
    title: 'Parking request accepted!',
    message: `${updated.slot?.owner?.displayName || 'The host'} approved your parking at ${updated.slot.title} (${money(updated.totalAmount)}).`,
    data: { route: '/parking/my', bookingId: updated.id, slotId: updated.slotId, tab: 'bookings' },
  });

  for (const dropped of autoDeclined) {
    if (!dropped?.userId) continue;
    notify({
      userId: dropped.userId,
      type: 'PARKING_UPDATE',
      title: 'Parking time unavailable',
      message: `${updated.slot.title} was confirmed for another driver during your requested time.`,
      data: { route: '/parking/my', bookingId: dropped.id, slotId: updated.slotId, tab: 'history' },
    });
  }

  return formatBooking(updated, now);
};

export const rejectBooking = async (userId, bookingId, { reason } = {}) => {
  const now = new Date();
  const cleanReason = typeof reason === 'string' && reason.trim().length > 0 ? reason.trim() : null;
  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.parkingBooking.findUnique({
      where: { id: bookingId },
      include: bookingInclude,
    });
    if (!existing) throw new ApiError(404, 'Parking booking not found');
    if (existing.slot?.ownerId !== userId) {
      throw new ApiError(404, 'Booking not found, or it does not belong to your space.');
    }
    if (existing.status === 'REJECTED') return existing;
    if (existing.status !== 'PENDING') {
      throw new ApiError(400, `This request has already been ${existing.status.toLowerCase()}.`);
    }

    return tx.parkingBooking.update({
      where: { id: bookingId },
      data: {
        status: 'REJECTED',
        rejectedAt: now,
        rejectedReason: cleanReason,
      },
      include: bookingInclude,
    });
  });

  notify({
    userId: updated.userId,
    type: 'PARKING_UPDATE',
    title: 'Parking request declined',
    message: cleanReason
      ? `Your request for ${updated.slot.title} was declined: ${cleanReason}`
      : `Your parking request for ${updated.slot.title} was declined by the host.`,
    data: { route: '/parking/my', bookingId: updated.id, slotId: updated.slotId, tab: 'history' },
  });

  return formatBooking(updated, now);
};

export const vacateBooking = async (userId, bookingId, { manual = false } = {}) => {
  const now = new Date();
  const { updated, isDriver } = await prisma.$transaction(async (tx) => {
    const existing = await tx.parkingBooking.findUnique({
      where: { id: bookingId },
      include: { slot: { select: { id: true, ownerId: true } } },
    });
    if (!existing) throw new ApiError(404, 'Parking booking not found');

    const driver = existing.userId === userId;
    const owner = existing.slot?.ownerId === userId;
    if (!driver && !owner) {
      throw new ApiError(404, 'Booking not found, or it is not yours.');
    }

    await lockSlot(tx, existing.slotId);
    const booking = await tx.parkingBooking.findUnique({ where: { id: bookingId } });
    if (!booking) throw new ApiError(404, 'Parking booking not found');
    if (booking.status === 'CANCELLED') {
      throw new ApiError(400, 'This booking was cancelled and cannot be vacated.');
    }
    if (booking.status === 'COMPLETED') {
      throw new ApiError(
        400,
        booking.vacatedAt
          ? 'This parking space has already been vacated.'
          : 'This parking session has already ended.'
      );
    }
    if (!manual && now < new Date(booking.bookingDate)) {
      throw new ApiError(
        400,
        'This booking has not started yet. Cancel it instead if you no longer need it.'
      );
    }

    const saved = await tx.parkingBooking.update({
      where: { id: bookingId },
      data: {
        status: 'COMPLETED',
        vacatedAt: now,
        vacatedBy: driver ? 'driver' : 'owner',
      },
      include: bookingInclude,
    });
    return { updated: saved, isDriver: driver };
  });

  const vacatedEarly = now < bookingEnd(updated);
  if (isDriver) {
    notify({
      userId: updated.slot.ownerId,
      type: 'PARKING_UPDATE',
      title: vacatedEarly ? 'Parking vacated early' : 'Parking vacated',
      message: `${updated.user?.displayName || 'The driver'} vacated ${updated.slot.title}${
        vacatedEarly ? ' early' : ''
      }. The space is free again.`,
      data: { route: '/parking/my', bookingId: updated.id, slotId: updated.slotId, tab: 'spaces' },
    });
  } else {
    notify({
      userId: updated.userId,
      type: 'PARKING_UPDATE',
      title: 'Parking marked as vacated',
      message: `${updated.slot?.owner?.displayName || 'The host'} marked your parking at ${updated.slot.title} as vacated.`,
      data: { route: '/parking/my', bookingId: updated.id, tab: 'history' },
    });
  }

  return formatBooking(updated, now);
};

export const cancelBooking = async (userId, bookingId) => {
  const existing = await prisma.parkingBooking.findUnique({ where: { id: bookingId } });
  if (!existing) throw new ApiError(404, 'Parking booking not found');
  if (existing.userId !== userId) {
    throw new ApiError(404, 'Booking not found, or it is not yours.');
  }
  if (existing.status === 'CANCELLED') {
    throw new ApiError(400, 'Booking is already cancelled');
  }
  if (existing.status === 'REJECTED') {
    throw new ApiError(400, 'This request was already declined by the host.');
  }
  if (existing.status === 'COMPLETED' || (existing.status === 'CONFIRMED' && bookingEnd(existing) <= new Date())) {
    throw new ApiError(400, 'This parking session has already ended');
  }
  if (existing.status === 'CONFIRMED' && new Date(existing.bookingDate) <= new Date()) {
    throw new ApiError(400, 'This parking session has already started. Vacate the space instead.');
  }

  const wasPending = existing.status === 'PENDING';
  const updated = await prisma.parkingBooking.update({
    where: { id: bookingId },
    data: { status: 'CANCELLED' },
    include: bookingInclude,
  });

  notify({
    userId: updated.slot.ownerId,
    type: 'PARKING_UPDATE',
    title: wasPending ? 'Parking request cancelled' : 'Parking booking cancelled',
    message: wasPending
      ? `${updated.user?.displayName || 'A driver'} withdrew their parking request at ${updated.slot.title}.`
      : `${updated.user?.displayName || 'A driver'} cancelled their booking at ${updated.slot.title}. Those hours are free again.`,
    data: { route: '/parking/my', bookingId: updated.id, slotId: updated.slotId, tab: 'spaces' },
  });

  return formatBooking(updated);
};
