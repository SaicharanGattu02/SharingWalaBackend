import { Router } from 'express';
import { authenticate, optionalAuthenticate } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  bookSlotSchema,
  createSlotSchema,
  extendBookingSchema,
  rejectBookingSchema,
  sendParkingKycOtpSchema,
  submitParkingKycSchema,
  updateSlotSchema,
  verifyParkingKycOtpSchema,
} from './parking.validation.js';
import * as parkingController from './parking.controller.js';

const router = Router();

// Browsing is public (website visitors can look before signing in);
// everything that reads or changes a user's data needs a login.
router.get('/slots', optionalAuthenticate, parkingController.listNearbySlots);
router.get('/slots/:id/availability', optionalAuthenticate, parkingController.getSlotAvailability);
router.get('/slots/:id', optionalAuthenticate, parkingController.getSlot);

router.use(authenticate);

router.get('/kyc/status', parkingController.getParkingKycStatus);
router.post('/kyc/apply', validate(submitParkingKycSchema), parkingController.submitParkingKyc);
router.post('/kyc/send-otp', validate(sendParkingKycOtpSchema), parkingController.sendParkingKycPhoneOtp);
router.post('/kyc/verify-otp', validate(verifyParkingKycOtpSchema), parkingController.verifyParkingKycPhoneOtp);

router.get('/slots/:id/bookings', parkingController.getSlotBookings);
router.get('/my-slots', parkingController.getMySlots);
router.post('/slots', validate(createSlotSchema), parkingController.createSlot);
router.put('/slots/:id', validate(updateSlotSchema), parkingController.updateSlot);
router.delete('/slots/:id', parkingController.deleteSlot);

router.get('/my-bookings', parkingController.getMyBookings);
router.post('/bookings', validate(bookSlotSchema), parkingController.bookSlot);
router.post('/bookings/:id/accept', parkingController.acceptBooking);
router.post('/bookings/:id/reject', validate(rejectBookingSchema), parkingController.rejectBooking);
router.post('/bookings/:id/vacate', parkingController.vacateBooking);
router.post('/bookings/:id/cancel', parkingController.cancelBooking);
router.get('/bookings/:id/extension-options', parkingController.getExtensionOptions);
router.post('/bookings/:id/extend', validate(extendBookingSchema), parkingController.extendBooking);

export default router;
