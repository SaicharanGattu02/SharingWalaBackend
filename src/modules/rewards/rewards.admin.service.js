import { prisma, withDbTimeout } from '../../config/db.js';
import { ApiError } from '../../utils/apiError.js';
import { logAdminActivity } from '../admin/admin.service.js';
import { createNotification } from '../notification/notification.service.js';
import {
  coinsToRupees,
  dayKey,
  getBalance,
  formatBalance,
  STREAK_TARGET,
} from './rewards.service.js';

/**
 * Admin side of Driver Rewards: monitoring (KPIs, streaks, cards, ledger),
 * payout processing for redemptions, and manual coin adjustments.
 * Every write is audited in admin_activity_logs.
 */

const USER_SELECT = {
  id: true,
  username: true,
  displayName: true,
  phone: true,
  avatarUrl: true,
  status: true,
};

const userSearch = (search) =>
  search
    ? {
        user: {
          OR: [
            { displayName: { contains: search } },
            { username: { contains: search } },
            { phone: { contains: search } },
          ],
        },
      }
    : {};

const pagination = (page, limit, total) => ({
  page,
  limit,
  total,
  totalPages: Math.max(1, Math.ceil(total / limit)),
});

const formatUser = (u) =>
  u
    ? {
        id: u.id,
        username: u.username,
        displayName: u.displayName,
        phone: u.phone,
        avatarUrl: u.avatarUrl,
        status: u.status,
      }
    : null;

const formatAdminTx = (t) => ({
  id: t.id,
  userId: t.userId,
  user: formatUser(t.user),
  coinsDelta: t.coinsDelta,
  rupeeEquivalent: Number(t.rupeeEquivalent),
  type: t.type,
  description: t.description,
  scratchCardId: t.scratchCardId,
  payoutUpiId: t.payoutUpiId,
  payoutStatus: t.payoutStatus,
  payoutReference: t.payoutReference,
  payoutProcessedAt: t.payoutProcessedAt,
  processedByAdminId: t.processedByAdminId,
  adminNote: t.adminNote,
  refundOfTxId: t.refundOfTxId,
  timestamp: t.timestamp,
});

const formatAdminCard = (c) => ({
  id: c.id,
  userId: c.userId,
  user: formatUser(c.user),
  coinAmount: c.coinAmount, // admins always see the amount
  rupeeEquivalent: coinsToRupees(c.coinAmount),
  isScratched: c.isScratched,
  sourceRideId: c.sourceRideId,
  createdAt: c.createdAt,
  scratchedAt: c.scratchedAt,
});

const sumCoins = async (where) =>
  (await prisma.walletTransaction.aggregate({ where, _sum: { coinsDelta: true } }))._sum.coinsDelta || 0;

// ---------------------------------------------------------------- stats

