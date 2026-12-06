import { prisma } from '../../config/db.js';
import { ApiError } from '../../utils/apiError.js';
import { getIO } from '../../config/socket.js';
import { createNotification } from '../notification/notification.service.js';

const toCoord = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const toCell = (lat, lng) => {
  const la = toCoord(lat);
  const ln = toCoord(lng);
  return `${la.toFixed(2)}_${ln.toFixed(2)}`;
};

const toGearString = (gear) => {
  if (Array.isArray(gear)) return JSON.stringify(gear);
  if (typeof gear === 'string' && gear.trim()) return gear.trim();
  return JSON.stringify(['Helmet', 'Riding Gloves', 'Riding Jacket']);
};

const parseGearList = (raw) => {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(String);
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch (_) {}
  return String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
};

const parseDateOrDefault = (raw, fallback) => {
  if (!raw) return fallback;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? fallback : d;
};

const sanitizeCoverUrl = (raw) => {
  const s = String(raw || '').trim();
  if (!s) return DEFAULT_BIKE_COVER;
  try {
    const u = new URL(s);
    if (u.hostname.includes('wikimedia.org') || u.hostname.includes('wikipedia.org')) {
      u.search = '';
    }
    const clean = u.toString();
    return clean.length <= 190 ? clean : DEFAULT_BIKE_COVER;
  } catch (_) {
    return s.length <= 190 ? s : DEFAULT_BIKE_COVER;
  }
};

const DEFAULT_BIKE_COVER =
  'https://images.unsplash.com/photo-1558981806-ec527fa84c39?auto=format&fit=crop&w=900&q=80';
const DEFAULT_AVATAR =
  'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=400&q=80';

const tripInclude = {
  organizer: {
    select: {
      id: true,
      displayName: true,
      avatarUrl: true,
      phoneVerifiedAt: true,
      driverProfile: {
        select: {
          verificationStatus: true,
          averageRating: true,
        },
      },
    },
  },
  requirements: true,
  preferences: true,
  stops: {
    orderBy: { sequence: 'asc' },
  },
  members: {
    include: {
      user: {
        select: {
          id: true,
          displayName: true,
          avatarUrl: true,
        },
      },
    },
    orderBy: { requestedAt: 'desc' },
  },
  conversation: {
    select: { id: true },
  },
};

const mapMemberStatusToRequestStatus = (status) => {
  switch (status) {
    case 'REQUESTED':
    case 'INTERESTED':
      return 'pending';
    case 'ACCEPTED':
    case 'COMPLETED':
      return 'accepted';
    case 'REJECTED':
      return 'rejected';
    default:
      return 'none';
  }
};

