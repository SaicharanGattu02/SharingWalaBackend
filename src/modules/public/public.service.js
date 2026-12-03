import { prisma, withDbTimeout } from '../../config/db.js';

/**
 * Public, privacy-safe platform numbers for the marketing website.
 * Only aggregate COUNTS — never names, phones, IDs or locations.
 * Cached in memory so a busy website can't load the database.
 */
const CACHE_MS = 10 * 60 * 1000;
let cache = { value: null, at: 0 };

export const getPublicStats = async () => {
  if (cache.value && Date.now() - cache.at < CACHE_MS) return cache.value;

  let stats;
  try {
    stats = await withDbTimeout(async () => {
      const [verifiedDrivers, ridesShared, seatsBooked, activeCommunities, members] = await Promise.all([
        prisma.driverProfile.count({ where: { verificationStatus: 'APPROVED' } }),
        prisma.ride.count({ where: { status: { in: ['PUBLISHED', 'FULL', 'IN_PROGRESS', 'COMPLETED'] } } }),
        prisma.booking.count({ where: { status: { in: ['ACCEPTED', 'COMPLETED'] } } }),
        prisma.community.count({ where: { isActive: true } }),
        prisma.user.count({ where: { status: 'ACTIVE' } }),
      ]);
      return { verifiedDrivers, ridesShared, seatsBooked, activeCommunities, members, available: true };
    });
  } catch {
    // Database unavailable: tell the website so it hides the numbers
    // instead of showing zeros or anything made up.
    stats = { available: false };
  }

  const value = { ...stats, updatedAt: new Date().toISOString() };
  if (value.available) cache = { value, at: Date.now() };
  return value;
};
