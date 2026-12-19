import { initializeApp, cert } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { prisma } from './db.js';
import { isDeadVoipToken, isVoipConfigured, sendVoipPush } from './apns.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serviceAccountPath = path.join(__dirname, 'firebase-service-account.json');

let firebaseApp = null;
const userFcmTokens = new Map();
const tokenStorePath = path.join(__dirname, 'fcm_tokens.json');

const loadTokens = () => {
  try {
    if (fs.existsSync(tokenStorePath)) {
      const data = JSON.parse(fs.readFileSync(tokenStorePath, 'utf8'));
      for (const [userId, tokens] of Object.entries(data)) {
        userFcmTokens.set(userId, new Set(Array.isArray(tokens) ? tokens : [tokens]));
      }
    }
  } catch (_) {}
};

let saveTokensInFlight = false;
let saveTokensQueued = false;
const saveTokens = () => {
  if (saveTokensInFlight) {
    saveTokensQueued = true;
    return;
  }
  saveTokensInFlight = true;
  const obj = {};
  for (const [userId, set] of userFcmTokens.entries()) {
    obj[userId] = Array.from(set);
  }
  fs.promises
    .writeFile(tokenStorePath, JSON.stringify(obj, null, 2))
    .catch(() => {})
    .finally(() => {
      saveTokensInFlight = false;
      if (saveTokensQueued) {
        saveTokensQueued = false;
        saveTokens();
      }
    });
};

loadTokens();

try {
  let serviceAccount = null;
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    try {
      serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    } catch (_) {}
  }

  if (!serviceAccount && fs.existsSync(serviceAccountPath)) {
    serviceAccount = JSON.parse(fs.readFileSync(serviceAccountPath, 'utf8'));
  }

  if (serviceAccount) {
    firebaseApp = initializeApp({
      credential: cert(serviceAccount),
    });
    console.log('🔥 [Firebase Admin] Initialized successfully for project:', serviceAccount.project_id);
  } else {
    console.warn('⚠️ [Firebase Admin] Service account not found in env FIREBASE_SERVICE_ACCOUNT or file:', serviceAccountPath);
  }
} catch (e) {
  console.error('❌ [Firebase Admin] Initialization failed:', e.message);
}

export const registerUserFcmToken = async (userId, fcmToken, deviceType = 'ANDROID') => {
  if (!userId || !fcmToken) return;
  // Website (browser) push tokens live only in the database, tagged WEB, so they
  // never receive app-only pushes such as calls (see getDeliverableTokens).
  if (String(deviceType).toUpperCase() === 'WEB') {
    try {
      await prisma.userDevice.upsert({
        where: { deviceToken: fcmToken },
        update: { userId, deviceType: 'WEB', appVersion: 'WEB_PUSH', lastActiveAt: new Date() },
        create: { userId, deviceToken: fcmToken, deviceType: 'WEB', appVersion: 'WEB_PUSH', lastActiveAt: new Date() },
      });
      console.log(`🌐 [FCM] Registered web push token for user ${userId}`);
    } catch (err) {
      console.warn('⚠️ [FCM] web token upsert warning:', err.message);
      throw err;
    }
    return;
  }
  // A device token belongs to exactly one account. If another account used
  // this phone before, stop sending that account's calls/pushes here.
  for (const [otherUserId, set] of userFcmTokens.entries()) {
    if (otherUserId !== userId && set.delete(fcmToken) && set.size === 0) {
      userFcmTokens.delete(otherUserId);
    }
  }
  if (!userFcmTokens.has(userId)) {
    userFcmTokens.set(userId, new Set());
  }
  userFcmTokens.get(userId).add(fcmToken);
  saveTokens();
  console.log(`📱 [FCM] Registered token for user ${userId}`);

  // Persist to userDevice in database
  try {
    await prisma.userDevice.upsert({
      where: { deviceToken: fcmToken },
      update: {
        userId,
        appVersion: 'FCM_TOKEN',
        lastActiveAt: new Date(),
      },
      create: {
        userId,
        deviceToken: fcmToken,
        deviceType: 'ANDROID',
        appVersion: 'FCM_TOKEN',
        lastActiveAt: new Date(),
      },
    });
  } catch (err) {
    console.warn('⚠️ [FCM] userDevice upsert warning:', err.message);
  }
};

export const getUserFcmTokens = (userId) => {
  const set = userFcmTokens.get(userId);
  return set ? Array.from(set) : [];
};

