import fs from 'fs';
import path from 'path';
import { prisma, withDbTimeout } from '../../config/db.js';
import { ApiError } from '../../utils/apiError.js';
import { getIO } from '../../config/socket.js';
import { sendRideNotificationPush } from '../../config/firebase.js';
import { toAbsoluteUrl, getServerBaseUrl } from '../../utils/urlHelper.js';
import { createNotification } from '../notification/notification.service.js';
import { getLiveTripState } from '../rider/trip.socket.js';
import { resolveRideRouteData, ensureRideRoadRoute, selectLiveTripStops, geocodePlaceName, haversineDistanceKm } from '../../utils/polyline.js';

const defaultMockRides = [
  {
    id: 'ride_101',
    driverId: 'drv_1',
    driverName: 'Ravi Kumar',
    driverAvatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=400&q=80',
    rating: 4.95,
    totalRides: 124,
    isVerified: true,
    routeMatchPercentage: 95,
    origin: 'Kondapur Main Road',
    destination: 'Cyber Towers, Hitech City',
    departureTime: '08:30 AM',
    date: 'Today',
    mode: 'carpool',
    rideType: 'recurring',
    availableSeats: 3,
    totalSeats: 4,
    vehicleName: 'Honda City',
    vehicleNumber: 'TS 07 FA 1024',
    vehicleColor: 'Silver',
    communityName: 'Hitech Techies Community',
    pickupFlexibility: 'Flexible within 500m',
    notes: 'Daily office commute. Clean car, pleasant music, split fuel cost community ride.',
    status: 'available',
    meetingPoint: 'Near Kondapur Signal Metro Pillar 42',
    isWomenOnly: false,
    pricePerSeat: 45.0,
  },
  {
    id: 'ride_102',
    driverId: 'drv_2',
    driverName: 'Kiran Reddy',
    driverAvatar: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=400&q=80',
    rating: 4.88,
    totalRides: 89,
    isVerified: true,
    routeMatchPercentage: 91,
    origin: 'Miyapur Junction',
    destination: 'Financial District, Gachibowli',
    departureTime: '08:45 AM',
    date: 'Today',
    mode: 'carpool',
    rideType: 'oneTime',
    availableSeats: 2,
    totalSeats: 3,
    vehicleName: 'Tata Nexon EV',
    vehicleNumber: 'TS 08 EX 8820',
    vehicleColor: 'Teal Blue',
    communityName: 'Financial District Commuters',
    pickupFlexibility: 'Exact location pickup',
    notes: 'Electric car commute. AC on, non-smoker car.',
    status: 'available',
    meetingPoint: 'Miyapur Bus Stop',
    isWomenOnly: false,
    pricePerSeat: 50.0,
  },
  {
    id: 'ride_103',
    driverId: 'drv_3',
    driverName: 'Arjun Mehta',
    driverAvatar: 'https://images.unsplash.com/photo-1492562080023-ab3db95bfbce?auto=format&fit=crop&w=400&q=80',
    rating: 4.92,
    totalRides: 64,
    isVerified: true,
    routeMatchPercentage: 88,
    origin: 'Gachibowli Circle',
    destination: 'DLF Cyber City',
    departureTime: '09:00 AM',
    date: 'Today',
    mode: 'bikepool',
    rideType: 'recurring',
    availableSeats: 1,
    totalSeats: 1,
    vehicleName: 'Yamaha FZ-S',
    vehicleNumber: 'TS 09 FZ 3341',
    vehicleColor: 'Matte Black',
    communityName: 'Bikepool Express',
    pickupFlexibility: 'Flexible 2 mins stop',
    notes: 'Spare helmet available. Quick commute to beat office traffic.',
    status: 'available',
    meetingPoint: 'Gachibowli Flyover Start',
    isWomenOnly: false,
    pricePerSeat: 25.0,
  },
  {
    id: 'ride_104',
    driverId: 'drv_4',
    driverName: 'Priya Sharma',
    driverAvatar: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&w=400&q=80',
    rating: 4.98,
    totalRides: 156,
    isVerified: true,
    routeMatchPercentage: 94,
    origin: 'Kukatpally Housing Board',
    destination: 'Mindspace IT Park',
    departureTime: '08:20 AM',
    date: 'Today',
    mode: 'carpool',
    rideType: 'recurring',
    availableSeats: 2,
    totalSeats: 3,
    vehicleName: 'Hyundai i20',
    vehicleNumber: 'TS 09 ER 1102',
    vehicleColor: 'White',
    communityName: 'Women Commuters Club',
    pickupFlexibility: 'KPHB Metro Station',
    notes: 'Women-preferred carpool. Daily IT commute.',
    status: 'available',
    meetingPoint: 'KPHB Metro Pillar 18',
    isWomenOnly: true,
    pricePerSeat: 40.0,
  },
];

/**
 * Format database user into Flutter UserProfile model
 */
const formatUserProfile = (user) => {
  const driverProfile = user.driverProfile;
  const vehicles = (driverProfile?.vehicles || []).map((v) => ({
    id: v.id,
    name: v.model && v.model.trim().length > 0 ? `${v.make} ${v.model}`.trim() : v.make,
    numberPlate: v.registrationNumber,
    color: v.color,
    type: v.vehicleType === 'CAR' ? 'Car' : 'Bike',
    capacity: v.seatCapacity,
  }));

  const trustedContacts = (user.emergencyContacts || []).map((c) => ({
    id: c.id,
    name: c.name,
    phone: c.phone,
    relationship: c.relationship,
  }));

  const joinedCommunities = (user.communityMemberships || []).map((m) => m.communityId);

  const isDriver =
    (user.isDriverMode === true || user.is_driver_mode === 1) ||
    (user.activeRole && (user.activeRole.toUpperCase() === 'HOST' || user.activeRole.toUpperCase() === 'OWNER')) ||
    (user.rolePreference && (user.rolePreference === 'offerRide' || user.rolePreference.toUpperCase() === 'HOST' || user.rolePreference.toUpperCase() === 'OWNER'));
  const activeRole = isDriver ? 'Owner' : 'Rider';

  let formattedAvatar = user.avatarUrl;
  if (formattedAvatar) {
    if (
      formattedAvatar.startsWith('/data/') ||
      formattedAvatar.startsWith('/cache/') ||
      formattedAvatar.startsWith('file:') ||
      formattedAvatar.includes('com.sharing.wala/cache')
    ) {
      formattedAvatar = 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=400&q=80';
    } else {
      formattedAvatar = toAbsoluteUrl(formattedAvatar);
    }
  } else {
    formattedAvatar = 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=400&q=80';
  }

  const trimmedName = (user.displayName || '').trim();
  const isProfileCompleted =
    trimmedName.length > 0 &&
    trimmedName !== 'New Commuter' &&
    trimmedName !== 'Commuter';

  return {
    id: user.id,
    name: user.displayName,
    phone: user.phone,
    avatarUrl: formattedAvatar,
    gender: user.gender === 'MALE' ? 'Male' : user.gender === 'FEMALE' ? 'Female' : 'Other',
    homeArea: user.homeArea || '',
    workArea: user.workArea || '',
    preferredMode: user.preferredMode || 'both',
    rolePreference: user.rolePreference || 'both',
    activeRole: activeRole,
    isDriverMode: isDriver,
    currentRole: activeRole,
    role: activeRole,
    identityVerified: user.phoneVerifiedAt !== null,
    driverVerified: driverProfile?.verificationStatus === 'APPROVED',
    rating: driverProfile ? Number(driverProfile.averageRating) : 5.0,
    totalRidesCompleted: driverProfile?.totalRidesOffered || user.bookingsAsPassenger?.length || 0,
    vehicles,
    trustedContacts,
    joinedCommunities,
    womenOnlyPreference: user.womenOnlyPreference || false,
    isProfileCompleted,
  };
};

/**
 * Format database Ride into Flutter Ride model
 */
/**
 * Only the ride's driver may see who requested a seat (names, phones, pickup
 * points). Everyone else gets the card without passengerRequests.
 */
export const redactRideForViewer = (formatted, ride, viewerUserId) => {
  const hostUserId = ride?.driver?.userId || ride?.driver?.user?.id;
  if (viewerUserId && hostUserId && viewerUserId === hostUserId) return formatted;
  formatted.passengerRequests = [];
  return formatted;
};

export const formatRideForFlutter = (ride) => {
  const driver = ride.driver;
  const user = driver?.user;
  const vehicle = ride.vehicle;

  const departureDate = new Date(ride.departureAt);
  const now = new Date();
  const isPast = !isNaN(departureDate.getTime()) && departureDate.getTime() < now.getTime();
  const is24HoursPast = !isNaN(departureDate.getTime()) && (now.getTime() - departureDate.getTime() > 24 * 60 * 60 * 1000);
  const isToday = departureDate.toDateString() === now.toDateString();
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow = tomorrow.toDateString() === departureDate.toDateString();

  const formattedDate = isToday ? 'Today' : isTomorrow ? 'Tomorrow' : departureDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const formattedTime = departureDate.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });

  const mode = vehicle?.vehicleType === 'BIKE' ? 'bikepool' : 'carpool';
  const price = ride.pricing ? Number(ride.pricing.costPerSeat ?? ride.pricing.baseFare ?? 45.0) : 45.0;

  // Check if ride has valid passenger bookings/requests
  const validBookings = (ride.bookings || []).filter(
    (b) => b.status === 'ACCEPTED' || b.status === 'COMPLETED' || b.status === 'PENDING'
  );
  const hasBookings = validBookings.length > 0;

  const rawStatus = (ride.status || 'PUBLISHED').toUpperCase();
  let status = 'available';

  if (rawStatus === 'CANCELLED') {
    status = 'cancelled';
  } else if (rawStatus === 'COMPLETED') {
    status = 'completed';
  } else if (rawStatus === 'IN_PROGRESS') {
    status = 'in_progress';
  } else if (isPast) {
    if (hasBookings) {
      status = 'completed';
    } else {
      status = 'expired';
    }
  } else {
    status = rawStatus === 'PUBLISHED' ? 'available' : rawStatus.toLowerCase();
  }

  const isExpired = status === 'expired';

  const pendingRequests = (ride.bookings || [])
    .filter((b) => b.status === 'PENDING')
    .map((b) => {
      const cleanNotes = (b.passengerNotes || '').replace(/\[ONBOARD\]/g, '').trim();
      const pickupLocation = b.pickupStop?.name || cleanNotes || `${ride.startLocationName} Point`;
      const dropLocation = b.dropoffStop?.name || ride.endLocationName;
      return {
        bookingId: b.id,
        passengerId: b.passenger?.id || b.passengerId,
        passengerName: b.passenger?.displayName || 'Passenger',
        passengerPhone: b.passenger?.phone || '',
        passengerAvatar: b.passenger?.avatarUrl || '',
        seatsRequested: b.seatsRequested,
        status: 'pending',
        totalFare: Number(b.totalCostContribution || 0),
        pickupLocation,
        dropLocation,
        pickupPoint: pickupLocation,
        dropoffPoint: dropLocation,
        pickupLat: b.pickupStop?.latitude !== undefined ? Number(b.pickupStop.latitude) : Number(ride.startLat),
        pickupLng: b.pickupStop?.longitude !== undefined ? Number(b.pickupStop.longitude) : Number(ride.startLng),
        dropoffLat: b.dropoffStop?.latitude !== undefined ? Number(b.dropoffStop.latitude) : Number(ride.endLat),
        dropoffLng: b.dropoffStop?.longitude !== undefined ? Number(b.dropoffStop.longitude) : Number(ride.endLng),
        requestedAt: b.requestedAt || b.createdAt,
      };
    });

  return {
    id: ride.id,
    driverId: driver?.userId || user?.id || driver?.id || ride.driverId,
    driverName: user?.displayName || 'Driver',
    driverAvatar: user?.avatarUrl || 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=400&q=80',
    rating: driver ? Number(driver.averageRating) : 4.9,
    totalRides: driver?.totalRidesOffered || 10,
    isVerified: driver?.verificationStatus === 'APPROVED',
    routeMatchPercentage: 95,
    origin: ride.startLocationName,
    destination: ride.endLocationName,
    departureTime: formattedTime,
    date: formattedDate,
    mode,
    rideType: ride.recurringRideId ? 'recurring' : 'oneTime',
    availableSeats: ride.availableSeats,
    totalSeats: ride.totalSeats,
    vehicleName: vehicle ? `${vehicle.make} ${vehicle.model}` : 'Vehicle',
    vehicleNumber: vehicle?.registrationNumber || 'TS 09 EQ 1234',
    vehicleColor: vehicle?.color || 'Silver',
    communityName: null,
    pickupFlexibility: 'Flexible within 500m',
    notes: ride.notes || 'Daily commute ride. Clean vehicle, split fuel cost community ride.',
    status,
    isExpired,
    meetingPoint: ride.stops?.[0]?.name || `${ride.startLocationName} Main Gate`,
    isWomenOnly: ride.womenOnly,
    pricePerSeat: price,
    price: price,
    isFree: price === 0 || ride.pricing?.pricingType === 'FREE',
    pricingType: (price === 0 || ride.pricing?.pricingType === 'FREE') ? 'FREE' : 'COST_SHARING',
    passengerRequests: pendingRequests,
    pendingRequestsCount: pendingRequests.length,
  };
};

