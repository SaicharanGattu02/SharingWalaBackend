import { z } from 'zod';

export const scratchCardSchema = {
  params: z.object({
    cardId: z.string().min(1).max(64),
  }),
};

export const redeemSchema = {
  body: z.object({
    coins: z.number().int().min(1000).multipleOf(1000, 'Coins must be a multiple of 1000'),
    upiId: z
      .string()
      .trim()
      .max(100)
      .regex(/^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/, 'Enter a valid UPI ID (e.g. name@okbank)'),
  }),
};
