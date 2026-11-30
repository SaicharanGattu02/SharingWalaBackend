import { z } from 'zod';

export const chatSchema = {
  body: z.object({
    sessionId: z.string().optional().nullable(),
    message: z.string().trim().min(1, 'Message is required').max(1000),
    lat: z.coerce.number().min(-90).max(90).optional(),
    lng: z.coerce.number().min(-180).max(180).optional(),
    preferredLanguage: z.enum(['en', 'te', 'hi', 'hi-en', 'te-en']).optional().nullable(),
    activeRole: z.enum(['RIDER', 'PASSENGER']).optional().nullable(),
    confirmAction: z.record(z.any()).optional().nullable(),
  }),
};