/**
 * 1. Get Logged-in User Profile
 */
export const getUserProfile = async (userId) => {
  const user = await withDbTimeout(
    async () => {
      return await prisma.user.findUnique({
        where: { id: userId },
        include: {
          driverProfile: {
            include: {
              vehicles: true,
            },
          },
          emergencyContacts: true,
          communityMemberships: true,
          bookingsAsPassenger: {
            where: { status: 'COMPLETED' },
          },
        },
      });
    }
  );

  if (!user) {
    throw new ApiError(404, 'User profile not found');
  }

  return formatUserProfile(user);
};

/**
 * 2. Update User Profile & Preferences
 */
export const updateUserProfile = async (userId, data) => {
  const updatePayload = {};

  if (data.displayName !== undefined) updatePayload.displayName = data.displayName;
  if (data.email !== undefined) updatePayload.email = data.email;
  if (data.avatarUrl !== undefined) {
    let cleanAvatar = data.avatarUrl;
    // Check if client sent base64 image data
    if (cleanAvatar && cleanAvatar.startsWith('data:image/')) {
      try {
        const matches = cleanAvatar.match(/^data:([A-Za-z-+/]+);base64,(.+)$/);
        if (matches && matches.length === 3) {
          const mimeType = matches[1];
          const ext = mimeType.split('/')[1] === 'png' ? 'png' : 'jpg';
          const buffer = Buffer.from(matches[2], 'base64');
          const uploadDir = path.join(process.cwd(), 'public', 'uploads', 'avatars');
          if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
          }
          const fileName = `avatar_${userId}_${Date.now()}.${ext}`;
          const filePath = path.join(uploadDir, fileName);
          fs.writeFileSync(filePath, buffer);
          cleanAvatar = `/uploads/avatars/${fileName}`;
        }
      } catch (err) {
        console.error('[UserService] Failed to save base64 avatar image:', err);
      }
    }
    updatePayload.avatarUrl = cleanAvatar;
  }
  if (data.gender !== undefined) updatePayload.gender = data.gender;
  if (data.homeArea !== undefined) updatePayload.homeArea = data.homeArea;
  if (data.workArea !== undefined) updatePayload.workArea = data.workArea;
  if (data.preferredMode !== undefined) updatePayload.preferredMode = data.preferredMode;
  if (data.rolePreference !== undefined) updatePayload.rolePreference = data.rolePreference;
  if (data.womenOnlyPreference !== undefined) updatePayload.womenOnlyPreference = data.womenOnlyPreference;
  if (data.activeRole !== undefined) {
    const roleUpper = data.activeRole.toUpperCase();
    const isHost = roleUpper === 'HOST' || roleUpper === 'OWNER';
    updatePayload.rolePreference = isHost ? 'offerRide' : 'findRide';
  }
  if (data.isDriverMode !== undefined) {
    const isHost = Boolean(data.isDriverMode);
    updatePayload.rolePreference = isHost ? 'offerRide' : 'findRide';
  }

  const updatedUser = await withDbTimeout(
    async () => {
      return await prisma.user.update({
        where: { id: userId },
        data: updatePayload,
        include: {
          driverProfile: {
            include: { vehicles: true },
          },
          emergencyContacts: true,
          communityMemberships: true,
          bookingsAsPassenger: true,
        },
      });
    }
  );

  if (data.activeRole !== undefined || data.isDriverMode !== undefined) {
    const isDriver = data.isDriverMode !== undefined
      ? Boolean(data.isDriverMode)
      : (data.activeRole.toUpperCase() === 'HOST' || data.activeRole.toUpperCase() === 'OWNER');
    try {
      await prisma.$executeRawUnsafe(
        'UPDATE users SET active_role = ?, is_driver_mode = ? WHERE id = ?',
        isDriver ? 'OWNER' : 'RIDER',
        isDriver ? 1 : 0,
        userId
      );
    } catch {}
  }

  return formatUserProfile(updatedUser);
};

/**
 * 2b. Switch Active Role (Host <-> Guest)
 */
export const switchRole = async (userId, data = {}) => {
  let isDriver = false;
  if (data.isDriverMode !== undefined) {
    isDriver = Boolean(data.isDriverMode);
  } else if (data.role !== undefined) {
    const r = data.role.toUpperCase();
    isDriver = r === 'HOST' || r === 'OWNER';
  } else if (data.activeRole !== undefined) {
    const r = data.activeRole.toUpperCase();
    isDriver = r === 'HOST' || r === 'OWNER';
  }

  const roleName = isDriver ? 'OWNER' : 'RIDER';
  const rolePref = isDriver ? 'offerRide' : 'findRide';

  const updatedUser = await prisma.user.update({
    where: { id: userId },
    data: {
      rolePreference: rolePref,
    },
    include: {
      driverProfile: {
        include: { vehicles: true },
      },
      emergencyContacts: true,
      communityMemberships: true,
      bookingsAsPassenger: true,
    },
  });

  try {
    await prisma.$executeRawUnsafe(
      'UPDATE users SET active_role = ?, is_driver_mode = ? WHERE id = ?',
      roleName,
      isDriver ? 1 : 0,
      userId
    );
  } catch {}

  return formatUserProfile(updatedUser);
};

/**
 * 3. Emergency / Trusted Contacts
 */
export const getTrustedContacts = async (userId) => {
  const contacts = await prisma.emergencyContact.findMany({
    where: { userId },
  });
  return contacts.map((c) => ({
    id: c.id,
    name: c.name,
    phone: c.phone,
    relationship: c.relationship,
  }));
};

export const addTrustedContact = async (userId, { name, phone, relationship }) => {
  const created = await prisma.emergencyContact.create({
    data: {
      userId,
      name: name.trim(),
      phone: phone.trim(),
      relationship: relationship.trim(),
    },
  });
  return {
    id: created.id,
    name: created.name,
    phone: created.phone,
    relationship: created.relationship,
  };
};

export const updateTrustedContact = async (userId, contactId, data = {}) => {
  const existing = await prisma.emergencyContact.findFirst({
    where: { id: contactId, userId },
  });

  if (!existing) {
    throw new ApiError(404, 'Trusted safety contact not found');
  }

  const updated = await prisma.emergencyContact.update({
    where: { id: contactId },
    data: {
      ...(data.name && { name: data.name.trim() }),
      ...(data.phone && { phone: data.phone.trim() }),
      ...(data.relationship && { relationship: data.relationship.trim() }),
    },
  });

  return {
    id: updated.id,
    name: updated.name,
    phone: updated.phone,
    relationship: updated.relationship,
  };
};

export const deleteTrustedContact = async (userId, contactId) => {
  const existing = await prisma.emergencyContact.findFirst({
    where: { id: contactId, userId },
  });

  if (!existing) {
    return { id: contactId, success: true, message: 'Contact already removed' };
  }

  await prisma.emergencyContact.delete({
    where: { id: contactId },
  });

  return { id: contactId, success: true };
};

/**
 * Helper to enrich a formatted ride with the logged-in commuter's booking/request status
 * Status values: 'none' | 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'completed'
 */
export const enrichRideWithUserBooking = (formattedRide, rideBookings = [], currentUserId = null) => {
  let requestStatus = 'none';
  let userBooking = null;

  if (currentUserId && rideBookings && rideBookings.length > 0) {
    const myBooking = rideBookings.find((b) => b.passengerId === currentUserId);
    if (myBooking) {
      const statusLower = myBooking.status.toLowerCase();
      // Normalize 'declined' -> 'rejected', 'pending' -> 'pending', 'accepted' -> 'accepted'
      requestStatus = statusLower === 'declined' ? 'rejected' : statusLower;
      userBooking = {
        bookingId: myBooking.id,
        status: requestStatus,
        seatsRequested: myBooking.seatsRequested,
        totalFare: Number(myBooking.totalCostContribution || 0),
        notes: myBooking.passengerNotes || '',
        requestedAt: myBooking.requestedAt || myBooking.createdAt,
      };
    }
  }

  return {
    ...formattedRide,
    requestStatus,
    bookingStatus: requestStatus,
    isRequestSent: requestStatus !== 'none',
    userBooking,
  };
};

/**
 * 4. Search Available Rides for Commuters
 */
