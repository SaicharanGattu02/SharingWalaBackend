import { prisma } from '../../config/db.js';
import { ApiError } from '../../utils/apiError.js';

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

const formatSlot = (slot, userLat = null, userLng = null) => {
  const lat = Number(slot.latitude);
  const lng = Number(slot.longitude);
  const distanceKm =
    Number.isFinite(userLat) && Number.isFinite(userLng)
      ? Number(haversineKm(userLat, userLng, lat, lng).toFixed(2))
      : null;

  return {
    id: slot.id,
    ownerId: slot.ownerId,
    ownerName: slot.owner?.displayName || 'Parking Host',
    ownerPhone: slot.owner?.phone || '',
    title: slot.title,
    address: slot.address,
    latitude: lat,
    longitude: lng,
    vehicleTypes: Array.isArray(slot.vehicleTypes) ? slot.vehicleTypes : ['car'],
    pricePerHour: Number(slot.pricePerHour),
    images: Array.isArray(slot.images) ? slot.images : [],
    description: slot.description || '',
    isAvailable: Boolean(slot.isAvailable),
    distanceKm,
    createdAt: slot.createdAt,
  };
};

const formatBooking = (booking) => {
  const slot = booking.slot;
  const images = Array.isArray(slot?.images) ? slot.images : [];
  return {
    id: booking.id,
    slotId: booking.slotId,
    slotTitle: slot?.title || slot?.address || 'Parking Slot',
    slotAddress: slot?.address || '',
    slotImage: images.length > 0 ? images[0] : null,
    ownerName: slot?.owner?.displayName || 'Parking Host',
    ownerPhone: slot?.owner?.phone || '',
    latitude: slot ? Number(slot.latitude) : 0,
    longitude: slot ? Number(slot.longitude) : 0,
    vehicleType: booking.vehicleType,
    bookingDate: booking.bookingDate,
    durationHours: booking.durationHours,
    pricePerHour: Number(booking.pricePerHour),
    totalAmount: Number(booking.totalAmount),
    status: booking.status.toLowerCase(),
    createdAt: booking.createdAt,
  };
};

export const listNearbySlots = async ({ lat, lng, query, vehicleType }) => {
  const userLat = lat !== undefined && lat !== '' ? Number(lat) : null;
  const userLng = lng !== undefined && lng !== '' ? Number(lng) : null;
  const q = String(query || '').trim().toLowerCase();
  const vt = String(vehicleType || '').trim().toLowerCase();

  const slots = await prisma.parkingSlot.findMany({
    include: {
      owner: { select: { id: true, displayName: true, phone: true } },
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
    .map((slot) => formatSlot(slot, userLat, userLng));

  if (Number.isFinite(userLat) && Number.isFinite(userLng)) {
    filtered.sort((a, b) => {
      if (a.isAvailable !== b.isAvailable) return a.isAvailable ? -1 : 1;
      return (a.distanceKm ?? 9999) - (b.distanceKm ?? 9999);
    });
  }

  return filtered;
};

export const getMySlots = async (userId) => {
  const slots = await prisma.parkingSlot.findMany({
    where: { ownerId: userId },
    include: {
      owner: { select: { id: true, displayName: true, phone: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
  return slots.map((s) => formatSlot(s));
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
      images: payload.images || [],
      description: payload.description || '',
      isAvailable: payload.isAvailable ?? true,
    },
    include: {
      owner: { select: { id: true, displayName: true, phone: true } },
    },
  });
  return formatSlot(created);
};

export const updateSlot = async (userId, slotId, payload) => {
  const existing = await prisma.parkingSlot.findUnique({ where: { id: slotId } });
  if (!existing) throw new ApiError(404, 'Parking slot not found');
  if (existing.ownerId !== userId) {
    throw new ApiError(403, 'You can only update your own parking slots');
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
      ...(payload.images !== undefined ? { images: payload.images } : {}),
      ...(payload.description !== undefined ? { description: payload.description } : {}),
      ...(payload.isAvailable !== undefined ? { isAvailable: payload.isAvailable } : {}),
    },
    include: {
      owner: { select: { id: true, displayName: true, phone: true } },
    },
  });
  return formatSlot(updated);
};

export const deleteSlot = async (userId, slotId) => {
  const existing = await prisma.parkingSlot.findUnique({ where: { id: slotId } });
  if (!existing) throw new ApiError(404, 'Parking slot not found');
  if (existing.ownerId !== userId) {
    throw new ApiError(403, 'You can only delete your own parking slots');
  }
  await prisma.parkingSlot.delete({ where: { id: slotId } });
  return { id: slotId };
};

export const getMyBookings = async (userId) => {
  const bookings = await prisma.parkingBooking.findMany({
    where: { userId },
    include: {
      slot: {
        include: {
          owner: { select: { id: true, displayName: true, phone: true } },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  });
  return bookings.map(formatBooking);
};

export const bookSlot = async (userId, { slotId, vehicleType, bookingDate, durationHours }) => {
  const slot = await prisma.parkingSlot.findUnique({
    where: { id: slotId },
    include: {
      owner: { select: { id: true, displayName: true, phone: true } },
    },
  });
  if (!slot) throw new ApiError(404, 'Parking slot not found');
  if (!slot.isAvailable) {
    throw new ApiError(400, 'This parking slot is currently unavailable');
  }

  const pricePerHour = Number(slot.pricePerHour);
  const totalAmount = pricePerHour * durationHours;

  const booking = await prisma.parkingBooking.create({
    data: {
      slotId: slot.id,
      userId,
      vehicleType: String(vehicleType).toLowerCase(),
      bookingDate: new Date(bookingDate),
      durationHours,
      pricePerHour,
      totalAmount,
      status: 'CONFIRMED',
    },
    include: {
      slot: {
        include: {
          owner: { select: { id: true, displayName: true, phone: true } },
        },
      },
    },
  });

  return formatBooking(booking);
};

export const cancelBooking = async (userId, bookingId) => {
  const existing = await prisma.parkingBooking.findUnique({ where: { id: bookingId } });
  if (!existing) throw new ApiError(404, 'Parking booking not found');
  if (existing.userId !== userId) {
    throw new ApiError(403, 'You can only cancel your own bookings');
  }
  if (existing.status === 'CANCELLED') {
    throw new ApiError(400, 'Booking is already cancelled');
  }

  const updated = await prisma.parkingBooking.update({
    where: { id: bookingId },
    data: { status: 'CANCELLED' },
    include: {
      slot: {
        include: {
          owner: { select: { id: true, displayName: true, phone: true } },
        },
      },
    },
  });

  return formatBooking(updated);
};
