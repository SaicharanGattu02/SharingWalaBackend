import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import * as c from './homestay.controller.js';
import {
  blockDatesSchema,
  createBookingSchema,
  createStaySchema,
  listBookingsSchema,
  quoteSchema,
  reasonSchema,
  reviewSchema,
  searchStaysSchema,
  toggleStaySchema,
  updateStaySchema,
} from './homestay.validation.js';

/**
 * 🏡 HomelyStay (/api/v1/homestay/...)
 * Hosts list rooms/homes, guests request a stay, host accepts, guest pays host directly.
 */
const router = Router();
router.use(authenticate);

// Profile section card + form options
router.get('/summary', c.getProfileSummary);
router.get('/config', c.getConfig);

// Guest: discover
router.get('/stays', validate(searchStaysSchema), c.searchStays);
router.get('/stays/:id', c.getStayDetails);
router.get('/stays/:id/reviews', c.getStayReviews);
router.get('/stays/:id/quote', validate(quoteSchema), c.getQuote);

// Host: listings
router.get('/my-stays', c.getMyStays);
router.post('/stays', validate(createStaySchema), c.createStay);
router.put('/stays/:id', validate(updateStaySchema), c.updateStay);
router.patch('/stays/:id/active', validate(toggleStaySchema), c.setStayActive);
router.put('/stays/:id/blocked-dates', validate(blockDatesSchema), c.setBlockedDates);
router.delete('/stays/:id', c.deleteStay);
router.get('/stays/:id/bookings', validate(listBookingsSchema), c.getStayBookings);
router.get('/hosting/bookings', validate(listBookingsSchema), c.getHostBookings);

// Bookings (guest + host actions)
router.get('/my-trips', validate(listBookingsSchema), c.getMyTrips);
router.post('/bookings', validate(createBookingSchema), c.createBooking);
router.get('/bookings/:id', c.getBooking);
router.post('/bookings/:id/accept', c.acceptBooking);
router.post('/bookings/:id/reject', validate(reasonSchema), c.rejectBooking);
router.post('/bookings/:id/cancel', validate(reasonSchema), c.cancelBooking);
router.post('/bookings/:id/check-in', c.checkInBooking);
router.post('/bookings/:id/complete', c.completeBooking);
router.post('/bookings/:id/review', validate(reviewSchema), c.reviewBooking);

export default router;
