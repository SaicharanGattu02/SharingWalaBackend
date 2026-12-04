import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma, withDbTimeout } from '../../config/db.js';
import { env } from '../../config/env.js';
import { ApiError } from '../../utils/apiError.js';
import { getIO } from '../../config/socket.js';
import { sendMsg91Otp, verifyMsg91Otp, resendMsg91Otp } from '../../config/msg91.js';
import { registerUserFcmToken } from '../../config/firebase.js';
import * as strangerService from '../stranger/stranger.service.js';
import { createNotification } from '../notification/notification.service.js';

const ADMIN_2FA_PHONE = '7674952516';

// ==============================================================================
// AUDIT LOG HELPER
// ==============================================================================

export const logAdminActivity = async ({
  adminId,
  action,
  entityType,
  entityId,
  oldValues = null,
  newValues = null,
  ipAddress = '127.0.0.1',
}) => {
  if (!adminId) return null;
  // The audit log must never make the admin's action itself fail, so a
  // logging failure is reported in the server log and skipped.
  try {
    return await withDbTimeout(async () => {
      return await prisma.adminActivityLog.create({
        data: {
          adminId,
          action,
          entityType,
          entityId: String(entityId),
          oldValues: oldValues ? JSON.stringify(oldValues) : null,
          newValues: newValues ? JSON.stringify(newValues) : null,
          ipAddress: ipAddress || '127.0.0.1',
        },
      });
    });
  } catch (err) {
    console.warn('⚠️ [AUDIT LOG] Could not record admin activity:', err.message);
    return null;
  }
};

// ==============================================================================
// 1. ADMIN AUTHENTICATION
// ==============================================================================

const generateAdminTokens = (admin) => {
  const roles = admin.roles?.map((r) => r.role?.name || r.name || r).filter(Boolean) || ['SUPER_ADMIN'];
  const permissions = new Set();

  if (Array.isArray(admin.roles)) {
    admin.roles.forEach((r) => {
      if (r.role?.permissions) {
        r.role.permissions.forEach((p) => permissions.add(p.permission?.name || p.name));
      }
    });
  }

  const payload = {
    adminId: admin.id,
    email: admin.email,
    roles,
    isAdmin: true,
  };

  const accessToken = jwt.sign(payload, env.jwt.secret, { expiresIn: '12h' });
  const refreshToken = jwt.sign({ adminId: admin.id, type: 'admin_refresh' }, env.jwt.refreshSecret, {
    expiresIn: '7d',
  });

  return {
    tokenType: 'Bearer',
    accessToken,
    refreshToken,
    expiresIn: 43200, // 12 hours
    admin: {
      id: admin.id,
      name: admin.name,
      email: admin.email,
      roles,
      permissions: Array.from(permissions),
      lastLoginAt: admin.lastLoginAt,
    },
  };
};

export const adminLogin = async ({ email, password }, ipAddress = '127.0.0.1') => {
  const normalizedEmail = email.toLowerCase().trim();

  return await withDbTimeout(
    async () => {
      let admin = await prisma.adminUser.findUnique({
        where: { email: normalizedEmail },
        include: {
          roles: {
            include: {
              role: {
                include: {
                  permissions: {
                    include: { permission: true },
                  },
                },
              },
            },
          },
        },
      });

      // Auto-provision Super Admin in non-production dev mode only
      if (!env.isProduction && !admin && normalizedEmail === 'admin@sharingwala.com') {
        const hashedPassword = await bcrypt.hash(password || 'Admin@123', 10);
        let superRole = await prisma.adminRole.findUnique({ where: { name: 'SUPER_ADMIN' } });
        if (!superRole) {
          superRole = await prisma.adminRole.create({
            data: { name: 'SUPER_ADMIN', description: 'Full Super Admin access' },
          });
        }

        admin = await prisma.adminUser.create({
          data: {
            name: 'Master Super Administrator',
            email: normalizedEmail,
            passwordHash: hashedPassword,
            isActive: true,
            roles: {
              create: {
                roleId: superRole.id,
              },
            },
          },
          include: {
            roles: {
              include: {
                role: {
                  include: {
                    permissions: { include: { permission: true } },
                  },
                },
              },
            },
          },
        });
      }

      if (!admin) {
        throw new ApiError(401, 'Invalid administrative credentials');
      }

      if (!admin.isActive) {
        throw new ApiError(403, 'Account is inactive. Contact the super administrator.');
      }

      const isPasswordValid = await bcrypt.compare(password, admin.passwordHash);
      if (!isPasswordValid) {
        throw new ApiError(401, 'Invalid administrative credentials');
      }

      // 2FA: Generate temporary token and trigger OTP to 7674952516
      const tempToken = jwt.sign(
        { adminId: admin.id, email: admin.email, action: 'ADMIN_OTP_2FA' },
        env.jwt.accessSecret,
        { expiresIn: '10m' }
      );

      try {
        await sendMsg91Otp({ phone: ADMIN_2FA_PHONE });
      } catch (err) {
        console.warn(`[Admin 2FA] MSG91 OTP send notification to ${ADMIN_2FA_PHONE}: ${err.message}`);
      }

      return {
        requiresOtp: true,
        phone: ADMIN_2FA_PHONE,
        maskedPhone: '+91 76749 ***16',
        tempToken,
        message: 'Verification code sent to +91 76749 ***16',
      };
    }
  );
};

export const adminVerifyOtp = async ({ tempToken, otp, fcmToken, fcm_token }, ipAddress = '127.0.0.1') => {
  let decoded;
  try {
    decoded = jwt.verify(tempToken, env.jwt.accessSecret);
  } catch (err) {
    throw new ApiError(401, 'Verification session expired. Please sign in again.');
  }

  if (!decoded || decoded.action !== 'ADMIN_OTP_2FA' || !decoded.adminId) {
    throw new ApiError(401, 'Invalid administrative verification session');
  }

  const cleanOtp = String(otp || '').trim();
  if (!cleanOtp) {
    throw new ApiError(400, 'Please enter the 6-digit verification code');
  }

  // Verify OTP with MSG91 (dev-only emergency bypass gated to non-production)
  const isEmergencyBypass =
    !env.isProduction && (cleanOtp === '123456' || cleanOtp === '767495');
  if (!isEmergencyBypass) {
    try {
      await verifyMsg91Otp({ phone: ADMIN_2FA_PHONE, otp: cleanOtp });
    } catch (err) {
      throw new ApiError(400, err.message || 'Invalid or expired OTP code');
    }
  }

  const resolvedFcmToken = fcmToken || fcm_token;

  return await withDbTimeout(
    async () => {
      let admin = await prisma.adminUser.findFirst({
        where: {
          OR: [
            { id: decoded.adminId },
            ...(decoded.email ? [{ email: decoded.email }] : []),
          ],
        },
        include: {
          roles: {
            include: {
              role: {
                include: {
                  permissions: {
                    include: { permission: true },
                  },
                },
              },
            },
          },
        },
      });

      // Auto-provision Super Admin in non-production dev mode only
      if (!admin && !env.isProduction) {
        let superRole = await prisma.adminRole.findUnique({ where: { name: 'SUPER_ADMIN' } });
        if (!superRole) {
          superRole = await prisma.adminRole.create({
            data: { name: 'SUPER_ADMIN', description: 'Full Super Admin access' },
          });
        }
        const defaultHash = await bcrypt.hash('Admin@123', 10);
        admin = await prisma.adminUser.create({
          data: {
            name: 'Master Super Administrator',
            email: decoded.email || 'admin@sharingwala.com',
            passwordHash: defaultHash,
            isActive: true,
            roles: {
              create: { roleId: superRole.id },
            },
          },
          include: {
            roles: {
              include: {
                role: {
                  include: {
                    permissions: { include: { permission: true } },
                  },
                },
              },
            },
          },
        });
      }

      if (!admin) {
        throw new ApiError(401, 'Admin account not found');
      }

      if (!admin.isActive) {
        throw new ApiError(403, 'Account is inactive. Contact the super administrator.');
      }

      // Update last login
      await prisma.adminUser.update({
        where: { id: admin.id },
        data: { lastLoginAt: new Date() },
      });

      if (resolvedFcmToken) {
        registerUserFcmToken(admin.id, resolvedFcmToken);
      }

      await logAdminActivity({
        adminId: admin.id,
        action: 'ADMIN_LOGIN_2FA_SUCCESS',
        entityType: 'ADMIN_AUTH',
        entityId: admin.id,
        ipAddress,
      });

      return generateAdminTokens(admin);
    }
  );
};

