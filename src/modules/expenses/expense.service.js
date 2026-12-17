import crypto from 'crypto';
import { prisma } from '../../config/db.js';
import { ApiError } from '../../utils/apiError.js';
import { toAbsoluteUrl } from '../../utils/urlHelper.js';
import { DEFAULT_CATEGORIES, DEFAULT_CATEGORY_KEYS, guessCategoryKey } from './expense.categories.js';
import { computeShares, computeBalances, simplifyDebts, toPaise, toRupees } from './expense.math.js';
import { getStrangerGroupMembers } from '../stranger/stranger.service.js';

const TRIP_TYPES = new Set(['STRANGER_TRIP', 'BIKER_TRIP', 'MEETUP', 'RIDE']);
const num = (d) => (d == null ? null : Number(d));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const newJoinCode = () => crypto.randomBytes(5).toString('base64url').replace(/[-_]/g, '').slice(0, 6).toUpperCase().padEnd(6, 'X');

const createGroupRecord = async (data, memberIds) => {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await prisma.expenseGroup.create({
        data: {
          ...data,
          joinCode: newJoinCode(),
          members: {
            create: Array.from(new Set(memberIds)).map((userId) => ({
              userId,
              role: userId === data.createdById ? 'OWNER' : 'MEMBER',
            })),
          },
        },
      });
    } catch (e) {
      if (e?.code === 'P2002' && String(e?.meta?.target || '').includes('join_code')) continue;
      throw e;
    }
  }
  throw new ApiError(500, 'Could not create the expense book, please try again');
};

/** Loads the book and checks the user is an active member. */
const requireMember = async (groupId, userId) => {
  const group = await prisma.expenseGroup.findUnique({
    where: { id: groupId },
    include: { members: { where: { isActive: true } } },
  });
  if (!group) throw new ApiError(404, 'Expense book not found');
  const me = group.members.find((m) => m.userId === userId);
  if (!me) throw new ApiError(403, 'You are not a member of this expense book');
  return { group, me, memberIds: group.members.map((m) => m.userId) };
};

const requireOwner = (me) => {
  if (me.role !== 'OWNER') throw new ApiError(403, 'Only the book owner can do this');
};

const loadUsers = async (ids) => {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return new Map();
  const [users, upis] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, displayName: true, username: true, avatarUrl: true },
    }),
    prisma.savedUpi.findMany({
      where: { userId: { in: unique } },
      orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
      select: { userId: true, upiId: true },
    }).catch(() => []),
  ]);
  const upiByUser = new Map();
  for (const u of upis) if (!upiByUser.has(u.userId)) upiByUser.set(u.userId, u.upiId);
  return new Map(users.map((u) => [u.id, {
    id: u.id,
    name: u.displayName || u.username || 'Member',
    username: u.username,
    avatarUrl: u.avatarUrl ? toAbsoluteUrl(u.avatarUrl) : null,
    upiId: upiByUser.get(u.id) || null,
  }]));
};

const userCard = (users, id) => users.get(id) || { id, name: 'Former member', username: null, avatarUrl: null, upiId: null };

/** Defaults (trip- or daily-first by book type) + the book's custom categories. */
const categoriesFor = (group, custom = []) => {
  const flavour = group.type === 'SOLO' ? 'solo' : 'trip';
  const defaults = [...DEFAULT_CATEGORIES]
    .sort((a, b) => Number(b.forTypes.includes(flavour)) - Number(a.forTypes.includes(flavour)))
    .map(({ key, name, icon, color, forTypes }) => ({ key, name, icon, color, isCustom: false, suggested: forTypes.includes(flavour) }));
  const customs = custom.map((c) => ({ key: `c_${c.id}`, id: c.id, name: c.name, icon: c.icon, color: c.color, isCustom: true, suggested: true }));
  return [...defaults, ...customs];
};

const validCategoryKey = async (groupId, key) => {
  if (DEFAULT_CATEGORY_KEYS.has(key)) return true;
  if (key?.startsWith('c_')) {
    const c = await prisma.expenseCategory.findFirst({ where: { id: key.slice(2), groupId }, select: { id: true } });
    return Boolean(c);
  }
  return false;
};