export const getRewardsStats = async () =>
  withDbTimeout(async () => {
    const today = dayKey();
    const since = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000);
    since.setHours(0, 0, 0, 0);

    const [
      issuedCoins,
      redeemedCoins,
      refundedCoins,
      adjustedCoins,
      outstandingCoins,
      pendingAgg,
      paidAgg,
      failedCount,
      cardsTotal,
      cardsScratched,
      unscratchedAgg,
      activeStreaks,
      cyclesToday,
      onFinalDay,
      tierRows,
      recentCards,
      recentRedemptions,
    ] = await Promise.all([
      sumCoins({ type: 'STREAK_REWARD' }),
      sumCoins({ type: 'REDEMPTION' }),
      sumCoins({ type: 'REDEMPTION_REFUND' }),
      sumCoins({ type: 'ADMIN_ADJUSTMENT' }),
      sumCoins({}),
      prisma.walletTransaction.aggregate({
        where: { type: 'REDEMPTION', payoutStatus: 'PENDING' },
        _count: true,
        _sum: { coinsDelta: true },
      }),
      prisma.walletTransaction.aggregate({
        where: { type: 'REDEMPTION', payoutStatus: 'PAID' },
        _count: true,
        _sum: { coinsDelta: true },
      }),
      prisma.walletTransaction.count({ where: { type: 'REDEMPTION', payoutStatus: 'FAILED' } }),
      prisma.scratchCard.count(),
      prisma.scratchCard.count({ where: { isScratched: true } }),
      prisma.scratchCard.aggregate({ where: { isScratched: false }, _sum: { coinAmount: true } }),
      prisma.driverStreak.count({ where: { currentStreak: { gt: 0 } } }),
      prisma.driverStreak.count({
        where: { lastUpdatedDate: today, todayUpCompleted: true, todayDownCompleted: true },
      }),
      prisma.driverStreak.count({ where: { currentStreak: STREAK_TARGET - 1 } }),
      prisma.$queryRaw`
        SELECT
          SUM(CASE WHEN coin_amount < 50 THEN 1 ELSE 0 END)  AS low,
          SUM(CASE WHEN coin_amount BETWEEN 50 AND 80 THEN 1 ELSE 0 END) AS mid,
          SUM(CASE WHEN coin_amount > 80 THEN 1 ELSE 0 END) AS high
        FROM scratch_cards`,
      prisma.scratchCard.findMany({ where: { createdAt: { gte: since } }, select: { createdAt: true, coinAmount: true } }),
      prisma.walletTransaction.findMany({
        where: { type: 'REDEMPTION', timestamp: { gte: since } },
        select: { timestamp: true, coinsDelta: true },
      }),
    ]);

    // Daily series for the last 30 days (IST days).
    const days = [];
    for (let i = 29; i >= 0; i--) {
      days.push(dayKey(new Date(Date.now() - i * 24 * 60 * 60 * 1000)));
    }
    const series = Object.fromEntries(days.map((d) => [d, { date: d, cardsIssued: 0, coinsIssued: 0, coinsRedeemed: 0 }]));
    for (const c of recentCards) {
      const row = series[dayKey(c.createdAt)];
      if (row) {
        row.cardsIssued += 1;
        row.coinsIssued += c.coinAmount;
      }
    }
    for (const r of recentRedemptions) {
      const row = series[dayKey(r.timestamp)];
      if (row) row.coinsRedeemed += -r.coinsDelta;
    }

    const tiers = tierRows?.[0] || {};
    const pendingCoins = -(pendingAgg._sum.coinsDelta || 0);
    const paidCoins = -(paidAgg._sum.coinsDelta || 0);

    return {
      coins: {
        issued: issuedCoins,
        redeemed: -redeemedCoins,
        refunded: refundedCoins,
        adjusted: adjustedCoins,
        outstanding: outstandingCoins,
        outstandingRupees: coinsToRupees(outstandingCoins),
        // Coins sitting on unscratched cards (future liability).
        lockedInUnscratchedCards: unscratchedAgg._sum.coinAmount || 0,
      },
      payouts: {
        pendingCount: pendingAgg._count,
        pendingCoins,
        pendingRupees: coinsToRupees(pendingCoins),
        paidCount: paidAgg._count,
        paidRupees: coinsToRupees(paidCoins),
        failedCount,
      },
      cards: {
        total: cardsTotal,
        scratched: cardsScratched,
        unscratched: cardsTotal - cardsScratched,
        tierDistribution: {
          '10-49': Number(tiers.low || 0),
          '50-80': Number(tiers.mid || 0),
          '81-150': Number(tiers.high || 0),
        },
      },
      streaks: {
        activeDrivers: activeStreaks,
        cyclesCompletedToday: cyclesToday,
        driversOnFinalDay: onFinalDay,
      },
      daily: days.map((d) => series[d]),
    };
  });

// ------------------------------------------------------------- redemptions

export const listRedemptions = async ({ page = 1, limit = 20, status, search }) =>
  withDbTimeout(async () => {
    const where = {
      type: 'REDEMPTION',
      ...(status ? { payoutStatus: status } : {}),
      ...(search
        ? {
            OR: [
              userSearch(search),
              { payoutUpiId: { contains: search } },
              { payoutReference: { contains: search } },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.walletTransaction.count({ where }),
      prisma.walletTransaction.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        // Oldest pending first so the queue is worked in order.
        orderBy: status === 'PENDING' ? { timestamp: 'asc' } : { timestamp: 'desc' },
        include: { user: { select: USER_SELECT } },
      }),
    ]);
    return { redemptions: rows.map(formatAdminTx), pagination: pagination(page, limit, total) };
  });

/**
 * Marks a PENDING payout PAID (with the bank/UPI reference) or FAILED. A
 * FAILED payout refunds the coins to the driver's wallet in the same
 * transaction. Only PENDING payouts can move, so this is safe to retry.
 */
