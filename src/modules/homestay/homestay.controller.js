import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiResponse } from '../../utils/apiResponse.js';
import * as homestayService from './homestay.service.js';
import { AMENITIES, STAY_TYPES } from './homestay.validation.js';

const ok = (res, data, message, status = 200, meta) =>
  res.status(status).json(new ApiResponse(status, data, message, meta));

// ---- Profile section & app config ----

export const getProfileSummary = asyncHandler(async (req, res) => {
  ok(res, await homestayService.getProfileSummary(req.user.id), 'HomelyStay summary fetched');
});

export const getConfig = asyncHandler(async (req, res) => {
  ok(
    res,
    {
      stayTypes: STAY_TYPES,
      amenities: AMENITIES,
      maxNights: homestayService.MAX_NIGHTS,
      maxAdvanceDays: homestayService.MAX_ADVANCE_DAYS,
      maxPhotos: 10,
      paymentMode: 'PAY_AT_STAY',
      paymentNote: 'Guests pay the host directly at check-in (cash or UPI). SharingWala takes no payment.',
    },
    'HomelyStay config fetched'
  );
});

// ---- Discovery ----

export const searchStays = asyncHandler(async (req, res) => {
  const { stays, pagination } = await homestayService.searchStays(req.user?.id ?? null, req.query);
  ok(res, stays, stays.length ? 'Stays fetched' : 'No stays match your search', 200, { pagination });
});

export const getStayDetails = asyncHandler(async (req, res) => {
  ok(res, await homestayService.getStayDetails(req.user?.id ?? null, req.params.id), 'Stay fetched');
});

export const getStayReviews = asyncHandler(async (req, res) => {
  const { reviews, pagination } = await homestayService.getStayReviews(req.params.id, req.query);
  ok(res, reviews, 'Reviews fetched', 200, { pagination });
});

export const getQuote = asyncHandler(async (req, res) => {
  ok(res, await homestayService.getQuote(req.user?.id ?? null, req.params.id, req.query), 'Quote fetched');
});

// ---- Host listings ----

export const getMyStays = asyncHandler(async (req, res) => {
  ok(res, await homestayService.getMyStays(req.user.id), 'Your stays fetched');
});

export const createStay = asyncHandler(async (req, res) => {
  ok(res, await homestayService.createStay(req.user.id, req.body), 'Your stay is live 🎉', 201);
});

export const updateStay = asyncHandler(async (req, res) => {
  ok(res, await homestayService.updateStay(req.user.id, req.params.id, req.body), 'Stay updated');
});

export const setStayActive = asyncHandler(async (req, res) => {
  const stay = await homestayService.setStayActive(req.user.id, req.params.id, req.body.isActive);
  ok(res, stay, stay.isActive ? 'Stay is visible to guests' : 'Stay paused. Guests cannot find it now.');
});

export const setBlockedDates = asyncHandler(async (req, res) => {
  ok(res, await homestayService.setBlockedDates(req.user.id, req.params.id, req.body.dates), 'Calendar updated');
});

export const deleteStay = asyncHandler(async (req, res) => {
  ok(res, await homestayService.deleteStay(req.user.id, req.params.id), 'Stay removed');
});

export const getStayBookings = asyncHandler(async (req, res) => {
  const { bookings, pagination } = await homestayService.getHostBookings(req.user.id, req.query, req.params.id);
  ok(res, bookings, 'Stay bookings fetched', 200, { pagination });
});

export const getHostBookings = asyncHandler(async (req, res) => {
  const { bookings, pagination } = await homestayService.getHostBookings(req.user.id, req.query);
  ok(res, bookings, 'Hosting bookings fetched', 200, { pagination });
});

// ---- Bookings ----

export const getMyTrips = asyncHandler(async (req, res) => {
  const { bookings, pagination } = await homestayService.getMyTrips(req.user.id, req.query);
  ok(res, bookings, 'Your stays fetched', 200, { pagination });
});

export const createBooking = asyncHandler(async (req, res) => {
  ok(res, await homestayService.createBooking(req.user.id, req.body), 'Request sent! The host will reply soon.', 201);
});

export const getBooking = asyncHandler(async (req, res) => {
  ok(res, await homestayService.getBooking(req.user.id, req.params.id), 'Booking fetched');
});

export const acceptBooking = asyncHandler(async (req, res) => {
  ok(res, await homestayService.acceptBooking(req.user.id, req.params.id), 'Booking confirmed');
});

export const rejectBooking = asyncHandler(async (req, res) => {
  ok(res, await homestayService.rejectBooking(req.user.id, req.params.id, req.body?.reason), 'Request declined');
});

export const cancelBooking = asyncHandler(async (req, res) => {
  ok(res, await homestayService.cancelBooking(req.user.id, req.params.id, req.body?.reason), 'Booking cancelled');
});

export const checkInBooking = asyncHandler(async (req, res) => {
  ok(res, await homestayService.checkInBooking(req.user.id, req.params.id), 'Guest checked in');
});

export const completeBooking = asyncHandler(async (req, res) => {
  ok(res, await homestayService.completeBooking(req.user.id, req.params.id), 'Stay completed');
});

export const reviewBooking = asyncHandler(async (req, res) => {
  ok(res, await homestayService.reviewBooking(req.user.id, req.params.id, req.body), 'Thanks for your review!', 201);
});

// ---- Admin ----

export const adminListStays = asyncHandler(async (req, res) => {
  ok(res, await homestayService.adminListStays(req.query), 'Homestays retrieved');
});

export const adminSetSuspended = asyncHandler(async (req, res) => {
  const stay = await homestayService.adminSetSuspended(req.params.id, req.body);
  ok(res, stay, stay.isSuspended ? 'Stay suspended' : 'Stay restored');
});

export const adminListBookings = asyncHandler(async (req, res) => {
  ok(res, await homestayService.adminListBookings(req.query), 'Homestay bookings retrieved');
});

export const adminStats = asyncHandler(async (req, res) => {
  ok(res, await homestayService.adminStats(), 'Homestay stats retrieved');
});

export const adminCancelBooking = asyncHandler(async (req, res) => {
  ok(res, await homestayService.adminCancelBooking(req.params.id, req.body.reason), 'Booking cancelled and both sides notified');
});