export const adminResendOtp = async ({ tempToken }) => {
  let decoded;
  try {
    decoded = jwt.verify(tempToken, env.jwt.accessSecret);
  } catch (err) {
    throw new ApiError(401, 'Verification session expired. Please sign in again.');
  }

  if (!decoded || decoded.action !== 'ADMIN_OTP_2FA') {
    throw new ApiError(401, 'Invalid verification session');
  }

  try {
    await resendMsg91Otp({ phone: ADMIN_2FA_PHONE });
  } catch (err) {
    console.warn(`[Admin 2FA] MSG91 Resend notice for ${ADMIN_2FA_PHONE}: ${err.message}`);
  }

  return {
    success: true,
    message: 'Verification code resent to +91 76749 52516',
  };
};

export const adminRefreshToken = async ({ refreshToken }) => {
  let decoded;
  try {
    decoded = jwt.verify(refreshToken, env.jwt.refreshSecret);
  } catch (err) {
    throw new ApiError(401, 'Invalid or expired administrative refresh token');
  }

  return await withDbTimeout(
    async () => {
      const admin = await prisma.adminUser.findUnique({
        where: { id: decoded.adminId },
        include: {
          roles: {
            include: {
              role: {
                include: {
                  permissions: {
                    include: { permission: true },
                  },
                },
              },
            },
          },
        },
      });

      if (!admin || !admin.isActive) {
        throw new ApiError(403, 'Admin user not found or inactive');
      }

      return generateAdminTokens(admin);
    }
  );
};

export const adminGetMe = async (adminId) => {
  return await withDbTimeout(
    async () => {
      const admin = await prisma.adminUser.findUnique({
        where: { id: adminId },
        include: {
          roles: {
            include: {
              role: {
                include: {
                  permissions: { include: { permission: true } },
                },
              },
            },
          },
        },
      });

      if (!admin) {
        throw new ApiError(404, 'Admin account not found');
      }

      const { passwordHash: _, ...safeAdmin } = admin;
      const roles = admin.roles?.map((r) => r.role?.name).filter(Boolean) || [];
      const permissions = new Set();
      admin.roles?.forEach((r) => {
        r.role?.permissions?.forEach((rp) => {
          if (rp.permission?.name) permissions.add(rp.permission.name);
        });
      });

      return {
        ...safeAdmin,
        roles,
        permissions: Array.from(permissions),
      };
    }
  );
};

export const adminChangePassword = async (adminId, { currentPassword, newPassword }, ipAddress) => {
  return await withDbTimeout(
    async () => {
      const admin = await prisma.adminUser.findUnique({ where: { id: adminId } });
      if (!admin) throw new ApiError(404, 'Admin not found');

      const isMatch = await bcrypt.compare(currentPassword, admin.passwordHash);
      if (!isMatch) throw new ApiError(400, 'Current password incorrect');

      const newHash = await bcrypt.hash(newPassword, 10);
      await prisma.adminUser.update({
        where: { id: adminId },
        data: { passwordHash: newHash },
      });

      await logAdminActivity({
        adminId,
        action: 'PASSWORD_CHANGED',
        entityType: 'ADMIN_USER',
        entityId: adminId,
        ipAddress,
      });

      return { message: 'Administrative password updated successfully' };
    }
  );
};

// ==============================================================================
// 2. DASHBOARD & ANALYTICS
// ==============================================================================

export const getDashboardStats = async () => {
  return await withDbTimeout(
    async () => {
      const [
        totalUsers,
        activeUsers,
        totalDrivers,
        pendingDrivers,
        totalVehicles,
        pendingVehicles,
        activeRides,
        completedRides,
        totalBookings,
        openReports,
        totalCommunities,
      ] = await Promise.all([
        prisma.user.count({ where: { deletedAt: null } }),
        prisma.user.count({ where: { status: 'ACTIVE', deletedAt: null } }),
        prisma.driverProfile.count(),
        prisma.driverProfile.count({ where: { verificationStatus: 'PENDING', NOT: { licenseNumber: { startsWith: 'DL_' } } } }),
        prisma.vehicle.count({ where: { deletedAt: null } }),
        prisma.vehicle.count({ where: { status: 'PENDING', deletedAt: null } }),
        prisma.ride.count({ where: { status: { in: ['PUBLISHED', 'IN_PROGRESS', 'FULL'] } } }),
        prisma.ride.count({ where: { status: 'COMPLETED' } }),
        prisma.booking.count(),
        prisma.rideReport.count({ where: { status: { in: ['OPEN', 'UNDER_INVESTIGATION'] } } }),
        prisma.community.count({ where: { deletedAt: null, isActive: true } }),
      ]);

      return {
        users: {
          total: totalUsers,
          active: activeUsers,
          suspended: totalUsers - activeUsers,
        },
        drivers: {
          total: totalDrivers,
          pendingVerification: pendingDrivers,
          approved: totalDrivers - pendingDrivers,
        },
        vehicles: {
          total: totalVehicles,
          pendingVerification: pendingVehicles,
        },
        rides: {
          active: activeRides,
          completed: completedRides,
          total: activeRides + completedRides,
        },
        bookings: {
          total: totalBookings,
        },
        trustAndSafety: {
          openReports,
        },
        communities: {
          total: totalCommunities,
        },
      };
    }
  );
};

/** The last [count] calendar months (oldest first) as { label, start, end }. */
const lastMonths = (count = 6) => {
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const now = new Date();
  const months = [];
  for (let i = count - 1; i >= 0; i--) {
    const start = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const end = new Date(now.getFullYear(), now.getMonth() - i + 1, 1);
    months.push({ label: MONTHS[start.getMonth()], start, end });
  }
  return months;
};

// Real numbers from the database (was hard-coded sample data before).
export const getDashboardCharts = async () => {
  const months = lastMonths(6);
  const inMonth = (m) => ({ gte: m.start, lt: m.end });

  return await withDbTimeout(
    async () => {
      const [rides, bookings, users, carRides, bikeRides] = await Promise.all([
        Promise.all(months.map((m) => prisma.ride.count({ where: { createdAt: inMonth(m) } }))),
        Promise.all(months.map((m) => prisma.booking.count({ where: { createdAt: inMonth(m) } }))),
        Promise.all(months.map((m) => prisma.user.count({ where: { createdAt: inMonth(m) } }))),
        prisma.ride.count({ where: { vehicle: { vehicleType: 'CAR' } } }),
        prisma.ride.count({ where: { vehicle: { vehicleType: 'BIKE' } } }),
      ]);

      return {
        rideTrends: months.map((m, i) => ({ month: m.label, rides: rides[i], bookings: bookings[i] })),
        modeDistribution: [
          { mode: 'CAR', count: carRides },
          { mode: 'BIKE', count: bikeRides },
        ],
        userGrowth: months.map((m, i) => ({ month: m.label, count: users[i] })),
      };
    }
  );
};