// iOS PushKit tokens live in userDevice as "voip:<environment>:<hex>". The ':'
// keeps them out of device-session checks and clears them on logout like FCM.
const VOIP_PREFIX = 'voip:';

export const registerUserVoipToken = async (userId, token, environment) => {
  const hex = String(token || '').toLowerCase();
  if (!userId || !/^[0-9a-f]{64,160}$/.test(hex)) return false;
  const envName = environment === 'sandbox' ? 'sandbox' : 'production';
  const deviceToken = `${VOIP_PREFIX}${envName}:${hex}`;
  const data = { userId, deviceType: 'IOS', appVersion: 'VOIP_TOKEN', lastActiveAt: new Date() };
  await prisma.userDevice.upsert({
    where: { deviceToken },
    update: data,
    create: { ...data, deviceToken },
  });
  // Single-device policy: only the newest iPhone rings, and a phone rings for
  // only one account.
  await prisma.userDevice.deleteMany({
    where: {
      AND: [
        { deviceToken: { startsWith: VOIP_PREFIX } },
        { deviceToken: { not: deviceToken } },
        { OR: [{ userId }, { deviceToken: { endsWith: `:${hex}` } }] },
      ],
    },
  });
  console.log(`📱 [APNs] Registered VoIP token for user ${userId} (${envName})`);
  return true;
};

/** Sends a VoIP push to the user's iPhone. True if Apple accepted it. */
const sendVoipToUser = async (userId, data, expiresAtMs) => {
  if (!isVoipConfigured()) return false;
  let devices = [];
  try {
    devices = await prisma.userDevice.findMany({
      where: { userId, deviceToken: { startsWith: VOIP_PREFIX } },
      select: { deviceToken: true },
    });
  } catch (_) {}
  const results = await Promise.all(
    devices.map(async ({ deviceToken }) => {
      const [, environment, token] = deviceToken.split(':');
      const result = await sendVoipPush({ token, environment, data, expiresAtMs });
      if (!result.ok) {
        console.warn(`⚠️ [APNs] VoIP push to ${userId} failed (${result.status} ${result.reason})`);
        if (isDeadVoipToken(result)) {
          await prisma.userDevice.deleteMany({ where: { deviceToken } }).catch(() => {});
        }
      }
      return result.ok;
    })
  );
  return results.includes(true);
};

/** Stops a killed iPhone that is still ringing for a cancelled call. */
export const sendVoipCallEnded = async ({ recipientUserId, callerId, callId, endedAt }) =>
  sendVoipToUser(
    recipientUserId,
    { type: 'CALL_ENDED', callerId: String(callerId), callId: String(callId || ''), endedAt: String(endedAt) },
    Date.now() + 30 * 1000
  );

/**
 * All push tokens for a user: in-memory cache + database. FCM tokens contain
 * ':'; other userDevice rows are hardware device IDs used for session control.
 */
const getDeliverableTokens = async (userId) => {
  const tokens = new Set(getUserFcmTokens(userId));
  try {
    const devices = await prisma.userDevice.findMany({
      where: { userId, deviceToken: { contains: ':' }, deviceType: { not: 'WEB' } },
      select: { deviceToken: true },
    });
    devices.forEach((d) => {
      if (d.deviceToken && !d.deviceToken.startsWith(VOIP_PREFIX)) tokens.add(d.deviceToken);
    });
  } catch (_) {}
  return Array.from(tokens);
};

const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

/** Forget a token FCM says is dead (app uninstalled / token rotated). */
const pruneDeadToken = async (userId, token) => {
  const set = userFcmTokens.get(userId);
  if (set?.delete(token)) {
    if (set.size === 0) userFcmTokens.delete(userId);
    saveTokens();
  }
  try {
    await prisma.userDevice.deleteMany({ where: { deviceToken: token } });
  } catch (_) {}
};

const handleSendResults = (results, tokens, userId, label) => {
  let successCount = 0;
  results.forEach((res, index) => {
    if (res.status === 'fulfilled') {
      successCount++;
      console.log(`✅ [FCM] ${label} sent to ${userId} (msgId=${res.value})`);
    } else {
      console.warn(`⚠️ [FCM] ${label} delivery failed (${res.reason?.code || 'unknown'}): ${res.reason?.message}`);
      if (DEAD_TOKEN_CODES.has(res.reason?.code)) {
        pruneDeadToken(userId, tokens[index]);
      }
    }
  });
  return successCount;
};

