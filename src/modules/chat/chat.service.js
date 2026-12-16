import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { prisma } from '../../config/db.js';
import { ApiError } from '../../utils/apiError.js';
import { getIO } from '../../config/socket.js';
import { createNotification } from '../notification/notification.service.js';
import {
  getMyBlockMap,
  hasBlocked,
  recipientsWhoBlocked,
  unhideConversationFor,
  visibleMessagesWhere,
} from './chat.privacy.service.js';
import {
  isUserOnline,
  getUserLastDeliveredMs,
  getUserLastSeenMs,
  markUserDelivered,
} from './chat.presence.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const storePath = path.resolve(__dirname, '../stranger/stranger_store.json');

const MOCK_DRIVERS = {
  drv_1: { displayName: 'Ravi Kumar', phone: '+919876543210' },
  drv_2: { displayName: 'Kiran Reddy', phone: '+919876543211' },
  drv_3: { displayName: 'Ananya Sharma', phone: '+919876543212' },
  drv_4: { displayName: 'Suresh Varma', phone: '+919876543213' },
  drv_5: { displayName: 'Pooja Hegde', phone: '+919876543214' },
};

/**
 * Broadcasts real-time read receipt across socket rooms and private channels
 */
export async function broadcastReadReceipt(userId, conversationId, targetConvId) {
  try {
    const io = getIO();
    const payload = {
      conversationId: targetConvId,
      aliasConversationId: conversationId !== targetConvId ? conversationId : undefined,
      readByUserId: userId,
      readAt: new Date().toISOString(),
    };

    io.to(`conv:${targetConvId}`).emit('read_receipt', payload);
    io.to(`conv:${targetConvId}`).emit('messages_read_receipt', payload);
    io.to(`conv:${targetConvId}`).emit('message:read', payload);

    if (conversationId && conversationId !== targetConvId) {
      io.to(`conv:${conversationId}`).emit('read_receipt', payload);
      io.to(`conv:${conversationId}`).emit('messages_read_receipt', payload);
      io.to(`conv:${conversationId}`).emit('message:read', payload);
    }

    // Also notify other participants directly on their user channel
    const conv = await prisma.conversation.findUnique({
      where: { id: targetConvId },
      include: { participants: { select: { userId: true } } },
    });

    if (conv?.participants) {
      conv.participants.forEach((p) => {
        if (p.userId !== userId) {
          io.to(`user:${p.userId}`).emit('read_receipt', payload);
          io.to(`user:${p.userId}`).emit('messages_read_receipt', payload);
          io.to(`user:${p.userId}`).emit('message:read', payload);
        }
      });
    }
  } catch (_) {}
}

/**
 * Broadcasts real-time delivery receipts when an offline user reconnects or fetches chats
 */
export async function broadcastDeliveryReceiptsForUser(userId) {
  if (!userId) return;
  try {
    const io = getIO();
    const participations = await prisma.conversationParticipant.findMany({
      where: { userId },
      select: {
        conversationId: true,
        conversation: {
          select: {
            participants: { select: { userId: true } },
          },
        },
      },
    });

    const deliveredAt = new Date().toISOString();
    for (const part of participations) {
      const payload = {
        conversationId: part.conversationId,
        deliveredToUserId: userId,
        deliveredAt,
      };
      io.to(`conv:${part.conversationId}`).emit('messages_delivered', payload);
      io.to(`conv:${part.conversationId}`).emit('message_delivered', payload);
      io.to(`conv:${part.conversationId}`).emit('delivery_receipt', payload);

      for (const peer of part.conversation?.participants || []) {
        if (peer.userId && peer.userId !== userId) {
          io.to(`user:${peer.userId}`).emit('messages_delivered', payload);
          io.to(`user:${peer.userId}`).emit('message_delivered', payload);
          io.to(`user:${peer.userId}`).emit('delivery_receipt', payload);
        }
      }
    }
  } catch (_) {}
}

/**
 * Resolves the peer user ID from any conversation ID format
 * Validates that candidate IDs actually exist in the DB (prevents foreign key errors on mock IDs)
 */