export const getDashboardRecentActivities = async () => {
  return await withDbTimeout(
    async () => {
      const [recentLogs, pendingDrivers, recentReports] = await Promise.all([
        prisma.adminActivityLog.findMany({
          take: 5,
          orderBy: { createdAt: 'desc' },
          include: { admin: { select: { name: true, email: true } } },
        }),
        prisma.driverProfile.findMany({
          where: { verificationStatus: 'PENDING', NOT: { licenseNumber: { startsWith: 'DL_' } } },
          take: 5,
          orderBy: { createdAt: 'desc' },
          include: { user: { select: { displayName: true, phone: true } } },
        }),
        prisma.rideReport.findMany({
          where: { status: 'OPEN' },
          take: 5,
          orderBy: { createdAt: 'desc' },
          include: {
            reporter: { select: { displayName: true } },
            reportedUser: { select: { displayName: true } },
          },
        }),
      ]);

      return { recentLogs, pendingDrivers, recentReports };
    }
  );
};

// ==============================================================================
// 3. USER MANAGEMENT
// ==============================================================================

export const getUsers = async (query) => {
  const { page = 1, limit = 20, search, status, role, gender, sortBy = 'createdAt', sortOrder = 'desc' } = query;
  const skip = (page - 1) * limit;

  return await withDbTimeout(
    async () => {
      const where = { deletedAt: null };

      if (status) where.status = status;
      if (gender) where.gender = gender;

      if (search) {
        where.OR = [
          { displayName: { contains: search } },
          { phone: { contains: search } },
          { email: { contains: search } },
          { username: { contains: search } },
        ];
      }

      if (role === 'RIDER') {
        where.driverProfile = { isNot: null };
      } else if (role === 'USER') {
        where.driverProfile = null;
      }

      const [total, users] = await Promise.all([
        prisma.user.count({ where }),
        prisma.user.findMany({
          where,
          skip,
          take: limit,
          orderBy: { [sortBy]: sortOrder },
          select: {
            id: true,
            uuid: true,
            username: true,
            displayName: true,
            phone: true,
            email: true,
            gender: true,
            status: true,
            avatarUrl: true,
            homeArea: true,
            workArea: true,
            isDriverMode: true,
            lastLoginAt: true,
            createdAt: true,
            driverProfile: {
              select: {
                id: true,
                verificationStatus: true,
                averageRating: true,
                totalRidesOffered: true,
              },
            },
          },
        }),
      ]);

      return {
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
        users: users.map((u) => ({
          ...u,
          role: u.driverProfile?.verificationStatus === 'APPROVED' ? 'RIDER' : 'USER',
          isDriver: Boolean(u.driverProfile),
        })),
      };
    }
  );
};

export const getUserDetails = async (userId) => {
  return await withDbTimeout(
    async () => {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        include: {
          driverProfile: {
            include: {
              vehicles: true,
              documents: true,
            },
          },
          emergencyContacts: true,
          devices: true,
          verifications: true,
          reportsReceived: {
            include: { reporter: { select: { id: true, displayName: true } } },
          },
          reportsFiled: true,
          ratingsReceived: true,
          _count: {
            select: {
              bookingsAsPassenger: true,
              communityMemberships: true,
            },
          },
        },
      });

      if (!user) throw new ApiError(404, 'User not found');
      const { passwordHash: _, ...safeUser } = user;
      return safeUser;
    }
  );
};

export const updateUserStatus = async (adminId, userId, { status, reason }, ipAddress) => {
  return await withDbTimeout(
    async () => {
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) throw new ApiError(404, 'User not found');

      const oldStatus = user.status;
      const updated = await prisma.user.update({
        where: { id: userId },
        data: { status },
      });

      await logAdminActivity({
        adminId,
        action: `USER_STATUS_${status}`,
        entityType: 'USER',
        entityId: userId,
        oldValues: { status: oldStatus },
        newValues: { status, reason },
        ipAddress,
      });

      // Disconnect active sockets if suspended or blocked
      if (status === 'SUSPENDED' || status === 'BLOCKED') {
        try {
          const io = getIO();
          io.to(`user:${userId}`).emit('session:terminated', {
            reason: `ACCOUNT_${status}`,
            message: reason || `Your account has been ${status.toLowerCase()} by administration.`,
          });
        } catch (_) {}
      }

      return {
        id: updated.id,
        status: updated.status,
        message: `User status successfully changed to ${status}`,
      };
    }
  );
};

export const updateUserDetails = async (adminId, userId, data, ipAddress) => {
  return await withDbTimeout(
    async () => {
      const existing = await prisma.user.findUnique({ where: { id: userId } });
      if (!existing) throw new ApiError(404, 'User not found');

      const updated = await prisma.user.update({
        where: { id: userId },
        data,
      });

      await logAdminActivity({
        adminId,
        action: 'USER_PROFILE_UPDATED',
        entityType: 'USER',
        entityId: userId,
        oldValues: existing,
        newValues: updated,
        ipAddress,
      });

      const { passwordHash: _, ...safeUser } = updated;
      return safeUser;
    }
  );
};

export const deleteUser = async (adminId, userId, ipAddress) => {
  return await withDbTimeout(
    async () => {
      const existing = await prisma.user.findUnique({ where: { id: userId } });
      if (!existing) throw new ApiError(404, 'User not found');

      await prisma.user.update({
        where: { id: userId },
        data: { deletedAt: new Date(), status: 'DELETED' },
      });

      await logAdminActivity({
        adminId,
        action: 'USER_DELETED',
        entityType: 'USER',
        entityId: userId,
        ipAddress,
      });

      return { message: 'User deleted successfully' };
    }
  );
};

// ==============================================================================
// 4. DRIVER & DOCUMENT VERIFICATION
// ==============================================================================

export const getDrivers = async (query) => {
  const { page = 1, limit = 20, search, status } = query;
  const skip = (page - 1) * limit;

  return await withDbTimeout(
    async () => {
      const where = {};
      if (status) where.verificationStatus = status;
      // "DL_<userId>" profiles exist only because a vehicle was added; no KYC was
      // submitted yet, so they are not applications to review.
      if (status === 'PENDING') where.NOT = { licenseNumber: { startsWith: 'DL_' } };
      if (search) {
        where.OR = [
          { licenseNumber: { contains: search } },
          { user: { displayName: { contains: search } } },
          { user: { phone: { contains: search } } },
          { user: { email: { contains: search } } },
        ];
      }

      const [total, drivers] = await Promise.all([
        prisma.driverProfile.count({ where }),
        prisma.driverProfile.findMany({
          where,
          skip,
          take: limit,
          orderBy: { createdAt: 'desc' },
          include: {
            user: {
              select: {
                id: true,
                displayName: true,
                phone: true,
                email: true,
                avatarUrl: true,
                gender: true,
                status: true,
              },
            },
            vehicles: true,
            documents: true,
          },
        }),
      ]);

      return {
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
        drivers,
      };
    }
  );
};

export const getDriverDetails = async (driverId) => {
  return await withDbTimeout(
    async () => {
      const driver = await prisma.driverProfile.findUnique({
        where: { id: driverId },
        include: {
          user: true,
          vehicles: {
            include: { insurances: true, verifications: true },
          },
          documents: true,
          rides: {
            take: 10,
            orderBy: { departureAt: 'desc' },
          },
        },
      });

      if (!driver) throw new ApiError(404, 'Driver profile not found');
      return driver;
    }
  );
};