/** Website push tokens for a user (browser notifications). */
const getWebPushTokens = async (userId) => {
  try {
    const rows = await prisma.userDevice.findMany({
      where: { userId, deviceType: 'WEB', appVersion: 'WEB_PUSH' },
      select: { deviceToken: true },
    });
    return rows.map((r) => r.deviceToken);
  } catch (_) {
    return [];
  }
};

/** Forget one push token of this user (e.g. the website turning its alerts off). */
export const unregisterFcmToken = async (userId, fcmToken) => {
  if (!userId || !fcmToken) return;
  const set = userFcmTokens.get(userId);
  if (set?.delete(fcmToken)) {
    if (set.size === 0) userFcmTokens.delete(userId);
    saveTokens();
  }
  try {
    await prisma.userDevice.deleteMany({ where: { userId, deviceToken: fcmToken } });
  } catch (err) {
    console.warn('⚠️ [FCM] Failed to remove token:', err.message);
  }
};

/** Stop all app pushes to this user (call on app logout). Website alerts are separate. */
export const unregisterUserFcmTokens = async (userId) => {
  if (!userId) return;
  if (userFcmTokens.delete(userId)) saveTokens();
  try {
    await prisma.userDevice.deleteMany({
      where: { userId, deviceToken: { contains: ':' }, deviceType: { not: 'WEB' } },
    });
  } catch (err) {
    console.warn('⚠️ [FCM] Failed to clear tokens on logout:', err.message);
  }
};

/**
 * Resolves a push recipient identifier (User ID, DriverProfile ID, or
 * conversation ID like direct_u1_u2 / trip_...) to a concrete User ID.
 */
const resolvePushUserId = async (recipientUserId, excludeUserId = null) => {
  let targetUserId = recipientUserId;
  if (!targetUserId) return targetUserId;
  try {
    const dp = await prisma.driverProfile.findUnique({
      where: { id: targetUserId },
      select: { userId: true },
    });
    if (dp?.userId) targetUserId = dp.userId;
  } catch (_) {}

  if (
    targetUserId &&
    (targetUserId.startsWith('direct_') ||
      targetUserId.startsWith('trip_') ||
      targetUserId.startsWith('cm'))
  ) {
    try {
      if (targetUserId.startsWith('direct_')) {
        const raw = targetUserId.replace('direct_', '');
        const parts = raw.split('_').filter(Boolean);
        const other = parts.find((p) => p !== excludeUserId);
        if (other) targetUserId = other;
      } else {
        const conv = await prisma.conversation.findUnique({
          where: { id: targetUserId },
          include: { participants: { select: { userId: true } } },
        });
        if (conv?.participants) {
          const other = conv.participants.find((p) => p.userId !== excludeUserId);
          if (other?.userId) targetUserId = other.userId;
        }
      }
    } catch (_) {}
  }
  return targetUserId;
};

/** How long a call rings before the caller's app gives up (matches the app's 35s timeout). */
export const CALL_RING_WINDOW_MS = 35 * 1000;

/**
 * Send High-Priority Incoming Call Push Notification
 * Wakes up device in background/killed/locked state and triggers the full-screen IncomingCallScreen
 */