const formatExpense = (e, users) => ({
  id: e.id,
  title: e.title,
  amount: num(e.amount),
  categoryKey: e.categoryKey,
  splitType: e.splitType,
  note: e.note,
  spentAt: e.spentAt,
  createdAt: e.createdAt,
  paidBy: userCard(users, e.paidById),
  createdById: e.createdById,
  shares: e.shares.map((s) => ({ user: userCard(users, s.userId), amount: num(s.amount), value: num(s.value) })),
});

const formatSettlement = (s, users) => ({
  id: s.id,
  from: userCard(users, s.fromUserId),
  to: userCard(users, s.toUserId),
  amount: num(s.amount),
  method: s.method,
  note: s.note,
  createdAt: s.createdAt,
  createdById: s.createdById,
});

/** Totals per category vs. budgets; status: ok | warning (>= 80%) | over. */
/** True when [date] is in the current calendar month (India time, where the users are). */
const isThisMonth = (date) => {
  const ist = (d) => new Date(new Date(d).getTime() + 330 * 60 * 1000); // UTC+5:30
  const a = ist(date);
  const b = ist(Date.now());
  return a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth();
};

const budgetSummary = (group, budgets, expenses) => {
  const spentBy = new Map();
  let totalSpent = 0;
  for (const e of expenses) {
    const p = toPaise(e.amount);
    totalSpent += p;
    spentBy.set(e.categoryKey, (spentBy.get(e.categoryKey) || 0) + p);
  }
  const status = (spent, limit) => {
    if (!limit) return 'none';
    if (spent > limit) return 'over';
    return spent >= limit * 0.8 ? 'warning' : 'ok';
  };
  const totalLimit = group.totalBudget != null ? toPaise(group.totalBudget) : null;
  return {
    total: {
      budget: totalLimit != null ? toRupees(totalLimit) : null,
      spent: toRupees(totalSpent),
      remaining: totalLimit != null ? toRupees(totalLimit - totalSpent) : null,
      percentUsed: totalLimit ? Math.round((totalSpent / totalLimit) * 100) : null,
      status: status(totalSpent, totalLimit),
    },
    categories: budgets.map((b) => {
      const limit = toPaise(b.amount);
      const spent = spentBy.get(b.categoryKey) || 0;
      return {
        categoryKey: b.categoryKey,
        budget: toRupees(limit),
        spent: toRupees(spent),
        remaining: toRupees(limit - spent),
        percentUsed: limit ? Math.round((spent / limit) * 100) : 0,
        status: status(spent, limit),
      };
    }),
  };
};

const groupSummaryFor = (group, userId, expenses, settlements) => {
  const memberIds = group.members.map((m) => m.userId);
  const bal = computeBalances(memberIds, expenses, settlements);
  let totalSpent = 0;
  let myShare = 0;
  for (const e of expenses) {
    totalSpent += toPaise(e.amount);
    const mine = e.shares.find((s) => s.userId === userId);
    if (mine) myShare += toPaise(mine.amount);
  }
  return {
    totalSpent: toRupees(totalSpent),
    myShare: toRupees(myShare),
    myBalance: toRupees(bal.get(userId) || 0), // + they owe me, - I owe
  };
};

const loadLedger = (groupId) => Promise.all([
  prisma.expense.findMany({ where: { groupId }, include: { shares: true }, orderBy: [{ spentAt: 'desc' }, { createdAt: 'desc' }] }),
  prisma.expenseSettlement.findMany({ where: { groupId }, orderBy: { createdAt: 'desc' } }),
]);

// ---------------------------------------------------------------------------
// Books
// ---------------------------------------------------------------------------

export const getDefaultCategories = () => DEFAULT_CATEGORIES;

