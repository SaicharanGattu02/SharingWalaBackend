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
  origin: z.string().optional(),
  destination: z.string().optional(),
  pickup: z.string().optional(),
  pickupArea: z.string().optional(),
  pickupPoint: z.string().optional(),
  drop: z.string().optional(),
  dropoff: z.string().optional(),
  dropArea: z.string().optional(),
  dropoffPoint: z.string().optional(),
  area: z.string().optional(),
  location: z.string().optional(),
  originLat: z.coerce.number().optional(),
  originLng: z.coerce.number().optional(),
  destLat: z.coerce.number().optional(),
  destLng: z.coerce.number().optional(),
  pickupLat: z.coerce.number().optional(),
  pickupLng: z.coerce.number().optional(),
  dropoffLat: z.coerce.number().optional(),
  dropoffLng: z.coerce.number().optional(),
  lat: z.coerce.number().optional(),
  lng: z.coerce.number().optional(),
  radiusKm: z.coerce.number().min(1).max(100).optional(),
  date: z.string().optional(),
  mode: z.enum(['carpool', 'bikepool', 'other', 'all']).optional(),
  womenOnly: z.union([z.enum(['true', 'false']), z.boolean()]).optional(),
  verifiedOnly: z.union([z.enum(['true', 'false']), z.boolean()]).optional(),
  search: z.string().optional(),
  q: z.string().optional(),
  time: z.string().optional(),
  timeWindow: z.string().optional(),
  seatsNeeded: z.coerce.number().int().min(1).default(1),
}).passthrough();

export const requestSeatSchema = {
  body: z.object({
    seats: z.number().int().min(1).default(1),
    pickupPoint: z.string().optional(),
    dropoffPoint: z.string().optional(),
    pickupLat: z.coerce.number().optional(),
    pickupLng: z.coerce.number().optional(),
    dropoffLat: z.coerce.number().optional(),
    dropoffLng: z.coerce.number().optional(),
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
    tags: z.array(z.string()).optional(),
    toUserId: z.string().optional(),
  }),
};