export const sendIncomingCallPush = async ({
  recipientUserId,
  callerId,
  callerName,
  callerAvatar,
  callType = 'AUDIO',
  conversationId,
  callStartedAt, // ms epoch when the caller started dialing (retries keep the original)
  callId,
  attempt = 1,
}) => {
  // The caller gives up after CALL_RING_WINDOW_MS. A push delivered after that
  // would ring a call that no longer exists, so FCM must drop it instead.
  const startedAt = Number(callStartedAt) || Date.now();
  const remainingMs = CALL_RING_WINDOW_MS - (Date.now() - startedAt);
  if (remainingMs < 3000) {
    console.log(`ℹ️ [FCM] Skipping call push attempt ${attempt}: ring window is over`);
    return false;
  }

  const targetUserId = await resolvePushUserId(recipientUserId, callerId);

  const payloadData = {
    type: 'CALL_INCOMING',
    callId: String(callId || ''),
    callerId: String(callerId || ''),
    callerName: String(callerName || 'Caller'),
    callerAvatar: String(callerAvatar || ''),
    callType: String(callType || 'AUDIO'),
    conversationId: String(conversationId || ''),
    title: `Incoming ${callType === 'VIDEO' ? 'Video' : 'Voice'} Call`,
    body: `${callerName || 'Someone'} is calling you...`,
    timestamp: new Date().toISOString(),
    callStartedAt: String(startedAt),
    attempt: String(attempt),
  };

  // iPhone: ring through CallKit. If Apple took it, the FCM copy below must
  // stay silent there or the user would get an alert on top of the call screen.
  const voipSent = await sendVoipToUser(targetUserId, payloadData, startedAt + CALL_RING_WINDOW_MS);

  if (!firebaseApp) {
    console.warn('⚠️ [Firebase Admin] Cannot send push notification: Firebase not initialized');
    return voipSent;
  }

  const tokens = await getDeliverableTokens(targetUserId);
  if (tokens.length === 0) {
    console.log(`ℹ️ [FCM] No registered push token for user ${targetUserId}`);
    return voipSent;
  }

  console.log(`📲 [FCM] Sending high-priority incoming call push (attempt ${attempt}) to user ${targetUserId} (${tokens.length} devices)`);

  // For Android the push MUST be DATA-ONLY (no 'notification' block).
  // With a 'notification' block Android shows a plain tray notification by
  // itself: it beeps once, has no Answer/Decline buttons, no full-screen
  // lock-screen UI, and its tap did nothing (no FLUTTER_NOTIFICATION_CLICK
  // activity). Data-only lets the app's background handler post the real
  // ringing full-screen call notification in locked and killed states.
  const results = await Promise.allSettled(
    tokens.map((token) =>
      getMessaging(firebaseApp).send({
        token,
        data: payloadData,
        android: {
          // 'high' wakes the phone from Doze (locked / screen off).
          priority: 'high',
          // Never deliver after the caller has given up (ttl is in ms).
          ttl: remainingMs,
          // Retries of the same call replace each other if both are queued.
          collapseKey: `call_${payloadData.callerId}`,
        },
        apns: voipSent ? {
          headers: { 'apns-priority': '5', 'apns-push-type': 'background' },
          payload: { aps: { contentAvailable: true } },
        } : {
          headers: {
            'apns-priority': '10',
            'apns-expiration': String(Math.floor((Date.now() + remainingMs) / 1000)),
          },
          payload: {
            aps: {
              alert: {
                title: payloadData.title,
                body: payloadData.body,
              },
              contentAvailable: true,
              sound: 'sw_incoming.wav', // bundled in the iOS app
            },
          },
        },
      })
    )
  );

  const successCount = handleSendResults(results, tokens, targetUserId, 'Incoming call push');
  return voipSent || successCount > 0;
};

/**
 * Send High-Priority Call Ended / Cancelled Push Notification
 * Silences background ringtone and cancels incoming call notification on receiver device
 */
export const sendCallEndedPush = async ({ recipientUserId, callerId, endedAt, callId }) => {
  if (!firebaseApp) return false;
  const targetUserId = await resolvePushUserId(recipientUserId, callerId);
  const tokens = await getDeliverableTokens(targetUserId);
  if (tokens.length === 0) return false;

  const payloadData = {
    type: 'CALL_ENDED',
    callId: String(callId || ''),
    callerId: String(callerId || ''),
    // Server time the call ended: the phone ignores any late copy of a call
    // from this caller that started at or before it.
    endedAt: String(Number(endedAt) || Date.now()),
    timestamp: new Date().toISOString(),
  };

  try {
    await Promise.allSettled(
      tokens.map((token) =>
        getMessaging(firebaseApp).send({
          token,
          data: payloadData,
          android: {
            priority: 'high',
            ttl: 30 * 1000,
          },
          apns: {
            headers: {
              'apns-priority': '10',
              'apns-push-type': 'background',
            },
            payload: { aps: { contentAvailable: true } },
          },
        })
      )
    );
  } catch (_) {}
  return true;
};

const recentRidePushDedup = new Map();

/**
 * Send Standard Push Notification (for Ride Requests, Seat Confirmed, Cancellations, etc.)
 */
