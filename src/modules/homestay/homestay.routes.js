import { Router } from 'express';
import { authenticate, optionalAuthenticate } from '../../middlewares/auth.middleware.js';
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

// Profile section card + form options
router.get('/summary', authenticate, c.getProfileSummary);
router.get('/config', optionalAuthenticate, c.getConfig);

// Guest: discover
router.get('/stays', optionalAuthenticate, validate(searchStaysSchema), c.searchStays);
router.get('/stays/:id', optionalAuthenticate, c.getStayDetails);
router.get('/stays/:id/reviews', optionalAuthenticate, c.getStayReviews);
router.get('/stays/:id/quote', optionalAuthenticate, validate(quoteSchema), c.getQuote);

// Host: listings
router.get('/my-stays', authenticate, c.getMyStays);
router.post('/stays', authenticate, validate(createStaySchema), c.createStay);
router.put('/stays/:id', authenticate, validate(updateStaySchema), c.updateStay);
router.patch('/stays/:id/active', authenticate, validate(toggleStaySchema), c.setStayActive);
router.put('/stays/:id/blocked-dates', authenticate, validate(blockDatesSchema), c.setBlockedDates);
router.delete('/stays/:id', authenticate, c.deleteStay);
router.get('/stays/:id/bookings', authenticate, validate(listBookingsSchema), c.getStayBookings);
router.get('/hosting/bookings', authenticate, validate(listBookingsSchema), c.getHostBookings);

// Bookings (guest + host actions)
router.get('/my-trips', authenticate, validate(listBookingsSchema), c.getMyTrips);
router.post('/bookings', authenticate, validate(createBookingSchema), c.createBooking);
router.get('/bookings/:id', authenticate, c.getBooking);
router.post('/bookings/:id/accept', authenticate, c.acceptBooking);
router.post('/bookings/:id/reject', authenticate, validate(reasonSchema), c.rejectBooking);
router.post('/bookings/:id/cancel', authenticate, validate(reasonSchema), c.cancelBooking);
router.post('/bookings/:id/check-in', authenticate, c.checkInBooking);
router.post('/bookings/:id/complete', authenticate, c.completeBooking);
router.post('/bookings/:id/review', authenticate, validate(reviewSchema), c.reviewBooking);

export default router;
