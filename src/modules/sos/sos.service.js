import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { prisma } from '../../config/db.js';
import { getIO } from '../../config/socket.js';
import { ApiError } from '../../utils/apiError.js';
import { env } from '../../config/env.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const INCIDENTS_FILE = path.join(__dirname, 'sos_incidents.json');

// Ensure JSON file exists
const loadIncidents = () => {
  try {
    if (!fs.existsSync(INCIDENTS_FILE)) {
      fs.writeFileSync(INCIDENTS_FILE, JSON.stringify([], null, 2), 'utf-8');
      return [];
    }
    const raw = fs.readFileSync(INCIDENTS_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch (error) {
    console.error('Error reading sos_incidents.json:', error);
    return [];
  }
};

// Keep unreadable incident storage distinct from an empty queue.
export const unresolvedCount = async () => {
  try {
    const rows = JSON.parse(await fs.promises.readFile(INCIDENTS_FILE, 'utf8'));
    return rows.filter(row => row.status !== 'RESOLVED').length;
  } catch {
    return null;
  }
};

const saveIncidents = (incidents) => {
  try {
    fs.writeFileSync(INCIDENTS_FILE, JSON.stringify(incidents, null, 2), 'utf-8');
  } catch (error) {
    console.error('Error writing to sos_incidents.json:', error);
  }
};

/**
 * Trigger an SOS Emergency alert from User App
 */
export const triggerSos = async (userId, data) => {
  const {
    rideId,
    latitude = null,
    longitude = null,
    address = '',
    emergencyType = 'SAFETY_THREAT',
    notes = '',
  } = data;

  // 1. Fetch user details & emergency contacts (with fallback if DB is temporarily unreachable)
  let user = null;
  try {
    user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        displayName: true,
        phone: true,
        email: true,
        emergencyContacts: {
          select: {
            id: true,
            name: true,
            phone: true,
            relationship: true,
            isPrimary: true,
          },
        },
      },
    });
  } catch (dbErr) {
    console.warn('Database query failed during SOS trigger, proceeding with fallback safety payload:', dbErr.message);
  }

  // If the DB is unreachable, still record the alert with what we know (the user id). No invented details.
  if (!user) {
    user = {
      id: userId,
      username: null,
      displayName: null,
      phone: null,
      email: null,
      emergencyContacts: [],
    };
  }

  const hasLocation = Number.isFinite(Number(latitude)) && Number.isFinite(Number(longitude)) && latitude !== null && longitude !== null;
  const mapsUrl = hasLocation
    ? `https://maps.google.com/?q=${Number(latitude).toFixed(6)},${Number(longitude).toFixed(6)}`
    : null;

  // 2. Fetch ride & vehicle details if associated with an active ride
  let rideInfo = null;
  if (rideId) {
    try {
      const ride = await prisma.ride.findUnique({
        where: { id: rideId },
        include: {
          driver: {
            include: {
              user: {
                select: { displayName: true, phone: true },
              },
            },
          },
          vehicle: {
            select: { plateNumber: true, make: true, model: true, color: true },
          },
        },
      });

      if (ride) {
        rideInfo = {
          rideId: ride.id,
          driverName: ride.driver?.user?.displayName || 'Unknown Driver',
          driverPhone: ride.driver?.user?.phone || 'N/A',
          vehiclePlate: ride.vehicle?.plateNumber || 'N/A',
          vehicleModel: `${ride.vehicle?.make || ''} ${ride.vehicle?.model || ''}`.trim() || 'N/A',
          vehicleColor: ride.vehicle?.color || 'N/A',
          origin: ride.departureAddress || 'Start Point',
          destination: ride.destinationAddress || 'End Point',
        };
      }
    } catch (e) {
      console.warn('Could not fetch ride context for SOS:', e.message);
    }
  }

  // 3. Build Incident Record
  const incidentId = `SOS-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const incident = {
    id: incidentId,
    userId: user.id,
    userName: user.displayName || user.username || 'SharingWala User',
    userPhone: user.phone || 'N/A',
    userEmail: user.email || 'N/A',
    rideId: rideInfo?.rideId || rideId || null,
    rideDetails: rideInfo,
    latitude: hasLocation ? Number(latitude) : null,
    longitude: hasLocation ? Number(longitude) : null,
    address: address || (hasLocation ? `${latitude}, ${longitude}` : 'Location unavailable (no GPS fix)'),
    emergencyType,
    notes,
    status: 'ACTIVE', // ACTIVE -> INVESTIGATING -> POLICE_NOTIFIED -> RESOLVED
    adminNotes: null,
    resolvedBy: null,
    resolvedAt: null,
    emergencyContacts: user.emergencyContacts || [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  // 4. Save to JSON persistence
  const incidents = loadIncidents();
  incidents.unshift(incident);
  saveIncidents(incidents);

  // 5. Broadcast ONLY to Connected Admin Dashboards via Socket.io (never broadcast PII to all users!)
  try {
    const io = getIO();
    io.to('admin').emit('admin:sos_alert', incident);
    io.to('admin').emit('admin:new_notification', {
      type: 'SOS_EMERGENCY',
      title: '🚨 CRITICAL: SOS ALERT TRIGGERED!',
      message: `${incident.userName} triggered an emergency alert near ${incident.address}`,
      incidentId: incident.id,
      timestamp: incident.createdAt,
    });
  } catch (err) {
    // Socket might not be active in some runners
  }

  // 6. Return response to app with safety instructions & emergency contacts
  return {
    incident,
    emergencyHotlines: {
      police: '112',
      ambulance: '108',
      womenHelpline: '1091',
      // Empty when no helpline is configured (SAFETY_HELPLINE); the app then hides the call option.
      sharingWalaSupport: env.support.safetyHelpline,
    },
    // The app opens SMS to these contacts itself; the server does not message them.
    trustedContactsNotified: user.emergencyContacts,
    trackingUrl: mapsUrl,
    safetyMessage: 'Your alert has reached the SharingWala safety team. If you are in immediate danger, call 112. Stay in a populated place if you can.',
  };
};

/**
 * Get all SOS Incidents with stats for Admin Portal
 */
export const getSosIncidents = async (query = {}) => {
  const { status, search, page = 1, limit = 50 } = query;
  let list = loadIncidents();

  // Summary counts
  const total = list.length;
  const activeCount = list.filter((i) => i.status === 'ACTIVE').length;
  const investigatingCount = list.filter((i) => i.status === 'INVESTIGATING').length;
  const policeNotifiedCount = list.filter((i) => i.status === 'POLICE_NOTIFIED').length;
  const resolvedCount = list.filter((i) => i.status === 'RESOLVED').length;

  // Filter by status
  if (status && status !== 'ALL') {
    list = list.filter((i) => i.status.toUpperCase() === status.toUpperCase());
  }

  // Search filter
  if (search) {
    const term = search.toLowerCase();
    list = list.filter(
      (i) =>
        i.id.toLowerCase().includes(term) ||
        i.userName?.toLowerCase().includes(term) ||
        i.userPhone?.toLowerCase().includes(term) ||
        i.address?.toLowerCase().includes(term) ||
        i.rideDetails?.vehiclePlate?.toLowerCase().includes(term)
    );
  }

  const p = Math.max(1, parseInt(page, 10));
  const l = Math.max(1, parseInt(limit, 10));
  const paginated = list.slice((p - 1) * l, p * l);

  return {
    stats: {
      total,
      activeCount,
      investigatingCount,
      policeNotifiedCount,
      resolvedCount,
    },
    incidents: paginated,
    pagination: {
      totalItems: list.length,
      currentPage: p,
      totalPages: Math.ceil(list.length / l),
      pageSize: l,
    },
  };
};

/**
 * Get single incident details
 */
export const getSosIncidentById = async (id) => {
  const list = loadIncidents();
  const found = list.find((i) => i.id === id);
  if (!found) {
    throw new ApiError(404, 'SOS Incident not found');
  }
  return found;
};

/**
 * Update SOS Incident Status by Admin
 */
export const updateSosIncidentStatus = async (adminId, id, { status, adminNotes }) => {
  const list = loadIncidents();
  const index = list.findIndex((i) => i.id === id);
  if (index === -1) {
    throw new ApiError(404, 'SOS Incident not found');
  }

  const current = list[index];
  current.status = status;
  current.adminNotes = adminNotes || current.adminNotes;
  current.updatedAt = new Date().toISOString();
  if (status === 'RESOLVED') {
    current.resolvedBy = adminId || 'Admin';
    current.resolvedAt = new Date().toISOString();
  }

  list[index] = current;
  saveIncidents(list);

  // Broadcast update to Admin Portal & the incident's user only
  try {
    const io = getIO();
    io.to('admin').emit('admin:sos_updated', current);
    if (current.userId) {
      io.to(`user:${current.userId}`).emit(`sos:update:${current.id}`, current);
    }
  } catch (err) {
    // Ignore socket error
  }

  return current;
};