export const sendRideNotificationPush = async ({
  recipientUserId,
  title,
  body,
  data = {},
}) => {
  if (!firebaseApp) {
    console.warn('⚠️ [Firebase Admin] Cannot send push notification: Firebase not initialized');
    return false;
  }

  let targetUserId = recipientUserId;
  try {
    const dp = await prisma.driverProfile.findUnique({
      where: { id: recipientUserId },
      select: { userId: true },
    });
    if (dp?.userId) targetUserId = dp.userId;
  } catch (_) {}

  const isChatMessage = data.type === 'CHAT_MESSAGE' || Boolean(data.conversationId);

  // Guard against duplicate non-chat ride pushes (e.g. REST + Socket + double tap within 15s)
  if (!isChatMessage) {
    const dedupKey = `${targetUserId}|${data.type || ''}|${data.bookingId || data.rideId || ''}|${title}|${body}`;
    const prevMs = recentRidePushDedup.get(dedupKey) || 0;
    if (Date.now() - prevMs < 15000) {
      console.log(`ℹ️ [FCM] Skipping duplicate ride push for ${targetUserId}: "${title}"`);
      return false;
    }
    recentRidePushDedup.set(dedupKey, Date.now());
    if (recentRidePushDedup.size > 500) {
      const cutoff = Date.now() - 15000;
      for (const [k, t] of recentRidePushDedup.entries()) {
        if (t < cutoff) recentRidePushDedup.delete(k);
      }
    }
  }

  const browserEvent = data.module === 'homestay' || data.type === 'CHAT_MESSAGE' ||
    ['PARKING_UPDATE', 'PARKING_KYC'].includes(data.type) || Boolean(data.rideId) ||
    /^(RIDE_|BOOKING_)/.test(data.type || '');
  const [appTokens, webTokens] = await Promise.all([
    getDeliverableTokens(targetUserId),
    browserEvent ? getWebPushTokens(targetUserId) : [],
  ]);
  const tokens = [...appTokens, ...webTokens];
  if (tokens.length === 0) {
    console.log(`ℹ️ [FCM] No registered push token for user ${targetUserId}`);
    return false;
  }

  console.log(`📲 [FCM] Sending ride notification push to user ${targetUserId}: "${title}"`);

  const payloadData = {
    ...data,
    title: String(title),
    body: String(body),
    timestamp: new Date().toISOString(),
  };

  const stringifiedData = {};
  for (const [k, v] of Object.entries(payloadData)) {
    stringifiedData[k] = String(v ?? '');
  }
  stringifiedData.click_action = 'FLUTTER_NOTIFICATION_CLICK';

  const customChannelId = (process.env.FCM_ANDROID_CHANNEL_ID || '').trim();
  const notifTag = isChatMessage && data.conversationId
    ? `chat_${data.conversationId}`
    : (data.type && (data.bookingId || data.rideId)
        ? `${data.type}_${data.bookingId || data.rideId}`
        : undefined);

  const results = await Promise.allSettled(
    tokens.map((token, index) => {
      // Browsers: data-only message; the website's service worker (public/sw-push.js)
      // shows it and opens the matching website page when clicked.
      if (index >= appTokens.length) {
        return getMessaging(firebaseApp).send({
          token,
          data: isChatMessage ? {
            type: 'CHAT_MESSAGE', conversationId: String(data.conversationId || ''),
            title: 'SharingWala', body: 'You have a new message.',
          } : stringifiedData,
          webpush: { headers: { Urgency: 'high', TTL: String(24 * 60 * 60) } },
        });
      }
      // Chat messages are rendered by the app's own notification handler (with Reply /
      // Mark as Read actions). Sending an OS `notification` block alongside `data`
      // causes Android to show a second plain tray notification for every message.
      const message = {
        token,
        ...(isChatMessage
          ? {}
          : {
              notification: {
                title: String(title),
                body: String(body),
              },
            }),
        data: stringifiedData,
        android: {
          priority: 'high',
          ttl: 24 * 60 * 60 * 1000, // 24 hours (ttl in Firebase Admin SDK is in milliseconds)
          ...(isChatMessage
            ? {}
            : {
                notification: {
                  ...(customChannelId ? { channelId: customChannelId } : {}),
                  ...(notifTag ? { tag: notifTag } : {}),
                  sound: 'default',
                  defaultSound: true,
                  defaultVibrateTimings: true,
                  visibility: 'public',
                },
              }),
        },
        apns: {
          headers: {
            'apns-priority': '10',
          },
          payload: {
            aps: {
              alert: {
                title: String(title),
                body: String(body),
              },
              sound: data.callEvent === 'MISSED_CALL' ? 'sw_notification.wav' : 'default',
              badge: 1,
              mutableContent: true,
              contentAvailable: true,
            },
          },
        },
      };

      return getMessaging(firebaseApp).send(message);
    })
  );

  const successCount = handleSendResults(results, tokens, targetUserId, 'Ride notification');

  console.log(`📲 [FCM] Delivered push notification to ${successCount}/${tokens.length} devices for user ${targetUserId}`);
  return successCount > 0;
};