export const processRedemption = async (adminId, txId, { status, reference, note }, ipAddress) => {
  const result = await withDbTimeout(() =>
    prisma.$transaction(async (tx) => {
      const existing = await tx.walletTransaction.findUnique({ where: { id: txId } });
      if (!existing || existing.type !== 'REDEMPTION') throw new ApiError(404, 'Redemption not found');
      if (existing.payoutStatus !== 'PENDING') {
        throw new ApiError(409, `This payout is already ${String(existing.payoutStatus).toLowerCase()}.`);
      }

      const moved = await tx.walletTransaction.updateMany({
        where: { id: txId, payoutStatus: 'PENDING' },
        data: {
          payoutStatus: status,
          payoutReference: status === 'PAID' ? reference : null,
          payoutProcessedAt: new Date(),
          processedByAdminId: adminId,
          adminNote: note || null,
        },
      });
      if (moved.count === 0) throw new ApiError(409, 'This payout was just processed by someone else.');

      let refund = null;
      if (status === 'FAILED') {
        const coins = -existing.coinsDelta;
        refund = await tx.walletTransaction.create({
          data: {
            userId: existing.userId,
            coinsDelta: coins,
            rupeeEquivalent: coinsToRupees(coins),
            type: 'REDEMPTION_REFUND',
            description: 'Refund: payout could not be completed',
            refundOfTxId: existing.id,
            processedByAdminId: adminId,
            adminNote: note || null,
          },
        });
      }

      const updated = await tx.walletTransaction.findUnique({
        where: { id: txId },
        include: { user: { select: USER_SELECT } },
      });
      return { existing, updated, refund };
    })
  );

  const rupees = coinsToRupees(-result.existing.coinsDelta).toFixed(0);
  await logAdminActivity({
    adminId,
    action: status === 'PAID' ? 'REWARDS_PAYOUT_PAID' : 'REWARDS_PAYOUT_FAILED',
    entityType: 'WalletTransaction',
    entityId: txId,
    oldValues: { payoutStatus: 'PENDING' },
    newValues: { payoutStatus: status, reference: reference || null, note: note || null, refundTxId: result.refund?.id },
    ipAddress,
  });

  createNotification({
    userId: result.existing.userId,
    type: 'WALLET_UPDATE',
    title: status === 'PAID' ? 'Payout sent 🎉' : 'Payout failed',
    message:
      status === 'PAID'
        ? `₹${rupees} has been sent to ${result.existing.payoutUpiId}.`
        : `We couldn't send ₹${rupees} to ${result.existing.payoutUpiId}. The coins are back in your Wala Wallet.`,
    data: { route: '/wala-wallet', txId },
  }).catch((e) => console.warn('Wallet notification failed:', e.message));

  return {
    redemption: formatAdminTx(result.updated),
    refund: result.refund ? formatAdminTx(result.refund) : null,
    message: status === 'PAID' ? 'Payout marked as paid.' : 'Payout marked as failed and coins refunded.',
  };
};

// ------------------------------------------------------------- monitoring

export const listStreaks = async ({ page = 1, limit = 20, search, minStreak }) =>
  withDbTimeout(async () => {
    const where = { ...userSearch(search), ...(minStreak ? { currentStreak: { gte: minStreak } } : {}) };
    const [total, rows] = await Promise.all([
      prisma.driverStreak.count({ where }),
      prisma.driverStreak.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ currentStreak: 'desc' }, { updatedAt: 'desc' }],
        include: { user: { select: USER_SELECT } },
      }),
    ]);
    const today = dayKey();
    return {
      streaks: rows.map((s) => {
        const isToday = s.lastUpdatedDate === today;
        return {
          userId: s.userId,
          user: formatUser(s.user),
          currentStreak: s.currentStreak,
          target: STREAK_TARGET,
          todayUpCompleted: isToday && s.todayUpCompleted,
          todayDownCompleted: isToday && s.todayDownCompleted,
          lastUpdatedDate: s.lastUpdatedDate,
          updatedAt: s.updatedAt,
        };
      }),
      pagination: pagination(page, limit, total),
    };
  });

