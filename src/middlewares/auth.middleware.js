import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { prisma, withDbTimeout } from '../config/db.js';
import { ApiError } from '../utils/apiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

export const authenticate = asyncHandler(async (req, res, next) => {
  let token;
  const authHeader = req.headers.authorization;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1];
  }

  if (!token) {
    throw new ApiError(401, 'Authentication required: No token provided');
  }

  // Routers mounted twice on the same path (e.g. /user + /user/notifications)
  // used to authenticate the same request twice; reuse the first result.
  if (req.user && req.authToken === token) {
    return next();
  }

  const decoded = jwt.verify(token, env.jwt.secret);

  // Admin tokens and 2FA temp tokens carry no userId: they are not user sessions.
  if (!decoded || typeof decoded.userId !== 'string' || decoded.action) {
    throw new ApiError(401, 'Invalid token', [], '', 'INVALID_TOKEN');
  }

  // User row and device session are independent lookups: run them together.
  const reqDeviceId = req.headers['x-device-id'] || req.headers['device-id'];
  const cleanDeviceId = typeof reqDeviceId === 'string' ? reqDeviceId.trim() : '';
  const devicePromise = cleanDeviceId
    ? withDbTimeout(async () =>
        // Active hardware device session (exclude FCM push tokens!)
        prisma.userDevice.findFirst({
          where: { userId: decoded.userId, appVersion: 'DEVICE_SESSION' },
          orderBy: { lastActiveAt: 'desc' },
          select: { deviceToken: true },
        })
      )
    : Promise.resolve(null);

  const [user, activeDevice] = await Promise.all([withDbTimeout(
    async () => {
      return await prisma.user.findUnique({
        where: { id: decoded.userId },
        select: {
          id: true,
          uuid: true,
          username: true,
          displayName: true,
          phone: true,
          email: true,
          gender: true,
          status: true,
          driverProfile: {
            select: {
              id: true,
              verificationStatus: true,
              averageRating: true,
            },
          },
        },
      });
    }
  ), devicePromise]);

  if (!user) {
    throw new ApiError(401, 'Invalid token: User no longer exists');
  }

  if (user.status !== 'ACTIVE') {
    throw new ApiError(
      403,
      `Account access restricted: Status is ${user.status}`,
      [],
      '',
      'ACCOUNT_INACTIVE'
    );
  }

  // Single Device Login Restriction Check
  if (cleanDeviceId) {
    // Only reject if an actual hardware device session exists and is different from current device
    if (
      activeDevice &&
      activeDevice.deviceToken &&
      activeDevice.deviceToken !== cleanDeviceId &&
      activeDevice.deviceToken.length < 80 &&
      !activeDevice.deviceToken.includes(':')
    ) {
      throw new ApiError(
        401,
        'Session expired: You have logged in on another device',
        [],
        '',
        'DEVICE_MISMATCH'
      );
    }
  }

  const isDriverApproved = user.driverProfile?.verificationStatus === 'APPROVED';
  user.role = isDriverApproved ? 'RIDER' : 'USER';
  user.roles = user.driverProfile ? ['USER', 'RIDER'] : ['USER'];

  req.user = user;
  req.authToken = token;
  next();
});

export const requireVerifiedDriver = (req, res, next) => {
  if (!req.user?.driverProfile || req.user.driverProfile.verificationStatus !== 'APPROVED') {
    throw new ApiError(403, 'Access denied: An approved driver profile is required to perform this action');
  }
  next();
};

export const optionalAuthenticate = asyncHandler(async (req, res, next) => {
  let token;
  const authHeader = req.headers.authorization;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1];
  }

  if (!token) {
    return next();
  }

  try {
    const decoded = jwt.verify(token, env.jwt.secret);
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: {
        id: true,
        displayName: true,
        phone: true,
        gender: true,
        status: true,
        driverProfile: {
          select: { id: true, verificationStatus: true },
        },
      },
    });
    if (user && user.status === 'ACTIVE') {
      const isDriverApproved = user.driverProfile?.verificationStatus === 'APPROVED';
      user.role = isDriverApproved ? 'RIDER' : 'USER';
      user.roles = user.driverProfile ? ['USER', 'RIDER'] : ['USER'];
      req.user = user;
    }
  } catch {}
  next();
});

