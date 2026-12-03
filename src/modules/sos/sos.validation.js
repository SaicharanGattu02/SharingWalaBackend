import { z } from 'zod';

export const triggerSosSchema = {
  body: z.object({
    rideId: z.string().optional().or(z.literal('')),
    // Location is optional: an SOS without GPS must still go through. Never default to a made-up place.
    latitude: z.number().min(-90).max(90).nullable().optional(),
    longitude: z.number().min(-180).max(180).nullable().optional(),
    address: z.string().max(300).optional().or(z.literal('')),
    emergencyType: z.enum(['SAFETY_THREAT', 'MEDICAL', 'ACCIDENT', 'VEHICLE_BREAKDOWN', 'GENERAL']).default('SAFETY_THREAT'),
    notes: z.string().optional().or(z.literal('')),
  }),
};

export const updateSosStatusSchema = {
  body: z.object({
    status: z.enum(['ACTIVE', 'INVESTIGATING', 'POLICE_NOTIFIED', 'RESOLVED']),
    adminNotes: z.string().min(3, 'Admin resolution notes are required'),
  }),
};