export const searchUserRides = async (query = {}, currentUserId = null) => {
  const {
    origin,
    destination,
    pickup,
    pickupArea,
    pickupPoint,
    drop,
    dropoff,
    dropArea,
    dropoffPoint,
    area,
    location,
    originLat,
    originLng,
    destLat,
    destLng,
    pickupLat,
    pickupLng,
    dropoffLat,
    dropoffLng,
    lat,
    lng,
    radiusKm,
    mode,
    womenOnly,
    verifiedOnly,
    search,
    q,
    date,
    seatsNeeded,
  } = query;

  const effectiveOrigin = String(origin || pickup || pickupArea || pickupPoint || '').trim();
  const effectiveDestination = String(destination || drop || dropoff || dropArea || dropoffPoint || '').trim();
  const effectiveArea = String(area || location || '').trim();
  const keyword = String(search || q || '').trim();
  const seatsNeededNum = Math.max(1, parseInt(seatsNeeded, 10) || 1);

  const pLat = Number(originLat ?? pickupLat ?? lat);
  const pLng = Number(originLng ?? pickupLng ?? lng);
  const dLat = Number(destLat ?? dropoffLat);
  const dLng = Number(destLng ?? dropoffLng);
  const hasPickupCoords = Number.isFinite(pLat) && Number.isFinite(pLng) && (pLat !== 0 || pLng !== 0);
  const hasDropCoords = Number.isFinite(dLat) && Number.isFinite(dLng) && (dLat !== 0 || dLng !== 0);
  const maxRadiusKm = Number.isFinite(Number(radiusKm)) && Number(radiusKm) > 0 ? Number(radiusKm) : 12;

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const futureCutoff = new Date(Date.now() - 10 * 60 * 1000);
  let departureAtFilter = { gte: futureCutoff };

  if (date) {
    if (date.toLowerCase() === 'today') {
      const endOfToday = new Date(startOfToday);
      endOfToday.setHours(23, 59, 59, 999);
      departureAtFilter = { gte: futureCutoff, lte: endOfToday };
    } else if (date.toLowerCase() === 'tomorrow') {
      const startOfTomorrow = new Date(startOfToday);
      startOfTomorrow.setDate(startOfTomorrow.getDate() + 1);
      const endOfTomorrow = new Date(startOfTomorrow);
      endOfTomorrow.setHours(23, 59, 59, 999);
      departureAtFilter = { gte: startOfTomorrow, lte: endOfTomorrow };
    }
  }

  const whereClause = {
    status: 'PUBLISHED',
    availableSeats: { gte: seatsNeededNum },
    departureAt: departureAtFilter,
  };

  const isWomenOnly = womenOnly === 'true' || womenOnly === true;
  if (isWomenOnly) {
    whereClause.womenOnly = true;
  }

  const isVerifiedOnly = verifiedOnly === 'true' || verifiedOnly === true;
  if (isVerifiedOnly) {
    whereClause.driver = { verificationStatus: 'APPROVED' };
  }

  if (mode && mode !== 'all') {
    if (mode === 'bikepool') {
      whereClause.vehicle = { vehicleType: 'BIKE' };
    } else if (mode === 'carpool') {
      whereClause.vehicle = { vehicleType: 'CAR' };
    }
  }

  const cleanLoc = (str) => {
    if (!str || !str.trim()) return '';
    const parts = str.split(',').map((p) => p.trim()).filter(Boolean);
    return parts[0] || str.trim();
  };

  const buildLocationOrConditions = (term, fields = ['start', 'stops']) => {
    const clean = cleanLoc(term);
    const tokens = term.split(/[,;\-\/]/).map((s) => s.trim()).filter((s) => s.length >= 3);
    const values = Array.from(new Set([term, clean, ...tokens.slice(0, 3)].filter(Boolean)));
    const orList = [];
    for (const val of values) {
      if (fields.includes('start')) orList.push({ startLocationName: { contains: val } });
      if (fields.includes('end')) orList.push({ endLocationName: { contains: val } });
      if (fields.includes('stops')) orList.push({ stops: { some: { name: { contains: val } } } });
    }
    return orList;
  };

  const andConditions = [];

  if (effectiveOrigin) {
    andConditions.push({ OR: buildLocationOrConditions(effectiveOrigin, ['start', 'stops']) });
  }

  if (effectiveDestination) {
    andConditions.push({ OR: buildLocationOrConditions(effectiveDestination, ['end', 'stops']) });
  }

  if (effectiveArea) {
    andConditions.push({
      OR: [
        ...buildLocationOrConditions(effectiveArea, ['start', 'end', 'stops']),
        { notes: { contains: cleanLoc(effectiveArea) || effectiveArea } },
      ],
    });
  }

  if (keyword) {
    const kwClean = cleanLoc(keyword) || keyword;
    andConditions.push({
      OR: [
        ...buildLocationOrConditions(keyword, ['start', 'end', 'stops']),
        { notes: { contains: kwClean } },
        { driver: { user: { displayName: { contains: kwClean } } } },
        { vehicle: { make: { contains: kwClean } } },
        { vehicle: { model: { contains: kwClean } } },
        { vehicle: { registrationNumber: { contains: kwClean } } },
      ],
    });
  }

  if (andConditions.length > 0) {
    whereClause.AND = andConditions;
  }

  // Search results are public: never load other passengers' bookings or the
  // driver's full user row (passwordHash, phone). Only the viewer's own bookings
  // are needed to show "request sent / accepted" on each card.
  const rideSearchInclude = {
    driver: {
      select: {
        id: true, userId: true, averageRating: true, totalRidesOffered: true, verificationStatus: true,
        user: { select: { id: true, displayName: true, avatarUrl: true } },
      },
    },
    vehicle: { select: { vehicleType: true, make: true, model: true, registrationNumber: true, color: true } },
    pricing: true,
    stops: { orderBy: { sequence: 'asc' } },
    bookings: {
      where: { passengerId: currentUserId || '__anonymous__' },
      select: {
        id: true, passengerId: true, status: true, seatsRequested: true, totalCostContribution: true,
        passengerNotes: true, requestedAt: true, createdAt: true,
      },
    },
  };

  // Recurring routes do not depend on the main query: start it now.
  // Query active recurring routes from database so they are always visible in search results
  const recurringPromise = (async () => {
  let dbRecurringRides = [];
  try {
    const recurringWhere = {
      isActive: true,
      totalSeats: { gte: seatsNeededNum },
    };
    if (mode && mode !== 'all') {
      recurringWhere.vehicle = { vehicleType: mode === 'bikepool' ? 'BIKE' : 'CAR' };
    }
    if (isVerifiedOnly) {
      recurringWhere.driver = { verificationStatus: 'APPROVED' };
    }
    const recAnd = [];
    if (effectiveOrigin) {
      const origClean = cleanLoc(effectiveOrigin);
      if (origClean) recAnd.push({ startLocationName: { contains: origClean } });
    }
    if (effectiveDestination) {
      const destClean = cleanLoc(effectiveDestination);
      if (destClean) recAnd.push({ endLocationName: { contains: destClean } });
    }
    if (effectiveArea) {
      const areaClean = cleanLoc(effectiveArea);
      if (areaClean) {
        recAnd.push({
          OR: [
            { startLocationName: { contains: areaClean } },
            { endLocationName: { contains: areaClean } },
          ],
        });
      }
    }
    if (keyword) {
      const kwClean = cleanLoc(keyword) || keyword;
      recAnd.push({
        OR: [
          { startLocationName: { contains: kwClean } },
          { endLocationName: { contains: kwClean } },
          { driver: { user: { displayName: { contains: kwClean } } } },
        ],
      });
    }
    if (recAnd.length > 0) {
      recurringWhere.AND = recAnd;
    }

    const recRides = await prisma.recurringRide.findMany({
      where: recurringWhere,
      include: {
        driver: {
          select: {
            userId: true, averageRating: true, totalRidesOffered: true, verificationStatus: true,
            user: { select: { id: true, displayName: true, avatarUrl: true } },
          },
        },
        vehicle: { select: { vehicleType: true, make: true, model: true, registrationNumber: true, color: true } },
      },
      take: 20,
    });

    dbRecurringRides = recRides.map((rec) => {
      const driver = rec.driver;
      const user = driver?.user;
      const vehicle = rec.vehicle;
      const recMode = vehicle?.vehicleType === 'BIKE' ? 'bikepool' : 'carpool';
      let days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
      try {
        if (rec.daysOfWeek) {
          days = typeof rec.daysOfWeek === 'string' ? JSON.parse(rec.daysOfWeek) : rec.daysOfWeek;
        }
      } catch {}

      const price = recMode === 'bikepool' ? 25.0 : 45.0;

      return {
        id: rec.id,
        driverId: driver?.userId || user?.id || rec.driverId,
        driverName: user?.displayName || 'Driver',
        driverAvatar: user?.avatarUrl || 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=400&q=80',
        rating: driver ? Number(driver.averageRating) : 4.9,
        totalRides: driver?.totalRidesOffered || 15,
        isVerified: driver?.verificationStatus === 'APPROVED',
        routeMatchPercentage: 94,
        origin: rec.startLocationName,
        destination: rec.endLocationName,
        departureTime: rec.departureTime || '08:30 AM',
        date: `Recurring (${Array.isArray(days) ? days.join(', ') : 'Daily'})`,
        mode: recMode,
        rideType: 'recurring',
        availableSeats: rec.totalSeats,
        totalSeats: rec.totalSeats,
        vehicleName: vehicle ? `${vehicle.make} ${vehicle.model}`.trim() : (recMode === 'bikepool' ? 'Motorcycle' : 'Sedan Car'),
        vehicleNumber: vehicle?.registrationNumber || 'TS 09 EQ 1234',
        vehicleColor: vehicle?.color || 'Black',
        communityName: null,
        pickupFlexibility: 'Flexible 5 mins stop',
        notes: `Daily recurring commute (${Array.isArray(days) ? days.join(', ') : 'Daily'}). Split fuel cost.`,
        status: 'available',
        meetingPoint: `${rec.startLocationName} Main Gate`,
        isWomenOnly: false,
        pricePerSeat: price,
        price,
        isFree: false,
        pricingType: 'COST_SHARING',
        requestStatus: 'none',
        bookingStatus: 'none',
        isRequestSent: false,
        userBooking: null,
      };
    });
  } catch (err) {
    console.error('Error fetching recurring rides for search:', err);
  }
  return dbRecurringRides;
  })();

  let rides = await prisma.ride.findMany({
    where: whereClause,
    include: rideSearchInclude,
    orderBy: { departureAt: 'asc' },
    take: 40,
  });

  // If strict AND location matching returned no rides, perform relaxed search (pickup OR drop OR area OR nearby coords)
  if (rides.length === 0) {
    const relaxedWhere = {
      status: 'PUBLISHED',
      availableSeats: { gte: seatsNeededNum },
      departureAt: departureAtFilter,
    };
    if (isWomenOnly) relaxedWhere.womenOnly = true;
    if (isVerifiedOnly) relaxedWhere.driver = { verificationStatus: 'APPROVED' };
    if (mode && mode !== 'all') {
      relaxedWhere.vehicle = { vehicleType: mode === 'bikepool' ? 'BIKE' : 'CAR' };
    }

    const orLocationMatch = [];
    if (effectiveOrigin) {
      orLocationMatch.push(...buildLocationOrConditions(effectiveOrigin, ['start', 'end', 'stops']));
    }
    if (effectiveDestination) {
      orLocationMatch.push(...buildLocationOrConditions(effectiveDestination, ['start', 'end', 'stops']));
    }
    if (effectiveArea) {
      orLocationMatch.push(...buildLocationOrConditions(effectiveArea, ['start', 'end', 'stops']));
    }
    if (keyword) {
      const kwClean = cleanLoc(keyword) || keyword;
      orLocationMatch.push(
        ...buildLocationOrConditions(keyword, ['start', 'end', 'stops']),
        { notes: { contains: kwClean } },
        { driver: { user: { displayName: { contains: kwClean } } } }
      );
    }

    if (orLocationMatch.length > 0 && !hasPickupCoords && !hasDropCoords) {
      relaxedWhere.OR = orLocationMatch;
    }

    rides = await prisma.ride.findMany({
      where: relaxedWhere,
      include: rideSearchInclude,
      orderBy: { departureAt: 'asc' },
      take: 40,
    });
  }

  // If still no rides found in DB with relaxed location, fetch active published rides
  if (rides.length === 0) {
    const broadWhere = {
      status: 'PUBLISHED',
      availableSeats: { gte: seatsNeededNum },
      departureAt: departureAtFilter,
    };
    if (isWomenOnly) broadWhere.womenOnly = true;
    if (isVerifiedOnly) broadWhere.driver = { verificationStatus: 'APPROVED' };
    if (mode && mode !== 'all') {
      broadWhere.vehicle = { vehicleType: mode === 'bikepool' ? 'BIKE' : 'CAR' };
    }

    rides = await prisma.ride.findMany({
      where: broadWhere,
      include: rideSearchInclude,
      orderBy: { departureAt: 'asc' },
      take: 30,
    });
  }

  // Strictly filter out any past rides to ensure future-only rides for commuters
  const nowMs = Date.now() - 10 * 60 * 1000;
  const futureRides = rides.filter((r) => {
    if (!r.departureAt) return false;
    const depTime = new Date(r.departureAt).getTime();
    return !isNaN(depTime) && depTime >= nowMs;
  });

  // Score rides for area/pickup/drop relevance (text + stops + coordinate proximity)
  const computeRideMatchScore = (r) => {
    let score = 0;
    const startLower = (r.startLocationName || '').toLowerCase();
    const endLower = (r.endLocationName || '').toLowerCase();
    const stopNames = (r.stops || []).map((s) => (s.name || '').toLowerCase());
    const driverLower = (r.driver?.user?.displayName || '').toLowerCase();
    const notesLower = (r.notes || '').toLowerCase();

    const matchesAny = (term, target) => {
      const clean = cleanLoc(term).toLowerCase();
      return (clean && target.includes(clean)) || target.includes(term.toLowerCase());
    };

    if (effectiveOrigin) {
      if (matchesAny(effectiveOrigin, startLower)) score += 45;
      else if (stopNames.some((n) => matchesAny(effectiveOrigin, n))) score += 32;
      else if (matchesAny(effectiveOrigin, endLower)) score += 15;
    }
    if (effectiveDestination) {
      if (matchesAny(effectiveDestination, endLower)) score += 45;
      else if (stopNames.some((n) => matchesAny(effectiveDestination, n))) score += 32;
      else if (matchesAny(effectiveDestination, startLower)) score += 15;
    }
    if (effectiveArea) {
      if (matchesAny(effectiveArea, startLower) || matchesAny(effectiveArea, endLower)) score += 40;
      else if (stopNames.some((n) => matchesAny(effectiveArea, n))) score += 30;
    }
    if (keyword) {
      if (matchesAny(keyword, startLower) || matchesAny(keyword, endLower)) score += 35;
      else if (stopNames.some((n) => matchesAny(keyword, n))) score += 28;
      else if (matchesAny(keyword, driverLower) || matchesAny(keyword, notesLower)) score += 25;
    }

    const coordPoints = [
      { lat: Number(r.startLat), lng: Number(r.startLng) },
      { lat: Number(r.endLat), lng: Number(r.endLng) },
      ...(r.stops || []).map((s) => ({ lat: Number(s.latitude), lng: Number(s.longitude) })),
    ].filter((pt) => Number.isFinite(pt.lat) && Number.isFinite(pt.lng) && (pt.lat !== 0 || pt.lng !== 0));

    if (hasPickupCoords && coordPoints.length > 0) {
      const minDist = Math.min(...coordPoints.map((pt) => haversineDistanceKm(pLat, pLng, pt.lat, pt.lng)));
      if (minDist <= maxRadiusKm) score += Math.max(10, Math.round(40 - minDist * 2.5));
    }
    if (hasDropCoords && coordPoints.length > 0) {
      const minDist = Math.min(...coordPoints.map((pt) => haversineDistanceKm(dLat, dLng, pt.lat, pt.lng)));
      if (minDist <= maxRadiusKm) score += Math.max(10, Math.round(40 - minDist * 2.5));
    }

    return score;
  };

  futureRides.sort((a, b) => computeRideMatchScore(b) - computeRideMatchScore(a));

  const dbRecurringRides = await recurringPromise;

  const combinedRides = [
    ...futureRides.map((r) => redactRideForViewer(enrichRideWithUserBooking(formatRideForFlutter(r), r.bookings, currentUserId), r, currentUserId)),
    ...dbRecurringRides,
  ];

  // Deduplicate rides: Ensure no commuter sees duplicate ride offers
  const seenRideIds = new Set();
  const seenRouteFingerprints = new Set();
  const uniqueRides = [];

  for (const r of combinedRides) {
    if (!r || !r.id) continue;
    if (seenRideIds.has(r.id)) continue;

    const originNorm = (r.origin || '').trim().toLowerCase().replace(/[\s,]+/g, ' ');
    const destNorm = (r.destination || '').trim().toLowerCase().replace(/[\s,]+/g, ' ');
    const timeNorm = (r.departureTime || '').trim().toLowerCase();
    const modeNorm = (r.mode || '').trim().toLowerCase();
    const fingerprint = `${r.driverId}_${originNorm}_${destNorm}_${timeNorm}_${modeNorm}`;

    if (seenRouteFingerprints.has(fingerprint)) {
      continue;
    }

    seenRideIds.add(r.id);
    seenRouteFingerprints.add(fingerprint);
    uniqueRides.push(r);
  }

  if (uniqueRides.length > 0) {
    return uniqueRides;
  }

  // No matching rides: return an empty list (the app shows its empty state).
  return [];
};