const serializeBikerTrip = (trip, currentUserId = null) => {
  const isHost = Boolean(currentUserId && trip.organizerId === currentUserId);
  const myMember = currentUserId
    ? (trip.members || []).find((m) => m.userId === currentUserId)
    : null;

  const requestStatus = isHost
    ? 'accepted'
    : mapMemberStatusToRequestStatus(myMember?.status);

  const pendingMembers = (trip.members || []).filter((m) => m.status === 'REQUESTED');
  const acceptedMembers = (trip.members || []).filter((m) => m.status === 'ACCEPTED');

  const now = new Date();
  const isExpired =
    trip.status === 'CANCELLED' ||
    trip.status === 'COMPLETED' ||
    (trip.endDate && new Date(trip.endDate).getTime() + 24 * 3600 * 1000 < now.getTime());

  const reqs = trip.requirements;
  const prefs = trip.preferences;

  return {
    id: trip.id,
    uuid: trip.uuid,
    organizerId: trip.organizerId,
    organizerName: trip.organizer?.displayName || 'Biker',
    organizerAvatar: trip.organizer?.avatarUrl || DEFAULT_AVATAR,
    organizerRating: Number(trip.organizer?.driverProfile?.averageRating || 4.8),
    isVerified:
      trip.organizer?.driverProfile?.verificationStatus === 'APPROVED' ||
      Boolean(trip.organizer?.phoneVerifiedAt),
    title: trip.title,
    description: trip.description,
    coverImageUrl: trip.coverImageUrl || DEFAULT_BIKE_COVER,
    status: trip.status,
    startDate: trip.startDate?.toISOString() || '',
    endDate: trip.endDate?.toISOString() || '',
    startTime: trip.startTime || '06:00 AM',
    startLocationName: trip.startLocationName,
    startLat: Number(trip.startLat || 0),
    startLng: Number(trip.startLng || 0),
    endLocationName: trip.endLocationName,
    endLat: Number(trip.endLat || 0),
    endLng: Number(trip.endLng || 0),
    minRiders: trip.minRiders,
    maxRiders: trip.maxRiders,
    currentRiders: trip.currentRiders,
    spotsLeft: Math.max(0, trip.maxRiders - trip.currentRiders),
    distanceKm: Number(trip.distanceKm || 0),
    durationDays: trip.durationDays || 1,
    isHost,
    isCurrentUserHost: isHost,
    requestStatus,
    pendingRequestsCount: isHost ? pendingMembers.length : 0,
    isExpired,
    conversationId: trip.conversation?.id || null,
    requirements: reqs
      ? {
          minEngineCc: reqs.minEngineCc,
          maxEngineCc: reqs.maxEngineCc,
          allowedBikeTypes: parseGearList(reqs.allowedBikeTypes),
          helmetMandatory: reqs.helmetMandatory,
          licenseMandatory: reqs.licenseMandatory,
          rcMandatory: reqs.rcMandatory,
          insuranceMandatory: reqs.insuranceMandatory,
          requiredGear: parseGearList(reqs.requiredGear),
          customRules: reqs.customRules || '',
        }
      : null,
    preferences: prefs
      ? {
          ridingPace: prefs.ridingPace,
          ridingExperience: prefs.ridingExperience,
          ridingSchedule: prefs.ridingSchedule,
          nightRidingAllowed: prefs.nightRidingAllowed,
          tripStyle: prefs.tripStyle,
          stopFrequency: prefs.stopFrequency,
          maxRidingHoursPerDay: prefs.maxRidingHoursPerDay,
          additionalNotes: prefs.additionalNotes || '',
        }
      : null,
    stops: (trip.stops || []).map((s) => ({
      id: s.id,
      name: s.name,
      latitude: Number(s.latitude),
      longitude: Number(s.longitude),
      sequence: s.sequence,
      dayNumber: s.dayNumber,
      isNightHalt: s.isNightHalt,
      description: s.description || '',
    })),
    acceptedMembers: acceptedMembers.map((m) => ({
      id: m.id,
      userId: m.userId,
      name: m.user?.displayName || 'Rider',
      avatar: m.user?.avatarUrl || DEFAULT_AVATAR,
      role: m.role,
      bikeModel: m.bikeModel || '',
      bikeCc: m.bikeCc,
    })),
    createdAt: trip.createdAt?.toISOString() || '',
  };
};

export const getBikerTrips = async (query = {}, currentUserId = null) => {
  const { filter = 'all', search = '', style, pace, minCc } = query;
  const f = String(filter || 'all').toLowerCase();
  const q = String(search || '').trim();

  const where = {
    status: { notIn: ['CANCELLED', 'DRAFT'] },
  };

  if (f === 'my' && currentUserId) {
    where.OR = [
      { organizerId: currentUserId },
      { members: { some: { userId: currentUserId, status: { in: ['REQUESTED', 'ACCEPTED'] } } } },
    ];
  } else if (f === 'joined' && currentUserId) {
    where.members = { some: { userId: currentUserId, status: { in: ['REQUESTED', 'ACCEPTED'] } } };
  }

  if (style) {
    where.preferences = { ...(where.preferences || {}), tripStyle: String(style).toUpperCase() };
  } else if (['adventure', 'relaxed', 'photography', 'food', 'nature', 'spiritual', 'camping'].includes(f)) {
    where.preferences = { ...(where.preferences || {}), tripStyle: f.toUpperCase() };
  }

  if (pace) {
    where.preferences = { ...(where.preferences || {}), ridingPace: String(pace).toUpperCase() };
  }

  if (minCc) {
    const cc = Number(minCc);
    if (Number.isFinite(cc)) {
      where.requirements = { minEngineCc: { gte: cc } };
    }
  } else if (f === '300cc') {
    where.requirements = { minEngineCc: { gte: 300 } };
  }

  if (q) {
    where.AND = [
      {
        OR: [
          { title: { contains: q } },
          { startLocationName: { contains: q } },
          { endLocationName: { contains: q } },
          { description: { contains: q } },
          { organizer: { displayName: { contains: q } } },
        ],
      },
    ];
  }

  const trips = await prisma.bikerTrip.findMany({
    where,
    include: tripInclude,
    orderBy: [{ startDate: 'asc' }, { createdAt: 'desc' }],
    take: 80,
  });

  return trips.map((t) => serializeBikerTrip(t, currentUserId));
};

