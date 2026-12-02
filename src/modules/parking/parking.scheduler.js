/**
 * Parking session timer: once a minute it
 *   1. fills in endAt on bookings made before that column existed,
 *   2. reminds drivers 10 minutes before their parking ends, with how much
 *      longer they can stay and at what rate (tapping it opens Extend),
 *   3. completes sessions whose time is over and tells the driver and the host.
 *
 * Each booking is claimed with a conditional update before anything is sent,
 * so a reminder goes out once even with several server processes running.
 */
import { prisma, isDbConnected } from '../../config/db.js';
import { createNotification } from '../notification/notification.service.js';
import { bookingEnd, maxExtensionHours } from './parking.service.js';

export const REMINDER_LEAD_MINUTES = 10;
const SWEEP_INTERVAL_MS = 60 * 1000;
const BATCH = 200;
const STALE_END_MS = 30 * 60 * 1000;

const money = (n) => `₹${Number(n).toFixed(Number.isInteger(Number(n)) ? 0 : 2)}`;

const send = (payload) =>
  createNotification(payload).catch((err) =>
    console.warn('[ParkingScheduler] Notification failed:', err.message)
  );

const backfillEndAt = async () => {
  const missing = await prisma.parkingBooking.findMany({
    where: { endAt: null },
    select: { id: true, bookingDate: true, durationHours: true, endAt: true },
    take: BATCH,
  });
  for (const b of missing) {
    await prisma.parkingBooking.update({ where: { id: b.id }, data: { endAt: bookingEnd(b) } });
  }
};

const sendEndingReminders = async (now) => {
  const soon = await prisma.parkingBooking.findMany({
    where: {
      status: 'CONFIRMED',
      reminderSentAt: null,
      endAt: { gt: now, lte: new Date(now.getTime() + REMINDER_LEAD_MINUTES * 60 * 1000) },
    },
    include: { slot: { select: { title: true } } },
    take: BATCH,
  });

  for (const b of soon) {
    // Claim it: only the process whose update matches sends the reminder. The
    // endAt condition skips a booking that was extended since it was read.
    const claimed = await prisma.parkingBooking.updateMany({
      where: { id: b.id, status: 'CONFIRMED', reminderSentAt: null, endAt: b.endAt },
      data: { reminderSentAt: now },
    });
    if (claimed.count !== 1) continue;

    const minutesLeft = Math.max(1, Math.round((new Date(b.endAt).getTime() - now.getTime()) / 60000));
    const { maxHours } = await maxExtensionHours(prisma, b);
    const place = b.slot?.title || 'your parking space';
    const message =
      maxHours > 0
        ? `Your parking at ${place} ends in ${minutesLeft} min. Need more time? Extend by up to ${maxHours} hr at ${money(b.pricePerHour)}/hr.`
        : `Your parking at ${place} ends in ${minutesLeft} min. The space is booked right after you, so please move your vehicle on time.`;

    await send({
      userId: b.userId,
      type: 'PARKING_REMINDER',
      title: `Parking ends in ${minutesLeft} min`,
      message,
      data: {
        route: '/parking/my',
        bookingId: b.id,
        action: maxHours > 0 ? 'extend' : 'view',
        maxExtendHours: String(maxHours),
        endAt: new Date(b.endAt).toISOString(),
      },
    });
  }
};

const completeEndedSessions = async (now) => {
  const ended = await prisma.parkingBooking.findMany({
    where: { status: 'CONFIRMED', endAt: { lte: now } },
    include: {
      slot: { select: { title: true, ownerId: true } },
      user: { select: { displayName: true } },
    },
    take: BATCH,
  });

  for (const b of ended) {
    const claimed = await prisma.parkingBooking.updateMany({
      where: { id: b.id, status: 'CONFIRMED', endAt: { lte: now } },
      data: { status: 'COMPLETED' },
    });
    if (claimed.count !== 1) continue;

    // Sessions that ended long ago (bookings made before this timer existed,
    // or a long server outage) are closed quietly instead of sending stale alerts.
    if (now.getTime() - new Date(b.endAt).getTime() > STALE_END_MS) continue;

    const place = b.slot?.title || 'your parking space';
    await send({
      userId: b.userId,
      type: 'PARKING_UPDATE',
      title: 'Parking time is over',
      message: `Your parking at ${place} has ended. Total: ${money(b.totalAmount)}${
        b.extendedHours > 0 ? ` (incl. ${b.extendedHours} hr extension)` : ''
      }.`,
      data: { route: '/parking/my', bookingId: b.id, tab: 'history' },
    });
    if (b.slot?.ownerId) {
      await send({
        userId: b.slot.ownerId,
        type: 'PARKING_UPDATE',
        title: 'Parking session completed',
        message: `${b.user?.displayName || 'The driver'}'s parking at ${place} is complete (${money(b.totalAmount)}). The space is free again.`,
        data: { route: '/parking/my', bookingId: b.id, slotId: b.slotId, tab: 'spaces' },
      });
    }
  }
};

let running = false;

/** One pass of the timer. Exported for tests and manual runs. */
export const runParkingSweep = async (now = new Date()) => {
  if (running || !isDbConnected) return;
  running = true;
  try {
    await backfillEndAt();
    await sendEndingReminders(now);
    await completeEndedSessions(now);
  } catch (err) {
    console.warn('[ParkingScheduler] Sweep failed:', err.message);
  } finally {
    running = false;
  }
};

let timer = null;

export const startParkingScheduler = () => {
  if (timer) return;
  setTimeout(() => runParkingSweep(), 5000).unref?.();
  timer = setInterval(() => runParkingSweep(), SWEEP_INTERVAL_MS);
  timer.unref?.();
  console.log(`🅿️  Parking timer running (reminders ${REMINDER_LEAD_MINUTES} min before end)`);
};

export const stopParkingScheduler = () => {
  if (timer) clearInterval(timer);
  timer = null;
};