export const listGroups = async (userId, { includeArchived = false } = {}) => {
  const groups = await prisma.expenseGroup.findMany({
    where: {
      members: { some: { userId, isActive: true } },
      type: { not: 'SOLO' },
      ...(includeArchived ? {} : { isArchived: false }),
    },
    include: { members: { where: { isActive: true } } },
    orderBy: { updatedAt: 'desc' },
  });
  if (groups.length === 0) return [];

  const ids = groups.map((g) => g.id);
  const [expenses, settlements] = await Promise.all([
    prisma.expense.findMany({ where: { groupId: { in: ids } }, include: { shares: true } }),
    prisma.expenseSettlement.findMany({ where: { groupId: { in: ids } } }),
  ]);
  const users = await loadUsers(groups.flatMap((g) => g.members.map((m) => m.userId)).slice(0, 500));

  return groups.map((g) => {
    const gx = expenses.filter((e) => e.groupId === g.id);
    const gs = settlements.filter((s) => s.groupId === g.id);
    return {
      id: g.id,
      name: g.name,
      emoji: g.emoji,
      type: g.type,
      linkId: g.linkId,
      isArchived: g.isArchived,
      updatedAt: g.updatedAt,
      memberCount: g.members.length,
      members: g.members.slice(0, 5).map((m) => userCard(users, m.userId)),
      totalBudget: num(g.totalBudget),
      expenseCount: gx.length,
      ...groupSummaryFor(g, userId, gx, gs),
      // Who I pay / who pays me in this book (same simplified plan as the book screen).
      withMe: simplifyDebts(computeBalances(g.members.map((m) => m.userId), gx, gs))
        .filter((d) => d.fromUserId === userId || d.toUserId === userId)
        .map((d) => ({
          user: userCard(users, d.fromUserId === userId ? d.toUserId : d.fromUserId),
          amount: d.amount,
          iPay: d.fromUserId === userId,
        })),
    };
  });
};

export const createGroup = async (userId, { name, emoji, totalBudget, memberUserIds = [] }) => {
  const valid = memberUserIds.length
    ? (await prisma.user.findMany({ where: { id: { in: memberUserIds } }, select: { id: true } })).map((u) => u.id)
    : [];
  return getGroupDetail((await createGroupRecord({
    name: name.trim(),
    emoji: emoji || null,
    type: 'CUSTOM',
    createdById: userId,
    totalBudget: totalBudget ?? null,
  }, [userId, ...valid])).id, userId);
};

/**
 * Get-or-create the shared book for a trip. Biker Club trips pull in the
 * organiser and accepted riders automatically; other trips use the join code.
 */
export const openLinkedGroup = async (userId, { type, linkId, name, emoji }) => {
  if (!TRIP_TYPES.has(type)) throw new ApiError(400, 'Unsupported trip type');
  let group = await prisma.expenseGroup.findFirst({ where: { type, linkId }, orderBy: { createdAt: 'asc' } });

  let tripMemberIds = [];
  if (type === 'BIKER_TRIP') {
    const trip = await prisma.bikerTrip.findFirst({
      where: { OR: [{ id: linkId }, { uuid: linkId }] },
      select: { organizerId: true, title: true },
    });
    if (!trip) throw new ApiError(404, 'Trip not found');
    const members = await prisma.tripMember.findMany({
      where: { trip: { OR: [{ id: linkId }, { uuid: linkId }] }, status: 'ACCEPTED' },
      select: { userId: true },
    });
    tripMemberIds = [trip.organizerId, ...members.map((m) => m.userId)];
    if (!tripMemberIds.includes(userId)) throw new ApiError(403, 'Only riders of this trip can open its expense book');
    name = name || trip.title;
  } else if (type === 'STRANGER_TRIP' || type === 'MEETUP') {
    const info = getStrangerGroupMembers(type, linkId);
    if (!info) throw new ApiError(404, type === 'MEETUP' ? 'Meetup not found' : 'Trip not found');
    tripMemberIds = info.memberIds;
    if (!tripMemberIds.includes(userId)) {
      throw new ApiError(403, type === 'MEETUP'
        ? 'Join the meetup first to see its expenses'
        : 'Only the host and confirmed travellers can open this trip\'s expenses');
    }
    name = name || info.title;
  }

  if (!group) {
    group = await createGroupRecord({
      name: (name || 'Trip expenses').slice(0, 80),
      emoji: emoji || (type === 'BIKER_TRIP' ? '🏍️' : type === 'MEETUP' ? '☕' : '🧳'),
      type,
      linkId,
      createdById: userId,
    }, [userId, ...tripMemberIds]);
  } else {
    // Keep the book's members in step with the trip (new riders / RSVPs),
    // and always include the caller (verified above, or via join code).
    await addMembersInternal(group.id, Array.from(new Set([userId, ...tripMemberIds])));
  }
  return getGroupDetail(group.id, userId);
};