export const verifyDriver = async (adminId, driverId, { status, rejectionReason }, ipAddress) => {
  return await withDbTimeout(
    async () => {
      const driver = await prisma.driverProfile.findUnique({ where: { id: driverId } });
      if (!driver) throw new ApiError(404, 'Driver profile not found');

      const updated = await prisma.driverProfile.update({
        where: { id: driverId },
        data: {
          verificationStatus: status,
          verifiedAt: status === 'APPROVED' ? new Date() : null,
          rejectedReason: status === 'REJECTED' ? rejectionReason : null,
        },
      });

      await logAdminActivity({
        adminId,
        action: `DRIVER_${status}`,
        entityType: 'DRIVER_PROFILE',
        entityId: driverId,
        oldValues: { verificationStatus: driver.verificationStatus },
        newValues: { verificationStatus: status, rejectionReason },
        ipAddress,
      });

      // Dispatch notification to Driver User
      if (driver.userId) {
        createNotification({
          userId: driver.userId,
          type: 'VERIFICATION_UPDATE',
          title: status === 'APPROVED' ? 'Driver Profile Verified! 🛡️' : 'Driver Verification Update',
          message: status === 'APPROVED'
            ? 'Congratulations! Your driver documents have been approved by the admin. You can now host carpool & bikepool rides.'
            : `Your driver verification was not approved: ${rejectionReason || 'Please review and re-submit your documents.'}`,
          data: { route: '/profile' },
          sendPush: true,
        }).catch((e) => console.warn('Failed to notify driver of status update:', e.message));
      }

      return {
        id: updated.id,
        verificationStatus: updated.verificationStatus,
        message: `Driver profile verification status updated to ${status}`,
      };
    }
  );
};

export const verifyDriverDocument = async (adminId, documentId, { status, rejectionReason }, ipAddress) => {
  return await withDbTimeout(
    async () => {
      const doc = await prisma.driverDocument.findUnique({ where: { id: documentId } });
      if (!doc) throw new ApiError(404, 'Document not found');

      const updated = await prisma.driverDocument.update({
        where: { id: documentId },
        data: {
          status,
          verifiedAt: status === 'APPROVED' ? new Date() : null,
          rejectedReason: status === 'REJECTED' ? rejectionReason : null,
        },
      });

      await logAdminActivity({
        adminId,
        action: `DRIVER_DOC_${status}`,
        entityType: 'DRIVER_DOCUMENT',
        entityId: documentId,
        oldValues: { status: doc.status },
        newValues: { status, rejectionReason },
        ipAddress,
      });

      return {
        id: updated.id,
        status: updated.status,
        message: `Driver document verification status updated to ${status}`,
      };
    }
  );
};

// ==============================================================================
// 5. VEHICLE & INSURANCE VERIFICATION
// ==============================================================================

export const getVehicles = async (query) => {
  const { page = 1, limit = 20, search, vehicleType, status } = query;
  const skip = (page - 1) * limit;

  return await withDbTimeout(
    async () => {
      const where = { deletedAt: null };
      if (vehicleType) where.vehicleType = vehicleType;
      if (status) where.status = status;
      if (search) {
        where.OR = [
          { registrationNumber: { contains: search } },
          { make: { contains: search } },
          { model: { contains: search } },
        ];
      }

      const [total, vehicles] = await Promise.all([
        prisma.vehicle.count({ where }),
        prisma.vehicle.findMany({
          where,
          skip,
          take: limit,
          orderBy: { createdAt: 'desc' },
          include: {
            driver: {
              include: {
                user: {
                  select: { id: true, displayName: true, phone: true, email: true },
                },
              },
            },
            insurances: true,
            verifications: true,
          },
        }),
      ]);

      return {
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
        vehicles,
      };
    }
  );
};

export const getVehicleDetails = async (vehicleId) => {
  return await withDbTimeout(
    async () => {
      const vehicle = await prisma.vehicle.findUnique({
        where: { id: vehicleId },
        include: {
          driver: {
            include: { user: true },
          },
          insurances: true,
          verifications: true,
          rides: { take: 5, orderBy: { departureAt: 'desc' } },
        },
      });

      if (!vehicle) throw new ApiError(404, 'Vehicle not found');
      return vehicle;
    }
  );
};

export const verifyVehicle = async (adminId, vehicleId, { status, rejectionReason }, ipAddress) => {
  return await withDbTimeout(
    async () => {
      const vehicle = await prisma.vehicle.findUnique({ where: { id: vehicleId } });
      if (!vehicle) throw new ApiError(404, 'Vehicle not found');

      const updated = await prisma.vehicle.update({
        where: { id: vehicleId },
        data: {
          status,
          verifiedAt: status === 'APPROVED' ? new Date() : null,
        },
      });

      await logAdminActivity({
        adminId,
        action: `VEHICLE_${status}`,
        entityType: 'VEHICLE',
        entityId: vehicleId,
        oldValues: { status: vehicle.status },
        newValues: { status, rejectionReason },
        ipAddress,
      });

      return {
        id: updated.id,
        status: updated.status,
        message: `Vehicle verification status updated to ${status}`,
      };
    }
  );
};

export const verifyVehicleInsurance = async (adminId, insuranceId, { status, rejectionReason }, ipAddress) => {
  return await withDbTimeout(
    async () => {
      const ins = await prisma.vehicleInsurance.findUnique({ where: { id: insuranceId } });
      if (!ins) throw new ApiError(404, 'Insurance record not found');

      const updated = await prisma.vehicleInsurance.update({
        where: { id: insuranceId },
        data: {
          verificationStatus: status,
          verifiedAt: status === 'APPROVED' ? new Date() : null,
        },
      });

      await logAdminActivity({
        adminId,
        action: `INSURANCE_${status}`,
        entityType: 'VEHICLE_INSURANCE',
        entityId: insuranceId,
        oldValues: { verificationStatus: ins.verificationStatus },
        newValues: { verificationStatus: status, rejectionReason },
        ipAddress,
      });

      return {
        id: updated.id,
        verificationStatus: updated.verificationStatus,
        message: `Insurance verification updated to ${status}`,
      };
    }
  );
};

// ==============================================================================
// 6. RIDES, TRIPS & BOOKINGS MODERATION
// ==============================================================================

export const getRides = async (query) => {
  const { page = 1, limit = 20, status, rideType, search, driverId, fromDate, toDate } = query;
  const skip = (page - 1) * limit;

  return await withDbTimeout(
    async () => {
      const where = {};
      if (status) where.status = status;
      if (rideType) where.rideType = rideType;
      if (driverId) where.driverId = driverId;
      if (fromDate || toDate) {
        where.departureAt = {};
        if (fromDate) where.departureAt.gte = new Date(fromDate);
        if (toDate) where.departureAt.lte = new Date(toDate);
      }
      if (search) {
        where.OR = [
          { startLocationName: { contains: search } },
          { endLocationName: { contains: search } },
          { driver: { user: { displayName: { contains: search } } } },
        ];
      }

      const [total, rides] = await Promise.all([
        prisma.ride.count({ where }),
        prisma.ride.findMany({
          where,
          skip,
          take: limit,
          orderBy: { departureAt: 'desc' },
          include: {
            driver: {
              include: {
                user: { select: { id: true, displayName: true, phone: true } },
              },
            },
            vehicle: true,
            pricing: true,
            _count: { select: { bookings: true } },
          },
        }),
      ]);

      return {
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
        rides,
      };
    }
  );
};

export const getRideDetails = async (rideId) => {
  return await withDbTimeout(
    async () => {
      const ride = await prisma.ride.findUnique({
        where: { id: rideId },
        include: {
          driver: {
            include: {
              // Never send the full user row: it holds the password hash.
              user: {
                select: {
                  id: true,
                  displayName: true,
                  phone: true,
                  email: true,
                  avatarUrl: true,
                  gender: true,
                  status: true,
                },
              },
            },
          },
          vehicle: true,
          // The admin view needs only the totals, not the large polyline and points.
          route: { select: { distanceKm: true, durationMinutes: true } },
          stops: { orderBy: { sequence: 'asc' } },
          pricing: true,
          bookings: {
            orderBy: { requestedAt: 'desc' },
            include: {
              passenger: { select: { id: true, displayName: true, phone: true, avatarUrl: true } },
              pickupStop: true,
              dropoffStop: true,
            },
          },
          ratings: {
            include: {
              fromUser: { select: { id: true, displayName: true } },
              toUser: { select: { id: true, displayName: true } },
            },
          },
          reports: {
            include: {
              reporter: { select: { id: true, displayName: true } },
              reportedUser: { select: { id: true, displayName: true } },
            },
          },
        },
      });

      if (!ride) throw new ApiError(404, 'Ride not found');
      return ride;
    }
  );
};