export async function resolvePeerUserId(conversationId, currentUserId) {
  if (!conversationId || typeof conversationId !== 'string') return null;

  // Skip sample / mock trip chats like trip_match_01, trip_match_02
  if (conversationId.startsWith('trip_match_')) {
    return null;
  }

  let candidateId = null;

  // 1. direct_${id1}_${id2}
  if (conversationId.startsWith('direct_')) {
    const parts = conversationId.split('_');
    if (parts.length >= 3) {
      candidateId = parts[1] === currentUserId ? parts[2] : parts[1];
    }
  }

  // 2. passenger_${userId}
  else if (conversationId.startsWith('passenger_')) {
    candidateId = conversationId.replace('passenger_', '');
  }

  // 3. driver_${userId}
  else if (conversationId.startsWith('driver_')) {
    candidateId = conversationId.replace('driver_', '');
  }

  // 4. trip_${rideId}_${peer}
  else if (conversationId.startsWith('trip_')) {
    const raw = conversationId.slice(5);

    // First check if conversation already exists in DB with participants
    try {
      const existing = await prisma.conversation.findUnique({
        where: { id: conversationId },
        include: { participants: { select: { userId: true } } },
      });
      if (existing?.participants) {
        const other = existing.participants.find((p) => p.userId !== currentUserId);
        if (other?.userId) {
          candidateId = other.userId;
        }
      }
    } catch (_) {}

    if (!candidateId) {
      if (raw.endsWith('_host')) {
        const rideId = raw.slice(0, -5);
        try {
          const ride = await prisma.ride.findUnique({
            where: { id: rideId },
            include: { driver: { select: { userId: true } } },
          });
          if (ride?.driver?.userId) {
            candidateId = ride.driver.userId;
          }
        } catch (_) {}
      } else {
        const parts = raw.split('_');
        // Test all possible partition splits between rideId and peerId
        for (let i = 1; i < parts.length; i++) {
          const testPeer = parts.slice(i).join('_');
          const testRide = parts.slice(0, i).join('_');

          // Check if testPeer is a user
          try {
            const user = await prisma.user.findUnique({
              where: { id: testPeer },
              select: { id: true },
            });
            if (user) {
              candidateId = user.id;
              break;
            }
          } catch (_) {}

          // Check if testPeer is a driver profile
          try {
            const dp = await prisma.driverProfile.findUnique({
              where: { id: testPeer },
              select: { userId: true },
            });
            if (dp?.userId) {
              candidateId = dp.userId;
              break;
            }
          } catch (_) {}

          // Check if testRide is a ride
          try {
            const ride = await prisma.ride.findUnique({
              where: { id: testRide },
              include: { driver: { select: { userId: true } } },
            });
            if (ride?.driver?.userId) {
              if (ride.driver.userId !== currentUserId) {
                candidateId = ride.driver.userId;
                break;
              } else if (testPeer && testPeer !== 'host') {
                candidateId = testPeer;
                break;
              }
            }
          } catch (_) {}
        }

        // Check fallback in MOCK_DRIVERS or parts.last
        if (!candidateId) {
          for (const key of Object.keys(MOCK_DRIVERS)) {
            if (raw.endsWith(key) || raw.includes(key)) {
              candidateId = key;
              break;
            }
          }
          if (!candidateId && parts.length >= 2) {
            const last = parts[parts.length - 1];
            if (last && last !== 'host') {
              candidateId = last;
            }
          }
        }
      }
    }
  }

  // 5. stranger_${id} or plan_${id}
  else if (conversationId.startsWith('stranger_') || conversationId.startsWith('plan_')) {
    const rawId = conversationId.replace('stranger_', '').replace('plan_', '');
    try {
      if (fs.existsSync(storePath)) {
        const store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
        const allItems = [
          ...(store.strangerTrips || []),
          ...(store.strangerPlans || []),
        ];
        const match = allItems.find((x) => x.id === rawId || x.code === rawId);
        if (match && match.hostId) {
          candidateId = match.hostId;
        }
      }
    } catch (_) {}
  }

  // 6. Check existing conversation in DB
  if (!candidateId) {
    try {
      const existing = await prisma.conversation.findUnique({
        where: { id: conversationId },
        include: {
          participants: { select: { userId: true } },
        },
      });
      if (existing && existing.type === 'DIRECT') {
        const other = existing.participants.find((p) => p.userId !== currentUserId);
        if (other) candidateId = other.userId;
      }
    } catch (_) {}
  }

  // Self check: if candidate is current user, return currentUserId so caller can reject self-chat
  if (candidateId === currentUserId) {
    return currentUserId;
  }

  // Critical Validation: verify that candidateId exists in the user database
  // If candidateId is a mock driver (e.g. 'drv_1', 'drv_2', etc.), ensure user record exists!
  if (candidateId) {
    try {
      let userExists = await prisma.user.findUnique({
        where: { id: candidateId },
        select: { id: true },
      });
      if (!userExists && (candidateId.startsWith('drv_') || candidateId.startsWith('mock_') || MOCK_DRIVERS[candidateId])) {
        const mockInfo = MOCK_DRIVERS[candidateId] || {
          displayName: 'Ride Host',
          phone: `+9198765${candidateId.replace(/\D/g, '').padEnd(5, '0')}`,
        };
        userExists = await prisma.user.create({
          data: {
            id: candidateId,
            phone: mockInfo.phone,
            displayName: mockInfo.displayName,
            role: 'USER',
            status: 'ACTIVE',
            isPhoneVerified: true,
          },
          select: { id: true },
        }).catch(() => null);
      }
      if (userExists) {
        return userExists.id;
      }
    } catch (_) {}
  }

  return null;
}

/** Whether userId is a member of the entity behind a group conversation id. */
async function canJoinGroupConversation(conversationId, userId) {
  try {
    if (conversationId.startsWith('community_')) {
      const communityId = conversationId.slice('community_'.length);
      const m = await prisma.communityMember.findUnique({
        where: { communityId_userId: { communityId, userId } },
        select: { isApproved: true },
      });
      return Boolean(m?.isApproved);
    }
    if (conversationId.startsWith('ride_group_')) {
      const rideId = conversationId.slice('ride_group_'.length);
      const ride = await prisma.ride.findFirst({
        where: {
          id: rideId,
          OR: [
            { driver: { userId } },
            { bookings: { some: { passengerId: userId, status: { in: ['ACCEPTED', 'COMPLETED'] } } } },
          ],
        },
        select: { id: true },
      });
      return Boolean(ride);
    }
    const { isStrangerGroupMember } = await import('../stranger/stranger.service.js');
    if (conversationId.startsWith('meetup_chat_') || conversationId.startsWith('meetup_')) {
      const id = conversationId.startsWith('meetup_chat_') ? conversationId.slice('meetup_chat_'.length) : conversationId;
      return isStrangerGroupMember('meetup', id, userId);
    }
    if (conversationId.startsWith('plan_chat_') || conversationId.startsWith('plan_group_')) {
      const id = conversationId.replace('plan_chat_', '').replace('plan_group_', '');
      return isStrangerGroupMember('plan', id, userId);
    }
  } catch (_) {}
  return false;
}