const addMembersInternal = async (groupId, userIds) => {
  for (const uid of userIds) {
    await prisma.expenseGroupMember.upsert({
      where: { groupId_userId: { groupId, userId: uid } },
      update: { isActive: true },
      create: { groupId, userId: uid },
    });
  }
};

/** The user's personal tracker (created on first use). */
export const getSoloGroup = async (userId) => {
  let group = await prisma.expenseGroup.findFirst({ where: { type: 'SOLO', createdById: userId } });
  if (!group) {
    group = await createGroupRecord({ name: 'My spending', emoji: '👛', type: 'SOLO', createdById: userId }, [userId]);
  }
  return getGroupDetail(group.id, userId);
};

export const joinByCode = async (userId, code) => {
  const group = await prisma.expenseGroup.findUnique({ where: { joinCode: String(code).trim().toUpperCase() } });
  if (!group || group.type === 'SOLO') throw new ApiError(404, 'No expense book with that code');
  if (group.isArchived) throw new ApiError(400, 'This expense book is closed');
  await addMembersInternal(group.id, [userId]);
  return getGroupDetail(group.id, userId);
};

export const addMember = async (userId, groupId, { phone, username, userId: targetId }) => {
  const { group } = await requireMember(groupId, userId);
  if (group.type === 'SOLO') throw new ApiError(400, 'The personal tracker has no other members');
  const cleanPhone = phone ? String(phone).replace(/[^\d+]/g, '') : null;
  const target = await prisma.user.findFirst({
    where: targetId ? { id: targetId }
      : username ? { username: String(username).replace(/^@/, '') }
      : cleanPhone ? { OR: [{ phone: cleanPhone }, { phone: `+91${cleanPhone.slice(-10)}` }] }
      : { id: '__none__' },
    select: { id: true },
  });
  if (!target) throw new ApiError(404, 'No SharingWala user found. Share the join code instead.');
  await addMembersInternal(groupId, [target.id]);
  return getGroupDetail(groupId, userId);
};

/** Leave (self) or remove (owner). Only when that person's balance is settled. */
export const removeMember = async (userId, groupId, targetUserId) => {
  const { group, me, memberIds } = await requireMember(groupId, userId);
  if (targetUserId !== userId) requireOwner(me);
  if (!memberIds.includes(targetUserId)) throw new ApiError(404, 'Not a member');
  const owner = group.members.find((m) => m.role === 'OWNER');
  if (owner?.userId === targetUserId && memberIds.length > 1) {
    throw new ApiError(400, 'The owner cannot leave while others are in the book');
  }
  const [expenses, settlements] = await loadLedger(groupId);
  const bal = computeBalances(memberIds, expenses, settlements).get(targetUserId) || 0;
  if (bal !== 0) {
    throw new ApiError(400, `Settle up first: balance is ₹${Math.abs(toRupees(bal))} ${bal > 0 ? 'to receive' : 'to pay'}`);
  }
  await prisma.expenseGroupMember.update({
    where: { groupId_userId: { groupId, userId: targetUserId } },
    data: { isActive: false },
  });
  return { left: true };
};

export const updateGroup = async (userId, groupId, data) => {
  const { me } = await requireMember(groupId, userId);
  requireOwner(me);
  await prisma.expenseGroup.update({
    where: { id: groupId },
    data: {
      ...(data.name != null && { name: data.name.trim() }),
      ...(data.emoji !== undefined && { emoji: data.emoji || null }),
      ...(data.totalBudget !== undefined && { totalBudget: data.totalBudget }),
      ...(data.isArchived != null && { isArchived: data.isArchived }),
    },
  });
  return getGroupDetail(groupId, userId);
};

export const deleteGroup = async (userId, groupId) => {
  const { me } = await requireMember(groupId, userId);
  requireOwner(me);
  await prisma.expenseGroup.delete({ where: { id: groupId } });
  return { deleted: true };
};

