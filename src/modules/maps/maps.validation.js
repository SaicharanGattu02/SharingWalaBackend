import { z } from 'zod';

const latSchema = z.coerce.number().finite().min(-90, 'Invalid latitude').max(90, 'Invalid latitude');
const lngSchema = z.coerce.number().finite().min(-180, 'Invalid longitude').max(180, 'Invalid longitude');

export const autocompleteSchema = {
  body: z.object({
    input: z.string().trim().min(1, 'Search query is required').max(200),
    sessionToken: z.string().trim().min(8).max(128).optional(),
    latitude: latSchema.optional(),
    longitude: lngSchema.optional(),
    radiusMeters: z.coerce.number().finite().min(500).max(50000).default(50000),
  }),
};

export const placeDetailsSchema = {
  query: z.object({
    placeId: z.string().trim().min(3, 'placeId is required').max(300),
    sessionToken: z.string().trim().min(8).max(128).optional(),
  }),
};

export const reverseGeocodeSchema = {
  query: z.object({
    lat: latSchema,
    lng: lngSchema,
  }),
};

export const geocodeSchema = {
  query: z.object({
    address: z.string().trim().min(2, 'Address is required').max(300),
    nearLat: latSchema.optional(),
    nearLng: lngSchema.optional(),
  }),
};

export const computeRouteSchema = {
  body: z.object({
    originLat: latSchema,
    originLng: lngSchema,
    destLat: latSchema,
    destLng: lngSchema,
    isBike: z.boolean().default(true),
    highQuality: z.boolean().default(false),
    // Turn-by-turn steps for in-app navigation (live trip only: bigger payload).
    withSteps: z.boolean().default(false),
    intermediates: z
      .array(
        z.object({
          lat: latSchema,
          lng: lngSchema,
        })
      )
      // Routes API limit. The live trip routes through every remaining stop;
      // the old cap of 10 rejected larger rides and left them with straight lines.
      .max(25)
      .optional(),
  }),
};

export const saveRecentSearchSchema = {
  body: z.object({
    name: z.string().trim().min(1, 'Place name is required').max(255),
    subtitle: z.string().trim().max(500).optional().default(''),
    placeId: z.string().trim().max(300).optional().nullable(),
    latitude: latSchema.optional().nullable(),
    longitude: lngSchema.optional().nullable(),
    targetField: z.enum(['origin', 'destination']).optional().nullable(),
  }),
};

export const deleteRecentSearchSchema = {
  params: z.object({
    id: z.string().trim().min(1, 'Recent search ID is required').max(100),
  }),
};