export const getBikerTripById = async (tripId, currentUserId = null) => {
  const trip = await prisma.bikerTrip.findUnique({
    where: { id: tripId },
    include: tripInclude,
  });
  if (!trip) throw new ApiError(404, 'Bike trip not found');
  return serializeBikerTrip(trip, currentUserId);
};

const ensureApprovedRiderKyc = async (userId) => {
  const profile = await prisma.driverProfile.findUnique({
    where: { userId },
    select: { verificationStatus: true, licenseNumber: true },
  });
  const hasRealLicense =
    Boolean(profile?.licenseNumber) &&
    !String(profile.licenseNumber).startsWith('DL_');
  if (!profile || profile.verificationStatus !== 'APPROVED' || !hasRealLicense) {
    if (profile?.verificationStatus === 'PENDING') {
      throw new ApiError(
        403,
        'Your Driving License KYC is under review. You can join or host bike trips once approved.'
      );
    }
    if (profile?.verificationStatus === 'REJECTED') {
      throw new ApiError(
        403,
        'Your Driving License KYC was rejected. Please re-submit your Driving License & selfie before riding in Bikers Club.'
      );
    }
    throw new ApiError(
      403,
      'Driving License KYC is required because riders drive their own vehicle in Bikers Club. Please complete Rider KYC first.'
    );
  }
};

export const createBikerTrip = async (userId, data) => {
  await ensureApprovedRiderKyc(userId);
  const startDate = parseDateOrDefault(data.startDate, new Date(Date.now() + 2 * 24 * 3600 * 1000));
  const endDate = parseDateOrDefault(data.endDate, startDate);
  const diffDays = Math.max(
    1,
    data.durationDays || Math.ceil((endDate.getTime() - startDate.getTime()) / (24 * 3600 * 1000)) + 1
  );

  const startLat = toCoord(data.startLat);
  const startLng = toCoord(data.startLng);
  const endLat = toCoord(data.endLat);
  const endLng = toCoord(data.endLng);

  const maxRiders = Math.max(2, Number(data.maxRiders || 10));
  const minRiders = Math.min(maxRiders, Math.max(2, Number(data.minRiders || 2)));

  const created = await prisma.$transaction(async (tx) => {
    const trip = await tx.bikerTrip.create({
      data: {
        organizerId: userId,
        title: data.title.trim(),
        description: (data.description || '').trim(),
        coverImageUrl: sanitizeCoverUrl(data.coverImageUrl),
        status: 'PUBLISHED',
        startDate,
        endDate,
        startTime: data.startTime || '06:00 AM',
        startLocationName: data.startLocationName.trim(),
        startLat,
        startLng,
        startCell: toCell(startLat, startLng),
        endLocationName: data.endLocationName.trim(),
        endLat,
        endLng,
        endCell: toCell(endLat, endLng),
        minRiders,
        maxRiders,
        currentRiders: 1,
        distanceKm: Number(data.distanceKm || 0),
        durationDays: diffDays,
        requirements: {
          create: {
            minEngineCc: Number(data.minEngineCc || 150),
            maxEngineCc: data.maxEngineCc ? Number(data.maxEngineCc) : null,
            allowedBikeTypes: data.allowedBikeTypes
              ? Array.isArray(data.allowedBikeTypes)
                ? JSON.stringify(data.allowedBikeTypes)
                : String(data.allowedBikeTypes)
              : null,
            helmetMandatory: data.helmetMandatory ?? true,
            licenseMandatory: data.licenseMandatory ?? true,
            rcMandatory: data.rcMandatory ?? true,
            insuranceMandatory: data.insuranceMandatory ?? true,
            requiredGear: toGearString(data.requiredGear),
            customRules: data.customRules || null,
          },
        },
        preferences: {
          create: {
            ridingPace: data.ridingPace || 'MODERATE',
            ridingExperience: data.ridingExperience || 'INTERMEDIATE',
            ridingSchedule: data.ridingSchedule || 'EARLY_MORNING',
            nightRidingAllowed: Boolean(data.nightRidingAllowed),
            tripStyle: data.tripStyle || 'ADVENTURE',
            stopFrequency: data.stopFrequency || 'NORMAL',
            maxRidingHoursPerDay: Number(data.maxRidingHoursPerDay || 6),
            additionalNotes: data.additionalNotes || null,
          },
        },
        stops:
          Array.isArray(data.stops) && data.stops.length > 0
            ? {
                create: data.stops.map((s, idx) => ({
                  name: s.name,
                  latitude: toCoord(s.latitude),
                  longitude: toCoord(s.longitude),
                  sequence: idx + 1,
                  cell: toCell(s.latitude, s.longitude),
                  dayNumber: Number(s.dayNumber || 1),
                  isNightHalt: Boolean(s.isNightHalt),
                  description: s.description || null,
                })),
              }
            : undefined,
        members: {
          create: {
            userId,
            role: 'ORGANIZER',
            status: 'ACCEPTED',
            respondedAt: new Date(),
          },
        },
      },
      include: tripInclude,
    });

    const conv = await tx.conversation.create({
      data: {
        type: 'TRIP_GROUP',
        title: trip.title,
        bikerTripId: trip.id,
        participants: {
          create: {
            userId,
          },
        },
      },
      select: { id: true },
    });

    return { ...trip, conversation: conv };
  });

  return serializeBikerTrip(created, userId);
};