/** Everything a book screen needs in one call. */
export const getGroupDetail = async (groupId, userId) => {
  const { group, me, memberIds } = await requireMember(groupId, userId);
  const [[expenses, settlements], budgets, custom] = await Promise.all([
    loadLedger(groupId),
    prisma.expenseBudget.findMany({ where: { groupId } }),
    prisma.expenseCategory.findMany({ where: { groupId }, orderBy: { createdAt: 'asc' } }),
  ]);
  const involved = [...memberIds, ...expenses.flatMap((e) => [e.paidById, ...e.shares.map((s) => s.userId)]),
    ...settlements.flatMap((s) => [s.fromUserId, s.toUserId])];
  const users = await loadUsers(involved);
  const balances = computeBalances(memberIds, expenses, settlements);
  // Former members who still have a balance must stay visible.
  for (const id of balances.keys()) if (!memberIds.includes(id) && balances.get(id) === 0) balances.delete(id);

  return {
    id: group.id,
    name: group.name,
    emoji: group.emoji,
    type: group.type,
    linkId: group.linkId,
    currency: group.currency,
    joinCode: group.type === 'SOLO' ? null : group.joinCode,
    isArchived: group.isArchived,
    myRole: me.role,
    me: userCard(users, userId),
    members: group.members.map((m) => ({ ...userCard(users, m.userId), role: m.role })),
    categories: categoriesFor(group, custom),
    expenses: expenses.map((e) => formatExpense(e, users)),
    settlements: settlements.map((s) => formatSettlement(s, users)),
    balances: Array.from(balances.entries())
      .map(([id, p]) => ({ user: userCard(users, id), balance: toRupees(p) }))
      .sort((a, b) => b.balance - a.balance),
    suggestedSettlements: simplifyDebts(balances).map((d) => ({
      from: userCard(users, d.fromUserId),
      to: userCard(users, d.toUserId),
      amount: d.amount,
    })),
    // The personal tracker's budget is monthly: count only this month's spending.
    budget: budgetSummary(group, budgets, group.type === 'SOLO' ? expenses.filter((e) => isThisMonth(e.spentAt)) : expenses),
    summary: groupSummaryFor(group, userId, expenses, settlements),
  };
};

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

const buildExpenseData = async (group, memberIds, userId, body) => {
  const isSolo = group.type === 'SOLO';
  const paidById = isSolo ? userId : body.paidById || userId;
  // A former member can still appear on old expenses, but new ones need current members.
  if (!memberIds.includes(paidById)) throw new ApiError(400, 'The payer must be a member of the book');

  const splitType = isSolo ? 'EQUAL' : body.splitType || 'EQUAL';
  const participants = isSolo
    ? [{ userId }]
    : (body.splits?.length ? body.splits : memberIds.map((id) => ({ userId: id })));
  const outsider = participants.find((p) => !memberIds.includes(p.userId));
  if (outsider) throw new ApiError(400, 'Everyone in the split must be a member of the book');

  let shares;
  try {
    shares = computeShares(body.amount, splitType, participants);
  } catch (e) {
    throw new ApiError(400, e.message);
  }

  const categoryKey = body.categoryKey || guessCategoryKey(body.title);
  if (!(await validCategoryKey(group.id, categoryKey))) throw new ApiError(400, 'Unknown category');

  return {
    title: body.title.trim(),
    amount: body.amount,
    categoryKey,
    paidById,
    splitType,
    note: body.note?.trim() || null,
    spentAt: body.spentAt ? new Date(body.spentAt) : new Date(),
    shares: shares.filter((s) => s.amount > 0 || splitType !== 'EQUAL'),
  };
};

export const addExpense = async (userId, groupId, body) => {
  const { group, memberIds } = await requireMember(groupId, userId);
  if (group.isArchived) throw new ApiError(400, 'This expense book is closed');
  const { shares, ...data } = await buildExpenseData(group, memberIds, userId, body);
  const created = await prisma.expense.create({
    data: { ...data, groupId, createdById: userId, shares: { create: shares } },
    include: { shares: true },
  });
  await prisma.expenseGroup.update({ where: { id: groupId }, data: { updatedAt: new Date() } });
  const users = await loadUsers([created.paidById, ...created.shares.map((s) => s.userId)]);
  return formatExpense(created, users);
};

