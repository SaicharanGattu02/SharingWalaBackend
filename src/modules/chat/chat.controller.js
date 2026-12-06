import jwt from 'jsonwebtoken';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiResponse } from '../../utils/apiResponse.js';
import { env } from '../../config/env.js';
import { prisma } from '../../config/db.js';
import { getIO } from '../../config/socket.js';
import { getIceServers } from '../../config/turn.js';
import * as chatService from './chat.service.js';
import * as privacy from './chat.privacy.service.js';
import * as globalChat from './globalChat.service.js';

export const getOrCreateDirectChat = asyncHandler(async (req, res) => {
  const recipientId = req.body.recipientUserId || req.body.recipientId || req.body.peerUserId || req.body.userId;
  const conversation = await chatService.getOrCreateDirectConversation(
    req.user.id,
    recipientId
  );
  res.status(200).json(new ApiResponse(200, conversation, 'Direct conversation ready'));
});

export const getMyConversations = asyncHandler(async (req, res) => {
  const type = req.query.type || req.query.category;
  const search = req.query.search || req.query.q;
  const conversations = await chatService.getUserConversations(req.user.id, type, search);
  res.status(200).json(new ApiResponse(200, conversations, 'Conversations retrieved'));
});

export const getMessages = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 30));
  const before = req.query.before || null;
  const beforeId = req.query.beforeId || null;
  const result = await chatService.getConversationMessages(req.user.id, req.params.id, {
    page,
    limit,
    before,
    beforeId,
  });
  res.status(200).json(new ApiResponse(200, result, 'Messages retrieved'));
});

export const sendMessage = asyncHandler(async (req, res) => {
  const message = await chatService.sendChatMessage(req.user.id, req.params.id, req.body);
  res.status(201).json(new ApiResponse(201, message, 'Message sent successfully'));
});

import { isUserOnline, getUserLastSeen, notifyCallRinging, initiateCallSession, resolveTargetUsers, dispatchCallEnded, dispatchCallRejected } from './chat.socket.js';

/**
 * These two endpoints are called from the phone's push handler while the app
 * is closed, where the stored access token may already be expired. We still
 * require a token signed by us (signature verified, expiry ignored) so nobody
 * can fake "ringing"/"declined" for someone else's call.
 */
const resolveCallActorId = (req) => {
  if (req.user?.id) return req.user.id;
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  try {
    const decoded = jwt.verify(header.split(' ')[1], env.jwt.secret, { ignoreExpiration: true });
    return decoded?.userId || null;
  } catch (_) {
    return null;
  }
};

export const reportCallRinging = asyncHandler(async (req, res) => {
  const { callerId, conversationId, callId } = req.body;
  const receiverId = resolveCallActorId(req);
  if (!receiverId || !callerId) {
    return res.status(401).json(new ApiResponse(401, { success: false }, 'Invalid call ringing report'));
  }

  // fromSocket: false — the app is still closed, it can't take replayed signals yet.
  await notifyCallRinging({ callerId, receiverId, conversationId, callId, fromSocket: false });
  res.status(200).json(new ApiResponse(200, { success: true }, 'Call ringing dispatched'));
});

export const reportCallRejected = asyncHandler(async (req, res) => {
  const { callerId, reason = 'DECLINED', callId } = req.body;
  const receiverId = resolveCallActorId(req);
  if (!receiverId || !callerId) {
    return res.status(401).json(new ApiResponse(401, { success: false }, 'Invalid call rejection report'));
  }

  dispatchCallRejected({ receiverId, targetId: callerId, reason, callId });
  res.status(200).json(new ApiResponse(200, { success: true }, 'Call rejection dispatched'));
});

export const reportCallEnded = asyncHandler(async (req, res) => {
  const { toUserId, targetUserId, callerId, conversationId, reason = 'HUNG_UP', callId } = req.body;
  const actorId = resolveCallActorId(req);
  const rawTarget = toUserId || targetUserId || callerId || conversationId;
  if (!actorId || !rawTarget) {
    return res.status(401).json(new ApiResponse(401, { success: false }, 'Invalid call end report'));
  }

  const targets = await resolveTargetUsers(rawTarget, conversationId || null, actorId);
  const targetId = targets[0] || rawTarget;

  dispatchCallEnded({ actorId, targetId, reason, callId });

  res.status(200).json(new ApiResponse(200, { success: true }, 'Call end dispatched'));
});