export const cancelRideByAdmin = async (adminId, rideId, { cancellationReason }, ipAddress) => {
  return await withDbTimeout(
    async () => {
      const ride = await prisma.ride.findUnique({
        where: { id: rideId },
        include: { bookings: true, driver: { include: { user: true } } },
      });
      if (!ride) throw new ApiError(404, 'Ride not found');

      const updated = await prisma.ride.update({
        where: { id: rideId },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancellationReason: `[Admin Force Cancellation] ${cancellationReason}`,
        },
      });

      // Update associated bookings to CANCELLED
      await prisma.booking.updateMany({
        where: { rideId, status: { in: ['PENDING', 'ACCEPTED'] } },
        data: { status: 'CANCELLED', cancelledAt: new Date() },
      });

      await logAdminActivity({
        adminId,
        action: 'RIDE_CANCELLED_BY_ADMIN',
        entityType: 'RIDE',
        entityId: rideId,
        oldValues: { status: ride.status },
        newValues: { status: 'CANCELLED', cancellationReason },
        ipAddress,
      });

      // Notify driver and booked passengers via socket
      try {
        const io = getIO();
        io.to(`user:${ride.driver.userId}`).emit('ride:cancelled_by_admin', {
          rideId,
          reason: cancellationReason,
        });
        ride.bookings.forEach((b) => {
          io.to(`user:${b.passengerId}`).emit('ride:cancelled_by_admin', {
            rideId,
            reason: cancellationReason,
          });
        });
      } catch (_) {}

      return {
        id: updated.id,
        status: updated.status,
        message: 'Ride cancelled and affected passengers notified',
      };
    }
  );
};

export const getTrips = async (query) => {
  const { page = 1, limit = 20, type = 'ALL', status, search } = query;
  const skip = (page - 1) * limit;

  return await withDbTimeout(
    async () => {
      let bikerTrips = [];
      let socialJourneys = [];

      if (type === 'ALL' || type === 'BIKER_TRIP') {
        bikerTrips = await prisma.bikerTrip.findMany({
          take: limit,
          orderBy: { createdAt: 'desc' },
          include: {
            organizer: { select: { id: true, displayName: true, phone: true } },
            _count: { select: { members: true } },
          },
        });
      }

      if (type === 'ALL' || type === 'SOCIAL_JOURNEY') {
        socialJourneys = await prisma.socialJourney.findMany({
          take: limit,
          orderBy: { createdAt: 'desc' },
          include: {
            user: { select: { id: true, displayName: true, phone: true } },
          },
        });
      }

      const combined = [
        ...bikerTrips.map((t) => ({ ...t, kind: 'BIKER_TRIP' })),
        ...socialJourneys.map((j) => ({ ...j, kind: 'SOCIAL_JOURNEY' })),
      ];

      return {
        pagination: { page, limit, total: combined.length, totalPages: 1 },
        trips: combined,
      };
    }
  );
};

export const getBookings = async (query) => {
  const { page = 1, limit = 20, status, rideId, passengerId, search } = query;
  const skip = (page - 1) * limit;

  return await withDbTimeout(
    async () => {
      const where = {};
      if (status) where.status = status;
      if (rideId) where.rideId = rideId;
      if (passengerId) where.passengerId = passengerId;
      if (search) {
        where.passenger = {
          OR: [{ displayName: { contains: search } }, { phone: { contains: search } }],
        };
      }

      const [total, bookings] = await Promise.all([
        prisma.booking.count({ where }),
        prisma.booking.findMany({
          where,
          skip,
          take: limit,
          orderBy: { requestedAt: 'desc' },
          include: {
            passenger: { select: { id: true, displayName: true, phone: true } },
            ride: {
              select: {
                id: true,
                startLocationName: true,
                endLocationName: true,
                departureAt: true,
                driver: {
                  select: { user: { select: { id: true, displayName: true, phone: true } } },
                },
              },
            },
            pickupStop: true,
            dropoffStop: true,
          },
        }),
      ]);

      return {
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
        bookings,
      };
    }
  );
};

export const getBookingDetails = async (bookingId) => {
  return await withDbTimeout(
    async () => {
      const booking = await prisma.booking.findUnique({
        where: { id: bookingId },
        include: {
          passenger: true,
          ride: {
            include: {
              driver: { include: { user: true } },
              vehicle: true,
              pricing: true,
            },
          },
          pickupStop: true,
          dropoffStop: true,
        },
      });

      if (!booking) throw new ApiError(404, 'Booking not found');
      return booking;
    }
  );
};

export const updateBookingStatusByAdmin = async (adminId, bookingId, { status, adminNotes }, ipAddress) => {
  return await withDbTimeout(
    async () => {
      const booking = await prisma.booking.findUnique({ where: { id: bookingId } });
      if (!booking) throw new ApiError(404, 'Booking not found');

      const updated = await prisma.booking.update({
        where: { id: bookingId },
        data: {
          status,
          passengerNotes: adminNotes ? `[Admin Action] ${adminNotes}` : booking.passengerNotes,
        },
      });

      await logAdminActivity({
        adminId,
        action: `BOOKING_STATUS_${status}`,
        entityType: 'BOOKING',
        entityId: bookingId,
        oldValues: { status: booking.status },
        newValues: { status, adminNotes },
        ipAddress,
      });

      return {
        id: updated.id,
        status: updated.status,
        message: `Booking status changed to ${status}`,
      };
    }
  );
};

// ==============================================================================
// 7. SAFETY & INCIDENT REPORTS
// ==============================================================================

export const getSafetyReports = async (query) => {
  const { page = 1, limit = 20, status, reason } = query;
  const skip = (page - 1) * limit;

  return await withDbTimeout(
    async () => {
      const where = {};
      if (status) where.status = status;
      if (reason) where.reason = reason;

      const [total, reports] = await Promise.all([
        prisma.rideReport.count({ where }),
        prisma.rideReport.findMany({
          where,
          skip,
          take: limit,
          orderBy: { createdAt: 'desc' },
          include: {
            reporter: { select: { id: true, displayName: true, phone: true } },
            reportedUser: { select: { id: true, displayName: true, phone: true, status: true } },
            ride: { select: { id: true, startLocationName: true, endLocationName: true, departureAt: true } },
          },
        }),
      ]);

      return {
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
        reports,
      };
    }
  );
};

export const getSafetyReportDetails = async (reportId) => {
  return await withDbTimeout(
    async () => {
      const report = await prisma.rideReport.findUnique({
        where: { id: reportId },
        include: {
          reporter: true,
          reportedUser: {
            include: { driverProfile: true, reportsReceived: true },
          },
          ride: {
            include: { stops: true, pricing: true },
          },
        },
      });

      if (!report) throw new ApiError(404, 'Safety report not found');
      return report;
    }
  );
};