export const listScratchCards = async ({ page = 1, limit = 20, status, search }) =>
  withDbTimeout(async () => {
    const where = {
      ...(status === 'SCRATCHED' ? { isScratched: true } : status === 'UNSCRATCHED' ? { isScratched: false } : {}),
      ...userSearch(search),
    };
    const [total, rows] = await Promise.all([
      prisma.scratchCard.count({ where }),
      prisma.scratchCard.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { user: { select: USER_SELECT } },
      }),
    ]);
    return { scratchCards: rows.map(formatAdminCard), pagination: pagination(page, limit, total) };
  });

export const listTransactions = async ({ page = 1, limit = 20, type, search, userId }) =>
  withDbTimeout(async () => {
    const where = { ...(type ? { type } : {}), ...(userId ? { userId } : {}), ...userSearch(search) };
    const [total, rows] = await Promise.all([
      prisma.walletTransaction.count({ where }),
      prisma.walletTransaction.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { timestamp: 'desc' },
        include: { user: { select: USER_SELECT } },
      }),
    ]);
    return { transactions: rows.map(formatAdminTx), pagination: pagination(page, limit, total) };
  });

/** Everything about one driver's rewards, for the detail drawer. */
export const getUserRewards = async (userId) =>
  withDbTimeout(async () => {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: USER_SELECT });
    if (!user) throw new ApiError(404, 'User not found');
    const [coins, streak, cards, transactions] = await Promise.all([
      getBalance(prisma, userId),
      prisma.driverStreak.findUnique({ where: { userId } }),
      prisma.scratchCard.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 50 }),
      prisma.walletTransaction.findMany({ where: { userId }, orderBy: { timestamp: 'desc' }, take: 50 }),
    ]);
    const today = dayKey();
    return {
      user: formatUser(user),
      balance: formatBalance(coins),
      streak: streak
        ? {
            currentStreak: streak.currentStreak,
            target: STREAK_TARGET,
            todayUpCompleted: streak.lastUpdatedDate === today && streak.todayUpCompleted,
            todayDownCompleted: streak.lastUpdatedDate === today && streak.todayDownCompleted,
            lastUpdatedDate: streak.lastUpdatedDate,
          }
        : null,
      scratchCards: cards.map(formatAdminCard),
      transactions: transactions.map(formatAdminTx),
    };
  });

// ------------------------------------------------------------- adjustments

/** Manual +/- coin correction. Never lets a balance go below zero. */
export const createAdjustment = async (adminId, { userId, coins, reason }, ipAddress) => {
  const result = await withDbTimeout(() =>
    prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
      if (!user) throw new ApiError(404, 'User not found');

      // Same per-user lock the driver's redeem uses.
      await tx.driverStreak.upsert({ where: { userId }, create: { userId, lastUpdatedDate: dayKey() }, update: {} });
      await tx.$queryRaw`SELECT user_id FROM driver_streaks WHERE user_id = ${userId} FOR UPDATE`;

      const before = await getBalance(tx, userId);
      if (before + coins < 0) {
        throw new ApiError(400, `Adjustment would make the balance negative (current balance ${before}).`);
      }
      const row = await tx.walletTransaction.create({
        data: {
          userId,
          coinsDelta: coins,
          rupeeEquivalent: coinsToRupees(coins),
          type: 'ADMIN_ADJUSTMENT',
          description: coins > 0 ? 'Bonus from SharingWala' : 'Balance correction',
          processedByAdminId: adminId,
          adminNote: reason,
        },
        include: { user: { select: USER_SELECT } },
      });
      return { row, before, after: before + coins };
    })
  );

  await logAdminActivity({
    adminId,
    action: 'REWARDS_COIN_ADJUSTMENT',
    entityType: 'WalletTransaction',
    entityId: result.row.id,
    oldValues: { balance: result.before },
    newValues: { balance: result.after, coins, reason, userId },
    ipAddress,
  });

  if (coins > 0) {
    createNotification({
      userId,
      type: 'WALLET_UPDATE',
      title: 'Wala Coins added',
      message: `${coins} Wala Coins were added to your wallet.`,
      data: { route: '/wala-wallet' },
    }).catch((e) => console.warn('Wallet notification failed:', e.message));
  }

  return {
    transaction: formatAdminTx(result.row),
    balance: formatBalance(result.after),
    message: `Adjusted ${coins > 0 ? '+' : ''}${coins} coins. New balance ${result.after}.`,
  };
};