export const updateBikerTrip = async (userId, tripId, data) => {
  const existing = await prisma.bikerTrip.findUnique({ where: { id: tripId } });
  if (!existing) throw new ApiError(404, 'Bike trip not found');
  if (existing.organizerId !== userId) {
    throw new ApiError(403, 'Only the trip organizer can update this bike trip');
  }

  const updated = await prisma.bikerTrip.update({
    where: { id: tripId },
    data: {
      title: data.title !== undefined ? data.title.trim() : undefined,
      description: data.description !== undefined ? data.description.trim() : undefined,
      coverImageUrl: data.coverImageUrl !== undefined ? data.coverImageUrl : undefined,
      startTime: data.startTime !== undefined ? data.startTime : undefined,
      maxRiders: data.maxRiders !== undefined ? Number(data.maxRiders) : undefined,
      minRiders: data.minRiders !== undefined ? Number(data.minRiders) : undefined,
    },
    include: tripInclude,
  });

  return serializeBikerTrip(updated, userId);
};

export const deleteBikerTrip = async (userId, tripId) => {
  const existing = await prisma.bikerTrip.findUnique({ where: { id: tripId } });
  if (!existing) throw new ApiError(404, 'Bike trip not found');
  if (existing.organizerId !== userId) {
    throw new ApiError(403, 'Only the trip organizer can delete this bike trip');
  }

  await prisma.bikerTrip.delete({ where: { id: tripId } });
  return { deleted: true, id: tripId };
};