export const updateExpense = async (userId, groupId, expenseId, body) => {
  const { group, me, memberIds } = await requireMember(groupId, userId);
  const existing = await prisma.expense.findFirst({ where: { id: expenseId, groupId } });
  if (!existing) throw new ApiError(404, 'Expense not found');
  if (existing.createdById !== userId && existing.paidById !== userId && me.role !== 'OWNER') {
    throw new ApiError(403, 'Only the person who added or paid this expense can edit it');
  }
  const { shares, ...data } = await buildExpenseData(group, memberIds, userId, body);
  const updated = await prisma.$transaction(async (tx) => {
    await tx.expenseShare.deleteMany({ where: { expenseId } });
    return tx.expense.update({
      where: { id: expenseId },
      data: { ...data, shares: { create: shares } },
      include: { shares: true },
    });
  });
  const users = await loadUsers([updated.paidById, ...updated.shares.map((s) => s.userId)]);
  return formatExpense(updated, users);
};

export const deleteExpense = async (userId, groupId, expenseId) => {
  const { me } = await requireMember(groupId, userId);
  const existing = await prisma.expense.findFirst({ where: { id: expenseId, groupId } });
  if (!existing) throw new ApiError(404, 'Expense not found');
  if (existing.createdById !== userId && existing.paidById !== userId && me.role !== 'OWNER') {
    throw new ApiError(403, 'Only the person who added or paid this expense can delete it');
  }
  await prisma.expense.delete({ where: { id: expenseId } });
  return { deleted: true };
};

// ---------------------------------------------------------------------------
// Settle up (record only — money moves outside the app)
// ---------------------------------------------------------------------------

export const addSettlement = async (userId, groupId, { fromUserId, toUserId, amount, method = 'CASH', note }) => {
  const { group, memberIds } = await requireMember(groupId, userId);
  if (group.type === 'SOLO') throw new ApiError(400, 'Nothing to settle in a personal tracker');
  if (fromUserId === toUserId) throw new ApiError(400, 'Pick two different people');
  if (userId !== fromUserId && userId !== toUserId) {
    throw new ApiError(403, 'Only the payer or the receiver can record a settlement');
  }
  const [expenses, settlements] = await loadLedger(groupId);
  const bal = computeBalances(memberIds, expenses, settlements);
  if (!bal.has(fromUserId) || !bal.has(toUserId)) throw new ApiError(400, 'Both people must be in this book');
  const owes = -(bal.get(fromUserId) || 0);
  if (toPaise(amount) > Math.max(owes, 0) + 1) {
    throw new ApiError(400, owes > 0
      ? `That is more than they owe (₹${toRupees(owes)})`
      : 'This person does not owe anything right now');
  }
  const s = await prisma.expenseSettlement.create({
    data: { groupId, fromUserId, toUserId, amount, method, note: note?.trim() || null, createdById: userId },
  });
  const users = await loadUsers([fromUserId, toUserId]);
  return formatSettlement(s, users);
};

export const deleteSettlement = async (userId, groupId, settlementId) => {
  const { me } = await requireMember(groupId, userId);
  const s = await prisma.expenseSettlement.findFirst({ where: { id: settlementId, groupId } });
  if (!s) throw new ApiError(404, 'Settlement not found');
  if (s.createdById !== userId && me.role !== 'OWNER') throw new ApiError(403, 'Only who recorded it can undo it');
  await prisma.expenseSettlement.delete({ where: { id: settlementId } });
  return { deleted: true };
};

// ---------------------------------------------------------------------------
// Budgets & categories
// ---------------------------------------------------------------------------

export const setBudgets = async (userId, groupId, { totalBudget, categories = [] }) => {
  const { group, me } = await requireMember(groupId, userId);
  if (group.type !== 'SOLO') requireOwner(me);
  for (const c of categories) {
    if (!(await validCategoryKey(groupId, c.categoryKey))) throw new ApiError(400, `Unknown category ${c.categoryKey}`);
  }
  await prisma.$transaction([
    prisma.expenseGroup.update({ where: { id: groupId }, data: { totalBudget: totalBudget ?? null } }),
    prisma.expenseBudget.deleteMany({ where: { groupId } }),
    ...categories.filter((c) => c.amount > 0).map((c) =>
      prisma.expenseBudget.create({ data: { groupId, categoryKey: c.categoryKey, amount: c.amount } })),
  ]);
  return getGroupDetail(groupId, userId);
};

