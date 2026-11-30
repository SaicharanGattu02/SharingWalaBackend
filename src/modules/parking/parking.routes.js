import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  bookSlotSchema,
  createSlotSchema,
  updateSlotSchema,
} from './parking.validation.js';
import * as parkingController from './parking.controller.js';

const router = Router();
router.use(authenticate);

router.get('/slots', parkingController.listNearbySlots);
router.get('/slots/:id/availability', parkingController.getSlotAvailability);
router.get('/my-slots', parkingController.getMySlots);
router.post('/slots', validate(createSlotSchema), parkingController.createSlot);
router.put('/slots/:id', validate(updateSlotSchema), parkingController.updateSlot);
router.delete('/slots/:id', parkingController.deleteSlot);

router.get('/my-bookings', parkingController.getMyBookings);
router.post('/bookings', validate(bookSlotSchema), parkingController.bookSlot);
router.post('/bookings/:id/cancel', parkingController.cancelBooking);

export default router;