// Auto-provision or update conversation with strict 1-to-1 DIRECT vs GROUP classification
export async function ensureConversationRecord(conversationId, userId) {
  const isExplicitGroup =
    conversationId.startsWith('meetup_chat_') ||
    conversationId.startsWith('meetup_') ||
    conversationId.startsWith('plan_chat_') ||
    conversationId.startsWith('plan_group_') ||
    conversationId.startsWith('community_') ||
    conversationId.startsWith('ride_group_');

  const isDirect = !isExplicitGroup;

  // 1-on-1 Direct Chats: Canonical deterministic ID direct_${[u1, u2].sort().join('_')}
  if (isDirect) {
    // direct_<A>_<B> belongs to A and B only. (Another user asking for it used
    // to be redirected to their own chat with A *and* have A↔B's messages moved
    // into it.)
    if (conversationId.startsWith('direct_')) {
      const parts = conversationId.split('_');
      if (parts.length >= 3 && parts[1] !== userId && parts[2] !== userId) {
        throw new ApiError(404, 'Conversation not found', [], '', 'NOT_A_PARTICIPANT');
      }
    }

    const peerUserId = await resolvePeerUserId(conversationId, userId);

    if (peerUserId && peerUserId === userId) {
      throw new ApiError(400, 'You cannot start a direct conversation with yourself');
    }

    const targetConvId = peerUserId
      ? `direct_${[userId, peerUserId].sort().join('_')}`
      : conversationId;

    let conversation = await prisma.conversation.findUnique({
      where: { id: targetConvId },
      include: {
        participants: { select: { userId: true, lastReadAt: true } },
      },
    });

    if (!conversation) {
      conversation = await prisma.conversation.create({
        data: {
          id: targetConvId,
          type: 'DIRECT',
          title: 'Direct Message',
          participants: {
            create: peerUserId
              ? [{ userId }, { userId: peerUserId }]
              : [{ userId }],
          },
        },
        include: {
          participants: { select: { userId: true, lastReadAt: true } },
        },
      });
    } else {
      // An existing conversation that is not the caller's canonical chat with a
      // resolved peer may only be opened by its existing participants.
      const isParticipant = conversation.participants.some((p) => p.userId === userId);
      if (!peerUserId && !isParticipant) {
        throw new ApiError(404, 'Conversation not found', [], '', 'NOT_A_PARTICIPANT');
      }

      if (conversation.type !== 'DIRECT') {
        conversation = await prisma.conversation.update({
          where: { id: targetConvId },
          data: { type: 'DIRECT', title: 'Direct Message' },
          include: { participants: { select: { userId: true, lastReadAt: true } } },
        });
      }

      // Ensure both current user and peer are participants
      await prisma.conversationParticipant.upsert({
        where: { conversationId_userId: { conversationId: targetConvId, userId } },
        update: {},
        create: { conversationId: targetConvId, userId },
      }).catch(() => {});

      if (peerUserId) {
        await prisma.conversationParticipant.upsert({
          where: { conversationId_userId: { conversationId: targetConvId, userId: peerUserId } },
          update: {},
          create: { conversationId: targetConvId, userId: peerUserId },
        }).catch(() => {});
      }
    }

    // Migrate legacy messages sent under an alias id, but only when the caller
    // was a participant of that alias conversation (never someone else's chat).
    if (conversationId !== targetConvId) {
      try {
        const aliasMember = await prisma.conversationParticipant.findUnique({
          where: { conversationId_userId: { conversationId, userId } },
          select: { id: true },
        });
        if (aliasMember) {
          await prisma.chatMessage.updateMany({
            where: { conversationId },
            data: { conversationId: targetConvId },
          });
        }
      } catch (_) {}
    }

    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId: targetConvId, userId } },
      include: {
        conversation: {
          include: {
            participants: {
              include: {
                user: { select: { id: true, displayName: true, avatarUrl: true } },
              },
            },
          },
        },
      },
    });

    return {
      ...participant,
      targetConvId,
      peerUserId,
    };
  }

  // Explicit Group Handling
  let conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: {
      participants: { select: { userId: true, lastReadAt: true } },
    },
  });

  if (!conversation) {
    let communityId = null;
    let groupTitle = 'Group Chat';
    if (conversationId.startsWith('community_')) {
      communityId = conversationId.replace('community_', '');
      try {
        const c = await prisma.community.findUnique({
          where: { id: communityId },
          select: { name: true },
        });
        if (c?.name) groupTitle = c.name;
      } catch (_) {}
    }

    conversation = await prisma.conversation.create({
      data: {
        id: conversationId,
        type: conversationId.startsWith('community_')
          ? 'COMMUNITY_GROUP'
          : 'TRIP_GROUP',
        communityId,
        title: groupTitle,
      },
      include: {
        participants: { select: { userId: true, lastReadAt: true } },
      },
    });
  }

  let participant = await prisma.conversationParticipant.findUnique({
    where: { conversationId_userId: { conversationId, userId } },
    include: {
      conversation: {
        include: {
          participants: {
            include: {
              user: { select: { id: true, displayName: true, avatarUrl: true } },
            },
          },
        },
      },
    },
  });

  if (!participant) {
    // Group chats: only members of the community / ride / meetup / plan may join.
    if (!(await canJoinGroupConversation(conversationId, userId))) {
      throw new ApiError(404, 'Join this group first to see its chat', [], '', 'NOT_A_GROUP_MEMBER');
    }
    participant = await prisma.conversationParticipant.create({
      data: { conversationId, userId },
      include: {
        conversation: {
          include: {
            participants: {
              include: {
                user: { select: { id: true, displayName: true, avatarUrl: true } },
              },
            },
          },
        },
      },
    });
  }

  return {
    ...participant,
    targetConvId: conversationId,
    peerUserId: null,
  };
}

