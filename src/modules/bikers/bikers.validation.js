import { z } from 'zod';

const stopSchema = z.object({
  name: z.string().min(1).max(200),
  latitude: z.number().default(0),
  longitude: z.number().default(0),
  dayNumber: z.number().int().min(1).default(1),
  isNightHalt: z.boolean().default(false),
  description: z.string().max(500).optional(),
});

export const createBikerTripSchema = {
  body: z.object({
    title: z.string().min(3, 'Trip title must be at least 3 characters').max(140),
    description: z.string().max(2000).default(''),
    coverImageUrl: z.string().optional().nullable(),
    startLocationName: z.string().min(2, 'Start location is required').max(200),
    startLat: z.number().default(0),
    startLng: z.number().default(0),
    endLocationName: z.string().min(2, 'Destination is required').max(200),
    endLat: z.number().default(0),
    endLng: z.number().default(0),
    startDate: z.string().min(1, 'Start date is required'),
    endDate: z.string().optional().nullable(),
    startTime: z.string().max(40).optional().nullable(),
    minRiders: z.number().int().min(2).max(50).default(2),
    maxRiders: z.number().int().min(2).max(100).default(10),
    distanceKm: z.number().min(0).default(0),
    durationDays: z.number().int().min(1).max(60).optional(),

    // Requirements
    minEngineCc: z.number().int().min(50).max(2500).default(150),
    maxEngineCc: z.number().int().min(50).max(2500).optional().nullable(),
    allowedBikeTypes: z.union([z.string(), z.array(z.string())]).optional().nullable(),
    helmetMandatory: z.boolean().default(true),
    licenseMandatory: z.boolean().default(true),
    rcMandatory: z.boolean().default(true),
    insuranceMandatory: z.boolean().default(true),
    requiredGear: z.union([z.string(), z.array(z.string())]).default(['Helmet', 'Riding Gloves', 'Riding Jacket']),
    customRules: z.string().max(1000).optional().nullable(),

    // Preferences
    ridingPace: z.enum(['RELAXED', 'MODERATE', 'FAST']).default('MODERATE'),
    ridingExperience: z.enum(['BEGINNER', 'INTERMEDIATE', 'EXPERIENCED']).default('INTERMEDIATE'),
    ridingSchedule: z.enum(['EARLY_MORNING', 'MORNING', 'AFTERNOON', 'EVENING']).default('EARLY_MORNING'),
    nightRidingAllowed: z.boolean().default(false),
    tripStyle: z.enum(['ADVENTURE', 'RELAXED', 'PHOTOGRAPHY', 'FOOD', 'NATURE', 'SPIRITUAL', 'CAMPING', 'MIXED']).default('ADVENTURE'),
    stopFrequency: z.enum(['FREQUENT', 'NORMAL', 'MINIMAL']).default('NORMAL'),
    maxRidingHoursPerDay: z.number().int().min(1).max(16).default(6),
    additionalNotes: z.string().max(1000).optional().nullable(),

    stops: z.array(stopSchema).optional(),
  }),
};

export const updateBikerTripSchema = {
  body: createBikerTripSchema.body.partial(),
};

export const joinBikerTripSchema = {
  body: z.object({
    bikeModel: z.string().max(120).optional().nullable(),
    bikeCc: z.number().int().min(50).max(2500).optional().nullable(),
    emergencyContactPhone: z.string().max(25).optional().nullable(),
    note: z.string().max(400).optional().nullable(),
    userNotes: z.string().max(400).optional().nullable(),
    notes: z.string().max(400).optional().nullable(),
  }).optional(),
};

export const respondBikerRequestSchema = {
  body: z.object({
    action: z.enum(['ACCEPT', 'REJECT', 'ACCEPTED', 'REJECTED', 'APPROVE', 'DECLINE']).optional(),
    status: z.enum(['ACCEPT', 'REJECT', 'ACCEPTED', 'REJECTED', 'APPROVE', 'DECLINE']).optional(),
    organizerNotes: z.string().max(400).optional().nullable(),
  }).optional(),
};
