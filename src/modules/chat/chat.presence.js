/**
 * In-memory real-time presence and message delivery tracking for chat.
 * Shared cleanly between chat.socket.js and chat.service.js without circular imports.
 */

export const onlineUsers = new Map(); // userId -> Set<socketId>
export const userLastSeen = new Map(); // userId -> ISO string
export const userLastDeliveredAt = new Map(); // userId -> epoch ms

export const isUserOnline = (userId) => {
  if (!userId) return false;
  const set = onlineUsers.get(userId);
  return Boolean(set && set.size > 0);
};

export const getUserLastSeen = (userId) => {
  if (!userId) return null;
  return userLastSeen.get(userId) || null;
};

export const getUserLastSeenMs = (userId) => {
  const iso = getUserLastSeen(userId);
  if (!iso) return 0;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : 0;
};

export const markUserDelivered = (userId, timestampMs = Date.now()) => {
  if (!userId) return;
  const prev = userLastDeliveredAt.get(userId) || 0;
  if (timestampMs > prev) {
    userLastDeliveredAt.set(userId, timestampMs);
  }
};

export const getUserLastDeliveredMs = (userId) => {
  if (!userId) return 0;
  return userLastDeliveredAt.get(userId) || 0;
};