function resolveConversationMetadata(conv, currentUserId, store = null) {
  // The caller passes the stranger data once per request; this used to read and
  // parse the whole stranger_store.json once per conversation in the list.
  let strangerStore = store || { strangerMeetups: [], strangerTrips: [], strangerPlans: [] };
  if (!store) {
    try {
      if (fs.existsSync(storePath)) {
        strangerStore = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      }
    } catch (_) {}
  }

  const convId = conv.id || '';
  const rawType = (conv.type || '').toUpperCase();

  // 1. Explicit 1-to-1 Individual / Direct Conversations
  const isDirect =
    rawType === 'DIRECT' ||
    convId.startsWith('trip_') ||
    convId.startsWith('direct_') ||
    convId.startsWith('passenger_') ||
    convId.startsWith('driver_') ||
    (convId.startsWith('stranger_') && !convId.startsWith('stranger_meetup_'));

  if (isDirect) {
    const otherParticipant = conv.participants?.find((part) => part.userId !== currentUserId);
    const otherUser = otherParticipant?.user;

    let title = otherUser?.displayName;
    if (!title && conv.ride) {
      title = currentUserId === conv.ride.driverId ? 'Passenger' : (conv.ride.driverName || 'Trip Captain');
    }
    if (!title) {
      title = conv.title && conv.title !== 'Group Chat' && conv.title !== 'Road Trip Group Chat' ? conv.title : 'Direct Message';
    }

    let subtitle = '';
    if (conv.ride) {
      subtitle = `${conv.ride.startLocationName || 'Origin'} ➔ ${conv.ride.endLocationName || 'Destination'}`;
    }

    return {
      title,
      subtitle,
      avatarUrl: otherUser?.avatarUrl || '',
      isGroup: false,
    };
  }

  // 2. Meetup Groups
  if (convId.startsWith('meetup_chat_') || convId.startsWith('meetup_')) {
    const meetupId = convId.replace('meetup_chat_', '');
    const m = (strangerStore.strangerMeetups || []).find((x) => x.id === meetupId);
    if (m) {
      return {
        title: m.title,
        subtitle: `Meetup Group • ${m.venueName || m.area || m.category || 'Jubilee Hills'}`,
        avatarUrl: m.imageUrl || m.hostAvatar || '',
        isGroup: true,
      };
    }
    return {
      title: 'Weekend Commute Meetup',
      subtitle: 'Meetup Group • Stranger Mode',
      avatarUrl: '',
      isGroup: true,
    };
  }

  // 3. Plan Groups
  if (convId.startsWith('plan_chat_') || convId.startsWith('plan_group_')) {
    const tripId = convId.replace('plan_chat_', '').replace('plan_group_', '');
    const p = (strangerStore.strangerPlans || []).find((x) => x.id === tripId || x.code === tripId);
    if (p) {
      return {
        title: p.title,
        subtitle: `Road Trip Group • ${p.location || 'Curated Trip'}`,
        avatarUrl: p.imageUrl || '',
        isGroup: true,
      };
    }
    return {
      title: 'Road Trip Group',
      subtitle: 'Road Trip Group • Commute Trip',
      avatarUrl: '',
      isGroup: true,
    };
  }

  // 4. Community Groups
  if (conv.community || rawType === 'COMMUNITY_GROUP') {
    return {
      title: conv.community?.name || conv.title || 'Community Hub',
      subtitle: 'Community Group • Verified Members',
      avatarUrl: conv.community?.logoUrl || '',
      isGroup: true,
    };
  }

  // 5. Explicit Ride Group (multi-passenger trip group)
  if (rawType === 'RIDE_GROUP') {
    return {
      title: conv.ride
        ? `${conv.ride.startLocationName || 'Start'} ➔ ${conv.ride.endLocationName || 'Destination'}`
        : (conv.title || 'Ride Group Chat'),
      subtitle: conv.ride ? `Carpool Group • Ride #${conv.ride.id}` : 'Carpool Ride Group',
      avatarUrl: '',
      isGroup: true,
    };
  }

  return {
    title: conv.title && conv.title !== 'Group Chat' ? conv.title : 'Direct Message',
    subtitle: 'Direct Conversation',
    avatarUrl: '',
    isGroup: false,
  };
}

