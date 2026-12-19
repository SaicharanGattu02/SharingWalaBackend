import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiResponse } from '../../utils/apiResponse.js';
import * as parkingService from './parking.service.js';

export const listNearbySlots = asyncHandler(async (req, res) => {
  const slots = await parkingService.listNearbySlots(req.query);
  res.status(200).json(new ApiResponse(200, slots, 'Parking slots fetched'));
});

export const getSlot = asyncHandler(async (req, res) => {
  const slot = await parkingService.getSlot(req.params.id, req.query);
  res.status(200).json(new ApiResponse(200, slot, 'Parking slot fetched'));
});

export const getSlotAvailability = asyncHandler(async (req, res) => {
  const data = await parkingService.getSlotAvailability(
    req.params.id,
    req.query.date,
    req.query.tzOffset,
    req.query.startIso,
    req.query.durationHours
  );
  res.status(200).json(new ApiResponse(200, data, 'Slot availability fetched'));
});

export const getMySlots = asyncHandler(async (req, res) => {
  const slots = await parkingService.getMySlots(req.user.id);
  res.status(200).json(new ApiResponse(200, slots, 'My parking slots fetched'));
});

export const createSlot = asyncHandler(async (req, res) => {
  const slot = await parkingService.createSlot(req.user.id, req.body);
  res.status(201).json(new ApiResponse(201, slot, 'Parking slot published'));
});

export const updateSlot = asyncHandler(async (req, res) => {
  const slot = await parkingService.updateSlot(req.user.id, req.params.id, req.body);
  res.status(200).json(new ApiResponse(200, slot, 'Parking slot updated'));
});

export const deleteSlot = asyncHandler(async (req, res) => {
  const result = await parkingService.deleteSlot(req.user.id, req.params.id);
  res.status(200).json(new ApiResponse(200, result, 'Parking slot deleted'));
});

export const getMyBookings = asyncHandler(async (req, res) => {
  const bookings = await parkingService.getMyBookings(req.user.id);
  res.status(200).json(new ApiResponse(200, bookings, 'My parking bookings fetched'));
});

export const bookSlot = asyncHandler(async (req, res) => {
  const booking = await parkingService.bookSlot(req.user.id, req.body);
  res.status(201).json(new ApiResponse(201, booking, 'Parking booked successfully'));
});

export const getSlotBookings = asyncHandler(async (req, res) => {
  const result = await parkingService.getSlotBookings(
    req.user.id,
    req.params.id,
    req.query
  );
  res.status(200).json(
    new ApiResponse(200, result.bookings, 'Slot bookings fetched', {
      pagination: result.pagination,
      counts: result.counts,
    })
  );
});

export const getExtensionOptions = asyncHandler(async (req, res) => {
  const data = await parkingService.getExtensionOptions(req.user.id, req.params.id);
  res.status(200).json(new ApiResponse(200, data, 'Extension options fetched'));
});

export const extendBooking = asyncHandler(async (req, res) => {
  const booking = await parkingService.extendBooking(req.user.id, req.params.id, req.body);
  res.status(200).json(new ApiResponse(200, booking, `Parking extended by ${req.body.hours} hr`));
});

export const acceptBooking = asyncHandler(async (req, res) => {
  const booking = await parkingService.acceptBooking(req.user.id, req.params.id);
  res.status(200).json(new ApiResponse(200, booking, 'Parking request accepted'));
});

export const rejectBooking = asyncHandler(async (req, res) => {
  const booking = await parkingService.rejectBooking(req.user.id, req.params.id, req.body || {});
  res.status(200).json(new ApiResponse(200, booking, 'Parking request declined'));
});

export const vacateBooking = asyncHandler(async (req, res) => {
  const manual = Boolean(req.body?.manual || req.body?.emergency);
  const booking = await parkingService.vacateBooking(req.user.id, req.params.id, { manual });
  res.status(200).json(new ApiResponse(200, booking, 'Parking space vacated'));
});

export const cancelBooking = asyncHandler(async (req, res) => {
  const booking = await parkingService.cancelBooking(req.user.id, req.params.id);
  res.status(200).json(new ApiResponse(200, booking, 'Booking cancelled'));
});

export const getParkingKycStatus = asyncHandler(async (req, res) => {
  const kyc = await parkingService.getParkingKycStatus(req.user.id);
  res.status(200).json(new ApiResponse(200, kyc, 'Parking KYC status fetched'));
});

export const submitParkingKyc = asyncHandler(async (req, res) => {
  const result = await parkingService.submitParkingKyc(req.user.id, req.body);
  res.status(201).json(new ApiResponse(201, result, result.message));
});

export const sendParkingKycPhoneOtp = asyncHandler(async (req, res) => {
  const result = await parkingService.sendParkingKycPhoneOtp(req.user.id, req.body);
  res.status(200).json(new ApiResponse(200, result, result.message));
});

export const verifyParkingKycPhoneOtp = asyncHandler(async (req, res) => {
  const result = await parkingService.verifyParkingKycPhoneOtp(req.user.id, {
    ...req.body,
    reqId: req.id,
  });
  res.status(200).json(new ApiResponse(200, result, result.message));
});