export const joinBikerTrip = async (userId, tripId, body = {}) => {
  const trip = await prisma.bikerTrip.findUnique({
    where: { id: tripId },
    include: {
      organizer: { select: { id: true, displayName: true } },
    },
  });
  if (!trip) throw new ApiError(404, 'Bike trip not found');
  if (trip.status === 'CANCELLED' || trip.status === 'COMPLETED') {
    throw new ApiError(400, 'This bike trip is no longer accepting riders');
  }

  if (trip.organizerId === userId) {
    return {
      success: true,
      message: 'You are the organizer of this bike trip',
      isHost: true,
      status: 'accepted',
      tripId: trip.id,
    };
  }

  if (trip.currentRiders >= trip.maxRiders) {
    throw new ApiError(400, 'This bike trip has reached maximum rider capacity');
  }

  const existingMember = await prisma.tripMember.findUnique({
    where: { tripId_userId: { tripId, userId } },
  });

  if (existingMember) {
    if (existingMember.status === 'REQUESTED') {
      return {
        success: true,
        message: 'Your join request is already pending with the organizer',
        status: 'pending',
        requestId: existingMember.id,
        tripId: trip.id,
      };
    }
    if (existingMember.status === 'ACCEPTED') {
      return {
        success: true,
        message: 'You are already confirmed on this bike trip',
        status: 'accepted',
        requestId: existingMember.id,
        tripId: trip.id,
      };
    }
    if (existingMember.status === 'REJECTED') {
      throw new ApiError(400, 'The organizer declined your request for this bike trip.');
    }
  }

  await ensureApprovedRiderKyc(userId);

  const note = String(body.note || body.userNotes || body.notes || '').trim().slice(0, 300) ||
    'Excited to ride along! Ready with gear & docs.';
  const bikeModel = body.bikeModel ? String(body.bikeModel).trim().slice(0, 120) : null;
  const bikeCc = body.bikeCc ? Number(body.bikeCc) : null;
  const emergencyContactPhone = body.emergencyContactPhone
    ? String(body.emergencyContactPhone).trim().slice(0, 25)
    : null;

  const member = existingMember
    ? await prisma.tripMember.update({
        where: { id: existingMember.id },
        data: {
          status: 'REQUESTED',
          bikeModel,
          bikeCc,
          emergencyContactPhone,
          userNotes: note,
          requestedAt: new Date(),
          respondedAt: null,
        },
      })
    : await prisma.tripMember.create({
        data: {
          tripId,
          userId,
          role: 'MEMBER',
          status: 'REQUESTED',
          bikeModel,
          bikeCc,
          emergencyContactPhone,
          userNotes: note,
        },
      });

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, displayName: true, avatarUrl: true },
  });

  createNotification({
    userId: trip.organizerId,
    type: 'TRIP_JOIN_REQUEST',
    title: 'New Bike Trip Request 🏍️',
    message: `${user?.displayName || 'A biker'} requested to join "${trip.title}"${bikeModel ? ` (${bikeModel})` : ''}`,
    data: {
      tripId: trip.id,
      bikerTripId: trip.id,
      requestId: member.id,
      userId,
      route: '/bikers',
    },
    sendPush: true,
  }).catch((e) => console.warn('Failed to dispatch biker join notification:', e.message));

  try {
    const io = getIO();
    io?.to(`user:${trip.organizerId}`).emit('biker_trip:requested', {
      tripId: trip.id,
      requestId: member.id,
      userId,
      riderName: user?.displayName || 'Rider',
      bikeModel,
      bikeCc,
    });
  } catch (_) {}

  return {
    success: true,
    message: `Request sent to ${trip.organizer?.displayName || 'the organizer'}. You'll be notified once accepted.`,
    status: 'pending',
    requestId: member.id,
    tripId: trip.id,
  };
};

export const cancelBikerTripRequest = async (userId, tripId) => {
  const member = await prisma.tripMember.findUnique({
    where: { tripId_userId: { tripId, userId } },
  });
  if (!member || member.status !== 'REQUESTED') {
    throw new ApiError(404, 'No pending request to withdraw');
  }

  await prisma.tripMember.update({
    where: { id: member.id },
    data: { status: 'CANCELLED', respondedAt: new Date() },
  });

  return {
    success: true,
    message: 'Request withdrawn',
    status: 'none',
    tripId,
  };
};

export const getBikerTripRequests = async (hostUserId, tripId) => {
  const trip = await prisma.bikerTrip.findUnique({
    where: { id: tripId },
    include: {
      members: {
        where: { role: { not: 'ORGANIZER' } },
        include: {
          user: {
            select: { id: true, displayName: true, avatarUrl: true },
          },
        },
        orderBy: { requestedAt: 'desc' },
      },
    },
  });

  if (!trip) throw new ApiError(404, 'Bike trip not found');
  if (trip.organizerId !== hostUserId) {
    throw new ApiError(403, 'Only the trip organizer can review join requests');
  }

  const toItem = (m) => ({
    id: m.id,
    userId: m.userId,
    name: m.user?.displayName || 'Rider',
    avatar: m.user?.avatarUrl || DEFAULT_AVATAR,
    note: [
      m.bikeModel ? `Bike: ${m.bikeModel}${m.bikeCc ? ` (${m.bikeCc}cc)` : ''}` : null,
      m.userNotes || null,
    ]
      .filter(Boolean)
      .join(' · '),
    bikeModel: m.bikeModel || '',
    bikeCc: m.bikeCc,
    seats: 1,
    status: mapMemberStatusToRequestStatus(m.status),
    requestedAt: m.requestedAt?.toISOString() || '',
  });

  const pending = trip.members.filter((m) => m.status === 'REQUESTED').map(toItem);
  const accepted = trip.members.filter((m) => m.status === 'ACCEPTED').map(toItem);
  const rejected = trip.members.filter((m) => m.status === 'REJECTED').map(toItem);

  return {
    items: [...pending, ...accepted, ...rejected],
    pending,
    accepted,
    rejected,
  };
};