export const getOrCreateDirectConversation = async (userId, recipientUserId) => {
  if (!recipientUserId) {
    throw new ApiError(400, 'Recipient user ID is required');
  }

  if (userId === recipientUserId) {
    throw new ApiError(400, 'You cannot start a direct chat with yourself');
  }

  const recipient = await prisma.user.findUnique({
    where: { id: recipientUserId },
    select: { id: true, displayName: true, status: true, avatarUrl: true },
  });

  if (!recipient || recipient.status !== 'ACTIVE') {
    throw new ApiError(404, 'Recipient user not found or inactive');
  }

  const canonicalId = `direct_${[userId, recipientUserId].sort().join('_')}`;

  let conv = await prisma.conversation.findUnique({
    where: { id: canonicalId },
    include: {
      participants: {
        include: {
          user: {
            select: { id: true, displayName: true, avatarUrl: true },
          },
        },
      },
    },
  });

  if (!conv) {
    conv = await prisma.conversation.create({
      data: {
        id: canonicalId,
        type: 'DIRECT',
        title: 'Direct Message',
        participants: {
          create: [{ userId }, { userId: recipientUserId }],
        },
      },
      include: {
        participants: {
          include: {
            user: {
              select: { id: true, displayName: true, avatarUrl: true },
            },
          },
        },
      },
    });
  } else {
    // Ensure both are participants
    await Promise.all([
      prisma.conversationParticipant.upsert({
        where: { conversationId_userId: { conversationId: canonicalId, userId } },
        update: {},
        create: { conversationId: canonicalId, userId },
      }),
      prisma.conversationParticipant.upsert({
        where: { conversationId_userId: { conversationId: canonicalId, userId: recipientUserId } },
        update: {},
        create: { conversationId: canonicalId, userId: recipientUserId },
      }),
    ]);
  }

  return conv;
};