export const addCategory = async (userId, groupId, { name, icon, color }) => {
  await requireMember(groupId, userId);
  const clean = name.trim();
  if (DEFAULT_CATEGORIES.some((c) => c.name.toLowerCase() === clean.toLowerCase())) {
    throw new ApiError(400, 'That category already exists');
  }
  try {
    const c = await prisma.expenseCategory.create({
      data: { groupId, name: clean, icon: icon || 'label', color: color || '#64748B', createdById: userId },
    });
    return { key: `c_${c.id}`, id: c.id, name: c.name, icon: c.icon, color: c.color, isCustom: true, suggested: true };
  } catch (e) {
    if (e?.code === 'P2002') throw new ApiError(400, 'That category already exists');
    throw e;
  }
};

export const deleteCategory = async (userId, groupId, categoryId) => {
  await requireMember(groupId, userId);
  const c = await prisma.expenseCategory.findFirst({ where: { id: categoryId, groupId } });
  if (!c) throw new ApiError(404, 'Category not found');
  const key = `c_${c.id}`;
  // Expenses keep their money; they just move to "Other".
  await prisma.$transaction([
    prisma.expense.updateMany({ where: { groupId, categoryKey: key }, data: { categoryKey: 'other' } }),
    prisma.expenseBudget.deleteMany({ where: { groupId, categoryKey: key } }),
    prisma.expenseCategory.delete({ where: { id: categoryId } }),
  ]);
  return { deleted: true };
};

// ---------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------

const dayKey = (d) => new Date(d).toISOString().slice(0, 10);
const monthKey = (d) => new Date(d).toISOString().slice(0, 7);

/** Charts for one book: by category, by person (paid vs share), by day. */
export const getGroupInsights = async (userId, groupId) => {
  const { group, memberIds } = await requireMember(groupId, userId);
  const [expenses, custom] = await Promise.all([
    prisma.expense.findMany({ where: { groupId }, include: { shares: true }, orderBy: { spentAt: 'asc' } }),
    prisma.expenseCategory.findMany({ where: { groupId } }),
  ]);
  const cats = new Map(categoriesFor(group, custom).map((c) => [c.key, c]));
  const users = await loadUsers([...memberIds, ...expenses.map((e) => e.paidById)]);

  const byCat = new Map();
  const byDay = new Map();
  const paid = new Map();
  const share = new Map();
  let total = 0;
  for (const e of expenses) {
    const p = toPaise(e.amount);
    total += p;
    byCat.set(e.categoryKey, (byCat.get(e.categoryKey) || 0) + p);
    byDay.set(dayKey(e.spentAt), (byDay.get(dayKey(e.spentAt)) || 0) + p);
    paid.set(e.paidById, (paid.get(e.paidById) || 0) + p);
    for (const s of e.shares) share.set(s.userId, (share.get(s.userId) || 0) + toPaise(s.amount));
  }
  const days = byDay.size || 1;
  return {
    total: toRupees(total),
    expenseCount: expenses.length,
    averagePerDay: toRupees(Math.round(total / days)),
    byCategory: Array.from(byCat.entries())
      .map(([key, p]) => ({ ...(cats.get(key) || { key, name: 'Other', icon: 'more_horiz', color: '#64748B' }), amount: toRupees(p), percent: total ? Math.round((p / total) * 100) : 0 }))
      .sort((a, b) => b.amount - a.amount),
    byMember: Array.from(new Set([...paid.keys(), ...share.keys()])).map((id) => ({
      user: userCard(users, id),
      paid: toRupees(paid.get(id) || 0),
      share: toRupees(share.get(id) || 0),
    })).sort((a, b) => b.paid - a.paid),
    byDay: Array.from(byDay.entries()).map(([date, p]) => ({ date, amount: toRupees(p) })),
  };
};

/**
 * "My spending" across every book: only MY share of each expense counts
 * (in the solo tracker that's the whole amount). Last `months` months.
 */
