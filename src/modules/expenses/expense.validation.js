import { z } from 'zod';

const money = z.coerce.number().positive('Amount must be more than zero').max(10_000_000, 'Amount is too large')
  .transform((n) => Math.round(n * 100) / 100);
const optionalMoney = z.union([z.null(), z.coerce.number().min(0).max(100_000_000).transform((n) => Math.round(n * 100) / 100)]).optional();
const groupTypes = ['CUSTOM', 'STRANGER_TRIP', 'BIKER_TRIP', 'MEETUP', 'RIDE'];

export const createGroupSchema = {
  body: z.object({
    name: z.string().trim().min(1, 'Give the book a name').max(80),
    emoji: z.string().max(16).optional().nullable(),
    type: z.enum(groupTypes).default('CUSTOM'),
    linkId: z.string().max(64).optional().nullable(),
    totalBudget: optionalMoney,
    memberUserIds: z.array(z.string().max(40)).max(50).default([]),
  }),
};

export const openLinkedGroupSchema = {
  body: z.object({
    type: z.enum(['STRANGER_TRIP', 'BIKER_TRIP', 'MEETUP', 'RIDE']),
    linkId: z.string().min(1).max(64),
    name: z.string().trim().max(80).optional(),
    emoji: z.string().max(16).optional(),
  }),
};

export const updateGroupSchema = {
  body: z.object({
    name: z.string().trim().min(1).max(80).optional(),
    emoji: z.string().max(16).optional().nullable(),
    totalBudget: optionalMoney,
    isArchived: z.boolean().optional(),
  }),
};

export const joinSchema = {
  body: z.object({ code: z.string().trim().min(4).max(12) }),
};

export const addMemberSchema = {
  body: z.object({
    phone: z.string().max(20).optional(),
    username: z.string().max(40).optional(),
    userId: z.string().max(40).optional(),
  }).refine((b) => b.phone || b.username || b.userId, 'Give a phone number or username'),
};

export const expenseSchema = {
  body: z.object({
    title: z.string().trim().min(1, 'What was it for?').max(120),
    amount: money,
    categoryKey: z.string().max(40).optional(),
    paidById: z.string().max(40).optional(),
    splitType: z.enum(['EQUAL', 'EXACT', 'PERCENT', 'SHARES']).default('EQUAL'),
    splits: z.array(z.object({
      userId: z.string().max(40),
      value: z.coerce.number().min(0).optional(),
    })).max(50).optional(),
    note: z.string().max(1000).optional().nullable(),
    spentAt: z.coerce.date().optional(),
  }),
};

export const settlementSchema = {
  body: z.object({
    fromUserId: z.string().max(40),
    toUserId: z.string().max(40),
    amount: money,
    method: z.enum(['CASH', 'UPI', 'OTHER']).default('CASH'),
    note: z.string().max(200).optional().nullable(),
  }),
};

export const budgetsSchema = {
  body: z.object({
    totalBudget: optionalMoney,
    categories: z.array(z.object({
      categoryKey: z.string().max(40),
      amount: z.coerce.number().min(0).max(100_000_000),
    })).max(60).default([]),
  }),
};

export const categorySchema = {
  body: z.object({
    name: z.string().trim().min(1).max(40),
    icon: z.string().max(40).optional(),
    color: z.string().regex(/^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/, 'Colour must be a hex like #22C55E').optional(),
  }),
};