export const getUserConversations = async (userId, typeFilter = null, search = null) => {
  // Auto-sync / backfill community group conversations for the user's approved memberships
  try {
    const userMemberships = await prisma.communityMember.findMany({
      where: { userId, isApproved: true },
      include: {
        community: { select: { id: true, name: true, isActive: true } },
      },
    });

    // Batched: one lookup for all community chats, creates only for missing
    // ones, one createMany for memberships (was 2-3 queries per community).
    const active = userMemberships.filter((m) => m.community && m.community.isActive);
    if (active.length > 0) {
      const ids = active.map((m) => m.community.id);
      const existing = await prisma.conversation.findMany({
        where: { OR: [{ id: { in: ids.map((id) => `community_${id}`) } }, { communityId: { in: ids } }] },
        select: { id: true, communityId: true },
      });
      const convByCommunity = new Map();
      for (const c of existing) {
        const cid = c.communityId || c.id.replace(/^community_/, '');
        if (!convByCommunity.has(cid)) convByCommunity.set(cid, c.id);
      }
      for (const m of active) {
        if (convByCommunity.has(m.community.id)) continue;
        const conv = await prisma.conversation.create({
          data: {
            id: `community_${m.community.id}`,
            type: 'COMMUNITY_GROUP',
            communityId: m.community.id,
            title: m.community.name,
            lastMessageAt: m.community.createdAt || new Date(0),
          },
          select: { id: true },
        }).catch(() => null);
        if (conv) convByCommunity.set(m.community.id, conv.id);
      }
      await prisma.conversationParticipant.createMany({
        data: [...convByCommunity.values()].map((conversationId) => ({ conversationId, userId })),
        skipDuplicates: true,
      });
    }
  } catch (syncErr) {
    console.warn('[ChatService] Community auto-sync error:', syncErr.message);
  }

  // Chats the user deleted stay out of the list until a new message arrives.
  const whereClause = { userId, isHidden: false };
  const blockMap = await getMyBlockMap(userId);

  if (typeFilter) {
    const filter = String(typeFilter).toUpperCase().trim();
    if (filter === 'DIRECT') {
      whereClause.conversation = {
        OR: [
          { type: 'DIRECT' },
          { id: { startsWith: 'trip_' } },
          { id: { startsWith: 'direct_' } },
          { id: { startsWith: 'passenger_' } },
          { id: { startsWith: 'driver_' } },
        ],
      };
    } else if (filter === 'GROUPS' || filter === 'GROUP') {
      whereClause.conversation = {
        type: { in: ['COMMUNITY_GROUP', 'RIDE_GROUP', 'TRIP_GROUP', 'JOURNEY_GROUP'] },
        AND: [
          { NOT: { id: { startsWith: 'trip_' } } },
          { NOT: { id: { startsWith: 'direct_' } } },
          { NOT: { id: { startsWith: 'passenger_' } } },
          { NOT: { id: { startsWith: 'driver_' } } },
        ],
      };
    } else if (filter === 'COMMUNITIES' || filter === 'COMMUNITY') {
      whereClause.conversation = { type: 'COMMUNITY_GROUP' };
    } else if (['RIDE_GROUP', 'COMMUNITY_GROUP', 'TRIP_GROUP', 'JOURNEY_GROUP', 'DIRECT'].includes(filter)) {
      whereClause.conversation = { type: filter };
    }
  }

  if (search && typeof search === 'string' && search.trim().length > 0) {
    const s = search.trim();
    const searchCondition = {
      OR: [
        { title: { contains: s } },
        {
          messages: {
            some: {
              content: { contains: s },
            },
          },
        },
        {
          participants: {
            some: {
              user: {
                displayName: { contains: s },
              },
            },
          },
        },
      ],
    };
    if (whereClause.conversation) {
      whereClause.conversation = {
        AND: [whereClause.conversation, searchCondition],
      };
    } else {
      whereClause.conversation = searchCondition;
    }
  }

  const participations = await prisma.conversationParticipant.findMany({
    where: whereClause,
    include: {
      conversation: {
        include: {
          ride: {
            select: {
              id: true,
              startLocationName: true,
              endLocationName: true,
              departureAt: true,
              status: true,
              driverId: true,
            },
          },
          community: {
            select: { id: true, name: true, logoUrl: true },
          },
          bikerTrip: {
            select: {
              id: true,
              title: true,
              coverImageUrl: true,
              startDate: true,
              status: true,
            },
          },
          participants: {
            include: {
              user: {
                select: { id: true, displayName: true, avatarUrl: true },
              },
            },
          },
          messages: {
            take: 1,
            orderBy: { createdAt: 'desc' },
            include: {
              sender: {
                select: { id: true, displayName: true },
              },
            },
          },
        },
      },
    },
    orderBy: {
      conversation: {
        lastMessageAt: 'desc',
      },
    },
  });

  let strangerSnapshot = null;
  try {
    const { getStrangerStoreSnapshot } = await import('../stranger/stranger.service.js');
    strangerSnapshot = getStrangerStoreSnapshot();
  } catch (_) {}

  // Unread counts for every conversation in ONE grouped query (was one COUNT
  // per conversation, fired all at once, which could drain the DB pool).
  const unreadByConversation = new Map();
  if (participations.length) {
    const unreadGroups = await prisma.chatMessage.groupBy({
      by: ['conversationId'],
      where: {
        senderId: { not: userId },
        isDeleted: false,
        OR: participations.map((p) => ({
          conversationId: p.conversation.id,
          createdAt: { gt: p.lastReadAt || new Date(0) },
          // Only what this user may see: not before they cleared the chat, and
          // nothing from people they blocked after blocking them.
          ...visibleMessagesWhere(userId, p, blockMap),
        })),
      },
      _count: { _all: true },
    });
    for (const g of unreadGroups) unreadByConversation.set(g.conversationId, g._count._all);
  }

  const results = await Promise.all(
    participations.map(async (p) => {
      const conv = p.conversation;
      const visible = visibleMessagesWhere(userId, p, blockMap);
      const unreadCount = unreadByConversation.get(conv.id) || 0;

      const meta = resolveConversationMetadata(conv, userId, strangerSnapshot);
      const otherParticipant = conv.participants?.find((part) => part.userId !== userId);

      const lastMsg =
        p.clearedAt || blockMap.size
          ? await prisma.chatMessage.findFirst({
              where: { conversationId: conv.id, isDeleted: false, ...visible },
              orderBy: { createdAt: 'desc' },
              include: { sender: { select: { id: true, displayName: true } } },
            })
          : conv.messages[0] || null;
      let formattedLastMessage = null;
      let effectiveTime = null;

      if (lastMsg) {
        effectiveTime = lastMsg.createdAt;
        formattedLastMessage = {
          id: lastMsg.id,
          conversationId: conv.id,
          senderId: lastMsg.senderId,
          content: lastMsg.content,
          messageType: lastMsg.messageType,
          createdAt: lastMsg.createdAt.toISOString(),
          sender: lastMsg.sender,
          isMe: lastMsg.senderId === userId,
        };
      } else {
        effectiveTime = conv.createdAt || new Date(0);
      }

      return {
        id: conv.id,
        uuid: conv.uuid,
        type: meta.isGroup ? conv.type : 'DIRECT',
        isGroup: meta.isGroup,
        category: meta.isGroup ? 'groups' : 'direct',
        title: meta.title,
        subtitle: meta.subtitle,
        avatarUrl: meta.avatarUrl,
        peerId: otherParticipant?.userId || otherParticipant?.user?.id || null,
        ride: conv.ride,
        community: conv.community,
        bikerTrip: conv.bikerTrip,
        lastMessage: formattedLastMessage,
        unreadCount,
        // Per-user archive (WhatsApp-style), not the global conversation flag.
        isArchived: Boolean(p.isArchived),
        isBlocked: Boolean(
          !meta.isGroup && otherParticipant?.userId && blockMap.has(otherParticipant.userId)
        ),
        lastMessageAt: effectiveTime ? new Date(effectiveTime).toISOString() : new Date(0).toISOString(),
      };
    })
  );

  // Group and deduplicate direct conversations by peerId or peer title so each peer user appears EXACTLY ONCE
  const directMap = new Map();
  const groupList = [];

  for (const item of results) {
    if (!item.isGroup && item.peerId && item.peerId === userId) {
      continue;
    }

    if (item.isGroup) {
      groupList.push(item);
    } else {
      const peerKey = item.peerId || (item.title ? item.title.trim().toLowerCase() : item.id);
      if (!directMap.has(peerKey)) {
        directMap.set(peerKey, item);
      } else {
        const existing = directMap.get(peerKey);
        const existingTime = existing.lastMessageAt ? new Date(existing.lastMessageAt).getTime() : 0;
        const itemTime = item.lastMessageAt ? new Date(item.lastMessageAt).getTime() : 0;

        existing.unreadCount = (existing.unreadCount || 0) + (item.unreadCount || 0);

        if (itemTime > existingTime) {
          existing.id = item.id;
          existing.uuid = item.uuid;
          existing.lastMessage = item.lastMessage;
          existing.lastMessageAt = item.lastMessageAt;
          existing.title = item.title;
          existing.subtitle = item.subtitle;
          existing.avatarUrl = item.avatarUrl || existing.avatarUrl;
        }
      }
    }
  }

  const finalResults = [...groupList, ...Array.from(directMap.values())];
  finalResults.sort((a, b) => {
    const timeA = a.lastMessageAt ? new Date(a.lastMessageAt).getTime() : 0;
    const timeB = b.lastMessageAt ? new Date(b.lastMessageAt).getTime() : 0;
    return timeB - timeA;
  });

  return finalResults;
};