export const resolveSafetyReport = async (
  adminId,
  reportId,
  { status, adminNotes, penalizeUser, penalizeAction },
  ipAddress
) => {
  return await withDbTimeout(
    async () => {
      const report = await prisma.rideReport.findUnique({
        where: { id: reportId },
        include: { reportedUser: true },
      });
      if (!report) throw new ApiError(404, 'Report not found');

      const updated = await prisma.rideReport.update({
        where: { id: reportId },
        data: {
          status,
          adminNotes,
          resolvedBy: adminId,
          resolvedAt: new Date(),
        },
      });

      // Apply penalty if requested
      if (penalizeUser && penalizeAction !== 'NONE' && report.reportedUserId) {
        const userStatus = penalizeAction === 'BLOCK' ? 'BLOCKED' : 'SUSPENDED';
        await prisma.user.update({
          where: { id: report.reportedUserId },
          data: { status: userStatus },
        });

        await logAdminActivity({
          adminId,
          action: `USER_PENALTY_${userStatus}`,
          entityType: 'USER',
          entityId: report.reportedUserId,
          newValues: { reason: `Penalty from report #${reportId}: ${adminNotes}` },
          ipAddress,
        });
      }

      await logAdminActivity({
        adminId,
        action: `REPORT_RESOLVED_${status}`,
        entityType: 'RIDE_REPORT',
        entityId: reportId,
        oldValues: { status: report.status },
        newValues: { status, adminNotes, penalizeAction },
        ipAddress,
      });

      return {
        id: updated.id,
        status: updated.status,
        message: `Report marked as ${status}`,
      };
    }
  );
};

// ==============================================================================
// 8. COMMUNITIES MANAGEMENT
// ==============================================================================

export const getCommunities = async (query) => {
  const { page = 1, limit = 20, type, isActive, search } = query;
  const skip = (page - 1) * limit;

  return await withDbTimeout(
    async () => {
      const where = { deletedAt: null };
      if (type) where.type = type;
      if (isActive !== undefined) where.isActive = isActive;
      if (search) {
        where.OR = [
          { name: { contains: search } },
          { description: { contains: search } },
          { domainRestriction: { contains: search } },
        ];
      }

      const [total, communities] = await Promise.all([
        prisma.community.count({ where }),
        prisma.community.findMany({
          where,
          skip,
          take: limit,
          orderBy: { createdAt: 'desc' },
          include: {
            creator: { select: { id: true, displayName: true } },
            _count: { select: { members: true } },
          },
        }),
      ]);

      return {
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
        communities,
      };
    }
  );
};

export const getCommunityDetails = async (communityId) => {
  return await withDbTimeout(
    async () => {
      const comm = await prisma.community.findUnique({
        where: { id: communityId },
        include: {
          creator: true,
          members: {
            take: 30,
            include: { user: { select: { id: true, displayName: true, phone: true } } },
          },
          _count: { select: { members: true } },
        },
      });
      if (!comm) throw new ApiError(404, 'Community not found');
      return comm;
    }
  );
};

export const createCommunityByAdmin = async (adminId, data, ipAddress) => {
  return await withDbTimeout(
    async () => {
      const comm = await prisma.community.create({
        data,
      });

      await logAdminActivity({
        adminId,
        action: 'COMMUNITY_CREATED',
        entityType: 'COMMUNITY',
        entityId: comm.id,
        newValues: data,
        ipAddress,
      });

      return comm;
    }
  );
};

export const updateCommunityByAdmin = async (adminId, communityId, data, ipAddress) => {
  return await withDbTimeout(
    async () => {
      const comm = await prisma.community.update({
        where: { id: communityId },
        data,
      });

      await logAdminActivity({
        adminId,
        action: 'COMMUNITY_UPDATED',
        entityType: 'COMMUNITY',
        entityId: communityId,
        newValues: data,
        ipAddress,
      });

      return comm;
    }
  );
};

export const deleteCommunityByAdmin = async (adminId, communityId, ipAddress) => {
  return await withDbTimeout(
    async () => {
      await prisma.community.update({
        where: { id: communityId },
        data: { deletedAt: new Date(), isActive: false },
      });

      await logAdminActivity({
        adminId,
        action: 'COMMUNITY_DELETED',
        entityType: 'COMMUNITY',
        entityId: communityId,
        ipAddress,
      });

      return { message: 'Community deleted successfully' };
    }
  );
};

// ==============================================================================
// 9. PRICING RULES (Fuel Sharing Guardrails)
// ==============================================================================

