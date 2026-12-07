import { z } from 'zod';

const pageQuery = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
};

export const listRedemptionsSchema = {
  query: z.object({ ...pageQuery, status: z.enum(['PENDING', 'PAID', 'FAILED']).optional() }),
};

export const processRedemptionSchema = {
  params: z.object({ id: z.string().min(1).max(64) }),
  body: z
    .object({
      status: z.enum(['PAID', 'FAILED']),
      reference: z.string().trim().max(100).optional(),
      note: z.string().trim().max(500).optional(),
    })
    .refine((b) => b.status !== 'PAID' || (b.reference && b.reference.length >= 4), {
      message: 'A payout reference (UTR / transaction ID) is required to mark a payout as paid.',
      path: ['reference'],
    })
    .refine((b) => b.status !== 'FAILED' || (b.note && b.note.length >= 3), {
      message: 'Please give a reason for the failed payout.',
      path: ['note'],
    }),
};

export const listStreaksSchema = {
  query: z.object({ ...pageQuery, minStreak: z.coerce.number().int().min(0).max(5).optional() }),
};

export const listScratchCardsSchema = {
  query: z.object({ ...pageQuery, status: z.enum(['SCRATCHED', 'UNSCRATCHED']).optional() }),
};

export const listTransactionsSchema = {
  query: z.object({
    ...pageQuery,
    type: z.enum(['STREAK_REWARD', 'REDEMPTION', 'REDEMPTION_REFUND', 'ADMIN_ADJUSTMENT']).optional(),
    userId: z.string().max(64).optional(),
  }),
};

export const userRewardsSchema = {
  params: z.object({ userId: z.string().min(1).max(64) }),
};

export const adjustmentSchema = {
  body: z.object({
    userId: z.string().min(1).max(64),
    coins: z
      .number()
      .int()
      .min(-100000)
      .max(100000)
      .refine((n) => n !== 0, 'Coins cannot be zero'),
    reason: z.string().trim().min(5, 'Please give a reason (at least 5 characters)').max(500),
  }),
};