export const getCallIceServers = asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store'); // contains this user's TURN password
  res.status(200).json(new ApiResponse(200, getIceServers(req.user.id), 'ICE servers'));
});

export const initiateCall = asyncHandler(async (req, res) => {
  const { toUserId, conversationId, callType, callId } = req.body;
  const result = await initiateCallSession({
    callerId: req.user.id,
    callerUser: req.user,
    toUserId,
    conversationId,
    callType,
    callId,
  });
  res.status(200).json(new ApiResponse(200, result, 'Call initiated'));
});

export const markAsRead = asyncHandler(async (req, res) => {
  const result = await chatService.markAsRead(req.user.id, req.params.id);
  res.status(200).json(new ApiResponse(200, result, 'Conversation marked as read'));
});

export const getUserOnlineStatus = asyncHandler(async (req, res) => {
  const targetUserId = req.params.userId;
  const isOnline = isUserOnline(targetUserId);
  let lastSeen = getUserLastSeen(targetUserId);
  if (!isOnline && !lastSeen) {
    try {
      const u = await prisma.user.findUnique({
        where: { id: targetUserId },
        select: { updatedAt: true, lastLoginAt: true },
      });
      if (u) {
        lastSeen = (u.updatedAt || u.lastLoginAt)?.toISOString() || null;
      }
    } catch (_) {}
  }
  res.status(200).json(
    new ApiResponse(200, { userId: targetUserId, isOnline, lastSeen }, 'User online status retrieved')
  );
});

// --- WhatsApp-style chat privacy -------------------------------------------
export const archiveConversation = asyncHandler(async (req, res) => {
  const archived = req.body?.archived !== false;
  const result = await privacy.setConversationArchived(req.user.id, req.params.id, archived);
  res.status(200).json(new ApiResponse(200, result, result.message));
});

export const deleteConversation = asyncHandler(async (req, res) => {
  const result = await privacy.deleteConversationForMe(req.user.id, req.params.id);
  res.status(200).json(new ApiResponse(200, result, result.message));
});

export const clearConversation = asyncHandler(async (req, res) => {
  const result = await privacy.clearConversationForMe(req.user.id, req.params.id);
  res.status(200).json(new ApiResponse(200, result, result.message));
});

export const getBlockedUsers = asyncHandler(async (req, res) => {
  const result = await privacy.getBlockedUsers(req.user.id);
  res.status(200).json(new ApiResponse(200, result, 'Blocked contacts'));
});

export const blockUser = asyncHandler(async (req, res) => {
  const result = await privacy.blockUser(req.user.id, req.params.userId, req.body?.reason);
  res.status(200).json(new ApiResponse(200, result, result.message));
});

export const unblockUser = asyncHandler(async (req, res) => {
  const result = await privacy.unblockUser(req.user.id, req.params.userId);
  res.status(200).json(new ApiResponse(200, result, result.message));
});

// --- Global Live Chat ------------------------------------------------------
export const getGlobalRooms = asyncHandler(async (req, res) => {
  let io = null;
  try { io = getIO(); } catch (_) {}
  const rooms = globalChat.getGlobalRooms(io);
  res.status(200).json(new ApiResponse(200, rooms, 'Global chat rooms retrieved'));
});

export const getGlobalMessages = asyncHandler(async (req, res) => {
  let io = null;
  try { io = getIO(); } catch (_) {}
  const data = globalChat.getGlobalMessages(req.query.room, io);
  res.status(200).json(new ApiResponse(200, data, 'Global chat messages retrieved'));
});

export const postGlobalMessage = asyncHandler(async (req, res) => {
  let io = null;
  try { io = getIO(); } catch (_) {}
  const msg = await globalChat.postGlobalMessage({
    userId: req.user.id,
    roomId: req.body?.room,
    text: req.body?.text,
    replyTo: req.body?.replyTo,
    io,
  });
  res.status(201).json(new ApiResponse(201, msg, 'Message sent to global chat'));
});
