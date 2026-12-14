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

const upiIdField = z
  .string()
  .trim()
  .max(100)
  .regex(/^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/, 'Enter a valid UPI ID (e.g. name@okbank)');

export const createUpiSchema = {
  body: z.object({
    upiId: upiIdField,
    label: z.string().trim().max(60).optional(),
    isDefault: z.boolean().optional(),
  }),
};

export const updateUpiSchema = {
  params: z.object({
    id: z.string().min(1).max(64),
  }),
  body: z.object({
    upiId: upiIdField.optional(),
    label: z.string().trim().max(60).optional(),
    isDefault: z.boolean().optional(),
  }),
};

export const deleteUpiSchema = {
  params: z.object({
    id: z.string().min(1).max(64),
  }),
};
