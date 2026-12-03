import { z } from 'zod';

export const updateProfileSchema = {
  body: z.object({
    displayName: z.string().min(2).max(100).optional(),
    avatarUrl: z.string().optional().nullable(),
    email: z.string().email().optional().nullable().or(z.literal('')),
    gender: z.enum(['MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY']).optional(),
    homeArea: z.string().max(200).optional().nullable(),
    workArea: z.string().max(200).optional().nullable(),
    preferredMode: z.enum(['carpool', 'bikepool', 'both']).optional(),
    rolePreference: z.enum(['offerRide', 'findRide', 'both']).optional(),
    womenOnlyPreference: z.boolean().optional(),
    activeRole: z.string().optional(),
    isDriverMode: z.boolean().optional(),
  }),
};

export const switchRoleSchema = {
  body: z.object({
    role: z.enum(['HOST', 'GUEST', 'Host', 'Guest', 'host', 'guest', 'OWNER', 'RIDER', 'Owner', 'Rider', 'owner', 'rider']).optional(),
    activeRole: z.enum(['HOST', 'GUEST', 'Host', 'Guest', 'host', 'guest', 'OWNER', 'RIDER', 'Owner', 'Rider', 'owner', 'rider']).optional(),
    isDriverMode: z.boolean().optional(),
  }),
};

export const trustedContactSchema = {
  body: z.object({
    name: z.string().min(2, 'Name must be at least 2 characters').max(100),
    phone: z.string().min(7, 'Phone number must be at least 7 digits').max(25),
    relationship: z.string().min(2, 'Relationship must be at least 2 characters').max(50),
  }),
};

export const updateTrustedContactSchema = {
  body: z.object({
    name: z.string().min(2).max(100).optional(),
    phone: z.string().min(7).max(25).optional(),
    relationship: z.string().min(2).max(50).optional(),
  }),
};

export const searchRidesQuerySchema = z.object({
  origin: z.string().max(200).optional(),
  destination: z.string().max(200).optional(),
  pickup: z.string().max(200).optional(),
  pickupArea: z.string().max(200).optional(),
  pickupPoint: z.string().max(200).optional(),
  drop: z.string().max(200).optional(),
  dropoff: z.string().max(200).optional(),
  dropArea: z.string().max(200).optional(),
  dropoffPoint: z.string().max(200).optional(),
  area: z.string().max(200).optional(),
  location: z.string().max(200).optional(),
  originLat: z.coerce.number().min(-90).max(90).optional(),
  originLng: z.coerce.number().min(-180).max(180).optional(),
  destLat: z.coerce.number().min(-90).max(90).optional(),
  destLng: z.coerce.number().min(-180).max(180).optional(),
  pickupLat: z.coerce.number().min(-90).max(90).optional(),
  pickupLng: z.coerce.number().min(-180).max(180).optional(),
  dropoffLat: z.coerce.number().min(-90).max(90).optional(),
  dropoffLng: z.coerce.number().min(-180).max(180).optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  radiusKm: z.coerce.number().min(1).max(100).optional(),
  date: z.string().max(200).optional(),
  mode: z.enum(['carpool', 'bikepool', 'other', 'all']).optional(),
  womenOnly: z.union([z.enum(['true', 'false']), z.boolean()]).optional(),
  verifiedOnly: z.union([z.enum(['true', 'false']), z.boolean()]).optional(),
  search: z.string().max(200).optional(),
  q: z.string().max(200).optional(),
  time: z.string().max(200).optional(),
  timeWindow: z.string().max(200).optional(),
  seatsNeeded: z.coerce.number().int().min(1).max(8).default(1),
}).passthrough();

export const requestSeatSchema = {
  body: z.object({
    seats: z.number().int().min(1).max(8).default(1),
    pickupPoint: z.string().max(200).optional(),
    dropoffPoint: z.string().max(200).optional(),
    pickupLat: z.coerce.number().min(-90).max(90).optional(),
    pickupLng: z.coerce.number().min(-180).max(180).optional(),
    dropoffLat: z.coerce.number().min(-90).max(90).optional(),
    dropoffLng: z.coerce.number().min(-180).max(180).optional(),
    pickupStopId: z.string().optional(),
    dropoffStopId: z.string().optional(),
    notes: z.string().max(500).optional(),
  }).passthrough(),
};

export const submitFeedbackSchema = {
  body: z.object({
    rating: z.coerce.number().min(1, 'Rating must be at least 1').max(5, 'Rating cannot exceed 5'),
    feedback: z.string().max(1000).optional(),
    comment: z.string().max(1000).optional(),
    review: z.string().max(1000).optional(),
    tags: z.array(z.string().max(50)).max(10).optional(),
    toUserId: z.string().max(64).optional(),
  }),
};