export const getConversationMessages = async (
  userId,
  conversationId,
  { page = 1, limit = 30, before = null, beforeId = null } = {}
) => {
  // Validate or auto-provision participant membership
  const participant = await ensureConversationRecord(conversationId, userId);
  const targetConvId = participant.targetConvId || conversationId;
  const conv = participant.conversation;

  // Find other participant's last read timestamp for seen receipts
  const otherParticipant = conv?.participants?.find((p) => p.userId !== userId);
  const otherLastRead = otherParticipant?.lastReadAt
    ? new Date(otherParticipant.lastReadAt).getTime()
    : 0;

  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 30));
  const safePage = Math.max(1, Number(page) || 1);

  // Search messages in target canonical conversation OR legacy conversation ID
  const searchConvIds = targetConvId === conversationId ? [targetConvId] : [targetConvId, conversationId];

  const [myParticipant, blockMap] = await Promise.all([
    prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId: targetConvId, userId } },
      select: { clearedAt: true, isArchived: true },
    }),
    getMyBlockMap(userId),
  ]);
  const visible = visibleMessagesWhere(userId, myParticipant, blockMap);
  const peerId = otherParticipant?.userId || participant.peerUserId || null;

  // Resolve optional cursor (`before` timestamp or `beforeId` message ID) for WhatsApp-style scroll-up pagination
  let cursorDate = null;
  if (before) {
    const parsed = new Date(before);
    if (!isNaN(parsed.getTime())) {
      cursorDate = parsed;
    } else if (!beforeId) {
      beforeId = before;
    }
  }
  if (!cursorDate && beforeId) {
    const refMsg = await prisma.chatMessage.findUnique({
      where: { id: String(beforeId) },
      select: { createdAt: true },
    });
    if (refMsg?.createdAt) {
      cursorDate = refMsg.createdAt;
    }
  }

  const baseWhere = {
    conversationId: { in: searchConvIds },
    isDeleted: false,
    ...visible,
  };

  const pagedWhere = cursorDate
    ? { ...baseWhere, createdAt: { lt: cursorDate } }
    : baseWhere;

  const skip = cursorDate ? 0 : (safePage - 1) * safeLimit;

  const [messagesDesc, total] = await Promise.all([
    prisma.chatMessage.findMany({
      where: pagedWhere,
      skip,
      take: safeLimit + 1, // fetch +1 to know accurately if older messages exist
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: {
        sender: {
          select: { id: true, displayName: true, avatarUrl: true },
        },
      },
    }),
    prisma.chatMessage.count({ where: baseWhere }),
  ]);

  const hasMore = messagesDesc.length > safeLimit;
  const pageItemsDesc = hasMore ? messagesDesc.slice(0, safeLimit) : messagesDesc;

  // Only mark conversation as read on initial page load (not while scrolling up into older history)
  if (!cursorDate && safePage === 1) {
    await prisma.conversationParticipant.update({
      where: {
        conversationId_userId: { conversationId: targetConvId, userId },
      },
      data: { lastReadAt: new Date() },
    }).catch(() => {});

    // Real-time socket broadcast read receipt
    broadcastReadReceipt(userId, conversationId, targetConvId);
  }

  // Map messages and compute accurate isRead / isDelivered / status
  const peerOnline = peerId ? isUserOnline(peerId) : false;
  const peerDeliveredMs = peerId
    ? Math.max(otherLastRead, getUserLastDeliveredMs(peerId), getUserLastSeenMs(peerId))
    : otherLastRead;

  const formattedMessages = pageItemsDesc.reverse().map((m) => {
    const isMe = m.senderId === userId;
    const msgTime = new Date(m.createdAt).getTime();

    let isRead = false;
    let isDelivered = false;
    let status = 'SENT';

    if (isMe) {
      if (otherLastRead >= msgTime) {
        isRead = true;
        isDelivered = true;
        status = 'READ';
      } else if (peerOnline || peerDeliveredMs >= msgTime) {
        isRead = false;
        isDelivered = true;
        status = 'DELIVERED';
      } else {
        isRead = false;
        isDelivered = false;
        status = 'SENT';
      }
    } else {
      isRead = true;
      isDelivered = true;
      status = 'READ';
    }

    return {
      id: m.id,
      conversationId: targetConvId,
      senderId: m.senderId,
      senderName: m.sender?.displayName || 'User',
      senderAvatar: m.sender?.avatarUrl || '',
      content: m.content,
      messageType: m.messageType,
      latitude: m.latitude,
      longitude: m.longitude,
      mediaUrl: m.mediaUrl,
      isMe,
      isRead,
      isDelivered,
      status, // 'READ' | 'DELIVERED' | 'SENT'
      createdAt: m.createdAt.toISOString(),
      sender: m.sender,
    };
  });

  const oldestMsg = formattedMessages[0] || null;

  return {
    conversationId: targetConvId,
    isArchived: Boolean(myParticipant?.isArchived),
    isBlocked: Boolean(peerId && blockMap.has(peerId)),
    peerId,
    messages: formattedMessages,
    pagination: {
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
      hasMore,
      nextCursor: oldestMsg ? oldestMsg.createdAt : null,
      oldestCreatedAt: oldestMsg ? oldestMsg.createdAt : null,
      oldestMessageId: oldestMsg ? oldestMsg.id : null,
    },
  };
};