export const respondToBikerTripRequest = async (
  hostUserId,
  tripId,
  requestId,
  action,
  organizerNotes = null
) => {
  const trip = await prisma.bikerTrip.findUnique({
    where: { id: tripId },
    include: {
      organizer: { select: { id: true, displayName: true } },
      conversation: { select: { id: true } },
    },
  });
  if (!trip) throw new ApiError(404, 'Bike trip not found');
  if (trip.organizerId !== hostUserId) {
    throw new ApiError(403, 'Only the trip organizer can respond to requests');
  }

  const member = await prisma.tripMember.findFirst({
    where: {
      tripId,
      OR: [{ id: requestId }, { userId: requestId }],
    },
    include: {
      user: { select: { id: true, displayName: true } },
    },
  });
  if (!member || member.status !== 'REQUESTED') {
    throw new ApiError(404, 'Pending join request not found');
  }

  const act = String(action || '').toUpperCase();
  const isAccept = ['ACCEPT', 'ACCEPTED', 'APPROVE'].includes(act);
  const isReject = ['REJECT', 'REJECTED', 'DECLINE'].includes(act);
  if (!isAccept && !isReject) {
    throw new ApiError(400, 'Invalid action. Must be ACCEPT or REJECT');
  }

  if (isAccept) {
    if (trip.currentRiders >= trip.maxRiders) {
      throw new ApiError(400, 'Cannot accept: This bike trip is already full');
    }

    const nextCount = trip.currentRiders + 1;
    await prisma.$transaction(async (tx) => {
      await tx.tripMember.update({
        where: { id: member.id },
        data: {
          status: 'ACCEPTED',
          organizerNotes: organizerNotes || null,
          respondedAt: new Date(),
        },
      });
      await tx.bikerTrip.update({
        where: { id: trip.id },
        data: {
          currentRiders: nextCount,
          status: nextCount >= trip.maxRiders ? 'FULL' : trip.status,
        },
      });
      if (trip.conversation?.id) {
        await tx.conversationParticipant.upsert({
          where: {
            conversationId_userId: {
              conversationId: trip.conversation.id,
              userId: member.userId,
            },
          },
          create: {
            conversationId: trip.conversation.id,
            userId: member.userId,
          },
          update: { isHidden: false },
        });
      }
    });

    createNotification({
      userId: member.userId,
      type: 'TRIP_JOIN_ACCEPTED',
      title: 'Bike Trip Request Accepted! 🏍️',
      message: `${trip.organizer?.displayName || 'Organizer'} accepted you for "${trip.title}". Gear up!`,
      data: {
        tripId: trip.id,
        bikerTripId: trip.id,
        conversationId: trip.conversation?.id || '',
        route: '/bikers',
      },
      sendPush: true,
    }).catch(() => {});

    try {
      getIO()?.to(`user:${member.userId}`).emit('biker_trip:accepted', {
        tripId: trip.id,
        status: 'ACCEPTED',
      });
    } catch (_) {}

    return {
      success: true,
      message: `${member.user?.displayName || 'Rider'} accepted onto the ride!`,
      status: 'accepted',
    };
  }

  await prisma.tripMember.update({
    where: { id: member.id },
    data: {
      status: 'REJECTED',
      organizerNotes: organizerNotes || null,
      respondedAt: new Date(),
    },
  });

  createNotification({
    userId: member.userId,
    type: 'TRIP_JOIN_REJECTED',
    title: 'Bike trip request declined',
    message: `${trip.organizer?.displayName || 'The organizer'} couldn't add you to "${trip.title}" this time.`,
    data: {
      tripId: trip.id,
      bikerTripId: trip.id,
      route: '/bikers',
    },
    sendPush: true,
  }).catch(() => {});

  try {
    getIO()?.to(`user:${member.userId}`).emit('biker_trip:rejected', {
      tripId: trip.id,
      status: 'REJECTED',
    });
  } catch (_) {}

  return {
    success: true,
    message: `${member.user?.displayName || 'Rider'}'s request was declined.`,
    status: 'rejected',
  };
};
