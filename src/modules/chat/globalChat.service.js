import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import { prisma } from '../../config/db.js';
import { ApiError } from '../../utils/apiError.js';
import { onlineUsers } from './chat.presence.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const storePath = path.join(__dirname, 'global_chat_store.json');

export const GLOBAL_CHAT_MAX_LENGTH = 160;
const MAX_MESSAGES_PER_ROOM = 120;

export const GLOBAL_CHAT_ROOMS = [
  { id: 'india', label: 'India', emoji: '🇮🇳', description: 'Nationwide SharingWala live lounge' },
  { id: 'hyderabad', label: 'Hyderabad', emoji: '🏙️', description: 'Hyderabad rides, commuters & parking' },
  { id: 'bengaluru', label: 'Bengaluru', emoji: '🌿', description: 'Bengaluru commuters & tech parks' },
  { id: 'mumbai', label: 'Mumbai', emoji: '🌊', description: 'Mumbai daily routes & carpools' },
  { id: 'delhi', label: 'Delhi NCR', emoji: '🏛️', description: 'Delhi, Noida & Gurugram rides' },
  { id: 'bikers', label: 'Bikers Lounge', emoji: '🏍️', description: 'Two-wheeler riders & weekend trips' },
];

const VALID_ROOM_IDS = new Set(GLOBAL_CHAT_ROOMS.map((r) => r.id));

const roomMessages = new Map();
for (const room of GLOBAL_CHAT_ROOMS) {
  roomMessages.set(room.id, []);
}

const loadStore = () => {
  try {
    if (!fs.existsSync(storePath)) return;
    const raw = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    if (!raw || typeof raw !== 'object') return;
    for (const room of GLOBAL_CHAT_ROOMS) {
      const list = raw[room.id];
      if (Array.isArray(list)) {
        roomMessages.set(room.id, list.slice(-MAX_MESSAGES_PER_ROOM));
      }
    }
  } catch (err) {
    console.warn('⚠️ [GlobalChat] Failed to load store:', err?.message);
  }
};

const saveStore = () => {
  try {
    const out = {};
    for (const room of GLOBAL_CHAT_ROOMS) {
      out[room.id] = roomMessages.get(room.id) || [];
    }
    fs.writeFileSync(storePath, JSON.stringify(out, null, 2));
  } catch (err) {
    console.warn('⚠️ [GlobalChat] Failed to save store:', err?.message);
  }
};

loadStore();

export const normalizeGlobalRoom = (roomId) => {
  const clean = String(roomId || 'india').trim().toLowerCase();
  return VALID_ROOM_IDS.has(clean) ? clean : 'india';
};

export const getRoomOnlineCount = (io, roomId) => {
  const room = normalizeGlobalRoom(roomId);
  const socketRoomSize = io?.sockets?.adapter?.rooms?.get(`global:${room}`)?.size || 0;
  return Math.max(socketRoomSize, onlineUsers.size, 1);
};

export const getGlobalRooms = (io = null) =>
  GLOBAL_CHAT_ROOMS.map((r) => ({
    ...r,
    onlineCount: getRoomOnlineCount(io, r.id),
  }));

export const getGlobalMessages = (roomId = 'india', io = null) => {
  const room = normalizeGlobalRoom(roomId);
  return {
    room,
    onlineCount: getRoomOnlineCount(io, room),
    messages: roomMessages.get(room) || [],
  };
};

const extractMentions = (text) => {
  const matches = String(text || '').match(/@([A-Za-z0-9_.-]{2,32})/g) || [];
  return [...new Set(matches.map((m) => m.slice(1)))];
};

export const postGlobalMessage = async ({ userId, roomId = 'india', text, replyTo = null, io = null }) => {
  if (!userId) throw new ApiError(401, 'Authentication required');
  const room = normalizeGlobalRoom(roomId);
  const cleanText = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleanText) {
    throw new ApiError(400, 'Message cannot be empty');
  }
  if (cleanText.length > GLOBAL_CHAT_MAX_LENGTH) {
    throw new ApiError(400, `Message must be ${GLOBAL_CHAT_MAX_LENGTH} characters or less`);
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      username: true,
      displayName: true,
      avatarUrl: true,
      isVerified: true,
      driverProfile: { select: { verificationStatus: true } },
    },
  }).catch(() => null);

  const username =
    user?.username?.trim() ||
    user?.displayName?.trim() ||
    `Rider_${String(userId).slice(-4)}`;

  const cleanReply =
    replyTo && typeof replyTo === 'object' && replyTo.username
      ? {
          id: String(replyTo.id || ''),
          username: String(replyTo.username).slice(0, 40),
          text: String(replyTo.text || '').slice(0, 100),
        }
      : null;

  const badge =
    user?.driverProfile?.verificationStatus === 'APPROVED'
      ? 'OWNER'
      : (user?.isVerified ? 'VERIFIED' : 'MEMBER');

  const message = {
    id: `gc_${randomUUID()}`,
    room,
    userId,
    username,
    displayName: user?.displayName || username,
    avatarUrl: user?.avatarUrl || '',
    isVerified: Boolean(user?.isVerified),
    badge,
    text: cleanText,
    replyTo: cleanReply,
    mentions: extractMentions(cleanText),
    createdAt: new Date().toISOString(),
  };

  const list = roomMessages.get(room) || [];
  list.push(message);
  if (list.length > MAX_MESSAGES_PER_ROOM) {
    list.splice(0, list.length - MAX_MESSAGES_PER_ROOM);
  }
  roomMessages.set(room, list);
  saveStore();

  if (io) {
    io.to(`global:${room}`).emit('global:message', message);
  }

  return message;
};