export const sendChatMessage = async (userId, conversationId, data) => {
  const participant = await ensureConversationRecord(conversationId, userId);
  const targetConvId = participant.targetConvId || conversationId;

  if (participant.conversation && participant.conversation.isArchived) {
    throw new ApiError(400, 'This conversation has been archived and is read-only');
  }
  if (participant.peerUserId && (await hasBlocked(userId, participant.peerUserId))) {
    throw new ApiError(400, 'You blocked this contact. Unblock them to send a message.', [], '', 'CONTACT_BLOCKED');
  }

  const message = await prisma.chatMessage.create({
    data: {
      conversationId: targetConvId,
      senderId: userId,
      messageType: data.messageType || 'TEXT',
      content: data.content ? data.content.trim() : '',
      latitude: data.latitude ? String(data.latitude) : null,
      longitude: data.longitude ? String(data.longitude) : null,
      mediaUrl: data.mediaUrl,
    },
    include: {
      sender: {
        select: { id: true, displayName: true, avatarUrl: true },
      },
    },
  });

  await Promise.all([
    prisma.conversation.update({
      where: { id: targetConvId },
      data: { lastMessageAt: new Date() },
    }),
    prisma.conversationParticipant.update({
      where: {
        conversationId_userId: { conversationId: targetConvId, userId },
      },
      data: { lastReadAt: new Date() },
    }),
  ]);

  // Broadcast via Socket.io if active
  try {
    const io = getIO();
    const recipientIds = new Set();
    if (participant.conversation && participant.conversation.participants) {
      participant.conversation.participants.forEach((p) => {
        if (p.userId !== userId) recipientIds.add(p.userId);
      });
    }
    if (participant.peerUserId && participant.peerUserId !== userId) {
      recipientIds.add(participant.peerUserId);
    }

    // People who blocked the sender silently never receive it (WhatsApp-style).
    const silent = await recipientsWhoBlocked(userId, [...recipientIds]);
    silent.forEach((id) => recipientIds.delete(id));
    await unhideConversationFor(targetConvId, [userId, ...recipientIds]);

    let anyRecipientOnline = false;
    recipientIds.forEach((recipientId) => {
      if (isUserOnline(recipientId)) {
        anyRecipientOnline = true;
        markUserDelivered(recipientId);
      }
    });

    const payload = {
      id: message.id,
      conversationId: targetConvId,
      aliasConversationId: conversationId !== targetConvId ? conversationId : undefined,
      senderId: message.senderId,
      senderName: message.sender?.displayName || 'User',
      senderAvatar: message.sender?.avatarUrl,
      content: message.content,
      messageType: message.messageType,
      latitude: message.latitude,
      longitude: message.longitude,
      mediaUrl: message.mediaUrl,
      isRead: false,
      isDelivered: anyRecipientOnline,
      status: anyRecipientOnline ? 'DELIVERED' : 'SENT',
      createdAt: message.createdAt.toISOString(),
    };

    const roomEmit = (room) => {
      let target = io.to(room);
      silent.forEach((id) => {
        target = target.except(`user:${id}`);
      });
      target.emit('new_message', payload);
    };
    roomEmit(`conv:${targetConvId}`);
    if (conversationId !== targetConvId) roomEmit(`conv:${conversationId}`);

    const msgPreview = message.messageType === 'LOCATION_SHARE'
      ? '📍 Shared a location'
      : message.messageType === 'IMAGE'
      ? (message.content?.trim() ? `📷 ${message.content.trim()}` : '📷 Sent a photo')
      : message.messageType === 'MISSED_CALL'
      ? '📞 Missed call'
      : (message.content?.trim() || 'New message');

    recipientIds.forEach((recipientId) => {
      io.to(`user:${recipientId}`).emit('message_notification', {
        id: message.id,
        messageId: message.id,
        conversationId: targetConvId,
        conversationType: participant.conversation?.type || 'DIRECT',
        senderId: userId,
        senderName: message.sender.displayName,
        senderAvatar: message.sender.avatarUrl || '',
        preview: msgPreview,
        createdAt: message.createdAt,
      });
      io.to(`user:${recipientId}`).emit('new_message', payload);

      // WhatsApp-style FCM Push Notification (works in background & killed state)
      createNotification({
        userId: recipientId,
        type: 'CHAT_MESSAGE',
        title: message.sender?.displayName || 'New Message',
        message: msgPreview,
        data: {
          messageId: message.id,
          conversationId: targetConvId,
          senderId: userId,
          senderName: message.sender?.displayName || 'User',
          senderAvatar: message.sender?.avatarUrl || '',
          route: '/chat-conversation',
        },
        sendPush: true,
      }).catch((e) => console.warn('Failed to dispatch REST chat push notification:', e.message));
    });
  } catch (err) {
    // Socket broadcast is best-effort for REST endpoint
  }

  return message;
};

export const markAsRead = async (userId, conversationId) => {
  const peerUserId = await resolvePeerUserId(conversationId, userId);
  const targetConvId = peerUserId
    ? `direct_${[userId, peerUserId].sort().join('_')}`
    : conversationId;

  await prisma.conversationParticipant.update({
    where: {
      conversationId_userId: {
        conversationId: targetConvId,
        userId,
      },
    },
    data: { lastReadAt: new Date() },
  }).catch(() => {});

  // Real-time socket broadcast read receipt
  broadcastReadReceipt(userId, conversationId, targetConvId);

  return { conversationId: targetConvId, readAt: new Date() };
};
