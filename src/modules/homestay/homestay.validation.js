import { z } from 'zod';

export const STAY_TYPES = ['ENTIRE_HOME', 'PRIVATE_ROOM', 'SHARED_ROOM'];

/** Amenities the app shows as chips. Unknown keys are rejected so the UI never shows junk. */
export const AMENITIES = [
  'wifi',
  'ac',
  'parking',
  'kitchen',
  'tv',
  'hot_water',
  'washing_machine',
  'home_food',
  'power_backup',
  'workspace',
  'cctv',
  'pet_friendly',
  'family_friendly',
  'women_only',
];

const dateString = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use date format YYYY-MM-DD');

const timeString = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use time format HH:mm');

/** Listing fields with no defaults, so a partial update never touches what was not sent. */
const stayFields = {
  title: z.string().trim().min(5, 'Give your stay a title of at least 5 characters').max(120),
  description: z.string().trim().max(2000),
  stayType: z.enum(STAY_TYPES),
  address: z.string().trim().min(5, 'Address is required').max(500),
  area: z.string().trim().max(120),
  city: z.string().trim().min(2, 'City is required').max(80),
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
  pricePerNight: z.coerce
    .number()
    .min(100, 'Price per night must be at least ₹100')
    .max(100000, 'Price per night looks too high'),
  maxGuests: z.coerce.number().int().min(1).max(20),
  bedrooms: z.coerce.number().int().min(0).max(20),
  beds: z.coerce.number().int().min(1).max(40),
  bathrooms: z.coerce.number().int().min(0).max(20),
  amenities: z.array(z.enum(AMENITIES)).max(AMENITIES.length),
  houseRules: z.string().trim().max(2000),
  checkInTime: timeString,
  checkOutTime: timeString,
  images: z
    .array(z.string().trim().min(1))
    .min(1, 'Add at least one photo of your stay')
    .max(10, 'You can add up to 10 photos'),
  isActive: z.boolean(),
};

const optionalOnCreate = ['description', 'area', 'amenities', 'houseRules', 'checkInTime', 'checkOutTime', 'isActive'];

export const createStaySchema = {
  body: z.object(stayFields).partial(Object.fromEntries(optionalOnCreate.map((k) => [k, true]))),
};

export const updateStaySchema = {
  body: z.object(stayFields).partial(),
};

export const toggleStaySchema = {
  body: z.object({ isActive: z.boolean() }),
};

export const blockDatesSchema = {
  body: z.object({
    dates: z.array(dateString).max(366),
  }),
};

export const searchStaysSchema = {
  query: z.object({
    lat: z.coerce.number().min(-90).max(90).optional(),
    lng: z.coerce.number().min(-180).max(180).optional(),
    radiusKm: z.coerce.number().min(1).max(500).optional(),
    query: z.string().trim().max(100).optional(),
    city: z.string().trim().max(80).optional(),
    checkIn: dateString.optional(),
    checkOut: dateString.optional(),
    guests: z.coerce.number().int().min(1).max(20).optional(),
    stayType: z.enum(STAY_TYPES).optional(),
    minPrice: z.coerce.number().min(0).optional(),
    maxPrice: z.coerce.number().min(0).optional(),
    sort: z.enum(['recommended', 'distance', 'price_low', 'price_high', 'rating']).optional(),
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  }),
};

export const quoteSchema = {
  query: z.object({
    checkIn: dateString,
    checkOut: dateString,
    guests: z.coerce.number().int().min(1).max(20).optional().default(1),
  }),
};

export const createBookingSchema = {
  body: z.object({
    stayId: z.string().min(1, 'Stay ID is required'),
    checkIn: dateString,
    checkOut: dateString,
    guests: z.coerce.number().int().min(1).max(20),
    messageToHost: z.string().trim().max(500).optional().default(''),
  }),
};

export const reasonSchema = {
  body: z
    .object({
      reason: z.string().trim().max(300).optional(),
    })
    .optional()
    .default({}),
};

export const reviewSchema = {
  body: z.object({
    rating: z.coerce.number().int().min(1, 'Rating must be 1 to 5').max(5, 'Rating must be 1 to 5'),
    comment: z.string().trim().max(1000).optional().default(''),
  }),
};

export const listBookingsSchema = {
  query: z.object({
    status: z
      .enum(['PENDING', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'CANCELLED', 'REJECTED', 'UPCOMING', 'PAST'])
      .optional(),
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  }),
};

export const adminListStaysSchema = {
  query: z.object({
    search: z.string().trim().max(100).optional(),
    status: z.enum(['active', 'inactive', 'suspended']).optional(),
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  }),
};

export const adminSuspendSchema = {
  body: z.object({
    isSuspended: z.boolean(),
    reason: z.string().trim().max(500).optional(),
  }),
};

export const adminListBookingsSchema = {
  query: z.object({
    status: z
      .enum(['PENDING', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'CANCELLED', 'REJECTED', 'UPCOMING', 'PAST'])
      .optional(),
    search: z.string().trim().max(100).optional(),
    stayId: z.string().trim().max(64).optional(),
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  }),
};

export const adminCancelBookingSchema = {
  body: z.object({
    reason: z.string().trim().min(5, 'Tell the guest and host why (at least 5 characters)').max(500),
  }),
};