export const getMyInsights = async (userId, { months = 6 } = {}) => {
  const since = new Date();
  since.setMonth(since.getMonth() - (Math.min(Math.max(Number(months) || 6, 1), 24) - 1), 1);
  since.setHours(0, 0, 0, 0);

  const shares = await prisma.expenseShare.findMany({
    where: { userId, expense: { spentAt: { gte: since } } },
    include: { expense: { select: { categoryKey: true, spentAt: true, groupId: true, title: true } } },
  });
  const groupIds = Array.from(new Set(shares.map((s) => s.expense.groupId)));
  const [groups, custom] = await Promise.all([
    prisma.expenseGroup.findMany({ where: { id: { in: groupIds } }, select: { id: true, name: true, emoji: true, type: true } }),
    prisma.expenseCategory.findMany({ where: { groupId: { in: groupIds } } }),
  ]);
  const catInfo = new Map([
    ...DEFAULT_CATEGORIES.map((c) => [c.key, { key: c.key, name: c.name, icon: c.icon, color: c.color }]),
    ...custom.map((c) => [`c_${c.id}`, { key: `c_${c.id}`, name: c.name, icon: c.icon, color: c.color }]),
  ]);

  const byMonth = new Map();
  const byCat = new Map();
  const byGroup = new Map();
  let total = 0;
  for (const s of shares) {
    const p = toPaise(s.amount);
    total += p;
    const m = monthKey(s.expense.spentAt);
    byMonth.set(m, (byMonth.get(m) || 0) + p);
    // Custom categories of different books can share a name: merge by name.
    const info = catInfo.get(s.expense.categoryKey) || catInfo.get('other');
    const ck = info.name.toLowerCase();
    const prev = byCat.get(ck) || { ...info, p: 0 };
    prev.p += p;
    byCat.set(ck, prev);
    byGroup.set(s.expense.groupId, (byGroup.get(s.expense.groupId) || 0) + p);
  }

  const monthsList = [];
  for (let d = new Date(since); d <= new Date(); d.setMonth(d.getMonth() + 1)) {
    const k = monthKey(new Date(Date.UTC(d.getFullYear(), d.getMonth(), 15)));
    monthsList.push({ month: k, amount: toRupees(byMonth.get(k) || 0) });
  }
  const thisMonth = monthsList[monthsList.length - 1]?.amount || 0;
  const lastMonth = monthsList[monthsList.length - 2]?.amount || 0;

  return {
    total: toRupees(total),
    thisMonth,
    lastMonth,
    changePercent: lastMonth ? Math.round(((thisMonth - lastMonth) / lastMonth) * 100) : null,
    byMonth: monthsList,
    byCategory: Array.from(byCat.values())
      .map(({ p, ...c }) => ({ ...c, amount: toRupees(p), percent: total ? Math.round((p / total) * 100) : 0 }))
      .sort((a, b) => b.amount - a.amount),
    byGroup: groups
      .map((g) => ({ id: g.id, name: g.name, emoji: g.emoji, type: g.type, amount: toRupees(byGroup.get(g.id) || 0) }))
      .sort((a, b) => b.amount - a.amount),
  };
};

/**
 * People search for "add member": matches @username prefix or display name,
 * or an exact 10-digit phone. Never returns phone numbers. Marks people who
 * are already in the book.
 */
export const searchPeople = async (userId, { q, groupId }) => {
  const raw = String(q || '').trim().replace(/^@/, '');
  if (raw.length < 2) return [];
  const digits = raw.replace(/\D/g, '');
  const isPhone = digits.length >= 10 && digits.length === raw.replace(/[\s+-]/g, '').length;
  const users = await prisma.user.findMany({
    where: {
      id: { not: userId },
      status: 'ACTIVE',
      OR: isPhone
        ? [{ phone: digits.slice(-10) }, { phone: `+91${digits.slice(-10)}` }]
        : [{ username: { startsWith: raw } }, { displayName: { contains: raw } }],
    },
    select: { id: true, username: true, displayName: true, avatarUrl: true },
    orderBy: { displayName: 'asc' },
    take: 12,
  });
  let memberIds = new Set();
  if (groupId) {
    const { memberIds: ids } = await requireMember(groupId, userId);
    memberIds = new Set(ids);
  }
  return users.map((u) => ({
    id: u.id,
    name: u.displayName,
    username: u.username,
    avatarUrl: u.avatarUrl,
    isMember: memberIds.has(u.id),
  }));
};