/**
 * 5. Get Ride Details by ID
 */
export const getRideDetails = async (rideId, currentUserId = null) => {
  // Ride + the viewer's own rating are independent: fetch them together.
  const [ride, existingRating] = await Promise.all([
    prisma.ride.findUnique({
    where: { id: rideId },
    include: {
      driver: {
        select: {
          id: true, userId: true, averageRating: true, totalRidesOffered: true, verificationStatus: true,
          user: { select: { id: true, displayName: true, avatarUrl: true } },
        },
      },
      vehicle: true,
      pricing: true,
      stops: {
        orderBy: { sequence: 'asc' },
      },
      bookings: {
        include: {
          passenger: {
            select: { id: true, displayName: true, avatarUrl: true, phone: true },
          },
        },
        orderBy: { createdAt: 'desc' },
      },
    },
    }),
    currentUserId
      ? prisma.rating.findFirst({ where: { rideId, fromUserId: currentUserId } }).catch(() => null)
      : Promise.resolve(null),
  ]);

  if (!ride) {
    // Check if it's a stranger trip
    try {
      const { getStrangerTripById, formatStrangerTripForOffered } = await import('../stranger/stranger.service.js');
      const st = await getStrangerTripById(rideId);
      if (st) {
        return {
          ...formatStrangerTripForOffered(st),
          requestStatus: 'none',
          bookingStatus: 'none',
          isRequestSent: false,
          userBooking: null,
          isFeedbackSubmitted: false,
          hasSubmittedFeedback: false,
          hasRated: false,
          canSubmitFeedback: false,
          userFeedback: null,
          stopsTimeline: [
            { id: 'stop_1', name: st.origin, sequence: 1, type: 'START', time: st.time },
            { id: 'stop_2', name: st.destination, sequence: 2, type: 'END', time: '11:30 AM' },
          ],
        };
      }
    } catch (e) {}

    throw new ApiError(404, 'Ride not found');
  }

  const formatted = formatRideForFlutter(ride);
  formatted.stopsTimeline = ride.stops.map((s) => ({
    id: s.id,
    name: s.name,
    sequence: s.sequence,
    type: s.stopType,
    time: s.estimatedArrivalAt ? new Date(s.estimatedArrivalAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null,
  }));

  // Passenger names/phones are for the driver only.
  const enriched = redactRideForViewer(enrichRideWithUserBooking(formatted, ride.bookings, currentUserId), ride, currentUserId);

  let feedbackText = existingRating?.comment || '';
  let feedbackTags = [];
  if (existingRating && feedbackText) {
    try {
      if (feedbackText.startsWith('{') && feedbackText.endsWith('}')) {
        const parsed = JSON.parse(feedbackText);
        feedbackText = parsed.text || '';
        feedbackTags = Array.isArray(parsed.tags) ? parsed.tags : [];
      }
    } catch (e) {}
  }

  const isCompleted = ride.status === 'COMPLETED';
  const isFeedbackSubmitted = Boolean(existingRating);
  const canSubmitFeedback = isCompleted && !isFeedbackSubmitted;

  enriched.isFeedbackSubmitted = isFeedbackSubmitted;
  enriched.hasSubmittedFeedback = isFeedbackSubmitted;
  enriched.hasRated = isFeedbackSubmitted;
  enriched.canSubmitFeedback = canSubmitFeedback;
  enriched.userFeedback = existingRating
    ? {
        id: existingRating.id,
        ratingId: existingRating.id,
        rating: existingRating.rating,
        comment: feedbackText,
        feedback: feedbackText,
        tags: feedbackTags,
        submittedAt: existingRating.createdAt,
      }
    : null;

  return enriched;
};

/**
 * 6. Request a Seat on a Ride
 */
export const requestSeatOnRide = async (
  passengerUserId,
  rideId,
  {
    seats = 1,
    pickupPoint,
    dropoffPoint,
    pickupLat,
    pickupLng,
    dropoffLat,
    dropoffLng,
    pickupStopId,
    dropoffStopId,
    notes,
  } = {}
) => {
  // 2. Check if explicit stranger trip
  if (rideId && rideId.startsWith('stranger_')) {
    try {
      const { joinStrangerTrip } = await import('../stranger/stranger.service.js');
      return await joinStrangerTrip(passengerUserId, rideId, { seats, pickupPoint, dropoffPoint, notes });
    } catch (e) {
      if (e.statusCode) throw e;
    }
  }

  // Push notifications / socket events are sent only after the booking commits,
  // so a slow FCM call cannot hold the ride row lock or announce a rolled-back request.
  const afterCommit = [];
  const result = await prisma.$transaction(async (tx) => {
    // Serialise seat requests per ride (two taps / two devices / two passengers
    // racing for the last seat): the second request waits for the first to commit.
    await tx.$queryRaw`SELECT id FROM rides WHERE id = ${rideId} FOR UPDATE`;

    const ride = await tx.ride.findUnique({
      where: { id: rideId },
      include: { pricing: true, driver: true },
    });

    if (!ride) {
      // Fallback check stranger trip
      try {
        const { joinStrangerTrip } = await import('../stranger/stranger.service.js');
        return await joinStrangerTrip(passengerUserId, rideId, { seats, pickupPoint, dropoffPoint, notes });
      } catch (e) {
        // If not a stranger trip either, throw clear 'Ride not found'
      }
      throw new ApiError(404, 'Ride not found');
    }

    if (ride.driver && ride.driver.userId === passengerUserId) {
      return {
        bookingId: `host_${ride.id}`,
        rideId,
        status: 'accepted',
        isHost: true,
        seatsBooked: seats,
        totalFare: 0,
        message: 'You are the host of this ride',
      };
    }

    if (!['PUBLISHED', 'FULL'].includes(ride.status)) {
      throw new ApiError(400, 'This ride is no longer accepting seat requests.', [], '', 'RIDE_NOT_BOOKABLE');
    }
    if (ride.departureAt && new Date(ride.departureAt).getTime() < Date.now() - 10 * 60 * 1000) {
      throw new ApiError(400, 'This ride has already departed.', [], '', 'RIDE_DEPARTED');
    }
    if (ride.availableSeats < seats) {
      throw new ApiError(400, `Not enough seats available. Only ${ride.availableSeats} remaining.`);
    }
    if (ride.womenOnly) {
      const me = await tx.user.findUnique({ where: { id: passengerUserId }, select: { gender: true } });
      if (me?.gender !== 'FEMALE') {
        throw new ApiError(400, 'This ride is for women passengers only.', [], '', 'WOMEN_ONLY_RIDE');
      }
    }

    // Check for an existing active booking before creating any stops; a repeat
    // request used to add another pickup/drop pair to the ride's route each time.
    const existingActive = await tx.booking.findFirst({
      where: {
        rideId,
        passengerId: passengerUserId,
        status: { in: ['PENDING', 'ACCEPTED'] },
      },
    });

    if (existingActive) {
      if (existingActive.status === 'ACCEPTED') {
        throw new ApiError(400, 'You already have a confirmed seat on this ride');
      }
      return {
        bookingId: existingActive.id,
        rideId,
        status: 'pending',
        seatsBooked: existingActive.seatsRequested,
        totalFare: Number(existingActive.totalCostContribution || 0),
        message: 'Your seat request is already pending with the host.',
      };
    }

    const stops = await tx.rideStop.findMany({
      where: { rideId },
      orderBy: { sequence: 'asc' },
    });
    // Identify START / END by type first: once passenger stops are inserted,
    // sequence numbers alone no longer say which stop is the destination.
    const startStop = stops.find((s) => s.stopType === 'START') || stops[0];
    const endStop = stops.find((s) => s.stopType === 'END') || stops[stops.length - 1];

    let maxSeq = stops.reduce((max, s) => Math.max(max, Number(s.sequence || 0)), 0);

    // New PICKUP / DROPOFF stops take END's slot and END moves to the new last
    // slot, so the stop list always reads START → passenger stops → END.
    // (Appending after END made the trip route go to the destination first.)
    const nextStopSequence = async () => {
      maxSeq += 1;
      if (!endStop || endStop.stopType !== 'END') return maxSeq;
      const slot = Number(endStop.sequence);
      // ride_stops has a unique (rideId, sequence) index: free the slot first.
      await tx.rideStop.update({ where: { id: endStop.id }, data: { sequence: maxSeq } });
      endStop.sequence = maxSeq;
      return slot;
    };

    let resolvedPickupStop = pickupStopId ? stops.find((s) => s.id === pickupStopId) : null;
    if (!resolvedPickupStop && (pickupPoint || (Number.isFinite(Number(pickupLat)) && Number.isFinite(Number(pickupLng))))) {
      const pLat = Number.isFinite(Number(pickupLat)) ? Number(pickupLat) : Number(ride.startLat);
      const pLng = Number.isFinite(Number(pickupLng)) ? Number(pickupLng) : Number(ride.startLng);
      const pName = (pickupPoint || startStop?.name || ride.startLocationName).trim();
      if (pName !== startStop?.name || pLat !== Number(startStop?.latitude) || pLng !== Number(startStop?.longitude)) {
        const pickupSeq = await nextStopSequence();
        resolvedPickupStop = await tx.rideStop.create({
          data: {
            rideId,
            stopType: 'PICKUP',
            name: pName,
            latitude: pLat,
            longitude: pLng,
            sequence: pickupSeq,
            estimatedArrivalAt: ride.departureAt,
          },
        });
      }
    }
    if (!resolvedPickupStop) resolvedPickupStop = startStop;

    let resolvedDropoffStop = dropoffStopId ? stops.find((s) => s.id === dropoffStopId) : null;
    if (!resolvedDropoffStop && (dropoffPoint || (Number.isFinite(Number(dropoffLat)) && Number.isFinite(Number(dropoffLng))))) {
      const dLat = Number.isFinite(Number(dropoffLat)) ? Number(dropoffLat) : Number(ride.endLat);
      const dLng = Number.isFinite(Number(dropoffLng)) ? Number(dropoffLng) : Number(ride.endLng);
      const dName = (dropoffPoint || endStop?.name || ride.endLocationName).trim();
      if (dName !== endStop?.name || dLat !== Number(endStop?.latitude) || dLng !== Number(endStop?.longitude)) {
        const dropoffSeq = await nextStopSequence();
        resolvedDropoffStop = await tx.rideStop.create({
          data: {
            rideId,
            stopType: 'DROPOFF',
            name: dName,
            latitude: dLat,
            longitude: dLng,
            sequence: dropoffSeq,
            estimatedArrivalAt: ride.estimatedArrivalAt,
          },
        });
      }
    }
    if (!resolvedDropoffStop) resolvedDropoffStop = endStop;

    const pricePerSeat = ride.pricing ? Number(ride.pricing.costPerSeat ?? 45.0) : 45.0;
    const totalFare = pricePerSeat * seats;

    // Clean up any old rejected/cancelled bookings for this passenger on this ride to prevent duplicates
    await tx.booking.deleteMany({
      where: {
        rideId,
        passengerId: passengerUserId,
        status: { in: ['REJECTED', 'CANCELLED'] },
      },
    });

    // Create Booking
    const booking = await tx.booking.create({
      data: {
        rideId,
        passengerId: passengerUserId,
        pickupStopId: resolvedPickupStop.id,
        dropoffStopId: resolvedDropoffStop.id,
        seatsRequested: seats,
        totalCostContribution: totalFare,
        passengerNotes: notes || pickupPoint || `${ride.startLocationName} Pickup`,
        status: ride.autoAccept ? 'ACCEPTED' : 'PENDING',
        acceptedAt: ride.autoAccept ? new Date() : null,
      },
    });

    // If auto-accepted, take the seats with a conditional update (never below zero)
    if (ride.autoAccept) {
      const taken = await tx.ride.updateMany({
        where: { id: rideId, availableSeats: { gte: seats } },
        data: { availableSeats: { decrement: seats } },
      });
      if (taken.count === 0) {
        throw new ApiError(409, 'Not enough seats remaining on this ride.', [], '', 'SEATS_UNAVAILABLE');
      }
      if (ride.availableSeats - seats === 0) {
        await tx.ride.update({ where: { id: rideId }, data: { status: 'FULL' } });
      }
    }

    // Fetch passenger info for rich notification & real-time badge update
    const passenger = await tx.user.findUnique({
      where: { id: passengerUserId },
      select: { id: true, displayName: true, avatarUrl: true, phone: true },
    });
    const passengerName = passenger?.displayName || 'A commuter';
    let hostUserId = ride.driver?.userId;
    if (!hostUserId && ride.driverId) {
      try {
        const dp = await tx.driverProfile.findUnique({
          where: { id: ride.driverId },
          select: { userId: true },
        });
        hostUserId = dp?.userId;
      } catch (_) {}
    }
    if (!hostUserId) hostUserId = ride.driverId;

    const pickupLocationName = resolvedPickupStop?.name || pickupPoint || ride.startLocationName;
    const dropoffLocationName = resolvedDropoffStop?.name || dropoffPoint || ride.endLocationName;
    const resolvedPickupLat = Number(resolvedPickupStop?.latitude ?? ride.startLat);
    const resolvedPickupLng = Number(resolvedPickupStop?.longitude ?? ride.startLng);
    const resolvedDropoffLat = Number(resolvedDropoffStop?.latitude ?? ride.endLat);
    const resolvedDropoffLng = Number(resolvedDropoffStop?.longitude ?? ride.endLng);

    afterCommit.push(async () => {
    if (hostUserId) {
      // 1. Dispatch rich in-app notification & push alert to Host
      try {
        await createNotification({
          userId: hostUserId,
          type: 'BOOKING_REQUEST',
          title: 'New Seat Request 🚗',
          message: `${passengerName} requested ${seats} seat(s) (${pickupLocationName} → ${dropoffLocationName})`,
          data: {
            rideId,
            bookingId: booking.id,
            passengerId: passengerUserId,
            passengerName,
            seats: String(seats),
            pickupLocation: pickupLocationName,
            dropLocation: dropoffLocationName,
            pickupLat: String(resolvedPickupLat),
            pickupLng: String(resolvedPickupLng),
            dropoffLat: String(resolvedDropoffLat),
            dropoffLng: String(resolvedDropoffLng),
            route: '/my-rides',
          },
          sendPush: true,
        });
      } catch (notifErr) {
        console.warn('⚠️ Host notification creation failed:', notifErr.message);
      }

      // 2. Real-time WebSocket emission to Host for badge & in-app alert
      try {
        const io = getIO();
        const eventPayload = {
          rideId,
          bookingId: booking.id,
          passengerId: passengerUserId,
          passengerName,
          passengerAvatar: passenger?.avatarUrl || null,
          passengerPhone: passenger?.phone || null,
          seatsRequested: seats,
          totalFare,
          pickupLocation: pickupLocationName,
          dropLocation: dropoffLocationName,
          pickupPoint: pickupLocationName,
          dropoffPoint: dropoffLocationName,
          pickupLat: resolvedPickupLat,
          pickupLng: resolvedPickupLng,
          dropoffLat: resolvedDropoffLat,
          dropoffLng: resolvedDropoffLng,
          status: booking.status.toLowerCase(),
          requestedAt: new Date().toISOString(),
          message: `${passengerName} requested a seat (${pickupLocationName} → ${dropoffLocationName})`,
        };
        io.to(`user:${hostUserId}`).emit('ride:seat_requested', eventPayload);
        io.to(`user:${hostUserId}`).emit('notification', {
          title: 'New Seat Request 🚗',
          body: `${passengerName} requested ${seats} seat(s) (${pickupLocationName} → ${dropoffLocationName})`,
          data: eventPayload,
        });
      } catch (ioErr) {
        console.warn('⚠️ Socket emission failed:', ioErr.message);
      }
    }

    // 3. Only notify Passenger immediately if auto-accepted (otherwise Rider-only gets the request notification)
    if (booking.status === 'ACCEPTED') {
      try {
        await createNotification({
          userId: passengerUserId,
          type: 'BOOKING_ACCEPTED',
          title: 'Booking Confirmed! 🎉',
          message: `Your seat on the trip to ${ride.endLocationName} is confirmed!`,
          data: {
            rideId,
            bookingId: booking.id,
            seats: String(seats),
            route: '/active-ride',
          },
          sendPush: true,
        });
      } catch (notifErr) {
        console.warn('⚠️ Passenger notification failed:', notifErr.message);
      }
    }
    });

    return {
      bookingId: booking.id,
      rideId,
      status: booking.status === 'ACCEPTED' ? 'accepted' : 'pending',
      seatsBooked: seats,
      totalFare,
      message: ride.autoAccept ? 'Seat confirmed automatically!' : 'Seat request sent to rider.',
    };
  });

  for (const task of afterCommit) {
    await task().catch((err) => console.warn('⚠️ Post-booking notification failed:', err.message));
  }
  return result;
};

/**
 * 7. My Rides (Unified 3-tab support: History, Recurring, Offered, Requested)
 * Handles all tabs for MyRidesScreen:
 * - History: completed and cancelled trips
 * - Recurring: user's recurring daily routes
 * - Offered: active host rides
 * - Requested: active passenger bookings
 */
export const getUserMyRides = async (userId, query = {}) => {
  const search = (query.search || query.q || '').trim().toLowerCase();
  const tabFilter = (query.type || query.tab || query.filter || '').trim().toLowerCase();
  // History grows forever; return the most recent N (default 100, max 200).
  const historyLimit = Math.min(200, Math.max(1, parseInt(query.limit, 10) || 100));

  // Role filtering support (via query: role=host/guest, activeRole=host/guest, isHost=true/false)
  const rawRole = (query.role || query.activeRole || query.userRole || query.mode || '').trim().toLowerCase();
  const filterHostOnly =
    rawRole === 'host' ||
    rawRole === 'driver' ||
    rawRole === 'rider' ||
    query.isHost === true ||
    query.isHost === 'true';
  const filterGuestOnly =
    rawRole === 'guest' ||
    rawRole === 'passenger' ||
    rawRole === 'user' ||
    query.isHost === false ||
    query.isHost === 'false';

  const knownTabs = ['history', 'recurring', 'offered', 'requested'];
  const wants = (tab) => !knownTabs.includes(tabFilter) || tabFilter === tab;

  // Only the fields formatRideForFlutter reads (never the driver's passwordHash/phone).
  const driverSelect = {
    select: {
      id: true, userId: true, averageRating: true, totalRidesOffered: true, verificationStatus: true,
      user: { select: { id: true, displayName: true, avatarUrl: true } },
    },
  };
  const vehicleSelect = { select: { vehicleType: true, make: true, model: true, registrationNumber: true, color: true } };
  const hostBookingsInclude = {
    include: {
      passenger: { select: { id: true, displayName: true, phone: true, avatarUrl: true } },
    },
    orderBy: { createdAt: 'desc' },
  };
  const toHostRequests = (r) => r.bookings.map((b) => ({
    bookingId: b.id,
    passengerId: b.passenger.id,
    passengerName: b.passenger.displayName,
    passengerPhone: b.passenger.phone,
    passengerAvatar: b.passenger.avatarUrl,
    seatsRequested: b.seatsRequested,
    status: b.status.toLowerCase(),
    totalFare: Number(b.totalCostContribution || 0),
    requestedAt: b.requestedAt || b.createdAt,
  }));
  const depMs = (d) => {
    const t = d ? new Date(d).getTime() : NaN;
    return Number.isFinite(t) ? t : 0;
  };

  const loadStrangerHostTrips = async () => {
    try {
      const mod = await import('../stranger/stranger.service.js');
      return { mod, trips: mod.getStrangerTripsByHost(userId) };
    } catch (err) {
      return { mod: null, trips: [] };
    }
  };

  const [driver, strangerHost] = await Promise.all([
    prisma.driverProfile.findUnique({ where: { userId }, select: { id: true } }),
    wants('history') || wants('offered') ? loadStrangerHostTrips() : Promise.resolve({ mod: null, trips: [] }),
  ]);

  // ----------------------------------------------------
  // 1. History: Completed & Cancelled trips (Driver + Passenger)
  // ----------------------------------------------------
  const buildHistory = async () => {
    const [hostedHistory, passengerHistoryBookings] = await Promise.all([
      // 1a. Hosted rides that are COMPLETED, CANCELLED, or past departure (Host perspective)
      driver && !filterGuestOnly
        ? prisma.ride.findMany({
            where: {
              driverId: driver.id,
              OR: [
                { status: { in: ['COMPLETED', 'CANCELLED'] } },
                { departureAt: { lt: new Date() } },
              ],
            },
            include: { vehicle: vehicleSelect, pricing: true, driver: driverSelect, bookings: hostBookingsInclude },
            orderBy: { departureAt: 'desc' },
            take: historyLimit,
          })
        : [],
      // 1b. Passenger bookings that are COMPLETED or CANCELLED or REJECTED (Guest perspective)
      !filterHostOnly
        ? prisma.booking.findMany({
            where: {
              passengerId: userId,
              ride: { driver: { userId: { not: userId } } },
              OR: [
                { status: { in: ['COMPLETED', 'CANCELLED', 'REJECTED'] } },
                { ride: { status: { in: ['COMPLETED', 'CANCELLED'] } } },
              ],
            },
            include: {
              ride: { include: { driver: driverSelect, vehicle: vehicleSelect, pricing: true, stops: true } },
            },
            orderBy: { createdAt: 'desc' },
            take: historyLimit,
          })
        : [],
    ]);

    const history = [];
    const seen = new Set();
    for (const r of hostedHistory) {
      const formatted = formatRideForFlutter(r);
      // If within 24 hours of departure and had 0 bookings, it still belongs in Offered, not History
      if (formatted.status === 'available') continue;
      formatted.isHost = true;
      formatted.cancellationReason = r.cancellationReason || (formatted.status === 'cancelled' ? 'Trip cancelled' : null);
      formatted.passengerRequests = toHostRequests(r);
      seen.add(r.id);
      history.push({ item: formatted, at: depMs(r.departureAt) });
    }

    for (const b of passengerHistoryBookings) {
      if (!b.ride) continue;
      if (b.ride.driver?.userId === userId || seen.has(b.ride.id)) continue;
      const formatted = formatRideForFlutter(b.ride);
      formatted.bookingId = b.id;
      formatted.seatsBooked = b.seatsRequested;
      formatted.bookingStatus = b.status.toLowerCase();
      formatted.isHost = false;
      const isCancelled = b.status === 'CANCELLED' || b.status === 'REJECTED' || b.ride.status === 'CANCELLED';
      formatted.status = isCancelled ? 'cancelled' : 'completed';
      formatted.cancellationReason = b.ride.cancellationReason || (isCancelled ? 'Trip cancelled' : null);
      seen.add(b.ride.id);
      history.push({ item: formatted, at: depMs(b.ride.departureAt) });
    }

    // Past / cancelled / expired Stranger Trips
    const { mod, trips } = strangerHost;
    if (mod) {
      for (const st of trips) {
        if (mod.isDateTimePast(st.date, st.time) || ['CANCELLED', 'COMPLETED', 'EXPIRED'].includes(st.status)) {
          if (!seen.has(st.id)) {
            seen.add(st.id);
            history.push({ item: mod.formatStrangerTripForOffered(st), at: depMs(st.departureAt || st.date) });
          }
        }
      }
    }

    // Newest first, by the real departure time (the display "date" is "Today"/"Mar 5").
    history.sort((a, b) => b.at - a.at);
    return history.map((h) => h.item);
  };

  // ----------------------------------------------------
  // 2. Recurring: Active Recurring Routes
  // ----------------------------------------------------
  const buildRecurring = async () => {
    if (!driver) return [];
    const recurringRides = await prisma.recurringRide.findMany({
      where: { driverId: driver.id, isActive: true },
      include: { vehicle: vehicleSelect },
      orderBy: { createdAt: 'desc' },
    });

    return recurringRides.map((rec) => {
      let days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
      try {
        if (rec.daysOfWeek) {
          days = typeof rec.daysOfWeek === 'string' ? JSON.parse(rec.daysOfWeek) : rec.daysOfWeek;
        }
      } catch {}

      return {
        id: rec.id,
        origin: rec.startLocationName,
        destination: rec.endLocationName,
        departureTime: rec.departureTime,
        returnTime: rec.returnTime || '',
        activeDays: days,
        daysOfWeek: days,
        totalSeats: rec.totalSeats,
        seats: rec.totalSeats,
        availableSeats: rec.totalSeats,
        mode: rec.vehicle?.vehicleType === 'BIKE' ? 'bikepool' : 'carpool',
        vehicleName: rec.vehicle ? `${rec.vehicle.make} ${rec.vehicle.model}`.trim() : 'Vehicle',
        vehicleNumber: rec.vehicle?.registrationNumber || '',
        vehicleColor: rec.vehicle?.color || '',
        isActive: rec.isActive,
        status: rec.isActive ? 'active' : 'paused',
        createdAt: rec.createdAt,
      };
    });
  };

  // ----------------------------------------------------
  // 3. Offered: Active Host Offered Rides (Upcoming only, not expired)
  // ----------------------------------------------------
  const buildOffered = async () => {
    const offered = [];
    if (driver) {
      const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const activeOfferedRides = await prisma.ride.findMany({
        where: {
          driverId: driver.id,
          status: { in: ['PUBLISHED', 'IN_PROGRESS', 'FULL'] },
          departureAt: { gte: twentyFourHoursAgo },
        },
        include: { vehicle: vehicleSelect, pricing: true, driver: driverSelect, bookings: hostBookingsInclude },
        orderBy: { departureAt: 'asc' },
      });

      for (const r of activeOfferedRides) {
        const formatted = formatRideForFlutter(r);
        // Completed, cancelled, or expired rides belong in History, not Offered
        if (formatted.status === 'expired' || formatted.status === 'completed' || formatted.status === 'cancelled') continue;
        formatted.isHost = true;
        formatted.passengerRequests = toHostRequests(r);
        offered.push(formatted);
      }
    }

    // Stranger Trips posted by this host (Active / within 24h)
    const { mod, trips } = strangerHost;
    if (mod) {
      for (const st of trips) {
        const formatted = mod.formatStrangerTripForOffered(st);
        if (formatted.status === 'expired' || formatted.status === 'cancelled' || formatted.status === 'completed') continue;
        if (!offered.some((o) => o.id === st.id)) offered.push(formatted);
      }
    }
    return offered;
  };

  // ----------------------------------------------------
  // 4. Requested: Active Passenger Bookings (Upcoming only)
  // ----------------------------------------------------
  const buildRequested = async () => {
    const activeBookings = await prisma.booking.findMany({
      where: {
        passengerId: userId,
        status: { in: ['PENDING', 'ACCEPTED'] },
        ride: {
          status: { in: ['PUBLISHED', 'IN_PROGRESS', 'FULL'] },
          departureAt: { gte: new Date() },
          driver: { userId: { not: userId } },
        },
      },
      include: {
        ride: { include: { driver: driverSelect, vehicle: vehicleSelect, pricing: true, stops: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const requested = [];
    for (const b of activeBookings) {
      if (!b.ride || b.ride.driver?.userId === userId) continue;
      const formatted = formatRideForFlutter(b.ride);
      if (formatted.isExpired || formatted.status === 'expired') continue;
      formatted.bookingId = b.id;
      formatted.seatsBooked = b.seatsRequested;
      formatted.bookingStatus = b.status.toLowerCase();
      formatted.isHost = false;
      requested.push(formatted);
    }
    return requested;
  };

  // Only build what the client asked for; independent tabs load in parallel.
  const [history, recurring, offered, requested] = await Promise.all([
    wants('history') ? buildHistory() : [],
    wants('recurring') ? buildRecurring() : [],
    wants('offered') ? buildOffered() : [],
    wants('requested') ? buildRequested() : [],
  ]);

  // Apply optional search filter
  const applySearch = (list) => {
    if (!search) return list;
    return list.filter((r) =>
      (r.origin && r.origin.toLowerCase().includes(search)) ||
      (r.destination && r.destination.toLowerCase().includes(search)) ||
      (r.driverName && r.driverName.toLowerCase().includes(search)) ||
      (r.vehicleName && r.vehicleName.toLowerCase().includes(search))
    );
  };

  const filteredHistory = applySearch(history);
  const filteredRecurring = applySearch(recurring);
  const filteredOffered = applySearch(offered);
  const filteredRequested = applySearch(requested);

  // Return tab-specific array if client explicitly requests tab
  if (tabFilter === 'history') return filteredHistory;
  if (tabFilter === 'recurring') return filteredRecurring;
  if (tabFilter === 'offered') return filteredOffered;
  if (tabFilter === 'requested') return filteredRequested;

  // Single unified response object supporting all Flutter state bindings
  return {
    history: filteredHistory,
    recurring: filteredRecurring,
    offered: filteredOffered,
    requested: filteredRequested,
    myHistoryRides: filteredHistory,
    recurringRoutes: filteredRecurring,
    myOfferedRides: filteredOffered,
    myRequestedRides: filteredRequested,
    // Backward compatibility aliases
    active: filteredOffered.length > 0 ? filteredOffered : filteredRequested,
    upcoming: filteredRequested,
    completed: filteredHistory.filter((h) => h.status === 'completed'),
  };
};

/**
 * 8. Active Ride Live Tracking Details
 */
export const getActiveRideTracking = async (userId, rideId) => {
  let targetRideId = rideId;

  // Auto-resolve if rideId is not passed or is 'active' / 'current'
  if (!targetRideId || targetRideId === 'active' || targetRideId === 'current') {
    // 1. Prefer genuinely IN_PROGRESS rides first (passenger or driver)
    const [driver, inProgressBooking] = await Promise.all([
      prisma.driverProfile.findUnique({ where: { userId }, select: { id: true } }),
      prisma.booking.findFirst({
        where: {
          passengerId: userId,
          status: { in: ['ACCEPTED', 'COMPLETED'] },
          ride: { status: 'IN_PROGRESS' },
        },
        orderBy: { createdAt: 'desc' },
        select: { rideId: true },
      }),
    ]);

    if (inProgressBooking) {
      targetRideId = inProgressBooking.rideId;
    } else if (driver) {
      const inProgressDriverRide = await prisma.ride.findFirst({
        where: { driverId: driver.id, status: 'IN_PROGRESS' },
        orderBy: { departureAt: 'desc' },
      });
      if (inProgressDriverRide) targetRideId = inProgressDriverRide.id;
    }

    // 2. Fall back to upcoming PUBLISHED rides if nothing is IN_PROGRESS
    if (!targetRideId) {
      const publishedBooking = await prisma.booking.findFirst({
        where: {
          passengerId: userId,
          status: { in: ['ACCEPTED', 'COMPLETED'] },
          ride: { status: 'PUBLISHED' },
        },
        orderBy: { createdAt: 'desc' },
      });

      if (publishedBooking) {
        targetRideId = publishedBooking.rideId;
      } else if (driver) {
        const publishedDriverRide = await prisma.ride.findFirst({
          where: { driverId: driver.id, status: 'PUBLISHED' },
          orderBy: { departureAt: 'desc' },
        });
        if (publishedDriverRide) targetRideId = publishedDriverRide.id;
      }
    }
  }

  if (!targetRideId) {
    return {
      hasActiveRide: false,
      rideId: null,
      status: 'none',
      message: 'No active running trip found at this time',
    };
  }

  const ride = await prisma.ride.findUnique({
    where: { id: targetRideId },
    include: {
      driver: { include: { user: true } },
      vehicle: true,
      pricing: true,
      route: { include: { waypoints: { orderBy: { sequence: 'asc' } } } },
      stops: { orderBy: { sequence: 'asc' } },
      bookings: {
        where: { status: { in: ['PENDING', 'ACCEPTED', 'COMPLETED'] } },
        include: {
          passenger: { select: { id: true, displayName: true, phone: true, avatarUrl: true } },
          pickupStop: true,
          dropoffStop: true,
        },
        orderBy: { createdAt: 'desc' },
      },
    },
  });

  if (!ride) {
    throw new ApiError(404, 'Active ride not found');
  }

  // Live tracking exposes phones and pickup points: only the driver and
  // confirmed passengers of this ride may see it.
  const isRideMember =
    ride.driver?.userId === userId ||
    (ride.bookings || []).some((b) => b.passengerId === userId && ['ACCEPTED', 'COMPLETED'].includes(b.status));
  if (!isRideMember) {
    throw new ApiError(404, 'Active ride not found');
  }

  // If ride was created with 0,0 coordinates, resolve & persist them on the fly
  let resolvedStartLat = Number(ride.startLat);
  let resolvedStartLng = Number(ride.startLng);
  let resolvedEndLat = Number(ride.endLat);
  let resolvedEndLng = Number(ride.endLng);
  const coordUpdates = {};

  if (resolvedStartLat === 0 || resolvedStartLng === 0) {
    const geoStart = await geocodePlaceName(ride.startLocationName);
    if (geoStart) {
      resolvedStartLat = geoStart.latitude;
      resolvedStartLng = geoStart.longitude;
      coordUpdates.startLat = resolvedStartLat;
      coordUpdates.startLng = resolvedStartLng;
      ride.startLat = resolvedStartLat;
      ride.startLng = resolvedStartLng;
    }
  }
  if (resolvedEndLat === 0 || resolvedEndLng === 0) {
    const geoEnd = await geocodePlaceName(ride.endLocationName);
    if (geoEnd) {
      resolvedEndLat = geoEnd.latitude;
      resolvedEndLng = geoEnd.longitude;
      coordUpdates.endLat = resolvedEndLat;
      coordUpdates.endLng = resolvedEndLng;
      ride.endLat = resolvedEndLat;
      ride.endLng = resolvedEndLng;
    }
  }
  if (Object.keys(coordUpdates).length > 0) {
    prisma.ride.update({ where: { id: ride.id }, data: coordUpdates }).catch(() => {});
  }

  const isCaptain = Boolean(ride.driver?.userId && ride.driver.userId === userId);
  const userBooking = ride.bookings?.find((b) => b.passengerId === userId) || null;
  const departureDate = new Date(ride.departureAt);
  const formattedTime = departureDate.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  const formattedDate = departureDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const price = userBooking?.totalCostContribution
    ? Number(userBooking.totalCostContribution)
    : ride.pricing
    ? Number(ride.pricing.costPerSeat ?? 45.0)
    : 45.0;

  const routeData = await ensureRideRoadRoute(prisma, ride);

  // Deduplicate active bookings by passengerId (latest first)
  const latestBookingsMap = new Map();
  for (const b of ride.bookings || []) {
    if (!latestBookingsMap.has(b.passengerId)) {
      latestBookingsMap.set(b.passengerId, b);
    }
  }
  const activeBookingRows = Array.from(latestBookingsMap.values())
    .filter((b) => b.status === 'ACCEPTED' || b.status === 'COMPLETED' || (b.passengerNotes && b.passengerNotes.includes('[ONBOARD]')));
  const liveStops = selectLiveTripStops(ride.stops, activeBookingRows);
  const ridePassengers = activeBookingRows
    .map((b) => {
      const isCompleted = b.status === 'COMPLETED';
      const isOnboard = !isCompleted && Boolean(b.passengerNotes && b.passengerNotes.includes('[ONBOARD]'));
      const cleanNotes = (b.passengerNotes || '').replace(/\[ONBOARD\]/g, '').trim();
      const pickupLat = b.pickupStop?.latitude !== undefined ? Number(b.pickupStop.latitude) : Number(ride.startLat);
      const pickupLng = b.pickupStop?.longitude !== undefined ? Number(b.pickupStop.longitude) : Number(ride.startLng);
      const dropoffLat = b.dropoffStop?.latitude !== undefined ? Number(b.dropoffStop.latitude) : Number(ride.endLat);
      const dropoffLng = b.dropoffStop?.longitude !== undefined ? Number(b.dropoffStop.longitude) : Number(ride.endLng);
      const statusLabel = isCompleted ? 'Dropped Off' : isOnboard ? 'Onboard' : 'Confirmed';

      return {
        id: b.id,
        bookingId: b.id,
        passengerId: b.passengerId,
        name: b.passenger?.displayName || 'Passenger',
        phone: b.passenger?.phone || '',
        avatarUrl:
          b.passenger?.avatarUrl ||
          'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=200&q=80',
        seats: b.seatsRequested,
        fare: Number(b.totalCostContribution || 0),
        isPickedUp: isOnboard || isCompleted,
        isOnboard,
        isDroppedOff: isCompleted,
        isCompleted,
        nextAction: isCompleted ? 'NONE' : isOnboard ? 'DROPOFF' : 'PICKUP',
        status: statusLabel,
        statusLabel,
        rawStatus: b.status.toLowerCase(),
        pickupLocation: b.pickupStop?.name || cleanNotes || `${ride.startLocationName} Point`,
        dropLocation: b.dropoffStop?.name || ride.endLocationName,
        pickupPoint: b.pickupStop?.name || cleanNotes || `${ride.startLocationName} Point`,
        dropoffPoint: b.dropoffStop?.name || ride.endLocationName,
        pickupLat: Number.isFinite(pickupLat) ? pickupLat : 0,
        pickupLng: Number.isFinite(pickupLng) ? pickupLng : 0,
        dropoffLat: Number.isFinite(dropoffLat) ? dropoffLat : 0,
        dropoffLng: Number.isFinite(dropoffLng) ? dropoffLng : 0,
        acceptedAt: b.acceptedAt,
        completedAt: b.completedAt,
      };
    });

  // Determine next suggested stop for captain navigation (Pickup pending -> Dropoff onboard -> Final destination)
  const nextPickupPassenger = ridePassengers.find((p) => !p.isPickedUp && !p.isDroppedOff);
  const nextDropoffPassenger = ridePassengers.find((p) => p.isOnboard && !p.isDroppedOff);
  const nextStop = nextPickupPassenger
    ? {
        type: 'PICKUP',
        bookingId: nextPickupPassenger.bookingId,
        passengerId: nextPickupPassenger.passengerId,
        passengerName: nextPickupPassenger.name,
        name: nextPickupPassenger.pickupLocation,
        latitude: nextPickupPassenger.pickupLat,
        longitude: nextPickupPassenger.pickupLng,
      }
    : nextDropoffPassenger
    ? {
        type: 'DROPOFF',
        bookingId: nextDropoffPassenger.bookingId,
        passengerId: nextDropoffPassenger.passengerId,
        passengerName: nextDropoffPassenger.name,
        name: nextDropoffPassenger.dropLocation,
        latitude: nextDropoffPassenger.dropoffLat,
        longitude: nextDropoffPassenger.dropoffLng,
      }
    : {
        type: 'END',
        bookingId: null,
        passengerId: null,
        passengerName: null,
        name: ride.endLocationName,
        latitude: Number(ride.endLat),
        longitude: Number(ride.endLng),
      };

  const userIsCompleted = userBooking?.status === 'COMPLETED';
  const userIsOnboard = !userIsCompleted && Boolean(userBooking?.passengerNotes && userBooking.passengerNotes.includes('[ONBOARD]'));

  const result = {
    hasActiveRide: true,
    rideId: ride.id,
    id: ride.id,
    tripId: ride.id,
    role: isCaptain ? 'driver' : 'passenger',
    isDriver: isCaptain,
    isCaptain,
    status: ride.status.toLowerCase(),
    statusLabel: ride.status === 'IN_PROGRESS' ? 'Trip in Progress' : 'Upcoming Trip',
    rawStatus: ride.status,
    isStarted: ride.status === 'IN_PROGRESS',
    isInProgress: ride.status === 'IN_PROGRESS',
    origin: ride.startLocationName,
    originName: ride.startLocationName.includes(',') ? ride.startLocationName.split(',')[0].trim() : ride.startLocationName,
    destination: ride.endLocationName,
    destName: ride.endLocationName.includes(',') ? ride.endLocationName.split(',')[0].trim() : ride.endLocationName,
    originLat: Number(ride.startLat),
    originLng: Number(ride.startLng),
    destLat: Number(ride.endLat),
    destLng: Number(ride.endLng),
    encodedPolyline: routeData.encodedPolyline,
    polyline: routeData.polyline,
    routePoints: routeData.routePoints,
    waypoints: routeData.waypoints,
    hasRoadRoute: routeData.hasRoadRoute,
    distanceKm: routeData.distanceKm,
    durationMinutes: routeData.durationMinutes,
    route: {
      encodedPolyline: routeData.encodedPolyline,
      distanceKm: routeData.distanceKm,
      durationMinutes: routeData.durationMinutes,
      waypoints: routeData.waypoints,
    },
    date: formattedDate,
    departureTime: formattedTime,
    mode: ride.vehicle?.vehicleType === 'BIKE' ? 'bikepool' : 'carpool',
    driverId: ride.driver?.userId || ride.driver?.user?.id || ride.driver?.id,
    driverName: ride.driver?.user?.displayName || 'Driver',
    driverPhone: ride.driver?.user?.phone || '',
    driverAvatar:
      ride.driver?.user?.avatarUrl ||
      'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=400&q=80',
    driverRating: Number(ride.driver?.averageRating || 4.9),
    vehicleName: ride.vehicle ? `${ride.vehicle.make} ${ride.vehicle.model}` : 'Vehicle',
    vehicleNumber: ride.vehicle?.registrationNumber || '',
    vehicleColor: ride.vehicle?.color || '',
    totalSeats: ride.totalSeats,
    availableSeats: ride.availableSeats,
    // Driver's last real GPS fix from the live trip socket. null until the
    // driver's app has sent one — the app then shows the vehicle at pickup and
    // waits for live updates instead of drawing it at a made-up position.
    currentLocation: (() => {
      const last = getLiveTripState(ride.id)?.lastLocation;
      if (!last || !Number.isFinite(last.latitude) || !Number.isFinite(last.longitude)) return null;
      return {
        latitude: last.latitude,
        longitude: last.longitude,
        heading: Number.isFinite(last.bearing) ? last.bearing : 0,
        speedKmh: Number.isFinite(last.speed) ? last.speed : 0,
        updatedAt: last.timestamp || null,
      };
    })(),
    pickupLocation: userBooking?.pickupStop?.name || liveStops[0]?.name || ride.startLocationName,
    pickupPoint: userBooking?.pickupStop?.name || liveStops[0]?.name || ride.startLocationName,
    dropLocation: userBooking?.dropoffStop?.name || liveStops[liveStops.length - 1]?.name || ride.endLocationName,
    dropoffPoint: userBooking?.dropoffStop?.name || liveStops[liveStops.length - 1]?.name || ride.endLocationName,
    pickupLat: userBooking?.pickupStop?.latitude !== undefined ? Number(userBooking.pickupStop.latitude) : Number(ride.startLat),
    pickupLng: userBooking?.pickupStop?.longitude !== undefined ? Number(userBooking.pickupStop.longitude) : Number(ride.startLng),
    dropoffLat: userBooking?.dropoffStop?.latitude !== undefined ? Number(userBooking.dropoffStop.latitude) : Number(ride.endLat),
    dropoffLng: userBooking?.dropoffStop?.longitude !== undefined ? Number(userBooking.dropoffStop.longitude) : Number(ride.endLng),
    bookingId: userBooking?.id,
    seatsBooked: userBooking?.seatsRequested || 1,
    fare: price,
    bookingStatus: userBooking?.status?.toLowerCase() || 'accepted',
    isPickedUp: userIsOnboard || userIsCompleted,
    isOnboard: userIsOnboard,
    isDroppedOff: userIsCompleted,
    otp: '4821',
    meetingPoint: userBooking?.pickupStop?.name || liveStops[0]?.name || ride.startLocationName,
    passengers: ridePassengers,
    passengerCount: ridePassengers.length,
    nextStop,
    stops: liveStops.map((s) => ({
      id: s.id,
      name: s.name,
      type: s.stopType,
      latitude: Number(s.latitude),
      longitude: Number(s.longitude),
      sequence: s.sequence,
    })),
    emergencyContacts: await getTrustedContacts(userId),
  };

  // Check if current user has already submitted feedback / rating for this ride
  let existingRating = null;
  if (userId) {
    try {
      existingRating = await prisma.rating.findFirst({
        where: {
          rideId: ride.id,
          fromUserId: userId,
        },
      });
    } catch (e) {}
  }

  const isRideCompleted = ride.status === 'COMPLETED';
  const isPassengerTripCompleted = !isCaptain && userIsCompleted;
  const isCompleted = isRideCompleted || isPassengerTripCompleted;
  const isFeedbackSubmitted = Boolean(existingRating);
  const canSubmitFeedback = isCompleted && !isFeedbackSubmitted;

  result.isRideCompleted = isRideCompleted;
  result.isCompleted = isCompleted;
  result.shouldNavigateToRating = canSubmitFeedback;
  result.isFeedbackSubmitted = isFeedbackSubmitted;
  result.hasSubmittedFeedback = isFeedbackSubmitted;
  result.hasRated = isFeedbackSubmitted;
  result.canSubmitFeedback = canSubmitFeedback;
  result.userFeedback = existingRating
    ? {
        id: existingRating.id,
        ratingId: existingRating.id,
        rating: existingRating.rating,
        comment: existingRating.comment,
        feedback: existingRating.comment,
        submittedAt: existingRating.createdAt,
      }
    : null;

  return result;
};

/**
 * 9. Submit Trip Feedback & Rating (User / Passenger after trip completion)
 */
export const submitRideFeedback = async (userId, rideId, data) => {
  const ratingValue = Math.round(Number(data.rating));
  if (isNaN(ratingValue) || ratingValue < 1 || ratingValue > 5) {
    throw new ApiError(400, 'Rating must be an integer between 1 and 5');
  }

  // 1. One-time feedback check: reject duplicate submissions for the same trip
  const existingRating = await prisma.rating.findFirst({
    where: {
      rideId,
      fromUserId: userId,
    },
  });

  if (existingRating) {
    throw new ApiError(400, 'Feedback has already been submitted for this ride');
  }

  const commentText = (data.comment || data.feedback || data.review || '').trim();
  const tags = Array.isArray(data.tags) ? data.tags : [];

  let targetToUserId = data.toUserId || null;
  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    select: {
      status: true,
      driver: { select: { userId: true } },
      bookings: { select: { passengerId: true, status: true } },
    },
  });

  if (!ride) {
    throw new ApiError(404, 'Ride not found');
  }

  // Only people who were actually on this ride can rate, and only after the trip.
  const driverUserId = ride.driver?.userId;
  const confirmedPassengers = (ride.bookings || []).filter((b) => ['ACCEPTED', 'COMPLETED'].includes(b.status));
  const myBooking = confirmedPassengers.find((b) => b.passengerId === userId);
  const isDriver = driverUserId === userId;
  if (!isDriver && !myBooking) {
    throw new ApiError(400, 'Only the driver and passengers of this ride can leave feedback.', [], '', 'NOT_RIDE_MEMBER');
  }
  const tripDone = ride.status === 'COMPLETED' || (myBooking && myBooking.status === 'COMPLETED');
  if (!tripDone) {
    throw new ApiError(400, 'Feedback can be submitted once the trip is completed.', [], '', 'TRIP_NOT_COMPLETED');
  }
  const participantIds = new Set([driverUserId, ...confirmedPassengers.map((b) => b.passengerId)].filter(Boolean));
  if (targetToUserId && (targetToUserId === userId || !participantIds.has(targetToUserId))) {
    throw new ApiError(400, 'You can only rate someone who was on this ride with you.', [], '', 'INVALID_RATING_TARGET');
  }

  // Resolve target recipient user ID to a valid user in the users table
  if (!targetToUserId) {
    if (ride.driver?.userId && ride.driver.userId !== userId) {
      // Passenger rating driver
      targetToUserId = ride.driver.userId;
    } else if (ride.bookings && ride.bookings.length > 0) {
      // Driver rating passenger
      const targetBooking = ride.bookings.find((b) => b.passengerId !== userId);
      targetToUserId = targetBooking ? targetBooking.passengerId : (ride.driver?.userId || userId);
    } else {
      targetToUserId = ride.driver?.userId || userId;
    }
  }

  if (!targetToUserId || targetToUserId === userId) {
    throw new ApiError(400, 'There is nobody on this ride to rate.', [], '', 'INVALID_RATING_TARGET');
  }

  // Store tags with comment if tags are provided
  const commentPayload = tags.length > 0
    ? JSON.stringify({ text: commentText, tags })
    : commentText;

  // Save rating in database
  const savedRating = await prisma.rating.create({
    data: {
      rideId,
      fromUserId: userId,
      toUserId: targetToUserId,
      rating: ratingValue,
      comment: commentPayload,
    },
  });

  // Update recipient's driver average rating if recipient is a driver
  try {
    const [driverProfile, agg] = await Promise.all([
      prisma.driverProfile.findUnique({ where: { userId: targetToUserId }, select: { id: true } }),
      prisma.rating.aggregate({ where: { toUserId: targetToUserId }, _avg: { rating: true } }),
    ]);

    if (driverProfile && agg._avg.rating != null) {
      await prisma.driverProfile.update({
        where: { id: driverProfile.id },
        data: { averageRating: Number(agg._avg.rating.toFixed(2)) },
      });
    }
  } catch (err) {
    // Non-fatal if rating aggregation fails
  }

  return {
    id: savedRating.id,
    ratingId: savedRating.id,
    rideId,
    fromUserId: userId,
    toUserId: targetToUserId,
    rating: ratingValue,
    comment: commentText,
    feedback: commentText,
    tags,
    submittedAt: savedRating.createdAt.toISOString(),
    status: 'submitted',
    message: 'Thank you for your feedback! Your rating helps keep SharingWala trusted and safe.',
  };
};

/**
 * 9b. Get Ride Feedback & Rating
 */
export const getRideFeedback = async (userId, rideId) => {
  let existing = null;
  try {
    existing = await prisma.rating.findFirst({
      where: {
        rideId,
        fromUserId: userId,
      },
    });
  } catch (e) {}

  if (!existing) {
    return {
      hasRated: false,
      isFeedbackSubmitted: false,
      hasSubmittedFeedback: false,
      rideId,
      rating: null,
      feedback: null,
      tags: [],
    };
  }

  let feedbackText = existing.comment || '';
  let feedbackTags = [];
  try {
    if (feedbackText.startsWith('{') && feedbackText.endsWith('}')) {
      const parsed = JSON.parse(feedbackText);
      feedbackText = parsed.text || '';
      feedbackTags = Array.isArray(parsed.tags) ? parsed.tags : [];
    }
  } catch (e) {}

  return {
    hasRated: true,
    isFeedbackSubmitted: true,
    hasSubmittedFeedback: true,
    ratingId: existing.id,
    id: existing.id,
    rideId: existing.rideId,
    rating: existing.rating,
    comment: feedbackText,
    feedback: feedbackText,
    tags: feedbackTags,
    createdAt: existing.createdAt,
    submittedAt: existing.createdAt,
  };
};

export const updateUserStatusByAdmin = async (userId, { status, isActive }) => {
  let targetStatus = status;
  if (!targetStatus && typeof isActive === 'boolean') {
    targetStatus = isActive ? 'ACTIVE' : 'SUSPENDED';
  }

  if (!targetStatus || !['ACTIVE', 'SUSPENDED', 'BLOCKED', 'DELETED'].includes(targetStatus)) {
    throw new ApiError(400, 'Invalid status. Must be ACTIVE, SUSPENDED, BLOCKED, or DELETED');
  }

  const updatedUser = await prisma.user.update({
    where: { id: userId },
    data: { status: targetStatus },
    select: {
      id: true,
      username: true,
      displayName: true,
      phone: true,
      email: true,
      status: true,
    },
  });

  // If deactivated, terminate active device sessions and notify user in real time
  if (targetStatus !== 'ACTIVE') {
    await prisma.userDevice.deleteMany({
      where: { userId },
    });

    try {
      const io = getIO();
      io.to(`user:${userId}`).emit('account:deactivated', {
        status: targetStatus,
        message: `Your account has been set to ${targetStatus} by administration.`,
      });
      io.to(`user:${userId}`).emit('session:terminated', {
        reason: 'ACCOUNT_DEACTIVATED',
        status: targetStatus,
      });
    } catch (_) {}
  }

  return updatedUser;
};

