import crypto from 'crypto';
import { prisma, withDbTimeout } from '../../config/db.js';
import { ApiError } from '../../utils/apiError.js';
import { haversineDistanceKm } from '../../utils/polyline.js';

/**
 * Driver Rewards: 5-Day "Up & Down" streak, scratch cards and the Wala Wallet.
 *
 * A streak day counts only when the driver completes, on the same IST
 * calendar day, an Up leg (A -> B) and a Down leg (B -> back near A), each
 * with at least one passenger whose booking was completed. Each completed day
 * unlocks one scratch card whose coin amount is decided here, on the server,
 * when the card is created. Completing Day 5 resets the 5-day streak cycle.
 */

export const STREAK_TARGET = 5;
export const RETURN_RADIUS_KM = 5; // Down leg must end within 5 km of Up origin
export const COINS_PER_RUPEE = 10; // 1,000 coins = Rs.100
export const REDEMPTION_MILESTONE = 1000;
const TIME_ZONE = 'Asia/Kolkata';

// ---------------------------------------------------------------- helpers

/** YYYY-MM-DD of `date` in IST. */
export const dayKey = (date = new Date()) =>
  date.toLocaleDateString('en-CA', { timeZone: TIME_ZONE });

const previousDayKey = (key) => {
  const d = new Date(`${key}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

export const coinsToRupees = (coins) => Math.round((coins / COINS_PER_RUPEE) * 100) / 100;

/**
 * Weighted coin draw, using a CSPRNG:
 *  80% -> 10..49, 15% -> 50..80, 5% -> 81..150 (inclusive).
 */
export const generateCoinAmount = (rand = crypto.randomInt) => {
  const roll = rand(0, 100); // 0..99
  if (roll < 80) return rand(10, 50);
  if (roll < 95) return rand(50, 81);
  return rand(81, 151);
};

const num = (v) => (v === null || v === undefined ? null : Number(v));

/**
 * Applies the midnight rollover in memory. A streak survives into a new day
 * only if the previous recorded day was yesterday and both legs were done.
 */
const rollOver = (streak, today) => {
  if (!streak.lastUpdatedDate || streak.lastUpdatedDate === today) return streak;
  const keptStreak =
    streak.lastUpdatedDate === previousDayKey(today) &&
    streak.todayUpCompleted &&
    streak.todayDownCompleted;
  return {
    ...streak,
    currentStreak: keptStreak ? streak.currentStreak : 0,
    todayUpCompleted: false,
    todayDownCompleted: false,
    upOriginLat: null,
    upOriginLng: null,
    upDestLat: null,
    upDestLng: null,
    upRideId: null,
    downRideId: null,
    lastUpdatedDate: today,
  };
};

const STREAK_FIELDS = [
  'currentStreak', 'todayUpCompleted', 'todayDownCompleted', 'upOriginLat', 'upOriginLng',
  'upDestLat', 'upDestLng', 'upRideId', 'downRideId', 'lastUpdatedDate',
];
const pickStreakData = (s) => Object.fromEntries(STREAK_FIELDS.map((k) => [k, s[k]]));

const formatStreak = (s) => ({
  currentStreak: s.currentStreak,
  target: STREAK_TARGET,
  todayUpCompleted: s.todayUpCompleted,
  todayDownCompleted: s.todayDownCompleted,
  // The day that completing today's cycle would lock in.
  nextDay: s.todayUpCompleted && s.todayDownCompleted ? s.currentStreak : s.currentStreak + 1,
  upOriginCoords: s.upOriginLat != null ? { lat: num(s.upOriginLat), lng: num(s.upOriginLng) } : null,
  upDestCoords: s.upDestLat != null ? { lat: num(s.upDestLat), lng: num(s.upDestLng) } : null,
  lastUpdatedDate: s.lastUpdatedDate,
  maxCoins: 150,
});

export const formatCard = (c) => ({
  cardId: c.id,
  isScratched: c.isScratched,
  coinAmount: c.coinAmount,
  rupeeEquivalent: coinsToRupees(c.coinAmount),
  createdAt: c.createdAt,
  scratchedAt: c.scratchedAt,
});

const formatTx = (t) => ({
  txId: t.id,
  coinsDelta: t.coinsDelta,
  rupeeEquivalent: Number(t.rupeeEquivalent),
  type: t.type,
  description: t.description,
  payoutStatus: t.payoutStatus ?? null,
  timestamp: t.timestamp,
});

// ------------------------------------------------------ trip-completion hook

/**
 * Called after a driver's ride moves to COMPLETED. Decides whether the ride
 * is today's Up or Down leg, updates the streak and, on the 5th day's Down
 * leg, issues a scratch card. Returns a summary for the API response, or
 * null when the ride does not count (no completed passenger).
 */
export const processTripCompletion = async (userId, ride) => {
  const completedPassengers = await prisma.booking.count({
    where: { rideId: ride.id, status: 'COMPLETED' },
  });
  if (completedPassengers < 1) return null;

  const start = { lat: Number(ride.startLat), lng: Number(ride.startLng) };
  const end = { lat: Number(ride.endLat), lng: Number(ride.endLng) };
  const today = dayKey(new Date());

  return prisma.$transaction(async (tx) => {
    await tx.driverStreak.upsert({
      where: { userId },
      create: { userId, lastUpdatedDate: today },
      update: {},
    });
    // Serialise concurrent completions for the same driver.
    await tx.$queryRaw`SELECT user_id FROM driver_streaks WHERE user_id = ${userId} FOR UPDATE`;
    const stored = await tx.driverStreak.findUnique({ where: { userId } });
    let s = rollOver(stored, today);

    if (s.upRideId === ride.id || s.downRideId === ride.id) {
      return { leg: null, streak: formatStreak(s), scratchCard: null };
    }

    let leg = null;
    let scratchCard = null;

    if (s.todayUpCompleted && s.todayDownCompleted) {
      // Today's cycle is already locked in; extra rides don't change it.
      leg = null;
    } else if (s.todayUpCompleted) {
      const returnsHome =
        haversineDistanceKm(end.lat, end.lng, num(s.upOriginLat), num(s.upOriginLng)) <= RETURN_RADIUS_KM &&
        haversineDistanceKm(start.lat, start.lng, num(s.upDestLat), num(s.upDestLng)) <= RETURN_RADIUS_KM;
      if (returnsHome) {
        leg = 'DOWN';
        s = { ...s, todayDownCompleted: true, downRideId: ride.id, currentStreak: s.currentStreak + 1 };
        const card = await tx.scratchCard.create({
          data: { userId, coinAmount: generateCoinAmount(), sourceRideId: ride.id },
        });
        scratchCard = formatCard(card);
        if (s.currentStreak >= STREAK_TARGET) {
          s = { ...s, currentStreak: 0 };
        }
      } else {
        // Not a return trip: treat it as a fresh Up leg for today.
        leg = 'UP';
        s = {
          ...s, upOriginLat: start.lat, upOriginLng: start.lng,
          upDestLat: end.lat, upDestLng: end.lng, upRideId: ride.id,
        };
      }
    } else {
      leg = 'UP';
      s = {
        ...s, todayUpCompleted: true, upOriginLat: start.lat, upOriginLng: start.lng,
        upDestLat: end.lat, upDestLng: end.lng, upRideId: ride.id,
      };
    }

    const saved = await tx.driverStreak.update({ where: { userId }, data: pickStreakData(s) });
    return {
      leg,
      streak: formatStreak(saved),
      scratchCard,
      completedCycle: leg === 'DOWN',
    };
  });
};

// -------------------------------------------------------------- read APIs

export const getStreak = async (userId) =>
  withDbTimeout(async () => {
    const stored = await prisma.driverStreak.findUnique({ where: { userId } });
    if (!stored) {
      return formatStreak({
        currentStreak: 0, todayUpCompleted: false, todayDownCompleted: false, lastUpdatedDate: dayKey(),
      });
    }
    const today = dayKey();
    const s = rollOver(stored, today);
    if (s !== stored) {
      await prisma.driverStreak.update({ where: { userId }, data: pickStreakData(s) });
    }
    const pendingCard = await prisma.scratchCard.findFirst({
      where: { userId, isScratched: false },
      orderBy: { createdAt: 'desc' },
    });
    return { ...formatStreak(s), pendingScratchCard: pendingCard ? formatCard(pendingCard) : null };
  });

export const getBalance = async (client, userId) => {
  const agg = await client.walletTransaction.aggregate({ where: { userId }, _sum: { coinsDelta: true } });
  return agg._sum.coinsDelta || 0;
};

export const formatBalance = (coins) => ({
  coins,
  rupees: coinsToRupees(coins),
  milestone: REDEMPTION_MILESTONE,
  coinsToNextMilestone: REDEMPTION_MILESTONE - (coins % REDEMPTION_MILESTONE),
  milestoneProgress: (coins % REDEMPTION_MILESTONE) / REDEMPTION_MILESTONE,
});

export const getWallet = async (userId, type = 'all') =>
  withDbTimeout(async () => {
    const normalizedType = String(type || 'all').trim().toLowerCase();
    const txWhere = { userId };
    if (normalizedType === 'earned') {
      txWhere.coinsDelta = { gt: 0 };
    } else if (normalizedType === 'redeemed' || normalizedType === 'spent') {
      txWhere.coinsDelta = { lt: 0 };
    }

    const [coins, cards, transactions, earnedAgg, redeemedAgg] = await Promise.all([
      getBalance(prisma, userId),
      prisma.scratchCard.findMany({
        where: { userId },
        orderBy: [{ isScratched: 'asc' }, { createdAt: 'desc' }],
        take: 100,
      }),
      prisma.walletTransaction.findMany({
        where: txWhere,
        orderBy: { timestamp: 'desc' },
        take: 100,
      }),
      prisma.walletTransaction.aggregate({
        where: { userId, coinsDelta: { gt: 0 } },
        _sum: { coinsDelta: true },
      }),
      prisma.walletTransaction.aggregate({
        where: { userId, type: 'REDEMPTION' },
        _sum: { coinsDelta: true },
      }),
    ]);
    return {
      balance: formatBalance(coins),
      stats: {
        earnedCoins: earnedAgg._sum.coinsDelta || 0,
        redeemedCoins: Math.abs(redeemedAgg._sum.coinsDelta || 0),
        cardsWon: cards.length,
      },
      scratchCards: cards.map(formatCard),
      transactions: transactions.map(formatTx),
    };
  });

// --------------------------------------------------------------- redemption

/**
 * Redeems coins in whole ₹100 (1,000-coin) blocks to a UPI ID. Writes a
 * negative REDEMPTION ledger entry with payoutStatus PENDING; the actual
 * payout is made by finance/admin, who mark it PAID or FAILED (a FAILED
 * payout should be refunded with a positive entry).
 */
export const redeemCoins = async (userId, { coins, upiId }) => {
  if (!Number.isInteger(coins) || coins < REDEMPTION_MILESTONE || coins % REDEMPTION_MILESTONE !== 0) {
    throw new ApiError(400, `Coins must be a multiple of ${REDEMPTION_MILESTONE}.`);
  }
  return withDbTimeout(() =>
    prisma.$transaction(async (tx) => {
      // Per-user lock so two redeem taps can't both spend the same balance.
      await tx.driverStreak.upsert({ where: { userId }, create: { userId, lastUpdatedDate: dayKey() }, update: {} });
      await tx.$queryRaw`SELECT user_id FROM driver_streaks WHERE user_id = ${userId} FOR UPDATE`;

      const available = await getBalance(tx, userId);
      if (coins > available) {
        throw new ApiError(400, `Not enough Wala Coins. You have ${available}, need ${coins}.`);
      }
      const rupees = coinsToRupees(coins);
      const txRow = await tx.walletTransaction.create({
        data: {
          userId,
          coinsDelta: -coins,
          rupeeEquivalent: -rupees,
          type: 'REDEMPTION',
          description: `Redeemed ₹${rupees.toFixed(0)} to UPI`,
          payoutUpiId: upiId,
          payoutStatus: 'PENDING',
        },
      });
      const balance = await getBalance(tx, userId);
      return {
        transaction: formatTx(txRow),
        balance: formatBalance(balance),
        message: `₹${rupees.toFixed(0)} redemption requested. It will be sent to ${upiId} shortly.`,
      };
    })
  );
};

// ----------------------------------------------------------------- scratch

/** Reveals a card and credits its coins exactly once. Safe to retry. */
export const scratchCard = async (userId, cardId) =>
  withDbTimeout(() =>
    prisma.$transaction(async (tx) => {
      const card = await tx.scratchCard.findFirst({ where: { id: cardId, userId } });
      if (!card) throw new ApiError(404, 'Scratch card not found');

      if (!card.isScratched) {
        const moved = await tx.scratchCard.updateMany({
          where: { id: cardId, userId, isScratched: false },
          data: { isScratched: true, scratchedAt: new Date() },
        });
        if (moved.count === 1) {
          const existingTx = await tx.walletTransaction.findUnique({
            where: { scratchCardId: card.id },
          });
          if (!existingTx) {
            await tx.walletTransaction.create({
              data: {
                userId,
                coinsDelta: card.coinAmount,
                rupeeEquivalent: coinsToRupees(card.coinAmount),
                type: 'STREAK_REWARD',
                description: '5-Day Streak Scratch Card',
                scratchCardId: card.id,
              },
            });
          }
        }
      }

      const updated = await tx.scratchCard.findUnique({ where: { id: cardId } });
      const coins = await getBalance(tx, userId);
      return {
        card: formatCard(updated),
        balance: formatBalance(coins),
        message: `You won ${updated.coinAmount} Wala Coins! (Worth ₹${coinsToRupees(updated.coinAmount).toFixed(2)})`,
      };
    })
  );

// --------------------------------------------------------------- saved UPIs

const formatUpi = (u) => ({
  id: u.id,
  upiId: u.upiId,
  label: u.label || null,
  isDefault: Boolean(u.isDefault),
  createdAt: u.createdAt,
  updatedAt: u.updatedAt,
});

export const getSavedUpis = async (userId) =>
  withDbTimeout(async () => {
    const items = await prisma.savedUpi.findMany({
      where: { userId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
    return { upis: items.map(formatUpi) };
  });

export const createSavedUpi = async (userId, { upiId, label, isDefault }) =>
  withDbTimeout(() =>
    prisma.$transaction(async (tx) => {
      const normalized = String(upiId || '').trim().toLowerCase();
      const existingCount = await tx.savedUpi.count({ where: { userId } });
      const duplicate = await tx.savedUpi.findUnique({
        where: { userId_upiId: { userId, upiId: normalized } },
      });
      if (duplicate) {
        throw new ApiError(409, 'This UPI ID is already saved.');
      }

      const makeDefault = Boolean(isDefault) || existingCount === 0;
      if (makeDefault) {
        await tx.savedUpi.updateMany({
          where: { userId, isDefault: true },
          data: { isDefault: false },
        });
      }

      const created = await tx.savedUpi.create({
        data: {
          userId,
          upiId: normalized,
          label: label ? String(label).trim() : null,
          isDefault: makeDefault,
        },
      });
      return { upi: formatUpi(created), message: 'UPI ID saved successfully' };
    })
  );

export const updateSavedUpi = async (userId, id, { upiId, label, isDefault }) =>
  withDbTimeout(() =>
    prisma.$transaction(async (tx) => {
      const existing = await tx.savedUpi.findFirst({ where: { id, userId } });
      if (!existing) throw new ApiError(404, 'Saved UPI ID not found.');

      const data = {};
      if (upiId !== undefined) {
        const normalized = String(upiId).trim().toLowerCase();
        if (normalized !== existing.upiId) {
          const duplicate = await tx.savedUpi.findUnique({
            where: { userId_upiId: { userId, upiId: normalized } },
          });
          if (duplicate) {
            throw new ApiError(409, 'This UPI ID is already saved.');
          }
        }
        data.upiId = normalized;
      }
      if (label !== undefined) {
        data.label = label ? String(label).trim() : null;
      }
      if (isDefault === true) {
        await tx.savedUpi.updateMany({
          where: { userId, isDefault: true },
          data: { isDefault: false },
        });
        data.isDefault = true;
      } else if (isDefault === false) {
        data.isDefault = false;
      }

      if (Object.keys(data).length === 0) {
        throw new ApiError(400, 'No fields provided to update.');
      }

      const updated = await tx.savedUpi.update({
        where: { id },
        data,
      });
      return { upi: formatUpi(updated), message: 'UPI ID updated successfully' };
    })
  );

export const deleteSavedUpi = async (userId, id) =>
  withDbTimeout(() =>
    prisma.$transaction(async (tx) => {
      const existing = await tx.savedUpi.findFirst({ where: { id, userId } });
      if (!existing) throw new ApiError(404, 'Saved UPI ID not found.');

      await tx.savedUpi.delete({ where: { id } });

      if (existing.isDefault) {
        const next = await tx.savedUpi.findFirst({
          where: { userId },
          orderBy: { createdAt: 'desc' },
        });
        if (next) {
          await tx.savedUpi.update({
            where: { id: next.id },
            data: { isDefault: true },
          });
        }
      }
      return { id, message: 'UPI ID removed' };
    })
  );
