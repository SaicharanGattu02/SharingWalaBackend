import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  bookSlotSchema,
  createSlotSchema,
  extendBookingSchema,
  updateSlotSchema,
} from './parking.validation.js';
import * as parkingController from './parking.controller.js';

const router = Router();
router.use(authenticate);

router.get('/slots', parkingController.listNearbySlots);
router.get('/slots/:id/availability', parkingController.getSlotAvailability);
router.get('/slots/:id/bookings', parkingController.getSlotBookings);
router.get('/my-slots', parkingController.getMySlots);
router.post('/slots', validate(createSlotSchema), parkingController.createSlot);
router.put('/slots/:id', validate(updateSlotSchema), parkingController.updateSlot);
router.delete('/slots/:id', parkingController.deleteSlot);

router.get('/my-bookings', parkingController.getMyBookings);
router.post('/bookings', validate(bookSlotSchema), parkingController.bookSlot);
router.post('/bookings/:id/vacate', parkingController.vacateBooking);
router.post('/bookings/:id/cancel', parkingController.cancelBooking);
router.get('/bookings/:id/extension-options', parkingController.getExtensionOptions);
router.post('/bookings/:id/extend', validate(extendBookingSchema), parkingController.extendBooking);

export default router;
