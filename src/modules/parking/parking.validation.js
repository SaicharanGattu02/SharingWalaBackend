import { z } from 'zod';

const vehicleTypeEnum = z.enum(['bike', 'car', 'other']);
const planTypeEnum = z.enum(['hourly', 'weekly', 'monthly']);

export const createSlotSchema = {
  body: z.object({
    title: z.string().trim().min(1, 'Title is required').max(150).optional(),
    address: z.string().trim().min(3, 'Address is required').max(500),
    latitude: z.coerce.number().min(-90).max(90),
    longitude: z.coerce.number().min(-180).max(180),
    vehicleTypes: z.array(vehicleTypeEnum).min(1, 'Select at least one vehicle type'),
    pricePerHour: z.coerce.number().positive('Price per hour must be positive'),
    allowWeekly: z.boolean().optional().default(true),
    weeklyDiscountPercent: z.coerce.number().min(0).max(90).optional().default(15),
    allowMonthly: z.boolean().optional().default(true),
    monthlyDiscountPercent: z.coerce.number().min(0).max(90).optional().default(25),
    images: z.array(z.string()).max(6).optional().default([]),
    description: z.string().trim().max(1000).optional().default(''),
    isAvailable: z.boolean().optional().default(true),
  }),
};

export const updateSlotSchema = {
  body: z.object({
    title: z.string().trim().min(1).max(150).optional(),
    address: z.string().trim().min(3).max(500).optional(),
    latitude: z.coerce.number().min(-90).max(90).optional(),
    longitude: z.coerce.number().min(-180).max(180).optional(),
    vehicleTypes: z.array(vehicleTypeEnum).min(1).optional(),
    pricePerHour: z.coerce.number().positive().optional(),
    allowWeekly: z.boolean().optional(),
    weeklyDiscountPercent: z.coerce.number().min(0).max(90).optional(),
    allowMonthly: z.boolean().optional(),
    monthlyDiscountPercent: z.coerce.number().min(0).max(90).optional(),
    images: z.array(z.string()).max(6).optional(),
    description: z.string().trim().max(1000).optional(),
    isAvailable: z.boolean().optional(),
  }),
};

export const bookSlotSchema = {
  body: z.object({
    slotId: z.string().min(1, 'Slot ID is required'),
    vehicleType: vehicleTypeEnum,
    bookingDate: z.string().min(1, 'Booking date is required'),
    durationHours: z.coerce.number().int().min(1).max(2160),
    planType: planTypeEnum.optional().default('hourly'),
    planCount: z.coerce.number().int().min(1).max(168).optional(),
  }),
};

export const extendBookingSchema = {
  body: z.object({
    hours: z.coerce.number().int().min(1, 'Extend by at least 1 hour').max(12, 'You can extend by up to 12 hours at a time'),
  }),
};

export const rejectBookingSchema = {
  body: z
    .object({
      reason: z.string().trim().max(300).optional(),
    })
    .optional(),
};

export const submitParkingKycSchema = {
  body: z.object({
    aadhaarNumber: z
      .string()
      .trim()
      .transform((v) => v.replace(/[\s-]+/g, ''))
      .refine((v) => v === '' || /^\d{12}$/.test(v), 'Enter a valid 12-digit Aadhaar number')
      .optional()
      .default(''),
    aadhaarPhotoUrl: z.string().trim().optional().default(''),
    selfieUrl: z.string().trim().min(1, 'Profile selfie is required'),
    phone: z.string().trim().optional(),
  }),
};

export const sendParkingKycOtpSchema = {
  body: z.object({
    phone: z.string().trim().min(10, 'Enter a valid mobile number').max(20),
  }),
};

export const verifyParkingKycOtpSchema = {
  body: z.object({
    phone: z.string().trim().min(10, 'Enter a valid mobile number').max(20),
    otp: z.string().trim().min(4, 'Enter the OTP').max(8),
    reqId: z.string().optional(),
  }),
};