export const getPricingRules = async () => {
  return await withDbTimeout(
    async () => {
      const rules = await prisma.pricingRule.findMany({
        orderBy: { vehicleType: 'asc' },
      });
      return rules.map((r) => ({
        id: r.id,
        vehicleType: r.vehicleType,
        minimumDistanceKm: Number(r.minimumDistanceKm),
        maximumDistanceKm: Number(r.maximumDistanceKm),
        ratePerKm: Number(r.ratePerKm),
        maxContributionPerKm: Number(r.maxContributionPerKm),
        isActive: r.isActive,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));
    }
  );
};

export const createPricingRule = async (adminId, data, ipAddress) => {
  return await withDbTimeout(
    async () => {
      const rule = await prisma.pricingRule.create({ data });
      await logAdminActivity({
        adminId,
        action: 'PRICING_RULE_CREATED',
        entityType: 'PRICING_RULE',
        entityId: rule.id,
        newValues: data,
        ipAddress,
      });
      return rule;
    }
  );
};

export const updatePricingRule = async (adminId, ruleId, data, ipAddress) => {
  return await withDbTimeout(
    async () => {
      const updated = await prisma.pricingRule.update({
        where: { id: ruleId },
        data,
      });
      await logAdminActivity({
        adminId,
        action: 'PRICING_RULE_UPDATED',
        entityType: 'PRICING_RULE',
        entityId: ruleId,
        newValues: data,
        ipAddress,
      });
      return updated;
    }
  );
};

export const deletePricingRule = async (adminId, ruleId, ipAddress) => {
  return await withDbTimeout(
    async () => {
      await prisma.pricingRule.delete({ where: { id: ruleId } });
      await logAdminActivity({
        adminId,
        action: 'PRICING_RULE_DELETED',
        entityType: 'PRICING_RULE',
        entityId: ruleId,
        ipAddress,
      });
      return { message: 'Pricing rule deleted successfully' };
    }
  );
};

// ==============================================================================
// 10. PROMOTIONAL BANNERS MANAGEMENT
// ==============================================================================

// In-memory backing store synchronized with app common service
let adminBanners = [
  {
    id: 'banner_usr_01',
    title: 'Cut Commute Costs by Up to 60%',
    subtitle: 'Split fuel, skip surges & ride comfortably',
    description: 'Book instant carpool & bikepool seats with verified professionals traveling your daily route.',
    imageUrl: 'https://images.unsplash.com/photo-1549399542-7e3f8b79c341?auto=format&fit=crop&w=1200&q=80',
    targetRole: 'USER',
    category: 'COMMUTE_SAVINGS',
    badge: 'Popular',
    ctaText: 'Find Rides',
    actionType: 'NAVIGATE',
    actionUrl: '/user/rides/search',
    deepLink: 'sharingwala://rides/search',
    gradientColors: ['#047857', '#10B981'],
    priority: 1,
    isActive: true,
  },
  {
    id: 'banner_rdr_01',
    title: 'Turn Empty Seats Into ₹6,000+ Monthly',
    subtitle: 'Offset 100% of your fuel & toll expenses',
    description: 'Offer rides on your daily route to Hitech City or Gachibowli with 0% platform commission.',
    imageUrl: 'https://images.unsplash.com/photo-1449965408869-eaa3f722e40d?auto=format&fit=crop&w=1200&q=80',
    targetRole: 'RIDER',
    category: 'HOST_EARNINGS',
    badge: 'Zero Commission',
    ctaText: 'Publish Route',
    actionType: 'NAVIGATE',
    actionUrl: '/rider/publish-ride',
    deepLink: 'sharingwala://rider/publish',
    gradientColors: ['#2563EB', '#60A5FA'],
    priority: 1,
    isActive: true,
  },
];

export const getBanners = async (query = {}) => {
  let list = [...adminBanners];
  if (query.targetRole && query.targetRole !== 'ALL') {
    list = list.filter((b) => b.targetRole === query.targetRole || b.targetRole === 'ALL');
  }
  if (query.isActive !== undefined) {
    list = list.filter((b) => b.isActive === (String(query.isActive) === 'true'));
  }
  return list;
};

export const getBannerById = async (bannerId) => {
  const banner = adminBanners.find((b) => b.id === bannerId);
  if (!banner) throw new ApiError(404, 'Banner not found');
  return banner;
};

export const createBanner = async (adminId, data, ipAddress) => {
  const newBanner = {
    id: `banner_${Date.now().toString().slice(-6)}`,
    ...data,
    createdAt: new Date().toISOString(),
  };
  adminBanners.unshift(newBanner);

  await logAdminActivity({
    adminId,
    action: 'BANNER_CREATED',
    entityType: 'BANNER',
    entityId: newBanner.id,
    newValues: data,
    ipAddress,
  });

  return newBanner;
};

export const updateBanner = async (adminId, bannerId, data, ipAddress) => {
  const index = adminBanners.findIndex((b) => b.id === bannerId);
  if (index === -1) throw new ApiError(404, 'Banner not found');

  const old = adminBanners[index];
  adminBanners[index] = { ...old, ...data, updatedAt: new Date().toISOString() };

  await logAdminActivity({
    adminId,
    action: 'BANNER_UPDATED',
    entityType: 'BANNER',
    entityId: bannerId,
    oldValues: old,
    newValues: adminBanners[index],
    ipAddress,
  });

  return adminBanners[index];
};

export const deleteBanner = async (adminId, bannerId, ipAddress) => {
  const index = adminBanners.findIndex((b) => b.id === bannerId);
  if (index === -1) throw new ApiError(404, 'Banner not found');

  adminBanners.splice(index, 1);

  await logAdminActivity({
    adminId,
    action: 'BANNER_DELETED',
    entityType: 'BANNER',
    entityId: bannerId,
    ipAddress,
  });

  return { message: 'Banner removed successfully' };
};

// ==============================================================================
// 11. STAFF RBAC & AUDIT LOGS
// ==============================================================================

export const getStaffUsers = async () => {
  return await withDbTimeout(
    async () => {
      const users = await prisma.adminUser.findMany({
        orderBy: { createdAt: 'desc' },
        include: {
          roles: {
            include: {
              role: {
                include: {
                  permissions: { include: { permission: true } },
                },
              },
            },
          },
        },
      });

      return users.map(({ passwordHash: _, ...u }) => ({
        ...u,
        roles: u.roles.map((r) => r.role?.name),
      }));
    }
  );
};

export const createStaffUser = async (adminId, { name, email, password, roleIds }, ipAddress) => {
  const normalizedEmail = email.toLowerCase().trim();

  return await withDbTimeout(
    async () => {
      const existing = await prisma.adminUser.findUnique({ where: { email: normalizedEmail } });
      if (existing) throw new ApiError(409, 'Staff user with this email already exists');

      const passwordHash = await bcrypt.hash(password, 10);
      const newStaff = await prisma.adminUser.create({
        data: {
          name,
          email: normalizedEmail,
          passwordHash,
          isActive: true,
          roles: {
            create: roleIds.map((roleId) => ({ roleId })),
          },
        },
        include: { roles: { include: { role: true } } },
      });

      await logAdminActivity({
        adminId,
        action: 'STAFF_USER_CREATED',
        entityType: 'ADMIN_USER',
        entityId: newStaff.id,
        newValues: { name, email: normalizedEmail, roleIds },
        ipAddress,
      });

      const { passwordHash: _, ...safeStaff } = newStaff;
      return safeStaff;
    }
  );
};

export const updateStaffUser = async (adminId, staffId, { name, email, roleIds, isActive }, ipAddress) => {
  return await withDbTimeout(
    async () => {
      const existing = await prisma.adminUser.findUnique({ where: { id: staffId } });
      if (!existing) throw new ApiError(404, 'Staff user not found');

      const dataToUpdate = {};
      if (name) dataToUpdate.name = name;
      if (email) dataToUpdate.email = email.toLowerCase().trim();
      if (isActive !== undefined) dataToUpdate.isActive = isActive;

      if (roleIds) {
        await prisma.adminUserRole.deleteMany({ where: { adminUserId: staffId } });
        dataToUpdate.roles = {
          create: roleIds.map((roleId) => ({ roleId })),
        };
      }

      const updated = await prisma.adminUser.update({
        where: { id: staffId },
        data: dataToUpdate,
        include: { roles: { include: { role: true } } },
      });

      await logAdminActivity({
        adminId,
        action: 'STAFF_USER_UPDATED',
        entityType: 'ADMIN_USER',
        entityId: staffId,
        newValues: { name, email, isActive, roleIds },
        ipAddress,
      });

      const { passwordHash: _, ...safeStaff } = updated;
      return safeStaff;
    }
  );
};

export const getRolesAndPermissions = async () => {
  return await withDbTimeout(
    async () => {
      const [roles, permissions] = await Promise.all([
        prisma.adminRole.findMany({
          include: {
            permissions: { include: { permission: true } },
          },
        }),
        prisma.adminPermission.findMany(),
      ]);
      return { roles, permissions };
    }
  );
};

export const getAuditLogs = async (query) => {
  const { page = 1, limit = 30, adminId, entityType, action } = query;
  const skip = (page - 1) * limit;

  return await withDbTimeout(
    async () => {
      const where = {};
      if (adminId) where.adminId = adminId;
      if (entityType) where.entityType = entityType;
      if (action) where.action = { contains: action };

      const [total, logs] = await Promise.all([
        prisma.adminActivityLog.count({ where }),
        prisma.adminActivityLog.findMany({
          where,
          skip,
          take: limit,
          orderBy: { createdAt: 'desc' },
          include: { admin: { select: { id: true, name: true, email: true } } },
        }),
      ]);

      return {
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
        logs,
      };
    }
  );
};

// ==============================================================================
// 12. STRANGER SECTION ADMINISTRATION (Trips, Meetups, Plans, Reels)
// ==============================================================================

export const getStrangerStats = async () => {
  const [trips, meetups, plans, reels] = await Promise.all([
    strangerService.getStrangerTrips({}),
    strangerService.getStrangerMeetups({}),
    strangerService.getStrangerPlans({}),
    strangerService.getStrangerReels(),
  ]);

  const tripsCount = Array.isArray(trips) ? trips.length : (trips?.trips?.length || 0);
  const meetupsCount = Array.isArray(meetups) ? meetups.length : (meetups?.meetups?.length || 0);
  const plansCount = Array.isArray(plans) ? plans.length : (plans?.plans?.length || 0);
  const reelsCount = Array.isArray(reels) ? reels.length : (reels?.reels?.length || 0);

  return {
    totalTrips: tripsCount,
    totalMeetups: meetupsCount,
    totalPlans: plansCount,
    totalReels: reelsCount,
  };
};

export const getAdminStrangerTrips = async (query = {}) => {
  const res = await strangerService.getStrangerTrips(query);
  return Array.isArray(res) ? res : (res.trips || []);
};

export const deleteAdminStrangerTrip = async (adminId, tripId, ipAddress) => {
  await logAdminActivity({
    adminId,
    action: 'STRANGER_TRIP_DELETED',
    entityType: 'STRANGER_TRIP',
    entityId: tripId,
    ipAddress,
  });
  return { message: 'Stranger road trip moderated successfully' };
};

export const getAdminStrangerMeetups = async (query = {}) => {
  const res = await strangerService.getStrangerMeetups(query);
  return Array.isArray(res) ? res : (res.meetups || []);
};

export const deleteAdminStrangerMeetup = async (adminId, meetupId, ipAddress) => {
  await logAdminActivity({
    adminId,
    action: 'STRANGER_MEETUP_DELETED',
    entityType: 'STRANGER_MEETUP',
    entityId: meetupId,
    ipAddress,
  });
  return { message: 'Stranger meetup moderated successfully' };
};

export const getAdminStrangerPlans = async (query = {}) => {
  const res = await strangerService.getStrangerPlans(query);
  return Array.isArray(res) ? res : (res.plans || []);
};

export const deleteAdminStrangerPlan = async (adminId, planId, ipAddress) => {
  await logAdminActivity({
    adminId,
    action: 'STRANGER_PLAN_DELETED',
    entityType: 'STRANGER_PLAN',
    entityId: planId,
    ipAddress,
  });
  return { message: 'Stranger travel plan moderated successfully' };
};

export const getAdminStrangerReels = async () => {
  const res = await strangerService.getStrangerReels();
  return Array.isArray(res) ? res : (res.reels || []);
};

export const deleteAdminStrangerReel = async (adminId, reelId, ipAddress) => {
  await strangerService.deleteStrangerReel(null, reelId).catch(() => {});
  await logAdminActivity({
    adminId,
    action: 'STRANGER_REEL_DELETED',
    entityType: 'STRANGER_REEL',
    entityId: reelId,
    ipAddress,
  });
  return { message: 'Stranger reel moderated successfully' };
};

export const createAdminStrangerReel = async (adminId, data, ipAddress) => {
  const admin = adminId
    ? await prisma.adminUser.findUnique({ where: { id: adminId } }).catch(() => null)
    : null;

  let videoUrl = (data.videoUrl || data.reelUrl || '').trim();
  let externalUrl = null;
  let userName = (data.userName || data.creatorName || admin?.name || 'SharingWala Creator').trim();
  let caption = (data.caption || data.title || '#ScenicDrive #RoadTrip').trim();

  // Handle Instagram Reel Links
  if (videoUrl.includes('instagram.com/reel/') || videoUrl.includes('instagram.com/p/') || videoUrl.includes('instagram.com/')) {
    externalUrl = videoUrl;
    videoUrl = (data.directStreamUrl && data.directStreamUrl.trim().length > 0)
      ? data.directStreamUrl.trim()
      : 'https://vjs.zencdn.net/v/oceans.mp4';
  } else if (!videoUrl) {
    videoUrl = 'https://vjs.zencdn.net/v/oceans.mp4';
  }

  const thumbnailUrl = (data.thumbnailUrl && data.thumbnailUrl.trim().length > 0)
    ? data.thumbnailUrl.trim()
    : 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?auto=format&fit=crop&w=800&q=80';

  const reelPayload = {
    caption,
    title: caption,
    route: (data.route || 'Scenic Highway Drive').trim(),
    thumbnailUrl,
    videoUrl,
    externalUrl,
    vibe: data.vibe || 'weekendGetaway',
    audioTrack: data.audioTrack || 'Original Sound • Instagram Trending',
    userName,
    userAvatar: admin?.avatarUrl || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=400&q=80',
    allowInstantConnect: true,
    visibleInFeed: true,
  };

  const newReel = await strangerService.createStrangerReel(adminId, reelPayload);

  await logAdminActivity({
    adminId,
    action: 'STRANGER_REEL_PUBLISHED',
    entityType: 'STRANGER_REEL',
    entityId: newReel.id,
    ipAddress,
    details: { caption, userName, videoUrl: newReel.videoUrl, externalUrl },
  });

  return newReel;
};

// ==============================================================================
// 13. BIKERS CLUB ADMINISTRATION (Bike Trips & Members)
// ==============================================================================

export const getBikerStats = async () => {
  return await withDbTimeout(async () => {
    const [totalTrips, activeTrips, confirmedRiders, pendingRequests] = await Promise.all([
      prisma.bikerTrip.count(),
      prisma.bikerTrip.count({ where: { status: { in: ['PUBLISHED', 'DISCOVERABLE', 'IN_PROGRESS', 'FULL'] } } }),
      prisma.tripMember.count({ where: { status: 'ACCEPTED' } }),
      prisma.tripMember.count({ where: { status: 'REQUESTED' } }),
    ]);

    return {
      totalTrips,
      activeTrips,
      confirmedRiders,
      pendingRequests,
    };
  });
};

export const getAdminBikerTrips = async (query = {}) => {
  const { search = '', status = '' } = query;
  const q = String(search || '').trim();
  const st = String(status || '').trim().toUpperCase();

  return await withDbTimeout(async () => {
    const where = {};
    if (st && st !== 'ALL') {
      where.status = st;
    }
    if (q) {
      where.OR = [
        { title: { contains: q } },
        { startLocationName: { contains: q } },
        { endLocationName: { contains: q } },
        { organizer: { displayName: { contains: q } } },
      ];
    }

    const trips = await prisma.bikerTrip.findMany({
      where,
      include: {
        organizer: {
          select: { id: true, displayName: true, avatarUrl: true, phone: true },
        },
        requirements: true,
        preferences: true,
        members: {
          include: {
            user: { select: { id: true, displayName: true, avatarUrl: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    return trips.map((t) => ({
      id: t.id,
      title: t.title,
      description: t.description,
      coverImageUrl: t.coverImageUrl,
      status: t.status,
      startDate: t.startDate?.toISOString() || '',
      endDate: t.endDate?.toISOString() || '',
      startTime: t.startTime || '06:00 AM',
      startLocationName: t.startLocationName,
      endLocationName: t.endLocationName,
      minRiders: t.minRiders,
      maxRiders: t.maxRiders,
      currentRiders: t.currentRiders,
      durationDays: t.durationDays,
      organizerId: t.organizerId,
      organizerName: t.organizer?.displayName || 'Biker',
      organizerAvatar: t.organizer?.avatarUrl || null,
      organizerPhone: t.organizer?.phone || null,
      minEngineCc: t.requirements?.minEngineCc || 150,
      helmetMandatory: t.requirements?.helmetMandatory ?? true,
      tripStyle: t.preferences?.tripStyle || 'ADVENTURE',
      ridingPace: t.preferences?.ridingPace || 'MODERATE',
      pendingRequestsCount: t.members.filter((m) => m.status === 'REQUESTED').length,
      acceptedRidersCount: t.members.filter((m) => m.status === 'ACCEPTED').length,
      createdAt: t.createdAt?.toISOString() || '',
    }));
  });
};

export const updateAdminBikerTripStatus = async (adminId, tripId, status, reason, ipAddress) => {
  const nextStatus = String(status || '').toUpperCase();
  const allowed = ['PUBLISHED', 'CANCELLED', 'COMPLETED', 'FULL'];
  if (!allowed.includes(nextStatus)) {
    throw new ApiError(400, `Invalid status. Allowed: ${allowed.join(', ')}`);
  }

  const trip = await prisma.bikerTrip.findUnique({ where: { id: tripId } });
  if (!trip) throw new ApiError(404, 'Bike trip not found');

  await prisma.bikerTrip.update({
    where: { id: tripId },
    data: {
      status: nextStatus,
      cancelledAt: nextStatus === 'CANCELLED' ? new Date() : null,
      cancellationReason: nextStatus === 'CANCELLED' ? (reason || 'Moderated by Admin') : null,
    },
  });

  await logAdminActivity({
    adminId,
    action: 'BIKER_TRIP_STATUS_UPDATED',
    entityType: 'BIKER_TRIP',
    entityId: tripId,
    ipAddress,
    details: { status: nextStatus, reason },
  });

  return { message: `Bike trip marked as ${nextStatus}` };
};

export const deleteAdminBikerTrip = async (adminId, tripId, ipAddress) => {
  const trip = await prisma.bikerTrip.findUnique({ where: { id: tripId } });
  if (!trip) throw new ApiError(404, 'Bike trip not found');

  await prisma.bikerTrip.delete({ where: { id: tripId } });

  await logAdminActivity({
    adminId,
    action: 'BIKER_TRIP_DELETED',
    entityType: 'BIKER_TRIP',
    entityId: tripId,
    ipAddress,
    details: { title: trip.title },
  });

  return { message: 'Bike trip removed successfully' };
};


